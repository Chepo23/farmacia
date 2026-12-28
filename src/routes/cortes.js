// Apertura y corte de caja.
// Efectivo esperado = fondo + ventas en efectivo (y la parte en efectivo de las mixtas)
//   + abonos en efectivo + entradas de efectivo - salidas de efectivo
//   - cambio en pesos entregado en ventas pagadas con dólares.
// Los dólares recibidos se cuentan aparte. Las ventas canceladas no suman.
const express = require('express');
const db = require('../db');
const bitacora = require('../bitacora');
const { manejar, ErrorApp } = require('../central');
const {
  MONTO_MAXIMO, dudaTipoCambio, aperturaActual, aperturaVigente, turnoDeLaSesion, turnoSinCorte, conVencimiento,
} = require('../caja');

const router = express.Router();

const redondear = (n) => Math.round((Number(n) || 0) * 100) / 100;
const enPesos = (n) => `$${redondear(n).toFixed(2)}`;
const enDolares = (n) => `${redondear(n).toFixed(2)} USD`;
const vacio = (valor) => valor === undefined || valor === null || String(valor).trim() === '';

// Dinero escrito a mano en la caja: vacío no es cero, y un código de barras escaneado en ese campo no es dinero
function leerMonto(valor, falta, { codigo = '', escribir = enPesos } = {}) {
  const monto = Number(valor);
  if (vacio(valor) || !Number.isFinite(monto) || monto < 0) throw new ErrorApp(falta, { codigo });
  if (monto > MONTO_MAXIMO) throw new ErrorApp(`${escribir(monto)} no puede ser: ¿se escaneó un producto en ese campo?`, { codigo });
  return redondear(monto);
}

function leerTipoCambio(valor, { sucursalId, confirmado = false, menos = 0 }) {
  const tipoCambio = Number(valor);
  if (vacio(valor) || !Number.isFinite(tipoCambio) || tipoCambio <= 0 || tipoCambio > 1000) {
    throw new ErrorApp('Escribe a cuánto está el dólar, en pesos (por ejemplo, 18.50)', { codigo: 'TIPO_CAMBIO' });
  }
  const duda = confirmado ? '' : dudaTipoCambio(tipoCambio, sucursalId, { menos });
  if (duda) throw new ErrorApp(duda, { status: 409, codigo: 'CONFIRMAR_TIPO_CAMBIO' });
  return tipoCambio;
}

const leerFondo = (valor) => leerMonto(valor, 'Escribe con cuánto dinero abre la caja. Si abre sin dinero, escribe 0', { codigo: 'FONDO' });

// Apertura con la que trabaja la sesión (si la caja ya se abrió hoy, se une a ese turno)
router.get('/apertura', (req, res) => {
  res.json(aperturaVigente(req.sesionToken, req.usuario.sucursal_id) || null);
});

// Lo mismo para la pantalla, más el aviso de que falta el corte de un turno de otro día
router.get('/turno', (req, res) => {
  res.json(turnoDeLaSesion(req.sesionToken, req.usuario.sucursal_id));
});

