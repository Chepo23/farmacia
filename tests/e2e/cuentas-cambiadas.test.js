'use strict';
// Lo que se le cambia a una cuenta en la central (baja, contraseña, rol, sucursal) llega a las computadoras donde esa
// persona ya tenía la sesión abierta. Antes, un empleado dado de baja seguía trabajando en otra farmacia hasta 12 horas.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar } = require('../helpers/escenario');
const { cliente } = require('../helpers/servidor');
const { esperar, hasta } = require('../helpers/temporal');

const CADA_MS = 250;

test('las cuentas que cambian en la central', async (t) => {
  const e = await escenarioCentral({ computadoras: ['central', 'norte'], envExtra: { FARMACIA_CUENTAS_MS: String(CADA_MS) } });
  t.after(() => e.cerrarTodo());
  const { db } = e.central;
  const { hashPassword } = require('../../src/passwords');
  const agregar = db.prepare("INSERT INTO usuarios_central (nombre, usuario, password_hash, rol, sucursal_id, activo) VALUES (?, ?, ?, ?, 2, 1)");
  const clave = hashPassword('1234');
  const nuevo = (usuario, rol = 'cajero') => Number(agregar.run(`Persona ${usuario}`, usuario, clave, rol).lastInsertRowid);
  db.prepare("INSERT INTO productos (id, codigo_barras, descripcion, precio_venta, usa_inventario, activo) VALUES (1, '7501', 'Producto', 10, 1, 1)").run();
  db.prepare('INSERT INTO inventario (producto_id, sucursal_id, existencia) VALUES (1, 2, 20)').run();
  const hay = () => db.prepare('SELECT existencia FROM inventario WHERE producto_id = 1 AND sucursal_id = 2').get().existencia;
  const norte = e.servidores.norte.base;
  const admin = await entrar(e.servidores.central.base, 'admin', 'admin', { caja: false });
  const sesionEnNorte = async (usuario, password = '1234') => { const c = cliente(norte); await c.login(usuario, password); return c; };
  const entraEnNorte = async (usuario, password) => (await fetch(`${norte}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario, password }),
  })).status === 200;
  const cerrada = (c) => hasta(async () => (await c.get('/api/auth/yo')).status === 401, 'la sesión sigue abierta');
  const datosDe = (id) => { const u = db.prepare('SELECT nombre, usuario, rol, sucursal_id FROM usuarios_central WHERE id = ?').get(id); return u; };

  await t.test('dar de baja a un empleado cierra la sesión que tenía abierta en otra farmacia', async () => {
    const id = nuevo('ana');
    const ana = await sesionEnNorte('ana');
    assert.equal((await ana.post('/api/productos/1/inventario', { tipo: 'salida', cantidad: 1 })).status, 200);
    assert.equal((await admin.del(`/api/admin/usuarios/${id}`)).status, 200);
    await cerrada(ana);
    const r = await ana.post('/api/productos/1/inventario', { tipo: 'salida', cantidad: 5 });
    assert.equal(r.status, 401);
    assert.equal(r.body.codigo, 'CUENTA_CAMBIO', 'la pantalla sabe por qué se cerró');
    assert.equal(hay(), 19, 'después de la baja ya no movió el inventario');
    assert.equal(await entraEnNorte('ana', '1234'), false);
  });

  await t.test('con la contraseña, el rol o la sucursal cambiados hay que volver a entrar; con el nombre, no', async () => {
    const id = nuevo('beto', 'admin');
    let beto = await sesionEnNorte('beto');
    assert.equal((await admin.put(`/api/admin/usuarios/${id}`, { ...datosDe(id), nombre: 'Beto "El Güero"' })).status, 200);
    await hasta(async () => (await beto.get('/api/auth/yo')).body.nombre === 'Beto "El Güero"', 'no llegó el nombre nuevo');

    await admin.put(`/api/admin/usuarios/${id}`, { ...datosDe(id), password: 'otra99' });
    await cerrada(beto);
    assert.equal(await entraEnNorte('beto', '1234'), false, 'la contraseña anterior ya no sirve');
    beto = await sesionEnNorte('beto', 'otra99');
    assert.equal((await beto.get('/api/movimientos')).status, 200, 'es administrador');

    await admin.put(`/api/admin/usuarios/${id}`, { ...datosDe(id), rol: 'cajero' });
    await cerrada(beto);
    beto = await sesionEnNorte('beto', 'otra99');
    assert.equal((await beto.get('/api/movimientos')).status, 403, 'ya no es administrador');

    await admin.put(`/api/admin/usuarios/${id}`, { ...datosDe(id), sucursal_id: 3 });
    await cerrada(beto);
    beto = await sesionEnNorte('beto', 'otra99');
    assert.equal((await beto.get('/api/auth/yo')).body.sucursal_id, 3);
  });

  await t.test('sin internet, un dado de baja ya no entra con la copia de su contraseña', async () => {
    const id = nuevo('caro');
    const caro = await sesionEnNorte('caro');
    await caro.post('/api/auth/logout'); // no tiene la sesión abierta: se revisa con todas las demás
    await admin.del(`/api/admin/usuarios/${id}`);
    await esperar(CADA_MS * 12);
    e.central.simularCaida(true);
    try {
      assert.equal(await entraEnNorte('caro', '1234'), false);
      assert.equal(await entraEnNorte('cajero2', '1234'), false, 'esta computadora no lo conoce');
    } finally {
      e.central.simularCaida(false);
    }
  });

  await t.test('la baja que se hizo mientras no había internet se aplica cuando vuelve', async () => {
    const id = nuevo('dani');
    const dani = await sesionEnNorte('dani');
    e.central.simularCaida(true);
    db.prepare('UPDATE usuarios_central SET activo = 0 WHERE id = ?').run(id);
    await dani.get('/api/admin/sucursales');
    await esperar(CADA_MS * 3);
    assert.equal((await dani.get('/api/auth/yo')).status, 200, 'sin internet nadie pierde la sesión');
    e.central.simularCaida(false);
    await cerrada(dani);
  });

  await t.test('una central que contesta raro no saca a nadie', async () => {
    nuevo('eva');
    const eva = await sesionEnNorte('eva');
    e.central.simularFalla({ status: 200, cuerpo: '[]' }, (metodo, ruta) => ruta.startsWith('/rest/v1/usuarios_central'));
    await esperar(CADA_MS * 4);
    e.central.simularFalla({ status: 500, cuerpo: '{"message":"error"}' }, (metodo, ruta) => ruta.startsWith('/rest/v1/usuarios_central'));
    await esperar(CADA_MS * 4);
    e.central.simularFalla(null);
    assert.equal((await eva.get('/api/auth/yo')).status, 200);
  });

  await t.test('dar de baja una farmacia cierra las sesiones de sus usuarios', async () => {
    nuevo('fer');
    const fer = await sesionEnNorte('fer');
    assert.equal((await admin.del('/api/admin/sucursales/2')).status, 200);
    await cerrada(fer);
  });
});
