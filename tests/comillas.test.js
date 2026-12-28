'use strict';
// Un nombre con comillas (VENDA 5" X 5M) no debe cortarse en la casilla donde se edita: lo que se escribe
// entre las comillas de value="…" sale igual que como está guardado.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const REPO = path.join(__dirname, '..');
const funcionDe = (archivo, nombre) => {
  const codigo = fs.readFileSync(path.join(REPO, archivo), 'utf8').replace(/\r\n/g, '\n');
  const encontrada = codigo.match(new RegExp(`^function ${nombre}\\(texto\\) \\{\\n[\\s\\S]*?\\n\\}`, 'm'));
  assert.ok(encontrada, `${archivo} tiene la función ${nombre}`);
  return vm.runInNewContext(`(${encontrada[0]})`);
};

// Lo que el navegador lee de un atributo
function leerAtributo(html) {
  const valor = html.match(/value="([^"]*)"/)[1];
  return valor.replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[e]));
}

for (const [archivo, nombre] of [['public/js/app.js', 'escaparHtml'], ['public/js/movil.js', 'escaparHtml'], ['escritorio/paginas/configuracion.js', 'escapar']]) {
  test(`${archivo}: los textos con comillas quedan completos en su casilla`, () => {
    const escapar = funcionDe(archivo, nombre);
    for (const texto of [
      'VENDA ELASTICA 5" X 5M "LE ROY"', "Farmacia D'Leo", 'Sal & limón <500 mg>', '" onfocus="alert(1)', '&quot; ya escapado', 'Ñandú áéíóú 100%', '']) {
      assert.equal(leerAtributo(`<input value="${escapar(texto)}">`), texto);
      assert.doesNotMatch(escapar(texto), /[<>"']/);
    }
    assert.equal(escapar(null), '');
    assert.equal(escapar(undefined), '');
    assert.equal(escapar(0), '0');
    assert.equal(escapar(12.5), '12.5');
  });
}
