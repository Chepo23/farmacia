// Pantalla de venta (estilo Eleventa)
//
// Varias ventas abiertas a la vez, en pestañas ("tickets"), como en Eleventa: mientras un cliente
// busca su dinero se puede atender al siguiente. Las ventas sin cobrar se guardan en esta
// computadora: si se cierra el programa (o se va la luz), siguen ahí al volver a abrirlo.
// En las horas pesadas llegan a tener un poco más de 20 abiertos: se deja margen.
const MAX_TICKETS = 30;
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
    // Clave de su cobro: se guarda con el ticket desde que se abre, así al volver a abrir el programa después de un
    // apagón se sabe si ese cobro alcanzó a guardarse (revisarCobros)
    operacion: claveDeCobro(),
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
// Un mayoreo abajo del costo no se aplica: se cobra el precio normal (el servidor hace lo mismo)
const mayoreoConGanancia = (p) => p.precio_mayoreo != null && Number(p.precio_mayoreo) + 0.005 >= (Number(p.precio_costo) || 0);
function aplicaMayoreo(producto, t = Venta) {
  if (producto.comun || !mayoreoConGanancia(producto)) return false;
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
// Está en $0.00: al cobrar se pregunta (enCero: el cajero ya dijo que así se cobra)
const sinPrecio = (r, t = Venta) => !r.coctel && !(precioRenglon(r, t) > 0);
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
    <td>${escaparHtml(r.producto.descripcion)}${r.caja ? ` <span class="chip enviado">Caja c/${piezasCaja}</span>` : ''}${mayoreo ? ' <span class="chip enviado">Mayoreo</span>' : ''}${cotizado != null ? ' <span class="chip ok">Precio cotizado</span>' : ''}${pasado && !especial ? ` <span class="chip pendiente" title="Se cotizaron ${cotizadoAqui.cantidad}">Más de lo cotizado: precio normal</span>` : ''}${especial ? ' <span class="chip ok">Precio especial</span>' : ''}${sinPrecio(r) ? ` <span class="chip pendiente">${r.enCero ? 'No se cobra' : 'Sin precio'}</span>` : ''}${!r.prestamo && faltaExistencia(r.producto) ? ` <span class="chip pendiente" title="Si lo tienes en la mano sí se puede vender; el jefe recibe un aviso">En el sistema hay ${textoHay(r.producto)}</span>` : ''}${r.prestamo ? ` <span class="chip pendiente" title="Ya salió del inventario cuando se prestó">Préstamo P-${r.prestamo.folio}</span>` : ''}${presentacion}</td>
    <td class="num ${enCoctel ? '' : 'col-precio'}" ${enCoctel ? '' : 'title="Doble clic para cambiar el precio solo en esta venta"'}>${enCoctel ? '<small class="texto-suave">en el cóctel</small>'
      : `${dinero(precio)}${especial && precioNormalRenglon(r) > 0 ? `<small class="precio-antes">antes ${dinero(precioNormalRenglon(r))}</small>` : ''}`}</td>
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

// mostrar: que el renglón elegido (lo último que se escaneó o se cambió) quede a la vista en un ticket largo
function pintarVenta({ mostrar = true } = {}) {
  // Una cantidad a medio escribir se guarda antes de volver a pintar la tabla (su campo se va a quitar)
  if (esCantidad(document.activeElement)) document.activeElement.blur();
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
  // Después del corte la caja queda cerrada, y con un turno de otro día falta su corte: en los dos casos se
  // pueden armar ventas, y al cobrar se abre la caja o se pregunta qué hacer con ese turno
  const deOtroDia = turnoDeOtroDia();
  document.getElementById('franja-caja').hidden = !(App.usuario && (!App.apertura || deOtroDia));
  document.getElementById('texto-caja').textContent = deOtroDia
    ? `La caja está abierta desde el ${textoDelDia(deOtroDia.fecha)} y no se ha hecho su corte. Puedes armar ventas; al cobrar se pregunta qué hacer.`
    : 'La caja está cerrada (ya se hizo el corte). Puedes armar ventas y dejarlas en sus tickets; al cobrar se pide abrir la caja.';
  document.getElementById('boton-abrir-caja').textContent = deOtroDia ? 'Resolver' : 'Abrir caja';
  pintarSinAgregar();
  if (mostrar) mostrarElegido(); // al final: las franjas de aviso le quitan lugar a la tabla
  guardarTickets();
}

// En una lista que no cabe completa, la recorre lo necesario para ver el renglón elegido
function mostrarElegido(cuerpo = document.getElementById('cuerpo-venta')) {
  cuerpo.querySelector('tr.seleccionado')?.scrollIntoView({ block: 'nearest' });
}

// ---------- Pestañas de venta (tickets) ----------
const resumenTicket = (t) => (t.carrito.length ? `${articulosDe(t)} art. · ${dinero(totalVenta(t))}` : 'Vacío');

function pintarPestanas() {
  const contenedor = document.getElementById('pestanas-venta');
  contenedor.innerHTML = Tickets.lista.map((t, i) => `
    <div class="pestana-venta ${i === Tickets.actual ? 'activa' : ''}" role="tab" aria-selected="${i === Tickets.actual}">
      <button type="button" class="pestana-venta-boton" data-ticket="${i}" title="${escaparHtml(nombreTicket(t))}: doble clic para ponerle nombre (por ejemplo, el del cliente)">
        <b>${escaparHtml(nombreTicket(t))}</b>
        <small>${resumenTicket(t)}</small>
      </button>
      ${Tickets.lista.length > 1 ? `<button type="button" class="pestana-venta-cerrar" data-cerrar="${i}" title="Cerrar este ticket" aria-label="Cerrar ${escaparHtml(nombreTicket(t))}"><svg class="icono"><use href="#i-x"/></svg></button>` : ''}
    </div>`).join('');
  ajustarPestanas();
}

// Las pestañas ocupan a lo más dos filas (el alto lo limita app.css). Si no caben, se angostan; si aun así no caben,
// se deslizan dentro de esas dos filas (con el dedo o la rueda del ratón), la que se está viendo siempre queda a la
// vista y aparece "Ver todos" para buscar cualquiera por su nombre.
function ajustarPestanas() {
  const contenedor = document.getElementById('pestanas-venta');
  if (!contenedor.clientWidth) return; // la venta no se ve: se acomoda al volver a ella (ResizeObserver)
  const desborda = () => contenedor.scrollHeight > contenedor.clientHeight + 1;
  contenedor.classList.remove('compactas');
  if (desborda()) contenedor.classList.add('compactas');
  const escondidas = desborda();
  document.getElementById('ticket-todos').hidden = !escondidas;
  document.getElementById('cuenta-tickets').textContent = `${Tickets.lista.length} abiertos`;
  const activa = contenedor.querySelector('.pestana-venta.activa');
  if (!escondidas || !activa) return;
  // Solo se desliza la barra de pestañas (scrollIntoView movería también la pantalla)
  const caja = contenedor.getBoundingClientRect();
  const pestana = activa.getBoundingClientRect();
  if (pestana.top < caja.top) contenedor.scrollTop -= caja.top - pestana.top + 2;
  else if (pestana.bottom > caja.bottom) contenedor.scrollTop += pestana.bottom - caja.bottom + 2;
}

let ajustePendiente = false;
function programarAjustePestanas() {
  if (ajustePendiente) return;
  ajustePendiente = true;
  requestAnimationFrame(() => {
    ajustePendiente = false;
    ajustarPestanas();
  });
}
// Al cambiar el tamaño de la ventana, o al regresar a la venta desde otra sección
if (window.ResizeObserver) new ResizeObserver(programarAjustePestanas).observe(document.getElementById('barra-tickets'));
else window.addEventListener('resize', programarAjustePestanas);
// Con las letras ya cargadas los nombres miden distinto (al abrir el programa con muchos tickets guardados)
document.fonts?.ready.then(programarAjustePestanas);

// Todos los tickets en tarjetas grandes (fáciles de tocar), con buscador por nombre
function abrirTodosLosTickets() {
  const modal = abrirModal(`
    <h3>Tickets abiertos (${Tickets.lista.length} de ${MAX_TICKETS})</h3>
    <input type="text" id="tickets-buscar" class="entrada" placeholder="Buscar por nombre…" autocomplete="off" aria-label="Buscar un ticket por su nombre">
    <div class="tickets-todos" id="tickets-todos">
      ${Tickets.lista.map((t, i) => `
        <button type="button" class="ticket-tarjeta ${i === Tickets.actual ? 'activa' : ''}" data-ir="${i}">
          <b>${escaparHtml(nombreTicket(t))}</b>
          <small>${resumenTicket(t)}</small>
        </button>`).join('')}
    </div>
    <p class="texto-suave" id="tickets-ninguno" hidden>Ningún ticket tiene ese nombre.</p>
    <div class="pie">
      <button type="button" class="boton" id="tickets-regresar">Regresar</button>
      <button type="button" class="boton primario" id="tickets-nuevo"><svg class="icono"><use href="#i-mas"/></svg>Nuevo ticket</button>
    </div>`);
  modal.classList.add('grande');
  const buscar = modal.querySelector('#tickets-buscar');
  const tarjetas = [...modal.querySelectorAll('[data-ir]')];
  const ir = (i) => {
    cerrarModal();
    cambiarTicket(i);
  };
  buscar.addEventListener('input', () => {
    const texto = sinAcentos(buscar.value.trim());
    let visibles = 0;
    for (const tarjeta of tarjetas) {
      const si = !texto || sinAcentos(nombreTicket(Tickets.lista[Number(tarjeta.dataset.ir)])).includes(texto);
      tarjeta.hidden = !si;
      if (si) visibles += 1;
    }
    modal.querySelector('#tickets-ninguno').hidden = visibles > 0;
  });
  buscar.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const primera = tarjetas.find((t) => !t.hidden);
    if (primera) ir(Number(primera.dataset.ir));
  });
  modal.querySelector('#tickets-todos').addEventListener('click', (e) => {
    const tarjeta = e.target.closest('[data-ir]');
    if (tarjeta) ir(Number(tarjeta.dataset.ir));
  });
  modal.querySelector('#tickets-regresar').addEventListener('click', cerrarModal);
  modal.querySelector('#tickets-nuevo').addEventListener('click', () => {
    if (Tickets.lista.length >= MAX_TICKETS) {
      nuevoTicket(); // dice que ya son muchos
      return;
    }
    cerrarModal();
    nuevoTicket();
  });
  modal.querySelector('.ticket-tarjeta.activa')?.scrollIntoView({ block: 'nearest' });
}

