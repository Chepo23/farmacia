# Cuenta de jefe: ventas, movimientos e inventario

La cuenta **Jefe** es para el dueño o los encargados generales (jefe o jefa). Hace todo lo que hace el
administrador de la central y además ve, desde el celular o la computadora:

- **Movimientos de inventario** de todas las sucursales, como en Eleventa: entradas, salidas, ventas,
  ajustes, apoyos y conteos, con cuánto había, cuánto quedó, quién lo hizo y la nota.
- **Registro de cambios**: quién cambió un precio (antes y después), quién dio de alta o de baja un
  producto o un usuario, ventas canceladas, cortes de caja, salidas de efectivo, apoyos y cotizaciones.
- **Inventario de cada sucursal**: lo que vale (a costo y a precio de venta), lo que está bajo mínimo,
  agotado, en negativo y lo que no se ha movido en 60 días (dinero detenido).
- **Inventario**: la lista de productos que cuenta cada farmacia (la arma él), el avance del
  **inventario de cada semana** y la **revisión semanal** (como la hoja de Excel de antes: la semana y
  las 3 anteriores, qué faltó, quién contó y quién cobró).
- **Ventas de todas las farmacias** (desde la versión 1.0.8): lo vendido hoy y la utilidad de cada
  sucursal, reportes por día, cajero, departamento y forma de pago, lo más vendido, las ventas
  canceladas, los cortes de caja de cada farmacia (para verlos y reimprimirlos) y los clientes que
  deben (créditos).

Cada caja sigue cobrando con su propia computadora, aunque no haya internet; sus ventas, cortes,
clientes con crédito y abonos se suben solos a la central unos segundos después (sin internet, en
cuanto vuelve). Cada farmacia sigue viendo solo sus ventas: todas juntas solo las ve el jefe.

---

## Crear la cuenta del jefe

1. En la computadora de la central entra con un administrador y ve a **Administración → Usuarios → Nuevo**.
2. Escribe el nombre y el usuario de la persona, una contraseña, y en **Rol** elige **Jefe**.
   La sucursal queda fija en la central.
3. Crea **una cuenta por persona**: así el registro de cambios dice quién hizo cada cosa.

Para proteger al jefe, **solo otro jefe** puede crear, cambiar o dar de baja una cuenta de jefe
(nadie más le puede cambiar la contraseña). El primer jefe lo crea el administrador de la central.
Recomendación: cambia la contraseña de la cuenta `admin` y no la uses para el día a día.

**Cambios a una cuenta** (de cualquiera): al dar de baja a alguien, o cambiarle la contraseña, el rol o la sucursal, su
sesión se cierra sola en todas las farmacias en alrededor de un minuto. En una farmacia sin internet, en cuanto vuelve.

Para usar el celular, vincula el celular del jefe con su propia cuenta (botón **Celular** de la
computadora → elige su nombre → **Generar código para vincular**).

---

## En el celular

El jefe tiene cinco pestañas: **Inicio**, **Consultar**, **Movimientos**, **Cotizar** y **Más**.

- **Inicio**: una tarjeta por sucursal con lo vendido hoy (ventas, utilidad, ticket promedio y la
  comparación con el mismo día de la semana pasada a la misma hora), su último corte (toca para verlo),
  lo que deben sus clientes, lo que vale su inventario, cuántos productos están bajo mínimo, agotados,
  en negativo y sin movimiento (toca cualquiera para ver la lista) y cómo va su inventario de la
  semana (y si el de la semana pasada no se hizo o se quedó a medias).
  Abajo, las alertas de la semana (por ejemplo, un inventario en el que faltó algo).
- **Movimientos**: elige el día (hoy, ayer, 7 o 30 días), la sucursal y el tipo. Para ver solo un
  producto, escanéalo o escribe su nombre arriba.
- **Más**: ventas y utilidad, **recomendaciones** (qué pedir, ver abajo), **gastos** (ver abajo), cortes de caja, créditos de
  clientes (y lo **prestado a otras farmacias**), inventario de las sucursales, **revisión semanal** (toca la semana para ver su detalle),
  registro de cambios, **lista del inventario**, y también **Recibir** y **Contar**.
- Al consultar un producto aparecen las farmacias: toca una para agregar el producto a su lista del
  inventario (o quitarlo).

Los administradores de las sucursales también tienen la pestaña **Movimientos**, solo de su sucursal.

## En la computadora

La pestaña **Movimientos** aparece para los administradores (con los movimientos de su sucursal) y
para el jefe, que además tiene **Resumen** y **Registro de cambios**:

