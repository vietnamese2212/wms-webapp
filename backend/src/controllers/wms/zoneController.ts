import { Request, Response } from 'express'
import { maskServerMessage, fail as failRes } from '../../utils/response'
import { invalidatePutawayZones } from '../../services/putawayContext'
import { randomUUID } from 'crypto'
import { supabase } from '../../lib/supabase'
import { scopeCategoriesOf, categoriesAllAllowed, categoriesOrScopeFilter, CATEGORY_FORBIDDEN_MSG } from '../../utils/categoryScope'

function fail(res: Response, message: string, status = 400) {
  // 5xx KHÔNG trả nguyên văn message (lộ tên bảng/cột PostgREST) — xem utils/response.ts
  return res.status(status).json({ success: false, error: { message: maskServerMessage(message, status, res) } })
}

const ZONE_COLS = 'id, warehouse_id, code, name, categories, sort_order, pick_rank, flow_type, max_pallets, is_active, created_at, updated_at, created_by, updated_by'

// Loại kho của khu = MẢNG, BẮT BUỘC ≥1 (user chốt 27/07: "cho chọn multi, KHÔNG cho để trống").
// Trả về mảng đã trim/dedupe, hoặc lỗi chuỗi. Validate tồn tại trong danh mục Loại kho ở caller.
function parseCategories(v: unknown): { ok: true; value: string[] } | { ok: false; msg: string } {
  const raw = Array.isArray(v) ? v : []
  const out = [...new Set(raw.map(x => String(x ?? '').trim()).filter(Boolean))]
  if (out.length === 0) return { ok: false, msg: 'Khu vực phải chọn ít nhất 1 Loại kho' }
  return { ok: true, value: out }
}

async function unknownCategories(cats: string[]): Promise<string[]> {
  const { data } = await supabase.from('LookupValue').select('value').eq('type', 'warehouse_type')
  const known = new Set(((data ?? []) as { value: string }[]).map(r => String(r.value)))
  return cats.filter(c => !known.has(c))
}

// Khu là CHUẨN của vị trí (Loại kho + Tên khu) → đổi khu phải cascade xuống mọi vị trí (kho, sub_code) của khu.
// (Trước 27/07 sửa loại khu KHÔNG cascade — vị trí giữ loại cũ âm thầm.)
// ST-46 (15/12): (a) lỗi cascade TRẢ VỀ cho caller (trước chỉ console.error ⇒ khu đổi loại, ô giữ loại cũ, màn báo thành công);
// (b) đổi TÊN khu kéo theo `Location.sub_name` của các ô đang mang tên cũ (hoặc chưa có tên) — ô được đặt tên riêng giữ nguyên.
async function cascadeZoneToLocations(
  warehouseId: string, zoneCode: string,
  opts: { categories?: string[]; rename?: { from: string | null; to: string } }, actor: string | null,
): Promise<{ message: string; code?: string } | null> {
  const t = new Date().toISOString()
  const base = (patch: Record<string, unknown>) => supabase.from('Location')
    .update({ ...patch, updated_at: t, updated_by: actor }).eq('warehouse_id', warehouseId).eq('sub_code', zoneCode)
  if (opts.categories) {
    const { error } = await base({ categories: opts.categories })
    if (error) return error
  }
  if (opts.rename) {
    const r1 = await base({ sub_name: opts.rename.to }).is('sub_name', null)
    if (r1.error) return r1.error
    if (opts.rename.from) {
      const r2 = await base({ sub_name: opts.rename.to }).eq('sub_name', opts.rename.from)
      if (r2.error) return r2.error
    }
  }
  return null
}

