// Núcleo: sesión, navegación, utilidades compartidas
const App = {
  usuario: null,
  sucursales: [],
  config: null, // datos del negocio para tickets (Administración → Datos del ticket)
  apertura: null, // fondo de caja y tipo de cambio registrados al abrir el día
  sinCorte: null, // el turno de otro día que se quedó sin corte, mientras no se haga o se decida seguirlo
  modalBloqueado: false, // impide cerrar el modal de apertura sin llenarlo
  alMostrarSeccion: {}, // cada módulo registra qué recargar al abrir su pestaña
};

// Contra el doble clic: el botón cuyo clic manda guardar algo (POST, PUT, DELETE) queda desactivado
// hasta que el servidor contesta (y medio segundo más). Así un doble clic no suma dos veces una
// entrada de mercancía, un abono, un cliente o un producto.
let botonDelClic = null;
document.addEventListener('click', (e) => {
  botonDelClic = e.target instanceof Element ? e.target.closest('button') : null;
  setTimeout(() => { botonDelClic = null; }, 0);
}, true);

function apartarBoton(opciones) {
  const escribe = String(opciones.method || 'GET').toUpperCase() !== 'GET';
  const boton = escribe && botonDelClic && !botonDelClic.disabled ? botonDelClic : null;
  if (!boton) return () => {};
  boton.disabled = true;
  boton.dataset.guardando = '1';
  const liberar = () => {
    if (boton.dataset.guardando !== '1') return;
    delete boton.dataset.guardando;
    boton.disabled = false;
  };
  // Si se guardó, medio segundo más (el segundo clic de un doble clic); si hubo error, de inmediato
  // para que se pueda corregir y volver a intentar
  return (guardado) => (guardado ? setTimeout(liberar, 500) : liberar());
}

async function api(ruta, opciones = {}) {
  const liberarBoton = apartarBoton(opciones);
  let guardado = false;
  try {
    const datos = await pedirAlServidor(ruta, opciones);
    guardado = true;
    return datos;
  } finally {
    liberarBoton(guardado);
  }
}

async function pedirAlServidor(ruta, opciones) {
  let r;
  try {
    r = await fetch(ruta, {
      headers: { 'Content-Type': 'application/json' },
      ...opciones,
      body: opciones.body ? JSON.stringify(opciones.body) : undefined,
    });
  } catch {
    throw new Error('No hay comunicación con el servidor de la farmacia. Revisa que el programa esté abierto.');
  }
  if (r.status === 401 && !ruta.startsWith('/api/auth/login')) {
    const { codigo } = await r.json().catch(() => ({}));
    location.href = `/login.html${codigo === 'CUENTA_CAMBIO' ? '?motivo=cuenta' : ''}`;
    throw new Error('Sesión expirada');
  }
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) {
    const error = new Error(datos.error || 'Error del servidor');
    error.codigo = datos.codigo;
    error.status = r.status;
    error.datos = datos;
    throw error;
  }
  return datos;
}

