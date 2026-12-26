// description-render.ts — Render sanitizado de las descripciones de fichas
// (ES y EN), encargo Micaot 2026-12-26 (formato de descripciones + enlaces
// solo en verificadas):
//
//   · Separación de párrafos: cada salto de línea del texto separa párrafos.
//   · Negritas sencillas: **texto** → <strong>texto</strong>.
//   · Listas sencillas: líneas que empiezan por '-' o '•' → <ul><li>.
//   · Sanitización anti-código: TODO el texto se escapa; el único HTML que se
//     genera son p/strong/ul/li/a seguros. Sin atributos peligrosos: el único
//     atributo es href, y solo con esquema http/https (los esquemas
//     javascript:, data:, etc. y los destinos con marcado nunca enlazan).
//   · URLs (sueltas o en enlaces Markdown [etiqueta](destino)) son clicables
//     SOLO si la ficha está verificada. En no verificadas quedan en texto
//     plano SIN <a>, sin borrar el texto de la URL (los enlaces Markdown se
//     dejan como «etiqueta: URL», sin sintaxis cruda).

const BARE_TLDS =
  'com|es|net|org|io|eu|app|dev|info|biz|cat|co|edu|gov|online|store|tech|pro|tv|me|xyz|shop|blog|site|cloud|ai';

// Un solo regex con alternativas ordenadas: enlace Markdown primero (para que
// su URL interior no se enlace por separado), luego URLs sueltas. Se aplica en
// UNA pasada sobre texto ya escapado y con las negritas ya resueltas: las
// sustituciones de String.replace no se re-escanean, así que el HTML generado
// (etiquetas <strong> y <a>) nunca se reinterpreta.
const MD_OR_URL_RE = new RegExp(
  '\\[([^\\]\\n]*)\\]\\(([^)\\s]+)\\)' +               // 1: etiqueta, 2: destino Markdown
  '|(https?://[^\\s<]+)' +                             // 3: URL con esquema
  '|(?<![\\w@./])(www\\.[^\\s<]+)' +                   // 4: www.…
  '|((?:[a-zA-Z0-9-]+\\.)+[a-zA-Z]{2,24}/[^\\s<]*)' +  // 5: dominio.tld/ruta
  '|((?:[a-zA-Z0-9-]+\\.)+(?:' + BARE_TLDS + ')(?![a-zA-Z0-9-]))', // 6: dominio.tld
  'g'
);

// Enlace Markdown suelto (para el modo texto plano de fichas no verificadas).
const MD_RE = /\[([^\]\n]*)\]\(([^)\s]+)\)/g;

const BOLD_RE = /\*\*([^*]+)\*\*/g;
const LIST_ITEM_RE = /^[\s]*[-•][\s]+/;
const TRAIL_PUNCT = '.,;:!?)}';

// Clase fija de estilo de enlace (Tailwind Preflight hereda color/sin subrayado
// a los <a>, así que sin esto un enlace es clicable pero visualmente invisible).
const LINK_CLASS = 'text-accent-600 hover:text-accent-800 hover:underline transition-colors';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function stripTrail(url: string): [string, string] {
  let trail = '';
  while (url && TRAIL_PUNCT.includes(url[url.length - 1])) {
    trail = url[url.length - 1] + trail;
    url = url.slice(0, -1);
  }
  return [url, trail];
}

/**
 * href seguro para un destino YA escapado, o null si no se puede enlazar.
 * Solo http/https; dominios sin esquema → https://. Cualquier otro esquema
 * (javascript:, data:, vbscript:, …) o destino con marcado/comillas → null.
 */
