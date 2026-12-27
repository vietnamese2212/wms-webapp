// Khuôn body `.strict()` của route phải nhận cờ `qty_semantics` mà interceptor axios gắn vào MỌI lệnh ghi (frontend/src/api/client.ts).
// Quên là bộ kiểm gọi API vẫn xanh còn bấm trên màn thì 400 "trường không nhận" (dòng xe 11/2026 · Nhập upload 27/12).
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { zLinePatch } from '../../src/controllers/wms/inboundUploadController'

const SRC = join(__dirname, '..', '..', 'src')
const walk = (d: string): string[] => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [] })

describe('khuôn body strict nhận cờ chung của giao diện', () => {
  it('mọi khuôn `export const z… .strict()` và `validate({ body: … .strict() })` có qty_semantics', () => {
    const bad: string[] = []
    for (const f of [...walk(join(SRC, 'controllers')), ...walk(join(SRC, 'routes'))]) {
      const s = readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
      const shared = /const zFlag = \{ qty_semantics:/.test(s)
      const has = (t: string) => t.includes('qty_semantics') || (shared && t.includes('...zFlag'))
      for (const m of s.matchAll(/\nexport const (z\w+)\s*=([\s\S]*?)(?=\n(?:export|const|function|async|\/\/|\/\*|type)\b|\n\n)/g)) if (/\.strict\(\)/.test(m[2]) && !has(m[2])) bad.push(`${f.slice(SRC.length + 1)}: ${m[1]}`)
      for (const m of s.matchAll(/validate\(\{[^\n]*body:[^\n]*\.strict\(\)[^\n]*/g)) if (!has(m[0])) bad.push(`${f.slice(SRC.length + 1)}: ${m[0].slice(0, 80)}`)
    }
    expect(bad).toEqual([])
  })
  it('sửa dòng lô Nhập upload nhận đúng body giao diện gửi, vẫn chặn trường lạ', () => {
    expect(zLinePatch.safeParse({ pallet_count: 3, qty_semantics: 'base' }).success).toBe(true)
    expect(zLinePatch.safeParse({ pallet_count: 3, la: 1 }).success).toBe(false)
    expect(zLinePatch.safeParse({ pallet_count: 3, per_pallet: 5 }).success).toBe(false)
  })
})
