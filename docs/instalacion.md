# Programa de escritorio: instalación en cada computadora

El sistema ya no se abre con `npm start` ni en el navegador: se instala como un programa normal de
Windows.

- Icono **Farmacia** en el escritorio; abre en **pantalla completa**, sin barra del navegador ni de Windows.
- Arranca solo al encender la computadora.
- Imprime directo en la impresora de tickets de esa computadora, sin la ventana de "Imprimir".
- Guarda un respaldo diario de los datos de esa computadora (ventas, clientes, crédito y cortes) y una
  **copia diaria de la base central** (inventario de todas las farmacias, conteos, apoyos, ventas…).

**Requisitos:** Windows 10 u 11 de 64 bits.

---

## 1. Instalar

1. Busca el instalador **`Farmacia-Instalador-1.0.22.exe`** en la carpeta `dist-escritorio` del sistema.
   Como está en OneDrive, en otra computadora puedes descargarlo desde OneDrive, o pasarlo con una USB.
2. Ábrelo. La primera vez Windows puede mostrar **"Windows protegió su PC"** (el programa no tiene
   una firma digital de pago): toca **Más información → Ejecutar de todas formas**.
3. Sigue el instalador (**Siguiente → Instalar**). No necesita permisos de administrador.

## 2. Configurar (solo la primera vez)

Al terminar se abre **Configura esta computadora**:

1. **Conexión:** deja *Conectada a la central (Supabase)* y escribe:
   - la dirección de Supabase (`https://….supabase.co`);
   - la **llave secreta** (`sb_secret_…`; usa la nueva de los pasos de seguridad).

   Toca **Probar conexión**: debe decir *Conexión correcta* y los nombres de las sucursales.
   La llave se guarda cifrada con la cuenta de Windows de esa computadora.
2. **Datos:** **solo** si esa computadora ya vendía **de verdad** con este sistema (con `npm start`).
   Si ahí se usaba Eleventa u otro programa, o solo se hicieron pruebas, **sáltate este paso**: traería
   ventas, clientes y apoyos de prueba. Si ya se trajeron por error, ve a *Recuperar un respaldo* (sección 4)
   y elige el archivo `farmacia-antes-de-importar-….db` de la carpeta de datos del programa.
   Si sí vendía con este sistema:
   - Primero **cierra la ventana negra de `npm start`**.
   - Toca **Traer datos del sistema anterior…** y elige la carpeta del sistema (donde están
     `farmacia.db` y `.env`).
   - Se copian las ventas, clientes, crédito y cortes. La base original no se mueve ni se borra.
   - También se toman la dirección de Supabase y la llave del `.env` (casilla *Usar la llave secreta
     del sistema anterior*). Si ya cambiaste la llave en Supabase, escribe la nueva en el paso 1.
3. **Impresoras:**
   - Elige la **impresora de tickets** y el **ancho del papel**: 80 mm, 58 mm u *Otro ancho…* (en mm).
     Cada computadora tiene el suyo, así que la central puede usar uno más ancho que las sucursales.
   - Toca **Imprimir ticket de prueba**: las marcas `|izquierda` y `derecha|` deben salir completas.
     Si se cortan, prueba con el otro ancho.
   - Elige la **impresora de documentos** (hoja carta: estados de cuenta, apoyos, pedidos), o deja
     *Preguntar cada vez* para que salga la ventana de impresión de Windows.
4. **Opciones:**
   - Deja marcado *Abrir el programa al encender la computadora*.
   - *Abrir en pantalla completa*: viene marcado. Si en esa computadora prefieres la ventana normal
     (con la barra de Windows abajo), desmárcalo.
   - En **Carpeta extra para los respaldos** se recomienda una carpeta de OneDrive (por ejemplo
     `OneDrive\Respaldos Farmacia\Sucursal Norte`): así cada día queda una copia en la nube.
   - *Dirección de la app del celular*: la de Cloudflare (ver `docs/celular.md`).
5. **Guardar y abrir el sistema** y entra con tu usuario como siempre.

