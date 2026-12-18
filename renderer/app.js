'use strict';
const $ = s => document.querySelector(s);
const bridge = window.api; // 'api' adı preload tarafından ayrılmış; yeniden tanımlanamaz
let brands = [], current = null, running = false;

function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.style.color = bad ? 'var(--bad)' : 'var(--mut)'; }
async function safe(fn) { try { return await fn(); } catch (e) { toast(e.message, true); alert(e.message); } }
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---- sekmeler ----
document.querySelectorAll('nav button').forEach(b => b.onclick = () => showTab(b.dataset.tab));
function showTab(t) {
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
  document.querySelectorAll('main > section').forEach(s => s.hidden = s.id !== 'tab-' + t);
  if (t === 'run') loadJobs(); if (t === 'sitemaps') loadSitemaps(); if (t === 'settings') loadSettings(); if (t === 'brands') renderBrands();
}

// ---- markalar ----
async function loadBrands(keep) {
  brands = await bridge.invoke('brand:list');
  const sel = $('#brandSelect');
  sel.innerHTML = brands.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('') || '<option value="">(marka yok)</option>';
  current = keep && brands.find(b => b.id === keep) ? keep : (brands[0] && brands[0].id) || null;
  if (current) sel.value = current;
  renderBrands();
}
$('#brandSelect').onchange = e => { current = +e.target.value || null; loadJobs(); loadSitemaps(); };
function renderBrands() {
  $('#brandList').innerHTML = brands.map(b => `<div class="item" data-id="${b.id}"><b>${esc(b.name)}</b><span class="muted">${esc(b.site_url)} · ${b.platform === 'custom' ? 'Özel' : 'WordPress'}</span></div>`).join('') || '<p class="muted">Henüz marka yok. "+ Marka Ekle" ile başlayın.</p>';
  document.querySelectorAll('#brandList .item').forEach(el => el.onclick = () => editBrand(+el.dataset.id));
}
function fillForm(b) {
  const f = $('#brandForm');
  for (const el of f.elements) if (el.name && el.name in b) el.value = b[el.name] ?? '';
  f.elements.wp_pass.value = ''; f.elements.wp_admin_pass.value = ''; f.elements.webhook_token.value = '';
  $('#wpPassState').textContent = b.has_wp_pass ? '✓ kayıtlı' : '';
  $('#whState').textContent = b.has_webhook_token ? '✓ kayıtlı' : '';
  $('#testResult').innerHTML = '';
  $('#googleAcct').textContent = b.google_email ? '✓ ' + b.google_email : (b.id ? 'bağlı değil' : '');
}
$('#btnNewBrand').onclick = () => { $('#brandForm').reset(); fillForm({ tz: 'Europe/Istanbul', id: '' }); $('#brandForm').elements.id.value = ''; $('#brandFormTitle').textContent = 'Yeni marka'; $('#brandForm').hidden = false; };
async function editBrand(id) { const b = await safe(() => bridge.invoke('brand:get', id)); if (!b) return; $('#brandForm').reset(); fillForm(b); $('#brandFormTitle').textContent = b.name; $('#brandForm').hidden = false; }
$('#btnBrandCancel').onclick = () => $('#brandForm').hidden = true;
$('#brandForm').onsubmit = async e => {
  e.preventDefault();
  const f = e.target, v = Object.fromEntries(new FormData(f));
  const brand = { ...v }; delete brand.wp_pass; delete brand.wp_admin_pass; delete brand.webhook_token; brand.id = v.id ? +v.id : undefined;
  const id = await safe(() => bridge.invoke('brand:save', { brand, wpPass: v.wp_pass, webhookToken: v.webhook_token }));
  if (id) { toast('Marka kaydedildi'); f.elements.id.value = id; await loadBrands(id); }
};
$('#btnBrandDelete').onclick = async () => {
  const id = +$('#brandForm').elements.id.value; if (!id || !confirm('Marka ve tüm kayıtları silinsin mi? (E-Tablo ve Drive dosyalarına dokunulmaz)')) return;
  await safe(() => bridge.invoke('brand:delete', id)); $('#brandForm').hidden = true; loadBrands();
};
const adminBase = f => (f.elements.wp_admin_url.value || f.elements.site_url.value || '').trim().replace(/\/wp-(admin|login\.php).*$/i, '').replace(/\/+$/, '');
$('#btnWpOpenProfile').onclick = () => { const b = adminBase($('#brandForm')); if (!b) return alert('Önce yönetici giriş linkini yazın.'); bridge.invoke('open:external', b + '/wp-admin/profile.php#application-passwords-section'); };
$('#btnWpConnect').onclick = async () => {
  const f = $('#brandForm'); if (!f.elements.wp_admin_url.value.trim() && !f.elements.site_url.value.trim()) return alert('Yönetici giriş linkini yazın.');
  if (!f.elements.wp_user.value.trim() || !f.elements.wp_admin_pass.value) return alert('Kullanıcı adı ve yönetici şifresi gerekli.');
  f.requestSubmit(); // önce markayı kaydet
  await new Promise(r => setTimeout(r, 600));
  const id = +f.elements.id.value; if (!id) return;
  toast('WordPress\'e bağlanılıyor…');
  const msg = await safe(() => bridge.invoke('brand:wp-connect', { brandId: id, adminPassword: f.elements.wp_admin_pass.value }));
  f.elements.wp_admin_pass.value = '';
  if (msg) { toast(msg); $('#wpPassState').textContent = '✓ bağlı'; alert(msg + '\nUygulama şifresi güvenli depoya kaydedildi.'); }
};
$('#btnBrandTest').onclick = async () => {
  const id = +$('#brandForm').elements.id.value; if (!id) return alert('Önce markayı kaydedin.');
  $('#testResult').innerHTML = '<li class="muted">Test ediliyor…</li>';
  const r = await safe(() => bridge.invoke('brand:test', id)); if (!r) return;
  $('#testResult').innerHTML = r.map(c => `<li>${c.ok ? '✅' : '❌'} <b>${esc(c.name)}</b> — <span class="muted">${esc(c.detail)}</span></li>`).join('');
};

