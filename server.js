
require('dotenv').config();

const express = require('express');
const mongoose = require('mongoose');
const session = require('express-session');
const MongoStore = require('connect-mongo');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const crypto = require('crypto');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

if (!process.env.MONGODB_URI || !process.env.SESSION_SECRET) {
  console.error('Missing MONGODB_URI or SESSION_SECRET.');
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
  cookie: {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
}));

// PLAYER DATABASE
const playerSchema = new mongoose.Schema({
  realName: { type: String, required: true, trim: true, maxlength: 70 },
  whatsapp: { type: String, required: true, trim: true },
  email: { type: String, required: true, lowercase: true, trim: true, unique: true },
  ffUid: { type: String, required: true, trim: true },
  ign: { type: String, required: true, trim: true, maxlength: 40 },
  utr: { type: String, default: '' },
  status: {
    type: String,
    enum: ['awaiting_payment', 'payment_review', 'approved', 'rejected'],
    default: 'awaiting_payment'
  },
  registrationId: { type: String, default: '' },
  adminNote: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  approvedAt: Date
});

const Player = mongoose.model('Player', playerSchema);

// OTP DATABASE
const otpSchema = new mongoose.Schema({
  email: { type: String, required: true, lowercase: true, index: true },
  codeHash: { type: String, required: true },
  purpose: { type: String, enum: ['register', 'login'], required: true },
  payload: { type: mongoose.Schema.Types.Mixed },
  expiresAt: { type: Date, required: true, index: { expires: 0 } },
  lastSentAt: { type: Date, default: Date.now }
});

const Otp = mongoose.model('Otp', otpSchema);

const counterSchema = new mongoose.Schema({
  _id: String,
  seq: { type: Number, default: 0 }
});
const Counter = mongoose.model('Counter', counterSchema);

const settingsSchema = new mongoose.Schema({
  _id: String,
  registrationOpen: { type: Boolean, default: true }
});
const Settings = mongoose.model('Settings', settingsSchema);

// RESEND EMAIL API

async function sendEmail({ to, subject, text, html }) {
  const scriptUrl = process.env.GOOGLE_SCRIPT_URL;
  const secret = process.env.GOOGLE_SCRIPT_SECRET;

  if (!scriptUrl || !secret) {
    throw new Error('Google Apps Script Environment Variables missing.');
  }

  const response = await fetch(scriptUrl, {
    method: 'POST',
    redirect: 'follow',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      secret,
      to,
      subject,
      text,
      html
    })
  });

  const raw = await response.text();

  let result;
  try {
    result = JSON.parse(raw);
  } catch {
    throw new Error('Google Apps Script থেকে সঠিক response পাওয়া যায়নি।');
  }

  if (!response.ok || !result.ok) {
    throw new Error(result.message || 'Gmail দিয়ে OTP পাঠানো যায়নি।');
  }

  console.log('OTP email sent through Google Apps Script.');
  return result;
}


// COMMON FUNCTIONS
function cleanEmail(v) {
  return String(v || '').trim().toLowerCase();
}

const validEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

const validPhone = v =>
  /^\+?[0-9]{10,15}$/.test(String(v || '').replace(/[\s-]/g, ''));

const fail = (res, status, message) =>
  res.status(status).json({ ok: false, message });

const otpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    ok: false,
    message: 'অনেকবার চেষ্টা হয়েছে। ১৫ মিনিট পরে আবার চেষ্টা করুন।'
  }
});

const requireAdmin = (req, res, next) =>
  req.session.admin ? next() : fail(res, 401, 'Admin login required.');

const requirePlayer = (req, res, next) =>
  req.session.playerEmail ? next() : fail(res, 401, 'Player login required.');

async function registrationOpen() {
  let s = await Settings.findById('main');

  if (!s) {
    s = await Settings.create({
      _id: 'main',
      registrationOpen: true
    });
  }

  return s.registrationOpen;
}

