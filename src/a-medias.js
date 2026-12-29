// Cobros, devoluciones y cancelaciones a medias. Si se va la luz (o se cierra el programa) justo mientras se guardan, al
// volver a abrirlo se deshacen como si no hubieran pasado: la caja nunca se queda con una venta que no se terminó de
// guardar (contaba en el corte, no se subía a la central y su inventario podía no haberse descontado), y lo que alcanzó a
// cambiar en la central se regresa.
//
// Cada operación anota su clave (ventas_en_curso) en la misma transacción en que guarda lo primero, manda sus cambios de
// inventario con esa clave (inventario.preparar({ enCurso })) y la borra en la misma transacción en que termina.
const crypto = require('crypto');
const db = require('./db');
const inventario = require('./inventario');
const cotizaciones = require('./cotizaciones');
const bitacora = require('./bitacora');
const { cobros: claves, esClave } = require('./operaciones');

const RUTA_COBRO = 'POST /api/ventas';

const sql = {
  empezar: db.prepare('INSERT INTO ventas_en_curso (clave, tipo, venta_id) VALUES (?, ?, ?)'),
  terminar: db.prepare('DELETE FROM ventas_en_curso WHERE clave = ?'),
  todas: db.prepare('SELECT * FROM ventas_en_curso ORDER BY rowid'),
  cobrando: db.prepare("SELECT 1 FROM ventas_en_curso WHERE venta_id = ? AND tipo = 'cobro'"),
  venta: db.prepare('SELECT * FROM ventas WHERE id = ?'),
  porClave: db.prepare('SELECT * FROM ventas WHERE operacion = ? AND devolucion_de IS NULL'),
};

const pesos = (n) => `$${(Math.round((Number(n) || 0) * 100) / 100).toFixed(2)}`;

// Dentro de la transacción que guarda lo primero de la operación. tipo: cobro, devolucion o cancelacion.
// Regresa la clave que va a inventario.preparar({ enCurso }).
function empezar(tipo, ventaId) {
  const clave = `${tipo}:${ventaId}:${crypto.randomUUID()}`;
  sql.empezar.run(clave, tipo, Number(ventaId));
  return clave;
}

// En la transacción con que termina la operación (o ya que se deshizo, si falló)
function terminar(clave) {
  if (clave) sql.terminar.run(clave);
}

// Una venta que no se pudo terminar se borra como si no hubiera pasado: si cobraba un préstamo, el préstamo vuelve a
// quedar pendiente (y se sube otra vez, para que la central tampoco lo vea cobrado); si era a crédito, el saldo del
// cliente se vuelve a subir (pudo haber subido con ella).
function borrarVenta(ventaId) {
  db.transaction(() => {
    const venta = sql.venta.get(ventaId);
    const cobros = db
      .prepare("SELECT prestamo_id, detalle_id, cantidad FROM prestamo_movimientos WHERE venta_id = ? AND tipo = 'cobro' AND anulado = 0")
      .all(ventaId);
    for (const c of cobros) db.prepare('UPDATE prestamo_detalle SET cobrado = MAX(0, cobrado - ?) WHERE id = ?').run(c.cantidad, c.detalle_id);
    db.prepare("DELETE FROM prestamo_movimientos WHERE venta_id = ? AND tipo = 'cobro'").run(ventaId);
    for (const id of new Set(cobros.map((c) => c.prestamo_id))) db.prepare('UPDATE prestamos SET subir = 1 WHERE id = ?').run(id);
    db.prepare('DELETE FROM venta_detalle WHERE venta_id = ?').run(ventaId);
    db.prepare('DELETE FROM ventas WHERE id = ?').run(ventaId);
    if (venta?.cliente_id) db.prepare('UPDATE clientes SET subir = 1 WHERE id = ?').run(venta.cliente_id);
  })();
}

// Lo que se deshizo al arrancar, para avisarle a la caja de esa farmacia (una vez)
const avisos = [];

