// Ô đang chọn đã ĐẦY ⇒ nói luôn ô nào còn chỗ, để người đang cầm pallet khỏi dò từng ô (ca mô phỏng 02/01/2027).
// Chấm bằng CHÍNH quy tắc cất hàng của kho (loadPutawayContext + putawayScore) như ô chọn vị trí trên màn hình, nên hai nơi không gợi ý ngược nhau.
// Chỉ là lời nhắc nối vào câu báo lỗi: nạp hỏng thì trả chuỗi rỗng, không làm hỏng câu báo chính.
import { db } from '../lib/supabase'
import { fetchAllRowsParallel } from '../utils/pagination'
import { recordBackgroundFailure } from '../utils/response'
import { locationTakesCategory } from '../utils/locationCategory'
import { putawayScore, type PutawayAbc, type PutawayLoc, type PutawayRules, type IncomingPallet, type SlotFacts } from '../utils/putaway'
import { loadPutawayContext, type IncomingInput } from './putawayContext'

export type HintLoc = PutawayLoc & { location_code: string; categories?: string[] | null }
const MAX_SCAN = 1500   // 3 lượt hỏi DB là trần — kho lớn hơn thì ưu tiên ô cùng khu với ô đang chọn

/** Xếp các ô còn đủ chỗ: điểm theo quy tắc cất hàng → cùng khu → mã ô. Hàm thuần, có test. */
export function pickFreeSlots(
  locs: HintLoc[], factsOf: (id: string) => SlotFacts,
  ctx: { incoming: IncomingPallet; rules: PutawayRules; abc?: PutawayAbc },
  opts: { need: number; area: string | null; limit?: number },
): { code: string; free: number | null; sameMaterial: boolean }[] {
  return locs.flatMap(l => {
    const f = factsOf(l.id), cap = Number(l.max_pallets ?? 0)
    const free = cap > 0 ? cap - f.pallets : null   // null = ô không giới hạn sức chứa
    if (free != null && free < opts.need) return []
    const score = putawayScore(l, f, ctx.incoming, ctx.rules, ctx.abc)
    return score >= 100 ? [] : [{ code: l.location_code, free, sameMaterial: f.sameMaterial, score, far: l.sub_code === opts.area ? 0 : 1 }]
  }).sort((a, b) => a.score - b.score || a.far - b.far || a.code.localeCompare(b.code, 'vi', { numeric: true }))
    .slice(0, opts.limit ?? 3)
    .map(({ code, free, sameMaterial }) => ({ code, free, sameMaterial }))
}

export function freeSlotText(slots: { code: string; free: number | null; sameMaterial: boolean }[]): string {
  if (!slots.length) return ''
  return ` Còn chỗ: ${slots.map(s => {
    const more = [s.free != null ? `trống ${s.free}` : '', s.sameMaterial ? 'đang có cùng mã' : ''].filter(Boolean).join(', ')
    return more ? `${s.code} (${more})` : s.code
  }).join(' · ')}.`
}

export async function freeSlotHint(opts: {
  warehouseId: string | null | undefined
  fullLocationId: string | null | undefined
  incoming: IncomingInput
  /** loại hàng đang cất — ô không nhận loại này thì không gợi ý */
  category: string | null | undefined
  need?: number
  /** true = chỉ ô nhặt lẻ (đích của Fill); mặc định bỏ ô nhặt lẻ ra */
  pickFace?: boolean
}): Promise<string> {
  const { warehouseId, fullLocationId } = opts
  if (!warehouseId) return ''
  try {
    const rows = await fetchAllRowsParallel(() => db.from('Location')
      .select('id, location_code, sub_code, max_pallets, slot_no_in, is_pick_face, max_materials, categories')
      .eq('warehouse_id', warehouseId).eq('is_active', true).order('location_code').order('id')) as HintLoc[]
    const area = rows.find(l => l.id === fullLocationId)?.sub_code ?? null
    const near = (l: HintLoc) => (l.sub_code === area ? 0 : 1)
    const locs = rows
      .filter(l => l.id !== fullLocationId && !!l.is_pick_face === !!opts.pickFace && locationTakesCategory(l.categories, opts.category))
      .sort((a, b) => near(a) - near(b)).slice(0, MAX_SCAN)
    if (!locs.length) return ''
    const ctx = await loadPutawayContext({ warehouseId, locIds: locs.map(l => l.id), incoming: { ...opts.incoming, category: opts.category ?? null } })
    // Ô nhặt lẻ là đích ĐÚNG của Fill: luật "không cất pallet nguyên vào ô nhặt lẻ" không áp cho cửa này
    const rules = opts.pickFace ? { ...ctx.rules, block_pick_face: false } : ctx.rules
    return freeSlotText(pickFreeSlots(locs, ctx.factsOf, { incoming: ctx.incoming, rules, abc: ctx.abc }, { need: opts.need ?? 1, area }))
  } catch (e) {
    recordBackgroundFailure(`Gợi ý ô còn chỗ lỗi: ${String((e as Error)?.message ?? e)}`, 'FREE_SLOT_HINT_FAILED', 'freeSlotHint', e)
    return ''
  }
}
