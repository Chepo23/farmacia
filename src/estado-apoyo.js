// Enviar, recibir y cancelar un apoyo: cambia de estado y mueve su mercancía en el inventario, las dos cosas o ninguna.
//
// En la central son pasos separados (el estado, la existencia de cada producto, lo surtido del pedido) y el internet se
// puede cortar entre uno y otro, o justo cuando la central contesta que sí. Por eso cada cambio se anota en esta
// computadora antes de mandarlo y se quita hasta que se terminó: lo que se quedó a medias se revisa al volver la
// conexión (o al abrir el programa) y se termina solo, sin que nadie lo capture otra vez.
//   etapa 'estado':     se mandó el cambio de estado y no se sabe si quedó
//         'inventario': quedó, y se está moviendo la mercancía
//         'cierre':     ya se movió; faltan lo surtido de los pedidos, lo recibido de cada producto y el aviso al jefe
//         'regresar':   no se pudo mover (se acabó la existencia en ese momento): el apoyo vuelve a como estaba
//         'hecho':      se terminó después del corte. Se guarda dos días, por si quien lo hizo lo intenta otra vez
// Sin Supabase todo está en esta computadora y no hace falta anotar nada.
//
// Antes de enviar un apoyo se anota qué parte de cada pedido lleva (ver src/surtido.js); al enviarlo, recibirlo o
// cancelarlo se vuelve a calcular lo surtido de esos pedidos.
const db = require('./db');
const inventario = require('./inventario');
const traspasos = require('./traspasos');
const surtido = require('./surtido');
const bitacora = require('./bitacora');
const {
  ErrorApp, modoCentral, centralDisponible, consultar, leer, sb, insistir, unoPorUno, horaCentral, mismaFecha,
} = require('./central');

const REVISION_MS = Number(process.env.FARMACIA_APOYOS_MS) || 20000;

// Los movimientos de inventario de un apoyo: cantidadDe dice cuántas piezas de cada renglón
const mercancia = (apoyo, sucursalId, tipo, nota, cantidadDe = (r) => r.cantidad) => apoyo.renglones
  .filter((r) => r.usa_inventario && cantidadDe(r) > 0)
  .map((r) => ({ producto_id: r.producto_id, sucursal_id: sucursalId, tipo, cantidad: cantidadDe(r), nota }));

// Lo que no se capturó al recibir se da por recibido completo
const recibidoDe = ({ recibidas = {} }) => (r) => recibidas[r.id] ?? r.cantidad;

// Los pedidos a los que les lleva algo el apoyo, y el suyo (desde el que se armó)
const pedidosDelApoyo = async (apoyo) => traspasos.idsValidos([...await surtido.pedidosDe(apoyo.id), apoyo.pedido_id]);

