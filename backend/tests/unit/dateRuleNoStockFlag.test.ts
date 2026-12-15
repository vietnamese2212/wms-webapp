// OUT-17 (rà Gemini 10/12, sửa 15/12): cờ "cần xem — kho không còn pallet đạt" (date_rule.review = 'NO_STOCK') chỉ được GẮN,
// không bao giờ được GỠ: "Áp lại theo master" tính ra cùng quy tắc ⇒ changed = false ⇒ bỏ qua dòng, cờ bám mãi dù hàng đã về.
// Nay flagNoStock hai chiều: thiếu hàng ⇒ gắn; đủ hàng mà đang gắn ⇒ gỡ; BELOW_MASTER không bị đụng.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fakeDb } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb>, okItems: new Set<string>() }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))
vi.mock('../../src/controllers/wms/systemSettingController', () => ({ getLabelFormat: async () => 'V1', wrongFormatHint: async () => null }))
vi.mock('../../src/services/directedTasks', () => ({
  checkDateRuleStock: async (reps: { item_id: string }[]) => reps.map(r => ({ item_id: r.item_id, ok: h.okItems.has(r.item_id) })),
}))
import { flagNoStock } from '../../src/services/dateRulePolicy'

const RULE = { kind: 'MIN_PCT', value: 70, source: 'CUSTOMER' } as const
const row = (id: string, review?: string) => ({ id, date_rule: { ...RULE, ...(review ? { review } : {}) } })
const item = (id: string, mat: string, review?: string | null) => ({ id, warehouse_id: 'wh1', material_id: mat, rule: RULE as never, review })
const reviewOf = (id: string) => (h.db.tables.OutboundItem.find(r => r.id === id)?.date_rule as { review?: string } | undefined)?.review ?? null

describe('flagNoStock hai chiều (OUT-17)', () => {
  beforeEach(() => {
    h.db = fakeDb({ OutboundItem: [row('a', 'NO_STOCK'), row('b'), row('c', 'BELOW_MASTER'), row('d', 'NO_STOCK')] })
    h.okItems = new Set()
  })
  it('hàng đã về: dòng đang gắn NO_STOCK được GỠ cờ, quy tắc giữ nguyên', async () => {
    h.okItems = new Set(['a'])
    await flagNoStock([item('a', 'm1', 'NO_STOCK')])
    expect(reviewOf('a')).toBeNull()
    expect((h.db.tables.OutboundItem.find(r => r.id === 'a')?.date_rule as { value?: number }).value).toBe(70)
  })
  it('vẫn thiếu hàng: dòng chưa gắn được GẮN; dòng đã gắn không ghi lại', async () => {
    await flagNoStock([item('b', 'm2', null), item('d', 'm3', 'NO_STOCK')])
    expect(reviewOf('b')).toBe('NO_STOCK')
    expect(h.db.writes.filter(w => w.op === 'update').length).toBe(1)
  })
  it('đủ hàng: BELOW_MASTER không bị gỡ', async () => {
    h.okItems = new Set(['c'])
    await flagNoStock([item('c', 'm4', 'BELOW_MASTER')])
    expect(reviewOf('c')).toBe('BELOW_MASTER')
  })
})
