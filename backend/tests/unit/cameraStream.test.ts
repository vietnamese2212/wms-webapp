// Đổi tab / đóng form trong lúc camera còn đang mở ⇒ camera mở xong phải tự tắt (đèn webcam sáng mãi, 29/12/2026).
import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { openCameraStream } from '../../../frontend/src/utils/cameraStream'
import { drawGrayBmp } from '../../../frontend/src/utils/wrapCam'

afterEach(() => vi.unstubAllGlobals())
function fakeCamera() {
  const track = { stop: vi.fn() }; let ready = () => {}
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => new Promise(r => { ready = () => r({ getTracks: () => [track] }) }) } })
  return { track, ready: () => ready() }
}
describe('mở camera của thiết bị', () => {
  it('màn còn mở ⇒ trả camera, không tắt', async () => {
    const c = fakeCamera(), p = openCameraStream({}, () => true); c.ready()
    expect(await p).not.toBeNull(); expect(c.track.stop).not.toHaveBeenCalled()
  })
  it('màn đã đóng trong lúc chờ ⇒ tắt ngay, trả null', async () => {
    let open = true
    const c = fakeCamera(), p = openCameraStream({}, () => open); open = false; c.ready()
    expect(await p).toBeNull(); expect(c.track.stop).toHaveBeenCalledOnce()
  })
})

describe('hình trực tiếp máy quấn', () => {
  it('vẽ đúng từng điểm hình cầu nối gửi (kể cả bề rộng lẻ, có bảng sáng); hình hỏng thì không vẽ', async () => {
    const { toBmp }: { toBmp(g: Uint8Array, w: number, h: number, lut?: Uint8Array): Buffer } = await import(pathToFileURL(path.resolve(__dirname, '../../../scripts/sentech/jpeg.mjs')).href)
    let shown: { data: Uint8ClampedArray } | null = null
    const ctx = { createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }), putImageData: (i: { data: Uint8ClampedArray }) => { shown = i } }
    const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement, w = 5, h = 3, g = Uint8Array.from({ length: w * h }, (_, i) => i * 9)
    const bmp = Uint8Array.from(toBmp(g, w, h, Uint8Array.from({ length: 256 }, (_, i) => 255 - i))).buffer
    expect(drawGrayBmp(canvas, bmp, {})).toBe(true); expect([canvas.width, canvas.height]).toEqual([w, h])
    expect(Array.from(shown!.data)).toEqual(Array.from(g).flatMap(v => [255 - v, 255 - v, 255 - v, 255]))
    shown = null; expect(drawGrayBmp(canvas, bmp.slice(0, -4), {})).toBe(false); expect(drawGrayBmp(canvas, new ArrayBuffer(10), {})).toBe(false); expect(shown).toBeNull()
  })
  it('không bọc từng hình thành Blob / ImageBitmap: trang mở cả ngày sẽ đầy bộ nhớ rồi sập', () => {
    for (const f of ['utils/wrapCam.ts', 'components/wms/WrapStationTest.tsx']) {
      const code = fs.readFileSync(path.resolve(__dirname, '../../../frontend/src', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      expect(code, f).not.toMatch(/createImageBitmap|\.blob\(\)|createObjectURL/)
    }
  })
})
