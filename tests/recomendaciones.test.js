'use strict';
// Recomendaciones del jefe: cuánto pedir sin pedir de más después de un pico, lo que va subiendo o
// bajando, la temporada del año pasado, lo que no se mueve y qué farmacia tiene de sobra.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClient } = require('@supabase/supabase-js');
const { iniciarCentralFalsa, sembrarBase } = require('./helpers/central-falsa');
const {
  analizarSerie, explicar, lunesDe, sumarDias, crearRecomendaciones,
} = require('../supabase/functions/movil/recomendaciones.mjs');

// v[0] = esta semana, v[1] = la pasada...
const serie = (valores = {}) => {
  const v = new Array(61).fill(0);
  for (const [k, x] of Object.entries(valores)) v[Number(k)] = x;
  return v;
};
const semanas = (desde, hasta, piezas) => Object.fromEntries(Array.from({ length: hasta - desde + 1 }, (_, i) => [desde + i, piezas]));

test('la semana va de lunes a domingo', () => {
  assert.deepEqual(['2026-11-23', '2026-11-25', '2026-11-29', '2026-11-30'].map(lunesDe), ['2026-11-23', '2026-11-23', '2026-11-23', '2026-11-30']);
  assert.equal(sumarDias('2026-11-23', -7), '2026-11-16');
});

test('lo que se vende parejo: lo de una semana más un poco de colchón, menos lo que hay', () => {
  const m = analizarSerie(serie(semanas(1, 12, 10)), { existencia: 6, dias: 7 });
  assert.deepEqual([m.normal, m.tendencia, m.pico, m.temporada, m.objetivo, m.pedir], [10, 'estable', false, false, 12, 6]);
  assert.equal(Math.floor(m.alcanza), 4, 'con 6 piezas y 10 por semana alcanza para 4 días');
  assert.equal(analizarSerie(serie(semanas(1, 12, 10)), { existencia: 6, dias: 30 }).pedir, 45, 'para un mes: 43 que se esperan, con colchón 51, menos 6');
  assert.equal(analizarSerie(serie(semanas(1, 12, 10)), { existencia: 30, dias: 7 }).pedir, 0, 'si hay de más no se pide');
});

test('después de un pico no se pide de más', () => {
  const m = analizarSerie(serie({ ...semanas(1, 12, 5), 1: 40 }), { existencia: 3, dias: 7 });
  assert.equal(m.pico, true);
  assert.equal(m.normal, 5, 'la semana rara no cuenta');
  assert.equal(m.porSemana, 5);
  assert.equal(m.pedir, 3, 'para una semana: 6 con colchón, menos 3');
  assert.match(explicar(m, { dias: 7 }), /semana rara de 40 piezas: no se toma en cuenta/);
});

test('lo que va subiendo sube poco a poco; lo que va bajando, también', () => {
  const sube = analizarSerie(serie({ ...semanas(5, 12, 6), 1: 12, 2: 13, 3: 12, 4: 14 }), { dias: 7 });
  assert.equal(sube.tendencia, 'sube');
  assert.ok(sube.porSemana > 8.7 && sube.porSemana < 12.75, `entre lo normal y lo reciente (${sube.porSemana})`);
  const baja = analizarSerie(serie({ ...semanas(5, 12, 8), ...semanas(1, 4, 2) }), { dias: 7 });
  assert.equal(baja.tendencia, 'baja');
  assert.match(explicar(baja), /Va bajando/);
  const parejo = analizarSerie(serie({ ...semanas(1, 12, 6), 2: 8 }), { dias: 7 });
  assert.equal(parejo.tendencia, 'estable', 'una semana un poco más alta no es tendencia');
});

test('la temporada del año pasado: al menos lo que se vendió en estas fechas', () => {
  const m = analizarSerie(serie({ ...semanas(1, 12, 5), ...semanas(49, 52, 20), ...semanas(53, 60, 5) }), { existencia: 4, dias: 7 });
  assert.equal(m.temporada, true);
  assert.equal(m.porSemana, 20);
  assert.equal(m.pedir, 20, '24 con colchón, menos 4');
  // Si este año ya empezó la temporada no se cuenta dos veces
  const yaEmpezo = analizarSerie(serie({ ...semanas(5, 12, 5), ...semanas(1, 4, 20), ...semanas(49, 52, 20), ...semanas(53, 60, 5) }), { dias: 7 });
  assert.ok(yaEmpezo.porSemana <= 20, `no más de lo del año pasado (${yaEmpezo.porSemana})`);
  // Algo que solo se vende en temporada
  const soloTemporada = analizarSerie(serie({ ...semanas(49, 52, 6) }), { dias: 7 });
  assert.deepEqual([soloTemporada.temporada, soloTemporada.porSemana], [true, 3]);
});

