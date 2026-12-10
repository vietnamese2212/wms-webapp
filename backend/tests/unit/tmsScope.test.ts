import { describe, it, expect } from 'vitest'
import type { Request } from 'express'
import { tmsScopeWhIds, tmsWhAllowed } from '../../src/utils/tmsScope'

// 10/12 (rà Gemini TMS-04): 6 bản scopeWhIds rải rác ba luật ⇒ gom một helper.
const req = (user: Record<string, unknown>) => ({ user: { warehouse_scope: 'ASSIGNED', warehouse_ids: [], ...user } }) as unknown as Request

describe('tmsScopeWhIds', () => {
  it('superadmin không giới hạn kho kể cả khi ASSIGNED', () => expect(tmsScopeWhIds(req({ is_superadmin: true }))).toBeNull())
  it('NATIONAL không giới hạn', () => expect(tmsScopeWhIds(req({ warehouse_scope: 'NATIONAL' }))).toBeNull())
  it('nhân viên kho: đúng danh sách kho', () => expect(tmsScopeWhIds(req({ warehouse_ids: ['A'] }))).toEqual(['A']))
  it('ĐVVT chỉ được miễn khi cửa cắt theo công ty', () => {
    expect(tmsScopeWhIds(req({ ncc_id: 'X' }))).toEqual([])
    expect(tmsScopeWhIds(req({ ncc_id: 'X' }), { carrierAllWarehouses: true })).toBeNull()
  })
})

describe('tmsWhAllowed', () => {
  it('kho A xem khung kho B ⇒ chặn', () => expect(tmsWhAllowed(req({ warehouse_ids: ['A'] }), 'B')).toBe(false))
  it('kho A xem khung kho A ⇒ cho', () => expect(tmsWhAllowed(req({ warehouse_ids: ['A'] }), 'A')).toBe(true))
  it('không truyền kho ⇒ chặn trừ khi không giới hạn', () => {
    expect(tmsWhAllowed(req({ warehouse_ids: ['A'] }), undefined)).toBe(false)
    expect(tmsWhAllowed(req({ warehouse_scope: 'NATIONAL' }), undefined)).toBe(true)
  })
})
