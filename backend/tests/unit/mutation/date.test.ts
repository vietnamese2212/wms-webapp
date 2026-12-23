// Hạn dùng — dữ liệu khuyết (23/12, đợt làm hỏng code).
import { describe, it, expect } from 'vitest'
import { computePctDate, resolveShelfLife } from '../../../src/utils/shelfLife'
const day = (d: string) => Date.parse(`${d}T00:00:00Z`)
type E = Parameters<typeof computePctDate>[0]
const e = (o: object) => ({ production_date: null, expiry_date: null, shelf_life_days: null, ncc_id: null, ...o }) as E
const mat = (o: object = {}) => ({ shelf_life_days: null, supplier_shelf_life_overrides: null, ...o }) as Parameters<typeof computePctDate>[1]
describe('%Date khi thiếu dữ liệu', () => {
  it('có hạn, thiếu ngày sản xuất, thiếu cả số ngày hạn ⇒ không tính được (không ra 0 hay vô cực)', () => {
    expect(computePctDate(e({ expiry_date: '2026-06-01' }), mat(), day('2026-05-01'))).toBeNull()
    expect(computePctDate(e({ expiry_date: '2026-06-01' }), mat(), day('2026-07-01'))).toBeNull()
  })
  it('có hạn, thiếu ngày sản xuất ⇒ mẫu số là số ngày hạn của mã', () => {
    expect(computePctDate(e({ expiry_date: '2026-06-11', shelf_life_days: 20 }), mat(), day('2026-06-01'))).toBeCloseTo(50, 0)
  })
  it('không hạn, không ngày sản xuất ⇒ trống', () => expect(computePctDate(e({ shelf_life_days: 20 }), mat(), day('2026-06-01'))).toBeNull())
})
describe('số ngày hạn dùng', () => {
  it('hạn riêng của nhà cung cấp trống hoặc 0 thì bỏ qua; hạn ghi trên lô bằng 0 cũng vậy', () => {
    const m = (d: number | null) => mat({ shelf_life_days: 90, supplier_shelf_life_overrides: [{ transport_company_id: 'n', shelf_life_days: d }] })
    expect([resolveShelfLife(null, m(30), 'n'), resolveShelfLife(null, m(null), 'n'), resolveShelfLife(null, m(0), 'n'), resolveShelfLife(0, m(30), 'n'), resolveShelfLife(10, m(30), 'n'), resolveShelfLife(null, mat({ shelf_life_days: 90 }), 'n')]).toEqual([30, 90, 90, 30, 10, 90])
  })
})
