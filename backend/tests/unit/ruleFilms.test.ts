// Phim minh hoạ quy định: tệp khai trong SCENES phải có thật, đủ nhẹ cho 4G, và mốc bước phải tăng dần trong độ dài phim.
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { resolve } from 'path'

const FE = resolve(__dirname, '../../../frontend')
const src = readFileSync(resolve(FE, 'src/components/hr/RuleScene.tsx'), 'utf8')
const films = src.split('film: {').slice(1).map(b => b.split('] } }')[0]).filter(b => b.includes('/rule-films/'))

describe('phim minh hoạ quy định', () => {
  it('đọc được danh sách phim', () => expect(films.length).toBeGreaterThanOrEqual(5))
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

// Kho ảnh minh hoạ: danh sách trong rulePics.ts và tệp trong public/rule-pics phải khớp hai chiều, ảnh nhẹ, là .jpg (.png bị PWA tải sẵn cả kho về máy).
describe('kho ảnh minh hoạ quy định', () => {
  const ts = readFileSync(resolve(FE, 'src/components/hr/rulePics.ts'), 'utf8')
  const keys = [...ts.slice(ts.indexOf('GROUPS_RAW'), ts.indexOf('const VERSIONS')).matchAll(/\b([a-z0-9_]{2,40}): '/g)].map(m => m[1])
  const ver = Object.fromEntries([...(ts.match(/const VERSIONS[^=]*= \{([^}]*)\}/)![1]).matchAll(/([a-z0-9_]+): (\d+)/g)].map(m => [m[1], m[2]]))
  const want = keys.map(k => `${k}-${ver[k] ?? 1}.jpg`), dir = resolve(FE, 'public/rule-pics'), have = readdirSync(dir)
  it('không mã nào khai hai lần', () => expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]))
  it('mỗi mã có tệp, không tệp nào thừa', () => { expect(keys.length).toBeGreaterThan(100); expect([...have].sort()).toEqual([...want].sort()) })
  it('mỗi ảnh dưới 200 KB', () => expect(have.filter(f => statSync(resolve(dir, f)).size > 200 * 1024)).toEqual([]))
})
