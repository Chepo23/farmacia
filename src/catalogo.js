// Catálogo de productos.
// - Modo central (con Supabase): la central es la autoridad y esta computadora guarda una
//   copia con los MISMOS ids (así ventas, apoyos y pedidos apuntan siempre al mismo producto).
// - Modo local (sin Supabase): SQLite es la autoridad.
// Si la central no responde (o contesta con cualquier error), las lecturas usan la copia local: la caja
// siempre puede escanear.
const db = require('./db');
const { ErrorApp, modoCentral, centralDisponible, consultar, leer, sb } = require('./central');
const { altaUnica } = require('./altas');
const { codigosIguales, conCodigo, filtroBusqueda, ordenarEncontrados } = require('../supabase/functions/movil/busqueda.mjs');

const COLUMNAS_BASE =
  'id,codigo_barras,descripcion,departamento,precio_costo,precio_venta,precio_mayoreo,cantidad_mayoreo,usa_inventario,activo';
// Venta por caja (piezas por caja y su precio) y cócteles. Si la central todavía no tiene estas columnas
// (no se ha actualizado), el catálogo sigue funcionando sin ellas.
const CAMPOS_CAJA = ['piezas_caja', 'precio_caja', 'es_coctel'];
let centralConCaja = true;
const columnasCentral = () => (centralConCaja ? `${COLUMNAS_BASE},${CAMPOS_CAJA.join(',')}` : COLUMNAS_BASE);
const faltaColumnaCaja = (error) => /piezas_caja|precio_caja|es_coctel|PGRST204|42703/i.test(`${error?.codigo || ''} ${error?.message || ''}`);
const CAMPOS_LOCAL = `p.id, p.codigo_barras, p.descripcion, p.departamento, p.precio_costo, p.precio_venta,
  p.precio_mayoreo, p.cantidad_mayoreo, p.usa_inventario, p.activo, p.piezas_caja, p.precio_caja, p.es_coctel`;
const ID_ARTICULO_COMUN = 0;
const TAMANO_LOTE = 150; // ids por consulta .in() para no pasar el límite de la URL

function numeroONulo(valor) {
  if (valor === null || valor === undefined || valor === '') return null;
  const numero = Number(valor);
  return Number.isFinite(numero) ? numero : null;
}

function normalizar(p) {
  if (!p) return null;
  return {
    id: Number(p.id),
    codigo_barras: p.codigo_barras ? String(p.codigo_barras) : null,
    descripcion: p.descripcion || '',
    departamento: p.departamento || '',
    precio_costo: Number(p.precio_costo) || 0,
    precio_venta: Number(p.precio_venta) || 0,
    precio_mayoreo: numeroONulo(p.precio_mayoreo),
    cantidad_mayoreo: numeroONulo(p.cantidad_mayoreo),
    usa_inventario: p.usa_inventario === false || p.usa_inventario === 0 ? 0 : 1,
    activo: p.activo === false || p.activo === 0 ? 0 : 1,
    // Se vende suelto y por caja: cuántas piezas trae la caja y su precio (el inventario va en piezas)
    piezas_caja: numeroONulo(p.piezas_caja) >= 2 ? Number(p.piezas_caja) : null,
    precio_caja: numeroONulo(p.piezas_caja) >= 2 ? numeroONulo(p.precio_caja) : null,
    // Cóctel de inyecciones: no tiene inventario; su precio se cobra por las ampolletas que se usaron
    es_coctel: p.es_coctel === true || p.es_coctel === 1 ? 1 : 0,
  };
}

// Consulta a la central con las columnas de caja y cóctel; sin ellas si la central no las tiene aún.
// pedir: leer cuando son pocos productos y alguien los está esperando.
async function consultarProductos(construir, pedir = consultar) {
  const columnas = columnasCentral();
  try {
    return await pedir(construir(columnas));
  } catch (error) {
    if (columnas === COLUMNAS_BASE || !faltaColumnaCaja(error)) throw error;
    centralConCaja = false;
    return pedir(construir(columnasCentral()));
  }
}
const segunCuantos = (n) => (n <= TAMANO_LOTE ? leer : consultar);

