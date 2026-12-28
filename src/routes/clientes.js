// Clientes con crédito (fiado): compras a crédito, abonos y estado de cuenta.
// Las ventas canceladas no cuentan en el saldo.
const express = require('express');
const db = require('../db');
const bitacora = require('../bitacora');
const { aperturaVigente, aperturaActual } = require('../caja');
const { resumenPendiente } = require('./cortes');

const router = express.Router();

const redondear = (n) => Math.round((Number(n) || 0) * 100) / 100;

const consultaSaldo = `
  ROUND(COALESCE((SELECT SUM(total) FROM ventas v
                  WHERE v.cliente_id = c.id AND v.forma_pago = 'credito' AND v.cancelada = 0), 0)
      - COALESCE((SELECT SUM(monto) FROM abonos a WHERE a.cliente_id = c.id AND a.cancelado = 0), 0), 2) AS saldo`;

function saldoDe(clienteId) {
  return db.prepare(`SELECT ${consultaSaldo} FROM clientes c WHERE c.id = ?`).get(clienteId)?.saldo ?? 0;
}

function validarCliente(body) {
  const nombre = String(body?.nombre || '').trim();
  if (!nombre) return { error: 'El nombre es obligatorio' };
  if (nombre.length > 120) return { error: 'El nombre es demasiado largo' };
  const limite = body.limite_credito === '' || body.limite_credito == null ? 0 : Number(body.limite_credito);
  if (!Number.isFinite(limite) || limite < 0) return { error: 'El límite de crédito no es válido' };
  return {
    nombre,
    telefono: String(body.telefono || '').trim().slice(0, 40),
    limite_credito: redondear(limite),
    notas: String(body.notas || '').trim().slice(0, 500),
    credito_autorizado: body.credito_autorizado ? 1 : 0,
  };
}

// El crédito (autorizarlo y su límite) lo decide un administrador o el jefe; lo demás del cliente, cualquiera
const esAdministrador = (usuario) => usuario.rol === 'admin';
const SOLO_ADMIN = { error: 'El crédito de un cliente lo autoriza un administrador', codigo: 'SOLO_ADMIN' };
const textoCredito = (c) => (!c.credito_autorizado ? 'sin crédito'
  : c.limite_credito > 0 ? `crédito hasta $${Number(c.limite_credito).toFixed(2)}` : 'crédito sin límite');

// Queda en el registro de cambios. Dar crédito, subirlo o quitarle el límite le avisa al jefe.
function registrarCredito(req, id, nombre, antes, ahora) {
  if (textoCredito(antes) === textoCredito(ahora)) return;
  const tope = (c) => (!c.credito_autorizado ? 0 : c.limite_credito > 0 ? c.limite_credito : Infinity);
  bitacora.registrar({
    usuario: req.usuario, tipo: 'credito_cliente',
    descripcion: `${nombre}: ${textoCredito(antes)} → ${textoCredito(ahora)}`,
    detalle: { cliente_id: Number(id), autorizado: ahora.credito_autorizado, limite: ahora.limite_credito },
    alerta: tope(ahora) > tope(antes),
  });
}

router.get('/', (req, res) => {
  const q = `%${String(req.query.q || '').trim()}%`;
  const clientes = db
    .prepare(
      `SELECT c.id, c.nombre, c.telefono, c.limite_credito, c.notas, c.credito_autorizado, c.sucursal_id,
              s.nombre AS sucursal, ${consultaSaldo},
              (SELECT MAX(fecha) FROM abonos a WHERE a.cliente_id = c.id AND a.cancelado = 0) AS ultimo_abono,
              (SELECT COUNT(*) FROM prestamos p WHERE p.cliente_id = c.id AND EXISTS (
                 SELECT 1 FROM prestamo_detalle d WHERE d.prestamo_id = p.id AND d.cantidad - d.devuelto - d.cobrado > 0.0005)) AS prestamos_pendientes
       FROM clientes c JOIN sucursales s ON s.id = c.sucursal_id
       WHERE c.activo = 1 AND (c.nombre LIKE ? OR c.telefono LIKE ?)
       ORDER BY c.nombre LIMIT 300`
    )
    .all(q, q)
    .map((c) => ({
      ...c,
      credito_disponible: c.limite_credito > 0 ? redondear(Math.max(c.limite_credito - c.saldo, 0)) : null,
    }));
  res.json(clientes);
});

