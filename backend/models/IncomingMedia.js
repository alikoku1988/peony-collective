const mongoose = require('mongoose');

// Gelen görsel/video/ses/dosyalar (Meta medya linkleri kısa ömürlü olduğundan kalıcı saklanır)
const schema = new mongoose.Schema({
  message: { type: mongoose.Schema.Types.ObjectId, ref: 'IncomingMessage', index: true },
  mediaId: String,
  mime: String,
  filename: String,
  size: Number,
  data: Buffer,
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('IncomingMedia', schema);
