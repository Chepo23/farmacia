'use strict';
// Lo vendido se descuenta una sola vez del inventario de la central, aunque se pierda la respuesta (internet
// inestable) o alguien cuente el producto mientras la caja estaba sin internet.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar } = require('../helpers/escenario');
const { iniciarServidor } = require('../helpers/servidor');
const { crearNube } = require('../helpers/nube');
const { esperar } = require('../helpers/temporal');

const NORTE = 2;

// La sucursal Norte con su propia conexión (se puede cortar solo la suya), un celular que sigue en línea y
// los productos 1 (20 piezas) y 2 (se vende suelto o por caja de 3; 30 piezas)
async function sucursalNorte(t) {
  const { central, cerrarTodo } = await escenarioCentral({ computadoras: [] });
  t.after(cerrarTodo);
  const db = central.db;
  db.prepare("INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta) VALUES (1, '7501000000017', 'Ibuprofeno 400 mg', 15, 38)").run();
  db.prepare("INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta, piezas_caja, precio_caja) VALUES (2, '7501000000024', 'Ketorolaco ampolleta', 9, 30, 3, 80)").run();
  db.prepare('INSERT INTO inventario (producto_id, sucursal_id, existencia) VALUES (1, 2, 20), (2, 2, 30)').run();
  const internet = await central.otraPuerta();
  const pc = await iniciarServidor({ nombre: 'norte', centralUrl: internet.url, envExtra: { CENTRAL_ESPERA_CAIDA_MS: '400' } });
  t.after(() => pc.cerrar());
  const caja = await entrar(pc.base, 'cajero2', '1234');
  const admin = await entrar(pc.base, 'admin', 'admin', { caja: false });
  const escanear = async (codigo = '7501000000017') => (await caja.get(`/api/productos/codigo/${codigo}`)).body.existencia_local;
  await escanear();
  await escanear('7501000000024');
  const nube = await crearNube(central);
  const token = await nube.vincular(NORTE);
  const celular = async (metodo, ruta, cuerpo) => {
    const r = await nube.pedir(metodo, ruta, { token, cuerpo });
    assert.equal(r.status, 200, `${ruta}: ${JSON.stringify(r.body)}`);
    return r.body;
  };
  return {
    db, central, internet, caja, admin, escanear, celular, pc,
    stock: (id = 1) => db.prepare('SELECT existencia FROM inventario WHERE producto_id = ? AND sucursal_id = 2').get(id).existencia,
    historial: (id = 1) => db.prepare('SELECT tipo, cantidad, existencia_resultante AS queda, nota FROM movimientos_inventario WHERE producto_id = ? AND sucursal_id = 2 ORDER BY id').all(id),
    vender: async (cantidad, partidas = [{ producto_id: 1, cantidad }]) => {
      const r = await caja.post('/api/ventas', { partidas, forma_pago: 'efectivo', pago: 5000 });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body;
    },
    pendientes: async () => (await caja.get('/api/productos/sincronizacion')).body.pendientes,
    // Vuelve el internet y se sube solo lo pendiente
    async alDia() {
      for (let i = 0; i < 60; i += 1) {
        await escanear();
        const estado = (await caja.get('/api/productos/sincronizacion')).body;
        if (estado.disponible && estado.pendientes === 0) return;
        await esperar(100);
      }
      assert.fail(`No se subió lo pendiente: ${JSON.stringify((await caja.get('/api/productos/sincronizacion')).body)}`);
    },
    // Se pierde la respuesta de la siguiente petición que cumpla
    perderUna(metodo, tabla) {
      let perdida = false;
      central.perderRespuesta((m, ruta) => {
        if (perdida || m !== metodo || !ruta.startsWith(`/rest/v1/${tabla}`)) return false;
        perdida = true;
        return true;
      });
    },
    recibirConCelular: (cantidad) => celular('POST', '/api/productos/inventario/lote', { tipo: 'entrada', renglones: [{ producto_id: 1, cantidad }] }),
  };
}

