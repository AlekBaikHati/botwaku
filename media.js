/**
 * media.js — Konversi stiker & audio menggunakan FFmpeg
 * Diadaptasi dari github.com/AlekBaikHati/bot-wa-stiker-audio (MIT License)
 */

'use strict'

const fs   = require('fs')
const os   = require('os')
const path = require('path')
const { spawn } = require('child_process')
const sharp = require('sharp')

const MAX_STICKER_BYTES  = 1 * 1024 * 1024   // 1 MiB untuk !sticker
const MAX_ANIMATED_BYTES = 500 * 1024          // 500 KiB untuk !soundsticker
const MAX_STICKER_SECS   = 15
const MAX_AUDIO_SECS     = 15

// ── Deteksi format ────────────────────────────────────────────────────────────
function isWebp(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 12
    && buf.toString('ascii', 0, 4) === 'RIFF'
    && buf.toString('ascii', 8, 12) === 'WEBP'
}

function isAnimatedMime(mimetype = '') {
  const t = mimetype.split(';', 1)[0].toLowerCase()
  return t.startsWith('video/') || t === 'image/gif'
}

function mimeToExt(mimetype = '') {
  const map = {
    'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png',
    'image/webp': '.webp', 'image/gif': '.gif',
    'video/mp4': '.mp4', 'video/3gpp': '.3gp', 'video/webm': '.webm',
    'audio/ogg': '.ogg', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a',
    'audio/wav': '.wav', 'audio/x-wav': '.wav'
  }
  return map[mimetype.split(';', 1)[0].toLowerCase()] || '.bin'
}

// ── Runner FFmpeg/FFprobe ─────────────────────────────────────────────────────
function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 45_000, killSignal: 'SIGKILL' })
    const out = []; let errTxt = ''
    child.stdout.on('data', c => out.push(c))
    child.stderr.on('data', c => { errTxt += c.toString() })
    child.on('error', e => {
      if (e.code === 'ENOENT') reject(new Error('FFmpeg tidak ditemukan. Pastikan FFmpeg ada di PATH.'))
      else reject(e)
    })
    child.on('close', code => {
      if (code === 0) resolve(Buffer.concat(out))
      else reject(new Error(`FFmpeg gagal: ${errTxt.trim().slice(0, 300) || 'exit ' + code}`))
    })
  })
}

function runFFprobe(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffprobe', args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000, killSignal: 'SIGKILL' })
    const out = []; let errTxt = ''
    child.stdout.on('data', c => out.push(c))
    child.stderr.on('data', c => { errTxt += c.toString() })
    child.on('error', e => {
      if (e.code === 'ENOENT') reject(new Error('FFprobe tidak ditemukan.'))
      else reject(e)
    })
    child.on('close', code => {
      if (code === 0) resolve(Buffer.concat(out).toString().trim())
      else reject(new Error(`FFprobe gagal: ${errTxt.trim().slice(0, 200)}`))
    })
  })
}

// ── Temp file helper ──────────────────────────────────────────────────────────
async function withTempDir(callback) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wabot-'))
  try {
    return await callback(tmpDir)
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
  }
}

// ── Cek apakah FFmpeg tersedia ────────────────────────────────────────────────
async function checkFFmpeg() {
  try {
    await runFFmpeg(['-version'])
    return true
  } catch {
    return false
  }
}

