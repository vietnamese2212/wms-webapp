// Khoá dòng ở hai hàm DB của Mã hàng (16/12) — bản MỚI NHẤT trong backend/migrations phải còn khoá:
//  · material_units_reclassify: đổi cờ "Đơn vị đo" ⇒ khoá mọi mã dùng đơn vị đó làm đơn vị gốc TRƯỚC khi đếm / soát điều kiện,
//    không thì form / nạp Excel sửa mã cùng lúc lọt vào giữa bước soát và bước UPDATE (số / pallet chia cụt).
//  · material_dich_guard: đọc mã BTP cha ... FOR UPDATE — gắn mã dịch cùng lúc với bỏ cờ Bán thành phẩm của mã cha không lọt qua nhau.
// Migration sau này viết lại hàm mà quên khoá thì test đỏ.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const MIG = join(__dirname, '../../migrations')

/** Thân hàm trong migration MỚI NHẤT (theo tên file) có định nghĩa `FUNCTION public.<name>`. */
function latestFunctionBody(name: string): { file: string; body: string } {
  const files = readdirSync(MIG).filter(f => f.endsWith('.sql')).sort()
  const re = new RegExp(`FUNCTION\\s+public\\.${name}\\s*\\(`, 'i')
  const defs = files.filter(f => re.test(readFileSync(join(MIG, f), 'utf8')))
  expect(defs.length, `chưa có migration định nghĩa ${name}`).toBeGreaterThan(0)
  const file = defs[defs.length - 1]
  const sql = readFileSync(join(MIG, file), 'utf8')
  const from = sql.search(re)
  const tail = sql.slice(from)
  const end = tail.search(/END\s+\$(function|f|\$)?\$;/)
  return { file, body: end > 0 ? tail.slice(0, end) : tail }
}

describe('Mã hàng — khoá dòng ở hàm DB', () => {
  it('material_units_reclassify khoá các mã cùng đơn vị gốc trước khi soát / chuyển (khi p_apply)', () => {
    const { file, body } = latestFunctionBody('material_units_reclassify')
    const lock = body.search(/PERFORM\s+1\s+FROM\s+"Material"\s+WHERE\s+upper\(btrim\(base_unit\)\)\s*=\s*v_unit[^;]*FOR\s+UPDATE\s*;/i)
    expect(lock, `${file}: thiếu PERFORM … FOR UPDATE trên "Material" theo v_unit`).toBeGreaterThan(0)
    // khoá phải đứng TRƯỚC bước đếm / soát đầu tiên (SELECT count(*)) và trong nhánh p_apply
    const firstCount = body.search(/SELECT\s+count\(\*\)/i)
    expect(firstCount).toBeGreaterThan(0)
    expect(lock, `${file}: khoá phải đứng trước bước đếm / soát`).toBeLessThan(firstCount)
    expect(body.slice(0, lock)).toMatch(/IF\s+p_apply\s+THEN\s*$/i)
  })

  it('material_dich_guard đọc mã BTP cha bằng SELECT … FOR UPDATE', () => {
    const { file, body } = latestFunctionBody('material_dich_guard')
    expect(body, file).toMatch(/INTO\s+p\s+FROM\s+"Material"\s+WHERE\s+id\s*=\s*NEW\.dich_parent_id\s+FOR\s+UPDATE\s*;/i)
  })
})