test('se pierde la respuesta de la central', async (t) => {
  const n = await sucursalNorte(t);

  await t.test('la venta ya se había descontado: no se descuenta otra vez', async () => {
    n.perderUna('PATCH', 'inventario?');
    const venta = await n.vender(2);
    assert.equal(venta.inventarioPendiente, true, 'la caja no supo si se descontó');
    assert.equal(n.stock(), 18, 'pero sí se había descontado');
    assert.equal(await n.escanear(), 18, 'y en la caja se ve lo que hay');
    await n.alDia();
    assert.equal(n.stock(), 18);
    assert.equal(await n.escanear(), 18);
    assert.deepEqual(n.historial(), [{ tipo: 'venta', cantidad: 2, queda: 18, nota: `Venta folio ${venta.folio}` }]);
  });

  await t.test('la venta no alcanzó a descontarse: se descuenta al volver', async () => {
    n.central.simularFalla({ status: 503, cuerpo: 'upstream connect error' }, (metodo) => metodo === 'PATCH');
    assert.equal((await n.vender(2)).inventarioPendiente, true);
    assert.equal(n.stock(), 18);
    n.central.simularFalla(null);
    await n.alDia();
    assert.equal(n.stock(), 16);
    assert.equal(n.historial().at(-1).queda, 16);
  });

  await t.test('y si alguien más mueve el producto antes de que vuelva, el historial dice si ya estaba', async () => {
    n.perderUna('PATCH', 'inventario?');
    await n.vender(2); // sí entró: quedan 14
    await n.recibirConCelular(5); // 19
    await n.alDia();
    assert.equal(n.stock(), 19);

    n.central.simularFalla({ status: 503, cuerpo: 'upstream connect error' }, (metodo) => metodo === 'PATCH');
    await n.vender(2); // no entró: siguen 19
    n.central.simularFalla(null);
    await n.recibirConCelular(5); // 24
    await n.alDia();
    assert.equal(n.stock(), 22);
  });

  await t.test('otra venta del mismo producto antes de subir lo pendiente no borra la huella', async () => {
    n.perderUna('PATCH', 'inventario?');
    await n.vender(2); // 20
    await esperar(500); // la caja vuelve a probar la central
    assert.equal((await n.vender(1)).inventarioPendiente, false);
    await n.alDia();
    assert.equal(n.stock(), 19);
  });

  await t.test('sueltas y por caja en la misma venta', async () => {
    n.perderUna('PATCH', 'inventario?');
    const venta = await n.vender(null, [{ producto_id: 2, cantidad: 2 }, { producto_id: 2, cantidad: 1, caja: true }]);
    assert.equal(venta.inventarioPendiente, true);
    await n.alDia();
    assert.equal(n.stock(2), 25);
    assert.deepEqual(n.historial(2).map((m) => [m.cantidad, m.queda]), [[5, 25]]);
  });

  await t.test('se pierde al subir lo que se vendió sin internet', async () => {
    n.internet.simularCaida(true);
    await n.vender(4);
    assert.equal(n.stock(), 19);
    n.perderUna('PATCH', 'inventario?');
    n.internet.simularCaida(false);
    await n.alDia();
    assert.equal(n.stock(), 15);
    assert.equal(n.historial().filter((m) => m.cantidad === 4).length, 1);
  });

  await t.test('se pierde la del historial: el movimiento no sale repetido', async () => {
    n.perderUna('POST', 'movimientos_inventario');
    const venta = await n.vender(3);
    await n.alDia();
    assert.equal(n.stock(), 12);
    assert.equal(n.historial().filter((m) => m.nota.startsWith(`Venta folio ${venta.folio}`)).length, 1);
  });

  await t.test('una cancelación regresa las piezas una sola vez', async () => {
    const venta = await n.vender(2); // 10
    n.perderUna('PATCH', 'inventario?');
    const r = await n.caja.post(`/api/ventas/${venta.ventaId}/cancelar`, { motivo: 'prueba' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await n.alDia();
    assert.equal(n.stock(), 12);
  });

  await t.test('mercancía que marcó error: se vuelve a capturar y se suma una sola vez', async () => {
    const recibir = () => n.caja.post('/api/productos/inventario/lote', { tipo: 'entrada', renglones: [{ producto_id: 1, cantidad: 10 }] });
    n.perderUna('PATCH', 'inventario?');
    assert.equal((await recibir()).status, 503, 'a la cajera le dice que no se guardó');
    assert.equal(n.stock(), 22, 'aunque sí había entrado');
    const otraVez = await recibir();
    assert.equal(otraVez.status, 200, JSON.stringify(otraVez.body));
    await n.alDia();
    assert.equal(n.stock(), 22);
    assert.equal(n.historial().filter((m) => m.tipo === 'entrada' && m.cantidad === 10).length, 1);
  });

  await t.test('y si no se vuelve a capturar, queda como si no se hubiera hecho', async () => {
    n.perderUna('PATCH', 'inventario?');
    const r = await n.caja.post('/api/productos/inventario/lote', { tipo: 'entrada', renglones: [{ producto_id: 1, cantidad: 7 }] });
    assert.equal(r.status, 503);
    await n.alDia();
    assert.equal(n.stock(), 22);
    assert.equal(await n.escanear(), 22);
  });

  await t.test('mercancía de varios productos que falla a la mitad: no deja piezas de más ni movimientos sueltos', async () => {
    const como = () => [1, 2].map((id) => [n.stock(id), n.historial(id).length]);
    const antes = como();
    n.central.perderRespuesta((metodo, ruta) => {
      if (metodo !== 'PATCH' || !ruta.includes('producto_id=eq.2')) return false;
      n.internet.simularCaida(true); // se va el internet cuando ya había entrado el primero
      return true;
    });
    const r = await n.caja.post('/api/productos/inventario/lote', {
      tipo: 'entrada', renglones: [{ producto_id: 1, cantidad: 4 }, { producto_id: 2, cantidad: 4 }],
    });
    assert.equal(r.status, 503);
    assert.notDeepEqual(como(), antes, 'a la central sí le había llegado algo');
    n.central.perderRespuesta(null);
    n.internet.simularCaida(false);
    await n.alDia();
    assert.deepEqual(como(), antes);
  });

  await t.test('lo que se ve en el historial de la caja también cuadra', async () => {
    const { movimientos } = (await n.admin.get('/api/productos/1/kardex?sucursal_id=2')).body;
    assert.equal(movimientos.filter((m) => m.pendiente).length, 0);
    assert.equal(movimientos[0].existencia_resultante, 22);
  });
});

test('dos computadoras de la misma sucursal pierden la respuesta del mismo producto', async (t) => {
  const n = await sucursalNorte(t);
  const internet2 = await n.central.otraPuerta();
  const pc2 = await iniciarServidor({ nombre: 'norte-2', centralUrl: internet2.url, envExtra: { CENTRAL_ESPERA_CAIDA_MS: '400' } });
  t.after(() => pc2.cerrar());
  const caja2 = await entrar(pc2.base, 'cajero2', '1234');
  const admin2 = await entrar(pc2.base, 'admin', 'admin', { caja: false });
  await caja2.get('/api/productos/codigo/7501000000017');
  const subir = async (admin) => {
    await esperar(500); // la caja vuelve a probar la central
    return (await admin.post('/api/productos/sincronizacion/reintentar')).body.pendientes;
  };

  n.perderUna('PATCH', 'inventario?');
  await n.vender(1); // 19
  n.internet.simularCaida(true);
  n.perderUna('PATCH', 'inventario?');
  const segunda = await caja2.post('/api/ventas', { partidas: [{ producto_id: 1, cantidad: 3 }], forma_pago: 'efectivo', pago: 5000 });
  assert.equal(segunda.body.inventarioPendiente, true, JSON.stringify(segunda.body));
  internet2.simularCaida(true);
  assert.equal(n.stock(), 16, 'las dos sí se habían descontado');

  // La primera todavía no puede saber si lo suyo entró: falta el movimiento de la segunda. Espera, no adivina.
  n.internet.simularCaida(false);
  assert.equal(await subir(n.admin), 1);
  assert.equal(n.stock(), 16);

  internet2.simularCaida(false);
  assert.equal(await subir(admin2), 0);
  assert.equal(await subir(n.admin), 0);
  assert.equal(n.stock(), 16);
  assert.deepEqual(n.historial().map((m) => [m.cantidad, m.queda]), [[3, 16], [1, 19]]);
  assert.equal(await n.escanear(), 16);
});

test('alguien cuenta el producto mientras la caja está sin internet', async (t) => {
  const n = await sucursalNorte(t);
  n.db.prepare('INSERT INTO conteo_lista (sucursal_id, producto_id) VALUES (2, 1)').run();
  n.db.prepare("INSERT INTO conteo_config (sucursal_id, hora_tarde) VALUES (2, '23:59')").run();
  const existencia = (piezas) => n.db.prepare('UPDATE inventario SET existencia = ? WHERE producto_id = 1 AND sucursal_id = 2').run(piezas);
  // Cada caso empieza con 20 piezas, sin conteos y sin historial
  const empezar = async () => {
    await n.alDia();
    existencia(20);
    for (const tabla of ['conteo_detalle', 'conteos', 'conteo_ultimos', 'movimientos_inventario']) n.db.prepare(`DELETE FROM ${tabla}`).run();
    assert.equal(await n.escanear(), 20);
  };
  const venderSinInternet = async (piezas) => {
    n.internet.simularCaida(true);
    assert.equal((await n.vender(piezas)).inventarioPendiente, true);
  };
  const volver = async () => { n.internet.simularCaida(false); await n.alDia(); };
  // Con el celular: si no cuadra se vuelve a contar y se anota el motivo
  const contar = async (piezas) => {
    const hoy = await n.celular('GET', '/api/conteos/hoy');
    const renglon = hoy.renglones.find((r) => Number(r.producto_id) === 1);
    const una = () => n.celular('POST', `/api/conteos/${hoy.id}/contar`, { renglon_id: renglon.id, contado: piezas });
    if ((await una()).resultado !== 'cuadra') {
      await una();
      await n.celular('POST', `/api/conteos/${hoy.id}/motivo`, { renglon_id: renglon.id, motivo: 'No sé' });
    }
    return () => n.celular('POST', `/api/conteos/${hoy.id}/terminar`, {});
  };

  await t.test('en el inventario del turno: lo vendido antes de contar no se descuenta otra vez', async () => {
    await empezar();
    await venderSinInternet(2);
    const terminar = await contar(18); // las que quedan de verdad en el estante
    await terminar();
    assert.equal(n.stock(), 18);
    await volver();
    assert.equal(n.stock(), 18);
    assert.equal(await n.escanear(), 18);
    const venta = n.historial().at(-1);
    assert.deepEqual([venta.tipo, venta.cantidad, venta.queda], ['venta', 2, 18], 'la venta sí queda en el historial');
    assert.match(venta.nota, /^Venta folio \d+ \(sin conexión, ya estaba en el conteo\)$/);
  });

  await t.test('aunque el conteo haya cuadrado con lo que decía el sistema', async () => {
    await empezar();
    existencia(18); // el sistema ya traía 2 de menos
    await venderSinInternet(2);
    const terminar = await contar(18);
    await terminar();
    await volver();
    assert.equal(n.stock(), 18);
  });

  await t.test('lo vendido después de contar sí se descuenta', async () => {
    await empezar();
    const terminar = await contar(20);
    await venderSinInternet(3);
    await terminar();
    await volver();
    assert.equal(n.stock(), 17);
  });

  await t.test('antes y después de contar: solo se descuenta lo de después', async () => {
    await empezar();
    await venderSinInternet(2);
    const terminar = await contar(18);
    await n.vender(1);
    await terminar();
    await volver();
    assert.equal(n.stock(), 17);
  });

  await t.test('la caja vuelve antes de que se termine el conteo: espera a que se decida', async () => {
    await empezar();
    await venderSinInternet(2);
    const terminar = await contar(18);
    n.internet.simularCaida(false);
    for (let i = 0; i < 40 && !(await n.caja.get('/api/productos/sincronizacion')).body.disponible; i += 1) { await n.escanear(); await esperar(100); }
    await n.admin.post('/api/productos/sincronizacion/reintentar', {});
    assert.equal(await n.pendientes(), 1);
    assert.equal(n.stock(), 20, 'todavía no se descuenta: el ajuste del conteo lo va a hacer');
    assert.equal(await n.escanear(), 18, 'en la caja ya se ve lo que hay');
    assert.equal((await n.vender(1)).inventarioPendiente, false, 'y se sigue vendiendo en línea');
    await terminar();
    await n.admin.post('/api/productos/sincronizacion/reintentar', {});
    assert.equal(await n.pendientes(), 0);
    assert.equal(n.stock(), 17);
    assert.equal(await n.escanear(), 17);
  });

  await t.test('si el conteo se cancela o el jefe rechaza la diferencia, se descuenta', async () => {
    for (const cambio of ["UPDATE conteos SET estado = 'cancelado'", "UPDATE conteo_detalle SET decision = 'rechazado'"]) {
      await empezar();
      await venderSinInternet(2);
      await contar(18);
      n.db.prepare(cambio).run();
      await volver();
      assert.equal(n.stock(), 18, cambio);
    }
  });

  await t.test('un conteo suelto con el celular y un ajuste desde la central', async () => {
    await empezar();
    await venderSinInternet(2);
    await n.celular('POST', '/api/productos/inventario/lote', { tipo: 'conteo', renglones: [{ producto_id: 1, contado: 18, existencia_al_contar: 20 }] });
    await volver();
    assert.equal(n.stock(), 18);

    await empezar();
    await venderSinInternet(2);
    const otraPc = await iniciarServidor({ nombre: 'central', centralUrl: n.central.url });
    t.after(() => otraPc.cerrar());
    const jefe = await entrar(otraPc.base, 'admin', 'admin', { caja: false });
    const ajuste = await jefe.post('/api/productos/1/inventario', { sucursal_id: 2, tipo: 'ajuste', cantidad: 18, nota: 'Revisado por teléfono' });
    assert.equal(ajuste.status, 200, JSON.stringify(ajuste.body));
    await volver();
    assert.equal(n.stock(), 18);
  });

  await t.test('contar en la misma computadora que tenía ventas por subir', async () => {
    await empezar();
    await venderSinInternet(2);
    n.internet.simularCaida(false);
    await esperar(500); // ya hay internet, pero todavía no se sube nada
    const hoy = (await n.caja.get('/api/conteos/hoy')).body;
    const renglon = hoy.renglones.find((r) => Number(r.producto_id) === 1);
    const r = await n.caja.post(`/api/conteos/${hoy.id}/contar`, { renglon_id: renglon.id, contado: 18 });
    assert.equal(r.body.resultado, 'cuadra', 'compara contra lo que hay después de esas ventas');
    await n.alDia();
    assert.equal(n.stock(), 18);

    await empezar();
    await venderSinInternet(2);
    n.internet.simularCaida(false);
    await esperar(500);
    const suelto = await n.caja.post('/api/productos/inventario/lote', { tipo: 'conteo', renglones: [{ producto_id: 1, contado: 17, existencia_al_contar: 18 }] });
    assert.equal(suelto.status, 200, JSON.stringify(suelto.body));
    await n.alDia();
    assert.equal(n.stock(), 17);
  });

  await t.test('con el reloj de la computadora mal puesto', async (caso) => {
    caso.after(() => n.central.adelantarReloj(0));
    const HORA = 3600000;
    const contadoA = (ms) => n.db.prepare('INSERT OR REPLACE INTO conteo_ultimos (sucursal_id, producto_id, contado) VALUES (2, 1, ?)').run(new Date(ms).toISOString());
    // En la central es una hora más tarde que en la caja, o más temprano
    for (const adelanto of [HORA, -HORA]) {
      for (const [cuando, minutos, queda] of [['antes', -20, 18], ['después', 20, 20]]) {
        n.central.adelantarReloj(adelanto);
        await empezar();
        await venderSinInternet(2);
        const horaDelConteo = Date.now() + adelanto + minutos * 60000;
        contadoA(horaDelConteo);
        n.db.prepare("INSERT INTO conteos (id, sucursal_id, fecha, turno, estado) VALUES (900, 2, '2026-01-01', 'completo', 'cerrado')").run();
        n.db.prepare(`INSERT INTO conteo_detalle (conteo_id, sucursal_id, producto_id, descripcion, existencia_sistema, contado, diferencia, contado_fecha, decision)
          VALUES (900, 2, 1, 'Ibuprofeno', 20, 20, 0, ?, 'cuadra')`).run(new Date(horaDelConteo).toISOString());
        await volver();
        assert.equal(n.stock(), queda, `se contó ${cuando} de la venta, con la central a ${adelanto / HORA} h`);
      }
    }
  });

  await t.test('una central sin las tablas del inventario diario', async (caso) => {
    caso.after(() => n.central.simularFalla(null));
    await empezar();
    n.central.simularFalla({ status: 404, cuerpo: { code: 'PGRST205', message: "Could not find the table 'public.conteo_ultimos' in the schema cache" } }, (metodo, ruta) => /conteo/.test(ruta));
    await venderSinInternet(2);
    await volver();
    assert.equal(n.stock(), 18);
  });
});
