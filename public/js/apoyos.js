// Apoyos entre farmacias.
// Cualquier farmacia le pide a otra (casi siempre las sucursales a la central) y lo que pide se junta como pendiente.
// La que surte arma el apoyo con lo pendiente (va lo que pidió hasta lo que hay; cuánto se manda se puede cambiar) o
// escaneando, y lo envía; lo que no va se queda pendiente para el siguiente. La que recibe lo revisa pieza por pieza
// con el lector de la computadora o con el celular, y lo que no llegó vuelve a quedar pendiente.
// Cada paso mueve inventario y queda con nombre y hora.
const Apoyos = {
  apoyos: [],
  pedidos: [],
  actual: null,       // apoyo abierto en el editor
  pedidoActual: null, // pedido abierto en el editor
  columnaPidio: false, // la tabla del apoyo abierto tiene la columna de lo que pidió la otra farmacia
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

// Un pedido al que todavía le falta que le manden algo (lo que va en camino ya no cuenta)
const porSurtir = (p) => p.estado === 'enviado' && Number(p.piezas_pendientes) > 0;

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
  Recepcion = null; // lo contado sigue guardado en esta computadora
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
  // Lo contado de apoyos que ya se recibieron (con el celular o en otra caja) o se cancelaron ya no sirve
  for (const a of apoyos) if (a.destino_id === App.usuario.sucursal_id && a.estado !== 'enviado') borrarRecepcion(a.id);

  document.getElementById('boton-pedir-apoyo').hidden = soyCentral();
  document.getElementById('titulo-pedidos').textContent = soyCentral()
    ? 'Pedidos que te hicieron y los tuyos'
    : 'Tus pedidos y los que te hicieron';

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
  const pedidosPendientes = Apoyos.pedidos.filter((p) => !p.mio && porSurtir(p));

  if (porRecibir.length > 0) {
    franja.innerHTML = `
      <span><svg class="icono"><use href="#i-apoyos"/></svg>
        Tienes ${porRecibir.length} apoyo${porRecibir.length > 1 ? 's' : ''} en camino. Cuando llegue la mercancía, ábrelo y
        revísalo con el lector de esta computadora (o con el celular): no entra a tu inventario hasta que se revise.</span>
      <button class="boton exito" data-accion="ver-apoyo" data-id="${porRecibir[0].id}">Revisar apoyo</button>`;
    franja.hidden = false;
  } else if (pedidosPendientes.length > 0) {
    const nombres = [...new Set(pedidosPendientes.map((p) => p.sucursal))].join(', ');
    franja.innerHTML = `
      <span><svg class="icono"><use href="#i-lista"/></svg>
        ${pedidosPendientes.length} pedido${pedidosPendientes.length > 1 ? 's' : ''} esperando apoyo: ${escaparHtml(nombres)}.
        Con <b>Surtir lo pendiente</b> (en su tarjeta) se arma un apoyo con todo lo que falta.</span>`;
    franja.hidden = false;
  } else {
    franja.hidden = true;
  }
}

// Piezas que faltan por mandar (un mismo producto puede estar en varios pedidos: por eso piezas y no productos)
const pendientesDePedidos = (lista) => redondear2(lista.reduce((t, p) => t + (Number(p.piezas_pendientes) || 0), 0));

