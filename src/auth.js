const crypto = require('crypto');
const express = require('express');
const db = require('./db');
const { hashPassword, verifyPassword } = require('./passwords');
const { modoCentral, centralDisponible, consultar, leer, sb } = require('./central');

const router = express.Router();

// La sesión vence tras 12 horas sin usarse; mientras se use, se renueva sola
const DURACION_SESION_HORAS = 12;
const VIGENTE = `COALESCE(ultimo_uso, creada) >= datetime('now', 'localtime', '-${DURACION_SESION_HORAS} hours')`;
const MAX_INTENTOS = 5;
const BLOQUEO_MS = 5 * 60 * 1000;
const intentosFallidos = new Map(); // usuario -> { n, hasta }

function leerToken(req) {
  const cookies = req.headers.cookie || '';
  const par = cookies.split(';').map((c) => c.trim()).find((c) => c.startsWith('sesion='));
  return par ? par.slice('sesion='.length) : null;
}

// Por HTTPS (celular por el túnel) la cookie solo viaja cifrada
function cookieSesion(token, req) {
  return `sesion=${token}; HttpOnly; Path=/; Max-Age=${DURACION_SESION_HORAS * 3600}; SameSite=Lax${req && req.secure ? '; Secure' : ''}`;
}

function usuarioDeSesion(req) {
  const token = leerToken(req);
  if (!token) return null;
  return db
    .prepare(
      `SELECT u.id, u.nombre, u.usuario, u.rol, u.sucursal_id, s.nombre AS sucursal, s.es_central,
              CASE WHEN u.jefe = 1 AND u.rol = 'admin' AND s.es_central = 1 THEN 1 ELSE 0 END AS jefe,
              COALESCE(se.ultimo_uso, se.creada) AS ultimo_uso
       FROM sesiones se
       JOIN usuarios u ON u.id = se.usuario_id
       JOIN sucursales s ON s.id = u.sucursal_id
       WHERE se.token = ? AND u.activo = 1
         AND ${VIGENTE}`
    )
    .get(token);
}

function requiereSesion(req, res, next) {
  const usuario = usuarioDeSesion(req);
  const token = leerToken(req);
  if (!usuario) {
    return res.status(401).json(cerradas.has(token)
      ? { error: 'Tu cuenta cambió o se dio de baja', codigo: 'CUENTA_CAMBIO' } : { error: 'Sesión no válida' });
  }
  // Renovar la sesión (como mucho una vez cada 5 minutos)
  const minutos = (Date.now() - new Date(usuario.ultimo_uso.replace(' ', 'T')).getTime()) / 60000;
  if (!(minutos < 5)) {
    db.prepare("UPDATE sesiones SET ultimo_uso = datetime('now', 'localtime') WHERE token = ?").run(token);
    res.setHeader('Set-Cookie', cookieSesion(token, req));
  }
  delete usuario.ultimo_uso;
  req.usuario = usuario;
  req.sesionToken = token;
  next();
}

function requiereAdmin(req, res, next) {
  if (req.usuario.rol !== 'admin' || req.usuario.es_central !== 1) {
    return res.status(403).json({ error: 'Solo el administrador de la sucursal central puede administrar usuarios y sucursales' });
  }
  next();
}

async function guardarUsuarioLocal(usuario) {
  const sucursal = db.prepare('SELECT id FROM sucursales WHERE id = ?').get(usuario.sucursal_id);
  if (!sucursal) {
    const { data } = await consultar(sb().from('sucursales').select('*').eq('id', usuario.sucursal_id).limit(1));
    const central = data && data[0];
    if (!central) throw new Error('La sucursal del usuario no existe');
    db.prepare(
      `INSERT INTO sucursales (id, nombre, direccion, telefono, rfc, es_central, activa)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET nombre = excluded.nombre, direccion = excluded.direccion,
         telefono = excluded.telefono, rfc = excluded.rfc, es_central = excluded.es_central, activa = excluded.activa`
    ).run(central.id, central.nombre, central.direccion || '', central.telefono || '', central.rfc || '',
      central.es_central ? 1 : 0, central.activa === false ? 0 : 1);
  }
  db.transaction(() => {
    // Otro registro local con el mismo nombre de usuario (copia vieja): se aparta para no chocar
    db.prepare(
      "UPDATE usuarios SET usuario = usuario || '#' || id, activo = 0 WHERE usuario = ? AND id <> ?"
    ).run(usuario.usuario, usuario.id);
    db.prepare(
      `INSERT INTO usuarios (id, nombre, usuario, password_hash, rol, sucursal_id, activo, jefe)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET nombre = excluded.nombre, usuario = excluded.usuario,
         password_hash = excluded.password_hash, rol = excluded.rol, sucursal_id = excluded.sucursal_id,
         activo = excluded.activo, jefe = excluded.jefe`
    ).run(usuario.id, usuario.nombre, usuario.usuario, usuario.password_hash, usuario.rol === 'admin' ? 'admin' : 'cajero',
      usuario.sucursal_id, usuario.activo === false ? 0 : 1, usuario.jefe === true || usuario.jefe === 1 ? 1 : 0);
  })();
}

