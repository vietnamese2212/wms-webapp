import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { supabase } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { tmsScopeWhIds } from '../../utils/tmsScope'
import { scopeCategoriesOf, splitCategories } from '../../utils/categoryScope'
import { fetchAllRowsParallel } from '../../utils/pagination'

// Scope Kho: NATIONAL → null (toàn quyền); ASSIGNED → danh sách kho được gán.
const scopeWhIds = (req: Request) => tmsScopeWhIds(req)
// Gác write theo kho — false = đã gửi 403.
function guardWh(req: Request, res: Response, whId: string | null | undefined): boolean {
  const scope = scopeWhIds(req)
  if (scope === null) return true
  if (!whId || !scope.includes(whId)) {
    fail(res, 'Ngoài phạm vi kho được giao — không thể cài khung giờ cho kho này', 403)
    return false
  }
  return true
}
// Gác write theo Loại hàng: user bị giới hạn loại KHÔNG được đặt/sửa khung 'ALL' (bao trùm loại ngoài phạm vi).
function guardCargo(req: Request, res: Response, cargoType: string | null | undefined): boolean {
  const cats = scopeCategoriesOf(req)
  if (!cats) return true
  if (!cargoType || cargoType === 'ALL' || !cats.includes(cargoType)) {
    fail(res, 'Ngoài phạm vi Loại hàng được phép — không thể cài khung giờ cho loại kho này', 403)
    return false
  }
  return true
}

// Ngày hôm nay theo giờ VN (YYYY-MM-DD) — mốc "ngày ≥ hôm nay" cho reapply/apply-info.
function vnToday(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
}

/**
 * Áp lại khung giờ cho các NGÀY từ hôm nay của MỘT CỤM (kho · loại xe · loại hàng) — RPC `delivery_slots_reapply`, một giao dịch, khoá dòng khung:
 *  - Ngày cụm đó có ≥1 xe đã đặt → GIỮ NGUYÊN (user phải tự gỡ booking trước).
 *  - Ngày cụm đó chưa ai đặt → xoá khung của cụm rồi sinh lại từ mẫu ĐANG hoạt động.
 *  - Ngày chưa từng sinh lịch → không đụng (sẽ sinh theo mẫu mới khi mở lịch).
 * 16/12 (TMS-14): trước theo (kho · loại xe) ⇒ sửa cụm FG01 xoá sinh lại cả PM01, và một xe PM01 đặt chỗ là FG01 không áp được.
 * Gọi sau MỌI thay đổi mẫu (cả cụm / sửa lẻ / xoá). Ném lỗi để caller trả fail.
 */
async function reapplyFutureSlots(warehouse_id: string, vehicle_type_id: string, cargo_types: (string | null | undefined)[]): Promise<void> {
  // nhiều cụm (đổi loại hàng của một khung) thì áp trong CÙNG một lượt — lần lượt từng cụm là mất khung
  const { error } = await supabase.rpc('delivery_slots_reapply', { p_warehouse_id: warehouse_id, p_vehicle_type_id: vehicle_type_id, p_cargo_types: [...new Set(cargo_types.map(x => x || 'ALL'))] })
  if (error) throw new Error(error.message)
}
/** Xoá hẳn các mẫu không còn lịch nào trỏ tới; mẫu còn lịch cũ dùng thì ở lại trạng thái TẮT. Trả số mẫu đã xoá. */
async function dropUnusedTemplates(ids: string[]): Promise<number> {
  if (!ids.length) return 0
  const { data, error } = await supabase.rpc('slot_templates_in_use', { p_ids: ids })
  if (error) throw new Error(error.message)
  const used = new Set((data ?? []) as string[])
  const del = ids.filter(id => !used.has(id))
  for (let i = 0; i < del.length; i += 300) {
    const { error: dErr } = await supabase.from('SlotTemplate').delete().in('id', del.slice(i, i + 300))
    if (dErr) throw new Error(dErr.message)
  }
  return del.length
}
/** Loại hàng của khung: trống = mọi loại ('ALL'). */
const cargoOf = (v: string | null | undefined): string => String(v ?? '').trim() || 'ALL'
const DOW = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']
/** Khung giờ (kho · loại xe · loại hàng · giờ) đã có ở thứ nào trong `days` — null nếu không trùng. Trùng là sức chứa thật của kho âm thầm gấp đôi. */
async function duplicateSlotDays(k: { warehouse_id: string; vehicle_type_id: string; cargo_type: string; time_from: string; time_to: string }, days: number[], exceptId?: string): Promise<string | null> {
  // Không lọc thứ trên URL: khoá này tối đa 7 dòng — một dòng mỗi thứ — nên lấy hết rồi lọc trong JS
  const { data, error } = await supabase.from('SlotTemplate').select('id, day_of_week').eq('warehouse_id', k.warehouse_id).eq('vehicle_type_id', k.vehicle_type_id)
    .eq('cargo_type', k.cargo_type).eq('time_from', k.time_from).eq('time_to', k.time_to)
  if (error) throw new Error(error.message)
  const hit = ((data ?? []) as { id: string; day_of_week: number }[]).filter(x => x.id !== exceptId && days.includes(x.day_of_week))
  return hit.length ? [...new Set(hit.map(x => DOW[x.day_of_week] ?? String(x.day_of_week)))].join(', ') : null
}