document.getElementById('ticket-nuevo').addEventListener('click', () => {
  if (!nuevoTicket()) entradaCodigo.focus();
});
document.getElementById('ticket-todos').addEventListener('click', abrirTodosLosTickets);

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

// Cierra el ticket que se cobró aunque mientras tanto se haya cambiado a otro
function terminarTicket(ticket) {
  const i = Tickets.lista.indexOf(ticket);
  if (i < 0) return;
  if (i === Tickets.actual) terminarTicketActual();
  else quitarTicket(i);
}

// Clave de un cobro: si la respuesta se pierde y se vuelve a cobrar el mismo ticket, el servidor contesta la venta que
// ya guardó en vez de registrarla otra vez (src/operaciones.js)
function claveDeCobro() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}
const esClaveCobro = (texto) => /^[\w-]{16,64}$/.test(String(texto || ''));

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
      // Como en F4: un Enter perdido (el del lector de códigos) no borra la venta
      botonNo: 'No, dejarlo',
      enfocarNo: true,
      peligro: true,
    });
    if (!cerrar) return;
  }
  t.cerrado = true; // lo que se escaneó aquí y todavía no entra ya no se agrega a otra venta
  quitarTicket(Tickets.lista.indexOf(t));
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
    // En el programa de escritorio se escribe al disco luego luego: si no, tarda unos segundos y un apagón se lo lleva
    window.farmaciaEscritorio?.guardarVentasAbiertas?.();
  } catch { /* sin almacenamiento: las ventas abiertas solo duran mientras el programa esté abierto */ }
}

// Pone en esas ventas los datos de hoy de cada producto (precio y existencia). Lo que ya no está en el
// catálogo se quita; regresa sus nombres.
async function ponerAlDia(tickets) {
  const ids = [...new Set(tickets.flatMap((t) => t.carrito.filter((r) => !r.producto.comun)
    .flatMap((r) => [Number(r.producto.id), ...(r.coctel && r.coctel.id ? [Number(r.coctel.id)] : [])])))];
  const quitados = [];
  if (!ids.length) return quitados;
  const frescos = new Map((await api(`/api/productos?ids=${ids.join(',')}`)).map((p) => [p.id, p]));
  for (const t of tickets) {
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
  return quitados;
}

// Al abrir el programa: qué pasó con los cobros que se quedaron a medias la vez pasada (se fue la luz o se cerró el
// programa mientras se cobraba). Si sí se guardó, esa venta ya no está por cobrar; si se deshizo, sigue abierta y se
// cobra con otra clave (src/a-medias.js). Si el servidor no contesta todo sigue igual: al cobrar se revisa con su clave.
async function revisarCobros(tickets) {
  let revision;
  try {
    revision = await api('/api/ventas/cobros', { method: 'POST', body: { claves: tickets.map((t) => t.operacion) } });
  } catch {
    return { tickets, avisos: [] };
  }
  const avisos = [];
  const cobradas = new Map((revision.cobradas || []).map((c) => [c.clave, c]));
  const deshechas = new Map((revision.deshechas || []).map((d) => [d.clave, d]));
  const quedan = tickets.filter((t) => {
    const venta = cobradas.get(t.operacion);
    if (venta) {
      avisos.push(`${nombreTicket(t)} sí se cobró antes de que se cerrara el programa (folio ${venta.folio}, ${dinero(venta.total)}): `
        + 'ya no está por cobrar. Si el cliente no se llevó su ticket, reimprímelo en «Ventas del día».');
    }
    return !venta;
  });
  for (const t of quedan.filter((x) => deshechas.has(x.operacion))) {
    avisos.push(`El cobro de ${nombreTicket(t)} (${dinero(deshechas.get(t.operacion).total)}) no alcanzó a guardarse cuando se cerró el `
      + 'programa y se deshizo: la venta sigue abierta. Revisa que esté completa; si el cliente ya pagó, cóbrala otra vez.');
    t.operacion = claveDeCobro(); // con la de antes ya no se puede cobrar
  }
  for (const o of revision.otras || []) avisos.push(o.texto);
  return { tickets: quedan, avisos };
}

// Lo que pasó con los cobros de la vez pasada se queda a la vista hasta que el cajero lo ve
function avisarRecuperado(avisos) {
  if (!avisos.length) return;
  document.getElementById('lista-recuperado').replaceChildren(...avisos.map((texto) => Object.assign(document.createElement('li'), { textContent: texto })));
  document.getElementById('franja-recuperado').hidden = false;
  aviso(avisos.length === 1 ? avisos[0] : `Revisa lo que se quedó a medias la vez pasada (${avisos.length} avisos, arriba de las ventas)`, 'error', 10000);
}
document.getElementById('boton-recuperado-visto').addEventListener('click', () => {
  document.getElementById('franja-recuperado').hidden = true;
  entradaCodigo.focus();
});

// Al entrar: recupera las ventas que se dejaron sin cobrar, con los precios y existencias de hoy
async function restaurarTickets() {
  let guardado = null;
  try { guardado = JSON.parse(localStorage.getItem(claveTickets()) || 'null'); } catch { guardado = null; }
  const leidos = (guardado && Array.isArray(guardado.lista) ? guardado.lista : [])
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
      operacion: esClaveCobro(t.operacion) ? t.operacion : claveDeCobro(),
    }))
    .filter((t) => !ticketVacio(t));
  // Se pregunta aunque no haya ventas guardadas: también avisa de devoluciones y cancelaciones que se deshicieron
  const { tickets: recuperados, avisos } = await revisarCobros(leidos);
  ticketsListos = true;
  avisarRecuperado(avisos);
  if (!recuperados.length) {
    pintarVenta();
    return;
  }
  let quitados = [];
  try {
    quitados = await ponerAlDia(recuperados);
  } catch { /* sin conexión: se usan los datos guardados; el servidor revisa todo al cobrar */ }
  for (const t of recuperados) {
    for (const r of t.carrito) {
      const n = Number(String(r.producto.id).replace('comun-', ''));
      if (r.producto.comun && n > contadorComun) contadorComun = n;
    }
  }
  // Lo de ahora se junta después de la espera (con internet lento tarda): lo que el cajero escaneó mientras tanto
  // se queda, también el ticket donde está escaneando aunque su producto todavía no llegue
  const enCola = new Set(Capturas.cola.map((c) => c.ticket).filter(Boolean));
  const actuales = Tickets.lista.filter((t) => !ticketVacio(t) || enCola.has(t));
  Tickets.lista = [...recuperados.slice(0, Math.max(0, MAX_TICKETS - actuales.length)), ...actuales.slice(0, MAX_TICKETS)];
  if (!Tickets.lista.length) Tickets.lista.push(ticketNuevo());
  // Si ya está atendiendo a alguien, se sigue viendo ese ticket (no el de la vez pasada)
  const usando = actuales.includes(Venta) ? Tickets.lista.indexOf(Venta) : -1;
  Tickets.actual = usando >= 0 ? usando : Math.min(Math.max(Number(guardado.actual) || 0, 0), Tickets.lista.length - 1);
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

// Por qué no se puede dejar el renglón con esa cantidad ('' si sí se puede): de un préstamo solo se cobra lo
// que falta. Lo demás se vende aunque el sistema diga que no hay (si el producto está en la mano, el que está
// mal es el sistema): se avisa al cajero y le queda avisado al jefe.
function motivoNoAlcanza(renglon, cantidad) {
  return renglon.prestamo && cantidad > Number(renglon.prestamo.pendiente) + 1e-9
    ? `Del préstamo P-${renglon.prestamo.folio} solo faltan ${renglon.prestamo.pendiente} de "${renglon.producto.descripcion}"`
    : '';
}

function alcanza(renglon, cantidad) {
  const motivo = motivoNoAlcanza(renglon, cantidad);
  if (motivo) aviso(motivo, 'error');
  return !motivo;
}

// En la venta va más de lo que hay en el sistema. Cuenta todos los renglones del producto (suelto, en caja o en
// un cóctel): el inventario va en piezas.
function faltaExistencia(producto, t = Venta) {
  const piezas = t.carrito.reduce((s, r) => (!r.prestamo && r.producto.id === producto.id ? s + piezasRenglon(r) : s), 0);
  return piezas > existenciaLocal(producto) + 1e-9;
}
const textoHay = (producto) => `${existenciaLocal(producto)}${vendeCaja(producto) ? ' piezas' : ''}`;

function avisarExistencia(producto) {
  if (!faltaExistencia(producto)) return;
  aviso(`En el sistema hay ${textoHay(producto)} de "${producto.descripcion}". Si lo tienes en la mano sí se puede vender; el jefe recibe un aviso.`, 'error', 6000);
}