// Registrar la apertura de caja: fondo y tipo de cambio peso/dólar.
// continuar: seguir con el turno de otro día que se quedó sin corte (mismo fondo, tipo de cambio de hoy).
// confirmado: ya se preguntó y el tipo de cambio sí es ese, aunque sea muy distinto al de la última vez.
router.post('/apertura', manejar(async (req, res) => {
  const sucursalId = req.usuario.sucursal_id;
  const continuar = req.body?.continuar === true;
  const tipoCambioEscrito = () => leerTipoCambio(req.body?.tipo_cambio, { sucursalId, confirmado: req.body?.confirmado === true });

  const pendiente = continuar ? turnoSinCorte(sucursalId) : null;
  if (pendiente) {
    const tipoCambio = tipoCambioEscrito();
    db.transaction(() => {
      db.prepare("UPDATE aperturas_caja SET continuado = datetime('now', 'localtime'), tipo_cambio = ? WHERE id = ?").run(tipoCambio, pendiente.id);
      db.prepare('UPDATE sesiones SET apertura_id = ? WHERE token = ?').run(pendiente.id, req.sesionToken);
    })();
  }

  const turno = turnoDeLaSesion(req.sesionToken, sucursalId);
  if (turno.apertura) return res.json(turno.apertura);
  if (turno.sin_corte) {
    return res.status(409).json({ error: 'Falta el corte de caja del turno anterior: hazlo antes de abrir la caja, o sigue con ese turno', codigo: 'FALTA_CORTE' });
  }
  if (continuar) return res.status(409).json({ error: 'Ese turno ya tiene su corte. Abre la caja.', codigo: 'TURNO_CERRADO' });

  const fondo = leerFondo(req.body?.fondo_caja);
  const tipoCambio = tipoCambioEscrito();
  const id = db.transaction(() => {
    const aperturaId = db
      .prepare('INSERT INTO aperturas_caja (sucursal_id, usuario_id, fondo_caja, tipo_cambio) VALUES (?, ?, ?, ?)')
      .run(sucursalId, req.usuario.id, fondo, tipoCambio).lastInsertRowid;
    db.prepare('UPDATE sesiones SET apertura_id = ? WHERE token = ?').run(aperturaId, req.sesionToken);
    return aperturaId;
  })();
  res.json(conVencimiento(db.prepare('SELECT * FROM aperturas_caja WHERE id = ?').get(id)));
}));

// Corregir el fondo o el tipo de cambio del turno abierto (se escribieron mal al abrir). Lo que ya se cobró en
// dólares se queda como se cobró. El jefe lo ve en el registro de cambios, con lo de antes; si cambió el fondo
// es una alerta, porque cambia el dinero que debe haber en la caja.
router.put('/apertura', manejar(async (req, res) => {
  const sucursalId = req.usuario.sucursal_id;
  const actual = aperturaActual(sucursalId);
  if (!actual) return res.status(400).json({ error: 'La caja no está abierta', codigo: 'SIN_APERTURA' });
  const fondo = leerFondo(req.body?.fondo_caja);
  const tipoCambio = Number(req.body?.tipo_cambio) === Number(actual.tipo_cambio) ? Number(actual.tipo_cambio)
    : leerTipoCambio(req.body?.tipo_cambio, { sucursalId, confirmado: req.body?.confirmado === true, menos: actual.id });
  const cambios = [
    fondo !== redondear(actual.fondo_caja) && `fondo de caja ${enPesos(actual.fondo_caja)} → ${enPesos(fondo)}`,
    tipoCambio !== Number(actual.tipo_cambio) && `tipo de cambio ${enPesos(actual.tipo_cambio)} → ${enPesos(tipoCambio)}`,
  ].filter(Boolean);
  if (cambios.length) {
    db.prepare('UPDATE aperturas_caja SET fondo_caja = ?, tipo_cambio = ? WHERE id = ?').run(fondo, tipoCambio, actual.id);
    bitacora.registrar({
      usuario: req.usuario, tipo: 'apertura_corregida',
      descripcion: `Caja abierta el ${actual.fecha.slice(0, 16)}: ${cambios.join('; ')}`,
      detalle: {
        apertura_id: actual.id, fondo_antes: actual.fondo_caja, fondo, tipo_cambio_antes: actual.tipo_cambio, tipo_cambio: tipoCambio,
      },
      alerta: fondo !== redondear(actual.fondo_caja),
    });
  }
  res.json(conVencimiento(aperturaActual(sucursalId)));
}));

