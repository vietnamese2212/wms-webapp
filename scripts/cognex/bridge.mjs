// Cầu nối đầu đọc Cognex DataMan → app WMS trên CÙNG máy tính (trang /wms/multi-scan).
// Trình duyệt không nói chuyện được với đầu đọc (TCP cổng 23, lệnh DMCC) nên chương trình này chụp hình và đưa qua HTTP.
//   node scripts/cognex/bridge.mjs            (đổi địa chỉ: COGNEX_HOST=… · cho thêm trang web: COGNEX_ORIGINS=https://a,https://b)
//   Đo 20/12 (không có mã trong khung, mỗi lần giải chạy hết thời hạn): hình mỗi 300 ms cỡ nửa (640×512) + giải 40 ms ≈ 13 lần giải/s, ~3 hình/s;
//   hình cỡ đủ mỗi 180 ms + giải 80 ms chỉ 5 lần/s. Cần hình nét đủ cho app tự tìm mã (tem đứng yên, xa): COGNEX_IMG_SIZE=0.
//   COGNEX_IMG_MS (khoảng cách giữa hai hình) · COGNEX_DECODE_MS (thời hạn đầu đọc giải mỗi lần chụp).
// - Chỉ nghe trên 127.0.0.1; chỉ trang trong danh sách origin mới đọc được hình.
// - Chỉ đổi cấu hình ở bộ nhớ tạm của đầu đọc (không CONFIG.SAVE): rút điện là về cấu hình gốc, nối lại thì tự nạp.
// - Không ai xin hình quá 3 giây thì thôi chụp, để Setup Tool dùng được đầu đọc.
// - 20/12: đầu đọc TỰ GIẢI MÃ mỗi lần chụp (~10–15 lần/s) và đẩy mã qua /codes; hình cho màn xem chỉ gửi ~5 tấm/s.
//   Lý do: tem chạy qua (pallet 5–10 km/h) chỉ nằm trong khung 0,1–0,2 s — gửi cả hình về app giải thì chỉ ~6 hình/s, hụt mã.
import http from 'node:http'
import net from 'node:net'

const HOST = process.env.COGNEX_HOST || '192.100.100.20'
const DMCC_PORT = Number(process.env.COGNEX_DMCC_PORT || 23)   // đổi được để thử với đầu đọc giả (scripts/cognex/fake-reader.mjs)
const PORT = Number(process.env.COGNEX_BRIDGE_PORT || 8362)
// Trang được đọc hình / mã: app chạy tại máy + các địa chỉ app trên mạng (20/12: dùng Cognex ngay trong app thật, khỏi chạy app tại máy).
const ORIGINS = new Set(['http://localhost:5173', 'http://127.0.0.1:5173',
  'https://wms-webapp-git-dev-mal-6b47.vercel.app', 'https://wms-webapp-opal.vercel.app', 'https://supplyc.mal.com.vn',
  ...(process.env.COGNEX_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)])
const IDLE_MS = 3000
const sleep = ms => new Promise(r => setTimeout(r, ms))
const log = (...a) => console.log(new Date().toLocaleTimeString('vi-VN'), ...a)

let frame = null, frameId = 0, state = 'CONNECTING', lastAsk = 0
let want = { exposure: 15000, gain: 4 }
let waiters = []
const wake = () => { const w = waiters; waiters = []; w.forEach(f => f()) }
const NOREAD = 'NoReading', IMG_EVERY_MS = Number(process.env.COGNEX_IMG_MS || 300)
let shots = 0                                     // số lần chụp + giải (đo tốc độ qua /state)
let codes = [], codeSeq = 0                       // mã đầu đọc tự giải: { seq, text, t } — t = giờ giải xong (khung Đo tốc độ của app)
let codeWaiters = []
const pushCode = text => { codes.push({ seq: ++codeSeq, text, t: Date.now() }); if (codes.length > 300) codes = codes.slice(-200); const w = codeWaiters; codeWaiters = []; w.forEach(f => f()) }

