#!/usr/bin/env node
/**
 * Deja la central lista para EMPEZAR a usar el sistema, con el Eleventa de cada farmacia.
 * Sin --aplicar solo muestra lo que haría (no escribe nada en la central).
 *
 *   node scripts/arrancar-con-eleventa.js --config respaldos/arranque-farmacias.json [--aplicar]
 *
 * La configuración va fuera de git (lleva RFC y teléfonos): cada farmacia con su archivo de Eleventa.
 *   { "farmacias": [
 *       { "nombre": "Nuevo León", "archivo": "C:\\…\\RESPALDO NUEVO LEON.fdb", "sucursal_id": 1, "central": true,
 *         "rfc": "…", "hora_tarde": "16:00" },
 *       { "nombre": "Libertad", "archivo": "C:\\…\\libertad.fdb", "crear": "Sucursal Libertad y 47",
 *         "direccion": "…", "telefono": "…", "rfc": "…", "hora_tarde": "13:00" }        ← sin sucursal_id: se crea
 *   ] }
 *
 * Qué hace, en este orden (antes guarda un respaldo de la central en respaldos\):
 *  1. Limpia lo de operación para empezar en cero: ventas, cortes, clientes, abonos, préstamos, gastos, apoyos,
 *     pedidos, cotizaciones, conteos, movimientos y registro de cambios; la existencia queda en 0.
 *     No toca: usuarios, farmacias, departamentos, productos, la lista del inventario ni los celulares.
 *     Las computadoras ya registradas (cajas) se quedan, para que sigan subiendo sus ventas; con
 *     --borrar-cajas también se borran (solo la primera vez: la única era la laptop de pruebas).
 *  2. Farmacias: crea las que faltan y les pone dirección, teléfono y RFC (los del ticket) y la hora en que
 *     empieza la tarde.
 *  3. Productos nuevos: los que no están en el sistema y en alguna farmacia se movieron en el último año o
 *     tienen piezas. Con los datos de la central (su Eleventa); si ahí no está, los de su farmacia.
 *  4. Precios: costo, venta y mayoreo como en el Eleventa de la central (todas las farmacias igual).
 *  5. Existencia de cada farmacia según su Eleventa. Solo cuenta lo que pasó en ESA farmacia: la base de
 *     una sucursal se hizo copiando la de otra, y lo de antes de la copia era de la otra (esas piezas
 *     "heredadas" quedan en 0). Lo negativo queda en 0. Queda en Movimientos como "Existencia inicial".
 *  6. Lo que se vendió cada semana (para las recomendaciones de pedido): salidas menos devoluciones, sin los
 *     movimientos de 15 o más productos a la vez (apoyos y mermas).
 *
 * Se puede volver a correr (por ejemplo, el día del cambio con archivos frescos), pero SOLO antes de
 * empezar a vender con el sistema: con más de 10 ventas en la central no limpia nada si no se le agrega
 * --borrar-ventas.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  exportarEleventa, renglones, numero, existenciaDespues, leerDepartamentos, unificarDepartamentos,
  claveDepartamento, paraCentral, todas, lotes,
} = require('./importar-eleventa');

const REPO = path.join(__dirname, '..');
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const r3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const VENTAS_DE_PRUEBA = 10; // con más ventas en la central ya no se limpia sin --borrar-ventas
const MOMENTO_GRANDE = 15; // productos distintos en el mismo instante: apoyo o merma, no una venta
const COPIA_MINIMA = 100; // renglones iguales al principio para decir que una base es copia de otra
const DIAS_RECIENTE = 365;

// Lo de operación, en orden para borrar (primero lo que depende de otra tabla)
const TABLAS_OPERACION = [
  ['venta_detalle', 'id'], ['ventas', 'id'], ['cortes', 'id'], ['abonos', 'id'], ['prestamos', 'id'], ['gastos', 'id'], ['clientes', 'id'],
  ['cajas', 'id'], ['apoyo_detalle', 'id'], ['apoyos', 'id'], ['pedido_detalle', 'id'], ['pedidos', 'id'],
  ['cotizacion_detalle', 'id'], ['cotizaciones', 'id'], ['conteo_detalle', 'id'], ['conteos', 'id'],
  ['conteo_ultimos', 'sucursal_id'], ['movimientos_inventario', 'id'], ['bitacora', 'id'],
];
// Una computadora recuerda su caja: si se borra de la central, sus ventas ya no suben. Solo se borran si se pide.
const tablasALimpiar = (plan) => TABLAS_OPERACION.filter(([tabla]) => (plan.borrarCajas || tabla !== 'cajas') && tabla in plan.operacion);

function argumento(nombre) {
  const i = process.argv.indexOf(`--${nombre}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function consultar(builder) {
  const r = await builder;
  if (r.error) throw new Error(r.error.message);
  return r;
}

const restarDias = (dia, n) => {
  const [a, m, d] = dia.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d - n)).toISOString().slice(0, 10);
};
// El lunes de la semana de ese día (las semanas van de lunes a domingo)
const lunesDe = (dia) => {
  const [a, m, d] = dia.split('-').map(Number);
  const fecha = new Date(Date.UTC(a, m - 1, d));
  fecha.setUTCDate(fecha.getUTCDate() - ((fecha.getUTCDay() + 6) % 7));
  return fecha.toISOString().slice(0, 10);
};

// ---------- Leer cada Eleventa ----------
function leerArchivo({ productosTexto, historialTexto, departamentosTexto }) {
  const historial = [];
  for (const c of renglones(historialTexto)) {
    if (c.length !== 6) continue;
    const [id, crudo, cuando, tipo, habia, cantidad] = c;
    historial.push({
      id: Number(id.trim()), crudo, codigo: crudo.trim(), cuando: cuando.trim().slice(0, 19),
      tipo: tipo.trim(), habia: numero(habia), cantidad: numero(cantidad),
    });
  }
  historial.sort((a, b) => a.id - b.id);
  const ultimo = new Map(); // código tal cual → id de su último movimiento
  for (const h of historial) ultimo.set(h.crudo, h.id);
  // Por código limpio; de un código repetido (por ejemplo, con un espacio) queda el que se movió al último
  const productos = new Map();
  for (const campos of renglones(productosTexto)) {
    if (campos.length < 9) continue;
    const crudo = campos[0];
    const resto = campos.slice(-7); // tipo de venta, costo, venta, mayoreo, departamento, mínimo, checado
    const p = {
      codigo: crudo.trim(), crudo,
      descripcion: campos.slice(1, campos.length - 7).join('|').trim().replace(/\s+/g, ' '),
      costo: r2(numero(resto[1])), venta: r2(numero(resto[2])), mayoreo: r2(numero(resto[3])),
      departamento: resto[4].trim(), minimo: Math.max(0, numero(resto[5])), ultimo: ultimo.get(crudo) || 0,
    };
    if (!p.codigo) continue;
    const previo = productos.get(p.codigo);
    if (previo && (previo.ultimo > p.ultimo || (previo.ultimo === p.ultimo && previo.crudo === previo.codigo))) continue;
    productos.set(p.codigo, p);
  }
  return { historial, productos, departamentos: leerDepartamentos(departamentosTexto) };
}

// Cuántos movimientos del principio son iguales en dos historiales (una base copiada de otra)
function prefijoComun(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i].id === b[i].id && a[i].cuando === b[i].cuando && a[i].crudo === b[i].crudo
    && a[i].tipo === b[i].tipo && a[i].cantidad === b[i].cantidad) i += 1;
  return i;
}

// Desde dónde es propio el historial de cada farmacia: la central, desde el principio; una sucursal,
// después de lo que comparte con la base de la que se copió
// Una base solo puede ser copia de otra que ya existía: la central es la primera y las demás van en el orden
// en que abrieron (el de la configuración). Sin ese orden, la madre y la hija se parecen igual (Jazmín
// comparte más historial con Libertad, que salió de ella, que con Nuevo León, de donde salió Jazmín).
function marcarPropio(farmacias) {
  const orden = [...farmacias.filter((f) => f.central), ...farmacias.filter((f) => !f.central)];
  for (const [i, f] of orden.entries()) {
    let inicio = 0;
    let copiaDe = null;
    if (!f.central) {
      for (const otra of orden.slice(0, i)) {
        const comun = prefijoComun(f.historial, otra.historial);
        if (comun >= COPIA_MINIMA && comun > inicio) {
          inicio = comun;
          copiaDe = otra.nombre;
        }
      }
    }
    f.inicioPropio = inicio;
    f.primerIdPropio = f.historial[inicio] ? f.historial[inicio].id : Infinity;
    f.copiaDe = copiaDe;
    f.propioDesde = f.historial[inicio] ? f.historial[inicio].cuando.slice(0, 10) : null;
  }
}

// Lo de cada producto en esa farmacia: su existencia, si se movió en el último año y lo vendido por semana
function analizar(f) {
  const propio = f.historial.slice(f.inicioPropio);
  const hoy = propio.reduce((m, h) => (h.cuando > m ? h.cuando : m), '').slice(0, 10);
  const desdeReciente = hoy ? restarDias(hoy, DIAS_RECIENTE) : '9999-12-31';
  const porCodigo = new Map();
  const de = (codigo) => {
    if (!porCodigo.has(codigo)) porCodigo.set(codigo, { existencia: 0, heredada: false, negativa: false, reciente: false, semanas: new Map() });
    return porCodigo.get(codigo);
  };
  // La existencia de cada código limpio: la que dejó el último movimiento de cualquiera de sus variantes.
  // Si ese movimiento es de antes de la copia, las piezas eran de la otra farmacia: quedan en 0.
  const ultimoDe = new Map();
  for (const h of f.historial) {
    const previo = ultimoDe.get(h.codigo);
    if (!previo || h.id > previo.id) ultimoDe.set(h.codigo, h);
  }
  for (const [codigo, h] of ultimoDe) {
    const info = de(codigo);
    const despues = r3(existenciaDespues(h.tipo, h.habia, h.cantidad));
    if (h.id < f.primerIdPropio) {
      info.heredada = despues > 0;
      info.piezasHeredadas = Math.max(0, despues);
      continue;
    }
    if (despues < 0) info.negativa = true;
    else info.existencia = despues;
  }
  // Movimientos de 15 o más productos en el mismo instante: apoyos y mermas, no ventas
  const porMomento = new Map();
  for (const h of propio) {
    if (h.tipo !== 's') continue;
    if (!porMomento.has(h.cuando)) porMomento.set(h.cuando, new Set());
    porMomento.get(h.cuando).add(h.codigo);
  }
  const grandes = new Set([...porMomento].filter(([, s]) => s.size >= MOMENTO_GRANDE).map(([c]) => c));
  for (const h of propio) {
    const dia = h.cuando.slice(0, 10);
    if (dia >= desdeReciente) de(h.codigo).reciente = true;
    if (h.tipo !== 's' && h.tipo !== 'd') continue;
    if (h.tipo === 's' && grandes.has(h.cuando)) continue;
    const info = de(h.codigo);
    const semana = lunesDe(dia);
    info.semanas.set(semana, r3((info.semanas.get(semana) || 0) + (h.tipo === 's' ? h.cantidad : -h.cantidad)));
  }
  for (const info of porCodigo.values()) for (const [s, v] of info.semanas) if (v <= 0) info.semanas.delete(s);
  return { hoy, desdeReciente, porCodigo, movimientosPropios: propio.length, momentosGrandes: grandes.size };
}

// Prepara cada farmacia: lo que es propio de su historial, su análisis y sus departamentos
function prepararFarmacias(farmacias) {
  marcarPropio(farmacias);
  for (const f of farmacias) {
    f.analisis = analizar(f);
    f.mapaDeptos = unificarDepartamentos(f.departamentos, [...f.productos.values()]).mapa;
  }
  return farmacias;
}

// ---------- Lo que hay en la central ----------
async function leerCentral(supabase) {
  const sb = () => supabase;
  const productos = await todas(() => sb().from('productos')
    .select('id,codigo_barras,descripcion,departamento,precio_costo,precio_venta,precio_mayoreo,usa_inventario,activo').order('id'));
  const sucursales = (await consultar(sb().from('sucursales').select('*').order('id'))).data || [];
  const departamentos = await todas(() => sb().from('departamentos').select('id,nombre,activo').order('id'));
  const horas = (await consultar(sb().from('conteo_config').select('sucursal_id,hora_tarde'))).data || [];
  const operacion = {};
  for (const [tabla] of TABLAS_OPERACION) {
    // Una tabla que la central todavía no tiene (por ejemplo, gastos antes de actualizarla) no se limpia
    const { count, error } = await sb().from(tabla).select('*', { count: 'exact', head: true });
    if (error && /PGRST205|Could not find the table/i.test(`${error.code} ${error.message}`)) continue;
    if (error) throw new Error(error.message);
    operacion[tabla] = count || 0;
  }
  const { count: conPiezas } = await consultar(sb().from('inventario').select('*', { count: 'exact', head: true }).neq('existencia', 0));
  const demanda = await sb().from('demanda_historica').select('sucursal_id', { count: 'exact', head: true });
  const conRfc = await sb().from('sucursales').select('rfc').limit(1);
  return {
    productos, sucursales, departamentos, horas, operacion, inventario_con_piezas: conPiezas || 0,
    estructura_lista: !demanda.error && !conRfc.error,
  };
}

// ---------- El plan (lo que se va a hacer, sin tocar nada) ----------
const cambia = (a, b) => (a == null || b == null ? (a == null) !== (b == null) : Math.abs(Number(a) - Number(b)) > 0.004);

function planear({ farmacias, central, borrarCajas = false }) {
  const principal = farmacias.find((f) => f.central);
  if (!principal) throw new Error('Falta decir cuál farmacia es la central ("central": true)');
  // Los departamentos: el nombre que ya tiene la central (se escriba como se escriba) o uno nuevo
  const deptos = new Map(central.departamentos.filter((d) => d.activo !== false).map((d) => [claveDepartamento(d.nombre), d.nombre]));
  const deptosNuevos = new Map();
  const sinDepartamento = deptos.get(claveDepartamento('SIN DEPARTAMENTO')) || '';
  const nombreDepto = (f, nombre) => {
    const canonico = f.mapaDeptos.has(nombre) ? f.mapaDeptos.get(nombre) : nombre;
    if (!canonico) return '';
    // "." o "+" no son departamentos de verdad (en Nuevo León el "." ya se borró)
    if (!/[\p{L}\p{N}]/u.test(canonico)) return sinDepartamento;
    const clave = claveDepartamento(canonico);
    if (deptos.has(clave)) return deptos.get(clave);
    if (!deptosNuevos.has(clave)) deptosNuevos.set(clave, canonico);
    return deptosNuevos.get(clave);
  };

  // Productos nuevos
  const enCentral = new Map(central.productos.filter((p) => p.codigo_barras && p.activo !== false).map((p) => [p.codigo_barras, p]));
  const nuevos = new Map();
  const sinPrecio = new Set();
  for (const f of farmacias) {
    for (const [codigo, info] of f.analisis.porCodigo) {
      if (enCentral.has(codigo) || nuevos.has(codigo)) continue;
      if (!info.reciente && !(info.existencia > 0)) continue;
      const fuente = principal.productos.has(codigo) ? principal : f.productos.has(codigo) ? f : null;
      if (!fuente) continue;
      const datos = fuente.productos.get(codigo);
      if (!(datos.venta > 0)) {
        sinPrecio.add(codigo);
        continue;
      }
      nuevos.set(codigo, {
        fila: paraCentral({ ...datos, departamento: nombreDepto(fuente, datos.departamento) }),
        minimo: fuente === principal ? r2(datos.minimo) : 0,
        origen: fuente.nombre,
        por: info.reciente ? 'movimiento' : 'piezas',
      });
    }
  }

  // Precios como en el Eleventa de la central
  const precios = [];
  for (const p of enCentral.values()) {
    const datos = principal.productos.get(p.codigo_barras);
    if (!datos || !(datos.venta > 0)) continue;
    const objetivo = paraCentral(datos);
    const cambios = {};
    if (cambia(p.precio_venta, objetivo.precio_venta)) cambios.precio_venta = objetivo.precio_venta;
    if (cambia(p.precio_costo, objetivo.precio_costo)) cambios.precio_costo = objetivo.precio_costo;
    if (cambia(p.precio_mayoreo, objetivo.precio_mayoreo)) cambios.precio_mayoreo = objetivo.precio_mayoreo;
    if (Object.keys(cambios).length) {
      precios.push({ id: Number(p.id), descripcion: p.descripcion, antes: { precio_venta: p.precio_venta, precio_costo: p.precio_costo, precio_mayoreo: p.precio_mayoreo }, cambios });
    }
  }
  const costoDe = (codigo) => {
    if (nuevos.has(codigo)) return nuevos.get(codigo).fila.precio_costo;
    const p = enCentral.get(codigo);
    const cambio = p && precios.find((x) => x.id === Number(p.id));
    return Number(cambio && cambio.cambios.precio_costo != null ? cambio.cambios.precio_costo : p ? p.precio_costo : 0) || 0;
  };
  const usaInventario = (codigo) => nuevos.has(codigo) || (enCentral.has(codigo) && enCentral.get(codigo).usa_inventario !== false);

  // Farmacias, existencias y lo vendido por semana
  const porFarmacia = farmacias.map((f) => {
    const existencias = [];
    const demanda = [];
    let heredadas = 0;
    let piezasHeredadas = 0;
    let negativas = 0;
    let fueraDeCatalogo = 0;
    for (const [codigo, info] of f.analisis.porCodigo) {
      if (info.heredada) heredadas += 1;
      piezasHeredadas += info.piezasHeredadas || 0;
      if (info.negativa) negativas += 1;
      const enCatalogo = usaInventario(codigo);
      if (info.existencia > 0) {
        if (enCatalogo) existencias.push({ codigo, existencia: info.existencia, costo: costoDe(codigo) });
        else fueraDeCatalogo += 1;
      }
      if (enCatalogo) for (const [semana, piezas] of info.semanas) demanda.push({ codigo, semana, piezas });
    }
    const sucursal = f.sucursal_id ? central.sucursales.find((s) => Number(s.id) === Number(f.sucursal_id))
      : central.sucursales.find((s) => s.nombre === f.crear);
    if (f.sucursal_id && !sucursal) throw new Error(`No existe la sucursal ${f.sucursal_id} (${f.nombre})`);
    const datos = {};
    for (const campo of ['direccion', 'telefono', 'rfc']) {
      if (f[campo] != null && (!sucursal || String(sucursal[campo] || '') !== String(f[campo]))) datos[campo] = String(f[campo]);
    }
    const desdeUnAno = restarDias(f.analisis.hoy || '2000-01-01', 364);
    return {
      nombre: f.nombre,
      archivo: path.basename(f.archivo || ''),
      sucursal_id: sucursal ? Number(sucursal.id) : null,
      crear: sucursal ? null : f.crear,
      datos,
      hora_tarde: f.hora_tarde || null,
      copia_de: f.copiaDe,
      propio_desde: f.propioDesde,
      movimientos_propios: f.analisis.movimientosPropios,
      ultimo_movimiento: f.analisis.hoy,
      momentos_grandes: f.analisis.momentosGrandes,
      existencias,
      heredadas,
      piezas_heredadas: r2(piezasHeredadas),
      negativas,
      fuera_de_catalogo: fueraDeCatalogo,
      demanda,
      vendido_ultimo_ano: r2(demanda.filter((d) => d.semana >= desdeUnAno).reduce((t, d) => t + d.piezas, 0)),
    };
  });
  return {
    farmacias: porFarmacia, nuevos, sinPrecio, deptosNuevos: [...deptosNuevos.values()], precios,
    operacion: central.operacion, inventario_con_piezas: central.inventario_con_piezas, borrarCajas: Boolean(borrarCajas),
  };
}

function resumir(plan) {
  const nuevos = [...plan.nuevos.values()];
  const cuenta = (lista, fn) => lista.reduce((m, x) => m.set(fn(x), (m.get(fn(x)) || 0) + 1), new Map());
  return {
    limpieza: {
      ...Object.fromEntries(tablasALimpiar(plan).map(([tabla]) => [tabla, plan.operacion[tabla] || 0])),
      ...(plan.borrarCajas ? {} : { cajas_registradas_se_quedan: plan.operacion.cajas || 0 }),
      existencias_que_quedan_en_0: plan.inventario_con_piezas,
    },
    farmacias: plan.farmacias.map((f) => ({
      farmacia: f.nombre,
      ...(f.crear ? { se_crea: f.crear } : { sucursal_id: f.sucursal_id }),
      ...(Object.keys(f.datos).length ? { datos_del_ticket: f.datos } : {}),
      ...(f.hora_tarde ? { la_tarde_empieza: f.hora_tarde } : {}),
      historial_propio: f.copia_de ? `desde ${f.propio_desde} (antes era copia de ${f.copia_de})` : `desde ${f.propio_desde}`,
      ultimo_movimiento: f.ultimo_movimiento,
      existencia: {
        productos_con_piezas: f.existencias.length,
        piezas: r2(f.existencias.reduce((t, e) => t + e.existencia, 0)),
        valor_a_costo: r2(f.existencias.reduce((t, e) => t + e.existencia * e.costo, 0)),
        heredadas_quedan_en_0: f.heredadas,
        piezas_heredadas_que_no_se_cargan: f.piezas_heredadas,
        negativas_quedan_en_0: f.negativas,
        con_piezas_pero_fuera_del_catalogo: f.fuera_de_catalogo,
      },
      vendido_por_semana: { renglones: f.demanda.length, productos: new Set(f.demanda.map((d) => d.codigo)).size, piezas_ultimo_ano: f.vendido_ultimo_ano, apoyos_y_mermas_que_no_cuentan: f.momentos_grandes },
    })),
    productos_nuevos: {
      total: nuevos.length,
      por_moverse_en_el_ultimo_ano: nuevos.filter((n) => n.por === 'movimiento').length,
      solo_por_tener_piezas: nuevos.filter((n) => n.por === 'piezas').length,
      datos_de: Object.fromEntries(cuenta(nuevos, (n) => n.origen)),
      sin_precio_no_entran: plan.sinPrecio.size,
      departamentos_nuevos: plan.deptosNuevos,
      ejemplos: nuevos.slice(0, 6).map((n) => `${n.fila.descripcion} ($${n.fila.precio_venta})`),
    },
    precios: {
      productos_que_cambian: plan.precios.length,
      venta: plan.precios.filter((p) => 'precio_venta' in p.cambios).length,
      costo: plan.precios.filter((p) => 'precio_costo' in p.cambios).length,
      mayoreo: plan.precios.filter((p) => 'precio_mayoreo' in p.cambios).length,
      ejemplos: plan.precios.filter((p) => 'precio_venta' in p.cambios).slice(0, 6)
        .map((p) => `${p.descripcion}: $${r2(p.antes.precio_venta)} → $${p.cambios.precio_venta}`),
    },
  };
}

// ---------- Respaldo ----------
async function respaldar(supabase, archivo) {
  const tablas = ['sucursales', 'departamentos', 'productos', 'inventario', 'conteo_config', 'conteo_lista',
    ...TABLAS_OPERACION.map(([t]) => t), 'demanda_historica'];
  const datos = {};
  for (const tabla of tablas) {
    const orden = TABLAS_OPERACION.find(([t]) => t === tabla)?.[1] || (['conteo_config', 'conteo_lista', 'demanda_historica'].includes(tabla) ? 'sucursal_id' : 'id');
    datos[tabla] = await todas(() => supabase.from(tabla).select('*').order(orden));
  }
  fs.mkdirSync(path.dirname(archivo), { recursive: true });
  fs.writeFileSync(archivo, JSON.stringify({ fecha: new Date().toISOString(), ...datos }));
  return Object.fromEntries(Object.entries(datos).map(([t, f]) => [t, f.length]));
}

// ---------- Hacerlo ----------
async function aplicarPlan(supabase, plan, { alAvanzar = () => {} } = {}) {
  const sb = () => supabase;
  const ahora = () => new Date().toISOString();
  const hecho = { limpieza: {}, farmacias: [], productos_nuevos: 0, precios: 0, existencias: {}, demanda: {} };

  // 1. Operación en cero y la existencia en 0
  for (const [tabla, columna] of tablasALimpiar(plan)) {
    await consultar(sb().from(tabla).delete().gte(columna, 0));
    const { count } = await consultar(sb().from(tabla).select('*', { count: 'exact', head: true }));
    if (count) throw new Error(`No se pudo limpiar ${tabla}: quedan ${count}`);
    hecho.limpieza[tabla] = plan.operacion[tabla] || 0;
    alAvanzar(`limpieza: ${tabla}`);
  }
  await consultar(sb().from('inventario').update({ existencia: 0, updated_at: ahora() }).neq('existencia', 0));

  // 2. Farmacias: las nuevas, sus datos del ticket y la hora de la tarde
  for (const f of plan.farmacias) {
    if (!f.sucursal_id) {
      const { data } = await consultar(sb().from('sucursales')
        .insert({ nombre: f.crear, direccion: f.datos.direccion || '', telefono: f.datos.telefono || '', rfc: f.datos.rfc || '', es_central: false, activa: true })
        .select('id'));
      f.sucursal_id = Number(data[0].id);
      hecho.farmacias.push(`${f.crear}: se creó (id ${f.sucursal_id})`);
    } else if (Object.keys(f.datos).length) {
      await consultar(sb().from('sucursales').update({ ...f.datos, updated_at: ahora() }).eq('id', f.sucursal_id));
      hecho.farmacias.push(`${f.nombre}: ${Object.keys(f.datos).join(', ')}`);
    }
    if (f.hora_tarde) {
      await consultar(sb().from('conteo_config').upsert({ sucursal_id: f.sucursal_id, hora_tarde: f.hora_tarde, updated_at: ahora() }, { onConflict: 'sucursal_id' }));
    }
  }

  // 3. Departamentos y productos nuevos
  if (plan.deptosNuevos.length) {
    await consultar(sb().from('departamentos').upsert(plan.deptosNuevos.map((nombre) => ({ nombre, activo: true })), { onConflict: 'nombre', ignoreDuplicates: true }));
  }
  const nuevos = [...plan.nuevos.values()];
  for (const lote of lotes(nuevos, 400)) {
    const { data } = await consultar(sb().from('productos').upsert(lote.map((n) => n.fila), { onConflict: 'codigo_barras', ignoreDuplicates: true }).select('id'));
    hecho.productos_nuevos += (data || []).length;
    alAvanzar(`productos nuevos: ${hecho.productos_nuevos} de ${nuevos.length}`);
  }

  // 4. Precios
  for (const p of plan.precios) {
    await consultar(sb().from('productos').update({ ...p.cambios, updated_at: ahora() }).eq('id', p.id));
    hecho.precios += 1;
    if (hecho.precios % 50 === 0) alAvanzar(`precios: ${hecho.precios} de ${plan.precios.length}`);
  }

  // Cada producto con su renglón de existencia en cada farmacia (los nuevos y la farmacia nueva)
  const catalogo = await todas(() => sb().from('productos').select('id,codigo_barras,precio_costo,usa_inventario').eq('activo', true).order('id'));
  const idDe = new Map(catalogo.filter((p) => p.codigo_barras).map((p) => [p.codigo_barras, Number(p.id)]));
  const sucursales = ((await consultar(sb().from('sucursales').select('id,es_central').eq('activa', true).order('id'))).data || []);
  const central = sucursales.find((s) => s.es_central);
  const minimoNuevo = new Map(nuevos.map((n) => [n.fila.codigo_barras, n.minimo]));
  const renglones = [];
  for (const p of catalogo) {
    for (const s of sucursales) {
      renglones.push({ producto_id: Number(p.id), sucursal_id: Number(s.id), existencia: 0, minimo: central && Number(s.id) === Number(central.id) ? (minimoNuevo.get(p.codigo_barras) || 0) : 0 });
    }
  }
  for (const lote of lotes(renglones, 1000)) {
    await consultar(sb().from('inventario').upsert(lote, { onConflict: 'producto_id,sucursal_id', ignoreDuplicates: true }));
  }

  // 5. La existencia de cada farmacia (y su movimiento "Existencia inicial")
  for (const f of plan.farmacias) {
    const filas = f.existencias.filter((e) => idDe.has(e.codigo));
    for (const lote of lotes(filas, 500)) {
      await consultar(sb().from('inventario').upsert(
        lote.map((e) => ({ producto_id: idDe.get(e.codigo), sucursal_id: f.sucursal_id, existencia: e.existencia, updated_at: ahora() })),
        { onConflict: 'producto_id,sucursal_id' }
      ));
      await consultar(sb().from('movimientos_inventario').insert(lote.map((e) => ({
        producto_id: idDe.get(e.codigo), sucursal_id: f.sucursal_id, tipo: 'ajuste', cantidad: e.existencia, usuario_id: null,
        nota: `Existencia inicial desde Eleventa (${f.archivo})`, existencia_resultante: e.existencia,
      }))));
    }
    hecho.existencias[f.nombre] = { productos: filas.length, piezas: r2(filas.reduce((t, e) => t + e.existencia, 0)) };
    alAvanzar(`existencia de ${f.nombre}: ${filas.length} productos`);
  }

  // 6. Lo vendido por semana (se reemplaza lo que hubiera de esas farmacias)
  for (const f of plan.farmacias) {
    await consultar(sb().from('demanda_historica').delete().eq('sucursal_id', f.sucursal_id));
    const filas = f.demanda.filter((d) => idDe.has(d.codigo)).map((d) => ({
      sucursal_id: f.sucursal_id, producto_id: idDe.get(d.codigo), semana: d.semana, piezas: d.piezas, origen: 'eleventa',
    }));
    for (const lote of lotes(filas, 1000)) await consultar(sb().from('demanda_historica').insert(lote));
    hecho.demanda[f.nombre] = filas.length;
    alAvanzar(`ventas por semana de ${f.nombre}: ${filas.length}`);
  }

  // En el registro de cambios del jefe, para que sepa de dónde salió lo que hay
  const registros = [
    { tipo: 'producto_alta', descripcion: `Arranque: ${hecho.productos_nuevos} producto(s) nuevo(s) desde Eleventa` },
    { tipo: 'producto_cambio', descripcion: `Arranque: precios de ${hecho.precios} producto(s) igualados con el Eleventa de la central` },
    ...plan.farmacias.map((f) => ({
      tipo: 'existencia_carga', sucursal_id: f.sucursal_id,
      descripcion: `Arranque: existencia de ${f.nombre} desde su Eleventa (${hecho.existencias[f.nombre].productos} productos, ${hecho.existencias[f.nombre].piezas} piezas)`,
    })),
  ];
  await sb().from('bitacora').insert(registros.map((r) => ({ clave: crypto.randomUUID(), origen: 'importación', detalle: {}, ...r }))).then(() => {}, () => {});
  return hecho;
}

async function main() {
  const archivoConfig = path.resolve(argumento('config') || path.join(REPO, 'respaldos', 'arranque-farmacias.json'));
  const config = JSON.parse(fs.readFileSync(archivoConfig, 'utf8'));
  const aplicar = process.argv.includes('--aplicar');
  const farmacias = config.farmacias.map((f) => {
    console.log(`Leyendo ${path.basename(f.archivo)}…`);
    return { ...f, ...leerArchivo(exportarEleventa({ fdb: f.archivo, carpetaEleventa: config.eleventa || undefined })) };
  });
  prepararFarmacias(farmacias);

  require('dotenv').config({ path: path.join(REPO, '.env'), quiet: true });
  const url = process.env.SUPABASE_URL;
  const llave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !llave) throw new Error('Falta SUPABASE_URL o la llave en el .env');
  const { createClient } = require('@supabase/supabase-js');
  const supabase = createClient(url, llave, { auth: { persistSession: false, autoRefreshToken: false } });
  const central = await leerCentral(supabase);
  const plan = planear({ farmacias, central, borrarCajas: process.argv.includes('--borrar-cajas') });
  console.log(JSON.stringify(resumir(plan), null, 2));
  if (!aplicar) {
    console.log('\nSolo se revisó: para hacerlo agrega --aplicar.');
    return;
  }
  if (!central.estructura_lista) throw new Error('Primero hay que actualizar la base central (columna rfc de sucursales y tabla demanda_historica)');
  // Ya empezaron a vender con el sistema: limpiar borraría ventas de verdad
  if (central.operacion.ventas > VENTAS_DE_PRUEBA && !process.argv.includes('--borrar-ventas')) {
    throw new Error(`La central ya tiene ${central.operacion.ventas} ventas. Si ya empezaron a usar el sistema, esto las borraría todas. Solo si de verdad son de prueba, agrega --borrar-ventas`);
  }
  const respaldo = path.join(REPO, 'respaldos', `central-antes-de-arrancar-${new Date().toISOString().slice(0, 10)}.json`);
  console.log('Respaldo de la central:', await respaldar(supabase, respaldo), '→', path.relative(REPO, respaldo));
  const hecho = await aplicarPlan(supabase, plan, { alAvanzar: (t) => process.stdout.write(`  ${t}${' '.repeat(20)}\r`) });
  console.log('\nListo:', JSON.stringify(hecho, null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`No se pudo: ${error.message}`);
    process.exit(1);
  });
}

module.exports = { leerArchivo, prefijoComun, marcarPropio, analizar, prepararFarmacias, leerCentral, planear, resumir, aplicarPlan, respaldar, lunesDe, TABLAS_OPERACION };