// ── Konversi ke stiker WebP ───────────────────────────────────────────────────
async function toStickerBuffer(buffer, mimetype) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('Media kosong.')

  // Kalau sudah WebP dan ukurannya oke, langsung pakai
  if (isWebp(buffer) && buffer.length <= MAX_STICKER_BYTES) return buffer

  const animated = isAnimatedMime(mimetype)
  const ext      = mimeToExt(mimetype)
  const maxBytes = animated ? MAX_ANIMATED_BYTES : MAX_STICKER_BYTES

  return withTempDir(async (tmpDir) => {
    const inputPath  = path.join(tmpDir, 'input' + ext)
    const outputPath = path.join(tmpDir, 'sticker.webp')
    fs.writeFileSync(inputPath, buffer)

    // Urutan percobaan: kualitas turun kalau ukuran masih gede
    const attempts = animated
      ? [
          { fps: 12, quality: 45, size: 512 },
          { fps: 10, quality: 35, size: 448 },
          { fps: 8,  quality: 24, size: 384 },
          { fps: 6,  quality: 16, size: 320 },
          { fps: 5,  quality: 10, size: 256 }
        ]
      : [
          { quality: 80, size: 512 },
          { quality: 55, size: 512 },
          { quality: 30, size: 512 },
          { quality: 20, size: 384 }
        ]

    for (const a of attempts) {
      const filter = animated
        ? `fps=${a.fps},scale=${a.size}:${a.size}:force_original_aspect_ratio=decrease,pad=${a.size}:${a.size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=yuva420p`
        : `scale=${a.size}:${a.size}:force_original_aspect_ratio=decrease,pad=${a.size}:${a.size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=yuva420p`

      const args = [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-i', inputPath,
        ...(animated ? ['-t', String(MAX_STICKER_SECS)] : ['-frames:v', '1']),
        '-an', '-vf', filter,
        '-c:v', 'libwebp',
        '-q:v', String(a.quality),
        '-compression_level', '2',
        ...(animated ? ['-loop', '0'] : []),
        '-f', 'webp',
        outputPath
      ]

      await runFFmpeg(args)
      const result = fs.readFileSync(outputPath)
      if (result.length <= maxBytes) return result
    }

    throw new Error(`${animated ? 'Video' : 'Gambar'} masih terlalu besar setelah dikonversi. Coba file lebih kecil/pendek.`)
  })
}

// ── Konversi audio ke Ogg/Opus ────────────────────────────────────────────────
async function toOpusOgg(buffer, mimetype) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('Audio kosong.')
  const ext = mimeToExt(mimetype)

  return withTempDir(async (tmpDir) => {
    const inputPath = path.join(tmpDir, 'input' + ext)
    fs.writeFileSync(inputPath, buffer)

    return runFFmpeg([
      '-hide_banner', '-loglevel', 'error',
      '-i', inputPath,
      '-vn', '-map', '0:a:0',
      '-t', String(MAX_AUDIO_SECS),
      '-af', 'aresample=48000:async=1:first_pts=0',
      '-c:a', 'libopus', '-b:a', '48k', '-vbr', 'on',
      '-ac', '1', '-ar', '48000', '-application', 'audio',
      '-avoid_negative_ts', 'make_zero',
      '-f', 'ogg', 'pipe:1'
    ])
  })
}

// ── Ekstrak audio dari video ──────────────────────────────────────────────────
async function extractAudioFromVideo(buffer, mimetype) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('Video kosong.')
  const ext = mimeToExt(mimetype)

  return withTempDir(async (tmpDir) => {
    const inputPath = path.join(tmpDir, 'input' + ext)
    fs.writeFileSync(inputPath, buffer)

    // Cek apakah ada audio stream
    let hasAudio = false
    try {
      const probe = await runFFprobe([
        '-v', 'error', '-select_streams', 'a:0',
        '-show_entries', 'stream=index',
        '-of', 'csv=p=0', inputPath
      ])
      hasAudio = probe.trim().length > 0
    } catch { hasAudio = false }

    if (!hasAudio) return null

    return runFFmpeg([
      '-hide_banner', '-loglevel', 'error',
      '-i', inputPath,
      '-vn', '-map', '0:a:0',
      '-t', String(MAX_AUDIO_SECS),
      '-af', 'aresample=48000:async=1:first_pts=0',
      '-c:a', 'libopus', '-b:a', '48k', '-vbr', 'on',
      '-ac', '1', '-ar', '48000', '-application', 'audio',
      '-avoid_negative_ts', 'make_zero',
      '-f', 'ogg', 'pipe:1'
    ])
  })
}

// ── Konversi CEPAT gambar statis → stiker WebP (pakai sharp, ~100ms) ─────────
// Jauh lebih cepat dari FFmpeg untuk gambar biasa (jpg/png/webp)
async function toStickerBufferFast(buffer, mimetype) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('Media kosong.')

  // Kalau sudah WebP dan ukurannya oke, langsung pakai
  if (isWebp(buffer) && buffer.length <= MAX_STICKER_BYTES) return buffer

  // Kalau video/gif, fallback ke FFmpeg
  if (isAnimatedMime(mimetype)) return toStickerBuffer(buffer, mimetype)

  // Gambar statis: pakai sharp (jauh lebih cepat)
  return sharp(buffer)
    .resize(512, 512, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 }
    })
    .webp({ quality: 80 })
    .toBuffer()
}

module.exports = { checkFFmpeg, toStickerBuffer, toStickerBufferFast, toOpusOgg, extractAudioFromVideo, isAnimatedMime, mimeToExt }
