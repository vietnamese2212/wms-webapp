/**
 * LUẬT ĐỌC MỘT Ô EXCEL — một nguồn cho MỌI cửa nạp file (27/12, C209). MIRROR: hai bản backend/src/utils ⇄ frontend/src/utils
 * phải giống hệt (tests/mirror/excelCellRules.mirror.test.ts).
 *
 * Lỗi cần chặn: ô gõ sai kiểu mà bộ đọc vẫn ra một giá trị HỢP LỆ KHÁC, ghi êm vào sổ:
 *   "1,900" (chữ, kiểu Mỹ) → 1,9 · "1,900.50" → 1,9005 · ô ngày chỉ gõ 2026 → 18/07/1905 · "07/12/26" → 12/07/2026 (đọc kiểu Mỹ).
 * Gặp ô như vậy thì báo đúng dòng và chỉ cách gõ lại, không đoán.
 *
 * Ô SỐ THẬT của Excel (kiểu number) luôn rõ ràng — luật số chỉ xét ô dạng CHỮ.
 */
import { parseVnNumber, vnNumberInput } from './vnNumber'

/** Số thứ tự ngày của Excel ứng với 01/01/2000 … 31/12/2099. Ngoài khoảng này là gõ nhầm (2026 = một ngày năm 1905). */
const SERIAL_MIN = 36526, SERIAL_MAX = 73050

/** Ô ngày → 'YYYY-MM-DD'. Nhận: ô ngày Excel, d/m/yyyy · d-m-yyyy · d.m.yyyy, yyyy-m-d (có giờ phía sau cũng được). Năm phải 2000–2099,
 *  ngày phải có trên lịch. Dạng khác (thiếu năm, năm hai số, chỉ có năm) ⇒ null, không đoán. */
export function parseExcelDate(v: unknown): string | null {
  if (v == null || typeof v === 'boolean') return null
  const s = String(v).trim()
  if (typeof v === 'number' || /^\d{5}(\.\d+)?$/.test(s)) {
    const n = Math.floor(Number(s))
    return n >= SERIAL_MIN && n <= SERIAL_MAX ? new Date(Date.UTC(1899, 11, 30) + n * 86_400_000).toISOString().slice(0, 10) : null
  }
  const dmy = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:\s+\d{1,2}:\d{2}.*)?$/.exec(s)
  const ymd = dmy ? null : /^(\d{4})[./-](\d{1,2})[./-](\d{1,2})(?:[T\s]+\d{1,2}:\d{2}.*)?$/.exec(s)
  if (!dmy && !ymd) return null
  const [y, m, d] = dmy ? [Number(dmy[3]), Number(dmy[2]), Number(dmy[1])] : [Number(ymd![1]), Number(ymd![2]), Number(ymd![3])]
  if (y < 2000 || y > 2099) return null
  const t = new Date(Date.UTC(y, m - 1, d))
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null
}

const quote = (v: unknown) => `"${String(v).trim().slice(0, 30)}"`

/** Ô NGÀY có chữ mà không đọc ra ngày ⇒ câu giải thích; trống (kể cả 00.00.0000 của SAP) hoặc đọc được ⇒ null. */
export function dayCellProblem(v: unknown): string | null {
  const s = String(v ?? '').trim()
  if (!s || /^0{1,2}[./-]0{1,2}[./-]0{4}$/.test(s) || parseExcelDate(v)) return null
  return `${quote(v)} không phải một ngày — ghi đủ ngày, tháng, năm (vd 07/12/2026)`
}

const CLEAR_NUMBER = [
  /^-?\d+[.,]?$/,                          // 1900
  /^-?\d{1,3}(\.\d{3})+(,\d+)?$/,          // 1.900 · 1.234.567,5
  /^-?\d{1,3}(,\d{3}){2,}$/,               // 1,234,567 — hai dấu phẩy trở lên chỉ có thể là ngăn nghìn
  /^-?\d*[.,]\d+$/,                        // 1,9 · 12.5
]

/** Ô SỐ dạng chữ mà đọc kiểu nào cũng ra một số, hoặc không ra số ⇒ câu giải thích; rõ ràng, trống, ô số thật ⇒ null.
 *  `decimal` = cột vốn là số lẻ nhỏ (tấn / pallet một xe, %): "19,112" ở đó chỉ có thể là mười chín phẩy. */
export function numberCellProblem(v: unknown, decimal = false): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  if (!t || /^[-–—]$/.test(t)) return null                                   // gạch ngang trong bảng kế toán = không có
  const m = /^(-?[\d.,]*\d[.,]?)(?:[^\d.,].*)?$/.exec(t.replace(/\s/g, ''))    // "12 thùng" ⇒ xét phần số
  if (!m || (!/\d/.test(m[1])) || (parseVnNumber(t) == null && parseVnNumber(m[1]) == null)) return `${quote(v)} không phải số`
  const n = m[1]
  const one = /^(-?[1-9]\d{0,2}),(\d{3})$/.exec(n)
  if (one && !decimal) {
    const lead = one[2].replace(/0+$/, '')
    const le = lead.length === 3 ? `${one[1]},${one[2]}0` : lead ? `${one[1]},${lead}` : one[1]
    return `${quote(v)} không rõ là hàng nghìn hay số lẻ — gõ ${one[1]}${one[2]} hoặc ${le}`
  }
  if (CLEAR_NUMBER.some(re => re.test(n))) return null
  const us = /^(-?\d{1,3}(?:,\d{3})+)\.(\d+)$/.exec(n)
  return `${quote(v)} không rõ dấu nào là số lẻ — gõ ${us ? vnNumberInput(Number(us[0].replace(/,/g, ''))) : 'liền số, dấu phẩy cho phần lẻ (vd 1900,5)'}`
}

/** Kiểu của cột trong file nạp: `num` số · `dec` số lẻ nhỏ (xem numberCellProblem) · `day` ngày. */
export type CellKind = 'num' | 'dec' | 'day'
export const cellProblem = (kind: CellKind, v: unknown): string | null => (kind === 'day' ? dayCellProblem(v) : numberCellProblem(v, kind === 'dec'))

/** Mọi ô sai kiểu của MỘT dòng ⇒ câu lỗi theo cột. `cols`: [tên cột hiện cho người nạp, kiểu, giá trị]. */
export const rowCellProblems = (cols: [label: string, kind: CellKind, value: unknown][]): string[] =>
  cols.flatMap(([label, kind, value]) => { const p = cellProblem(kind, value); return p ? [`cột "${label}": ${p}`] : [] })
