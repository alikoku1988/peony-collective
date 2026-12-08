const express = require('express');
const axios = require('axios');
const IncomingMessage = require('../models/IncomingMessage');
const MessageStatus = require('../models/MessageStatus');
const MessageLog = require('../models/MessageLog');
const Contact = require('../models/Contact');
const IncomingMedia = require('../models/IncomingMedia');
const QuickReply = require('../models/QuickReply');
const authMiddleware = require('../middleware/auth');
const router = express.Router();

// Sohbet listesi: kişi başına tek satır
router.get('/threads', authMiddleware, async (req, res) => {
  try {
    const agg = await IncomingMessage.aggregate([
      { $sort: { createdAt: -1 } },
      { $group: { _id: '$from', name: { $first: '$name' }, last: { $first: '$message' }, lastAt: { $first: '$createdAt' },
                  unread: { $sum: { $cond: [{ $eq: ['$isRead', false] }, 1, 0] } }, count: { $sum: 1 } } },
      { $sort: { lastAt: -1 } }, { $limit: 300 }
    ]).allowDiskUse(true);
    const phones = agg.map(a => a._id);
    const contacts = await Contact.find({ phone: { $in: phones } }, 'name phone labels note');
    const cname = Object.fromEntries(contacts.map(c => [c.phone, c.name]));
    const cmeta = Object.fromEntries(contacts.map(c => [c.phone, { labels: c.labels || [], note: c.note || '' }]));
    // Son giden mesaj bu kişiye daha yeniyse onu özet olarak göster
    const outs = await MessageStatus.aggregate([
      { $match: { phone: { $in: phones } } }, { $sort: { phone: 1, createdAt: -1 } },
      { $group: { _id: '$phone', at: { $first: '$createdAt' }, text: { $first: '$text' }, log: { $first: '$log' } } }
    ]).allowDiskUse(true);
    const outBy = Object.fromEntries(outs.map(o => [o._id, o]));
    const logs = await MessageLog.find({ _id: { $in: outs.map(o => o.log).filter(Boolean) } }, 'templateName message');
    const logBy = Object.fromEntries(logs.map(l => [String(l._id), l]));
    res.json({ threads: agg.map(a => {
      const o = outBy[a._id]; const outNewer = o && o.at > a.lastAt;
      const l = o && o.log && logBy[String(o.log)];
      const outLabel = o ? (o.text || (l ? (l.templateName ? `Şablon: ${l.templateName}` : l.message) : null) || 'Mesaj') : '';
      // Okunmamış gelen mesaj varsa her zaman onu göster (bildirimle aynı içerik)
      const showOut = outNewer && !a.unread;
      return { phone: a._id, name: cname[a._id] || a.name, labels: cmeta[a._id]?.labels || [], lastDir: outNewer ? 'out' : 'in', last: a.last, lastIn: a.lastAt, lastOut: o && outNewer ? outLabel : '', lastOutAt: o && outNewer ? o.at : null, lastAt: outNewer ? o.at : a.lastAt, unread: a.unread, count: a.count };
    }).sort((x, y) => new Date(y.lastAt) - new Date(x.lastAt)) });
  } catch (e) { res.status(500).json({ error: 'Sunucu hatası' }); }
});

// Tek kişinin tüm yazışması (gelen + giden), eskiden yeniye
router.get('/thread/:phone', authMiddleware, async (req, res) => {
  try {
    const phone = req.params.phone;
    const [ins, outs, contact] = await Promise.all([
      IncomingMessage.find({ from: phone }).sort({ createdAt: 1 }).limit(500),
      MessageStatus.find({ phone }).sort({ createdAt: 1 }).limit(500),
      Contact.findOne({ phone }, 'name labels note')
    ]);
    const logIds = [...new Set(outs.filter(o => !o.text && o.log).map(o => String(o.log)))];
    const logs = await MessageLog.find({ _id: { $in: logIds } }, 'message templateName');
    const logBy = Object.fromEntries(logs.map(l => [String(l._id), l]));
    const items = [
      ...ins.filter(m => m.type !== 'reaction').map(m => ({ id: m._id, dir: 'in', text: m.message || '—', at: m.createdAt, type: m.type, media: m.hasMedia ? { mime: m.mediaMime, name: m.mediaName, caption: m.caption } : null })),
      ...outs.map(o => { const l = o.log && logBy[String(o.log)]; return { id: o._id, dir: 'out', text: o.text || (o.name === 'TEST' ? '📋 Test gönderimi' : l ? (l.templateName ? `📋 Şablon: ${l.templateName}` + (l.message ? `\n${l.message}` : '') : l.message) : 'Mesaj'), at: o.createdAt, status: o.status, error: o.error, reaction: o.reaction || null }; })
    ].sort((a, b) => new Date(a.at) - new Date(b.at));
    await IncomingMessage.updateMany({ from: phone, isRead: false }, { isRead: true });
    const last = ins[ins.length - 1];
    const lastInAt = last ? last.createdAt : null;
    res.json({ phone, name: contact?.name || last?.name || phone, labels: contact?.labels || [], note: contact?.note || '', hasContact: !!contact, items, windowOpen: !!lastInAt && (Date.now() - new Date(lastInAt)) < 24 * 3600 * 1000, lastInAt });
  } catch (e) { res.status(500).json({ error: 'Sunucu hatası' }); }
});

