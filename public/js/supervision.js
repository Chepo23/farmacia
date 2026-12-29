// Movimientos (administradores y jefe): los movimientos de inventario como en Eleventa y el
// inventario de la semana. El jefe además ve el resumen de todas las sucursales (con lo vendido hoy), las
// recomendaciones de qué pedir,
// revisa cada semana el inventario de cada farmacia, consulta y reimprime los cortes de todas las
// farmacias, ve los créditos de clientes y el registro de cambios. Sus reportes de ventas de todas
// las farmacias están en la pestaña Reportes.
const Sup = {
  vista: null,
  filtros: null,
  movs: { lista: [], siguiente: 0 },
  cambios: { lista: [], siguiente: 0 },
  conteo: null,
};

const SUP_CLASES = {
  venta: 'Venta', entrada: 'Entrada', salida: 'Salida', ajuste: 'Ajuste', apoyo: 'Apoyo', conteo: 'Conteo',
  cancelacion: 'Venta cancelada', devolucion: 'Devolución', recepcion: 'Recepción', alta: 'Alta de producto', prestamo: 'Préstamo',
};
const SUP_LISTAS = {
  bajo_minimo: 'Bajo mínimo', agotados: 'Agotados', negativos: 'Existencia negativa', sin_movimiento: 'Sin movimiento (60 días)', valor: 'De más valor',
};
const SUP_ESTADOS_CONTEO = { abierto: ['Contando', 'enviado'], por_autorizar: ['Falta ajustar', 'faltante'], cerrado: ['Terminado', 'recibido'], cancelado: ['Cancelado', 'cancelado'] };

const supEsJefe = () => Number(App.usuario?.jefe) === 1;
const supNumero = (n) => String(Math.round((Number(n) || 0) * 1000) / 1000);
const supDia = (dias = 0) => {
  const fecha = new Date();
  fecha.setDate(fecha.getDate() + dias);
  return fecha.toLocaleDateString('en-CA');
};
// "2026-11-08T18:30:00Z" (central) o "2026-11-08 12:30:00" (esta computadora)
function supFecha(texto) {
  const valor = String(texto || '');
  const fecha = new Date(valor.includes('T') ? valor : valor.replace(' ', 'T'));
  if (Number.isNaN(fecha.getTime())) return valor;
  return fecha.toLocaleString('es-MX', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
// Cuándo se contó un inventario: "el 28 dic, 7:08 p.m." si fue de una vez, o "del … al …"
function supCuandoContaron(c) {
  const inicio = supFecha(c.inicio);
  const fin = supFecha(c.fin);
  return inicio === fin ? `el ${inicio}` : `del ${inicio} al ${fin}`;
}
const supDiaCorto =(dia) => new Date(`${dia}T12:00:00`).toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'short' });

function mostrarVistaSup(vista) {
  const permitidas = supEsJefe() ? ['resumen', 'recomendaciones', 'gastos', 'movimientos', 'conteos', 'semana', 'cortes', 'creditos', 'cambios'] : ['movimientos', 'conteos'];
  Sup.vista = permitidas.includes(vista) ? vista : permitidas[0];
  document.querySelectorAll('.vista-sup').forEach((v) => { v.hidden = v.id !== `sup-${Sup.vista}`; });
  document.querySelectorAll('[data-vista-sup]').forEach((b) => b.classList.toggle('primario', b.dataset.vistaSup === Sup.vista));
  if (Sup.vista === 'resumen') cargarResumenSup();
  if (Sup.vista === 'recomendaciones') cargarRecomendacionesSup();
  if (Sup.vista === 'gastos') cargarGastosSup();
  if (Sup.vista === 'movimientos') cargarMovimientosSup();
  if (Sup.vista === 'conteos') cargarConteosSup();
  if (Sup.vista === 'semana') cargarSemanaSup();
  if (Sup.vista === 'cambios') cargarCambiosSup();
  if (Sup.vista === 'cortes') cargarCortesSup();
  if (Sup.vista === 'creditos') cargarCreditosSup();
}

async function prepararFiltrosSup() {
  if (Sup.filtros) return;
  Sup.filtros = await api('/api/movimientos/filtros');
  const opcionesSucursal = (Sup.filtros.jefe ? '<option value="">Todas las sucursales</option>' : '')
    + Sup.filtros.sucursales.map((s) => `<option value="${s.id}">${escaparHtml(s.nombre)}</option>`).join('');
  const opcionesUsuario = '<option value="">Todas las personas</option>'
    + Sup.filtros.usuarios.map((u) => `<option value="${u.id}">${escaparHtml(u.nombre)}${u.activo ? '' : ' (baja)'}</option>`).join('');
  for (const id of ['sup-mov-sucursal', 'sup-cam-sucursal', 'sup-cor-sucursal', 'sup-cre-sucursal']) document.getElementById(id).innerHTML = opcionesSucursal;
  for (const id of ['sup-mov-usuario', 'sup-cam-usuario']) document.getElementById(id).innerHTML = opcionesUsuario;
  document.getElementById('sup-mov-sucursal').hidden = !Sup.filtros.jefe;
  document.getElementById('sup-gas-sucursal').innerHTML = '<option value="">Todas las farmacias</option>'
    + Sup.filtros.sucursales.map((s) => `<option value="${s.id}">${escaparHtml(s.nombre)}</option>`).join('');
  document.getElementById('sup-rec-sucursal').innerHTML = '<option value="">Todas las farmacias</option>'
    + Sup.filtros.sucursales.map((s) => `<option value="${s.id}">${escaparHtml(s.nombre)}</option>`).join('');
  document.getElementById('sup-mov-desde').value = supDia(0);
  document.getElementById('sup-mov-hasta').value = supDia(0);
  document.getElementById('sup-cam-desde').value = supDia(-6);
  document.getElementById('sup-cam-hasta').value = supDia(0);
  document.getElementById('sup-cor-desde').value = supDia(-6);
  document.getElementById('sup-cor-hasta').value = supDia(0);
}

async function abrirSupervision() {
  document.getElementById('sup-titulo').textContent = supEsJefe() ? 'Supervisión' : 'Movimientos';
  try {
    await prepararFiltrosSup();
  } catch (error) {
    aviso(error.message, 'error');
    return;
  }
  mostrarVistaSup(Sup.vista || (supEsJefe() ? 'resumen' : 'movimientos'));
}

// ---------- Resumen del jefe ----------
function supChip(s, lista, cantidad, extra = '') {
  const clase = !cantidad ? '' : lista === 'negativos' ? 'peligro' : 'alerta';
  return `<button class="sup-chip ${clase}" type="button" data-lista="${lista}" data-sucursal="${s.sucursal_id}">${SUP_LISTAS[lista]} <b>${cantidad}</b>${extra}</button>`;
}

// "28 dic"
const supFechaCorta = (dia) => new Date(`${dia}T12:00:00`).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' });
// Cuándo es un inventario: "28 dic al 3 ene" el de la semana (los de antes eran de un día)
const supCuandoConteo = (c) => (c.turno === 'semana' ? `${supFechaCorta(c.fecha)} al ${supFechaCorta(c.hasta || c.fecha)}` : supDiaCorto(c.fecha));

// Cómo va un inventario: "15 de 21 contados", "95% cuadró"
function supTextoConteo(c) {
  if (c.estado === 'abierto') return `<b>${c.contados} de ${c.productos}</b> contados`;
  if (c.estado === 'cancelado') return 'cancelado';
  if (!c.contados) return '<b class="texto-peligro">no se contó</b>';
  return `terminado · <b>${c.exactitud ?? 0}%</b> cuadró${c.contados < c.productos ? ` (${c.contados} de ${c.productos} contados)` : ''}`
    + `${c.por_autorizar ? ` · <b class="texto-peligro">${c.por_autorizar} por autorizar</b>` : ''}`;
}

// El inventario de esta semana, y la semana pasada si no se contó o se quedó a medias
function supInventarioSemana(s) {
  const i = s.inventario_semana;
  if (!i) return s.conteo_hoy ? `Inventario: ${supTextoConteo(s.conteo_hoy)}` : '<span class="texto-suave">Inventario: por empezar</span>';
  if (!i.en_lista && !i.conteo) return '<span class="texto-suave">Inventario: sin lista (ármala en Inventarios → Lista del inventario)</span>';
  const pasada = i.anterior_estado === 'no_se_hizo' ? ' · La semana pasada <b class="texto-peligro">no se contó</b>'
    : i.anterior_estado === 'incompleto' ? ` · La semana pasada se contaron <b class="texto-peligro">${i.anterior.contados} de ${i.anterior.productos}</b>` : '';
  return `Inventario de la semana: ${i.conteo ? supTextoConteo(i.conteo) : '<span class="texto-suave">por empezar</span>'}${pasada}`
    + `${i.completo ? ` · Completo: <b>${i.completo.contados} de ${i.completo.productos}</b>` : ''}`;
}

function supVentasHoy(v) {
  if (!v) return '<div class="texto-suave">Todavía sin ventas hoy.</div>';
  const corte = v.ultimo_corte;
  const diferencia = corte ? supTextoDiferencia(corte.diferencia, corte.diferencia_usd).replace(/Cuadró|Faltaron|Sobraron/g, (x) => x.toLowerCase()) : '';
  return `<div class="sup-datos">
      <span><small>Ventas hoy</small><b>${v.num_ventas}</b></span>
      <span><small>Utilidad hoy</small><b>${dinero(v.ganancia)}</b></span>
      <span><small>Ticket promedio</small><b>${dinero(v.ticket_promedio)}</b></span>
    </div>
    <div class="texto-suave">${v.cambio_semana == null ? 'Sin ventas el mismo día de la semana pasada' : `${v.cambio_semana >= 0 ? '+' : ''}${v.cambio_semana}% contra el mismo día de la semana pasada (a esta hora)`}${v.canceladas ? ` · <b class="texto-peligro">${v.canceladas} cancelada(s)</b>` : ''}</div>
    ${corte ? `<div>Último corte: ${escaparHtml(supFecha(corte.fecha))} (${escaparHtml(corte.usuario)}), ${diferencia}
      <button class="boton chico" type="button" data-ver-corte="${corte.id}">Ver</button></div>` : ''}
    ${v.creditos ? `<div>Créditos por cobrar: <b>${dinero(v.creditos)}</b> (${v.clientes_con_saldo} cliente(s))</div>` : ''}`;
}

function filaCambioSup(c) {
  return `<tr class="${c.alerta ? 'fila-alerta' : ''}">
    <td style="white-space:nowrap">${escaparHtml(supFecha(c.fecha))}</td>
    <td>${escaparHtml(c.sucursal || '')}</td>
    <td>${escaparHtml(c.usuario || '')}${c.origen === 'celular' ? ' <small class="texto-suave">(celular)</small>' : ''}${c.por_subir ? ' <small class="texto-suave">(por subir)</small>' : ''}</td>
    <td><b>${c.alerta ? '⚠ ' : ''}${escaparHtml(c.titulo)}</b></td>
    <td>${escaparHtml(c.descripcion)}</td>
  </tr>`;
}

