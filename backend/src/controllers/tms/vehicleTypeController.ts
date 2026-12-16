import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { supabase } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { applyBoxDims } from '../../utils/boxDims'
import { isUuid } from '../../utils/ids'

export async function listVehicleTypes(req: Request, res: Response) {
  try {
    const { is_active } = req.query as Record<string, string>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let q = supabase.from('VehicleType').select('*').order('name')
    if (is_active !== undefined) q = q.eq('is_active', is_active === 'true')
    const { data, error } = await q
    if (error) return fail(res, error)
    // Sắp theo sort_order (resilient: thiếu cột → undefined→0 → giữ thứ tự tên SQL đã trả; sort ổn định)
    const sorted = [...((data ?? []) as Record<string, unknown>[])]
      .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
    return ok(res, sorted)
  } catch (e) { return fail(res, String(e)) }
}

// Kéo-thả sắp thứ tự loại xe — set sort_order theo vị trí mảng ids
export async function reorderVehicleTypes(req: Request, res: Response) {
  try {
    const { ids } = req.body as { ids?: string[] }
    if (!Array.isArray(ids) || ids.length === 0) return fail(res, 'ids là bắt buộc', 400)
    const now = new Date().toISOString()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const actor = req.user?.name || null
    const results = await Promise.all(
      ids.map((id, i) =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        supabase.from('VehicleType')
          .update({ sort_order: i + 1, updated_at: now, updated_by: actor })
          .eq('id', id)
          .select('id'),
      ),
    )
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const err = results.find((r: any) => r.error)?.error
    if (err) return fail(res, err)
    // ĐẾM DÒNG THẬT SỰ SỬA, không đếm số id gửi lên: id đã bị người khác xoá vẫn "thành công rỗng",
    // nên bản cũ báo "đã sắp 3" trong khi chỉ 2 dòng đổi thứ tự — người dùng tin là xong rồi đóng màn.
    // KHÔNG trả lỗi ở đây: các dòng còn sống ĐÃ được ghi ở trên, ném 409 lúc này là vừa ghi vừa báo
    // hỏng. Thứ tự hiển thị cũng không phải chứng từ — cứ sắp phần còn thật và NÓI RÕ phần đã mất.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const reordered = results.reduce((n: number, r: any) => n + (r.data?.length ?? 0), 0)
    return ok(res, {
      reordered,
      missing: ids.length - reordered,
      ...(reordered < ids.length
        ? { message: `Đã sắp ${reordered}/${ids.length} loại xe — ${ids.length - reordered} dòng không còn tồn tại, hãy tải lại trang` }
        : {}),
    })
  } catch (e) { return fail(res, String(e)) }
}

/** 08/10 — "xe tuyến liên tỉnh — đường vòng tối đa %" của loại xe cha (chuyển từ form Kho): trống = null = không ghép lô khác tỉnh
 *  lên xe loại này; 0–100, một chữ số thập phân. Dòng xe con / kho đè được (`detourPctOf`). */
const DETOUR_ERR = 'Đường vòng tối đa phải là số từ 0 đến 100 (%), hoặc để trống = không ghép khác tỉnh'
function detourPctIn(v: unknown): { ok: true; v: number | null } | { ok: false } {
  if (v === null || v === '') return { ok: true, v: null }
  const n = Number(v)
  return typeof v !== 'boolean' && Number.isFinite(n) && n >= 0 && n <= 100 ? { ok: true, v: Math.round(n * 10) / 10 } : { ok: false }
}

export async function createVehicleType(req: Request, res: Response) {
  try {
    const { code, name, box_length_mm, box_width_mm, box_height_mm, is_pallet_truck, allow_multi_vehicle, detour_pct } = req.body as { code: string; name: string; box_length_mm?: number | null; box_width_mm?: number | null; box_height_mm?: number | null; is_pallet_truck?: boolean; allow_multi_vehicle?: boolean; detour_pct?: number | string | null }
    if (!code || !name) return fail(res, 'code và name là bắt buộc', 400)
    const dims: Record<string, unknown> = {}
    const dimErr = applyBoxDims({ box_length_mm, box_width_mm, box_height_mm }, dims)
    if (dimErr) return fail(res, dimErr, 400)
    const dp = detour_pct === undefined ? { ok: true as const, v: null } : detourPctIn(detour_pct)
    if (!dp.ok) return fail(res, 400, 'DETOUR_PCT_INVALID', DETOUR_ERR)
    const now = new Date().toISOString()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const actor = req.user?.name || null
    const { data, error } = await supabase.from('VehicleType')
      .insert({
        id: randomUUID(), code: code.toUpperCase().trim(), name: name.trim(), is_active: true,
        ...dims,
        // Xe chở hàng ĐÃ LÊN PALLET — quyết định CÁCH VẼ sơ đồ xếp xe (26/08). Mặc định false =
        // xe thường = đúng hành vi cũ, không loại xe nào tự đổi kiểu xếp sau khi deploy.
        is_pallet_truck: Boolean(is_pallet_truck),
        // Điều vận (07/10): loại xe được ghép NHIỀU XE trên một thẻ (Số xe) — mặc định có = hành vi trước 07/10; dòng xe con / kho đè được
        allow_multi_vehicle: allow_multi_vehicle !== false,
        detour_pct: dp.v,
        created_at: now, updated_at: now, created_by: actor, updated_by: actor,
      })
      .select().single()
    if (error) return fail(res, error)
    return ok(res, data, 201)
  } catch (e) { return fail(res, String(e)) }
}

