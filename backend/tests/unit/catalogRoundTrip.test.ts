// Tải danh mục về, sửa, nhập lại (31/12): file xuất của app đi qua CHÍNH cửa nạp. Không sửa gì thì không ghi gì; sửa ô nào thì chỉ dòng đó đổi.
import { describe, it, expect, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { fakeDb, fakeReqRes } from '../helpers/fakeDb'
import { materialColumns, materialRows } from '../../../frontend/src/utils/materialExcel'
import { sanitizeAoa } from '../../../frontend/src/utils/excelSafe'
import { COMPANY_FIELDS, planCompanyUpload, type CompanyKind, type CompanyRow } from '../../src/services/companyUpload'
import { parseSheetByHeader } from '../../src/utils/excelHeader'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))

const sheet = (aoa: unknown[][]) => XLSX.utils.aoa_to_sheet(aoa)
const mat = (o: Record<string, unknown>) => ({ category: 'TP', product_type: null, weight_kg: 1.25, cartons_per_pallet: 50, cartons_per_pallet_mn: null, units_per_carton: null, pallet_per_ea: 0.0123456789,
  shelf_life_days: 180, notes: null, base_unit: 'HOP', entry_unit: null, batch_prefix: null, carton_length_mm: null, carton_width_mm: null, carton_height_mm: null, max_stack_layers: 5, loose_stack_layers: null,
  stack_on_top: false, no_qr_tracking: true, is_non_stock: false, is_pallet_carrier: false, is_semi_finished: false, pack_unit: null, pack_size: null, liters_per_kg: null, dich_parent_id: null, dich_default: false,
  dich_required: false, custom_short_name: null, warehouse_pallet_overrides: null, is_active: true, ...o })
const MATS = [
  mat({ id: 'm1', material_code: '210000001', material_description: '=Sữa "đặc biệt"', short_name: '=Sữa "đặc biệt" [001]' }),
  mat({ id: 'm2', material_code: '210000002', material_description: 'Đường RE', short_name: 'Đường RE [002]', base_unit: 'KG', pack_unit: 'BAO', pack_size: 20, cartons_per_pallet: 1000 }),
  mat({ id: 'm3', material_code: '210000003', material_description: 'Sữa hộp', short_name: 'Sữa hộp [003]', entry_unit: 'CAR', units_per_carton: 48, is_active: false }),
  mat({ id: 'm4', material_code: '210000004', material_description: 'Dịch', short_name: 'Dịch [004]', base_unit: 'KG', is_semi_finished: true, liters_per_kg: 0.95, dich_required: true }),
]
async function uploadMat(change: (rows: (string | number)[][], keys: string[]) => void, query: Record<string, string> = {}, user: Record<string, unknown> = { is_superadmin: true }) {
  h.db = fakeDb({ Material: MATS.map(m => ({ ...m })), SystemSetting: [], LookupValue: [{ type: 'warehouse_type', value: 'TP', meta: {} }, { type: 'unit_of_measure', value: 'KG', meta: { measure: true } }] })
  const cols = materialColumns({ batchPrefix: false, dich: user.is_superadmin === true }), keys = cols.map(c => c.key)
  const rows = materialRows(MATS as never, cols, () => '')
  change(rows, keys)
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, sheet([cols.map(c => c.label), keys, ...sanitizeAoa(rows)]), 'MaHang')
  const { uploadExcel } = await import('../../src/controllers/masterdata/materialController')
  const { req, res } = fakeReqRes({ file: { buffer: Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })) }, query, user: { warehouse_scope: 'NATIONAL', name: 'T', ...user } })
  await uploadExcel(req, res)
  return (res.body as { data: { errors: string[]; updated: number; unchanged: number; to_update: number; warnings: string[]; extra: { label: string; value: number }[] } }).data
}

describe('Mã hàng: xuất rồi nhập lại', () => {
  it('không sửa gì ⇒ 0 mã phải ghi', async () => {
    const r = await uploadMat(() => {})
    expect(r).toMatchObject({ errors: [], updated: 0, unchanged: 4 })
    expect(h.db.writes).toEqual([])
  })
  it('sửa một tên, ẩn một mã ⇒ đúng hai mã đổi, mã khác nguyên', async () => {
    const r = await uploadMat((rows, k) => { rows[1][k.indexOf('material_description')] = 'Đường RE mới'; rows[0][k.indexOf('is_active')] = 'Đã ẩn' })
    expect(r).toMatchObject({ errors: [], updated: 2, unchanged: 2 })
    expect(h.db.tables.Material.map(m => [m.material_description, m.is_active, m.pack_size])).toEqual([['=Sữa "đặc biệt"', false, null], ['Đường RE mới', true, 20], ['Sữa hộp', false, null], ['Dịch', true, null]])
  })
  it('khai Tên rút gọn trong file ⇒ tên hiện trên màn đổi theo; nạp lại file có tên hàng mới vẫn giữ tên rút gọn', async () => {
    const r = await uploadMat((rows, k) => { rows[1][k.indexOf('custom_short_name')] = 'RE [002]'; rows[1][k.indexOf('material_description')] = 'Đường RE mới' })
    expect(r).toMatchObject({ errors: [], updated: 1 })
    expect(h.db.tables.Material[1]).toMatchObject({ material_description: 'Đường RE mới', short_name: 'RE [002]' })
  })
  it('bỏ một dòng khỏi file ⇒ kể ra, không tự ẩn; trạng thái gõ lạ ⇒ lỗi', async () => {
    const r = await uploadMat(rows => { rows.splice(1, 1) }, { preflight: '1' })
    expect(r.warnings.join()).toMatch(/210000002.*không có trong file/); expect(r.to_update).toBe(0)
    expect((await uploadMat((rows, k) => { rows[0][k.indexOf('is_active')] = 'bỏ' })).errors.join()).toMatch(/Trạng thái "bỏ"/)
  })
  it('người chỉ có quyền nhập file không ẩn được mã', async () => {
    const user = { is_superadmin: false, categories: ['TP'], module_permissions: { materials: ['view', 'import'] } }
    const r = await uploadMat((rows, k) => { rows[0][k.indexOf('is_active')] = 'Đã ẩn' }, {}, user)
    expect(r.errors.join()).toMatch(/cần quyền Sửa hoặc Ẩn/); expect(h.db.writes).toEqual([])
  })
})