Desde ese momento ya no uses `npm start` en esa computadora. Si los dos quedan abiertos a la vez, el
programa avisa que *el puerto ya lo está usando otro programa*.

## 3. Cambiar la configuración después

- En la pantalla de inicio de sesión: **Configurar este programa (conexión e impresoras)**.
- O dentro del sistema: **Administración → Programa de esta computadora → Impresoras y opciones**.

Cambiar la impresora o el papel se aplica al momento, sin interrumpir la venta en curso. Cambiar la
conexión reinicia el sistema, así que termina primero la venta.

## 4. Respaldos

- Se guarda una copia de los datos de esa computadora al abrir el sistema cada día y **al cerrarlo**
  (como en Eleventa, aparece *Guardando un respaldo de los datos…* y el programa se cierra solo):
  - en `%APPDATA%\Farmacia\datos\respaldos` (uno por día, se conservan 30 días; el del día queda
    como estaba al cerrar);
  - y en la carpeta extra, si se eligió una.
- En **Administración → Respaldos de esta computadora** se ve el último respaldo y hay botones para
  **Respaldar ahora** y **Descargar**.
- **Copia de la central:** una vez al día (al abrir el sistema, o en cuanto haya internet) cada
  computadora guarda también una copia de la base central en `%APPDATA%\Farmacia\datos\respaldos\central`
  (`central-AAAA-MM-DD.db.gz`, se conservan 30; también va a la carpeta extra si se eligió una). Solo baja
  lo que cambió desde la copia anterior, para no gastar el límite de la central. No lleva contraseñas.
  En la misma pantalla se ve la última copia, hay botón **Copiar la central ahora** y se puede descargar.
  Volver a una copia lo hace el técnico con `scripts/restaurar-central.js` (ver [jefe.md](jefe.md)).
- **Para recuperar un respaldo:** Configuración → Datos → **Elegir solo el archivo farmacia.db…** →
  elige el respaldo → **Guardar**. Los datos que había se guardan aparte con otro nombre; no se pierden.
- Desinstalar el programa **no** borra los datos.

## 5. Si algo falla

- Si aparece **No se pudo iniciar el sistema**, el mensaje dice la causa (por ejemplo, que quedó
  abierto el sistema anterior). Usa **Reintentar**, **Configuración** o **Abrir registros**.
- Si el sistema se cierra solo, el programa lo vuelve a abrir.
- Los registros están en `%APPDATA%\Farmacia\registros` (sirven para soporte técnico).
- **Ctrl +** / **Ctrl −** cambian el tamaño de la letra; **Ctrl 0** lo regresa a normal.
- **Ctrl+Shift+F** cambia entre pantalla completa y ventana
  (F11 no, porque en la venta es el precio de mayoreo).
- Si al cerrar hay movimientos de inventario sin subir a la central (por falta de internet), el
  programa avisa. Se suben solos la próxima vez que se abra con internet.

## Uso diario