export async function updateVehicleType(req: Request, res: Response) {
  try {
    const { id } = req.params
    const { code, name, is_active, box_length_mm, box_width_mm, box_height_mm, is_pallet_truck, allow_multi_vehicle, detour_pct } = req.body as { code?: string; name?: string; is_active?: boolean; box_length_mm?: number | null; box_width_mm?: number | null; box_height_mm?: number | null; is_pallet_truck?: boolean; allow_multi_vehicle?: boolean; detour_pct?: number | string | null }
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: req.user?.name || null }
    if (code      !== undefined) updates.code      = code.toUpperCase().trim()
    if (name      !== undefined) updates.name      = name.trim()
    if (is_active !== undefined) updates.is_active = is_active
    const dimErr = applyBoxDims({ box_length_mm, box_width_mm, box_height_mm }, updates)
    if (dimErr) return fail(res, dimErr, 400)
    if (is_pallet_truck !== undefined) updates.is_pallet_truck = Boolean(is_pallet_truck)
    if (allow_multi_vehicle !== undefined) updates.allow_multi_vehicle = Boolean(allow_multi_vehicle)
    if (detour_pct !== undefined) {
      const dp = detourPctIn(detour_pct)
      if (!dp.ok) return fail(res, 400, 'DETOUR_PCT_INVALID', DETOUR_ERR)
      updates.detour_pct = dp.v
    }
    const { data, error } = await supabase.from('VehicleType')
      .update(updates).eq('id', id).select().maybeSingle()
    if (error) return fail(res, error)
    if (!data) return fail(res, 'Không tìm thấy loại xe', 404)
    return ok(res, data)
  } catch (e) { return fail(res, String(e)) }
}

export async function deleteVehicleType(req: Request, res: Response) {
  try {
    const { id } = req.params
    if (!isUuid(id)) return fail(res, 400, 'BAD_ID', 'Mã loại xe không hợp lệ')   // câu đếm (HEAD) không mang mã lỗi của Postgres nên phải chặn ở đây
    // Gác: không xóa loại xe đang được tham chiếu (Xe / Khung giờ template / Slot booking)
    const [veh, tpl, slot, model] = await Promise.all([
      supabase.from('Vehicle').select('id', { count: 'exact', head: true }).eq('vehicle_type_id', id),
      supabase.from('SlotTemplate').select('id', { count: 'exact', head: true }).eq('vehicle_type_id', id),
      supabase.from('DeliverySlot').select('id', { count: 'exact', head: true }).eq('vehicle_type_id', id),
      // dòng xe con trỏ về loại xe này: xoá thì chúng MẤT loại cha (khoá ngoại đặt trống) và biến khỏi bàn điều vận không lời báo
      supabase.from('vehicle_model').select('id', { count: 'exact', head: true }).eq('parent_type_id', id),
    ])
    for (const r of [veh, tpl, slot, model]) if (r.error) return fail(res, r.error)
    const used = (veh.count ?? 0) + (tpl.count ?? 0) + (slot.count ?? 0) + (model.count ?? 0)
    if (used > 0) {
      const parts = []
      if (veh.count)  parts.push(`${veh.count} xe`)
      if (tpl.count)  parts.push(`${tpl.count} khung giờ`)
      if (slot.count) parts.push(`${slot.count} lịch booking`)
      if (model.count) parts.push(`${model.count} dòng xe (mã SAP)`)
      return fail(res, `Không thể xóa: loại xe đang được dùng bởi ${parts.join(', ')}. Hãy gỡ liên kết trước hoặc đặt Tạm dừng.`, 409)
    }
    // `.select()` để biết CÓ XOÁ ĐƯỢC GÌ KHÔNG: DELETE trên id không tồn tại là thành công rỗng của
    // Postgres, báo "đã xoá" cho việc chưa hề xảy ra thì người dùng đóng màn hình mà bản ghi vẫn còn.
    const { data: gone, error } = await supabase.from('VehicleType').delete().eq('id', id).select('id')
    if (error) return fail(res, error)
    if (!gone?.length) return fail(res, 'Không tìm thấy loại xe — có thể đã bị xoá trước đó', 404)
    return ok(res, { deleted: id })
  } catch (e) { return fail(res, String(e)) }
}
