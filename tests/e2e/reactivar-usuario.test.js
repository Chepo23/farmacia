'use strict';
// Un empleado dado de baja se puede reactivar con su mismo historial; si se intenta darlo de alta otra vez con su mismo
// usuario, el sistema lo dice (en lugar de "ya existe") para reactivarlo.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar } = require('../helpers/escenario');
const { cliente } = require('../helpers/servidor');

const esperar = (ms) => new Promise((listo) => setTimeout(listo, ms));

test('reactivar a un empleado dado de baja', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central'] });
  t.after(cerrarTodo);
  const admin = await entrar(servidores.central.base, 'admin', 'admin', { caja: false });
  const pepe = { nombre: 'José Pérez', usuario: 'pepe', password: 'clave1', rol: 'cajero', sucursal_id: 2 };

  const alta = await admin.post('/api/admin/usuarios', pepe);
  assert.equal(alta.status, 200, JSON.stringify(alta.body));
  const id = alta.body.id;
  assert.equal((await admin.del(`/api/admin/usuarios/${id}`)).status, 200);
  assert.ok(!(await admin.get('/api/admin/usuarios')).body.some((u) => u.id === id), 'la lista normal no lo trae');
  const conBajas = (await admin.get('/api/admin/usuarios?bajas=1')).body.find((u) => u.id === id);
  assert.equal(conBajas?.activo, 0, 'con "Ver dados de baja" sí sale');

  // Darlo de alta otra vez con el mismo usuario: se ofrece reactivarlo
  const otraVez = await admin.post('/api/admin/usuarios', pepe);
  assert.equal(otraVez.status, 409, JSON.stringify(otraVez.body));
  assert.deepEqual([otraVez.body.codigo, otraVez.body.id], ['USUARIO_DADO_DE_BAJA', id]);

  // Se reactiva con su mismo id, como administrador y con contraseña nueva
  const r = await admin.post(`/api/admin/usuarios/${id}/reactivar`, { ...pepe, password: 'clave2', rol: 'admin' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const activo = (await admin.get('/api/admin/usuarios')).body.find((u) => u.id === id);
  assert.deepEqual([activo?.rol, activo?.activo], ['admin', 1]);
  assert.equal(central.db.prepare('SELECT activo FROM usuarios_central WHERE id = ?').get(id).activo, 1);
  const entra = cliente(servidores.central.base);
  assert.equal((await entra.login('pepe', 'clave2')).status, 200, 'entra con la contraseña nueva');
  assert.equal((await admin.post(`/api/admin/usuarios/${id}/reactivar`, {})).status, 400, 'ya está activo');

  let registro;
  for (let i = 0; i < 40 && !registro; i += 1) {
    registro = central.db.prepare("SELECT descripcion FROM bitacora WHERE tipo = 'usuario_reactivado'").get();
    if (!registro) await esperar(200);
  }
  assert.match(registro?.descripcion || '', /José Pérez \(pepe\), administrador de Sucursal Norte/);
});
