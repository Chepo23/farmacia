'use strict';
// Buscar como se escribe en el mostrador (sin acentos ni ñ, con las palabras en cualquier orden) y leer códigos
// de 12 dígitos con lectores que les ponen un 0 al inicio: con internet, sin internet, en una sola computadora
// y en el celular.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, escenarioLocal, entrar } = require('../helpers/escenario');
const { crearNube } = require('../helpers/nube');

const DOCE = '012345678905'; // código de 12 dígitos (UPC)
const PRODUCTOS = [
  { id: 1, codigo_barras: '7501000000017', descripcion: 'DICLOFENACO SÓDICO 1% GEL C/60 G', departamento: 'Analgésicos' },
  { id: 2, codigo_barras: '7501000000024', descripcion: 'DICLOFENACO 100 MG C/20 TABS', departamento: 'Analgésicos' },
  { id: 3, codigo_barras: '7501000000031', descripcion: 'PAÑALES ETAPA 4 C/40', departamento: 'Bebés' },
  { id: 4, codigo_barras: '7501000000048', descripcion: 'ÁCIDO FÓLICO 5 MG C/20', departamento: 'Vitaminas' },
  { id: 5, codigo_barras: DOCE, descripcion: 'JABÓN DE COCO', departamento: 'Higiene' },
  { id: 6, codigo_barras: '0745678901234', descripcion: 'TALCO PARA PIES', departamento: 'Higiene' }, // 13 dígitos que empiezan con 0
  { id: 7, codigo_barras: '7501000000055', descripcion: 'GEL ANTIBACTERIAL CON DICLOFENACO', departamento: 'Higiene' },
];

// buscar(texto) -> descripciones; codigo(texto) -> descripción o null
async function comprobar(t, donde, { buscar, codigo }) {
  await t.test(`${donde}: nombres`, async () => {
    assert.deepEqual(await buscar('diclofenaco gel'), ['DICLOFENACO SÓDICO 1% GEL C/60 G', 'GEL ANTIBACTERIAL CON DICLOFENACO']);
    assert.deepEqual(await buscar('panales'), ['PAÑALES ETAPA 4 C/40']);
    assert.deepEqual(await buscar('Pañales 40'), ['PAÑALES ETAPA 4 C/40']);
    assert.deepEqual(await buscar('acido folico'), ['ÁCIDO FÓLICO 5 MG C/20']);
    assert.deepEqual(await buscar('ÁCIDO'), ['ÁCIDO FÓLICO 5 MG C/20']);
    assert.deepEqual(await buscar('sodico  gel'), ['DICLOFENACO SÓDICO 1% GEL C/60 G']);
    assert.deepEqual(await buscar('diclofenaco 100mg'), ['DICLOFENACO 100 MG C/20 TABS']);
    assert.deepEqual(await buscar('jabon'), ['JABÓN DE COCO']);
    assert.deepEqual(await buscar('diclofenaco jarabe'), []);
    assert.deepEqual(await buscar('x,y "(z)" \\ %'), []);
  });
  await t.test(`${donde}: lo que dice el texto tal cual va primero`, async () => {
    assert.equal((await buscar('gel antibacterial'))[0], 'GEL ANTIBACTERIAL CON DICLOFENACO');
    assert.deepEqual(await buscar('diclofenaco'), ['DICLOFENACO 100 MG C/20 TABS', 'DICLOFENACO SÓDICO 1% GEL C/60 G', 'GEL ANTIBACTERIAL CON DICLOFENACO']);
  });
  await t.test(`${donde}: códigos con y sin el 0 del inicio`, async () => {
    for (const leido of [DOCE, `0${DOCE}`]) {
      assert.equal(await codigo(leido), 'JABÓN DE COCO', leido);
      assert.deepEqual(await buscar(leido), ['JABÓN DE COCO'], leido);
    }
    for (const leido of ['0745678901234', '745678901234']) {
      assert.equal(await codigo(leido), 'TALCO PARA PIES', leido);
      assert.equal((await buscar(leido))[0], 'TALCO PARA PIES', leido);
    }
    assert.equal(await codigo('7501000000017'), 'DICLOFENACO SÓDICO 1% GEL C/60 G');
    assert.equal(await codigo('07501000000017'), null, 'solo es igual el de 12 dígitos');
    assert.equal(await codigo('999999999999'), null);
    assert.deepEqual(await buscar('00000002'), ['DICLOFENACO 100 MG C/20 TABS'], 'una parte del código');
  });
}

const enCaja = (caja) => ({
  buscar: async (q) => (await caja.get(`/api/productos/buscar?q=${encodeURIComponent(q)}`)).body.map((p) => p.descripcion),
  codigo: async (c) => {
    const r = await caja.get(`/api/productos/codigo/${encodeURIComponent(c)}`);
    return r.status === 404 ? null : r.body.descripcion;
  },
});

