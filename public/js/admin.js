// Administración: usuarios, sucursales, departamentos, datos del ticket y sincronización
const Admin = { usuarios: [], sucursales: [], departamentos: [] };

async function cargarAdmin() {
  if (App.usuario.rol !== 'admin') return;
  try {
    [Admin.usuarios, Admin.sucursales, Admin.departamentos] = await Promise.all([
      api(`/api/admin/usuarios${document.getElementById('usuarios-bajas')?.checked ? '?bajas=1' : ''}`),
      api('/api/admin/sucursales'),
      api('/api/departamentos'),
    ]);
  } catch (err) {
    aviso(err.message, 'error');
    return;
  }
  App.sucursales = Admin.sucursales;

  document.getElementById('cuerpo-departamentos').innerHTML = Admin.departamentos
    .map(
      (d) => `<tr>
        <td>${escaparHtml(d.nombre)}</td>
        <td><button class="boton chico peligro-suave" data-accion="eliminar" data-id="${d.id}" title="Eliminar"><svg class="icono"><use href="#i-basura"/></svg></button></td>
      </tr>`
    )
    .join('') || '<tr><td colspan="2">Todavía no hay departamentos</td></tr>';

  document.getElementById('cuerpo-usuarios').innerHTML = Admin.usuarios
    .map(
      (u) => (Number(u.activo) === 0 ? `<tr class="fila-cancelada">
        <td>${escaparHtml(u.nombre)} <small>(dado de baja)</small></td>
        <td>${escaparHtml(u.usuario)}</td>
        <td>${Number(u.jefe) === 1 ? 'Jefe' : u.rol === 'admin' ? 'Administrador' : 'Cajero'}</td>
        <td>${escaparHtml(u.sucursal)}</td>
        <td><button class="boton chico" data-accion="reactivar" data-id="${u.id}">Reactivar</button></td>
      </tr>` : `<tr>
        <td>${escaparHtml(u.nombre)}</td>
        <td>${escaparHtml(u.usuario)}</td>
        <td>${Number(u.jefe) === 1 ? '<b>Jefe</b>' : u.rol === 'admin' ? 'Administrador' : 'Cajero'}</td>
        <td>${escaparHtml(u.sucursal)}</td>
        <td style="white-space:nowrap">
          <button class="boton chico" data-accion="editar" data-id="${u.id}">Editar</button>
          ${u.id === App.usuario.id ? '' : `<button class="boton chico peligro-suave" data-accion="eliminar" data-id="${u.id}" title="Dar de baja"><svg class="icono"><use href="#i-basura"/></svg></button>`}
        </td>
      </tr>`)
    )
    .join('');

  document.getElementById('cuerpo-sucursales').innerHTML = Admin.sucursales
    .map(
      (s) => `<tr>
        <td>${escaparHtml(s.nombre)}${s.es_central ? ' ⭐' : ''}</td>
        <td>${escaparHtml(s.direccion)}</td>
        <td>${escaparHtml(s.telefono)}</td>
        <td>${escaparHtml(s.rfc || '')}</td>
        <td style="white-space:nowrap">
          <button class="boton chico" data-accion="editar" data-id="${s.id}">Editar</button>
          <button class="boton chico peligro-suave" data-accion="eliminar-sucursal" data-id="${s.id}" title="Dar de baja la sucursal" ${s.es_central ? 'disabled' : ''}>
            <svg class="icono"><use href="#i-basura"/></svg>
          </button>
        </td>
      </tr>`
    )
    .join('');

  pintarConfig();
  cargarSincronizacion();
  cargarRespaldos();
  pintarPrograma();
}