- **Resumen**: lo mismo que el Inicio del celular.
- **Recomendaciones**: qué pedir y cómo se vende cada producto (ver abajo).
- **Gastos**: lo que gasta cada farmacia, en qué se gasta más y lo que queda cada mes (ver abajo).
- **Cortes**: los cortes de caja de todas las farmacias por fechas, con lo que faltó o sobró; **Ver**
  muestra el corte completo y **Reimprimir** saca su ticket en la impresora de esa computadora.
- **Créditos**: los clientes que deben en cada farmacia, cuánto, su límite y su última compra y abono;
  abajo, el medicamento **prestado a otras farmacias** que falta que regresen o paguen.
- La pestaña **Reportes** le muestra al jefe las ventas de **todas las farmacias** (con las canceladas
  y quién las canceló). Si no hay internet, muestra solo lo de esa computadora y lo avisa.
- **Movimientos**: fechas, sucursal, tipo, persona y producto. Debajo de los filtros sale cuántos
  movimientos y piezas hubo de cada tipo.
- **Inventarios**: el de cada semana de cada farmacia; al elegir uno se ve producto por producto lo que decía
  el sistema, lo que se contó, la diferencia, su valor y el motivo. Abajo se arma la **lista del
  inventario** de cada farmacia.
- **Revisión semanal**: la hoja de la semana (ver abajo).
- **Registro de cambios**: por fechas, sucursal, persona y tipo (por ejemplo, *solo alertas*).

**Alertas**: venta cancelada, corte con faltante (en pesos o en dólares), fondo de la caja corregido después de abrirla,
cambio de precio, precio rebajado en una venta, producto vendido sin precio (en $0 o con el que le puso el cajero),
producto vendido sin existencia en el sistema, devolución de un producto, abono cancelado, crédito nuevo o más alto para un cliente, apoyo
que llegó con diferencias o cancelado ya enviado, cambio de rol de un usuario e inventario en el
que faltó algo.

---

## Recomendaciones: qué pedir y cómo se vende cada producto

Solo las ve el **jefe**: en el celular en **Más → Recomendaciones** y en la computadora en
**Movimientos → Recomendaciones**. Arriba se elige la **farmacia** (todas juntas o una sola) y **para
cuántos días** se quiere pedir (3 días, 1 semana, 15 días o 1 mes). Se puede buscar un producto o ver un
solo departamento. Tiene cinco partes:

- **Qué pedir**: lo que hay que pedir, con lo que se acaba primero hasta arriba. Cada producto dice
  cuánto hay, cuánto se vende por semana, para cuántos días alcanza, cuánto pedir y cuánto cuesta. Abajo
  de cada uno sale por qué: *se acaba*, *va subiendo*, *hubo un pico* (no pedir de más), *viene su
  temporada*, *por su mínimo* o *otra farmacia tiene de sobra* (mejor pedirle un apoyo). Arriba sale el
  costo aproximado de todo el pedido. Se puede **imprimir** (computadora) o **pasar a Excel**.
- **Lo más vendido**: por piezas, en la semana pasada, las últimas 4 semanas, los últimos 3 meses o el
  último año, y cuánto cambió contra el periodo anterior del mismo largo.
- **Sube y baja**: lo que en las últimas 4 semanas se vendió bastante más (o menos) que en las 8 de antes.
  Una semana suelta no cuenta: tiene que verse en varias semanas.
- **No se mueve**: lo que tiene piezas y no se ha vendido en más de 2 meses, con el dinero parado a costo.
  Si en otra farmacia sí se vende, lo dice: mejor mandárselo de apoyo que dejarlo ahí.
- **Temporada**: lo que el año pasado se vendió bastante más en esta semana y las 3 que siguen, para
  pedirlo antes de que se acabe.

Al tocar un producto se ve **por qué** (en palabras), una **gráfica** de lo vendido cada semana (medio
año, con la línea del año pasado; al tocar una semana sale su número) y lo de **cada farmacia**.

**Cómo saca la cuenta** (para no pedir de más):

1. **Lo normal**: lo vendido por semana en las últimas 8 semanas, **sin contar la semana más alta**. Así
   una venta grande de un solo día (un pico) no infla el pedido.
2. Si las últimas 4 semanas van claramente más arriba (o más abajo) que antes, la cuenta **sube (o
   baja) poco a poco**: toma la mitad de lo normal y la mitad de lo reciente.
