// Apoyos entre farmacias.
// Cualquier farmacia arma la lista escaneando códigos y la envía a otra (la central a las sucursales,
// una sucursal a la central o a otra sucursal); la que recibe la revisa pieza por pieza con el celular.
// Cada paso mueve inventario y queda con nombre y hora. Las sucursales también le piden a la central.
const Apoyos = {
  apoyos: [],
  pedidos: [],
  actual: null,       // apoyo abierto en el editor
  pedidoActual: null, // pedido abierto en el editor
};

const soyCentral = () => App.usuario && App.usuario.es_central === 1;

const ETIQUETA_ESTADO = {
  borrador: 'Borrador',
  enviado: 'Enviado',
  recibido: 'Recibido',
  cancelado: 'Cancelado',
  surtido: 'Surtido',
};

function chip(estado, texto) {
  return `<span class="chip ${estado}">${escaparHtml(texto || ETIQUETA_ESTADO[estado] || estado)}</span>`;
}

// Fecha en formato corto para las tablas ("2026-08-03 21:14" -> "03/08 21:14")
function fechaCorta(texto) {
  if (!texto) return '';
  const [dia, hora = ''] = String(texto).replace('T', ' ').split(' ');
  const partes = dia.split('-');
  return `${partes[2]}/${partes[1]} ${hora.slice(0, 5)}`;
}

// ============================================================
//  Vista de inicio: farmacias, historial de apoyos y pedidos
// ============================================================
function mostrarInicioApoyos() {
  document.getElementById('apoyos-editor').hidden = true;
  document.getElementById('apoyos-editor').innerHTML = '';
  document.getElementById('apoyos-inicio').hidden = false;
  Apoyos.actual = null;
  Apoyos.pedidoActual = null;
  cargarApoyosInicio();
}

function mostrarEditorApoyos(html) {
  document.getElementById('apoyos-inicio').hidden = true;
  const editor = document.getElementById('apoyos-editor');
  editor.innerHTML = html;
  editor.hidden = false;
  return editor;
}

async function cargarApoyosInicio() {
  let apoyos;
  let pedidos;
  try {
    App.sucursales = await api('/api/admin/sucursales');
    [apoyos, pedidos] = await Promise.all([api('/api/apoyos'), api('/api/pedidos')]);
  } catch (err) {
    // Si esto falla, lo más común es que el servidor esté corriendo con una versión
    // vieja del programa: hay que reiniciarlo (cerrar la ventana negra y `npm start`)
    const franja = document.getElementById('apoyos-por-recibir');
    franja.innerHTML = `<span>No se pudo cargar la sección de apoyos: ${escaparHtml(err.message)}.
      Si el problema sigue, cierra el programa y vuelve a iniciarlo.</span>
      <button class="boton" data-accion="reintentar">Reintentar</button>`;
    franja.hidden = false;
    aviso('No se pudo cargar la sección de apoyos', 'error');
    return;
  }
  Apoyos.apoyos = apoyos;
  Apoyos.pedidos = pedidos;

  document.getElementById('boton-pedir-apoyo').hidden = soyCentral();
  document.getElementById('titulo-pedidos').textContent = soyCentral()
    ? 'Pedidos pendientes por surtir'
    : 'Mis pedidos a la central';

  pintarFranjaAvisos();
  pintarFarmacias();
  pintarTablaPedidos();
  pintarEnCamino();
  pintarHistorialApoyos();
  cambiarVistaApoyos('pendientes');
  revisarPendientes();
}

function cambiarVistaApoyos(vista) {
  const pendiente = document.getElementById('vista-pendientes');
  const historial = document.getElementById('vista-historial');
  const botones = document.querySelectorAll('[data-vista-apoyos]');

  const activo = vista === 'historial' ? 'historial' : 'pendientes';
  if (pendiente) pendiente.hidden = activo !== 'pendientes';
  if (historial) historial.hidden = activo !== 'historial';

  botones.forEach((boton) => {
    const esActivo = boton.dataset.vistaApoyos === activo;
    boton.classList.toggle('primario', esActivo);
    boton.classList.remove('boton-secundario');
  });
}

function pintarFranjaAvisos() {
  const franja = document.getElementById('apoyos-por-recibir');
  const porRecibir = Apoyos.apoyos.filter(
    (a) => a.estado === 'enviado' && a.destino_id === App.usuario.sucursal_id
  );
  const pedidosPendientes = soyCentral()
    ? Apoyos.pedidos.filter((p) => p.estado === 'enviado')
    : [];

  if (porRecibir.length > 0) {
    franja.innerHTML = `
      <span><svg class="icono"><use href="#i-celular"/></svg>
        Tienes ${porRecibir.length} apoyo${porRecibir.length > 1 ? 's' : ''} en camino. Cuando llegue la mercancía,
        verifícala con el celular (app del inventario → Apoyos): no entra a tu inventario hasta que se escanee.</span>
      <button class="boton exito" data-accion="ver-apoyo" data-id="${porRecibir[0].id}">Ver apoyo</button>`;
    franja.hidden = false;
  } else if (pedidosPendientes.length > 0) {
    const nombres = [...new Set(pedidosPendientes.map((p) => p.sucursal))].join(', ');
    franja.innerHTML = `
      <span><svg class="icono"><use href="#i-lista"/></svg>
        ${pedidosPendientes.length} pedido${pedidosPendientes.length > 1 ? 's' : ''} esperando apoyo: ${escaparHtml(nombres)}</span>`;
    franja.hidden = false;
  } else {
    franja.hidden = true;
  }
}

// Una tarjeta por cada farmacia para mandarle un apoyo (cualquier farmacia le manda a cualquiera);
// las sucursales además le piden a la central, y todas ven lo que les viene en camino
function pintarFarmacias() {
  const contenedor = document.getElementById('apoyos-farmacias');
  const mia = App.usuario.sucursal_id;
  const porRecibir = Apoyos.apoyos.filter((a) => a.estado === 'enviado' && a.destino_id === mia).length;
  let html = '';
  if (!soyCentral()) {
    const miPedido = Apoyos.pedidos.find((p) => p.sucursal_id === mia && p.estado === 'borrador');
    html += `
      <button class="tarjeta-farmacia" data-accion="pedir">
        <b>Pedir apoyo a la central</b>
        <small>${miPedido
          ? `<span class="con-borrador">Tienes un pedido a medias con ${miPedido.renglones} producto(s)</span>`
          : 'Escanea o busca lo que necesitas y mándalo'}</small>
      </button>`;
  }
  html += App.sucursales
    .filter((s) => s.id !== mia)
    .map((s) => {
      const borrador = Apoyos.apoyos.find((a) => a.origen_id === mia && a.destino_id === s.id && a.estado === 'borrador');
      const pedido = soyCentral() ? Apoyos.pedidos.find((p) => p.sucursal_id === s.id && p.estado === 'enviado') : null;
      return `<button class="tarjeta-farmacia" data-accion="abrir-apoyo" data-id="${s.id}">
          <b>${escaparHtml(s.nombre)}</b>
          <small>${borrador
            ? `<span class="con-borrador">Apoyo a medias: ${borrador.renglones} producto(s)</span>`
            : 'Escanear y armar apoyo'}</small>
          <small>${pedido ? `Pidió ${pedido.renglones} producto(s)` : '&nbsp;'}</small>
        </button>`;
    })
    .join('');
  html += `
      <button class="tarjeta-farmacia" data-accion="recibir-primero" ${porRecibir ? '' : 'disabled'}>
        <b>Apoyos en camino</b>
        <small>${porRecibir ? `${porRecibir} por verificar con el celular` : 'Nada pendiente'}</small>
      </button>`;
  if (soyCentral() && App.usuario.rol === 'admin') {
    html += `<button class="tarjeta-farmacia nueva" data-accion="nueva-farmacia">
           <b>+ Agregar farmacia</b><small>Da de alta una sucursal nueva</small>
         </button>`;
  }
  contenedor.innerHTML = html;
}

// Los apoyos enviados que todavía no se reciben (los que mandé y los que me mandaron)
function pintarEnCamino() {
  const cuerpo = document.getElementById('cuerpo-en-camino');
  if (!cuerpo) return;
  const enCamino = Apoyos.apoyos.filter((a) => a.estado === 'enviado');
  if (enCamino.length === 0) {
    cuerpo.innerHTML = '<tr><td colspan="8" class="vacio">No hay apoyos en camino.</td></tr>';
    return;
  }
  cuerpo.innerHTML = enCamino
    .map((a) => `
      <tr>
        <td class="num">${a.folio}</td>
        <td>${escaparHtml(a.origen)}</td>
        <td>${escaparHtml(a.destino)}${a.destino_id === App.usuario.sucursal_id ? ' <span class="chip enviado">Para ti</span>' : ''}</td>
        <td class="num">${a.renglones}</td>
        <td class="num">${a.piezas}</td>
        <td class="num">${dinero(a.total_costo)}</td>
        <td>${fechaCorta(a.enviado || a.creado)}</td>
        <td style="white-space:nowrap"><button class="boton chico" data-accion="ver-apoyo" data-id="${a.id}">Ver</button></td>
      </tr>`)
    .join('');
}