// de, a: los estados. fecha y por: las columnas que dicen cuándo y quién. antes: lo que se prepara antes de cambiar el
// estado; se repite en cada intento. cerrar: lo que sigue después de mover la mercancía; se puede repetir sin que cambie
// nada.
const OPERACIONES = {
  enviar: {
    de: 'borrador', a: 'enviado', fecha: 'enviado', por: 'enviado_por',
    movimientos: (apoyo) => mercancia(apoyo, apoyo.origen_id, 'salida', `Apoyo folio ${apoyo.folio} enviado a ${apoyo.destino}`),
    // Qué parte de lo que esa farmacia tiene pendiente con quien lo manda va en este apoyo
    antes: (apoyo) => surtido.asignar(apoyo),
    // Se marca lo que se les surtió a esos pedidos (y los que ya llevan todo quedan surtidos)
    async cerrar(apoyo) {
      await surtido.recalcular(await pedidosDelApoyo(apoyo));
    },
    aviso: (apoyo) => ({
      sucursal_id: apoyo.origen_id, tipo: 'apoyo_enviado',
      descripcion: `Folio ${apoyo.folio} a ${apoyo.destino}: ${apoyo.renglones.length} producto(s), ${apoyo.piezas} pieza(s)`,
      detalle: {
        apoyo_id: apoyo.id, folio: apoyo.folio, destino_id: apoyo.destino_id, productos: apoyo.renglones.length, piezas: apoyo.piezas,
      },
    }),
    enDuda: 'Se cortó el internet justo al enviar este apoyo y todavía no se sabe si alcanzó a salir. No hagas otro: cuando vuelva la '
      + 'conexión, esta computadora lo revisa sola. Si salió, lo verás como enviado y su mercancía se descuenta del inventario; si no, '
      + 'sigue en borrador para que lo envíes otra vez.',
  },
  recibir: {
    de: 'enviado', a: 'recibido', fecha: 'recibido', por: 'recibido_por',
    movimientos: (apoyo, datos) => mercancia(apoyo, apoyo.destino_id, 'entrada', `Apoyo folio ${apoyo.folio} recibido de ${apoyo.origen}`, recibidoDe(datos)),
    // Lo que no llegó vuelve a quedar pendiente en sus pedidos
    async cerrar(apoyo, datos) {
      await traspasos.marcarRecibido(apoyo.id, apoyo.renglones.map((r) => ({ renglon: r, cantidad: recibidoDe(datos)(r) })));
      await surtido.recalcular(await pedidosDelApoyo(apoyo));
    },
    aviso(apoyo, datos) {
      const faltantes = apoyo.renglones.filter((r) => recibidoDe(datos)(r) < r.cantidad - 1e-9);
      return {
        sucursal_id: apoyo.destino_id, tipo: 'apoyo_recibido',
        descripcion: `Folio ${apoyo.folio} de ${apoyo.origen}: ${faltantes.length ? `llegó con diferencias en ${faltantes.length} producto(s)` : 'llegó completo'}`
          + `${datos.nota_recepcion ? ` — ${datos.nota_recepcion}` : ''}`,
        detalle: {
          apoyo_id: apoyo.id, folio: apoyo.folio,
          faltantes: faltantes.map((r) => ({ producto: r.descripcion, enviado: r.cantidad, recibido: recibidoDe(datos)(r) })),
        },
        alerta: faltantes.length > 0,
      };
    },
    enDuda: 'Se cortó el internet justo al recibir este apoyo y todavía no se sabe si quedó. No captures su mercancía por otro lado: '
      + 'cuando vuelva la conexión se revisa solo. Si quedó, lo verás como recibido y su mercancía entra al inventario; si no, sigue '
      + 'por recibir.',
  },
  cancelar: {
    de: 'enviado', a: 'cancelado', fecha: 'cancelado', por: 'cancelado_por',
    // La mercancía regresa al inventario de la farmacia que lo mandó
    movimientos: (apoyo) => mercancia(apoyo, apoyo.origen_id, 'entrada', `Cancelación del apoyo folio ${apoyo.folio} a ${apoyo.destino}`),
    // Lo que llevaba vuelve a quedar pendiente; su pedido, si nada más le llegó, se cancela con él
    async cerrar(apoyo) {
      await pedidoTrasCancelar(apoyo, await surtido.recalcular(await pedidosDelApoyo(apoyo)));
    },
    aviso: (apoyo) => ({
      sucursal_id: apoyo.origen_id, tipo: 'apoyo_cancelado',
      descripcion: `Folio ${apoyo.folio} a ${apoyo.destino} (ya enviado; la mercancía regresa a ${apoyo.origen}): ${apoyo.motivo_cancelacion}`,
      detalle: { apoyo_id: apoyo.id, folio: apoyo.folio, motivo: apoyo.motivo_cancelacion },
      alerta: true,
    }),
    enDuda: 'Se cortó el internet justo al cancelar este apoyo y todavía no se sabe si quedó cancelado. Cuando vuelva la conexión se '
      + 'revisa solo: si quedó, su mercancía regresa al inventario de quien lo mandó; si no, sigue en camino.',
  },
};