3. Si el año pasado en estas fechas se vendió bastante más, se pide **al menos como el año pasado**.
4. Para los días elegidos: lo que se espera vender **más un poco de colchón (20%)**, **menos lo que ya
   hay**. Lo que casi no se vende, que no falte una pieza. Si el producto tiene **mínimo** y se vendió en
   los últimos 3 meses, nunca menos que el mínimo (arriba de la lista dice cuántos se piden solo por
   eso y cuánto cuestan).

Sale de lo vendido cada semana: el historial de **Eleventa** de cada farmacia (se cargó al arrancar el
sistema; sin los apoyos ni las mermas) y, desde que se usa el sistema, sus **ventas** (sin las
canceladas). Por eso funciona desde el primer día.

---

## Gastos: lo que gasta cada farmacia y lo que queda

**En cada farmacia**, cualquier cajero anota los gastos en la pestaña **Gastos** de la computadora: en qué
se gastó (con sus palabras: *Luz*, *Garrafón de agua*, *Limpieza*…; al escribir se sugiere lo que ya se
ha anotado antes), el monto, la fecha y cómo se pagó:

- **Con dinero de la caja**: sale en el corte de hoy como salida de efectivo. Solo con la caja abierta y
  si alcanza el efectivo.
- **Aparte**: transferencia, tarjeta o dinero que no salió de la caja (por ejemplo, la luz pagada en el
  banco). Se puede anotar con fecha de hasta un mes atrás.

El pago de mercancía a un proveedor **no es un gasto**: sigue yendo en **Corte → Salida de efectivo**.

Quien lo anotó (o un administrador) lo puede **cancelar** con un motivo: si salió de la caja, mientras no
se haya hecho el corte; si se pagó aparte, dentro de los 7 días siguientes. Queda tachado en la lista y
en el registro de cambios.

**El jefe** los ve en el celular en **Más → Gastos** y en la computadora en **Movimientos → Gastos**.
Arriba elige la **farmacia** (todas juntas o una sola) y el **periodo** (últimos 7 días, este mes, el mes
pasado o este año):

- Cuánto se gastó, cómo va **contra el periodo anterior** (por ejemplo, este mes contra los mismos días
  del mes pasado), cuánto por día y cuántos gastos se anotaron.
- **Lo que queda cada mes** (los últimos 12 meses): una gráfica con la **utilidad de las ventas** (lo
  vendido menos lo que costó) y los **gastos** de cada mes; al tocar un mes sale lo que **queda** (la
  utilidad menos los gastos). Abajo, lo mismo mes por mes. Las ventas cuentan desde que se usa el sistema.
- **En qué se gasta más**: los gastos con la misma descripción se juntan (*Luz* y *luz* cuentan igual),
  con cuántas veces y qué parte del total es cada uno.
- **Por farmacia** (cuando se ven todas) y la **lista de los gastos**, con quién lo anotó.

El jefe también puede **agregar un gasto** a una farmacia (por ejemplo, la renta o el contador, que paga
él): no sale de ninguna caja. Los que agregó él los puede cancelar ahí mismo; los que anotó la farmacia se
cancelan en su computadora.

Los gastos de cada computadora suben a la central como las ventas: si no hay internet, se guardan y
suben solos cuando vuelve.

---

## Inventario: la lista de cada farmacia, una vez por semana

Cada farmacia tiene su **lista del inventario**: los productos que se cuentan. **La arma el jefe**, y
**cada semana se cuenta una vez**, el día que la farmacia pueda: el **inventario de la semana** está
abierto de **lunes a domingo**. Se cuenta con el celular, sin ver lo que dice el sistema; lo que no
cuadra se recuenta y se anota el motivo. Al terminar, la existencia queda en lo que se contó, y **el
jefe lo revisa** en la **Revisión semanal**, junto a las 3 semanas anteriores.

Sustituye a la hoja de Excel: ya no hay que ir restando a mano lo que se vende, porque el sistema lo
descuenta solo con cada escaneo. Si algo se vende sin escanear (o se cobra como artículo común), el
sistema sigue creyendo que está y en el inventario de la semana sale como **faltante**, con quién
contó y quién estaba cobrando.

Hasta la versión 1.0.18 se contaba dos veces al día (turnos de mañana y tarde). Desde la 1.0.19 es
**una vez por semana** y ya no hay hora de la tarde que configurar.

### Armar la lista (jefe)

En el celular: **Más → Lista del inventario**. En la computadora: **Movimientos → Inventarios → Lista
del inventario**. Arriba se elige la farmacia; cada una tiene su propia lista.

