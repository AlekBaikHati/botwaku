/**
 * export-auth.js
 *
 * Jalankan setelah bot login dan terhubung di lokal.
 * Script ini akan:
 *   1. Membaca folder ./auth
 *   2. Encode ke base64 (WA_AUTH_DATA)
 *   3. Membuat/update file .env dengan semua variabel yang dibutuhkan
 *   4. Mencetak instruksi untuk Koyeb
 *
 * Usage:
 *   npm run export-auth
 */

'use strict'

const fs   = require('fs')
const path = require('path')
const rl   = require('readline')

const AUTH_DIR = './auth'
const ENV_FILE = '.env'

// ── Baca auth ─────────────────────────────────────────────────────────────────
if (!fs.existsSync(AUTH_DIR)) {
  console.error('❌ Folder ./auth tidak ditemukan.')
  console.error('   Jalankan bot dulu (npm start) dan scan QR sampai Connected.')
  process.exit(1)
}

const files = fs.readdirSync(AUTH_DIR)
if (files.length === 0) {
  console.error('❌ Folder ./auth kosong.')
  console.error('   Jalankan bot dulu (npm start) dan scan QR sampai Connected.')
  process.exit(1)
}

const data = {}
for (const file of files) {
  try {
    data[file] = JSON.parse(fs.readFileSync(path.join(AUTH_DIR, file), 'utf8'))
  } catch {
    data[file] = fs.readFileSync(path.join(AUTH_DIR, file), 'utf8')
  }
}

const WA_AUTH_DATA = Buffer.from(JSON.stringify(data)).toString('base64')

// ── Baca .env yang sudah ada (kalau ada) ─────────────────────────────────────
let existingEnv = {}
if (fs.existsSync(ENV_FILE)) {
  const lines = fs.readFileSync(ENV_FILE, 'utf8').split('\n')
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const idx = trimmed.indexOf('=')
    if (idx === -1) continue
    existingEnv[trimmed.substring(0, idx)] = trimmed.substring(idx + 1)
  }
}

// ── Minta MY_JID kalau belum ada ─────────────────────────────────────────────
function askMyJid() {
  return new Promise(resolve => {
    if (existingEnv.MY_JID) {
      console.log(`ℹ️  MY_JID sudah ada di .env: ${existingEnv.MY_JID}`)
      return resolve(existingEnv.MY_JID)
    }

    const r = rl.createInterface({ input: process.stdin, output: process.stdout })
    r.question('📱 Masukkan nomermu (contoh: 628XXXXXXXXXX): ', answer => {
      r.close()
      let jid = answer.trim()
      // Hapus + di depan kalau ada
      jid = jid.replace(/^\+/, '')
      // Hapus 0 di depan dan ganti dengan 62 kalau masih lokal
      if (jid.startsWith('0')) jid = '62' + jid.substring(1)
      // Tambah @s.whatsapp.net kalau belum ada
      if (!jid.includes('@')) jid = jid + '@s.whatsapp.net'
      resolve(jid)
    })
  })
}

async function main() {
  const myJid   = await askMyJid()
  const prefix  = existingEnv.PREFIX  || '!'
  const port    = existingEnv.PORT    || '3000'
  const adminJids = existingEnv.ADMIN_JIDS || myJid

  // ── Tulis .env ───────────────────────────────────────────────────────────
  const envContent = [
    `# WA Bot — Environment Variables`,
    `# File ini TIDAK boleh di-commit ke GitHub (sudah ada di .gitignore)`,
    ``,
    `# Nomermu dalam format internasional + @s.whatsapp.net`,
    `MY_JID=${myJid}`,
    ``,
    `# Admin yang boleh pakai perintah bot (pisah koma kalau lebih dari satu)`,
    `ADMIN_JIDS=${adminJids}`,
    ``,
    `# Prefix perintah bot (default: !)`,
    `PREFIX=${prefix}`,
    ``,
    `# Port health server (default: 3000)`,
    `PORT=${port}`,
    ``,
    `# Session WhatsApp (di-generate otomatis, jangan edit manual)`,
    `WA_AUTH_DATA=${WA_AUTH_DATA}`,
  ].join('\n')

  fs.writeFileSync(ENV_FILE, envContent)
  console.log(`\n✅ File .env berhasil dibuat/diperbarui!\n`)

  // ── Instruksi Koyeb ──────────────────────────────────────────────────────
  console.log('═'.repeat(60))
  console.log('📋 SALIN INI KE ENVIRONMENT VARIABLES KOYEB:')
  console.log('═'.repeat(60))
  console.log(`MY_JID=${myJid}`)
  console.log(`ADMIN_JIDS=${adminJids}`)
  console.log(`PREFIX=${prefix}`)
  console.log(`PORT=${port}`)
  console.log(`WA_AUTH_DATA=${WA_AUTH_DATA}`)
  console.log('═'.repeat(60))
  console.log('\n✅ Selesai! Paste nilai-nilai di atas ke Koyeb dashboard → Service → Environment Variables')
}

main().catch(err => {
  console.error('❌ Error:', err.message)
  process.exit(1)
})
