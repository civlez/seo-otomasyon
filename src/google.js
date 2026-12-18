'use strict';
const http = require('http');
const crypto = require('crypto');

const SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/webmasters.readonly',
  'https://www.googleapis.com/auth/userinfo.email',
];
const b64u = b => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function parseSheetUrl(url) {
  const id = (String(url).match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/) || [])[1];
  if (!id) throw new Error('Geçerli bir Google E-Tablo linki değil.');
  return { id, gid: (String(url).match(/[#&?]gid=(\d+)/) || [])[1] || null, resourceKey: (String(url).match(/[?&]resourcekey=([^&#]+)/i) || [])[1] || null };
}
function parseFolderUrl(url) {
  const id = (String(url).match(/\/folders\/([a-zA-Z0-9_-]+)/) || String(url).match(/[?&]id=([a-zA-Z0-9_-]+)/) || [])[1];
  if (!id) throw new Error('Geçerli bir Drive klasör linki değil.');
  return { id, resourceKey: (String(url).match(/[?&]resourcekey=([^&#]+)/i) || [])[1] || null };
}

class Google {
  // store: {get(key), set(key,val)}  ·  opts: {clientId, openExternal}
  // Her marka kendi Google hesabına bağlanabilir: forBrand(id) o markaya bağlı bir kopya döndürür.
  constructor(store, getClientId, openExternal, onAccount = () => {}) {
    this.store = store; this.getClientId = getClientId; this.openExternal = openExternal; this.onAccount = onAccount;
    this.cache = new Map(); this._acct = 'default';
  }
  forBrand(id) { const g = Object.create(this); g._acct = String(id); return g; }
  get _rtKey() { return `google_refresh_token:${this._acct}`; }
  connected() { return !!this.store.get(this._rtKey); }

  async connect() {
    const clientId = this.getClientId(), secret = this.store.get('google_client_secret');
    if (!clientId || !secret) throw new Error('Önce Ayarlar\'dan Google OAuth istemci kimliği ve gizli anahtarını girin.');
    const verifier = b64u(crypto.randomBytes(48));
    const challenge = b64u(crypto.createHash('sha256').update(verifier).digest());
    const state = b64u(crypto.randomBytes(16));
    const code = await new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        const u = new URL(req.url, 'http://127.0.0.1');
        if (u.pathname !== '/') { res.writeHead(404).end(); return; }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        const ok = u.searchParams.get('state') === state && u.searchParams.get('code');
        res.end(`<meta charset="utf-8"><body style="font-family:sans-serif;padding:40px">${ok ? '✅ Bağlantı tamam. Bu sekmeyi kapatıp uygulamaya dönebilirsiniz.' : '❌ Yetkilendirme başarısız.'}</body>`);
        clearTimeout(timer); srv.close();
        ok ? resolve(u.searchParams.get('code')) : reject(new Error(u.searchParams.get('error') || 'Yetkilendirme başarısız'));
      });
      const timer = setTimeout(() => { srv.close(); reject(new Error('Google girişi zaman aşımına uğradı.')); }, 180000);
      srv.listen(0, '127.0.0.1', () => {
        const redirect = `http://127.0.0.1:${srv.address().port}`;
        this._redirect = redirect;
        const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent select_account', code_challenge: challenge, code_challenge_method: 'S256', state });
        this.openExternal('https://accounts.google.com/o/oauth2/v2/auth?' + q);
      });
    });
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: secret, code, code_verifier: verifier, redirect_uri: this._redirect, grant_type: 'authorization_code' }),
    });
    const j = await r.json();
    if (!r.ok || !j.refresh_token) throw new Error('Token alınamadı: ' + (j.error_description || j.error || r.status));
    this.store.set(this._rtKey, j.refresh_token);
    this.cache.set(this._acct, { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 });
    let email = '';
    try {
      const u = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', { headers: { Authorization: 'Bearer ' + j.access_token } });
      email = (await u.json()).email || '';
    } catch { /* e-posta gösterimi zorunlu değil */ }
    this.onAccount(this._acct, email);
    return email;
  }
  disconnect() { this.store.set(this._rtKey, ''); this.cache.delete(this._acct); this.onAccount(this._acct, ''); }

  async accessToken() {
    const c = this.cache.get(this._acct);
    if (c && Date.now() < c.exp) return c.token;
    const rt = this.store.get(this._rtKey);
    if (!rt) throw new Error('Bu marka için Google hesabı bağlı değil (Markalar → marka → Google ile Bağlan).');
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.getClientId(), client_secret: this.store.get('google_client_secret') || '', refresh_token: rt, grant_type: 'refresh_token' }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error('Google oturumu yenilenemedi, yeniden bağlanın: ' + (j.error_description || j.error));
    this.cache.set(this._acct, { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 });
    return j.access_token;
  }
  async api(method, url, { body, headers = {}, resourceKeys = [], raw = false } = {}) {
    const h = { Authorization: 'Bearer ' + await this.accessToken(), ...headers };
    const rk = resourceKeys.filter(x => x && x.key).map(x => `${x.id}/${x.key}`).join(',');
    if (rk) h['X-Goog-Drive-Resource-Keys'] = rk;
    if (body && !raw) { h['content-type'] = 'application/json'; }
    const r = await fetch(url, { method, headers: h, body: body ? (raw ? body : JSON.stringify(body)) : undefined, signal: AbortSignal.timeout(120000) });
    const text = await r.text();
    let j; try { j = text ? JSON.parse(text) : {}; } catch { j = { raw: text }; }
    if (!r.ok) {
      const msg = j.error?.message || text.slice(0, 200);
      const e = new Error(`Google API ${r.status}: ${msg}`); e.status = r.status; throw e;
    }
    return j;
  }

  // ---- Sheets ----
  async sheetTitle(sheet) {
    const j = await this.api('GET', `https://sheets.googleapis.com/v4/spreadsheets/${sheet.id}?fields=sheets.properties(sheetId,title)`, { resourceKeys: [{ id: sheet.id, key: sheet.resourceKey }] });
    const list = j.sheets || [];
    const hit = sheet.gid ? list.find(s => String(s.properties.sheetId) === String(sheet.gid)) : list[0];
    if (!hit) throw new Error('E-Tabloda sekme bulunamadı.');
    return hit.properties.title;
  }
  async readSheet(sheet, title) {
    const range = encodeURIComponent(`'${title.replace(/'/g, "''")}'!A1:M5000`);
    const j = await this.api('GET', `https://sheets.googleapis.com/v4/spreadsheets/${sheet.id}/values/${range}?valueRenderOption=FORMATTED_VALUE`, { resourceKeys: [{ id: sheet.id, key: sheet.resourceKey }] });
    return j.values || [];
  }
  // updates: [{col:'D', row:2, value:'..'}]
  async writeCells(sheet, title, updates) {
    if (!updates.length) return;
    const q = n => `'${title.replace(/'/g, "''")}'!${n}`;
    await this.api('POST', `https://sheets.googleapis.com/v4/spreadsheets/${sheet.id}/values:batchUpdate`, {
      resourceKeys: [{ id: sheet.id, key: sheet.resourceKey }],
      body: { valueInputOption: 'RAW', data: updates.map(u => ({ range: q(`${u.col}${u.row}`), values: [[u.value]] })) },
    });
  }

  // ---- Drive ----
  async folderInfo(folder) {
    return this.api('GET', `https://www.googleapis.com/drive/v3/files/${folder.id}?supportsAllDrives=true&fields=id,name,mimeType,capabilities(canAddChildren)`, { resourceKeys: [{ id: folder.id, key: folder.resourceKey }] });
  }
  // HTML -> Google Doc olarak yükler
  async uploadDoc(folder, name, html) {
    const boundary = 'b' + crypto.randomBytes(8).toString('hex');
    const meta = JSON.stringify({ name, parents: [folder.id], mimeType: 'application/vnd.google-apps.document' });
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n<html><head><meta charset="utf-8"></head><body>${html}</body></html>\r\n--${boundary}--`;
    const j = await this.api('POST', 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink', {
      body, raw: true, headers: { 'content-type': `multipart/related; boundary=${boundary}` }, resourceKeys: [{ id: folder.id, key: folder.resourceKey }],
    });
    return j.webViewLink || `https://docs.google.com/document/d/${j.id}/edit`;
  }
}
module.exports = { Google, parseSheetUrl, parseFolderUrl, SCOPES };
