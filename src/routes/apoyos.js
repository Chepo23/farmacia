// Apoyos: traspaso de mercancía de una farmacia a otra. Cualquier farmacia le puede mandar a cualquiera
// (la central a las sucursales, una sucursal a la central o a otra sucursal).
// Ciclo: borrador -> enviado (sale del inventario de la farmacia que lo manda)
//                -> recibido (entra al inventario de la que lo recibe, revisado pieza por pieza con el celular)
// El inventario se mueve con el módulo unificado y cada cambio de estado se aparta primero
// (en la central cuando hay Supabase), así dos computadoras no envían, reciben o cancelan
// dos veces el mismo apoyo. Si el internet se corta a la mitad, se termina solo al volver
// (ver src/estado-apoyo.js).
const express = require('express');
const db = require('../db');
const catalogo = require('../catalogo');
const inventario = require('../inventario');
const traspasos = require('../traspasos');
const estadoApoyo = require('../estado-apoyo');
const { manejar } = require('../central');
const { codigoEnPiezas } = require('../../supabase/functions/movil/supervision.mjs');

const router = express.Router();

const redondear = (n) => Math.round((Number(n) || 0) * 100) / 100;
const { cargarApoyo } = traspasos;

// El apoyo con la existencia actual de cada producto en la farmacia que lo manda y en la que lo recibe
async function cargarApoyoCompleto(id) {
  const apoyo = cargarApoyo(id);
  if (!apoyo) return null;
  const ids = apoyo.renglones.filter((r) => r.usa_inventario).map((r) => r.producto_id);
  const { mapa, fuente } = await inventario.leerExistencias(ids);
  apoyo.renglones = apoyo.renglones.map((r) => {
    const valor = mapa.get(Number(r.producto_id))?.get(Number(apoyo.origen_id));
    const destino = mapa.get(Number(r.producto_id))?.get(Number(apoyo.destino_id));
    return {
      ...r,
      existencia_origen: valor ? valor.existencia : 0,
      minimo: valor ? valor.minimo : 0,
      existencia_destino: destino ? destino.existencia : 0,
    };
  });
  apoyo.fuente_inventario = fuente;
  return apoyo;
}

function puedeVer(apoyo, usuario) {
  if (apoyo.origen_id === usuario.sucursal_id) return true;
  return apoyo.destino_id === usuario.sucursal_id && apoyo.estado !== 'borrador';
}

// Solo la farmacia que lo recibe puede cancelar un apoyo enviado (la mercancía regresa a la que lo mandó)
function puedeCancelarApoyo(apoyo, usuario) {
  if (!apoyo || !usuario) return false;
  if (apoyo.estado === 'cancelado' || apoyo.estado === 'recibido') return false;
  return apoyo.destino_id === usuario.sucursal_id;
}

// La farmacia que armó el borrador lo puede descartar mientras no lo envía
function puedeDescartarBorrador(apoyo, usuario) {
  if (!apoyo || !usuario) return false;
  return apoyo.estado === 'borrador' && apoyo.origen_id === usuario.sucursal_id;
}

// Solo la farmacia que lo armó puede tocar el contenido, y solo mientras es borrador
function verificarEdicion(apoyo, usuario) {
  if (apoyo.origen_id !== usuario.sucursal_id) return 'Este apoyo lo armó otra farmacia';
  if (apoyo.estado !== 'borrador') return 'Este apoyo ya fue enviado y no se puede modificar';
  return null;
}

async function refrescar(id) {
  await estadoApoyo.terminarPendientes(id).catch((error) => {
    if (!error.sinConexion) console.error('No se pudo terminar un apoyo que se quedó a medias:', error.message);
  });
  await traspasos.traerApoyos({ ids: [id] });
}

// Antes de cambiarlo. Si se cortó el internet al enviarlo, recibirlo o cancelarlo y todavía no se sabe en qué quedó, no
// se toca.
async function prepararCambio(id) {
  await estadoApoyo.alDia(id);
  await traspasos.traerApoyos({ ids: [id] });
}

