'use strict';
// El celular manda algo, se guarda y la respuesta no llega. Mandarlo otra vez con la misma clave no lo repite, y se puede
// preguntar en qué quedó. Son las mismas reglas por la nube (función "movil") y por la computadora de la farmacia.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const Database = require('better-sqlite3');
const { escenarioCentral, entrar } = require('../helpers/escenario');
const { iniciarServidor } = require('../helpers/servidor');
const { crearNube } = require('../helpers/nube');
const { crearDirTemporal, borrarDir, hasta } = require('../helpers/temporal');

const NORTE = 2;
const LOTE = '/api/productos/inventario/lote';
const nuevaClave = () => crypto.randomUUID();
const entrada = (producto_id, cantidad) => ({ tipo: 'entrada', sucursal_id: NORTE, nota: 'Factura 1', renglones: [{ producto_id, cantidad }] });

// Norte: 8 productos con 20 piezas, dos apoyos por recibir y el producto 7 en su lista de conteo
async function farmacia(t) {
  const { central, cerrarTodo } = await escenarioCentral({ computadoras: [] });
  const { db } = central;
  for (let id = 1; id <= 8; id += 1) {
    db.prepare('INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta) VALUES (?, ?, ?, 5, 10)').run(id, `75010000000${id}`, `Producto ${id}`);
    db.prepare('INSERT INTO inventario (producto_id, sucursal_id, existencia) VALUES (?, ?, 20)').run(id, NORTE);
  }
  db.prepare("INSERT INTO apoyos (id, folio, origen_id, destino_id, creado_por, estado, enviado) VALUES (1, 1, 1, 2, 1, 'enviado', '2026-01-10T10:00:00+00:00')").run();
  db.prepare("INSERT INTO apoyo_detalle (id, apoyo_id, producto_id, codigo_barras, descripcion, cantidad) VALUES (1, 1, 6, '750100000006', 'Producto 6', 4)").run();
  db.prepare('INSERT INTO conteo_lista (sucursal_id, producto_id) VALUES (?, 7)').run(NORTE);
  t.after(cerrarTodo);
  return {
    central, db,
    hay: (id) => db.prepare('SELECT existencia FROM inventario WHERE producto_id = ? AND sucursal_id = ?').get(id, NORTE).existencia,
    // Todo lo que se podría duplicar
    foto: () => JSON.stringify([
      db.prepare('SELECT producto_id, sucursal_id, existencia FROM inventario ORDER BY id').all(),
      ...['movimientos_inventario', 'productos', 'cotizaciones', 'cotizacion_detalle'].map((tabla) => db.prepare(`SELECT COUNT(*) AS n FROM ${tabla}`).get().n),
      db.prepare('SELECT estado FROM apoyos').all(),
      db.prepare('SELECT contado, reconteos, decision FROM conteo_detalle').all(),
    ]),
  };
}

