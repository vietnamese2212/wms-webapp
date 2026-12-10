import { describe, it, expect } from 'vitest'
import { carrierVehicleEditError } from '../../src/controllers/tms/vehicleController'

// Rà Gemini TMS-01 (10/12): ĐVVT A sửa xe của mình kèm ncc_id = B ⇒ xe + tài khoản tài xế sang B.
describe('carrierVehicleEditError — ĐVVT không chuyển xe sang công ty khác', () => {
  it('nhân viên nội bộ được đổi ĐVVT của xe', () => {
    expect(carrierVehicleEditError(null, 'A', 'B')).toBeNull()
  })
  it('ĐVVT A sửa xe của mình, không gửi ncc_id ⇒ cho', () => {
    expect(carrierVehicleEditError('A', 'A', undefined)).toBeNull()
  })
  it('ĐVVT A gửi lại đúng ncc_id của mình ⇒ cho', () => {
    expect(carrierVehicleEditError('A', 'A', 'A')).toBeNull()
  })
  it('ĐVVT A chuyển xe của mình sang B ⇒ chặn', () => {
    expect(carrierVehicleEditError('A', 'A', 'B')).toMatch(/ĐVVT khác/)
  })
  it('ĐVVT A sửa xe của B ⇒ chặn', () => {
    expect(carrierVehicleEditError('A', 'B', undefined)).toMatch(/không có quyền/)
  })
})
