'use strict';
// En la Revisión semanal y en el inicio del jefe, una semana en la que la farmacia todavía no tenía lista no sale
// como "No se contó": no había nada que contar. Desde la semana en que tiene lista, una semana sin inventario
// sí es una semana sin hacer; la de esta semana, mientras nadie empieza, está "por hacer".
const test = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword } = require('../../src/passwords');
const { escenarioCentral, entrar } = require('../helpers/escenario');
const { lunesDe, sumarDias } = require('../../supabase/functions/movil/recomendaciones.mjs');

test('semanas sin lista en la revisión semanal', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central'] });
  t.after(cerrarTodo);
  central.db.prepare("INSERT INTO usuarios_central (id, nombre, usuario, password_hash, rol, sucursal_id, activo, jefe) VALUES (9, 'La Jefa', 'jefa', ?, 'admin', 1, 1, 1)").run(hashPassword('1234'));
  const jefa = await entrar(servidores.central.base, 'jefa', '1234', { caja: false });
  const lunes = lunesDe(new Date().toLocaleDateString('en-CA'));
  const pasada = sumarDias(lunes, -7);
  const estados = (hoja) => hoja.semanas.map((s) => [s.desde, s.estado]);

  // Sur nunca ha tenido lista: ninguna semana cuenta como "no se contó"
  const sinLista = (await jefa.get(`/api/conteos/semana?sucursal_id=3&desde=${pasada}`)).body;
  assert.deepEqual([...new Set(sinLista.semanas.map((x) => x.estado))], ['sin_lista']);
  assert.deepEqual([sinLista.estado, sinLista.conteo, sinLista.totales_hoja.semanas_sin_hacer], ['sin_lista', null, 0]);

  // Norte tiene lista desde el miércoles de la semana pasada: las semanas de antes no son "sin hacer"; la pasada sí
  central.db.prepare("INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta) VALUES (80, '7501000000880', 'Algodón', 5, 10)").run();
  central.db.prepare('INSERT INTO conteo_lista (sucursal_id, producto_id, agregado) VALUES (2, 80, ?)').run(`${sumarDias(pasada, 2)}T15:00:00.000+00:00`);
  const conLista = (await jefa.get(`/api/conteos/semana?sucursal_id=2&desde=${pasada}`)).body;
  assert.deepEqual(estados(conLista), [
    [sumarDias(pasada, -21), 'sin_lista'],
    [sumarDias(pasada, -14), 'sin_lista'],
    [sumarDias(pasada, -7), 'sin_lista'],
    [pasada, 'no_se_hizo'],
  ]);
  assert.equal(conLista.totales_hoja.semanas_sin_hacer, 1);

  // Esta semana, mientras nadie empieza a contar, está por hacer (no "no se hizo")
  const estaSemana = (await jefa.get('/api/conteos/semana?sucursal_id=2')).body;
  assert.deepEqual([estaSemana.desde, estaSemana.esta_semana, estaSemana.estado], [lunes, lunes, 'pendiente']);
  // Y las semanas que todavía no llegan
  const futura = (await jefa.get(`/api/conteos/semana?sucursal_id=2&desde=${sumarDias(lunes, 7)}`)).body;
  assert.deepEqual(futura.semanas.slice(-2).map((s) => s.estado), ['pendiente', 'por_venir']);

  // En el inicio del jefe: la semana pasada de Norte no se hizo; la de Sur no tenía lista
  const inicio = (await jefa.get('/api/supervision/inicio?fresco=1')).body;
  const deSucursal = (id) => inicio.sucursales.find((s) => s.sucursal_id === id).inventario_semana;
  assert.deepEqual([deSucursal(2).anterior_estado, deSucursal(2).en_lista, deSucursal(2).conteo], ['no_se_hizo', 1, null]);
  assert.deepEqual([deSucursal(3).anterior_estado, deSucursal(3).en_lista], ['sin_lista', 0]);
});
