require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const cron = require('node-cron');
const path = require('path');

const authRoutes = require('./routes/auth');
const contactRoutes = require('./routes/contacts');
const groupRoutes = require('./routes/groups');
const messageRoutes = require('./routes/messages');
const templateRoutes = require('./routes/templates');
const webhookRoutes = require('./routes/webhook');
const scheduledRoutes = require('./routes/scheduled');
const incomingRoutes = require('./routes/incoming');
const pushRoutes = require('./routes/push');

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve static frontend
app.use(express.static(path.join(__dirname, '../frontend/public')));

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/contacts', contactRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/settings', require('./routes/settings'));
app.get('/health', (req, res) => res.send('ok'));
app.use('/api/messages', messageRoutes);
app.use('/api/templates', templateRoutes);
app.use('/api/scheduled', scheduledRoutes);
app.use('/api/incoming', incomingRoutes);
app.use('/api/push', pushRoutes);
app.use('/webhook', webhookRoutes);

// Catch-all: serve frontend
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '../frontend/public/index.html'));
});

// MongoDB connection
mongoose.connect(process.env.MONGODB_URI)
  .then(() => { console.log('✅ MongoDB connected'); messageRoutes.resumeJobs(); })
  .catch(err => console.error('❌ MongoDB error:', err));

// Cron (her dakika): zamanı gelen planlı gönderimleri arka plan sistemine devret, beklemedeki gönderimleri sürdür
cron.schedule('* * * * *', async () => {
  try {
    const ScheduledMessage = require('./models/ScheduledMessage');
    const pending = await ScheduledMessage.find({ status: 'pending', scheduledAt: { $lte: new Date() } });
    for (const sch of pending) {
      sch.status = 'processing'; await sch.save();
      try {
        const log = await messageRoutes.startScheduled(sch);
        sch.status = log ? 'completed' : 'failed';
        if (log) sch.sentCount = log.totalContacts;
      } catch (e) { console.error('Scheduled start error:', e.message); sch.status = 'failed'; }
      await sch.save();
    }
    await messageRoutes.resumePaused();
  } catch (err) {
    console.error('Cron error:', err);
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🌸 Peony Collective server running on port ${PORT}`));