// ---------- Avisos para el badge de la pestaña ----------
router.get('/pendientes', manejar(async (req, res) => {
  res.json(await traspasos.contarPendientes(req.usuario));
}));

// ---------- Listado ----------
router.get('/', manejar(async (req, res) => {
  await traspasos.traerApoyos({ sucursalId: req.usuario.sucursal_id });
  const estado = String(req.query.estado || '').trim();
  const filas = db
    .prepare(
      `SELECT a.id, a.folio, a.estado, a.creado, a.enviado, a.recibido, a.cancelado,
              a.origen_id, a.destino_id, a.pedido_id, a.nota, a.motivo_cancelacion,
              o.nombre AS origen, d.nombre AS destino, uc.nombre AS creador,
              (SELECT COUNT(*) FROM apoyo_detalle x WHERE x.apoyo_id = a.id) AS renglones,
              (SELECT COALESCE(SUM(x.cantidad), 0) FROM apoyo_detalle x WHERE x.apoyo_id = a.id) AS piezas,
              (SELECT COALESCE(SUM(x.importe), 0) FROM apoyo_detalle x WHERE x.apoyo_id = a.id) AS total_costo,
              (SELECT COALESCE(SUM(x.cantidad - COALESCE(x.cantidad_recibida, x.cantidad)), 0)
                 FROM apoyo_detalle x WHERE x.apoyo_id = a.id) AS faltantes
       FROM apoyos a
       JOIN sucursales o ON o.id = a.origen_id
       JOIN sucursales d ON d.id = a.destino_id
       LEFT JOIN usuarios uc ON uc.id = a.creado_por
       WHERE (a.origen_id = @suc OR (a.destino_id = @suc AND a.estado <> 'borrador'))
         AND (@estado = '' OR a.estado = @estado)
       ORDER BY a.id DESC LIMIT 200`
    )
    .all({ suc: req.usuario.sucursal_id, estado });
  res.json(filas);
}));

// ¿El borrador ya trae algo de lo que se pidió? Si no, se cortó el internet al armarlo y falta cargarlo
const traeDelPedido = (apoyoId, pedidoId) => Boolean(db
  .prepare('SELECT 1 FROM apoyo_detalle a JOIN pedido_detalle p ON p.producto_id = a.producto_id WHERE a.apoyo_id = ? AND p.pedido_id = ? LIMIT 1')
  .get(apoyoId, pedidoId));

