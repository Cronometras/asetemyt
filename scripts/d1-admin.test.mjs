import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'vite';
const server = await createServer({ configFile: false, server: { middlewareMode: true }, appType: 'custom' });
const store = await server.ssrLoadModule('/src/lib/firestore-rest.ts');
const publicStore = await server.ssrLoadModule('/src/lib/d1.ts');
const { isAdmin } = await server.ssrLoadModule('/src/lib/admin.ts');
const fichas = await server.ssrLoadModule('/src/pages/api/admin/fichas.ts');
const { GET: stats } = await server.ssrLoadModule('/src/pages/api/admin/stats.ts');
const { GET: health } = await server.ssrLoadModule('/src/pages/api/admin/system-status.ts');
const { GET: claims } = await server.ssrLoadModule('/src/pages/api/admin/claim-action.ts');
const { GET: leads } = await server.ssrLoadModule('/src/pages/api/admin/leads.ts');
const { GET: subscribers } = await server.ssrLoadModule('/src/pages/api/admin/subscribers.ts');
const couponApi = await server.ssrLoadModule('/src/pages/api/admin/coupons.ts');
const { GET: coupons } = await server.ssrLoadModule('/src/pages/api/admin/coupons.ts');
const { GET: outreach } = await server.ssrLoadModule('/src/pages/api/admin/outreach/list.ts');
const { GET: prospectingReports } = await server.ssrLoadModule('/src/pages/api/admin/prospeccion.ts');
const { GET: pipelineList } = await server.ssrLoadModule('/src/pages/api/admin/pipeline/list.ts');
const exclusionsApi = await server.ssrLoadModule('/src/pages/api/admin/bajas.ts');
const { matchesExclusion } = await server.ssrLoadModule('/src/lib/directory-exclusions.ts');
const { isDirectoryExcluded } = await server.ssrLoadModule('/src/lib/directory-exclusions.ts');
const directorySubmit = await server.ssrLoadModule('/src/pages/api/directorio/submit.ts');
const trainingApi = await server.ssrLoadModule('/src/pages/api/user/formacion.ts');
const ownerFicha = await server.ssrLoadModule('/src/pages/api/user/ficha.ts');
const casesApi = await server.ssrLoadModule('/src/pages/api/cases/index.ts');
const jobsApi = await server.ssrLoadModule('/src/pages/api/jobs/index.ts');
const reviewsApi = await server.ssrLoadModule('/src/pages/api/reviews/get.ts');
const leadSubmit = await server.ssrLoadModule('/src/pages/api/leads/submit.ts');
const reviewSubmit = await server.ssrLoadModule('/src/pages/api/reviews/submit.ts');
const claimActions = await server.ssrLoadModule('/src/pages/api/admin/claim-action.ts');
const moderation = await server.ssrLoadModule('/src/pages/api/admin/moderation.ts');
const { validateListingUpdates } = await server.ssrLoadModule('/src/lib/listing-validation.ts');
const { GET: getFicha } = await server.ssrLoadModule('/src/pages/api/ficha/get.ts');
const { POST: updateFicha } = await server.ssrLoadModule('/src/pages/api/ficha/update.ts');

const realFetch = globalThis.fetch;
let user = { email: 'micaot@gmail.com', emailVerified: true, localId: 'owner' };
globalThis.fetch = async (url) => {
  assert.ok(String(url).startsWith('https://identitytoolkit.googleapis.com/'), 'Unexpected external request: ' + url);
  return Response.json({ users: [user] });
};
after(async () => { globalThis.fetch = realFetch; await server.close(); });

function database() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of ['0001_consultores.sql', '0002_software.sql']) sqlite.exec(readFileSync('migrations/' + file, 'utf8'));
  sqlite.exec(`INSERT INTO consultores (id,slug,nombre,tipo,contacto,verificado) VALUES ('existing','existing','Existing','consultor','{"email":"public@example.com"}',1);`);
  sqlite.exec(readFileSync('migrations/0003_app_documents.sql', 'utf8'));
  sqlite.exec(readFileSync('migrations/0004_software_parametros.sql', 'utf8'));
  sqlite.exec(readFileSync('migrations/0006_traducciones.sql', 'utf8'));
  sqlite.exec(readFileSync('migrations/0007_etiquetas.sql', 'utf8'));
  function statement(sql, values = []) {
    const prepared = sqlite.prepare(sql);
    // D1 supports numbered and anonymous parameters. node:sqlite exposes the
    // numbered form as named bindings, so adapt only the binding transport.
    const args = /\?\d/.test(sql) ? [Object.fromEntries(values.map((v, i) => [String(i + 1), v]))] : values;
    return {
      bind: (...next) => statement(sql, next),
      all: async () => ({ results: prepared.all(...args), success: true }),
      first: async () => prepared.get(...args) || null,
      run: async () => ({ success: true, meta: prepared.run(...args) }),
    };
  }
  const DB = { prepare: statement, batch: async (statements) => {
    sqlite.exec('BEGIN');
    try { const result = []; for (const s of statements) result.push(await s.run()); sqlite.exec('COMMIT'); return result; }
    catch (e) { sqlite.exec('ROLLBACK'); throw e; }
  } };
  return { DB, sqlite };
}
function context(env, method = 'GET', body, path = '/api/admin/fichas') {
  const url = new URL('https://example.com' + path);
  return { locals: { runtime: { env } }, url, request: new Request(url, {
    method, headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }) };
}
const fields = data => store.toFirestoreValue(data).mapValue.fields;

test('bilingual owner edits preserve omitted fields and publish translations for both source languages', async () => {
  const { DB, sqlite } = database();
  const env = { DB };
  try {
    for (const [table, src, tgt] of [['consultores', 'es', 'en'], ['software', 'en', 'es']]) {
      const collection = table === 'software' ? 'directorio_software_asetemyt' : 'directorio_consultores_asetemyt';
      const starter = { [tgt]: { descripcion: 'Old', pais: 'Country', servicios: ['First', 'Second'], equipo_cargos: ['Engineer'] } };
      await store.firestoreCreate(env, collection, table, {
        slug: table, nombre: table, tipo: 'empresa', ownerUid: 'owner', lang: src, descripcion: 'Original',
        servicios: JSON.stringify(['a', 'b']), funcionalidades: ['a', 'b'], traducciones: starter,
      });

      const response = await updateFicha(context(env, 'POST', { slug: table, updates: {
        traducciones: { [tgt]: { descripcion: ' Revised ' } },
      } }, '/api/ficha/update'));
      assert.equal(response.status, 200);
      const read = () => getFicha(context(env, 'GET', null, `/api/ficha/get?slug=${table}`)).then(r => r.json());
      const revised = { [tgt]: { ...starter[tgt], descripcion: 'Revised' } };
      assert.deepEqual((await read()).traducciones, revised);
      assert.deepEqual((await read()).servicios, ['a', 'b']);
      assert.deepEqual(JSON.parse(sqlite.prepare(`SELECT traducciones FROM ${table} WHERE id = ?`).get(table).traducciones), revised);

      const field = table === 'software' ? 'funcionalidades' : 'servicios';
      const cleared = await updateFicha(context(env, 'POST', { slug: table, updates: {
        descripcion: '', traducciones: { [tgt]: { descripcion: '', [field]: ['', ' Second translated '] } },
      } }, '/api/ficha/update'));
      assert.equal(cleared.status, 200);
      const data = await read();
      assert.equal(data.descripcion, '');
      assert.equal(data.traducciones[tgt].descripcion, null);
      assert.deepEqual(data.traducciones[tgt][field], [null, 'Second translated']);
      assert.deepEqual(data.traducciones[tgt].equipo_cargos, ['Engineer']);

      const reordered = await updateFicha(context(env, 'POST', { slug: table, updates: {
        [field]: ['b', 'a', 'new'],
      } }, '/api/ficha/update'));
      assert.equal(reordered.status, 200);
      assert.deepEqual((await read()).traducciones[tgt][field], ['Second translated', null, null]);
      assert.equal((await read()).isSoftware, table === 'software');
    }
  } finally { sqlite.close(); }
});

