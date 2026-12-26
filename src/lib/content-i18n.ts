// i18n de CONTENIDO de fichas (descripciones, servicios, país, cargos...).
//
// El conmutador de idioma del sitio es client-side (localStorage `asetemyt-lang`
// + evento `langChange`, ver lib/firebase.ts): el HTML llega en el idioma de
// origen de la ficha y este helper sustituye los textos traducidos al vuelo.
//
// Este módulo NO importa lib/firebase.ts a propósito: ese archivo ejecuta
// initializeApp() al importarse y no debe cargarse en el frontmatter SSR.
// La semántica de getLang() está replicada en getClientLang().
//
// Contrato: cada elemento HOJA (sin hijos) que tenga texto traducible lleva
//   data-tr='{"es":"...","en":"..."}'   (JSON con los textos disponibles)
// y los bloques con HTML renderizado (descripciones de ficha, ver
// description-render.ts) llevan
//   data-tr-html='{"es":"<p>…</p>","en":"<p>…</p>"}'  (HTML sanitizado por idioma).
// El idioma de origen de la ficha siempre está presente; el idioma contrario
// solo si existe traducción (campo `traducciones` de la ficha en D1).
// Si falta el idioma activo, se conserva el texto de origen (fallback).

export type Lang = 'es' | 'en';

/** Older directory records sometimes store their lists as JSON strings. */
export function listingTextList(value: unknown): string[] {
  if (typeof value === 'string') {
    const text = value;
    try { value = JSON.parse(text); }
    catch { return text.trim() ? [text] : []; }
  }
  return Array.isArray(value) ? value.map(item => typeof item === 'string' ? item : '') : [];
}

/** Réplica client-side de getLang() de lib/firebase.ts (sin importar Firebase). */
function getClientLang(): Lang {
  if (typeof window !== 'undefined') {
    const stored = localStorage.getItem('asetemyt-lang');
    if (stored === 'es' || stored === 'en') return stored;
    const browser = navigator.language.toLowerCase();
    if (browser.startsWith('en')) return 'en';
  }
  return 'es';
}

/** Registra el listener de langChange y aplica el idioma actual. Llamar una vez por página. */
export function applyContentI18n(): void {
  const swap = () => {
    const lang: Lang = getClientLang();
    // data-tr-html: HTML ya renderizado y sanitizado por description-render.ts
    // (p/strong/ul/li/a seguros) por idioma. innerHTML es seguro porque el
    // HTML lo genera el sanitizador del servidor, nunca el texto del usuario.
    document.querySelectorAll<HTMLElement>('[data-tr-html]').forEach((el) => {
      let map: Record<string, string>;
      try {
        map = JSON.parse(el.dataset.trHtml || '{}');
      } catch {
        return;
      }
      const html = map[lang] ?? map.es ?? map.en;
      if (typeof html === 'string' && html && el.dataset.trHtmlLang !== lang) {
        el.innerHTML = html;
        el.dataset.trHtmlLang = lang;
      }
    });
    document.querySelectorAll<HTMLElement>('[data-tr]').forEach((el) => {
      let map: Record<string, string>;
      try {
        map = JSON.parse(el.dataset.tr || '{}');
      } catch {
        return;
      }
      const text = map[lang] ?? map.es ?? map.en;
      if (typeof text === 'string' && text && el.textContent !== text) {
        el.textContent = text;
      }
    });
  };
  window.addEventListener('langChange', swap);
  swap();
}

/** Idioma de origen de una ficha ('en' solo si lang='en'; el resto, 'es'). */
export function contentLangs(entry: any): { src: Lang; tgt: Lang } {
  const src: Lang = entry?.lang === 'en' ? 'en' : 'es';
  return { src, tgt: src === 'en' ? 'es' : 'en' };
}

/**
 * Mapa {origen: valor, destino: traducción} para un campo de contenido.
 * - `field` es la clave dentro de traducciones[tgt] ('descripcion', 'servicios',
 *   'funcionalidades', 'pais', 'equipo_cargos', ...).
 * - `index` apunta a la posición en arrays paralelos (servicios[i], equipo[i]).
 * Devuelve null si no hay valor de origen.
 */
export function trField(
  entry: any,
  field: string,
  value: string | null | undefined,
  index?: number
): Record<string, string> | null {
  if (value == null || String(value).trim() === '') return null;
  const { src, tgt } = contentLangs(entry);
  const t = entry?.traducciones?.[tgt];
  let translated: unknown;
  if (t) {
    translated = index != null ? (Array.isArray(t[field]) ? t[field][index] : undefined) : t[field];
  }
  const map: Record<string, string> = { [src]: String(value) };
  if (typeof translated === 'string' && translated.trim()) map[tgt] = translated;
  return map;
}

/** Escapa para atributo HTML (para plantillas de cadena de texto del lado cliente). */
export function escAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** `data-tr="..."` listo para interpolar en una plantilla de cadena de texto. */
export function trAttrs(map: Record<string, string> | null): string {
  return map ? `data-tr="${escAttr(JSON.stringify(map))}"` : '';
}
