'use strict';
// El módem está prendido pero no hay internet: la central no contesta, ni para decir que no. La caja espera un
// momento la primera vez y después trabaja con su copia sin volver a congelarse; cuando el internet regresa, se da
// cuenta sola y sube lo vendido.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { escenarioCentral, abrirCaja } = require('../helpers/escenario');
const { iniciarServidor, cliente } = require('../helpers/servidor');
const { crearDirTemporal, borrarDir, esperar } = require('../helpers/temporal');

const CODIGO = '7501000000017';
const INICIAL = 1000; // piezas al empezar: de sobra para todas las ventas de la prueba, aunque la computadora sea rápida
// Lo más que espera la caja a la central con el cliente enfrente (escanear, buscar, cobrar, entrar). Esperar a la
// central tarda por lo menos esto, y así se distingue de lo que tarda la propia computadora: cada venta espera a que el
// disco confirme que quedó guardada (lo que la protege de un apagón), y con el disco ocupado (OneDrive, el antivirus)
// eso llegó a tardar 3/4 de segundo. Con 700 ms la prueba fallaba de vez en cuando sin que la caja esperara a nadie.
const LECTURA_MS = 2000;
const CONSULTA_MS = 3500; // lo que espera todo lo demás: lo que sí espera a la central nunca llega a esto
const CAIDA_MS = 900; // cada cuánto se pregunta si ya contesta
const envExtra = {
  CENTRAL_ESPERA_LECTURA_MS: String(LECTURA_MS),
  SUPABASE_TIMEOUT_MS: String(CONSULTA_MS),
  CENTRAL_ESPERA_CAIDA_MS: String(CAIDA_MS),
};

const cronometrar = async (fn) => {
  const inicio = Date.now();
  const r = await fn();
  return { ms: Date.now() - inicio, r };
};

test('con el módem prendido pero sin internet la caja no se congela', async (t) => {
  const { central, cerrarTodo } = await escenarioCentral({ computadoras: [] });
  const dir = crearDirTemporal('modem');
  const dbPath = path.join(dir, 'farmacia.db');
  let pc = await iniciarServidor({ nombre: 'norte', centralUrl: central.url, dbPath, envExtra });
  t.after(async () => { await pc.cerrar(); await cerrarTodo(); await borrarDir(dir); });
  central.db.prepare("INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta) VALUES (1, ?, 'Paracetamol 500 mg', 8, 25)").run(CODIGO);
  central.db.prepare('INSERT INTO inventario (producto_id, sucursal_id, existencia) VALUES (1, 2, ?)').run(INICIAL);
  const stock = () => central.db.prepare('SELECT existencia FROM inventario WHERE producto_id = 1 AND sucursal_id = 2').get().existencia;

  const caja = cliente(pc.base);
  await caja.login('cajero2', '1234');
  await caja.get('/api/admin/sucursales');
  await abrirCaja(caja);
  const escanear = () => caja.get(`/api/productos/codigo/${CODIGO}`);
  const vender = () => caja.post('/api/ventas', { partidas: [{ producto_id: 1, cantidad: 1 }], forma_pago: 'efectivo', pago: 25 });
  const situacion = async () => (await caja.get('/api/productos/sincronizacion')).body;
  assert.equal((await escanear()).body.existencia_local, INICIAL);
  let vendidas = 0;

  await t.test('la primera venta espera un momento, no los 8 segundos', async () => {
    central.simularColgada(true);
    const { ms, r } = await cronometrar(vender);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.inventarioPendiente, true);
    vendidas += 1;
    assert.ok(ms < CONSULTA_MS, `tardó ${ms} ms`);
    assert.equal((await situacion()).falla?.tipo, 'red', 'el aviso de la barra lo dice');
  });

  await t.test('después nada vuelve a esperar, aunque el internet no regrese', async () => {
    const lentas = [];
    const hasta = Date.now() + 3 * (CAIDA_MS + CONSULTA_MS);
    const pasos = {
      escanear,
      buscar: () => caja.get('/api/productos/buscar?q=paracetamol'),
      cobrar: async () => { vendidas += 1; return vender(); },
      productos: () => caja.get('/api/productos'),
      sucursales: () => caja.get('/api/admin/sucursales'),
      'entrar otra vez': () => cliente(pc.base).login('cajero2', '1234'),
    };
    while (Date.now() < hasta) {
      for (const [nombre, paso] of Object.entries(pasos)) {
        const { ms, r } = await cronometrar(paso);
        assert.equal(r.status, 200, `${nombre}: ${JSON.stringify(r.body)}`);
        if (ms >= LECTURA_MS) lentas.push(`${nombre}: ${ms} ms`);
      }
      await esperar(150);
    }
    assert.deepEqual(lentas, []);
  });

  await t.test('una contraseña que esta computadora no conoce no deja entrar ni hace esperar de más', async () => {
    const intento = () => fetch(`${pc.base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: 'cajero2', password: 'otra' }),
    });
    const { ms, r } = await cronometrar(intento);
    assert.equal(r.status, 401);
    assert.ok(ms < CONSULTA_MS, `tardó ${ms} ms`);
  });

  await t.test('al abrir el programa así, se entra y se vende', async () => {
    await pc.cerrar();
    pc = await iniciarServidor({ nombre: 'norte', centralUrl: central.url, dbPath, envExtra });
    const otra = cliente(pc.base);
    const { ms } = await cronometrar(() => otra.login('cajero2', '1234'));
    assert.ok(ms < CONSULTA_MS, `tardó ${ms} ms`);
    const escaneo = await cronometrar(() => otra.get(`/api/productos/codigo/${CODIGO}`));
    assert.equal(escaneo.r.body.existencia_local, INICIAL - vendidas);
    assert.ok(escaneo.ms < LECTURA_MS, `tardó ${escaneo.ms} ms`);
    Object.assign(caja, otra);
    for (const pagina of ['/', '/login.html']) {
      const html = await (await fetch(pc.base + pagina)).text();
      const deInternet = (html.match(/<(link|script)\b[^>]*>/g) || [])
        .filter((e) => /(src|href)="https?:/.test(e) && (/^<script/.test(e) || /stylesheet/.test(e)));
      assert.deepEqual(deInternet, [], `${pagina} no espera nada de internet para mostrarse`);
    }
  });

  await t.test('cuando regresa el internet se da cuenta sola y sube lo vendido una sola vez', async () => {
    central.simularColgada(false);
    let estado = await situacion();
    // Puede quedar una pregunta colgada de antes (hasta CONSULTA_MS) y la siguiente sale CAIDA_MS después
    for (let i = 0; i < 100 && !estado.disponible; i += 1) {
      await esperar(100);
      estado = await situacion();
    }
    assert.equal(estado.disponible, true, 'sin que nadie use nada que la necesite');
    for (let i = 0; i < 60 && estado.pendientes; i += 1) {
      await caja.get(`/api/productos/codigo/${CODIGO}`);
      await esperar(100);
      estado = await situacion();
    }
    assert.equal(estado.pendientes, 0);
    assert.equal(stock(), INICIAL - vendidas);
    assert.equal((await caja.get(`/api/productos/codigo/${CODIGO}`)).body.existencia_local, INICIAL - vendidas);
  });
});
