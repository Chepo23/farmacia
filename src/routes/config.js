// Datos del negocio para tickets y documentos impresos (nombre, RFC, mensajes, ancho del papel).
// Con la central (Supabase), los datos del ticket y la dirección de la app del celular son los mismos en todas
// las farmacias: viven en la tabla "configuracion" de la central, solo el administrador de la central (o el
// jefe) los cambia y cada computadora guarda una copia (así imprime aunque no haya internet). El ancho del
// papel va con la impresora de cada computadora: lo cambia el administrador de esa farmacia.
// Sin central, o si la central todavía no tiene esa tabla, todo se guarda en esta computadora, como antes.
const express = require('express');
const db = require('../db');
const { modoCentral, centralDisponible, consultar, leer, sb, manejar, ErrorApp } = require('../central');

const router = express.Router();

// Cualquier administrador puede configurar la impresión de su farmacia
function requiereAdministrador(req, res, next) {
  if (req.usuario.rol !== 'admin') return res.status(403).json({ error: 'Solo un administrador puede cambiar la configuración' });
  next();
}

const CAMPOS = {
  negocio_nombre: 'Farmacia San Francisco',
  negocio_rfc: 'RIMA840116U87', // si la farmacia no tiene el suyo (Administración → Sucursales), este
  ticket_encabezado: 'La salud es lo más importante',
  ticket_mensaje: '¡Gracias por su preferencia!',
  ticket_pie: 'Horario: 9 a.m. a 9 p.m. todos los días',
  // Al final del ticket de venta, en lugar de la fecha de impresión (vacío: vuelve la fecha)
  ticket_aviso: 'Facturamos de martes a viernes',
  ticket_ancho: '80',
  // Dirección de la app del celular (https://…pages.dev con la central en Supabase;
  // sin Supabase, la dirección segura de esta computadora). Si está vacía se usa MOVIL_URL del .env
  url_movil: '',
};
// Los que se comparten entre todas las farmacias (todos menos el ancho del papel)
const LOCALES = new Set(['ticket_ancho']);
const COMPARTIDOS = Object.keys(CAMPOS).filter((c) => !LOCALES.has(c));

// Cada cuánto se vuelven a traer de la central (al abrir el programa y luego, como mucho, cada 5 minutos)
const REFRESCO_MS = Number(process.env.FARMACIA_CONFIG_REFRESCO_MS) || 5 * 60 * 1000;
// existe: null = todavía no se sabe; false = la central todavía no tiene la tabla
const central = { traida: 0, existe: null, enCurso: null };

const noExisteLaTabla = (error) => /42P01|PGRST205|does not exist|Could not find the table/i
  .test(`${error.codigo || ''} ${error.message || ''}`);

const esAdminCentral = (u) => u.rol === 'admin' && Number(u.es_central) === 1;
const compartida = () => modoCentral() && central.existe !== false;

const guardarLocal = db.prepare(
  'INSERT INTO sync_config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor'
);
const guardarVarios = db.transaction((valores) => {
  for (const [campo, valor] of Object.entries(valores)) guardarLocal.run(`cfg.${campo}`, valor);
});

function leerConfig() {
  const filas = db.prepare("SELECT clave, valor FROM sync_config WHERE clave LIKE 'cfg.%'").all();
  const guardado = Object.fromEntries(filas.map((f) => [f.clave.slice(4), f.valor]));
  const config = {};
  for (const [campo, porDefecto] of Object.entries(CAMPOS)) config[campo] = guardado[campo] ?? porDefecto;
  if (!config.url_movil) config.url_movil = String(process.env.MOVIL_URL || '').trim().replace(/\/+$/, '');
  return config;
}

// Trae de la central los datos compartidos y los guarda en esta computadora. Si no hay internet se queda
// con los que ya tenía (y vuelve a preguntar en el siguiente refresco).
async function refrescar({ forzar = false } = {}) {
  if (!modoCentral() || !centralDisponible()) return;
  if (!forzar && Date.now() - central.traida < REFRESCO_MS) return;
  if (central.enCurso) return central.enCurso;
  central.enCurso = (async () => {
    try {
      const { data } = await leer(sb().from('configuracion').select('clave,valor').in('clave', COMPARTIDOS));
      const valores = {};
      for (const fila of data || []) if (COMPARTIDOS.includes(fila.clave)) valores[fila.clave] = String(fila.valor ?? '');
      guardarVarios(valores);
      central.existe = true;
    } catch (error) {
      if (noExisteLaTabla(error)) central.existe = false;
    }
    central.traida = Date.now();
  })().finally(() => { central.enCurso = null; });
  return central.enCurso;
}

