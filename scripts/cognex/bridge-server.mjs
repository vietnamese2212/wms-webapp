// Phần HTTP DÙNG CHUNG của các cầu nối camera → app WMS (Cognex: bridge.mjs · Sentech: ../sentech/bridge.mjs).
// App (frontend/src/utils/cognexCam.ts) chỉ biết một giao thức: /state · /frame · /codes · /camera. Thêm camera mới thì dùng lại file này.
// Chỉ nghe trên 127.0.0.1; chỉ trang trong danh sách origin mới đọc được hình / mã.
import http from 'node:http'

// App chạy tại máy + các địa chỉ app trên mạng (dùng camera ngay trong app thật, khỏi chạy app tại máy).
const ORIGINS = new Set(['http://localhost:5173', 'http://127.0.0.1:5173',
  'https://wms-webapp-git-dev-mal-6b47.vercel.app', 'https://wms-webapp-opal.vercel.app', 'https://supplyc.mal.com.vn',
  ...(process.env.COGNEX_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)])
const IDLE_MS = 3000
export const sleep = ms => new Promise(r => setTimeout(r, ms))
export const log = (...a) => console.log(new Date().toLocaleTimeString('vi-VN'), ...a)
const num = (v, lo, hi) => { const n = Number(v); return v !== null && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null }

/** Mở cầu nối. `extra`: phần gắn thêm (trạm máy quấn của Sentech) — `handle(req, url, res, json)` trả true khi đã trả lời; `on()` thì nó giữ mức sáng.
 *  `halves`: cầu nối có gửi hình cỡ nửa. `connectWaitMs`: khi camera đang mở (CONNECTING) thì /frame chờ tới chừng này mới báo lỗi. */
export function startBridge({ name, port, want, halves = false, connectWaitMs = 2500, onAsk = () => {}, extra = null }) {
  let frame = null, half = null, frameId = 0, lastAsk = 0, lastFull = 0, lastHalf = 0, lastCodes = 0
  let waiters = [], codeWaiters = []
  let codes = [], codeSeq = 0                     // mã giải ngoài app: { seq, text, t, p } — t = giờ, p = 4 góc theo tỉ lệ khung (Sentech có, Cognex không)
  const release = list => list.forEach(f => f())
  const ask = () => { lastAsk = Date.now(); onAsk() }
  const b = {
    state: 'CONNECTING', shots: 0, want,          // shots: số lần chụp + giải (đo tốc độ)
    /** Còn màn nào đang xin hình / mã không (không ai xin quá 3 giây thì nhả camera cho phần mềm của hãng). */
    wanted: () => Date.now() - lastAsk <= IDLE_MS,
    /** Ai đang xin hình cỡ đủ / cỡ nửa (`/frame?half=1` — chỉ để xem, nhẹ 4 lần). Cầu nối không gửi cỡ nửa thì mọi lượt xin nhận cỡ đủ. */
    fullWanted: () => Date.now() - lastFull <= IDLE_MS,
    previewWanted: () => Date.now() - lastHalf <= IDLE_MS,
    /** Có màn nào đang chờ mã không (/codes). */
    codesWanted: () => Date.now() - lastCodes <= IDLE_MS,
    /** Gắn phần thêm sau khi mở (phần thêm cần chính cầu nối này). */
    attach(x) { extra = x },
    pushFrame(buf, small = null) { frame = buf; half = small; frameId++; b.wake() },
    clearFrame() { frame = half = null; b.wake() },
    wake() { const w = waiters; waiters = []; release(w) },
    pushCode(text, t = Date.now(), p) {
      codes.push({ seq: ++codeSeq, text, t, p }); if (codes.length > 300) codes = codes.slice(-200)
      const w = codeWaiters; codeWaiters = []; release(w)
    },
  }
  http.createServer(async (req, res) => {
    const origin = req.headers.origin
    if (origin && !ORIGINS.has(origin)) { res.writeHead(403).end(); return }
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
      res.setHeader('Access-Control-Allow-Private-Network', 'true')
      res.setHeader('Access-Control-Expose-Headers', 'X-Frame-Id, X-Marks')
    }
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Cross-Origin-Resource-Policy', origin ? 'cross-origin' : 'same-origin')
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST' }).end(); return }
    const url = new URL(req.url, 'http://x')
    const json = (code, body) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    if (req.method === 'GET' && url.pathname === '/state') { json(200, { state: b.state, frameId, shots: b.shots, codeSeq, ...b.want }); return }
    if (req.method === 'POST' && url.pathname === '/camera') {
      const exposure = num(url.searchParams.get('exposure'), 100, 100000), gain = num(url.searchParams.get('gain'), 1, 31)
      if (!extra?.on?.()) b.want = { exposure: Math.round(exposure ?? b.want.exposure), gain: gain ?? b.want.gain }
      res.writeHead(204).end()
      return
    }
    if (req.method === 'GET' && url.pathname === '/codes') {       // chờ tới khi có mã mới hơn `after` (tối đa 2,5 s)
      const after = Number(url.searchParams.get('after')) || 0
      const until = Date.now() + 2500
      ask(); lastCodes = Date.now()
      while (codeSeq <= after && Date.now() < until && !req.destroyed) {
        ask(); lastCodes = Date.now()
        await Promise.race([new Promise(r => codeWaiters.push(r)), sleep(250)])
      }
      const fresh = after > codeSeq ? [] : codes.filter(c => c.seq > after)   // cầu nối khởi động lại ⇒ seq về 0
      // codes: bản cũ (app đã triển khai đọc); hits + shots + now: khung Đo tốc độ (giờ từng lần đọc, số lần chụp để tính lần chụp/giây)
      json(200, { seq: codeSeq, codes: fresh.map(c => c.text), hits: fresh.map(c => ({ text: c.text, t: c.t, p: c.p })), shots: b.shots, now: Date.now(), state: b.state })
      return
    }
    if (req.method === 'GET' && url.pathname === '/frame') {       // chờ tới khi có hình mới hơn `after`
      const after = Number(url.searchParams.get('after')) || 0
      const t0 = Date.now(), wantHalf = halves && url.searchParams.get('half') === '1'
      const pick = () => (wantHalf ? half : frame)   // không lấy tạm cỡ kia: màn chốt cỡ khung theo hình đầu tiên
      const asked = () => { if (wantHalf) lastHalf = Date.now(); else lastFull = Date.now(); ask() }
      asked()
      while (!(pick() && frameId > after) && Date.now() - t0 < (b.state === 'CONNECTING' ? connectWaitMs : 2500) && !req.destroyed) {
        asked()
        await Promise.race([new Promise(r => waiters.push(r)), sleep(250)])
      }
      const out = pick()
      if (!out || frameId <= after) { json(503, { state: b.state }); return }
      res.writeHead(200, { 'Content-Type': 'image/bmp', 'X-Frame-Id': String(frameId) }).end(out)
      return
    }
    if (extra && await extra.handle(req, url, res, json)) return
    res.writeHead(404).end()
  }).on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Cổng ${port} đang bận — cầu nối đã chạy sẵn rồi?` : e.message); process.exit(1) })
    .listen(port, '127.0.0.1', () => log(`cầu nối ${name} chạy ở http://localhost:${port}`))
  return b
}