// Cuando se cancela un apoyo ligado a un pedido, ese pedido se cancela (sale de pendientes). Si otro apoyo ya le llevó
// algo, sigue esperando lo que le falta. yaLeLlego: las piezas que otros apoyos le llevaron.
function resolverPedidoTrasCancelarApoyo(apoyo, pedido, yaLeLlego = 0) {
  if (!apoyo || !apoyo.pedido_id) return pedido?.estado || null;
  if (pedido && ['cancelado', 'surtido'].includes(pedido.estado)) return pedido.estado;
  return Number(yaLeLlego) > 0 ? 'enviado' : 'cancelado';
}

// resultado: lo que dio surtido.recalcular para los pedidos del apoyo (con su estado y lo que les llegó)
async function pedidoTrasCancelar(apoyo, resultado) {
  if (!apoyo.pedido_id) return;
  const calculo = resultado?.get(Number(apoyo.pedido_id));
  const pedido = calculo?.estado ? { estado: calculo.estado } : db.prepare('SELECT estado FROM pedidos WHERE id = ?').get(apoyo.pedido_id);
  if (!pedido) return;
  const nuevo = resolverPedidoTrasCancelarApoyo(apoyo, pedido, calculo ? calculo.surtidas : 0);
  if (nuevo && nuevo !== pedido.estado) {
    await traspasos.actualizar('pedidos', apoyo.pedido_id, { estado: nuevo }, { estadoEsperado: pedido.estado });
  }
}

// ---------- Lo que está a medias ----------
const sql = {
  anotar: db.prepare(
    `INSERT INTO apoyos_a_medias (apoyo_id, operacion, etapa, marca, leido, datos)
     VALUES (@apoyo_id, @operacion, 'estado', @marca, @leido, @datos)`
  ),
  leer: db.prepare('SELECT * FROM apoyos_a_medias WHERE id = ?'),
  etapa: db.prepare('UPDATE apoyos_a_medias SET etapa = ? WHERE id = ?'),
  quitar: db.prepare('DELETE FROM apoyos_a_medias WHERE id = ?'),
  pendientes: db.prepare(
    "SELECT id, apoyo_id FROM apoyos_a_medias WHERE etapa <> 'hecho' AND (@apoyo IS NULL OR apoyo_id = @apoyo) ORDER BY id"
  ),
  porSaberse: db.prepare("SELECT operacion FROM apoyos_a_medias WHERE etapa IN ('estado', 'regresar') AND apoyo_id = ? ORDER BY id"),
  hecho: db.prepare("SELECT 1 FROM apoyos_a_medias WHERE etapa = 'hecho' AND apoyo_id = ? AND operacion = ?"),
  limpiar: db.prepare("DELETE FROM apoyos_a_medias WHERE etapa = 'hecho' AND creado < datetime('now', 'localtime', '-2 days')"),
};

// paso: { id, apoyo_id, operacion, etapa, marca, leido, datos }. Sin id (sin Supabase, o sin mandar todavía) no hay nada anotado.
function anotar(paso, leido) {
  Object.assign(paso, { leido, etapa: 'estado' });
  paso.id = Number(sql.anotar.run({ ...paso, datos: JSON.stringify(paso.datos) }).lastInsertRowid);
}

function ponerEtapa(paso, etapa) {
  paso.etapa = etapa;
  if (paso.id) sql.etapa.run(etapa, paso.id);
}

function quitar(paso) {
  if (paso.id) sql.quitar.run(paso.id);
  paso.id = null;
}

const enDuda = (operacion) => new ErrorApp(OPERACIONES[operacion].enDuda, { status: 503, codigo: 'EN_DUDA', sinConexion: true });

async function comoEsta(apoyoId) {
  const { data } = await leer(sb().from('apoyos').select('estado,updated_at,enviado,recibido,cancelado').eq('id', apoyoId).limit(1));
  return (data && data[0]) || null;
}

