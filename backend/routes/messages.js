const express = require('express');
const axios = require('axios');
const multer = require('multer');
const FormData = require('form-data');
const Contact = require('../models/Contact');
const Group = require('../models/Group');
const MessageLog = require('../models/MessageLog');
const authMiddleware = require('../middleware/auth');
const router = express.Router();

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const MessageStatus = require('../models/MessageStatus');
const TemplateMedia = require('../models/TemplateMedia');
const { normalizePhone } = require('../utils/phone');

const MAX_STORE = 15 * 1024 * 1024;
const fmtFromMime = (mime = '') => mime.startsWith('video/') ? 'video' : mime === 'application/pdf' ? 'document' : 'image';

async function uploadToWhatsApp(buffer, mime, filename) {
  const form = new FormData();
  form.append('file', buffer, { filename, contentType: mime });
  form.append('messaging_product', 'whatsapp');
  form.append('type', mime);
  const r = await axios.post(`https://graph.facebook.com/v18.0/${process.env.PHONE_NUMBER_ID}/media`, form, {
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, ...form.getHeaders() }, maxBodyLength: Infinity
  });
  return r.data.id;
}

// Medya kimliği verilmediyse şablon için saklanan dosyayı yükleyip yeni kimlik üret
async function resolveMedia({ messageType, templateName, mediaId, headerFormat }) {
  if (messageType !== 'template') return {};
  if (mediaId) return { mediaId, headerFormat: (headerFormat || 'IMAGE').toLowerCase() };
  const stored = await TemplateMedia.findOne({ templateName }).sort({ createdAt: -1 });
  if (!stored) return {};
  const id = await uploadToWhatsApp(stored.data, stored.mime, stored.filename || 'media');
  return { mediaId: id, headerFormat: fmtFromMime(stored.mime) };
}

function buildPayload(phone, { messageType, message, templateName, templateLanguage, mediaId, headerFormat }) {
  if (messageType === 'template') {
    return {
      messaging_product: 'whatsapp', to: phone, type: 'template',
      template: {
        name: templateName,
        language: { code: templateLanguage || 'tr' },
        ...(mediaId ? { components: [{ type: 'header', parameters: [{ type: (headerFormat || 'image'), [(headerFormat || 'image')]: { id: mediaId } }] }] } : {})
      }
    };
  }
  return { messaging_product: 'whatsapp', to: phone, type: 'text', text: { body: message } };
}

