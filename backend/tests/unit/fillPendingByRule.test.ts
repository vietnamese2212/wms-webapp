// Gemini kiểm lại 16/12 (R3-05): mã có hai mức %Date trong ngày. Lệnh hạ đang treo của lô 55 % chỉ che được dòng ≥ 50 %, bản cũ trừ gộp
// cả mã ⇒ "thiếu 0" trong khi dòng ≥ 80 % chưa có gì để nhặt, máy không hạ và không gợi ý.
import { describe, it, expect, vi } from 'vitest'
import { fakeDb } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))
import { fillDemandOf } from '../../src/controllers/wms/fillController'

const WH = 'W1', DAY = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)
const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10)
const LOOSE = ago(165), STRICT = ago(30)   // hạn 365 ngày ⇒ ~55 % và ~92 %
const pallet = (id: string, nsx: string) => ({
  id, pallet_code: id, material_id: 'M1', location_id: 'L1', status: 'IN_STOCK', cartons_remaining: 300, cartons_imported: 300, cartons_reserved: 0,
  production_date: nsx, import_date: nsx, expiry_date: null, shelf_life_days: 365, ncc_id: null, qa_status_id: null,
  location: { location_code: 'R1', warehouse_id: WH, is_pick_face: false }, 'location.warehouse_id': WH,
})
function seed(task: { required_date: string | null; qty: number } | null) {
  h.db = fakeDb({
    InventoryEntry: [pallet('P55', LOOSE), pallet('P92', STRICT)],
    Material: [{ id: 'M1', category: null, shelf_life_days: 365, supplier_shelf_life_overrides: null }],
    GroupDeliveryOrder: [{ id: 'g', status: 'PENDING', awaiting_sap: false, plan_dropped: false, warehouse_id: WH, delivery_date: DAY }],
    OutboundDelivery: [{ id: 'd', gdo_id: 'g' }],
    OutboundItem: [50, 80].map(v => ({ id: 'i' + v, do_id: 'd', material_id: 'M1', date_rule: { kind: 'MIN_PCT', value: v }, date_required: null, status: 'PENDING', loose_picking: 100, cartons_ordered: 100, cartons_scanned: 0 })),
    OutboundScanEntry: [], wms_tasks: [],
    FillTask: task ? [{ id: 'f', warehouse_id: WH, status: 'PENDING', entry_id: null, material_id: 'M1', target_date: DAY, required_date: task.required_date, qty_base: task.qty, qty_done_base: 0, created_by: 'Người' }] : [],
  })
  h.db.rpcHandler = (n) => n === 'fill_demand' ? { pick_face_locations: 1, excluded: [], rows: [{ material_id: 'M1', material_code: 'M1', demand_base: 200, pick_face_base: 0, pick_face_pallets: 0, pending_base: task?.qty ?? 0, pending_n: task ? 1 : 0, short_base: 200 }] } : null
}

describe('Fill — lệnh treo che đúng mức %Date', () => {
  it('lệnh hạ 200 của lô 55 % ⇒ còn thiếu 100 cho dòng ≥ 80 %, gợi ý pallet 92 %', async () => {
    seed({ required_date: LOOSE, qty: 200 })
    const r = (await fillDemandOf(WH, DAY)).rows[0]
    expect(r.short_base).toBe(100)
    expect((r.suggestions ?? []).map(s => s.entry_id)).toEqual(['P92'])
  })
  it('lệnh hạ 200 của lô 92 % che cả hai dòng; không có lệnh thì thiếu 200', async () => {
    seed({ required_date: STRICT, qty: 200 })
    expect((await fillDemandOf(WH, DAY)).rows[0].short_base).toBe(0)
    seed(null)
    expect((await fillDemandOf(WH, DAY)).rows[0].short_base).toBe(200)
  })
})