async function cargarResumenSup({ fresco = false } = {}) {
  const caja = document.getElementById('sup-sucursales');
  if (!caja.children.length || fresco) caja.innerHTML = '<p class="texto-suave">Cargando…</p>';
  let r;
  try {
    r = await api(`/api/supervision/inicio${fresco ? '?fresco=1' : ''}`);
  } catch (error) {
    caja.innerHTML = `<div class="mensaje-error">${escaparHtml(error.message)}</div>`;
    return;
  }
  pintarAvisoSup(r.por_autorizar.length);
  document.getElementById('sup-resumen-fecha').textContent = `Inventario leído de la central: ${fechaHora(r.inventario_leido)}`;
  document.getElementById('sup-por-autorizar').innerHTML = r.por_autorizar.length ? `<div class="franja-aviso sup-autorizar">
    <b>${r.por_autorizar.length === 1 ? 'Un inventario por autorizar' : `${r.por_autorizar.length} inventarios por autorizar`}:</b>
    ${r.por_autorizar.map((c) => `<button class="boton chico" type="button" data-conteo="${c.id}">${escaparHtml(c.sucursal)} · ${escaparHtml(c.titulo || 'Inventario')} · ${escaparHtml(supCuandoConteo(c))}
      (${c.por_autorizar} diferencia(s), faltan ${dinero(c.faltante)}, sobran ${dinero(c.sobrante)})</button>`).join(' ')}
  </div>` : '';
  caja.innerHTML = r.sucursales.map((s) => `
    <div class="tarjeta sup-sucursal">
      <h3>${escaparHtml(s.sucursal)} <span>${r.ventas_disponibles ? `${dinero(s.ventas_hoy ? s.ventas_hoy.total : 0)} <small>vendido hoy</small>` : `${dinero(s.valor_costo)} <small>a costo</small>`}</span></h3>
      ${r.ventas_disponibles ? supVentasHoy(s.ventas_hoy) : ''}
      <div class="sup-datos">
        ${r.ventas_disponibles ? `<span><small>Inventario a costo</small><b>${dinero(s.valor_costo)}</b></span>` : ''}
        <span><small>Productos con existencia</small><b>${s.productos}</b></span>
        <span><small>Piezas</small><b>${supNumero(s.piezas)}</b></span>
        <span><small>A precio de venta</small><b>${dinero(s.valor_venta)}</b></span>
      </div>
      <div>${supInventarioSemana(s)}</div>
      <div class="sup-chips">
        ${supChip(s, 'bajo_minimo', s.bajo_minimo)}
        ${supChip(s, 'agotados', s.agotados)}
        ${supChip(s, 'negativos', s.negativos)}
        ${supChip(s, 'sin_movimiento', s.sin_movimiento, s.sin_movimiento ? ` · ${dinero(s.valor_sin_movimiento)}` : '')}
        <button class="sup-chip" type="button" data-lista="valor" data-sucursal="${s.sucursal_id}">De más valor</button>
      </div>
    </div>`).join('');
  document.getElementById('sup-alertas').innerHTML = r.alertas.map((c) => `<tr>
      <td style="white-space:nowrap">${escaparHtml(supFecha(c.fecha))}</td><td>${escaparHtml(c.sucursal || '')}</td>
      <td><b>${escaparHtml(c.titulo)}</b></td><td>${escaparHtml(c.descripcion)}</td><td>${escaparHtml(c.usuario || '')}</td></tr>`).join('')
    || '<tr><td colspan="5">Sin alertas en los últimos 7 días.</td></tr>';
}

async function verListaSup(sucursalId, lista) {
  const sucursal = (App.sucursales.find((s) => Number(s.id) === sucursalId) || {}).nombre || '';
  let r;
  try {
    r = await api(`/api/supervision/inventario/lista?sucursal_id=${sucursalId}&lista=${lista}`);
  } catch (error) {
    aviso(error.message, 'error');
    return;
  }
  const modal = abrirModal(`
    <h3>${escaparHtml(SUP_LISTAS[lista])} — ${escaparHtml(sucursal)}</h3>
    ${lista === 'sin_movimiento' ? '<p class="texto-suave">Productos con piezas que no se han movido en 60 días: dinero detenido.</p>' : ''}
    <div class="contenedor-tabla"><table class="tabla"><thead><tr><th>Producto</th><th>Código</th><th class="num">Existencia</th><th class="num">Mínimo</th><th class="num">Valor a costo</th><th>Último cambio</th></tr></thead>
      <tbody>${r.productos.map((p) => `<tr><td>${escaparHtml(p.descripcion)}</td><td>${escaparHtml(p.codigo_barras || '')}</td>
        <td class="num">${supNumero(p.existencia)}</td><td class="num">${supNumero(p.minimo)}</td><td class="num">${dinero(p.valor_costo)}</td>
        <td>${p.actualizado ? escaparHtml(supFecha(p.actualizado)) : ''}</td></tr>`).join('') || '<tr><td colspan="6">No hay productos en esta lista.</td></tr>'}</tbody></table></div>
    ${r.total > r.productos.length ? `<p class="texto-suave">Se muestran ${r.productos.length} de ${r.total}.</p>` : ''}
    <div class="pie"><button class="boton" data-cerrar>Cerrar</button></div>`);
  modal.classList.add('grande');
  modal.querySelector('[data-cerrar]').addEventListener('click', cerrarModal);
}

function pintarAvisoSup(n) {
  const globo = document.getElementById('aviso-supervision');
  globo.hidden = !n;
  globo.textContent = n;
}

async function revisarAvisoSup() {
  if (!supEsJefe()) return;
  try {
    pintarAvisoSup((await api('/api/conteos?estado=por_autorizar&limite=20')).length);
  } catch { /* sin conexión: se intenta más tarde */ }
}

// Las listas por fechas pintan solo lo último que se pidió: un periodo largo tarda más y su respuesta podría
// llegar después de la de otro periodo pedido más tarde. Mientras carga otro periodo no hay "Cargar más", que
// juntaría renglones del anterior
const supPedidos = {};
function supVigente(lista) {
  const mio = (supPedidos[lista] || 0) + 1;
  supPedidos[lista] = mio;
  return () => supPedidos[lista] === mio;
}

// El calendario avisa también con el año a medio escribir (0202): esa fecha todavía no se busca
const supFechaLista = (campo) => campo.type !== 'date' || !campo.value || campo.value >= '2000';

// ---------- Movimientos ----------
function filaMovimientoSup(m) {
  const cantidad = m.delta == null ? `= ${supNumero(m.cantidad)}` : `${m.delta > 0 ? '+' : '−'}${supNumero(Math.abs(m.delta))}`;
  return `<tr>
    <td style="white-space:nowrap">${escaparHtml(supFecha(m.fecha))}</td>
    <td>${escaparHtml(m.sucursal)}</td>
    <td>${escaparHtml(m.producto)}<small class="texto-suave sup-codigo">${escaparHtml(m.codigo_barras || '')}</small></td>
    <td><span class="sup-clase" data-clase="${escaparHtml(m.clase)}">${escaparHtml(SUP_CLASES[m.clase] || m.clase)}</span></td>
    <td class="num ${m.delta == null ? '' : m.delta > 0 ? 'texto-exito' : 'texto-peligro'}"><b>${cantidad}</b></td>
    <td class="num">${m.habia == null ? '—' : supNumero(m.habia)}</td>
    <td class="num"><b>${m.hay == null ? '—' : supNumero(m.hay)}</b></td>
    <td>${escaparHtml(m.usuario || '')}</td>
    <td class="sup-nota">${escaparHtml(m.nota || '')}</td>
  </tr>`;
}

async function cargarMovimientosSup({ mas = false } = {}) {
  const parametros = new URLSearchParams({
    desde: document.getElementById('sup-mov-desde').value,
    hasta: document.getElementById('sup-mov-hasta').value,
    desde_fila: mas ? Sup.movs.siguiente : 0,
  });
  for (const [campo, id] of [['sucursal_id', 'sup-mov-sucursal'], ['tipo', 'sup-mov-tipo'], ['usuario_id', 'sup-mov-usuario'], ['q', 'sup-mov-producto']]) {
    const valor = document.getElementById(id).value.trim();
    if (valor) parametros.set(campo, valor);
  }
  const cuerpo = document.getElementById('sup-mov-cuerpo');
  const vigente = supVigente('movimientos');
  if (!mas) {
    cuerpo.innerHTML = '<tr><td colspan="9">Cargando…</td></tr>';
    document.getElementById('sup-mov-mas').hidden = true;
  }
  let r;
  try {
    r = await api(`/api/movimientos?${parametros}`);
  } catch (error) {
    if (vigente()) cuerpo.innerHTML = `<tr><td colspan="9">${escaparHtml(error.message)}</td></tr>`;
    return;
  }
  if (!vigente()) return;
  const yaHabia = mas ? Sup.movs.lista.length : 0;
  Sup.movs.lista = mas ? [...Sup.movs.lista, ...r.movimientos] : r.movimientos;
  Sup.movs.siguiente = r.siguiente;
  if (r.resumen) {
    const clases = Object.entries(r.resumen.por_clase).sort((a, b) => b[1].movimientos - a[1].movimientos);
    document.getElementById('sup-mov-resumen').innerHTML = `<span class="sup-chip">Movimientos <b>${r.resumen.total}${r.resumen.parcial ? '+' : ''}</b></span>`
      + clases.map(([clase, d]) => `<span class="sup-chip">${escaparHtml(SUP_CLASES[clase] || clase)} <b>${d.movimientos}</b> · ${supNumero(d.piezas)} pzas</span>`).join('');
  }
  const avisoLocal = document.getElementById('sup-mov-aviso');
  avisoLocal.hidden = r.fuente !== 'local';
  avisoLocal.textContent = App.usuario.modo === 'central'
    ? 'Sin conexión con la central: solo se ven los movimientos hechos en esta computadora.'
    : 'Movimientos de esta computadora.';
  cuerpo.innerHTML = Sup.movs.lista.map(filaMovimientoSup).join('') || '<tr><td colspan="9">No hay movimientos con estos filtros.</td></tr>';
  // Con "Cargar más" se va a la página donde empiezan los nuevos
  if (mas && r.movimientos.length) Paginador.irA(cuerpo, Math.floor(yaHabia / Paginador.POR_PAGINA) + 1);
  document.getElementById('sup-mov-mas').hidden = !r.hay_mas;
}

// ---------- Inventarios (los de cada semana y los completos) ----------
async function cargarConteosSup() {
  const cuerpo = document.getElementById('sup-conteos-cuerpo');
  cuerpo.innerHTML = '<tr><td colspan="9">Cargando…</td></tr>';
  try {
    const conteos = await api('/api/conteos?limite=40');
    if (supEsJefe()) pintarAvisoSup(conteos.filter((c) => c.estado === 'por_autorizar').length);
    cuerpo.innerHTML = conteos.map((c) => {
      const [texto, clase] = SUP_ESTADOS_CONTEO[c.estado] || [c.estado, ''];
      return `<tr class="fila-clic ${Sup.conteo && Sup.conteo.id === c.id ? 'fila-destacada' : ''}" data-conteo="${c.id}">
        <td style="white-space:nowrap">${escaparHtml(supCuandoConteo(c))}</td><td>${escaparHtml(c.sucursal)}</td><td>${escaparHtml(c.titulo || 'Inventario')}</td><td><span class="chip ${clase}">${texto}</span></td>
        <td class="num">${c.contados} de ${c.productos}</td><td class="num">${c.contados ? `${c.exactitud}%` : '—'}</td>
        <td class="num">${c.faltante ? dinero(c.faltante) : '—'}</td><td class="num">${c.sobrante ? dinero(c.sobrante) : '—'}</td>
        <td class="num">${c.por_autorizar ? `<b class="texto-peligro">${c.por_autorizar}</b>` : '—'}</td></tr>`;
    }).join('') || '<tr><td colspan="9">Todavía no hay inventarios: se arman solos cuando una sucursal con lista abre <b>Contar</b> en el celular.</td></tr>';
  } catch (error) {
    cuerpo.innerHTML = `<tr><td colspan="9">${escaparHtml(error.message)}</td></tr>`;
  }
  if (supEsJefe()) cargarListaSup();
}

// ---------- Lista del inventario de cada farmacia (la arma el jefe) ----------
async function cargarListaSup(sucursalId = null) {
  const caja = document.getElementById('sup-lista');
  if (!caja) return;
  try {
    const id = sucursalId || (Sup.lista && Sup.lista.sucursal_id) || '';
    const [lista, departamentos] = await Promise.all([
      api(`/api/conteos/lista${id ? `?sucursal_id=${id}` : ''}`),
      Sup.departamentos ? Promise.resolve(Sup.departamentos) : api('/api/departamentos').catch(() => []),
    ]);
    Sup.lista = lista;
    Sup.departamentos = departamentos;
    pintarListaSup();
  } catch (error) {
    caja.innerHTML = `<div class="mensaje-error">${escaparHtml(error.message)}</div>`;
  }
}

