'use strict';
// Un turno de otro día que se quedó sin corte: se avisa, no se abre otra caja encima (el corte saldría con
// un faltante que no existe) y se puede hacer su corte o seguir con ese turno.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { escenarioLocal, entrar } = require('../helpers/escenario');
const { cliente } = require('../helpers/servidor');

// Una farmacia con dos cajeras. La primera abrió con $500 y vendió 4 piezas de $75.50 en efectivo ($302).
async function preparar(t, { vender = true } = {}) {
  const { servidor, cerrarTodo } = await escenarioLocal();
  const db = new Database(servidor.dbPath);
  t.after(async () => { db.close(); await cerrarTodo(); });
  const admin = await entrar(servidor.base, 'admin', 'admin', { caja: false });
  for (const [nombre, usuario] of [['Lupita', 'lupita'], ['Raúl', 'raul']]) {
    assert.equal((await admin.post('/api/admin/usuarios', { nombre, usuario, password: '1234', rol: 'cajero', sucursal_id: 1 })).status, 200);
  }
  const producto = (await admin.post('/api/productos', {
    codigo_barras: '7501234567893', descripcion: 'Omeprazol 20 mg', precio_costo: 40, precio_venta: 75.5, existencia_inicial: 50,
  })).body.id;
  const lupita = await entrar(servidor.base, 'lupita', '1234');
  const vende = (caja) => caja.post('/api/ventas', { partidas: [{ producto_id: producto, cantidad: 1 }], forma_pago: 'efectivo', pago: 100 });
  if (vender) for (let i = 0; i < 4; i += 1) assert.equal((await vende(lupita)).status, 200);
  const entra = async (usuario) => { const c = cliente(servidor.base); await c.login(usuario, '1234'); return c; };
  const atrasar = (cuanto) => db.prepare("UPDATE aperturas_caja SET fecha = datetime('now', 'localtime', ?) WHERE corte_id IS NULL").run(cuanto);
  return { db, lupita, vende, entra, atrasar };
}