// ¿Quedó el cambio que se mandó? Lo dice su fecha, que es la de esta operación y de ninguna otra. Antes se cierra el
// paso: un cambio que se atoró en el camino ya no puede entrar después, porque solo vale si nadie ha tocado el apoyo.
async function quedo(paso) {
  await leer(
    sb().from('apoyos').update({ updated_at: new Date().toISOString() }).eq('id', paso.apoyo_id).eq('updated_at', paso.leido).select('id')
  );
  const actual = await comoEsta(paso.apoyo_id);
  return Boolean(actual) && mismaFecha(actual[OPERACIONES[paso.operacion].fecha], paso.marca);
}

// ---------- Los pasos ----------
// Cambia el estado. false: el apoyo ya no estaba como se esperaba.
async function tomar(paso, cambios) {
  const op = OPERACIONES[paso.operacion];
  const nuevo = { ...cambios, estado: op.a, [op.por]: paso.datos.usuario.id, [op.fecha]: new Date(paso.marca) };
  if (!modoCentral()) return traspasos.actualizar('apoyos', paso.apoyo_id, nuevo, { estadoEsperado: op.de });
  for (let vuelta = 0; vuelta < 4; vuelta += 1) {
    const actual = await comoEsta(paso.apoyo_id);
    if (!actual || actual.estado !== op.de) return false;
    anotar(paso, actual.updated_at);
    try {
      const hecho = await traspasos.actualizar('apoyos', paso.apoyo_id, nuevo, { estadoEsperado: op.de, siSigue: { updated_at: actual.updated_at } });
      if (hecho) return true;
      quitar(paso); // alguien lo cambió en este momento: se vuelve a ver cómo está
    } catch (error) {
      const entro = error.sinConexion ? await insistir(() => quedo(paso)) : false;
      if (entro === undefined) throw enDuda(paso.operacion);
      if (!entro) {
        quitar(paso);
        throw error;
      }
      await traspasos.reflejarCambio('apoyos', paso.apoyo_id, nuevo);
      return true;
    }
  }
  return false;
}

// Mueve la mercancía. El estado ya quedó: si se va la conexión, lo que falte se sube solo al volver, como las ventas.
async function mover(paso) {
  ponerEtapa(paso, 'inventario');
  const plan = await inventario.preparar(
    OPERACIONES[paso.operacion].movimientos(traspasos.cargarApoyo(paso.apoyo_id), paso.datos),
    { usuarioId: paso.datos.usuario.id, permitirSinConexion: true }
  );
  try {
    db.transaction(() => {
      plan.aplicarLocal();
      ponerEtapa(paso, 'cierre');
    })();
  } catch (error) {
    await plan.revertir();
    throw error;
  }
}

// El apoyo vuelve a como estaba. false: ya cambió otra vez (la otra farmacia alcanzó a recibirlo o a cancelarlo).
async function regresar(paso) {
  const op = OPERACIONES[paso.operacion];
  const hecho = await traspasos.actualizar(
    'apoyos', paso.apoyo_id,
    { ...paso.datos.antes, estado: op.de, [op.por]: null, [op.fecha]: null },
    { estadoEsperado: op.a, siSigue: modoCentral() ? { [op.fecha]: paso.marca } : {} }
  );
  if (hecho) quitar(paso);
  return hecho;
}

async function cerrar(paso) {
  const op = OPERACIONES[paso.operacion];
  const apoyo = traspasos.cargarApoyo(paso.apoyo_id);
  try {
    await op.cerrar(apoyo, paso.datos);
  } catch (error) {
    if (!modoCentral() || error.sinConexion) throw error;
    console.error(`El apoyo folio ${apoyo.folio} quedó ${op.a}, pero no se pudo completar su pedido o lo recibido:`, error.message);
  }
  db.transaction(() => {
    bitacora.registrar({ usuario: paso.datos.usuario, ...op.aviso(apoyo, paso.datos) });
    if (paso.despues) ponerEtapa(paso, 'hecho');
    else quitar(paso);
  })();
}