> Novedades de la versión 1.0.7: rol **Jefe** (en *Administración → Usuarios*), pestaña **Movimientos**
> (para administradores y jefes), **registro de cambios** e **inventario del día** con autorización del
> jefe. Versión 1.0.8: cada computadora sube sola sus ventas, cortes, créditos y abonos a la central y el
> jefe ve todas las farmacias (Inicio, Reportes, Cortes y Créditos). Antes de instalarlas hay que
> actualizar la base central y la función del celular. Todo se explica en [jefe.md](jefe.md).
> Versión 1.0.9: corrige el teclado después de cobrar (se "comían" letras en los buscadores y un cobro
> con Enter, F1 o F2 podía guardar el pago anterior o repetirse), el doble clic que guardaba dos veces,
> el guion, + y Supr en la caja del código, y el "día" cerca de la medianoche (usa la hora de la computadora).
> **F4** (cancelar la venta) ahora pregunta antes de borrar; un Enter perdido no la borra.
> Versión 1.0.10: el inventario se hace con la **lista que arma el jefe** para cada farmacia, dos veces al
> día (turno de la mañana y de la tarde), más **inventarios completos** (todo o un departamento) cuando el
> jefe los pide; en Productos se puede filtrar por departamento y **dar de baja varios a la vez** (solo la
> central). Necesita actualizar la base central y la función del celular (ver [jefe.md](jefe.md)).
> Versión 1.0.11: **inyecciones**. Lo que llega en caja y se vende suelto (como ampolletas sin código)
> se cobra suelto o por **caja completa** con su precio, y los **cócteles** se cobran con **Cóctel (F10)**:
> se escanea lo que se usó (de la marca que sea) y el inventario descuenta exactamente eso. Necesita
> actualizar la base central y la función del celular. Guía: [inyecciones.md](inyecciones.md).
> Versión 1.0.12: el inventario de cada turno **se ajusta solo al terminar** y el jefe lo revisa en la
> **Revisión semanal** (la hoja de la semana, como el Excel de antes); **doble clic en el precio** de la
> venta para cambiarlo solo en esa venta (nunca abajo del costo); **préstamos** de medicamento a otras
> farmacias en **Clientes → Préstamos**. Necesita actualizar la base central y la función del celular
> (ver [jefe.md](jefe.md)).
> Versión 1.0.13: **apoyos desde cualquier farmacia** (una sucursal le manda a la central o a otra
> sucursal; en *Pendientes* se ven los apoyos en camino; en la central también reciben con el celular los
> administradores) y **copia diaria de la central** en cada computadora (sección 4). No necesita cambios en
> la base central ni en la función del celular; sí hay que subir otra vez la app del celular.
> Versión 1.0.14: arreglos de la caja. **Escanear** ya no pierde ni junta códigos; si **la central falla** se
> sigue cobrando; el inventario no se descuenta dos veces cuando vuelve la conexión; avisa si **se olvidó el
> corte**; la búsqueda encuentra sin acentos y con las palabras en cualquier orden; los **dólares** se cuentan en
> el corte. Nuevo: **Devolver productos**, vender lo que el sistema marca en cero si se tiene en la mano, corregir
> la apertura de la caja y cancelar un abono equivocado. El **crédito** lo autoriza solo un administrador. Si el
> **internet se corta** justo al guardar, ni el celular ni los apoyos se duplican o se quedan a medias; las piezas de un
> **apoyo** escaneadas una por una se suman; una **cuenta dada de baja** deja de entrar en todas las farmacias. Todo
> está explicado aquí abajo. **Antes de instalarla, haz el corte en cada farmacia.** No necesita cambios en la base
> central; sí hay que publicar otra vez la función del celular y subir la app (ver [celular.md](celular.md)).
> Versión 1.0.15: en la **Revisión semanal** cada turno se abre para ver su detalle (en el celular ya no
> está *Inventarios* en el menú); ya no está el *inventario completo*; la venta cabe justo en la pantalla
> (el ticket se desliza por dentro y se va solo al producto que se agregó; el total y COBRAR siempre se
> ven) y las pantallas se acomodan mejor en celulares chicos y en monitores de 1024 px. No necesita
> cambios en la base central ni en la función del celular; sí hay que subir otra vez la app del celular.
> Versión 1.0.16: **Recomendaciones** para el jefe (qué pedir, lo más vendido, lo que sube o baja, lo que
> no se mueve y lo de temporada; ver [jefe.md](jefe.md)) y el **ticket de cada farmacia** con su
> dirección, teléfono y **RFC** (se capturan en **Administración → Sucursales**; al pie, *¡Gracias por su
> preferencia!* y el horario). Necesita actualizar la base central y publicar otra vez la función del
> celular; también hay que subir otra vez la app del celular.
> Versión 1.0.17: pestaña **Gastos** en cada farmacia (cualquier cajero anota los gastos; los que salen
> de la caja aparecen en el corte) y, para el jefe, **Gastos** con la estadística: en qué se gasta más,
> cada farmacia y lo que queda cada mes (ver [jefe.md](jefe.md)). Además: al **eliminar un
> departamento** se pregunta a cuál pasar sus productos, el ticket termina con un aviso que se cambia en
> **Administración → Datos del ticket** (*Facturamos de martes a viernes*) y la lista de **bajo mínimo**
> se desliza completa. Necesita actualizar la base central y publicar otra vez la función del celular;
> también hay que subir otra vez la app del celular.
> Versión 1.0.18: junta en un solo instalador los arreglos de la 1.0.14 y lo nuevo de la 1.0.15 a la 1.0.17.
> **Antes de instalarla, haz el corte en cada
> farmacia.** La base central necesita una tabla nueva (`configuracion`): con ella, los **datos del ticket**
> (nombre del negocio, lema, RFC general, mensajes) y la dirección de la app del celular se capturan una
> sola vez en la computadora de la central y salen igual en todas las farmacias; el ancho del papel sigue
> siendo de cada computadora. Sin esa tabla todo funciona como antes. Además hay que publicar otra vez la
> función del celular y subir la app del celular.
> Versión 1.0.19: el **inventario es una vez por semana**. Cada farmacia cuenta su lista el día que pueda, de lunes
> a domingo (si no la terminan, el domingo a medianoche se cierra sola con lo que se contó), y la **Revisión
> semanal** muestra la semana y las 3 anteriores (como el Excel de antes: los productos en renglones y las
> semanas en columnas, con quién contó y quién cobró). Ya no hay turnos de mañana y tarde. La base central
> ya tiene el cambio que necesita (la tabla `conteos` acepta el inventario de la semana) y la función del
> celular ya está publicada; falta subir la app del celular e instalar esta versión en todas las
> computadoras. **Antes de instalarla, haz el corte en cada farmacia.** El jefe arma la lista de cada
> farmacia que todavía no tenga (sin lista no hay inventario de la semana). También trae dos arreglos de la caja: si
> justo al entrar se escaneaba un producto y se presionaba F12, se abrían dos ventanas de apertura y después F12
> ya no abría el cobro hasta cerrar el programa (ya no pasa), y el corte muestra desde cuándo está abierta la
> caja con la fecha fácil de leer.
> Versión 1.0.20: **si se va la luz (o se cierra el programa) justo mientras se cobra**, al volver a abrirlo la venta
> que se quedó a medias se deshace sola, también lo que alcanzó a descontarse en la central, y su ticket sigue
> abierto: si el cliente sí pagó, se cobra otra vez y queda una sola venta. Si el cobro sí alcanzó a guardarse, su
> ticket se quita solo. Lo mismo con una devolución o una cancelación que se quedó a medias: se deshace y se hace
> otra vez. La caja lo avisa en una franja amarilla arriba de las ventas, y al jefe le llega como alerta en el
> registro de cambios. La base central no cambia y no hace falta subir la app del celular; para que en el celular
> del jefe ese aviso salga con su nombre hay que publicar otra vez la función del celular (si no, sale como
> `a_medias`). **Antes de instalarla, haz el corte en cada farmacia.**
> Versión 1.0.21: **apoyos con pendientes**. Cualquier farmacia le pide a cualquiera (la central también le puede
> pedir a una sucursal). Lo que se pide se junta como pendiente de esa farmacia y la que surte lo arma con **Surtir lo
> pendiente**: va lo que pidió hasta lo que hay y la cantidad se puede cambiar; lo que no hay se queda pendiente para el
> siguiente apoyo, y cada pedido se cierra solo cuando ya le llegó todo. Lo que ya no se va a mandar se **da de baja**.
> Escanear un producto que ya venía cargado ya no lo suma de más, y dos pedidos surtidos con un solo apoyo quedan
> surtidos los dos. La farmacia que recibe **revisa el apoyo con el lector de la computadora** (o con el celular, como
> antes), y lo que no llegó vuelve a quedar pendiente. Apoyos y pedidos ahora salen en la **impresora de tickets**
> (la hoja carta queda como opción al imprimir). La base central necesita un cambio (la columna
> `pedidos.surtidor_id` y la tabla `pedido_surtido`, en [schema.sql](../supabase/schema.sql)) **antes** de abrir esta
> versión; en la central de las farmacias ya quedó aplicado el 2 de enero de 2027. Si falta, al pedir o mandar un
> apoyo sale *"Falta actualizar la base central para los pedidos y apoyos de esta versión"* y no se mueve nada. La
> función del celular y la app del celular no cambian. **Instálala en todas las computadoras a la vez**: una
> computadora con la 1.0.20 no anota a qué pedido le lleva cada apoyo. La copia diaria de la central ya incluye la
> tabla nueva.
> Versión 1.0.22: en la venta se pueden tener **hasta 30 tickets abiertos** (antes 10). Las pestañas ocupan a lo
> más dos filas: si no caben se hacen más angostas y, si aun así no caben, se deslizan dentro de esas dos filas (con
> el dedo o la rueda del ratón). **Nuevo ticket** queda siempre a la derecha, y cuando hay pestañas escondidas aparece
> **Ver todos**, con todos los tickets en tarjetas grandes y un buscador por nombre. Para las pantallas táctiles, el
> precio de mayoreo tiene su botón, **Precio mayoreo (F11)**: se toca el renglón y luego el botón. Solo cambia la
> computadora: la base central, la función del celular y la app del celular no cambian. Trae todo lo de la 1.0.21, así
> que se instala esta en lugar de aquella.