// SEND OTP
async function sendOtp(email, purpose, payload) {
  const now = new Date();

  const previous = await Otp.findOne({ email, purpose })
    .sort({ lastSentAt: -1 });

  if (previous && now - previous.lastSentAt < 60000) {
    throw new Error('এক মিনিট পরে আবার OTP চাইতে পারবে।');
  }

  const code = String(crypto.randomInt(100000, 1000000));
  const codeHash = await bcrypt.hash(code, 10);

  await sendEmail({
    to: email,
    subject: 'Your VILLEN X GAMING verification code',
    text: `Your VILLEN X GAMING OTP is ${code}. It expires in 10 minutes. Do not share this code with anyone.`,
    html: `
      <div style="font-family:Arial;background:#101014;color:#fff;padding:28px">
        <h2>VILLEN X GAMING</h2>
        <p>Your verification code:</p>
        <h1 style="letter-spacing:8px;color:#ff344b">${code}</h1>
        <p>This code expires in 10 minutes. Do not share it.</p>
      </div>
    `
  });

  await Otp.deleteMany({ email, purpose });

  await Otp.create({
    email,
    codeHash,
    purpose,
    payload,
    expiresAt: new Date(Date.now() + 10 * 60000),
    lastSentAt: now
  });
}

// PUBLIC CONFIG
app.get('/api/config', async (_req, res) => {
  res.json({
    ok: true,
    registrationOpen: await registrationOpen(),
    entryFee: Number(process.env.ENTRY_FEE || 10),
    upiId: process.env.UPI_ID || 'UPI details coming soon',
    upiName: process.env.UPI_NAME || 'VILLEN X GAMING',
    qrPath: process.env.UPI_QR_PATH || ''
  });
});

// REGISTRATION OTP REQUEST
app.post('/api/register/request-otp', otpLimiter, async (req, res) => {
  try {
    if (!(await registrationOpen())) {
      return fail(res, 403, 'Registration is currently CLOSED.');
    }

    const {
      realName,
      whatsapp,
      confirmWhatsapp,
      email,
      confirmEmail,
      ffUid,
      ign
    } = req.body;

    const e = cleanEmail(email);
    const ce = cleanEmail(confirmEmail);
    const phone = String(whatsapp || '').replace(/[\s-]/g, '');
    const cphone = String(confirmWhatsapp || '').replace(/[\s-]/g, '');

    if (
      !realName ||
      !ign ||
      !ffUid ||
      !validEmail(e) ||
      e !== ce ||
      !validPhone(phone) ||
      phone !== cphone
    ) {
      return fail(
        res,
        400,
        'সব তথ্য ঠিকভাবে দাও। WhatsApp ও Email confirmation মিলতে হবে।'
      );
    }

    if (await Player.exists({ email: e })) {
      return fail(res, 409, 'এই Email দিয়ে আগে থেকেই registration করা আছে।');
    }

    await sendOtp(e, 'register', {
      realName: String(realName).trim(),
      whatsapp: phone,
      email: e,
      ffUid: String(ffUid).trim(),
      ign: String(ign).trim()
    });

    res.json({
      ok: true,
      message: 'OTP তোমার Gmail-এ পাঠানো হয়েছে। ১০ মিনিটের মধ্যে verify করো।'
    });

  } catch (err) {
    console.error('Registration OTP error:', err);
    fail(res, 400, err.message || 'OTP পাঠানো যায়নি।');
  }
});

// VERIFY REGISTRATION OTP
app.post('/api/register/verify-otp', otpLimiter, async (req, res) => {
  try {
    const email = cleanEmail(req.body.email);
    const code = String(req.body.otp || '').trim();

    const record = await Otp.findOne({
      email,
      purpose: 'register'
    });

    if (
      !record ||
      record.expiresAt < new Date() ||
      !(await bcrypt.compare(code, record.codeHash))
    ) {
      return fail(res, 400, 'OTP ভুল অথবা মেয়াদ শেষ।');
    }

    if (!(await registrationOpen())) {
      return fail(res, 403, 'Registration বন্ধ করা হয়েছে।');
    }

    if (await Player.exists({ email })) {
      return fail(res, 409, 'এই Email দিয়ে registration আছে।');
    }

    const p = await Player.create(record.payload);

    await Otp.deleteMany({
      email,
      purpose: 'register'
    });

    req.session.playerEmail = p.email;

    res.json({
      ok: true,
      message: 'Email verified! এখন UPI payment করে UTR submit করো।'
    });

  } catch (err) {
    console.error('OTP verification error:', err);
    fail(res, 500, 'Verification সম্পন্ন হয়নি। আবার চেষ্টা করো।');
  }
});

