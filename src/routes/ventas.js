const express = require('express');
const db = require('../db');
const catalogo = require('../catalogo');
const inventario = require('../inventario');
const cotizaciones = require('../cotizaciones');
const aMedias = require('../a-medias');
const { pendienteDe } = require('./prestamos');
const bitacora = require('../bitacora');
const { manejar, ErrorApp } = require('../central');
const { aperturaVigente, MONTO_MAXIMO } = require('../caja');
const { resumenPendiente } = require('./cortes');

const router = express.Router();

const FORMAS_PAGO = ['efectivo', 'tarjeta', 'credito', 'dolar', 'mixto'];
const CAMBIO_MAXIMO = 10000; // en pesos
const redondear = (n) => Math.round((Number(n) || 0) * 100) / 100;
const redondearCantidad = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const pesos = (n) => `$${redondear(n).toFixed(2)}`;
const conPrecioManual = (p) => p.precio_manual !== undefined && p.precio_manual !== null && p.precio_manual !== '';
const abajoDelCosto = (descripcion, costo) => ({
  error: `"${descripcion}": no se puede vender abajo del costo (${pesos(costo)})`,
  codigo: 'ABAJO_DEL_COSTO',
});

// Un mayoreo abajo del costo no se aplica (ni con F11 ni por cantidad): se cobra el precio normal
const mayoreoConGanancia = (p) => p.precio_mayoreo != null && Number(p.precio_mayoreo) + 0.005 >= (Number(p.precio_costo) || 0);

const AVISO_SIN_CONEXION =
  'Se vendió sin conexión con la central: el descuento de inventario se subirá solo en cuanto vuelva la conexión.';

// Lo que debe un cliente: ventas a crédito no canceladas menos abonos
function saldoCliente(clienteId) {
  return redondear(
    db
      .prepare(
        `SELECT COALESCE((SELECT SUM(total) FROM ventas
                          WHERE cliente_id = ? AND forma_pago = 'credito' AND cancelada = 0), 0)
              - COALESCE((SELECT SUM(monto) FROM abonos WHERE cliente_id = ? AND cancelado = 0), 0) AS saldo`
      )
      .get(clienteId, clienteId).saldo
  );
}

// Una venta que no se pudo terminar se borra como si no hubiera pasado (src/a-medias.js)
const { borrarVenta } = aMedias;

// renglón vendido -> { unidades, piezas, importe } que ya se devolvieron
function devueltoDe(ventaId) {
  const filas = db
    .prepare(
      `SELECT d.devuelve_detalle_id AS id, -SUM(COALESCE(d.cajas, d.cantidad)) AS unidades, -SUM(d.cantidad) AS piezas, -SUM(d.importe) AS importe
       FROM venta_detalle d JOIN ventas v ON v.id = d.venta_id
       WHERE v.devolucion_de = ? GROUP BY d.devuelve_detalle_id`
    )
    .all(ventaId);
  return new Map(filas.map((f) => [f.id, { unidades: redondearCantidad(f.unidades), piezas: redondearCantidad(f.piezas), importe: redondear(f.importe) }]));
}

function cargarVenta(id) {
  const venta = db
    .prepare(
      `SELECT v.*, s.nombre AS sucursal, s.direccion, s.telefono, u.nombre AS cajero,
              c.nombre AS cliente, c.telefono AS cliente_telefono, uc.nombre AS cancelada_por_nombre,
              vo.folio AS devolucion_de_folio
       FROM ventas v
       LEFT JOIN ventas vo ON vo.id = v.devolucion_de
       JOIN sucursales s ON s.id = v.sucursal_id
       JOIN usuarios u ON u.id = v.usuario_id
       LEFT JOIN clientes c ON c.id = v.cliente_id
       LEFT JOIN usuarios uc ON uc.id = v.cancelada_por
       WHERE v.id = ?`
    )
    .get(id);
  if (!venta) return null;
  venta.partidas = db
    .prepare(
      `SELECT d.*, p.codigo_barras FROM venta_detalle d
       LEFT JOIN productos p ON p.id = d.producto_id
       WHERE d.venta_id = ? ORDER BY d.id`
    )
    .all(venta.id);
  // Lo que ya se devolvió de cada renglón, en la unidad en que se vendió (piezas o cajas)
  const devuelto = devueltoDe(venta.id);
  for (const p of venta.partidas) p.devuelto = devuelto.get(p.id)?.unidades || 0;
  venta.devoluciones = db.prepare('SELECT id, folio, fecha, -total AS total, forma_pago FROM ventas WHERE devolucion_de = ? ORDER BY id').all(venta.id);
  venta.articulos = redondearCantidad(venta.partidas.reduce((t, p) => t + p.cantidad, 0));
  // Lo que se ahorró: por mayoreo o cotización, o lo que se descontó al cambiar el precio en la venta
  venta.ahorro = redondear(
    venta.partidas.reduce((t, p) => t + Math.max(0, Number(p.precio_manual) === 1
      ? Number(p.descuento) || 0
      : ((p.precio_lista ?? p.precio_unitario) - p.precio_unitario) * p.cantidad), 0)
  );
  if (venta.cliente_id && venta.forma_pago === 'credito') venta.saldo_cliente = saldoCliente(venta.cliente_id);
  return venta;
}

// Sin conexión con la central no se puede usar la cotización (la venta normal sí se puede hacer)
async function conCotizacion(fn) {
  try {
    return await fn();
  } catch (error) {
    if (!error.sinConexion) throw error;
    throw new ErrorApp(
      'Sin conexión con la central no se puede usar la cotización. Quítala de la venta para cobrar con los precios de hoy, o intenta de nuevo.',
      { status: 503, codigo: 'COTIZACION_SIN_CONEXION' }
    );
  }
}

// Precios del cóctel que se arma en la caja (botón Cóctel): lo que lleva se cobra junto a uno de estos
const PRECIOS_COCTEL = [150, 200, 250];
const coctelValido = (c) => Number.isInteger(Number(c.grupo))
  && (Number(c.id) > 0 || PRECIOS_COCTEL.includes(Number(c.precio)));

