// POST /api/ficha/update — Update a claimed listing as its owner.
import type { APIRoute } from 'astro';
import { validateListingUpdates } from '../../../lib/listing-validation';
import { getAuthUser } from '../../../lib/auth-server';
import { firestoreUpdate, toFirestoreValue, findListingBySlug } from '../../../lib/firestore-rest';
import { updateOwnedListing } from '../../../lib/d1-documents';
import { contentLangs, listingTextList } from '../../../lib/content-i18n';

const editableFields = ['descripcion', 'especialidades', 'servicios', 'contacto', 'logo', 'ubicacion'];
const translatedFields = ['descripcion', 'servicios', 'funcionalidades', 'pais'];

function translationPatch(incoming: Record<string, string | string[]> = {}) {
  return Object.fromEntries(translatedFields.filter(key => incoming[key] !== undefined).map(key => {
    const value = incoming[key];
    return [key, Array.isArray(value) ? value.map(item => item.trim() || null) : value.trim() || null];
  }));
}

function reorderTranslations(previous: string[], next: string[], translations: Array<string | null>) {
  const positions = new Map<string, number[]>();
  previous.forEach((value, index) => {
    const key = value.trim();
    const indices = positions.get(key) || [];
    indices.push(index);
    positions.set(key, indices);
  });
  return next.map(value => {
    const index = positions.get(value.trim())?.shift();
    return index === undefined ? null : (translations[index] || null);
  });
}

export const POST: APIRoute = async ({ request, locals }) => {
  const env = (locals as any).runtime?.env || {};
  const { user } = await getAuthUser(request, env.FIREBASE_API_KEY || '');
  if (!user) return Response.json({ error: 'No autorizado' }, { status: 401 });

  const { slug, updates } = (await request.json().catch(() => null)) || {};
  if (typeof slug !== 'string' || !slug || !updates) {
    return Response.json({ error: 'Datos incompletos' }, { status: 400 });
  }
  const validationError = validateListingUpdates(updates);
  if (validationError) return Response.json({ error: validationError }, { status: 400 });

  const found = await findListingBySlug(env, slug);
  if (!found) return Response.json({ error: 'Ficha no encontrada' }, { status: 404 });
  const { listing, collection } = found;
  if (listing.ownerUid !== user.user_id) {
    return Response.json({ error: 'No eres el propietario de esta ficha' }, { status: 403 });
  }

  const isSoftware = collection === 'directorio_software_asetemyt';
  const listField = isSoftware ? 'funcionalidades' : 'servicios';
  const allowedFields = isSoftware ? [...editableFields, listField] : editableFields;
  const fields = Object.fromEntries(allowedFields.filter(key => updates[key] !== undefined).map(key => [key, updates[key]]));
  const { tgt } = contentLangs(listing);
  const patch = translationPatch(updates.traducciones?.[tgt]);
  const previousTranslations = listing.traducciones?.[tgt]?.[listField];
  if (Array.isArray(fields[listField]) && patch[listField] === undefined &&
      Array.isArray(previousTranslations)) {
    patch[listField] = reorderTranslations(listingTextList(listing[listField]), fields[listField], previousTranslations);
  }
  const translated = Object.entries(patch);
  if (!Object.keys(fields).length && !translated.length) {
    return Response.json({ error: 'No hay campos para actualizar' }, { status: 400 });
  }

  if (env.DB) {
    for (const [key, value] of translated) fields[`traducciones.${tgt}.${key}`] = value;
    const updated = await updateOwnedListing(env.DB, collection, listing.id, user.user_id, fields);
    if (!updated) return Response.json({ error: 'La ficha ya no está disponible para editar' }, { status: 409 });
  } else {
    if (translated.length) {
      fields.traducciones = {
        ...listing.traducciones,
        [tgt]: { ...listing.traducciones?.[tgt], ...Object.fromEntries(translated) },
      };
    }
    const encoded = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, toFirestoreValue(value)]));
    if (!await firestoreUpdate(env, collection, listing.id, encoded)) {
      return Response.json({ error: 'Error actualizando ficha' }, { status: 500 });
    }
  }

  return Response.json({ success: true, traducciones: { [tgt]: patch } });
};