// Ventas por departamento y estadísticas de un grupo de ventas: las de un corte, o las que la
// sucursal tiene pendientes de corte. La utilidad bruta (venta − costo) solo cuenta los artículos
// que tienen costo registrado; lo vendido sin costo se informa aparte para no inflarla.
function estadisticasVentas({ corteId = null, sucursalId = null }) {
  const filtro = corteId ? 'v.corte_id = @corte' : 'v.sucursal_id = @suc AND v.corte_id IS NULL';
  const parametros = { corte: corteId, suc: sucursalId };
  const departamentos = db
    .prepare(
      `SELECT CASE WHEN d.producto_id = 0 THEN 'Artículo común'
                   ELSE COALESCE(NULLIF(TRIM(p.departamento), ''), 'Sin departamento') END AS grupo,
              COALESCE(SUM(d.importe), 0) AS total, COALESCE(SUM(d.cantidad), 0) AS piezas
       FROM venta_detalle d
       JOIN ventas v ON v.id = d.venta_id
       LEFT JOIN productos p ON p.id = d.producto_id
       WHERE ${filtro} AND v.cancelada = 0
       GROUP BY grupo ORDER BY total DESC`
    )
    .all(parametros);
  const renglones = db
    .prepare(
      `SELECT COALESCE(SUM(d.importe), 0) AS vendido,
              COALESCE(SUM(d.cantidad), 0) AS piezas,
              COALESCE(SUM(CASE WHEN d.costo_unitario > 0 THEN d.importe ELSE 0 END), 0) AS vendido_con_costo,
              COALESCE(SUM(CASE WHEN d.costo_unitario > 0 THEN d.costo_unitario * d.cantidad ELSE 0 END), 0) AS costo,
              COALESCE(SUM(CASE WHEN d.costo_unitario > 0 THEN 0 ELSE d.importe END), 0) AS sin_costo,
              COALESCE(SUM(CASE WHEN d.precio_manual = 1 AND d.descuento > 0 THEN d.descuento ELSE 0 END), 0) AS descuentos,
              COUNT(DISTINCT CASE WHEN d.precio_manual = 1 THEN d.venta_id END) AS ventas_precio_especial
       FROM venta_detalle d JOIN ventas v ON v.id = d.venta_id
       WHERE ${filtro} AND v.cancelada = 0`
    )
    .get(parametros);
  const ventas = db
    .prepare(`SELECT COALESCE(SUM(v.devolucion_de IS NULL), 0) AS n, COALESCE(SUM(v.total), 0) AS total, MAX(COALESCE(MAX(v.total), 0), 0) AS mayor FROM ventas v WHERE ${filtro} AND v.cancelada = 0`)
    .get(parametros);
  const masVendidos = db
    .prepare(
      `SELECT d.descripcion, SUM(d.cantidad) AS piezas, SUM(d.importe) AS total
       FROM venta_detalle d JOIN ventas v ON v.id = d.venta_id
       WHERE ${filtro} AND v.cancelada = 0
       GROUP BY d.producto_id, d.descripcion HAVING SUM(d.cantidad) > 0.0005 ORDER BY piezas DESC, total DESC LIMIT 5`
    )
    .all(parametros);
  const utilidad = renglones.vendido_con_costo - renglones.costo;
  return {
    departamentos: departamentos.map((d) => ({ departamento: d.grupo, total: redondear(d.total), piezas: Math.round(d.piezas * 1000) / 1000 })),
    estadisticas: {
      vendido: redondear(renglones.vendido),
      costo: redondear(renglones.costo),
      utilidad_bruta: redondear(utilidad),
      margen: renglones.vendido_con_costo > 0 ? Math.round((utilidad / renglones.vendido_con_costo) * 1000) / 10 : 0,
      vendido_sin_costo: redondear(renglones.sin_costo),
      descuentos: redondear(renglones.descuentos),
      ventas_precio_especial: renglones.ventas_precio_especial,
      ticket_promedio: ventas.n ? redondear(ventas.total / ventas.n) : 0,
      venta_mayor: redondear(ventas.mayor),
      piezas: Math.round(renglones.piezas * 1000) / 1000,
      mas_vendidos: masVendidos.map((m) => ({ ...m, piezas: Math.round(m.piezas * 1000) / 1000, total: redondear(m.total) })),
    },
  };
}

