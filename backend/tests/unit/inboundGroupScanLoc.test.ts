// Rà Gemini Nhập kho (16/12): "Quét cả nhóm" (phiếu chung nhiều mã) lọc ô chọn vị trí theo loại kho của DÒNG ĐẦU nhóm cho mọi mã.
// Nhóm nạp Excel mang loại kho theo TỪNG mã (máy chủ ghi warehouse_type = loại của mã) ⇒ tem mã bao bì (PK01) chỉ thấy vị trí
// nguyên liệu (RM01), chọn vào thì máy chủ trả 422 LOCATION_CATEGORY_MISMATCH. Nay hỏi theo phiếu ĐANG quét (scanLocParams).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { scanLocParams } from '../../../frontend/src/utils/inboundScan'

const sheet = readFileSync(join(__dirname, '..', '..', '..', 'frontend', 'src', 'components', 'wms', 'InboundScanSheet.tsx'), 'utf8')
const groupBody = (() => {
  const i = sheet.indexOf('export function InboundGroupScanSheet(')
  return sheet.slice(i, sheet.indexOf('\nexport ', i + 10))
})()

describe('Quét cả nhóm — ô chọn vị trí theo phiếu đang quét', () => {
  it('loại kho lấy từ chính phiếu (cột máy chủ dùng để chặn vị trí khác loại)', () => {
    const rm = { warehouse_id: 'W1', warehouse_type: 'RM01', material_id: 'm-rm' }
    const pk = { warehouse_id: 'W1', warehouse_type: 'PK01', material_id: 'm-pk' }
    expect(scanLocParams(rm, '', 300)).toMatchObject({ warehouse_id: 'W1', category: 'RM01', limit: 300 })
    expect(scanLocParams(pk, 'A1', 300)).toMatchObject({ warehouse_id: 'W1', category: 'PK01', search: 'A1' })
    // máy chủ không chặn loại khi phiếu chưa mang loại kho ⇒ không lọc loại (không giấu vị trí máy chủ nhận)
    expect(scanLocParams({ warehouse_id: 'W1', warehouse_type: null }, '', 300)).not.toHaveProperty('category')
    expect(scanLocParams(undefined, '', 300)).toBeUndefined()
    expect(scanLocParams({ warehouse_id: null, warehouse_type: 'RM01' }, '', 300)).toBeUndefined()
  })

  it('màn quét một phiếu gửi kèm mã (★ "đang để dở cùng mã"); lớp bọc nhóm không gửi (khỏi hỏi lại mỗi lần đổi mã)', () => {
    const o = { warehouse_id: 'W1', warehouse_type: 'RM01', material_id: 'm1' }
    expect(scanLocParams(o, '', 300, true)).toMatchObject({ material_id: 'm1' })
    expect(scanLocParams(o, '', 300)).not.toHaveProperty('material_id')
  })

  it('InboundGroupScanSheet hỏi vị trí theo cur.order, không theo dòng đầu nhóm', () => {
    expect(groupBody).toMatch(/useLocationsReal\(scanLocParams\(cur\.order,/)
    expect(groupBody).not.toMatch(/first\.warehouse_type/)
  })
})
