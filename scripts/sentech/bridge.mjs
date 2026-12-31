// Cầu nối camera OMRON SENTECH USB3 Vision (đo trên STC-MBS500U3V, 5 MP đen trắng) → app WMS trên CÙNG máy tính (trang /wms/multi-scan).
//   Cần: Sentech SDK (x64) v2 đã cài, camera cắm cổng USB 3. Chạy: scripts/sentech/noi-sentech.cmd
// - SentechGrab.cs lấy hình qua thư viện của hãng (biên dịch một lần bằng csc có sẵn trong Windows, để ở thư mục tạm).
// - Camera này không tự giải mã: cầu nối giải MỌI hình cỡ đủ 2448×2048 bằng zxing-wasm trên vài luồng rồi đẩy mã qua /codes,
//   như Cognex tự giải. Hình để xem đi riêng: cỡ nửa ~20 hình/giây (màn Quét loạt), cỡ đủ ~5 hình/giây (màn tự tìm mã trong hình).
// - Không ai xin hình quá 3 giây thì đóng camera, để StViewer dùng được. Không lưu cấu hình vào camera.
//   SENTECH_WORKERS (số luồng giải) · SENTECH_IMG_MS (khoảng cách giữa hai hình cỡ đủ gửi app)
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { startBridge, sleep, log } from '../cognex/bridge-server.mjs'
import { createWrapStation } from './wrap-station.mjs'
import { createForkStation } from './fork-station.mjs'
import { halve } from './enhance.mjs'
import { toBmp } from './jpeg.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SDK = 'C:\\Program Files\\Common Files\\OMRON_SENTECH'
const BIN = SDK + '\\StApi\\v2_0\\x64\\bin'
const ZXING = path.join(HERE, '../../frontend/node_modules/zxing-wasm/dist').replace(/\\/g, '/')
const IMG_EVERY_MS = Number(process.env.SENTECH_IMG_MS || 180)
const PREVIEW_MS = 50
const WATCH_MS = 36                                               // đang xem trạm máy quấn: xin gối đầu, không chờ hình trước về mới xin hình sau (29/12: 12 → 25+ hình/giây)
const ASK_LEAD_MS = 30                                            // hình về sau khi xin chừng này: xin sớm để không hụt nhịp
// Đo 29/12 trên laptop i7-1355U (12 luồng), camera thật: 4 luồng 9,1 · 6 luồng 12,6 · 8 luồng 11,8 lần giải/giây.
const WORKERS = Number(process.env.SENTECH_WORKERS || Math.min(6, Math.max(1, Math.floor(os.cpus().length / 2))))
const WATCH_WORKERS = Math.max(1, WORKERS - 2)                     // đang có người xem: bớt luồng giải để máy còn sức cho hình trực tiếp
const GAIN_MAX = 208                                              // nấc khuếch đại của camera: 0–208, mỗi nấc 0,1 dB

const stop = msg => { console.error(msg); process.exit(1) }
const FAKE = process.env.SENTECH_GRAB_SCRIPT                        // camera giả (fake-wrap.mjs): thử không cần camera
if (!FAKE && !fs.existsSync(BIN)) stop('Chưa cài Sentech SDK (x64) v2 — tải ở https://sentech.co.jp/en/software-download, cài cả driver USB3 Vision.')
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
const EXE = FAKE ? process.execPath : buildGrabber()

const bridge = startBridge({ name: `Sentech (${WORKERS} luồng giải mã)`, port: Number(process.env.SENTECH_BRIDGE_PORT || 8363), want: { exposure: 1000, gain: 4 }, halves: true, connectWaitMs: 12000 })
// Trạm máy quấn (tab "Máy quấn" của màn Quét loạt): bật thì cầu nối theo dõi bàn quấn 24/7, kể cả khi không mở trình duyệt.
// Trạm xe nâng (tab "Xe nâng ghi vị trí"): cùng camera này gắn trên giá càng. Một camera chỉ làm một việc ⇒ bật trạm này thì trạm kia tự dừng.
const wrap = createWrapStation({ dir: process.env.SENTECH_WRAP_DIR || path.join(os.homedir(), 'WMS-may-quan'), bridge, log, onTake: () => fork.off('Camera chuyển sang máy quấn') })
const fork = createForkStation({ dir: process.env.SENTECH_FORK_DIR || path.join(os.homedir(), 'WMS-xe-nang'), bridge, log, onTake: () => wrap.off('Camera chuyển sang xe nâng') })
if (wrap.on() && fork.on()) wrap.off('Camera chuyển sang xe nâng')
const active = () => (fork.on() ? fork : wrap)
const station = {
  on: () => active().on(), watched: () => active().watched(), decodes: t => active().decodes(t),
  onHalf: (...a) => active().onHalf(...a), onFull: (...a) => active().onFull(...a), onCode: (...a) => active().onCode(...a),
  handle: async (...a) => await fork.handle(...a) || await wrap.handle(...a),
  upload: () => Promise.all([wrap.upload(), fork.upload()]), prune: () => { wrap.prune(); fork.prune() },
}
bridge.attach(station)
const inUse = () => bridge.wanted() || station.on()
const STATION_MS = 240                                            // nhịp hình khi chỉ có trạm máy quấn dùng
let grab = null                                                   // tiến trình lấy hình đang chạy
let askedAt = 0                                                   // lúc xin hình gần nhất
let asked = 0                                                     // số hình đã xin mà chưa về
const askImage = () => { if (grab) { asked++; askedAt = Date.now(); grab.stdin.write('N\n') } }
const imgEvery = () => (station.watched() ? WATCH_MS / 2 : bridge.previewWanted() ? PREVIEW_MS : bridge.fullWanted() || !station.on() ? IMG_EVERY_MS : STATION_MS)
const decodes = () => !station.on() || bridge.codesWanted() || station.decodes(Date.now())   // trạm máy quấn: bàn trống / pallet đứng yên thì nghỉ giải mã
const idle = []
for (let i = 0; i < WORKERS; i++) {
  const w = new Worker(new URL('./decode-worker.mjs', import.meta.url), { workerData: { zxing: ZXING } })
  w.on('message', m => {
    if (!m.ready) { bridge.shots++; m.codes.forEach(c => { bridge.pushCode(c.text, m.t, c.p); station.onCode(c.text, m.t, c.p, m) }) }
    idle.push(w); if (m.ready || !station.watched() && decodes()) askImage()                                      // luồng rảnh mới xin hình kế ⇒ luôn giải hình mới nhất
  })
  w.on('error', e => stop('Luồng giải mã hỏng: ' + e.message))
}