// Pone un producto en la venta. Regresa por qué no se pudo ('' si se agregó).
function ponerEnVenta(producto, cantidad) {
  // Un cóctel no se agrega como producto: se arma con el botón Cóctel (F10)
  if (producto.es_coctel) {
    if (hayModalAbierto()) cerrarModal();
    abrirCoctel();
    return '';
  }
  // Se suma al renglón suelto del mismo producto (no a una caja ni a un cóctel)
  const existente = Venta.carrito.find((r) => r.producto.id === producto.id && suelto(r));
  const renglon = existente || { producto, cantidad: 0 };
  renglon.producto = producto; // datos frescos (precio y existencia)
  const cantidadFinal = Math.round((renglon.cantidad + cantidad) * 1000) / 1000;
  const motivo = motivoNoAlcanza(renglon, cantidadFinal);
  if (motivo) return motivo;
  renglon.cantidad = cantidadFinal;
  if (!existente) Venta.carrito.push(renglon);
  Venta.filaSeleccionada = Venta.carrito.indexOf(renglon);
  pintarVenta();
  avisarExistencia(producto);
  return '';
}

function agregarProducto(producto, cantidad) {
  const motivo = ponerEnVenta(producto, cantidad);
  if (motivo) aviso(motivo, 'error');
  return !motivo;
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
    const cantidad = Math.round(Number(modal.querySelector('#com-cantidad').value) * 1000) / 1000;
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
  if (!mayoreoConGanancia(r.producto)) {
    aviso(`"${r.producto.descripcion}": su mayoreo (${dinero(r.producto.precio_mayoreo)}) está abajo del costo (${dinero(r.producto.precio_costo)}), se cobra el precio normal`, 'error', 6000);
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
function abrirPrecioRenglon(i, alAplicar = null) {
  const r = Venta.carrito[i];
  if (!r || r.coctel) return;
  const comun = Boolean(r.producto.comun);
  const normal = comun ? Number(r.producto.precio_venta) : precioNormalRenglon(r);
  const costo = costoRenglon(r);
  const unidad = r.caja ? `la caja c/${Number(r.producto.piezas_caja)}` : 'la pieza';
  const modal = abrirModal(`
    <h3>Precio en esta venta</h3>
    <p><b>${escaparHtml(r.producto.descripcion)}</b><br>
      ${comun ? 'Artículo común' : `${normal > 0 ? `Precio normal de ${unidad}: <b>${dinero(normal)}</b>` : 'No tiene precio en el catálogo'}${costo > 0 ? ` · costo: ${dinero(costo)}` : ''}`}</p>
    <div class="fila">
      <label>Precio nuevo ($) <input type="number" id="pr-precio" step="0.01" min="0" value="${precioRenglon(r).toFixed(2)}"></label>
      ${comun || !(normal > 0) ? '' : '<label>o descuento (%) <input type="number" id="pr-descuento" step="1" min="0" max="100" placeholder="0"></label>'}
    </div>
    <p class="texto-suave">Solo cambia en esta venta; el precio del producto sigue igual.${costo > 0 ? ' No se puede dejar abajo del costo.' : ''}</p>
    <div id="pr-error" class="mensaje-error" hidden></div>
    <div class="pie">
      ${r.precioManual != null && normal > 0 ? '<button class="boton" id="pr-normal">Precio normal</button>' : ''}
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
    if (!comun && r.precioManual != null) aviso(`${r.producto.descripcion}: ${dinero(nuevo)} en esta venta${normal > 0 ? ` (normal ${dinero(normal)})` : ''}`);
    if (alAplicar) alAplicar();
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
  avisarExistencia(renglon.producto);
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

// El mismo código de 12 dígitos puede leerse con un 0 al inicio (13), según cómo esté puesto el lector
const sinCeroInicial = (codigo) => String(codigo || '').replace(/^0(?=\d{12}$)/, '');

// Buscar mientras se escribe (F3 y el cóctel). Con internet lento la lista llega cuando ya se escribió otra
// cosa: solo vale la del texto que está escrito, y el Enter espera a la suya. Así nunca se agrega el
// producto de una búsqueda anterior.
let lugarRaton = ''; // dónde está el ratón (para saber si de verdad se movió)
document.addEventListener('mousemove', (e) => { lugarRaton = `${e.clientX},${e.clientY}`; });

function buscadorProductos(entrada, cuerpo, { alCambiar, filtro = () => true, conVacio = false }) {
  const b = { resultados: [], seleccion: 0 };
  const escrito = () => entrada.value.trim();
  let texto = ''; // al que corresponden los resultados
  let pedido = null; // { texto, promesa, lista }: la última búsqueda
  let temporizador = null;
  let esperando = false;

  function poner(resultados, deTexto) {
    b.resultados = resultados;
    b.seleccion = 0;
    texto = deTexto;
    alCambiar();
  }

  function buscar() {
    clearTimeout(temporizador);
    const q = escrito();
    if (pedido && pedido.texto === q) {
      if (pedido.lista && texto !== q) poner(pedido.lista, q); // llegó cuando se había escrito otra cosa
      return pedido.promesa;
    }
    const este = { texto: q, lista: null };
    este.promesa = api('/api/productos/buscar?q=' + encodeURIComponent(q)).then((lista) => {
      este.lista = lista.filter(filtro);
      if (escrito() === q) poner(este.lista, q);
    }, (err) => {
      aviso(err.message, 'error');
      if (pedido === este) pedido = null;
      if (escrito() === q) poner([], null); // con el siguiente Enter se vuelve a buscar
    });
    pedido = este;
    return este.promesa;
  }

  // El producto que se elige con Enter. Si la lista de lo que se escribió todavía no se veía, solo se elige
  // solo cuando no hay duda (el código exacto o un único resultado); si no, primero se enseña la lista.
  b.elegir = async () => {
    const q = escrito();
    if (texto === q) return b.resultados[b.seleccion] || null;
    if (esperando) return null;
    esperando = true;
    cuerpo.innerHTML = '<tr><td colspan="4" class="vacio">Buscando…</td></tr>';
    await buscar();
    esperando = false;
    if (!entrada.isConnected || escrito() !== q || texto !== q) return null;
    return b.resultados.find((p) => p.codigo_barras && sinCeroInicial(p.codigo_barras) === sinCeroInicial(q))
      || (b.resultados.length === 1 ? b.resultados[0] : null);
  };
  b.mover = (cuanto) => {
    b.seleccion = Math.max(0, Math.min(b.seleccion + cuanto, b.resultados.length - 1));
    alCambiar();
    mostrarElegido(cuerpo);
  };
  b.vaciar = () => {
    clearTimeout(temporizador);
    entrada.value = '';
    pedido = null;
    poner([], '');
  };

  entrada.addEventListener('input', () => {
    clearTimeout(temporizador);
    if (!escrito() && !conVacio) b.vaciar();
    else temporizador = setTimeout(buscar, 200);
  });
  // El renglón al que se lleva el ratón queda como el elegido (Enter agrega ese), sin volver a pintar la
  // lista. Si el ratón está quieto y la lista apareció debajo de él, no cuenta.
  cuerpo.addEventListener('mousemove', (e) => {
    if (lugarRaton === '' || lugarRaton === `${e.clientX},${e.clientY}`) return;
    const fila = e.target.closest('tr[data-indice]');
    if (!fila || Number(fila.dataset.indice) === b.seleccion) return;
    b.seleccion = Number(fila.dataset.indice);
    cuerpo.querySelectorAll('tr.seleccionado').forEach((tr) => tr.classList.remove('seleccionado'));
    fila.classList.add('seleccionado');
  });
  return b;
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
  const buscador = buscadorProductos(entrada, cuerpoResultados, { alCambiar: pintarResultados, filtro: (p) => !p.es_coctel });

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
    cuerpoResultados.innerHTML = buscador.resultados.map((p, i) => {
      const existencia = existenciaLocal(p);
      return `<tr data-indice="${i}" class="${i === buscador.seleccion ? 'seleccionado' : ''}">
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
    buscador.vaciar();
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
    // Una pieza de cada uno, y nunca abajo de lo que cuestan
    const costo = redondear2(lleva.reduce((s, p) => s + (Number(p.precio_costo) || 0), 0));
    if (precio + 0.005 < costo) {
      const alcanzan = COCTEL_PRECIOS.filter((p) => p + 0.005 >= costo);
      errorEl.textContent = `Lo que lleva cuesta ${dinero(costo)}: no se puede vender en ${dinero(precio)}. `
        + (alcanzan.length ? `Elige ${alcanzan.map(dinero).join(' o ')}` : 'Véndelo por separado, sin cóctel');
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
    const faltan = lleva.filter((p) => faltaExistencia(p));
    if (faltan.length) aviso(`Cóctel agregado. En el sistema no alcanza: ${faltan.map((p) => p.descripcion).join(', ')}. Si lo tienes en la mano sí se puede vender; el jefe recibe un aviso.`, 'error', 6000);
    else aviso(`Cóctel agregado: ${dinero(precio)}`, 'exito');
    entradaCodigo.focus();
  }

  entrada.addEventListener('keydown', (e) => {
    if (!entrada.value.trim()) return; // sin búsqueda, Enter agrega el cóctel al ticket
    if (e.key === 'ArrowDown') { e.preventDefault(); buscador.mover(1); }
    if (e.key === 'ArrowUp') { e.preventDefault(); buscador.mover(-1); }
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      cajaResultados.hidden = false;
      buscador.elegir().then(agregarALista);
    }
  });
  cuerpoResultados.addEventListener('click', (e) => {
    const fila = e.target.closest('tr[data-indice]');
    if (fila) agregarALista(buscador.resultados[Number(fila.dataset.indice)]);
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
const TEXTO_CAPTURA = entradaCodigo.placeholder;
const CANTIDAD_MAXIMA = 10000; // más que eso en un renglón es un código escaneado en la cantidad
const ventaActiva = () => document.getElementById('seccion-venta').classList.contains('activa');
const esCampo = (el) => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
const esCantidad = (el) => el instanceof HTMLInputElement && el.classList.contains('cantidad') && Boolean(el.closest('#cuerpo-venta'));

// "3*7501234567890" agrega 3 piezas de golpe
function leerCaptura(texto) {
  const partes = texto.match(/^\s*(\d+(?:[.,]\d+)?)\s*\*\s*(.+)$/);
  if (!partes) return { cantidad: 1, codigo: texto.trim() };
  return { cantidad: Number(partes[1].replace(',', '.')), codigo: partes[2].trim() };
}

// Con internet lento, buscar un código en la central tarda más de lo que se tarda en escanear el siguiente.
// El campo se vacía en cuanto llega el Enter (así dos códigos nunca se juntan) y lo escaneado se forma
// aquí: se agrega en el mismo orden y en el ticket donde se escaneó, aunque ya se esté viendo otro.
const Capturas = {
  cola: [], // { texto, codigo, cantidad, ticket, busqueda } o { hacer }: lo que se pidió después de escanear
  trabajando: false,
  sinAgregar: [], // lo que no se pudo agregar y el cajero todavía no ve: { codigo, motivo, ticket }
  fallos: 0,
};

function capturar(texto, { alAgregar = null } = {}) {
  const { cantidad, codigo } = leerCaptura(texto);
  if (!(cantidad > 0) || !codigo) {
    aviso('Escribe la cantidad, un asterisco y el código. Ej. 3*7501234567890', 'error');
    return false;
  }
  Capturas.cola.push({
    texto,
    codigo,
    cantidad,
    ticket: Venta,
    alAgregar,
    busqueda: api('/api/productos/codigo/' + encodeURIComponent(codigo)).then((producto) => ({ producto }), (error) => ({ error })),
  });
  setTimeout(pintarBuscando, 250); // si tarda, se ve que lo está buscando (y no se vuelve a escanear)
  atenderCapturas();
  return true;
}

async function atenderCapturas() {
  if (Capturas.trabajando) return;
  Capturas.trabajando = true;
  let bien = true; // ¿se agregó lo último que se escaneó?
  while (Capturas.cola.length) {
    const c = Capturas.cola[0];
    const respuesta = c.hacer ? null : await c.busqueda;
    Capturas.cola.shift();
    try {
      if (c.hacer) c.hacer(bien);
      else bien = aplicarCaptura(c, respuesta);
    } catch (error) {
      console.error(error); // un error con un producto no deja a la caja sin poder escanear los demás
    }
    if (entradaCodigo.placeholder !== TEXTO_CAPTURA) pintarBuscando();
  }
  Capturas.trabajando = false;
}

// Agrega a su ticket lo que contestó la búsqueda de un código. Regresa si se pudo.
function aplicarCaptura(c, { producto, error }) {
  let ticket = c.ticket;
  if (!Tickets.lista.includes(ticket)) {
    if (ticket.cerrado) return true;
    ticket = Venta; // ese ticket ya se cobró (o se recuperaron las ventas de la vez pasada): va al que se ve
  }
  let motivo;
  if (error) motivo = error.status === 404 ? `No se encontró el código "${c.codigo}"` : error.message;
  else motivo = enTicket(ticket, () => sinPerderCantidad(() => {
    const seleccionada = Venta.filaSeleccionada;
    const problema = ponerEnVenta(producto, c.cantidad);
    if (c.otraSeleccion && Venta.filaSeleccionada !== seleccionada) {
      Venta.filaSeleccionada = seleccionada; // mientras tanto el cajero eligió otro renglón: sigue ese
      pintarVenta();
    }
    return problema;
  }));
  if (!motivo) {
    if (c.alAgregar) c.alAgregar(producto);
    return true;
  }
  Capturas.fallos += 1;
  aviso(motivo, 'error');
  const nadaMas = ticket === Venta && ventaActiva() && !hayModalAbierto()
    && entradaCodigo.value === '' && !esCantidad(document.activeElement) && !Capturas.cola.some((x) => x.codigo);
  if (nadaMas) {
    entradaCodigo.value = c.texto; // queda marcado: se corrige a mano, o lo siguiente que se escanee lo reemplaza
    entradaCodigo.select();
  } else {
    Capturas.sinAgregar.push({ codigo: c.codigo, motivo, ticket }); // ya se está en otra cosa: el aviso se queda
    pintarSinAgregar();
    mostrarElegido();
  }
  return false;
}

// Hace algo en otra de las ventas abiertas sin cambiar la pestaña que se está viendo
function enTicket(ticket, hacer) {
  if (ticket === Venta) return hacer();
  const visible = Venta;
  Venta = ticket;
  try {
    return hacer();
  } finally {
    Venta = visible;
    pintarVenta();
  }
}

// Si se está escribiendo la cantidad de un renglón justo cuando entra lo escaneado, lo escrito no se pierde
function sinPerderCantidad(hacer) {
  const campo = document.activeElement;
  const renglon = esCantidad(campo) ? Venta.carrito[Number(campo.dataset.indice)] : null;
  if (!renglon) return hacer();
  const escrito = campo.value;
  campo.value = campo.defaultValue; // todavía no termina de escribirla: al volver a pintar no cuenta como cambio
  const resultado = hacer();
  const nuevo = document.querySelector(`#cuerpo-venta input.cantidad[data-indice="${Venta.carrito.indexOf(renglon)}"]`);
  if (nuevo) {
    nuevo.focus();
    nuevo.value = escrito;
  }
  return resultado;
}

// Lo que se hace con el renglón seleccionado (+, −, F11, Supr) espera a que entre lo que se escaneó antes:
// el cajero lo pide para ese producto. Si no se pudo agregar, no se le hace a otro.
function trasCapturas(hacer) {
  if (Capturas.cola.some((c) => c.hacer || (c.ticket === Venta && !c.otraSeleccion))) {
    Capturas.cola.push({ hacer: (bien) => { if (bien) hacer(); } });
  } else hacer();
}

// Espera a que entre todo lo escaneado (para cobrar o cancelar la venta completa)
function capturasListas() {
  return Capturas.trabajando ? new Promise((listo) => { Capturas.cola.push({ hacer: listo }); }) : Promise.resolve();
}

function pintarBuscando() {
  const faltan = Capturas.cola.filter((c) => c.codigo);
  if (faltan.length === 0) entradaCodigo.placeholder = TEXTO_CAPTURA;
  else entradaCodigo.placeholder = faltan.length === 1 ? `Buscando ${faltan[0].codigo}…` : `Buscando ${faltan.length} códigos…`;
}

// Lo que no se pudo agregar mientras se escaneaba lo demás se queda a la vista hasta que el cajero lo ve
function pintarSinAgregar() {
  Capturas.sinAgregar = Capturas.sinAgregar.filter((c) => Tickets.lista.includes(c.ticket));
  document.getElementById('franja-capturas').hidden = Capturas.sinAgregar.length === 0;
  document.getElementById('texto-capturas').textContent = Capturas.sinAgregar.length
    ? `No se agregó a la venta: ${Capturas.sinAgregar.map((c) => `${c.codigo} — ${c.motivo}`).join(' · ')}` : '';
}
document.getElementById('boton-capturas-visto').addEventListener('click', () => {
  Capturas.sinAgregar = [];
  pintarSinAgregar();
});

entradaCodigo.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const texto = entradaCodigo.value.trim();
  if (texto && capturar(texto)) entradaCodigo.value = '';
});

// ---------- El lector de códigos escribe donde esté el cursor ----------
// Escribe como un teclado, pero mucho más rápido que una persona, y termina con Enter. Si el cursor está en
// un campo de dinero o de piezas (en cualquier pantalla), el código no se debe quedar ahí como si fuera un
// pago, un fondo, un precio o una cantidad.
let rafaga = null; // { texto, desde, ultima, pausa (la más larga), campo, valor (lo que tenía ese campo) }

const esDelLector = (r, ahora) => {
  const letras = r.texto.length;
  if (ahora - r.ultima > 150) return false;
  return (letras >= 4 && r.pausa <= 35) || (letras >= 8 && (r.ultima - r.desde) / (letras - 1) <= 70);
};

window.addEventListener('keydown', (e) => {
  if (!e.key || e.key === 'Shift') return; // las mayúsculas de un código (y lo que el navegador llena solo)
  if (e.key === 'Enter' && rafaga && !e.repeat) {
    const leido = rafaga;
    rafaga = null;
    if (esDelLector(leido, e.timeStamp) && atenderEscaneo(leido, e.target)) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    return;
  }
  if (e.key.length !== 1 || e.repeat || e.ctrlKey || e.altKey || e.metaKey) {
    rafaga = null;
    return;
  }
  if (!rafaga && ['+', '-', ' '].includes(e.key)) return; // son teclas de la venta: ningún código empieza así
  const pausa = rafaga ? e.timeStamp - rafaga.ultima : 0;
  if (!rafaga || pausa > 100) rafaga = { texto: '', desde: e.timeStamp, pausa: 0, campo: e.target, valor: e.target.value };
  else rafaga.pausa = Math.max(rafaga.pausa, pausa);
  rafaga.texto += e.key;
  rafaga.ultima = e.timeStamp;
}, true);

// Regresa true si el código ya se atendió (entonces el Enter del lector no se usa para nada más)
function atenderEscaneo(leido, destino) {
  const ventana = !dialogoAbierto() && hayModalAbierto() ? document.getElementById('contenido-modal') : null;
  if (ventana && ventana.alEscanear) return ventana.alEscanear(leido);
  if (!hayModalAbierto() && escaneoEnTraspaso(leido, destino)) return true;
  if (destino instanceof HTMLInputElement && destino.type === 'number' && !esCantidad(destino)) {
    destino.value = destino === leido.campo ? leido.valor : destino.defaultValue;
    destino.dispatchEvent(new Event('input', { bubbles: true })); // lo que se calcula con ese campo
    destino.select();
    aviso(`Se escaneó un código (${leido.texto}) en este campo: se quedó como estaba`, 'error', 5000);
    return true;
  }
  if (dialogoAbierto() && !esCampo(destino)) { // una pregunta no se contesta con el Enter del lector
    aviso('Primero contesta la pregunta; después vuelve a escanear', 'error', 5000);
    return true;
  }
  if (!ventaActiva() || hayModalAbierto()) return false;
  if (esCantidad(destino)) {
    destino.value = leido.valor; // la cantidad que había, o la que se alcanzó a escribir (se guarda al salir)
    entradaCodigo.focus();
    capturar(leido.texto);
    return true;
  }
  // Una ventana se cerró a la mitad del código: en el campo solo cayó el final
  if (destino === entradaCodigo && leido.campo !== entradaCodigo && !entradaCodigo.value.endsWith(leido.texto)) {
    entradaCodigo.value = leido.texto;
  }
  return false;
}

// Con el cursor fuera de los campos (se tocó un renglón, el total, un botón o un espacio vacío), lo que se
// escribe o se escanea cae en la caja del código: el cursor se pasa ahí antes de que se escriba la letra.
document.addEventListener('keydown', (e) => {
  if (e.key?.length !== 1 || [' ', '+', '-'].includes(e.key) || e.ctrlKey || e.altKey || e.metaKey) return;
  if (!ventaActiva() || dialogoAbierto()) return;
  if (hayModalAbierto()) {
    // "Venta realizada" se quita sola al empezar con lo del siguiente cliente
    const ventana = document.getElementById('contenido-modal');
    if (!ventana.alEscribir) return;
    ventana.alEscribir();
  } else if (esCampo(e.target)) return;
  entradaCodigo.focus();
});

document.getElementById('seccion-venta').addEventListener('click', (e) => {
  if (hayModalAbierto() || esCampo(e.target)) return;
  if (!window.getSelection().isCollapsed) return; // se está seleccionando un texto para copiarlo
  entradaCodigo.focus();
});

// Cambios de cantidad y quitar renglones
function quitarRenglon(i) {
  Venta.carrito.splice(i, 1);
  // El elegido sigue siendo el mismo producto; si es el que se quitó, el que quedó en su lugar
  if (i < Venta.filaSeleccionada || Venta.filaSeleccionada >= Venta.carrito.length) Venta.filaSeleccionada -= 1;
}
document.getElementById('cuerpo-venta').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !esCantidad(e.target)) return;
  e.preventDefault();
  entradaCodigo.focus(); // al salir del campo se guarda la cantidad
});
document.getElementById('cuerpo-venta').addEventListener('focusout', (e) => {
  // Lo que se puso en el campo desde el programa (no con el teclado) no avisa solo que cambió
  if (esCantidad(e.target) && e.target.value !== e.target.defaultValue) e.target.dispatchEvent(new Event('change', { bubbles: true }));
});
document.getElementById('cuerpo-venta').addEventListener('change', (e) => {
  if (!e.target.classList.contains('cantidad')) return;
  const i = Number(e.target.dataset.indice);
  const renglon = Venta.carrito[i];
  if (!renglon) return;
  const nueva = Math.round(Number(e.target.value) * 1000) / 1000;
  if (nueva > CANTIDAD_MAXIMA) {
    aviso(`${e.target.value} parece un código de barras, no una cantidad: se quedó en ${renglon.cantidad}`, 'error');
  } else if (nueva > 0) {
    if (renglon.caja && !Number.isInteger(nueva)) aviso('Las cajas se venden completas: escribe 1, 2, 3…', 'error');
    else if (alcanza(renglon, nueva)) renglon.cantidad = nueva;
  } else {
    quitarRenglon(i);
  }
  pintarVenta({ mostrar: false });
  if (nueva > 0 && nueva <= CANTIDAD_MAXIMA && renglon.cantidad === nueva && !renglon.prestamo) avisarExistencia(renglon.producto);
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
    quitarRenglon(Number(boton.dataset.indice));
    pintarVenta({ mostrar: false });
    entradaCodigo.focus();
    return;
  }
  // Seleccionar un renglón solo cambia el resaltado: si se volviera a pintar la tabla, la celda del
  // primer clic desaparece y el navegador ya no reconoce el doble clic en el precio.
  const fila = e.target.closest('tr[data-indice]');
  if (fila) {
    Venta.filaSeleccionada = Number(fila.dataset.indice);
    for (const c of Capturas.cola) if (c.ticket === Venta) c.otraSeleccion = true;
    e.currentTarget.querySelectorAll('tr.seleccionado').forEach((tr) => tr.classList.remove('seleccionado'));
    fila.classList.add('seleccionado');
  }
});