// reactivar: un empleado dado de baja vuelve con su mismo historial (se pueden corregir sus datos)
function formularioUsuario(u = {}, { reactivar = false } = {}) {
  const esNuevo = !u.id;
  const rol = Number(u.jefe) === 1 ? 'jefe' : u.rol;
  const central = Admin.sucursales.find((s) => Number(s.es_central) === 1);
  const modal = abrirModal(`
    <h3>${reactivar ? 'Reactivar usuario' : esNuevo ? 'Nuevo usuario' : 'Editar usuario'}</h3>
    ${reactivar ? '<p class="texto-suave">Vuelve a entrar con su mismo historial de ventas. Revisa su rol y su sucursal.</p>' : ''}
    <div class="fila">
      <label>Nombre completo <input type="text" id="usu-nombre" value="${escaparHtml(u.nombre || '')}" maxlength="120"></label>
      <label>Usuario (para entrar) <input type="text" id="usu-usuario" value="${escaparHtml(u.usuario || '')}" maxlength="30" autocomplete="off"></label>
    </div>
    <div class="fila">
      <label>Contraseña ${reactivar ? '(vacía: la de antes)' : esNuevo ? '(mínimo 4 caracteres)' : '(dejar vacío para no cambiarla)'}
        <input type="password" id="usu-password" autocomplete="new-password">
      </label>
      <label>Rol
        <select id="usu-rol">
          <option value="cajero" ${rol === 'cajero' ? 'selected' : ''}>Cajero</option>
          <option value="admin" ${rol === 'admin' ? 'selected' : ''}>Administrador</option>
          <option value="jefe" ${rol === 'jefe' ? 'selected' : ''}>Jefe</option>
        </select>
      </label>
      <label>Sucursal
        <select id="usu-sucursal">
          ${Admin.sucursales.map((s) => `<option value="${s.id}" ${u.sucursal_id === s.id ? 'selected' : ''}>${escaparHtml(s.nombre)}</option>`).join('')}
        </select>
      </label>
    </div>
    <p id="usu-ayuda-jefe" class="texto-suave" hidden>El jefe es de la central y, además de todo lo del administrador, ve los movimientos,
      el registro de cambios y el inventario de todas las sucursales, y revisa cada semana el inventario de todas las sucursales.
      Solo otro jefe puede cambiar o dar de baja su cuenta.</p>
    <div id="usu-error" class="mensaje-error" hidden></div>
    <div class="pie">
      <button class="boton" id="usu-cancelar">Cancelar</button>
      <button class="boton exito" id="usu-guardar">Guardar</button>
    </div>
  `);
  protegerModal(modal);
  // El jefe siempre es de la central
  const selectorRol = modal.querySelector('#usu-rol');
  const selectorSucursal = modal.querySelector('#usu-sucursal');
  const ajustarJefe = () => {
    const jefe = selectorRol.value === 'jefe';
    if (jefe && central) selectorSucursal.value = String(central.id);
    selectorSucursal.disabled = jefe;
    modal.querySelector('#usu-ayuda-jefe').hidden = !jefe;
  };
  selectorRol.addEventListener('change', ajustarJefe);
  ajustarJefe();
  modal.querySelector('#usu-cancelar').addEventListener('click', cerrarModal);
  modal.querySelector('#usu-guardar').addEventListener('click', async () => {
    const errorEl = modal.querySelector('#usu-error');
    errorEl.hidden = true;
    const body = {
      nombre: modal.querySelector('#usu-nombre').value,
      usuario: modal.querySelector('#usu-usuario').value,
      password: modal.querySelector('#usu-password').value,
      rol: modal.querySelector('#usu-rol').value,
      sucursal_id: modal.querySelector('#usu-sucursal').value,
    };
    try {
      if (reactivar) await api(`/api/admin/usuarios/${u.id}/reactivar`, { method: 'POST', body });
      else await api(esNuevo ? '/api/admin/usuarios' : '/api/admin/usuarios/' + u.id, { method: esNuevo ? 'POST' : 'PUT', body });
      cerrarModal();
      aviso(reactivar ? 'Usuario reactivado' : 'Usuario guardado', 'exito');
      cargarAdmin();
    } catch (err) {
      // Ese nombre de usuario es de alguien dado de baja: mejor reactivarlo (conserva sus ventas)
      if (err.codigo === 'USUARIO_DADO_DE_BAJA') {
        const si = await confirmar({
          titulo: 'Ese usuario está dado de baja',
          mensaje: `"${body.usuario}" es de ${err.datos.nombre}, que está dado de baja. ¿Reactivarlo con estos datos? Conserva su historial de ventas.`,
          boton: 'Reactivar', botonNo: 'Cancelar',
        });
        if (!si) return;
        try {
          await api(`/api/admin/usuarios/${err.datos.id}/reactivar`, { method: 'POST', body });
          cerrarModal();
          aviso('Usuario reactivado', 'exito');
          cargarAdmin();
        } catch (err2) {
          errorEl.textContent = err2.message;
          errorEl.hidden = false;
        }
        return;
      }
      errorEl.textContent = err.message;
      errorEl.hidden = false;
    }
  });
}

