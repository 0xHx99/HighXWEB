# คู่มือติดตั้ง HightXClient บน Firebase + Cloudflare

ระบบหลังรีมาสเตอร์ใช้ 2 เจ้า และไม่มี Supabase แล้ว

| ส่วน | อยู่ที่ | ค่าใช้จ่าย |
|---|---|---|
| ล็อกอิน + ฐานข้อมูล (Firestore) | Firebase แพ็ก Spark (ฟรี) | ฟรี ไม่ต้องผูกบัตร |
| หน้าเว็บ + API (`/api/...`) | Cloudflare Pages + Pages Functions | ฟรี (100,000 request/วัน) |
| รูปสินค้า / เพลง | Cloudflare R2 | ฟรี 10 GB และไม่คิดค่าโหลด |
| งานตั้งเวลา (สรุปรายวัน, archive คีย์, ล้าง log) | Cloudflare Worker `*-cron` | ฟรี |

> Firebase Hosting ไม่ต้องใช้แล้ว ตัวเว็บย้ายไป Cloudflare Pages

---

## ส่วนที่ 1: เตรียมบัญชี (ทำครั้งเดียว ประมาณ 10 นาที)

### 1.1 สมัคร Cloudflare
1. เข้า https://dash.cloudflare.com/sign-up แล้วสมัครด้วยอีเมล (ฟรี)
2. ยืนยันอีเมล
3. ไปที่เมนู **R2 Object Storage** แล้วกด **Purchase R2 / Enable** ระบบอาจขอบัตร แต่ถ้าใช้ไม่เกิน 10 GB จะ**ไม่ถูกเก็บเงิน**

### 1.2 เตรียม Firebase (ใช้โปรเจกต์ `hightxclient` เดิม)
1. Firebase Console → ⚙️ Project settings → **Your apps** ต้องมี Web App 1 ตัว (ถ้ายังไม่มี ให้กด `</>` เพื่อสร้าง)
2. แท็บ **Service accounts** → กด **Generate new private key** จะได้ไฟล์ `.json` มา 1 ไฟล์
   - ⚠️ ไฟล์นี้คือกุญแจใหญ่ของฐานข้อมูล ห้ามส่งให้ใครหรืออัปโหลดขึ้นที่ไหน
   - สคริปต์ติดตั้งจะส่งไฟล์นี้เข้า Cloudflare ให้ จากนั้นลบไฟล์ทิ้งได้เลย

### 1.3 ติดตั้งโปรแกรมในเครื่อง
- **Node.js 20 ขึ้นไป** (มีอยู่แล้วในเครื่องนี้)
- เปิด Terminal ในโฟลเดอร์ `MAIN3.5` แล้วรัน:
```bash
npm install
```

---

## ส่วนที่ 2: Auto Setup (คำสั่งเดียว)

```bash
npm run setup
```

สคริปต์จะทำตามลำดับนี้ ถ้าขั้นไหนต้องให้คุณทำ จะถามขึ้นมาเอง

1. **ล็อกอิน** Cloudflare และ Firebase โดยเปิดเบราว์เซอร์ให้กดอนุญาต (ครั้งแรกครั้งเดียว)
2. **ถามข้อมูลโปรเจกต์** เช่น Firebase Project ID และชื่อโปรเจกต์ Cloudflare กด Enter เพื่อใช้ค่าแนะนำได้
3. **Firebase**: ขึ้นกฎความปลอดภัยและ index ของ Firestore แล้วดึง config ใส่ `.env`
4. **R2**: สร้าง bucket เก็บรูป/เพลง แล้วเปิด public URL
5. **Cloudflare Pages**: สร้างโปรเจกต์และใส่ secret
   - จะถามหาไฟล์ Service Account `.json` จากข้อ 1.2 ให้ลากไฟล์มาวาง
   - จะถาม Thunder API key จะเว้นว่างไว้ก่อนแล้วไปตั้งในหน้า Admin ทีหลังก็ได้
6. **Build + Deploy** เว็บและ API
7. **Cron Worker** สำหรับงานตั้งเวลา

คำตอบจะถูกเก็บใน `setup.config.json` ครั้งต่อไปจึงไม่ถามซ้ำ และ**รันซ้ำได้อย่างปลอดภัย** ขั้นที่ทำไปแล้วจะถูกข้าม

### อัปเดตเว็บครั้งต่อไป
```bash
npm run deploy
```

---

## ส่วนที่ 3: ตั้งค่าที่ต้องกดเองใน Console (ครั้งเดียว)

