'use strict';
// La apertura de caja: el fondo se escribe (vacío no es cero), un tipo de cambio de 185 en vez de 18.50 se
// pregunta, un código escaneado no es dinero, y lo que se escribió mal se corrige y el jefe lo ve.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar } = require('../helpers/escenario');

const CODIGO = 7501000000011; // un código de barras escaneado en un campo de dinero

async function esperarQue(condicion, que) {
  for (let i = 0; i < 80; i += 1) {
    if (await condicion()) return;
    await new Promise((listo) => setTimeout(listo, 100));
  }
  throw new Error(`No se cumplió: ${que}`);
}

test('apertura de caja: no acepta descuidos y se puede corregir', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['norte'] });
  t.after(cerrarTodo);
  const caja = await entrar(servidores.norte.base, 'cajero2', '1234', { caja: false });
  const abrir = (body) => caja.post('/api/cortes/apertura', body);
  const corregir = (body) => caja.put('/api/cortes/apertura', body);
  const abierta = async () => (await caja.get('/api/cortes/turno')).body.apertura;
  const cambios = () => central.db.prepare("SELECT descripcion, alerta FROM bitacora WHERE tipo = 'apertura_corregida' ORDER BY id").all();

  await t.test('el fondo y el tipo de cambio hay que escribirlos', async () => {
    for (const fondo_caja of ['', null, undefined, '  ', 'abc', -5]) {
      const r = await abrir({ fondo_caja, tipo_cambio: 18.5 });
      assert.equal(r.status, 400, `fondo ${fondo_caja}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.codigo, 'FONDO');
    }
    for (const tipo_cambio of ['', null, undefined, 0, -1, 5000]) {
      const r = await abrir({ fondo_caja: 500, tipo_cambio });
      assert.equal(r.status, 400, `dólar ${tipo_cambio}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.codigo, 'TIPO_CAMBIO');
    }
    assert.equal(await abierta(), null);
  });

  await t.test('un código escaneado no es un fondo', async () => {
    const r = await abrir({ fondo_caja: CODIGO, tipo_cambio: 18.5 });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /escaneó/);
    assert.equal(await abierta(), null);
  });

  await t.test('185 en vez de 18.50 se pregunta antes de abrir', async () => {
    const r = await abrir({ fondo_caja: 500, tipo_cambio: 185 });
    assert.equal(r.status, 409);
    assert.equal(r.body.codigo, 'CONFIRMAR_TIPO_CAMBIO');
    assert.match(r.body.error, /185\.00/);
    assert.equal(await abierta(), null);
    // La primera vez no hay con qué comparar: si insiste, se abre
    assert.equal((await abrir({ fondo_caja: 500, tipo_cambio: 185, confirmado: true })).body.tipo_cambio, 185);
  });

  await t.test('se corrige con la caja abierta y el jefe lo ve, con lo de antes', async () => {
    assert.equal((await corregir({ fondo_caja: '', tipo_cambio: 18.5 })).status, 400);
    assert.equal((await corregir({ fondo_caja: CODIGO, tipo_cambio: 18.5 })).status, 400);
    assert.equal((await corregir({ fondo_caja: 500, tipo_cambio: 1.85 })).body.codigo, 'CONFIRMAR_TIPO_CAMBIO');
    const r = await corregir({ fondo_caja: 500, tipo_cambio: 18.5 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.fondo_caja, r.body.tipo_cambio], [500, 18.5]);
    assert.ok(r.body.vence > Date.now(), 'trae a qué hora deja de ser el turno de hoy');
    const fondo = await corregir({ fondo_caja: '650.50', tipo_cambio: '18.50' });
    assert.equal(fondo.body.fondo_caja, 650.5);
    assert.equal((await caja.get('/api/cortes/pendiente')).body.efectivo_esperado, 650.5, 'el corte usa el fondo corregido');
    assert.equal((await corregir({ fondo_caja: 650.5, tipo_cambio: 18.5 })).status, 200);
    await esperarQue(() => cambios().length === 2, 'que suban los dos cambios');
    assert.match(cambios()[0].descripcion, /tipo de cambio \$185\.00 → \$18\.50/);
    assert.equal(cambios()[0].alerta, 0, 'el tipo de cambio no mueve lo que debe haber en la caja');
    assert.match(cambios()[1].descripcion, /fondo de caja \$500\.00 → \$650\.50/);
    assert.equal(cambios()[1].alerta, 1);
  });

  await t.test('en el corte y en las entradas de efectivo tampoco entra un código', async () => {
    assert.equal((await caja.post('/api/cortes', { efectivo_contado: CODIGO })).status, 400);
    assert.equal((await caja.post('/api/cortes/movimientos', { tipo: 'entrada', monto: CODIGO, concepto: 'cambio' })).status, 400);
    assert.equal((await caja.post('/api/cortes/movimientos', { tipo: 'entrada', monto: 50, concepto: 'cambio' })).status, 200);
    assert.equal((await caja.post('/api/cortes', { efectivo_contado: 700.5 })).body.diferencia, 0);
  });

  await t.test('la siguiente apertura se compara con la anterior', async () => {
    assert.equal((await corregir({ fondo_caja: 1, tipo_cambio: 18 })).body.codigo, 'SIN_APERTURA', 'con el corte hecho ya no hay qué corregir');
    const raro = await abrir({ fondo_caja: 0, tipo_cambio: 185 });
    assert.equal(raro.body.codigo, 'CONFIRMAR_TIPO_CAMBIO');
    assert.match(raro.body.error, /18\.50.*185\.00/);
    const r = await abrir({ fondo_caja: 0, tipo_cambio: 19.2 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.fondo_caja, 0, 'si de verdad abre sin dinero, se escribe 0');
  });
});