// ---------- Abrir o crear el borrador hacia una sucursal ----------
router.post('/', manejar(async (req, res) => {
  const origenId = Number(req.usuario.sucursal_id);
  const destinoId = Number(req.body?.destino_id);
  await inventario.asegurarSucursales([destinoId]);
  const destino = db.prepare('SELECT * FROM sucursales WHERE id = ? AND activa = 1').get(destinoId);
  if (!destino) return res.status(400).json({ error: 'Sucursal de destino no válida' });
  if (destinoId === origenId) return res.status(400).json({ error: 'No puedes mandarte un apoyo a ti mismo' });

  // Si ya hay un apoyo a medias hacia esa sucursal, se continúa ese
  await traspasos.traerApoyos({ sucursalId: origenId });
  const abierto = db
    .prepare("SELECT id, pedido_id FROM apoyos WHERE origen_id = ? AND destino_id = ? AND estado = 'borrador' ORDER BY id DESC")
    .get(origenId, destinoId);
  const pedidoId = Number(req.body?.pedido_id) || null;
  if (abierto && (!pedidoId || (Number(abierto.pedido_id) === pedidoId && traeDelPedido(abierto.id, pedidoId)))) {
    return res.json(await cargarApoyoCompleto(abierto.id));
  }

  let pedido = null;
  if (pedidoId) {
    await traspasos.traerPedidos({ ids: [pedidoId] });
    pedido = db.prepare("SELECT * FROM pedidos WHERE id = ? AND estado = 'enviado'").get(pedidoId);
    if (!pedido) return res.status(400).json({ error: 'El pedido no existe, fue cancelado o ya fue surtido' });
    if (pedido.sucursal_id !== destinoId) return res.status(400).json({ error: 'El pedido es de otra sucursal' });
  }

  let apoyoId = abierto?.id;
  if (!apoyoId) {
    apoyoId = await traspasos.crearApoyo({ origenId, destinoId, pedidoId: pedido?.id, usuarioId: req.usuario.id });
  } else if (pedido && Number(abierto.pedido_id) !== pedido.id) {
    await traspasos.actualizar('apoyos', apoyoId, { pedido_id: pedido.id }, { estadoEsperado: 'borrador' });
  }

  if (pedido) {
    // Precargar lo que la sucursal pidió, con los precios de hoy
    const pedidos = db.prepare('SELECT producto_id, cantidad FROM pedido_detalle WHERE pedido_id = ? ORDER BY id').all(pedido.id);
    const productos = await catalogo.porIds(pedidos.map((r) => r.producto_id));
    await traspasos.sumarRenglonesApoyo(apoyoId, pedidos
      .map((r) => ({ producto: productos.get(Number(r.producto_id)), cantidad: r.cantidad }))
      .filter((r) => r.producto && r.cantidad > 0));
  }
  res.json(await cargarApoyoCompleto(apoyoId));
}));

router.get('/:id', manejar(async (req, res) => {
  await refrescar(req.params.id);
  const apoyo = await cargarApoyoCompleto(req.params.id);
  if (!apoyo) return res.status(404).json({ error: 'Apoyo no encontrado' });
  if (!puedeVer(apoyo, req.usuario)) return res.status(403).json({ error: 'Ese apoyo no es de tu farmacia' });
  res.json(apoyo);
}));

// ---------- Renglones (escaneo) ----------
router.post('/:id/renglones', manejar(async (req, res) => {
  await prepararCambio(req.params.id);
  const apoyo = cargarApoyo(req.params.id);
  if (!apoyo) return res.status(404).json({ error: 'Apoyo no encontrado' });
  const problema = verificarEdicion(apoyo, req.usuario);
  if (problema) return res.status(400).json({ error: problema });

  const producto = req.body?.producto_id
    ? await catalogo.porId(req.body.producto_id)
    : await catalogo.porCodigo(req.body?.codigo_barras);
  if (!producto) return res.status(404).json({ error: 'Producto no encontrado' });
  const cantidad = Number(req.body?.cantidad ?? 1);
  if (!Number.isFinite(cantidad) || !(cantidad > 0)) return res.status(400).json({ error: 'Cantidad no válida' });
  if (codigoEnPiezas(cantidad)) return res.status(400).json({ error: codigoEnPiezas(cantidad) });

  await traspasos.sumarRenglonApoyo(apoyo.id, producto, cantidad);
  res.json({ ...await cargarApoyoCompleto(apoyo.id), agregado: producto.id });
}));

router.put('/:id/renglones/:renglon', manejar(async (req, res) => {
  await prepararCambio(req.params.id);
  const apoyo = cargarApoyo(req.params.id);
  if (!apoyo) return res.status(404).json({ error: 'Apoyo no encontrado' });
  const problema = verificarEdicion(apoyo, req.usuario);
  if (problema) return res.status(400).json({ error: problema });
  const cantidad = Number(req.body?.cantidad);
  if (!Number.isFinite(cantidad) || !(cantidad > 0)) return res.status(400).json({ error: 'Cantidad no válida' });
  if (codigoEnPiezas(cantidad)) return res.status(400).json({ error: codigoEnPiezas(cantidad) });
  await traspasos.cambiarCantidadApoyo(apoyo.id, Number(req.params.renglon), cantidad);
  res.json(await cargarApoyoCompleto(apoyo.id));
}));

