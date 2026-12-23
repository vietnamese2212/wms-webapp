// Thứ tự lấy hàng — các hàm trước đây chưa test nào chạm tới (23/12, đợt làm hỏng code).
import { describe, it, expect } from 'vitest'
import { asRotationPrinciple, availableOf, isPickEligible, isRotationPrinciple, isRotationReason, isRotationViolation, rotationDateOf, rotationSortKey, type RotationEntry } from '../../../src/utils/rotation'

const e = (o: Partial<RotationEntry> = {}) => ({ id: 'p', cartons_imported: 10, cartons_remaining: 8, cartons_reserved: 3, production_date: '2026-01-01', expiry_date: '2026-07-01', import_date: '2026-02-03T20:00:00', qa_status_id: null, ...o }) as RotationEntry

describe('pallet lấy được', () => {
  it('còn lấy được = tồn trừ phần đã giữ, không âm; chưa có số tồn thì theo số nhập', () => {
    expect([availableOf(e()), availableOf(e({ cartons_reserved: 20 })), availableOf(e({ cartons_remaining: null })), availableOf(e({ cartons_reserved: null }))]).toEqual([5, 0, 7, 8])
    expect(availableOf(e({ cartons_remaining: 0, cartons_reserved: 0 }))).toBe(0)
  })
  it('hết hàng, đã giữ hết, hoặc QA đang giữ ⇒ không lấy; trạng thái QA khác vẫn lấy', () => {
    const hold = new Set(['giữ'])
    expect(isPickEligible(e(), hold)).toBe(true)
    expect(isPickEligible(e({ qa_status_id: 'đạt' }), hold)).toBe(true)
    expect(isPickEligible(e({ qa_status_id: 'giữ' }), hold)).toBe(false)
    expect(isPickEligible(e({ cartons_reserved: 8 }), hold)).toBe(false)
  })
})
describe('ngày để so và để in', () => {
  it('FEFO in hạn dùng, FIFO / LIFO in ngày nhập; thiếu dữ liệu ⇒ trống', () => {
    expect(['FEFO', 'FIFO', 'LIFO'].map(p => rotationDateOf(e(), null, p as 'FEFO'))).toEqual(['2026-07-01', '2026-02-03', '2026-02-03'])
    expect(rotationDateOf(e({ expiry_date: null, production_date: null }), null, 'FEFO')).toBeNull()
    for (const v of [null, '', 'hỏng']) { expect(rotationDateOf(e({ import_date: v }), null, 'FIFO')).toBeNull(); expect(rotationSortKey(e({ import_date: v }), null, 'LIFO')).toBeNull() }
  })
  it('lấy sai thứ tự chỉ khi cả hai có ngày và pallet quét đứng SAU', () => {
    expect([[2, 1], [1, 1], [1, 2], [null, 1], [1, null], [null, null], [1, null], [null, -5], [5, null], [-5, null]].map(([a, b]) => isRotationViolation(a as number, b as number))).toEqual([true, false, false, false, false, false, false, false, false, false])
  })
})
describe('giá trị cấu hình', () => {
  it('chỉ nhận đúng ba luật; giá trị lạ về mặc định', () => {
    expect(['FEFO', 'FIFO', 'LIFO', 'fefo', '', null, 1, ['FEFO']].map(isRotationPrinciple)).toEqual([true, true, true, false, false, false, false, false])
    expect(asRotationPrinciple('LIFO')).toBe('LIFO'); expect(asRotationPrinciple('lạ')).toBe(asRotationPrinciple(undefined))
    expect(isRotationPrinciple(asRotationPrinciple('lạ'))).toBe(true)
  })
  it('chỉ nhận lý do trong danh sách', () => {
    expect(['BLOCKED', 'OTHER', 'blocked', 'X', null, undefined, 3].map(isRotationReason)).toEqual([true, true, false, false, false, false, false])
  })
})
