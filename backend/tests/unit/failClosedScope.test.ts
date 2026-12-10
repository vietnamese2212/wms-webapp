// Tài khoản theo kho được giao mà danh sách kho TRỐNG không được thành TOÀN QUỐC (10/12, rà Gemini ST-04 / IN-03).
import { describe, it, expect } from 'vitest'
import { failClosedScope, NO_WAREHOUSE_ID, type JwtPayload } from '../../src/middlewares/auth'

const u = (p: Partial<JwtPayload>): JwtPayload => ({ sub: 'x', name: 'T', email: null, warehouse_scope: 'ASSIGNED', warehouse_id: null,
  allowed_categories: [], warehouse_ids: [], module_permissions: {}, ncc_id: null, ...p })
// Khuôn lọc phổ biến của các cửa đọc: danh sách trống = không lọc.
const effective = (user: JwtPayload, asked: string[]) => {
  const scope = user.warehouse_scope !== 'NATIONAL' ? user.warehouse_ids : []
  return scope.length > 0 ? (asked.length ? asked.filter(i => scope.includes(i)) : scope) : asked
}

describe('failClosedScope', () => {
  it('ASSIGNED + không kho ⇒ một id không khớp kho nào; hỏi kho B vẫn ra rỗng', () => {
    const v = failClosedScope(u({}))
    expect(v.warehouse_ids).toEqual([NO_WAREHOUSE_ID])
    expect(effective(v, ['khoB'])).toEqual([])
    expect(effective(u({}), ['khoB'])).toEqual(['khoB'])   // bản cũ: lọt
  })
  it('có kho / NATIONAL / superadmin ⇒ không đổi', () => {
    expect(failClosedScope(u({ warehouse_ids: ['a'] })).warehouse_ids).toEqual(['a'])
    expect(failClosedScope(u({ warehouse_scope: 'NATIONAL' })).warehouse_ids).toEqual([])
    expect(failClosedScope(u({ is_superadmin: true })).warehouse_ids).toEqual([])
    expect(failClosedScope(u({ ncc_id: 'dvvt1' })).warehouse_ids).toEqual([])   // ĐVVT cắt theo công ty
  })
})