router.delete('/:id/renglones/:renglon', manejar(async (req, res) => {
  await prepararCambio(req.params.id);
  const apoyo = cargarApoyo(req.params.id);
  if (!apoyo) return res.status(404).json({ error: 'Apoyo no encontrado' });
  const problema = verificarEdicion(apoyo, req.usuario);
  if (problema) return res.status(400).json({ error: problema });
  await traspasos.quitarRenglonApoyo(apoyo.id, Number(req.params.renglon));
  res.json(await cargarApoyoCompleto(apoyo.id));
}));

router.put('/:id', manejar(async (req, res) => {
  await prepararCambio(req.params.id);
  const apoyo = cargarApoyo(req.params.id);
  if (!apoyo) return res.status(404).json({ error: 'Apoyo no encontrado' });
  const problema = verificarEdicion(apoyo, req.usuario);
  if (problema) return res.status(400).json({ error: problema });
  await traspasos.actualizar('apoyos', apoyo.id, { nota: String(req.body?.nota || '').trim().slice(0, 300) }, { estadoEsperado: 'borrador' });
  res.json(await cargarApoyoCompleto(apoyo.id));
}));

// ---------- Enviar: la mercancía sale del inventario de la farmacia que lo manda ----------
router.post('/:id/enviar', manejar(async (req, res) => {
  await prepararCambio(req.params.id);
  const apoyo = await cargarApoyoCompleto(req.params.id);
  if (!apoyo) return res.status(404).json({ error: 'Apoyo no encontrado' });
  if (apoyo.origen_id === req.usuario.sucursal_id && estadoApoyo.yaQuedo('enviar', apoyo)) return res.json(apoyo);
  const problema = verificarEdicion(apoyo, req.usuario);
  if (problema) return res.status(400).json({ error: problema });
  if (apoyo.renglones.length === 0) return res.status(400).json({ error: 'El apoyo no tiene productos' });

  const sinExistencia = apoyo.renglones.filter((r) => r.usa_inventario && r.cantidad > r.existencia_origen + 1e-9);
  if (sinExistencia.length > 0) {
    return res.status(400).json({
      error: `No hay existencia suficiente en ${apoyo.origen} de: ${sinExistencia
        .map((r) => `${r.descripcion} (hay ${r.existencia_origen}, se mandan ${r.cantidad})`)
        .join('; ')}`,
    });
  }

  const nota = String(req.body?.nota ?? apoyo.nota ?? '').trim().slice(0, 300);
  const enviado = await estadoApoyo.cambiar('enviar', apoyo, { usuario: req.usuario, cambios: { nota } });
  if (!enviado) return res.status(400).json({ error: 'Este apoyo ya fue enviado o cancelado; actualiza la pantalla' });
  res.json(await cargarApoyoCompleto(apoyo.id));
}));

