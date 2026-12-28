// Pantalla de venta (estilo Eleventa)
//
// Varias ventas abiertas a la vez, en pestañas ("tickets"), como en Eleventa: mientras un cliente
// busca su dinero se puede atender al siguiente. Las ventas sin cobrar se guardan en esta
// computadora: si se cierra el programa (o se va la luz), siguen ahí al volver a abrirlo.
const MAX_TICKETS = 10;
const Tickets = { lista: [], actual: 0 };

function ticketNuevo() {
  const usados = new Set(Tickets.lista.map((t) => t.numero));
  let numero = 1;
  while (usados.has(numero)) numero += 1;
  return {
    numero,
    nombre: '', // opcional, por ejemplo el nombre del cliente
    carrito: [], // { producto, cantidad }
    filaSeleccionada: -1,
    mayoreo: false, // (de antes: F11 ponía mayoreo a toda la venta; ahora va en cada renglón, r.mayoreo)
    clienteSugerido: null, // al cobrar un préstamo, el cliente ya sale elegido para el crédito
    // Cotización cargada desde "Cotizaciones": { id, folio, cliente, vigente, vigente_hasta, precios: Map(producto -> { precio, cantidad }) }
    cotizacion: null,
  };
}

Tickets.lista.push(ticketNuevo());
let Venta = Tickets.lista[0]; // la venta de la pestaña que se está viendo

const NOMBRES_FORMA_PAGO = {
  efectivo: 'Efectivo',
  dolar: 'Dólares',
  tarjeta: 'Tarjeta',
  mixto: 'Mixto',
  credito: 'Crédito',
};

function redondear2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

// Venta por caja: el producto dice cuántas piezas trae su caja y el precio de la caja completa.
// El inventario siempre va en piezas: una caja vendida descuenta todas sus piezas.
const vendeCaja = (producto) => !producto.comun && Number(producto.piezas_caja) >= 2 && Number(producto.precio_caja) > 0;
// Renglón normal: ni caja completa, ni parte de un cóctel, ni lo de un préstamo (solo estos cuentan para
// mayoreo y cotización)
const suelto = (r) => !r.caja && !r.coctel && !r.prestamo;
// Piezas que salen del inventario por un renglón
const piezasRenglon = (r) => (r.caja ? r.cantidad * Number(r.producto.piezas_caja) : r.cantidad);

// Piezas sueltas del mismo producto en toda la venta (para el mayoreo por cantidad)
function piezasDe(producto, t = Venta) {
  return t.carrito.filter((r) => r.producto.id === producto.id && suelto(r)).reduce((s, r) => s + r.cantidad, 0);
}

// Mayoreo con F11 en el renglón, o automático al llegar a la cantidad de mayoreo del producto
function aplicaMayoreo(producto, t = Venta) {
  if (producto.comun || producto.precio_mayoreo == null) return false;
  if (t.carrito.some((r) => r.producto.id === producto.id && suelto(r) && r.mayoreo)) return true;
  return Number(producto.cantidad_mayoreo) > 0 && piezasDe(producto, t) >= Number(producto.cantidad_mayoreo);
}

function precioNormal(producto, t = Venta) {
  return aplicaMayoreo(producto, t) ? Number(producto.precio_mayoreo) : Number(producto.precio_venta);
}

// Con una cotización vigente se respeta su precio (o el de hoy, si es más bajo), siempre que no se
// lleven más piezas de las cotizadas. El servidor aplica la misma regla al cobrar.
function precioCotizado(producto, t = Venta) {
  const c = t.cotizacion;
  if (!c || !c.vigente || producto.comun) return null;
  const cotizado = c.precios.get(producto.id);
  if (!cotizado || piezasDe(producto, t) > cotizado.cantidad + 1e-9) return null;
  return cotizado.precio;
}

function precioUnitario(producto, t = Venta) {
  const normal = precioNormal(producto, t);
  const cotizado = precioCotizado(producto, t);
  return cotizado != null ? Math.min(normal, cotizado) : normal;
}

// Precio normal de un renglón: la caja completa a su precio; suelto, el de la pieza (con mayoreo o cotización)
function precioNormalRenglon(r, t = Venta) {
  return r.caja ? Number(r.producto.precio_caja) : precioUnitario(r.producto, t);
}
// El que se cobra: el normal, o el que se cambió en esta venta (doble clic en el precio)
function precioRenglon(r, t = Venta) {
  return r.precioManual != null ? Number(r.precioManual) : precioNormalRenglon(r, t);
}
// Costo de lo que se cobra en un renglón (una pieza o la caja completa): no se vende abajo de él
const costoRenglon = (r) => (r.producto.comun ? 0 : (Number(r.producto.precio_costo) || 0) * (r.caja ? Number(r.producto.piezas_caja) : 1));
const importeRenglon = (r, t = Venta) => redondear2(precioRenglon(r, t) * r.cantidad);

// Cócteles de la venta (número de grupo -> { id, grupo, descripcion, precio, renglones })
function coctelesDe(t = Venta) {
  const grupos = new Map();
  for (const r of t.carrito) {
    if (!r.coctel) continue;
    if (!grupos.has(r.coctel.grupo)) grupos.set(r.coctel.grupo, { ...r.coctel, renglones: [] });
    grupos.get(r.coctel.grupo).renglones.push(r);
  }
  return grupos;
}

// Un cóctel lleva por lo menos dos productos: si le quitaron renglones, lo que queda vuelve a su precio
function revisarCocteles(t = Venta) {
  for (const g of coctelesDe(t).values()) {
    if (g.renglones.length < 2) g.renglones.forEach((r) => delete r.coctel);
  }
}

// Lo suelto y las cajas a su precio; cada cóctel a su precio (lo que lleva no se cobra aparte)
function totalVenta(t = Venta) {
  const sueltos = t.carrito.filter((r) => !r.coctel).reduce((suma, r) => suma + importeRenglon(r, t), 0);
  const cocteles = [...coctelesDe(t).values()].reduce((suma, g) => suma + Number(g.precio), 0);
  return redondear2(sueltos + cocteles);
}

const articulosDe = (t) => Math.round(t.carrito.reduce((s, r) => s + piezasRenglon(r), 0) * 1000) / 1000;
const ticketVacio = (t) => t.carrito.length === 0 && !t.cotizacion;
const nombreTicket = (t) => t.nombre || `Ticket ${t.numero}`;

// Existencia del producto en la sucursal del usuario
function existenciaLocal(producto) {
  if (!producto.usa_inventario || producto.comun) return Infinity;
  if (producto.existencia_local != null) return Number(producto.existencia_local);
  if (producto.existencias) {
    const e = producto.existencias.find((x) => x.sucursal_id === App.usuario.sucursal_id);
    return e ? e.existencia : 0;
  }
  return Infinity;
}

function filaVenta(r, i) {
  const enCoctel = Boolean(r.coctel);
  const precio = precioRenglon(r);
  const especial = r.precioManual != null;
  const cotizado = suelto(r) && !especial ? precioCotizado(r.producto) : null;
  const mayoreo = suelto(r) && !especial && cotizado == null && aplicaMayoreo(r.producto);
  const cotizadoAqui = suelto(r) && Venta.cotizacion && Venta.cotizacion.precios.get(r.producto.id);
  const pasado = Venta.cotizacion && Venta.cotizacion.vigente && cotizadoAqui && cotizado == null;
  const piezasCaja = Number(r.producto.piezas_caja);
  // Lo que llega en caja con piezas sin código (ej. ampolletas): se cobra suelto o la caja completa
  const presentacion = vendeCaja(r.producto) && !enCoctel && !r.prestamo
    ? ` <button type="button" class="boton-presentacion" data-caja="${i}">${r.caja
      ? `Vender suelta · ${dinero(r.producto.precio_venta)} c/u`
      : `Vender caja c/${piezasCaja} · ${dinero(r.producto.precio_caja)}`}</button>`
    : '';
  return `<tr data-indice="${i}" class="${i === Venta.filaSeleccionada ? 'seleccionado' : ''}${enCoctel ? ' en-coctel' : ''}">
    <td class="col-cant"><input type="number" class="cantidad" min="${r.caja ? 1 : 0.01}" step="${r.caja ? 1 : 'any'}" value="${r.cantidad}" data-indice="${i}" aria-label="${r.caja ? 'Cajas' : 'Cantidad'}">${r.caja ? `<small class="unidad-caja">caja${r.cantidad === 1 ? '' : 's'}</small>` : ''}</td>
    <td>${escaparHtml(r.producto.descripcion)}${r.caja ? ` <span class="chip enviado">Caja c/${piezasCaja}</span>` : ''}${mayoreo ? ' <span class="chip enviado">Mayoreo</span>' : ''}${cotizado != null ? ' <span class="chip ok">Precio cotizado</span>' : ''}${pasado && !especial ? ` <span class="chip pendiente" title="Se cotizaron ${cotizadoAqui.cantidad}">Más de lo cotizado: precio normal</span>` : ''}${especial ? ' <span class="chip ok">Precio especial</span>' : ''}${r.prestamo ? ` <span class="chip pendiente" title="Ya salió del inventario cuando se prestó">Préstamo P-${r.prestamo.folio}</span>` : ''}${presentacion}</td>
    <td class="num ${enCoctel ? '' : 'col-precio'}" ${enCoctel ? '' : 'title="Doble clic para cambiar el precio solo en esta venta"'}>${enCoctel ? '<small class="texto-suave">en el cóctel</small>'
      : `${dinero(precio)}${especial ? `<small class="precio-antes">antes ${dinero(precioNormalRenglon(r))}</small>` : ''}`}</td>
    <td class="num col-importe">${enCoctel ? '' : dinero(importeRenglon(r))}</td>
    <td><button class="boton-quitar" data-indice="${i}" title="Quitar renglón"><svg class="icono"><use href="#i-x"/></svg></button></td>
  </tr>`;
}

// Encabezado de un cóctel: su nombre y su precio; lo que lleva va debajo
function filaCoctel(g) {
  return `<tr class="fila-coctel">
    <td class="col-cant"><b>1</b></td>
    <td><b>${escaparHtml(g.descripcion)}</b> <small class="texto-suave">${g.renglones.length} productos · la aplicación no se cobra</small>
      <button type="button" class="boton-presentacion" data-quitar-coctel="${g.grupo}" title="Lo que lleva vuelve a su precio normal">Quitar cóctel</button></td>
    <td class="num">${dinero(g.precio)}</td>
    <td class="num col-importe">${dinero(g.precio)}</td>
    <td></td>
  </tr>`;
}

