'use strict';
// Si el producto está en la mano se vende aunque el sistema diga que no hay, y el jefe lo ve. Y ni el mayoreo
// ni un cóctel se venden abajo del costo.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioLocal, escenarioCentral, entrar } = require('../helpers/escenario');

async function conJefa(base, admin) {
  const nuevo = await admin.post('/api/admin/usuarios', { nombre: 'Jefa', usuario: 'jefa', password: '9876', rol: 'jefe', sucursal_id: 1 });
  assert.equal(nuevo.status, 200, JSON.stringify(nuevo.body));
  return entrar(base, 'jefa', '9876', { caja: false });
}
const alta = async (admin, datos) => {
  // Los precios de estas pruebas son a propósito (abajo del costo…): se confirman, como en la pantalla
  const r = await admin.post('/api/productos', { existencia_inicial: 0, confirmar_precio: true, ...datos });
  assert.ok(r.body.id, JSON.stringify(r.body));
  return r.body.id;
};

test('vender sin existencia y nunca abajo del costo', async (t) => {
  const { servidor, cerrarTodo } = await escenarioLocal();
  t.after(cerrarTodo);
  const admin = await entrar(servidor.base, 'admin', 'admin');
  const jefa = await conJefa(servidor.base, admin);
  const cobrar = (partidas, mas = {}) => admin.post('/api/ventas', { partidas, forma_pago: 'efectivo', pago: 5000, ...mas });
  const existencia = async (id) => (await admin.get(`/api/productos?ids=${id}`)).body[0].existencia_local;
  const avisos = async (tipo) => (await jefa.get('/api/bitacora?grupo=alertas')).body.cambios.filter((c) => c.tipo === tipo);
  const jarabe = await alta(admin, { codigo_barras: '7501000000401', descripcion: 'Jarabe', precio_costo: 30, precio_venta: 50, existencia_inicial: 2 });
  const caro = await alta(admin, { codigo_barras: '7501000000402', descripcion: 'Caro', precio_costo: 90, precio_venta: 120, precio_mayoreo: 80, cantidad_mayoreo: 3, existencia_inicial: 50 });
  const bueno = await alta(admin, { codigo_barras: '7501000000403', descripcion: 'Bueno', precio_costo: 70, precio_venta: 100, precio_mayoreo: 80, cantidad_mayoreo: 3, existencia_inicial: 50 });

  await t.test('sin decir que lo tiene en la mano, se avisa y no se guarda', async () => {
    const r = await cobrar([{ producto_id: jarabe, cantidad: 3 }]);
    assert.equal(r.status, 400);
    assert.deepEqual([r.body.codigo, r.body.producto_id, r.body.disponible], ['SIN_EXISTENCIA', jarabe, 2]);
    assert.equal(await existencia(jarabe), 2);
  });

  await t.test('si lo tiene en la mano se vende, queda en negativo y el jefe lo ve', async () => {
    const r = await cobrar([{ producto_id: jarabe, cantidad: 3, sin_existencia: true }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await existencia(jarabe), -1);
    const [aviso] = await avisos('venta_sin_existencia');
    assert.equal(aviso.titulo, 'Vendido sin existencia en el sistema');
    assert.equal(aviso.descripcion, `Folio ${r.body.folio}: Jarabe (en el sistema había 2 y se vendió 3)`);
  });

  await t.test('si sí alcanzaba no se avisa nada, y confirmar uno no confirma los demás', async () => {
    assert.equal((await cobrar([{ producto_id: bueno, cantidad: 1, sin_existencia: true }])).status, 200);
    assert.equal((await avisos('venta_sin_existencia')).length, 1);
    const r = await cobrar([{ producto_id: jarabe, cantidad: 1, sin_existencia: true }, { producto_id: caro, cantidad: 80 }], { pago: 10000 });
    assert.equal(r.body.codigo, 'SIN_EXISTENCIA');
    assert.equal(r.body.producto_id, caro);
    assert.equal(await existencia(jarabe), -1, 'no se vendió nada');
  });

  await t.test('cancelar esa venta y contar el producto lo dejan bien', async () => {
    const [venta] = (await admin.get('/api/ventas')).body.filter((v) => v.total === 150);
    assert.equal((await admin.post(`/api/ventas/${venta.id}/cancelar`, { motivo: 'prueba' })).status, 200);
    assert.equal(await existencia(jarabe), 2);
  });

  await t.test('un mayoreo abajo del costo no se aplica: ni con F11 ni por cantidad', async () => {
    const f11 = await cobrar([{ producto_id: caro, cantidad: 1, mayoreo: true }]);
    assert.equal(f11.body.total, 120, JSON.stringify(f11.body));
    assert.equal((await cobrar([{ producto_id: caro, cantidad: 3 }])).body.total, 360);
    assert.equal((await cobrar([{ producto_id: caro, cantidad: 1 }], { mayoreo: true })).body.total, 120);
    // Con una caja que todavía tenga en pantalla el mayoreo, se pregunta por el precio nuevo
    const vieja = await cobrar([{ producto_id: caro, cantidad: 3 }], { total_esperado: 240 });
    assert.deepEqual([vieja.status, vieja.body.codigo, vieja.body.total], [409, 'PRECIO_CAMBIO', 360]);
    // El que sí deja ganancia sigue igual
    assert.equal((await cobrar([{ producto_id: bueno, cantidad: 1, mayoreo: true }])).body.total, 80);
    assert.equal((await cobrar([{ producto_id: bueno, cantidad: 3 }])).body.total, 240);
  });

  await t.test('un cóctel tampoco se vende abajo de lo que cuesta lo que lleva', async () => {
    const coctel = (precio) => ({ id: 0, grupo: 1, precio });
    const armar = (precio) => cobrar([{ producto_id: caro, cantidad: 1, coctel: coctel(precio) }, { producto_id: bueno, cantidad: 1, coctel: coctel(precio) }]);
    const r = await armar(150);
    assert.equal(r.status, 400);
    assert.equal(r.body.codigo, 'ABAJO_DEL_COSTO');
    assert.match(r.body.error, /lo que lleva cuesta \$160\.00/);
    assert.equal((await armar(200)).body.total, 200);
  });
});

test('sin existencia, con la central y sin internet', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central', 'norte'] });
  t.after(cerrarTodo);
  const admin = await entrar(servidores.central.base, 'admin', 'admin');
  const norte = await entrar(servidores.norte.base, 'cajero2', '1234');
  const id = await alta(admin, { codigo_barras: '7501000000404', descripcion: 'Gasas', precio_costo: 5, precio_venta: 10 });
  const enCentral = () => central.db.prepare('SELECT existencia FROM inventario WHERE producto_id = ? AND sucursal_id = 2').get(id)?.existencia ?? 0;
  const vender = (mas) => norte.post('/api/ventas', { partidas: [{ producto_id: id, cantidad: 2, ...mas }], forma_pago: 'efectivo', pago: 100 });

  assert.equal((await vender()).body.codigo, 'SIN_EXISTENCIA');
  assert.equal((await vender({ sin_existencia: true })).status, 200);
  assert.equal(enCentral(), -2);
  central.simularCaida(true);
  assert.equal((await vender()).status, 400, 'sin internet también se pregunta');
  const r = await vender({ sin_existencia: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.inventarioPendiente, true);
  central.simularCaida(false);
  for (let i = 0; i < 60 && enCentral() !== -4; i += 1) {
    await admin.post('/api/productos/sincronizacion/reintentar', {});
    await new Promise((ok) => setTimeout(ok, 250));
    await norte.get('/api/productos/sincronizacion');
  }
  assert.equal(enCentral(), -4, 'lo vendido sin internet también se descuenta');
});