// PAYMENT SUBMIT
app.post('/api/payment/submit', requirePlayer, async (req, res) => {
  try {
    const utr = String(req.body.utr || '').trim();

    if (!/^[A-Za-z0-9]{8,30}$/.test(utr)) {
      return fail(res, 400, 'সঠিক UTR / Transaction ID দাও।');
    }

    const p = await Player.findOne({
      email: req.session.playerEmail
    });

    if (!p) {
      return fail(res, 404, 'Registration পাওয়া যায়নি।');
    }

    const duplicate = await Player.exists({
      utr,
      _id: { $ne: p._id }
    });

    if (duplicate) {
      return fail(res, 409, 'এই UTR আগে submit করা হয়েছে।');
    }

    if (p.status === 'approved') {
      return fail(res, 400, 'তোমার registration already approved.');
    }

    p.utr = utr;
    p.status = 'payment_review';
    await p.save();

    res.json({
      ok: true,
      message: 'UTR submit হয়েছে। Admin payment verify করলে registration approve হবে।'
    });

  } catch (err) {
    console.error('Payment submit error:', err);
    fail(res, 500, 'UTR submit করা যায়নি।');
  }
});

// PLAYER LOGIN OTP REQUEST
app.post('/api/player/request-login-otp', otpLimiter, async (req, res) => {
  try {
    const email = cleanEmail(req.body.email);

    if (!validEmail(email) || !(await Player.exists({ email }))) {
      return fail(res, 404, 'এই Email-এ registration পাওয়া যায়নি।');
    }

    await sendOtp(email, 'login');

    res.json({
      ok: true,
      message: 'Login OTP পাঠানো হয়েছে।'
    });

  } catch (err) {
    console.error('Login OTP error:', err);
    fail(res, 400, err.message);
  }
});

// PLAYER LOGIN OTP VERIFY
app.post('/api/player/verify-login-otp', otpLimiter, async (req, res) => {
  try {
    const email = cleanEmail(req.body.email);
    const code = String(req.body.otp || '').trim();

    const record = await Otp.findOne({
      email,
      purpose: 'login'
    });

    if (
      !record ||
      record.expiresAt < new Date() ||
      !(await bcrypt.compare(code, record.codeHash))
    ) {
      return fail(res, 400, 'OTP ভুল অথবা মেয়াদ শেষ।');
    }

    await Otp.deleteMany({
      email,
      purpose: 'login'
    });

    req.session.playerEmail = email;

    res.json({
      ok: true,
      message: 'Login successful.'
    });

  } catch (err) {
    console.error('Login verification error:', err);
    fail(res, 500, 'Login verification failed.');
  }
});

// PLAYER PROFILE
app.get('/api/player/me', requirePlayer, async (req, res) => {
  const p = await Player.findOne({
    email: req.session.playerEmail
  }).select('-_id realName whatsapp email ffUid ign utr status adminNote createdAt');

  if (!p) {
    return fail(res, 404, 'Player পাওয়া যায়নি।');
  }

  res.json({
    ok: true,
    player: p
  });
});

// LOGOUT
app.post('/api/logout', (req, res) => {
  req.session.destroy(() => {
    res.json({ ok: true });
  });
});

// ADMIN LOGIN
app.post('/api/admin/login', otpLimiter, async (req, res) => {
  const username = String(req.body.username || '');
  const password = String(req.body.password || '');

  if (
    !process.env.ADMIN_PASSWORD ||
    username !== (process.env.ADMIN_USERNAME || 'admin') ||
    password !== process.env.ADMIN_PASSWORD
  ) {
    return fail(res, 401, 'Username অথবা password ভুল।');
  }

  req.session.admin = true;

  res.json({
    ok: true,
    message: 'Admin login successful.'
  });
});

