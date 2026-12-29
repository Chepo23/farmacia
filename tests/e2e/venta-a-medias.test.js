'use strict';
// Se va la luz (o se cierra el programa) justo mientras se cobra, se devuelve o se cancela una venta: al volver a abrir
// el programa eso se deshace solo. La caja no se queda con una venta a medias (contaba en el corte y no llegaba a la
// central), lo que alcanzó a cambiar en la central se regresa, y el ticket sigue abierto para cobrarlo una sola vez.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const Database = require('better-sqlite3');
const { escenarioCentral, entrar } = require('../helpers/escenario');
const { iniciarServidor } = require('../helpers/servidor');
const { crearNube } = require('../helpers/nube');
const { crearDirTemporal, borrarDir, esperar, hasta } = require('../helpers/temporal');

const NORTE = 2;
const PRODUCTOS = [[1, 'Paracetamol 500 mg', 25, 40], [2, 'Ibuprofeno 400 mg', 30, 30], [3, 'Amoxicilina 500 mg', 89, 20]];
const envExtra = { CENTRAL_ESPERA_CAIDA_MS: '250', CENTRAL_ESPERA_ACLARAR_MS: '400' };

// Lo que la computadora le pide a la central
const tabla = (ruta) => ruta.split('?')[0].replace('/rest/v1/', '');
const descuento = (producto) => (metodo, ruta) => metodo === 'PATCH' && tabla(ruta) === 'inventario'
  && new RegExp(`[?&]producto_id=eq\\.${producto}(&|$)`).test(ruta);
const alHistorial = (metodo, ruta) => metodo === 'POST' && tabla(ruta) === 'movimientos_inventario';
const folioEnCotizacion = (metodo, ruta, cuerpo) => metodo === 'PATCH' && tabla(ruta) === 'cotizaciones' && /"vendida_folio":\d/.test(cuerpo);

