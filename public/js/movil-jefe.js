// Lo del jefe en el celular: Inicio (lo vendido hoy en cada sucursal, lo que falta autorizar y las
// alertas), Movimientos como en Eleventa y "Más" (ventas y utilidad, recomendaciones de qué pedir, cortes de caja, créditos,
// inventario de las sucursales, el inventario de cada semana y su revisión, registro de cambios y
// productos por día). Los administradores también usan Movimientos (de su sucursal). Usa las
// funciones de movil.js.
M.jefe = {
  movs: { filtros: null, lista: [], siguiente: 0, hayMas: false, q: '', cargando: false },
  cambios: { lista: [], siguiente: 0, hayMas: false },
  conteo: null,
  pantalla: '', // la que está abierta en "Más"
};

const CLASES_MOVIMIENTO = {
  venta: 'Venta', entrada: 'Entrada', salida: 'Salida', ajuste: 'Ajuste', apoyo: 'Apoyo', conteo: 'Conteo',
  cancelacion: 'Venta cancelada', devolucion: 'Devolución', recepcion: 'Recepción', alta: 'Alta de producto', prestamo: 'Préstamo',
};
const LISTAS_INVENTARIO = {
  bajo_minimo: 'Bajo mínimo', agotados: 'Agotados', negativos: 'Existencia negativa', sin_movimiento: 'Sin movimiento', valor: 'De más valor',
};

// 'AAAA-MM-DD' en la hora del celular
function diaLocal(dias = 0) {
  const fecha = new Date();
  fecha.setDate(fecha.getDate() + dias);
  return fecha.toLocaleDateString('en-CA');
}

const piezas = (n) => `${cantidadTexto(n)} pza${Math.abs(Number(n)) === 1 ? '' : 's'}`;

// ---------- Inicio ----------
async function cargarInicio({ fresco = false } = {}) {
  const caja = $('ini-sucursales');
  $('ini-saludo').textContent = `Hola, ${String(M.usuario.nombre || '').split(' ')[0]}`;
  const hoy = new Date().toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
  $('ini-fecha').textContent = hoy.charAt(0).toUpperCase() + hoy.slice(1);
  if (!caja.children.length || fresco) caja.innerHTML = '<div class="m-cargando">Cargando…</div>';
  try {
    pintarInicio(await api(`/api/supervision/inicio${fresco ? '?fresco=1' : ''}`));
  } catch (error) {
    caja.innerHTML = `<div class="m-no-encontrados">${escaparHtml(error.message)}</div>`;
  }
}

// "28 dic"
const fechaCortaJefe = (dia) => new Date(`${dia}T12:00:00`).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' });
// Cuándo es un inventario: "semana del 28 dic" (los de antes, por día: "3 nov")
const cuandoConteo = (c) => (c.turno === 'semana' ? `semana del ${fechaCortaJefe(c.fecha)}` : fechaDia(`${c.fecha} 12:00:00`));

// Cómo va un inventario: "15 de 21 contados", "95% cuadró"
function textoConteoJefe(c) {
  if (c.estado === 'abierto') return `<b>${c.contados} de ${c.productos}</b> contados${c.contados ? ` · ${c.sin_diferencia} cuadran` : ''}`;
  if (c.estado === 'cancelado') return 'cancelado';
  if (!c.contados) return '<b class="m-rojo">no se contó</b>';
  return `terminado · <b>${c.exactitud ?? 0}%</b> cuadró${c.contados < c.productos ? ` (${c.contados} de ${c.productos} contados)` : ''}`
    + `${c.por_autorizar ? ` · <b class="m-rojo">${c.por_autorizar} por autorizar</b>` : ''}`;
}

// El inventario de esta semana, y la semana pasada si no se contó o se quedó a medias
function textoInventarioSemana(s) {
  const i = s.inventario_semana;
  if (!i) return s.conteo_hoy ? `Inventario: ${textoConteoJefe(s.conteo_hoy)}` : '<span class="m-suave">Inventario: por empezar</span>';
  if (!i.en_lista && !i.conteo) return '<span class="m-suave">Inventario: sin lista (ármala en Más → Lista del inventario)</span>';
  const pasada = i.anterior_estado === 'no_se_hizo' ? ' · La semana pasada <b class="m-rojo">no se contó</b>'
    : i.anterior_estado === 'incompleto' ? ` · La semana pasada se contaron <b class="m-rojo">${i.anterior.contados} de ${i.anterior.productos}</b>` : '';
  return `Inventario de la semana: ${i.conteo ? textoConteoJefe(i.conteo) : '<span class="m-suave">por empezar</span>'}${pasada}`
    + `${i.completo ? ` · Completo: <b>${i.completo.contados} de ${i.completo.productos}</b>` : ''}`;
}

function chipInventario(s, lista, cantidad, extra = '') {
  const clase = !cantidad ? '' : lista === 'negativos' ? 'peligro' : 'alerta';
  return `<button class="m-chip-boton ${clase}" data-lista="${lista}" data-sucursal="${s.sucursal_id}">${LISTAS_INVENTARIO[lista]} <b>${cantidad}</b>${extra}</button>`;
}

// Lo vendido hoy en la sucursal (lo que ya subieron sus cajas)
function ventasHoyTarjeta(s) {
  const v = s.ventas_hoy;
  if (!v) {
    return `<div class="m-sucursal-fila"><b>${escaparHtml(s.sucursal)}</b><span>$0.00<small>vendido hoy</small></span></div>
      <div class="m-conteo-hoy m-suave">Todavía sin ventas hoy</div>`;
  }
  const cambio = v.cambio_semana == null ? ''
    : ` · <span class="${v.cambio_semana >= 0 ? 'm-verde' : 'm-rojo'}">${v.cambio_semana >= 0 ? '+' : ''}${v.cambio_semana}% vs. el ${escaparHtml(new Date(Date.now() - 7 * 86400000).toLocaleDateString('es-MX', { weekday: 'long' }))} pasado</span>`;
  const corte = v.ultimo_corte;
  const partesCorte = corte ? diferenciasDeCorte(corte.diferencia, corte.diferencia_usd) : [];
  return `<div class="m-sucursal-fila"><b>${escaparHtml(s.sucursal)}</b><span>${dinero(v.total)}<small>vendido hoy</small></span></div>
    <div class="m-conteo-hoy">${v.num_ventas} venta(s) · utilidad <b>${dinero(v.ganancia)}</b> · ticket ${dinero(v.ticket_promedio)}${cambio}${v.canceladas ? ` · <b class="m-rojo">${v.canceladas} cancelada(s)</b>` : ''}</div>
    ${corte ? `<button class="m-linea-boton" data-corte="${corte.id}">Último corte: ${escaparHtml(fechaCorta(corte.fecha))} ·
      ${partesCorte.map((p) => `<b class="${p.falta ? 'm-rojo' : ''}">${p.falta ? 'faltaron' : 'sobraron'} ${p.cuanto}</b>`).join(' · ') || 'cuadró'}</button>` : ''}
    ${v.creditos ? `<div class="m-conteo-hoy">Créditos por cobrar: <b>${dinero(v.creditos)}</b> (${v.clientes_con_saldo} cliente(s))</div>` : ''}`;
}

function pintarInicio(r) {
  pintarGlobosAutorizar(r.por_autorizar.length);
  $('ini-autorizar').innerHTML = r.por_autorizar.length ? `<div class="m-alerta-tarjeta">
    <b>${r.por_autorizar.length === 1 ? 'Un inventario por autorizar' : `${r.por_autorizar.length} inventarios por autorizar`}</b>
    ${r.por_autorizar.map((c) => `<button data-conteo="${c.id}"><span>${escaparHtml(c.sucursal)} · ${escaparHtml(c.titulo || 'Inventario')} · ${escaparHtml(cuandoConteo(c))}</span>
      <small>${c.por_autorizar} diferencia(s) · faltan ${dinero(c.faltante)} · sobran ${dinero(c.sobrante)}</small></button>`).join('')}
  </div>` : '';
  $('ini-sucursales').innerHTML = r.sucursales.map((s) => `
    <div class="m-sucursal-tarjeta">
      ${r.ventas_disponibles ? `${ventasHoyTarjeta(s)}<div class="m-separador"></div>
      <div class="m-conteo-hoy">Inventario: <b>${dinero(s.valor_costo)}</b> a costo · ${piezas(s.piezas)}</div>`
    : `<div class="m-sucursal-fila"><b>${escaparHtml(s.sucursal)}</b><span>${dinero(s.valor_costo)}<small>a costo · ${piezas(s.piezas)}</small></span></div>`}
      <div class="m-conteo-hoy">${textoInventarioSemana(s)}</div>
      <div class="m-chips">
        ${chipInventario(s, 'bajo_minimo', s.bajo_minimo)}
        ${chipInventario(s, 'agotados', s.agotados)}
        ${chipInventario(s, 'negativos', s.negativos)}
        ${chipInventario(s, 'sin_movimiento', s.sin_movimiento, s.sin_movimiento ? ` · ${dinero(s.valor_sin_movimiento)}` : '')}
      </div>
    </div>`).join('') || '<div class="m-vacio">No hay sucursales activas.</div>';
  $('ini-alertas').innerHTML = r.alertas.map(filaCambio).join('') || '<li class="m-sin-datos">Sin alertas en los últimos 7 días.</li>';
}

function pintarGlobosAutorizar(n) {
  for (const id of ['nav-inicio', 'nav-mas', 'mas-globo-conteos']) {
    const globo = $(id);
    if (!globo) continue;
    globo.hidden = !n;
    globo.textContent = n;
  }
}

async function revisarPorAutorizar() {
  if (!esJefe()) return;
  try {
    pintarGlobosAutorizar((await api('/api/conteos?estado=por_autorizar&limite=20')).length);
  } catch { /* se intenta de nuevo más tarde */ }
}

async function verListaInventario(sucursalId, lista) {
  const sucursal = nombreSucursal(sucursalId);
  try {
    const r = await api(`/api/supervision/inventario/lista?sucursal_id=${sucursalId}&lista=${lista}`);
    const hoja = abrirHoja(`
      <h3>${escaparHtml(LISTAS_INVENTARIO[lista])} — ${escaparHtml(sucursal)}</h3>
      ${lista === 'sin_movimiento' ? '<p>Productos con piezas que no se han movido en 60 días: dinero detenido.</p>' : ''}
      <ul class="m-tabla-hoja">${r.productos.map((p) => `<li data-producto="${p.producto_id}">
        <span>${escaparHtml(p.descripcion)}</span><b>${cantidadTexto(p.existencia)}</b>
        <small>${escaparHtml(p.codigo_barras || 'Sin código')}${p.minimo > 0 ? ` · mínimo ${cantidadTexto(p.minimo)}` : ''}${p.valor_costo ? ` · ${dinero(p.valor_costo)}` : ''}${p.actualizado && lista === 'sin_movimiento' ? ` · último cambio ${escaparHtml(fechaDia(p.actualizado))}` : ''}</small>
      </li>`).join('') || '<li><span>No hay productos en esta lista.</span></li>'}</ul>
      ${r.total > r.productos.length ? `<p>Se muestran ${r.productos.length} de ${r.total}.</p>` : ''}
      <button class="m-boton secundario" data-r="no">Cerrar</button>`);
    hoja.querySelector('[data-r="no"]').addEventListener('click', () => cerrarHoja());
    hoja.querySelectorAll('li[data-producto]').forEach((li) => li.addEventListener('click', async () => {
      cerrarHoja();
      try {
        const producto = await productoPorId(Number(li.dataset.producto));
        mostrarVista('consultar');
        mostrarProducto(producto);
      } catch (error) {
        aviso(error.message, 'error');
      }
    }));
  } catch (error) {
    aviso(error.message, 'error');
  }
}

$('ini-actualizar').addEventListener('click', () => cargarInicio({ fresco: true }));
$('ini-autorizar').addEventListener('click', (e) => {
  const boton = e.target.closest('[data-conteo]');
  if (boton) abrirConteoJefe(Number(boton.dataset.conteo));
});
$('ini-sucursales').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-lista]');
  if (chip) verListaInventario(Number(chip.dataset.sucursal), chip.dataset.lista);
  const corte = e.target.closest('[data-corte]');
  if (corte) verCorteJefe(Number(corte.dataset.corte));
});