// Todo lo pendiente de corte de una sucursal
function resumenPendiente(sucursalId) {
  // Las devoluciones (ventas en negativo) van aparte: lo vendido se ve completo y luego lo que se devolvió
  const ventas = db
    .prepare(
      `SELECT COUNT(*) AS num_ventas,
         COALESCE(SUM(total), 0) AS total_vendido,
         COALESCE(SUM(CASE WHEN forma_pago = 'efectivo' THEN total
                           WHEN forma_pago = 'mixto' THEN pago_efectivo END), 0) AS efectivo,
         COALESCE(SUM(CASE WHEN forma_pago = 'tarjeta' THEN total
                           WHEN forma_pago = 'mixto' THEN pago_tarjeta END), 0) AS tarjeta,
         COALESCE(SUM(CASE WHEN forma_pago = 'credito' THEN total END), 0) AS credito,
         COALESCE(SUM(CASE WHEN forma_pago = 'dolar' THEN total END), 0) AS dolares,
         COALESCE(SUM(CASE WHEN forma_pago = 'dolar' THEN pago_usd END), 0) AS usd_recibidos,
         COALESCE(SUM(CASE WHEN forma_pago = 'dolar' THEN cambio END), 0) AS cambio_dolares
       FROM ventas WHERE sucursal_id = ? AND corte_id IS NULL AND cancelada = 0 AND devolucion_de IS NULL`
    )
    .get(sucursalId);
  const devoluciones = db
    .prepare(
      `SELECT COUNT(*) AS num, COALESCE(-SUM(total), 0) AS total,
              COALESCE(-SUM(CASE WHEN forma_pago = 'efectivo' THEN total END), 0) AS efectivo
       FROM ventas WHERE sucursal_id = ? AND corte_id IS NULL AND cancelada = 0 AND devolucion_de IS NOT NULL`
    )
    .get(sucursalId);
  const canceladas = db
    .prepare(
      `SELECT COUNT(*) AS num, COALESCE(SUM(total), 0) AS total
       FROM ventas WHERE sucursal_id = ? AND corte_id IS NULL AND cancelada = 1`
    )
    .get(sucursalId);
  const abonos = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN forma_pago = 'tarjeta' THEN 0 ELSE monto END), 0) AS efectivo,
              COALESCE(SUM(CASE WHEN forma_pago = 'tarjeta' THEN monto ELSE 0 END), 0) AS tarjeta,
              COUNT(*) AS num
       FROM abonos WHERE sucursal_id = ? AND corte_id IS NULL AND cancelado = 0`
    )
    .get(sucursalId);
  const caja = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN tipo = 'entrada' THEN monto ELSE 0 END), 0) AS entradas,
              COALESCE(SUM(CASE WHEN tipo = 'salida' THEN monto ELSE 0 END), 0) AS salidas
       FROM movimientos_caja WHERE sucursal_id = ? AND corte_id IS NULL`
    )
    .get(sucursalId);
  const porCajero = db
    .prepare(
      `SELECT u.nombre AS cajero, SUM(v.devolucion_de IS NULL) AS num_ventas, COALESCE(SUM(v.total), 0) AS total
       FROM ventas v JOIN usuarios u ON u.id = v.usuario_id
       WHERE v.sucursal_id = ? AND v.corte_id IS NULL AND v.cancelada = 0
       GROUP BY v.usuario_id ORDER BY total DESC`
    )
    .all(sucursalId);
  const apertura = aperturaActual(sucursalId);
  const fondo = apertura ? Number(apertura.fondo_caja) : 0;
  const efectivoEsperado = fondo + ventas.efectivo + abonos.efectivo + caja.entradas - caja.salidas - ventas.cambio_dolares - devoluciones.efectivo;
  return {
    num_ventas: ventas.num_ventas,
    total_vendido: redondear(ventas.total_vendido - devoluciones.total),
    num_devoluciones: devoluciones.num,
    total_devoluciones: redondear(devoluciones.total),
    devoluciones_efectivo: redondear(devoluciones.efectivo),
    efectivo: redondear(ventas.efectivo),
    tarjeta: redondear(ventas.tarjeta),
    credito: redondear(ventas.credito),
    dolares: redondear(ventas.dolares),
    usd_recibidos: redondear(ventas.usd_recibidos),
    cambio_dolares: redondear(ventas.cambio_dolares),
    abonos: redondear(abonos.efectivo + abonos.tarjeta),
    abonos_efectivo: redondear(abonos.efectivo),
    abonos_tarjeta: redondear(abonos.tarjeta),
    num_abonos: abonos.num,
    entradas_efectivo: redondear(caja.entradas),
    salidas_efectivo: redondear(caja.salidas),
    num_canceladas: canceladas.num,
    total_canceladas: redondear(canceladas.total),
    fondo_caja: redondear(fondo),
    tipo_cambio: apertura ? Number(apertura.tipo_cambio) : 0,
    apertura_fecha: apertura ? apertura.fecha : null,
    efectivo_esperado: redondear(efectivoEsperado),
    por_cajero: porCajero.map((c) => ({ ...c, total: redondear(c.total) })),
    ...estadisticasVentas({ sucursalId }),
  };
}

