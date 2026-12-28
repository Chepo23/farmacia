'use strict';
// Una venta que no se pudo terminar (por ejemplo, otro producto del ticket ya no tiene existencia) se borra como si
// no hubiera pasado: el préstamo que cobraba vuelve a quedar pendiente y la central nunca la ve, aunque el internet
// esté lento y la subida automática corra mientras tanto.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { hashPassword } = require('../../src/passwords');
const { iniciarCentralFalsa, sembrarBase } = require('../helpers/central-falsa');
const { iniciarServidor } = require('../helpers/servidor');
const { SUCURSALES, entrar } = require('../helpers/escenario');

const esperar = (ms) => new Promise((listo) => setTimeout(listo, ms));

// Delante de la central: deja hacer lenta una consulta en particular (internet lento)
function iniciarProxy(destino) {
  const estado = { retraso: null };
  const servidor = http.createServer((req, res) => {
    const partes = [];
    req.on('data', (c) => partes.push(c));
    req.on('end', async () => {
      const ms = estado.retraso ? estado.retraso(req) : 0;
      if (ms) await esperar(ms);
      const url = new URL(req.url, destino);
      const salida = http.request(url, { method: req.method, headers: { ...req.headers, host: url.host } }, (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      });
      salida.on('error', () => res.destroy());
      salida.end(Buffer.concat(partes));
    });
  });
  return new Promise((listo) => servidor.listen(0, '127.0.0.1', () => listo({
    url: `http://127.0.0.1:${servidor.address().port}`,
    estado,
    cerrar: () => new Promise((r) => servidor.close(() => r())),
  })));
}

test('una venta que falla no deja rastro', async (t) => {
  const central = await iniciarCentralFalsa();
  sembrarBase(central.db, {
    sucursales: SUCURSALES,
    usuarios: [
      { id: 2, nombre: 'Cajero Norte', usuario: 'cajero2', password_hash: hashPassword('1234'), rol: 'cajero', sucursal_id: 2, activo: true },
    ],
    productos: [
      { id: 10, codigo_barras: '7501000000404', descripcion: 'Amoxicilina 500 mg', precio_costo: 40, precio_venta: 89 },
      { id: 11, codigo_barras: '7501000000202', descripcion: 'Ibuprofeno 400 mg', precio_costo: 12, precio_venta: 30 },
      { id: 12, codigo_barras: '7501000000303', descripcion: 'Paracetamol 500 mg', precio_costo: 10, precio_venta: 25 },
    ],
    inventario: [
      { producto_id: 10, sucursal_id: 2, existencia: 10 },
      { producto_id: 11, sucursal_id: 2, existencia: 5 },
      { producto_id: 12, sucursal_id: 2, existencia: 20 },
    ],
  });
  const proxy = await iniciarProxy(central.url);
  const pc = await iniciarServidor({ nombre: 'venta-que-falla', centralUrl: proxy.url });
  t.after(async () => {
    await pc.cerrar();
    await proxy.cerrar();
    await central.cerrar();
  });
  const caja = await entrar(pc.base, 'cajero2', '1234');
  const ventasEnCentral = () => central.db.prepare('SELECT COUNT(*) AS n FROM ventas').get().n;

  await t.test('el préstamo que se cobraba vuelve a quedar pendiente', async () => {
    const cliente = (await caja.post('/api/clientes', { nombre: 'Farmacia Guadalupe' })).body.id;
    const prestamo = await caja.post('/api/prestamos', { cliente_id: cliente, partidas: [{ producto_id: 10, cantidad: 2 }] });
    assert.equal(prestamo.status, 200, JSON.stringify(prestamo.body));
    const detalle = prestamo.body.renglones[0].id;
    // Otra caja vendió el ibuprofeno mientras tanto: en la central solo queda 1
    central.db.prepare('UPDATE inventario SET existencia = 1 WHERE producto_id = 11 AND sucursal_id = 2').run();
    const fallida = await caja.post('/api/ventas', {
      partidas: [{ producto_id: 10, cantidad: 2, prestamo_detalle_id: detalle, precio_manual: 40 }, { producto_id: 11, cantidad: 3 }],
      forma_pago: 'efectivo', pago: 500,
    });
    assert.equal(fallida.status, 400, JSON.stringify(fallida.body));
    const despues = (await caja.get(`/api/prestamos/${prestamo.body.id}`)).body;
    assert.deepEqual(despues.renglones.map((d) => [d.cobrado, d.pendiente]), [[0, 2]], 'no quedó cobrado');
    assert.equal(despues.historial.filter((h) => h.tipo === 'cobro').length, 0);
    // Y se puede volver a cobrar
    const otra = await caja.post('/api/ventas', {
      partidas: [{ producto_id: 10, cantidad: 2, prestamo_detalle_id: detalle, precio_manual: 40 }],
      forma_pago: 'efectivo', pago: 500,
    });
    assert.equal(otra.status, 200, JSON.stringify(otra.body));
    const cobrado = (await caja.get(`/api/prestamos/${prestamo.body.id}`)).body;
    assert.deepEqual(cobrado.renglones.map((d) => [d.cobrado, d.pendiente]), [[2, 0]]);
    assert.equal((await caja.get('/api/ventas')).body.length, 1, 'solo la venta que sí se hizo');
  });

  await t.test('con el internet lento, la central no recibe la venta que falló', async () => {
    await esperar(1000);
    const antes = ventasEnCentral();
    central.db.prepare('UPDATE inventario SET existencia = 1 WHERE producto_id = 11 AND sucursal_id = 2').run();
    // Leer el ibuprofeno en la central tarda: mientras, la subida automática (cada 400 ms en las pruebas) corre varias veces
    proxy.estado.retraso = (req) => (req.method === 'GET' && /\/rest\/v1\/inventario/.test(req.url) && /producto_id=eq\.11/.test(req.url) ? 1500 : 0);
    const venta = await caja.post('/api/ventas', { partidas: [{ producto_id: 12, cantidad: 1 }, { producto_id: 11, cantidad: 3 }], forma_pago: 'efectivo', pago: 500 });
    proxy.estado.retraso = null;
    assert.equal(venta.status, 400, JSON.stringify(venta.body));
    await esperar(1500);
    assert.equal(ventasEnCentral(), antes, 'la central no tiene la venta que falló');
    assert.equal((await caja.get('/api/ventas')).body.length, 1);
    // La que sí se hizo sí está en la central
    assert.equal(central.db.prepare('SELECT COUNT(*) AS n FROM ventas WHERE cancelada = 0').get().n, 1);
  });

  await t.test('cobrar otra vez el mismo ticket (se perdió la respuesta) registra una sola venta', async () => {
    const cobro = { partidas: [{ producto_id: 12, cantidad: 1 }], forma_pago: 'efectivo', pago: 50, operacion: 'cobro-de-prueba-0001' };
    const primera = await caja.post('/api/ventas', cobro);
    assert.equal(primera.status, 200, JSON.stringify(primera.body));
    const segunda = await caja.post('/api/ventas', cobro);
    assert.equal(segunda.status, 200, JSON.stringify(segunda.body));
    assert.equal(segunda.body.repetida, true);
    assert.equal(segunda.body.ventaId, primera.body.ventaId);
    assert.equal((await caja.get('/api/ventas')).body.length, 2, 'la del préstamo y esta, nada más');
  });
});
