// Corte de caja: lo vendido en el turno, el efectivo que debe haber y el que se contó
const Corte = { pendiente: null };

const conMayuscula = (texto) => texto.charAt(0).toUpperCase() + texto.slice(1);

// Lo contado menos lo esperado, en pesos y en dólares (null = falta contarlo)
function diferenciasDelCorte() {
  const p = Corte.pendiente || {};
  const contado = document.getElementById('corte-contado').value;
  const usd = document.getElementById('corte-usd-contado').value;
  const resta = (valor, esperado) => Math.round((Number(valor) - (Number(esperado) || 0)) * 100) / 100;
  return {
    pesos: contado === '' ? null : resta(contado, p.efectivo_esperado),
    usd: !(p.usd_recibidos > 0) ? 0 : usd === '' ? null : resta(usd, p.usd_recibidos),
  };
}

// "faltan $50.00 y 5.00 USD", "sobran $20.00"... Vacío si todo cuadra.
function textoDiferencias(pesos, usd) {
  const lista = [[Number(pesos) || 0, dinero], [Number(usd) || 0, enDolares]];
  const con = (signo) => lista.filter(([n]) => Math.abs(n) >= 0.005 && Math.sign(n) === signo).map(([n, escribir]) => escribir(Math.abs(n))).join(' y ');
  return [con(-1) && `faltan ${con(-1)}`, con(1) && `sobran ${con(1)}`].filter(Boolean).join(', ');
}

function pintarDiferencia() {
  const el = document.getElementById('corte-diferencia');
  const { pesos, usd } = diferenciasDelCorte();
  if (!Corte.pendiente || pesos === null) {
    el.hidden = true;
    return;
  }
  const texto = textoDiferencias(pesos, usd);
  const faltaContar = usd === null ? 'Falta contar los dólares' : '';
  el.hidden = false;
  el.className = `diferencia-corte ${pesos < -0.005 || usd < -0.005 ? 'faltante' : texto || faltaContar ? 'sobrante' : 'cuadra'}`;
  el.textContent = [texto && conMayuscula(texto), faltaContar].filter(Boolean).join('. ') || 'La caja cuadra exacto ✔';
}

