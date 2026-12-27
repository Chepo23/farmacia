'use strict';
// Devolver un solo producto (también después del corte), cancelar un abono equivocado y quién puede dar crédito.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioLocal, escenarioCentral, entrar } = require('../helpers/escenario');

const alta = async (admin, datos) => {
  const r = await admin.post('/api/productos', { existencia_inicial: 20, ...datos });
  assert.ok(r.body.id, JSON.stringify(r.body));
  return r.body.id;
};

test('devoluciones, abonos y crédito', async (t) => {
  const { servidor, cerrarTodo } = await escenarioLocal();
  t.after(cerrarTodo);
  const admin = await entrar(servidor.base, 'admin', 'admin', { caja: false });
  for (const u of [{ nombre: 'Jefa', usuario: 'jefa', password: '9876', rol: 'jefe' }, { nombre: 'Caro', usuario: 'caro', password: '1111', rol: 'cajero' }]) {
    const r = await admin.post('/api/admin/usuarios', { ...u, sucursal_id: 1 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  const jefa = await entrar(servidor.base, 'jefa', '9876', { caja: false });
  const caja = await entrar(servidor.base, 'caro', '1111'); // abre con $500
  const para = await alta(admin, { codigo_barras: '7501000000501', descripcion: 'Paracetamol', precio_costo: 8, precio_venta: 25 });
  const tiras = await alta(admin, { codigo_barras: '7501000000502', descripcion: 'Tiras', precio_costo: 3, precio_venta: 10, piezas_caja: 3, precio_caja: 20 });
  const ampo = await alta(admin, { codigo_barras: '7501000000503', descripcion: 'Ampolleta', precio_costo: 20, precio_venta: 60 });
  const existencia = async (id) => (await caja.get(`/api/productos?ids=${id}`)).body[0].existencia_local;
  const vender = async (partidas, mas = {}) => {
    const r = await caja.post('/api/ventas', { partidas, forma_pago: 'efectivo', pago: 1000, ...mas });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return (await caja.get(`/api/ventas/${r.body.ventaId}`)).body;
  };
  const devolver = (venta, partidas, mas = {}) => caja.post(`/api/ventas/${venta.id}/devolver`, { partidas, motivo: 'se equivocó', ...mas });
  const turno = async () => (await caja.get('/api/cortes/pendiente')).body;
  const cortar = async () => {
    const { efectivo_esperado: esperado } = await turno();
    const r = await caja.post('/api/cortes', { efectivo_contado: esperado, usd_contado: 0 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.corte;
  };
  const abrir = async () => assert.equal((await caja.post('/api/cortes/apertura', { fondo_caja: 500, tipo_cambio: 18 })).status, 200);
  const avisos = async (tipo) => (await jefa.get('/api/bitacora?grupo=alertas')).body.cambios.filter((c) => c.tipo === tipo);
  let deAyer;

  await t.test('se devuelve un producto de la venta y el resto se queda', async () => {
    const venta = await vender([{ producto_id: para, cantidad: 3 }, { producto_id: tiras, cantidad: 1 }]);
    const [renglon] = venta.partidas;
    const r = await devolver(venta, [{ detalle_id: renglon.id, cantidad: 1 }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.total, r.body.a_credito], [25, false]);
    assert.equal(await existencia(para), 18);
    const p = await turno();
    assert.deepEqual([p.num_ventas, p.efectivo, p.num_devoluciones, p.devoluciones_efectivo, p.total_vendido, p.efectivo_esperado], [1, 85, 1, 25, 60, 560]);
    assert.equal(p.estadisticas.utilidad_bruta, 60 - 2 * 8 - 3);
    assert.equal(p.estadisticas.ticket_promedio, 60);
    assert.deepEqual(p.por_cajero.map((c) => [c.num_ventas, c.total]), [[1, 60]]);
    const despues = (await caja.get(`/api/ventas/${venta.id}`)).body;
    assert.equal(despues.partidas[0].devuelto, 1);
    assert.equal(despues.devoluciones[0].total, 25);
    const ticket = (await caja.post(`/api/ventas/${r.body.id}/impresion`)).body;
    assert.deepEqual([ticket.total, ticket.devolucion_de_folio, ticket.copia], [-25, venta.folio, false]);
    const [aviso] = await avisos('devolucion');
    assert.equal(aviso.descripcion, `$25.00 en efectivo de la venta folio ${venta.folio}: 1 Paracetamol. se equivocó`);
    assert.equal((await caja.get('/api/ventas/ultima')).body.id, venta.id, 'el último ticket sigue siendo el de la venta');
  });

  await t.test('no se devuelve de más, ni dos veces, ni sin motivo, ni se cancela lo ya devuelto', async () => {
    const [venta] = (await caja.get('/api/ventas')).body.filter((v) => !v.devolucion_de);
    const { partidas: [renglon] } = (await caja.get(`/api/ventas/${venta.id}`)).body;
    assert.match((await devolver(venta, [{ detalle_id: renglon.id, cantidad: 3 }])).body.error, /solo se pueden devolver 2/);
    const [a, b] = await Promise.all([devolver(venta, [{ detalle_id: renglon.id, cantidad: 2 }]), devolver(venta, [{ detalle_id: renglon.id, cantidad: 2 }])]);
    assert.deepEqual([a.status, b.status].sort(), [200, 400]);
    assert.equal(await existencia(para), 20);
    assert.equal((await devolver(venta, [{ detalle_id: renglon.id, cantidad: 1 }], { motivo: '' })).status, 400);
    assert.equal((await devolver(venta, [{ detalle_id: renglon.id, cantidad: -1 }])).status, 400);
    assert.equal((await devolver(venta, [{ detalle_id: 9999, cantidad: 1 }])).status, 400);
    assert.match((await caja.post(`/api/ventas/${venta.id}/cancelar`, { motivo: 'x' })).body.error, /ya se devolvió algo/);
    const [devolucion] = (await caja.get('/api/ventas')).body.filter((v) => v.devolucion_de);
    assert.equal((await devolver(devolucion, [{ detalle_id: 1, cantidad: 1 }])).status, 400);
    assert.equal((await caja.post(`/api/ventas/${devolucion.id}/cancelar`, { motivo: 'x' })).status, 400);
  });

  await t.test('los centavos cuadran al devolver de a poco, y las cajas van completas', async () => {
    const venta = await vender([{ producto_id: tiras, cantidad: 2, caja: true }, { producto_id: para, cantidad: 3, precio_manual: 8.33 }]);
    const [cajas, sueltas] = venta.partidas;
    assert.equal((await devolver(venta, [{ detalle_id: cajas.id, cantidad: 0.5 }])).status, 400);
    const antes = await existencia(tiras);
    assert.equal((await devolver(venta, [{ detalle_id: cajas.id, cantidad: 1 }])).body.total, 20);
    assert.equal(await existencia(tiras), antes + 3);
    let suma = 0;
    for (let i = 0; i < 3; i += 1) suma += (await devolver(venta, [{ detalle_id: sueltas.id, cantidad: 1 }])).body.total;
    assert.equal(Math.round(suma * 100) / 100, sueltas.importe);
  });

  await t.test('dañado: se regresa el dinero pero no vuelve a la venta', async () => {
    const venta = await vender([{ producto_id: para, cantidad: 1 }]);
    const antes = await existencia(para);
    assert.equal((await devolver(venta, [{ detalle_id: venta.partidas[0].id, cantidad: 1 }], { al_anaquel: false })).status, 200);
    assert.equal(await existencia(para), antes);
    assert.match((await avisos('devolucion'))[0].descripcion, /no se puede volver a vender/);
  });

  await t.test('lo de un cóctel no se devuelve por separado', async () => {
    const coctel = { id: 0, grupo: 1, precio: 150 };
    const venta = await vender([{ producto_id: ampo, cantidad: 1, coctel }, { producto_id: tiras, cantidad: 1, coctel }]);
    assert.match((await devolver(venta, [{ detalle_id: venta.partidas[0].id, cantidad: 1 }])).body.error, /va en un cóctel/);
  });

  await t.test('después del corte sale de la caja del turno nuevo, y el corte de antes no cambia', async () => {
    deAyer = await vender([{ producto_id: ampo, cantidad: 2 }], { forma_pago: 'tarjeta' });
    const corte = await cortar();
    assert.ok(corte.num_devoluciones >= 4);
    assert.equal((await devolver(deAyer, [{ detalle_id: deAyer.partidas[0].id, cantidad: 1 }])).body.codigo, 'SIN_APERTURA');
    await abrir();
    assert.match((await caja.post(`/api/ventas/${deAyer.id}/cancelar`, { motivo: 'x' })).body.error, /Usa Devolver productos/);
    assert.equal((await devolver(deAyer, [{ detalle_id: deAyer.partidas[0].id, cantidad: 1 }])).status, 200);
    const p = await turno();
    assert.deepEqual([p.num_ventas, p.total_vendido, p.efectivo_esperado, p.estadisticas.ticket_promedio], [0, -60, 440, 0]);
    const viejo = (await caja.get(`/api/cortes/${corte.id}`)).body;
    assert.equal(viejo.efectivo_esperado, corte.efectivo_esperado);
    assert.deepEqual(viejo.estadisticas, corte.estadisticas);
    const nuevo = await cortar();
    assert.deepEqual([nuevo.num_ventas, nuevo.num_devoluciones, nuevo.total_devoluciones, nuevo.devoluciones_efectivo, nuevo.efectivo_esperado], [0, 1, 60, 60, 440]);
    await abrir();
  });

  await t.test('no se devuelve más efectivo del que hay en la caja', async () => {
    const caro = await alta(admin, { codigo_barras: '7501000000504', descripcion: 'Caro', precio_costo: 500, precio_venta: 900 });
    const venta = await vender([{ producto_id: caro, cantidad: 1 }], { forma_pago: 'tarjeta' });
    const r = await devolver(venta, [{ detalle_id: venta.partidas[0].id, cantidad: 1 }]);
    assert.equal(r.body.codigo, 'SIN_EFECTIVO');
    assert.equal(await existencia(caro), 19);
  });

  await t.test('el reporte resta lo devuelto y no lo cuenta como venta', async () => {
    const r = (await admin.get('/api/reportes/ventas')).body;
    const ventas = (await caja.get('/api/ventas')).body.filter((v) => !v.cancelada);
    const suma = Math.round(ventas.reduce((s, v) => s + v.total, 0) * 100) / 100;
    assert.equal(r.total_vendido, suma);
    assert.equal(r.num_ventas, ventas.filter((v) => !v.devolucion_de).length);
    assert.equal(r.devoluciones.num, ventas.filter((v) => v.devolucion_de).length);
    assert.equal(r.por_cajero[0].num_ventas, r.num_ventas);
  });

  let cliente;
  await t.test('solo un administrador da crédito, y el jefe lo ve', async () => {
    assert.equal((await caja.post('/api/clientes', { nombre: 'Don Beto', credito_autorizado: true })).status, 403);
    assert.equal((await caja.post('/api/clientes', { nombre: 'Don Beto', limite_credito: 500 })).status, 403);
    const r = await caja.post('/api/clientes', { nombre: 'Don Beto', telefono: '653' });
    assert.equal(r.status, 200, 'registrarlo sí puede');
    cliente = r.body.id;
    const datos = { nombre: 'Don Beto', telefono: '653', limite_credito: 500, credito_autorizado: true };
    assert.equal((await caja.put(`/api/clientes/${cliente}`, datos)).status, 403);
    assert.equal((await admin.put(`/api/clientes/${cliente}`, datos)).status, 200);
    // El cajero cambia el teléfono sin tocar el crédito, mandándolo igual o sin mandarlo
    assert.equal((await caja.put(`/api/clientes/${cliente}`, { ...datos, telefono: '1' })).status, 200);
    assert.equal((await caja.put(`/api/clientes/${cliente}`, { nombre: 'Don Beto', telefono: '2' })).status, 200);
    const c = (await caja.get(`/api/clientes/${cliente}/estado`)).body;
    assert.deepEqual([c.telefono, c.credito_autorizado, c.limite_credito], ['2', 1, 500]);
    assert.equal((await caja.put(`/api/clientes/${cliente}`, { ...datos, limite_credito: 0 })).status, 403);
    const lista = await avisos('credito_cliente');
    assert.deepEqual(lista.map((a) => a.descripcion), ['Don Beto: sin crédito → crédito hasta $500.00']);
  });

  await t.test('lo devuelto de una venta a crédito se descuenta de lo que debe', async () => {
    const venta = await vender([{ producto_id: para, cantidad: 4 }], { forma_pago: 'credito', cliente_id: cliente, pago: 0 });
    const antes = (await turno()).efectivo_esperado;
    const r = await devolver(venta, [{ detalle_id: venta.partidas[0].id, cantidad: 1 }]);
    assert.deepEqual([r.body.a_credito, r.body.saldo_cliente], [true, 75]);
    const p = await turno();
    assert.deepEqual([p.efectivo_esperado, p.devoluciones_efectivo, p.credito], [antes, 0, 100]);
    const c = (await caja.get(`/api/clientes/${cliente}/estado`)).body;
    assert.equal(c.saldo, 75);
    assert.deepEqual(c.movimientos.map((m) => [m.cargo, m.saldo]), [[100, 100], [-25, 75]]);
    assert.match(c.movimientos[1].concepto, /^Devolución folio/);
  });

  await t.test('un abono equivocado lo cancela solo el administrador, con motivo, y deja de contar', async () => {
    const antes = (await turno()).efectivo_esperado;
    const { abono } = (await caja.post(`/api/clientes/${cliente}/abonos`, { monto: 50 })).body;
    const ruta = `/api/clientes/${cliente}/abonos/${abono.id}/cancelar`;
    assert.equal((await caja.post(ruta, { motivo: 'x' })).status, 403);
    assert.equal((await admin.post(ruta, { motivo: ' ' })).status, 400);
    const r = await admin.post(ruta, { motivo: 'era de otro cliente', devolver_efectivo: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.saldo, r.body.efectivo_devuelto], [75, 0]);
    assert.equal((await admin.post(ruta, { motivo: 'otra vez' })).status, 400);
    const p = await turno();
    assert.deepEqual([p.efectivo_esperado, p.num_abonos, p.abonos], [antes, 0, 0]);
    const c = (await caja.get(`/api/clientes/${cliente}/estado`)).body;
    assert.deepEqual([c.saldo, c.total_abonos], [75, 0]);
    assert.match(c.movimientos.at(-1).concepto, /CANCELADO de \$50\.00 por .*: era de otro cliente/);
    const [aviso] = await avisos('abono_cancelado');
    assert.match(aviso.descripcion, /^Don Beto: abono de \$50\.00 \(efectivo\).*lo recibió Caro: era de otro cliente\. Ahora debe \$75\.00$/);
  });

  await t.test('si ya entró a un corte, el dinero que se regresa sale de la caja de hoy', async () => {
    const uno = (await caja.post(`/api/clientes/${cliente}/abonos`, { monto: 30 })).body.abono;
    const dos = (await caja.post(`/api/clientes/${cliente}/abonos`, { monto: 10 })).body.abono;
    const corte = await cortar();
    const cancelar = (a, mas) => admin.post(`/api/clientes/${cliente}/abonos/${a.id}/cancelar`, { motivo: 'error', ...mas });
    assert.equal((await cancelar(uno, { devolver_efectivo: true })).body.codigo, 'SIN_APERTURA');
    await abrir();
    assert.equal((await cancelar(uno, { devolver_efectivo: true })).body.efectivo_devuelto, 30);
    assert.equal((await cancelar(dos)).body.efectivo_devuelto, 0);
    const p = await turno();
    assert.deepEqual([p.salidas_efectivo, p.efectivo_esperado], [30, 470]);
    assert.equal((await caja.get(`/api/cortes/${corte.id}`)).body.total_abonos, 40, 'el corte de antes no cambia');
    assert.equal((await caja.get(`/api/clientes/${cliente}/estado`)).body.saldo, 75);
  });
});

test('la central recibe las devoluciones y quita los abonos cancelados', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central', 'norte'] });
  t.after(cerrarTodo);
  const admin = await entrar(servidores.central.base, 'admin', 'admin');
  const nuevo = await admin.post('/api/admin/usuarios', { nombre: 'Jefa', usuario: 'jefa', password: '9876', rol: 'jefe', sucursal_id: 1 });
  assert.equal(nuevo.status, 200, JSON.stringify(nuevo.body));
  const jefa = await entrar(servidores.central.base, 'jefa', '9876', { caja: false });
  const norte = await entrar(servidores.norte.base, 'cajero2', '1234');
  const adminNorte = await entrar(servidores.norte.base, 'admin', 'admin', { caja: false }); // en la computadora de Norte
  const id = await alta(admin, { codigo_barras: '7501000000505', descripcion: 'Gasas', precio_costo: 10, precio_venta: 25 });
  await admin.post('/api/productos/movimientos', {});
  central.db.prepare('INSERT INTO inventario (producto_id, sucursal_id, existencia) VALUES (?, 2, 10) ON CONFLICT(producto_id, sucursal_id) DO UPDATE SET existencia = 10').run(id);
  const cliente = (await norte.post('/api/clientes', { nombre: 'Doña Mari' })).body.id;
  assert.equal((await adminNorte.put(`/api/clientes/${cliente}`, { nombre: 'Doña Mari', credito_autorizado: true })).status, 200);
  const vender = async (mas) => {
    const r = await norte.post('/api/ventas', { partidas: [{ producto_id: id, cantidad: 4 }], forma_pago: 'efectivo', pago: 100, ...mas });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return (await norte.get(`/api/ventas/${r.body.ventaId}`)).body;
  };
  const contado = await vender();
  const fiada = await vender({ forma_pago: 'credito', cliente_id: cliente, pago: 0 });
  const uno = (await norte.post(`/api/clientes/${cliente}/abonos`, { monto: 40 })).body.abono;
  await norte.post(`/api/clientes/${cliente}/abonos`, { monto: 10 });
  const hasta = async (listo) => {
    for (let i = 0; i < 80 && !listo(); i += 1) await new Promise((ok) => setTimeout(ok, 250));
    assert.ok(listo(), 'no llegó a la central');
  };
  const abonos = () => central.db.prepare('SELECT monto FROM abonos ORDER BY id').all().map((a) => a.monto);
  const ventas = () => central.db.prepare('SELECT total FROM ventas ORDER BY id').all().map((a) => a.total);
  const saldo = () => central.db.prepare('SELECT saldo FROM clientes').get()?.saldo;
  await hasta(() => ventas().length === 2 && abonos().length === 2 && saldo() === 50);

  for (const v of [contado, fiada]) {
    const r = await norte.post(`/api/ventas/${v.id}/devolver`, { partidas: [{ detalle_id: v.partidas[0].id, cantidad: 1 }], motivo: 'no le quedó' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  const r = await adminNorte.post(`/api/clientes/${cliente}/abonos/${uno.id}/cancelar`, { motivo: 'era de otra' });
  assert.equal(r.status, 200, 'el administrador de la central, en la computadora de Norte: ' + JSON.stringify(r.body));
  await hasta(() => ventas().length === 4 && abonos().length === 1 && saldo() === 65);
  assert.deepEqual(ventas(), [100, 100, -25, -25]);
  assert.deepEqual(abonos(), [10]);
  assert.equal(central.db.prepare('SELECT existencia FROM inventario WHERE producto_id = ? AND sucursal_id = 2').get(id).existencia, 4);

  const reporte = (await jefa.get('/api/reportes/ventas?sucursal_id=2')).body;
  assert.equal(reporte.fuente, 'central');
  assert.deepEqual([reporte.num_ventas, reporte.total_vendido, reporte.ganancia, reporte.piezas, reporte.ticket_promedio], [2, 150, 90, 6, 75]);
  assert.deepEqual(reporte.devoluciones, { num: 2, total: 50 });
  assert.deepEqual(reporte.abonos, { num: 1, total: 10 });
  assert.equal(reporte.por_cajero[0].num_ventas, 2);
});
