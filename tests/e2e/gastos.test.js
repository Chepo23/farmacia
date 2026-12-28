'use strict';
// Gastos: cualquier cajero los anota en la computadora de su farmacia (lo pagado con dinero de la caja sale
// en el corte), se suben solos a la central y el jefe ve la estadística de todas las farmacias (y agrega o
// cancela los suyos) en su computadora y en su celular.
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
const diaLocal = (dias = 0) => {
  const f = new Date();
  f.setDate(f.getDate() + dias);
  return f.toLocaleDateString('en-CA');
};

test('gastos de las farmacias y su estadística', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central', 'norte'] });
  t.after(cerrarTodo);
  const admin = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });
  const alta = await admin.post('/api/admin/usuarios', { nombre: 'Laura Jefa', usuario: 'laura', password: 'jefa1234', rol: 'jefe', sucursal_id: 1 });
  const jefa = await entrar(servidores.central.base, 'laura', 'jefa1234', { caja: false });
  const norte = await entrar(servidores.norte.base, 'cajero2', '1234', { caja: false });
  const para = (await admin.post('/api/productos', {
    codigo_barras: '7501000000101', descripcion: 'Paracetamol 500 mg', precio_costo: 10, precio_venta: 25, sucursal_id: 2, existencia_inicial: 20,
  })).body.id;
  const gastosCentral = () => central.db.prepare('SELECT * FROM gastos ORDER BY id').all();

  await t.test('el cajero anota un gasto pagado aparte (hoy o de días pasados)', async () => {
    const luz = await norte.post('/api/gastos', { descripcion: '  Luz  ', monto: 850, forma_pago: 'aparte' });
    assert.equal(luz.status, 200, JSON.stringify(luz.body));
    assert.equal((await norte.post('/api/gastos', { descripcion: 'Comida del personal', monto: 120, forma_pago: 'aparte', fecha: diaLocal(-3) })).status, 200);
    assert.match((await norte.post('/api/gastos', { descripcion: 'X', monto: 10, fecha: diaLocal(1) })).body.error, /después de hoy/);
    assert.match((await norte.post('/api/gastos', { descripcion: 'X', monto: 10, fecha: diaLocal(-40) })).body.error, /último mes/);
    assert.match((await norte.post('/api/gastos', { descripcion: '', monto: 10 })).body.error, /en qué se gastó/);
    assert.match((await norte.post('/api/gastos', { descripcion: 'X', monto: 0 })).body.error, /monto/);
  });

  await t.test('con dinero de la caja: necesita la caja abierta y sale en el corte', async () => {
    assert.match((await norte.post('/api/gastos', { descripcion: 'Garrafón de agua', monto: 45, forma_pago: 'caja' })).body.error, /no está abierta/);
    await abrirCaja(norte, { fondo: 500 });
    assert.match((await norte.post('/api/gastos', { descripcion: 'Garrafón', monto: 45, forma_pago: 'caja', fecha: diaLocal(-1) })).body.error, /es de hoy/);
    assert.match((await norte.post('/api/gastos', { descripcion: 'Garrafón', monto: 900, forma_pago: 'caja' })).body.error, /No hay tanto efectivo/);
    const r = await norte.post('/api/gastos', { descripcion: 'Garrafón de agua', monto: 45, forma_pago: 'caja' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const movimientos = (await norte.get('/api/cortes/movimientos')).body;
    assert.deepEqual(movimientos.map((m) => [m.tipo, m.monto, m.concepto]), [['salida', 45, 'Gasto: Garrafón de agua']]);
    assert.equal((await norte.get('/api/cortes/pendiente')).body.efectivo_esperado, 455);
  });

  await t.test('la lista del mes con su total, y las descripciones para escribirlas igual', async () => {
    const r = (await norte.get(`/api/gastos?desde=${diaLocal(-5)}&hasta=${diaLocal(0)}`)).body;
    assert.deepEqual(r.gastos.map((g) => [g.descripcion, g.monto, g.forma_pago, g.usuario]),
      [['Garrafón de agua', 45, 'caja', 'Cajero Norte'], ['Luz', 850, 'aparte', 'Cajero Norte'], ['Comida del personal', 120, 'aparte', 'Cajero Norte']]);
    assert.equal(r.total, 1015);
    assert.ok(r.descripciones.includes('Luz'));
  });

  await t.test('cancelar: el de la caja regresa el efectivo; ya en un corte, no se puede', async () => {
    const lista = (await norte.get(`/api/gastos?desde=${diaLocal(-5)}`)).body.gastos;
    const garrafon = lista.find((g) => g.descripcion === 'Garrafón de agua');
    const r = await norte.post(`/api/gastos/${garrafon.id}/cancelar`, { motivo: 'se anotó dos veces' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await norte.get('/api/cortes/pendiente')).body.efectivo_esperado, 500, 'el efectivo regresa');
    assert.match((await norte.post(`/api/gastos/${garrafon.id}/cancelar`, {})).body.error, /ya estaba cancelado/);
    const otro = await norte.post('/api/gastos', { descripcion: 'Bolsas', monto: 30, forma_pago: 'caja' });
    assert.equal((await norte.post('/api/ventas', { partidas: [{ producto_id: para, cantidad: 2 }], forma_pago: 'efectivo', pago: 100 })).status, 200);
    const corte = await norte.post('/api/cortes', { efectivo_contado: 520 });
    assert.equal(corte.status, 200, JSON.stringify(corte.body));
    assert.equal(corte.body.salidas_efectivo ?? 30, 30);
    assert.match((await norte.post(`/api/gastos/${otro.body.id}/cancelar`, {})).body.error, /Ya está en un corte/);
  });

  await t.test('todo sube a la central, con el cancelado', async () => {
    await esperarQue(() => gastosCentral().length === 4, 'que suban los 4 gastos');
    await esperarQue(() => gastosCentral().some((g) => g.descripcion === 'Garrafón de agua' && g.cancelado === 1), 'que suba la cancelación');
    const g = gastosCentral();
    assert.ok(g.every((x) => x.sucursal_id === 2 && /:\d+$/.test(x.clave) && x.origen === 'computadora'));
    assert.equal(g.find((x) => x.descripcion === 'Garrafón de agua').motivo_cancelacion, 'se anotó dos veces');
  });

  let deLaJefa;
  await t.test('el jefe ve la estadística de todas las farmacias', async () => {
    await esperarQue(() => central.db.prepare('SELECT COUNT(*) AS n FROM ventas').get().n === 1, 'que suba la venta');
    const r = await jefa.get('/api/gastos-central/resumen?sucursal_id=todas&periodo=semana');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.total, 1000, 'luz 850 + comida 120 + bolsas 30 (el garrafón se canceló)');
    assert.deepEqual(r.body.por_sucursal.map((s) => [s.sucursal, s.total, s.num]), [['Sucursal Norte', 1000, 3]]);
    assert.deepEqual(r.body.lo_mas[0], { descripcion: 'Luz', total: 850, veces: 1 });
    assert.ok(r.body.gastos.some((g) => g.cancelado && g.descripcion === 'Garrafón de agua'), 'en la lista sale tachado');
    const mes = r.body.resultado.at(-1);
    assert.equal(r.body.resultado.length, 12);
    assert.deepEqual([mes.ventas, mes.costo, mes.utilidad], [50, 20, 30], 'la venta de 2 paracetamoles');
    assert.ok(mes.gastos >= 880 && mes.queda === Math.round((30 - mes.gastos) * 100) / 100, JSON.stringify(mes));
    assert.equal((await admin.get('/api/gastos-central/resumen')).status, 403, 'el administrador no');
  });

  await t.test('el jefe agrega un gasto a una farmacia y puede cancelar solo los suyos', async () => {
    const r = await jefa.post('/api/gastos-central', { sucursal_id: 3, descripcion: 'Renta', monto: 6000 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    deLaJefa = r.body.id;
    const fila = central.db.prepare('SELECT * FROM gastos WHERE id = ?').get(deLaJefa);
    assert.deepEqual([fila.sucursal_id, fila.forma_pago, fila.origen, fila.clave.startsWith('jefe:')], [3, 'aparte', 'computadora', true]);
    assert.ok(central.db.prepare("SELECT COUNT(*) AS n FROM bitacora WHERE tipo = 'gasto' AND descripcion LIKE '%Renta (lo agregó el jefe)%'").get().n === 1);
    const deNorte = central.db.prepare("SELECT id FROM gastos WHERE descripcion = 'Luz'").get().id;
    assert.match((await jefa.post(`/api/gastos-central/${deNorte}/cancelar`, {})).body.error, /se cancela en su computadora/);
    assert.equal((await jefa.post(`/api/gastos-central/${deLaJefa}/cancelar`, { motivo: 'era de otro mes' })).status, 200);
    assert.equal(central.db.prepare('SELECT cancelado FROM gastos WHERE id = ?').get(deLaJefa).cancelado, 1);
  });

  await t.test('en el celular del jefe, lo mismo', async () => {
    const nube = await crearNube(central);
    const token = await nube.vincular(Number(alta.body.id));
    const r = await nube.pedir('GET', '/api/gastos-central/resumen?periodo=semana', { token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.total, 1000);
    const agregado = await nube.pedir('POST', '/api/gastos-central', { token, cuerpo: { sucursal_id: 2, descripcion: 'Papelería', monto: 75.5, fecha: diaLocal(-1) } });
    assert.equal(agregado.status, 200, JSON.stringify(agregado.body));
    assert.equal(central.db.prepare('SELECT origen FROM gastos WHERE id = ?').get(agregado.body.id).origen, 'celular');
    assert.equal((await nube.pedir('GET', '/api/gastos-central/resumen?periodo=semana', { token })).body.total, 1075.5);
    const cajeroToken = await nube.vincular(2);
    assert.equal((await nube.pedir('GET', '/api/gastos-central/resumen', { token: cajeroToken })).status, 403);
    assert.deepEqual(nube.errores, []);
  });
});
