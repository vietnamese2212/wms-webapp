// Phim minh hoạ quy định: tệp khai trong SCENES phải có thật, đủ nhẹ cho 4G, và mốc bước phải tăng dần trong độ dài phim.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, statSync } from 'fs'
import { resolve } from 'path'

const FE = resolve(__dirname, '../../../frontend')
const src = readFileSync(resolve(FE, 'src/components/hr/RuleScene.tsx'), 'utf8')
const films = src.split('film: {').slice(1).map(b => b.split('] } }')[0]).filter(b => b.includes('/rule-films/'))

describe('phim minh hoạ quy định', () => {
  it('đọc được danh sách phim', () => expect(films.length).toBeGreaterThanOrEqual(2))
  it.each(films.map(f => [f.match(/src: '([^']+)'/)![1], f] as const))('%s: có tệp, dưới 5 MB, mốc bước hợp lệ', (mp4, f) => {
    const poster = f.match(/poster: '([^']+)'/)![1], seconds = Number(f.match(/seconds: ([\d.]+)/)![1])
    for (const p of [mp4, poster]) expect(existsSync(`${FE}/public${p}`), p).toBe(true)
    expect(statSync(`${FE}/public${mp4}`).size).toBeLessThan(5 * 1024 * 1024)
    const at = [...f.matchAll(/\{ at: ([\d.]+)/g)].map(m => Number(m[1]))
    expect(at[0]).toBe(0)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(at[at.length - 1]).toBeLessThan(seconds)
  })
})
