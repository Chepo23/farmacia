// Acceso a la base central (Supabase) con manejo uniforme de errores.
// - modoCentral(): hay Supabase configurado (cada farmacia con su servidor y su SQLite local).
// - consultar(builder): ejecuta la consulta y lanza ErrorApp si falla; distingue
//   "sin conexión" (sinConexion = true) de errores de datos.
// - Si la central no responde se trabaja con la copia local y aparte, sin que nadie espere, se le pregunta
//   cada tantos segundos si ya contesta: las pantallas no se congelan repitiendo intentos que van a fallar.
// - Una central que contesta con errores del servicio (mantenimiento, límite del plan, llave cambiada)
//   se trata igual que estar sin internet: la caja sigue vendiendo con su copia.
const { supabaseAdmin, hasSupabase, reloj } = require('./sync/supabase-client');

const ESPERA_TRAS_CAIDA_MS = Number(process.env.CENTRAL_ESPERA_CAIDA_MS) || 20000;
// Con el módem prendido pero sin internet nadie contesta, ni para decir que no. Lo que se consulta con el cliente
// enfrente (escanear, buscar, cobrar, entrar) no espera más que esto antes de usar la copia local.
const ESPERA_LECTURA_MS = Number(process.env.CENTRAL_ESPERA_LECTURA_MS) || 3000;
// Si el internet se cortó justo al guardar algo que no se debe repetir, cuánto se insiste para saber si quedó
const ESPERA_ACLARAR_MS = Number(process.env.CENTRAL_ESPERA_ACLARAR_MS) || 6000;

class ErrorApp extends Error {
  constructor(mensaje, { status = 400, codigo = '', sinConexion = false, datos = null } = {}) {
    super(mensaje);
    this.status = status;
    this.codigo = codigo;
    this.sinConexion = sinConexion;
    this.datos = datos;
  }
}

// Por qué no se puede usar la central. Los textos salen en el indicador de la barra y en los avisos.
const FALLAS = {
  red: {
    titulo: 'Sin conexión con la central',
    causa: 'No hay internet en esta computadora o no se llega a la central.',
    mensaje: 'No hay conexión con la base central. Revisa el internet e intenta de nuevo.',
  },
  llave: {
    titulo: 'La central rechazó la llave',
    causa: 'La base central (Supabase) no aceptó la llave de esta computadora: puede ser que la hayan cambiado. Avisa a quien administra el sistema.',
    mensaje: 'La base central rechazó la llave de esta computadora, así que esto no se pudo hacer. Avisa a quien administra el sistema.',
  },
  plan: {
    titulo: 'La central está suspendida',
    causa: 'La base central (Supabase) está detenida: se llegó al límite del plan o el proyecto está en pausa. Avisa a quien administra el sistema.',
    mensaje: 'La base central está suspendida (límite del plan o proyecto en pausa), así que esto no se pudo hacer. Avisa a quien administra el sistema.',
  },
  servicio: {
    titulo: 'La central no responde bien',
    causa: 'La base central (Supabase) está contestando con errores; puede estar en mantenimiento. Se vuelve a intentar sola.',
    mensaje: 'La base central no está respondiendo bien (puede estar en mantenimiento). Intenta de nuevo en unos minutos.',
  },
};

// falla: el problema de la última respuesta (se quita con la primera que llegue bien).
// fallaEscritura: contesta las consultas pero no deja guardar (por ejemplo, la base llena queda de solo lectura).
const estado = { ultimaRespuesta: null, falla: null, fallaEscritura: null };
let sondeo = null; // la siguiente vez que se le pregunta si ya contesta

function modoCentral() {
  return Boolean(hasSupabase && supabaseAdmin);
}

function centralDisponible() {
  return modoCentral() && !estado.falla;
}

function marcarCaida(detalle, tipo = 'red') {
  if (!estado.falla || estado.falla.tipo !== tipo) {
    if (tipo !== 'red') console.error(`${FALLAS[tipo].titulo}: ${detalle}`);
  }
  estado.falla = { tipo, detalle: detalle || FALLAS[tipo].titulo };
  if (sondeo) return;
  sondeo = setTimeout(() => {
    sondeo = null;
    consultar(sb().from('sucursales').select('id').limit(1)).catch(() => {}); // si falla, se programa otro
  }, ESPERA_TRAS_CAIDA_MS);
  sondeo.unref?.();
}

function marcarDisponible() {
  clearTimeout(sondeo);
  sondeo = null;
  estado.falla = null;
  estado.ultimaRespuesta = new Date().toISOString();
}

