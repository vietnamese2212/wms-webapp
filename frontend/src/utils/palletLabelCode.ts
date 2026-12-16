import { qtyLabel, type MatUnits } from './qtyUnits'
// Dựng chuỗi QR tem pallet khi SINH TEM (trang In tem pallet). MỘT nguồn cho trang In tem và components/shared/palletLabel.tsx
// (trước 16/12 hai nơi mỗi nơi chép một bản). Hàm thuần, không React — test backend (tests/unit/palletLabelCode.test.ts)
// đối chiếu thẳng với parseInboundQR: tem sinh ra phải bóc lại được ĐÚNG từng đoạn.
//
// V1 (`_`): ddmmyy_Mã_ChuKỳ_<Máy|NCC>_Seq_NMSX · V2 (`;`): MãHàng;QA;Mã lô;NSX;HSD;Mẻ;Giờ:Phút
// Mã lô V2: <mã tắt 2 ký tự><yymmdd><Máy 1 CHỮ CÁI><SEQ 3 số> — khớp V2_BATCH_RE của backend/src/utils/qrParser.ts.

export function toDdmmyy(iso: string): string {
  if (!iso || iso.length < 10) return ''
  const [y, m, d] = iso.split('-')
  return `${d}${m}${y.slice(2)}`
}
export function toDisplayDate(iso: string): string {
  if (!iso || iso.length < 10) return iso
  const [y, m, d] = iso.split('-')
  return `${d}/${m}/${y}`
}
export function toYymmdd(iso: string): string {
  if (!iso || iso.length < 10) return ''
  const [y, m, d] = iso.split('-')
  return `${y.slice(2)}${m}${d}`
}

/**
 * Bỏ ký tự phá cấu trúc QR khỏi MỘT đoạn người dùng gõ: `_` (ngăn đoạn V1), `;` (ngăn đoạn V2) và khoảng trắng.
 * `;` phải bỏ: chỉ cần một dấu `;` trong Chu kỳ / Máy / mã hàng là parser coi CẢ mã là tem V2 ⇒ tem V1 in ra không quét được.
 */
export const clean = (s: string) => (s ?? '').trim().replace(/[_;\s]+/g, '')

/**
 * Ô "Máy" của form sinh tem V2: đúng MỘT CHỮ CÁI A–Z. Mã lô cần `<yymmdd><CHỮ><3 số>` — gõ số (vd "1") thì mã lô ra
 * `TA2607051018`, parser không bóc được Máy lẫn STT ⇒ pallet nhập kho mất máy và số pallet.
 */
export const v2MachineChar = (raw: string) => (raw ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 1)

// Chuỗi QR V1 khớp 100% backend parseInboundQR (6 phần ngăn bởi _)
export function buildQR(p: { ddmmyy: string; code: string; cycle: string; machine: string; seq: string; nmsx: string }): string {
  return [p.ddmmyy, clean(p.code), clean(p.cycle), clean(p.machine), p.seq, clean(p.nmsx)].join('_')
}

// Mã lô V2: <mã tắt 2 ký tự><yymmdd><Máy 1 ký tự><SEQ 3 số> — vd TA260705A018
export function buildBatchV2(p: { prefix: string; yymmdd: string; machine: string; seq: string | number }): string {
  const n = typeof p.seq === 'number' ? p.seq : parseInt(String(p.seq), 10)
  const seqStr = Number.isNaN(n) ? String(p.seq) : String(n).padStart(3, '0')
  return `${clean(p.prefix).toUpperCase()}${p.yymmdd}${clean(p.machine).toUpperCase()}${seqStr}`
}

// Chuỗi QR V2 in ra tem GIỮ NGUYÊN như nhà máy: MãHàng;QA;Mã lô;NSX;HSD;Mẻ;Giờ:Phút (7 đoạn).
// QA + Giờ đệm space canh phải width 7 (giống "      1") — KHÔNG trim khi in; chỉ trim khi bóc tách/so khớp (normalizeQR).
export function buildQRv2(p: { code: string; qaOk: boolean; batch: string; nsxDisplay: string; hsdDisplay: string; hour: number; minSec: string }): string {
  const qa = (p.qaOk ? '1' : '0').padStart(7, ' ')
  const hr = String(p.hour).padStart(7, ' ')
  return [clean(p.code), qa, p.batch, p.nsxDisplay, p.hsdDisplay, hr, p.minSec].join(';')
}

/**
 * Dòng "Số lượng" IN TRÊN TEM (user chốt 16/12): theo thùng kèm số lẻ — "40 thùng + 24 hộp", mã cân "1.250 kg (25 bao)". Trước đó tem in
 * số gốc trần ("480") không đơn vị, người ở kho đếm theo thùng nên đọc nhầm. Chưa có số ⇒ "……" để viết tay. Không biết đơn vị của mã
 * (mã đã xoá / chưa tra được) ⇒ in số trần, KHÔNG tự gọi là "thùng" (qtyLabel mặc định thế khi thiếu mã).
 */
export function temQtyText(qty: number | '', units?: MatUnits | null): string {
  if (qty === '') return '……'
  return units?.base_unit ? qtyLabel(Number(qty), units) : Number(qty).toLocaleString('vi-VN', { maximumFractionDigits: 3 })
}
