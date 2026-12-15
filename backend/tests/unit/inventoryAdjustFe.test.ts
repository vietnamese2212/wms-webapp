// ST-46 (5) (rà Gemini 10/12, sửa 15/12): Điều chỉnh tồn cập nhật tạm (optimistic) ô tổng của bảng Tồn kho.
// Dòng giữ số GỐC (hộp), còn ô tổng `total_cartons_remaining` và `by_unit` là số QUY ĐỔI (thùng nếu mã có thùng — RPC
// inventory_band_totals / sumRemainingByIds dùng qty_entry_decimal). Bản cũ cộng thẳng delta gốc vào ô tổng ⇒ chỉnh +24 hộp
// làm ô Thùng nhảy +24 rồi tụt về +1 khi tải lại. Đọc nguồn FE — đủ để bản sửa không bị gỡ âm thầm.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { qtyEntryDecimal } from '../../src/utils/qtyUnits'

const hooks = readFileSync(join(__dirname, '..', '..', '..', 'frontend', 'src', 'api', 'hooks.ts'), 'utf8')
const body = (() => {
  const i = hooks.indexOf('export function useAdjustInventory(')
  return hooks.slice(i, hooks.indexOf('\nexport ', i + 10))
})()

describe('useAdjustInventory — ô tổng cộng delta QUY ĐỔI, dòng cộng delta GỐC', () => {
  it('dòng: cartons_remaining + adjustment (số gốc)', () => {
    expect(body).toMatch(/cartons_remaining:\s*Number\(e\.cartons_remaining \?\? 0\) \+ adjustment/)
  })
  it('ô tổng + by_unit: cộng qtyEntryDecimal(adjustment, mã) — không cộng thẳng adjustment', () => {
    expect(body).toMatch(/qtyEntryDecimal\(adjustment,/)
    expect(body).not.toMatch(/total_cartons_remaining \?\? 0\) \+ adjustment/)
    expect(body).toMatch(/by_unit:/)
  })
  it('mẫu số: +24 hộp của mã 24 hộp/thùng = +1 thùng ở ô tổng (BE và FE cùng một hàm quy đổi)', () => {
    expect(qtyEntryDecimal(24, { base_unit: 'HOP', entry_unit: 'THUNG', units_per_carton: 24 })).toBe(1)
  })
})