// alGuardar permite reutilizar este formulario desde la sección de Apoyos
function formularioSucursal(s = {}, alGuardar = null) {
  const esNueva = !s.id;
  const modal = abrirModal(`
    <h3>${esNueva ? 'Nueva sucursal' : 'Editar sucursal'}</h3>
    <label>Nombre <input type="text" id="suc-nombre" value="${escaparHtml(s.nombre || '')}" maxlength="120"></label>
    <label>Dirección (aparece en el ticket) <input type="text" id="suc-direccion" value="${escaparHtml(s.direccion || '')}" maxlength="200"></label>
    <label>Teléfono (aparece en el ticket) <input type="text" id="suc-telefono" value="${escaparHtml(s.telefono || '')}" maxlength="40"></label>
    <label>RFC (aparece en el ticket) <input type="text" id="suc-rfc" value="${escaparHtml(s.rfc || '')}" maxlength="13" autocomplete="off" style="text-transform:uppercase"></label>
    <div id="suc-error" class="mensaje-error" hidden></div>
    <div class="pie">
      <button class="boton" id="suc-cancelar">Cancelar</button>
      <button class="boton exito" id="suc-guardar">Guardar</button>
    </div>
  `);
  protegerModal(modal);
  modal.querySelector('#suc-cancelar').addEventListener('click', cerrarModal);
  modal.querySelector('#suc-guardar').addEventListener('click', async () => {
    const errorEl = modal.querySelector('#suc-error');
    errorEl.hidden = true;
    try {
      await api(esNueva ? '/api/admin/sucursales' : '/api/admin/sucursales/' + s.id, {
        method: esNueva ? 'POST' : 'PUT',
        body: {
          nombre: modal.querySelector('#suc-nombre').value,
          direccion: modal.querySelector('#suc-direccion').value,
          telefono: modal.querySelector('#suc-telefono').value,
          rfc: modal.querySelector('#suc-rfc').value,
        },
      });
      cerrarModal();
      aviso('Sucursal guardada', 'exito');
      App.sucursales = await api('/api/admin/sucursales');
      if (alGuardar) alGuardar();
      else cargarAdmin();
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
    }
  });
}

function formularioDepartamento() {
  const modal = abrirModal(`
    <h3>Nuevo departamento</h3>
    <label>Nombre <input type="text" id="dep-nombre" placeholder="Ej. Analgésicos" maxlength="80"></label>
    <div id="dep-error" class="mensaje-error" hidden></div>
    <div class="pie">
      <button class="boton" id="dep-cancelar">Cancelar</button>
      <button class="boton exito" id="dep-guardar">Guardar</button>
    </div>
  `);
  modal.querySelector('#dep-cancelar').addEventListener('click', cerrarModal);
  async function guardar() {
    const errorEl = modal.querySelector('#dep-error');
    errorEl.hidden = true;
    try {
      await api('/api/departamentos', {
        method: 'POST',
        body: { nombre: modal.querySelector('#dep-nombre').value },
      });
      cerrarModal();
      aviso('Departamento guardado', 'exito');
      cargarAdmin();
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
    }
  }
  modal.querySelector('#dep-guardar').addEventListener('click', guardar);
  modal.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); guardar(); }
  });
}