function pintarVenta() {
  revisarCocteles();
  const cuerpo = document.getElementById('cuerpo-venta');
  const grupos = coctelesDe();
  const pintados = new Set();
  cuerpo.innerHTML = Venta.carrito
    .map((r, i) => {
      let encabezado = '';
      if (r.coctel && !pintados.has(r.coctel.grupo)) {
        pintados.add(r.coctel.grupo);
        encabezado = filaCoctel(grupos.get(r.coctel.grupo));
      }
      return encabezado + filaVenta(r, i);
    })
    .join('');
  // El renglón elegido (normalmente el que se acaba de agregar) siempre a la vista: el ticket se desliza por dentro
  const elegida = cuerpo.querySelector('tr.seleccionado');
  if (elegida) elegida.scrollIntoView({ block: 'nearest' });
  const articulos = articulosDe(Venta);
  const total = totalVenta();
  document.getElementById('total-venta').textContent = dinero(total);
  document.getElementById('articulos-venta').textContent = `${articulos} artículo${articulos === 1 ? '' : 's'}`;
  const tipoCambio = App.apertura?.tipo_cambio || 0;
  document.getElementById('total-dolares').textContent =
    tipoCambio > 0 ? `≈ ${(total / tipoCambio).toFixed(2)} USD (T.C. $${tipoCambio.toFixed(2)})` : '';
  document.getElementById('indicador-mayoreo').hidden = true; // el mayoreo se marca en cada renglón
  pintarFranjaCotizacion();
  pintarPestanas();
  // Después del corte la caja queda cerrada: se pueden armar ventas y cobrarlas al abrirla
  document.getElementById('franja-caja').hidden = !(App.usuario && !App.apertura);
  guardarTickets();
}

// ---------- Pestañas de venta (tickets) ----------
function pintarPestanas() {
  const contenedor = document.getElementById('pestanas-venta');
  contenedor.innerHTML = Tickets.lista.map((t, i) => `
    <div class="pestana-venta ${i === Tickets.actual ? 'activa' : ''}" role="tab" aria-selected="${i === Tickets.actual}">
      <button type="button" class="pestana-venta-boton" data-ticket="${i}" title="Doble clic para ponerle nombre (por ejemplo, el del cliente)">
        <b>${escaparHtml(nombreTicket(t))}</b>
        <small>${t.carrito.length ? `${articulosDe(t)} art. · ${dinero(totalVenta(t))}` : 'Vacío'}</small>
      </button>
      ${Tickets.lista.length > 1 ? `<button type="button" class="pestana-venta-cerrar" data-cerrar="${i}" title="Cerrar este ticket" aria-label="Cerrar ${escaparHtml(nombreTicket(t))}"><svg class="icono"><use href="#i-x"/></svg></button>` : ''}
    </div>`).join('')
    + (Tickets.lista.length < MAX_TICKETS
      ? '<button type="button" class="pestana-nueva" id="ticket-nuevo" title="Atender a otro cliente sin cobrar esta venta"><svg class="icono"><use href="#i-mas"/></svg>Nuevo ticket <small>Ctrl+N</small></button>'
      : '');
}

function cambiarTicket(i) {
  if (!Tickets.lista[i]) return;
  Tickets.actual = i;
  Venta = Tickets.lista[i];
  pintarVenta();
  entradaCodigo.focus();
}

function nuevoTicket() {
  if (Tickets.lista.length >= MAX_TICKETS) {
    aviso(`Se pueden tener hasta ${MAX_TICKETS} tickets abiertos: cobra o cierra alguno`, 'error');
    return false;
  }
  Tickets.lista.push(ticketNuevo());
  cambiarTicket(Tickets.lista.length - 1);
  return true;
}

// Quita una pestaña (siempre queda al menos una) y muestra la de junto
function quitarTicket(i) {
  Tickets.lista.splice(i, 1);
  if (!Tickets.lista.length) Tickets.lista.push(ticketNuevo());
  if (i < Tickets.actual) Tickets.actual -= 1;
  else if (i === Tickets.actual) Tickets.actual = Math.max(0, i - 1);
  Tickets.actual = Math.min(Tickets.actual, Tickets.lista.length - 1);
  Venta = Tickets.lista[Tickets.actual];
  pintarVenta();
}

// La venta de la pestaña se cobró o se canceló: si hay más tickets se cierra; si no, queda vacío
function terminarTicketActual() {
  if (Tickets.lista.length > 1) {
    quitarTicket(Tickets.actual);
    return;
  }
  Tickets.lista = [];
  Tickets.lista.push(ticketNuevo());
  Tickets.actual = 0;
  Venta = Tickets.lista[0];
  pintarVenta();
}

async function cerrarTicket(i) {
  const t = Tickets.lista[i];
  if (!t) return;
  if (!ticketVacio(t)) {
    const cerrar = await confirmar({
      titulo: `Cerrar ${nombreTicket(t)}`,
      mensaje: `Se borra esta venta sin cobrar (${articulosDe(t)} artículo(s), ${dinero(totalVenta(t))}).`,
      boton: 'Cerrar ticket',
      peligro: true,
    });
    if (!cerrar) return;
  }
  quitarTicket(i);
  entradaCodigo.focus();
}

async function renombrarTicket(i) {
  const t = Tickets.lista[i];
  if (!t) return;
  const nombre = await pedirTexto({
    titulo: `Nombre de ${nombreTicket(t)}`,
    mensaje: 'Para reconocer la venta de cada cliente. Déjalo vacío para quitarlo.',
    etiqueta: 'Nombre',
    boton: 'Guardar',
    obligatorio: false,
    peligro: false,
  });
  if (nombre === null) return;
  t.nombre = nombre.trim().slice(0, 30);
  pintarVenta();
  entradaCodigo.focus();
}

document.getElementById('pestanas-venta').addEventListener('click', (e) => {
  const cerrar = e.target.closest('[data-cerrar]');
  if (cerrar) {
    cerrarTicket(Number(cerrar.dataset.cerrar));
    return;
  }
  const pestana = e.target.closest('[data-ticket]');
  // La pestaña que ya se ve no se vuelve a dibujar (así funciona el doble clic para el nombre).
  // El cursor siempre regresa al código: el lector de barras escribe donde esté el cursor.
  if (pestana && Number(pestana.dataset.ticket) === Tickets.actual) entradaCodigo.focus();
  else if (pestana) cambiarTicket(Number(pestana.dataset.ticket));
  else if (e.target.closest('#ticket-nuevo')) nuevoTicket();
});
document.getElementById('pestanas-venta').addEventListener('dblclick', (e) => {
  const pestana = e.target.closest('[data-ticket]');
  if (pestana) renombrarTicket(Number(pestana.dataset.ticket));
});

// ---------- Ventas sin cobrar guardadas en esta computadora ----------
let ticketsListos = false; // no se guarda nada hasta haber leído lo que ya estaba guardado
const claveTickets = () => `farmacia.ventas-abiertas.${App.usuario ? App.usuario.sucursal_id : 0}`;

function guardarTickets() {
  if (!ticketsListos) return;
  try {
    localStorage.setItem(claveTickets(), JSON.stringify({
      actual: Tickets.actual,
      lista: Tickets.lista.map((t) => ({ ...t, cotizacion: t.cotizacion ? { ...t.cotizacion, precios: [...t.cotizacion.precios] } : null })),
    }));
  } catch { /* sin almacenamiento: las ventas abiertas solo duran mientras el programa esté abierto */ }
}

// Al entrar: recupera las ventas que se dejaron sin cobrar, con los precios y existencias de hoy
async function restaurarTickets() {
  let guardado = null;
  try { guardado = JSON.parse(localStorage.getItem(claveTickets()) || 'null'); } catch { guardado = null; }
  const recuperados = (guardado && Array.isArray(guardado.lista) ? guardado.lista : [])
    .filter((t) => t && Array.isArray(t.carrito))
    .map((t) => ({
      ...ticketNuevo(),
      numero: Number(t.numero) || 1,
      nombre: String(t.nombre || ''),
      // Las ventas guardadas con el mayoreo de antes (toda la venta) lo pasan a cada renglón suelto
      carrito: t.carrito.filter((r) => r && r.producto && Number(r.cantidad) > 0)
        .map((r) => (t.mayoreo && suelto(r) ? { ...r, mayoreo: true } : r)),
      clienteSugerido: Number(t.clienteSugerido) || null,
      cotizacion: t.cotizacion ? { ...t.cotizacion, precios: new Map(t.cotizacion.precios || []) } : null,
    }))
    .filter((t) => !ticketVacio(t));
  const actuales = Tickets.lista.filter((t) => !ticketVacio(t));
  ticketsListos = true;
  if (!recuperados.length) {
    pintarVenta();
    return;
  }
  // Datos de hoy de cada producto (precio y existencia); los que ya no se venden se quitan
  const ids = [...new Set(recuperados.flatMap((t) => t.carrito.filter((r) => !r.producto.comun)
    .flatMap((r) => [Number(r.producto.id), ...(r.coctel && r.coctel.id ? [Number(r.coctel.id)] : [])])))];
  const quitados = [];
  if (ids.length) {
    try {
      const frescos = new Map((await api(`/api/productos?ids=${ids.join(',')}`)).map((p) => [p.id, p]));
      for (const t of recuperados) {
        t.carrito = t.carrito.filter((r) => {
          if (r.producto.comun) return true;
          const fresco = frescos.get(Number(r.producto.id));
          if (!fresco) quitados.push(r.producto.descripcion);
          else r.producto = fresco;
          return Boolean(fresco);
        });
        for (const r of t.carrito) {
          // Si ya no se vende por caja, o el cóctel ya no existe, el renglón vuelve a suelto
          if (r.caja && !vendeCaja(r.producto)) {
            delete r.caja;
            delete r.precioManual;
          }
          if (r.precioManual != null && costoRenglon(r) > 0 && Number(r.precioManual) + 0.005 < costoRenglon(r)) delete r.precioManual;
          if (r.coctel && r.coctel.id) { // cóctel de antes (producto del catálogo); el armado en la caja trae su precio
            const coctel = frescos.get(Number(r.coctel.id));
            if (coctel && coctel.es_coctel) Object.assign(r.coctel, { descripcion: coctel.descripcion, precio: Number(coctel.precio_venta) });
            else delete r.coctel;
          }
        }
      }
    } catch { /* sin conexión: se usan los datos guardados; el servidor revisa todo al cobrar */ }
  }
  for (const t of recuperados) {
    for (const r of t.carrito) {
      const n = Number(String(r.producto.id).replace('comun-', ''));
      if (r.producto.comun && n > contadorComun) contadorComun = n;
    }
  }
  Tickets.lista = [...recuperados, ...actuales].slice(0, MAX_TICKETS);
  if (!Tickets.lista.length) Tickets.lista.push(ticketNuevo());
  Tickets.actual = Math.min(Math.max(Number(guardado.actual) || 0, 0), Tickets.lista.length - 1);
  Venta = Tickets.lista[Tickets.actual];
  pintarVenta();
  const pendientes = Tickets.lista.filter((t) => t.carrito.length).length;
  aviso(`${pendientes === 1 ? 'Hay 1 venta' : `Hay ${pendientes} ventas`} sin cobrar de la vez pasada${quitados.length ? `. Ya no están en el catálogo: ${quitados.join(', ')}` : ''}`, quitados.length ? 'error' : '');
}

