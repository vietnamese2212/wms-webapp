// ST-C02 (15/12): "lần kiểm gần nhất" của Luân phiên ABC (cycle_count_info) chỉ đọc dòng KIỂM (is_count) của StocktakeLog.
// Sổ này lớn theo năm và đa số dòng là chuyển vị trí, nên câu đó phải có chỉ mục riêng mang điều kiện is_count —
// thiếu chỉ mục là quét cả bảng (đo tại máy 2 triệu dòng: 511 ms → 11 ms). Test giữ cặp "câu SQL ↔ chỉ mục" khớp nhau.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(__dirname, '..', '..', 'migrations')
const sqls = readdirSync(dir).filter(f => f.endsWith('.sql')).sort().map(f => readFileSync(join(dir, f), 'utf8'))

describe('StocktakeLog — chỉ mục cho dòng kiểm kê', () => {
  it('cycle_count_info mới nhất vẫn lọc is_count theo kho + mã', () => {
    const def = sqls.filter(s => /FUNCTION public\.cycle_count_info\(/.test(s)).pop() ?? ''
    expect(def, 'không thấy định nghĩa SQL cycle_count_info').not.toBe('')
    expect(def).toMatch(/FROM "StocktakeLog"\s+WHERE warehouse_id[^\n]*material_id IS NOT NULL AND is_count/)
  })
  it('có chỉ mục một phần (warehouse_id, material_id, counted_at …) WHERE is_count trên StocktakeLog', () => {
    const re = /CREATE INDEX[^;]*ON public\."StocktakeLog"\s*\(\s*warehouse_id\s*,\s*material_id\s*,\s*counted_at[^)]*\)\s*WHERE\s+is_count\s*;/
    expect(sqls.some(s => re.test(s)), 'thiếu chỉ mục WHERE is_count — cycle_count_info sẽ quét cả sổ').toBe(true)
  })
})
