'use strict';
// Arranque con el Eleventa de cada farmacia: detecta desde cuándo es propio el historial de cada sucursal
// (sus bases se hicieron copiando otra), qué productos entran, los precios de la central, la existencia
// (lo heredado y lo negativo en 0), lo vendido por semana (sin apoyos ni mermas) y que la operación
// quede en cero sin tocar usuarios, productos ni la lista del inventario.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClient } = require('@supabase/supabase-js');
const { iniciarCentralFalsa, sembrarBase } = require('./helpers/central-falsa');
const { leerArchivo, prepararFarmacias, leerCentral, planear, resumir, aplicarPlan, lunesDe } = require('../scripts/arrancar-con-eleventa');

const renglon = (campos) => `#${campos.join('|')}#${' '.repeat(30)}`;
const producto = (codigo, descripcion, costo, venta, depto = 'GENERICOS', minimo = 0) => renglon([codigo, descripcion, 'U', `${costo}.0000`, `${venta}.0000`, '0.0000', depto, `${minimo}.0000`, '']);
// Como en Eleventa: el mismo departamento puede estar dado de alta dos veces escrito distinto
const DEPTOS = [renglon(['1', 'GENERICOS', '1']), renglon(['2', 'PATENTE', '1']), renglon(['3', 'Genéricos ', '1']), renglon(['4', 'CURACION', '1']), renglon(['5', '.', '1'])].join('\r\n');

// Lo de antes de que existieran las sucursales (lo comparten las tres bases)
function historialComun() {
  const filas = [];
  for (let i = 1; i <= 120; i += 1) {
    const dia = `2024-0${1 + (i % 9)}-1${i % 9} 10:00:0${i % 10}`;
    filas.push({ id: i, codigo: i % 2 ? 'C-101' : 'C-HEREDADO', cuando: dia, tipo: i === 120 ? 'a' : 's', habia: '0', cantidad: i === 120 ? '5' : '0' });
  }
  return filas;
}
const texto = (filas) => filas.map((f) => renglon([String(f.id), f.codigo, `${f.cuando}.0000`, f.tipo, `${f.habia}.0000`, `${f.cantidad}.0000`])).join('\r\n');