// La central y la computadora de Norte, con su base en una carpeta que sobrevive al apagón
async function farmacia(t) {
  const { central, cerrarTodo } = await escenarioCentral({ computadoras: [] });
  const { db } = central;
  for (const [id, descripcion, precio, existencia] of PRODUCTOS) {
    db.prepare('INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta) VALUES (?, ?, ?, ?, ?)')
      .run(id, `75020000000${id}`, descripcion, precio / 2, precio);
    db.prepare('INSERT INTO inventario (producto_id, sucursal_id, existencia) VALUES (?, ?, ?)').run(id, NORTE, existencia);
  }
  const dir = crearDirTemporal('venta-a-medias');
  const dbPath = path.join(dir, 'norte.db');
  const encender = () => iniciarServidor({ nombre: 'norte', centralUrl: central.url, dbPath, envExtra });
  const f = { central, db, dbPath, servidor: await encender() };
  f.caja = await entrar(f.servidor.base, 'cajero2', '1234');
  t.after(async () => {
    await f.servidor.cerrar();
    await cerrarTodo();
    await borrarDir(dir);
  });

  // Se va la luz justo cuando la central recibe esa petición: la caja nunca recibe la respuesta. hacer: la central sí
  // alcanzó a guardarla. mientras: lo que pasa antes de que se apague (la subida automática sigue corriendo)
  f.seVaLaLuzAl = async (filtro, pedir, { hacer = false, mientras = null } = {}) => {
    const llego = central.retener(filtro, { hacer });
    const enCamino = pedir();
    const otraCosa = await Promise.race([
      llego.then(() => null),
      enCamino.then((r) => ({ status: r.status, body: r.body }), (e) => ({ error: e.message })),
      esperar(10000).then(() => ({ error: 'la petición no llegó a la central' })),
    ]);
    if (otraCosa) throw new Error(`No pasó por donde se esperaba: ${JSON.stringify(otraCosa)}`);
    if (mientras) await mientras();
    await f.servidor.cerrar();
    await enCamino.then((r) => assert.fail(`la caja sí recibió respuesta: ${JSON.stringify(r.body)}`), () => {});
  };
  // Vuelve la luz: se abre el programa otra vez y la cajera entra (se une al turno que ya estaba abierto)
  f.prender = async () => {
    f.servidor = await encender();
    f.caja = await entrar(f.servidor.base, 'cajero2', '1234');
  };
  f.hay = (producto) => db.prepare('SELECT existencia FROM inventario WHERE producto_id = ? AND sucursal_id = ?').get(producto, NORTE).existencia;
  f.ultimoMovimiento = () => db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM movimientos_inventario').get().id;
  f.historial = (producto, desde) => db
    .prepare('SELECT tipo, cantidad, nota FROM movimientos_inventario WHERE producto_id = ? AND sucursal_id = ? AND id > ? ORDER BY id')
    .all(producto, NORTE, desde);
  f.enCentral = (ventaId) => db.prepare('SELECT folio, total, cancelada FROM ventas WHERE venta_local_id = ?').get(ventaId);
  f.ventas = async () => (await f.caja.get('/api/ventas')).body;
  f.cobrar = (partidas, extra = {}) => f.caja.post('/api/ventas', { partidas, forma_pago: 'efectivo', pago: 1000, ...extra });
  // Lo que pregunta la pantalla al abrir el programa, con las claves de sus tickets sin cobrar
  f.revisar = async (claves) => {
    const r = await f.caja.post('/api/ventas/cobros', { claves });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  return f;
}

test('se va la luz mientras se cobra, se cancela o se devuelve', async (t) => {
  const f = await farmacia(t);
  const nube = await crearNube(f.central);
  const jefe = await nube.vincular(1);
  const cotizar = async (renglones) => {
    const r = await nube.pedir('POST', '/api/cotizaciones', { token: jefe, cuerpo: { destino_sucursal_id: NORTE, renglones } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const cotizacion = (id) => f.db.prepare('SELECT estado, vendida_folio FROM cotizaciones WHERE id = ?').get(id);

  await t.test('el descuento no alcanzó a entrar: la venta se deshace y el ticket se cobra una vez', async () => {
    const clave = 'ticket-apagon-0000001';
    await f.seVaLaLuzAl(descuento(1), () => f.cobrar([{ producto_id: 1, cantidad: 2 }], { operacion: clave }));
    await f.prender();
    assert.deepEqual(await f.ventas(), [], 'en la caja no quedó la venta a medias');
    assert.deepEqual(await f.revisar([clave]), { cobradas: [], deshechas: [{ clave, folio: 1, total: 50 }], otras: [] });
    assert.deepEqual((await f.revisar([clave])).otras, [], 'el aviso sale una vez');
    const otraVez = await f.cobrar([{ producto_id: 1, cantidad: 2 }], { operacion: clave });
    assert.equal(otraVez.status, 409, JSON.stringify(otraVez.body));
    assert.equal(otraVez.body.codigo, 'ANULADA', 'con esa clave ya no se cobra: la pantalla le pone otra al ticket');
    const cobro = await f.cobrar([{ producto_id: 1, cantidad: 2 }], { operacion: 'ticket-apagon-0000002' });
    assert.equal(cobro.status, 200, JSON.stringify(cobro.body));
    assert.equal(f.hay(1), 38, 'se descontó una sola vez');
    assert.deepEqual((await f.ventas()).map((v) => v.total), [50]);
    await hasta(() => f.enCentral(cobro.body.ventaId), 'la venta llega a la central');
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM ventas').get().n, 1, 'la central nunca vio la que se deshizo');
  });

  await t.test('el descuento sí entró y la respuesta no llegó: al volver a abrir, la existencia regresa', async () => {
    const desde = f.ultimoMovimiento();
    await f.seVaLaLuzAl(descuento(2), () => f.cobrar([{ producto_id: 2, cantidad: 3 }], { operacion: 'ticket-apagon-0000003' }), { hacer: true });
    assert.equal(f.hay(2), 27, 'la central sí lo descontó');
    await f.prender();
    assert.equal((await f.ventas()).length, 1, 'solo la venta de antes');
    await hasta(() => f.hay(2) === 30, () => `la existencia no regresó: hay ${f.hay(2)}`);
    await esperar(800);
    assert.equal(f.hay(2), 30, 'y no se mueve más');
    assert.deepEqual(f.historial(2, desde), [], 'el historial no cambia: la venta nunca se anotó');
  });

  // Cada vez con otra cantidad: el folio de la venta que se deshace lo vuelve a usar la siguiente, y dos ventas iguales
  // deshechas en menos de dos minutos se verían en el historial como la misma
  for (const [anotado, cantidad] of [[true, 1], [false, 2]]) {
    await t.test(`se va al anotar el historial (${anotado ? 'sí' : 'no'} alcanzó a anotarse): la existencia regresa y el historial lo dice una vez`, async () => {
      const antes = f.hay(3);
      const desde = f.ultimoMovimiento();
      await f.seVaLaLuzAl(alHistorial, () => f.cobrar([{ producto_id: 3, cantidad }], { operacion: `ticket-historial-${anotado}-01` }), { hacer: anotado });
      assert.equal(f.hay(3), antes - cantidad);
      await f.prender();
      await hasta(() => f.hay(3) === antes && f.historial(3, desde).length === 2,
        () => `no se terminó de regresar: hay ${f.hay(3)}, historial ${JSON.stringify(f.historial(3, desde))}`);
      await esperar(800);
      const historial = f.historial(3, desde);
      assert.deepEqual(historial.map((m) => [m.tipo, m.cantidad]), [['venta', cantidad], ['entrada', cantidad]], JSON.stringify(historial));
      assert.match(historial[0].nota, /^Venta folio \d+$/);
      assert.match(historial[1].nota, /^Reverso automático/);
      assert.equal(f.hay(3), antes);
    });
  }

  await t.test('la cotización que se estaba cobrando vuelve a quedar por cobrar', async () => {
    const c = await cotizar([{ producto_id: 3, cantidad: 2 }]);
    const antes = f.hay(3);
    const cobrar = (operacion) => f.cobrar([{ producto_id: 3, cantidad: 2 }], { cotizacion_id: c.id, operacion });
    await f.seVaLaLuzAl(descuento(3), () => cobrar('ticket-cotizacion-0001'));
    assert.equal(cotizacion(c.id).estado, 'vendida', 'se apartó antes de cobrar');
    await f.prender();
    assert.equal((await f.caja.get('/api/cotizaciones/pendientes')).status, 200); // la caja pregunta cada minuto
    await hasta(() => cotizacion(c.id).estado === 'enviada', 'la cotización no se soltó');
    const cobro = await cobrar('ticket-cotizacion-0002');
    assert.equal(cobro.status, 200, JSON.stringify(cobro.body));
    assert.deepEqual(cotizacion(c.id), { estado: 'vendida', vendida_folio: cobro.body.folio });
    assert.equal(f.hay(3), antes - 2);
  });

  await t.test('el cobro sí quedó y la respuesta no llegó: al volver a abrir se sabe que ya se cobró', async () => {
    const c = await cotizar([{ producto_id: 2, cantidad: 1 }]);
    const antes = f.hay(2);
    const clave = 'ticket-cobrado-000001';
    const cobrar = () => f.cobrar([{ producto_id: 2, cantidad: 1 }], { cotizacion_id: c.id, operacion: clave });
    await f.seVaLaLuzAl(folioEnCotizacion, cobrar);
    await f.prender();
    const [venta] = await f.ventas();
    assert.equal(venta.total, 30);
    const revision = await f.revisar([clave, 'ticket-que-no-existe-01']);
    assert.deepEqual(revision.cobradas.map((x) => [x.clave, x.folio, x.total]), [[clave, venta.folio, 30]]);
    assert.deepEqual([revision.deshechas, revision.otras], [[], []]);
    const otraVez = await cobrar();
    assert.equal(otraVez.status, 200, JSON.stringify(otraVez.body));
    assert.equal(otraVez.body.repetida, true);
    assert.equal(otraVez.body.folio, venta.folio);
    assert.equal(f.hay(2), antes - 1, 'se descontó una vez');
    assert.equal((await f.ventas()).filter((v) => v.total === 30).length, 1);
    await hasta(() => f.enCentral(venta.id), 'la venta llega a la central');
    assert.equal(cotizacion(c.id).estado, 'vendida');
  });

  await t.test('a crédito: el saldo del cliente en la central se corrige', async () => {
    const admin = await entrar(f.servidor.base, 'admin', 'admin', { caja: false }); // el crédito lo da un administrador
    const cliente = (await f.caja.post('/api/clientes', { nombre: 'Doña Lupe' })).body.id;
    assert.equal((await admin.put(`/api/clientes/${cliente}`, { nombre: 'Doña Lupe', limite_credito: 1000, credito_autorizado: true })).status, 200);
    const saldo = () => f.db.prepare('SELECT saldo FROM clientes WHERE cliente_local_id = ?').get(cliente)?.saldo;
    await hasta(() => saldo() === 0, 'el cliente llega a la central');
    const fiar = () => f.cobrar([{ producto_id: 1, cantidad: 4 }], { forma_pago: 'credito', cliente_id: cliente, pago: 0, operacion: 'ticket-credito-000001' });
    await f.seVaLaLuzAl(descuento(1), fiar, { mientras: () => hasta(() => saldo() === 100, () => `no subió el saldo con la venta a medias: ${saldo()}`) });
    await f.prender();
    await hasta(() => saldo() === 0, () => `el saldo no se corrigió en la central: ${saldo()}`);
    assert.equal((await f.caja.get(`/api/clientes/${cliente}/estado`)).body.saldo, 0);
  });

  await t.test('se va la luz al cancelar: la venta sigue como estaba y se puede cancelar otra vez', async () => {
    const venta = await f.cobrar([{ producto_id: 2, cantidad: 2 }], { operacion: 'ticket-cancelar-00001' });
    assert.equal(venta.status, 200, JSON.stringify(venta.body));
    const id = venta.body.ventaId;
    await hasta(() => f.enCentral(id), 'la venta llega a la central');
    const antes = f.hay(2);
    const cancelar = () => f.caja.post(`/api/ventas/${id}/cancelar`, { motivo: 'se equivocó' });
    await f.seVaLaLuzAl(descuento(2), cancelar, {
      hacer: true, mientras: () => hasta(() => f.enCentral(id).cancelada === 1, 'la cancelación a medias no subió'),
    });
    assert.equal(f.hay(2), antes + 2, 'en la central sí regresó la mercancía');
    await f.prender();
    assert.equal((await f.caja.get(`/api/ventas/${id}`)).body.cancelada, 0, 'la venta sigue como estaba');
    assert.deepEqual((await f.revisar([])).otras.map((o) => [o.tipo, o.folio]), [['cancelacion', venta.body.folio]]);
    await hasta(() => f.hay(2) === antes, () => `la mercancía no se volvió a descontar: hay ${f.hay(2)}`);
    await hasta(() => f.enCentral(id).cancelada === 0, 'la central no supo que la venta sigue');
    const otraVez = await cancelar();
    assert.equal(otraVez.status, 200, JSON.stringify(otraVez.body));
    assert.equal(f.hay(2), antes + 2);
    await hasta(() => f.enCentral(id).cancelada === 1, 'la cancelación llega a la central');
  });

  await t.test('se va la luz al devolver: la devolución se deshace y se registra otra vez', async () => {
    const venta = await f.cobrar([{ producto_id: 1, cantidad: 2 }], { operacion: 'ticket-devolver-00001' });
    assert.equal(venta.status, 200, JSON.stringify(venta.body));
    const id = venta.body.ventaId;
    const renglon = (await f.caja.get(`/api/ventas/${id}`)).body.partidas[0].id;
    const antes = f.hay(1);
    const devolver = (cantidad) => f.caja.post(`/api/ventas/${id}/devolver`, { partidas: [{ detalle_id: renglon, cantidad }], motivo: 'no le sirvió' });
    await f.seVaLaLuzAl(descuento(1), () => devolver(1));
    await f.prender();
    assert.equal((await f.ventas()).filter((v) => v.devolucion_de === id).length, 0, 'la devolución a medias se deshizo');
    assert.deepEqual((await f.revisar([])).otras.map((o) => o.tipo), ['devolucion']);
    const devolucion = await devolver(2);
    assert.equal(devolucion.status, 200, JSON.stringify(devolucion.body));
    assert.equal(f.hay(1), antes + 2);
  });

  await t.test('el jefe ve en el registro de cambios lo que se deshizo', async () => {
    const avisos = () => f.db.prepare("SELECT descripcion, alerta FROM bitacora WHERE tipo = 'a_medias' ORDER BY id").all();
    await hasta(() => avisos().length === 8, () => `llegaron ${avisos().length} avisos: ${JSON.stringify(avisos())}`);
    assert.ok(avisos().every((a) => a.alerta === 1), 'todos son alerta');
    assert.match(avisos()[0].descripcion, /^No se terminó de guardar un cobro de \$50\.00 \(efectivo\) de las \d\d:\d\d: /);
    assert.ok(avisos().some((a) => /^No se terminó de cancelar la venta folio \d+/.test(a.descripcion)));
    assert.ok(avisos().some((a) => /^No se terminó de guardar la devolución de \$25\.00 de la venta folio \d+/.test(a.descripcion)));
  });

  await t.test('lo que sí terminó no deja nada anotado', async () => {
    await f.servidor.cerrar();
    const base = new Database(f.dbPath);
    try {
      const contar = (sql) => base.prepare(sql).get().n;
      assert.equal(contar('SELECT COUNT(*) AS n FROM ventas_en_curso'), 0);
      assert.equal(contar('SELECT COUNT(*) AS n FROM inventario_en_curso'), 0);
      assert.equal(contar('SELECT COUNT(*) AS n FROM cotizaciones_por_soltar'), 0);
      assert.equal(contar('SELECT COUNT(*) AS n FROM inventario_pendiente'), 0, 'todo lo de la central quedó al día');
      assert.equal(contar("SELECT COUNT(*) AS n FROM operaciones_celular WHERE estado IN ('proceso', 'incierto')"), 0);
    } finally {
      base.close();
    }
  });

  assert.deepEqual(nube.errores, []);
});

test('sin central: lo que se quedó a medias también se deshace', async (t) => {
  const dir = crearDirTemporal('a-medias-local');
  const dbPath = path.join(dir, 'local.db');
  let servidor = await iniciarServidor({ nombre: 'local-a-medias', dbPath });
  t.after(async () => {
    await servidor.cerrar();
    await borrarDir(dir);
  });
  let caja = await entrar(servidor.base, 'admin', 'admin');
  const alta = await caja.post('/api/productos', { codigo_barras: '7502000000109', descripcion: 'Paracetamol 500 mg', precio_costo: 10, precio_venta: 25, existencia_inicial: 10 });
  assert.equal(alta.status, 200, JSON.stringify(alta.body));
  const producto = alta.body.id;
  const cobrar = (operacion) => caja.post('/api/ventas', { partidas: [{ producto_id: producto, cantidad: 1 }], forma_pago: 'efectivo', pago: 50, operacion });
  const cobrada = await cobrar();
  assert.equal(cobrada.status, 200, JSON.stringify(cobrada.body));
  await servidor.cerrar();

  // Así quedó al irse la luz: un cobro que se guardó a la mitad (sin descontar), uno que terminó sin que llegara la
  // respuesta y uno que no alcanzó a guardar nada
  const base = new Database(dbPath);
  const v = base.prepare('SELECT * FROM ventas WHERE id = ?').get(cobrada.body.ventaId);
  const enProceso = base.prepare("INSERT INTO operaciones_celular (clave, estado, ruta) VALUES (?, 'proceso', 'POST /api/ventas')");
  const aMedias = base
    .prepare("INSERT INTO ventas (folio, sucursal_id, usuario_id, forma_pago, total, pago, cambio, subir, operacion) VALUES (?, ?, ?, 'efectivo', 50, 50, 0, 0, ?)")
    .run(v.folio + 1, v.sucursal_id, v.usuario_id, 'ticket-local-a-medias-1').lastInsertRowid;
  base.prepare("INSERT INTO venta_detalle (venta_id, producto_id, descripcion, cantidad, precio_unitario, importe) VALUES (?, ?, 'Paracetamol 500 mg', 2, 25, 50)")
    .run(aMedias, producto);
  base.prepare("INSERT INTO ventas_en_curso (clave, tipo, venta_id) VALUES (?, 'cobro', ?)").run(`cobro:${aMedias}:prueba`, aMedias);
  enProceso.run('ticket-local-a-medias-1');
  base.prepare('UPDATE ventas SET operacion = ? WHERE id = ?').run('ticket-local-cobrado-01', v.id);
  enProceso.run('ticket-local-cobrado-01');
  enProceso.run('ticket-local-sin-nada-1');
  base.close();

  servidor = await iniciarServidor({ nombre: 'local-a-medias', dbPath });
  caja = await entrar(servidor.base, 'admin', 'admin');
  assert.deepEqual((await caja.get('/api/ventas')).body.map((x) => x.id), [v.id], 'solo la que sí se cobró');
  const revision = (await caja.post('/api/ventas/cobros', { claves: ['ticket-local-a-medias-1', 'ticket-local-cobrado-01', 'ticket-local-sin-nada-1'] })).body;
  assert.deepEqual(revision.cobradas.map((c) => c.clave), ['ticket-local-cobrado-01']);
  assert.deepEqual(revision.deshechas.map((d) => [d.clave, d.total]), [['ticket-local-a-medias-1', 50]]);
  assert.deepEqual(revision.otras, []);
  const repetida = await cobrar('ticket-local-cobrado-01');
  assert.equal(repetida.body.repetida, true, JSON.stringify(repetida.body));
  assert.equal(repetida.body.ventaId, v.id);
  assert.equal((await cobrar('ticket-local-a-medias-1')).body.codigo, 'ANULADA');
  const nueva = await cobrar('ticket-local-sin-nada-1');
  assert.equal(nueva.status, 200, JSON.stringify(nueva.body));
  assert.equal(nueva.body.repetida, undefined, 'la clave que no guardó nada sirve para cobrar');
  assert.deepEqual((await caja.get(`/api/productos?ids=${producto}`)).body.map((p) => p.existencia_local), [8], 'la de a medias no descontó nada');
});