function deshacer(op) {
  inventario.recuperarEnCurso(op.clave);
  const venta = sql.venta.get(op.venta_id);
  if (!venta) return null; // ya se había borrado al fallar; solo faltaba regresar lo de la central
  const hora = String(venta.fecha || '').slice(11, 16);
  let descripcion;
  let texto;
  if (op.tipo === 'cancelacion') {
    db.prepare("UPDATE ventas SET cancelada = 0, cancelada_por = NULL, cancelada_fecha = NULL, motivo_cancelacion = '' WHERE id = ?")
      .run(venta.id);
    descripcion = `No se terminó de cancelar la venta folio ${venta.folio} (${pesos(venta.total)}): el programa se cerró a la mitad. `
      + 'La venta sigue como estaba; si había que cancelarla, se cancela otra vez.';
    texto = `La cancelación de la venta folio ${venta.folio} (${pesos(venta.total)}) no alcanzó a guardarse cuando se cerró el programa: `
      + 'la venta sigue como estaba. Si había que cancelarla, cancélala otra vez.';
  } else if (op.tipo === 'devolucion') {
    const original = venta.devolucion_de ? sql.venta.get(venta.devolucion_de) : null;
    borrarVenta(venta.id);
    descripcion = `No se terminó de guardar la devolución de ${pesos(-venta.total)} de la venta folio ${original ? original.folio : '?'}: `
      + 'el programa se cerró a la mitad y se deshizo. Si se devolvió el dinero, hay que registrarla otra vez.';
    texto = `La devolución de ${pesos(-venta.total)} de la venta folio ${original ? original.folio : '?'} no alcanzó a guardarse cuando se `
      + 'cerró el programa y se deshizo. Si ya se le devolvió al cliente, regístrala otra vez.';
  } else {
    borrarVenta(venta.id);
    if (venta.operacion) claves.anular(venta.operacion, { deshecha: true, folio: venta.folio, total: venta.total });
    // Sin folio: el de una venta que se deshace lo vuelve a usar la siguiente
    descripcion = `No se terminó de guardar un cobro de ${pesos(venta.total)} (${venta.forma_pago})${hora ? ` de las ${hora}` : ''}: `
      + 'el programa se cerró mientras se cobraba y se deshizo. Si el cliente pagó, se cobra otra vez.';
    texto = `El cobro de ${pesos(venta.total)}${hora ? ` de las ${hora}` : ''} no alcanzó a guardarse cuando se cerró el programa y se deshizo. `
      + 'Si el cliente ya pagó, vuelve a cobrarlo.';
  }
  bitacora.registrar({
    usuario: venta.usuario_id ? { id: venta.usuario_id, sucursal_id: venta.sucursal_id } : null,
    sucursal_id: venta.sucursal_id,
    tipo: 'a_medias',
    descripcion,
    detalle: { operacion: op.tipo, venta_id: venta.id, folio: venta.folio, total: venta.total, fecha: venta.fecha },
    alerta: true,
  });
  return { sucursal_id: venta.sucursal_id, clave: op.tipo === 'cobro' ? venta.operacion : null, tipo: op.tipo, folio: venta.folio, total: venta.total, texto };
}

// Lo que contesta el cobro (para quien lo repita con la misma clave)
function respuestaDe(venta) {
  return {
    ok: true, ventaId: venta.id, folio: venta.folio, total: venta.total, cambio: venta.cambio,
    inventarioPendiente: false, inventarioSincronizado: true, avisoSincronizacion: null, cotizacion: null,
  };
}

// Cobros que se cerraron a la mitad sin respuesta: si la venta quedó, la clave contesta esa venta; si no se guardó nada,
// se olvida (se puede volver a cobrar con la misma clave)
function resolverCobrosInciertos() {
  for (const clave of claves.inciertas(RUTA_COBRO)) {
    const venta = sql.porClave.get(clave);
    if (venta) claves.hecha(clave, respuestaDe(venta));
    else claves.olvidar(clave);
  }
}

// Al arrancar el servidor, antes de atender a nadie
function recuperar() {
  let deshechas = 0;
  for (const op of sql.todas.all()) {
    try {
      const aviso = db.transaction(() => {
        const hecho = deshacer(op);
        terminar(op.clave);
        return hecho;
      })();
      if (aviso) {
        avisos.push(aviso);
        deshechas += 1;
      }
    } catch (error) {
      console.error('No se pudo deshacer lo que se quedó a medias:', op.clave, error.message);
    }
  }
  // Lo que una operación ya había deshecho aquí pero no alcanzó a regresar en la central
  for (const operacion of inventario.operacionesEnCurso()) {
    try {
      db.transaction(() => inventario.recuperarEnCurso(operacion))();
    } catch (error) {
      console.error('No se pudo regresar lo que se quedó a medias en la central:', operacion, error.message);
    }
  }
  // Las cotizaciones de los cobros que no terminaron quedan otra vez por cobrar
  const cotizacionesSueltas = cotizaciones.soltarLasEnCurso();
  try {
    resolverCobrosInciertos();
  } catch (error) {
    console.error('No se pudieron revisar los cobros que se quedaron sin respuesta:', error.message);
  }
  if (deshechas) console.log(`Se deshicieron ${deshechas} operación(es) que se quedaron a medias al cerrarse el programa`);
  return { deshechas, cotizaciones: cotizacionesSueltas };
}

// La caja, al abrir el programa, pregunta por las claves de sus tickets sin cobrar: cuáles ya se habían cobrado (se
// quitan) y cuáles se deshicieron al arrancar (siguen abiertos). otras: lo que se deshizo en esta farmacia y no venía en
// sus tickets.
function revisarClaves(lista, sucursalId) {
  const cobradas = [];
  const deshechas = [];
  const pedidas = [...new Set((Array.isArray(lista) ? lista : []).filter(esClave))].slice(0, 100);
  for (const clave of pedidas) {
    const venta = sql.porClave.get(clave);
    if (venta && Number(venta.sucursal_id) === Number(sucursalId) && !sql.cobrando.get(venta.id)) {
      cobradas.push({ clave, venta_id: venta.id, folio: venta.folio, total: venta.total, fecha: venta.fecha });
      continue;
    }
    const previa = claves.leer(clave);
    if (previa?.estado === 'anulada' && previa.respuesta?.deshecha) {
      deshechas.push({ clave, folio: previa.respuesta.folio, total: previa.respuesta.total });
    }
  }
  const otras = [];
  for (let i = 0; i < avisos.length;) {
    const a = avisos[i];
    if (Number(a.sucursal_id) !== Number(sucursalId)) {
      i += 1;
      continue;
    }
    avisos.splice(i, 1);
    if (!a.clave || !deshechas.some((d) => d.clave === a.clave)) otras.push({ tipo: a.tipo, folio: a.folio, total: a.total, texto: a.texto });
  }
  return { cobradas, deshechas, otras };
}

module.exports = { empezar, terminar, borrarVenta, recuperar, revisarClaves };