// Registrar una venta completa
router.post('/', manejar(async (req, res) => {
  const { partidas, forma_pago, pago, cliente_id, mayoreo, nota, pago_usd, pago_efectivo, cotizacion_id, total_esperado } = req.body || {};
  const sucursalId = Number(req.usuario.sucursal_id);

  if (!Array.isArray(partidas) || partidas.length === 0) {
    return res.status(400).json({ error: 'La venta no tiene artículos' });
  }
  if (partidas.length > 500) return res.status(400).json({ error: 'La venta tiene demasiados renglones' });
  if (!FORMAS_PAGO.includes(forma_pago)) {
    return res.status(400).json({ error: 'Forma de pago no válida' });
  }
  if (forma_pago === 'credito' && !cliente_id) {
    return res.status(400).json({ error: 'Una venta a crédito necesita un cliente' });
  }
  const apertura = aperturaVigente(req.sesionToken, sucursalId);
  if (!apertura) {
    return res.status(400).json({ error: 'Registra la apertura de caja antes de vender', codigo: 'SIN_APERTURA' });
  }

  // Cantidades válidas y total de piezas sueltas por producto (para el precio de mayoreo por cantidad).
  // caja: se vende la caja completa (cantidad = cajas). coctel: { id, grupo } = ese renglón va en un
  // cóctel (las ampolletas de un mismo grupo se cobran juntas al precio del cóctel).
  const cantidadPorProducto = new Map();
  const ids = new Set();
  // sin_existencia: el cajero tiene el producto en la mano aunque el sistema diga que no hay
  const enLaMano = new Set(partidas.filter((p) => p && p.sin_existencia === true && !p.comun).map((p) => Number(p.producto_id)));
  for (const p of partidas) {
    const cantidad = Number(p.cantidad);
    if (!Number.isFinite(cantidad) || !(cantidad > 0)) return res.status(400).json({ error: 'Cantidad no válida' });
    if (p.caja && !Number.isInteger(cantidad)) return res.status(400).json({ error: 'Las cajas se venden completas' });
    if (p.coctel && (p.comun || p.caja)) return res.status(400).json({ error: 'En un cóctel solo van productos sueltos del catálogo' });
    if (p.coctel && !coctelValido(p.coctel)) {
      return res.status(400).json({ error: 'Cóctel no válido' });
    }
    if (p.prestamo_detalle_id != null && (p.comun || p.caja || p.coctel)) {
      return res.status(400).json({ error: 'Lo de un préstamo se cobra por pieza' });
    }
    // Precio cambiado solo en esta venta (doble clic en el precio)
    if (conPrecioManual(p)) {
      if (p.comun || p.coctel) return res.status(400).json({ error: 'Ese renglón no lleva un precio especial' });
      if (!Number.isFinite(Number(p.precio_manual)) || !(Number(p.precio_manual) > 0)) return res.status(400).json({ error: 'Precio no válido' });
    }
    if (!p.comun) {
      const id = Number(p.producto_id);
      ids.add(id);
      if (!p.caja && !p.coctel && p.prestamo_detalle_id == null) cantidadPorProducto.set(id, (cantidadPorProducto.get(id) || 0) + cantidad);
    }
    if (p.coctel && Number(p.coctel.id) > 0) ids.add(Number(p.coctel.id)); // cóctel de antes (producto del catálogo)
  }
  const productos = await catalogo.porIds([...ids]);

  // Cotización: mientras esté vigente se respeta su precio (o el de hoy, si es más bajo), siempre
  // que no se lleven más piezas de las cotizadas
  let cotizacion = null;
  if (cotizacion_id) {
    cotizacion = await conCotizacion(() => cotizaciones.paraVenta(cotizacion_id, req.usuario));
  }

  const renglones = [];
  for (const p of partidas) {
    const cantidad = redondearCantidad(p.cantidad);
    // Artículo común: no está en el catálogo, trae su propio nombre y precio
    if (p.comun) {
      const descripcion = String(p.descripcion || '').trim().slice(0, 200);
      const precio = Number(p.precio);
      if (!descripcion) return res.status(400).json({ error: 'El artículo común necesita un nombre' });
      if (!Number.isFinite(precio) || !(precio > 0)) {
        return res.status(400).json({ error: 'Precio del artículo común no válido' });
      }
      const importe = redondear(precio * cantidad);
      renglones.push({
        producto_id: catalogo.ID_ARTICULO_COMUN,
        descripcion,
        cantidad,
        precio_unitario: redondear(precio),
        precio_lista: redondear(precio),
        costo_unitario: 0,
        importe,
        usa_inventario: 0,
      });
      continue;
    }

    const producto = productos.get(Number(p.producto_id));
    if (!producto) {
      // Se dio de baja mientras estaba en el ticket: se dice cuál es, para quitarlo
      const deBaja = (await catalogo.porIds([Number(p.producto_id)], { incluirInactivos: true }).catch(() => new Map())).get(Number(p.producto_id));
      return res.status(400).json({
        error: deBaja
          ? `"${deBaja.descripcion}" se dio de baja: quítalo del ticket y vuelve a cobrar`
          : `Uno de los productos (número ${p.producto_id}) ya no está en el catálogo: quítalo del ticket y vuelve a cobrar`,
        codigo: 'PRODUCTO_BAJA', producto_id: Number(p.producto_id),
      });
    }
    if (producto.es_coctel) {
      return res.status(400).json({ error: 'Para cobrar un cóctel toca el botón Cóctel (F10) en la venta' });
    }
    // Caja completa: su precio, y se descuentan todas sus piezas (el inventario va en piezas)
    if (p.caja) {
      if (!(producto.piezas_caja >= 2 && producto.precio_caja > 0)) {
        return res.status(400).json({ error: `"${producto.descripcion}" no se vende por caja` });
      }
      const piezas = redondearCantidad(cantidad * producto.piezas_caja);
      const porPieza = redondear(producto.precio_caja / producto.piezas_caja);
      const manual = conPrecioManual(p);
      const precioCaja = manual ? redondear(p.precio_manual) : producto.precio_caja;
      const costoCaja = redondear((Number(producto.precio_costo) || 0) * producto.piezas_caja);
      if (manual && costoCaja > 0 && precioCaja + 0.005 < costoCaja) {
        return res.status(400).json(abajoDelCosto(`${producto.descripcion} (caja)`, costoCaja));
      }
      renglones.push({
        producto_id: producto.id,
        descripcion: `${producto.descripcion} (caja c/${producto.piezas_caja})`,
        cantidad: piezas,
        precio_unitario: manual ? redondear(precioCaja / producto.piezas_caja) : porPieza,
        precio_lista: porPieza,
        costo_unitario: producto.precio_costo,
        importe: redondear(cantidad * precioCaja),
        usa_inventario: producto.usa_inventario ? 1 : 0,
        cajas: cantidad,
        precio_manual: manual ? 1 : 0,
        descuento: manual ? redondear((producto.precio_caja - precioCaja) * cantidad) : 0,
        cambio_precio: manual ? { normal: redondear(producto.precio_caja), cobrado: precioCaja, unidad: 'caja' } : null,
      });
      continue;
    }
    // En un cóctel cada ampolleta entra a su precio normal; después se reparte el precio del cóctel
    if (p.coctel) {
      renglones.push({
        producto_id: producto.id,
        descripcion: producto.descripcion,
        cantidad,
        precio_unitario: producto.precio_venta,
        precio_lista: producto.precio_venta,
        costo_unitario: producto.precio_costo,
        importe: redondear(producto.precio_venta * cantidad),
        usa_inventario: producto.usa_inventario ? 1 : 0,
        coctel_id: Number(p.coctel.id) > 0 ? Number(p.coctel.id) : 0,
        coctel_precio: Number(p.coctel.id) > 0 ? null : Number(p.coctel.precio),
        coctel_grupo: Number(p.coctel.grupo),
      });
      continue;
    }
    // Lo que se llevaron prestado y ahora pagan: ya salió del inventario al prestarlo
    let prestamo = null;
    if (p.prestamo_detalle_id != null) {
      const d = db.prepare(
        `SELECT d.*, pr.sucursal_id, pr.folio FROM prestamo_detalle d JOIN prestamos pr ON pr.id = d.prestamo_id WHERE d.id = ?`
      ).get(Number(p.prestamo_detalle_id));
      if (!d || Number(d.sucursal_id) !== Number(sucursalId) || Number(d.producto_id) !== Number(producto.id)) {
        return res.status(400).json({ error: `"${producto.descripcion}" ya no está en ese préstamo` });
      }
      if (cantidad > pendienteDe(d) + 0.0005) {
        return res.status(400).json({ error: `Del préstamo P-${d.folio} solo faltan ${pendienteDe(d)} de "${producto.descripcion}"` });
      }
      prestamo = { detalle_id: Number(d.id), prestamo_id: Number(d.prestamo_id), folio: d.folio };
    }
    // Mayoreo: con F11 en el renglón (o en toda la venta, como antes), o automático al llegar a la
    // cantidad de mayoreo del producto. Un renglón con F11 pone en mayoreo todas las piezas sueltas de ese producto.
    const totalProducto = cantidadPorProducto.get(producto.id) || cantidad;
    const conF11 = Boolean(mayoreo) || partidas.some((x) => Number(x.producto_id) === Number(producto.id) && x.mayoreo
      && !x.caja && !x.coctel && x.prestamo_detalle_id == null);
    const aplicaMayoreo = mayoreoConGanancia(producto)
      && (conF11 || (producto.cantidad_mayoreo > 0 && totalProducto >= producto.cantidad_mayoreo));
    let precio = aplicaMayoreo ? producto.precio_mayoreo : producto.precio_venta;
    const cotizado = cotizacion && cotizacion.vigente ? cotizacion.precios.get(producto.id) : null;
    let deCotizacion = false;
    if (cotizado && totalProducto <= cotizado.cantidad + 1e-9 && cotizado.precio < precio - 0.004) {
      precio = cotizado.precio;
      deCotizacion = true;
    }
    const manual = conPrecioManual(p);
    const normal = precio;
    if (manual) {
      precio = redondear(p.precio_manual);
      if (Number(producto.precio_costo) > 0 && precio + 0.005 < Number(producto.precio_costo)) {
        return res.status(400).json(abajoDelCosto(producto.descripcion, producto.precio_costo));
      }
    }
    const importe = redondear(precio * cantidad);
    renglones.push({
      producto_id: producto.id,
      descripcion: producto.descripcion,
      cantidad,
      precio_unitario: precio,
      precio_lista: producto.precio_venta,
      costo_unitario: producto.precio_costo,
      importe,
      usa_inventario: producto.usa_inventario && !prestamo ? 1 : 0,
      prestamo,
      en_cero: p.en_cero === true,
      precio_manual: manual ? 1 : 0,
      cotizado: deCotizacion && !manual ? 1 : 0,
      descuento: manual && normal > 0 ? redondear((normal - precio) * cantidad) : 0,
      cambio_precio: manual ? { normal: redondear(normal), cobrado: precio, unidad: 'pieza' } : null,
    });
  }

  // Cócteles: las ampolletas (y la jeringa) de un grupo se cobran juntas al precio del cóctel, repartido
  // entre ellas según su precio normal. El inventario descuenta exactamente lo que se usó.
  const grupos = new Map();
  for (const r of renglones) {
    if (!r.coctel_grupo && r.coctel_grupo !== 0) continue;
    if (!grupos.has(r.coctel_grupo)) grupos.set(r.coctel_grupo, { coctelId: r.coctel_id, precio: r.coctel_precio, renglones: [] });
    const g = grupos.get(r.coctel_grupo);
    if (g.coctelId !== r.coctel_id || g.precio !== r.coctel_precio) return res.status(400).json({ error: 'Un cóctel tiene renglones de otro cóctel' });
    g.renglones.push(r);
  }
  for (const g of grupos.values()) {
    // Cóctel armado en la caja (precio elegido: 150, 200 o 250) o, como antes, un producto cóctel del catálogo
    const coctel = g.coctelId ? productos.get(g.coctelId) : { descripcion: 'Cóctel', precio_venta: g.precio, es_coctel: 1 };
    if (!coctel || !coctel.es_coctel) return res.status(400).json({ error: 'Ese cóctel ya no está disponible' });
    if (g.renglones.length < 2) return res.status(400).json({ error: 'Un cóctel lleva por lo menos dos productos' });
    const precioCoctel = redondear(coctel.precio_venta);
    const costoCoctel = redondear(g.renglones.reduce((t, r) => t + (Number(r.costo_unitario) || 0) * r.cantidad, 0));
    if (precioCoctel + 0.005 < costoCoctel) {
      return res.status(400).json({
        error: `El cóctel de ${pesos(precioCoctel)} no se puede vender abajo del costo: lo que lleva cuesta ${pesos(costoCoctel)}`,
        codigo: 'ABAJO_DEL_COSTO',
      });
    }
    const normal = g.renglones.reduce((t, r) => t + r.importe, 0);
    let repartido = 0;
    g.renglones.forEach((r, i) => {
      const ultimo = i === g.renglones.length - 1;
      const parte = ultimo
        ? redondear(precioCoctel - repartido)
        : redondear(normal > 0 ? (precioCoctel * r.importe) / normal : precioCoctel / g.renglones.length);
      repartido = redondear(repartido + parte);
      r.importe = parte;
      r.precio_unitario = redondear(parte / r.cantidad);
      r.precio_lista = r.precio_unitario;
      r.coctel = coctel.descripcion;
    });
  }
  const total = redondear(renglones.reduce((t, r) => t + r.importe, 0));
  if (total > MONTO_MAXIMO) {
    return res.status(400).json({
      error: `Revisa la venta: ${pesos(total)} no puede ser el total (¿se escaneó un código en un precio o en una cantidad?)`,
    });
  }
  // El total que el cajero tiene en la pantalla (y ya le dijo al cliente). Si un precio cambió mientras se
  // armaba la venta no se guarda otra cantidad: la caja pone los precios de hoy y le vuelve a preguntar.
  if (total_esperado != null && Math.abs(Number(total_esperado) - total) >= 0.005) {
    return res.status(409).json({
      error: `Cambió un precio: la venta era de ${pesos(total_esperado)} y ahora es de ${pesos(total)}`,
      codigo: 'PRECIO_CAMBIO',
      total,
      cotizacion: cotizacion ? { vigente: cotizacion.vigente } : null,
    });
  }
  // Nada sale en $0 por descuido: el cajero le pone precio en la venta o confirma que no se cobra
  const enCero = renglones.filter((r) => !r.coctel && !(r.precio_unitario > 0));
  const sinConfirmar = enCero.find((r) => !r.en_cero);
  if (sinConfirmar) {
    return res.status(400).json({
      error: `"${sinConfirmar.descripcion}" no tiene precio: ponle uno con doble clic en el precio`,
      codigo: 'SIN_PRECIO',
    });
  }

  // Cálculo del pago según la forma elegida
  let pagoNum = Number(pago) || 0;
  let cambio = 0;
  let pagoUsd = null;
  let tipoCambio = null;
  let pagoEfectivo = null;
  let pagoTarjeta = null;

  if (forma_pago === 'efectivo') {
    if (!Number.isFinite(pagoNum) || pagoNum + 0.005 < total) {
      return res.status(400).json({ error: 'El pago es menor que el total' });
    }
    pagoNum = redondear(pagoNum);
    cambio = Math.max(redondear(pagoNum - total), 0);
  } else if (forma_pago === 'dolar') {
    tipoCambio = Number(apertura.tipo_cambio) || 0;
    if (!(tipoCambio > 0)) {
      return res.status(400).json({ error: 'No hay tipo de cambio registrado; captura la apertura de caja' });
    }
    pagoUsd = Number(pago_usd);
    if (!Number.isFinite(pagoUsd) || !(pagoUsd > 0)) return res.status(400).json({ error: 'Pago en dólares no válido' });
    pagoUsd = redondear(pagoUsd);
    pagoNum = redondear(pagoUsd * tipoCambio);
    if (pagoNum + 0.005 < total) return res.status(400).json({ error: 'El pago es menor que el total' });
    cambio = Math.max(redondear(pagoNum - total), 0); // el cambio se da en pesos
  } else if (forma_pago === 'mixto') {
    pagoEfectivo = Number(pago_efectivo);
    if (!Number.isFinite(pagoEfectivo) || !(pagoEfectivo > 0) || pagoEfectivo >= total) {
      return res.status(400).json({ error: 'En pago mixto el efectivo debe ser mayor a 0 y menor que el total' });
    }
    pagoEfectivo = redondear(pagoEfectivo);
    pagoTarjeta = redondear(total - pagoEfectivo);
    pagoNum = total;
  } else {
    pagoNum = total; // tarjeta y crédito se cobran exactos
  }
  // Nadie da tanto cambio: es el código de un producto que se escaneó en el campo del pago
  if (cambio > CAMBIO_MAXIMO) {
    return res.status(400).json({
      error: `Revisa el pago: ${pesos(pagoNum)} no puede ser para una venta de ${pesos(total)} (¿se escaneó un producto en ese campo?)`,
      codigo: 'PAGO_EXCESIVO',
    });
  }

  if (forma_pago === 'credito') {
    const cliente = db.prepare('SELECT * FROM clientes WHERE id = ? AND activo = 1').get(cliente_id);
    if (!cliente) return res.status(400).json({ error: 'Cliente no encontrado' });
    if (!cliente.credito_autorizado) {
      return res.status(400).json({ error: 'El cliente no tiene crédito autorizado (lo autoriza un administrador)' });
    }
    const saldo = saldoCliente(cliente.id);
    if (cliente.limite_credito > 0 && saldo + total > cliente.limite_credito + 0.005) {
      return res.status(400).json({
        error: `Se rebasa el límite de crédito del cliente (debe $${saldo.toFixed(2)}, límite $${Number(cliente.limite_credito).toFixed(2)}, disponible $${Math.max(cliente.limite_credito - saldo, 0).toFixed(2)})`,
      });
    }
  }

  // La cotización se aparta antes de guardar la venta, así dos cajas no la cobran dos veces. Se anota antes de mandarla
  // a la central: si se va la luz antes de que el cobro termine, al volver a abrir el programa queda otra vez por cobrar.
  let marca = null;
  if (cotizacion) {
    marca = new Date().toISOString();
    cotizaciones.anotarEnCurso(cotizacion.id, marca);
    try {
      await conCotizacion(() => cotizaciones.apartar(cotizacion.id, req.usuario, marca));
    } catch (error) {
      cotizaciones.quitarEnCurso(cotizacion.id, marca); // si no se supo si quedó apartada, ya quedó para soltarse
      throw error;
    }
  }
  const notaVenta = [cotizacion ? `Cotización folio ${cotizacion.folio}${cotizacion.cliente ? ` · ${cotizacion.cliente}` : ''}` : '',
    String(nota || '').trim()].filter(Boolean).join(' · ').slice(0, 300);

  // 1) Se guarda la venta (así queda apartado el folio). Todavía no se sube a la central (subir = 0): si el inventario
  // falla, se borra aquí y la central nunca la ve; se marca para subir cuando el inventario ya quedó. Queda anotada como
  // en curso: si se va la luz antes de terminar, al volver a abrir el programa se deshace (src/a-medias.js).
  // operacion: la clave con que la caja mandó el cobro (al volver a abrir el programa sabe qué tickets ya se cobraron)
  const claveCobro = typeof req.body?.operacion === 'string' ? req.body.operacion : null;
  let guardada;
  try {
    guardada = db.transaction(() => {
      const siguiente = db
        .prepare('SELECT COALESCE(MAX(folio), 0) + 1 AS f FROM ventas WHERE sucursal_id = ?')
        .get(sucursalId).f;
      const id = db
        .prepare(
          `INSERT INTO ventas (folio, sucursal_id, usuario_id, cliente_id, forma_pago, total, pago, cambio,
             pago_usd, tipo_cambio, pago_efectivo, pago_tarjeta, nota, cotizacion, impresiones, subir, operacion)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`
        )
        .run(
          siguiente, sucursalId, req.usuario.id, forma_pago === 'credito' ? Number(cliente_id) : null,
          forma_pago, total, pagoNum, cambio, pagoUsd, tipoCambio, pagoEfectivo, pagoTarjeta, notaVenta,
          cotizacion ? JSON.stringify({ id: cotizacion.id, folio: cotizacion.folio, marca }) : null, claveCobro
        ).lastInsertRowid;
      const insDetalle = db.prepare(
        `INSERT INTO venta_detalle (venta_id, producto_id, descripcion, cantidad, precio_unitario, costo_unitario,
           importe, descuenta_inventario, precio_lista, coctel, coctel_grupo, cajas, precio_manual, descuento, prestamo_detalle_id, cotizado)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const cobrarPrestamo = db.prepare(
        'UPDATE prestamo_detalle SET cobrado = cobrado + @cantidad WHERE id = @id AND cantidad - devuelto - cobrado >= @cantidad - 0.0005'
      );
      const anotarCobro = db.prepare(
        "INSERT INTO prestamo_movimientos (prestamo_id, detalle_id, tipo, cantidad, venta_id, usuario_id) VALUES (?, ?, 'cobro', ?, ?, ?)"
      );
      for (const r of renglones) {
        insDetalle.run(id, r.producto_id, r.descripcion, r.cantidad, r.precio_unitario, r.costo_unitario, r.importe,
          r.usa_inventario, r.precio_lista, r.coctel || '', r.coctel ? r.coctel_grupo : null, r.cajas ?? null, r.precio_manual || 0,
          r.descuento || 0, r.prestamo ? r.prestamo.detalle_id : null, r.cotizado || 0);
        if (r.prestamo) {
          if (!cobrarPrestamo.run({ id: r.prestamo.detalle_id, cantidad: r.cantidad }).changes) {
            throw new ErrorApp(`El préstamo P-${r.prestamo.folio} cambió (¿ya lo regresaron o lo cobraron?): vuelve a cargarlo`);
          }
          anotarCobro.run(r.prestamo.prestamo_id, r.prestamo.detalle_id, r.cantidad, id, req.usuario.id);
        }
      }
      return { ventaId: id, folio: siguiente, enCurso: aMedias.empezar('cobro', id) };
    })();
  } catch (error) {
    if (cotizacion) await cotizaciones.soltar(cotizacion.id, marca);
    throw error;
  }
  const { ventaId, folio, enCurso } = guardada;

  // 2) Se descuenta el inventario (en la central si hay internet; si no, queda en cola)
  const porProducto = new Map();
  for (const r of renglones) {
    if (!r.usa_inventario) continue;
    porProducto.set(r.producto_id, redondearCantidad((porProducto.get(r.producto_id) || 0) + r.cantidad));
  }
  const movimientos = [...porProducto].map(([productoId, cantidad]) => ({
    producto_id: productoId,
    sucursal_id: sucursalId,
    tipo: 'venta',
    cantidad,
    nota: `Venta folio ${folio}`,
    validar: !enLaMano.has(Number(productoId)),
  }));
  let plan;
  let existencias = [];
  try {
    plan = await inventario.preparar(movimientos, { usuarioId: req.usuario.id, permitirSinConexion: true, enCurso });
  } catch (error) {
    borrarVenta(ventaId);
    if (cotizacion) await cotizaciones.soltar(cotizacion.id, marca);
    aMedias.terminar(enCurso);
    throw error;
  }
  try {
    existencias = db.transaction(() => {
      const quedan = plan.aplicarLocal();
      // Ya quedó: ahora sí se suben la venta y el préstamo que cobró, y la cotización se queda vendida
      db.prepare('UPDATE ventas SET subir = 1 WHERE id = ?').run(ventaId);
      db.prepare("UPDATE prestamos SET subir = 1 WHERE id IN (SELECT prestamo_id FROM prestamo_movimientos WHERE venta_id = ? AND tipo = 'cobro')")
        .run(ventaId);
      if (cotizacion) cotizaciones.quitarEnCurso(cotizacion.id, marca);
      aMedias.terminar(enCurso);
      return quedan;
    })();
  } catch (error) {
    borrarVenta(ventaId);
    await plan.revertir();
    if (cotizacion) await cotizaciones.soltar(cotizacion.id, marca);
    aMedias.terminar(enCurso);
    throw error;
  }
  // Se vendió más de lo que había en el sistema: el jefe lo ve para que se cuente ese producto
  const deMas = existencias.filter((e) => e.existencia < -0.0005).map((e) => {
    const vendido = porProducto.get(e.producto_id);
    return { producto_id: e.producto_id, producto: productos.get(e.producto_id).descripcion, habia: redondearCantidad(e.existencia + vendido), vendido };
  });
  if (deMas.length) {
    bitacora.registrar({
      usuario: req.usuario,
      sucursal_id: sucursalId,
      tipo: 'venta_sin_existencia',
      descripcion: `Folio ${folio}: ${deMas.map((d) => `${d.producto} (en el sistema había ${d.habia} y se vendió ${d.vendido})`).join(', ')}`,
      detalle: { venta_id: ventaId, folio, renglones: deMas },
      alerta: true,
    });
  }
  // Los precios cambiados en la venta quedan en el registro de cambios (el jefe los ve)
  const cambiados = renglones.filter((r) => r.cambio_precio);
  if (cambiados.length) {
    const cajasDe = (r) => (r.cajas ? r.cajas : r.cantidad);
    const descuento = redondear(cambiados.reduce((t, r) => t + r.descuento, 0));
    bitacora.registrar({
      usuario: req.usuario,
      sucursal_id: sucursalId,
      tipo: 'precio_en_venta',
      descripcion: `Folio ${folio}: ${cambiados.map((r) => `${r.descripcion} ${r.cambio_precio.normal > 0 ? pesos(r.cambio_precio.normal) : 'sin precio'} → ${pesos(r.cambio_precio.cobrado)}`
        + `${r.cambio_precio.unidad === 'caja' ? ' la caja' : ''}${cajasDe(r) !== 1 ? ` (${cajasDe(r)})` : ''}`).join(', ')}`
        + `${descuento > 0 ? `; descuento ${pesos(descuento)}` : descuento < 0 ? `; ${pesos(-descuento)} más caro` : ''}`,
      detalle: {
        venta_id: ventaId,
        folio,
        descuento,
        renglones: cambiados.map((r) => ({ producto: r.descripcion, cantidad: cajasDe(r), ...r.cambio_precio })),
      },
      alerta: descuento > 0.005 || cambiados.some((r) => !(r.cambio_precio.normal > 0)), // a ese producto le falta su precio
    });
  }
  if (enCero.length) {
    bitacora.registrar({
      usuario: req.usuario,
      sucursal_id: sucursalId,
      tipo: 'venta_en_cero',
      descripcion: `Folio ${folio}: no se cobró ${enCero.map((r) => `${r.descripcion}${r.cantidad !== 1 ? ` (${r.cantidad})` : ''}`).join(', ')}`,
      detalle: { venta_id: ventaId, folio, renglones: enCero.map((r) => ({ producto: r.descripcion, cantidad: r.cantidad })) },
      alerta: true,
    });
  }

  if (cotizacion) {
    // La venta ya quedó: si no se puede anotar el folio, la cotización igual queda como vendida
    await cotizaciones.confirmarVenta(cotizacion.id, marca, folio).catch((error) => {
      console.error('No se pudo anotar el folio de venta en la cotización:', error.message);
    });
  }

  res.json({
    ok: true,
    ventaId,
    folio,
    total,
    cambio,
    inventarioPendiente: plan.pendiente,
    inventarioSincronizado: !plan.pendiente,
    avisoSincronizacion: plan.pendiente ? AVISO_SIN_CONEXION : null,
    cotizacion: cotizacion ? { id: cotizacion.id, folio: cotizacion.folio, vigente: cotizacion.vigente } : null,
  });
}));

// Al abrir el programa la caja pregunta por las claves de sus tickets sin cobrar: cuáles ya se habían cobrado y qué se
// deshizo al arrancar porque se quedó a medias (src/a-medias.js)
router.post('/cobros', (req, res) => {
  res.json(aMedias.revisarClaves(req.body?.claves, Number(req.usuario.sucursal_id)));
});

// Última venta de la sucursal (para reimprimir el último ticket)
router.get('/ultima', (req, res) => {
  const venta = db
    .prepare('SELECT id FROM ventas WHERE sucursal_id = ? AND devolucion_de IS NULL ORDER BY id DESC LIMIT 1')
    .get(req.usuario.sucursal_id);
  if (!venta) return res.status(404).json({ error: 'Todavía no hay ventas en esta sucursal' });
  res.json(venta);
});

function ventaPermitida(req) {
  const venta = cargarVenta(req.params.id);
  if (!venta) throw new ErrorApp('Venta no encontrada', { status: 404 });
  if (venta.sucursal_id !== Number(req.usuario.sucursal_id) && !(req.usuario.rol === 'admin' && req.usuario.es_central)) {
    throw new ErrorApp('Esa venta es de otra sucursal', { status: 403 });
  }
  return venta;
}

// Datos completos de una venta
router.get('/:id', manejar(async (req, res) => {
  res.json(ventaPermitida(req));
}));

// Se va a imprimir su ticket: regresa la venta y si es una copia (ya se había impreso). Si la impresora falló
// (fallo: true), esa vez no cuenta.
router.post('/:id/impresion', manejar(async (req, res) => {
  const venta = ventaPermitida(req);
  const fallo = Boolean(req.body && req.body.fallo);
  db.prepare('UPDATE ventas SET impresiones = MAX(0, COALESCE(impresiones, 1) + ?) WHERE id = ?').run(fallo ? -1 : 1, venta.id);
  res.json({ ...venta, copia: venta.impresiones == null || venta.impresiones > 0 });
}));

// Cancelar una venta del turno (todavía sin corte): la mercancía regresa al inventario y, si se cobró con una
// cotización, esta vuelve a quedar por cobrar
router.post('/:id/cancelar', manejar(async (req, res) => {
  const venta = db.prepare('SELECT * FROM ventas WHERE id = ?').get(req.params.id);
  if (!venta) return res.status(404).json({ error: 'Venta no encontrada' });
  if (venta.sucursal_id !== Number(req.usuario.sucursal_id)) {
    return res.status(403).json({ error: 'Solo se pueden cancelar ventas de tu sucursal' });
  }
  if (venta.cancelada) return res.status(400).json({ error: 'Esta venta ya estaba cancelada' });
  if (venta.devolucion_de) return res.status(400).json({ error: 'Una devolución no se cancela: si el cliente se lo lleva otra vez, cóbralo de nuevo' });
  if (venta.corte_id) {
    return res.status(400).json({ error: 'Esta venta ya entró en un corte de caja; ya no se puede cancelar. Usa Devolver productos' });
  }
  if (db.prepare('SELECT 1 FROM ventas WHERE devolucion_de = ?').get(venta.id)) {
    return res.status(400).json({ error: 'De esta venta ya se devolvió algo: usa Devolver productos para lo que falta' });
  }
  const motivo = String(req.body?.motivo || '').trim().slice(0, 300);
  if (!motivo) return res.status(400).json({ error: 'Escribe el motivo de la cancelación' });

  // Se marca primero para que dos clics no regresen la mercancía dos veces. Queda anotada como en curso: si se va la luz
  // antes de terminar, al volver a abrir el programa la venta vuelve a quedar como estaba (src/a-medias.js)
  const enCurso = db.transaction(() => {
    const tomada = db
      .prepare(
        `UPDATE ventas SET cancelada = 1, cancelada_por = ?, cancelada_fecha = datetime('now', 'localtime'),
           motivo_cancelacion = ?
         WHERE id = ? AND cancelada = 0 AND corte_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM ventas dv WHERE dv.devolucion_de = ventas.id)`
      )
      .run(req.usuario.id, motivo, venta.id).changes;
    return tomada ? aMedias.empezar('cancelacion', venta.id) : null;
  })();
  if (!enCurso) return res.status(400).json({ error: 'La venta ya fue cancelada o ya entró en un corte' });
  // No se pudo: la venta vuelve a quedar como estaba y deja de estar en curso, en un solo paso
  const desCancelar = () => db.transaction(() => {
    db.prepare("UPDATE ventas SET cancelada = 0, cancelada_por = NULL, cancelada_fecha = NULL, motivo_cancelacion = '' WHERE id = ?")
      .run(venta.id);
    aMedias.terminar(enCurso);
  })();

  const partidas = db
    .prepare(
      `SELECT d.producto_id, SUM(d.cantidad) AS cantidad
       FROM venta_detalle d LEFT JOIN productos p ON p.id = d.producto_id
       WHERE d.venta_id = ? AND d.producto_id <> 0 AND COALESCE(d.descuenta_inventario, p.usa_inventario, 0) = 1
       GROUP BY d.producto_id`
    )
    .all(venta.id);
  const deUnPrestamo = db.prepare('SELECT cantidad, prestamo_detalle_id FROM venta_detalle WHERE venta_id = ? AND prestamo_detalle_id IS NOT NULL').all(venta.id);
  const cotizacion = venta.cotizacion ? JSON.parse(venta.cotizacion) : null;
  let plan;
  try {
    plan = await inventario.preparar(
      partidas.map((p) => ({
        producto_id: p.producto_id,
        sucursal_id: venta.sucursal_id,
        tipo: 'entrada',
        cantidad: p.cantidad,
        nota: `Cancelación de la venta folio ${venta.folio}`,
      })),
      { usuarioId: req.usuario.id, permitirSinConexion: true, enCurso }
    );
  } catch (error) {
    desCancelar();
    throw error;
  }
  try {
    db.transaction(() => {
      plan.aplicarLocal();
      for (const l of deUnPrestamo) {
        db.prepare('UPDATE prestamo_detalle SET cobrado = MAX(0, cobrado - ?) WHERE id = ?').run(l.cantidad, l.prestamo_detalle_id);
        db.prepare("UPDATE prestamo_movimientos SET anulado = 1 WHERE venta_id = ? AND detalle_id = ? AND tipo = 'cobro'").run(venta.id, l.prestamo_detalle_id);
        db.prepare('UPDATE prestamos SET subir = 1 WHERE id = (SELECT prestamo_id FROM prestamo_detalle WHERE id = ?)').run(l.prestamo_detalle_id);
        // Vuelve a deber ese producto: si ya lo habían dado de baja, regresa a la lista de clientes
        db.prepare(
          `UPDATE clientes SET activo = 1 WHERE activo = 0 AND id =
             (SELECT p.cliente_id FROM prestamos p JOIN prestamo_detalle d ON d.prestamo_id = p.id WHERE d.id = ?)`
        ).run(l.prestamo_detalle_id);
      }
      // La cotización vuelve a quedar por cobrar (sin internet, en cuanto vuelva)
      if (cotizacion) cotizaciones.anotarPorSoltar(cotizacion.id, cotizacion.marca);
      aMedias.terminar(enCurso);
    })();
  } catch (error) {
    await plan.revertir();
    desCancelar();
    throw error;
  }
  const disponible = cotizacion && await cotizaciones.soltar(cotizacion.id, cotizacion.marca);
  bitacora.registrar({
    usuario: req.usuario, sucursal_id: venta.sucursal_id, tipo: 'venta_cancelada',
    descripcion: `Folio ${venta.folio} por $${Number(venta.total).toFixed(2)} (${venta.forma_pago}): ${motivo}`
      + `${cotizacion ? ` · la cotización folio ${cotizacion.folio} vuelve a quedar por cobrar` : ''}`,
    detalle: { venta_id: venta.id, folio: venta.folio, total: venta.total, forma_pago: venta.forma_pago, motivo, vendio: venta.usuario_id },
    alerta: true,
  });
  res.json({
    ok: true, venta: cargarVenta(venta.id), cotizacion: cotizacion ? { id: cotizacion.id, folio: cotizacion.folio, disponible } : null,
  });
}));

// Devolver uno o varios productos de una venta, también de otro día (aunque ya tenga su corte). Se guarda como
// una venta en negativo de hoy: el dinero sale de la caja de hoy en efectivo, o si fue a crédito se descuenta de
// lo que debe el cliente. El corte de aquel día no cambia.
//   partidas: [{ detalle_id, cantidad }] (en piezas, o en cajas si se vendió por caja), motivo,
//   al_anaquel: false si no se puede volver a vender (abierto o dañado): entra y sale del inventario
router.post('/:id/devolver', manejar(async (req, res) => {
  const venta = db.prepare('SELECT * FROM ventas WHERE id = ?').get(req.params.id);
  if (!venta) return res.status(404).json({ error: 'Venta no encontrada' });
  const sucursalId = Number(req.usuario.sucursal_id);
  if (venta.sucursal_id !== sucursalId) return res.status(403).json({ error: 'Solo se puede devolver lo que vendió tu sucursal' });
  if (venta.cancelada) return res.status(400).json({ error: 'Esta venta está cancelada: ya se devolvió completa' });
  if (venta.devolucion_de) return res.status(400).json({ error: 'Esta ya es una devolución' });
  const motivo = String(req.body?.motivo || '').trim().slice(0, 200);
  if (!motivo) return res.status(400).json({ error: 'Escribe el motivo de la devolución' });
  const pedidas = Array.isArray(req.body?.partidas) ? req.body.partidas : [];
  if (!pedidas.length || pedidas.length > 500) return res.status(400).json({ error: 'Elige qué productos se devuelven' });
  if (new Set(pedidas.map((p) => Number(p?.detalle_id))).size !== pedidas.length) return res.status(400).json({ error: 'Un producto viene repetido en la devolución' });
  if (!aperturaVigente(req.sesionToken, sucursalId)) {
    return res.status(400).json({ error: 'Registra la apertura de caja antes de hacer una devolución', codigo: 'SIN_APERTURA' });
  }
  const aCredito = venta.forma_pago === 'credito';
  const alAnaquel = req.body?.al_anaquel !== false;

  // Se revisa y se guarda en un solo paso, así dos clics no devuelven lo mismo dos veces
  const hecha = db.transaction(() => {
    const devuelto = devueltoDe(venta.id);
    const renglones = pedidas.map((p) => {
      const d = db
        .prepare(
          `SELECT d.*, COALESCE(d.descuenta_inventario, p.usa_inventario, 0) AS salio, p.usa_inventario
           FROM venta_detalle d LEFT JOIN productos p ON p.id = d.producto_id WHERE d.id = ? AND d.venta_id = ?`
        )
        .get(Number(p?.detalle_id), venta.id);
      if (!d) throw new ErrorApp('Ese producto no es de esta venta');
      if (d.coctel) throw new ErrorApp(`"${d.descripcion}" va en un cóctel: no se devuelve por separado`);
      const cantidad = redondearCantidad(p.cantidad);
      if (!(cantidad > 0)) throw new ErrorApp(`Cantidad no válida de "${d.descripcion}"`);
      if (d.cajas && !Number.isInteger(cantidad)) throw new ErrorApp('Las cajas se devuelven completas');
      const ya = devuelto.get(d.id) || { unidades: 0, piezas: 0, importe: 0 };
      const vendidas = d.cajas || d.cantidad;
      const quedan = redondearCantidad(vendidas - ya.unidades);
      if (cantidad > quedan + 0.0005) {
        throw new ErrorApp(quedan > 0 ? `De "${d.descripcion}" solo se pueden devolver ${quedan}` : `"${d.descripcion}" ya se había devuelto`);
      }
      // Con lo último se regresa lo que falta, para que los centavos cuadren con lo que se cobró
      const todo = cantidad >= quedan - 0.0005;
      const falta = redondear(d.importe - ya.importe);
      return {
        d, cantidad,
        piezas: todo ? redondearCantidad(d.cantidad - ya.piezas) : redondearCantidad((d.cantidad / vendidas) * cantidad),
        importe: todo ? falta : Math.min(falta, redondear((d.importe / vendidas) * cantidad)),
        // Lo que se cobró de un préstamo no salió del inventario con la venta, pero ahora sí entra
        entra: d.producto_id !== catalogo.ID_ARTICULO_COMUN && (d.prestamo_detalle_id != null ? d.usa_inventario === 1 : d.salio === 1),
      };
    });
    const total = redondear(renglones.reduce((t, r) => t + r.importe, 0));
    if (!(total > 0)) throw new ErrorApp('Eso no se cobró: no hay dinero que devolver');
    if (!aCredito) {
      const disponible = resumenPendiente(sucursalId).efectivo_esperado;
      if (total > disponible + 0.005) {
        throw new ErrorApp(`No hay tanto efectivo en caja para devolver ${pesos(total)} (se esperan ${pesos(disponible)})`, { codigo: 'SIN_EFECTIVO' });
      }
    }
    const folio = db.prepare('SELECT COALESCE(MAX(folio), 0) + 1 AS f FROM ventas WHERE sucursal_id = ?').get(sucursalId).f;
    const id = db
      .prepare(
        `INSERT INTO ventas (folio, sucursal_id, usuario_id, cliente_id, forma_pago, total, pago, cambio, nota, impresiones, devolucion_de, subir)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, 0)`
      )
      .run(folio, sucursalId, req.usuario.id, aCredito ? venta.cliente_id : null, aCredito ? 'credito' : 'efectivo', -total, -total,
        `Devolución de la venta folio ${venta.folio}: ${motivo}`, venta.id).lastInsertRowid;
    const insertar = db.prepare(
      `INSERT INTO venta_detalle (venta_id, producto_id, descripcion, cantidad, precio_unitario, costo_unitario, importe,
         descuenta_inventario, precio_lista, cajas, devuelve_detalle_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of renglones) {
      insertar.run(id, r.d.producto_id, r.d.descripcion, -r.piezas, r.d.precio_unitario, r.d.costo_unitario, -r.importe,
        r.entra ? 1 : 0, r.d.precio_unitario, r.d.cajas ? -r.cantidad : null, r.d.id);
    }
    // Como el cobro: si se va la luz antes de terminar, al volver a abrir el programa se deshace (src/a-medias.js)
    return { id: Number(id), folio, total, renglones, enCurso: aMedias.empezar('devolucion', id) };
  })();

  const entradas = new Map();
  for (const r of hecha.renglones) if (r.entra) entradas.set(r.d.producto_id, redondearCantidad((entradas.get(r.d.producto_id) || 0) + r.piezas));
  const nota = `Devolución de la venta folio ${venta.folio}`;
  const movimientos = [...entradas].flatMap(([productoId, cantidad]) => {
    const m = { producto_id: productoId, sucursal_id: sucursalId, cantidad, validar: false };
    return [{ ...m, tipo: 'entrada', nota }, ...(alAnaquel ? [] : [{ ...m, tipo: 'salida', nota: `${nota}: no se puede volver a vender` }])];
  });
  let plan;
  try {
    plan = await inventario.preparar(movimientos, { usuarioId: req.usuario.id, permitirSinConexion: true, enCurso: hecha.enCurso });
  } catch (error) {
    borrarVenta(hecha.id);
    aMedias.terminar(hecha.enCurso);
    throw error;
  }
  try {
    db.transaction(() => {
      plan.aplicarLocal();
      // Como la venta: se sube hasta que el inventario quedó
      db.prepare('UPDATE ventas SET subir = 1 WHERE id = ?').run(hecha.id);
      aMedias.terminar(hecha.enCurso);
    })();
  } catch (error) {
    borrarVenta(hecha.id);
    await plan.revertir();
    aMedias.terminar(hecha.enCurso);
    throw error;
  }

  const saldo = aCredito ? saldoCliente(venta.cliente_id) : null;
  bitacora.registrar({
    usuario: req.usuario, sucursal_id: sucursalId, tipo: 'devolucion',
    descripcion: `${pesos(hecha.total)} ${aCredito ? 'descontados de la cuenta del cliente' : 'en efectivo'} de la venta folio ${venta.folio}`
      + `${venta.fecha.slice(0, 10) === new Date().toLocaleDateString('sv-SE') ? '' : ` del ${venta.fecha.slice(0, 10)}`}: `
      + `${hecha.renglones.map((r) => `${r.cantidad} ${r.d.cajas ? 'caja(s) de ' : ''}${r.d.descripcion}`).join(', ')}. ${motivo}`
      + `${alAnaquel ? '' : ' · no se puede volver a vender'}`,
    detalle: {
      venta_id: venta.id, folio: venta.folio, devolucion_id: hecha.id, devolucion_folio: hecha.folio, total: hecha.total, forma_pago: venta.forma_pago,
      motivo, vendio: venta.usuario_id, al_anaquel: alAnaquel,
      renglones: hecha.renglones.map((r) => ({ producto: r.d.descripcion, cantidad: r.cantidad, importe: r.importe })),
    },
    alerta: true,
  });
  res.json({ ok: true, id: hecha.id, folio: hecha.folio, total: hecha.total, a_credito: aCredito, saldo_cliente: saldo });
}));

// Ventas del día de la sucursal del usuario
router.get('/', (req, res) => {
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(req.query.fecha || '') ? req.query.fecha : new Date().toLocaleDateString('sv-SE');
  const ventas = db
    .prepare(
      `SELECT v.id, v.folio, v.fecha, v.forma_pago, v.total, v.pago, v.cambio, v.pago_usd, v.pago_efectivo,
              v.pago_tarjeta, v.cancelada, v.corte_id, v.nota, v.devolucion_de,
              (SELECT -SUM(dv.total) FROM ventas dv WHERE dv.devolucion_de = v.id) AS devuelto,
              u.nombre AS cajero, c.nombre AS cliente,
              (SELECT COALESCE(SUM(d.cantidad), 0) FROM venta_detalle d WHERE d.venta_id = v.id) AS articulos
       FROM ventas v
       JOIN usuarios u ON u.id = v.usuario_id
       LEFT JOIN clientes c ON c.id = v.cliente_id
       WHERE v.sucursal_id = ? AND date(v.fecha) = ?
       ORDER BY v.id DESC`
    )
    .all(req.usuario.sucursal_id, fecha);
  res.json(ventas);
});

module.exports = router;
module.exports.saldoCliente = saldoCliente;
