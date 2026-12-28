'use strict';
// El jefe pide periodos largos (un año, "desde que empezamos"): el reporte y los cortes salen completos, sin
// recortar el periodo por su cuenta, y sin preguntarle a la central por los años en que no había nada.
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenarioCentral, entrar } = require('../helpers/escenario');

const DIA_MS = 86400000;
const r2 = (n) => Math.round(n * 100) / 100;
const dia = (hace) => new Date(Date.now() - hace * DIA_MS).toLocaleDateString('sv-SE');

// Un instante de ese día (hora de esta máquina, que es la de las computadoras de la prueba)
function instante(hace, horas, minutos = 0) {
  const [a, m, d] = dia(hace).split('-').map(Number);
  return new Date(a, m - 1, d, horas, minutos).toISOString();
}

// 200 días de 3 farmacias: cada día 2 ventas en efectivo, 1 con tarjeta, 1 mixta, y a veces una cancelada, una
// devolución o un abono. Cada venta trae sus dos renglones.
function sembrarHistoria(db, { dias = 200 } = {}) {
  const insertar = (tabla, fila) => {
    const columnas = Object.keys(fila);
    return Number(db.prepare(`INSERT INTO ${tabla} (${columnas.join(',')}) VALUES (${columnas.map((c) => `@${c}`).join(',')})`).run(fila).lastInsertRowid);
  };
  db.transaction(() => {
    insertar('productos', { id: 1, codigo_barras: '7501000000011', descripcion: 'Paracetamol', departamento: 'Analgésicos', precio_costo: 4, precio_venta: 10 });
    insertar('productos', { id: 2, codigo_barras: '7501000000028', descripcion: 'Vitamina C', departamento: 'Vitaminas', precio_costo: 5, precio_venta: 12.5 });
    for (const s of [1, 2, 3]) insertar('cajas', { id: s, clave: `caja-${s}`, sucursal_id: s, numero: 1, nombre: `PC ${s}` });
    let n = 0;
    const vender = (s, fecha, extra = {}) => {
      n += 1;
      const signo = extra.devolucion ? -1 : 1;
      const lineas = [[1, 'Paracetamol', 'Analgésicos', 1 + (n % 3), 10, 4], [2, 'Vitamina C', 'Vitaminas', 1, 12.5, 5]];
      const total = r2(signo * lineas.reduce((t, l) => t + l[3] * l[4], 0));
      const id = insertar('ventas', {
        clave: `v-${n}`, caja_id: s, sucursal_id: s, venta_local_id: n, folio: n, usuario_id: s, forma_pago: extra.forma || 'efectivo',
        total, costo: 0, piezas: 0, pago_efectivo: extra.forma === 'mixto' ? 5 : null, pago_tarjeta: extra.forma === 'mixto' ? r2(total - 5) : null,
        fecha, cancelada: extra.cancelada ? 1 : 0, cancelada_por: extra.cancelada ? s : null, cancelada_fecha: extra.cancelada ? fecha : null,
      });
      for (const [producto, nombre, departamento, cantidad, precio, costo] of lineas) {
        insertar('venta_detalle', {
          venta_id: id, sucursal_id: s, fecha, producto_id: producto, descripcion: nombre, departamento,
          cantidad: signo * cantidad, precio_unitario: precio, costo_unitario: costo, importe: r2(signo * cantidad * precio),
        });
      }
    };
    for (let d = 0; d < dias; d += 1) {
      for (const s of [1, 2, 3]) {
        // Al filo de la medianoche, para que ningún tramo se quede con las ventas del vecino
        vender(s, instante(d, 0, 0));
        vender(s, d === 0 ? instante(d, 0, 1) : instante(d, 23, 59));
        vender(s, instante(d, 0, 5), { forma: 'tarjeta' });
        vender(s, instante(d, 0, 7), { forma: 'mixto' });
        if (d % 5 === s) vender(s, instante(d, 0, 9), { cancelada: true });
        if (d % 7 === s) vender(s, instante(d, 0, 11), { devolucion: true });
        if (d % 4 === s) {
          insertar('abonos', { clave: `a-${d}-${s}`, caja_id: s, sucursal_id: s, abono_local_id: d + 1, cliente_clave: 'c', usuario_id: s, monto: 10.1, fecha: instante(d, 0, 13) });
        }
        insertar('cortes', {
          clave: `c-${d}-${s}`, caja_id: s, sucursal_id: s, corte_local_id: d + 1, usuario_id: s, fecha: instante(d, 0, 15),
          num_ventas: 4, total_vendido: 100, efectivo_esperado: 600, efectivo_contado: 600, detalle: '{}',
        });
      }
    }
  })();
}