// Para el programa de escritorio: al cerrar pregunta si se dejan las ventas sin cobrar
window.ventasSinCobrar = () => {
  const conArticulos = Tickets.lista.filter((t) => t.carrito.length > 0);
  return {
    tickets: conArticulos.length,
    articulos: Math.round(conArticulos.reduce((s, t) => s + articulosDe(t), 0) * 1000) / 1000,
    total: redondear2(conArticulos.reduce((s, t) => s + totalVenta(t), 0)),
  };
};
window.descartarVentasSinCobrar = () => {
  Tickets.lista = [];
  Tickets.lista.push(ticketNuevo());
  Tickets.actual = 0;
  Venta = Tickets.lista[0];
  pintarVenta();
  return true;
};

function pintarFranjaCotizacion() {
  const franja = document.getElementById('franja-cotizacion');
  const c = Venta.cotizacion;
  franja.hidden = !c;
  if (!c) {
    franja.innerHTML = '';
    return;
  }
  franja.innerHTML = `<span><svg class="icono"><use href="#i-cotizar"/></svg>
      Cotización folio ${c.folio}${c.cliente ? ` · ${escaparHtml(c.cliente)}` : ''} ·
      ${c.vigente ? `precios respetados hasta el ${escaparHtml(fechaDiaCorta(c.vigente_hasta))}` : 'ya venció: se cobra con los precios de hoy'}</span>
    <button class="boton" id="quitar-cotizacion">Quitar cotización</button>`;
  franja.querySelector('#quitar-cotizacion').addEventListener('click', () => {
    Venta.cotizacion = null;
    pintarVenta();
    aviso('Se quitó la cotización: la venta se cobra con los precios de hoy');
    entradaCodigo.focus();
  });
}

function fechaDiaCorta(iso) {
  const fecha = new Date(String(iso || '').replace(' ', 'T'));
  return Number.isNaN(fecha.getTime()) ? '' : fecha.toLocaleDateString('es-MX', { day: 'numeric', month: 'short' });
}

// ¿Alcanza la existencia si el renglón queda con esa cantidad? Cuenta también los otros renglones del
// mismo producto (suelto, en caja o en un cóctel): el inventario va en piezas.
function alcanza(renglon, cantidad, caja = Boolean(renglon.caja)) {
  const producto = renglon.producto;
  // Lo de un préstamo ya salió del inventario: solo se cobra lo que falta
  if (renglon.prestamo) {
    if (cantidad > Number(renglon.prestamo.pendiente) + 1e-9) {
      aviso(`Del préstamo P-${renglon.prestamo.folio} solo faltan ${renglon.prestamo.pendiente} de "${producto.descripcion}"`, 'error');
      return false;
    }
    return true;
  }
  const existencia = existenciaLocal(producto);
  const otros = Venta.carrito.reduce((s, r) => (r !== renglon && !r.prestamo && r.producto.id === producto.id ? s + piezasRenglon(r) : s), 0);
  const piezas = otros + (caja ? cantidad * Number(producto.piezas_caja) : cantidad);
  if (piezas > existencia + 1e-9) {
    aviso(`No hay suficiente existencia de "${producto.descripcion}" (hay ${existencia}${vendeCaja(producto) ? ' piezas' : ''})`, 'error');
    return false;
  }
  return true;
}

function agregarProducto(producto, cantidad) {
  // Un cóctel no se agrega como producto: se arma con el botón Cóctel (F10)
  if (producto.es_coctel) {
    if (hayModalAbierto()) cerrarModal();
    abrirCoctel();
    return true;
  }
  // Se suma al renglón suelto del mismo producto (no a una caja ni a un cóctel)
  const existente = Venta.carrito.find((r) => r.producto.id === producto.id && suelto(r));
  const renglon = existente || { producto, cantidad: 0 };
  renglon.producto = producto; // datos frescos (precio y existencia)
  const cantidadFinal = Math.round((renglon.cantidad + cantidad) * 1000) / 1000;
  if (!alcanza(renglon, cantidadFinal)) return false;
  renglon.cantidad = cantidadFinal;
  if (!existente) Venta.carrito.push(renglon);
  Venta.filaSeleccionada = Venta.carrito.indexOf(renglon);
  pintarVenta();
  return true;
}

// ---------- Artículo común (Ins): algo que no está en el catálogo ----------
let contadorComun = 0;
function abrirArticuloComun() {
  const modal = abrirModal(`
    <h3>Artículo común</h3>
    <p>Agrega a la venta un artículo que no está en el catálogo.</p>
    <label>Nombre <input type="text" id="com-nombre" placeholder="Ej. Jeringa suelta" maxlength="200"></label>
    <div class="fila">
      <label>Cantidad <input type="number" id="com-cantidad" step="any" min="0.01" value="1"></label>
      <label>Precio ($) <input type="number" id="com-precio" step="0.01" min="0" placeholder="0.00"></label>
    </div>
    <div id="com-error" class="mensaje-error" hidden></div>
    <div class="pie">
      <button class="boton" id="com-cancelar">Cancelar (Esc)</button>
      <button class="boton exito" id="com-agregar">Agregar (Enter)</button>
    </div>
  `);
  function agregar() {
    const nombre = modal.querySelector('#com-nombre').value.trim();
    const cantidad = Number(modal.querySelector('#com-cantidad').value);
    const precio = Number(modal.querySelector('#com-precio').value);
    const errorEl = modal.querySelector('#com-error');
    errorEl.hidden = true;
    if (!nombre || !(cantidad > 0) || !(precio > 0)) {
      errorEl.textContent = 'Escribe el nombre, una cantidad y un precio válidos';
      errorEl.hidden = false;
      return;
    }
    contadorComun += 1;
    Venta.carrito.push({
      producto: { id: 'comun-' + contadorComun, comun: true, descripcion: nombre, precio_venta: precio, usa_inventario: 0 },
      cantidad,
    });
    Venta.filaSeleccionada = Venta.carrito.length - 1;
    pintarVenta();
    cerrarModal();
  }
  modal.querySelector('#com-agregar').addEventListener('click', agregar);
  modal.querySelector('#com-cancelar').addEventListener('click', cerrarModal);
  modal.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); agregar(); }
  });
}

// F11: precio de mayoreo solo en el renglón seleccionado (otra vez F11 lo regresa a precio normal)
function alternarMayoreo() {
  const r = Venta.carrito[Venta.filaSeleccionada];
  if (!r) {
    aviso('Selecciona un producto de la venta para ponerle precio de mayoreo', 'error');
    return;
  }
  if (!suelto(r) || r.producto.comun) {
    aviso('El mayoreo solo aplica a productos sueltos (no cajas, cócteles ni préstamos)', 'error');
    return;
  }
  if (r.producto.precio_mayoreo == null) {
    aviso(`"${r.producto.descripcion}" no tiene precio de mayoreo`, 'error');
    return;
  }
  if (r.mayoreo) delete r.mayoreo;
  else r.mayoreo = true;
  delete r.precioManual; // el mayoreo reemplaza un precio cambiado a mano
  pintarVenta();
  const queda = aplicaMayoreo(r.producto);
  aviso(r.mayoreo
    ? `${r.producto.descripcion}: mayoreo ${dinero(r.producto.precio_mayoreo)}`
    : `${r.producto.descripcion}: ${queda ? 'sigue en mayoreo por la cantidad' : `precio normal ${dinero(r.producto.precio_venta)}`}`);
}

// ---------- Cambiar el precio solo en esta venta (doble clic en el precio, como en Eleventa) ----------
// Lo puede hacer cualquiera, nunca abajo del costo. El precio del producto no cambia; queda en el
// registro de cambios para el jefe.
function abrirPrecioRenglon(i) {
  const r = Venta.carrito[i];
  if (!r || r.coctel) return;
  const comun = Boolean(r.producto.comun);
  const normal = comun ? Number(r.producto.precio_venta) : precioNormalRenglon(r);
  const costo = costoRenglon(r);
  const unidad = r.caja ? `la caja c/${Number(r.producto.piezas_caja)}` : 'la pieza';
  const modal = abrirModal(`
    <h3>Precio en esta venta</h3>
    <p><b>${escaparHtml(r.producto.descripcion)}</b><br>
      ${comun ? 'Artículo común' : `Precio normal de ${unidad}: <b>${dinero(normal)}</b>${costo > 0 ? ` · costo: ${dinero(costo)}` : ''}`}</p>
    <div class="fila">
      <label>Precio nuevo ($) <input type="number" id="pr-precio" step="0.01" min="0" value="${precioRenglon(r).toFixed(2)}"></label>
      ${comun ? '' : '<label>o descuento (%) <input type="number" id="pr-descuento" step="1" min="0" max="100" placeholder="0"></label>'}
    </div>
    <p class="texto-suave">Solo cambia en esta venta; el precio del producto sigue igual.${costo > 0 ? ' No se puede dejar abajo del costo.' : ''}</p>
    <div id="pr-error" class="mensaje-error" hidden></div>
    <div class="pie">
      ${r.precioManual != null ? '<button class="boton" id="pr-normal">Precio normal</button>' : ''}
      ${costo > 0 ? `<button class="boton" id="pr-costo">A costo (${dinero(costo)})</button>` : ''}
      <button class="boton" id="pr-cancelar">Cancelar (Esc)</button>
      <button class="boton exito" id="pr-aceptar">Aplicar (Enter)</button>
    </div>
  `);
  const entrada = modal.querySelector('#pr-precio');
  const descuento = modal.querySelector('#pr-descuento');
  entrada.select();
  descuento?.addEventListener('input', () => {
    const d = Number(descuento.value);
    if (d >= 0 && d <= 100) entrada.value = (Math.round(normal * (100 - d)) / 100).toFixed(2);
  });
  entrada.addEventListener('input', () => { if (descuento) descuento.value = ''; });
  function aplicar(valor) {
    const errorEl = modal.querySelector('#pr-error');
    const nuevo = redondear2(valor);
    errorEl.hidden = true;
    if (!(nuevo > 0)) {
      errorEl.textContent = 'Escribe un precio mayor a cero';
      errorEl.hidden = false;
      return;
    }
    if (costo > 0 && nuevo + 0.005 < costo) {
      errorEl.textContent = `No se puede vender abajo del costo (${dinero(costo)})`;
      errorEl.hidden = false;
      return;
    }
    if (comun) r.producto.precio_venta = nuevo;
    else if (Math.abs(nuevo - normal) < 0.005) delete r.precioManual;
    else r.precioManual = nuevo;
    Venta.filaSeleccionada = i;
    cerrarModal();
    pintarVenta();
    if (!comun && r.precioManual != null) aviso(`${r.producto.descripcion}: ${dinero(nuevo)} en esta venta (normal ${dinero(normal)})`);
  }
  modal.querySelector('#pr-aceptar').addEventListener('click', () => aplicar(Number(entrada.value)));
  modal.querySelector('#pr-cancelar').addEventListener('click', cerrarModal);
  modal.querySelector('#pr-costo')?.addEventListener('click', () => aplicar(costo));
  modal.querySelector('#pr-normal')?.addEventListener('click', () => aplicar(normal));
  modal.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') {
      e.preventDefault();
      aplicar(Number(entrada.value));
    }
  });
}

