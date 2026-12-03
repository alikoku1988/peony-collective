const express = require('express');
const Setting = require('../models/Setting');
const authMiddleware = require('../middleware/auth');
const router = express.Router();

router.get('/', authMiddleware, async (req, res) => res.json(await Setting.getAll()));
router.put('/', authMiddleware, async (req, res) => {
  const b = req.body, v = {};
  if (b.dailyLimit !== undefined) v.dailyLimit = Math.max(1, Math.min(100000, parseInt(b.dailyLimit) || 200));
  if (b.windowEnabled !== undefined) v.windowEnabled = !!b.windowEnabled;
  if (b.windowStart !== undefined) v.windowStart = Math.max(0, Math.min(23, parseInt(b.windowStart) || 0));
  if (b.windowEnd !== undefined) v.windowEnd = Math.max(1, Math.min(24, parseInt(b.windowEnd) || 24));
  res.json(await Setting.setAll(v));
});
module.exports = router;
