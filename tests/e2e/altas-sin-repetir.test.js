'use strict';
// Se corta el internet justo al guardar algo nuevo: no se sabe si quedó. Guardarlo otra vez no lo repite.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, escenarioLocal, entrar } = require('../helpers/escenario');
const { iniciarServidor } = require('../helpers/servidor');
const { esperar } = require('../helpers/temporal');
const { internetPropio } = require('../helpers/cortes');

const NORTE = 2;
const envExtra = { CENTRAL_ESPERA_CAIDA_MS: '250', CENTRAL_ESPERA_ACLARAR_MS: '400' };

const COTIZACION = { destino_sucursal_id: NORTE, cliente: 'Consultorio Ruiz', renglones: [{ producto_id: 101, cantidad: 4 }, { producto_id: 102, cantidad: 2 }] };

// n: para que cada caso guarde uno distinto. corregido: lo que se corrigió antes de guardarlo la segunda vez.
// porPartes: se guarda en varios pasos; lo que quedó incompleto se quita y hay que guardarla otra vez.
const ALTAS = {
  'un producto con sus piezas': {
    ruta: '/api/productos', entra: 'POST productos ', con: (n) => ({
      codigo_barras: `75020000000${n}`, descripcion: `Suero ${n}`, precio_costo: 10, precio_venta: 25, existencia_inicial: 5,
    }),
    corregido: { precio_venta: 28 },
    hay: (db, n) => db.prepare('SELECT id, precio_venta FROM productos WHERE codigo_barras = ?').all(`75020000000${n}`),
    revisar(db, { id, precio_venta }, repetido) {
      assert.equal(precio_venta, repetido ? 28 : 25);
      assert.deepEqual(db.prepare('SELECT sucursal_id, existencia FROM inventario WHERE producto_id = ?').all(id), [{ sucursal_id: 1, existencia: 5 }]);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM movimientos_inventario WHERE producto_id = ?').get(id).n, 1, 'las piezas entraron una vez');
    },
    otra: /Ya existe un producto con ese código de barras/,
  },
  'un usuario': {
    ruta: '/api/admin/usuarios', entra: 'POST usuarios_central ', con: (n) => ({
      nombre: `Cajera ${n}`, usuario: `cajera${n}`, password: 'abcd', rol: 'cajero', sucursal_id: NORTE,
    }),
    corregido: { password: 'efgh' },
    hay: (db, n) => db.prepare('SELECT id, usuario FROM usuarios_central WHERE usuario LIKE ?').all(`cajera${n}%`),
    revisar: (db, { usuario }, repetido, base) => entrar(base, usuario, repetido ? 'efgh' : 'abcd', { caja: false }),
    otra: /Ese nombre de usuario ya existe/,
  },
  'una sucursal': {
    ruta: '/api/admin/sucursales', entra: 'POST sucursales ', con: (n) => ({ nombre: `Sucursal ${n}`, direccion: 'Calle 1' }),
    corregido: { direccion: 'Calle 1 y 2' },
    hay: (db, n) => db.prepare('SELECT id, direccion FROM sucursales WHERE nombre = ?').all(`Sucursal ${n}`),
    revisar: (db, { direccion }, repetido) => assert.equal(direccion, repetido ? 'Calle 1 y 2' : 'Calle 1'),
    otra: /Ya hay una sucursal que se llama "Sucursal \d"/,
  },
  'una cotización': {
    ruta: '/api/cotizaciones', porPartes: true, entra: 'POST cotizaciones ', con: (n) => ({ ...COTIZACION, nota: `Caso ${n}` }),
    hay: (db, n) => db.prepare("SELECT id, estado FROM cotizaciones WHERE nota = ? AND estado = 'enviada'").all(`Caso ${n}`),
    revisar: (db, { id }) => assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cotizacion_detalle WHERE cotizacion_id = ?').get(id).n, 2),
  },
  'una cotización, al guardar sus productos': {
    ruta: '/api/cotizaciones', porPartes: true, entra: 'POST cotizacion_detalle ', con: (n) => ({ ...COTIZACION, nota: `Productos ${n}` }),
    hay: (db, n) => db.prepare("SELECT id, estado FROM cotizaciones WHERE nota = ? AND estado = 'enviada'").all(`Productos ${n}`),
    revisar: (db, { id }) => assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cotizacion_detalle WHERE cotizacion_id = ?').get(id).n, 2),
  },
};