export async function listSlotTemplates(req: Request, res: Response) {
  try {
    const { warehouse_id, vehicle_type_id } = req.query as Record<string, string>
    if (!warehouse_id) return fail(res, 'warehouse_id là bắt buộc', 400)
    // Scope: kho ngoài phạm vi → rỗng; loại hàng cắt theo allowed_categories (khung 'ALL' vẫn hiện)
    const listScope = scopeWhIds(req)
    if (listScope !== null && !listScope.includes(warehouse_id)) return ok(res, [])
    const listCats = scopeCategoriesOf(req)
    // Phân trang (SlotTemplate toàn hệ thống đã >1000; kho lớn nhiều loại xe × khung giờ tiến sát cap)
    const data = await fetchAllRowsParallel(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let q = supabase.from('SlotTemplate')
        .select('*, vehicle_type:VehicleType(id, code, name)')
        .eq('warehouse_id', warehouse_id)
        .order('vehicle_type_id').order('day_of_week').order('time_from').order('id')
      if (vehicle_type_id) q = q.eq('vehicle_type_id', vehicle_type_id)
      if (listCats) q = q.in('cargo_type', [...listCats, 'ALL'])
      return q
    })
    return ok(res, data ?? [])
  } catch (e) { return fail(res, String(e)) }
}

/**
 * MỘT luật cho khung giờ mẫu, dùng chung CỬA LẺ và CỬA LƯỚI (chốt 07/09).
 *
 * Trước đây cửa lưới (`batchUpsertSlotTemplates`) kiểm giờ đầy đủ còn cửa lẻ (`createSlotTemplate`)
 * thì không, nên gửi thẳng API tạo được khung "22:00 → 08:00" (đo 07/09, gói QA 50 phép [18]:
 * s=201) — cùng một sổ mà hai cửa hai luật. Thứ trong tuần thì CẢ HAI đều bỏ qua, để DB chặn bằng
 * `SlotTemplate_day_of_week_check` ⇒ 23514 → "Lỗi hệ thống" thay vì nói rõ (phép [19][20]).
 *
 * ⚠ CHỦ NHẬT (mã 0) LÀ HỢP LỆ từ 12/09 (migration `20260912c`). Bản 07/09 chốt luật là "chỉ
 * T2..T7, mã 1..6" — chép lại đúng cái CHECK cũ của DB mà không hỏi nó đúng chưa, trong khi
 * giao diện VỐN ĐÃ có nút "CN". Kết quả: app mời chọn Chủ Nhật rồi từ chối chính lựa chọn đó,
 * và kho có chạy Chủ Nhật thì lịch ngày đó rỗng không lời giải thích (đo 12/09: chuyến Bàu Bàng
 * 06/09). Quy ước theo `getUTCDay()`: 0 = CN, 1..6 = T2..T7 — KHÔNG dùng 7 cho Chủ Nhật.
 *
 * Trả null nếu hợp lệ, ngược lại trả câu tiếng Việt để controller `fail(…, 400)`.
 */
