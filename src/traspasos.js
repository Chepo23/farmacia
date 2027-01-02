// Apoyos (mercancía que la central manda a una sucursal) y pedidos (lo que la sucursal solicita):
// acceso a datos compartido por las rutas de apoyos y pedidos.
//
// - Modo central (con Supabase): la central es la autoridad. Toda escritura va PRIMERO a la
//   central (así los ids son únicos entre computadoras y un apoyo no se puede recibir dos
//   veces) y después se refleja en la copia local, que es la que consultan las pantallas.
// - Modo local: todo vive en SQLite.
const db = require('./db');
const catalogo = require('./catalogo');
const inventario = require('./inventario');
const { ErrorApp, modoCentral, centralDisponible, consultar, leer, sb } = require('./central');
const { altaUnica } = require('./altas');

const redondear = (n) => Math.round((Number(n) || 0) * 100) / 100;
const numeroONulo = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const TAMANO_LOTE = 150;

function lotes(lista, tamano = TAMANO_LOTE) {
  const salida = [];
  for (let i = 0; i < lista.length; i += tamano) salida.push(lista.slice(i, i + tamano));
  return salida;
}

function idsValidos(ids) {
  return [...new Set((ids || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
}

// Los cambios pueden traer fechas (Date): a la central van en ISO y a SQLite en hora local
function paraCentral(cambios) {
  const salida = {};
  for (const [campo, valor] of Object.entries(cambios)) salida[campo] = valor instanceof Date ? valor.toISOString() : valor;
  return salida;
}

function paraLocal(cambios) {
  const salida = {};
  for (const [campo, valor] of Object.entries(cambios)) {
    salida[campo] = valor instanceof Date ? inventario.fechaLocal(valor.toISOString()) : valor;
  }
  return salida;
}

function existeUsuario(id) {
  return Boolean(id && db.prepare('SELECT 1 FROM usuarios WHERE id = ?').get(id));
}

// Para las llaves foráneas: el usuario si existe en esta computadora; si no, el primero que haya
function usuarioLocal(id, { opcional = false } = {}) {
  if (existeUsuario(Number(id))) return Number(id);
  if (opcional && (id === null || id === undefined)) return null;
  return db.prepare('SELECT MIN(id) AS id FROM usuarios').get().id;
}

// Copia a SQLite los usuarios de la central que faltan (para mostrar quién armó, envió o recibió)
async function asegurarUsuarios(ids) {
  const faltan = idsValidos(ids).filter((id) => !existeUsuario(id));
  if (!faltan.length || !modoCentral()) return;
  try {
    const { data } = await consultar(
      sb().from('usuarios_central').select('id,nombre,usuario,password_hash,rol,sucursal_id,activo').in('id', faltan)
    );
    await inventario.asegurarSucursales((data || []).map((u) => u.sucursal_id));
    const guardar = db.prepare(
      `INSERT INTO usuarios (id, nombre, usuario, password_hash, rol, sucursal_id, activo) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET nombre = excluded.nombre, rol = excluded.rol,
         sucursal_id = excluded.sucursal_id, activo = excluded.activo`
    );
    for (const u of data || []) {
      if (!db.prepare('SELECT 1 FROM sucursales WHERE id = ?').get(u.sucursal_id)) continue;
      try {
        guardar.run(Number(u.id), u.nombre, u.usuario, u.password_hash || '!', u.rol === 'admin' ? 'admin' : 'cajero',
          Number(u.sucursal_id), u.activo === false ? 0 : 1);
      } catch {
        // El nombre de usuario ya lo usa otro registro local: se muestra el usuario de respaldo
      }
    }
  } catch (error) {
    if (!error.sinConexion) console.error('No se pudieron copiar usuarios de la central:', error.message);
  }
}

// ---------- Espejo local ----------
const espejo = {
  apoyo: db.prepare(
    `INSERT INTO apoyos (id, folio, origen_id, destino_id, pedido_id, estado, nota, creado_por, creado,
       enviado_por, enviado, recibido_por, recibido, cancelado_por, cancelado, motivo_cancelacion)
     VALUES (@id, @folio, @origen_id, @destino_id, @pedido_id, @estado, @nota, @creado_por, @creado,
       @enviado_por, @enviado, @recibido_por, @recibido, @cancelado_por, @cancelado, @motivo_cancelacion)
     ON CONFLICT(id) DO UPDATE SET folio = excluded.folio, origen_id = excluded.origen_id,
       destino_id = excluded.destino_id, pedido_id = excluded.pedido_id, estado = excluded.estado,
       nota = excluded.nota, creado_por = excluded.creado_por, creado = excluded.creado,
       enviado_por = excluded.enviado_por, enviado = excluded.enviado, recibido_por = excluded.recibido_por,
       recibido = excluded.recibido, cancelado_por = excluded.cancelado_por, cancelado = excluded.cancelado,
       motivo_cancelacion = excluded.motivo_cancelacion`
  ),
  apoyoDetalle: db.prepare(
    `INSERT INTO apoyo_detalle (id, apoyo_id, producto_id, codigo_barras, descripcion, cantidad, cantidad_recibida,
       precio_costo, precio_venta, precio_mayoreo, importe)
     VALUES (@id, @apoyo_id, @producto_id, @codigo_barras, @descripcion, @cantidad, @cantidad_recibida,
       @precio_costo, @precio_venta, @precio_mayoreo, @importe)
     ON CONFLICT(id) DO UPDATE SET apoyo_id = excluded.apoyo_id, producto_id = excluded.producto_id,
       codigo_barras = excluded.codigo_barras, descripcion = excluded.descripcion, cantidad = excluded.cantidad,
       cantidad_recibida = excluded.cantidad_recibida, precio_costo = excluded.precio_costo,
       precio_venta = excluded.precio_venta, precio_mayoreo = excluded.precio_mayoreo, importe = excluded.importe`
  ),
  pedido: db.prepare(
    `INSERT INTO pedidos (id, folio, sucursal_id, surtidor_id, estado, nota, creado_por, creado, enviado_por, enviado)
     VALUES (@id, @folio, @sucursal_id, @surtidor_id, @estado, @nota, @creado_por, @creado, @enviado_por, @enviado)
     ON CONFLICT(id) DO UPDATE SET folio = excluded.folio, sucursal_id = excluded.sucursal_id,
       surtidor_id = excluded.surtidor_id, estado = excluded.estado, nota = excluded.nota, creado_por = excluded.creado_por,
       creado = excluded.creado, enviado_por = excluded.enviado_por, enviado = excluded.enviado`
  ),
  surtido: db.prepare(
    `INSERT INTO pedido_surtido (id, apoyo_id, pedido_id, pedido_detalle_id, producto_id, cantidad, orden)
     VALUES (@id, @apoyo_id, @pedido_id, @pedido_detalle_id, @producto_id, @cantidad, @orden)
     ON CONFLICT(id) DO UPDATE SET apoyo_id = excluded.apoyo_id, pedido_id = excluded.pedido_id,
       pedido_detalle_id = excluded.pedido_detalle_id, producto_id = excluded.producto_id, cantidad = excluded.cantidad,
       orden = excluded.orden`
  ),
  pedidoDetalle: db.prepare(
    `INSERT INTO pedido_detalle (id, pedido_id, producto_id, codigo_barras, descripcion, cantidad, cantidad_surtida)
     VALUES (@id, @pedido_id, @producto_id, @codigo_barras, @descripcion, @cantidad, @cantidad_surtida)
     ON CONFLICT(id) DO UPDATE SET pedido_id = excluded.pedido_id, producto_id = excluded.producto_id,
       codigo_barras = excluded.codigo_barras, descripcion = excluded.descripcion, cantidad = excluded.cantidad,
       cantidad_surtida = excluded.cantidad_surtida`
  ),
};

function filaApoyo(a) {
  return {
    id: Number(a.id),
    folio: Number(a.folio),
    origen_id: Number(a.origen_id),
    destino_id: Number(a.destino_id),
    pedido_id: numeroONulo(a.pedido_id),
    estado: a.estado,
    nota: a.nota || '',
    creado_por: usuarioLocal(a.creado_por),
    creado: inventario.fechaLocal(a.creado) || inventario.fechaLocal(new Date().toISOString()),
    enviado_por: a.enviado_por == null ? null : usuarioLocal(a.enviado_por),
    enviado: a.enviado ? inventario.fechaLocal(a.enviado) : null,
    recibido_por: a.recibido_por == null ? null : usuarioLocal(a.recibido_por),
    recibido: a.recibido ? inventario.fechaLocal(a.recibido) : null,
    cancelado_por: a.cancelado_por == null ? null : usuarioLocal(a.cancelado_por),
    cancelado: a.cancelado ? inventario.fechaLocal(a.cancelado) : null,
    motivo_cancelacion: a.motivo_cancelacion || '',
  };
}

function filaApoyoDetalle(d) {
  return {
    id: Number(d.id),
    apoyo_id: Number(d.apoyo_id),
    producto_id: Number(d.producto_id),
    codigo_barras: d.codigo_barras || null,
    descripcion: d.descripcion || '',
    cantidad: Number(d.cantidad) || 0,
    cantidad_recibida: numeroONulo(d.cantidad_recibida),
    precio_costo: Number(d.precio_costo) || 0,
    precio_venta: Number(d.precio_venta) || 0,
    precio_mayoreo: numeroONulo(d.precio_mayoreo),
    importe: Number(d.importe) || 0,
  };
}

function filaPedido(p) {
  return {
    id: Number(p.id),
    folio: Number(p.folio),
    sucursal_id: Number(p.sucursal_id),
    surtidor_id: numeroONulo(p.surtidor_id),
    estado: p.estado,
    nota: p.nota || '',
    creado_por: usuarioLocal(p.creado_por),
    creado: inventario.fechaLocal(p.creado) || inventario.fechaLocal(new Date().toISOString()),
    enviado_por: p.enviado_por == null ? null : usuarioLocal(p.enviado_por),
    enviado: p.enviado ? inventario.fechaLocal(p.enviado) : null,
  };
}

function filaPedidoDetalle(d) {
  return {
    id: Number(d.id),
    pedido_id: Number(d.pedido_id),
    producto_id: Number(d.producto_id),
    codigo_barras: d.codigo_barras || null,
    descripcion: d.descripcion || '',
    cantidad: Number(d.cantidad) || 0,
    cantidad_surtida: Number(d.cantidad_surtida) || 0,
  };
}

function filaSurtido(e) {
  return {
    id: Number(e.id),
    apoyo_id: Number(e.apoyo_id),
    pedido_id: Number(e.pedido_id),
    pedido_detalle_id: Number(e.pedido_detalle_id),
    producto_id: Number(e.producto_id),
    cantidad: Number(e.cantidad) || 0,
    orden: Number(e.orden) || 0,
  };
}

const existe = (tabla, id) => Boolean(db.prepare(`SELECT 1 FROM ${tabla} WHERE id = ?`).get(id));

// Quita los renglones locales de un pedido/apoyo que la central ya no tiene
function borrarRenglonesAusentes(tabla, campo, padreId, ids) {
  if (ids.length === 0) {
    db.prepare(`DELETE FROM ${tabla} WHERE ${campo} = ?`).run(padreId);
    return;
  }
  db.prepare(`DELETE FROM ${tabla} WHERE ${campo} = ? AND id NOT IN (${ids.map(() => '?').join(',')})`).run(padreId, ...ids);
}

// Refleja en SQLite pedidos y apoyos de la central con sus renglones (mismos ids). entradas: lo que cada apoyo le
// llevó a cada pedido, completo para los pedidos y apoyos de surtidoDe
const reflejar = db.transaction(({
  pedidos = [], detallesPedido = [], apoyos = [], detallesApoyo = [], entradas = [], surtidoDe = { pedidos: [], apoyos: [] },
}) => {
  for (const p of pedidos) {
    if (!existe('sucursales', Number(p.sucursal_id))) continue;
    espejo.pedido.run(filaPedido(p));
    const ids = detallesPedido.filter((d) => Number(d.pedido_id) === Number(p.id)).map((d) => Number(d.id));
    borrarRenglonesAusentes('pedido_detalle', 'pedido_id', Number(p.id), ids);
  }
  for (const d of detallesPedido) {
    if (!existe('pedidos', Number(d.pedido_id)) || !existe('productos', Number(d.producto_id))) continue;
    db.prepare('DELETE FROM pedido_detalle WHERE pedido_id = ? AND producto_id = ? AND id <> ?')
      .run(Number(d.pedido_id), Number(d.producto_id), Number(d.id));
    espejo.pedidoDetalle.run(filaPedidoDetalle(d));
  }
  for (const a of apoyos) {
    if (!existe('sucursales', Number(a.origen_id)) || !existe('sucursales', Number(a.destino_id))) continue;
    const fila = filaApoyo(a);
    if (fila.pedido_id && !existe('pedidos', fila.pedido_id)) fila.pedido_id = null;
    espejo.apoyo.run(fila);
    const ids = detallesApoyo.filter((d) => Number(d.apoyo_id) === Number(a.id)).map((d) => Number(d.id));
    borrarRenglonesAusentes('apoyo_detalle', 'apoyo_id', Number(a.id), ids);
  }
  for (const d of detallesApoyo) {
    if (!existe('apoyos', Number(d.apoyo_id)) || !existe('productos', Number(d.producto_id))) continue;
    db.prepare('DELETE FROM apoyo_detalle WHERE apoyo_id = ? AND producto_id = ? AND id <> ?')
      .run(Number(d.apoyo_id), Number(d.producto_id), Number(d.id));
    espejo.apoyoDetalle.run(filaApoyoDetalle(d));
  }
  for (const id of idsValidos(surtidoDe.pedidos)) {
    borrarRenglonesAusentes('pedido_surtido', 'pedido_id', id, entradas.filter((e) => Number(e.pedido_id) === id).map((e) => Number(e.id)));
  }
  for (const id of idsValidos(surtidoDe.apoyos)) {
    borrarRenglonesAusentes('pedido_surtido', 'apoyo_id', id, entradas.filter((e) => Number(e.apoyo_id) === id).map((e) => Number(e.id)));
  }
  for (const e of entradas) {
    db.prepare('DELETE FROM pedido_surtido WHERE apoyo_id = ? AND pedido_detalle_id = ? AND id <> ?')
      .run(Number(e.apoyo_id), Number(e.pedido_detalle_id), Number(e.id));
    espejo.surtido.run(filaSurtido(e));
  }
});

async function prepararEspejo({ pedidos = [], detallesPedido = [], apoyos = [], detallesApoyo = [], entradas = [], surtidoDe }) {
  await inventario.asegurarSucursales([
    ...pedidos.flatMap((p) => [p.sucursal_id, p.surtidor_id]),
    ...apoyos.flatMap((a) => [a.origen_id, a.destino_id]),
  ]);
  await asegurarUsuarios([
    ...pedidos.flatMap((p) => [p.creado_por, p.enviado_por]),
    ...apoyos.flatMap((a) => [a.creado_por, a.enviado_por, a.recibido_por, a.cancelado_por]),
  ]);
  await catalogo.asegurarLocales([
    ...detallesPedido.map((d) => d.producto_id),
    ...detallesApoyo.map((d) => d.producto_id),
  ]);
  reflejar({ pedidos, detallesPedido, apoyos, detallesApoyo, entradas, surtidoDe });
}

async function detallesDe(tabla, campo, ids) {
  const PAGINA = 1000;
  const filas = [];
  for (const lote of lotes(idsValidos(ids))) {
    for (let desde = 0; ; desde += PAGINA) {
      const { data } = await consultar(
        sb().from(tabla).select('*').in(campo, lote).order('id').range(desde, desde + PAGINA - 1)
      );
      filas.push(...(data || []));
      if (!data || data.length < PAGINA) break;
    }
  }
  return filas;
}

// ---------- Lo que la central ya no tiene ----------
// La copia local puede quedarse con pedidos o apoyos que la central ya no tiene: datos de prueba que
// se borraron en la central, o una base vieja que se trajo con "Traer datos del sistema anterior".
// Con la central como autoridad, esos se quitan de la copia local para que no aparezcan en pantalla.
async function ausentesEnCentral(tabla, candidatos) {
  const existen = new Set();
  for (const lote of lotes(idsValidos(candidatos))) {
    const { data } = await consultar(sb().from(tabla).select('id').in('id', lote));
    for (const f of data || []) existen.add(Number(f.id));
  }
  return idsValidos(candidatos).filter((id) => !existen.has(id));
}

const quitarLocales = db.transaction(({ apoyos = [], pedidos = [] }) => {
  for (const id of apoyos) {
    db.prepare('DELETE FROM pedido_surtido WHERE apoyo_id = ?').run(id);
    db.prepare('DELETE FROM apoyo_detalle WHERE apoyo_id = ?').run(id);
    db.prepare('DELETE FROM apoyos WHERE id = ?').run(id);
  }
  for (const id of pedidos) {
    db.prepare('UPDATE apoyos SET pedido_id = NULL WHERE pedido_id = ?').run(id);
    db.prepare('DELETE FROM pedido_surtido WHERE pedido_id = ?').run(id);
    db.prepare('DELETE FROM pedido_detalle WHERE pedido_id = ?').run(id);
    db.prepare('DELETE FROM pedidos WHERE id = ?').run(id);
  }
});

// Revisa los más recientes que se ven en esta computadora y que la central no mandó en su lista
async function depurarLista(tabla, sqlVisibles, parametros, vistos) {
  const candidatos = db.prepare(`${sqlVisibles} ORDER BY id DESC LIMIT 200`).all(...parametros)
    .map((f) => Number(f.id)).filter((id) => !vistos.has(id));
  if (!candidatos.length) return;
  const ausentes = await ausentesEnCentral(tabla, candidatos);
  if (ausentes.length) quitarLocales(tabla === 'apoyos' ? { apoyos: ausentes } : { pedidos: ausentes });
}

// ¿Es la farmacia central? Los pedidos de antes no dicen a quién se le pidió: son para ella
const esLaCentral = (sucursalId) => db.prepare('SELECT es_central FROM sucursales WHERE id = ?').get(Number(sucursalId))?.es_central === 1;

// Los pedidos que una farmacia ve: los suyos y los que le hicieron a ella (ya enviados). Mismo orden de parámetros que
// las consultas de abajo: la farmacia, otra vez la farmacia y si es la central
const SQL_PEDIDOS_VISIBLES = `sucursal_id = ? OR (estado <> 'borrador' AND (surtidor_id = ? OR (surtidor_id IS NULL AND ? = 1)))`;
const visibles = (sucursalId) => [Number(sucursalId), Number(sucursalId), esLaCentral(sucursalId) ? 1 : 0];

// Trae de la central pedidos (por ids, o los visibles para la sucursal) y los refleja en SQLite, con lo que cada apoyo
// les llevó (por ids: de todos; en la lista: de los que siguen esperando, que son los que se surten)
async function traerPedidos({ ids = null, sucursalId = null, limite = 200 } = {}) {
  if (!modoCentral() || !centralDisponible()) return false;
  try {
    let pedidos;
    if (ids) {
      ({ data: pedidos } = await consultar(sb().from('pedidos').select('*').in('id', idsValidos(ids))));
    } else {
      const suc = Number(sucursalId);
      const { data: mios } = await consultar(
        sb().from('pedidos').select('*').eq('sucursal_id', suc).order('id', { ascending: false }).limit(limite)
      );
      let paraMi = sb().from('pedidos').select('*').neq('estado', 'borrador');
      paraMi = esLaCentral(suc) ? paraMi.or(`surtidor_id.eq.${suc},surtidor_id.is.null`) : paraMi.eq('surtidor_id', suc);
      const { data: otros } = await consultar(paraMi.order('id', { ascending: false }).limit(limite));
      pedidos = [...new Map([...(mios || []), ...(otros || [])].map((p) => [Number(p.id), p])).values()];
    }
    pedidos = pedidos || [];
    const detallesPedido = await detallesDe('pedido_detalle', 'pedido_id', pedidos.map((p) => p.id));
    const conSurtido = pedidos.filter((p) => ids || p.estado === 'enviado').map((p) => Number(p.id));
    const entradas = await detallesDe('pedido_surtido', 'pedido_id', conSurtido);
    await prepararEspejo({ pedidos, detallesPedido, entradas, surtidoDe: { pedidos: conSurtido } });
    const vistos = new Set(pedidos.map((p) => Number(p.id)));
    if (ids) {
      // Se pidieron por id: los que la central no devolvió ya no existen allá
      const ausentes = idsValidos(ids).filter((id) => !vistos.has(id));
      if (ausentes.length) quitarLocales({ pedidos: ausentes });
    } else {
      await depurarLista('pedidos', `SELECT id FROM pedidos WHERE ${SQL_PEDIDOS_VISIBLES}`, visibles(sucursalId), vistos);
    }
    return true;
  } catch (error) {
    if (error.sinConexion) return false;
    throw error;
  }
}

// Trae de la central apoyos (por ids, o los de la sucursal como origen o destino) y los refleja
async function traerApoyos({ ids = null, sucursalId = null, limite = 200 } = {}) {
  if (!modoCentral() || !centralDisponible()) return false;
  try {
    let consulta = sb().from('apoyos').select('*');
    if (ids) consulta = consulta.in('id', idsValidos(ids));
    else consulta = consulta.or(`origen_id.eq.${Number(sucursalId)},destino_id.eq.${Number(sucursalId)}`);
    const { data: apoyos } = await consultar(consulta.order('id', { ascending: false }).limit(limite));
    const vistos = new Set((apoyos || []).map((a) => Number(a.id)));
    const detallesApoyo = await detallesDe('apoyo_detalle', 'apoyo_id', (apoyos || []).map((a) => a.id));
    // Lo que surtió cada apoyo, solo cuando se piden por id (al abrir uno): en la lista no hace falta
    const entradas = ids ? await detallesDe('pedido_surtido', 'apoyo_id', [...vistos]) : [];
    const idsPedidos = idsValidos([...(apoyos || []).map((a) => a.pedido_id), ...entradas.map((e) => e.pedido_id)])
      .filter((id) => !existe('pedidos', id));
    let pedidos = [];
    let detallesPedido = [];
    if (idsPedidos.length) {
      const { data } = await consultar(sb().from('pedidos').select('*').in('id', idsPedidos));
      pedidos = data || [];
      detallesPedido = await detallesDe('pedido_detalle', 'pedido_id', pedidos.map((p) => p.id));
    }
    await prepararEspejo({
      pedidos, detallesPedido, apoyos: apoyos || [], detallesApoyo, entradas, surtidoDe: { apoyos: ids ? [...vistos] : [] },
    });
    if (ids) {
      const ausentes = idsValidos(ids).filter((id) => !vistos.has(id));
      if (ausentes.length) quitarLocales({ apoyos: ausentes });
    } else {
      await depurarLista('apoyos', 'SELECT id FROM apoyos WHERE origen_id = ? OR destino_id = ?', [Number(sucursalId), Number(sucursalId)], vistos);
    }
    return true;
  } catch (error) {
    if (error.sinConexion) return false;
    throw error;
  }
}

// Un apoyo con sus renglones, de la copia de esta computadora
function cargarApoyo(id) {
  const apoyo = db
    .prepare(
      `SELECT a.*,
              o.nombre AS origen, o.direccion AS origen_direccion, o.telefono AS origen_telefono,
              d.nombre AS destino, d.direccion AS destino_direccion, d.telefono AS destino_telefono,
              uc.nombre AS creador, ue.nombre AS remitente, ur.nombre AS receptor, ux.nombre AS cancelador,
              (SELECT pe.folio FROM pedidos pe WHERE pe.id = a.pedido_id) AS pedido_folio
       FROM apoyos a
       JOIN sucursales o ON o.id = a.origen_id
       JOIN sucursales d ON d.id = a.destino_id
       LEFT JOIN usuarios uc ON uc.id = a.creado_por
       LEFT JOIN usuarios ue ON ue.id = a.enviado_por
       LEFT JOIN usuarios ur ON ur.id = a.recibido_por
       LEFT JOIN usuarios ux ON ux.id = a.cancelado_por
       WHERE a.id = ?`
    )
    .get(id);
  if (!apoyo) return null;

  apoyo.renglones = db
    .prepare(
      `SELECT d.*, COALESCE(p.usa_inventario, 1) AS usa_inventario,
              CASE WHEN p.piezas_caja >= 2 THEN p.piezas_caja END AS piezas_caja
       FROM apoyo_detalle d
       LEFT JOIN productos p ON p.id = d.producto_id
       WHERE d.apoyo_id = ?
       ORDER BY d.id`
    )
    .all(apoyo.id);
  // Los pedidos a los que les llevó algo (se anota al enviarlo)
  apoyo.pedidos_surtidos = db
    .prepare(
      `SELECT e.pedido_id AS id, pe.folio, ROUND(SUM(e.cantidad), 2) AS piezas
       FROM pedido_surtido e LEFT JOIN pedidos pe ON pe.id = e.pedido_id
       WHERE e.apoyo_id = ? GROUP BY e.pedido_id ORDER BY e.pedido_id`
    )
    .all(apoyo.id);

  apoyo.piezas = redondear(apoyo.renglones.reduce((t, r) => t + r.cantidad, 0));
  apoyo.total_costo = redondear(apoyo.renglones.reduce((t, r) => t + r.importe, 0));
  apoyo.total_publico = redondear(apoyo.renglones.reduce((t, r) => t + r.precio_venta * r.cantidad, 0));
  apoyo.piezas_recibidas = redondear(apoyo.renglones.reduce((t, r) => t + (r.cantidad_recibida ?? 0), 0));
  apoyo.faltantes = redondear(
    apoyo.renglones.reduce((t, r) => t + (r.cantidad_recibida == null ? 0 : r.cantidad - r.cantidad_recibida), 0)
  );
  return apoyo;
}

// Avisos de la pestaña: apoyos por recibir y pedidos que le hicieron a esta farmacia y siguen esperando
async function contarPendientes(usuario) {
  const sucursalId = Number(usuario.sucursal_id);
  const esCentral = esLaCentral(sucursalId);
  if (modoCentral() && centralDisponible()) {
    try {
      const { count: porRecibir } = await leer(
        sb().from('apoyos').select('id', { count: 'exact', head: true }).eq('destino_id', sucursalId).eq('estado', 'enviado')
      );
      let paraMi = sb().from('pedidos').select('id', { count: 'exact', head: true }).eq('estado', 'enviado');
      paraMi = esCentral ? paraMi.or(`surtidor_id.eq.${sucursalId},surtidor_id.is.null`) : paraMi.eq('surtidor_id', sucursalId);
      const { count: porSurtir } = await leer(paraMi);
      return { por_recibir: porRecibir || 0, pedidos_por_surtir: porSurtir || 0 };
    } catch (error) {
      if (!error.sinConexion) throw error;
    }
  }
  const porRecibir = db.prepare("SELECT COUNT(*) AS n FROM apoyos WHERE destino_id = ? AND estado = 'enviado'").get(sucursalId).n;
  const porSurtir = db.prepare(
    "SELECT COUNT(*) AS n FROM pedidos WHERE estado = 'enviado' AND (surtidor_id = ? OR (surtidor_id IS NULL AND ? = 1))"
  ).get(sucursalId, esCentral ? 1 : 0).n;
  return { por_recibir: porRecibir, pedidos_por_surtir: porSurtir };
}

// ---------- Escrituras ----------
// Inserta en la central. Si la secuencia de ids quedó atrás (registros subidos antes con id
// explícito), usa el siguiente id libre.
async function insertarCentral(tabla, fila) {
  try {
    const { data } = await consultar(sb().from(tabla).insert(fila).select('*'));
    return data[0];
  } catch (error) {
    if (error.codigo !== '23505' || !/_pkey/i.test(error.message)) throw error;
    for (let intento = 0; intento < 6; intento += 1) {
      const { data: ultimo } = await consultar(sb().from(tabla).select('id').order('id', { ascending: false }).limit(1));
      const id = (ultimo && ultimo[0] ? Number(ultimo[0].id) : 0) + 1 + intento;
      try {
        const { data } = await consultar(sb().from(tabla).insert({ ...fila, id }).select('*'));
        return data[0];
      } catch (otro) {
        if (otro.codigo !== '23505' || !/_pkey/i.test(otro.message)) throw otro;
      }
    }
    throw error;
  }
}

async function siguienteFolio(tabla, campo, valor) {
  if (modoCentral()) {
    const { data } = await consultar(
      sb().from(tabla).select('folio').eq(campo, Number(valor)).order('folio', { ascending: false }).limit(1)
    );
    const central = data && data[0] ? Number(data[0].folio) : 0;
    const localMax = db.prepare(`SELECT COALESCE(MAX(folio), 0) AS f FROM ${tabla} WHERE ${campo} = ?`).get(Number(valor)).f;
    return Math.max(central, localMax) + 1;
  }
  return db.prepare(`SELECT COALESCE(MAX(folio), 0) + 1 AS f FROM ${tabla} WHERE ${campo} = ?`).get(Number(valor)).f;
}

// Actualiza un apoyo o pedido. Con estadoEsperado solo cambia si sigue en ese estado
// (así dos computadoras no pueden procesar lo mismo). Devuelve true si lo cambió.
// siSigue: además, en la central, solo si esas columnas valen eso
async function actualizar(tabla, id, cambios, { estadoEsperado = null, siSigue = {} } = {}) {
  const estados = estadoEsperado ? [].concat(estadoEsperado) : null;
  if (modoCentral()) {
    let consulta = sb().from(tabla).update({ ...paraCentral(cambios), updated_at: new Date().toISOString() }).eq('id', Number(id));
    if (estados) consulta = consulta.in('estado', estados);
    for (const [campo, valor] of Object.entries(siSigue)) consulta = consulta.eq(campo, valor);
    const { data } = await consultar(consulta.select('id'));
    if (!data || data.length === 0) return false;
    await reflejarCambio(tabla, id, cambios);
    return true;
  }
  return actualizarLocal(tabla, id, cambios, estados);
}

// El cambio ya quedó en la central: se trae a la copia de esta computadora y, si en ese momento no se puede, se le
// hace el mismo cambio (que la pantalla no diga "borrador" de un apoyo que ya se envió)
async function reflejarCambio(tabla, id, cambios) {
  let traido = false;
  try {
    traido = await (tabla === 'apoyos' ? traerApoyos({ ids: [id] }) : traerPedidos({ ids: [id] }));
  } catch (error) {
    console.error('No se pudo traer de la central lo que se acaba de cambiar:', error.message);
  }
  if (!traido) actualizarLocal(tabla, id, cambios);
}

function actualizarLocal(tabla, id, cambios, estados = null) {
  const locales = paraLocal(cambios);
  const campos = Object.keys(locales);
  const info = db
    .prepare(
      `UPDATE ${tabla} SET ${campos.map((c) => `${c} = @${c}`).join(', ')}
       WHERE id = @__id ${estados ? `AND estado IN (${estados.map((_, i) => `@__e${i}`).join(', ')})` : ''}`
    )
    .run({ ...locales, __id: Number(id), ...Object.fromEntries((estados || []).map((e, i) => [`__e${i}`, e])) });
  return info.changes > 0;
}

// Un pedido o un apoyo nuevo en la central, con el folio que sigue
async function borradorNuevo(tabla, campoFolio, datos) {
  let folio;
  const { fila } = await altaUnica({
    tabla,
    campo: 'creado',
    clave: JSON.stringify(datos),
    sirve: (f) => f.estado === 'borrador',
    revisar: async () => { folio = await siguienteFolio(tabla, campoFolio, datos[campoFolio]); },
    insertar: (marca) => insertarCentral(tabla, { ...datos, folio, estado: 'borrador', nota: '', creado: marca }),
  });
  return fila;
}

// surtidorId: la farmacia a la que se le pide
async function crearPedido({ sucursalId, surtidorId, usuarioId }) {
  if (modoCentral()) {
    const fila = await borradorNuevo('pedidos', 'sucursal_id', {
      sucursal_id: Number(sucursalId), surtidor_id: Number(surtidorId), creado_por: usuarioId,
    });
    await prepararEspejo({ pedidos: [fila] });
    return Number(fila.id);
  }
  return Number(db.prepare('INSERT INTO pedidos (folio, sucursal_id, surtidor_id, creado_por) VALUES (?, ?, ?, ?)')
    .run(await siguienteFolio('pedidos', 'sucursal_id', sucursalId), sucursalId, Number(surtidorId), usuarioId).lastInsertRowid);
}

async function crearApoyo({ origenId, destinoId, pedidoId = null, usuarioId }) {
  if (modoCentral()) {
    const fila = await borradorNuevo('apoyos', 'origen_id', {
      origen_id: Number(origenId), destino_id: Number(destinoId), pedido_id: pedidoId ? Number(pedidoId) : null, creado_por: usuarioId,
    });
    await traerApoyos({ ids: [fila.id] });
    return Number(fila.id);
  }
  return Number(db
    .prepare('INSERT INTO apoyos (folio, origen_id, destino_id, pedido_id, creado_por) VALUES (?, ?, ?, ?, ?)')
    .run(await siguienteFolio('apoyos', 'origen_id', origenId), origenId, destinoId, pedidoId || null, usuarioId).lastInsertRowid);
}

// Un renglón de apoyo con los precios de hoy
const renglonApoyo = (apoyoId, producto, cantidad) => ({
  apoyo_id: Number(apoyoId),
  producto_id: producto.id,
  codigo_barras: producto.codigo_barras,
  descripcion: producto.descripcion,
  cantidad: redondear(cantidad),
  precio_costo: producto.precio_costo,
  precio_venta: producto.precio_venta,
  precio_mayoreo: producto.precio_mayoreo,
  importe: redondear(producto.precio_costo * cantidad),
});

// Pone en un apoyo en borrador lo pendiente que se carga al armarlo: lista = [{ producto, cantidad }], con esas
// cantidades exactas (otra vez lo mismo no suma nada). En la central entra junto, en una sola petición: si se corta el
// internet, el apoyo no se queda con una parte.
async function cargarRenglonesApoyo(apoyoId, lista) {
  if (!lista.length) return;
  if (!modoCentral()) {
    for (const { producto, cantidad } of lista) {
      const existente = db.prepare('SELECT id FROM apoyo_detalle WHERE apoyo_id = ? AND producto_id = ?').get(apoyoId, producto.id);
      if (existente) await cambiarCantidadApoyo(apoyoId, existente.id, cantidad);
      else await sumarRenglonApoyo(apoyoId, producto, cantidad);
    }
    return;
  }
  await consultar(sb().from('apoyo_detalle').upsert(
    lista.map(({ producto, cantidad }) => renglonApoyo(apoyoId, producto, cantidad)),
    { onConflict: 'apoyo_id,producto_id' }
  ));
  await traerApoyos({ ids: [apoyoId] });
}

// Agrega (o suma a) el renglón de un producto en un apoyo en borrador, con los precios de hoy
async function sumarRenglonApoyo(apoyoId, producto, cantidad) {
  const existente = db.prepare('SELECT * FROM apoyo_detalle WHERE apoyo_id = ? AND producto_id = ?').get(apoyoId, producto.id);
  if (existente) return cambiarCantidadApoyo(apoyoId, existente.id, redondear(existente.cantidad + cantidad));
  const fila = renglonApoyo(apoyoId, producto, cantidad);
  if (modoCentral()) {
    try {
      await insertarCentral('apoyo_detalle', fila);
    } catch (error) {
      if (error.codigo !== '23505') throw error;
      // Ya estaba en la central (la copia local no lo tenía): se suma ahí
      const { data } = await consultar(
        sb().from('apoyo_detalle').select('id,cantidad').eq('apoyo_id', Number(apoyoId)).eq('producto_id', producto.id).limit(1)
      );
      if (!data || !data[0]) throw error;
      await consultar(sb().from('apoyo_detalle').update({
        cantidad: redondear(Number(data[0].cantidad) + cantidad),
        importe: redondear(producto.precio_costo * (Number(data[0].cantidad) + cantidad)),
      }).eq('id', data[0].id));
    }
    await traerApoyos({ ids: [apoyoId] });
    return;
  }
  db.prepare(
    `INSERT INTO apoyo_detalle (apoyo_id, producto_id, codigo_barras, descripcion, cantidad, precio_costo,
       precio_venta, precio_mayoreo, importe)
     VALUES (@apoyo_id, @producto_id, @codigo_barras, @descripcion, @cantidad, @precio_costo, @precio_venta,
       @precio_mayoreo, @importe)`
  ).run(fila);
}

async function cambiarCantidadApoyo(apoyoId, renglonId, cantidad) {
  const renglon = db.prepare('SELECT * FROM apoyo_detalle WHERE id = ? AND apoyo_id = ?').get(renglonId, apoyoId);
  if (!renglon) throw new ErrorApp('Renglón no encontrado', { status: 404 });
  const cambios = { cantidad: redondear(cantidad), importe: redondear(renglon.precio_costo * cantidad) };
  if (modoCentral()) {
    await consultar(sb().from('apoyo_detalle').update(cambios).eq('id', Number(renglonId)).eq('apoyo_id', Number(apoyoId)));
    await traerApoyos({ ids: [apoyoId] });
    return;
  }
  db.prepare('UPDATE apoyo_detalle SET cantidad = ?, importe = ? WHERE id = ?').run(cambios.cantidad, cambios.importe, renglonId);
}

async function quitarRenglonApoyo(apoyoId, renglonId) {
  if (modoCentral()) {
    await consultar(sb().from('apoyo_detalle').delete().eq('id', Number(renglonId)).eq('apoyo_id', Number(apoyoId)));
    await traerApoyos({ ids: [apoyoId] });
    return;
  }
  db.prepare('DELETE FROM apoyo_detalle WHERE id = ? AND apoyo_id = ?').run(renglonId, apoyoId);
}

async function marcarRecibido(apoyoId, recibidas) {
  if (modoCentral()) {
    for (const { renglon, cantidad } of recibidas) {
      await consultar(sb().from('apoyo_detalle').update({ cantidad_recibida: cantidad }).eq('id', renglon.id));
    }
    await traerApoyos({ ids: [apoyoId] });
    return;
  }
  const marcar = db.prepare('UPDATE apoyo_detalle SET cantidad_recibida = ? WHERE id = ?');
  db.transaction(() => {
    for (const { renglon, cantidad } of recibidas) marcar.run(cantidad, renglon.id);
  })();
}

// Agrega (o suma a) un producto en un pedido
async function sumarRenglonPedido(pedidoId, producto, cantidad) {
  const existente = db.prepare('SELECT * FROM pedido_detalle WHERE pedido_id = ? AND producto_id = ?').get(pedidoId, producto.id);
  if (existente) return cambiarCantidadPedido(pedidoId, existente.id, redondear(existente.cantidad + cantidad));
  const fila = {
    pedido_id: Number(pedidoId),
    producto_id: producto.id,
    codigo_barras: producto.codigo_barras,
    descripcion: producto.descripcion,
    cantidad: redondear(cantidad),
  };
  if (modoCentral()) {
    try {
      await insertarCentral('pedido_detalle', fila);
    } catch (error) {
      if (error.codigo !== '23505') throw error;
      const { data } = await consultar(
        sb().from('pedido_detalle').select('id,cantidad').eq('pedido_id', Number(pedidoId)).eq('producto_id', producto.id).limit(1)
      );
      if (!data || !data[0]) throw error;
      await consultar(sb().from('pedido_detalle').update({ cantidad: redondear(Number(data[0].cantidad) + cantidad) }).eq('id', data[0].id));
    }
    await traerPedidos({ ids: [pedidoId] });
    return;
  }
  db.prepare(
    `INSERT INTO pedido_detalle (pedido_id, producto_id, codigo_barras, descripcion, cantidad)
     VALUES (@pedido_id, @producto_id, @codigo_barras, @descripcion, @cantidad)`
  ).run(fila);
}

async function cambiarCantidadPedido(pedidoId, renglonId, cantidad) {
  const renglon = db.prepare('SELECT * FROM pedido_detalle WHERE id = ? AND pedido_id = ?').get(renglonId, pedidoId);
  if (!renglon) throw new ErrorApp('Renglón no encontrado', { status: 404 });
  if (modoCentral()) {
    await consultar(sb().from('pedido_detalle').update({ cantidad: redondear(cantidad) }).eq('id', Number(renglonId)).eq('pedido_id', Number(pedidoId)));
    await traerPedidos({ ids: [pedidoId] });
    return;
  }
  db.prepare('UPDATE pedido_detalle SET cantidad = ? WHERE id = ?').run(redondear(cantidad), renglonId);
}

async function quitarRenglonPedido(pedidoId, renglonId) {
  if (modoCentral()) {
    await consultar(sb().from('pedido_detalle').delete().eq('id', Number(renglonId)).eq('pedido_id', Number(pedidoId)));
    await traerPedidos({ ids: [pedidoId] });
    return;
  }
  db.prepare('DELETE FROM pedido_detalle WHERE id = ? AND pedido_id = ?').run(renglonId, pedidoId);
}

module.exports = {
  cargarApoyo,
  asegurarUsuarios,
  traerPedidos,
  traerApoyos,
  contarPendientes,
  actualizar,
  reflejarCambio,
  crearPedido,
  crearApoyo,
  sumarRenglonApoyo,
  cargarRenglonesApoyo,
  cambiarCantidadApoyo,
  quitarRenglonApoyo,
  marcarRecibido,
  sumarRenglonPedido,
  cambiarCantidadPedido,
  quitarRenglonPedido,
  detallesDe,
  idsValidos,
  lotes,
  esLaCentral,
  SQL_PEDIDOS_VISIBLES,
  visibles,
};
