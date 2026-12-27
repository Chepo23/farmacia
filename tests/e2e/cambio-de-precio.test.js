'use strict';
// Un precio cambia (o la cotización vence) mientras la venta ya está en la pantalla: nunca se guarda otro
// total del que vio el cajero. La caja recibe el total nuevo y vuelve a preguntar.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar } = require('../helpers/escenario');

test('si el total ya no es el que vio el cajero, no se cobra otra cosa', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['norte'] });
  t.after(cerrarTodo);
  const db = central.db;
  db.prepare("INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta, precio_mayoreo, cantidad_mayoreo) VALUES (1, '7501000000017', 'Paracetamol', 8, 25, 20, 10)").run();
  db.prepare("INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta, piezas_caja, precio_caja) VALUES (2, '7501000000024', 'Ketorolaco ampolleta', 9, 30, 3, 80)").run();
  db.prepare('INSERT INTO inventario (producto_id, sucursal_id, existencia) VALUES (1, 2, 100), (2, 2, 100)').run();
  const caja = await entrar(servidores.norte.base, 'cajero2', '1234');
  const precio = (valor) => db.prepare('UPDATE productos SET precio_venta = ? WHERE id = 1').run(valor);
  const existencia = () => db.prepare('SELECT existencia FROM inventario WHERE producto_id = 1 AND sucursal_id = 2').get().existencia;
  const cobrar = (body) => caja.post('/api/ventas', { partidas: [{ producto_id: 1, cantidad: 1 }], ...body });
  const ventas = async () => (await caja.get('/api/ventas')).body;

  await t.test('con tarjeta: se ve $25, ya cuesta $30 y no se guarda ninguna de las dos', async () => {
    precio(30);
    const r = await cobrar({ forma_pago: 'tarjeta', pago: 25, total_esperado: 25 });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.codigo, 'PRECIO_CAMBIO');
    assert.equal(r.body.total, 30, 'la caja sabe cuánto es ahora');
    assert.match(r.body.error, /\$25\.00.*\$30\.00/);
    assert.equal((await ventas()).length, 0);
    assert.equal(existencia(), 100, 'no se descontó nada');
    // El cajero ve el total nuevo y lo cobra
    const buena = await cobrar({ forma_pago: 'tarjeta', pago: 30, total_esperado: 30 });
    assert.equal(buena.status, 200, JSON.stringify(buena.body));
    assert.equal(buena.body.total, 30);
    assert.equal(existencia(), 99);
  });

  await t.test('en efectivo, suba o baje', async () => {
    precio(25);
    const baja = await cobrar({ forma_pago: 'efectivo', pago: 50, total_esperado: 30 });
    assert.equal(baja.body.codigo, 'PRECIO_CAMBIO', 'si bajó también: el cambio que se dijo ya no es');
    assert.equal(baja.body.total, 25);
    precio(60);
    const sube = await cobrar({ forma_pago: 'efectivo', pago: 50, total_esperado: 25 });
    assert.equal(sube.body.codigo, 'PRECIO_CAMBIO', 'no dice que el pago es menor: dice que cambió el precio');
    precio(25);
    assert.equal((await cobrar({ forma_pago: 'efectivo', pago: 50, total_esperado: 25 })).body.cambio, 25);
  });

  await t.test('mayoreo, caja completa, precio especial y artículo común suman lo mismo que en la pantalla', async () => {
    const r = await caja.post('/api/ventas', {
      partidas: [
        { producto_id: 1, cantidad: 12 }, // mayoreo por cantidad: 12 x 20
        { producto_id: 2, cantidad: 2, caja: true }, // 2 x 80
        { producto_id: 2, cantidad: 1.5, precio_manual: 27.33 }, // 41.00 (40.995)
        { comun: true, descripcion: 'Jeringa suelta', cantidad: 3, precio: 4.5 }, // 13.50
      ],
      forma_pago: 'tarjeta', pago: 0, total_esperado: 454.5,
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.total, 454.5);
  });

  await t.test('la cotización venció mientras se cobraba: avisa, y no la aparta', async () => {
    db.prepare(`INSERT INTO cotizaciones (id, folio, creado_por, origen_sucursal_id, destino_sucursal_id, estado, total, vigente_hasta, creado)
      VALUES (1, 1, 1, 1, 2, 'enviada', 18, ?, ?)`).run(new Date(Date.now() - 60000).toISOString(), new Date(Date.now() - 86400000).toISOString());
    db.prepare("INSERT INTO cotizacion_detalle (cotizacion_id, producto_id, descripcion, cantidad, precio_unitario, precio_lista, importe) VALUES (1, 1, 'Paracetamol', 1, 18, 25, 18)").run();
    const r = await cobrar({ forma_pago: 'efectivo', pago: 20, cotizacion_id: 1, total_esperado: 18 });
    assert.equal(r.body.codigo, 'PRECIO_CAMBIO', JSON.stringify(r.body));
    assert.deepEqual([r.body.total, r.body.cotizacion.vigente], [25, false]);
    assert.equal(db.prepare('SELECT estado FROM cotizaciones WHERE id = 1').get().estado, 'enviada');
    const buena = await cobrar({ forma_pago: 'efectivo', pago: 25, cotizacion_id: 1, total_esperado: 25 });
    assert.equal(buena.status, 200, JSON.stringify(buena.body));
  });

  await t.test('un total imposible (un código en el precio) no se guarda', async () => {
    const antes = (await ventas()).length;
    const r = await caja.post('/api/ventas', {
      partidas: [{ comun: true, descripcion: 'Curita', cantidad: 1, precio: 7501000000017 }], forma_pago: 'tarjeta', pago: 0,
    });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.match(r.body.error, /escaneó/);
    assert.equal((await ventas()).length, antes);
  });

  await t.test('sin el total de la pantalla se cobra como siempre', async () => {
    precio(26);
    assert.equal((await cobrar({ forma_pago: 'tarjeta', pago: 0 })).body.total, 26);
  });
});
