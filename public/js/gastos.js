// Gastos de esta farmacia (cualquier usuario): se anotan con la descripción que escriba quien lo pagó; lo
// pagado con dinero de la caja sale en el corte. Se suben solos a la central para la estadística del jefe.
const Gastos = { datos: null };

const gastosHoy = () => new Date().toLocaleDateString('en-CA');
function gastosSumarDias(dia, n) {
  const [a, m, d] = dia.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
}

// Las fechas de cada periodo de la lista
function gastosRango(periodo) {
  const hoy = gastosHoy();
  const primero = `${hoy.slice(0, 8)}01`;
  if (periodo === 'semana') return { desde: gastosSumarDias(hoy, -6), hasta: hoy };
  if (periodo === 'mes_pasado') {
    const fin = gastosSumarDias(primero, -1);
    return { desde: `${fin.slice(0, 8)}01`, hasta: fin };
  }
  return { desde: primero, hasta: hoy };
}

function gastosFecha(texto) {
  const fecha = new Date(String(texto || '').replace(' ', 'T'));
  if (Number.isNaN(fecha.getTime())) return String(texto || '');
  return fecha.toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'short' });
}

async function cargarGastos() {
  const cuerpo = document.getElementById('gastos-cuerpo');
  document.getElementById('gastos-sucursal').textContent = App.usuario?.sucursal ? `· ${App.usuario.sucursal}` : '';
  const { desde, hasta } = gastosRango(document.getElementById('gastos-periodo').value);
  try {
    Gastos.datos = await api(`/api/gastos?desde=${desde}&hasta=${hasta}`);
  } catch (error) {
    cuerpo.innerHTML = `<tr><td colspan="6" class="texto-suave">${escaparHtml(error.message)}</td></tr>`;
    return;
  }
  const d = Gastos.datos;
  document.getElementById('gastos-total').textContent = dinero(d.total);
  document.getElementById('gastos-num').textContent = d.gastos.filter((g) => !g.cancelado).length;
  document.getElementById('gasto-sugerencias').innerHTML = d.descripciones.map((x) => `<option value="${escaparHtml(x)}"></option>`).join('');
  const fecha = document.getElementById('gasto-fecha');
  fecha.max = d.hoy;
  fecha.min = gastosSumarDias(d.hoy, -31);
  if (!fecha.value) fecha.value = d.hoy;
  cuerpo.innerHTML = d.gastos.map((g) => `<tr class="${g.cancelado ? 'fila-cancelada' : ''}">
      <td style="white-space:nowrap">${escaparHtml(gastosFecha(g.fecha))}</td>
      <td>${escaparHtml(g.descripcion)}${g.cancelado ? `<small class="texto-suave"> · cancelado${g.motivo_cancelacion ? `: ${escaparHtml(g.motivo_cancelacion)}` : ''}</small>` : ''}</td>
      <td class="num">${dinero(g.monto)}</td>
      <td>${g.forma_pago === 'caja' ? 'Con dinero de la caja' : 'Aparte'}</td>
      <td>${escaparHtml(g.usuario)}</td>
      <td>${g.se_puede_cancelar ? `<button class="boton chico peligro-suave" data-cancelar-gasto="${g.id}">Cancelar</button>` : ''}</td>
    </tr>`).join('') || '<tr><td colspan="6" class="texto-suave">No hay gastos anotados en estos días.</td></tr>';
}

document.getElementById('form-gasto').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = document.getElementById('gasto-error');
  error.hidden = true;
  const descripcion = document.getElementById('gasto-descripcion');
  const monto = document.getElementById('gasto-monto');
  const fecha = document.getElementById('gasto-fecha');
  const forma = document.querySelector('input[name="gasto-forma"]:checked')?.value || 'aparte';
  try {
    await api('/api/gastos', { method: 'POST', body: { descripcion: descripcion.value, monto: monto.value, fecha: fecha.value, forma_pago: forma } });
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
    return;
  }
  aviso(`Gasto guardado: ${dinero(Number(monto.value))} · ${descripcion.value.trim()}${forma === 'caja' ? ' (sale en el corte)' : ''}`, 'exito');
  descripcion.value = '';
  monto.value = '';
  fecha.value = Gastos.datos?.hoy || gastosHoy();
  document.querySelector('input[name="gasto-forma"][value="aparte"]').checked = true;
  descripcion.focus();
  cargarGastos();
});

// Si se paga con dinero de la caja, es de hoy
document.querySelectorAll('input[name="gasto-forma"]').forEach((r) => r.addEventListener('change', () => {
  if (r.checked && r.value === 'caja') document.getElementById('gasto-fecha').value = Gastos.datos?.hoy || gastosHoy();
}));

document.getElementById('gastos-periodo').addEventListener('change', cargarGastos);

document.getElementById('gastos-cuerpo').addEventListener('click', (e) => {
  const boton = e.target.closest('[data-cancelar-gasto]');
  if (!boton) return;
  const g = Gastos.datos.gastos.find((x) => x.id === Number(boton.dataset.cancelarGasto));
  if (!g) return;
  const modal = abrirModal(`
    <h3>Cancelar gasto</h3>
    <p><b>${dinero(g.monto)}</b> · ${escaparHtml(g.descripcion)}${g.forma_pago === 'caja' ? '. El dinero regresa a la caja para el corte.' : ''}</p>
    <label>¿Por qué se cancela? <input type="text" id="gasto-motivo" maxlength="200" placeholder="Por ejemplo: se anotó dos veces"></label>
    <div id="gasto-cancelar-error" class="mensaje-error" hidden></div>
    <div class="pie">
      <button class="boton" id="gasto-no">No cancelar</button>
      <button class="boton peligro" id="gasto-si">Cancelar el gasto</button>
    </div>`);
  modal.querySelector('#gasto-no').addEventListener('click', cerrarModal);
  modal.querySelector('#gasto-si').addEventListener('click', async () => {
    try {
      await api(`/api/gastos/${g.id}/cancelar`, { method: 'POST', body: { motivo: modal.querySelector('#gasto-motivo').value } });
      cerrarModal();
      aviso('Gasto cancelado', 'exito');
      cargarGastos();
    } catch (err) {
      const error = modal.querySelector('#gasto-cancelar-error');
      error.textContent = err.message;
      error.hidden = false;
    }
  });
});

App.alMostrarSeccion.gastos = () => {
  cargarGastos();
  document.getElementById('gasto-descripcion').focus();
};
