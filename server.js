require('dotenv').config();
const tls = require('node:tls');
const express = require('express');
const mongoose = require('mongoose');
const session = require('express-session');
const MongoStore = require('connect-mongo');
const nodemailer = require('nodemailer');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const crypto = require('crypto');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

if (!process.env.MONGODB_URI || !process.env.SESSION_SECRET) {
  console.error('Missing MONGODB_URI or SESSION_SECRET. Copy .env.example to .env and configure it.');
  process.exit(1);
}
if (isProd && (!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD.includes('CHANGE_THIS'))) {
  console.error('Set a strong ADMIN_PASSWORD before production deployment.');
  process.exit(1);
}

app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '30kb' }));
app.use(express.urlencoded({ extended: false, limit: '30kb' }));
app.use(session({  
  name: 'vxm.sid',
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
store: MongoStore.create({
  mongoUrl: process.env.MONGODB_URI,
  collectionName: 'sessions'
}),
}));

const playerSchema = new mongoose.Schema({
  realName: { type: String, required: true, trim: true, maxlength: 70 },
  whatsapp: { type: String, required: true, trim: true },
  email: { type: String, required: true, lowercase: true, trim: true, unique: true },
  ffUid: { type: String, required: true, trim: true },
  ign: { type: String, required: true, trim: true, maxlength: 40 },
  utr: { type: String, default: '' },
  status: { type: String, enum: ['awaiting_payment', 'payment_review', 'approved', 'rejected'], default: 'awaiting_payment' },
  registrationId: { type: String, default: '' },
  adminNote: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  approvedAt: Date
});
const Player = mongoose.model('Player', playerSchema);
const otpSchema = new mongoose.Schema({
  email: { type: String, required: true, lowercase: true, index: true },
  codeHash: { type: String, required: true },
  purpose: { type: String, enum: ['register', 'login'], required: true },
  payload: { type: mongoose.Schema.Types.Mixed },
  expiresAt: { type: Date, required: true, index: { expires: 0 } },
  lastSentAt: { type: Date, default: Date.now }
});
const Otp = mongoose.model('Otp', otpSchema);
const counterSchema = new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } });
const Counter = mongoose.model('Counter', counterSchema);
const settingsSchema = new mongoose.Schema({ _id: String, registrationOpen: { type: Boolean, default: true } });
const Settings = mongoose.model('Settings', settingsSchema);