export async function listZones(req: Request, res: Response) {
  const { warehouse_id } = req.query as { warehouse_id?: string }

  let query = supabase
    .from('WarehouseZone')
    .select(ZONE_COLS)
    .order('sort_order')
    .order('created_at')

  // Cắt theo scope Kho + Loại kho của user (giao ≥1 loại là thấy; null-inclusive cho di sản)
  if (req.user?.warehouse_scope === 'ASSIGNED') {
    const allowedWh: string[] = req.user.warehouse_ids ?? []
    if (warehouse_id && !allowedWh.includes(warehouse_id)) return res.json({ success: true, data: [] })
    if (!warehouse_id && allowedWh.length > 0) query = query.in('warehouse_id', allowedWh)
  }
  const scopeCats = scopeCategoriesOf(req)
  if (scopeCats) query = query.or(categoriesOrScopeFilter('categories', scopeCats))

  if (warehouse_id) query = query.eq('warehouse_id', warehouse_id)

  const { data, error } = await query
  if (error) return fail(res, error.message, 500)
  res.json({ success: true, data })
}

// Pallet tối đa khai tay tại khu (Dashboard so tồn vs sức chứa): null = chưa khai; số nguyên ≥ 0
function parseMaxPallets(v: unknown): { ok: true; value: number | null } | { ok: false } {
  if (v === undefined || v === null || v === '') return { ok: true, value: null }
  const n = Number(v)
  if (!Number.isFinite(n) || n < 0) return { ok: false }
  return { ok: true, value: Math.round(n) }
}

export async function createZone(req: Request, res: Response) {
  const { warehouse_id, name, categories, code, max_pallets } = req.body as { warehouse_id?: string; name?: string; categories?: unknown; code?: string; max_pallets?: number | string | null }
  if (!warehouse_id || !name?.trim()) return fail(res, 'warehouse_id và name là bắt buộc')
  const mp = parseMaxPallets(max_pallets)
  if (!mp.ok) return fail(res, 'Pallet tối đa phải là số ≥ 0')
  const pc = parseCategories(categories)
  if (!pc.ok) return fail(res, pc.msg)
  const unknown = await unknownCategories(pc.value)
  if (unknown.length) return fail(res, `Loại kho không có trong danh mục: ${unknown.join(', ')}`)

  const reqUser = req.user
  if (reqUser?.warehouse_scope === 'ASSIGNED') {
    const allowed: string[] = reqUser.warehouse_ids ?? []
    if (!allowed.includes(warehouse_id)) return fail(res, 'Không có quyền thao tác trên kho này', 403)
  }
  if (!categoriesAllAllowed(req, pc.value)) return fail(res, CATEGORY_FORBIDDEN_MSG, 403)

  const t = new Date().toISOString()

  // Lấy tất cả code hiện có để tìm số thứ tự tiếp theo
  const { data: existing } = await supabase
    .from('WarehouseZone')
    .select('code, sort_order')
    .eq('warehouse_id', warehouse_id)
    .order('sort_order', { ascending: false })

  const nextSort = existing?.length ? (Number((existing[0] as any).sort_order ?? 0) + 1) : 1

  const usedCodes = new Set((existing ?? []).map((z: any) => String(z.code).toUpperCase()))

  // Mã do người dùng nhập (ưu tiên) — chuẩn hoá UPPER, bỏ khoảng trắng. Để trống → tự sinh Z01, Z02…
  // Trùng trong CÙNG kho → chặn (DB cũng có unique (warehouse_id, code)). Khác kho trùng nhau OK.
  const manualCode = String(code ?? '').toUpperCase().trim().replace(/\s+/g, '')
  let finalCode: string
  if (manualCode) {
    if (usedCodes.has(manualCode)) return fail(res, `Mã khu vực "${manualCode}" đã tồn tại trong kho này`, 409)
    finalCode = manualCode
  } else {
    let seq = nextSort
    let autoCode = `Z${String(seq).padStart(2, '0')}`
    while (usedCodes.has(autoCode)) {
      seq++
      autoCode = `Z${String(seq).padStart(2, '0')}`
    }
    finalCode = autoCode
  }

  const actorName = reqUser?.name || null
  const { data, error } = await supabase
    .from('WarehouseZone')
    .insert({
      id:           randomUUID(),
      warehouse_id,
      code:         finalCode,
      name:         name.trim(),
      categories:   pc.value,
      sort_order:   nextSort,
      max_pallets:  mp.value,
      created_by:   actorName,
      updated_by:   actorName,
      updated_at:   t,
    })
    .select(ZONE_COLS)
    .single()

  if (error) {
    if ((error as { code?: string }).code === '23505') return fail(res, `Mã khu vực "${finalCode}" đã tồn tại trong kho này`, 409)
    return fail(res, error.message, 500)
  }
  invalidatePutawayZones(warehouse_id)
  res.json({ success: true, data })
}