router.get('/pendiente', (req, res) => {
  res.json(resumenPendiente(req.usuario.sucursal_id));
});

// ---------- Entradas y salidas de efectivo (pago a proveedor, retiro, morralla) ----------
// Las que salen de un gasto o de un abono cancelado no se quitan aquí: se cancela el gasto (o el abono se queda)
const DE_OTRO_LADO = `(EXISTS (SELECT 1 FROM gastos g WHERE g.movimiento_caja_id = m.id) OR m.concepto LIKE 'Abono cancelado de %')`;

router.get('/movimientos', (req, res) => {
  const filas = db
    .prepare(
      `SELECT m.id, m.tipo, m.monto, m.concepto, m.fecha, m.usuario_id, u.nombre AS usuario, ${DE_OTRO_LADO} AS de_otro_lado
       FROM movimientos_caja m JOIN usuarios u ON u.id = m.usuario_id
       WHERE m.sucursal_id = ? AND m.corte_id IS NULL ORDER BY m.id DESC`
    )
    .all(req.usuario.sucursal_id);
  res.json(filas);
});

// Quitar una entrada o salida que se capturó mal (por ejemplo $500 en lugar de $50), mientras no entre en un corte.
// La quita quien la capturó o un administrador, con el motivo; queda en el registro de cambios.
router.post('/movimientos/:id/quitar', (req, res) => {
  const m = db
    .prepare(`SELECT m.*, ${DE_OTRO_LADO} AS de_otro_lado FROM movimientos_caja m WHERE m.id = ? AND m.sucursal_id = ?`)
    .get(Number(req.params.id), req.usuario.sucursal_id);
  if (!m) return res.status(404).json({ error: 'No se encontró esa entrada o salida de efectivo' });
  if (m.corte_id) return res.status(400).json({ error: 'Ya entró en un corte de caja; ya no se puede quitar' });
  if (m.de_otro_lado) {
    return res.status(400).json({ error: m.concepto.startsWith('Abono cancelado')
      ? 'Esta salida es la devolución de un abono cancelado: no se quita aquí'
      : 'Esta salida es de un gasto: cancélalo en Gastos y sale de aquí solo' });
  }
  if (req.usuario.rol !== 'admin' && Number(m.usuario_id) !== Number(req.usuario.id)) {
    return res.status(403).json({ error: 'Solo quien la capturó o un administrador la puede quitar' });
  }
  const motivo = String(req.body?.motivo || '').trim().slice(0, 300);
  if (!motivo) return res.status(400).json({ error: 'Escribe por qué se quita (por ejemplo: se capturó $500 y eran $50)' });
  if (m.tipo === 'entrada') {
    // Sin esa entrada, ¿alcanza el efectivo para lo que ya salió?
    const disponible = resumenPendiente(req.usuario.sucursal_id).efectivo_esperado;
    if (m.monto > disponible + 0.005) {
      return res.status(400).json({ error: `No se puede quitar: sin esa entrada el efectivo esperado quedaría en negativo (se esperan $${disponible.toFixed(2)})` });
    }
  }
  const quitada = db.prepare('DELETE FROM movimientos_caja WHERE id = ? AND corte_id IS NULL').run(m.id).changes;
  if (!quitada) return res.status(400).json({ error: 'Ya entró en un corte de caja; ya no se puede quitar' });
  bitacora.registrar({
    usuario: req.usuario, tipo: 'efectivo_quitado',
    descripcion: `${m.tipo === 'entrada' ? 'Entrada' : 'Salida'} de $${Number(m.monto).toFixed(2)} (${m.concepto}) del ${String(m.fecha).slice(0, 16)}: ${motivo}`,
    detalle: { movimiento_id: Number(m.id), tipo: m.tipo, monto: Number(m.monto), concepto: m.concepto, motivo, capturo: Number(m.usuario_id) },
    alerta: true,
  });
  res.json({ ok: true, resumen: resumenPendiente(req.usuario.sucursal_id) });
});

