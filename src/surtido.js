// Lo surtido de los pedidos y lo que sigue pendiente.
//
// Un apoyo puede surtir varios pedidos de la farmacia a la que va (la lista de la noche, la de más tarde, lo que quedó
// pendiente de la semana) y un pedido se surte en uno o varios apoyos. Cuando un apoyo sale se anota qué parte de cada
// renglón de pedido lleva (tabla pedido_surtido): primero lo del pedido desde el que se armó y luego lo más viejo. Eso
// cuenta mientras el apoyo esté enviado o recibido: de uno recibido con faltantes solo cuenta lo que sí llegó (lo demás
// vuelve a quedar pendiente) y uno cancelado deja de contar.
//
// Con eso se calcula lo surtido de cada renglón (pedido_detalle.cantidad_surtida, la copia que usan las pantallas) y el
// estado del pedido: 'surtido' cuando ya le llegó todo y 'enviado' mientras espera algo. Siempre se calcula completo, así
// se puede repetir (después de un corte de internet, o desde otra computadora) sin que cambie nada.
const db = require('./db');
const traspasos = require('./traspasos');
const { modoCentral, centralDisponible, consultar, sb } = require('./central');

const { idsValidos, detallesDe, lotes } = traspasos;
const redondear = (n) => Math.round((Number(n) || 0) * 100) / 100;
const EPS = 1e-6;
const ESTADOS_QUE_CUENTAN = ['enviado', 'recibido'];

const idCentral = () => db.prepare('SELECT id FROM sucursales WHERE es_central = 1 ORDER BY activa DESC, id LIMIT 1').get()?.id ?? null;

// A quién se le pidió. Los pedidos de antes no lo dicen: eran para la central
function surtidorDe(pedido) {
  return Number(pedido.surtidor_id) || Number(idCentral()) || null;
}

const enLista = (ids) => ids.map(() => '?').join(',');

// Filas de una tabla de la central por id, de 150 en 150
async function porIds(tabla, ids, columnas = '*') {
  const filas = [];
  for (const lote of lotes(idsValidos(ids))) {
    const { data } = await consultar(sb().from(tabla).select(columnas).in('id', lote));
    filas.push(...(data || []));
  }
  return filas;
}

// ---------- Cuánto le llevó cada apoyo a cada renglón ----------
// entradas: lo anotado al salir cada apoyo ({ apoyo_id, pedido_detalle_id, producto_id, cantidad, orden }), con TODAS las
// de esos apoyos: de uno recibido con faltantes, lo que sí llegó va primero al renglón con el orden más bajo.
// apoyos: Map(id -> { estado, recibidas: Map(producto -> piezas que llegaron) }). Regresa Map(renglón -> piezas).
function llevado(entradas, apoyos) {
  const grupos = new Map();
  for (const e of entradas) {
    const clave = `${Number(e.apoyo_id)}:${Number(e.producto_id)}`;
    if (!grupos.has(clave)) grupos.set(clave, []);
    grupos.get(clave).push(e);
  }
  const salida = new Map();
  for (const lista of grupos.values()) {
    const apoyo = apoyos.get(Number(lista[0].apoyo_id));
    if (!apoyo || !ESTADOS_QUE_CUENTAN.includes(apoyo.estado)) continue;
    let queda = Infinity;
    if (apoyo.estado === 'recibido') {
      const llego = apoyo.recibidas.get(Number(lista[0].producto_id));
      if (llego !== null && llego !== undefined) queda = Number(llego);
    }
    lista.sort((a, b) => (Number(a.orden) - Number(b.orden)) || (Number(a.id || 0) - Number(b.id || 0)));
    for (const e of lista) {
      if (queda <= EPS) break;
      const piezas = Math.min(Number(e.cantidad) || 0, queda);
      if (piezas <= 0) continue;
      const renglon = Number(e.pedido_detalle_id);
      salida.set(renglon, redondear((salida.get(renglon) || 0) + piezas));
      queda -= piezas;
    }
  }
  return salida;
}

