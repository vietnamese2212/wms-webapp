// Cầu nối camera Sentech (scripts/sentech/enhance.mjs): kéo sáng hình phơi ngắn trước khi giải mã.
import { describe, it, expect } from 'vitest'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const load = async (): Promise<(src: Uint8Array, w: number, h: number) => Uint8ClampedArray> =>
  (await import(pathToFileURL(resolve(__dirname, '../../../scripts/sentech/enhance.mjs')).href)).enhance
const W = 320, H = 320
/** Vạch đen trắng 8 px ở góc trái trên; `lamp` = vệt sáng ở góc phải dưới. */
const scene = (ink: number, paper: number, lamp = 0) => Uint8Array.from({ length: W * H }, (_, i) => {
  const x = i % W, y = Math.floor(i / W)
  if (lamp && x > 280 && y > 280) return lamp
  return x < 64 && y < 64 ? ((x >> 3) % 2 ? ink : paper) : 6
})
const contrast = (o: ArrayLike<number>) => o[20 * W + 20] - o[20 * W + 28]   // giữa vạch trắng − giữa vạch đen

describe('enhance', () => {
  it('giấy chỉ hơn mực 10 mức xám ⇒ chênh vượt xa 24 mức zxing cần', async () => {
    const o = (await load())(scene(7, 17), W, H)
    expect(contrast(o)).toBeGreaterThan(40)
  })
  it('đèn sáng ở góc khác không làm tem tối bị bỏ qua', async () => {
    const o = (await load())(scene(7, 17, 255), W, H)
    expect(contrast(o)).toBeGreaterThan(40)
  })
  it('hình đủ sáng giữ nguyên tương phản, không cháy mực thành trắng', async () => {
    const o = (await load())(scene(30, 230), W, H)
    expect(contrast(o)).toBeGreaterThan(190); expect(o[20 * W + 28]).toBeLessThan(40)
  })
})
