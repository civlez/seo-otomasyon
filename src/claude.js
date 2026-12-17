'use strict';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function callClaude({ apiKey, model, system, user, maxTokens = 4000 }) {
  if (!apiKey) throw new Error('Claude API anahtarı girilmemiş (Ayarlar).');
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }),
      signal: AbortSignal.timeout(300000),
    });
    if (r.ok) {
      const j = await r.json();
      return (j.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
    }
    const body = (await r.text()).slice(0, 300);
    lastErr = new Error(`Claude API ${r.status}: ${body}`);
    if (![429, 500, 502, 503, 529].includes(r.status)) throw lastErr;
    await sleep(2000 * 2 ** attempt);
  }
  throw lastErr;
}

function extractJson(text) {
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end < 0) throw new Error('Modelden JSON alınamadı.');
  return JSON.parse(text.slice(start, end + 1));
}

const SYS = `Sen kıdemli bir SEO uzmanı ve içerik editörüsün. Türkçe yazarsın. Çıktıların doğrudan bir web sitesinde yayınlanabilir kalitede olmalı. Bilmediğin veri, istatistik veya iddiayı uydurma.`;
const voiceLine = b => (b.voice ? `\nMarka ses profili ve kurallar:\n${b.voice}\n` : '');

// 1) Tür ve ana anahtar kelime
async function plan(ctx, { topic, type, brand }) {
  const out = await callClaude({
    ...ctx, system: SYS, maxTokens: 600,
    user: `Marka: ${brand.name} (${brand.site_url || ''})${voiceLine(brand)}
İçerik konusu: "${topic}"
Tür (sheet'te yazılı): "${type || ''}"

Görev: İçeriğin türünü belirle ("Blog" = bilgilendirici yazı, "Hizmet" = hizmet/landing sayfası). Sheet'te geçerli bir tür yazıyorsa onu aynen kullan; boşsa konunun arama niyetine göre karar ver.
Google'da aranacak EN ÖNEMLİ ana anahtar kelimeyi seç.
Yalnızca JSON döndür: {"type":"Blog|Hizmet","mainKeyword":"...","reason":"kısa gerekçe"}`,
  });
  const j = extractJson(out);
  j.type = /hizmet/i.test(type || j.type) ? 'Hizmet' : 'Blog';
  return j;
}

// 2) Analiz + title + meta + anahtar kelimeler
async function analyze(ctx, { topic, type, mainKeyword, serpText, pagesText, brand }) {
  const out = await callClaude({
    ...ctx, system: SYS, maxTokens: 3500,
    user: `Marka: ${brand.name}${voiceLine(brand)}
Konu: "${topic}" | Tür: ${type} | Ana anahtar kelime: "${mainKeyword}"

Google'da ilk sonuçlar:
${serpText}

İlk sonuç sayfalarından alıntılar (yalnızca analiz içindir, kopyalama):
${pagesText || '(alınamadı)'}

Görev: Bu konu için nasıl bir ${type === 'Hizmet' ? 'hizmet sayfası' : 'blog yazısı'} yazılması gerektiğini analiz et.
Kurallar:
- Forum/soru-cevap sitelerinden (Reddit, Ekşi, Donanımhaber, Quora vb.) gelen içerikler kaynak ve fikir olabilir; ama yazı forum üslubunda OLMAMALI, profesyonel bir ${type === 'Hizmet' ? 'hizmet sayfası' : 'blog'} olmalı.
- Google AI Overview'da alıntılanmaya uygun kurgu öner (net soru-cevap blokları, 40-60 kelimelik doğrudan cevaplar, liste/tablo, SSS).
- "analysis" alanı şu başlıkları İÇERMELİ: "ARAMA NİYETİ:", "ODAK ANAHTAR KELİMELER:", "MUTLAKA GEÇMESİ GEREKEN SSS:", "ÖNERİLEN YAPI:", "İÇERİK UZUNLUĞU:", "ARACIN GÖRÜŞÜ:" (kendi değerlendirmen, neyi neden farklı yapacağın açıkça).
- title: 50-60 karakter, ana anahtar kelimeyi içersin. meta: 140-160 karakter, tıklamaya teşvik eden.
- keywords: ana + yan + uzun kuyruk, 6-12 adet.
- faq: 4-6 adet {"q","a"}; cevaplar 40-60 kelime.
Yalnızca JSON döndür: {"analysis":"...","title":"...","meta":"...","keywords":["..."],"faq":[{"q":"","a":""}]}`,
  });
  return extractJson(out);
}

// 3) Asıl içerik (HTML)
async function write(ctx, { topic, type, analysis, title, keywords, faq, linkCandidates, brand }) {
  const cand = linkCandidates.length
    ? linkCandidates.map(c => `- ${c.url} | ${c.title}`).join('\n')
    : '(uygun iç link adayı yok; link ekleme)';
  const out = await callClaude({
    ...ctx, system: SYS, maxTokens: 12000,
    user: `Marka: ${brand.name} (${brand.site_url || ''})${voiceLine(brand)}
Tür: ${type} | Başlık (H1 olarak tema basacak): ${title}
Odak anahtar kelimeler: ${keywords.join(', ')}

Analiz ve plan:
${analysis}

SSS (aynen kullan, genişletebilirsin):
${JSON.stringify(faq)}

İç link adayları (sitemap'ten):
${cand}

Yaz:
- Çıktı yalnızca WordPress içerik alanına girecek temiz HTML olsun (<html>, <body>, H1 YOK; başlığı tema basıyor). Giriş paragrafıyla başla; H2/H3 hiyerarşisi, paragraflar, gerektiğinde <ul>/<ol>/<table>.
- Soruların hemen altında 40-60 kelimelik net cevap paragrafları ver (AI Overview'a uygun).
- Forum üslubu yok; ${type === 'Hizmet' ? 'dönüşüm odaklı: fayda, süreç, neden biz, SSS, net CTA' : 'bilgilendirici, derinlemesine, okunabilir'}.
- Anahtar kelimeyi doldurma, doğal kullan. Kaynak sitelerden birebir kopyalama yapma. Doğrulayamayacağın istatistik uydurma.
- İÇ LİNK: yukarıdaki adaylardan YALNIZCA içerikle gerçekten ilgili olanları kullan, en fazla 5 tane; yazının başına, ortasına ve sonuna dağıt; doğal anchor metni kullan; her URL en fazla bir kez. Adaylar dışında hiçbir link verme. (Hedef sekme ayarlarını sistem kendisi yapacak, sen sadece <a href="..."> yaz.)
- En sonda SSS bölümü (H2) ve ardından FAQPage + ${type === 'Hizmet' ? 'Service' : 'Article'} için tek bir <script type="application/ld+json"> bloğu ekle.
- Görseller için <!-- GÖRSEL: açıklama | alt: ... --> yorum satırları bırak.
Yalnızca HTML döndür, açıklama veya kod çiti (\`\`\`) ekleme.`,
  });
  return out.replace(/^```(?:html)?\s*/i, '').replace(/```\s*$/, '').trim();
}

module.exports = { callClaude, plan, analyze, write, extractJson };
