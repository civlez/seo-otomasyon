'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Google } = require('../src/google');
const dbMod = require('../src/db');
const { makePipeline } = require('../src/pipeline');
const realSerp = require('../src/serp');

function store() { const m = {}; return { get: k => m[k] ?? null, set: (k, v) => { if (v) m[k] = v; else delete m[k]; }, m }; }

test('her marka ayrı Google hesabı: token ve bağlantı durumu izole', () => {
  const st = store(), seen = [];
  const g = new Google(st, () => 'cid', () => {}, (a, e) => seen.push([a, e]));
  st.set('google_refresh_token:1', 'rt-burak');
  assert.equal(g.forBrand(1).connected(), true);
  assert.equal(g.forBrand(2).connected(), false);
  assert.equal(g.connected(), false);
  g.forBrand(1).disconnect();
  assert.equal(g.forBrand(1).connected(), false);
  assert.deepEqual(seen, [['1', '']]);
});

test('farklı jeton önbelleği: marka 1 ve 2 kendi erişim anahtarını kullanır', async () => {
  const st = store();
  st.set('google_refresh_token:1', 'rt1'); st.set('google_refresh_token:2', 'rt2');
  st.set('google_client_secret', 'sec');
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opt) => {
    const rt = new URLSearchParams(opt.body).get('refresh_token');
    calls.push(rt);
    return { ok: true, json: async () => ({ access_token: 'at-' + rt, expires_in: 3600 }) };
  };
  try {
    const g = new Google(st, () => 'cid', () => {});
    assert.equal(await g.forBrand(1).accessToken(), 'at-rt1');
    assert.equal(await g.forBrand(2).accessToken(), 'at-rt2');
    assert.equal(await g.forBrand(1).accessToken(), 'at-rt1'); // önbellekten
    assert.deepEqual(calls, ['rt1', 'rt2']);
  } finally { globalThis.fetch = realFetch; }
});

test('pipeline: iki marka kendi hesabının E-Tablosuna yazar', async () => {
  const db = dbMod.open(':memory:');
  const mk = (name, sid) => db.saveBrand({ name, site_url: 'https://' + name + '.com', platform: 'wordpress', sheet_url: `https://docs.google.com/spreadsheets/d/${sid}/edit#gid=0`, drive_folder_url: 'https://drive.google.com/drive/folders/F', wp_user: 'u', tz: 'Europe/Istanbul' });
  const b1 = mk('vetix', 'S1'), b2 = mk('diger', 'S2');
  const writes = [];
  const google = { forBrand: id => ({
    connected: () => true, sheetTitle: async () => 'Plan',
    readSheet: async () => [['Konu', 'Tür', 'Tarih'], ['Kediler için aşı takvimi', 'Blog', '25.12.2026']],
    writeCells: async (sheet, _t, upd) => writes.push([id, sheet.id, upd.length]),
  }) };
  const claude = {
    plan: async () => ({ type: 'Blog', mainKeyword: 'kedi aşı' }),
    analyze: async () => ({ analysis: 'a', title: 'Kedilerde Aşı Takvimi: Hangi Aşı Ne Zaman Yapılır?', meta: 'x'.repeat(130), keywords: ['kedi aşısı'], faq: [] }),
    write: async () => '<p>ok</p>',
  };
  const serp = { ...realSerp, search: async () => ({ organic: [], paa: [], related: [] }), topPagesText: async () => '' };
  const uploads = [];
  const pipe = makePipeline({ db, secrets: { get: () => 'k', set() {} }, google, deps: { claude, serp, now: () => new Date('2026-12-18T09:00:00Z'), googleUpload: async (_f, _n, _h, g) => { uploads.push(g); return 'https://docs/x'; } } });
  await pipe.runBrand(b1); await pipe.runBrand(b2);
  const sheets1 = new Set(writes.filter(w => w[0] === b1).map(w => w[1])), sheets2 = new Set(writes.filter(w => w[0] === b2).map(w => w[1]));
  assert.deepEqual([...sheets1], ['S1']);
  assert.deepEqual([...sheets2], ['S2']);
  assert.equal(uploads.length, 2);
});
