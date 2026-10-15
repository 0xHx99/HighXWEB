# 🔐 Secrets

ตั้งค่าทั้งหมดได้ด้วย `npm run setup` (ดู `CLOUDFLARE_SETUP.md`) ส่วนนี้มีไว้อ้างอิงเท่านั้น

> ⚠️ ห้ามเขียนค่าจริงลงไฟล์ใด ๆ ในโปรเจกต์ (ไฟล์ migration เก่าเคยฝัง secret ของ PlernPay ไว้ จนต้องเปลี่ยนใหม่)

## Cloudflare Pages secrets (`wrangler pages secret put <NAME> --project-name <project>`)

| Secret | ใช้ทำอะไร | ที่มา |
|---|---|---|
| `FIREBASE_SERVICE_ACCOUNT` | ให้ API อ่าน/เขียน Firestore และตรวจ role | Firebase Console → Project settings → Service accounts → Generate new private key (วาง JSON ทั้งก้อน) |
| `VITE_FIREBASE_PROJECT_ID` | ตรวจ ID token ของผู้ใช้ | ชื่อโปรเจกต์ Firebase |
| `CRON_SECRET` | ให้ Cron Worker เรียกงานตั้งเวลาได้ | สคริปต์สุ่มให้เอง |
| `THUNDER_API_KEY` | (สำรอง) ตรวจสลิป | Thunder dashboard ถ้าตั้งไว้ในหน้า Admin แล้วไม่ต้องใส่ |
| `PLERNPAY_CLIENT_ID` / `PLERNPAY_CLIENT_SECRET` | (สำรอง) QR PromptPay | PlernPay ถ้าตั้งไว้ในหน้า Admin แล้วไม่ต้องใส่ |

Cron Worker (`workers/cron`) ใช้ `CRON_SECRET` ค่าเดียวกัน: `wrangler secret put CRON_SECRET -c workers/cron/wrangler.toml`

## เก็บใน Firestore (owner เท่านั้น, เซิร์ฟเวอร์อ่าน)
- `secureConfig/topupProviders`: Thunder / PlernPay (กรอกจาก Admin → Top-Up → API Providers)
- `siteSettingsPrivate/webhooks`: URL Discord webhook
- `siteSettingsPrivate/commerce`: Gift Code / คูปอง

## ค่าที่เปิดเผยได้ (อยู่ใน `.env` และติดไปกับหน้าเว็บ)
`VITE_FIREBASE_*`, `VITE_MEDIA_PUBLIC_URL`, `VITE_RECAPTCHA_V3_SITE_KEY` ค่าเหล่านี้คนนอกเห็นได้ตามปกติ ความปลอดภัยอยู่ที่ Firestore rules + App Check