- **Agregar productos**: búscalos por nombre o código, agrega **un departamento completo**, o **copia
  la lista de otra farmacia** (y luego quita lo que esa no maneje).
- **Desde Consultar** (celular): al escanear un producto aparecen las farmacias; toca una para
  agregarlo a su lista o quitarlo.
- **Quitar**: el botón *Quitar* de cada producto, o *Quitar todos*.
- La pantalla dice cuántos productos tiene la lista y cuánto tarda contarla (unos 30 segundos por
  producto).
- **Cuándo entran los cambios**: el inventario de la semana se arma con la lista la primera vez que la
  farmacia abre *Contar* esa semana. Lo que cambies antes entra en el de esta semana; lo que cambies
  después, en el de la semana siguiente (la pantalla dice si el de esta semana ya se armó).

Desde la 1.0.15 ya no está el *inventario completo* (contar todos los productos una sola vez). La
existencia inicial de una farmacia nueva se carga desde su archivo de Eleventa (lo hace el técnico) y lo
de todos los días se corrige con la lista, el conteo libre de un estante o *Ajustar existencia*.

### En la sucursal (celular, pestaña Contar)

1. Arriba aparece el **Inventario de la semana**, con sus fechas (del lunes al domingo) y cuántos días
   quedan. Toca **Empezar** (o **Seguir contando**). Se puede contar todo en un día o en partes durante
   la semana: lo contado se queda guardado.
2. Escanea cada producto de la lista (o toca **Contar**) y escribe cuántas piezas hay, contando estante
   y bodega. **No se muestra lo que dice el sistema**: así se cuenta de verdad y no se "confirma".
3. Si cuadra, se palomea. Si no, la app pide **contarlo otra vez**. Si el recuento tampoco cuadra,
   pide el **motivo** (caducado, dañado, no se encontró, se vendió sin registrar, error al recibir…).
4. Al terminar toca **Terminar**. Si faltaron productos, quedan como *no contados*. Ya terminado, el
   siguiente se abre el lunes.

Se puede contar con la farmacia abierta: si se vende algo después de contarlo, el ajuste lo respeta.
El conteo libre de un estante sigue abajo, como antes.

Al **Terminar**, lo que no cuadró se ajusta: la existencia queda en lo que se contó (por la diferencia,
así se respetan las ventas hechas después de contar) y queda en Movimientos como *Conteo*, a nombre de
quien contó. Así la semana siguiente empieza con lo que de verdad hay y no carga con lo que faltó antes.
Si faltó algo, al jefe le llega una **alerta** ese mismo día.

**Si no lo terminan**: el domingo a medianoche se cierra solo con lo que se alcanzó a contar (y se
ajusta igual); lo que faltó queda como *no contado*. Si nadie contó nada, queda como *Nadie lo contó* y
en la Revisión semanal esa semana sale **sin hacer**. Un celular que se quedó con la lista de la semana
pasada abierta ya no guarda nada en ella: avisa que se cerró y muestra la de la semana nueva.

### Revisión semanal (jefe)

En el celular: **Más → Revisión semanal**. En la computadora: **Movimientos → Revisión semanal**. Se
elige la farmacia y la semana (lunes a domingo; con las flechas se va a la anterior).

- **Arriba**: cuántos productos se contaron, cuánto cuadró, cuánto faltó y sobró (piezas y pesos a
  costo), quién contó y cuándo, y **quién cobró desde el inventario anterior** (las ventas de cada quien
  desde que se terminó de contar el de antes hasta que se empezó a contar éste). Si esa semana no se
  contó, lo dice en rojo; si todavía están contando, dice cuánto llevan.
- **La hoja** (computadora): los productos de la lista en renglones y **la semana elegida y las 3
  anteriores** en columnas, con lo que se contó: **verde** si cuadró, **rojo** si faltó (con cuántas
  piezas) y **azul** si sobró. Pasando el mouse sobre una casilla se ve lo que decía el sistema, el
  motivo y quién contó. La última columna suma las 4 semanas: si a un producto le falta seguido, ahí se
  nota. Debajo de cada semana, cuánto faltó y sobró.
- **En el celular**: la tarjeta de la semana con lo que no cuadró (y cómo salió ese producto las semanas
  anteriores), las últimas 4 semanas y los productos que **no cuadraron en 2 semanas o más**.
- **Diferencias de la semana**: todo lo que no cuadró, con su motivo, quién contó y cómo salió en las
  semanas anteriores.
