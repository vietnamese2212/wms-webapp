// Đối chiếu ba bên theo mã tem: máy quấn thấy gì, Sổ đóng gói ghi gì, Nhập kho nhận gì. Hàm thuần, test: backend/tests/unit/wrapCompare.test.ts.
// Máy và app chỉ BÀY RA chỗ lệch, người xem báo cáo mới kết luận (user chốt 29/12).
import { normalizeQR } from './qr'
import { wrapTems, type WrapGap, type WrapPass, type WrapRow } from './wrapCam'

export interface BookHit { code: string; packing_at: string | null; packing_open: boolean; inbound_at: string | null }
export type CompareKind = 'ok' | 'no_inbound' | 'no_packing' | 'machine_only' | 'not_seen'
export interface CompareRow { code: string; kind: CompareKind; wrapped: number | null; times: number; pass: WrapPass | null; packing: number | null; packingOpen: boolean; inbound: number | null; note: string }
/** Thứ tự hiện: chỗ lệch lên trước, khớp xuống dưới. */
export const COMPARE_KIND = {
  not_seen: { label: 'Máy không thấy', tone: 'red' }, machine_only: { label: 'Chưa có ở hai sổ', tone: 'red' }, no_packing: { label: 'Chưa ghi đóng gói', tone: 'amber' },
  no_inbound: { label: 'Chưa nhập kho', tone: 'amber' }, ok: { label: 'Khớp cả ba', tone: 'green' },
} as const
const ORDER = Object.keys(COMPARE_KIND) as CompareKind[]
const HALF_HOUR = 30 * 60_000

/** Các mã máy đọc được, đưa đi tra sổ. Tem khác còn dính trên pallet không phải là một pallet nên không tra. */
export const palletCodes = (rows: WrapRow[]): string[] => [...new Set(rows.flatMap(r => r.type === 'pass' ? wrapTems(r).filter(c => c.role !== 'other').map(c => normalizeQR(c.text)) : []))]

/**
 * @param day   sổ máy quấn của ngày đang xem
 * @param near  sổ máy quấn ngày trước, ngày đang xem, ngày sau: pallet đóng gói 23:50 mà quấn 00:10 thì không phải "máy không thấy"
 * @param books kết quả tra hai sổ
 */
export function compareBooks(day: WrapRow[], near: WrapRow[], books: BookHit[]): CompareRow[] {
  const book = new Map(books.map(b => [b.code, b])), at = (v: string | null | undefined) => (v ? Date.parse(v) : null)
  const seen = new Set(near.flatMap(r => r.type === 'pass' ? r.codes.map(c => normalizeQR(c.text)) : []))
  const out = new Map<string, CompareRow>()
  for (const r of day) if (r.type === 'pass') for (const c of wrapTems(r)) {
    if (c.role === 'other') continue
    const code = normalizeQR(c.text), old = out.get(code)
    if (old) { old.times++; if (r.start < (old.wrapped ?? Infinity)) { old.wrapped = r.start; old.pass = r } continue }
    const b = book.get(code), packing = at(b?.packing_at), inbound = at(b?.inbound_at)
    out.set(code, { code, wrapped: r.start, times: 1, pass: r, packing, packingOpen: !!b?.packing_open, inbound, note: c.role === 'unsure' ? 'Pallet có nhiều tem, chưa rõ tem nào đúng' : '',
      kind: packing && inbound ? 'ok' : packing ? 'no_inbound' : inbound ? 'no_packing' : 'machine_only' })
  }
  const gaps = near.filter((r): r is WrapGap => r.type === 'gap'), first = Math.min(...near.map(r => (r.type === 'gap' ? r.from : r.start)))
  for (const b of books) {
    if (seen.has(b.code) || out.has(b.code) || (!b.packing_at && !b.inbound_at)) continue
    const packing = at(b.packing_at), inbound = at(b.inbound_at), from = packing ?? inbound! - HALF_HOUR, to = Math.max(from, inbound ?? packing! + HALF_HOUR)
    const blind = from < first || gaps.some(g => g.from <= to && g.to >= from)          // quãng pallet có thể lên bàn dính lúc máy không theo dõi
    out.set(b.code, { code: b.code, kind: 'not_seen', wrapped: null, times: 0, pass: null, packing, packingOpen: b.packing_open, inbound, note: blind ? 'Có lúc máy không theo dõi' : '' })
  }
  const when = (r: CompareRow) => r.wrapped ?? r.packing ?? r.inbound ?? 0
  return [...out.values()].map(r => (r.times > 1 ? { ...r, note: [`Quấn ${r.times} lần`, r.note].filter(Boolean).join(' · ') } : r)).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || when(b) - when(a))
}
export function compareTotals(rows: CompareRow[]): Record<CompareKind, number> {
  const t = { ok: 0, no_inbound: 0, no_packing: 0, machine_only: 0, not_seen: 0 }
  for (const r of rows) t[r.kind]++
  return t
}