document.addEventListener('keydown', (e) => {
  if (!['+', '-'].includes(e.key) || hayModalAbierto() || !ventaActiva()) return;
  // Mientras se escribe (un código con guion, la cantidad de un renglón) el + y el - se escriben normal:
  // solo cambian la cantidad con la caja del código vacía o fuera de los campos
  if (esCampo(e.target) && (e.target !== entradaCodigo || e.target.value !== '')) return;
  if (!Venta.carrito[Venta.filaSeleccionada] && !Capturas.trabajando) return;
  e.preventDefault();
  trasCapturas(() => cambiarPorUno(e.key));
});

function cambiarPorUno(tecla) {
  const renglon = Venta.carrito[Venta.filaSeleccionada];
  if (!renglon) return;
  if (tecla === '+') {
    const mas = Math.round((renglon.cantidad + 1) * 1000) / 1000;
    const sePuede = alcanza(renglon, mas);
    if (sePuede) renglon.cantidad = mas;
    pintarVenta();
    if (sePuede && !renglon.prestamo) avisarExistencia(renglon.producto);
    return;
  }
  renglon.cantidad = Math.round((renglon.cantidad - 1) * 1000) / 1000;
  if (renglon.cantidad <= 0) quitarRenglon(Venta.filaSeleccionada);
  pintarVenta();
}