// operacion: 'enviar', 'recibir' o 'cancelar'. cambios: otras columnas del apoyo que cambian con el estado (la nota, el
// motivo). datos: { recibidas: { renglón: piezas }, nota_recepcion }. Regresa false si el apoyo ya no estaba como se
// esperaba (otra computadora se adelantó).
function cambiar(operacion, apoyo, { usuario, cambios = {}, datos = {} }) {
  return unoPorUno(`apoyo:${apoyo.id}`, async () => {
    const op = OPERACIONES[operacion];
    if (op.antes) {
      // Si otra computadora ya lo cambió, no se toca lo que esa dejó anotado
      const actual = modoCentral() ? await comoEsta(apoyo.id) : db.prepare('SELECT estado FROM apoyos WHERE id = ?').get(apoyo.id);
      if (!actual || actual.estado !== op.de) return false;
      await op.antes(traspasos.cargarApoyo(apoyo.id) || apoyo);
    }
    const antes = Object.fromEntries(Object.keys(cambios).map((campo) => [campo, apoyo[campo]]));
    const paso = {
      apoyo_id: Number(apoyo.id), operacion, marca: new Date(horaCentral()).toISOString(),
      datos: { ...datos, antes, usuario: { id: usuario.id, sucursal_id: usuario.sucursal_id } },
    };
    if (!await tomar(paso, cambios)) return false;
    try {
      await mover(paso);
    } catch (error) {
      ponerEtapa(paso, 'regresar');
      // Si en este momento no se puede, se queda anotado y se regresa (o se termina) después
      await regresar(paso).catch((otro) => console.error('El apoyo no se pudo regresar a como estaba:', otro.message));
      throw error;
    }
    await cerrar(paso).catch((error) => {
      if (!modoCentral() || !error.sinConexion) throw error; // sin conexión, lo que falta se termina al volver
    });
    return true;
  });
}

// ---------- Terminar lo que se quedó a medias ----------
// El programa se cerró mientras se movía la mercancía (se fue la luz). Regresa los movimientos que seguro no se
// hicieron; si de algún producto no se sabe, se avisa para que lo cuenten.
async function sinMover(paso, apoyo, movimientos) {
  if (!movimientos.length) return [];
  const [{ sucursal_id: sucursalId, nota }] = movimientos;
  const desde = Date.parse(paso.marca);
  const { data: anotados } = await consultar(
    sb().from('movimientos_inventario').select('producto_id').eq('sucursal_id', sucursalId).eq('nota', nota)
      .gte('fecha', new Date(desde - 120000).toISOString()).limit(1000)
  );
  const hechos = new Set((anotados || []).map((m) => Number(m.producto_id)));
  const faltan = movimientos.filter((m) => !hechos.has(Number(m.producto_id)));
  if (!faltan.length) return [];
  // Lo que nadie ha tocado desde que cambió el estado, no se movió
  const tocados = new Set();
  for (let i = 0; i < faltan.length; i += 150) {
    const { data } = await consultar(
      sb().from('inventario').select('producto_id,updated_at').eq('sucursal_id', sucursalId).in('producto_id', faltan.slice(i, i + 150).map((m) => m.producto_id))
    );
    for (const f of data || []) if (Date.parse(f.updated_at) >= desde) tocados.add(Number(f.producto_id));
  }
  const dudosos = apoyo.renglones.filter((r) => tocados.has(Number(r.producto_id)));
  if (dudosos.length) {
    bitacora.registrar({
      usuario: paso.datos.usuario, sucursal_id: sucursalId, tipo: OPERACIONES[paso.operacion].aviso(apoyo, paso.datos).tipo, alerta: true,
      descripcion: `Folio ${apoyo.folio} de ${apoyo.origen} a ${apoyo.destino}: el programa se cerró mientras se movía su mercancía y no se sabe `
        + `si alcanzó a quedar en el inventario. Cuenta estos productos: ${dudosos.map((r) => r.descripcion).join(', ')}`,
      detalle: { apoyo_id: apoyo.id, folio: apoyo.folio, por_contar: dudosos.map((r) => ({ producto_id: r.producto_id, producto: r.descripcion })) },
    });
  }
  return faltan.filter((m) => !tocados.has(Number(m.producto_id)));
}

