// Luồng giải mã cho cầu nối Sentech: nhận ảnh xám 8 bit, trả nội dung các mã QR / DataMatrix. Dùng đúng bộ zxing-wasm của app.
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parentPort, workerData } from 'node:worker_threads'

const dist = workerData.zxing
const { prepareZXingModule, readBarcodes } = await import(pathToFileURL(dist + '/es/reader/index.js').href)
const wasm = fs.readFileSync(dist + '/reader/zxing_reader.wasm')
await prepareZXingModule({ overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) }, fireImmediately: true })
let rgba = null, px = null
parentPort.on('message', async ({ gray, width, height, t }) => {
  const src = new Uint8Array(gray)
  if (!rgba || rgba.length !== src.length * 4) { rgba = new Uint8ClampedArray(src.length * 4); px = new Uint32Array(rgba.buffer) }
  for (let i = 0; i < src.length; i++) px[i] = src[i] * 0x010101 | 0xff000000
  let texts = []
  try {
    const found = await readBarcodes({ data: rgba, width, height, colorSpace: 'srgb' }, { formats: ['QRCode', 'DataMatrix'], tryHarder: true, tryRotate: true, maxNumberOfSymbols: 32 })
    texts = found.filter(f => f.isValid && f.text).map(f => f.text)
  } catch { /* khung lỗi lẻ — bỏ qua */ }
  parentPort.postMessage({ texts, t, gray }, [gray])
})
parentPort.postMessage({ ready: true })