// Con el número de esta computadora como caja de su farmacia (lo asigna la central al subir las ventas)
function configConCaja() {
  const caja = db.prepare("SELECT valor FROM sync_config WHERE clave = 'caja_central'").get();
  return {
    ...leerConfig(),
    caja_numero: caja ? JSON.parse(caja.valor).numero : null,
    // Si es true, los datos del ticket se cambian solo desde la central y valen para todas las farmacias
    compartida: compartida(),
  };
}

router.get('/', manejar(async (req, res) => {
  await refrescar();
  res.json(configConCaja());
}));

// Revisa y limpia lo que se quiere guardar (solo los campos conocidos que vienen en la petición)
function revisarCambios(cuerpo) {
  const cambios = {};
  for (const campo of Object.keys(CAMPOS)) {
    if (cuerpo[campo] === undefined || cuerpo[campo] === null) continue;
    cambios[campo] = String(cuerpo[campo]).trim().slice(0, 300);
  }
  if (cambios.ticket_ancho !== undefined) {
    const ancho = Number(cambios.ticket_ancho);
    if (!Number.isInteger(ancho) || ancho < 40 || ancho > 120) {
      throw new ErrorApp('El ancho del papel debe ser de 40 a 120 mm (los más comunes: 58 y 80)', { status: 400 });
    }
    cambios.ticket_ancho = String(ancho);
  }
  if (cambios.url_movil !== undefined) {
    cambios.url_movil = cambios.url_movil.replace(/\/+$/, '');
    if (cambios.url_movil && !/^https?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(cambios.url_movil)) {
      throw new ErrorApp('La dirección de la app del celular debe empezar con https:// (por ejemplo https://farmacia-inventario.pages.dev)', { status: 400 });
    }
  }
  return cambios;
}

router.put('/', requiereAdministrador, manejar(async (req, res) => {
  const cambios = revisarCambios(req.body || {});
  const locales = {};
  const compartidos = {};
  for (const [campo, valor] of Object.entries(cambios)) (LOCALES.has(campo) ? locales : compartidos)[campo] = valor;

  if (compartida() && Object.keys(compartidos).length) {
    // Lo que no cambió no cuenta (el formulario manda todos los datos aunque solo se haya tocado el ancho)
    await refrescar();
    const actuales = leerConfig();
    for (const campo of Object.keys(compartidos)) if (compartidos[campo] === actuales[campo]) delete compartidos[campo];
  }

  if (compartida() && Object.keys(compartidos).length) {
    if (!esAdminCentral(req.usuario)) {
      throw new ErrorApp('Los datos del ticket son los mismos en todas las farmacias: solo el administrador de la central los cambia. Aquí puedes cambiar el ancho del papel.', { status: 403, codigo: 'CONFIG_DE_LA_CENTRAL' });
    }
    try {
      const ahora = new Date().toISOString();
      await consultar(sb().from('configuracion').upsert(
        Object.entries(compartidos).map(([clave, valor]) => ({ clave, valor, updated_at: ahora })),
        { onConflict: 'clave' }
      ));
      central.existe = true;
      central.traida = Date.now();
    } catch (error) {
      if (!noExisteLaTabla(error)) {
        if (error.sinConexion) {
          throw new ErrorApp('No se pudieron guardar los datos del ticket: se guardan en la central para todas las farmacias y ahora no hay conexión. Inténtalo cuando vuelva el internet.', { status: 503, codigo: 'SIN_CONEXION' });
        }
        throw error;
      }
      // La central todavía no tiene la tabla: se guardan solo en esta computadora, como antes
      central.existe = false;
    }
  }
  guardarVarios({ ...compartidos, ...locales });
  res.json(configConCaja());
}));

module.exports = router;
module.exports.refrescar = refrescar;
module.exports.leerConfig = leerConfig;
module.exports.COMPARTIDOS = COMPARTIDOS;