async function cargarCorte() {
  try {
    const [pendiente, movimientos, cortes] = await Promise.all([
      api('/api/cortes/pendiente'),
      api('/api/cortes/movimientos'),
      api('/api/cortes'),
    ]);
    Corte.pendiente = pendiente;
    const p = pendiente;
    const poner = (id, texto) => { document.getElementById(id).textContent = texto; };
    const abrio = p.apertura_fecha ? fechaHora(String(p.apertura_fecha).replace(' ', 'T')) || p.apertura_fecha.slice(0, 16) : '';
    poner('corte-apertura', p.apertura_fecha ? `Caja abierta desde el ${abrio} · dólar a ${dinero(p.tipo_cambio)}` : 'Sin apertura de caja');
    document.getElementById('boton-corregir-apertura').hidden = !p.apertura_fecha;
    poner('corte-num', p.num_ventas);
    poner('corte-efectivo', dinero(p.efectivo));
    poner('corte-tarjeta', dinero(p.tarjeta));
    poner('corte-credito', dinero(p.credito));
    poner('corte-dolares', dinero(p.dolares));
    poner('corte-usd', p.usd_recibidos ? `(${p.usd_recibidos.toFixed(2)} USD)` : '');
    poner('corte-abonos', dinero(p.abonos));
    poner('corte-canceladas', p.num_canceladas ? `${p.num_canceladas} (${dinero(p.total_canceladas)})` : '0');
    poner('corte-devoluciones', p.num_devoluciones ? `${p.num_devoluciones} (${dinero(p.total_devoluciones)})` : '0');
    poner('corte-devoluciones-efectivo', dinero(p.devoluciones_efectivo));
    poner('corte-fondo', dinero(p.fondo_caja));
    poner('corte-efectivo-caja', dinero(p.efectivo));
    poner('corte-abonos-efectivo', dinero(p.abonos_efectivo));
    poner('corte-entradas', dinero(p.entradas_efectivo));
    poner('corte-salidas', dinero(p.salidas_efectivo));
    poner('corte-cambio-dolares', dinero(p.cambio_dolares));
    poner('corte-esperado', dinero(p.efectivo_esperado));
    const usd = document.getElementById('etiqueta-usd-contado');
    usd.hidden = !(p.usd_recibidos > 0);
    if (!usd.hidden && document.getElementById('corte-usd-contado').value === '') {
      document.getElementById('corte-usd-contado').placeholder = `Se esperan ${p.usd_recibidos.toFixed(2)} USD`;
    }
    pintarDiferencia();

    // Una capturada mal se quita (quien la capturó o un administrador); las de un gasto se cancelan en Gastos
    const puedeQuitar = (m) => !m.de_otro_lado && (App.usuario.rol === 'admin' || Number(m.usuario_id) === Number(App.usuario.id));
    Corte.movimientos = movimientos;
    document.getElementById('cuerpo-movimientos-caja').innerHTML = movimientos
      .map((m) => `<tr>
        <td>${escaparHtml(String(m.fecha).slice(11, 16))}</td>
        <td>${m.tipo === 'entrada' ? '<span class="chip ok">Entrada</span>' : '<span class="chip cancelada">Salida</span>'}</td>
        <td>${escaparHtml(m.concepto)}</td>
        <td>${escaparHtml(m.usuario)}</td>
        <td class="num">${dinero(m.monto)}</td>
        <td>${puedeQuitar(m) ? `<button class="boton chico peligro-suave" data-quitar-movimiento="${m.id}" title="Se capturó mal: quitarla">Quitar</button>` : ''}</td>
      </tr>`)
      .join('') || '<tr><td colspan="6" class="vacio">Sin entradas ni salidas de efectivo en este turno</td></tr>';

    document.getElementById('cuerpo-departamentos-corte').innerHTML = (p.departamentos || [])
      .map((d) => `<tr><td>${escaparHtml(d.departamento)}</td><td class="num">${d.piezas}</td><td class="num">${dinero(d.total)}</td></tr>`)
      .join('') || '<tr><td colspan="3" class="vacio">Sin ventas en este turno</td></tr>';
    pintarEstadisticas(p.estadisticas, p.num_ventas);

    document.getElementById('cuerpo-por-cajero').innerHTML = (p.por_cajero || [])
      .map((c) => `<tr><td>${escaparHtml(c.cajero)}</td><td class="num">${c.num_ventas}</td><td class="num">${dinero(c.total)}</td></tr>`)
      .join('') || '<tr><td colspan="3" class="vacio">Sin ventas en este turno</td></tr>';

    document.getElementById('cuerpo-cortes').innerHTML = cortes
      .map((c) => {
        const contado = c.efectivo_esperado || c.efectivo_contado ? dinero(c.efectivo_contado) : '—';
        const diferencia = Number(c.diferencia) || 0;
        const usd = Math.round(((Number(c.usd_contado) || 0) - (Number(c.total_usd) || 0)) * 100) / 100;
        return `<tr>
          <td>${escaparHtml(String(c.fecha).slice(0, 16))}</td>
          <td>${escaparHtml(c.usuario)}</td>
          <td class="num">${c.num_ventas}</td>
          <td class="num">${c.efectivo_esperado ? dinero(c.efectivo_esperado) : '—'}</td>
          <td class="num">${contado}</td>
          <td class="num ${diferencia < -0.005 ? 'texto-rojo' : diferencia > 0.005 ? 'texto-verde' : ''}">${c.efectivo_esperado ? dinero(diferencia) : '—'}
            ${usd ? `<br><small class="${usd < 0 ? 'texto-rojo' : 'texto-verde'}">${enDolares(usd)}</small>` : ''}</td>
          <td><button class="boton chico" data-corte="${c.id}" title="Reimprimir corte"><svg class="icono"><use href="#i-imprimir"/></svg></button></td>
        </tr>`;
      })
      .join('') || '<tr><td colspan="7" class="vacio">Todavía no hay cortes</td></tr>';
  } catch (err) {
    aviso(err.message, 'error');
  }
}

