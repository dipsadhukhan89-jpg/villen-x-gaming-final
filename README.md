# VILLEN X GAMING — Free Fire Solo Tournament Portal

Mobile-friendly registration website and protected admin panel.

## Included
- Player form with real name, WhatsApp + confirmation, email + confirmation, Free Fire UID and IGN.
- Email OTP (6 digits, 10-minute expiry; resend cooldown and rate limit).
- ₹10 default entry fee, UPI ID/optional QR display and UTR submission.
- Admin manually verifies the actual UPI transaction before approval/rejection.
- Admin can open/close registration.
- Permanent `VXM-001` style IDs are generated after approval and shown in the Admin Panel only.
- Player can sign in with email OTP to view their status.

## Requirements
- Node.js 20+
- MongoDB Atlas (or another MongoDB connection)
- Gmail 2-Step Verification and Google App Password

## Windows setup
1. Extract this ZIP.
2. Open the extracted `villen-x-gaming` folder in VS Code.
3. Open Terminal → New Terminal.
4. Run `npm install`.
5. Copy `.env.example` and rename the copy to `.env` (keep the leading dot; do not leave it as `.env.example`).
6. Fill the values in `.env` (see below).
7. Run `npm start`.
8. Open `http://localhost:3000`; Admin Panel: `http://localhost:3000/admin`.

## .env values
- `MONGODB_URI`: MongoDB Atlas connection string; create a database user and configure Network Access.
- `SESSION_SECRET`: generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
- `SMTP_USER`: your Gmail address.
- `SMTP_PASS`: your 16-character Google App Password (remove spaces; never use normal Gmail password).
- `EMAIL_FROM`: `VILLEN X GAMING <yourgmail@gmail.com>`.
- `ADMIN_USERNAME` and `ADMIN_PASSWORD`: choose a strong unique password.
- `UPI_ID`: your correct current UPI ID; placeholder until configured.
- `UPI_NAME`: payment recipient name.
- `ENTRY_FEE`: defaults to 10.
- `UPI_QR_PATH`: optional, e.g. `/upi-qr.png`; put image at `public/upi-qr.png`.

Never share `.env`, Gmail App Password, MongoDB password or Session Secret. `.env` is excluded by `.gitignore`.

## Important
- UPI payment is NOT auto-verified. Admin must compare UTR with the actual incoming payment in the UPI/bank app.
- Do not launch publicly until SMTP, MongoDB, admin password and correct UPI details are configured.
- For production, set `NODE_ENV=production`, use HTTPS and a durable MongoDB database. Set environment variables in the hosting provider dashboard.
- No prize amount is displayed.