// F4: borra la venta de la pestaña (si hay más tickets, la pestaña se cierra). Si tiene artículos
// pregunta antes: F4 está junto a F3 y F5, y un toque sin querer borraba toda la venta.
async function cancelarVenta() {
  await capturasListas();
  if (hayModalAbierto()) return;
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
    if (r.cantidad > existenciaLocal(producto) + 1e-9) avisos.push(`De "${r.descripcion}" en el sistema hay ${textoHay(producto)} (se cotizaron ${r.cantidad}): revisa que los tengas`);
    carrito.push({ producto, cantidad: r.cantidad });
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

  const entrada = modal.querySelector('#entrada-busqueda');
  const cuerpo = modal.querySelector('#resultados-productos');
  const buscador = buscadorProductos(entrada, cuerpo, { alCambiar: pintarResultados, conVacio: true });

  function pintarResultados() {
    cuerpo.innerHTML = buscador.resultados
      .map((p, i) => {
        const existencia = existenciaLocal(p);
        return `<tr data-indice="${i}" class="${i === buscador.seleccion ? 'seleccionado' : ''}">
          <td>${escaparHtml(p.descripcion)}${p.es_coctel ? ' <span class="chip ok">Cóctel</span>' : ''}${p.codigo_barras ? `<br><small>${escaparHtml(p.codigo_barras)}</small>` : ''}</td>
          <td class="num">${dinero(p.precio_venta)}${vendeCaja(p) ? `<br><small>caja c/${p.piezas_caja}: ${dinero(p.precio_caja)}</small>` : ''}</td>
          <td class="num">${p.precio_mayoreo != null ? dinero(p.precio_mayoreo) + (p.cantidad_mayoreo ? `<br><small>desde ${p.cantidad_mayoreo}</small>` : '') : '—'}</td>
          <td class="num ${p.usa_inventario && existencia <= 0 ? 'texto-rojo' : ''}">${p.usa_inventario ? existencia : '—'}</td>
        </tr>`;
      })
      .join('') || '<tr><td colspan="4" class="vacio">Sin resultados</td></tr>';
  }

  function agregar(producto) {
    if (producto && agregarProducto(producto, 1)) cerrarModal();
  }

  entrada.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); buscador.mover(1); }
    if (e.key === 'ArrowUp') { e.preventDefault(); buscador.mover(-1); }
    if (e.key === 'Enter') { e.preventDefault(); buscador.elegir().then(agregar); }
  });
  cuerpo.addEventListener('click', (e) => {
    const fila = e.target.closest('tr[data-indice]');
    if (fila) agregar(buscador.resultados[Number(fila.dataset.indice)]);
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

let abriendoCobro = false;
// elegido: si hay que volver a cobrar, la forma de pago, el cliente y la nota que ya se habían puesto, y el
// total que dijo el servidor (es el que vale)
async function abrirCobro(elegido = {}) {
  if (abriendoCobro) return; // F12 dos veces seguidas
  abriendoCobro = true;
  try {
    await prepararCobro(elegido);
  } finally {
    abriendoCobro = false;
  }
}

// Al cobrar, el servidor contestó que la venta ya no suma lo que se ve (cambió un precio o venció la
// cotización): se ponen los precios de hoy. Regresa qué cambió, para decírselo al cajero antes de cobrar.
async function ponerPreciosDeHoy({ total, cotizacion }, totalAntes) {
  const antes = new Map(Venta.carrito.map((r) => [r, precioRenglon(r)]));
  const cambios = [];
  if (cotizacion && !cotizacion.vigente && Venta.cotizacion && Venta.cotizacion.vigente) {
    Venta.cotizacion.vigente = false;
    cambios.push(`La cotización folio ${Venta.cotizacion.folio} ya venció: se cobra con los precios de hoy`);
  }
  try {
    const quitados = await ponerAlDia([Venta]);
    if (quitados.length) cambios.push(`Ya no está en el catálogo y se quitó: ${quitados.join(', ')}`);
  } catch { /* se cobra lo que dice el servidor */ }
  Venta.filaSeleccionada = Math.min(Venta.filaSeleccionada, Venta.carrito.length - 1);
  pintarVenta();
  for (const r of Venta.carrito) {
    const ahora = precioRenglon(r);
    if (!r.coctel && Math.abs(ahora - antes.get(r)) >= 0.005) {
      cambios.push(`${r.producto.descripcion}${r.caja ? ' (caja)' : ''}: ${dinero(antes.get(r))} → ${dinero(ahora)}`);
    }
  }
  return `${[...cambios, ''].join('. ')}El total era ${dinero(totalAntes)} y ahora es ${dinero(total)}.`;
}

async function preguntarPrecioNuevo(mensaje, totalAntes, elegido) {
  const { total } = elegido;
  const seguir = await confirmar({
    titulo: 'Cambió un precio',
    mensaje: `${mensaje}${total > totalAntes ? ' Si le vas a respetar el precio al cliente, regresa a la venta y cámbialo con doble clic en el precio.' : ''}`,
    boton: `Cobrar ${dinero(total)}`,
    botonNo: 'Regresar a la venta',
  });
  if (seguir) abrirCobro(elegido);
  else entradaCodigo.focus();
}

// El servidor dice que ya no alcanza (por ejemplo, otra caja acaba de vender el último): se le pregunta al
// cajero si lo tiene en la mano
async function preguntarSinExistencia({ producto_id: id, disponible }, elegido) {
  const suyos = Venta.carrito.filter((r) => Number(r.producto.id) === Number(id));
  for (const r of suyos) r.producto.existencia_local = disponible;
  pintarVenta();
  if (!suyos.length) return;
  const seguir = await confirmar({
    titulo: 'En el sistema ya no hay',
    mensaje: `De "${suyos[0].producto.descripcion}" en el sistema hay ${textoHay(suyos[0].producto)}. ¿Lo tienes en la mano? Si lo vendes, el jefe recibe un aviso para que se cuente.`,
    boton: 'Sí lo tengo: cobrar',
    botonNo: 'Regresar a la venta',
  });
  if (seguir) abrirCobro(elegido);
  else entradaCodigo.focus();
}

// Un producto sin precio en el catálogo no se cobra en $0 por descuido
async function preguntarSinPrecio(i, elegido) {
  const r = Venta.carrito[i];
  const respuesta = await confirmar({
    titulo: 'Falta un precio',
    mensaje: `${r.producto.descripcion} no tiene precio: está en $0.00.`,
    boton: 'Ponerle precio',
    otro: 'No cobrarlo ($0.00)',
    botonNo: 'Regresar a la venta',
  });
  if (respuesta === 'otro') {
    r.enCero = true;
    pintarVenta();
    abrirCobro(elegido);
  } else if (respuesta) abrirPrecioRenglon(i, () => abrirCobro({ ...elegido, total: null }));
  else entradaCodigo.focus();
}

async function prepararCobro(elegido) {
  // Primero entra lo que se acaba de escanear. Si algo no se pudo agregar no se cobra todavía: el cajero ve
  // qué fue y, si así está bien, vuelve a presionar F12.
  if (esCantidad(document.activeElement)) entradaCodigo.focus(); // guarda la cantidad que se estaba escribiendo
  const fallos = Capturas.fallos;
  if (Capturas.trabajando) aviso('En cuanto entre lo que escaneaste se abre Cobrar…');
  await capturasListas();
  if (Capturas.fallos !== fallos) return;
  if (Venta.carrito.length === 0) {
    aviso('No hay artículos en la venta', 'error');
    return;
  }
  if (!App.apertura || turnoDeOtroDia()) {
    if (!(await pedirApertura({ cancelable: true }))) return;
  }
  // Solo se puede fiar a clientes con crédito autorizado
  let clientes = [];
  try {
    clientes = (await api('/api/clientes')).filter((c) => c.credito_autorizado);
  } catch { /* sin clientes, el crédito no estará disponible */ }
  await capturasListas();
  if (Capturas.fallos !== fallos || hayModalAbierto() || !ventaActiva() || Venta.carrito.length === 0) return;
  const falta = Venta.carrito.findIndex((r) => sinPrecio(r) && !r.enCero);
  if (falta >= 0) {
    preguntarSinPrecio(falta, elegido);
    return;
  }
  // De aquí en adelante la venta ya no cambia mientras la ventana esté abierta
  const total = elegido.total ?? totalVenta();
  const tipoCambio = App.apertura?.tipo_cambio || 0;
  const sugerido = clientes.find((c) => c.id === (elegido.cliente || Venta.clienteSugerido)); // el del préstamo que se está cobrando
  const sinAgregar = Capturas.sinAgregar.filter((c) => c.ticket === Venta);
  const modal = abrirModal(`
    <h3>Cobrar</h3>
    ${sinAgregar.length ? `<div class="mensaje-error">No se agregó a esta venta: ${escaparHtml(sinAgregar.map((c) => c.motivo).join(' · '))}</div>` : ''}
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
          <option value="" disabled ${sugerido ? '' : 'selected'}>${clientes.length ? 'Elige al cliente…' : 'No hay clientes con crédito autorizado'}</option>
          ${clientes.map((c) => `<option value="${c.id}" ${c === sugerido ? 'selected' : ''}>${escaparHtml(c.nombre)} (debe ${dinero(c.saldo)}${c.credito_disponible != null ? `, disponible ${dinero(c.credito_disponible)}` : ''})</option>`).join('')}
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
  modal.querySelector('#cobro-nota').value = elegido.nota || '';
  pago.focus();
  pago.select();
  actualizar();
  if (elegido.forma && elegido.forma !== 'efectivo') elegirForma(elegido.forma);

  let cobrando = false;
  let cobrada = false;
  const escaneado = []; // lo que se escaneó mientras se cobraba
  async function confirmar(imprimir) {
    if (cobrando) return; // evita cobrar dos veces con doble Enter
    const errorEl = modal.querySelector('#cobro-error');
    errorEl.hidden = true;
    const cliente = modal.querySelector('#cobro-cliente');
    if (forma.value === 'credito' && !cliente.value) {
      errorEl.textContent = clientes.length ? 'Elige a qué cliente se le fía' : 'No hay clientes con crédito autorizado: elige otra forma de pago';
      errorEl.hidden = false;
      cliente.focus();
      return;
    }
    cobrando = true;
    App.modalBloqueado = true; // Esc ya no la quita: la venta se está guardando
    // Se ve que se está cobrando y no se puede volver a picar mientras tanto
    const botones = [...modal.querySelectorAll('#cobro-sin-imprimir, #cobro-imprimir, #cobro-cancelar')];
    botones.forEach((b) => { b.disabled = true; });
    let estado = modal.querySelector('.cobro-estado');
    if (!estado) {
      estado = document.createElement('p');
      estado.className = 'texto-suave cobro-estado';
      estado.setAttribute('role', 'status');
      errorEl.before(estado);
    }
    estado.textContent = 'Cobrando… espera a que termine.';
    estado.hidden = false;
    const ticketCobrado = Venta;
    if (!esClaveCobro(ticketCobrado.operacion)) {
      ticketCobrado.operacion = claveDeCobro();
      guardarTickets(); // la clave queda guardada antes de cobrar, por si se va la luz mientras tanto
    }
    let precioNuevo = null; // { mensaje, total }
    let sinExistencia = null;
    try {
      const respuesta = await api('/api/ventas', {
        method: 'POST',
        body: {
          partidas: Venta.carrito.map((r) => {
            if (r.producto.comun) return { comun: true, descripcion: r.producto.descripcion, cantidad: r.cantidad, precio: r.producto.precio_venta };
            const especial = r.precioManual != null ? { precio_manual: Number(r.precioManual) } : sinPrecio(r) && r.enCero ? { en_cero: true } : {};
            // Ya se le avisó al cajero (en el renglón) y de todos modos lo vende: lo tiene en la mano
            if (!r.prestamo && faltaExistencia(r.producto)) especial.sin_existencia = true;
            if (r.prestamo) return { producto_id: r.producto.id, cantidad: r.cantidad, prestamo_detalle_id: r.prestamo.detalle_id, ...especial };
            if (r.caja) return { producto_id: r.producto.id, cantidad: r.cantidad, caja: true, ...especial };
            if (r.coctel) return { producto_id: r.producto.id, cantidad: r.cantidad, coctel: { id: r.coctel.id, grupo: r.coctel.grupo, precio: r.coctel.precio }, ...(especial.sin_existencia ? { sin_existencia: true } : {}) };
            return { producto_id: r.producto.id, cantidad: r.cantidad, ...(r.mayoreo ? { mayoreo: true } : {}), ...especial };
          }),
          forma_pago: forma.value,
          total_esperado: total,
          pago: forma.value === 'efectivo' ? Number(pago.value) : total,
          pago_usd: forma.value === 'dolar' ? Number(pagoUsd.value) : null,
          pago_efectivo: forma.value === 'mixto' ? Number(mixtoEfectivo.value) : null,
          cliente_id: forma.value === 'credito' ? Number(cliente.value) : null,
          nota: modal.querySelector('#cobro-nota').value,
          cotizacion_id: Venta.cotizacion ? Venta.cotizacion.id : null,
          operacion: ticketCobrado.operacion,
        },
      });
      cobrada = true;
      terminarTicket(ticketCobrado);
      if (respuesta.cotizacion) revisarCotizaciones();
      if (imprimir) await imprimirTicket(respuesta.ventaId, false);
      mostrarVentaTerminada(respuesta); // repetida: ya se había guardado, y la ventana lo dice
      if (respuesta.inventarioPendiente) revisarSincronizacion(); // el aviso de la barra cambia al momento
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
      if (err.codigo === 'PAGO_EXCESIVO') {
        const campo = forma.value === 'dolar' ? pagoUsd : pago;
        campo.focus();
        campo.select();
      }
      if (err.codigo === 'SIN_EXISTENCIA' && err.datos.producto_id) sinExistencia = err.datos;
      if (err.codigo === 'ANULADA') {
        // Ese cobro se deshizo al volver a abrir el programa (se cerró mientras se cobraba): va con otra clave
        ticketCobrado.operacion = claveDeCobro();
        guardarTickets();
        errorEl.textContent = 'Este cobro no se terminó de guardar cuando se cerró el programa y se deshizo. Vuelve a cobrar.';
      }
      if (err.codigo === 'PRECIO_CAMBIO') {
        precioNuevo = { mensaje: await ponerPreciosDeHoy(err.datos, total), total: err.datos.total };
        errorEl.textContent = precioNuevo.mensaje;
      }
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
      App.modalBloqueado = false;
      botones.forEach((b) => { b.disabled = false; });
      estado.hidden = true;
      if (escaneado.length && !cobrada && modal.isConnected) {
        cerrarModal(); // la venta sigue sin cobrar y su total va a cambiar
        aviso(errorEl.textContent, 'error', 6000);
      }
      for (const codigo of escaneado.splice(0)) {
        capturar(codigo, { alAgregar: (p) => { if (cobrada) aviso(`${p.descripcion} quedó en la siguiente venta`); } });
      }
    }
    if (precioNuevo && modal.isConnected) {
      const nota = modal.querySelector('#cobro-nota').value;
      cerrarModal();
      preguntarPrecioNuevo(precioNuevo.mensaje, total, { forma: forma.value, cliente: Number(cliente.value), nota, total: precioNuevo.total });
    }
    if (sinExistencia && modal.isConnected) {
      const nota = modal.querySelector('#cobro-nota').value;
      cerrarModal();
      preguntarSinExistencia(sinExistencia, { ...elegido, forma: forma.value, cliente: Number(cliente.value), nota });
    }
  }

  // Un producto escaneado con esta ventana abierta ("ah, y también esto") se agrega a la venta; su código
  // nunca se toma como el dinero que entregó el cliente
  modal.alEscanear = ({ texto, campo, valor }) => {
    if (cobrando) {
      if (esCampo(campo) && campo.isConnected) campo.value = valor;
      escaneado.push(texto);
      aviso('Se está cobrando: lo que escaneaste se agrega en cuanto termine');
      return true;
    }
    cerrarModal();
    capturar(texto, {
      alAgregar: (p) => aviso(`Se agregó ${p.descripcion}: el total ahora es ${dinero(totalVenta())}. Vuelve a cobrar (F12).`, '', 7000),
    });
    return true;
  };

  modal.querySelector('#cobro-sin-imprimir').addEventListener('click', () => confirmar(false));
  modal.querySelector('#cobro-imprimir').addEventListener('click', () => confirmar(true));
  modal.querySelector('#cobro-cancelar').addEventListener('click', () => { if (!cobrando) cerrarModal(); });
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

function mostrarVentaTerminada({ folio, cambio, inventarioPendiente, avisoSincronizacion, cotizacion, repetida }) {
  const modal = abrirModal(`
    <h3>Venta realizada — Folio ${folio}</h3>
    ${repetida ? '<div class="franja-aviso info">Esta venta ya se había cobrado antes (no llegó la respuesta o se cerró el programa a la mitad): quedó registrada una sola vez.</div>' : ''}
    ${cotizacion ? `<div class="franja-aviso info">Se cobró la cotización folio ${cotizacion.folio}${cotizacion.vigente ? ' con sus precios' : ' (vencida: con los precios de hoy)'}.</div>` : ''}
    <div>CAMBIO:</div>
    <div class="cambio-grande">${dinero(cambio)}</div>
    ${inventarioPendiente ? `<div class="franja-aviso info">${escaparHtml(avisoSincronizacion || 'El inventario se actualizará en la central en cuanto vuelva la conexión.')}</div>` : ''}
    <div class="pie">
      <button class="boton primario grande" id="terminada-cerrar">Cerrar (Enter/Esc)</button>
    </div>
  `);
  modal.querySelector('#terminada-cerrar').addEventListener('click', cerrarModal);
  modal.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); cerrarModal(); }
  });
  // Al escanear (o escribir) lo del siguiente cliente esta ventana se quita y el código entra a la venta;
  // el cambio del anterior se sigue viendo un momento
  modal.alEscribir = () => {
    cerrarModal();
    aviso(`Venta anterior: folio ${folio}, cambio ${dinero(cambio)}`, 'exito', 8000);
  };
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
    const impresion = (body) => api(`/api/ventas/${ventaId}/impresion`, { method: 'POST', body });
    if (!(await Impresion.imprimirVenta(await impresion()))) await impresion({ fallo: true });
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

// ---------- Devolver productos de una venta ----------
// Qué se devuelve, cuánto y por qué. Resuelve lo que hay que mandar al servidor, o null si se arrepintió.
function pedirDevolucion(venta) {
  const renglones = venta.partidas
    .filter((p) => !p.coctel && p.importe > 0)
    .map((p) => {
      const vendidas = Number(p.cajas || p.cantidad);
      return { ...p, vendidas, quedan: Math.round((vendidas - p.devuelto) * 1000) / 1000 };
    })
    .filter((p) => p.quedan > 0);
  if (!renglones.length) {
    aviso(venta.partidas.some((p) => p.coctel) ? 'Lo que va en un cóctel no se devuelve por separado' : 'Ya se devolvió todo lo de esta venta', 'error');
    return Promise.resolve(null);
  }
  const aCredito = venta.forma_pago === 'credito';
  return new Promise((resolver) => {
    const dialogo = abrirDialogo(`
      <h3>Devolver productos · venta folio ${venta.folio}</h3>
      <p>Escribe cuántos devuelve de cada uno. ${aCredito ? 'Se descuenta de lo que debe el cliente.' : 'El dinero se entrega en efectivo y sale de la caja de hoy.'}</p>
      <div class="resultados-busqueda"><table class="tabla">
        <thead><tr><th>Descripción</th><th class="num">Se llevó</th><th class="num">Devuelve</th><th class="num">Importe</th></tr></thead>
        <tbody>${renglones.map((p, i) => `<tr>
          <td>${escaparHtml(p.descripcion)}${p.devuelto ? `<br><small class="texto-suave">ya devolvió ${p.devuelto}</small>` : ''}</td>
          <td class="num">${p.vendidas}${p.cajas ? ` caja${p.vendidas === 1 ? '' : 's'}` : ''}</td>
          <td class="num"><input type="number" class="cantidad" data-dev="${i}" min="0" max="${p.quedan}" step="${p.cajas ? 1 : 'any'}" value="${renglones.length === 1 && p.quedan === 1 ? 1 : 0}" aria-label="Cuántos devuelve de ${escaparHtml(p.descripcion)}"></td>
          <td class="num" data-importe="${i}"></td></tr>`).join('')}</tbody>
      </table></div>
      <label>Motivo <input type="text" id="dev-motivo" maxlength="200" autocomplete="off" placeholder="Ej. Se equivocó de medicamento"></label>
      <label style="flex-direction:row; align-items:center; gap:8px">
        <input type="checkbox" id="dev-anaquel" checked style="width:auto"> Se puede volver a vender (quita la palomita si viene abierto o dañado)
      </label>
      <div class="total-cobro" id="dev-total"></div>
      <div id="dev-error" class="mensaje-error" hidden></div>
      <div class="pie">
        <button class="boton" data-respuesta="no">Regresar</button>
        <button class="boton peligro" data-respuesta="si">Devolver</button>
      </div>`);
    dialogo.classList.add('ancho');
    let respuesta = null;
    alCerrarDialogo = () => {
      document.getElementById('contenido-dialogo').classList.remove('ancho');
      resolver(respuesta);
    };
    const leer = (i) => Math.round((Number(dialogo.querySelector(`[data-dev="${i}"]`).value) || 0) * 1000) / 1000;
    const importe = (p, n) => redondear2((Number(p.importe) / p.vendidas) * n);
    const pintar = () => {
      renglones.forEach((p, i) => { dialogo.querySelector(`[data-importe="${i}"]`).textContent = dinero(importe(p, leer(i))); });
      dialogo.querySelector('#dev-total').textContent = dinero(renglones.reduce((t, p, i) => t + importe(p, leer(i)), 0));
    };
    const aceptar = () => {
      const motivo = dialogo.querySelector('#dev-motivo').value.trim();
      const partidas = renglones.map((p, i) => ({ detalle_id: p.id, cantidad: leer(i) })).filter((p) => p.cantidad !== 0);
      const mal = renglones.find((p, i) => leer(i) < 0 || leer(i) > p.quedan || (p.cajas && !Number.isInteger(leer(i))));
      const error = !partidas.length ? 'Escribe cuántos devuelve'
        : mal ? `De "${mal.descripcion}" puede devolver hasta ${mal.quedan}${mal.cajas ? ' caja(s) completa(s)' : ''}`
          : !motivo ? 'Escribe el motivo de la devolución' : '';
      if (error) {
        const el = dialogo.querySelector('#dev-error');
        el.textContent = error;
        el.hidden = false;
        if (partidas.length && !mal) dialogo.querySelector('#dev-motivo').focus();
        return;
      }
      respuesta = { partidas, motivo, al_anaquel: dialogo.querySelector('#dev-anaquel').checked };
      cerrarDialogo();
    };
    dialogo.addEventListener('input', pintar);
    dialogo.querySelector('[data-respuesta="si"]').addEventListener('click', aceptar);
    dialogo.querySelector('[data-respuesta="no"]').addEventListener('click', cerrarDialogo);
    dialogo.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); aceptar(); }
    });
    pintar();
    dialogo.querySelector('[data-dev]').select();
  });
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
          <div id="hv-d-devolucion" class="franja-aviso info" hidden></div>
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
            <button class="boton" id="hv-devolver" hidden>Devolver productos</button>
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
          <td>${v.devolucion_de ? '<span class="chip pendiente">Devolución</span>' : escaparHtml(NOMBRES_FORMA_PAGO[v.forma_pago] || v.forma_pago)}</td>
          <td class="num">${dinero(v.total)}${v.devuelto ? `<br><small class="texto-suave">devolvió ${dinero(v.devuelto)}</small>` : ''}</td>
        </tr>`
      )
      .join('') || '<tr><td colspan="5">Sin ventas ese día</td></tr>';
    const activas = visibles.filter((v) => !v.cancelada);
    modal.querySelector('#hv-resumen').innerHTML = `<span>${activas.filter((v) => !v.devolucion_de).length} venta(s)</span><b>${dinero(activas.reduce((t, v) => t + v.total, 0))}</b>`;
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
    modal.querySelector('#hv-d-estado').innerHTML = venta.cancelada ? '<span class="chip cancelada">Cancelada</span>' : venta.devolucion_de ? '<span class="chip pendiente">Devolución</span>' : '';
    modal.querySelector('#hv-d-cajero').textContent = venta.cajero;
    modal.querySelector('#hv-d-cliente').textContent = venta.cliente || '—';
    modal.querySelector('#hv-d-fecha').textContent = venta.fecha;
    const cancelacion = modal.querySelector('#hv-d-cancelacion');
    cancelacion.hidden = !venta.cancelada;
    cancelacion.textContent = venta.cancelada
      ? `Cancelada el ${venta.cancelada_fecha} por ${venta.cancelada_por_nombre || ''}: ${venta.motivo_cancelacion || ''}`
      : '';
    const devolucion = modal.querySelector('#hv-d-devolucion');
    devolucion.hidden = !venta.devolucion_de && !venta.devoluciones.length;
    devolucion.textContent = venta.devolucion_de ? venta.nota
      : venta.devoluciones.map((d) => `El ${fechaDiaCorta(d.fecha)} devolvió ${dinero(d.total)} (folio ${d.folio})`).join(' · ');
    modal.querySelector('#hv-d-partidas').innerHTML = venta.partidas
      .map((p) => `<tr><td class="num">${p.cajas ? `${p.cajas} caja${p.cajas === 1 ? '' : 's'}` : p.cantidad}</td>
        <td>${escaparHtml(p.descripcion)}${p.coctel ? ` <span class="chip ok">${escaparHtml(p.coctel)}</span>` : ''}${Number(p.precio_manual) === 1 ? ' <span class="chip pendiente">Precio especial</span>' : ''}${p.devuelto ? ` <span class="chip pendiente">Devolvió ${p.devuelto}</span>` : ''}</td>
        <td class="num">${dinero(p.importe)}</td></tr>`)
      .join('');
    modal.querySelector('#hv-d-forma').textContent = NOMBRES_FORMA_PAGO[venta.forma_pago] || venta.forma_pago;
    modal.querySelector('#hv-d-pago').textContent = descripcionPago(venta);
    modal.querySelector('#hv-d-cambio').textContent = dinero(venta.cambio);
    modal.querySelector('#hv-d-total').textContent = dinero(venta.total);
    // Solo se cancelan ventas del turno actual (todavía sin corte de caja)
    const esDevolucion = Boolean(venta.devolucion_de);
    modal.querySelector('#hv-cancelar').hidden = Boolean(venta.cancelada || venta.corte_id || esDevolucion || venta.devoluciones.length);
    // Devolver uno o varios productos, también de otro día
    modal.querySelector('#hv-devolver').hidden = Boolean(venta.cancelada || esDevolucion
      || venta.sucursal_id !== App.usuario.sucursal_id || !venta.partidas.some((p) => !p.coctel && p.importe > 0 && (p.cajas || p.cantidad) > p.devuelto + 0.0005));
    pintarLista();
  }

  // Qué se le regresa al cliente según cómo pagó (con tarjeta el dinero no está en la caja)
  function queSeDevuelve(venta) {
    if (venta.forma_pago === 'efectivo') return `Devuelve ${dinero(venta.total)} en efectivo al cliente.`;
    if (venta.forma_pago === 'tarjeta') return 'El dinero no sale de la caja: el reembolso se hace en la terminal de la tarjeta.';
    if (venta.forma_pago === 'mixto') {
      return `Devuelve ${dinero(venta.pago_efectivo)} en efectivo; lo de la tarjeta (${dinero(venta.pago_tarjeta)}) se reembolsa en la terminal.`;
    }
    if (venta.forma_pago === 'credito') return 'No hay dinero que devolver.';
    return 'Devuelve el dinero al cliente.';
  }

  async function cancelarSeleccionada() {
    const venta = ventas.find((v) => v.id === ventaSeleccionada);
    if (!venta) return;
    const motivo = await pedirTexto({
      titulo: `Cancelar la venta folio ${venta.folio}`,
      mensaje: `Se cancelará la venta por ${dinero(venta.total)}. La mercancía regresa al inventario${venta.forma_pago === 'credito' ? ' y se quita el cargo de la cuenta del cliente' : ''}. ${queSeDevuelve(venta)}`,
      etiqueta: 'Motivo de la cancelación',
      boton: 'Sí, cancelar la venta',
    });
    if (motivo === null) return;
    try {
      const { cotizacion, venta: cancelada } = await api(`/api/ventas/${venta.id}/cancelar`, { method: 'POST', body: { motivo } });
      // A crédito, si ya había abonado, le queda dinero a su favor
      const aFavor = cancelada && cancelada.saldo_cliente < -0.005
        ? `. ${cancelada.cliente || 'El cliente'} queda con ${dinero(-cancelada.saldo_cliente)} a su favor (ya había abonado): si se los devuelves, que un administrador cancele ese abono en Clientes → Estado de cuenta, así salen de la caja en el corte`
        : '';
      aviso(`Venta folio ${venta.folio} cancelada${cotizacion
        ? `. La cotización folio ${cotizacion.folio} ${cotizacion.disponible ? 'ya se puede' : 'se podrá'} volver a cobrar${cotizacion.disponible ? '' : ' cuando vuelva la conexión'}`
        : ''}${aFavor}`, 'exito', aFavor ? 12000 : undefined);
      if (cotizacion) revisarCotizaciones();
      await cargarVentas();
      await mostrarDetalle(venta.id);
    } catch (err) {
      aviso(err.message, 'error');
    }
  }

  async function devolverSeleccionada() {
    try {
      const venta = await api('/api/ventas/' + ventaSeleccionada);
      const pedido = await pedirDevolucion(venta);
      if (!pedido) return;
      const r = await api(`/api/ventas/${venta.id}/devolver`, { method: 'POST', body: pedido });
      const favor = r.saldo_cliente < 0 ? ` Le quedan ${dinero(-r.saldo_cliente)} a favor en su cuenta.` : '';
      aviso(r.a_credito ? `Se descontaron ${dinero(r.total)} de lo que debe el cliente.${favor}` : `Entrega ${dinero(r.total)} en efectivo al cliente`, 'exito', 8000);
      await cargarVentas();
      if (ventas.some((v) => v.id === venta.id)) await mostrarDetalle(venta.id);
      await imprimirTicket(r.id, false);
    } catch (err) {
      aviso(err.message, 'error', 6000);
      if (err.codigo === 'SIN_APERTURA') {
        cerrarModal();
        await pedirApertura({ cancelable: true });
      }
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
  modal.querySelector('#hv-devolver').addEventListener('click', devolverSeleccionada);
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
document.getElementById('boton-cobrar').addEventListener('click', () => abrirCobro());
document.getElementById('boton-buscar').addEventListener('click', abrirBusquedaProducto);
document.getElementById('boton-cancelar-venta').addEventListener('click', cancelarVenta);
document.getElementById('boton-reimprimir').addEventListener('click', reimprimirUltimoTicket);
document.getElementById('boton-ventas-dia').addEventListener('click', abrirVentasDelDia);
document.getElementById('boton-articulo-comun').addEventListener('click', abrirArticuloComun);
// Lo mismo que F11, para las pantallas táctiles: primero se toca el renglón (el último que se escaneó ya está elegido)
document.getElementById('boton-mayoreo').addEventListener('click', () => {
  trasCapturas(alternarMayoreo);
  entradaCodigo.focus();
});
document.getElementById('boton-coctel').addEventListener('click', () => abrirCoctel());
document.getElementById('boton-cotizaciones').addEventListener('click', abrirCotizaciones);

document.getElementById('boton-abrir-caja').addEventListener('click', () => pedirApertura({ cancelable: true }));

document.addEventListener('app:listo', () => {
  restaurarTickets();
  revisarCotizaciones();
  setInterval(revisarCotizaciones, 60000);
});

document.addEventListener('keydown', (e) => {
  if (!ventaActiva() || hayModalAbierto()) return;
  if (e.key === 'F3') { e.preventDefault(); abrirBusquedaProducto(); }
  if (e.key === 'Insert') { e.preventDefault(); abrirArticuloComun(); }
  if (e.key === 'F10') { e.preventDefault(); abrirCoctel(); }
  if (e.key === 'F11') { e.preventDefault(); trasCapturas(alternarMayoreo); }
  if (e.key === 'F12') { e.preventDefault(); abrirCobro(); }
  if (e.key === 'F4') { e.preventDefault(); cancelarVenta(); }
  // Tickets: Ctrl+N abre otro; Ctrl+Tab (o Ctrl+Shift+Tab) pasa al siguiente (o al anterior)
  if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') { e.preventDefault(); nuevoTicket(); }
  if (e.ctrlKey && e.key === 'Tab') {
    e.preventDefault();
    cambiarTicket((Tickets.actual + (e.shiftKey ? Tickets.lista.length - 1 : 1)) % Tickets.lista.length);
  }
  // Supr quita el renglón seleccionado; si se está escribiendo un código, borra la letra como siempre
  if (e.key === 'Delete' && (!esCampo(e.target) || (e.target === entradaCodigo && entradaCodigo.value === ''))) {
    e.preventDefault();
    trasCapturas(() => {
      if (Venta.filaSeleccionada < 0) return;
      quitarRenglon(Venta.filaSeleccionada);
      pintarVenta();
    });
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
  mostrarElegido();
  entradaCodigo.focus();
  ajustarAyudaTeclas();
};

pintarVenta();
