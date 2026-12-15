// OUT-09 (rà Gemini 10/12, sửa 15/12): đối soát SAP nhận ra chuyến "đã đóng" chỉ bằng `scan_completed_at`, mà nút "Hoàn thành chuyến"
// trên chuyến xuất THIẾU (có dòng chưa quét) chỉ ghi status + completed_at ⇒ hôm sau nạp lại SAP, engine coi chuyến đang mở và
// TỰ SỬA số đặt của chuyến đã xong. Chạy CHÍNH engine trên DB giả.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fakeDb } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))
vi.mock('../../src/controllers/wms/outboundController', () => ({ loosePalletRemainder: () => 0, looseConfigOf: async () => ({ of: () => null }) }))
vi.mock('../../src/services/pushService', () => ({ sendPushToPerm: async () => undefined }))
import { reconcileFromSap } from '../../src/services/outboundReconcile'

const setup = (gdo: Record<string, unknown>, rawShipTo = 'KH1') => {
  h.db = fakeDb({
    OutboundItem: [{ id: 'i1', do_id: 'd1', material_id: 'm1', material_code_raw: 'M1', cartons_ordered: 100, cartons_scanned: 0, loose_picking: 0,
      batch_required: null, date_required: null, header_text: null, od_refs: [{ od_number: 'OD1', od_item: '10', qty_base: 100 }] }],
    OutboundDelivery: [{ id: 'd1', gdo_id: 'g1', ship_to_code: 'KH1', distributor_name: 'Khách 1' }],
    GroupDeliveryOrder: [{ id: 'g1', group_code: 'G1', warehouse_id: 'w1', scan_completed_at: null, ...gdo }],
    erp_outbound_orders: [{ od_number: 'OD1', od_item: '10', material_code: 'M1', qty_base: 60, batch: null, pct_date_req: null, ship_to_code: rawShipTo, sync_status: 'ACTIVE' }],
    Material: [{ id: 'm1', category: 'FG01' }],
  })
  // RPC outbound_items_by_ods: dòng hàng tham chiếu một trong các OD được hỏi
  h.db.rpcHandler = (name, args) => name !== 'outbound_items_by_ods' ? null
    : h.db.tables.OutboundItem.filter(i => (i.od_refs as { od_number: string }[]).some(r => (args.p_ods as string[]).includes(r.od_number))).map(i => ({ ...i }))
}
const ordered = () => h.db.tables.OutboundItem[0].cartons_ordered
const task = (type: string) => (h.db.tables.reconcile_tasks ?? []).find(t => t.change_type === type)

describe('reconcileFromSap — chuyến đã Hoàn thành là đã đóng (OUT-09)', () => {
  beforeEach(() => { h.db = fakeDb() })
  it('chuyến COMPLETED xuất thiếu (không có scan_completed_at): KHÔNG sửa số đặt, chỉ ghi đối soát', async () => {
    setup({ status: 'COMPLETED' })
    await reconcileFromSap([{ od_number: 'OD1', od_item: '10' }], { actor: 'QA' })
    expect(ordered()).toBe(100)
    expect(task('QTY_DECREASE')).toMatchObject({ action: 'RECONCILE_ONLY', zone: 'Z4' })
  })
  it('SAP đổi khách giao của chuyến đã Hoàn thành: không mở việc "Cần xử lý" chặn kho', async () => {
    setup({ status: 'COMPLETED' }, 'KH2')
    await reconcileFromSap([{ od_number: 'OD1', od_item: '10' }], { actor: 'QA' })
    expect(task('SHIPTO_CHANGED')).toMatchObject({ action: 'RECONCILE_ONLY', status: 'RESOLVED' })
  })
  it('chuyến đang chạy chưa quét: vẫn tự áp như cũ', async () => {
    setup({ status: 'IN_PROGRESS' })
    await reconcileFromSap([{ od_number: 'OD1', od_item: '10' }], { actor: 'QA' })
    expect(ordered()).toBe(60)
    expect(task('QTY_DECREASE')).toMatchObject({ action: 'AUTO_APPLIED', zone: 'Z2' })
  })
})
