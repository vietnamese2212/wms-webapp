// Cầu nối đầu đọc Cognex DataMan → app WMS trên CÙNG máy tính (trang /wms/multi-scan).
// Trình duyệt không nói chuyện được với đầu đọc (TCP cổng 23, lệnh DMCC) nên chương trình này chụp hình và đưa qua HTTP.
//   node scripts/cognex/bridge.mjs            (đổi địa chỉ: COGNEX_HOST=… · cho thêm trang web: COGNEX_ORIGINS=https://a,https://b)
// - Chỉ nghe trên 127.0.0.1; chỉ trang trong danh sách origin mới đọc được hình.
// - Chỉ đổi cấu hình ở bộ nhớ tạm của đầu đọc (không CONFIG.SAVE): rút điện là về cấu hình gốc, nối lại thì tự nạp.
// - Không ai xin hình quá 3 giây thì thôi chụp, để Setup Tool dùng được đầu đọc.
import http from 'node:http'
import net from 'node:net'

const HOST = process.env.COGNEX_HOST || '192.100.100.20'
const PORT = Number(process.env.COGNEX_BRIDGE_PORT || 8362)
const ORIGINS = new Set(['http://localhost:5173', 'http://127.0.0.1:5173', ...(process.env.COGNEX_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)])
const IDLE_MS = 3000
const sleep = ms => new Promise(r => setTimeout(r, ms))
const log = (...a) => console.log(new Date().toLocaleTimeString('vi-VN'), ...a)

let frame = null, frameId = 0, state = 'CONNECTING', lastAsk = 0
let want = { exposure: 15000, gain: 4 }
let waiters = []
const wake = () => { const w = waiters; waiters = []; w.forEach(f => f()) }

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
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ state, frameId, ...want }))
    return
  }
  if (req.method === 'POST' && url.pathname === '/camera') {
    const exposure = num(url.searchParams.get('exposure'), 100, 100000), gain = num(url.searchParams.get('gain'), 1, 31)
    want = { exposure: Math.round(exposure ?? want.exposure), gain: gain ?? want.gain }
    res.writeHead(204).end()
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
  async grab() {
    this.wantImage = true
    this.sock.write('||>TRIGGER ON\r\n||>IMAGE.SEND\r\n')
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
  'SETUP.PROG-TARGET 0', 'SETUP.ENABLE ON', 'CAMERA.AUTO-REGULATION OFF', 'IMAGE.SIZE 0', 'IMAGE.FORMAT 0',   // BMP: đầu đọc khỏi nén, 6 khung/s thay vì 3, ảnh không mất nét
  'DECODER.TIMEOUT 20']   // app tự tìm mã trong hình, không chờ đầu đọc giải
const connect = () => new Promise(r => {
  const s = net.connect({ host: HOST, port: 23 })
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
  let cur = {}, miss = 0
  while (!rd.dead && miss < 4) {
    if (Date.now() - lastAsk > IDLE_MS) { await sleep(80); continue }
    if (cur.exposure !== want.exposure) { await rd.cmd('SET CAMERA.EXPOSURE ' + want.exposure); cur.exposure = want.exposure }
    if (cur.gain !== want.gain) { await rd.cmd('SET CAMERA.GAIN ' + want.gain.toFixed(2)); cur.gain = want.gain }
    const img = await rd.grab()
    if (!img) { miss++; continue }
    miss = 0; frame = img; frameId++; wake()
  }
  log('mất kết nối đầu đọc'); state = 'NO_DEVICE'; frame = null; sock.destroy(); wake(); await sleep(1000)
}
