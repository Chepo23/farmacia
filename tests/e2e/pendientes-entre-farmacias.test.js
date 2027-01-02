'use strict';
// Lo que una farmacia le pide a otra se junta en una lista de pendientes: la que surte arma el apoyo con lo pendiente (de
// un pedido o de todos), manda lo que hay, y lo que no hay, lo que decidió no mandar o lo que no llegó sigue pendiente para
// el siguiente apoyo. La central también le puede pedir a una sucursal. Con la central falsa (nunca el Supabase real) y,
// al final, en una sola computadora sin Supabase.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, escenarioLocal, entrar } = require('../helpers/escenario');
const { crearNube } = require('../helpers/nube');

const [CENTRAL, NORTE, SUR] = [1, 2, 3];
const [PARACETAMOL, VITAMINA, JERINGA, GASAS] = [101, 102, 103, 104];
// id, nombre, existencia en la central, en Norte y en Sur
const PRODUCTOS = [
  [PARACETAMOL, 'Paracetamol 500 mg', 20, 0, 5],
  [VITAMINA, 'Vitamina C 1 g', 4, 0, 10],
  [JERINGA, 'Jeringa 3 ml', 0, 0, 3],
  [GASAS, 'Gasas estériles', 50, 0, 0],
];
const codigo = (id) => `7501000000${id}`;
const porProducto = (renglones, campo = 'cantidad') => Object.fromEntries(renglones.map((r) => [r.producto_id, r[campo]]));

