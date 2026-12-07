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
const Setting = require('../models/Setting');
const IncomingMessage = require('../models/IncomingMessage');
const { explain, codeOf } = require('../utils/waErrors');

const MAX_STORE = 15 * 1024 * 1024;
const fmtFromMime = (mime = '') => mime.startsWith('video/') ? 'video' : mime === 'application/pdf' ? 'document' : 'image';

async function uploadToWhatsApp(buffer, mime, filename) {
  const form = new FormData();
  form.append('file', buffer, { filename, contentType: mime });
  form.append('messaging_product', 'whatsapp');
  form.append('type', mime);
  const r = await axios.post(`https://graph.facebook.com/v22.0/${process.env.PHONE_NUMBER_ID}/media`, form, {
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, ...form.getHeaders() }, maxBodyLength: Infinity
  });
  return r.data.id;
}

// Medya kimliği verilmediyse şablon için saklanan dosyayı yükleyip yeni kimlik üret
async function resolveMedia({ messageType, templateName, mediaId, headerFormat }) {
  if (messageType !== 'template') return {};
  if (mediaId) return { mediaId, headerFormat: (headerFormat || 'IMAGE').toLowerCase() };
  // Carousel şablonu: kart görsellerini yükle
  const cardDocs = await TemplateMedia.find({ templateName: new RegExp('^' + templateName.replace(/[^a-z0-9_]/gi, '') + '#card\\d+$') });
  if (cardDocs.length) {
    cardDocs.sort((a, b) => parseInt(a.templateName.split('#card')[1]) - parseInt(b.templateName.split('#card')[1]));
    const cards = [];
    for (const d of cardDocs) {
      const id = await uploadToWhatsApp(d.data, d.mime, d.filename || 'card');
      cards.push({ id, format: fmtFromMime(d.mime), qr: (d.meta && d.meta.qr) || [] });
    }
    return { cards };
  }
  const stored = await TemplateMedia.findOne({ templateName }).sort({ createdAt: -1 });
  if (!stored) return {};
  const id = await uploadToWhatsApp(stored.data, stored.mime, stored.filename || 'media');
  return { mediaId: id, headerFormat: fmtFromMime(stored.mime) };
}

