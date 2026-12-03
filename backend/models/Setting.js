const mongoose = require('mongoose');
const schema = new mongoose.Schema({ key: { type: String, unique: true }, value: mongoose.Schema.Types.Mixed });
const Setting = mongoose.model('Setting', schema);
const DEFAULTS = { dailyLimit: 200, windowEnabled: true, windowStart: 10, windowEnd: 20 };
Setting.getAll = async () => { const d = await Setting.findOne({ key: 'send' }); return { ...DEFAULTS, ...(d ? d.value : {}) }; };
Setting.setAll = async (v) => { const cur = await Setting.getAll(); const next = { ...cur, ...v }; await Setting.findOneAndUpdate({ key: 'send' }, { value: next }, { upsert: true }); return next; };
module.exports = Setting;
