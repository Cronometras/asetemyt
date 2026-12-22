import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const articles = JSON.parse(readFileSync('public/data/articles.json', 'utf8')).filter(a => a.status === 'published');
const base = 'https://asetemyt.com';
const bySlug = new Map(articles.map(a => [a.slug,a]));
const get = slug => readFileSync(resolve('dist/blog', slug, 'index.html'), 'utf8');
test('published blog articles render exactly once with self-canonical, schema, title and inbound editorial links', () => {
  assert.equal(articles.length,bySlug.size);
  const inbound = new Map(articles.map(a => [a.slug,new Set()]));
  for (const article of articles) {
    const html = get(article.slug);
    const canonical = base + '/blog/' + article.slug + '/';
    assert.deepEqual([...html.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map(m=>m[1]),[canonical]);
    const schemas=[...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m=>JSON.parse(m[1]));
    const posting=schemas.find(s=>s['@type']==='BlogPosting');
    assert.equal(posting.headline,article.title);
    assert.equal(posting.datePublished,article.publishedAt);
    assert.equal(posting.dateModified,article.updatedAt || article.publishedAt);
    assert.equal((html.match(/<h1(?:\s|>)/g)||[]).length,1);
    assert.ok(!article.content.includes('$$'),article.slug+' raw LaTeX');
    const body=html.match(/<article[\s\S]*?<\/article>/)?.[0] || '';
    for (const m of body.matchAll(/href="(?:https:\/\/asetemyt\.com)?\/blog\/([a-z0-9-]+)\/"/g)) {
      assert.ok(bySlug.has(m[1]),m[1]+' broken article link');
      if (m[1]!==article.slug) inbound.get(m[1]).add(article.slug);
    }
  }
  assert.equal(readdirSync('dist/blog',{withFileTypes:true}).filter(e=>e.isDirectory() && bySlug.has(e.name)).length,articles.length);
  for (const [slug,links] of inbound) assert.ok(links.size,slug+' missing inbound editorial links');
});
test('editorial regression: calculations, definitions and verification disclosure', () => {
  const cases=[
    ['como-contratar-consultor-organizacion-industrial-que-pedir-y-como-evaluar-propuestas',/no certifica conocimientos/],
    ['tarifas-honorarios-consultor-ingenieria-industrial-espana-2026',/60,82 €\/h/],
    ['mujer-ingeniera-industrial-espana-2026',/no permite calcular un incremento de ROI/],
    ['saturacion-operarios-indice-actividad-carga-trabajo',/no una medida directa de tiempo perdido/],
    ['diagrama-hombre-maquina-herramienta-clave-tiempos-muertos',/No se interviene en la zona de mecanizado/],
    ['cronometraje-industria-alimentaria-metodos-tiempos',/No se imputan dos veces/],
    ['ergonomia-y-cronometraje-industrial-factores-humanos-medicion-tiempos',/116-130%/],
    ['como-calcular-el-tiempo-estandar-en-manufactura-guia-practica',/53,28 s/],
    ['tiempos-predeterminados-que-son-y-por-que-importan',/48,4 TMU/],
    ['normativas-y-estandares-en-cronometraje-industrial',/no sustituye al registro horario/],
    ['errores-comunes-en-estudios-de-tiempos-y-como-evitarlos',/evita duplicar conceptos/],
    ['como-realizar-un-estudio-de-tiempos-efectivo-metodologia-paso-a-paso',/No añadir otra vez IF&amp;NP/],
    ['metodos-y-tiempos-tecnicas-de-medicion-del-trabajo',/no una garantía/],
    ['cuando-necesita-tu-empresa-un-estudio-de-tiempos-senales-para-decidirlo',/puesto crítico por unidad/],
  ];
  for (const [slug,re] of cases) assert.match(get(slug),re,slug);
  assert.match(readFileSync('dist/criterios-inclusion/index.html','utf8'),/certificación de capacidades/);
  assert.equal(Math.round((17900+28000/(1-.24))/900*100)/100,60.82);
  assert.equal(Math.round(48.4*.036*1.15*1000)/1000,2.004);
});
test('isolated sitemap contains all published blog canonicals and actual editorial lastmod', async () => {
  const worker = new Miniflare(convertV4MiniflareOptions({
    modules:true,scriptPath:resolve('dist/_worker.js/index.js'),compatibilityDate:'2026-11-10',
    compatibilityFlags:['nodejs_compat'], d1Databases:['DB'],
    outboundService:()=>new Response('Network disabled in fixture',{status:503}),
    serviceBindings:{ASSETS:()=>new Response('Not found',{status:404})}
  }));
  try {
    const db=await worker.getD1Database('DB');
    for (const name of ['0001_consultores.sql','0002_software.sql','0003_app_documents.sql','0004_software_parametros.sql','0005_public_cache.sql','0006_traducciones.sql','0007_etiquetas.sql']) {
      const sql=readFileSync('migrations/'+name,'utf8').replace(/--[^\n]*/g,'');
      for (const st of sql.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g)||[]) await db.prepare(st).run();
    }
    const result=await worker.dispatchFetch(base+'/sitemap.xml');
    assert.equal(result.status,200);
    const xml=await result.text();
    for (const article of articles) {
      const key='<loc>'+base+'/blog/'+article.slug+'/</loc>';
      assert.equal(xml.split(key).length-1,1,article.slug);
      const entry=xml.slice(xml.indexOf(key),xml.indexOf('</url>',xml.indexOf(key)));
      if(article.updatedAt) assert.ok(entry.includes('<lastmod>'+article.updatedAt.slice(0,10)+'</lastmod>'),article.slug);
    }
  } finally { await worker.dispose(); }
});
