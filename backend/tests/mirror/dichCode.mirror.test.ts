// 30/11 — mã dịch tự đặt <mã BTP>.<n>: server quyết định lúc ghi, màn hình in trước ⇒ hai bản phải ra cùng một mã.
import { describe, it, expect } from 'vitest'
import { nextDichCode as be } from '../../src/utils/dichCode'
import { nextDichCode as fe } from '../../../frontend/src/utils/dichCode'

const CASES: [string, string[], string][] = [
  ['410000058', [], '410000058.1'],
  ['410000058', ['410000058.1'], '410000058.2'],
  ['410000058', ['410000058.1', '410000058.2', '410000058.10'], '410000058.11'],   // so theo SỐ, không theo chữ
  ['410000058', ['410000058.3'], '410000058.4'],                                    // số đã dùng (kể cả mã đã ẩn) không cấp lại
  ['BTP-A', ['BTP-A.1', 'BTP-A.X', 'BTP-A.1.5', 'BTP-AB.9', 'DICH-TAY'], 'BTP-A.2'], // mã đặt tay / mã của mã khác không tính vào dãy
  ['A.B', ['A.B.1'], 'A.B.2'],                                                       // mã BTP tự có dấu chấm
]
describe('nextDichCode — mã dịch kế tiếp của một mã BTP (BE ⇄ FE)', () => {
  for (const [p, ex, want] of CASES) it(`${p} + [${ex.join(', ')}] ⇒ ${want}`, () => { expect(be(p, ex)).toBe(want); expect(fe(p, ex)).toBe(want) })
})
