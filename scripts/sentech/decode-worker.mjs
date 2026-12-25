// Luồng giải mã cho cầu nối Sentech: nhận ảnh xám 8 bit, trả nội dung + 4 góc (tỉ lệ 0–1 của khung) các mã QR / DataMatrix. Dùng đúng bộ zxing-wasm của app.
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parentPort, workerData } from 'node:worker_threads'
import { enhance } from './enhance.mjs'

const dist = workerData.zxing
const { prepareZXingModule, readBarcodes } = await import(pathToFileURL(dist + '/es/reader/index.js').href)
const wasm = fs.readFileSync(dist + '/reader/zxing_reader.wasm')
await prepareZXingModule({ overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) }, fireImmediately: true })
let rgba = null, px = null
parentPort.on('message', async ({ gray, width, height, t }) => {
  const src = enhance(new Uint8Array(gray), width, height)
  if (!rgba || rgba.length !== src.length * 4) { rgba = new Uint8ClampedArray(src.length * 4); px = new Uint32Array(rgba.buffer) }
  for (let i = 0; i < src.length; i++) px[i] = src[i] * 0x010101 | 0xff000000
  let codes = []
  try {
    const found = await readBarcodes({ data: rgba, width, height, colorSpace: 'srgb' }, { formats: ['QRCode', 'DataMatrix'], tryHarder: true, tryRotate: true, maxNumberOfSymbols: 32 })
    codes = found.filter(f => f.isValid && f.text).map(f => ({ text: f.text,
      p: [f.position.topLeft, f.position.topRight, f.position.bottomRight, f.position.bottomLeft].map(c => [c.x / width, c.y / height]) }))
  } catch { /* khung lỗi lẻ — bỏ qua */ }
  parentPort.postMessage({ codes, t, gray }, [gray])
})
parentPort.postMessage({ ready: true })