// Una tarjeta por cada farmacia: mandarle un apoyo, pedirle (cualquier farmacia le manda y le pide a cualquiera) y
// surtirle lo que tiene pendiente con esta. Al final, lo que viene en camino.
function pintarFarmacias() {
  const contenedor = document.getElementById('apoyos-farmacias');
  const mia = App.usuario.sucursal_id;
  const porRecibir = Apoyos.apoyos.filter((a) => a.estado === 'enviado' && a.destino_id === mia).length;
  let html = App.sucursales
    .filter((s) => s.id !== mia)
    .map((s) => {
      const borrador = Apoyos.apoyos.find((a) => a.origen_id === mia && a.destino_id === s.id && a.estado === 'borrador');
      const meFalta = Apoyos.pedidos.filter((p) => !p.mio && p.sucursal_id === s.id && porSurtir(p));
      const lePedi = Apoyos.pedidos.filter((p) => p.mio && p.surtidor_id === s.id && p.estado === 'enviado');
      const miBorrador = Apoyos.pedidos.find((p) => p.mio && p.surtidor_id === s.id && p.estado === 'borrador');
      const porMandarme = pendientesDePedidos(lePedi);
      const lineas = [
        meFalta.length ? `<span class="texto-pendiente">Te pidió: ${pendientesDePedidos(meFalta)} pieza(s) pendientes
          (${meFalta.length} pedido${meFalta.length > 1 ? 's' : ''})</span>` : '',
        borrador ? `<span class="con-borrador">Apoyo a medias: ${borrador.renglones} producto(s)</span>` : '',
        miBorrador ? `<span class="con-borrador">Pedido a medias: ${miBorrador.renglones} producto(s)</span>` : '',
        porMandarme > 0 ? `Te falta que te mande: ${porMandarme} pieza(s)` : '',
      ].filter(Boolean);
      return `<div class="tarjeta-farmacia">
          <b>${escaparHtml(s.nombre)}</b>
          ${lineas.map((l) => `<small>${l}</small>`).join('') || '<small>Nada pendiente</small>'}
          <div class="acciones-tarjeta">
            ${meFalta.length ? `<button class="boton chico exito" data-accion="surtir-pendiente" data-id="${s.id}">Surtir lo pendiente</button>` : ''}
            <button class="boton chico" data-accion="abrir-apoyo" data-id="${s.id}">${borrador ? 'Seguir el apoyo' : 'Mandar apoyo'}</button>
            <button class="boton chico" data-accion="pedir-a" data-id="${s.id}">${miBorrador ? 'Seguir el pedido' : 'Pedirle'}</button>
          </div>
        </div>`;
    })
    .join('');
  html += `
      <button class="tarjeta-farmacia" data-accion="recibir-primero" ${porRecibir ? '' : 'disabled'}>
        <b>Apoyos en camino</b>
        <small>${porRecibir ? `${porRecibir} por revisar cuando llegue` : 'Nada pendiente'}</small>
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
    .map((a) => {
      const paraMi = a.destino_id === App.usuario.sucursal_id;
      return `
      <tr>
        <td class="num">${a.folio}</td>
        <td>${escaparHtml(a.origen)}</td>
        <td>${escaparHtml(a.destino)}${paraMi ? ' <span class="chip enviado">Para ti</span>' : ''}
          ${paraMi && recepcionAMedias(a.id) ? ' <span class="chip borrador">Revisión a medias</span>' : ''}</td>
        <td class="num">${a.renglones}</td>
        <td class="num">${a.piezas}</td>
        <td class="num">${dinero(a.total_costo)}</td>
        <td>${fechaCorta(a.enviado || a.creado)}</td>
        <td style="white-space:nowrap"><button class="boton chico ${paraMi ? 'exito' : ''}" data-accion="ver-apoyo" data-id="${a.id}">${paraMi ? 'Revisar' : 'Ver'}</button></td>
      </tr>`;
    })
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

// Un pedido que espera apoyo: si ya se le mandó una parte, dice que va a medias; si ya se le mandó todo y todavía no lo
// reciben, que va en camino
const etiquetaPedido = (p) => {
  if (p.estado !== 'enviado') return null;
  if (!porSurtir(p)) return 'En camino';
  return Number(p.piezas_surtidas) > 0 ? 'Surtido a medias' : 'Esperando apoyo';
};

// Los pedidos que hice (y a quién) y los que me hicieron, con lo que les falta
function pintarTablaPedidos() {
  const cuerpo = document.getElementById('cuerpo-pedidos');
  if (Apoyos.pedidos.length === 0) {
    cuerpo.innerHTML = '<tr><td colspan="8" class="vacio">No hay pedidos todavía.</td></tr>';
    return;
  }
  cuerpo.innerHTML = Apoyos.pedidos
    .map((p) => {
      let acciones = `<button class="boton chico" data-accion="ver-pedido" data-id="${p.id}">Ver</button>`;
      if (p.mio && (p.estado === 'borrador' || p.estado === 'enviado')) {
        acciones = `<button class="boton chico primario" data-accion="editar-pedido" data-id="${p.id}">${p.estado === 'enviado' ? 'Editar' : 'Continuar'}</button>`;
      } else if (!p.mio && porSurtir(p)) {
        acciones += ` <button class="boton chico exito" data-accion="armar-apoyo"
          data-id="${p.id}" data-sucursal="${p.sucursal_id}" title="Armar un apoyo con lo que le falta a este pedido">Surtir</button>`;
      } else if (p.estado === 'surtido' && p.apoyo_id) {
        acciones += ` <button class="boton chico" data-accion="ver-apoyo" data-id="${p.apoyo_id}">Ver apoyo</button>`;
      }
      return `<tr>
        <td class="num">${p.folio}</td>
        <td>${p.mio
          ? `<small class="texto-suave">Pediste a</small> ${escaparHtml(p.surtidor || '')}`
          : `${escaparHtml(p.sucursal)} <span class="chip enviado">Te pidió</span>`}</td>
        <td>${chip(p.estado, etiquetaPedido(p))}</td>
        <td class="num">${p.renglones}</td>
        <td class="num">${p.piezas}</td>
        <td class="num">${p.estado === 'enviado' ? `<b>${p.piezas_pendientes}</b>` : '—'}</td>
        <td>${fechaCorta(p.enviado || p.creado)}</td>
        <td style="white-space:nowrap">${acciones}</td>
      </tr>`;
    })
    .join('');
}

// ============================================================
//  Editor de apoyo (escaneo)
// ============================================================
// pedidoId: se carga lo que le falta a ese pedido. pendientes: todo lo que esa farmacia tiene pendiente con esta.
// Sin ninguno de los dos solo se abre (o se crea) el apoyo hacia esa farmacia.
async function abrirApoyoHacia(destinoId, { pedidoId = null, pendientes = false } = {}) {
  const cuerpo = { destino_id: destinoId };
  if (pedidoId) cuerpo.pedido_id = pedidoId;
  if (pendientes) cuerpo.pendientes = true;
  try {
    const apoyo = await api('/api/apoyos', { method: 'POST', body: cuerpo });
    pintarApoyo(apoyo);
    if (apoyo.carga) avisarCarga(apoyo);
  } catch (err) {
    aviso(err.message, 'error', 5000);
  }
}

// Lo que se cargó de lo pendiente. Lo que no hay se queda pendiente para el siguiente apoyo.
function avisarCarga(apoyo) {
  const { agregados, sin_existencia: sinExistencia, incompletos } = apoyo.carga;
  const partes = [agregados
    ? `Se cargaron ${agregados} producto(s) de lo que pidió ${apoyo.destino}`
    : 'No había nada más que cargar'];
  if (incompletos.length) partes.push(`de ${incompletos.length} va menos de lo que pidió (no alcanza la existencia)`);
  if (sinExistencia.length) partes.push(`${sinExistencia.length} sin existencia: se quedan pendientes`);
  aviso(`${partes.join('; ')}. Revisa o cambia las cantidades antes de enviar.`, sinExistencia.length || incompletos.length ? '' : 'exito', 7000);
}

async function verApoyo(id) {
  try {
    pintarApoyo(await api('/api/apoyos/' + id));
  } catch (err) {
    aviso(err.message, 'error', 5000);
  }
}

// Mientras se arma: ¿la otra farmacia tiene algo pendiente con esta? (entonces se ve lo que pidió de cada producto)
const conPendiente = (apoyo) => apoyo.estado === 'borrador'
  && (apoyo.renglones.some((r) => r.pendiente > 0) || (apoyo.pendiente_fuera || []).length > 0);

function filasApoyo(apoyo, editable) {
  if (apoyo.renglones.length === 0) {
    return `<tr><td colspan="12" class="vacio">Escanea el código de barras del primer producto (o búscalo con F3)${(apoyo.pendiente_fuera || []).length
      ? `, o carga lo que pidió ${escaparHtml(apoyo.destino)} con <b>Cargar lo que hay</b>` : ''}.</td></tr>`;
  }
  const mostrarRecibido = apoyo.estado === 'recibido';
  const conExistencias = apoyo.estado === 'borrador';
  const pidio = conPendiente(apoyo);
  return apoyo.renglones
    .map((r) => {
      const falta = editable && r.usa_inventario && r.cantidad > r.existencia_origen;
      const diferencia = mostrarRecibido && r.cantidad_recibida !== r.cantidad;
      const vaMenos = pidio && r.pendiente > r.cantidad + 1e-9;
      return `<tr data-renglon="${r.id}" class="${falta ? 'sin-existencia' : ''}">
        <td>${escaparHtml(r.codigo_barras || '—')}</td>
        <td>${escaparHtml(r.descripcion)}
          ${falta ? `<br><small class="texto-rojo">Solo hay ${r.existencia_origen} en ${escaparHtml(apoyo.origen)}</small>` : ''}
          ${vaMenos ? `<br><small class="texto-pendiente">Pidió ${r.pendiente}: lo que no va se queda pendiente</small>` : ''}</td>
        <td class="num">${editable
          ? `<input type="number" class="cantidad" step="any" min="0" value="${r.cantidad}" aria-label="Cantidad">`
          : r.cantidad}</td>
        ${pidio ? `<td class="num existencia-ref" title="Lo que ${escaparHtml(apoyo.destino)} tiene pendiente de este producto">${r.pendiente > 0 ? r.pendiente : '—'}</td>` : ''}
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

// Cuánto de lo que pidió la otra farmacia va en el apoyo que se arma
function resumenPendiente(apoyo) {
  if (!conPendiente(apoyo)) return '';
  const pedidos = apoyo.renglones.filter((r) => r.pendiente > 0);
  const completos = pedidos.filter((r) => r.cantidad >= r.pendiente - 1e-9).length;
  const total = pedidos.length + (apoyo.pendiente_fuera || []).length;
  return `<div class="dato-secundario"><span>De lo que pidió ${escaparHtml(apoyo.destino)}</span><b>${pedidos.length} de ${total} producto(s)</b></div>
    ${completos === total
      ? '<small class="texto-verde">Va todo lo que pidió.</small>'
      : `<small class="texto-pendiente">Van ${pedidos.length} de ${total} productos que pidió${pedidos.length > completos
        ? ` (${pedidos.length - completos} con menos piezas)` : ''}: el resto se queda pendiente para el siguiente apoyo.</small>`}`;
}

function panelApoyo(apoyo, editable) {
  const soyDestino = apoyo.destino_id === App.usuario.sucursal_id;
  const soyOrigen = apoyo.origen_id === App.usuario.sucursal_id;
  if (soyDestino && apoyo.estado === 'enviado') return panelRecepcion(apoyo);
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
      ${soyOrigen && apoyo.estado === 'enviado'
        ? `<div class="espera-celular">
             <svg class="icono"><use href="#i-apoyos"/></svg>
             <b>En camino</b>
             <span>${escaparHtml(apoyo.destino)} lo revisa pieza por pieza al recibirlo, con el lector de su computadora o con el
               celular. Lo que no le llegue vuelve a quedar pendiente.</span>
           </div>`
        : ''}
      <button class="boton primario" data-accion="imprimir-apoyo">
        <svg class="icono"><use href="#i-imprimir"/></svg>Imprimir</button>`;
  }

  const surtia = (apoyo.pedidos_surtidos || []).length > 0;
  const seguimiento = `
    <div class="dato-secundario"><span>Armó</span><b>${escaparHtml(apoyo.creador)}</b></div>
    ${apoyo.enviado ? `<div class="dato-secundario"><span>Envió</span><b>${escaparHtml(apoyo.remitente || '')}</b></div>
      <div class="dato-secundario"><span>Fecha de envío</span><b>${escaparHtml(apoyo.enviado)}</b></div>` : ''}
    ${apoyo.recibido ? `<div class="dato-secundario"><span>Recibió</span><b>${escaparHtml(apoyo.receptor || '')}</b></div>
      <div class="dato-secundario"><span>Fecha de recepción</span><b>${escaparHtml(apoyo.recibido)}</b></div>` : ''}
    ${apoyo.estado === 'recibido' && apoyo.faltantes > 0
      ? `<div class="mensaje-error">Faltaron ${apoyo.faltantes} pieza(s) de lo que se mandó.
         Revísalo con ${escaparHtml(apoyo.destino)}; si aparecen, corrige la existencia desde Productos.${surtia
           ? ' Lo que no llegó volvió a quedar pendiente en su pedido.' : ''}</div>`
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
    ${editable ? resumenPendiente(apoyo) : ''}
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

// A qué pedidos les lleva: el enviado, lo que se anotó al enviarlo; el que se arma, el pedido desde el que se abrió
function textoSurte(apoyo) {
  const surtidos = ['enviado', 'recibido'].includes(apoyo.estado) ? apoyo.pedidos_surtidos || [] : [];
  if (surtidos.length) {
    return `Surte ${surtidos.length > 1 ? 'los pedidos' : 'el pedido'} ${surtidos.map((p) => `#${p.folio}`).join(', ')} de ${apoyo.destino}`;
  }
  if (apoyo.pedido_folio) return `Surte el pedido #${apoyo.pedido_folio} de ${apoyo.destino}`;
  return conPendiente(apoyo) ? `Lleva lo que tiene pendiente ${apoyo.destino}` : '';
}

// Lo que la otra farmacia tiene pendiente y no va en el apoyo: se carga (hasta lo que hay), uno por uno, o se da de
// baja (ya no se le va a mandar). Lo que no se mande se queda pendiente para el siguiente apoyo.
function bloquePendienteFuera(apoyo) {
  const fuera = apoyo.estado === 'borrador' ? apoyo.pendiente_fuera || [] : [];
  if (fuera.length === 0) return '';
  const cuanto = (p) => redondear2(Math.min(p.pendiente, p.usa_inventario ? Math.max(0, p.existencia_origen) : p.pendiente));
  const hayAlgo = fuera.some((p) => cuanto(p) > 0);
  return `<div class="pendiente-fuera">
    <div class="encabezado-pendiente">
      <span><b>También pidió ${escaparHtml(apoyo.destino)} (no va en este apoyo): ${fuera.length} producto(s)</b>
        <small>Lo que no se mande se queda pendiente para el siguiente apoyo.</small></span>
      ${hayAlgo ? '<button class="boton chico exito" data-accion="cargar-pendiente">Cargar lo que hay</button>' : ''}
    </div>
    <table class="tabla">
      <thead><tr><th>Código</th><th>Descripción</th><th class="num">Pidió</th>
        <th class="num">Hay en<br><small>${escaparHtml(apoyo.origen)}</small></th><th>Pedido</th><th></th></tr></thead>
      <tbody>${fuera.map((p) => {
        const va = cuanto(p);
        return `<tr>
          <td>${escaparHtml(p.codigo_barras || '—')}</td>
          <td>${escaparHtml(p.descripcion)}</td>
          <td class="num">${p.pendiente}</td>
          <td class="num ${p.usa_inventario && va <= 0 ? 'texto-rojo' : ''}">${p.usa_inventario ? p.existencia_origen : '—'}</td>
          <td>${(p.pedidos || []).map((x) => `#${x.folio}`).join(', ')}</td>
          <td class="acciones-pendiente">
            ${va > 0 ? `<button class="boton chico" data-accion="agregar-pendiente" data-id="${p.producto_id}" data-cantidad="${va}"
                 data-nombre="${escaparHtml(p.descripcion)}">Agregar ${va}</button>` : '<small class="texto-rojo">Sin existencia</small>'}
            <button class="boton chico peligro-suave" data-accion="baja-pendiente" data-id="${p.producto_id}"
              title="Ya no se le va a mandar: deja de estar pendiente">Dar de baja</button>
          </td>
        </tr>`;
      }).join('')}</tbody>
    </table>
  </div>`;
}

function pintarApoyo(apoyo) {
  Apoyos.actual = apoyo;
  Apoyos.pedidoActual = null;
  const editable = apoyo.estado === 'borrador' && apoyo.origen_id === App.usuario.sucursal_id;
  const mostrarRecibido = apoyo.estado === 'recibido';
  const recibiendo = prepararRecepcion(apoyo);
  const pidio = conPendiente(apoyo);
  Apoyos.columnaPidio = pidio;
  const surte = textoSurte(apoyo);

  mostrarEditorApoyos(`
    <div class="encabezado-apoyo">
      <button class="boton" data-accion="volver-inicio"><svg class="icono"><use href="#i-atras"/></svg>Volver</button>
      <h2>Apoyo folio ${apoyo.folio}</h2>
      <span class="rumbo">De <b>${escaparHtml(apoyo.origen)}</b> para <b>${escaparHtml(apoyo.destino)}</b></span>
      ${chip(apoyo.estado, recibiendo ? 'Por revisar' : null)}
      ${surte ? `<span class="rumbo">${escaparHtml(surte)}</span>` : ''}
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
               ${pidio ? '<span>De lo que pidió se agrega hasta lo que pidió; para mandar más, escribe la cantidad</span>' : ''}
             </div>
             ${FRANJA_NO_AGREGADOS}`
          : ''}
        ${recibiendo
          ? `<input type="text" id="recibir-codigo" class="entrada-codigo" autocomplete="off"
                    aria-label="Código de lo que llegó"
                    placeholder="Escanea cada pieza que llegó…">
             <div class="ayuda-teclas">
               <span><b>Enter</b> Cuenta la pieza</span>
               <span>Cada escaneo suma una pieza (o una caja, si el producto viene en caja)</span>
               <span>También puedes escribir en <b>Llegaron</b> cuántas son</span>
             </div>
             <div id="recepcion-extras"></div>`
          : ''}
        <div class="contenedor-tabla">
          <table class="tabla tabla-apoyo">
            <thead><tr>
              ${recibiendo
                ? '<th>Código</th><th>Descripción</th><th class="num">Se mandó</th><th class="num">Llegaron</th><th>Revisión</th>'
                : `<th>Código</th><th>Descripción</th><th class="num">Cantidad</th>
              ${pidio ? `<th class="num" title="Lo que ${escaparHtml(apoyo.destino)} tiene pendiente de cada producto">Pidió</th>` : ''}
              ${mostrarRecibido ? '<th class="num">Recibido</th>' : ''}
              ${apoyo.estado === 'borrador'
                ? `<th class="num" title="Existencia de hoy">Hay en<br><small>${escaparHtml(apoyo.origen)}</small></th>
                   <th class="num" title="Existencia de hoy">Hay en<br><small>${escaparHtml(apoyo.destino)}</small></th>`
                : ''}
              <th class="num">Costo</th><th class="num">Público</th><th class="num">Mayoreo</th>
              <th class="num">Importe</th>${editable ? '<th></th>' : ''}`}
            </tr></thead>
            <tbody id="apoyo-cuerpo">${recibiendo ? filasRecepcion(apoyo) : filasApoyo(apoyo, editable)}</tbody>
          </table>
        </div>
        ${editable ? `<div id="apoyo-pendiente">${bloquePendienteFuera(apoyo)}</div>` : ''}
      </div>
      <aside class="panel-apoyo" id="apoyo-panel">${panelApoyo(apoyo, editable)}</aside>
    </div>
  `);

  const codigo = document.getElementById('apoyo-codigo') || document.getElementById('recibir-codigo');
  if (codigo) codigo.focus();
  if (recibiendo) pintarRecepcion();
  pintarNoAgregados();
  vigilarApoyo(apoyo);
}

// Mientras se ve un apoyo en camino, se revisa cada 15 segundos si ya se recibió (con el celular o en otra computadora)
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
      if (fresco.estado === 'enviado' || !Apoyos.actual || Apoyos.actual.id !== apoyo.id) return;
      if (hayModalAbierto()) cerrarModal(); // "Terminar revisión" de un apoyo que ya no está por recibir
      pintarApoyo(fresco);
      if (fresco.estado === 'recibido') {
        aviso(`El apoyo folio ${fresco.folio} ya se recibió${fresco.faltantes > 0 ? `: faltaron ${fresco.faltantes} pieza(s)` : ' y llegó completo'}`,
          fresco.faltantes > 0 ? 'error' : 'exito', 6000);
      } else if (fresco.estado === 'cancelado') {
        aviso(`El apoyo folio ${fresco.folio} se canceló`, 'error', 6000);
      }
    } catch { /* sin conexión: se intenta otra vez */ }
  }, 15000);
}

// Redibuja solo la tabla y el panel para no perder el foco del escáner
function refrescarApoyo(apoyo, renglonNuevo = null) {
  // Apareció o se acabó lo pendiente de la otra farmacia: cambian las columnas, se dibuja todo otra vez
  if (conPendiente(apoyo) !== Apoyos.columnaPidio || !document.getElementById('apoyo-cuerpo')) {
    pintarApoyo(apoyo);
    return;
  }
  Apoyos.actual = apoyo;
  const editable = apoyo.estado === 'borrador' && apoyo.origen_id === App.usuario.sucursal_id;
  // Si se está escribiendo la nota justo cuando entra lo escaneado, no se borra
  const nota = document.getElementById('apoyo-nota');
  const escribiendo = nota && nota === document.activeElement ? { valor: nota.value, cursor: nota.selectionStart } : null;
  repintarRenglones('apoyo-cuerpo', filasApoyo(apoyo, editable), renglonNuevo);
  document.getElementById('apoyo-panel').innerHTML = panelApoyo(apoyo, editable);
  const pendiente = document.getElementById('apoyo-pendiente');
  if (pendiente) pendiente.innerHTML = bloquePendienteFuera(apoyo);
  const notaNueva = escribiendo && document.getElementById('apoyo-nota');
  if (notaNueva) {
    notaNueva.value = escribiendo.valor;
    notaNueva.focus();
    notaNueva.setSelectionRange(escribiendo.cursor, escribiendo.cursor);
  }
}

// ============================================================
//  Revisión en la computadora de un apoyo que llegó (como en el celular)
// ============================================================
// Cada pieza que se escanea se cuenta en su renglón. Lo contado se guarda en esta computadora hasta recibirlo, por si
// se cierra el programa o se va la luz a la mitad. Al terminar se recibe lo que llegó y venía en el apoyo; lo que faltó
// vuelve a quedar pendiente en su pedido.
let Recepcion = null; // { apoyo, contado: { renglón: piezas }, extras: [{ producto_id, descripcion, cantidad }], noEncontrados: [códigos], trabajo }

const claveRecepcion = (id) => `farmacia.pc.${App.usuario ? App.usuario.sucursal_id : 0}.apoyo.${id}`;
const mismoCodigo = (a, b) => Boolean(a) && sinCeroInicial(a) === sinCeroInicial(b);
const piezasPorCaja = (renglon) => (Number(renglon && renglon.piezas_caja) >= 2 ? Number(renglon.piezas_caja) : 1);
const enRecepcion = () => Boolean(Recepcion && Apoyos.actual && Recepcion.apoyo.id === Apoyos.actual.id
  && document.getElementById('recibir-codigo') && seccionApoyosVisible());

function leerRecepcion(id) {
  try { return JSON.parse(localStorage.getItem(claveRecepcion(id)) || 'null'); } catch { return null; }
}

function guardarRecepcion() {
  if (!Recepcion) return;
  try {
    const { contado, extras, noEncontrados } = Recepcion;
    localStorage.setItem(claveRecepcion(Recepcion.apoyo.id), JSON.stringify({ contado, extras, noEncontrados }));
    window.farmaciaEscritorio?.guardarVentasAbiertas?.(); // al disco luego luego (por un apagón)
  } catch { /* sin almacenamiento: lo contado solo dura mientras el programa esté abierto */ }
}

function borrarRecepcion(id) {
  try { localStorage.removeItem(claveRecepcion(id)); } catch { /* sin almacenamiento */ }
}

const recepcionAMedias = (id) => {
  const guardado = leerRecepcion(id);
  return Boolean(guardado && (Object.values(guardado.contado || {}).some((n) => n > 0) || (guardado.extras || []).length));
};

// Regresa true si este apoyo se revisa aquí (le llegó a esta farmacia y está en camino)
function prepararRecepcion(apoyo) {
  const paraMi = apoyo.destino_id === App.usuario.sucursal_id;
  if (paraMi && apoyo.estado !== 'enviado') borrarRecepcion(apoyo.id); // ya se recibió o se canceló
  if (!paraMi || apoyo.estado !== 'enviado') {
    Recepcion = null;
    return false;
  }
  if (Recepcion && Recepcion.apoyo.id === apoyo.id) {
    Recepcion.apoyo = apoyo;
    return true;
  }
  const guardado = leerRecepcion(apoyo.id) || {};
  const ids = new Set(apoyo.renglones.map((r) => String(r.id)));
  Recepcion = {
    apoyo,
    contado: Object.fromEntries(Object.entries(guardado.contado || {}).filter(([id]) => ids.has(id))),
    extras: guardado.extras || [],
    noEncontrados: guardado.noEncontrados || [],
    trabajo: Promise.resolve(),
  };
  return true;
}

function estadoRecibido(renglon, contado) {
  if (Math.abs(contado - renglon.cantidad) < 1e-9) return { clase: 'completo', texto: '✓ Completo' };
  if (contado > renglon.cantidad) return { clase: 'sobra', texto: `Sobran ${redondear2(contado - renglon.cantidad)}` };
  return { clase: contado > 0 ? 'parcial' : 'nada', texto: `Faltan ${redondear2(renglon.cantidad - contado)}` };
}

function filasRecepcion(apoyo) {
  return apoyo.renglones
    .map((r) => {
      const caja = piezasPorCaja(r);
      return `<tr data-recibir="${r.id}">
        <td>${escaparHtml(r.codigo_barras || '—')}</td>
        <td>${escaparHtml(r.descripcion)}${caja > 1 ? `<br><small class="texto-suave">Caja c/${caja}: cada escaneo suma ${caja}</small>` : ''}</td>
        <td class="num">${r.cantidad}</td>
        <td class="num"><input type="number" class="llegaron" step="any" min="0" value="0" aria-label="Piezas que llegaron"></td>
        <td class="estado-recepcion"></td>
      </tr>`;
    })
    .join('');
}

function progresoRecepcion() {
  const { apoyo, contado } = Recepcion;
  let completos = 0;
  let llegaron = 0;
  for (const r of apoyo.renglones) {
    const n = contado[r.id] || 0;
    if (Math.abs(n - r.cantidad) < 1e-9) completos += 1;
    llegaron += Math.min(n, r.cantidad);
  }
  llegaron = redondear2(llegaron);
  return { completos, llegaron, porcentaje: apoyo.piezas > 0 ? Math.min(100, (llegaron / apoyo.piezas) * 100) : 0 };
}

function panelRecepcion(apoyo) {
  const p = Recepcion && Recepcion.apoyo.id === apoyo.id ? progresoRecepcion() : { completos: 0, llegaron: 0, porcentaje: 0 };
  return `
    <div class="etiqueta-total">PIEZAS QUE LLEGARON</div>
    <div class="total-grande">${p.llegaron} <small>de ${apoyo.piezas}</small></div>
    <div class="barra-recepcion"><span style="width:${p.porcentaje}%"></span></div>
    <div class="dato-secundario"><span>Productos completos</span><b>${p.completos} de ${apoyo.renglones.length}</b></div>
    <div class="dato-secundario"><span>Costo del apoyo</span><b>${dinero(apoyo.total_costo)}</b></div>
    <div class="dato-secundario"><span>Lo manda</span><b>${escaparHtml(apoyo.origen)}</b></div>
    ${apoyo.enviado ? `<div class="dato-secundario"><span>Envió</span><b>${escaparHtml(apoyo.remitente || '')}, ${escaparHtml(apoyo.enviado)}</b></div>` : ''}
    ${apoyo.nota ? `<div class="dato-secundario"><span>Nota</span><b>${escaparHtml(apoyo.nota)}</b></div>` : ''}
    <small class="texto-suave">No entra a tu inventario hasta que termines la revisión. Lo que llevas contado se queda
      guardado en esta computadora. También se puede revisar con el celular (app del inventario → Apoyos).</small>
    <div class="empuje"></div>
    <button class="boton exito grande" data-accion="terminar-recepcion">
      <svg class="icono"><use href="#i-check"/></svg>Terminar revisión</button>
    <button class="boton" data-accion="reiniciar-recepcion">Empezar de nuevo</button>
    <button class="boton primario" data-accion="imprimir-apoyo">
      <svg class="icono"><use href="#i-imprimir"/></svg>Imprimir</button>
    <button class="boton peligro-suave" data-accion="cancelar-apoyo">Cancelar el envío</button>
    <button class="boton" data-accion="volver-inicio">Volver a la lista</button>`;
}

// Pone al día la tabla sin volver a dibujarla (así no se pierde la cantidad que se está escribiendo)
function pintarRecepcion(nuevo = null) {
  if (!Recepcion) return;
  const { apoyo, contado } = Recepcion;
  const cuerpo = document.getElementById('apoyo-cuerpo');
  if (!cuerpo || !document.getElementById('recibir-codigo')) return;
  for (const r of apoyo.renglones) {
    const fila = cuerpo.querySelector(`tr[data-recibir="${r.id}"]`);
    if (!fila) continue;
    const n = contado[r.id] || 0;
    const estado = estadoRecibido(r, n);
    fila.className = `recepcion-${estado.clase}`;
    fila.querySelector('.estado-recepcion').textContent = estado.texto;
    const casilla = fila.querySelector('input.llegaron');
    casilla.defaultValue = String(n);
    if (casilla !== document.activeElement) casilla.value = String(n);
  }
  const contada = nuevo ? cuerpo.querySelector(`tr[data-recibir="${nuevo}"]`) : null;
  if (contada) {
    void contada.offsetWidth; // el destello vuelve a empezar aunque sea el mismo renglón
    contada.classList.add('recien-agregado');
    contada.scrollIntoView({ block: 'nearest' });
  }
  document.getElementById('apoyo-panel').innerHTML = panelRecepcion(apoyo);
  const extras = Recepcion.extras.filter((x) => x.cantidad > 0);
  const { noEncontrados } = Recepcion;
  document.getElementById('recepcion-extras').innerHTML = extras.length || noEncontrados.length
    ? `<div class="franja-aviso recepcion-extras"><span>
        ${extras.length ? `<b>No venían en el apoyo:</b> ${extras.map((x) => `${escaparHtml(x.descripcion)} (${x.cantidad})
          <button class="boton chico" data-accion="quitar-extra" data-id="${x.producto_id}">Quitar</button>`).join(' ')}` : ''}
        ${extras.length && noEncontrados.length ? '<br>' : ''}
        ${noEncontrados.length ? `<b>No están en el catálogo:</b> ${noEncontrados.map((c) => `<code>${escaparHtml(c)}</code>`).join(' ')}
          <button class="boton chico" data-accion="quitar-codigos">Quitar</button>` : ''}
      </span></div>`
    : '';
}

function sumarRecibido(renglon, cantidad) {
  const n = redondear2(Math.max(0, (Recepcion.contado[renglon.id] || 0) + cantidad));
  Recepcion.contado[renglon.id] = n;
  guardarRecepcion();
  pintarRecepcion(renglon.id);
  const completo = Math.abs(n - renglon.cantidad) < 1e-9;
  const sobra = n > renglon.cantidad + 1e-9;
  aviso(`${renglon.descripcion}: ${n} de ${renglon.cantidad}${completo ? ' ✓ completo' : ''}${sobra ? ': llegaron de más' : ''}`,
    sobra ? 'error' : completo ? 'exito' : '', 4000);
}

// Una pieza escaneada: si viene en el apoyo se cuenta; si no, queda anotada como "no venía" (o "no está en el catálogo")
function contarEnRecepcion(codigo) {
  const rec = Recepcion;
  if (!rec) return;
  const valor = String(codigo || '').trim();
  if (!valor) return;
  const renglon = rec.apoyo.renglones.find((r) => mismoCodigo(r.codigo_barras, valor));
  if (renglon) return sumarRecibido(renglon, piezasPorCaja(renglon));
  // Se busca en orden: "Terminar revisión" espera a que se sepa qué era cada código
  rec.trabajo = rec.trabajo
    .then(() => contarDesconocido(rec, valor))
    .catch((err) => aviso(`No se pudo contar el código ${valor}: ${err.message}. Vuelve a escanearlo.`, 'error', 6000));
}

// Un código que no es el de ningún renglón: puede ser otro código del mismo producto, algo que no venía o un código
// que no está en el catálogo
async function contarDesconocido(rec, valor) {
  let producto = null;
  try {
    producto = await api('/api/productos/codigo/' + encodeURIComponent(valor));
  } catch (err) {
    if (err.status !== 404) throw err;
  }
  if (Recepcion !== rec) return; // mientras tanto se salió de la revisión
  if (!producto) {
    if (!rec.noEncontrados.includes(valor)) rec.noEncontrados.push(valor);
    guardarRecepcion();
    pintarRecepcion();
    aviso(`El código ${valor} no está en el catálogo: queda anotado`, 'error', 5000);
    return;
  }
  const delApoyo = rec.apoyo.renglones.find((r) => Number(r.producto_id) === Number(producto.id));
  if (delApoyo) {
    sumarRecibido(delApoyo, 1);
    return;
  }
  let extra = rec.extras.find((x) => Number(x.producto_id) === Number(producto.id));
  if (!extra) {
    extra = { producto_id: producto.id, descripcion: producto.descripcion, cantidad: 0 };
    rec.extras.unshift(extra);
  }
  extra.cantidad = redondear2(extra.cantidad + 1);
  guardarRecepcion();
  pintarRecepcion();
  aviso(`"${producto.descripcion}" no venía en este apoyo (${extra.cantidad}): queda anotado`, 'error', 5000);
}

// La cantidad que se escribió en "Llegaron"
function guardarLlegaron(campo) {
  const fila = campo.closest('tr[data-recibir]');
  if (!fila || !Recepcion) return;
  const id = fila.dataset.recibir;
  const anterior = Recepcion.contado[id] || 0;
  const escrito = String(campo.value).trim();
  if (escrito === String(anterior)) return;
  if (/^\d{8,}$/.test(escrito)) { // ocho dígitos o más no es una cantidad: es un código
    campo.value = String(anterior);
    return contarEnRecepcion(escrito);
  }
  const valor = Number(escrito.replace(',', '.'));
  if (escrito === '' || !Number.isFinite(valor) || valor < 0 || valor > 100000) {
    campo.value = String(anterior);
    return aviso('Escribe cuántas piezas llegaron (cero o más)', 'error');
  }
  Recepcion.contado[id] = redondear2(valor);
  guardarRecepcion();
  pintarRecepcion();
}

// El lector se usó en la revisión: con el cursor en "Llegaron", en un botón o fuera de los campos, es otra pieza
function escaneoEnRecepcion(leido, destino) {
  const entrada = document.getElementById('recibir-codigo');
  if (destino === entrada && leido.campo === entrada) return false; // lo de siempre: lo atiende el Enter de esa caja
  const editor = document.getElementById('apoyos-editor');
  if (esCampo(destino) && !editor.contains(destino)) return false;
  // Lo que el lector alcanzó a escribir en una casilla no es una cantidad: se queda como estaba
  if (esCampo(leido.campo) && editor.contains(leido.campo)) leido.campo.value = leido.valor;
  if (destino === entrada && leido.campo !== entrada) entrada.value = '';
  entrada.focus();
  contarEnRecepcion(leido.texto);
  return true;
}

function diferenciasRecepcion() {
  const { apoyo, contado, extras, noEncontrados } = Recepcion;
  const faltan = [];
  const sobran = [];
  for (const r of apoyo.renglones) {
    const n = contado[r.id] || 0;
    if (n < r.cantidad - 1e-9) faltan.push({ descripcion: r.descripcion, cantidad: redondear2(r.cantidad - n) });
    else if (n > r.cantidad + 1e-9) sobran.push({ descripcion: r.descripcion, cantidad: redondear2(n - r.cantidad) });
  }
  const noVenian = extras.filter((x) => x.cantidad > 0);
  const { llegaron } = progresoRecepcion();
  return {
    faltan, sobran, noVenian, codigos: noEncontrados, llegaron,
    hay: Boolean(faltan.length || sobran.length || noVenian.length || noEncontrados.length),
  };
}

const listaPiezas = (lista) => lista.map((x) => `${x.cantidad} ${x.descripcion}`).join(', ');

// Al terminar: o llegó completo, o se ven las diferencias antes de recibirlo
async function terminarRecepcion() {
  if (!Recepcion) return;
  const rec = Recepcion;
  await rec.trabajo; // los códigos que todavía se estaban buscando
  if (Recepcion !== rec || hayModalAbierto()) return;
  const { apoyo } = rec;
  const d = diferenciasRecepcion();
  if (d.llegaron === 0) {
    const modal = abrirModal(`
      <h3>Todavía no cuentas nada</h3>
      <p>Escanea cada pieza que llegó, o escribe en <b>Llegaron</b> cuántas son. Si no llegó nada de este apoyo, mejor
         cancela el envío: la mercancía regresa al inventario de ${escaparHtml(apoyo.origen)}.</p>
      <div class="pie"><button class="boton" onclick="cerrarModal()">Seguir revisando</button></div>`);
    noEscanearAqui(modal);
    return;
  }
  const bloque = (titulo, lista) => (lista.length
    ? `<h4>${titulo}</h4><ul class="lista-diferencias">${lista.map((x) => `<li><span>${escaparHtml(x.descripcion)}</span><b>${x.cantidad}</b></li>`).join('')}</ul>`
    : '');
  const surtia = (apoyo.pedidos_surtidos || []).length > 0;
  const modal = abrirModal(d.hay
    ? `<h3>El apoyo tiene diferencias</h3>
       <div class="diferencias-recepcion">
         ${bloque('Faltan (llegaron menos)', d.faltan)}
         ${bloque('Sobran (llegaron de más)', d.sobran)}
         ${bloque('No venían en el apoyo', d.noVenian)}
         ${d.codigos.length ? `<h4>Códigos que no están en el catálogo</h4><p>${d.codigos.map((c) => `<code>${escaparHtml(c)}</code>`).join(' ')}</p>` : ''}
       </div>
       <p>Si lo recibes así, entra a tu inventario solo lo que sí llegó y venía en el apoyo (<b>${d.llegaron} pieza(s)</b>).
          Lo que sobra o no venía no se suma.${surtia && d.faltan.length ? ' Lo que faltó vuelve a quedar pendiente en tu pedido.' : ''}
          Las diferencias quedan anotadas en el apoyo para que ${escaparHtml(apoyo.origen)} las revise.</p>
       <label>Comentario (opcional) <input type="text" id="recepcion-comentario" maxlength="200" autocomplete="off"></label>
       <div id="recepcion-error" class="mensaje-error" hidden></div>
       <div class="pie">
         <button class="boton" onclick="cerrarModal()">Seguir revisando</button>
         <button class="boton peligro" id="recepcion-confirmar">Recibir con diferencias</button>
       </div>`
    : `<h3>Apoyo completo</h3>
       <p>Llegó todo lo que mandó ${escaparHtml(apoyo.origen)}: <b>${d.llegaron} pieza(s)</b> de <b>${apoyo.renglones.length} producto(s)</b>.
          Al recibirlo se suma al inventario de <b>${escaparHtml(apoyo.destino)}</b> y el apoyo queda cerrado.</p>
       <div id="recepcion-error" class="mensaje-error" hidden></div>
       <div class="pie">
         <button class="boton" onclick="cerrarModal()">Seguir revisando</button>
         <button class="boton exito grande" id="recepcion-confirmar">Recibir apoyo</button>
       </div>`);
  noEscanearAqui(modal);
  modal.querySelector('#recepcion-confirmar').addEventListener('click', () => {
    const partes = d.hay ? [
      d.faltan.length ? `faltaron ${listaPiezas(d.faltan)}` : '',
      d.sobran.length ? `sobraron ${listaPiezas(d.sobran)}` : '',
      d.noVenian.length ? `no venían en el apoyo ${listaPiezas(d.noVenian)}` : '',
      d.codigos.length ? `códigos fuera del catálogo ${d.codigos.join(', ')}` : '',
      modal.querySelector('#recepcion-comentario').value.trim(),
    ].filter(Boolean) : [];
    recibirEnComputadora(modal, rec, partes.length ? `Revisado en la computadora: ${partes.join('; ')}` : '');
  });
}

async function recibirEnComputadora(modal, rec, diferencias) {
  const errorEl = modal.querySelector('#recepcion-error');
  errorEl.hidden = true;
  const { apoyo } = rec;
  try {
    const recibido = await api(`/api/apoyos/${apoyo.id}/recibir`, {
      method: 'POST',
      body: {
        renglones: apoyo.renglones.map((r) => ({ id: r.id, cantidad_recibida: redondear2(Math.min(rec.contado[r.id] || 0, r.cantidad)) })),
        nota_recepcion: diferencias,
      },
    });
    borrarRecepcion(apoyo.id);
    if (Recepcion === rec) Recepcion = null;
    cerrarModal();
    aviso(diferencias
      ? `Apoyo folio ${apoyo.folio} recibido con diferencias (quedaron anotadas)`
      : `Apoyo folio ${apoyo.folio} recibido completo: ya está en tu inventario`, 'exito', 6000);
    if (Apoyos.actual && Apoyos.actual.id === apoyo.id) pintarApoyo(recibido);
    revisarPendientes();
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
    if (/ya fue recibido|no está pendiente|cancelado/i.test(err.message)) {
      borrarRecepcion(apoyo.id);
      if (Recepcion === rec) Recepcion = null;
      cerrarModal();
      aviso(err.message, 'error', 6000);
      verApoyo(apoyo.id);
    }
  }
}

async function reiniciarRecepcion() {
  if (!Recepcion) return;
  const rec = Recepcion;
  const confirmado = await confirmar({
    titulo: 'Empezar de nuevo', mensaje: 'Se borra lo que llevas contado de este apoyo.',
    boton: 'Empezar de nuevo', peligro: true, enfocarNo: true,
  });
  if (!confirmado || Recepcion !== rec) return;
  rec.contado = {};
  rec.extras = [];
  rec.noEncontrados = [];
  guardarRecepcion();
  pintarRecepcion();
  document.getElementById('recibir-codigo')?.focus();
}

// ---------- Lo pendiente que no va en el apoyo ----------
async function cargarPendienteEnApoyo() {
  if (!await capturaLista()) return;
  const apoyo = Apoyos.actual;
  if (apoyo) await abrirApoyoHacia(apoyo.destino_id, { pendientes: true });
}

async function bajaDePendiente(productoId) {
  if (!await capturaLista()) return;
  const apoyo = Apoyos.actual;
  const producto = (apoyo?.pendiente_fuera || []).find((p) => Number(p.producto_id) === Number(productoId));
  if (!producto) return;
  const confirmado = await confirmar({
    titulo: `Dar de baja "${producto.descripcion}"`,
    mensaje: `${apoyo.destino} lo pidió (${producto.pendiente}) y ya no se le va a mandar: deja de estar pendiente en su pedido y queda anotado quién lo dio de baja.`,
    boton: 'Dar de baja', peligro: true, enfocarNo: true,
  });
  if (!confirmado) return;
  try {
    await api('/api/pedidos/pendientes/baja', { method: 'POST', body: { sucursal_id: apoyo.destino_id, producto_id: producto.producto_id } });
    aviso(`"${producto.descripcion}" ya no está pendiente`, 'exito');
    const fresco = await api('/api/apoyos/' + apoyo.id);
    if (Apoyos.actual && Apoyos.actual.id === apoyo.id) refrescarApoyo(fresco);
  } catch (err) {
    aviso(err.message, 'error', 5000);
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
  const nuevo = (c.codigo || c.producto_id) && documento.agregado
    ? documento.renglones.find((r) => r.producto_id === documento.agregado) : null;
  refrescarDocumento(documento, nuevo ? nuevo.id : null);
  // De lo que pidió la otra farmacia se agrega hasta lo que pidió (y hasta lo que hay): lo demás se dice y queda a la vista
  const fuera = documento.no_agregado;
  if (fuera) {
    anotarNoAgregado({ documento: c.documento, nombre: fuera.nombre, cantidad: fuera.cantidad }, `${fuera.motivo}.`);
    pintarNoAgregados();
    aviso(`${fuera.nombre}: ${fuera.cantidad === 1 ? 'no se agregó esa pieza' : `no se agregaron ${fuera.cantidad} piezas`}, ${fuera.motivo}. Para mandar más, escribe la cantidad.`, '', 6000);
    return;
  }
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
  if (enRecepcion()) return escaneoEnRecepcion(leido, destino);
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
  modal.alEscanear = (leido) => {
    // Lo que el lector alcanzó a escribir en un campo de la ventana (un comentario) se quita
    if (esCampo(leido.campo) && modal.contains(leido.campo)) leido.campo.value = leido.valor;
    aviso('Esa pieza no se agregó: cierra esta ventana y vuelve a escanearla', 'error', 5000);
    return true;
  };
}

// Buscar por nombre (F3): para el apoyo que se arma o para el pedido a otra farmacia
async function buscarProductoParaApoyo(para = 'apoyo') {
  const esPedido = para === 'pedido';
  const pedido = esPedido ? Apoyos.pedidoActual : null;
  const modal = abrirModal(`
    <h3>${esPedido ? 'Buscar producto para pedir' : 'Buscar producto'}</h3>
    <input type="text" id="ba-texto" class="entrada" placeholder="Escribe parte del nombre o del código…" autocomplete="off">
    <div class="resultados-busqueda">
      <table class="tabla">
        <thead><tr><th>Código</th><th>Descripción</th><th class="num">Existencia aquí</th>
          <th class="num">${esPedido ? `Hay en ${escaparHtml(pedido?.surtidor || 'la central')}` : 'Costo'}</th></tr></thead>
        <tbody id="ba-cuerpo"></tbody>
      </table>
    </div>
    <div class="pie"><small>Enter agrega el primero de la lista</small><button class="boton" onclick="cerrarModal()">Cerrar (Esc)</button></div>`);

  const cuerpo = modal.querySelector('#ba-cuerpo');
  const surtidorId = Number(pedido?.surtidor_id) || null;
  const enCentral = (p) => (p.existencias || [])
    .find((x) => (surtidorId ? Number(x.sucursal_id) === surtidorId : x.es_central))?.existencia ?? 0;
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
const listaSinExistencia = (lista) => `<ul class="lista-diferencias">${lista
  .map((r) => `<li><span>${escaparHtml(r.descripcion)}</span><b>se mandan ${r.cantidad}, hay ${Math.max(0, r.existencia)}</b></li>`)
  .join('')}</ul>`;

async function confirmarEnvioApoyo() {
  if (!await capturaLista()) return;
  const apoyo = Apoyos.actual;
  if (apoyo.renglones.length === 0) return aviso('El apoyo no tiene productos', 'error');
  const sinExistencia = apoyo.renglones
    .filter((r) => r.usa_inventario && r.cantidad > r.existencia_origen + 1e-9)
    .map((r) => ({ descripcion: r.descripcion, cantidad: r.cantidad, existencia: r.existencia_origen }));
  // Lo que la otra farmacia pidió y no va (o va incompleto): se queda pendiente para el siguiente apoyo
  const quedan = apoyo.renglones.filter((r) => r.pendiente > r.cantidad + 1e-9).length + (apoyo.pendiente_fuera || []).length;
  const modal = abrirModal(`
    <h3>Enviar apoyo a ${escaparHtml(apoyo.destino)}</h3>
    <p>Se van a mandar <b>${apoyo.piezas} pieza(s)</b> de <b>${apoyo.renglones.length} producto(s)</b>
       por un costo de <b>${dinero(apoyo.total_costo)}</b>.</p>
    <div id="envio-faltan" class="mensaje-error" ${sinExistencia.length ? '' : 'hidden'}>
      <b>No alcanza la existencia de ${escaparHtml(apoyo.origen)}:</b>
      <div id="envio-faltan-lista">${listaSinExistencia(sinExistencia)}</div>
      Con <b>Mandar solo lo que hay</b> va hasta lo que hay (lo que está en cero se quita del apoyo) y lo que pidió
      ${escaparHtml(apoyo.destino)} y no va se queda pendiente. También puedes cerrar esta ventana y corregir las cantidades.
    </div>
    ${quedan ? `<p class="texto-pendiente">De lo que pidió ${escaparHtml(apoyo.destino)}, ${quedan} producto(s) no van completos:
       se quedan pendientes para el siguiente apoyo.</p>` : ''}
    <p>Al enviarlo, la mercancía <b>sale del inventario de ${escaparHtml(apoyo.origen)}</b> y le aparece a
       ${escaparHtml(apoyo.destino)} como pendiente de recibir. Ya no podrás modificar la lista.</p>
    <div id="envio-error" class="mensaje-error" hidden></div>
    <div class="pie" id="envio-normal" ${sinExistencia.length ? 'hidden' : ''}>
      <button class="boton" onclick="cerrarModal()">Cancelar</button>
      <button class="boton primario" id="envio-solo">Enviar</button>
      <button class="boton exito grande" id="envio-imprimir">
        <svg class="icono"><use href="#i-imprimir"/></svg>Enviar e imprimir</button>
    </div>
    <div class="pie" id="envio-ajustar" ${sinExistencia.length ? '' : 'hidden'}>
      <button class="boton" onclick="cerrarModal()">Corregir cantidades</button>
      <button class="boton primario" id="envio-ajustar-solo">Mandar solo lo que hay</button>
      <button class="boton exito grande" id="envio-ajustar-imprimir">
        <svg class="icono"><use href="#i-imprimir"/></svg>Mandar lo que hay e imprimir</button>
    </div>`);

  // La existencia pudo cambiar mientras tanto (una venta): el servidor lo vuelve a revisar
  function ofrecerAjuste(lista) {
    modal.querySelector('#envio-faltan-lista').innerHTML = listaSinExistencia(lista);
    modal.querySelector('#envio-faltan').hidden = false;
    modal.querySelector('#envio-normal').hidden = true;
    modal.querySelector('#envio-ajustar').hidden = false;
  }

  async function enviar(imprimir, ajustar) {
    const errorEl = modal.querySelector('#envio-error');
    errorEl.hidden = true;
    try {
      await guardarNotaApoyo();
      const enviado = await api(`/api/apoyos/${apoyo.id}/enviar`, { method: 'POST', body: ajustar ? { ajustar: true } : {} });
      cerrarModal();
      const siguen = (enviado.quedan_pendientes || []).length;
      aviso(`Apoyo folio ${enviado.folio} enviado a ${enviado.destino}${siguen
        ? `. Siguen pendientes ${siguen} producto(s) de lo que pidió, para el siguiente apoyo` : ''}`, 'exito', siguen ? 7000 : 4000);
      pintarApoyo(enviado);
      if (imprimir) imprimirApoyo(enviado);
    } catch (err) {
      if (err.datos?.sin_existencia?.length && !ajustar) {
        ofrecerAjuste(err.datos.sin_existencia);
        return;
      }
      errorEl.textContent = err.message;
      errorEl.hidden = false;
      // Se vuelve a leer: lo que se ajustó pudo haber quedado guardado aunque el envío no
      const fresco = await api('/api/apoyos/' + apoyo.id).catch(() => null);
      if (fresco && Apoyos.actual && Apoyos.actual.id === apoyo.id) {
        if (fresco.estado === 'borrador') refrescarApoyo(fresco);
        else {
          cerrarModal();
          pintarApoyo(fresco);
        }
      }
    }
  }
  noEscanearAqui(modal);
  modal.querySelector('#envio-solo').addEventListener('click', () => enviar(false, false));
  modal.querySelector('#envio-imprimir').addEventListener('click', () => enviar(true, false));
  modal.querySelector('#envio-ajustar-solo').addEventListener('click', () => enviar(false, true));
  modal.querySelector('#envio-ajustar-imprimir').addEventListener('click', () => enviar(true, true));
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
      borrarRecepcion(apoyo.id); // lo que se llevaba contado de ese apoyo ya no sirve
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
//  Pedidos (lo que una farmacia le pide a otra; casi siempre una sucursal a la central)
// ============================================================
// surtidorId: a quién se le pide un pedido nuevo (si no se dice, a la central)
async function abrirPedido(id = null, surtidorId = null) {
  try {
    const pedido = id
      ? await api('/api/pedidos/' + id)
      : await api('/api/pedidos', { method: 'POST', body: surtidorId ? { surtidor_id: surtidorId } : {} });
    pintarPedido(pedido);
  } catch (err) {
    aviso(err.message, 'error', 5000);
  }
}

const pedidoConExistencias = (pedido) => pedido.estado === 'borrador' || pedido.estado === 'enviado';
const pedidoEditable = (pedido) => (pedido.estado === 'borrador' || pedido.estado === 'enviado') && pedido.sucursal_id === App.usuario.sucursal_id;
// Esta farmacia es a la que se le pidió y todavía le falta mandar algo
const meTocaSurtir = (pedido) => porSurtir(pedido) && pedido.sucursal_id !== App.usuario.sucursal_id
  && Number(pedido.surtidor_id) === Number(App.usuario.sucursal_id);

function filasPedido(pedido, editable) {
  if (pedido.renglones.length === 0) {
    return `<tr><td colspan="8" class="vacio">${editable
      ? 'Escanea o busca (F3) los productos que quieres pedir, o usa Sugerencias.' : 'El pedido no tiene productos.'}</td></tr>`;
  }
  const conExistencias = pedidoConExistencias(pedido);
  const seguimiento = pedido.estado !== 'borrador';
  const surtir = meTocaSurtir(pedido);
  return pedido.renglones
    .map((r) => {
      let accion = '<td></td>';
      if (editable) {
        accion = `<td><button class="boton-quitar" data-accion="quitar-renglon-pedido" data-id="${r.id}"
          title="${r.cantidad_surtida > 0 ? 'Ya no esperar lo que falta (se queda con lo que ya te mandaron)' : 'Quitar'}">
          <svg class="icono"><use href="#i-basura"/></svg></button></td>`;
      } else if (surtir && r.pendiente > 0) {
        accion = `<td><button class="boton chico peligro-suave" data-accion="baja-renglon-pedido" data-id="${r.producto_id}"
          title="Ya no se le va a mandar lo que falta">Dar de baja</button></td>`;
      }
      return `<tr data-renglon="${r.id}">
        <td>${escaparHtml(r.codigo_barras || '—')}</td>
        <td>${escaparHtml(r.descripcion)}</td>
        <td class="num">${editable
          ? `<input type="number" class="cantidad" step="any" min="0" value="${r.cantidad}" aria-label="Cantidad">`
          : r.cantidad}</td>
        ${conExistencias
          ? `<td class="num existencia-ref">${r.existencia_sucursal ?? '—'}</td>
             <td class="num existencia-ref">${r.existencia_surtidor ?? '—'}</td>`
          : ''}
        ${seguimiento
          ? `<td class="num ${r.cantidad_surtida >= r.cantidad ? 'texto-verde' : ''}">${r.cantidad_surtida}</td>
             <td class="num">${r.pendiente > 0 ? `<b class="texto-pendiente">${r.pendiente}</b>` : '—'}</td>`
          : ''}
        ${accion}
      </tr>`;
    })
    .join('');
}

// Los apoyos que le han llevado algo a este pedido
function apoyosDelPedido(pedido) {
  if (!(pedido.apoyos || []).length) return '';
  return `<div class="dato-secundario"><span>Apoyos que le llevan</span></div>
    <div class="apoyos-del-pedido">${pedido.apoyos.map((a) => `<button class="boton chico" data-accion="ver-apoyo" data-id="${a.id}"
      title="${a.estado === 'recibido' ? 'Ya se recibió' : 'En camino'}">Folio ${a.folio} · ${a.piezas} pza · ${escaparHtml(ETIQUETA_ESTADO[a.estado] || a.estado)}</button>`).join('')}</div>`;
}

function totalesPedido(pedido) {
  if (pedido.estado === 'borrador') return '';
  return `<div class="dato-secundario"><span>Ya mandado</span><b id="pedido-mandado">${pedido.piezas_surtidas}</b></div>
    <div class="dato-secundario"><span>Pendiente</span><b id="pedido-pendiente" class="${pedido.piezas_pendientes > 0 ? 'texto-pendiente' : ''}">${pedido.piezas_pendientes}</b></div>`;
}

function pintarPedido(pedido) {
  Apoyos.pedidoActual = pedido;
  Apoyos.actual = null;
  Recepcion = null;
  const editable = pedidoEditable(pedido);
  const surtir = meTocaSurtir(pedido);
  const seguimiento = pedido.estado !== 'borrador';
  const surtidor = pedido.surtidor || 'la central';

  mostrarEditorApoyos(`
    <div class="encabezado-apoyo">
      <button class="boton" data-accion="volver-inicio"><svg class="icono"><use href="#i-atras"/></svg>Volver</button>
      <h2>Pedido folio ${pedido.folio}</h2>
      <span class="rumbo">De <b>${escaparHtml(pedido.sucursal)}</b> para <b>${escaparHtml(surtidor)}</b></span>
      ${chip(pedido.estado, etiquetaPedido(pedido))}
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
                   <th class="num" title="Existencia de hoy">Hay en<br><small>${escaparHtml(surtidor)}</small></th>`
                : ''}
              ${seguimiento ? '<th class="num">Ya mandado</th><th class="num">Pendiente</th>' : ''}<th></th>
            </tr></thead>
            <tbody id="pedido-cuerpo">${filasPedido(pedido, editable)}</tbody>
          </table>
        </div>
      </div>
      <aside class="panel-apoyo" id="pedido-panel">
        <div class="etiqueta-total">PIEZAS PEDIDAS</div>
        <div class="total-grande" id="pedido-piezas">${pedido.piezas}</div>
        <div class="dato-secundario"><span>Productos distintos</span><b id="pedido-productos">${pedido.renglones.length}</b></div>
        <div id="pedido-totales">${totalesPedido(pedido)}</div>
        <div class="dato-secundario"><span>Lo armó</span><b>${escaparHtml(pedido.creador)}</b></div>
        ${pedido.enviado ? `<div class="dato-secundario"><span>Enviado</span><b>${escaparHtml(pedido.enviado)}</b></div>` : ''}
        ${apoyosDelPedido(pedido)}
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
               <svg class="icono"><use href="#i-enviar"/></svg>${pedido.estado === 'enviado' ? 'Actualizar pedido' : `Mandar pedido a ${escaparHtml(surtidor)}`}</button>
             <button class="boton peligro-suave" data-accion="cancelar-pedido">
               <svg class="icono"><use href="#i-x"/></svg>${pedido.piezas_surtidas > 0 ? 'Cerrar el pedido' : 'Cancelar pedido'}</button>`
          : ''}
        ${surtir
          ? `<button class="boton exito grande" data-accion="surtir-pedido">
               <svg class="icono"><use href="#i-apoyos"/></svg>Surtir lo pendiente de este pedido</button>`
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
  repintarRenglones('pedido-cuerpo', filasPedido(pedido, pedidoEditable(pedido)), renglonNuevo);
  document.getElementById('pedido-piezas').textContent = pedido.piezas;
  document.getElementById('pedido-productos').textContent = pedido.renglones.length;
  const totales = document.getElementById('pedido-totales');
  if (totales) totales.innerHTML = totalesPedido(pedido);
}

// La farmacia a la que se le pidió ya no le va a mandar lo que falta de un producto
async function bajaDeRenglonPedido(productoId) {
  const pedido = Apoyos.pedidoActual;
  const renglon = pedido?.renglones.find((r) => Number(r.producto_id) === Number(productoId));
  if (!renglon) return;
  const confirmado = await confirmar({
    titulo: `Dar de baja "${renglon.descripcion}"`,
    mensaje: `${pedido.sucursal} espera ${renglon.pendiente} más y ya no se le va a mandar: deja de estar pendiente en este pedido y queda anotado quién lo dio de baja.`,
    boton: 'Dar de baja', peligro: true, enfocarNo: true,
  });
  if (!confirmado) return;
  try {
    await api('/api/pedidos/pendientes/baja', {
      method: 'POST', body: { sucursal_id: pedido.sucursal_id, producto_id: renglon.producto_id, pedido_id: pedido.id },
    });
    aviso(`"${renglon.descripcion}" ya no está pendiente`, 'exito');
    const fresco = await api('/api/pedidos/' + pedido.id);
    if (Apoyos.pedidoActual && Apoyos.pedidoActual.id === pedido.id) pintarPedido(fresco);
  } catch (err) {
    aviso(err.message, 'error', 5000);
  }
}

async function mostrarSugerencias() {
  let filas;
  try {
    filas = await api('/api/pedidos/sugerencias');
  } catch (err) {
    return aviso(err.message, 'error', 5000);
  }
  const modal = abrirModal(`
    <h3>Lo que conviene pedir</h3>
    <p>Productos que están en cero o por debajo de su mínimo en ${escaparHtml(App.usuario.sucursal)},
       con lo que se vendió en los últimos 7 días. A lo que conviene pedir ya se le restó lo que pediste y no te ha
       llegado, y lo que viene en camino.</p>
    ${filas.length === 0
      ? '<p class="vacio">No hay nada en cero ni bajo mínimo. 👍</p>'
      : `<div class="contenedor-tabla" style="max-height:46vh;overflow-y:auto">
          <table class="tabla">
            <thead><tr><th><input type="checkbox" id="sug-todos" aria-label="Seleccionar todos"></th>
              <th>Descripción</th><th class="num">Tengo</th><th class="num">Vendí (7 días)</th>
              <th class="num" title="Lo que ya pediste y no te ha llegado / lo que viene en camino">Ya pedido / en camino</th>
              <th class="num">Pedir</th></tr></thead>
            <tbody>
              ${filas.map((f) => `<tr>
                <td><input type="checkbox" class="sug-marca" data-id="${f.producto_id}"
                     ${f.existencia <= 0 && f.cantidad_sugerida > 0 ? 'checked' : ''} aria-label="Incluir"></td>
                <td>${escaparHtml(f.descripcion)}</td>
                <td class="num ${f.existencia <= 0 ? 'texto-rojo' : ''}">${f.existencia}</td>
                <td class="num">${f.vendidos_semana}</td>
                <td class="num existencia-ref">${f.ya_pedido || f.en_camino ? `${f.ya_pedido} / ${f.en_camino}` : '—'}</td>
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
  const surtidor = escaparHtml(pedido.surtidor || 'la central');
  // Si ya le llegó una parte, el pedido se cierra con eso (ya no se espera lo que faltaba)
  const parcial = pedido.estado === 'enviado' && pedido.piezas_surtidas > 0;
  const modal = abrirModal(`
    <h3>${parcial ? 'Cerrar' : 'Cancelar'} el pedido folio ${pedido.folio}</h3>
    <p>${parcial
      ? `A este pedido ya le mandaron <b>${pedido.piezas_surtidas} pieza(s)</b>. Se cierra con lo que ya te mandaron y
         ${surtidor} deja de surtir lo que falta (${pedido.piezas_pendientes} pieza(s)).`
      : `Se va a cancelar este pedido. ${surtidor} dejará de surtirlo.`}</p>
    <div id="pedido-cancel-error" class="mensaje-error" hidden></div>
    <div class="pie">
      <button class="boton" onclick="cerrarModal()">${parcial ? 'No cerrarlo' : 'No cancelar'}</button>
      <button class="boton peligro" id="pedido-cancel-confirmar">${parcial ? 'Sí, cerrarlo así' : 'Sí, cancelar'}</button>
    </div>`);

  modal.querySelector('#pedido-cancel-confirmar').addEventListener('click', async () => {
    const errorEl = modal.querySelector('#pedido-cancel-error');
    errorEl.hidden = true;
    try {
      const resultado = await api(`/api/pedidos/${pedido.id}/cancelar`, { method: 'POST' });
      cerrarModal();
      aviso(resultado.cerrado ? 'Pedido cerrado con lo que ya te mandaron' : 'Pedido cancelado', 'exito');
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
  const surtidor = escaparHtml(pedido.surtidor || 'la central');
  const modal = abrirModal(`
    <h3>${pedido.estado === 'enviado' ? 'Actualizar pedido' : `Mandar el pedido a ${surtidor}`}</h3>
    <p>Se van a pedir <b>${pedido.piezas} pieza(s)</b> de <b>${pedido.renglones.length} producto(s)</b>.
       ${pedido.estado === 'enviado'
         ? `Los cambios se guardan para que ${surtidor} los tome en el siguiente apoyo.`
         : `${surtidor} lo verá al momento y armará el apoyo con lo que tenga; lo que no tenga se queda pendiente.`}</p>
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
      aviso(pedido.estado === 'enviado' ? 'Pedido actualizado' : `Pedido enviado a ${enviado.surtidor || 'la central'}`, 'exito');
      pintarPedido(enviado);
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
    }
  });
}

// ============================================================
//  Impresión: en la impresora de tickets (lo normal: las farmacias no tienen impresora de hoja carta) o, por si
//  acaso, en hoja tamaño carta (sin impresora de documentos elegida sale la ventana de imprimir: otra impresora o PDF)
// ============================================================
function imprimirDocumento(html) {
  Impresion.documento(html);
}

// El botón Imprimir pregunta cómo; con Enter sale el ticket
async function elegirImpresion(que, documento) {
  if (!documento) return;
  const respuesta = await confirmar({
    titulo: `Imprimir ${que === 'pedido' ? 'pedido' : 'apoyo'} folio ${documento.folio}`,
    mensaje: 'Sale en la impresora de tickets. Si hace falta en hoja tamaño carta (o guardarlo en PDF), elige Hoja carta.',
    boton: 'Imprimir ticket',
    otro: 'Hoja carta',
  });
  if (!respuesta) return;
  // Lo más nuevo que se tenga de ese mismo documento (pudo cambiar mientras se elegía)
  const vigente = que === 'pedido' ? Apoyos.pedidoActual : Apoyos.actual;
  const aImprimir = vigente && vigente.id === documento.id ? vigente : documento;
  const formato = respuesta === 'otro' ? 'carta' : 'ticket';
  if (que === 'pedido') imprimirPedido(aImprimir, formato);
  else imprimirApoyo(aImprimir, formato);
}

const difiere = (a, b) => Math.abs((Number(a) || 0) - (Number(b) || 0)) > 0.0005;

// El ticket del apoyo: lo que va en la caja, para revisarlo al recibir
function ticketApoyo(apoyo) {
  const fila = Impresion.filaTicket;
  const piezas = Impresion.cantidad;
  const recibido = apoyo.estado === 'recibido';
  const surte = textoSurte(apoyo);
  const renglones = apoyo.renglones.map((r) => {
    const detalle = [
      escaparHtml(r.codigo_barras || ''),
      Number(r.cantidad) !== 1 ? `${piezas(r.cantidad)} x ${dinero(r.precio_costo)}` : '',
      recibido && difiere(r.cantidad_recibida, r.cantidad) ? `<b>llegaron ${piezas(r.cantidad_recibida ?? 0)}</b>` : '',
    ].filter(Boolean).join(' · ');
    return `<tr><td class="t-cant">${piezas(r.cantidad)}</td><td>${escaparHtml(r.descripcion)}</td><td class="num">${dinero(r.importe)}</td></tr>`
      + (detalle ? `<tr class="t-precio"><td></td><td colspan="2">${detalle}</td></tr>` : '');
  }).join('');
  return `${Impresion.encabezadoTicket({ sucursal_id: apoyo.origen_id, sucursal: apoyo.origen, direccion: apoyo.origen_direccion, telefono: apoyo.origen_telefono })}
    <div class="t-titulo">APOYO DE MERCANCÍA</div>
    ${fila('Folio', `<b>${escaparHtml(String(apoyo.folio))}</b>`)}
    ${fila('Estado', escaparHtml(ETIQUETA_ESTADO[apoyo.estado] || apoyo.estado))}
    ${fila('Manda', `<b>${escaparHtml(apoyo.origen)}</b>`)}
    ${fila('Recibe', `<b>${escaparHtml(apoyo.destino)}</b>`)}
    ${surte ? `<div class="t-aclaracion">${escaparHtml(surte)}</div>` : ''}
    ${fila('Armó', escaparHtml(apoyo.creador || ''))}
    ${apoyo.enviado ? fila('Enviado', escaparHtml(Impresion.fechaHora(apoyo.enviado))) : ''}
    ${recibido && apoyo.recibido ? fila('Recibido', escaparHtml(Impresion.fechaHora(apoyo.recibido))) : ''}
    ${recibido && apoyo.receptor ? fila('Recibió', escaparHtml(apoyo.receptor)) : ''}
    <hr class="t-sep">
    <table class="t-partidas">
      <thead><tr><th>Cant.</th><th>Descripción</th><th class="num">Costo</th></tr></thead>
      <tbody>${renglones || '<tr><td colspan="3">Sin productos</td></tr>'}</tbody>
    </table>
    <hr class="t-sep">
    ${fila('Productos', String(apoyo.renglones.length))}
    ${fila('Piezas', piezas(apoyo.piezas))}
    ${recibido ? fila('Piezas que llegaron', `<b>${piezas(apoyo.piezas_recibidas)}</b>`) : ''}
    ${fila('Valor a precio público', dinero(apoyo.total_publico))}
    <div class="t-total"><span>COSTO</span><span>${dinero(apoyo.total_costo)}</span></div>
    ${apoyo.nota ? `<div class="t-nota">${escaparHtml(apoyo.nota)}</div>` : ''}
    <div class="t-firma">Entregó — ${escaparHtml(apoyo.origen)}</div>
    <div class="t-firma">Recibió — ${escaparHtml(apoyo.destino)}</div>
    <hr class="t-sep">
    ${Impresion.pieTicket({ conMensaje: false })}`;
}

function imprimirApoyo(apoyo, formato = 'ticket') {
  if (formato !== 'carta') return Impresion.ticket(ticketApoyo(apoyo));
  const mostrarRecibido = apoyo.estado === 'recibido';
  imprimirDocumento(`
    <div class="doc-encabezado">
      <div>
        <h2>APOYO DE MERCANCÍA</h2>
        <div class="doc-datos">
          <b>Folio ${apoyo.folio}</b> — ${ETIQUETA_ESTADO[apoyo.estado] || apoyo.estado}<br>
          Manda: <b>${escaparHtml(apoyo.origen)}</b><br>
          Recibe: <b>${escaparHtml(apoyo.destino)}</b>
          ${textoSurte(apoyo) ? `<br>${escaparHtml(textoSurte(apoyo))}` : ''}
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

// El ticket del pedido: qué se pidió y, ya mandado, qué falta
function ticketPedido(pedido) {
  const fila = Impresion.filaTicket;
  const piezas = Impresion.cantidad;
  const enviado = pedido.estado !== 'borrador';
  const columnas = enviado ? 3 : 2;
  const renglones = pedido.renglones.map((r) => {
    const detalle = [
      escaparHtml(r.codigo_barras || ''),
      enviado && Number(r.cantidad_surtida) > 0 ? `mandado ${piezas(Math.min(r.cantidad_surtida, r.cantidad))}` : '',
    ].filter(Boolean).join(' · ');
    return `<tr><td class="t-cant">${piezas(r.cantidad)}</td><td>${escaparHtml(r.descripcion)}</td>`
      + (enviado ? `<td class="num">${Number(r.pendiente) > 0 ? piezas(r.pendiente) : '—'}</td>` : '')
      + '</tr>'
      + (detalle ? `<tr class="t-precio"><td></td><td colspan="${columnas - 1}">${detalle}</td></tr>` : '');
  }).join('');
  const apoyos = (pedido.apoyos || []).map((a) => fila(`Apoyo folio ${escaparHtml(String(a.folio))}`,
    `${piezas(a.piezas)} pza · ${escaparHtml(ETIQUETA_ESTADO[a.estado] || a.estado)}`)).join('');
  return `${Impresion.encabezadoTicket({ sucursal_id: pedido.sucursal_id, sucursal: pedido.sucursal })}
    <div class="t-titulo">PEDIDO DE APOYO</div>
    ${fila('Folio', `<b>${escaparHtml(String(pedido.folio))}</b>`)}
    ${fila('Estado', escaparHtml(etiquetaPedido(pedido) || ETIQUETA_ESTADO[pedido.estado] || pedido.estado))}
    ${fila('Pide', `<b>${escaparHtml(pedido.sucursal)}</b>`)}
    ${fila('Pide a', `<b>${escaparHtml(pedido.surtidor || 'la central')}</b>`)}
    ${fila('Lo armó', escaparHtml(pedido.creador || ''))}
    ${pedido.enviado ? fila('Enviado', escaparHtml(Impresion.fechaHora(pedido.enviado))) : ''}
    <hr class="t-sep">
    <table class="t-partidas">
      <thead><tr><th>Pide</th><th>Descripción</th>${enviado ? '<th class="num">Falta</th>' : ''}</tr></thead>
      <tbody>${renglones || `<tr><td colspan="${columnas}">Sin productos</td></tr>`}</tbody>
    </table>
    <hr class="t-sep">
    ${fila('Productos', String(pedido.renglones.length))}
    ${fila('Piezas pedidas', piezas(pedido.piezas))}
    ${enviado ? fila('Ya mandado', piezas(pedido.piezas_surtidas ?? 0)) : ''}
    ${enviado ? fila('<b>Falta que manden</b>', `<b>${piezas(pedido.piezas_pendientes ?? 0)}</b>`) : ''}
    ${apoyos ? `<div class="t-subseccion">Apoyos que le llevan</div>${apoyos}` : ''}
    ${pedido.nota ? `<div class="t-nota">${escaparHtml(pedido.nota)}</div>` : ''}
    <hr class="t-sep">
    ${Impresion.pieTicket({ conMensaje: false })}`;
}

function imprimirPedido(pedido, formato = 'ticket') {
  if (formato !== 'carta') return Impresion.ticket(ticketPedido(pedido));
  imprimirDocumento(`
    <div class="doc-encabezado">
      <div>
        <h2>PEDIDO DE APOYO</h2>
        <div class="doc-datos">
          <b>Folio ${pedido.folio}</b> — ${escaparHtml(etiquetaPedido(pedido) || ETIQUETA_ESTADO[pedido.estado] || pedido.estado)}<br>
          Pide: <b>${escaparHtml(pedido.sucursal)}</b><br>
          Pide a: <b>${escaparHtml(pedido.surtidor || 'la central')}</b>
        </div>
      </div>
      <div class="doc-datos" style="text-align:right">
        Lo armó: ${escaparHtml(pedido.creador)}<br>
        ${pedido.enviado ? `Enviado: ${escaparHtml(pedido.enviado)}<br>` : ''}Impreso: ${new Date().toLocaleString('es-MX')}
      </div>
    </div>
    <table>
      <thead><tr><th>#</th><th>Código de barras</th><th>Descripción</th>
        <th class="num">Pedido</th><th class="num">Mandado</th><th class="num">Pendiente</th></tr></thead>
      <tbody>
        ${pedido.renglones
          .map((r, i) => `<tr>
            <td>${i + 1}</td>
            <td>${escaparHtml(r.codigo_barras || '')}</td>
            <td>${escaparHtml(r.descripcion)}</td>
            <td class="num">${r.cantidad}</td>
            <td class="num">${r.cantidad_surtida}</td>
            <td class="num">${r.pendiente > 0 ? r.pendiente : ''}</td>
          </tr>`)
          .join('')}
      </tbody>
      <tfoot><tr><td colspan="3">TOTAL — ${pedido.renglones.length} producto(s)</td>
        <td class="num">${pedido.piezas}</td><td class="num">${pedido.piezas_surtidas ?? ''}</td>
        <td class="num">${pedido.piezas_pendientes || ''}</td></tr></tfoot>
    </table>
    ${(pedido.apoyos || []).length ? `<p style="margin-top:8px;font-size:11px"><b>Apoyos:</b> ${pedido.apoyos
      .map((a) => `folio ${a.folio} (${a.piezas} pza, ${escaparHtml(ETIQUETA_ESTADO[a.estado] || a.estado)})`).join(', ')}</p>` : ''}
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
  const id = Number(tarjeta.dataset.id);
  if (accion === 'abrir-apoyo') abrirApoyoHacia(id);
  if (accion === 'surtir-pendiente') abrirApoyoHacia(id, { pendientes: true });
  if (accion === 'pedir-a') abrirPedido(null, id);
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
    case 'armar-apoyo': abrirApoyoHacia(Number(boton.dataset.sucursal), { pedidoId: id }); break;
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
    case 'imprimir-apoyo': capturaLista().then((bien) => { if (bien) elegirImpresion('apoyo', Apoyos.actual); }); break;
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
    case 'imprimir-pedido': capturaLista().then((bien) => { if (bien) elegirImpresion('pedido', Apoyos.pedidoActual); }); break;
    // Lo que la otra farmacia pidió y no va en el apoyo
    case 'cargar-pendiente': cargarPendienteEnApoyo(); break;
    case 'agregar-pendiente':
      guardarEnOrden({ producto_id: Number(boton.dataset.id), nombre: boton.dataset.nombre, cantidad: Number(boton.dataset.cantidad) });
      break;
    case 'baja-pendiente': bajaDePendiente(Number(boton.dataset.id)); break;
    // El pedido, visto por la farmacia a la que se le pidió
    case 'surtir-pedido': {
      const pedido = Apoyos.pedidoActual;
      if (pedido) abrirApoyoHacia(pedido.sucursal_id, { pedidoId: pedido.id });
      break;
    }
    case 'baja-renglon-pedido': bajaDeRenglonPedido(Number(boton.dataset.id)); break;
    case 'ver-apoyo': verApoyo(Number(boton.dataset.id)); break;
    // La revisión de lo que llegó
    case 'terminar-recepcion': terminarRecepcion(); break;
    case 'reiniciar-recepcion': reiniciarRecepcion(); break;
    case 'quitar-extra':
      if (Recepcion) {
        Recepcion.extras = Recepcion.extras.filter((x) => Number(x.producto_id) !== Number(boton.dataset.id));
        guardarRecepcion();
        pintarRecepcion();
      }
      break;
    case 'quitar-codigos':
      if (Recepcion) {
        Recepcion.noEncontrados = [];
        guardarRecepcion();
        pintarRecepcion();
      }
      break;
  }
});

document.getElementById('apoyos-editor').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  if (e.target.id === 'recibir-codigo') {
    e.preventDefault();
    const codigo = e.target.value.trim();
    e.target.value = '';
    if (codigo) contarEnRecepcion(codigo);
  } else if (e.target.classList?.contains('llegaron')) {
    e.preventDefault();
    guardarLlegaron(e.target);
    document.getElementById('recibir-codigo')?.focus();
  } else if (e.target === entradaCaptura()) {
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
  if (e.target.classList?.contains('llegaron')) guardarLlegaron(e.target);
  else if (filaDeCantidad(e.target)) guardarCantidadEscrita(e.target);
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
