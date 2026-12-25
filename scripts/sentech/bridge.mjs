// Cầu nối camera OMRON SENTECH USB3 Vision (đo trên STC-MBS500U3V, 5 MP đen trắng) → app WMS trên CÙNG máy tính (trang /wms/multi-scan).
//   Cần: Sentech SDK (x64) v2 đã cài, camera cắm cổng USB 3. Chạy: scripts/sentech/noi-sentech.cmd
// - SentechGrab.cs lấy hình qua thư viện của hãng (biên dịch một lần bằng csc có sẵn trong Windows, để ở thư mục tạm).
// - Camera này không tự giải mã: cầu nối giải MỌI hình cỡ đủ 2448×2048 bằng zxing-wasm trên vài luồng rồi đẩy mã qua /codes,
//   như Cognex tự giải. App chỉ nhận vài hình mỗi giây để xem và vẽ khung màu.
// - Không ai xin hình quá 3 giây thì đóng camera, để StViewer dùng được. Không lưu cấu hình vào camera.
//   SENTECH_WORKERS (số luồng giải) · SENTECH_IMG_MS (khoảng cách giữa hai hình gửi app)
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { startBridge, sleep, log } from '../cognex/bridge-server.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SDK = 'C:\\Program Files\\Common Files\\OMRON_SENTECH'
const BIN = SDK + '\\StApi\\v2_0\\x64\\bin'
const ZXING = path.join(HERE, '../../frontend/node_modules/zxing-wasm/dist').replace(/\\/g, '/')
const IMG_EVERY_MS = Number(process.env.SENTECH_IMG_MS || 180)
const WORKERS = Number(process.env.SENTECH_WORKERS || Math.min(4, Math.max(1, Math.floor(os.cpus().length / 3))))
const GAIN_MAX = 208                                              // nấc khuếch đại của camera: 0–208, mỗi nấc 0,1 dB

const stop = msg => { console.error(msg); process.exit(1) }
if (!fs.existsSync(BIN)) stop('Chưa cài Sentech SDK (x64) v2 — tải ở https://sentech.co.jp/en/software-download, cài cả driver USB3 Vision.')
if (!fs.existsSync(ZXING)) stop('Chưa cài thư viện của app — chạy "npm install" trong thư mục frontend.')

/** Biên dịch SentechGrab.cs khi chưa có hoặc file nguồn đã đổi. */
function buildGrabber() {
  const src = path.join(HERE, 'SentechGrab.cs')
  const tag = createHash('sha256').update(fs.readFileSync(src)).digest('hex').slice(0, 12)
  const dir = path.join(os.tmpdir(), 'wms-sentech'), exe = path.join(dir, `SentechGrab-${tag}.exe`)
  if (fs.existsSync(exe)) return exe
  fs.mkdirSync(dir, { recursive: true })
  const csc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe')
  execFileSync(csc, ['/nologo', '/optimize', '/platform:x64', `/r:${BIN}\\StApiDotNet48_v2_0.dll`, `/r:${BIN}\\GenApiDotNet48_v3_5.dll`, `/out:${exe}`, src], { stdio: 'inherit' })
  return exe
}
const EXE = buildGrabber()

