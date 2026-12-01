// 1/12 (d): CỬA CHỌN BỒN CHẶNG SAU phải cùng luật "bồn đã đặt cho mẻ khác mã" với cửa mở mẻ và cửa chuyển bồn (lớp lỗi "hai cửa một sổ khác luật").
// Lỗi thật: chọn được bồn đệm đang đặt cho mẻ khác mã, tới lúc chuyển bồn mới bị chặn — khi đó bồn các chặng sau đã khoá, dịch kẹt ở bồn trộn.
// Lưới DB thật: gói 65 [15b2]. File này khoá để không ai gỡ phép kiểm khỏi migration / gói, và khoá hai chỗ giao diện đi kèm.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
const ROOT = join(__dirname, '../../..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')

describe('MES — chọn bồn chặng sau', () => {
  it('migration: mes_batch_set_stage_tanks hỏi mes_tank_incoming cho từng bồn và chặn MIX_MATERIAL', () => {
    const sql = read('backend/migrations/20261201d_mes_stage_tank_reserved.sql')
    expect(sql).toContain('FUNCTION public.mes_batch_set_stage_tanks')
    expect(sql).toMatch(/mes_tank_incoming\(ARRAY\[v_tid\]\) x WHERE x\.batch_id <> b\.id AND x\.material_id <> b\.material_id/)
    expect(sql).toContain("'MESERR:MIX_MATERIAL|Bồn % đã đặt cho mẻ % (mã khác)")
  })
  it('cửa chuyển bồn vẫn mang cùng phép kiểm (đổi một cửa phải rà cửa kia)', () => {
    expect(read('scripts/qa/65-tank-routes.mjs')).toContain('[15b2]')
  })
  it('ô chọn bồn của form Gắn bồn khoá sẵn bồn đang đặt cho mẻ khác mã', () => {
    expect(read('frontend/src/components/wms/production/StageTanksSheet.tsx')).toContain('đã đặt cho mã')
  })
  it('điện thoại: màn Bồn mặc định là bản vẽ thu VỪA MÀN (user chốt), chừa cột nút; thẻ gọn là lựa chọn phụ', () => {
    const map = read('frontend/src/components/wms/production/TankMap2D.tsx')
    expect(map).toContain('const [phoneMap, setPhoneMap] = useState(true)')
    expect(map).toContain('small ? lv.W - CTL_W : lv.W')
    expect(map).toContain('data-testid="tank-tiles"')
  })
  it('danh sách mẻ: hàm phân trang trả now_tanks và ô "Còn trong bồn" in mã bồn đang giữ dịch', () => {
    expect(read('backend/migrations/20261201e_mes_batch_page_now_tanks.sql')).toContain("'now_tanks'")
    expect(read('frontend/src/pages/wms/ProductionBatches.tsx')).toContain('r.now_tanks.join')
  })
  it('Sổ đóng gói: bồn trống chỉ được mẻ đang mở chọn cho chặng chưa phải cuối thì không hiện', () => {
    const c = read('backend/src/controllers/wms/productionController.ts')
    expect(c).toContain("for (const id of midOnly) if (!lastToo.has(id)) bad.add(id)")
  })
  it('quét tem đã cấp hết ⇒ PALLET_EMPTY nói rõ; form nạp bồn nhắc khi nạp nhiều hơn phần còn lại của mẻ', () => {
    expect(read('backend/src/controllers/wms/productionController.ts')).toContain("'PALLET_EMPTY'")
    expect(read('frontend/src/components/wms/production/TankSheets.tsx')).toContain('data-testid="fill-over-plan"')
  })
  it('trang mẻ dịch: Gắn / Gỡ mẻ BTP nằm trong ⋮, dải chỉ còn nhãn + link', () => {
    const page = read('frontend/src/pages/wms/ProductionBatchDetail.tsx')
    expect(page).toContain("key: 'unlink-parent'")
    expect(page).not.toContain('data-testid="unlink-parent-batch"')
  })
})
