'use strict';
// İç link kuralları (kod tarafında zorunlu tutulur, modele güvenilmez):
//  - En fazla 5 link, aynı URL tek kez, kendi URL'sine link yok
//  - Sitemap dışı (uydurma) linkler kaldırılır, metni korunur
//  - Yalnızca SON link (metnin son üçte birinde ise) aynı sekmede açılır; diğerleri yeni sekmede
const A_RE = /<a\b[^>]*>[\s\S]*?<\/a>/gi;

function hrefOf(a) { const m = a.match(/href\s*=\s*["']([^"']+)["']/i); return m ? m[1] : ''; }
function innerOf(a) { return a.replace(/^<a\b[^>]*>/i, '').replace(/<\/a>$/i, ''); }
function norm(u) { return String(u).replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase(); }

function enforceLinks(html, { allowed = [], selfUrl = '', max = 5 } = {}) {
  const allow = new Set(allowed.map(norm));
  const self = selfUrl ? norm(selfUrl) : null;
  const found = [];
  let m;
  A_RE.lastIndex = 0;
  while ((m = A_RE.exec(html))) found.push({ idx: m.index, len: m[0].length, raw: m[0], href: hrefOf(m[0]) });

  const seen = new Set();
  const keep = [];
  for (const f of found) {
    const n = norm(f.href);
    f.keep = allow.has(n) && n !== self && !seen.has(n);
    if (f.keep) { seen.add(n); keep.push(f); }
  }
  // fazlaysa eşit aralıklarla seç
  if (keep.length > max) {
    const chosen = new Set();
    for (let i = 0; i < max; i++) chosen.add(keep[Math.round((i * (keep.length - 1)) / (max - 1 || 1))]);
    for (const k of keep) if (!chosen.has(k)) k.keep = false;
  }
  const kept = found.filter(f => f.keep);
  const total = html.length || 1;
  for (const f of kept) f.pos = f.idx / total;

  let out = html;
  for (const f of [...found].reverse()) {
    let rep;
    if (!f.keep) rep = innerOf(f.raw);
    else {
      const last = f === kept[kept.length - 1] && f.pos >= 2 / 3;
      rep = `<a href="${f.href}"${last ? '' : ' target="_blank" rel="noopener"'}>${innerOf(f.raw)}</a>`;
    }
    out = out.slice(0, f.idx) + rep + out.slice(f.idx + f.len);
  }
  const summary = kept.map(f => ({ url: f.href, newTab: !(f === kept[kept.length - 1] && f.pos >= 2 / 3), zone: f.pos < 1 / 3 ? 'baş' : f.pos < 2 / 3 ? 'orta' : 'son' }));
  return { html: out, links: summary, removed: found.length - kept.length };
}
module.exports = { enforceLinks };
