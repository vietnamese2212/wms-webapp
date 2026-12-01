// 1/12 — trang Định mức gom theo MÃ: mã chưa có công thức cũng phải hiện (trước đây trang chỉ liệt kê công thức ⇒ mã chưa khai "vô hình").
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'
import { recipeCoverage, filterCoverage, type CovSource, type CovRecipe } from '../../../frontend/src/utils/recipeCoverage'

const D = (id: string, code: string, is_active = true) => ({ id, material_code: code, short_name: `dịch ${code}`, base_unit: 'KG', is_active })
const B = (id: string, code: string, dich: ReturnType<typeof D>[] = [], is_active = true): CovSource => ({ material_id: id, material_code: code, short_name: `tên ${code}`, base_unit: 'KG', is_active, dich_codes: dich })
const R = (id: string, material_id: string, name: string, o: Partial<CovRecipe> = {}): CovRecipe => ({ id, material_id, name, is_active: true, is_default: false, ...o })

const btps = [B('b2', '4100002', [D('d2', '4100002.2'), D('d1', '4100002.1'), D('d10', '4100002.10')]), B('b1', '4100001'), B('b3', '4100003', [], false)]
const recipes = [R('r1', 'b2', 'Mùa hè'), R('r2', 'b2', 'Chuẩn', { is_default: true }), R('r3', 'b2', 'Cũ', { is_active: false }), R('r4', 'd1', 'Dịch chuẩn', { is_default: true }),
  R('r5', 'b1', 'Đã ngừng', { is_active: false }), R('r6', 'x9', 'Mã lạ', { material: { material_code: 'ZZ9', short_name: 'mã không còn là BTP' } })]

describe('recipeCoverage — gom công thức theo mã BTP / mã dịch', () => {
  const g = recipeCoverage(btps, recipes)
  it('mã BTP theo thứ tự mã, mã dịch đứng ngay dưới mã cha (.1, .2, .10), mã lạ có công thức đứng cuối', () =>
    expect(g.map(x => x.code.code)).toEqual(['4100001', '4100002', '4100002.1', '4100002.2', '4100002.10', 'ZZ9']))
  it('mã ngừng dùng mà không có công thức thì không hiện', () => expect(g.some(x => x.code.id === 'b3')).toBe(false))
  it('công thức trong một mã: đang dùng trước, mặc định trước, rồi theo tên', () =>
    expect(g.find(x => x.code.id === 'b2')!.recipes.map(r => r.name)).toEqual(['Chuẩn', 'Mùa hè', 'Cũ']))
  it('"chưa có công thức" = không có công thức ĐANG DÙNG (chỉ có công thức đã ngừng vẫn là chưa có)', () => {
    expect(g.filter(x => x.missing).map(x => x.code.code)).toEqual(['4100001', '4100002.2', '4100002.10'])
    expect(g.find(x => x.code.id === 'b2')!.activeCount).toBe(2)
  })
  it('mã dịch mang mã BTP cha', () => expect(g.find(x => x.code.id === 'd1')!.code).toMatchObject({ kind: 'DICH', parentCode: '4100002' }))
  it('lọc "chưa có" / "đã có" / tìm theo mã, tên mã, tên công thức', () => {
    expect(filterCoverage(g, 'missing', '').map(x => x.code.code)).toEqual(['4100001', '4100002.2', '4100002.10'])
    expect(filterCoverage(g, 'has', '').map(x => x.code.code)).toEqual(['4100002', '4100002.1', 'ZZ9'])
    expect(filterCoverage(g, 'all', '4100002.1').map(x => x.code.code)).toEqual(['4100002.1', '4100002.10'])
    const byName = filterCoverage(g, 'all', 'mùa hè')
    expect(byName.map(x => x.code.code)).toEqual(['4100002']); expect(byName[0].hitRecipe).toBe(true)
  })
  it('trang Định mức dựng bảng từ hàm này và có chip lọc mã chưa có công thức', () => {
    const src = readFileSync(path.join(__dirname, '../../../frontend/src/pages/wms/ProductionRecipes.tsx'), 'utf8')
    expect(src).toMatch(/recipeCoverage\(/); expect(src).toMatch(/data-testid="recipe-filter"/); expect(src).toMatch(/data-testid="recipe-missing"/)
  })
})