function buildPayload(phone, { messageType, message, templateName, templateLanguage, mediaId, headerFormat, cards }) {
  if (messageType === 'template' && cards && cards.length) {
    return {
      messaging_product: 'whatsapp', to: phone, type: 'template',
      template: {
        name: templateName, language: { code: templateLanguage || 'tr' },
        components: [{ type: 'carousel', cards: cards.map((c, i) => ({
          card_index: i,
          components: [
            { type: 'header', parameters: [{ type: c.format, [c.format]: { id: c.id } }] },
            ...(c.qr || []).map(bi => ({ type: 'button', sub_type: 'quick_reply', index: String(bi), parameters: [{ type: 'payload', payload: `card${i}_btn${bi}` }] }))
          ]
        })) }]
      }
    };
  }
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
    `https://graph.facebook.com/v22.0/${process.env.PHONE_NUMBER_ID}/messages`,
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
    const items = await MessageStatus.find({ log: req.params.id }).sort({ createdAt: 1 }).lean();
    res.json(items.map(i => ({ ...i, errorTr: explain(i.error) })));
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
    for (const a of agg) { const l = byId[String(a._id.log)]; if (l) { l.delivery[a._id.status] = a.n; l.processed = (l.processed || 0) + a.n; } }
    res.json(logs.map(l => ({ ...l, processed: l.processed || 0, remaining: Math.max((l.totalContacts || 0) - (l.processed || 0), 0), active: activeJobs.has(String(l._id)) })));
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
const DAY = 24 * 3600 * 1000;
async function recentAndRisky() {
  const since = new Date(Date.now() - 7 * DAY);
  const recent = new Set((await MessageStatus.distinct('contact', { log: { $ne: null }, status: { $ne: 'failed' }, createdAt: { $gte: since } })).map(String));
  const bad = await MessageStatus.aggregate([
    { $match: { status: 'failed', error: { $regex: '^(131049|131050)' }, contact: { $ne: null }, createdAt: { $gte: new Date(Date.now() - 90 * DAY) } } },
    { $group: { _id: '$contact', n: { $sum: 1 }, optout: { $max: { $cond: [{ $regexMatch: { input: '$error', regex: '^131050' } }, 1, 0] } } } }
  ]);
  const risky = new Set(bad.filter(b => b.n >= 2 || b.optout).map(b => String(b._id)));
  return { recent, risky };
}
async function resolveRecipients(contactIds, groupIds, opts = {}) {
  let contacts = [];
  if (contactIds && contactIds.length) contacts.push(...await Contact.find({ _id: { $in: contactIds } }));
  if (groupIds && groupIds.length) {
    const groups = await Group.find({ _id: { $in: groupIds } }).populate('contacts');
    for (const g of groups) contacts.push(...g.contacts);
  }
  const seen = new Set();
  contacts = contacts.filter(c => { const k = c._id.toString(); if (seen.has(k)) return false; seen.add(k); return true; });
  const { skipRecent = true, skipRisky = true } = opts;
  const { recent, risky } = await recentAndRisky();
  const optedOut = contacts.filter(c => c.optedOut);
  const active = contacts.filter(c => !c.optedOut);
  const invalid = active.filter(c => !normalizePhone(c.phone).valid);
  let sendable = active.filter(c => normalizePhone(c.phone).valid);
  const riskyList = sendable.filter(c => risky.has(String(c._id)));
  sendable = skipRisky ? sendable.filter(c => !risky.has(String(c._id))) : sendable;
  const recentList = sendable.filter(c => recent.has(String(c._id)));
  sendable = skipRecent ? sendable.filter(c => !recent.has(String(c._id))) : sendable;
  return { all: contacts, optedOut, invalid, sendable, recent: recentList, risky: riskyList, skipRecent, skipRisky };
}

// Gönderim öncesi özet
router.post('/preview', authMiddleware, async (req, res) => {
  try {
    const r = await resolveRecipients(req.body.contactIds, req.body.groupIds, { skipRecent: req.body.skipRecent !== false, skipRisky: req.body.skipRisky !== false });
    const st = await Setting.getAll();
    const sentToday = await sentTodayCount();
    const avgDelay = 20; // sn (15-25 arası rastgele)
    res.json({
      total: r.all.length, sendable: r.sendable.length,
      recent: r.recent.length, risky: r.risky.length, skipRecent: r.skipRecent, skipRisky: r.skipRisky,
      dailyLimit: st.dailyLimit, sentToday, remainingToday: Math.max(st.dailyLimit - sentToday, 0),
      windowEnabled: st.windowEnabled, windowStart: st.windowStart, windowEnd: st.windowEnd, windowOpen: inWindow(st),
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

// ---- Arka planda çalışan, kesilirse kaldığı yerden devam edebilen toplu gönderim ----
const activeJobs = new Map();   // logId -> { emit }
const SOFT_ERR = /131049|131026|130472|131050/;   // alıcıya bağlı, beklenen hatalar

// İstanbul saati (UTC+3, yaz/kış saati yok)
const istHour = () => (new Date().getUTCHours() + 3) % 24;
const istDayStart = () => { const t = new Date(Date.now() + 3 * 3600 * 1000); t.setUTCHours(0, 0, 0, 0); return new Date(t.getTime() - 3 * 3600 * 1000); };
const inWindow = (st) => !st.windowEnabled || (istHour() >= st.windowStart && istHour() < st.windowEnd);
const sentTodayCount = () => MessageStatus.countDocuments({ log: { $ne: null }, createdAt: { $gte: istDayStart() } });
async function canSendNow() {
  const st = await Setting.getAll();
  if (!inWindow(st)) return { ok: false, reason: `Gönderim saatleri dışında (${st.windowStart}:00-${st.windowEnd}:00). Pencere açılınca otomatik devam edecek.` };
  if (await sentTodayCount() >= st.dailyLimit) return { ok: false, reason: `Günlük limite ulaşıldı (${st.dailyLimit} kişi). Yarın otomatik devam edecek.` };
  return { ok: true };
}

async function runJob(logId, emit = () => {}, { force = false } = {}) {
  const id = String(logId);
  if (activeJobs.has(id)) return;
  activeJobs.set(id, true);
  try {
    const log = await MessageLog.findById(logId);
    if (!log || !log.job) return;
    const job = log.job;
    const prev = await MessageStatus.find({ log: logId }, 'contact status');
    const done = new Set(prev.map(p => String(p.contact)));
    let sent = prev.filter(p => p.status !== 'failed').length;
    let failed = prev.filter(p => p.status === 'failed').length;
    const order = new Map(log.contacts.map((c, i) => [String(c), i]));
    const contacts = (await Contact.find({ _id: { $in: log.contacts } }))
      .filter(c => !done.has(String(c._id)) && !c.optedOut)
      .sort((x, y) => order.get(String(x._id)) - order.get(String(y._id)));

    log.status = 'processing'; await log.save();
    emit({ type: 'start', total: log.totalContacts, logId: log._id, resumed: prev.length });

    let stopped = false, hardFails = 0, halted = false, pausedReason = null;
    for (let i = 0; i < contacts.length; i++) {
      if (stopRequests.has(id)) { stopped = true; break; }
      if (!force) { const c = await canSendNow(); if (!c.ok) { pausedReason = c.reason; break; } }
      const contact = contacts[i];
      const n = normalizePhone(contact.phone);
      const phone = n.phone;
      try {
        if (!n.valid) throw new Error('Geçersiz numara: ' + n.reason);
        const waId = await sendToWhatsApp(buildPayload(phone, job));
        await MessageStatus.create({ waMessageId: waId, log: logId, contact: contact._id, name: contact.name, phone });
        sent++; hardFails = 0;
        emit({ type: 'progress', current: prev.length + i + 1, total: log.totalContacts, sent, failed, contact: contact.name, status: 'success' });
      } catch (e) {
        const errMsg = e.response?.data?.error?.message || e.message;
        const code = e.response?.data?.error?.code;
        console.error(`❌ Failed to ${phone}:`, errMsg);
        failed++;
        try { await MessageStatus.create({ log: logId, contact: contact._id, name: contact.name, phone, status: 'failed', error: (code ? code + ': ' : '') + errMsg }); } catch (_) {}
        emit({ type: 'progress', current: prev.length + i + 1, total: log.totalContacts, sent, failed, contact: contact.name, status: 'failed', error: errMsg });
        if (n.valid && !SOFT_ERR.test(String(code) + errMsg)) hardFails++; else hardFails = 0;
        if (hardFails >= 4) { halted = true; break; }   // ortak bir sorun (token, şablon, medya) varsa boşuna denemeye devam etme
      }
      await MessageLog.updateOne({ _id: logId }, { sentCount: sent, failedCount: failed });
      if (i < contacts.length - 1 && n.valid) {
        const delay = Math.floor(Math.random() * 10000) + 15000;
        emit({ type: 'waiting', delay: Math.round(delay / 1000) });
        const until = Date.now() + delay;
        while (Date.now() < until && !stopRequests.has(id)) await new Promise(r2 => setTimeout(r2, 1000));
      }
    }
    const final = stopped ? 'stopped' : halted ? 'interrupted' : pausedReason ? 'paused' : 'completed';
    await MessageLog.updateOne({ _id: logId }, { status: final, sentCount: sent, failedCount: failed, pausedReason: pausedReason || null });
    stopRequests.delete(id);
    if (pausedReason) { emit({ type: 'paused', sent, failed, total: log.totalContacts, message: pausedReason }); return; }
    emit({ type: stopped ? 'stopped' : halted ? 'error' : 'complete', sent, failed, total: log.totalContacts, message: halted ? 'Art arda hata alındığı için gönderim durduruldu (şablon/medya/token kontrol edin)' : undefined });
  } catch (e) {
    console.error('Job error:', e);
    emit({ type: 'error', message: e.message });
  } finally { activeJobs.delete(id); }
}

// Render ücretsiz katmanı uykuya dalmasın diye iş sürerken kendimize istek at
setInterval(() => {
  if (!process.env.RENDER_EXTERNAL_URL) return;
  MessageLog.exists({ status: 'paused' }).then(p => { if (activeJobs.size || p) axios.get(process.env.RENDER_EXTERNAL_URL + '/health').catch(() => {}); }).catch(() => {});
}, 8 * 60 * 1000);

// Beklemedeki (saat/limit nedeniyle duran) gönderimleri uygun olunca sürdür — her dakika cron çağırır
router.resumePaused = async () => {
  try {
    const paused = await MessageLog.find({ status: 'paused' });
    if (!paused.length) return;
    const c = await canSendNow();
    if (!c.ok) return;
    for (const l of paused) if (!activeJobs.has(String(l._id))) runJob(l._id);
  } catch (e) { console.error('resumePaused error:', e.message); }
};

// Sunucu açılışında: işi olan yarım gönderimleri sürdür, işi olmayan (eski) kayıtları "kesildi" yap
router.resumeJobs = async () => {
  try {
    const stuck = await MessageLog.find({ status: 'processing' });
    for (const l of stuck) {
      if (l.job) { console.log('▶️ Gönderim sürdürülüyor:', l._id); runJob(l._id); }
      else await MessageLog.updateOne({ _id: l._id }, { status: 'interrupted' });
    }
  } catch (e) { console.error('resumeJobs error:', e.message); }
};

// Send bulk message with SSE progress (iş sunucuda sürer; tarayıcı kapansa da devam eder)
router.post('/bulk', authMiddleware, async (req, res) => {
  const { message, contactIds, groupIds, messageType, templateName, templateLanguage, headerFormat } = req.body;
  console.log('📤 Bulk send request:', { messageType, templateName, contactIds: contactIds?.length, groupIds: groupIds?.length });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  let open = true; res.on('close', () => { open = false; });
  const send = (data) => { if (!open) return; try { res.write(`data: ${JSON.stringify(data)}\n\n`); } catch (e) {} };

  try {
    const r = await resolveRecipients(contactIds, groupIds, { skipRecent: req.body.skipRecent !== false, skipRisky: req.body.skipRisky !== false });
    const contacts = [...r.sendable, ...r.invalid];
    let hdr = {};
    try { hdr = await resolveMedia({ messageType, templateName, mediaId: req.body.mediaId, headerFormat }); }
    catch (e) { send({ type: 'error', message: 'Medya yüklenemedi: ' + (e.response?.data?.error?.message || e.message) }); return res.end(); }
    if (!contacts.length) {
      send({ type: 'error', message: r.optedOut.length ? 'Seçilen kişilerin hepsi listeden çıkmış' : 'Kişi bulunamadı' });
      return res.end();
    }
    const log = await MessageLog.create({
      type: messageType === 'template' ? 'template' : 'bulk', message, templateName,
      totalContacts: contacts.length, contacts: contacts.map(c => c._id), status: 'processing',
      job: { messageType, message, templateName, templateLanguage, mediaId: hdr.mediaId, headerFormat: hdr.headerFormat, cards: hdr.cards }
    });
    runJob(log._id, ev => send(ev.type === 'start' ? { ...ev, skippedOptOut: r.optedOut.length } : ev)).then(() => { try { res.end(); } catch (e) {} });
  } catch (e) {
    console.error('Bulk send error:', e);
    send({ type: 'error', message: e.message });
    res.end();
  }
});

// Yarım kalan / durdurulan gönderime devam et (yalnızca henüz işlem görmemiş kişilere)
router.post('/logs/:id/resume', authMiddleware, async (req, res) => {
  try {
    const log = await MessageLog.findById(req.params.id);
    if (!log) return res.status(404).json({ error: 'Kayıt bulunamadı' });
    if (activeJobs.has(String(log._id))) return res.status(400).json({ error: 'Gönderim zaten sürüyor' });
    if (!log.job) {   // eski kayıt: parametreleri yeniden kur
      const tmpl = log.type === 'template';
      let hdr = {};
      if (tmpl) { try { hdr = await resolveMedia({ messageType: 'template', templateName: log.templateName }); } catch (e) { return res.status(400).json({ error: 'Medya yüklenemedi: ' + (e.response?.data?.error?.message || e.message) }); } }
      log.job = { messageType: tmpl ? 'template' : 'text', message: log.message, templateName: log.templateName, templateLanguage: req.body.templateLanguage || 'tr', mediaId: hdr.mediaId, headerFormat: hdr.headerFormat, cards: hdr.cards };
      log.markModified('job');
    } else if (log.job.messageType === 'template' && !log.job.mediaId) {
      // medya kimliği süresi dolmuş olabilir: saklı dosyadan yenile
      try { const hdr = await resolveMedia({ messageType: 'template', templateName: log.templateName }); if (hdr.mediaId) { log.job = { ...log.job, ...hdr }; log.markModified('job'); } } catch (e) {}
    }
    stopRequests.delete(String(log._id));
    log.status = 'processing'; await log.save();
    const done = await MessageStatus.countDocuments({ log: log._id });
    runJob(log._id, () => {}, { force: true });
    res.json({ success: true, remaining: Math.max(log.totalContacts - done, 0) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});


// Gönderim raporu
router.get('/logs/:id/report', authMiddleware, async (req, res) => {
  try {
    const log = await MessageLog.findById(req.params.id).lean();
    if (!log) return res.status(404).json({ error: 'Kayıt bulunamadı' });
    const items = await MessageStatus.find({ log: log._id }).lean();
    const by = {}; const errs = {};
    items.forEach(i => { by[i.status] = (by[i.status] || 0) + 1; if (i.status === 'failed') { const k = codeOf(i.error); errs[k] = errs[k] || { code: k, count: 0, text: explain(i.error) || (i.error || '').slice(0, 120) }; errs[k].count++; } });
    const phones = items.map(i => i.phone);
    const replyFrom = await IncomingMessage.distinct('from', { from: { $in: phones }, createdAt: { $gte: log.createdAt }, type: { $ne: 'reaction' } });
    const accepted = items.length - (by.failed || 0);
    const read = by.read || 0, delivered = (by.delivered || 0) + read;
    res.json({
      template: log.templateName || log.message, createdAt: log.createdAt, status: log.status, pausedReason: log.pausedReason,
      total: log.totalContacts, processed: items.length, remaining: Math.max(log.totalContacts - items.length, 0),
      accepted, delivered, read, failed: by.failed || 0, replies: replyFrom.length,
      deliveredRate: accepted ? Math.round(delivered / accepted * 100) : 0, readRate: accepted ? Math.round(read / accepted * 100) : 0,
      errors: Object.values(errs).sort((a, b) => b.count - a.count)
    });
  } catch (e) { res.status(500).json({ error: 'Sunucu hatası' }); }
});

// Zamanlanmış gönderimi arka plan sistemine aktar
router.startScheduled = async (sch) => {
  const r = await resolveRecipients(sch.contacts.map(c => c._id || c), (sch.groups || []).map(g => g._id || g));
  const contacts = [...r.sendable, ...r.invalid];
  if (!contacts.length) return null;
  const hdr = await resolveMedia({ messageType: sch.messageType, templateName: sch.templateName }).catch(() => ({}));
  const log = await MessageLog.create({
    type: 'scheduled', message: sch.message, templateName: sch.templateName, totalContacts: contacts.length, contacts: contacts.map(c => c._id), status: 'processing',
    job: { messageType: sch.messageType, message: sch.message, templateName: sch.templateName, templateLanguage: sch.templateLanguage, mediaId: hdr.mediaId, headerFormat: hdr.headerFormat, cards: hdr.cards }
  });
  runJob(log._id);
  return log;
};

module.exports = router;