// ---------- Cuentas que cambian en la central ----------
// Lo que se le cambia a una cuenta (baja, contraseña, permisos, sucursal) tiene que llegar a las computadoras donde
// esa persona ya tenía la sesión abierta, o la copia de su contraseña para entrar sin internet. Las que tienen la
// sesión abierta se revisan cada minuto; todas las demás, cada diez.
const REVISAR_CADA_MS = Number(process.env.FARMACIA_CUENTAS_MS) || 60000;
const cerradas = new Map(); // sesión que se cerró por eso -> cuándo (para decirle por qué)
let revisadasTodas = 0;

function cerrarSesiones(usuarioId, { menos = '' } = {}) {
  const abiertas = db.prepare('SELECT token FROM sesiones WHERE usuario_id = ? AND token <> ?').all(usuarioId, menos);
  for (const { token } of abiertas) cerradas.set(token, Date.now());
  db.prepare('DELETE FROM sesiones WHERE usuario_id = ? AND token <> ?').run(usuarioId, menos);
}

async function revisarCuentas({ todas = false } = {}) {
  if (!modoCentral() || !centralDisponible()) return;
  const ids = db.prepare(
    `SELECT id FROM usuarios WHERE activo = 1 ${todas ? '' : `AND id IN (SELECT usuario_id FROM sesiones WHERE ${VIGENTE})`}`
  ).all().map((u) => u.id);
  if (ids.length) {
    const { data } = await consultar(sb().from('usuarios_central').select('*').in('id', ids));
    if (!data || !data.length) return; // ni una sola: anda mal la consulta, no las cuentas
    for (const id of ids) {
      const local = db.prepare('SELECT * FROM usuarios WHERE id = ? AND activo = 1').get(id);
      if (!local) continue;
      const central = data.find((u) => Number(u.id) === id);
      if (!central || central.activo === false) {
        db.prepare('UPDATE usuarios SET activo = 0 WHERE id = ?').run(id);
        cerrarSesiones(id);
        continue;
      }
      const vuelveAEntrar = central.password_hash !== local.password_hash || Number(central.sucursal_id) !== local.sucursal_id
        || (central.rol === 'admin') !== (local.rol === 'admin') || Boolean(central.jefe) !== Boolean(local.jefe);
      if (!vuelveAEntrar && central.nombre === local.nombre && central.usuario === local.usuario) continue;
      await guardarUsuarioLocal(central);
      if (vuelveAEntrar) cerrarSesiones(id);
    }
  }
  if (todas) revisadasTodas = Date.now();
}

function iniciar() {
  if (!modoCentral()) return;
  const revisar = () => {
    for (const [token, cuando] of cerradas) if (Date.now() - cuando > 86400000) cerradas.delete(token);
    revisarCuentas({ todas: Date.now() - revisadasTodas > 10 * REVISAR_CADA_MS }).catch((error) => {
      if (!error.sinConexion) console.error('No se pudieron revisar las cuentas en la central:', error.message);
    });
  };
  revisar();
  setInterval(revisar, REVISAR_CADA_MS).unref();
}

function verificarPasswordCompatible(password, almacenada) {
  if (!almacenada) return false;
  if (almacenada.includes(':')) return verifyPassword(password, almacenada);
  return almacenada === password;
}

