// Inventario unificado: UNA sola fuente de verdad para las existencias de todas las pantallas
// (Productos, Venta, búsqueda F3, Bajo mínimo, Apoyos, Pedidos, Reportes y Kardex).
//
// - Modo local (sin Supabase): SQLite es la verdad; cada movimiento valida y aplica dentro
//   de una transacción.
// - Modo central (con Supabase): la central es la verdad. Cada movimiento se aplica en la
//   central de forma atómica (compara y escribe: si otra caja cambió la existencia entre la
//   lectura y la escritura, se vuelve a intentar, así nunca se pierde una venta) y la copia
//   local se actualiza con el valor que quedó.
//   Si no hay internet las VENTAS no se detienen: el descuento queda en la cola
//   inventario_pendiente y se sube solo cuando vuelve la conexión.
//   Copia local = existencia en la central + movimientos de esta computadora pendientes de subir.
//   Nada se descuenta dos veces: si se pierde la respuesta de la central, antes de repetir un cambio se ve si
//   ya había entrado; y si mientras tanto alguien contó el producto, lo vendido ya no se descuenta otra vez.
const db = require('./db');
const catalogo = require('./catalogo');
const {
  ErrorApp, modoCentral, centralDisponible, consultar, leer, sb, sinConexion, estadoCentral,
  horaCentral, horaCentralConocida, marcaUnica, mismaFecha, ESPERA_TRAS_CAIDA_MS,
} = require('./central');

const TIPOS = ['entrada', 'salida', 'venta', 'ajuste'];
const EPS = 1e-6;
const MAX_INTENTOS_SINCRONIZACION = 10;
const TAMANO_LOTE = 150;

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const esperar = (ms) => new Promise((resolver) => setTimeout(resolver, ms));

function lotes(lista, tamano = TAMANO_LOTE) {
  const salida = [];
  for (let i = 0; i < lista.length; i += tamano) salida.push(lista.slice(i, i + tamano));
  return salida;
}