function mailer() {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) throw new Error('Email service is not configured. Set SMTP_USER and SMTP_PASS in .env.');
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT || 587) === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    },
    tls: {
      ca: tls.getCACertificates('system')
    }
  });
}
  function cleanEmail(v) {
  return String(v || '').trim().toLowerCase();
}
  const validEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
  const validPhone = v => /^\+?[0-9]{10,15}$/.test(String(v || '').replace(/[\s-]/g, ''));
  const fail = (res, status, message) => res.status(status).json({ ok: false, message });
  const otpLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: 'draft-7', legacyHeaders: false, message: { ok: false, message: 'অনেকবার চেষ্টা হয়েছে। ১৫ মিনিট পরে আবার চেষ্টা করুন।' } });
  const requireAdmin = (req, res, next) => req.session.admin ? next() : fail(res, 401, 'Admin login required.');
  const requirePlayer = (req, res, next) => req.session.playerEmail ? next() : fail(res, 401, 'Player login required.');
  async function registrationOpen() {
    let s = await Settings.findById('main');
    if (!s) s = await Settings.create({ _id: 'main', registrationOpen: true });
    return s.registrationOpen;
  }
  async function sendOtp(email, purpose, payload) {
    const now = new Date();
    const previous = await Otp.findOne({ email, purpose }).sort({ lastSentAt: -1 });
    if (previous && now - previous.lastSentAt < 60000) throw new Error('এক মিনিট পরে আবার OTP চাইতে পারবে।');
    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = await bcrypt.hash(code, 10);
    await Otp.deleteMany({ email, purpose });
    await Otp.create({ email, codeHash, purpose, payload, expiresAt: new Date(Date.now() + 10 * 60000), lastSentAt: now });
    await mailer().sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER, to: email,
      subject: 'Your VILLEN X GAMING verification code',
      text: `Your VILLEN X GAMING OTP is ${code}. It expires in 10 minutes. Do not share this code with anyone.`,
      html: `<div style="font-family:Arial;background:#101014;color:#fff;padding:28px"><h2>VILLEN X GAMING</h2><p>Your verification code:</p><h1 style="letter-spacing:8px;color:#ff344b">${code}</h1><p>This code expires in 10 minutes. Do not share it.</p></div>`
    });
  }

  app.get('/api/config', async (_req, res) => {
    res.json({ ok: true, registrationOpen: await registrationOpen(), entryFee: Number(process.env.ENTRY_FEE || 10), upiId: process.env.UPI_ID || 'UPI details coming soon', upiName: process.env.UPI_NAME || 'VILLEN X GAMING', qrPath: process.env.UPI_QR_PATH || '' });
  });

  app.post('/api/register/request-otp', otpLimiter, async (req, res) => {
    try {
      if (!(await registrationOpen())) return fail(res, 403, 'Registration is currently CLOSED.');
      const { realName, whatsapp, confirmWhatsapp, email, confirmEmail, ffUid, ign } = req.body;
      const e = cleanEmail(email), ce = cleanEmail(confirmEmail);
      const phone = String(whatsapp || '').replace(/[\s-]/g, '');
      const cphone = String(confirmWhatsapp || '').replace(/[\s-]/g, '');
      if (!realName || !ign || !ffUid || !validEmail(e) || e !== ce || !validPhone(phone) || phone !== cphone) return fail(res, 400, 'সব তথ্য ঠিকভাবে দাও। WhatsApp ও Email confirmation মিলতে হবে।');
      if (await Player.exists({ email: e })) return fail(res, 409, 'এই Email দিয়ে আগে থেকেই registration করা আছে।');
      await sendOtp(e, 'register', { realName: String(realName).trim(), whatsapp: phone, email: e, ffUid: String(ffUid).trim(), ign: String(ign).trim() });
      res.json({ ok: true, message: 'OTP তোমার Gmail-এ পাঠানো হয়েছে। ১০ মিনিটের মধ্যে verify করো।' });
    } catch (err) { fail(res, 400, err.message || 'OTP পাঠানো যায়নি।'); }
  });

  app.post('/api/register/verify-otp', otpLimiter, async (req, res) => {
    try {
      const email = cleanEmail(req.body.email), code = String(req.body.otp || '').trim();
      const record = await Otp.findOne({ email, purpose: 'register' });
      if (!record || record.expiresAt < new Date() || !(await bcrypt.compare(code, record.codeHash))) return fail(res, 400, 'OTP ভুল অথবা মেয়াদ শেষ।');
      if (!(await registrationOpen())) return fail(res, 403, 'Registration বন্ধ করা হয়েছে।');
      if (await Player.exists({ email })) return fail(res, 409, 'এই Email দিয়ে registration আছে।');
      const p = await Player.create(record.payload);
      await Otp.deleteMany({ email, purpose: 'register' });
      req.session.playerEmail = p.email;
      res.json({ ok: true, message: 'Email verified! এখন UPI payment করে UTR submit করো।' });
    } catch (err) { fail(res, 500, 'Verification সম্পন্ন হয়নি। আবার চেষ্টা করো।'); }
  });

  app.post('/api/payment/submit', requirePlayer, async (req, res) => {
    try {
      const utr = String(req.body.utr || '').trim();
      if (!/^[A-Za-z0-9]{8,30}$/.test(utr)) return fail(res, 400, 'সঠিক UTR / Transaction ID দাও।');
      if (await Player.exists({ utr, _id: { $ne: (await Player.findOne({ email: req.session.playerEmail }))?._id } })) return fail(res, 409, 'এই UTR আগে submit করা হয়েছে।');
      const p = await Player.findOne({ email: req.session.playerEmail });
      if (!p) return fail(res, 404, 'Registration পাওয়া যায়নি।');
      if (p.status === 'approved') return fail(res, 400, 'তোমার registration already approved.');
      p.utr = utr; p.status = 'payment_review'; await p.save();
      res.json({ ok: true, message: 'UTR submit হয়েছে। Admin payment verify করলে registration approve হবে।' });
    } catch { fail(res, 500, 'UTR submit করা যায়নি।'); }
  });

  app.post('/api/player/request-login-otp', otpLimiter, async (req, res) => {
    try {
      const email = cleanEmail(req.body.email);
      if (!validEmail(email) || !(await Player.exists({ email }))) return fail(res, 404, 'এই Email-এ registration পাওয়া যায়নি।');
      await sendOtp(email, 'login');
      res.json({ ok: true, message: 'Login OTP পাঠানো হয়েছে।' });
    } catch (err) { fail(res, 400, err.message); }
  });
  app.post('/api/player/verify-login-otp', otpLimiter, async (req, res) => {
    const email = cleanEmail(req.body.email), code = String(req.body.otp || '').trim();
    const record = await Otp.findOne({ email, purpose: 'login' });
    if (!record || record.expiresAt < new Date() || !(await bcrypt.compare(code, record.codeHash))) return fail(res, 400, 'OTP ভুল অথবা মেয়াদ শেষ।');
    await Otp.deleteMany({ email, purpose: 'login' }); req.session.playerEmail = email;
    res.json({ ok: true, message: 'Login successful.' });
  });
  app.get('/api/player/me', requirePlayer, async (req, res) => {
    const p = await Player.findOne({ email: req.session.playerEmail }).select('-_id realName whatsapp email ffUid ign utr status adminNote createdAt');
    if (!p) return fail(res, 404, 'Player পাওয়া যায়নি।'); res.json({ ok: true, player: p });
  });
  app.post('/api/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));

  app.post('/api/admin/login', otpLimiter, async (req, res) => {
    const username = String(req.body.username || ''), password = String(req.body.password || '');
    if (!process.env.ADMIN_PASSWORD || username !== (process.env.ADMIN_USERNAME || 'admin') || password !== process.env.ADMIN_PASSWORD) return fail(res, 401, 'Username অথবা password ভুল।');
    req.session.admin = true; res.json({ ok: true, message: 'Admin login successful.' });
  });
  app.get('/api/admin/players', requireAdmin, async (_req, res) => {
    const players = await Player.find().sort({ createdAt: -1 }).lean();
    const setting = await Settings.findById('main') || { registrationOpen: true };
    res.json({ ok: true, players, registrationOpen: setting.registrationOpen, entryFee: Number(process.env.ENTRY_FEE || 10), upiId: process.env.UPI_ID || '' });
  });
  app.post('/api/admin/registration-toggle', requireAdmin, async (req, res) => {
    const s = await Settings.findByIdAndUpdate('main', { registrationOpen: Boolean(req.body.open) }, { upsert: true, new: true, setDefaultsOnInsert: true });
    res.json({ ok: true, registrationOpen: s.registrationOpen });
  });
  app.post('/api/admin/player/:id/decision', requireAdmin, async (req, res) => {
    try {
      const { decision, note } = req.body;
      const p = await Player.findById(req.params.id);
      if (!p) return fail(res, 404, 'Player পাওয়া যায়নি।');
      if (decision === 'reject') { p.status = 'rejected'; p.adminNote = String(note || 'Payment not verified').slice(0, 250); await p.save(); return res.json({ ok: true, message: 'Registration rejected.' }); }
      if (decision !== 'approve') return fail(res, 400, 'Invalid decision.');
      if (!p.utr) return fail(res, 400, 'UTR ছাড়া approve করা যাবে না।');
      if (p.status === 'approved') return fail(res, 400, 'Already approved.');
      const counter = await Counter.findOneAndUpdate({ _id: 'registration' }, { $inc: { seq: 1 } }, { upsert: true, new: true });
      p.registrationId = `VXM-${String(counter.seq).padStart(3, '0')}`;
      p.status = 'approved'; p.approvedAt = new Date(); p.adminNote = String(note || '').slice(0, 250); await p.save();
      res.json({ ok: true, message: `Approved. Registration ID: ${p.registrationId}`, registrationId: p.registrationId });
    } catch (err) { fail(res, 500, 'Approval করা যায়নি।'); }
  });
  app.get('/api/admin/session', (req, res) => res.json({ ok: true, admin: Boolean(req.session.admin) }));

  app.use(express.static(path.join(__dirname, 'public')));
  app.get('/admin', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
  app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

  mongoose.connect(process.env.MONGODB_URI).then(() => {
    console.log('MongoDB connected.');
    app.listen(PORT, () => console.log(`VILLEN X GAMING running on port ${PORT}`));
  }).catch(err => { console.error('MongoDB connection failed:', err.message); process.exit(1); });
