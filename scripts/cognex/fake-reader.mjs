// Đầu đọc Cognex GIẢ để thử cầu nối + màn Quét loạt khi không có máy thật (20/12/2026).
//   node scripts/cognex/fake-reader.mjs [cổng=2323]
//   rồi: COGNEX_HOST=127.0.0.1 COGNEX_DMCC_PORT=2323 node scripts/cognex/bridge.mjs
// Trả lời DMCC như DM362 đã đo thật: SET/GET → `||[0]…`; TRIGGER ON → `||[0]` rồi `||[1]<mã | NoReading>`;
// IMAGE.SEND → `||[0]<số byte>` + ảnh BMP xám 8 bit (cỡ theo IMAGE.SIZE: 0 = 1280×1024, 1 = 640×512).
// Không có COM.DMCC-RESPONSE 1 thì kết quả đi trần (không khung), như máy thật.
// Lịch mã: mỗi FAKE_EVERY_MS (mặc định 1500 ms) một tem "chạy qua", nằm trong khung FAKE_VISIBLE_MS (150 ms ≈ 10 km/h, khung 41 cm).
// Mã lần lượt lấy từ FAKE_CODES (phân cách |), mặc định hai tem V2 hợp lệ + một mã lạ.
import net from 'node:net'

const PORT = Number(process.argv[2] || 2323)
const EVERY = Number(process.env.FAKE_EVERY_MS || 1500), VISIBLE = Number(process.env.FAKE_VISIBLE_MS || 150)
const CODES = (process.env.FAKE_CODES || 'TEST-MAT-001;QA;LOT001;01/12/2026;01/12/2027|TEST-MAT-002;QA;LOT002;02/12/2026;02/12/2027|https://example.com/la').split('|')
const t0 = Date.now()
let triggers = 0, reads = 0
/** Tem nào đang nằm trong khung lúc này (null nếu không có). */
function codeInView() {
  const t = Date.now() - t0, k = Math.floor(t / EVERY)
  return t - k * EVERY < VISIBLE ? CODES[k % CODES.length] : null
}
function bmp(w, h, shade) {
  const stride = Math.ceil(w / 4) * 4, pal = 256 * 4, off = 54 + pal, size = off + stride * h
  const b = Buffer.alloc(size)
  b.write('BM', 0); b.writeUInt32LE(size, 2); b.writeUInt32LE(off, 10)
  b.writeUInt32LE(40, 14); b.writeInt32LE(w, 18); b.writeInt32LE(h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(8, 28)
  b.writeUInt32LE(stride * h, 34); b.writeUInt32LE(256, 46)
  for (let i = 0; i < 256; i++) b.writeUInt32LE(i | (i << 8) | (i << 16), 54 + i * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) b[off + y * stride + x] = (x + y + shade) & 0xff
  return b
}
net.createServer(sock => {
  let framed = false, size = 0, exposure = 15000, gain = 4, buf = ''
  const say = (status, text = '') => sock.write(framed ? `||[${status}]${text}\r\n` : (status === '1' ? text : (text ? text + '\r\n' : '')))
  sock.on('data', d => {
    buf += d.toString('latin1')
    let i
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2)
      const m = line.match(/^\|\|>(.*)$/); if (!m) continue
      const [cmd, ...rest] = m[1].trim().split(/\s+/)
      const arg = rest.join(' ')
      if (cmd === 'SET') {
        const [key, val] = [rest[0], rest.slice(1).join(' ')]
        if (key === 'COM.DMCC-RESPONSE') framed = val === '1'
        if (key === 'IMAGE.SIZE') size = Number(val) || 0
        if (key === 'CAMERA.EXPOSURE') exposure = Number(val)
        if (key === 'CAMERA.GAIN') gain = Number(val)
        say('0')
      } else if (cmd === 'GET') {
        const v = { 'CAMERA.EXPOSURE': exposure, 'CAMERA.GAIN': gain.toFixed(2), 'IMAGE.SIZE': size, 'DEVICE.TYPE': 'DM362-FAKE' }[arg]
        say('0', v === undefined ? '' : String(v))
      } else if (cmd === 'TRIGGER') {
        triggers++
        say('0')
        const code = codeInView()
        if (code) reads++
        setTimeout(() => say('1', code ?? 'NoReading'), 30)     // chụp + giải ~30 ms
      } else if (cmd === 'IMAGE.SEND') {
        const img = size === 1 ? bmp(640, 512, triggers) : bmp(1280, 1024, triggers)
        setTimeout(() => { sock.write(framed ? `||[0]${img.length}\r\n` : `${img.length}\r\n`); sock.write(img) }, size === 1 ? 25 : 90)
      } else say('0')
    }
  })
  sock.on('error', () => {})
}).listen(PORT, '127.0.0.1', () => console.log(`đầu đọc giả ở 127.0.0.1:${PORT} · tem qua mỗi ${EVERY} ms, nằm trong khung ${VISIBLE} ms`))
setInterval(() => console.log(`đã chụp ${triggers} lần · lần có mã ${reads}`), 5000).unref()