- **Salir** (arriba a la derecha) pregunta qué hacer: **Cerrar el sistema** (guarda el respaldo y
  cierra el programa) o **Cambiar de usuario**. En el inicio de sesión está **Cerrar el programa**.
  También se cierra con **Alt+F4**.
- **Varias ventas a la vez:** en la venta hay pestañas (*Ticket 1*, *Ticket 2*…), hasta 30. Con **Nuevo ticket**
  (o **Ctrl+N**) se atiende a otro cliente sin cobrar la venta que se estaba haciendo; **Ctrl+Tab**
  pasa de una a otra. Doble clic (o doble toque) en una pestaña para ponerle nombre (por ejemplo, el del cliente).
  Con muchos tickets, **Ver todos** los muestra completos y se buscan por nombre. Al cobrar, su pestaña se cierra.
- **Ventas sin cobrar:** si se cierra el programa con ventas en las pestañas, pregunta si se dejan.
  Si se dejan, aparecen igual la próxima vez que se abra (también si se fue la luz).
- **Si se va la luz justo mientras se cobra** (o se cierra el programa a la mitad), al volver a abrirlo el programa
  revisa ese cobro solo:
  - Si no alcanzó a guardarse completo, se deshace (también en la central) y el ticket sigue abierto: si el cliente
    ya pagó, se cobra otra vez.
  - Si sí alcanzó a guardarse, el ticket se quita y el programa dice su folio (el ticket se reimprime en
    **Ventas del día**).
  - Una devolución o una cancelación que se quedó a medias también se deshace: se hace otra vez.
  - Lo que pasó queda en una franja amarilla arriba de las ventas hasta que se toca **Entendido**, y al jefe le llega
    como alerta. Lo ya cobrado nunca se pierde. Aun así conviene un **no-break** en cada caja (computadora, módem
    e impresora): con él ni siquiera hace falta lo anterior.
