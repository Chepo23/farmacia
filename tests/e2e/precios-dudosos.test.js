'use strict';
// Un precio que parece error (en $0, abajo del costo, mayoreo que no es más barato, caja más cara que sus piezas) no se
// guarda sin que lo confirmen; confirmado, sí. Editar otra cosa de un producto no pregunta por su precio.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar } = require('../helpers/escenario');
const { crearNube } = require('../helpers/nube');

const base = { departamento: '', usa_inventario: true, precio_mayoreo: '', cantidad_mayoreo: '' };

test('precios que parecen error', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central'] });
  const nube = await crearNube(central);
  t.after(cerrarTodo);
  const admin = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });

  await t.test('en la computadora', async () => {
    const enCero = { ...base, codigo_barras: '7501000000611', descripcion: 'Gasas estériles', precio_costo: 20, precio_venta: 0 };
    const r = await admin.post('/api/productos', enCero);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.codigo, 'PRECIO_DUDOSO');
    assert.deepEqual(r.body.avisos, ['El precio de venta es $0.']);
    const confirmado = await admin.post('/api/productos', { ...enCero, confirmar_precio: true });
    assert.equal(confirmado.status, 200, JSON.stringify(confirmado.body));
    const id = confirmado.body.id;
    // Cambiar solo el nombre no pregunta por el precio (aunque siga en $0)
    const nombre = await admin.put(`/api/productos/${id}`, { ...enCero, descripcion: 'Gasas estériles 10 x 10' });
    assert.equal(nombre.status, 200, JSON.stringify(nombre.body));
    // Abajo del costo y un mayoreo que no es más barato
    const abajo = await admin.put(`/api/productos/${id}`, { ...enCero, precio_venta: 15, precio_mayoreo: 18, cantidad_mayoreo: 10 });
    assert.equal(abajo.status, 409);
    assert.deepEqual(abajo.body.avisos, ['Se vende abajo del costo ($15.00 contra $20.00 de costo).', 'El mayoreo ($18.00) no es más barato que el precio normal ($15.00).']);
    assert.equal((await admin.put(`/api/productos/${id}`, { ...enCero, precio_venta: 35, precio_mayoreo: 30, cantidad_mayoreo: 10 })).status, 200, 'un precio normal no pregunta');
    // La caja más cara que sus piezas sueltas
    const caja = await admin.put(`/api/productos/${id}`, { ...enCero, precio_venta: 35, piezas_caja: 3, precio_caja: 120 });
    assert.deepEqual(caja.body.avisos, ['La caja ($120.00) cuesta más que sus 3 piezas sueltas ($105.00).']);
  });

  await t.test('en el celular', async () => {
    const token = await nube.vincular(1);
    const alta = { codigo_barras: '7501000000622', descripcion: 'Venda elástica', precio_costo: 30, precio_venta: 25, usa_inventario: true, sucursal_id: 1 };
    const r = await nube.pedir('POST', '/api/productos', { token, cuerpo: alta });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.codigo, 'PRECIO_DUDOSO');
    assert.match(r.body.error, /abajo del costo/);
    const confirmado = await nube.pedir('POST', '/api/productos', { token, cuerpo: { ...alta, confirmar_precio: true } });
    assert.equal(confirmado.status, 200, JSON.stringify(confirmado.body));
    const id = central.db.prepare("SELECT id FROM productos WHERE codigo_barras = '7501000000622'").get().id;
    const cambio = { ...alta, departamento: '', precio_mayoreo: '', cantidad_mayoreo: '' };
    assert.equal((await nube.pedir('PUT', `/api/productos/${id}`, { token, cuerpo: { ...cambio, descripcion: 'Venda elástica 10 cm' } })).status, 200, 'cambiar el nombre no pregunta');
    const cero = await nube.pedir('PUT', `/api/productos/${id}`, { token, cuerpo: { ...cambio, precio_venta: 0 } });
    assert.equal(cero.status, 409);
    assert.equal((await nube.pedir('PUT', `/api/productos/${id}`, { token, cuerpo: { ...cambio, precio_venta: 45 } })).status, 200);
    assert.deepEqual(nube.errores, []);
  });
});
