// Pedidos de apoyo: lo que una farmacia le solicita a otra (casi siempre una sucursal a la central; a veces la central
// completa con lo que tienen las sucursales). Sustituye la lista escrita a mano que antes se mandaba por foto.
// Un pedido se surte con uno o varios apoyos: lo que todavía no se manda (o no llegó) sigue pendiente y se junta con lo
// de los otros pedidos de esa farmacia (ver src/surtido.js). Queda surtido cuando ya le llegó todo.
const express = require('express');
const db = require('../db');
const catalogo = require('../catalogo');
const inventario = require('../inventario');
const traspasos = require('../traspasos');
const surtido = require('../surtido');
const { manejar, horaCentral } = require('../central');
const { codigoEnPiezas } = require('../../supabase/functions/movil/supervision.mjs');

const router = express.Router();

const redondear = (n) => Math.round((Number(n) || 0) * 100) / 100;
const EPS = 1e-6;
const nombreDe = (sucursalId) => db.prepare('SELECT nombre FROM sucursales WHERE id = ?').get(Number(sucursalId))?.nombre || '';

function cargarPedido(id) {
  const pedido = db
    .prepare(
      `SELECT p.*, s.nombre AS sucursal, s.es_central, u.nombre AS creador, ue.nombre AS remitente
       FROM pedidos p
       JOIN sucursales s ON s.id = p.sucursal_id
       LEFT JOIN usuarios u ON u.id = p.creado_por
       LEFT JOIN usuarios ue ON ue.id = p.enviado_por
       WHERE p.id = ?`
    )
    .get(id);
  if (!pedido) return null;
  // A quién se le pidió (los pedidos de antes no lo dicen: son para la central)
  pedido.surtidor_id = surtido.surtidorDe(pedido);
  pedido.surtidor = nombreDe(pedido.surtidor_id);
  pedido.renglones = db
    .prepare(
      `SELECT d.*, COALESCE(p.usa_inventario, 1) AS usa_inventario
       FROM pedido_detalle d LEFT JOIN productos p ON p.id = d.producto_id
       WHERE d.pedido_id = ? ORDER BY d.id`
    )
    .all(pedido.id)
    .map((r) => ({ ...r, pendiente: redondear(Math.max(0, r.cantidad - r.cantidad_surtida)) }));
  pedido.piezas = redondear(pedido.renglones.reduce((t, r) => t + r.cantidad, 0));
  pedido.piezas_surtidas = redondear(pedido.renglones.reduce((t, r) => t + Math.min(r.cantidad, r.cantidad_surtida), 0));
  pedido.piezas_pendientes = redondear(pedido.renglones.reduce((t, r) => t + r.pendiente, 0));
  // Los apoyos que le han llevado algo
  pedido.apoyos = db
    .prepare(
      `SELECT a.id, a.folio, a.estado, a.enviado, a.recibido, ROUND(SUM(e.cantidad), 2) AS piezas
       FROM pedido_surtido e JOIN apoyos a ON a.id = e.apoyo_id
       WHERE e.pedido_id = ? AND a.estado IN ('enviado', 'recibido')
       GROUP BY a.id ORDER BY a.id`
    )
    .all(pedido.id);
  return pedido;
}

// El pedido con lo que hay de cada producto en la farmacia que pide y en la que surte, para decidir cuánto pedir y
// cuánto mandar sin ir a consultar. central y existencia_central: lo de la farmacia central (como antes).
async function pedidoCompleto(id) {
  const pedido = cargarPedido(id);
  if (!pedido) return null;
  const central = db.prepare('SELECT id, nombre FROM sucursales WHERE es_central = 1 AND activa = 1 ORDER BY id LIMIT 1').get();
  const { mapa } = await inventario.leerExistencias(pedido.renglones.filter((r) => r.usa_inventario).map((r) => r.producto_id));
  const existencia = (productoId, sucursalId) => mapa.get(Number(productoId))?.get(Number(sucursalId))?.existencia ?? 0;
  pedido.central = central ? central.nombre : 'Central';
  pedido.renglones = pedido.renglones.map((r) => ({
    ...r,
    existencia_sucursal: r.usa_inventario ? existencia(r.producto_id, pedido.sucursal_id) : null,
    existencia_surtidor: r.usa_inventario ? existencia(r.producto_id, pedido.surtidor_id) : null,
    existencia_central: r.usa_inventario && central ? existencia(r.producto_id, central.id) : null,
  }));
  return pedido;
}