// ---------- Movimientos ----------
function filaMovimientoJefe(m) {
  const cantidad = m.delta == null ? `= ${cantidadTexto(m.cantidad)}` : `${m.delta > 0 ? '+' : '−'}${cantidadTexto(Math.abs(m.delta))}`;
  const saldo = m.hay == null ? '' : `había ${m.habia == null ? '—' : cantidadTexto(m.habia)} → hay ${cantidadTexto(m.hay)}`;
  return `<li>
    <span><b>${escaparHtml(CLASES_MOVIMIENTO[m.clase] || m.clase)}</b>${M.jefe.movs.filtros?.sucursales.length > 1 ? ` · ${escaparHtml(m.sucursal)}` : ''}</span>
    <span class="${m.delta == null ? '' : m.delta > 0 ? 'mas' : 'menos'}">${cantidad}</span>
    <small class="m-mov-producto">${escaparHtml(m.producto)}</small>
    <small>${saldo ? `${saldo} · ` : ''}${escaparHtml(fechaCorta(m.fecha))} · ${escaparHtml(m.usuario || '')}${m.nota ? ` · ${escaparHtml(m.nota)}` : ''}</small>
  </li>`;
}

async function abrirMovimientos() {
  const m = M.jefe.movs;
  if (!m.filtros) {
    try {
      m.filtros = await api('/api/movimientos/filtros');
    } catch (error) {
      $('mov-lista').innerHTML = `<li class="m-sin-datos">${escaparHtml(error.message)}</li>`;
      return;
    }
    const selector = $('mov-sucursal');
    selector.innerHTML = (m.filtros.jefe ? '<option value="">Todas las sucursales</option>' : '')
      + m.filtros.sucursales.map((s) => `<option value="${s.id}">${escaparHtml(s.nombre)}</option>`).join('');
    selector.hidden = !m.filtros.jefe;
  }
  cargarMovimientos();
}

function rangoMovimientos() {
  const dias = $('mov-dias').value;
  if (dias === 'ayer') return { desde: diaLocal(-1), hasta: diaLocal(-1) };
  return { desde: diaLocal(1 - Number(dias || 1)), hasta: diaLocal(0) };
}

function pintarChipProducto() {
  const q = M.jefe.movs.q;
  $('mov-producto').innerHTML = q ? `<button class="m-chip-boton activo" id="mov-quitar-producto">Producto: ${escaparHtml(q)} <b>✕</b></button>` : '';
}

async function cargarMovimientos({ mas = false } = {}) {
  const m = M.jefe.movs;
  if (m.cargando) {
    // Cambiaron un filtro (o escanearon un producto) mientras cargaba: al terminar se pide otra vez con lo nuevo
    if (!mas) m.otraVez = true;
    pintarChipProducto();
    return;
  }
  m.cargando = true;
  m.otraVez = false;
  const { desde, hasta } = rangoMovimientos();
  const parametros = new URLSearchParams({ desde, hasta, desde_fila: mas ? m.siguiente : 0 });
  if ($('mov-sucursal').value) parametros.set('sucursal_id', $('mov-sucursal').value);
  if ($('mov-tipo').value) parametros.set('tipo', $('mov-tipo').value);
  if (m.q) parametros.set('q', m.q);
  if (!mas) $('mov-lista').innerHTML = '<li class="m-sin-datos">Cargando…</li>';
  pintarChipProducto();
  try {
    const r = await api(`/api/movimientos?${parametros}`);
    if (m.otraVez) return; // ya son otros filtros: esta respuesta no sirve (abajo se pide otra vez)
    m.lista = mas ? [...m.lista, ...r.movimientos] : r.movimientos;
    m.siguiente = r.siguiente;
    m.hayMas = r.hay_mas;
    if (r.resumen) {
      const clases = Object.entries(r.resumen.por_clase).sort((a, b) => b[1].movimientos - a[1].movimientos);
      $('mov-resumen').innerHTML = clases.map(([clase, d]) => `<span class="m-chip">${escaparHtml(CLASES_MOVIMIENTO[clase] || clase)} <b>${d.movimientos}</b> · ${piezas(d.piezas)}</span>`).join('')
        + (r.fuente === 'local' ? '<span class="m-chip vencida">Sin conexión: solo lo de esta computadora</span>' : '');
    }
    $('mov-lista').innerHTML = m.lista.map(filaMovimientoJefe).join('')
      || '<li class="m-sin-datos">No hay movimientos con estos filtros. Escanea o escribe un producto para ver solo los suyos.</li>';
    $('mov-mas').hidden = !m.hayMas;
  } catch (error) {
    if (!m.otraVez) $('mov-lista').innerHTML = `<li class="m-sin-datos">${escaparHtml(error.message)}</li>`;
  } finally {
    m.cargando = false;
    if (m.otraVez) cargarMovimientos();
  }
}

function filtrarMovimientosPorProducto(texto) {
  M.jefe.movs.q = String(texto || '').trim();
  cargarMovimientos();
}

for (const id of ['mov-dias', 'mov-sucursal', 'mov-tipo']) $(id).addEventListener('change', () => cargarMovimientos());
$('mov-mas').addEventListener('click', () => cargarMovimientos({ mas: true }));
$('mov-producto').addEventListener('click', (e) => {
  if (e.target.closest('#mov-quitar-producto')) filtrarMovimientosPorProducto('');
});

// ---------- Registro de cambios ----------
function filaCambio(c) {
  return `<li class="${c.alerta ? 'alerta' : ''}">
    <span><b>${escaparHtml(c.titulo)}</b>${c.sucursal ? ` · ${escaparHtml(c.sucursal)}` : ''}</span>
    <span>${c.alerta ? '<svg class="icono"><use href="#i-alerta"/></svg>' : ''}</span>
    <small class="m-mov-producto">${escaparHtml(c.descripcion)}</small>
    <small>${escaparHtml(fechaCorta(c.fecha))}${c.usuario ? ` · ${escaparHtml(c.usuario)}` : ''}${c.origen === 'celular' ? ' · desde el celular' : ''}${c.por_subir ? ' · por subir' : ''}</small>
  </li>`;
}

// ---------- Más ----------
function mostrarMenuMas() {
  M.jefe.pantalla = '';
  $('mas-menu').hidden = false;
  $('mas-detalle').hidden = true;
  revisarPorAutorizar();
}

function pantallaMas(titulo, subtitulo = '', pantalla = '') {
  if (M.vista !== 'mas') mostrarVista('mas');
  M.jefe.pantalla = pantalla;
  $('mas-menu').hidden = true;
  $('mas-detalle').hidden = false;
  $('mas-titulo').textContent = titulo;
  $('mas-subtitulo').textContent = subtitulo;
  const contenido = $('mas-contenido');
  contenido.innerHTML = '<div class="m-cargando">Cargando…</div>';
  window.scrollTo({ top: 0 });
  return contenido;
}

async function pantallaInventario() {
  const caja = pantallaMas('Inventario de las sucursales', 'Toca un número para ver los productos');
  try {
    const r = await api('/api/supervision/inventario?fresco=1');
    caja.innerHTML = r.sucursales.map((s) => `
      <div class="m-sucursal-tarjeta">
        <div class="m-sucursal-fila"><b>${escaparHtml(s.sucursal)}</b><span>${dinero(s.valor_costo)}<small>a costo · a la venta ${dinero(s.valor_venta)}</small></span></div>
        <div class="m-conteo-hoy">${s.productos} productos con existencia · ${piezas(s.piezas)}</div>
        <div class="m-chips">
          ${chipInventario(s, 'bajo_minimo', s.bajo_minimo)}
          ${chipInventario(s, 'agotados', s.agotados)}
          ${chipInventario(s, 'negativos', s.negativos)}
          ${chipInventario(s, 'sin_movimiento', s.sin_movimiento, s.sin_movimiento ? ` · ${dinero(s.valor_sin_movimiento)}` : '')}
          <button class="m-chip-boton" data-lista="valor" data-sucursal="${s.sucursal_id}">De más valor</button>
        </div>
      </div>`).join('');
  } catch (error) {
    caja.innerHTML = `<div class="m-no-encontrados">${escaparHtml(error.message)}</div>`;
  }
}

function filaConteoJefe(r, conteo) {
  const propio = r.contado_por === M.usuario.id;
  const elegible = conteo.estado === 'por_autorizar' && r.decision === 'pendiente' && r.contado != null;
  const decision = { aprobado: r.decisor ? 'Ajuste aprobado' : 'Se ajustó al terminar', rechazado: 'No se ajustó', cuadra: 'Cuadró', no_contado: 'No se contó', pendiente: '' }[r.decision] || '';
  const recuento = r.reconteos && r.primer_conteo != null && r.primer_conteo !== r.contado ? `contó ${cantidadTexto(r.primer_conteo)} y luego ${cantidadTexto(r.contado)}` : `contó ${cantidadTexto(r.contado)}`;
  return `<li class="m-renglon m-conteo-renglon ${r.diferencia < 0 ? 'faltan' : 'sobran'}">
    ${elegible ? `<input type="checkbox" class="m-elegir" data-renglon="${r.id}" ${propio ? 'disabled' : 'checked'} aria-label="Elegir">` : '<span></span>'}
    <div>
      <div class="m-renglon-nombre">${escaparHtml(r.descripcion)}</div>
      <div class="m-renglon-dato">Sistema ${cantidadTexto(r.existencia_sistema)} · ${recuento}${r.motivo ? ` · ${escaparHtml(r.motivo)}` : ''}</div>
      <div class="m-renglon-dato">${escaparHtml(r.contador)}${r.razon_texto ? ` · ${escaparHtml(r.razon_texto)}` : ''}${propio && elegible ? ' · <b>lo contaste tú: otro jefe lo autoriza</b>' : ''}${decision ? ` · <b>${decision}</b>${r.decisor ? ` (${escaparHtml(r.decisor)})` : ''}` : ''}</div>
    </div>
    <span class="m-diferencia ${r.diferencia < 0 ? 'menos' : 'mas'}">${r.diferencia > 0 ? '+' : '−'}${cantidadTexto(Math.abs(r.diferencia))}<small>${dinero(Math.abs(r.valor))}</small></span>
  </li>`;
}

async function abrirConteoJefe(id) {
  const caja = pantallaMas('Inventario', '', 'conteo');
  try {
    M.jefe.conteo = await api(`/api/conteos/${id}`);
    pintarConteoJefe();
  } catch (error) {
    caja.innerHTML = `<div class="m-no-encontrados">${escaparHtml(error.message)}</div>`;
  }
}

function pintarConteoJefe() {
  const c = M.jefe.conteo;
  const caja = $('mas-contenido');
  $('mas-titulo').textContent = `${c.sucursal} · ${c.titulo || 'Inventario'}`;
  const cuando = c.turno === 'semana' ? `Semana del ${fechaCortaJefe(c.fecha)} al ${fechaCortaJefe(c.hasta || c.fecha)}` : fechaDia(`${c.fecha} 12:00:00`);
  $('mas-subtitulo').textContent = `${cuando} · ${c.contados} de ${c.productos} contados · ${c.contados ? `${c.exactitud ?? 0}% cuadró` : 'nadie lo contó'}${c.terminador ? ` · terminó ${c.terminador}` : ''}`;
  const diferencias = c.renglones.filter((r) => r.contado != null && r.estado !== 'cuadra');
  const cuadran = c.renglones.filter((r) => r.estado === 'cuadra');
  const sinContar = c.renglones.filter((r) => r.contado == null);
  const elegibles = diferencias.filter((r) => c.estado === 'por_autorizar' && r.decision === 'pendiente');
  caja.innerHTML = `
    <div class="m-resumen"><span>Faltan <b>${dinero(c.faltante)}</b></span><span>Sobran <b>${dinero(c.sobrante)}</b></span></div>
    ${c.estado === 'abierto' ? '<div class="m-explicacion">Todavía lo están contando. Al terminarlo, la existencia queda en lo que se contó y lo ves en la Revisión semanal.</div>' : ''}
    ${elegibles.length ? '<div class="m-explicacion">Al <b>aprobar</b>, el inventario se ajusta por la diferencia (se respetan las ventas hechas después de contar). Al <b>rechazar</b> no se toca.</div>' : ''}
    <div class="m-titulo-seccion">Con diferencia (${diferencias.length})</div>
    <ul class="m-lista">${diferencias.map((r) => filaConteoJefe(r, c)).join('') || '<li class="m-sin-datos">Ninguna: todo cuadró.</li>'}</ul>
    ${elegibles.length ? `<div class="m-botones-fila">
      <button class="m-boton principal" data-autorizar="aprobar">Aprobar ajuste</button>
      <button class="m-boton secundario" data-autorizar="rechazar">Rechazar</button>
    </div>` : ''}
    <div class="m-titulo-seccion">Cuadraron (${cuadran.length})</div>
    <ul class="m-tabla-hoja">${cuadran.map((r) => `<li><span>${escaparHtml(r.descripcion)}</span><b>${cantidadTexto(r.contado)}</b><small>${escaparHtml(r.contador)}</small></li>`).join('') || '<li><span>Ninguno</span></li>'}</ul>
    ${sinContar.length ? `<div class="m-titulo-seccion">Sin contar (${sinContar.length})</div>
      <ul class="m-tabla-hoja">${sinContar.map((r) => `<li><span>${escaparHtml(r.descripcion)}</span><small>${escaparHtml(r.razon_texto || '')}</small></li>`).join('')}</ul>` : ''}`;
}

