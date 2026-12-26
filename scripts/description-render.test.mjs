// description-render.test.mjs — Encargo Micaot 2026-12-26: render de
// descripciones de ficha con enlaces SOLO en verificadas y sanitización anti
// código. Comprueba formato (párrafos/negritas/listas), que intentos de
// <script>, onerror, javascript:, data:, etc. nunca generan HTML inyectado, y
// que las URLs quedan en texto plano en fichas no verificadas sin borrarlas.
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({ configFile: false, server: { middlewareMode: true }, appType: 'custom' });
const { renderDescriptionHtml, descriptionHtmlMap, plainDescription, plainMap } = await server.ssrLoadModule('/src/lib/description-render.ts');

after(() => server.close());

const render = (text, verified) => renderDescriptionHtml(text, { verified: !!verified });

// ---------- Sanitización anti código ----------

test('escapa <script>: el HTML del propietario nunca llega al DOM', () => {
  const out = render('<script>alert("xss")</script> Estudio de tiempos', true);
  assert.ok(!out.includes('<script'), 'sin etiqueta <script generada');
  assert.ok(out.includes('&lt;script&gt;'), 'el texto queda escapado');
  assert.ok(out.includes('Estudio de tiempos'), 'el texto legible se conserva');
});

test('escapa atributos de evento (onerror, onload, onclick)', () => {
  const out = render('<img src=x onerror=alert(1)> Texto', false);
  assert.ok(!/<img/i.test(out), 'sin etiqueta <img generada');
  assert.ok(!/onerror\s*=/i.test(out.replace(/&lt;[^&]*&gt;/g, '')), 'onerror fuera de contexto de etiqueta');
  assert.ok(out.includes('&lt;img src=x onerror=alert(1)&gt;'), 'la cadena queda como texto escapado');
});

test('javascript: nunca genera <a> (ni como URL suelta ni como Markdown)', () => {
  const loose = render('Pulsa javascript:alert(1) aquí', true);
  assert.ok(!loose.includes('<a'), 'sin enlace para javascript:');
  assert.ok(loose.includes('javascript:alert(1)'), 'el texto de la URL se conserva');
  const md = render('Pulsa [este enlace](javascript:alert(1)) aquí', true);
  assert.ok(!md.includes('<a'), 'sin enlace Markdown a javascript:');
  assert.ok(md.includes('javascript:alert(1)'), 'la URL no se borra');
});

test('data:, vbscript: y protocol-relative tampoco enlazan', () => {
  for (const t of ['data:text/html,<b>x</b>', 'vbscript:msgbox(1)', '//evil.com/phish']) {
    const out = render(`Ir a [x](${t})`, true);
    assert.ok(!out.includes('<a'), `sin <a> para ${t}`);
  }
});

test('genera solo p/strong/ul/li/a (más las clases fijas de la lista)', () => {
  const out = render('P1\n\n**N**\n\n- i1\n• i2\n\nhttps://asetemyt.com/', true);
  const tags = [...out.matchAll(/<\/?([a-z]+)(\s[^>]*)?>/g)].map((m) => m[1]);
  for (const tag of tags) {
    assert.ok(['p', 'strong', 'ul', 'li', 'a', 'br'].includes(tag), `tag inesperada: ${tag}`);
  }
  const attrs = [...out.matchAll(/\s([a-z-]+)=/g)].map((m) => m[1]);
  for (const attr of attrs) {
    assert.ok(['href', 'class'].includes(attr), `atributo inesperado: ${attr}`);
  }
});