/** Ảnh xám 8 bit → BMP (hàng trên trước) để trình duyệt đọc thẳng. */
function toBmp(gray, w, h) {
  const stride = Math.ceil(w / 4) * 4, off = 54 + 1024, b = Buffer.alloc(off + stride * h)
  b.write('BM', 0); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(off, 10)
  b.writeUInt32LE(40, 14); b.writeInt32LE(w, 18); b.writeInt32LE(-h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(8, 28)
  b.writeUInt32LE(stride * h, 34); b.writeUInt32LE(256, 46)
  for (let i = 0; i < 256; i++) b.writeUInt32LE(i | (i << 8) | (i << 16), 54 + i * 4)
  if (stride === w) b.set(gray, off)
  else for (let y = 0; y < h; y++) b.set(gray.subarray(y * w, y * w + w), off + y * stride)
  return b
}

const bridge = startBridge({ name: `Sentech (${WORKERS} luồng giải mã)`, port: Number(process.env.SENTECH_BRIDGE_PORT || 8363), want: { exposure: 1000, gain: 4 }, connectWaitMs: 12000 })
let grab = null                                                   // tiến trình lấy hình đang chạy
const askImage = () => grab?.stdin.write('N\n')
const idle = []
for (let i = 0; i < WORKERS; i++) {
  const w = new Worker(new URL('./decode-worker.mjs', import.meta.url), { workerData: { zxing: ZXING } })
  w.on('message', m => {
    if (!m.ready) { bridge.shots++; m.codes.forEach(c => bridge.pushCode(c.text, m.t, c.p)) }
    idle.push(w); askImage()                                      // luồng rảnh mới xin hình kế ⇒ luôn giải hình mới nhất
  })
  w.on('error', e => stop('Luồng giải mã hỏng: ' + e.message))
}

/** Một phiên mở camera: chạy tới khi không ai xin hình, hoặc camera lỗi. Trả mã thoát của chương trình lấy hình. */
function session() {
  return new Promise(resolve => {
    const child = spawn(EXE, [BIN], { windowsHide: true, env: { ...process.env, GENICAM_GENTL64_PATH: SDK + '\\GenTL\\', PATH: `${SDK}\\GenICam\\v3_5\\x64\\bin;${BIN};${process.env.PATH}` } })
    grab = child
    let head = Buffer.alloc(0), img = null, got = 0, w = 0, h = 0, lastImg = 0, error = '', cur = {}
    const settings = () => {
      const { exposure, gain } = bridge.want
      if (cur.exposure !== exposure) child.stdin.write(`E ${exposure}\n`)
      if (cur.gain !== gain) child.stdin.write(`G ${Math.min(GAIN_MAX, Math.round(200 * Math.log10(gain)))}\n`)
      cur = { exposure, gain }
    }
    const onImage = () => {
      const t = Date.now()
      bridge.state = 'READY'
      if (t - lastImg >= IMG_EVERY_MS) { lastImg = t; bridge.pushFrame(toBmp(img, w, h)) }
      const worker = idle.shift()
      if (worker) worker.postMessage({ gray: img.buffer, width: w, height: h, t }, [img.buffer])
      img = null
    }
    child.stdout.on('data', d => {
      while (d.length) {
        if (!img) {
          const need = 16 - head.length
          head = Buffer.concat([head, d.subarray(0, need)]); d = d.subarray(need)
          if (head.length < 16) return
          if (head.toString('latin1', 0, 4) !== 'SNTF') { error = 'luồng hình lệch'; child.kill(); return }
          w = head.readUInt32LE(4); h = head.readUInt32LE(8); img = new Uint8Array(head.readUInt32LE(12)); got = 0; head = Buffer.alloc(0)
        }
        const n = Math.min(d.length, img.length - got)
        img.set(d.subarray(0, n), got); got += n; d = d.subarray(n)
        if (got === img.length) onImage()
      }
    })
    child.stderr.on('data', d => { for (const line of d.toString().split(/\r?\n/)) { if (line.startsWith('OPEN ')) log('đã mở camera ' + line.slice(5)); else if (line.startsWith('ERR ')) error = line.slice(4) } })
    child.stdin.on('error', () => { /* tiến trình đã thoát — xử lý ở 'close' */ })
    settings()
    idle.forEach(askImage)
    const timer = setInterval(() => { if (bridge.wanted()) settings(); else child.stdin.end() }, 40)
    child.on('error', e => { error = e.message })
    child.on('close', code => { clearInterval(timer); grab = null; resolve({ code, error }) })
  })
}

process.on('exit', () => grab?.kill())
let told = ''
for (;;) {
  if (!bridge.wanted()) { await sleep(60); continue }
  const { code, error } = await session()
  bridge.clearFrame()
  if (code === 0) { bridge.state = 'CONNECTING'; told = ''; log('không màn nào dùng — đã nhả camera'); continue }
  bridge.state = 'NO_DEVICE'; bridge.wake()
  if (told !== error) log(`không lấy được hình (${error || 'mã ' + code}) — kiểm tra dây USB, đóng StViewer nếu đang mở`)
  told = error
  await sleep(1500)
}
