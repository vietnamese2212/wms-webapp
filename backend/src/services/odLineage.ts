// PHẢ HỆ DO SAP (16/12, rà Gemini SAP-08 / SAP-09) — MỘT cửa đọc "DO nào thay DO nào". `erp_outbound_orders.replaced_by_od` chỉ giữ DO thay
// ĐẦU TIÊN; SAP tách 1 → N thì DO thứ 2..N chỉ có cạnh ở `od_lineage`. Nơi nào tự đọc cột đó là bỏ sót DO tách (C178) ⇒ mọi nơi hỏi qua đây
// (khung nhìn `od_replacement_edges` = cột cũ ∪ cạnh chưa quyết, trừ AFTER_POST). SQL đọc cùng khung nhìn.
import { db } from '../lib/supabase'
import { fetchAllByIdChunks } from '../utils/pagination'

export type OdEdge = { old_od: string; new_od: string }

/** Cạnh cũ → mới theo danh sách DO ở một phía, không trùng cặp, xếp theo (cũ, mới). */
export async function replacementEdges(side: 'old_od' | 'new_od', ods: string[]): Promise<OdEdge[]> {
  const ids = [...new Set(ods)]
  if (!ids.length) return []
  const rows = (await fetchAllByIdChunks(ids, c => db.from('od_replacement_edges').select('old_od, new_od').in(side, c).order('old_od').order('new_od'))) as OdEdge[]
  const seen = new Map<string, OdEdge>()
  for (const r of rows) if (r.old_od && r.new_od) seen.set(`${r.old_od}|${r.new_od}`, r)
  return [...seen.values()]
}
