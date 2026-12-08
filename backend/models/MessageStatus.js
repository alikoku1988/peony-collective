const mongoose = require('mongoose');

// Her gönderilen mesajın gerçek teslimat durumu (Meta webhook ile güncellenir)
const schema = new mongoose.Schema({
  waMessageId: { type: String, index: true },
  log: { type: mongoose.Schema.Types.ObjectId, ref: 'MessageLog', index: true },
  contact: { type: mongoose.Schema.Types.ObjectId, ref: 'Contact' },
  name: String,
  phone: String,
  status: { type: String, enum: ['accepted', 'sent', 'delivered', 'read', 'failed'], default: 'accepted' },
  error: String,
  reaction: String,
  text: String,                 // panelden sohbet yoluyla gönderilen serbest metin
  updatedAt: { type: Date, default: Date.now },
  createdAt: { type: Date, default: Date.now }
});

schema.index({ phone: 1, createdAt: -1 });
schema.index({ log: 1, status: 1 });
schema.index({ createdAt: -1 });

module.exports = mongoose.model('MessageStatus', schema);
