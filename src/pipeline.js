'use strict';
// Satır akışı: plan -> çakışma kontrolü -> SERP (D) -> analiz (E,F,G,H) -> yazım -> iç link -> Drive (J)
//              -> [onay] -> WordPress (K). Her adımda E-Tablo durum sütunu (I) güncellenir.
const { resolvePublish, localIso } = require('./schedule');
const { findConflicts, rankLinkCandidates } = require('./similarity');
const { enforceLinks } = require('./linking');
const { parseSheetUrl, parseFolderUrl } = require('./google');
const wpMod = require('./wp');

const HEADERS = ['Yazılacak İçerik Konusu', 'Türü', 'Yayın Tarihi', 'Öne Çıkan İçerikler', 'Analiz', 'Title', 'Meta Description', 'Hedef Anahtar Kelimeler', 'Durum', 'Drive Linki', 'WordPress Linki', 'Uyarılar', 'Son İşlem Zamanı'];
const COL = i => String.fromCharCode(65 + i);
const PENDING = new Set(['', 'bekliyor', 'sırada', 'sirada']);

function makePipeline({ db, secrets, google, emit = () => {}, deps = {} }) {
  const d = {
    claude: require('./claude'), serp: require('./serp'), sitemap: require('./sitemap'),
    WordPress: wpMod.WordPress, createAppPassword: wpMod.createAppPassword, now: () => new Date(), ...deps,
  };
  const running = new Map();

  const claudeCtx = () => ({ apiKey: secrets.get('claude_api_key'), model: db.getSettings().claude_model });
  const stamp = tz => localIso(d.now(), tz).replace('T', ' ');
  const note = (brandId, jobId, level, msg) => { db.log(brandId, jobId, level, msg); emit('log', { brandId, jobId, level, msg }); };

  // Her marka kendi Google hesabıyla çalışır
  const gfor = brand => (google.forBrand ? google.forBrand(brand.id) : google);
  function sheetCtx(brand) {
    return { g: gfor(brand), sheet: parseSheetUrl(brand.sheet_url), folder: brand.drive_folder_url ? parseFolderUrl(brand.drive_folder_url) : null };
  }

  async function setCells(sc, rowNum, tz, cells) {
    const upd = Object.entries(cells).map(([col, value]) => ({ col, row: rowNum, value }));
    upd.push({ col: 'M', row: rowNum, value: stamp(tz) });
    await sc.g.writeCells(sc.sheet, sc.title, upd);
  }
  function status(brand, jobId, sc, rowNum, st, extraCells = {}, warnings) {
    const patch = { status: st };
    if (warnings !== undefined) patch.warnings = warnings;
    db.updateJob(jobId, patch);
    emit('job', { brandId: brand.id, jobId, row: rowNum, status: st });
    const cells = { I: st, ...extraCells };
    if (warnings !== undefined) cells.L = warnings;
    return setCells(sc, rowNum, brand.tz, cells);
  }

  async function ensureHeaders(sc, rows) {
    const head = rows[0] || [];
    const upd = [];
    HEADERS.forEach((h, i) => { if (!String(head[i] || '').trim()) upd.push({ col: COL(i), row: 1, value: h }); });
    if (upd.length) await sc.g.writeCells(sc.sheet, sc.title, upd);
  }

  // ---------- Tek satır ----------
  async function processRow(brand, sc, item, { force = false, savedPlan = null, jobId = null } = {}) {
    const { rowNum, topic, typeCell, dateCell, others } = item;
    if (!jobId) jobId = db.createJob({ brand_id: brand.id, sheet_title: sc.title, row_index: rowNum, topic, status: 'Analiz' });
    const warnings = [];
    const settings = db.getSettings();
    const cc = claudeCtx();
    try {
      // 1) tür + ana anahtar kelime
      await status(brand, jobId, sc, rowNum, 'Analiz');
      const plan = savedPlan || await d.claude.plan(cc, { topic, type: typeCell, brand });
      const cells = {};
      if (!String(typeCell || '').trim()) cells.B = plan.type;

      // 2) çakışma kontrolü (para harcamadan önce)
      if (!force) {
        const pool = [
          ...db.listPages(brand.id).map(p => ({ ...p, source: 'Sitemap' })),
          ...others.map(o => ({ title: o.text, url: '', source: `E-Tablo satır ${o.rowNum}` })),
        ];
        const conflicts = findConflicts(`${topic} ${plan.mainKeyword}`, pool);
        if (conflicts.length) {
          const msg = 'ÇAKIŞMA: ' + conflicts.slice(0, 3).map(c => `${c.source}: ${c.url || c.title} (%${Math.round(c.score * 100)})`).join(' | ');
          db.updateJob(jobId, { payload: { stage: 'conflict', plan, dateCell, typeCell } });
          await status(brand, jobId, sc, rowNum, 'Çakışma Bekliyor', cells, msg);
          note(brand.id, jobId, 'warn', `Satır ${rowNum}: ${msg}`);
          return { jobId, outcome: 'conflict' };
        }
      }

      // 3) SERP -> D
      const serpKey = secrets.get('serper_api_key');
      const serp = await d.serp.search({ apiKey: serpKey, q: plan.mainKeyword, gl: settings.serp_gl, hl: settings.serp_hl });
      cells.D = d.serp.formatTop5(serp.organic);
      const pagesText = await d.serp.topPagesText(serp.organic, 3);

      // 4) analiz -> E,F,G,H
      await status(brand, jobId, sc, rowNum, 'Analiz', cells);
      const an = await d.claude.analyze(cc, { topic, type: plan.type, mainKeyword: plan.mainKeyword, serpText: d.serp.serpPromptText(serp), pagesText, brand });
      const keywords = (an.keywords || []).map(String);
      if (an.title.length < 30 || an.title.length > 65) warnings.push(`Title uzunluğu ${an.title.length} karakter`);
      if (an.meta.length < 110 || an.meta.length > 165) warnings.push(`Meta uzunluğu ${an.meta.length} karakter`);
      Object.assign(cells, { E: an.analysis, F: an.title, G: an.meta, H: keywords.join(', ') });
      await status(brand, jobId, sc, rowNum, 'Yazılıyor', cells);

      // 5) içerik + iç link
      const slug = wpMod.slugify(an.title);
      const self = `${(brand.site_url || '').replace(/\/+$/, '')}/${slug}/`;
      const candidates = rankLinkCandidates(`${topic} ${keywords.join(' ')}`, db.listPages(brand.id), self, 12);
      let html = await d.claude.write(cc, { topic, type: plan.type, analysis: an.analysis, title: an.title, keywords, faq: an.faq || [], linkCandidates: candidates, brand });
      const linked = enforceLinks(html, { allowed: candidates.map(c => c.url), selfUrl: self, max: 5 });
      html = linked.html;
      if (!candidates.length) warnings.push('Sitemap\'te ilgili iç link adayı bulunamadı');

      // 6) Drive
      let driveUrl = '';
      const docHtml = `<h1>${an.title}</h1>\n${html}`;
      if (sc.folder) driveUrl = await d.googleUpload(sc.folder, `${an.title}`, docHtml, sc.g);
      else warnings.push('Drive klasörü tanımlı değil; doküman kaydedilmedi');
      if (driveUrl) cells.J = driveUrl;

      const payload = {
        stage: 'ready', kind: plan.type === 'Hizmet' ? 'page' : 'post', title: an.title, meta: an.meta, keywords, slug, html,
        dateCell, links: linked.links, plan,
      };
      db.updateJob(jobId, { payload, drive_url: driveUrl });
      const warnText = warnings.join(' | ');

      if (settings.approval_mode === '1') {
        await status(brand, jobId, sc, rowNum, 'Onay Bekliyor', cells, warnText);
        return { jobId, outcome: 'awaiting-approval' };
      }
      await status(brand, jobId, sc, rowNum, 'Drive\'a Kaydedildi', cells, warnText);
      await publishJob(jobId);
      return { jobId, outcome: 'published' };
    } catch (e) {
      note(brand.id, jobId, 'error', `Satır ${rowNum}: ${e.message}`);
      try { await status(brand, jobId, sc, rowNum, 'Hata', {}, e.message.slice(0, 500)); } catch { /* sheet'e de yazılamadı */ }
      return { jobId, outcome: 'error', error: e.message };
    }
  }

  // ---------- WordPress / özel API ----------
  async function publishJob(jobId) {
    const job = db.getJob(jobId);
    if (!job || !job.payload || job.payload.stage !== 'ready') throw new Error('Yayınlanacak hazır içerik yok.');
    const brand = db.getBrand(job.brand_id);
    const sc = { ...sheetCtx(brand), title: job.sheet_title };
    const p = job.payload;
    const pub = resolvePublish(p.dateCell, d.now(), brand.tz);
    const warnings = job.warnings ? [job.warnings] : [];
    if (pub.reason) warnings.push(pub.reason);
    let res;
    try {
      if (brand.platform === 'custom') {
        if (!brand.webhook_url) throw new Error('Özel API için webhook adresi tanımlı değil.');
        const tok = secrets.get(`webhook_token:${brand.id}`);
        const r = await fetch(brand.webhook_url, {
          method: 'POST', headers: { 'content-type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) },
          body: JSON.stringify({ type: p.kind, title: p.title, slug: p.slug, html: p.html, meta_description: p.meta, keywords: p.keywords, publish_mode: pub.mode, publish_at: pub.atIso || null }),
          signal: AbortSignal.timeout(60000),
        });
        if (!r.ok) throw new Error(`Webhook ${r.status}`);
        const j = await r.json().catch(() => ({}));
        res = { id: j.id || null, link: j.url || '', seoApplied: true };
      } else {
        const wp = new d.WordPress(wpMod.siteBase(brand), brand.wp_user, secrets.get(`wp_pass:${brand.id}`));
        const cats = String(brand.default_category || '').split(',').map(s => parseInt(s, 10)).filter(Boolean);
        res = await wp.publish({
          kind: p.kind, title: p.title, content: p.html, slug: p.slug, mode: pub.mode, atIso: pub.atIso,
          plugin: brand.seo_plugin, seo: { title: p.title, desc: p.meta, focus: p.keywords[0] },
          excerpt: p.meta, categories: cats, author: parseInt(brand.default_author, 10) || undefined,
        });
      }
      if (!res.seoApplied) warnings.push('SEO title/meta WordPress\'e yazılamadı: "SEO Otomasyon Meta Yardımcısı" eklentisini kurun (meta description özet alanına yazıldı).');
      const st = pub.mode === 'draft' ? 'Taslak' : 'Zamanlandı';
      db.updateJob(jobId, { wp_url: res.link, wp_id: res.id });
      await status(brand, jobId, sc, job.row_index, st, { K: res.link }, warnings.filter(Boolean).join(' | '));
      note(brand.id, jobId, 'info', `Satır ${job.row_index}: ${st} → ${res.link}`);
      return { status: st, link: res.link };
    } catch (e) {
      note(brand.id, jobId, 'error', `Yayın hatası (satır ${job.row_index}): ${e.message}`);
      await status(brand, jobId, sc, job.row_index, 'Hata', {}, e.message.slice(0, 500)).catch(() => {});
      throw e;
    }
  }

  // ---------- Marka çalıştırma ----------
  async function runBrand(brandId, { dryRun = false } = {}) {
    if (running.has(brandId)) throw new Error('Bu marka için işlem zaten çalışıyor.');
    const state = { cancel: false };
    running.set(brandId, state);
    try {
      const brand = db.getBrand(brandId);
      if (!brand?.sheet_url) throw new Error('Markanın E-Tablo linki tanımlı değil.');
      const sc = { ...sheetCtx(brand) };
      sc.title = await sc.g.sheetTitle(sc.sheet);
      const rows = await sc.g.readSheet(sc.sheet, sc.title);
      if (!dryRun) await ensureHeaders(sc, rows);

      const items = [];
      rows.slice(1).forEach((r, i) => {
        const rowNum = i + 2, topic = String(r[0] || '').trim();
        if (!topic) return;
        const st = String(r[8] || '').trim().toLocaleLowerCase('tr');
        if (!PENDING.has(st)) return;
        items.push({ rowNum, topic, typeCell: r[1] || '', dateCell: r[2] || '' });
      });
      const allTexts = rows.slice(1).map((r, i) => ({ rowNum: i + 2, text: `${r[0] || ''} ${r[5] || ''}` })).filter(x => x.text.trim());
      items.forEach(it => { it.others = allTexts.filter(o => o.rowNum !== it.rowNum); });

      if (dryRun) {
        return { dryRun: true, items: items.map(it => ({ rowNum: it.rowNum, topic: it.topic, type: it.typeCell || '(araç karar verecek)', publish: resolvePublish(it.dateCell, d.now(), brand.tz) })) };
      }
      const limit = parseInt(db.getSettings().batch_limit, 10) || 0;
      const todo = limit ? items.slice(0, limit) : items;
      const summary = { total: items.length, processed: 0, errors: 0, conflicts: 0, awaiting: 0, published: 0, remaining: items.length - todo.length };
      for (const it of todo) {
        if (state.cancel) { summary.remaining += todo.length - summary.processed; summary.cancelled = true; break; }
        const r = await processRow(brand, sc, it);
        summary.processed++;
        if (r.outcome === 'error') summary.errors++;
        else if (r.outcome === 'conflict') summary.conflicts++;
        else if (r.outcome === 'awaiting-approval') summary.awaiting++;
        else summary.published++;
      }
      emit('run-done', { brandId, summary });
      return summary;
    } finally { running.delete(brandId); }
  }
  function cancel(brandId) { const s = running.get(brandId); if (s) s.cancel = true; return !!s; }

  async function resolveConflict(jobId, decision) {
    const job = db.getJob(jobId);
    if (!job || job.status !== 'Çakışma Bekliyor') throw new Error('Bu iş çakışma onayı beklemiyor.');
    const brand = db.getBrand(job.brand_id);
    const sc = { ...sheetCtx(brand), title: job.sheet_title };
    if (decision === 'skip') { await status(brand, jobId, sc, job.row_index, 'Atlandı', {}, job.warnings); return { status: 'Atlandı' }; }
    const rows = await sc.g.readSheet(sc.sheet, sc.title);
    const allTexts = rows.slice(1).map((r, i) => ({ rowNum: i + 2, text: `${r[0] || ''} ${r[5] || ''}` })).filter(x => x.text.trim());
    const item = { rowNum: job.row_index, topic: job.topic, typeCell: job.payload.typeCell, dateCell: job.payload.dateCell, others: allTexts.filter(o => o.rowNum !== job.row_index) };
    return processRow(brand, sc, item, { force: true, savedPlan: job.payload.plan, jobId });
  }

  async function discardJob(jobId) {
    const job = db.getJob(jobId); const brand = db.getBrand(job.brand_id);
    await status(brand, jobId, { ...sheetCtx(brand), title: job.sheet_title }, job.row_index, 'İptal');
  }

  // ---------- WordPress: admin bilgisiyle otomatik bağlanma ----------
  // Admin şifresi yalnızca bu çağrıda kullanılır; saklanmaz ve loglanmaz.
  async function connectWordPress(brandId, adminPassword) {
    const brand = db.getBrand(brandId);
    if (!brand) throw new Error('Önce markayı kaydedin.');
    const site = wpMod.siteBase(brand);
    const { password } = await d.createAppPassword({ siteUrl: site, loginUrl: brand.wp_admin_url, user: brand.wp_user, password: adminPassword });
    secrets.set(`wp_pass:${brandId}`, password);
    const me = await new d.WordPress(site, brand.wp_user, password).me();
    note(brandId, null, 'info', `WordPress bağlandı (${me.name}); uygulama şifresi güvenli depoya kaydedildi.`);
    return `Bağlandı: ${me.name}`;
  }

  // ---------- Sitemap ----------
  async function refreshSitemaps(brandId) {
    const maps = db.listSitemaps(brandId);
    const all = new Map();
    for (const m of maps) {
      const pages = await d.sitemap.collect(m.url);
      pages.forEach(p => all.set(p.url, p));
      db.markSitemap(m.id, pages.length);
    }
    db.clearPages(brandId);
    db.replacePages(brandId, [...all.values()]);
    return all.size;
  }

  // ---------- Bağlantı testi ----------
  async function testBrand(brandId) {
    const brand = db.getBrand(brandId);
    const checks = [];
    const t = async (name, fn) => { try { checks.push({ name, ok: true, detail: (await fn()) || 'Tamam' }); } catch (e) { checks.push({ name, ok: false, detail: e.message }); } };
    const sc = {};
    const g = gfor(brand);
    const googleOk = g.connected();
    await t('Google hesabı bağlı', async () => { if (!googleOk) throw new Error('Bu marka için bağlı değil (marka formunda "Google ile Bağlan")'); return brand.google_email || 'Tamam'; });
    const skip = (name, why) => checks.push({ name, ok: false, detail: 'Atlandı: ' + why });
    if (googleOk) {
      await t('E-Tablo okuma', async () => { sc.sheet = parseSheetUrl(brand.sheet_url); sc.title = await g.sheetTitle(sc.sheet); const r = await g.readSheet(sc.sheet, sc.title); return `"${sc.title}" sekmesi, ${r.length} satır`; });
      if (sc.title) await t('E-Tablo yazma', async () => { await g.writeCells(sc.sheet, sc.title, [{ col: 'M', row: 1, value: HEADERS[12] }]); });
      else skip('E-Tablo yazma', 'önce E-Tablo okuma başarılı olmalı');
      await t('Drive klasörü yazma', async () => { const f = await g.folderInfo(parseFolderUrl(brand.drive_folder_url)); if (!f.capabilities?.canAddChildren) throw new Error('Okuma var, yazma yok: klasörde düzenleme yetkisi gerekli'); return f.name; });
    } else {
      skip('E-Tablo okuma', 'Google hesabı bağlı değil');
      skip('E-Tablo yazma', 'Google hesabı bağlı değil');
      skip('Drive klasörü yazma', 'Google hesabı bağlı değil');
    }
    if (brand.platform === 'custom') {
      await t('Özel API (webhook)', async () => { if (!brand.webhook_url) throw new Error('Webhook adresi yok'); });
    } else {
      const wp = new d.WordPress(wpMod.siteBase(brand), brand.wp_user, secrets.get(`wp_pass:${brand.id}`));
      await t('WordPress kimlik doğrulama', async () => {
        if (!secrets.get(`wp_pass:${brand.id}`)) throw new Error('Uygulama şifresi kayıtlı değil. "Bağlan ve Uygulama Şifresi Oluştur" butonuna basın (ya da şifreyi elle yapıştırın).');
        try { const me = await wp.me(); return `Kullanıcı: ${me.name}`; }
        catch (e) { if (/401/.test(e.message)) throw new Error(e.message + ' → Kullanıcı adı/uygulama şifresi yanlış olabilir; ya da sunucu Authorization başlığını engelliyor (hosting/güvenlik eklentisi).'); throw e; }
      });
      await t('WordPress SEO eklentisi', async () => {
        const ns = await wp.namespaces();
        const found = ns.find(n => /yoast|rankmath/.test(n));
        return found ? `Algılandı: ${found}. Meta yazımı için SEO Otomasyon Meta Yardımcısı eklentisi önerilir.` : 'Yoast/Rank Math REST alanı görünmüyor (meta özet alanına yazılır).';
      });
    }
    await t('Sitemap', async () => { const n = db.listPages(brand.id).length; if (!n) throw new Error('Henüz sitemap taranmadı; iç link ve çakışma kontrolü çalışmaz'); return `${n} sayfa`; });
    return checks;
  }

  d.googleUpload = d.googleUpload || ((folder, name, html, g) => g.uploadDoc(folder, name, html));
  return { connectWordPress, runBrand, cancel, publishJob, resolveConflict, discardJob, refreshSitemaps, testBrand, processRow };
}
module.exports = { makePipeline, HEADERS };