/** Một phiên mở camera: chạy tới khi không ai xin hình, hoặc camera lỗi. Trả mã thoát của chương trình lấy hình. */
function session() {
  return new Promise(resolve => {
    const child = spawn(EXE, [FAKE || BIN], { windowsHide: true, env: { ...process.env, GENICAM_GENTL64_PATH: SDK + '\\GenTL\\', PATH: `${SDK}\\GenICam\\v3_5\\x64\\bin;${BIN};${process.env.PATH}` } })
    grab = child; asked = 0
    let head = Buffer.alloc(0), img = null, got = 0, w = 0, h = 0, lastImg = 0, lastFull = 0, error = '', cur = {}
    const settings = () => {
      const { exposure, gain } = bridge.want
      if (cur.exposure !== exposure) child.stdin.write(`E ${exposure}\n`)
      if (cur.gain !== gain) child.stdin.write(`G ${Math.min(GAIN_MAX, Math.round(200 * Math.log10(gain)))}\n`)
      cur = { exposure, gain }
    }
    const onImage = () => {
      const t = Date.now()
      bridge.state = 'READY'; asked = Math.max(0, asked - 1)
      if (t - lastImg >= imgEvery()) {
        lastImg = t
        const full = (bridge.fullWanted() || !bridge.previewWanted()) && (bridge.fullWanted() || !station.on()) && t - lastFull >= IMG_EVERY_MS
        if (full) lastFull = t
        const small = bridge.previewWanted() || station.on() ? halve(img, w, h) : null
        if (small) try { station.onHalf(small, w >> 1, h >> 1, t) } catch (e) { log('trạm camera lỗi: ' + e.message) }
        if (full || bridge.previewWanted()) bridge.pushFrame(full ? toBmp(img, w, h) : null, bridge.previewWanted() ? toBmp(small, w >> 1, h >> 1) : null)
      }
      try { station.onFull(img, w, h, t) } catch (e) { log('không ghi được mẫu: ' + e.message) }
      const worker = decodes() && (!station.watched() || idle.length > WORKERS - WATCH_WORKERS) ? idle.shift() : null
      if (worker) { worker.postMessage({ gray: img.buffer, width: w, height: h, t }, [img.buffer]); if (!station.watched() && asked < idle.length) askImage() }   // vừa thức dậy: gọi dần các luồng còn rảnh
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
    const timer = setInterval(() => {
      if (!inUse()) { child.stdin.end(); return }
      settings()
      if (station.watched()) { if (asked < 2 && Date.now() - askedAt >= WATCH_MS - 6 || Date.now() - askedAt > 1000) askImage(); return }
      if (!asked && Date.now() - lastImg >= imgEvery() - ASK_LEAD_MS) askImage()   // mọi luồng giải đang bận: vẫn lấy hình để xem, không chờ giải xong
    }, 10)
    child.on('error', e => { error = e.message })
    child.on('close', code => { clearInterval(timer); grab = null; resolve({ code, error }) })
  })
}

process.on('exit', () => grab?.kill())
const prune = () => { try { station.prune() } catch (e) { log('không dọn được ảnh cũ: ' + e.message) } }
prune(); setInterval(prune, 3600_000)
setInterval(() => { station.upload().catch(e => log('gửi lên app: ' + e.message)) }, 10_000)   // module Automation; máy không có gui-len-app.json thì không gửi gì
let told = ''
for (;;) {
  if (!inUse()) { await sleep(60); continue }
  const { code, error } = await session()
  bridge.clearFrame()
  if (code === 0) { bridge.state = 'CONNECTING'; told = ''; log('không màn nào dùng — đã nhả camera'); continue }
  bridge.state = 'NO_DEVICE'; bridge.wake()
  if (told !== error) log(`không lấy được hình (${error || 'mã ' + code}) — kiểm tra dây USB, đóng StViewer nếu đang mở`)
  told = error
  await sleep(1500)
}
