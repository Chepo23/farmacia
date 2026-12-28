// Recomendaciones para el jefe: qué pedir, lo más vendido, lo que sube y lo que baja, lo que no se
// mueve y lo de temporada. Sale de lo que vendió cada farmacia cada semana (el historial de su
// Eleventa, demanda_historica, más lo que se vende en el sistema, venta_detalle) y de su existencia.
// La central lo junta en una sola consulta (función recomendaciones_datos de supabase/schema.sql).
// Lo usan la función del celular y el servidor de cada computadora (src/recomendaciones.js).
// No depende de Deno ni de Node.

const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const DIA_MS = 86400000;

export const SEMANAS = 61; // esta semana y las 60 de antes: el último año y unas más para ver el año pasado
const SEMANAS_DETALLE = 78; // en un producto: medio año en la gráfica, con el año pasado al lado
export const DIAS_PEDIDO = [3, 7, 15, 30];
export const PERIODOS = [1, 4, 13, 52];
const SEMANAS_SIN_MOVIMIENTO = 8; // sin ventas en esta semana ni en las 8 de antes
const SEMANAS_DE_SOBRA = 6; // lo que pasa de 6 semanas de su propia venta, esa farmacia lo tiene de sobra
const CACHE_MS = 3 * 60000;

export const esJefeRecomendaciones = (u) => Boolean(u) && (u.jefe === true || Number(u.jefe) === 1) && u.rol === 'admin' && Number(u.es_central) === 1;

// ---------- Fechas ('AAAA-MM-DD') ----------
export function sumarDias(dia, n) {
  const [a, m, d] = dia.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
}

// La semana va de lunes a domingo
export function lunesDe(dia) {
  const [a, m, d] = dia.split('-').map(Number);
  const deLaSemana = (new Date(Date.UTC(a, m - 1, d)).getUTCDay() + 6) % 7;
  return sumarDias(dia, -deLaSemana);
}

const semanasEntre = (desde, hasta) => Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / (7 * DIA_MS));

// ---------- Lo de un producto (en una farmacia o en todas juntas) ----------
// v: piezas vendidas por semana; v[0] es esta semana (que va empezando), v[1] la pasada, v[52] la misma del
// año pasado. Devuelve lo que normalmente se vende, si va subiendo o bajando, si hubo un pico, si viene su
// temporada y cuánto pedir para `dias` días.
export function analizarSerie(v, { existencia = 0, minimo = 0, dias = 7 } = {}) {
  const s = (k) => Number(v[k]) || 0;
  const suma = (a, b) => {
    let t = 0;
    for (let k = a; k <= b; k += 1) t += s(k);
    return t;
  };
  const cuantas = (a, b, fn) => {
    let n = 0;
    for (let k = a; k <= b; k += 1) if (fn(s(k))) n += 1;
    return n;
  };
  // Lo normal: las últimas 8 semanas sin la más alta (una semana rara no cuenta)
  let mayor = 0;
  for (let k = 1; k <= 8; k += 1) mayor = Math.max(mayor, s(k));
  const normal = (suma(1, 8) - mayor) / 7;
  const reciente = suma(1, 4) / 4;
  const previo = suma(5, 12) / 8;
  let tendencia = 'estable';
  if (reciente >= previo * 1.3 && reciente - previo >= 1 && cuantas(1, 4, (x) => x > previo) >= 3) tendencia = 'sube';
  else if (reciente <= previo * 0.7 && previo - reciente >= 1 && cuantas(1, 4, (x) => x < previo) >= 3) tendencia = 'baja';
  // Pico: en las últimas dos semanas se vendió de golpe mucho más de lo normal y no es que venga subiendo
  const ultima = Math.max(s(1), s(2));
  const pico = tendencia !== 'sube' && ultima >= 4 && ultima >= Math.max(3 * normal, normal + 4);
  // El año pasado en estas fechas: esta semana y las 3 que siguen (hace 52 a 49) contra las 8 de antes
  const venidero = suma(49, 52) / 4;
  const antes = suma(53, 60) / 8;
  // Que de verdad se note: al menos 2 por semana el año pasado y 50% más que antes
  const temporada = venidero >= 2 && venidero - antes >= 1 && venidero >= antes * 1.5;

  // Lo que se espera vender por semana: lo normal y lo reciente (si hubo pico, solo lo normal)
  let porSemana = pico ? normal : (normal + reciente) / 2;
  if (temporada) {
    // Al menos como el año pasado en estas fechas, sin contar dos veces la temporada si ya empezó
    porSemana = antes < 0.5 ? Math.max(porSemana, venidero * 0.5) : Math.max(porSemana, Math.min(venidero, porSemana * (venidero / antes)));
  }
  const demanda = (porSemana * dias) / 7;
  let objetivo = 0;
  if (demanda >= 0.5) objetivo = Math.max(1, Math.round(demanda * 1.2)); // con un poco de colchón
  else if (porSemana >= 0.1) objetivo = 1; // se vende poco, pero que no falte una
  // El mínimo cuenta si se vendió en los últimos 3 meses (muchos de Eleventa son de productos que ya casi no salen)
  const porMinimo = suma(0, 12) > 0 ? Math.ceil((Number(minimo) || 0) - 1e-9) : 0;
  const conMinimo = porMinimo > objetivo;
  if (conMinimo) objetivo = porMinimo;
  const hay = Math.max(0, Number(existencia) || 0);
  const pedir = Math.max(0, Math.ceil(objetivo - hay - 1e-9));
  const alcanza = porSemana > 0 ? (hay * 7) / porSemana : null; // días
  let ultimaVenta = null; // hace cuántas semanas fue la última venta
  for (let k = 0; k < v.length; k += 1) {
    if (s(k) > 0) {
      ultimaVenta = k;
      break;
    }
  }
  return {
    normal, reciente, previo, tendencia, pico, ultima, temporada, venidero, antes,
    porSemana, demanda, objetivo, conMinimo, minimo: porMinimo, hay, pedir, alcanza, ultimaVenta,
    estaSemana: s(0), semanaPasada: s(1),
  };
}

