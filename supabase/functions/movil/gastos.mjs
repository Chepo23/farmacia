// Gastos de todas las farmacias para el jefe: lo que anotan los cajeros en la computadora de su farmacia (se
// sube solo, src/subir-ventas.js) y lo que agrega él. La estadística: el total del periodo contra el anterior,
// por farmacia, en qué se gasta más (por la descripción que escriben) y el resultado de cada farmacia mes por
// mes (lo vendido, su costo y los gastos; función resultado_por_mes de la central). Lo usan la función del
// celular y el servidor de cada computadora (src/gastos-central.js). No depende de Deno ni de Node.

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const DIA_MS = 86400000;
const DIAS_ATRAS = 31;
const MESES_RESULTADO = 12;
export const PERIODOS_GASTOS = { semana: 'Últimos 7 días', mes: 'Este mes', mes_pasado: 'El mes pasado', anio: 'Este año' };

export const esJefeGastos = (u) => Boolean(u) && (u.jefe === true || Number(u.jefe) === 1) && u.rol === 'admin' && Number(u.es_central) === 1;

// ---------- Fechas ('AAAA-MM-DD') ----------
function sumarDias(dia, n) {
  const [a, m, d] = dia.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
}
function sumarMeses(dia, n) {
  const [a, m] = dia.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1 + n, 1)).toISOString().slice(0, 10);
}
const diasEntre = (desde, hasta) => Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / DIA_MS) + 1;

// El periodo pedido y el anterior del mismo largo (para comparar)
export function periodoGastos(nombre, hoy) {
  const primero = `${hoy.slice(0, 8)}01`;
  if (nombre === 'semana') {
    const desde = sumarDias(hoy, -6);
    return { nombre, desde, hasta: hoy, antesDesde: sumarDias(desde, -7), antesHasta: sumarDias(desde, -1) };
  }
  if (nombre === 'mes_pasado') {
    const desde = sumarMeses(primero, -1);
    return { nombre, desde, hasta: sumarDias(primero, -1), antesDesde: sumarMeses(primero, -2), antesHasta: sumarDias(desde, -1) };
  }
  if (nombre === 'anio') {
    const desde = `${hoy.slice(0, 4)}-01-01`;
    const antesDesde = `${Number(hoy.slice(0, 4)) - 1}-01-01`;
    return { nombre, desde, hasta: hoy, antesDesde, antesHasta: `${Number(hoy.slice(0, 4)) - 1}${hoy.slice(4)}` };
  }
  // Este mes, contra los mismos días del mes pasado
  const antesDesde = sumarMeses(primero, -1);
  const finAntes = sumarDias(primero, -1);
  const mismoDia = sumarDias(antesDesde, Number(hoy.slice(8)) - 1);
  return { nombre: 'mes', desde: primero, hasta: hoy, antesDesde, antesHasta: mismoDia < finAntes ? mismoDia : finAntes };
}

// "Luz ", "LUZ" y "luz." son el mismo gasto
export const claveGasto = (texto) => String(texto || '').normalize('NFD').replace(/\p{M}/gu, '').replace(/[^A-Za-z0-9 ]/g, ' ')
  .toLowerCase().replace(/\s+/g, ' ').trim();

// Lo que más se gasta: junta las descripciones que se escribieron igual (sin importar mayúsculas ni acentos)
export function agruparPorDescripcion(gastos) {
  const grupos = new Map();
  for (const g of gastos) {
    const clave = claveGasto(g.descripcion) || '(sin descripción)';
    const x = grupos.get(clave) || { total: 0, veces: 0, escrituras: new Map() };
    x.total += Number(g.monto) || 0;
    x.veces += 1;
    x.escrituras.set(g.descripcion, (x.escrituras.get(g.descripcion) || 0) + 1);
    grupos.set(clave, x);
  }
  return [...grupos.values()].map((x) => ({
    descripcion: [...x.escrituras].sort((a, b) => b[1] - a[1])[0][0],
    total: r2(x.total),
    veces: x.veces,
  })).sort((a, b) => b.total - a.total);
}