function idsValidos(ids) {
  return [...new Set((ids || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
}

// Fecha de la central (ISO en UTC) a la hora local 'AAAA-MM-DD HH:MM:SS', igual que SQLite
function fechaLocal(valor) {
  if (!valor) return '';
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(valor)) return valor;
  const fecha = new Date(valor);
  if (Number.isNaN(fecha.getTime())) return String(valor);
  return fecha.toLocaleString('sv-SE').replace('T', ' ');
}

// ---------- Consultas locales preparadas ----------
const stmt = {
  pendiente: db.prepare(
    "SELECT COALESCE(SUM(delta), 0) AS d FROM inventario_pendiente WHERE estado = 'delta' AND producto_id = ? AND sucursal_id = ?"
  ),
  filaLocal: db.prepare('SELECT existencia, minimo FROM inventario WHERE producto_id = ? AND sucursal_id = ?'),
  upsertLocal: db.prepare(
    `INSERT INTO inventario (producto_id, sucursal_id, existencia, minimo) VALUES (?, ?, ?, ?)
     ON CONFLICT(producto_id, sucursal_id) DO UPDATE SET existencia = excluded.existencia, minimo = excluded.minimo`
  ),
  movimientoLocal: db.prepare(
    `INSERT INTO movimientos_inventario (producto_id, sucursal_id, tipo, cantidad, usuario_id, nota, existencia_resultante)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ),
  encolar: db.prepare(
    `INSERT INTO inventario_pendiente (producto_id, sucursal_id, tipo, cantidad, delta, usuario_id, nota, estado, existencia_resultante, momento, intento)
     VALUES (@producto_id, @sucursal_id, @tipo, @cantidad, @delta, @usuario_id, @nota, @estado, @existencia_resultante, @momento, @intento)`
  ),
  porSubir: db.prepare("SELECT id FROM inventario_pendiente WHERE estado IN ('delta', 'movimiento')"),
  siguientesPorSubir: db.prepare("SELECT id FROM inventario_pendiente WHERE estado IN ('delta', 'movimiento') AND id > ? ORDER BY id LIMIT ?"),
  porDescontar: db.prepare("SELECT id FROM inventario_pendiente WHERE estado = 'delta' AND producto_id = ? AND sucursal_id = ? ORDER BY id"),
  enDuda: db.prepare('SELECT * FROM inventario_pendiente WHERE intento IS NOT NULL AND producto_id = ? AND sucursal_id = ? ORDER BY id'),
  todoEnDuda: db.prepare('SELECT producto_id, sucursal_id FROM inventario_pendiente WHERE intento IS NOT NULL'),
  renglonPendiente: db.prepare('SELECT * FROM inventario_pendiente WHERE id = ?'),
  borrarPendiente: db.prepare('DELETE FROM inventario_pendiente WHERE id = ?'),
  anotarIntento: db.prepare('UPDATE inventario_pendiente SET intento = ? WHERE id = ?'),
  productoLocal: db.prepare('SELECT id, descripcion FROM productos WHERE id = ?'),
  sucursalLocal: db.prepare('SELECT id FROM sucursales WHERE id = ?'),
  usuarioLocal: db.prepare('SELECT id FROM usuarios WHERE id = ?'),
  enCursoIntento: db.prepare(
    `INSERT INTO inventario_en_curso (operacion, producto_id, sucursal_id, usuario_id, intento) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (operacion, producto_id, sucursal_id) DO UPDATE SET intento = excluded.intento, resultado = NULL, reverso = NULL`
  ),
  enCursoEntro: db.prepare('UPDATE inventario_en_curso SET intento = NULL, resultado = ? WHERE operacion = ? AND producto_id = ? AND sucursal_id = ?'),
  enCursoReverso: db.prepare('UPDATE inventario_en_curso SET reverso = ? WHERE operacion = ? AND producto_id = ? AND sucursal_id = ?'),
  enCursoQuitar: db.prepare('DELETE FROM inventario_en_curso WHERE operacion = ? AND producto_id = ? AND sucursal_id = ?'),
  enCursoTerminar: db.prepare('DELETE FROM inventario_en_curso WHERE operacion = ?'),
  enCursoDe: db.prepare('SELECT * FROM inventario_en_curso WHERE operacion = ? ORDER BY rowid'),
  enCursoTodas: db.prepare('SELECT DISTINCT operacion FROM inventario_en_curso'),
};

function pendienteDe(productoId, sucursalId) {
  return r2(stmt.pendiente.get(productoId, sucursalId).d);
}

function descripcionDe(productoId) {
  return stmt.productoLocal.get(productoId)?.descripcion || `producto ${productoId}`;
}

// Copia local de un producto: lo que hay en la central más lo de esta computadora que falta subir
function actualizarCopia(productoId, sucursalId, existenciaCentral, minimo) {
  if (!stmt.productoLocal.get(productoId) || !stmt.sucursalLocal.get(sucursalId)) return; // llaves foráneas
  stmt.upsertLocal.run(productoId, sucursalId, r2(existenciaCentral + pendienteDe(productoId, sucursalId)), r2(minimo));
}

// Filas que la sincronización está subiendo en este momento: no se refrescan en la copia
// local para no contar dos veces el mismo movimiento mientras dura la operación.
const filasSincronizando = new Set();

// Productos con un cambio que se mandó y no se supo si entró: mientras se aclara, lo que dice la central puede ya
// traerlo o no, así que vale lo que lleva esta computadora
const clavesEnDuda = () => new Set(stmt.todoEnDuda.all().map((f) => `${f.producto_id}:${f.sucursal_id}`));

// Guarda en la copia local existencias leídas de la central (respetando lo pendiente de subir)
const escribirCache = db.transaction((filas) => {
  const enDuda = clavesEnDuda();
  for (const fila of filas) {
    const productoId = Number(fila.producto_id);
    const sucursalId = Number(fila.sucursal_id);
    const clave = `${productoId}:${sucursalId}`;
    if (filasSincronizando.has(clave) || enDuda.has(clave)) continue;
    if (!stmt.productoLocal.get(productoId) || !stmt.sucursalLocal.get(sucursalId)) continue; // llaves foráneas
    stmt.upsertLocal.run(productoId, sucursalId, r2(Number(fila.existencia) + pendienteDe(productoId, sucursalId)), r2(fila.minimo));
  }
});

// Sucursales nuevas dadas de alta desde otra computadora: se copian para poder guardar su inventario
async function asegurarSucursales(ids) {
  const faltan = idsValidos(ids).filter((id) => !stmt.sucursalLocal.get(id));
  if (!faltan.length || !modoCentral()) return;
  try {
    const { data } = await consultar(sb().from('sucursales').select('*').in('id', faltan));
    const guardar = db.prepare(
      `INSERT INTO sucursales (id, nombre, direccion, telefono, rfc, es_central, activa) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET nombre = excluded.nombre, direccion = excluded.direccion,
         telefono = excluded.telefono, rfc = excluded.rfc, es_central = excluded.es_central, activa = excluded.activa`
    );
    db.transaction(() => {
      for (const s of data || []) {
        guardar.run(Number(s.id), s.nombre, s.direccion || '', s.telefono || '', s.rfc || '', s.es_central ? 1 : 0, s.activa === false ? 0 : 1);
      }
    })();
  } catch (error) {
    if (!error.sinConexion) console.error('No se pudieron copiar sucursales de la central:', error.message);
  }
}

// Copia todas las sucursales de la central (nombre, dirección y bajas incluidas)
async function sincronizarSucursales() {
  if (!modoCentral()) return { sucursales: 0 };
  const { data } = await consultar(sb().from('sucursales').select('*').order('id'));
  const guardar = db.prepare(
    `INSERT INTO sucursales (id, nombre, direccion, telefono, rfc, es_central, activa) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET nombre = excluded.nombre, direccion = excluded.direccion,
       telefono = excluded.telefono, rfc = excluded.rfc, es_central = excluded.es_central, activa = excluded.activa`
  );
  const ids = (data || []).map((s) => Number(s.id));
  db.transaction(() => {
    for (const s of data || []) {
      guardar.run(Number(s.id), s.nombre, s.direccion || '', s.telefono || '', s.rfc || '', s.es_central ? 1 : 0, s.activa === false ? 0 : 1);
    }
    // Sucursales que solo existen en esta computadora (las que crea la instalación nueva): fuera de las listas
    if (ids.length) {
      db.prepare(`UPDATE sucursales SET activa = 0 WHERE id NOT IN (${ids.map(() => '?').join(',')})`).run(...ids);
    }
  })();
  return { sucursales: ids.length };
}

function sucursalesActivas() {
  return db
    .prepare('SELECT id, nombre, es_central FROM sucursales WHERE activa = 1 ORDER BY es_central DESC, id')
    .all();
}

// ---------- Lectura ----------
function ponerEnMapa(mapa, productoId, sucursalId, valor) {
  if (!mapa.has(productoId)) mapa.set(productoId, new Map());
  mapa.get(productoId).set(sucursalId, valor);
}

function leerLocal(ids, sucursalId) {
  const mapa = new Map();
  for (const lote of lotes(ids, 500)) {
    const filas = db
      .prepare(
        `SELECT producto_id, sucursal_id, existencia, minimo FROM inventario
         WHERE producto_id IN (${lote.map(() => '?').join(',')}) ${sucursalId ? 'AND sucursal_id = ?' : ''}`
      )
      .all(...lote, ...(sucursalId ? [sucursalId] : []));
    for (const f of filas) {
      ponerEnMapa(mapa, Number(f.producto_id), Number(f.sucursal_id), { existencia: r2(f.existencia), minimo: r2(f.minimo) });
    }
  }
  return mapa;
}

// Existencias de los productos indicados: Map productoId -> Map sucursalId -> { existencia, minimo }
async function leerExistencias(productoIds, { sucursalId = null } = {}) {
  const ids = idsValidos(productoIds);
  const sucursal = sucursalId ? Number(sucursalId) : null;
  if (ids.length === 0) return { mapa: new Map(), fuente: modoCentral() ? 'central' : 'local' };

  if (modoCentral() && centralDisponible()) {
    try {
      const filas = [];
      // La central responde a lo mucho 1000 filas por consulta: el lote depende de cuántas sucursales hay
      const porConsulta = sucursal ? TAMANO_LOTE : Math.max(10, Math.floor(900 / Math.max(1, sucursalesActivas().length + 2)));
      for (const lote of lotes(ids, Math.min(TAMANO_LOTE, porConsulta))) {
        let consulta = sb().from('inventario').select('producto_id,sucursal_id,existencia,minimo').in('producto_id', lote);
        if (sucursal) consulta = consulta.eq('sucursal_id', sucursal);
        const { data } = await (ids.length <= TAMANO_LOTE ? leer(consulta) : consultar(consulta));
        filas.push(...(data || []));
      }
      await asegurarSucursales(filas.map((f) => f.sucursal_id));
      try {
        escribirCache(filas);
      } catch (error) {
        console.error('No se pudo actualizar la copia local del inventario:', error.message);
      }
      const mapa = new Map();
      const enDuda = clavesEnDuda();
      for (const f of filas) {
        const p = Number(f.producto_id);
        const s = Number(f.sucursal_id);
        const propia = enDuda.has(`${p}:${s}`) && stmt.filaLocal.get(p, s);
        ponerEnMapa(mapa, p, s, {
          existencia: r2(propia ? propia.existencia : Number(f.existencia) + pendienteDe(p, s)), minimo: r2(f.minimo),
        });
      }
      // Ventas sin conexión de productos que todavía no tienen fila en la central
      for (const lote of lotes(ids, 500)) {
        const pendientes = db
          .prepare(
            `SELECT producto_id, sucursal_id, SUM(delta) AS d FROM inventario_pendiente
             WHERE estado = 'delta' AND producto_id IN (${lote.map(() => '?').join(',')})
             GROUP BY producto_id, sucursal_id`
          )
          .all(...lote);
        for (const pnd of pendientes) {
          const p = Number(pnd.producto_id);
          const s = Number(pnd.sucursal_id);
          if (sucursal && s !== sucursal) continue;
          if (!mapa.get(p)?.has(s)) ponerEnMapa(mapa, p, s, { existencia: r2(pnd.d), minimo: 0 });
        }
      }
      lanzarSincronizacion();
      return { mapa, fuente: 'central' };
    } catch (error) {
      // Cualquier error de la central se contesta con la copia local: la caja siempre puede escanear
      if (!error.sinConexion && !error.central) throw error;
      if (!error.sinConexion) console.error('La central no pudo contestar; se usan las existencias de esta computadora:', error.message);
    }
  }
  return { mapa: leerLocal(ids, sucursal), fuente: 'local' };
}

// Existencia de un producto en una sucursal
async function existenciaDe(productoId, sucursalId) {
  const { mapa, fuente } = await leerExistencias([productoId], { sucursalId });
  const valor = mapa.get(Number(productoId))?.get(Number(sucursalId)) || { existencia: 0, minimo: 0 };
  return { ...valor, fuente };
}

// Lo que dice la central, ya con lo que esta computadora tenía por subir. Contra esto se compara un conteo.
async function existenciaEnCentral(productoId, sucursalId) {
  if (!modoCentral()) return (await existenciaDe(productoId, sucursalId)).existencia;
  await subirLoDe([{ producto_id: productoId, sucursal_id: sucursalId }]);
  const { data } = await consultar(
    sb().from('inventario').select('producto_id,sucursal_id,existencia,minimo').eq('producto_id', productoId).eq('sucursal_id', sucursalId).limit(1)
  );
  escribirCache(data || []);
  return data && data[0] ? r2(data[0].existencia) : 0;
}

// Agrega a cada producto sus existencias en todas las sucursales activas.
// Cada producto queda con: existencias [{ sucursal_id, sucursal, es_central, existencia, minimo }],
// existencia_local / minimo_local (de la sucursal indicada) y total_disponible.
async function conExistencias(productos, { sucursalId = null } = {}) {
  const lista = (productos || []).filter(Boolean);
  const { mapa, fuente } = await leerExistencias(lista.filter((p) => p.usa_inventario).map((p) => p.id));
  const sucursales = sucursalesActivas();
  const propia = Number(sucursalId) || null;
  return {
    fuente,
    productos: lista.map((p) => {
      const porSucursal = mapa.get(Number(p.id)) || new Map();
      const existencias = sucursales.map((s) => {
        const valor = porSucursal.get(Number(s.id));
        return {
          sucursal_id: s.id,
          sucursal: s.nombre,
          es_central: s.es_central ? 1 : 0,
          existencia: valor ? valor.existencia : 0,
          minimo: valor ? valor.minimo : 0,
        };
      });
      const local = existencias.find((e) => e.sucursal_id === propia);
      return {
        ...p,
        existencias,
        existencia_local: local ? local.existencia : 0,
        minimo_local: local ? local.minimo : 0,
        total_disponible: r2(existencias.reduce((t, e) => t + e.existencia, 0)),
      };
    }),
  };
}

// ---------- Movimientos ----------
function normalizarMovimiento(m) {
  const tipo = String(m.tipo || '');
  if (!TIPOS.includes(tipo)) throw new ErrorApp('Tipo de movimiento no válido');
  const cantidad = Number(m.cantidad);
  if (m.cantidad === '' || m.cantidad === null || m.cantidad === undefined || !Number.isFinite(cantidad)
    || (tipo === 'ajuste' ? cantidad < 0 : cantidad <= 0)) {
    throw new ErrorApp(tipo === 'ajuste' ? 'La existencia del ajuste no puede ser negativa' : 'Cantidad no válida');
  }
  const productoId = Number(m.producto_id);
  const sucursalId = Number(m.sucursal_id);
  if (!(productoId > 0)) throw new ErrorApp('Producto no válido');
  if (!(sucursalId > 0)) throw new ErrorApp('Sucursal no válida');
  let minimo = null;
  if (m.minimo !== undefined && m.minimo !== null && m.minimo !== '') {
    minimo = Number(m.minimo);
    if (!Number.isFinite(minimo) || minimo < 0) throw new ErrorApp('Mínimo no válido');
    minimo = r2(minimo);
  }
  const cant = r2(cantidad);
  return {
    producto_id: productoId,
    sucursal_id: sucursalId,
    tipo,
    cantidad: cant,
    delta: tipo === 'entrada' ? cant : tipo === 'ajuste' ? null : -cant,
    fijar: tipo === 'ajuste' ? cant : null,
    minimo,
    nota: String(m.nota || '').trim().slice(0, 300),
    // Salidas y ventas no pueden dejar la existencia en negativo
    validar: m.validar ?? (tipo === 'salida' || tipo === 'venta'),
  };
}

function agrupar(movimientos) {
  const grupos = new Map();
  for (const m of movimientos) {
    const clave = `${m.producto_id}:${m.sucursal_id}`;
    if (!grupos.has(clave)) {
      grupos.set(clave, { clave, producto_id: m.producto_id, sucursal_id: m.sucursal_id, movs: [], minimo: null });
    }
    const grupo = grupos.get(clave);
    grupo.movs.push(m);
    if (m.minimo !== null) grupo.minimo = m.minimo;
  }
  return [...grupos.values()];
}

function errorSinExistencia(grupo, disponible) {
  const pedido = r2(-grupo.movs.reduce((t, m) => t + (m.delta || 0), 0));
  return new ErrorApp(
    `No hay suficiente existencia de "${descripcionDe(grupo.producto_id)}" (hay ${r2(disponible)} y se piden ${pedido})`,
    { status: 400, codigo: 'SIN_EXISTENCIA', datos: { producto_id: grupo.producto_id, sucursal_id: grupo.sucursal_id, disponible: r2(disponible) } }
  );
}

// Existencia tras cada movimiento del grupo; lanza si alguno que valida deja negativo
function calcular(grupo, anterior, { validar = true } = {}) {
  let valor = r2(anterior);
  const pasos = [];
  for (const m of grupo.movs) {
    valor = r2(m.fijar !== null ? m.fijar : valor + m.delta);
    if (validar && m.validar && valor < -EPS) throw errorSinExistencia(grupo, anterior);
    pasos.push(valor);
  }
  return { final: valor, pasos };
}

// Ejecuta fn sobre la lista con a lo mucho `limite` operaciones a la vez (como Promise.allSettled).
// Si una falla por falta de conexión, las que siguen ya no se intentan (se marcan igual).
async function enParalelo(lista, limite, fn) {
  const resultados = new Array(lista.length);
  let siguiente = 0;
  let sinRed = null;
  async function trabajador() {
    while (siguiente < lista.length) {
      const i = siguiente;
      siguiente += 1;
      if (sinRed) {
        resultados[i] = { status: 'rejected', reason: sinRed };
        continue;
      }
      try {
        resultados[i] = { status: 'fulfilled', value: await fn(lista[i]) };
      } catch (reason) {
        if (reason && reason.sinConexion) sinRed = reason;
        resultados[i] = { status: 'rejected', reason };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limite, lista.length) }, trabajador));
  return resultados;
}

// ---------- Cambios que se mandaron y no se supo si entraron ----------
// Cuando se pierde la respuesta de la central (internet inestable) el cambio pudo haber entrado o no, y
// repetirlo sin más descontaba dos veces. Por eso cada cambio deja en updated_at una marca única y, antes de
// repetirlo, se busca: si está la marca, entró; si sigue la fecha que se había leído, no entró; y si alguien
// más movió el producto después, lo dice el historial.
const YA_CONTADO = 'ya estaba en el conteo'; // en el historial, lo que se anota sin mover la existencia

// intento: { marca, leido, anterior, final }; fila: cómo está el producto ahora en la central.
// true: entró; false: no entró; null: todavía no se sabe (con adivinar, lo más probable)
async function entroElCambio(intento, productoId, sucursalId, fila, adivinar) {
  if (!fila) return false;
  if (mismaFecha(fila.updated_at, intento.marca)) return true;
  if (mismaFecha(fila.updated_at, intento.leido)) return false;
  // Alguien más lo movió después: quitando esos movimientos se ve de qué existencia partieron, con el cambio o
  // sin él. Si no es ninguna de las dos, falta que llegue al historial el movimiento de otra computadora.
  let movimientos = [];
  try {
    ({ data: movimientos } = await consultar(
      sb().from('movimientos_inventario').select('tipo,cantidad,nota').eq('producto_id', productoId).eq('sucursal_id', sucursalId)
        .gte('fecha', intento.marca).order('id').limit(1000)
    ));
  } catch (error) {
    if (error.sinConexion) throw error;
    console.error('No se pudo revisar el historial de la central:', error.message);
    if (!adivinar) return null; // una venta no se detiene por esto
  }
  const partieron = r2((movimientos || []).filter((m) => !(m.nota || '').includes(YA_CONTADO))
    .reduce((t, m) => t - (deltaDe(m.tipo, m.cantidad) || 0), Number(fila.existencia)));
  if (partieron === intento.final) return true;
  if (partieron === intento.anterior) return false;
  return adivinar ? Math.abs(partieron - intento.final) <= Math.abs(partieron - intento.anterior) : null;
}

// Aclara lo que haya en duda de un producto. Se hace antes de volver a escribir en él, porque la escritura
// borra la marca. Si el cambio entró, solo falta anotar el movimiento; si no entró, sigue por descontar.
async function aclararIntentos(productoId, sucursalId, filaLeida, { adivinar = false } = {}) {
  const enDuda = stmt.enDuda.all(productoId, sucursalId);
  if (!enDuda.length) return;
  let fila = filaLeida;
  if (fila === undefined) {
    const { data } = await consultar(
      sb().from('inventario').select('existencia,minimo,updated_at').eq('producto_id', productoId).eq('sucursal_id', sucursalId).limit(1)
    );
    fila = data && data[0];
  }
  const respuestas = new Map(); // los renglones de una misma venta comparten la marca
  for (const { intento } of enDuda) {
    const datos = JSON.parse(intento);
    if (!respuestas.has(datos.marca)) respuestas.set(datos.marca, await entroElCambio(datos, productoId, sucursalId, fila, adivinar));
  }
  db.transaction(() => {
    for (const { id, intento } of enDuda) {
      const datos = JSON.parse(intento);
      const entro = respuestas.get(datos.marca);
      if (entro === null) continue;
      // "AND intento = ?": otra operación pudo haberlo aclarado mientras se consultaba
      const guardar = (cambios, ...valores) => db.prepare(`UPDATE inventario_pendiente SET ${cambios}, intento = NULL WHERE id = ? AND intento = ?`).run(...valores, id, intento);
      if (datos.reverso && !entro) db.prepare('DELETE FROM inventario_pendiente WHERE id = ? AND intento = ?').run(id, intento);
      else if (datos.reverso) guardar('delta = ?', r2(datos.anterior - datos.final));
      else if (entro) guardar("estado = 'movimiento', existencia_resultante = ?, momento = ?", datos.paso, datos.marca);
      else guardar("estado = 'delta'");
    }
    actualizarCopia(productoId, sucursalId, fila ? Number(fila.existencia) : 0, fila ? fila.minimo : 0);
  })();
}

// Aplica un grupo en la central con compara-y-escribe.
// anotar: recibe lo que habría que buscar si la respuesta no llega (justo antes de mandar el cambio), o null si
// la central contestó que no entró.
async function casCentral(grupo, { validar = true, anotar = (intento) => { grupo.intento = intento; } } = {}) {
  for (let vuelta = 0; vuelta < 12; vuelta += 1) {
    const { data: filas } = await consultar(
      sb().from('inventario').select('existencia,minimo,updated_at')
        .eq('producto_id', grupo.producto_id).eq('sucursal_id', grupo.sucursal_id).limit(1)
    );
    const fila = filas && filas[0];
    await aclararIntentos(grupo.producto_id, grupo.sucursal_id, fila || null);
    const anterior = fila ? r2(fila.existencia) : 0;
    const { final, pasos } = calcular(grupo, anterior, { validar });
    const minimo = grupo.minimo !== null ? grupo.minimo : fila ? r2(fila.minimo) : 0;
    const marca = marcaUnica();
    let escribir;
    if (fila) {
      const cambios = { existencia: final, updated_at: marca };
      if (grupo.minimo !== null) cambios.minimo = grupo.minimo;
      escribir = sb().from('inventario').update(cambios)
        .eq('producto_id', grupo.producto_id).eq('sucursal_id', grupo.sucursal_id)
        .eq('existencia', fila.existencia)
        .select('existencia');
    } else {
      escribir = sb().from('inventario')
        .insert({ producto_id: grupo.producto_id, sucursal_id: grupo.sucursal_id, existencia: final, minimo, updated_at: marca })
        .select('id');
    }
    anotar({ marca, leido: fila ? fila.updated_at : null, anterior, final, pasos });
    let escritas;
    try {
      ({ data: escritas } = await consultar(escribir));
    } catch (error) {
      if (!error.sinConexion) anotar(null);
      if (!fila && error.codigo === '23505') continue; // otra caja creó la fila al mismo tiempo
      throw error;
    }
    if (!escritas || escritas.length === 0) {
      // Otra caja cambió la existencia entre la lectura y la escritura: reintentar
      anotar(null);
      await esperar(15 + vuelta * 25 + Math.floor(Math.random() * 25));
      continue;
    }
    return { ...grupo, intento: null, marca, anterior, existencia: final, minimo, pasos };
  }
  throw new ErrorApp('Otra caja está moviendo este mismo producto en este momento; intenta de nuevo', {
    status: 409,
    codigo: 'CONFLICTO',
  });
}

// La columna existencia_resultante es opcional en la central (supabase/schema.sql la agrega)
let centralTieneResultante = true;

async function insertarMovimientosCentral(filas) {
  if (!filas.length) return;
  const basicas = filas.map(({ existencia_resultante: _omitir, ...resto }) => resto);
  if (centralTieneResultante) {
    try {
      await consultar(sb().from('movimientos_inventario').insert(filas));
      return;
    } catch (error) {
      if (!/existencia_resultante|PGRST204|42703/i.test(`${error.codigo} ${error.message}`)) throw error;
      centralTieneResultante = false;
    }
  }
  await consultar(sb().from('movimientos_inventario').insert(basicas));
}

function filasMovimiento(resultados, usuarioId) {
  const filas = [];
  for (const r of resultados) {
    r.movs.forEach((m, i) => {
      filas.push({
        producto_id: m.producto_id,
        sucursal_id: m.sucursal_id,
        tipo: m.tipo,
        cantidad: m.cantidad,
        usuario_id: usuarioId || null,
        nota: m.nota,
        existencia_resultante: r.pasos[i],
      });
    });
  }
  return filas;
}

// Renglones de la cola que todavía no toca subir: id -> a qué hora
const aplazados = new Map();

function encolar(fila) {
  const { lastInsertRowid: id } = stmt.encolar.run({
    producto_id: fila.producto_id,
    sucursal_id: fila.sucursal_id,
    tipo: fila.tipo,
    cantidad: fila.cantidad,
    delta: fila.delta || 0,
    usuario_id: fila.usuario_id || null,
    nota: fila.nota || '',
    estado: fila.estado,
    existencia_resultante: fila.existencia_resultante ?? null,
    momento: fila.momento || fila.intento?.marca || (horaCentralConocida() ? new Date(horaCentral()).toISOString() : null),
    intento: fila.intento ? JSON.stringify(fila.intento) : null,
  });
  // Lo que quedó en duda no se revisa luego luego: a la central se le pudo haber hecho tarde
  if (fila.intento) aplazados.set(Number(id), Date.now() + ESPERA_TRAS_CAIDA_MS);
}

// Lo que se guarda en la cola de un cambio que quedó en duda. paso: la existencia que deja ese renglón.
const dudaDe = (intento, paso, extra = {}) => (intento
  ? { marca: intento.marca, leido: intento.leido, anterior: intento.anterior, final: intento.final, paso, ...extra } : null);

const NOTA_REVERSO = 'Reverso automático de una operación que no se completó';

// La operación no se completó, pero de estos productos no se supo si su cambio había entrado a la central. Queda
// anotado para revisarlo al volver la conexión: si entró, se deshace. (Un ajuste no: repetirlo da lo mismo.)
function encolarReversosEnDuda(grupos, usuarioId, diario = null) {
  db.transaction(() => {
    for (const g of grupos) {
      diario?.quitar(g); // ya lo lleva la cola
      if (!g.intento || g.movs.some((m) => m.fijar !== null)) continue;
      encolar({
        producto_id: g.producto_id, sucursal_id: g.sucursal_id, tipo: 'entrada', cantidad: 0, delta: 0, usuario_id: usuarioId,
        nota: NOTA_REVERSO, estado: 'delta', intento: dudaDe(g.intento, null, { reverso: true }),
      });
    }
  })();
}

// ---------- Lo que un cobro ya le mandó a la central, por si se va la luz a la mitad ----------
// Cobros, devoluciones y cancelaciones anotan aquí cada cambio antes de mandarlo a la central, y lo borran en la misma
// transacción en que terminan. Si el programa se cierra antes, al arrancar se regresa lo que alcanzó a entrar
// (recuperarEnCurso): la operación queda como si no hubiera pasado.
function diarioDe(operacion, usuarioId) {
  if (!operacion) return null;
  const donde = (g) => [operacion, g.producto_id, g.sucursal_id];
  return {
    // Justo antes de mandar el cambio (null: la central contestó que no entró)
    intento: (g, intento) => (intento
      ? stmt.enCursoIntento.run(...donde(g), usuarioId || null, JSON.stringify(intento))
      : stmt.enCursoQuitar.run(...donde(g))),
    entro: (r) => stmt.enCursoEntro.run(JSON.stringify({
      anterior: r.anterior, existencia: r.existencia, marca: r.marca, filas: filasMovimiento([r], usuarioId),
    }), ...donde(r)),
    // Se está regresando porque la operación falló
    reverso: (r, intento) => stmt.enCursoReverso.run(intento ? JSON.stringify(intento) : null, ...donde(r)),
    quitar: (g) => stmt.enCursoQuitar.run(...donde(g)),
    terminar: () => stmt.enCursoTerminar.run(operacion),
  };
}

// Al arrancar, de una operación que no terminó: lo que entró seguro se regresa (y lo que se hizo queda en el historial, sin
// repetirlo si ya estaba); lo que no se sabe si entró se aclara al volver la conexión, como cualquier reverso en duda.
// Va dentro de la transacción de quien deshace la operación.
function recuperarEnCurso(operacion) {
  for (const f of stmt.enCursoDe.all(operacion)) {
    const base = { producto_id: f.producto_id, sucursal_id: f.sucursal_id, usuario_id: f.usuario_id, nota: NOTA_REVERSO, estado: 'delta' };
    if (f.resultado) {
      const r = JSON.parse(f.resultado);
      for (const fila of r.filas || []) encolar({ ...fila, delta: 0, estado: 'movimiento', momento: r.marca });
      const delta = r2(r.anterior - r.existencia);
      if (Math.abs(delta) < EPS) continue;
      const enVuelo = f.reverso ? JSON.parse(f.reverso) : null; // ya se estaba regresando: si ese regreso entró, ya no
      encolar({
        ...base, tipo: delta > 0 ? 'entrada' : 'salida', cantidad: Math.abs(delta), delta, intento: enVuelo && dudaDe(enVuelo, enVuelo.final),
      });
    } else if (f.intento) {
      encolar({ ...base, tipo: 'entrada', cantidad: 0, delta: 0, intento: dudaDe(JSON.parse(f.intento), null, { reverso: true }) });
    }
  }
  stmt.enCursoTerminar.run(operacion);
}

const operacionesEnCurso = () => stmt.enCursoTodas.all().map((f) => f.operacion);

function registrarMovimientoLocal(m, usuarioId, resultante, sufijoNota = '') {
  if (!usuarioId || !stmt.usuarioLocal.get(usuarioId)) return; // el historial local requiere un usuario conocido
  stmt.movimientoLocal.run(m.producto_id, m.sucursal_id, m.tipo, m.cantidad, usuarioId, `${m.nota}${sufijoNota}`, resultante);
}

// Deshace en la central grupos ya aplicados (si no hay red, el reverso se encola).
// registrar: lo que se deshace ya estaba en el historial; si no, su reverso tampoco se anota
// diario: el de la operación (diarioDe), que va diciendo qué ya se regresó por si se va la luz a la mitad
async function compensar(resultados, usuarioId, { registrar = false, diario = null } = {}) {
  for (const r of resultados) {
    const delta = r2(r.anterior - r.existencia);
    if (Math.abs(delta) < EPS) {
      diario?.quitar(r);
      continue;
    }
    const grupo = {
      producto_id: r.producto_id,
      sucursal_id: r.sucursal_id,
      minimo: null,
      movs: [{ producto_id: r.producto_id, sucursal_id: r.sucursal_id, delta, fijar: null, validar: false, tipo: delta > 0 ? 'entrada' : 'salida', cantidad: Math.abs(delta), nota: NOTA_REVERSO }],
    };
    const anotar = (intento) => {
      grupo.intento = intento;
      diario?.reverso(r, intento);
    };
    try {
      const hecho = await casCentral(grupo, { validar: false, anotar });
      diario?.quitar(r);
      if (registrar) await insertarMovimientosCentral(filasMovimiento([hecho], usuarioId)).catch(() => {});
    } catch {
      // Sin red (o la central rechazó): el reverso queda en la cola y se aplica después
      const [reverso] = grupo.movs;
      db.transaction(() => {
        encolar({
          ...reverso, cantidad: registrar ? reverso.cantidad : 0, usuario_id: usuarioId, estado: 'delta',
          intento: grupo.intento && dudaDe(grupo.intento, grupo.intento.final),
        });
        diario?.quitar(r);
      })();
    }
  }
}

// Prepara los movimientos. En modo central los aplica en la central; la parte local
// (copia, historial y cola) se hace con plan.aplicarLocal(), que debe llamarse dentro de
// db.transaction() junto con lo demás que se guarde (la venta, el apoyo...). Si esa
// transacción falla, llamar await plan.revertir().
//   movimientos: [{ producto_id, sucursal_id, tipo: 'entrada'|'salida'|'venta'|'ajuste', cantidad, minimo?, nota?, validar? }]
//   opciones.permitirSinConexion: solo para lo que ya no se puede deshacer si no hay internet: ventas, cancelaciones
//     y apoyos que ya cambiaron de estado (se encolan)
//   opciones.alDia: los movimientos se calcularon con la existencia que muestra esta computadora (un conteo)
//   opciones.momento: pasaron a esa hora y se quedaron sin aplicar: van directo a la cola, que revisa si alguien
//     contó esos productos después
//   opciones.enCurso: clave de la operación (un cobro, una devolución...) que anota cada cambio antes de mandarlo, por si
//     se va la luz a la mitad (diarioDe); plan.aplicarLocal() lo borra junto con lo demás que guarde quien llama
async function preparar(movimientos, { usuarioId = null, permitirSinConexion = false, alDia = false, momento = null, enCurso = null } = {}) {
  const movs = (movimientos || []).map(normalizarMovimiento);
  const grupos = agrupar(movs);
  if (grupos.length === 0) return { pendiente: false, aplicarLocal: () => [], revertir: async () => {} };

  const faltantes = await catalogo.asegurarLocales(grupos.map((g) => g.producto_id));
  if (faltantes.length) {
    throw new ErrorApp(`El producto ${faltantes[0]} no existe en esta computadora`, { status: 404, codigo: 'PRODUCTO' });
  }
  await asegurarSucursales(grupos.map((g) => g.sucursal_id));
  const sucursalFaltante = grupos.find((g) => !stmt.sucursalLocal.get(g.sucursal_id));
  if (sucursalFaltante) throw new ErrorApp('Sucursal no válida', { status: 400 });

  if (!modoCentral()) {
    return {
      pendiente: false,
      aplicarLocal() {
        return grupos.map((g) => {
          const fila = stmt.filaLocal.get(g.producto_id, g.sucursal_id);
          const { final, pasos } = calcular(g, fila ? fila.existencia : 0);
          const minimo = g.minimo !== null ? g.minimo : fila ? r2(fila.minimo) : 0;
          stmt.upsertLocal.run(g.producto_id, g.sucursal_id, final, minimo);
          g.movs.forEach((m, i) => registrarMovimientoLocal(m, usuarioId, pasos[i]));
          return { producto_id: g.producto_id, sucursal_id: g.sucursal_id, existencia: final, minimo, pendiente: false };
        });
      },
      revertir: async () => {},
    };
  }

  // Antes de un conteo o un ajuste, o de repetir algo que quedó en duda, se sube lo que falte de esos productos
  if (!permitirSinConexion && !momento) {
    await subirLoDe(grupos.filter((g) => alDia || g.movs.some((m) => m.fijar !== null) || stmt.enDuda.get(g.producto_id, g.sucursal_id)));
  }

  let aplicados = [];
  let sinRed = [];
  let motivoSinRed = null;
  const diario = diarioDe(enCurso, usuarioId);
  // No se terminó: se regresa lo que entró y lo que no se sabe si entró queda en duda
  const deshacer = async () => {
    await compensar(aplicados, usuarioId, { diario });
    encolarReversosEnDuda(sinRed, usuarioId, diario);
    diario?.terminar();
  };
  if (!momento && (centralDisponible() || !permitirSinConexion)) {
    const mandar = diario
      ? async (g) => {
        const hecho = await casCentral(g, { anotar: (intento) => { g.intento = intento; diario.intento(g, intento); } });
        diario.entro(hecho);
        return hecho;
      }
      : (g) => casCentral(g);
    const intentos = await enParalelo(grupos, 8, mandar);
    const errores = [];
    intentos.forEach((r, i) => {
      if (r.status === 'fulfilled') aplicados.push(r.value);
      else if (r.reason && r.reason.sinConexion) {
        sinRed.push(grupos[i]);
        motivoSinRed = motivoSinRed || r.reason;
      } else errores.push(r.reason);
    });
    if (errores.length || (sinRed.length && !permitirSinConexion)) {
      await deshacer();
      throw errores[0] || motivoSinRed;
    }
  } else {
    sinRed = grupos;
  }
  if (sinRed.some((g) => g.movs.some((m) => m.fijar !== null))) {
    await deshacer();
    throw sinConexion('Los ajustes de inventario necesitan conexión con la central');
  }

  let movimientosSinRegistrar = [];
  if (aplicados.length) {
    const filas = filasMovimiento(aplicados, usuarioId);
    try {
      await insertarMovimientosCentral(filas);
    } catch (error) {
      if (!error.sinConexion) console.error('No se pudo registrar el movimiento en la central:', error.message);
      movimientosSinRegistrar = aplicados.flatMap((r) => filasMovimiento([r], usuarioId).map((f) => ({ ...f, momento: r.marca })));
    }
  }

  return {
    pendiente: sinRed.length > 0,
    aplicarLocal() {
      diario?.terminar(); // en la misma transacción de quien llama: lo que entró ya queda guardado aquí
      const salida = [];
      for (const r of aplicados) {
        if (stmt.productoLocal.get(r.producto_id) && stmt.sucursalLocal.get(r.sucursal_id)) {
          stmt.upsertLocal.run(r.producto_id, r.sucursal_id, r2(r.existencia + pendienteDe(r.producto_id, r.sucursal_id)), r.minimo);
        }
        r.movs.forEach((m, i) => registrarMovimientoLocal(m, usuarioId, r.pasos[i]));
        salida.push({ producto_id: r.producto_id, sucursal_id: r.sucursal_id, existencia: r.existencia, minimo: r.minimo, pendiente: false });
      }
      for (const f of movimientosSinRegistrar) encolar({ ...f, delta: 0, estado: 'movimiento' });
      for (const g of sinRed) {
        // Sin conexión: se valida contra la copia local y el descuento queda en la cola
        const fila = stmt.filaLocal.get(g.producto_id, g.sucursal_id);
        const { final, pasos } = calcular(g, fila ? fila.existencia : 0);
        const minimo = fila ? r2(fila.minimo) : 0;
        stmt.upsertLocal.run(g.producto_id, g.sucursal_id, final, minimo);
        g.movs.forEach((m, i) => {
          registrarMovimientoLocal(m, usuarioId, pasos[i], ' (sin conexión)');
          encolar({ ...m, usuario_id: usuarioId, estado: 'delta', momento, intento: g.intento && dudaDe(g.intento, g.intento.pasos[i]) });
        });
        salida.push({ producto_id: g.producto_id, sucursal_id: g.sucursal_id, existencia: final, minimo, pendiente: true });
      }
      return salida;
    },
    async revertir() {
      await compensar(aplicados, usuarioId, { registrar: movimientosSinRegistrar.length === 0, diario });
      encolarReversosEnDuda(sinRed, usuarioId, diario);
      diario?.terminar();
    },
  };
}

// Prepara y aplica en un solo paso (cuando no hay nada más que guardar en la misma transacción)
async function aplicar(movimientos, opciones = {}) {
  const plan = await preparar(movimientos, opciones);
  try {
    return db.transaction(() => plan.aplicarLocal())();
  } catch (error) {
    await plan.revertir();
    throw error;
  }
}

// Cambiar solo el mínimo (sin mover existencia)
async function fijarMinimo(productoId, sucursalId, minimo) {
  const p = Number(productoId);
  const s = Number(sucursalId);
  const valor = Number(minimo);
  if (!Number.isFinite(valor) || valor < 0) throw new ErrorApp('Mínimo no válido');
  if ((await catalogo.asegurarLocales([p])).length) throw new ErrorApp('Producto no encontrado', { status: 404 });
  if (modoCentral()) {
    const { data } = await consultar(
      sb().from('inventario').update({ minimo: r2(valor), updated_at: new Date().toISOString() })
        .eq('producto_id', p).eq('sucursal_id', s).select('existencia,minimo')
    );
    if (!data || data.length === 0) {
      await consultar(sb().from('inventario').insert({ producto_id: p, sucursal_id: s, existencia: 0, minimo: r2(valor) }).select('id'));
    }
  }
  const fila = stmt.filaLocal.get(p, s);
  if (stmt.sucursalLocal.get(s)) stmt.upsertLocal.run(p, s, fila ? fila.existencia : 0, r2(valor));
  return { producto_id: p, sucursal_id: s, minimo: r2(valor) };
}

// ---------- Sincronización de la cola ----------
let sincronizando = null;
let ultimaSincronizacion = null;
// De a pocos: entre que se revisan los conteos y se descuenta pasa poco tiempo, y lo urgente no espera a toda la cola
const TAMANO_SUBIDA = 5;
// Lo que se queda esperando (lo vendido de un producto que se está contando hasta que se termina el conteo, o
// lo que no se sabe si entró) se revisa cada minuto
const ESPERA_MS = 60000;
const LIMITE_DUDA_MS = 60 * 60000; // si en una hora no se supo si entró, se toma lo más probable

function contarPendientes() {
  return stmt.porSubir.all().length;
}

// Cuándo se vendió lo que está en la cola (o, si ya se descontó, cuándo se descontó), con la hora de la central
const momentoDe = (fila) => (fila.momento
  ? Date.parse(fila.momento)
  : new Date(fila.creado.replace(' ', 'T')).getTime() + horaCentral() - Date.now());

// Lee una tabla que las centrales sin actualizar todavía no tienen
async function filasSiExiste(consulta) {
  try {
    return (await consultar(consulta)).data || [];
  } catch (error) {
    if (/^(PGRST205|PGRST204|42P01|42703)$/.test(error.codigo)) return [];
    throw error;
  }
}

// Productos que alguien contó o ajustó en la central mientras esos renglones esperaban para subir. Quien contó ya
// vio en el estante lo que quedaba después de esas ventas: descontarlas otra vez dejaría de menos.
// Regresa una función que dice de cada renglón: 'contado', 'por_decidir' (el conteo no se ha terminado) o ''.
async function buscarConteos(filas) {
  const conteos = new Map(); // producto:sucursal -> [{ hora, situacion }]
  const anotar = (productoId, sucursalId, fecha, situacion) => {
    const clave = `${Number(productoId)}:${Number(sucursalId)}`;
    if (!conteos.has(clave)) conteos.set(clave, []);
    conteos.get(clave).push({ hora: Date.parse(fecha), situacion });
  };
  const porDescontar = filas.filter((f) => f.estado === 'delta');
  for (const sucursalId of new Set(porDescontar.map((f) => f.sucursal_id))) {
    const suyas = porDescontar.filter((f) => f.sucursal_id === sucursalId);
    const productos = idsValidos(suyas.map((f) => f.producto_id));
    const desde = new Date(Math.min(...suyas.map(momentoDe))).toISOString();
    // Ajustes y conteos sueltos ("Conteo físico: el sistema tenía 30 y se contaron 28")
    const { data: ajustes } = await consultar(
      sb().from('movimientos_inventario').select('producto_id,fecha').eq('sucursal_id', sucursalId).in('producto_id', productos)
        .gte('fecha', desde).or('tipo.eq.ajuste,nota.like."Conteo físico:*"')
    );
    for (const m of ajustes || []) anotar(m.producto_id, sucursalId, m.fecha, 'contado');
    // Inventario del turno o completo: la diferencia se ajusta hasta que se termina
    const contados = await filasSiExiste(
      sb().from('conteo_ultimos').select('producto_id').eq('sucursal_id', sucursalId).in('producto_id', productos).gte('contado', desde)
    );
    if (!contados.length) continue;
    const renglones = await filasSiExiste(
      sb().from('conteo_detalle').select('conteo_id,producto_id,contado_fecha,decision').eq('sucursal_id', sucursalId)
        .in('producto_id', contados.map((c) => Number(c.producto_id))).gte('contado_fecha', desde)
    );
    const listas = renglones.length
      ? await filasSiExiste(sb().from('conteos').select('id,estado').in('id', idsValidos(renglones.map((r) => r.conteo_id)))) : [];
    const cancelados = new Set(listas.filter((c) => c.estado === 'cancelado').map((c) => Number(c.id)));
    for (const r of renglones) {
      if (cancelados.has(Number(r.conteo_id))) continue;
      if (['cuadra', 'aprobado'].includes(r.decision)) anotar(r.producto_id, sucursalId, r.contado_fecha, 'contado');
      else if (r.decision === 'pendiente') anotar(r.producto_id, sucursalId, r.contado_fecha, 'por_decidir');
    }
  }
  return (fila) => {
    const momento = momentoDe(fila);
    const despues = (conteos.get(`${fila.producto_id}:${fila.sucursal_id}`) || []).filter((c) => c.hora >= momento);
    return despues.find((c) => c.situacion === 'contado')?.situacion || despues[0]?.situacion || '';
  };
}

// El renglón ya está en la existencia de la central: solo le falta quedar en el historial
function marcarDescontado(fila, existencia, minimo, sufijo, momento) {
  db.transaction(() => {
    db.prepare("UPDATE inventario_pendiente SET estado = 'movimiento', existencia_resultante = ?, nota = ?, momento = ?, intento = NULL WHERE id = ?")
      .run(existencia, `${fila.nota}${sufijo}`.trim(), momento, fila.id);
    actualizarCopia(fila.producto_id, fila.sucursal_id, existencia, minimo);
  })();
}

async function descontarPendiente(fila) {
  const movimiento = { producto_id: fila.producto_id, sucursal_id: fila.sucursal_id, delta: r2(fila.delta), fijar: null, validar: false };
  const hecho = await casCentral(
    { producto_id: fila.producto_id, sucursal_id: fila.sucursal_id, minimo: null, movs: [movimiento] },
    // Se guarda antes de mandarlo: ni una respuesta perdida ni un apagón lo descuentan dos veces
    { validar: false, anotar: (intento) => stmt.anotarIntento.run(intento && JSON.stringify(dudaDe(intento, intento.final)), fila.id) }
  );
  marcarDescontado(fila, hecho.existencia, hecho.minimo, ' (sin conexión)', hecho.marca);
}

async function darPorContado(fila) {
  const { data } = await consultar(
    sb().from('inventario').select('existencia,minimo').eq('producto_id', fila.producto_id).eq('sucursal_id', fila.sucursal_id).limit(1)
  );
  const actual = (data && data[0]) || { existencia: 0, minimo: 0 };
  marcarDescontado(fila, r2(actual.existencia), r2(actual.minimo), ` (sin conexión, ${YA_CONTADO})`, fila.momento);
}

// ¿El movimiento ya está en el historial de la central? (se mandó y se perdió la respuesta)
async function yaRegistrado(fila) {
  const { data } = await consultar(
    sb().from('movimientos_inventario').select('*').eq('producto_id', fila.producto_id).eq('sucursal_id', fila.sucursal_id)
      .eq('tipo', fila.tipo).eq('cantidad', fila.cantidad).gte('fecha', new Date(momentoDe(fila) - 120000).toISOString())
      .order('id', { ascending: false }).limit(200)
  );
  return (data || []).some((m) => (m.nota || '') === (fila.nota || '')
    && (m.existencia_resultante == null || fila.existencia_resultante == null || r2(m.existencia_resultante) === r2(fila.existencia_resultante)));
}

// Sube un renglón de la cola. Regresa false si se queda esperando: a que termine un conteo o a saber si ya entró.
async function subirPendiente(fila, situacionDe) {
  if (fila.estado === 'delta') {
    const situacion = situacionDe(fila);
    if (situacion === 'por_decidir') {
      aplazados.set(fila.id, Date.now() + ESPERA_MS);
      return false;
    }
    const clave = `${fila.producto_id}:${fila.sucursal_id}`;
    filasSincronizando.add(clave);
    try {
      if (situacion === 'contado') await darPorContado(fila);
      else {
        const { desde } = JSON.parse(fila.intento || '{}');
        if (fila.intento) await aclararIntentos(fila.producto_id, fila.sucursal_id, undefined, { adivinar: Date.now() - desde > LIMITE_DUDA_MS });
        const sigue = stmt.renglonPendiente.get(fila.id);
        if (sigue && sigue.intento) {
          if (!desde) stmt.anotarIntento.run(JSON.stringify({ ...JSON.parse(sigue.intento), desde: Date.now() }), fila.id);
          aplazados.set(fila.id, Date.now() + ESPERA_MS);
          return false;
        }
        if (sigue && sigue.estado === 'delta') await descontarPendiente(sigue);
      }
    } finally {
      filasSincronizando.delete(clave);
    }
  }
  aplazados.delete(fila.id);
  const hecho = stmt.renglonPendiente.get(fila.id);
  if (!hecho) return true; // era un reverso y no hizo falta
  // Sin cantidad: el reverso de algo que no llegó al historial tampoco se anota
  const seAnota = hecho.cantidad > 0 || hecho.tipo === 'ajuste';
  const repetido = fila.estado === 'movimiento'; // ya se había mandado al historial, pero no se supo si llegó
  if (seAnota && !(repetido && await yaRegistrado(hecho))) {
    await insertarMovimientosCentral([{
      producto_id: hecho.producto_id,
      sucursal_id: hecho.sucursal_id,
      tipo: hecho.tipo,
      cantidad: hecho.cantidad,
      usuario_id: hecho.usuario_id,
      nota: hecho.nota,
      existencia_resultante: hecho.existencia_resultante,
      // Lo que se descontó antes queda con la hora en que se descontó, no con la de ahora
      ...((repetido || fila.intento) && hecho.momento ? { fecha: hecho.momento } : {}),
    }]);
  }
  stmt.borrarPendiente.run(hecho.id);
  return true;
}

// Sube unos renglones de la cola. Nunca dos tandas a la vez: el mismo renglón se descontaría doble.
let tandaEnCurso = Promise.resolve();

function subirTanda(ids) {
  const tanda = tandaEnCurso.then(async () => {
    let enviados = 0;
    let situacionDe = () => '';
    // Se leen hasta aquí: la tanda anterior pudo haber subido alguno
    const filas = ids.map((id) => stmt.renglonPendiente.get(id)).filter((f) => f && f.estado !== 'error');
    try {
      situacionDe = await buscarConteos(filas);
    } catch (error) {
      if (error.sinConexion) return { enviados, cortada: true };
      console.error('No se pudieron revisar los conteos de la central:', error.message);
    }
    for (const fila of filas) {
      try {
        if (await subirPendiente(fila, situacionDe)) enviados += 1;
      } catch (error) {
        if (error.sinConexion) {
          aplazados.set(fila.id, Date.now() + ESPERA_TRAS_CAIDA_MS);
          return { enviados, cortada: true };
        }
        db.prepare(
          `UPDATE inventario_pendiente SET intentos = intentos + 1, ultimo_error = ?,
             estado = CASE WHEN intentos + 1 >= ? THEN 'error' ELSE estado END
           WHERE id = ?`
        ).run(String(error.message || error).slice(0, 300), MAX_INTENTOS_SINCRONIZACION, fila.id);
      }
    }
    return { enviados, cortada: false };
  });
  tandaEnCurso = tanda.catch(() => {});
  return tanda;
}

// todo: también lo que se había aplazado
async function sincronizarPendientes({ todo = true } = {}) {
  if (!modoCentral()) return { enviados: 0, pendientes: 0 };
  if (sincronizando) return sincronizando;
  sincronizando = (async () => {
    let enviados = 0;
    let ultimo = 0;
    for (;;) {
      const siguientes = stmt.siguientesPorSubir.all(ultimo, TAMANO_SUBIDA).map((f) => f.id);
      if (!siguientes.length) break;
      ultimo = siguientes[siguientes.length - 1];
      const tanda = await subirTanda(todo ? siguientes : siguientes.filter((id) => !(aplazados.get(id) > Date.now())));
      enviados += tanda.enviados;
      if (tanda.cortada) break;
    }
    ultimaSincronizacion = new Date().toISOString();
    return { enviados, pendientes: contarPendientes() };
  })().finally(() => {
    sincronizando = null;
  });
  return sincronizando;
}

function lanzarSincronizacion() {
  if (!modoCentral() || !centralDisponible() || sincronizando) return;
  if (!stmt.porSubir.all().some((f) => !(aplazados.get(f.id) > Date.now()))) return;
  sincronizarPendientes({ todo: false }).catch((error) => console.error('Error al sincronizar inventario:', error.message));
}

// Sube ya lo que esta computadora tenga por descontar de esos productos, sin esperar al resto de la cola
async function subirLoDe(grupos) {
  const ids = grupos.flatMap((g) => stmt.porDescontar.all(g.producto_id, g.sucursal_id)).map((f) => f.id);
  for (const lote of lotes(ids, TAMANO_SUBIDA)) {
    const { cortada } = await subirTanda(lote);
    if (cortada) throw sinConexion();
  }
}

function estadoSincronizacion() {
  const errores = db
    .prepare(
      `SELECT q.id, q.producto_id, p.descripcion, q.sucursal_id, q.tipo, q.cantidad, q.nota, q.intentos,
              q.ultimo_error, q.creado
       FROM inventario_pendiente q LEFT JOIN productos p ON p.id = q.producto_id
       WHERE q.estado = 'error' ORDER BY q.id DESC LIMIT 50`
    )
    .all();
  return {
    ...estadoCentral(),
    pendientes: contarPendientes(),
    errores: errores.length,
    detalle_errores: errores,
    ultima_sincronizacion: ultimaSincronizacion,
  };
}

// Vuelve a intentar (o descarta) los movimientos que fallaron demasiadas veces
function reintentarErrores() {
  return db
    .prepare(
      `UPDATE inventario_pendiente SET intentos = 0, ultimo_error = '',
         estado = CASE WHEN existencia_resultante IS NULL THEN 'delta' ELSE 'movimiento' END
       WHERE estado = 'error'`
    )
    .run().changes;
}

function descartarError(id) {
  return db.prepare("DELETE FROM inventario_pendiente WHERE id = ? AND estado = 'error'").run(id).changes;
}

// ---------- Copia completa (reportes, sugerencias, bajo mínimo) ----------
let ultimoRefrescoCompleto = 0;
let refrescoEnCurso = null;

async function refrescarInventarioCompleto() {
  if (!modoCentral()) return { filas: 0 };
  const PAGINA = 1000;
  const filas = [];
  for (let desde = 0; ; desde += PAGINA) {
    const { data } = await consultar(
      sb().from('inventario').select('producto_id,sucursal_id,existencia,minimo').order('id').range(desde, desde + PAGINA - 1)
    );
    filas.push(...(data || []));
    if (!data || data.length < PAGINA) break;
  }
  await catalogo.asegurarLocales(filas.map((f) => f.producto_id));
  await asegurarSucursales(filas.map((f) => f.sucursal_id));
  escribirCache(filas);
  // Filas locales que la central ya no tiene: solo cuenta lo pendiente de subir
  const claves = new Set(filas.map((f) => `${Number(f.producto_id)}:${Number(f.sucursal_id)}`));
  db.transaction(() => {
    for (const local of db.prepare('SELECT producto_id, sucursal_id FROM inventario').all()) {
      const clave = `${local.producto_id}:${local.sucursal_id}`;
      if (claves.has(clave) || filasSincronizando.has(clave)) continue;
      db.prepare('UPDATE inventario SET existencia = ? WHERE producto_id = ? AND sucursal_id = ?')
        .run(pendienteDe(local.producto_id, local.sucursal_id), local.producto_id, local.sucursal_id);
    }
  })();
  ultimoRefrescoCompleto = Date.now();
  return { filas: filas.length };
}

// Antes de una consulta agregada sobre la copia local, la trae al día si es vieja
async function asegurarCopiaFresca({ maxEdadMs = 30000 } = {}) {
  if (!modoCentral()) return 'local';
  if (Date.now() - ultimoRefrescoCompleto < maxEdadMs) return 'central';
  if (!centralDisponible()) return 'local';
  if (!refrescoEnCurso) {
    refrescoEnCurso = refrescarInventarioCompleto().finally(() => {
      refrescoEnCurso = null;
    });
  }
  try {
    await refrescoEnCurso;
    return 'central';
  } catch (error) {
    if (error.sinConexion) return 'local';
    throw error;
  }
}

// Productos en o por debajo de su mínimo en una sucursal
async function bajoMinimo(sucursalId) {
  const fuente = await asegurarCopiaFresca({ maxEdadMs: 10000 });
  const filas = db
    .prepare(
      `SELECT p.id, p.codigo_barras, p.descripcion, i.existencia, i.minimo
       FROM inventario i JOIN productos p ON p.id = i.producto_id
       WHERE i.sucursal_id = ? AND p.activo = 1 AND p.usa_inventario = 1 AND p.id <> 0
         AND i.minimo > 0 AND i.existencia <= i.minimo
       ORDER BY (i.existencia <= 0) DESC, p.descripcion`
    )
    .all(Number(sucursalId));
  return { fuente, filas };
}

// ---------- Kardex (historial de movimientos de un producto) ----------
function nombreUsuario(id) {
  if (!id) return '';
  return db.prepare('SELECT nombre FROM usuarios WHERE id = ?').get(id)?.nombre || `Usuario ${id}`;
}

function nombreSucursal(id) {
  return db.prepare('SELECT nombre FROM sucursales WHERE id = ?').get(id)?.nombre || `Sucursal ${id}`;
}

function deltaDe(tipo, cantidad) {
  if (tipo === 'entrada') return r2(cantidad);
  if (tipo === 'salida' || tipo === 'venta') return -r2(cantidad);
  return null; // ajuste: fija la existencia
}

async function kardex(productoId, { sucursalId = null, limite = 200 } = {}) {
  const p = Number(productoId);
  const s = sucursalId ? Number(sucursalId) : null;
  const tope = Math.min(Math.max(Number(limite) || 200, 1), 1000);
  const pendientes = db
    .prepare(
      `SELECT id, producto_id, sucursal_id, tipo, cantidad, usuario_id, nota, creado AS fecha, estado
       FROM inventario_pendiente WHERE producto_id = ? ${s ? 'AND sucursal_id = ?' : ''}
         AND (cantidad > 0 OR tipo = 'ajuste') ORDER BY id DESC`
    )
    .all(p, ...(s ? [s] : []))
    .map((f) => ({
      id: `pendiente-${f.id}`,
      fecha: f.fecha,
      sucursal_id: f.sucursal_id,
      sucursal: nombreSucursal(f.sucursal_id),
      tipo: f.tipo,
      cantidad: r2(f.cantidad),
      delta: deltaDe(f.tipo, f.cantidad),
      existencia_resultante: null,
      usuario: nombreUsuario(f.usuario_id),
      nota: f.nota,
      pendiente: true,
      error: f.estado === 'error',
    }));

  if (modoCentral() && centralDisponible()) {
    try {
      const columnas = `id,producto_id,sucursal_id,tipo,cantidad,usuario_id,nota,fecha${centralTieneResultante ? ',existencia_resultante' : ''}`;
      let consulta = sb().from('movimientos_inventario').select(columnas).eq('producto_id', p);
      if (s) consulta = consulta.eq('sucursal_id', s);
      let resultado;
      try {
        resultado = await consultar(consulta.order('id', { ascending: false }).limit(tope));
      } catch (error) {
        if (!centralTieneResultante || !/existencia_resultante|42703|PGRST204/i.test(`${error.codigo} ${error.message}`)) throw error;
        centralTieneResultante = false;
        return kardex(productoId, { sucursalId, limite });
      }
      const filas = (resultado.data || []).map((f) => ({
        id: f.id,
        fecha: fechaLocal(f.fecha),
        sucursal_id: Number(f.sucursal_id),
        sucursal: nombreSucursal(f.sucursal_id),
        tipo: f.tipo,
        cantidad: r2(f.cantidad),
        delta: deltaDe(f.tipo, f.cantidad),
        existencia_resultante: f.existencia_resultante == null ? null : r2(f.existencia_resultante),
        usuario: nombreUsuario(f.usuario_id),
        nota: f.nota || '',
        pendiente: false,
      }));
      return { fuente: 'central', movimientos: [...pendientes, ...filas] };
    } catch (error) {
      if (!error.sinConexion) throw error;
    }
  }
  const filas = db
    .prepare(
      `SELECT m.id, m.fecha, m.sucursal_id, s.nombre AS sucursal, m.tipo, m.cantidad, m.existencia_resultante,
              u.nombre AS usuario, m.nota
       FROM movimientos_inventario m
       LEFT JOIN sucursales s ON s.id = m.sucursal_id
       LEFT JOIN usuarios u ON u.id = m.usuario_id
       WHERE m.producto_id = ? ${s ? 'AND m.sucursal_id = ?' : ''}
       ORDER BY m.id DESC LIMIT ?`
    )
    .all(p, ...(s ? [s] : []), tope)
    .map((f) => ({ ...f, cantidad: r2(f.cantidad), delta: deltaDe(f.tipo, f.cantidad), pendiente: false }));
  // En modo central sin conexión, el historial local ya incluye lo pendiente de subir
  return { fuente: 'local', movimientos: filas };
}

// ---------- Arranque ----------
let temporizadores = [];

function iniciar() {
  if (!modoCentral() || temporizadores.length) return;
  const refrescarTodo = async () => {
    try {
      await sincronizarSucursales();
      await catalogo.sincronizarCatalogoCompleto();
      await refrescarInventarioCompleto();
      await sincronizarPendientes();
    } catch (error) {
      if (!error.sinConexion) console.error('No se pudo sincronizar con la central:', error.message);
    }
  };
  temporizadores = [
    setTimeout(refrescarTodo, 1500),
    setInterval(lanzarSincronizacion, 15000),
    setInterval(refrescarTodo, 10 * 60 * 1000),
  ];
  for (const t of temporizadores) t.unref?.();
}

module.exports = {
  TIPOS,
  fechaLocal,
  sucursalesActivas,
  sincronizarSucursales,
  asegurarSucursales,
  leerExistencias,
  existenciaDe,
  existenciaEnCentral,
  conExistencias,
  preparar,
  aplicar,
  recuperarEnCurso,
  operacionesEnCurso,
  fijarMinimo,
  sincronizarPendientes,
  estadoSincronizacion,
  reintentarErrores,
  descartarError,
  asegurarCopiaFresca,
  refrescarInventarioCompleto,
  bajoMinimo,
  kardex,
  iniciar,
};
