const mongoose = require('mongoose');
module.exports = mongoose.model('QuickReply', new mongoose.Schema({ title: String, text: String, createdAt: { type: Date, default: Date.now } }));
