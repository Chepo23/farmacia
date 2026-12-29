// Lo que ve y autoriza el jefe, con las mismas reglas en el celular (función "movil") y en cada
// computadora (src/supervision.js):
// - Movimientos de inventario como en Eleventa: cuánto había, cuánto hay, quién lo hizo y por qué.
// - Registro de cambios: precios, altas, usuarios, cancelaciones, cortes, salidas de efectivo...
// - Inventario de todas las sucursales: valor, bajo mínimo, agotados, negativos y sin movimiento.
// - Inventario de la semana: cada semana (de lunes a domingo, el día que la farmacia pueda) se cuenta la
//   lista que arma el jefe, con el celular y sin ver lo que dice el sistema; lo que no cuadra se recuenta
//   una vez y lleva motivo; al terminar, la existencia queda en lo que se contó y el jefe lo revisa en la
//   Revisión semanal. Se respetan las ventas hechas mientras se cuenta.
//
// Como el resto de la función, no depende de Deno ni de Node: recibe el cliente de Supabase ya creado.

export const ZONA_HORARIA = 'America/Mexico_City';
export const DIAS_SIN_MOVIMIENTO = 60;
// Más piezas que estas de un producto, escritas de una vez, son un código de barras escaneado en la cantidad
const PIEZAS_MAXIMAS = 100000;
export const codigoEnPiezas = (n) => (Number(n) > PIEZAS_MAXIMAS ? `${n} parece un código de barras, no una cantidad de piezas` : '');

const EPS = 0.005;
const DIA_MS = 86400000;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const esperar = (ms) => new Promise((listo) => setTimeout(listo, ms));

function lotes(lista, tamano) {
  const salida = [];
  for (let i = 0; i < lista.length; i += tamano) salida.push(lista.slice(i, i + tamano));
  return salida;
}