// Lo que se escribe en la central (sin las columnas nuevas si todavía no las tiene)
function paraEscribir(datos) {
  if (centralConCaja) return datos;
  const sinCaja = { ...datos };
  for (const campo of CAMPOS_CAJA) delete sinCaja[campo];
  return sinCaja;
}

function lotes(lista, tamano = TAMANO_LOTE) {
  const salida = [];
  for (let i = 0; i < lista.length; i += tamano) salida.push(lista.slice(i, i + tamano));
  return salida;
}

// ---------- Copia local ----------
const upsertLocal = db.prepare(
  `INSERT INTO productos (id, codigo_barras, descripcion, departamento, precio_costo, precio_venta,
     precio_mayoreo, cantidad_mayoreo, usa_inventario, es_comun, activo, piezas_caja, precio_caja, es_coctel)
   VALUES (@id, @codigo_barras, @descripcion, @departamento, @precio_costo, @precio_venta,
     @precio_mayoreo, @cantidad_mayoreo, @usa_inventario, 0, @activo, @piezas_caja, @precio_caja, @es_coctel)
   ON CONFLICT(id) DO UPDATE SET codigo_barras = excluded.codigo_barras, descripcion = excluded.descripcion,
     departamento = excluded.departamento, precio_costo = excluded.precio_costo,
     precio_venta = excluded.precio_venta, precio_mayoreo = excluded.precio_mayoreo,
     cantidad_mayoreo = excluded.cantidad_mayoreo, usa_inventario = excluded.usa_inventario,
     es_comun = 0, activo = excluded.activo, piezas_caja = excluded.piezas_caja,
     precio_caja = excluded.precio_caja, es_coctel = excluded.es_coctel`
);
const liberarCodigo = db.prepare('UPDATE productos SET codigo_barras = NULL WHERE codigo_barras = ? AND id <> ?');

// Refleja en SQLite productos que vienen de la central (mismo id)
const guardarLocal = db.transaction((productos) => {
  for (const crudo of productos || []) {
    const p = normalizar(crudo);
    if (!p || !p.id) continue; // el id 0 está reservado para el artículo común local
    if (p.codigo_barras) liberarCodigo.run(p.codigo_barras, p.id);
    upsertLocal.run(p);
  }
});

function buscarLocal(texto, limite, incluirInactivos, departamento = '') {
  const donde = `p.id <> ${ID_ARTICULO_COMUN} ${incluirInactivos ? '' : 'AND p.activo = 1'}
    ${departamento ? 'AND p.departamento = @departamento' : ''}`;
  if (!texto) {
    return db
      .prepare(`SELECT ${CAMPOS_LOCAL} FROM productos p WHERE ${donde} ORDER BY p.descripcion LIMIT @limite`)
      .all({ limite, departamento })
      .map(normalizar);
  }
  // SQLite no sabe comparar sin acentos: se revisan todos aquí (unos milisegundos)
  const todos = db.prepare(`SELECT p.id, p.descripcion, p.codigo_barras FROM productos p WHERE ${donde}`).all({ departamento });
  const ids = ordenarEncontrados(todos, texto).slice(0, limite).map((p) => Number(p.id));
  const mapa = porIdsLocal(ids, incluirInactivos);
  return ids.map((id) => mapa.get(id));
}

function porIdsLocal(ids, incluirInactivos) {
  const mapa = new Map();
  for (const lote of lotes(ids, 500)) {
    const filas = db
      .prepare(
        `SELECT ${CAMPOS_LOCAL} FROM productos p
         WHERE p.id IN (${lote.map(() => '?').join(',')}) ${incluirInactivos ? '' : 'AND p.activo = 1'}`
      )
      .all(...lote);
    for (const fila of filas) mapa.set(Number(fila.id), normalizar(fila));
  }
  return mapa;
}