router.post('/movimientos', manejar(async (req, res) => {
  const tipo = String(req.body?.tipo || '');
  const monto = leerMonto(req.body?.monto, 'Monto no válido');
  const concepto = String(req.body?.concepto || '').trim().slice(0, 200);
  if (!['entrada', 'salida'].includes(tipo)) return res.status(400).json({ error: 'Indica si es entrada o salida de efectivo' });
  if (!(monto > 0)) return res.status(400).json({ error: 'Monto no válido' });
  if (!concepto) return res.status(400).json({ error: 'Escribe el concepto (por ejemplo: pago a proveedor)' });
  if (!aperturaActual(req.usuario.sucursal_id)) return res.status(400).json({ error: 'La caja no tiene apertura' });
  if (tipo === 'salida') {
    const disponible = resumenPendiente(req.usuario.sucursal_id).efectivo_esperado;
    if (monto > disponible + 0.005) {
      return res.status(400).json({ error: `No hay tanto efectivo en caja (se esperan ${disponible.toFixed(2)})` });
    }
  }
  const id = db
    .prepare('INSERT INTO movimientos_caja (sucursal_id, usuario_id, tipo, monto, concepto) VALUES (?, ?, ?, ?, ?)')
    .run(req.usuario.sucursal_id, req.usuario.id, tipo, redondear(monto), concepto).lastInsertRowid;
  bitacora.registrar({
    usuario: req.usuario, tipo: tipo === 'salida' ? 'efectivo_salida' : 'efectivo_entrada',
    descripcion: `$${redondear(monto).toFixed(2)}: ${concepto}`,
    detalle: { movimiento_id: Number(id), monto: redondear(monto), concepto },
  });
  res.json({ ok: true, id, resumen: resumenPendiente(req.usuario.sucursal_id) });
}));

