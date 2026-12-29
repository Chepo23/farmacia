'use strict';
// Cuenta de jefe, movimientos como en Eleventa, registro de cambios, inventario de las sucursales y el
// inventario: la lista de cada farmacia (la arma el jefe), el inventario de cada semana (abierto de lunes a
// domingo; si no se termina, se cierra solo con lo que se contó), el inventario completo, todo a ciegas con
// recuento y motivo, y lo que se quedó por autorizar con la versión anterior.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar, abrirCaja } = require('../helpers/escenario');
const { crearNube } = require('../helpers/nube');
const { lunesDe, sumarDias } = require('../../supabase/functions/movil/recomendaciones.mjs');

const esperar = (ms) => new Promise((listo) => setTimeout(listo, ms));
const stock = (central, productoId, sucursalId) =>
  central.db.prepare('SELECT existencia FROM inventario WHERE producto_id = ? AND sucursal_id = ?').get(productoId, sucursalId)?.existencia;
// El lunes de esta semana en la zona de esta computadora (la misma que usan los servidores de la prueba)
const LUNES = lunesDe(new Date().toLocaleDateString('en-CA'));
const DOMINGO = sumarDias(LUNES, 6);

// Lo que se registra en otra computadora llega a la central unos segundos después
async function esperarCambios(caja, condicion, ruta = '/api/bitacora') {
  let ultimo = null;
  for (let i = 0; i < 60; i += 1) {
    ultimo = await caja.get(ruta);
    if (ultimo.status === 200 && condicion(ultimo.body.cambios)) return ultimo.body.cambios;
    await esperar(250);
  }
  throw new Error(`No llegaron los cambios esperados: ${JSON.stringify(ultimo && ultimo.body)}`);
}

