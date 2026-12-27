import { parseVnNumber } from './vnNumber'
import { numberCellProblem } from './excelCellRules'

/**
 * DÁN TỪ EXCEL vào bảng dòng hàng — khối ô → lưới dòng × cột (cột cách bằng TAB, dòng cách bằng xuống dòng, bỏ dòng trống).
 * Trả `null` khi chỉ là MỘT ô đơn (không tab, không xuống dòng) — để trình duyệt tự dán như gõ tay.
 * Excel chép một ô vẫn kèm "\r\n" ở cuối ⇒ xét xuống dòng trên chuỗi đã trim.
 */
export function pasteGrid(text: string): string[][] | null {
  const t = text.replace(/\r/g, '')
  if (!t.includes('\t') && !t.trim().includes('\n')) return null
  return t.split('\n').filter(l => l.trim() !== '').map(l => l.split('\t').map(c => c.trim()))
}

/** Cột đang dán: `whole` = đếm nguyên (thùng, đồng) nên "1,900" ở đó chỉ có thể là 1900 · `decimal` = số lẻ nhỏ (pallet một xe). */
export type PasteKind = { whole?: boolean; decimal?: boolean }
const US_GROUPED = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/

/** MỘT ô số dán từ Excel, đọc kiểu Việt Nam (`1.234` = 1234 · `12,5` = 12,5). Ô không rõ (C209) hoặc âm ⇒ `n: null` + câu báo, không đoán. */
export function pasteCell(s: string | undefined, kind: PasteKind = {}): { n: number | null; problem: string | null } {
  const t = (s ?? '').trim(), tight = t.replace(/\s/g, '')
  const grouped = !!kind.whole && US_GROUPED.test(tight)
  const problem = grouped ? null : numberCellProblem(t, kind.decimal)
  const n = grouped ? Number(tight.replace(/,/g, '')) : problem ? null : parseVnNumber(t) ?? parseVnNumber(/^-?[\d.,]*\d/.exec(tight)?.[0])
  return n != null && n < 0 ? { n: null, problem: `"${t}" là số âm` } : { n, problem }
}

/** Ô số dán → số ≥ 0; ô trống hoặc không đọc được → 0 (kèm `pasteProblems` để người dán biết ô nào bị bỏ trống). */
export const pasteNum = (s: string | undefined, kind?: PasteKind): number => pasteCell(s, kind).n ?? 0

/** Câu báo cho khối vừa dán: những ô số để trống vì không đọc được. '' = ổn. `cols(i)` = các cột số của dòng dán thứ i. */
export function pasteProblems(rows: string[][], cols: (i: number) => [col: number, label: string, kind?: PasteKind][]): string {
  const bad = rows.flatMap((r, i) => cols(i).flatMap(([c, label, kind]) => { const p = pasteCell(r[c], kind).problem; return p ? [`dòng ${i + 1}, ${label}: ${p}`] : [] }))
  return bad.length ? `Để trống ${bad.length} ô dán không đọc được — ${bad.slice(0, 3).join(' · ')}${bad.length > 3 ? ' · …' : ''}` : ''
}