// ---------- Datos del ticket ----------
const CAMPOS_COMPARTIDOS = ['cfg-nombre', 'cfg-encabezado', 'cfg-rfc', 'cfg-mensaje', 'cfg-pie', 'cfg-aviso', 'cfg-url-movil'];
function pintarConfig() {
  const c = App.config || {};
  document.getElementById('cfg-nombre').value = c.negocio_nombre || '';
  document.getElementById('cfg-encabezado').value = c.ticket_encabezado || '';
  document.getElementById('cfg-rfc').value = c.negocio_rfc || '';
  document.getElementById('cfg-mensaje').value = c.ticket_mensaje || '';
  document.getElementById('cfg-pie').value = c.ticket_pie || '';
  document.getElementById('cfg-aviso').value = c.ticket_aviso || '';
  const ancho = String(c.ticket_ancho || '80');
  const comun = ['58', '80'].includes(ancho);
  document.getElementById('cfg-ancho').value = comun ? ancho : 'otro';
  document.getElementById('cfg-ancho-otro').value = comun ? '' : ancho;
  document.getElementById('cfg-ancho-otro').hidden = comun;
  document.getElementById('cfg-url-movil').value = c.url_movil || '';
  // En el programa de escritorio el ancho va con la impresora de esta computadora
  const enPrograma = Boolean(window.farmaciaEscritorio);
  document.getElementById('cfg-ancho').hidden = enPrograma;
  document.getElementById('cfg-ancho-otro').hidden = enPrograma || comun;
  document.getElementById('cfg-ancho-nota').hidden = !enPrograma;
  // Con la central, los datos del ticket valen para todas las farmacias y solo los cambia el administrador
  // de la central; el administrador de cada farmacia solo cambia el ancho del papel
  const deLaCentral = Boolean(c.compartida);
  const soloAncho = deLaCentral && !(App.usuario.rol === 'admin' && Number(App.usuario.es_central) === 1);
  for (const id of CAMPOS_COMPARTIDOS) document.getElementById(id).disabled = soloAncho;
  const nota = document.getElementById('cfg-compartida');
  nota.hidden = !deLaCentral;
  nota.textContent = soloAncho
    ? 'Estos datos salen igual en los tickets de todas las farmacias y los cambia el administrador de la central. Aquí solo se cambia el ancho del papel.'
    : 'Lo que guardes aquí sale en los tickets de todas las farmacias (el ancho del papel es solo de esta computadora).';
  document.querySelector('#form-config button[type="submit"]').hidden = soloAncho && enPrograma;
}

document.getElementById('cfg-ancho').addEventListener('change', (e) => {
  const otro = document.getElementById('cfg-ancho-otro');
  otro.hidden = e.target.value !== 'otro';
  if (!otro.hidden) otro.focus();
});

function anchoElegido() {
  const valor = document.getElementById('cfg-ancho').value;
  return valor === 'otro' ? document.getElementById('cfg-ancho-otro').value : valor;
}

document.getElementById('form-config').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const soloAncho = document.getElementById('cfg-nombre').disabled;
    App.config = await api('/api/config', {
      method: 'PUT',
      body: {
        ...(soloAncho ? {} : {
          negocio_nombre: document.getElementById('cfg-nombre').value,
          ticket_encabezado: document.getElementById('cfg-encabezado').value,
          negocio_rfc: document.getElementById('cfg-rfc').value,
          ticket_mensaje: document.getElementById('cfg-mensaje').value,
          ticket_pie: document.getElementById('cfg-pie').value,
          ticket_aviso: document.getElementById('cfg-aviso').value,
          url_movil: document.getElementById('cfg-url-movil').value,
        }),
        ...(window.farmaciaEscritorio ? {} : { ticket_ancho: anchoElegido() }),
      },
    });
    pintarConfig();
    aviso(App.config.compartida && !soloAncho ? 'Datos guardados para todas las farmacias' : 'Datos guardados', 'exito');
  } catch (err) {
    aviso(err.message, 'error');
  }
});

document.getElementById('cfg-prueba').addEventListener('click', () => {
  const ahora = new Date();
  const fecha = `${ahora.toLocaleDateString('sv-SE')} ${ahora.toLocaleTimeString('es-MX', { hour12: false })}`;
  Impresion.imprimirVenta({
    folio: 0,
    fecha,
    cajero: App.usuario.nombre,
    forma_pago: 'efectivo',
    total: 98,
    pago: 100,
    cambio: 2,
    articulos: 3,
    ahorro: 0,
    nota: 'Ticket de prueba: no es una venta',
    partidas: [
      { cantidad: 2, descripcion: 'Paracetamol 500 mg c/10', precio_unitario: 28, precio_lista: 28, importe: 56 },
      { cantidad: 1, descripcion: 'Vitamina C 1000 mg', precio_unitario: 42, precio_lista: 42, importe: 42 },
    ],
  });
});

