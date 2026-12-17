// Google Cloud / Firestore REST API helpers for Cloudflare Workers
// Replaces firebase-admin SDK which requires Node.js
// Compatibility API: with a DB binding, ALL document operations use D1.
// Firebase service-account credentials are only needed by legacy deployments.
import { getDocument, listDocuments, queryDocuments, createDocument, updateDocument, deleteDocument, batchUpdateDocuments } from './d1-documents';

function plainFields(fields: Record<string, any>): Record<string, any> {
  const source = fields.mapValue?.fields || fields;
  return Object.fromEntries(Object.entries(source).map(([key, value]) => [key,
    value && typeof value === 'object' ? parseFirestoreValue(value) : value,
  ]));
}

let cachedToken: { token: string; expiry: number } | null = null;

export async function getAccessToken(env: any): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiry - 60000) return cachedToken.token;

  const clientEmail = env.FIREBASE_SERVICE_ACCOUNT_EMAIL;
  const privateKey = env.FIREBASE_SERVICE_ACCOUNT_KEY?.replace(/\\n/g, '\n');

  if (!clientEmail || !privateKey) throw new Error('Missing Firebase service account credentials');

  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = {
    iss: clientEmail,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  };

  const headerB64 = btoa(JSON.stringify(header)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const payloadB64 = btoa(JSON.stringify(payload)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const toSign = `${headerB64}.${payloadB64}`;

  const pemContents = privateKey
    .replace('-----BEGIN PRIVATE KEY-----', '')
    .replace('-----END PRIVATE KEY-----', '')
    .replace(/\s/g, '');
  const binaryKey = Uint8Array.from(atob(pemContents), (c) => c.charCodeAt(0));

  const key = await crypto.subtle.importKey(
    'pkcs8',
    binaryKey,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(toSign));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${toSign}.${sigB64}`,
  });

  const data = (await tokenResp.json()) as any;
  if (!data.access_token) throw new Error('Failed to get access token: ' + JSON.stringify(data));

  cachedToken = { token: data.access_token, expiry: Date.now() + data.expires_in * 1000 };
  return data.access_token;
}

const FIRESTORE_BASE = 'https://firestore.googleapis.com/v1';

async function requireFirestoreResponse(resp: Response): Promise<void> {
  if (resp.ok) return;
  // Never turn quota/service failures into missing documents or empty lists.
  // In particular, a failed admin lookup must not cache a false permission.
  throw new Error(`Firestore no disponible (HTTP ${resp.status})${resp.status === 429 ? ': cuota agotada' : ''}`);
}

// Read a single document by path
export async function firestoreGet(env: any, collection: string, docId: string): Promise<any | null> {
  if (env.DB) return getDocument(env.DB, collection, docId);
  const token = await getAccessToken(env);
  const projectId = env.FIREBASE_PROJECT_ID || 'asetemyt-ec205';
  const resp = await fetch(
    `${FIRESTORE_BASE}/projects/${projectId}/databases/(default)/documents/${collection}/${docId}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (resp.status === 404) return null;
  await requireFirestoreResponse(resp);
  const doc = await resp.json();
  return { id: doc.name.split('/').pop(), ...parseFirestoreDoc(doc) };
}

// Update specific fields of a document (PATCH)
export async function firestoreUpdate(env: any, collection: string, docId: string, fields: Record<string, any>): Promise<boolean> {
  if (env.DB) return updateDocument(env.DB, collection, docId, plainFields(fields));
  const token = await getAccessToken(env);
  const projectId = env.FIREBASE_PROJECT_ID || 'asetemyt-ec205';
  const fieldMask = Object.keys(fields).map((k) => `updateMask.fieldPaths=${k}`).join('&');
  const resp = await fetch(
    `${FIRESTORE_BASE}/projects/${projectId}/databases/(default)/documents/${collection}/${docId}?${fieldMask}`,
    {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    }
  );
  return resp.ok;
}

// Create a document with a specific ID
export async function firestoreCreate(env: any, collection: string, docId: string, fields: Record<string, any>): Promise<boolean> {
  if (env.DB) return createDocument(env.DB, collection, docId, plainFields(fields));
  const token = await getAccessToken(env);
  const projectId = env.FIREBASE_PROJECT_ID || 'asetemyt-ec205';
  const resp = await fetch(
    `${FIRESTORE_BASE}/projects/${projectId}/databases/(default)/documents/${collection}?documentId=${docId}`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    }
  );
  if (!resp.ok) {
    const errText = await resp.text().catch(() => 'unknown');
    // 409 ALREADY_EXISTS: document was created by a concurrent request — that's fine
    if (resp.status === 409) {
      console.warn(`firestoreCreate: ${collection}/${docId} already exists (concurrent create), continuing`);
      return true;
    }
    console.error(`firestoreCreate failed (${collection}/${docId}): ${resp.status} ${errText}`);
    throw new Error(`Firestore create failed: ${resp.status} ${errText.slice(0, 200)}`);
  }
  return resp.ok;
}