test('jefe: cuenta, movimientos, cambios e inventario de la semana', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central', 'norte'] });
  t.after(cerrarTodo);
  const admin = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });
  const norte = await entrar(servidores.norte.base, 'cajero2', '1234');
  let jefa;
  let laura;
  let paracetamol;
  let ibuprofeno;
  let vitamina;

  await t.test('el administrador crea la primera cuenta de jefe; después solo un jefe la toca', async () => {
    const r = await admin.post('/api/admin/usuarios', { nombre: 'Laura Jefa', usuario: 'laura', password: 'jefa1234', rol: 'jefe', sucursal_id: 2 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    laura = Number(r.body.id);
    assert.deepEqual(
      { ...central.db.prepare('SELECT rol, jefe, sucursal_id FROM usuarios_central WHERE usuario = ?').get('laura') },
      { rol: 'admin', jefe: 1, sucursal_id: 1 },
      'el jefe siempre queda en la central'
    );
    jefa = await entrar(servidores.central.base, 'laura', 'jefa1234', { caja: false });
    assert.equal((await jefa.get('/api/auth/yo')).body.jefe, 1);
    assert.equal((await admin.get('/api/auth/yo')).body.jefe, 0);

    const otro = await admin.post('/api/admin/usuarios', { nombre: 'Otro', usuario: 'otrojefe', password: '1234', rol: 'jefe', sucursal_id: 1 });
    assert.equal(otro.status, 403, 'ya hay un jefe: solo un jefe crea otro');
    const cambio = await admin.put(`/api/admin/usuarios/${laura}`, { nombre: 'Laura', usuario: 'laura', password: 'nueva', rol: 'jefe', sucursal_id: 1 });
    assert.equal(cambio.status, 403, 'el administrador no le cambia la contraseña al jefe');
    const quitar = await admin.put(`/api/admin/usuarios/${laura}`, { nombre: 'Laura', usuario: 'laura', rol: 'cajero', sucursal_id: 1 });
    assert.equal(quitar.status, 403);
    assert.equal((await admin.del(`/api/admin/usuarios/${laura}`)).status, 403);
    assert.equal((await admin.get('/api/admin/usuarios')).body.find((u) => u.usuario === 'laura').jefe, 1);

    const segundo = await jefa.post('/api/admin/usuarios', { nombre: 'Pedro Jefe', usuario: 'pedro', password: 'jefe1234', rol: 'jefe', sucursal_id: 1 });
    assert.equal(segundo.status, 200, 'un jefe sí crea otro');
  });

  await t.test('movimientos como en Eleventa: cuánto había, cuánto hay, quién y por qué', async () => {
    paracetamol = (await admin.post('/api/productos', {
      codigo_barras: '7501000000101', descripcion: 'Paracetamol 500 mg', precio_costo: 10, precio_venta: 25, existencia_inicial: 20,
    })).body.id;
    assert.equal((await norte.post(`/api/productos/${paracetamol}/inventario`, { tipo: 'entrada', cantidad: 8, nota: 'Factura 1' })).status, 200);
    const venta = await norte.post('/api/ventas', { partidas: [{ producto_id: paracetamol, cantidad: 3 }], forma_pago: 'efectivo', pago: 100 });
    assert.equal(venta.status, 200, JSON.stringify(venta.body));
    assert.equal((await admin.post(`/api/productos/${paracetamol}/inventario`, { tipo: 'ajuste', cantidad: 18, nota: 'Revisión' })).status, 200);

    const r = await jefa.get('/api/movimientos');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.movimientos.map((m) => [m.sucursal, m.clase, m.delta, m.habia, m.hay, m.usuario]), [
      ['Farmacia Central', 'ajuste', null, 20, 18, 'Administrador'],
      ['Sucursal Norte', 'venta', -3, 8, 5, 'Cajero Norte'],
      ['Sucursal Norte', 'entrada', 8, 0, 8, 'Cajero Norte'],
      ['Farmacia Central', 'alta', 20, 0, 20, 'Administrador'],
    ]);
    assert.equal(r.body.movimientos[0].producto, 'Paracetamol 500 mg');
    assert.deepEqual(r.body.resumen.por_clase.venta, { movimientos: 1, piezas: 3 });
    assert.deepEqual((await jefa.get('/api/movimientos?tipo=venta')).body.movimientos.map((m) => m.cantidad), [3]);
    assert.equal((await jefa.get(`/api/movimientos?q=${encodeURIComponent('paracet')}&sucursal_id=2`)).body.movimientos.length, 2);
    assert.equal((await jefa.get('/api/movimientos?q=7501000000101&tipo=alta')).body.movimientos.length, 1);

    // Un administrador solo ve su sucursal; un cajero, ninguna
    const delAdmin = (await admin.get('/api/movimientos?sucursal_id=2')).body.movimientos;
    assert.ok(delAdmin.length > 0 && delAdmin.every((m) => m.sucursal_id === 1));
    assert.equal((await norte.get('/api/movimientos')).status, 403);
    const filtros = (await jefa.get('/api/movimientos/filtros')).body;
    assert.equal(filtros.jefe, true);
    assert.deepEqual(filtros.sucursales.map((s) => s.id), [1, 2, 3]);
  });

  await t.test('registro de cambios: precios, cancelaciones y cortes con faltante (solo lo ve el jefe)', async () => {
    const base = { codigo_barras: '7501000000101', descripcion: 'Paracetamol 500 mg', precio_costo: 10, usa_inventario: true };
    assert.equal((await admin.put(`/api/productos/${paracetamol}`, { ...base, precio_venta: 28 })).status, 200);
    const venta = await norte.post('/api/ventas', { partidas: [{ producto_id: paracetamol, cantidad: 1 }], forma_pago: 'efectivo', pago: 50 });
    assert.equal((await norte.post(`/api/ventas/${venta.body.ventaId}/cancelar`, { motivo: 'se equivocó de producto' })).status, 200);
    const corte = await norte.post('/api/cortes', { efectivo_contado: 10 });
    assert.equal(corte.status, 200, JSON.stringify(corte.body));

    const cambios = await esperarCambios(jefa, (lista) => ['producto_cambio', 'venta_cancelada', 'corte'].every((tipo) => lista.some((c) => c.tipo === tipo)));
    const precio = cambios.find((c) => c.tipo === 'producto_cambio');
    assert.match(precio.descripcion, /precio \$25\.00 → \$28\.00/);
    assert.equal(precio.alerta, true);
    assert.equal(precio.usuario, 'Administrador');
    const cancelada = cambios.find((c) => c.tipo === 'venta_cancelada');
    assert.match(cancelada.descripcion, /se equivocó de producto/);
    assert.equal(cancelada.sucursal, 'Sucursal Norte');
    const delCorte = cambios.find((c) => c.tipo === 'corte');
    assert.equal(delCorte.alerta, true, 'el corte con faltante es alerta');
    assert.match(delCorte.descripcion, /faltan \$565\.00/);
    assert.ok(cambios.some((c) => c.tipo === 'usuario_alta' && /Pedro Jefe/.test(c.descripcion)));

    const alertas = (await jefa.get('/api/bitacora?grupo=alertas')).body.cambios;
    assert.ok(alertas.length >= 3 && alertas.every((c) => c.alerta));
    const deCaja = (await jefa.get('/api/bitacora?grupo=caja')).body.cambios;
    assert.deepEqual([...new Set(deCaja.map((c) => c.tipo))].sort(), ['corte', 'venta_cancelada']);
    assert.equal((await admin.get('/api/bitacora')).status, 403, 'solo el jefe ve el registro');
    assert.equal((await norte.get('/api/bitacora')).status, 403);
  });

  await t.test('la lista del inventario la arma el jefe: productos, departamentos y copias', async () => {
    ibuprofeno = (await norte.post('/api/productos', {
      codigo_barras: '7501000000202', descripcion: 'Ibuprofeno 400 mg', departamento: 'Analgésicos', precio_costo: 12, precio_venta: 30, existencia_inicial: 10,
    })).body.id;
    vitamina = (await norte.post('/api/productos', {
      codigo_barras: '7501000000303', descripcion: 'Vitamina C', departamento: 'Vitaminas', precio_costo: 20, precio_venta: 45, existencia_inicial: 6,
    })).body.id;
    assert.equal(stock(central, paracetamol, 2), 5);

    const sinLista = (await norte.get('/api/conteos/hoy')).body;
    assert.equal(sinLista.sin_lista, true, 'sin lista no hay inventario');
    assert.deepEqual([sinLista.turno, sinLista.titulo, sinLista.fecha, sinLista.hasta], ['semana', 'Inventario de la semana', LUNES, DOMINGO]);
    assert.equal((await norte.post('/api/conteos/lista', { sucursal_id: 2, producto_ids: [paracetamol] })).status, 403, 'solo el jefe arma la lista');
    let lista = (await jefa.post('/api/conteos/lista', { sucursal_id: 2, departamento: 'Analgésicos' })).body;
    assert.equal(lista.agregados, 1, 'un departamento completo');
    lista = (await jefa.post('/api/conteos/lista', { sucursal_id: 2, producto_ids: [paracetamol, vitamina, ibuprofeno] })).body;
    assert.deepEqual([lista.agregados, lista.ya_estaban, lista.total], [2, 1, 3]);
    assert.deepEqual(lista.productos.map((p) => p.descripcion), ['Ibuprofeno 400 mg', 'Vitamina C', 'Paracetamol 500 mg'], 'por departamento; sin departamento al final');
    // Unos 30 segundos por producto, y el inventario de esta semana todavía no se arma (se arma al abrir Contar)
    assert.deepEqual([lista.minutos, lista.semana.desde, lista.semana.hasta, lista.semana.armado], [2, LUNES, DOMINGO, false]);
    assert.equal('hora_tarde' in lista, false, 'ya no hay turnos de mañana y tarde');
    // Copiar la lista de Norte a Sur y quitarle dos
    assert.equal((await jefa.post('/api/conteos/lista', { sucursal_id: 3, copiar_de: 2 })).body.total, 3);
    const sur = (await jefa.post('/api/conteos/lista/quitar', { sucursal_id: 3, producto_ids: [paracetamol, vitamina] })).body;
    assert.deepEqual(sur.productos.map((p) => p.producto_id), [ibuprofeno]);
    // El interruptor al consultar un producto
    const listas = (await jefa.get(`/api/conteos/lista/producto/${paracetamol}`)).body;
    assert.deepEqual(listas.sucursales.map((s) => [s.sucursal_id, s.en_lista]), [[1, false], [2, true], [3, false]]);
    const conCentral = (await jefa.post('/api/conteos/lista/producto', { producto_id: paracetamol, sucursal_id: 1, en_lista: true })).body;
    assert.equal(conCentral.sucursales.find((s) => s.sucursal_id === 1).en_lista, true);
    assert.equal((await norte.get('/api/conteos/lista?sucursal_id=2')).status, 403);
    await esperarCambios(jefa, (l) => l.some((c) => c.tipo === 'conteo_lista' && /Sucursal Sur: 3 producto/.test(c.descripcion)));
  });

  await t.test('inventario de la semana: a ciegas, recuento, motivo y la existencia se ajusta sola al terminar', async () => {
    const hoy = await norte.get('/api/conteos/hoy');
    assert.equal(hoy.status, 200, JSON.stringify(hoy.body));
    const lista = hoy.body;
    assert.deepEqual([lista.turno, lista.titulo, lista.estado, lista.productos, lista.fecha, lista.hasta],
      ['semana', 'Inventario de la semana', 'abierto', 3, LUNES, DOMINGO]);
    assert.ok(lista.renglones.every((r) => r.existencia_sistema === undefined && r.diferencia === undefined), 'quien cuenta no ve el sistema');
    assert.equal((await norte.get('/api/conteos/hoy')).body.id, lista.id, 'un solo inventario por semana');
    const deLaLista = (await jefa.get('/api/conteos/lista?sucursal_id=2')).body.semana;
    assert.deepEqual([deLaLista.armado, deLaLista.estado, deLaLista.productos], [true, 'abierto', 3],
      'ya se armó: lo que el jefe cambie en la lista entra en el de la semana siguiente');
    const renglon = (id) => lista.renglones.find((r) => r.producto_id === id);
    const contar = (id, contado) => norte.post(`/api/conteos/${lista.id}/contar`, { renglon_id: renglon(id).id, contado });

    assert.equal((await contar(paracetamol, 5)).body.resultado, 'cuadra');
    let r = await contar(ibuprofeno, 7);
    assert.equal(r.body.resultado, 'recontar');
    assert.equal(r.body.renglon.sentido, null, 'al primer conteo no se dice si faltan o sobran');
    r = await contar(ibuprofeno, 8);
    assert.equal(r.body.resultado, 'diferencia');
    assert.equal(r.body.renglon.estado, 'falta_motivo');
    assert.equal(r.body.renglon.sentido, 'faltan');
    // Quien cuenta no recibe cuántas piezas ni cuánto dinero falta o sobra: con eso adivinaría lo que dice el sistema
    const aCiegas = (await norte.get('/api/conteos/hoy')).body;
    assert.deepEqual(['piezas_faltan', 'piezas_sobran', 'faltante', 'sobrante', 'por_autorizar'].filter((k) => k in aCiegas), []);
    assert.deepEqual([aCiegas.contados, aCiegas.con_diferencia], [2, 1]);
    assert.equal((await contar(ibuprofeno, 10)).status, 400, 'no se cuenta una tercera vez');
    assert.equal((await norte.post(`/api/conteos/${lista.id}/terminar`, { dejar_pendientes: true })).body.codigo, 'FALTA_MOTIVO');
    assert.equal((await norte.post(`/api/conteos/${lista.id}/motivo`, { renglon_id: renglon(ibuprofeno).id, motivo: 'Caducado' })).status, 200);
    assert.equal((await norte.post(`/api/conteos/${lista.id}/terminar`, {})).body.codigo, 'FALTAN_POR_CONTAR');
    await contar(vitamina, 9);
    await contar(vitamina, 9);
    await norte.post(`/api/conteos/${lista.id}/motivo`, { renglon_id: renglon(vitamina).id, motivo: 'Sobrante' });
    // Se vende una vitamina después de contarla y antes de terminar: el ajuste respeta esa venta
    await abrirCaja(norte);
    assert.equal((await norte.post('/api/ventas', { partidas: [{ producto_id: vitamina, cantidad: 1 }], forma_pago: 'efectivo', pago: 100 })).status, 200);

    const fin = await norte.post(`/api/conteos/${lista.id}/terminar`, {});
    assert.equal(fin.status, 200, JSON.stringify(fin.body));
    assert.equal(fin.body.estado, 'cerrado', 'ya no espera a que el jefe autorice');
    assert.equal(fin.body.exactitud, 33);
    assert.equal((await contar(paracetamol, 1)).body.codigo, 'CONTEO_CERRADO');
    // Ya se hizo el de esta semana: el siguiente se abre el lunes
    const despues = (await norte.get('/api/conteos/hoy')).body;
    assert.deepEqual([despues.id, despues.estado], [lista.id, 'cerrado']);
    // Al terminar, la existencia queda en lo que de verdad hay (la semana siguiente empieza de ahí)
    assert.equal(stock(central, ibuprofeno, 2), 8);
    assert.equal(stock(central, vitamina, 2), 8, '6 − 1 vendida + 3 que sobraban');

    assert.equal((await norte.post(`/api/conteos/${lista.id}/autorizar`, { aprobar: [renglon(ibuprofeno).id] })).status, 403);
    assert.equal((await jefa.post(`/api/conteos/${lista.id}/autorizar`, { aprobar: [renglon(ibuprofeno).id] })).status, 400, 'no hay nada que autorizar');
    assert.deepEqual((await jefa.get('/api/conteos?estado=por_autorizar')).body, []);
    const detalle = (await jefa.get(`/api/conteos/${lista.id}`)).body;
    assert.deepEqual([detalle.faltante, detalle.sobrante, detalle.piezas_faltan, detalle.piezas_sobran, detalle.por_autorizar], [24, 60, 2, 3, 0]);
    const ibu = detalle.renglones.find((x) => x.producto_id === ibuprofeno);
    assert.deepEqual([ibu.existencia_sistema, ibu.primer_conteo, ibu.contado, ibu.diferencia, ibu.valor, ibu.motivo, ibu.contador, ibu.razon, ibu.decision],
      [10, 7, 8, -2, -24, 'Caducado', 'Cajero Norte', 'lista', 'aprobado']);
    const delConteo = (await jefa.get('/api/movimientos?tipo=conteo')).body.movimientos;
    assert.equal(delConteo.length, 2);
    const movIbu = delConteo.find((m) => m.producto_id === ibuprofeno);
    assert.match(movIbu.nota, /^Inventario de la semana del .+: el sistema tenía 10 y se contaron 8 \(Caducado\)$/);
    assert.equal(movIbu.usuario, 'Cajero Norte', 'el ajuste queda a nombre de quien contó');
    const registro = await esperarCambios(jefa, (l) => l.some((c) => c.tipo === 'conteo_terminado'));
    const terminado = registro.find((c) => c.tipo === 'conteo_terminado');
    assert.match(terminado.descripcion,
      /inventario de la semana\): 1 de 3 productos cuadraron; faltan 2 pieza\(s\) \(\$24\.00\); sobran 3 pieza\(s\) \(\$60\.00\); se ajustó la existencia/);
    assert.equal(terminado.alerta, true, 'el jefe se entera el mismo día si faltó algo');
  });

  await t.test('lo que cuenta el jefe también se ajusta solo; lo que quedó por autorizar (versión anterior) se sigue revisando', async () => {
    const lista = (await jefa.get('/api/conteos/hoy')).body;
    assert.deepEqual(lista.renglones.map((r) => r.producto_id), [paracetamol], 'la lista de la central solo tiene paracetamol');
    const r = lista.renglones[0];
    assert.equal(r.existencia_sistema, null, 'aun el jefe cuenta sin ver el sistema');
    await jefa.post(`/api/conteos/${lista.id}/contar`, { renglon_id: r.id, contado: 15 });
    await jefa.post(`/api/conteos/${lista.id}/contar`, { renglon_id: r.id, contado: 15 });
    await jefa.post(`/api/conteos/${lista.id}/motivo`, { renglon_id: r.id, motivo: 'No sé' });
    assert.equal((await jefa.post(`/api/conteos/${lista.id}/terminar`, {})).body.estado, 'cerrado');
    assert.equal(stock(central, paracetamol, 1), 15);

    // Un inventario que se quedó "por autorizar" con la versión anterior: lo revisa un jefe que no contó
    const viejo = Number(central.db.prepare(
      "INSERT INTO conteos (sucursal_id, fecha, turno, estado, productos, contados) VALUES (1, '2026-01-05', 'tarde', 'por_autorizar', 1, 1)"
    ).run().lastInsertRowid);
    const renglonViejo = Number(central.db.prepare(
      `INSERT INTO conteo_detalle (conteo_id, sucursal_id, producto_id, descripcion, contado, existencia_sistema, diferencia, reconteos, motivo, contado_por, decision, costo)
       VALUES (?, 1, ?, 'Paracetamol 500 mg', 13, 15, -2, 1, 'Roto', ?, 'pendiente', 10)`
    ).run(viejo, paracetamol, laura).lastInsertRowid);
    const propio = await jefa.post(`/api/conteos/${viejo}/autorizar`, { aprobar: [renglonViejo] });
    assert.equal(propio.status, 403);
    assert.equal(propio.body.codigo, 'PROPIO');
    const pedro = await entrar(servidores.central.base, 'pedro', 'jefe1234', { caja: false });
    const rechazo = await pedro.post(`/api/conteos/${viejo}/autorizar`, { rechazar: [renglonViejo] });
    assert.equal(rechazo.status, 200, JSON.stringify(rechazo.body));
    assert.equal(rechazo.body.estado, 'cerrado');
    assert.equal(stock(central, paracetamol, 1), 15, 'lo rechazado no se ajusta');
    assert.equal(rechazo.body.renglones[0].decision, 'rechazado');
    assert.equal(rechazo.body.renglones[0].decisor, 'Pedro Jefe');
  });

  await t.test('una vez por semana: el de la semana pasada que se quedó a medias se cierra solo con lo que se contó', async () => {
    const pasada = sumarDias(LUNES, -7);
    // El inventario de la semana pasada de Norte se quedó abierto: el ibuprofeno contado (7 de 8) y la vitamina sin contar
    const viejo = Number(central.db.prepare(
      "INSERT INTO conteos (sucursal_id, fecha, turno, estado, productos, contados) VALUES (2, ?, 'semana', 'abierto', 2, 1)"
    ).run(pasada).lastInsertRowid);
    const fila = central.db.prepare(
      `INSERT INTO conteo_detalle (conteo_id, sucursal_id, producto_id, descripcion, departamento, costo, primer_conteo, contado, existencia_sistema,
         diferencia, reconteos, motivo, contado_por, contado_fecha, decision)
       VALUES (?, 2, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendiente')`
    );
    fila.run(viejo, ibuprofeno, 'Ibuprofeno 400 mg', 'Analgésicos', 12, 6, 7, 8, -1, 1, 'Roto', 2, `${pasada}T16:00:00.000Z`);
    const filaVitamina = Number(fila.run(viejo, vitamina, 'Vitamina C', 'Vitaminas', 20, null, null, null, null, 0, '', null, null).lastInsertRowid);
    // Y uno de los turnos de antes (de cuando se contaba dos veces al día) que nadie contó
    const deTurno = Number(central.db.prepare(
      "INSERT INTO conteos (sucursal_id, fecha, turno, estado, productos, contados) VALUES (2, ?, 'manana', 'abierto', 1, 0)"
    ).run(sumarDias(LUNES, -1)).lastInsertRowid);
    central.db.prepare("INSERT INTO conteo_detalle (conteo_id, sucursal_id, producto_id, descripcion, costo) VALUES (?, 2, ?, 'Paracetamol 500 mg', 10)")
      .run(deTurno, paracetamol);

    // Un celular que se quedó con la lista de la semana pasada abierta ya no cuenta en ella: se cierra sola y lo dice
    const tardio = await norte.post(`/api/conteos/${viejo}/contar`, { renglon_id: filaVitamina, contado: 4 });
    assert.equal(tardio.body.codigo, 'CONTEO_CERRADO');
    assert.match(tardio.body.error, /era de la semana pasada y ya se cerró solo/);
    const cerrado = (await jefa.get(`/api/conteos/${viejo}`)).body;
    assert.deepEqual([cerrado.estado, cerrado.nota, cerrado.contados, cerrado.productos, cerrado.titulo, cerrado.fecha, cerrado.hasta],
      ['cerrado', 'Se cerró solo al terminar la semana', 1, 2, 'Inventario de la semana', pasada, sumarDias(pasada, 6)]);
    assert.equal(cerrado.renglones.find((x) => x.producto_id === vitamina).decision, 'no_contado');
    // Lo que sí se contó se ajusta igual que al terminarlo, a nombre de quien contó
    assert.equal(stock(central, ibuprofeno, 2), 7);
    const movimientos = (await jefa.get('/api/movimientos?tipo=conteo&sucursal_id=2')).body.movimientos;
    const delViejo = movimientos.find((m) => m.producto_id === ibuprofeno && /tenía 8 /.test(m.nota));
    assert.match(delViejo.nota, /^Inventario de la semana del .+: el sistema tenía 8 y se contaron 7 \(Roto\)$/);
    assert.equal(delViejo.usuario, 'Cajero Norte');
    const turnoViejo = (await jefa.get(`/api/conteos/${deTurno}`)).body;
    assert.deepEqual([turnoViejo.estado, turnoViejo.nota, turnoViejo.titulo], ['cerrado', 'Nadie lo contó', 'Inventario de la mañana']);
    await esperarCambios(jefa, (l) => l.some((c) => c.tipo === 'conteo_terminado' && /semana\): 0 de 1 productos cuadraron.*\(se cerró solo\)$/.test(c.descripcion)));

    // El de esta semana no se cancela: se cierra solo al terminar la semana
    const estaSemana = (await norte.get('/api/conteos/hoy')).body;
    const cancelar = await jefa.post(`/api/conteos/${estaSemana.id}/cancelar`, {});
    assert.equal(cancelar.status, 400);
    assert.match(cancelar.body.error, /el de cada semana se cierra solo/);
    const deNorte = (await jefa.get('/api/conteos?sucursal_id=2')).body;
    assert.deepEqual(deNorte.map((c) => c.turno).sort(), ['manana', 'semana', 'semana']);
  });

  await t.test('inventario completo: lo empieza el jefe (todo o un departamento), se cuenta igual y se puede cancelar', async () => {
    assert.equal((await norte.post('/api/conteos/completo', { sucursal_id: 2 })).status, 403);
    const iniciado = await jefa.post('/api/conteos/completo', { sucursal_id: 2, departamento: 'Vitaminas' });
    assert.equal(iniciado.status, 200, JSON.stringify(iniciado.body));
    assert.deepEqual([iniciado.body.turno, iniciado.body.titulo, iniciado.body.productos, iniciado.body.estado],
      ['completo', 'Inventario completo · Vitaminas', 1, 'abierto']);
    assert.equal((await jefa.post('/api/conteos/completo', { sucursal_id: 2 })).body.codigo, 'COMPLETO_ABIERTO');
    const hoy = (await norte.get('/api/conteos/hoy')).body;
    assert.equal(hoy.completo.id, iniciado.body.id, 'la sucursal ve que hay un inventario completo abierto');
    const completo = (await norte.get(`/api/conteos/${iniciado.body.id}`)).body;
    assert.equal(completo.renglones[0].existencia_sistema, undefined, 'también a ciegas');
    const contado = await norte.post(`/api/conteos/${completo.id}/contar`, { renglon_id: completo.renglones[0].id, contado: 8 });
    assert.equal(contado.body.resultado, 'cuadra');
    const cancelado = await jefa.post(`/api/conteos/${completo.id}/cancelar`, {});
    assert.equal(cancelado.status, 200, JSON.stringify(cancelado.body));
    assert.equal(cancelado.body.estado, 'cancelado');
    assert.equal((await norte.get('/api/conteos/hoy')).body.completo, null);
    const todo = (await jefa.post('/api/conteos/completo', { sucursal_id: 3 })).body;
    assert.deepEqual([todo.titulo, todo.productos], ['Inventario completo', 3], 'todo: los productos que usan inventario');
    assert.equal((await jefa.post(`/api/conteos/${todo.id}/cancelar`, {})).body.estado, 'cancelado');
    assert.equal((await jefa.post('/api/conteos/completo', { sucursal_id: 2, departamento: 'No existe' })).status, 400);
  });

  await t.test('inicio del jefe: inventario de cada sucursal, negativos y el inventario de esta semana y la pasada', async () => {
    // Existencia negativa en Sur (por ejemplo, una venta sin conexión de más)
    central.db.prepare('INSERT INTO inventario (producto_id, sucursal_id, existencia, minimo) VALUES (?, 3, -2, 0)').run(ibuprofeno);
    const inicio = await jefa.get('/api/supervision/inicio?fresco=1');
    assert.equal(inicio.status, 200, JSON.stringify(inicio.body));
    const porNombre = Object.fromEntries(inicio.body.sucursales.map((s) => [s.sucursal, s]));
    assert.equal(porNombre['Sucursal Sur'].negativos, 1);
    assert.equal(porNombre['Sucursal Norte'].valor_costo, 5 * 10 + 7 * 12 + 8 * 20);
    const deNorte = porNombre['Sucursal Norte'].inventario_semana;
    assert.deepEqual([deNorte.desde, deNorte.hasta, deNorte.conteo.estado, deNorte.conteo.exactitud, deNorte.en_lista, deNorte.completo],
      [LUNES, DOMINGO, 'cerrado', 33, 3, null]);
    // La semana pasada se quedó a medias: el jefe lo ve en el inicio
    assert.deepEqual([deNorte.anterior.contados, deNorte.anterior.productos, deNorte.anterior_estado], [1, 2, 'incompleto']);
    assert.equal(porNombre['Sucursal Norte'].conteo_hoy.id, deNorte.conteo.id, 'los celulares de antes ven el de esta semana');
    // Sur tiene lista desde hoy: la semana pasada no había nada que contar
    const deSur = porNombre['Sucursal Sur'].inventario_semana;
    assert.deepEqual([deSur.conteo, deSur.en_lista, deSur.anterior, deSur.anterior_estado], [null, 1, null, 'sin_lista']);
    assert.equal(porNombre['Sucursal Sur'].conteo_hoy, null);
    assert.equal('inventario_hoy' in porNombre['Sucursal Sur'], false, 'ya no hay turnos del día');
    assert.deepEqual(inicio.body.por_autorizar, []);
    assert.ok(inicio.body.alertas.some((c) => c.tipo === 'corte'));
    const negativos = (await jefa.get('/api/supervision/inventario/lista?lista=negativos&sucursal_id=3')).body;
    assert.deepEqual(negativos.productos.map((p) => [p.descripcion, p.existencia]), [['Ibuprofeno 400 mg', -2]]);
    assert.equal((await admin.get('/api/supervision/inicio')).status, 403, 'el administrador no es jefe');
  });

  await t.test('desde el celular (la nube) el jefe y las sucursales usan las mismas reglas', async () => {
    const nube = await crearNube(central);
    const tokenJefa = await nube.vincular(laura);
    const tokenSur = await nube.vincular(3);
    assert.equal((await nube.pedir('GET', '/api/auth/yo', { token: tokenJefa })).body.jefe, 1);
    assert.equal((await nube.pedir('GET', '/api/auth/yo', { token: tokenSur })).body.jefe, 0);

    // La sucursal Sur cuenta su lista y el jefe lo ve completo
    const hoy = await nube.pedir('GET', '/api/conteos/hoy', { token: tokenSur });
    assert.equal(hoy.status, 200, JSON.stringify(hoy.body));
    assert.deepEqual([hoy.body.turno, hoy.body.fecha, hoy.body.hasta, hoy.body.renglones.map((r) => r.producto_id)], ['semana', LUNES, DOMINGO, [ibuprofeno]]);
    const contado = await nube.pedir('POST', `/api/conteos/${hoy.body.id}/contar`, { token: tokenSur, cuerpo: { renglon_id: hoy.body.renglones[0].id, contado: 0 } });
    assert.equal(contado.body.resultado, 'recontar');
    const completo = await nube.pedir('GET', `/api/conteos/${hoy.body.id}`, { token: tokenJefa });
    assert.equal(completo.body.renglones[0].razon, 'lista');
    assert.equal(completo.body.renglones[0].existencia_sistema, -2);
    assert.equal((await nube.pedir('GET', `/api/conteos/${hoy.body.id}`, { token: tokenSur })).body.renglones[0].existencia_sistema, undefined);
    // La lista también se arma desde el celular del jefe
    const desdeCelular = await nube.pedir('POST', '/api/conteos/lista/producto', { token: tokenJefa, cuerpo: { producto_id: vitamina, sucursal_id: 3, en_lista: true } });
    assert.equal(desdeCelular.status, 200, JSON.stringify(desdeCelular.body));
    assert.equal(desdeCelular.body.sucursales.find((s) => s.sucursal_id === 3).en_lista, true);
    assert.equal((await nube.pedir('GET', '/api/conteos/lista?sucursal_id=3', { token: tokenSur })).status, 403);
    // Ya ningún horario de turnos: esa ruta ya no existe
    assert.equal((await nube.pedir('GET', '/api/conteos/config', { token: tokenJefa })).status, 404);

    const movimientos = await nube.pedir('GET', '/api/movimientos?sucursal_id=2', { token: tokenJefa });
    assert.equal(movimientos.status, 200, JSON.stringify(movimientos.body));
    assert.ok(movimientos.body.movimientos.length >= 5);
    assert.equal((await nube.pedir('GET', '/api/movimientos', { token: tokenSur })).status, 403);
    const inicio = await nube.pedir('GET', '/api/supervision/inicio?fresco=1', { token: tokenJefa });
    assert.equal(inicio.status, 200, JSON.stringify(inicio.body));
    assert.equal(inicio.body.sucursales.find((s) => s.sucursal_id === 3).inventario_semana.conteo.contados, 1);

    // El cambio de precio desde el celular queda en el registro con antes y después
    const producto = (await nube.pedir('GET', '/api/productos/codigo/7501000000303', { token: tokenJefa })).body;
    const precio = await nube.pedir('PUT', `/api/productos/${vitamina}`, {
      token: tokenJefa,
      cuerpo: { codigo_barras: producto.codigo_barras, descripcion: producto.descripcion, departamento: producto.departamento, precio_costo: 20, precio_venta: 48, usa_inventario: true },
    });
    assert.equal(precio.status, 200, JSON.stringify(precio.body));
    const cambios = (await nube.pedir('GET', '/api/bitacora', { token: tokenJefa })).body.cambios;
    const deCelular = cambios.find((c) => c.tipo === 'producto_cambio' && c.origen === 'celular');
    assert.match(deCelular.descripcion, /Vitamina C: precio \$45\.00 → \$48\.00/);
    assert.equal(deCelular.usuario, 'Laura Jefa');
    assert.deepEqual(nube.errores, []);
  });
});

