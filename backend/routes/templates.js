const express = require('express');
const axios = require('axios');
const multer = require('multer');
const authMiddleware = require('../middleware/auth');
const TemplateMedia = require('../models/TemplateMedia');
const router = express.Router();

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 16 * 1024 * 1024 } });
const GRAPH = 'https://graph.facebook.com/v22.0';
const auth = () => ({ Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` });
const metaError = (e) => e.response?.data?.error?.error_user_msg || e.response?.data?.error?.message || e.message;

// Şablonları listele (durum + red sebebi dahil)
router.get('/', authMiddleware, async (req, res) => {
  try {
    const response = await axios.get(`${GRAPH}/${process.env.WABA_ID}/message_templates`, {
      headers: auth(),
      params: { fields: 'name,status,category,language,components,rejected_reason', limit: 100 }
    });
    res.json(response.data);
  } catch (e) {
    res.status(500).json({ error: 'Template listesi alınamadı', detail: e.response?.data });
  }
});

// Başlık için örnek medya yükle (Meta resumable upload) -> header_handle
router.post('/upload-sample', authMiddleware, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Dosya bulunamadı' });
    if (!['image/jpeg','image/png','video/mp4','application/pdf'].includes(req.file.mimetype)) return res.status(400).json({ error: 'Dosya türü desteklenmiyor. Görsel: JPG/PNG, video: MP4, belge: PDF. GIF kabul edilmez, MP4\'e çevirin.' });
    const appId = process.env.APP_ID || '919964504401100';
    const session = await axios.post(`${GRAPH}/${appId}/uploads`, null, {
      headers: { Authorization: `OAuth ${process.env.WHATSAPP_TOKEN}` },
      params: { file_length: req.file.size, file_type: req.file.mimetype, file_name: req.file.originalname }
    });
    const up = await axios.post(`${GRAPH}/${session.data.id}`, req.file.buffer, {
      headers: { Authorization: `OAuth ${process.env.WHATSAPP_TOKEN}`, file_offset: '0', 'Content-Type': 'application/octet-stream' },
      maxBodyLength: Infinity
    });
    // Aynı dosyayı panelde sakla: şablona bağlanınca gönderimlerde otomatik kullanılır
    if (req.file.size <= 15 * 1024 * 1024) {
      await TemplateMedia.create({ handle: up.data.h, mime: req.file.mimetype, filename: req.file.originalname, size: req.file.size, data: req.file.buffer });
    }
    res.json({ handle: up.data.h });
  } catch (e) {
    res.status(400).json({ error: 'Örnek medya yüklenemedi: ' + metaError(e) });
  }
});

// Yeni şablon oluştur (Meta onayına gönderir)
router.post('/', authMiddleware, async (req, res) => {
  try {
    const { carousel, name, category, language, headerType, headerText, headerHandle, bodyText, bodyExamples, footer, buttons } = req.body;
    if (!/^[a-z0-9_]{1,512}$/.test(name || '')) return res.status(400).json({ error: 'Şablon adı yalnızca küçük harf, rakam ve alt çizgi içerebilir (boşluk/Türkçe karakter yok)' });
    if (!bodyText || !bodyText.trim()) return res.status(400).json({ error: 'Mesaj metni gerekli' });
    if (!['MARKETING', 'UTILITY'].includes(category)) return res.status(400).json({ error: 'Kategori geçersiz' });

    const components = [];
    if (headerType === 'TEXT') {
      if (!headerText) return res.status(400).json({ error: 'Başlık metni gerekli' });
      components.push({ type: 'HEADER', format: 'TEXT', text: headerText });
    } else if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(headerType)) {
      if (!headerHandle) return res.status(400).json({ error: 'Başlık için örnek dosya yükleyin' });
      components.push({ type: 'HEADER', format: headerType, example: { header_handle: [headerHandle] } });
    }

    const vars = (bodyText.match(/\{\{\d+\}\}/g) || []);
    const body = { type: 'BODY', text: bodyText };
    if (vars.length) {
      const ex = (bodyExamples || []).filter(Boolean);
      if (ex.length < new Set(vars).size) return res.status(400).json({ error: `Metinde ${new Set(vars).size} değişken var, her biri için örnek değer girin` });
      body.example = { body_text: [ex.slice(0, new Set(vars).size)] };
    }
    components.push(body);
    const cardList = carousel && Array.isArray(carousel.cards) ? carousel.cards : null;
    if (cardList) {
      if (category !== 'MARKETING') return res.status(400).json({ error: 'Carousel yalnızca Pazarlama kategorisinde açılabilir' });
      if (cardList.length < 2 || cardList.length > 10) return res.status(400).json({ error: 'Carousel için 2 ile 10 arasında kart gerekli' });
      if (cardList.some(c => !c.handle)) return res.status(400).json({ error: 'Her kart için görsel/video yükleyin' });
      if (cardList.some(c => !c.body || !c.body.trim())) return res.status(400).json({ error: 'Her kart için kısa bir metin yazın' });
      const bt = cardList[0].btnType;
      if (!['URL', 'QUICK_REPLY'].includes(bt)) return res.status(400).json({ error: 'Kart düğmesi türü geçersiz' });
      if (cardList.some(c => !c.btnText || (bt === 'URL' && !/^https?:\/\//.test(c.btnValue || '')))) return res.status(400).json({ error: 'Her kart için düğme yazısı ve (link ise) https:// ile başlayan URL girin' });
      components.push({ type: 'CAROUSEL', cards: cardList.map(c => {
        const fmt = (c.mime || '').startsWith('video/') ? 'VIDEO' : 'IMAGE';
        return { components: [
          { type: 'HEADER', format: fmt, example: { header_handle: [c.handle] } },
          { type: 'BODY', text: c.body.trim() },
          { type: 'BUTTONS', buttons: [bt === 'URL' ? { type: 'URL', text: c.btnText, url: c.btnValue } : { type: 'QUICK_REPLY', text: c.btnText }] }
        ] };
      }) });
    } else if (footer) components.push({ type: 'FOOTER', text: footer });

    const btns = cardList ? [] : (buttons || []).filter(b => b.text).map(b => {
      if (b.type === 'URL') return { type: 'URL', text: b.text, url: b.value };
      if (b.type === 'PHONE_NUMBER') return { type: 'PHONE_NUMBER', text: b.text, phone_number: (b.value || '').replace(/\D/g, '') };
      return { type: 'QUICK_REPLY', text: b.text };
    });
    if (btns.length) components.push({ type: 'BUTTONS', buttons: btns });

    const r = await axios.post(`${GRAPH}/${process.env.WABA_ID}/message_templates`,
      { name, category, language: language || 'tr', components }, { headers: auth() });
    if (headerHandle) {
      await TemplateMedia.deleteMany({ templateName: name });
      await TemplateMedia.updateOne({ handle: headerHandle }, { $set: { templateName: name }, $unset: { handle: 1 } });
    }
    if (cardList) {
      await TemplateMedia.deleteMany({ templateName: new RegExp('^' + name + '#card\\d+$') });
      for (let i = 0; i < cardList.length; i++) {
        await TemplateMedia.updateOne({ handle: cardList[i].handle }, { $set: { templateName: `${name}#card${i}`, meta: { qr: cardList[0].btnType === 'QUICK_REPLY' ? [0] : [] } }, $unset: { handle: 1 } });
      }
    }
    res.json({ success: true, id: r.data.id, status: r.data.status });
  } catch (e) {
    res.status(400).json({ error: metaError(e) });
  }
});

// Şablon için saklı medya var mı?
router.get('/:name/media', authMiddleware, async (req, res) => {
  try {
    const m = await TemplateMedia.findOne({ templateName: req.params.name }, 'filename mime size').sort({ createdAt: -1 });
    res.json(m ? { stored: true, filename: m.filename, mime: m.mime, size: m.size } : { stored: false });
  } catch (e) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

// Şablon sil
router.delete('/:name', authMiddleware, async (req, res) => {
  try {
    await TemplateMedia.deleteMany({ templateName: req.params.name });
    await TemplateMedia.deleteMany({ templateName: new RegExp('^' + req.params.name.replace(/[^a-z0-9_]/gi, '') + '#card\\d+$') });
    await axios.delete(`${GRAPH}/${process.env.WABA_ID}/message_templates`, { headers: auth(), params: { name: req.params.name } });
    res.json({ success: true });
  } catch (e) {
    res.status(400).json({ error: metaError(e) });
  }
});

module.exports = router;