document.getElementById('cuerpo-venta').addEventListener('dblclick', (e) => {
  const celda = e.target.closest('td.col-precio');
  if (!celda) return;
  e.preventDefault();
  abrirPrecioRenglon(Number(celda.closest('tr[data-indice]').dataset.indice));
});

// ---------- Venta por caja ----------
// Lo que llega en caja con piezas sin código (como el ketorolaco con 3 ampolletas) se cobra suelto
// o por caja completa. El botón cambia la unidad del renglón; el número se queda igual.
function alternarCaja(i) {
  const renglon = Venta.carrito[i];
  if (!renglon || renglon.coctel || !vendeCaja(renglon.producto)) return;
  const caja = !renglon.caja;
  const cantidad = caja ? Math.max(1, Math.round(renglon.cantidad)) : renglon.cantidad;
  if (!alcanza(renglon, cantidad, caja)) return;
  if (caja) renglon.caja = true;
  else delete renglon.caja;
  delete renglon.precioManual;
  renglon.cantidad = cantidad;
  // Si ya había un renglón igual del mismo producto (suelto o en caja), se juntan
  const igual = Venta.carrito.find((r) => r !== renglon && r.producto.id === renglon.producto.id && !r.coctel && Boolean(r.caja) === caja);
  if (igual) {
    igual.cantidad = Math.round((igual.cantidad + renglon.cantidad) * 1000) / 1000;
    Venta.carrito.splice(i, 1);
  }
  Venta.filaSeleccionada = Venta.carrito.indexOf(igual || renglon);
  pintarVenta();
  entradaCodigo.focus();
}

// ---------- Cóctel de inyecciones (F10) ----------
// Un cuadro como el de F3: la inyección de siempre ya viene elegida (AMCEF, dexametasona y eucaliptine),
// se pueden buscar y agregar otras cosas, y se elige el precio (150, 200 o 250). Al aceptar se agrega
// una pieza de cada producto al ticket, todo junto al precio del cóctel; las cantidades se cambian en el ticket.
// El inventario descuenta exactamente lo que se usó.
const sinAcentos = (texto) => String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const COCTEL_PRECIOS = [150, 200, 250];
const COCTEL_PRECIO_INICIAL = 200;
const COCTEL_DE_SIEMPRE = ['AMCEF I.M 1G 3.5ML', 'DEXAMETASONA AMP. AMSA', 'EUCALIPTINE AMP'];

// Los productos de la inyección de siempre, buscados por su descripción exacta
async function productosDeSiempre() {
  const encontrados = await Promise.all(COCTEL_DE_SIEMPRE.map(async (descripcion) => {
    const lista = await api('/api/productos/buscar?q=' + encodeURIComponent(descripcion));
    return lista.find((p) => sinAcentos(p.descripcion).trim() === sinAcentos(descripcion)) || null;
  }));
  return { productos: encontrados.filter(Boolean), faltan: COCTEL_DE_SIEMPRE.filter((d, i) => !encontrados[i]) };
}

async function abrirCoctel() {
  if (hayModalAbierto()) return;
  let deSiempre = { productos: [], faltan: [] };
  try {
    deSiempre = await productosDeSiempre();
  } catch (err) {
    aviso(err.message, 'error');
  }
  if (hayModalAbierto()) return;
  let lleva = [...deSiempre.productos]; // lo que lleva el cóctel (una pieza de cada uno)
  let precio = COCTEL_PRECIO_INICIAL;
  let resultados = [];
  let seleccion = 0;

  const modal = abrirModal(`
    <h3>Cóctel</h3>
    <div class="formas-pago opciones-coctel">
      <button type="button" class="forma-pago" id="coctel-siempre" aria-pressed="false">
        <b>Inyección de siempre</b><span>${COCTEL_DE_SIEMPRE.map(escaparHtml).join(' · ')}</span>
      </button>
    </div>
    ${deSiempre.faltan.length ? `<div class="mensaje-error">No se encontró en el catálogo: ${deSiempre.faltan.map(escaparHtml).join(', ')}</div>` : ''}
    <input type="text" id="coctel-buscar" class="entrada" placeholder="Agregar otro producto: escribe el nombre o el código…" autocomplete="off">
    <div class="resultados-busqueda" id="coctel-resultados-caja" hidden>
      <table class="tabla">
        <thead><tr><th>Descripción</th><th class="num">Precio</th><th class="num">Existencia</th></tr></thead>
        <tbody id="coctel-resultados"></tbody>
      </table>
    </div>
    <h4 class="subtitulo-coctel">Lleva</h4>
    <div class="resultados-busqueda">
      <table class="tabla">
        <tbody id="coctel-lleva"></tbody>
      </table>
    </div>
    <h4 class="subtitulo-coctel">Precio del cóctel</h4>
    <div class="formas-pago precios-coctel" role="radiogroup" aria-label="Precio del cóctel">
      ${COCTEL_PRECIOS.map((p) => `<button type="button" class="forma-pago" data-precio="${p}" role="radio" aria-checked="false"><b>${dinero(p)}</b></button>`).join('')}
    </div>
    <div id="coctel-error" class="mensaje-error" hidden></div>
    <div class="pie">
      <button class="boton" id="coctel-cancelar">Cancelar (Esc)</button>
      <button class="boton exito" id="coctel-aceptar">Agregar al ticket (Enter)</button>
    </div>
  `);
  const entrada = modal.querySelector('#coctel-buscar');
  const cajaResultados = modal.querySelector('#coctel-resultados-caja');
  const cuerpoResultados = modal.querySelector('#coctel-resultados');
  const errorEl = modal.querySelector('#coctel-error');

  const esDeSiempre = () => deSiempre.productos.length > 0 && deSiempre.productos.every((p) => lleva.some((x) => x.id === p.id));

  function pintar() {
    const siempre = modal.querySelector('#coctel-siempre');
    siempre.classList.toggle('activa', esDeSiempre());
    siempre.setAttribute('aria-pressed', String(esDeSiempre()));
    modal.querySelectorAll('[data-precio]').forEach((b) => {
      const activa = Number(b.dataset.precio) === precio;
      b.classList.toggle('activa', activa);
      b.setAttribute('aria-checked', String(activa));
    });
    modal.querySelector('#coctel-lleva').innerHTML = lleva.map((p, k) => `<tr>
        <td class="num" style="width:1%">1</td>
        <td>${escaparHtml(p.descripcion)}</td>
        <td style="width:1%"><button type="button" class="boton-quitar" data-quitar="${k}" title="Quitar del cóctel"><svg class="icono"><use href="#i-x"/></svg></button></td>
      </tr>`).join('') || '<tr><td colspan="3" class="vacio">Elige la inyección de siempre o busca los productos.</td></tr>';
  }

  function pintarResultados() {
    cajaResultados.hidden = !entrada.value.trim();
    cuerpoResultados.innerHTML = resultados.map((p, i) => {
      const existencia = existenciaLocal(p);
      return `<tr data-indice="${i}" class="${i === seleccion ? 'seleccionado' : ''}">
        <td>${escaparHtml(p.descripcion)}${p.codigo_barras ? `<br><small>${escaparHtml(p.codigo_barras)}</small>` : ''}</td>
        <td class="num">${dinero(p.precio_venta)}</td>
        <td class="num ${p.usa_inventario && existencia <= 0 ? 'texto-rojo' : ''}">${p.usa_inventario ? existencia : '—'}</td>
      </tr>`;
    }).join('') || '<tr><td colspan="3" class="vacio">Sin resultados</td></tr>';
  }

  function agregarALista(p) {
    if (!p) return;
    errorEl.hidden = true;
    if (!lleva.some((x) => x.id === p.id)) lleva.push(p);
    entrada.value = '';
    resultados = [];
    pintarResultados();
    pintar();
    entrada.focus();
  }

  function aceptar() {
    errorEl.hidden = true;
    if (lleva.length < 2) {
      errorEl.textContent = 'El cóctel lleva por lo menos dos productos';
      errorEl.hidden = false;
      return;
    }
    // Una pieza de cada uno; si falta existencia de algo, no se agrega nada
    const sinExistencia = lleva.filter((p) => {
      const otros = Venta.carrito.reduce((s, r) => (!r.prestamo && r.producto.id === p.id ? s + piezasRenglon(r) : s), 0);
      return otros + 1 > existenciaLocal(p) + 1e-9;
    });
    if (sinExistencia.length) {
      errorEl.textContent = `No hay existencia de: ${sinExistencia.map((p) => p.descripcion).join(', ')}`;
      errorEl.hidden = false;
      return;
    }
    const grupo = 1 + Math.max(0, ...Venta.carrito.filter((r) => r.coctel).map((r) => Number(r.coctel.grupo) || 0));
    for (const p of lleva) {
      Venta.carrito.push({ producto: p, cantidad: 1, coctel: { id: null, grupo, descripcion: 'Cóctel', precio } });
    }
    Venta.filaSeleccionada = Venta.carrito.length - 1;
    cerrarModal();
    pintarVenta();
    aviso(`Cóctel agregado: ${dinero(precio)}`, 'exito');
    entradaCodigo.focus();
  }

  let temporizador = null;
  entrada.addEventListener('input', () => {
    clearTimeout(temporizador);
    if (!entrada.value.trim()) {
      resultados = [];
      pintarResultados();
      return;
    }
    temporizador = setTimeout(async () => {
      try {
        resultados = (await api('/api/productos/buscar?q=' + encodeURIComponent(entrada.value))).filter((p) => !p.es_coctel);
      } catch (err) {
        aviso(err.message, 'error');
        resultados = [];
      }
      seleccion = 0;
      pintarResultados();
    }, 200);
  });
  entrada.addEventListener('keydown', (e) => {
    if (!entrada.value.trim()) return; // sin búsqueda, Enter agrega el cóctel al ticket
    if (e.key === 'ArrowDown') { e.preventDefault(); seleccion = Math.min(seleccion + 1, resultados.length - 1); pintarResultados(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); seleccion = Math.max(seleccion - 1, 0); pintarResultados(); }
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); agregarALista(resultados[seleccion]); }
  });
  cuerpoResultados.addEventListener('click', (e) => {
    const fila = e.target.closest('tr[data-indice]');
    if (fila) agregarALista(resultados[Number(fila.dataset.indice)]);
  });
  cuerpoResultados.addEventListener('mouseover', (e) => {
    const fila = e.target.closest('tr[data-indice]');
    if (!fila || Number(fila.dataset.indice) === seleccion) return;
    seleccion = Number(fila.dataset.indice);
    cuerpoResultados.querySelectorAll('tr.seleccionado').forEach((tr) => tr.classList.remove('seleccionado'));
    fila.classList.add('seleccionado');
  });
  // La inyección de siempre: un clic la pone (o la quita si ya está)
  modal.querySelector('#coctel-siempre').addEventListener('click', () => {
    if (esDeSiempre()) lleva = lleva.filter((p) => !deSiempre.productos.some((x) => x.id === p.id));
    else for (const p of deSiempre.productos) if (!lleva.some((x) => x.id === p.id)) lleva.push(p);
    pintar();
  });
  modal.querySelector('#coctel-lleva').addEventListener('click', (e) => {
    const boton = e.target.closest('[data-quitar]');
    if (!boton) return;
    lleva.splice(Number(boton.dataset.quitar), 1);
    pintar();
  });
  modal.querySelector('.precios-coctel').addEventListener('click', (e) => {
    const boton = e.target.closest('[data-precio]');
    if (!boton) return;
    precio = Number(boton.dataset.precio);
    pintar();
  });
  modal.querySelector('#coctel-aceptar').addEventListener('click', aceptar);
  modal.querySelector('#coctel-cancelar').addEventListener('click', cerrarModal);
  modal.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') {
      e.preventDefault();
      aceptar();
    }
  });
  pintar();
  entrada.focus();
}

