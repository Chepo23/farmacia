'use strict';
// "Bajo mínimo", "Agotados" y "En negativo" se cuentan igual en Reportes y en lo que ve el jefe (Movimientos):
// agotado = en 0; en negativo = menos de 0; bajo mínimo = tiene algo pero no más que su mínimo.
const test = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword } = require('../../src/passwords');
const { escenarioCentral, entrar } = require('../helpers/escenario');

test('el inventario se cuenta igual en Reportes y para el jefe', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central'] });
  t.after(cerrarTodo);
  central.db.prepare("INSERT INTO usuarios_central (id, nombre, usuario, password_hash, rol, sucursal_id, activo, jefe) VALUES (9, 'La Jefa', 'jefa', ?, 'admin', 1, 1, 1)")
    .run(hashPassword('1234'));
  // [existencia, mínimo] en Sucursal Norte
  const casos = [[0, 5], [-2, 5], [3, 5], [0, 0], [-1, 0], [10, 5]];
  casos.forEach(([existencia, minimo], i) => {
    const id = 50 + i;
    central.db.prepare('INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta) VALUES (?, ?, ?, 10, 20)').run(id, `75010000050${i}`, `Producto ${i}`);
    central.db.prepare('INSERT INTO inventario (producto_id, sucursal_id, existencia, minimo) VALUES (?, 2, ?, ?)').run(id, existencia, minimo);
  });

  const admin = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });
  const reporte = (await admin.get('/api/reportes/inventario?sucursal_id=2')).body;
  assert.deepEqual(
    [reporte.agotados, reporte.negativos, reporte.bajo_minimo, reporte.total_productos, reporte.total_unidades],
    [2, 2, 1, 2, 13],
  );
  const norte = reporte.por_sucursal.find((s) => s.sucursal === 'Sucursal Norte');
  assert.deepEqual([norte.agotados, norte.negativos, norte.bajo_minimo, norte.productos, norte.unidades], [2, 2, 1, 2, 13]);
  assert.equal(reporte.bajo_minimo_detalle.length, 3, 'por reponer: los que tienen mínimo y están en él o abajo');

  const jefa = await entrar(servidores.central.base, 'jefa', '1234', { caja: false });
  const supervision = await jefa.get('/api/supervision/inventario?fresco=1');
  assert.equal(supervision.status, 200, JSON.stringify(supervision.body));
  const deNorte = supervision.body.sucursales.find((s) => s.sucursal_id === 2);
  assert.deepEqual([deNorte.agotados, deNorte.negativos, deNorte.bajo_minimo, deNorte.productos, deNorte.piezas], [2, 2, 1, 2, 13]);
});
