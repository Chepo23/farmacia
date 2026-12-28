# Inyecciones: cócteles y venta por caja

Desde la versión 1.0.11 (el cóctel cambió en la 1.0.14: ahora se arma en la caja). Resuelve dos cosas
que pasan con las inyecciones:

1. Hay ampolletas que llegan en caja con un solo código (el de la caja) y se venden sueltas.
2. El **cóctel** (varias ampolletas para una sola inyección) tiene su propio precio, distinto a la suma
   de las ampolletas por separado, y cada ampolleta puede ser de una marca distinta.

En los dos casos el inventario se lleva **en piezas** (ampolletas, jeringas, agujas) y descuenta
exactamente lo que se usó.

---

## Lo que llega en caja y se vende suelto

Ejemplo: ketorolaco, caja con 3 ampolletas, un solo código de barras.

**Darlo de alta o corregirlo (central):** en **Productos → Editar**:

- **Precio de venta**: el de **una ampolleta suelta** (ej. $30).
- **Piezas por caja**: cuántas trae la caja (ej. 3).
- **Precio de la caja completa**: lo que cuesta la caja cerrada (ej. $80).

**Ojo con la existencia que ya tenía:** desde que se le ponen piezas por caja, su existencia se cuenta
en **piezas**. Si estaba en cajas (por ejemplo, venía así de Eleventa), corrígela: 4 cajas = 12 piezas
(Productos → Inventario → Ajuste). Lo más fácil es pedir un **inventario completo** del departamento de
inyectables después de poner las cajas.

**En la caja (venta):**

- Se escanea el código de la caja y entra **una ampolleta suelta** a su precio.
- Para vender la **caja completa**, toca en ese renglón **Vender caja c/3 · $80**. El renglón queda en
  cajas (la cantidad son cajas) y descuenta las 3 piezas. Para regresarlo a suelta toca **Vender suelta**.
- Si se lleva una caja y una suelta, escanea otra vez: la suelta queda en otro renglón.
- La existencia se revisa en piezas: con 4 ampolletas, al vender 2 cajas (serían 6) avisa que en el sistema no alcanzan.
  Si las tienes en la mano sí se venden, y el jefe recibe un aviso.

**Al recibir con el celular:** cada escaneo de la caja suma **sus 3 piezas**; los botones **+** y **−**
suben o bajan de caja en caja. Con *Preguntar la cantidad al escanear*, pregunta **cuántas cajas** llegaron.

**Al contar (inventario):** se cuentan **piezas**, no cajas: 2 cajas cerradas y 1 ampolleta suelta = 7.
La app lo recuerda en esos productos (*caja c/3: cuenta piezas*).

**Abrir una caja nueva** cuando se acaban las sueltas no se registra en ningún lado: el sistema ya lleva
las piezas, así que no hay nada que ajustar.

Lo que trae **una sola ampolleta con su propio código** (como la dexametasona) es un producto normal:
no se le pone caja.

---

## Cócteles

Desde la 1.0.14 el cóctel **se arma en la caja**: no hay que dar de alta cócteles en Productos.

### Cobrarlo en la caja

1. Toca el botón **Cóctel (F10)** del panel de la derecha de la venta (debajo de *Artículo común*), o la
   tecla **F10**.
2. La ventana ya trae la **inyección de siempre**: *AMCEF I.M 1G 3.5ML*, *DEXAMETASONA AMP. AMSA* y
   *EUCALIPTINE AMP* (un clic en *Inyección de siempre* la quita o la vuelve a poner).
3. Para cambiar algo: quita un producto con la **X** y busca otro escribiendo su nombre o su código
   (**Enter** o clic para agregarlo). Por ejemplo, para el de lincomicina quita el AMCEF y agrega la
   lincomicina. La **jeringa** y la **aguja** van incluidas: agrégalas aquí si se usaron.
4. Elige el precio del cóctel: **$150**, **$200** (viene elegido) o **$250**. La aplicación no se cobra.
5. **Enter** (o *Agregar al ticket*). En la venta aparece **Cóctel $200.00** con lo que lleva debajo,
   una pieza de cada cosa (si lleva dos de algo, cambia la cantidad en el ticket). **Quitar cóctel** lo
   deshace: lo que llevaba queda a su precio normal.
6. Cobra como siempre (**F12**). El ticket dice *Cóctel $200.00* e *Incluye: …*.

Si falta existencia de algo, la ventana lo dice y no agrega nada. Lo que el cliente se lleva aparte se
escanea normal, fuera del cóctel.

**La inyección de siempre se busca por su nombre exacto** en el catálogo. Si alguno de esos productos se
renombra en Productos, la ventana avisa *No se encontró en el catálogo: …*; se puede agregar con el
buscador y hay que avisar al técnico para que actualice el nombre. Los precios ($150, $200 y $250) también
los cambia el técnico.

Los productos marcados como *cóctel* de antes ya no hacen falta: si se escanea uno, se abre la ventana
del cóctel.

### Qué pasa con el inventario y los reportes

- El inventario descuenta **exactamente** lo que se escaneó. Si se cancela la venta, todo regresa.
- En los reportes cada ampolleta aparece con **su parte** del precio del cóctel (repartido según su
  precio normal), así la utilidad sale bien. En la central la descripción dice *(Cóctel)*.
- El historial de ventas marca cada renglón con su cóctel.

---

## Para el técnico

- La base central necesita las columnas `productos.piezas_caja`, `productos.precio_caja`,
  `productos.es_coctel` y `conteo_detalle.piezas_caja` (ya están en `supabase/schema.sql`).
- El orden para actualizar: **1)** la base central, **2)** la función `movil`, **3)** la app del
  celular y **4)** el programa de cada computadora (1.0.11). Las computadoras con versiones anteriores
  siguen funcionando con la base ya actualizada.
- La venta manda cada renglón con `caja: true` (cantidad en cajas) o con `coctel: { id: null, grupo, precio }`
  (precio 150, 200 o 250; los de antes mandaban `{ id, grupo }` con el producto cóctel del catálogo); el
  servidor pone los precios, reparte el del cóctel y revisa la existencia en piezas.
- Los nombres de la inyección de siempre y los precios están en `public/js/venta.js` (`COCTEL_DE_SIEMPRE`,
  `COCTEL_PRECIOS`) y los precios permitidos también en `src/routes/ventas.js` (`PRECIOS_COCTEL`).
