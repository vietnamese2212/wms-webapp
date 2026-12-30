// Khung bám tem trên hình trực tiếp của máy quấn (scripts/sentech/track.mjs): đọc ra mã thì thưa và chậm, khung vẫn phải nằm đúng trên tem ở hình đang xem.
import { describe, it, expect } from 'vitest'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

interface Patch { w: number; h: number }
interface Tracker { frame(px: Uint8Array, w: number, h: number, t: number): void; code(text: string, t: number, p: number[][], patch: Patch | null): void; marks(): { text: string; p: number[][] }[]; clear(): void }
const load = () => import(pathToFileURL(path.resolve(__dirname, '../../../scripts/sentech/track.mjs')).href) as Promise<{ createTracker(): Tracker; tagPatch(full: Uint8Array, W: number, H: number, p: number[][]): Patch | null }>
const W = 960, H = 480, Q = 50, rnd = (x: number, y: number) => { const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5; return v - Math.floor(v) }
const at = (t: number) => ({ x: 200 + t * 0.2, y: 240 + Math.round(Math.sin(t / 300) * 12) })
/** Mặt thùng tối có vân, tem ô vuông chạy ngang; `tag` = tem có trong hình không. */
function full(t: number, tag = true) {
  const o = new Uint8Array(W * H), c = at(t)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = x - c.x, v = y - c.y, on = tag && Math.abs(u) < Q && Math.abs(v) < Q
    o[y * W + x] = 10 + (on ? (rnd(Math.floor(u / 5) + 40, Math.floor(v / 5) + 40) > 0.5 ? 34 : 0) : 14 * rnd(Math.floor((x - t * 0.2) / 40) + 90, y / 32 | 0)) + 5 * rnd(x + t, y)
  }
  return o
}
const small = (f: Uint8Array) => { const o = new Uint8Array(W * H / 16); for (let y = 0; y < H / 4; y++) for (let x = 0; x < W / 4; x++) { let s = 0; for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) s += f[(4 * y + j) * W + 4 * x + i]; o[y * W / 4 + x] = s / 16 } return o }
const corners = (t: number) => { const c = at(t); return [[-Q, -Q], [Q, -Q], [Q, Q], [-Q, Q]].map(([a, b]) => [(c.x + a) / W, (c.y + b) / H]) }

describe('khung bám tem', () => {
  it('kết quả đọc tới muộn nửa giây: khung vẫn nằm đúng tem ở hình đang xem, rồi bám tiếp khi chưa đọc lại được', async () => {
    const { createTracker, tagPatch } = await load(), k = createTracker()
    let worst = 0, seen = 0
    for (let t = 0; t <= 1260; t += 70) {
      k.frame(small(full(t)), W / 4, H / 4, t)
      if (t === 560) k.code('A', 70, corners(70), tagPatch(full(70), W, H, corners(70)))     // hình lúc 70 ms, 490 ms sau mới giải xong
      if (t < 560) { expect(k.marks()).toEqual([]); continue }
      const [m] = k.marks(); expect(m?.text).toBe('A'); seen++
      worst = Math.max(worst, Math.abs(m.p.reduce((n, c) => n + c[0], 0) / 4 * W - at(t).x), Math.abs(m.p.reduce((n, c) => n + c[1], 0) / 4 * H - at(t).y))
    }
    expect(seen).toBe(11)
    expect(worst).toBeLessThan(5)                       // tem rộng 100 điểm
  })
  it('tem quay khuất / rời khung ⇒ khung mất trong nửa giây, không dính lại trên thùng', async () => {
    const { createTracker, tagPatch } = await load(), k = createTracker()
    k.frame(small(full(0)), W / 4, H / 4, 0); k.code('A', 0, corners(0), tagPatch(full(0), W, H, corners(0)))
    expect(k.marks()).toHaveLength(1)
    for (let t = 70; t <= 560; t += 70) k.frame(small(full(t, false)), W / 4, H / 4, t)
    expect(k.marks()).toEqual([])
    k.frame(small(full(630)), W / 4, H / 4, 630); expect(k.marks()).toEqual([])      // chỉ đọc ra mã mới có khung lại
  })
  it('không đọc lại được mã nữa ⇒ khung mất sau hơn một giây, dù mảnh hình trông vẫn giống; đọc lại được thì khung có lại', async () => {
    const { createTracker, tagPatch } = await load(), k = createTracker(), still = full(0), read = (t: number) => k.code('A', t, corners(0), tagPatch(still, W, H, corners(0)))
    const run = (from: number, to: number) => { for (let t = from; t <= to; t += 70) k.frame(small(still), W / 4, H / 4, t) }
    run(0, 0); read(0); run(70, 1120); expect(k.marks()).toHaveLength(1)      // tem đứng yên trước camera
    read(1120); run(1190, 2240); expect(k.marks()).toHaveLength(1)            // còn đọc được thì còn khung
    run(2310, 2450); expect(k.marks()).toEqual([])
    read(2450); expect(k.marks()).toHaveLength(1)
  })
  it('ô mã quá nhỏ hoặc chưa có hình ⇒ không vẽ gì', async () => {
    const { createTracker, tagPatch } = await load(), k = createTracker()
    k.code('A', 0, corners(0), tagPatch(full(0), W, H, corners(0))); expect(k.marks()).toEqual([])
    expect(tagPatch(full(0), W, H, [[.5, .5], [.51, .5], [.51, .51], [.5, .51]])).toBeNull()
  })
})
