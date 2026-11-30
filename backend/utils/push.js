// Web Push (telefon/tarayıcı kapalıyken bildirim). VAPID anahtarları JWT_SECRET'tan türetilir:
// ek ortam değişkeni gerekmez. İstenirse VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY ile geçersiz kılınabilir.
const crypto = require('crypto');
const webpush = require('web-push');
const PushSubscription = require('../models/PushSubscription');

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function deriveKeys() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  }
  const secret = process.env.JWT_SECRET || 'peony-dev-secret';
  const ecdh = crypto.createECDH('prime256v1');
  let counter = 0, priv;
  for (;;) {                                   // geçerli bir P-256 özel anahtarı bulunana kadar
    priv = crypto.createHmac('sha256', secret).update('peony-vapid-v1:' + counter++).digest();
    try { ecdh.setPrivateKey(priv); break; } catch (e) { /* geçersiz skaler, tekrar dene */ }
  }
  return { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(priv) };
}

const keys = deriveKeys();
webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:info@peonycollective.com', keys.publicKey, keys.privateKey);

async function sendToAll(payload) {
  const subs = await PushSubscription.find();
  const body = JSON.stringify(payload);
  let sent = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, body, { TTL: 3600, urgency: 'high' });
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) await PushSubscription.deleteOne({ _id: s._id });
      else console.error('Push error:', e.statusCode || e.message);
    }
  }));
  return sent;
}

module.exports = { publicKey: keys.publicKey, sendToAll };
