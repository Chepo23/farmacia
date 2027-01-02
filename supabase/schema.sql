-- ========================================================
-- Supabase / PostgreSQL schema para la farmacia central
-- ========================================================
-- Este esquema reemplaza la base local como autoridad del inventario
-- compartido entre sucursales.

create extension if not exists pgcrypto;

create table if not exists public.sucursales (
  id bigserial primary key,
  nombre text not null,
  direccion text default '',
  telefono text default '',
  rfc text not null default '',
  es_central boolean not null default false,
  activa boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- El RFC de cada farmacia, para su ticket (noviembre 2026)
alter table public.sucursales add column if not exists rfc text not null default '';

create table if not exists public.productos (
  id bigserial primary key,
  codigo_barras text unique,
  descripcion text not null,
  departamento text default '',
  precio_costo numeric(12,2) not null default 0,
  precio_venta numeric(12,2) not null default 0,
  precio_mayoreo numeric(12,2),
  cantidad_mayoreo numeric(12,2),
  usa_inventario boolean not null default true,
  es_comun boolean not null default false,
  activo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.inventario (
  id bigserial primary key,
  producto_id bigint not null references public.productos(id) on delete cascade,
  sucursal_id bigint not null references public.sucursales(id) on delete cascade,
  existencia numeric(12,2) not null default 0,
  minimo numeric(12,2) not null default 0,
  updated_at timestamptz not null default now(),
  unique (producto_id, sucursal_id)
);

create table if not exists public.movimientos_inventario (
  id bigserial primary key,
  producto_id bigint not null references public.productos(id) on delete cascade,
  sucursal_id bigint not null references public.sucursales(id) on delete cascade,
  tipo text not null check (tipo in ('entrada', 'salida', 'ajuste', 'venta')),
  cantidad numeric(12,2) not null,
  usuario_id bigint,
  nota text default '',
  fecha timestamptz not null default now()
);

create table if not exists public.pedidos (
  id bigserial primary key,
  folio integer not null,
  sucursal_id bigint not null references public.sucursales(id),
  estado text not null default 'borrador' check (estado in ('borrador', 'enviado', 'surtido', 'cancelado')),
  nota text default '',
  creado_por bigint,
  creado timestamptz not null default now(),
  enviado_por bigint,
  enviado timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.pedido_detalle (
  id bigserial primary key,
  pedido_id bigint not null references public.pedidos(id) on delete cascade,
  producto_id bigint not null references public.productos(id) on delete cascade,
  codigo_barras text,
  descripcion text not null,
  cantidad numeric(12,2) not null,
  cantidad_surtida numeric(12,2) not null default 0,
  unique (pedido_id, producto_id)
);

create table if not exists public.apoyos (
  id bigserial primary key,
  folio integer not null,
  origen_id bigint not null references public.sucursales(id),
  destino_id bigint not null references public.sucursales(id),
  pedido_id bigint references public.pedidos(id),
  estado text not null default 'borrador' check (estado in ('borrador', 'enviado', 'recibido', 'cancelado')),
  nota text default '',
  creado_por bigint,
  creado timestamptz not null default now(),
  enviado_por bigint,
  enviado timestamptz,
  recibido_por bigint,
  recibido timestamptz,
  cancelado_por bigint,
  cancelado timestamptz,
  motivo_cancelacion text default '',
  updated_at timestamptz not null default now()
);

create table if not exists public.apoyo_detalle (
  id bigserial primary key,
  apoyo_id bigint not null references public.apoyos(id) on delete cascade,
  producto_id bigint not null references public.productos(id) on delete cascade,
  codigo_barras text,
  descripcion text not null,
  cantidad numeric(12,2) not null,
  cantidad_recibida numeric(12,2),
  precio_costo numeric(12,2) not null default 0,
  precio_venta numeric(12,2) not null default 0,
  precio_mayoreo numeric(12,2),
  importe numeric(12,2) not null default 0,
  unique (apoyo_id, producto_id)
);

create index if not exists idx_productos_descripcion on public.productos (descripcion);
create index if not exists idx_inventario_sucursal on public.inventario (sucursal_id, producto_id);

create table if not exists public.departamentos (
  id bigserial primary key,
  nombre text not null unique,
  activo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_departamentos_activo_nombre
  on public.departamentos (activo, nombre);

-- Tabla central de usuarios alineada con el esquema real: solo sincronizamos
-- los campos que de verdad existen en Supabase para evitar errores de esquema.
create table if not exists public.usuarios_central (
  id bigserial primary key,
  nombre text not null,
  usuario text not null unique,
  password_hash text not null,
  rol text not null default 'admin' check (rol in ('admin', 'cajero')),
  sucursal_id bigint not null references public.sucursales(id),
  activo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.usuarios_central
  add column if not exists password_hash text;
alter table public.usuarios_central
  add column if not exists sucursal_id bigint references public.sucursales(id);
alter table public.usuarios_central
  add column if not exists updated_at timestamptz not null default now();

-- Sucursal central inicial: solo si la base está vacía (antes se duplicaba cada vez que se ejecutaba)
insert into public.sucursales (nombre, direccion, telefono, es_central, activa)
select 'Central', 'Oficina central', '', true, true
where not exists (select 1 from public.sucursales);

-- Migracion de productos por sucursal a inventario por sucursal.
-- Ejecutar antes de eliminar la columna legacy si ya existia en Supabase.
alter table public.productos
  add column if not exists sucursal_id bigint references public.sucursales(id);

insert into public.inventario (producto_id, sucursal_id, existencia, minimo)
select id, sucursal_id, 0, 0
from public.productos
where sucursal_id is not null
on conflict (producto_id, sucursal_id) do nothing;

drop index if exists public.idx_productos_sucursal;
alter table public.productos drop column if exists sucursal_id;

-- Venta suelta y por caja: el inventario va en piezas; la caja trae piezas_caja y tiene su precio.
-- Cóctel de inyecciones (es_coctel): sin inventario; su precio se cobra por las ampolletas que se usaron.
alter table public.productos add column if not exists piezas_caja numeric(12,3);
alter table public.productos add column if not exists precio_caja numeric(12,2);
alter table public.productos add column if not exists es_coctel boolean not null default false;

-- ========================================================
-- Inventario unificado (octubre 2026). Se puede ejecutar varias veces.
-- ========================================================

-- Kardex: existencia que quedó después de cada movimiento
-- (la app funciona sin esta columna, pero con ella el historial muestra el saldo)
alter table public.movimientos_inventario
  add column if not exists existencia_resultante numeric(12,2);
create index if not exists idx_movimientos_producto
  on public.movimientos_inventario (producto_id, sucursal_id, id);

-- Los productos de ejemplo se sembraron marcados como "artículo común" por error.
-- El artículo común solo existe en cada computadora; en la central ningún producto lo es.
update public.productos set es_comun = false where es_comun = true;

-- Versiones anteriores subían apoyos y pedidos con el id de cada computadora, así que los
-- contadores de ids quedaron atrás. Esto los pone al día (la app también lo resuelve sola).
select setval(pg_get_serial_sequence('public.pedidos', 'id'), coalesce((select max(id) from public.pedidos), 0) + 1, false);
select setval(pg_get_serial_sequence('public.pedido_detalle', 'id'), coalesce((select max(id) from public.pedido_detalle), 0) + 1, false);
select setval(pg_get_serial_sequence('public.apoyos', 'id'), coalesce((select max(id) from public.apoyos), 0) + 1, false);
select setval(pg_get_serial_sequence('public.apoyo_detalle', 'id'), coalesce((select max(id) from public.apoyo_detalle), 0) + 1, false);

-- ========================================================
-- App del celular (vinculación por código y sesiones de larga duración)
-- Solo las usa la función "movil" con la llave secreta; los celulares nunca leen estas tablas.
-- ========================================================
create table if not exists public.vinculos_movil (
  id bigserial primary key,
  codigo_hash text not null unique,          -- SHA-256 del código; el código nunca se guarda
  usuario_id bigint not null references public.usuarios_central(id) on delete cascade,
  creado_por bigint,
  expira timestamptz not null,
  usado timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.sesiones_movil (
  id bigserial primary key,
  token_hash text not null unique,           -- SHA-256 del token que guarda el celular
  usuario_id bigint not null references public.usuarios_central(id) on delete cascade,
  dispositivo text not null default '',
  creada timestamptz not null default now(),
  ultimo_uso timestamptz not null default now(),
  revocada timestamptz
);
create index if not exists idx_sesiones_movil_usuario on public.sesiones_movil (usuario_id);

-- ========================================================
-- Cotizaciones (octubre 2026): el administrador de la central las arma desde el celular y las
-- manda a una sucursal (o a un usuario de esa sucursal) para que ahí se cobre la venta.
-- El precio cotizado se respeta hasta "vigente_hasta" (7 días).
-- ========================================================
create table if not exists public.cotizaciones (
  id bigserial primary key,
  folio bigint not null unique,
  creado_por bigint not null references public.usuarios_central(id),
  origen_sucursal_id bigint not null references public.sucursales(id),
  destino_sucursal_id bigint not null references public.sucursales(id),
  destino_usuario_id bigint references public.usuarios_central(id),
  cliente text not null default '',
  nota text not null default '',
  estado text not null default 'enviada' check (estado in ('enviada', 'vendida', 'cancelada')),
  total numeric(12,2) not null default 0,
  vigente_hasta timestamptz not null,
  creado timestamptz not null default now(),
  vendida_por bigint,
  vendida_fecha timestamptz,
  vendida_folio bigint,
  cancelada_por bigint,
  cancelada_fecha timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists idx_cotizaciones_destino on public.cotizaciones (destino_sucursal_id, estado);

create table if not exists public.cotizacion_detalle (
  id bigserial primary key,
  cotizacion_id bigint not null references public.cotizaciones(id) on delete cascade,
  producto_id bigint not null references public.productos(id),
  codigo_barras text,
  descripcion text not null,
  cantidad numeric(12,2) not null,
  precio_unitario numeric(12,2) not null,
  precio_lista numeric(12,2) not null default 0,
  importe numeric(12,2) not null default 0
);
create index if not exists idx_cotizacion_detalle on public.cotizacion_detalle (cotizacion_id);

-- ========================================================
-- Jefe, registro de cambios e inventario del día (noviembre 2026)
-- ========================================================
-- Jefe: administrador de la central que además ve los movimientos, los cambios y el inventario de
-- todas las sucursales, y autoriza las diferencias del inventario del día. Una cuenta por persona.
alter table public.usuarios_central
  add column if not exists jefe boolean not null default false;

-- Registro de cambios: quién cambió qué y cuándo (precios, altas, usuarios, cancelaciones, cortes,
-- salidas de efectivo, apoyos, conteos). Lo escriben las computadoras y la función del celular;
-- solo los jefes lo ven. "clave" la pone quien registra, así un reintento no lo duplica.
create table if not exists public.bitacora (
  id bigserial primary key,
  clave text not null unique,
  fecha timestamptz not null default now(),
  sucursal_id bigint,
  usuario_id bigint,
  tipo text not null,
  descripcion text not null default '',
  detalle jsonb,
  alerta boolean not null default false,
  origen text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists idx_bitacora_fecha on public.bitacora (fecha desc);
create index if not exists idx_bitacora_sucursal on public.bitacora (sucursal_id, fecha desc);

-- Inventario: cada farmacia cuenta una vez por semana (de lunes a domingo, el día que pueda) los productos
-- de su lista (la arma el jefe), con el celular y sin ver lo que dice el sistema; al terminar, la existencia
-- queda en lo que se contó (turno 'semana', fecha = el lunes de esa semana). Aparte, el jefe puede empezar un
-- inventario completo (turno 'completo': todo o un departamento) que queda abierto hasta que se termina.
-- 'dia', 'manana' y 'tarde' son de antes (la lista automática y los dos turnos al día).
create table if not exists public.conteos (
  id bigserial primary key,
  sucursal_id bigint not null references public.sucursales(id),
  fecha date not null,
  turno text not null default 'dia' check (turno in ('dia', 'manana', 'tarde', 'completo', 'semana')),
  departamento text not null default '',
  estado text not null default 'abierto' check (estado in ('abierto', 'por_autorizar', 'cerrado', 'cancelado')),
  productos integer not null default 0,
  contados integer not null default 0,
  sin_diferencia integer not null default 0,
  nota text not null default '',
  creado timestamptz not null default now(),
  terminado timestamptz,
  terminado_por bigint,
  cerrado timestamptz,
  cerrado_por bigint,
  updated_at timestamptz not null default now()
);
-- Centrales que ya tenían la tabla (antes había un solo conteo al día por sucursal)
alter table public.conteos add column if not exists turno text not null default 'dia';
alter table public.conteos add column if not exists departamento text not null default '';
-- Las centrales de antes no aceptaban el inventario de la semana: la regla se vuelve a poner con 'semana'
alter table public.conteos drop constraint if exists conteos_turno_check;
alter table public.conteos add constraint conteos_turno_check check (turno in ('dia', 'manana', 'tarde', 'completo', 'semana'));
alter table public.conteos drop constraint if exists conteos_sucursal_id_fecha_key;
-- Un inventario por semana en cada sucursal (y uno por turno en los de antes); inventarios completos, los que hagan falta
drop index if exists public.conteos_turno_unico;
create unique index conteos_turno_unico on public.conteos (sucursal_id, fecha, turno) where turno in ('dia', 'manana', 'tarde', 'semana');
create index if not exists idx_conteos_estado on public.conteos (estado, fecha);
create index if not exists idx_conteos_turno on public.conteos (sucursal_id, turno, estado);

create table if not exists public.conteo_detalle (
  id bigserial primary key,
  conteo_id bigint not null references public.conteos(id) on delete cascade,
  sucursal_id bigint not null references public.sucursales(id),
  producto_id bigint not null references public.productos(id) on delete cascade,
  codigo_barras text,
  descripcion text not null,
  departamento text not null default '',
  orden integer not null default 0,
  razon text not null default '',
  costo numeric(12,2) not null default 0,
  existencia_sistema numeric(12,2),
  primer_conteo numeric(12,2),
  contado numeric(12,2),
  diferencia numeric(12,2),
  reconteos integer not null default 0,
  motivo text not null default '',
  contado_por bigint,
  contado_fecha timestamptz,
  decision text not null default 'pendiente' check (decision in ('pendiente', 'cuadra', 'aprobado', 'rechazado', 'no_contado')),
  decidido_por bigint,
  decidido timestamptz,
  unique (conteo_id, producto_id)
);
create index if not exists idx_conteo_detalle_conteo on public.conteo_detalle (conteo_id, orden);
-- Lo que se vende suelto de una caja se cuenta en piezas: el renglón recuerda cuántas trae la caja
alter table public.conteo_detalle add column if not exists piezas_caja numeric(12,3);

-- Cuándo se contó por última vez cada producto en cada sucursal
create table if not exists public.conteo_ultimos (
  sucursal_id bigint not null references public.sucursales(id) on delete cascade,
  producto_id bigint not null references public.productos(id) on delete cascade,
  contado timestamptz not null,
  diferencia numeric(12,2) not null default 0,
  primary key (sucursal_id, producto_id)
);

-- Ya no se usa: hora_tarde era la hora en que empezaba el turno de la tarde cuando se contaba dos veces al
-- día, y productos_por_dia era de la lista automática anterior. Se deja para no perder lo que tenía.
create table if not exists public.conteo_config (
  sucursal_id bigint primary key references public.sucursales(id) on delete cascade,
  productos_por_dia integer not null default 40 check (productos_por_dia between 5 and 500),
  hora_tarde text not null default '14:00',
  updated_at timestamptz not null default now()
);
alter table public.conteo_config add column if not exists hora_tarde text not null default '14:00';

-- La lista del inventario de cada farmacia: los productos que se cuentan cada semana (la arma el jefe)
create table if not exists public.conteo_lista (
  sucursal_id bigint not null references public.sucursales(id) on delete cascade,
  producto_id bigint not null references public.productos(id) on delete cascade,
  agregado_por bigint,
  agregado timestamptz not null default now(),
  primary key (sucursal_id, producto_id)
);

-- Lo que vendió cada farmacia por semana ANTES de usar el sistema (sale de su Eleventa, con
-- scripts/arrancar-con-eleventa.js): salidas menos devoluciones, sin apoyos ni mermas. Junto con lo que
-- se vende en el sistema (venta_detalle) da la historia para recomendar cuánto pedir.
-- "semana" = el lunes de esa semana.
create table if not exists public.demanda_historica (
  sucursal_id bigint not null references public.sucursales(id) on delete cascade,
  producto_id bigint not null references public.productos(id) on delete cascade,
  semana date not null,
  piezas numeric(12,3) not null,
  origen text not null default 'eleventa',
  primary key (sucursal_id, producto_id, semana)
);
create index if not exists idx_demanda_historica_semana on public.demanda_historica (semana);

-- Lo que necesita el apartado de Recomendaciones del jefe, en una sola consulta
-- (supabase/functions/movil/recomendaciones.mjs): lo vendido por semana desde p_desde (un lunes: el
-- historial de Eleventa más las ventas del sistema que no se cancelaron, con la semana en la hora de las
-- farmacias), la existencia y el mínimo de cada farmacia y los productos con inventario. Va en columnas
-- (una lista por dato) para que pese poco; "semana" es el número de semana contado desde p_desde. Una
-- semana puede venir dos veces (Eleventa y el sistema): se suman. Con p_producto, solo ese producto.
create or replace function public.recomendaciones_datos(p_desde date, p_zona text default 'America/Hermosillo', p_producto bigint default null)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with semanas as (
    select h.producto_id, h.sucursal_id, (h.semana - p_desde) / 7 as semana, h.piezas::float8 as piezas
    from public.demanda_historica h
    where h.semana >= p_desde and (p_producto is null or h.producto_id = p_producto)
    union all
    select d.producto_id, d.sucursal_id, ((date_trunc('week', d.fecha at time zone p_zona))::date - p_desde) / 7, sum(d.cantidad)::float8
    from public.venta_detalle d
    join public.ventas v on v.id = d.venta_id
    where d.fecha >= (p_desde::timestamp at time zone p_zona)
      and not v.cancelada and d.producto_id is not null and d.producto_id <> 0
      and (p_producto is null or d.producto_id = p_producto)
    group by 1, 2, 3
  ), existencias as (
    select i.producto_id, i.sucursal_id, i.existencia::float8 as existencia, i.minimo::float8 as minimo
    from public.inventario i
    where (i.existencia <> 0 or i.minimo > 0) and (p_producto is null or i.producto_id = p_producto)
  ), productos as (
    select p.id, p.descripcion, coalesce(p.departamento, '') as departamento, p.precio_costo::float8 as costo, p.precio_venta::float8 as venta
    from public.productos p
    where p.activo and p.usa_inventario and p.id <> 0 and (p_producto is null or p.id = p_producto)
  )
  select jsonb_build_object(
    'desde', p_desde,
    'semanas', (select jsonb_build_object('producto', coalesce(array_agg(producto_id), '{}'), 'sucursal', coalesce(array_agg(sucursal_id), '{}'),
      'semana', coalesce(array_agg(semana), '{}'), 'piezas', coalesce(array_agg(piezas), '{}')) from semanas where piezas > 0),
    'existencias', (select jsonb_build_object('producto', coalesce(array_agg(producto_id), '{}'), 'sucursal', coalesce(array_agg(sucursal_id), '{}'),
      'existencia', coalesce(array_agg(existencia), '{}'), 'minimo', coalesce(array_agg(minimo), '{}')) from existencias),
    'productos', (select jsonb_build_object('id', coalesce(array_agg(id), '{}'), 'descripcion', coalesce(array_agg(descripcion), '{}'),
      'departamento', coalesce(array_agg(departamento), '{}'), 'costo', coalesce(array_agg(costo), '{}'), 'venta', coalesce(array_agg(venta), '{}')) from productos)
  )
$$;
-- Solo la llave secreta (las computadoras y la función del celular)
revoke all on function public.recomendaciones_datos(date, text, bigint) from public, anon, authenticated;
grant execute on function public.recomendaciones_datos(date, text, bigint) to service_role;

-- Productos que el jefe marcaba como importantes (lista automática anterior; ya no se usa)
create table if not exists public.conteo_importantes (
  producto_id bigint primary key references public.productos(id) on delete cascade,
  creado_por bigint,
  creado timestamptz not null default now()
);

-- ========================================================
-- Ventas en la central (noviembre 2026): cada computadora (caja) cobra con su propia base, aunque
-- no haya internet, y sube sola sus ventas, cortes, clientes con crédito y abonos para que el jefe
-- vea todas las farmacias. "clave" = clave de la caja + id en esa computadora: subir dos veces no duplica.
-- ========================================================
create table if not exists public.cajas (
  id bigserial primary key,
  clave text not null unique,
  sucursal_id bigint not null references public.sucursales(id),
  numero integer not null default 1,
  nombre text not null default '',
  creada timestamptz not null default now(),
  ultima_subida timestamptz
);

create table if not exists public.ventas (
  id bigserial primary key,
  clave text not null unique,
  caja_id bigint not null references public.cajas(id),
  sucursal_id bigint not null references public.sucursales(id),
  venta_local_id bigint not null,
  folio integer not null,
  usuario_id bigint,
  cliente_clave text,
  cliente_nombre text not null default '',
  forma_pago text not null,
  total numeric(12,2) not null default 0,
  costo numeric(12,2) not null default 0,
  piezas numeric(12,3) not null default 0,
  pago numeric(12,2) not null default 0,
  cambio numeric(12,2) not null default 0,
  pago_usd numeric(12,2),
  tipo_cambio numeric(12,4),
  pago_efectivo numeric(12,2),
  pago_tarjeta numeric(12,2),
  nota text not null default '',
  fecha timestamptz not null,
  cancelada boolean not null default false,
  cancelada_por bigint,
  cancelada_fecha timestamptz,
  motivo_cancelacion text not null default '',
  corte_clave text,
  updated_at timestamptz not null default now()
);
create index if not exists idx_ventas_fecha on public.ventas (fecha);
create index if not exists idx_ventas_sucursal_fecha on public.ventas (sucursal_id, fecha);

-- Con la fecha y la sucursal de su venta, para leer lo vendido de un periodo sin cruzar tablas
create table if not exists public.venta_detalle (
  id bigserial primary key,
  venta_id bigint not null references public.ventas(id) on delete cascade,
  sucursal_id bigint not null,
  fecha timestamptz not null,
  producto_id bigint,
  descripcion text not null,
  departamento text not null default '',
  cantidad numeric(12,3) not null,
  precio_unitario numeric(12,2) not null,
  precio_lista numeric(12,2),
  costo_unitario numeric(12,2) not null default 0,
  importe numeric(12,2) not null
);
create index if not exists idx_venta_detalle_fecha on public.venta_detalle (fecha);
create index if not exists idx_venta_detalle_venta on public.venta_detalle (venta_id);
create index if not exists idx_venta_detalle_sucursal_fecha on public.venta_detalle (sucursal_id, fecha);

-- El corte completo (como su ticket) va en "detalle" para consultarlo y reimprimirlo
create table if not exists public.cortes (
  id bigserial primary key,
  clave text not null unique,
  caja_id bigint not null references public.cajas(id),
  sucursal_id bigint not null references public.sucursales(id),
  corte_local_id bigint not null,
  usuario_id bigint,
  fecha timestamptz not null,
  num_ventas integer not null default 0,
  total_vendido numeric(12,2) not null default 0,
  efectivo_esperado numeric(12,2) not null default 0,
  efectivo_contado numeric(12,2) not null default 0,
  diferencia numeric(12,2) not null default 0,
  num_canceladas integer not null default 0,
  total_canceladas numeric(12,2) not null default 0,
  salidas_efectivo numeric(12,2) not null default 0,
  detalle jsonb
);
create index if not exists idx_cortes_fecha on public.cortes (sucursal_id, fecha desc);

-- Clientes con crédito de cada caja, con el saldo que llevan
create table if not exists public.clientes (
  id bigserial primary key,
  clave text not null unique,
  caja_id bigint not null references public.cajas(id),
  sucursal_id bigint not null references public.sucursales(id),
  cliente_local_id bigint not null,
  nombre text not null,
  telefono text not null default '',
  limite_credito numeric(12,2) not null default 0,
  credito_autorizado boolean not null default false,
  notas text not null default '',
  activo boolean not null default true,
  saldo numeric(12,2) not null default 0,
  ultima_compra timestamptz,
  ultimo_abono timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.abonos (
  id bigserial primary key,
  clave text not null unique,
  caja_id bigint not null references public.cajas(id),
  sucursal_id bigint not null references public.sucursales(id),
  abono_local_id bigint not null,
  cliente_clave text not null,
  cliente_nombre text not null default '',
  usuario_id bigint,
  monto numeric(12,2) not null,
  forma_pago text not null default 'efectivo',
  saldo_anterior numeric(12,2),
  saldo_nuevo numeric(12,2),
  fecha timestamptz not null,
  corte_clave text
);
create index if not exists idx_abonos_fecha on public.abonos (sucursal_id, fecha);

-- Préstamos de medicamento a otras farmacias (las sube cada caja): lo que falta que regresen o paguen
create table if not exists public.prestamos (
  id bigserial primary key,
  clave text not null unique,
  caja_id bigint not null references public.cajas(id),
  sucursal_id bigint not null references public.sucursales(id),
  prestamo_local_id bigint not null,
  folio integer not null,
  cliente_clave text,
  cliente_nombre text not null default '',
  usuario_id bigint,
  fecha timestamptz not null,
  nota text not null default '',
  estado text not null default 'pendiente' check (estado in ('pendiente', 'cerrado')),
  piezas_pendientes numeric(12,3) not null default 0,
  valor_pendiente numeric(12,2) not null default 0,
  detalle jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);
create index if not exists idx_prestamos_estado on public.prestamos (estado, sucursal_id);

-- ========================================================
-- Gastos de cada farmacia (noviembre 2026): los anota cualquier cajero en la computadora de su farmacia
-- (se suben solos, como las ventas; "clave" = clave de la caja + id en esa computadora) o el jefe desde su
-- celular o su computadora ("clave" = jefe:…). Para la estadística del jefe. Lo pagado con dinero de la
-- caja también sale en el corte de esa caja como salida de efectivo.
-- ========================================================
create table if not exists public.gastos (
  id bigserial primary key,
  clave text not null unique,
  sucursal_id bigint not null references public.sucursales(id),
  caja_id bigint references public.cajas(id),
  gasto_local_id bigint,
  usuario_id bigint,
  fecha timestamptz not null,
  descripcion text not null,
  monto numeric(12,2) not null check (monto > 0),
  forma_pago text not null default 'aparte' check (forma_pago in ('caja', 'aparte')),
  origen text not null default 'computadora',
  cancelado boolean not null default false,
  cancelado_por bigint,
  cancelado_fecha timestamptz,
  motivo_cancelacion text not null default '',
  updated_at timestamptz not null default now()
);
create index if not exists idx_gastos_sucursal_fecha on public.gastos (sucursal_id, fecha);
create index if not exists idx_gastos_fecha on public.gastos (fecha);

-- El resultado de cada farmacia mes por mes desde p_desde (el primer día de un mes), en la hora de las
-- farmacias: lo vendido y su costo (ventas no canceladas) y los gastos (no cancelados).
create or replace function public.resultado_por_mes(p_desde date, p_zona text default 'America/Hermosillo')
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with v as (
    select x.sucursal_id, (date_trunc('month', x.fecha at time zone p_zona))::date as mes,
      sum(x.total) as ventas, sum(x.costo) as costo, count(*) as num_ventas
    from public.ventas x
    where not x.cancelada and x.fecha >= (p_desde::timestamp at time zone p_zona)
    group by 1, 2
  ), g as (
    select y.sucursal_id, (date_trunc('month', y.fecha at time zone p_zona))::date as mes,
      sum(y.monto) as gastos, count(*) as num_gastos
    from public.gastos y
    where not y.cancelado and y.fecha >= (p_desde::timestamp at time zone p_zona)
    group by 1, 2
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'sucursal_id', coalesce(v.sucursal_id, g.sucursal_id), 'mes', coalesce(v.mes, g.mes),
      'ventas', coalesce(v.ventas, 0)::float8, 'costo', coalesce(v.costo, 0)::float8, 'num_ventas', coalesce(v.num_ventas, 0),
      'gastos', coalesce(g.gastos, 0)::float8, 'num_gastos', coalesce(g.num_gastos, 0)
    ) order by coalesce(v.mes, g.mes), coalesce(v.sucursal_id, g.sucursal_id)), '[]'::jsonb)
  from v full join g on g.sucursal_id = v.sucursal_id and g.mes = v.mes
$$;
-- Solo la llave secreta (las computadoras y la función del celular)
revoke all on function public.resultado_por_mes(date, text) from public, anon, authenticated;
grant execute on function public.resultado_por_mes(date, text) to service_role;

-- ========================================================
-- Datos del ticket que comparten todas las farmacias (diciembre 2026): nombre del negocio, lema, RFC general,
-- mensajes del ticket y la dirección de la app del celular. Los cambia el administrador de la central desde
-- Administración → Datos del ticket; cada computadora guarda una copia. El ancho del papel no está aquí:
-- va con la impresora de cada computadora.
-- ========================================================
create table if not exists public.configuracion (
  clave text primary key,
  valor text not null default '',
  updated_at timestamptz not null default now()
);
alter table public.configuracion enable row level security;
revoke all on public.configuracion from anon, authenticated;

-- ========================================================
-- Pedidos a cualquier farmacia y pendientes acumulados (enero 2027, versión 1.0.21)
-- surtidor_id: a qué farmacia se le pide (vacío = a la central, como los pedidos de antes).
-- pedido_surtido: qué parte de cada renglón de pedido llevó cada apoyo. Un apoyo puede surtir varios pedidos de la
-- misma farmacia (la lista de la noche, la de más tarde, lo que quedó pendiente de la semana) y un pedido se puede
-- surtir en varios apoyos: se cierra solo cuando ya le llegó todo. Solo cuenta lo de los apoyos enviados o
-- recibidos (de un apoyo recibido con faltantes cuenta lo que sí llegó); lo de un borrador o un apoyo cancelado, no.
-- ========================================================
alter table public.pedidos add column if not exists surtidor_id bigint references public.sucursales(id);
create index if not exists idx_pedidos_surtidor on public.pedidos (surtidor_id, estado);

create table if not exists public.pedido_surtido (
  id bigserial primary key,
  apoyo_id bigint not null references public.apoyos(id) on delete cascade,
  pedido_id bigint not null references public.pedidos(id) on delete cascade,
  pedido_detalle_id bigint not null references public.pedido_detalle(id) on delete cascade,
  producto_id bigint not null references public.productos(id) on delete cascade,
  cantidad numeric(12,2) not null check (cantidad > 0),
  orden integer not null default 0,
  creado timestamptz not null default now(),
  unique (apoyo_id, pedido_detalle_id)
);
create index if not exists idx_pedido_surtido_detalle on public.pedido_surtido (pedido_detalle_id);
create index if not exists idx_pedido_surtido_pedido on public.pedido_surtido (pedido_id);
alter table public.pedido_surtido enable row level security;
revoke all on public.pedido_surtido from anon, authenticated;

-- ========================================================
-- Seguridad (igual que supabase/seguridad.sql): la llave pública no puede leer ni modificar nada.
-- Las computadoras usan la llave secreta, que no se ve afectada.
-- ========================================================
do $$
declare
  tabla record;
begin
  for tabla in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', tabla.tablename);
  end loop;
end $$;
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke execute on all functions in schema public from anon;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
alter default privileges in schema public revoke execute on functions from anon;