// ---------- Recibir: la sucursal revisa pieza por pieza ----------
router.post('/:id/recibir', manejar(async (req, res) => {
  await prepararCambio(req.params.id);
  const apoyo = cargarApoyo(req.params.id);
  if (!apoyo) return res.status(404).json({ error: 'Apoyo no encontrado' });
  if (apoyo.destino_id !== req.usuario.sucursal_id) {
    return res.status(403).json({ error: 'Solo la farmacia que recibe puede confirmar el apoyo' });
  }
  if (estadoApoyo.yaQuedo('recibir', apoyo)) return res.json(await cargarApoyoCompleto(apoyo.id));
  if (apoyo.estado !== 'enviado') return res.status(400).json({ error: 'Este apoyo no está pendiente de recibir' });

  // Lo que no venga en el cuerpo se da por recibido completo
  const capturado = new Map(
    (Array.isArray(req.body?.renglones) ? req.body.renglones : []).map((r) => [Number(r.id), Number(r.cantidad_recibida)])
  );
  const recibidas = {}; // renglón -> piezas
  for (const r of apoyo.renglones) {
    const cantidad = capturado.has(r.id) ? capturado.get(r.id) : r.cantidad;
    if (!Number.isFinite(cantidad) || cantidad < 0) {
      return res.status(400).json({ error: `Cantidad recibida no válida en "${r.descripcion}"` });
    }
    if (cantidad > r.cantidad + 1e-9) {
      return res.status(400).json({
        error: `No puedes recibir más de lo que se mandó de "${r.descripcion}" (se mandaron ${r.cantidad})`,
      });
    }
    recibidas[r.id] = redondear(cantidad);
  }

  // Las diferencias que se encontraron al revisar (por ejemplo desde el celular) quedan en la nota
  const notaRecepcion = String(req.body?.nota_recepcion || '').trim().slice(0, 700);
  const nota = notaRecepcion ? [apoyo.nota, `Recepción: ${notaRecepcion}`].filter(Boolean).join(' · ') : apoyo.nota;
  const recibido = await estadoApoyo.cambiar('recibir', apoyo, {
    usuario: req.usuario, cambios: { nota }, datos: { recibidas, nota_recepcion: notaRecepcion },
  });
  if (!recibido) return res.status(400).json({ error: 'Este apoyo ya fue recibido o cancelado; actualiza la pantalla' });
  res.json(await cargarApoyoCompleto(apoyo.id));
}));

// ---------- Cancelar ----------
router.post('/:id/cancelar', manejar(async (req, res) => {
  await prepararCambio(req.params.id);
  const apoyo = cargarApoyo(req.params.id);
  if (!apoyo) return res.status(404).json({ error: 'Apoyo no encontrado' });
  if (apoyo.destino_id === req.usuario.sucursal_id && estadoApoyo.yaQuedo('cancelar', apoyo)) {
    return res.json(await cargarApoyoCompleto(apoyo.id));
  }
  const descarteDeLaCentral = puedeDescartarBorrador(apoyo, req.usuario);
  if (!puedeCancelarApoyo(apoyo, req.usuario) && !descarteDeLaCentral) {
    return res.status(403).json({ error: 'Solo la farmacia que recibe el apoyo puede cancelar el envío' });
  }
  if (apoyo.estado === 'recibido') {
    return res.status(400).json({ error: 'Este apoyo ya fue recibido, no se puede cancelar' });
  }
  if (apoyo.estado === 'cancelado') return res.json(await cargarApoyoCompleto(apoyo.id));

  const motivo = String(req.body?.motivo || '').trim().slice(0, 300);
  if (apoyo.estado === 'enviado' && !motivo) return res.status(400).json({ error: 'Escribe el motivo de la cancelación' });

  // Si ya se había enviado, la mercancía regresa al inventario de la farmacia que lo mandó
  const yaEnviado = apoyo.estado === 'enviado';
  const cancelado = yaEnviado
    ? await estadoApoyo.cambiar('cancelar', apoyo, { usuario: req.usuario, cambios: { motivo_cancelacion: motivo } })
    : await traspasos.actualizar(
      'apoyos', apoyo.id,
      { estado: 'cancelado', cancelado_por: req.usuario.id, cancelado: new Date(), motivo_cancelacion: motivo },
      { estadoEsperado: 'borrador' }
    );
  if (!cancelado) return res.status(400).json({ error: 'El apoyo cambió de estado; actualiza la pantalla' });
  // Si quien lo armó solo descarta su borrador, el pedido sigue pendiente de surtir
  if (!yaEnviado && apoyo.pedido_id && !descarteDeLaCentral) await estadoApoyo.pedidoTrasCancelar(apoyo);
  res.json(await cargarApoyoCompleto(apoyo.id));
}));

module.exports = router;
module.exports.puedeCancelarApoyo = puedeCancelarApoyo;
module.exports.puedeDescartarBorrador = puedeDescartarBorrador;
module.exports.resolverPedidoTrasCancelarApoyo = estadoApoyo.resolverPedidoTrasCancelarApoyo;
