// Rà Gemini 10/12 — Nhập kho: route của module khác không nhận quyền của màn đang gọi nó (lớp C115) ⇒ vai thật bị 403 giữa chừng,
// gói QA chạy bằng superadmin nên vẫn xanh.
//  · Form Nhập kho (nút gác inbound.create) đọc GET /inbound-plan để điền sẵn kế hoạch nhập.
//  · Thêm đơn / Sửa đơn ở Đặt lịch xe (nút gác tms_plan.create / tms_plan.edit) ghi dòng hàng qua POST /inbound-plan/bulk-for-order.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'

const src = readFileSync(path.resolve(__dirname, '../../src/routes/wms.ts'), 'utf8')
const routeLine = (method: string, p: string) => {
  const m = src.match(new RegExp(`^router\\.${method}\\('${p.replace(/\//g, '\\/')}',[^\\n]*$`, 'm'))
  expect(m, `${method.toUpperCase()} ${p}`).toBeTruthy()
  return m![0]
}
const accepts = (line: string, mod: string, act: string) =>
  new RegExp(`\\[\\s*'${mod}'\\s*,\\s*'${act}'\\s*\\]|requirePerm\\(\\s*'${mod}'\\s*,\\s*'${act}'\\s*\\)`).test(line)

describe('route kế hoạch nhập nhận quyền của mọi màn gọi nó', () => {
  it('GET /inbound-plan nhận inbound.create (form Nhập kho)', () => {
    expect(accepts(routeLine('get', '/inbound-plan'), 'inbound', 'create')).toBe(true)
  })
  it.each([['tms_plan', 'create'], ['tms_plan', 'edit'], ['tms_plan', 'upload_inbound']])('POST /inbound-plan/bulk-for-order nhận %s.%s', (m, a) => {
    expect(accepts(routeLine('post', '/inbound-plan/bulk-for-order'), m, a)).toBe(true)
  })
  it('Đặt lịch xe gác Thêm đơn / Sửa đơn bằng đúng hai quyền đó', () => {
    const fe = readFileSync(path.resolve(__dirname, '../../../frontend/src/pages/tms/TMSBookings.tsx'), 'utf8')
    expect(fe).toMatch(/can\(perms,\s*'tms_plan',\s*'create'\)/)
    expect(fe).toMatch(/can\(perms,\s*'tms_plan',\s*'edit'\)/)
  })
})