function pintarListaSup() {
  const l = Sup.lista;
  const caja = document.getElementById('sup-lista');
  const deptos = (Sup.departamentos || []).map((d) => `<option value="${escaparHtml(d.nombre)}">${escaparHtml(d.nombre)}</option>`).join('');
  const otras = l.sucursales.filter((s) => s.id !== l.sucursal_id);
  caja.innerHTML = `
    <div class="sup-lista-fila">
      <label>Farmacia <select class="entrada" id="sup-lista-sucursal">${l.sucursales.map((s) => `<option value="${s.id}" ${s.id === l.sucursal_id ? 'selected' : ''}>${escaparHtml(s.nombre)}</option>`).join('')}</select></label>
    </div>
    <p class="texto-suave"><b>${l.total}</b> producto(s) en la lista${l.total ? ` · unos ${l.minutos} minutos cada semana` : ''}.
      ${l.semana && l.semana.armado ? `El inventario de esta semana ya se armó con ${l.semana.productos} producto(s): lo que cambies aquí entra en el de la semana que viene.` : 'Lo que cambies aquí entra en el inventario de esta semana.'}</p>
    <div class="sup-lista-fila">
      <input class="entrada" id="sup-lista-buscar" type="search" placeholder="Busca un producto por nombre o código para agregarlo" autocomplete="off">
      <button class="boton chico" type="button" data-lista-sup="buscar">Buscar</button>
    </div>
    <div id="sup-lista-resultados"></div>
    <div class="sup-lista-fila">
      <select class="entrada" id="sup-lista-depto"><option value="">Un departamento completo…</option>${deptos}</select>
      <button class="boton chico" type="button" data-lista-sup="depto">Agregar departamento</button>
      ${otras.length ? `<select class="entrada" id="sup-lista-copiar">${otras.map((s) => `<option value="${s.id}">La lista de ${escaparHtml(s.nombre)}</option>`).join('')}</select>
      <button class="boton chico" type="button" data-lista-sup="copiar">Copiar</button>` : ''}
    </div>
    <div class="contenedor-tabla sup-lista-tabla"><table class="tabla">
      <thead><tr><th>Producto</th><th>Código</th><th>Departamento</th><th></th></tr></thead>
      <tbody>${l.productos.map((p) => `<tr><td>${escaparHtml(p.descripcion)}</td><td>${escaparHtml(p.codigo_barras || '')}</td><td>${escaparHtml(p.departamento || '')}</td>
        <td><button class="boton chico" type="button" data-lista-quitar-sup="${p.producto_id}">Quitar</button></td></tr>`).join('')
        || '<tr><td colspan="4">Todavía no hay productos. Búscalos arriba, agrega un departamento o márcalos al consultarlos en el celular.</td></tr>'}</tbody>
    </table></div>
    ${l.total ? '<button class="boton chico peligro-suave" type="button" data-lista-sup="vaciar">Quitar todos</button>' : ''}`;
}

async function buscarListaSup() {
  const texto = document.getElementById('sup-lista-buscar').value.trim();
  const caja = document.getElementById('sup-lista-resultados');
  if (!texto) {
    caja.innerHTML = '';
    return;
  }
  caja.innerHTML = '<p class="texto-suave">Buscando…</p>';
  try {
    const enLista = new Set(Sup.lista.productos.map((p) => p.producto_id));
    const encontrados = (await api(`/api/productos/buscar?q=${encodeURIComponent(texto)}`)).filter((p) => p.usa_inventario !== false).slice(0, 20);
    caja.innerHTML = encontrados.length ? `<div class="contenedor-tabla"><table class="tabla"><tbody>${encontrados.map((p) => `<tr>
      <td>${escaparHtml(p.descripcion)}</td><td>${escaparHtml(p.codigo_barras || '')}</td><td>${escaparHtml(p.departamento || '')}</td>
      <td>${enLista.has(p.id) ? '<span class="texto-suave">Ya está</span>' : `<button class="boton chico exito" type="button" data-lista-agregar-sup="${p.id}">Agregar</button>`}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="texto-suave">No se encontró ningún producto que use inventario.</p>';
  } catch (error) {
    caja.innerHTML = `<div class="mensaje-error">${escaparHtml(error.message)}</div>`;
  }
}

async function accionListaSup(boton) {
  const l = Sup.lista;
  const sucursal = l.sucursal_id;
  const accion = boton.dataset.listaSup;
  const agregados = (r) => aviso(`Se agregaron ${r.agregados} producto(s)${r.ya_estaban ? ` (${r.ya_estaban} ya estaban)` : ''}`, 'exito');
  try {
    if (boton.dataset.listaAgregarSup) {
      Sup.lista = await api('/api/conteos/lista', { method: 'POST', body: { sucursal_id: sucursal, producto_ids: [Number(boton.dataset.listaAgregarSup)] } });
      const buscado = document.getElementById('sup-lista-buscar').value;
      pintarListaSup();
      document.getElementById('sup-lista-buscar').value = buscado;
      buscarListaSup();
      aviso('Agregado a la lista', 'exito');
      return;
    }
    if (boton.dataset.listaQuitarSup) {
      Sup.lista = await api('/api/conteos/lista/quitar', { method: 'POST', body: { sucursal_id: sucursal, producto_ids: [Number(boton.dataset.listaQuitarSup)] } });
      pintarListaSup();
      aviso('Se quitó de la lista', 'exito');
      return;
    }
    if (accion === 'buscar') {
      buscarListaSup();
      return;
    }
    if (accion === 'depto') {
      const depto = document.getElementById('sup-lista-depto').value;
      if (!depto) {
        aviso('Elige un departamento', 'error');
        return;
      }
      Sup.lista = await api('/api/conteos/lista', { method: 'POST', body: { sucursal_id: sucursal, departamento: depto } });
      agregados(Sup.lista);
      pintarListaSup();
      return;
    }
    if (accion === 'copiar') {
      Sup.lista = await api('/api/conteos/lista', { method: 'POST', body: { sucursal_id: sucursal, copiar_de: Number(document.getElementById('sup-lista-copiar').value) } });
      agregados(Sup.lista);
      pintarListaSup();
      return;
    }
    if (accion === 'vaciar') {
      const seguro = await confirmar({ titulo: 'Quitar todos', mensaje: `Se queda vacía la lista de ${l.sucursal}: no se contará nada hasta que agregues productos.`, boton: 'Quitar todos', peligro: true });
      if (!seguro) return;
      Sup.lista = await api('/api/conteos/lista/quitar', { method: 'POST', body: { sucursal_id: sucursal, todo: true } });
      pintarListaSup();
      return;
    }
  } catch (error) {
    aviso(error.message, 'error');
  }
}

async function abrirConteoSup(id) {
  const caja = document.getElementById('sup-conteo-detalle');
  caja.innerHTML = '<h3>Detalle</h3><p class="texto-suave">Cargando…</p>';
  try {
    Sup.conteo = await api(`/api/conteos/${id}`);
  } catch (error) {
    caja.innerHTML = `<h3>Detalle</h3><div class="mensaje-error">${escaparHtml(error.message)}</div>`;
    return;
  }
  pintarConteoSup();
  document.querySelectorAll('#sup-conteos-cuerpo tr').forEach((tr) => tr.classList.toggle('fila-destacada', Number(tr.dataset.conteo) === id));
}

