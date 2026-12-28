'use strict';
// El historial (kardex) de un producto: el jefe y el administrador de la central ven el de cualquier farmacia; los
// demás, solo el de la suya, aunque pidan otra (en la computadora y en el celular).
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar } = require('../helpers/escenario');
const { crearNube } = require('../helpers/nube');

test('el historial de un producto: cada quien ve el de su farmacia', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central', 'norte'] });
  const nube = await crearNube(central);
  t.after(cerrarTodo);
  central.db.prepare("INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta) VALUES (77, '7501000000777', 'Producto de historial', 5, 10)").run();
  const mov = central.db.prepare("INSERT INTO movimientos_inventario (producto_id, sucursal_id, tipo, cantidad, usuario_id, nota) VALUES (77, ?, 'entrada', ?, 1, ?)");
  mov.run(1, 5, 'Entrada en la central');
  mov.run(2, 3, 'Entrada en Norte');
  const farmacias = (r) => [...new Set(r.body.movimientos.map((m) => Number(m.sucursal_id)))].sort();

  await t.test('en la computadora', async () => {
    const cajero = await entrar(servidores.norte.base, 'cajero2', '1234', { caja: false });
    const pidioOtra = await cajero.get('/api/productos/77/kardex?sucursal_id=1');
    assert.equal(pidioOtra.status, 200, JSON.stringify(pidioOtra.body));
    assert.deepEqual(farmacias(pidioOtra), [2], 'solo lo de Norte');
    assert.deepEqual(farmacias(await cajero.get('/api/productos/77/kardex')), [2]);
    const admin = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });
    assert.deepEqual(farmacias(await admin.get('/api/productos/77/kardex')), [1, 2], 'el administrador de la central ve todas');
    assert.deepEqual(farmacias(await admin.get('/api/productos/77/kardex?sucursal_id=2')), [2]);
  });

  await t.test('en el celular', async () => {
    const cajero = await nube.vincular(2);
    const pidioOtra = await nube.pedir('GET', '/api/productos/77/kardex?sucursal_id=1', { token: cajero });
    assert.equal(pidioOtra.status, 200, JSON.stringify(pidioOtra.body));
    assert.deepEqual(farmacias(pidioOtra), [2]);
    const admin = await nube.vincular(1);
    assert.deepEqual(farmacias(await nube.pedir('GET', '/api/productos/77/kardex', { token: admin })), [1, 2]);
    assert.deepEqual(nube.errores, []);
  });
});
