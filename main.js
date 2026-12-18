'use strict';
const { app, BrowserWindow, ipcMain, shell, safeStorage, Notification } = require('electron');
const path = require('path');
const dbMod = require('./src/db');
const { Secrets } = require('./src/secrets');
const { Google } = require('./src/google');
const { makePipeline } = require('./src/pipeline');

let win, db, secrets, google, pipe;

// Ayarlar ekranından yazılabilen gizli anahtarlar (okunmaz, yalnızca "var/yok" döner)
const SECRET_KEYS = ['claude_api_key', 'serper_api_key', 'google_client_secret'];
const SETTING_KEYS = ['claude_model', 'serp_gl', 'serp_hl', 'batch_limit', 'approval_mode', 'google_client_id'];

function emit(ch, payload) { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); }

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 1000, minHeight: 640, title: 'SEO Otomasyon',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// IPC hataları kullanıcıya okunur dönsün
const handle = (ch, fn) => ipcMain.handle(ch, async (_e, ...a) => {
  try { return { ok: true, data: await fn(...a) }; } catch (e) { return { ok: false, error: e.message || String(e) }; }
});

app.whenReady().then(() => {
  const dir = app.getPath('userData');
  db = dbMod.open(path.join(dir, 'seo-otomasyon.db'));
  secrets = new Secrets(safeStorage, dir);
  google = new Google(secrets, () => db.getSettings().google_client_id, url => shell.openExternal(url), (acct, email) => db.setBrandEmail(Number(acct), email));
  pipe = makePipeline({
    db, secrets, google,
    emit: (ch, p) => {
      emit(ch, p);
      if (ch === 'run-done' && Notification.isSupported()) new Notification({ title: 'SEO Otomasyon', body: `Çalıştırma bitti: ${p.summary.processed} satır işlendi, ${p.summary.errors} hata.` }).show();
    },
  });

  handle('app:version', () => app.getVersion());
  handle('settings:get', () => ({
    ...db.getSettings(),
    secrets: Object.fromEntries(SECRET_KEYS.map(k => [k, secrets.has(k)])),
    secure_storage: secrets.available(),
  }));
  handle('settings:set', ({ settings = {}, secretValues = {} }) => {
    for (const k of SETTING_KEYS) if (k in settings) db.setSetting(k, settings[k]);
    for (const k of SECRET_KEYS) if (secretValues[k]) secrets.set(k, secretValues[k]);
    return true;
  });
  handle('google:connect', brandId => google.forBrand(brandId).connect());
  handle('google:disconnect', brandId => google.forBrand(brandId).disconnect());

  handle('brand:list', () => db.listBrands());
  handle('brand:get', id => ({ ...db.getBrand(id), has_wp_pass: secrets.has(`wp_pass:${id}`), has_webhook_token: secrets.has(`webhook_token:${id}`) }));
  handle('brand:save', ({ brand, wpPass, webhookToken }) => {
    const id = db.saveBrand(brand);
    if (wpPass) secrets.set(`wp_pass:${id}`, wpPass);
    if (webhookToken) secrets.set(`webhook_token:${id}`, webhookToken);
    return id;
  });
  handle('brand:delete', id => { db.deleteBrand(id); secrets.set(`wp_pass:${id}`, ''); secrets.set(`google_refresh_token:${id}`, ''); });
  handle('brand:test', id => pipe.testBrand(id));
  handle('brand:wp-connect', ({ brandId, adminPassword }) => pipe.connectWordPress(brandId, adminPassword));

  handle('sitemap:list', id => db.listSitemaps(id));
  handle('sitemap:add', ({ brandId, url }) => { db.addSitemap(brandId, url); });
  handle('sitemap:remove', id => db.removeSitemap(id));
  handle('sitemap:refresh', id => pipe.refreshSitemaps(id));

  handle('run:start', ({ brandId, dryRun }) => pipe.runBrand(brandId, { dryRun }));
  handle('run:cancel', id => pipe.cancel(id));
  handle('job:list', id => db.listJobs(id));
  handle('job:approve', id => pipe.publishJob(id));
  handle('job:conflict', ({ id, decision }) => pipe.resolveConflict(id, decision));
  handle('job:discard', id => pipe.discardJob(id));
  handle('logs:list', id => db.listLogs(id));
  handle('open:external', url => { if (/^https?:\/\//.test(url)) shell.openExternal(url); });

  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
