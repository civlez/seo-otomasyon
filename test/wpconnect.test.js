'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { createAppPassword, siteBase, baseFromAdminUrl } = require('../src/wp');
const dbMod = require('../src/db');
const { makePipeline } = require('../src/pipeline');

function fakeWp({ twoFA = false, appPwDisabled = false } = {}) {
  const seen = { loginBody: null };
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      const cookie = req.headers.cookie || '';
      if (req.method === 'POST' && req.url === '/giris') { // özel giriş adresi
        const p = new URLSearchParams(body); seen.loginBody = p;
        if (twoFA) { res.writeHead(200); return res.end('<form>Enter verification code</form>'); }
        if (p.get('log') === 'admin' && p.get('pwd') === 'secret') { res.writeHead(302, { 'Set-Cookie': ['wordpress_logged_in_abc=tok; path=/; HttpOnly', 'wordpress_sec_abc=x; path=/'], Location: '/wp-admin/' }); return res.end(); }
        res.writeHead(200); return res.end('<div id="login_error"><strong>Hata:</strong> Girilen şifre yanlış.</div>');
      }
      if (req.url.startsWith('/wp-admin/admin-ajax.php?action=rest-nonce')) {
        if (!cookie.includes('wordpress_logged_in_abc=tok')) { res.writeHead(403); return res.end('0'); }
        res.writeHead(200); return res.end('nonce123');
      }
      if (req.method === 'POST' && req.url === '/wp-json/wp/v2/users/me/application-passwords') {
        if (req.headers['x-wp-nonce'] !== 'nonce123' || !cookie.includes('wordpress_logged_in_abc')) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"code":"rest_cannot_create","message":"no"}'); }
        if (appPwDisabled) { res.writeHead(501, { 'content-type': 'application/json' }); return res.end('{"code":"application_passwords_disabled","message":"x"}'); }
        res.writeHead(201, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ password: 'abcd efgh ijkl', uuid: 'u1', name: JSON.parse(body).name }));
      }
      if (req.url === '/wp-json/wp/v2/users/me?context=edit') {
        const ok = req.headers.authorization === 'Basic ' + Buffer.from('admin:abcd efgh ijkl').toString('base64');
        res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' }); return res.end(ok ? '{"name":"Yönetici"}' : '{"message":"bad"}');
      }
      res.writeHead(404); res.end('{}');
    });
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r({ srv, base: `http://127.0.0.1:${srv.address().port}`, seen })));
}

test('baseFromAdminUrl / siteBase', () => {
  assert.equal(baseFromAdminUrl('https://ornek.com/wp-admin/'), 'https://ornek.com');
  assert.equal(baseFromAdminUrl('https://ornek.com/blog/wp-login.php?x=1'), 'https://ornek.com/blog');
  assert.equal(siteBase({ site_url: '', wp_admin_url: 'https://ornek.com/wp-admin' }), 'https://ornek.com');
  assert.equal(siteBase({ site_url: 'https://a.com/', wp_admin_url: 'https://b.com/wp-admin' }), 'https://a.com');
});

test('admin bilgisiyle uygulama şifresi üretir (özel giriş adresi)', async () => {
  const { srv, base, seen } = await fakeWp();
  try {
    const r = await createAppPassword({ siteUrl: base, loginUrl: base + '/giris', user: 'admin', password: 'secret' });
    assert.equal(r.password, 'abcd efgh ijkl');
    assert.equal(seen.loginBody.get('log'), 'admin');
  } finally { srv.close(); }
});
test('yanlış şifre -> okunur hata', async () => {
  const { srv, base } = await fakeWp();
  try { await assert.rejects(createAppPassword({ siteUrl: base, loginUrl: base + '/giris', user: 'admin', password: 'yanlis' }), /şifre yanlış/); } finally { srv.close(); }
});
test('2FA -> elle yapıştırma yönlendirmesi', async () => {
  const { srv, base } = await fakeWp({ twoFA: true });
  try { await assert.rejects(createAppPassword({ siteUrl: base, loginUrl: base + '/giris', user: 'admin', password: 'secret' }), /2FA/); } finally { srv.close(); }
});
test('uygulama şifreleri kapalıysa açıklayıcı hata', async () => {
  const { srv, base } = await fakeWp({ appPwDisabled: true });
  try { await assert.rejects(createAppPassword({ siteUrl: base, loginUrl: base + '/giris', user: 'admin', password: 'secret' }), /kapalı/); } finally { srv.close(); }
});

test('pipeline.connectWordPress: şifreyi depoya yazar, admin şifresini saklamaz', async () => {
  const { srv, base } = await fakeWp();
  try {
    const db = dbMod.open(':memory:');
    const id = db.saveBrand({ name: 'M', site_url: '', wp_admin_url: base + '/giris', wp_user: 'admin' });
    const store = {}; const logs = [];
    const secrets = { get: k => store[k], set: (k, v) => { store[k] = v; } };
    const pipe = makePipeline({ db, secrets, google: {}, emit: (e, p) => logs.push(JSON.stringify(p)) });
    const msg = await pipe.connectWordPress(id, 'secret');
    assert.equal(msg, 'Bağlandı: Yönetici');
    assert.equal(store[`wp_pass:${id}`], 'abcd efgh ijkl');
    assert.ok(!JSON.stringify(store).includes('secret') && !logs.join('').includes('secret'));
    assert.equal(db.getBrand(id).wp_admin_url, base + '/giris');
  } finally { srv.close(); }
});
