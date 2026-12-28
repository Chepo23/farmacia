'use strict';
// Una farmacia con apoyos o pedidos en camino no se da de baja: después nadie podría recibirlos ni cancelarlos. Se
// dice cuáles son; ya resueltos, sí se da de baja.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar } = require('../helpers/escenario');

test('dar de baja una farmacia con algo en camino', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central'] });
  t.after(cerrarTodo);
  const admin = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });
  const apoyo = central.db.prepare("INSERT INTO apoyos (folio, origen_id, destino_id, estado, enviado) VALUES (7, 1, 3, 'enviado', datetime('now'))")
    .run().lastInsertRowid;

  const r = await admin.del('/api/admin/sucursales/3');
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.codigo, 'SUCURSAL_CON_PENDIENTES');
  assert.match(r.body.error, /apoyo folio 7 de Farmacia Central a Sucursal Sur/);
  assert.equal(central.db.prepare('SELECT activa FROM sucursales WHERE id = 3').get().activa, 1, 'sigue activa');

  central.db.prepare("UPDATE apoyos SET estado = 'recibido', recibido = datetime('now') WHERE id = ?").run(apoyo);
  const despues = await admin.del('/api/admin/sucursales/3');
  assert.equal(despues.status, 200, JSON.stringify(despues.body));
  assert.equal(central.db.prepare('SELECT activa FROM sucursales WHERE id = 3').get().activa, 0);
});