function pintarConteoSup() {
  const c = Sup.conteo;
  const caja = document.getElementById('sup-conteo-detalle');
  const completo = c.completo;
  const diferencias = c.renglones.filter((r) => r.contado != null && r.estado !== 'cuadra');
  const resto = c.renglones.filter((r) => r.contado == null || r.estado === 'cuadra');
  const puedeAutorizar = completo && c.estado === 'por_autorizar';
  const estadoTexto = (r) => ({
    cuadra: 'Cuadró', no_contado: 'No se contó', por_contar: 'Por contar', recontar: 'Falta recontar', falta_motivo: 'Falta el motivo',
  })[r.estado] || '';
  const decisionTexto = (r) => ({ aprobado: r.decisor ? 'Ajuste aprobado' : 'Se ajustó al terminar', rechazado: 'No se ajustó' })[r.decision] || '';
  caja.innerHTML = `
    <h3>${escaparHtml(c.sucursal)} · ${escaparHtml(c.titulo || 'Inventario')} · ${escaparHtml(supCuandoConteo(c))} <span class="chip ${(SUP_ESTADOS_CONTEO[c.estado] || [])[1] || ''}">${(SUP_ESTADOS_CONTEO[c.estado] || [c.estado])[0]}</span></h3>
    <div class="sup-datos">
      <span><small>Contados</small><b>${c.contados} de ${c.productos}</b></span>
      <span><small>Cuadró</small><b>${c.contados ? `${c.exactitud ?? 0}%` : '—'}</b></span>
      <span><small>Faltan</small><b class="texto-peligro">${dinero(c.faltante)}</b></span>
      <span><small>Sobran</small><b>${dinero(c.sobrante)}</b></span>
    </div>
    ${c.terminador ? `<p class="texto-suave">Terminó ${escaparHtml(c.terminador)}${c.cerrador ? ` · revisó ${escaparHtml(c.cerrador)}` : ''}${c.nota ? ` · ${escaparHtml(c.nota)}` : ''}</p>` : ''}
    ${puedeAutorizar ? '<p class="texto-suave">Al <b>aprobar</b> el inventario se ajusta por la diferencia (se respetan las ventas hechas después de contar). Al <b>rechazar</b> no se toca. Nadie autoriza lo que él mismo contó.</p>' : ''}
    <div class="contenedor-tabla"><table class="tabla">
      <thead><tr>${puedeAutorizar ? '<th></th>' : ''}<th>Producto</th>${completo ? '<th class="num">Sistema</th>' : ''}<th class="num">Contado</th>${completo ? '<th class="num">Diferencia</th><th class="num">Valor</th>' : ''}<th>Motivo</th><th>Contó</th><th>Estado</th></tr></thead>
      <tbody>${[...diferencias, ...resto].map((r) => {
        const elegible = puedeAutorizar && r.decision === 'pendiente' && r.contado != null;
        const propio = r.contado_por === App.usuario.id;
        return `<tr>
          ${puedeAutorizar ? `<td>${elegible ? `<input type="checkbox" class="sup-elegir" data-renglon="${r.id}" ${propio ? 'disabled title="Lo contaste tú: otro jefe lo autoriza"' : 'checked'}>` : ''}</td>` : ''}
          <td>${escaparHtml(r.descripcion)}${completo && r.razon_texto ? `<small class="texto-suave sup-codigo">${escaparHtml(r.razon_texto)}</small>` : ''}</td>
          ${completo ? `<td class="num">${r.existencia_sistema == null ? '—' : supNumero(r.existencia_sistema)}</td>` : ''}
          <td class="num">${r.contado == null ? '—' : `${r.reconteos && r.primer_conteo != null && r.primer_conteo !== r.contado ? `<small class="texto-suave">${supNumero(r.primer_conteo)} → </small>` : ''}${supNumero(r.contado)}`}</td>
          ${completo ? `<td class="num ${r.diferencia < 0 ? 'texto-peligro' : r.diferencia > 0 ? 'texto-exito' : ''}">${r.diferencia ? `${r.diferencia > 0 ? '+' : '−'}${supNumero(Math.abs(r.diferencia))}` : '—'}</td>
            <td class="num">${r.valor ? `${r.valor < 0 ? '−' : '+'}${dinero(Math.abs(r.valor))}` : '—'}</td>` : ''}
          <td>${escaparHtml(r.motivo || '')}</td>
          <td>${escaparHtml(r.contador || '')}</td>
          <td>${escaparHtml(decisionTexto(r) || estadoTexto(r))}${r.decisor ? ` <small class="texto-suave">(${escaparHtml(r.decisor)})</small>` : ''}</td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>
    ${puedeAutorizar ? `<div class="acciones">
      <button class="boton exito" type="button" data-autorizar="aprobar">Aprobar ajuste de lo marcado</button>
      <button class="boton peligro" type="button" data-autorizar="rechazar">Rechazar lo marcado</button>
    </div>` : ''}`;
}

async function autorizarConteoSup(decision) {
  const c = Sup.conteo;
  const ids = [...document.querySelectorAll('#sup-conteo-detalle .sup-elegir:checked')].map((x) => Number(x.dataset.renglon));
  if (!ids.length) {
    aviso('Marca al menos una diferencia', 'error');
    return;
  }
  const elegidos = c.renglones.filter((r) => ids.includes(r.id));
  const valor = elegidos.reduce((t, r) => t + r.valor, 0);
  const confirmado = await confirmar({
    titulo: decision === 'aprobar' ? 'Aprobar ajuste del inventario' : 'Rechazar diferencias',
    mensaje: decision === 'aprobar'
      ? `Se ajusta el inventario de ${elegidos.length} producto(s) en ${c.sucursal} (${valor < 0 ? 'faltan' : 'sobran'} ${dinero(Math.abs(valor))}).`
      : `No se toca el inventario de ${elegidos.length} producto(s); se volverán a contar otro día.`,
    boton: decision === 'aprobar' ? 'Aprobar' : 'Rechazar',
    peligro: decision === 'rechazar',
  });
  if (!confirmado) return;
  try {
    Sup.conteo = await api(`/api/conteos/${c.id}/autorizar`, { method: 'POST', body: { [decision]: ids } });
    pintarConteoSup();
    aviso(decision === 'aprobar' ? 'Ajuste aplicado al inventario' : 'Diferencias rechazadas', 'exito');
    cargarConteosSup();
  } catch (error) {
    aviso(error.message, 'error');
  }
}

// ---------- Revisión semanal del inventario (como la hoja de Excel de antes) ----------
// Los productos de la lista en renglones y el inventario de cada semana en columnas (la que se revisa y las 3
// anteriores), con lo que se contó: así se ve si a un producto le falta seguido.
const SUP_ESTADO_SEMANA = { hecho: 'Contado', contando: 'Contando', pendiente: 'Pendiente', no_se_hizo: 'No se contó', sin_lista: 'Sin lista', por_venir: 'Por venir' };
const supSumarDias = (dia, n) => {
  const [a, m, d] = dia.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
};
const supCon = (n) => (n ? `${n > 0 ? '+' : '−'}${supNumero(Math.abs(n))}` : '0');

function celdaSemanaSup(x, col) {
  if (!col.conteo) return '<td class="sem-celda vacia"></td>';
  if (!x) return '<td class="sem-celda vacia" title="No estaba en la lista esa semana"></td>';
  if (x.estado === 'no_contado') return '<td class="sem-celda no-contado" title="No se contó">—</td>';
  const titulo = [
    `Sistema ${supNumero(x.sistema)}`, `contado ${supNumero(x.contado)}`,
    x.primer_conteo != null && x.primer_conteo !== x.contado ? `(la primera vez contó ${supNumero(x.primer_conteo)})` : '',
    x.motivo ? `motivo: ${x.motivo}` : '', x.contador ? `contó ${x.contador}${x.fecha ? ` el ${supFecha(x.fecha)}` : ''}` : '',
  ].filter(Boolean).join(' · ');
  if (x.estado === 'cuadra') return `<td class="sem-celda cuadra" title="${escaparHtml(titulo)}">${supNumero(x.contado)}</td>`;
  return `<td class="sem-celda ${x.estado === 'faltan' ? 'falta' : 'sobra'}" title="${escaparHtml(titulo)}">${supNumero(x.contado)}<small>${supCon(x.diferencia)}</small></td>`;
}

// Lo de un producto en las semanas anteriores: "14 dic −1 · 21 dic ✓"
function historiaSemanasSup(h, p) {
  return h.semanas.slice(0, -1).map((col) => {
    const x = col.conteo ? p.celdas[col.conteo.id] : null;
    const valor = !col.conteo ? (col.estado === 'sin_lista' ? 'sin lista' : 'sin inventario')
      : !x ? '—' : x.estado === 'no_contado' ? 'no se contó' : x.diferencia ? supCon(x.diferencia) : '✓';
    return `${supFechaCorta(col.desde)} ${valor}`;
  }).join(' · ');
}

async function cargarSemanaSup({ desde = Sup.semanaDesde || '' } = {}) {
  const caja = document.getElementById('sup-sem-contenido');
  const selector = document.getElementById('sup-sem-sucursal');
  caja.innerHTML = '<p class="texto-suave">Cargando…</p>';
  try {
    Sup.semana = await api(`/api/conteos/semana?sucursal_id=${selector.value || ''}${desde ? `&desde=${desde}` : ''}`);
  } catch (error) {
    caja.innerHTML = `<div class="mensaje-error">${escaparHtml(error.message)}</div>`;
    return;
  }
  const h = Sup.semana;
  Sup.semanaDesde = h.desde;
  selector.innerHTML = h.sucursales.map((s) => `<option value="${s.id}" ${s.id === h.sucursal_id ? 'selected' : ''}>${escaparHtml(s.nombre)}</option>`).join('');
  pintarSemanaSup();
}

function pintarSemanaSup() {
  const h = Sup.semana;
  const t = h.totales;
  const c = h.conteo;
  const columnas = h.semanas;
  const caja = document.getElementById('sup-sem-contenido');
  document.getElementById('sup-sem-rango').textContent = `${supDiaCorto(h.desde)} al ${supDiaCorto(h.hasta)}`;
  document.getElementById('sup-sem-siguiente').disabled = h.hasta >= h.hoy;
  document.getElementById('sup-sem-revisar').hidden = Boolean(h.revisada) || h.estado !== 'hecho';
  const hayConteos = columnas.some((col) => col.conteo);
  const pieFila = (titulo, celda) => `<tr><th class="sem-producto">${titulo}</th>${columnas.map((col) => `<td>${col.conteo ? celda(col.conteo) : ''}</td>`).join('')}<td></td></tr>`;
  const diferencias = c ? h.productos.map((p) => ({ p, x: p.celdas[c.id] })).filter(({ x }) => x && (x.estado === 'faltan' || x.estado === 'sobran')) : [];
  const aviso = {
    no_se_hizo: '<div class="franja-aviso error sup-sem-sin-hacer"><b>Esta semana no se contó el inventario.</b></div>',
    pendiente: '<div class="franja-aviso sup-sem-sin-hacer">Todavía no empiezan a contar el inventario de esta semana: tienen hasta el domingo.</div>',
    contando: `<div class="franja-aviso sup-sem-sin-hacer">Todavía lo están contando${c ? ` (${c.contados} de ${c.productos})` : ''}. Si no lo terminan, el domingo a medianoche se cierra solo con lo que se contó.</div>`,
    sin_lista: '<div class="franja-aviso sup-sem-sin-hacer">Esa semana esta farmacia todavía no tenía lista del inventario.</div>',
  }[h.estado] || '';
  caja.innerHTML = `
    <div class="sup-datos">
      <span><small>Contados</small><b>${c ? `${c.contados} de ${c.productos}` : '—'}</b></span>
      <span><small>Cuadró</small><b>${c && c.contados ? `${c.exactitud ?? 0}%` : '—'}</b></span>
      <span><small>Faltaron</small><b class="texto-peligro">${supNumero(t.piezas_faltan)} pza(s) · ${dinero(t.faltante)}</b></span>
      <span><small>Sobraron</small><b>${supNumero(t.piezas_sobran)} pza(s) · ${dinero(t.sobrante)}</b></span>
      <span><small>Revisión</small><b>${h.revisada ? `Revisada por ${escaparHtml(h.revisada.por)} el ${escaparHtml(supFecha(h.revisada.fecha))}` : 'Sin revisar'}</b></span>
    </div>
    ${aviso}
    ${c ? `<p class="texto-suave">Contó ${escaparHtml(c.contaron.join(', ') || '—')}, ${escaparHtml(supCuandoContaron(c))}${c.nota ? ` (${escaparHtml(c.nota.toLowerCase())})` : ''} ·
      Desde el inventario anterior${c.periodo_desde ? ` (${escaparHtml(supFecha(c.periodo_desde))})` : ''} cobraron: ${c.cobraron == null ? 'sin datos'
    : escaparHtml(c.cobraron.map((v) => `${v.usuario} (${v.ventas})`).join(', ') || 'nadie')}.</p>` : ''}
    ${hayConteos ? `
    <div class="contenedor-tabla sup-semana-tabla"><table class="tabla tabla-semana">
      <thead><tr><th class="sem-producto">Producto</th>${columnas.map((col, i) => `<th class="sem-col ${col.estado}${i === columnas.length - 1 ? ' sem-actual' : ''}${col.conteo ? ` sem-col-clic" data-conteo="${col.conteo.id}" title="Ver el detalle de este inventario` : ''}">Semana del<b>${escaparHtml(supFechaCorta(col.desde))}</b>
        <small>${col.conteo ? `${col.conteo.contados} de ${col.conteo.productos}${col.conteo.contaron.length ? ` · ${escaparHtml(col.conteo.contaron.join(', '))}` : ''}` : SUP_ESTADO_SEMANA[col.estado] || ''}</small></th>`).join('')}
        <th class="sem-col">4 semanas</th></tr></thead>
      <tbody>${h.productos.map((p) => `<tr><td class="sem-producto">${escaparHtml(p.descripcion)}<small>${escaparHtml(p.departamento || '')}</small></td>
        ${columnas.map((col) => celdaSemanaSup(col.conteo ? p.celdas[col.conteo.id] : null, col)).join('')}
        <td class="sem-celda ${p.diferencia_total < 0 ? 'falta' : p.diferencia_total > 0 ? 'sobra' : 'cuadra'}">${p.diferencia_total
    ? `${supCon(p.diferencia_total)}<small>${dinero(Math.abs(p.valor_total))}${p.semanas_con_diferencia > 1 ? ` · ${p.semanas_con_diferencia} semanas` : ''}</small>` : '✓'}</td></tr>`).join('')}</tbody>
      <tfoot>
        ${pieFila('Faltaron', (x) => (x.piezas_faltan ? `<b class="texto-peligro">${supNumero(x.piezas_faltan)}</b><br><small>${dinero(x.faltante)}</small>` : '—'))}
        ${pieFila('Sobraron', (x) => (x.piezas_sobran ? `<b>${supNumero(x.piezas_sobran)}</b><br><small>${dinero(x.sobrante)}</small>` : '—'))}
        ${pieFila('Cuadró', (x) => (x.contados ? `${x.exactitud ?? 0}%` : '—'))}
      </tfoot>
    </table></div>
    <p class="texto-suave">Verde: cuadró · rojo: faltaron (el número chico es la diferencia) · azul: sobraron · —: no se contó. Pasa el mouse sobre una casilla para ver lo que decía el sistema, el motivo y quién contó;
      haz clic en el título de una semana para ver su detalle completo. La última columna suma las 4 semanas: si a un producto le falta seguido, ahí se nota.
      Al terminar cada inventario, la existencia ya quedó en lo que se contó.</p>`
    : '<p class="vacio">En estas 4 semanas no hay inventarios de esta farmacia.</p>'}
    ${c ? `<h3>Diferencias de la semana (${diferencias.length})</h3>
    <div class="contenedor-tabla"><table class="tabla">
      <thead><tr><th>Producto</th><th class="num">Sistema</th><th class="num">Contado</th><th class="num">Diferencia</th><th class="num">Valor</th><th>Motivo</th><th>Contó</th><th>Semanas anteriores</th></tr></thead>
      <tbody>${diferencias.map(({ p, x }) => `<tr>
        <td>${escaparHtml(p.descripcion)}</td>
        <td class="num">${supNumero(x.sistema)}</td><td class="num">${supNumero(x.contado)}</td>
        <td class="num ${x.diferencia < 0 ? 'texto-peligro' : 'texto-exito'}">${supCon(x.diferencia)}</td><td class="num">${dinero(Math.abs(x.valor))}</td>
        <td>${escaparHtml(x.motivo || '')}</td><td>${escaparHtml(x.contador || '')}</td>
        <td style="white-space:nowrap">${escaparHtml(historiaSemanasSup(h, p))}</td></tr>`).join('')
        || '<tr><td colspan="8" class="vacio">Todo lo que se contó cuadró esta semana.</td></tr>'}</tbody>
    </table></div>` : ''}`;
}

// La misma hoja para abrirla en Excel
function descargarSemanaSup() {
  const h = Sup.semana;
  if (!h) return;
  const columnas = h.semanas;
  const celda = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const titulos = columnas.map((col) => `Semana del ${col.desde}`);
  const deColumna = (campo, formato = (v) => v) => columnas.map((col) => (col.conteo ? formato(col.conteo[campo]) : ''));
  const lineas = [
    [`Inventario de ${h.sucursal}`, `semana del ${h.desde} al ${h.hasta} y las 3 anteriores`],
    [],
    ['Producto', 'Departamento', ...titulos, 'Diferencia en las 4 semanas', 'Valor de la diferencia', 'Semanas con diferencia'],
    ...h.productos.map((p) => [p.descripcion, p.departamento, ...columnas.map((col) => {
      if (!col.conteo) return (SUP_ESTADO_SEMANA[col.estado] || '').toLowerCase();
      const x = p.celdas[col.conteo.id];
      if (!x) return '';
      if (x.estado === 'no_contado') return 'no se contó';
      return x.diferencia ? `${supNumero(x.contado)} (${x.diferencia > 0 ? '+' : '-'}${supNumero(Math.abs(x.diferencia))})` : supNumero(x.contado);
    }), p.diferencia_total, p.valor_total.toFixed(2), p.semanas_con_diferencia]),
    [],
    ['Faltaron (piezas)', '', ...deColumna('piezas_faltan')],
    ['Faltaron ($)', '', ...deColumna('faltante', (v) => v.toFixed(2))],
    ['Sobraron (piezas)', '', ...deColumna('piezas_sobran')],
    ['Sobraron ($)', '', ...deColumna('sobrante', (v) => v.toFixed(2))],
    ['Contó', '', ...deColumna('contaron', (v) => v.join(' / '))],
    ...(h.conteo && h.conteo.cobraron ? [['Cobraron desde el inventario anterior (esta semana)', '', h.conteo.cobraron.map((v) => `${v.usuario} (${v.ventas})`).join(' / ')]] : []),
  ];
  const texto = `\ufeff${lineas.map((l) => l.map(celda).join(',')).join('\r\n')}`;
  const enlace = document.createElement('a');
  enlace.href = URL.createObjectURL(new Blob([texto], { type: 'text/csv;charset=utf-8' }));
  enlace.download = `inventario-${h.sucursal.replace(/[^\w]+/g, '-').toLowerCase()}-${h.desde}.csv`;
  document.body.appendChild(enlace);
  enlace.click();
  setTimeout(() => { URL.revokeObjectURL(enlace.href); enlace.remove(); }, 1000);
}

async function revisarSemanaSup() {
  const h = Sup.semana;
  if (!h) return;
  const confirmado = await confirmar({
    titulo: 'Marcar la semana como revisada',
    mensaje: `${h.sucursal}, del ${supDiaCorto(h.desde)} al ${supDiaCorto(h.hasta)}: faltaron ${supNumero(h.totales.piezas_faltan)} pieza(s) (${dinero(h.totales.faltante)}). Queda anotado en el registro de cambios.`,
    boton: 'Marcar como revisada',
  });
  if (!confirmado) return;
  try {
    Sup.semana = await api('/api/conteos/semana/revisar', { method: 'POST', body: { sucursal_id: h.sucursal_id, semana: h.desde } });
    pintarSemanaSup();
    aviso('Semana marcada como revisada', 'exito');
  } catch (error) {
    aviso(error.message, 'error');
  }
}

// ---------- Registro de cambios ----------
async function cargarCambiosSup({ mas = false } = {}) {
  const parametros = new URLSearchParams({
    desde: document.getElementById('sup-cam-desde').value,
    hasta: document.getElementById('sup-cam-hasta').value,
    desde_fila: mas ? Sup.cambios.siguiente : 0,
  });
  for (const [campo, id] of [['sucursal_id', 'sup-cam-sucursal'], ['usuario_id', 'sup-cam-usuario'], ['grupo', 'sup-cam-grupo']]) {
    const valor = document.getElementById(id).value;
    if (valor) parametros.set(campo, valor);
  }
  const cuerpo = document.getElementById('sup-cam-cuerpo');
  const vigente = supVigente('cambios');
  if (!mas) {
    cuerpo.innerHTML = '<tr><td colspan="5">Cargando…</td></tr>';
    document.getElementById('sup-cam-mas').hidden = true;
  }
  let r;
  try {
    r = await api(`/api/bitacora?${parametros}`);
  } catch (error) {
    if (vigente()) cuerpo.innerHTML = `<tr><td colspan="5">${escaparHtml(error.message)}</td></tr>`;
    return;
  }
  if (!vigente()) return;
  Sup.cambios.lista = mas ? [...Sup.cambios.lista, ...r.cambios] : r.cambios;
  Sup.cambios.siguiente = r.siguiente;
  const avisoLocal = document.getElementById('sup-cam-aviso');
  avisoLocal.hidden = r.fuente !== 'local';
  avisoLocal.textContent = 'Sin conexión con la central: solo se ven los cambios hechos en esta computadora.';
  cuerpo.innerHTML = Sup.cambios.lista.map(filaCambioSup).join('') || '<tr><td colspan="5">No hay cambios con estos filtros.</td></tr>';
  document.getElementById('sup-cam-mas').hidden = !r.hay_mas;
}

// ---------- Cortes de todas las farmacias ----------
function supTextoDiferencia(pesos, usd = 0) {
  const de = (n, escribir) => (Math.abs(n) < 0.005 ? ''
    : n < 0 ? `<b class="texto-peligro">Faltaron ${escribir(-n)}</b>` : `Sobraron ${escribir(n)}`);
  return [de(Number(pesos) || 0, dinero), de(Number(usd) || 0, enDolares)].filter(Boolean).join(' · ') || 'Cuadró';
}

async function cargarCortesSup() {
  const parametros = new URLSearchParams({ desde: document.getElementById('sup-cor-desde').value, hasta: document.getElementById('sup-cor-hasta').value });
  const sucursal = document.getElementById('sup-cor-sucursal').value;
  if (sucursal) parametros.set('sucursal_id', sucursal);
  const cuerpo = document.getElementById('sup-cor-cuerpo');
  const vigente = supVigente('cortes');
  cuerpo.innerHTML = '<tr><td colspan="9">Cargando…</td></tr>';
  try {
    const r = await api(`/api/ventas-central/cortes?${parametros}`);
    if (!vigente()) return;
    cuerpo.innerHTML = r.cortes.map((c) => `<tr>
      <td style="white-space:nowrap">${escaparHtml(supFecha(c.fecha))}</td><td>${escaparHtml(c.sucursal)}${c.caja ? ` <small class="texto-suave">${escaparHtml(c.caja)}</small>` : ''}</td>
      <td>${escaparHtml(c.usuario)}</td><td class="num">${c.num_ventas}</td><td class="num">${dinero(c.total_vendido)}</td>
      <td class="num">${dinero(c.efectivo_esperado)}</td><td class="num">${dinero(c.efectivo_contado)}</td><td class="num">${supTextoDiferencia(c.diferencia, c.diferencia_usd)}</td>
      <td style="white-space:nowrap"><button class="boton chico" type="button" data-ver-corte="${c.id}">Ver</button>
        <button class="boton chico" type="button" data-imprimir-corte="${c.id}"><svg class="icono"><use href="#i-imprimir"/></svg>Reimprimir</button></td></tr>`).join('')
      || '<tr><td colspan="9">No hay cortes en estas fechas.</td></tr>';
  } catch (error) {
    if (vigente()) cuerpo.innerHTML = `<tr><td colspan="9">${escaparHtml(error.message)}</td></tr>`;
  }
}

async function verCorteSup(id, { imprimir = false } = {}) {
  let c;
  try {
    c = await api(`/api/ventas-central/cortes/${id}`);
  } catch (error) {
    aviso(error.message, 'error');
    return;
  }
  if (imprimir) {
    await Impresion.imprimirCorte(c, { copia: true });
    return;
  }
  const e = c.estadisticas || {};
  const usd = (Number(c.usd_contado) || 0) - (Number(c.total_usd) || 0);
  const fila = (texto, valor) => `<tr><td>${texto}</td><td class="num">${valor}</td></tr>`;
  const modal = abrirModal(`
    <h3>Corte de caja · ${escaparHtml(c.sucursal)}</h3>
    <p class="texto-suave">${escaparHtml(supFecha(c.fecha))} · ${escaparHtml(c.usuario || '')}</p>
    <div class="zona-reportes">
      <div class="tarjeta"><h3>Caja</h3><table class="tabla-simple">
        ${fila('Fondo de caja', dinero(c.fondo_caja))}${fila('Ventas en efectivo', dinero(c.total_efectivo))}
        ${fila('Abonos en efectivo', dinero((c.total_abonos || 0) - (c.abonos_tarjeta || 0)))}${fila('Entradas de efectivo', dinero(c.entradas_efectivo))}
        ${fila('Salidas de efectivo', dinero(c.salidas_efectivo))}${c.devoluciones_efectivo ? fila('Devoluciones en efectivo', dinero(c.devoluciones_efectivo)) : ''}${fila('<b>Efectivo esperado</b>', `<b>${dinero(c.efectivo_esperado)}</b>`)}
        ${fila('Efectivo contado', dinero(c.efectivo_contado))}${fila('<b>Diferencia</b>', supTextoDiferencia(c.diferencia))}
        ${c.total_usd || c.usd_contado ? `${fila('Dólares esperados', enDolares(c.total_usd))}${fila('Dólares contados', enDolares(c.usd_contado))}
        ${fila('<b>Diferencia en dólares</b>', supTextoDiferencia(0, usd))}` : ''}
      </table></div>
      <div class="tarjeta"><h3>Ventas</h3><table class="tabla-simple">
        ${fila('Vendido', dinero(e.vendido))}${fila('Utilidad bruta', dinero(e.utilidad_bruta))}${fila('Ventas', c.num_ventas)}
        ${fila('Tarjeta', dinero(c.total_tarjeta))}${fila('Crédito', dinero(c.total_credito))}${fila('Dólares', dinero(c.total_dolares))}
        ${fila('Canceladas', `${c.num_canceladas || 0} (${dinero(c.total_canceladas)})`)}
        ${c.num_devoluciones ? fila('Devoluciones', `${c.num_devoluciones} (${dinero(c.total_devoluciones)})`) : ''}
        ${(c.por_cajero || []).map((x) => fila(`${escaparHtml(x.cajero)} (${x.num_ventas})`, dinero(x.total))).join('')}
      </table></div>
    </div>
    ${(c.movimientos_caja || []).length ? `<h4>Entradas y salidas de efectivo</h4><table class="tabla-simple">${c.movimientos_caja.map((m) => fila(`${m.tipo === 'salida' ? 'Salida' : 'Entrada'}: ${escaparHtml(m.concepto)} <small class="texto-suave">${escaparHtml(m.usuario || '')}</small>`, dinero(m.monto))).join('')}</table>` : ''}
    <div class="pie">
      <button class="boton" data-cerrar>Cerrar</button>
      <button class="boton exito" data-imprimir><svg class="icono"><use href="#i-imprimir"/></svg>Reimprimir</button>
    </div>`);
  modal.classList.add('grande');
  modal.querySelector('[data-cerrar]').addEventListener('click', cerrarModal);
  modal.querySelector('[data-imprimir]').addEventListener('click', () => Impresion.imprimirCorte(c, { copia: true }));
}

// ---------- Créditos de clientes de todas las farmacias ----------
async function cargarCreditosSup() {
  const sucursal = document.getElementById('sup-cre-sucursal').value;
  const cuerpo = document.getElementById('sup-cre-cuerpo');
  cuerpo.innerHTML = '<tr><td colspan="7">Cargando…</td></tr>';
  try {
    const r = await api(`/api/ventas-central/creditos${sucursal ? `?sucursal_id=${sucursal}` : ''}`);
    document.getElementById('sup-cre-resumen').innerHTML = `<div class="tarjeta-dato"><small>Por cobrar</small><b>${dinero(r.total)}</b></div>`
      + r.por_sucursal.map((s) => `<div class="tarjeta-dato"><small>${escaparHtml(s.sucursal)} (${s.clientes})</small><b>${dinero(s.saldo)}</b></div>`).join('');
    document.getElementById('sup-cre-prestamos').innerHTML = r.prestamos == null ? '' : `
      <h3>Préstamos a otras farmacias ${r.prestamos.length ? `· ${dinero(r.valor_prestado)} a costo` : ''}</h3>
      <div class="contenedor-tabla"><table class="tabla"><thead><tr><th>Farmacia</th><th>Sucursal</th><th>Folio</th><th>Desde</th><th>Falta que regresen o paguen</th><th class="num">Piezas</th><th class="num">A costo</th></tr></thead>
        <tbody>${r.prestamos.map((p) => `<tr><td>${escaparHtml(p.farmacia)}${p.nota ? `<br><small class="texto-suave">${escaparHtml(p.nota)}</small>` : ''}</td>
          <td>${escaparHtml(p.sucursal)}</td><td>P-${p.folio}</td><td>${escaparHtml(supFecha(p.fecha))}</td>
          <td>${p.productos.map((x) => `${supNumero(x.pendiente)} ${escaparHtml(x.descripcion)}`).join('<br>')}</td>
          <td class="num">${supNumero(p.piezas)}</td><td class="num"><b>${dinero(p.valor)}</b></td></tr>`).join('')
          || '<tr><td colspan="7">No hay nada prestado.</td></tr>'}</tbody></table></div>`;
    cuerpo.innerHTML = r.clientes.map((c) => `<tr class="${c.excedido ? 'fila-alerta' : ''}">
      <td>${escaparHtml(c.nombre)}${c.excedido ? ' <small class="texto-peligro">(pasó su límite)</small>' : ''}</td><td>${escaparHtml(c.sucursal)}</td>
      <td>${escaparHtml(c.telefono)}</td><td class="num"><b>${dinero(c.saldo)}</b></td><td class="num">${c.limite_credito ? dinero(c.limite_credito) : '—'}</td>
      <td>${c.ultima_compra ? escaparHtml(supFecha(c.ultima_compra)) : ''}</td><td>${c.ultimo_abono ? escaparHtml(supFecha(c.ultimo_abono)) : 'Sin abonos'}</td></tr>`).join('')
      || '<tr><td colspan="7">Nadie debe nada.</td></tr>';
  } catch (error) {
    cuerpo.innerHTML = `<tr><td colspan="7">${escaparHtml(error.message)}</td></tr>`;
  }
}

// ---------- Eventos ----------
document.getElementById('sup-cor-buscar').addEventListener('click', () => cargarCortesSup());
for (const id of ['sup-cor-desde', 'sup-cor-hasta', 'sup-cor-sucursal']) {
  document.getElementById(id).addEventListener('change', (e) => { if (supFechaLista(e.target)) cargarCortesSup(); });
}
document.getElementById('sup-cre-buscar').addEventListener('click', () => cargarCreditosSup());
document.getElementById('sup-cre-sucursal').addEventListener('change', () => cargarCreditosSup());
document.querySelectorAll('[data-vista-sup]').forEach((b) => b.addEventListener('click', () => mostrarVistaSup(b.dataset.vistaSup)));
document.getElementById('sup-resumen-actualizar').addEventListener('click', () => cargarResumenSup({ fresco: true }));
document.getElementById('sup-mov-buscar').addEventListener('click', () => cargarMovimientosSup());
document.getElementById('sup-mov-producto').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); cargarMovimientosSup(); }
});
for (const id of ['sup-mov-desde', 'sup-mov-hasta', 'sup-mov-sucursal', 'sup-mov-tipo', 'sup-mov-usuario']) {
  document.getElementById(id).addEventListener('change', (e) => { if (supFechaLista(e.target)) cargarMovimientosSup(); });
}
document.getElementById('sup-mov-mas').addEventListener('click', () => cargarMovimientosSup({ mas: true }));
document.getElementById('sup-cam-buscar').addEventListener('click', () => cargarCambiosSup());
for (const id of ['sup-cam-desde', 'sup-cam-hasta', 'sup-cam-sucursal', 'sup-cam-usuario', 'sup-cam-grupo']) {
  document.getElementById(id).addEventListener('change', (e) => { if (supFechaLista(e.target)) cargarCambiosSup(); });
}
document.getElementById('sup-cam-mas').addEventListener('click', () => cargarCambiosSup({ mas: true }));
document.getElementById('sup-conteos-actualizar').addEventListener('click', () => cargarConteosSup());
document.getElementById('sup-sem-sucursal').addEventListener('change', () => cargarSemanaSup());
document.getElementById('sup-sem-anterior').addEventListener('click', () => Sup.semana && cargarSemanaSup({ desde: supSumarDias(Sup.semana.desde, -7) }));
document.getElementById('sup-sem-siguiente').addEventListener('click', () => Sup.semana && cargarSemanaSup({ desde: supSumarDias(Sup.semana.desde, 7) }));
document.getElementById('sup-sem-hoy').addEventListener('click', () => cargarSemanaSup({ desde: supDia(0) }));
document.getElementById('sup-sem-descargar').addEventListener('click', descargarSemanaSup);
document.getElementById('sup-sem-revisar').addEventListener('click', revisarSemanaSup);

document.getElementById('seccion-movimientos').addEventListener('click', async (e) => {
  const verCorte = e.target.closest('[data-ver-corte]');
  if (verCorte) {
    verCorteSup(Number(verCorte.dataset.verCorte));
    return;
  }
  const imprimirCorte = e.target.closest('[data-imprimir-corte]');
  if (imprimirCorte) {
    verCorteSup(Number(imprimirCorte.dataset.imprimirCorte), { imprimir: true });
    return;
  }
  const conteo = e.target.closest('[data-conteo]');
  if (conteo) {
    const desdeOtraVista = Sup.vista !== 'conteos';
    if (desdeOtraVista) mostrarVistaSup('conteos');
    await abrirConteoSup(Number(conteo.dataset.conteo));
    if (desdeOtraVista) document.getElementById('sup-conteo-detalle').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  const lista = e.target.closest('[data-lista]');
  if (lista) {
    verListaSup(Number(lista.dataset.sucursal), lista.dataset.lista);
    return;
  }
  const autorizar = e.target.closest('[data-autorizar]');
  if (autorizar) {
    autorizarConteoSup(autorizar.dataset.autorizar);
    return;
  }
  const deLista = e.target.closest('[data-lista-sup], [data-lista-quitar-sup], [data-lista-agregar-sup]');
  if (deLista && !deLista.disabled) {
    if (!Sup.lista) await cargarListaSup();
    accionListaSup(deLista);
  }
});

document.getElementById('sup-lista').addEventListener('change', (e) => {
  if (e.target.id === 'sup-lista-sucursal') cargarListaSup(Number(e.target.value));
});
document.getElementById('sup-lista').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'sup-lista-buscar') {
    e.preventDefault();
    buscarListaSup();
  }
});

App.alMostrarSeccion.movimientos = abrirSupervision;

document.addEventListener('app:listo', () => {
  if (!supEsJefe()) return;
  revisarAvisoSup();
  setInterval(revisarAvisoSup, 300000);
});

// ---------- Recomendaciones (solo el jefe): qué pedir y cómo se vende cada producto ----------
// Las cuentas las hace la central (supabase/functions/movil/recomendaciones.mjs); aquí se filtran y se muestran.
const SupRec = { seccion: 'pedir', datos: null };
const SUP_REC_DIAS = { 3: '3 días', 7: '1 semana', 15: '15 días', 30: '1 mes' };
const SUP_REC_PERIODOS = { 1: 'la semana pasada', 4: 'las últimas 4 semanas', 13: 'los últimos 3 meses', 52: 'el último año' };
const SUP_REC_ETIQUETAS = {
  agotado: ['Agotado', 'cancelado'], se_acaba: ['Se acaba', 'cancelado'], sube: ['Va subiendo', 'recibido'], baja: ['Va bajando', 'enviado'],
  pico: ['Hubo un pico: no pedir de más', 'enviado'], temporada: ['Viene su temporada', 'borrador'], minimo: ['Por su mínimo', ''],
};
const supRecSinAcentos = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const supRecNumero = (n) => {
  const x = Math.round((Number(n) || 0) * 10) / 10;
  return Number.isInteger(x) ? x.toLocaleString('es-MX') : x.toFixed(1);
};
const supRecEtiqueta = (e) => {
  const [texto, clase] = SUP_REC_ETIQUETAS[e] || [e, ''];
  return `<span class="chip ${clase}">${texto}</span>`;
};

function supRecAlcanza(p) {
  if (!(p.hay > 0)) return 'No hay';
  if (p.alcanza == null) return 'Alcanza';
  if (p.alcanza < 1) return 'Menos de un día';
  if (p.alcanza > 90) return 'Más de 3 meses';
  return `${p.alcanza} día${p.alcanza === 1 ? '' : 's'}`;
}

function parametrosSupRec(extra = {}) {
  return new URLSearchParams({
    sucursal_id: document.getElementById('sup-rec-sucursal').value || 'todas',
    dias: document.getElementById('sup-rec-dias').value,
    periodo: document.getElementById('sup-rec-periodo').value,
    ...extra,
  });
}

async function cargarRecomendacionesSup({ fresco = false } = {}) {
  const cuerpo = document.getElementById('sup-rec-cuerpo');
  // Mientras llega lo nuevo se queda lo de antes, más tenue
  if (SupRec.datos) document.getElementById('sup-recomendaciones').classList.add('sup-recargando');
  else cuerpo.innerHTML = '<tr><td colspan="9" class="texto-suave">Cargando…</td></tr>';
  try {
    SupRec.datos = await api(`/api/recomendaciones?${parametrosSupRec(fresco ? { fresco: '1' } : {})}`);
  } catch (error) {
    SupRec.datos = null;
    document.getElementById('sup-rec-cabeza').innerHTML = '';
    document.getElementById('sup-rec-resumen').hidden = true;
    document.getElementById('sup-rec-explicacion').textContent = '';
    cuerpo.innerHTML = `<tr><td colspan="9" class="texto-suave">${escaparHtml(error.message)}</td></tr>`;
    return;
  } finally {
    document.getElementById('sup-recomendaciones').classList.remove('sup-recargando');
  }
  const depto = document.getElementById('sup-rec-depto');
  const elegido = depto.value;
  depto.innerHTML = `<option value="">Todos los departamentos</option>${SupRec.datos.departamentos.map((x) => `<option value="${escaparHtml(x)}">${escaparHtml(x)}</option>`).join('')}`;
  depto.value = SupRec.datos.departamentos.includes(elegido) ? elegido : '';
  pintarRecomendacionesSup();
}

function filtrarSupRec(lista) {
  const palabras = supRecSinAcentos(document.getElementById('sup-rec-buscar').value).split(/\s+/).filter(Boolean);
  const depto = document.getElementById('sup-rec-depto').value;
  return lista.filter((p) => (!depto || p.departamento === depto) && palabras.every((w) => supRecSinAcentos(p.descripcion).includes(w)));
}

// Cada parte: sus columnas, sus renglones (en la pantalla y para Excel), su resumen y su explicación
function seccionSupRec(d) {
  const sucursal = escaparHtml(d.sucursal);
  const cambio = (p) => (p.cambio == null ? (p.antes === 0 ? 'Nuevo' : '') : `${p.cambio >= 0 ? '+' : '−'}${Math.abs(p.cambio)}%`);
  switch (SupRec.seccion) {
    case 'vendidos': {
      const lista = filtrarSupRec(d.mas_vendidos);
      return {
        titulo: `Lo más vendido · ${SUP_REC_PERIODOS[d.periodo]}`,
        explicacion: `Por piezas vendidas en ${sucursal} en ${SUP_REC_PERIODOS[d.periodo]}${d.periodo < 52 ? ', y cuánto cambió contra el periodo anterior del mismo largo' : ''}. La venta es aproximada, con el precio de hoy.`,
        columnas: ['#', 'Producto', 'Departamento', ['Piezas', 'num'], ['Antes', 'num'], ['Cambio', 'num'], ['Venta aprox.', 'num']],
        lista,
        celdas: (p, i) => [i + 1, p.descripcion, p.departamento, supRecNumero(p.piezas), p.antes == null ? '—' : supRecNumero(p.antes), cambio(p), dinero(p.venta_aprox)],
      };
    }
    case 'tendencia': {
      const lista = [...filtrarSupRec(d.sube).map((p) => ({ ...p, va: 'sube' })), ...filtrarSupRec(d.baja).map((p) => ({ ...p, va: 'baja' }))];
      return {
        titulo: 'Lo que sube y lo que baja',
        explicacion: `Lo que se vendió las últimas 4 semanas contra las 8 de antes, en ${sucursal}. Solo lo que cambió de verdad, no una semana suelta.`,
        columnas: ['Producto', 'Departamento', 'Va', ['Últimas 4 semanas', 'num'], ['Antes', 'num'], ['Cambio', 'num'], ['Hay', 'num']],
        lista,
        celdas: (p) => [p.descripcion, p.departamento, { html: supRecEtiqueta(p.va), texto: p.va === 'sube' ? 'Va subiendo' : 'Va bajando' },
          `${supRecNumero(p.reciente)} por semana`, `${supRecNumero(p.previo)} por semana`, cambio(p), supRecNumero(p.hay)],
      };
    }
    case 'quieto': {
      const lista = filtrarSupRec(d.sin_movimiento.productos);
      const sinFiltro = !document.getElementById('sup-rec-buscar').value.trim() && !document.getElementById('sup-rec-depto').value;
      return {
        titulo: 'Lo que no se mueve',
        explicacion: 'Tienen piezas pero no se han vendido en más de 2 meses. No conviene pedirlos; si en otra farmacia sí se venden, mejor mándaselos de apoyo.',
        resumen: [['Productos parados', sinFiltro ? d.sin_movimiento.total : lista.length], ['Dinero parado (a costo)', dinero(sinFiltro ? d.sin_movimiento.valor : lista.reduce((t, p) => t + p.valor, 0))]],
        columnas: ['Producto', 'Departamento', 'Farmacia', ['Hay', 'num'], ['A costo', 'num'], 'Última venta', 'Se vende en'],
        lista,
        celdas: (p) => [p.descripcion, p.departamento, p.sucursal, supRecNumero(p.hay), dinero(p.valor),
          p.ultima_venta == null ? 'Más de un año' : `Hace ${p.ultima_venta} semanas`,
          p.se_vende_en.map((o) => `${o.sucursal}: ${supRecNumero(o.por_semana)} por semana`).join('; ')],
      };
    }
    case 'temporada': {
      const lista = filtrarSupRec(d.temporada);
      return {
        titulo: 'Viene su temporada',
        explicacion: 'Lo que el año pasado se vendió bastante más en esta semana y las 3 que siguen. Para pedirlo antes de que se acabe.',
        columnas: ['Producto', 'Departamento', ['El año pasado', 'num'], ['Antes', 'num'], ['Ahora', 'num'], ['Hay', 'num'], ['Pedir', 'num']],
        lista,
        celdas: (p) => [p.descripcion, p.departamento, `${supRecNumero(p.anio_pasado)} por semana`, `${supRecNumero(p.antes)} por semana`,
          `${supRecNumero(p.normal)} por semana`, supRecNumero(p.hay), p.pedir || '—'],
      };
    }
    default: {
      const lista = filtrarSupRec(d.pedir.productos);
      return {
        titulo: `Qué pedir para ${SUP_REC_DIAS[d.dias]}`,
        explicacion: `Lo que se espera vender en ${SUP_REC_DIAS[d.dias]} en ${sucursal}, con un poco de colchón, menos lo que ya hay. Una semana rara no cuenta.${(() => {
          const deMinimo = lista.filter((p) => p.etiquetas.includes('minimo'));
          return deMinimo.length ? ` De esos, <b>${deMinimo.length}</b> son solo para completar su mínimo (${dinero(deMinimo.reduce((t, p) => t + p.importe, 0))}).` : '';
        })()}`,
        resumen: [['Productos por pedir', lista.length], ['Piezas', supRecNumero(lista.reduce((t, p) => t + p.pedir, 0))], ['Costo aproximado', dinero(lista.reduce((t, p) => t + p.importe, 0))]],
        columnas: ['Producto', 'Departamento', ['Hay', 'num'], ['Por semana', 'num'], 'Alcanza', ['Pedir', 'num'], ['Costo', 'num'], 'Por qué'],
        lista,
        celdas: (p) => [p.descripcion, p.departamento, supRecNumero(p.hay), supRecNumero(p.por_semana), supRecAlcanza(p),
          { html: `<b>${supRecNumero(p.pedir)}</b>`, texto: p.pedir }, dinero(p.importe),
          {
            html: `<span class="sup-rec-notas">${p.etiquetas.map(supRecEtiqueta).join('')}${p.otra ? `<span class="texto-suave">${escaparHtml(p.otra.sucursal)} tiene ${supRecNumero(p.otra.sobra)} de sobra</span>` : ''}</span>`,
            texto: [...p.etiquetas.map((e) => (SUP_REC_ETIQUETAS[e] || [e])[0]), p.otra ? `${p.otra.sucursal} tiene ${p.otra.sobra} de sobra` : ''].filter(Boolean).join('; '),
          }],
      };
    }
  }
}

function pintarRecomendacionesSup() {
  const d = SupRec.datos;
  document.querySelectorAll('[data-sup-rec]').forEach((b) => {
    const activa = b.dataset.supRec === SupRec.seccion;
    b.classList.toggle('primario', activa);
    b.setAttribute('aria-selected', activa ? 'true' : 'false');
  });
  document.getElementById('sup-rec-periodo').hidden = SupRec.seccion !== 'vendidos';
  if (!d) return;
  const s = seccionSupRec(d);
  const resumen = document.getElementById('sup-rec-resumen');
  resumen.hidden = !s.resumen;
  resumen.innerHTML = (s.resumen || []).map(([titulo, valor]) => `<span><small>${titulo}</small><b>${valor}</b></span>`).join('');
  document.getElementById('sup-rec-explicacion').innerHTML = s.explicacion;
  document.getElementById('sup-rec-cabeza').innerHTML = `<tr>${s.columnas.map((c) => (Array.isArray(c) ? `<th class="${c[1]}">${c[0]}</th>` : `<th>${c}</th>`)).join('')}</tr>`;
  const numericas = s.columnas.map((c) => Array.isArray(c) && c[1] === 'num');
  const celda = (v, i) => {
    const contenido = v && typeof v === 'object' ? v.html : escaparHtml(v ?? '');
    return `<td${numericas[i] ? ' class="num"' : ''}>${contenido}</td>`;
  };
  const vacios = { pedir: 'Nada que pedir: con lo que hay alcanza.', vendidos: 'No hubo ventas en ese periodo.', tendencia: 'Nada cambió de verdad.', quieto: 'Todo lo que hay se ha vendido en los últimos 2 meses.', temporada: 'Nada de temporada en estas semanas.' };
  document.getElementById('sup-rec-cuerpo').innerHTML = s.lista.map((p, i) => `<tr class="fila-clic" data-rec-producto="${p.id}">${s.celdas(p, i).map(celda).join('')}</tr>`).join('')
    || `<tr><td colspan="${s.columnas.length}" class="texto-suave">${vacios[SupRec.seccion] || 'Sin datos'}</td></tr>`;
}

async function verRecomendacionSup(id) {
  let d;
  try {
    d = await api(`/api/recomendaciones/producto/${id}?${parametrosSupRec()}`);
  } catch (error) {
    aviso(error.message, 'error');
    return;
  }
  const m = d.metricas;
  const modal = abrirModal(`
    <h3>${escaparHtml(d.producto.descripcion)}</h3>
    <p class="texto-suave">${escaparHtml(d.sucursal)} · ${escaparHtml(d.producto.departamento || 'Sin departamento')} · pedir para ${SUP_REC_DIAS[d.dias]}</p>
    <div class="sup-datos">
      <span><small>Pedir</small><b>${m.pedir ? supRecNumero(m.pedir) : 'Nada'}</b></span>
      <span><small>Hay</small><b>${supRecNumero(m.hay)}</b></span>
      <span><small>Se vende por semana</small><b>${supRecNumero(m.por_semana)}</b></span>
      <span><small>Alcanza</small><b>${escaparHtml(supRecAlcanza(m))}</b></span>
    </div>
    ${m.etiquetas.length ? `<div class="sup-chips">${m.etiquetas.map(supRecEtiqueta).join('')}</div>` : ''}
    <p class="sup-rec-explicacion">${escaparHtml(d.explicacion)}</p>
    <div class="sup-rec-detalle">
      ${GraficaSemanas.html(d.semanas)}
      <div class="contenedor-tabla"><table class="tabla">
        <thead><tr><th>Farmacia</th><th class="num">Hay</th><th class="num">Por semana</th><th>Alcanza</th><th class="num">Pedir</th></tr></thead>
        <tbody>${d.farmacias.map((f) => `<tr><td>${escaparHtml(f.sucursal)}</td><td class="num">${supRecNumero(f.hay)}</td><td class="num">${supRecNumero(f.por_semana)}</td>
          <td>${escaparHtml(supRecAlcanza(f))}${f.por_minimo ? ` · su mínimo es ${supRecNumero(f.minimo)}` : ''}</td><td class="num">${f.pedir ? `<b>${supRecNumero(f.pedir)}</b>` : '—'}</td></tr>`).join('')}</tbody>
      </table></div>
    </div>
    <div class="acciones"><button class="boton" data-cerrar type="button">Cerrar</button></div>`);
  modal.classList.add('grande');
  GraficaSemanas.activar(modal);
  modal.querySelector('[data-cerrar]').addEventListener('click', cerrarModal);
}

function textoSupRec(v) {
  return v && typeof v === 'object' ? v.texto : v;
}

function excelRecomendacionesSup() {
  const d = SupRec.datos;
  if (!d) return;
  const s = seccionSupRec(d);
  const celda = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lineas = [
    [s.titulo, d.sucursal, `al ${d.hoy}`],
    [],
    s.columnas.map((c) => (Array.isArray(c) ? c[0] : c)),
    ...s.lista.map((p, i) => s.celdas(p, i).map(textoSupRec)),
  ];
  const texto = `\ufeff${lineas.map((l) => l.map(celda).join(',')).join('\r\n')}`;
  const enlace = document.createElement('a');
  enlace.href = URL.createObjectURL(new Blob([texto], { type: 'text/csv;charset=utf-8' }));
  enlace.download = `recomendaciones-${SupRec.seccion}-${d.hoy}.csv`;
  document.body.append(enlace);
  enlace.click();
  enlace.remove();
  setTimeout(() => URL.revokeObjectURL(enlace.href), 4000);
}

function imprimirRecomendacionesSup() {
  const d = SupRec.datos;
  if (!d) return;
  const s = seccionSupRec(d);
  const columnas = s.columnas.map((c) => (Array.isArray(c) ? c : [c, '']));
  Impresion.documento(`
    ${Impresion.cabeceraDocumento(escaparHtml(s.titulo), `<div>${escaparHtml(d.sucursal)}</div><div>Al ${escaparHtml(supDiaCorto(d.hoy))}</div>`)}
    ${s.resumen ? `<p class="doc-nota">${s.resumen.map(([t, v]) => `${t}: <b>${escaparHtml(String(v))}</b>`).join(' · ')}</p>` : ''}
    <table class="doc-tabla">
      <thead><tr>${columnas.map(([t, clase]) => `<th class="${clase}">${t}</th>`).join('')}</tr></thead>
      <tbody>${s.lista.map((p, i) => `<tr>${s.celdas(p, i).map((v, j) => `<td class="${columnas[j][1]}">${escaparHtml(String(textoSupRec(v) ?? ''))}</td>`).join('')}</tr>`).join('')
        || `<tr><td colspan="${columnas.length}">Sin datos</td></tr>`}</tbody>
    </table>`);
}

document.querySelectorAll('[data-sup-rec]').forEach((b) => b.addEventListener('click', () => {
  SupRec.seccion = b.dataset.supRec;
  pintarRecomendacionesSup();
}));
for (const id of ['sup-rec-sucursal', 'sup-rec-dias', 'sup-rec-periodo']) {
  document.getElementById(id).addEventListener('change', () => cargarRecomendacionesSup());
}
document.getElementById('sup-rec-depto').addEventListener('change', pintarRecomendacionesSup);
let supRecEspera = null;
document.getElementById('sup-rec-buscar').addEventListener('input', () => {
  clearTimeout(supRecEspera);
  supRecEspera = setTimeout(pintarRecomendacionesSup, 200);
});
document.getElementById('sup-rec-actualizar').addEventListener('click', () => cargarRecomendacionesSup({ fresco: true }));
document.getElementById('sup-rec-excel').addEventListener('click', excelRecomendacionesSup);
document.getElementById('sup-rec-imprimir').addEventListener('click', imprimirRecomendacionesSup);
document.getElementById('sup-rec-cuerpo').addEventListener('click', (e) => {
  const fila = e.target.closest('[data-rec-producto]');
  if (fila) verRecomendacionSup(Number(fila.dataset.recProducto));
});

// ---------- Gastos de todas las farmacias (solo el jefe): la estadística y lo que queda de cada mes ----------
// Las cuentas están en supabase/functions/movil/gastos.mjs, las mismas que usa el celular.
const SupGas = { datos: null };
const supGasMes = (mes) => {
  const texto = new Date(`${mes.slice(0, 7)}-15T12:00:00`).toLocaleDateString('es-MX', { month: 'short', year: 'numeric' }).replace('.', '');
  return texto.charAt(0).toUpperCase() + texto.slice(1);
};
function supGasFecha(texto) {
  const fecha = new Date(texto);
  if (Number.isNaN(fecha.getTime())) return String(texto || '');
  return fecha.toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'short' });
}

async function cargarGastosSup() {
  const cuerpo = document.getElementById('sup-gas-cuerpo');
  if (SupGas.datos) document.getElementById('sup-gastos').classList.add('sup-recargando');
  else cuerpo.innerHTML = '<tr><td colspan="7" class="texto-suave">Cargando…</td></tr>';
  const parametros = new URLSearchParams({
    sucursal_id: document.getElementById('sup-gas-sucursal').value || 'todas',
    periodo: document.getElementById('sup-gas-periodo').value,
  });
  try {
    SupGas.datos = await api(`/api/gastos-central/resumen?${parametros}`);
  } catch (error) {
    SupGas.datos = null;
    document.getElementById('sup-gas-datos').innerHTML = '';
    document.getElementById('sup-gas-grafica').innerHTML = '';
    for (const id of ['sup-gas-meses', 'sup-gas-mas', 'sup-gas-sucursales']) document.getElementById(id).innerHTML = '';
    cuerpo.innerHTML = `<tr><td colspan="7" class="texto-suave">${escaparHtml(error.message)}</td></tr>`;
    return;
  } finally {
    document.getElementById('sup-gastos').classList.remove('sup-recargando');
  }
  pintarGastosSup();
}

function pintarGastosSup() {
  const d = SupGas.datos;
  const cambio = d.cambio == null ? '—' : `${d.cambio > 0 ? '+' : d.cambio < 0 ? '−' : ''}${Math.abs(d.cambio)}%`;
  document.getElementById('sup-gas-datos').innerHTML = `
    <span><small>Gastos · ${escaparHtml(d.periodo.texto.toLowerCase())}</small><b>${dinero(d.total)}</b></span>
    <span><small>Contra el periodo anterior</small><b class="${d.cambio > 0 ? 'texto-rojo' : ''}">${cambio}</b></span>
    <span><small>Por día</small><b>${dinero(d.por_dia)}</b></span>
    <span><small>Gastos anotados</small><b>${d.num}</b></span>`;
  const meses = d.resultado;
  const grafica = document.getElementById('sup-gas-grafica');
  grafica.innerHTML = GraficaSemanas.htmlMeses(meses);
  GraficaSemanas.activar(grafica);
  document.getElementById('sup-gas-meses').innerHTML = [...meses].reverse().map((m) => `<tr>
      <td style="white-space:nowrap">${escaparHtml(supGasMes(m.mes))}</td><td class="num">${dinero(m.ventas)}</td><td class="num">${dinero(m.costo)}</td>
      <td class="num">${dinero(m.utilidad)}</td><td class="num">${dinero(m.gastos)}</td>
      <td class="num"><b class="${m.queda < 0 ? 'texto-rojo' : ''}">${dinero(m.queda)}</b></td></tr>`).join('');
  document.getElementById('sup-gas-mas').innerHTML = d.lo_mas.map((x) => `<tr>
      <td>${escaparHtml(x.descripcion)}</td><td class="num">${x.veces}</td><td class="num">${dinero(x.total)}</td>
      <td class="num">${d.total ? Math.round((x.total / d.total) * 100) : 0}%</td></tr>`).join('')
    || '<tr><td colspan="4" class="texto-suave">Sin gastos en estos días</td></tr>';
  document.getElementById('sup-gas-sucursales').innerHTML = d.por_sucursal.map((s) => `<tr>
      <td>${escaparHtml(s.sucursal)}</td><td class="num">${s.num}</td><td class="num">${dinero(s.total)}</td></tr>`).join('')
    || '<tr><td colspan="3" class="texto-suave">Sin gastos en estos días</td></tr>';
  document.getElementById('sup-gas-cuerpo').innerHTML = d.gastos.map((g) => `<tr class="${g.cancelado ? 'fila-cancelada' : ''}">
      <td style="white-space:nowrap">${escaparHtml(supGasFecha(g.fecha))}</td><td>${escaparHtml(g.sucursal)}</td>
      <td>${escaparHtml(g.descripcion)}${g.cancelado ? `<small class="texto-suave"> · cancelado${g.motivo_cancelacion ? `: ${escaparHtml(g.motivo_cancelacion)}` : ''}</small>` : ''}</td>
      <td class="num">${dinero(g.monto)}</td><td>${g.forma_pago === 'caja' ? 'Con dinero de la caja' : 'Aparte'}</td>
      <td>${escaparHtml(g.usuario)}${g.lo_agrego_el_jefe ? ' <small class="texto-suave">(jefe)</small>' : ''}</td>
      <td>${g.se_puede_cancelar ? `<button class="boton chico peligro-suave" data-cancelar-gasto-sup="${g.id}">Cancelar</button>` : ''}</td></tr>`).join('')
    || '<tr><td colspan="7" class="texto-suave">No hay gastos en estos días.</td></tr>';
}

function agregarGastoSup() {
  const d = SupGas.datos;
  const sucursales = (d && d.sucursales) || (Sup.filtros?.sucursales || []);
  const hoy = (d && d.hoy) || supDia(0);
  const elegida = document.getElementById('sup-gas-sucursal').value;
  const modal = abrirModal(`
    <h3>Agregar un gasto</h3>
    <label>Farmacia
      <select id="gas-sucursal">${sucursales.map((s) => `<option value="${s.id}" ${String(s.id) === elegida ? 'selected' : ''}>${escaparHtml(s.nombre)}</option>`).join('')}</select>
    </label>
    <label>¿En qué se gastó? <input type="text" id="gas-descripcion" list="gas-sugerencias" maxlength="150" placeholder="Por ejemplo: Renta, Contador, Luz…"></label>
    <datalist id="gas-sugerencias">${((d && d.descripciones) || []).map((x) => `<option value="${escaparHtml(x)}"></option>`).join('')}</datalist>
    <div class="fila">
      <label>Monto <input type="number" id="gas-monto" min="0.01" step="0.01" inputmode="decimal" placeholder="0.00"></label>
      <label>Fecha <input type="date" id="gas-fecha" value="${hoy}" max="${hoy}"></label>
    </div>
    <p class="texto-suave">No sale de ninguna caja. Queda como gasto de esa farmacia.</p>
    <div id="gas-error" class="mensaje-error" hidden></div>
    <div class="pie">
      <button class="boton" id="gas-cancelar">Cancelar</button>
      <button class="boton primario" id="gas-guardar">Guardar gasto</button>
    </div>`);
  modal.querySelector('#gas-cancelar').addEventListener('click', cerrarModal);
  modal.querySelector('#gas-guardar').addEventListener('click', async () => {
    const error = modal.querySelector('#gas-error');
    try {
      await api('/api/gastos-central', {
        method: 'POST',
        body: {
          sucursal_id: Number(modal.querySelector('#gas-sucursal').value), descripcion: modal.querySelector('#gas-descripcion').value,
          monto: modal.querySelector('#gas-monto').value, fecha: modal.querySelector('#gas-fecha').value,
        },
      });
      cerrarModal();
      aviso('Gasto guardado', 'exito');
      cargarGastosSup();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    }
  });
}

document.getElementById('sup-gas-agregar').addEventListener('click', agregarGastoSup);
document.getElementById('sup-gas-actualizar').addEventListener('click', cargarGastosSup);
for (const id of ['sup-gas-sucursal', 'sup-gas-periodo']) document.getElementById(id).addEventListener('change', cargarGastosSup);
document.getElementById('sup-gas-cuerpo').addEventListener('click', async (e) => {
  const boton = e.target.closest('[data-cancelar-gasto-sup]');
  if (!boton) return;
  const g = SupGas.datos.gastos.find((x) => x.id === Number(boton.dataset.cancelarGastoSup));
  if (!g) return;
  const confirmado = await confirmar({ titulo: 'Cancelar gasto', mensaje: `${dinero(g.monto)} · ${g.descripcion} (${g.sucursal})`, boton: 'Cancelar el gasto', botonNo: 'No', peligro: true });
  if (!confirmado) return;
  try {
    await api(`/api/gastos-central/${g.id}/cancelar`, { method: 'POST', body: {} });
    aviso('Gasto cancelado', 'exito');
    cargarGastosSup();
  } catch (err) {
    aviso(err.message, 'error');
  }
});
