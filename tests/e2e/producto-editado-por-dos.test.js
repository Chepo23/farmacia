'use strict';
// Dos personas editan el mismo producto al mismo tiempo: lo que una no tocó no regresa lo que cambió la otra; si las
// dos cambian lo mismo a cosas distintas, se avisa en lugar de encimarlo (en la computadora y en el celular).
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar } = require('../helpers/escenario');
const { crearNube } = require('../helpers/nube');

test('un producto editado por dos personas', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central'] });
  const nube = await crearNube(central);
  t.after(cerrarTodo);
  central.db.prepare("INSERT INTO productos (id, codigo_barras, descripcion, departamento, precio_costo, precio_venta) VALUES (60, '7501000000600', 'Jarabe para la tos', '', 10, 20)").run();
  const producto = () => central.db.prepare('SELECT descripcion, precio_venta FROM productos WHERE id = 60').get();
  const comoEstaba = { codigo_barras: '7501000000600', descripcion: 'Jarabe para la tos', departamento: '', precio_costo: 10, precio_venta: 20, precio_mayoreo: null, cantidad_mayoreo: null, usa_inventario: true };
  const formulario = (cambios) => ({ ...comoEstaba, precio_mayoreo: '', cantidad_mayoreo: '', ...cambios, original: comoEstaba });

  await t.test('en la computadora', async () => {
    const ana = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });
    // Una cambia el nombre…
    assert.equal((await ana.put('/api/productos/60', formulario({ descripcion: 'Jarabe para la tos 120 ml' }))).status, 200);
    // …y otra, que lo abrió antes, cambia solo el precio: el nombre nuevo no se pierde
    const precio = await ana.put('/api/productos/60', formulario({ precio_venta: 25 }));
    assert.equal(precio.status, 200, JSON.stringify(precio.body));
    assert.deepEqual({ ...producto() }, { descripcion: 'Jarabe para la tos 120 ml', precio_venta: 25 });
    // Las dos cambiaron el precio a cosas distintas: se avisa y no se guarda
    const choque = await ana.put('/api/productos/60', formulario({ precio_venta: 30 }));
    assert.equal(choque.status, 409, JSON.stringify(choque.body));
    assert.equal(choque.body.codigo, 'PRODUCTO_CAMBIADO');
    assert.match(choque.body.error, /alguien más cambió el precio de venta/);
    assert.equal(producto().precio_venta, 25);
  });

  await t.test('en el celular', async () => {
    const token = await nube.vincular(1);
    const ahora = { ...comoEstaba, descripcion: 'Jarabe para la tos 120 ml', precio_venta: 25 };
    // El celular abrió el producto antes de que le cambiaran el nombre y solo cambia el costo
    const r = await nube.pedir('PUT', '/api/productos/60', {
      token, cuerpo: { ...comoEstaba, precio_venta: 25, precio_costo: 12, precio_mayoreo: '', cantidad_mayoreo: '', original: { ...comoEstaba, precio_venta: 25 } },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(producto().descripcion, ahora.descripcion, 'el nombre nuevo no se regresa');
    const choque = await nube.pedir('PUT', '/api/productos/60', { token, cuerpo: { ...comoEstaba, precio_venta: 40, precio_mayoreo: '', cantidad_mayoreo: '', original: comoEstaba } });
    assert.equal(choque.status, 409);
    assert.equal(choque.body.codigo, 'PRODUCTO_CAMBIADO');
    assert.deepEqual(nube.errores, []);
  });
});