function slotShapeError(days: number[], time_from: string, time_to: string, max_vehicles: unknown): string | null {
  const bad = days.filter(d => !Number.isInteger(d) || d < 0 || d > 6)
  if (bad.length) return `Thứ không hợp lệ (${bad.join(', ')}) — chỉ nhận CN và T2..T7 (mã 0 = Chủ Nhật, 1..6 = T2..T7)`
  const f = (time_from || '').slice(0, 5), t = (time_to || '').slice(0, 5)
  const HM = /^([01]\d|2[0-3]):[0-5]\d$/
  if (!HM.test(f) || !HM.test(t)) return 'Giờ phải theo dạng HH:MM, từ 00:00 tới 23:59'
  if (f >= t) return `Giờ kết thúc phải sau giờ bắt đầu (${f}–${t})`
  const mv = Number(max_vehicles)
  if (!Number.isInteger(mv) || mv < 0) return 'Số xe tối đa phải là số nguyên ≥ 0 (đặt 0 để khóa khung giờ)'
  return null
}

export async function createSlotTemplate(req: Request, res: Response) {
  try {
    const { warehouse_id, vehicle_type_id, days_of_week, time_from, time_to, max_vehicles } = req.body as {
      warehouse_id: string; vehicle_type_id: string
      days_of_week: number[]; time_from: string; time_to: string; max_vehicles: number
    }
    const cargo_type = cargoOf((req.body as { cargo_type?: string }).cargo_type)
    // `max_vehicles: 0` là GIÁ TRỊ HỢP LỆ ("khoá khung giờ") — `!max_vehicles` coi 0 là thiếu, nên
    // cửa lẻ từng không khoá được khung trong khi cửa lưới thì khoá được. Lại "hai cửa một sổ".
    if (!warehouse_id || !vehicle_type_id || !days_of_week?.length || !time_from || !time_to
        || max_vehicles === undefined || max_vehicles === null)
      return fail(res, 'Thiếu thông tin bắt buộc', 400)
    const shapeErr = slotShapeError(days_of_week, time_from, time_to, max_vehicles)
    if (shapeErr) return fail(res, shapeErr, 400)
    if (!guardWh(req, res, warehouse_id) || !guardCargo(req, res, cargo_type)) return

    // Giờ lưu theo HH:MM như cửa lưới — hai cửa phải ghi cùng một dạng thì mới so khớp được nhau.
    const f = String(time_from).slice(0, 5), t = String(time_to).slice(0, 5)

    // CHỐNG TRÙNG. Cửa lưới tự khử trùng (một khoá thứ|giờ chỉ ứng một dòng), cửa lẻ thì không có
    // gì chặn và bảng cũng KHÔNG có unique index ⇒ thêm lại đúng khung đã có là đẻ dòng thứ hai.
    // Hậu quả không báo lỗi mà SAI SỐ: "Sinh khung giờ" đẻ hai DeliverySlot cùng giờ, lịch đặt xe
    // hiện hai dòng trùng nhau và sức chứa thật của kho ÂM THẦM gấp đôi. (Đo 12/09 trên staging.)
    const trung = await duplicateSlotDays({ warehouse_id, vehicle_type_id, cargo_type, time_from: f, time_to: t }, days_of_week)
    if (trung) return fail(res, `Khung giờ ${f}–${t} đã có sẵn cho ${trung} — sửa dòng đang có thay vì thêm bản thứ hai`, 409)

    const now = new Date().toISOString()
    const actor = req.user?.name || null
    const rows = days_of_week.map(dow => ({
      id: randomUUID(), warehouse_id, vehicle_type_id, cargo_type,
      day_of_week: dow, time_from: f, time_to: t, max_vehicles: Number(max_vehicles),
      is_active: true, created_at: now, updated_at: now,
      created_by: actor, updated_by: actor,
    }))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await supabase.from('SlotTemplate')
      .insert(rows).select('*, vehicle_type:VehicleType(id, code, name)')
    if (error?.code === '23505') return fail(res, `Khung giờ ${f}–${t} vừa được người khác thêm — tải lại danh sách`, 409)   // uq_slot_template_key
    if (error) return fail(res, error)
    await reapplyFutureSlots(warehouse_id, vehicle_type_id, [cargo_type])   // ngày đã sinh lịch cũng có khung mới, như cửa lưới và cửa sửa
    return ok(res, data, 201)
  } catch (e) { return fail(res, String(e)) }
}

