// Luồng nén ảnh mẫu cỡ gốc (một tấm mất vài trăm mili giây, không được chặn cầu nối).
import { parentPort } from 'node:worker_threads'
import { jpegGray } from './jpeg.mjs'
parentPort.on('message', ({ id, px, w, h, quality }) => { const jpg = Uint8Array.from(jpegGray(new Uint8Array(px), w, h, quality)); parentPort.postMessage({ id, jpg }, [jpg.buffer]) })