// Gelen medya dosyası (görsel/video/ses/belge)
router.get('/media/:msgId', authMiddleware, async (req, res) => {
  try {
    const m = await IncomingMedia.findOne({ message: req.params.msgId });
    if (!m) return res.status(404).json({ error: 'Medya bulunamadı' });
    res.set('Content-Type', m.mime || 'application/octet-stream');
    res.set('Cache-Control', 'private, max-age=86400');
    res.send(m.data);
  } catch (e) { res.status(500).json({ error: 'Sunucu hatası' }); }
});

// Kişi etiketi / notu
router.put('/thread/:phone/meta', authMiddleware, async (req, res) => {
  try {
    const upd = {};
    if (Array.isArray(req.body.labels)) upd.labels = req.body.labels.map(x => String(x).trim()).filter(Boolean).slice(0, 10);
    if (typeof req.body.note === 'string') upd.note = req.body.note.slice(0, 500);
    const c = await Contact.findOneAndUpdate({ phone: req.params.phone }, upd, { new: true });
    if (!c) return res.status(404).json({ error: 'Bu numara kişi listenizde kayıtlı değil' });
    res.json({ labels: c.labels, note: c.note });
  } catch (e) { res.status(500).json({ error: 'Sunucu hatası' }); }
});

// Hızlı yanıtlar
router.get('/quick-replies', authMiddleware, async (req, res) => res.json(await QuickReply.find().sort({ createdAt: 1 })));
router.post('/quick-replies', authMiddleware, async (req, res) => {
  const { title, text } = req.body;
  if (!title || !text) return res.status(400).json({ error: 'Başlık ve metin gerekli' });
  res.json(await QuickReply.create({ title: String(title).slice(0, 30), text: String(text).slice(0, 1000) }));
});
router.delete('/quick-replies/:id', authMiddleware, async (req, res) => { await QuickReply.deleteOne({ _id: req.params.id }); res.json({ success: true }); });

// Sohbetten serbest metin gönder
router.post('/thread/:phone/send', authMiddleware, async (req, res) => {
  try {
    const phone = req.params.phone; const message = (req.body.message || '').trim();
    if (!message) return res.status(400).json({ error: 'Mesaj boş' });
    const r = await axios.post(`https://graph.facebook.com/v22.0/${process.env.PHONE_NUMBER_ID}/messages`,
      { messaging_product: 'whatsapp', to: phone, type: 'text', text: { body: message } },
      { headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` } });
    const doc = await MessageStatus.create({ waMessageId: r.data?.messages?.[0]?.id, phone, text: message, status: 'accepted' });
    res.json({ success: true, id: doc._id });
  } catch (e) { res.status(500).json({ error: e.response?.data?.error?.message || 'Gönderilemedi' }); }
});

// Get all incoming messages
router.get('/', authMiddleware, async (req, res) => {
  try {
    const { page = 1, limit = 50, unread } = req.query;
    const query = {};
    if (unread === 'true') query.isRead = false;
    const total = await IncomingMessage.countDocuments(query);
    const messages = await IncomingMessage.find(query)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(parseInt(limit));
    res.json({ messages, total });
  } catch (e) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

// Mark as read
router.put('/:id/read', authMiddleware, async (req, res) => {
  try {
    await IncomingMessage.findByIdAndUpdate(req.params.id, { isRead: true });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

// Mark all as read
router.put('/read-all', authMiddleware, async (req, res) => {
  try {
    await IncomingMessage.updateMany({ isRead: false }, { isRead: true });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

// Reply to a message
router.post('/:id/reply', authMiddleware, async (req, res) => {
  try {
    const msg = await IncomingMessage.findById(req.params.id);
    if (!msg) return res.status(404).json({ error: 'Mesaj bulunamadı' });
    const { message } = req.body;
    await axios.post(
      `https://graph.facebook.com/v22.0/${process.env.PHONE_NUMBER_ID}/messages`,
      {
        messaging_product: 'whatsapp',
        to: msg.from,
        type: 'text',
        text: { body: message }
      },
      { headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` } }
    );
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.response?.data?.error?.message || 'Gönderilemedi' });
  }
});

// Unread count
router.get('/unread-count', authMiddleware, async (req, res) => {
  try {
    const count = await IncomingMessage.countDocuments({ isRead: false });
    res.json({ count });
  } catch (e) {
    res.status(500).json({ count: 0 });
  }
});

// Delete message
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    await IncomingMessage.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

module.exports = router;