export async function updateSlotTemplate(req: Request, res: Response) {
  try {
    const { id } = req.params
    const { time_from, time_to, max_vehicles, cargo_type, is_active } = req.body as {
      time_from?: string; time_to?: string; max_vehicles?: number
      cargo_type?: string; is_active?: boolean
    }
    // Scope: khung phải thuộc kho + loại trong phạm vi; đổi cargo_type cũng phải trong phạm vi
    const { data: cur } = await supabase.from('SlotTemplate')
      .select('warehouse_id, vehicle_type_id, cargo_type, day_of_week, time_from, time_to, max_vehicles').eq('id', id).maybeSingle()
    if (!cur) return fail(res, 'Không tìm thấy khung giờ', 404)
    if (!guardWh(req, res, cur.warehouse_id)) return
    // CẢ loại hiện tại lẫn loại mới: chỉ hỏi loại mới thì người được giao FG01 chuyển được khung PM01 sang FG01, mất khung của PM01
    if (!guardCargo(req, res, cur.cargo_type)) return
    if (cargo_type !== undefined && !guardCargo(req, res, cargoOf(cargo_type))) return
    // Cùng luật với cửa thêm và cửa lưới (16/12, TMS-11): giờ đúng dạng và không ngược, số xe nguyên ≥ 0, không trùng khung đã có
    const next = { time_from: String(time_from ?? cur.time_from).slice(0, 5), time_to: String(time_to ?? cur.time_to).slice(0, 5), cargo_type: cargoOf(cargo_type ?? cur.cargo_type) }
    if (time_from !== undefined || time_to !== undefined || max_vehicles !== undefined) {
      const shapeErr = slotShapeError([cur.day_of_week], next.time_from, next.time_to, max_vehicles ?? cur.max_vehicles)
      if (shapeErr) return fail(res, shapeErr, 400)
    }
    if (next.time_from !== String(cur.time_from).slice(0, 5) || next.time_to !== String(cur.time_to).slice(0, 5) || next.cargo_type !== cur.cargo_type) {
      const trung = await duplicateSlotDays({ warehouse_id: cur.warehouse_id, vehicle_type_id: cur.vehicle_type_id, ...next }, [cur.day_of_week], id)
      if (trung) return fail(res, `Khung giờ ${next.time_from}–${next.time_to} đã có sẵn cho ${trung} — sửa dòng đang có thay vì tạo bản thứ hai`, 409)
    }
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: req.user?.name || null }
    if (time_from    !== undefined) updates.time_from    = next.time_from
    if (time_to      !== undefined) updates.time_to      = next.time_to
    if (max_vehicles !== undefined) updates.max_vehicles = Number(max_vehicles)
    if (cargo_type   !== undefined) updates.cargo_type   = next.cargo_type
    if (is_active    !== undefined) updates.is_active    = is_active
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await supabase.from('SlotTemplate')
      .update(updates).eq('id', id).select('*, vehicle_type:VehicleType(id, code, name)').single()
    if (error) return fail(res, error)
    // Áp thay đổi (giờ/số xe/bật-tắt) xuống các ngày tương lai chưa booking
    if (data?.warehouse_id && data?.vehicle_type_id) await reapplyFutureSlots(data.warehouse_id, data.vehicle_type_id, [cur.cargo_type, data.cargo_type])
    return ok(res, data)
  } catch (e) { return fail(res, String(e)) }
}

export async function deleteSlotTemplate(req: Request, res: Response) {
  try {
    const { id } = req.params
    // Lấy kho + loại xe trước khi xóa (để reapply)
    const { data: tmpl, error: fErr } = await supabase.from('SlotTemplate')
      .select('id, warehouse_id, vehicle_type_id, cargo_type').eq('id', id).single()
    if (fErr || !tmpl) return fail(res, fErr?.message || 'Không tìm thấy khung giờ', 404)
    if (!guardWh(req, res, tmpl.warehouse_id)) return
    if (scopeCategoriesOf(req) && !guardCargo(req, res, tmpl.cargo_type)) return
    const now = new Date().toISOString()
    // Tắt trước để reapply không sinh lại khung giờ này
    const { error: offErr } = await supabase.from('SlotTemplate')
      .update({ is_active: false, updated_at: now, updated_by: req.user?.name || null }).eq('id', id)
    if (offErr) return fail(res, offErr)
    // Gỡ slot ngày tương lai chưa booking + sinh lại từ template còn hoạt động
    await reapplyFutureSlots(tmpl.warehouse_id, tmpl.vehicle_type_id, [tmpl.cargo_type])
    // Xóa hẳn nếu không còn slot nào tham chiếu (slot quá khứ / đã booking thì giữ template ở trạng thái tắt)
    const hardDeleted = (await dropUnusedTemplates([id])) === 1
    // Nói ĐÚNG việc đã làm: lịch đã sinh còn dùng khung này thì bản ghi vẫn nằm đó ở trạng thái TẮT.
    // Báo "Đã xóa" cho một dòng còn sống khiến người dùng đi tìm nó ở thùng rác — và tưởng dữ liệu
    // mất trong khi khung giờ vẫn ràng buộc lịch cũ.
    return ok(res, hardDeleted
      ? { message: 'Đã xóa khung giờ mẫu', deleted: 'hard' }
      : { message: 'Lịch đã sinh còn dùng khung này — đã TẮT thay vì xoá (giữ lịch cũ nguyên vẹn)', deleted: 'soft' })
  } catch (e) { return fail(res, String(e)) }
}