function pintarHistorialApoyos() {
  const cuerpo = document.getElementById('cuerpo-historial');
  if (!cuerpo) return;
  const historial = Apoyos.apoyos.filter((a) => ['cancelado', 'recibido'].includes(a.estado));

  if (historial.length === 0) {
    cuerpo.innerHTML = '<tr><td colspan="9" class="vacio">No hay historial de apoyos.</td></tr>';
    return;
  }

  cuerpo.innerHTML = historial
    .map((a) => `
      <tr>
        <td class="num">${a.folio}</td>
        <td>${escaparHtml(a.origen)}</td>
        <td>${escaparHtml(a.destino)}</td>
        <td>${chip(a.estado)}</td>
        <td class="num">${a.renglones}</td>
        <td class="num">${a.piezas}</td>
        <td class="num">${dinero(a.total_costo)}</td>
        <td>${fechaCorta(a.enviado || a.recibido || a.cancelado || a.creado)}</td>
        <td style="white-space:nowrap">
          <button class="boton chico" data-accion="ver-apoyo" data-id="${a.id}">Ver</button>
        </td>
      </tr>
    `)
    .join('');
}

function pintarTablaPedidos() {
  const cuerpo = document.getElementById('cuerpo-pedidos');
  if (Apoyos.pedidos.length === 0) {
    cuerpo.innerHTML = `<tr><td colspan="7" class="vacio">${soyCentral()
      ? 'Ninguna farmacia ha mandado pedido.'
      : 'Todavía no has mandado pedidos.'}</td></tr>`;
    return;
  }
  cuerpo.innerHTML = Apoyos.pedidos
    .map((p) => {
      const mio = p.sucursal_id === App.usuario.sucursal_id;
      const etiqueta = p.estado === 'enviado' ? 'Esperando apoyo' : null;
      let acciones = `<button class="boton chico" data-accion="ver-pedido" data-id="${p.id}">Ver</button>`;
      if (mio && (p.estado === 'borrador' || p.estado === 'enviado')) {
        acciones = `<button class="boton chico primario" data-accion="editar-pedido" data-id="${p.id}">${p.estado === 'enviado' ? 'Editar' : 'Continuar'}</button>`;
      } else if (soyCentral() && p.estado === 'enviado') {
        acciones += ` <button class="boton chico exito" data-accion="armar-apoyo"
          data-id="${p.id}" data-sucursal="${p.sucursal_id}">Armar apoyo</button>`;
      } else if (soyCentral() && p.estado === 'surtido' && p.apoyo_id) {
        acciones += ` <button class="boton chico" data-accion="ver-apoyo" data-id="${p.apoyo_id}">Ver apoyo</button>`;
      }
      return `<tr>
        <td class="num">${p.folio}</td>
        <td>${escaparHtml(p.sucursal)}</td>
        <td>${chip(p.estado, etiqueta)}</td>
        <td class="num">${p.renglones}</td>
        <td class="num">${p.piezas}</td>
        <td>${fechaCorta(p.enviado || p.creado)}</td>
        <td style="white-space:nowrap">${acciones}</td>
      </tr>`;
    })
    .join('');
}

// ============================================================
//  Editor de apoyo (escaneo)
// ============================================================
async function abrirApoyoHacia(destinoId, pedidoId = null) {
  const cuerpo = { destino_id: destinoId };
  if (pedidoId) cuerpo.pedido_id = pedidoId;
  pintarApoyo(await api('/api/apoyos', { method: 'POST', body: cuerpo }));
}

async function verApoyo(id) {
  pintarApoyo(await api('/api/apoyos/' + id));
}

function filasApoyo(apoyo, editable) {
  if (apoyo.renglones.length === 0) {
    return '<tr><td colspan="12" class="vacio">Escanea el código de barras del primer producto (o búscalo con F3).</td></tr>';
  }
  const mostrarRecibido = apoyo.estado === 'recibido';
  const conExistencias = apoyo.estado === 'borrador';
  return apoyo.renglones
    .map((r) => {
      const falta = editable && r.usa_inventario && r.cantidad > r.existencia_origen;
      const diferencia = mostrarRecibido && r.cantidad_recibida !== r.cantidad;
      return `<tr data-renglon="${r.id}" class="${falta ? 'sin-existencia' : ''}">
        <td>${escaparHtml(r.codigo_barras || '—')}</td>
        <td>${escaparHtml(r.descripcion)}
          ${falta ? `<br><small class="texto-rojo">Solo hay ${r.existencia_origen} en ${escaparHtml(apoyo.origen)}</small>` : ''}</td>
        <td class="num">${editable
          ? `<input type="number" class="cantidad" step="any" min="0" value="${r.cantidad}" aria-label="Cantidad">`
          : r.cantidad}</td>
        ${mostrarRecibido
          ? `<td class="num ${diferencia ? 'texto-rojo' : 'texto-verde'}">${r.cantidad_recibida ?? 0}</td>`
          : ''}
        ${conExistencias
          ? `<td class="num existencia-ref">${r.usa_inventario ? r.existencia_origen : '—'}</td>
             <td class="num existencia-ref">${r.usa_inventario ? r.existencia_destino : '—'}</td>`
          : ''}
        <td class="num">${dinero(r.precio_costo)}</td>
        <td class="num">${dinero(r.precio_venta)}</td>
        <td class="num">${r.precio_mayoreo != null ? dinero(r.precio_mayoreo) : '—'}</td>
        <td class="num col-importe">${dinero(r.importe)}</td>
        ${editable
          ? `<td><button class="boton-quitar" data-accion="quitar-renglon" data-id="${r.id}" title="Quitar">
               <svg class="icono"><use href="#i-basura"/></svg></button></td>`
          : ''}
      </tr>`;
    })
    .join('');
}