test('lo que se vende poco: que no falte una; el mínimo se respeta', () => {
  const poco = analizarSerie(serie({ 3: 1 }), { existencia: 0, dias: 7 });
  assert.deepEqual([poco.objetivo, poco.pedir], [1, 1]);
  assert.equal(analizarSerie(serie({ 3: 1 }), { existencia: 1, dias: 7 }).pedir, 0);
  const minimo = analizarSerie(serie({ 10: 1 }), { existencia: 2, minimo: 5, dias: 7 });
  assert.deepEqual([minimo.objetivo, minimo.pedir, minimo.conMinimo], [5, 3, true], 'se vendió hace 10 semanas: su mínimo cuenta');
  assert.match(explicar(minimo), /Su mínimo es 5 piezas/);
  const viejo = analizarSerie(serie({ 20: 4 }), { existencia: 0, minimo: 5, dias: 7 });
  assert.deepEqual([viejo.pedir, viejo.conMinimo], [0, false], 'sin ventas en 3 meses, el mínimo de Eleventa no obliga a pedir');
  const nada = analizarSerie(serie(), { existencia: 0, dias: 30 });
  assert.deepEqual([nada.pedir, nada.ultimaVenta], [0, null]);
  assert.match(explicar(nada), /No se ha vendido en más de un año/);
});