function dinero(n) {
  const valor = Math.round((Number(n) || 0) * 100) / 100;
  return `${valor < 0 ? '-' : ''}$${Math.abs(valor).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const enDolares = (n) => `${(Number(n) || 0).toFixed(2)} USD`;

// El texto queda igual de seguro dentro de una etiqueta que entre las comillas de un atributo:
// un producto VENDA 5" X 5M no corta el value="…" donde se edita
function escaparHtml(texto) {
  return String(texto ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let temporizadorAviso = null;
function aviso(mensaje, tipo = '', ms = 3000) {
  const el = document.getElementById('aviso');
  el.textContent = mensaje;
  el.className = 'aviso ' + tipo;
  el.hidden = false;
  clearTimeout(temporizadorAviso);
  temporizadorAviso = setTimeout(() => { el.hidden = true; }, ms);
}

// ---------- Modal genérico ----------
// Cada ventana se arma en un recuadro nuevo. Si se reusara el mismo, los atajos de teclado que una
// ventana le pone (E/T/D/M/C, F1 y F2 del cobro, Enter de "Venta realizada"…) seguirían activos en las
// ventanas que se abren después: se comían letras en los buscadores y se repetían cobros.
function recuadroNuevo(id, clase) {
  const anterior = document.getElementById(id);
  const nuevo = anterior.cloneNode(false); // mismos atributos, sin contenido ni atajos
  if (clase) nuevo.className = clase;
  anterior.replaceWith(nuevo);
  return nuevo;
}

// proteger: es un formulario; si se capturó algo, Esc o un clic afuera preguntan antes de cerrarlo
function abrirModal(html, { proteger = false } = {}) {
  const fondo = document.getElementById('fondo-modal');
  const contenido = recuadroNuevo('contenido-modal', 'modal');
  contenido.innerHTML = html;
  fondo.hidden = false;
  if (proteger) protegerModal(contenido);
  const primero = contenido.querySelector('input, select, button');
  if (primero) primero.focus();
  return contenido;
}

function cerrarModal() {
  document.getElementById('fondo-modal').hidden = true;
  recuadroNuevo('contenido-modal', 'modal'); // vacío, sin variantes como "grande" y sin atajos
  const seccionVenta = document.getElementById('seccion-venta');
  if (seccionVenta.classList.contains('activa')) {
    document.getElementById('entrada-codigo').focus();
  }
}

// Un formulario: lo que ya trae (lo llena quien lo abre justo después) no cuenta como capturado
function protegerModal(contenido) {
  contenido.dataset.proteger = '1';
  setTimeout(() => { if (contenido.isConnected) contenido.dataset.firma = firmaModal(contenido); }, 0);
}

const firmaModal = (contenido) => JSON.stringify([...contenido.querySelectorAll('input, select, textarea')]
  .map((c) => (c.type === 'checkbox' || c.type === 'radio' ? c.checked : c.value)));

// Esc o un clic afuera: si la ventana es un formulario con algo capturado, se pregunta antes de perderlo
async function intentarCerrarModal() {
  const contenido = document.getElementById('contenido-modal');
  if (contenido.dataset.proteger === '1' && contenido.dataset.firma !== undefined && firmaModal(contenido) !== contenido.dataset.firma) {
    const cerrar = await confirmar({
      titulo: '¿Cerrar sin guardar?', mensaje: 'Se pierde lo que capturaste.', boton: 'Cerrar sin guardar',
      botonNo: 'Seguir capturando', enfocarNo: true, peligro: true,
    });
    if (!cerrar || !contenido.isConnected) return;
  }
  cerrarModal();
}

function hayModalAbierto() {
  return !document.getElementById('fondo-modal').hidden || !document.getElementById('fondo-dialogo').hidden;
}

document.getElementById('fondo-modal').addEventListener('mousedown', (e) => {
  if (e.target.id === 'fondo-modal' && !App.modalBloqueado) intentarCerrarModal();
});

// ---------- Diálogos (encima de la ventana abierta): confirmar y pedir un texto ----------
let alCerrarDialogo = null;

function abrirDialogo(html) {
  const fondo = document.getElementById('fondo-dialogo');
  const contenido = recuadroNuevo('contenido-dialogo');
  contenido.innerHTML = html;
  fondo.hidden = false;
  const primero = contenido.querySelector('input, textarea, select') || contenido.querySelector('.boton.exito, .boton.peligro');
  if (primero) primero.focus();
  return contenido;
}

function cerrarDialogo() {
  document.getElementById('fondo-dialogo').hidden = true;
  recuadroNuevo('contenido-dialogo');
  const alCerrar = alCerrarDialogo;
  alCerrarDialogo = null;
  if (alCerrar) alCerrar();
}

function dialogoAbierto() {
  return !document.getElementById('fondo-dialogo').hidden;
}

// Pregunta sí/no. Resuelve true o false; con un tercer botón (otro), 'otro' si se elige ese.
// enfocarNo: el botón seleccionado de entrada es el de "no", para que un Enter perdido (por ejemplo,
// el del lector de códigos) no confirme algo que borra.
function confirmar({ titulo, mensaje = '', boton = 'Aceptar', peligro = false, botonNo = 'Cancelar', enfocarNo = false, otro = '' }) {
  return new Promise((resolver) => {
    const dialogo = abrirDialogo(`
      <h3>${escaparHtml(titulo)}</h3>
      ${mensaje ? `<p>${escaparHtml(mensaje)}</p>` : ''}
      <div class="pie">
        ${botonNo ? `<button class="boton" data-respuesta="no">${escaparHtml(botonNo)}</button>` : ''}
        ${otro ? `<button class="boton" data-respuesta="otro">${escaparHtml(otro)}</button>` : ''}
        <button class="boton ${peligro ? 'peligro' : 'exito'}" data-respuesta="si">${escaparHtml(boton)}</button>
      </div>`);
    if (enfocarNo) dialogo.querySelector('[data-respuesta="no"]')?.focus();
    let respuesta = false;
    alCerrarDialogo = () => resolver(respuesta);
    dialogo.querySelector('[data-respuesta="si"]').addEventListener('click', () => { respuesta = true; cerrarDialogo(); });
    dialogo.querySelector('[data-respuesta="otro"]')?.addEventListener('click', () => { respuesta = 'otro'; cerrarDialogo(); });
    dialogo.querySelector('[data-respuesta="no"]')?.addEventListener('click', cerrarDialogo);
  });
}

// Pide un texto (por ejemplo, el motivo de una cancelación). Resuelve el texto o null.
function pedirTexto({ titulo, mensaje = '', etiqueta = '', boton = 'Aceptar', obligatorio = true, peligro = true }) {
  return new Promise((resolver) => {
    const dialogo = abrirDialogo(`
      <h3>${escaparHtml(titulo)}</h3>
      ${mensaje ? `<p>${escaparHtml(mensaje)}</p>` : ''}
      <label>${escaparHtml(etiqueta)} <input type="text" id="dialogo-texto" maxlength="300" autocomplete="off"></label>
      <div id="dialogo-error" class="mensaje-error" hidden></div>
      <div class="pie">
        <button class="boton" data-respuesta="no">Regresar</button>
        <button class="boton ${peligro ? 'peligro' : 'exito'}" data-respuesta="si">${escaparHtml(boton)}</button>
      </div>`);
    let respuesta = null;
    alCerrarDialogo = () => resolver(respuesta);
    const entrada = dialogo.querySelector('#dialogo-texto');
    const aceptar = () => {
      const texto = entrada.value.trim();
      if (obligatorio && !texto) {
        const error = dialogo.querySelector('#dialogo-error');
        error.textContent = 'Este dato es obligatorio';
        error.hidden = false;
        entrada.focus();
        return;
      }
      respuesta = texto;
      cerrarDialogo();
    };
    dialogo.querySelector('[data-respuesta="si"]').addEventListener('click', aceptar);
    dialogo.querySelector('[data-respuesta="no"]').addEventListener('click', cerrarDialogo);
    entrada.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); aceptar(); }
    });
  });
}

// ---------- Navegación ----------
function mostrarSeccion(nombre) {
  document.querySelectorAll('.seccion').forEach((s) => s.classList.remove('activa'));
  document.querySelectorAll('.pestania').forEach((p) => p.classList.remove('activa'));
  document.getElementById('seccion-' + nombre).classList.add('activa');
  document.querySelector(`.pestania[data-seccion="${nombre}"]`).classList.add('activa');
  if (App.alMostrarSeccion[nombre]) App.alMostrarSeccion[nombre]();
  if (nombre === 'venta') document.getElementById('entrada-codigo').focus();
}

document.querySelectorAll('.pestania').forEach((p) => {
  p.addEventListener('click', () => mostrarSeccion(p.dataset.seccion));
});

async function cerrarSesion() {
  await api('/api/auth/logout', { method: 'POST' });
  location.href = '/login.html';
}

// En el programa de escritorio "Salir" cierra el sistema (como en Eleventa); también se puede solo
// cambiar de usuario. En el navegador cierra la sesión.
document.getElementById('boton-salir').addEventListener('click', () => {
  if (!window.farmaciaEscritorio || !window.farmaciaEscritorio.cerrarPrograma) {
    cerrarSesion();
    return;
  }
  const dialogo = abrirDialogo(`
    <h3>Salir</h3>
    <p>Al cerrar el sistema se guarda un respaldo de los datos. Si hay ventas sin cobrar, se pregunta si las dejas para después.</p>
    <div class="pie">
      <button class="boton" data-respuesta="cancelar">Cancelar</button>
      <button class="boton" data-respuesta="usuario">Cambiar de usuario</button>
      <button class="boton exito" data-respuesta="cerrar">Cerrar el sistema</button>
    </div>`);
  dialogo.querySelector('[data-respuesta="cancelar"]').addEventListener('click', cerrarDialogo);
  dialogo.querySelector('[data-respuesta="usuario"]').addEventListener('click', () => {
    cerrarDialogo();
    cerrarSesion();
  });
  dialogo.querySelector('[data-respuesta="cerrar"]').addEventListener('click', () => {
    cerrarDialogo();
    window.farmaciaEscritorio.cerrarPrograma();
  });
});

// Teclas rápidas globales
document.addEventListener('keydown', (e) => {
  const teclas = { F2: 'venta', F5: 'productos', F6: 'clientes', F7: 'corte', F8: 'reportes', F9: 'apoyos' };
  if (teclas[e.key] && !hayModalAbierto()) {
    e.preventDefault();
    mostrarSeccion(teclas[e.key]);
  }
  if (e.key === 'Escape') {
    if (dialogoAbierto()) cerrarDialogo();
    else if (hayModalAbierto() && !App.modalBloqueado) intentarCerrarModal();
  }
});

// ---------- Campos con números ----------
// Lo que se escribió en un campo (el pago, lo contado en el corte, una cantidad…) solo cambia escribiendo: la
// rueda del ratón mueve la lista o la ventana, y las flechas no suman ni quitan centavos.
document.addEventListener('wheel', (e) => {
  if (e.target !== document.activeElement || e.target.type !== 'number') return;
  e.preventDefault();
  for (let caja = e.target.parentElement; caja; caja = caja.parentElement) {
    if (caja.scrollHeight > caja.clientHeight && /auto|scroll/.test(getComputedStyle(caja).overflowY)) {
      caja.scrollBy(0, e.deltaY);
      return;
    }
  }
  window.scrollBy(0, e.deltaY);
}, { passive: false });
document.addEventListener('keydown', (e) => {
  if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.target.type === 'number' && e.target.step === '0.01') e.preventDefault();
});

// ---------- Apertura de caja ----------
// Antes de poder usar el sistema se registra el fondo de caja y el tipo de cambio.
// Si la caja de la sucursal ya se abrió hoy, la sesión se une a ese turno sin preguntar.
// Si falta el corte de un turno de otro día, primero se pregunta qué hacer con él.
// cancelable: cuando se pide después de un corte (al cobrar o con "Abrir caja") se puede cancelar.
// Regresa true si quedó un turno con el cual cobrar.
// Si ya se está pidiendo (al entrar y con F12 casi al mismo tiempo), se espera esa misma ventana: si se abriera
// otra encima, la de abajo se quedaría esperando para siempre y F12 ya no abriría el cobro.
let aperturaEnCurso = null;
function pedirApertura(opciones = {}) {
  if (!aperturaEnCurso) {
    aperturaEnCurso = pedirAperturaUnaVez(opciones).finally(() => { aperturaEnCurso = null; });
  }
  return aperturaEnCurso;
}

async function pedirAperturaUnaVez({ cancelable = false } = {}) {
  const turno = await api('/api/cortes/turno');
  App.apertura = turno.apertura;
  App.sinCorte = turno.sin_corte;
  if (App.sinCorte) return pedirCorteOlvidado({ cancelable });
  if (App.apertura) {
    pintarTurno();
    return true;
  }
  return ventanaApertura({ cancelable });
}

// Manda la apertura; si el tipo de cambio es muy distinto al de la última vez, primero pregunta. Regresa null
// si el cajero lo va a corregir.
async function enviarApertura(body, method = 'POST') {
  try {
    return await api('/api/cortes/apertura', { method, body });
  } catch (err) {
    if (err.codigo !== 'CONFIRMAR_TIPO_CAMBIO') throw err;
    const asiEs = await confirmar({
      titulo: 'Revisa el tipo de cambio', mensaje: err.message, boton: 'Sí, está bien', botonNo: 'No, corregirlo', enfocarNo: true,
    });
    return asiEs ? enviarApertura({ ...body, confirmado: true }, method) : null;
  }
}

// corregir: { fondo_caja, tipo_cambio } del turno abierto, cuando se escribieron mal al abrir
function ventanaApertura({ cancelable, corregir = null }) {
  App.modalBloqueado = true;
  const modal = abrirModal(`
    <h3>${corregir ? 'Corregir la apertura de caja' : `Apertura de caja — ${escaparHtml(App.usuario.sucursal)}`}</h3>
    <p>${corregir
    ? 'Escribe con cuánto abrió de verdad la caja y a cuánto está el dólar. Lo que ya se cobró en dólares se queda como se cobró. El cambio queda registrado.'
    : 'Registra con cuánto abre la caja y el tipo de cambio del día.'}</p>
    <div class="fila">
      <label>Fondo de caja ($)
        <input type="number" id="apertura-fondo" step="0.01" min="0" placeholder="0.00" value="${corregir ? corregir.fondo_caja : ''}">
      </label>
      <label>Tipo de cambio (pesos por dólar)
        <input type="number" id="apertura-cambio" step="0.01" min="0" placeholder="Ej. 18.50" value="${corregir ? corregir.tipo_cambio : ''}">
      </label>
    </div>
    <div id="apertura-error" class="mensaje-error" hidden></div>
    <div class="pie">
      ${cancelable ? '<button class="boton" id="apertura-cancelar">Cancelar (Esc)</button>' : ''}
      <button class="boton exito grande" id="apertura-guardar">${corregir ? 'Guardar (Enter)' : 'Abrir la caja (Enter)'}</button>
    </div>
  `);
  const campoFondo = modal.querySelector('#apertura-fondo');
  const campoCambio = modal.querySelector('#apertura-cambio');

  return new Promise((listo) => {
    function cancelar() {
      App.modalBloqueado = false;
      cerrarModal();
      listo(false);
    }
    modal.querySelector('#apertura-cancelar')?.addEventListener('click', cancelar);
    modal.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && cancelable) { e.preventDefault(); cancelar(); }
    });
    let guardando = false;
    async function guardar() {
      if (guardando) return;
      guardando = true;
      const errorEl = modal.querySelector('#apertura-error');
      errorEl.hidden = true;
      try {
        // Tal como se escribieron: un campo vacío no es un cero
        const apertura = await enviarApertura({ fondo_caja: campoFondo.value, tipo_cambio: campoCambio.value }, corregir ? 'PUT' : 'POST');
        if (!apertura) {
          campoCambio.focus();
          campoCambio.select();
          return;
        }
        App.apertura = apertura;
        App.modalBloqueado = false;
        cerrarModal();
        pintarTurno();
        listo(true);
      } catch (err) {
        errorEl.textContent = err.message;
        errorEl.hidden = false;
        const campo = err.codigo === 'TIPO_CAMBIO' ? campoCambio : campoFondo;
        campo.focus();
        campo.select();
      } finally {
        guardando = false;
      }
    }
    modal.querySelector('#apertura-guardar').addEventListener('click', guardar);
    modal.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.id !== 'apertura-cancelar') { e.preventDefault(); guardar(); }
    });
  });
}

// La caja sigue con un turno de otro día: lo dijo el servidor, o la computadora se quedó prendida y ya cambió
// el día. Regresa ese turno, o null si la caja está al día.
function turnoDeOtroDia() {
  if (App.sinCorte) return App.sinCorte;
  return App.apertura && Date.now() >= App.apertura.vence ? App.apertura : null;
}

const textoDelDia = (texto) => new Date(String(texto).replace(' ', 'T'))
  .toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });

// Falta el corte de un turno de otro día: se hace antes de abrir la caja de hoy, o se sigue con ese turno.
function pedirCorteOlvidado({ cancelable }) {
  const turno = App.sinCorte;
  const hora = new Date(turno.fecha.replace(' ', 'T')).toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit' });
  const lleva = [
    turno.num_ventas && `${turno.num_ventas} ${turno.num_ventas === 1 ? 'venta' : 'ventas'} por ${dinero(turno.total_vendido)}`,
    turno.num_abonos && `${turno.num_abonos} ${turno.num_abonos === 1 ? 'abono' : 'abonos'}`,
    turno.num_movimientos && `${turno.num_movimientos} ${turno.num_movimientos === 1 ? 'entrada o salida' : 'entradas y salidas'} de efectivo`,
  ].filter(Boolean).join(', ');
  App.modalBloqueado = true;
  const modal = abrirModal(`
    <h3 tabindex="-1" style="outline:none">Falta un corte de caja</h3>
    <p>La caja está abierta desde el <b>${escaparHtml(textoDelDia(turno.fecha))}</b> a las <b>${escaparHtml(hora)}</b>
       (abrió ${escaparHtml(turno.usuario)} con <b>${dinero(turno.fondo_caja)}</b> de fondo) y no se ha hecho su corte. Lleva ${escaparHtml(lleva)}.</p>
    <p><b>Hacer el corte:</b> cuenta el dinero de la caja y haz el corte de ese turno; después se abre la caja de hoy.</p>
    <p><b>Seguir con ese turno:</b> lo de ese día y lo de hoy saldrán juntos en un solo corte, con el mismo fondo.</p>
    <label>Tipo de cambio de hoy (pesos por dólar), si sigues con ese turno
      <input type="number" id="turno-cambio" step="0.01" min="0" value="${turno.tipo_cambio || ''}" placeholder="Ej. 18.50">
    </label>
    <div id="turno-error" class="mensaje-error" hidden></div>
    <div class="pie">
      ${cancelable ? '<button class="boton" id="turno-cancelar">Cancelar (Esc)</button>' : ''}
      <button class="boton" id="turno-seguir">Seguir con ese turno</button>
      <button class="boton exito grande" id="turno-corte">Hacer el corte (F7)</button>
    </div>`);
  modal.querySelector('h3').focus(); // ni un código escaneado ni un Enter de más contestan esta ventana
  modal.alEscanear = ({ campo, valor }) => {
    if (campo.id === 'turno-cambio') campo.value = valor;
    aviso('Primero elige qué hacer con el turno que no tiene corte', 'error');
    return true;
  };
  return new Promise((listo) => {
    function cerrar(resultado) {
      App.modalBloqueado = false;
      cerrarModal();
      pintarTurno();
      listo(resultado);
    }
    function hacerCorte() {
      cerrar(false);
      mostrarSeccion('corte');
    }
    async function seguir() {
      const errorEl = modal.querySelector('#turno-error');
      errorEl.hidden = true;
      const campoCambio = modal.querySelector('#turno-cambio');
      try {
        const apertura = await enviarApertura({ continuar: true, tipo_cambio: campoCambio.value });
        if (!apertura) {
          campoCambio.focus();
          campoCambio.select();
          return;
        }
        App.apertura = apertura;
        App.sinCorte = null;
        cerrar(true);
      } catch (err) {
        if (err.codigo === 'TURNO_CERRADO') { // el corte se hizo mientras tanto, desde otra ventana
          // Sigue dentro de la misma petición de apertura (pedirApertura esperaría a esta ventana)
          cerrar(await pedirAperturaUnaVez({ cancelable }));
          return;
        }
        errorEl.textContent = err.message;
        errorEl.hidden = false;
      }
    }
    modal.querySelector('#turno-cancelar')?.addEventListener('click', () => cerrar(false));
    modal.querySelector('#turno-seguir').addEventListener('click', seguir);
    modal.querySelector('#turno-corte').addEventListener('click', hacerCorte);
    modal.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && cancelable) { e.preventDefault(); cerrar(false); }
      if (e.key === 'F7') { e.preventDefault(); hacerCorte(); }
    });
  });
}

function pintarTurno() {
  pintarInfoUsuario();
  if (typeof pintarVenta === 'function') pintarVenta();
}

function pintarInfoUsuario() {
  if (!App.usuario) return;
  const tipoCambio = Number(App.apertura?.tipo_cambio) || 0;
  const detalle = `${App.usuario.sucursal}${tipoCambio ? ` · T.C. $${tipoCambio.toFixed(2)}` : ''}`;
  const info = document.getElementById('info-usuario');
  info.innerHTML = `<b>${escaparHtml(App.usuario.nombre)}</b><small>${escaparHtml(detalle)}</small>`;
  info.title = `${App.usuario.nombre} — ${detalle}`;
}

// ---------- Sincronización con la central (solo cuando hay Supabase) ----------
async function revisarSincronizacion() {
  const indicador = document.getElementById('estado-sync');
  if (App.usuario?.modo !== 'central') {
    indicador.hidden = true;
    return;
  }
  try {
    const estado = await api('/api/productos/sincronizacion');
    indicador.className = 'estado-sync';
    if (estado.falla) {
      indicador.classList.add('error');
      indicador.innerHTML = `<svg class="icono"><use href="#i-nube"/></svg>${escaparHtml(estado.falla.titulo)}`;
      indicador.title = `${estado.falla.causa} Se puede seguir vendiendo; el inventario se actualizará solo cuando vuelva la conexión.`;
    } else if (estado.errores > 0) {
      indicador.classList.add('error');
      indicador.innerHTML = `<svg class="icono"><use href="#i-alerta"/></svg>${estado.errores} movimiento(s) con error`;
      indicador.title = 'Revisa Administración → Sincronización con la central';
    } else if (estado.pendientes > 0) {
      indicador.classList.add('alerta');
      indicador.innerHTML = `<svg class="icono"><use href="#i-nube"/></svg>${estado.pendientes} por subir`;
      indicador.title = 'Movimientos de inventario hechos sin conexión que se están subiendo a la central';
    } else {
      indicador.innerHTML = '<svg class="icono"><use href="#i-nube"/></svg>En línea';
      indicador.title = 'Conectado con la central: el inventario está al día';
    }
    indicador.hidden = false;
  } catch {
    indicador.hidden = true;
  }
}

// ---------- Abrir el inventario en el celular (código QR) ----------
function cargarZxing() {
  if (window.ZXing) return Promise.resolve();
  return new Promise((listo, fallo) => {
    const script = document.createElement('script');
    script.src = '/vendor/zxing/index.min.js';
    script.onload = listo;
    script.onerror = () => fallo(new Error('No se pudo generar el código QR'));
    document.head.appendChild(script);
  });
}

function codigoQrSvg(texto) {
  const matriz = new window.ZXing.QRCodeWriter().encode(texto, window.ZXing.BarcodeFormat.QR_CODE, 0, 0, new Map());
  const n = matriz.getWidth();
  const margen = 2;
  let cuadros = '';
  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x < n; x += 1) {
      if (matriz.get(x, y)) cuadros += `<rect x="${x + margen}" y="${y + margen}" width="1" height="1"/>`;
    }
  }
  const lado = n + margen * 2;
  return `<svg viewBox="0 0 ${lado} ${lado}" shape-rendering="crispEdges" role="img" aria-label="Código QR"><rect width="${lado}" height="${lado}" fill="#fff"/><g fill="#000">${cuadros}</g></svg>`;
}

function fechaHora(iso) {
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) return '';
  return fecha.toLocaleString('es-MX', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// Con la central en Supabase el celular usa la app en la nube: aquí se genera el código para vincularlo
async function vincularCelular() {
  const esAdminCentral = App.usuario.rol === 'admin' && App.usuario.es_central === 1;
  const usuarios = esAdminCentral ? await api('/api/admin/usuarios').catch(() => []) : [];
  const modal = abrirModal(`
    <h3>App del celular</h3>
    <p>Desde el celular se consultan precios y existencias de todas las farmacias, se recibe mercancía y se cuentan
       estantes, aunque las computadoras estén apagadas. Cada celular se vincula una sola vez y queda listo.</p>
    ${esAdminCentral && usuarios.length ? `<label>¿De quién es el celular?
      <select id="celular-usuario">${usuarios.map((u) => `<option value="${u.id}" ${Number(u.id) === Number(App.usuario.id) ? 'selected' : ''}>
        ${escaparHtml(u.nombre)} — ${escaparHtml(u.sucursal || '')}${Number(u.jefe) === 1 ? ' (jefe)' : u.rol === 'admin' ? ' (administrador)' : ''}</option>`).join('')}
      </select></label>` : ''}
    <div id="celular-vinculo"></div>
    <div class="pie">
      <button class="boton" data-cerrar>Cerrar</button>
      <button class="boton exito" id="celular-generar"><svg class="icono"><use href="#i-celular"/></svg>Generar código para vincular</button>
    </div>
    <h4 class="celular-subtitulo">Celulares vinculados</h4>
    <div id="celular-lista"><small>Cargando…</small></div>`);
  modal.querySelector('[data-cerrar]').addEventListener('click', cerrarModal);
  let reloj = null;
  let sesionesAntes = new Set();
  const abierto = () => document.body.contains(modal.querySelector('#celular-lista'));

  async function pintarLista() {
    const caja = modal.querySelector('#celular-lista');
    let r;
    try {
      r = await api('/api/celulares');
    } catch (error) {
      caja.innerHTML = `<div class="mensaje-error">${escaparHtml(error.message)}</div>`;
      return [];
    }
    if (!abierto()) return r.sesiones;
    caja.innerHTML = r.sesiones.length ? `<ul class="celular-sesiones">${r.sesiones.map((s) => `
      <li>
        <span><b>${escaparHtml(s.usuario)}</b> · ${escaparHtml(s.dispositivo || 'Celular')}
          <small>Vinculado el ${escaparHtml(fechaHora(s.creada))} · último uso ${escaparHtml(fechaHora(s.ultimo_uso))}</small></span>
        <button class="boton chico peligro" data-desvincular="${s.id}">Desvincular</button>
      </li>`).join('')}</ul>` : '<small>Todavía no hay celulares vinculados.</small>';
    return r.sesiones;
  }

  function detener() {
    clearInterval(reloj);
    reloj = null;
  }

  async function generar() {
    const boton = modal.querySelector('#celular-generar');
    const zona = modal.querySelector('#celular-vinculo');
    const usuarioId = Number(modal.querySelector('#celular-usuario')?.value) || App.usuario.id;
    boton.disabled = true;
    detener();
    try {
      sesionesAntes = new Set((await pintarLista()).map((s) => s.id));
      const v = await api('/api/celulares/vincular', { method: 'POST', body: { usuario_id: usuarioId } });
      let qr = '';
      if (v.url) {
        try {
          await cargarZxing();
          qr = codigoQrSvg(v.url);
        } catch (error) {
          qr = `<p>${escaparHtml(error.message)}</p>`;
        }
      }
      zona.innerHTML = `
        <div class="celular-vinculo">
          ${qr ? `<div class="qr-celular">${qr}</div>` : ''}
          <div class="celular-datos">
            <small>Código para ${escaparHtml(v.usuario.nombre)}</small>
            <div class="celular-codigo">${escaparHtml(v.codigo)}</div>
            <div class="celular-vence" id="celular-vence"></div>
            ${v.url ? `<ol class="celular-pasos">
              <li><b>Android:</b> escanea el código QR con la cámara y abre el enlace. La app queda vinculada;
                  toca <b>Instalar</b> para tenerla en la pantalla de inicio.</li>
              <li><b>iPhone:</b> escanea el código QR con la cámara; en Safari toca <b>Compartir → Agregar a pantalla de inicio</b>,
                  abre <b>Inventario</b> desde la pantalla de inicio y escribe el código.</li>
            </ol>` : `<div class="mensaje-error">Falta la dirección de la app del celular. ${App.usuario.rol === 'admin'
              ? 'Escríbela en Administración → Datos del ticket (se obtiene al publicar la app; ver docs/celular.md).'
              : 'Pide al administrador que la configure.'} Mientras tanto, si la app ya está instalada, escribe este código en ella.</div>`}
          </div>
        </div>`;
      const vence = new Date(v.expira).getTime();
      let vueltas = 0;
      const marcar = async () => {
        if (!abierto()) return detener();
        const resta = Math.max(0, Math.round((vence - Date.now()) / 1000));
        const texto = modal.querySelector('#celular-vence');
        if (resta === 0) {
          detener();
          zona.querySelector('.celular-vinculo').classList.add('vencido');
          texto.textContent = 'El código venció. Genera otro.';
          return;
        }
        texto.textContent = `Vence en ${Math.floor(resta / 60)}:${String(resta % 60).padStart(2, '0')}`;
        vueltas += 1;
        if (vueltas % 4 === 0) {
          // ¿Ya se vinculó? (aparece una sesión nueva de esa persona)
          const sesiones = await pintarLista();
          const nueva = sesiones.find((s) => !sesionesAntes.has(s.id) && s.usuario_id === v.usuario.id);
          if (nueva && abierto()) {
            detener();
            zona.innerHTML = `<div class="celular-listo"><svg class="icono"><use href="#i-check"/></svg>
              Listo: el celular de ${escaparHtml(v.usuario.nombre)} quedó vinculado (${escaparHtml(nueva.dispositivo || 'Celular')}).</div>`;
          }
        }
      };
      marcar();
      reloj = setInterval(marcar, 1000);
    } catch (error) {
      zona.innerHTML = `<div class="mensaje-error">${escaparHtml(error.message)}</div>`;
    } finally {
      boton.disabled = false;
    }
  }

  modal.querySelector('#celular-generar').addEventListener('click', generar);
  modal.querySelector('#celular-lista').addEventListener('click', async (e) => {
    const boton = e.target.closest('[data-desvincular]');
    if (!boton) return;
    const confirmado = await confirmar({
      titulo: 'Desvincular celular',
      mensaje: 'Ese celular dejará de poder entrar a la app al momento. Para volver a usarlo habrá que vincularlo con un código nuevo.',
      boton: 'Desvincular',
      peligro: true,
    });
    if (!confirmado) return;
    try {
      await api(`/api/celulares/${boton.dataset.desvincular}`, { method: 'DELETE' });
      aviso('Celular desvinculado', 'exito');
    } catch (error) {
      aviso(error.message, 'error');
    }
    pintarLista();
  });
  pintarLista();
}

async function abrirEnCelular() {
  if (App.usuario?.modo === 'central') return vincularCelular();
  const base = String(App.config?.url_movil || location.origin).replace(/\/+$/, '');
  const url = `${base}/movil.html`;
  const segura = /^https:\/\//i.test(base);
  let qr;
  try {
    await cargarZxing();
    qr = codigoQrSvg(url);
  } catch (err) {
    qr = `<p>${escaparHtml(err.message)}</p>`;
  }
  abrirModal(`
    <h3>Inventario en el celular</h3>
    <p>Escanea este código con la cámara del celular para abrir el inventario móvil: recibir mercancía,
       contar estantes y consultar precios y existencias de todas las sucursales.</p>
    <div class="qr-celular">${qr}</div>
    <p style="text-align:center"><b>${escaparHtml(url)}</b></p>
    ${segura ? '' : `<div class="mensaje-error">Esta dirección no es segura (no empieza con https://), así que el celular no podrá usar la cámara:
       solo se podrá escribir el código o usar un lector Bluetooth. ${App.usuario.rol === 'admin'
         ? 'Configura la dirección segura en Administración → Datos del ticket (instrucciones en docs/celular.md).'
         : 'Pide al administrador que configure la dirección segura.'}</div>`}
    <div class="pie"><button class="boton" onclick="cerrarModal()">Cerrar</button></div>`);
}

document.getElementById('boton-celular').addEventListener('click', () => {
  abrirEnCelular().catch((err) => aviso(err.message, 'error'));
});

// Al tocar el indicador se explica el estado de la conexión (sin cambiar de pantalla)
document.getElementById('estado-sync').addEventListener('click', async () => {
  let estado = null;
  try {
    estado = await api('/api/productos/sincronizacion');
  } catch { /* se explica abajo */ }
  revisarSincronizacion();
  let titulo = 'En línea';
  let explicacion = 'Esta computadora está conectada con la central: el inventario, los apoyos y las cotizaciones están al día.';
  if (!estado) {
    titulo = 'No se pudo revisar la conexión';
    explicacion = 'Intenta de nuevo en un momento.';
  } else if (estado.falla) {
    titulo = estado.falla.titulo;
    explicacion = `${estado.falla.causa} Puedes seguir vendiendo e imprimiendo tickets: lo vendido se descuenta del inventario de la central en cuanto vuelva la conexión. Mientras tanto no se pueden recibir apoyos, cargar cotizaciones ni cambiar productos.`;
  } else if (estado.errores > 0) {
    titulo = `${estado.errores} movimiento(s) con error`;
    explicacion = 'Son movimientos de inventario que no se pudieron subir a la central después de varios intentos. El administrador los revisa en Administración → Sincronización con la central.';
  } else if (estado.pendientes > 0) {
    titulo = `${estado.pendientes} movimiento(s) por subir`;
    explicacion = 'Se hicieron sin conexión y se están subiendo solos a la central. No hace falta hacer nada.';
  }
  const esAdminCentral = App.usuario?.rol === 'admin' && App.usuario.es_central === 1;
  const conDetalle = esAdminCentral && estado && (estado.errores > 0 || estado.pendientes > 0);
  const dialogo = abrirDialogo(`
    <h3>${escaparHtml(titulo)}</h3>
    <p>${escaparHtml(explicacion)}</p>
    ${estado && estado.ultima_respuesta ? `<p class="texto-suave">Última respuesta de la central: ${escaparHtml(fechaHora(estado.ultima_respuesta))}</p>` : ''}
    <div class="pie">
      ${conDetalle ? '<button class="boton" data-respuesta="detalle">Ver en Administración</button>' : ''}
      <button class="boton exito" data-respuesta="cerrar">Cerrar</button>
    </div>`);
  dialogo.querySelector('[data-respuesta="cerrar"]').addEventListener('click', cerrarDialogo);
  dialogo.querySelector('[data-respuesta="detalle"]')?.addEventListener('click', () => {
    cerrarDialogo();
    mostrarSeccion('admin');
  });
});

// ---------- Arranque ----------
async function iniciar() {
  try {
    App.usuario = await api('/api/auth/yo');
  } catch {
    return; // api() ya redirigió al login
  }
  // En un celular se abre el inventario móvil (con ?escritorio=1 se puede forzar esta versión)
  if (window.matchMedia('(max-width: 700px)').matches && !new URLSearchParams(location.search).has('escritorio')) {
    location.replace('/movil.html');
    return;
  }
  [App.sucursales, App.config] = await Promise.all([
    api('/api/admin/sucursales'),
    api('/api/config').catch(() => null),
  ]);
  pintarInfoUsuario();
  if (Number(App.usuario.jefe) === 1) {
    // El jefe entra a consultar sin abrir la caja: si ya está abierta se une al turno; si va a cobrar, ahí se le pide
    const turno = await api('/api/cortes/turno').catch(() => ({}));
    App.apertura = turno.apertura || null;
    App.sinCorte = turno.sin_corte || null;
    if (App.apertura) pintarTurno();
  } else {
    await pedirApertura();
  }
  if (App.usuario.rol === 'admin' && App.usuario.es_central === 1) {
    document.querySelectorAll('.solo-admin').forEach((el) => { el.hidden = false; });
  }
  // Movimientos: cualquier administrador (de su sucursal); el jefe además ve el resumen y los cambios
  if (App.usuario.rol === 'admin') document.querySelectorAll('.solo-administrador').forEach((el) => { el.hidden = false; });
  if (Number(App.usuario.jefe) === 1) document.querySelectorAll('.solo-jefe').forEach((el) => { el.hidden = false; });
  revisarSincronizacion();
  setInterval(revisarSincronizacion, 30000);
  if (!hayModalAbierto()) document.getElementById('entrada-codigo').focus(); // no se le quita el foco al cobro que ya se abrió
  document.dispatchEvent(new Event('app:listo'));
}

// Después de leer todos los archivos (venta.js, corte.js… vienen después de este y esperan "app:listo")
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => iniciar(), { once: true });
else iniciar();

// ---------- Paginación de tablas ----------
// Las tablas largas muestran 10 renglones a la vez con flechas abajo: "‹ 1 de 10 ›  1–10 de 100".
// Se engancha al <tbody> y vigila cuando el módulo lo vuelve a pintar: si cambia cuántos renglones
// hay (otra búsqueda, se borró algo) regresa a la página 1; si son los mismos se queda en la página.
const Paginador = (() => {
  const POR_PAGINA = 10;
  const estados = new Map(); // tbody -> { pagina, total, barra }

  // Un renglón de "No hay…" / "Cargando…" (una sola celda que abarca la tabla) no cuenta
  const filasDe = (tbody) => [...tbody.rows].filter((tr) => !(tr.cells.length === 1 && tr.cells[0].colSpan > 1));

  function pintar(tbody) {
    const est = estados.get(tbody);
    const filas = filasDe(tbody);
    const total = filas.length;
    if (total !== est.total) est.pagina = 1;
    est.total = total;
    const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
    est.pagina = Math.min(Math.max(1, est.pagina), paginas);
    const inicio = (est.pagina - 1) * POR_PAGINA;
    filas.forEach((tr, i) => tr.classList.toggle('fila-fuera-de-pagina', i < inicio || i >= inicio + POR_PAGINA));

    est.barra.hidden = total <= POR_PAGINA;
    est.barra.querySelector('[data-pag="anterior"]').disabled = est.pagina <= 1;
    est.barra.querySelector('[data-pag="siguiente"]').disabled = est.pagina >= paginas;
    est.barra.querySelector('.paginador-pagina').textContent = `${est.pagina} de ${paginas}`;
    est.barra.querySelector('.paginador-rango').textContent = total
      ? `${inicio + 1}–${Math.min(inicio + POR_PAGINA, total)} de ${total}` : '0 de 0';
  }

  const observador = new MutationObserver((cambios) => {
    const tocados = new Set(cambios.map((c) => c.target.closest('tbody')).filter((t) => estados.has(t)));
    tocados.forEach(pintar);
  });

  function activar(idTbody) {
    const tbody = document.getElementById(idTbody);
    if (!tbody || estados.has(tbody)) return;
    const tabla = tbody.closest('table');
    const ancla = tabla.parentElement.classList.contains('contenedor-tabla') ? tabla.parentElement : tabla;
    const barra = document.createElement('div');
    barra.className = 'paginador';
    barra.hidden = true;
    barra.innerHTML = `
      <button type="button" class="boton chico" data-pag="anterior" aria-label="Página anterior">‹</button>
      <span class="paginador-pagina"></span>
      <button type="button" class="boton chico" data-pag="siguiente" aria-label="Página siguiente">›</button>
      <span class="paginador-rango texto-suave"></span>`;
    ancla.after(barra);
    estados.set(tbody, { pagina: 1, total: -1, barra });
    barra.addEventListener('click', (e) => {
      const boton = e.target.closest('[data-pag]');
      if (!boton) return;
      irA(tbody, estados.get(tbody).pagina + (boton.dataset.pag === 'siguiente' ? 1 : -1));
    });
    observador.observe(tbody, { childList: true });
    pintar(tbody);
  }

  // Ir a una página (p. ej. después de "Cargar más", a donde empiezan los nuevos)
  function irA(tbodyOId, pagina) {
    const tbody = typeof tbodyOId === 'string' ? document.getElementById(tbodyOId) : tbodyOId;
    const est = estados.get(tbody);
    if (!est) return;
    observador.takeRecords(); // lo pendiente de pintar ya se toma en cuenta aquí
    est.total = filasDe(tbody).length;
    est.pagina = pagina;
    pintar(tbody);
  }

  return { activar, irA, POR_PAGINA };
})();

[
  'cuerpo-productos', 'cuerpo-clientes',
  'cuerpo-movimientos-caja', 'cuerpo-por-cajero', 'cuerpo-departamentos-corte',
  'rep-inv-bajo-minimo',
  'cuerpo-pedidos', 'cuerpo-en-camino',
  'sup-mov-cuerpo', 'sup-rec-cuerpo', 'gastos-cuerpo', 'sup-gas-cuerpo',
  'cuerpo-departamentos', 'cuerpo-usuarios',
].forEach(Paginador.activar);