function quitarCoctel(grupo) {
  for (const r of Venta.carrito) if (r.coctel && r.coctel.grupo === grupo) delete r.coctel;
  pintarVenta();
  aviso('Se quitó el cóctel: lo que llevaba se cobra a su precio normal');
  entradaCodigo.focus();
}

// ---------- Captura con escáner / teclado ----------
const entradaCodigo = document.getElementById('entrada-codigo');

// "3*7501234567890" agrega 3 piezas de golpe
function leerCaptura(texto) {
  const partes = texto.match(/^\s*(\d+(?:[.,]\d+)?)\s*\*\s*(.+)$/);
  if (!partes) return { cantidad: 1, codigo: texto.trim() };
  return { cantidad: Number(partes[1].replace(',', '.')), codigo: partes[2].trim() };
}

entradaCodigo.addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const texto = entradaCodigo.value.trim();
  if (!texto) return;
  const { cantidad, codigo } = leerCaptura(texto);
  if (!(cantidad > 0) || !codigo) {
    aviso('Escribe la cantidad, un asterisco y el código. Ej. 3*7501234567890', 'error');
    return;
  }

  try {
    const producto = await api('/api/productos/codigo/' + encodeURIComponent(codigo));
    if (agregarProducto(producto, cantidad)) entradaCodigo.value = '';
    else entradaCodigo.select();
  } catch (err) {
    aviso(err.status === 404 ? `No se encontró el código "${codigo}"` : err.message, 'error');
    entradaCodigo.select();
  }
});

// Cambios de cantidad y quitar renglones
document.getElementById('cuerpo-venta').addEventListener('change', (e) => {
  if (!e.target.classList.contains('cantidad')) return;
  const i = Number(e.target.dataset.indice);
  const renglon = Venta.carrito[i];
  if (!renglon) return;
  const nueva = Math.round(Number(e.target.value) * 1000) / 1000;
  if (nueva > 0) {
    if (renglon.caja && !Number.isInteger(nueva)) aviso('Las cajas se venden completas: escribe 1, 2, 3…', 'error');
    else if (alcanza(renglon, nueva)) renglon.cantidad = nueva;
  } else {
    Venta.carrito.splice(i, 1);
  }
  pintarVenta();
  entradaCodigo.focus();
});

document.getElementById('cuerpo-venta').addEventListener('click', (e) => {
  const caja = e.target.closest('[data-caja]');
  if (caja) {
    alternarCaja(Number(caja.dataset.caja));
    return;
  }
  const coctel = e.target.closest('[data-quitar-coctel]');
  if (coctel) {
    quitarCoctel(Number(coctel.dataset.quitarCoctel));
    return;
  }
  const boton = e.target.closest('.boton-quitar');
  if (boton) {
    Venta.carrito.splice(Number(boton.dataset.indice), 1);
    if (Venta.filaSeleccionada >= Venta.carrito.length) Venta.filaSeleccionada = Venta.carrito.length - 1;
    pintarVenta();
    entradaCodigo.focus();
    return;
  }
  // Seleccionar un renglón solo cambia el resaltado: si se volviera a pintar la tabla, la celda del
  // primer clic desaparece y el navegador ya no reconoce el doble clic en el precio.
  const fila = e.target.closest('tr[data-indice]');
  if (fila) {
    Venta.filaSeleccionada = Number(fila.dataset.indice);
    e.currentTarget.querySelectorAll('tr.seleccionado').forEach((tr) => tr.classList.remove('seleccionado'));
    fila.classList.add('seleccionado');
  }
});

document.addEventListener('keydown', (e) => {
  if (!['+', '-'].includes(e.key) || hayModalAbierto() || Venta.filaSeleccionada < 0) return;
  if (!document.getElementById('seccion-venta').classList.contains('activa')) return;
  // Mientras se escribe (un código con guion, la cantidad de un renglón) el + y el - se escriben normal:
  // solo cambian la cantidad con la caja del código vacía o fuera de los campos
  const campo = e.target;
  const editable = campo instanceof HTMLInputElement || campo instanceof HTMLTextAreaElement || campo instanceof HTMLSelectElement;
  if (editable && (campo !== entradaCodigo || campo.value !== '')) return;
  const renglon = Venta.carrito[Venta.filaSeleccionada];
  if (!renglon) return;
  e.preventDefault();
  if (e.key === '+') {
    const mas = Math.round((renglon.cantidad + 1) * 1000) / 1000;
    if (alcanza(renglon, mas)) renglon.cantidad = mas;
    pintarVenta();
    return;
  }
  renglon.cantidad = Math.round((renglon.cantidad - 1) * 1000) / 1000;
  if (renglon.cantidad <= 0) {
    Venta.carrito.splice(Venta.filaSeleccionada, 1);
    Venta.filaSeleccionada = Math.min(Venta.filaSeleccionada, Venta.carrito.length - 1);
  }
  pintarVenta();
});

// F4: borra la venta de la pestaña (si hay más tickets, la pestaña se cierra). Si tiene artículos
// pregunta antes: F4 está junto a F3 y F5, y un toque sin querer borraba toda la venta.
async function cancelarVenta() {
  if (ticketVacio(Venta)) {
    if (Tickets.lista.length > 1) quitarTicket(Tickets.actual);
    entradaCodigo.focus();
    return;
  }
  const borrar = await confirmar({
    titulo: 'Cancelar la venta',
    mensaje: `Se borra todo lo de "${nombreTicket(Venta)}": ${articulosDe(Venta)} artículo(s) por ${dinero(totalVenta())}. No se cobra nada.`,
    boton: 'Sí, borrar la venta',
    botonNo: 'No, seguir con la venta',
    enfocarNo: true,
    peligro: true,
  });
  if (!borrar) {
    entradaCodigo.focus();
    return;
  }
  terminarTicketActual();
  aviso('Venta cancelada');
  entradaCodigo.focus();
}

// ---------- Cotizaciones que mandó la central para cobrarse aquí ----------
async function revisarCotizaciones() {
  try {
    const { pendientes, para_mi: paraMi } = await api('/api/cotizaciones/pendientes');
    const globo = document.getElementById('aviso-cotizaciones');
    globo.textContent = pendientes;
    globo.hidden = pendientes === 0;
    document.getElementById('boton-cotizaciones').title = pendientes
      ? `${pendientes} cotización(es) por cobrar${paraMi ? ` (${paraMi} para ti)` : ''}`
      : 'No hay cotizaciones por cobrar';
  } catch { /* sin conexión: no molestar */ }
}

async function abrirCotizaciones() {
  const modal = abrirModal(`
    <h3>Cotizaciones por cobrar</h3>
    <p>Las manda la central para que se cobren en esta sucursal. El precio cotizado se respeta hasta la fecha indicada.</p>
    <div class="resultados-busqueda">
      <table class="tabla">
        <thead><tr><th class="num">Folio</th><th>Cliente</th><th>Para</th><th>Enviada</th><th>Precio hasta</th><th class="num">Productos</th><th class="num">Total</th><th></th></tr></thead>
        <tbody id="cotizaciones-cuerpo"><tr><td colspan="8" class="vacio">Cargando…</td></tr></tbody>
      </table>
    </div>
    <div class="pie"><button class="boton" id="cotizaciones-cerrar">Cerrar (Esc)</button></div>
  `);
  modal.classList.add('grande');
  modal.querySelector('#cotizaciones-cerrar').addEventListener('click', cerrarModal);
  const cuerpo = modal.querySelector('#cotizaciones-cuerpo');
  let lista = [];
  try {
    lista = await api('/api/cotizaciones?estado=enviada');
  } catch (err) {
    cuerpo.innerHTML = `<tr><td colspan="8" class="vacio">${escaparHtml(err.message)}</td></tr>`;
    return;
  }
  // Primero las que son para este usuario
  lista.sort((a, b) => (b.destino_usuario_id === App.usuario.id) - (a.destino_usuario_id === App.usuario.id) || b.id - a.id);
  cuerpo.innerHTML = lista.map((c) => `
    <tr class="${c.destino_usuario_id === App.usuario.id ? 'fila-destacada' : ''}">
      <td class="num">${c.folio}</td>
      <td>${escaparHtml(c.cliente || '—')}${c.nota ? `<br><small>${escaparHtml(c.nota)}</small>` : ''}</td>
      <td>${c.destino_usuario ? escaparHtml(c.destino_usuario) : 'Toda la sucursal'}</td>
      <td>${escaparHtml(fechaHora(c.creado))}<br><small>${escaparHtml(c.creador)}</small></td>
      <td>${c.vigente ? escaparHtml(fechaDiaCorta(c.vigente_hasta)) : '<span class="chip pendiente">Vencida</span>'}</td>
      <td class="num">${c.productos}</td>
      <td class="num">${dinero(c.total)}</td>
      <td><button class="boton primario" data-cotizacion="${c.id}">Cargar en la venta</button></td>
    </tr>`).join('') || '<tr><td colspan="8" class="vacio">No hay cotizaciones por cobrar en esta sucursal.</td></tr>';
  cuerpo.addEventListener('click', (e) => {
    const boton = e.target.closest('button[data-cotizacion]');
    if (boton) cargarCotizacion(Number(boton.dataset.cotizacion), boton);
  });
  cuerpo.querySelector('button[data-cotizacion]')?.focus();
}