test('existing pipeline includes report provenance and legacy contact names without changing CRM state', async () => {
  const { DB, sqlite } = database();
  const previousUser = user;
  try {
    const opportunity = { company: 'Legacy company', contactName: 'Ana', email: 'ana@example.com', etapa: 'respondido',
      body: 'Original email', informeIds: ['2026-11-03.md'], senalesInformes: [{ senal: 'New line', reportId: '2026-11-03.md' }] };
    await store.firestoreCreate({ DB }, 'outreach_cronometras', 'op-legacy', opportunity);
    await store.firestoreCreate({ DB }, 'outreach_cronometras', 'op-other', { empresa: 'Other', etapa: 'contactado' });
    const response = await pipelineList(context({ DB }, 'GET', null, '/api/admin/pipeline/list?informes=1'));
    const { oportunidades } = await response.json();
    assert.equal(oportunidades.length, 1);
    assert.equal(oportunidades[0].empresa, 'Legacy company');
    assert.equal(oportunidades[0].contactoNombre, 'Ana');
    assert.equal(oportunidades[0].etapa, 'respondido');
    assert.equal(oportunidades[0].body, 'Original email');
    assert.equal(oportunidades[0].senalesInformes[0].senal, 'New line');
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    user = { email: 'visitor@example.com', emailVerified: true, localId: 'visitor' };
    assert.equal((await pipelineList(context({ DB }, 'GET', null, '/api/admin/pipeline/list'))).status, 403);
  } finally { user = previousUser; sqlite.close(); }
});

test('prospecting reports require admin access and serve private Markdown separately from metadata', async () => {
  const { DB, sqlite } = database();
  const previousUser = user;
  try {
    const report = { title: 'Informe privado', date: '2026-11-03', filename: '2026-11-03.md', content: '# Confidencial\n\nSeñales y borradores.' };
    await store.firestoreCreate({ DB }, 'informes_prospeccion', report.filename, report);
    user = { email: 'visitor@example.com', emailVerified: true, localId: 'visitor' };
    for (const suffix of ['', '?id=2026-11-03.md', '?id=2026-11-03.md&download=1']) {
      const denied = await prospectingReports(context({ DB }, 'GET', null, '/api/admin/prospeccion' + suffix));
      assert.equal(denied.status, 403);
      assert.doesNotMatch(await denied.text(), /Confidencial/);
    }
    user = previousUser;
    const listing = await prospectingReports(context({ DB }, 'GET', null, '/api/admin/prospeccion'));
    assert.equal(listing.headers.get('Cache-Control'), 'private, no-store');
    const data = await listing.json();
    assert.equal(data.reports.length, 1);
    assert.equal(data.reports[0].content, undefined);
    const detail = await prospectingReports(context({ DB }, 'GET', null, '/api/admin/prospeccion?id=2026-11-03.md'));
    assert.equal((await detail.json()).report.content, report.content);
    const download = await prospectingReports(context({ DB }, 'GET', null, '/api/admin/prospeccion?id=2026-11-03.md&download=1'));
    assert.match(download.headers.get('Content-Disposition'), /attachment/);
    assert.equal(await download.text(), report.content);
    assert.equal((await prospectingReports(context({ DB }, 'GET', null, '/api/admin/prospeccion?id=2026-11-04.md'))).status, 404);
    assert.equal((await prospectingReports(context({ DB }, 'GET', null, '/api/admin/prospeccion?id=..%2Fsecret.md'))).status, 400);
  } finally { user = previousUser; sqlite.close(); }
});

test('lead form rejects malformed JSON, field types and invalid email before storage', async () => {
  const valid = { slug: 'existing', contactName: 'Ana', contactEmail: 'ana@example.com' };
  for (const body of [null, [], { ...valid, slug: {} }, { ...valid, contactName: 1 },
    { ...valid, contactEmail: 'invalid' }, { ...valid, message: [] }, { ...valid, company: 'x'.repeat(201) }]) {
    const ctx = context({}, 'POST', valid);
    ctx.request = new Request(ctx.url, { method: 'POST', body: JSON.stringify(body) });
    assert.equal((await leadSubmit.POST(ctx)).status, 400);
  }
  const ctx = context({}, 'POST', valid);
  ctx.request = new Request(ctx.url, { method: 'POST', body: '{' });
  assert.equal((await leadSubmit.POST(ctx)).status, 400);
});

