import { freeSlotHint } from './freeSlotHint'
import { locationTakesCategory, locationCategoryError, LOCATION_CATEGORY_CODE } from '../utils/locationCategory'
import type { Request } from 'express'
import { db } from '../lib/supabase'
import { fetchAllByIdChunks } from '../utils/pagination'
import { guardPutawayBatch, type IncomingInput } from './putawayContext'
import { putawayEnforces } from '../utils/putaway'
import { moveSourceWarehouse } from '../utils/entryWarehouse'
import { isMissingRpc, type PgLikeError } from '../utils/response'
import { logPalletMoves } from './palletMoveLog'

// ─── NHÓM ĐÃ DỒN ĐI CÙNG ĐẦU NHÓM (15/12, rà Gemini ST-C04c — user để Claude chọn) ───────────────────────────
// Dồn pallet chồng tem con lên pallet đầu nhóm (cùng ô, không chiếm thêm chân pallet) ⇒ nhóm là MỘT pallet thật. Xe nâng
// chở pallet đầu nhóm đi là chở cả nhóm. RPC `move_pallets_to_location` (migration 20261215u) tự kéo tem con theo, nên MỌI
// cửa đổi ô đều đúng; hàm dưới đây chỉ CHỤP danh sách con TRƯỚC khi chuyển để cửa gọi ghi Sổ chuyển vị trí (ô nguồn).
// Bộ lọc PHẢI khớp RPC — test `moveGroupRidesAlong` gác.
/** Trạng thái tem con được kéo theo đầu nhóm — khớp bộ lọc trong RPC `move_pallets_to_location`. */
export const RIDE_ALONG_STATUSES = ['IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING'] as const
export interface RideAlongChild {
  id: string; pallet_code: string; location_id: string | null; material_id: string | null
  cartons_remaining: number | null; parent_pallet_code: string | null
  head_id: string            // tem đầu nhóm mà con này đi theo
}
const KID_SELECT = 'id, pallet_code, location_id, material_id, cartons_remaining, parent_pallet_code'

/** Tem con còn tồn, đứng CÙNG ô với tem đầu nhóm trong `headIds` — sẽ đi theo khi đầu nhóm đổi ô. `extraSelect`: thêm cột snapshot. */
export async function groupChildrenOf<T extends RideAlongChild = RideAlongChild>(headIds: string[], extraSelect = ''): Promise<T[]> {
  const ids = [...new Set(headIds.filter(Boolean))]
  if (!ids.length) return []
  const heads = await fetchAllByIdChunks(ids, chunk => db.from('InventoryEntry')
    .select('id, pallet_code, location_id, parent_pallet_code').in('id', chunk).order('id')) as
    { id: string; pallet_code: string | null; location_id: string | null; parent_pallet_code: string | null }[]
  // Đầu nhóm = tem không phải con của ai, có mã và có ô (pallet chưa có ô thì không có "cùng ô")
  const byKey = new Map<string, string>()   // `${mã}|${ô}` → id đầu nhóm (mã tem có thể trùng giữa hai kho; ô thì không)
  for (const h of heads) if (h.pallet_code && h.location_id && !h.parent_pallet_code) byKey.set(`${h.pallet_code}|${h.location_id}`, h.id)
  const codes = [...new Set([...byKey.keys()].map(k => k.slice(0, k.lastIndexOf('|'))))]
  if (!codes.length) return []
  const sel = extraSelect ? `${KID_SELECT}, ${extraSelect}` : KID_SELECT
  const kids = await fetchAllByIdChunks(codes, chunk => db.from('InventoryEntry')
    .select(sel).in('parent_pallet_code', chunk)
    .in('status', [...RIDE_ALONG_STATUSES]).gt('cartons_remaining', 0).order('id')) as Omit<T, 'head_id'>[]
  const idSet = new Set(ids)
  const out: T[] = []
  for (const k of kids) {
    if (idSet.has(k.id)) continue                                   // con được chọn cùng lúc: đã nằm trong lô chuyển
    const head = byKey.get(`${k.parent_pallet_code}|${k.location_id}`)
    if (head) out.push({ ...k, head_id: head } as T)
  }
  return out
}

