'use strict';
// Eliminar un departamento: el sistema dice cuántos productos lo usan y los pasa al departamento que se
// elija (o los deja sin departamento), en la central y en cada computadora, y queda en el registro.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { escenarioCentral, entrar } = require('../helpers/escenario');

const esperar = (ms) => new Promise((listo) => setTimeout(listo, ms));

test('eliminar un departamento y pasar sus productos a otro', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central', 'norte'] });
  t.after(cerrarTodo);
  const admin = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });
  const norte = await entrar(servidores.norte.base, 'cajero2', '1234', { caja: false });
  assert.equal((await admin.post('/api/departamentos', { nombre: 'Viejo' })).status, 200);
  assert.equal((await admin.post('/api/departamentos', { nombre: 'Otro viejo' })).status, 200);
  const alta = async (codigo, descripcion, departamento) => (await admin.post('/api/productos', {
    codigo_barras: codigo, descripcion, departamento, precio_costo: 10, precio_venta: 20,
  })).body.id;
  const a = await alta('7500000000001', 'Crema A', 'Viejo');
  const b = await alta('7500000000002', 'Crema B', 'Viejo');
  const baja = await alta('7500000000003', 'Crema dada de baja', 'Viejo');
  const c = await alta('7500000000004', 'Jabón C', 'Otro viejo');
  assert.equal((await admin.del(`/api/productos/${baja}`)).status, 200);
  const departamentos = (await admin.get('/api/departamentos')).body;
  const id = (nombre) => departamentos.find((d) => d.nombre === nombre).id;
  const departamentoDe = (productoId) => central.db.prepare('SELECT departamento FROM productos WHERE id = ?').get(productoId).departamento;

  await t.test('antes de eliminarlo dice cuántos productos lo usan', async () => {
    const uso = await admin.get(`/api/departamentos/${id('Viejo')}/uso`);
    assert.deepEqual(uso.body, { id: id('Viejo'), nombre: 'Viejo', productos: 2 }, 'el dado de baja no cuenta');
    assert.equal((await norte.get(`/api/departamentos/${id('Viejo')}/uso`)).status, 403, 'solo un administrador');
  });

  await t.test('no se puede pasar a uno que no existe ni a sí mismo', async () => {
    assert.equal((await admin.del(`/api/departamentos/${id('Viejo')}`, { pasar_a: 'No existe' })).status, 400);
    assert.equal((await admin.del(`/api/departamentos/${id('Viejo')}`, { pasar_a: 'viejo' })).status, 400);
    assert.equal(departamentoDe(a), 'Viejo', 'no se movió nada');
  });

  await t.test('sus productos pasan al departamento elegido, también los dados de baja', async () => {
    const r = await admin.del(`/api/departamentos/${id('Viejo')}`, { pasar_a: 'vitaminas' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.movidos, r.body.pasar_a], [2, 'Vitaminas']);
    assert.deepEqual([departamentoDe(a), departamentoDe(b), departamentoDe(baja)], ['Vitaminas', 'Vitaminas', 'Vitaminas']);
    assert.equal(central.db.prepare("SELECT activo FROM departamentos WHERE nombre = 'Viejo'").get().activo, 0);
    assert.ok(!(await admin.get('/api/departamentos')).body.some((d) => d.nombre === 'Viejo'), 'ya no sale para elegir');
    const local = new Database(servidores.central.dbPath, { readonly: true });
    try {
      assert.equal(local.prepare('SELECT departamento FROM productos WHERE id = ?').get(a).departamento, 'Vitaminas', 'esta computadora también');
    } finally {
      local.close();
    }
    let registro;
    for (let i = 0; i < 40 && !registro; i += 1) {
      registro = central.db.prepare("SELECT descripcion FROM bitacora WHERE tipo = 'departamento_baja'").get();
      if (!registro) await esperar(200);
    }
    assert.equal(registro?.descripcion, 'Viejo: 2 producto(s) pasaron a Vitaminas');
  });

  await t.test('o se quedan sin departamento', async () => {
    const r = await admin.del(`/api/departamentos/${id('Otro viejo')}`, { pasar_a: '' });
    assert.deepEqual([r.status, r.body.movidos, r.body.pasar_a], [200, 1, '']);
    assert.equal(departamentoDe(c), '');
  });

  await t.test('en la otra computadora se ve el departamento nuevo', async () => {
    const encontrados = (await norte.get('/api/productos/buscar?q=Crema')).body;
    assert.deepEqual(encontrados.filter((p) => p.activo !== 0 && p.activo !== false).map((p) => [p.descripcion, p.departamento]).sort(),
      [['Crema A', 'Vitaminas'], ['Crema B', 'Vitaminas']]);
  });
});