// ── HTTP ──────────────────────────────────────────────────────────────────────
const num = (v, lo, hi) => { const n = Number(v); return v !== null && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null }
http.createServer(async (req, res) => {
  const origin = req.headers.origin
  if (origin && !ORIGINS.has(origin)) { res.writeHead(403).end(); return }
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Private-Network', 'true')
    res.setHeader('Access-Control-Expose-Headers', 'X-Frame-Id')
  }
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Cross-Origin-Resource-Policy', origin ? 'cross-origin' : 'same-origin')
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST' }).end(); return }
  const url = new URL(req.url, 'http://x')
  if (req.method === 'GET' && url.pathname === '/state') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ state, frameId, shots, codeSeq, ...want }))
    return
  }
  if (req.method === 'POST' && url.pathname === '/camera') {
    const exposure = num(url.searchParams.get('exposure'), 100, 100000), gain = num(url.searchParams.get('gain'), 1, 31)
    want = { exposure: Math.round(exposure ?? want.exposure), gain: gain ?? want.gain }
    res.writeHead(204).end()
    return
  }
  if (req.method === 'GET' && url.pathname === '/codes') {       // chờ tới khi có mã mới hơn `after` (tối đa 2,5 s)
    const after = Number(url.searchParams.get('after')) || 0
    const until = Date.now() + 2500
    lastAsk = Date.now()
    while (codeSeq <= after && Date.now() < until && !req.destroyed) {
      lastAsk = Date.now()
      await Promise.race([new Promise(r => codeWaiters.push(r)), sleep(250)])
    }
    const fresh = after > codeSeq ? [] : codes.filter(c => c.seq > after)   // cầu nối khởi động lại ⇒ seq về 0
    // codes: bản cũ (app đã triển khai đọc); hits + shots + now: khung Đo tốc độ (giờ từng lần đọc, số lần chụp để tính lần chụp/giây)
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ seq: codeSeq, codes: fresh.map(c => c.text),
      hits: fresh.map(c => ({ text: c.text, t: c.t })), shots, now: Date.now(), state }))
    return
  }
  if (req.method === 'GET' && url.pathname === '/frame') {       // chờ tới khi có hình mới hơn `after`
    const after = Number(url.searchParams.get('after')) || 0
    const until = Date.now() + 2500
    lastAsk = Date.now()
    while (!(frame && frameId > after) && Date.now() < until && !req.destroyed) {
      lastAsk = Date.now()
      await Promise.race([new Promise(r => waiters.push(r)), sleep(250)])
    }
    if (!frame || frameId <= after) { res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ state })); return }
    res.writeHead(200, { 'Content-Type': 'image/bmp', 'X-Frame-Id': String(frameId) }).end(frame)
    return
  }
  res.writeHead(404).end()
}).on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Cổng ${PORT} đang bận — cầu nối đã chạy sẵn rồi?` : e.message); process.exit(1) })
  .listen(PORT, '127.0.0.1', () => log(`cầu nối Cognex chạy ở http://localhost:${PORT}, đầu đọc ${HOST}`))

// ── Đầu đọc (DMCC) ────────────────────────────────────────────────────────────
// Khung trả lời khi COM.DMCC-RESPONSE 1: `||[0]<nội dung>\r\n` = trả lời lệnh · `||[1]<mã>\r\n` = kết quả đọc.
// IMAGE.SEND: nội dung là SỐ BYTE, rồi tới đúng bấy nhiêu byte ảnh.
class Reader {
  constructor(sock) {
    this.sock = sock; this.chunks = []; this.len = 0; this.queue = []; this.waiter = null; this.dead = false
    sock.setNoDelay(true)
    sock.on('data', d => { this.chunks.push(d); this.len += d.length; if (this.len >= (this.need || 0)) this.parse() })
    const end = () => { this.dead = true; this.waiter?.(null) }
    sock.on('close', end); sock.on('error', end)
  }
  parse() {
    let b = Buffer.concat(this.chunks)
    this.need = 0
    for (;;) {
      const i = b.indexOf('||['), e = i < 0 ? -1 : b.indexOf('\r\n', i)
      if (e < 0) break
      const m = b.subarray(i, e).toString('latin1').match(/^\|\|\[(\d+)\](.*)$/)
      const n = m && this.wantImage && m[1] === '0' && /^\d{4,}$/.test(m[2]) ? Number(m[2]) : 0
      if (n) {
        if (b.length < e + 2 + n) { this.need = e + 2 + n; break }
        this.wantImage = false
        this.queue.push({ image: Buffer.from(b.subarray(e + 2, e + 2 + n)) })
        b = b.subarray(e + 2 + n)
      } else { this.queue.push({ status: m?.[1], text: m?.[2] }); b = b.subarray(e + 2) }
    }
    this.chunks = [b]; this.len = b.length
    if (this.queue.length) this.waiter?.(this.queue.shift())
  }
  next(ms) {
    if (this.queue.length) return Promise.resolve(this.queue.shift())
    if (this.dead) return Promise.resolve(null)
    return new Promise(r => {
      const t = setTimeout(() => this.waiter?.(null), ms)
      this.waiter = v => { clearTimeout(t); this.waiter = null; r(v) }
    })
  }
  async cmd(c) { this.sock.write(`||>${c}\r\n`); return this.next(1000) }
  /** Chụp + đầu đọc tự giải: trả mã, NOREAD, hoặc null khi mất trả lời. */
  async trigger() {
    this.sock.write('||>TRIGGER ON\r\n')
    for (let i = 0; i < 4; i++) {
      const ev = await this.next(1000)
      if (!ev) return null
      if (ev.status === '1') return ev.text ?? NOREAD
    }
    return null
  }
  /** Ảnh của lần chụp gần nhất. */
  async image() {
    this.wantImage = true
    this.sock.write('||>IMAGE.SEND\r\n')
    for (let i = 0; i < 4; i++) {
      const ev = await this.next(2000)
      if (!ev) return null
      if (ev.image) return ev.image
    }
    return null
  }
}
// Đầu đọc chạy luân phiên 3 bộ thiết lập, lệnh SET chỉ vào bộ PROG-TARGET ⇒ chỉ để lại bộ 0 thì phơi sáng mới ăn.
const SETUP = ['LIVEIMG.MODE 0', 'SETUP.START-WITH-SETUP 0', 'SETUP.PROG-TARGET 1', 'SETUP.ENABLE OFF', 'SETUP.PROG-TARGET 2', 'SETUP.ENABLE OFF',
  'SETUP.PROG-TARGET 0', 'SETUP.ENABLE ON', 'CAMERA.AUTO-REGULATION OFF', 'IMAGE.SIZE ' + (process.env.COGNEX_IMG_SIZE || '1'), 'IMAGE.FORMAT 0',   // BMP: đầu đọc khỏi nén, nhanh hơn JPEG, ảnh không mất nét
  'SYMBOL.QR ON', 'SYMBOL.DATAMATRIX ON',
  'DECODER.TIMEOUT ' + (process.env.COGNEX_DECODE_MS || '40')]   // đầu đọc tự giải mỗi lần chụp; thời hạn ngắn = chụp được nhiều lần/giây
