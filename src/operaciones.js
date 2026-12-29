// Que nada de lo que manda un celular se guarde dos veces. Con mala señal la petición puede llegar y la respuesta no: el
// celular no sabe si se guardó, y al repetirla se duplicaban la entrada, el conteo o la cotización. Por eso cada una trae
// una clave propia (operacion) que se aparta antes de hacerla: si llega otra vez se contesta lo mismo sin repetirla, y el
// celular puede preguntar en qué quedó. Son las mismas reglas de la función "movil" de Supabase (manejador.mjs).
const db = require('./db');

const sql = {
  apartar: db.prepare('INSERT INTO operaciones_celular (clave, estado, ruta) VALUES (?, ?, ?) ON CONFLICT(clave) DO NOTHING'),
  leer: db.prepare('SELECT estado, respuesta FROM operaciones_celular WHERE clave = ?'),
  hecha: db.prepare("UPDATE operaciones_celular SET estado = 'hecho', respuesta = ? WHERE clave = ?"),
  soltar: db.prepare('DELETE FROM operaciones_celular WHERE clave = ?'),
  anular: db.prepare(`INSERT INTO operaciones_celular (clave, estado, respuesta) VALUES (?, 'anulada', ?)
    ON CONFLICT(clave) DO UPDATE SET estado = 'anulada', respuesta = excluded.respuesta`),
  inciertas: db.prepare("SELECT clave FROM operaciones_celular WHERE estado = 'incierto' AND ruta = ?"),
};

// Lo que estaba en proceso cuando se cerró el programa se quedó a la mitad
db.exec(`UPDATE operaciones_celular SET estado = 'incierto' WHERE estado = 'proceso';
  DELETE FROM operaciones_celular WHERE creado < datetime('now', 'localtime', '-7 days')`);

const esClave = (texto) => /^[\w-]{16,64}$/.test(String(texto || ''));

// Regresa null si era nueva; si no, { estado, respuesta }: 'hecho', 'proceso', 'incierto' (se quedó a la mitad) o 'anulada'
function apartar(clave, estado, ruta = null) {
  if (sql.apartar.run(clave, estado, ruta).changes) return null;
  return leer(clave);
}

function leer(clave) {
  const previa = sql.leer.get(clave);
  if (!previa) return null;
  return { estado: previa.estado, ...(previa.respuesta ? { respuesta: JSON.parse(previa.respuesta) } : {}) };
}

// "POST /api/ventas": lo que se hace con la clave (al arrancar se resuelve lo que se quedó a medias de cada ruta)
const rutaDe = (req) => `${req.method} ${req.baseUrl || ''}${req.path}`.replace(/\/+$/, '');

function unaVez(req, res, next) {
  const clave = req.method !== 'GET' && req.body?.operacion;
  if (!clave) return next();
  if (!esClave(clave)) return res.status(400).json({ error: 'La solicitud no es válida' });
  const previa = apartar(clave, 'proceso', rutaDe(req));
  if (previa?.estado === 'hecho') return res.json({ ...previa.respuesta, repetida: true });
  if (previa?.estado === 'anulada') return res.status(409).json({ error: 'Se cortó la señal y no se guardó. Inténtalo otra vez.', codigo: 'ANULADA' });
  if (previa) return res.status(409).json({ error: 'Todavía se está guardando; espera un momento.', codigo: 'EN_PROCESO' });
  const responder = res.json.bind(res);
  res.json = (cuerpo) => {
    if (res.statusCode < 400) {
      const { existencias: _e, renglones: _r, ...resumen } = cuerpo; // las listas largas no le hacen falta al celular
      sql.hecha.run(JSON.stringify(resumen), clave);
    } else sql.soltar.run(clave); // no se guardó nada: se puede repetir
    return responder(cuerpo);
  };
  return next();
}

// ¿En qué quedó lo que mandó el celular y no supo si llegó? Si no había llegado queda anulada: aunque llegue tarde ya no se
// guarda, así el celular la puede mandar de nuevo.
function consultar(req, res) {
  if (!esClave(req.body?.clave)) return res.status(400).json({ error: 'La solicitud no es válida' });
  return res.json(apartar(req.body.clave, 'anulada') || { estado: 'anulada' });
}

// Para resolver al arrancar lo que se quedó a medias (src/a-medias.js)
const cobros = {
  inciertas: (ruta) => sql.inciertas.all(ruta).map((f) => f.clave),
  hecha: (clave, respuesta) => sql.hecha.run(JSON.stringify(respuesta), clave),
  // No se guardó (o se deshizo): si la piden otra vez se contesta ANULADA; respuesta dice qué se deshizo
  anular: (clave, respuesta = null) => sql.anular.run(clave, respuesta ? JSON.stringify(respuesta) : null),
  olvidar: (clave) => sql.soltar.run(clave),
  leer,
};

module.exports = { unaVez, consultar, esClave, cobros };