test('lead notifications escape input, follow persistence and tolerate delivery failures', async () => {
  const { DB, sqlite } = database();
  const previousFetch = globalThis.fetch;
  let notifications = 0;
  const observed = [];
  try {
    globalThis.fetch = async (_url, options) => {
      notifications++;
      const saved = await store.firestoreListAll({ DB }, 'leads_asetemyt');
      const email = JSON.parse(options.body);
      observed.push({ count: saved.length, contactEmail: saved[0]?.contactEmail, html: email.html });
      return new Response('', { status: 503 });
    };
    const body = { slug: 'existing', contactName: 'Ana', contactEmail: ' ANA@example.com ', company: '<img src=x>', message: '<a href="https://evil.example">click</a>' };
    for (let i = 0; i < 5; i++) assert.equal((await leadSubmit.POST(context({ DB, RESEND_API_KEY: 'test' }, 'POST', body))).status, 201);
    assert.equal((await leadSubmit.POST(context({ DB, RESEND_API_KEY: 'test' }, 'POST', body))).status, 429);
    assert.equal(notifications, 5);
    assert.equal(observed.length, 5);
    observed.forEach((item, index) => {
      assert.equal(item.count, index + 1, 'lead must be saved before notification');
      assert.equal(item.contactEmail, 'ana@example.com');
      assert.match(item.html, /&lt;img/);
      assert.match(item.html, /&lt;a/);
      assert.doesNotMatch(item.html, /<img|<a href="https:\/\/evil/);
    });
  } finally { globalThis.fetch = previousFetch; sqlite.close(); }
});

test('failed lead persistence never sends a notification', async () => {
  const { DB, sqlite } = database();
  const previousFetch = globalThis.fetch;
  let notifications = 0;
  try {
    sqlite.exec("CREATE TRIGGER fail_lead BEFORE INSERT ON app_documents WHEN NEW.collection = 'leads_asetemyt' BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;");
    globalThis.fetch = async () => { notifications++; return Response.json({}); };
    assert.equal((await leadSubmit.POST(context({ DB, RESEND_API_KEY: 'test' }, 'POST', { slug: 'existing', contactName: 'Ana', contactEmail: 'ana@example.com' }))).status, 500);
    assert.equal(notifications, 0);
    assert.equal((await store.firestoreListAll({ DB }, 'leads_asetemyt')).length, 0);
  } finally { globalThis.fetch = previousFetch; sqlite.close(); }
});

test('review statistics include all approved ratings while displaying only 50 reviews', async () => {
  const { DB, sqlite } = database();
  try {
    for (let i = 0; i < 60; i++) {
      await store.firestoreCreate({ DB }, 'reviews_asetemyt', `review-${i}`, fields({
        slug: 'existing', status: 'approved', rating: i < 50 ? 5 : 1,
        createdAt: i < 50 ? '2026-09-30' : '2026-09-01', authorEmail: 'private@example.com',
      }));
    }
    for (const [id, rating, status] of [['invalid', 'bad', 'approved'], ['fraction', 2.5, 'approved'], ['pending', 1, 'pending']]) {
      await store.firestoreCreate({ DB }, 'reviews_asetemyt', id, fields({ slug: 'existing', rating, status }));
    }
    const response = await reviewsApi.GET(context({ DB }, 'GET', undefined, '/api/reviews/get?slug=existing'));
    const payload = await response.json();
    assert.equal(payload.reviews.length, 50);
    assert.equal(payload.aggregate.totalReviews, 60);
    assert.equal(payload.aggregate.avgRating, 4.3);
    assert.deepEqual(payload.aggregate.ratingDistribution, { 1: 10, 2: 0, 3: 0, 4: 0, 5: 50 });
    assert.ok(payload.reviews.every(r => !Object.hasOwn(r, 'authorEmail')));
  } finally { sqlite.close(); }
});

test('review submission rejects malformed fields before accessing storage', async () => {
  const valid = { slug: 'existing', rating: 5, authorName: 'Ana', authorEmail: '', comment: '' };
  for (const body of [null, [], { ...valid, rating: '5' }, { ...valid, rating: 2.5 },
    { ...valid, slug: {} }, { ...valid, authorName: 3 }, { ...valid, authorName: '<b></b>' },
    { ...valid, authorEmail: {} }, { ...valid, authorEmail: 'invalid' }, { ...valid, comment: [] }]) {
    const ctx = context({}, 'POST', valid);
    ctx.request = new Request(ctx.url, { method: 'POST', body: JSON.stringify(body) });
    assert.equal((await reviewSubmit.POST(ctx)).status, 400);
  }
  const ctx = context({}, 'POST', valid);
  ctx.request = new Request(ctx.url, { method: 'POST', body: '{' });
  assert.equal((await reviewSubmit.POST(ctx)).status, 400);
});

test('valid reviews stay pending, normalize email and reject repeat submissions', async () => {
  const { DB, sqlite } = database();
  try {
    const body = { slug: 'existing', rating: 4, authorName: '<b>Ana</b>', authorEmail: ' ANA@example.com ', comment: '<b>Buen servicio</b>' };
    assert.equal((await reviewSubmit.POST(context({ DB }, 'POST', body))).status, 201);
    const [saved] = await store.firestoreListAll({ DB }, 'reviews_asetemyt');
    assert.equal(saved.status, 'pending');
    assert.equal(saved.authorEmail, 'ana@example.com');
    assert.equal(saved.authorName, 'Ana');
    assert.equal(saved.comment, 'Buen servicio');
    assert.ok(!saved.id.includes('example.com'));
    assert.equal((await reviewSubmit.POST(context({ DB }, 'POST', body))).status, 409);
  } finally { sqlite.close(); }
});

test('migration retains existing public rows and private fields never enter public output', async () => {
  const { DB, sqlite } = database();
  const env = { DB };
  const row = await store.firestoreGet(env, 'directorio_consultores_asetemyt', 'existing');
  assert.equal(row.nombre, 'Existing');
  assert.equal(row.verificado, true);
  await store.firestoreUpdate(env, 'directorio_consultores_asetemyt', 'existing', fields({ ownerUid: 'private-user', ownerEmail: 'private@example.com', contactoDesbloqueado: false, nombre: 'Edited' }));
  const publicRow = await publicStore.getConsultorBySlug(DB, 'existing');
  assert.equal(publicRow.nombre, 'Edited');
  assert.equal(publicRow.ownerUid, undefined);
  assert.equal(publicRow.ownerEmail, undefined);
  assert.equal((await store.firestoreGet(env, 'directorio_consultores_asetemyt', 'existing')).ownerUid, 'private-user');
  sqlite.close();
});

test('private records retain nulls, nested maps, arrays and unrelated fields across updates', async () => {
  const { DB, sqlite } = database(); const env = { DB };
  await store.firestoreCreate(env, 'users_asetemyt', 'one', fields({ name: 'Name', optional: null, flags: [true, 3], profile: { city: 'Madrid', country: 'ES' } }));
  await store.firestoreUpdate(env, 'users_asetemyt', 'one', fields({ 'profile.city': 'Barcelona', active: false }));
  const row = await store.firestoreGet(env, 'users_asetemyt', 'one');
  assert.deepEqual(row.profile, { city: 'Barcelona', country: 'ES' });
  assert.deepEqual(row.flags, [true, 3]); assert.equal(row.optional, null); assert.equal(row.active, false);
  assert.equal((await store.firestoreQuery(env, 'users_asetemyt', 'optional', 'EQUAL', { nullValue: null })).length, 1);
  assert.equal((await store.firestoreQuery(env, 'users_asetemyt', 'missing', 'EQUAL', { nullValue: null })).length, 0);
  assert.equal((await store.firestoreQuery(env, 'users_asetemyt', 'active', 'EQUAL', { booleanValue: false })).length, 1);
  await store.firestoreCreate(env, 'users_asetemyt', 'one', fields({ name: 'Replacement' }));
  assert.equal((await store.firestoreGet(env, 'users_asetemyt', 'one')).name, 'Name');
  sqlite.close();
});

test('admin CRUD and bulk operations update D1 and its public projection without Firebase credentials', async () => {
  const { DB, sqlite } = database(); const env = { DB, FIREBASE_API_KEY: 'test' };
  assert.equal((await fichas.POST(context(env, 'POST', { nombre: 'New', slug: 'new' }))).status, 201);
  assert.equal((await fichas.PATCH(context(env, 'PATCH', { slug: 'new', updates: { nombre: 'New name', slug: 'renamed' } }))).status, 200);
  assert.equal(await publicStore.getConsultorBySlug(DB, 'new'), null);
  assert.equal((await publicStore.getConsultorBySlug(DB, 'renamed')).nombre, 'New name');
  assert.equal((await fichas.POST(context(env, 'POST', { nombre: 'Software', slug: 'soft', seccion: 'software' }))).status, 201);
  assert.equal((await publicStore.getSoftwareBySlug(DB, 'soft')).nombre, 'Software');
  const lock = await (await fichas.PUT(context(env, 'PUT', { action: 'lock_all' }))).json();
  assert.equal(lock.updated, 2); assert.equal(lock.skipped, 1);
  assert.equal((await store.firestoreGet(env, 'directorio_consultores_asetemyt', 'new')).contactoDesbloqueado, false);
  assert.equal((await fichas.DELETE(context(env, 'DELETE', { slug: 'renamed' }))).status, 200);
  assert.equal(await publicStore.getConsultorBySlug(DB, 'renamed'), null);
  assert.equal(await store.firestoreGet(env, 'directorio_consultores_asetemyt', 'new'), null);
  assert.equal((await (await fichas.GET(context(env))).json()).fichas.length, 2);
  sqlite.close();
});

test('projection constraints roll back failed writes and bulk transactions', async () => {
  const { DB, sqlite } = database(); const env = { DB };
  await assert.rejects(store.firestoreUpdate(env, 'directorio_consultores_asetemyt', 'existing', fields({ nombre: null })));
  assert.equal((await store.firestoreGet(env, 'directorio_consultores_asetemyt', 'existing')).nombre, 'Existing');
  await assert.rejects(store.firestoreBatchUpdate(env, [
    { collection: 'directorio_consultores_asetemyt', docId: 'existing', fields: fields({ nombre: 'Should roll back' }) },
    { collection: 'directorio_consultores_asetemyt', docId: 'broken', fields: fields({ nombre: 'Missing slug' }) },
  ]));
  assert.equal((await publicStore.getConsultorBySlug(DB, 'existing')).nombre, 'Existing');
  sqlite.close();
});

test('other admins and revocation use D1, ignoring stale KV permissions', async () => {
  const { DB, sqlite } = database(); const env = { DB, BOOTSTRAP_ADMIN_EMAILS: '', CACHE: { get: async () => { throw new Error('KV should not be read'); } } };
  const other = { email: 'other@example.com', emailVerified: true, uid: 'other-user' };
  assert.equal(await isAdmin(env, other), false);
  await store.firestoreCreate(env, 'admins_asetemyt', other.email, fields({ role: 'admin', uid: other.uid }));
  assert.equal(await isAdmin(env, other), true);
  await store.firestoreDelete(env, 'admins_asetemyt', other.email);
  assert.equal(await isAdmin(env, other), false);
  sqlite.close();
});

test('all migrated admin lists and dashboard load from D1 without service-account secrets', async () => {
  const { DB, sqlite } = database(); const env = { DB, FIREBASE_API_KEY: 'test' };
  await store.firestoreCreate(env, 'claims_asetemyt', 'claim', fields({ estado: 'pending', slug: 'existing' }));
  await store.firestoreCreate(env, 'leads_asetemyt', 'lead', fields({ status: 'new' }));
  await store.firestoreCreate(env, 'subscriptions_asetemyt', 'sub', fields({ status: 'active' }));
  const res = await stats(context(env)); assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.totals.consultores, 1); assert.equal(data.claims.pending, 1);
  assert.equal(data.leads.new, 1); assert.equal(data.subscriptions.active, 1);
  assert.deepEqual(data.unavailable, []); assert.equal(data.legacyPrivateDataImported, false);
  for (const endpoint of [claims, leads, subscribers, coupons, outreach]) {
    assert.equal((await endpoint(context(env))).status, 200);
  }
  const healthData = await (await health(context(env))).json();
  assert.equal(healthData.services.d1.ok, true);
  assert.equal(healthData.services.firestore, undefined);
  user = { email: 'unauthorized@example.com', emailVerified: true, localId: 'other' };
  assert.equal((await fichas.POST(context(env, 'POST', { nombre: 'Forbidden', slug: 'forbidden' }))).status, 403);
  user = { email: 'micaot@gmail.com', emailVerified: true, localId: 'owner' };
  sqlite.close();
});