// Los apoyos de esas entradas, con cómo están y lo que llegó de cada producto (de los recibidos)
async function estadoDeApoyos(apoyoIds) {
  const ids = idsValidos(apoyoIds);
  const apoyos = new Map();
  if (!ids.length) return apoyos;
  let filas;
  let detalles;
  if (modoCentral()) {
    filas = await porIds('apoyos', ids, 'id,estado');
    detalles = await detallesDe('apoyo_detalle', 'apoyo_id', filas.filter((a) => a.estado === 'recibido').map((a) => a.id));
  } else {
    filas = db.prepare(`SELECT id, estado FROM apoyos WHERE id IN (${enLista(ids)})`).all(...ids);
    const recibidos = filas.filter((a) => a.estado === 'recibido').map((a) => a.id);
    detalles = recibidos.length
      ? db.prepare(`SELECT apoyo_id, producto_id, cantidad_recibida FROM apoyo_detalle WHERE apoyo_id IN (${enLista(recibidos)})`).all(...recibidos)
      : [];
  }
  for (const a of filas) apoyos.set(Number(a.id), { estado: a.estado, recibidas: new Map() });
  for (const d of detalles) {
    const apoyo = apoyos.get(Number(d.apoyo_id));
    if (apoyo) apoyo.recibidas.set(Number(d.producto_id), d.cantidad_recibida === null || d.cantidad_recibida === undefined ? null : Number(d.cantidad_recibida));
  }
  return apoyos;
}

// Las entradas de esos apoyos (todas) o de esos pedidos
async function entradasDe({ apoyos = null, pedidos = null }) {
  const [campo, ids] = apoyos ? ['apoyo_id', idsValidos(apoyos)] : ['pedido_id', idsValidos(pedidos)];
  if (!ids.length) return [];
  if (modoCentral()) return detallesDe('pedido_surtido', campo, ids);
  return db.prepare(`SELECT * FROM pedido_surtido WHERE ${campo} IN (${enLista(ids)}) ORDER BY id`).all(...ids);
}

// Lo que ya le llevaron a cada renglón de esos pedidos: Map(renglón -> piezas)
async function llevadoA(pedidoIds) {
  const propias = await entradasDe({ pedidos: pedidoIds });
  const apoyoIds = idsValidos(propias.map((e) => e.apoyo_id));
  return llevado(await entradasDe({ apoyos: apoyoIds }), await estadoDeApoyos(apoyoIds));
}

// ---------- Recalcular ----------
async function leerPedidos(ids) {
  if (modoCentral()) {
    return { pedidos: await porIds('pedidos', ids), renglones: await detallesDe('pedido_detalle', 'pedido_id', ids) };
  }
  return {
    pedidos: db.prepare(`SELECT * FROM pedidos WHERE id IN (${enLista(ids)})`).all(...ids),
    renglones: db.prepare(`SELECT * FROM pedido_detalle WHERE pedido_id IN (${enLista(ids)}) ORDER BY id`).all(...ids),
  };
}

// Vuelve a calcular lo surtido de esos pedidos y su estado. Regresa Map(pedido -> { estado, surtidas }) con surtidas =
// lo que ya les llegó en total.
async function recalcular(pedidoIds) {
  const ids = idsValidos(pedidoIds);
  const resultado = new Map();
  if (!ids.length) return resultado;
  const { pedidos, renglones } = await leerPedidos(ids);
  const llevados = await llevadoA(ids);
  for (const r of renglones) {
    r.nueva = redondear(llevados.get(Number(r.id)) || 0);
    if (r.nueva === redondear(r.cantidad_surtida)) continue;
    if (modoCentral()) await consultar(sb().from('pedido_detalle').update({ cantidad_surtida: r.nueva }).eq('id', Number(r.id)));
    else db.prepare('UPDATE pedido_detalle SET cantidad_surtida = ? WHERE id = ?').run(r.nueva, r.id);
  }
  for (const p of pedidos) {
    const suyos = renglones.filter((r) => Number(r.pedido_id) === Number(p.id));
    let estado = p.estado;
    if (['enviado', 'surtido'].includes(p.estado)) {
      if (!suyos.length) estado = p.estado === 'enviado' ? 'cancelado' : p.estado; // le quitaron todo y nunca le llegó nada
      else estado = suyos.every((r) => r.nueva >= Number(r.cantidad) - EPS) ? 'surtido' : 'enviado';
      if (estado !== p.estado && !await traspasos.actualizar('pedidos', p.id, { estado }, { estadoEsperado: p.estado })) estado = null;
    }
    resultado.set(Number(p.id), { estado, surtidas: redondear(suyos.reduce((t, r) => t + r.nueva, 0)) });
  }
  if (modoCentral()) await traspasos.traerPedidos({ ids });
  return resultado;
}

