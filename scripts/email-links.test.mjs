// email-links.test.mjs — Regla Micaot 2026-12-18: ningún correo sale con
// enlaces como texto plano. Verifica que linkify genera <a href> para URL
// completa, dominio sin esquema (www.… y dominio.tld/ruta) y correo (mailto:),
// y que sendListingEmail envía HTML + text con la URL completa.
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({ configFile: false, server: { middlewareMode: true }, appType: 'custom' });
const { linkifyHtml, plainTextToHtml } = await server.ssrLoadModule('/src/lib/linkify.ts');

test('linkifyHtml convierte URL completa en <a href>', () => {
  const out = linkifyHtml('Mira tu ficha en https://asetemyt.com/ficha/acme hoy.');
  assert.match(out, /<a href="https:\/\/asetemyt\.com\/ficha\/acme">https:\/\/asetemyt\.com\/ficha\/acme<\/a>/);
  assert.ok(out.endsWith('hoy.'), 'la puntuación final queda fuera del enlace');
});

test('linkifyHtml convierte enlace Markdown implícito y dominios sin esquema', () => {
  const www = linkifyHtml('Entra en www.cronometras.com/demo');
  assert.match(www, /<a href="https:\/\/www\.cronometras\.com\/demo">www\.cronometras\.com\/demo<\/a>/);
  const pathy = linkifyHtml('o en induly.com/precios');
  assert.match(pathy, /<a href="https:\/\/induly\.com\/precios">induly\.com\/precios<\/a>/);
});

test('linkifyHtml convierte correos en mailto:', () => {
  const out = linkifyHtml('Escribe a info@prodcont.com para más');
  assert.match(out, /<a href="mailto:info@prodcont\.com">info@prodcont\.com<\/a>/);
});

test('plainTextToHtml deja Markdown sin sintaxis cruda y URL completa en texto', () => {
  const html = plainTextToHtml('Pulsa [Ver mi ficha](https://asetemyt.com/reclamar?token=abc) ya');
  assert.match(html, /<a href="https:\/\/asetemyt\.com\/reclamar\?token=abc">Ver mi ficha<\/a>/);
  assert.ok(!html.includes(']('), 'sin sintaxis Markdown en el HTML');
});

test('sendListingEmail envía html con <a href> y text con URL completa', async () => {
  const { sendListingEmail } = await server.ssrLoadModule('/src/lib/listing-email.ts');
  let payload = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    payload = JSON.parse(options.body);
    return new Response('{"id":"test"}', { status: 200 });
  };
  try {
    await sendListingEmail('test-key', 'test-key-id', {
      to: 'lead@example.com',
      subject: 'Tu ficha ha sido aprobada',
      text: 'Ver tu ficha: https://asetemyt.com/directorio/acme',
    });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.ok(payload, 'se llamó a Resend');
  assert.match(payload.html, /<a href="https:\/\/asetemyt\.com\/directorio\/acme">/);
  assert.ok(payload.text.includes('https://asetemyt.com/directorio/acme'), 'el text conserva la URL completa');
});

after(() => server.close());
