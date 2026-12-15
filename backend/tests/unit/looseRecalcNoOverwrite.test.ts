// ST-N01 (rà Gemini 10/12, sửa 15/12): nút "Tính lại nhặt lẻ" đọc nguyên dòng đơn của mọi chuyến chưa bắt đầu rồi upsert NGUYÊN
// BẢN CHỤP ⇒ ai chốt %Date / quét nhặt lẻ sớm trên cùng dòng đúng lúc đó bị ghi đè mất. Nay chỉ gửi (id, số cũ, số mới) cho RPC
// `outbound_items_set_loose` — RPC ghi đúng cột `loose_picking`, có điều kiện "số vẫn như lúc đọc".
// Test chen một lượt ghi song song vào GIỮA lúc đọc và lúc ghi của controller (DB giả), rồi soi dòng sau cùng.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fakeDb, fakeReqRes } from '../helpers/fakeDb'

type Db = ReturnType<typeof import('../helpers/fakeDb').fakeDb>
const h = vi.hoisted(() => ({ db: null as unknown as Db }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))
import { recalcLoosePicking } from '../../src/controllers/wms/outboundController'

type Row = Record<string, unknown>
const itemOf = (id: string) => h.db.tables.OutboundItem.find(r => r.id === id) as Row

// Bọc DB giả: lượt ghi song song `concurrent` chạy NGAY TRƯỚC lệnh ghi đầu tiên vào OutboundItem (upsert cũ hoặc RPC mới).
function withConcurrentWrite(concurrent: () => void) {
  let fired = false
  const fire = () => { if (!fired) { fired = true; concurrent() } }
  const origFrom = h.db.from.bind(h.db)
  h.db.from = ((t: string) => {
    const b = origFrom(t) as unknown as { upsert: (...a: unknown[]) => unknown; update: (...a: unknown[]) => unknown }
    if (t === 'OutboundItem') {
      const up = b.upsert.bind(b), ud = b.update.bind(b)
      b.upsert = (...a: unknown[]) => { fire(); return up(...a) }
      b.update = (...a: unknown[]) => { fire(); return ud(...a) }
    }
    return b
  }) as typeof h.db.from
  // Mô phỏng RPC outbound_items_set_loose: chỉ cột loose_picking, điều kiện số lúc đọc
  h.db.rpcHandler = (name, args) => {
    if (name !== 'outbound_items_set_loose') return null
    fire()
    let updated = 0
    const rows = args.p_rows as { id: string; from: number; to: number }[]
    for (const r of rows) {
      const it = itemOf(r.id)
      if (it && Number(it.loose_picking ?? 0) === r.from) { it.loose_picking = r.to; updated++ }
    }
    return { updated, skipped: rows.length - updated }
  }
}

describe('Tính lại nhặt lẻ không ghi đè thao tác song song (ST-N01)', () => {
  beforeEach(() => {
    h.db = fakeDb({
      Warehouse: [{ id: 'wh1', loose_mode: 'ALL', loose_max_cartons: null }],
      warehouse_type_configs: [],
      GroupDeliveryOrder: [{ id: 'g1', group_code: 'G1', warehouse_id: 'wh1', status: 'PENDING', warehouse_type: null, origin: null }],
      OutboundDelivery: [{ id: 'd1', gdo_id: 'g1' }],
      OutboundItem: [
        { id: 'i1', do_id: 'd1', status: 'PENDING', material_code_raw: 'M1', cartons_ordered: 30, loose_picking: 0, date_rule: { kind: 'FEFO' }, header_text: null },
        { id: 'i2', do_id: 'd1', status: 'PENDING', material_code_raw: 'M1', cartons_ordered: 12, loose_picking: 0, date_rule: null, header_text: null },
      ],
      OutboundScanEntry: [],
      Material: [{ material_code: 'M1', base_unit: 'EA', entry_unit: 'CS', units_per_carton: 6, cartons_per_pallet: 40, warehouse_pallet_overrides: null, category: null }],
    })
  })

  it('chốt %Date chen giữa lúc đọc và lúc ghi ⇒ %Date mới GIỮ NGUYÊN, số nhặt lẻ vẫn được tính lại', async () => {
    withConcurrentWrite(() => {
      itemOf('i1').date_rule = { kind: 'MIN_PCT', value: 80 }
      itemOf('i2').header_text = 'Giao trước 8h'
    })
    const { req, res } = fakeReqRes({ body: { warehouse_id: 'wh1' }, user: { warehouse_scope: 'NATIONAL', is_superadmin: true } })
    await recalcLoosePicking(req, res)
    expect(res.statusCode).toBe(200)
    expect(itemOf('i1').date_rule).toEqual({ kind: 'MIN_PCT', value: 80 })
    expect(itemOf('i2').header_text).toBe('Giao trước 8h')
    expect(itemOf('i1').loose_picking).toBe(30)
    expect(itemOf('i2').loose_picking).toBe(12)
    expect(h.db.writes.some(w => w.table === 'OutboundItem' && w.op === 'upsert')).toBe(false)
  })

  it('số nhặt lẻ vừa bị người khác đổi ⇒ bỏ qua dòng đó và báo lại (không đè)', async () => {
    withConcurrentWrite(() => { itemOf('i2').loose_picking = 5 })
    const { req, res } = fakeReqRes({ body: { warehouse_id: 'wh1' }, user: { warehouse_scope: 'NATIONAL', is_superadmin: true } })
    await recalcLoosePicking(req, res)
    const body = res.body as { data: { updated: number; skipped_concurrent: number } }
    expect(itemOf('i2').loose_picking).toBe(5)
    expect(body.data.updated).toBe(1)
    expect(body.data.skipped_concurrent).toBe(1)
  })
})
