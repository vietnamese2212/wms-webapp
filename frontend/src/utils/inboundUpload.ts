// NHẬP UPLOAD (27/12) — nhãn, màu, câu chữ dùng chung cho danh sách lô và trang chi tiết lô. Hàm thuần (test: backend/tests/unit/inboundUploadText.test.ts).
import { qtyCode } from './unitCode'
import type { MatUnits } from './qtyUnits'

export const UPLOAD_STATUS = {
  DRAFT:     { label: 'Nháp',          tone: 'slate', row: 'pending' },
  LABELED:   { label: 'Đã tạo tem',    tone: 'sky',   row: 'inProgress' },
  PARTIAL:   { label: 'Nhập một phần', tone: 'amber', row: 'inProgress' },
  RECEIVED:  { label: 'Đã nhập kho',   tone: 'blue',  row: 'completed' },
  CANCELLED: { label: 'Đã hủy',        tone: 'red',   row: 'cancelled' },
} as const

/** Cách chia một dòng: "2 × 1.200 KG · 1 × 380 KG" — pallet liền nhau cùng số thì gộp. */
export function splitText(qtys: readonly number[], mat?: MatUnits | null): string {
  const runs: { q: number; n: number }[] = []
  for (const q of qtys) { const last = runs[runs.length - 1]; if (last && last.q === q) last.n++; else runs.push({ q, n: 1 }) }
  return runs.map(r => `${r.n} × ${qtyCode(r.q, mat)}`).join(' · ')
}

/** Vì sao nghi dòng này đã nhập trước đó. Rỗng = không nghi. */
export function dupReasons(c: { lots: string[] | null; stock_pallets: number }): string[] {
  return [
    ...(c.lots?.length ? [`đã có ở lô ${c.lots.join(', ')} (cùng phiếu xuất)`] : []),
    ...(c.stock_pallets > 0 ? [`${c.stock_pallets} pallet cùng NSX, lot, NCC đang có trong kho nhận`] : []),
  ]
}