async function autorizarConteo(decision) {
  const c = M.jefe.conteo;
  const ids = [...$('mas-contenido').querySelectorAll('.m-elegir:checked')].map((x) => Number(x.dataset.renglon));
  if (!ids.length) {
    aviso('Elige al menos una diferencia', 'error');
    return;
  }
  const elegidos = c.renglones.filter((r) => ids.includes(r.id));
  const valor = elegidos.reduce((t, r) => t + r.valor, 0);
  const confirmado = await confirmarHoja({
    titulo: decision === 'aprobar' ? 'Aprobar ajuste' : 'Rechazar diferencias',
    mensaje: decision === 'aprobar'
      ? `Se ajusta el inventario de <b>${elegidos.length} producto(s)</b> en ${escaparHtml(c.sucursal)} (${valor < 0 ? 'faltan' : 'sobran'} ${dinero(Math.abs(valor))}).`
      : `No se toca el inventario de <b>${elegidos.length} producto(s)</b>.`,
    boton: decision === 'aprobar' ? 'Aprobar' : 'Rechazar',
    peligro: decision === 'rechazar',
  });
  if (!confirmado) return;
  try {
    M.jefe.conteo = await api(`/api/conteos/${c.id}/autorizar`, { method: 'POST', body: { [decision]: ids } });
    pintarConteoJefe();
    aviso(decision === 'aprobar' ? 'Ajuste aplicado al inventario' : 'Diferencias rechazadas', 'exito');
    revisarPorAutorizar();
  } catch (error) {
    aviso(error.message, 'error');
  }
}