test('comillas escapadas: no se puede romper un atributo', () => {
  const out = render('Prueba "><script>x</script> "comillas"', true);
  assert.ok(!/<script/i.test(out));
  assert.ok(!/"\s*>/.test(out.replace(/<[^>]+>/g, '')), 'sin cierre de atributo inyectado');
});

// ---------- Formato ----------

test('cada salto de línea separa párrafos (<p>)', () => {
  const out = render('Primer párrafo.\nSegundo párrafo.', false);
  assert.match(out, /^<p>Primer párrafo\.<\/p>\n<p>Segundo párrafo\.<\/p>$/);
});

test('negritas sencillas **texto** → <strong>', () => {
  const out = render('Somos **expertos en 5S** desde 1990.', false);
  assert.ok(out.includes('<strong>expertos en 5S</strong>'));
  assert.ok(!out.includes('**'), 'sin sintaxis cruda');
});

test('listas con - y • → <ul><li>', () => {
  const out = render('Servicios:\n- Cronometraje\n• Muestreo\n- Balanceo', false);
  assert.ok(out.includes('<ul'), 'genera <ul>');
  const items = [...out.matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1]);
  assert.deepEqual(items, ['Cronometraje', 'Muestreo', 'Balanceo']);
});

test('una línea suelta con guion sin espacio NO es lista', () => {
  const out = render('-no-es-lista', false);
  assert.ok(!out.includes('<ul'));
  assert.ok(out.includes('<p>-no-es-lista</p>'));
});

// ---------- Enlaces SOLO en verificadas ----------

test('VERIFICADA: URL suelta entre paréntesis → <a> sin el paréntesis final', () => {
  const out = render('La marca Formación Kaizen (https://www.formacionkaizen.es/) forma parte.', true);
  assert.match(out, /<a href="https:\/\/www\.formacionkaizen\.es\/"[^>]*>https:\/\/www\.formacionkaizen\.es\/<\/a>/);
  assert.ok(!out.includes('formacionkaizen.es/)</a>'), 'el paréntesis queda fuera del enlace');
});

test('VERIFICADA: dominio sin esquema → https:// conservando el texto', () => {
  const out = render('Desarrollador de Cronometras.com (PWA) y WorkSamp.com (app).', true);
  assert.match(out, /<a href="https:\/\/Cronometras\.com"[^>]*>Cronometras\.com<\/a>/);
  assert.match(out, /<a href="https:\/\/WorkSamp\.com"[^>]*>WorkSamp\.com<\/a>/);
});

test('VERIFICADA: enlace Markdown [etiqueta](URL) → <a> con la etiqueta', () => {
  const out = render('Mira [nuestra web](https://ecoserveiacademy.com/cursos) para más.', true);
  assert.match(out, /<a href="https:\/\/ecoserveiacademy\.com\/cursos"[^>]*>nuestra web<\/a>/);
  assert.ok(!out.includes(']('), 'sin sintaxis Markdown cruda');
});

