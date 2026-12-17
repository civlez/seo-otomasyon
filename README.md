# SEO Otomasyon (v0.1)

E-Tablodaki içerik planını okuyup içerik üreten, Drive'a kaydeden ve WordPress'e zamanlayan masaüstü uygulaması (Windows + macOS, Electron).

## Çalıştırma (geliştirme)
```
npm install
npm start          # Electron'u açar (better-sqlite3'ü Electron için derler)
npm test           # saf mantık + uçtan uca (sahte servislerle) testler
```
Yükleyici üretmek: `npm run dist:mac` (macOS'ta) / `npm run dist:win` (Windows'ta) veya GitHub Actions → "Build installers".

## İlk kurulum (Ayarlar ekranı)
1. **Claude API anahtarı** ve **Serper API anahtarı** (serper.dev) girin.
2. **Google bağlantısı** için bir kez Google Cloud'da OAuth istemcisi oluşturun:
   - console.cloud.google.com → yeni proje → "Google Sheets API", "Google Drive API", "Search Console API" etkinleştir
   - OAuth consent screen: User type "External", kendi Gmail/Workspace adresinizi "Test users"a ekleyin
   - Credentials → OAuth client ID → türü **Desktop app** → istemci kimliği ve gizli anahtarı Ayarlar'a yazın
   - "Google ile Bağlan" → tarayıcıda onaylayın
3. Marka ekleyin: E-Tablo linki, Drive klasör linki, WordPress kullanıcı adı + **Uygulama Şifresi** (WP → Kullanıcılar → Profil → Uygulama Şifreleri), SEO eklentisi.
4. WordPress'te `wp-plugin/seo-otomasyon-meta.php` dosyasını `wp-content/mu-plugins/` içine atın (Yoast/Rank Math title/meta alanlarını REST'e açar).
5. "Bağlantıyı Test Et" → tümü ✅ olmalı. Sitemap ekleyip "Tümünü Tara".

## E-Tablo sütunları
A Konu · B Tür · C Yayın Tarihi · D Öne Çıkanlar · E Analiz · F Title · G Meta · H Anahtar Kelimeler · I Durum · J Drive · K WordPress · L Uyarılar · M Son İşlem.
Yalnızca A dolu ve I (Durum) boş/"Bekliyor"/"Sırada" olan satırlar işlenir. Takılı kalan bir satırı yeniden işletmek için I hücresini silin.

## Davranış kuralları
- Tarih: ileri tarih → o gün 00:00 · bugün → +1 dk (hücrede ileri saat varsa o saat) · boş/geçmiş → taslak.
- İç link: en fazla 5, sitemap dışı link kaldırılır; yalnızca son link aynı sekmede, diğerleri yeni sekmede.
- Çakışma: konu/anahtar kelime sitemap ve diğer satırlarla eşleşirse yazmadan önce uyarır.
- Onay modu (varsayılan açık): içerik Drive'a düşer, "Onayla ve Gönder" ile WordPress'e gider.

## Durum
Hazır: marka yönetimi, güvenli depolama, Sheets/Drive/WP/Claude/Serper entegrasyonları, pipeline, arayüz.
Henüz yok: Search Console takip sekmesi, tarayıcı tabanlı Google arama modu, görsel üretimi.
