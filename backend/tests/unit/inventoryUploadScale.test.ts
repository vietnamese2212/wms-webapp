// Rà Gemini ST-T02 (15/12): upload Excel Tồn kho cỡ lớn, chạy CHÍNH controller trên DB giả (trần 1.000 dòng / phản hồi,
// `.in()` quá 300 phần tử trả 414 như PostgREST). Ba lỗi thật tìm ra khi dựng bài này:
//  (1) tra pallet đã có theo lô 400 mã tem — tem V2 (~90 ký tự, khoảng trắng + `;`) thành ~60 KB URL ⇒ 414, file lớn không nạp được;
//  (2) mã vị trí trùng giữa hai kho (A1-01) — Map khoá theo mã giữ ô của kho nạp sau, dòng kho kia bị báo oan "không thuộc kho";
//  (3) mã KG để trống Số thùng + Hộp = -5 ⇒ ghi tồn âm (chặn Hộp âm chỉ nằm trong nhánh mã có thùng).
// Kèm: cập nhật pallet đã có không ghi đè số đang giữ chỗ (`cartons_reserved`, ST-02).
import { describe, it, expect, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { fakeDb, fakeReqRes } from '../helpers/fakeDb'
import { chunkForIn, inValueBytes, IN_URL_BUDGET } from '../../src/utils/pagination'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))

const MAT_CAR = { id: 'm1', material_code: '200001', short_name: 'Sữa hộp', category: 'TP', base_unit: 'HOP', entry_unit: 'CAR', units_per_carton: 12 }
const MAT_KG = { id: 'm2', material_code: '210000308', short_name: 'Đường', category: 'TP', base_unit: 'KG', entry_unit: null, units_per_carton: null }
const HEAD = ['Mã pallet', 'Mã hàng', 'Kho', 'Mã vị trí', 'Số thùng', 'Hộp (lẻ)', 'Ngày SX']

function xlsx(aoa: unknown[][]) {
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'S')
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
}
/** Tem V2 thật: các đoạn ngăn bằng `;`, số đệm khoảng trắng — ~90 ký tự. */
const v2 = (i: number) => `510000306;      1;QAPOPSLOT${String(i).padStart(7, '0')}A01;19/08/2026;19/02/2027;      ${(i % 9) + 1};05:26;NMSXA;CA1`

async function upload(aoa: unknown[][], existing: Record<string, unknown>[] = []) {
  h.db = fakeDb({
    Material: [MAT_CAR, MAT_KG],
    Warehouse: [{ id: 'wh1', code: 'K1', name: 'Kho 1', nmsx_code: 'A' }, { id: 'wh2', code: 'K2', name: 'Kho 2', nmsx_code: 'A' }],
    // A1-01 có ở CẢ hai kho — kho 2 nạp sau (bản cũ: Map theo mã giữ ô của kho 2)
    Location: [
      { id: 'la1', location_code: 'A1-01', warehouse_id: 'wh1', categories: ['TP'] },
      { id: 'lb1', location_code: 'B1-01', warehouse_id: 'wh1', categories: ['TP'] },
      { id: 'la2', location_code: 'A1-01', warehouse_id: 'wh2', categories: ['TP'] },
    ],
    TransportCompany: [], QAStatus: [{ id: 'qOK', code: 'OK', name: 'OK' }],
    Employee: [{ id: 'emp1', employee_code: 'NV1', name: 'Nguyễn Văn B' }],
    LookupValue: [], warehouse_type_configs: [], SystemSetting: [], StocktakeLog: [], InventoryAdjustmentLog: [], inventory_block: [],
    InventoryEntry: existing,
  })
  // Đo độ dài URL của mọi `.in()` (PostgREST đặt danh sách giá trị trên URL)
  let maxInBytes = 0
  const from = h.db.from.bind(h.db)
  h.db.from = (t: string) => {
    const b = from(t) as unknown as { in: (c: string, vs: unknown[]) => unknown }
    const orig = b.in.bind(b)
    b.in = (c: string, vs: unknown[]) => {
      maxInBytes = Math.max(maxInBytes, vs.reduce<number>((s, v) => s + inValueBytes(String(v)), 0))
      return orig(c, vs)
    }
    return b as unknown as ReturnType<typeof from>
  }
  const { uploadExcel } = await import('../../src/controllers/wms/inventoryController')
  const { req, res } = fakeReqRes({ file: { buffer: xlsx(aoa) }, query: {},
    user: { is_superadmin: true, warehouse_scope: 'NATIONAL', sub: 'emp1', name: 'T' } })
  await uploadExcel(req, res)
  return { res: res as unknown as { statusCode: number; body: { success: boolean; data?: { errors?: string[]; inserted?: number }; error?: { message: string } } }, maxInBytes }
}

