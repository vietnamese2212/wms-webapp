import { describe, expect, it } from 'vitest'
import { dockHolderList, docksHeldTooLong, staleDockNote } from '../../src/utils/dockNote'

const r = (license_plate: string | null, dock_assigned_at: string | null, group_code: string | null = null) => ({ license_plate, dock_assigned_at, group_code })
describe('staleDockNote — xe giữ cửa từ hôm trước', () => {
  it('xe vào cửa hôm nay thì không thêm gì', () => expect(staleDockNote([r('29C1', '2027-01-02T02:00:00')], '2027-01-02')).toBe(''))
  it('tính ngày theo giờ Việt Nam: 23:30 UTC hôm trước là sáng hôm nay', () => expect(staleDockNote([r('29C1', '2027-01-01T23:30:00')], '2027-01-02')).toBe(''))
  it('nêu biển số, ngày, chuyến và cách gỡ; xe lâu nhất đứng trước', () => {
    const s = staleDockNote([r('29C2', '2026-12-21T23:36:00', 'B'), r('29FL05', '2026-09-16T03:59:00', 'A')], '2027-01-02')
    expect(s).toContain('29FL05 từ 16/09 (chuyến A), 29C2 từ 22/12 (chuyến B)')
    expect(s).toContain('Bỏ bắt đầu')
  })
  it('nhiều xe thì gọn lại; chưa có giờ vào cửa thì bỏ qua', () => expect(staleDockNote([1, 2, 3, 4].map(i => r('X' + i, '2026-12-01T00:00:00')).concat(r('Y', null)), '2027-01-02')).toContain('và 1 xe nữa'))
})

describe('docksHeldTooLong — cảnh báo cửa bị giữ quá một ngày', () => {
  const now = Date.parse('2027-01-02T10:00:00Z')
  const h = (dock: string | null, at: string | null, plate = 'X') => ({ ...r(plate, at), dock_location_id: dock })
  it('xe ca đêm mới giữ 12 giờ (đã sang ngày) thì chưa báo; đủ 24 giờ mới báo', () => {
    expect(docksHeldTooLong([h('A', '2027-01-01T22:00:00')], now).size).toBe(0)
    expect(docksHeldTooLong([h('A', '2027-01-01T10:00:00')], now).size).toBe(1)
  })
  it('gom theo cửa; bỏ dòng không có cửa / không có giờ', () => {
    const m = docksHeldTooLong([h('A', '2026-09-16T03:59:00', '29FL05'), h('A', '2026-12-22T00:00:00', '29C88888'), h('B', '2026-12-30T00:00:00'), h(null, '2026-12-01T00:00:00'), h('C', null)], now)
    expect([...m.keys()]).toEqual(['A', 'B'])
    expect(dockHolderList(m.get('A')!)).toBe('29FL05 từ 16/09, 29C88888 từ 22/12')
  })
})
