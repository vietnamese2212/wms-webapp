// C45 LẶP (14/12, test app tại máy — gói 57 [8]): quy tắc "chỉ định đúng NSX" cắt ngày bằng `new Date(x).toISOString()`.
// Cột `InventoryEntry.production_date` là `timestamp without time zone` ⇒ PostgREST trả "2026-12-07T00:00:00" (không offset)
// ⇒ máy chủ giờ VN hiểu là 00:00 giờ VN = 17:00 UTC hôm TRƯỚC ⇒ khớp lệch một ngày, không lấy được pallet nào. Vercel chạy UTC
// nên người dùng chưa thấy; máy chủ giờ VN (chạy tại máy, đơn vị triển khai riêng) thì sai. Test ép giờ máy = VN.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { palletMeetsDateRule, type DateRulePallet } from '../../src/services/directedTasks'

describe('EXACT NSX — mốc DB không offset đọc như UTC, không theo giờ máy', () => {
  const tz0 = process.env.TZ
  beforeAll(() => { process.env.TZ = 'Asia/Ho_Chi_Minh' })
  afterAll(() => { if (tz0 === undefined) delete process.env.TZ; else process.env.TZ = tz0 })

  const pallet = (production_date: string, extra: Partial<DateRulePallet> = {}): DateRulePallet => ({ production_date, pallet_code: 'QA-P', ...extra })

  it('giờ máy thật sự là giờ VN trong test này', () => {
    expect(new Date('2026-12-07T00:00:00').getTimezoneOffset()).toBe(-420)
  })
  it('NSX "2026-12-07T00:00:00" (không offset) khớp EXACT 2026-12-07; không khớp ngày trước đó', () => {
    expect(palletMeetsDateRule(pallet('2026-12-07T00:00:00'), null, { kind: 'EXACT', value: '2026-12-07' })).toBe(true)
    expect(palletMeetsDateRule(pallet('2026-12-07T00:00:00'), null, { kind: 'EXACT', value: '2026-12-06' })).toBe(false)
  })
  it('cột ngày thuần, chuỗi có offset và HSD tường minh cùng ra đúng ngày', () => {
    expect(palletMeetsDateRule(pallet('2026-12-07'), null, { kind: 'EXACT', value: '2026-12-07' })).toBe(true)
    expect(palletMeetsDateRule(pallet('2026-12-07T00:00:00+00:00'), null, { kind: 'EXACT', value: '2026-12-07' })).toBe(true)
    expect(palletMeetsDateRule(pallet('2026-01-01T00:00:00', { expiry_date: '2027-04-28T00:00:00' }), null, { kind: 'EXACT', value: '2027-04-28' })).toBe(true)
  })
})
