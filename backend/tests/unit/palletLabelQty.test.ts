// User chốt 16/12: (1) tem pallet in số lượng theo THÙNG kèm số lẻ, có đơn vị (trước in số gốc trần "480"); (2) ô chọn mã khi sinh tem
// bỏ bán thành phẩm và mã phi hàng hoá.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'
import { fakeDb, fakeReqRes } from '../helpers/fakeDb'
import { temQtyText } from '../../../frontend/src/utils/palletLabelCode'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))
const FE = (f: string) => readFileSync(path.resolve(__dirname, '../../../frontend/src', f), 'utf8')
const BOX = { base_unit: 'HOP', entry_unit: 'CAR', units_per_carton: 48 }

describe('số lượng in trên tem', () => {
  it('mã có thùng ⇒ thùng + lẻ', () => {
    expect(temQtyText(1920, BOX)).toMatch(/^40 \S+$/)
    expect(temQtyText(1944, BOX)).toMatch(/^40 \S+ \+ 24 \S+$/)
  })
  it('mã cân có đơn vị; chưa có số ⇒ chấm để viết tay; không rõ mã ⇒ số trần, không gọi là thùng', () => {
    expect(temQtyText(1250.5, { base_unit: 'KG', entry_unit: null, units_per_carton: null })).toMatch(/^1\.250,5 \S+/)
    expect(temQtyText('', BOX)).toBe('……')
    expect(temQtyText(480, null)).toBe('480')
  })
  it('một mẫu tem duy nhất cho mọi cửa in, in số lượng qua temQtyText', () => {
    expect(FE('components/shared/palletLabel.tsx')).toMatch(/Số lượng<\/span>: \{temQtyText\(d\.qty, d\.units\)\}/)
    // 27/12: trang In tem từng giữ bản chép riêng của mẫu tem và CSS in ⇒ sửa một bên, bên kia in khác
    for (const f of ['pages/wms/PalletLabels.tsx', 'pages/wms/PalletOps.tsx', 'pages/wms/InboundUploadDetail.tsx']) {
      expect(FE(f), f).toContain("from '@/components/shared/palletLabel'")
      expect(FE(f), f).not.toMatch(/function PalletLabel\b|className="pl-label/)
    }
  })
})

describe('ô chọn mã khi sinh tem', () => {
  it('goods_only=1 bỏ bán thành phẩm và mã phi hàng hoá; ô chọn mã gửi cờ này', async () => {
    const m = (id: string, x: object) => ({ id, material_code: id, is_active: true, is_non_stock: false, is_semi_finished: false, ...x })
    h.db = fakeDb({ Material: [m('HANG', {}), m('BTP', { is_semi_finished: true }), m('PHI', { is_non_stock: true }), m('CU', { is_non_stock: null })] })
    const { listMaterials } = await import('../../src/controllers/masterdata/materialController')
    const run = async (q: object) => { const { req, res } = fakeReqRes({ query: { limit: '50', ...q }, user: { warehouse_scope: 'NATIONAL' } }); await listMaterials(req, res); return ((res.body as { data: { id: string }[] }).data).map(x => x.id).sort() }
    expect(await run({ goods_only: '1' })).toEqual(['CU', 'HANG'])
    expect(await run({})).toHaveLength(4)
    expect(FE('pages/wms/PalletLabels.tsx')).toMatch(/function MatPicker[\s\S]{0,900}goods_only: 1/)
  })
})