export function crearGastosCentral({ sb, consultar, ErrorApp, fechas, zona = 'America/Hermosillo' }) {
  function soloJefe(usuario) {
    if (!esJefeGastos(usuario)) throw new ErrorApp('Los gastos de todas las farmacias solo los ve el jefe', { status: 403, codigo: 'SOLO_JEFE' });
  }

  // Sin la tabla nueva en la central se avisa claro
  const protegido = (fn) => async (...args) => {
    try {
      return await fn(...args);
    } catch (error) {
      const texto = `${error?.codigo || ''} ${error?.code || ''} ${error?.message || ''}`;
      if (/PGRST20[25]|42P01|42883|Could not find the (table|function)|does not exist/i.test(texto) && /gastos|resultado_por_mes/i.test(texto)) {
        throw new ErrorApp('Falta actualizar la base central para ver los gastos. Avisa a quien instaló el sistema.', { status: 503, codigo: 'FALTA_ACTUALIZAR_CENTRAL' });
      }
      throw error;
    }
  };

  async function todas(construir) {
    const filas = [];
    for (let desde = 0; desde < 50000; desde += 1000) {
      const { data } = await consultar(construir().range(desde, desde + 999));
      filas.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    return filas;
  }

  async function sucursalesActivas() {
    const { data } = await consultar(sb().from('sucursales').select('id,nombre').eq('activa', true).order('id'));
    return (data || []).map((s) => ({ id: Number(s.id), nombre: s.nombre }));
  }

  async function nombresDeUsuarios(ids) {
    const unicos = [...new Set(ids.map(Number).filter((id) => id > 0))];
    const nombres = new Map();
    for (let i = 0; i < unicos.length; i += 150) {
      const { data } = await consultar(sb().from('usuarios_central').select('id,nombre').in('id', unicos.slice(i, i + 150)));
      for (const u of data || []) nombres.set(Number(u.id), u.nombre);
    }
    return nombres;
  }

  const inicio = (dia) => fechas.inicioDelDia(dia);
  const sumaMontos = (lista) => r2(lista.reduce((t, g) => t + (Number(g.monto) || 0), 0));
  const esDelJefe = (g) => String(g.clave || '').startsWith('jefe:');

  // El resultado de cada farmacia mes por mes (los últimos 12, con el actual)
  async function resultadoPorMes(hoy, pedida) {
    const primero = `${hoy.slice(0, 8)}01`;
    const desde = sumarMeses(primero, -(MESES_RESULTADO - 1));
    const { data } = await consultar(sb().rpc('resultado_por_mes', { p_desde: desde, p_zona: zona }));
    const meses = new Map();
    for (let i = 0; i < MESES_RESULTADO; i += 1) {
      const mes = sumarMeses(desde, i);
      meses.set(mes, { mes, ventas: 0, costo: 0, gastos: 0, num_ventas: 0, num_gastos: 0 });
    }
    for (const fila of data || []) {
      if (pedida && Number(fila.sucursal_id) !== pedida) continue;
      const m = meses.get(String(fila.mes).slice(0, 10));
      if (!m) continue;
      m.ventas += Number(fila.ventas) || 0;
      m.costo += Number(fila.costo) || 0;
      m.gastos += Number(fila.gastos) || 0;
      m.num_ventas += Number(fila.num_ventas) || 0;
      m.num_gastos += Number(fila.num_gastos) || 0;
    }
    return [...meses.values()].map((m) => {
      const utilidad = m.ventas - m.costo;
      return {
        mes: m.mes, ventas: r2(m.ventas), costo: r2(m.costo), utilidad: r2(utilidad), gastos: r2(m.gastos), queda: r2(utilidad - m.gastos),
        num_ventas: m.num_ventas, num_gastos: m.num_gastos,
      };
    });
  }

  async function resumen(usuario, filtros = {}) {
    soloJefe(usuario);
    const sucursales = await sucursalesActivas();
    const nombre = new Map(sucursales.map((s) => [s.id, s.nombre]));
    const pedida = filtros.sucursal_id && filtros.sucursal_id !== 'todas' ? Number(filtros.sucursal_id) : null;
    if (pedida && !nombre.has(pedida)) throw new ErrorApp('Esa farmacia no existe o está dada de baja', { status: 404 });
    const hoy = fechas.diaDe();
    const p = periodoGastos(PERIODOS_GASTOS[filtros.periodo] ? filtros.periodo : 'mes', hoy);
    const filtrar = (consulta, desde, hasta) => {
      const c = consulta.gte('fecha', inicio(desde)).lt('fecha', inicio(sumarDias(hasta, 1)));
      return pedida ? c.eq('sucursal_id', pedida) : c;
    };
    const [gastos, anteriores, resultado] = await Promise.all([
      todas(() => filtrar(sb().from('gastos').select('id,clave,sucursal_id,usuario_id,fecha,descripcion,monto,forma_pago,origen,cancelado,motivo_cancelacion'), p.desde, p.hasta)
        .order('fecha', { ascending: false }).order('id', { ascending: false })),
      todas(() => filtrar(sb().from('gastos').select('monto').eq('cancelado', false), p.antesDesde, p.antesHasta).order('id')),
      resultadoPorMes(hoy, pedida),
    ]);
    const vigentes = gastos.filter((g) => !g.cancelado);
    const total = sumaMontos(vigentes);
    const totalAntes = sumaMontos(anteriores);
    const porSucursal = new Map();
    for (const g of vigentes) {
      const s = porSucursal.get(Number(g.sucursal_id)) || { sucursal_id: Number(g.sucursal_id), sucursal: nombre.get(Number(g.sucursal_id)) || `Sucursal ${g.sucursal_id}`, total: 0, num: 0 };
      s.total = r2(s.total + Number(g.monto));
      s.num += 1;
      porSucursal.set(s.sucursal_id, s);
    }
    const usuarios = await nombresDeUsuarios(gastos.map((g) => g.usuario_id));
    // Para escribir igual lo que ya se ha anotado (en el último año)
    const recientes = await todas(() => {
      const c = sb().from('gastos').select('descripcion').eq('cancelado', false).gte('fecha', inicio(sumarMeses(`${hoy.slice(0, 8)}01`, -12)));
      return (pedida ? c.eq('sucursal_id', pedida) : c).order('id');
    });
    return {
      hoy,
      periodo: { nombre: p.nombre, texto: PERIODOS_GASTOS[p.nombre], desde: p.desde, hasta: p.hasta, antes_desde: p.antesDesde, antes_hasta: p.antesHasta },
      sucursal_id: pedida,
      sucursal: pedida ? nombre.get(pedida) : 'Todas las farmacias',
      sucursales,
      total,
      num: vigentes.length,
      total_anterior: totalAntes,
      cambio: totalAntes > 0 ? Math.round(((total - totalAntes) / totalAntes) * 100) : null,
      por_dia: r2(total / diasEntre(p.desde, p.hasta)),
      por_sucursal: [...porSucursal.values()].sort((a, b) => b.total - a.total),
      lo_mas: agruparPorDescripcion(vigentes).slice(0, 15),
      resultado,
      gastos: gastos.slice(0, 300).map((g) => ({
        id: Number(g.id), fecha: g.fecha, sucursal_id: Number(g.sucursal_id), sucursal: nombre.get(Number(g.sucursal_id)) || '',
        descripcion: g.descripcion, monto: r2(g.monto), forma_pago: g.forma_pago, usuario: usuarios.get(Number(g.usuario_id)) || '',
        lo_agrego_el_jefe: esDelJefe(g), cancelado: Boolean(g.cancelado), motivo_cancelacion: g.motivo_cancelacion || '',
        se_puede_cancelar: esDelJefe(g) && !g.cancelado,
      })),
      hay_mas: gastos.length > 300,
      descripciones: agruparPorDescripcion(recientes.map((g) => ({ descripcion: g.descripcion, monto: 0 })))
        .sort((a, b) => b.veces - a.veces).slice(0, 40).map((d) => d.descripcion),
    };
  }

  async function registrarEnBitacora(usuario, fila) {
    await consultar(sb().from('bitacora').insert({
      clave: globalThis.crypto.randomUUID(), sucursal_id: fila.sucursal_id, usuario_id: Number(usuario.id) || null,
      tipo: fila.tipo, descripcion: fila.descripcion, detalle: fila.detalle, alerta: false, origen: fila.origen,
    })).catch(() => {});
  }

  // El jefe agrega un gasto a una farmacia (no sale de ninguna caja)
  async function agregar(usuario, datos = {}, { origen = 'celular' } = {}) {
    soloJefe(usuario);
    const sucursales = await sucursalesActivas();
    const sucursal = sucursales.find((s) => s.id === Number(datos.sucursal_id));
    if (!sucursal) throw new ErrorApp('Elige la farmacia del gasto', { status: 400 });
    const descripcion = String(datos.descripcion || '').trim().replace(/\s+/g, ' ').slice(0, 150);
    const monto = r2(datos.monto);
    if (!descripcion) throw new ErrorApp('Escribe en qué se gastó (por ejemplo: Luz)', { status: 400 });
    if (!(monto > 0) || monto > 1000000) throw new ErrorApp('Escribe el monto del gasto', { status: 400 });
    const hoy = fechas.diaDe();
    const dia = datos.fecha ? String(datos.fecha) : hoy;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || sumarDias(dia, 0) !== dia) throw new ErrorApp('La fecha no es válida', { status: 400 });
    if (dia > hoy) throw new ErrorApp('La fecha no puede ser después de hoy', { status: 400 });
    if (dia < sumarDias(hoy, -DIAS_ATRAS)) throw new ErrorApp('Solo se pueden anotar gastos del último mes', { status: 400 });
    const fecha = dia === hoy ? new Date().toISOString() : new Date(Date.parse(inicio(dia)) + 12 * 3600000).toISOString();
    const { data } = await consultar(sb().from('gastos').insert({
      clave: `jefe:${globalThis.crypto.randomUUID()}`, sucursal_id: sucursal.id, usuario_id: Number(usuario.id) || null, fecha,
      descripcion, monto, forma_pago: 'aparte', origen, updated_at: new Date().toISOString(),
    }).select('id'));
    await registrarEnBitacora(usuario, {
      sucursal_id: sucursal.id, tipo: 'gasto', origen,
      descripcion: `$${monto.toFixed(2)}: ${descripcion} (lo agregó el jefe${dia === hoy ? '' : `, del ${dia}`})`,
      detalle: { gasto_id: Number(data[0].id), monto, descripcion, fecha: dia },
    });
    return { ok: true, id: Number(data[0].id) };
  }

  // El jefe cancela uno que él agregó (lo que anotó una farmacia se cancela en su computadora)
  async function cancelar(usuario, id, datos = {}, { origen = 'celular' } = {}) {
    soloJefe(usuario);
    const { data } = await consultar(sb().from('gastos').select('id,clave,sucursal_id,descripcion,monto,cancelado').eq('id', Number(id)).limit(1));
    const g = data && data[0];
    if (!g) throw new ErrorApp('Gasto no encontrado', { status: 404 });
    if (g.cancelado) throw new ErrorApp('Ese gasto ya estaba cancelado', { status: 400 });
    if (!esDelJefe(g)) throw new ErrorApp('Lo anotó la farmacia: se cancela en su computadora, en la pestaña Gastos', { status: 400 });
    const motivo = String(datos.motivo || '').trim().slice(0, 200);
    await consultar(sb().from('gastos').update({
      cancelado: true, cancelado_por: Number(usuario.id) || null, cancelado_fecha: new Date().toISOString(), motivo_cancelacion: motivo,
      updated_at: new Date().toISOString(),
    }).eq('id', g.id));
    await registrarEnBitacora(usuario, {
      sucursal_id: Number(g.sucursal_id), tipo: 'gasto_cancelado', origen,
      descripcion: `$${r2(g.monto).toFixed(2)}: ${g.descripcion}${motivo ? ` — ${motivo}` : ''}`,
      detalle: { gasto_id: Number(g.id), monto: r2(g.monto), descripcion: g.descripcion, motivo },
    });
    return { ok: true };
  }

  return { resumen: protegido(resumen), agregar: protegido(agregar), cancelar: protegido(cancelar) };
}
