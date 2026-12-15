// ST-46 (2) (rà Gemini 10/12, sửa 15/12): luật cất hàng ABC đọc khu đích qua cache 5 phút (`zonesOf` trong
// services/putawayContext.ts). Cửa nào ghi `WarehouseZone` (loại kho, bật/tắt, hạng nhặt) mà không bỏ cache thì 5 phút
// sau đó máy vẫn gợi ý cất vào khu đã tắt / khu đã đổi loại. Bản cũ chỉ cửa cấu hình Tối ưu vị trí gọi
// `invalidatePutawayZones`; cửa Khu vực (tạo / sửa / xoá) thì không.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join, relative } from 'path'

const SRC = join(__dirname, '..', '..', 'src')
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(n => {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) return n === 'types' ? [] : walk(p)
    return p.endsWith('.ts') ? [p] : []
  })
}
const WRITE = /from\(\s*'WarehouseZone'\s*\)\s*\.(insert|update|upsert|delete)\(/

describe('ghi WarehouseZone ⇒ bỏ cache khu của luật cất hàng', () => {
  const writers = walk(SRC).filter(f => WRITE.test(readFileSync(f, 'utf8')))
  it('có ít nhất hai cửa ghi (Khu vực + cấu hình Tối ưu vị trí) — mất cửa nào thì sửa danh sách', () => {
    expect(writers.map(f => relative(SRC, f).replace(/\\/g, '/')).sort()).toEqual(
      expect.arrayContaining(['controllers/wms/slottingController.ts', 'controllers/wms/zoneController.ts']))
  })
  for (const f of writers) {
    it(`${relative(SRC, f).replace(/\\/g, '/')} gọi invalidatePutawayZones`, () => {
      expect(readFileSync(f, 'utf8')).toMatch(/invalidatePutawayZones\(/)
    })
  }
  it('cửa sửa khu: bỏ cache SAU khi ghi, và cascade xuống vị trí TRƯỚC khi ghi khu (lỗi cascade trả về, không nuốt)', () => {
    const z = readFileSync(join(SRC, 'controllers', 'wms', 'zoneController.ts'), 'utf8')
    const upd = z.slice(z.indexOf('export async function updateZone'), z.indexOf('export async function deleteZone'))
    const iCascade = upd.indexOf('cascadeZoneToLocations(')
    const iWrite = upd.search(/from\('WarehouseZone'\)\s*\.update\(/)
    expect(iCascade).toBeGreaterThan(0)
    expect(iCascade).toBeLessThan(iWrite)
    expect(upd).toMatch(/if \(cErr\) return failRes\(res, cErr\)/)
    expect(z).not.toMatch(/console\.error\('\[zone cascade/)
  })
})
