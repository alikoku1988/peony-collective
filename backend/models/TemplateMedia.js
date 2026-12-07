const mongoose = require('mongoose');

// Şablon başlığı için saklanan medya (her gönderimde yeniden yüklemek gerekmesin)
const schema = new mongoose.Schema({
  templateName: { type: String, index: true },   // şablon adına bağlandığında dolar
  handle: { type: String, index: true },         // şablon oluşturma sırasında geçici anahtar
  mime: String,
  filename: String,
  size: Number,
  meta: mongoose.Schema.Types.Mixed,
  data: Buffer,
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('TemplateMedia', schema);