// Query documents with a single field filter
export async function firestoreQuery(env: any, collection: string, field: string, op: string, value: any): Promise<any[]> {
  if (env.DB) return queryDocuments(env.DB, collection, field, op, parseFirestoreValue(value));
  const token = await getAccessToken(env);
  const projectId = env.FIREBASE_PROJECT_ID || 'asetemyt-ec205';
  const resp = await fetch(
    `${FIRESTORE_BASE}/projects/${projectId}/databases/(default)/documents:runQuery`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: collection }],
          where: {
            fieldFilter: {
              field: { fieldPath: field },
              op,
              value,
            },
          },
        },
      }),
    }
  );
  await requireFirestoreResponse(resp);
  const results = await resp.json();
  return results
    .filter((r: any) => r.document)
    .map((r: any) => ({ id: r.document.name.split('/').pop(), ...parseFirestoreDoc(r.document) }));
}

// List ALL documents in a collection (no filter)
export async function firestoreListAll(env: any, collection: string): Promise<any[]> {
  if (env.DB) return listDocuments(env.DB, collection);
  const token = await getAccessToken(env);
  const projectId = env.FIREBASE_PROJECT_ID || 'asetemyt-ec205';
  const resp = await fetch(
    `${FIRESTORE_BASE}/projects/${projectId}/databases/(default)/documents:runQuery`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: collection }],
        },
      }),
    }
  );
  await requireFirestoreResponse(resp);
  const results = await resp.json();
  return results
    .filter((r: any) => r.document)
    .map((r: any) => ({ id: r.document.name.split('/').pop(), ...parseFirestoreDoc(r.document) }));
}

// Parse Firestore REST document format to plain object
export function parseFirestoreDoc(doc: any): Record<string, any> {
  const result: Record<string, any> = {};
  if (!doc.fields) return result;
  for (const [key, val] of Object.entries(doc.fields) as any) {
    result[key] = parseFirestoreValue(val);
  }
  return result;
}

function parseFirestoreValue(val: any): any {
  if (val.stringValue !== undefined) return val.stringValue;
  if (val.integerValue !== undefined) return parseInt(val.integerValue, 10);
  if (val.doubleValue !== undefined) return val.doubleValue;
  if (val.booleanValue !== undefined) return val.booleanValue;
  if (val.timestampValue !== undefined) return val.timestampValue;
  if (val.arrayValue) return (val.arrayValue.values || []).map(parseFirestoreValue);
  if (val.mapValue) return parseFirestoreDoc(val.mapValue);
  if ('nullValue' in val) return null;
  return val;
}

// Convert plain value to Firestore value format
export function toFirestoreValue(val: any): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'number') return Number.isInteger(val) ? { integerValue: val.toString() } : { doubleValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(toFirestoreValue) } };
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