const connect = () => new Promise(r => {
  const s = net.connect({ host: HOST, port: DMCC_PORT })
  const t = setTimeout(() => { s.destroy(); r(null) }, 2500)
  s.once('connect', () => { clearTimeout(t); r(s) })
  s.once('error', () => { clearTimeout(t); r(null) })
})
for (;;) {
  const sock = await connect()
  if (!sock) { if (state !== 'NO_DEVICE') log('không thấy đầu đọc — kiểm tra điện, dây mạng'); state = 'NO_DEVICE'; wake(); await sleep(1500); continue }
  const rd = new Reader(sock)
  await sleep(300); rd.queue = []; rd.chunks = []; rd.len = 0
  await rd.cmd('SET COM.DMCC-RESPONSE 1')
  for (const c of SETUP) await rd.cmd('SET ' + c)
  log('đã nối đầu đọc'); state = 'READY'
  let cur = {}, miss = 0, lastImg = 0, lastPing = Date.now()
  while (!rd.dead && miss < 4) {
    // Nghỉ (không màn nào mở Cognex): hỏi thăm đầu đọc mỗi 5 s. 21/12: nghỉ ~50 phút thì phiên DMCC chết ngầm (không báo đóng) ⇒
    // khi app mở lại, mấy giây đầu chụp không trả lời, tem đặt trước camera mà không quét. Không trả lời ⇒ nối lại ngay.
    if (Date.now() - lastAsk > IDLE_MS) {
      if (Date.now() - lastPing > 5000) { lastPing = Date.now(); if (!(await rd.cmd('GET CAMERA.GAIN'))) { log('đầu đọc không trả lời khi nghỉ — nối lại'); break } }
      await sleep(80); continue
    }
    if (cur.exposure !== want.exposure) { await rd.cmd('SET CAMERA.EXPOSURE ' + want.exposure); cur.exposure = want.exposure }
    if (cur.gain !== want.gain) { await rd.cmd('SET CAMERA.GAIN ' + want.gain.toFixed(2)); cur.gain = want.gain }
    const code = await rd.trigger()
    if (code === null) { miss++; continue }
    miss = 0; shots++
    if (code && code !== NOREAD) pushCode(code)
    if (Date.now() - lastImg < IMG_EVERY_MS) continue
    const img = await rd.image()
    if (!img) { miss++; continue }
    lastImg = Date.now(); frame = img; frameId++; wake()
  }
  log('mất kết nối đầu đọc'); state = 'NO_DEVICE'; frame = null; sock.destroy(); wake(); await sleep(1000)
}