const numero = (n) => {
  const x = r1(n);
  return Number.isInteger(x) ? String(x) : x.toFixed(1);
};
const piezasTexto = (n) => `${numero(n)} pieza${r1(n) === 1 ? '' : 's'}`;
export const textoDias = (dias) => ({ 3: '3 días', 7: '1 semana', 15: '15 días', 30: '1 mes' }[dias] || `${dias} días`);

// En palabras, para que el jefe vea de dónde sale lo que se recomienda
export function explicar(m, { dias = 7 } = {}) {
  const partes = [];
  if (m.normal < 0.05 && m.reciente < 0.05) {
    partes.push(m.ultimaVenta == null ? 'No se ha vendido en más de un año.' : `No se ha vendido en las últimas ${m.ultimaVenta} semanas.`);
  } else {
    partes.push(`Normalmente se venden ${piezasTexto(m.normal)} por semana.`);
    if (m.pico) partes.push(`Hace poco hubo una semana rara de ${piezasTexto(m.ultima)}: no se toma en cuenta para no pedir de más.`);
    if (m.tendencia === 'sube') partes.push(`Va subiendo: las últimas 4 semanas, ${numero(m.reciente)} por semana (antes ${numero(m.previo)}).`);
    if (m.tendencia === 'baja') partes.push(`Va bajando: las últimas 4 semanas, ${numero(m.reciente)} por semana (antes ${numero(m.previo)}).`);
  }
  if (m.temporada) partes.push(`El año pasado en estas fechas se vendieron ${numero(m.venidero)} por semana (las semanas de antes, ${numero(m.antes)}).`);
  if (m.objetivo > 0) {
    partes.push(m.conMinimo
      ? `Su mínimo es ${piezasTexto(m.minimo)}.`
      : `Para ${textoDias(dias)} se esperan unas ${piezasTexto(m.demanda)}; con un poco de colchón, ${piezasTexto(m.objetivo)}.`);
  }
  partes.push(m.pedir > 0 ? `Hay ${piezasTexto(m.hay)}: conviene pedir ${piezasTexto(m.pedir)}.` : `Hay ${piezasTexto(m.hay)}: alcanza.`);
  return partes.join(' ');
}

