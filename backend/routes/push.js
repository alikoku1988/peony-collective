const express = require('express');
const PushSubscription = require('../models/PushSubscription');
const push = require('../utils/push');
const authMiddleware = require('../middleware/auth');
const router = express.Router();

router.get('/public-key', authMiddleware, (req, res) => res.json({ key: push.publicKey }));

router.post('/subscribe', authMiddleware, async (req, res) => {
  try {
    const { endpoint, keys } = req.body.subscription || {};
    if (!endpoint || !keys?.p256dh || !keys?.auth) return res.status(400).json({ error: 'Geçersiz abonelik' });
    await PushSubscription.findOneAndUpdate({ endpoint }, { endpoint, keys, userId: req.user.id, userAgent: req.headers['user-agent'] || '' }, { upsert: true });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

router.post('/unsubscribe', authMiddleware, async (req, res) => {
  try {
    if (req.body.endpoint) await PushSubscription.deleteOne({ endpoint: req.body.endpoint });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

router.post('/test', authMiddleware, async (req, res) => {
  try {
    const sent = await push.sendToAll({ title: 'Peony Collective', body: 'Test bildirimi: push çalışıyor 🌸', url: '/#incoming', tag: 'peony-test' });
    res.json({ sent });
  } catch (e) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

module.exports = router;