// ADMIN PLAYER LIST
app.get('/api/admin/players', requireAdmin, async (_req, res) => {
  const players = await Player.find()
    .sort({ createdAt: -1 })
    .lean();

  const setting = await Settings.findById('main') || {
    registrationOpen: true
  };

  res.json({
    ok: true,
    players,
    registrationOpen: setting.registrationOpen,
    entryFee: Number(process.env.ENTRY_FEE || 10),
    upiId: process.env.UPI_ID || ''
  });
});

// ADMIN REGISTRATION OPEN/CLOSE
app.post('/api/admin/registration-toggle', requireAdmin, async (req, res) => {
  const s = await Settings.findByIdAndUpdate(
    'main',
    { registrationOpen: Boolean(req.body.open) },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  res.json({
    ok: true,
    registrationOpen: s.registrationOpen
  });
});

// ADMIN APPROVE / REJECT
app.post('/api/admin/player/:id/decision', requireAdmin, async (req, res) => {
  try {
    const { decision, note } = req.body;

    const p = await Player.findById(req.params.id);

    if (!p) {
      return fail(res, 404, 'Player পাওয়া যায়নি।');
    }

    if (decision === 'reject') {
      p.status = 'rejected';
      p.adminNote = String(note || 'Payment not verified').slice(0, 250);
      await p.save();

      return res.json({
        ok: true,
        message: 'Registration rejected.'
      });
    }

    if (decision !== 'approve') {
      return fail(res, 400, 'Invalid decision.');
    }

    if (!p.utr) {
      return fail(res, 400, 'UTR ছাড়া approve করা যাবে না।');
    }

    if (p.status === 'approved') {
      return fail(res, 400, 'Already approved.');
    }

    const counter = await Counter.findOneAndUpdate(
      { _id: 'registration' },
      { $inc: { seq: 1 } },
      { upsert: true, new: true }
    );

    p.registrationId = `VXM-${String(counter.seq).padStart(3, '0')}`;
    p.status = 'approved';
    p.approvedAt = new Date();
    p.adminNote = String(note || '').slice(0, 250);

    await p.save();

    res.json({
      ok: true,
      message: `Approved. Registration ID: ${p.registrationId}`,
      registrationId: p.registrationId
    });

  } catch (err) {
    console.error('Admin decision error:', err);
    fail(res, 500, 'Approval করা যায়নি।');
  }
});

// ADMIN RESET: CLEAR TEST REGISTRATIONS ONLY
app.post('/api/admin/reset-test-data', requireAdmin, async (req, res) => {
  try {
    if (req.body.confirm !== 'RESET VILLEN X GAMING TEST DATA') {
      return fail(res, 400, 'Confirmation phrase did not match.');
    }

    const playerResult = await Player.deleteMany({});
    const otpResult = await Otp.deleteMany({});
    const counterResult = await Counter.deleteOne({
      _id: 'registration'
    });

    res.json({
      ok: true,
      message: 'All test data reset successfully. Website settings preserved.',
      deletedPlayers: playerResult.deletedCount || 0,
      deletedOtps: otpResult.deletedCount || 0,
      counterReset: counterResult.deletedCount > 0
    });

  } catch (err) {
    console.error('Admin test-data reset error:', err);
    fail(res, 500, 'Test data reset করা যায়নি।');
  }
});

// ADMIN SESSION CHECK
app.get('/api/admin/session', (req, res) => {
  res.json({
    ok: true,
    admin: Boolean(req.session.admin)
  });
});

// WEBSITE FILES
app.use(express.static(path.join(__dirname, 'public')));

app.get('/admin', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// START SERVER
mongoose.connect(process.env.MONGODB_URI)
  .then(() => {
    console.log('MongoDB connected.');
    app.listen(PORT, () => {
      console.log(`VILLEN X GAMING running on port ${PORT}`);
    });
  })
  .catch(err => {
    console.error('MongoDB connection failed:', err.message);
    process.exit(1);
  });
