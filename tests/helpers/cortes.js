'use strict';
/**
 * El internet de una sola computadora, que se corta justo cuando esa computadora manda algo a la central.
 *
 *   const internet = await internetPropio(central);
 *   const servidor = await iniciarServidor({ nombre: 'norte', centralUrl: internet.url });
 *   internet.cortarAl((peticion) => peticion.startsWith('PATCH apoyos '), { llega: true });
 *   internet.cortar();   // en este momento
 *   internet.vuelve();
 *
 * peticion: "PATCH apoyos {...lo que lleva...}". Las consultas (GET) no cuentan.
 * llega: true, la central lo guarda pero la respuesta no regresa; false, no alcanza a entrar.
 * breve: el internet regresa luego luego.
 */
async function internetPropio(central) {
  const puerta = await central.otraPuerta();
  return {
    url: puerta.url,
    cortarAl(cuando, { llega, breve = false }) {
      let cortado = false;
      const filtro = (metodo, ruta, cuerpo) => {
        if (cortado || metodo === 'GET' || !cuando(`${metodo} ${ruta.split('?')[0].replace('/rest/v1/', '')} ${cuerpo}`)) return false;
        cortado = true;
        if (!breve) puerta.simularCaida(true);
        return true;
      };
      if (llega) central.perderRespuesta(filtro);
      else central.simularFalla({ status: 503, cuerpo: '' }, filtro);
    },
    cortar() { puerta.simularCaida(true); },
    vuelve() {
      central.perderRespuesta(null);
      central.simularFalla(null);
      puerta.simularCaida(false);
    },
  };
}

module.exports = { internetPropio };