const co = (o: Partial<CompanyRow>): CompanyRow => ({ id: 'x', code: 'X', name: 'X', type: 'NCC', alias_codes: [], tender_required: false, contact_name: null, contact_phone: null, is_active: true, created_at: 'cũ', updated_at: 'cũ', created_by: null, updated_by: null, ...o })
const EXIST = [co({ id: 'a', code: '100', name: 'Bao bì A', alias_codes: ['101', '102'], contact_phone: '0912345678' }), co({ id: 'b', code: '200', name: 'Đường B' }), co({ id: 'v', code: 'VT1', name: 'Vận tải', type: 'ĐVVT', tender_required: true })]
const HEAD = ['Mã *', 'Tên *', 'Mã phụ', 'Người liên hệ', 'SĐT', 'Trạng thái']
const plan = (rows: unknown[][], kind: CompanyKind = 'NCC', head = HEAD) => {
  const p = parseSheetByHeader(sheet([head, ...rows]), COMPANY_FIELDS)
  expect(p.missingRequired).toEqual([])
  return planCompanyUpload({ ...p, existing: EXIST, kind, actor: 'T', now: 'mới' })
}
describe('Nhà cung cấp / Đơn vị vận tải', () => {
  it('nhập lại nguyên file đã xuất ⇒ không ghi gì', () => {
    expect(plan([['100', 'Bao bì A', '101, 102', '', '0912345678', 'Hoạt động'], ['200', 'Đường B', '', '', '', 'Hoạt động']])).toMatchObject({ inserts: [], updates: [], same: 2, errors: [], warnings: [], missing: [] })
  })
  it('cột kiểu SAP (Vendor · Name 1), mã dạng số: có thì sửa, chưa có thì thêm; ô trống giữ số cũ', () => {
    const r = plan([[100, 'Bao bì A mới'], [300, 'NCC C']], 'NCC', ['Vendor', 'Name 1'])
    expect(r.errors).toEqual([])
    expect(r.updates).toEqual([co({ id: 'a', code: '100', name: 'Bao bì A mới', alias_codes: ['101', '102'], contact_phone: '0912345678', updated_at: 'mới', updated_by: 'T' })])
    expect(r.inserts).toMatchObject([{ code: '300', name: 'NCC C', type: 'NCC', is_active: true, tender_required: false }])
    expect(r.missing).toEqual(['200 · Đường B'])
  })
  it('mã phụ của NCC đã gộp, mã đang là đơn vị vận tải, dòng lặp cùng tên ⇒ bỏ qua có báo, không chặn cả file', () => {
    const r = plan([['101', 'Bao bì A cũ'], ['VT1', 'Vận tải'], ['300', 'C'], ['300', 'c']])
    expect(r.errors).toEqual([]); expect(r.inserts.map(x => x.code)).toEqual(['300']); expect(r.updates).toEqual([])
    expect(r.warnings).toHaveLength(3)
  })
  it('một mã thuộc hai nơi, trùng mã khác tên, thiếu tên, trạng thái lạ ⇒ lỗi đúng dòng', () => {
    expect(plan([['300', 'C', '200']]).errors.join()).toMatch(/Dòng 2: mã 200 đang thuộc cả 300 · C và 200 · Đường B/)
    expect(plan([['300', 'C', '900'], ['301', 'D', '900']]).errors).toHaveLength(1)
    expect(plan([['300', 'C'], ['300', 'D']]).errors.join()).toMatch(/Dòng 3: mã 300 đã có ở dòng 2 nhưng tên khác/)
    expect(plan([['300', '']]).errors.join()).toMatch(/mã mới 300 thiếu Tên/)
    expect(plan([['100', '', '', '', '', 'nghỉ']]).errors.join()).toMatch(/Trạng thái "nghỉ"/)
  })
  it('tạm dừng qua file: NCC được, đơn vị vận tải thì không (kéo theo xe và lái xe); SĐT dạng số lấy lại số 0', () => {
    expect(plan([['200', '', '', '', 987654321, 'Tạm dừng']]).updates).toMatchObject([{ code: '200', name: 'Đường B', is_active: false, contact_phone: '0987654321' }])
    expect(plan([['VT1', '', '', '', '', 'Tạm dừng']], 'ĐVVT').errors.join()).toMatch(/kéo theo xe/)
    expect(plan([['VT1', 'Vận tải 1', '', '', '', 'Hoạt động']], 'ĐVVT').updates).toMatchObject([{ tender_required: true, name: 'Vận tải 1' }])
  })
})
