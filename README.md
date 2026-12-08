# 🤖 WA Bot — View Once Recovery + Stiker

Bot WhatsApp berbasis [Baileys](https://github.com/WhiskeySockets/Baileys) dengan dua fitur utama:

- **View Once Recovery** — otomatis menangkap foto/video view-once dan meneruskannya ke nomormu sendiri (lengkap dengan caption asli, nama pengirim, dan waktu).
- **Stiker** — balas foto atau video dengan `.stiker` atau `.s`, bot langsung reply dengan stiker WebP.

---

## 📋 Daftar Isi
1. [Jalankan di Lokal](#jalankan-di-lokal)
2. [Deploy ke Koyeb](#deploy-ke-koyeb)
3. [Environment Variables](#environment-variables)
4. [Cara Pakai Fitur](#cara-pakai-fitur)
5. [FAQ](#faq)

---

## Jalankan di Lokal

### Prasyarat
- Node.js v18 atau lebih baru
- npm

### Langkah
```bash
# 1. Clone repo
git clone https://github.com/USERNAME/REPO-MU.git
cd REPO-MU

# 2. Install dependency
npm install

# 3. Jalankan bot
npm start
```

Saat pertama kali jalan, QR akan muncul di terminal **dan** otomatis terbuka di browser.  
Scan dengan WhatsApp → **Perangkat Tertaut** → **Tautkan Perangkat**.

Setelah muncul `✅ Terhubung ke WhatsApp`, bot siap digunakan.

---

## Deploy ke Koyeb

Koyeb free plan akan sleep jika tidak ada traffic. Bot ini sudah dilengkapi **health check server** bawaan di port yang dikonfigurasi — Koyeb akan otomatis ping port ini sehingga container tetap hidup. Kamu bisa juga tambahkan monitoring eksternal seperti [UptimeRobot](https://uptimerobot.com) (gratis) untuk ping URL Koyeb-mu setiap 5 menit.

### Langkah-langkah

#### 1. Login lokal dulu
Jalankan bot di lokal (`npm start`), scan QR, tunggu sampai `✅ Terhubung`, lalu tekan `Ctrl+C`.

#### 2. Export session
```bash
npm run export-auth
```
Salin **seluruh** teks base64 yang dicetak di terminal.

#### 3. Push ke GitHub
```bash
git add .
git commit -m "deploy"
git push
```
> ⚠️ Folder `auth/` sudah ada di `.gitignore` — session **tidak akan ikut** ke GitHub.

#### 4. Buat service di Koyeb
1. Buka [koyeb.com](https://koyeb.com) → **Create App**
2. Pilih **GitHub** → pilih repo-mu
3. Atur:
   - **Build command**: `npm install`
   - **Run command**: `npm start`
   - **Port**: `3000`
4. Tambahkan **Environment Variables** (lihat tabel di bawah)
5. Klik **Deploy**

#### 5. (Opsional) Tambah UptimeRobot
1. Daftar di [uptimerobot.com](https://uptimerobot.com)
2. **Add New Monitor** → HTTP(s)
3. URL: `https://NAMA-APP-MU.koyeb.app`
4. Interval: **5 minutes**

---

## Environment Variables

Semua konfigurasi sensitif disimpan di env, **bukan** di kode.

| Variable | Wajib | Keterangan |
|----------|-------|------------|
| `MY_JID` | ✅ | Nomormu dalam format `628XXXXXXXXXX@s.whatsapp.net` (ganti `0` di awal dengan `62`) |
| `WA_AUTH_DATA` | ✅ | Output base64 dari perintah `npm run export-auth` |
| `PORT` | ❌ | Port health server (default: `3000`, Koyeb sudah set otomatis) |

### Contoh
```
MY_JID=628xxxxxxxx@s.whatsapp.net
WA_AUTH_DATA=eyJjcmVkc....(panjang)....
PORT=3000
```

> **Catatan format nomor:**  
> `085xxxxx` → `628xxxxxx0@s.whatsapp.net`  
> (hapus `0` di depan, ganti dengan `62`, tambah `@s.whatsapp.net` di belakang)

---

## Cara Pakai Fitur

### 🔵 View Once Recovery
Tidak perlu perintah apapun. Bot akan **otomatis** bekerja:
1. Seseorang mengirim foto/video view-once kepadamu
2. Kamu membuka chat tersebut (atau tidak perlu dibuka)
3. Bot langsung mengirim ulang media itu ke nomormu sendiri, disertai:
   - 📝 Caption asli (jika ada)
   - 👤 Nama pengirim
   - 📅 Tanggal dan jam (WIB)

### 🟡 Stiker
1. Cari foto atau video yang ingin dijadikan stiker
2. **Balas** foto/video tersebut dengan caption:
   ```
   .stiker
   ```
   atau singkatan:
   ```
   .s
   ```
3. Bot akan membalas dengan stiker WebP siap kirim.

---

## FAQ

**Q: Session expired setelah deploy ulang?**  
A: Ulangi langkah export auth (login lokal → `npm run export-auth` → update env di Koyeb).

**Q: Bot tidak mendeteksi view-once dari grup?**  
A: Pastikan nomormu ada di grup tersebut dan bot sudah terkoneksi.

**Q: Video stiker tidak animasi?**  
A: Konversi video animasi butuh FFmpeg. Koyeb free plan menyediakan FFmpeg. Di lokal Windows perlu install FFmpeg terlebih dahulu.

**Q: Apakah data saya aman?**  
A: Session disimpan di env variable Koyeb (terenkripsi), tidak masuk ke GitHub. Nomor HP pun hanya ada di env, tidak di kode.
