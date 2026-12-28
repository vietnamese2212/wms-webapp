// BẢN NHÁP của tab Vận hành, Cài đặt MES (28/12). Bảy ô, mỗi ô giữ bằng CHỮ để một luật chạy cho mọi kiểu ô:
//   bản CHUNG — ô luôn có giá trị; riêng hai mục tiêu trống = mặc định gốc (0,5 % / 95 %).
//   bản của KHO — trống = THEO CHUNG, có chữ = kho khai riêng ô đó (kể cả khi trùng số đang có ở Chung: sau này Chung đổi, kho vẫn giữ).
// Test: backend/tests/unit/mesSettingsDraft.test.ts.
import type { MesSettingKey, MesSettings, ProductionSettings } from '@/api/productionHooks'
import { parseVnNumber, vnNumberInput } from './vnNumber'

export const MES_KEYS = ['production_qa_gate', 'mes_flow_gate', 'mes_norm_mode', 'mes_closed_hide_hours', 'mes_block_reverse_closed', 'mes_dev_target_pct', 'mes_pass_target_pct'] as const satisfies readonly MesSettingKey[]
export type MesDraft = Record<MesSettingKey, string>
type Value = MesSettings[MesSettingKey]

/** giá trị ⇒ chữ trong ô: bật / tắt là 'on' / 'off', số theo cách gõ Việt Nam, trống là '' */
export function mesText(v: Value): string {
  return v == null ? '' : typeof v === 'boolean' ? (v ? 'on' : 'off') : typeof v === 'number' ? vnNumberInput(v) : v
}
const BOOLS: readonly MesSettingKey[] = ['mes_flow_gate', 'mes_block_reverse_closed']
const NUMS: readonly MesSettingKey[] = ['mes_closed_hide_hours', 'mes_dev_target_pct', 'mes_pass_target_pct']
const valueOf = (k: MesSettingKey, s: string): Value => (s.trim() === '' ? null : BOOLS.includes(k) ? s === 'on' : NUMS.includes(k) ? parseVnNumber(s) : s)

/** Bản nháp lúc mở: của kho thì chỉ điền ô kho KHAI RIÊNG, ô theo Chung để trống */
export function mesDraftOf(s: ProductionSettings | null): MesDraft {
  return Object.fromEntries(MES_KEYS.map(k => [k, !s || (s.warehouse_id && !s.own.includes(k)) ? '' : mesText(s[k])])) as MesDraft
}

/** Phần khác so với máy chủ: `set` = ô ghi giá trị mới · `inherit` = ô kho bỏ khai riêng, về theo Chung */
export function mesDraftChanges(s: ProductionSettings, d: MesDraft): { set: Partial<MesSettings>; inherit: MesSettingKey[] } {
  const was = mesDraftOf(s)
  const changed = MES_KEYS.filter(k => valueOf(k, d[k]) !== valueOf(k, was[k]))
  const back = (k: MesSettingKey) => !!s.warehouse_id && d[k].trim() === ''
  return { set: Object.fromEntries(changed.filter(k => !back(k)).map(k => [k, valueOf(k, d[k])])) as Partial<MesSettings>, inherit: changed.filter(back) }
}
