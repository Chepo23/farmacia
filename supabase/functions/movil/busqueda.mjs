// Búsqueda de productos por nombre o por código, con la misma regla en las computadoras (src/catalogo.js) y en
// la función del celular. Se busca como se escribe en el mostrador: sin acentos ni eñes ("panales" es PAÑALES),
// con las palabras en cualquier orden y aunque haya otras en medio ("diclofenaco gel" es DICLOFENACO SÓDICO 1%
// GEL), y sin que importe el espacio de la medida ("500mg" es 500 MG). No depende de Deno ni de Node.

export const sinAcentos = (texto) => String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/\s+/g, ' ').trim();

// El mismo código de 12 dígitos puede leerse con un 0 al inicio (13), según cómo esté puesto el lector. Regresa
// el código tal cual y, si lo hay, el otro que es igual.
export function codigosIguales(codigo) {
  const c = String(codigo || '').trim();
  if (/^\d{12}$/.test(c)) return [c, `0${c}`];
  if (/^0\d{12}$/.test(c)) return [c, c.slice(1)];
  return [c];
}

// Agrega a una consulta de la central "que tenga ese código" (o su igual)
export function conCodigo(consulta, codigo) {
  const codigos = codigosIguales(codigo);
  return codigos.length > 1 ? consulta.in('codigo_barras', codigos) : consulta.eq('codigo_barras', codigos[0]);
}

// Qué tan bien corresponde un producto a lo que se busca (0 es lo mejor); null si no es
function comparador(texto) {
  const completo = sinAcentos(texto);
  const palabras = completo.split(' ');
  const codigos = codigosIguales(texto);
  const esMedida = /\d[a-z%]/;
  return (p) => {
    const codigo = p.codigo_barras ? String(p.codigo_barras) : '';
    if (codigo && codigos.includes(codigo)) return codigos.indexOf(codigo);
    const nombre = sinAcentos(p.descripcion);
    if (nombre.includes(completo) || codigo.toLowerCase().includes(completo)) return 2;
    const junto = nombre.replace(/ /g, '');
    return palabras.every((w) => nombre.includes(w) || (esMedida.test(w) && junto.includes(w))) ? 3 : null;
  };
}

const porNombre = new Intl.Collator('es', { sensitivity: 'base', numeric: true });

// Los que sí corresponden a lo que se buscó: primero el código, luego los que traen el texto tal cual y al
// final los que tienen todas las palabras; en cada grupo, por nombre
export function ordenarEncontrados(productos, texto) {
  const parecido = comparador(texto);
  return productos
    .map((p) => ({ p, orden: parecido(p) }))
    .filter((x) => x.orden !== null)
    .sort((a, b) => a.orden - b.orden || porNombre.compare(a.p.descripcion, b.p.descripcion))
    .map((x) => x.p);
}

// ---------- Para preguntarle a la base central (PostgREST) ----------
// Entre comillas, para admitir comas, puntos y paréntesis
const entreComillas = (texto) => `"${texto.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const contiene = (columna, texto) => `${columna}.ilike.${entreComillas(`*${texto}*`)}`;

// Filtro or(): todas las palabras en la descripción (tal como se escribieron), o el código
export function filtroBusqueda(texto) {
  const palabras = String(texto).trim().split(/\s+/).map((w) => contiene('descripcion', w));
  return [
    palabras.length > 1 ? `and(${palabras.join(',')})` : palabras[0],
    contiene('codigo_barras', String(texto).trim()),
    ...codigosIguales(texto).slice(1).map((c) => `codigo_barras.eq.${entreComillas(c)}`),
  ].join(',');
}

// La base no sabe buscar sin acentos: un patrón por palabra con cualquier letra donde podría ir un acento o una
// ñ (y con espacio o sin él en las medidas). Encuentra de más; lo que no corresponde lo quita ordenarEncontrados.
export function patronesSinAcentos(texto) {
  return sinAcentos(texto).split(' ').map((w) => `%${w.replace(/(\d)(?=[a-z%])/g, '$1%').replace(/[aeioun]/g, '_')}%`);
}