function panelApoyo(apoyo, editable) {
  const soyDestino = apoyo.destino_id === App.usuario.sucursal_id;
  const soyOrigen = apoyo.origen_id === App.usuario.sucursal_id;
  let botones = '';
  if (editable) {
    botones = `
      <button class="boton exito grande" data-accion="enviar-apoyo">
        <svg class="icono"><use href="#i-enviar"/></svg>Enviar a ${escaparHtml(apoyo.destino)}</button>
      <button class="boton primario" data-accion="imprimir-apoyo">
        <svg class="icono"><use href="#i-imprimir"/></svg>Imprimir lista</button>
      ${soyOrigen ? `<button class="boton peligro-suave" data-accion="descartar-apoyo">
        <svg class="icono"><use href="#i-basura"/></svg>Descartar borrador</button>` : ''}`;
  } else {
    botones = `
      ${soyDestino && apoyo.estado === 'enviado'
        ? `<div class="espera-celular">
             <svg class="icono"><use href="#i-celular"/></svg>
             <b>En espera de verificación con el celular</b>
             <span>Cuando llegue la mercancía, abre la app del inventario → <b>Apoyos</b> → este apoyo y escanea
               cada producto. Al terminar, aquí aparece como recibido y entra a tu inventario.</span>
             <small>¿No tienes el celular a la mano? Vincula otro con el botón <b>Celular</b> de arriba.</small>
           </div>`
        : ''}
      ${soyOrigen && apoyo.estado === 'enviado'
        ? `<div class="espera-celular">
             <svg class="icono"><use href="#i-apoyos"/></svg>
             <b>En camino</b>
             <span>${escaparHtml(apoyo.destino)} lo verifica con su celular producto por producto al recibirlo.</span>
           </div>`
        : ''}
      <button class="boton primario" data-accion="imprimir-apoyo">
        <svg class="icono"><use href="#i-imprimir"/></svg>Imprimir</button>
      ${soyDestino && ['borrador', 'enviado'].includes(apoyo.estado)
        ? `<button class="boton peligro-suave" data-accion="cancelar-apoyo">
             ${apoyo.estado === 'enviado' ? 'Cancelar el envío' : 'Cancelar apoyo'}</button>`
        : ''}`;
  }

  const seguimiento = `
    <div class="dato-secundario"><span>Armó</span><b>${escaparHtml(apoyo.creador)}</b></div>
    ${apoyo.enviado ? `<div class="dato-secundario"><span>Envió</span><b>${escaparHtml(apoyo.remitente || '')}</b></div>
      <div class="dato-secundario"><span>Fecha de envío</span><b>${escaparHtml(apoyo.enviado)}</b></div>` : ''}
    ${apoyo.recibido ? `<div class="dato-secundario"><span>Recibió</span><b>${escaparHtml(apoyo.receptor || '')}</b></div>
      <div class="dato-secundario"><span>Fecha de recepción</span><b>${escaparHtml(apoyo.recibido)}</b></div>` : ''}
    ${apoyo.estado === 'recibido' && apoyo.faltantes > 0
      ? `<div class="mensaje-error">Faltaron ${apoyo.faltantes} pieza(s) de lo que se mandó.
         Revísalo con ${escaparHtml(apoyo.destino)}; si aparecen, corrige la existencia desde Productos.</div>`
      : ''}
    ${apoyo.motivo_cancelacion ? `<div class="mensaje-error">Cancelado: ${escaparHtml(apoyo.motivo_cancelacion)}</div>` : ''}`;

  return `
    <div class="etiqueta-total">TOTAL A COSTO</div>
    <div class="total-grande" id="apoyo-total">${dinero(apoyo.total_costo)}</div>
    <div class="dato-secundario"><span>Valor a precio público</span><b>${dinero(apoyo.total_publico)}</b></div>
    <div class="dato-secundario"><span>Productos distintos</span><b>${apoyo.renglones.length}</b></div>
    <div class="dato-secundario"><span>Piezas en total</span><b>${apoyo.piezas}</b></div>
    ${apoyo.estado === 'recibido'
      ? `<div class="dato-secundario"><span>Piezas recibidas</span><b>${apoyo.piezas_recibidas}</b></div>`
      : ''}
    <hr>
    ${editable
      ? `<label style="display:flex;flex-direction:column;gap:4px;font-size:13px;font-weight:600">Nota para la farmacia
           <input type="text" class="entrada" id="apoyo-nota" value="${escaparHtml(apoyo.nota || '')}"
                  placeholder="Ej. van 2 cajas en la bolsa azul"></label>`
      : apoyo.nota ? `<div class="dato-secundario"><span>Nota</span><b>${escaparHtml(apoyo.nota)}</b></div>` : ''}
    ${seguimiento}
    <div class="empuje"></div>
    ${botones}
    <button class="boton" data-accion="volver-inicio">Volver a la lista</button>`;
}

