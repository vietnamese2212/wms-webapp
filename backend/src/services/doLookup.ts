// Tra ngược từ mã DO / OD của SAP sang phía kho — MỘT chỗ hỏi, mọi cửa nạp / đối soát / xoá dùng chung.
//
// Trước 15/12 năm chỗ cùng tự viết `OutboundDelivery.delivery_code ILIKE %DO%` × 40 DO một lượt (mỗi lượt đọc hết bảng, không kiểm lỗi ⇒
// lượt nào hỏng thì DO đó hiện "chưa lên chuyến"), còn đối soát SAP hỏi từng OD một, nối tiếp. Nay hỏi theo lô qua RPC có chỉ mục
// (migration 20261215d) và LỖI THÌ NÉM: trả lời "không có" khi thật ra không hỏi được là mở đường xoá / báo nhầm.
import { db } from '../lib/supabase'

const CHUNK = 1000   // danh sách đi trong thân RPC, không nằm trên URL — 1.000 mã / lượt là thoải mái

async function inChunks<T>(codes: Iterable<string>, ask: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const list = [...new Set([...codes].map(c => String(c ?? '').trim()).filter(Boolean))]
  const out: T[] = []
  for (let i = 0; i < list.length; i += CHUNK) out.push(...await ask(list.slice(i, i + CHUNK)))
  return out
}

export type DeliveryOfDo = { do_id: string; gdo_id: string; delivery_code: string | null; group_code: string; status: string; /** các mã DO của đơn, đã tách */ dos: string[] }

/** Các đơn giao (kèm chuyến) đang mang một trong các mã DO này. `dos` là MỌI mã DO của đơn đó, không chỉ mã được hỏi. */
export async function deliveriesByDo(doNumbers: Iterable<string>): Promise<DeliveryOfDo[]> {
  return inChunks(doNumbers, async chunk => {
    const { data, error } = await db.rpc('outbound_deliveries_by_do', { p_dos: chunk })
    if (error) throw new Error(`Không tra được DO đã lên chuyến: ${error.message}`)
    return ((data ?? []) as unknown as Omit<DeliveryOfDo, 'dos'>[])
      .map(d => ({ ...d, dos: String(d.delivery_code ?? '').split(',').map(x => x.trim()).filter(Boolean) }))
  })
}

export type ItemOfOd = { id: string; do_id: string; material_id: string | null; material_code_raw: string | null
  cartons_ordered: number; cartons_scanned: number; loose_picking: number
  batch_required: string | null; date_required: number | null; header_text: string | null
  od_refs: { od_number: string; od_item: string; qty_base: number }[] | null }

/** Các dòng hàng của chuyến tham chiếu một trong các OD này (qua `od_refs`). */
export async function itemsByOds(odNumbers: Iterable<string>): Promise<ItemOfOd[]> {
  const rows = await inChunks(odNumbers, async chunk => {
    const { data, error } = await db.rpc('outbound_items_by_ods', { p_ods: chunk })
    if (error) throw new Error(`Không tra được dòng hàng theo OD: ${error.message}`)
    return (data ?? []) as unknown as ItemOfOd[]
  })
  return [...new Map(rows.map(r => [r.id, r])).values()]   // một dòng gộp nhiều OD có thể nằm ở hai lô
}
