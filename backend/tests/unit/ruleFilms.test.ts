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

// Kho clip minh hoạ: danh sách trong rulePics.ts phải khớp hai chiều với clip (public/rule-clips) và ảnh bìa (public/rule-pics); tệp nhẹ; ảnh là .jpg (.png bị PWA tải sẵn cả kho về máy).
describe('kho clip minh hoạ quy định', () => {
  const ts = readFileSync(resolve(FE, 'src/components/hr/rulePics.ts'), 'utf8')
  const keys = [...ts.slice(ts.indexOf('GROUPS_RAW'), ts.indexOf('const VERSIONS')).matchAll(/\b([a-z0-9_]{2,40}): '/g)].map(m => m[1])
  const versions = (name: string) => Object.fromEntries([...(ts.match(new RegExp(`const ${name}[^=]*= \\{([^}]*)\\}`))![1]).matchAll(/([a-z0-9_]+): (\d+)/g)].map(m => [m[1], m[2]]))
  const ver = versions('VERSIONS'), clipVer = versions('CLIP_VERSIONS'), still = [...ts.match(/const STILL[^=]*= \[([^\]]*)\]/)![1].matchAll(/'([a-z0-9_]+)'/g)].map(m => m[1])
  const want = keys.map(k => `${k}-${ver[k] ?? 1}.jpg`), dir = resolve(FE, 'public/rule-pics'), have = readdirSync(dir)
  const clipDir = resolve(FE, 'public/rule-clips'), clips = readdirSync(clipDir)
  it('không mã nào khai hai lần', () => expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]))
  it('mỗi mã có ảnh bìa, không ảnh nào thừa', () => { expect(keys.length).toBeGreaterThan(100); expect([...have].sort()).toEqual([...want].sort()) })
  it('mỗi mã có clip (trừ mã khai trong STILL), không clip nào thừa', () => expect([...clips].sort()).toEqual(keys.filter(k => !still.includes(k)).map(k => `${k}-${clipVer[k] ?? 1}.mp4`).sort()))
  it('mỗi clip dưới 1,2 MB, phát được ngay khi đang tải (mục lục nằm trước hình), không có tiếng', () => {
    for (const f of clips) {
      const b = readFileSync(resolve(clipDir, f)), moov = b.indexOf('moov')
      expect(b.length, f).toBeLessThan(1.2 * 1024 * 1024); expect(moov > 0 && moov < b.indexOf('mdat'), `${f}: thiếu faststart`).toBe(true); expect(b.subarray(0, 8192).includes('soun'), `${f}: có tiếng`).toBe(false)
    }
  })
  it('mỗi ảnh dưới 200 KB', () => expect(have.filter(f => statSync(resolve(dir, f)).size > 200 * 1024)).toEqual([]))
})