// ---- otomasyon ----
const STATUS_CLASS = { 'Zamanlandı': 'good', 'Taslak': 'good', 'Yayında': 'good', 'Hata': 'bad', 'Çakışma Bekliyor': 'warn', 'Onay Bekliyor': 'warn' };
async function loadJobs() {
  if (!current) { $('#jobsTable tbody').innerHTML = ''; return; }
  const jobs = await safe(() => bridge.invoke('job:list', current)); if (!jobs) return;
  $('#jobsTable tbody').innerHTML = jobs.map(j => {
    let actions = '';
    if (j.status === 'Onay Bekliyor') actions = `<button data-a="approve" data-id="${j.id}" class="primary">Onayla ve Gönder</button> <button data-a="discard" data-id="${j.id}">İptal</button>`;
    if (j.status === 'Çakışma Bekliyor') actions = `<button data-a="write" data-id="${j.id}">Yine de yaz</button> <button data-a="skip" data-id="${j.id}">Atla</button>`;
    const links = [j.drive_url && `<a class="link" data-url="${esc(j.drive_url)}">Drive</a>`, j.wp_url && `<a class="link" data-url="${esc(j.wp_url)}">WordPress</a>`].filter(Boolean).join('');
    return `<tr><td>${j.row_index}</td><td>${esc(j.topic)}</td><td><span class="badge ${STATUS_CLASS[j.status] || ''}">${esc(j.status)}</span></td><td class="muted">${esc(j.warnings)}</td><td>${links}</td><td>${actions}</td></tr>`;
  }).join('');
  const logs = await bridge.invoke('logs:list', current).catch(() => []);
  $('#logBox').textContent = logs.map(l => `${l.at} [${l.level}] ${l.msg}`).join('\n');
}
$('#jobsTable').onclick = async e => {
  const a = e.target.closest('a.link'); if (a) return bridge.invoke('open:external', a.dataset.url);
  const b = e.target.closest('button[data-a]'); if (!b) return;
  const id = +b.dataset.id; b.disabled = true;
  await safe(async () => {
    if (b.dataset.a === 'approve') await bridge.invoke('job:approve', id);
    else if (b.dataset.a === 'discard') await bridge.invoke('job:discard', id);
    else await bridge.invoke('job:conflict', { id, decision: b.dataset.a });
  });
  loadJobs();
};
function setRunning(v) { running = v; $('#btnRun').disabled = $('#btnDry').disabled = v; }
$('#btnDry').onclick = async () => {
  if (!current) return alert('Önce bir marka ekleyin.'); setRunning(true);
  const r = await safe(() => bridge.invoke('run:start', { brandId: current, dryRun: true })); setRunning(false); if (!r) return;
  $('#runInfo').innerHTML = `<b>Kuru çalıştırma:</b> ${r.items.length} satır işlenecek.<br>` + r.items.map(i => `Satır ${i.rowNum}: ${esc(i.topic)} → ${i.publish.mode === 'future' ? 'zamanlı ' + esc(i.publish.localIso) : i.publish.mode === 'now' ? 'bugün, ' + esc(i.publish.localIso) : 'taslak (' + esc(i.publish.reason) + ')'}`).join('<br>');
};
$('#btnRun').onclick = async () => {
  if (!current) return alert('Önce bir marka ekleyin.'); setRunning(true); $('#runInfo').textContent = 'Çalışıyor…';
  const r = await safe(() => bridge.invoke('run:start', { brandId: current, dryRun: false })); setRunning(false); loadJobs(); if (!r) return;
  $('#runInfo').textContent = `Bitti: ${r.processed}/${r.total} satır işlendi · ${r.awaiting} onay bekliyor · ${r.conflicts} çakışma · ${r.errors} hata · ${r.remaining} satır sonraki partide`;
};
$('#btnCancel').onclick = () => current && bridge.invoke('run:cancel', current);
bridge.on('job', () => loadJobs());
bridge.on('log', () => { if (!running) loadJobs(); });