test('los enlaces llevan clase de estilo (visibles pese a Tailwind Preflight)', () => {
  const out = render('Visita https://asetemyt.com/ ahora', true);
  assert.match(out, /<a href="https:\/\/asetemyt\.com\/" class="text-accent-600/);
});

test('NO VERIFICADA: URLs sueltas en texto plano, SIN <a>, sin borrar la URL', () => {
  const out = render(
    'Su oferta se articula a través de las marcas Formación Kaizen (https://www.formacionkaizen.es/) y Ecoservei Academy (https://ecoserveiacademy.com/).',
    false
  );
  assert.ok(!out.includes('<a'), 'ningún enlace en ficha no verificada');
  assert.ok(out.includes('https://www.formacionkaizen.es/'), 'URL 1 conservada');
  assert.ok(out.includes('https://ecoserveiacademy.com/'), 'URL 2 conservada');
  assert.ok(out.includes('&lt;p&gt;') === false);
  assert.ok(out.startsWith('<p>'), 'renderiza el párrafo');
});

test('NO VERIFICADA: enlace Markdown → «etiqueta: URL» en texto plano', () => {
  const out = render('Mira [nuestra web](https://ecoserveiacademy.com/cursos) aquí.', false);
  assert.ok(!out.includes('<a'));
  assert.ok(out.includes('nuestra web: https://ecoserveiacademy.com/cursos'));
});

test('href solo http/https: FTP y demás no enlazan', () => {
  const out = render('Baja el archivo [datos](ftp://servidor.es/datos)', true);
  assert.ok(!out.includes('<a'));
  assert.ok(out.includes('ftp://servidor.es/datos'));
});

// ---------- Mapa ES/EN (data-tr-html) ----------

test('descriptionHtmlMap renderiza ES y EN con la misma regla de verificación', () => {
  const entry = {
    lang: 'es',
    verificado: false,
    descripcion: 'ES con https://formacionkaizen.es/ suelta.',
    traducciones: { en: { descripcion: 'EN with https://formacionkaizen.es/ loose.' } },
  };
  const map = descriptionHtmlMap(entry);
  assert.ok(map.es.includes('<p>'));
  assert.ok(map.en.includes('<p>'));
  assert.ok(!map.es.includes('<a') && !map.en.includes('<a'), 'no verificada: sin enlaces en ningún idioma');

  const verifiedMap = descriptionHtmlMap({ ...entry, verificado: true });
  assert.match(verifiedMap.es, /<a href="https:\/\/formacionkaizen\.es\/"/);
  assert.match(verifiedMap.en, /<a href="https:\/\/formacionkaizen\.es\/"/, 'EN también enlaza si está verificada');
});

test('descriptionHtmlMap: ficha EN con traducción ES cubre ambos idiomas', () => {
  const map = descriptionHtmlMap({
    lang: 'en',
    verificado: true,
    descripcion: 'English desc with WorkSamp.com inside.',
    traducciones: { es: { descripcion: 'Descripción en español con WorkSamp.com dentro.' } },
  });
  assert.match(map.en, /<a href="https:\/\/WorkSamp\.com"[^>]*>WorkSamp\.com<\/a>/);
  assert.match(map.es, /<a href="https:\/\/WorkSamp\.com"[^>]*>WorkSamp\.com<\/a>/);
});

test('descriptionHtmlMap: sin traducción solo está el idioma de origen', () => {
  const map = descriptionHtmlMap({ lang: 'es', verificado: false, descripcion: 'Solo español.' });
  assert.deepEqual(Object.keys(map), ['es']);
});

test('entrada vacía o ausente → cadena vacía', () => {
  assert.equal(render('', true), '');
  assert.equal(renderDescriptionHtml(undefined, { verified: true }), '');
  assert.deepEqual(descriptionHtmlMap({ lang: 'es' }), {});
});

// ---------- plainDescription: texto plano para tarjetas, meta y llms.txt ----------

test('plainDescription quita negritas y colapsa párrafos', () => {
  assert.equal(
    plainDescription('Experto en **cronometraje industrial**.\n\nFundador de **ProdCont**.'),
    'Experto en cronometraje industrial. Fundador de ProdCont.'
  );
});

test('plainDescription convierte líneas de lista en elementos con comas', () => {
  assert.equal(
    plainDescription('Especialidades:\n- Lean Manufacturing\n- 5S\n- SMED\n- Kaizen.\nTexto siguiente.'),
    'Especialidades: Lean Manufacturing, 5S, SMED, Kaizen. Texto siguiente.'
  );
  assert.equal(
    plainDescription('Incluyen:\n• producción ajustada\n• kanban'),
    'Incluyen: producción ajustada, kanban'
  );
});

test('plainDescription conserva URLs y texto sin formato intactos', () => {
  const s = 'Marcas Formación Kaizen (https://www.formacionkaizen.es/) y Ecoservei Academy (https://ecoserveiacademy.com/).';
  assert.equal(plainDescription(s), s);
  assert.equal(plainDescription(''), '');
  assert.equal(plainDescription(undefined), '');
});

test('plainMap aplica el texto plano a todos los idiomas del mapa', () => {
  const m = plainMap({ es: '**Uno**\n- a', en: '**One**\n- b' });
  assert.deepEqual(m, { es: 'Uno, a', en: 'One, b' });
  assert.equal(plainMap(null), null);
});
