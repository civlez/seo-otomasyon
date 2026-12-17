'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { resolvePublish, parseDateCell } = require('../src/schedule');
const { findConflicts, rankLinkCandidates } = require('../src/similarity');
const { enforceLinks } = require('../src/linking');
const { locs } = require('../src/sitemap');

const TZ = 'Europe/Istanbul';
const NOW = new Date('2026-12-17T14:29:00Z'); // 17:29 İstanbul

test('ileri tarih -> o günün 00:00 (İstanbul)', () => {
  const r = resolvePublish('22.12.2026', NOW, TZ);
  assert.equal(r.mode, 'future');
  assert.equal(r.atIso, '2026-12-21T21:00:00.000Z');
  assert.equal(r.localIso, '2026-12-22T00:00:00');
});
test('bugün -> 1 dk sonra', () => {
  const r = resolvePublish('17.12.2026', NOW, TZ);
  assert.equal(r.mode, 'now');
  assert.equal(r.atIso, '2026-12-17T14:30:00.000Z');
});
test('bugün ama ileri saat verilmişse o saat', () => {
  const r = resolvePublish('17.12.2026 21:00', NOW, TZ);
  assert.equal(r.atIso, '2026-12-17T18:00:00.000Z');
});
test('geçmiş / boş / bozuk -> taslak', () => {
  assert.equal(resolvePublish('01.12.2026', NOW, TZ).mode, 'draft');
  assert.equal(resolvePublish('', NOW, TZ).mode, 'draft');
  assert.equal(resolvePublish('yarın', NOW, TZ).mode, 'draft');
});
test('tarih biçimleri', () => {
  assert.deepEqual(parseDateCell('2026-12-22').d, 22);
  assert.equal(parseDateCell('22/12/2026 14:30').h, 14);
  assert.equal(parseDateCell('46378').y, 2026); // Sheets seri no
  assert.equal(parseDateCell('32.13.2026'), null);
});
test('gün dönümü: İstanbul 00:30 hâlâ "bugün" sayılır', () => {
  const late = new Date('2026-12-17T21:30:00Z'); // 18.12 00:30 İstanbul
  assert.equal(resolvePublish('18.12.2026', late, TZ).mode, 'now');
});

test('çakışma tespiti (Türkçe ekler)', () => {
  const pages = [
    { title: 'Teknik SEO Rehberi', url: 'https://x.com/teknik-seo-denetimi/' },
    { title: 'Kurumsal Web Tasarım', url: 'https://x.com/web-tasarim/' },
  ];
  const c = findConflicts('Teknik SEO denetimi nedir, nasıl yapılır?', pages);
  assert.equal(c.length, 1);
  assert.match(c[0].url, /teknik-seo-denetimi/);
  assert.equal(findConflicts('Core Web Vitals nasıl iyileştirilir?', pages).length, 0);
});
test('iç link adayları ilgili sayfaları seçer', () => {
  const pages = [
    { title: 'Core Web Vitals Nedir', url: 'https://x.com/core-web-vitals/' },
    { title: 'İletişim', url: 'https://x.com/iletisim/' },
    { title: 'Sayfa hızı optimizasyonu', url: 'https://x.com/sayfa-hizi/' },
  ];
  const r = rankLinkCandidates('Core Web Vitals sayfa hızı', pages, 'https://x.com/yeni/');
  assert.ok(r.find(p => p.url.includes('core-web')));
  assert.ok(!r.find(p => p.url.includes('iletisim')));
});

const U = n => `https://x.com/s${n}/`;
const para = n => `<p>${'lorem ipsum '.repeat(40)}${n}</p>`;
test('en fazla 5 link, baş/orta yeni sekme, son aynı sekme', () => {
  let html = '';
  for (let i = 1; i <= 9; i++) html += para(i) + `<p>bkz <a href="${U(i)}">konu ${i}</a></p>`;
  const allowed = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(U);
  const r = enforceLinks(html, { allowed, max: 5 });
  assert.equal(r.links.length, 5);
  const last = r.links[r.links.length - 1];
  assert.equal(last.newTab, false);
  assert.ok(r.links.slice(0, -1).every(l => l.newTab));
  assert.equal((r.html.match(/<a /g) || []).length, 5);
  assert.equal((r.html.match(/target="_blank"/g) || []).length, r.links.filter(l => l.newTab).length);
  assert.ok(r.html.includes('konu 2'), 'çıkarılan linkin metni korunmalı');
});
test('uydurma, tekrar eden ve kendi URL linkleri kaldırılır', () => {
  const html = `<p>a <a href="https://evil.com/">x</a> <a href="${U(1)}">bir</a> <a href="${U(1)}">bir daha</a> <a href="${U(2)}">kendi</a></p>`;
  const r = enforceLinks(html, { allowed: [U(1), U(2)], selfUrl: U(2) });
  assert.equal(r.links.length, 1);
  assert.ok(!r.html.includes('evil.com'));
  assert.ok(r.html.includes('bir daha'));
});

test('sitemap loc ayrıştırma', () => {
  const xml = '<urlset><url><loc>https://x.com/a?x=1&amp;y=2</loc></url><url><loc><![CDATA[https://x.com/b]]></loc></url></urlset>';
  assert.deepEqual(locs(xml), ['https://x.com/a?x=1&y=2', 'https://x.com/b']);
});