async function terminar(paso) {
  paso.despues = true;
  if (['estado', 'regresar'].includes(paso.etapa) && !await quedo(paso)) return quitar(paso); // no alcanzó a quedar, o ya se regresó
  if (paso.etapa === 'regresar' && await regresar(paso)) return undefined;
  if (!await traspasos.traerApoyos({ ids: [paso.apoyo_id] })) throw enDuda(paso.operacion);
  const apoyo = traspasos.cargarApoyo(paso.apoyo_id);
  if (!apoyo) return quitar(paso); // la central ya no lo tiene
  if (paso.etapa !== 'cierre') {
    const movimientos = OPERACIONES[paso.operacion].movimientos(apoyo, paso.datos);
    const faltan = paso.etapa === 'inventario' ? await sinMover(paso, apoyo, movimientos) : movimientos;
    // La mercancía ya salió o ya llegó, aunque la existencia no alcance. Va a la cola con la hora en que pasó: si
    // alguien contó esos productos después, no se mueven otra vez.
    const plan = await inventario.preparar(faltan.map((m) => ({ ...m, validar: false })), { usuarioId: paso.datos.usuario.id, momento: paso.marca });
    db.transaction(() => {
      plan.aplicarLocal();
      ponerEtapa(paso, 'cierre');
    })();
    inventario.sincronizarPendientes().catch((error) => console.error('Error al sincronizar inventario:', error.message));
  }
  return cerrar(paso);
}

// Termina lo que se quedó a medias (de un apoyo o de todos). Lanza si todavía no hay conexión.
async function terminarPendientes(apoyoId = null) {
  if (!modoCentral()) return;
  for (const { id, apoyo_id: apoyo } of sql.pendientes.all({ apoyo: apoyoId === null ? null : Number(apoyoId) })) {
    await unoPorUno(`apoyo:${apoyo}`, async () => {
      const fila = sql.leer.get(id); // mientras esperaba su turno pudo haberse terminado
      if (fila && fila.etapa !== 'hecho') await terminar({ ...fila, datos: JSON.parse(fila.datos) });
    });
  }
}

// Antes de cambiar un apoyo: que no tenga nada a medias. Si todavía no se sabe en qué quedó, lo dice.
async function alDia(apoyoId) {
  try {
    await terminarPendientes(apoyoId);
  } catch (error) {
    const sigue = sql.porSaberse.get(Number(apoyoId));
    if (sigue) throw error.sinConexion ? enDuda(sigue.operacion) : error;
    if (!error.sinConexion) console.error('No se pudo terminar un apoyo que se quedó a medias:', error.message);
  }
}

// Se cortó el internet al hacerlo y se terminó después: a quien lo intenta otra vez se le dice que ya quedó
function yaQuedo(operacion, apoyo) {
  const { a } = OPERACIONES[operacion];
  return [a, 'recibido'].includes(apoyo.estado) && Boolean(sql.hecho.get(apoyo.id, operacion));
}

let temporizador = null;

function iniciar() {
  if (!modoCentral() || temporizador) return;
  sql.limpiar.run();
  const revisar = async () => {
    if (!centralDisponible()) return; // mientras no conteste no hay nada que hacer
    try {
      await terminarPendientes();
    } catch (error) {
      if (!error.sinConexion) console.error('No se pudo terminar un apoyo que se quedó a medias:', error.message);
    }
  };
  setTimeout(revisar, Math.min(REVISION_MS, 3000)).unref?.();
  temporizador = setInterval(revisar, REVISION_MS);
  temporizador.unref?.();
}

module.exports = { cambiar, terminarPendientes, alDia, yaQuedo, pedidoTrasCancelar, resolverPedidoTrasCancelarApoyo, iniciar };
