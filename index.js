'use strict'

// Load .env saat development lokal (di Koyeb env diset langsung, dotenv diabaikan)
require('dotenv').config()

const {
  default: makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  downloadContentFromMessage,
  DisconnectReason,
  normalizeMessageContent,
  getContentType
} = require('@pontalabs/baileys')

const qrcode        = require('qrcode-terminal')
const { toDataURL } = require('qrcode')
const P             = require('pino')
const fs            = require('fs')
const path          = require('path')
const http          = require('http')
const {
  checkFFmpeg,
  toStickerBufferFast,
  toOpusOgg,
  extractAudioFromVideo,
  isAnimatedMime,
} = require('./media')

// ── Konfigurasi ──────────────────────────────────────────────────────────────
const MY_JID   = process.env.MY_JID   || ''
const PORT     = parseInt(process.env.PORT) || 8080   // Koyeb default: 8080
const PREFIX   = process.env.PREFIX   || '!'
const AUTH_DIR = './auth'
const LOG_FILE = 'bot.log'

// Validasi wajib
if (!MY_JID) {
  console.error('❌ MY_JID belum diset! Isi di file .env atau environment variable Koyeb.')
  console.error('   Contoh: MY_JID=628XXXXXXXXXX@s.whatsapp.net')
  process.exit(1)
}

// Admin yang boleh pakai perintah.
// Format: 628xxx@s.whatsapp.net, pisah koma kalau lebih dari satu.
const ADMIN_JIDS = new Set(
  (process.env.ADMIN_JIDS || MY_JID)
    .split(',').map(j => j.trim()).filter(Boolean)
)

// ── Cleanup log ───────────────────────────────────────────────────────────────
if (fs.existsSync(LOG_FILE)) fs.writeFileSync(LOG_FILE, '')

// ── Restore session (Koyeb) ───────────────────────────────────────────────────
if (process.env.WA_AUTH_DATA) {
  if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true })
  try {
    const files = JSON.parse(Buffer.from(process.env.WA_AUTH_DATA, 'base64').toString('utf8'))
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(AUTH_DIR, name), JSON.stringify(content))
    }
    console.log('[AUTH] ✅ Session dipulihkan')
  } catch (e) {
    console.error('[AUTH] ❌ Gagal decode WA_AUTH_DATA:', e.message)
  }
}

// ── Health server + Auto self-ping ────────────────────────────────────────────
let waConnected = false
const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ ok: waConnected, ts: new Date().toISOString() }))
}).listen(PORT, () => console.log(`[HTTP] ✅ Port ${PORT}`))

// Self-ping setiap 4 menit biar Koyeb tidak sleep
// Juga bisa tambah PING_URL di env untuk ping URL publik Koyeb-mu
const PING_URL = process.env.PING_URL || null
setInterval(() => {
  const url = PING_URL || `http://localhost:${PORT}/`
  http.get(url, (res) => {
    res.resume() // buang response body
  }).on('error', () => {}) // silent error
}, 4 * 60 * 1000)

// ── Logger ───────────────────────────────────────────────────────────────────
function log(text) {
  const line = `[${new Date().toISOString()}] ${text}`
  console.log(line)
  fs.appendFileSync(LOG_FILE, line + '\n')
}

// ── State ─────────────────────────────────────────────────────────────────────
const pendingCustom  = new Map()
const processing     = new Set()
const pendingViewOnce = new Map() // msgId → { mediaNode, type, name, waktu }
const PENDING_TTL    = 2 * 60 * 1000
const VO_TTL         = 5 * 60 * 1000 // 5 menit tunggu URL viewonce

// ── isAllowed ─────────────────────────────────────────────────────────────────
// Admin = JID yang ada di ADMIN_JIDS (strip device suffix)
function normalizeJid(jid) {
  if (!jid) return ''
  return jid.replace(/:\d+@/, '@').trim()
}

function isAllowed(jid) {
  if (!jid) return false
  const bare = normalizeJid(jid)
  return ADMIN_JIDS.has(bare) || ADMIN_JIDS.has(jid)
}

