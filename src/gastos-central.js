// Gastos de todas las farmacias para el jefe en esta computadora (la estadística y agregar o cancelar los
// suyos), con las mismas reglas que el celular: el código vive en supabase/functions/movil/gastos.mjs.
const { ErrorApp, consultar, sb } = require('./central');
const supervision = require('./supervision');
const { crearGastosCentral } = require('../supabase/functions/movil/gastos.mjs');

module.exports = crearGastosCentral({
  sb,
  consultar,
  ErrorApp,
  fechas: supervision.compartida,
  // La misma hora con la que esta computadora guarda sus ventas
  zona: process.env.FARMACIA_ZONA_HORARIA || Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Hermosillo',
});