test('recomendaciones con la central', async (t) => {
  const central = await iniciarCentralFalsa();
  t.after(() => central.cerrar());
  const db = central.db;
  sembrarBase(db, {
    sucursales: [
      { id: 1, nombre: 'Sucursal Nuevo León', es_central: true, activa: true },
      { id: 2, nombre: 'Sucursal Libertad y 47', es_central: false, activa: true },
      { id: 17, nombre: 'Sucursal Jazmin y 44', es_central: false, activa: true },
    ],
    productos: [
      { id: 1, codigo_barras: 'P1', descripcion: 'PARACETAMOL 500MG', departamento: 'GENERICOS', precio_costo: 12, precio_venta: 28 },
      { id: 2, codigo_barras: 'P2', descripcion: 'AMOXICILINA 500MG', departamento: 'PATENTE', precio_costo: 40, precio_venta: 95 },
      { id: 3, codigo_barras: 'P3', descripcion: 'JARABE PARA LA TOS', departamento: 'PATENTE', precio_costo: 30, precio_venta: 60 },
      { id: 4, codigo_barras: 'P4', descripcion: 'ANTIGRIPAL', departamento: 'GENERICOS', precio_costo: 20, precio_venta: 45 },
      { id: 5, codigo_barras: 'P5', descripcion: 'CREMA QUE NO SE MUEVE', departamento: 'HIGIENE', precio_costo: 50, precio_venta: 90 },
      { id: 6, codigo_barras: 'P6', descripcion: 'VENDAS', departamento: 'CURACION', precio_costo: 8, precio_venta: 15 },
      { id: 7, codigo_barras: 'P7', descripcion: 'DADO DE BAJA', departamento: 'GENERICOS', precio_costo: 1, precio_venta: 2, activo: false },
      { id: 8, codigo_barras: 'P8', descripcion: 'APLICACION DE INYECCION', departamento: '', precio_costo: 0, precio_venta: 30, usa_inventario: false },
    ],
    inventario: [
      { producto_id: 1, sucursal_id: 1, existencia: 6 }, { producto_id: 1, sucursal_id: 17, existencia: 40 },
      { producto_id: 3, sucursal_id: 1, existencia: 3 }, { producto_id: 4, sucursal_id: 1, existencia: 10 },
      { producto_id: 5, sucursal_id: 1, existencia: 7 }, { producto_id: 6, sucursal_id: 1, existencia: 30 },
      { producto_id: 7, sucursal_id: 1, existencia: 5 },
    ],
  });
  // Hoy es miércoles 25 de noviembre de 2026: esta semana empezó el lunes 23
  const semanaActual = '2026-11-23';
  const historial = db.prepare('INSERT INTO demanda_historica (sucursal_id, producto_id, semana, piezas) VALUES (?, ?, ?, ?)');
  const cargar = (sucursal, producto, valores) => {
    for (const [k, piezas] of Object.entries(valores)) historial.run(sucursal, producto, sumarDias(semanaActual, -7 * Number(k)), piezas);
  };
  cargar(1, 1, semanas(1, 12, 10));
  cargar(17, 1, semanas(1, 12, 2));
  cargar(1, 2, { ...semanas(5, 12, 6), 1: 12, 2: 13, 3: 12, 4: 14 });
  cargar(1, 3, { ...semanas(2, 12, 5), 1: 40 });
  cargar(1, 4, { ...semanas(1, 12, 5), ...semanas(49, 52, 20), ...semanas(53, 60, 5) });
  cargar(17, 5, semanas(1, 12, 1));
  cargar(1, 6, { ...semanas(5, 12, 8), ...semanas(1, 4, 2) });
  cargar(1, 7, semanas(1, 12, 9));
  cargar(1, 8, semanas(1, 12, 9));
  // Ventas del sistema: el domingo 22 a las 11:30 pm (ya es lunes en UTC) cuenta en la semana pasada
  db.prepare("INSERT INTO cajas (id, clave, sucursal_id) VALUES (1, 'c1', 1)").run();
  const venta = db.prepare('INSERT INTO ventas (id, clave, caja_id, sucursal_id, venta_local_id, folio, forma_pago, total, fecha, cancelada) VALUES (?, ?, 1, 1, ?, ?, ?, 0, ?, ?)');
  const linea = db.prepare('INSERT INTO venta_detalle (venta_id, sucursal_id, fecha, producto_id, descripcion, cantidad, precio_unitario, importe) VALUES (?, 1, ?, ?, ?, ?, 28, 0)');
  venta.run(1, 'v1', 1, 1, 'efectivo', '2026-11-24T18:00:00Z', 0);
  linea.run(1, '2026-11-24T18:00:00Z', 1, 'PARACETAMOL 500MG', 3);
  linea.run(1, '2026-11-24T18:00:00Z', 0, 'Artículo común', 50);
  venta.run(2, 'v2', 2, 2, 'efectivo', '2026-11-24T19:00:00Z', 1);
  linea.run(2, '2026-11-24T19:00:00Z', 1, 'PARACETAMOL 500MG', 100);
  venta.run(3, 'v3', 3, 3, 'efectivo', '2026-11-23T06:30:00Z', 0);
  linea.run(3, '2026-11-23T06:30:00Z', 6, 'VENDAS', 1);

  const supabase = createClient(central.url, central.key, { auth: { persistSession: false, autoRefreshToken: false } });
  class ErrorApp extends Error {
    constructor(mensaje, { status = 400, codigo = '' } = {}) {
      super(mensaje);
      this.status = status;
      this.codigo = codigo;
    }
  }
  const consultar = async (builder) => {
    const r = await builder;
    if (r.error) throw Object.assign(new ErrorApp(r.error.message, { status: 502, codigo: r.error.code }), { central: r.error });
    return r;
  };
  const rec = crearRecomendaciones({ sb: () => supabase, consultar, ErrorApp, fechas: { diaDe: () => '2026-11-25' }, zona: 'America/Hermosillo' });
  const jefe = { id: 3, rol: 'admin', jefe: 1, es_central: 1 };
  const porId = (lista, id) => lista.find((x) => x.id === id);

  await t.test('solo el jefe', async () => {
    await assert.rejects(rec.calcular({ id: 1, rol: 'admin', jefe: 0, es_central: 1 }), (e) => e.status === 403);
    await assert.rejects(rec.producto({ id: 2, rol: 'cajero', es_central: 0 }, 1), (e) => e.status === 403);
  });

  await t.test('qué pedir en Nuevo León: lo que se acaba primero, con quién tiene de sobra', async () => {
    const r = await rec.calcular(jefe, { sucursal_id: '1', dias: '7' });
    assert.equal(r.sucursal, 'Sucursal Nuevo León');
    const lista = r.pedir.productos;
    assert.deepEqual(lista.map((p) => p.id).slice(0, 4), [2, 4, 1, 3], 'primero lo agotado; luego lo que alcanza para menos días (el antigripal 3, el paracetamol y el jarabe 4)');
    assert.deepEqual(porId(lista, 2).etiquetas, ['agotado', 'sube']);
    assert.deepEqual(porId(lista, 3).etiquetas, ['pico']);
    const para = porId(lista, 1);
    assert.deepEqual([para.hay, para.por_semana, para.pedir, para.importe], [6, 10, 6, 72]);
    assert.deepEqual(para.otra, { sucursal_id: 17, sucursal: 'Sucursal Jazmin y 44', sobra: 28 }, 'Jazmín tiene 40 y vende 2 por semana');
    assert.ok(porId(lista, 4).etiquetas.includes('temporada'));
    assert.equal(porId(lista, 7), undefined, 'lo dado de baja no sale');
    assert.equal(porId(lista, 8), undefined, 'lo que no lleva inventario no sale');
    assert.equal(r.pedir.costo, Math.round(lista.reduce((t, p) => t + p.importe, 0) * 100) / 100);
  });

  await t.test('lo más vendido, lo que sube, lo que baja, la temporada y lo que no se mueve', async () => {
    const r = await rec.calcular(jefe, { sucursal_id: '1', periodo: '4' });
    assert.deepEqual(r.mas_vendidos.slice(0, 2).map((p) => [p.id, p.piezas]), [[3, 55], [2, 51]]);
    assert.equal(porId(r.mas_vendidos, 1).cambio, 0, '40 piezas, igual que las 4 semanas de antes');
    assert.deepEqual(r.sube.map((p) => p.id), [2]);
    assert.deepEqual(r.baja.map((p) => p.id), [6]);
    assert.deepEqual(r.temporada.map((p) => [p.id, p.anio_pasado, p.antes]), [[4, 20, 5]]);
    assert.deepEqual(r.sin_movimiento.productos.map((p) => [p.id, p.sucursal, p.valor, p.ultima_venta]), [[5, 'Sucursal Nuevo León', 350, null]]);
    assert.deepEqual(r.sin_movimiento.productos[0].se_vende_en, [{ sucursal: 'Sucursal Jazmin y 44', por_semana: 1 }], 'en Jazmín sí se vende: mejor mandárselo');
    assert.ok(r.departamentos.includes('PATENTE'));
  });

  await t.test('todas las farmacias juntas', async () => {
    const r = await rec.calcular(jefe, { sucursal_id: 'todas', dias: '7' });
    assert.equal(r.sucursal, 'Todas las farmacias');
    const para = porId(r.pedir.productos, 1);
    assert.equal(para, undefined, 'entre todas hay 46 y se venden 12 por semana: alcanza');
    assert.equal(porId(r.mas_vendidos, 1).piezas, 48);
  });

  await t.test('un producto a detalle: cada farmacia, sus semanas y la explicación', async () => {
    const r = await rec.producto(jefe, 1, { sucursal_id: '1', dias: '7' });
    assert.equal(r.producto.descripcion, 'PARACETAMOL 500MG');
    assert.equal(r.semanas.length, 26);
    assert.deepEqual(r.semanas.at(-1), { semana: '2026-11-23', piezas: 3, anio_pasado: 0 }, 'esta semana: las 3 del sistema (la cancelada no cuenta)');
    assert.deepEqual(r.farmacias.map((f) => [f.sucursal, f.hay, f.por_semana]),
      [['Sucursal Nuevo León', 6, 10], ['Sucursal Libertad y 47', 0, 0], ['Sucursal Jazmin y 44', 40, 2]]);
    assert.match(r.explicacion, /Normalmente se venden 10 piezas por semana\. .*conviene pedir 6 piezas\./);
    const vendas = await rec.producto(jefe, 6, { sucursal_id: '1' });
    assert.equal(vendas.semanas.at(-2).piezas, 3, 'la venta del domingo 11:30 pm cuenta en la semana del 16 (2 + 1)');
    await assert.rejects(rec.producto(jefe, 7), (e) => e.status === 404, 'lo dado de baja no');
  });

  await t.test('sin la función en la central se avisa claro', async () => {
    const otra = await iniciarCentralFalsa({ rpc: { recomendaciones_datos: undefined } });
    t.after(() => otra.cerrar());
    sembrarBase(otra.db, { sucursales: [{ id: 1, nombre: 'Central', es_central: true, activa: true }] });
    const cliente = createClient(otra.url, otra.key, { auth: { persistSession: false, autoRefreshToken: false } });
    const sinFuncion = crearRecomendaciones({ sb: () => cliente, consultar, ErrorApp, fechas: { diaDe: () => '2026-11-25' } });
    await assert.rejects(sinFuncion.calcular(jefe), (e) => e.codigo === 'FALTA_ACTUALIZAR_CENTRAL' && /Falta actualizar la base central/.test(e.message));
  });
});