test('se olvidó el corte y al día siguiente entra otra cajera', async (t) => {
  const { db, vende, entra, atrasar } = await preparar(t);
  atrasar('-24 hours');
  const raul = await entra('raul');

  await t.test('avisa qué turno se quedó sin corte', async () => {
    const { apertura, sin_corte: turno } = (await raul.get('/api/cortes/turno')).body;
    assert.equal(apertura, null);
    assert.equal(turno.usuario, 'Lupita');
    assert.equal(turno.fondo_caja, 500);
    assert.equal(turno.num_ventas, 4);
    assert.equal(turno.total_vendido, 302);
  });

  await t.test('no abre otra caja encima ni cobra sin haber decidido', async () => {
    const r = await raul.post('/api/cortes/apertura', { fondo_caja: 802, tipo_cambio: 18 });
    assert.equal(r.status, 409);
    assert.equal(r.body.codigo, 'FALTA_CORTE');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM aperturas_caja').get().n, 1);
    assert.equal((await vende(raul)).body.codigo, 'SIN_APERTURA');
  });

  await t.test('si sigue con ese turno: mismo fondo, tipo de cambio de hoy, y el corte cuadra', async () => {
    const mal = await raul.post('/api/cortes/apertura', { continuar: true, tipo_cambio: 0 });
    assert.equal(mal.status, 400);
    const r = await raul.post('/api/cortes/apertura', { continuar: true, tipo_cambio: 18.75 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.fondo_caja, 500);
    assert.equal(r.body.tipo_cambio, 18.75);
    const { apertura, sin_corte: turno } = (await raul.get('/api/cortes/turno')).body;
    assert.equal(apertura.id, r.body.id);
    assert.equal(turno, null, 'ya no vuelve a preguntar en el día');
    assert.equal((await vende(raul)).status, 200);
    const corte = await raul.post('/api/cortes', { efectivo_contado: 877.5 }); // 500 + 302 + 75.50
    assert.equal(corte.body.esperado, 877.5);
    assert.equal(corte.body.diferencia, 0);
    assert.equal(db.prepare("SELECT alerta FROM bitacora WHERE tipo = 'corte' ORDER BY id DESC LIMIT 1").get().alerta, 0, 'el jefe no recibe una alerta falsa');
  });

  await t.test('con el corte hecho ya no hay turno que seguir: se abre la caja', async () => {
    const r = await raul.post('/api/cortes/apertura', { continuar: true, tipo_cambio: 18 });
    assert.equal(r.status, 409);
    assert.equal(r.body.codigo, 'TURNO_CERRADO');
    assert.equal((await raul.post('/api/cortes/apertura', { fondo_caja: 300, tipo_cambio: 18 })).status, 200);
  });
});

test('se olvidó el corte y se hace antes de abrir la caja del día', async (t) => {
  const { vende, entra, atrasar } = await preparar(t);
  atrasar('-24 hours');
  const raul = await entra('raul');
  const corte = await raul.post('/api/cortes', { efectivo_contado: 802 });
  assert.equal(corte.status, 200, JSON.stringify(corte.body));
  assert.equal(corte.body.esperado, 802);
  assert.equal(corte.body.diferencia, 0);
  assert.equal((await raul.post('/api/cortes/apertura', { fondo_caja: 300, tipo_cambio: 18 })).status, 200);
  assert.equal((await vende(raul)).status, 200);
  assert.equal((await raul.get('/api/cortes/pendiente')).body.efectivo_esperado, 375.5, 'lo de ayer ya no cuenta');
});

test('la computadora se quedó prendida con la sesión de ayer', async (t) => {
  const { lupita, vende, atrasar } = await preparar(t);
  atrasar('-24 hours');
  const { apertura, sin_corte: turno } = (await lupita.get('/api/cortes/turno')).body;
  assert.equal(turno.num_ventas, 4, 'también a ella se le avisa');
  assert.ok(apertura.vence <= Date.now(), 'la pantalla sabe que ese turno ya es de otro día');
  assert.equal((await vende(lupita)).status, 200, 'una venta que ya se estaba cobrando no se detiene');
  const r = await lupita.post('/api/cortes/apertura', { continuar: true, tipo_cambio: 19 });
  assert.equal(r.body.id, apertura.id);
  assert.equal(r.body.tipo_cambio, 19);
  assert.ok(r.body.vence > Date.now());
  assert.equal((await lupita.get('/api/cortes/turno')).body.sin_corte, null);
});

test('un turno de otro día en el que no se cobró nada no estorba: se abre el de hoy', async (t) => {
  const { lupita, entra, atrasar } = await preparar(t, { vender: false });
  atrasar('-24 hours');
  const raul = await entra('raul');
  for (const caja of [lupita, raul]) {
    assert.deepEqual((await caja.get('/api/cortes/turno')).body, { apertura: null, sin_corte: null });
  }
  const nueva = await raul.post('/api/cortes/apertura', { fondo_caja: 300, tipo_cambio: 18 });
  assert.equal(nueva.status, 200, JSON.stringify(nueva.body));
  assert.equal(nueva.body.fondo_caja, 300);
  assert.equal((await lupita.get('/api/cortes/turno')).body.apertura.id, nueva.body.id, 'la otra sesión se une al de hoy');
  const corte = (await raul.post('/api/cortes', { efectivo_contado: 300 })).body;
  assert.equal(corte.diferencia, 0);
  assert.equal(corte.corte.apertura.fecha, nueva.body.fecha, 'el ticket dice cuándo se abrió el de hoy');
});

test('el que cierra después de la medianoche sigue en el mismo turno', async (t) => {
  const { db, lupita, vende, entra, atrasar } = await preparar(t);
  atrasar('-9 hours'); // aunque ya haya cambiado la fecha
  const raul = await entra('raul');
  const { apertura, sin_corte: turno } = (await raul.get('/api/cortes/turno')).body;
  assert.ok(apertura, 'se une sin preguntar');
  assert.equal(turno, null);
  assert.equal((await vende(raul)).status, 200);

  // Hasta cuándo es "el turno de hoy": la medianoche, y nunca antes de 10 horas
  const vence = async (fecha) => {
    db.prepare('UPDATE aperturas_caja SET fecha = ? WHERE corte_id IS NULL').run(fecha);
    return new Date((await lupita.get('/api/cortes/turno')).body.apertura.vence).toLocaleString('sv-SE');
  };
  assert.equal(await vence('2026-03-10 08:00:00'), '2026-03-11 00:00:00');
  assert.equal(await vence('2026-03-10 22:30:00'), '2026-03-11 08:30:00');
});