test('bulk lock groups 1,000 records into ten D1 statements', async () => {
  const { DB, sqlite } = database();
  const insert = sqlite.prepare('INSERT INTO app_documents (collection,id,data) VALUES (?,?,?)');
  const collection = 'directorio_consultores_asetemyt';
  const updates = [];
  for (let i = 0; i < 1000; i++) {
    const id = 'bulk-' + i;
    insert.run(collection, id, JSON.stringify({ slug: id, nombre: id, tipo: 'consultor' }));
    updates.push({ collection, docId: id, fields: fields({ contactoDesbloqueado: false }) });
  }
  let queries = 0;
  const batch = DB.batch;
  DB.batch = async statements => { queries += statements.length; return batch(statements); };
  assert.equal(await store.firestoreBatchUpdate({ DB }, updates), 1000);
  assert.equal(queries, 10);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM app_documents WHERE json_extract(data,'$.contactoDesbloqueado') = 0").get().n, 1000);
  sqlite.close();
});

test('contact visibility changes on the next request after bulk actions without a rebuild', async () => {
  const { GET: contact } = await server.ssrLoadModule('/src/pages/api/ficha/contact.ts');
  const { DB, sqlite } = database();
  const env = { DB, FIREBASE_API_KEY: 'test' };
  await store.firestoreCreate(env, 'directorio_consultores_asetemyt', 'unverified', fields({
    slug: 'unverified', nombre: 'Unverified', tipo: 'consultor', verificado: false,
    contactoDesbloqueado: false, contacto: { email: 'contact@example.com', internalNotes: 'private', telefono: { malformed: true } },
  }));
  const read = slug => contact(context(env, 'GET', undefined, '/api/ficha/contact?slug=' + slug));
  assert.deepEqual(await (await read('unverified')).json(), { locked: true, contacto: null });
  assert.equal((await fichas.PUT(context(env, 'PUT', { action: 'unlock_all' }))).status, 200);
  const unlocked = await read('unverified');
  assert.equal(unlocked.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await unlocked.json(), { locked: false, contacto: { email: 'contact@example.com' } });
  assert.equal((await fichas.PUT(context(env, 'PUT', { action: 'lock_all' }))).status, 200);
  const locked = await read('unverified');
  assert.equal(locked.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await locked.json(), { locked: true, contacto: null });
  assert.equal((await (await read('existing')).json()).locked, false, 'Verified listings remain visible');
  sqlite.close();
});
test('admin identities must be verified and match the stored uid', async () => {
 const { DB, sqlite } = database(); const env = { DB, BOOTSTRAP_ADMIN_EMAILS: '' };
 await store.firestoreCreate(env, 'admins_asetemyt', 'admin@example.com', fields({ role:'admin', uid:'real' }));
 assert.equal(await isAdmin(env,{email:'admin@example.com',emailVerified:false,uid:'real'}),false);
 assert.equal(await isAdmin(env,{email:'admin@example.com',emailVerified:true,uid:'other'}),false);
 assert.equal(await isAdmin(env,{email:'admin@example.com',emailVerified:true}),false);
 assert.equal(await isAdmin(env,{email:'admin@example.com',emailVerified:true,uid:'real'}),true);
 sqlite.close();
});
test('case publication requires a session and listing ownership, and queues moderation', async () => {
 const { DB, sqlite }=database(); const env={DB}; user={email:'owner@example.com',emailVerified:true,localId:'owner'};
 const noAuth=context(env,'POST',{slug:'existing',title:'Case',description:'Description'}); noAuth.request.headers.delete('Authorization');
 assert.equal((await casesApi.POST(noAuth)).status,401);
 assert.equal((await casesApi.POST(context(env,'POST',{slug:'existing',title:'Case',description:'Description',authorUid:'owner'}))).status,403);
 await store.firestoreUpdate(env,'directorio_consultores_asetemyt','existing',fields({ownerUid:'owner'}));
 assert.equal((await casesApi.POST(context(env,'POST',{slug:'existing',title:'Case',description:'Description',authorUid:'forged'}))).status,201);
 const rows=await store.firestoreListAll(env,'casos_estudio_asetemyt'); assert.equal(rows[0].authorUid,'owner'); assert.equal(rows[0].status,'pending');
 sqlite.close();
});
test('public jobs and reviews exclude private fields and expired jobs',async()=>{
 const {DB,sqlite}=database(); const env={DB};
 for(const [id,date] of [['future','2099-01-01'],['expired','2000-01-01']]) await store.firestoreCreate(env,'jobs_asetemyt',id,fields({status:'active',title:id,ip:'private-ip',expiresAt:date}));
 await store.firestoreCreate(env,'reviews_asetemyt','email@example.com',fields({slug:'existing',status:'approved',rating:5,authorName:'Public name',authorEmail:'private@example.com',ip:'private-ip'}));
 const jobs=await (await jobsApi.GET(context(env))).json(); assert.equal(jobs.jobs.length,1);assert.equal(jobs.jobs[0].ip,undefined);
 const reviews=await (await reviewsApi.GET(context(env,'GET',null,'/api/reviews/get?slug=existing'))).json();assert.equal(reviews.reviews[0].authorEmail,undefined);assert.equal(reviews.reviews[0].ip,undefined);assert.equal(reviews.reviews[0].id,undefined);
 sqlite.close();
});
test('job and case forms reject invalid JSON and field types before storage', async () => {
  user = { email: 'owner@example.com', emailVerified: true, localId: 'owner' };
  for (const [api, valid, mutations] of [
    [jobsApi, { title: 'Técnico', company: 'Empresa', description: 'Oferta', contactEmail: 'hr@example.com' },
      [{ title: 4 }, { company: [] }, { location: {} }, { salary: 100 }, { type: 'invalid' }, { description: '<b></b>' }, { contactUrl: 'javascript:alert(1)' }]],
    [casesApi, { slug: 'existing', title: 'Caso', description: 'Descripción' },
      [{ slug: {} }, { title: 4 }, { results: [] }, { industry: null }, { method: false }, { description: 'x'.repeat(2001) }]],
  ]) {
    for (const body of [null, [], ...mutations.map(change => ({ ...valid, ...change }))]) {
      const ctx = context({}, 'POST', valid);
      ctx.request = new Request(ctx.url, { method: 'POST', headers: { Authorization: 'Bearer test' }, body: JSON.stringify(body) });
      assert.equal((await api.POST(ctx)).status, 400);
    }
    const ctx = context({}, 'POST', valid);
    ctx.request = new Request(ctx.url, { method: 'POST', headers: { Authorization: 'Bearer test' }, body: '{' });
    assert.equal((await api.POST(ctx)).status, 400);
  }
});