describe('upload Tồn kho cỡ lớn (ST-T02)', () => {
  it('chunkForIn: lô UUID giữ 300; lô tem V2 dài tự nhỏ lại dưới trần URL', () => {
    const uuids = Array.from({ length: 900 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
    expect(chunkForIn(uuids).map(c => c.length)).toEqual([300, 300, 300])
    const tems = Array.from({ length: 900 }, (_, i) => v2(i))
    const chunks = chunkForIn(tems)
    expect(chunks.flat()).toEqual(tems)
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(300)
      expect(c.reduce((s, v) => s + inValueBytes(v), 0)).toBeLessThanOrEqual(IN_URL_BUDGET)
    }
  })

  it('10.000 dòng (600 tem V2, A1-01 ở hai kho, 1.000 pallet đã có đang giữ chỗ) ⇒ nạp trọn, URL dưới trần, đúng ô từng kho, giữ số giữ chỗ', async () => {
    const N = 10_000
    const code = (i: number) => (i < 600 ? v2(i) : `P-${String(i).padStart(6, '0')}`)
    const whOf = (i: number) => (i % 2 ? 'K2' : 'K1')
    // 1.000 pallet đã có (300 tem V2) — đang giữ chỗ 3 hộp cho chuyến xuất
    const existing = Array.from({ length: 1_000 }, (_, k) => {
      const i = k < 300 ? k : 600 + k
      return { id: `e${i}`, pallet_code: code(i), warehouse_id: i % 2 ? 'wh2' : 'wh1', material_id: 'm1',
        location_id: i % 2 ? 'la2' : 'lb1', status: 'IN_STOCK', cartons_imported: 24, cartons_remaining: 24, cartons_reserved: 3,
        import_date: '2026-11-01', production_date: '2026-10-01', created_by: 'emp1' }
    })
    const rows: unknown[][] = [HEAD]
    for (let i = 0; i < N; i++) rows.push([code(i), '200001', whOf(i), i % 3 ? 'A1-01' : (i % 2 ? 'A1-01' : 'B1-01'), 2, '', '2026-10-01'])
    const exIds = new Set(existing.map(e => e.id))   // chụp trước: bảng giả dùng chính mảng này
    const { res, maxInBytes } = await upload(rows, existing)

    expect(res.body.error?.message).toBeUndefined()
    expect(res.body.data?.errors ?? []).toEqual([])
    expect(res.statusCode).toBe(200)
    expect(h.db.stats.inTooLong).toBe(0)
    expect(maxInBytes).toBeLessThanOrEqual(IN_URL_BUDGET)

    const all = h.db.tables.InventoryEntry
    expect(all).toHaveLength(N)
    // A1-01 của dòng kho 1 là ô của kho 1, của dòng kho 2 là ô của kho 2
    const a101 = all.filter(e => e.location_id === 'la1' || e.location_id === 'la2')
    expect(a101.length).toBeGreaterThan(5_000)
    expect(a101.every(e => (e.warehouse_id === 'wh1') === (e.location_id === 'la1'))).toBe(true)
    // pallet đã có: số giữ chỗ không bị lô cập nhật ghi đè
    const ex = all.filter(e => exIds.has(String(e.id)))
    expect(ex).toHaveLength(1_000)
    expect(ex.every(e => e.cartons_reserved === 3 && e.cartons_remaining === 24)).toBe(true)
  }, 60_000)

  it('A1-01 ở cả hai kho: mỗi dòng nhận ô của đúng kho mình (file nhỏ)', async () => {
    const { res } = await upload([HEAD, ['P-A', '200001', 'K1', 'A1-01', 1, '', '2026-10-01'], ['P-B', '200001', 'K2', 'A1-01', 1, '', '2026-10-01']])
    expect(res.body.data?.errors ?? []).toEqual([])
    const e = (p: string) => h.db.tables.InventoryEntry.find(x => x.pallet_code === p)
    expect([e('P-A')?.location_id, e('P-B')?.location_id]).toEqual(['la1', 'la2'])
  })

  it('mã KG: Số thùng trống + Hộp = -5 ⇒ báo lỗi dòng, không ghi tồn âm', async () => {
    const { res } = await upload([HEAD, ['P-KG-NEG', '210000308', 'K1', 'B1-01', '', -5, '2026-10-01']])
    expect((res.body.data?.errors ?? []).join(' ') + (res.body.error?.message ?? '')).toMatch(/Hộp.*≥ 0/)
    expect(h.db.tables.InventoryEntry.find(e => e.pallet_code === 'P-KG-NEG')).toBeUndefined()
  })
})
