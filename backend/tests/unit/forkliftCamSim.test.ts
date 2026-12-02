// MÔ PHỎNG camera xe nâng — luồng NHẬP: mỗi nhánh ứng với một quyết định user tích 2/12 (xem đầu utils/forkliftCamSim.ts)
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { inboundCamVerdict, type CamSimFacts, type CamSimLoc } from '../../src/utils/forkliftCamSim'

const P = '201126_510000093_81_G_31_B'
const L = (o: Partial<CamSimLoc> = {}): CamSimLoc => ({ code: 'A-30', warehouse_id: 'W1', warehouse_name: 'Kho 1', is_active: true, categories: null, max_pallets: 10, used: 2, is_pick_face: false, ...o })
const F = (o: Partial<CamSimFacts> = {}): CamSimFacts => ({ pallet: P, tem_valid: true, material_code: '510000093', material_found: true, material_category: 'FG01', loc_code: 'A-30', locs: [L()], stock: [], open_orders: [], ...o })
const at = (loc: string, wh = 'W1') => ({ location_code: loc, warehouse_id: wh, warehouse_name: wh === 'W1' ? 'Kho 1' : 'Kho 2' })

describe('inboundCamVerdict — camera thấy "pallet X đặt ở Y", app sẽ làm gì', () => {
  it('(5)(13) không đọc được nhãn vị trí ⇒ bắt quét tay ngay, đặt tạm cho 10 phút', () => {
    const v = inboundCamVerdict(F({ loc_code: null, locs: [] }))
    expect(v.code).toBe('NO_LOC'); expect(v.now).toContain('quét tay'); expect(v.now).toContain('10 phút')
  })
  it('nhãn không có trong danh mục / trùng mã ở nhiều kho', () => {
    expect(inboundCamVerdict(F({ locs: [] })).code).toBe('LOC_UNKNOWN')
    const two = inboundCamVerdict(F({ locs: [L(), L({ warehouse_id: 'W2' })] })); expect(two.code).toBe('LOC_UNKNOWN'); expect(two.title).toContain('2 kho')
  })
  it('(6) không đọc được tem ⇒ "pallet không rõ mã ở Y"', () => {
    const v = inboundCamVerdict(F({ pallet: null, tem_valid: false })); expect(v.code).toBe('UNKNOWN_PALLET'); expect(v.now).toContain('pallet không rõ mã ở A-30')
  })
  it('tem sai định dạng / mã hàng lạ ⇒ chặn như quét tay', () => {
    expect(inboundCamVerdict(F({ tem_valid: false })).code).toBe('BAD_TEM'); expect(inboundCamVerdict(F({ material_found: false })).code).toBe('BAD_TEM')
  })
  it('khớp sổ ⇒ không làm gì', () => {
    const v = inboundCamVerdict(F({ stock: [at('A-30')] })); expect(v.code).toBe('MATCH'); expect(v.tone).toBe('ok'); expect(v.flags).toEqual([])
  })
  it('(10)(17) sổ ghi A, camera thấy B ⇒ báo lái xe tại chỗ; không xử lý thì camera thắng', () => {
    const v = inboundCamVerdict(F({ stock: [at('A-12')] }))
    expect(v.code).toBe('WRONG_LOC'); expect(v.now).toContain('dời pallet về A-12'); expect(v.now).toContain('đúng là A-30'); expect(v.later).toContain('camera thắng')
  })
  it('pallet đang thuộc kho khác ⇒ không tự ghi', () => {
    expect(inboundCamVerdict(F({ stock: [at('B-01', 'W2')] })).code).toBe('OTHER_WH')
  })
  it('(9) chưa có trong tồn: 1 phiếu mở khớp mã ⇒ báo trước, sau tự nhập vào phiếu đó; 0 hoặc ≥ 2 phiếu ⇒ hàng chờ', () => {
    const one = inboundCamVerdict(F({ open_orders: [{ import_code: 'PN-01', location_code: 'A-12' }] }))
    expect(one.code).toBe('FORGOT_SCAN'); expect(one.now).toContain('quay lại quét nhập vào phiếu PN-01'); expect(one.later).toContain('Tự nhập vào phiếu PN-01 tại A-30'); expect(one.later).toContain('vị trí mặc định của phiếu là A-12')
    expect(inboundCamVerdict(F()).later).toContain('hàng chờ')
    const two = inboundCamVerdict(F({ open_orders: [{ import_code: 'PN-01', location_code: null }, { import_code: 'PN-02', location_code: null }] }))
    expect(two.code).toBe('FORGOT_SCAN_PICK'); expect(two.later).toContain('PN-01, PN-02')
  })
  it('(11) vị trí thật vi phạm luật kho ⇒ vẫn ra kết luận, kèm cờ: ngừng dùng · sai loại · đầy · ô nhặt lẻ', () => {
    const v = inboundCamVerdict(F({ locs: [L({ is_active: false, categories: ['RM01'], used: 10, is_pick_face: true })], open_orders: [{ import_code: 'PN-01', location_code: null }] }))
    expect(v.flags).toHaveLength(4); expect(v.later).toContain('Sổ vẫn ghi vị trí thật')
    // pallet ĐÃ nằm ở ô đó thì ô đầy không phải vi phạm của nó
    expect(inboundCamVerdict(F({ locs: [L({ used: 10 })], stock: [at('A-30')] })).flags).toEqual([])
  })
  it('khối mô phỏng theo dõi CHUỖI KHOÁ lượt đặt, không theo dõi mảng (camStep ghi thêm vào cùng một mảng ⇒ effect theo mảng không bao giờ chạy lại)', () => {
    const c = readFileSync(join(__dirname, '../../../frontend/src/components/wms/ForkliftCamSim.tsx'), 'utf8')
    expect(c).not.toMatch(/\}, \[placements\]\)/)
    expect(c).toMatch(/\}, \[readySig\]\)/)
  })
  it('cửa mô phỏng CHỈ ĐỌC: controller không có lệnh ghi nào, route có quyền + validate', () => {
    const c = readFileSync(join(__dirname, '../../src/controllers/wms/forkliftCamController.ts'), 'utf8')
    expect(c).not.toMatch(/\.(insert|update|upsert|delete|rpc)\(/)
    expect(readFileSync(join(__dirname, '../../src/routes/wms.ts'), 'utf8')).toContain("router.post('/forklift-cam/simulate-inbound',           requirePerm('inbound', 'view'), validate({ body: forkliftCam.zCamSimulate })")
  })
})