// ---- sitemap ----
async function loadSitemaps() {
  if (!current) return;
  const list = await safe(() => bridge.invoke('sitemap:list', current)); if (!list) return;
  $('#smTable tbody').innerHTML = list.map(s => `<tr><td>${esc(s.url)}</td><td>${esc(s.last_fetched || '-')}</td><td>${s.page_count}</td><td><button data-id="${s.id}">Sil</button></td></tr>`).join('');
}
$('#btnSmAdd').onclick = async () => { const u = $('#smUrl').value.trim(); if (!u || !current) return; await safe(() => bridge.invoke('sitemap:add', { brandId: current, url: u })); $('#smUrl').value = ''; loadSitemaps(); };
$('#smTable').onclick = async e => { const b = e.target.closest('button[data-id]'); if (b) { await bridge.invoke('sitemap:remove', +b.dataset.id); loadSitemaps(); } };
$('#btnSmRefresh').onclick = async () => { if (!current) return; toast('Sitemap taranıyor…'); const n = await safe(() => bridge.invoke('sitemap:refresh', current)); if (n !== undefined) toast(`${n} sayfa bulundu`); loadSitemaps(); };

// ---- ayarlar ----
async function loadSettings() {
  const s = await safe(() => bridge.invoke('settings:get')); if (!s) return;
  const f = $('#settingsForm');
  for (const k of ['claude_model', 'serp_gl', 'serp_hl', 'batch_limit', 'google_client_id']) f.elements[k].value = s[k] ?? '';
  f.elements.approval_mode.checked = s.approval_mode === '1';
  document.querySelectorAll('small[data-s]').forEach(el => el.textContent = s.secrets[el.dataset.s] ? '✓ kayıtlı' : '');
  $('#secState').textContent = s.secure_storage ? 'Anahtarlar işletim sisteminin güvenli deposunda şifreli saklanır.' : '⚠ Güvenli depolama kullanılamıyor; anahtar kaydedilemez.';
}
$('#settingsForm').onsubmit = async e => {
  e.preventDefault(); const f = e.target;
  const settings = Object.fromEntries(['claude_model', 'serp_gl', 'serp_hl', 'batch_limit', 'google_client_id'].map(k => [k, f.elements[k].value.trim()]));
  settings.approval_mode = f.elements.approval_mode.checked ? '1' : '0';
  const secretValues = Object.fromEntries(['claude_api_key', 'serper_api_key', 'google_client_secret'].map(k => [k, f.elements[k].value.trim()]));
  await safe(() => bridge.invoke('settings:set', { settings, secretValues }));
  ['claude_api_key', 'serper_api_key', 'google_client_secret'].forEach(k => f.elements[k].value = '');
  toast('Ayarlar kaydedildi'); loadSettings();
};
const brandIdOrAlert = () => { const id = +$('#brandForm').elements.id.value; if (!id) alert('Önce markayı kaydedin.'); return id; };
$('#btnGoogleConnect').onclick = async () => {
  const id = brandIdOrAlert(); if (!id) return;
  toast('Tarayıcıda bu marka için kullanılacak Google hesabını seçin…');
  const email = await safe(() => bridge.invoke('google:connect', id));
  if (email !== undefined) { toast('Google bağlandı' + (email ? ': ' + email : '')); editBrand(id); }
};
$('#btnGoogleDisconnect').onclick = async () => { const id = brandIdOrAlert(); if (!id) return; await safe(() => bridge.invoke('google:disconnect', id)); editBrand(id); };

bridge.invoke('app:version').then(v => { $('#ver').textContent = 'v' + v; }).catch(() => {});
loadBrands().then(() => showTab('run'));
