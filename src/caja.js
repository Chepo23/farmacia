// Apertura de caja (turno): fondo inicial y tipo de cambio del día.
const db = require('./db');

// Un turno pasa a ser "de otro día" cuando ya cambió la fecha y lleva al menos 10 horas abierto (así el
// que cierra después de la medianoche no se parte en dos). Si se decidió seguirlo, cuenta desde entonces.
const HORAS_TURNO = 10;

function venceTurno(apertura) {
  const inicio = new Date(String(apertura.continuado || apertura.fecha).replace(' ', 'T'));
  const medianoche = new Date(inicio.getFullYear(), inicio.getMonth(), inicio.getDate() + 1);
  return Math.max(medianoche.getTime(), inicio.getTime() + HORAS_TURNO * 3600000);
}

// Más dinero que eso en la caja, en un precio o en una venta es un código de barras que se escaneó en ese campo
// (y la central no guarda números de ese tamaño: nada de lo que siguiera se podría subir)
const MONTO_MAXIMO = 1000000;

const esDeOtroDia = (apertura) => Date.now() >= venceTurno(apertura);
const conVencimiento = (apertura) => ({ ...apertura, vence: venceTurno(apertura) });

// Última apertura de la sucursal que aún no tiene corte (el turno abierto)
function aperturaActual(sucursalId) {
  return db
    .prepare('SELECT * FROM aperturas_caja WHERE sucursal_id = ? AND corte_id IS NULL ORDER BY id DESC LIMIT 1')
    .get(sucursalId);
}

function aperturaDeSesion(token) {
  return db
    .prepare('SELECT a.* FROM sesiones se JOIN aperturas_caja a ON a.id = se.apertura_id WHERE se.token = ?')
    .get(token);
}

// Apertura con la que trabaja esta sesión. Si la de la sesión ya se cerró con un corte o es de otro día, o
// la sesión es nueva, se une al turno abierto de la sucursal cuando ese turno es el de hoy.
function aperturaVigente(token, sucursalId) {
  const ultima = aperturaDeSesion(token);
  const propia = ultima && !ultima.corte_id ? ultima : null;
  if (propia && !esDeOtroDia(propia)) return propia;
  const abierta = aperturaActual(sucursalId);
  if (abierta && !esDeOtroDia(abierta)) {
    db.prepare('UPDATE sesiones SET apertura_id = ? WHERE token = ?').run(abierta.id, token);
    return abierta;
  }
  return propia;
}

// El turno de otro día que se quedó sin corte: sigue abierto y tiene ventas, abonos o movimientos de
// efectivo. Si encima se abriera otra caja, el corte sumaría lo de los dos turnos con el fondo del último
// y saldría un faltante que no existe.
function turnoSinCorte(sucursalId) {
  const abierta = aperturaActual(sucursalId);
  if (!abierta || !esDeOtroDia(abierta)) return null;
  const hecho = db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM ventas WHERE sucursal_id = @suc AND corte_id IS NULL AND cancelada = 0 AND devolucion_de IS NULL) AS num_ventas,
              (SELECT COUNT(*) FROM ventas WHERE sucursal_id = @suc AND corte_id IS NULL AND devolucion_de IS NOT NULL) AS num_devoluciones,
              (SELECT COALESCE(SUM(total), 0) FROM ventas WHERE sucursal_id = @suc AND corte_id IS NULL AND cancelada = 0) AS total_vendido,
              (SELECT COUNT(*) FROM abonos WHERE sucursal_id = @suc AND corte_id IS NULL AND cancelado = 0) AS num_abonos,
              (SELECT COUNT(*) FROM movimientos_caja WHERE sucursal_id = @suc AND corte_id IS NULL) AS num_movimientos`
    )
    .get({ suc: sucursalId });
  if (!hecho.num_ventas && !hecho.num_devoluciones && !hecho.num_abonos && !hecho.num_movimientos) return null;
  const usuario = db.prepare('SELECT nombre FROM usuarios WHERE id = ?').get(abierta.usuario_id);
  return {
    id: abierta.id, fecha: abierta.fecha, usuario: usuario ? usuario.nombre : '',
    fondo_caja: Number(abierta.fondo_caja) || 0, tipo_cambio: Number(abierta.tipo_cambio) || 0,
    ...hecho, total_vendido: Math.round(hecho.total_vendido * 100) / 100,
  };
}

// Lo que la pantalla necesita saber: el turno con el que se cobra y, si es de otro día y falta su corte, sus
// datos para preguntar qué hacer. Uno de otro día en el que no se cobró nada no cuenta: se abre el de hoy.
function turnoDeLaSesion(token, sucursalId) {
  const vigente = aperturaVigente(token, sucursalId);
  const sinCorte = turnoSinCorte(sucursalId);
  const sirve = vigente && (sinCorte || !esDeOtroDia(vigente));
  return { apertura: sirve ? conVencimiento(vigente) : null, sin_corte: sinCorte };
}

// El tipo de cambio se compara con el de la apertura anterior: así 185 en vez de 18.50 no pasa sin preguntar.
// Regresa la pregunta, o '' si no hay nada raro. menos: la apertura que se está corrigiendo.
function dudaTipoCambio(tipoCambio, sucursalId, { menos = 0 } = {}) {
  const anterior = db
    .prepare('SELECT tipo_cambio FROM aperturas_caja WHERE sucursal_id = ? AND id <> ? AND tipo_cambio > 0 ORDER BY id DESC LIMIT 1')
    .get(sucursalId, menos)?.tipo_cambio;
  if (anterior ? tipoCambio <= anterior * 1.2 && tipoCambio >= anterior / 1.2 : tipoCambio >= 10 && tipoCambio <= 30) return '';
  return anterior
    ? `La última vez el dólar estaba a $${Number(anterior).toFixed(2)} y ahora escribiste $${tipoCambio.toFixed(2)}. ¿Está bien?`
    : `Escribiste que el dólar está a $${tipoCambio.toFixed(2)}. ¿Está bien?`;
}

module.exports = { MONTO_MAXIMO, dudaTipoCambio, aperturaActual, aperturaDeSesion, aperturaVigente, turnoDeLaSesion, turnoSinCorte, conVencimiento };