// Utilidad bruta (solo de lo que tiene costo registrado), ticket promedio y lo más vendido
function pintarEstadisticas(e, numVentas) {
  const caja = document.getElementById('corte-estadisticas');
  if (!e || !numVentas) {
    caja.innerHTML = '<p class="vacio">Sin ventas en este turno</p>';
    return;
  }
  const dato = (titulo, valor, detalle = '') => `<div class="dato-estadistica"><small>${titulo}</small><b>${valor}</b>${detalle ? `<span>${detalle}</span>` : ''}</div>`;
  caja.innerHTML = `
    <div class="datos-estadistica">
      ${dato('Utilidad bruta', dinero(e.utilidad_bruta), `${Number(e.margen).toFixed(1)}% de margen`)}
      ${dato('Ticket promedio', dinero(e.ticket_promedio), `${numVentas} venta(s)`)}
      ${dato('Venta más alta', dinero(e.venta_mayor))}
      ${dato('Artículos vendidos', e.piezas)}
    </div>
    ${e.vendido_sin_costo ? `<p class="aclaracion">La utilidad no cuenta ${dinero(e.vendido_sin_costo)} vendidos sin costo registrado (por ejemplo, artículos comunes). Captura el costo de esos productos para que salga completa.</p>` : ''}
    ${e.ventas_precio_especial ? `<p class="aclaracion">Precio cambiado en ${e.ventas_precio_especial} venta(s)${e.descuentos ? `: se descontaron ${dinero(e.descuentos)}` : ''}.</p>` : ''}
    ${(e.mas_vendidos || []).length ? `<h4 class="subtitulo-corte">Lo más vendido</h4>
      <table class="tabla-simple">${e.mas_vendidos.map((m) => `<tr><td>${escaparHtml(m.descripcion)}</td><td class="num">${m.piezas} pza.</td><td class="num">${dinero(m.total)}</td></tr>`).join('')}</table>` : ''}`;
}

document.getElementById('cuerpo-movimientos-caja').addEventListener('click', async (e) => {
  const boton = e.target.closest('[data-quitar-movimiento]');
  if (!boton) return;
  const m = (Corte.movimientos || []).find((x) => Number(x.id) === Number(boton.dataset.quitarMovimiento));
  if (!m) return;
  const motivo = await pedirTexto({
    titulo: `Quitar la ${m.tipo} de ${dinero(m.monto)}`,
    mensaje: `"${m.concepto}". El efectivo esperado ${m.tipo === 'entrada' ? 'baja' : 'sube'} ${dinero(m.monto)}. Queda anotado en el registro de cambios.`,
    etiqueta: 'Motivo (por ejemplo: se capturó $500 y eran $50)',
    boton: 'Quitar',
  });
  if (motivo === null) return;
  try {
    await api(`/api/cortes/movimientos/${m.id}/quitar`, { method: 'POST', body: { motivo } });
    aviso(`Se quitó la ${m.tipo} de ${dinero(m.monto)}`, 'exito');
  } catch (err) {
    aviso(err.message, 'error', 6000);
  }
  cargarCorte();
});

async function movimientoDeCaja(tipo) {
  if (!App.apertura) {
    await pedirApertura({ cancelable: true });
    if (!App.apertura) return;
    cargarCorte();
  }
  const concepto = await pedirTexto({
    titulo: tipo === 'entrada' ? 'Entrada de efectivo' : 'Salida de efectivo',
    mensaje: tipo === 'entrada'
      ? 'Dinero que entra a la caja y no es una venta (por ejemplo, cambio que trajeron).'
      : 'Dinero que sale de la caja y no es una devolución (por ejemplo, pago a un proveedor). Las devoluciones se hacen en Historial de ventas.',
    etiqueta: 'Concepto',
    boton: 'Continuar',
    peligro: false,
  });
  if (concepto === null) return;
  const montoTexto = await pedirTexto({
    titulo: `${tipo === 'entrada' ? 'Entrada' : 'Salida'}: ${concepto}`,
    etiqueta: 'Monto ($)',
    boton: 'Registrar',
    peligro: false,
  });
  if (montoTexto === null) return;
  try {
    await api('/api/cortes/movimientos', {
      method: 'POST',
      body: { tipo, concepto, monto: Number(montoTexto.replace(/[$,\s]/g, '')) },
    });
    aviso(`${tipo === 'entrada' ? 'Entrada' : 'Salida'} de efectivo registrada`, 'exito');
    cargarCorte();
  } catch (err) {
    aviso(err.message, 'error');
  }
}