// Delete a document by path
export async function firestoreDelete(env: any, collection: string, docId: string): Promise<boolean> {
  if (env.DB) return deleteDocument(env.DB, collection, docId);
  const token = await getAccessToken(env);
  const projectId = env.FIREBASE_PROJECT_ID || 'asetemyt-ec205';
  const resp = await fetch(
    `${FIRESTORE_BASE}/projects/${projectId}/databases/(default)/documents/${collection}/${docId}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  return resp.ok;
}

// Batch update multiple documents in a single commit (max 500 per batch)
export async function firestoreBatchUpdate(
  env: any,
  updates: Array<{ collection: string; docId: string; fields: Record<string, any> }>
): Promise<number> {
  if (env.DB) return batchUpdateDocuments(env.DB, updates.map(u => ({ ...u, fields: plainFields(u.fields) })));
  const token = await getAccessToken(env);
  const projectId = env.FIREBASE_PROJECT_ID || 'asetemyt-ec205';

  // Split into chunks of 500 (Firestore commit limit)
  let totalUpdated = 0;
  for (let i = 0; i < updates.length; i += 500) {
    const chunk = updates.slice(i, i + 500);

    const writes = chunk.map(u => ({
      update: {
        name: `projects/${projectId}/databases/(default)/documents/${u.collection}/${u.docId}`,
        fields: u.fields,
      },
      updateMask: {
        fieldPaths: Object.keys(u.fields),
      },
    }));

    const resp = await fetch(
      `${FIRESTORE_BASE}/projects/${projectId}/databases/(default)/documents:commit`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ writes }),
      }
    );

    if (resp.ok) {
      totalUpdated += chunk.length;
    } else {
      const errText = await resp.text().catch(() => 'unknown');
      console.error(`firestoreBatchUpdate failed (chunk ${i}): ${resp.status} ${errText}`);
      throw new Error(`Batch update failed: ${resp.status} ${errText.slice(0, 200)}`);
    }
  }

  return totalUpdated;
}

// --- Split collection helpers ---
const COLLECTION_CONSULTORES = 'directorio_consultores_asetemyt';
const COLLECTION_SOFTWARE = 'directorio_software_asetemyt';
const COLLECTION_ARTICULOS = 'articulos_asetemyt';
const COLLECTION_PENDING_CONSULTORES = 'pending_consultores_asetemyt';

/**
 * Search both directory collections by slug. Returns { listing, collection } or null.
 * Performs 2 parallel reads (1 per collection). Cache via KV is delegated to callers
 * that wrap this with getCached(); this function is intentionally un-cached so it
 * can also be used in build-time contexts where KV is not bound.
 */
export async function findListingBySlug(env: any, slug: string): Promise<{ listing: any; collection: string } | null> {
  // Try both collections in parallel
  const [consultResults, softwareResults] = await Promise.all([
    firestoreQuery(env, COLLECTION_CONSULTORES, 'slug', 'EQUAL', { stringValue: slug }),
    firestoreQuery(env, COLLECTION_SOFTWARE, 'slug', 'EQUAL', { stringValue: slug }),
  ]);
  if (consultResults.length > 0) return { listing: consultResults[0], collection: COLLECTION_CONSULTORES };
  if (softwareResults.length > 0) return { listing: softwareResults[0], collection: COLLECTION_SOFTWARE };
  return null;
}

/**
 * Cached variant of findListingBySlug. Wraps with KV cache (1h TTL).
 * On HIT: 0 reads. On MISS: 2 reads (consultores + software in parallel).
 * Use this in routes that look up the same slug repeatedly (claim, edit,
 * review submit, outreach). Build-time contexts should still use the
 * uncached `findListingBySlug`.
 */
export async function findListingBySlugCached(
  env: any,
  slug: string
): Promise<{ listing: any; collection: string } | null> {
  // Lazy import to avoid a circular dep at module load time.
  const { getCached } = await import('./cache');
  return getCached(
    env,
    RUNTIME_CACHE_KEYS.listingBySlug(slug),
    () => findListingBySlug(env, slug),
    3600 // 1h TTL — slugs rarely change identity; mutations invalidate
  );
}

/** Invalidate the cache entry for a slug (call from mutation routes). */
export async function invalidateListingBySlug(env: any, slug: string): Promise<void> {
  const { invalidate } = await import('./cache');
  await invalidate(env, [RUNTIME_CACHE_KEYS.listingBySlug(slug)]);
}

// ---------------------------------------------------------------------------
// BLOQUE 2 — Readers runtime con caché KV
//
// Las páginas públicas (`/directorio`, `/blog`, fichas individuales) ya hacen
// sus lecturas en build-time vía getStaticPaths sobre `firebase.ts`. Pero
// también hay rutas API que sirven el directorio en runtime (ej.
// `/api/directorio/consultores`, `/api/directorio/software`) y endpoints que
// leen fichas individuales (claim, get, update, contact).
//
// Las funciones de aquí abajo unifican esos accesos con caché en KV (24h TTL).
// Cada función hace 1 read de Firestore como MISS; HIT = 0 reads.
//
// Si la KV no está bindeada (local dev), se llama al fetcher directamente,
// igual que sin caché.
// ---------------------------------------------------------------------------

/**
 * Get a single consultore by slug. 1 read on MISS, 0 on HIT.
 * Slug indexado en Firestore — query usa el campo `slug` con equality.
 */
export async function getConsultorBySlug(env: any, slug: string): Promise<any | null> {
  const rows = await firestoreQuery(env, COLLECTION_CONSULTORES, 'slug', 'EQUAL', { stringValue: slug });
  return rows.length > 0 ? rows[0] : null;
}

/**
 * Get a single software by slug. 1 read on MISS, 0 on HIT.
 */
export async function getSoftwareBySlug(env: any, slug: string): Promise<any | null> {
  const rows = await firestoreQuery(env, COLLECTION_SOFTWARE, 'slug', 'EQUAL', { stringValue: slug });
  return rows.length > 0 ? rows[0] : null;
}

/**
 * Get published articulos (blog). 1 read on MISS, 0 on HIT.
 * Orden: publishedAt DESC. Aplica el índice definido en firestore.indexes.json
 * (status ASC, publishedAt DESC).
 */
export async function getPublishedArticulos(env: any, limit?: number): Promise<any[]> {
  // firestoreQuery no soporta limit — devolvemos todo y aplicamos limit aquí.
  // En la práctica `articulos_asetemyt` tiene <50 docs publicados, así que es OK.
  const all = await firestoreQuery(env, COLLECTION_ARTICULOS, 'status', 'EQUAL', { stringValue: 'published' });
  const sorted = all.sort((a: any, b: any) => {
    const da = new Date(a.publishedAt || 0).getTime();
    const db = new Date(b.publishedAt || 0).getTime();
    return db - da;
  });
  return typeof limit === 'number' ? sorted.slice(0, limit) : sorted;
}

/**
 * Get a single articulo by slug (published only). 1 read on MISS, 0 on HIT.
 */
export async function getArticuloBySlug(env: any, slug: string): Promise<any | null> {
  const rows = await firestoreQuery(env, COLLECTION_ARTICULOS, 'slug', 'EQUAL', { stringValue: slug });
  const found = rows.find((r: any) => r.status === 'published');
  return found || null;
}

/**
 * Submit a new consultor/empresa to the pending queue (used by anadir.astro).
 * Generates an ID server-side via crypto.randomUUID() if not provided.
 * Returns the inserted doc ID. 1 write, 0 reads.
 */
export async function submitPendingConsultor(
  env: any,
  input: {
    nombre: string;
    slug: string;
    tipo: 'empresa' | 'consultor' | 'freelance' | 'formacion' | 'centro-tecnologico';
    descripcion?: string;
    especialidades?: string[];
    servicios?: string[];
    ubicacion?: any;
    contacto?: any;
    logo?: string;
    lang: 'es' | 'en';
    id?: string;
  }
): Promise<{ id: string }> {
  const id = input.id ||
    (typeof crypto !== 'undefined' && (crypto as any).randomUUID
      ? (crypto as any).randomUUID()
      : `p-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  const fields = {
    nombre: input.nombre,
    slug: input.slug,
    tipo: input.tipo,
    descripcion: input.descripcion ?? null,
    especialidades: input.especialidades ?? [],
    servicios: input.servicios ?? [],
    ubicacion: input.ubicacion ?? null,
    contacto: input.contacto ?? null,
    logo: input.logo ?? null,
    status: 'pending',
    lang: input.lang,
    submitted_at: new Date().toISOString(),
  };

  const ok = await firestoreCreate(env, COLLECTION_PENDING_CONSULTORES, id, fields);
  if (!ok) throw new Error('Failed to submit pending consultor');
  return { id };
}

// Cache key helpers — versioned to allow atomic invalidation when shape changes.
// These are the cache keys used by the readers above when wrapped with
// getCached() from src/lib/cache.ts.
export const RUNTIME_CACHE_KEYS = {
  consultorBySlug: (slug: string) => `cache:consultor:slug:${slug}:v1`,
  softwareBySlug: (slug: string) => `cache:software:slug:${slug}:v1`,
  articulosPublished: 'cache:articulos:published:v1',
  articuloBySlug: (slug: string) => `cache:articulo:slug:${slug}:v1`,
  listingBySlug: (slug: string) => `cache:listing:slug:${slug}:v1`,
} as const;