export type GroupHead = { id: string; pallet_code: string | null; warehouse_id: string | null }
/**
 * XOÁ pallet khỏi tồn — MỘT luật cho mọi cửa (xoá pallet vừa nhập, xoá hàng loạt, hoàn tác tách): tem đang là đầu nhóm dồn của pallet
 * CÒN TỒN thì phải gỡ nhóm trước. Không chặn thì pallet con trỏ tới tem không còn tồn tại (gói QA 88, 22/12).
 * Trả `heads` để cửa gọi đưa vào `detachKidsOf` sau khi xoá xong.
 */
export async function groupHeadBlock(entryIds: string[]): Promise<{ message: string | null; heads: GroupHead[] }> {
  const ids = [...new Set(entryIds.filter(Boolean))]
  if (!ids.length) return { message: null, heads: [] }
  const heads = await fetchAllByIdChunks(ids, c => db.from('InventoryEntry').select('id, pallet_code, warehouse_id').in('id', c).order('id')) as GroupHead[]
  const codes = [...new Set(heads.map(h => h.pallet_code).filter((c): c is string => !!c))]
  if (!codes.length) return { message: null, heads }
  const kids = await fetchAllByIdChunks(codes, c => db.from('InventoryEntry').select('id, pallet_code, parent_pallet_code, warehouse_id')
    .in('parent_pallet_code', c).in('status', [...RIDE_ALONG_STATUSES]).gt('cartons_remaining', 0).order('id')) as (GroupHead & { parent_pallet_code: string | null })[]
  const gone = new Set(ids)
  const kid = kids.find(k => !gone.has(k.id) && heads.some(h => h.pallet_code === k.parent_pallet_code
    && (!h.warehouse_id || !k.warehouse_id || h.warehouse_id === k.warehouse_id)))   // cùng mã tem ở kho khác thì không liên quan
  return { heads, message: kid ? `Tem "${kid.parent_pallet_code}" đang là đầu nhóm dồn của pallet "${kid.pallet_code}" — gỡ nhóm trước` : null }
}
/** Sau khi xoá: gỡ liên kết của pallet con đã xuất hết (hoặc vừa được dồn vào đúng lúc xoá) để không còn ai trỏ tới tem đã mất. */
export async function detachKidsOf(heads: GroupHead[]): Promise<void> {
  for (const h of heads) {
    if (!h.pallet_code) continue
    let q = db.from('InventoryEntry').update({ parent_pallet_code: null, updated_at: new Date().toISOString() }).eq('parent_pallet_code', h.pallet_code)
    if (h.warehouse_id) q = q.eq('warehouse_id', h.warehouse_id)
    const { error } = await q
    if (error) throw error
  }
}

/** Ghi Sổ chuyển vị trí cho tem con đã đi theo đầu nhóm (sau khi RPC báo OK). */
export async function logRideAlong(kids: RideAlongChild[], to_location_id: string, ctx: {
  actor_id: string | null; actor_name: string | null; where: string; at?: string; mark_stocktake?: boolean
}): Promise<void> {
  if (!kids.length) return
  const heads = [...new Set(kids.map(k => k.parent_pallet_code).filter(Boolean))]
  await logPalletMoves({
    moved: kids.map(k => ({
      entry_id: k.id, from_location_id: k.location_id, pallet_code: k.pallet_code,
      material_id: k.material_id, app_qty: Number(k.cartons_remaining ?? 0),
    })),
    to_location_id,
    actor_id: ctx.actor_id, actor_name: ctx.actor_name,
    note: heads.length === 1 ? `Đi theo tem đầu nhóm ${heads[0]} (pallet đã dồn)` : 'Đi theo tem đầu nhóm (pallet đã dồn)',
    where: ctx.where, at: ctx.at, mark_stocktake: ctx.mark_stocktake,
  })
}

/** Người được duyệt cất khác quy tắc (cùng luật với cửa nhập / xuất). */
export const canPutawayOverride = (req: Request): boolean =>
  req.user?.is_superadmin === true ||
  (req.user?.module_permissions ?? {})['inbound']?.includes('putaway_override') === true

