// Rà Gemini Nhập kho (16/12): "Sửa nhóm" phiếu NCC CŨ (chưa có phiếu chung) gom theo lượt xe vào cổng mà chỉ lọc "nguồn NCC".
// Xe ghép chở hàng hai NCC ⇒ sửa nhóm NCC A kéo cả dòng của NCC B vào form: sửa / huỷ nhầm dòng NCC B, mã thêm mới mang NCC của
// dòng đầu (editGroup[0].ncc_id). Nay nhóm = cùng lượt xe VÀ cùng NCC (sameLegacyNccGroup), ở cả đường hỏi máy chủ lẫn đường dự phòng.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { sameLegacyNccGroup } from '../../../frontend/src/utils/inboundGroup'

describe('Sửa nhóm phiếu NCC cũ — chỉ gom phiếu cùng NCC', () => {
  it('xe ghép hai NCC: phiếu NCC B không vào nhóm của NCC A', () => {
    const a1 = { source_type: 'NCC', ncc_id: 'ncc-A' }
    const a2 = { source_type: 'NCC', ncc_id: 'ncc-A' }
    const b1 = { source_type: 'NCC', ncc_id: 'ncc-B' }
    const sx = { source_type: 'FACTORY', ncc_id: 'ncc-A' }
    const rows = [a1, b1, a2, sx]
    expect(rows.filter(o => sameLegacyNccGroup(o, a1))).toEqual([a1, a2])
    expect(rows.filter(o => sameLegacyNccGroup(o, b1))).toEqual([b1])
  })

  it('phiếu chưa gắn NCC chỉ gom với phiếu cũng chưa gắn NCC (null ≡ thiếu trường)', () => {
    const n1 = { source_type: 'NCC', ncc_id: null }
    const n2 = { source_type: 'NCC' }
    const a = { source_type: 'NCC', ncc_id: 'ncc-A' }
    expect(sameLegacyNccGroup(n2, n1)).toBe(true)
    expect(sameLegacyNccGroup(a, n1)).toBe(false)
    expect(sameLegacyNccGroup(n1, a)).toBe(false)
  })

  it('trang Nhập kho dùng luật này ở CẢ đường hỏi máy chủ theo lượt xe lẫn đường dự phòng trên trang', () => {
    const src = readFileSync(join(__dirname, '..', '..', '..', 'frontend', 'src', 'pages', 'wms', 'Inbound.tsx'), 'utf8')
    const i = src.indexOf('async function openEditNccGroup(')
    const body = src.slice(i, src.indexOf('\n  }\n', i))
    const legacy = body.slice(body.indexOf("order.source_type === 'NCC' && gate"))
    expect(legacy).toMatch(/\.filter\(o => sameLegacyNccGroup\(o, order\)\)/)
    expect(legacy).toMatch(/sortedOrders\.filter\(o => sameLegacyNccGroup\(o, order\) && inboundGroupKey\(o\) === key\)/)
    expect(legacy).not.toMatch(/filter\(o => o\.source_type === 'NCC'\)/)
  })
})
