'use strict';
// El lector escribe como un teclado: si el cursor está en la cantidad, el código de barras cae ahí. Aunque se le escape a
// la pantalla, el sistema no acepta 7,501,000,000,011 piezas, ni por la nube ni por la computadora de la farmacia.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar } = require('../helpers/escenario');
const { crearNube } = require('../helpers/nube');

const NORTE = 2;
const CODIGO = 7501000000011;
const LOTE = '/api/productos/inventario/lote';

test('un código de barras en la cantidad no se guarda como piezas', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central', 'norte'] });
  t.after(cerrarTodo);
  const { db } = central;
  db.prepare("INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta) VALUES (1, ?, 'Paracetamol', 5, 10)").run(String(CODIGO));
  db.prepare('INSERT INTO inventario (producto_id, sucursal_id, existencia, minimo) VALUES (1, 1, 50, 4), (1, 2, 20, 4)').run();
  db.prepare('INSERT INTO conteo_lista (sucursal_id, producto_id) VALUES (?, 1)').run(NORTE);
  const nube = await crearNube(central);
  const [celularCajero, celularAdmin] = [await nube.vincular(NORTE), await nube.vincular(1)];
  const cajero = await entrar(servidores.norte.base, 'cajero2', '1234', { caja: false });
  const admin = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });
  const norte = () => ({ ...db.prepare('SELECT existencia, minimo FROM inventario WHERE producto_id = 1 AND sucursal_id = 2').get() });

  const VIAS = {
    'por la nube': {
      cajero: (metodo, ruta, cuerpo) => nube.pedir(metodo, ruta, { token: celularCajero, cuerpo }),
      admin: (metodo, ruta, cuerpo) => nube.pedir(metodo, ruta, { token: celularAdmin, cuerpo }),
    },
    'por la computadora': {
      cajero: (metodo, ruta, cuerpo) => cajero[metodo.toLowerCase()](ruta, cuerpo),
      admin: (metodo, ruta, cuerpo) => admin[metodo.toLowerCase()](ruta, cuerpo),
    },
  };
  const conteo = (await VIAS['por la nube'].cajero('GET', '/api/conteos/hoy')).body;

  // n: las piezas que se mandan
  const CAPTURAS = {
    'una entrada': ['cajero', LOTE, (n) => ({ tipo: 'entrada', sucursal_id: NORTE, renglones: [{ producto_id: 1, cantidad: n }] })],
    'un conteo': ['cajero', LOTE, (n) => ({ tipo: 'conteo', sucursal_id: NORTE, renglones: [{ producto_id: 1, contado: n, existencia_al_contar: 20 }] })],
    'el conteo del día': ['cajero', `/api/conteos/${conteo.id}/contar`, (n) => ({ renglon_id: conteo.renglones[0].id, contado: n })],
    'una merma': ['cajero', '/api/productos/1/inventario', (n) => ({ tipo: 'salida', cantidad: n, sucursal_id: NORTE })],
    'un ajuste': ['admin', '/api/productos/1/inventario', (n) => ({ tipo: 'ajuste', cantidad: n, sucursal_id: NORTE })],
    'el mínimo': ['admin', '/api/productos/1/inventario', (n) => ({ tipo: 'ajuste', cantidad: 20, minimo: n, sucursal_id: NORTE })],
    'un producto nuevo': ['cajero', '/api/productos', (n) => ({ codigo_barras: '7509999000011', descripcion: 'Jarabe', precio_venta: 48, existencia_inicial: n, sucursal_id: NORTE })],
    'una cotización': ['admin', '/api/cotizaciones', (n) => ({ destino_sucursal_id: NORTE, renglones: [{ producto_id: 1, cantidad: n, precio_unitario: 10 }] })],
  };
  const rechazada = (r, nombre) => {
    assert.equal(r.status, 400, `${nombre}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.error, /^7501000000011 parece un código de barras/, nombre);
  };
  for (const [via, pedir] of Object.entries(VIAS)) {
    await t.test(via, async () => {
      for (const [nombre, [quien, ruta, cuerpo]] of Object.entries(CAPTURAS)) {
        rechazada(await pedir[quien]('POST', ruta, cuerpo(CODIGO)), nombre);
        rechazada(await pedir[quien]('POST', ruta, cuerpo(String(CODIGO))), `${nombre} (como texto)`);
      }
      assert.deepEqual(norte(), { existencia: 20, minimo: 4 });
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM movimientos_inventario').get().n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM productos').get().n, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cotizaciones').get().n, 0);
      assert.equal(db.prepare('SELECT contado FROM conteo_detalle').get().contado, null);
    });
  }

  await t.test('apoyos y pedidos, al agregar y al corregir', async () => {
    const apoyo = (await admin.post('/api/apoyos', { destino_id: NORTE })).body;
    const pedido = (await cajero.post('/api/pedidos', {})).body;
    for (const [quien, ruta] of [[admin, `/api/apoyos/${apoyo.id}/renglones`], [cajero, `/api/pedidos/${pedido.id}/renglones`]]) {
      rechazada(await quien.post(ruta, { producto_id: 1, cantidad: CODIGO }), ruta);
      const { renglones } = (await quien.post(ruta, { producto_id: 1, cantidad: 3 })).body;
      rechazada(await quien.put(`${ruta}/${renglones[0].id}`, { cantidad: CODIGO }), ruta);
      const tabla = ruta.includes('apoyos') ? 'apoyo_detalle' : 'pedido_detalle';
      assert.equal(db.prepare(`SELECT cantidad FROM ${tabla}`).get().cantidad, 3);
    }
  });

  await t.test('lo que ya se había guardado así se corrige contando', async () => {
    for (const pedir of Object.values(VIAS)) {
      db.prepare('UPDATE inventario SET existencia = ? WHERE sucursal_id = 2').run(CODIGO);
      const r = await pedir.cajero('POST', LOTE, { tipo: 'conteo', sucursal_id: NORTE, renglones: [{ producto_id: 1, contado: 18, existencia_al_contar: CODIGO }] });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(norte().existencia, 18);
    }
  });

  await t.test('una cantidad grande de verdad sí pasa', async () => {
    const r = await VIAS['por la nube'].cajero('POST', LOTE, { tipo: 'entrada', sucursal_id: NORTE, renglones: [{ producto_id: 1, cantidad: 100000 }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(norte().existencia, 100018);
  });
});