function idsValidos(ids) {
  return [...new Set((ids || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
}

export const esJefe = (u) => Boolean(u) && (u.jefe === true || Number(u.jefe) === 1) && u.rol === 'admin' && Number(u.es_central) === 1;
const esAdminCentral = (u) => Boolean(u) && u.rol === 'admin' && Number(u.es_central) === 1;

// ---------- Clases de movimiento (para mostrarlos y filtrarlos como en Eleventa) ----------
// Las ventas tienen su tipo; lo demás se reconoce por la nota que escribe cada operación.
const CLASES = [
  { clase: 'cancelacion', prefijos: ['Cancelación de la venta'] },
  { clase: 'devolucion', prefijos: ['Devolución de la venta'] },
  { clase: 'apoyo', prefijos: ['Apoyo folio', 'Cancelación del apoyo'] },
  { clase: 'conteo', prefijos: ['Conteo físico', 'Inventario de la semana', 'Inventario completo', 'Inventario del día', 'Inventario de la mañana', 'Inventario de la tarde'] },
  { clase: 'recepcion', prefijos: ['Recepción de mercancía'] },
  { clase: 'alta', prefijos: ['Existencia inicial'] },
  { clase: 'prestamo', prefijos: ['Préstamo P-', 'Devolución del préstamo P-'] },
];
export const TIPOS_MOVIMIENTO = ['venta', 'entrada', 'salida', 'ajuste', 'apoyo', 'conteo', 'cancelacion', 'devolucion', 'recepcion', 'alta', 'prestamo'];

export function claseDeMovimiento(tipo, nota) {
  if (tipo === 'venta') return 'venta';
  const texto = String(nota || '');
  for (const c of CLASES) if (c.prefijos.some((p) => texto.startsWith(p))) return c.clase;
  return tipo; // entrada, salida o ajuste hechos a mano
}

export function deltaDe(tipo, cantidad) {
  if (tipo === 'entrada') return r2(cantidad);
  if (tipo === 'salida' || tipo === 'venta') return -r2(cantidad);
  return null; // ajuste: fija la existencia
}

// ---------- Registro de cambios ----------
export const TIPOS_CAMBIO = {
  producto_alta: 'Alta de producto',
  producto_cambio: 'Cambio de producto',
  producto_baja: 'Baja de producto',
  departamento_baja: 'Departamento eliminado',
  usuario_alta: 'Alta de usuario',
  usuario_cambio: 'Cambio de usuario',
  usuario_baja: 'Baja de usuario',
  usuario_reactivado: 'Usuario reactivado',
  sucursal_alta: 'Alta de sucursal',
  sucursal_cambio: 'Cambio de sucursal',
  sucursal_baja: 'Baja de sucursal',
  venta_cancelada: 'Venta cancelada',
  corte: 'Corte de caja',
  apertura_corregida: 'Apertura de caja corregida',
  efectivo_salida: 'Salida de efectivo',
  efectivo_entrada: 'Entrada de efectivo',
  efectivo_quitado: 'Entrada o salida de efectivo quitada',
  apoyo_enviado: 'Apoyo enviado',
  apoyo_recibido: 'Apoyo recibido',
  apoyo_cancelado: 'Apoyo cancelado',
  cotizacion_creada: 'Cotización enviada',
  cotizacion_cancelada: 'Cotización cancelada',
  conteo_terminado: 'Inventario terminado',
  conteo_autorizado: 'Ajustes del inventario',
  conteo_config: 'Turnos del inventario',
  conteo_lista: 'Lista del inventario',
  conteo_completo: 'Inventario completo',
  conteo_importante: 'Producto importante para contar',
  existencia_carga: 'Carga de existencias',
  inventario_revisado: 'Revisión semanal del inventario',
  precio_en_venta: 'Precio cambiado en una venta',
  venta_en_cero: 'Producto vendido en $0',
  venta_sin_existencia: 'Vendido sin existencia en el sistema',
  a_medias: 'Se quedó a medias (se cerró el programa)',
  devolucion: 'Devolución de un producto',
  abono_cancelado: 'Abono cancelado',
  credito_cliente: 'Crédito de un cliente',
  prestamo: 'Préstamo a otra farmacia',
  prestamo_devuelto: 'Devolución de un préstamo',
  gasto: 'Gasto',
  gasto_cancelado: 'Gasto cancelado',
};
export const GRUPOS_CAMBIO = {
  productos: ['producto_alta', 'producto_cambio', 'producto_baja', 'departamento_baja'],
  usuarios: ['usuario_alta', 'usuario_cambio', 'usuario_baja', 'usuario_reactivado', 'sucursal_alta', 'sucursal_cambio', 'sucursal_baja'],
  caja: ['venta_cancelada', 'corte', 'apertura_corregida', 'efectivo_salida', 'efectivo_entrada', 'efectivo_quitado', 'precio_en_venta', 'venta_en_cero',
    'venta_sin_existencia', 'a_medias', 'devolucion', 'abono_cancelado', 'credito_cliente', 'gasto', 'gasto_cancelado'],
  apoyos: ['apoyo_enviado', 'apoyo_recibido', 'apoyo_cancelado', 'prestamo', 'prestamo_devuelto'],
  cotizaciones: ['cotizacion_creada', 'cotizacion_cancelada'],
  conteos: ['conteo_terminado', 'conteo_autorizado', 'conteo_config', 'conteo_lista', 'conteo_completo', 'conteo_importante', 'existencia_carga', 'inventario_revisado'],
};

// "precio $28.00 → $30.00, costo $14.50 → $15.00": para el registro de cambios
// Precios que conviene revisar antes de guardar. No se prohíben (a veces son a propósito): la pantalla pregunta y, si
// dicen que sí, se guardan. Un cóctel tiene su propia regla de precio y no se revisa aquí.
export function preciosDudosos(p) {
  if (!p || p.es_coctel) return [];
  const num = (v) => (v === '' || v == null ? null : Number(v));
  const dinero = (n) => `$${Number(n).toFixed(2)}`;
  const costo = num(p.precio_costo) || 0;
  const venta = num(p.precio_venta);
  const mayoreo = num(p.precio_mayoreo);
  const piezas = Number(p.piezas_caja) >= 2 ? Number(p.piezas_caja) : null;
  const caja = num(p.precio_caja);
  const avisos = [];
  if (venta === 0) avisos.push('El precio de venta es $0.');
  else if (venta != null && costo > 0 && venta < costo - 0.005) avisos.push(`Se vende abajo del costo (${dinero(venta)} contra ${dinero(costo)} de costo).`);
  if (mayoreo != null && mayoreo > 0) {
    if (venta > 0 && mayoreo >= venta - 0.005) avisos.push(`El mayoreo (${dinero(mayoreo)}) no es más barato que el precio normal (${dinero(venta)}).`);
    else if (costo > 0 && mayoreo < costo - 0.005) avisos.push(`El mayoreo (${dinero(mayoreo)}) queda abajo del costo (${dinero(costo)}).`);
  }
  if (piezas && caja > 0) {
    if (venta > 0 && caja > venta * piezas + 0.005) avisos.push(`La caja (${dinero(caja)}) cuesta más que sus ${piezas} piezas sueltas (${dinero(venta * piezas)}).`);
    else if (costo > 0 && caja < costo * piezas - 0.005) avisos.push(`La caja (${dinero(caja)}) queda abajo del costo de sus ${piezas} piezas (${dinero(costo * piezas)}).`);
  }
  return avisos;
}

// Dos personas editando el mismo producto: la pantalla manda cómo estaba al abrirlo (original). Lo que esta persona no
// tocó se queda como está ahora (si otro lo cambió mientras, no se regresa); si los dos cambiaron lo mismo a cosas
// distintas, es un conflicto y no se guarda.
const CAMPOS_EDITABLES = {
  codigo_barras: 'el código', descripcion: 'la descripción', departamento: 'el departamento', precio_costo: 'el costo',
  precio_venta: 'el precio de venta', precio_mayoreo: 'el precio de mayoreo', cantidad_mayoreo: 'la cantidad de mayoreo',
  piezas_caja: 'las piezas por caja', precio_caja: 'el precio de la caja', usa_inventario: 'si lleva inventario', es_coctel: 'si es cóctel',
};
function comparable(campo, v) {
  if (/^(precio_|cantidad_|piezas_)/.test(campo)) return v === '' || v == null ? null : Math.round(Number(v) * 100) / 100;
  if (campo === 'usa_inventario' || campo === 'es_coctel') return v === true || v === 1 || v === '1' || v === 'true';
  return String(v ?? '').trim();
}
export function juntarCambiosProducto(actual, datos, original) {
  if (!actual || !original || typeof original !== 'object') return { datos, conflictos: [] };
  const juntos = { ...datos };
  const conflictos = [];
  for (const campo of Object.keys(CAMPOS_EDITABLES)) {
    if (!(campo in datos) || !(campo in original)) continue;
    const [antes, ahora, nuevo] = [comparable(campo, original[campo]), comparable(campo, actual[campo]), comparable(campo, datos[campo])];
    if (ahora === antes) continue; // nadie más lo cambió
    if (nuevo === antes) juntos[campo] = actual[campo]; // esta persona no lo tocó: se queda lo de ahora
    else if (nuevo !== ahora) conflictos.push(campo); // los dos lo cambiaron, a cosas distintas
  }
  return { datos: juntos, conflictos };
}
export const textoConflicto = (campos) => `Mientras editabas, alguien más cambió ${campos.map((c) => CAMPOS_EDITABLES[c] || c).join(', ')}. `
  + 'Cierra y vuelve a abrir el producto para ver cómo quedó, y cámbialo otra vez si hace falta.';

// ¿Se movió algún precio (costo, venta, mayoreo o caja)? Solo entonces se revisan los precios al editar
export function cambiaronPrecios(antes, despues) {
  const num = (v) => (v === '' || v == null ? null : Number(v));
  return ['precio_costo', 'precio_venta', 'precio_mayoreo', 'cantidad_mayoreo', 'piezas_caja', 'precio_caja']
    .some((c) => c in despues && num(antes[c]) !== num(despues[c]));
}

export function describirCambiosProducto(antes, despues) {
  const lista = [];
  const dinero = (n) => (n == null ? 'sin mayoreo' : `$${Number(n).toFixed(2)}`);
  const campos = [
    ['precio_venta', 'precio', dinero, true],
    ['precio_costo', 'costo', dinero, true],
    ['precio_mayoreo', 'mayoreo', dinero, true],
    ['cantidad_mayoreo', 'mayoreo desde', (n) => (n == null ? 'sin cantidad' : `${n} pzas`), true],
    ['precio_caja', 'precio de caja', (n) => (n == null ? 'no se vende por caja' : `$${Number(n).toFixed(2)}`), true],
    ['piezas_caja', 'piezas por caja', (n) => (n == null ? 'sin caja' : `${n}`), true],
    ['es_coctel', 'cóctel', (n) => (Number(n) ? 'sí' : 'no'), 'si-no'],
    ['usa_inventario', 'controla inventario', (n) => (Number(n) ? 'sí' : 'no'), 'si-no'],
    ['descripcion', 'descripción', (s) => `"${s}"`, false],
    ['codigo_barras', 'código', (s) => s || 'sin código', false],
    ['departamento', 'departamento', (s) => s || 'sin departamento', false],
  ];
  for (const [campo, nombre, formato, numerico] of campos) {
    // Solo lo que se está guardando (el celular no manda la caja ni el cóctel)
    if (!(campo in despues)) continue;
    const a = antes[campo] ?? null;
    const d = despues[campo] ?? null;
    const iguales = numerico === 'si-no'
      ? Boolean(Number(a)) === Boolean(Number(d))
      : numerico
        ? (a == null) === (d == null) && Math.abs((Number(a) || 0) - (Number(d) || 0)) < 0.005
        : String(a ?? '') === String(d ?? '');
    if (!iguales) lista.push({ campo, antes: a, despues: d, texto: `${nombre} ${formato(a)} → ${formato(d)}` });
  }
  return {
    lista,
    texto: lista.map((c) => c.texto).join(', '),
    precio: lista.some((c) => c.campo === 'precio_venta' || c.campo === 'precio_caja'),
    // Sin inventario el producto ya no se cuenta en ninguna farmacia: el jefe se entera
    inventario: lista.some((c) => c.campo === 'usa_inventario'),
  };
}

// ---------- Inventario de la semana ----------
// 'semana' es el de cada semana (su fecha es el lunes). 'dia', 'manana' y 'tarde' son de antes, de cuando
// se contaba dos veces al día: se siguen mostrando con su nombre.
export const TURNOS = {
  semana: 'Inventario de la semana',
  completo: 'Inventario completo',
  dia: 'Inventario del día',
  manana: 'Inventario de la mañana',
  tarde: 'Inventario de la tarde',
};
export const RAZONES_CONTEO = {
  lista: 'De la lista del inventario',
  completo: 'Inventario completo',
  // De la lista automática anterior (inventarios viejos)
  negativo: 'Tenía existencia negativa',
  diferencia: 'No cuadró en su último conteo',
  importante: 'Marcado como importante',
  movimiento: 'Se movió desde su último conteo',
  nunca: 'Nunca se había contado',
  turno: 'Le tocaba por turno',
};

export function crearSupervision({
  sb,
  consultar,
  ErrorApp,
  aplicarMovimientos,
  existenciaActual = null,
  registrarCambio = null,
  // Lo vendido hoy en cada sucursal (ventas.mjs); sin él, el inicio no muestra ventas
  ventasHoy = null,
  zona = ZONA_HORARIA,
  registrar = console.error,
}) {
  // ---------- Fechas en la hora de las farmacias ----------
  const formatoDia = new Intl.DateTimeFormat('en-CA', { timeZone: zona, year: 'numeric', month: '2-digit', day: '2-digit' });
  const formatoPartes = new Intl.DateTimeFormat('en-US', {
    timeZone: zona, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });

  // 'AAAA-MM-DD' de ese instante en la zona horaria de las farmacias
  function diaDe(instante = new Date()) {
    return formatoDia.format(instante);
  }

  function desfaseMinutos(instante) {
    const p = Object.fromEntries(formatoPartes.formatToParts(instante).map((x) => [x.type, x.value]));
    const comoUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
    return Math.round((comoUtc - instante.getTime()) / 60000);
  }

  // Instante (ISO, en UTC) en que empieza el día 'AAAA-MM-DD' en las farmacias
  function inicioDelDia(dia) {
    const [a, m, d] = dia.split('-').map(Number);
    const desfase = desfaseMinutos(new Date(Date.UTC(a, m - 1, d, 12)));
    return new Date(Date.UTC(a, m - 1, d) - desfase * 60000).toISOString();
  }

  function sumarDias(dia, n) {
    const [a, m, d] = dia.split('-').map(Number);
    return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
  }

  // El lunes de la semana de ese día (las semanas van de lunes a domingo)
  function lunesDe(dia) {
    return sumarDias(dia, -((new Date(`${dia}T12:00:00Z`).getUTCDay() + 6) % 7));
  }

  // "28 dic"
  function fechaCorta(dia) {
    return new Date(`${dia}T12:00:00Z`).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  }

  function diaValido(texto) {
    const valor = String(texto || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(valor)) return null;
    return sumarDias(valor, 0) === valor ? valor : null;
  }

  // Rango de días pedido (por defecto los últimos `dias`). No tiene máximo: recortarlo daría totales de menos
  // sin que nadie lo note; quien lo usa lee por páginas o por tramos. Antes del 2000 no hay nada que buscar
  // (el calendario manda el año a medio escribir, como 0202).
  function rangoDias(desdeTexto, hastaTexto, { dias = 1 } = {}) {
    const hoy = diaDe();
    let hasta = diaValido(hastaTexto) || hoy;
    let desde = diaValido(desdeTexto) || sumarDias(hasta, 1 - dias);
    if (desde > hasta) [desde, hasta] = [hasta, desde];
    if (desde < '2000-01-01') desde = '2000-01-01';
    return { desde, hasta, inicio: inicioDelDia(desde), fin: inicioDelDia(sumarDias(hasta, 1)) };
  }

  // ---------- Utilidades de consulta ----------
  // Sin las tablas nuevas (la base central no se ha actualizado) se avisa claro en lugar de fallar raro
  function traducir(error) {
    const texto = `${error?.codigo || ''} ${error?.message || ''}`;
    if (/PGRST205|42P01|Could not find the table|does not exist/i.test(texto) && /bitacora|conteo|jefe/i.test(texto)) {
      return new ErrorApp('Falta actualizar la base central para usar esta parte del sistema. Avisa a quien lo instaló.', {
        status: 503, codigo: 'FALTA_ACTUALIZAR_CENTRAL',
      });
    }
    return error;
  }

  const protegido = (fn) => async (...args) => {
    try {
      return await fn(...args);
    } catch (error) {
      throw traducir(error);
    }
  };

  // Todas las filas de una consulta, de mil en mil (la central responde a lo mucho mil por vez)
  async function todas(construir, { pagina = 1000, maximo = 60000 } = {}) {
    const filas = [];
    for (let desde = 0; desde < maximo; desde += pagina) {
      const { data } = await consultar(construir().range(desde, desde + pagina - 1));
      filas.push(...(data || []));
      if (!data || data.length < pagina) break;
    }
    return filas;
  }

  async function sucursalesActivas() {
    const { data } = await consultar(sb().from('sucursales').select('id,nombre,es_central,activa').eq('activa', true).order('id'));
    return (data || [])
      .map((s) => ({ id: Number(s.id), nombre: s.nombre, es_central: s.es_central ? 1 : 0 }))
      .sort((a, b) => b.es_central - a.es_central || a.id - b.id);
  }

  async function nombres({ sucursales = [], usuarios = [], productos = [] }) {
    const mapaS = new Map();
    const mapaU = new Map();
    const mapaP = new Map();
    const s = idsValidos(sucursales);
    if (s.length) {
      const { data } = await consultar(sb().from('sucursales').select('id,nombre').in('id', s));
      for (const f of data || []) mapaS.set(Number(f.id), f.nombre);
    }
    for (const lote of lotes(idsValidos(usuarios), 150)) {
      const { data } = await consultar(sb().from('usuarios_central').select('id,nombre').in('id', lote));
      for (const f of data || []) mapaU.set(Number(f.id), f.nombre);
    }
    for (const lote of lotes(idsValidos(productos), 150)) {
      const { data } = await consultar(sb().from('productos').select('id,descripcion,codigo_barras,departamento').in('id', lote));
      for (const f of data || []) mapaP.set(Number(f.id), f);
    }
    return {
      sucursal: (id) => mapaS.get(Number(id)) || (id ? `Sucursal ${id}` : ''),
      usuario: (id) => mapaU.get(Number(id)) || (id ? `Usuario ${id}` : ''),
      producto: (id) => mapaP.get(Number(id)) || null,
    };
  }

  function soloJefe(usuario, mensaje = 'Esto solo lo ve el jefe') {
    if (!esJefe(usuario)) throw new ErrorApp(mensaje, { status: 403, codigo: 'SOLO_JEFE' });
  }

  // ---------- Registro de cambios ----------
  function filaCambio({ usuario = null, sucursal_id = null, tipo, descripcion = '', detalle = null, alerta = false, origen = 'celular', fecha = null, clave = null }) {
    return {
      clave: clave || crypto.randomUUID(),
      fecha: fecha || new Date().toISOString(),
      sucursal_id: Number(sucursal_id) || Number(usuario?.sucursal_id) || null,
      usuario_id: usuario ? Number(usuario.id) || null : null,
      tipo: String(tipo),
      descripcion: String(descripcion || '').slice(0, 500),
      detalle: detalle || null,
      alerta: Boolean(alerta),
      origen,
    };
  }

  // Sube cambios a la central (un reintento con la misma clave no los duplica)
  async function insertarCambios(filas) {
    if (!filas.length) return;
    await consultar(sb().from('bitacora').upsert(filas, { onConflict: 'clave', ignoreDuplicates: true }));
  }

  // Desde la función se escribe directo en la central; la computadora pasa su propio registrarCambio
  async function anotarCambio(cambio) {
    try {
      if (registrarCambio) await registrarCambio(cambio);
      else await insertarCambios([filaCambio(cambio)]);
    } catch (error) {
      registrar('No se pudo guardar el cambio en el registro:', error.message);
    }
  }

  function cambioParaMostrar(f, n) {
    return {
      id: Number(f.id),
      clave: f.clave,
      fecha: f.fecha,
      sucursal_id: f.sucursal_id == null ? null : Number(f.sucursal_id),
      sucursal: f.sucursal_id == null ? '' : n.sucursal(f.sucursal_id),
      usuario_id: f.usuario_id == null ? null : Number(f.usuario_id),
      usuario: f.usuario_id == null ? '' : n.usuario(f.usuario_id),
      tipo: f.tipo,
      titulo: TIPOS_CAMBIO[f.tipo] || f.tipo,
      descripcion: f.descripcion || '',
      detalle: f.detalle || null,
      alerta: Boolean(f.alerta),
      origen: f.origen || '',
    };
  }

  async function listarCambios(usuario, filtros = {}) {
    soloJefe(usuario);
    const { desde, hasta, inicio, fin } = rangoDias(filtros.desde, filtros.hasta, { dias: 7 });
    const limite = Math.min(Math.max(Number(filtros.limite) || 100, 1), 200);
    const salto = Math.max(0, Number(filtros.desde_fila) || 0);
    let consulta = sb().from('bitacora').select('*').gte('fecha', inicio).lt('fecha', fin);
    if (Number(filtros.sucursal_id)) consulta = consulta.eq('sucursal_id', Number(filtros.sucursal_id));
    if (Number(filtros.usuario_id)) consulta = consulta.eq('usuario_id', Number(filtros.usuario_id));
    if (filtros.grupo === 'alertas') consulta = consulta.eq('alerta', true);
    else if (GRUPOS_CAMBIO[filtros.grupo]) consulta = consulta.in('tipo', GRUPOS_CAMBIO[filtros.grupo]);
    const { data } = await consultar(consulta.order('fecha', { ascending: false }).order('id', { ascending: false }).range(salto, salto + limite));
    const filas = (data || []).slice(0, limite);
    const n = await nombres({ sucursales: filas.map((f) => f.sucursal_id), usuarios: filas.map((f) => f.usuario_id) });
    return {
      fuente: 'central',
      desde,
      hasta,
      cambios: filas.map((f) => cambioParaMostrar(f, n)),
      hay_mas: (data || []).length > limite,
      siguiente: salto + filas.length,
    };
  }

  // ---------- Movimientos de inventario ----------
  // El jefe ve todas las sucursales; un administrador, la suya; los cajeros no.
  function sucursalDeMovimientos(usuario, pedida) {
    if (esJefe(usuario)) return Number(pedida) || null;
    if (usuario.rol === 'admin') return Number(usuario.sucursal_id);
    throw new ErrorApp('Los movimientos los ven el jefe y los administradores', { status: 403, codigo: 'SOLO_ADMIN' });
  }

  async function productosQueCoinciden(texto) {
    const limpio = texto.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const { data } = await consultar(
      sb().from('productos').select('id').or(`codigo_barras.eq."${limpio}",descripcion.ilike."*${limpio}*"`).order('descripcion').limit(200)
    );
    return idsValidos((data || []).map((p) => p.id));
  }

  function filtrarTipo(consulta, tipo) {
    if (['venta', 'entrada', 'salida', 'ajuste'].includes(tipo)) return consulta.eq('tipo', tipo);
    const clase = CLASES.find((c) => c.clase === tipo);
    if (!clase) return consulta;
    if (clase.prefijos.length === 1) return consulta.ilike('nota', `${clase.prefijos[0]}*`);
    return consulta.or(clase.prefijos.map((p) => `nota.ilike."${p}*"`).join(','));
  }

  async function movimientos(usuario, filtros = {}) {
    const sucursal = sucursalDeMovimientos(usuario, filtros.sucursal_id);
    const { desde, hasta, inicio, fin } = rangoDias(filtros.desde, filtros.hasta);
    const limite = Math.min(Math.max(Number(filtros.limite) || 100, 1), 200);
    const salto = Math.max(0, Number(filtros.desde_fila) || 0);
    const tipo = TIPOS_MOVIMIENTO.includes(filtros.tipo) ? filtros.tipo : '';
    const usuarioId = Number(filtros.usuario_id) || null;
    const texto = String(filtros.q || '').trim().slice(0, 80);
    const productoIds = texto ? await productosQueCoinciden(texto) : null;
    const vacio = { fuente: 'central', desde, hasta, sucursal_id: sucursal, movimientos: [], hay_mas: false, siguiente: salto, resumen: salto ? null : { total: 0, por_clase: {}, parcial: false } };
    if (productoIds && productoIds.length === 0) return vacio;

    const filtrar = (consulta) => {
      let c = consulta.gte('fecha', inicio).lt('fecha', fin);
      if (sucursal) c = c.eq('sucursal_id', sucursal);
      if (usuarioId) c = c.eq('usuario_id', usuarioId);
      if (productoIds) c = c.in('producto_id', productoIds);
      return filtrarTipo(c, tipo);
    };
    const columnas = 'id,producto_id,sucursal_id,tipo,cantidad,usuario_id,nota,fecha,existencia_resultante';
    const { data } = await consultar(
      filtrar(sb().from('movimientos_inventario').select(columnas)).order('id', { ascending: false }).range(salto, salto + limite)
    );
    const filas = (data || []).slice(0, limite);

    // Cuánto había antes de un ajuste: lo que quedó en el movimiento anterior del mismo producto
    const anteriores = new Map();
    for (const f of filas.filter((x) => x.tipo === 'ajuste').slice(0, 25)) {
      const { data: previo } = await consultar(
        sb().from('movimientos_inventario').select('existencia_resultante')
          .eq('producto_id', f.producto_id).eq('sucursal_id', f.sucursal_id).lt('id', f.id)
          .order('id', { ascending: false }).limit(1)
      );
      if (previo && previo[0] && previo[0].existencia_resultante != null) anteriores.set(Number(f.id), r2(previo[0].existencia_resultante));
    }

    const n = await nombres({
      sucursales: filas.map((f) => f.sucursal_id),
      usuarios: filas.map((f) => f.usuario_id),
      productos: filas.map((f) => f.producto_id),
    });

    // Resumen de lo filtrado (solo con la primera página): cuántos movimientos y piezas de cada clase
    let resumen = null;
    if (!salto) {
      const LIMITE_RESUMEN = 3000;
      const todasLasFilas = await todas(
        () => filtrar(sb().from('movimientos_inventario').select('id,tipo,cantidad,nota')).order('id', { ascending: false }),
        { maximo: LIMITE_RESUMEN }
      );
      const porClase = {};
      for (const f of todasLasFilas) {
        const clase = claseDeMovimiento(f.tipo, f.nota);
        const actual = porClase[clase] || { movimientos: 0, piezas: 0 };
        actual.movimientos += 1;
        actual.piezas = r2(actual.piezas + Number(f.cantidad || 0));
        porClase[clase] = actual;
      }
      resumen = { total: todasLasFilas.length, por_clase: porClase, parcial: todasLasFilas.length >= LIMITE_RESUMEN };
    }

    return {
      fuente: 'central',
      desde,
      hasta,
      sucursal_id: sucursal,
      movimientos: filas.map((f) => {
        const delta = deltaDe(f.tipo, f.cantidad);
        const hay = f.existencia_resultante == null ? null : r2(f.existencia_resultante);
        const habia = hay == null ? null : delta == null ? (anteriores.get(Number(f.id)) ?? null) : r2(hay - delta);
        const producto = n.producto(f.producto_id);
        return {
          id: Number(f.id),
          fecha: f.fecha,
          sucursal_id: Number(f.sucursal_id),
          sucursal: n.sucursal(f.sucursal_id),
          producto_id: Number(f.producto_id),
          producto: producto ? producto.descripcion : `Producto ${f.producto_id}`,
          codigo_barras: producto ? producto.codigo_barras || null : null,
          tipo: f.tipo,
          clase: claseDeMovimiento(f.tipo, f.nota),
          cantidad: r2(f.cantidad),
          delta,
          habia,
          hay,
          usuario_id: f.usuario_id == null ? null : Number(f.usuario_id),
          usuario: n.usuario(f.usuario_id),
          nota: f.nota || '',
        };
      }),
      hay_mas: (data || []).length > limite,
      siguiente: salto + filas.length,
      resumen,
    };
  }

  // Sucursales y personas para los filtros de Movimientos y Cambios
  async function filtros(usuario) {
    const jefe = esJefe(usuario);
    if (!jefe && usuario.rol !== 'admin') throw new ErrorApp('Los movimientos los ven el jefe y los administradores', { status: 403, codigo: 'SOLO_ADMIN' });
    const sucursales = (await sucursalesActivas()).filter((s) => jefe || s.id === Number(usuario.sucursal_id));
    let consulta = sb().from('usuarios_central').select('id,nombre,sucursal_id,activo').order('nombre');
    if (!jefe) consulta = consulta.eq('sucursal_id', Number(usuario.sucursal_id));
    const { data } = await consultar(consulta.limit(500));
    return {
      jefe,
      sucursales,
      usuarios: (data || []).map((u) => ({ id: Number(u.id), nombre: u.nombre, sucursal_id: Number(u.sucursal_id), activo: u.activo !== false })),
      tipos: TIPOS_MOVIMIENTO,
      grupos_cambio: Object.keys(GRUPOS_CAMBIO),
    };
  }

  // ---------- Inventario de todas las sucursales ----------
  let cacheInventario = null; // { hasta, datos }

  async function datosInventario({ fresco = false } = {}) {
    if (!fresco && cacheInventario && cacheInventario.hasta > Date.now()) return cacheInventario.datos;
    const [sucursales, productos, filas] = await Promise.all([
      sucursalesActivas(),
      todas(() => sb().from('productos').select('id,codigo_barras,descripcion,departamento,precio_costo,precio_venta').eq('activo', true).eq('usa_inventario', true).order('id')),
      todas(() => sb().from('inventario').select('producto_id,sucursal_id,existencia,minimo,updated_at').order('id')),
    ]);
    const porId = new Map(productos.filter((p) => Number(p.id) > 0).map((p) => [Number(p.id), p]));
    const activas = new Set(sucursales.map((s) => s.id));
    const renglones = [];
    for (const f of filas) {
      const p = porId.get(Number(f.producto_id));
      if (!p || !activas.has(Number(f.sucursal_id))) continue;
      const existencia = r2(f.existencia);
      renglones.push({
        producto_id: Number(p.id),
        sucursal_id: Number(f.sucursal_id),
        descripcion: p.descripcion,
        codigo_barras: p.codigo_barras || null,
        departamento: p.departamento || '',
        existencia,
        minimo: r2(f.minimo),
        costo: r2(p.precio_costo),
        precio: r2(p.precio_venta),
        valor_costo: existencia > 0 ? r2(existencia * (Number(p.precio_costo) || 0)) : 0,
        actualizado: f.updated_at || null,
      });
    }
    const datos = { sucursales, renglones, leido: new Date().toISOString() };
    cacheInventario = { hasta: Date.now() + 20000, datos };
    return datos;
  }

  const limiteSinMovimiento = () => Date.now() - DIAS_SIN_MOVIMIENTO * DIA_MS;
  const LISTAS_INVENTARIO = {
    bajo_minimo: (r) => r.minimo > 0 && r.existencia > EPS && r.existencia <= r.minimo + EPS,
    agotados: (r) => Math.abs(r.existencia) < EPS,
    negativos: (r) => r.existencia < -EPS,
    sin_movimiento: (r) => r.existencia > EPS && r.actualizado && new Date(r.actualizado).getTime() < limiteSinMovimiento(),
    valor: (r) => r.valor_costo > 0,
  };

  function resumirInventario(datos) {
    return datos.sucursales.map((s) => {
      const propios = datos.renglones.filter((r) => r.sucursal_id === s.id);
      const cuenta = (lista) => propios.filter(LISTAS_INVENTARIO[lista]).length;
      return {
        sucursal_id: s.id,
        sucursal: s.nombre,
        es_central: s.es_central,
        productos: propios.filter((r) => r.existencia > EPS).length,
        piezas: r2(propios.reduce((t, r) => t + Math.max(0, r.existencia), 0)),
        valor_costo: r2(propios.reduce((t, r) => t + r.valor_costo, 0)),
        valor_venta: r2(propios.reduce((t, r) => t + (r.existencia > 0 ? r.existencia * r.precio : 0), 0)),
        bajo_minimo: cuenta('bajo_minimo'),
        agotados: cuenta('agotados'),
        negativos: cuenta('negativos'),
        sin_movimiento: cuenta('sin_movimiento'),
        valor_sin_movimiento: r2(propios.filter(LISTAS_INVENTARIO.sin_movimiento).reduce((t, r) => t + r.valor_costo, 0)),
      };
    });
  }

  async function inventario(usuario, { fresco = false } = {}) {
    soloJefe(usuario);
    const datos = await datosInventario({ fresco });
    return { leido: datos.leido, dias_sin_movimiento: DIAS_SIN_MOVIMIENTO, sucursales: resumirInventario(datos) };
  }

  async function listaInventario(usuario, { sucursal_id, lista, fresco = false } = {}) {
    soloJefe(usuario);
    const filtro = LISTAS_INVENTARIO[lista];
    if (!filtro) throw new ErrorApp('Lista no válida');
    const sucursal = Number(sucursal_id);
    const datos = await datosInventario({ fresco });
    const orden = {
      bajo_minimo: (a, b) => a.existencia / (a.minimo || 1) - b.existencia / (b.minimo || 1),
      agotados: (a, b) => b.minimo - a.minimo || a.descripcion.localeCompare(b.descripcion),
      negativos: (a, b) => a.existencia - b.existencia,
      sin_movimiento: (a, b) => b.valor_costo - a.valor_costo,
      valor: (a, b) => b.valor_costo - a.valor_costo,
    }[lista];
    const filas = datos.renglones.filter((r) => (!sucursal || r.sucursal_id === sucursal) && filtro(r)).sort(orden);
    const nombresS = new Map(datos.sucursales.map((s) => [s.id, s.nombre]));
    return {
      lista,
      sucursal_id: sucursal || null,
      total: filas.length,
      productos: filas.slice(0, 300).map((r) => ({ ...r, sucursal: nombresS.get(r.sucursal_id) || '' })),
    };
  }

  // ---------- Inventario: la lista del jefe, una vez por semana, y el inventario completo ----------
  // Cada farmacia tiene su lista de productos (la arma el jefe) y la cuenta una vez por semana, el día que
  // pueda: el inventario de la semana está abierto de lunes a domingo y, si no lo terminan, se cierra solo
  // al empezar la semana siguiente con lo que se contó. Aparte, el jefe puede empezar un inventario
  // completo (todo o un departamento) que queda abierto hasta que se termina.
  const formatoHora = new Intl.DateTimeFormat('en-GB', { timeZone: zona, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const horaDe = (instante = new Date()) => formatoHora.format(instante).replace(/^24/, '00');
  const turnoDe = (c) => c.turno || 'dia';
  const tituloConteo = (c) => `${TURNOS[turnoDe(c)] || TURNOS.dia}${c.departamento ? ` · ${c.departamento}` : ''}`;
  // Cómo empieza la nota de sus ajustes: "Inventario de la semana del 28 dic", "Inventario de la tarde 3 nov"
  const etiquetaConteo = (c) => (turnoDe(c) === 'semana'
    ? `${TURNOS.semana} del ${fechaCorta(c.fecha)}`
    : `${TURNOS[turnoDe(c)] || TURNOS.dia} ${fechaCorta(c.fecha)}`);
  const porDepartamento = (a, b) => (a.departamento || '￿').localeCompare(b.departamento || '￿', 'es')
    || String(a.descripcion || '').localeCompare(String(b.descripcion || ''), 'es');

  async function sucursalValida(id) {
    const s = (await sucursalesActivas()).find((x) => x.id === Number(id));
    if (!s) throw new ErrorApp('Sucursal no válida');
    return s;
  }

  async function sucursalDelConteo(usuario, pedida) {
    const propia = Number(usuario.sucursal_id);
    const sucursal = Number(pedida) || propia;
    if (sucursal !== propia && !esAdminCentral(usuario)) {
      throw new ErrorApp('Solo puedes contar el inventario de tu sucursal', { status: 403 });
    }
    const { data } = await consultar(sb().from('sucursales').select('id,nombre').eq('id', sucursal).eq('activa', true).limit(1));
    if (!data || !data.length) throw new ErrorApp('Sucursal no válida');
    return sucursal;
  }

  async function conteoPorId(id) {
    const { data } = await consultar(sb().from('conteos').select('*').eq('id', Number(id)).limit(1));
    return data && data[0] ? data[0] : null;
  }

  async function renglonesDe(conteoId) {
    return todas(() => sb().from('conteo_detalle').select('*').eq('conteo_id', Number(conteoId)).order('orden').order('id'));
  }

  // Los productos de la lista de una farmacia (activos y que usan inventario)
  async function productosDeLista(sucursalId) {
    const filas = await todas(() => sb().from('conteo_lista').select('producto_id').eq('sucursal_id', Number(sucursalId)).order('producto_id'));
    const productos = [];
    for (const lote of lotes(idsValidos(filas.map((f) => f.producto_id)), 150)) {
      const { data } = await consultar(sb().from('productos').select('id,codigo_barras,descripcion,departamento,precio_costo,activo,usa_inventario,piezas_caja').in('id', lote));
      productos.push(...(data || []).filter((p) => p.activo !== false && p.usa_inventario !== false));
    }
    return productos.sort(porDepartamento);
  }

  async function cuantosEnLista(sucursalId) {
    const { count } = await consultar(sb().from('conteo_lista').select('producto_id', { count: 'exact', head: true }).eq('sucursal_id', Number(sucursalId)));
    return Number(count) || 0;
  }

  // Todos los productos que usan inventario (o los de un departamento), para el inventario completo
  async function productosParaCompleto(departamento = '') {
    const filas = await todas(() => {
      let consulta = sb().from('productos').select('id,codigo_barras,descripcion,departamento,precio_costo,piezas_caja').eq('activo', true).eq('usa_inventario', true);
      if (departamento) consulta = consulta.eq('departamento', departamento);
      return consulta.order('id');
    });
    return filas.filter((p) => Number(p.id) > 0).sort(porDepartamento);
  }

  // Por departamento y nombre, para recorrer los estantes en orden
  function renglonesPara(sucursalId, productos, razon) {
    return productos.map((p, i) => ({
      sucursal_id: Number(sucursalId),
      producto_id: Number(p.id),
      codigo_barras: p.codigo_barras || null,
      descripcion: p.descripcion,
      departamento: p.departamento || '',
      orden: i + 1,
      razon,
      costo: r2(p.precio_costo),
      decision: 'pendiente',
      piezas_caja: Number(p.piezas_caja) >= 2 ? Number(p.piezas_caja) : null,
    }));
  }

  async function guardarRenglones(conteoId, renglones) {
    for (const lote of lotes(renglones, 500)) {
      await consultar(sb().from('conteo_detalle').upsert(lote.map((r) => ({ ...r, conteo_id: Number(conteoId) })), { onConflict: 'conteo_id,producto_id', ignoreDuplicates: true }));
    }
  }

  // Estado de un renglón para quien cuenta (sin la cantidad del sistema)
  function estadoRenglon(r) {
    if (r.contado == null) return r.decision === 'no_contado' ? 'no_contado' : 'por_contar';
    if (r.decision === 'cuadra') return 'cuadra';
    if (Number(r.reconteos) === 0) return 'recontar';
    return r.motivo ? 'con_diferencia' : 'falta_motivo';
  }

  function renglonCiego(r) {
    const estado = estadoRenglon(r);
    const final = estado === 'con_diferencia' || estado === 'falta_motivo';
    return {
      id: Number(r.id),
      producto_id: Number(r.producto_id),
      codigo_barras: r.codigo_barras || null,
      descripcion: r.descripcion,
      departamento: r.departamento || '',
      orden: Number(r.orden),
      estado,
      contado: r.contado == null ? null : r2(r.contado),
      // Ya recontado se dice si faltan o sobran, nunca cuántas piezas dice el sistema
      sentido: final ? (Number(r.diferencia) < 0 ? 'faltan' : 'sobran') : null,
      motivo: r.motivo || '',
      decision: r.decision,
      piezas_caja: Number(r.piezas_caja) >= 2 ? Number(r.piezas_caja) : null,
    };
  }

  function renglonCompleto(r, n) {
    const diferencia = r.diferencia == null ? null : r2(r.diferencia);
    return {
      ...renglonCiego(r),
      razon: r.razon || '',
      razon_texto: RAZONES_CONTEO[r.razon] || '',
      existencia_sistema: r.existencia_sistema == null ? null : r2(r.existencia_sistema),
      primer_conteo: r.primer_conteo == null ? null : r2(r.primer_conteo),
      reconteos: Number(r.reconteos) || 0,
      diferencia,
      costo: r2(r.costo),
      valor: diferencia == null ? 0 : r2(diferencia * (Number(r.costo) || 0)),
      contado_por: r.contado_por == null ? null : Number(r.contado_por),
      contador: r.contado_por == null ? '' : n.usuario(r.contado_por),
      contado_fecha: r.contado_fecha || null,
      decidido_por: r.decidido_por == null ? null : Number(r.decidido_por),
      decisor: r.decidido_por == null ? '' : n.usuario(r.decidido_por),
    };
  }

  function totales(renglones) {
    const contados = renglones.filter((r) => r.contado != null);
    const conDiferencia = contados.filter((r) => r.decision !== 'cuadra' && Math.abs(Number(r.diferencia) || 0) > EPS);
    const valor = (r) => r2((Number(r.diferencia) || 0) * (Number(r.costo) || 0));
    const piezas = (signo) => r2(Math.abs(conDiferencia.filter((r) => Math.sign(Number(r.diferencia)) === signo)
      .reduce((t, r) => t + (Number(r.diferencia) || 0), 0)));
    return {
      productos: renglones.length,
      piezas_faltan: piezas(-1),
      piezas_sobran: piezas(1),
      contados: contados.length,
      sin_diferencia: contados.filter((r) => r.decision === 'cuadra').length,
      con_diferencia: conDiferencia.length,
      por_contar: renglones.filter((r) => r.contado == null && r.decision === 'pendiente').length,
      por_autorizar: conDiferencia.filter((r) => r.decision === 'pendiente').length,
      faltante: r2(-conDiferencia.filter((r) => valor(r) < 0).reduce((t, r) => t + valor(r), 0)),
      sobrante: r2(conDiferencia.filter((r) => valor(r) > 0).reduce((t, r) => t + valor(r), 0)),
      exactitud: contados.length ? Math.round((contados.filter((r) => r.decision === 'cuadra').length / contados.length) * 100) : null,
    };
  }

  // Lo que ve quien cuenta a ciegas: cuántos lleva y cuántos cuadran, nunca cuántas piezas o cuánto dinero falta o sobra
  // (con eso se adivina lo que dice el sistema). Las piezas y el dinero solo los ve el jefe.
  function totalesCiegos(renglones) {
    const { productos, contados, sin_diferencia, con_diferencia, por_contar, exactitud } = totales(renglones);
    return { productos, contados, sin_diferencia, con_diferencia, por_contar, exactitud };
  }

  function conteoParaMostrar(c, renglones, n, { completo = false, conRenglones = true, conTotales = completo } = {}) {
    return {
      id: Number(c.id),
      sucursal_id: Number(c.sucursal_id),
      sucursal: n.sucursal(c.sucursal_id),
      fecha: c.fecha,
      // El de la semana va del lunes (su fecha) al domingo
      hasta: turnoDe(c) === 'semana' ? sumarDias(c.fecha, 6) : c.fecha,
      turno: turnoDe(c),
      departamento: c.departamento || '',
      titulo: tituloConteo(c),
      estado: c.estado,
      nota: c.nota || '',
      creado: c.creado,
      terminado: c.terminado || null,
      terminado_por: c.terminado_por == null ? null : Number(c.terminado_por),
      terminador: c.terminado_por == null ? '' : n.usuario(c.terminado_por),
      cerrado: c.cerrado || null,
      cerrador: c.cerrado_por == null ? '' : n.usuario(c.cerrado_por),
      ...(conTotales ? totales(renglones) : totalesCiegos(renglones)),
      completo,
      ...(conRenglones ? { renglones: renglones.map((r) => (completo ? renglonCompleto(r, n) : renglonCiego(r))) } : {}),
    };
  }

  async function mostrarConteo(c, usuario, { renglones = null } = {}) {
    const filas = renglones || (await renglonesDe(c.id));
    const completo = esJefe(usuario);
    const n = await nombres({
      sucursales: [c.sucursal_id],
      usuarios: [c.terminado_por, c.cerrado_por, ...(completo ? filas.flatMap((r) => [r.contado_por, r.decidido_por]) : [])],
    });
    return conteoParaMostrar(c, filas, n, { completo });
  }

  // Resumen sin renglones (para las tarjetas): cuántos lleva contados
  async function resumenConteo(c, { conTotales = false } = {}) {
    const filas = await todas(() => sb().from('conteo_detalle').select('decision,contado,diferencia,costo').eq('conteo_id', Number(c.id)).order('id'));
    const n = await nombres({ sucursales: [c.sucursal_id] });
    return conteoParaMostrar(c, filas, n, { conRenglones: false, conTotales });
  }

  // Termina un conteo: lo que no se contó queda como "no contado".
  // Lo que no cuadró se ajusta al terminar, por la diferencia (se respetan las ventas hechas después de
  // contar): así la semana siguiente empieza con lo que de verdad hay y no carga con lo que faltó antes.
  // No hace falta que el jefe lo autorice: lo revisa en la revisión semanal. El ajuste queda a nombre
  // de quien contó.
  async function ajustarDiferencias(c, filas) {
    if (!filas.length) return { aplicados: [], fallidos: [] };
    const { data } = await consultar(
      sb().from('conteo_detalle').update({ decision: 'aprobado', decidido_por: null, decidido: new Date().toISOString() })
        .in('id', filas.map((r) => Number(r.id))).eq('conteo_id', Number(c.id)).eq('decision', 'pendiente').select('*')
    );
    const porQuien = new Map();
    for (const r of data || []) {
      const quien = Number(r.contado_por) || 0;
      if (!porQuien.has(quien)) porQuien.set(quien, []);
      porQuien.get(quien).push(r);
    }
    const aplicados = [];
    const fallidos = [];
    for (const [quien, grupo] of porQuien) {
      const movimientos = grupo.map((r) => ({
        producto_id: Number(r.producto_id),
        sucursal_id: Number(c.sucursal_id),
        tipo: Number(r.diferencia) > 0 ? 'entrada' : 'salida',
        cantidad: Math.abs(r2(r.diferencia)),
        validar: false,
        descripcion: r.descripcion,
        nota: `${etiquetaConteo(c)}: el sistema tenía ${r2(r.existencia_sistema)} y se contaron ${r2(r.contado)}`
          + `${r.motivo ? ` (${r.motivo})` : Number(r.reconteos) ? '' : ' (sin recontar)'}`,
      }));
      try {
        await aplicarMovimientos(movimientos, quien || null);
        aplicados.push(...grupo);
      } catch (error) {
        registrar('No se pudo ajustar el inventario del conteo:', error.message);
        fallidos.push(...grupo);
      }
    }
    if (fallidos.length) {
      await consultar(
        sb().from('conteo_detalle').update({ decision: 'pendiente', decidido_por: null, decidido: null }).in('id', fallidos.map((r) => Number(r.id)))
      ).catch(() => {});
    }
    return { aplicados, fallidos };
  }

  async function finalizar(c, usuario, { automatico = false } = {}) {
    const ahora = new Date().toISOString();
    await consultar(
      sb().from('conteo_detalle').update({ decision: 'no_contado' }).eq('conteo_id', Number(c.id)).is('contado', null).eq('decision', 'pendiente')
    );
    const renglones = await renglonesDe(c.id);
    const t = totales(renglones);
    const cambios = {
      estado: 'cerrado',
      productos: t.productos,
      contados: t.contados,
      sin_diferencia: t.sin_diferencia,
      terminado: ahora,
      terminado_por: usuario ? Number(usuario.id) : null,
      cerrado: ahora,
      updated_at: ahora,
    };
    if (automatico) {
      cambios.nota = !t.contados ? 'Nadie lo contó' : turnoDe(c) === 'semana' ? 'Se cerró solo al terminar la semana' : 'Se cerró solo';
    }
    const { data } = await consultar(sb().from('conteos').update(cambios).eq('id', Number(c.id)).eq('estado', 'abierto').select('*'));
    if (!data || !data.length) return null; // alguien más lo terminó al mismo tiempo
    let final = data[0];
    const conDiferencia = renglones.filter((r) => r.contado != null && r.decision === 'pendiente' && Math.abs(Number(r.diferencia) || 0) > EPS);
    const { fallidos } = await ajustarDiferencias(c, conDiferencia);
    if (fallidos.length) {
      // No se pudo ajustar (por ejemplo, se fue el internet a la mitad): el jefe lo aplica desde Inventarios
      const { data: pendiente } = await consultar(
        sb().from('conteos').update({ estado: 'por_autorizar', cerrado: null, updated_at: new Date().toISOString() }).eq('id', Number(c.id)).select('*')
      ).catch(() => ({ data: null }));
      if (pendiente && pendiente[0]) final = pendiente[0];
    }
    if (t.contados) {
      const n = await nombres({ sucursales: [c.sucursal_id] });
      const diferencias = conDiferencia.slice(0, 30).map((r) => ({
        producto: r.descripcion, sistema: r2(r.existencia_sistema), contado: r2(r.contado), diferencia: r2(r.diferencia), motivo: r.motivo || '',
      }));
      await anotarCambio({
        usuario,
        sucursal_id: c.sucursal_id,
        tipo: 'conteo_terminado',
        descripcion: `${n.sucursal(c.sucursal_id)} (${tituloConteo(c).toLowerCase()}): ${t.sin_diferencia} de ${t.contados} productos cuadraron`
          + `${t.piezas_faltan ? `; faltan ${t.piezas_faltan} pieza(s) ($${t.faltante.toFixed(2)})` : ''}`
          + `${t.piezas_sobran ? `; sobran ${t.piezas_sobran} pieza(s) ($${t.sobrante.toFixed(2)})` : ''}`
          + `${t.con_diferencia ? (fallidos.length ? '; falta ajustar la existencia' : '; se ajustó la existencia') : ''}`
          + `${t.productos > t.contados ? `; ${t.productos - t.contados} sin contar` : ''}${automatico ? ' (se cerró solo)' : ''}`,
        detalle: { conteo_id: Number(c.id), fecha: c.fecha, turno: turnoDe(c), ...t, diferencias },
        // El jefe se entera el mismo día si faltó algo
        alerta: t.piezas_faltan > EPS || fallidos.length > 0,
      });
    }
    return final;
  }

  // Un inventario que ya no es el de esta semana: el de una semana que ya pasó o uno de los turnos de antes
  // (de cuando se contaba dos veces al día). El inventario completo nunca: sigue hasta que se termina o se cancela.
  const yaPaso = (c, lunes) => turnoDe(c) !== 'completo' && (turnoDe(c) !== 'semana' || c.fecha < lunes);

  // Lo que se quedó abierto se cierra solo, con lo que se contó: el inventario de una semana que ya pasó y
  // los de los turnos de antes. Sin sucursal, los de todas.
  async function cerrarAnteriores(sucursalId, lunes = lunesDe(diaDe())) {
    let consulta = sb().from('conteos').select('*').eq('estado', 'abierto').neq('turno', 'completo');
    if (sucursalId) consulta = consulta.eq('sucursal_id', Number(sucursalId));
    const { data } = await consultar(consulta.order('id').limit(60));
    for (const c of data || []) {
      if (yaPaso(c, lunes)) await finalizar(c, null, { automatico: true });
    }
  }

  async function completoAbierto(sucursalId) {
    const { data } = await consultar(
      sb().from('conteos').select('*').eq('sucursal_id', Number(sucursalId)).eq('turno', 'completo').eq('estado', 'abierto')
        .order('id', { ascending: false }).limit(1)
    );
    return data && data[0] ? data[0] : null;
  }

  // El inventario de esta semana de la sucursal (su fecha es el lunes); si todavía no existe, se arma con
  // los productos de su lista. Solo una computadora o celular lo arma a la vez: se "aparta" poniendo
  // productos = -1 mientras se arma. También dice si hay un inventario completo abierto.
  // (Se sigue llamando "de hoy": es el que toca ahora; así lo piden también los celulares de antes.)
  async function conteoDeHoy(usuario, { sucursal_id } = {}) {
    const sucursalId = await sucursalDelConteo(usuario, sucursal_id);
    const lunes = lunesDe(diaDe());
    await cerrarAnteriores(sucursalId, lunes);
    const abierto = await completoAbierto(sucursalId);
    const completo = abierto ? await resumenConteo(abierto, { conTotales: esJefe(usuario) }) : null;
    const buscar = async () => {
      const { data } = await consultar(sb().from('conteos').select('*').eq('sucursal_id', sucursalId).eq('fecha', lunes).eq('turno', 'semana').limit(1));
      return data && data[0] ? data[0] : null;
    };
    let c = await buscar();
    if (!c) {
      if (!(await cuantosEnLista(sucursalId))) {
        const n = await nombres({ sucursales: [sucursalId] });
        return {
          sin_lista: true, sucursal_id: sucursalId, sucursal: n.sucursal(sucursalId), fecha: lunes, hasta: sumarDias(lunes, 6), turno: 'semana',
          titulo: TURNOS.semana, productos: 0, contados: 0, renglones: [], completo,
        };
      }
      try {
        await consultar(sb().from('conteos').insert({ sucursal_id: sucursalId, fecha: lunes, turno: 'semana', estado: 'abierto', productos: 0 }).select('id'));
      } catch (error) {
        if (error.codigo !== '23505') throw error; // otro lo creó al mismo tiempo
      }
      c = await buscar();
    }
    for (let intento = 0; intento < 4 && c.estado === 'abierto' && Number(c.productos) <= 0; intento += 1) {
      const libre = Number(c.productos) === 0;
      // Si quien lo apartó se quedó a medias (se fue el internet), después de un minuto otro lo arma
      const atorada = !libre && new Date(c.updated_at).getTime() < Date.now() - 60000;
      if (libre || atorada) {
        let apartar = sb().from('conteos').update({ productos: -1, updated_at: new Date().toISOString() }).eq('id', Number(c.id));
        apartar = libre ? apartar.eq('productos', 0) : apartar.eq('productos', -1).lt('updated_at', new Date(Date.now() - 60000).toISOString());
        const { data: apartado } = await consultar(apartar.select('id'));
        if (apartado && apartado.length) {
          let lista = [];
          try {
            lista = renglonesPara(sucursalId, await productosDeLista(sucursalId), 'lista');
            await guardarRenglones(c.id, lista);
          } finally {
            await consultar(sb().from('conteos').update({ productos: lista.length, updated_at: new Date().toISOString() }).eq('id', Number(c.id)));
          }
          c = await buscar();
          break;
        }
      }
      await esperar(1200); // otro lo está armando
      c = await buscar();
    }
    return { ...(await mostrarConteo(c, usuario)), completo };
  }

  async function conteoEditable(usuario, conteoId) {
    const c = await conteoPorId(conteoId);
    if (!c) throw new ErrorApp('Conteo no encontrado', { status: 404 });
    await sucursalDelConteo(usuario, c.sucursal_id);
    if (c.estado !== 'abierto') throw new ErrorApp('Este inventario ya se terminó; actualiza la pantalla', { codigo: 'CONTEO_CERRADO' });
    // Su semana ya pasó (o es de los turnos de antes): se cierra solo y ya no se cuenta en él
    // (un celular que se quedó con la lista vieja abierta guardaría ahí lo de la semana nueva)
    const lunes = lunesDe(diaDe());
    if (yaPaso(c, lunes)) {
      await cerrarAnteriores(Number(c.sucursal_id), lunes);
      throw new ErrorApp(turnoDe(c) === 'semana'
        ? 'Ese inventario era de la semana pasada y ya se cerró solo; actualiza la pantalla'
        : 'Ese inventario era de los turnos de antes y ya se cerró; actualiza la pantalla', { codigo: 'CONTEO_CERRADO' });
    }
    return c;
  }

  async function renglonDe(c, renglonId) {
    const { data } = await consultar(sb().from('conteo_detalle').select('*').eq('id', Number(renglonId)).eq('conteo_id', Number(c.id)).limit(1));
    if (!data || !data.length) throw new ErrorApp('Ese producto no está en esta lista', { status: 404 });
    return data[0];
  }

  async function existenciaEnCentral(productoId, sucursalId) {
    if (existenciaActual) return r2(await existenciaActual(productoId, sucursalId));
    const { data } = await consultar(sb().from('inventario').select('existencia').eq('producto_id', productoId).eq('sucursal_id', sucursalId).limit(1));
    return data && data[0] ? r2(data[0].existencia) : 0;
  }

  // Registra lo que se contó. La primera vez, si no cuadra, pide recontar; el recuento es el definitivo.
  async function contar(usuario, conteoId, { renglon_id, contado } = {}) {
    const valor = Number(contado);
    if (contado === '' || contado === null || contado === undefined || !Number.isFinite(valor) || valor < 0) {
      throw new ErrorApp('Escribe cuántas piezas contaste');
    }
    if (codigoEnPiezas(contado)) throw new ErrorApp(codigoEnPiezas(contado));
    const c = await conteoEditable(usuario, conteoId);
    const r = await renglonDe(c, renglon_id);
    const primera = r.contado == null;
    if (r.decision !== 'pendiente' || (!primera && Number(r.reconteos) >= 1)) {
      throw new ErrorApp('Este producto ya quedó contado', { codigo: 'YA_CONTADO' });
    }
    const sistema = await existenciaEnCentral(Number(r.producto_id), Number(c.sucursal_id));
    const piezas = r2(valor);
    const diferencia = r2(piezas - sistema);
    const cuadra = Math.abs(diferencia) < EPS;
    const ahora = new Date().toISOString();
    const cambios = {
      contado: piezas,
      existencia_sistema: sistema,
      diferencia,
      contado_por: Number(usuario.id),
      contado_fecha: ahora,
      decision: cuadra ? 'cuadra' : 'pendiente',
    };
    if (primera) cambios.primer_conteo = piezas;
    else cambios.reconteos = 1;
    let actualizar = sb().from('conteo_detalle').update(cambios).eq('id', Number(r.id)).eq('decision', 'pendiente');
    actualizar = primera ? actualizar.is('contado', null) : actualizar.eq('reconteos', 0).not('contado', 'is', null);
    const { data } = await consultar(actualizar.select('*'));
    if (!data || !data.length) throw new ErrorApp('Alguien más acaba de contar este producto; actualiza la lista', { status: 409, codigo: 'YA_CONTADO' });
    await consultar(sb().from('conteo_ultimos').upsert(
      { sucursal_id: Number(c.sucursal_id), producto_id: Number(r.producto_id), contado: ahora, diferencia },
      { onConflict: 'sucursal_id,producto_id' }
    ));
    return { resultado: cuadra ? 'cuadra' : primera ? 'recontar' : 'diferencia', renglon: renglonCiego(data[0]) };
  }

  async function anotarMotivo(usuario, conteoId, { renglon_id, motivo } = {}) {
    const texto = String(motivo || '').trim().slice(0, 200);
    if (!texto) throw new ErrorApp('Escribe el motivo de la diferencia');
    const c = await conteoEditable(usuario, conteoId);
    const r = await renglonDe(c, renglon_id);
    if (r.contado == null || r.decision !== 'pendiente' || Math.abs(Number(r.diferencia) || 0) < EPS) {
      throw new ErrorApp('Ese producto no tiene diferencia');
    }
    const { data } = await consultar(sb().from('conteo_detalle').update({ motivo: texto }).eq('id', Number(r.id)).eq('decision', 'pendiente').select('*'));
    if (!data || !data.length) throw new ErrorApp('Ese producto ya se revisó; actualiza la lista');
    return { renglon: renglonCiego(data[0]) };
  }

  async function terminar(usuario, conteoId, { dejar_pendientes = false } = {}) {
    const c = await conteoEditable(usuario, conteoId);
    const renglones = await renglonesDe(c.id);
    const estados = renglones.map(estadoRenglon);
    const recontar = estados.filter((e) => e === 'recontar').length;
    if (recontar) throw new ErrorApp(`Falta recontar ${recontar} producto(s) que no cuadraron`, { codigo: 'FALTA_RECONTAR' });
    const sinMotivo = estados.filter((e) => e === 'falta_motivo').length;
    if (sinMotivo) throw new ErrorApp(`Falta anotar el motivo de ${sinMotivo} producto(s) con diferencia`, { codigo: 'FALTA_MOTIVO' });
    const porContar = estados.filter((e) => e === 'por_contar').length;
    if (!renglones.length) throw new ErrorApp('Esta lista no tiene productos');
    if (porContar === renglones.length) throw new ErrorApp('Todavía no has contado ningún producto');
    if (porContar && !dejar_pendientes) {
      throw new ErrorApp(`Faltan ${porContar} producto(s) por contar`, { status: 409, codigo: 'FALTAN_POR_CONTAR', datos: { por_contar: porContar } });
    }
    await finalizar(c, usuario);
    return mostrarConteo(await conteoPorId(c.id), usuario);
  }

  async function listarConteos(usuario, filtros = {}) {
    const jefe = esJefe(usuario);
    let consulta = sb().from('conteos').select('*');
    if (!jefe) consulta = consulta.eq('sucursal_id', Number(usuario.sucursal_id));
    else if (Number(filtros.sucursal_id)) consulta = consulta.eq('sucursal_id', Number(filtros.sucursal_id));
    if (['abierto', 'por_autorizar', 'cerrado', 'cancelado'].includes(filtros.estado)) consulta = consulta.eq('estado', filtros.estado);
    if (Object.keys(TURNOS).includes(filtros.turno)) consulta = consulta.eq('turno', filtros.turno);
    const limite = Math.min(Math.max(Number(filtros.limite) || 30, 1), 60);
    const { data } = await consultar(consulta.gt('productos', 0).order('fecha', { ascending: false }).order('id', { ascending: false }).limit(limite));
    const conteos = data || [];
    const detalle = [];
    for (const lote of lotes(idsValidos(conteos.map((c) => c.id)), 40)) {
      detalle.push(...await todas(() => sb().from('conteo_detalle').select('conteo_id,decision,contado,diferencia,costo').in('conteo_id', lote).order('id')));
    }
    const n = await nombres({ sucursales: conteos.map((c) => c.sucursal_id), usuarios: conteos.flatMap((c) => [c.terminado_por, c.cerrado_por]) });
    return conteos.map((c) => conteoParaMostrar(c, detalle.filter((d) => Number(d.conteo_id) === Number(c.id)), n, { conRenglones: false, conTotales: jefe }));
  }

  async function cargarConteo(usuario, id) {
    const c = await conteoPorId(id);
    if (!c) throw new ErrorApp('Conteo no encontrado', { status: 404 });
    if (!esJefe(usuario) && Number(c.sucursal_id) !== Number(usuario.sucursal_id)) {
      throw new ErrorApp('Ese conteo es de otra sucursal', { status: 403 });
    }
    return mostrarConteo(c, usuario);
  }

  // El jefe aprueba (se ajusta el inventario por la diferencia) o rechaza (no se toca) cada renglón.
  // Nunca puede autorizar lo que él mismo contó.
  async function autorizar(usuario, conteoId, { aprobar = [], rechazar = [] } = {}) {
    soloJefe(usuario, 'Solo un jefe autoriza los ajustes del inventario');
    const c = await conteoPorId(conteoId);
    if (!c) throw new ErrorApp('Conteo no encontrado', { status: 404 });
    if (c.estado !== 'por_autorizar') throw new ErrorApp('Este inventario no tiene diferencias por autorizar');
    const idsAprobar = idsValidos(aprobar);
    const idsRechazar = idsValidos(rechazar).filter((id) => !idsAprobar.includes(id));
    if (!idsAprobar.length && !idsRechazar.length) throw new ErrorApp('Elige qué diferencias apruebas o rechazas');
    const renglones = await renglonesDe(c.id);
    const porId = new Map(renglones.map((r) => [Number(r.id), r]));
    for (const id of [...idsAprobar, ...idsRechazar]) {
      const r = porId.get(id);
      if (!r || r.contado == null || r.decision !== 'pendiente') throw new ErrorApp('Una de las diferencias ya se revisó; actualiza la pantalla');
      if (Number(r.contado_por) === Number(usuario.id)) {
        throw new ErrorApp(`No puedes autorizar lo que tú contaste ("${r.descripcion}"): pide a otro jefe que lo revise`, { status: 403, codigo: 'PROPIO' });
      }
    }
    const ahora = new Date().toISOString();
    const apartar = async (ids, decision) => {
      if (!ids.length) return [];
      const { data } = await consultar(
        sb().from('conteo_detalle').update({ decision, decidido_por: Number(usuario.id), decidido: ahora })
          .in('id', ids).eq('conteo_id', Number(c.id)).eq('decision', 'pendiente').select('*')
      );
      return data || [];
    };
    const regresar = (filas) => (filas.length
      ? consultar(sb().from('conteo_detalle').update({ decision: 'pendiente', decidido_por: null, decidido: null }).in('id', filas.map((f) => Number(f.id)))).catch(() => {})
      : null);
    const aprobados = await apartar(idsAprobar, 'aprobado');
    let rechazados = [];
    try {
      rechazados = await apartar(idsRechazar, 'rechazado');
      const movimientos = aprobados.filter((r) => Math.abs(Number(r.diferencia)) > EPS).map((r) => ({
        producto_id: Number(r.producto_id),
        sucursal_id: Number(c.sucursal_id),
        tipo: Number(r.diferencia) > 0 ? 'entrada' : 'salida',
        cantidad: Math.abs(r2(r.diferencia)),
        validar: false,
        descripcion: r.descripcion,
        nota: `${etiquetaConteo(c)}: el sistema tenía ${r2(r.existencia_sistema)} y se contaron ${r2(r.contado)}${r.motivo ? ` (${r.motivo})` : ''}`,
      }));
      if (movimientos.length) await aplicarMovimientos(movimientos, Number(usuario.id));
    } catch (error) {
      await regresar(aprobados);
      await regresar(rechazados);
      throw error;
    }
    const restantes = await renglonesDe(c.id);
    const t = totales(restantes);
    if (t.por_autorizar === 0) {
      await consultar(
        sb().from('conteos').update({ estado: 'cerrado', cerrado: ahora, cerrado_por: Number(usuario.id), updated_at: ahora })
          .eq('id', Number(c.id)).eq('estado', 'por_autorizar')
      );
    }
    const valor = (filas) => r2(filas.reduce((s, r) => s + r2((Number(r.diferencia) || 0) * (Number(r.costo) || 0)), 0));
    const n = await nombres({ sucursales: [c.sucursal_id] });
    await anotarCambio({
      usuario,
      sucursal_id: c.sucursal_id,
      tipo: 'conteo_autorizado',
      descripcion: `${n.sucursal(c.sucursal_id)}, ${etiquetaConteo(c).replace(/^Inventario/, 'inventario')}: ${aprobados.length} ajuste(s) aprobado(s) ($${valor(aprobados).toFixed(2)})`
        + `${rechazados.length ? ` y ${rechazados.length} rechazado(s)` : ''}`,
      detalle: {
        conteo_id: Number(c.id),
        aprobados: aprobados.map((r) => ({ producto: r.descripcion, sistema: r2(r.existencia_sistema), contado: r2(r.contado), diferencia: r2(r.diferencia) })),
        rechazados: rechazados.map((r) => ({ producto: r.descripcion, sistema: r2(r.existencia_sistema), contado: r2(r.contado), diferencia: r2(r.diferencia) })),
      },
    });
    return mostrarConteo(await conteoPorId(c.id), usuario, { renglones: restantes });
  }

  // ---------- Revisión semanal del inventario (jefe) ----------
  // Como la hoja de Excel de antes: los productos de la lista en renglones y el inventario de cada semana en
  // columnas (la semana que se revisa y las 3 anteriores), con lo que se contó y si cuadró: así se ve si a un
  // producto le falta seguido. El de la semana revisa lo que pasó desde el inventario anterior que se contó:
  // dice quién contó y quién cobró en ese tiempo.
  const SEMANAS_EN_LA_HOJA = 4;
  const detalleDe = (f) => {
    if (!f || f.detalle == null) return {};
    if (typeof f.detalle !== 'string') return f.detalle;
    try { return JSON.parse(f.detalle); } catch { return {}; }
  };

  function estadoCelda(r) {
    if (r.contado == null) return 'no_contado';
    if (r.decision === 'cuadra' || Math.abs(Number(r.diferencia) || 0) < EPS) return 'cuadra';
    return Number(r.diferencia) < 0 ? 'faltan' : 'sobran';
  }

  async function revisionDeSemana(sucursalId, lunes) {
    const { data } = await consultar(
      sb().from('bitacora').select('*').eq('tipo', 'inventario_revisado').eq('sucursal_id', Number(sucursalId))
        .gte('fecha', inicioDelDia(lunes)).order('fecha', { ascending: false }).limit(50)
    );
    return (data || []).find((f) => detalleDe(f).semana === lunes) || null;
  }

  // Desde qué día tiene lista la farmacia (su primer inventario o el primer producto de su lista): una semana sin
  // inventario antes de eso no es que no se hiciera, no había nada que contar
  async function listaDesdeDe(sucursalId) {
    const [{ data: primerConteo }, { data: primerEnLista }] = await Promise.all([
      consultar(sb().from('conteos').select('fecha').eq('sucursal_id', Number(sucursalId)).gt('productos', 0).neq('turno', 'completo').order('fecha').limit(1)),
      consultar(sb().from('conteo_lista').select('agregado').eq('sucursal_id', Number(sucursalId)).order('agregado').limit(1)),
    ]);
    return [primerConteo && primerConteo[0] && primerConteo[0].fecha, primerEnLista && primerEnLista[0] ? diaDe(new Date(primerEnLista[0].agregado)) : null]
      .filter(Boolean).sort()[0] || null;
  }

  // Cómo quedó la semana que empieza en `lunes`: 'hecho' (se contó y se terminó), 'contando' (van a la mitad),
  // 'pendiente' (es esta semana y no han empezado), 'no_se_hizo', 'sin_lista' (no había lista) o 'por_venir'
  function estadoDeSemana(lunes, c, filas, { estaSemana, listaDesde }) {
    if (c && filas.some((r) => r.contado != null)) return c.estado === 'abierto' ? 'contando' : 'hecho';
    if (lunes > estaSemana) return 'por_venir';
    if (lunes === estaSemana) return 'pendiente';
    if (c) return 'no_se_hizo';
    return listaDesde && sumarDias(lunes, 6) >= listaDesde ? 'no_se_hizo' : 'sin_lista';
  }

  // Cuándo se contó un inventario: del primer al último producto contado
  function tiemposDe(c, filas) {
    const fechas = filas.map((r) => r.contado_fecha).filter(Boolean).sort();
    const respaldo = c.terminado || c.creado || inicioDelDia(c.fecha);
    return { inicio: fechas[0] || respaldo, fin: fechas[fechas.length - 1] || respaldo };
  }

  async function semana(usuario, { sucursal_id, desde } = {}) {
    soloJefe(usuario);
    const sucursales = await sucursalesActivas();
    const sucursal = Number(sucursal_id) ? await sucursalValida(sucursal_id) : sucursales[0];
    if (!sucursal) throw new ErrorApp('No hay sucursales');
    const hoy = diaDe();
    const estaSemana = lunesDe(hoy);
    // Lo que se quedó abierto de semanas que ya pasaron se cierra antes de revisarlo
    await cerrarAnteriores(sucursal.id, estaSemana);
    const lunes = lunesDe(diaValido(desde) || hoy);
    const domingo = sumarDias(lunes, 6);
    const primera = sumarDias(lunes, -7 * (SEMANAS_EN_LA_HOJA - 1));
    const [{ data: deLasSemanas }, { data: anteriores }, revision, listaDesde] = await Promise.all([
      consultar(sb().from('conteos').select('*').eq('sucursal_id', sucursal.id).eq('turno', 'semana').gte('fecha', primera).lte('fecha', lunes)
        .gt('productos', 0).neq('estado', 'cancelado').order('fecha').order('id')),
      // El último inventario que se contó antes de esta semana: desde ahí se ve quién cobró
      consultar(sb().from('conteos').select('*').eq('sucursal_id', sucursal.id).lt('fecha', lunes).neq('turno', 'completo')
        .gt('contados', 0).neq('estado', 'cancelado').order('fecha', { ascending: false }).order('id', { ascending: false }).limit(1)),
      revisionDeSemana(sucursal.id, lunes),
      listaDesdeDe(sucursal.id),
    ]);
    const conteos = deLasSemanas || [];
    const previo = (anteriores || [])[0] || null;
    const renglones = [];
    for (const lote of lotes(idsValidos(conteos.map((c) => c.id)), 40)) {
      renglones.push(...await todas(() => sb().from('conteo_detalle').select('*').in('conteo_id', lote).order('id')));
    }
    const porConteo = new Map(conteos.map((c) => [Number(c.id), []]));
    for (const r of renglones) porConteo.get(Number(r.conteo_id))?.push(r);
    const actual = conteos.find((c) => c.fecha === lunes) || null;
    const filasActual = actual ? porConteo.get(Number(actual.id)) || [] : [];
    const contadoActual = filasActual.some((r) => r.contado != null);

    // Quién cobró desde que se terminó de contar el inventario anterior hasta que se empezó el de esta semana
    let periodoDesde = null;
    let cobraron = null;
    let ventasDisponibles = true;
    if (contadoActual) {
      if (previo) {
        const { data: ultimo } = await consultar(sb().from('conteo_detalle').select('contado_fecha').eq('conteo_id', Number(previo.id))
          .not('contado_fecha', 'is', null).order('contado_fecha', { ascending: false }).limit(1));
        periodoDesde = (ultimo && ultimo[0] && ultimo[0].contado_fecha) || previo.terminado || previo.creado || null;
      }
      try {
        const { inicio } = tiemposDe(actual, filasActual);
        const ventas = await todas(() => sb().from('ventas').select('usuario_id,fecha,cancelada').eq('sucursal_id', sucursal.id)
          .gt('fecha', periodoDesde || inicioDelDia(lunes)).lte('fecha', inicio).order('fecha'));
        const cuenta = new Map();
        for (const v of ventas) {
          if (v.cancelada === true || Number(v.cancelada) === 1) continue;
          const quien = Number(v.usuario_id) || 0;
          cuenta.set(quien, (cuenta.get(quien) || 0) + 1);
        }
        cobraron = [...cuenta].map(([id, ventasHechas]) => ({ usuario_id: id, ventas: ventasHechas }));
      } catch {
        ventasDisponibles = false; // sin las ventas en la central, la revisión sale igual sin "quién cobró"
      }
    }
    const n = await nombres({
      sucursales: [sucursal.id],
      usuarios: [
        ...renglones.map((r) => r.contado_por),
        ...conteos.map((c) => c.terminado_por),
        ...(cobraron || []).map((v) => v.usuario_id),
        revision ? revision.usuario_id : null,
      ],
    });

    // Las columnas: las 3 semanas anteriores y la que se revisa (la última)
    const semanas = [];
    for (let i = SEMANAS_EN_LA_HOJA - 1; i >= 0; i -= 1) {
      const desdeSemana = sumarDias(lunes, -7 * i);
      const c = conteos.find((x) => x.fecha === desdeSemana) || null;
      const filas = c ? porConteo.get(Number(c.id)) || [] : [];
      const estado = estadoDeSemana(desdeSemana, c, filas, { estaSemana, listaDesde });
      const columna = { desde: desdeSemana, hasta: sumarDias(desdeSemana, 6), estado, conteo: null };
      if (c && (estado === 'hecho' || estado === 'contando')) {
        columna.conteo = {
          id: Number(c.id),
          estado: c.estado,
          nota: c.nota || '',
          ...tiemposDe(c, filas),
          contaron: [...new Set(filas.filter((r) => r.contado_por != null).map((r) => n.usuario(r.contado_por)))],
          terminador: c.terminado_por == null ? '' : n.usuario(c.terminado_por),
          ...totales(filas),
        };
      }
      semanas.push(columna);
    }
    const ultima = semanas[semanas.length - 1];

    // Los productos (renglones de la hoja), con lo que se contó cada semana
    const productos = new Map();
    for (const col of semanas) {
      if (!col.conteo) continue;
      for (const r of porConteo.get(col.conteo.id) || []) {
        const id = Number(r.producto_id);
        if (!productos.has(id)) {
          productos.set(id, { producto_id: id, descripcion: r.descripcion, departamento: r.departamento || '', codigo_barras: r.codigo_barras || null, celdas: {} });
        }
        const estado = estadoCelda(r);
        const conDiferencia = estado === 'faltan' || estado === 'sobran';
        productos.get(id).celdas[col.conteo.id] = {
          estado,
          contado: r.contado == null ? null : r2(r.contado),
          sistema: r.existencia_sistema == null ? null : r2(r.existencia_sistema),
          diferencia: conDiferencia ? r2(r.diferencia) : 0,
          valor: conDiferencia ? r2((Number(r.diferencia) || 0) * (Number(r.costo) || 0)) : 0,
          primer_conteo: r.primer_conteo == null ? null : r2(r.primer_conteo),
          motivo: r.motivo || '',
          contador: r.contado_por == null ? '' : n.usuario(r.contado_por),
          fecha: r.contado_fecha || null,
          hora: r.contado_fecha ? horaDe(new Date(r.contado_fecha)) : '',
        };
      }
    }
    const idActual = ultima.conteo ? ultima.conteo.id : null;
    const filasProductos = [...productos.values()].sort(porDepartamento).map((p) => {
      const celdas = Object.values(p.celdas);
      const deEsta = idActual ? p.celdas[idActual] : null;
      return {
        ...p,
        // Lo de la semana que se revisa
        diferencia_semana: deEsta ? deEsta.diferencia : 0,
        valor_semana: deEsta ? deEsta.valor : 0,
        // Lo de las 4 semanas de la hoja: si le falta seguido
        diferencia_total: r2(celdas.reduce((t, x) => t + (Number(x.diferencia) || 0), 0)),
        valor_total: r2(celdas.reduce((t, x) => t + (Number(x.valor) || 0), 0)),
        semanas_con_diferencia: celdas.filter((x) => x.estado === 'faltan' || x.estado === 'sobran').length,
      };
    });
    const conConteo = semanas.filter((s) => s.conteo);
    const suma = (campo) => r2(conConteo.reduce((t, s) => t + (Number(s.conteo[campo]) || 0), 0));
    return {
      sucursal_id: sucursal.id,
      sucursal: sucursal.nombre,
      sucursales: sucursales.map((s) => ({ id: s.id, nombre: s.nombre })),
      desde: lunes,
      hasta: domingo,
      hoy,
      esta_semana: estaSemana,
      estado: ultima.estado,
      // El inventario de la semana que se revisa (null si no se contó)
      conteo: ultima.conteo ? {
        ...ultima.conteo,
        periodo_desde: periodoDesde,
        cobraron: cobraron && cobraron
          .map((v) => ({ usuario: v.usuario_id ? n.usuario(v.usuario_id) : 'Sin usuario', ventas: v.ventas }))
          .sort((a, b) => b.ventas - a.ventas),
      } : null,
      semanas,
      productos: filasProductos,
      ventas_disponibles: ventasDisponibles,
      totales: totales(contadoActual ? filasActual : []),
      // Las 4 semanas de la hoja
      totales_hoja: {
        semanas_hechas: semanas.filter((s) => s.estado === 'hecho').length,
        semanas_sin_hacer: semanas.filter((s) => s.estado === 'no_se_hizo').length,
        piezas_faltan: suma('piezas_faltan'),
        piezas_sobran: suma('piezas_sobran'),
        faltante: suma('faltante'),
        sobrante: suma('sobrante'),
      },
      revisada: revision ? { por: revision.usuario_id == null ? '' : n.usuario(revision.usuario_id), fecha: revision.fecha } : null,
    };
  }

  // El jefe marca la semana como revisada (queda en el registro de cambios), cuando ya se terminó de contar
  async function revisarSemana(usuario, { sucursal_id, semana: dia } = {}) {
    soloJefe(usuario);
    const hoja = await semana(usuario, { sucursal_id, desde: dia });
    if (hoja.estado === 'contando') {
      throw new ErrorApp('Todavía están contando el inventario de esa semana: márcala como revisada cuando lo terminen (si no, se cierra solo al terminar la semana)',
        { codigo: 'SIGUEN_CONTANDO' });
    }
    if (hoja.estado !== 'hecho') throw new ErrorApp('Esa semana no se contó el inventario: no hay nada que revisar', { codigo: 'SIN_INVENTARIO' });
    if (hoja.revisada) return hoja;
    const t = hoja.totales;
    const fecha = new Date().toISOString();
    await anotarCambio({
      usuario,
      sucursal_id: hoja.sucursal_id,
      tipo: 'inventario_revisado',
      descripcion: `${hoja.sucursal}: semana del ${fechaCorta(hoja.desde)} al ${fechaCorta(hoja.hasta)} revisada`
        + ` (${t.contados} de ${t.productos} productos contados; faltaron ${t.piezas_faltan} pieza(s), $${t.faltante.toFixed(2)}`
        + `; sobraron ${t.piezas_sobran}, $${t.sobrante.toFixed(2)})`,
      detalle: { semana: hoja.desde, conteo_id: hoja.conteo.id, ...t },
    });
    return { ...hoja, revisada: { por: usuario.nombre || '', fecha } };
  }

  // ---------- Inventario completo (todo o un departamento) ----------
  async function iniciarCompleto(usuario, { sucursal_id, departamento = '' } = {}) {
    soloJefe(usuario, 'Solo el jefe empieza un inventario completo');
    const sucursal = await sucursalValida(sucursal_id);
    if (await completoAbierto(sucursal.id)) {
      throw new ErrorApp('Ya hay un inventario completo abierto en esta sucursal: termínalo o cancélalo antes de empezar otro', { codigo: 'COMPLETO_ABIERTO' });
    }
    const depto = String(departamento || '').trim();
    const productos = await productosParaCompleto(depto);
    if (!productos.length) throw new ErrorApp(depto ? `El departamento "${depto}" no tiene productos que usen inventario` : 'No hay productos que usen inventario');
    const ahora = () => new Date().toISOString();
    const { data } = await consultar(sb().from('conteos').insert({
      sucursal_id: sucursal.id, fecha: diaDe(), turno: 'completo', departamento: depto, estado: 'abierto', productos: -1,
    }).select('*'));
    const c = data[0];
    try {
      await guardarRenglones(c.id, renglonesPara(sucursal.id, productos, 'completo'));
    } catch (error) {
      await consultar(sb().from('conteos').update({ estado: 'cancelado', nota: 'No se pudo armar la lista', updated_at: ahora() }).eq('id', Number(c.id))).catch(() => {});
      throw error;
    }
    await consultar(sb().from('conteos').update({ productos: productos.length, updated_at: ahora() }).eq('id', Number(c.id)));
    await anotarCambio({
      usuario, sucursal_id: sucursal.id, tipo: 'conteo_completo',
      descripcion: `${sucursal.nombre}: empezó un inventario completo ${depto ? `del departamento ${depto}` : 'de todos los productos'} (${productos.length} productos)`,
      detalle: { conteo_id: Number(c.id), departamento: depto, productos: productos.length },
    });
    return resumenConteo(await conteoPorId(c.id), { conTotales: true });
  }

  // El jefe cancela un inventario completo abierto (por ejemplo, si se empezó por error)
  async function cancelarConteo(usuario, conteoId) {
    soloJefe(usuario, 'Solo el jefe cancela un inventario completo');
    const c = await conteoPorId(conteoId);
    if (!c) throw new ErrorApp('Conteo no encontrado', { status: 404 });
    if (turnoDe(c) !== 'completo') throw new ErrorApp('Solo se cancela un inventario completo; el de cada semana se cierra solo al terminar la semana');
    const { data } = await consultar(sb().from('conteos').update({ estado: 'cancelado', nota: `Lo canceló ${usuario.nombre || 'el jefe'}`, updated_at: new Date().toISOString() })
      .eq('id', Number(c.id)).eq('estado', 'abierto').select('*'));
    if (!data || !data.length) throw new ErrorApp('Este inventario ya no está abierto; actualiza la pantalla', { codigo: 'CONTEO_CERRADO' });
    const n = await nombres({ sucursales: [c.sucursal_id] });
    await anotarCambio({
      usuario, sucursal_id: c.sucursal_id, tipo: 'conteo_completo',
      descripcion: `${n.sucursal(c.sucursal_id)}: se canceló el ${tituloConteo(c).toLowerCase()} del ${c.fecha}`,
      detalle: { conteo_id: Number(c.id), cancelado: true },
    });
    return resumenConteo(data[0], { conTotales: true });
  }

  // ---------- La lista del inventario de cada farmacia (la arma el jefe) ----------
  async function lista(usuario, { sucursal_id } = {}) {
    soloJefe(usuario);
    const sucursales = await sucursalesActivas();
    const sucursal = sucursales.find((s) => s.id === Number(sucursal_id)) || sucursales[0];
    if (!sucursal) throw new ErrorApp('No hay sucursales activas');
    const lunes = lunesDe(diaDe());
    const [productos, abierto, { data: deEstaSemana }] = await Promise.all([
      productosDeLista(sucursal.id),
      completoAbierto(sucursal.id),
      consultar(sb().from('conteos').select('id,estado,productos').eq('sucursal_id', sucursal.id).eq('turno', 'semana').eq('fecha', lunes).limit(1)),
    ]);
    const actual = deEstaSemana && deEstaSemana[0] && Number(deEstaSemana[0].productos) > 0 ? deEstaSemana[0] : null;
    return {
      sucursal_id: sucursal.id,
      sucursal: sucursal.nombre,
      sucursales: sucursales.map((s) => ({ id: s.id, nombre: s.nombre })),
      total: productos.length,
      // Unos 30 segundos por producto (escanear, contar estante y bodega)
      minutos: Math.ceil(productos.length / 2),
      // El inventario de esta semana se arma con la lista la primera vez que la farmacia abre Contar: lo que se
      // cambie en la lista después de eso entra en el de la semana siguiente
      semana: {
        desde: lunes,
        hasta: sumarDias(lunes, 6),
        armado: Boolean(actual),
        estado: actual ? actual.estado : null,
        productos: actual ? Number(actual.productos) : 0,
      },
      productos: productos.map((p) => ({ producto_id: Number(p.id), codigo_barras: p.codigo_barras || null, descripcion: p.descripcion, departamento: p.departamento || '' })),
      completo: abierto ? await resumenConteo(abierto, { conTotales: true }) : null,
    };
  }

  async function agregarIds(usuario, sucursal, ids, origen = '') {
    const validos = [];
    for (const lote of lotes(idsValidos(ids), 150)) {
      const { data } = await consultar(sb().from('productos').select('id,descripcion,activo,usa_inventario').in('id', lote));
      validos.push(...(data || []).filter((p) => p.activo !== false && p.usa_inventario !== false));
    }
    if (!validos.length) throw new ErrorApp('Esos productos no usan inventario o están dados de baja');
    const ya = new Set((await todas(() => sb().from('conteo_lista').select('producto_id').eq('sucursal_id', sucursal.id).order('producto_id')))
      .map((f) => Number(f.producto_id)));
    const nuevos = validos.filter((p) => !ya.has(Number(p.id)));
    for (const lote of lotes(nuevos, 500)) {
      await consultar(sb().from('conteo_lista').upsert(
        lote.map((p) => ({ sucursal_id: sucursal.id, producto_id: Number(p.id), agregado_por: Number(usuario.id) })),
        { onConflict: 'sucursal_id,producto_id', ignoreDuplicates: true }
      ));
    }
    if (nuevos.length) {
      const nombresP = nuevos.slice(0, 3).map((p) => p.descripcion).join(', ');
      await anotarCambio({
        usuario, sucursal_id: sucursal.id, tipo: 'conteo_lista',
        descripcion: `${sucursal.nombre}: ${nuevos.length} producto(s) a la lista del inventario`
          + (origen ? ` (de ${origen})` : `: ${nombresP}${nuevos.length > 3 ? '…' : ''}`),
        detalle: { agregados: nuevos.map((p) => Number(p.id)).slice(0, 500), origen },
      });
    }
    return { agregados: nuevos.length, ya_estaban: validos.length - nuevos.length };
  }

  async function quitarIds(usuario, sucursal, ids, { todo = false } = {}) {
    let quitados = [];
    if (todo) {
      const { data } = await consultar(sb().from('conteo_lista').delete().eq('sucursal_id', sucursal.id).select('producto_id'));
      quitados = data || [];
    } else {
      for (const lote of lotes(idsValidos(ids), 150)) {
        const { data } = await consultar(sb().from('conteo_lista').delete().eq('sucursal_id', sucursal.id).in('producto_id', lote).select('producto_id'));
        quitados.push(...(data || []));
      }
    }
    if (quitados.length) {
      const n = await nombres({ productos: quitados.slice(0, 3).map((f) => f.producto_id) });
      const nombresP = quitados.slice(0, 3).map((f) => n.producto(f.producto_id)?.descripcion || `producto ${f.producto_id}`).join(', ');
      await anotarCambio({
        usuario, sucursal_id: sucursal.id, tipo: 'conteo_lista',
        descripcion: `${sucursal.nombre}: se quitaron ${quitados.length} producto(s) de la lista del inventario`
          + (todo ? ' (toda la lista)' : `: ${nombresP}${quitados.length > 3 ? '…' : ''}`),
        detalle: { quitados: quitados.map((f) => Number(f.producto_id)).slice(0, 500) },
      });
    }
    return { quitados: quitados.length };
  }

  // Agrega productos sueltos, un departamento completo o la lista de otra farmacia
  async function agregarALista(usuario, { sucursal_id, producto_ids = [], departamento = '', copiar_de = null } = {}) {
    soloJefe(usuario, 'Solo el jefe arma la lista del inventario');
    const sucursal = await sucursalValida(sucursal_id);
    let ids = idsValidos(producto_ids);
    let origen = '';
    const depto = String(departamento || '').trim();
    if (depto) {
      ids = ids.concat((await productosParaCompleto(depto)).map((p) => Number(p.id)));
      origen = `el departamento ${depto}`;
    }
    if (Number(copiar_de)) {
      const otra = await sucursalValida(copiar_de);
      if (otra.id === sucursal.id) throw new ErrorApp('Elige otra farmacia para copiar su lista');
      ids = ids.concat((await productosDeLista(otra.id)).map((p) => Number(p.id)));
      origen = `la lista de ${otra.nombre}`;
    }
    if (!ids.length) throw new ErrorApp(origen ? `No hay productos en ${origen}` : 'Elige qué productos agregar');
    const r = await agregarIds(usuario, sucursal, ids, origen);
    return { ...r, ...(await lista(usuario, { sucursal_id: sucursal.id })) };
  }

  async function quitarDeLista(usuario, { sucursal_id, producto_ids = [], todo = false } = {}) {
    soloJefe(usuario, 'Solo el jefe arma la lista del inventario');
    const sucursal = await sucursalValida(sucursal_id);
    if (!todo && !idsValidos(producto_ids).length) throw new ErrorApp('Elige qué productos quitar');
    const r = await quitarIds(usuario, sucursal, producto_ids, { todo: Boolean(todo) });
    return { ...r, ...(await lista(usuario, { sucursal_id: sucursal.id })) };
  }

  // En qué listas está un producto (para el interruptor al consultarlo)
  async function listasDeProducto(usuario, productoId) {
    soloJefe(usuario);
    const [sucursales, { data }] = await Promise.all([
      sucursalesActivas(),
      consultar(sb().from('conteo_lista').select('sucursal_id').eq('producto_id', Number(productoId))),
    ]);
    const en = new Set((data || []).map((f) => Number(f.sucursal_id)));
    return { producto_id: Number(productoId), sucursales: sucursales.map((s) => ({ sucursal_id: s.id, sucursal: s.nombre, en_lista: en.has(s.id) })) };
  }

  async function cambiarListaProducto(usuario, { producto_id, sucursal_id, en_lista } = {}) {
    soloJefe(usuario, 'Solo el jefe arma la lista del inventario');
    const sucursal = await sucursalValida(sucursal_id);
    if (en_lista) await agregarIds(usuario, sucursal, [producto_id]);
    else await quitarIds(usuario, sucursal, [producto_id]);
    return listasDeProducto(usuario, producto_id);
  }

  // ---------- Inicio del jefe ----------
  async function inicio(usuario, { fresco = false } = {}) {
    soloJefe(usuario);
    const hoy = diaDe();
    const lunes = lunesDe(hoy);
    const pasada = sumarDias(lunes, -7);
    // Lo que se quedó abierto de semanas que ya pasaron se cierra solo, con lo que se contó
    await cerrarAnteriores(null, lunes).catch((error) => registrar('No se pudieron cerrar los inventarios de semanas pasadas:', error.message));
    const [datos, semanales, completos, porAutorizar, alertas, ventas] = await Promise.all([
      datosInventario({ fresco }),
      consultar(sb().from('conteos').select('*').eq('turno', 'semana').gte('fecha', pasada).lte('fecha', lunes)),
      consultar(sb().from('conteos').select('*').eq('turno', 'completo').eq('estado', 'abierto')),
      listarConteos(usuario, { estado: 'por_autorizar', limite: 20 }),
      listarCambios(usuario, { grupo: 'alertas', limite: 15 }),
      // Si la central todavía no tiene las ventas, el inicio sale igual sin ellas
      ventasHoy ? ventasHoy().catch(() => null) : null,
    ]);
    const vistos = new Set();
    const conteos = [...(semanales.data || []), ...(completos.data || [])]
      .filter((c) => Number(c.productos) > 0 && !vistos.has(Number(c.id)) && vistos.add(Number(c.id)));
    const detalle = [];
    for (const lote of lotes(idsValidos(conteos.map((c) => c.id)), 40)) {
      detalle.push(...await todas(() => sb().from('conteo_detalle').select('conteo_id,decision,contado,diferencia,costo').in('conteo_id', lote).order('id')));
    }
    const n = await nombres({ sucursales: conteos.map((c) => c.sucursal_id) });
    const resumen = (c) => (c ? conteoParaMostrar(c, detalle.filter((d) => Number(d.conteo_id) === Number(c.id)), n, { conRenglones: false, conTotales: true }) : null);
    const sucursales = await Promise.all(resumirInventario(datos).map(async (s) => {
      const deLaSucursal = conteos.filter((c) => Number(c.sucursal_id) === s.sucursal_id);
      const deLaSemana = (dia) => resumen(deLaSucursal.find((c) => turnoDe(c) === 'semana' && c.fecha === dia) || null);
      const [enLista, listaDesde] = await Promise.all([cuantosEnLista(s.sucursal_id), listaDesdeDe(s.sucursal_id)]);
      const anterior = deLaSemana(pasada);
      const inventario = {
        desde: lunes,
        hasta: sumarDias(lunes, 6),
        en_lista: enLista,
        conteo: deLaSemana(lunes),
        // La semana pasada: si no se contó o se quedó a medias, el jefe lo ve en el inicio
        anterior,
        anterior_estado: anterior && anterior.contados
          ? (anterior.contados < anterior.productos ? 'incompleto' : 'hecho')
          : listaDesde && listaDesde <= sumarDias(pasada, 6) ? 'no_se_hizo' : 'sin_lista',
        completo: resumen(deLaSucursal.find((c) => turnoDe(c) === 'completo' && c.estado === 'abierto') || null),
      };
      return {
        ...s,
        ventas_hoy: ventas ? ventas.get(s.sucursal_id) || null : null,
        inventario_semana: inventario,
        // Los celulares con la versión anterior muestran un solo inventario
        conteo_hoy: inventario.conteo,
      };
    }));
    return {
      hoy,
      inventario_leido: datos.leido,
      ventas_disponibles: Boolean(ventas),
      sucursales,
      por_autorizar: porAutorizar,
      alertas: alertas.cambios,
    };
  }

  return {
    diaDe,
    inicioDelDia,
    sumarDias,
    rangoDias,
    filaCambio,
    insertarCambios,
    anotarCambio,
    movimientos: protegido(movimientos),
    filtros: protegido(filtros),
    listarCambios: protegido(listarCambios),
    inventario: protegido(inventario),
    listaInventario: protegido(listaInventario),
    inicio: protegido(inicio),
    conteoDeHoy: protegido(conteoDeHoy),
    contar: protegido(contar),
    anotarMotivo: protegido(anotarMotivo),
    terminar: protegido(terminar),
    listarConteos: protegido(listarConteos),
    cargarConteo: protegido(cargarConteo),
    autorizar: protegido(autorizar),
    lista: protegido(lista),
    agregarALista: protegido(agregarALista),
    quitarDeLista: protegido(quitarDeLista),
    listasDeProducto: protegido(listasDeProducto),
    cambiarListaProducto: protegido(cambiarListaProducto),
    iniciarCompleto: protegido(iniciarCompleto),
    cancelarConteo: protegido(cancelarConteo),
    semana: protegido(semana),
    revisarSemana: protegido(revisarSemana),
  };
}