// ---------- Corte ----------
function cargarCorte(id) {
  const corte = db
    .prepare(
      `SELECT co.*, u.nombre AS usuario, s.nombre AS sucursal, s.direccion, s.telefono
       FROM cortes co
       JOIN usuarios u ON u.id = co.usuario_id
       JOIN sucursales s ON s.id = co.sucursal_id
       WHERE co.id = ?`
    )
    .get(id);
  if (!corte) return null;
  corte.movimientos_caja = db
    .prepare(
      `SELECT m.tipo, m.monto, m.concepto, m.fecha, u.nombre AS usuario
       FROM movimientos_caja m JOIN usuarios u ON u.id = m.usuario_id
       WHERE m.corte_id = ? ORDER BY m.id`
    )
    .all(corte.id);
  corte.por_cajero = db
    .prepare(
      `SELECT u.nombre AS cajero, SUM(v.devolucion_de IS NULL) AS num_ventas, COALESCE(SUM(v.total), 0) AS total
       FROM ventas v JOIN usuarios u ON u.id = v.usuario_id
       WHERE v.corte_id = ? AND v.cancelada = 0
       GROUP BY v.usuario_id ORDER BY total DESC`
    )
    .all(corte.id);
  corte.diferencia_usd = redondear(corte.usd_contado - corte.total_usd);
  // La última: es la del fondo con el que se hizo la cuenta (una de otro día sin ventas también se cierra aquí)
  corte.apertura = db.prepare('SELECT fecha, fondo_caja, tipo_cambio FROM aperturas_caja WHERE corte_id = ? ORDER BY id DESC LIMIT 1').get(corte.id) || null;
  Object.assign(corte, estadisticasVentas({ corteId: corte.id }));
  return corte;
}