function pintarApoyo(apoyo) {
  Apoyos.actual = apoyo;
  Apoyos.pedidoActual = null;
  const editable = apoyo.estado === 'borrador' && apoyo.origen_id === App.usuario.sucursal_id;
  const mostrarRecibido = apoyo.estado === 'recibido';

  mostrarEditorApoyos(`
    <div class="encabezado-apoyo">
      <button class="boton" data-accion="volver-inicio"><svg class="icono"><use href="#i-atras"/></svg>Volver</button>
      <h2>Apoyo folio ${apoyo.folio}</h2>
      <span class="rumbo">De <b>${escaparHtml(apoyo.origen)}</b> para <b>${escaparHtml(apoyo.destino)}</b></span>
      ${chip(apoyo.estado)}
      ${apoyo.pedido_folio ? `<span class="rumbo">Surte el pedido #${apoyo.pedido_folio} de ${escaparHtml(apoyo.destino)}</span>` : ''}
    </div>
    <div class="zona-apoyo">
      <div class="captura-apoyo">
        ${editable
          ? `<input type="text" id="apoyo-codigo" class="entrada-codigo" autocomplete="off"
                    aria-label="Código del producto"
                    placeholder="Escanea el código de barras del producto…">
             <div class="ayuda-teclas">
               <span><b>Enter</b> Agrega el producto</span>
               <span><b>F3</b> Buscar por nombre</span>
               <span>Escanea pieza por pieza (cada una suma), o escanea una vez y escribe cuántas</span>
             </div>
             ${FRANJA_NO_AGREGADOS}`
          : ''}
        <div class="contenedor-tabla">
          <table class="tabla tabla-apoyo">
            <thead><tr>
              <th>Código</th><th>Descripción</th><th class="num">Cantidad</th>
              ${mostrarRecibido ? '<th class="num">Recibido</th>' : ''}
              ${apoyo.estado === 'borrador'
                ? `<th class="num" title="Existencia de hoy">Hay en<br><small>${escaparHtml(apoyo.origen)}</small></th>
                   <th class="num" title="Existencia de hoy">Hay en<br><small>${escaparHtml(apoyo.destino)}</small></th>`
                : ''}
              <th class="num">Costo</th><th class="num">Público</th><th class="num">Mayoreo</th>
              <th class="num">Importe</th>${editable ? '<th></th>' : ''}
            </tr></thead>
            <tbody id="apoyo-cuerpo">${filasApoyo(apoyo, editable)}</tbody>
          </table>
        </div>
      </div>
      <aside class="panel-apoyo" id="apoyo-panel">${panelApoyo(apoyo, editable)}</aside>
    </div>
  `);

  const codigo = document.getElementById('apoyo-codigo');
  if (codigo) codigo.focus();
  pintarNoAgregados();
  vigilarApoyo(apoyo);
}

// Mientras se ve un apoyo en camino, se revisa cada 15 segundos si ya se verificó con el celular
let revisionApoyo = null;
function vigilarApoyo(apoyo) {
  clearInterval(revisionApoyo);
  revisionApoyo = null;
  if (!apoyo || apoyo.estado !== 'enviado') return;
  revisionApoyo = setInterval(async () => {
    const visible = document.getElementById('seccion-apoyos').classList.contains('activa')
      && Apoyos.actual && Apoyos.actual.id === apoyo.id;
    if (!visible) {
      clearInterval(revisionApoyo);
      revisionApoyo = null;
      return;
    }
    try {
      const fresco = await api('/api/apoyos/' + apoyo.id);
      if (fresco.estado === 'enviado') return;
      pintarApoyo(fresco);
      if (fresco.estado === 'recibido') {
        aviso(`El apoyo folio ${fresco.folio} ya se verificó con el celular${fresco.faltantes > 0 ? `: faltaron ${fresco.faltantes} pieza(s)` : ' y llegó completo'}`,
          fresco.faltantes > 0 ? 'error' : 'exito');
      }
    } catch { /* sin conexión: se intenta otra vez */ }
  }, 15000);
}

// Redibuja solo la tabla y el panel para no perder el foco del escáner
function refrescarApoyo(apoyo, renglonNuevo = null) {
  Apoyos.actual = apoyo;
  const editable = apoyo.estado === 'borrador' && apoyo.origen_id === App.usuario.sucursal_id;
  // Si se está escribiendo la nota justo cuando entra lo escaneado, no se borra
  const nota = document.getElementById('apoyo-nota');
  const escribiendo = nota && nota === document.activeElement ? { valor: nota.value, cursor: nota.selectionStart } : null;
  repintarRenglones('apoyo-cuerpo', filasApoyo(apoyo, editable), renglonNuevo);
  document.getElementById('apoyo-panel').innerHTML = panelApoyo(apoyo, editable);
  const notaNueva = escribiendo && document.getElementById('apoyo-nota');
  if (notaNueva) {
    notaNueva.value = escribiendo.valor;
    notaNueva.focus();
    notaNueva.setSelectionRange(escribiendo.cursor, escribiendo.cursor);
  }
}

// ============================================================
//  Captura con el lector (en el apoyo que se arma y en el pedido que se hace)
// ============================================================
// Cada código que se escanea suma una pieza a su renglón. Los cambios van uno por uno y en orden: el servidor suma
// sobre lo que ya hay, y con dos a la vez se perdería una pieza. Mientras uno va en camino, los códigos repetidos
// se juntan en el siguiente (diez piezas seguidas no son diez vueltas a la central).
const Captura = {
  cola: [], // { documento, codigo o producto_id, cantidad }, { documento, renglon, cantidad } o { documento, quitar }
  trabajo: null, // mientras haya algo por guardar, la promesa de que ya se guardó todo
  noAgregados: [], // lo que no se pudo agregar y todavía no se ve: { documento, nombre, cantidad, motivo }
  fallos: 0,
};

const FRANJA_NO_AGREGADOS = `<div id="captura-no-agregados" class="franja-aviso" hidden>
  <span></span><button type="button" class="boton" data-accion="captura-vista">Entendido</button></div>`;

const entradaCaptura = () => document.getElementById('apoyo-codigo') || document.getElementById('pedido-codigo');
const seccionApoyosVisible = () => document.getElementById('seccion-apoyos').classList.contains('activa');

function documentoAbierto() {
  if (Apoyos.actual) return `/api/apoyos/${Apoyos.actual.id}`;
  return Apoyos.pedidoActual ? `/api/pedidos/${Apoyos.pedidoActual.id}` : null;
}

function refrescarDocumento(documento, renglonNuevo = null) {
  if (Apoyos.actual) refrescarApoyo(documento, renglonNuevo);
  else refrescarPedido(documento, renglonNuevo);
}

const capturarCodigo = (codigo) => guardarEnOrden({ codigo: codigo.trim(), cantidad: 1 });

function guardarEnOrden(cambio) {
  const c = { documento: documentoAbierto(), ...cambio };
  const ultimo = Captura.cola[Captura.cola.length - 1];
  if (c.codigo && ultimo && ultimo.codigo === c.codigo && ultimo.documento === c.documento) ultimo.cantidad += c.cantidad;
  else Captura.cola.push(c);
  if (!Captura.trabajo) Captura.trabajo = guardarCola();
  return Captura.trabajo;
}

async function guardarCola() {
  while (Captura.cola.length) {
    const c = Captura.cola.shift();
    const { documento, error } = await enviarCambio(c).then((d) => ({ documento: d }), (e) => ({ error: e }));
    try {
      if (error) await noSeGuardo(c, error);
      else if (c.documento === documentoAbierto()) mostrarCambio(c, documento);
    } catch (e) {
      console.error(e); // un problema al pintar no deja detenido lo que falta por guardar
    }
  }
  Captura.trabajo = null;
}

function enviarCambio(c) {
  if (c.quitar) return api(`${c.documento}/renglones/${c.quitar}`, { method: 'DELETE' });
  if (c.renglon) return api(`${c.documento}/renglones/${c.renglon}`, { method: 'PUT', body: { cantidad: c.cantidad } });
  const producto = c.codigo ? { codigo_barras: c.codigo } : { producto_id: c.producto_id };
  return api(`${c.documento}/renglones`, { method: 'POST', body: { ...producto, cantidad: c.cantidad } });
}

function mostrarCambio(c, documento) {
  const nuevo = c.codigo || c.producto_id ? documento.renglones.find((r) => r.producto_id === documento.agregado) : null;
  refrescarDocumento(documento, nuevo ? nuevo.id : null);
  if (!nuevo) return;
  aviso(nuevo.cantidad === c.cantidad
    ? `${nuevo.descripcion}: escanea la siguiente pieza, o escribe cuántas son y presiona Enter`
    : `${nuevo.descripcion}: van ${nuevo.cantidad}`);
}

async function noSeGuardo(c, error) {
  Captura.fallos += 1;
  const abierto = () => c.documento === documentoAbierto();
  if (c.codigo && /Producto no encontrado/i.test(error.message) && abierto() && !hayModalAbierto()) return ofrecerAltaProducto(c);
  // Sin conexión, lo que sigue formado tampoco va a entrar: se dice todo junto en lugar de hacer esperar por cada uno
  const perdidos = [c, ...(error.codigo === 'SIN_CONEXION' ? Captura.cola.splice(0) : [])];
  for (const x of perdidos.filter((p) => p.codigo || p.producto_id)) anotarNoAgregado(x, error.message);
  if (c.renglon || c.quitar) aviso(error.message, 'error', 5000);
  // Se vuelve a leer lo que quedó guardado: la pieza pudo entrar aunque la respuesta se haya perdido
  const guardado = abierto() ? await api(c.documento).catch(() => Apoyos.actual || Apoyos.pedidoActual) : null;
  if (guardado && abierto()) refrescarDocumento(guardado);
  pintarNoAgregados();
}

function anotarNoAgregado(c, motivo) {
  const nombre = c.nombre || c.codigo;
  const ya = Captura.noAgregados.find((x) => x.documento === c.documento && x.nombre === nombre && x.motivo === motivo);
  if (ya) ya.cantidad += c.cantidad;
  else Captura.noAgregados.push({ documento: c.documento, nombre, cantidad: c.cantidad, motivo });
}

// Quien escanea va viendo las cajas, no la pantalla: lo que no entró se queda a la vista hasta que lo ve
function pintarNoAgregados() {
  const franja = document.getElementById('captura-no-agregados');
  if (!franja) return;
  const lista = Captura.noAgregados.filter((x) => x.documento === documentoAbierto());
  franja.hidden = lista.length === 0;
  const motivos = [...new Set(lista.map((x) => x.motivo))].map((motivo) => {
    const piezas = lista.filter((x) => x.motivo === motivo).map((x) => `${x.nombre} (${x.cantidad} pieza${x.cantidad === 1 ? '' : 's'})`);
    return `${piezas.join(', ')}: ${motivo}`;
  });
  franja.querySelector('span').textContent = `Sin agregar: ${motivos.join(' · ')} Revisa las cantidades de la lista antes de volver a escanear.`;
}

// Antes de enviar, imprimir o cancelar: que ya esté guardado todo lo que se escaneó. Regresa false si algo no entró
// (primero se ve eso) o si mientras tanto se salió de la lista
async function capturaLista() {
  const abierto = documentoAbierto();
  const { fallos } = Captura;
  while (Captura.trabajo) await Captura.trabajo;
  return Captura.fallos === fallos && documentoAbierto() === abierto;
}

const filaDeCantidad = (campo) => (campo instanceof HTMLInputElement && campo.classList.contains('cantidad')
  ? campo.closest('tr[data-renglon]') : null);
const sinCeros = (codigo) => String(codigo || '').trim().replace(/^0+/, '');

// El lector se usó con el cursor en la cantidad de un renglón (ahí queda después de escanear) o fuera de los campos:
// es otra pieza, no una cantidad. Regresa true si el código ya se atendió.
function escaneoEnTraspaso(leido, destino) {
  const entrada = entradaCaptura();
  if (!entrada || !seccionApoyosVisible()) return false;
  if (destino === entrada && leido.campo === entrada) return false; // lo de siempre: lo atiende el Enter de esa caja
  const fila = filaDeCantidad(destino);
  if (!fila && destino !== entrada && esCampo(destino)) return false; // la nota
  if (leido.campo === entrada) entrada.value = leido.valor; // el cursor se movió a la mitad: ahí quedó un pedazo
  else if (destino === entrada) entrada.value = '';
  let seQueda = false;
  if (fila) {
    // Una cantidad que se acababa de escribir y no se había guardado vale: primero esa y después la pieza
    const antes = filaDeCantidad(leido.campo);
    const escrita = antes && antes.dataset.renglon === fila.dataset.renglon && leido.valor !== leido.campo.defaultValue ? Number(leido.valor) : 0;
    destino.value = destino.defaultValue;
    if (escrita > 0) guardarEnOrden({ renglon: fila.dataset.renglon, cantidad: escrita });
    const renglones = (Apoyos.actual || Apoyos.pedidoActual).renglones;
    seQueda = sinCeros(renglones.find((r) => String(r.id) === fila.dataset.renglon)?.codigo_barras) === sinCeros(leido.texto);
  }
  // Otra pieza del mismo renglón: el cursor sigue en su cantidad, por si ahora se escribe cuántas son
  if (seQueda) destino.select();
  else entrada.focus();
  capturarCodigo(leido.texto);
  return true;
}

// Guarda la cantidad que se escribió en un renglón (una sola vez, aunque avisen el Enter y la salida del campo)
function guardarCantidadEscrita(campo) {
  if (campo.value === campo.defaultValue) return;
  const { value: escrito } = campo;
  campo.value = campo.defaultValue;
  if (/^\d{8,}$/.test(escrito)) return capturarCodigo(escrito); // ocho dígitos o más no es una cantidad: es un código
  const cantidad = Number(escrito);
  if (!(cantidad > 0)) return aviso('La cantidad debe ser mayor a cero', 'error');
  campo.defaultValue = escrito;
  campo.value = escrito;
  guardarEnOrden({ renglon: filaDeCantidad(campo).dataset.renglon, cantidad });
}

// Vuelve a pintar los renglones sin quitarle el cursor a quien sigue escaneando o escribiendo
function repintarRenglones(idCuerpo, html, renglonNuevo) {
  const cuerpo = document.getElementById(idCuerpo);
  const campo = document.activeElement;
  const fila = cuerpo.contains(campo) ? filaDeCantidad(campo)?.dataset.renglon : null;
  const escrita = fila && campo.value !== campo.defaultValue ? campo.value : null;
  if (fila) campo.value = campo.defaultValue; // al quitar la casilla de la pantalla no cuenta como cantidad nueva
  cuerpo.innerHTML = html;
  const casilla = (id) => cuerpo.querySelector(`tr[data-renglon="${id}"] input.cantidad`);
  const nueva = renglonNuevo ? casilla(renglonNuevo) : null;
  nueva?.closest('tr').classList.add('recien-agregado');
  const entrada = entradaCaptura();
  if (!entrada || !seccionApoyosVisible() || hayModalAbierto()) return;
  const misma = fila ? casilla(fila) : null;
  if (misma && escrita !== null) { // va a la mitad de una cantidad (o de un código): sigue donde iba
    misma.focus();
    misma.value = escrita;
    return;
  }
  const enOtraCosa = Captura.cola.length > 0 || (campo === entrada && entrada.value !== '') || (esCampo(campo) && campo !== entrada && !fila);
  const siguiente = nueva && !enOtraCosa ? nueva : misma || (fila ? entrada : null);
  if (!siguiente) return;
  siguiente.focus();
  siguiente.select();
}

// El código no está en el catálogo: se ofrece darlo de alta sin salir del apoyo
function ofrecerAltaProducto(captura) {
  const { codigo } = captura;
  // Si se sigue escaneando con este aviso enfrente, esa pieza entra y el código desconocido queda anotado en la lista
  const seguirEscaneando = (modal) => {
    modal.alEscanear = (leido) => {
      cerrarModal();
      if (leido.campo === entradaCaptura()) leido.campo.value = leido.valor; // el aviso salió a la mitad del código
      anotarNoAgregado(captura, 'no está en el catálogo.');
      pintarNoAgregados();
      capturarCodigo(leido.texto);
      return true;
    };
  };
  // Solo la central da de alta productos (ahí se fijan los precios de todas las sucursales)
  if (!(App.usuario.rol === 'admin' && App.usuario.es_central === 1)) {
    seguirEscaneando(abrirModal(`
      <h3>Ese código no está en el catálogo</h3>
      <p>El código <b>${escaparHtml(codigo)}</b> no existe todavía. Pide a la farmacia central que lo dé de alta;
         después podrás escanearlo.</p>
      <div class="pie"><button class="boton" onclick="cerrarModal()">Entendido</button></div>`));
    return;
  }
  const modal = abrirModal(`
    <h3>Ese código no está en el catálogo</h3>
    <p>El código <b>${escaparHtml(codigo)}</b> no existe todavía. Si lo das de alta ahora,
       podrás escanearlo otra vez para agregarlo al apoyo.</p>
    <div class="pie">
      <button class="boton" onclick="cerrarModal()">Cerrar</button>
      <button class="boton exito" id="alta-producto">Dar de alta el producto</button>
    </div>`);
  seguirEscaneando(modal);
  modal.querySelector('#alta-producto').addEventListener('click', () => {
    formularioProducto({ codigo_barras: codigo });
  });
}

// Con la pregunta de enviar enfrente, el Enter del lector no la contesta ni se pierde la pieza sin avisar
function noEscanearAqui(modal) {
  modal.alEscanear = () => {
    aviso('Esa pieza no se agregó: cierra esta ventana y vuelve a escanearla', 'error', 5000);
    return true;
  };
}

// Buscar por nombre (F3): para el apoyo que se arma o para el pedido de una sucursal a la central
async function buscarProductoParaApoyo(para = 'apoyo') {
  const esPedido = para === 'pedido';
  const modal = abrirModal(`
    <h3>${esPedido ? 'Buscar producto para pedir' : 'Buscar producto'}</h3>
    <input type="text" id="ba-texto" class="entrada" placeholder="Escribe parte del nombre o del código…" autocomplete="off">
    <div class="resultados-busqueda">
      <table class="tabla">
        <thead><tr><th>Código</th><th>Descripción</th><th class="num">Existencia aquí</th>
          <th class="num">${esPedido ? 'Hay en la central' : 'Costo'}</th></tr></thead>
        <tbody id="ba-cuerpo"></tbody>
      </table>
    </div>
    <div class="pie"><small>Enter agrega el primero de la lista</small><button class="boton" onclick="cerrarModal()">Cerrar (Esc)</button></div>`);

  const cuerpo = modal.querySelector('#ba-cuerpo');
  const enCentral = (p) => (p.existencias || []).find((x) => x.es_central)?.existencia ?? 0;
  let encontrados = [];
  async function buscar() {
    const q = modal.querySelector('#ba-texto').value.trim();
    if (q.length < 2) { cuerpo.innerHTML = ''; encontrados = []; return; }
    encontrados = await api('/api/productos/buscar?q=' + encodeURIComponent(q));
    cuerpo.innerHTML = encontrados
      .map((p) => `<tr data-id="${p.id}">
        <td>${escaparHtml(p.codigo_barras || '')}</td>
        <td>${escaparHtml(p.descripcion)}</td>
        <td class="num">${p.usa_inventario ? p.existencia_local : '—'}</td>
        <td class="num">${esPedido ? (p.usa_inventario ? enCentral(p) : '—') : dinero(p.precio_costo)}</td>
      </tr>`)
      .join('') || '<tr><td colspan="4" class="vacio">Sin resultados</td></tr>';
  }
  function elegir(producto) {
    if (!producto) return;
    cerrarModal();
    guardarEnOrden({ producto_id: producto.id, nombre: producto.descripcion, cantidad: 1 });
  }
  let temporizador = null;
  modal.querySelector('#ba-texto').addEventListener('input', () => {
    clearTimeout(temporizador);
    temporizador = setTimeout(buscar, 250);
  });
  modal.querySelector('#ba-texto').addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    clearTimeout(temporizador);
    await buscar();
    elegir(encontrados[0]);
  });
  cuerpo.addEventListener('click', (e) => {
    const fila = e.target.closest('tr[data-id]');
    if (fila) elegir(encontrados.find((p) => p.id === Number(fila.dataset.id)));
  });
}

async function guardarNotaApoyo() {
  const entrada = document.getElementById('apoyo-nota');
  if (!entrada || !Apoyos.actual || Apoyos.actual.estado !== 'borrador') return;
  if ((Apoyos.actual.nota || '') === entrada.value.trim()) return;
  const { id } = Apoyos.actual;
  while (Captura.trabajo) await Captura.trabajo; // en orden con lo escaneado
  const guardado = await api('/api/apoyos/' + id, {
    method: 'PUT',
    body: { nota: entrada.value },
  });
  if (Apoyos.actual && Apoyos.actual.id === id) Apoyos.actual = guardado;
}

// ---------- Enviar ----------
async function confirmarEnvioApoyo() {
  if (!await capturaLista()) return;
  const apoyo = Apoyos.actual;
  if (apoyo.renglones.length === 0) return aviso('El apoyo no tiene productos', 'error');
  const modal = abrirModal(`
    <h3>Enviar apoyo a ${escaparHtml(apoyo.destino)}</h3>
    <p>Se van a mandar <b>${apoyo.piezas} pieza(s)</b> de <b>${apoyo.renglones.length} producto(s)</b>
       por un costo de <b>${dinero(apoyo.total_costo)}</b>.</p>
    <p>Al enviarlo, la mercancía <b>sale del inventario de ${escaparHtml(apoyo.origen)}</b> y le aparece a
       ${escaparHtml(apoyo.destino)} como pendiente de recibir. Ya no podrás modificar la lista.</p>
    <div id="envio-error" class="mensaje-error" hidden></div>
    <div class="pie">
      <button class="boton" onclick="cerrarModal()">Cancelar</button>
      <button class="boton primario" id="envio-solo">Enviar</button>
      <button class="boton exito grande" id="envio-imprimir">
        <svg class="icono"><use href="#i-imprimir"/></svg>Enviar e imprimir</button>
    </div>`);

  async function enviar(imprimir) {
    const errorEl = modal.querySelector('#envio-error');
    errorEl.hidden = true;
    try {
      await guardarNotaApoyo();
      const enviado = await api(`/api/apoyos/${apoyo.id}/enviar`, { method: 'POST' });
      cerrarModal();
      aviso(`Apoyo folio ${enviado.folio} enviado a ${enviado.destino}`, 'exito');
      pintarApoyo(enviado);
      if (imprimir) imprimirApoyo(enviado);
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
    }
  }
  noEscanearAqui(modal);
  modal.querySelector('#envio-solo').addEventListener('click', () => enviar(false));
  modal.querySelector('#envio-imprimir').addEventListener('click', () => enviar(true));
}

function cancelarApoyo() {
  const apoyo = Apoyos.actual;
  const yaEnviado = apoyo.estado === 'enviado';
  const modal = abrirModal(`
    <h3>Cancelar el apoyo folio ${apoyo.folio}</h3>
    <p>${yaEnviado
      ? `Este apoyo ya se había enviado. Al cancelarlo, las ${apoyo.piezas} pieza(s) <b>regresan al
         inventario de ${escaparHtml(apoyo.origen)}</b> y ${escaparHtml(apoyo.destino)} ya no podrá recibirlo.`
      : 'Se borrará esta lista. Todavía no ha movido inventario.'}</p>
    ${yaEnviado ? '<label>Motivo <input type="text" id="cancel-motivo" placeholder="Ej. no salió el reparto"></label>' : ''}
    <div id="cancel-error" class="mensaje-error" hidden></div>
    <div class="pie">
      <button class="boton" onclick="cerrarModal()">No cancelar</button>
      <button class="boton peligro" id="cancel-confirmar">Sí, cancelar el apoyo</button>
    </div>`);
  modal.querySelector('#cancel-confirmar').addEventListener('click', async () => {
    const errorEl = modal.querySelector('#cancel-error');
    errorEl.hidden = true;
    try {
      await api(`/api/apoyos/${apoyo.id}/cancelar`, {
        method: 'POST',
        body: { motivo: modal.querySelector('#cancel-motivo')?.value || '' },
      });
      cerrarModal();
      aviso('Apoyo cancelado');
      mostrarInicioApoyos();
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
    }
  });
}

// La farmacia que armó el borrador lo descarta mientras no lo envía (no mueve inventario)
async function descartarApoyo() {
  await capturaLista();
  const apoyo = Apoyos.actual;
  if (!apoyo) return;
  const confirmado = await confirmar({
    titulo: `Descartar el borrador folio ${apoyo.folio}`,
    mensaje: `Se borrará la lista para ${apoyo.destino}. Todavía no ha movido inventario${apoyo.pedido_folio ? ` y el pedido #${apoyo.pedido_folio} seguirá pendiente de surtir` : ''}.`,
    boton: 'Descartar borrador',
    peligro: true,
  });
  if (!confirmado) return;
  try {
    await api(`/api/apoyos/${apoyo.id}/cancelar`, { method: 'POST', body: {} });
    aviso('Borrador descartado');
    mostrarInicioApoyos();
  } catch (err) {
    aviso(err.message, 'error');
  }
}

// ============================================================
//  Pedidos (lo que la sucursal le solicita a la central)
// ============================================================
async function abrirPedido(id = null) {
  const pedido = id ? await api('/api/pedidos/' + id) : await api('/api/pedidos', { method: 'POST' });
  pintarPedido(pedido);
}

const pedidoConExistencias = (pedido) => pedido.estado === 'borrador' || pedido.estado === 'enviado';

function filasPedido(pedido, editable) {
  if (pedido.renglones.length === 0) {
    return '<tr><td colspan="7" class="vacio">Escanea o busca (F3) los productos que quieres pedir, o usa Sugerencias.</td></tr>';
  }
  const conExistencias = pedidoConExistencias(pedido);
  return pedido.renglones
    .map((r) => `<tr data-renglon="${r.id}">
      <td>${escaparHtml(r.codigo_barras || '—')}</td>
      <td>${escaparHtml(r.descripcion)}</td>
      <td class="num">${editable
        ? `<input type="number" class="cantidad" step="any" min="0" value="${r.cantidad}" aria-label="Cantidad">`
        : r.cantidad}</td>
      ${conExistencias
        ? `<td class="num existencia-ref">${r.existencia_sucursal ?? '—'}</td>
           <td class="num existencia-ref">${r.existencia_central ?? '—'}</td>`
        : ''}
      <td class="num ${r.cantidad_surtida >= r.cantidad ? 'texto-verde' : ''}">${r.cantidad_surtida}</td>
      ${editable
        ? `<td><button class="boton-quitar" data-accion="quitar-renglon-pedido" data-id="${r.id}" title="Quitar">
             <svg class="icono"><use href="#i-basura"/></svg></button></td>`
        : '<td></td>'}
    </tr>`)
    .join('');
}

function pintarPedido(pedido) {
  Apoyos.pedidoActual = pedido;
  Apoyos.actual = null;
  const editable = (pedido.estado === 'borrador' || pedido.estado === 'enviado') && pedido.sucursal_id === App.usuario.sucursal_id;

  mostrarEditorApoyos(`
    <div class="encabezado-apoyo">
      <button class="boton" data-accion="volver-inicio"><svg class="icono"><use href="#i-atras"/></svg>Volver</button>
      <h2>Pedido folio ${pedido.folio}</h2>
      <span class="rumbo">De <b>${escaparHtml(pedido.sucursal)}</b> para la central</span>
      ${chip(pedido.estado, pedido.estado === 'enviado' ? 'Esperando apoyo' : null)}
    </div>
    <div class="zona-apoyo">
      <div class="captura-apoyo">
        ${editable
          ? `<input type="text" id="pedido-codigo" class="entrada-codigo" autocomplete="off"
                    aria-label="Código del producto"
                    placeholder="Escanea los productos que quieres pedir…">
             <div class="ayuda-teclas">
               <span><b>Enter</b> Agrega el producto</span>
               <span><b>F3</b> Buscar por nombre</span>
               <span>Cada vez que escaneas suma una pieza; también puedes escribir cuántas</span>
               <span>Lo que tienes en cero o bajo mínimo: <b>Sugerencias</b></span>
             </div>
             ${FRANJA_NO_AGREGADOS}`
          : ''}
        <div class="contenedor-tabla">
          <table class="tabla tabla-apoyo">
            <thead><tr>
              <th>Código</th><th>Descripción</th><th class="num">Pedido</th>
              ${pedidoConExistencias(pedido)
                ? `<th class="num" title="Existencia de hoy">Hay en<br><small>${escaparHtml(pedido.sucursal)}</small></th>
                   <th class="num" title="Existencia de hoy">Hay en<br><small>${escaparHtml(pedido.central || 'la central')}</small></th>`
                : ''}
              <th class="num">Ya surtido</th><th></th>
            </tr></thead>
            <tbody id="pedido-cuerpo">${filasPedido(pedido, editable)}</tbody>
          </table>
        </div>
      </div>
      <aside class="panel-apoyo" id="pedido-panel">
        <div class="etiqueta-total">PIEZAS PEDIDAS</div>
        <div class="total-grande" id="pedido-piezas">${pedido.piezas}</div>
        <div class="dato-secundario"><span>Productos distintos</span><b id="pedido-productos">${pedido.renglones.length}</b></div>
        <div class="dato-secundario"><span>Lo armó</span><b>${escaparHtml(pedido.creador)}</b></div>
        ${pedido.enviado ? `<div class="dato-secundario"><span>Enviado</span><b>${escaparHtml(pedido.enviado)}</b></div>` : ''}
        <hr>
        ${editable
          ? `<button class="boton primario" data-accion="buscar-pedido">
               <svg class="icono"><use href="#i-buscar"/></svg>Buscar producto (F3)</button>
             <button class="boton advertencia" data-accion="sugerencias">
               <svg class="icono"><use href="#i-alerta"/></svg>Sugerencias (lo que está en cero)</button>
             <label style="display:flex;flex-direction:column;gap:4px;font-size:13px;font-weight:600">Nota
               <input type="text" class="entrada" id="pedido-nota" value="${escaparHtml(pedido.nota || '')}"
                      placeholder="Ej. lo del turno de la noche"></label>`
          : pedido.nota ? `<div class="dato-secundario"><span>Nota</span><b>${escaparHtml(pedido.nota)}</b></div>` : ''}
        <div class="empuje"></div>
        ${editable
          ? `<button class="boton exito grande" data-accion="enviar-pedido" ${pedido.estado === 'enviado' ? 'title="El pedido ya se había enviado; solo se actualizan cantidades y nota"' : ''}>
               <svg class="icono"><use href="#i-enviar"/></svg>${pedido.estado === 'enviado' ? 'Actualizar pedido' : 'Mandar pedido a la central'}</button>
             <button class="boton peligro-suave" data-accion="cancelar-pedido">
               <svg class="icono"><use href="#i-x"/></svg>Cancelar pedido</button>`
          : ''}
        <button class="boton primario" data-accion="imprimir-pedido">
          <svg class="icono"><use href="#i-imprimir"/></svg>Imprimir</button>
        <button class="boton" data-accion="volver-inicio">Volver a la lista</button>
      </aside>
    </div>`);

  const codigo = document.getElementById('pedido-codigo');
  if (codigo) codigo.focus();
  pintarNoAgregados();
}

function refrescarPedido(pedido, renglonNuevo = null) {
  Apoyos.pedidoActual = pedido;
  const editable = (pedido.estado === 'borrador' || pedido.estado === 'enviado') && pedido.sucursal_id === App.usuario.sucursal_id;
  repintarRenglones('pedido-cuerpo', filasPedido(pedido, editable), renglonNuevo);
  document.getElementById('pedido-piezas').textContent = pedido.piezas;
  document.getElementById('pedido-productos').textContent = pedido.renglones.length;
}

async function mostrarSugerencias() {
  const filas = await api('/api/pedidos/sugerencias');
  const modal = abrirModal(`
    <h3>Lo que conviene pedir</h3>
    <p>Productos que están en cero o por debajo de su mínimo en ${escaparHtml(App.usuario.sucursal)},
       con lo que se vendió en los últimos 7 días.</p>
    ${filas.length === 0
      ? '<p class="vacio">No hay nada en cero ni bajo mínimo. 👍</p>'
      : `<div class="contenedor-tabla" style="max-height:46vh;overflow-y:auto">
          <table class="tabla">
            <thead><tr><th><input type="checkbox" id="sug-todos" aria-label="Seleccionar todos"></th>
              <th>Descripción</th><th class="num">Tengo</th><th class="num">Vendí (7 días)</th><th class="num">Pedir</th></tr></thead>
            <tbody>
              ${filas.map((f) => `<tr>
                <td><input type="checkbox" class="sug-marca" data-id="${f.producto_id}"
                     ${f.existencia <= 0 ? 'checked' : ''} aria-label="Incluir"></td>
                <td>${escaparHtml(f.descripcion)}</td>
                <td class="num ${f.existencia <= 0 ? 'texto-rojo' : ''}">${f.existencia}</td>
                <td class="num">${f.vendidos_semana}</td>
                <td class="num"><input type="number" class="sug-cantidad" step="any" min="0"
                     value="${f.cantidad_sugerida}" style="width:80px;text-align:center" aria-label="Cantidad"></td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>`}
    <div id="sug-error" class="mensaje-error" hidden></div>
    <div class="pie">
      <button class="boton" onclick="cerrarModal()">Cerrar</button>
      ${filas.length ? '<button class="boton exito" id="sug-agregar">Agregar los marcados</button>' : ''}
    </div>`);
  modal.classList.add('grande');

  modal.querySelector('#sug-todos')?.addEventListener('change', (e) => {
    modal.querySelectorAll('.sug-marca').forEach((c) => { c.checked = e.target.checked; });
  });

  modal.querySelector('#sug-agregar')?.addEventListener('click', async () => {
    const errorEl = modal.querySelector('#sug-error');
    errorEl.hidden = true;
    const elegidos = [...modal.querySelectorAll('.sug-marca')]
      .filter((c) => c.checked)
      .map((c) => ({
        producto_id: Number(c.dataset.id),
        cantidad: Number(c.closest('tr').querySelector('.sug-cantidad').value) || 0,
      }))
      .filter((r) => r.cantidad > 0);
    if (elegidos.length === 0) {
      errorEl.textContent = 'No marcaste ningún producto con cantidad';
      errorEl.hidden = false;
      return;
    }
    await capturaLista();
    let pedido = Apoyos.pedidoActual;
    for (const renglon of elegidos) {
      pedido = await api(`/api/pedidos/${pedido.id}/renglones`, { method: 'POST', body: renglon });
    }
    cerrarModal();
    refrescarPedido(pedido);
    aviso(`${elegidos.length} producto(s) agregados al pedido`, 'exito');
  });
}

async function cancelarPedido() {
  await capturaLista();
  const pedido = Apoyos.pedidoActual;
  if (!pedido) return;
  const modal = abrirModal(`
    <h3>Cancelar el pedido folio ${pedido.folio}</h3>
    <p>Se va a cancelar este pedido. La central dejará de surtirlo y ya no se podrá recibir en apoyo.</p>
    <div id="pedido-cancel-error" class="mensaje-error" hidden></div>
    <div class="pie">
      <button class="boton" onclick="cerrarModal()">No cancelar</button>
      <button class="boton peligro" id="pedido-cancel-confirmar">Sí, cancelar</button>
    </div>`);

  modal.querySelector('#pedido-cancel-confirmar').addEventListener('click', async () => {
    const errorEl = modal.querySelector('#pedido-cancel-error');
    errorEl.hidden = true;
    try {
      await api(`/api/pedidos/${pedido.id}/cancelar`, { method: 'POST' });
      cerrarModal();
      aviso('Pedido cancelado', 'exito');
      mostrarInicioApoyos();
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
    }
  });
}

async function enviarPedido() {
  if (!await capturaLista()) return;
  const pedido = Apoyos.pedidoActual;
  if (pedido.renglones.length === 0) return aviso('El pedido no tiene productos', 'error');
  const nota = document.getElementById('pedido-nota')?.value || '';
  const modal = abrirModal(`
    <h3>${pedido.estado === 'enviado' ? 'Actualizar pedido' : 'Mandar el pedido a la central'}</h3>
    <p>Se van a pedir <b>${pedido.piezas} pieza(s)</b> de <b>${pedido.renglones.length} producto(s)</b>.
       ${pedido.estado === 'enviado'
         ? 'Los cambios se guardan para que la central los tome en el siguiente surtido.'
         : 'La central lo verá al momento y armará el apoyo desde este mismo pedido.'}</p>
    <div id="pedido-error" class="mensaje-error" hidden></div>
    <div class="pie">
      <button class="boton" onclick="cerrarModal()">Todavía no</button>
      <button class="boton exito grande" id="pedido-confirmar">${pedido.estado === 'enviado' ? 'Guardar cambios' : 'Mandar pedido'}</button>
    </div>`);
  noEscanearAqui(modal);
  modal.querySelector('#pedido-confirmar').addEventListener('click', async () => {
    const errorEl = modal.querySelector('#pedido-error');
    errorEl.hidden = true;
    try {
      const enviado = await api(`/api/pedidos/${pedido.id}/enviar`, { method: 'POST', body: { nota } });
      cerrarModal();
      aviso(pedido.estado === 'enviado' ? 'Pedido actualizado' : 'Pedido enviado a la central', 'exito');
      pintarPedido(enviado);
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
    }
  });
}

// ============================================================
//  Impresión (hoja normal, no ticket)
// ============================================================
function imprimirDocumento(html) {
  Impresion.documento(html);
}

function imprimirApoyo(apoyo) {
  const mostrarRecibido = apoyo.estado === 'recibido';
  imprimirDocumento(`
    <div class="doc-encabezado">
      <div>
        <h2>APOYO DE MERCANCÍA</h2>
        <div class="doc-datos">
          <b>Folio ${apoyo.folio}</b> — ${ETIQUETA_ESTADO[apoyo.estado] || apoyo.estado}<br>
          Manda: <b>${escaparHtml(apoyo.origen)}</b><br>
          Recibe: <b>${escaparHtml(apoyo.destino)}</b>
          ${apoyo.pedido_folio ? `<br>Surte el pedido #${apoyo.pedido_folio}` : ''}
        </div>
      </div>
      <div class="doc-datos" style="text-align:right">
        Armó: ${escaparHtml(apoyo.creador)}<br>
        ${apoyo.enviado ? `Enviado: ${escaparHtml(apoyo.enviado)}<br>` : `Impreso: ${new Date().toLocaleString('es-MX')}<br>`}
        ${apoyo.recibido ? `Recibido: ${escaparHtml(apoyo.recibido)} por ${escaparHtml(apoyo.receptor || '')}` : ''}
      </div>
    </div>
    <table>
      <thead><tr>
        <th>#</th><th>Código de barras</th><th>Descripción</th><th class="num">Cant.</th>
        ${mostrarRecibido ? '<th class="num">Recibido</th>' : ''}
        <th class="num">Costo</th><th class="num">Público</th><th class="num">Mayoreo</th><th class="num">Total</th>
      </tr></thead>
      <tbody>
        ${apoyo.renglones
          .map((r, i) => `<tr>
            <td>${i + 1}</td>
            <td>${escaparHtml(r.codigo_barras || '')}</td>
            <td>${escaparHtml(r.descripcion)}</td>
            <td class="num">${r.cantidad}</td>
            ${mostrarRecibido ? `<td class="num">${r.cantidad_recibida ?? 0}</td>` : ''}
            <td class="num">${dinero(r.precio_costo)}</td>
            <td class="num">${dinero(r.precio_venta)}</td>
            <td class="num">${r.precio_mayoreo != null ? dinero(r.precio_mayoreo) : ''}</td>
            <td class="num">${dinero(r.importe)}</td>
          </tr>`)
          .join('')}
      </tbody>
      <tfoot>
        <tr>
          <td colspan="3">TOTALES — ${apoyo.renglones.length} producto(s)</td>
          <td class="num">${apoyo.piezas}</td>
          ${mostrarRecibido ? `<td class="num">${apoyo.piezas_recibidas}</td>` : ''}
          <td colspan="2"></td>
          <td class="num">Costo</td>
          <td class="num">${dinero(apoyo.total_costo)}</td>
        </tr>
      </tfoot>
    </table>
    ${apoyo.nota ? `<p style="margin-top:8px;font-size:11px"><b>Nota:</b> ${escaparHtml(apoyo.nota)}</p>` : ''}
    <p style="margin-top:6px;font-size:11px">Valor a precio público: <b>${dinero(apoyo.total_publico)}</b></p>
    <div class="doc-firmas">
      <div>Entregó — ${escaparHtml(apoyo.origen)}</div>
      <div>Recibió — ${escaparHtml(apoyo.destino)}</div>
    </div>`);
}

function imprimirPedido(pedido) {
  imprimirDocumento(`
    <div class="doc-encabezado">
      <div>
        <h2>PEDIDO DE APOYO</h2>
        <div class="doc-datos">
          <b>Folio ${pedido.folio}</b> — ${ETIQUETA_ESTADO[pedido.estado] || pedido.estado}<br>
          Pide: <b>${escaparHtml(pedido.sucursal)}</b>
        </div>
      </div>
      <div class="doc-datos" style="text-align:right">
        Lo armó: ${escaparHtml(pedido.creador)}<br>
        ${pedido.enviado ? `Enviado: ${escaparHtml(pedido.enviado)}` : `Impreso: ${new Date().toLocaleString('es-MX')}`}
      </div>
    </div>
    <table>
      <thead><tr><th>#</th><th>Código de barras</th><th>Descripción</th>
        <th class="num">Pedido</th><th class="num">Surtido</th></tr></thead>
      <tbody>
        ${pedido.renglones
          .map((r, i) => `<tr>
            <td>${i + 1}</td>
            <td>${escaparHtml(r.codigo_barras || '')}</td>
            <td>${escaparHtml(r.descripcion)}</td>
            <td class="num">${r.cantidad}</td>
            <td class="num">${r.cantidad_surtida}</td>
          </tr>`)
          .join('')}
      </tbody>
      <tfoot><tr><td colspan="3">TOTAL — ${pedido.renglones.length} producto(s)</td>
        <td class="num">${pedido.piezas}</td><td></td></tr></tfoot>
    </table>
    ${pedido.nota ? `<p style="margin-top:8px;font-size:11px"><b>Nota:</b> ${escaparHtml(pedido.nota)}</p>` : ''}`);
}

// ============================================================
//  Avisos en la pestaña
// ============================================================
async function revisarPendientes() {
  try {
    const { por_recibir: porRecibir, pedidos_por_surtir: pedidos } = await api('/api/apoyos/pendientes');
    const globo = document.getElementById('aviso-apoyos');
    const total = porRecibir + pedidos;
    globo.textContent = total;
    globo.hidden = total === 0;
    globo.title = porRecibir
      ? `${porRecibir} apoyo(s) por recibir`
      : `${pedidos} pedido(s) por surtir`;
  } catch { /* sin sesión o sin red: no molestar */ }
}

// ============================================================
//  Eventos
// ============================================================
document.getElementById('apoyos-farmacias').addEventListener('click', (e) => {
  const tarjeta = e.target.closest('button[data-accion]');
  if (!tarjeta) return;
  const accion = tarjeta.dataset.accion;
  if (accion === 'abrir-apoyo') abrirApoyoHacia(Number(tarjeta.dataset.id));
  if (accion === 'pedir') abrirPedido();
  if (accion === 'nueva-farmacia') formularioSucursal({}, cargarApoyosInicio);
  if (accion === 'recibir-primero') {
    const pendiente = Apoyos.apoyos.find(
      (a) => a.estado === 'enviado' && a.destino_id === App.usuario.sucursal_id
    );
    if (pendiente) verApoyo(pendiente.id);
  }
});

document.getElementById('apoyos-inicio').addEventListener('click', (e) => {
  const boton = e.target.closest('button[data-accion]');
  if (!boton || boton.closest('#apoyos-farmacias')) return;
  const id = Number(boton.dataset.id);
  switch (boton.dataset.accion) {
    case 'reintentar': cargarApoyosInicio(); break;
    case 'ver-apoyo': verApoyo(id); break;
    case 'ver-pedido':
    case 'editar-pedido': abrirPedido(id); break;
    case 'armar-apoyo': abrirApoyoHacia(Number(boton.dataset.sucursal), id); break;
  }
});

// Un solo manejador para el editor: su contenido se redibuja constantemente
document.getElementById('apoyos-editor').addEventListener('click', (e) => {
  const boton = e.target.closest('button[data-accion]');
  if (!boton) return;
  switch (boton.dataset.accion) {
    case 'volver-inicio': mostrarInicioApoyos(); break;
    case 'enviar-apoyo': confirmarEnvioApoyo(); break;
    case 'cancelar-apoyo': cancelarApoyo(); break;
    case 'descartar-apoyo': descartarApoyo(); break;
    case 'cancelar-pedido': cancelarPedido(); break;
    case 'imprimir-apoyo': capturaLista().then((bien) => { if (bien) imprimirApoyo(Apoyos.actual); }); break;
    case 'captura-vista':
      Captura.noAgregados = Captura.noAgregados.filter((x) => x.documento !== documentoAbierto());
      pintarNoAgregados();
      entradaCaptura()?.focus();
      break;
    case 'buscar-pedido': buscarProductoParaApoyo('pedido'); break;
    case 'quitar-renglon':
    case 'quitar-renglon-pedido':
      guardarEnOrden({ quitar: boton.dataset.id });
      break;
    case 'enviar-pedido': enviarPedido(); break;
    case 'sugerencias': mostrarSugerencias(); break;
    case 'imprimir-pedido': capturaLista().then((bien) => { if (bien) imprimirPedido(Apoyos.pedidoActual); }); break;
  }
});

document.getElementById('apoyos-editor').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  if (e.target === entradaCaptura()) {
    e.preventDefault();
    const codigo = e.target.value.trim();
    e.target.value = '';
    if (codigo) capturarCodigo(codigo);
  } else if (filaDeCantidad(e.target)) {
    e.preventDefault();
    guardarCantidadEscrita(e.target);
    entradaCaptura()?.focus();
  }
});

// La cantidad también se guarda al cambiarla con las flechas o al salir de ella; la nota, al salir del campo
document.getElementById('apoyos-editor').addEventListener('change', (e) => {
  if (filaDeCantidad(e.target)) guardarCantidadEscrita(e.target);
});
document.getElementById('apoyos-editor').addEventListener('focusout', (e) => {
  if (filaDeCantidad(e.target)) guardarCantidadEscrita(e.target);
  if (e.target.id === 'apoyo-nota') guardarNotaApoyo().catch((err) => aviso(err.message, 'error'));
});

// F3 busca por nombre (en el apoyo que se arma o en el pedido que se hace)
document.addEventListener('keydown', (e) => {
  if (e.key !== 'F3' || hayModalAbierto()) return;
  if (!document.getElementById('seccion-apoyos').classList.contains('activa')) return;
  if (Apoyos.actual && Apoyos.actual.estado === 'borrador') {
    e.preventDefault();
    buscarProductoParaApoyo('apoyo');
  } else if (document.getElementById('pedido-codigo')) {
    e.preventDefault();
    buscarProductoParaApoyo('pedido');
  }
});

document.getElementById('boton-pedir-apoyo').addEventListener('click', () => abrirPedido());
document.getElementById('boton-refrescar-apoyos').addEventListener('click', mostrarInicioApoyos);
document.querySelectorAll('[data-vista-apoyos]').forEach((boton) => {
  boton.addEventListener('click', () => cambiarVistaApoyos(boton.dataset.vistaApoyos));
});

App.alMostrarSeccion.apoyos = () => {
  if (Apoyos.actual) vigilarApoyo(Apoyos.actual);
  if (Apoyos.actual || Apoyos.pedidoActual) return; // no interrumpir una captura a medias
  mostrarInicioApoyos();
};

// Avisar de apoyos nuevos sin tener que entrar a la pestaña
document.addEventListener('app:listo', () => {
  revisarPendientes();
  setInterval(revisarPendientes, 45000);
});
