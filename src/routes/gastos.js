// Gastos de esta farmacia (luz, agua, sueldos, limpieza…): los anota cualquier cajero, con la descripción
// que él escriba, y se suben solos a la central para la estadística del jefe (src/subir-ventas.js). Lo que
// se paga con dinero de la caja también sale en el corte como salida de efectivo, para que el corte cuadre.
const express = require('express');
const db = require('../db');
const bitacora = require('../bitacora');
const { aperturaActual } = require('../caja');
const { resumenPendiente } = require('./cortes');
const subirVentas = require('../subir-ventas');

const router = express.Router();

const redondear = (n) => Math.round((Number(n) || 0) * 100) / 100;
const DIAS_ATRAS = 31; // se puede anotar un gasto de hasta un mes atrás
const DIAS_PARA_CANCELAR = 7; // lo que no salió de la caja se puede cancelar una semana

const hoy = () => db.prepare("SELECT date('now', 'localtime') AS dia").get().dia;
const sumarDias = (dia, n) => db.prepare('SELECT date(?, ?) AS dia').get(dia, `${n} days`).dia;
function diaValido(texto) {
  const valor = String(texto || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valor)) return null;
  return db.prepare('SELECT date(?) AS dia').get(valor).dia === valor ? valor : null;
}

// Quién lo puede cancelar y hasta cuándo: quien lo anotó o un administrador; lo de la caja, mientras no
// esté en un corte; lo demás, en los últimos 7 días
function porQueNoSePuedeCancelar(g, usuario) {
  if (g.cancelado) return 'Ese gasto ya estaba cancelado';
  if (Number(g.usuario_id) !== Number(usuario.id) && usuario.rol !== 'admin') return 'Solo quien lo anotó o un administrador lo puede cancelar';
  if (g.forma_pago === 'caja') return g.corte_id ? 'Ya está en un corte de caja: ya no se puede cancelar' : null;
  if (String(g.fecha).slice(0, 10) < sumarDias(hoy(), -DIAS_PARA_CANCELAR)) return `Solo se pueden cancelar los gastos de los últimos ${DIAS_PARA_CANCELAR} días`;
  return null;
}

function cargar(id, sucursalId) {
  return db.prepare(
    `SELECT g.*, m.corte_id FROM gastos g LEFT JOIN movimientos_caja m ON m.id = g.movimiento_caja_id
     WHERE g.id = ? AND g.sucursal_id = ?`
  ).get(id, sucursalId);
}

// Los gastos de esta farmacia en esas fechas (este mes, si no se dice), su total y las descripciones que
// más se usan (para escribirlas siempre igual y que la estadística las junte)
router.get('/', (req, res) => {
  const sucursal = req.usuario.sucursal_id;
  const dia = hoy();
  let hasta = diaValido(req.query.hasta) || dia;
  let desde = diaValido(req.query.desde) || `${dia.slice(0, 8)}01`;
  if (desde > hasta) [desde, hasta] = [hasta, desde];
  const filas = db.prepare(
    `SELECT g.id, g.fecha, g.descripcion, g.monto, g.forma_pago, g.cancelado, g.motivo_cancelacion, g.usuario_id,
            u.nombre AS usuario, cu.nombre AS cancelo, m.corte_id
     FROM gastos g JOIN usuarios u ON u.id = g.usuario_id
     LEFT JOIN usuarios cu ON cu.id = g.cancelado_por
     LEFT JOIN movimientos_caja m ON m.id = g.movimiento_caja_id
     WHERE g.sucursal_id = ? AND date(g.fecha) BETWEEN ? AND ?
     ORDER BY g.fecha DESC, g.id DESC`
  ).all(sucursal, desde, hasta);
  const descripciones = db.prepare(
    `SELECT descripcion FROM gastos WHERE sucursal_id = ? AND cancelado = 0
     GROUP BY lower(descripcion) ORDER BY COUNT(*) DESC, MAX(fecha) DESC LIMIT 40`
  ).all(sucursal).map((d) => d.descripcion);
  res.json({
    desde,
    hasta,
    hoy: dia,
    total: redondear(filas.filter((g) => !g.cancelado).reduce((t, g) => t + g.monto, 0)),
    gastos: filas.map((g) => ({
      id: g.id, fecha: g.fecha, descripcion: g.descripcion, monto: redondear(g.monto), forma_pago: g.forma_pago,
      cancelado: Boolean(g.cancelado), motivo_cancelacion: g.motivo_cancelacion, usuario: g.usuario, cancelo: g.cancelo || '',
      se_puede_cancelar: !porQueNoSePuedeCancelar(g, req.usuario),
    })),
    descripciones,
  });
});

