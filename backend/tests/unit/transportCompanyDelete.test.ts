import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'

// Rà Gemini TMS-05 (10/12): xoá ĐVVT xoá cứng tài xế + xe rồi mới vấp khoá ngoại của bảng Cước / Điều vận.
const src = readFileSync(new URL('../../src/controllers/tms/transportCompanyController.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const body = src.slice(src.indexOf('export async function deleteTransportCompany'))
const fn = body.slice(0, body.indexOf('\nexport ', 10) > 0 ? body.indexOf('\nexport ', 10) : undefined)

describe('deleteTransportCompany', () => {
  it('xoá tài xế + xe + công ty trong MỘT giao dịch (RPC), không xoá lẻ qua PostgREST', () => {
    expect(fn).toMatch(/rpc\('transport_company_delete'/)
    expect(fn).not.toMatch(/from\('Vehicle'\)\.delete\(\)/)
    expect(fn).not.toMatch(/from\('Employee'\)\s*\n?\s*\.delete\(\)/)
  })
  it.each(['freight_tariff', 'freight_surcharge', 'carrier_allocation', 'carrier_share_target', 'dispatch_trip'])(
    'đếm tham chiếu %s trước khi xoá để báo lỗi dễ hiểu', (t) => expect(fn).toContain(`from('${t}')`))
})
