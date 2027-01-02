const path = require('path');
const Database = require('better-sqlite3');
const { hashPassword } = require('./passwords');

// FARMACIA_DB permite abrir otra base (por ejemplo una copia para hacer pruebas)
const db = new Database(process.env.FARMACIA_DB || path.join(__dirname, '..', 'farmacia.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS sucursales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  direccion TEXT DEFAULT '',
  telefono TEXT DEFAULT '',
  rfc TEXT NOT NULL DEFAULT '',
  es_central INTEGER NOT NULL DEFAULT 0,
  activa INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  usuario TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  rol TEXT NOT NULL CHECK (rol IN ('admin', 'cajero')),
  sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  activo INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS sesiones (
  token TEXT PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  creada TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS departamentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL UNIQUE,
  activo INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS productos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo_barras TEXT UNIQUE,
  descripcion TEXT NOT NULL,
  departamento TEXT DEFAULT '',
  precio_costo REAL NOT NULL DEFAULT 0,
  precio_venta REAL NOT NULL DEFAULT 0,
  precio_mayoreo REAL,
  cantidad_mayoreo REAL,
  usa_inventario INTEGER NOT NULL DEFAULT 1,
  es_comun INTEGER NOT NULL DEFAULT 0,
  activo INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS inventario (
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  existencia REAL NOT NULL DEFAULT 0,
  minimo REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (producto_id, sucursal_id)
);

CREATE TABLE IF NOT EXISTS movimientos_inventario (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('entrada', 'salida', 'ajuste', 'venta')),
  cantidad REAL NOT NULL,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  nota TEXT DEFAULT '',
  fecha TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS clientes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  telefono TEXT DEFAULT '',
  limite_credito REAL NOT NULL DEFAULT 0,
  notas TEXT DEFAULT '',
  credito_autorizado INTEGER NOT NULL DEFAULT 0,
  sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  activo INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS aperturas_caja (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  fondo_caja REAL NOT NULL DEFAULT 0,
  tipo_cambio REAL NOT NULL DEFAULT 0,
  corte_id INTEGER REFERENCES cortes(id),
  fecha TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS ventas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folio INTEGER NOT NULL,
  sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  cliente_id INTEGER REFERENCES clientes(id),
  forma_pago TEXT NOT NULL CHECK (forma_pago IN ('efectivo', 'tarjeta', 'credito', 'dolar', 'mixto')),
  total REAL NOT NULL,
  pago REAL NOT NULL DEFAULT 0,
  cambio REAL NOT NULL DEFAULT 0,
  pago_usd REAL,
  tipo_cambio REAL,
  pago_efectivo REAL,
  pago_tarjeta REAL,
  nota TEXT DEFAULT '',
  corte_id INTEGER,
  fecha TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX IF NOT EXISTS idx_ventas_sucursal_fecha ON ventas(sucursal_id, fecha);

CREATE TABLE IF NOT EXISTS venta_detalle (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venta_id INTEGER NOT NULL REFERENCES ventas(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  descripcion TEXT NOT NULL,
  cantidad REAL NOT NULL,
  precio_unitario REAL NOT NULL,
  costo_unitario REAL NOT NULL DEFAULT 0,
  importe REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS abonos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  monto REAL NOT NULL,
  nota TEXT DEFAULT '',
  fecha TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS cortes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  fondo_caja REAL NOT NULL DEFAULT 0,
  total_efectivo REAL NOT NULL DEFAULT 0,
  total_tarjeta REAL NOT NULL DEFAULT 0,
  total_credito REAL NOT NULL DEFAULT 0,
  num_ventas INTEGER NOT NULL DEFAULT 0,
  efectivo_contado REAL NOT NULL DEFAULT 0,
  diferencia REAL NOT NULL DEFAULT 0,
  fecha TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- ---------- Apoyos entre farmacias ----------
-- Pedido: lo que una sucursal le solicita a la central (sustituye la foto del cuaderno)
CREATE TABLE IF NOT EXISTS pedidos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folio INTEGER NOT NULL,
  sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  estado TEXT NOT NULL DEFAULT 'borrador'
    CHECK (estado IN ('borrador', 'enviado', 'surtido', 'cancelado')),
  nota TEXT DEFAULT '',
  creado_por INTEGER NOT NULL REFERENCES usuarios(id),
  creado TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  enviado_por INTEGER REFERENCES usuarios(id),
  enviado TEXT
);
CREATE INDEX IF NOT EXISTS idx_pedidos_estado ON pedidos(estado, sucursal_id);

CREATE TABLE IF NOT EXISTS pedido_detalle (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pedido_id INTEGER NOT NULL REFERENCES pedidos(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  codigo_barras TEXT,
  descripcion TEXT NOT NULL,
  cantidad REAL NOT NULL,
  cantidad_surtida REAL NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pedido_detalle_producto
  ON pedido_detalle(pedido_id, producto_id);

-- Apoyo: la mercancía que la central le manda a una sucursal
CREATE TABLE IF NOT EXISTS apoyos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folio INTEGER NOT NULL,
  origen_id INTEGER NOT NULL REFERENCES sucursales(id),
  destino_id INTEGER NOT NULL REFERENCES sucursales(id),
  pedido_id INTEGER REFERENCES pedidos(id),
  estado TEXT NOT NULL DEFAULT 'borrador'
    CHECK (estado IN ('borrador', 'enviado', 'recibido', 'cancelado')),
  nota TEXT DEFAULT '',
  creado_por INTEGER NOT NULL REFERENCES usuarios(id),
  creado TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  enviado_por INTEGER REFERENCES usuarios(id),
  enviado TEXT,
  recibido_por INTEGER REFERENCES usuarios(id),
  recibido TEXT,
  cancelado_por INTEGER REFERENCES usuarios(id),
  cancelado TEXT,
  motivo_cancelacion TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_apoyos_destino ON apoyos(destino_id, estado);
CREATE INDEX IF NOT EXISTS idx_apoyos_origen ON apoyos(origen_id, estado);

-- Los precios se guardan como copia: si mañana cambia el catálogo,
-- el apoyo sigue mostrando con qué precios se mandó la mercancía
CREATE TABLE IF NOT EXISTS apoyo_detalle (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  apoyo_id INTEGER NOT NULL REFERENCES apoyos(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  codigo_barras TEXT,
  descripcion TEXT NOT NULL,
  cantidad REAL NOT NULL,
  cantidad_recibida REAL,
  precio_costo REAL NOT NULL DEFAULT 0,
  precio_venta REAL NOT NULL DEFAULT 0,
  precio_mayoreo REAL,
  importe REAL NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_apoyo_detalle_producto
  ON apoyo_detalle(apoyo_id, producto_id);

-- Qué parte de cada renglón de pedido llevó cada apoyo: un apoyo puede surtir varios pedidos y un pedido se surte
-- en varios apoyos (ver supabase/schema.sql). Con Supabase es una copia de la central.
CREATE TABLE IF NOT EXISTS pedido_surtido (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  apoyo_id INTEGER NOT NULL,
  pedido_id INTEGER NOT NULL,
  pedido_detalle_id INTEGER NOT NULL,
  producto_id INTEGER NOT NULL,
  cantidad REAL NOT NULL,
  orden INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pedido_surtido_renglon ON pedido_surtido(apoyo_id, pedido_detalle_id);
CREATE INDEX IF NOT EXISTS idx_pedido_surtido_pedido ON pedido_surtido(pedido_id);

CREATE TABLE IF NOT EXISTS sync_config (
  clave TEXT PRIMARY KEY,
  valor TEXT NOT NULL DEFAULT ''
);

-- Cola de movimientos de inventario que no se pudieron aplicar en la central (sin internet).
-- estado 'delta': falta aplicar la cantidad en la central y registrar el movimiento.
-- estado 'movimiento': la existencia ya se aplicó en la central, solo falta registrar el movimiento.
-- estado 'error': se intentó demasiadas veces; requiere revisión.
CREATE TABLE IF NOT EXISTS inventario_pendiente (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  producto_id INTEGER NOT NULL,
  sucursal_id INTEGER NOT NULL,
  tipo TEXT NOT NULL,
  cantidad REAL NOT NULL,
  delta REAL NOT NULL DEFAULT 0,
  usuario_id INTEGER,
  nota TEXT DEFAULT '',
  estado TEXT NOT NULL DEFAULT 'delta' CHECK (estado IN ('delta', 'movimiento', 'error')),
  existencia_resultante REAL,
  intentos INTEGER NOT NULL DEFAULT 0,
  ultimo_error TEXT DEFAULT '',
  creado TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX IF NOT EXISTS idx_inventario_pendiente ON inventario_pendiente(estado, producto_id, sucursal_id);

-- Entradas y salidas de efectivo de la caja que no son ventas (pago a proveedor, retiro, cambio)
CREATE TABLE IF NOT EXISTS movimientos_caja (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('entrada', 'salida')),
  monto REAL NOT NULL,
  concepto TEXT NOT NULL DEFAULT '',
  corte_id INTEGER REFERENCES cortes(id),
  fecha TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX IF NOT EXISTS idx_movimientos_caja ON movimientos_caja(sucursal_id, corte_id);

-- Cotizaciones: el administrador de la central las arma (desde el celular) y la sucursal las
-- cobra en la caja. Con Supabase viven en la central; estas tablas son para el modo sin central.
CREATE TABLE IF NOT EXISTS cotizaciones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folio INTEGER NOT NULL UNIQUE,
  creado_por INTEGER NOT NULL REFERENCES usuarios(id),
  origen_sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  destino_sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  destino_usuario_id INTEGER REFERENCES usuarios(id),
  cliente TEXT NOT NULL DEFAULT '',
  nota TEXT NOT NULL DEFAULT '',
  estado TEXT NOT NULL DEFAULT 'enviada' CHECK (estado IN ('enviada', 'vendida', 'cancelada')),
  total REAL NOT NULL DEFAULT 0,
  vigente_hasta TEXT NOT NULL,
  creado TEXT NOT NULL,
  vendida_por INTEGER,
  vendida_fecha TEXT,
  vendida_folio INTEGER,
  cancelada_por INTEGER,
  cancelada_fecha TEXT
);
CREATE INDEX IF NOT EXISTS idx_cotizaciones_destino ON cotizaciones(destino_sucursal_id, estado);

CREATE TABLE IF NOT EXISTS cotizacion_detalle (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cotizacion_id INTEGER NOT NULL REFERENCES cotizaciones(id) ON DELETE CASCADE,
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  codigo_barras TEXT,
  descripcion TEXT NOT NULL,
  cantidad REAL NOT NULL,
  precio_unitario REAL NOT NULL,
  precio_lista REAL NOT NULL DEFAULT 0,
  importe REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_cotizacion_detalle ON cotizacion_detalle(cotizacion_id);

-- Cotizaciones que se apartaron para una venta que no se hizo o que se canceló, mientras se dejan otra vez
-- por cobrar (sin internet se hace en cuanto vuelve; ver src/cotizaciones.js)
CREATE TABLE IF NOT EXISTS cotizaciones_por_soltar (
  cotizacion_id INTEGER NOT NULL,
  marca TEXT NOT NULL,
  PRIMARY KEY (cotizacion_id, marca)
);

-- Apoyos que se están enviando, recibiendo o cancelando en la central. Si se corta el internet a la mitad, aquí queda
-- lo que falta y se termina al volver la conexión (ver src/estado-apoyo.js)
CREATE TABLE IF NOT EXISTS apoyos_a_medias (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  apoyo_id INTEGER NOT NULL,
  operacion TEXT NOT NULL,
  etapa TEXT NOT NULL,
  marca TEXT NOT NULL,
  leido TEXT NOT NULL,
  datos TEXT NOT NULL,
  creado TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- Altas (sucursal, usuario, producto, cotización, pedido, apoyo) que se mandaron a la central y no se supo si
-- entraron: al repetirlas se busca primero la anterior (ver src/altas.js)
CREATE TABLE IF NOT EXISTS altas_en_duda (
  tabla TEXT NOT NULL,
  clave TEXT NOT NULL,
  marca TEXT NOT NULL,
  creado TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- Lo que mandan los celulares por esta computadora: con su clave se sabe si ya se hizo (ver src/operaciones.js)
CREATE TABLE IF NOT EXISTS operaciones_celular (
  clave TEXT PRIMARY KEY,
  estado TEXT NOT NULL,
  respuesta TEXT,
  creado TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- Cobros, devoluciones y cancelaciones que se están guardando. Si se va la luz (o se cierra el programa) a la mitad, al
-- abrirlo otra vez se deshacen como si no hubieran pasado (ver src/a-medias.js)
CREATE TABLE IF NOT EXISTS ventas_en_curso (
  clave TEXT PRIMARY KEY,
  tipo TEXT NOT NULL,
  venta_id INTEGER NOT NULL,
  creado TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- Lo que esas operaciones ya le mandaron a la central, para saber qué regresar (ver src/inventario.js).
-- intento: se mandó y no se sabe si entró; resultado: la central contestó que sí entró; reverso: ya se estaba
-- regresando (porque la operación falló) y no se sabe si el regreso entró.
CREATE TABLE IF NOT EXISTS inventario_en_curso (
  operacion TEXT NOT NULL,
  producto_id INTEGER NOT NULL,
  sucursal_id INTEGER NOT NULL,
  usuario_id INTEGER,
  intento TEXT,
  resultado TEXT,
  reverso TEXT,
  PRIMARY KEY (operacion, producto_id, sucursal_id)
);

-- Registro de cambios (precios, altas, usuarios, cancelaciones, cortes, salidas de efectivo...).
-- Con Supabase se sube a la central para que lo vea el jefe; "subido" marca lo que ya llegó.
CREATE TABLE IF NOT EXISTS bitacora (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  clave TEXT NOT NULL UNIQUE,
  fecha TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  sucursal_id INTEGER,
  usuario_id INTEGER,
  tipo TEXT NOT NULL,
  descripcion TEXT NOT NULL DEFAULT '',
  detalle TEXT,
  alerta INTEGER NOT NULL DEFAULT 0,
  subido INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_bitacora_fecha ON bitacora(fecha);
CREATE INDEX IF NOT EXISTS idx_bitacora_subir ON bitacora(subido, id);
`);

// Reconstruir la tabla ventas si fue creada con el CHECK viejo de formas de pago
// (SQLite no permite modificar un CHECK con ALTER TABLE). Va antes de agregar columnas
// nuevas para que la reconstrucción no las borre.
const defVentas = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ventas'")
  .get().sql;
if (!defVentas.includes('mixto')) {
  db.pragma('foreign_keys = OFF');
  db.exec(`
    BEGIN;
    CREATE TABLE ventas_nueva (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      folio INTEGER NOT NULL,
      sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
      usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
      cliente_id INTEGER REFERENCES clientes(id),
      forma_pago TEXT NOT NULL CHECK (forma_pago IN ('efectivo', 'tarjeta', 'credito', 'dolar', 'mixto')),
      total REAL NOT NULL,
      pago REAL NOT NULL DEFAULT 0,
      cambio REAL NOT NULL DEFAULT 0,
      pago_usd REAL,
      tipo_cambio REAL,
      pago_efectivo REAL,
      pago_tarjeta REAL,
      nota TEXT DEFAULT '',
      corte_id INTEGER,
      fecha TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );
    INSERT INTO ventas_nueva (id, folio, sucursal_id, usuario_id, cliente_id, forma_pago, total, pago, cambio, corte_id, fecha)
      SELECT id, folio, sucursal_id, usuario_id, cliente_id, forma_pago, total, pago, cambio, corte_id, fecha FROM ventas;
    DROP TABLE ventas;
    ALTER TABLE ventas_nueva RENAME TO ventas;
    CREATE INDEX IF NOT EXISTS idx_ventas_sucursal_fecha ON ventas(sucursal_id, fecha);
    COMMIT;
  `);
  db.pragma('foreign_keys = ON');
}

function columnasDe(tabla) {
  return db.prepare(`PRAGMA table_info(${tabla})`).all().map((c) => c.name);
}

// Agrega la columna si no existe; devuelve true cuando la acaba de crear
function agregarColumna(tabla, columna, definicion) {
  if (columnasDe(tabla).includes(columna)) return false;
  db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${columna} ${definicion}`);
  return true;
}

// Migraciones para bases de datos creadas antes de estas columnas
agregarColumna('clientes', 'notas', "TEXT DEFAULT ''");
// El RFC de cada farmacia, para su ticket (lo copia de la central)
agregarColumna('sucursales', 'rfc', "TEXT NOT NULL DEFAULT ''");
agregarColumna('clientes', 'credito_autorizado', 'INTEGER NOT NULL DEFAULT 0');
agregarColumna('sesiones', 'apertura_id', 'INTEGER REFERENCES aperturas_caja(id)');
// Cuándo se decidió seguir con un turno de otro día al que no se le hizo su corte
agregarColumna('aperturas_caja', 'continuado', 'TEXT');
agregarColumna('productos', 'es_comun', 'INTEGER NOT NULL DEFAULT 0');
// Venta suelta y por caja (el inventario va en piezas) y cócteles de inyecciones
agregarColumna('productos', 'piezas_caja', 'REAL');
agregarColumna('productos', 'precio_caja', 'REAL');
agregarColumna('productos', 'es_coctel', 'INTEGER NOT NULL DEFAULT 0');
agregarColumna('venta_detalle', 'coctel', "TEXT NOT NULL DEFAULT ''");
agregarColumna('venta_detalle', 'coctel_grupo', 'INTEGER');
agregarColumna('venta_detalle', 'cajas', 'REAL');
// Precio cambiado en la venta (doble clic en el precio): solo esa venta, nunca abajo del costo
agregarColumna('venta_detalle', 'precio_manual', 'INTEGER NOT NULL DEFAULT 0');
agregarColumna('venta_detalle', 'descuento', 'REAL NOT NULL DEFAULT 0'); // lo que se descontó (negativo si se subió)
agregarColumna('cortes', 'total_dolares', 'REAL NOT NULL DEFAULT 0');
agregarColumna('apoyos', 'cancelado_por', 'INTEGER REFERENCES usuarios(id)');
agregarColumna('apoyos', 'cancelado', 'TEXT');
agregarColumna('apoyos', 'motivo_cancelacion', "TEXT DEFAULT ''");
// A qué farmacia se le pide (vacío = a la central, como los pedidos de antes)
agregarColumna('pedidos', 'surtidor_id', 'INTEGER');

// Sesiones con vencimiento por inactividad
agregarColumna('sesiones', 'ultimo_uso', 'TEXT');

// Jefe: administrador de la central que además ve movimientos, cambios e inventario de todas las sucursales
agregarColumna('usuarios', 'jefe', 'INTEGER NOT NULL DEFAULT 0');

// Kardex: existencia que quedó después de cada movimiento
agregarColumna('movimientos_inventario', 'existencia_resultante', 'REAL');

// Inventario por subir a la central: a qué hora pasó (con la hora de la central) y, si el cambio se mandó y no
// se supo si entró, lo que hay que buscar allá antes de repetirlo (ver src/inventario.js)
agregarColumna('inventario_pendiente', 'momento', 'TEXT');
agregarColumna('inventario_pendiente', 'intento', 'TEXT');

// Si el renglón descontó inventario al venderse (para regresarlo igual al cancelar)
agregarColumna('venta_detalle', 'descuenta_inventario', 'INTEGER');
// Precio normal del producto al momento de la venta (para mostrar el ahorro por mayoreo)
agregarColumna('venta_detalle', 'precio_lista', 'REAL');
// 1 si el precio salió de una cotización (en el ticket dice "precio cotizado" y no "mayoreo")
agregarColumna('venta_detalle', 'cotizado', 'INTEGER NOT NULL DEFAULT 0');

// Cancelación de ventas (solo ventas que todavía no entran a un corte)
agregarColumna('ventas', 'cancelada', 'INTEGER NOT NULL DEFAULT 0');
agregarColumna('ventas', 'cancelada_por', 'INTEGER REFERENCES usuarios(id)');
agregarColumna('ventas', 'cancelada_fecha', 'TEXT');
agregarColumna('ventas', 'motivo_cancelacion', "TEXT DEFAULT ''");
// La cotización con la que se cobró ({ id, folio, marca }), para dejarla otra vez por cobrar si se cancela la venta
agregarColumna('ventas', 'cotizacion', 'TEXT');
// Cuántas veces se imprimió su ticket: el primero es el original y los demás dicen COPIA (vacío: es de antes de
// que se contara, y ya se le dio su ticket)
agregarColumna('ventas', 'impresiones', 'INTEGER');

// Devoluciones: se guardan como una venta en negativo del día en que se devolvió (devolucion_de = la venta), así
// el corte, los reportes y la cuenta del cliente la restan solos. Cada renglón dice de cuál renglón es.
agregarColumna('ventas', 'devolucion_de', 'INTEGER REFERENCES ventas(id)');
agregarColumna('venta_detalle', 'devuelve_detalle_id', 'INTEGER');

// Abonos: forma de pago, saldo antes/después (para el comprobante) y corte al que pertenecen
agregarColumna('abonos', 'forma_pago', "TEXT NOT NULL DEFAULT 'efectivo'");
agregarColumna('abonos', 'saldo_anterior', 'REAL');
agregarColumna('abonos', 'saldo_nuevo', 'REAL');
if (agregarColumna('abonos', 'corte_id', 'INTEGER REFERENCES cortes(id)')) {
  // Antes los abonos se ligaban al corte por fecha: se asigna cada abono al primer corte posterior
  db.exec(`UPDATE abonos SET corte_id = (
             SELECT c.id FROM cortes c
             WHERE c.sucursal_id = abonos.sucursal_id AND c.fecha >= abonos.fecha
             ORDER BY c.fecha, c.id LIMIT 1)
           WHERE corte_id IS NULL`);
}

// Un abono equivocado lo cancela un administrador: ya no cuenta, pero se ve en la cuenta del cliente
agregarColumna('abonos', 'cancelado', 'INTEGER NOT NULL DEFAULT 0');
agregarColumna('abonos', 'cancelado_por', 'INTEGER REFERENCES usuarios(id)');
agregarColumna('abonos', 'cancelado_fecha', 'TEXT');
agregarColumna('abonos', 'motivo_cancelacion', "TEXT DEFAULT ''");

// Corte de caja completo: efectivo contado contra esperado, dólares, entradas/salidas y cancelaciones
agregarColumna('cortes', 'total_abonos', 'REAL NOT NULL DEFAULT 0');
agregarColumna('cortes', 'abonos_tarjeta', 'REAL NOT NULL DEFAULT 0');
agregarColumna('cortes', 'total_usd', 'REAL NOT NULL DEFAULT 0');
agregarColumna('cortes', 'cambio_dolares', 'REAL NOT NULL DEFAULT 0');
agregarColumna('cortes', 'entradas_efectivo', 'REAL NOT NULL DEFAULT 0');
agregarColumna('cortes', 'salidas_efectivo', 'REAL NOT NULL DEFAULT 0');
agregarColumna('cortes', 'efectivo_esperado', 'REAL NOT NULL DEFAULT 0');
agregarColumna('cortes', 'usd_contado', 'REAL NOT NULL DEFAULT 0');
agregarColumna('cortes', 'num_canceladas', 'INTEGER NOT NULL DEFAULT 0');
agregarColumna('cortes', 'total_canceladas', 'REAL NOT NULL DEFAULT 0');
agregarColumna('cortes', 'tipo_cambio', 'REAL NOT NULL DEFAULT 0');
agregarColumna('cortes', 'nota', "TEXT DEFAULT ''");
agregarColumna('cortes', 'num_devoluciones', 'INTEGER NOT NULL DEFAULT 0');
agregarColumna('cortes', 'total_devoluciones', 'REAL NOT NULL DEFAULT 0');
agregarColumna('cortes', 'devoluciones_efectivo', 'REAL NOT NULL DEFAULT 0');

// Ventas en la central: "subir" = 1 cuando falta subirlo (o volver a subirlo porque cambió), 2 mientras
// se sube. Lo que ya existía antes de esta versión no se sube (eran ventas de prueba).
for (const tabla of ['ventas', 'cortes', 'abonos', 'clientes']) {
  if (agregarColumna(tabla, 'subir', 'INTEGER NOT NULL DEFAULT 1')) db.prepare(`UPDATE ${tabla} SET subir = 0`).run();
}
agregarColumna('ventas', 'central_id', 'INTEGER');
// La clave con la que la caja mandó el cobro: al volver a abrir el programa se sabe qué tickets ya se cobraron
agregarColumna('ventas', 'operacion', 'TEXT');
// Qué se estaba haciendo con cada clave, para resolver al arrancar lo que se quedó a medias
agregarColumna('operaciones_celular', 'ruta', 'TEXT');
// La cotización que aparta un cobro mientras se guarda: solo se suelta si ese cobro se queda a medias
agregarColumna('cotizaciones_por_soltar', 'en_curso', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`
CREATE INDEX IF NOT EXISTS idx_ventas_operacion ON ventas(operacion) WHERE operacion IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ventas_subir ON ventas(subir);
CREATE TRIGGER IF NOT EXISTS subir_venta_cambio AFTER UPDATE OF cancelada, corte_id ON ventas
BEGIN UPDATE ventas SET subir = 1 WHERE id = NEW.id; END;
CREATE TRIGGER IF NOT EXISTS subir_cliente_por_venta AFTER INSERT ON ventas WHEN NEW.cliente_id IS NOT NULL
BEGIN UPDATE clientes SET subir = 1 WHERE id = NEW.cliente_id; END;
CREATE TRIGGER IF NOT EXISTS subir_cliente_por_cancelacion AFTER UPDATE OF cancelada ON ventas WHEN NEW.cliente_id IS NOT NULL
BEGIN UPDATE clientes SET subir = 1 WHERE id = NEW.cliente_id; END;
CREATE TRIGGER IF NOT EXISTS subir_cliente_por_abono AFTER INSERT ON abonos
BEGIN UPDATE clientes SET subir = 1 WHERE id = NEW.cliente_id; END;
CREATE TRIGGER IF NOT EXISTS subir_abono_cambio AFTER UPDATE OF corte_id ON abonos
BEGIN UPDATE abonos SET subir = 1 WHERE id = NEW.id; END;
CREATE TRIGGER IF NOT EXISTS subir_abono_cancelado AFTER UPDATE OF cancelado ON abonos
BEGIN UPDATE abonos SET subir = 1 WHERE id = NEW.id; UPDATE clientes SET subir = 1 WHERE id = NEW.cliente_id; END;
CREATE INDEX IF NOT EXISTS idx_ventas_devolucion ON ventas(devolucion_de) WHERE devolucion_de IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS subir_cliente_cambio AFTER UPDATE OF nombre, telefono, limite_credito, credito_autorizado, notas, activo ON clientes
BEGIN UPDATE clientes SET subir = 1 WHERE id = NEW.id; END;
`);

// Préstamos de medicamento a otras farmacias (dadas de alta como clientes): lo prestado sale del
// inventario; lo que regresan vuelve a entrar; lo que pagan se cobra en la caja sin volver a sacarlo
db.exec(`
CREATE TABLE IF NOT EXISTS prestamos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folio INTEGER NOT NULL,
  sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  fecha TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  nota TEXT NOT NULL DEFAULT '',
  subir INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS prestamo_detalle (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  prestamo_id INTEGER NOT NULL REFERENCES prestamos(id) ON DELETE CASCADE,
  producto_id INTEGER NOT NULL,
  descripcion TEXT NOT NULL,
  cantidad REAL NOT NULL,
  devuelto REAL NOT NULL DEFAULT 0,
  cobrado REAL NOT NULL DEFAULT 0,
  costo REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS prestamo_movimientos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  prestamo_id INTEGER NOT NULL REFERENCES prestamos(id) ON DELETE CASCADE,
  detalle_id INTEGER NOT NULL REFERENCES prestamo_detalle(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL CHECK (tipo IN ('devolucion', 'cobro')),
  cantidad REAL NOT NULL,
  venta_id INTEGER,
  usuario_id INTEGER NOT NULL,
  fecha TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  anulado INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_prestamos_cliente ON prestamos(cliente_id);
CREATE INDEX IF NOT EXISTS idx_prestamos_subir ON prestamos(subir);
CREATE INDEX IF NOT EXISTS idx_prestamo_detalle ON prestamo_detalle(prestamo_id);
`);
agregarColumna('venta_detalle', 'prestamo_detalle_id', 'INTEGER');

// Gastos de la farmacia (luz, agua, sueldos…): los anota cualquier cajero, se suben solos a la central para la
// estadística del jefe. Lo que se paga con dinero de la caja también es una salida de efectivo del corte.
db.exec(`
CREATE TABLE IF NOT EXISTS gastos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sucursal_id INTEGER NOT NULL REFERENCES sucursales(id),
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  fecha TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  descripcion TEXT NOT NULL,
  monto REAL NOT NULL CHECK (monto > 0),
  forma_pago TEXT NOT NULL DEFAULT 'aparte' CHECK (forma_pago IN ('caja', 'aparte')),
  movimiento_caja_id INTEGER REFERENCES movimientos_caja(id),
  cancelado INTEGER NOT NULL DEFAULT 0,
  cancelado_por INTEGER REFERENCES usuarios(id),
  cancelado_fecha TEXT,
  motivo_cancelacion TEXT NOT NULL DEFAULT '',
  creado TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  subir INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_gastos_sucursal_fecha ON gastos(sucursal_id, fecha);
CREATE INDEX IF NOT EXISTS idx_gastos_subir ON gastos(subir);
`);

// Apoyos y pedidos descargados antes con fechas de la central en UTC ('2026-09-12T18:26:55+00:00'):
// se pasan a hora local 'AAAA-MM-DD HH:MM:SS' como el resto del sistema
for (const [tabla, columnas] of [
  ['apoyos', ['creado', 'enviado', 'recibido', 'cancelado']],
  ['pedidos', ['creado', 'enviado']],
]) {
  for (const columna of columnas) {
    db.prepare(
      `UPDATE ${tabla} SET ${columna} = COALESCE(datetime(${columna}, 'localtime'), ${columna})
       WHERE ${columna} LIKE '____-__-__T%'`
    ).run();
  }
}

for (const indice of [
  'CREATE INDEX IF NOT EXISTS idx_movimientos_producto ON movimientos_inventario(producto_id, sucursal_id, id)',
  'CREATE INDEX IF NOT EXISTS idx_venta_detalle_venta ON venta_detalle(venta_id)',
  'CREATE INDEX IF NOT EXISTS idx_ventas_cliente ON ventas(cliente_id, forma_pago)',
  'CREATE INDEX IF NOT EXISTS idx_ventas_corte ON ventas(sucursal_id, corte_id)',
  'CREATE INDEX IF NOT EXISTS idx_abonos_cliente ON abonos(cliente_id)',
  'CREATE INDEX IF NOT EXISTS idx_abonos_corte ON abonos(sucursal_id, corte_id)',
  'CREATE INDEX IF NOT EXISTS idx_sesiones_usuario ON sesiones(usuario_id)',
]) {
  db.exec(indice);
}

// Las bases locales antiguas podían guardar la sucursal directamente en productos.
// Conserva esa asignación como una fila de inventario antes de dejar de usarla.
const columnasProducto = db.prepare('PRAGMA table_info(productos)').all().map((columna) => columna.name);
if (columnasProducto.includes('sucursal_id')) {
  db.prepare("INSERT OR REPLACE INTO sync_config (clave, valor) VALUES ('aplicando', '1')").run();
  try {
    db.prepare(
      `INSERT INTO inventario (producto_id, sucursal_id, existencia, minimo)
       SELECT id, sucursal_id, 0, 0 FROM productos
       WHERE sucursal_id IS NOT NULL
       ON CONFLICT(producto_id, sucursal_id) DO NOTHING`
    ).run();
  } finally {
    db.prepare("DELETE FROM sync_config WHERE clave = 'aplicando'").run();
  }
}

// Estos triggers pertenecen al sincronizador SQLite anterior y generan claves
// invalidas o duplicadas al reflejar datos desde Supabase.
for (const trigger of [
  'sync_inventario_alta',
  'sync_inventario_cambio',
  'sync_producto_alta',
  'sync_producto_cambio',
  'sync_sucursal_alta',
  'sync_sucursal_cambio',
]) {
  db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
}

// El "Artículo común" (algo que se vende sin estar en el catálogo) vive solo en esta
// computadora con el id reservado 0, para que nunca choque con los ids de la central.
function asegurarArticuloComun() {
  db.transaction(() => {
    const existe = db.prepare('SELECT id FROM productos WHERE id = 0').get();
    if (existe) {
      db.prepare(
        `UPDATE productos SET codigo_barras = NULL, descripcion = 'Artículo común', usa_inventario = 0,
           es_comun = 1, activo = 1 WHERE id = 0`
      ).run();
    } else {
      db.prepare(
        `INSERT INTO productos (id, codigo_barras, descripcion, departamento, precio_costo, precio_venta,
           usa_inventario, es_comun, activo)
         VALUES (0, NULL, 'Artículo común', '', 0, 0, 0, 1, 1)`
      ).run();
    }
    // Ventas de artículos comunes colgadas de un producto genérico anterior
    const anteriores = db
      .prepare(
        `SELECT id FROM productos
         WHERE id <> 0 AND es_comun = 1 AND codigo_barras IS NULL AND descripcion = 'Artículo común'`
      )
      .all();
    for (const anterior of anteriores) {
      db.prepare('UPDATE venta_detalle SET producto_id = 0 WHERE producto_id = ?').run(anterior.id);
      db.prepare('UPDATE productos SET activo = 0 WHERE id = ?').run(anterior.id);
    }
    // Ningún producto del catálogo es "común": esa marca llegó por error con los productos de ejemplo
    db.prepare('UPDATE productos SET es_comun = 0 WHERE id <> 0 AND es_comun = 1').run();
  })();
}

asegurarArticuloComun();

function seed() {
  const haySucursales = db.prepare('SELECT COUNT(*) AS n FROM sucursales').get().n;
  if (haySucursales > 0) return;

  const insSucursal = db.prepare(
    'INSERT INTO sucursales (nombre, es_central) VALUES (?, ?)'
  );
  const central = insSucursal.run('Farmacia Central', 1).lastInsertRowid;
  insSucursal.run('Farmacia Sucursal 2', 0);
  insSucursal.run('Farmacia Sucursal 3', 0);

  db.prepare(
    'INSERT INTO usuarios (nombre, usuario, password_hash, rol, sucursal_id) VALUES (?, ?, ?, ?, ?)'
  ).run('Administrador', 'admin', hashPassword('admin'), 'admin', central);
}

seed();

module.exports = db;
