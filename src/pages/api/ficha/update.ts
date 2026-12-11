// POST /api/ficha/update — Update a claimed listing (only by owner)
import type { APIRoute } from 'astro';
import { validateListingUpdates } from '../../../lib/listing-validation';
import { getAuthUser } from '../../../lib/auth-server';
import { firestoreUpdate, toFirestoreValue, findListingBySlug } from '../../../lib/firestore-rest';

export const POST: APIRoute = async ({ request, locals }) => {
  const env = (locals as any).runtime?.env || {};
  const apiKey = env.FIREBASE_API_KEY || '';

  const { user, error: authError } = await getAuthUser(request, apiKey);
  if (!user) return new Response(JSON.stringify({ error: 'No autorizado' }), { status: 401 });

  const { slug, updates } = await request.json();
  if (!slug || !updates) return new Response(JSON.stringify({ error: 'Datos incompletos' }), { status: 400 });

  const validationError = validateListingUpdates(updates);
  if (validationError) return Response.json({ error: validationError }, { status: 400 });
  // Find the document by slug in either collection
  const found = await findListingBySlug(env, slug);
  if (!found) return new Response(JSON.stringify({ error: 'Ficha no encontrada' }), { status: 404 });

  if (found.listing.ownerUid !== user.user_id) {
    return new Response(JSON.stringify({ error: 'No eres el propietario de esta ficha' }), { status: 403 });
  }

  // Traducciones de contenido ({ es?: {...}, en?: {...} }): el idioma propio de
  // la ficha vive en los campos principales (descripcion, servicios, ...) y el
  // idioma contrario en traducciones.<lang>. Merge por campos sobre lo ya
  // guardado: campo vacío = quitar esa traducción (la ficha muestra el
  // original); claves ajenas al formulario (funcionalidades, ...) se preservan.
  let traduccionesPlain: Record<string, any> | null = null;
  if (updates.traducciones !== undefined) {
    const srcLang = found.listing.lang === 'en' ? 'en' : 'es';
    const otherLang = srcLang === 'en' ? 'es' : 'en';
    const incoming = (updates.traducciones || {})[otherLang];
    const existingAll: Record<string, any> = found.listing.traducciones || {};
    const mergedLang: Record<string, any> = { ...(existingAll[otherLang] || {}) };
    if (incoming && typeof incoming === 'object') {
      const desc = typeof incoming.descripcion === 'string' ? incoming.descripcion.trim() : '';
      if (desc) mergedLang.descripcion = desc;
      else delete mergedLang.descripcion;
      const serv = Array.isArray(incoming.servicios)
        ? incoming.servicios.filter((x: any) => typeof x === 'string' && x.trim()).map((x: string) => x.trim())
        : [];
      if (serv.length) mergedLang.servicios = serv;
      else delete mergedLang.servicios;
      const pais = typeof incoming.pais === 'string' ? incoming.pais.trim() : '';
      if (pais) mergedLang.pais = pais;
      else delete mergedLang.pais;
    }
    traduccionesPlain = { ...existingAll };
    if (Object.keys(mergedLang).length) traduccionesPlain[otherLang] = mergedLang;
    else delete traduccionesPlain[otherLang];
  }

  // Allowed editable fields
  const allowedFields = ['descripcion', 'especialidades', 'servicios', 'contacto', 'logo', 'ubicacion'];
  const firestoreFields: Record<string, any> = {};

  for (const key of allowedFields) {
    if (updates[key] !== undefined) {
      firestoreFields[key] = toFirestoreValue(updates[key]);
    }
  }
  if (traduccionesPlain !== null) {
    firestoreFields.traducciones = toFirestoreValue(traduccionesPlain);
  }

  if (Object.keys(firestoreFields).length === 0) {
    return new Response(JSON.stringify({ error: 'No hay campos para actualizar' }), { status: 400 });
  }

  // Update in the correct collection
  const ok = await firestoreUpdate(env, found.collection, found.listing.id, firestoreFields);

  if (!ok) return new Response(JSON.stringify({ error: 'Error actualizando ficha' }), { status: 500 });

  // El trigger de app_documents NO proyecta `traducciones` a la tabla espejo
  // pública (mismo caso que contacto — Pitfall #46): sincronización explícita.
  if (traduccionesPlain !== null && env.DB) {
    const table = found.collection === 'directorio_software_asetemyt' ? 'software' : 'consultores';
    await env.DB
      .prepare(`UPDATE ${table} SET traducciones = ? WHERE id = ?`)
      .bind(JSON.stringify(traduccionesPlain), found.listing.id)
      .run();
  }

  return new Response(JSON.stringify({ success: true }), { status: 200 });
};
