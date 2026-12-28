'use strict';
// Un producto sin precio en el catálogo no se cobra en $0 por descuido: el cajero le pone precio en la venta o
// confirma que no se cobra, y en los dos casos le queda avisado al jefe.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioLocal, entrar } = require('../helpers/escenario');

test('nada sale en $0 sin preguntar', async (t) => {
  const { servidor, cerrarTodo } = await escenarioLocal();
  t.after(cerrarTodo);
  const admin = await entrar(servidor.base, 'admin', 'admin');
  const nuevo = await admin.post('/api/admin/usuarios', { nombre: 'Jefa', usuario: 'jefa', password: '9876', rol: 'jefe', sucursal_id: 1 });
  assert.equal(nuevo.status, 200, JSON.stringify(nuevo.body));
  const jefa = await entrar(servidor.base, 'jefa', '9876', { caja: false });
  const alta = async (datos) => {
    // Los precios de estas pruebas son a propósito (en $0…): se confirman, como en la pantalla
    const r = await admin.post('/api/productos', { existencia_inicial: 10, confirmar_precio: true, ...datos });
    assert.ok(r.body.id, JSON.stringify(r.body));
    return r.body.id;
  };
  const jarabe = await alta({ codigo_barras: '7501000000301', descripcion: 'Jarabe nuevo', precio_costo: 0, precio_venta: 0 });
  const conCosto = await alta({ codigo_barras: '7501000000302', descripcion: 'Pomada nueva', precio_costo: 20, precio_venta: 0 });
  const para = await alta({ codigo_barras: '7501000000303', descripcion: 'Paracetamol', precio_costo: 8, precio_venta: 25 });
  const cobrar = (partidas, mas = {}) => admin.post('/api/ventas', { partidas, forma_pago: 'efectivo', pago: 1000, ...mas });
  const existencia = async (id) => (await admin.get(`/api/productos?ids=${id}`)).body[0].existencia_local;
  const avisos = async (tipo) => (await jefa.get('/api/bitacora?grupo=alertas')).body.cambios.filter((c) => c.tipo === tipo);

  await t.test('sin precio y sin confirmar no se guarda nada', async () => {
    const r = await cobrar([{ producto_id: para, cantidad: 1 }, { producto_id: jarabe, cantidad: 1 }], { total_esperado: 25 });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.codigo, 'SIN_PRECIO');
    assert.match(r.body.error, /"Jarabe nuevo" no tiene precio/);
    assert.equal((await admin.get('/api/ventas')).body.length, 0);
    assert.equal(await existencia(jarabe), 10);
    assert.equal(await existencia(para), 10);
  });

  await t.test('con el precio que le puso el cajero se cobra normal, y el jefe ve que le falta su precio', async () => {
    const r = await cobrar([{ producto_id: jarabe, cantidad: 2, precio_manual: 35 }], { total_esperado: 70 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.total, 70);
    const venta = (await admin.get(`/api/ventas/${r.body.ventaId}`)).body;
    assert.deepEqual([venta.partidas[0].precio_unitario, venta.partidas[0].importe, venta.partidas[0].descuento, venta.ahorro], [35, 70, 0, 0]);
    const [aviso] = await avisos('precio_en_venta');
    assert.equal(aviso.descripcion, `Folio ${r.body.folio}: Jarabe nuevo sin precio → $35.00 (2)`);
    const abajo = await cobrar([{ producto_id: conCosto, cantidad: 1, precio_manual: 15 }]);
    assert.equal(abajo.body.codigo, 'ABAJO_DEL_COSTO', 'si tiene costo, tampoco abajo de él');
  });

  await t.test('si confirma que no se cobra, sale del inventario y el jefe lo ve', async () => {
    const r = await cobrar([{ producto_id: para, cantidad: 1 }, { producto_id: jarabe, cantidad: 3, en_cero: true }], { total_esperado: 25 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.total, 25);
    assert.equal(await existencia(jarabe), 5);
    const [aviso] = await avisos('venta_en_cero');
    assert.equal(aviso.titulo, 'Producto vendido en $0');
    assert.equal(aviso.descripcion, `Folio ${r.body.folio}: no se cobró Jarabe nuevo (3)`);
    // Confirmar uno no confirma los demás
    const otro = await cobrar([{ producto_id: jarabe, cantidad: 1, en_cero: true }, { producto_id: conCosto, cantidad: 1 }]);
    assert.match(otro.body.error, /"Pomada nueva" no tiene precio/);
  });

  await t.test('en un cóctel no se pregunta: se cobra el precio del cóctel', async () => {
    const coctel = { id: 0, grupo: 1, precio: 200 };
    const r = await cobrar([{ producto_id: para, cantidad: 1, coctel }, { producto_id: jarabe, cantidad: 1, coctel }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.total, 200);
    assert.equal((await avisos('venta_en_cero')).length, 1, 'no es un regalo');
  });

  await t.test('lo que sí tiene precio nunca sale en $0, aunque lo pidan', async () => {
    const r = await cobrar([{ producto_id: para, cantidad: 1, en_cero: true }]);
    assert.equal(r.body.total, 25);
  });
});
