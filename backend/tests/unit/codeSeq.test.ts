// Cấp số phiếu khi một kho có hơn 1.000 phiếu / ngày (10/12, rà Gemini IN-05). Staging đã có kho 555 phiếu / ngày.
// Bản cũ đọc `.ilike(prefix%)` trần ⇒ PostgREST cắt 1.000 dòng ⇒ max sai ⇒ mọi lần tạo trùng mã ⇒ kho kẹt 409 cả ngày.
import { describe, it, expect, vi } from 'vitest'
import { fakeDb } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))
import { maxSeqFor, maxSeqOf } from '../../src/utils/codeSeq'

const P = 'K1_N_101226_'
describe('maxSeqFor', () => {
  it('2.500 phiếu trong ngày (xáo thứ tự) ⇒ max = 2.500, không bị cắt ở 1.000', async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => ({ id: 'x' + String((i * 7919) % 2500).padStart(5, '0'), import_code: P + String(i + 1).padStart(2, '0') }))
    h.db = fakeDb({ ProductionImport: rows })
    expect(await maxSeqFor('ProductionImport', 'import_code', P)).toBe(2500)
    expect(h.db.stats.truncated).toBe(0)
  })
  it('giữ luật đọc số cũ: bỏ mã không phải số, kho / ngày khác không tính', () => {
    expect(maxSeqOf([P + '07', P + 'LO001', null, P + '12'], P)).toBe(12)
  })
  it('chưa có phiếu nào ⇒ 0', async () => {
    h.db = fakeDb({ ProductionImport: [] })
    expect(await maxSeqFor('ProductionImport', 'import_code', P)).toBe(0)
  })
})
