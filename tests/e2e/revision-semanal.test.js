'use strict';
// Revisión semanal del inventario (la hoja que antes se llevaba en Excel): los productos de la lista en
// renglones y el inventario de cada semana en columnas (la semana que se revisa y las 3 anteriores); qué
// semanas no se contaron, quién contó, quién cobró desde el inventario anterior, y el jefe marca la semana
// como revisada cuando ya se terminó de contar.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar } = require('../helpers/escenario');
const { crearNube } = require('../helpers/nube');
const { lunesDe } = require('../../supabase/functions/movil/recomendaciones.mjs');

const esperar = (ms) => new Promise((listo) => setTimeout(listo, ms));

test('revisión semanal del inventario', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central', 'norte'] });
  t.after(cerrarTodo);
  const db = central.db;
  const admin = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });
  const laura = Number((await admin.post('/api/admin/usuarios', { nombre: 'Laura Jefa', usuario: 'laura', password: 'jefa1234', rol: 'jefe', sucursal_id: 1 })).body.id);
  const tarde = Number((await admin.post('/api/admin/usuarios', { nombre: 'Cajera Tarde', usuario: 'tarde2', password: '1234', rol: 'cajero', sucursal_id: 2 })).body.id);
  const jefa = await entrar(servidores.central.base, 'laura', 'jefa1234', { caja: false });
  const para = (await admin.post('/api/productos', { codigo_barras: '7501000000101', descripcion: 'Paracetamol 500 mg', departamento: 'Analgésicos', precio_costo: 10, precio_venta: 25 })).body.id;
  const ibu = (await admin.post('/api/productos', { codigo_barras: '7501000000202', descripcion: 'Ibuprofeno 400 mg', departamento: 'Analgésicos', precio_costo: 12, precio_venta: 30 })).body.id;

  // Cuatro semanas de la Sucursal Norte, del lunes 12 de octubre al domingo 8 de noviembre:
  // la del 12 se contó (faltó un ibuprofeno), la del 19 no se contó, la del 26 cuadró todo y la del 2 de
  // noviembre (la que se revisa) faltó un paracetamol. Un inventario completo de en medio no entra en la hoja.
  const conteo = (fecha, { turno = 'semana', terminadoPor = 2 } = {}) => Number(db.prepare(
    "INSERT INTO conteos (sucursal_id, fecha, turno, estado, productos, contados, terminado_por) VALUES (2, ?, ?, 'cerrado', 2, 2, ?)"
  ).run(fecha, turno, terminadoPor).lastInsertRowid);
  const renglon = (conteoId, productoId, { contado, sistema, quien, hora, motivo = '', primero = null }) => {
    const descripcion = productoId === para ? 'Paracetamol 500 mg' : 'Ibuprofeno 400 mg';
    const cuadra = contado === sistema;
    db.prepare(
      `INSERT INTO conteo_detalle (conteo_id, sucursal_id, producto_id, descripcion, departamento, costo, primer_conteo, contado, existencia_sistema,
         diferencia, reconteos, motivo, contado_por, contado_fecha, decision)
       VALUES (?, 2, ?, ?, 'Analgésicos', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(conteoId, productoId, descripcion, productoId === para ? 10 : 12, primero, contado, sistema, contado - sistema, cuadra ? 0 : 1, motivo, quien, hora,
      cuadra ? 'cuadra' : 'aprobado');
  };
  const s12 = conteo('2026-10-12');
  renglon(s12, para, { contado: 10, sistema: 10, quien: 2, hora: '2026-10-14T16:00:00.000Z' });
  renglon(s12, ibu, { contado: 6, sistema: 7, quien: 2, hora: '2026-10-14T16:05:00.000Z', motivo: 'Se rompió', primero: 5 });
  const s26 = conteo('2026-10-26', { terminadoPor: tarde });
  renglon(s26, para, { contado: 9, sistema: 9, quien: tarde, hora: '2026-10-30T20:00:00.000Z' });
  renglon(s26, ibu, { contado: 5, sistema: 5, quien: tarde, hora: '2026-10-30T20:05:00.000Z' });
  const completo = conteo('2026-11-03', { turno: 'completo' });
  renglon(completo, para, { contado: 1, sistema: 8, quien: 2, hora: '2026-11-03T15:00:00.000Z', motivo: 'Prueba' });
  const s2 = conteo('2026-11-02');
  renglon(s2, para, { contado: 7, sistema: 8, quien: tarde, hora: '2026-11-05T16:00:00.000Z', motivo: 'No se encontró' });
  renglon(s2, ibu, { contado: 5, sistema: 5, quien: 2, hora: '2026-11-05T16:10:00.000Z' });

  // Ventas en la central: quién cobró desde que se terminó el inventario anterior (el del 26) hasta que se
  // empezó a contar el de esta semana
  const caja = Number(db.prepare("INSERT INTO cajas (clave, sucursal_id, numero) VALUES ('caja-norte', 2, 1)").run().lastInsertRowid);
  let folio = 0;
  const venta = (usuario, fecha, cancelada = 0) => {
    folio += 1;
    db.prepare(
      `INSERT INTO ventas (clave, caja_id, sucursal_id, venta_local_id, folio, usuario_id, forma_pago, total, fecha, cancelada)
       VALUES (?, ?, 2, ?, ?, ?, 'efectivo', 50, ?, ?)`
    ).run(`v-${folio}`, caja, folio, folio, usuario, fecha, cancelada);
  };
  venta(2, '2026-10-30T19:00:00.000Z'); // antes de que se terminara el inventario anterior: no cuenta
  venta(2, '2026-11-01T17:00:00.000Z');
  venta(2, '2026-11-03T18:00:00.000Z');
  venta(2, '2026-11-03T19:00:00.000Z', 1); // cancelada: no cuenta
  venta(tarde, '2026-11-04T23:00:00.000Z');
  venta(tarde, '2026-11-05T17:00:00.000Z'); // ya estaban contando: no cuenta

  await t.test('la hoja: la semana y las 3 anteriores en columnas, los productos en renglones', async () => {
    assert.equal((await admin.get('/api/conteos/semana?sucursal_id=2')).status, 403, 'solo el jefe');
    const r = await jefa.get('/api/conteos/semana?sucursal_id=2&desde=2026-11-04');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const hoja = r.body;
    assert.deepEqual([hoja.sucursal, hoja.desde, hoja.hasta, hoja.estado, hoja.revisada], ['Sucursal Norte', '2026-11-02', '2026-11-08', 'hecho', null]);
    assert.deepEqual(hoja.semanas.map((s) => [s.desde, s.hasta, s.estado, s.conteo && s.conteo.id]), [
      ['2026-10-12', '2026-10-18', 'hecho', s12],
      ['2026-10-19', '2026-10-25', 'no_se_hizo', null],
      ['2026-10-26', '2026-11-01', 'hecho', s26],
      ['2026-11-02', '2026-11-08', 'hecho', s2],
    ], 'el inventario completo no es una semana');

    // El de la semana: quién contó, cuándo y quién cobró desde el inventario anterior (sin las canceladas)
    const c = hoja.conteo;
    assert.deepEqual([c.id, c.estado, c.contaron, c.terminador, c.inicio, c.fin, c.periodo_desde],
      [s2, 'cerrado', ['Cajera Tarde', 'Cajero Norte'], 'Cajero Norte', '2026-11-05T16:00:00.000Z', '2026-11-05T16:10:00.000Z', '2026-10-30T20:05:00.000Z']);
    assert.deepEqual(c.cobraron, [{ usuario: 'Cajero Norte', ventas: 2 }, { usuario: 'Cajera Tarde', ventas: 1 }]);
    assert.equal(hoja.ventas_disponibles, true);
    assert.deepEqual([hoja.totales.productos, hoja.totales.contados, hoja.totales.piezas_faltan, hoja.totales.faltante, hoja.totales.con_diferencia],
      [2, 2, 1, 10, 1]);
    assert.deepEqual(hoja.totales_hoja, { semanas_hechas: 3, semanas_sin_hacer: 1, piezas_faltan: 2, piezas_sobran: 0, faltante: 22, sobrante: 0 });

    assert.deepEqual(hoja.productos.map((p) => p.descripcion), ['Ibuprofeno 400 mg', 'Paracetamol 500 mg']);
    const [hojaIbu, hojaPara] = hoja.productos;
    assert.deepEqual(hojaIbu.celdas[s12], {
      estado: 'faltan', contado: 6, sistema: 7, diferencia: -1, valor: -12, primer_conteo: 5, motivo: 'Se rompió', contador: 'Cajero Norte',
      fecha: '2026-10-14T16:05:00.000Z', hora: hojaIbu.celdas[s12].hora,
    });
    assert.deepEqual(Object.keys(hojaIbu.celdas).map(Number).sort((a, b) => a - b), [s12, s26, s2], 'una celda por semana contada');
    assert.deepEqual([hojaIbu.celdas[s26].estado, hojaIbu.celdas[s2].estado], ['cuadra', 'cuadra']);
    assert.deepEqual([hojaIbu.diferencia_semana, hojaIbu.valor_semana, hojaIbu.diferencia_total, hojaIbu.valor_total, hojaIbu.semanas_con_diferencia],
      [0, 0, -1, -12, 1], 'esta semana cuadró, pero hace 3 semanas faltó uno');
    assert.deepEqual([hojaPara.diferencia_semana, hojaPara.valor_semana, hojaPara.diferencia_total, hojaPara.semanas_con_diferencia, hojaPara.celdas[s2].motivo],
      [-1, -10, -1, 1, 'No se encontró']);
  });

  await t.test('solo se marca revisada una semana que ya se terminó de contar', async () => {
    const sinHacer = await jefa.post('/api/conteos/semana/revisar', { sucursal_id: 2, semana: '2026-10-21' });
    assert.equal(sinHacer.status, 400);
    assert.equal(sinHacer.body.codigo, 'SIN_INVENTARIO');
    // Esta semana van a la mitad: todavía no se revisa
    const lunes = lunesDe(new Date().toLocaleDateString('en-CA'));
    const abierto = Number(db.prepare("INSERT INTO conteos (sucursal_id, fecha, turno, estado, productos) VALUES (2, ?, 'semana', 'abierto', 2)").run(lunes).lastInsertRowid);
    renglon(abierto, para, { contado: 3, sistema: 3, quien: 2, hora: new Date().toISOString() });
    db.prepare("INSERT INTO conteo_detalle (conteo_id, sucursal_id, producto_id, descripcion, costo) VALUES (?, 2, ?, 'Ibuprofeno 400 mg', 12)").run(abierto, ibu);
    const actual = (await jefa.get('/api/conteos/semana?sucursal_id=2')).body;
    assert.deepEqual([actual.desde, actual.estado, actual.conteo.id, actual.conteo.estado], [lunes, 'contando', abierto, 'abierto']);
    const contando = await jefa.post('/api/conteos/semana/revisar', { sucursal_id: 2 });
    assert.equal(contando.status, 400);
    assert.equal(contando.body.codigo, 'SIGUEN_CONTANDO');
    // Las semanas de antes de esta, sin inventario, sí son semanas sin hacer (Norte ya tenía lista)
    assert.ok(actual.semanas.slice(0, 3).every((s) => s.estado === 'no_se_hizo'), JSON.stringify(actual.semanas));
  });

  await t.test('el jefe marca la semana como revisada y queda en el registro', async () => {
    const r = await jefa.post('/api/conteos/semana/revisar', { sucursal_id: 2, semana: '2026-11-05' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.revisada.por, 'Laura Jefa');
    assert.equal(r.body.desde, '2026-11-02');
    let revisada = null;
    for (let i = 0; i < 60 && !revisada; i += 1) {
      revisada = (await jefa.get('/api/conteos/semana?sucursal_id=2&desde=2026-11-02')).body.revisada;
      if (!revisada) await esperar(250);
    }
    assert.equal(revisada && revisada.por, 'Laura Jefa', 'se ve revisada al volver a abrirla');
    const cambio = db.prepare("SELECT descripcion, detalle FROM bitacora WHERE tipo = 'inventario_revisado'").get();
    assert.match(cambio.descripcion,
      /^Sucursal Norte: semana del 2 nov\.? al 8 nov\.? revisada \(2 de 2 productos contados; faltaron 1 pieza\(s\), \$10\.00; sobraron 0, \$0\.00\)$/);
    assert.deepEqual([JSON.parse(cambio.detalle).semana, JSON.parse(cambio.detalle).conteo_id], ['2026-11-02', s2]);
    // Marcarla otra vez no la anota dos veces
    assert.equal((await jefa.post('/api/conteos/semana/revisar', { sucursal_id: 2, semana: '2026-11-02' })).body.revisada.por, 'Laura Jefa');
    await esperar(1500);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM bitacora WHERE tipo = 'inventario_revisado'").get().n, 1);
    // Otra semana sigue sin revisar
    assert.equal((await jefa.get('/api/conteos/semana?sucursal_id=2&desde=2026-10-26')).body.revisada, null);
  });

  await t.test('en el celular del jefe es la misma hoja', async () => {
    const nube = await crearNube(central);
    const token = await nube.vincular(laura);
    const r = await nube.pedir('GET', '/api/conteos/semana?sucursal_id=2&desde=2026-11-02', { token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.semanas.length, r.body.totales_hoja.faltante, r.body.conteo.cobraron.length, r.body.revisada.por], [4, 22, 2, 'Laura Jefa']);
    const contando = await nube.pedir('POST', '/api/conteos/semana/revisar', { token, cuerpo: { sucursal_id: 2 } });
    assert.equal(contando.body.codigo, 'SIGUEN_CONTANDO');
    const cajero = await nube.pedir('GET', '/api/conteos/semana?sucursal_id=2', { token: await nube.vincular(2) });
    assert.equal(cajero.status, 403);
    assert.deepEqual(nube.errores, []);
  });
});