// Lo ven quien lo hizo y, ya enviado, la farmacia a la que se le pidió
function puedeVer(pedido, usuario) {
  if (pedido.sucursal_id === usuario.sucursal_id) return true;
  return pedido.estado !== 'borrador' && Number(surtido.surtidorDe(pedido)) === Number(usuario.sucursal_id);
}

// Solo quien hizo el pedido lo edita, mientras no le haya llegado todo
function puedeEditar(pedido, usuario) {
  if (!pedido || !usuario) return false;
  if (pedido.sucursal_id !== usuario.sucursal_id) return false;
  if (pedido.estado === 'cancelado' || pedido.estado === 'surtido') return false;
  return pedido.estado === 'borrador' || pedido.estado === 'enviado';
}

function puedeCancelar(pedido, usuario) {
  if (!pedido || !usuario) return false;
  if (pedido.sucursal_id !== usuario.sucursal_id) return false;
  if (pedido.estado === 'cancelado' || pedido.estado === 'surtido') return false;
  return true;
}

async function refrescar(id) {
  await traspasos.traerPedidos({ ids: [id] });
}

// Un pedido que ya se mandó cambió (cantidades, renglones): su estado se vuelve a calcular con lo que ya le llegó
async function alDia(pedido) {
  if (pedido.estado === 'enviado') await surtido.recalcular([pedido.id]);
}

// Una línea más en la nota del pedido (lo que la otra farmacia dio de baja), sin pasar del largo de la nota
function notaConLinea(nota, linea) {
  const completa = [String(nota || '').trim(), linea].filter(Boolean).join(' · ');
  return completa.length > 1000 ? `…${completa.slice(-999)}` : completa;
}

const fechaCorta = () => new Date(horaCentral()).toLocaleString('es-MX', {
  day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});

// ---------- Listado ----------
// Los míos y los que me hicieron (ya enviados), con lo que les falta
router.get('/', manejar(async (req, res) => {
  const suc = Number(req.usuario.sucursal_id);
  await surtido.ponerAlDia(suc);
  await traspasos.traerPedidos({ sucursalId: suc });
  const central = surtido.idCentral();
  const filas = db
    .prepare(
      `SELECT p.id, p.folio, p.estado, p.nota, p.creado, p.enviado, p.sucursal_id,
              COALESCE(p.surtidor_id, @central) AS surtidor_id,
              s.nombre AS sucursal, st.nombre AS surtidor, u.nombre AS creador,
              CASE WHEN p.sucursal_id = @suc THEN 1 ELSE 0 END AS mio,
              (SELECT COUNT(*) FROM pedido_detalle d WHERE d.pedido_id = p.id) AS renglones,
              (SELECT COALESCE(SUM(d.cantidad), 0) FROM pedido_detalle d WHERE d.pedido_id = p.id) AS piezas,
              (SELECT COUNT(*) FROM pedido_detalle d WHERE d.pedido_id = p.id AND d.cantidad > d.cantidad_surtida + 0.000001) AS renglones_pendientes,
              (SELECT COALESCE(SUM(MAX(d.cantidad - d.cantidad_surtida, 0)), 0) FROM pedido_detalle d WHERE d.pedido_id = p.id) AS piezas_pendientes,
              (SELECT COALESCE(SUM(MIN(d.cantidad_surtida, d.cantidad)), 0) FROM pedido_detalle d WHERE d.pedido_id = p.id) AS piezas_surtidas,
              COALESCE(
                (SELECT MAX(e.apoyo_id) FROM pedido_surtido e JOIN apoyos a ON a.id = e.apoyo_id
                  WHERE e.pedido_id = p.id AND a.estado IN ('enviado', 'recibido')),
                (SELECT a.id FROM apoyos a WHERE a.pedido_id = p.id AND a.estado <> 'cancelado' ORDER BY a.id DESC LIMIT 1)
              ) AS apoyo_id
       FROM pedidos p
       JOIN sucursales s ON s.id = p.sucursal_id
       LEFT JOIN sucursales st ON st.id = COALESCE(p.surtidor_id, @central)
       LEFT JOIN usuarios u ON u.id = p.creado_por
       WHERE (p.sucursal_id = @suc
              OR (p.estado <> 'borrador' AND (p.surtidor_id = @suc OR (p.surtidor_id IS NULL AND @soyCentral = 1))))
         AND p.estado <> 'cancelado'
       ORDER BY p.id DESC LIMIT 100`
    )
    .all({ suc, central, soyCentral: Number(central) === suc ? 1 : 0 });
  res.json(filas.map((f) => ({
    ...f,
    piezas: redondear(f.piezas),
    piezas_pendientes: redondear(f.piezas_pendientes),
    piezas_surtidas: redondear(f.piezas_surtidas),
  })));
}));