function exportaciones() {
  const comun = historialComun();
  // Nuevo León (la central): sigue vendiendo
  const nl = [...comun,
    { id: 121, codigo: 'C-101', cuando: '2026-11-02 10:00:00', tipo: 'a', habia: '0', cantidad: '30' },
    { id: 122, codigo: 'C-101', cuando: '2026-11-03 11:00:00', tipo: 's', habia: '30', cantidad: '4' },
    { id: 123, codigo: 'C-101', cuando: '2026-11-10 11:00:00', tipo: 's', habia: '26', cantidad: '6' },
    { id: 124, codigo: 'C-NUEVO', cuando: '2026-11-05 12:00:00', tipo: 'e', habia: '0', cantidad: '8' },
    { id: 125, codigo: 'C-NUEVO', cuando: '2026-11-06 12:00:00', tipo: 's', habia: '8', cantidad: '2' },
    { id: 126, codigo: 'C-NUEVO', cuando: '2026-11-06 18:00:00', tipo: 'd', habia: '6', cantidad: '1' },
    { id: 127, codigo: 'C-VIEJO', cuando: '2024-12-01 09:00:00', tipo: 'a', habia: '0', cantidad: '0' },
    { id: 128, codigo: 'C-PIEZAS', cuando: '2025-02-01 09:00:00', tipo: 'a', habia: '0', cantidad: '3' },
    { id: 129, codigo: 'C-SINPRECIO', cuando: '2026-10-01 09:00:00', tipo: 'a', habia: '0', cantidad: '2' },
    { id: 130, codigo: 'C-HEREDADO', cuando: '2025-05-01 09:00:00', tipo: 's', habia: '5', cantidad: '5' },
  ];
  // Jazmín: copia de Nuevo León (los primeros 120) y luego lo suyo
  const jazmin = [...comun,
    { id: 121, codigo: 'C-101', cuando: '2025-03-01 10:00:00', tipo: 'a', habia: '0', cantidad: '10' },
    ...Array.from({ length: 15 }, (_, k) => ({ id: 122 + k, codigo: k === 0 ? 'C-101' : `C-APOYO-${k}`, cuando: '2026-11-04 08:00:00', tipo: 's', habia: '10', cantidad: '1' })),
    { id: 140, codigo: 'C-101', cuando: '2026-11-11 16:00:00', tipo: 's', habia: '9', cantidad: '3' },
    { id: 141, codigo: 'C-NEGATIVO', cuando: '2026-11-12 16:00:00', tipo: 's', habia: '1', cantidad: '3' },
  ];
  // Libertad: copia de Jazmín (hasta el 130) y luego lo suyo
  const libertad = [...jazmin.slice(0, 130),
    { id: 131, codigo: 'C-101', cuando: '2026-11-13 10:00:00', tipo: 'a', habia: '0', cantidad: '7' },
    { id: 132, codigo: 'C-SOLO-LIB', cuando: '2026-11-14 10:00:00', tipo: 'e', habia: '0', cantidad: '4' },
  ];
  const productosNL = [
    producto('C-101', 'PARACETAMOL 500MG C/10', 12, 28, 'GENERICOS', 5),
    producto('C-NUEVO', 'AMOXICILINA 500MG', 40, 95, 'PATENTE'),
    producto('C-VIEJO', 'CREMA QUE YA NO SE VENDE', 10, 20),
    producto('C-PIEZAS', 'JARABE SIN MOVIMIENTO', 30, 60, 'Genéricos '),
    producto('C-SINPRECIO', 'MUESTRA MEDICA', 0, 0),
    producto('C-HEREDADO', 'GASAS', 5, 10),
  ].join('\r\n');
  const productosSuc = [
    producto('C-101', 'PARACETAMOL 500MG C/10', 12, 28),
    producto('C-NEGATIVO', 'VENDAS', 8, 15, '.'),
    producto('C-HEREDADO', 'GASAS', 5, 10),
    producto('C-SOLO-LIB', 'ALCOHOL 250ML', 20, 35, 'CURACION'),
    ...Array.from({ length: 14 }, (_, k) => producto(`C-APOYO-${k + 1}`, `PRODUCTO DE APOYO ${k + 1}`, 1, 2)),
  ].join('\r\n');
  return [
    { nombre: 'Nuevo León', archivo: 'nl.fdb', sucursal_id: 1, central: true, rfc: 'RIMA840116U87', exportado: { productosTexto: productosNL, historialTexto: texto(nl), departamentosTexto: DEPTOS } },
    { nombre: 'Jazmín', archivo: 'jazmin.fdb', sucursal_id: 17, direccion: 'Calle Tres 30', telefono: '6530000001', rfc: 'XAXX010101000', exportado: { productosTexto: productosSuc, historialTexto: texto(jazmin), departamentosTexto: DEPTOS } },
    { nombre: 'Libertad', archivo: 'libertad.fdb', crear: 'Sucursal Libertad y 47', direccion: 'Calle Cuatro 40', telefono: '6530000002', rfc: 'XEXX010101000', exportado: { productosTexto: productosSuc, historialTexto: texto(libertad), departamentosTexto: DEPTOS } },
  ].map(({ exportado, ...f }) => ({ ...f, ...leerArchivo(exportado) }));
}

test('las semanas van de lunes a domingo', () => {
  assert.equal(lunesDe('2026-11-24'), '2026-11-23');
  assert.equal(lunesDe('2026-11-23'), '2026-11-23');
  assert.equal(lunesDe('2026-11-29'), '2026-11-23');
});

