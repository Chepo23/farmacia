// Recomendaciones para el jefe en esta computadora (qué pedir, lo más vendido, lo que sube y baja, lo
// que no se mueve y la temporada), con las mismas reglas que el celular: el código vive en
// supabase/functions/movil/recomendaciones.mjs y aquí se conecta con la central.
const { ErrorApp, consultar, sb } = require('./central');
const supervision = require('./supervision');
const { crearRecomendaciones } = require('../supabase/functions/movil/recomendaciones.mjs');

module.exports = crearRecomendaciones({
  sb,
  consultar,
  ErrorApp,
  fechas: supervision.compartida,
  // La misma hora con la que esta computadora guarda sus ventas
  zona: process.env.FARMACIA_ZONA_HORARIA || Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Hermosillo',
});
