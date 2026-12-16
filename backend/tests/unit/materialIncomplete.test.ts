// "Thiếu thông tin" của danh mục Mã hàng dùng CÙNG luật với cửa thêm mã (materialMissingFields) — 16/12.
// Lỗi cũ: ô đếm + bộ lọc (SQL is_incomplete của materials_page / materials_summary) và tô đỏ dòng (hàm riêng trong Materials.tsx)
// báo mã phi hàng hoá, mã bán thành phẩm, mã pallet mang hàng là "thiếu" Loại hàng / Thùng-Pallet / HSD / Pallet-EA mà form không đòi.
// Bản FE ⇄ BE của luật gác ở tests/mirror/materialRequired.mirror.test.ts.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const MIG = join(__dirname, '../../migrations')

/** Biểu thức is_incomplete trong bản MỚI NHẤT của hàm (theo tên file migration). */
function latestIncompleteExpr(fn: string): { file: string; expr: string } {
  const files = readdirSync(MIG).filter(f => f.endsWith('.sql')).sort()
  const re = new RegExp(`FUNCTION\\s+public\\.${fn}\\s*\\(`, 'i')
  const defs = files.filter(f => re.test(readFileSync(join(MIG, f), 'utf8')))
  expect(defs.length, `chưa có migration định nghĩa ${fn}`).toBeGreaterThan(0)
  const file = defs[defs.length - 1]
  const sql = readFileSync(join(MIG, file), 'utf8')
  const body = sql.slice(sql.search(re))
  const end = body.indexOf('AS is_incomplete')
  expect(end, `${file}: không thấy is_incomplete trong ${fn}`).toBeGreaterThan(0)
  const start = body.lastIndexOf('AS is_dup', end)
  return { file, expr: body.slice(start, end).replace(/--[^\n]*/g, '') }
}

describe('SQL is_incomplete = luật materialMissingFields', () => {
  for (const fn of ['materials_page', 'materials_summary']) {
    it(`${fn}: miễn phi hàng hoá / bán thành phẩm; pallet mang hàng không cần HSD / Pallet-EA`, () => {
      const { file, expr } = latestIncompleteExpr(fn)
      expect(expr, file).toMatch(/NOT\s*\(\s*b\.f_non_stock\s+OR\s+b\.f_semi\s*\)\s+AND\s*\(/i)
      expect(expr.match(/NOT\s+b\.f_pallet\b/gi)?.length ?? 0, `${file}: HSD + Pallet/EA phải cùng miễn pallet mang hàng`).toBe(2)
      expect(expr, `${file}: Base Unit toàn khoảng trắng = thiếu (như form)`).toMatch(/btrim\(COALESCE\(b\.base_unit,\s*''\)\)\s*=\s*''/i)
    })
  }
})

describe('màn Mã hàng tô đỏ "Thiếu" bằng luật chung', () => {
  it('Materials.tsx gọi materialMissingFields của utils/materialRequired, không tự viết hàm riêng', () => {
    const src = readFileSync(join(__dirname, '../../../frontend/src/pages/masterdata/Materials.tsx'), 'utf8')
    expect(src).not.toMatch(/function\s+missingRequiredFields\s*\(/)
    expect(src).toMatch(/import\s*\{[^}]*\bmaterialMissingFields\b[^}]*\}\s*from\s*'@\/utils\/materialRequired'/)
    expect(src).toMatch(/materialMissingFields\(mat,\s*categoryRuleOf\(mat\.category,\s*whTypeMeta\)\)/)
  })
})