test('sin la central el inventario de la semana avisa claro; movimientos y cambios se leen de la computadora', async (t) => {
  const { escenarioLocal } = require('../helpers/escenario');
  const { servidor, cerrarTodo } = await escenarioLocal();
  t.after(cerrarTodo);
  const admin = await entrar(servidor.base, 'admin', 'admin', { caja: false });
  const r = await admin.post('/api/admin/usuarios', { nombre: 'Jefe Local', usuario: 'jefelocal', password: '1234', rol: 'jefe', sucursal_id: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const jefe = await entrar(servidor.base, 'jefelocal', '1234', { caja: false });
  const producto = (await admin.post('/api/productos', { descripcion: 'Gasas', precio_venta: 12, existencia_inicial: 4 })).body.id;
  await admin.post(`/api/productos/${producto}/inventario`, { tipo: 'ajuste', cantidad: 3 });

  const hoy = await jefe.get('/api/conteos/hoy');
  assert.equal(hoy.status, 503);
  assert.match(hoy.body.error, /^El inventario de la semana necesita la conexión con la central/);
  const movimientos = await jefe.get('/api/movimientos');
  assert.equal(movimientos.status, 200, JSON.stringify(movimientos.body));
  assert.equal(movimientos.body.fuente, 'local');
  assert.deepEqual(movimientos.body.movimientos.map((m) => [m.clase, m.habia, m.hay]), [['ajuste', 4, 3], ['alta', 0, 4]]);
  const cambios = await jefe.get('/api/bitacora');
  assert.equal(cambios.status, 200, JSON.stringify(cambios.body));
  assert.ok(cambios.body.cambios.some((c) => c.tipo === 'usuario_alta' && /Jefe Local/.test(c.descripcion)));
  assert.equal((await admin.get('/api/bitacora')).status, 403);
});
