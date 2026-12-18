'use strict';
const Database = require('better-sqlite3');

const DEFAULT_SETTINGS = {
  claude_model: 'claude-sonnet-5-5',
  serp_provider: 'serper',
  serp_gl: 'tr',
  serp_hl: 'tr',
  batch_limit: '0',          // 0 = limitsiz (tarayıcı modunda varsayılan 3 olacak)
  approval_mode: '1',        // 1 = önce Drive, onaydan sonra WordPress
  google_client_id: '',
};

function open(file) {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE IF NOT EXISTS brands (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, site_url TEXT, platform TEXT DEFAULT 'wordpress',
      sheet_url TEXT, drive_folder_url TEXT, wp_user TEXT, tz TEXT DEFAULT 'Europe/Istanbul',
      voice TEXT DEFAULT '', seo_plugin TEXT DEFAULT 'yoast', default_category TEXT DEFAULT '',
      default_author TEXT DEFAULT '', webhook_url TEXT DEFAULT '', gsc_property TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS sitemaps (id INTEGER PRIMARY KEY AUTOINCREMENT, brand_id INTEGER, url TEXT, last_fetched TEXT, page_count INTEGER DEFAULT 0, UNIQUE(brand_id,url));
    CREATE TABLE IF NOT EXISTS pages (id INTEGER PRIMARY KEY AUTOINCREMENT, brand_id INTEGER, url TEXT, title TEXT, UNIQUE(brand_id,url));
    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, brand_id INTEGER, sheet_title TEXT, row_index INTEGER, topic TEXT,
      status TEXT, warnings TEXT DEFAULT '', drive_url TEXT, wp_url TEXT, wp_id INTEGER, payload TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY AUTOINCREMENT, brand_id INTEGER, job_id INTEGER, level TEXT, msg TEXT, at TEXT DEFAULT CURRENT_TIMESTAMP);
  `);
  if (!db.prepare('PRAGMA table_info(brands)').all().some(c => c.name === 'wp_admin_url')) db.exec("ALTER TABLE brands ADD COLUMN wp_admin_url TEXT DEFAULT ''");
  if (!db.prepare('PRAGMA table_info(brands)').all().some(c => c.name === 'google_email')) db.exec("ALTER TABLE brands ADD COLUMN google_email TEXT DEFAULT ''");
  const ins = db.prepare('INSERT OR IGNORE INTO settings(k,v) VALUES(?,?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) ins.run(k, v);

  const api = {
    raw: db,
    getSettings() { return Object.fromEntries(db.prepare('SELECT k,v FROM settings').all().map(r => [r.k, r.v])); },
    setSetting(k, v) { db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, String(v)); },
    listBrands() { return db.prepare('SELECT * FROM brands ORDER BY name').all(); },
    getBrand(id) { return db.prepare('SELECT * FROM brands WHERE id=?').get(id); },
    saveBrand(b) {
      const cols = ['name','site_url','platform','sheet_url','drive_folder_url','wp_user','tz','voice','seo_plugin','default_category','default_author','webhook_url','gsc_property','wp_admin_url'];
      if (b.id) {
        db.prepare(`UPDATE brands SET ${cols.map(c => c + '=@' + c).join(',')} WHERE id=@id`).run(fill(b, cols, true));
        return b.id;
      }
      return db.prepare(`INSERT INTO brands(${cols.join(',')}) VALUES(${cols.map(c => '@' + c).join(',')})`).run(fill(b, cols)).lastInsertRowid;
    },
    setBrandEmail(id, email) { db.prepare('UPDATE brands SET google_email=? WHERE id=?').run(email || '', id); },
    deleteBrand(id) {
      for (const t of ['sitemaps', 'pages', 'jobs', 'logs']) db.prepare(`DELETE FROM ${t} WHERE brand_id=?`).run(id);
      db.prepare('DELETE FROM brands WHERE id=?').run(id);
    },
    listSitemaps(brandId) { return db.prepare('SELECT * FROM sitemaps WHERE brand_id=? ORDER BY id').all(brandId); },
    addSitemap(brandId, url) { db.prepare('INSERT OR IGNORE INTO sitemaps(brand_id,url) VALUES(?,?)').run(brandId, url.trim()); },
    removeSitemap(id) { db.prepare('DELETE FROM sitemaps WHERE id=?').run(id); },
    markSitemap(id, count) { db.prepare("UPDATE sitemaps SET last_fetched=datetime('now'), page_count=? WHERE id=?").run(count, id); },
    replacePages(brandId, pages) {
      const ins = db.prepare('INSERT OR REPLACE INTO pages(brand_id,url,title) VALUES(?,?,?)');
      db.transaction(() => { for (const p of pages) ins.run(brandId, p.url, p.title); })();
    },
    clearPages(brandId) { db.prepare('DELETE FROM pages WHERE brand_id=?').run(brandId); },
    listPages(brandId) { return db.prepare('SELECT url,title FROM pages WHERE brand_id=?').all(brandId); },
    createJob(j) {
      return db.prepare('INSERT INTO jobs(brand_id,sheet_title,row_index,topic,status) VALUES(?,?,?,?,?)').run(j.brand_id, j.sheet_title, j.row_index, j.topic, j.status).lastInsertRowid;
    },
    updateJob(id, patch) {
      const keys = Object.keys(patch);
      if (!keys.length) return;
      const p = { ...patch, id };
      if (p.payload && typeof p.payload !== 'string') p.payload = JSON.stringify(p.payload);
      db.prepare(`UPDATE jobs SET ${keys.map(k => k + '=@' + k).join(',')}, updated_at=datetime('now') WHERE id=@id`).run(p);
    },
    getJob(id) {
      const j = db.prepare('SELECT * FROM jobs WHERE id=?').get(id);
      if (j && j.payload) { try { j.payload = JSON.parse(j.payload); } catch { /* keep string */ } }
      return j;
    },
    listJobs(brandId) { return db.prepare('SELECT id,brand_id,row_index,topic,status,warnings,drive_url,wp_url,updated_at FROM jobs WHERE brand_id=? ORDER BY id DESC LIMIT 300').all(brandId); },
    findOpenJob(brandId, row, topic) {
      return db.prepare("SELECT * FROM jobs WHERE brand_id=? AND row_index=? AND topic=? AND status IN ('Onay Bekliyor','Çakışma Bekliyor') ORDER BY id DESC LIMIT 1").get(brandId, row, topic);
    },
    log(brandId, jobId, level, msg) { db.prepare('INSERT INTO logs(brand_id,job_id,level,msg) VALUES(?,?,?,?)').run(brandId, jobId || null, level, String(msg).slice(0, 2000)); },
    listLogs(brandId) { return db.prepare('SELECT level,msg,at FROM logs WHERE brand_id=? ORDER BY id DESC LIMIT 200').all(brandId); },
  };
  return api;
}
function fill(b, cols, withId) {
  const o = {};
  for (const c of cols) o[c] = b[c] ?? (c === 'tz' ? 'Europe/Istanbul' : c === 'platform' ? 'wordpress' : c === 'seo_plugin' ? 'yoast' : '');
  if (withId) o.id = b.id;
  return o;
}
module.exports = { open, DEFAULT_SETTINGS };