document.getElementById('corte-contado').addEventListener('input', pintarDiferencia);
document.getElementById('corte-usd-contado').addEventListener('input', pintarDiferencia);
document.getElementById('boton-corregir-apertura').addEventListener('click', async () => {
  const p = Corte.pendiente;
  if (await ventanaApertura({ cancelable: true, corregir: { fondo_caja: p.fondo_caja, tipo_cambio: p.tipo_cambio } })) {
    aviso('Apertura de caja corregida', 'exito');
    cargarCorte();
  }
});
document.getElementById('boton-entrada-efectivo').addEventListener('click', () => movimientoDeCaja('entrada'));
document.getElementById('boton-salida-efectivo').addEventListener('click', () => movimientoDeCaja('salida'));

document.getElementById('cuerpo-cortes').addEventListener('click', async (e) => {
  const boton = e.target.closest('button[data-corte]');
  if (!boton) return;
  try {
    Impresion.imprimirCorte(await api('/api/cortes/' + boton.dataset.corte), { copia: true });
  } catch (err) {
    aviso(err.message, 'error');
  }
});

document.getElementById('boton-hacer-corte').addEventListener('click', async () => {
  const contado = document.getElementById('corte-contado').value;
  if (contado === '') {
    aviso('Cuenta el efectivo de la caja y escribe cuánto hay antes de hacer el corte', 'error');
    document.getElementById('corte-contado').focus();
    return;
  }
  const { pesos, usd } = diferenciasDelCorte();
  const usdContado = document.getElementById('corte-usd-contado');
  if (usd === null) {
    aviso(`Cuenta también los dólares y escribe cuántos hay (se esperan ${enDolares(Corte.pendiente.usd_recibidos)}). Si no hay, escribe 0`, 'error');
    usdContado.focus();
    return;
  }
  const queFalta = (n, escribir) => (Math.abs(n) >= 0.005 ? ` (${n > 0 ? 'sobran' : 'faltan'} ${escribir(Math.abs(n))})` : '');
  const confirmado = await confirmar({
    titulo: 'Realizar el corte de caja',
    mensaje: `Efectivo esperado ${dinero(Corte.pendiente?.efectivo_esperado)}, contado ${dinero(Number(contado))}${queFalta(pesos, dinero)}. `
      + `${Corte.pendiente?.usd_recibidos > 0 ? `Dólares esperados ${enDolares(Corte.pendiente.usd_recibidos)}, contados ${enDolares(usdContado.value)}${queFalta(usd, enDolares)}. ` : ''}`
      + 'Las ventas del turno quedarán cerradas. Para volver a cobrar se pedirá abrir la caja otra vez.',
    boton: 'Hacer corte e imprimir',
  });
  if (!confirmado) return;
  try {
    const r = await api('/api/cortes', {
      method: 'POST',
      body: {
        efectivo_contado: contado,
        usd_contado: usdContado.value,
        nota: document.getElementById('corte-nota').value,
      },
    });
    const quedo = textoDiferencias(r.diferencia, r.diferencia_usd);
    aviso(`Corte realizado. ${quedo ? conMayuscula(quedo) : 'La caja cuadra.'}`, 'exito');
    document.getElementById('corte-contado').value = '';
    usdContado.value = '';
    document.getElementById('corte-nota').value = '';
    await Impresion.imprimirCorte(r.corte);
    // La caja queda cerrada: si llega alguien se puede armar su venta y dejarla abierta; al cobrar
    // (o con "Abrir caja") se pide la apertura del siguiente turno
    App.apertura = null;
    App.sinCorte = null;
    pintarInfoUsuario();
    if (typeof pintarVenta === 'function') pintarVenta();
    await cargarCorte();
  } catch (err) {
    aviso(err.message, 'error');
  }
});

App.alMostrarSeccion.corte = cargarCorte;