/**
 * Lưu CẢ CỤM khung giờ của 1 (kho, loại xe, loại hàng) = lưới (thứ × khung giờ).
 * Body: { warehouse_id, vehicle_type_id, cargo_type?, days_of_week:number[], time_slots:[{time_from,time_to,max_vehicles}] }
 * - Trùng (thứ+giờ) đã có → cập nhật max + bật lại. Mới → insert. Bỏ khỏi lưới → tắt (còn slot) hoặc xóa (chưa slot).
 * - Sau đó reapply xuống các ngày tương lai chưa booking.
 */
export async function batchUpsertSlotTemplates(req: Request, res: Response) {
  try {
    const cargo_type = cargoOf((req.body as { cargo_type?: string }).cargo_type)
    const { warehouse_id, vehicle_type_id, days_of_week, time_slots } = req.body as {
      warehouse_id: string; vehicle_type_id: string
      days_of_week: number[]; time_slots: { time_from: string; time_to: string; max_vehicles: number }[]
    }
    if (!warehouse_id || !vehicle_type_id || !days_of_week?.length || !time_slots?.length)
      return fail(res, 'Thiếu thông tin bắt buộc (kho, loại xe, thứ, khung giờ)', 400)
    if (!guardWh(req, res, warehouse_id) || !guardCargo(req, res, cargo_type)) return

    const hhmm = (s: string) => (s || '').slice(0, 5)
    const seen = new Set<string>()
    for (const ts of time_slots) {
      const f = hhmm(ts.time_from), t = hhmm(ts.time_to)
      const shapeErr = slotShapeError(days_of_week, ts.time_from, ts.time_to, ts.max_vehicles)
      if (shapeErr) return fail(res, shapeErr, 400)
      if (seen.has(`${f}-${t}`)) return fail(res, `Khung giờ ${f}–${t} bị lặp trong biểu mẫu`, 400)
      seen.add(`${f}-${t}`)
    }

    const now = new Date().toISOString()
    const actor = req.user?.name || null
    const key = (d: number, f: string, t: string) => `${d}|${hhmm(f)}|${hhmm(t)}`

    const { data: existing, error: exErr } = await supabase.from('SlotTemplate')
      .select('id, day_of_week, time_from, time_to, is_active')
      .eq('warehouse_id', warehouse_id).eq('vehicle_type_id', vehicle_type_id).eq('cargo_type', cargo_type)
    if (exErr) return fail(res, exErr)
    const existMap = new Map((existing ?? []).map((e: { id: string; day_of_week: number; time_from: string; time_to: string }) => [key(e.day_of_week, e.time_from, e.time_to), e.id]))

    const desired = new Set<string>()
    const maxByKey = new Map<string, number>()
    const toInsert: object[] = []
    for (const dow of days_of_week) for (const ts of time_slots) {
      const k = key(dow, ts.time_from, ts.time_to)
      if (desired.has(k)) continue
      desired.add(k); maxByKey.set(k, Number(ts.max_vehicles))
      if (!existMap.has(k)) toInsert.push({
        id: randomUUID(), warehouse_id, vehicle_type_id, cargo_type,
        day_of_week: dow, time_from: hhmm(ts.time_from), time_to: hhmm(ts.time_to),
        max_vehicles: Number(ts.max_vehicles), is_active: true,
        created_at: now, updated_at: now, created_by: actor, updated_by: actor,
      })
    }

    const removedIds = [...existMap.entries()].filter(([k]) => !desired.has(k)).map(([, id]) => id)
    const keptIds = [...existMap].filter(([k]) => desired.has(k))
    // Cụm ĐÃ CÓ khung ⇒ đây là SỬA (đổi số xe, bỏ khung) — đòi quyền sửa; cụm mới tinh thì quyền thêm là đủ (16/12, TMS-14: trước chỉ hỏi quyền thêm)
    const liveCluster = (existing ?? []).some((e: { is_active?: boolean | null }) => e.is_active)   // cụm đã xoá còn bản TẮT giữ lịch cũ — tạo lại là thêm mới
    const perms = req.user?.module_permissions?.tms_slots ?? []
    if (req.user?.is_superadmin !== true && !perms.includes(liveCluster ? 'edit' : 'create'))
      return fail(res, 403, 'FORBIDDEN', liveCluster ? 'Cụm khung giờ này đã có — cần quyền Sửa khung giờ để lưu' : 'Cần quyền Thêm khung giờ')

    // hai người cùng lưu một cụm mới: người sau bỏ qua khung người trước vừa thêm (uq_slot_template_key), rồi số xe của mình ghi ở bước dưới
    if (toInsert.length) {
      const { error } = await supabase.from('SlotTemplate').upsert(toInsert, { onConflict: 'warehouse_id,vehicle_type_id,cargo_type,day_of_week,time_from,time_to', ignoreDuplicates: true })
      if (error) return fail(res, error)
    }

    // Cập nhật max + bật lại cho các dòng đã có nằm trong lưới — gom theo số xe, mỗi giá trị một câu
    const updated = keptIds.length
    const byMax = new Map<number, string[]>()
    for (const [k, exId] of keptIds) { const m = maxByKey.get(k)!; byMax.set(m, [...(byMax.get(m) ?? []), exId]) }
    for (const [m, ids] of byMax) for (let i = 0; i < ids.length; i += 300) {
      const { error } = await supabase.from('SlotTemplate')
        .update({ max_vehicles: m, is_active: true, updated_at: now, updated_by: actor }).in('id', ids.slice(i, i + 300))
      if (error) return fail(res, error)
    }

    // Bỏ khỏi lưới → tắt trước (reapply không sinh lại)
    for (let i = 0; i < removedIds.length; i += 300) {
      const { error } = await supabase.from('SlotTemplate')
        .update({ is_active: false, updated_at: now, updated_by: actor }).in('id', removedIds.slice(i, i + 300))
      if (error) return fail(res, error)
    }

    // Áp lưới mới xuống ngày tương lai chưa booking
    await reapplyFutureSlots(warehouse_id, vehicle_type_id, [cargo_type])

    await dropUnusedTemplates(removedIds)

    return ok(res, { inserted: toInsert.length, updated, removed: removedIds.length })
  } catch (e) { return fail(res, String(e)) }
}

