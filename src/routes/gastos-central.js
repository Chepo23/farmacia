// Gastos de todas las farmacias para el jefe: la estadística, y agregar o cancelar los que él anota. Las
// reglas están en supabase/functions/movil/gastos.mjs, las mismas que usa el celular.
const express = require('express');
const supervision = require('../supervision');
const gastos = require('../gastos-central');
const { manejar } = require('../central');

const router = express.Router();

router.get('/resumen', manejar(async (req, res) => {
  supervision.necesitaCentral('Los gastos de todas las farmacias');
  res.json(await gastos.resumen(req.usuario, req.query));
}));

router.post('/', manejar(async (req, res) => {
  supervision.necesitaCentral('Los gastos de todas las farmacias');
  res.json(await gastos.agregar(req.usuario, req.body || {}, { origen: 'computadora' }));
}));

router.post('/:id(\\d+)/cancelar', manejar(async (req, res) => {
  supervision.necesitaCentral('Los gastos de todas las farmacias');
  res.json(await gastos.cancelar(req.usuario, req.params.id, req.body || {}, { origen: 'computadora' }));
}));

module.exports = router;
