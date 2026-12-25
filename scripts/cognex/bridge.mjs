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
import net from 'node:net'
import { startBridge, sleep, log } from './bridge-server.mjs'

const HOST = process.env.COGNEX_HOST || '192.100.100.20'
const DMCC_PORT = Number(process.env.COGNEX_DMCC_PORT || 23)   // đổi được để thử với đầu đọc giả (scripts/cognex/fake-reader.mjs)
const NOREAD = 'NoReading', IMG_EVERY_MS = Number(process.env.COGNEX_IMG_MS || 300)
const bridge = startBridge({ name: `Cognex (đầu đọc ${HOST})`, port: Number(process.env.COGNEX_BRIDGE_PORT || 8362), want: { exposure: 15000, gain: 4 } })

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
  if (!sock) { if (bridge.state !== 'NO_DEVICE') log('không thấy đầu đọc — kiểm tra điện, dây mạng'); bridge.state = 'NO_DEVICE'; bridge.wake(); await sleep(1500); continue }
  const rd = new Reader(sock)
  await sleep(300); rd.queue = []; rd.chunks = []; rd.len = 0
  await rd.cmd('SET COM.DMCC-RESPONSE 1')
  for (const c of SETUP) await rd.cmd('SET ' + c)
  log('đã nối đầu đọc'); bridge.state = 'READY'
  let cur = {}, miss = 0, lastImg = 0, lastPing = Date.now()
  while (!rd.dead && miss < 4) {
    // Nghỉ (không màn nào mở Cognex): hỏi thăm đầu đọc mỗi 5 s. 21/12: nghỉ ~50 phút thì phiên DMCC chết ngầm (không báo đóng) ⇒
    // khi app mở lại, mấy giây đầu chụp không trả lời, tem đặt trước camera mà không quét. Không trả lời ⇒ nối lại ngay.
    if (!bridge.wanted()) {
      if (Date.now() - lastPing > 5000) { lastPing = Date.now(); if (!(await rd.cmd('GET CAMERA.GAIN'))) { log('đầu đọc không trả lời khi nghỉ — nối lại'); break } }
      await sleep(80); continue
    }
    const want = bridge.want
    if (cur.exposure !== want.exposure) { await rd.cmd('SET CAMERA.EXPOSURE ' + want.exposure); cur.exposure = want.exposure }
    if (cur.gain !== want.gain) { await rd.cmd('SET CAMERA.GAIN ' + want.gain.toFixed(2)); cur.gain = want.gain }
    const code = await rd.trigger()
    if (code === null) { miss++; continue }
    miss = 0; bridge.shots++
    if (code && code !== NOREAD) bridge.pushCode(code)
    if (Date.now() - lastImg < IMG_EVERY_MS) continue
    const img = await rd.image()
    if (!img) { miss++; continue }
    lastImg = Date.now(); bridge.pushFrame(img)
  }
  log('mất kết nối đầu đọc'); bridge.state = 'NO_DEVICE'; bridge.clearFrame(); sock.destroy(); await sleep(1000)
}