// ¿La consulta falló por el servicio (null = fue un error de los datos: código repetido, columna que no
// existe...)? general: la central entera está fallando, no solo esa consulta.
// Todo lo que contesta la base trae un código de Postgres (5 letras o números) o de PostgREST (PGRST...).
// Sin código, quien contestó fue el servidor de enfrente (o la página de entrada de un wifi): nunca es un
// error de los datos.
function fallaDeServicio({ error, status }) {
  const http = Number(status) || 0;
  if (http === 0) return { tipo: 'red', general: true };
  const codigo = typeof error.code === 'string' ? error.code : '';
  if (/^(PGRST\w+|[0-9A-Z]{5})$/.test(codigo)) {
    if (codigo === '25006') return { tipo: 'plan', general: false }; // base de solo lectura: llena
    if (codigo === '42501') return { tipo: 'llave', general: false }; // sin permiso en esa tabla
    if (/^(PGRST30\d|28\w{3})$/.test(codigo)) return { tipo: 'llave', general: true };
    // Base apagada, reiniciando, sin conexiones libres, o la consulta tardó demasiado
    if (/^(PGRST00\d|PGRSTX\d\d|(08|53|57|58|XX)\w{3})$/.test(codigo)) return { tipo: 'servicio', general: true };
    if (/^(40\w{3}|55P03)$/.test(codigo)) return { tipo: 'servicio', general: false }; // chocó con otra operación
    return null;
  }
  const texto = `${error.message || ''} ${error.details || ''}`;
  if (/fetch failed|network|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket|AbortError|aborted/i.test(texto)) {
    return { tipo: 'red', general: true };
  }
  if (http === 402 || http === 540 || /quota|restricted due to|project[^.]{0,20}paused/i.test(texto)) {
    return { tipo: 'plan', general: true };
  }
  if (http === 401 || http === 403) return { tipo: 'llave', general: true };
  return { tipo: 'servicio', general: http < 400 || http >= 500 || [407, 408, 425, 429].includes(http) };
}

// Lo que contestó la central, para quien administra el sistema (sin las etiquetas de una página web)
function detalleTecnico({ error, status }) {
  const texto = String(error.message || '').replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 200);
  return [Number(status) ? `HTTP ${status}` : '', typeof error.code === 'string' ? error.code : '', texto].filter(Boolean).join(' · ');
}

// Sin mensaje, dice por qué no se puede usar la central en este momento
function sinConexion(mensaje = FALLAS[(estado.falla || estado.fallaEscritura || { tipo: 'red' }).tipo].mensaje) {
  return new ErrorApp(mensaje, { status: 503, codigo: 'SIN_CONEXION', sinConexion: true });
}

const escribeEn = (builder) => Boolean(builder && builder.method) && !['GET', 'HEAD'].includes(builder.method);

// Ejecuta una consulta de supabase-js y devuelve { data, count } o lanza ErrorApp
// Una central a la que le falta la actualización de la versión 1.0.21 (pedidos a cualquier farmacia y lo que
// lleva cada apoyo de cada pedido): en lugar del mensaje técnico, qué hacer. El código del error no cambia.
function faltaActualizar(error) {
  const codigo = typeof error.code === 'string' ? error.code : '';
  if (!/^(PGRST20[45]|42P01|42703)$/.test(codigo) || !/pedido_surtido|surtidor_id/.test(String(error.message || ''))) return '';
  return 'Falta actualizar la base central para los pedidos y apoyos de esta versión. Avisa a quien instaló el sistema.';
}

async function consultar(builder) {
  const escribe = escribeEn(builder);
  let resultado;
  try {
    resultado = await builder;
  } catch (error) {
    resultado = { error: { message: error.message }, status: 0 };
  }
  if (resultado.error) {
    const falla = fallaDeServicio(resultado);
    let e;
    if (falla) {
      const detalle = detalleTecnico(resultado);
      if (falla.general) marcarCaida(detalle, falla.tipo);
      else if (escribe && falla.tipo !== 'servicio') {
        if (!estado.fallaEscritura) console.error(`La central no dejó guardar: ${detalle}`);
        estado.fallaEscritura = { tipo: falla.tipo, detalle };
      }
      e = sinConexion(FALLAS[falla.tipo].mensaje);
    } else {
      marcarDisponible();
      e = new ErrorApp(faltaActualizar(resultado.error) || resultado.error.message || 'Error de la base central', {
        status: 502,
        codigo: resultado.error.code || 'CENTRAL',
      });
    }
    e.central = resultado.error;
    throw e;
  }
  marcarDisponible();
  if (escribe) estado.fallaEscritura = null;
  return resultado;
}

