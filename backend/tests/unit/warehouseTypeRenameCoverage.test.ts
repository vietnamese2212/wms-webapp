// ST-37 (15/12): đổi tên Loại kho (`rename_warehouse_type`) sót cột lần thứ TƯ — `Location.serve_categories`
// (cửa xuất nhận loại nào, 10/09) và `reconcile_tasks.warehouse_type` (14/12). Lưới cũ `warehouse_type_column_coverage`
// (gói 00) chỉ chạy bậc full VÀ chỉ thấy cột đã có dữ liệu trùng mã loại ⇒ cột mới, chưa ai khai, lọt qua.
// Lưới này chạy mỗi push, không cần DB: mọi cột chữ / mảng chữ có TÊN mang nghĩa Loại kho trong `types/database.ts`
// phải có một lệnh UPDATE trong migration MỚI NHẤT định nghĩa hàm, hoặc nằm trong danh sách miễn trừ kèm lý do.
// Thêm cột Loại kho mới ⇒ thêm UPDATE vào hàm (migration mới, chép trọn thân đang chạy) — đừng thêm vào miễn trừ cho xanh.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import path from 'path'

const ROOT = path.join(__dirname, '../../')
const NAME = /(categor|warehouse_type|cargo_type|type_code|material_type|wh_type)/i

// Trùng chữ, khác nghĩa — KHÔNG phải mã Loại kho của app
const EXEMPT: Record<string, string> = {
  'hr_rules.category_id': 'mã loại QUY ĐỊNH (An toàn / Chuyên môn / Lưu ý → hr_rule_categories), không phải Loại kho',
  'Warehouse.warehouse_type': 'kiểu KHO (NPP / CENTRAL), không phải Loại kho',
  'Material.storage_category': 'nhóm bảo quản cũ (UHT / Fresh / Frozen) từ bản Prisma đầu',
  'erp_outbound_orders.item_category': 'Item Category thô của SAP (ZSD02), giữ nguyên văn nguồn',
  'erp_so_lines.item_category': 'Item Category thô của SAP (ZSD02), giữ nguyên văn nguồn',
}

function textColumnsByName(): string[] {
  const src = readFileSync(path.join(ROOT, 'src/types/database.ts'), 'utf8').replace(/\r\n/g, '\n')
  const tables = src.slice(src.indexOf('\n    Tables: {'), src.indexOf('\n    Views: {'))
  const out: string[] = []
  // mỗi bảng: "      <Tên>: {\n        Row: {\n ... \n        }"
  const re = /\n {6}("?)([A-Za-z_][A-Za-z0-9_]*)\1: \{\n {8}Row: \{\n([\s\S]*?)\n {8}\}/g
  for (let m = re.exec(tables); m; m = re.exec(tables)) {
    const table = m[2]
    for (const line of m[3].split('\n')) {
      const c = /^ {10}([a-z_][a-z0-9_]*): (.+)$/.exec(line)
      if (!c || !NAME.test(c[1])) continue
      if (!/^string(\[\])?( \| null)?$/.test(c[2].trim())) continue   // bỏ boolean / jsonb (map jsonb kiểm tay trong hàm)
      out.push(`${table}.${c[1]}`)
    }
  }
  return out
}

function latestRenameDef(): { file: string; body: string } {
  const dir = path.join(ROOT, 'migrations')
  const files = readdirSync(dir).filter(f => f.endsWith('.sql')).sort()
  let hit: { file: string; body: string } | null = null
  for (const f of files) {
    const s = readFileSync(path.join(dir, f), 'utf8')
    if (/CREATE OR REPLACE FUNCTION\s+(public\.)?rename_warehouse_type\s*\(/i.test(s)) hit = { file: f, body: s }
  }
  if (!hit) throw new Error('không thấy migration nào định nghĩa rename_warehouse_type')
  return hit
}

describe('rename_warehouse_type phủ đủ cột mang mã Loại kho (ST-37)', () => {
  const cols = textColumnsByName()
  const { file, body } = latestRenameDef()

  it('đọc được schema (bộ lọc tên không rỗng — test này không được xanh vì đọc hụt)', () => {
    expect(cols.length).toBeGreaterThan(20)
    expect(cols).toContain('Location.serve_categories')
    expect(cols).toContain('Location.categories')
  })

  it(`mọi cột có UPDATE trong ${file} hoặc được miễn trừ kèm lý do`, () => {
    const missing = cols.filter(tc => {
      if (EXEMPT[tc]) return false
      const [t, c] = tc.split('.')
      return !new RegExp(`UPDATE\\s+"?${t}"?\\s+SET[^;]*\\b${c}\\b`, 'i').test(body)
    })
    expect(missing).toEqual([])
  })

  it('miễn trừ không trỏ vào cột đã mất (danh sách tự dọn)', () => {
    expect(Object.keys(EXEMPT).filter(k => !cols.includes(k))).toEqual([])
  })
})