// Qué conviene pedir: lo que está en cero o bajo mínimo en mi farmacia, con lo vendido en la última semana para sugerir
// la cantidad. Se descuenta lo que ya pedí y no me ha llegado, y lo que ya viene en camino.
router.get('/sugerencias', manejar(async (req, res) => {
  const suc = Number(req.usuario.sucursal_id);
  await traspasos.traerPedidos({ sucursalId: suc });
  await traspasos.traerApoyos({ sucursalId: suc });
  const fuente = await inventario.asegurarCopiaFresca({ maxEdadMs: 15000 });
  const filas = db
    .prepare(
      `SELECT p.id AS producto_id, p.codigo_barras, p.descripcion,
              i.existencia, i.minimo,
              COALESCE((SELECT SUM(d.cantidad) FROM venta_detalle d
                        JOIN ventas v ON v.id = d.venta_id
                        WHERE d.producto_id = p.id AND v.sucursal_id = @suc AND v.cancelada = 0
                          AND v.fecha >= datetime('now', 'localtime', '-7 day')), 0) AS vendidos_semana,
              COALESCE((SELECT SUM(CASE WHEN pe.estado = 'borrador' THEN d.cantidad ELSE MAX(d.cantidad - d.cantidad_surtida, 0) END)
                        FROM pedido_detalle d JOIN pedidos pe ON pe.id = d.pedido_id
                        WHERE d.producto_id = p.id AND pe.sucursal_id = @suc AND pe.estado IN ('borrador', 'enviado')), 0) AS ya_pedido,
              COALESCE((SELECT SUM(x.cantidad) FROM apoyo_detalle x JOIN apoyos a ON a.id = x.apoyo_id
                        WHERE x.producto_id = p.id AND a.destino_id = @suc AND a.estado = 'enviado'), 0) AS en_camino
       FROM inventario i
       JOIN productos p ON p.id = i.producto_id
       WHERE i.sucursal_id = @suc AND p.activo = 1 AND p.id <> 0 AND p.usa_inventario = 1
         AND (i.existencia <= 0 OR (i.minimo > 0 AND i.existencia <= i.minimo))
       ORDER BY (i.existencia <= 0) DESC, vendidos_semana DESC, p.descripcion
       LIMIT 200`
    )
    .all({ suc });
  res.set('X-Fuente-Inventario', fuente);
  res.json(
    filas.map((f) => {
      // Lo vendido en la semana o, si es más, lo que falta para llegar al doble del mínimo
      const necesita = Math.max(
        1,
        Math.ceil(f.vendidos_semana) - Math.max(0, Math.floor(f.existencia)),
        Math.ceil(f.minimo * 2 - Math.max(0, f.existencia))
      );
      return {
        ...f,
        ya_pedido: redondear(f.ya_pedido),
        en_camino: redondear(f.en_camino),
        cantidad_sugerida: Math.max(0, Math.ceil(necesita - f.ya_pedido - f.en_camino)),
      };
    })
  );
}));

// ---------- Abrir o crear el pedido en borrador para una farmacia ----------
// surtidor_id: a quién se le pide (si no se dice, a la central). Un solo borrador por farmacia a la que se le pide.
router.post('/', manejar(async (req, res) => {
  const suc = Number(req.usuario.sucursal_id);
  const surtidorId = Number(req.body?.surtidor_id) || Number(surtido.idCentral()) || null;
  if (surtidorId === suc) {
    return res.status(400).json({ error: req.body?.surtidor_id ? 'No te puedes pedir a ti mismo' : 'Elige a qué farmacia le pides' });
  }
  await inventario.asegurarSucursales([surtidorId]);
  if (!surtidorId || !db.prepare('SELECT 1 FROM sucursales WHERE id = ? AND activa = 1').get(surtidorId)) {
    return res.status(400).json({ error: 'Farmacia no válida' });
  }
  await traspasos.traerPedidos({ sucursalId: suc });
  const abierto = db
    .prepare(
      `SELECT id FROM pedidos WHERE sucursal_id = ? AND estado = 'borrador'
         AND (surtidor_id = ? OR (surtidor_id IS NULL AND ? = 1)) ORDER BY id DESC`
    )
    .get(suc, surtidorId, surtidorId === Number(surtido.idCentral()) ? 1 : 0);
  if (abierto) return res.json(await pedidoCompleto(abierto.id));
  const id = await traspasos.crearPedido({ sucursalId: suc, surtidorId, usuarioId: req.usuario.id });
  res.json(await pedidoCompleto(id));
}));