router.post('/', (req, res) => {
  const descripcion = String(req.body?.descripcion || '').trim().replace(/\s+/g, ' ').slice(0, 150);
  const monto = redondear(req.body?.monto);
  const forma = req.body?.forma_pago === 'caja' ? 'caja' : 'aparte';
  const dia = hoy();
  const fecha = req.body?.fecha ? diaValido(req.body.fecha) : dia;
  if (!descripcion) return res.status(400).json({ error: 'Escribe en qué se gastó (por ejemplo: Luz)' });
  if (!(monto > 0) || monto > 1000000) return res.status(400).json({ error: 'Escribe el monto del gasto' });
  if (!fecha) return res.status(400).json({ error: 'La fecha no es válida' });
  if (fecha > dia) return res.status(400).json({ error: 'La fecha no puede ser después de hoy' });
  if (fecha < sumarDias(dia, -DIAS_ATRAS)) return res.status(400).json({ error: 'Solo se pueden anotar gastos del último mes' });
  const sucursal = req.usuario.sucursal_id;
  if (forma === 'caja') {
    if (fecha !== dia) return res.status(400).json({ error: 'Lo que se pagó con dinero de la caja es de hoy (sale en el corte de hoy)' });
    if (!aperturaActual(sucursal)) return res.status(400).json({ error: 'La caja no está abierta: ábrela para pagar con su dinero, o elige "Aparte"' });
    const disponible = resumenPendiente(sucursal).efectivo_esperado;
    if (monto > disponible + 0.005) return res.status(400).json({ error: `No hay tanto efectivo en la caja (se esperan $${disponible.toFixed(2)})` });
  }
  const id = db.transaction(() => {
    const movimiento = forma === 'caja'
      ? db.prepare("INSERT INTO movimientos_caja (sucursal_id, usuario_id, tipo, monto, concepto) VALUES (?, ?, 'salida', ?, ?)")
        .run(sucursal, req.usuario.id, monto, `Gasto: ${descripcion}`).lastInsertRowid
      : null;
    return db.prepare(
      `INSERT INTO gastos (sucursal_id, usuario_id, fecha, descripcion, monto, forma_pago, movimiento_caja_id)
       VALUES (?, ?, COALESCE(?, datetime('now', 'localtime')), ?, ?, ?, ?)`
    ).run(sucursal, req.usuario.id, fecha === dia ? null : `${fecha} 12:00:00`, descripcion, monto, forma, movimiento).lastInsertRowid;
  })();
  bitacora.registrar({
    usuario: req.usuario,
    tipo: 'gasto',
    descripcion: `$${monto.toFixed(2)}: ${descripcion}${forma === 'caja' ? ' (con dinero de la caja)' : ''}${fecha === dia ? '' : ` (del ${fecha})`}`,
    detalle: { gasto_id: Number(id), monto, descripcion, forma_pago: forma, fecha },
  });
  subirVentas.subir().catch(() => {});
  res.json({ ok: true, id: Number(id) });
});

router.post('/:id(\\d+)/cancelar', (req, res) => {
  const g = cargar(Number(req.params.id), req.usuario.sucursal_id);
  if (!g) return res.status(404).json({ error: 'Gasto no encontrado' });
  const motivo = porQueNoSePuedeCancelar(g, req.usuario);
  if (motivo) return res.status(g.cancelado ? 400 : (/Solo quien/.test(motivo) ? 403 : 400)).json({ error: motivo });
  const porque = String(req.body?.motivo || '').trim().slice(0, 200);
  db.transaction(() => {
    // Lo de la caja regresa al efectivo esperado del corte
    if (g.movimiento_caja_id) {
      db.prepare('UPDATE gastos SET movimiento_caja_id = NULL WHERE id = ?').run(g.id);
      db.prepare('DELETE FROM movimientos_caja WHERE id = ? AND corte_id IS NULL').run(g.movimiento_caja_id);
    }
    db.prepare(
      `UPDATE gastos SET cancelado = 1, cancelado_por = ?, cancelado_fecha = datetime('now', 'localtime'),
         motivo_cancelacion = ?, subir = 1 WHERE id = ?`
    ).run(req.usuario.id, porque, g.id);
  })();
  bitacora.registrar({
    usuario: req.usuario,
    tipo: 'gasto_cancelado',
    descripcion: `$${redondear(g.monto).toFixed(2)}: ${g.descripcion}${porque ? ` — ${porque}` : ''}`,
    detalle: { gasto_id: g.id, monto: redondear(g.monto), descripcion: g.descripcion, motivo: porque },
  });
  subirVentas.subir().catch(() => {});
  res.json({ ok: true });
});

module.exports = router;
