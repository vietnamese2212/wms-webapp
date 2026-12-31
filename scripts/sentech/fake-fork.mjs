// Camera GIẢ gắn trên giá càng xe nâng (31/12/2026), để thử trạm "Xe nâng ghi vị trí" khi không có xe. Chạy đúng cầu nối thật, chỉ thay phần lấy hình:
//   set SENTECH_GRAB_SCRIPT=scripts/sentech/fake-fork.mjs · SENTECH_BRIDGE_PORT=8399 · SENTECH_FORK_DIR=<thư mục thử> · FAKE_FORK='[{"tem":"…","from":"A-01","to":"A-02"}]' rồi chạy node scripts/sentech/bridge.mjs
// Mỗi cảnh 26 giây: tiến tới kệ (4 m → 0,3 m) · pallet áp sát che kín ống kính · lùi, chạy ngang trước kệ khác · tiến vào ô đích · hạ rồi lùi ra thấy tem và nhãn.
// Camera lắp NẰM NGANG nên hình gửi ra đã xoay 90° ngược chiều; app xoay lại. `tem` rỗng = pallet không tem; `to` rỗng = ô không có nhãn.
import { createRequire } from 'node:module'
const QR = createRequire(new URL('../../frontend/package.json', import.meta.url))('qrcode')

const W = 2448, H = 2048, F = 8 / 0.00345, LONG = 26, IDLE = Number(process.env.FAKE_IDLE || 0)      // nghỉ thêm giữa hai cảnh (giây)
const code = (text, size) => { if (!text) return null; const m = QR.create(text, { errorCorrectionLevel: 'M' }).modules; return { n: m.size, d: m.data, size } }
const SHOW = JSON.parse(process.env.FAKE_FORK || '[{"tem":"191226_510000488_5_P_109_D","from":"A-01","to":"A-02"}]').map(s => ({ tem: code(s.tem, 0.07), from: code(s.from, 0.1), to: code(s.to, 0.1) }))
let ms = 1, gain = 4
const noise = Int8Array.from({ length: 1 << 20 }, () => (Math.random() + Math.random() + Math.random() - 1.5) * 10)
const inkAt = (q, u, v) => {                                     // tem giấy rộng 1,4 lần ô QR; ngoài tem trả -1
  if (!q || Math.abs(u) > q.size * 0.7 || Math.abs(v) > q.size * 0.7) return -1
  const x = Math.floor((u / q.size + 0.5) * q.n), y = Math.floor((0.5 - v / q.size) * q.n)
  return x < 0 || y < 0 || x >= q.n || y >= q.n ? 0.85 : q.d[y * q.n + x] ? 0.06 : 0.85
}
const lerp = (a, b, k) => a + (b - a) * Math.min(1, Math.max(0, k))
/** Giây `c` của cảnh → camera cách mặt kệ bao xa, đang nhìn ô nào, có pallet ở ô không, có đang chở không. */
function where(c) {
  if (c < 6) return { d: lerp(4, 0.3, c / 6), bay: 'from', here: true }                       // tiến tới pallet
  if (c < 8) return { d: 0.3, bay: 'from', load: true }                                        // đã xúc, pallet áp ống kính
  if (c < 17) return { d: 3, bay: 'to', load: true }                                           // chở đi, ống kính bị che suốt
  if (c < 19) return { d: 0.3, bay: 'to', load: true }
  return { d: lerp(0.3, 4, (c - 19) / 6), bay: 'to', here: true }                              // hạ xong, lùi ra
}
function draw(t) {
  const s = t / 1000, whole = LONG + IDLE, k = SHOW[Math.min(SHOW.length - 1, Math.floor(s / whole))], over = s > whole * SHOW.length, c = over ? LONG : Math.min(LONG, s % whole), p = where(c), light = ms * gain * 14, out = new Uint8Array(W * H)
  let r = (Math.random() * noise.length) | 0
  // hình đứng (rộng H, cao W); điểm (X, Y) của hình đứng nằm ở (Y, H-1-X) của hình gửi ra ⇒ app xoay 90° là đứng lại
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const X = H - 1 - y, Y = x, u = (X - H / 2) / F, v = -(Y - W / 2) / F
    let c0
    if (p.load || p.d < 0.45) c0 = 0.3 + 0.05 * Math.sin(u * 6) + 0.05 * Math.sin(v * 5)       // thùng sát ống kính: nhòe hẳn, chỉ còn mảng sáng tối
    else {
      const a = u * p.d, h = 1.2 + v * p.d                                                     // mét trên mặt kệ, camera cao 1,2 m
      const beam = h > 1.62 && h < 1.74, post = Math.abs(Math.abs(a) - 0.72) < 0.05
      c0 = beam ? 0.42 : post ? 0.35 : ((a * 9 | 0) ^ (h * 9 | 0)) & 1 ? 0.12 : 0.17
      if (beam || h > 1.55 && h < 1.8) { const q = inkAt(p.bay === 'from' ? k.from : k.to, a, h - 1.68); if (q >= 0) c0 = q }
      if (p.here && Math.abs(a) < 0.6 && h > 0 && h < 1.5) {
        const lay = h * 10 | 0, g = ((a + (lay & 1) * 0.13) / 0.26 % 1 + 1) % 1, e = h * 10 % 1
        c0 = e < 0.06 || g < 0.03 ? 0.05 : 0.24 + ((lay * 53 & 7) / 60)
        const q = inkAt(k.tem, a, h - 1.2); if (q >= 0) c0 = q
      }
    }
    const n = 4 + c0 * light + noise[r++ & 1048575] * gain * 0.06
    out[y * W + x] = n < 0 ? 0 : n > 255 ? 255 : n
  }
  return out
}
process.stderr.write('OPEN camera giả trên xe nâng\n')
let T0 = 0, want = 0, busy = false
function pump() {
  if (busy || !want) return
  busy = true; want--
  T0 ||= Date.now()
  const px = draw(Date.now() - T0), head = Buffer.alloc(16)
  head.write('SNTF', 0, 'latin1'); head.writeUInt32LE(W, 4); head.writeUInt32LE(H, 8); head.writeUInt32LE(px.length, 12)
  process.stdout.write(head); process.stdout.write(px, () => { busy = false; setImmediate(pump) })
}
let line = ''
process.stdin.on('data', d => {
  line += d
  const all = line.split('\n'); line = all.pop()
  for (const l of all) { if (l === 'N') want++; else if (l.startsWith('E ')) ms = Number(l.slice(2)) / 1000; else if (l.startsWith('G ')) gain = 10 ** (Number(l.slice(2)) / 200) }
  pump()
}).on('end', () => process.exit(0))