/**
 * Xóa CẢ CỤM khung giờ của 1 (kho, loại xe, loại hàng) = xóa "rule".
 * Tắt hết template trong cụm → reapply (gỡ slot ngày tương lai chưa booking; ngày đã booking giữ)
 * → xóa hẳn template nào không còn slot tham chiếu. Sau đó các ngày tương lai KHÔNG sinh lại cụm này.
 */
export async function deleteSlotTemplateCluster(req: Request, res: Response) {
  try {
    const { warehouse_id, vehicle_type_id, cargo_type = 'ALL' } = req.query as Record<string, string>
    if (!warehouse_id || !vehicle_type_id) return fail(res, 'warehouse_id và vehicle_type_id là bắt buộc', 400)
    if (!guardWh(req, res, warehouse_id) || !guardCargo(req, res, cargo_type)) return

    const { data: rows, error: exErr } = await supabase.from('SlotTemplate')
      .select('id')
      .eq('warehouse_id', warehouse_id).eq('vehicle_type_id', vehicle_type_id).eq('cargo_type', cargo_type)
    if (exErr) return fail(res, exErr)
    const ids = (rows ?? []).map((r: { id: string }) => r.id)
    if (!ids.length) return ok(res, { deleted: 0, deactivated: 0 })

    // Tắt trước để reapply không sinh lại
    const now = new Date().toISOString()
    for (let i = 0; i < ids.length; i += 300) {
      const { error: offErr } = await supabase.from('SlotTemplate')
        .update({ is_active: false, updated_at: now, updated_by: req.user?.name || null }).in('id', ids.slice(i, i + 300))
      if (offErr) return fail(res, offErr)
    }

    // Gỡ slot ngày tương lai chưa booking (ngày đã booking giữ nguyên)
    await reapplyFutureSlots(warehouse_id, vehicle_type_id, [cargo_type])

    const deleted = await dropUnusedTemplates(ids)

    return ok(res, { deleted, deactivated: ids.length - deleted })
  } catch (e) { return fail(res, String(e)) }
}

