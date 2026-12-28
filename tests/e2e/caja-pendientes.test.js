'use strict';
// Pendientes de la caja de la revisión: quitar una entrada o salida de efectivo capturada mal, el dinero a favor
// de un cliente al cancelar una venta a crédito que ya tenía abonos, y el precio cotizado en el ticket.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioLocal, entrar } = require('../helpers/escenario');

test('pendientes de la caja', async (t) => {
  const { servidor, cerrarTodo } = await escenarioLocal();
  t.after(cerrarTodo);
  const admin = await entrar(servidor.base, 'admin', 'admin', { caja: false });
  for (const u of [{ nombre: 'Caro', usuario: 'caro', password: '1111', rol: 'cajero' }, { nombre: 'Luis', usuario: 'luis', password: '2222', rol: 'cajero' },
    { nombre: 'Jefa', usuario: 'jefa', password: '9876', rol: 'jefe' }]) {
    const r = await admin.post('/api/admin/usuarios', { ...u, sucursal_id: 1 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  const jefa = await entrar(servidor.base, 'jefa', '9876', { caja: false });
  const caro = await entrar(servidor.base, 'caro', '1111'); // abre la caja con $500
  const luis = await entrar(servidor.base, 'luis', '2222', { caja: false });
  const alta = await admin.post('/api/productos', { codigo_barras: '7501000000601', descripcion: 'Paracetamol', precio_costo: 8, precio_venta: 25, existencia_inicial: 20 });
  assert.equal(alta.status, 200, JSON.stringify(alta.body));
  const para = alta.body.id;
  const esperado = async () => (await caro.get('/api/cortes/pendiente')).body.efectivo_esperado;

  await t.test('una entrada o salida capturada mal se quita antes del corte, con motivo', async () => {
    const inicio = await esperado();
    const salida = await caro.post('/api/cortes/movimientos', { tipo: 'salida', monto: 300, concepto: 'Proveedor' });
    assert.equal(salida.status, 200, JSON.stringify(salida.body));
    assert.equal(await esperado(), inicio - 300);
    const ruta = `/api/cortes/movimientos/${salida.body.id}/quitar`;
    assert.equal((await caro.post(ruta, { motivo: ' ' })).status, 400, 'sin motivo no');
    const otro = await luis.post(ruta, { motivo: 'no es mía' });
    assert.equal(otro.status, 403, 'otro cajero no');
    const r = await caro.post(ruta, { motivo: 'eran $30' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.resumen.efectivo_esperado, inicio);
    assert.equal((await caro.get('/api/cortes/movimientos')).body.length, 0);
    assert.equal((await caro.post(ruta, { motivo: 'otra vez' })).status, 404);
    const cambios = (await jefa.get('/api/bitacora?grupo=alertas')).body.cambios.filter((c) => c.tipo === 'efectivo_quitado');
    assert.equal(cambios.length, 1);
    assert.match(cambios[0].descripcion, /^Salida de \$300\.00 \(Proveedor\) del .*: eran \$30$/);
  });

  await t.test('no se quita una entrada si sin ella falta efectivo, ni la salida de un gasto', async () => {
    const entrada = await caro.post('/api/cortes/movimientos', { tipo: 'entrada', monto: 1000, concepto: 'Cambio' });
    assert.equal(entrada.status, 200, JSON.stringify(entrada.body));
    const salida = await caro.post('/api/cortes/movimientos', { tipo: 'salida', monto: 1200, concepto: 'Depósito' });
    assert.equal(salida.status, 200, JSON.stringify(salida.body));
    const r = await admin.post(`/api/cortes/movimientos/${entrada.body.id}/quitar`, { motivo: 'prueba' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /negativo/);
    // Un administrador sí quita la de otra persona
    assert.equal((await admin.post(`/api/cortes/movimientos/${salida.body.id}/quitar`, { motivo: 'se capturó doble' })).status, 200);
    assert.equal((await admin.post(`/api/cortes/movimientos/${entrada.body.id}/quitar`, { motivo: 'se capturó doble' })).status, 200);
    const gasto = await caro.post('/api/gastos', { descripcion: 'Garrafón', monto: 40, forma_pago: 'caja' });
    assert.equal(gasto.status, 200, JSON.stringify(gasto.body));
    const deGasto = (await caro.get('/api/cortes/movimientos')).body.find((m) => m.concepto.includes('Garrafón'));
    assert.equal(deGasto.de_otro_lado, 1);
    const otra = await caro.post(`/api/cortes/movimientos/${deGasto.id}/quitar`, { motivo: 'no' });
    assert.equal(otra.status, 400);
    assert.match(otra.body.error, /Gastos/);
  });

  await t.test('después del corte ya no se quita', async () => {
    const salida = await caro.post('/api/cortes/movimientos', { tipo: 'salida', monto: 10, concepto: 'Bolsas' });
    const corte = await caro.post('/api/cortes', { efectivo_contado: await esperado(), usd_contado: 0 });
    assert.equal(corte.status, 200, JSON.stringify(corte.body));
    const r = await caro.post(`/api/cortes/movimientos/${salida.body.id}/quitar`, { motivo: 'tarde' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /corte/);
    assert.equal((await caro.post('/api/cortes/apertura', { fondo_caja: 500, tipo_cambio: 18 })).status, 200);
  });

  await t.test('al cancelar una venta a crédito ya abonada se dice cuánto queda a favor y no se da de baja al cliente', async () => {
    const cliente = (await admin.post('/api/clientes', { nombre: 'Doña Mary', limite_credito: 1000, credito_autorizado: true })).body.id;
    const venta = await caro.post('/api/ventas', { partidas: [{ producto_id: para, cantidad: 4 }], forma_pago: 'credito', cliente_id: cliente, pago: 0 });
    assert.equal(venta.status, 200, JSON.stringify(venta.body));
    assert.equal((await caro.post(`/api/clientes/${cliente}/abonos`, { monto: 60 })).status, 200);
    const r = await caro.post(`/api/ventas/${venta.body.ventaId}/cancelar`, { motivo: 'no se lo llevó' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.venta.saldo_cliente, -60);
    const baja = await admin.del(`/api/clientes/${cliente}`);
    assert.equal(baja.status, 400);
    assert.match(baja.body.error, /\$60\.00 a su favor/);
  });
});