- **Descargar (Excel)** (computadora): la misma hoja en un archivo que abre Excel.
- **Marcar la semana como revisada**: cuando ya se terminó de contar (o se cerró solo). Queda anotado
  quién la revisó y cuándo (y en el registro de cambios).
- **El detalle de la semana**: en el celular toca la tarjeta de la semana (*Ver producto por
  producto*); en la computadora, el título de su columna. Se ve lo que decía el sistema, lo que se
  contó, la diferencia, su valor, el motivo y quién contó. La flecha de atrás regresa a la misma semana.

La Revisión semanal es para **revisar**, no para administrar: los inventarios ya ajustaron la existencia
al terminar. Si alguno dice **Falta ajustar** (por ejemplo, se fue el internet al terminarlo), en su
detalle están **Aprobar ajuste** y **Rechazar** (nadie autoriza lo que él mismo contó).

### El conteo libre y "Ajustar existencia"

Siguen igual: el conteo libre de un estante (Contar, abajo) y *Ajustar existencia* dejan lo contado al
momento y quedan en Movimientos.

---

## Precio cambiado en una venta y préstamos a otras farmacias

- **Doble clic en el precio** de un producto en la venta: se puede poner otro precio (o un % de
  descuento) **solo para esa venta**, como en Eleventa. Lo puede hacer cualquiera, **nunca abajo del
  costo** (con **A costo** se pone el costo de un toque). El precio del producto no cambia. Cada venta
  con precio cambiado queda en el **registro de cambios** (quién, qué producto, de cuánto a cuánto) y,
  si fue rebaja, como **alerta**; el corte dice cuánto se descontó en el turno.
- **Producto sin precio**: la caja no lo cobra en $0 sin preguntar. El cajero le pone precio en esa venta o confirma que
  no se cobra, y sale como **alerta**: es un producto al que hay que ponerle su precio en el catálogo.
- **Mayoreo y cócteles**: tampoco se cobran abajo del costo. Si el mayoreo de un producto quedó abajo de su costo, se
  cobra el precio normal hasta que se corrija en el catálogo. El precio normal de un producto y el de una cotización sí
  se respetan aunque estén abajo del costo.
- **Vendido sin existencia**: si el cajero tiene el producto en la mano y el sistema dice que no hay, lo puede vender. Sale
  como **alerta** (cuánto había y cuánto se vendió) y el producto aparece en *Existencia negativa* hasta que se cuente.
- **Devoluciones**: se pueden regresar uno o varios productos de una venta, también de otro día, con su motivo. El dinero
  sale en efectivo de la caja de ese momento; si la venta fue a crédito, se descuenta de lo que debe el cliente. El corte
  de aquel día no cambia: la devolución se resta en el corte y en los reportes del día en que se hizo.
- **Crédito**: autorizarlo y poner el límite solo lo puede hacer un administrador (los cajeros sí registran clientes). Los
  clientes están en la computadora de su farmacia, así que se hace ahí, entrando con la cuenta de administrador.
- **Abono equivocado**: un administrador lo cancela en el **Estado de cuenta** del cliente, con el motivo. Si ya había
  entrado a un corte, pregunta si el dinero sí se había recibido, para sacarlo de la caja de ese momento.
- **Préstamos**: a las farmacias que no son del jefe se les da de alta como **clientes** (con crédito
  si se les fía). En **Clientes → Préstamos** se registra lo que se llevan prestado (sale del
  inventario); **Regresaron** lo vuelve a meter; **Lo van a pagar** lo pasa a la caja a costo (doble
  clic en el precio para cambiarlo) y se cobra al contado o a crédito, sin volver a sacarlo del
  inventario. El jefe ve lo prestado en **Créditos** y cada préstamo en **Movimientos** (tipo
  *Préstamos a otras farmacias*).

---

## Si una farmacia tiene más de una computadora

Cada computadora es una **caja** (Caja 1, Caja 2…) y lleva sus propios folios. En los reportes y en el
ticket de la segunda caja aparece "Caja 2 · folio 25" para que no se confunda con el folio 25 de la
primera. En **Administración → Sincronización** cada computadora dice qué caja es y cuántas ventas le
faltan por subir.

## Para el técnico

