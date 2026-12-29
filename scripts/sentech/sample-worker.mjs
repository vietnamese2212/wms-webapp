// Luồng nén ảnh: mẫu cỡ gốc và ảnh của từng lượt (một tấm mất 60 tới vài trăm mili giây, không được chặn cầu nối).
import { parentPort } from 'node:worker_threads'
import { jpegGray } from './jpeg.mjs'
parentPort.on('message', ({ id, px, w, h, quality, lut }) => { const jpg = Uint8Array.from(jpegGray(new Uint8Array(px), w, h, quality, lut)); parentPort.postMessage({ id, jpg }, [jpg.buffer]) })
