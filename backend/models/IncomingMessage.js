const mongoose = require('mongoose');

const incomingMessageSchema = new mongoose.Schema({
  from: { type: String, required: true },
  name: { type: String, default: 'Bilinmeyen' },
  message: { type: String },
  type: { type: String, default: 'text' },
  waMessageId: { type: String },
  mediaId: String,
  mediaMime: String,
  mediaName: String,
  caption: String,
  hasMedia: { type: Boolean, default: false },
  isRead: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
});

incomingMessageSchema.index({ from: 1, createdAt: -1 });
incomingMessageSchema.index({ createdAt: -1 });
incomingMessageSchema.index({ from: 1, isRead: 1 });

module.exports = mongoose.model('IncomingMessage', incomingMessageSchema);
