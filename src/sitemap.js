'use strict';
const zlib = require('zlib');
const { slugToText } = require('./similarity');

async function fetchXml(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'SEOOtomasyonBot/1.0' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`Sitemap alınamadı (${r.status}): ${url}`);
  const buf = Buffer.from(await r.arrayBuffer());
  const isGz = url.endsWith('.gz') || (buf[0] === 0x1f && buf[1] === 0x8b);
  return (isGz ? zlib.gunzipSync(buf) : buf).toString('utf8');
}
function locs(xml) {
  return [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/gi)].map(m => m[1].replace(/&amp;/g, '&'));
}
function titleFromUrl(u) {
  const t = slugToText(u).trim();
  return t ? t.replace(/\b\w/g, c => c.toUpperCase()) : u;
}
// Sitemap index ve alt sitemap'leri çözer. Dönüş: [{url,title}]
async function collect(url, depth = 0, seen = new Set()) {
  if (seen.has(url) || depth > 3) return [];
  seen.add(url);
  const xml = await fetchXml(url);
  const list = locs(xml);
  if (/<sitemapindex/i.test(xml)) {
    const out = [];
    for (const child of list) out.push(...await collect(child, depth + 1, seen).catch(() => []));
    return out;
  }
  return list.filter(u => !/\.(jpg|jpeg|png|gif|webp|pdf|svg)(\?|$)/i.test(u)).map(u => ({ url: u, title: titleFromUrl(u) }));
}
module.exports = { collect, locs, titleFromUrl };