// ---------- Dar de baja lo pendiente que no se va a mandar (la farmacia a la que se le pidió) ----------
// sucursal_id: la farmacia que lo pidió. producto_id: qué se da de baja. pedido_id: solo de ese pedido (si no, de todos).
// De cada renglón queda lo que ya se le mandó; si no se le había mandado nada, se quita. Queda anotado en la nota.
router.post('/pendientes/baja', manejar(async (req, res) => {
  const suc = Number(req.usuario.sucursal_id);
  const solicitanteId = Number(req.body?.sucursal_id);
  const productoId = Number(req.body?.producto_id);
  const pedidoId = Number(req.body?.pedido_id) || null;
  if (!solicitanteId || !productoId) return res.status(400).json({ error: 'Falta decir qué producto y de qué farmacia' });
  await surtido.traerPendientes({ solicitanteId, surtidorId: suc });
  const pendientes = surtido.pendientesLocales({ solicitanteId, surtidorId: suc, pedidoId })
    .find((p) => Number(p.producto_id) === productoId);
  if (!pendientes) return res.status(400).json({ error: 'Ese producto ya no está pendiente' });
  const linea = `Sin surtir: ${pendientes.descripcion} (${pendientes.pendiente}), lo dio de baja ${req.usuario.nombre} el ${fechaCorta()}`;
  for (const { id } of pendientes.pedidos) {
    const renglon = db.prepare('SELECT * FROM pedido_detalle WHERE pedido_id = ? AND producto_id = ?').get(id, productoId);
    if (!renglon || renglon.cantidad <= renglon.cantidad_surtida + EPS) continue;
    if (renglon.cantidad_surtida > EPS) await traspasos.cambiarCantidadPedido(id, renglon.id, renglon.cantidad_surtida);
    else await traspasos.quitarRenglonPedido(id, renglon.id);
    const pedido = db.prepare('SELECT nota FROM pedidos WHERE id = ?').get(id);
    await traspasos.actualizar('pedidos', id, { nota: notaConLinea(pedido?.nota, linea) }, { estadoEsperado: 'enviado' });
  }
  await surtido.recalcular(pendientes.pedidos.map((p) => p.id));
  res.json({ ok: true, producto_id: productoId, pendiente: pendientes.pendiente });
}));

router.get('/:id', manejar(async (req, res) => {
  await refrescar(req.params.id);
  const pedido = cargarPedido(req.params.id);
  if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
  if (!puedeVer(pedido, req.usuario)) return res.status(403).json({ error: 'Ese pedido no es de tu farmacia' });
  res.json(await pedidoCompleto(pedido.id));
}));

// ---------- Renglones ----------
router.post('/:id/renglones', manejar(async (req, res) => {
  await refrescar(req.params.id);
  const pedido = cargarPedido(req.params.id);
  if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
  if (!puedeEditar(pedido, req.usuario)) {
    return res.status(400).json({ error: 'Solo se puede modificar un pedido en borrador de tu farmacia' });
  }
  const producto = req.body?.producto_id
    ? await catalogo.porId(req.body.producto_id)
    : await catalogo.porCodigo(req.body?.codigo_barras);
  if (!producto) return res.status(404).json({ error: 'Producto no encontrado' });
  const cantidad = Number(req.body?.cantidad ?? 1);
  if (!Number.isFinite(cantidad) || !(cantidad > 0)) return res.status(400).json({ error: 'Cantidad no válida' });
  if (codigoEnPiezas(cantidad)) return res.status(400).json({ error: codigoEnPiezas(cantidad) });

  await traspasos.sumarRenglonPedido(pedido.id, producto, cantidad);
  res.json({ ...await pedidoCompleto(pedido.id), agregado: producto.id });
}));

