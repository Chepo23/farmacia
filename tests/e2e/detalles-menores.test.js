'use strict';
// Detalles menores del documento de pruebas: contraseñas con espacios, departamentos y productos sin código repetidos,
// el total de la lista de productos y el nombre de un producto que se dio de baja con el ticket abierto.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar, abrirCaja } = require('../helpers/escenario');

test('detalles menores', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central'] });
  t.after(cerrarTodo);
  const admin = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });

  await t.test('una contraseña con espacios al principio o al final se rechaza (antes se recortaba)', async () => {
    const r = await admin.post('/api/admin/usuarios', { nombre: 'Ana López', usuario: 'ana', password: 'abcd  ', rol: 'cajero', sucursal_id: 2 });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /no puede empezar ni terminar con espacios/);
  });

  await t.test('un departamento con el mismo nombre (sin importar acentos ni mayúsculas) no se repite', async () => {
    assert.equal((await admin.post('/api/departamentos', { nombre: 'Material de curación' })).status, 200);
    const repetido = await admin.post('/api/departamentos', { nombre: 'material de  CURACION ' });
    assert.equal(repetido.status, 400);
    assert.match(repetido.body.error, /Ya existe el departamento "Material de curación"/);
  });

  await t.test('un producto sin código con el mismo nombre no se repite', async () => {
    const base = { departamento: '', precio_costo: 5, precio_venta: 12, usa_inventario: true, precio_mayoreo: '', cantidad_mayoreo: '', codigo_barras: '' };
    assert.equal((await admin.post('/api/productos', { ...base, descripcion: 'Gasa estéril 10 x 10' })).status, 200);
    const repetido = await admin.post('/api/productos', { ...base, descripcion: 'gasa esteril 10 x 10' });
    assert.equal(repetido.status, 400);
    assert.equal(repetido.body.codigo, 'PRODUCTO_REPETIDO');
  });

  await t.test('la lista de productos dice cuántos hay en total', async () => {
    for (let i = 0; i < 4; i += 1) {
      central.db.prepare('INSERT INTO productos (codigo_barras, descripcion, precio_costo, precio_venta) VALUES (?, ?, 5, 10)').run(`75010000081${i}`, `Venda ${i}`);
    }
    await admin.get('/api/productos'); // se pone al día la copia de esta computadora
    const r = await admin.get('/api/productos?con_total=1&limite=2');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.productos.length, 2);
    assert.ok(r.body.total >= 5, `total ${r.body.total}`);
    assert.ok(Array.isArray((await admin.get('/api/productos?limite=2')).body), 'sin con_total sigue siendo la lista');
  });

  await t.test('cobrar un producto que se dio de baja dice cuál es', async () => {
    const alta = await admin.post('/api/productos', { codigo_barras: '7501000000777', descripcion: 'Jarabe de prueba', departamento: '', precio_costo: 10, precio_venta: 30, usa_inventario: false, precio_mayoreo: '', cantidad_mayoreo: '' });
    assert.equal(alta.status, 200, JSON.stringify(alta.body));
    await abrirCaja(admin);
    assert.equal((await admin.del(`/api/productos/${alta.body.id}`)).status, 200);
    const venta = await admin.post('/api/ventas', { partidas: [{ producto_id: alta.body.id, cantidad: 1 }], forma_pago: 'efectivo', pago: 50 });
    assert.equal(venta.status, 400);
    assert.equal(venta.body.codigo, 'PRODUCTO_BAJA');
    assert.match(venta.body.error, /"Jarabe de prueba" se dio de baja/);
  });
});
