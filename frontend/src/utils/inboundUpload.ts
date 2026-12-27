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

// Trạng thái IN TEM đứng cạnh trạng thái nhập: hai việc rời nhau, nhập xong vẫn có thể chưa in tem nào (user 27/12)
export const PRINT_STATUS = {
  NONE:    { label: 'Chưa in', tone: 'slate' },
  PARTIAL: { label: 'In dở',   tone: 'amber' },
  DONE:    { label: 'In xong', tone: 'green' },
} as const
export type PrintStatus = keyof typeof PRINT_STATUS

/** Trạng thái in của một nhóm tem (cùng luật với cột print_status của view inbound_upload_batch_v). Không có tem ⇒ null. */
export const printStatusOf = (printed: number, total: number): PrintStatus | null => (total <= 0 ? null : printed <= 0 ? 'NONE' : printed < total ? 'PARTIAL' : 'DONE')

/** Nhãn in. Hàng đã vào tồn mà còn tem chưa in ⇒ đỏ: pallet nằm trong kho không có tem để quét. */
export function printBadge(s: PrintStatus | null, received: number): { label: string; tone: 'slate' | 'amber' | 'green' | 'red'; title: string } | null {
  if (!s) return null
  const late = s !== 'DONE' && received > 0
  return { label: PRINT_STATUS[s].label, tone: late ? 'red' : PRINT_STATUS[s].tone, title: s === 'DONE' ? 'Mọi tem đã in ít nhất một lần' : late ? 'Hàng đã vào tồn kho mà còn tem chưa in' : s === 'NONE' ? 'Chưa in tem nào' : 'Còn tem chưa in lần nào' }
}

/** Màu dòng của lô: nhập xong mà chưa in hết tem thì CHƯA gạch ngang — vẫn còn việc phải làm. */
export const uploadRowKey = (status: keyof typeof UPLOAD_STATUS, print: PrintStatus | null) =>
  (status === 'RECEIVED' && print !== 'DONE' ? 'full' : UPLOAD_STATUS[status].row)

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