// Arma y manda un pedido (a la central, o a la farmacia que se diga)
async function pedir(sesion, renglones, { surtidor = null } = {}) {
  const borrador = await sesion.post('/api/pedidos', surtidor ? { surtidor_id: surtidor } : {});
  assert.equal(borrador.status, 200, JSON.stringify(borrador.body));
  for (const [producto_id, cantidad] of renglones) {
    const r = await sesion.post(`/api/pedidos/${borrador.body.id}/renglones`, { producto_id, cantidad });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  const enviado = await sesion.post(`/api/pedidos/${borrador.body.id}/enviar`, {});
  assert.equal(enviado.status, 200, JSON.stringify(enviado.body));
  return enviado.body;
}

test('lo pendiente entre farmacias (con la central)', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral();
  t.after(cerrarTodo);
  const { db } = central;
  for (const [id, nombre, ...existencias] of PRODUCTOS) {
    db.prepare('INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta) VALUES (?, ?, ?, 10, 20)').run(id, codigo(id), nombre);
    existencias.forEach((existencia, i) => {
      db.prepare('INSERT INTO inventario (producto_id, sucursal_id, existencia) VALUES (?, ?, ?)').run(id, i + 1, existencia);
    });
  }
  const admin = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });
  const norte = await entrar(servidores.norte.base, 'cajero2', '1234', { caja: false });
  const sur = await entrar(servidores.sur.base, 'cajero3', '1234', { caja: false });

  const hay = (producto, sucursal) => db.prepare('SELECT existencia FROM inventario WHERE producto_id = ? AND sucursal_id = ?').get(producto, sucursal).existencia;
  const estado = (pedido) => db.prepare('SELECT estado FROM pedidos WHERE id = ?').get(pedido.id).estado;
  const surtidas = (pedido) => Object.fromEntries(db.prepare('SELECT producto_id, cantidad_surtida FROM pedido_detalle WHERE pedido_id = ?')
    .all(pedido.id).map((r) => [r.producto_id, r.cantidad_surtida]));
  const porSurtir = async (sesion) => (await sesion.get('/api/apoyos/pendientes')).body.pedidos_por_surtir;
  const armar = async (cuerpo, sesion = admin) => {
    const r = await sesion.post('/api/apoyos', cuerpo);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const enviar = async (apoyo, cuerpo = {}, sesion = admin) => {
    const r = await sesion.post(`/api/apoyos/${apoyo.id}/enviar`, cuerpo);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const cantidadA = async (apoyo, productoId, cantidad) => {
    const renglon = apoyo.renglones.find((r) => r.producto_id === productoId);
    const r = await admin.put(`/api/apoyos/${apoyo.id}/renglones/${renglon.id}`, { cantidad });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };

  let pedidoA;
  let pedidoB;
  let apoyo1;
  await t.test('dos pedidos de una farmacia salen en un solo apoyo y los dos quedan surtidos', async () => {
    pedidoA = await pedir(norte, [[PARACETAMOL, 2]]);
    pedidoB = await pedir(norte, [[GASAS, 3], [PARACETAMOL, 1]]);
    assert.notEqual(pedidoA.id, pedidoB.id, 'después de mandar uno, se arma otro');
    assert.equal(pedidoA.surtidor, 'Farmacia Central');
    assert.equal(await porSurtir(admin), 2);

    const borrador = await armar({ destino_id: NORTE, pendientes: true });
    assert.deepEqual(porProducto(borrador.renglones), { [PARACETAMOL]: 3, [GASAS]: 3 }, 'lo de los dos pedidos junto');
    assert.equal(borrador.carga.agregados, 2);
    assert.deepEqual(borrador.pendiente_fuera, []);

    // Escanear lo que ya venía de los pedidos no lo manda dos veces
    const escaneo = await admin.post(`/api/apoyos/${borrador.id}/renglones`, { codigo_barras: codigo(PARACETAMOL), cantidad: 1 });
    assert.equal(escaneo.status, 200, JSON.stringify(escaneo.body));
    assert.equal(porProducto(escaneo.body.renglones)[PARACETAMOL], 3);
    assert.equal(escaneo.body.agregado, null);
    assert.equal(escaneo.body.no_agregado?.cantidad, 1, JSON.stringify(escaneo.body.no_agregado));
    assert.match(escaneo.body.no_agregado.motivo, /ya va todo lo que Sucursal Norte tiene pendiente \(3\)/);

    // Cargar lo pendiente otra vez no duplica nada
    const otraVez = await armar({ destino_id: NORTE, pendientes: true });
    assert.equal(otraVez.id, borrador.id);
    assert.deepEqual(porProducto(otraVez.renglones), { [PARACETAMOL]: 3, [GASAS]: 3 });
    assert.equal(otraVez.carga.agregados, 0);

    apoyo1 = await enviar(borrador);
    assert.equal(apoyo1.estado, 'enviado');
    assert.deepEqual(apoyo1.quedan_pendientes, []);
    assert.deepEqual(apoyo1.pedidos_surtidos.map((p) => [p.folio, p.piezas]), [[pedidoA.folio, 2], [pedidoB.folio, 4]]);
    assert.equal(estado(pedidoA), 'surtido');
    assert.equal(estado(pedidoB), 'surtido', 'antes este se quedaba esperando y se podía mandar dos veces');
    assert.equal(await porSurtir(admin), 0);
    assert.equal(hay(PARACETAMOL, CENTRAL), 17);
  });

  await t.test('lo que no llegó vuelve a quedar pendiente (recibiendo en la computadora)', async () => {
    const detalle = (await norte.get(`/api/apoyos/${apoyo1.id}`)).body;
    const renglon = detalle.renglones.find((r) => r.producto_id === PARACETAMOL);
    const r = await norte.post(`/api/apoyos/${apoyo1.id}/recibir`, {
      renglones: [{ id: renglon.id, cantidad_recibida: 2 }],
      nota_recepcion: 'Revisado en la computadora: faltaron 1 Paracetamol 500 mg',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.faltantes, 1);
    assert.equal(hay(PARACETAMOL, NORTE), 2);
    // Lo que sí llegó es del pedido más viejo
    assert.equal(estado(pedidoA), 'surtido');
    assert.equal(estado(pedidoB), 'enviado');
    assert.deepEqual(surtidas(pedidoB), { [GASAS]: 3, [PARACETAMOL]: 0 });
    assert.equal(await porSurtir(admin), 1);
    const enLaLista = (await norte.get('/api/pedidos')).body.find((p) => p.id === pedidoB.id);
    assert.equal(enLaLista.piezas_pendientes, 1);
    assert.equal(enLaLista.renglones_pendientes, 1);
  });

  let pedidoC;
  let apoyo3;
  await t.test('lo que no hay se queda pendiente y la central elige cuánto manda', async () => {
    pedidoC = await pedir(norte, [[VITAMINA, 10], [JERINGA, 2], [GASAS, 5]]);
    const borrador = await armar({ destino_id: NORTE, pedido_id: pedidoC.id });
    assert.deepEqual(porProducto(borrador.renglones), { [VITAMINA]: 4, [GASAS]: 5 }, 'de cada producto lo que pidió, hasta lo que hay');
    assert.deepEqual(borrador.carga.sin_existencia.map((p) => p.producto_id), [JERINGA]);
    assert.deepEqual(borrador.carga.incompletos.map((p) => [p.producto_id, p.pendiente, p.va]), [[VITAMINA, 10, 4]]);
    assert.deepEqual(borrador.pendiente_fuera.map((p) => [p.producto_id, p.pendiente, p.existencia_origen]), [[PARACETAMOL, 1, 17], [JERINGA, 2, 0]]);
    assert.deepEqual(porProducto(borrador.renglones, 'pendiente'), { [VITAMINA]: 10, [GASAS]: 5 });

    const conTres = await cantidadA(borrador, GASAS, 3);
    const apoyo2 = await enviar(conTres);
    assert.deepEqual(porProducto(apoyo2.quedan_pendientes, 'pendiente'), { [PARACETAMOL]: 1, [VITAMINA]: 6, [JERINGA]: 2, [GASAS]: 2 });
    assert.equal(estado(pedidoC), 'enviado');
    assert.deepEqual(surtidas(pedidoC), { [VITAMINA]: 4, [JERINGA]: 0, [GASAS]: 3 });

    // Llegó mercancía a la central: el siguiente apoyo lleva lo que quedó pendiente de los dos pedidos
    db.prepare('UPDATE inventario SET existencia = 5 WHERE producto_id = ? AND sucursal_id = ?').run(JERINGA, CENTRAL);
    const siguiente = await armar({ destino_id: NORTE, pendientes: true });
    assert.notEqual(siguiente.id, apoyo2.id);
    assert.deepEqual(porProducto(siguiente.renglones), { [PARACETAMOL]: 1, [JERINGA]: 2, [GASAS]: 2 });
    assert.deepEqual(siguiente.carga.sin_existencia.map((p) => p.producto_id), [VITAMINA]);
    apoyo3 = await enviar(siguiente);
    assert.deepEqual(porProducto(apoyo3.quedan_pendientes, 'pendiente'), { [VITAMINA]: 6 });
    assert.equal(estado(pedidoB), 'surtido');

    // La vitamina no va a llegar pronto: la central la da de baja y el pedido queda surtido con lo que se mandó
    const baja = await admin.post('/api/pedidos/pendientes/baja', { sucursal_id: NORTE, producto_id: VITAMINA });
    assert.equal(baja.status, 200, JSON.stringify(baja.body));
    assert.equal(estado(pedidoC), 'surtido');
    assert.deepEqual(surtidas(pedidoC), { [VITAMINA]: 4, [JERINGA]: 2, [GASAS]: 5 });
    assert.equal(db.prepare('SELECT cantidad FROM pedido_detalle WHERE pedido_id = ? AND producto_id = ?').get(pedidoC.id, VITAMINA).cantidad, 4);
    assert.match(db.prepare('SELECT nota FROM pedidos WHERE id = ?').get(pedidoC.id).nota, /Sin surtir: Vitamina C 1 g \(6\), lo dio de baja Administrador/);
    assert.equal(await porSurtir(admin), 0);
    assert.equal((await admin.post('/api/pedidos/pendientes/baja', { sucursal_id: NORTE, producto_id: VITAMINA })).status, 400, 'ya no está pendiente');
  });

  await t.test('lo que no llegó vuelve a quedar pendiente (recibiendo con el celular)', async () => {
    const nube = await crearNube(central);
    const celular = await nube.vincular(2);
    const detalle = await nube.pedir('GET', `/api/apoyos/${apoyo3.id}`, { token: celular });
    assert.equal(detalle.status, 200, JSON.stringify(detalle.body));
    const renglones = detalle.body.renglones.map((r) => ({ id: r.id, cantidad_recibida: r.producto_id === JERINGA ? 1 : r.cantidad }));
    const r = await nube.pedir('POST', `/api/apoyos/${apoyo3.id}/recibir`, {
      token: celular, cuerpo: { renglones, nota_recepcion: 'Revisado con el celular: faltaron 1 Jeringa 3 ml' },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(estado(pedidoC), 'surtido', 'el celular no toca los pedidos');
    // La siguiente vez que una computadora ve los pedidos, la jeringa que faltó vuelve a quedar pendiente
    const enLaLista = (await admin.get('/api/pedidos')).body.find((p) => p.id === pedidoC.id);
    assert.equal(estado(pedidoC), 'enviado');
    assert.equal(enLaLista.piezas_pendientes, 1);
    assert.equal(await porSurtir(admin), 1);
  });

  let pedidoE;
  await t.test('al cancelar un apoyo, su pedido se cancela y lo de los otros pedidos vuelve a quedar pendiente', async () => {
    const pedidoD = await pedir(norte, [[GASAS, 2]]);
    pedidoE = await pedir(norte, [[GASAS, 1]]);
    const borrador = await armar({ destino_id: NORTE, pedido_id: pedidoD.id });
    assert.deepEqual(porProducto(borrador.renglones), { [GASAS]: 2 }, 'solo lo de ese pedido');
    const apoyo = await enviar(await cantidadA(borrador, GASAS, 3));
    assert.deepEqual(apoyo.pedidos_surtidos.map((p) => [p.folio, p.piezas]), [[pedidoD.folio, 2], [pedidoE.folio, 1]]);
    assert.equal(estado(pedidoD), 'surtido');
    assert.equal(estado(pedidoE), 'surtido');

    const antes = hay(GASAS, CENTRAL);
    const r = await norte.post(`/api/apoyos/${apoyo.id}/cancelar`, { motivo: 'venía mal empacado' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(hay(GASAS, CENTRAL), antes + 3);
    assert.equal(estado(pedidoD), 'cancelado', 'el pedido desde el que se armó se cancela con él');
    assert.equal(estado(pedidoE), 'enviado', 'lo del otro pedido vuelve a quedar pendiente');
    assert.deepEqual(surtidas(pedidoE), { [GASAS]: 0 });
  });

  await t.test('quien pidió puede dejar de esperar lo que falta', async () => {
    const pedidoF = await pedir(norte, [[PARACETAMOL, 4], [GASAS, 2]]);
    const borrador = await armar({ destino_id: NORTE, pedido_id: pedidoF.id });
    await enviar(await cantidadA(borrador, PARACETAMOL, 1));
    assert.equal(estado(pedidoF), 'enviado');
    assert.deepEqual(surtidas(pedidoF), { [PARACETAMOL]: 1, [GASAS]: 2 }, 'primero el pedido desde el que se armó');
    assert.deepEqual(surtidas(pedidoE), { [GASAS]: 0 });

    const detalle = (await norte.get(`/api/pedidos/${pedidoF.id}`)).body;
    const renglon = detalle.renglones.find((r) => r.producto_id === PARACETAMOL);
    assert.equal(renglon.pendiente, 3);
    const menos = await norte.put(`/api/pedidos/${pedidoF.id}/renglones/${renglon.id}`, { cantidad: 0.5 });
    assert.equal(menos.status, 400);
    assert.match(menos.body.error, /ya se mandaron 1/);
    const yaNo = await norte.del(`/api/pedidos/${pedidoF.id}/renglones/${renglon.id}`);
    assert.equal(yaNo.status, 200, JSON.stringify(yaNo.body));
    assert.equal(yaNo.body.estado, 'surtido', 'ya no espera nada');
    assert.equal(yaNo.body.renglones.find((r) => r.producto_id === PARACETAMOL).cantidad, 1);

    // Cancelar un pedido al que ya le llegó algo lo cierra con eso
    const pedidoG = await pedir(norte, [[PARACETAMOL, 3], [VITAMINA, 2]]);
    const otro = await armar({ destino_id: NORTE, pedido_id: pedidoG.id });
    assert.deepEqual(porProducto(otro.renglones), { [PARACETAMOL]: 3 });
    await enviar(await cantidadA(otro, PARACETAMOL, 1));
    const cerrado = await norte.post(`/api/pedidos/${pedidoG.id}/cancelar`, {});
    assert.equal(cerrado.status, 200, JSON.stringify(cerrado.body));
    assert.equal(cerrado.body.estado, 'surtido');
    assert.equal(cerrado.body.cerrado, true);
    assert.deepEqual(Object.fromEntries(db.prepare('SELECT producto_id, cantidad FROM pedido_detalle WHERE pedido_id = ?')
      .all(pedidoG.id).map((r) => [r.producto_id, r.cantidad])), { [PARACETAMOL]: 1 });
    // Y sin nada surtido se cancela
    assert.equal((await norte.post(`/api/pedidos/${pedidoE.id}/cancelar`, {})).body.estado, 'cancelado');
  });

  await t.test('se puede mandar solo lo que hay', async () => {
    const borrador = await armar({ destino_id: SUR });
    for (const [producto_id, cantidad] of [[VITAMINA, 2], [JERINGA, 5], [PARACETAMOL, 1]]) {
      const r = await admin.post(`/api/apoyos/${borrador.id}/renglones`, { producto_id, cantidad });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.no_agregado, null, 'Sur no tiene nada pendiente: se agrega como siempre');
    }
    const sinAjustar = await admin.post(`/api/apoyos/${borrador.id}/enviar`, {});
    assert.equal(sinAjustar.status, 400);
    assert.deepEqual(sinAjustar.body.sin_existencia.map((r) => [r.descripcion, r.cantidad, r.existencia]), [['Vitamina C 1 g', 2, 0], ['Jeringa 3 ml', 5, 3]]);
    const ajustado = await enviar(borrador, { ajustar: true });
    assert.deepEqual(porProducto(ajustado.renglones), { [JERINGA]: 3, [PARACETAMOL]: 1 });
    assert.equal(hay(JERINGA, CENTRAL), 0);
  });

  await t.test('la central le pide a una sucursal y esa se lo manda', async () => {
    const sinDecir = await admin.post('/api/pedidos', {});
    assert.equal(sinDecir.status, 400);
    assert.match(sinDecir.body.error, /Elige a qué farmacia/);
    const pedido = await pedir(admin, [[VITAMINA, 3]], { surtidor: SUR });
    assert.equal(pedido.surtidor, 'Sucursal Sur');
    assert.equal(pedido.renglones[0].existencia_surtidor, 10);
    assert.equal(await porSurtir(sur), 1);
    assert.equal(await porSurtir(norte), 0);
    assert.ok(!(await norte.get('/api/pedidos')).body.some((p) => p.id === pedido.id), 'Norte no lo ve');
    assert.equal((await norte.get(`/api/pedidos/${pedido.id}`)).status, 403);
    const enSur = (await sur.get('/api/pedidos')).body.find((p) => p.id === pedido.id);
    assert.equal(enSur.mio, 0);
    assert.equal(enSur.sucursal, 'Farmacia Central');
    const ajeno = await norte.post('/api/apoyos', { destino_id: CENTRAL, pedido_id: pedido.id });
    assert.equal(ajeno.status, 400);
    assert.match(ajeno.body.error, /otra farmacia/);

    const apoyo = await armar({ destino_id: CENTRAL, pedido_id: pedido.id }, sur);
    assert.deepEqual(porProducto(apoyo.renglones), { [VITAMINA]: 3 });
    await enviar(apoyo, {}, sur);
    assert.equal(estado(pedido), 'surtido');
    assert.equal(await porSurtir(sur), 0);
    const recibido = await admin.post(`/api/apoyos/${apoyo.id}/recibir`, {});
    assert.equal(recibido.status, 200, JSON.stringify(recibido.body));
    assert.equal(hay(VITAMINA, CENTRAL), 3);
    assert.equal(hay(VITAMINA, SUR), 7);
    assert.equal(estado(pedido), 'surtido');
  });

  await t.test('las sugerencias descuentan lo que ya se pidió y lo que viene en camino', async () => {
    const vitamina = (await norte.get('/api/pedidos/sugerencias')).body.find((f) => f.producto_id === VITAMINA);
    assert.equal(vitamina?.existencia, 0);
    assert.equal(vitamina.en_camino, 4, 'el apoyo que Norte no ha recibido');
    assert.equal(vitamina.cantidad_sugerida, 0);
    // Lo que ya está en el pedido que se arma tampoco se vuelve a sugerir
    const borrador = await sur.post('/api/pedidos', {});
    assert.equal(borrador.status, 200, JSON.stringify(borrador.body));
    assert.equal((await sur.post(`/api/pedidos/${borrador.body.id}/renglones`, { producto_id: GASAS, cantidad: 2 })).status, 200);
    const gasas = (await sur.get('/api/pedidos/sugerencias')).body.find((f) => f.producto_id === GASAS);
    assert.equal(gasas?.ya_pedido, 2);
    assert.equal(gasas.cantidad_sugerida, 0);
  });
});

test('lo pendiente entre farmacias sin Supabase (una sola computadora)', async (t) => {
  const { servidor, cerrarTodo } = await escenarioLocal();
  t.after(cerrarTodo);
  const admin = await entrar(servidor.base, 'admin', 'admin', { caja: false });
  const usuario = await admin.post('/api/admin/usuarios', { nombre: 'Cajero Dos', usuario: 'cajero2', password: '1234', rol: 'cajero', sucursal_id: 2 });
  assert.equal(usuario.status, 200, JSON.stringify(usuario.body));
  const norte = await entrar(servidor.base, 'cajero2', '1234', { caja: false });
  const alta = await admin.post('/api/productos', {
    codigo_barras: '7502000000027', descripcion: 'Ibuprofeno 400 mg', precio_costo: 10, precio_venta: 20, existencia_inicial: 10,
  });
  assert.equal(alta.status, 200, JSON.stringify(alta.body));
  const id = alta.body.id;
  const a = await pedir(norte, [[id, 2]]);
  const b = await pedir(norte, [[id, 1]]);
  const estados = async () => Object.fromEntries((await norte.get('/api/pedidos')).body.map((p) => [p.id, p.estado]));

  const borrador = await admin.post('/api/apoyos', { destino_id: 2, pendientes: true });
  assert.equal(borrador.status, 200, JSON.stringify(borrador.body));
  assert.deepEqual(porProducto(borrador.body.renglones), { [id]: 3 });
  const escaneo = await admin.post(`/api/apoyos/${borrador.body.id}/renglones`, { codigo_barras: '7502000000027' });
  assert.equal(porProducto(escaneo.body.renglones)[id], 3, 'escanear lo que ya venía no lo duplica');
  const enviado = await admin.post(`/api/apoyos/${borrador.body.id}/enviar`, {});
  assert.equal(enviado.status, 200, JSON.stringify(enviado.body));
  assert.deepEqual(await estados(), { [a.id]: 'surtido', [b.id]: 'surtido' });

  const recibido = await norte.post(`/api/apoyos/${borrador.body.id}/recibir`, { renglones: [{ id: enviado.body.renglones[0].id, cantidad_recibida: 2 }] });
  assert.equal(recibido.status, 200, JSON.stringify(recibido.body));
  assert.deepEqual(await estados(), { [a.id]: 'surtido', [b.id]: 'enviado' }, 'la pieza que faltó vuelve a quedar pendiente');
});

// Si se abre esta versión antes de actualizar la central (columna surtidor_id y tabla pedido_surtido), se dice claro qué
// falta y el apoyo no sale: no se mueve existencia ni queda nada enviado a medias.
test('una central sin actualizar para esta versión lo dice claro y no manda nada', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({
    computadoras: ['central', 'norte'], centralOpciones: { sinTablas: ['pedido_surtido'] },
  });
  t.after(cerrarTodo);
  const { db } = central;
  db.prepare('INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta) VALUES (?, ?, ?, 10, 20)')
    .run(PARACETAMOL, codigo(PARACETAMOL), 'Paracetamol 500 mg');
  db.prepare('INSERT INTO inventario (producto_id, sucursal_id, existencia) VALUES (?, 1, 20), (?, 2, 0)').run(PARACETAMOL, PARACETAMOL);
  const admin = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });

  let respuesta = await admin.post('/api/apoyos', { destino_id: NORTE });
  if (respuesta.status === 200) {
    const id = respuesta.body.id;
    respuesta = await admin.post(`/api/apoyos/${id}/renglones`, { producto_id: PARACETAMOL, cantidad: 2 });
    if (respuesta.status === 200) respuesta = await admin.post(`/api/apoyos/${id}/enviar`, {});
  }
  assert.notEqual(respuesta.status, 200, 'sin la actualización de la central el apoyo no sale');
  assert.match(String(respuesta.body.error), /Falta actualizar la base central para los pedidos y apoyos/, JSON.stringify(respuesta.body));
  assert.equal(db.prepare('SELECT existencia FROM inventario WHERE producto_id = ? AND sucursal_id = 1').get(PARACETAMOL).existencia, 20,
    'no salió nada de la central');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM apoyos WHERE estado <> 'borrador'").get().n, 0, 'ningún apoyo quedó enviado');
});
