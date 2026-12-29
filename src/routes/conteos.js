// Inventario: cada farmacia cuenta una vez por semana (de lunes a domingo, el día que pueda) los productos
// de su lista (la arma el jefe), con el celular y sin ver lo que dice el sistema; lo que no cuadra se
// recuenta y lleva motivo. Al terminar, la existencia queda en lo que se contó y el jefe lo revisa en la
// Revisión semanal.
// Las reglas están en supabase/functions/movil/supervision.mjs (las mismas que en la nube).
const express = require('express');
const supervision = require('../supervision');
const { manejar, responderError } = require('../central');

const router = express.Router();
const { compartida } = supervision;

router.use((req, res, next) => {
  try {
    supervision.necesitaCentral('El inventario de la semana');
  } catch (error) {
    return responderError(res, error);
  }
  next();
});

// El inventario de esta semana de la sucursal ("hoy": el que toca ahora); se arma la primera vez que alguien lo abre
router.get('/hoy', manejar(async (req, res) => {
  res.json(await compartida.conteoDeHoy(req.usuario, req.query));
}));

// La lista del inventario de cada farmacia (solo el jefe la arma)
router.get('/lista', manejar(async (req, res) => {
  res.json(await compartida.lista(req.usuario, req.query));
}));

router.post('/lista', manejar(async (req, res) => {
  res.json(await compartida.agregarALista(req.usuario, req.body || {}));
}));

router.post('/lista/quitar', manejar(async (req, res) => {
  res.json(await compartida.quitarDeLista(req.usuario, req.body || {}));
}));

router.get('/lista/producto/:id(\\d+)', manejar(async (req, res) => {
  res.json(await compartida.listasDeProducto(req.usuario, req.params.id));
}));

router.post('/lista/producto', manejar(async (req, res) => {
  res.json(await compartida.cambiarListaProducto(req.usuario, req.body || {}));
}));

// Inventario completo (todo o un departamento): lo empieza y lo cancela el jefe
router.post('/completo', manejar(async (req, res) => {
  res.json(await compartida.iniciarCompleto(req.usuario, req.body || {}));
}));

router.get('/', manejar(async (req, res) => {
  res.json(await compartida.listarConteos(req.usuario, req.query));
}));

// Revisión semanal del jefe (la semana y las 3 anteriores, como la hoja de Excel) y marcarla como revisada
router.get('/semana', manejar(async (req, res) => {
  res.json(await compartida.semana(req.usuario, req.query));
}));

router.post('/semana/revisar', manejar(async (req, res) => {
  res.json(await compartida.revisarSemana(req.usuario, req.body || {}));
}));

router.get('/:id(\\d+)', manejar(async (req, res) => {
  res.json(await compartida.cargarConteo(req.usuario, req.params.id));
}));

router.post('/:id(\\d+)/contar', manejar(async (req, res) => {
  res.json(await compartida.contar(req.usuario, req.params.id, req.body || {}));
}));

router.post('/:id(\\d+)/motivo', manejar(async (req, res) => {
  res.json(await compartida.anotarMotivo(req.usuario, req.params.id, req.body || {}));
}));

router.post('/:id(\\d+)/terminar', manejar(async (req, res) => {
  res.json(await compartida.terminar(req.usuario, req.params.id, req.body || {}));
}));

router.post('/:id(\\d+)/autorizar', manejar(async (req, res) => {
  res.json(await compartida.autorizar(req.usuario, req.params.id, req.body || {}));
}));

router.post('/:id(\\d+)/cancelar', manejar(async (req, res) => {
  res.json(await compartida.cancelarConteo(req.usuario, req.params.id));
}));

module.exports = router;
