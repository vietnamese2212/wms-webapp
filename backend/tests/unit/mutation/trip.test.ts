// Chuỗi tình trạng xe (tripFlowOf) — 23/12: đo bằng cách cố ý làm hỏng code thì chỉ 2 % chỗ hỏng bị bắt, vì chưa test nào chạy hàm này.
// DB giả: mỗi bảng là một mảng dòng, `.in` / `.neq` lọc thật.
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Row = Record<string, unknown>
const T: Record<string, Row[]> = {}
vi.mock('../../../src/lib/supabase', () => {
  const from = (t: string) => {
    let rows = [...(T[t] ?? [])]
    const q = {
      select: () => q, order: () => q,
      in: (c: string, v: unknown[]) => { rows = rows.filter(r => v.includes(r[c])); return q },
      neq: (c: string, v: unknown) => { rows = rows.filter(r => r[c] !== v); return q },
      rows: () => rows,
    }
    return q
  }
  return { db: { from }, supabase: { from } }
})
vi.mock('../../../src/utils/pagination', () => ({ fetchAllByIdChunks: async (ids: string[], f: (c: string[]) => { rows: () => Row[] }) => f(ids).rows() }))
import { tripFlowOf, type FlowKey } from '../../../src/services/tripFlow'

const slot = (o: Row = {}): Row => ({ id: 's1', order_id: 'o1', slot_id: 'k1', status: 'BOOKED', license_plate: '29C1', driver_name: 'Tài', booked_by: 'NX', updated_at: '2026-12-01T01:00:00',
  gate_registration_id: 'gt1', delivered_at: null, delivered_by: null, delivery_note: null, slot: { time_from: '08:00:00', time_to: '09:30:00', date: '2026-12-02' }, ...o })
/** Xe đi trọn đường: đã chốt, đã đặt khung, vào cổng, cân, xuất xong, ra cổng. */
function full() {
  for (const k of Object.keys(T)) delete T[k]
  T.dispatch_trip = [{ id: 't1', group_code: 'X1', status: 'CONFIRMED', plan_id: 'p1', seq: 7, confirmed_at: '2026-12-01T00:10:00', created_at: '2026-12-01T00:00:00' }]
  T.dispatch_plan = [{ id: 'p1', plan_date: '2026-12-02', segment: 'SALES', warehouse_id: 'w1', status: 'CONFIRMED', confirmed_by: 'Điều vận A' }]
  T.khvc_lines = [{ group_code: 'X1', export_date: '2026-12-02', uploaded_by: 'Điều vận A', updated_at: '2026-12-01T00:11:00', source: 'DISPATCH', sync_status: 'OK' }]
  T.TmsOrder = [{ id: 'o1', order_code: 'X1', date: '2026-12-02', status: 'PENDING', plan_dropped: false, warehouse_id: 'w1', ncc_id: 'n1', source_type: 'SALES', vehicle_slots: [slot()] }]
  T.GroupDeliveryOrder = [{ id: 'g1', group_code: 'X1', status: 'COMPLETED', started_at: '2026-12-02T02:00:00', completed_at: '2026-12-02T03:00:00', plan_dropped: false, transfer_status: null, gate_registration_id: null, warehouse_id: 'w1', updated_at: '2026-12-02T03:00:01' }]
  T.gate_registrations = [{ id: 'gt1', registration_number: 12, status: 'EXITED', date: '2026-12-02', entry_at: '2026-12-02T01:00:00', exit_at: '2026-12-02T04:00:00', registered_at: '2026-12-02T00:50:00', entry_by: 'BV1', exit_by: 'BV2' }]
  T.WeighTicket = [{ id: 'c1', ticket_no: 'PC9', gdo_id: 'g1', weigh_date: '2026-12-02', is_complete: true, in_time: '2026-12-02T01:10:00' }]
  T.Warehouse = [{ id: 'w1', require_gate_on_start: true, require_weigh_on_start: true }]
}
const flow = async (code = 'X1') => (await tripFlowOf([code]))[0]
const st = async (k: FlowKey) => { const f = await flow(), s = f.steps.find(x => x.key === k)!; return `${s.state}|${s.label}|${s.doc ?? ''}` }
const gdo = (o: Row) => Object.assign(T.GroupDeliveryOrder[0], o), order = (o: Row) => Object.assign(T.TmsOrder[0], o)
beforeEach(full)

