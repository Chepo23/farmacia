// Gráfica de lo vendido por semana (Recomendaciones del jefe, en el celular y en la computadora):
// columnas con este año y una línea con las mismas semanas del año pasado, su leyenda, el dato de cada
// semana al tocarla o al pasar el ratón, y los números en una tabla.
//   contenedor.innerHTML = GraficaSemanas.html(semanas);   // [{ semana, piezas, anio_pasado }]
//   GraficaSemanas.activar(contenedor);
// Y la del resultado de cada mes (gastos del jefe): GraficaSemanas.htmlMeses(meses) con la misma activar().
const GraficaSemanas = (() => {
  const ANCHO = 12; // cada semana, en la escala de la gráfica
  const BARRA = 10; // la columna; lo demás es el espacio entre columnas
  const ALTO = 96;
  const RADIO = 4;

  const fechaCorta = (dia) => new Date(`${dia}T12:00:00`).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' });
  const numero = (n) => {
    const x = Math.round((Number(n) || 0) * 10) / 10;
    return Number.isInteger(x) ? x.toLocaleString('es-MX') : x.toFixed(1);
  };
  const piezas = (n) => `${numero(n)} pieza${Math.round((Number(n) || 0) * 10) === 10 ? '' : 's'}`;

  // El tope del eje en un número redondo: 5, 10, 20, 25, 50, 100…
  function topeLimpio(maximo) {
    if (maximo <= 5) return 5;
    const potencia = 10 ** Math.floor(Math.log10(maximo));
    for (const paso of [1, 2, 2.5, 5, 10]) if (paso * potencia >= maximo) return paso * potencia;
    return 10 * potencia;
  }

  // Columna con la punta redondeada y cuadrada en la base
  function columna(x, y, ancho, base) {
    const alto = base - y;
    if (alto <= 0.01) return '';
    const r = Math.min(RADIO, ancho / 2, alto);
    return `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + ancho - r}Q${x + ancho},${y} ${x + ancho},${y + r}V${base}Z`;
  }

  function html(semanas, { titulo = 'Piezas vendidas por semana' } = {}) {
    const n = semanas.length;
    if (!n) return '';
    const conAnio = semanas.some((s) => Number(s.anio_pasado) > 0);
    const valores = semanas.flatMap((s) => [Number(s.piezas) || 0, conAnio ? Number(s.anio_pasado) || 0 : 0]);
    const tope = topeLimpio(Math.max(1, ...valores));
    const y = (v) => ALTO - (Math.max(0, Number(v) || 0) / tope) * ALTO;
    const ancho = n * ANCHO;
    const centro = (i) => i * ANCHO + ANCHO / 2;
    const rejilla = [0, 0.5, 1].map((f) => `<line class="g-rejilla" x1="0" x2="${ancho}" y1="${ALTO * f}" y2="${ALTO * f}"/>`).join('');
    const barras = semanas.map((s, i) => {
      const d = columna(i * ANCHO + (ANCHO - BARRA) / 2, y(s.piezas), BARRA, ALTO);
      return d ? `<path d="${d}" class="g-barra${i === n - 1 ? ' g-en-curso' : ''}" data-i="${i}"/>` : '';
    }).join('');
    const linea = conAnio
      ? `<polyline class="g-linea" points="${semanas.map((s, i) => `${centro(i)},${y(s.anio_pasado)}`).join(' ')}"/>
         <circle class="g-punto" cx="${centro(n - 1)}" cy="${y(semanas[n - 1].anio_pasado)}" r="4"/>`
      : '';
    const zonas = semanas.map((s, i) => `<rect class="g-zona" x="${i * ANCHO}" y="0" width="${ANCHO}" height="${ALTO}" tabindex="0" data-i="${i}"
      data-semana="${s.semana}" data-piezas="${Number(s.piezas) || 0}" data-anio="${s.anio_pasado == null ? '' : Number(s.anio_pasado) || 0}"
      aria-label="Semana del ${fechaCorta(s.semana)}: ${piezas(s.piezas)}${conAnio && s.anio_pasado != null ? `; el año pasado ${piezas(s.anio_pasado)}` : ''}"/>`).join('');
    // Solo un número a la vista: el de la semana pasada (la última completa)
    const pasada = n >= 2 ? semanas[n - 2] : null;
    const valor = pasada && Number(pasada.piezas) > 0
      ? `<span class="g-valor" style="left:${((n - 1.5) / n) * 100}%;top:${(y(pasada.piezas) / ALTO) * 100}%">${numero(pasada.piezas)}</span>`
      : '';
    const filas = [...semanas].reverse().map((s, i) => `<tr><td>${i === 0 ? 'Esta semana (va empezando)' : `Semana del ${fechaCorta(s.semana)}`}</td>
      <td>${numero(s.piezas)}</td>${conAnio ? `<td>${s.anio_pasado == null ? '—' : numero(s.anio_pasado)}</td>` : ''}</tr>`).join('');
    return `<figure class="g-grafica">
      <figcaption class="g-titulo">${titulo}</figcaption>
      ${conAnio ? `<div class="g-leyenda"><span><i class="g-llave-barra"></i>Este año</span><span><i class="g-llave-linea"></i>El año pasado</span></div>` : ''}
      <div class="g-cuerpo">
        <div class="g-ejes" aria-hidden="true">
          <span class="g-eje" style="top:0%">${numero(tope)}</span><span class="g-eje" style="top:50%">${numero(tope / 2)}</span><span class="g-eje" style="top:100%">0</span>
        </div>
        <div class="g-lienzo">
          <svg viewBox="0 0 ${ancho} ${ALTO}" role="img" aria-label="${titulo}, las últimas ${n} semanas">${rejilla}${barras}${linea}${zonas}</svg>
          ${valor}
          <div class="g-tip" hidden></div>
        </div>
      </div>
      <div class="g-x" aria-hidden="true"><span>${fechaCorta(semanas[0].semana)}</span><span>${fechaCorta(semanas[Math.floor(n / 2)].semana)}</span><span>Esta semana</span></div>
      <p class="g-nota">La última columna es esta semana, que apenas va empezando.</p>
      <details class="g-tabla"><summary>Ver las semanas en números</summary>
        <table><thead><tr><th>Semana</th><th>Piezas</th>${conAnio ? '<th>El año pasado</th>' : ''}</tr></thead><tbody>${filas}</tbody></table>
      </details>
    </figure>`;
  }

  // El dato de cada semana al tocarla, al pasar el ratón o con el teclado
  function activar(raiz) {
    for (const grafica of raiz.querySelectorAll('.g-grafica')) {
      if (grafica.classList.contains('g-meses')) {
        activarMeses(grafica);
        continue;
      }
      const lienzo = grafica.querySelector('.g-lienzo');
      const tip = grafica.querySelector('.g-tip');
      const zonas = [...grafica.querySelectorAll('.g-zona')];
      const ocultar = () => {
        tip.hidden = true;
        grafica.querySelectorAll('.g-barra.g-activa').forEach((b) => b.classList.remove('g-activa'));
      };
      const mostrar = (zona) => {
        ocultar();
        const i = Number(zona.dataset.i);
        const ultima = i === zonas.length - 1;
        tip.replaceChildren();
        const valor = document.createElement('b');
        valor.textContent = piezas(zona.dataset.piezas);
        const semana = document.createElement('span');
        semana.textContent = ultima ? 'Esta semana (va empezando)' : `Semana del ${fechaCorta(zona.dataset.semana)}`;
        tip.append(valor, semana);
        if (zona.dataset.anio !== '' && grafica.querySelector('.g-linea')) {
          const anio = document.createElement('span');
          const llave = document.createElement('i');
          llave.className = 'g-llave-linea';
          anio.append(llave, document.createTextNode(`El año pasado: ${piezas(zona.dataset.anio)}`));
          tip.append(anio);
        }
        // Centrado en la semana, sin salirse por las orillas
        tip.hidden = false;
        const ancho = lienzo.clientWidth;
        const mitad = tip.offsetWidth / 2;
        const centro = ((i + 0.5) / zonas.length) * ancho;
        tip.style.left = `${Math.min(Math.max(centro, mitad), Math.max(mitad, ancho - mitad))}px`;
        grafica.querySelector(`.g-barra[data-i="${i}"]`)?.classList.add('g-activa');
      };
      for (const zona of zonas) {
        zona.addEventListener('pointerenter', () => mostrar(zona));
        zona.addEventListener('pointerdown', () => mostrar(zona));
        zona.addEventListener('focus', () => mostrar(zona));
        zona.addEventListener('blur', ocultar);
      }
      lienzo.addEventListener('pointerleave', (e) => {
        if (e.pointerType === 'mouse') ocultar();
      });
    }
  }

  // ---------- Resultado por mes (gastos del jefe): la utilidad de las ventas y los gastos de cada mes ----------
  // meses: [{ mes: 'AAAA-MM-01', utilidad, gastos, ventas, queda }]
  const pesos = (n) => `$${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const pesosCorto = (n) => `$${new Intl.NumberFormat('es-MX', { notation: 'compact', maximumFractionDigits: 1 }).format(Number(n) || 0).replace(/\s/g, '')}`;
  const mesCorto = (mes) => new Date(`${mes.slice(0, 7)}-15T12:00:00`).toLocaleDateString('es-MX', { month: 'short' }).replace('.', '');
  const mesLargo = (mes) => new Date(`${mes.slice(0, 7)}-15T12:00:00`).toLocaleDateString('es-MX', { month: 'long', year: 'numeric' });

  function htmlMeses(meses, { titulo = 'Utilidad de las ventas y gastos de cada mes' } = {}) {
    const n = meses.length;
    if (!n) return '';
    const SLOT = 24;
    const COL = 9;
    const tope = topeLimpio(Math.max(1, ...meses.flatMap((m) => [Number(m.utilidad) || 0, Number(m.gastos) || 0])));
    const y = (v) => ALTO - (Math.max(0, Number(v) || 0) / tope) * ALTO;
    const ancho = n * SLOT;
    const rejilla = [0, 0.5, 1].map((f) => `<line class="g-rejilla" x1="0" x2="${ancho}" y1="${ALTO * f}" y2="${ALTO * f}"/>`).join('');
    const barras = meses.map((m, i) => {
      const x = i * SLOT + (SLOT - 2 * COL - 2) / 2;
      const a = columna(x, y(m.utilidad), COL, ALTO);
      const b = columna(x + COL + 2, y(m.gastos), COL, ALTO);
      return `${a ? `<path d="${a}" class="g-barra" data-i="${i}"/>` : ''}${b ? `<path d="${b}" class="g-barra g-serie-2" data-i="${i}"/>` : ''}`;
    }).join('');
    const zonas = meses.map((m, i) => `<rect class="g-zona g-zona-mes" x="${i * SLOT}" y="0" width="${SLOT}" height="${ALTO}" tabindex="0" data-i="${i}"
      data-titulo="${mesLargo(m.mes)}" data-utilidad="${Number(m.utilidad) || 0}" data-gastos="${Number(m.gastos) || 0}" data-queda="${Number(m.queda) || 0}"
      aria-label="${mesLargo(m.mes)}: utilidad de las ventas ${pesos(m.utilidad)}, gastos ${pesos(m.gastos)}, queda ${pesos(m.queda)}"/>`).join('');
    const etiquetas = meses.map((m) => `<span>${mesCorto(m.mes)}</span>`).join('');
    return `<figure class="g-grafica g-meses">
      <figcaption class="g-titulo">${titulo}</figcaption>
      <div class="g-leyenda"><span><i class="g-llave-barra"></i>Utilidad de las ventas</span><span><i class="g-llave-barra g-serie-2"></i>Gastos</span></div>
      <div class="g-cuerpo">
        <div class="g-ejes" aria-hidden="true">
          <span class="g-eje" style="top:0%">${pesosCorto(tope)}</span><span class="g-eje" style="top:50%">${pesosCorto(tope / 2)}</span><span class="g-eje" style="top:100%">$0</span>
        </div>
        <div class="g-lienzo">
          <svg viewBox="0 0 ${ancho} ${ALTO}" role="img" aria-label="${titulo}, los últimos ${n} meses">${rejilla}${barras}${zonas}</svg>
          <div class="g-tip" hidden></div>
        </div>
      </div>
      <div class="g-x g-x-meses" aria-hidden="true">${etiquetas}</div>
    </figure>`;
  }

  // El dato de cada mes al tocarlo, al pasar el ratón o con el teclado
  function activarMeses(grafica) {
    const lienzo = grafica.querySelector('.g-lienzo');
    const tip = grafica.querySelector('.g-tip');
    const zonas = [...grafica.querySelectorAll('.g-zona-mes')];
    const ocultar = () => {
      tip.hidden = true;
      grafica.querySelectorAll('.g-barra.g-activa').forEach((b) => b.classList.remove('g-activa'));
    };
    const mostrar = (zona) => {
      ocultar();
      const i = Number(zona.dataset.i);
      tip.replaceChildren();
      const titulo = document.createElement('b');
      titulo.textContent = zona.dataset.titulo;
      const linea = (clase, texto) => {
        const fila = document.createElement('span');
        if (clase) {
          const llave = document.createElement('i');
          llave.className = clase;
          fila.append(llave, document.createTextNode(' '));
        }
        fila.append(document.createTextNode(texto));
        return fila;
      };
      tip.append(titulo, linea('g-llave-barra', `Utilidad de las ventas: ${pesos(zona.dataset.utilidad)}`),
        linea('g-llave-barra g-serie-2', `Gastos: ${pesos(zona.dataset.gastos)}`), linea('', `Queda: ${pesos(zona.dataset.queda)}`));
      tip.hidden = false;
      const ancho = lienzo.clientWidth;
      const mitad = tip.offsetWidth / 2;
      const centro = ((i + 0.5) / zonas.length) * ancho;
      tip.style.left = `${Math.min(Math.max(centro, mitad), Math.max(mitad, ancho - mitad))}px`;
      grafica.querySelectorAll(`.g-barra[data-i="${i}"]`).forEach((b) => b.classList.add('g-activa'));
    };
    for (const zona of zonas) {
      zona.addEventListener('pointerenter', () => mostrar(zona));
      zona.addEventListener('pointerdown', () => mostrar(zona));
      zona.addEventListener('focus', () => mostrar(zona));
      zona.addEventListener('blur', ocultar);
    }
    lienzo.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse') ocultar();
    });
  }

  return { html, htmlMeses, activar };
})();