async function sendToWhatsApp(payload) {
  const r = await axios.post(
    `https://graph.facebook.com/v18.0/${process.env.PHONE_NUMBER_ID}/messages`,
    payload,
    { headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` } }
  );
  return r.data?.messages?.[0]?.id;
}

// Kendi numarana test gönderimi
router.post('/test', authMiddleware, async (req, res) => {
  try {
    const n = normalizePhone(req.body.phone);
    if (!n.valid) return res.status(400).json({ error: 'Geçersiz numara: ' + n.reason });
    if (req.body.messageType === 'text' && !req.body.message) return res.status(400).json({ error: 'Mesaj boş' });
    if (req.body.messageType === 'template' && !req.body.templateName) return res.status(400).json({ error: 'Şablon seçilmedi' });
    const media = await resolveMedia(req.body);
    const waId = await sendToWhatsApp(buildPayload(n.phone, { ...req.body, ...media }));
    await MessageStatus.create({ waMessageId: waId, name: 'TEST', phone: n.phone, text: req.body.messageType === 'template' ? `📋 Şablon: ${req.body.templateName}` : req.body.message });
    res.json({ success: true, phone: n.phone, waMessageId: waId });
  } catch (e) {
    res.status(400).json({ error: e.response?.data?.error?.message || e.message });
  }
});

// Bir gönderimin kişi bazlı gerçek durumları
router.get('/logs/:id/details', authMiddleware, async (req, res) => {
  try {
    const items = await MessageStatus.find({ log: req.params.id }).sort({ createdAt: 1 });
    res.json(items);
  } catch (e) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

// Get message logs
router.get('/logs', authMiddleware, async (req, res) => {
  try {
    const logs = await MessageLog.find().sort({ createdAt: -1 }).limit(50).lean();
    const agg = await MessageStatus.aggregate([
      { $match: { log: { $in: logs.map(l => l._id) } } },
      { $group: { _id: { log: '$log', status: '$status' }, n: { $sum: 1 } } }
    ]);
    for (const l of logs) l.delivery = { accepted: 0, sent: 0, delivered: 0, read: 0, failed: 0 };
    const byId = Object.fromEntries(logs.map(l => [String(l._id), l]));
    for (const a of agg) { const l = byId[String(a._id.log)]; if (l) l.delivery[a._id.status] = a.n; }
    res.json(logs);
  } catch (e) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

// Upload media to WhatsApp
router.post('/upload-media', authMiddleware, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Dosya bulunamadı' });

    const id = await uploadToWhatsApp(req.file.buffer, req.file.mimetype, req.file.originalname);
    console.log('✅ Media uploaded:', id);
    // Şablon adı verildiyse dosyayı sakla: bir sonraki gönderimde tekrar yüklemek gerekmez
    let saved = false;
    const tn = (req.body.templateName || '').trim();
    if (tn && req.file.size <= MAX_STORE) {
      await TemplateMedia.deleteMany({ templateName: tn });
      await TemplateMedia.create({ templateName: tn, mime: req.file.mimetype, filename: req.file.originalname, size: req.file.size, data: req.file.buffer });
      saved = true;
    }
    res.json({ id, saved });
  } catch (e) {
    console.error('Media upload error:', e.response?.data || e.message);
    res.status(500).json({ error: e.response?.data?.error?.message || 'Görsel yüklenemedi' });
  }
});

// ---- Alıcıları çöz (kişi + grup, tekilleştir) ----
async function resolveRecipients(contactIds, groupIds) {
  let contacts = [];
  if (contactIds && contactIds.length) contacts.push(...await Contact.find({ _id: { $in: contactIds } }));
  if (groupIds && groupIds.length) {
    const groups = await Group.find({ _id: { $in: groupIds } }).populate('contacts');
    for (const g of groups) contacts.push(...g.contacts);
  }
  const seen = new Set();
  contacts = contacts.filter(c => { const k = c._id.toString(); if (seen.has(k)) return false; seen.add(k); return true; });
  const optedOut = contacts.filter(c => c.optedOut);
  const active = contacts.filter(c => !c.optedOut);
  const invalid = active.filter(c => !normalizePhone(c.phone).valid);
  const sendable = active.filter(c => normalizePhone(c.phone).valid);
  return { all: contacts, optedOut, invalid, sendable };
}

// Gönderim öncesi özet
router.post('/preview', authMiddleware, async (req, res) => {
  try {
    const r = await resolveRecipients(req.body.contactIds, req.body.groupIds);
    const avgDelay = 20; // sn (15-25 arası rastgele)
    res.json({
      total: r.all.length, sendable: r.sendable.length,
      optedOut: r.optedOut.length, invalid: r.invalid.length,
      estimatedMinutes: Math.ceil((Math.max(r.sendable.length - 1, 0) * avgDelay) / 60),
      invalidSample: r.invalid.slice(0, 5).map(c => ({ name: c.name, phone: c.phone }))
    });
  } catch (e) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

// Çalışan gönderimi durdur
const stopRequests = new Set();
router.post('/bulk/:logId/stop', authMiddleware, (req, res) => {
  stopRequests.add(req.params.logId);
  setTimeout(() => stopRequests.delete(req.params.logId), 6 * 60 * 60 * 1000);
  res.json({ success: true });
});

// Send bulk message with SSE progress
router.post('/bulk', authMiddleware, async (req, res) => {
  const { message, contactIds, groupIds, messageType, templateName, templateLanguage, headerFormat } = req.body;
  let mediaId = req.body.mediaId;

  console.log('📤 Bulk send request:', { messageType, templateName, mediaId, contactIds: contactIds?.length, groupIds: groupIds?.length });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders();

  const send = (data) => {
    try { res.write(`data: ${JSON.stringify(data)}\n\n`); } catch(e) {}
  };

  try {
    const r = await resolveRecipients(contactIds, groupIds);
    const contacts = [...r.sendable, ...r.invalid];
    let hdr = {};
    try { hdr = await resolveMedia({ messageType, templateName, mediaId, headerFormat }); }
    catch (e) { send({ type: 'error', message: 'Medya yüklenemedi: ' + (e.response?.data?.error?.message || e.message) }); return res.end(); }

    if (!contacts.length) {
      send({ type: 'error', message: r.optedOut.length ? 'Seçilen kişilerin hepsi listeden çıkmış' : 'Kişi bulunamadı' });
      return res.end();
    }

    const log = await MessageLog.create({
      type: messageType === 'template' ? 'template' : 'bulk',
      message, templateName,
      totalContacts: contacts.length,
      contacts: contacts.map(c => c._id),
      status: 'processing'
    });

    send({ type: 'start', total: contacts.length, logId: log._id, skippedOptOut: r.optedOut.length });

    let sent = 0, failed = 0, stopped = false;

    for (let i = 0; i < contacts.length; i++) {
      if (stopRequests.has(String(log._id))) { stopped = true; break; }
      const contact = contacts[i];
      const n = normalizePhone(contact.phone);
      const phone = n.phone;

      try {
        if (!n.valid) throw new Error('Geçersiz numara: ' + n.reason);
        const waId = await sendToWhatsApp(buildPayload(phone, { messageType, message, templateName, templateLanguage, mediaId: hdr.mediaId, headerFormat: hdr.headerFormat }));
        await MessageStatus.create({ waMessageId: waId, log: log._id, contact: contact._id, name: contact.name, phone });
        console.log(`✅ Accepted for ${phone} (${waId})`);
        sent++;
        send({ type: 'progress', current: i + 1, total: contacts.length, sent, failed, contact: contact.name, status: 'success' });
      } catch (e) {
        const errMsg = e.response?.data?.error?.message || e.message;
        console.error(`❌ Failed to ${phone}:`, errMsg);
        failed++;
        try { await MessageStatus.create({ log: log._id, contact: contact._id, name: contact.name, phone, status: 'failed', error: errMsg }); } catch (_) {}
        send({ type: 'progress', current: i + 1, total: contacts.length, sent, failed, contact: contact.name, status: 'failed', error: errMsg });
      }

      if (i < contacts.length - 1 && n.valid) {
        const delay = Math.floor(Math.random() * 10000) + 15000;
        send({ type: 'waiting', delay: Math.round(delay / 1000) });
        // bekleme sırasında durdurma isteğini 1 sn aralıkla kontrol et
        const until = Date.now() + delay;
        while (Date.now() < until && !stopRequests.has(String(log._id))) await new Promise(r2 => setTimeout(r2, 1000));
      }
    }

    log.status = stopped ? 'stopped' : 'completed';
    log.sentCount = sent;
    log.failedCount = failed;
    await log.save();
    stopRequests.delete(String(log._id));

    send({ type: stopped ? 'stopped' : 'complete', sent, failed, total: contacts.length });
    res.end();
  } catch (e) {
    console.error('Bulk send error:', e);
    send({ type: 'error', message: e.message });
    res.end();
  }
});

module.exports = router;
