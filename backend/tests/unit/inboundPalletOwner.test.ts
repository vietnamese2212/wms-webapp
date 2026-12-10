// Sửa / xoá pallet nhập (10/12, rà Gemini IN-01): chủ thể kiểm quyền là người ĐĂNG NHẬP, không phải employee_id trong body.
// Bản cũ: body thiếu employee_id ⇒ "cho qua" ⇒ người chỉ có delete_pallet xoá được pallet của người khác, quá cửa sổ ngày.
import { describe, it, expect, vi } from 'vitest'
import { fakeDb } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))
h.db = fakeDb({ SystemSetting: [{ key: 'inbound_edit_window_days', value: '2' }] })

import { checkDeletePermission } from '../../src/controllers/wms/inboundController'

const B = '22222222-2222-4222-8222-222222222222', A = '11111111-1111-4111-8111-111111111111'
const old = [{ created_by: B, import_date: '2026-01-01', created_at: '2026-01-01T00:00:00Z' }]
const fresh = [{ created_by: A, import_date: null, created_at: new Date().toISOString() }]

describe('checkDeletePermission', () => {
  it('không xác định được người thao tác ⇒ CHẶN (bản cũ cho qua)', async () => {
    expect((await checkDeletePermission(null, old)).allowed).toBe(false)
  })
  it('pallet của người khác ⇒ chặn', async () => {
    expect((await checkDeletePermission(A, old)).allowed).toBe(false)
  })
  it('pallet của chính mình, trong cửa sổ ⇒ cho', async () => {
    expect((await checkDeletePermission(A, fresh)).allowed).toBe(true)
  })
  it('có quyền force_* ⇒ cho, kể cả không xác định người', async () => {
    expect((await checkDeletePermission(null, old, true)).allowed).toBe(true)
  })
})