// Una lectura chica que alguien está esperando y que, si la central no contesta pronto, sale de la copia local
function leer(builder) {
  return consultar(builder.abortSignal(AbortSignal.timeout(ESPERA_LECTURA_MS)));
}

function sb() {
  return supabaseAdmin;
}

const esperar = (ms) => new Promise((resolver) => setTimeout(resolver, ms));

// Después de un corte se vuelve a preguntar unos segundos, por si solo fue un parpadeo. Regresa lo que diga
// pregunta(), o undefined si la central no contestó en ese tiempo.
async function insistir(pregunta) {
  const limite = Date.now() + ESPERA_ACLARAR_MS;
  for (let espera = 300; ; espera = Math.min(espera * 2, 1500)) {
    await esperar(espera);
    try {
      return await pregunta();
    } catch (error) {
      if (!error.sinConexion) throw error;
      if (Date.now() + espera > limite) return undefined;
    }
  }
}

// Dos operaciones con la misma clave nunca corren a la vez: la segunda espera a que termine la primera
const enTurno = new Map();
function unoPorUno(clave, operacion) {
  const turno = (enTurno.get(clave) || Promise.resolve()).then(() => operacion(), () => operacion());
  enTurno.set(clave, turno);
  const salir = () => { if (enTurno.get(clave) === turno) enTurno.delete(clave); };
  turno.then(salir, salir);
  return turno;
}

// Qué hora es en la central (en milisegundos). Si no ha contestado desde que se abrió el programa, la de aquí.
const horaCentral = () => Date.now() + (reloj.diferencia || 0);
const horaCentralConocida = () => reloj.diferencia !== null;

// La hora de la central con 6 decimales: los 3 últimos son al azar (las demás escrituras solo usan 3). Lo que se
// guarda con ella se puede buscar después, para saber si entró.
function marcaUnica() {
  const azar = String(1 + Math.floor(Math.random() * 999)).padStart(3, '0');
  return new Date(horaCentral()).toISOString().replace('Z', `${azar}Z`);
}

// '...:05.1234+00:00' (como contesta la central) y '...:05.123400Z' (como se manda) son la misma fecha
function mismaFecha(a, b) {
  const partes = (texto) => {
    const [, entera, fraccion = '', zona = 'Z'] = String(texto || '').match(/^(.*?:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)?$/) || [];
    return entera ? `${Date.parse(entera + zona)}.${fraccion.padEnd(6, '0').slice(0, 6)}` : null;
  };
  return partes(a) !== null && partes(a) === partes(b);
}

// disponible: si la última respuesta de la central llegó bien (null sin Supabase)
function estadoCentral() {
  const falla = estado.falla || estado.fallaEscritura;
  return {
    modo: modoCentral() ? 'central' : 'local',
    disponible: modoCentral() ? !estado.falla : null,
    falla: falla ? {
      tipo: falla.tipo,
      titulo: estado.falla ? FALLAS[falla.tipo].titulo : 'La central no guarda los cambios',
      causa: FALLAS[falla.tipo].causa,
    } : null,
    ultimo_error: falla ? falla.detalle : '',
    ultima_respuesta: estado.ultimaRespuesta,
  };
}

// Responde un error de la app con el estado HTTP adecuado
function responderError(res, error, mensajePorDefecto = 'Error interno del servidor') {
  if (error instanceof ErrorApp) {
    return res.status(error.status).json({ error: error.message, codigo: error.codigo || undefined, ...(error.datos || {}) });
  }
  console.error(error);
  return res.status(500).json({ error: mensajePorDefecto });
}

// Envuelve un manejador async de Express para que sus errores no se pierdan
function manejar(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch((error) => {
      if (res.headersSent) return next(error);
      responderError(res, error);
    });
  };
}

module.exports = {
  ESPERA_TRAS_CAIDA_MS,
  ErrorApp,
  modoCentral,
  centralDisponible,
  marcarCaida,
  marcarDisponible,
  consultar,
  leer,
  sinConexion,
  sb,
  insistir,
  unoPorUno,
  horaCentral,
  horaCentralConocida,
  marcaUnica,
  mismaFecha,
  estadoCentral,
  responderError,
  manejar,
};