export async function updateZone(req: Request, res: Response) {
  const { id } = req.params
  // pick_rank/flow_type KHÔNG sửa ở đây — cấu hình slotting đi route riêng
  // PATCH /wms/slotting/zone-config/:id (quyền slotting.configure), tab Cài đặt trang Tối ưu vị trí
  const { name, categories, is_active, max_pallets } = req.body as { name?: string; categories?: unknown; is_active?: boolean; max_pallets?: number | string | null }

  const actor = req.user
  const { data: targetRaw } = await supabase.from('WarehouseZone').select('warehouse_id, code, name, categories, is_active').eq('id', id).single()
  if (!targetRaw) return fail(res, 'Không tìm thấy khu vực', 404)
  const target = targetRaw as { warehouse_id: string; code: string; name: string | null; categories: string[] | null; is_active: boolean | null }
  if (actor?.warehouse_scope === 'ASSIGNED') {
    const allowed: string[] = actor.warehouse_ids ?? []
    if (!allowed.includes(target.warehouse_id)) return fail(res, 'Không có quyền thao tác trên kho này', 403)
  }
  // Khu đang gắn loại ngoài scope → không được sửa (thao tác chạm cả loại không được cấp)
  if (!categoriesAllAllowed(req, target.categories)) return fail(res, CATEGORY_FORBIDDEN_MSG, 403)

  const updates: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: actor?.name || null }
  if (name !== undefined) updates.name = name.trim()
  let newCategories: string[] | null = null
  if (categories !== undefined) {
    const pc = parseCategories(categories)
    if (!pc.ok) return fail(res, pc.msg)
    const unknown = await unknownCategories(pc.value)
    if (unknown.length) return fail(res, `Loại kho không có trong danh mục: ${unknown.join(', ')}`)
    if (!categoriesAllAllowed(req, pc.value)) return fail(res, CATEGORY_FORBIDDEN_MSG, 403)
    updates.categories = pc.value
    newCategories = pc.value
  }
  if (is_active !== undefined) updates.is_active = is_active
  if (max_pallets !== undefined) {
    const mp = parseMaxPallets(max_pallets)
    if (!mp.ok) return fail(res, 'Pallet tối đa phải là số ≥ 0')
    updates.max_pallets = mp.value
  }

  // ST-46 (15/12): TẮT khu đang còn hàng ⇒ chặn (cùng luật "tắt ô đang dùng" của Vị trí). Khu tắt biến khỏi Tối ưu vị trí và
  // khỏi khu đích của luật cất hàng ABC, trong khi pallet vẫn nằm đó ⇒ bộ lập kế hoạch không thấy hàng của cả khu.
  if (is_active === false && target.is_active !== false) {
    const { count, error: cErr } = await zoneLivePallets(target.warehouse_id, target.code)
    if (cErr) return failRes(res, cErr)
    if ((count ?? 0) > 0) {
      return failRes(res, 409, 'ZONE_NOT_EMPTY',
        `Khu ${target.code} còn ${count} pallet còn hàng — chuyển hết hàng đi rồi mới tắt khu (khu tắt thì Tối ưu vị trí và luật cất hàng ABC không còn thấy khu này)`)
    }
  }

  // Cascade xuống vị trí TRƯỚC khi ghi khu: hỏng ở đây thì khu chưa đổi ⇒ bấm Lưu lại là chạy lại đủ (ghi khu trước rồi cascade
  // hỏng thì lần Lưu sau so "loại không đổi" và bỏ qua cascade — ô giữ loại cũ mãi).
  const newName = typeof updates.name === 'string' ? updates.name : null
  const catsChanged = !!newCategories && JSON.stringify(newCategories) !== JSON.stringify(target.categories ?? [])
  const renamed = newName != null && newName !== (target.name ?? '')
  if (catsChanged || renamed) {
    const cErr = await cascadeZoneToLocations(target.warehouse_id, target.code, {
      categories: catsChanged ? newCategories! : undefined,
      rename: renamed ? { from: target.name, to: newName! } : undefined,
    }, actor?.name || null)
    if (cErr) return failRes(res, cErr)
  }

  const { data, error } = await supabase
    .from('WarehouseZone')
    .update(updates)
    .eq('id', id)
    .select(ZONE_COLS)
    .single()

  if (error) return failRes(res, error)
  // Loại kho / bật-tắt khu đổi khu đích của luật cất hàng ABC ⇒ bỏ cache 5 phút (trước chỉ cửa cấu hình Tối ưu vị trí làm việc này)
  invalidatePutawayZones(target.warehouse_id)
  res.json({ success: true, data })
}