// Cada una: pedir(usuario, metodo, ruta, cuerpo) y dejarEnProceso(clave) = se está guardando en este momento
const VIAS = {
  async 'por la nube'(t, f) {
    const segundoPlano = [];
    const nube = await crearNube(f.central, { enSegundoPlano: (trabajo) => segundoPlano.push(trabajo) });
    const sesiones = { cajero: await nube.vincular(NORTE), admin: await nube.vincular(1), sur: await nube.vincular(3) };
    return {
      nube, segundoPlano,
      pedir: (quien, metodo, ruta, cuerpo) => nube.pedir(metodo, ruta, { token: sesiones[quien], cuerpo }),
      dejarEnProceso: (clave, desde = new Date()) => f.db.prepare("INSERT INTO bitacora (clave, fecha, tipo, detalle, created_at) VALUES (?, '1970-01-01T00:00:00Z', 'operacion_celular', ?, ?)")
        .run(`op:${NORTE}:${clave}`, JSON.stringify({ estado: 'proceso' }), desde.toISOString()),
      // Supabase apagó la función a la mitad: pasan los minutos y nadie la terminó
      async seQuedoAMedias(clave) { this.dejarEnProceso(clave, new Date(Date.now() - 4 * 60000)); },
    };
  },
  async 'por la computadora de la farmacia'(t, f) {
    const dir = crearDirTemporal('celular');
    const dbPath = path.join(dir, 'farmacia.db');
    let servidor;
    let sesiones;
    const prender = async () => {
      servidor = await iniciarServidor({ nombre: 'norte', centralUrl: f.central.url, dbPath });
      sesiones = { cajero: await entrar(servidor.base, 'cajero2', '1234', { caja: false }), admin: await entrar(servidor.base, 'admin', 'admin', { caja: false }) };
    };
    await prender();
    t.after(async () => {
      await servidor.cerrar();
      await borrarDir(dir);
    });
    return {
      pedir: (quien, metodo, ruta, cuerpo) => (metodo === 'GET' ? sesiones[quien].get(ruta) : sesiones[quien].post(ruta, cuerpo)),
      dejarEnProceso(clave) {
        const db = new Database(dbPath);
        db.prepare("INSERT INTO operaciones_celular (clave, estado) VALUES (?, 'proceso')").run(clave);
        db.close();
      },
      // Se fue la luz mientras lo guardaba
      async seQuedoAMedias(clave) {
        await servidor.cerrar();
        this.dejarEnProceso(clave);
        await prender();
      },
    };
  },
};

