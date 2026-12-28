// Lista global de departamentos (se usa en el formulario de producto en todas las sucursales).
// Con Supabase se guardan en la central; sin Supabase, en SQLite.
const express = require('express');
const db = require('../db');
const { requiereAdmin } = require('../auth');
const bitacora = require('../bitacora');
const { modoCentral, centralDisponible, consultar, leer, sb, manejar } = require('../central');

const router = express.Router();

function guardarLocal(departamento) {
  db.prepare(
    `INSERT INTO departamentos (id, nombre, activo) VALUES (?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET nombre = excluded.nombre, activo = excluded.activo`
  ).run(departamento.id, departamento.nombre, departamento.activo === false ? 0 : 1);
}

function locales() {
  return db.prepare('SELECT id, nombre FROM departamentos WHERE activo = 1 ORDER BY nombre').all();
}

router.get('/', manejar(async (req, res) => {
  if (!modoCentral() || !centralDisponible()) return res.json(locales());
  try {
    const { data } = await leer(sb().from('departamentos').select('id,nombre,activo').order('nombre'));
    db.transaction(() => {
      for (const departamento of data || []) {
        // Un departamento local con el mismo nombre pero otro id se reemplaza por el de la central
        db.prepare('DELETE FROM departamentos WHERE nombre = ? AND id <> ?').run(departamento.nombre, departamento.id);
        guardarLocal(departamento);
      }
    })();
    return res.json((data || []).filter((d) => d.activo !== false).map((d) => ({ id: d.id, nombre: d.nombre })));
  } catch (error) {
    if (!error.sinConexion) console.error('No se pudieron cargar departamentos de la central:', error.message);
    return res.json(locales());
  }
}));