test('job submissions normalize contact data, queue moderation and enforce daily limit', async () => {
  const { DB, sqlite } = database();
  try {
    const body = { title: 'Técnico', company: 'Empresa', description: 'Oferta', contactEmail: ' HR@example.com ', contactUrl: ' https://example.com/jobs ' };
    for (let i = 0; i < 3; i++) assert.equal((await jobsApi.POST(context({ DB }, 'POST', body))).status, 201);
    assert.equal((await jobsApi.POST(context({ DB }, 'POST', body))).status, 429);
    const rows = await store.firestoreListAll({ DB }, 'jobs_asetemyt');
    assert.equal(rows.length, 3);
    assert.ok(rows.every(row => row.status === 'pending' && row.contactEmail === 'hr@example.com' && row.contactUrl === 'https://example.com/jobs' && row.type === 'full-time'));
  } finally { sqlite.close(); }
});

test('job filters include matches beyond the first 100 and cases expose only public fields', async () => {
  const { DB, sqlite } = database();
  try {
    for (let i = 0; i < 101; i++) await store.firestoreCreate({ DB }, 'jobs_asetemyt', `job-${i}`, fields({ status: 'active', title: 'Recent', type: 'full-time', location: 'Madrid', createdAt: '2026-09-30' }));
    await store.firestoreCreate({ DB }, 'jobs_asetemyt', 'match', fields({ status: 'active', title: 'Match', type: 'freelance', location: 'Barcelona', createdAt: '2026-09-01' }));
    const jobs = await (await jobsApi.GET(context({ DB }, 'GET', undefined, '/api/jobs?type=freelance&location=barcelona'))).json();
    assert.deepEqual(jobs.jobs.map(job => job.title), ['Match']);
    await store.firestoreCreate({ DB }, 'casos_estudio_asetemyt', 'case', fields({ slug: 'existing', status: 'published', title: 'Caso', authorUid: 'private-owner', reviewedBy: 'private-admin', reviewedAt: 'private-date' }));
    const response = await casesApi.GET(context({ DB }, 'GET', undefined, '/api/cases?slug=existing'));
    assert.match(response.headers.get('Content-Type'), /application\/json/);
    assert.deepEqual((await response.json()).cases, [{ title: 'Caso' }]);
  } finally { sqlite.close(); }
});

