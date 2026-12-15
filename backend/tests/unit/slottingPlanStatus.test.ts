// ST-38 (rà Gemini 10/12, sửa 15/12): trang chi tiết kế hoạch Tối ưu vị trí suy tiến độ từ vị trí hiện tại của từng pallet.
// Bản cũ bỏ qua `{ error }` khi đọc InventoryEntry ⇒ DB quá tải / hết giờ thì mọi pallet "không thấy" thành GONE và
// cả kế hoạch hiện XONG 100 % — người quản lý bấm Hoàn thành trên một kế hoạch chưa ai làm.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Request, Response } from 'express'

const h = vi.hoisted(() => ({ failEntries: false }))

vi.mock('../../src/lib/supabase', () => {
  const builder = (table: string) => {
    const log: string[] = []
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'in', 'gt', 'order', 'limit', 'range', 'not', 'overlaps'])
      b[m] = (..._a: unknown[]) => { log.push(m); return b }
    b.maybeSingle = async () => table === 'SlottingPlan'
      ? { data: { id: 'p1', warehouse_id: 'w1', name: 'KH', status: 'ACTIVE', categories: ['FG01'] }, error: null }
      : { data: null, error: null }
    const result = () => {
      if (table === 'SlottingPlanLine') return {
        data: [{ seq: 1, id: 'l1', material_id: 'm1', material_code: 'M1', material_name: null, date_key: null, n_pallets: 2,
          entry_ids: ['e1', 'e2'], abc: null, reason: null, flow_note: null,
          from_location_id: 'L1', from_location_code: 'A', to_location_id: 'L2', to_location_code: 'B' }], error: null,
      }
      if (table === 'InventoryEntry' && log.includes('in') && h.failEntries)
        return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }
      if (table === 'InventoryEntry') return {
        data: [
          { id: 'e1', location_id: 'L1', status: 'IN_STOCK', cartons_remaining: 5, updated_at: null, updated_by: null },
          { id: 'e2', location_id: 'L1', status: 'IN_STOCK', cartons_remaining: 5, updated_at: null, updated_by: null },
        ], error: null,
      }
      return { data: [], error: null }
    }
    b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(result()).then(ok, ko)
    return b
  }
  const supabase = { from: (t: string) => builder(t), rpc: async () => ({ data: null, error: null }) }
  return { supabase, db: supabase }
})

import { getPlan } from '../../src/controllers/wms/slottingController'

function run() {
  const out: { status: number; body: any } = { status: 200, body: null }
  const res = {
    status(c: number) { out.status = c; return this },
    json(b: unknown) { out.body = b; return this },
    locals: {},
  } as unknown as Response
  const req = { params: { id: 'p1' }, query: {}, user: { is_superadmin: true, warehouse_scope: 'NATIONAL' } } as unknown as Request
  return getPlan(req, res).then(() => out)
}

describe('getPlan — lỗi đọc tồn không biến thành "đã xong" (ST-38)', () => {
  beforeEach(() => { h.failEntries = false })

  it('đọc được: 2 pallet còn ở nguồn ⇒ dòng Chờ làm, 0 pallet xong', async () => {
    const r = await run()
    expect(r.status).toBe(200)
    expect(r.body.data.lines[0].status).toBe('PENDING')
    expect(r.body.data.summary.done_lines).toBe(0)
  })

  it('đọc hết giờ ⇒ 503 quá tải, KHÔNG trả kế hoạch với dòng GONE / xong 100 %', async () => {
    h.failEntries = true
    const r = await run()
    expect(r.status).toBe(503)
    expect(JSON.stringify(r.body)).not.toContain('GONE')
  })
})