// ---------- Para el celular y las computadoras ----------
export function crearRecomendaciones({ sb, consultar, ErrorApp, fechas, zona = 'America/Hermosillo' }) {
  let guardado = null; // { clave, hasta, datos }: lo de todos los productos por unos minutos

  function soloJefe(usuario) {
    if (!esJefeRecomendaciones(usuario)) throw new ErrorApp('Las recomendaciones solo las ve el jefe', { status: 403, codigo: 'SOLO_JEFE' });
  }

  // Sin la función nueva en la central se avisa claro
  async function leerCentral(semanaActual, { producto = null } = {}) {
    const semanas = producto ? SEMANAS_DETALLE : SEMANAS;
    try {
      const { data } = await consultar(sb().rpc('recomendaciones_datos', {
        p_desde: sumarDias(semanaActual, -7 * (semanas - 1)), p_zona: zona, p_producto: producto,
      }));
      return data || {};
    } catch (error) {
      const texto = `${error?.codigo || ''} ${error?.code || ''} ${error?.message || ''}`;
      if (/PGRST202|42883|Could not find the function|recomendaciones_datos|demanda_historica/i.test(texto)) {
        throw new ErrorApp('Falta actualizar la base central para ver las recomendaciones. Avisa a quien instaló el sistema.', { status: 503, codigo: 'FALTA_ACTUALIZAR_CENTRAL' });
      }
      throw error;
    }
  }

  // Lo vendido por semana de cada producto en cada farmacia, su existencia y los productos
  // La central lo manda en columnas (una lista por dato); "semana" cuenta desde crudo.desde (un lunes)
  function armar(crudo, semanaActual, largo) {
    const columnas = (bloque, nombres) => {
      const listas = nombres.map((n) => (bloque && bloque[n]) || []);
      return Array.from({ length: listas[0].length }, (_, i) => listas.map((l) => l[i]));
    };
    const productos = new Map();
    for (const [id, descripcion, departamento, costo, venta] of columnas(crudo.productos, ['id', 'descripcion', 'departamento', 'costo', 'venta'])) {
      productos.set(Number(id), { id: Number(id), descripcion, departamento: departamento || '', costo: Number(costo) || 0, venta: Number(venta) || 0 });
    }
    const corrimiento = semanasEntre(String(crudo.desde || semanaActual).slice(0, 10), semanaActual);
    const series = new Map();
    for (const [p, s, semana, piezas] of columnas(crudo.semanas, ['producto', 'sucursal', 'semana', 'piezas'])) {
      const k = corrimiento - Number(semana);
      if (k < 0 || k >= largo) continue;
      let porSucursal = series.get(Number(p));
      if (!porSucursal) series.set(Number(p), (porSucursal = new Map()));
      let v = porSucursal.get(Number(s));
      if (!v) porSucursal.set(Number(s), (v = new Array(largo).fill(0)));
      v[k] += Number(piezas) || 0;
    }
    const existencias = new Map();
    for (const [p, s, existencia, minimo] of columnas(crudo.existencias, ['producto', 'sucursal', 'existencia', 'minimo'])) {
      let porSucursal = existencias.get(Number(p));
      if (!porSucursal) existencias.set(Number(p), (porSucursal = new Map()));
      porSucursal.set(Number(s), { existencia: Number(existencia) || 0, minimo: Number(minimo) || 0 });
    }
    return { productos, series, existencias };
  }

  async function cargar({ fresco = false, producto = null } = {}) {
    const hoy = fechas.diaDe();
    const semanaActual = lunesDe(hoy);
    if (producto) return { hoy, semanaActual, datos: armar(await leerCentral(semanaActual, { producto }), semanaActual, SEMANAS_DETALLE) };
    const clave = `${semanaActual}|${zona}`;
    if (!fresco && guardado && guardado.clave === clave && guardado.hasta > Date.now()) return { hoy, semanaActual, datos: guardado.datos };
    const datos = armar(await leerCentral(semanaActual), semanaActual, SEMANAS);
    guardado = { clave, hasta: Date.now() + CACHE_MS, datos };
    return { hoy, semanaActual, datos };
  }

  async function sucursalesActivas() {
    const { data } = await consultar(sb().from('sucursales').select('id,nombre,es_central').eq('activa', true).order('id'));
    return (data || []).map((s) => ({ id: Number(s.id), nombre: s.nombre, es_central: Boolean(s.es_central) }));
  }

  function opciones(filtros, sucursales) {
    const dias = DIAS_PEDIDO.includes(Number(filtros.dias)) ? Number(filtros.dias) : 7;
    const periodo = PERIODOS.includes(Number(filtros.periodo)) ? Number(filtros.periodo) : 4;
    const pedida = filtros.sucursal_id && filtros.sucursal_id !== 'todas' ? Number(filtros.sucursal_id) : null;
    if (pedida && !sucursales.some((s) => s.id === pedida)) throw new ErrorApp('Esa farmacia no existe o está dada de baja', { status: 404 });
    return { dias, periodo, pedida };
  }

  // Lo de una farmacia, o la suma de todas
  function deAlcance(datos, productoId, sucursales, pedida, largo) {
    const porSucursal = datos.series.get(productoId);
    const exist = datos.existencias.get(productoId);
    const de = (s) => (exist && exist.get(s)) || { existencia: 0, minimo: 0 };
    if (pedida) {
      const e = de(pedida);
      return { v: (porSucursal && porSucursal.get(pedida)) || new Array(largo).fill(0), existencia: e.existencia, minimo: e.minimo };
    }
    const v = new Array(largo).fill(0);
    let existencia = 0;
    let minimo = 0;
    for (const s of sucursales) {
      const serie = porSucursal && porSucursal.get(s.id);
      if (serie) for (let k = 0; k < largo; k += 1) v[k] += serie[k];
      const e = de(s.id);
      existencia += Math.max(0, e.existencia);
      minimo += e.minimo;
    }
    return { v, existencia, minimo };
  }

  function etiquetas(m, dias) {
    const lista = [];
    if (m.hay <= 0 && m.porSemana > 0) lista.push('agotado');
    else if (m.alcanza != null && m.alcanza <= Math.min(2, dias)) lista.push('se_acaba');
    if (m.tendencia === 'sube') lista.push('sube');
    if (m.tendencia === 'baja') lista.push('baja');
    if (m.pico) lista.push('pico');
    if (m.temporada) lista.push('temporada');
    if (m.conMinimo) lista.push('minimo');
    return lista;
  }

  // La farmacia que tiene de sobra (más de 6 semanas de lo que ella misma vende), para mandar un apoyo
  function quienTieneDeSobra(datos, productoId, sucursales, pedida) {
    let mejor = null;
    for (const s of sucursales) {
      if (s.id === pedida) continue;
      const { v, existencia, minimo } = deAlcance(datos, productoId, sucursales, s.id, SEMANAS);
      if (existencia < 1) continue;
      const m = analizarSerie(v, { existencia, minimo, dias: 7 });
      const sobra = Math.floor(m.hay - Math.max(m.porSemana * SEMANAS_DE_SOBRA, m.minimo) + 1e-9);
      if (sobra >= 1 && (!mejor || sobra > mejor.sobra)) mejor = { sucursal_id: s.id, sucursal: s.nombre, sobra };
    }
    return mejor;
  }

  async function calcular(usuario, filtros = {}) {
    soloJefe(usuario);
    const sucursales = await sucursalesActivas();
    const { dias, periodo, pedida } = opciones(filtros, sucursales);
    const { hoy, semanaActual, datos } = await cargar({ fresco: filtros.fresco != null && filtros.fresco !== '0' });
    const nombre = new Map(sucursales.map((s) => [s.id, s.nombre]));

    const pedir = [];
    const masVendidos = [];
    const sube = [];
    const baja = [];
    const temporada = [];
    const sinMovimiento = [];
    const departamentos = new Set();
    for (const p of datos.productos.values()) {
      const { v, existencia, minimo } = deAlcance(datos, p.id, sucursales, pedida, SEMANAS);
      const m = analizarSerie(v, { existencia, minimo, dias });
      const base = { id: p.id, descripcion: p.descripcion, departamento: p.departamento };
      let usado = false;
      if (m.pedir > 0) {
        pedir.push({
          ...base, hay: r2(m.hay), por_semana: r1(m.porSemana), alcanza: m.alcanza == null ? null : Math.floor(m.alcanza),
          pedir: m.pedir, costo: r2(p.costo), importe: r2(m.pedir * p.costo), etiquetas: etiquetas(m, dias),
          otra: pedida ? quienTieneDeSobra(datos, p.id, sucursales, pedida) : null,
        });
        usado = true;
      }
      // Lo más vendido en el periodo (semanas completas) contra el periodo anterior del mismo largo
      let vendidas = 0;
      for (let k = 1; k <= periodo; k += 1) vendidas += v[k];
      if (vendidas > 0) {
        let anteriores = null;
        if (periodo * 2 < SEMANAS) {
          anteriores = 0;
          for (let k = periodo + 1; k <= periodo * 2; k += 1) anteriores += v[k];
        }
        masVendidos.push({
          ...base, piezas: r2(vendidas), antes: anteriores == null ? null : r2(anteriores),
          cambio: anteriores ? Math.round(((vendidas - anteriores) / anteriores) * 100) : null, venta_aprox: r2(vendidas * p.venta),
        });
        usado = true;
      }
      if (m.tendencia !== 'estable') {
        const fila = { ...base, reciente: r1(m.reciente), previo: r1(m.previo), cambio: m.previo ? Math.round(((m.reciente - m.previo) / m.previo) * 100) : null, hay: r2(m.hay) };
        (m.tendencia === 'sube' ? sube : baja).push(fila);
        usado = true;
      }
      if (m.temporada) {
        temporada.push({ ...base, anio_pasado: r1(m.venidero), antes: r1(m.antes), normal: r1(m.normal), hay: r2(m.hay), pedir: m.pedir });
        usado = true;
      }
      // Lo que no se mueve: en cada farmacia (aunque se pidan todas), para saber dónde está parado
      for (const s of pedida ? [pedida] : sucursales.map((x) => x.id)) {
        const propio = pedida ? { v, existencia } : deAlcance(datos, p.id, sucursales, s, SEMANAS);
        if (!(propio.existencia > 0)) continue;
        const ms = pedida ? m : analizarSerie(propio.v, { existencia: propio.existencia, dias });
        if (ms.ultimaVenta != null && ms.ultimaVenta <= SEMANAS_SIN_MOVIMIENTO) continue;
        const otras = [];
        for (const o of sucursales) {
          if (o.id === s) continue;
          const serie = datos.series.get(p.id)?.get(o.id);
          if (!serie) continue;
          const mo = analizarSerie(serie, { dias: 7 });
          if (mo.porSemana >= 0.5) otras.push({ sucursal: o.nombre, por_semana: r1(mo.porSemana) });
        }
        sinMovimiento.push({
          ...base, sucursal_id: s, sucursal: nombre.get(s) || '', hay: r2(propio.existencia), valor: r2(propio.existencia * p.costo),
          ultima_venta: ms.ultimaVenta, se_vende_en: otras,
        });
        usado = true;
      }
      if (usado && p.departamento) departamentos.add(p.departamento);
    }

    // Primero lo que se acaba antes; luego lo que más se vende
    pedir.sort((a, b) => (a.alcanza ?? 1e9) - (b.alcanza ?? 1e9) || b.por_semana - a.por_semana || a.descripcion.localeCompare(b.descripcion, 'es'));
    masVendidos.sort((a, b) => b.piezas - a.piezas || b.venta_aprox - a.venta_aprox);
    sube.sort((a, b) => (b.reciente - b.previo) - (a.reciente - a.previo));
    baja.sort((a, b) => (a.reciente - a.previo) - (b.reciente - b.previo));
    temporada.sort((a, b) => (b.anio_pasado - b.antes) - (a.anio_pasado - a.antes));
    sinMovimiento.sort((a, b) => b.valor - a.valor || b.hay - a.hay);
    const suma = (lista, campo) => r2(lista.reduce((t, x) => t + (Number(x[campo]) || 0), 0));
    return {
      hoy,
      semana_actual: semanaActual,
      dias,
      periodo,
      sucursal_id: pedida,
      sucursal: pedida ? nombre.get(pedida) : 'Todas las farmacias',
      sucursales: sucursales.map((s) => ({ id: s.id, nombre: s.nombre })),
      departamentos: [...departamentos].sort((a, b) => a.localeCompare(b, 'es')),
      pedir: { productos: pedir, piezas: suma(pedir, 'pedir'), costo: suma(pedir, 'importe') },
      // Cuántos de esos son solo para completar su mínimo
      por_minimo: { productos: pedir.filter((p) => p.etiquetas.includes('minimo')).length, costo: suma(pedir.filter((p) => p.etiquetas.includes('minimo')), 'importe') },
      mas_vendidos: masVendidos.slice(0, 200),
      sube: sube.slice(0, 100),
      baja: baja.slice(0, 100),
      temporada: temporada.slice(0, 150),
      sin_movimiento: { productos: sinMovimiento.slice(0, 500), total: sinMovimiento.length, valor: suma(sinMovimiento, 'valor') },
    };
  }

  // Un producto a detalle: lo de cada farmacia, sus semanas (con el año pasado) y la explicación
  async function producto(usuario, id, filtros = {}) {
    soloJefe(usuario);
    const productoId = Number(id);
    if (!Number.isInteger(productoId) || productoId <= 0) throw new ErrorApp('Producto no válido', { status: 400 });
    const sucursales = await sucursalesActivas();
    const { dias, pedida } = opciones(filtros, sucursales);
    const { semanaActual, datos } = await cargar({ producto: productoId });
    const p = datos.productos.get(productoId);
    if (!p) throw new ErrorApp('Ese producto no está en el catálogo o no lleva inventario', { status: 404 });
    const porFarmacia = sucursales.map((s) => {
      const { v, existencia, minimo } = deAlcance(datos, productoId, sucursales, s.id, SEMANAS_DETALLE);
      const m = analizarSerie(v, { existencia, minimo, dias });
      return {
        sucursal_id: s.id, sucursal: s.nombre, hay: r2(existencia), minimo: r2(minimo), por_semana: r1(m.porSemana),
        alcanza: m.alcanza == null ? null : Math.floor(m.alcanza), pedir: m.pedir, semana_pasada: r2(m.semanaPasada),
        esta_semana: r2(m.estaSemana), tendencia: m.tendencia, ultima_venta: m.ultimaVenta, por_minimo: m.conMinimo && m.pedir > 0,
      };
    });
    const { v, existencia, minimo } = deAlcance(datos, productoId, sucursales, pedida, SEMANAS_DETALLE);
    const m = analizarSerie(v, { existencia, minimo, dias });
    const semanas = [];
    for (let k = 25; k >= 0; k -= 1) {
      semanas.push({ semana: sumarDias(semanaActual, -7 * k), piezas: r2(v[k]), anio_pasado: k + 52 < SEMANAS_DETALLE ? r2(v[k + 52]) : null });
    }
    return {
      producto: { id: p.id, descripcion: p.descripcion, departamento: p.departamento, precio_venta: p.venta, precio_costo: p.costo },
      dias,
      sucursal_id: pedida,
      sucursal: pedida ? (sucursales.find((s) => s.id === pedida) || {}).nombre : 'Todas las farmacias',
      farmacias: porFarmacia,
      semanas,
      metricas: {
        normal: r1(m.normal), reciente: r1(m.reciente), previo: r1(m.previo), tendencia: m.tendencia, pico: m.pico, temporada: m.temporada,
        anio_pasado: r1(m.venidero), por_semana: r1(m.porSemana), objetivo: m.objetivo, hay: r2(m.hay), pedir: m.pedir,
        alcanza: m.alcanza == null ? null : Math.floor(m.alcanza), etiquetas: etiquetas(m, dias),
      },
      explicacion: explicar(m, { dias }),
    };
  }

  return { calcular, producto, olvidar: () => { guardado = null; } };
}