router.post('/', (req, res) => {
  const datos = validarCliente(req.body);
  if (datos.error) return res.status(400).json({ error: datos.error });
  if (!esAdministrador(req.usuario)) {
    if (datos.credito_autorizado || datos.limite_credito > 0) return res.status(403).json(SOLO_ADMIN);
  }
  const info = db
    .prepare(
      `INSERT INTO clientes (nombre, telefono, limite_credito, notas, credito_autorizado, sucursal_id)
       VALUES (@nombre, @telefono, @limite_credito, @notas, @credito_autorizado, @sucursal_id)`
    )
    .run({ ...datos, sucursal_id: req.usuario.sucursal_id });
  registrarCredito(req, info.lastInsertRowid, datos.nombre, { credito_autorizado: 0, limite_credito: 0 }, datos);
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.put('/:id', (req, res) => {
  const datos = validarCliente(req.body);
  if (datos.error) return res.status(400).json({ error: datos.error });
  const antes = db.prepare('SELECT nombre, credito_autorizado, limite_credito FROM clientes WHERE id = ? AND activo = 1').get(Number(req.params.id));
  if (!antes) return res.status(404).json({ error: 'Cliente no encontrado' });
  // Lo que no viene se queda como estaba
  if (req.body.credito_autorizado === undefined) datos.credito_autorizado = antes.credito_autorizado;
  if (req.body.limite_credito === undefined) datos.limite_credito = antes.limite_credito;
  if (!esAdministrador(req.usuario)
    && (Boolean(datos.credito_autorizado) !== Boolean(antes.credito_autorizado) || Math.abs(datos.limite_credito - antes.limite_credito) > 0.004)) {
    return res.status(403).json(SOLO_ADMIN);
  }
  db
    .prepare(
      `UPDATE clientes SET nombre = @nombre, telefono = @telefono, limite_credito = @limite_credito,
         notas = @notas, credito_autorizado = @credito_autorizado
       WHERE id = @id AND activo = 1`
    )
    .run({ ...datos, id: Number(req.params.id) });
  registrarCredito(req, req.params.id, datos.nombre, antes, datos);
  res.json({ ok: true });
});

router.delete('/:id', (req, res) => {
  const cliente = db.prepare('SELECT id FROM clientes WHERE id = ? AND activo = 1').get(req.params.id);
  if (!cliente) return res.status(404).json({ error: 'Cliente no encontrado' });
  const saldo = saldoDe(cliente.id);
  if (saldo > 0.005) {
    return res.status(400).json({ error: `El cliente todavía debe $${saldo.toFixed(2)}; no se puede dar de baja` });
  }
  // Con dinero a su favor (abonó y luego se canceló o se devolvió la compra) tampoco: primero se le regresa
  if (saldo < -0.005) {
    return res.status(400).json({
      error: `El cliente tiene $${(-saldo).toFixed(2)} a su favor; no se puede dar de baja. Si se los devuelves, cancela su abono en Estado de cuenta (así salen de la caja en el corte)`,
    });
  }
  const prestamos = db
    .prepare(
      `SELECT DISTINCT p.folio FROM prestamos p JOIN prestamo_detalle d ON d.prestamo_id = p.id
       WHERE p.cliente_id = ? AND d.cantidad - d.devuelto - d.cobrado > 0.0005 ORDER BY p.folio`
    )
    .all(cliente.id)
    .map((p) => `P-${p.folio}`);
  if (prestamos.length) {
    return res.status(400).json({
      error: `El cliente todavía tiene producto prestado (${prestamos.join(', ')}); no se puede dar de baja hasta que lo regrese o lo pague`,
    });
  }
  db.prepare('UPDATE clientes SET activo = 0 WHERE id = ?').run(cliente.id);
  res.json({ ok: true });
});

// Estado de cuenta: compras a crédito y abonos, con el saldo después de cada movimiento
router.get('/:id/estado', (req, res) => {
  const cliente = db
    .prepare(
      `SELECT c.*, s.nombre AS sucursal, ${consultaSaldo}
       FROM clientes c JOIN sucursales s ON s.id = c.sucursal_id
       WHERE c.id = ? AND c.activo = 1`
    )
    .get(req.params.id);
  if (!cliente) return res.status(404).json({ error: 'Cliente no encontrado' });

  const cargos = db
    .prepare(
      `SELECT v.id, v.folio, v.fecha, v.total, v.devolucion_de, s.nombre AS sucursal, u.nombre AS cajero
       FROM ventas v JOIN sucursales s ON s.id = v.sucursal_id JOIN usuarios u ON u.id = v.usuario_id
       WHERE v.cliente_id = ? AND v.forma_pago = 'credito' AND v.cancelada = 0
       ORDER BY v.fecha, v.id`
    )
    .all(cliente.id);
  const buscarPartidas = db.prepare(
    'SELECT descripcion, cantidad, precio_unitario, importe FROM venta_detalle WHERE venta_id = ? ORDER BY id'
  );
  for (const cargo of cargos) cargo.partidas = buscarPartidas.all(cargo.id);

  const abonos = db
    .prepare(
      `SELECT a.id, a.fecha, a.monto, a.nota, a.forma_pago, a.saldo_anterior, a.saldo_nuevo, a.corte_id,
              a.cancelado, a.cancelado_fecha, a.motivo_cancelacion, uc.nombre AS cancelado_por_nombre, u.nombre AS cajero
       FROM abonos a JOIN usuarios u ON u.id = a.usuario_id LEFT JOIN usuarios uc ON uc.id = a.cancelado_por
       WHERE a.cliente_id = ? ORDER BY a.fecha, a.id`
    )
    .all(cliente.id);

  // Movimientos en orden cronológico con saldo acumulado (el mismo instante: primero la compra)
  const orden = { cargo: 0, abono: 1 };
  const conceptoAbono = (a) => {
    const partes = [a.forma_pago === 'tarjeta' ? 'Abono con tarjeta' : 'Abono'];
    if (a.nota) partes.push(a.nota);
    if (a.cancelado) partes.push(`CANCELADO de $${Number(a.monto).toFixed(2)} por ${a.cancelado_por_nombre || ''}: ${a.motivo_cancelacion || ''}`);
    return partes.join(' — ');
  };
  const movimientos = [
    ...cargos.map((v) => ({ fecha: v.fecha, tipo: 'cargo', concepto: `${v.devolucion_de ? 'Devolución' : 'Compra'} folio ${v.folio}`, devolucion: Boolean(v.devolucion_de), folio: v.folio, venta_id: v.id, cargo: v.total, abono: 0, partidas: v.partidas })),
    ...abonos.map((a) => ({ fecha: a.fecha, tipo: 'abono', concepto: conceptoAbono(a), abono_id: a.id, cargo: 0, abono: a.cancelado ? 0 : a.monto,
      cancelado: Boolean(a.cancelado), monto: a.monto, forma_pago: a.forma_pago, en_corte: Boolean(a.corte_id) })),
  ].sort((x, y) => String(x.fecha).localeCompare(String(y.fecha)) || orden[x.tipo] - orden[y.tipo]);
  let saldo = 0;
  for (const m of movimientos) {
    saldo = redondear(saldo + m.cargo - m.abono);
    m.saldo = saldo;
  }

  res.json({
    ...cliente,
    credito_disponible: cliente.limite_credito > 0 ? redondear(Math.max(cliente.limite_credito - cliente.saldo, 0)) : null,
    total_cargos: redondear(cargos.reduce((t, v) => t + v.total, 0)),
    total_abonos: redondear(abonos.reduce((t, a) => t + (a.cancelado ? 0 : a.monto), 0)),
    // Las listas cronológicas más recientes primero, como antes
    cargos: [...cargos].reverse(),
    abonos: [...abonos].reverse(),
    movimientos,
  });
});

function cargarAbono(id) {
  return db
    .prepare(
      `SELECT a.*, c.nombre AS cliente, c.telefono AS cliente_telefono, u.nombre AS cajero, uc.nombre AS cancelado_por_nombre,
              s.nombre AS sucursal, s.direccion, s.telefono
       FROM abonos a
       JOIN clientes c ON c.id = a.cliente_id
       JOIN usuarios u ON u.id = a.usuario_id
       JOIN sucursales s ON s.id = a.sucursal_id
       LEFT JOIN usuarios uc ON uc.id = a.cancelado_por
       WHERE a.id = ?`
    )
    .get(id);
}

router.post('/:id/abonos', (req, res) => {
  const monto = redondear(req.body?.monto);
  if (!(monto > 0)) return res.status(400).json({ error: 'Monto no válido' });
  const formaPago = req.body?.forma_pago === 'tarjeta' ? 'tarjeta' : 'efectivo';
  const cliente = db.prepare('SELECT id FROM clientes WHERE id = ? AND activo = 1').get(req.params.id);
  if (!cliente) return res.status(404).json({ error: 'Cliente no encontrado' });
  if (formaPago === 'efectivo' && !aperturaVigente(req.sesionToken, req.usuario.sucursal_id)) {
    return res.status(400).json({ error: 'Registra la apertura de caja antes de recibir abonos en efectivo' });
  }

  const id = db.transaction(() => {
    const saldoAnterior = saldoDe(cliente.id);
    if (saldoAnterior <= 0.005) throw Object.assign(new Error('El cliente no tiene saldo pendiente'), { status: 400 });
    if (monto > saldoAnterior + 0.005) {
      throw Object.assign(new Error(`El abono es mayor que lo que debe el cliente ($${saldoAnterior.toFixed(2)})`), { status: 400 });
    }
    return db
      .prepare(
        `INSERT INTO abonos (cliente_id, sucursal_id, usuario_id, monto, nota, forma_pago, saldo_anterior, saldo_nuevo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(cliente.id, req.usuario.sucursal_id, req.usuario.id, monto, String(req.body?.nota || '').trim().slice(0, 200),
        formaPago, saldoAnterior, redondear(saldoAnterior - monto)).lastInsertRowid;
  });
  try {
    const abonoId = id();
    res.json({ ok: true, abono: cargarAbono(abonoId) });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    throw error;
  }
});

// Para reimprimir el comprobante de un abono
router.get('/:id/abonos/:abono', (req, res) => {
  const abono = cargarAbono(req.params.abono);
  if (!abono || abono.cliente_id !== Number(req.params.id)) return res.status(404).json({ error: 'Abono no encontrado' });
  res.json(abono);
});

// Cancelar un abono equivocado (solo un administrador, con el motivo). El cliente vuelve a deberlo.
// Si todavía no entra a un corte, deja de contar en el turno. Si ya entró, ese corte no cambia, y con
// devolver_efectivo el dinero que se le regresa al cliente sale de la caja de hoy.
router.post('/:id/abonos/:abono/cancelar', (req, res) => {
  if (!esAdministrador(req.usuario)) return res.status(403).json({ error: 'Solo un administrador puede cancelar un abono', codigo: 'SOLO_ADMIN' });
  const abono = cargarAbono(req.params.abono);
  if (!abono || abono.cliente_id !== Number(req.params.id)) return res.status(404).json({ error: 'Abono no encontrado' });
  // El administrador de la central también puede, en la computadora de cualquier farmacia
  if (abono.sucursal_id !== Number(req.usuario.sucursal_id) && !req.usuario.es_central) {
    return res.status(403).json({ error: 'Ese abono es de otra sucursal' });
  }
  if (abono.cancelado) return res.status(400).json({ error: 'Este abono ya estaba cancelado' });
  const motivo = String(req.body?.motivo || '').trim().slice(0, 300);
  if (!motivo) return res.status(400).json({ error: 'Escribe el motivo de la cancelación' });
  const monto = redondear(abono.monto);
  const sale = Boolean(req.body?.devolver_efectivo) && Boolean(abono.corte_id) && abono.forma_pago !== 'tarjeta';
  if (sale) {
    if (!aperturaActual(abono.sucursal_id)) {
      return res.status(400).json({ error: 'La caja está cerrada: hay que abrirla antes de devolver el dinero', codigo: 'SIN_APERTURA' });
    }
    const disponible = resumenPendiente(abono.sucursal_id).efectivo_esperado;
    if (monto > disponible + 0.005) {
      return res.status(400).json({ error: `No hay tanto efectivo en caja para devolver $${monto.toFixed(2)} (se esperan $${disponible.toFixed(2)})` });
    }
  }
  const hecho = db.transaction(() => {
    const { changes } = db
      .prepare(
        `UPDATE abonos SET cancelado = 1, cancelado_por = ?, cancelado_fecha = datetime('now', 'localtime'), motivo_cancelacion = ?
         WHERE id = ? AND cancelado = 0`
      )
      .run(req.usuario.id, motivo, abono.id);
    if (changes && sale) {
      db.prepare("INSERT INTO movimientos_caja (sucursal_id, usuario_id, tipo, monto, concepto) VALUES (?, ?, 'salida', ?, ?)")
        .run(abono.sucursal_id, req.usuario.id, monto, `Abono cancelado de ${abono.cliente}`.slice(0, 200));
    }
    return changes;
  })();
  if (!hecho) return res.status(400).json({ error: 'Este abono ya estaba cancelado' });
  const saldo = saldoDe(abono.cliente_id);
  bitacora.registrar({
    usuario: req.usuario, sucursal_id: abono.sucursal_id, tipo: 'abono_cancelado',
    descripcion: `${abono.cliente}: abono de $${monto.toFixed(2)} (${abono.forma_pago}) del ${String(abono.fecha).slice(0, 16)}, lo recibió ${abono.cajero}: ${motivo}`
      + `${sale ? ' · el dinero salió de la caja' : ''}. Ahora debe $${saldo.toFixed(2)}`,
    detalle: { abono_id: abono.id, cliente_id: abono.cliente_id, monto, motivo, recibio: abono.usuario_id, en_corte: abono.corte_id || null, efectivo_devuelto: sale ? monto : 0 },
    alerta: true,
  });
  res.json({ ok: true, saldo, efectivo_devuelto: sale ? monto : 0, abono: cargarAbono(abono.id) });
});

module.exports = router;
