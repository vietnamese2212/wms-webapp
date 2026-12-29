// Luồng giải mã cho cầu nối Sentech: nhận ảnh xám 8 bit, trả nội dung + 4 góc (tỉ lệ 0–1 của khung) các mã QR / DataMatrix. Dùng đúng bộ zxing-wasm của app.
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parentPort, workerData } from 'node:worker_threads'
import { enhance, zoomTag } from './enhance.mjs'

const dist = workerData.zxing
const { prepareZXingModule, readBarcodes } = await import(pathToFileURL(dist + '/es/reader/index.js').href)
const wasm = fs.readFileSync(dist + '/reader/zxing_reader.wasm')
await prepareZXingModule({ overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) }, fireImmediately: true })
let rgba = null, px = null
const OPTS = { formats: ['QRCode', 'DataMatrix'], tryHarder: true, tryRotate: true, maxNumberOfSymbols: 32 }
const cornersOf = f => [f.position.topLeft, f.position.topRight, f.position.bottomRight, f.position.bottomLeft]
/** Bước hai: bộ đọc thấy khung mã mà giải ra lỗi (tem quay chéo, tối, nhiều hạt) ⇒ phóng to riêng ô đó rồi giải lại. Đo trên hình máy quấn thật 29/12: khoảng 60 ms, chỉ tốn khi có khung mã hỏng. */
async function retry(gray, w, h, f) {
  const c = cornersOf(f), xs = c.map(p => p.x), ys = c.map(p => p.y), pad = 24
  const x = Math.max(0, Math.floor(Math.min(...xs) - pad)), y = Math.max(0, Math.floor(Math.min(...ys) - pad)), W = Math.min(w, Math.ceil(Math.max(...xs) + pad)) - x, H = Math.min(h, Math.ceil(Math.max(...ys) + pad)) - y
  if (W < 60 || H < 60 || W > 500 || H > 500) return null       // không giống tem
  for (const soft of [true, false]) {
    const z = zoomTag(gray, w, x, y, W, H, soft), a = new Uint32Array(z.px.length)
    for (let i = 0; i < a.length; i++) a[i] = z.px[i] * 0x010101 | 0xff000000
    const ok = (await readBarcodes({ data: new Uint8ClampedArray(a.buffer), width: z.w, height: z.h, colorSpace: 'srgb' }, OPTS)).find(r => r.isValid && r.text)
    if (ok) return { text: ok.text, p: cornersOf(ok).map(q => [(x + q.x / 2) / w, (y + q.y / 2) / h]) }
  }
  return null
}
parentPort.on('message', async ({ gray, width, height, t }) => {
  const raw = new Uint8Array(gray), src = enhance(raw, width, height)
  if (!rgba || rgba.length !== src.length * 4) { rgba = new Uint8ClampedArray(src.length * 4); px = new Uint32Array(rgba.buffer) }
  for (let i = 0; i < src.length; i++) px[i] = src[i] * 0x010101 | 0xff000000
  let codes = []
  try {
    const found = await readBarcodes({ data: rgba, width, height, colorSpace: 'srgb' }, { ...OPTS, returnErrors: true })
    codes = found.filter(f => f.isValid && f.text).map(f => ({ text: f.text, p: cornersOf(f).map(c => [c.x / width, c.y / height]) }))
    for (const f of found.filter(f => !f.isValid).slice(0, 2)) { const r = await retry(raw, width, height, f); if (r && !codes.some(c => c.text === r.text)) codes.push(r) }
  } catch { /* khung lỗi lẻ — bỏ qua */ }
  parentPort.postMessage({ codes, t, gray, width, height }, [gray])
})
parentPort.postMessage({ ready: true })
