'use strict';
// La central contesta, pero con un error del servicio (mantenimiento, límite del plan, llave cambiada, la
// página de entrada de un wifi...). Para la caja es igual que estar sin internet: se sigue escaneando y
// cobrando, el aviso dice qué pasa en español y al volver se sube solo lo vendido.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar } = require('../helpers/escenario');
const { cliente } = require('../helpers/servidor');
const { esperar } = require('../helpers/temporal');

const CODIGO = '7501000000017';
const FALLAS = [
  ['base apagada o reiniciando', 'servicio', { status: 503, cuerpo: { code: 'PGRST002', message: 'Could not query the database for the schema cache. Retrying.' } }],
  ['servidor de enfrente caído', 'servicio', { status: 502, tipo: 'text/html', cuerpo: '<html><head><style>b{}</style></head><body>502 Bad Gateway</body></html>' }],
  ['consulta cortada por tardar', 'servicio', { status: 500, cuerpo: { code: '57014', message: 'canceling statement due to statement timeout' } }],
  ['límite del plan', 'plan', { status: 402, cuerpo: { message: 'Service for this project is restricted due to the following violations: exceed_egress_quota' } }],
  ['proyecto en pausa', 'plan', { status: 540, cuerpo: { message: 'Project paused' } }],
  ['llave cambiada', 'llave', { status: 401, cuerpo: { message: 'Invalid API key', hint: 'Double check your Supabase API key.' } }],
  ['página de entrada del wifi', 'servicio', { status: 200, tipo: 'text/html', cuerpo: '<html><body>Bienvenido, inicia sesión en la red</body></html>' }],
];

test('con la central contestando errores la caja sigue vendiendo', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['norte'] });
  t.after(cerrarTodo);
  central.db.prepare("INSERT INTO productos (id, codigo_barras, descripcion, precio_costo, precio_venta) VALUES (1, ?, 'Paracetamol 500 mg', 8, 25)").run(CODIGO);
  central.db.prepare('INSERT INTO inventario (producto_id, sucursal_id, existencia) VALUES (1, 2, 50)').run();
  const stock = () => central.db.prepare('SELECT existencia FROM inventario WHERE producto_id = 1 AND sucursal_id = 2').get().existencia;
  const norte = await entrar(servidores.norte.base, 'cajero2', '1234');
  const escanear = () => norte.get(`/api/productos/codigo/${CODIGO}`);
  const vender = () => norte.post('/api/ventas', { partidas: [{ producto_id: 1, cantidad: 1 }], forma_pago: 'efectivo', pago: 25 });
  const sincronizacion = async () => (await norte.get('/api/productos/sincronizacion')).body;
  const recuperada = async () => {
    for (let i = 0; i < 40; i += 1) {
      await escanear();
      const e = await sincronizacion();
      if (e.disponible && e.pendientes === 0) return e;
      await esperar(150);
    }
    throw new Error(`No se recuperó: ${JSON.stringify(await sincronizacion())}`);
  };
  assert.equal((await escanear()).body.existencia_local, 50);
  let esperado = 50;

  for (const [nombre, tipo, respuesta] of FALLAS) {
    await t.test(nombre, async () => {
      central.simularFalla(respuesta);
      const escaneo = await escanear();
      assert.equal(escaneo.status, 200, JSON.stringify(escaneo.body));
      assert.equal(escaneo.body.existencia_local, esperado);
      const busqueda = await norte.get('/api/productos/buscar?q=paracetamol');
      assert.equal(busqueda.status, 200, JSON.stringify(busqueda.body));
      assert.equal(busqueda.body[0]?.id, 1);
      const venta = await vender();
      assert.equal(venta.status, 200, JSON.stringify(venta.body));
      assert.equal(venta.body.inventarioPendiente, true);
      esperado -= 1;
      const estado = await sincronizacion();
      assert.equal(estado.disponible, false);
      assert.equal(estado.falla.tipo, tipo);
      assert.match(estado.falla.titulo, /central/, 'el aviso está en español');
      assert.doesNotMatch(estado.ultimo_error, /<|b\{\}/, 'sin las etiquetas de la página de error');
      assert.equal((await cliente(servidores.norte.base).login('cajero2', '1234')).status, 200, 'se puede entrar al sistema');

      central.simularFalla(null);
      const bien = await recuperada();
      assert.equal(bien.falla, null);
      assert.equal(stock(), esperado, 'lo vendido se descontó una sola vez');
    });
  }

  await t.test('la base llena (solo lectura) deja vender y se avisa que no guarda', async () => {
    // Contesta las consultas, pero rechaza todo lo que se quiere escribir
    const soloLectura = { status: 400, cuerpo: { code: '25006', message: 'cannot execute UPDATE in a read-only transaction' } };
    central.simularFalla(soloLectura, (metodo) => metodo !== 'GET');
    const venta = await vender();
    assert.equal(venta.status, 200, JSON.stringify(venta.body));
    assert.equal(venta.body.inventarioPendiente, true);
    esperado -= 1;
    assert.equal((await escanear()).body.existencia_local, esperado, 'la caja sí ve lo que ella vendió');
    const estado = await sincronizacion();
    assert.equal(estado.disponible, true, 'las consultas sí contestan');
    assert.equal(estado.falla.tipo, 'plan');
    central.simularFalla(null);
    await recuperada();
    assert.equal(stock(), esperado);
  });

  await t.test('un error de los datos no se confunde con una falla de la central', async () => {
    const repetido = await norte.post('/api/productos', { codigo_barras: CODIGO, descripcion: 'Otro', precio_venta: 10 });
    assert.ok(repetido.status >= 400 && repetido.status < 500, JSON.stringify(repetido.body));
    assert.equal((await sincronizacion()).falla, null);
  });
});