test('se corta el internet justo al guardar algo nuevo', async (t) => {
  const { central, cerrarTodo } = await escenarioCentral({ computadoras: [] });
  const internet = await internetPropio(central);
  const servidor = await iniciarServidor({ nombre: 'central', centralUrl: internet.url, envExtra });
  t.after(async () => {
    await servidor.cerrar();
    await cerrarTodo();
  });
  const { db } = central;
  for (const [id, nombre] of [[101, 'Vitamina C'], [102, 'Gasas']]) {
    db.prepare('INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta) VALUES (?, ?, ?, 5, 10)').run(id, `7501000000${id}`, nombre);
  }
  const admin = await entrar(servidor.base, 'admin', 'admin', { caja: false });
  const vacias = () => db.prepare(
    "SELECT COUNT(*) AS n FROM cotizaciones c WHERE estado = 'enviada' AND NOT EXISTS (SELECT 1 FROM cotizacion_detalle d WHERE d.cotizacion_id = c.id)"
  ).get().n;

  for (const [que, { ruta, porPartes, entra, con, corregido = {}, hay, revisar, otra }] of Object.entries(ALTAS)) {
    const alGuardar = (peticion) => peticion.startsWith(entra);

    await t.test(`${que}: un corte breve ni se nota`, async () => {
      internet.cortarAl(alGuardar, { llega: true, breve: true });
      let r = await admin.post(ruta, con(1));
      internet.vuelve();
      if (porPartes && r.status === 503) r = await admin.post(ruta, con(1));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(hay(db, 1).length, 1);
      await revisar(db, hay(db, 1)[0], false, servidor.base);
    });

    for (const [n, llega] of [[2, true], [3, false]]) {
      await t.test(`${que}: ${llega ? 'quedó y no se supo' : 'no alcanzó a llegar'}`, async () => {
        internet.cortarAl(alGuardar, { llega });
        const r = await admin.post(ruta, con(n));
        assert.equal(r.status, 503);
        assert.equal(r.body.codigo, 'EN_DUDA');
        assert.match(r.body.error, /todavía no se sabe si quedó.*guárdalo otra vez/);
        assert.equal(vacias(), 0, 'la caja no ve una cotización sin productos');
        internet.vuelve();
        await esperar(300);
        const segunda = await admin.post(ruta, { ...con(n), ...corregido });
        assert.equal(segunda.status, 200, JSON.stringify(segunda.body));
        assert.equal(hay(db, n).length, 1, 'quedó uno solo');
        await revisar(db, hay(db, n)[0], true, servidor.base);
        if (!otra) return;
        const tercera = await admin.post(ruta, con(n));
        assert.equal(tercera.status, 400, 'después ya es otro con el mismo nombre');
        assert.match(tercera.body.error, otra);
        assert.equal(hay(db, n).length, 1);
      });
    }
  }
});

test('se corta el internet al armar un pedido o un apoyo', async (t) => {
  const { central, cerrarTodo } = await escenarioCentral({ computadoras: [] });
  const { db } = central;
  const [deCentral, deNorte] = [await internetPropio(central), await internetPropio(central)];
  const servidores = [
    await iniciarServidor({ nombre: 'central', centralUrl: deCentral.url, envExtra }),
    await iniciarServidor({ nombre: 'norte', centralUrl: deNorte.url, envExtra }),
  ];
  t.after(async () => {
    for (const s of servidores) await s.cerrar();
    await cerrarTodo();
  });
  for (let id = 1; id <= 12; id += 1) {
    db.prepare('INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta) VALUES (?, ?, ?, 5, 10)').run(id, `${7501000000 + id}`, `Producto ${id}`);
    db.prepare('INSERT INTO inventario (producto_id, sucursal_id, existencia) VALUES (?, 1, 50)').run(id);
  }
  const admin = await entrar(servidores[0].base, 'admin', 'admin', { caja: false });
  const norte = await entrar(servidores[1].base, 'cajero2', '1234', { caja: false });
  const vuelve = async (internet) => {
    internet.vuelve();
    await esperar(300);
  };

  await t.test('el pedido que se abrió no queda dos veces', async () => {
    deNorte.cortarAl((peticion) => peticion.startsWith('POST pedidos '), { llega: true });
    assert.equal((await norte.post('/api/pedidos')).body.codigo, 'EN_DUDA');
    await vuelve(deNorte);
    assert.equal((await norte.post('/api/pedidos')).status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pedidos').get().n, 1);
  });

  const pedido = (await norte.post('/api/pedidos')).body;
  for (let id = 1; id <= 12; id += 1) assert.equal((await norte.post(`/api/pedidos/${pedido.id}/renglones`, { producto_id: id, cantidad: id })).status, 200);
  assert.equal((await norte.post(`/api/pedidos/${pedido.id}/enviar`)).status, 200);
  const armar = () => admin.post('/api/apoyos', { destino_id: NORTE, pedido_id: pedido.id });
  const apoyos = () => db.prepare("SELECT id FROM apoyos WHERE estado = 'borrador'").all();
  const lleva = (id) => db.prepare('SELECT producto_id, cantidad FROM apoyo_detalle WHERE apoyo_id = ? ORDER BY producto_id').all(id).map((r) => [r.producto_id, r.cantidad]);
  const TODO = Array.from({ length: 12 }, (_, i) => [i + 1, i + 1]);

  for (const [caso, entra, llega, quedan] of [
    ['se corta al crear el apoyo', 'POST apoyos ', true, 0],
    ['se corta al cargar los productos del pedido', 'POST apoyo_detalle ', false, 0],
    ['los productos entraron y no se supo', 'POST apoyo_detalle ', true, 12],
  ]) {
    await t.test(`${caso}: trae todo lo pedido, una vez`, async () => {
      deCentral.cortarAl((peticion) => peticion.startsWith(entra), { llega });
      const r = await armar();
      assert.equal(r.status, 503, JSON.stringify(r.body));
      assert.equal(lleva(apoyos()[0].id).length, quedan, 'todos los productos o ninguno');
      await vuelve(deCentral);
      const otra = await armar();
      assert.equal(otra.status, 200, JSON.stringify(otra.body));
      assert.deepEqual(apoyos().map((a) => a.id), [otra.body.id]);
      assert.deepEqual(lleva(otra.body.id), TODO);
      assert.equal((await admin.post(`/api/apoyos/${otra.body.id}/cancelar`)).status, 200);
    });
  }
});

test('sin central: tampoco puede haber dos sucursales con el mismo nombre', async (t) => {
  const { servidor, cerrarTodo } = await escenarioLocal();
  t.after(cerrarTodo);
  const admin = await entrar(servidor.base, 'admin', 'admin', { caja: false });
  assert.equal((await admin.post('/api/admin/sucursales', { nombre: 'Sucursal Este' })).status, 200);
  const otra = await admin.post('/api/admin/sucursales', { nombre: ' sucursal ESTE ' });
  assert.equal(otra.status, 400);
  assert.match(otra.body.error, /Ya hay una sucursal que se llama/);
});