describe('tripFlowOf — đủ tám bước', () => {
  it('xe đi trọn đường, tài xế chưa bấm Đã giao ⇒ đứng ở bước cuối', async () => {
    const f = await flow()
    expect(f.steps.map(s => `${s.key}:${s.state}:${s.label}:${s.doc ?? ''}:${s.at ?? ''}:${s.by ?? ''}`)).toEqual([
      'PLAN:done:Đã chốt:#7 · 02/12:2026-12-01T00:10:00:Điều vận A',
      'KHVC:done:Đã vào KH:X1:2026-12-01T00:11:00:Điều vận A',
      'BOOKING:done:Khung 08:00:08:00 · 29C1:2026-12-01T01:00:00:NX',
      'GATE_IN:done:Đã vào cổng:#12:2026-12-02T01:00:00:BV1',
      'WEIGH:done:Cân xong:PC9:2026-12-02T01:10:00:',
      'OUTBOUND:done:Đã xuất:X1:2026-12-02T03:00:00:',
      'GATE_OUT:done:Đã ra cổng:#12:2026-12-02T04:00:00:BV2',
      'DELIVERED:active:Chờ tài xế xác nhận:::',
    ])
    expect(f.steps.map(s => s.ref && `${s.ref.kind}/${s.ref.id}/${s.ref.date ?? ''}`)).toEqual(['plan/p1/2026-12-02', 'khvc/X1/2026-12-02', 'order/o1/2026-12-02', 'gate/gt1/2026-12-02', 'weigh/c1/2026-12-02', 'gdo/g1/', 'gate/gt1/2026-12-02', 'order/o1/2026-12-02'])
    expect(f).toMatchObject({ group_code: 'X1', warehouse_id: 'w1', destination_warehouse_id: null, ncc_id: 'n1', source_type: 'SALES', current: 'DELIVERED', delivery: { kind: 'SALES', slot_id: 's1', delivered_at: null, ready: true } })
  })
  it('tài xế đã bấm ⇒ không còn bước đang đứng', async () => {
    Object.assign((T.TmsOrder[0].vehicle_slots as Row[])[0], { delivered_at: '2026-12-02T06:00:00', delivered_by: 'Tài', delivery_note: 'đủ' })
    const f = await flow()
    expect(f.current).toBeNull()
    expect(f.steps[7]).toMatchObject({ state: 'done', label: 'Đã giao', doc: '29C1', at: '2026-12-02T06:00:00', by: 'Tài', note: 'đủ' })
    expect(f.delivery).toMatchObject({ delivered_at: '2026-12-02T06:00:00', delivered_by: 'Tài', note: 'đủ' })
  })
  it('mã trống bỏ, mã trùng gộp, mã lạ ⇒ mọi bước chưa tới', async () => {
    expect(await tripFlowOf([])).toEqual([])
    expect((await tripFlowOf([' X1 ', 'X1', '', 'LA'])).map(f => f.group_code)).toEqual(['X1', 'LA'])
    const la = await flow('LA')
    expect(la.steps.map(s => `${s.state}:${s.label}`)).toEqual(['pending:Chưa lập', 'pending:Chưa vào KH', 'pending:Chưa có lệnh', 'pending:Chưa vào cổng', 'off:Kho không bắt', 'pending:Chưa có chuyến', 'pending:Chưa ra cổng', 'pending:Chưa giao'])
    expect(la).toMatchObject({ warehouse_id: null, ncc_id: null, current: 'PLAN', delivery: { slot_id: null, ready: false } })
  })
})