test('claim approval changes ownership atomically without granting a paid verification',async()=>{
 const {DB,sqlite}=database(); const env={DB};user={email:'micaot@gmail.com',emailVerified:true,localId:'admin'};
 await store.firestoreUpdate(env,'directorio_consultores_asetemyt','existing',fields({verificado:false}));
 await store.firestoreCreate(env,'claims_asetemyt','claim',fields({slug:'existing',uid:'new-owner',estado:'pending'}));
 assert.equal((await claimActions.POST(context(env,'POST',{claimId:'claim',action:'approve'}))).status,200);
 const listing=await store.firestoreGet(env,'directorio_consultores_asetemyt','existing');assert.equal(listing.ownerUid,'new-owner');assert.equal(listing.verificado,false);
 assert.deepEqual((await store.firestoreGet(env,'users_asetemyt','new-owner')).fichasReclamadas,['existing']);
 await store.firestoreCreate(env,'claims_asetemyt','conflict',fields({slug:'existing',uid:'intruder',estado:'pending'}));
 assert.equal((await claimActions.POST(context(env,'POST',{claimId:'conflict',action:'approve'}))).status,409);
 assert.equal((await store.firestoreGet(env,'claims_asetemyt','conflict')).estado,'pending'); sqlite.close();
});
test('moderation requires admin and records approval audit',async()=>{
 const {DB,sqlite}=database();const env={DB};user={email:'user@example.com',emailVerified:true,localId:'normal'};
 assert.equal((await moderation.POST(context(env,'POST',{kind:'jobs',id:'job',action:'approve'}))).status,403);
 user={email:'micaot@gmail.com',emailVerified:true,localId:'admin'};
 await store.firestoreCreate(env,'jobs_asetemyt','job',fields({status:'pending',title:'Job'}));
 assert.equal((await moderation.POST(context(env,'POST',{kind:'jobs',id:'job',action:'approve'}))).status,200);
 assert.equal((await store.firestoreGet(env,'jobs_asetemyt','job')).status,'active');assert.equal((await store.firestoreListAll(env,'admin_audit')).length,1);sqlite.close();
});
test('listing validation rejects executable URLs and malformed fields',()=>{
 assert.ok(validateListingUpdates({logo:'javascript:alert(1)'}));assert.ok(validateListingUpdates({especialidades:'not-array'}));assert.ok(validateListingUpdates({contacto:{web:'data:text/html,x'}}));
 assert.equal(validateListingUpdates({descripcion:'Text',especialidades:['Lean'],contacto:{web:'https://example.com',email:'user@example.com'}}),null);
});


test('owner workspace protects requests and project editing across listings', async () => {
 const {DB,sqlite}=database(); const env={DB};
 try {
  user={email:'owner@example.com',emailVerified:true,localId:'owner'};
  await store.firestoreUpdate(env,'directorio_consultores_asetemyt','existing',fields({ownerUid:'owner'}));
  await store.firestoreCreate(env,'leads_asetemyt','lead',fields({slug:'existing',contactName:'Ana',contactEmail:'ana@example.com',status:'new',ip:'private'}));
  const read=()=>ownerFicha.GET(context(env,'GET',undefined,'/api/user/ficha?slug=existing'));
  const anonymous=context(env,'GET',undefined,'/api/user/ficha?slug=existing');anonymous.request.headers.delete('Authorization');
  assert.equal((await ownerFicha.GET(anonymous)).status,401);
  assert.equal((await (await read()).json()).leads[0].ip,undefined);
  assert.equal((await ownerFicha.PATCH(context(env,'PATCH',{slug:'existing',id:'lead',status:'contacted',ownerNotes:'Llamar mañana'}))).status,200);
  assert.equal((await store.firestoreGet(env,'leads_asetemyt','lead')).ownerNotes,'Llamar mañana');
  await store.firestoreCreate(env,'leads_asetemyt','other',fields({slug:'other',status:'new'}));
  assert.equal((await ownerFicha.PATCH(context(env,'PATCH',{slug:'existing',id:'other',status:'closed',ownerNotes:''}))).status,404);
  const project={slug:'existing',title:'Trabajo',description:'Descripción',results:'Resultado',documents:[{label:'Informe',url:'https://example.com/report.pdf'}]};
  assert.equal((await casesApi.POST(context(env,'POST',{...project,documents:[{label:'Mal',url:'javascript:alert(1)'}]}))).status,400);
  assert.equal((await casesApi.POST(context(env,'POST',project))).status,201);
  const [saved]=await store.firestoreListAll(env,'casos_estudio_asetemyt');
  await store.firestoreUpdate(env,'casos_estudio_asetemyt',saved.id,fields({status:'published'}));
  const publicCases=()=>casesApi.GET(context(env,'GET',undefined,'/api/cases?slug=existing'));
  assert.deepEqual((await (await publicCases()).json()).cases[0].documents,project.documents);
  assert.equal((await casesApi.PATCH(context(env,'PATCH',{...project,id:saved.id,action:'edit',title:'Actualizado'}))).status,200);
  assert.equal((await store.firestoreGet(env,'casos_estudio_asetemyt',saved.id)).status,'pending');
  assert.equal((await (await publicCases()).json()).cases.length,0);
  user={email:'outsider@example.com',emailVerified:true,localId:'outsider'};
  assert.equal((await read()).status,403);
  assert.equal((await ownerFicha.PATCH(context(env,'PATCH',{slug:'existing',id:'lead',status:'closed',ownerNotes:''}))).status,403);
  assert.equal((await casesApi.PATCH(context(env,'PATCH',{slug:'existing',id:saved.id,action:'withdraw'}))).status,403);
  user={email:'owner@example.com',emailVerified:true,localId:'owner'};
  await store.firestoreUpdate(env,'directorio_consultores_asetemyt','existing',fields({verificado:false}));
  assert.equal((await casesApi.PATCH(context(env,'PATCH',{...project,id:saved.id,action:'edit'}))).status,403);
  assert.equal((await casesApi.PATCH(context(env,'PATCH',{slug:'existing',id:saved.id,action:'withdraw'}))).status,200);
  assert.equal((await store.firestoreGet(env,'casos_estudio_asetemyt',saved.id)).status,'archived');
 } finally {sqlite.close();}
});

test('owner receives a saved opportunity even if admin notification fails', async()=>{
 const {DB,sqlite}=database();const previousFetch=globalThis.fetch;const recipients=[];
 try {
  await store.firestoreUpdate({DB},'directorio_consultores_asetemyt','existing',fields({ownerUid:'owner',ownerEmail:'owner@example.com'}));
  globalThis.fetch=async(url,options)=>{
   const payload=JSON.parse(options.body);recipients.push(payload.to[0]);
   assert.equal((await store.firestoreListAll({DB},'leads_asetemyt')).length,1);
   if(payload.to[0]==='info@asetemyt.com') throw new Error('Unavailable');
   assert.match(payload.html,/mi-cuenta\/ficha/);return Response.json({id:'sent'});
  };
  assert.equal((await leadSubmit.POST(context({DB,RESEND_API_KEY:'test'},'POST',{slug:'existing',contactName:'Ana',contactEmail:'ana@example.com'}))).status,201);
  assert.deepEqual(recipients,['info@asetemyt.com','owner@example.com']);
 } finally {globalThis.fetch=previousFetch;sqlite.close();}
});


