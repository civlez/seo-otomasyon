'use strict';
const test = require('node:test');
const assert = require('node:assert');
const dbMod = require('../src/db');
const { makePipeline } = require('../src/pipeline');
const realSerp = require('../src/serp');

const NOW = new Date('2026-12-17T14:29:00Z');
const COLS = 'ABCDEFGHIJKLM';

function setup({ approval = '1' } = {}) {
  const db = dbMod.open(':memory:');
  db.setSetting('approval_mode', approval);
  const brandId = db.saveBrand({ name: 'Demo', site_url: 'https://demo.com', platform: 'wordpress', sheet_url: 'https://docs.google.com/spreadsheets/d/SHEET123/edit#gid=0', drive_folder_url: 'https://drive.google.com/drive/folders/FOLD1', wp_user: 'u', tz: 'Europe/Istanbul', seo_plugin: 'yoast' });
  db.replacePages(brandId, [
    { url: 'https://demo.com/teknik-seo-denetimi/', title: 'Teknik SEO Rehberi' },
    { url: 'https://demo.com/web-tasarim/', title: 'Kurumsal Web Tasarım' },
    { url: 'https://demo.com/iletisim/', title: 'İletişim' },
  ]);
  const sheet = [
    ['Yazılacak İçerik Konusu', 'Türü', 'Yayın Tarihi'],
    ['Teknik SEO denetimi nedir, nasıl yapılır?', '', '22.12.2026'],
    ['Sosyal medya reklam yönetimi', 'Hizmet', '17.12.2026'],
    ['Zaten yapılmış konu', '', '', '', '', '', '', '', 'Zamanlandı'],
  ];
  const google = {
    connected: () => true,
    sheetTitle: async () => 'Plan',
    readSheet: async () => sheet.map(r => [...r]),
    writeCells: async (_s, _t, upd) => { for (const u of upd) { const ri = u.row - 1, ci = COLS.indexOf(u.col); (sheet[ri] = sheet[ri] || [])[ci] = u.value; } },
  };
  const wpCalls = [];
  class FakeWP { constructor() {} async publish(a) { wpCalls.push(a); return { id: 77, link: 'https://demo.com/?p=77', status: 'future', seoApplied: true }; } }
  const claude = {
    plan: async (_c, { topic, type }) => ({ type: type || 'Blog', mainKeyword: topic.split(' ').slice(0, 2).join(' ') }),
    analyze: async () => ({ analysis: 'ARAMA NİYETİ: x\nARACIN GÖRÜŞÜ: y', title: 'Kurumsal Web Tasarım Hizmeti: Süreç ve Fiyat Rehberi', meta: 'Kurumsal web tasarım sürecini, teslim aşamalarını ve fiyatı etkileyen etkenleri öğrenin; projenize uygun hizmeti seçmek için rehbere göz atın.', keywords: ['web tasarım', 'kurumsal site'], faq: [{ q: 'a', a: 'b' }] }),
    write: async (_c, { linkCandidates }) => '<p>' + 'x '.repeat(80) + linkCandidates.map(c => `<a href="${c.url}">${c.title}</a> `).join(' x '.repeat(60)) + '</p>' + '<a href="https://uydurma.com/">uydurma</a>',
  };
  const serp = { ...realSerp, search: async () => ({ organic: [1, 2, 3, 4, 5, 6].map(i => ({ pos: i, title: 'T' + i, url: `https://s${i}.com/`, snippet: '', domain: `s${i}.com`, forum: i === 2 })), paa: [], related: [] }), topPagesText: async () => '' };
  const uploads = [];
  const secrets = { get: k => (k === 'serper_api_key' || k === 'claude_api_key' ? 'k' : 'pw'), set() {} };
  const events = [];
  const pipe = makePipeline({ db, secrets, google, emit: (e, p) => events.push([e, p]), deps: { claude, serp, WordPress: FakeWP, now: () => NOW, googleUpload: async (f, n) => { uploads.push(n); return 'https://docs.google.com/document/d/DOC1/edit'; } } });
  return { db, sheet, pipe, brandId, wpCalls, uploads, events };
}

test('kuru çalıştırma: yazmadan plan çıkarır', async () => {
  const { pipe, brandId, wpCalls } = setup();
  const r = await pipe.runBrand(brandId, { dryRun: true });
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].publish.mode, 'future');
  assert.equal(r.items[1].publish.mode, 'now');
  assert.equal(wpCalls.length, 0);
});

