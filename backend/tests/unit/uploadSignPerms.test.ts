// Rà Gemini IN-07 (a) (16/12, lớp C115): file Excel > 4 MB đi đường vé `/uploads/sign` → Storage → route nạp (`excelFromStorage`).
// Vé đòi một trong các quyền ở route `/uploads/sign`; route nạp đòi quyền riêng của nó. Thiếu cặp nào là người có đúng quyền
// nạp vẫn bị 403 khi file lớn (bản cũ: "Nhập nhiều mã" — `inbound.create` — không có trong danh sách vé).
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'

const DIR = join(__dirname, '../../src/routes')
const src = readdirSync(DIR).filter(f => f.endsWith('.ts')).map(f => readFileSync(join(DIR, f), 'utf8')).join('\n')
const statements = [...src.matchAll(/^router\.\w+\(\s*'[^']+'[\s\S]*?\)[ \t]*(\/\/[^\n]*)?$/gm)].map(m => m[0])
// `P('x')` ở routes/wms.ts = requirePerm('production', 'x')
const pairsOf = (s: string): string[] =>
  [...s.matchAll(/\[\s*'(\w+)'\s*,\s*'(\w+)'\s*\]|requirePerm\(\s*'(\w+)'\s*,\s*'(\w+)'\s*\)|\bP\(\s*'(\w+)'\s*\)/g)]
    .map(m => m[1] ? `${m[1]}.${m[2]}` : m[3] ? `${m[3]}.${m[4]}` : `production.${m[5]}`)

describe('vé tải file lớn nhận quyền của mọi route nạp Excel qua Storage', () => {
  it('mỗi route có excelFromStorage có ít nhất một quyền nằm trong danh sách của /uploads/sign', () => {
    const sign = statements.find(s => s.includes("'/uploads/sign'"))
    expect(sign).toBeTruthy()
    const allowed = new Set(pairsOf(sign!))
    const uploads = statements.filter(s => s.includes('excelFromStorage') && !s.includes("'/uploads/sign'"))
    expect(uploads.length).toBeGreaterThanOrEqual(8)
    const missing = uploads.filter(s => !pairsOf(s).some(p => allowed.has(p)))
      .map(s => `${(s.match(/'(\/[^']+)'/) ?? [])[1]} (${pairsOf(s).join(' | ')})`)
    expect(missing).toEqual([])
  })
})
