'use strict';
// Enviar, recibir y cancelar un apoyo son dos cosas: el estado y la mercancía. Si el internet se corta entre una y otra (o
// justo cuando la central contesta), al volver se termina solo: la mercancía se mueve una vez y nadie la captura de nuevo.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { escenarioCentral, entrar } = require('../helpers/escenario');
const { iniciarServidor } = require('../helpers/servidor');
const { crearDirTemporal, borrarDir, esperar, hasta } = require('../helpers/temporal');
const { internetPropio } = require('../helpers/cortes');

const [CENTRAL, NORTE] = [1, 2];
const PRODUCTOS = [[1, 'Vitamina C', 30, 2], [2, 'Jeringa 3 ml', 100, 60], [3, 'Gasas', 40, 8]];
const envExtra = { CENTRAL_ESPERA_CAIDA_MS: '250', CENTRAL_ESPERA_ACLARAR_MS: '400', FARMACIA_APOYOS_MS: '250' };

// La central y Norte, cada una con su propio internet
async function farmacias(t) {
  const { central, cerrarTodo } = await escenarioCentral({ computadoras: [] });
  const dir = crearDirTemporal('a-medias');
  const { db } = central;
  for (const [id, nombre, enCentral, enNorte] of PRODUCTOS) {
    db.prepare('INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta) VALUES (?, ?, ?, 5, 10)').run(id, `75010000000${id}`, nombre);
    db.prepare('INSERT INTO inventario (producto_id, sucursal_id, existencia) VALUES (?, 1, ?), (?, 2, ?)').run(id, enCentral, id, enNorte);
  }
  const encender = async (nombre, internet) => iniciarServidor({ nombre, centralUrl: internet.url, dbPath: path.join(dir, `${nombre}.db`), envExtra });
  const computadora = async (nombre, usuario, clave) => {
    const internet = await internetPropio(central);
    const c = { internet, servidor: await encender(nombre, internet) };
    c.sesion = await entrar(c.servidor.base, usuario, clave, { caja: false });
    // Se va la luz (o cierran el programa) y se vuelve a abrir
    c.apagar = () => { c.apagada = c.servidor.cerrar(); };
    c.prender = async () => {
      await c.apagada;
      c.servidor = await encender(nombre, internet);
      c.sesion = await entrar(c.servidor.base, usuario, clave, { caja: false });
    };
    return c;
  };
  const f = { central, db, admin: await computadora('central', 'admin', 'admin'), norte: await computadora('norte', 'cajero2', '1234') };
  t.after(async () => {
    await f.admin.servidor.cerrar();
    await f.norte.servidor.cerrar();
    await cerrarTodo();
    await borrarDir(dir);
  });
  f.hay = (producto, sucursal) => db.prepare('SELECT existencia FROM inventario WHERE producto_id = ? AND sucursal_id = ?').get(producto, sucursal).existencia;
  f.estado = (id, tabla = 'apoyos') => db.prepare(`SELECT estado FROM ${tabla} WHERE id = ?`).get(id).estado;
  f.historial = (texto) => db.prepare('SELECT producto_id AS producto, tipo, cantidad FROM movimientos_inventario WHERE nota LIKE ? ORDER BY producto_id').all(`${texto}%`);
  f.avisos = (id) => db.prepare("SELECT tipo, descripcion, alerta, detalle FROM bitacora WHERE tipo LIKE 'apoyo%' ORDER BY id").all()
    .filter((a) => JSON.parse(a.detalle).apoyo_id === id);
  f.armar = async (renglones, pedidoId = null) => {
    const r = await f.admin.sesion.post('/api/apoyos', { destino_id: NORTE, ...(pedidoId ? { pedido_id: pedidoId } : {}) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    for (const [producto_id, cantidad] of renglones) assert.equal((await f.admin.sesion.post(`/api/apoyos/${r.body.id}/renglones`, { producto_id, cantidad })).status, 200);
    return r.body;
  };
  f.enviar = async (apoyo) => {
    const r = await f.admin.sesion.post(`/api/apoyos/${apoyo.id}/enviar`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  return f;
}

const cambioA = (estado) => (peticion) => peticion.startsWith('PATCH apoyos ') && peticion.includes(`"estado":"${estado}"`);
const existencia = (peticion) => /^(PATCH|POST) inventario /.test(peticion);

test('se corta el internet al enviar un apoyo', async (t) => {
  const f = await farmacias(t);
  const enviar = (apoyo) => f.admin.sesion.post(`/api/apoyos/${apoyo.id}/enviar`);

  await t.test('la central lo guardó y la respuesta no llegó: la mercancía sale una vez, aunque ya la hayan recibido', async () => {
    const apoyo = await f.armar([[1, 6]]);
    f.admin.internet.cortarAl(cambioA('enviado'), { llega: true });
    const r = await enviar(apoyo);
    assert.equal(r.status, 503);
    assert.equal(r.body.codigo, 'EN_DUDA');
    assert.match(r.body.error, /todavía no se sabe si alcanzó a salir/);
    assert.equal(f.estado(apoyo.id), 'enviado', 'en la central sí quedó');
    assert.equal(f.hay(1, CENTRAL), 30);

    const otra = await enviar(apoyo);
    assert.equal(otra.body.codigo, 'EN_DUDA', 'sin internet, intentarlo otra vez contesta lo mismo');
    assert.equal((await f.admin.sesion.post(`/api/apoyos/${apoyo.id}/renglones`, { producto_id: 2, cantidad: 1 })).body.codigo, 'EN_DUDA', 'ni se le agrega nada');

    assert.equal((await f.norte.sesion.post(`/api/apoyos/${apoyo.id}/recibir`)).status, 200, 'Norte lo ve y lo recibe');
    assert.equal(f.hay(1, NORTE), 8);
    f.admin.internet.vuelve();
    await hasta(() => f.hay(1, CENTRAL) === 24, () => `no salió de la central: hay ${f.hay(1, CENTRAL)}`);
    await hasta(() => f.avisos(apoyo.id).length === 2, 'el registro del jefe tiene el envío y la recepción');
    const ultimo = await enviar(apoyo);
    assert.equal(ultimo.status, 200, 'quien lo intenta otra vez sabe que ya quedó');
    assert.equal(ultimo.body.estado, 'recibido');
    await esperar(600);
    assert.equal(f.hay(1, CENTRAL), 24, 'y no se descuenta otra vez');
    assert.deepEqual(f.historial('Apoyo folio 1 enviado'), [{ producto: 1, tipo: 'salida', cantidad: 6 }]);
    assert.deepEqual(f.avisos(apoyo.id).map((a) => a.tipo).sort(), ['apoyo_enviado', 'apoyo_recibido']);
  });

  await t.test('no alcanzó a llegar: sigue en borrador y se envía después', async () => {
    const apoyo = await f.armar([[1, 4]]);
    f.admin.internet.cortarAl(cambioA('enviado'), { llega: false });
    assert.equal((await enviar(apoyo)).body.codigo, 'EN_DUDA');
    f.admin.internet.vuelve();
    await hasta(async () => (await f.admin.sesion.put(`/api/apoyos/${apoyo.id}`, { nota: 'va en la caja azul' })).status === 200, 'el borrador se puede seguir editando');
    assert.equal(f.estado(apoyo.id), 'borrador');
    assert.equal(f.hay(1, CENTRAL), 24);
    assert.equal((await enviar(apoyo)).status, 200);
    assert.equal(f.hay(1, CENTRAL), 20);
  });

  await t.test('un envío que se atoró en el camino ya no entra después de decir que no quedó', async () => {
    const apoyo = await f.armar([[1, 1]]);
    let atorado = null;
    f.central.simularFalla({ status: 503, cuerpo: '' }, (metodo, ruta, cuerpo) => {
      if (atorado || !cambioA('enviado')(`${metodo} ${ruta.split('?')[0].replace('/rest/v1/', '')} ${cuerpo}`)) return false;
      atorado = { ruta, cuerpo };
      return true;
    });
    const r = await enviar(apoyo);
    f.central.simularFalla(null);
    assert.equal(r.status, 503);
    assert.notEqual(r.body.codigo, 'EN_DUDA', 'con internet se sabe en ese momento que no quedó');
    const tarde = await fetch(f.central.url + encodeURI(atorado.ruta).replaceAll('+', '%2B'), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: atorado.cuerpo,
    });
    assert.deepEqual([tarde.status, await tarde.json()], [200, []], 'no cambia nada');
    assert.equal(f.estado(apoyo.id), 'borrador');
    assert.equal((await enviar(apoyo)).status, 200);
    assert.equal(f.hay(1, CENTRAL), 19);
  });

  for (const llega of [true, false]) {
    await t.test(`se corta al descontar la mercancía (${llega ? 'el descuento sí entró' : 'el descuento no llegó'}): queda enviado y sale una vez`, async () => {
      const antes = f.hay(2, CENTRAL);
      const apoyo = await f.armar([[2, 10]]);
      f.admin.internet.cortarAl(existencia, { llega });
      const r = await enviar(apoyo);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.estado, 'enviado', 'la pantalla ya lo muestra enviado');
      assert.equal(f.hay(2, CENTRAL), llega ? antes - 10 : antes);
      f.admin.internet.vuelve();
      await hasta(async () => {
        await f.admin.sesion.get(`/api/apoyos/${apoyo.id}`); // cualquier pantalla que muestre existencias sube lo pendiente
        return f.historial(`Apoyo folio ${apoyo.folio} enviado`).length === 1;
      }, 'el movimiento llega al historial');
      await hasta(() => f.avisos(apoyo.id).length === 1, 'y el aviso al jefe');
      await esperar(400);
      assert.equal(f.hay(2, CENTRAL), antes - 10);
    });
  }

  await t.test('se corta al marcar lo surtido del pedido: se termina al volver', async () => {
    const pedido = (await f.norte.sesion.post('/api/pedidos')).body;
    await f.norte.sesion.post(`/api/pedidos/${pedido.id}/renglones`, { producto_id: 3, cantidad: 5 });
    assert.equal((await f.norte.sesion.post(`/api/pedidos/${pedido.id}/enviar`)).status, 200);
    const apoyo = await f.armar([], pedido.id);
    f.admin.internet.cortarAl((peticion) => peticion.startsWith('PATCH pedido_detalle '), { llega: true });
    assert.equal((await enviar(apoyo)).status, 200, 'el apoyo ya salió: quien lo envía no tiene que hacer nada');
    assert.equal(f.hay(3, CENTRAL), 35);
    assert.equal(f.estado(pedido.id, 'pedidos'), 'enviado');
    f.admin.internet.vuelve();
    await hasta(() => f.estado(pedido.id, 'pedidos') === 'surtido', 'el pedido queda surtido');
    await hasta(() => f.avisos(apoyo.id).length === 1, 'con su aviso');
    assert.equal(f.db.prepare('SELECT cantidad_surtida AS n FROM pedido_detalle WHERE pedido_id = ?').get(pedido.id).n, 5, 'lo surtido no se suma dos veces');
    assert.equal(f.hay(3, CENTRAL), 35);
  });

  // Antes de que salga se anota qué parte de cada pedido lleva: si ahí se corta, el apoyo no sale y se anota una vez
  for (const llega of [false, true]) {
    await t.test(`se corta al anotar qué parte del pedido lleva (${llega ? 'sí' : 'no'} llegó): no sale, y al enviarlo otra vez queda bien`, async () => {
      const pedido = (await f.norte.sesion.post('/api/pedidos')).body;
      await f.norte.sesion.post(`/api/pedidos/${pedido.id}/renglones`, { producto_id: 1, cantidad: 2 });
      assert.equal((await f.norte.sesion.post(`/api/pedidos/${pedido.id}/enviar`)).status, 200);
      const apoyo = await f.armar([], pedido.id);
      const antes = f.hay(1, CENTRAL);
      f.admin.internet.cortarAl((peticion) => peticion.startsWith('POST pedido_surtido '), { llega });
      const r = await enviar(apoyo);
      assert.equal(r.status, 503, JSON.stringify(r.body));
      assert.equal(r.body.codigo, 'SIN_CONEXION');
      assert.equal(f.estado(apoyo.id), 'borrador', 'no salió');
      assert.equal(f.hay(1, CENTRAL), antes);
      f.admin.internet.vuelve();
      await hasta(async () => (await enviar(apoyo)).status === 200, 'al volver el internet se envía');
      assert.equal(f.estado(pedido.id, 'pedidos'), 'surtido');
      assert.deepEqual(f.db.prepare('SELECT pedido_id, cantidad FROM pedido_surtido WHERE apoyo_id = ?').all(apoyo.id), [{ pedido_id: pedido.id, cantidad: 2 }]);
      assert.equal(f.hay(1, CENTRAL), antes - 2);
    });
  }

  await t.test('se vendió lo último en ese momento y tampoco se pudo regresar: vuelve a borrador solo', async () => {
    const apoyo = await f.armar([[3, 30]]);
    f.central.perderRespuesta((metodo, ruta, cuerpo) => { // otra caja vende mientras se envía
      if (metodo === 'PATCH' && ruta.includes('/apoyos') && /"estado":"enviado"/.test(cuerpo)) f.db.prepare('UPDATE inventario SET existencia = 2 WHERE producto_id = 3 AND sucursal_id = 1').run();
      return false;
    });
    f.central.simularFalla({ status: 503, cuerpo: '' }, (metodo, ruta, cuerpo) => {
      if (metodo !== 'PATCH' || !ruta.includes('/apoyos') || !/"estado":"borrador"/.test(cuerpo)) return false;
      f.admin.internet.cortar();
      return true;
    });
    const r = await enviar(apoyo);
    assert.match(r.body.error, /No hay suficiente existencia de "Gasas"/);
    assert.equal(f.estado(apoyo.id), 'enviado', 'no se pudo regresar en ese momento');
    f.admin.internet.vuelve();
    await hasta(() => f.estado(apoyo.id) === 'borrador', 'el apoyo vuelve a borrador');
    await esperar(400);
    assert.equal(f.hay(3, CENTRAL), 2, 'sin mover la mercancía');
    assert.deepEqual(f.historial(`Apoyo folio ${apoyo.folio} `), []);
    assert.equal(f.avisos(apoyo.id).length, 0);
  });
});

test('se corta el internet al recibir o cancelar un apoyo', async (t) => {
  const f = await farmacias(t);

  await t.test('al recibirlo: entra una vez y con lo que se contó', async () => {
    const apoyo = await f.armar([[1, 6], [2, 10]]);
    await f.enviar(apoyo);
    const { renglones } = (await f.norte.sesion.get(`/api/apoyos/${apoyo.id}`)).body;
    const revisado = {
      renglones: renglones.map((r) => ({ id: r.id, cantidad_recibida: r.producto_id === 1 ? 4 : r.cantidad })), nota_recepcion: 'faltaron 2 vitaminas',
    };
    f.norte.internet.cortarAl(cambioA('recibido'), { llega: true });
    const r = await f.norte.sesion.post(`/api/apoyos/${apoyo.id}/recibir`, revisado);
    assert.equal(r.body.codigo, 'EN_DUDA');
    assert.match(r.body.error, /todavía no se sabe si quedó/);
    assert.deepEqual([f.estado(apoyo.id), f.hay(1, NORTE)], ['recibido', 2]);
    f.norte.internet.vuelve();
    await hasta(() => f.hay(1, NORTE) === 6 && f.hay(2, NORTE) === 70, () => `entró mal: ${f.hay(1, NORTE)} y ${f.hay(2, NORTE)}`);
    const aviso = await hasta(() => f.avisos(apoyo.id).find((a) => a.tipo === 'apoyo_recibido'), 'falta el aviso');
    assert.equal(aviso.alerta, 1);
    assert.match(aviso.descripcion, /llegó con diferencias en 1 producto\(s\) — faltaron 2 vitaminas/);
    const otra = await f.norte.sesion.post(`/api/apoyos/${apoyo.id}/recibir`, revisado);
    assert.equal(otra.status, 200, 'quien lo intenta otra vez sabe que ya quedó');
    assert.deepEqual(otra.body.renglones.map((x) => x.cantidad_recibida), [4, 10]);
    await esperar(400);
    assert.deepEqual([f.hay(1, NORTE), f.hay(2, NORTE)], [6, 70], 'y no entra otra vez');
  });

  await t.test('contaron el producto antes de que volviera el internet: no se suma sobre lo contado', async () => {
    const apoyo = await f.armar([[2, 5]]);
    await f.enviar(apoyo);
    f.norte.internet.cortarAl(cambioA('recibido'), { llega: true });
    assert.equal((await f.norte.sesion.post(`/api/apoyos/${apoyo.id}/recibir`)).body.codigo, 'EN_DUDA');
    await esperar(20);
    const contado = f.hay(2, NORTE) + 5; // en el estante ya están las que llegaron
    f.db.prepare('UPDATE inventario SET existencia = ? WHERE producto_id = 2 AND sucursal_id = 2').run(contado);
    f.db.prepare("INSERT INTO movimientos_inventario (producto_id, sucursal_id, tipo, cantidad, nota) VALUES (2, 2, 'ajuste', ?, 'Conteo físico')").run(contado);
    f.norte.internet.vuelve();
    await hasta(() => f.historial(`Apoyo folio ${apoyo.folio} recibido`).length === 1, 'queda en el historial');
    assert.equal(f.hay(2, NORTE), contado);
  });

  await t.test('al cancelarlo: la mercancía regresa una vez y su pedido se cancela', async () => {
    const pedido = (await f.norte.sesion.post('/api/pedidos')).body;
    await f.norte.sesion.post(`/api/pedidos/${pedido.id}/renglones`, { producto_id: 3, cantidad: 7 });
    await f.norte.sesion.post(`/api/pedidos/${pedido.id}/enviar`);
    const apoyo = await f.armar([], pedido.id);
    await f.enviar(apoyo);
    assert.equal(f.hay(3, CENTRAL), 33);
    f.norte.internet.cortarAl(cambioA('cancelado'), { llega: true });
    const r = await f.norte.sesion.post(`/api/apoyos/${apoyo.id}/cancelar`, { motivo: 'no salió el reparto' });
    assert.equal(r.body.codigo, 'EN_DUDA');
    f.norte.internet.vuelve();
    await hasta(() => f.hay(3, CENTRAL) === 40, () => `no regresó: ${f.hay(3, CENTRAL)}`);
    await hasta(() => f.estado(pedido.id, 'pedidos') === 'cancelado', 'el pedido se cancela con su apoyo');
    const aviso = await hasta(() => f.avisos(apoyo.id).find((a) => a.tipo === 'apoyo_cancelado'), 'falta el aviso');
    assert.match(aviso.descripcion, /regresa a Farmacia Central\): no salió el reparto/);
    assert.equal((await f.norte.sesion.post(`/api/apoyos/${apoyo.id}/cancelar`, { motivo: 'otra vez' })).status, 200);
    assert.equal(f.hay(3, CENTRAL), 40);
  });
});

test('se cierra el programa con un apoyo a medias', async (t) => {
  const f = await farmacias(t);

  await t.test('sin saber si se envió: al abrirlo se termina', async () => {
    const apoyo = await f.armar([[1, 6]]);
    f.admin.internet.cortarAl(cambioA('enviado'), { llega: true });
    assert.equal((await f.admin.sesion.post(`/api/apoyos/${apoyo.id}/enviar`)).body.codigo, 'EN_DUDA');
    f.admin.apagar();
    f.admin.internet.vuelve();
    await f.admin.prender();
    await hasta(() => f.hay(1, CENTRAL) === 24, () => `no salió: hay ${f.hay(1, CENTRAL)}`);
    await hasta(() => f.avisos(apoyo.id).length === 1, 'falta el aviso');
  });

  await t.test('mientras se descontaba: se mueve lo que faltaba y se avisa de lo que no se sabe', async () => {
    const apoyo = await f.armar([[1, 1], [2, 10], [3, 5]]);
    let cambios = 0;
    f.central.simularFalla({ status: 503, cuerpo: '' }, (metodo, ruta) => {
      if (metodo !== 'PATCH' || !ruta.includes('/inventario')) return false;
      cambios += 1;
      if (cambios === 1) return false; // el primero alcanza a entrar
      if (cambios === 2) f.admin.apagar();
      return true;
    });
    await f.admin.sesion.post(`/api/apoyos/${apoyo.id}/enviar`).catch(() => {}); // se quedó sin respuesta
    f.admin.internet.vuelve();
    assert.equal(f.estado(apoyo.id), 'enviado');
    await f.admin.prender();
    await hasta(() => f.hay(1, CENTRAL) === 23 && f.hay(2, CENTRAL) === 90 && f.hay(3, CENTRAL) === 35,
      () => `quedaron ${[1, 2, 3].map((p) => f.hay(p, CENTRAL))}`);
    const avisos = await hasta(() => { const a = f.avisos(apoyo.id); return a.length === 2 && a; }, 'faltan los avisos');
    const alerta = avisos.find((a) => a.alerta);
    assert.match(alerta.descripcion, /el programa se cerró mientras se movía su mercancía.*Cuenta estos productos: /);
    assert.equal(JSON.parse(alerta.detalle).por_contar.length, 1, 'solo el que no se sabe');
    await esperar(400);
    assert.deepEqual([1, 2, 3].map((p) => f.hay(p, CENTRAL)), [23, 90, 35]);
  });
});
