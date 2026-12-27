const { createClient } = require('@supabase/supabase-js');

const url = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

// Sin internet una consulta no debe congelar la caja: se corta a los pocos segundos
// y no se reintenta (el inventario tiene su propia cola de reintentos).
const TIEMPO_LIMITE_MS = Number(process.env.SUPABASE_TIMEOUT_MS) || 8000;

// Qué hora es en la central. Sirve para comparar lo que se vendió aquí sin internet con lo que se contó allá
// mientras tanto, aunque el reloj de esta computadora esté mal. La respuesta trae la hora (sin fracciones) de
// algún momento entre que se pidió y que llegó: si cae ahí, con 2 segundos de margen, los relojes están iguales.
const reloj = { diferencia: null }; // milisegundos que hay que sumarle al de aquí (null: todavía no contesta)

async function pedir(...argumentos) {
  const inicio = Date.now();
  const respuesta = await fetch(...argumentos);
  const hora = Date.parse(respuesta.headers.get('date') || '');
  // Solo si contestó la base (y no, por ejemplo, la página de entrada de un wifi)
  if (respuesta.ok && Number.isFinite(hora) && !/html/i.test(respuesta.headers.get('content-type') || '')) {
    const diferencia = hora - Math.min(Math.max(hora, inicio), Date.now());
    reloj.diferencia = Math.abs(diferencia) < 2000 ? 0 : diferencia;
  }
  return respuesta;
}

function createClientWithKey(key) {
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    db: { timeout: TIEMPO_LIMITE_MS, retry: false },
    global: { fetch: pedir },
  });
}

const supabaseAnon = createClientWithKey(anonKey);
const supabaseAdmin = createClientWithKey(serviceKey) || supabaseAnon;

module.exports = {
  supabaseAnon,
  supabaseAdmin,
  hasSupabase: Boolean(url && (anonKey || serviceKey)),
  reloj,
};
