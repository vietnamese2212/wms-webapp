// Ca đang chạy theo giờ bắt đầu khai ở Cài đặt WMS → Ca nhập + trang mở đầu của người xưởng chế biến (01/01/2027)
import { describe, it, expect } from 'vitest'
import { shiftNow, vnMinutes } from '../../../frontend/src/utils/shiftNow'
import { noDashboardLanding } from '../../../frontend/src/config/landing'
import type { ModulePermissions } from '../../../frontend/src/config/permissions'

const S = (code: string, start_time: string | null, is_active = true) => ({ code, start_time, is_active })
const DAY = [S('CA3', '22:00'), S('CA1', '06:00'), S('CA2', '14:00'), S('HC', null)]
const at = (h: number, m = 0) => { const r = shiftNow(DAY, h * 60 + m); return r && `${r.shift.code}${r.dayOffset}` }

describe('shiftNow', () => {
  it('đúng ca ở từng mốc; đúng giờ bắt đầu là ca mới', () => {
    expect([at(6), at(13, 59), at(14), at(21, 59), at(22), at(23, 59)]).toEqual(['CA10', 'CA10', 'CA20', 'CA20', 'CA30', 'CA30'])
  })
  it('sau 0 giờ, trước ca sớm nhất ⇒ ca đêm mở từ HÔM QUA', () => { expect([at(0), at(5, 59)]).toEqual(['CA3-1', 'CA3-1']) })
  it('chưa khai giờ cho ít nhất hai ca đang dùng ⇒ null, không đoán', () => {
    expect(shiftNow([S('CA1', '06:00'), S('CA2', null)], 600)).toBeNull()
    expect(shiftNow([S('CA1', '06:00'), S('CA2', '14:00', false)], 600)).toBeNull()
    expect(shiftNow([], 600)).toBeNull(); expect(shiftNow(undefined, 600)).toBeNull()
  })
  it('đọc giờ Việt Nam, không theo múi giờ của máy', () => {
    expect(vnMinutes(new Date('2027-01-01T17:30:00Z'))).toBe(30); expect(vnMinutes(new Date('2027-01-01T05:05:00Z'))).toBe(725)
  })
})

describe('noDashboardLanding', () => {
  const p = (o: Record<string, string[]>) => o as unknown as ModulePermissions
  it('có quyền LÀM trong Sản xuất ⇒ Mẻ chế biến; chỉ xem, hoặc không có Sản xuất ⇒ Thông báo như cũ', () => {
    expect(noDashboardLanding(p({ production: ['view', 'consume'] }))).toBe('/wms/production')
    expect(noDashboardLanding(p({ production: ['view', 'approve_qa'] }))).toBe('/wms/production')
    expect(noDashboardLanding(p({ production: ['view'] }))).toBe('/wms/alerts')
    expect(noDashboardLanding(p({ outbound: ['view', 'scan'] }))).toBe('/wms/alerts')
    expect(noDashboardLanding(null)).toBe('/wms/alerts')
  })
})