// El mismo nombre aunque cambien mayúsculas, acentos o espacios ("analgesicos" y "Analgésicos" son el mismo)
const claveDepartamento = (texto) => String(texto || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

router.post('/', requiereAdmin, manejar(async (req, res) => {
  const nombre = String(req.body?.nombre || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!nombre) return res.status(400).json({ error: 'El nombre es obligatorio' });
  const clave = claveDepartamento(nombre);
  if (modoCentral()) {
    const { data: todos } = await consultar(sb().from('departamentos').select('id,nombre,activo').order('id'));
    const iguales = (todos || []).filter((d) => claveDepartamento(d.nombre) === clave);
    const activo = iguales.find((d) => d.activo !== false);
    if (activo) return res.status(400).json({ error: `Ya existe el departamento "${activo.nombre}"` });
    const existente = iguales;
    if (existente && existente[0]) {
      const { data } = await consultar(sb().from('departamentos').update({ activo: true }).eq('id', existente[0].id).select('id,nombre,activo'));
      guardarLocal(data[0]);
      return res.json({ ok: true, id: data[0].id });
    }
    const { data } = await consultar(sb().from('departamentos').insert({ nombre, activo: true }).select('id,nombre,activo'));
    guardarLocal(data[0]);
    return res.json({ ok: true, id: data[0].id });
  }
  const iguales = db.prepare('SELECT id, nombre, activo FROM departamentos ORDER BY id').all().filter((d) => claveDepartamento(d.nombre) === clave);
  const activoLocal = iguales.find((d) => d.activo);
  if (activoLocal) return res.status(400).json({ error: `Ya existe el departamento "${activoLocal.nombre}"` });
  const existente = iguales[0];
  if (existente) {
    db.prepare('UPDATE departamentos SET activo = 1 WHERE id = ?').run(existente.id);
    return res.json({ ok: true, id: existente.id });
  }
  const id = db.prepare('INSERT INTO departamentos (nombre) VALUES (?)').run(nombre).lastInsertRowid;
  res.json({ ok: true, id });
}));

async function buscarDepartamento(filtro) {
  if (modoCentral()) {
    let consulta = sb().from('departamentos').select('id,nombre,activo');
    consulta = filtro.id != null ? consulta.eq('id', filtro.id) : consulta.ilike('nombre', filtro.nombre);
    const { data } = await consultar(consulta.limit(1));
    return data && data[0] ? { id: Number(data[0].id), nombre: data[0].nombre, activo: data[0].activo !== false } : null;
  }
  const fila = filtro.id != null
    ? db.prepare('SELECT id, nombre, activo FROM departamentos WHERE id = ?').get(filtro.id)
    : db.prepare('SELECT id, nombre, activo FROM departamentos WHERE nombre = ? COLLATE NOCASE').get(filtro.nombre);
  return fila ? { id: Number(fila.id), nombre: fila.nombre, activo: Boolean(fila.activo) } : null;
}

// Los productos que tienen ese departamento (también los dados de baja, para que ninguno se quede con él)
async function contarProductos(nombre, { soloActivos = false } = {}) {
  if (modoCentral()) {
    let consulta = sb().from('productos').select('id', { count: 'exact', head: true }).eq('departamento', nombre);
    if (soloActivos) consulta = consulta.eq('activo', true);
    const { count } = await consultar(consulta);
    return count || 0;
  }
  return db.prepare(`SELECT COUNT(*) AS n FROM productos WHERE departamento = ? AND id <> 0${soloActivos ? ' AND activo = 1' : ''}`).get(nombre).n;
}

// Antes de eliminarlo: cuántos productos lo usan (para preguntar a qué departamento pasarlos)
router.get('/:id/uso', requiereAdmin, manejar(async (req, res) => {
  const departamento = await buscarDepartamento({ id: Number(req.params.id) });
  if (!departamento) return res.status(404).json({ error: 'Departamento no encontrado' });
  res.json({ id: departamento.id, nombre: departamento.nombre, productos: await contarProductos(departamento.nombre, { soloActivos: true }) });
}));

// Eliminar un departamento. Con pasar_a, sus productos pasan a ese departamento ('' = sin departamento);
// sin pasar_a (versiones anteriores del programa) se quedan con el nombre que tenían.
router.delete('/:id', requiereAdmin, manejar(async (req, res) => {
  const id = Number(req.params.id);
  const departamento = await buscarDepartamento({ id });
  if (!departamento) return res.status(404).json({ error: 'Departamento no encontrado' });
  const pedido = req.body && req.body.pasar_a != null ? String(req.body.pasar_a).trim() : null;
  let destino = '';
  if (pedido) {
    const elegido = await buscarDepartamento({ nombre: pedido });
    if (!elegido || !elegido.activo || elegido.id === id) return res.status(400).json({ error: 'Elige otro departamento de la lista' });
    destino = elegido.nombre;
  }
  let movidos = 0;
  if (pedido !== null) {
    movidos = await contarProductos(departamento.nombre, { soloActivos: true }); // los que se ven; también pasan los dados de baja
    if (modoCentral()) {
      await consultar(sb().from('productos').update({ departamento: destino, updated_at: new Date().toISOString() }).eq('departamento', departamento.nombre));
    }
    db.prepare('UPDATE productos SET departamento = ? WHERE departamento = ? AND id <> 0').run(destino, departamento.nombre);
  }
  if (modoCentral()) await consultar(sb().from('departamentos').update({ activo: false }).eq('id', id));
  db.prepare('UPDATE departamentos SET activo = 0 WHERE id = ?').run(id);
  bitacora.registrar({
    usuario: req.usuario,
    tipo: 'departamento_baja',
    descripcion: pedido === null ? departamento.nombre : `${departamento.nombre}: ${movidos} producto(s) pasaron a ${destino || 'sin departamento'}`,
    detalle: { departamento_id: id, departamento: departamento.nombre, pasar_a: pedido === null ? null : destino, productos: movidos },
  });
  res.json({ ok: true, movidos, pasar_a: destino });
}));

module.exports = router;