// Una lectura que falló en la central se contesta con la copia local; si no fue por la conexión queda en
// el registro del servidor. Los errores propios (no de la central) sí se lanzan.
function leerDeLaCopia(error) {
  if (error.sinConexion) return;
  if (!error.central) throw error;
  console.error('La central no pudo contestar; se usa el catálogo de esta computadora:', error.message);
}

// ---------- Lectura ----------
// departamento: solo los de ese departamento (para revisar o limpiar el catálogo por partes)
async function buscar({ q = '', limite = 50, incluirInactivos = false, departamento = '' } = {}) {
  const texto = String(q || '').trim();
  const depto = String(departamento || '').trim();
  if (modoCentral() && centralDisponible()) {
    try {
      const pedir = (filtrar) => consultarProductos((columnas) => {
        let consulta = sb().from('productos').select(columnas);
        if (!incluirInactivos) consulta = consulta.eq('activo', true);
        if (depto) consulta = consulta.eq('departamento', depto);
        return filtrar(consulta);
      }, segunCuantos(limite));
      if (!texto) {
        const { data } = await pedir((c) => c.order('descripcion').limit(limite));
        guardarLocal(data);
        return { productos: (data || []).map(normalizar), fuente: 'central' };
      }
      // La base central no sabe buscar sin acentos: la copia de esta computadora dice cuáles son y de la
      // central se traen sus datos de hoy. Al mismo tiempo se le preguntan los que la copia todavía no tiene
      // (dados de alta hace unos minutos en otra farmacia).
      const conocidos = buscarLocal(texto, limite, incluirInactivos, depto).map((p) => p.id);
      const respuestas = await Promise.all([
        pedir((c) => c.or(filtroBusqueda(texto)).order('descripcion').limit(limite)),
        ...lotes(conocidos).map((lote) => pedir((c) => c.in('id', lote))),
      ]);
      const encontrados = new Map();
      for (const { data } of respuestas) {
        guardarLocal(data);
        for (const fila of data || []) encontrados.set(Number(fila.id), normalizar(fila));
      }
      return { productos: ordenarEncontrados([...encontrados.values()], texto).slice(0, limite), fuente: 'central' };
    } catch (error) {
      leerDeLaCopia(error);
    }
  }
  return { productos: buscarLocal(texto, limite, incluirInactivos, depto), fuente: 'local' };
}

// Primero el código tal como se leyó; si no hay, el mismo con (o sin) el 0 que algunos lectores ponen al inicio
async function porCodigo(codigo) {
  const texto = String(codigo || '').trim();
  if (!texto) return null;
  const elegir = (filas) => normalizar(filas.find((f) => String(f.codigo_barras) === texto) || filas[0]);
  if (modoCentral() && centralDisponible()) {
    try {
      const { data } = await consultarProductos(
        (columnas) => conCodigo(sb().from('productos').select(columnas), texto).eq('activo', true).limit(2),
        leer
      );
      guardarLocal(data);
      return elegir(data || []);
    } catch (error) {
      leerDeLaCopia(error);
    }
  }
  const codigos = codigosIguales(texto);
  return elegir(db
    .prepare(`SELECT ${CAMPOS_LOCAL} FROM productos p
      WHERE p.codigo_barras IN (${codigos.map(() => '?').join(',')}) AND p.activo = 1 AND p.id <> 0`)
    .all(...codigos));
}