1. **ผูกโดเมน**: Cloudflare → Workers & Pages → โปรเจกต์ → **Custom domains** → เพิ่ม `hightxclient.space`
   - ถ้าโดเมนอยู่กับ Cloudflare อยู่แล้ว ระบบจะตั้ง DNS ให้อัตโนมัติ
   - แล้วลบ record เก่าที่ชี้ไป Firebase Hosting ออก
2. **Firebase → Authentication → Settings → Authorized domains**: เพิ่ม `hightxclient.space` และ `<ชื่อโปรเจกต์>.pages.dev`
3. **Firebase → Authentication → Settings**: เปิด **Email enumeration protection** และตั้ง **Password policy** อย่างน้อย 8 ตัวอักษร
4. **ค่าผู้ให้บริการเติมเงิน**: เข้าเว็บด้วยบัญชี owner → Admin → Top-Up → API Providers แล้วกรอก Thunder / PlernPay **อันใหม่ที่เปลี่ยนแล้ว**
   - ค่าจะเก็บที่ Firestore `secureConfig/topupProviders` ซึ่งเซิร์ฟเวอร์อ่านได้อย่างเดียว
5. **PlernPay webhook URL**: ตั้งเป็น `https://hightxclient.space/api/topup-qr?action=webhook`
6. **(แนะนำ) App Check** ป้องกันคนยิง API ด้วยสคริปต์:
   1. สร้าง reCAPTCHA v3 site key ที่ https://www.google.com/recaptcha/admin (ฟรี)
   2. Firebase → App Check → ลงทะเบียน Web App ด้วย key นั้น
   3. ใส่ `VITE_RECAPTCHA_V3_SITE_KEY=...` ใน `.env` แล้ว `npm run deploy`
   4. รอ 1-2 วันให้ App Check → Metrics ขึ้นว่า request ส่วนใหญ่ "verified" ก่อน แล้วค่อยกด **Enforce** ให้ Firestore

---

## ส่วนที่ 4: ย้ายข้อมูลจาก Supabase เดิม

บัญชี Supabase ถูกลบไปแล้ว จึงมีของที่หายไปด้วย:
- **รูปสินค้า / รูปหน้าเว็บ / เพลง** ที่เคยอัปโหลด ลิงก์เดิม (`...supabase.co/storage/...`) จะเสีย ต้องอัปโหลดใหม่ผ่านหน้า Admin ซึ่งตอนนี้จะเก็บลง R2
- **รูป OG ของหน้าแรก**: ให้วางไฟล์ `og-image.jpg` ไว้ในโฟลเดอร์ `public/` (`index.html` ชี้ไปที่ `/og-image.jpg` แล้ว)
- **ค่า Provider เติมเงิน** ที่เคยเก็บใน Postgres ต้องกรอกใหม่ตามข้อ 3.4

ข้อมูลลูกค้า ยอดเงิน คีย์ และประวัติทั้งหมดอยู่ใน Firestore อยู่แล้ว **ไม่ได้หาย**

---

## ส่วนที่ 5: เช็กว่าระบบทำงาน

1. เปิด `https://<โดเมน>/status` สถานะ Firebase Auth / Firestore / API ต้องเป็นสีเขียว
2. ลองสมัครบัญชีใหม่แล้วดูใน Firestore `users/<uid>` ว่าได้ `role: "user"`
3. ลองเติมเงินด้วยสลิปจริงจำนวนน้อย แล้วดูว่ายอดในกระเป๋าเพิ่ม และมีรายการใน `walletLedger` ที่มี `source: "server"`
4. ลองซื้อคีย์ 1 ชิ้น แล้วดูว่ายอดลดและคีย์ขึ้นในประวัติ
5. ดู log ของเซิร์ฟเวอร์ได้ที่ Cloudflare → Workers & Pages → โปรเจกต์ → **Functions → Real-time logs**

## แก้ปัญหาที่พบบ่อย

| อาการ | สาเหตุ / วิธีแก้ |
|---|---|
| API ตอบ `server misconfigured` / `service account not configured` | ยังไม่ได้ใส่ `FIREBASE_SERVICE_ACCOUNT` ให้รัน `npm run setup` ใหม่ หรือลบ `serviceAccountSet` ออกจาก `setup.config.json` แล้วรันใหม่ |
| อัปโหลดรูปขึ้น `storage not configured` | ตรวจ `MEDIA_PUBLIC_URL` ใน `wrangler.toml` แล้ว `npm run deploy` |
| ล็อกอินแล้วขึ้น `auth/unauthorized-domain` | ยังไม่ได้เพิ่มโดเมนตามข้อ 3.2 |
| เติมเงินขึ้น `Thunder API Key ยังไม่ได้กรอก` | กรอกตามข้อ 3.4 |