// CHUYỂN PALLET SANG MỘT Ô — phần KIỂM + CHUYỂN dùng chung cho mọi cửa đổi ô (ST-01 / ST-14, 14/12):
// Chuyển vị trí hàng loạt · đổi ô khi kiểm kê · quét thực hiện kế hoạch Tối ưu vị trí.
// Trước đây chỉ "Chuyển vị trí hàng loạt" đi qua chặn khác kho / quy tắc cất hàng / RPC khoá sức chứa; cửa KIỂM KÊ
// đổi vị trí thì ghi thẳng `location_id` + `warehouse_id` (pallet bay sang kho khác, vượt sức chứa, ô cấm nhận hàng).
// Ghi SỔ chuyển vị trí để ở cửa gọi: kiểm kê tự ghi dòng StocktakeLog của nó (đã mang ô nguồn → ô đích).
// `moving` gồm cả tem con đi theo đầu nhóm (đủ cột snapshot như tem được chọn); `children` là riêng phần đi theo.
export type MoveResult =
  | { ok: true; location_code: string; putaway_warning: unknown; moving: unknown[]; children: RideAlongChild[] }
  | { ok: false; status: number; code: string; message: string; pgError?: PgLikeError }
export async function movePalletsChecked(req: Request, ids: string[], location_id: string, updatedBy: string | null, now: string, vnDate: string): Promise<MoveResult> {
  // QUY TẮC CẤT HÀNG — cửa này từng đi thẳng xuống RPC, nên kho bật "bắt buộc" vẫn dồn được pallet
  // vào ô cấm nhận hàng / ô nhặt lẻ / vượt số mã. Lọc ở picker chỉ là gợi ý; chặn thật nằm ở đây.
  // fetchAllByIdChunks (chunk 300) chứ KHÔNG cắt danh sách: luật ở đây tính trên TẬP mã/NCC của cả
  // lô, thiếu vài pallet là chấm ra kết quả khác — đúng lớp lỗi "cắt âm thầm" đã đo nhiều lần.
  // Select đủ trường snapshot cho StocktakeLog (nhánh count_as_stocktake) — chụp TRƯỚC khi move
  // để còn biết vị trí CŨ; nhánh thường chỉ dùng 5 cột đầu, thừa vài cột không đáng kể.
  const SNAP_EXTRA = `warehouse_id, ncc_id, production_date, import_date, expiry_date, shelf_life_days,
      material:Material!material_id(material_code, short_name, category, base_unit, entry_unit, units_per_carton),
      location:Location!location_id(location_code, warehouse_id)`
  const picked = await fetchAllByIdChunks(ids, chunk => db.from('InventoryEntry')
    .select(`id, pallet_code, location_id, cartons_remaining, material_id, ${SNAP_EXTRA}`).in('id', chunk))
  // Tem con của nhóm đã dồn đi theo đầu nhóm (RPC tự kéo) ⇒ cũng qua chặn khác kho + luật cất hàng, và vào sổ.
  const children = await groupChildrenOf(ids, SNAP_EXTRA)
  const moving = [...picked, ...children]
  const { data: destLoc } = await db.from('Location')
    .select('warehouse_id, location_code, categories').eq('id', location_id).maybeSingle()

  // HÀNG KHÔNG TỰ BAY SANG KHO KHÁC (chốt 06/09). Cửa này chỉ đổi `location_id`; RPC bên dưới
  // KHÔNG đụng `warehouse_id` ⇒ chọn một ô của kho khác thì pallet nằm trên kệ kho B trong khi sổ
  // vẫn ghi kho A: màn Tồn kho lọc kho A vẫn thấy nó, kho B không thấy, nhưng sức chứa ô của kho B
  // đã bị ăn mất 1 chỗ (đo thật 06/09). Hàng chuyển giữa 2 kho phải đi ĐƯỜNG CHUYỂN KHO (chuyến
  // xe → cổng → cân → kho nhận xác nhận), không phải một ô chọn trên màn Tồn kho.
  // Null-inclusive: pallet/ô chưa khai kho thì không chặn (giữ nguyên hành vi cũ cho dữ liệu cũ).
  {
    const destWh = (destLoc as { warehouse_id?: string | null } | null)?.warehouse_id ?? null
    type MovRow = { pallet_code: string; warehouse_id?: string | null; location?: { warehouse_id?: string | null } | null }
    // kho của pallet = moveSourceWarehouse — CÙNG hàm với ô chọn vị trí ở màn hình (mirror, C118)
    const crossing = destWh
      ? (moving as unknown as MovRow[]).filter(e => {
          const src = moveSourceWarehouse(e)
          return !!src && src !== destWh
        })
      : []
    if (crossing.length)
      return { ok: false, status: 422, code: 'CROSS_WAREHOUSE', message:
        `Vị trí đích thuộc KHO KHÁC với ${crossing.length} pallet đang chọn (vd ${crossing[0].pallet_code}). `
        + 'Chuyển hàng giữa 2 kho phải đi qua lệnh Chuyển kho, không đổi vị trí trực tiếp.' }
  }
  // LOẠI KHO của ô (22/12) — cùng luật cửa nhập / Fill. Pallet đang đứng sẵn ở ô này thì không phải một lần cất mới.
  {
    type CatRow = { pallet_code: string; location_id: string | null; material?: { category?: string | null } | null }
    const wrong = (moving as unknown as CatRow[]).find(e => e.location_id !== location_id && !locationTakesCategory(destLoc?.categories, e.material?.category))
    if (wrong) return { ok: false, status: 422, code: LOCATION_CATEGORY_CODE, message: `Pallet ${wrong.pallet_code}: ${locationCategoryError(destLoc, wrong.material?.category)}` }
  }
  const put = await guardPutawayBatch({
    warehouseId: (destLoc as { warehouse_id?: string | null } | null)?.warehouse_id ?? null,
    locationId:  location_id,
    entries:     moving as unknown as IncomingInput[],
    overrideReason: (req.body as { putaway_override_reason?: unknown }).putaway_override_reason,
    canOverride:    canPutawayOverride(req),
  })
  if (put.error) return { ok: false, status: put.error.code === 'FORBIDDEN' ? 403 : 422, code: put.error.code, message: put.error.message }

  // Nguyên tử: RPC khóa dòng Location → đếm sức chứa DƯỚI LOCK → move trong cùng transaction.
  // Chống đua quá-tải vị trí khi nhiều người dồn cùng lúc vào CÙNG vị trí.
  const { data: result, error: rpcErr } = await db.rpc('move_pallets_to_location', {
    p_ids: ids, p_location_id: location_id, p_updated_by: updatedBy, p_update_date: vnDate, p_now: now,
    // Chốt lại số mã dưới row-lock — hai người cùng dồn vào một ô thì cả hai cùng đọc "còn chỗ mã"
    // Chỉ chốt dưới row-lock khi luật này ở mức BẮT BUỘC (xem inboundController cùng lý lẽ)
    p_max_materials: (putawayEnforces(put.rules, 'MAX_MATERIALS') && !put.trace.putaway_override_reason)
      ? put.max_materials : null,
    p_putaway_checked:         put.trace.putaway_checked ? true : null,
    p_putaway_violation:       put.trace.putaway_violation,
    p_putaway_override_reason: put.trace.putaway_override_reason,
  })
  if (rpcErr) {
    if (isMissingRpc(rpcErr))
      return { ok: false, status: 503, code: 'NOT_READY', message: 'Chưa apply RPC move_pallets_to_location' }
    return { ok: false, status: 500, code: 'SERVER_ERROR', message: rpcErr.message ?? 'Lỗi chuyển vị trí', pgError: rpcErr }
  }
  const parts = String(result ?? '').split('|')
  switch (parts[0]) {
    case 'NO_IDS':    return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'Cần ít nhất 1 pallet' }
    case 'NOT_FOUND': return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Không tìm thấy vị trí' }
    case 'INACTIVE':  return { ok: false, status: 400, code: 'LOCATION_INACTIVE', message: 'Vị trí không hoạt động' }
    case 'FULL': {
      const e0 = moving[0] as unknown as IncomingInput & { material?: { category?: string | null } | null } | undefined
      const hint = e0 ? await freeSlotHint({
        warehouseId: (destLoc as { warehouse_id?: string | null } | null)?.warehouse_id, fullLocationId: location_id, need: ids.length,
        category: e0.material?.category, incoming: e0,
      }) : ''
      return { ok: false, status: 400, code: 'LOCATION_FULL', message: `Vị trí ${parts[2] ?? ''} không đủ chỗ (còn ${parts[1] ?? 0} chỗ, cần ${ids.length}).${hint}` }
    }
    case 'MAXMAT':    return { ok: false, status: 422, code: 'PUTAWAY_VIOLATION', message: `Vị trí sẽ có ${parts[1] ?? ''} mã, kho giới hạn ${parts[2] ?? ''} mã cho một vị trí.` }
  }
  return { ok: true, location_code: parts[1] ?? '', putaway_warning: put.warning, moving: moving as unknown[], children }
}

