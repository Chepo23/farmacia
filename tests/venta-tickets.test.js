'use strict';
// Pantalla de venta (1.0.22): en las horas pesadas llegan a tener un poco más de 20 tickets abiertos, y hay monitores
// táctiles. Que no se pierdan el límite de 30, la barra de tickets (Nuevo ticket y Ver todos fijos a la derecha) ni el
// botón del precio de mayoreo (lo mismo que F11). Cómo se ven con 30 tickets se revisó en el navegador.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.join(__dirname, '..');
const leer = (archivo) => fs.readFileSync(path.join(REPO, archivo), 'utf8').replace(/\r\n/g, '\n');
const venta = leer('public/js/venta.js');
const html = leer('public/index.html');
const css = leer('public/css/app.css');

test('se pueden tener hasta 30 tickets abiertos', () => {
  assert.match(venta, /^const MAX_TICKETS = 30;$/m);
  assert.match(venta, /Se pueden tener hasta \$\{MAX_TICKETS\} tickets abiertos/);
});

test('la barra de tickets: pestañas en dos filas, Nuevo ticket y Ver todos fuera de las pestañas', () => {
  const barra = html.match(/<div id="barra-tickets"[\s\S]*?(?=<div id="franja-caja")/);
  assert.ok(barra, 'index.html tiene la barra de tickets');
  assert.match(barra[0], /id="pestanas-venta"/);
  assert.match(barra[0], /id="ticket-nuevo"/);
  assert.match(barra[0], /id="ticket-todos"[^>]*hidden/, '"Ver todos" empieza escondido');
  // El botón de Nuevo ticket ya no se dibuja dentro de las pestañas (se iría con ellas al deslizarse)
  assert.doesNotMatch(venta.match(/function pintarPestanas\(\) \{[\s\S]*?\n\}/)[0], /ticket-nuevo/);
  assert.match(venta, /function ajustarPestanas\(\)/);
  assert.match(venta, /function abrirTodosLosTickets\(\)/);
  assert.match(css, /\.pestanas-venta \{[^}]*max-height: calc\(var\(--alto-pestana\) \* 2/);
  assert.match(css, /\.pestanas-venta\.compactas \{/);
});

test('el precio de mayoreo tiene botón y hace lo mismo que F11', () => {
  assert.match(html, /<button id="boton-mayoreo"[^>]*>[\s\S]*?Precio mayoreo \(F11\)<\/button>/);
  assert.match(venta, /getElementById\('boton-mayoreo'\)\.addEventListener\('click', \(\) => \{\n\s*trasCapturas\(alternarMayoreo\);/);
  assert.match(venta, /if \(e\.key === 'F11'\) \{ e\.preventDefault\(\); trasCapturas\(alternarMayoreo\); \}/);
  // F11 ya dice su tecla en su botón: no se repite en la ayuda de teclas
  const ayuda = html.match(/<div class="ayuda-teclas una-linea" id="ayuda-teclas-venta">[\s\S]*?<\/div>/)[0];
  assert.doesNotMatch(ayuda, /F11/);
});