// Lo que la central sabe del usuario (null: no existe allá). undefined: no contestó y toca usar la copia local.
async function usuarioDeLaCentral(nombre) {
  try {
    // select('*'): así entra aunque la central todavía no tenga columnas nuevas (como "jefe")
    const { data } = await leer(sb().from('usuarios_central').select('*').eq('usuario', nombre).limit(1));
    return (data && data[0]) || null;
  } catch (error) {
    if (!error.sinConexion) console.error('No se pudo consultar el login central:', error.message);
    return undefined;
  }
}

function registrarFallo(nombre) {
  const actual = intentosFallidos.get(nombre) || { n: 0, hasta: 0 };
  actual.n += 1;
  if (actual.n >= MAX_INTENTOS) {
    actual.hasta = Date.now() + BLOQUEO_MS;
    actual.n = 0;
  }
  intentosFallidos.set(nombre, actual);
}

router.post('/login', async (req, res) => {
  try {
    const { usuario, password } = req.body || {};
    const nombreUsuario = String(usuario || '').trim().toLowerCase();
    const clave = String(password || '');
    if (!nombreUsuario || !clave) return res.status(400).json({ error: 'Escribe tu usuario y contraseña' });

    const bloqueo = intentosFallidos.get(nombreUsuario);
    if (bloqueo && bloqueo.hasta > Date.now()) {
      const minutos = Math.ceil((bloqueo.hasta - Date.now()) / 60000);
      return res.status(429).json({ error: `Demasiados intentos fallidos. Espera ${minutos} minuto(s) e intenta de nuevo.` });
    }

    let fila = null;
    // Sin conexión con la central (o sin Supabase): se usa la copia local del usuario
    const entrarConLaCopia = () => {
      const local = db.prepare('SELECT * FROM usuarios WHERE usuario = ? AND activo = 1').get(nombreUsuario);
      if (local && verifyPassword(clave, local.password_hash)) fila = local;
    };
    const contestaba = centralDisponible();
    if (!contestaba) entrarConLaCopia();
    if (!fila && modoCentral()) {
      const remoto = await usuarioDeLaCentral(nombreUsuario);
      if (remoto === undefined) {
        if (contestaba) entrarConLaCopia();
      } else if (!remoto || remoto.activo === false) {
        // La central respondió: ella decide (un usuario dado de baja ya no entra en ninguna computadora)
        db.prepare('UPDATE usuarios SET activo = 0 WHERE usuario = ?').run(nombreUsuario);
      } else if (remoto.password_hash && verificarPasswordCompatible(clave, remoto.password_hash)) {
        if (!remoto.password_hash.includes(':')) {
          const passwordHash = hashPassword(clave);
          await consultar(sb().from('usuarios_central').update({ password_hash: passwordHash }).eq('id', remoto.id))
            .then(() => { remoto.password_hash = passwordHash; }, () => {});
        }
        await guardarUsuarioLocal(remoto);
        fila = db.prepare('SELECT * FROM usuarios WHERE id = ? AND activo = 1').get(remoto.id);
      }
    }
    if (!fila) {
      registrarFallo(nombreUsuario);
      return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
    }
    intentosFallidos.delete(nombreUsuario);
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare("INSERT INTO sesiones (token, usuario_id, ultimo_uso) VALUES (?, ?, datetime('now', 'localtime'))").run(token, fila.id);
    // Limpieza de sesiones viejas
    db.prepare("DELETE FROM sesiones WHERE COALESCE(ultimo_uso, creada) < datetime('now', 'localtime', '-7 days')").run();
    res.setHeader('Set-Cookie', cookieSesion(token, req));
    res.json({ ok: true });
  } catch (error) {
    console.error('Error en el inicio de sesión:', error);
    res.status(500).json({ error: 'No se pudo iniciar sesión. Intenta de nuevo.' });
  }
});

router.post('/logout', (req, res) => {
  const token = leerToken(req);
  if (token) db.prepare('DELETE FROM sesiones WHERE token = ?').run(token);
  res.setHeader('Set-Cookie', 'sesion=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax');
  res.json({ ok: true });
});

router.get('/yo', requiereSesion, (req, res) => {
  res.json({ ...req.usuario, modo: modoCentral() ? 'central' : 'local' });
});

module.exports = { router, requiereSesion, requiereAdmin, cerrarSesiones, iniciar };