// ── parseCommand ──────────────────────────────────────────────────────────────
const CMD_RE = /^[!/.](sticker|soundsticker|ssc|s|ss|help|cancel)(?:\s+([\s\S]*))?$/i
function parseCommand(text) {
  if (typeof text !== 'string') return null
  const m = text.trim().match(CMD_RE)
  if (!m) return null
  let name = m[1].toLowerCase()
  if (name === 'ssc') name = 'soundsticker_custom'
  return { name, args: (m[2] || '').trim() }
}

// ── Helpers ───────────────────────────────────────────────────────────────────
async function streamToBuffer(stream) {
  const chunks = []
  for await (const c of stream) chunks.push(c)
  return Buffer.concat(chunks)
}

function getSenderName(msg) {
  return msg.pushName || msg.key?.remoteJid?.split('@')[0] || 'Unknown'
}

const MEDIA_KEYS = new Set([
  'imageMessage','videoMessage','audioMessage',
  'documentMessage','stickerMessage','pttMessage'
])

function extractMediaInfo(content) {
  if (!content) return null
  const type = getContentType(content)
  if (type && MEDIA_KEYS.has(type) && content[type]) {
    const node = content[type]
    // Harus punya url ATAU directPath agar bisa didownload
    if (node.url || node.directPath) {
      return { key: type, media: node, mimetype: node.mimetype || '' }
    }
  }
  // Fallback scan semua key
  for (const key of Object.keys(content)) {
    if (!MEDIA_KEYS.has(key) || !content[key]) continue
    const node = content[key]
    if (node.url || node.directPath) {
      return { key, media: node, mimetype: node.mimetype || '' }
    }
  }
  return null
}

async function downloadMedia(info) {
  const type   = info.key === 'pttMessage' ? 'audio' : info.key.replace('Message', '')
  const stream = await downloadContentFromMessage(info.media, type)
  return streamToBuffer(stream)
}

// Download langsung dari raw inner message (teknik ReyLanTra)
async function downloadRawMedia(inner) {
  const kind = inner.imageMessage ? 'image' : inner.videoMessage ? 'video' : 'audio'
  const stream = await downloadContentFromMessage(inner[kind + 'Message'], kind, {})
  return streamToBuffer(stream)
}

// Ambil quoted message (normalized)
function getQuoted(norm) {
  if (!norm) return null
  const type = getContentType(norm)
  if (!type) return null
  const ctx = norm[type]?.contextInfo
  if (!ctx?.quotedMessage) return null
  return normalizeMessageContent(ctx.quotedMessage)
}

// Ambil quoted viewonce menggunakan teknik ReyLanTra:
// cek stanzaId dan unwrap langsung tanpa normalizeMessageContent
function getQuotedViewOnceDirect(msgContent) {
  const ctx =
    msgContent?.extendedTextMessage?.contextInfo ??
    msgContent?.imageMessage?.contextInfo ??
    msgContent?.videoMessage?.contextInfo ??
    msgContent?.audioMessage?.contextInfo ??
    null
  const quoted = ctx?.quotedMessage
  if (!quoted || !ctx?.stanzaId) return null
  // unwrap manual
  let m = quoted
  while (m) {
    if (m.ephemeralMessage)             m = m.ephemeralMessage.message
    else if (m.viewOnceMessage)         m = m.viewOnceMessage.message
    else if (m.viewOnceMessageV2)       m = m.viewOnceMessageV2.message
    else if (m.viewOnceMessageV2Extension) m = m.viewOnceMessageV2Extension.message
    else break
  }
  if (m?.imageMessage || m?.videoMessage || m?.audioMessage) return m
  return null
}

// Deteksi view once
function isViewOnce(norm) {
  if (!norm) return false
  const type = getContentType(norm)
  if (!type) return false
  if (norm[type]?.viewOnce === true) return true
  return !!(norm.viewOnceMessage || norm.viewOnceMessageV2 || norm.viewOnceMessageV2Extension)
}

// Unwrap semua wrapper
function unwrapViewOnce(norm) {
  let m = norm
  for (let i = 0; i < 10; i++) {
    const inner =
      m?.viewOnceMessage?.message ||
      m?.viewOnceMessageV2?.message ||
      m?.viewOnceMessageV2Extension?.message ||
      m?.ephemeralMessage?.message ||
      m?.deviceSentMessage?.message || null
    if (!inner) break
    m = normalizeMessageContent(inner)
  }
  return m
}

