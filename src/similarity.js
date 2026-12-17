'use strict';
// Türkçe uyumlu basit benzerlik: normalize + 5 karakter kök + kapsama/jaccard.
const STOP = new Set(['ve', 'ile', 'bir', 'bu', 'icin', 'nedir', 'nasil', 'neden', 'nelerdir', 'mi', 'mu', 'de', 'da', 'en', 'gibi', 'olarak', 'daha', 'hakkinda', 'rehberi', 'the', 'and', 'for', 'what', 'how']);

function norm(s) {
  return String(s || '').toLocaleLowerCase('tr').replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ');
}
function tokens(s) {
  const out = new Set();
  for (const t of norm(s).split(/\s+/)) if (t.length > 2 && !STOP.has(t)) out.add(t.slice(0, 5));
  return out;
}
function score(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return { score: 0, shared: 0 };
  let shared = 0;
  for (const t of A) if (B.has(t)) shared++;
  const contain = shared / Math.min(A.size, B.size);
  const jac = shared / (A.size + B.size - shared);
  return { score: 0.6 * contain + 0.4 * jac, shared };
}
function slugToText(url) {
  try { return decodeURIComponent(new URL(url).pathname).replace(/[-_/]+/g, ' '); } catch { return url; }
}

// candidates: [{title,url,source}] -> eşik üstündeki çakışmalar, skora göre sıralı
function findConflicts(query, candidates, threshold = 0.6) {
  const res = [];
  for (const c of candidates) {
    const text = `${c.title || ''} ${c.url ? slugToText(c.url) : ''}`;
    const { score: s, shared } = score(query, text);
    const need = tokens(query).size <= 1 ? 1 : 2;
    if (s >= threshold && shared >= need) res.push({ ...c, score: Math.round(s * 100) / 100 });
  }
  return res.sort((a, b) => b.score - a.score);
}
// İç link adayları: daha gevşek eşik
function rankLinkCandidates(query, pages, selfUrl, limit = 12, min = 0.25) {
  return pages
    .filter(p => p.url && p.url !== selfUrl)
    .map(p => ({ ...p, ...score(query, `${p.title || ''} ${slugToText(p.url)}`) }))
    .filter(p => p.score >= min && p.shared >= 1)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
module.exports = { norm, tokens, score, findConflicts, rankLinkCandidates, slugToText };
