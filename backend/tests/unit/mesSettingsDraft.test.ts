// BẢN NHÁP CÀI ĐẶT MES HAI TẦNG (28/12, user: "Chung trước, rồi mới tới kho"). Mỗi dòng: tình huống → phần gửi lên máy chủ.
import { describe, it, expect } from 'vitest'
import { MES_KEYS, mesDraftOf, mesDraftChanges, type MesDraft } from '../../../frontend/src/utils/mesSettingsDraft'
import type { ProductionSettings } from '../../../frontend/src/api/productionHooks'
import { zSettingsPut } from '../../src/controllers/wms/productionController'

const CHUNG = { production_qa_gate: 'WARN', mes_flow_gate: true, mes_norm_mode: 'QA_QTY' as const, mes_closed_hide_hours: 12, mes_block_reverse_closed: false, mes_dev_target_pct: null, mes_pass_target_pct: 95 }
const shared: ProductionSettings = { ...CHUNG, warehouse_id: null, own: [], common: null, types: [], hold_hours: [] }
const kho = (own: ProductionSettings['own'], v: Partial<typeof CHUNG> = {}): ProductionSettings => ({ ...CHUNG, ...v, warehouse_id: 'k1', own, common: CHUNG, types: [], hold_hours: [] })
const edit = (s: ProductionSettings, p: Partial<MesDraft>) => mesDraftChanges(s, { ...mesDraftOf(s), ...p })
const NONE = { set: {}, inherit: [] }

describe('bản Chung', () => {
  it('mở ra điền đủ giá trị; chưa sửa gì ⇒ không có gì để lưu', () => {
    expect(mesDraftOf(shared)).toEqual({ production_qa_gate: 'WARN', mes_flow_gate: 'on', mes_norm_mode: 'QA_QTY', mes_closed_hide_hours: '12', mes_block_reverse_closed: 'off', mes_dev_target_pct: '', mes_pass_target_pct: '95' })
    expect(edit(shared, {})).toEqual(NONE)
  })
  it('đổi ô nào gửi đúng ô đó; mục tiêu xóa trống ⇒ về mặc định gốc, không phải "theo chung"', () => {
    expect(edit(shared, { mes_flow_gate: 'off', mes_dev_target_pct: '0,75' })).toEqual({ set: { mes_flow_gate: false, mes_dev_target_pct: 0.75 }, inherit: [] })
    expect(edit(shared, { mes_pass_target_pct: '' })).toEqual({ set: { mes_pass_target_pct: null }, inherit: [] })
  })
  it('gõ lại đúng số cũ theo cách khác ⇒ không tính là đổi', () => expect(edit(shared, { mes_pass_target_pct: '95,0', mes_closed_hide_hours: '012' })).toEqual(NONE))
})

describe('bản của kho', () => {
  it('ô theo Chung để TRỐNG, chỉ ô khai riêng có giá trị', () => {
    const d = mesDraftOf(kho(['mes_closed_hide_hours'], { mes_closed_hide_hours: 3 }))
    expect(d.mes_closed_hide_hours).toBe('3')
    expect(MES_KEYS.filter(k => d[k] !== '')).toEqual(['mes_closed_hide_hours'])
  })
  it('khai riêng một ô ⇒ gửi đúng ô đó, kể cả khi trùng giá trị đang có ở Chung', () => {
    expect(edit(kho([]), { mes_norm_mode: 'FULL' })).toEqual({ set: { mes_norm_mode: 'FULL' }, inherit: [] })
    expect(edit(kho([]), { mes_flow_gate: 'on' })).toEqual({ set: { mes_flow_gate: true }, inherit: [] })
  })
  it('trả ô về theo Chung ⇒ nằm ở inherit, không gửi giá trị', () =>
    expect(edit(kho(['mes_flow_gate', 'mes_dev_target_pct'], { mes_flow_gate: false, mes_dev_target_pct: 1 }), { mes_flow_gate: '', mes_dev_target_pct: '' })).toEqual({ set: {}, inherit: ['mes_flow_gate', 'mes_dev_target_pct'] }))
  it('Chung đổi trong lúc kho theo Chung ⇒ kho không có gì để lưu', () => expect(edit(kho([], { mes_closed_hide_hours: 6 }), {})).toEqual(NONE))
})

it('máy chủ nhận đúng bộ ô của bản nháp', () => {
  expect(zSettingsPut.safeParse({ warehouse_id: null, ...CHUNG }).success).toBe(true)
  for (const k of MES_KEYS) expect(zSettingsPut.safeParse({ warehouse_id: 'k1', inherit: [k] }).success, k).toBe(true)
  expect(zSettingsPut.safeParse({ warehouse_id: 'k1', inherit: ['la'] }).success).toBe(false)
})