function getCaption(norm) {
  try {
    const type = getContentType(norm)
    return norm?.[type]?.caption || ''
  } catch { return '' }
}

function helpText() {
  const p = PREFIX
  return [
    `*🤖 WA Bot*`,
    ``,
    `${p}s — Kirim/balas foto atau video → stiker`,
    `${p}ss — Video → stiker animasi + suara`,
    `${p}ssc — Simpan foto/video dulu, lalu kirim voice note (2 menit)`,
    `${p}cancel — Batalkan ssc aktif`,
    `${p}help — Pesan ini`,
    ``,
    `_View Once direkam otomatis — tidak perlu perintah._`
  ].join('\n')
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function startBot() {
  log('🚀 Bot dimulai')
  log(`👑 Admin: ${[...ADMIN_JIDS].join(', ')}`)

  const ffmpegOk = await checkFFmpeg()
  log(ffmpegOk ? '✅ FFmpeg tersedia' : '⚠️  FFmpeg tidak ditemukan')

  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR)
  const { version }          = await fetchLatestBaileysVersion()

  const sock = makeWASocket({ version, auth: state, logger: P({ level: 'silent' }) })

  sock.ev.on('connection.update', async ({ connection, qr, lastDisconnect }) => {
    if (qr) {
      log('📱 Scan QR:')
      qrcode.generate(qr, { small: true })
      try {
        const dataUrl = await toDataURL(qr, { scale: 8 })
        const html = `<html><body style="background:#000;display:flex;justify-content:center;align-items:center;height:100vh;margin:0"><img src="${dataUrl}"/></body></html>`
        fs.writeFileSync('qr.html', html)
        require('child_process').exec('start qr.html')
      } catch {}
    }
    if (connection === 'open')  { waConnected = true;  log('✅ Terhubung') }
    if (connection === 'close') {
      waConnected = false
      const code = lastDisconnect?.error?.output?.statusCode
      log('❌ Putus: ' + code)
      if (code !== DisconnectReason.loggedOut) startBot()
    }
  })

  sock.ev.on('creds.update', saveCreds)

  // ── Handler update pesan (viewonce media URL tersedia setelah delay) ───────
  sock.ev.on('messages.update', async (updates) => {
    for (const update of updates) {
      try {
        if (!update.update?.message) continue
        const norm = normalizeMessageContent(update.update.message)
        if (!norm) continue
        const type = getContentType(norm)
        if (!type) continue
        const node = norm[type]
        if (!node?.viewOnce) continue
        if (!node.url && !node.directPath) continue

        const msgId = update.key?.id
        const waktu = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })

        // Cek apakah ini update dari viewonce yang pending
        const pvo = msgId ? pendingViewOnce.get(msgId) : null
        const senderName = pvo?.name || 'Unknown'

        log(`📸 VIEW ONCE UPDATE (${type}) url=ADA msgId=${msgId} ✅`)

        const mediaInfo = { key: type, media: node, mimetype: node.mimetype || '' }
        const buffer    = await downloadMedia(mediaInfo)
        log(`✅ Downloaded via update (${buffer.length} bytes)`)

        const cap = [
          node.caption ? `� ${node.caption}` : null,
          `�👤 Dari: ${senderName}`,
          `📅 ${pvo?.waktu || waktu}`
        ].filter(Boolean).join('\n')

        if (type === 'imageMessage') {
          await sock.sendMessage(MY_JID, { image: buffer, caption: cap })
        } else if (type === 'videoMessage') {
          await sock.sendMessage(MY_JID, { video: buffer, caption: cap })
        } else {
          await sock.sendMessage(MY_JID, { document: buffer, fileName: 'recovered.bin', caption: cap })
        }
        log('📤 View once (update) → MY_JID ✅')
        if (msgId) pendingViewOnce.delete(msgId)
      } catch (err) {
        log('❌ Update handler error: ' + err.message)
      }
    }
  })

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return

    for (const msg of messages) {
      try {
        if (!msg.message) continue

        const from   = msg.key.remoteJid
        const fromMe = msg.key.fromMe === true
        const waktu  = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })
        const name   = getSenderName(msg)

        // ── Tentukan siapa pengirim sebenarnya ───────────────────────────
        // fromMe=true  → dikirim dari nomer bot (via app WA atau bot sendiri)
        // fromMe=false → dikirim orang lain
        // Di grup: participant = JID pengirim, remoteJid = JID grup
        // Di DM:   participant = kosong, remoteJid = JID pengirim
        const rawSender = fromMe
          ? MY_JID
          : (msg.key.participant ? normalizeJid(msg.key.participant) : normalizeJid(from))
        
        // Apakah pengirim adalah admin?
        const senderIsAdmin = isAllowed(rawSender)

        const norm    = normalizeMessageContent(msg.message)
        const msgType = getContentType(norm)

        const bodyText =
          norm?.conversation ||
          norm?.extendedTextMessage?.text ||
          norm?.[msgType]?.caption || ''

        const cmd = parseCommand(bodyText)

        // ════════════════════════════════════════════════════════════════
        // VIEW ONCE DETECTION — teknik ReyLanTra (raw) + fallback normalized
        // ════════════════════════════════════════════════════════════════

        // Teknik 1 (ReyLanTra): cek raw msg.message langsung dengan stanzaId
        const rawInner = getQuotedViewOnceDirect(msg.message)

        if (rawInner) {
          const kind = rawInner.imageMessage ? 'image' : rawInner.videoMessage ? 'video' : 'audio'
          const mediaNode = rawInner[kind + 'Message']
          const hasUrl = !!(mediaNode?.url || mediaNode?.directPath)
          log(`📸 VIEW ONCE dari ${name} (${rawSender}) [raw] kind=${kind} url=${hasUrl ? 'ADA' : 'KOSONG'} ✅`)

          if (!hasUrl) {
            const msgId = msg.key?.id
            if (msgId) {
              pendingViewOnce.set(msgId, { name, waktu, timestamp: Date.now() })
              setTimeout(() => pendingViewOnce.delete(msgId), VO_TTL)
              log(`⏳ Viewonce URL kosong, menunggu update (msgId=${msgId})`)
            }
          } else {
            try {
              const buffer = await downloadRawMedia(rawInner)
              log(`✅ Downloaded (${buffer.length} bytes)`)
              const cap = [
                mediaNode.caption ? `📝 ${mediaNode.caption}` : null,
                `👤 Dari: ${name}`,
                `📅 ${waktu}`
              ].filter(Boolean).join('\n')

              if (kind === 'image') {
                await sock.sendMessage(MY_JID, { image: buffer, caption: cap })
              } else if (kind === 'video') {
                await sock.sendMessage(MY_JID, { video: buffer, caption: cap })
              } else {
                await sock.sendMessage(MY_JID, { audio: buffer, mimetype: mediaNode.mimetype || 'audio/ogg; codecs=opus', ptt: mediaNode.ptt || false })
              }
              log('📤 View once → MY_JID ✅')
            } catch (e) {
              log('❌ Download viewonce error: ' + e.message)
            }
          }
          if (!cmd) continue
        } else {
          // Teknik 2: fallback normalized (untuk viewonce langsung di pesan, bukan quoted)
          const directViewOnce = isViewOnce(norm) ? unwrapViewOnce(norm) : null
          const quotedMsg  = getQuoted(norm)
          const quotedVO   = (quotedMsg && isViewOnce(quotedMsg)) ? unwrapViewOnce(quotedMsg) : null
          const voTarget   = directViewOnce || quotedVO

          if (voTarget) {
            const type = getContentType(voTarget)
            const node = voTarget?.[type] || {}
            log(`📸 VIEW ONCE dari ${name} (${rawSender}) [norm] type=${type} url=${node.url ? 'ADA' : 'KOSONG'} ✅`)
            const mediaInfo = extractMediaInfo(voTarget)

            if (!mediaInfo) {
              const msgId = msg.key?.id
              if (msgId) {
                pendingViewOnce.set(msgId, { name, waktu, timestamp: Date.now() })
                setTimeout(() => pendingViewOnce.delete(msgId), VO_TTL)
                log(`⏳ Viewonce URL kosong, menunggu update (msgId=${msgId})`)
              }
            } else {
              const buffer = await downloadMedia(mediaInfo)
              log(`✅ Downloaded (${buffer.length} bytes)`)
              const cap = [
                getCaption(voTarget) ? `📝 ${getCaption(voTarget)}` : null,
                `👤 Dari: ${name}`,
                `📅 ${waktu}`
              ].filter(Boolean).join('\n')

              if (mediaInfo.key === 'imageMessage') {
                await sock.sendMessage(MY_JID, { image: buffer, caption: cap })
              } else if (mediaInfo.key === 'videoMessage') {
                await sock.sendMessage(MY_JID, { video: buffer, caption: cap })
              } else {
                await sock.sendMessage(MY_JID, { document: buffer, fileName: 'recovered.bin', caption: cap })
              }
              log('📤 View once → MY_JID ✅')
            }
            if (!cmd) continue
          }
        }

        // ════════════════════════════════════════════════════════════════
        // PERINTAH + PENDING SSC
        // Hanya admin yang boleh. Non-admin → diam saja.
        // ════════════════════════════════════════════════════════════════
        if (!cmd && !senderIsAdmin) continue   // bukan perintah dan bukan admin → skip
        if (!senderIsAdmin) continue           // ada cmd tapi bukan admin → diam

        const pendingKey = rawSender
        const pending    = pendingCustom.get(pendingKey)

        // ── Cek pending ssc: pesan audio berikutnya ───────────────────
        // Harus dicek SEBELUM `if (!cmd) continue` karena voice note tidak
        // punya caption/perintah — cmd akan null
        const isAudioMsg = msgType === 'audioMessage' || msgType === 'pttMessage'
        if (pending && isAudioMsg && (Date.now() - pending.timestamp) < PENDING_TTL) {
          log(`🎵 Custom audio diterima dari ${name}`)
          pendingCustom.delete(pendingKey)
          const audioInfo = extractMediaInfo(norm)
          if (!audioInfo) {
            await sock.sendMessage(MY_JID, { text: '❌ Audio tidak valid.' })
            continue
          }
          await sock.sendMessage(from, { text: '⏳ Memproses soundsticker...' }, { quoted: msg })
          try {
            const [stickerBuf, audioBuf] = await Promise.all([
              toStickerBufferFast(pending.buffer, pending.mimetype),
              downloadMedia(audioInfo).then(b => toOpusOgg(b, audioInfo.mimetype))
            ])
            await sock.sendMessage(from, {
              audioSticker: {
                sticker: stickerBuf,
                audio: audioBuf,
                animated: isAnimatedMime(pending.mimetype),
                seconds: 15
              }
            }, { quoted: msg })
            log('✅ Soundsticker custom terkirim')
          } catch (e) {
            log('❌ SSC error: ' + e.message)
            await sock.sendMessage(MY_JID, { text: `❌ SSC gagal: ${e.message}` })
            await sock.sendMessage(from, { text: '❌ Gagal memproses. Coba kirim ulang voice note.' }, { quoted: msg })
            // Simpan ulang pending biar bisa coba lagi
            pendingCustom.set(pendingKey, { ...pending, timestamp: Date.now() })
          }
          continue
        }
        if (pending && (Date.now() - pending.timestamp) >= PENDING_TTL) {
          pendingCustom.delete(pendingKey)
        }

        // Bukan audio pending dan bukan perintah → skip
        if (!cmd) continue

        log(`📌 [${cmd.name}] dari ${name}`)

        // ── !help ─────────────────────────────────────────────────────
        if (cmd.name === 'help') {
          await sock.sendMessage(from, { text: helpText() }, { quoted: msg })
          continue
        }

        // ── !cancel ───────────────────────────────────────────────────
        if (cmd.name === 'cancel') {
          if (pendingCustom.has(pendingKey)) {
            pendingCustom.delete(pendingKey)
            await sock.sendMessage(from, { text: '✅ Dibatalkan.' }, { quoted: msg })
          } else {
            await sock.sendMessage(from, { text: 'Tidak ada yang aktif.' }, { quoted: msg })
          }
          continue
        }

        // ── Ambil media: quoted → fallback pesan itu sendiri ──────────
        // "pesan itu sendiri" = media yang dikirim bersamaan dengan perintah
        // "quoted" = media yang di-reply
        const quotedForCmd  = getQuoted(norm)
        const targetContent = quotedForCmd || norm
        const mediaInfo     = extractMediaInfo(targetContent)

        const isSticker      = cmd.name === 'sticker' || cmd.name === 's'
        const isSoundsticker = cmd.name === 'soundsticker' || cmd.name === 'ss'
        const isSsc          = cmd.name === 'soundsticker_custom'

        if (!mediaInfo && (isSticker || isSoundsticker || isSsc)) {
          const alias = cmd.name === 'soundsticker_custom' ? 'ssc' : cmd.name
          await sock.sendMessage(from, {
            text: `❌ Kirim atau balas foto/video dengan *${PREFIX}${alias}*`
          }, { quoted: msg })
          continue
        }

        // ── Anti-bentrok ──────────────────────────────────────────────
        if (processing.has(pendingKey)) {
          await sock.sendMessage(from, { text: '⏳ Masih proses sebelumnya, tunggu sebentar.' }, { quoted: msg })
          continue
        }

        // ── !s ────────────────────────────────────────────────────────
        if (isSticker) {
          if (!ffmpegOk && isAnimatedMime(mediaInfo.mimetype)) {
            await sock.sendMessage(from, { text: '❌ FFmpeg tidak ada — hanya foto yang didukung.' }, { quoted: msg })
            continue
          }
          processing.add(pendingKey)
          await sock.sendMessage(from, { text: '⏳ Membuat stiker...' }, { quoted: msg })
          try {
            const stickerBuf = await toStickerBufferFast(await downloadMedia(mediaInfo), mediaInfo.mimetype)
            await sock.sendMessage(from, { sticker: stickerBuf }, { quoted: msg })
            log('✅ Stiker terkirim')
          } finally { processing.delete(pendingKey) }
          continue
        }

        // ── !ss ───────────────────────────────────────────────────────
        if (isSoundsticker) {
          if (!ffmpegOk) {
            await sock.sendMessage(from, { text: '❌ FFmpeg tidak tersedia.' }, { quoted: msg })
            continue
          }
          processing.add(pendingKey)
          await sock.sendMessage(from, { text: '⏳ Memproses stiker + suara...' }, { quoted: msg })
          try {
            const buf      = await downloadMedia(mediaInfo)
            const animated = isAnimatedMime(mediaInfo.mimetype)
            const [stickerBuf, rawAudio] = await Promise.all([
              toStickerBufferFast(buf, mediaInfo.mimetype),
              animated ? extractAudioFromVideo(buf, mediaInfo.mimetype) : Promise.resolve(null)
            ])
            if (!rawAudio) {
              await sock.sendMessage(from, { sticker: stickerBuf }, { quoted: msg })
              await sock.sendMessage(from, { text: '⚠️ Video tidak punya audio — stiker biasa.' })
              log('✅ Stiker (tanpa audio)')
            } else {
              const opusBuf = await toOpusOgg(rawAudio, 'audio/ogg')
              await sock.sendMessage(from, {
                audioSticker: { sticker: stickerBuf, audio: opusBuf, animated, seconds: 15 }
              }, { quoted: msg })
              log('✅ Soundsticker terkirim')
            }
          } finally { processing.delete(pendingKey) }
          continue
        }

        // ── !ssc ──────────────────────────────────────────────────────
        if (isSsc) {
          if (!ffmpegOk) {
            await sock.sendMessage(from, { text: '❌ FFmpeg tidak tersedia.' }, { quoted: msg })
            continue
          }
          processing.add(pendingKey)
          try {
            const buf = await downloadMedia(mediaInfo)
            pendingCustom.set(pendingKey, {
              buffer: buf, mimetype: mediaInfo.mimetype,
              chatJid: from, timestamp: Date.now()
            })
          } finally { processing.delete(pendingKey) }
          await sock.sendMessage(from, {
            text: `✅ Media disimpan!\nKirim *voice note* dalam *2 menit*.\n${PREFIX}cancel untuk batal.`
          }, { quoted: msg })
          log(`⏳ Menunggu audio dari ${name}`)
          continue
        }

      } catch (err) {
        log('❌ Error: ' + err.message)
        // Semua error dikirim ke MY_JID (nomer pribadi), bukan ke chat asal
        try { await sock.sendMessage(MY_JID, { text: `❌ Bot Error:\n${err.message}` }) } catch {}
      }
    }
  })
}

startBot()