// Las mismas cuentas, hechas directo en la base
function aMano(db, hace, sucursal = null) {
  const donde = `fecha >= '${instante(hace, 0)}' ${sucursal ? `AND sucursal_id = ${sucursal}` : ''}`;
  const una = (sql) => db.prepare(sql).get();
  const v = una(`SELECT COUNT(*) AS n, SUM(total) AS total FROM ventas WHERE cancelada = 0 AND ${donde}`);
  const dev = una(`SELECT COUNT(*) AS n, COALESCE(-SUM(total), 0) AS total FROM ventas WHERE cancelada = 0 AND total < 0 AND ${donde}`);
  const costo = una(`SELECT SUM(cantidad * costo_unitario) AS costo, SUM(cantidad) AS piezas FROM venta_detalle
    WHERE venta_id IN (SELECT id FROM ventas WHERE cancelada = 0) AND ${donde}`);
  const canceladas = una(`SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS total FROM ventas WHERE cancelada = 1 AND ${donde}`);
  const abonos = una(`SELECT COUNT(*) AS n, COALESCE(SUM(monto), 0) AS total FROM abonos WHERE ${donde}`);
  return {
    num_ventas: v.n - dev.n,
    total_vendido: r2(v.total),
    ganancia: r2(v.total - costo.costo),
    piezas: costo.piezas,
    efectivo: r2(una(`SELECT SUM(CASE forma_pago WHEN 'efectivo' THEN total WHEN 'mixto' THEN pago_efectivo ELSE 0 END) AS t FROM ventas WHERE cancelada = 0 AND ${donde}`).t),
    tarjeta: r2(una(`SELECT SUM(CASE forma_pago WHEN 'tarjeta' THEN total WHEN 'mixto' THEN pago_tarjeta ELSE 0 END) AS t FROM ventas WHERE cancelada = 0 AND ${donde}`).t),
    canceladas: { num: canceladas.n, total: r2(canceladas.total) },
    devoluciones: { num: dev.n, total: r2(dev.total) },
    abonos: { num: abonos.n, total: r2(abonos.total) },
  };
}

test('el jefe ve completos los periodos de más de tres meses', async (t) => {
  const { central, servidores, cerrarTodo } = await escenarioCentral({ computadoras: ['central'] });
  t.after(cerrarTodo);
  sembrarHistoria(central.db);
  const admin = await entrar(servidores.central.base, 'admin', 'admin');
  await admin.post('/api/admin/usuarios', { nombre: 'Laura Jefa', usuario: 'laura', password: 'jefa1234', rol: 'jefe', sucursal_id: 1 });
  const jefa = await entrar(servidores.central.base, 'laura', 'jefa1234', { caja: false });
  const reporte = async (desde, hasta = dia(0), extra = '&sucursal_id=todas') => {
    const r = await jefa.get(`/api/reportes/ventas?desde=${desde}&hasta=${hasta}${extra}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.fuente, 'central');
    return r.body;
  };
  const comparar = (r, esperado, que) => {
    for (const [campo, valor] of Object.entries(esperado)) assert.deepEqual(r[campo], valor, `${que}: ${campo}`);
  };

  // 31 días todavía se lee de una vez; desde 32 se lee por tramos
  for (const dias of [1, 31, 32, 93, 94, 200]) {
    await t.test(`${dias} día(s): los totales son los de la base`, async () => {
      const r = await reporte(dia(dias - 1));
      comparar(r, aMano(central.db, dias - 1), `${dias} días`);
      assert.equal(r.desde, dia(dias - 1));
      assert.equal(r.por_dia.length, dias, 'un renglón por día');
      assert.equal(r2(r.por_dia.reduce((s, x) => s + x.total, 0)), r.total_vendido);
      assert.equal(r2(r.por_sucursal.reduce((s, x) => s + x.total, 0)), r.total_vendido);
      assert.equal(r2(r.por_departamento.reduce((s, x) => s + x.importe, 0)), r.total_vendido);
      assert.equal(r.canceladas_detalle.length, r.canceladas.num, 'todas las canceladas con su detalle');
    });
  }

  await t.test('una sola sucursal, y un periodo que no llega hasta hoy', async () => {
    comparar(await reporte(dia(199), dia(0), '&sucursal_id=2'), aMano(central.db, 199, 2), 'Norte');
    const viejo = await reporte(dia(199), dia(100));
    assert.equal(viejo.por_dia.length, 100);
    assert.equal(viejo.por_dia[0].dia, dia(199));
    assert.equal(viejo.por_dia[99].dia, dia(100));
    assert.equal(r2(viejo.total_vendido + (await reporte(dia(99))).total_vendido), (await reporte(dia(199))).total_vendido);
  });

  await t.test('"desde 2005" no pregunta por los años vacíos, y una fecha a medio escribir no truena', async () => {
    const antes = central.estadisticas.peticiones;
    const r = await reporte('2005-01-01');
    comparar(r, aMano(central.db, 199), 'desde 2005');
    const peticiones = central.estadisticas.peticiones - antes;
    // 29 semanas con ventas a 3 consultas cada una, más unas cuantas de orillas y nombres (20 años serían más de 3000)
    assert.ok(peticiones < 130, `hizo ${peticiones} consultas`);
    comparar(await reporte('0202-01-01'), aMano(central.db, 199), 'año a medio escribir');
    comparar(await reporte(dia(0), '2005-01-01'), aMano(central.db, 199), 'fechas al revés');
    assert.equal((await reporte('2005-01-01', '2006-01-01')).num_ventas, 0, 'un periodo sin nada');
  });

  await t.test('los cortes salen todos, también cuando son más de 300', async () => {
    const cortes = (await jefa.get(`/api/ventas-central/cortes?desde=${dia(199)}&hasta=${dia(0)}`)).body.cortes;
    assert.equal(cortes.length, 600);
    assert.equal(new Set(cortes.map((c) => c.id)).size, 600, 'sin repetir');
    assert.deepEqual(cortes.map((c) => c.fecha), cortes.map((c) => c.fecha).sort().reverse(), 'del más nuevo al más viejo');
    assert.equal((await jefa.get(`/api/ventas-central/cortes?desde=${dia(199)}&hasta=${dia(0)}&sucursal_id=3`)).body.cortes.length, 200);
  });
});