- La base central necesita las tablas nuevas: ejecuta `supabase/schema.sql` (agrega la columna
  `jefe` y las tablas `bitacora`, `conteos`, `conteo_detalle`, `conteo_ultimos`, `conteo_config`,
  `conteo_lista` y `conteo_importantes`, todas protegidas; desde la versión 1.0.10, `conteos` lleva
  `turno` y `departamento` (desde la 1.0.19 `turno` acepta `semana`: el inventario de cada semana, con
  la fecha del lunes; `conteo_config` y su hora de la tarde ya no se usan); desde la 1.0.11, `productos` lleva
  `piezas_caja`, `precio_caja` y `es_coctel`, y `conteo_detalle` `piezas_caja`, ver
  [inyecciones.md](inyecciones.md); desde la 1.0.12, la tabla `prestamos`). Mientras falten, esas pantallas avisan *Falta actualizar
  la base central* y lo demás sigue funcionando.
- Para las ventas, la central necesita además las tablas `cajas`, `ventas`, `venta_detalle`, `cortes`,
  `clientes` y `abonos` (también en `supabase/schema.sql`).
- Desde la 1.0.16: la columna `rfc` de `sucursales` (el RFC de cada farmacia en su ticket), la tabla
  `demanda_historica` (lo vendido por semana antes del sistema) y la función `recomendaciones_datos`
  (junta en una sola consulta lo que usan las Recomendaciones; solo la llave secreta la puede usar).
- Desde la 1.0.17: la tabla `gastos` (los de la computadora suben como las ventas, con su `clave`; los
  que agrega el jefe llevan la clave `jefe:...`) y la función `resultado_por_mes` (lo vendido, su costo y
  los gastos de cada farmacia por mes; solo la llave secreta la puede usar).
- **Arranque con Eleventa** (lo que se hizo al empezar, y se repite **el día del cambio** con los
  respaldos frescos de las farmacias): `node scripts/arrancar-con-eleventa.js` lee
  `respaldos\arranque-farmacias.json` (cada farmacia con su archivo de Eleventa y los datos de su
  ticket; no va en git) y muestra lo que haría; con `--aplicar` guarda un respaldo de la central y deja
  la operación en cero, crea las farmacias que falten, agrega los productos que se movieron en el último
  año o tienen piezas, iguala los precios con el Eleventa de la central, carga la existencia de cada
  farmacia (sin las piezas "heredadas" de cuando su base se copió de otra) y lo vendido por semana.
  **Solo antes de empezar a vender con el sistema**: con más de 10 ventas en la central no hace nada si
  no se le agrega `--borrar-ventas`. Las computadoras ya registradas (cajas) se quedan; `--borrar-cajas`
  solo si de verdad hay que borrarlas.
- Después publica otra vez la función `movil` (ver [celular.md](celular.md)), sube la app del celular
  y actualiza el programa de cada computadora (versión 1.0.9 o más nueva).
- Las ventas, cortes y abonos que ya estaban en una computadora antes de instalar la 1.0.8 no se suben
  (eran de prueba); se sube todo lo que se haga desde entonces.
- **Copias de la central**: cada computadora guarda una al día en `respaldos\central` (ver
  [instalacion.md](instalacion.md), sección 4). Para revisar una contra la central:
  `node scripts/restaurar-central.js "ruta\central-AAAA-MM-DD.db.gz"` (solo compara, no escribe). Para
  reponer tablas: `--tablas productos,inventario --aplicar` (o `--tablas todas`); con
  `--borrar-sobrantes` también borra de la central lo que no está en la copia. **Escribir en la central
  solo con autorización del dueño.** Después de `--aplicar` deja un `.sql` para ajustar los contadores de
  ids (correrlo con `supabase db query`). Las copias no llevan contraseñas.
- Para cargar el catálogo desde Eleventa: `node scripts/importar-eleventa.js --fdb "ruta\base.fdb"`
  (muestra qué haría) y luego lo mismo con `--aplicar`. Carga solo los productos con movimientos de
  inventario en el último año, con existencia en 0 en todas las sucursales, y guarda antes un respaldo
  de la central en `respaldos\`.
- Para no guardar dos veces lo que manda un celular con mala señal, cada operación deja un renglón de tipo
  `operacion_celular` en la tabla `bitacora` de la central, con fecha de 1970. No sale en el registro de cambios y se
  borra solo a la semana.
- El registro de cambios se guarda primero en cada computadora (aunque no haya internet) y se sube
  solo a la central. Empieza a contar desde que se instala esta versión.
- El "día" y la "semana" (el inventario de la semana va de lunes a domingo; ventas de hoy, filtros por
  fecha) son los de la hora de las farmacias. Cada
  computadora usa su propia hora; la función del celular usa la zona que diga `FARMACIA_ZONA_HORARIA` en
  sus *Secrets* (si no está, la del centro de México). En Sonora va `America/Hermosillo`.
