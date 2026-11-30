const express = require('express');
const multer = require('multer');
const { parse } = require('csv-parse/sync');
const Contact = require('../models/Contact');
const Group = require('../models/Group');
const authMiddleware = require('../middleware/auth');
const router = express.Router();

const upload = multer({ storage: multer.memoryStorage() });

const { normalizePhone } = require('../utils/phone');

function pick(record, keys) {
  for (const k of keys) if (record[k]) return record[k];
  return '';
}
function parseCsv(buffer) {
  let content = buffer.toString('utf-8').replace(/^\uFEFF/, '');
  return parse(content, { columns: true, skip_empty_lines: true, trim: true, relax_column_count: true });
}

// Get all contacts
router.get('/', authMiddleware, async (req, res) => {
  try {
    const { search, group, page = 1, limit = 50 } = req.query;
    const query = {};
    if (search) query.$or = [
      { name: { $regex: search, $options: 'i' } },
      { phone: { $regex: search, $options: 'i' } }
    ];
    if (group) query.groups = group;
    const total = await Contact.countDocuments(query);
    const contacts = await Contact.find(query)
      .populate('groups', 'name color')
      .skip((page - 1) * limit)
      .limit(parseInt(limit))
      .sort({ createdAt: -1 });
    res.json({ contacts, total, page: parseInt(page), pages: Math.ceil(total / limit) });
  } catch (e) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

// Create contact
router.post('/', authMiddleware, async (req, res) => {
  try {
    const n = normalizePhone(req.body.phone);
    if (!n.valid) return res.status(400).json({ error: 'Geçersiz numara: ' + n.reason });
    const data = { ...req.body, phone: n.phone };
    const contact = await Contact.create(data);
    res.json(contact);
  } catch (e) {
    if (e.code === 11000) return res.status(400).json({ error: 'Bu telefon numarası zaten kayıtlı' });
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

// Update contact
router.put('/:id', authMiddleware, async (req, res) => {
  try {
    const data = { ...req.body };
    if (data.phone) {
      const n = normalizePhone(data.phone);
      if (!n.valid) return res.status(400).json({ error: 'Geçersiz numara: ' + n.reason });
      data.phone = n.phone;
    }
    const contact = await Contact.findByIdAndUpdate(req.params.id, data, { new: true });
    res.json(contact);
  } catch (e) {
    if (e.code === 11000) return res.status(400).json({ error: 'Bu telefon numarası zaten kayıtlı' });
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

// ✅ Delete ALL contacts - must be BEFORE /:id route
router.delete('/delete-all', authMiddleware, async (req, res) => {
  try {
    const result = await Contact.deleteMany({});
    await Group.updateMany({}, { $set: { contacts: [] } });
    console.log(`🗑️ Deleted all ${result.deletedCount} contacts`);
    res.json({ deleted: result.deletedCount });
  } catch (e) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

// ✅ Clean phone numbers - must be BEFORE /:id route
router.post('/clean-phones', authMiddleware, async (req, res) => {
  try {
    const contacts = await Contact.find({}, 'phone');
    let updated = 0, merged = 0, invalid = 0;
    for (const c of contacts) {
      const n = normalizePhone(c.phone);
      if (!n.valid) { invalid++; continue; }
      if (n.phone !== c.phone) {
        const dup = await Contact.findOne({ phone: n.phone, _id: { $ne: c._id } });
        if (dup) { await Contact.findByIdAndDelete(c._id); merged++; continue; }
        await Contact.findByIdAndUpdate(c._id, { phone: n.phone });
        updated++;
      }
    }
    console.log(`✅ Clean: updated=${updated} merged=${merged} invalid=${invalid}`);
    res.json({ updated, merged, invalid, total: contacts.length });
  } catch (e) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

// Geçersiz numaralı kişiler (WhatsApp'a gönderilemez)
router.get('/invalid', authMiddleware, async (req, res) => {
  try {
    const all = await Contact.find({}, 'name phone');
    const bad = all.filter(c => !normalizePhone(c.phone).valid)
      .map(c => ({ _id: c._id, name: c.name, phone: c.phone, reason: normalizePhone(c.phone).reason }));
    res.json({ count: bad.length, contacts: bad.slice(0, 500) });
  } catch (e) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

// Delete single contact
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    await Contact.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

// CSV analiz (veritabanına yazmaz)
function analyze(records) {
  const rows = [], seen = new Set();
  let valid = 0, fixed = 0, dupInFile = 0;
  const invalid = [];
  records.forEach((r, i) => {
    const raw = pick(r, ['phone', 'Phone', 'telefon', 'Telefon', 'numara', 'Numara']);
    const name = pick(r, ['name', 'Name', 'isim', 'İsim', 'ad', 'Ad']) || 'İsimsiz';
    const email = pick(r, ['email', 'Email', 'e-posta']);
    const group = pick(r, ['group', 'Group', 'grup', 'Grup']);
    const n = normalizePhone(raw);
    if (!n.valid) { invalid.push({ line: i + 2, name, phone: raw, reason: n.reason }); return; }
    if (seen.has(n.phone)) { dupInFile++; return; }
    seen.add(n.phone);
    if (n.changed) fixed++;
    valid++;
    rows.push({ name, phone: n.phone, email, group, original: raw, changed: n.changed });
  });
  return { rows, valid, fixed, dupInFile, invalid };
}

router.post('/import/preview', authMiddleware, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Dosya bulunamadı' });
    const records = parseCsv(req.file.buffer);
    const a = analyze(records);
    const existing = await Contact.countDocuments({ phone: { $in: a.rows.map(r => r.phone) } });
    res.json({
      total: records.length, valid: a.valid, fixed: a.fixed, duplicatesInFile: a.dupInFile,
      alreadyInDb: existing, newContacts: a.valid - existing,
      invalidCount: a.invalid.length, invalid: a.invalid.slice(0, 200),
      sample: a.rows.slice(0, 8)
    });
  } catch (e) {
    res.status(400).json({ error: 'CSV okunamadı: ' + e.message });
  }
});

// CSV Import (geçersiz numaralar atlanır)
router.post('/import', authMiddleware, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Dosya bulunamadı' });
    const records = parseCsv(req.file.buffer);
    const a = analyze(records);
    let imported = 0, errors = [];
    const defaultGroup = (req.body.groupName || '').trim();
    const groupCache = {};
    const getGroup = async (name) => {
      if (!groupCache[name]) groupCache[name] = (await Group.findOne({ name })) || (await Group.create({ name }));
      return groupCache[name];
    };
    for (const r of a.rows) {
      try {
        const update = { phone: r.phone };
        if (r.email) update.email = r.email;
        const op = r.name === 'İsimsiz' ? { $set: update, $setOnInsert: { name: r.name } } : { $set: { ...update, name: r.name } };   // adı olmayan satır mevcut ismi ezmesin
        const c = await Contact.findOneAndUpdate({ phone: r.phone }, op, { upsert: true, new: true });
        const gName = r.group || defaultGroup;
        if (gName) {
          const g = await getGroup(gName);
          await Group.updateOne({ _id: g._id }, { $addToSet: { contacts: c._id } });
          await Contact.updateOne({ _id: c._id }, { $addToSet: { groups: g._id } });
        }
        imported++;
      } catch (e) { errors.push(e.message); }
    }
    res.json({
      imported, skipped: a.invalid.length + a.dupInFile + errors.length, total: records.length,
      fixed: a.fixed, invalid: a.invalid.slice(0, 200), errors: errors.slice(0, 5)
    });
  } catch (e) {
    res.status(500).json({ error: 'CSV işleme hatası: ' + e.message });
  }
});

module.exports = router;
