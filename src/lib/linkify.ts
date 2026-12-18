// linkify.ts — Enlaces SIEMPRE clicables en los correos salientes (regla Micaot
// 2026-12-18): todo correo lleva <a href> reales en el HTML y la URL completa en
// la parte de texto. Cubre URLs https://, dominios sin esquema (www.…,
// dominio.tld/ruta), direcciones de correo (mailto:) y enlaces Markdown
// [etiqueta](destino) —que se convierten en <a href> con la etiqueta visible y
// en «etiqueta: URL» en la parte de texto, sin sintaxis Markdown cruda—.

const BARE_TLDS =
  'com|es|net|org|io|eu|app|dev|info|biz|cat|co|edu|gov|online|store|tech|pro|tv|me|xyz|shop|blog|site|cloud|ai';

// Un solo regex con alternativas ordenadas para que "info@dominio.com" no se
// parta en dos enlaces. Sobre texto YA escapado (escapeHtml).
const TOKEN_RE = new RegExp(
  '(https?://[^\\s<]+)' +                                  // 1: URL con esquema
  '|(?<![\\w@./])(www\\.[^\\s<]+)' +                       // 2: www.…
  '|((?:[a-zA-Z0-9-]+\\.)+[a-zA-Z]{2,24}/[^\\s<]*)' +      // 3: dominio.tld/ruta
  '|((?:[a-zA-Z0-9-]+\\.)+(?:' + BARE_TLDS + ')(?![a-zA-Z0-9-]))' + // 4: dominio.tld
  '|([\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+)',                   // 5: correo
  'g'
);

// Enlace Markdown [etiqueta](destino) sobre texto YA escapado.
const MD_LINK_RE = /\[([^\]\n]*)\]\(([^)\s]+)\)/g;

const TRAIL_PUNCT = '.,;:!?)}';

function stripTrail(url: string): [string, string] {
  let trail = '';
  while (url && TRAIL_PUNCT.includes(url[url.length - 1])) {
    trail = url[url.length - 1] + trail;
    url = url.slice(0, -1);
  }
  return [url, trail];
}

function toHref(target: string): string {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) return target; // ya lleva esquema
  if (/^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/.test(target)) return 'mailto:' + target;
  return 'https://' + target;
}

function linkifyPlain(escaped: string): string {
  return escaped.replace(TOKEN_RE, (match, url, www, pathy, domain, email) => {
    if (url || www || pathy || domain) {
      const [u, trail] = stripTrail(url || www || pathy || domain);
      return `<a href="${toHref(u).replace(/"/g, '&quot;')}">${u}</a>${trail}`;
    }
    const [e, trail] = stripTrail(email);
    return `<a href="mailto:${e}">${e}</a>${trail}`;
  });
}

/**
 * Convierte en <a href> todas las URLs/correos de un texto YA escapado.
 * Los enlaces Markdown [etiqueta](destino) también quedan como <a href>,
 * sin dejar sintaxis cruda en el HTML.
 */
export function linkifyHtml(escaped: string): string {
  let out = '';
  let last = 0;
  MD_LINK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MD_LINK_RE.exec(escaped))) {
    out += linkifyPlain(escaped.slice(last, m.index));
    const label = m[1].trim() || m[2];
    out += `<a href="${toHref(m[2]).replace(/"/g, '&quot;')}">${label}</a>`;
    last = m.index + m[0].length;
  }
  return out + linkifyPlain(escaped.slice(last));
}

/**
 * Normaliza enlaces Markdown de una parte de texto: [etiqueta](URL) pasa a
 * «etiqueta: URL» para que la URL completa siempre sea visible y no quede
 * sintaxis cruda (regla Micaot 2026-12-18).
 */
export function mdToPlainText(text: string): string {
  return text.replace(/\[([^\]\n]*)\]\(([^)\s]+)\)/g, (_all, label: string, url: string) => {
    const l = label.trim();
    return !l || l === url ? url : `${l}: ${url}`;
  });
}

/** Convierte texto plano en HTML sencillo (párrafos + enlaces clicables). */
export function plainTextToHtml(text: string): string {
  const escape = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const paras = text
    .split(/\n{2,}/)
    .map((block) => {
      const b = block.trim();
      if (!b) return '';
      return '<p>' + b.split('\n').map((l) => linkifyHtml(escape(l))).join('<br>') + '</p>';
    })
    .filter(Boolean);
  return `<html><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;line-height:1.5">${paras.join('\n')}</body></html>`;
}