router.put('/:id/renglones/:renglon', manejar(async (req, res) => {
  await refrescar(req.params.id);
  const pedido = cargarPedido(req.params.id);
  if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
  if (!puedeEditar(pedido, req.usuario)) {
    return res.status(400).json({ error: 'Solo se puede modificar un pedido en borrador de tu farmacia' });
  }
  const cantidad = Number(req.body?.cantidad);
  if (!Number.isFinite(cantidad) || !(cantidad > 0)) return res.status(400).json({ error: 'Cantidad no válida' });
  if (codigoEnPiezas(cantidad)) return res.status(400).json({ error: codigoEnPiezas(cantidad) });
  const renglon = pedido.renglones.find((r) => r.id === Number(req.params.renglon));
  if (renglon && cantidad < renglon.cantidad_surtida - EPS) {
    return res.status(400).json({
      error: `De "${renglon.descripcion}" ya se mandaron ${renglon.cantidad_surtida}: no puedes pedir menos. Si ya no esperas lo que falta, quítalo con el bote.`,
    });
  }
  await traspasos.cambiarCantidadPedido(pedido.id, Number(req.params.renglon), cantidad);
  await alDia(pedido);
  res.json(await pedidoCompleto(pedido.id));
}));

// Quitar un renglón. Si ya se le mandó algo, se queda con eso: ya no se espera lo que faltaba.
router.delete('/:id/renglones/:renglon', manejar(async (req, res) => {
  await refrescar(req.params.id);
  const pedido = cargarPedido(req.params.id);
  if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
  if (!puedeEditar(pedido, req.usuario)) {
    return res.status(400).json({ error: 'Solo se puede modificar un pedido en borrador de tu farmacia' });
  }
  const renglon = pedido.renglones.find((r) => r.id === Number(req.params.renglon));
  if (renglon && renglon.cantidad_surtida > EPS) {
    if (renglon.cantidad > renglon.cantidad_surtida + EPS) await traspasos.cambiarCantidadPedido(pedido.id, renglon.id, renglon.cantidad_surtida);
  } else {
    await traspasos.quitarRenglonPedido(pedido.id, Number(req.params.renglon));
  }
  await alDia(pedido);
  res.json(await pedidoCompleto(pedido.id));
}));

// ---------- Enviar el pedido (o guardar cambios de uno ya enviado) ----------
router.post('/:id/enviar', manejar(async (req, res) => {
  await refrescar(req.params.id);
  const pedido = cargarPedido(req.params.id);
  if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
  if (!puedeEditar(pedido, req.usuario)) return res.status(400).json({ error: 'Este pedido ya no se puede modificar' });
  if (pedido.renglones.length === 0) return res.status(400).json({ error: 'El pedido no tiene productos' });
  const tomado = await traspasos.actualizar(
    'pedidos', pedido.id,
    {
      estado: 'enviado',
      enviado_por: req.usuario.id,
      enviado: new Date(),
      nota: String(req.body?.nota ?? pedido.nota ?? '').trim().slice(0, 1000),
    },
    { estadoEsperado: ['borrador', 'enviado'] }
  );
  if (!tomado) return res.status(400).json({ error: 'El pedido cambió de estado; actualiza la pantalla' });
  await alDia(pedido);
  res.json(await pedidoCompleto(pedido.id));
}));

// Cancelar. Si ya le llegó algo, el pedido se cierra con eso (ya no se espera lo que faltaba).
router.post('/:id/cancelar', manejar(async (req, res) => {
  await refrescar(req.params.id);
  const pedido = cargarPedido(req.params.id);
  if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });
  if (!puedeCancelar(pedido, req.usuario)) {
    if (pedido.sucursal_id !== req.usuario.sucursal_id) {
      return res.status(403).json({ error: 'Ese pedido no es de tu farmacia' });
    }
    if (pedido.estado === 'surtido') {
      return res.status(400).json({ error: 'Este pedido ya fue surtido con un apoyo' });
    }
    return res.status(400).json({ error: 'Este pedido ya no se puede cancelar' });
  }
  if (pedido.estado === 'enviado' && pedido.piezas_surtidas > EPS) {
    for (const r of pedido.renglones.filter((x) => x.pendiente > EPS)) {
      if (r.cantidad_surtida > EPS) await traspasos.cambiarCantidadPedido(pedido.id, r.id, r.cantidad_surtida);
      else await traspasos.quitarRenglonPedido(pedido.id, r.id);
    }
    const resultado = await surtido.recalcular([pedido.id]);
    return res.json({ ok: true, estado: resultado.get(pedido.id)?.estado || 'surtido', cerrado: true });
  }
  const tomado = await traspasos.actualizar('pedidos', pedido.id, { estado: 'cancelado' }, { estadoEsperado: ['borrador', 'enviado'] });
  if (!tomado) return res.status(400).json({ error: 'Este pedido ya fue cancelado o no se puede cancelar' });
  res.json({ ok: true, estado: 'cancelado' });
}));

module.exports = router;
module.exports.router = router;
module.exports.puedeEditar = puedeEditar;
module.exports.puedeCancelar = puedeCancelar;
