'use strict';
// Yayın tarihi kuralları:
//  - İleri tarih  -> o günün 00:00'ı (marka saat diliminde); hücrede saat varsa o saat
//  - Bugün        -> çalıştırmadan 1 dk sonra (hücrede ileri bir saat varsa o saat)
//  - Boş / geçmiş -> taslak

function partsInTz(date, tz) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const o = {};
  for (const p of f.formatToParts(date)) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour, mi: +o.minute, s: +o.second };
}

function zonedToUtc(y, m, d, h, mi, tz) {
  const want = Date.UTC(y, m - 1, d, h, mi);
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const p = partsInTz(new Date(guess), tz);
    guess += want - Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
  }
  return new Date(guess);
}

function parseDateCell(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  let m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:[ T]+(\d{1,2}):(\d{2}))?/);
  let y, mo, d, h, mi;
  if (m) { d = +m[1]; mo = +m[2]; y = +m[3]; h = m[4]; mi = m[5]; }
  else if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T]+(\d{1,2}):(\d{2}))?/))) { y = +m[1]; mo = +m[2]; d = +m[3]; h = m[4]; mi = m[5]; }
  else if (/^\d{5}(\.\d+)?$/.test(s)) { // Sheets seri numarası
    const ms = Date.UTC(1899, 11, 30) + Math.round(parseFloat(s) * 86400000);
    const dt = new Date(ms);
    y = dt.getUTCFullYear(); mo = dt.getUTCMonth() + 1; d = dt.getUTCDate();
    const frac = parseFloat(s) % 1;
    if (frac) { const mins = Math.round(frac * 1440); h = Math.floor(mins / 60); mi = mins % 60; }
  } else return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const hasTime = h !== undefined && !(+h === 0 && +mi === 0);
  return { y, m: mo, d, h: hasTime ? +h : 0, mi: hasTime ? +mi : 0, hasTime };
}

function localIso(date, tz) {
  const p = partsInTz(date, tz), z = n => String(n).padStart(2, '0');
  return `${p.y}-${z(p.m)}-${z(p.d)}T${z(p.h)}:${z(p.mi)}:${z(p.s)}`;
}

function resolvePublish(cell, now = new Date(), tz = 'Europe/Istanbul') {
  const p = parseDateCell(cell);
  if (!p) return { mode: 'draft', reason: 'Yayın tarihi boş veya okunamadı; taslak kaydedilecek.' };
  const today = partsInTz(now, tz);
  const key = x => x.y * 10000 + x.m * 100 + x.d;
  if (key(p) < key(today)) return { mode: 'draft', reason: 'Yayın tarihi geçmişte; taslak kaydedilecek.' };
  const plusOne = new Date(now.getTime() + 60000);
  let at;
  if (key(p) === key(today)) {
    at = plusOne;
    if (p.hasTime) { const t = zonedToUtc(p.y, p.m, p.d, p.h, p.mi, tz); if (t > plusOne) at = t; }
    return { mode: 'now', at, atIso: at.toISOString(), localIso: localIso(at, tz) };
  }
  at = zonedToUtc(p.y, p.m, p.d, p.h, p.mi, tz);
  return { mode: 'future', at, atIso: at.toISOString(), localIso: localIso(at, tz) };
}

module.exports = { parseDateCell, resolvePublish, zonedToUtc, partsInTz, localIso };