test('training belongs to its listing owner and requires review after edits',async()=>{
 const {DB,sqlite}=database();const env={DB};
 try{
  user={email:'owner@example.com',emailVerified:true,localId:'owner'};
  const body={slug:'existing',action:'edit',description:'Formación a medida',courses:'Curso Lean: diagnóstico y ejercicios',methodology:'Casos prácticos',format:'Online'};
  assert.equal((await trainingApi.PATCH(context(env,'PATCH',body))).status,403);
  await store.firestoreUpdate(env,'directorio_consultores_asetemyt','existing',fields({ownerUid:'owner'}));
  assert.equal((await trainingApi.PATCH(context(env,'PATCH',{...body,courses:[]}))).status,400);
  assert.equal((await trainingApi.PATCH(context(env,'PATCH',body))).status,200);
  assert.equal((await store.firestoreGet(env,'formaciones_asetemyt','existing')).status,'pending');
  user={email:'micaot@gmail.com',emailVerified:true,localId:'admin'};
  assert.equal((await moderation.POST(context(env,'POST',{kind:'training',id:'existing',action:'approve'}))).status,200);
  assert.equal((await store.firestoreGet(env,'formaciones_asetemyt','existing')).status,'published');
  user={email:'owner@example.com',emailVerified:true,localId:'owner'};
  assert.equal((await trainingApi.PATCH(context(env,'PATCH',body))).status,200);
  assert.equal((await store.firestoreGet(env,'formaciones_asetemyt','existing')).status,'pending');
  await store.firestoreUpdate(env,'directorio_consultores_asetemyt','existing',fields({verificado:false}));
  assert.equal((await trainingApi.PATCH(context(env,'PATCH',body))).status,403);
  assert.equal((await trainingApi.PATCH(context(env,'PATCH',{slug:'existing',action:'withdraw'}))).status,200);
  user={email:'micaot@gmail.com',emailVerified:true,localId:'admin'};
  assert.equal((await moderation.POST(context(env,'POST',{kind:'training',id:'existing',action:'approve'}))).status,409);
 }finally{sqlite.close();}
});

test('public listing submission uses D1 and ignores forged publication permissions',async()=>{
 const {DB,sqlite}=database();
 const previousFetch = globalThis.fetch;
 const notifications = [];
 try{
  globalThis.fetch = async (url, options) => {
   assert.equal(url, 'https://api.resend.com/emails');
   const pending = await store.firestoreListAll({DB}, 'pending_consultores_asetemyt');
   notifications.push({ pending: pending.length, mail: JSON.parse(options.body), key: options.headers['Idempotency-Key'] });
   if (notifications.length === 1) return new Response(null, { status: 503 });
   return Response.json({ id: 'mail-id' });
  };
  const env = { DB, RESEND_API_KEY: 'test' };
  const body={nombre:'Nueva Empresa',tipo:'empresa',descripcion:'Servicios industriales',contacto:{email:'info@example.com',web:'https://example.com'},verificado:true,status:'published',ownerUid:'forged'};
  assert.equal((await directorySubmit.POST(context({},'POST',body))).status,503);
  assert.equal((await directorySubmit.POST(context(env,'POST',{...body,contacto:{web:'javascript:alert(1)'}}))).status,400);
  for(let i=0;i<3;i++)assert.equal((await directorySubmit.POST(context(env,'POST',body))).status,201);
  assert.equal((await directorySubmit.POST(context(env,'POST',body))).status,429);
  assert.deepEqual(notifications.map(({ pending }) => pending), [1, 1, 2, 3]);
  assert.equal(notifications[0].key, notifications[1].key);
  assert.notEqual(notifications[1].key, notifications[2].key);
  assert.deepEqual(notifications[0].mail.to, ['info@asetemyt.com']);
  assert.match(notifications[0].mail.text, /Nueva Empresa/);
  const rows=await store.firestoreListAll({DB},'pending_consultores_asetemyt');
  assert.equal(rows.length,3);assert.ok(rows.every(row=>row.status==='pending'&&row.verificado===false&&row.ownerUid===undefined));
 }finally{globalThis.fetch = previousFetch;sqlite.close();}
});

test('listing moderation publishes safely without granting ownership and blocks duplicates',async()=>{
 const {DB,sqlite}=database();const env={DB, RESEND_API_KEY: 'test'};
 const previousFetch = globalThis.fetch;
 const notifications = [];
 try{
  user={email:'micaot@gmail.com',emailVerified:true,localId:'admin'};
  globalThis.fetch = async (url, options) => {
   if (url !== 'https://api.resend.com/emails') return previousFetch(url, options);
   const published = await publicStore.getConsultorBySlug(DB, 'nueva');
   notifications.push({ published: published?.slug, email: JSON.parse(options.body) });
   return Response.json({ id: 'mail-id' });
  };
  const proposal={nombre:'Nueva',slug:'nueva',tipo:'empresa',descripcion:'Servicios',contacto:{email:'empresa@example.com'},status:'pending',ip:'private',ownerUid:'forged'};
  await store.firestoreCreate(env,'pending_consultores_asetemyt','proposal',fields(proposal));
  const approve=id=>moderation.POST(context(env,'POST',{kind:'listings',id,action:'approve'}));
  const generation = () => Number(sqlite.prepare("SELECT value FROM app_migration_state WHERE name='public_cache_gen'").get()?.value ?? 0);
  const before = generation();
  assert.equal((await approve('proposal')).status,200);
  assert.equal(generation(), before + 1);
  const listing=await store.firestoreGet(env,'directorio_consultores_asetemyt','nueva');
  assert.equal(listing.nombre,'Nueva');assert.equal(listing.verificado,false);assert.equal(listing.ownerUid,undefined);assert.equal(listing.ip,undefined);
  assert.equal((await approve('proposal')).status,409);
  await store.firestoreCreate(env,'pending_consultores_asetemyt','duplicate',fields({...proposal,slug:'existing'}));
  assert.equal((await approve('duplicate')).status,409);
  assert.equal(generation(), before + 1);
  assert.equal((await store.firestoreGet(env,'pending_consultores_asetemyt','duplicate')).status,'pending');
  await store.firestoreCreate(env,'pending_consultores_asetemyt','reject',fields({...proposal,slug:'rechazada'}));
  assert.equal((await moderation.POST(context(env,'POST',{kind:'listings',id:'reject',action:'reject'}))).status,200);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].published, 'nueva');
  assert.deepEqual(notifications[0].email.to, ['empresa@example.com']);
  assert.match(notifications[0].email.text, /https:\/\/asetemyt\.com\/directorio\/nueva/);
 }finally{globalThis.fetch = previousFetch;sqlite.close();}
});

test('moderation rejects malformed requests and unsafe legacy listing proposals',async()=>{
 const {DB,sqlite}=database();const env={DB};user={email:'micaot@gmail.com',emailVerified:true,localId:'admin'};
 try{
  const bad=context(env,'POST',{kind:'listings'});bad.request=new Request(bad.url,{method:'POST',headers:{Authorization:'Bearer test'},body:'{'});
  assert.equal((await moderation.POST(bad)).status,400);
  await store.firestoreCreate(env,'pending_consultores_asetemyt','legacy',fields({nombre:'Legacy',slug:'legacy',tipo:'empresa',descripcion:'Texto',status:'pending',contacto:{web:'javascript:alert(1)'}}));
  assert.equal((await moderation.POST(context(env,'POST',{kind:'listings',id:'legacy',action:'approve'}))).status,400);
  assert.equal(await store.firestoreGet(env,'directorio_consultores_asetemyt','legacy'),null);
  assert.equal((await store.firestoreGet(env,'pending_consultores_asetemyt','legacy')).status,'pending');
  assert.equal((await moderation.POST(context(env,'POST',{kind:'listings',id:'legacy',action:'reject'}))).status,200);
 }finally{sqlite.close();}
});


