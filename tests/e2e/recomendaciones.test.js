'use strict';
// Recomendaciones del jefe en su computadora y en su celular: las mismas cuentas, y solo él las ve.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar } = require('../helpers/escenario');
const { crearNube } = require('../helpers/nube');
const { lunesDe, sumarDias } = require('../../supabase/functions/movil/recomendaciones.mjs');

const esperar = (ms) => new Promise((listo) => setTimeout(listo, ms));

test('el jefe ve qué pedir en la computadora y en el celular', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central', 'norte'] });
  t.after(cerrarTodo);
  const admin = await entrar(servidores.central.base, 'admin', 'admin');
  const norte = await entrar(servidores.norte.base, 'cajero2', '1234');
  const alta = await admin.post('/api/admin/usuarios', { nombre: 'Laura Jefa', usuario: 'laura', password: 'jefa1234', rol: 'jefe', sucursal_id: 1 });
  assert.equal(alta.status, 200, JSON.stringify(alta.body));
  const jefa = await entrar(servidores.central.base, 'laura', 'jefa1234', { caja: false });
  const para = (await admin.post('/api/productos', {
    codigo_barras: '7501000000101', descripcion: 'Paracetamol 500 mg', departamento: 'Analgésicos', precio_costo: 10, precio_venta: 25,
  })).body.id;
  await admin.post(`/api/productos/${para}/inventario`, { tipo: 'entrada', cantidad: 3 });
  const existenciaCentral = () => (central.db.prepare('SELECT existencia FROM inventario WHERE producto_id = ? AND sucursal_id = 1').get(para) || {}).existencia;
  for (let i = 0; i < 50 && existenciaCentral() !== 3; i += 1) await esperar(100);
  assert.equal(existenciaCentral(), 3);
  // Lo que vendía por semana antes del sistema (lo carga el arranque con su Eleventa): 10 por semana
  const lunes = lunesDe(new Date().toLocaleDateString('en-CA'));
  const historial = central.db.prepare('INSERT INTO demanda_historica (sucursal_id, producto_id, semana, piezas) VALUES (1, ?, ?, 10)');
  for (let k = 1; k <= 12; k += 1) historial.run(para, sumarDias(lunes, -7 * k));

  const r = await jefa.get('/api/recomendaciones?sucursal_id=1&dias=7');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const fila = r.body.pedir.productos.find((p) => p.id === para);
  assert.deepEqual([fila.hay, fila.por_semana, fila.pedir, fila.importe], [3, 10, 9, 90], 'para una semana: 12 con colchón, menos 3');
  const detalle = await jefa.get(`/api/recomendaciones/producto/${para}?sucursal_id=1&dias=7`);
  assert.equal(detalle.status, 200, JSON.stringify(detalle.body));
  assert.match(detalle.body.explicacion, /conviene pedir 9 piezas/);
  assert.equal((await admin.get('/api/recomendaciones')).status, 403, 'el administrador no las ve');
  assert.equal((await norte.get('/api/recomendaciones')).status, 403, 'el cajero tampoco');

  const nube = await crearNube(central);
  const token = await nube.vincular(Number(alta.body.id));
  const enCelular = await nube.pedir('GET', '/api/recomendaciones?sucursal_id=1&dias=7', { token });
  assert.equal(enCelular.status, 200, JSON.stringify(enCelular.body));
  assert.deepEqual(enCelular.body.pedir.productos.find((p) => p.id === para), fila, 'lo mismo que en la computadora');
  const detalleCelular = await nube.pedir('GET', `/api/recomendaciones/producto/${para}?sucursal_id=1&dias=7`, { token });
  assert.equal(detalleCelular.body.explicacion, detalle.body.explicacion);
  const tokenAdmin = await nube.vincular(1);
  assert.equal((await nube.pedir('GET', '/api/recomendaciones', { token: tokenAdmin })).status, 403);
  assert.deepEqual(nube.errores, []);
});