router.post('/', manejar(async (req, res) => {
  const sucursalId = req.usuario.sucursal_id;
  const resumen = resumenPendiente(sucursalId);
  const hayApertura = Boolean(aperturaActual(sucursalId));
  const hayAlgo = resumen.num_ventas > 0 || resumen.num_devoluciones > 0 || resumen.num_canceladas > 0 || resumen.num_abonos > 0
    || resumen.entradas_efectivo > 0 || resumen.salidas_efectivo > 0;
  if (!hayAlgo && !hayApertura) {
    return res.status(400).json({ error: 'No hay ventas, abonos ni caja abierta pendientes de corte' });
  }
  const contado = leerMonto(req.body?.efectivo_contado, 'Cuenta el efectivo de la caja y escribe cuánto hay');
  // Los dólares también se cuentan: si se dieran por buenos sin contarlos, al jefe le llegaría que la caja cuadró
  if (resumen.usd_recibidos > 0 && vacio(req.body?.usd_contado)) {
    return res.status(400).json({
      error: `Cuenta también los dólares y escribe cuántos hay (se esperan ${enDolares(resumen.usd_recibidos)}). Si no hay, escribe 0`,
      codigo: 'FALTAN_DOLARES',
    });
  }
  const usdContado = leerMonto(vacio(req.body?.usd_contado) ? 0 : req.body.usd_contado, 'Dólares contados no válidos', { escribir: enDolares });
  const diferencia = redondear(contado - resumen.efectivo_esperado);
  const diferenciaUsd = redondear(usdContado - resumen.usd_recibidos);

  const corteId = db.transaction(() => {
    const id = db
      .prepare(
        `INSERT INTO cortes (sucursal_id, usuario_id, fondo_caja, total_efectivo, total_tarjeta, total_credito,
           total_dolares, num_ventas, efectivo_contado, diferencia, total_abonos, abonos_tarjeta, total_usd,
           cambio_dolares, entradas_efectivo, salidas_efectivo, efectivo_esperado, usd_contado,
           num_canceladas, total_canceladas, num_devoluciones, total_devoluciones, devoluciones_efectivo, tipo_cambio, nota)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        sucursalId, req.usuario.id, resumen.fondo_caja, resumen.efectivo, resumen.tarjeta, resumen.credito,
        resumen.dolares, resumen.num_ventas, redondear(contado), diferencia, resumen.abonos, resumen.abonos_tarjeta,
        resumen.usd_recibidos, resumen.cambio_dolares, resumen.entradas_efectivo, resumen.salidas_efectivo,
        resumen.efectivo_esperado, redondear(usdContado), resumen.num_canceladas, resumen.total_canceladas,
        resumen.num_devoluciones, resumen.total_devoluciones, resumen.devoluciones_efectivo, resumen.tipo_cambio, String(req.body?.nota || '').trim().slice(0, 300)
      ).lastInsertRowid;
    db.prepare('UPDATE ventas SET corte_id = ? WHERE sucursal_id = ? AND corte_id IS NULL').run(id, sucursalId);
    db.prepare('UPDATE abonos SET corte_id = ? WHERE sucursal_id = ? AND corte_id IS NULL').run(id, sucursalId);
    db.prepare('UPDATE movimientos_caja SET corte_id = ? WHERE sucursal_id = ? AND corte_id IS NULL').run(id, sucursalId);
    // La apertura queda ligada al corte: al volver a entrar se pedirá una nueva
    db.prepare('UPDATE aperturas_caja SET corte_id = ? WHERE sucursal_id = ? AND corte_id IS NULL').run(id, sucursalId);
    return id;
  })();

  // Al registro de cambios: el jefe ve cada corte y se le avisa si faltó dinero, en pesos o en dólares
  const faltante = diferencia < -0.5 || diferenciaUsd < -0.05;
  const queFalto = (n, escribir) => (Math.abs(n) < 0.005 ? '' : ` (${n < 0 ? 'faltan' : 'sobran'} ${escribir(Math.abs(n))})`);
  const cuadro = Math.abs(diferencia) < 0.005 && Math.abs(diferenciaUsd) < 0.005;
  bitacora.registrar({
    usuario: req.usuario, tipo: 'corte',
    descripcion: `${resumen.num_ventas} venta(s) por ${enPesos(resumen.total_vendido)}${resumen.num_devoluciones ? ` (ya sin ${enPesos(resumen.total_devoluciones)} de devoluciones)` : ''}; `
      + `efectivo esperado ${enPesos(resumen.efectivo_esperado)}, contado ${enPesos(contado)}${queFalto(diferencia, enPesos)}`
      + `${resumen.usd_recibidos || usdContado ? `; dólares esperados ${enDolares(resumen.usd_recibidos)}, contados ${enDolares(usdContado)}${queFalto(diferenciaUsd, enDolares)}` : ''}`
      + `${cuadro ? ' (cuadró)' : ''}`,
    detalle: {
      corte_id: Number(corteId), num_ventas: resumen.num_ventas, esperado: resumen.efectivo_esperado, contado: redondear(contado), diferencia,
      usd_esperados: resumen.usd_recibidos, usd_contados: redondear(usdContado), diferencia_usd: diferenciaUsd,
      num_canceladas: resumen.num_canceladas, total_canceladas: resumen.total_canceladas, salidas_efectivo: resumen.salidas_efectivo,
    },
    alerta: faltante,
  });
  res.json({ ok: true, id: corteId, esperado: resumen.efectivo_esperado, diferencia, diferencia_usd: diferenciaUsd, corte: cargarCorte(corteId) });
}));

router.get('/', (req, res) => {
  const esAdminCentral = req.usuario.rol === 'admin' && req.usuario.es_central === 1;
  const sucursalId = esAdminCentral && req.query.sucursal_id ? Number(req.query.sucursal_id) : req.usuario.sucursal_id;
  const cortes = db
    .prepare(
      `SELECT co.*, u.nombre AS usuario, s.nombre AS sucursal
       FROM cortes co
       JOIN usuarios u ON u.id = co.usuario_id
       JOIN sucursales s ON s.id = co.sucursal_id
       WHERE co.sucursal_id = ?
       ORDER BY co.id DESC LIMIT 60`
    )
    .all(sucursalId);
  res.json(cortes);
});

router.get('/:id', (req, res) => {
  const corte = cargarCorte(req.params.id);
  if (!corte) return res.status(404).json({ error: 'Corte no encontrado' });
  const esAdminCentral = req.usuario.rol === 'admin' && req.usuario.es_central === 1;
  if (corte.sucursal_id !== req.usuario.sucursal_id && !esAdminCentral) {
    return res.status(403).json({ error: 'Ese corte es de otra sucursal' });
  }
  res.json(corte);
});

module.exports = router;
module.exports.cargarCorte = cargarCorte;
module.exports.resumenPendiente = resumenPendiente;