// ---------- Revisión semanal del inventario ----------
// El inventario de cada semana (como la hoja de Excel): lo que faltó o sobró, quién contó y quién cobró
// desde el inventario anterior, junto a las 3 semanas anteriores para ver si a un producto le falta seguido.
// El jefe la marca como revisada cuando ya se terminó de contar.
const sumarDiasTexto = (dia, n) => {
  const [a, m, d] = dia.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
};
const fechaHoraTexto = (iso) => (iso ? new Date(iso).toLocaleString('es-MX', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
// Cuándo se contó: "El lun 28 de dic, 7:08 p.m." si fue de una vez, o "Del … al …"
function cuandoContaron(c) {
  const inicio = fechaHoraTexto(c.inicio);
  const fin = fechaHoraTexto(c.fin);
  return inicio === fin ? `El ${inicio}` : `Del ${inicio} al ${fin}`;
}
const conSigno = (n) => (n ? `${n > 0 ? '+' : '−'}${cantidadTexto(Math.abs(n))}` : '0');
const ESTADO_SEMANA = { hecho: 'Contado', contando: 'Contando', pendiente: 'Pendiente', no_se_hizo: 'No se contó', sin_lista: 'Sin lista', por_venir: 'Por venir' };
const TEXTO_SIN_CONTEO = {
  pendiente: 'Todavía no empiezan a contar el inventario de esta semana.',
  no_se_hizo: 'Esta semana nadie contó el inventario.',
  sin_lista: 'Esta farmacia todavía no tenía lista del inventario.',
  por_venir: 'Esta semana todavía no llega.',
};

function chipSemana(col) {
  const c = col.conteo;
  if (!c) return `<span class="m-chip ${col.estado === 'no_se_hizo' ? 'vencida' : 'enviada'}">${ESTADO_SEMANA[col.estado] || col.estado}</span>`;
  if (c.estado === 'por_autorizar') return '<span class="m-chip vencida">Falta ajustar</span>';
  if (col.estado === 'contando') return `<span class="m-chip enviada">Contando: ${c.contados} de ${c.productos}</span>`;
  if (c.piezas_faltan) return `<span class="m-chip vencida">Faltan ${cantidadTexto(c.piezas_faltan)}</span>`;
  if (c.piezas_sobran) return `<span class="m-chip enviada">Sobran ${cantidadTexto(c.piezas_sobran)}</span>`;
  return '<span class="m-chip vendida">Cuadró</span>';
}

async function pantallaSemana({ sucursalId = null, desde = '', recargar = false } = {}) {
  const caja = recargar ? $('mas-contenido') : pantallaMas('Revisión semanal', 'El inventario de cada semana', 'semana');
  if (recargar) caja.innerHTML = '<div class="m-cargando">Cargando…</div>';
  try {
    const sucursal = sucursalId || M.jefe.semana?.sucursal_id || '';
    M.jefe.semana = await api(`/api/conteos/semana?sucursal_id=${sucursal}${desde ? `&desde=${desde}` : ''}`);
    pintarSemana();
  } catch (error) {
    caja.innerHTML = `<div class="m-no-encontrados">${escaparHtml(error.message)}</div>`;
  }
}

function pintarSemana() {
  const h = M.jefe.semana;
  const t = h.totales;
  const c = h.conteo;
  const actual = h.semanas[h.semanas.length - 1];
  const anteriores = h.semanas.slice(0, -1);
  $('mas-subtitulo').textContent = `${h.sucursal}: del ${fechaCortaJefe(h.desde)} al ${fechaCortaJefe(h.hasta)}`;
  // Lo de las semanas anteriores de un producto: "14 dic −1 · 21 dic ✓"
  const historia = (p) => anteriores.map((col) => {
    const x = col.conteo ? p.celdas[col.conteo.id] : null;
    const valor = !col.conteo ? (col.estado === 'sin_lista' ? 'sin lista' : 'sin inventario')
      : !x ? '—' : x.estado === 'no_contado' ? 'no se contó' : x.diferencia ? conSigno(x.diferencia) : '✓';
    return `${fechaCortaJefe(col.desde)} ${valor}`;
  }).join(' · ');
  const difs = c ? h.productos.map((p) => ({ p, x: p.celdas[c.id] })).filter(({ x }) => x && (x.estado === 'faltan' || x.estado === 'sobran')) : [];
  const repetidos = h.productos.filter((p) => p.semanas_con_diferencia >= 2);
  const tarjeta = c ? `<li class="m-semana-turno m-semana-abrir" data-conteo="${c.id}">
      <div class="m-dia-fila"><b>Inventario de la semana</b>${chipSemana(actual)}</div>
      <small>Contó ${escaparHtml(c.contaron.join(', ') || '—')} · ${c.contados} de ${c.productos} productos · ${c.exactitud ?? 0}% cuadró</small>
      <small>${escaparHtml(cuandoContaron(c))}${c.nota ? ` · ${escaparHtml(c.nota)}` : ''}</small>
      <small>Cobraron desde el inventario anterior${c.periodo_desde ? ` (${escaparHtml(fechaHoraTexto(c.periodo_desde))})` : ''}: ${c.cobraron == null ? 'sin datos'
    : escaparHtml(c.cobraron.map((v) => `${v.usuario} (${v.ventas})`).join(', ') || 'nadie')}</small>
      ${difs.length ? `<ul class="m-semana-difs">${difs.map(({ p, x }) => `<li class="${x.estado === 'faltan' ? 'menos' : 'mas'}">
        <span>${escaparHtml(p.descripcion)}<small>sistema ${cantidadTexto(x.sistema)} · contó ${cantidadTexto(x.contado)}${x.motivo ? ` · ${escaparHtml(x.motivo)}` : ''}</small>
          ${anteriores.length ? `<small>Antes: ${escaparHtml(historia(p))}</small>` : ''}</span>
        <b>${conSigno(x.diferencia)}</b></li>`).join('')}</ul>` : '<small>Todo lo que se contó cuadró.</small>'}
      <button class="m-linea-boton m-semana-ver" data-conteo="${c.id}">Ver producto por producto ›</button>
    </li>`
    : `<li class="m-semana-turno ${h.estado === 'no_se_hizo' ? 'sin-hacer' : ''}"><div class="m-dia-fila"><b>Inventario de la semana</b>${chipSemana(actual)}</div>
      <small>${TEXTO_SIN_CONTEO[h.estado] || ''}</small></li>`;
  $('mas-contenido').innerHTML = `
    <div class="m-chips">${h.sucursales.map((s) => `<button class="m-chip-boton ${s.id === h.sucursal_id ? 'activo' : ''}" data-sem-sucursal="${s.id}">${escaparHtml(s.nombre)}</button>`).join('')}</div>
    <div class="m-fila-accion m-semana-nav">
      <button class="m-boton secundario" data-sem-ir="-7">← Anterior</button>
      <button class="m-boton secundario" data-sem-ir="7" ${h.hasta >= h.hoy ? 'disabled' : ''}>Siguiente →</button>
    </div>
    <div class="m-resumen"><span>Faltaron <b class="m-rojo">${dinero(t.faltante)}</b></span><span>Sobraron <b>${dinero(t.sobrante)}</b></span></div>
    ${c ? `<div class="m-explicacion">Faltaron <b>${cantidadTexto(t.piezas_faltan)}</b> pieza(s) y sobraron <b>${cantidadTexto(t.piezas_sobran)}</b>. El inventario revisa lo que pasó desde el anterior; la existencia ya quedó en lo que se contó.</div>` : ''}
    <ul class="m-lista">${tarjeta}</ul>
    <div class="m-titulo-seccion">Las últimas 4 semanas</div>
    <ul class="m-tabla-hoja">${h.semanas.map((col) => `<li${col.conteo ? ` class="m-semana-abrir" data-conteo="${col.conteo.id}"` : ''}>
      <span>${escaparHtml(fechaCortaJefe(col.desde))} al ${escaparHtml(fechaCortaJefe(col.hasta))}</span>
      <b class="${col.estado === 'no_se_hizo' || (col.conteo && col.conteo.faltante) ? 'm-rojo' : ''}">${col.conteo ? (col.conteo.faltante ? `faltó ${dinero(col.conteo.faltante)}` : 'cuadró') : ESTADO_SEMANA[col.estado] || ''}</b>
      ${col.conteo ? `<small>${col.conteo.contados} de ${col.conteo.productos} contados · ${col.conteo.exactitud ?? 0}% cuadró${col.estado === 'contando' ? ' · todavía lo están contando' : ''}</small>` : ''}</li>`).join('')}</ul>
    ${repetidos.length ? `<div class="m-titulo-seccion">No cuadraron en 2 semanas o más</div>
      <ul class="m-tabla-hoja">${repetidos.map((p) => `<li><span>${escaparHtml(p.descripcion)}</span><b class="${p.diferencia_total < 0 ? 'm-rojo' : ''}">${conSigno(p.diferencia_total)}</b>
        <small>${p.semanas_con_diferencia} de 4 semanas · ${dinero(Math.abs(p.valor_total))}</small></li>`).join('')}</ul>` : ''}
    ${h.revisada ? `<div class="m-explicacion">Revisada por <b>${escaparHtml(h.revisada.por)}</b> el ${escaparHtml(fechaDia(h.revisada.fecha))}.</div>`
    : h.estado === 'hecho' ? '<button class="m-boton principal" data-sem-revisar>Marcar la semana como revisada</button>'
      : h.estado === 'contando' ? '<div class="m-explicacion">Cuando terminen de contarlo (o se cierre solo el domingo a medianoche) la puedes marcar como revisada.</div>' : ''}`;
}

async function revisarSemana(boton) {
  const h = M.jefe.semana;
  const confirmado = await confirmarHoja({
    titulo: 'Marcar como revisada',
    mensaje: `${escaparHtml(h.sucursal)}, semana del ${escaparHtml(fechaCortaJefe(h.desde))} al ${escaparHtml(fechaCortaJefe(h.hasta))}: faltaron ${cantidadTexto(h.totales.piezas_faltan)} pieza(s) (${dinero(h.totales.faltante)}). Queda en el registro de cambios.`,
    boton: 'Marcar como revisada',
  });
  if (!confirmado) return;
  boton.disabled = true;
  try {
    M.jefe.semana = await api('/api/conteos/semana/revisar', { method: 'POST', body: { sucursal_id: h.sucursal_id, semana: h.desde } });
    pintarSemana();
    aviso('Semana revisada', 'exito');
  } catch (error) {
    aviso(error.message, 'error');
    boton.disabled = false;
  }
}

async function pantallaCambios({ mas = false } = {}) {
  const caja = mas ? $('mas-contenido') : pantallaMas('Registro de cambios', 'Quién cambió qué y cuándo');
  if (!mas) {
    caja.innerHTML = `<div class="m-filtros">
        <select id="cam-dias" aria-label="Días"><option value="7">Últimos 7 días</option><option value="1">Hoy</option><option value="30">Últimos 30 días</option></select>
        <select id="cam-grupo" aria-label="Qué cambios">
          <option value="">Todo</option><option value="alertas">Solo alertas</option><option value="productos">Productos y precios</option>
          <option value="caja">Caja: cancelaciones, cortes y efectivo</option><option value="usuarios">Usuarios y sucursales</option>
          <option value="apoyos">Apoyos</option><option value="cotizaciones">Cotizaciones</option><option value="conteos">Inventarios</option>
        </select>
        <select id="cam-sucursal" aria-label="Sucursal"><option value="">Todas las sucursales</option>
          ${M.sucursales.map((s) => `<option value="${s.id}">${escaparHtml(s.nombre)}</option>`).join('')}</select>
      </div>
      <ul id="cam-lista" class="m-historial m-cambios"><li class="m-sin-datos">Cargando…</li></ul>
      <button id="cam-mas" class="m-boton secundario" hidden>Ver más</button>`;
    for (const id of ['cam-dias', 'cam-grupo', 'cam-sucursal']) caja.querySelector(`#${id}`).addEventListener('change', () => pantallaCambios({ mas: 'recargar' }));
    caja.querySelector('#cam-mas').addEventListener('click', () => pantallaCambios({ mas: true }));
  }
  const estado = M.jefe.cambios;
  const continuar = mas === true;
  const dias = Number(caja.querySelector('#cam-dias').value);
  const parametros = new URLSearchParams({ desde: diaLocal(1 - dias), hasta: diaLocal(0), desde_fila: continuar ? estado.siguiente : 0 });
  if (caja.querySelector('#cam-grupo').value) parametros.set('grupo', caja.querySelector('#cam-grupo').value);
  if (caja.querySelector('#cam-sucursal').value) parametros.set('sucursal_id', caja.querySelector('#cam-sucursal').value);
  try {
    const r = await api(`/api/bitacora?${parametros}`);
    estado.lista = continuar ? [...estado.lista, ...r.cambios] : r.cambios;
    estado.siguiente = r.siguiente;
    caja.querySelector('#cam-lista').innerHTML = estado.lista.map(filaCambio).join('') || '<li class="m-sin-datos">No hay cambios con estos filtros.</li>';
    caja.querySelector('#cam-mas').hidden = !r.hay_mas;
  } catch (error) {
    caja.querySelector('#cam-lista').innerHTML = `<li class="m-sin-datos">${escaparHtml(error.message)}</li>`;
  }
}

// ---------- Lista del inventario de cada farmacia (la arma el jefe) ----------
async function pantallaListaInventario({ sucursalId = null, recargar = false } = {}) {
  const caja = recargar ? $('mas-contenido') : pantallaMas('Lista del inventario', 'Lo que se cuenta cada semana', 'lista');
  try {
    const sucursal = sucursalId || M.jefe.lista?.sucursal_id || '';
    const [lista, departamentos] = await Promise.all([
      api(`/api/conteos/lista${sucursal ? `?sucursal_id=${sucursal}` : ''}`),
      M.jefe.departamentos ? Promise.resolve(M.jefe.departamentos) : api('/api/departamentos').catch(() => []),
    ]);
    M.jefe.lista = lista;
    M.jefe.departamentos = departamentos;
    pintarListaInventario();
  } catch (error) {
    caja.innerHTML = `<div class="m-no-encontrados">${escaparHtml(error.message)}</div>`;
  }
}

function pintarListaInventario() {
  const l = M.jefe.lista;
  const caja = $('mas-contenido');
  $('mas-subtitulo').textContent = `${l.sucursal}: ${l.total} producto(s)${l.total ? ` · unos ${l.minutos} min cada semana` : ''}`;
  const opcionesDepto = (M.jefe.departamentos || []).map((d) => `<option value="${escaparHtml(d.nombre)}">${escaparHtml(d.nombre)}</option>`).join('');
  const otras = l.sucursales.filter((s) => s.id !== l.sucursal_id);
  let departamento = null;
  const productos = l.productos.map((p) => {
    let encabezado = '';
    if (p.departamento !== departamento) {
      departamento = p.departamento;
      encabezado = `<li class="m-dia-departamento">${escaparHtml(departamento || 'Sin departamento')}</li>`;
    }
    return `${encabezado}<li class="m-renglon m-dia-renglon">
      <span class="m-palomita"><svg class="icono"><use href="#i-contar"/></svg></span>
      <div><div class="m-renglon-nombre">${escaparHtml(p.descripcion)}</div><div class="m-renglon-dato">${escaparHtml(p.codigo_barras || 'Sin código')}</div></div>
      <button class="m-accion chica" data-lista-quitar="${p.producto_id}" aria-label="Quitar de la lista">Quitar</button>
    </li>`;
  }).join('');
  caja.innerHTML = `
    <div class="m-chips">${l.sucursales.map((s) => `<button class="m-chip-boton ${s.id === l.sucursal_id ? 'activo' : ''}" data-lista-sucursal="${s.id}">${escaparHtml(s.nombre)}</button>`).join('')}</div>
    <div class="m-explicacion">Cada semana la farmacia cuenta esta lista <b>una vez</b>, el día que pueda (de lunes a domingo), sin ver lo que dice el sistema.
      ${l.semana && l.semana.armado ? `El inventario de esta semana ya se armó con ${l.semana.productos} producto(s): lo que cambies aquí entra en el de la semana que viene.` : 'Lo que cambies aquí entra en el inventario de esta semana.'}</div>

    <div class="m-titulo-seccion">Agregar productos</div>
    <form id="lista-buscar-form" class="m-buscar">
      <input id="lista-buscar" type="search" placeholder="Nombre o código" autocomplete="off" aria-label="Buscar producto">
      <button aria-label="Buscar"><svg class="icono"><use href="#i-buscar"/></svg></button>
    </form>
    <ul id="lista-resultados" class="m-resultados"></ul>
    <div class="m-fila-accion"><select id="lista-depto" aria-label="Departamento"><option value="">Un departamento completo…</option>${opcionesDepto}</select>
      <button class="m-boton secundario" data-lista-accion="depto">Agregar</button></div>
    ${otras.length ? `<div class="m-fila-accion"><select id="lista-copiar" aria-label="Copiar la lista de otra farmacia">
      ${otras.map((s) => `<option value="${s.id}">La lista de ${escaparHtml(s.nombre)}</option>`).join('')}</select>
      <button class="m-boton secundario" data-lista-accion="copiar">Copiar</button></div>` : ''}

    <div class="m-titulo-seccion">En la lista (${l.total})</div>
    <ul class="m-lista">${productos || '<li class="m-vacio">Todavía no hay productos. Agrégalos arriba o desde <b>Consultar</b> al escanear un producto.</li>'}</ul>
    ${l.total ? '<button class="m-boton secundario" data-lista-accion="vaciar">Quitar todos</button>' : ''}`;
  $('lista-buscar-form').addEventListener('submit', (e) => {
    e.preventDefault();
    buscarParaLista($('lista-buscar').value.trim());
  });
}

async function buscarParaLista(texto) {
  const caja = $('lista-resultados');
  if (!texto) {
    caja.innerHTML = '';
    return;
  }
  caja.innerHTML = '<li class="m-cargando">Buscando…</li>';
  try {
    const enLista = new Set(M.jefe.lista.productos.map((p) => p.producto_id));
    const encontrados = (await api(`/api/productos/buscar?q=${encodeURIComponent(texto)}`)).filter((p) => p.usa_inventario !== false).slice(0, 20);
    caja.innerHTML = encontrados.map((p) => `<li><button ${enLista.has(p.id) ? 'disabled' : `data-lista-agregar="${p.id}"`}>
      <span>${escaparHtml(p.descripcion)}<small>${escaparHtml(p.codigo_barras || 'Sin código')}${p.departamento ? ` · ${escaparHtml(p.departamento)}` : ''}</small></span>
      <span><small>${enLista.has(p.id) ? 'Ya está' : 'Agregar'}</small></span></button></li>`).join('')
      || '<li class="m-vacio">No se encontró ningún producto que use inventario.</li>';
  } catch (error) {
    caja.innerHTML = `<li class="m-no-encontrados">${escaparHtml(error.message)}</li>`;
  }
}

async function accionLista(boton) {
  const l = M.jefe.lista;
  const sucursal = l.sucursal_id;
  const accion = boton.dataset.listaAccion;
  try {
    if (boton.dataset.listaSucursal) return pantallaListaInventario({ sucursalId: Number(boton.dataset.listaSucursal), recargar: true });
    if (boton.dataset.listaAgregar) {
      M.jefe.lista = await api('/api/conteos/lista', { method: 'POST', body: { sucursal_id: sucursal, producto_ids: [Number(boton.dataset.listaAgregar)] } });
      aviso('Agregado a la lista', 'exito');
      const buscado = $('lista-buscar')?.value || '';
      pintarListaInventario();
      $('lista-buscar').value = buscado;
      return buscarParaLista(buscado);
    }
    if (boton.dataset.listaQuitar) {
      M.jefe.lista = await api('/api/conteos/lista/quitar', { method: 'POST', body: { sucursal_id: sucursal, producto_ids: [Number(boton.dataset.listaQuitar)] } });
      aviso('Se quitó de la lista', 'exito');
      return pintarListaInventario();
    }
    if (accion === 'depto') {
      const depto = $('lista-depto').value;
      if (!depto) return aviso('Elige un departamento', 'error');
      const r = await api('/api/conteos/lista', { method: 'POST', body: { sucursal_id: sucursal, departamento: depto } });
      M.jefe.lista = r;
      aviso(`Se agregaron ${r.agregados} producto(s)${r.ya_estaban ? ` (${r.ya_estaban} ya estaban)` : ''}`, 'exito');
      return pintarListaInventario();
    }
    if (accion === 'copiar') {
      const r = await api('/api/conteos/lista', { method: 'POST', body: { sucursal_id: sucursal, copiar_de: Number($('lista-copiar').value) } });
      M.jefe.lista = r;
      aviso(`Se agregaron ${r.agregados} producto(s)${r.ya_estaban ? ` (${r.ya_estaban} ya estaban)` : ''}`, 'exito');
      return pintarListaInventario();
    }
    if (accion === 'vaciar') {
      const seguro = await confirmarHoja({ titulo: 'Quitar todos', mensaje: `Se queda vacía la lista de <b>${escaparHtml(l.sucursal)}</b>: ya no se contará nada hasta que agregues productos.`, boton: 'Quitar todos', peligro: true });
      if (!seguro) return null;
      M.jefe.lista = await api('/api/conteos/lista/quitar', { method: 'POST', body: { sucursal_id: sucursal, todo: true } });
      return pintarListaInventario();
    }
  } catch (error) {
    aviso(error.message, 'error');
  }
  return null;
}

// ---------- Ventas, cortes y créditos de todas las farmacias ----------
const NOMBRES_FORMA = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', credito: 'Crédito', dolar: 'Dólares', mixto: 'Mixto' };

function filtrosVentas(prefijo, { dias = [['1', 'Hoy'], ['ayer', 'Ayer'], ['7', 'Últimos 7 días'], ['30', 'Últimos 30 días']] } = {}) {
  return `<div class="m-filtros">
    <select id="${prefijo}-dias" aria-label="Días">${dias.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>
    <select id="${prefijo}-sucursal" aria-label="Sucursal"><option value="">Todas las sucursales</option>
      ${M.sucursales.map((s) => `<option value="${s.id}">${escaparHtml(s.nombre)}</option>`).join('')}</select>
  </div>`;
}

function parametrosVentas(prefijo) {
  const dias = $(`${prefijo}-dias`).value;
  const parametros = dias === 'ayer'
    ? new URLSearchParams({ desde: diaLocal(-1), hasta: diaLocal(-1) })
    : new URLSearchParams({ desde: diaLocal(1 - Number(dias || 1)), hasta: diaLocal(0) });
  if ($(`${prefijo}-sucursal`).value) parametros.set('sucursal_id', $(`${prefijo}-sucursal`).value);
  return parametros;
}

const listaHoja = (filas, vacio = 'Sin datos') => `<ul class="m-tabla-hoja">${filas.join('') || `<li><span>${vacio}</span></li>`}</ul>`;

async function pantallaVentas({ recargar = false } = {}) {
  const caja = recargar ? $('mas-contenido') : pantallaMas('Ventas y utilidad', 'De todas las farmacias', 'ventas');
  if (!recargar) {
    caja.innerHTML = `${filtrosVentas('ven')}<div id="ven-contenido" class="m-vista"><div class="m-cargando">Cargando…</div></div>`;
    for (const id of ['ven-dias', 'ven-sucursal']) $(id).addEventListener('change', () => pantallaVentas({ recargar: true }));
  }
  const contenido = $('ven-contenido');
  contenido.innerHTML = '<div class="m-cargando">Cargando…</div>';
  let r;
  try {
    r = await api(`/api/ventas-central/reporte?${parametrosVentas('ven')}`);
  } catch (error) {
    contenido.innerHTML = `<div class="m-no-encontrados">${escaparHtml(error.message)}</div>`;
    return;
  }
  const dato = (titulo, valor, clase = '') => `<div class="m-dato ${clase}"><small>${titulo}</small><b>${valor}</b></div>`;
  contenido.innerHTML = `
    <div class="m-datos">
      ${dato('Vendido', dinero(r.total_vendido), 'grande')}
      ${dato('Utilidad', dinero(r.ganancia), 'grande')}
      ${dato('Ventas', r.num_ventas)}
      ${dato('Ticket promedio', dinero(r.ticket_promedio))}
      ${dato('Efectivo', dinero(r.efectivo))}
      ${dato('Tarjeta', dinero(r.tarjeta))}
      ${dato('Crédito', dinero(r.credito))}
      ${dato('Dólares', dinero(r.dolares))}
      ${dato('Abonos cobrados', dinero(r.abonos.total))}
      ${dato('Canceladas', r.canceladas.num ? `${r.canceladas.num} · ${dinero(r.canceladas.total)}` : '0', r.canceladas.num ? 'alerta' : '')}
      ${r.devoluciones?.num ? dato('Devoluciones', `${r.devoluciones.num} · ${dinero(r.devoluciones.total)}`, 'alerta') : ''}
    </div>
    <div class="m-titulo-seccion">Por sucursal</div>
    ${listaHoja(r.por_sucursal.map((s) => `<li><span>${escaparHtml(s.sucursal)}</span><b>${dinero(s.total)}</b><small>${s.num_ventas} venta(s)</small></li>`), 'Sin ventas')}
    <div class="m-titulo-seccion">Por cajero</div>
    ${listaHoja(r.por_cajero.map((c) => `<li><span>${escaparHtml(c.cajero)}</span><b>${dinero(c.total)}</b><small>${c.num_ventas} venta(s)</small></li>`), 'Sin ventas')}
    <div class="m-titulo-seccion">Por forma de pago</div>
    ${listaHoja(r.por_forma_pago.map((f) => `<li><span>${escaparHtml(NOMBRES_FORMA[f.forma_pago] || f.forma_pago)}</span><b>${dinero(f.total)}</b><small>${f.num_ventas} venta(s)</small></li>`), 'Sin ventas')}
    <div class="m-titulo-seccion">Por departamento</div>
    ${listaHoja(r.por_departamento.map((d) => `<li><span>${escaparHtml(d.departamento)}</span><b>${dinero(d.importe)}</b><small>${piezas(d.cantidad)} · utilidad ${dinero(d.ganancia)}</small></li>`), 'Sin ventas')}
    <div class="m-titulo-seccion">Lo más vendido</div>
    ${listaHoja(r.mas_vendidos.slice(0, 10).map((p, i) => `<li><span>${i + 1}. ${escaparHtml(p.descripcion)}</span><b>${piezas(p.cantidad)}</b><small>${dinero(p.importe)} · utilidad ${dinero(p.ganancia)}</small></li>`), 'Sin ventas')}
    ${r.canceladas_detalle.length ? `<div class="m-titulo-seccion">Ventas canceladas</div>
      ${listaHoja(r.canceladas_detalle.map((v) => `<li><span>${escaparHtml(v.sucursal)} · ${v.caja ? `${escaparHtml(v.caja)} · ` : ''}folio ${v.folio}</span><b class="m-rojo">${dinero(v.total)}</b>
        <small>${escaparHtml(fechaCorta(v.cancelada_fecha || v.fecha))} · vendió ${escaparHtml(v.vendio)} · canceló ${escaparHtml(v.cancelo)}${v.motivo ? ` · ${escaparHtml(v.motivo)}` : ''}</small></li>`))}` : ''}`;
}

// Lo que faltó o sobró en un corte, en pesos y en dólares (vacío si todo cuadró)
function diferenciasDeCorte(pesos, usd) {
  return [[Number(pesos) || 0, dinero], [Number(usd) || 0, enDolares]]
    .filter(([n]) => Math.abs(n) >= 0.005)
    .map(([n, escribir]) => ({ falta: n < 0, cuanto: escribir(Math.abs(n)) }));
}

function textoDiferencia(pesos, usd = 0) {
  const partes = diferenciasDeCorte(pesos, usd);
  if (!partes.length) return ['Cuadró', 'vendida'];
  return [partes.map((p) => `${p.falta ? 'Faltaron' : 'Sobraron'} ${p.cuanto}`).join(' · '), partes.some((p) => p.falta) ? 'cancelada' : 'vencida'];
}

async function pantallaCortes({ recargar = false } = {}) {
  const caja = recargar ? $('mas-contenido') : pantallaMas('Cortes de caja', 'De todas las farmacias', 'cortes');
  if (!recargar) {
    caja.innerHTML = `${filtrosVentas('cor', { dias: [['7', 'Últimos 7 días'], ['1', 'Hoy'], ['ayer', 'Ayer'], ['30', 'Últimos 30 días']] })}
      <ul id="cor-lista" class="m-lista"><li class="m-cargando">Cargando…</li></ul>`;
    for (const id of ['cor-dias', 'cor-sucursal']) $(id).addEventListener('change', () => pantallaCortes({ recargar: true }));
  }
  try {
    const r = await api(`/api/ventas-central/cortes?${parametrosVentas('cor')}`);
    $('cor-lista').innerHTML = r.cortes.map((c) => {
      const [texto, clase] = textoDiferencia(c.diferencia, c.diferencia_usd);
      return `<li><button class="m-cotizacion" data-corte="${c.id}">
        <span class="m-cotizacion-fila"><b>${escaparHtml(c.sucursal)}${c.caja ? ` · ${escaparHtml(c.caja)}` : ''}</b><span class="m-chip ${clase}">${texto}</span></span>
        <small>${escaparHtml(fechaCorta(c.fecha))} · ${escaparHtml(c.usuario)} · ${c.num_ventas} venta(s) · vendido ${dinero(c.total_vendido)}${c.num_canceladas ? ` · ${c.num_canceladas} cancelada(s)` : ''}</small>
      </button></li>`;
    }).join('') || '<li class="m-vacio">No hay cortes en estos días.</li>';
  } catch (error) {
    $('cor-lista').innerHTML = `<li class="m-no-encontrados">${escaparHtml(error.message)}</li>`;
  }
}

async function verCorteJefe(id) {
  let c;
  try {
    c = await api(`/api/ventas-central/cortes/${id}`);
  } catch (error) {
    aviso(error.message, 'error');
    return;
  }
  const [texto] = textoDiferencia(c.diferencia);
  const [textoUsd] = textoDiferencia(0, (Number(c.usd_contado) || 0) - (Number(c.total_usd) || 0));
  const e = c.estadisticas || {};
  const hoja = abrirHoja(`
    <h3>Corte · ${escaparHtml(c.sucursal)}</h3>
    <p>${escaparHtml(fechaCorta(c.fecha))} · ${escaparHtml(c.usuario || '')}</p>
    <ul class="m-tabla-hoja">
      <li><span>Vendido</span><b>${dinero(e.vendido ?? 0)}</b><small>${c.num_ventas} venta(s)${e.utilidad_bruta != null ? ` · utilidad ${dinero(e.utilidad_bruta)}` : ''}</small></li>
      <li><span>Efectivo esperado</span><b>${dinero(c.efectivo_esperado)}</b></li>
      <li><span>Efectivo contado</span><b>${dinero(c.efectivo_contado)}</b></li>
      <li class="total"><span>${texto}</span><b>${dinero(c.diferencia)}</b></li>
      ${c.total_usd || c.usd_contado ? `<li><span>Dólares contados</span><b>${enDolares(c.usd_contado)}</b><small>se esperaban ${enDolares(c.total_usd)} · ${textoUsd}</small></li>` : ''}
      <li><span>Tarjeta</span><b>${dinero(c.total_tarjeta)}</b></li>
      <li><span>Crédito</span><b>${dinero(c.total_credito)}</b></li>
      ${c.num_canceladas ? `<li><span>Canceladas</span><b>${c.num_canceladas}</b><small>${dinero(c.total_canceladas)}</small></li>` : ''}
      ${c.num_devoluciones ? `<li><span>Devoluciones</span><b>${c.num_devoluciones}</b><small>${dinero(c.total_devoluciones)}</small></li>` : ''}
    </ul>
    ${(c.por_cajero || []).length ? `<div class="m-titulo-seccion">Por cajero</div>${listaHoja(c.por_cajero.map((x) => `<li><span>${escaparHtml(x.cajero)}</span><b>${dinero(x.total)}</b><small>${x.num_ventas} venta(s)</small></li>`))}` : ''}
    ${(c.movimientos_caja || []).length ? `<div class="m-titulo-seccion">Entradas y salidas de efectivo</div>${listaHoja(c.movimientos_caja.map((m) => `<li><span>${m.tipo === 'salida' ? 'Salida' : 'Entrada'}: ${escaparHtml(m.concepto)}</span><b>${dinero(m.monto)}</b><small>${escaparHtml(m.usuario || '')}</small></li>`))}` : ''}
    ${(c.departamentos || []).length ? `<div class="m-titulo-seccion">Por departamento</div>${listaHoja(c.departamentos.map((d) => `<li><span>${escaparHtml(d.departamento)}</span><b>${dinero(d.total)}</b></li>`))}` : ''}
    <button class="m-boton secundario" data-r="no">Cerrar</button>`);
  hoja.querySelector('[data-r="no"]').addEventListener('click', () => cerrarHoja());
}

async function pantallaCreditos({ recargar = false } = {}) {
  const caja = recargar ? $('mas-contenido') : pantallaMas('Créditos de clientes', 'Lo que deben los clientes en cada farmacia', 'creditos');
  if (!recargar) {
    caja.innerHTML = `<div class="m-filtros"><select id="cre-sucursal" aria-label="Sucursal"><option value="">Todas las sucursales</option>
        ${M.sucursales.map((s) => `<option value="${s.id}">${escaparHtml(s.nombre)}</option>`).join('')}</select></div>
      <div id="cre-contenido" class="m-vista"><div class="m-cargando">Cargando…</div></div>`;
    $('cre-sucursal').addEventListener('change', () => pantallaCreditos({ recargar: true }));
  }
  const contenido = $('cre-contenido');
  try {
    const sucursal = $('cre-sucursal').value;
    const r = await api(`/api/ventas-central/creditos${sucursal ? `?sucursal_id=${sucursal}` : ''}`);
    contenido.innerHTML = `
      <div class="m-datos"><div class="m-dato grande"><small>Por cobrar</small><b>${dinero(r.total)}</b></div>
        <div class="m-dato grande"><small>Clientes</small><b>${r.clientes.length}</b></div></div>
      ${r.por_sucursal.length > 1 ? listaHoja(r.por_sucursal.map((s) => `<li><span>${escaparHtml(s.sucursal)}</span><b>${dinero(s.saldo)}</b><small>${s.clientes} cliente(s)</small></li>`)) : ''}
      <div class="m-titulo-seccion">Clientes que deben</div>
      ${listaHoja(r.clientes.map((c) => `<li><span>${escaparHtml(c.nombre)}${c.excedido ? ' <b class="m-rojo">(pasó su límite)</b>' : ''}</span><b>${dinero(c.saldo)}</b>
        <small>${escaparHtml(c.sucursal)}${c.telefono ? ` · ${escaparHtml(c.telefono)}` : ''}${c.limite_credito ? ` · límite ${dinero(c.limite_credito)}` : ''}
          ${c.ultima_compra ? ` · compró ${escaparHtml(fechaDia(c.ultima_compra))}` : ''}${c.ultimo_abono ? ` · abonó ${escaparHtml(fechaDia(c.ultimo_abono))}` : ' · sin abonos'}</small></li>`), 'Nadie debe nada')}
      ${r.prestamos == null ? '' : `<div class="m-titulo-seccion">Préstamos a otras farmacias${r.prestamos.length ? ` · ${dinero(r.valor_prestado)} a costo` : ''}</div>
        ${listaHoja(r.prestamos.map((p) => `<li><span>${escaparHtml(p.farmacia)} · P-${p.folio}</span><b>${dinero(p.valor)}</b>
          <small>${escaparHtml(p.sucursal)} · desde ${escaparHtml(fechaDia(p.fecha))}: ${p.productos.map((x) => `${cantidadTexto(x.pendiente)} ${escaparHtml(x.descripcion)}`).join(', ')}</small></li>`), 'No hay nada prestado')}`}`;
  } catch (error) {
    contenido.innerHTML = `<div class="m-no-encontrados">${escaparHtml(error.message)}</div>`;
  }
}

// ---------- Recomendaciones: qué pedir y cómo se vende cada producto ----------
// Las cuentas las hace la central (supabase/functions/movil/recomendaciones.mjs); aquí se filtran y se muestran.
const REC_SECCIONES = [['pedir', 'Qué pedir'], ['vendidos', 'Lo más vendido'], ['tendencia', 'Sube y baja'], ['quieto', 'No se mueve'], ['temporada', 'Temporada']];
const REC_DIAS = [['3', '3 días'], ['7', '1 semana'], ['15', '15 días'], ['30', '1 mes']];
const REC_PERIODOS = [['1', 'La semana pasada'], ['4', 'Últimas 4 semanas'], ['13', 'Últimos 3 meses'], ['52', 'Último año']];
const REC_ETIQUETAS = {
  agotado: ['Agotado', 'cancelada'], se_acaba: ['Se acaba', 'cancelada'], sube: ['Va subiendo', 'vendida'], baja: ['Va bajando', 'vencida'],
  pico: ['Hubo un pico: no pedir de más', 'vencida'], temporada: ['Viene su temporada', 'enviada'], minimo: ['Por su mínimo', ''],
};
const REC_PAGINA = 40;

function estadoRec() {
  if (!M.jefe.rec) M.jefe.rec = { seccion: 'pedir', sucursal: '', dias: '7', periodo: '4', q: '', depto: '', mostrar: REC_PAGINA, datos: null };
  return M.jefe.rec;
}
const parametrosRec = (r, extra = {}) => new URLSearchParams({ sucursal_id: r.sucursal || 'todas', dias: r.dias, periodo: r.periodo, ...extra });
const textoDiasRec = (dias) => (REC_DIAS.find(([v]) => v === String(dias)) || [null, `${dias} días`])[1];
const etiquetaRec = (e) => {
  const [texto, clase] = REC_ETIQUETAS[e] || [e, ''];
  return `<span class="m-chip ${clase}">${texto}</span>`;
};
const sinAcentosRec = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function alcanzaTexto(p) {
  if (!(p.hay > 0)) return 'no hay';
  if (p.alcanza == null) return 'alcanza';
  if (p.alcanza < 1) return 'alcanza para menos de un día';
  if (p.alcanza > 90) return 'alcanza para más de 3 meses';
  return `alcanza para ${p.alcanza} día${p.alcanza === 1 ? '' : 's'}`;
}

function filtrarRec(lista) {
  const r = M.jefe.rec;
  const palabras = sinAcentosRec(r.q).split(/\s+/).filter(Boolean);
  return lista.filter((p) => (!r.depto || p.departamento === r.depto) && palabras.every((w) => sinAcentosRec(p.descripcion).includes(w)));
}

function listaRec(filas, vacio) {
  const visibles = filas.slice(0, M.jefe.rec.mostrar);
  return `<ul class="m-lista">${visibles.join('') || `<li class="m-vacio">${vacio}</li>`}</ul>
    ${filas.length > visibles.length ? `<button class="m-boton secundario" data-rec-mas>Ver más (${filas.length - visibles.length})</button>` : ''}`;
}

async function pantallaRecomendaciones({ recargar = false, fresco = false } = {}) {
  const r = estadoRec();
  const caja = recargar ? $('mas-contenido') : pantallaMas('Recomendaciones', 'Qué pedir y cómo se vende cada producto', 'recomendaciones');
  if (!recargar) {
    caja.innerHTML = `
      <div class="m-filtros m-rec-filtros">
        <select id="rec-sucursal" aria-label="Farmacia"><option value="">Todas las farmacias</option>
          ${M.sucursales.map((s) => `<option value="${s.id}">${escaparHtml(s.nombre)}</option>`).join('')}</select>
        <select id="rec-dias" aria-label="Pedir para">${REC_DIAS.map(([v, t]) => `<option value="${v}">Pedir para ${t}</option>`).join('')}</select>
      </div>
      <div class="m-chips m-rec-secciones" role="tablist" aria-label="Qué ver">
        ${REC_SECCIONES.map(([v, t]) => `<button class="m-chip-boton" role="tab" data-rec-seccion="${v}">${t}</button>`).join('')}
      </div>
      <div class="m-fila-accion m-rec-buscar">
        <input type="search" id="rec-buscar" placeholder="Buscar producto" maxlength="60" aria-label="Buscar producto" autocomplete="off">
        <select id="rec-depto" aria-label="Departamento"><option value="">Todos los departamentos</option></select>
      </div>
      <div id="rec-contenido" class="m-vista"><div class="m-cargando">Cargando…</div></div>`;
    $('rec-sucursal').value = r.sucursal;
    $('rec-dias').value = r.dias;
    $('rec-buscar').value = r.q;
    $('rec-sucursal').addEventListener('change', () => {
      r.sucursal = $('rec-sucursal').value;
      pantallaRecomendaciones({ recargar: true });
    });
    $('rec-dias').addEventListener('change', () => {
      r.dias = $('rec-dias').value;
      pantallaRecomendaciones({ recargar: true });
    });
    let espera = null;
    $('rec-buscar').addEventListener('input', () => {
      clearTimeout(espera);
      espera = setTimeout(() => {
        r.q = $('rec-buscar').value;
        r.mostrar = REC_PAGINA;
        pintarRecomendaciones();
      }, 200);
    });
    $('rec-depto').addEventListener('change', () => {
      r.depto = $('rec-depto').value;
      r.mostrar = REC_PAGINA;
      pintarRecomendaciones();
    });
    pintarSeccionesRec();
  }
  const contenido = $('rec-contenido');
  // Al cambiar un filtro se queda lo de antes (más tenue) mientras llega lo nuevo
  if (recargar && r.datos) contenido.classList.add('m-recargando');
  try {
    r.datos = await api(`/api/recomendaciones?${parametrosRec(r, fresco ? { fresco: '1' } : {})}`);
    r.mostrar = REC_PAGINA;
  } catch (error) {
    if (M.jefe.pantalla !== 'recomendaciones' || !$('rec-contenido')) return;
    contenido.classList.remove('m-recargando');
    contenido.innerHTML = `<div class="m-no-encontrados">${escaparHtml(error.message)}</div>`;
    return;
  }
  if (M.jefe.pantalla !== 'recomendaciones' || !$('rec-contenido')) return;
  contenido.classList.remove('m-recargando');
  pintarRecomendaciones();
}

function pintarSeccionesRec() {
  const r = M.jefe.rec;
  document.querySelectorAll('[data-rec-seccion]').forEach((b) => {
    const activa = b.dataset.recSeccion === r.seccion;
    b.classList.toggle('activo', activa);
    b.setAttribute('aria-selected', activa ? 'true' : 'false');
  });
}

function pintarRecomendaciones() {
  const r = M.jefe.rec;
  const d = r.datos;
  const contenido = $('rec-contenido');
  if (!d || !contenido) return;
  pintarSeccionesRec();
  const depto = $('rec-depto');
  if (depto) {
    depto.innerHTML = `<option value="">Todos los departamentos</option>${d.departamentos.map((x) => `<option value="${escaparHtml(x)}">${escaparHtml(x)}</option>`).join('')}`;
    depto.value = d.departamentos.includes(r.depto) ? r.depto : '';
    r.depto = depto.value;
  }
  const secciones = { pedir: seccionPedirRec, vendidos: seccionVendidosRec, tendencia: seccionTendenciaRec, quieto: seccionQuietoRec, temporada: seccionTemporadaRec };
  contenido.innerHTML = (secciones[r.seccion] || seccionPedirRec)(d);
}

// Los que se piden solo para completar su mínimo (para verlos aparte)
function porMinimoRec(lista) {
  const deMinimo = lista.filter((p) => p.etiquetas.includes('minimo'));
  if (!deMinimo.length) return '';
  return ` De esos, <b>${deMinimo.length}</b> son solo para completar su mínimo (${dinero(deMinimo.reduce((t, p) => t + p.importe, 0))}).`;
}

function seccionPedirRec(d) {
  const lista = filtrarRec(d.pedir.productos);
  const costo = lista.reduce((t, p) => t + p.importe, 0);
  const filas = lista.map((p) => `<li><button class="m-cotizacion m-rec-fila" data-rec-producto="${p.id}">
      <span class="m-cotizacion-fila"><b>${escaparHtml(p.descripcion)}</b><span class="m-rec-numero">Pedir <b>${cantidadTexto(p.pedir)}</b></span></span>
      <small>Hay ${cantidadTexto(p.hay)} · se venden ${cantidadTexto(p.por_semana)} por semana · ${alcanzaTexto(p)}${p.importe ? ` · ${dinero(p.importe)}` : ''}</small>
      ${p.etiquetas.length ? `<span class="m-chips">${p.etiquetas.map(etiquetaRec).join('')}</span>` : ''}
      ${p.otra ? `<small class="m-rec-otra">${escaparHtml(p.otra.sucursal)} tiene ${cantidadTexto(p.otra.sobra)} de sobra: mejor pídele un apoyo</small>` : ''}
    </button></li>`);
  return `
    <div class="m-datos">
      <div class="m-dato grande"><small>Productos por pedir</small><b>${lista.length}</b></div>
      <div class="m-dato grande"><small>Costo aproximado</small><b>${dinero(costo)}</b></div>
    </div>
    <div class="m-explicacion">Lo que se espera vender en <b>${textoDiasRec(d.dias)}</b> en ${escaparHtml(d.sucursal)}, con un poco de colchón, menos lo que ya hay. Una semana rara no cuenta.${porMinimoRec(lista)} Toca un producto para ver por qué.</div>
    ${listaRec(filas, 'Nada que pedir: con lo que hay alcanza.')}
    ${lista.length ? '<button class="m-boton secundario" data-rec-excel>Descargar para Excel</button>' : ''}`;
}

function seccionVendidosRec(d) {
  const lista = filtrarRec(d.mas_vendidos);
  const cambio = (p) => {
    if (p.antes === 0) return 'Antes no se vendía';
    if (p.cambio == null) return '';
    return `${p.cambio >= 0 ? '+' : '−'}${Math.abs(p.cambio)}% contra el periodo anterior (${cantidadTexto(p.antes)})`;
  };
  const filas = lista.map((p, i) => `<li><button class="m-cotizacion m-rec-fila" data-rec-producto="${p.id}">
      <span class="m-cotizacion-fila"><b>${i + 1}. ${escaparHtml(p.descripcion)}</b><span class="m-rec-numero"><b>${cantidadTexto(p.piezas)}</b> pzas</span></span>
      <small>${[cambio(p), p.venta_aprox ? `venta aprox. ${dinero(p.venta_aprox)}` : ''].filter(Boolean).join(' · ')}</small>
    </button></li>`);
  return `<div class="m-filtros"><select id="rec-periodo" aria-label="Periodo">${REC_PERIODOS.map(([v, t]) => `<option value="${v}" ${v === String(d.periodo) ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
    <div class="m-explicacion">Por piezas vendidas en ${escaparHtml(d.sucursal)}${d.periodo < 52 ? ', y cuánto cambió contra el periodo anterior del mismo largo' : ''}. La venta es aproximada, con el precio de hoy.</div>
    ${listaRec(filas, 'No hubo ventas en ese periodo.')}`;
}

function seccionTendenciaRec(d) {
  const fila = (p) => `<li><button class="m-cotizacion m-rec-fila" data-rec-producto="${p.id}">
      <span class="m-cotizacion-fila"><b>${escaparHtml(p.descripcion)}</b><span class="m-rec-numero ${p.reciente >= p.previo ? 'm-verde' : 'm-rojo'}">${p.cambio == null ? '' : `${p.cambio >= 0 ? '+' : '−'}${Math.abs(p.cambio)}%`}</span></span>
      <small>Últimas 4 semanas: ${cantidadTexto(p.reciente)} por semana · antes: ${cantidadTexto(p.previo)} · hay ${cantidadTexto(p.hay)}</small>
    </button></li>`;
  const sube = filtrarRec(d.sube);
  const baja = filtrarRec(d.baja);
  return `<div class="m-explicacion">Lo que se vendió las últimas 4 semanas contra las 8 de antes, en ${escaparHtml(d.sucursal)}. Solo lo que cambió de verdad, no una semana suelta.</div>
    <div class="m-titulo-seccion">Va subiendo (${sube.length})</div>
    <ul class="m-lista">${sube.slice(0, 60).map(fila).join('') || '<li class="m-vacio">Nada va subiendo.</li>'}</ul>
    <div class="m-titulo-seccion">Va bajando (${baja.length})</div>
    <ul class="m-lista">${baja.slice(0, 60).map(fila).join('') || '<li class="m-vacio">Nada va bajando.</li>'}</ul>`;
}

function seccionQuietoRec(d) {
  const r = M.jefe.rec;
  const lista = filtrarRec(d.sin_movimiento.productos);
  const sinFiltro = !r.q && !r.depto;
  const total = sinFiltro ? d.sin_movimiento.total : lista.length;
  const valor = sinFiltro ? d.sin_movimiento.valor : lista.reduce((t, p) => t + p.valor, 0);
  const filas = lista.map((p) => `<li><button class="m-cotizacion m-rec-fila" data-rec-producto="${p.id}">
      <span class="m-cotizacion-fila"><b>${escaparHtml(p.descripcion)}</b><span class="m-rec-numero">${dinero(p.valor)}</span></span>
      <small>Hay ${cantidadTexto(p.hay)}${d.sucursal_id ? '' : ` en ${escaparHtml(p.sucursal)}`} · ${p.ultima_venta == null ? 'sin ventas en más de un año' : `última venta hace ${p.ultima_venta} semanas`}</small>
      ${p.se_vende_en.length ? `<small class="m-rec-otra">En ${p.se_vende_en.map((o) => `${escaparHtml(o.sucursal)} se venden ${cantidadTexto(o.por_semana)} por semana`).join('; en ')}: mejor mándalo de apoyo</small>` : ''}
    </button></li>`);
  return `<div class="m-datos">
      <div class="m-dato grande"><small>Productos parados</small><b>${total}</b></div>
      <div class="m-dato grande"><small>Dinero parado (a costo)</small><b>${dinero(valor)}</b></div>
    </div>
    <div class="m-explicacion">Tienen piezas pero no se han vendido en más de 2 meses. No conviene pedirlos; si en otra farmacia sí se venden, mejor mándaselos.</div>
    ${listaRec(filas, 'Todo lo que hay se ha vendido en los últimos 2 meses.')}`;
}

function seccionTemporadaRec(d) {
  const filas = filtrarRec(d.temporada).map((p) => `<li><button class="m-cotizacion m-rec-fila" data-rec-producto="${p.id}">
      <span class="m-cotizacion-fila"><b>${escaparHtml(p.descripcion)}</b><span class="m-rec-numero">${p.pedir ? `Pedir <b>${cantidadTexto(p.pedir)}</b>` : 'Alcanza'}</span></span>
      <small>El año pasado en estas fechas: ${cantidadTexto(p.anio_pasado)} por semana (antes ${cantidadTexto(p.antes)}) · ahora ${cantidadTexto(p.normal)} · hay ${cantidadTexto(p.hay)}</small>
    </button></li>`);
  return `<div class="m-explicacion">Lo que el año pasado se vendió bastante más en esta semana y las 3 que siguen. Para pedirlo antes de que se acabe.</div>
    ${listaRec(filas, 'Nada de temporada en estas semanas.')}`;
}

async function verRecomendacion(id) {
  let d;
  try {
    d = await api(`/api/recomendaciones/producto/${id}?${parametrosRec(M.jefe.rec)}`);
  } catch (error) {
    aviso(error.message, 'error');
    return;
  }
  const m = d.metricas;
  const hoja = abrirHoja(`
    <h3>${escaparHtml(d.producto.descripcion)}</h3>
    <p>${escaparHtml(d.sucursal)}${d.producto.departamento ? ` · ${escaparHtml(d.producto.departamento)}` : ''} · para ${textoDiasRec(d.dias)}</p>
    <div class="m-rec-resumen">
      <div class="m-dato"><small>Pedir</small><b>${m.pedir ? cantidadTexto(m.pedir) : 'Nada'}</b></div>
      <div class="m-dato"><small>Hay</small><b>${cantidadTexto(m.hay)}</b></div>
      <div class="m-dato"><small>Por semana</small><b>${cantidadTexto(m.por_semana)}</b></div>
    </div>
    ${m.etiquetas.length ? `<div class="m-chips">${m.etiquetas.map(etiquetaRec).join('')}</div>` : ''}
    <div class="m-explicacion">${escaparHtml(d.explicacion)}</div>
    ${GraficaSemanas.html(d.semanas)}
    <div class="m-titulo-seccion">En cada farmacia</div>
    ${listaHoja(d.farmacias.map((f) => `<li><span>${escaparHtml(f.sucursal)}</span><b>${f.pedir ? `Pedir ${cantidadTexto(f.pedir)}` : 'Alcanza'}</b>
      <small>Hay ${cantidadTexto(f.hay)} · se venden ${cantidadTexto(f.por_semana)} por semana${f.hay > 0 && f.alcanza != null ? ` · ${alcanzaTexto(f)}` : ''}${f.por_minimo ? ` · su mínimo es ${cantidadTexto(f.minimo)}` : ''}</small></li>`))}
    <button class="m-boton secundario" data-r="no">Cerrar</button>`);
  GraficaSemanas.activar(hoja);
  hoja.querySelector('[data-r="no"]').addEventListener('click', () => cerrarHoja());
}

// La lista de qué pedir, para abrirla en Excel y pasársela al proveedor
function descargarPedidoRec() {
  const d = M.jefe.rec.datos;
  const lista = filtrarRec(d.pedir.productos);
  const celda = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lineas = [
    [`Qué pedir · ${d.sucursal}`, `para ${textoDiasRec(d.dias)}`, `al ${d.hoy}`],
    [],
    ['Producto', 'Departamento', 'Hay', 'Se vende por semana', 'Alcanza (días)', 'Pedir', 'Costo', 'Importe', 'Notas'],
    ...lista.map((p) => [p.descripcion, p.departamento, p.hay, p.por_semana, p.alcanza ?? '', p.pedir, p.costo, p.importe,
      [...p.etiquetas.map((e) => (REC_ETIQUETAS[e] || [e])[0]), p.otra ? `${p.otra.sucursal} tiene ${p.otra.sobra} de sobra` : ''].filter(Boolean).join('; ')]),
  ];
  const texto = `\ufeff${lineas.map((l) => l.map(celda).join(',')).join('\r\n')}`;
  const enlace = document.createElement('a');
  enlace.href = URL.createObjectURL(new Blob([texto], { type: 'text/csv;charset=utf-8' }));
  enlace.download = `que-pedir-${d.hoy}.csv`;
  document.body.append(enlace);
  enlace.click();
  enlace.remove();
  setTimeout(() => URL.revokeObjectURL(enlace.href), 4000);
}

$('mas-contenido').addEventListener('change', (e) => {
  if (e.target.id !== 'rec-periodo') return;
  estadoRec().periodo = e.target.value;
  pantallaRecomendaciones({ recargar: true });
});

// ---------- Gastos de todas las farmacias: la estadística y lo que queda de cada mes ----------
// Las cuentas las hace la central (supabase/functions/movil/gastos.mjs); aquí se muestran.
const GAS_PERIODOS = [['semana', 'Últimos 7 días'], ['mes', 'Este mes'], ['mes_pasado', 'El mes pasado'], ['anio', 'Este año']];
const gasMes = (mes) => {
  const texto = new Date(`${mes.slice(0, 7)}-15T12:00:00`).toLocaleDateString('es-MX', { month: 'long', year: 'numeric' });
  return texto.charAt(0).toUpperCase() + texto.slice(1);
};
const gasFecha = (texto) => {
  const fecha = new Date(texto);
  return Number.isNaN(fecha.getTime()) ? String(texto || '') : fecha.toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'short' });
};

async function pantallaGastos({ recargar = false } = {}) {
  const estado = M.jefe.gas || (M.jefe.gas = { sucursal: '', periodo: 'mes', datos: null });
  const caja = recargar ? $('mas-contenido') : pantallaMas('Gastos', 'Lo que gasta cada farmacia y lo que queda', 'gastos');
  if (!recargar) {
    caja.innerHTML = `
      <div class="m-filtros m-rec-filtros">
        <select id="gas-sucursal" aria-label="Farmacia"><option value="">Todas las farmacias</option>
          ${M.sucursales.map((s) => `<option value="${s.id}">${escaparHtml(s.nombre)}</option>`).join('')}</select>
        <select id="gas-periodo" aria-label="Periodo">${GAS_PERIODOS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>
      </div>
      <button class="m-boton principal con-icono" id="gas-agregar"><svg class="icono"><use href="#i-mas"/></svg>Agregar gasto</button>
      <div id="gas-contenido" class="m-vista"><div class="m-cargando">Cargando…</div></div>`;
    $('gas-sucursal').value = estado.sucursal;
    $('gas-periodo').value = estado.periodo;
    $('gas-sucursal').addEventListener('change', () => {
      estado.sucursal = $('gas-sucursal').value;
      pantallaGastos({ recargar: true });
    });
    $('gas-periodo').addEventListener('change', () => {
      estado.periodo = $('gas-periodo').value;
      pantallaGastos({ recargar: true });
    });
    $('gas-agregar').addEventListener('click', agregarGastoJefe);
  }
  const contenido = $('gas-contenido');
  if (recargar && estado.datos) contenido.classList.add('m-recargando');
  try {
    estado.datos = await api(`/api/gastos-central/resumen?${new URLSearchParams({ sucursal_id: estado.sucursal || 'todas', periodo: estado.periodo })}`);
  } catch (error) {
    if (M.jefe.pantalla !== 'gastos' || !$('gas-contenido')) return;
    contenido.classList.remove('m-recargando');
    contenido.innerHTML = `<div class="m-no-encontrados">${escaparHtml(error.message)}</div>`;
    return;
  }
  if (M.jefe.pantalla !== 'gastos' || !$('gas-contenido')) return;
  contenido.classList.remove('m-recargando');
  pintarGastosJefe();
}

function pintarGastosJefe() {
  const d = M.jefe.gas.datos;
  const contenido = $('gas-contenido');
  const dato = (titulo, valor, clase = '') => `<div class="m-dato ${clase}"><small>${titulo}</small><b>${valor}</b></div>`;
  const cambio = d.cambio == null ? '—' : `${d.cambio > 0 ? '+' : d.cambio < 0 ? '−' : ''}${Math.abs(d.cambio)}%`;
  const ultimos = [...d.resultado].reverse().slice(0, 6);
  contenido.innerHTML = `
    <div class="m-datos">
      ${dato(`Gastos · ${escaparHtml(d.periodo.texto.toLowerCase())}`, dinero(d.total), 'grande')}
      ${dato('Contra el periodo anterior', cambio, d.cambio > 0 ? 'alerta' : '')}
      ${dato('Por día', dinero(d.por_dia))}
      ${dato('Gastos anotados', d.num)}
    </div>
    <div class="m-titulo-seccion">Lo que queda cada mes</div>
    ${GraficaSemanas.htmlMeses(d.resultado)}
    ${listaHoja(ultimos.map((m) => `<li><span>${escaparHtml(gasMes(m.mes))}</span><b class="${m.queda < 0 ? 'm-rojo' : ''}">${dinero(m.queda)}</b>
      <small>Vendido ${dinero(m.ventas)} · utilidad ${dinero(m.utilidad)} · gastos ${dinero(m.gastos)}</small></li>`))}
    <div class="m-explicacion">Utilidad = lo vendido menos lo que costó. Queda = la utilidad menos los gastos. Las ventas cuentan desde que se usa el sistema.</div>
    <div class="m-titulo-seccion">En qué se gasta más</div>
    ${listaHoja(d.lo_mas.map((x) => `<li><span>${escaparHtml(x.descripcion)}</span><b>${dinero(x.total)}</b>
      <small>${x.veces} ${x.veces === 1 ? 'vez' : 'veces'} · ${d.total ? Math.round((x.total / d.total) * 100) : 0}% del total</small></li>`), 'Sin gastos en estos días')}
    ${d.sucursal_id ? '' : `<div class="m-titulo-seccion">Por farmacia</div>
      ${listaHoja(d.por_sucursal.map((s) => `<li><span>${escaparHtml(s.sucursal)}</span><b>${dinero(s.total)}</b><small>${s.num} gasto(s)</small></li>`), 'Sin gastos en estos días')}`}
    <div class="m-titulo-seccion">Los gastos (${d.gastos.length})</div>
    <ul class="m-lista">${d.gastos.map((g) => `<li><div class="m-cotizacion m-gasto ${g.cancelado ? 'cancelado' : ''}">
        <span class="m-cotizacion-fila"><b>${escaparHtml(g.descripcion)}</b><span class="m-rec-numero"><b>${dinero(g.monto)}</b></span></span>
        <small>${escaparHtml(gasFecha(g.fecha))} · ${escaparHtml(g.sucursal)} · ${g.forma_pago === 'caja' ? 'de la caja' : 'aparte'} · ${escaparHtml(g.usuario)}${g.lo_agrego_el_jefe ? ' (jefe)' : ''}${g.cancelado ? ` · <b class="m-rojo">cancelado</b>${g.motivo_cancelacion ? `: ${escaparHtml(g.motivo_cancelacion)}` : ''}` : ''}</small>
        ${g.se_puede_cancelar ? `<button class="m-chip-boton peligro" data-gas-cancelar="${g.id}">Cancelar</button>` : ''}
      </div></li>`).join('') || '<li class="m-vacio">No hay gastos en estos días.</li>'}</ul>`;
  GraficaSemanas.activar(contenido);
}

function agregarGastoJefe() {
  const d = M.jefe.gas && M.jefe.gas.datos;
  const hoy = (d && d.hoy) || diaLocal(0);
  const elegida = M.jefe.gas ? M.jefe.gas.sucursal : '';
  const hoja = abrirHoja(`
    <h3>Agregar un gasto</h3>
    <label>Farmacia
      <select id="gas-nueva-sucursal">${M.sucursales.map((s) => `<option value="${s.id}" ${String(s.id) === elegida ? 'selected' : ''}>${escaparHtml(s.nombre)}</option>`).join('')}</select>
    </label>
    <label>¿En qué se gastó? <input type="text" id="gas-nueva-descripcion" list="gas-nueva-sugerencias" maxlength="150" placeholder="Por ejemplo: Renta, Luz, Contador…"></label>
    <datalist id="gas-nueva-sugerencias">${((d && d.descripciones) || []).map((x) => `<option value="${escaparHtml(x)}"></option>`).join('')}</datalist>
    <label>Monto <input type="number" id="gas-nueva-monto" min="0.01" step="0.01" inputmode="decimal" placeholder="0.00"></label>
    <label>Fecha <input type="date" id="gas-nueva-fecha" value="${hoy}" max="${hoy}"></label>
    <p>No sale de ninguna caja. Queda como gasto de esa farmacia.</p>
    <div class="m-botones-fila">
      <button class="m-boton secundario" data-r="no">Cancelar</button>
      <button class="m-boton principal" data-r="si">Guardar gasto</button>
    </div>`);
  hoja.querySelector('[data-r="no"]').addEventListener('click', () => cerrarHoja());
  hoja.querySelector('[data-r="si"]').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      await api('/api/gastos-central', {
        method: 'POST',
        body: {
          sucursal_id: Number(hoja.querySelector('#gas-nueva-sucursal').value), descripcion: hoja.querySelector('#gas-nueva-descripcion').value,
          monto: hoja.querySelector('#gas-nueva-monto').value, fecha: hoja.querySelector('#gas-nueva-fecha').value,
        },
      });
      cerrarHoja();
      aviso('Gasto guardado', 'exito');
      pantallaGastos({ recargar: true });
    } catch (error) {
      e.target.disabled = false;
      aviso(error.message, 'error');
    }
  });
}

async function cancelarGastoJefe(id) {
  const g = M.jefe.gas.datos.gastos.find((x) => x.id === id);
  if (!g) return;
  const confirmado = await confirmarHoja({
    titulo: 'Cancelar gasto', mensaje: `<b>${dinero(g.monto)}</b> · ${escaparHtml(g.descripcion)} (${escaparHtml(g.sucursal)})`, boton: 'Cancelar el gasto', peligro: true,
  });
  if (!confirmado) return;
  try {
    await api(`/api/gastos-central/${id}/cancelar`, { method: 'POST', body: {} });
    aviso('Gasto cancelado', 'exito');
    pantallaGastos({ recargar: true });
  } catch (error) {
    aviso(error.message, 'error');
  }
}

$('mas-menu').addEventListener('click', (e) => {
  const opcion = e.target.closest('[data-mas]')?.dataset.mas;
  if (opcion === 'ventas') pantallaVentas();
  if (opcion === 'recomendaciones') pantallaRecomendaciones();
  if (opcion === 'gastos') pantallaGastos();
  if (opcion === 'cortes') pantallaCortes();
  if (opcion === 'creditos') pantallaCreditos();
  if (opcion === 'inventario') pantallaInventario();
  if (opcion === 'semana') pantallaSemana();
  if (opcion === 'cambios') pantallaCambios();
  if (opcion === 'lista') pantallaListaInventario();
  if (opcion === 'recibir' || opcion === 'contar') mostrarVista(opcion);
});
$('mas-volver').addEventListener('click', () => {
  // Del detalle de un conteo se regresa a la revisión semanal de esa farmacia; de lo demás, al menú
  if (M.jefe.pantalla === 'conteo') {
    const c = M.jefe.conteo;
    M.jefe.conteo = null;
    // Se regresa a la semana que se estaba revisando (o a la del inventario, si se abrió desde otro lado)
    const misma = c && M.jefe.semana && M.jefe.semana.sucursal_id === Number(c.sucursal_id);
    pantallaSemana(c ? { sucursalId: c.sucursal_id, desde: misma ? M.jefe.semana.desde : c.fecha } : {});
    return;
  }
  mostrarMenuMas();
});
$('mas-contenido').addEventListener('click', (e) => {
  const corte = e.target.closest('[data-corte]');
  if (corte) return verCorteJefe(Number(corte.dataset.corte));
  const recSeccion = e.target.closest('[data-rec-seccion]');
  if (recSeccion) {
    estadoRec().seccion = recSeccion.dataset.recSeccion;
    M.jefe.rec.mostrar = REC_PAGINA;
    return pintarRecomendaciones();
  }
  const recProducto = e.target.closest('[data-rec-producto]');
  if (recProducto) return verRecomendacion(Number(recProducto.dataset.recProducto));
  if (e.target.closest('[data-rec-mas]')) {
    M.jefe.rec.mostrar += REC_PAGINA;
    return pintarRecomendaciones();
  }
  if (e.target.closest('[data-rec-excel]')) return descargarPedidoRec();
  const gasCancelar = e.target.closest('[data-gas-cancelar]');
  if (gasCancelar) return cancelarGastoJefe(Number(gasCancelar.dataset.gasCancelar));
  const conteo = e.target.closest('[data-conteo]');
  if (conteo) return abrirConteoJefe(Number(conteo.dataset.conteo));
  const lista = e.target.closest('[data-lista]');
  if (lista) return verListaInventario(Number(lista.dataset.sucursal), lista.dataset.lista);
  const autorizar = e.target.closest('[data-autorizar]');
  if (autorizar) return autorizarConteo(autorizar.dataset.autorizar);
  const semanaSucursal = e.target.closest('[data-sem-sucursal]');
  if (semanaSucursal) return pantallaSemana({ sucursalId: Number(semanaSucursal.dataset.semSucursal), desde: M.jefe.semana?.desde, recargar: true });
  const semanaIr = e.target.closest('[data-sem-ir]');
  if (semanaIr && !semanaIr.disabled && M.jefe.semana) {
    return pantallaSemana({ desde: sumarDiasTexto(M.jefe.semana.desde, Number(semanaIr.dataset.semIr)), recargar: true });
  }
  const semanaRevisar = e.target.closest('[data-sem-revisar]');
  if (semanaRevisar && !semanaRevisar.disabled) return revisarSemana(semanaRevisar);
  const deLista = e.target.closest('[data-lista-accion], [data-lista-sucursal], [data-lista-agregar], [data-lista-quitar]');
  if (deLista && !deLista.disabled) return accionLista(deLista);
  return null;
});

// ---------- En qué listas del inventario está el producto que se consulta ----------
async function pintarListasProducto(p) {
  const caja = $('consulta-listas');
  if (!caja) return;
  try {
    const r = await api(`/api/conteos/lista/producto/${p.id}`);
    if (!M.producto || M.producto.id !== p.id) return;
    caja.innerHTML = `<small>Se cuenta en el inventario de:</small>
      ${r.sucursales.map((s) => `<button class="m-chip-boton ${s.en_lista ? 'activo' : ''}" data-lista-producto="${s.sucursal_id}" data-en-lista="${s.en_lista ? '1' : ''}">
        ${s.en_lista ? '✓ ' : '+ '}${escaparHtml(s.sucursal)}</button>`).join('')}`;
  } catch {
    caja.remove();
  }
}

async function cambiarListaDeProducto(boton) {
  const agregar = !boton.dataset.enLista;
  boton.disabled = true;
  try {
    await api('/api/conteos/lista/producto', {
      method: 'POST', body: { producto_id: M.producto.id, sucursal_id: Number(boton.dataset.listaProducto), en_lista: agregar },
    });
    aviso(agregar ? 'Agregado a la lista del inventario' : 'Se quitó de la lista del inventario', 'exito');
  } catch (error) {
    aviso(error.message, 'error');
  }
  pintarListasProducto(M.producto);
}
