// User chốt 16/12 (rà Gemini ST-40(2)): bảng hồ sơ "Truy xuất theo thùng" ghi hành trình hàng của toàn công ty ⇒ chỉ người có
// quyền ĐIỀU TRA (traceability.investigate) được xem danh sách và chi tiết; quyền xem Truy xuất lô (view) không đủ.
// Màn hình ẩn tab theo cùng quyền (LotTrace.tsx). Gói 39 [12g] kiểm bằng tài khoản thật.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const routes = readFileSync(join(__dirname, '../../src/routes/wms.ts'), 'utf8')
const fe = readFileSync(join(__dirname, '../../../frontend/src/pages/wms/LotTrace.tsx'), 'utf8')

describe('hồ sơ Truy xuất theo thùng chỉ cho người có quyền điều tra', () => {
  it('mọi route /trace/investigations đòi traceability.investigate', () => {
    const lines = routes.split(/\r?\n/).filter(l => /router\.\w+\s*\(\s*'\/trace\/investigations/.test(l))
    expect(lines.length).toBeGreaterThanOrEqual(4)
    for (const l of lines) expect(l, l).toMatch(/requirePerm\('traceability', 'investigate'\)/)
  })
  it('màn Truy xuất lô ẩn tab hồ sơ khi thiếu quyền điều tra', () => {
    expect(fe).toMatch(/canInvestigate \? TABS : TABS\.filter\(t => t\.key !== 'carton'\)/)
    expect(fe).toMatch(/tab === 'carton' && canInvestigate &&/)
  })
})