test('uçtan uca: çakışma uyarısı, onay modu, zamanlı yayın', async () => {
  const { pipe, brandId, sheet, wpCalls, uploads, db } = setup();
  const sum = await pipe.runBrand(brandId);
  assert.equal(sum.processed, 2);
  assert.equal(sum.conflicts, 1);
  assert.equal(sum.awaiting, 1);

  // çakışan satır
  assert.equal(sheet[1][8], 'Çakışma Bekliyor');
  assert.match(sheet[1][11], /ÇAKIŞMA.*teknik-seo-denetimi/);
  assert.equal(sheet[1][1], 'Blog', 'B boşsa araç türü yazar');

  // onay bekleyen satır: D..J dolu
  const r = sheet[2];
  assert.equal(r[8], 'Onay Bekliyor');
  assert.match(r[3], /^1\) T1 — s1\.com — https:\/\/s1\.com\//);
  assert.match(r[3], /\[forum\]/);
  assert.equal(r[3].split('\n').length, 5);
  assert.ok(r[4].includes('ARACIN GÖRÜŞÜ'));
  assert.ok(r[5] && r[6] && r[7].includes('web tasarım'));
  assert.equal(r[9], 'https://docs.google.com/document/d/DOC1/edit');
  assert.equal(uploads.length, 1);
  assert.equal(wpCalls.length, 0, 'onaydan önce WordPress\'e gitmemeli');
  assert.equal(sheet[3][8], 'Zamanlandı', 'işlenmiş satıra dokunulmaz');

  // ikinci çalıştırma aynı satırları tekrar işlemez
  const again = await pipe.runBrand(brandId);
  assert.equal(again.total, 0);

  // onay -> WordPress
  const jobs = db.listJobs(brandId);
  const approveJob = jobs.find(j => j.status === 'Onay Bekliyor');
  const res = await pipe.publishJob(approveJob.id);
  assert.equal(res.status, 'Zamanlandı');
  assert.equal(wpCalls.length, 1);
  const call = wpCalls[0];
  assert.equal(call.kind, 'page');
  assert.equal(call.mode, 'now');
  assert.equal(call.atIso, '2026-12-17T14:30:00.000Z');
  assert.ok(!call.content.includes('uydurma.com'), 'uydurma link temizlenmeli');
  assert.ok((call.content.match(/<a /g) || []).length <= 5);
  assert.equal(sheet[2][8], 'Zamanlandı');
  assert.equal(sheet[2][10], 'https://demo.com/?p=77');

  // çakışma: "yine de yaz"
  const conflictJob = jobs.find(j => j.status === 'Çakışma Bekliyor');
  const r2 = await pipe.resolveConflict(conflictJob.id, 'write');
  assert.equal(r2.outcome, 'awaiting-approval');
  assert.equal(sheet[1][8], 'Onay Bekliyor');
});

test('onay modu kapalıysa doğrudan yayınlar; ileri tarih future', async () => {
  const { pipe, brandId, sheet, wpCalls } = setup({ approval: '0' });
  await pipe.runBrand(brandId);
  const resolved = wpCalls.find(c => c.kind === 'page');
  assert.ok(resolved);
  assert.equal(sheet[2][8], 'Zamanlandı');
});

test('parti sınırı', async () => {
  const { pipe, brandId, db } = setup();
  db.setSetting('batch_limit', '1');
  const s = await pipe.runBrand(brandId);
  assert.equal(s.processed, 1);
  assert.equal(s.remaining, 1);
});

test('hata bir satırı durdurur, diğerleri sürer', async () => {
  const t = setup({ approval: '0' });
  let n = 0;
  const failing = makePipeline({
    db: t.db, secrets: { get: () => 'k', set() {} },
    google: { connected: () => true, sheetTitle: async () => 'Plan', readSheet: async () => t.sheet.map(r => [...r]), writeCells: async (_s, _t, upd) => { for (const u of upd) { const ri = u.row - 1, ci = COLS.indexOf(u.col); (t.sheet[ri] = t.sheet[ri] || [])[ci] = u.value; } } },
    deps: { claude: { plan: async () => { if (n++ === 0) throw new Error('API 529'); return { type: 'Blog', mainKeyword: 'x y' }; }, analyze: async () => { throw new Error('analiz patladı'); } }, serp: { ...realSerp, search: async () => ({ organic: [], paa: [], related: [] }), topPagesText: async () => '' }, now: () => NOW },
  });
  const s = await failing.runBrand(t.brandId);
  assert.equal(s.processed, 2);
  assert.equal(s.errors, 2);
  assert.equal(t.sheet[1][8], 'Hata');
  assert.match(t.sheet[1][11], /API 529/);
  assert.match(t.sheet[2][11], /analiz patladı/);
});

test('bağlantı testi: Google bağlı değilse bağımlı testler "atlandı" der, hata atmaz', async () => {
  const db = dbMod.open(':memory:');
  const id = db.saveBrand({ name: 'M', site_url: 'http://127.0.0.1:9', platform: 'wordpress', wp_user: 'u', sheet_url: 'x', drive_folder_url: 'y' });
  const pipe = makePipeline({ db, secrets: { get: () => null, set() {} }, google: { connected: () => false } });
  const r = await pipe.testBrand(id);
  const by = n => r.find(c => c.name === n);
  assert.match(by('E-Tablo yazma').detail, /^Atlandı/);
  assert.match(by('Drive klasörü yazma').detail, /^Atlandı/);
  assert.match(by('WordPress kimlik doğrulama').detail, /Uygulama şifresi kayıtlı değil/);
  assert.ok(!r.some(c => /replace/.test(c.detail)));
});
