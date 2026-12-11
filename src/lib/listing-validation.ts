export function validateListingUpdates(value: any): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'Datos no válidos.';
  for (const key of ['descripcion', 'logo']) if (value[key] !== undefined && (typeof value[key] !== 'string' || value[key].length > (key === 'logo' ? 2048 : 10000))) return 'Texto demasiado largo o no válido.';
  for (const key of ['especialidades', 'servicios']) if (value[key] !== undefined && (!Array.isArray(value[key]) || value[key].length > 50 || value[key].some((x: any) => typeof x !== 'string' || x.length > 500))) return 'Lista no válida.';
  for (const key of ['ubicacion', 'contacto']) {
    if (value[key] === undefined) continue;
    if (!value[key] || typeof value[key] !== 'object' || Array.isArray(value[key]) || Object.values(value[key]).some((x: any) => typeof x !== 'string' || x.length > 2048)) return 'Contacto o ubicación no válidos.';
  }
  // Traducciones de contenido: { es?: {...}, en?: {...} } con los mismos
  // límites que los campos principales. Vacío = sin traducción (se muestra
  // el idioma original), nunca un error.
  if (value.traducciones !== undefined) {
    const tr = value.traducciones;
    if (!tr || typeof tr !== 'object' || Array.isArray(tr)) return 'Traducciones no válidas.';
    for (const [lang, t] of Object.entries(tr)) {
      if (lang !== 'es' && lang !== 'en') return 'Idioma de traducción no válido.';
      if (!t || typeof t !== 'object' || Array.isArray(t)) return 'Traducción no válida.';
      const tt = t as Record<string, any>;
      if (tt.descripcion !== undefined && (typeof tt.descripcion !== 'string' || tt.descripcion.length > 10000)) return 'Texto demasiado largo o no válido.';
      if (tt.pais !== undefined && (typeof tt.pais !== 'string' || tt.pais.length > 2048)) return 'País no válido.';
      for (const key of ['servicios', 'funcionalidades']) if (tt[key] !== undefined && (!Array.isArray(tt[key]) || tt[key].length > 50 || tt[key].some((x: any) => typeof x !== 'string' || x.length > 500))) return 'Lista no válida.';
    }
  }
  for (const url of [value.logo, value.contacto?.web, value.contacto?.linkedin]) {
    if (!url) continue;
    try { const parsed = new URL(url); if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) return 'Utiliza enlaces http o https.'; }
    catch { return 'Utiliza una URL completa con https://.'; }
  }
  if (value.contacto?.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.contacto.email)) return 'Correo no válido.';
  return null;
}
