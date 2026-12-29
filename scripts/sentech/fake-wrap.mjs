// Camera GIẢ nhìn bàn quấn màng, để thử trạm máy quấn khi không có camera / không có pallet (29/12/2026). Chạy đúng cầu nối thật, chỉ thay phần lấy hình:
//   set SENTECH_GRAB_SCRIPT=scripts/sentech/fake-wrap.mjs · SENTECH_BRIDGE_PORT=8399 · SENTECH_WRAP_DIR=<thư mục thử> rồi chạy node scripts/sentech/bridge.mjs
// Cảnh vẽ theo thông số thật: ống 8 mm, cách trục bàn 2,6 m, pallet 1,2 × 1,0 m cao 14 lớp × 10 cm, tem QR 7 × 7 cm dán một mặt, bàn quay FAKE_RPM vòng/phút (mặc định 8), có hạt nhiễu.
// Lịch 44 giây một pallet: 10 s bàn trống · 3 s đứng · 22 s quay · 4 s đứng · đi. Lần lượt: một tem · không tem · hai tem khác mã · pallet đầu lên lại (trùng mã) · người đứng cạnh bàn.
import { createRequire } from 'node:module'
const QR = createRequire(new URL('../../frontend/package.json', import.meta.url))('qrcode')

const W = 2448, H = 2048, F = 8 / 0.00345, RPM = Number(process.env.FAKE_RPM || 8), D = 2.6, CAM_H = 0.85
const tem = text => { const m = QR.create(text, { errorCorrectionLevel: 'M' }).modules; return { n: m.size, d: m.data } }
const A = tem('191226_510000488_5_P_109_D'), B = tem('191226_510000488_5_P_113_D'), C = tem('191226_510000488_5_P_114_D')
const SHOW = [{ front: A }, {}, { front: B, back: C }, { front: A }, { person: true }], CYCLE = 44
let ms = 1, gain = 4
const noise = Int8Array.from({ length: 1 << 20 }, () => (Math.random() + Math.random() + Math.random() - 1.5) * 10)

function label(q, u, v) {                                       // u, v: mét tính từ tâm tem; tem giấy 10 × 10 cm, ô QR 7 cm
  if (Math.abs(u) > 0.05 || Math.abs(v) > 0.05) return -1
  const x = Math.floor((u / 0.07 + 0.5) * q.n), y = Math.floor((0.5 - v / 0.07) * q.n)
  return x < 0 || y < 0 || x >= q.n || y >= q.n ? 0.85 : q.d[y * q.n + x] ? 0.06 : 0.85
}
const back = new Float32Array(W * H)                             // sàn con lăn · tường (đứng yên nên vẽ một lần)
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const dy = -(y - H / 2) / F; back[y * W + x] = dy < -0.2 ? (((CAM_H / -dy) * 14 | 0) & 1 ? 0.3 : 0.12) : 0.1 + ((x >> 7 ^ y >> 7) & 1) * 0.08 }
const X0 = W / 2 - 0.42 * F, X1 = W / 2 + 0.42 * F               // pallet quay không ra ngoài khoảng này
function draw(t) {
  const s = t / 1000, k = SHOW[Math.floor(s / CYCLE) % SHOW.length], c = s % CYCLE, here = c > 10 && c < 39, turn = Math.min(22, Math.max(0, c - 13))
  const a = turn * RPM * Math.PI / 30 + 0.6, ca = Math.cos(a), sa = Math.sin(a), light = ms * gain * 14, out = new Uint8Array(W * H)
  let r = (Math.random() * noise.length) | 0
  for (let y = 0; y < H; y++) {
    const dy = -(y - H / 2) / F
    for (let x = 0; x < W; x++) {
      const dx = (x - W / 2) / F
      let v = back[y * W + x]
      if (here && !k.person && x > X0 && x < X1) {                                                                                    // hộp pallet: giao tia với hai cặp mặt đứng, trong hệ quay theo bàn
        const ox = -D * sa, oz = -D * ca, rx = dx * ca + sa, rz = -dx * sa + ca
        const x1 = (-0.6 - ox) / rx, x2 = (0.6 - ox) / rx, z1 = (-0.5 - oz) / rz, z2 = (0.5 - oz) / rz
        const tx = Math.min(x1, x2), tz = Math.min(z1, z2), near = Math.max(tx, tz), far = Math.min(Math.max(x1, x2), Math.max(z1, z2)), h = CAM_H + dy * near
        if (near < far && h > 0 && h < 1.55) {
          const onX = tx > tz, u = onX ? oz + rz * near : ox + rx * near, front = onX && rx > 0, back = onX && rx < 0
          if (h < 0.15) v = (u * 8 + 100 | 0) & 1 ? 0.25 : 0.05
          else {
            const lay = (h - 0.15) * 10 | 0, col = Math.floor((u + (lay & 1) * 0.13) / 0.26), e = (h - 0.15) * 10 % 1, g = ((u + (lay & 1) * 0.13) / 0.26 % 1 + 1) % 1
            v = e < 0.05 || g < 0.02 ? 0.05 : 0.22 + ((col * 37 + lay * 53 & 15) / 80)
            const q = front ? k.front : back ? k.back : null
            if (q) { const p = label(q, front ? -u : u, h - 1.2); if (p >= 0) v = p }
          }
        }
      } else if (here && Math.abs(dx - 0.05 + 0.03 * Math.sin(s * 2)) < 0.07 && dy < 0.12) v = 0.05 + ((x >> 4) & 3) * 0.02
      const n = 4 + v * light + noise[r++ & 1048575] * gain * 0.06
      out[y * W + x] = n < 0 ? 0 : n > 255 ? 255 : n
    }
  }
  return out
}
process.stderr.write('OPEN camera giả\n')
const T0 = Date.now()
let want = 0, busy = false
function pump() {
  if (busy || !want) return
  busy = true; want--                                            // mỗi lần xin một hình, như camera thật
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