// ---------- Al salir un apoyo ----------
// Los pedidos que una farmacia le hizo a otra y siguen esperando, con sus renglones, del más viejo al más nuevo
async function pedidosAbiertos({ solicitanteId, surtidorId }) {
  const paraCentral = Number(surtidorId) === Number(idCentral());
  let pedidos;
  if (modoCentral()) {
    let consulta = sb().from('pedidos').select('*').eq('sucursal_id', Number(solicitanteId)).eq('estado', 'enviado');
    consulta = paraCentral ? consulta.or(`surtidor_id.eq.${Number(surtidorId)},surtidor_id.is.null`) : consulta.eq('surtidor_id', Number(surtidorId));
    ({ data: pedidos } = await consultar(consulta.order('id').limit(1000)));
  } else {
    pedidos = db.prepare(
      `SELECT * FROM pedidos WHERE sucursal_id = ? AND estado = 'enviado'
         AND (surtidor_id = ? OR (surtidor_id IS NULL AND ? = 1)) ORDER BY id`
    ).all(Number(solicitanteId), Number(surtidorId), paraCentral ? 1 : 0);
  }
  pedidos = pedidos || [];
  const { renglones } = pedidos.length ? await leerPedidos(pedidos.map((p) => Number(p.id))) : { renglones: [] };
  return pedidos.map((p) => ({ ...p, renglones: renglones.filter((r) => Number(r.pedido_id) === Number(p.id)) }));
}

// Reparte lo que lleva el apoyo entre lo que su destino tiene pendiente con quien lo manda: primero el pedido desde el
// que se armó y luego del más viejo al más nuevo. Lo que sobra (se mandó sin que se pidiera) no se anota.
function repartir(apoyo, abiertos, llevados) {
  const principal = Number(apoyo.pedido_id) || null;
  const orden = [...abiertos].sort((a, b) => ((Number(b.id) === principal) - (Number(a.id) === principal)) || (Number(a.id) - Number(b.id)));
  const falta = new Map();
  for (const p of orden) {
    for (const r of p.renglones) falta.set(Number(r.id), redondear(Number(r.cantidad) - (llevados.get(Number(r.id)) || 0)));
  }
  const entradas = [];
  for (const renglon of apoyo.renglones) {
    let queda = redondear(renglon.cantidad);
    let paso = 0;
    for (const p of orden) {
      if (queda <= EPS) break;
      const r = p.renglones.find((x) => Number(x.producto_id) === Number(renglon.producto_id));
      if (!r || falta.get(Number(r.id)) <= EPS) continue;
      const piezas = redondear(Math.min(queda, falta.get(Number(r.id))));
      entradas.push({
        apoyo_id: Number(apoyo.id), pedido_id: Number(p.id), pedido_detalle_id: Number(r.id),
        producto_id: Number(renglon.producto_id), cantidad: piezas, orden: paso,
      });
      paso += 1;
      falta.set(Number(r.id), redondear(falta.get(Number(r.id)) - piezas));
      queda = redondear(queda - piezas);
    }
  }
  return entradas;
}

// Lo que un apoyo le lleva a cada pedido. Se anota justo antes de enviarlo, con lo que esté pendiente en ese momento, y
// se vuelve a calcular en cada intento (lo anotado de un borrador no cuenta para nada). Así, en cuanto el apoyo está en
// camino su reparto ya está anotado, aunque el internet se corte enseguida: nadie vuelve a armar lo que ya va.
const altaLocal = db.prepare(
  `INSERT INTO pedido_surtido (apoyo_id, pedido_id, pedido_detalle_id, producto_id, cantidad, orden)
   VALUES (@apoyo_id, @pedido_id, @pedido_detalle_id, @producto_id, @cantidad, @orden)`
);
async function asignar(apoyo) {
  const abiertos = await pedidosAbiertos({ solicitanteId: apoyo.destino_id, surtidorId: apoyo.origen_id });
  const llevados = abiertos.length ? await llevadoA(abiertos.map((p) => Number(p.id))) : new Map();
  const entradas = repartir(apoyo, abiertos, llevados);
  if (modoCentral()) {
    await consultar(sb().from('pedido_surtido').delete().eq('apoyo_id', Number(apoyo.id)));
    if (entradas.length) await consultar(sb().from('pedido_surtido').insert(entradas));
  } else {
    db.transaction(() => {
      db.prepare('DELETE FROM pedido_surtido WHERE apoyo_id = ?').run(Number(apoyo.id));
      for (const e of entradas) altaLocal.run(e);
    })();
  }
  return entradas;
}

// Los pedidos a los que un apoyo les llevó algo
async function pedidosDe(apoyoId) {
  return idsValidos((await entradasDe({ apoyos: [apoyoId] })).map((e) => e.pedido_id));
}

