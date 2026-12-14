// C45 LẶP (14/12, rà theo yêu cầu user): `InventoryEntry.production_date` / `import_date` là `timestamp without time zone` ⇒
// PostgREST trả "2026-04-02T00:00:00" (không offset). `new Date()` hiểu chuỗi đó theo GIỜ MÁY: trình duyệt ở VN (UTC+7) và máy
// chủ đặt ở VN đọc sớm 7 giờ ⇒ %Date trên màn thấp hơn số backend (Vercel, UTC) dùng để chặn — đo staging 14/12: 2.744 / 19.590
// pallet tồn lệch 1 điểm khi làm tròn; "còn N ngày" thiếu 1 ngày suốt 00:00–07:00 giờ VN. Test ép giờ máy = VN: bản BE và FE
// đọc chuỗi không offset phải ra ĐÚNG như khi chuỗi mang "Z" (UTC — nghĩa đã ghi), và hai bản vẫn khớp nhau.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import * as BE from '../../src/utils/shelfLife'
import * as FE from '../../../frontend/src/utils/shelfLife'
import { rotationDateOf } from '../../src/utils/rotation'

const DAY = 86_400_000

describe('mốc DB không offset đọc như UTC ở cả BE lẫn FE — máy đặt giờ VN', () => {
  const tz0 = process.env.TZ
  beforeAll(() => { process.env.TZ = 'Asia/Ho_Chi_Minh' })
  afterAll(() => { if (tz0 === undefined) delete process.env.TZ; else process.env.TZ = tz0 })

  const mat = { shelf_life_days: 45, supplier_shelf_life_overrides: null }
  // lúc 02:00 giờ VN (19:00 UTC hôm trước) — khung giờ "còn N ngày" lệch rõ nhất
  const now = Date.UTC(2026, 11, 13, 19, 0, 0)
  const naive = { production_date: '2026-11-20T00:00:00' }
  const utc = { production_date: '2026-11-20T00:00:00Z' }

  it('giờ máy thật sự là giờ VN trong test này', () => {
    expect(new Date('2026-11-20T00:00:00').getTimezoneOffset()).toBe(-420)
  })
  it('HSD hiệu lực (V1 = NSX + hạn dùng) chỉ cùng một mốc dù chuỗi có hay không có offset', () => {
    expect(BE.effectiveExpiryMs(naive, mat)).toBe(Date.UTC(2027, 0, 4))
    expect(FE.effectiveExpiryMs(naive, mat)).toBe(Date.UTC(2027, 0, 4))
  })
  it('%Date: không offset = có offset; FE = round(BE)', () => {
    const be = BE.computePctDate(naive, mat, now)
    expect(be).toBeCloseTo(BE.computePctDate(utc, mat, now) as number, 9)
    expect(FE.computePctDate(naive, mat, now)).toBe(Math.round(be as number))
  })
  it('"còn N ngày": không offset = có offset', () => {
    const later = { production_date: '2026-12-10T00:00:00' }
    expect(BE.computeDaysLeft(later, mat, now)).toBeCloseTo(BE.computeDaysLeft({ production_date: '2026-12-10T00:00:00Z' }, mat, now) as number, 9)
    expect(FE.computeDaysLeft(later, mat, now)).toBe(Math.floor((Date.UTC(2027, 0, 24) - now) / DAY))
  })
  it('tem V2 (HSD là cột ngày thuần) + NSX không offset: mẫu số = HSD − NSX theo UTC', () => {
    const v2 = { production_date: '2026-11-20T00:00:00', expiry_date: '2027-01-04' }
    const pct = (Date.UTC(2027, 0, 4) - now) / (Date.UTC(2027, 0, 4) - Date.UTC(2026, 10, 20)) * 100
    expect(BE.computePctDate(v2, null, now)).toBeCloseTo(pct, 9)
    expect(FE.computePctDate(v2, null, now)).toBe(Math.round(pct))
  })
  it('ngày đại diện FEFO (HSD) không lùi một ngày', () => {
    expect(rotationDateOf(naive, mat, 'FEFO')).toBe('2027-01-04')
  })
})
