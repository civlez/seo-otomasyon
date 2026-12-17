'use strict';
// SERP sağlayıcısı: Serper (google.serper.dev). Tarayıcı modu sonraki aşamada eklenecek.
const FORUM = /(reddit\.com|eksisozluk\.com|donanimhaber\.com|quora\.com|sikayetvar\.com|technopat\.net|webmasterforum|forum\.|stackexchange\.com|stackoverflow\.com|webtekno\.com\/forum)/i;

async function search({ apiKey, q, gl = 'tr', hl = 'tr', num = 10 }) {
  if (!apiKey) throw new Error('Serper API anahtarı girilmemiş (Ayarlar).');
  const r = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'X-API-KEY': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ q, gl, hl, num }),
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) throw new Error(`SERP API ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  const organic = (j.organic || []).map((o, i) => ({
    pos: o.position || i + 1, title: o.title, url: o.link, snippet: o.snippet || '',
    domain: hostOf(o.link), forum: FORUM.test(o.link || ''),
  }));
  return { organic, paa: (j.peopleAlsoAsk || []).map(p => p.question), related: (j.relatedSearches || []).map(r => r.query) };
}
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };

// D sütunu: ilk 5 sonuç, tek hücre
function formatTop5(organic) {
  return organic.slice(0, 5).map((o, i) => `${i + 1}) ${o.title} — ${o.domain}${o.forum ? ' [forum]' : ''} — ${o.url}`).join('\n');
}
function serpPromptText(s) {
  const lines = s.organic.slice(0, 10).map(o => `${o.pos}. ${o.title} (${o.domain}${o.forum ? ', FORUM' : ''})\n   ${o.snippet}`);
  if (s.paa.length) lines.push('\nBenzer sorular: ' + s.paa.join(' | '));
  if (s.related.length) lines.push('İlgili aramalar: ' + s.related.join(' | '));
  return lines.join('\n');
}

// --- Rakip sayfa metni (robots.txt'e uyarak) ---
const robotsCache = new Map();
async function allowed(url) {
  try {
    const u = new URL(url);
    if (!robotsCache.has(u.origin)) {
      const r = await fetch(u.origin + '/robots.txt', { signal: AbortSignal.timeout(8000) }).catch(() => null);
      robotsCache.set(u.origin, r && r.ok ? await r.text() : '');
    }
    const lines = robotsCache.get(u.origin).split(/\r?\n/);
    let applies = false; const dis = [];
    for (const l of lines) {
      const m = l.match(/^\s*([A-Za-z-]+)\s*:\s*(.*?)\s*(#.*)?$/);
      if (!m) continue;
      const k = m[1].toLowerCase(), v = m[2];
      if (k === 'user-agent') applies = v === '*' || /seootomasyon/i.test(v);
      else if (applies && k === 'disallow' && v) dis.push(v);
    }
    return !dis.some(d => u.pathname.startsWith(d));
  } catch { return false; }
}
function htmlToText(html) {
  return html.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|tr|br)>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
async function pageText(url, max = 3500) {
  if (!(await allowed(url))) return '';
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'SEOOtomasyonBot/1.0' }, signal: AbortSignal.timeout(12000) });
    if (!r.ok || !/text\/html/i.test(r.headers.get('content-type') || '')) return '';
    return htmlToText(await r.text()).slice(0, max);
  } catch { return ''; }
}
async function topPagesText(organic, n = 3) {
  const pick = organic.filter(o => !o.forum).slice(0, n);
  const out = [];
  for (const o of pick) { const t = await pageText(o.url); if (t) out.push(`## ${o.title} (${o.domain})\n${t}`); }
  return out.join('\n\n');
}
module.exports = { search, formatTop5, serpPromptText, topPagesText, htmlToText };
