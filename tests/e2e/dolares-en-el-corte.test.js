'use strict';
// Los dólares del corte: se cuentan igual que el efectivo y, si faltan, el jefe se entera (registro de
// cambios, lista de cortes e inicio, en la computadora y en el celular) en vez de leer que la caja cuadró.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar, abrirCaja } = require('../helpers/escenario');
const { crearNube } = require('../helpers/nube');

const esperar = (ms) => new Promise((listo) => setTimeout(listo, ms));

async function esperarQue(condicion, que) {
  for (let i = 0; i < 80; i += 1) {
    if (await condicion()) return;
    await esperar(200);
  }
  throw new Error(`No se cumplió: ${que}`);
}

test('los dólares que faltan en el corte se le avisan al jefe', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central', 'norte'] });
  t.after(cerrarTodo);
  const admin = await entrar(servidores.central.base, 'admin', 'admin');
  const alta = await admin.post('/api/admin/usuarios', { nombre: 'Laura Jefa', usuario: 'laura', password: 'jefa1234', rol: 'jefe', sucursal_id: 1 });
  const jefa = await entrar(servidores.central.base, 'laura', 'jefa1234', { caja: false });
  const id = (await admin.post('/api/productos', { codigo_barras: '7501000000101', descripcion: 'Paracetamol 500 mg', precio_costo: 10, precio_venta: 25 })).body.id;
  const norte = await entrar(servidores.norte.base, 'cajero2', '1234'); // fondo 500, dólar a 18
  await norte.post(`/api/productos/${id}/inventario`, { tipo: 'entrada', cantidad: 100 });
  // Paga con 20 dólares (360 pesos) una venta de 100: se le dan 260 de cambio en pesos
  const enDolares = () => norte.post('/api/ventas', { partidas: [{ producto_id: id, cantidad: 4 }], forma_pago: 'dolar', pago_usd: 20 });
  const ultimoCambio = () => central.db.prepare("SELECT * FROM bitacora WHERE tipo = 'corte' ORDER BY id DESC LIMIT 1").get();
  const cortesSubidos = () => central.db.prepare('SELECT COUNT(*) AS n FROM cortes').get().n;

  await t.test('sin contarlos no se puede hacer el corte', async () => {
    assert.equal((await enDolares()).body.cambio, 260);
    for (const usd_contado of [undefined, '', null]) {
      const r = await norte.post('/api/cortes', { efectivo_contado: 240, usd_contado });
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.codigo, 'FALTAN_DOLARES');
      assert.match(r.body.error, /20\.00 USD/);
    }
    assert.equal((await norte.get('/api/cortes/pendiente')).body.num_ventas, 1, 'el turno sigue abierto');
  });

  await t.test('si faltan 5 dólares, se dice y es una alerta aunque los pesos cuadren', async () => {
    const r = await norte.post('/api/cortes', { efectivo_contado: 240, usd_contado: 15 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.diferencia, r.body.diferencia_usd], [0, -5]);
    assert.deepEqual([r.body.corte.total_usd, r.body.corte.usd_contado, r.body.corte.diferencia_usd], [20, 15, -5]);
    await esperarQue(() => ultimoCambio() && cortesSubidos() === 1, 'que suba el corte');
    const cambio = ultimoCambio();
    assert.match(cambio.descripcion, /faltan 5\.00 USD/);
    assert.doesNotMatch(cambio.descripcion, /cuadr/);
    assert.equal(cambio.alerta, 1);
    const corte = (await jefa.get('/api/ventas-central/cortes')).body.cortes[0];
    assert.deepEqual([corte.diferencia, corte.diferencia_usd], [0, -5]);
    const inicio = (await jefa.get('/api/supervision/inicio')).body.sucursales.find((s) => s.sucursal === 'Sucursal Norte').ventas_hoy;
    assert.deepEqual([inicio.ultimo_corte.diferencia, inicio.ultimo_corte.diferencia_usd], [0, -5]);
    const nube = await crearNube(central);
    const token = await nube.vincular(Number(alta.body.id));
    const enCelular = await nube.pedir('GET', '/api/ventas-central/cortes', { token });
    assert.deepEqual(enCelular.body.cortes.map((c) => [c.diferencia, c.diferencia_usd]), [[0, -5]]);
    assert.deepEqual(nube.errores, []);
  });

  await t.test('cuando los dos cuadran dice que cuadró, y no es alerta', async () => {
    await abrirCaja(norte);
    await enDolares();
    const r = await norte.post('/api/cortes', { efectivo_contado: 240, usd_contado: '20' });
    assert.deepEqual([r.body.diferencia, r.body.diferencia_usd], [0, 0]);
    await esperarQue(() => cortesSubidos() === 2 && /cuadr/.test(ultimoCambio().descripcion), 'que suba el segundo corte');
    assert.equal(ultimoCambio().alerta, 0);
  });

  await t.test('si no hubo ventas en dólares no se piden', async () => {
    await abrirCaja(norte);
    const r = await norte.post('/api/cortes', { efectivo_contado: 500, usd_contado: '' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.diferencia, r.body.diferencia_usd], [0, 0]);
  });
});