// Số pallet CÒN HÀNG nằm trên ô của khu (kể cả ô đã ngừng dùng) — một phép đếm cho cả cửa tắt khu lẫn cửa xoá khu.
async function zoneLivePallets(warehouseId: string, code: string) {
  return supabase.from('InventoryEntry')
    .select('id, Location!inner(warehouse_id, sub_code)', { count: 'exact', head: true })
    .eq('Location.warehouse_id', warehouseId).eq('Location.sub_code', code).gt('cartons_remaining', 0)
}

export async function deleteZone(req: Request, res: Response) {
  const { id } = req.params

  // maybeSingle + trả 404 khi không có: bản cũ bỏ qua cả khối gác khi `zone` rỗng rồi vẫn DELETE,
  // nên xoá khu vực KHÔNG CÓ THẬT trả về "thành công" (và id sai dạng thì rơi xuống 22P02 → 500).
  const { data: zone, error: findErr } = await supabase
    .from('WarehouseZone')
    .select('code, warehouse_id, categories')
    .eq('id', id)
    .maybeSingle()
  if (findErr) return fail(res, 'Mã khu vực không hợp lệ — màn hình có thể chưa tải xong', 400)
  if (!zone) return fail(res, 'Không tìm thấy khu vực — có thể đã bị xoá trước đó', 404)
  const z = zone as { code: string; warehouse_id: string; categories: string[] | null }

  {
    const deleteActor = req.user
    if (deleteActor?.warehouse_scope === 'ASSIGNED') {
      const allowed: string[] = deleteActor.warehouse_ids ?? []
      if (!allowed.includes(z.warehouse_id)) return fail(res, 'Không có quyền thao tác trên kho này', 403)
    }
    if (!categoriesAllAllowed(req, z.categories)) return fail(res, CATEGORY_FORBIDDEN_MSG, 403)

    // ST-C04 (15/12): chỉ đếm vị trí ĐANG DÙNG — xoá vị trí là xoá mềm (is_active = false), bản cũ đếm cả ô đã xoá nên khu từng có
    // vị trí thì KHÔNG BAO GIỜ xoá được dù làm đúng lời nhắn "xoá vị trí trước". Ô đã ngừng dùng giữ nguyên mã khu (lịch sử).
    const { count, error: lErr } = await supabase
      .from('Location')
      .select('id', { count: 'exact', head: true })
      .eq('warehouse_id', z.warehouse_id)
      .eq('sub_code', z.code)
      .eq('is_active', true)
    if (lErr) return failRes(res, lErr)
    if (count && count > 0) {
      return fail(res, `Khu vực này có ${count} vị trí đang dùng, không thể xóa. Xóa hoặc chuyển vị trí trước.`)
    }
    const { count: live, error: pErr } = await zoneLivePallets(z.warehouse_id, z.code)
    if (pErr) return failRes(res, pErr)
    if ((live ?? 0) > 0) return failRes(res, 409, 'ZONE_NOT_EMPTY', `Khu vực này còn ${live} pallet còn hàng — chuyển hết hàng đi rồi mới xoá khu`)
  }

  const { error } = await supabase.from('WarehouseZone').delete().eq('id', id)
  if (error) return fail(res, error.message, 500)
  invalidatePutawayZones(z.warehouse_id)
  res.json({ success: true })
}