- **Después del corte** la caja queda cerrada: si llega un cliente se puede armar su venta y dejarla
  en su pestaña. Para cobrar, el programa pide abrir la caja otra vez (fondo y tipo de cambio); se
  puede cancelar si solo se quería dejar la venta. También está el botón **Abrir caja**.
- **Abrir la caja:** se escribe el fondo (si abre sin dinero, 0) y a cuánto está el dólar; si no se parece a lo de la
  vez pasada, pregunta si está bien. Si se escribió mal, se arregla en **Corte (F7)** con **Corregir**, junto al fondo.
- **Si hubo ventas en dólares**, en el corte también se cuentan los dólares (si no hay, 0).
- **Si se olvidó el corte**, al día siguiente el programa avisa desde cuándo está abierta la caja y
  pregunta antes de cobrar: **Hacer el corte** (se cuenta el dinero y después se abre la caja de hoy) o
  **Seguir con ese turno** (lo de los dos días sale en un solo corte). También pregunta si la
  computadora se quedó prendida toda la noche. Al que cierra después de la medianoche no le pregunta
  mientras su turno no lleve 10 horas abierto.
- **Escanear con la ventana Cobrar abierta** agrega ese producto a la venta: la ventana se cierra y se
  vuelve a cobrar (**F12**) con el total nuevo. *Venta realizada* no hace falta cerrarla: se quita sola
  al escanear lo del siguiente cliente.
