import type { Request } from 'express'
import { db } from '../lib/supabase'
import { fetchAllByIdChunks } from '../utils/pagination'
import { guardPutawayBatch, type IncomingInput } from './putawayContext'
import { putawayEnforces } from '../utils/putaway'
import { moveSourceWarehouse } from '../utils/entryWarehouse'
import type { PgLikeError } from '../utils/response'

/** Người được duyệt cất khác quy tắc (cùng luật với cửa nhập / xuất). */
export const canPutawayOverride = (req: Request): boolean =>
  req.user?.is_superadmin === true ||
  (req.user?.module_permissions ?? {})['inbound']?.includes('putaway_override') === true

// CHUYỂN PALLET SANG MỘT Ô — phần KIỂM + CHUYỂN dùng chung cho mọi cửa đổi ô (ST-01 / ST-14, 14/12):
// Chuyển vị trí hàng loạt · đổi ô khi kiểm kê · quét thực hiện kế hoạch Tối ưu vị trí.
// Trước đây chỉ "Chuyển vị trí hàng loạt" đi qua chặn khác kho / quy tắc cất hàng / RPC khoá sức chứa; cửa KIỂM KÊ
// đổi vị trí thì ghi thẳng `location_id` + `warehouse_id` (pallet bay sang kho khác, vượt sức chứa, ô cấm nhận hàng).
// Ghi SỔ chuyển vị trí để ở cửa gọi: kiểm kê tự ghi dòng StocktakeLog của nó (đã mang ô nguồn → ô đích).
export type MoveResult =
  | { ok: true; location_code: string; putaway_warning: unknown; moving: unknown[] }
  | { ok: false; status: number; code: string; message: string; pgError?: PgLikeError }
export async function movePalletsChecked(req: Request, ids: string[], location_id: string, updatedBy: string | null, now: string, vnDate: string): Promise<MoveResult> {
  // QUY TẮC CẤT HÀNG — cửa này từng đi thẳng xuống RPC, nên kho bật "bắt buộc" vẫn dồn được pallet
  // vào ô cấm nhận hàng / ô nhặt lẻ / vượt số mã. Lọc ở picker chỉ là gợi ý; chặn thật nằm ở đây.
  // fetchAllByIdChunks (chunk 300) chứ KHÔNG cắt danh sách: luật ở đây tính trên TẬP mã/NCC của cả
  // lô, thiếu vài pallet là chấm ra kết quả khác — đúng lớp lỗi "cắt âm thầm" đã đo nhiều lần.
  // Select đủ trường snapshot cho StocktakeLog (nhánh count_as_stocktake) — chụp TRƯỚC khi move
  // để còn biết vị trí CŨ; nhánh thường chỉ dùng 5 cột đầu, thừa vài cột không đáng kể.
  const moving = await fetchAllByIdChunks(ids, chunk => db.from('InventoryEntry')
    .select(`id, pallet_code, location_id, warehouse_id, cartons_remaining, material_id, ncc_id, production_date, import_date,
      expiry_date, shelf_life_days,
      material:Material!material_id(material_code, short_name, base_unit, entry_unit, units_per_carton),
      location:Location!location_id(location_code, warehouse_id)`)
    .in('id', chunk))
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
    if (rpcErr.code === 'PGRST202' || /Could not find the function|does not exist/i.test(rpcErr.message ?? ''))
      return { ok: false, status: 503, code: 'NOT_READY', message: 'Chưa apply RPC move_pallets_to_location' }
    return { ok: false, status: 500, code: 'SERVER_ERROR', message: rpcErr.message ?? 'Lỗi chuyển vị trí', pgError: rpcErr }
  }
  const parts = String(result ?? '').split('|')
  switch (parts[0]) {
    case 'NO_IDS':    return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'Cần ít nhất 1 pallet' }
    case 'NOT_FOUND': return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Không tìm thấy vị trí' }
    case 'INACTIVE':  return { ok: false, status: 400, code: 'LOCATION_INACTIVE', message: 'Vị trí không hoạt động' }
    case 'FULL':      return { ok: false, status: 400, code: 'LOCATION_FULL', message: `Vị trí ${parts[2] ?? ''} không đủ chỗ (còn ${parts[1] ?? 0} slot, cần ${ids.length})` }
    case 'MAXMAT':    return { ok: false, status: 422, code: 'PUTAWAY_VIOLATION', message: `Vị trí sẽ có ${parts[1] ?? ''} mã, kho giới hạn ${parts[2] ?? ''} mã cho một vị trí.` }
  }
  return { ok: true, location_code: parts[1] ?? '', putaway_warning: put.warning, moving: moving as unknown[] }
}

