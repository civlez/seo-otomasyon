'use strict';
// Secrets are encrypted with the OS keystore via Electron safeStorage
// (macOS Keychain / Windows DPAPI). They are never written in plain text.
const fs = require('fs');
const path = require('path');

class Secrets {
  constructor(safeStorage, dir) {
    this.ss = safeStorage;
    this.file = path.join(dir, 'secrets.enc.json');
    this.cache = null;
  }
  _load() {
    if (this.cache) return this.cache;
    try { this.cache = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.cache = {}; }
    return this.cache;
  }
  _save() { fs.writeFileSync(this.file, JSON.stringify(this.cache), { mode: 0o600 }); }
  available() { return this.ss.isEncryptionAvailable(); }
  set(key, value) {
    if (!this.available()) throw new Error('İşletim sistemi güvenli depolaması kullanılamıyor.');
    const s = this._load();
    if (!value) delete s[key];
    else s[key] = this.ss.encryptString(String(value)).toString('base64');
    this._save();
  }
  get(key) {
    const v = this._load()[key];
    if (!v) return null;
    try { return this.ss.decryptString(Buffer.from(v, 'base64')); } catch { return null; }
  }
  has(key) { return !!this._load()[key]; }
}
module.exports = { Secrets };
