'use strict';
// En la Revisión semanal, los turnos de una farmacia que todavía no tenía lista no salen como "No se contó": no había
// nada que contar. Desde que tiene lista, un turno sin conteo sí es un turno sin hacer.
const test = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword } = require('../../src/passwords');
const { escenarioCentral, entrar } = require('../helpers/escenario');

const lunesDe = (dia) => {
  const f = new Date(`${dia}T12:00:00Z`);
  f.setUTCDate(f.getUTCDate() - ((f.getUTCDay() + 6) % 7));
  return f.toISOString().slice(0, 10);
};
const sumar = (dia, n) => {
  const f = new Date(`${dia}T12:00:00Z`);
  f.setUTCDate(f.getUTCDate() + n);
  return f.toISOString().slice(0, 10);
};

test('turnos sin lista en la revisión semanal', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central'] });
  t.after(cerrarTodo);
  central.db.prepare("INSERT INTO usuarios_central (id, nombre, usuario, password_hash, rol, sucursal_id, activo, jefe) VALUES (9, 'La Jefa', 'jefa', ?, 'admin', 1, 1, 1)").run(hashPassword('1234'));
  const jefa = await entrar(servidores.central.base, 'jefa', '1234', { caja: false });
  const semanaPasada = sumar(lunesDe(new Date().toLocaleDateString('en-CA')), -7);

  // Sur nunca ha tenido lista: ningún turno de la semana pasada cuenta como "no se contó"
  const sinLista = (await jefa.get(`/api/conteos/semana?sucursal_id=3&desde=${semanaPasada}`)).body;
  assert.deepEqual([...new Set(sinLista.turnos.map((x) => x.estado))], ['sin_lista']);
  assert.equal(sinLista.totales.turnos_sin_hacer, 0);

  // Norte tiene lista desde el miércoles de la semana pasada: lo de antes no es "sin hacer", lo de después sí
  central.db.prepare("INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta) VALUES (80, '7501000000880', 'Algodón', 5, 10)").run();
  central.db.prepare('INSERT INTO conteo_lista (sucursal_id, producto_id, agregado) VALUES (2, 80, ?)').run(`${sumar(semanaPasada, 2)}T15:00:00.000+00:00`);
  const conLista = (await jefa.get(`/api/conteos/semana?sucursal_id=2&desde=${semanaPasada}`)).body;
  const estado = (dia, turno) => conLista.turnos.find((x) => x.fecha === dia && x.turno === turno).estado;
  assert.equal(estado(semanaPasada, 'manana'), 'sin_lista', 'el lunes todavía no había lista');
  assert.equal(estado(sumar(semanaPasada, 3), 'tarde'), 'no_se_hizo', 'el jueves ya había lista y nadie contó');
  assert.ok(conLista.totales.turnos_sin_hacer >= 8 && conLista.totales.turnos_sin_hacer <= 10, `sin hacer: ${conLista.totales.turnos_sin_hacer}`);
});
