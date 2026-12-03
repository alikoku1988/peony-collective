const express = require('express');
const router = express.Router();
const Contact = require('../models/Contact');
const IncomingMessage = require('../models/IncomingMessage');
const MessageStatus = require('../models/MessageStatus');
const push = require('../utils/push');
const axios = require('axios');
const IncomingMedia = require('../models/IncomingMedia');

// Medyayı Meta'dan indirip veritabanına kaydet (link kısa ömürlü)
async function downloadMedia(msgDoc, mediaId, mime, filename) {
  try {
    const H = { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` };
    const meta = await axios.get(`https://graph.facebook.com/v18.0/${mediaId}`, { headers: H });
    const file = await axios.get(meta.data.url, { headers: H, responseType: 'arraybuffer', maxContentLength: 15 * 1024 * 1024 });
    await IncomingMedia.create({ message: msgDoc._id, mediaId, mime: meta.data.mime_type || mime, filename, size: file.data.length, data: Buffer.from(file.data) });
    await IncomingMessage.updateOne({ _id: msgDoc._id }, { hasMedia: true, mediaMime: meta.data.mime_type || mime });
  } catch (e) { console.error('Media download error:', e.response?.data?.error?.message || e.message); }
}

const OPTOUT = ['dur', 'durdur', 'iptal', 'stop', 'unsubscribe', 'çık', 'çıkar', 'listeden çıkar', 'abonelikten çık', 'istemiyorum', 'mesaj istemiyorum'];
const ORDER = { accepted: 0, sent: 1, delivered: 2, read: 3 };

// Verify webhook
router.get('/', (req, res) => {
  const { 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge } = req.query;
  if (mode === 'subscribe' && token === process.env.VERIFY_TOKEN) {
    console.log('✅ Webhook verified');
    return res.status(200).send(challenge);
  }
  res.status(403).send('Forbidden');
});

// Receive messages
router.post('/', async (req, res) => {
  try {
    const body = req.body;
    if (body.object === 'whatsapp_business_account') {
      for (const entry of (body.entry || [])) {
        for (const change of (entry.changes || [])) {
          const value = change.value;
          const messages = value?.messages;
          const contacts = value?.contacts;

          // Teslimat durumları (sent / delivered / read / failed)
          for (const st of (value?.statuses || [])) {
            try {
              const doc = await MessageStatus.findOne({ waMessageId: st.id });
              if (!doc) continue;
              if (st.status === 'failed') {
                doc.status = 'failed';
                doc.error = st.errors?.[0] ? `${st.errors[0].code}: ${st.errors[0].title || st.errors[0].message || ''}` : 'Teslim edilemedi';
              } else if (ORDER[st.status] !== undefined && (doc.status === 'failed' || ORDER[st.status] > ORDER[doc.status])) {
                doc.status = st.status;
                if (doc.status !== 'failed') doc.error = undefined;
              }
              doc.updatedAt = new Date();
              await doc.save();
            } catch (e) { console.error('Status update error:', e.message); }
          }

          if (messages) {
            for (const msg of messages) {
              const from = msg.from;
              const waMessageId = msg.id;
              const type = msg.type;

              // Get contact name
              let name = 'Bilinmeyen';
              if (contacts && contacts.length) {
                name = contacts[0]?.profile?.name || 'Bilinmeyen';
              }
              // Try to find in DB
              try {
                const dbContact = await Contact.findOne({ phone: from });
                if (dbContact) name = dbContact.name;
              } catch(e) {}

              // Get message text
              let messageText = '';
              if (type === 'text') messageText = msg.text?.body || '';
              else if (type === 'image') messageText = '📷 Fotoğraf';
              else if (type === 'video') messageText = '🎥 Video';
              else if (type === 'audio') messageText = '🎤 Ses mesajı';
              else if (type === 'document') messageText = '📄 Dosya';
              else if (type === 'button') messageText = '🔘 ' + (msg.button?.text || 'Düğme');
              else if (type === 'interactive') messageText = '🔘 ' + (msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title || 'Seçim');
              else if (type === 'reaction') messageText = msg.reaction?.emoji ? `${msg.reaction.emoji} (mesajınıza tepki verdi)` : '↩️ (tepkisini geri aldı)';
              else if (type === 'location') messageText = '📍 Konum';
              else if (type === 'sticker') messageText = '🎨 Sticker';
              else messageText = `[${type}]`;

              const mObj = ['image', 'video', 'audio', 'document', 'sticker'].includes(type) ? msg[type] : null;
              const caption = mObj?.caption || '';
              if (caption) messageText += ': ' + caption;

              // Abonelikten çıkma (opt-out) anahtar kelimeleri
              if (type === 'text') {
                const norm = (msg.text?.body || '').toLocaleLowerCase('tr').replace(/[^\p{L}\p{N} ]/gu, '').trim();
                if (OPTOUT.includes(norm)) {
                  try {
                    const r = await Contact.findOneAndUpdate({ phone: from }, { optedOut: true, optedOutAt: new Date() });
                    if (r) messageText += ' 🚫 (listeden çıkarıldı)';
                    console.log(`🚫 Opt-out: ${from}`);
                  } catch(e) {}
                }
              }

              // Tepki (emoji): ilgili giden mesajın altına işle
              if (type === 'reaction' && msg.reaction?.message_id) {
                try { await MessageStatus.updateOne({ waMessageId: msg.reaction.message_id }, { reaction: msg.reaction.emoji || null }); } catch (e) {}
              }

              // Save to DB (avoid duplicates)
              const existing = await IncomingMessage.findOne({ waMessageId });
              if (!existing) {
                const created = await IncomingMessage.create({ from, name, message: messageText, type, waMessageId, isRead: type === 'reaction', mediaId: mObj?.id, mediaMime: mObj?.mime_type, mediaName: mObj?.filename, caption });
                if (mObj?.id) downloadMedia(created, mObj.id, mObj.mime_type, mObj.filename);
                console.log(`📩 New message from ${name} (${from}): ${messageText}`);
                push.sendToAll({ title: `💬 ${name}`, body: messageText.slice(0, 120), url: '/#incoming', tag: 'peony-incoming' }).catch(e => console.error('Push send error:', e.message));
              }
            }
          }
        }
      }
    }
    res.status(200).send('OK');
  } catch(e) {
    console.error('Webhook error:', e);
    res.status(200).send('OK');
  }
});

module.exports = router;