function hrefFor(target: string): string | null {
  if (!target || /[<>"'\s]/.test(target)) return null;
  if (/^https?:\/\/[^<>"'\s]+$/i.test(target)) return target;
  if (/^(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,24}(?:[/?#][^<>"'\s]*)?$/.test(target)) {
    return 'https://' + target;
  }
  return null;
}

/** Una línea ya escapada → HTML en línea (negritas + enlaces según `verified`). */
function renderInline(escaped: string, verified: boolean): string {
  // Negritas primero, sobre texto plano escapado (solo **texto** sencillo).
  let out = escaped.replace(BOLD_RE, '<strong>$1</strong>');
  if (!verified) {
    // Texto plano: los enlaces Markdown pierden la sintaxis sin enlazar
    // («etiqueta: URL») y las URLs sueltas se dejan tal cual.
    return out.replace(MD_RE, (_all, label: string, target: string) => {
      const l = (label || '').trim();
      return !l || l === target ? target : `${l}: ${target}`;
    });
  }
  return out.replace(
    MD_OR_URL_RE,
    (match, label, target, url, www, pathy, domain) => {
      if (target !== undefined) {
        // Enlace Markdown [etiqueta](destino).
        const href = hrefFor(target);
        const l = (label || '').trim() || target;
        return href ? `<a href="${href}" class="${LINK_CLASS}">${l}</a>` : `${l}: ${target}`;
      }
      const [u, trail] = stripTrail(url || www || pathy || domain);
      const href = hrefFor(u);
      return href ? `<a href="${href}" class="${LINK_CLASS}">${u}</a>${trail}` : match;
    }
  );
}

export interface RenderDescriptionOptions {
  /** true SOLO si la ficha está verificada: URLs y enlaces Markdown clicables. */
  verified: boolean;
}

/**
 * Descripción de ficha (texto del propietario) → HTML sanitizado:
 * párrafos (<p>), listas (<ul><li>), negritas (<strong>) y —solo en fichas
 * verificadas— enlaces <a> http/https. Todo lo demás queda escapado como texto.
 */
export function renderDescriptionHtml(
  text: string,
  opts: RenderDescriptionOptions = { verified: false }
): string {
  if (!text) return '';
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const blocks: string[] = [];
  let list: string[] = [];

  const flushList = () => {
    if (list.length) {
      blocks.push('<ul class="list-disc pl-5">' + list.map((i) => '<li>' + i + '</li>').join('') + '</ul>');
      list = [];
    }
  };

  for (const raw of lines) {
    if (!raw.trim()) {
      flushList();
      continue;
    }
    const m = raw.match(LIST_ITEM_RE);
    if (m) {
      list.push(renderInline(escapeHtml(raw.slice(m[0].length)), opts.verified));
    } else {
      // Cada salto de línea separa párrafos (separación de párrafos = saltos
      // de línea, encargo 2026-12-26).
      flushList();
      blocks.push('<p>' + renderInline(escapeHtml(raw), opts.verified) + '</p>');
    }
  }
  flushList();
  return blocks.join('\n');
}

/**
 * Descripción con formato → texto plano para contextos que NO renderizan el
 * marcado (tarjetas de listado, meta description, JSON-LD, llms.txt): quita
 * negritas **…**, convierte las líneas de lista en elementos separados por
 * comas y colapsa los saltos de párrafo en espacios. No altera el contenido.
 */
export function plainDescription(text: string): string {
  if (!text) return '';
  return String(text)
    .replace(BOLD_RE, '$1')
    .replace(/\n[ \t]*[-•][ \t]+/g, ', ')
    .replace(/\n+/g, ' ')
    .replace(/:\s*,/g, ': ')
    .replace(/\s+,/g, ',')
    .replace(/,\s*(?=[.,;:!?])/g, '')
    .replace(/,\s*$/, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** `plainDescription` aplicado a todos los valores de un mapa {es: …, en: …}. */
export function plainMap(map: Record<string, string> | null): Record<string, string> | null {
  if (!map) return map;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) out[k] = plainDescription(v);
  return out;
}

/**
 * Mapa {es: html, en: html} de la descripción de una ficha (origen +
 * traducción), listo para el atributo data-tr-html del conmutador de idioma.
 */
export function descriptionHtmlMap(entry: any): Record<string, string> {
  const src: 'es' | 'en' = entry?.lang === 'en' ? 'en' : 'es';
  const tgt: 'es' | 'en' = src === 'en' ? 'es' : 'en';
  const verified = !!entry?.verificado;
  const map: Record<string, string> = {};
  const srcDesc = typeof entry?.descripcion === 'string' ? entry.descripcion : '';
  if (srcDesc.trim()) map[src] = renderDescriptionHtml(srcDesc, { verified });
  const t = entry?.traducciones?.[tgt];
  const tgtDesc = t && typeof t.descripcion === 'string' ? t.descripcion : '';
  if (tgtDesc.trim()) map[tgt] = renderDescriptionHtml(tgtDesc, { verified });
  return map;
}
