'use strict';
// El ticket de cada farmacia: su dirección, su teléfono y su RFC (se capturan en Administración →
// Sucursales o los pone el arranque con Eleventa), guardados en la central y copiados a cada computadora.
// Si una farmacia no tiene RFC, va el general de Configuración.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { escenarioCentral, entrar } = require('../helpers/escenario');

const esperar = (ms) => new Promise((listo) => setTimeout(listo, ms));

test('el RFC de cada farmacia', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central', 'norte'] });
  t.after(cerrarTodo);
  const admin = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });
  const norte = { nombre: 'Sucursal Norte', direccion: 'Calle Norte 20', telefono: '6530000002' };

  await t.test('se captura en Administración y queda en el registro de cambios', async () => {
    const malo = await admin.put('/api/admin/sucursales/2', { ...norte, rfc: 'ABC123' });
    assert.equal(malo.status, 400);
    assert.match(malo.body.error, /12 o 13 letras/);
    const r = await admin.put('/api/admin/sucursales/2', { ...norte, rfc: 'xaxx010101000 ' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(central.db.prepare('SELECT rfc FROM sucursales WHERE id = 2').get().rfc, 'XAXX010101000');
    // Si no viene el RFC (por ejemplo, desde una computadora con la versión anterior), no se borra
    assert.equal((await admin.put('/api/admin/sucursales/2', { ...norte, direccion: 'Calle Norte 21' })).status, 200);
    assert.deepEqual({ ...central.db.prepare('SELECT rfc, direccion FROM sucursales WHERE id = 2').get() }, { rfc: 'XAXX010101000', direccion: 'Calle Norte 21' });
    let cambio;
    for (let i = 0; i < 40 && !cambio; i += 1) {
      cambio = central.db.prepare("SELECT descripcion FROM bitacora WHERE tipo = 'sucursal_cambio' AND descripcion LIKE '%RFC%'").get();
      if (!cambio) await esperar(200);
    }
    assert.equal(cambio?.descripcion, 'Sucursal Norte: RFC "" → "XAXX010101000"');
  });

  await t.test('la computadora de la farmacia lo copia y lo tiene aunque no haya internet', async () => {
    const cajero = await entrar(servidores.norte.base, 'cajero2', '1234', { caja: false });
    const lista = await cajero.get('/api/admin/sucursales');
    assert.equal(lista.body.find((s) => s.id === 2).rfc, 'XAXX010101000');
    const local = new Database(servidores.norte.dbPath, { readonly: true });
    try {
      assert.deepEqual({ ...local.prepare('SELECT rfc, direccion FROM sucursales WHERE id = 2').get() }, { rfc: 'XAXX010101000', direccion: 'Calle Norte 21' });
      assert.equal(local.prepare('SELECT rfc FROM sucursales WHERE id = 1').get().rfc, '', 'la central todavía no tiene el suyo: va el general');
    } finally {
      local.close();
    }
  });

  await t.test('el ticket trae el agradecimiento y el horario de las farmacias', async () => {
    const config = (await admin.get('/api/config')).body;
    assert.deepEqual([config.ticket_mensaje, config.ticket_pie, config.ticket_aviso, config.negocio_rfc],
      ['¡Gracias por su preferencia!', 'Horario: 9 a.m. a 9 p.m. todos los días', 'Facturamos de martes a viernes', 'RIMA840116U87']);
    // El aviso se puede cambiar en Configuración
    const cambiado = await admin.put('/api/config', { ticket_aviso: 'Facturamos de martes a viernes, de 9 a 2' });
    assert.equal(cambiado.body.ticket_aviso, 'Facturamos de martes a viernes, de 9 a 2');
  });
});
