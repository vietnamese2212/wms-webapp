import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { vslotStartsOccupying, slotOrderMismatch } from '../../src/controllers/tms/vehicleSlotController'

// Rà Gemini TMS-02 / TMS-03 (10/12): ba đường chiếm khung giờ vòng qua phép đếm sức chứa / phạm vi kho.
describe('vslotStartsOccupying — đổi trạng thái nào phải qua RPC đếm chỗ', () => {
  it('PENDING → BOOKED chiếm chỗ', () => expect(vslotStartsOccupying('PENDING', 'BOOKED')).toBe(true))
  it('CANCELLED → ARRIVED chiếm chỗ', () => expect(vslotStartsOccupying('CANCELLED', 'ARRIVED')).toBe(true))
  it('BOOKED → ARRIVED không thêm chỗ', () => expect(vslotStartsOccupying('BOOKED', 'ARRIVED')).toBe(false))
  it('ARRIVED → DONE không thêm chỗ', () => expect(vslotStartsOccupying('ARRIVED', 'DONE')).toBe(false))
  it('BOOKED → PENDING không chiếm', () => expect(vslotStartsOccupying('BOOKED', 'PENDING')).toBe(false))
})

describe('slotOrderMismatch — khung giờ cùng kho, cùng ngày với lệnh', () => {
  const ord = { warehouse_id: 'A', date: '2026-12-10' }
  it('cùng kho cùng ngày ⇒ cho', () => expect(slotOrderMismatch({ warehouse_id: 'A', date: '2026-12-10' }, ord)).toBeNull())
  it('khung kho B ⇒ chặn', () => expect(slotOrderMismatch({ warehouse_id: 'B', date: '2026-12-10' }, ord)).toMatch(/kho khác/))
  it('khung ngày khác ⇒ chặn', () => expect(slotOrderMismatch({ warehouse_id: 'A', date: '2026-12-15' }, ord)).toMatch(/khác ngày/))
  it('ngày có giờ phía sau vẫn so theo ngày', () => expect(slotOrderMismatch({ warehouse_id: 'A', date: '2026-12-10' }, { warehouse_id: 'A', date: '2026-12-10T00:00:00' })).toBeNull())
})

describe('updateVehicleSlot nối đủ ba gác', () => {
  const src = readFileSync(new URL('../../src/controllers/tms/vehicleSlotController.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  it('gom xe chạy chung bắt buộc có biển số', () => expect(src).toMatch(/consolidationIds\.length > 0 && !newPlate/))
  it('đổi trạng thái sang chiếm chỗ đi qua RPC', () => expect(src).toMatch(/isChangingSlot \|\| isChangingPlate \|\| statusTakesSeat\) \{/))
  it('khung giờ được so với kho + ngày của lệnh', () => expect(src).toMatch(/slotOrderMismatch\(newSlot/))
})