- **Si cambia un precio con la venta ya en la pantalla**, al cobrar el programa dice cuál, cuánto era y cuánto es, y
  pregunta antes de guardar.
- **Producto sin precio** (está en $0.00): al cobrar pregunta si se le pone precio solo en esa venta o si no se cobra. En
  los dos casos le queda avisado al jefe.
- **El sistema dice que no hay, pero lo tienes en la mano:** sí se puede vender. El renglón dice cuánto hay en el sistema y
  al jefe le llega un aviso para que se cuente.
- **Devolver un producto:** en **Ventas del día**, elige la venta (con *Del día* se buscan las de otros días) y toca
  **Devolver productos**: cuántos, por qué y si se puede volver a vender. El programa dice cuánto dinero entregar. Se hace
  en la computadora donde se vendió. **Cancelar venta** sigue siendo para quitar la venta completa antes del corte.
- **Crédito a clientes:** lo autoriza un administrador. También es el único que puede cancelar un abono equivocado.
  Si se cancela una venta a crédito que ya tenía abonos, el programa dice cuánto le queda **a favor** al cliente; para
  regresárselo se cancela su abono (así sale de la caja en el corte). Con dinero a su favor no se le puede dar de baja.
- **Una entrada o salida de efectivo capturada mal** (por ejemplo $500 en lugar de $50) se quita en **Corte (F7)** con
  **Quitar**, mientras no entre en un corte: la quita quien la capturó o un administrador, con el motivo, y le queda
  avisado al jefe. Las que salen de un gasto se cancelan en **Gastos**.
- **Al cancelar una venta** el programa dice qué devolver según cómo pagó: el efectivo, que con tarjeta el reembolso se
  hace en la terminal (no sale de la caja) o que a crédito no hay dinero que devolver.
- **Reimprimir:** el primer ticket de cada venta es el original; los demás dicen **COPIA**.
- **Sin internet** se sigue cobrando igual. Lo primero que se escanee cuando se va la conexión puede tardar unos 3
  segundos; lo demás ya no espera.

## 6. Versiones nuevas

**Opción sencilla:** instala el archivo nuevo encima del anterior, sin desinstalar. Los datos y la
configuración se conservan.

**Opción automática (opcional):** las computadoras descargan solas la versión nueva y la instalan al
cerrar el programa.

1. En Cloudflare → **R2** crea un bucket, por ejemplo `farmacia-actualizaciones`.
2. En el bucket ve a **Settings → Public access** y activa **R2.dev subdomain**. Copia su dirección
   (`https://pub-….r2.dev`).
3. En cada computadora: Configuración → **Opciones avanzadas → Dirección de actualizaciones**, pega
   esa dirección.
4. Con cada versión nueva, sube al bucket los archivos de `dist-escritorio`:
   - `latest.yml`
   - `Farmacia-Instalador-X.Y.Z.exe`
   - `Farmacia-Instalador-X.Y.Z.exe.blockmap`

## 7. Armar una versión nueva (técnico)

1. Sube el número de `"version"` en `escritorio/package.json` (por ejemplo `1.0.1`).
2. En la carpeta del sistema ejecuta `npm run escritorio`.
3. El instalador queda en `dist-escritorio\`.

El armado ocurre en `%LOCALAPPDATA%\farmacia-construccion`, fuera de OneDrive, para no subir a la nube
las herramientas de Electron. El servidor va dentro del programa con el mismo Node.js con el que se
corren las pruebas.

`npm run escritorio -- --carpeta` arma solo la carpeta del programa, sin instalador, para probar más
rápido.
