// Cognex làm camera (frontend/src/utils/cognexCam.ts): phần tính thuần — tự chỉnh sáng và số độ nét để vặn ống kính.
import { describe, it, expect } from 'vitest'
import { lightToCamera, lightCap, nextLight, focusScore, kthSmallest, LINKED_CAMS, LINKED_CAM_KEYS } from '../../../frontend/src/utils/cognexCam'

describe('lightToCamera', () => {
  it('luôn nằm trong giới hạn của DataMan 362 và giữ đúng tích sáng', () => {
    for (const l of [0.2, 0.7, 1, 12, 15, 60, 120, 300, 900, 1240, 3100]) {
      const c = lightToCamera(l)
      expect(c.exposure).toBeGreaterThanOrEqual(100); expect(c.exposure).toBeLessThanOrEqual(100000)
      expect(c.gain).toBeGreaterThanOrEqual(1); expect(c.gain).toBeLessThanOrEqual(31)
      expect(Math.abs((c.exposure / 1000) * c.gain - l) / l).toBeLessThan(0.02)
    }
  })
  it('thiếu sáng thì giữ phơi 1 ms, tăng khuếch đại hết rồi mới phơi dài (tem chạy qua không nhòe)', () => {
    expect(lightToCamera(31)).toEqual({ exposure: 1000, gain: 31 })
    expect(lightToCamera(60)).toEqual({ exposure: 1935, gain: 31 })
    expect(lightToCamera(99999)).toEqual({ exposure: 100000, gain: 31 })
  })
  it('Sentech: giữ phơi 0,5 ms (tem 10 km/h), khuếch đại không quá 10,9 lần, đúng tích sáng', () => {
    const s = LINKED_CAMS.sentech
    expect(lightToCamera(0.3, s)).toEqual({ exposure: 300, gain: 1 })
    expect(lightToCamera(5, s)).toEqual({ exposure: 500, gain: 10 })
    expect(lightToCamera(10.9, s)).toEqual({ exposure: 1000, gain: 10.9 })
    expect(lightToCamera(99999, s)).toEqual({ exposure: 100000, gain: 10.9 })
    for (const l of [0.2, 0.5, 3, 40, 500, 1000]) { const c = lightToCamera(l, s); expect(Math.abs((c.exposure / 1000) * c.gain - l) / l).toBeLessThan(0.02) }
  })
  it('Sentech: khung tối đen cũng không tự phơi quá 1 ms; bấm Sáng hơn mới nới', () => {
    const s = LINKED_CAMS.sentech
    const settle = (steps: number) => { let l = 40; for (let i = 0; i < 20; i++) l = nextLight(l, 5, 200, lightCap(s, steps)); return lightToCamera(l, s).exposure }
    expect(settle(0)).toBe(1000); expect(settle(1)).toBe(2000); expect(settle(9)).toBe(100000)
    expect(lightCap(LINKED_CAMS.cognex)).toBe(3100)
  })
  it('mỗi camera một cổng cầu nối riêng', () => {
    expect(new Set(LINKED_CAM_KEYS.map(k => LINKED_CAMS[k].url)).size).toBe(LINKED_CAM_KEYS.length)
  })
})

describe('nextLight', () => {
  const settle = (scene: number, start: number) => {   // scene = mức xám trên mỗi đơn vị sáng
    let l = start, n = 0
    for (; n < 30; n++) { const next = nextLight(l, Math.min(255, scene * l), 190); if (next === l) break; l = next }
    return { bright: Math.min(255, scene * l), n }
  }
  it('từ tối đen hay cháy trắng đều về mức sáng đích, không dao động', () => {
    for (const [scene, start] of [[0.2, 60], [3, 60], [100, 60], [1, 3000], [60, 900]]) {
      const r = settle(scene, start)
      expect(r.n).toBeLessThan(20)
      expect(Math.abs(r.bright - 190)).toBeLessThanOrEqual(190 * 0.12)
    }
  })
  it('che kín ống kính thì dừng ở mức tối đa', () => {
    let l = 60
    for (let i = 0; i < 20; i++) l = nextLight(l, 0, 190)
    expect(l).toBe(3100)
  })
})

describe('focusScore', () => {
  const N = 96
  const bars = (blur: number, hi: number) => {
    const raw = Array.from({ length: N * N }, (_, i) => (Math.floor((i % N) / 8) % 2 ? hi : 20))
    if (!blur) return raw
    return raw.map((_, i) => { const y = Math.floor(i / N), x = i % N; let s = 0, n = 0; for (let k = -blur; k <= blur; k++) if (x + k >= 0 && x + k < N) { s += raw[y * N + x + k]; n++ } return s / n })
  }
  it('càng nhòe số càng thấp', () => {
    const s = [0, 1, 2, 4].map(b => focusScore(bars(b, 200), N, N))
    expect(s[0]).toBe(100)
    for (let i = 1; i < s.length; i++) expect(s[i]).toBeLessThan(s[i - 1])
  })
  it('không đổi theo độ sáng của khung', () => {
    expect(Math.abs(focusScore(bars(2, 110), N, N) - focusScore(bars(2, 220), N, N))).toBeLessThanOrEqual(2)
  })
  it('khung chỉ có hạt nhiễu thì không báo nét', () => {
    let seed = 7
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
    const grain = Array.from({ length: N * N }, () => 30 + 10 * (rnd() + rnd() + rnd() - 1.5))   // độ lệch chuẩn 5
    expect(focusScore(grain, N, N)).toBeGreaterThan(25)          // không trừ nhiễu: tưởng là có nét
    expect(focusScore(grain, N, N, 2.4 * 5)).toBeLessThan(15)
  })
  it('khung đen không báo nét', () => expect(focusScore(new Array(N * N).fill(8), N, N)).toBe(0))
})

describe('kthSmallest', () => {
  it('ra đúng phần tử như khi sắp xếp cả mảng, kể cả nhiều số trùng', () => {
    let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    for (let round = 0; round < 200; round++) {
      const n = 1 + Math.floor(rnd() * 400), span = round % 3 ? 256 : 3
      const src = Float64Array.from({ length: n }, () => Math.floor(rnd() * span)), sorted = Float64Array.from(src).sort()
      for (const k of [0, n >> 1, n - 1, Math.floor(rnd() * n)]) expect(kthSmallest(Float64Array.from(src), k)).toBe(sorted[k])
    }
  })
})
