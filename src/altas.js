// Altas en la central que no se deben repetir: sucursales, usuarios, productos, cotizaciones, pedidos y apoyos. Si el
// internet se corta justo al guardar no se sabe si el alta entró, y guardarla otra vez la duplicaba. Por eso cada una
// lleva una marca propia en su fecha de creación y se anota en esta computadora antes de mandarla: al repetirla, primero
// se busca la anterior.
const db = require('./db');
const { ErrorApp, consultar, leer, sb, insistir, unoPorUno, marcaUnica } = require('./central');

const sql = {
  // Pasada una hora ya no es la misma alta que se intenta otra vez: es una nueva que se llama igual
  anteriores: db.prepare(
    "SELECT marca FROM altas_en_duda WHERE tabla = ? AND clave = ? AND creado > datetime('now', 'localtime', '-1 hour') ORDER BY marca"
  ),
  anotar: db.prepare('INSERT INTO altas_en_duda (tabla, clave, marca) VALUES (?, ?, ?)'),
  quitar: db.prepare('DELETE FROM altas_en_duda WHERE tabla = ? AND marca = ?'),
  olvidar: db.prepare('DELETE FROM altas_en_duda WHERE (tabla = ? AND clave = ?) OR creado < datetime(\'now\', \'localtime\', \'-1 day\')'),
};

const EN_DUDA = 'Se cortó el internet justo al guardar y todavía no se sabe si quedó. Cuando vuelva la conexión guárdalo otra vez: '
  + 'primero se revisa, así que no se repite.';

// Da de alta una fila en la central una sola vez.
//   clave: cómo se reconoce que se está repitiendo la misma alta (el nombre, el código)
//   campo: la columna con la fecha de creación, donde va la marca
//   revisar(): lo que se comprueba antes (que no exista ya). Si aquí no hay conexión, no se mandó nada.
//   insertar(marca): la guarda y regresa la fila
//   sirve(fila): si la de un intento anterior sigue como se dejó (no se ha dado de baja ni se ha usado para otra cosa)
//   aMedias(fila): se guardó incompleta; se quita y se empieza otra vez
// Regresa { fila, repetida }: repetida si es la de un intento anterior que sí había entrado.
function altaUnica({ tabla, clave, campo = 'created_at', revisar, insertar, sirve, aMedias = () => false }) {
  const buscar = async (marca) => {
    const { data } = await leer(sb().from(tabla).select('*').eq(campo, marca).limit(1));
    const fila = data && data[0];
    if (fila && aMedias(fila)) await leer(sb().from(tabla).delete().eq('id', fila.id));
    else if (fila && sirve(fila)) return fila;
    return null;
  };
  return unoPorUno(`alta:${tabla}:${clave}`, async () => {
    for (const { marca } of sql.anteriores.all(tabla, clave)) {
      const fila = await buscar(marca);
      if (!fila) continue;
      sql.olvidar.run(tabla, clave);
      return { fila, repetida: true };
    }
    await (revisar ? revisar() : consultar(sb().from(tabla).select('id').limit(1)));
    const marca = marcaUnica();
    sql.anotar.run(tabla, clave, marca);
    let fila;
    try {
      fila = await insertar(marca);
    } catch (error) {
      if (!error.sinConexion) {
        sql.quitar.run(tabla, marca);
        throw error;
      }
      fila = await insistir(() => buscar(marca));
      if (fila === undefined) throw new ErrorApp(EN_DUDA, { status: 503, codigo: 'EN_DUDA', sinConexion: true });
      if (!fila) throw error; // no entró. Se queda anotada, por si llega tarde
    }
    sql.olvidar.run(tabla, clave);
    return { fila, repetida: false };
  });
}

module.exports = { altaUnica };