test('arranque con el Eleventa de cada farmacia', async (t) => {
  const central = await iniciarCentralFalsa();
  t.after(() => central.cerrar());
  sembrarBase(central.db, {
    sucursales: [
      { id: 1, nombre: 'Sucursal Nuevo León', direccion: 'Calle Uno 10', telefono: '6530000010', es_central: true, activa: true },
      { id: 17, nombre: 'Sucursal Jazmin y 44', direccion: 'Calle Dos 20', telefono: '6530000017', es_central: false, activa: true },
    ],
    usuarios: [{ id: 1, nombre: 'Administrador', usuario: 'admin', password_hash: 'x', rol: 'admin', sucursal_id: 1, activo: true }],
    departamentos: [{ nombre: 'GENERICOS' }, { nombre: 'SIN DEPARTAMENTO' }],
    productos: [
      { id: 1, codigo_barras: 'C-101', descripcion: 'PARACETAMOL 500MG C/10', departamento: 'GENERICOS', precio_costo: 12, precio_venta: 25 },
      { id: 2, codigo_barras: 'C-SOLO-SISTEMA', descripcion: 'DADO DE ALTA EN EL SISTEMA', departamento: '', precio_costo: 5, precio_venta: 9 },
    ],
    inventario: [
      { producto_id: 1, sucursal_id: 1, existencia: 99, minimo: 2 },
      { producto_id: 1, sucursal_id: 17, existencia: 50, minimo: 0 },
      { producto_id: 2, sucursal_id: 1, existencia: 7, minimo: 0 },
    ],
  });
  const db = central.db;
  // Operación de prueba que debe desaparecer
  db.prepare("INSERT INTO cajas (id, clave, sucursal_id) VALUES (1, 'caja-prueba', 1)").run();
  db.prepare("INSERT INTO ventas (id, clave, caja_id, sucursal_id, venta_local_id, folio, forma_pago, total, fecha) VALUES (1, 'v1', 1, 1, 1, 1, 'efectivo', 50, '2026-11-20T10:00:00Z')").run();
  db.prepare("INSERT INTO venta_detalle (venta_id, sucursal_id, fecha, producto_id, descripcion, cantidad, precio_unitario, importe) VALUES (1, 1, '2026-11-20T10:00:00Z', 1, 'x', 2, 25, 50)").run();
  db.prepare("INSERT INTO movimientos_inventario (producto_id, sucursal_id, tipo, cantidad, nota) VALUES (1, 1, 'entrada', 2, 'prueba')").run();
  db.prepare("INSERT INTO bitacora (clave, tipo, descripcion) VALUES ('b1', 'cotizacion_creada', 'prueba')").run();
  db.prepare("INSERT INTO conteos (id, sucursal_id, fecha, turno, estado, productos) VALUES (1, 1, '2026-11-24', 'manana', 'abierto', 1)").run();
  db.prepare("INSERT INTO conteo_detalle (conteo_id, sucursal_id, producto_id, descripcion) VALUES (1, 1, 1, 'x')").run();
  const apoyoPrueba = db.prepare("INSERT INTO apoyos (folio, origen_id, destino_id, estado) VALUES (17, 1, 17, 'enviado')").run().lastInsertRowid;
  const pedidoPrueba = db.prepare("INSERT INTO pedidos (folio, sucursal_id, surtidor_id, estado) VALUES (1, 17, 1, 'enviado')").run().lastInsertRowid;
  const renglonPrueba = db.prepare("INSERT INTO pedido_detalle (pedido_id, producto_id, descripcion, cantidad, cantidad_surtida) VALUES (?, 1, 'x', 3, 1)")
    .run(pedidoPrueba).lastInsertRowid;
  db.prepare('INSERT INTO pedido_surtido (apoyo_id, pedido_id, pedido_detalle_id, producto_id, cantidad) VALUES (?, ?, ?, 1, 1)')
    .run(apoyoPrueba, pedidoPrueba, renglonPrueba);
  db.prepare("INSERT INTO conteo_lista (sucursal_id, producto_id) VALUES (1, 1)").run();
  const supabase = createClient(central.url, central.key, { auth: { persistSession: false, autoRefreshToken: false } });

  const farmacias = prepararFarmacias(exportaciones());
  const [nl, jazmin, libertad] = farmacias;
  let plan;

  await t.test('detecta de quién es copia cada base y desde cuándo es propio su historial', () => {
    assert.deepEqual([nl.copiaDe, nl.propioDesde], [null, '2024-02-11']);
    assert.deepEqual([jazmin.copiaDe, jazmin.propioDesde], ['Nuevo León', '2025-03-01']);
    assert.deepEqual([libertad.copiaDe, libertad.propioDesde], ['Jazmín', '2026-11-13']);
  });

  await t.test('el plan: productos nuevos, precios de la central, existencias y ventas por semana', async () => {
    const actual = await leerCentral(supabase);
    assert.equal(actual.estructura_lista, true);
    plan = planear({ farmacias, central: actual, borrarCajas: true });
    const r = resumir(plan);
    assert.deepEqual([...plan.nuevos.keys()].sort(), ['C-APOYO-1', 'C-APOYO-10', 'C-APOYO-11', 'C-APOYO-12', 'C-APOYO-13', 'C-APOYO-14', 'C-APOYO-2', 'C-APOYO-3', 'C-APOYO-4', 'C-APOYO-5', 'C-APOYO-6', 'C-APOYO-7', 'C-APOYO-8', 'C-APOYO-9', 'C-NEGATIVO', 'C-NUEVO', 'C-PIEZAS', 'C-SOLO-LIB'],
      'entran los que se movieron en el último año o tienen piezas; no la crema vieja, ni las gasas (heredadas), ni la muestra sin precio');
    assert.equal(plan.nuevos.get('C-PIEZAS').por, 'piezas');
    assert.deepEqual([plan.nuevos.get('C-NUEVO').fila.departamento, plan.nuevos.get('C-NUEVO').origen], ['PATENTE', 'Nuevo León']);
    assert.equal(plan.nuevos.get('C-PIEZAS').fila.departamento, 'GENERICOS', 'escrito distinto en Eleventa, queda con el nombre que ya tiene la central');
    assert.equal(plan.nuevos.get('C-SOLO-LIB').origen, 'Libertad', 'si la central no lo tiene, los datos de la farmacia donde se movió');
    assert.equal(plan.nuevos.get('C-NEGATIVO').fila.departamento, 'SIN DEPARTAMENTO', 'el departamento "." no se crea');
    assert.deepEqual(plan.deptosNuevos.sort(), ['CURACION', 'PATENTE']);
    assert.deepEqual(plan.precios.map((p) => [p.descripcion, p.cambios]), [['PARACETAMOL 500MG C/10', { precio_venta: 28 }]]);
    assert.equal(r.productos_nuevos.sin_precio_no_entran, 1);

    const [fNL, fJaz, fLib] = plan.farmacias;
    const existencia = (f, codigo) => (f.existencias.find((e) => e.codigo === codigo) || {}).existencia || 0;
    assert.deepEqual([existencia(fNL, 'C-101'), existencia(fNL, 'C-HEREDADO'), existencia(fNL, 'C-NUEVO'), existencia(fNL, 'C-PIEZAS')], [20, 0, 7, 3]);
    assert.deepEqual([existencia(fJaz, 'C-101'), existencia(fJaz, 'C-NEGATIVO'), fJaz.heredadas, fJaz.negativas], [6, 0, 1, 1],
      'en Jazmín las gasas eran de Nuevo León (heredadas) y las vendas quedaron en negativo');
    assert.deepEqual([existencia(fLib, 'C-101'), existencia(fLib, 'C-SOLO-LIB')], [7, 4]);
    assert.deepEqual([fLib.crear, fLib.datos.rfc, fJaz.datos.telefono], ['Sucursal Libertad y 47', 'XEXX010101000', '6530000001']);

    const semana = (f, codigo) => f.demanda.filter((d) => d.codigo === codigo).map((d) => [d.semana, d.piezas]);
    assert.deepEqual(semana(fNL, 'C-101').slice(-2), [['2026-11-02', 4], ['2026-11-09', 6]]);
    assert.deepEqual(semana(fNL, 'C-NUEVO'), [['2026-11-02', 1]], 'salió 2 y regresó 1');
    assert.deepEqual(semana(fJaz, 'C-101'), [['2026-11-09', 3]], 'el apoyo de 15 productos a la vez no cuenta como venta');
    assert.equal(fJaz.momentos_grandes, 1);
    assert.equal(central.db.prepare('SELECT COUNT(*) AS n FROM ventas').get().n, 1, 'planear no toca nada');
  });

  await t.test('al aplicarlo: operación en cero, farmacias, productos, precios, existencias y ventas por semana', async () => {
    const hecho = await aplicarPlan(supabase, plan);
    for (const tabla of ['ventas', 'venta_detalle', 'cajas', 'apoyos', 'pedido_surtido', 'pedido_detalle', 'pedidos', 'conteos', 'conteo_detalle']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${tabla}`).get().n, 0, tabla);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM movimientos_inventario WHERE nota = 'prueba'").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM bitacora WHERE descripcion = 'prueba'").get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM usuarios_central').get().n, 1, 'los usuarios se quedan');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM conteo_lista').get().n, 1, 'la lista del inventario se queda');

    const libertadId = db.prepare("SELECT id FROM sucursales WHERE nombre = 'Sucursal Libertad y 47'").get().id;
    const suc = (id) => db.prepare('SELECT direccion, telefono, rfc FROM sucursales WHERE id = ?').get(id);
    assert.deepEqual(suc(libertadId), { direccion: 'Calle Cuatro 40', telefono: '6530000002', rfc: 'XEXX010101000' });
    assert.deepEqual(suc(17), { direccion: 'Calle Tres 30', telefono: '6530000001', rfc: 'XAXX010101000' });
    assert.equal(suc(1).rfc, 'RIMA840116U87');

    assert.equal(db.prepare("SELECT precio_venta FROM productos WHERE codigo_barras = 'C-101'").get().precio_venta, 28);
    assert.equal(db.prepare("SELECT precio_venta FROM productos WHERE codigo_barras = 'C-SOLO-SISTEMA'").get().precio_venta, 9, 'lo que no está en Eleventa no se toca');
    assert.equal(hecho.productos_nuevos, 18);
    const productos = db.prepare('SELECT COUNT(*) AS n FROM productos').get().n;
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM inventario').get().n, productos * 3, 'cada producto en cada farmacia');

    const existencia = (codigo, sucursal) => db.prepare('SELECT i.existencia FROM inventario i JOIN productos p ON p.id = i.producto_id WHERE p.codigo_barras = ? AND i.sucursal_id = ?').get(codigo, sucursal).existencia;
    assert.deepEqual([existencia('C-101', 1), existencia('C-101', 17), existencia('C-101', libertadId)], [20, 6, 7]);
    assert.deepEqual([existencia('C-SOLO-SISTEMA', 1), existencia('C-NEGATIVO', 17), existencia('C-APOYO-1', libertadId)], [0, 0, 0],
      'lo que no está en Eleventa, lo negativo y lo heredado de la copia quedan en 0');
    assert.equal(db.prepare("SELECT i.minimo FROM inventario i JOIN productos p ON p.id = i.producto_id WHERE p.codigo_barras = 'C-101' AND i.sucursal_id = 1").get().minimo, 2, 'el mínimo que ya tenía se respeta');
    const mov = db.prepare("SELECT nota, cantidad, existencia_resultante FROM movimientos_inventario m JOIN productos p ON p.id = m.producto_id WHERE p.codigo_barras = 'C-101' AND m.sucursal_id = 17").get();
    assert.deepEqual(mov, { nota: 'Existencia inicial desde Eleventa (jazmin.fdb)', cantidad: 6, existencia_resultante: 6 });

    const ventas = db.prepare("SELECT d.semana, d.piezas FROM demanda_historica d JOIN productos p ON p.id = d.producto_id WHERE p.codigo_barras = 'C-101' AND d.sucursal_id = 1 ORDER BY d.semana DESC LIMIT 2").all();
    assert.deepEqual(ventas.map((v) => [v.semana, v.piezas]), [['2026-11-09', 6], ['2026-11-02', 4]]);
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM bitacora WHERE tipo = 'existencia_carga'").get().n === 3, 'queda en el registro de cambios');
  });

  await t.test('se puede volver a correr (el día del cambio, con archivos frescos)', async () => {
    // Ya instalaron la computadora de Jazmín: se registró e hizo una venta de práctica
    db.prepare("INSERT INTO cajas (id, clave, sucursal_id) VALUES (5, 'caja-jazmin', 17)").run();
    db.prepare("INSERT INTO ventas (id, clave, caja_id, sucursal_id, venta_local_id, folio, forma_pago, total, fecha) VALUES (2, 'v2', 5, 17, 1, 1, 'efectivo', 30, '2026-11-25T10:00:00Z')").run();
    const otraVez = planear({ farmacias, central: await leerCentral(supabase) });
    assert.deepEqual([resumir(otraVez).limpieza.cajas_registradas_se_quedan, 'cajas' in resumir(otraVez).limpieza], [1, false]);
    assert.equal(otraVez.nuevos.size, 0, 'ya no hay productos nuevos');
    assert.equal(otraVez.precios.length, 0, 'los precios ya están igual');
    assert.ok(otraVez.farmacias.every((f) => f.sucursal_id), 'Libertad ya existe');
    await aplicarPlan(supabase, otraVez);
    const libertadId = db.prepare("SELECT id FROM sucursales WHERE nombre = 'Sucursal Libertad y 47'").get().id;
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sucursales').get().n, 3);
    assert.deepEqual([db.prepare('SELECT COUNT(*) AS n FROM ventas').get().n, db.prepare('SELECT COUNT(*) AS n FROM cajas').get().n], [0, 1],
      'la venta de práctica se borra, pero la computadora sigue registrada para subir sus ventas');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM movimientos_inventario WHERE nota LIKE 'Existencia inicial%'").get().n,
      plan.farmacias.reduce((t, f) => t + f.existencias.length, 0), 'los movimientos no se duplican');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM demanda_historica WHERE sucursal_id = ?').get(libertadId).n, 0, 'Libertad todavía no vende');
  });
});