/**
 * Thông tin áp dụng khi sửa cụm khung giờ của 1 (kho, loại xe, loại hàng):
 *  - applicable_from: ngày gần nhất ≥ hôm nay mà thay đổi sẽ áp được (không bị booking chặn, không phải CN).
 *  - nearest_blocked: ngày gần nhất còn dữ liệu cũ đã có booking { date, booked } — user phải gỡ booking để sửa ngày đó.
 */
export async function getSlotApplyInfo(req: Request, res: Response) {
  try {
    const { warehouse_id, vehicle_type_id, cargo_type } = req.query as Record<string, string>
    if (!warehouse_id || !vehicle_type_id) return fail(res, 'warehouse_id và vehicle_type_id là bắt buộc', 400)
    if (!guardWh(req, res, warehouse_id)) return
    const today = vnToday()
    // Phân trang: slot sinh trước nhiều tháng dễ vượt cap ~1000 → tính applicable/blocked sai
    const slots = await fetchAllRowsParallel(() => {
      let q = supabase.from('DeliverySlot').select('date, booked_count').eq('warehouse_id', warehouse_id).eq('vehicle_type_id', vehicle_type_id).gte('date', today)
      if (cargo_type) q = q.eq('cargo_type', cargo_type)   // cùng phạm vi cụm với reapplyFutureSlots
      return q.order('id')
    })

    const bookedByDate = new Map<string, number>()
    for (const s of (slots ?? []) as { date: string; booked_count: number }[])
      bookedByDate.set(s.date, (bookedByDate.get(s.date) ?? 0) + (s.booked_count ?? 0))
    const blocked = [...bookedByDate.entries()].filter(([, b]) => b > 0)
      .map(([date, booked]) => ({ date, booked })).sort((a, b) => (a.date < b.date ? -1 : 1))
    const blockedSet = new Set(blocked.map(x => x.date))

    // Ngày áp được = ngày ≥ hôm nay đầu tiên không bị booking chặn
    let applicable: string | null = null
    const [y, m, d] = today.split('-').map(Number)
    const cur = new Date(Date.UTC(y, m - 1, d))
    for (let i = 0; i < 400; i++) {
      const ds = cur.toISOString().slice(0, 10)
      if (!blockedSet.has(ds)) { applicable = ds; break }
      cur.setUTCDate(cur.getUTCDate() + 1)
    }

    return ok(res, { today, applicable_from: applicable, nearest_blocked: blocked[0] ?? null })
  } catch (e) { return fail(res, String(e)) }
}

// Trả về danh sách loại xe duy nhất từ slot templates của kho, lọc theo cargo_type nếu có
export async function getVehicleTypesByWarehouse(req: Request, res: Response) {
  try {
    const { warehouse_id, cargo_type } = req.query as Record<string, string>
    if (!warehouse_id) return fail(res, 'warehouse_id là bắt buộc', 400)
    // Phân trang (kho nhiều template tiến sát cap ~1000 → thiếu loại xe)
    const data = await fetchAllRowsParallel(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let q = supabase.from('SlotTemplate')
        .select('vehicle_type:VehicleType(id, code, name)')
        .eq('warehouse_id', warehouse_id)
        .eq('is_active', true)
        .order('id')
      // Loại kho có thể là chuỗi GHÉP (xe chở LẪN 'FG01+PM01') → tách rồi lấy GIAO ≥1, không thì
      // xe chở lẫn chỉ còn khung giờ 'ALL' ⇒ kho khai giờ theo từng loại là KHÔNG booking được.
      if (cargo_type) q = q.in('cargo_type', [...splitCategories(cargo_type), 'ALL'])
      return q
    })
    const seen = new Set<string>()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const unique = (data ?? []).map((r: any) => r.vehicle_type).filter((vt: any) => vt && !seen.has(vt.id) && seen.add(vt.id))
    return ok(res, unique)
  } catch (e) { return fail(res, String(e)) }
}
