'use strict';
const slugify = s => String(s).toLocaleLowerCase('tr').replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ş/g, 's').replace(/ü/g, 'u')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

const META_KEYS = {
  yoast: { title: '_yoast_wpseo_title', desc: '_yoast_wpseo_metadesc', focus: '_yoast_wpseo_focuskw' },
  rankmath: { title: 'rank_math_title', desc: 'rank_math_description', focus: 'rank_math_focus_keyword' },
};

class WordPress {
  constructor(siteUrl, user, appPassword) {
    this.base = String(siteUrl || '').replace(/\/+$/, '');
    this.auth = 'Basic ' + Buffer.from(`${user}:${String(appPassword || '').replace(/\s+/g, ' ')}`).toString('base64');
  }
  async req(method, path, body) {
    const r = await fetch(this.base + '/wp-json' + path, {
      method, headers: { Authorization: this.auth, 'content-type': 'application/json', 'User-Agent': 'SEOOtomasyon/1.0' },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60000),
    });
    const text = await r.text();
    let j; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 200) }; }
    if (!r.ok) throw new Error(`WordPress ${r.status}: ${j.message || j.code || j.raw || ''}`);
    return j;
  }
  async me() { return this.req('GET', '/wp/v2/users/me?context=edit'); }
  async namespaces() { const r = await fetch(this.base + '/wp-json/', { signal: AbortSignal.timeout(20000) }); return (await r.json()).namespaces || []; }

  // kind: 'post' | 'page' · mode: 'future' | 'now' | 'draft'
  async publish({ kind, title, content, slug, mode, atIso, seo, plugin, excerpt, categories, author }) {
    const meta = {}; const keys = META_KEYS[plugin];
    if (keys && seo) { meta[keys.title] = seo.title; meta[keys.desc] = seo.desc; if (seo.focus) meta[keys.focus] = seo.focus; }
    const payload = { title, content, slug: slug || slugify(title), status: mode === 'draft' ? 'draft' : 'future' };
    if (mode !== 'draft') payload.date_gmt = atIso.replace(/\.\d{3}Z$/, '');
    if (Object.keys(meta).length) payload.meta = meta;
    if (kind === 'post') {
      if (excerpt) payload.excerpt = excerpt;
      if (categories?.length) payload.categories = categories;
    }
    if (author) payload.author = author;
    const j = await this.req('POST', kind === 'page' ? '/wp/v2/pages' : '/wp/v2/posts', payload);
    let seoApplied = !keys;
    if (keys && j.meta && keys.desc in j.meta) seoApplied = j.meta[keys.desc] === seo.desc;
    return { id: j.id, link: j.link, status: j.status, seoApplied };
  }
}

// ---- Admin giriş bilgisinden otomatik Uygulama Şifresi üretimi ----
function baseFromAdminUrl(u) {
  try {
    const x = new URL(u);
    // /wp-admin veya /wp-login.php varsa öncesi; özel giriş adresiyse (ör. /giris) yalnızca origin
    return (x.origin + (/\/wp-(admin|login\.php)/i.test(x.pathname) ? x.pathname.replace(/\/wp-(admin|login\.php).*$/i, '') : '')).replace(/\/+$/, '');
  } catch { return ''; }
}
const siteBase = brand => String(brand.site_url || '').trim().replace(/\/+$/, '') || baseFromAdminUrl(brand.wp_admin_url || '');
const absorb = (jar, res) => { for (const c of (res.headers.getSetCookie?.() || [])) { const kv = c.split(';')[0]; const i = kv.indexOf('='); if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); } };
const cookieHeader = jar => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
const stripTags = h => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

async function createAppPassword({ siteUrl, loginUrl, user, password, name }) {
  const base = String(siteUrl).replace(/\/+$/, '');
  if (!base || !user || !password) throw new Error('Site/giriş linki, kullanıcı adı ve şifre gerekli.');
  // Giriş sayfası: "…/wp-admin" verildiyse wp-login.php'ye çevir; özel giriş adresi (ör. /giris) olduğu gibi kullanılır
  let login = String(loginUrl || '').trim();
  if (!login || /\/wp-admin\/?(\?.*)?$/i.test(login)) login = base + '/wp-login.php';
  const jar = new Map([['wordpress_test_cookie', 'WP%20Cookies%20check']]);
  const r1 = await fetch(login, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(30000),
    headers: { 'content-type': 'application/x-www-form-urlencoded', Cookie: cookieHeader(jar), 'User-Agent': 'Mozilla/5.0 SEOOtomasyon/1.0' },
    body: new URLSearchParams({ log: user, pwd: password, 'wp-submit': 'Log In', redirect_to: base + '/wp-admin/', testcookie: '1' }),
  });
  absorb(jar, r1);
  const loggedIn = [...jar.keys()].some(k => k.startsWith('wordpress_logged_in'));
  if (!loggedIn) {
    const html = r1.status === 200 ? await r1.text() : '';
    const m = html.match(/id="login_error"[^>]*>([\s\S]*?)<\/div>/i);
    if (m) throw new Error('WordPress girişi reddetti: ' + stripTags(m[1]).slice(0, 160));
    if (/captcha|two-factor|2fa|authenticator|verification code/i.test(html)) throw new Error('Giriş ek doğrulama (2FA/CAPTCHA) istiyor. Uygulama Şifresini WordPress profilinizden elle oluşturup yapıştırın.');
    throw new Error(`Giriş başarısız (HTTP ${r1.status}). Giriş linkini kontrol edin; güvenlik eklentisi engelliyor olabilir.`);
  }
  const r2 = await fetch(base + '/wp-admin/admin-ajax.php?action=rest-nonce', { headers: { Cookie: cookieHeader(jar) }, signal: AbortSignal.timeout(30000) });
  const nonce = r2.ok ? (await r2.text()).trim() : '';
  if (!nonce || nonce === '0' || nonce === '-1') throw new Error('Giriş yapıldı ama güvenlik anahtarı (nonce) alınamadı. Hesabın yönetici yetkisi var mı?');
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const body = JSON.stringify({ name: name || `SEO Otomasyon ${stamp}` });
  const hdr = { 'content-type': 'application/json', Cookie: cookieHeader(jar), 'X-WP-Nonce': nonce };
  let r3 = await fetch(base + '/wp-json/wp/v2/users/me/application-passwords', { method: 'POST', headers: hdr, body, signal: AbortSignal.timeout(30000) });
  if (r3.status === 404) r3 = await fetch(base + '/?rest_route=/wp/v2/users/me/application-passwords', { method: 'POST', headers: hdr, body, signal: AbortSignal.timeout(30000) });
  const j = await r3.json().catch(() => ({}));
  if (!r3.ok || !j.password) {
    if (/disabled|not_available/i.test(j.code || '')) throw new Error('Bu sitede Uygulama Şifreleri kapalı (genellikle siteye HTTPS yok ya da bir eklenti kapatmış).');
    throw new Error(`Uygulama şifresi oluşturulamadı (HTTP ${r3.status}): ${j.message || j.code || ''}`);
  }
  return { password: j.password, uuid: j.uuid };
}

module.exports = { WordPress, slugify, META_KEYS, createAppPassword, siteBase, baseFromAdminUrl };
