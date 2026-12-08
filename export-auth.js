'use strict'

/**
 * export-auth.js
 * Jalankan setelah bot login lokal: npm run export-auth
 * Akan membuat .env lengkap dan print nilai untuk Koyeb.
 */

const fs   = require('fs')
const path = require('path')
const zlib = require('zlib')
const rl   = require('readline')

const AUTH_DIR = './auth'
const ENV_FILE = '.env'

// ── Validasi folder auth ──────────────────────────────────────────────────────
if (!fs.existsSync(AUTH_DIR)) {
  console.error('❌ Folder ./auth tidak ditemukan. Jalankan bot dulu (npm start) dan scan QR.')
  process.exit(1)
}
const allFiles = fs.readdirSync(AUTH_DIR)
if (!allFiles.includes('creds.json')) {
  console.error('❌ creds.json tidak ada. Pastikan bot sudah login dan terhubung.')
  process.exit(1)
}

// ── Filter file yang dibutuhkan ───────────────────────────────────────────────
const NEEDED = (name) =>
  name === 'creds.json' ||
  name.startsWith('app-state-sync-key-')

const selectedFiles = allFiles.filter(NEEDED)
console.log(`\n📂 Export ${selectedFiles.length} dari ${allFiles.length} file:`)
selectedFiles.forEach(f => {
  const size = fs.statSync(path.join(AUTH_DIR, f)).size
  console.log(`   ✓ ${f} (${(size/1024).toFixed(1)}KB)`)
})

// ── Baca dan encode ───────────────────────────────────────────────────────────
const data = {}
for (const file of selectedFiles) {
  try { data[file] = JSON.parse(fs.readFileSync(path.join(AUTH_DIR, file), 'utf8')) }
  catch { data[file] = fs.readFileSync(path.join(AUTH_DIR, file), 'utf8') }
}

const json       = JSON.stringify(data)
const WA_AUTH_DATA = Buffer.from(json, 'utf8').toString('base64')

console.log(`\n📦 Ukuran: ${(WA_AUTH_DATA.length/1024).toFixed(1)}KB`)
if (WA_AUTH_DATA.length > 65536) {
  console.warn(`⚠️  Melebihi limit Koyeb 64KB (${(WA_AUTH_DATA.length/1024).toFixed(1)}KB)`)
}

// ── Baca .env lama ────────────────────────────────────────────────────────────
let existingEnv = {}
if (fs.existsSync(ENV_FILE)) {
  for (const line of fs.readFileSync(ENV_FILE, 'utf8').split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const idx = t.indexOf('=')
    if (idx === -1) continue
    existingEnv[t.substring(0, idx)] = t.substring(idx + 1)
  }
}

// ── Tanya MY_JID ─────────────────────────────────────────────────────────────
function askMyJid() {
  return new Promise(resolve => {
    if (existingEnv.MY_JID) {
      console.log(`\nℹ️  MY_JID sudah ada: ${existingEnv.MY_JID}`)
      return resolve(existingEnv.MY_JID)
    }
    const r = rl.createInterface({ input: process.stdin, output: process.stdout })
    r.question('\n📱 Masukkan nomermu (contoh: 628XXXXXXXXXX): ', answer => {
      r.close()
      let jid = answer.trim().replace(/^\+/, '')
      if (jid.startsWith('0')) jid = '62' + jid.substring(1)
      if (!jid.includes('@')) jid += '@s.whatsapp.net'
      resolve(jid)
    })
  })
}

async function main() {
  const myJid     = await askMyJid()
  const prefix    = existingEnv.PREFIX    || '!'
  const port      = existingEnv.PORT      || '3000'
  const adminJids = existingEnv.ADMIN_JIDS || myJid

  // ── Tulis .env ──────────────────────────────────────────────────────────────
  const envContent = [
    `# WA Bot — Environment Variables`,
    `# JANGAN commit file ini ke GitHub`,
    ``,
    `MY_JID=${myJid}`,
    `ADMIN_JIDS=${adminJids}`,
    `PREFIX=${prefix}`,
    `PORT=${port}`,
    `WA_AUTH_DATA=${WA_AUTH_DATA}`,
  ].join('\n')

  fs.writeFileSync(ENV_FILE, envContent)
  console.log(`\n✅ .env berhasil diperbarui!\n`)

  // ── Print untuk Koyeb ───────────────────────────────────────────────────────
  console.log('═'.repeat(60))
  console.log('📋 PASTE KE KOYEB → Service → Environment Variables:')
  console.log('═'.repeat(60))
  console.log(`MY_JID=${myJid}`)
  console.log(`ADMIN_JIDS=${adminJids}`)
  console.log(`PREFIX=${prefix}`)
  console.log(`PORT=8080`)
  console.log(`WA_AUTH_DATA=${WA_AUTH_DATA}`)
  console.log('═'.repeat(60))
  console.log('\n⚠️  PORT di Koyeb harus 8080 (bukan 3000)!')
  console.log('✅ Selesai!')
}

main().catch(err => { console.error('❌', err.message); process.exit(1) })