async function cargarCotizacion(id, boton) {
  let c;
  if (boton) boton.disabled = true;
  try {
    c = await api(`/api/cotizaciones/${id}?productos=1`);
  } catch (err) {
    aviso(err.message, 'error');
    if (boton) boton.disabled = false;
    return;
  }
  if (c.estado !== 'enviada') {
    aviso('Esa cotización ya se cobró o se canceló', 'error');
    cerrarModal();
    revisarCotizaciones();
    return;
  }
  // La venta que ya se estaba armando no se pierde: la cotización va en otro ticket
  if (!ticketVacio(Venta) && !nuevoTicket()) {
    if (boton) boton.disabled = false;
    return;
  }
  const productos = new Map((c.productos_actuales || []).map((p) => [p.id, p]));
  const carrito = [];
  const avisos = [];
  for (const r of c.renglones) {
    const producto = productos.get(r.producto_id);
    if (!producto) {
      avisos.push(`"${r.descripcion}" ya no está en el catálogo`);
      continue;
    }
    if (producto.es_coctel) {
      avisos.push(`"${r.descripcion}" es un cóctel: ármalo con el botón Cóctel (F10)`);
      continue;
    }
    const existencia = existenciaLocal(producto);
    const cantidad = Math.min(r.cantidad, existencia);
    if (!(cantidad > 0)) {
      avisos.push(`No hay existencia de "${r.descripcion}"`);
      continue;
    }
    if (cantidad < r.cantidad) avisos.push(`De "${r.descripcion}" solo hay ${cantidad} (se cotizaron ${r.cantidad})`);
    carrito.push({ producto, cantidad });
  }
  Venta.carrito = carrito;
  Venta.filaSeleccionada = carrito.length - 1;
  Venta.mayoreo = false;
  Venta.cotizacion = {
    id: c.id,
    folio: c.folio,
    cliente: c.cliente,
    vigente: c.vigente,
    vigente_hasta: c.vigente_hasta,
    precios: new Map(c.renglones.map((r) => [r.producto_id, { precio: r.precio_unitario, cantidad: r.cantidad }])),
  };
  cerrarModal();
  pintarVenta();
  if (avisos.length) aviso(avisos.join(' · '), 'error');
  else aviso(`Cotización folio ${c.folio} cargada en ${nombreTicket(Venta)}: revisa y cobra (F12)`, 'exito');
  entradaCodigo.focus();
}

// ---------- Búsqueda de productos (F3) ----------
function abrirBusquedaProducto() {
  const modal = abrirModal(`
    <h3>Buscar producto</h3>
    <input type="text" id="entrada-busqueda" class="entrada" placeholder="Escribe el nombre del producto…" autocomplete="off">
    <div class="resultados-busqueda">
      <table class="tabla">
        <thead><tr><th>Descripción</th><th class="num">Precio</th><th class="num">Mayoreo</th><th class="num">Existencia</th></tr></thead>
        <tbody id="resultados-productos"></tbody>
      </table>
    </div>
    <div class="pie"><small>↑↓ para moverse, Enter para agregar, Esc para cerrar</small></div>
  `);

  let resultados = [];
  let seleccion = 0;
  const entrada = modal.querySelector('#entrada-busqueda');
  const cuerpo = modal.querySelector('#resultados-productos');

  function pintarResultados() {
    cuerpo.innerHTML = resultados
      .map((p, i) => {
        const existencia = existenciaLocal(p);
        return `<tr data-indice="${i}" class="${i === seleccion ? 'seleccionado' : ''}">
          <td>${escaparHtml(p.descripcion)}${p.es_coctel ? ' <span class="chip ok">Cóctel</span>' : ''}${p.codigo_barras ? `<br><small>${escaparHtml(p.codigo_barras)}</small>` : ''}</td>
          <td class="num">${dinero(p.precio_venta)}${vendeCaja(p) ? `<br><small>caja c/${p.piezas_caja}: ${dinero(p.precio_caja)}</small>` : ''}</td>
          <td class="num">${p.precio_mayoreo != null ? dinero(p.precio_mayoreo) + (p.cantidad_mayoreo ? `<br><small>desde ${p.cantidad_mayoreo}</small>` : '') : '—'}</td>
          <td class="num ${p.usa_inventario && existencia <= 0 ? 'texto-rojo' : ''}">${p.usa_inventario ? existencia : '—'}</td>
        </tr>`;
      })
      .join('') || '<tr><td colspan="4" class="vacio">Sin resultados</td></tr>';
  }

  let temporizador = null;
  entrada.addEventListener('input', () => {
    clearTimeout(temporizador);
    temporizador = setTimeout(async () => {
      try {
        resultados = await api('/api/productos/buscar?q=' + encodeURIComponent(entrada.value));
      } catch (err) {
        aviso(err.message, 'error');
        resultados = [];
      }
      seleccion = 0;
      pintarResultados();
    }, 200);
  });

  function elegir(i) {
    if (!resultados[i]) return;
    if (agregarProducto(resultados[i], 1)) cerrarModal();
  }

  entrada.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); seleccion = Math.min(seleccion + 1, resultados.length - 1); pintarResultados(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); seleccion = Math.max(seleccion - 1, 0); pintarResultados(); }
    if (e.key === 'Enter') { e.preventDefault(); elegir(seleccion); }
  });
  cuerpo.addEventListener('click', (e) => {
    const fila = e.target.closest('tr[data-indice]');
    if (fila) elegir(Number(fila.dataset.indice));
  });
  // El renglón bajo el cursor queda como el elegido (Enter agrega ese); sin volver a pintar la lista
  cuerpo.addEventListener('mouseover', (e) => {
    const fila = e.target.closest('tr[data-indice]');
    if (!fila || Number(fila.dataset.indice) === seleccion) return;
    seleccion = Number(fila.dataset.indice);
    cuerpo.querySelectorAll('tr.seleccionado').forEach((tr) => tr.classList.remove('seleccionado'));
    fila.classList.add('seleccionado');
  });
}

// ---------- Cobro (F12) ----------
// Formas de pago con ícono (como en Eleventa); la letra también la elige desde el teclado
const FORMAS_COBRO = [
  { valor: 'efectivo', nombre: 'Efectivo', tecla: 'E', icono: 'i-pago-efectivo' },
  { valor: 'tarjeta', nombre: 'Tarjeta', tecla: 'T', icono: 'i-pago-tarjeta' },
  { valor: 'dolar', nombre: 'Dólares', tecla: 'D', icono: 'i-pago-dolar' },
  { valor: 'mixto', nombre: 'Mixto', detalle: 'Efectivo + tarjeta', tecla: 'M', icono: 'i-pago-mixto' },
  { valor: 'credito', nombre: 'Crédito', detalle: 'Fiado', tecla: 'C', icono: 'i-pago-credito' },
];