test('buscar productos con la central', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['norte'] });
  t.after(cerrarTodo);
  const alta = (p) => central.db.prepare(`INSERT INTO productos (id, codigo_barras, descripcion, departamento, precio_costo, precio_venta)
    VALUES (@id, @codigo_barras, @descripcion, @departamento, 10, 20)`).run(p);
  PRODUCTOS.forEach(alta);
  const caja = await entrar(servidores.norte.base, 'cajero2', '1234');
  const { buscar, codigo } = enCaja(caja);

  await t.test('lo que se dio de alta hace un momento en otra farmacia, aunque esta computadora no tenga su copia', async () => {
    alta({ id: 20, codigo_barras: '7501000000208', descripcion: 'SUERO ORAL SABOR COCO', departamento: 'Sueros' });
    assert.deepEqual(await buscar('suero coco'), ['SUERO ORAL SABOR COCO']);
    central.db.prepare('UPDATE productos SET activo = 0 WHERE id = 20').run();
    assert.deepEqual(await buscar('suero coco'), []);
  });
  await caja.get('/api/productos?limite=1000'); // la copia de esta computadora queda completa (como a los 10 minutos)
  await comprobar(t, 'con internet', { buscar, codigo });

  await t.test('manda lo que dice hoy la central, no la copia', async () => {
    central.db.prepare("UPDATE productos SET descripcion = 'PAÑAL ADULTO', precio_venta = 33 WHERE id = 3").run();
    assert.deepEqual(await buscar('panales'), []);
    const [p] = (await caja.get('/api/productos/buscar?q=adulto panal')).body;
    assert.deepEqual([p.descripcion, p.precio_venta], ['PAÑAL ADULTO', 33]);
    central.db.prepare("UPDATE productos SET descripcion = 'PAÑALES ETAPA 4 C/40', precio_venta = 20 WHERE id = 3").run();
    await buscar('adulto panal');
    assert.deepEqual(await buscar('panales'), ['PAÑALES ETAPA 4 C/40']);
  });

  await t.test('en Productos también se puede por departamento', async () => {
    const lista = async (q, departamento) => (await caja.get(`/api/productos?q=${encodeURIComponent(q)}&departamento=${encodeURIComponent(departamento)}`)).body.map((p) => p.id);
    assert.deepEqual(await lista('gel diclofenaco', 'Higiene'), [7]);
    assert.deepEqual(await lista('jabon', 'Higiene'), [5]);
    assert.deepEqual(await lista('jabon', 'Analgésicos'), []);
  });

  await t.test('muchos parecidos: se respeta el límite y se encuentran todos los que caben', async () => {
    const insertar = central.db.prepare("INSERT INTO productos (id, codigo_barras, descripcion, precio_venta) VALUES (?, NULL, ?, 10)");
    central.db.transaction(() => { for (let i = 0; i < 200; i += 1) insertar.run(1000 + i, `LECHE EN POLVO ${1000 + i} BEBÉ`); })();
    await caja.get('/api/productos?limite=1000');
    assert.equal((await buscar('bebe leche')).length, 50);
    const todos = (await caja.get('/api/productos?q=bebe leche&limite=1000')).body;
    assert.equal(todos.length, 200);
    assert.equal(todos[0].descripcion, 'LECHE EN POLVO 1000 BEBÉ');
  });

  await t.test('un producto con el mismo código (con el 0) no se da de alta dos veces', async () => {
    const r = await caja.post('/api/productos', { descripcion: 'JABON OTRA VEZ', codigo_barras: `0${DOCE}`, precio_venta: 10 });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.match(r.body.error, /Ya existe/);
  });

  const nube = await crearNube(central);
  const token = await nube.vincular(2);
  const celular = (ruta) => nube.pedir('GET', ruta, { token });
  await comprobar(t, 'en el celular', {
    buscar: async (q) => (await celular(`/api/productos/buscar?q=${encodeURIComponent(q)}`)).body.map((p) => p.descripcion),
    codigo: async (c) => {
      const r = await celular(`/api/productos/codigo/${encodeURIComponent(c)}`);
      return r.status === 404 ? null : r.body.descripcion;
    },
  });
  await t.test('en el celular tampoco se da de alta dos veces', async () => {
    const r = await nube.pedir('POST', '/api/productos', { token, cuerpo: { descripcion: 'TALCO OTRA VEZ', codigo_barras: '745678901234', precio_venta: 10 } });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.match(r.body.error, /Ya existe/);
  });

  central.simularCaida(true);
  await comprobar(t, 'sin internet', { buscar, codigo });
});

test('buscar productos en una sola computadora', async (t) => {
  const { servidor, cerrarTodo } = await escenarioLocal();
  t.after(cerrarTodo);
  const admin = await entrar(servidor.base, 'admin', 'admin');
  for (const { id, ...p } of PRODUCTOS) assert.equal((await admin.post('/api/productos', { ...p, precio_costo: 10, precio_venta: 20 })).status, 200, String(id));
  await comprobar(t, 'sin central', enCaja(admin));
  await t.test('sin escribir nada salen los primeros, por nombre', async () => {
    const lista = (await admin.get('/api/productos?limite=3')).body.map((p) => p.descripcion);
    assert.equal(lista.length, 3);
  });
  await t.test('un producto con el mismo código (con o sin el 0) no se da de alta dos veces', async () => {
    for (const codigo of [`0${DOCE}`, '745678901234', DOCE]) {
      const r = await admin.post('/api/productos', { descripcion: 'OTRA VEZ', codigo_barras: codigo, precio_venta: 10 });
      assert.equal(r.status, 400, codigo);
      assert.match(r.body.error, /Ya existe/);
    }
  });
});