// Productos por id (Map id -> producto). En modo central consulta la central y refresca la copia.
async function porIds(ids, { incluirInactivos = false } = {}) {
  const unicos = [...new Set((ids || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (unicos.length === 0) return new Map();
  if (modoCentral() && centralDisponible()) {
    try {
      const mapa = new Map();
      for (const lote of lotes(unicos)) {
        const { data } = await consultarProductos((columnas) => {
          const consulta = sb().from('productos').select(columnas).in('id', lote);
          return incluirInactivos ? consulta : consulta.eq('activo', true);
        }, segunCuantos(unicos.length));
        guardarLocal(data);
        for (const fila of data || []) mapa.set(Number(fila.id), normalizar(fila));
      }
      return mapa;
    } catch (error) {
      leerDeLaCopia(error);
    }
  }
  return porIdsLocal(unicos, incluirInactivos);
}

async function porId(id, opciones = {}) {
  return (await porIds([id], opciones)).get(Number(id)) || null;
}

// Garantiza que existan en SQLite (por las llaves foráneas) los productos indicados.
// Devuelve los ids que siguen sin existir localmente.
async function asegurarLocales(ids) {
  const unicos = [...new Set((ids || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  const faltan = unicos.filter((id) => !db.prepare('SELECT 1 FROM productos WHERE id = ?').get(id));
  if (faltan.length && modoCentral()) {
    try {
      await porIds(faltan, { incluirInactivos: true });
    } catch (error) {
      if (!error.sinConexion) throw error;
    }
  }
  return unicos.filter((id) => !db.prepare('SELECT 1 FROM productos WHERE id = ?').get(id));
}

// ---------- Escritura ----------
function validar(body) {
  const descripcion = String(body.descripcion || '').trim();
  if (!descripcion) return { error: 'La descripción es obligatoria' };
  if (descripcion.length > 200) return { error: 'La descripción es demasiado larga (máximo 200 caracteres)' };
  const precioVenta = Number(body.precio_venta);
  if (body.precio_venta === '' || body.precio_venta === null || body.precio_venta === undefined
    || !Number.isFinite(precioVenta) || precioVenta < 0) {
    return { error: 'Precio de venta no válido' };
  }
  const precioCosto = body.precio_costo === '' || body.precio_costo == null ? 0 : Number(body.precio_costo);
  if (!Number.isFinite(precioCosto) || precioCosto < 0) return { error: 'Precio de costo no válido' };
  const precioMayoreo = numeroONulo(body.precio_mayoreo);
  if (precioMayoreo !== null && precioMayoreo < 0) return { error: 'Precio de mayoreo no válido' };
  const cantidadMayoreo = numeroONulo(body.cantidad_mayoreo);
  if (cantidadMayoreo !== null && cantidadMayoreo <= 0) return { error: 'La cantidad para mayoreo debe ser mayor a cero' };
  const esCoctel = body.es_coctel === true || body.es_coctel === 1 || body.es_coctel === '1';
  const piezasCaja = esCoctel ? null : numeroONulo(body.piezas_caja);
  if (piezasCaja !== null && !(Number.isInteger(piezasCaja) && piezasCaja >= 2 && piezasCaja <= 1000)) {
    return { error: 'Las piezas por caja deben ser un número entero de 2 a 1000' };
  }
  const precioCaja = piezasCaja === null ? null : numeroONulo(body.precio_caja);
  if (piezasCaja !== null && !(precioCaja > 0)) return { error: 'Escribe el precio de la caja completa' };
  if (esCoctel && !(precioVenta > 0)) return { error: 'Escribe el precio del cóctel' };
  return {
    codigo_barras: String(body.codigo_barras || '').trim() || null,
    descripcion,
    departamento: String(body.departamento || '').trim(),
    precio_costo: Math.round(precioCosto * 100) / 100,
    precio_venta: Math.round(precioVenta * 100) / 100,
    precio_mayoreo: precioMayoreo === null ? null : Math.round(precioMayoreo * 100) / 100,
    cantidad_mayoreo: cantidadMayoreo,
    // Un cóctel no tiene inventario: se descuentan las ampolletas que se usaron
    usa_inventario: esCoctel || body.usa_inventario === false || body.usa_inventario === 0 || body.usa_inventario === '0' ? 0 : 1,
    piezas_caja: piezasCaja,
    precio_caja: precioCaja === null ? null : Math.round(precioCaja * 100) / 100,
    es_coctel: esCoctel ? 1 : 0,
  };
}

function errorCodigoDuplicado() {
  return new ErrorApp('Ya existe un producto con ese código de barras', { status: 400, codigo: 'CODIGO_DUPLICADO' });
}

function esDuplicado(error) {
  return /UNIQUE|duplicate key|unique constraint|23505/i.test(`${error.codigo || ''} ${error.message || ''}`);
}

function paraCentral(datos) {
  return paraEscribir({ ...datos, usa_inventario: Boolean(datos.usa_inventario), es_coctel: Boolean(datos.es_coctel) });
}

// Escribe en la central; si le faltan las columnas de caja y cóctel, lo intenta otra vez sin ellas
async function escribirProducto(construir, datos) {
  try {
    return await consultar(construir(paraCentral(datos), columnasCentral()));
  } catch (error) {
    if (!centralConCaja || !faltaColumnaCaja(error)) throw error;
    centralConCaja = false;
    return consultar(construir(paraCentral(datos), columnasCentral()));
  }
}

async function crear(datos) {
  if (modoCentral()) {
    let fila;
    let repetida;
    try {
      ({ fila, repetida } = await altaUnica({
        tabla: 'productos',
        clave: (datos.codigo_barras || datos.descripcion).toLowerCase(),
        sirve: (p) => p.activo !== false,
        async revisar() {
          const { data: existente } = await consultar(datos.codigo_barras
            ? conCodigo(sb().from('productos').select('id'), datos.codigo_barras).limit(1)
            : sb().from('productos').select('id').limit(0));
          if (existente && existente.length) throw errorCodigoDuplicado();
        },
        async insertar(marca) {
          const { data } = await escribirProducto(
            (nueva, columnas) => sb().from('productos').insert({ ...nueva, activo: true, created_at: marca }).select(columnas).single(),
            datos
          );
          return data;
        },
      }));
    } catch (error) {
      if (esDuplicado(error)) throw errorCodigoDuplicado();
      throw error;
    }
    if (repetida) return actualizar(fila.id, datos); // por si se corrigió algo antes de guardarlo otra vez
    guardarLocal([fila]);
    return normalizar(fila);
  }
  if (codigosIguales(datos.codigo_barras).slice(1).some((c) => db.prepare('SELECT 1 FROM productos WHERE codigo_barras = ?').get(c))) {
    throw errorCodigoDuplicado();
  }
  try {
    const info = db
      .prepare(
        `INSERT INTO productos (codigo_barras, descripcion, departamento, precio_costo, precio_venta,
           precio_mayoreo, cantidad_mayoreo, usa_inventario, piezas_caja, precio_caja, es_coctel)
         VALUES (@codigo_barras, @descripcion, @departamento, @precio_costo, @precio_venta,
           @precio_mayoreo, @cantidad_mayoreo, @usa_inventario, @piezas_caja, @precio_caja, @es_coctel)`
      )
      .run(datos);
    return porIdsLocal([Number(info.lastInsertRowid)], true).get(Number(info.lastInsertRowid));
  } catch (error) {
    if (esDuplicado(error)) throw errorCodigoDuplicado();
    throw error;
  }
}

async function actualizar(id, datos) {
  const productoId = Number(id);
  if (!productoId) throw new ErrorApp('Producto no encontrado', { status: 404 });
  if (modoCentral()) {
    try {
      const { data } = await escribirProducto(
        (fila, columnas) => sb().from('productos')
          .update({ ...fila, updated_at: new Date().toISOString() })
          .eq('id', productoId).eq('activo', true)
          .select(columnas),
        datos
      );
      if (!data || data.length === 0) throw new ErrorApp('Producto no encontrado', { status: 404 });
      guardarLocal(data);
      return normalizar(data[0]);
    } catch (error) {
      if (esDuplicado(error)) throw errorCodigoDuplicado();
      throw error;
    }
  }
  try {
    const info = db
      .prepare(
        `UPDATE productos SET codigo_barras = @codigo_barras, descripcion = @descripcion,
           departamento = @departamento, precio_costo = @precio_costo, precio_venta = @precio_venta,
           precio_mayoreo = @precio_mayoreo, cantidad_mayoreo = @cantidad_mayoreo,
           usa_inventario = @usa_inventario, piezas_caja = @piezas_caja, precio_caja = @precio_caja,
           es_coctel = @es_coctel
         WHERE id = @id AND activo = 1 AND id <> 0`
      )
      .run({ ...datos, id: productoId });
    if (info.changes === 0) throw new ErrorApp('Producto no encontrado', { status: 404 });
    return porIdsLocal([productoId], true).get(productoId);
  } catch (error) {
    if (esDuplicado(error)) throw errorCodigoDuplicado();
    throw error;
  }
}

async function darDeBaja(id) {
  const productoId = Number(id);
  if (!productoId) throw new ErrorApp('Producto no encontrado', { status: 404 });
  if (modoCentral()) {
    const { data } = await consultar(
      sb().from('productos')
        .update({ activo: false, codigo_barras: null, updated_at: new Date().toISOString() })
        .eq('id', productoId)
        .select('id')
    );
    if (!data || data.length === 0) throw new ErrorApp('Producto no encontrado', { status: 404 });
  }
  const info = db.prepare('UPDATE productos SET activo = 0, codigo_barras = NULL WHERE id = ? AND id <> 0').run(productoId);
  if (!modoCentral() && info.changes === 0) throw new ErrorApp('Producto no encontrado', { status: 404 });
}

// Descarga todo el catálogo de la central a la copia local (al arrancar y cada cierto tiempo)
async function sincronizarCatalogoCompleto() {
  if (!modoCentral()) return { productos: 0 };
  const PAGINA = 1000;
  const ids = [];
  for (let desde = 0; ; desde += PAGINA) {
    const { data } = await consultarProductos(
      (columnas) => sb().from('productos').select(columnas).order('id').range(desde, desde + PAGINA - 1)
    );
    guardarLocal(data);
    for (const fila of data || []) ids.push(Number(fila.id));
    if (!data || data.length < PAGINA) break;
  }
  // Productos locales que ya no existen en la central (restos de versiones anteriores): fuera de venta
  db.transaction(() => {
    db.exec('CREATE TEMP TABLE IF NOT EXISTS ids_central (id INTEGER PRIMARY KEY)');
    db.exec('DELETE FROM ids_central');
    const insertar = db.prepare('INSERT OR IGNORE INTO ids_central (id) VALUES (?)');
    for (const id of ids) insertar.run(id);
    db.prepare(
      'UPDATE productos SET activo = 0 WHERE id <> 0 AND activo = 1 AND id NOT IN (SELECT id FROM ids_central)'
    ).run();
  })();
  return { productos: ids.length };
}

// Los cócteles que dio de alta la central (nombre y precio), para cobrarlos en la caja
async function cocteles() {
  if (modoCentral() && centralDisponible() && centralConCaja) {
    try {
      const { data } = await leer(
        sb().from('productos').select(columnasCentral()).eq('es_coctel', true).eq('activo', true).order('descripcion')
      );
      guardarLocal(data);
      return (data || []).map(normalizar);
    } catch (error) {
      if (faltaColumnaCaja(error)) centralConCaja = false;
      else leerDeLaCopia(error);
    }
  }
  return db
    .prepare(`SELECT ${CAMPOS_LOCAL} FROM productos p WHERE p.es_coctel = 1 AND p.activo = 1 AND p.id <> 0 ORDER BY p.descripcion`)
    .all()
    .map(normalizar);
}

// Cuántos productos hay con esos filtros, de la copia de esta computadora (para decir "300 de 1,073")
function contar({ q = '', departamento = '' } = {}) {
  const texto = String(q || '').trim();
  const depto = String(departamento || '').trim();
  if (!texto) {
    return db.prepare(`SELECT COUNT(*) AS n FROM productos WHERE id <> ${ID_ARTICULO_COMUN} AND activo = 1 ${depto ? 'AND departamento = ?' : ''}`)
      .get(...(depto ? [depto] : [])).n;
  }
  return buscarLocal(texto, 100000, false, depto).length;
}

module.exports = {
  ID_ARTICULO_COMUN,
  contar,
  cocteles,
  normalizar,
  guardarLocal,
  buscar,
  porCodigo,
  porIds,
  porId,
  asegurarLocales,
  validar,
  crear,
  actualizar,
  darDeBaja,
  sincronizarCatalogoCompleto,
};