async function abrirCobro() {
  if (Venta.carrito.length === 0) {
    aviso('No hay artículos en la venta', 'error');
    return;
  }
  if (!App.apertura) {
    await pedirApertura({ cancelable: true });
    if (!App.apertura) return;
  }
  const total = totalVenta();
  const tipoCambio = App.apertura?.tipo_cambio || 0;
  // Solo se puede fiar a clientes con crédito autorizado
  let clientes = [];
  try {
    clientes = (await api('/api/clientes')).filter((c) => c.credito_autorizado);
  } catch { /* sin clientes, el crédito no estará disponible */ }
  const modal = abrirModal(`
    <h3>Cobrar</h3>
    <div class="total-cobro">${dinero(total)}</div>
    ${tipoCambio > 0 ? `<div class="conteo-articulos" style="text-align:center">≈ ${(total / tipoCambio).toFixed(2)} USD (T.C. $${tipoCambio.toFixed(2)})</div>` : ''}
    <div class="formas-pago" role="radiogroup" aria-label="Forma de pago">
      ${FORMAS_COBRO.map((f) => `<button type="button" class="forma-pago ${f.valor === 'efectivo' ? 'activa' : ''}" data-forma="${f.valor}"
          role="radio" aria-checked="${f.valor === 'efectivo'}" title="${f.nombre} (tecla ${f.tecla})">
          <small class="tecla-forma">${f.tecla}</small>
          <svg class="icono"><use href="#${f.icono}"/></svg>
          <b>${f.nombre}</b>${f.detalle ? `<span>${f.detalle}</span>` : ''}
        </button>`).join('')}
    </div>
    <input type="hidden" id="cobro-forma" value="efectivo">
    <div class="fila">
      <label id="etiqueta-pago">Pago recibido ($)
        <input type="number" id="cobro-pago" step="0.01" min="0" value="${total.toFixed(2)}">
      </label>
      <label id="etiqueta-pago-usd" hidden>Pago recibido (USD)
        <input type="number" id="cobro-pago-usd" step="0.01" min="0" value="${tipoCambio > 0 ? Math.ceil((total / tipoCambio) * 100) / 100 : ''}">
      </label>
      <label id="etiqueta-mixto" hidden>Efectivo recibido ($)
        <input type="number" id="cobro-mixto-efectivo" step="0.01" min="0" placeholder="0.00">
      </label>
      <label id="etiqueta-cliente" hidden>Cliente
        <select id="cobro-cliente">
          ${clientes.map((c) => `<option value="${c.id}" ${c.id === Venta.clienteSugerido ? 'selected' : ''}>${escaparHtml(c.nombre)} (debe ${dinero(c.saldo)}${c.credito_disponible != null ? `, disponible ${dinero(c.credito_disponible)}` : ''})</option>`).join('') ||
            '<option value="" disabled selected>No hay clientes con crédito autorizado</option>'}
        </select>
      </label>
    </div>
    <div class="fila-esperado" id="fila-cambio">Cambio (pesos): <b id="cobro-cambio">$0.00</b></div>
    <div class="fila-esperado" id="fila-tarjeta" hidden>Se cobra a tarjeta: <b id="cobro-tarjeta">$0.00</b></div>
    <label>Notas del ticket (opcional)
      <input type="text" id="cobro-nota" placeholder="Ej. Se entrega en la tarde" autocomplete="off" maxlength="300">
    </label>
    <div id="cobro-error" class="mensaje-error" hidden></div>
    <div class="pie">
      <button class="boton" id="cobro-cancelar">Cancelar (Esc)</button>
      <button class="boton primario" id="cobro-sin-imprimir">Cobrar sin imprimir (F2)</button>
      <button class="boton exito grande" id="cobro-imprimir"><svg class="icono"><use href="#i-imprimir"/></svg>Cobrar e imprimir (F1 o Enter)</button>
    </div>
  `);

  const forma = modal.querySelector('#cobro-forma');
  const pago = modal.querySelector('#cobro-pago');
  const pagoUsd = modal.querySelector('#cobro-pago-usd');
  const mixtoEfectivo = modal.querySelector('#cobro-mixto-efectivo');
  const cambioEl = modal.querySelector('#cobro-cambio');

  function actualizar() {
    const f = forma.value;
    modal.querySelector('#etiqueta-pago').hidden = f !== 'efectivo';
    modal.querySelector('#etiqueta-pago-usd').hidden = f !== 'dolar';
    modal.querySelector('#etiqueta-mixto').hidden = f !== 'mixto';
    modal.querySelector('#etiqueta-cliente').hidden = f !== 'credito';
    modal.querySelector('#fila-cambio').hidden = f !== 'efectivo' && f !== 'dolar';
    modal.querySelector('#fila-tarjeta').hidden = f !== 'mixto';

    let cambio = 0;
    if (f === 'efectivo') cambio = Number(pago.value) - total;
    if (f === 'dolar') cambio = Number(pagoUsd.value) * tipoCambio - total;
    cambioEl.textContent = dinero(Math.max(cambio, 0));
    cambioEl.className = cambio < -0.005 ? 'texto-rojo' : 'texto-verde';

    if (f === 'mixto') {
      const restante = total - (Number(mixtoEfectivo.value) || 0);
      modal.querySelector('#cobro-tarjeta').textContent = dinero(Math.max(restante, 0));
    }
  }
  forma.addEventListener('change', () => {
    actualizar();
    // Donde se escribe el pago de esa forma; con tarjeta no hay nada que escribir: listo para cobrar
    const visible = { efectivo: pago, dolar: pagoUsd, mixto: mixtoEfectivo, credito: modal.querySelector('#cobro-cliente') }[forma.value];
    if (visible) {
      visible.focus();
      if (visible.tagName === 'INPUT') visible.select();
    } else {
      modal.querySelector('#cobro-imprimir').focus();
    }
  });
  function elegirForma(valor) {
    forma.value = valor;
    modal.querySelectorAll('.forma-pago').forEach((b) => {
      const activa = b.dataset.forma === valor;
      b.classList.toggle('activa', activa);
      b.setAttribute('aria-checked', String(activa));
    });
    forma.dispatchEvent(new Event('change'));
  }
  modal.querySelector('.formas-pago').addEventListener('click', (e) => {
    const boton = e.target.closest('[data-forma]');
    if (boton) elegirForma(boton.dataset.forma);
  });
  pago.addEventListener('input', actualizar);
  pagoUsd.addEventListener('input', actualizar);
  mixtoEfectivo.addEventListener('input', actualizar);
  pago.focus();
  pago.select();
  actualizar();

  let cobrando = false;
  async function confirmar(imprimir) {
    if (cobrando) return; // evita cobrar dos veces con doble Enter
    const errorEl = modal.querySelector('#cobro-error');
    errorEl.hidden = true;
    cobrando = true;
    try {
      const respuesta = await api('/api/ventas', {
        method: 'POST',
        body: {
          partidas: Venta.carrito.map((r) => {
            if (r.producto.comun) return { comun: true, descripcion: r.producto.descripcion, cantidad: r.cantidad, precio: r.producto.precio_venta };
            const especial = r.precioManual != null ? { precio_manual: Number(r.precioManual) } : {};
            if (r.prestamo) return { producto_id: r.producto.id, cantidad: r.cantidad, prestamo_detalle_id: r.prestamo.detalle_id, ...especial };
            if (r.caja) return { producto_id: r.producto.id, cantidad: r.cantidad, caja: true, ...especial };
            if (r.coctel) return { producto_id: r.producto.id, cantidad: r.cantidad, coctel: { id: r.coctel.id, grupo: r.coctel.grupo, precio: r.coctel.precio } };
            return { producto_id: r.producto.id, cantidad: r.cantidad, ...(r.mayoreo ? { mayoreo: true } : {}), ...especial };
          }),
          forma_pago: forma.value,
          pago: forma.value === 'efectivo' ? Number(pago.value) : totalVenta(),
          pago_usd: forma.value === 'dolar' ? Number(pagoUsd.value) : null,
          pago_efectivo: forma.value === 'mixto' ? Number(mixtoEfectivo.value) : null,
          cliente_id: forma.value === 'credito' ? Number(modal.querySelector('#cobro-cliente').value) : null,
          nota: modal.querySelector('#cobro-nota').value,
          cotizacion_id: Venta.cotizacion ? Venta.cotizacion.id : null,
        },
      });
      terminarTicketActual();
      if (respuesta.cotizacion) revisarCotizaciones();
      if (imprimir) await imprimirTicket(respuesta.ventaId, false);
      mostrarVentaTerminada(respuesta);
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
      if (err.codigo === 'COTIZACION_USADA') {
        // Ya se cobró en otra caja o la cancelaron: la venta sigue, pero con los precios de hoy
        Venta.cotizacion = null;
        pintarVenta();
        revisarCotizaciones();
        errorEl.textContent = `${err.message}. Se quitó de la venta: revisa el total y vuelve a cobrar.`;
        cerrarModal();
        aviso(errorEl.textContent, 'error');
      }
      if (err.codigo === 'SIN_APERTURA') {
        App.apertura = null;
        cerrarModal();
        await pedirApertura({ cancelable: true });
        if (App.apertura) aviso('Caja abierta. Vuelve a cobrar la venta (F12).');
      }
    } finally {
      cobrando = false;
    }
  }

  modal.querySelector('#cobro-sin-imprimir').addEventListener('click', () => confirmar(false));
  modal.querySelector('#cobro-imprimir').addEventListener('click', () => confirmar(true));
  modal.querySelector('#cobro-cancelar').addEventListener('click', cerrarModal);
  const teclasForma = Object.fromEntries(FORMAS_COBRO.map((f) => [f.tecla.toLowerCase(), f.valor]));
  modal.addEventListener('keydown', (e) => {
    // E, T, D, M, C eligen la forma de pago (salvo al escribir la nota o elegir el cliente)
    const escribiendo = e.target.id === 'cobro-nota' || e.target.tagName === 'SELECT';
    const formaDeTecla = teclasForma[String(e.key).toLowerCase()];
    if (formaDeTecla && !escribiendo && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      elegirForma(formaDeTecla);
      return;
    }
    if (e.key === 'F1') { e.preventDefault(); confirmar(true); return; }
    if (e.key === 'F2') { e.preventDefault(); confirmar(false); return; }
    if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') {
      e.preventDefault();
      confirmar(true);
    }
  });
}

function mostrarVentaTerminada({ folio, cambio, inventarioPendiente, avisoSincronizacion, cotizacion }) {
  const modal = abrirModal(`
    <h3>Venta realizada — Folio ${folio}</h3>
    ${cotizacion ? `<div class="franja-aviso info">Se cobró la cotización folio ${cotizacion.folio}${cotizacion.vigente ? ' con sus precios' : ' (vencida: con los precios de hoy)'}.</div>` : ''}
    <div>CAMBIO:</div>
    <div class="cambio-grande">${dinero(cambio)}</div>
    ${inventarioPendiente ? `<div class="franja-aviso info">${escaparHtml(avisoSincronizacion || 'El inventario se actualizará en la central cuando vuelva el internet.')}</div>` : ''}
    <div class="pie">
      <button class="boton primario grande" id="terminada-cerrar">Cerrar (Enter/Esc)</button>
    </div>
  `);
  modal.querySelector('#terminada-cerrar').addEventListener('click', cerrarModal);
  modal.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); cerrarModal(); }
  });
}

// Texto corto de cómo se pagó una venta (para el historial)
function descripcionPago(venta) {
  if (venta.forma_pago === 'efectivo') return dinero(venta.pago);
  if (venta.forma_pago === 'dolar') return `${(venta.pago_usd || 0).toFixed(2)} USD`;
  if (venta.forma_pago === 'mixto') {
    return `${dinero(venta.pago_efectivo)} efectivo + ${dinero(venta.pago_tarjeta)} tarjeta`;
  }
  return NOMBRES_FORMA_PAGO[venta.forma_pago] || venta.forma_pago;
}

async function imprimirTicket(ventaId, cerrarAlTerminar = true) {
  try {
    const venta = await api('/api/ventas/' + ventaId);
    await Impresion.imprimirVenta(venta);
  } catch (err) {
    aviso('No se pudo imprimir el ticket: ' + err.message, 'error');
  }
  if (cerrarAlTerminar) cerrarModal();
}

// ---------- Reimprimir el último ticket ----------
async function reimprimirUltimoTicket() {
  try {
    const ultima = await api('/api/ventas/ultima');
    await imprimirTicket(ultima.id, false);
  } catch (err) {
    aviso(err.message, 'error');
  }
}

