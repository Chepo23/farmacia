// Recomendaciones para el jefe: qué pedir y cómo se está vendiendo cada producto. Las reglas están en
// supabase/functions/movil/recomendaciones.mjs, las mismas que usa el celular.
const express = require('express');
const supervision = require('../supervision');
const recomendaciones = require('../recomendaciones');
const { manejar } = require('../central');

const router = express.Router();

router.get('/', manejar(async (req, res) => {
  supervision.necesitaCentral('Las recomendaciones');
  res.json(await recomendaciones.calcular(req.usuario, req.query));
}));

router.get('/producto/:id(\\d+)', manejar(async (req, res) => {
  supervision.necesitaCentral('Las recomendaciones');
  res.json(await recomendaciones.producto(req.usuario, req.params.id, req.query));
}));

module.exports = router;
