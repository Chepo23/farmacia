'use strict';
// El primer ticket de una venta es el original; lo que se vuelve a imprimir dice COPIA. Una venta cobrada sin
// imprimir todavía no tiene original, y si la impresora falló tampoco.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { escenarioLocal, entrar } = require('../helpers/escenario');

test('el ticket que se vuelve a imprimir es una copia', async (t) => {
  const { servidor, cerrarTodo } = await escenarioLocal();
  t.after(cerrarTodo);
  const admin = await entrar(servidor.base, 'admin', 'admin');
  const producto = (await admin.post('/api/productos', { descripcion: 'Gasas', precio_venta: 12, existencia_inicial: 20 })).body.id;
  const cobrar = async () => (await admin.post('/api/ventas', { partidas: [{ producto_id: producto, cantidad: 1 }], forma_pago: 'efectivo', pago: 20 })).body.ventaId;
  const imprimir = (id, body) => admin.post(`/api/ventas/${id}/impresion`, body);

  await t.test('la primera vez es el original (aunque se imprima después de cobrar); las demás, copias', async () => {
    const id = await cobrar();
    assert.equal((await admin.get(`/api/ventas/${id}`)).status, 200, 'consultarla no cuenta como imprimir');
    const primera = await imprimir(id);
    assert.equal(primera.status, 200, JSON.stringify(primera.body));
    assert.equal(primera.body.copia, false);
    assert.equal(primera.body.partidas[0].descripcion, 'Gasas', 'trae todo lo del ticket');
    assert.equal((await imprimir(id)).body.copia, true);
    assert.equal((await imprimir(id)).body.copia, true);
    assert.equal((await imprimir(await cobrar())).body.copia, false, 'la siguiente venta tiene su original');
  });

  await t.test('si la impresora falló, el siguiente sigue siendo el original', async () => {
    const id = await cobrar();
    await imprimir(id);
    await imprimir(id, { fallo: true });
    assert.equal((await imprimir(id)).body.copia, false);
    await imprimir(id);
    await imprimir(id, { fallo: true });
    assert.equal((await imprimir(id)).body.copia, true, 'falló una copia: el original ya se había dado');
  });

  await t.test('las ventas de antes de la actualización ya tienen su ticket: se imprimen como copia', async () => {
    const id = await cobrar();
    const db = new Database(servidor.dbPath);
    db.prepare('UPDATE ventas SET impresiones = NULL WHERE id = ?').run(id);
    db.close();
    assert.equal((await imprimir(id)).body.copia, true);
    assert.equal((await imprimir(id)).body.copia, true);
  });

  await t.test('solo las ventas de la sucursal', async () => {
    const id = await cobrar();
    assert.equal((await admin.post('/api/admin/usuarios', { nombre: 'Otra sucursal', usuario: 'otra', password: '1234', rol: 'cajero', sucursal_id: 2 })).status, 200);
    const otra = await entrar(servidor.base, 'otra', '1234', { caja: false });
    assert.equal((await otra.post(`/api/ventas/${id}/impresion`)).status, 403);
    assert.equal((await otra.get(`/api/ventas/${id}`)).status, 403);
    assert.equal((await imprimir(99999)).status, 404);
    assert.equal((await imprimir(id)).body.copia, false, 'el intento de la otra sucursal no contó');
  });
});