// ---------- Historial de ventas (estilo Eleventa) ----------
async function abrirVentasDelDia() {
  const hoy = new Date().toLocaleDateString('sv-SE');
  const modal = abrirModal(`
    <h3>Historial de ventas</h3>
    <div class="historial">
      <div class="historial-lista">
        <input type="text" id="hv-buscar" class="entrada" placeholder="Puedes buscar por folio o nombre del cliente…" autocomplete="off">
        <div class="resultados-busqueda historial-tabla">
          <table class="tabla">
            <thead><tr><th class="num">Folio</th><th class="num">Arts.</th><th>Hora</th><th>Pago</th><th class="num">Total</th></tr></thead>
            <tbody id="hv-cuerpo"></tbody>
          </table>
        </div>
        <div class="fila historial-filtros">
          <label>Del día <input type="date" id="hv-fecha" value="${hoy}"></label>
          <button class="boton" id="hv-hoy" style="align-self:flex-end">Hoy</button>
          <label>Cajero <select id="hv-cajero"><option value="">Todos</option></select></label>
        </div>
        <small><span class="muestra-credito"></span> Ventas a crédito · las canceladas aparecen tachadas</small>
        <div id="hv-resumen" class="dato-secundario"></div>
      </div>
      <div class="historial-detalle">
        <div id="hv-sin-seleccion">Selecciona una venta para ver su detalle</div>
        <div id="hv-detalle" hidden>
          <p><b>Folio:</b> <span id="hv-d-folio">-</span> <span id="hv-d-estado"></span><br>
             <b>Cajero:</b> <span id="hv-d-cajero">-</span><br>
             <b>Cliente:</b> <span id="hv-d-cliente">-</span><br>
             <b>Fecha:</b> <span id="hv-d-fecha">-</span></p>
          <div id="hv-d-cancelacion" class="mensaje-error" hidden></div>
          <div class="resultados-busqueda historial-tabla">
            <table class="tabla">
              <thead><tr><th class="num">Cant.</th><th>Descripción</th><th class="num">Importe</th></tr></thead>
              <tbody id="hv-d-partidas"></tbody>
            </table>
          </div>
          <table class="tabla-simple">
            <tr><td>Forma de pago:</td><td class="num" id="hv-d-forma">-</td></tr>
            <tr><td>Pagó con:</td><td class="num" id="hv-d-pago">$0.00</td></tr>
            <tr><td>Cambio:</td><td class="num" id="hv-d-cambio">$0.00</td></tr>
            <tr><td><b>Total:</b></td><td class="num"><b id="hv-d-total">$0.00</b></td></tr>
          </table>
          <div class="acciones">
            <button class="boton primario" id="hv-imprimir"><svg class="icono"><use href="#i-imprimir"/></svg>Imprimir copia</button>
            <button class="boton peligro-suave" id="hv-cancelar" hidden><svg class="icono"><use href="#i-x"/></svg>Cancelar venta</button>
          </div>
        </div>
      </div>
    </div>
    <div class="pie"><button class="boton" onclick="cerrarModal()">Cerrar ventana (Esc)</button></div>
  `);
  modal.classList.add('grande');

  const cuerpo = modal.querySelector('#hv-cuerpo');
  let ventas = [];
  let ventaSeleccionada = null;

  function pintarLista() {
    const filtro = modal.querySelector('#hv-buscar').value.trim().toLowerCase();
    const cajero = modal.querySelector('#hv-cajero').value;
    const visibles = ventas.filter(
      (v) =>
        (!cajero || v.cajero === cajero) &&
        (!filtro || String(v.folio).includes(filtro) || (v.cliente || '').toLowerCase().includes(filtro))
    );
    cuerpo.innerHTML = visibles
      .map(
        (v) => `<tr data-venta="${v.id}" class="${v.forma_pago === 'credito' ? 'venta-credito' : ''} ${v.cancelada ? 'venta-cancelada' : ''} ${v.id === ventaSeleccionada ? 'seleccionado' : ''}">
          <td class="num">${v.folio}</td>
          <td class="num">${v.articulos}</td>
          <td>${escaparHtml(String(v.fecha).slice(11, 16))}</td>
          <td>${escaparHtml(NOMBRES_FORMA_PAGO[v.forma_pago] || v.forma_pago)}</td>
          <td class="num">${dinero(v.total)}</td>
        </tr>`
      )
      .join('') || '<tr><td colspan="5">Sin ventas ese día</td></tr>';
    const activas = visibles.filter((v) => !v.cancelada);
    modal.querySelector('#hv-resumen').innerHTML = `<span>${activas.length} venta(s)</span><b>${dinero(activas.reduce((t, v) => t + v.total, 0))}</b>`;
  }

  async function cargarVentas() {
    const fecha = modal.querySelector('#hv-fecha').value;
    ventas = await api('/api/ventas?fecha=' + encodeURIComponent(fecha));
    // El filtro de cajero se arma con los cajeros que vendieron ese día
    const cajeros = [...new Set(ventas.map((v) => v.cajero))];
    modal.querySelector('#hv-cajero').innerHTML =
      '<option value="">Todos</option>' +
      cajeros.map((c) => `<option value="${escaparHtml(c)}">${escaparHtml(c)}</option>`).join('');
    ventaSeleccionada = null;
    modal.querySelector('#hv-detalle').hidden = true;
    modal.querySelector('#hv-sin-seleccion').hidden = false;
    pintarLista();
  }

  async function mostrarDetalle(ventaId) {
    const venta = await api('/api/ventas/' + ventaId);
    ventaSeleccionada = venta.id;
    modal.querySelector('#hv-sin-seleccion').hidden = true;
    modal.querySelector('#hv-detalle').hidden = false;
    modal.querySelector('#hv-d-folio').textContent = venta.folio;
    modal.querySelector('#hv-d-estado').innerHTML = venta.cancelada ? '<span class="chip cancelada">Cancelada</span>' : '';
    modal.querySelector('#hv-d-cajero').textContent = venta.cajero;
    modal.querySelector('#hv-d-cliente').textContent = venta.cliente || '—';
    modal.querySelector('#hv-d-fecha').textContent = venta.fecha;
    const cancelacion = modal.querySelector('#hv-d-cancelacion');
    cancelacion.hidden = !venta.cancelada;
    cancelacion.textContent = venta.cancelada
      ? `Cancelada el ${venta.cancelada_fecha} por ${venta.cancelada_por_nombre || ''}: ${venta.motivo_cancelacion || ''}`
      : '';
    modal.querySelector('#hv-d-partidas').innerHTML = venta.partidas
      .map((p) => `<tr><td class="num">${p.cajas ? `${p.cajas} caja${p.cajas === 1 ? '' : 's'}` : p.cantidad}</td>
        <td>${escaparHtml(p.descripcion)}${p.coctel ? ` <span class="chip ok">${escaparHtml(p.coctel)}</span>` : ''}${Number(p.precio_manual) === 1 ? ' <span class="chip pendiente">Precio especial</span>' : ''}</td>
        <td class="num">${dinero(p.importe)}</td></tr>`)
      .join('');
    modal.querySelector('#hv-d-forma').textContent = NOMBRES_FORMA_PAGO[venta.forma_pago] || venta.forma_pago;
    modal.querySelector('#hv-d-pago').textContent = descripcionPago(venta);
    modal.querySelector('#hv-d-cambio').textContent = dinero(venta.cambio);
    modal.querySelector('#hv-d-total').textContent = dinero(venta.total);
    // Solo se cancelan ventas del turno actual (todavía sin corte de caja)
    modal.querySelector('#hv-cancelar').hidden = Boolean(venta.cancelada || venta.corte_id);
    pintarLista();
  }

  async function cancelarSeleccionada() {
    const venta = ventas.find((v) => v.id === ventaSeleccionada);
    if (!venta) return;
    const motivo = await pedirTexto({
      titulo: `Cancelar la venta folio ${venta.folio}`,
      mensaje: `Se cancelará la venta por ${dinero(venta.total)}. La mercancía regresa al inventario${venta.forma_pago === 'credito' ? ' y se quita el cargo de la cuenta del cliente' : ''}. Devuelve el dinero al cliente.`,
      etiqueta: 'Motivo de la cancelación',
      boton: 'Sí, cancelar la venta',
    });
    if (motivo === null) return;
    try {
      await api(`/api/ventas/${venta.id}/cancelar`, { method: 'POST', body: { motivo } });
      aviso(`Venta folio ${venta.folio} cancelada`, 'exito');
      await cargarVentas();
      await mostrarDetalle(venta.id);
    } catch (err) {
      aviso(err.message, 'error');
    }
  }

  cuerpo.addEventListener('click', (e) => {
    const fila = e.target.closest('tr[data-venta]');
    if (fila) mostrarDetalle(Number(fila.dataset.venta)).catch((err) => aviso(err.message, 'error'));
  });
  modal.querySelector('#hv-imprimir').addEventListener('click', () => {
    if (ventaSeleccionada) imprimirTicket(ventaSeleccionada, false);
  });
  modal.querySelector('#hv-cancelar').addEventListener('click', cancelarSeleccionada);
  modal.querySelector('#hv-fecha').addEventListener('change', cargarVentas);
  modal.querySelector('#hv-hoy').addEventListener('click', () => {
    modal.querySelector('#hv-fecha').value = new Date().toLocaleDateString('sv-SE');
    cargarVentas();
  });
  modal.querySelector('#hv-buscar').addEventListener('input', pintarLista);
  modal.querySelector('#hv-cajero').addEventListener('change', pintarLista);
  cargarVentas().catch((err) => aviso(err.message, 'error'));
}

// ---------- Botones y teclas de la venta ----------
document.getElementById('boton-cobrar').addEventListener('click', abrirCobro);
document.getElementById('boton-buscar').addEventListener('click', abrirBusquedaProducto);
document.getElementById('boton-cancelar-venta').addEventListener('click', cancelarVenta);
document.getElementById('boton-reimprimir').addEventListener('click', reimprimirUltimoTicket);
document.getElementById('boton-ventas-dia').addEventListener('click', abrirVentasDelDia);
document.getElementById('boton-articulo-comun').addEventListener('click', abrirArticuloComun);
document.getElementById('boton-coctel').addEventListener('click', () => abrirCoctel());
document.getElementById('boton-cotizaciones').addEventListener('click', abrirCotizaciones);

document.getElementById('boton-abrir-caja').addEventListener('click', () => pedirApertura({ cancelable: true }));

document.addEventListener('app:listo', () => {
  restaurarTickets();
  revisarCotizaciones();
  setInterval(revisarCotizaciones, 60000);
});

document.addEventListener('keydown', (e) => {
  const ventaActiva = document.getElementById('seccion-venta').classList.contains('activa');
  if (!ventaActiva || hayModalAbierto()) return;
  if (e.key === 'F3') { e.preventDefault(); abrirBusquedaProducto(); }
  if (e.key === 'Insert') { e.preventDefault(); abrirArticuloComun(); }
  if (e.key === 'F10') { e.preventDefault(); abrirCoctel(); }
  if (e.key === 'F11') { e.preventDefault(); alternarMayoreo(); }
  if (e.key === 'F12') { e.preventDefault(); abrirCobro(); }
  if (e.key === 'F4') { e.preventDefault(); cancelarVenta(); }
  // Tickets: Ctrl+N abre otro; Ctrl+Tab (o Ctrl+Shift+Tab) pasa al siguiente (o al anterior)
  if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') { e.preventDefault(); nuevoTicket(); }
  if (e.ctrlKey && e.key === 'Tab') {
    e.preventDefault();
    cambiarTicket((Tickets.actual + (e.shiftKey ? Tickets.lista.length - 1 : 1)) % Tickets.lista.length);
  }
  // Supr quita el renglón seleccionado; si se está escribiendo un código, borra la letra como siempre
  if (e.key === 'Delete' && document.activeElement === entradaCodigo && entradaCodigo.value === '' && Venta.filaSeleccionada >= 0) {
    e.preventDefault();
    Venta.carrito.splice(Venta.filaSeleccionada, 1);
    Venta.filaSeleccionada = Math.min(Venta.filaSeleccionada, Venta.carrito.length - 1);
    pintarVenta();
  }
});

// La barra de teclas va en un solo renglón: si no caben todas, se esconden las del final (las menos usadas)
function ajustarAyudaTeclas() {
  const barra = document.getElementById('ayuda-teclas-venta');
  if (!barra || !barra.offsetParent) return;
  const partes = [...barra.children];
  partes.forEach((p) => { p.hidden = false; });
  for (let i = partes.length - 1; i > 0 && barra.scrollWidth > barra.clientWidth + 1; i -= 1) partes[i].hidden = true;
}
window.addEventListener('resize', ajustarAyudaTeclas);
document.fonts?.ready?.then(ajustarAyudaTeclas);
document.addEventListener('app:listo', ajustarAyudaTeclas);

App.alMostrarSeccion.venta = () => {
  entradaCodigo.focus();
  ajustarAyudaTeclas();
};

pintarVenta();