describe('tripFlowOf — từng nhánh', () => {
  it('kế hoạch: nháp · chờ ĐVVT · từ chối · không qua bàn; xe đã bỏ không tính', async () => {
    for (const [s, w] of [['DRAFT', 'Nháp'], ['TENDERED', 'Chờ ĐVVT'], ['DECLINED', 'ĐVVT từ chối']]) { T.dispatch_trip[0].status = s; T.dispatch_trip[0].confirmed_at = null; const p = (await flow()).steps[0]; expect(p).toMatchObject({ state: 'active', label: w, by: null, at: '2026-12-01T00:00:00' }) }
    T.dispatch_trip[0].status = 'DISCARDED'
    expect(await st('PLAN')).toBe('off|Không qua bàn|')
  })
  it('kế hoạch xuất: dòng đã bỏ không tính; điều vận rút ⇒ Đã rút, chưa sẵn sàng giao', async () => {
    T.khvc_lines[0].sync_status = 'OBSOLETE'
    expect(await st('KHVC')).toBe('pending|Chưa vào KH|X1')
    gdo({ plan_dropped: true })
    expect(await st('KHVC')).toBe('blocked|Đã rút|X1')
    expect(await st('OUTBOUND')).toBe('blocked|Chuyến ngừng|X1')
    expect(await st('DELIVERED')).toBe('pending|Chưa giao|')
    gdo({ plan_dropped: false }); order({ plan_dropped: true })
    expect(await st('KHVC')).toBe('blocked|Đã rút|X1')
    expect(await st('BOOKING')).toBe('blocked|Lệnh ngừng|X1')
  })
  it('khung giờ: chưa đặt ⇒ đang chờ; lệnh ĐÃ HỦY ⇒ dừng, không phải "chưa đặt khung"', async () => {
    order({ vehicle_slots: [slot({ slot_id: null, slot: null })] })
    expect(await st('BOOKING')).toBe('active|Chưa đặt khung|X1')
    order({ status: 'CANCELLED' })
    expect(await st('BOOKING')).toBe('blocked|Lệnh đã hủy|X1')
  })
  it('lệnh nhiều dòng xe: dòng đã đặt khung trước, rồi dòng mới nhất', async () => {
    order({ vehicle_slots: [slot({ id: 'a', slot_id: null, slot: null, updated_at: '2026-12-09' }), slot({ id: 'b', updated_at: '2026-12-01' }), slot({ id: 'c', updated_at: '2026-12-03' })] })
    expect((await flow()).delivery.slot_id).toBe('c')
  })
  it('cổng vào: đăng ký · đã gọi · chuyến đi không qua cổng · kho không bắt', async () => {
    Object.assign(T.gate_registrations[0], { entry_at: null, exit_at: null, status: 'REGISTERED' })
    expect(await st('GATE_IN')).toBe('active|Đã đăng ký|#12')
    T.gate_registrations[0].status = 'CALLED'
    expect(await st('GATE_IN')).toBe('active|Đã gọi xe|#12')
    order({ vehicle_slots: [slot({ gate_registration_id: null })] })
    for (const s of ['IN_PROGRESS', 'PAUSED', 'COMPLETED']) { gdo({ status: s }); expect(await st('GATE_IN')).toBe('off|Không ĐK cổng|') }
    expect((await flow()).steps[3].note).toMatch(/duyệt bỏ qua/)
    gdo({ status: 'PENDING' }); expect(await st('GATE_IN')).toBe('pending|Chưa vào cổng|'); expect(await st('GATE_OUT')).toBe('pending|Chưa ra cổng|')
    T.Warehouse[0].require_gate_on_start = false
    expect(await st('GATE_IN')).toBe('off|Kho không bắt|'); expect(await st('GATE_OUT')).toBe('off|Kho không bắt|')
  })
  it('lượt cổng gắn ở chuyến khi lệnh không có', async () => {
    order({ vehicle_slots: [slot({ gate_registration_id: null })] }); gdo({ gate_registration_id: 'gt1' })
    expect(await st('GATE_IN')).toBe('done|Đã vào cổng|#12')
  })
  it('cổng ra: xuất xong chưa ra ⇒ chờ; còn đang xuất ⇒ chưa tới', async () => {
    T.gate_registrations[0].exit_at = null
    expect(await st('GATE_OUT')).toBe('active|Chờ ra cổng|#12')
    gdo({ status: 'IN_PROGRESS' })
    expect(await st('GATE_OUT')).toBe('pending|Chưa ra cổng|#12')
  })
  it('cân: mới cân bì · không cân · chưa cân · kho không bắt', async () => {
    Object.assign(T.WeighTicket[0], { is_complete: false, ticket_no: null })
    expect(await st('WEIGH')).toBe('done|Đã cân bì|(không số)')
    T.WeighTicket = []
    for (const s of ['IN_PROGRESS', 'PAUSED', 'COMPLETED']) { gdo({ status: s }); expect(await st('WEIGH')).toBe('off|Không cân|') }
    gdo({ status: 'PENDING' }); expect(await st('WEIGH')).toBe('pending|Chưa cân|')
    T.Warehouse[0].require_weigh_on_start = null
    expect(await st('WEIGH')).toBe('off|Kho không bắt|')
  })
  it('chuyến: chờ · đang xuất · tạm dừng · huỷ', async () => {
    for (const [s, w] of [['PENDING', 'pending|Chờ xuất|X1'], ['IN_PROGRESS', 'active|Đang xuất|X1'], ['PAUSED', 'active|Kho tạm dừng|X1'], ['CANCELLED', 'blocked|Chuyến huỷ|X1']]) {
      gdo({ status: s }); expect(await st('OUTBOUND')).toBe(w); expect(await st('DELIVERED')).toBe('pending|Chưa giao|'); expect((await flow()).delivery.ready).toBe(false)
    }
  })
  it('chuyển kho: đang đi · kho nhận đang nhận · đã nhận; tài xế không bấm', async () => {
    T.TmsOrder.push({ id: 'tr1', order_code: 'TRF1', transfer_gdo_id: 'g1', status: 'PENDING', completed_at: '2026-12-03T00:00:00', destination_warehouse_id: 'w2', vehicle_slots: [] })
    expect(await st('DELIVERED')).toBe('active|Đang đi|X1')
    expect(await flow()).toMatchObject({ destination_warehouse_id: 'w2', delivery: { kind: 'TRANSFER', ready: false } })
    gdo({ transfer_status: 'RECEIVING' }); expect(await st('DELIVERED')).toBe('active|Kho nhận đang nhận|X1')
    for (const s of ['DELIVERED', 'RECEIVED']) { gdo({ transfer_status: s }); expect(await st('DELIVERED')).toBe('done|Đã giao|X1') }
    gdo({ transfer_status: null }); T.TmsOrder[1].status = 'DONE'
    expect((await flow()).steps[7]).toMatchObject({ state: 'done', at: '2026-12-03T00:00:00', ref: { kind: 'transfer', id: 'tr1', date: '2026-12-02' } })
  })
  it('có hàng trả về ⇒ nói rõ ở bước giao, kèm số phiếu', async () => {
    T.inbound_return = [{ gdo_id: 'g1', return_code: 'TV1' }, { gdo_id: 'g1', return_code: 'TV2' }, { gdo_id: null, return_code: 'TV3' }]
    expect(await st('DELIVERED')).toBe('active|Chờ tài xế xác nhận · có trả về|')
    Object.assign((T.TmsOrder[0].vehicle_slots as Row[])[0], { delivered_at: '2026-12-02T06:00:00' })
    const d = (await flow()).steps[7]
    expect(d.label).toBe('Giao một phần · có trả về'); expect(d.note).toBe('Hàng trả về: TV1, TV2')
  })
  it('một mã nhiều bản ghi: lấy bản đứng đầu (mới nhất)', async () => {
    T.dispatch_trip.push({ ...T.dispatch_trip[0], id: 't0', seq: 3 }); T.khvc_lines.push({ ...T.khvc_lines[0], uploaded_by: 'cũ' })
    T.GroupDeliveryOrder.push({ ...T.GroupDeliveryOrder[0], id: 'g0', status: 'CANCELLED' }); T.WeighTicket.push({ ...T.WeighTicket[0], id: 'c0', ticket_no: 'CU' }); T.TmsOrder.push({ ...T.TmsOrder[0], id: 'o0', ncc_id: 'cu' })
    const f = await flow()
    expect([f.steps[0].doc, f.steps[1].by, f.steps[4].doc, f.steps[5].state, f.ncc_id]).toEqual(['#7 · 02/12', 'Điều vận A', 'PC9', 'done', 'n1'])
  })
})
