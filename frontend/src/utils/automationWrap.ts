// AUTOMATION › Máy quấn: cách đọc một lượt quấn trên màn và cách bày ra Excel (30/12).
import type { WrapCycleRow, WrapMat, WrapPassRow, WrapTemRow } from '@/api/automationWrap'
import { WRAP_RESULT, WRAP_ROLE } from './wrapCam'
import { formatDate, formatTimestampDate, formatTimestampTime, utcMs } from './formatters'
import { qtyLabel } from './qtyUnits'

export const WRAP_ROW_RESULT = {
  ok: { ...WRAP_RESULT.ok, tip: 'Một tem, lần đầu qua máy' }, again: { ...WRAP_RESULT.again, tip: 'Tem này đã qua máy trước đó: quấn lại, hoặc in trùng tem' },
  multi: { ...WRAP_RESULT.multi, tip: 'Trên pallet có từ hai tem khác nhau' }, none: { ...WRAP_RESULT.none, tip: 'Camera không đọc được tem nào' }, gap: { label: 'Không theo dõi', tone: 'slate', tip: 'Camera tắt hoặc mất hình trong quãng này' },
} as const

const PARTS = ['mat', 'nsx', 'exp', 'cyc', 'mc', 'seq', 'nm', 'lot'] as const
export type WrapParts = Partial<Pick<WrapTemRow, (typeof PARTS)[number]>>
/** Phần tem hiện lên dòng. Rõ tem của pallet ⇒ lấy tem đó. Chưa rõ ⇒ chỉ hiện phần mà MỌI tem đều giống nhau (vd cùng mã, cùng chu kỳ), không đoán phần còn lại. */
export function wrapPassTem(codes: WrapTemRow[]): { own: WrapTemRow | undefined; shared: WrapParts; rest: WrapTemRow[] } {
  const own = codes.find(c => c.r === 'own')
  if (own) return { own, shared: own, rest: codes.filter(c => c !== own) }
  const same = codes.length > 0 && codes.every(c => c.v) ? PARTS.filter(k => codes[0][k] && codes.every(c => c[k] === codes[0][k])) : []
  return { own: undefined, shared: Object.fromEntries(same.map(k => [k, codes[0][k]])), rest: codes }
}

type Mats = Record<string, WrapMat | null>
const at = (iso: string) => `${formatTimestampDate(iso)} ${formatTimestampTime(iso)}`
const day = (s?: string) => (s ? formatDate(s) : '')
/** Mỗi tem một dòng (lượt nhiều tem thì nhiều dòng cùng số lượt); lượt không mã, quãng không theo dõi vẫn có một dòng. */
export function wrapPassSheet(rows: WrapPassRow[], mats: Mats) {
  return rows.flatMap(r => (r.codes.length ? r.codes : [null]).map(c => ({
    'Kho': r.warehouse_name ?? '', 'Số lượt': r.source_key, 'Giờ vào': at(r.start_at), 'Giờ ra': at(r.end_at), 'Kết quả': WRAP_ROW_RESULT[r.result].label, 'Vai trò tem': c ? WRAP_ROLE[c.r] : '',
    'Mã hàng': c?.mat ?? '', 'Tên hàng': (c?.mat && mats[c.mat]?.short_name) || '', 'NSX': day(c?.nsx), 'HSD': day(c?.exp), 'Chu kỳ': c?.cyc ?? '', 'Máy': c?.mc ?? '', 'Số pallet': c?.seq ?? '', 'Lô': c?.lot ?? '', 'NMSX': c?.nm ?? '',
    'Mã tem': c?.t ?? '', 'Lần đọc': c?.n ?? '', 'Lần trước qua máy': c?.prev ? at(c.prev) : '', 'Trên bàn (giây)': Math.round((utcMs(r.end_at) - utcMs(r.start_at)) / 1000), 'Ghi chú': r.note ?? '',
  })))
}
export function wrapCycleSheets(rows: WrapCycleRow[], mats: Mats) {
  const head = (r: WrapCycleRow) => ({ 'Kho': r.warehouse_name ?? '', 'Chu kỳ': r.cyc, 'Mã hàng': r.mat, 'Tên hàng': mats[r.mat]?.short_name ?? '', 'NSX': day(r.nsx) })
  const qty = (r: WrapCycleRow, pallets: number) => (r.per_pallet === null ? { 'Số hàng (đơn vị gốc)': '', 'Đơn vị gốc': '', 'Số hàng': 'chưa có quy cách' }
    : { 'Số hàng (đơn vị gốc)': pallets * r.per_pallet, 'Đơn vị gốc': mats[r.mat]?.base_unit ?? '', 'Số hàng': qtyLabel(pallets * r.per_pallet, mats[r.mat]) })
  return {
    cycles: rows.map(r => ({ ...head(r), 'Pallet': r.pallets, ...qty(r, r.pallets), 'Nhảy số': r.missing, 'Chưa rõ tem': r.unsure, 'Pallet đầu': at(r.first_at), 'Pallet cuối': at(r.last_at) })),
    machines: rows.flatMap(r => r.machines.map(m => ({ ...head(r), 'Máy': m.mc, 'Pallet': m.pallets, ...qty(r, m.pallets), 'Từ số': m.lo ?? '', 'Đến số': m.hi ?? '', 'Nhảy số': m.missing,
      'Các số chưa thấy': (m.miss ?? []).join(', ') + (m.missing > (m.miss?.length ?? 0) ? '…' : ''), 'Chưa rõ tem': m.unsure, 'Pallet đầu': at(m.first_at), 'Pallet cuối': at(m.last_at) }))),
  }
}
