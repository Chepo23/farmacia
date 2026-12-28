'use strict';
// Los datos del ticket (nombre del negocio, lema, RFC general, mensajes) y la dirección de la app del celular
// son los mismos en todas las farmacias: viven en la central, los cambia el administrador de la central y cada
// computadora guarda una copia para imprimir aunque no haya internet. El ancho del papel es de cada computadora.
// Si la central todavía no tiene la tabla "configuracion", todo se guarda en cada computadora, como antes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar } = require('../helpers/escenario');

// Que cada consulta vuelva a preguntar a la central (en la farmacia es cada 5 minutos)
const envExtra = { FARMACIA_CONFIG_REFRESCO_MS: '1' };

async function adminDeNorte(admin, servidores) {
  const r = await admin.post('/api/admin/usuarios', { nombre: 'Admin Norte', usuario: 'adminnorte', password: 'norte1234', rol: 'admin', sucursal_id: 2 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return entrar(servidores.norte.base, 'adminnorte', 'norte1234', { caja: false });
}

test('los datos del ticket se comparten desde la central', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central', 'norte'], envExtra });
  t.after(cerrarTodo);
  const admin = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });
  const norte = await adminDeNorte(admin, servidores);

  await t.test('lo que guarda el administrador de la central sale en todas las farmacias', async () => {
    const r = await admin.put('/api/config', {
      negocio_nombre: 'Farmacia San Francisco 2', ticket_pie: 'Abierto de 8 a 10', url_movil: 'https://farmacia-prueba.pages.dev/', ticket_ancho: '58',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.compartida, true);
    const filas = Object.fromEntries(central.db.prepare('SELECT clave, valor FROM configuracion').all().map((f) => [f.clave, f.valor]));
    assert.deepEqual(filas, { negocio_nombre: 'Farmacia San Francisco 2', ticket_pie: 'Abierto de 8 a 10', url_movil: 'https://farmacia-prueba.pages.dev' });
    const enNorte = (await norte.get('/api/config')).body;
    assert.equal(enNorte.compartida, true);
    assert.deepEqual([enNorte.negocio_nombre, enNorte.ticket_pie, enNorte.url_movil, enNorte.ticket_ancho],
      ['Farmacia San Francisco 2', 'Abierto de 8 a 10', 'https://farmacia-prueba.pages.dev', '80'], 'el ancho del papel no se comparte');
    // El enlace para vincular un celular en esa farmacia ya trae la dirección de la app
    const cajero = await entrar(servidores.norte.base, 'cajero2', '1234', { caja: false });
    const vinculo = await cajero.post('/api/celulares/vincular', {});
    assert.equal(vinculo.status, 200, JSON.stringify(vinculo.body));
    assert.match(vinculo.body.url, /^https:\/\/farmacia-prueba\.pages\.dev\/#vincular=/);
  });

  await t.test('el administrador de una farmacia solo cambia el ancho del papel', async () => {
    const intento = await norte.put('/api/config', { negocio_nombre: 'Farmacia Norte' });
    assert.equal(intento.status, 403);
    assert.equal(intento.body.codigo, 'CONFIG_DE_LA_CENTRAL');
    assert.match(intento.body.error, /solo el administrador de la central/);
    // El formulario manda todo: lo que no cambió no cuenta
    const actual = (await norte.get('/api/config')).body;
    const r = await norte.put('/api/config', { ...actual, ticket_ancho: '76' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.ticket_ancho, '76');
    assert.equal((await admin.get('/api/config')).body.ticket_ancho, '58', 'cada computadora tiene su ancho');
    assert.equal(central.db.prepare("SELECT COUNT(*) AS n FROM configuracion WHERE clave = 'ticket_ancho'").get().n, 0);
  });

  await t.test('sin internet, cada farmacia imprime con su copia y el ancho se sigue cambiando', async () => {
    central.simularCaida(true);
    try {
      const enNorte = await norte.get('/api/config');
      assert.equal(enNorte.status, 200);
      assert.equal(enNorte.body.negocio_nombre, 'Farmacia San Francisco 2');
      assert.equal((await norte.put('/api/config', { ticket_ancho: '80' })).status, 200);
      const sinRed = await admin.put('/api/config', { negocio_nombre: 'Otro nombre' });
      assert.equal(sinRed.status, 503);
      assert.match(sinRed.body.error, /no hay conexión/);
      assert.equal((await admin.get('/api/config')).body.negocio_nombre, 'Farmacia San Francisco 2', 'no se guardó a medias');
    } finally {
      central.simularCaida(false);
    }
  });

  await t.test('un cambio en la central llega a la farmacia', async () => {
    central.db.prepare("UPDATE configuracion SET valor = 'Lema nuevo' WHERE clave = 'ticket_pie'").run();
    let pie = '';
    for (let i = 0; i < 20 && pie !== 'Lema nuevo'; i += 1) {
      pie = (await norte.get('/api/config')).body.ticket_pie;
      if (pie !== 'Lema nuevo') await new Promise((listo) => setTimeout(listo, 300));
    }
    assert.equal(pie, 'Lema nuevo');
  });
});

test('si la central todavía no tiene la tabla, cada computadora guarda los suyos como antes', async (t) => {
  const { servidores, cerrarTodo } = await escenarioCentral({
    computadoras: ['central', 'norte'], envExtra, centralOpciones: { sinTablas: ['configuracion'] },
  });
  t.after(cerrarTodo);
  const admin = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });
  const norte = await adminDeNorte(admin, servidores);

  const r = await norte.put('/api/config', { negocio_nombre: 'Farmacia Norte', ticket_ancho: '58' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.compartida, false);
  assert.equal(r.body.negocio_nombre, 'Farmacia Norte');
  const enCentral = await admin.put('/api/config', { negocio_nombre: 'Farmacia Central' });
  assert.equal(enCentral.status, 200, JSON.stringify(enCentral.body));
  assert.equal((await norte.get('/api/config')).body.negocio_nombre, 'Farmacia Norte');
});
