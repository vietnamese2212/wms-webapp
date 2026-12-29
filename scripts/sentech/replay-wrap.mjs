// Phát lại mẫu đã ghi ở máy quấn qua đúng cầu nối thật, như camera đang nhìn (29/12/2026):
//   SENTECH_GRAB_SCRIPT=scripts/sentech/replay-wrap.mjs · SENTECH_SAMPLE=<thư mục mau> · SENTECH_BRIDGE_PORT=8399 · SENTECH_WRAP_DIR=<thư mục thử> rồi chạy node scripts/sentech/bridge.mjs
// Mỗi lượt: REPLAY_GAP giây bàn trống (mặc định 8) rồi các tấm theo đúng nhịp lúc ghi. Hết thì quay lại từ đầu.
import fs from 'node:fs'
import path from 'node:path'
import { readJpegGray } from './jpeg.mjs'

const DIR = process.env.SENTECH_SAMPLE, GAP = Number(process.env.REPLAY_GAP || 8) * 1000
const base = readJpegGray(fs.readFileSync(path.join(DIR, 'nen.jpg')))
const list = [], one = process.env.REPLAY_ONLY               // REPLAY_ONLY=<mã lượt>: chỉ phát một lượt
let clock = 0
for (const id of fs.readdirSync(DIR).filter(f => /^\d{8}-\d{6}$/.test(f) && (!one || f === one)).sort()) {
  const d = path.join(DIR, id)
  if (!fs.existsSync(path.join(d, 'tin.json'))) continue
  const { crop } = JSON.parse(fs.readFileSync(path.join(d, 'tin.json'), 'utf8')), shots = fs.readdirSync(d).filter(f => f.endsWith('.jpg')).sort()
  clock += GAP
  let from = 0                                 // mẫu có chỗ cách nhau hàng chục giây (lúc ghi máy bận): dồn lại, không thì phát ra như pallet đứng yên
  for (const f of shots) { const ms = parseInt(f, 10); clock += Math.min(750, ms - from); from = ms; list.push({ at: clock, file: path.join(d, f), crop }) }
  clock = list[list.length - 1].at + 2500        // bàn dừng một lát rồi pallet mới đi, như thật
  list.push({ at: clock, file: null })
}
if (!list.length) { process.stderr.write('ERR chưa có mẫu nào trong ' + DIR + '\n'); process.exit(3) }
process.stderr.write(`OPEN mẫu đã ghi (${list.filter(x => !x.file).length} pallet)\n`)
const T0 = Date.now(), ROUND = clock + 1000
let want = 0, busy = false, shown = -2, now = base.px
function current() {
  const t = (Date.now() - T0) % ROUND
  let k = -1
  for (let i = 0; i < list.length && list[i].at <= t; i++) k = i
  if (k === shown) return now
  shown = k
  const s = list[k]
  if (!s?.file) return (now = base.px)
  const { px, w, h } = readJpegGray(fs.readFileSync(s.file))
  now = base.px.slice()
  for (let y = 0; y < h; y++) now.set(px.subarray(y * w, y * w + w), (s.crop.y + y) * base.w + s.crop.x)
  return now
}
function pump() {
  if (busy || !want) return
  busy = true; want--
  const px = current(), head = Buffer.alloc(16)
  head.write('SNTF', 0, 'latin1'); head.writeUInt32LE(base.w, 4); head.writeUInt32LE(base.h, 8); head.writeUInt32LE(px.length, 12)
  process.stdout.write(head); process.stdout.write(px, () => { busy = false; setTimeout(pump, 30) })
}
let line = ''
process.stdin.on('data', d => { line += d; const all = line.split('\n'); line = all.pop(); want += all.filter(l => l === 'N').length; pump() }).on('end', () => process.exit(0))