// ---------- Lo pendiente ----------
// Lo que una farmacia le tiene pedido a otra y todavía no le llega, por producto, de la copia de esta computadora (al
// día si antes se trajo con traerPendientes). pedidoId: solo lo de ese pedido.
function pendientesLocales({ solicitanteId, surtidorId, pedidoId = null }) {
  const filas = db.prepare(
    `SELECT d.id AS renglon_id, d.pedido_id, p.folio, d.producto_id, d.codigo_barras, d.descripcion,
            d.cantidad, d.cantidad_surtida, COALESCE(pr.usa_inventario, 1) AS usa_inventario
     FROM pedido_detalle d
     JOIN pedidos p ON p.id = d.pedido_id
     LEFT JOIN productos pr ON pr.id = d.producto_id
     WHERE p.sucursal_id = @solicitante AND p.estado = 'enviado'
       AND (p.surtidor_id = @surtidor OR (p.surtidor_id IS NULL AND @central = 1))
       AND (@pedido IS NULL OR p.id = @pedido)
       AND d.cantidad > d.cantidad_surtida + 0.000001
     ORDER BY p.id, d.id`
  ).all({
    solicitante: Number(solicitanteId), surtidor: Number(surtidorId),
    central: Number(surtidorId) === Number(idCentral()) ? 1 : 0, pedido: pedidoId ? Number(pedidoId) : null,
  });
  const productos = new Map();
  for (const f of filas) {
    const pendiente = redondear(f.cantidad - f.cantidad_surtida);
    if (!productos.has(f.producto_id)) {
      productos.set(f.producto_id, {
        producto_id: f.producto_id, codigo_barras: f.codigo_barras, descripcion: f.descripcion,
        usa_inventario: f.usa_inventario, pendiente: 0, pedidos: [],
      });
    }
    const p = productos.get(f.producto_id);
    p.pendiente = redondear(p.pendiente + pendiente);
    p.pedidos.push({ id: f.pedido_id, folio: f.folio, pendiente });
  }
  return [...productos.values()];
}

// Trae de la central, al día, los pedidos que siguen esperando entre esas dos farmacias (y los que aquí todavía se ven
// esperando, por si ya cambiaron)
async function traerPendientes({ solicitanteId, surtidorId }) {
  if (!modoCentral() || !centralDisponible()) return false;
  try {
    const abiertos = await pedidosAbiertos({ solicitanteId, surtidorId });
    const locales = db.prepare(
      `SELECT id FROM pedidos WHERE sucursal_id = ? AND estado = 'enviado' AND (surtidor_id = ? OR (surtidor_id IS NULL AND ? = 1))`
    ).all(Number(solicitanteId), Number(surtidorId), Number(surtidorId) === Number(idCentral()) ? 1 : 0).map((p) => p.id);
    const ids = idsValidos([...abiertos.map((p) => p.id), ...locales]);
    if (ids.length) await traspasos.traerPedidos({ ids });
    return true;
  } catch (error) {
    if (error.sinConexion) return false;
    throw error;
  }
}

// Los apoyos que se recibieron con el celular: la función del celular no recalcula los pedidos, así que lo que no llegó
// vuelve a quedar pendiente hasta que una computadora los revisa. Cada uno se revisa una vez.
const revisados = new Set();
const DIAS_REVISION = 3;
async function ponerAlDia(sucursalId) {
  if (!modoCentral() || !centralDisponible()) return;
  try {
    const desde = new Date(Date.now() - DIAS_REVISION * 86400000).toISOString();
    const { data } = await consultar(
      sb().from('apoyos').select('id').or(`origen_id.eq.${Number(sucursalId)},destino_id.eq.${Number(sucursalId)}`)
        .eq('estado', 'recibido').gte('recibido', desde).order('id', { ascending: false }).limit(300)
    );
    const nuevos = (data || []).map((a) => Number(a.id)).filter((id) => !revisados.has(id));
    if (!nuevos.length) return;
    const pedidos = idsValidos((await entradasDe({ apoyos: nuevos })).map((e) => e.pedido_id));
    if (pedidos.length) await recalcular(pedidos);
    for (const id of nuevos) revisados.add(id);
  } catch (error) {
    if (!error.sinConexion) console.error('No se pudo poner al día lo surtido de los pedidos:', error.message);
  }
}

module.exports = {
  idCentral,
  surtidorDe,
  llevado,
  repartir,
  recalcular,
  asignar,
  pedidosDe,
  pendientesLocales,
  traerPendientes,
  ponerAlDia,
};