test('coupon management validates benefits, preserves usage and protects used coupons', async () => {
  const { DB, sqlite } = database(); const env = { DB, FIREBASE_API_KEY: 'test' };
  user = { email: 'micaot@gmail.com', emailVerified: true, localId: 'owner' };
  const payload = { code: 'TEST25', type: 'discount', value: 25, maxUses: 10, descripcion: 'Prueba' };
  assert.equal((await couponApi.POST(context(env, 'POST', { ...payload, value: 101 }))).status, 400);
  assert.equal((await couponApi.POST(context(env, 'POST', payload))).status, 201);
  assert.equal((await couponApi.POST(context(env, 'POST', payload))).status, 409);
  await store.firestoreUpdate(env, 'cupones_asetemyt', 'TEST25', fields({ usedCount: 1 }));
  assert.equal((await couponApi.PATCH(context(env, 'PATCH', { id: 'TEST25', activo: false }))).status, 200);
  assert.equal((await store.firestoreGet(env, 'cupones_asetemyt', 'TEST25')).usedCount, 1);
  assert.equal((await couponApi.DELETE(context(env, 'DELETE', { id: 'TEST25' }))).status, 409);
  await store.firestoreCreate(env, 'ficha_payment_intents', 'paid', fields({ fulfilled: true, coupon: { id: 'TEST25' }, email: 'ana@example.com', slug: 'existing' }));
  await store.firestoreCreate(env, 'ficha_payment_intents', 'unpaid', fields({ fulfilled: false, coupon: { id: 'TEST25' }, email: 'pending@example.com' }));
  const detail = await (await couponApi.GET(context(env, 'GET', undefined, '/api/admin/coupons?id=TEST25'))).json();
  assert.equal(detail.uses.length, 1); assert.equal(detail.uses[0].email, 'ana@example.com');
  assert.equal((await couponApi.POST(context(env, 'POST', { ...payload, code: 'REMOVE' }))).status, 201);
  assert.equal((await couponApi.DELETE(context(env, 'DELETE', { id: 'REMOVE' }))).status, 200);
  user = { email: 'visitor@example.com', emailVerified: true, localId: 'visitor' };
  assert.equal((await couponApi.GET(context(env))).status, 403);
  user = { email: 'micaot@gmail.com', emailVerified: true, localId: 'owner' }; sqlite.close();
});


test('public directories prioritize verified entries before featured unverified entries', async () => {
  const { DB, sqlite } = database();
  const env = { DB };
  for (const collection of ['directorio_consultores_asetemyt', 'directorio_software_asetemyt']) {
    await store.firestoreCreate(env, collection, 'first-alphabetically', fields({ slug: 'first-alphabetically', nombre: 'AAA unverified', tipo: 'consultor', lang: 'es', descripcion: '', destacado: true, verificado: false, especialidades: ['lean'], ubicacion: { ciudad: 'Madrid' } }));
    await store.firestoreCreate(env, collection, 'last-alphabetically', fields({ slug: 'last-alphabetically', nombre: 'ZZZ verified', tipo: 'consultor', lang: 'es', descripcion: '', destacado: false, verificado: true, especialidades: ['lean'], ubicacion: { ciudad: 'Madrid' } }));
  }
  for (const entries of [await publicStore.listConsultores(DB), await publicStore.listSoftware(DB), await publicStore.listConsultoresByEspecialidad(DB, 'lean'), await publicStore.listConsultoresByCity(DB, 'Madrid')]) {
    assert.ok(entries.findIndex(e => e.slug === 'last-alphabetically') < entries.findIndex(e => e.slug === 'first-alphabetically'));
  }
  sqlite.close();
});


test('directory opt-outs persist, remove listings and block future creation', async () => {
 const { DB, sqlite } = database(); const env={DB,FIREBASE_API_KEY:'test'};
 user={email:'micaot@gmail.com',emailVerified:true,localId:'owner'};
 const body={nombre:'Existing',domain:'www.example.com',slug:'existing',motivo:'Solicito la baja',fuente:'Petición por email'};
 assert.equal((await exclusionsApi.POST(context(env,'POST',body))).status,200);
 assert.equal(await store.firestoreGet(env,'directorio_consultores_asetemyt','existing'),null);
 assert.equal(await isDirectoryExcluded(env,{contacto:{web:'https://services.example.com/path'}}),true);
 assert.equal(await isDirectoryExcluded(env,{contacto:{web:'https://notexample.com'}}),false);
 assert.equal(await isDirectoryExcluded(env,{contacto:{email:'persona@example.com'}}),true);
 assert.equal((await fichas.POST(context(env,'POST',{nombre:'Recreated',slug:'new',tipo:'empresa',contacto:{web:'example.com'}}))).status,409);
 const stored=await (await exclusionsApi.GET(context(env))).json(); assert.equal(stored.items.length,1);
 assert.equal((await exclusionsApi.POST(context(env,'POST',body))).status,200);
 assert.equal((await exclusionsApi.POST(context(env,'POST',{...body,domain:'invalid'}))).status,400);
 user={email:'visitor@example.com',emailVerified:true,localId:'visitor'};
 assert.equal((await exclusionsApi.GET(context(env))).status,403);
 user={email:'micaot@gmail.com',emailVerified:true,localId:'owner'};sqlite.close();
});


test('opt-outs never exclude unrelated businesses through shared email providers', async () => {
 assert.equal(matchesExclusion({slug:'other',contacto:{email:'other@gmail.com'}},{domain:'gmail.com',slug:'original'}),false);
 assert.equal(matchesExclusion({slug:'original',contacto:{email:'original@gmail.com'}},{domain:'gmail.com',slug:'original'}),true);
 const {DB,sqlite}=database();const env={DB,FIREBASE_API_KEY:'test'};
 user={email:'micaot@gmail.com',emailVerified:true,localId:'owner'};
 const body={nombre:'Original',domain:'gmail.com',motivo:'Baja'};
 assert.equal((await exclusionsApi.POST(context(env,'POST',body))).status,400);
 assert.equal((await exclusionsApi.POST(context(env,'POST',{...body,domain:'original.example',fuente:'Email original'}))).status,200);
 assert.equal((await exclusionsApi.POST(context(env,'POST',{...body,domain:'original.example',fuente:'Segundo intento'}))).status,200);
 const record=await store.firestoreGet(env,'bajas_asetemyt','original.example');
 assert.equal(record.fuente,'Email original');sqlite.close();
});