for (const [via, preparar] of Object.entries(VIAS)) {
  test(`lo que manda el celular no se guarda dos veces, ${via}`, async (t) => {
    const f = await farmacia(t);
    const celular = await preparar(t, f);
    const { pedir } = celular;
    const enQueQuedo = async (clave, quien = 'cajero') => {
      const r = await pedir(quien, 'POST', '/api/movil/operacion', { clave });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body;
    };
    const bien = (r) => {
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body;
    };
    const conteo = bien(await pedir('cajero', 'GET', '/api/conteos/hoy'));

    const OPERACIONES = {
      'una entrada': { ruta: LOTE, cuerpo: entrada(1, 24), quedo: () => assert.equal(f.hay(1), 44) },
      'un conteo': {
        ruta: LOTE, cuerpo: { tipo: 'conteo', sucursal_id: NORTE, renglones: [{ producto_id: 2, contado: 18, existencia_al_contar: 20 }] }, quedo: () => assert.equal(f.hay(2), 18),
      },
      'una merma': { ruta: '/api/productos/3/inventario', cuerpo: { tipo: 'salida', cantidad: 3, sucursal_id: NORTE }, quedo: () => assert.equal(f.hay(3), 17) },
      'un producto nuevo con sus piezas': {
        ruta: '/api/productos', cuerpo: { codigo_barras: '7509999000011', descripcion: 'Jarabe nuevo', precio_costo: 20, precio_venta: 48, existencia_inicial: 12, sucursal_id: NORTE },
        quedo: () => assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM productos WHERE codigo_barras = '7509999000011'").get().n, 1),
      },
      'una cotización': {
        quien: 'admin', ruta: '/api/cotizaciones', cuerpo: { destino_sucursal_id: NORTE, cliente: 'Ana', renglones: [{ producto_id: 4, cantidad: 2, precio_unitario: 10 }] },
        quedo: () => assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM cotizaciones').get().n, 1),
      },
      'un apoyo que llegó': { ruta: '/api/apoyos/1/recibir', cuerpo: { renglones: [{ id: 1, cantidad_recibida: 4 }], nota_recepcion: '' }, quedo: () => assert.equal(f.hay(6), 24) },
      'el primer conteo del día': {
        ruta: `/api/conteos/${conteo.id}/contar`, cuerpo: { renglon_id: conteo.renglones[0].id, contado: 7 },
        quedo: () => assert.equal(f.db.prepare('SELECT reconteos FROM conteo_detalle').get().reconteos, 0, 'no se tomó como el segundo conteo'),
      },
    };
    for (const [nombre, { quien = 'cajero', ruta, cuerpo, quedo }] of Object.entries(OPERACIONES)) {
      await t.test(`${nombre}: la segunda vez contesta lo mismo sin repetirla`, async () => {
        const operacion = nuevaClave();
        const primera = bien(await pedir(quien, 'POST', ruta, { ...cuerpo, operacion }));
        assert.ok(!('repetida' in primera));
        quedo();
        const antes = f.foto();
        const { existencias: _e, renglones: _r, ...resumen } = primera;
        assert.deepEqual(bien(await pedir(quien, 'POST', ruta, { ...cuerpo, operacion })), { ...resumen, repetida: true });
        assert.deepEqual(await enQueQuedo(operacion, quien), { estado: 'hecho', respuesta: resumen });
        assert.equal(f.foto(), antes, 'nada cambió');
      });
    }

    await t.test('las dos al mismo tiempo: solo entra una', async () => {
      const operacion = nuevaClave();
      const dos = await Promise.all([1, 2].map(() => pedir('cajero', 'POST', LOTE, { ...entrada(5, 6), operacion })));
      assert.equal(f.hay(5), 26);
      const otra = dos.find((r) => r.status !== 200);
      if (otra) assert.deepEqual([otra.status, otra.body.codigo], [409, 'EN_PROCESO']);
      else assert.equal(dos.filter((r) => r.body.repetida).length, 1);
    });

    await t.test('nunca llegó: queda anulada, y si llega tarde ya no se guarda', async () => {
      const operacion = nuevaClave();
      assert.deepEqual(await enQueQuedo(operacion), { estado: 'anulada' });
      const tarde = await pedir('cajero', 'POST', LOTE, { ...entrada(5, 6), operacion });
      assert.deepEqual([tarde.status, tarde.body.codigo], [409, 'ANULADA']);
      assert.equal(f.hay(5), 26);
      assert.deepEqual(await enQueQuedo(operacion), { estado: 'anulada' });
      bien(await pedir('cajero', 'POST', LOTE, { ...entrada(5, 6), operacion: nuevaClave() }));
      assert.equal(f.hay(5), 32, 'mandada otra vez sí entra');
    });

    await t.test('todavía se está guardando, y si se quedó a la mitad no se puede saber', async () => {
      const operacion = nuevaClave();
      celular.dejarEnProceso(operacion);
      assert.deepEqual(await enQueQuedo(operacion), { estado: 'proceso' });
      const r = await pedir('cajero', 'POST', LOTE, { ...entrada(5, 6), operacion });
      assert.deepEqual([r.status, r.body.codigo], [409, 'EN_PROCESO']);
      const aMedias = nuevaClave();
      await celular.seQuedoAMedias(aMedias);
      assert.deepEqual(await enQueQuedo(aMedias), { estado: 'incierto' });
      assert.equal(f.hay(5), 32);
    });

    await t.test('si no se pudo, se dice por qué y se puede corregir', async () => {
      const operacion = nuevaClave();
      const salida = (cantidad) => pedir('cajero', 'POST', '/api/productos/8/inventario', { tipo: 'salida', cantidad, sucursal_id: NORTE, operacion });
      for (let vuelta = 0; vuelta < 2; vuelta += 1) {
        const r = await salida(900);
        assert.equal(r.status, 400);
        assert.match(r.body.error, /No hay suficiente existencia/);
      }
      bien(await salida(2));
      assert.equal(f.hay(8), 18);
    });

    await t.test('sin clave (la app de antes) todo sigue igual, y una clave rara no pasa', async () => {
      for (let vuelta = 0; vuelta < 2; vuelta += 1) assert.ok(!('repetida' in bien(await pedir('cajero', 'POST', LOTE, entrada(8, 1)))));
      assert.equal(f.hay(8), 20);
      for (const operacion of ['corta', 'con espacios y acentós', { a: 1 }, 'x'.repeat(65)]) {
        assert.equal((await pedir('cajero', 'POST', LOTE, { ...entrada(8, 1), operacion })).status, 400);
        assert.equal((await pedir('cajero', 'POST', '/api/movil/operacion', { clave: operacion })).status, 400);
      }
      assert.equal((await pedir('cajero', 'POST', '/api/movil/operacion', {})).status, 400);
      assert.equal(f.hay(8), 20);
    });

    if (celular.nube) {
      const claves = () => f.db.prepare("SELECT COUNT(*) AS n FROM bitacora WHERE tipo = 'operacion_celular'").get().n;

      await t.test('cada quien pregunta por lo suyo, y nada de esto sale en el registro de cambios', async () => {
        const operacion = nuevaClave();
        bien(await pedir('cajero', 'POST', LOTE, { ...entrada(8, 1), operacion }));
        assert.deepEqual(await enQueQuedo(operacion, 'sur'), { estado: 'anulada' });
        assert.equal((await enQueQuedo(operacion)).estado, 'hecho');
        f.db.prepare('UPDATE usuarios_central SET jefe = 1 WHERE id = 1').run();
        const { cambios } = bien(await pedir('admin', 'GET', '/api/bitacora?desde=2000-01-01&hasta=2100-01-01'));
        assert.ok(claves() > 0);
        assert.deepEqual(cambios.filter((c) => c.tipo === 'operacion_celular'), []);
      });

      await t.test('aunque el celular se desconecte, Supabase espera a que se termine de guardar', async () => {
        celular.segundoPlano.length = 0;
        const operacion = nuevaClave();
        const pedido = pedir('cajero', 'POST', LOTE, { ...entrada(8, 1), operacion });
        await hasta(() => celular.segundoPlano.length, 'no se le pidió a Supabase que espere');
        await Promise.all(celular.segundoPlano);
        assert.equal((await enQueQuedo(operacion)).estado, 'hecho');
        bien(await pedido);
      });

      await t.test('se guardó, y la central falla al anotarlo: lo intenta otra vez', async () => {
        const operacion = nuevaClave();
        let fallas = 0;
        f.central.simularFalla({ status: 503, cuerpo: '' }, (metodo, ruta) => metodo === 'PATCH' && ruta.includes('/bitacora') && (fallas += 1) <= 2);
        bien(await pedir('cajero', 'POST', LOTE, { ...entrada(8, 1), operacion }));
        f.central.simularFalla(null);
        assert.equal(fallas, 3);
        assert.equal((await enQueQuedo(operacion)).estado, 'hecho');
      });

      await t.test('se borran a la semana', async () => {
        f.db.prepare("UPDATE bitacora SET created_at = '2026-01-01T00:00:00Z' WHERE tipo = 'operacion_celular'").run();
        const otra = await VIAS['por la nube'](t, f); // Supabase la vuelve a encender cada tanto
        bien(await otra.pedir('cajero', 'POST', LOTE, { ...entrada(8, 1), operacion: nuevaClave() }));
        await Promise.all(otra.segundoPlano);
        assert.equal(claves(), 1);
      });

      await t.test('una base central sin esa tabla: se guarda como antes', async () => {
        const antes = f.hay(8);
        f.central.simularFalla({ status: 404, cuerpo: { code: 'PGRST205', message: "Could not find the table 'public.bitacora' in the schema cache" } }, (metodo, ruta) => ruta.includes('/bitacora'));
        bien(await pedir('cajero', 'POST', LOTE, { ...entrada(8, 1), operacion: nuevaClave() }));
        f.central.simularFalla(null);
        assert.equal(f.hay(8), antes + 1);
      });
      assert.deepEqual(celular.nube.errores, []);
    }
  });
}