// ---------- Respaldos de esta computadora ----------
function tamanio(bytes) {
  const mb = (Number(bytes) || 0) / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round((Number(bytes) || 0) / 1024))} KB`;
}

async function cargarRespaldos() {
  const contenedor = document.getElementById('admin-respaldos');
  try {
    const r = await api('/api/respaldos');
    const ultimo = r.ultimo;
    contenedor.innerHTML = `
      <div class="dato-secundario"><span>Último respaldo</span>
        <b class="${ultimo ? '' : 'texto-rojo'}">${ultimo ? escaparHtml(new Date(ultimo.creado).toLocaleString('es-MX')) : 'Todavía no hay'}</b></div>
      <div class="dato-secundario" title="Carpeta: ${escaparHtml(r.carpeta)}${r.carpeta_extra ? ` · copia extra: ${escaparHtml(r.carpeta_extra)}` : ''}"><span>Guardados</span><b>${r.total} · últimos ${r.conservar_dias} días</b></div>
      ${r.activo ? '' : '<div class="mensaje-error">Respaldos automáticos apagados.</div>'}
      ${r.error ? `<div class="mensaje-error">${escaparHtml(r.error)}</div>` : ''}
      ${r.error_extra ? `<div class="mensaje-error">${escaparHtml(r.error_extra)}</div>` : ''}
      ${r.respaldos.length ? `<ul class="lista-respaldos">${r.respaldos.slice(0, 3).map((x) => `
        <li><span>${escaparHtml(x.nombre)} <small>${tamanio(x.bytes)}</small></span>
          <a class="boton chico" href="/api/respaldos/${encodeURIComponent(x.nombre)}" download>Descargar</a></li>`).join('')}</ul>` : ''}
      ${pintarCopiaCentral(r.central)}`;
  } catch (err) {
    contenedor.innerHTML = `<div class="mensaje-error">${escaparHtml(err.message)}</div>`;
  }
}

// La copia diaria de la base central (inventario de todas las farmacias, conteos, apoyos, ventas…)
function pintarCopiaCentral(c) {
  const boton = document.getElementById('boton-copiar-central');
  if (!c || !c.activo) {
    boton.hidden = true;
    return '';
  }
  boton.hidden = false;
  const ultima = c.ultima;
  const vieja = !ultima || (Date.now() - new Date(ultima.creado).getTime()) > 3 * 86400000;
  return `
    <h4 class="subtitulo-respaldos" title="Copia diaria de la base central: inventario de todas las farmacias, productos, conteos, apoyos, ventas y registro de cambios">Copia de la central</h4>
    <div class="dato-secundario"><span>Última copia</span>
      <b class="${vieja ? 'texto-rojo' : ''}">${ultima ? escaparHtml(new Date(ultima.creado).toLocaleString('es-MX')) : 'Todavía no hay'}</b></div>
    <div class="dato-secundario" title="Carpeta: ${escaparHtml(c.carpeta)}"><span>Guardadas</span><b>${c.total} · últimos ${c.conservar_dias} días</b></div>
    ${c.en_curso ? '<div class="dato-secundario"><span>Estado</span><b>Copiando…</b></div>' : ''}
    ${c.error ? `<div class="mensaje-error">${escaparHtml(c.error)}</div>` : ''}
    ${c.error_extra ? `<div class="mensaje-error">${escaparHtml(c.error_extra)}</div>` : ''}
    ${c.copias.length ? `<ul class="lista-respaldos">${c.copias.slice(0, 3).map((x) => `
      <li><span>${escaparHtml(x.nombre)} <small>${tamanio(x.bytes)}</small></span>
        <a class="boton chico" href="/api/respaldos/central/${encodeURIComponent(x.nombre)}" download>Descargar</a></li>`).join('')}</ul>` : ''}`;
}

document.getElementById('boton-copiar-central').addEventListener('click', async (e) => {
  const boton = e.currentTarget;
  boton.disabled = true;
  aviso('Copiando la central… puede tardar unos segundos');
  try {
    const r = await api('/api/respaldos/central', { method: 'POST' });
    aviso(`Copia de la central guardada: ${r.nombre}`, 'exito');
  } catch (err) {
    aviso(err.message, 'error');
  } finally {
    boton.disabled = false;
  }
  cargarRespaldos();
});

document.getElementById('boton-respaldar').addEventListener('click', async (e) => {
  const boton = e.currentTarget;
  boton.disabled = true;
  try {
    const r = await api('/api/respaldos', { method: 'POST' });
    aviso(`Respaldo guardado: ${r.nombre}`, 'exito');
  } catch (err) {
    aviso(err.message, 'error');
  } finally {
    boton.disabled = false;
  }
  cargarRespaldos();
});

// ---------- Programa de esta computadora (solo en el programa de escritorio) ----------
function pintarPrograma() {
  const programa = window.farmaciaEscritorio;
  const tarjeta = document.getElementById('tarjeta-programa');
  tarjeta.hidden = !programa;
  if (!programa) return;
  const i = (programa.leerImpresion ? programa.leerImpresion() : programa.impresion) || {};
  document.getElementById('admin-programa').innerHTML = `
    <div class="dato-secundario"><span>Versión</span><b>${escaparHtml(programa.version || '')}</b></div>
    <div class="dato-secundario"><span>Impresora de tickets</span><b>${escaparHtml(i.impresoraTicket || 'Preguntar al imprimir')} · ${escaparHtml(String(i.anchoTicket || 80))} mm</b></div>
    <div class="dato-secundario"><span>Impresora de documentos</span><b>${escaparHtml(i.impresoraDocumentos || 'Preguntar al imprimir')}</b></div>
    <div class="dato-secundario"><span>Desarrollado por</span><b class="creditos-dato"><img src="img/swagit.png" alt="">SwagIT Technological Solutions</b></div>`;
}

document.getElementById('boton-programa-config').addEventListener('click', () => window.farmaciaEscritorio?.abrirConfiguracion());
document.getElementById('boton-programa-respaldos').addEventListener('click', () => window.farmaciaEscritorio?.abrirCarpetaRespaldos());
document.getElementById('boton-programa-actualizar').addEventListener('click', async (e) => {
  const boton = e.currentTarget;
  boton.disabled = true;
  try {
    const r = await window.farmaciaEscritorio.buscarActualizaciones();
    aviso(r.mensaje, r.ok ? 'exito' : 'error');
  } catch (err) {
    aviso(err.message, 'error');
  } finally {
    boton.disabled = false;
  }
});

// ---------- Sincronización con la central ----------
async function cargarSincronizacion() {
  const contenedor = document.getElementById('admin-sync-estado');
  const errores = document.getElementById('admin-sync-errores');
  const boton = document.getElementById('boton-sincronizar');
  if (App.usuario.modo !== 'central') {
    contenedor.innerHTML = '<p><small>Sin central: esta computadora trabaja sola.</small></p>';
    boton.hidden = true;
    errores.innerHTML = '';
    return;
  }
  boton.hidden = false;
  try {
    const e = await api('/api/sync/estado');
    contenedor.innerHTML = `
      <div class="dato-secundario"><span>Central</span><b class="${e.falla ? 'texto-rojo' : 'texto-verde'}">${e.falla ? escaparHtml(e.falla.titulo) : 'En línea'}</b></div>
      <div class="dato-secundario"><span>Última vez</span><b>${e.ultima_sincronizacion ? escaparHtml(new Date(e.ultima_sincronizacion).toLocaleString('es-MX')) : '—'}</b></div>
      <div class="dato-secundario" title="Movimientos de inventario${e.ventas ? ', ventas, cortes y abonos' : ''} que faltan por subir"><span>Por subir</span><b>${Number(e.pendientes) + (e.ventas ? Object.values(e.ventas.pendientes).reduce((t, n) => t + n, 0) : 0)}</b></div>
      ${e.errores ? `<div class="dato-secundario"><span>Con error</span><b class="texto-rojo">${e.errores}</b></div>` : ''}
      ${e.ventas && e.ventas.caja ? `<div class="dato-secundario"><span>Esta computadora</span><b>Caja ${e.ventas.caja.numero}</b></div>` : ''}
      ${e.ultimo_error ? `<div class="mensaje-error">${escaparHtml(e.ultimo_error)}</div>` : ''}`;
    errores.innerHTML = e.detalle_errores.length ? `
      <div class="lista-errores-sync">
        ${e.detalle_errores.map((x) => `<div class="error-sync">
          <span><b>${escaparHtml(x.descripcion || `Producto ${x.producto_id}`)}</b> — ${escaparHtml(x.tipo)} ${x.cantidad}<br><small>${escaparHtml(x.ultimo_error || '')}</small></span>
          <button class="boton chico peligro-suave" data-descartar="${x.id}">Descartar</button>
        </div>`).join('')}
        <button class="boton chico" id="boton-reintentar-sync">Reintentar todos</button>
      </div>` : '';
  } catch (err) {
    contenedor.innerHTML = `<div class="mensaje-error">${escaparHtml(err.message)}</div>`;
  }
}

document.getElementById('boton-sincronizar').addEventListener('click', async () => {
  try {
    const r = await api('/api/sync/sincronizar', { method: 'POST' });
    aviso(`Sincronizado: ${r.productos} productos, ${r.filas} existencias; ${r.enviados} movimiento(s) subidos`, 'exito');
  } catch (err) {
    aviso(err.message, 'error');
  }
  cargarSincronizacion();
  revisarSincronizacion();
});

document.getElementById('admin-sync-errores').addEventListener('click', async (e) => {
  const descartar = e.target.closest('button[data-descartar]');
  if (descartar) {
    const confirmado = await confirmar({
      titulo: 'Descartar movimiento',
      mensaje: 'El movimiento no se subirá a la central. Después revisa la existencia de ese producto en Productos (ajuste).',
      boton: 'Descartar',
      peligro: true,
    });
    if (!confirmado) return;
    try {
      await api(`/api/productos/sincronizacion/${descartar.dataset.descartar}/descartar`, { method: 'POST' });
    } catch (err) {
      aviso(err.message, 'error');
    }
    cargarSincronizacion();
    return;
  }
  if (e.target.closest('#boton-reintentar-sync')) {
    try {
      await api('/api/productos/sincronizacion/reintentar', { method: 'POST' });
      aviso('Reintento enviado', 'exito');
    } catch (err) {
      aviso(err.message, 'error');
    }
    cargarSincronizacion();
    revisarSincronizacion();
  }
});

document.getElementById('cuerpo-departamentos').addEventListener('click', async (e) => {
  const boton = e.target.closest('button[data-accion="eliminar"]');
  if (!boton) return;
  const departamento = Admin.departamentos.find((d) => d.id === Number(boton.dataset.id));
  if (!departamento) return;
  let uso;
  try {
    uso = await api(`/api/departamentos/${departamento.id}/uso`);
  } catch (err) {
    aviso(err.message, 'error');
    return;
  }
  const eliminar = async (pasarA) => {
    const r = await api('/api/departamentos/' + departamento.id, { method: 'DELETE', body: { pasar_a: pasarA } });
    aviso(r.movidos ? `Departamento eliminado: ${r.movidos} producto(s) pasaron a ${r.pasar_a || 'sin departamento'}` : 'Departamento eliminado', 'exito');
    if (typeof Productos !== 'undefined') Productos.departamentosListos = false; // el filtro de Productos se vuelve a armar
    cargarAdmin();
  };
  // Sin productos: solo se confirma
  if (!uso.productos) {
    const confirmado = await confirmar({
      titulo: 'Eliminar departamento',
      mensaje: `¿Eliminar el departamento "${departamento.nombre}"? Ningún producto lo usa.`,
      boton: 'Eliminar',
      peligro: true,
    });
    if (!confirmado) return;
    try {
      await eliminar('');
    } catch (err) {
      aviso(err.message, 'error');
    }
    return;
  }
  // Con productos: a qué departamento pasarlos
  const otros = Admin.departamentos.filter((d) => d.id !== departamento.id);
  const modal = abrirModal(`
    <h3>Eliminar el departamento "${escaparHtml(departamento.nombre)}"</h3>
    <p><b>${uso.productos.toLocaleString('es-MX')}</b> producto(s) están en este departamento. ¿A cuál los paso?</p>
    <label>Pasarlos a
      <select id="dep-destino">
        <option value="">— Elige un departamento —</option>
        ${otros.map((d) => `<option value="${escaparHtml(d.nombre)}">${escaparHtml(d.nombre)}</option>`).join('')}
        <option value="__sin__">Dejarlos sin departamento</option>
      </select>
    </label>
    <div id="dep-error" class="mensaje-error" hidden></div>
    <div class="pie">
      <button class="boton" id="dep-cancelar">Cancelar</button>
      <button class="boton peligro" id="dep-eliminar">Eliminar y pasar los productos</button>
    </div>`);
  modal.querySelector('#dep-cancelar').addEventListener('click', cerrarModal);
  modal.querySelector('#dep-eliminar').addEventListener('click', async () => {
    const elegido = modal.querySelector('#dep-destino').value;
    const error = modal.querySelector('#dep-error');
    if (!elegido) {
      error.textContent = 'Elige a qué departamento pasar los productos (o déjalos sin departamento).';
      error.hidden = false;
      return;
    }
    try {
      await eliminar(elegido === '__sin__' ? '' : elegido);
      cerrarModal();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    }
  });
});

document.getElementById('boton-nuevo-usuario').addEventListener('click', () => formularioUsuario());
document.getElementById('boton-nueva-sucursal').addEventListener('click', () => formularioSucursal());
document.getElementById('boton-nuevo-departamento').addEventListener('click', formularioDepartamento);

document.getElementById('cuerpo-usuarios').addEventListener('click', async (e) => {
  const boton = e.target.closest('button[data-accion]');
  if (!boton) return;
  const usuario = Admin.usuarios.find((u) => u.id === Number(boton.dataset.id));
  if (!usuario) return;
  if (boton.dataset.accion === 'editar') formularioUsuario(usuario);
  if (boton.dataset.accion === 'reactivar') formularioUsuario(usuario, { reactivar: true });
  if (boton.dataset.accion === 'eliminar') {
    const confirmado = await confirmar({
      titulo: 'Dar de baja al usuario',
      mensaje: `"${usuario.nombre}" ya no podrá entrar al sistema. Sus ventas y movimientos se conservan con su nombre.`,
      boton: 'Dar de baja',
      peligro: true,
    });
    if (!confirmado) return;
    try {
      await api('/api/admin/usuarios/' + usuario.id, { method: 'DELETE' });
      aviso('Usuario dado de baja', 'exito');
      cargarAdmin();
    } catch (err) {
      aviso(err.message, 'error');
    }
  }
});

document.getElementById('usuarios-bajas').addEventListener('change', () => cargarAdmin());

document.getElementById('cuerpo-sucursales').addEventListener('click', async (e) => {
  const boton = e.target.closest('button[data-accion]');
  if (!boton) return;
  const sucursal = Admin.sucursales.find((s) => s.id === Number(boton.dataset.id));
  if (!sucursal) return;

  if (boton.dataset.accion === 'editar') {
    formularioSucursal(sucursal);
    return;
  }

  if (boton.dataset.accion === 'eliminar-sucursal') {
    const confirmado = await confirmar({
      titulo: `Dar de baja "${sucursal.nombre}"`,
      mensaje: 'La sucursal dejará de aparecer y sus usuarios ya no podrán entrar. Sus ventas, apoyos e inventario se conservan en el historial.',
      boton: 'Dar de baja la sucursal',
      peligro: true,
    });
    if (!confirmado) return;
    try {
      await api('/api/admin/sucursales/' + sucursal.id, { method: 'DELETE' });
      aviso('Sucursal dada de baja', 'exito');
      App.sucursales = await api('/api/admin/sucursales');
      cargarAdmin();
    } catch (err) {
      // Tiene apoyos o pedidos en camino: se explica qué falta (el mensaje es largo para un aviso)
      if (err.codigo === 'SUCURSAL_CON_PENDIENTES') await confirmar({ titulo: 'Todavía no se puede dar de baja', mensaje: err.message, boton: 'Entendido', botonNo: '' });
      else aviso(err.message, 'error');
    }
  }
});

App.alMostrarSeccion.admin = cargarAdmin;
