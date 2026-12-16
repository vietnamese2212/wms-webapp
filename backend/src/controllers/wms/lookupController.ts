import { Request, Response } from 'express'
import { maskServerMessage, fail as failPg } from '../../utils/response'
import { randomUUID } from 'crypto'
import { supabase } from '../../lib/supabase'
import { fetchAllRowsParallel, pgError } from '../../utils/pagination'
import { invalidateWhTypeMetaCache, getStorageConditionByCategory, type WhTypeMeta } from '../../utils/warehouseTypeMeta'

function fail(res: Response, message: string, status = 400) {
  // 5xx KHÔNG trả nguyên văn message (lộ tên bảng/cột PostgREST) — xem utils/response.ts
  return res.status(status).json({ success: false, error: { message: maskServerMessage(message, status, res) } })
}

/** meta của danh mục ĐIỀU KIỆN BẢO QUẢN (type='storage_condition', 24/09): nhãn tiếng Việt + dải nhiệt để hiển thị. */
export interface StorageConditionMeta { label?: string; temp_min?: number | null; temp_max?: number | null; badge_color?: string }
type LookupMeta = WhTypeMeta & StorageConditionMeta & { requires_recall?: boolean }

// meta = cờ hành vi per-giá-trị. Chỉ nhận đúng các key đã biết CỦA TỪNG DANH MỤC, ép kiểu — không cho
// client nhét jsonb tùy ý, và không để key của danh mục này lọt sang danh mục khác.
// ⚠️ THÊM DANH MỤC MỚI CÓ meta THÌ PHẢI KHAI KEY Ở ĐÂY: key lạ bị vứt ÂM THẦM (không lỗi, không cảnh
// báo) — đúng lớp lỗi "cột không khai là rơi khỏi raw" của bộ đọc ZSD02 (C36, 24/09).
function sanitizeMeta(raw: unknown, type?: string): LookupMeta | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const out: LookupMeta = {}
  if (typeof o.badge_color === 'string') out.badge_color = o.badge_color.trim()
  // Lý do trả hàng (26/10): mã = value, tên = label, bắt chọn đợt thu hồi = requires_recall
  if (type === 'return_reason') {
    if (typeof o.label === 'string') out.label = o.label.trim().slice(0, 60)
    if (typeof o.requires_recall === 'boolean') out.requires_recall = o.requires_recall
    return out
  }
  if (type === 'storage_condition') {
    if (typeof o.label === 'string') out.label = o.label.trim().slice(0, 60)
    const temp = (v: unknown): number | null | undefined => {
      if (v === null || v === '') return null
      const n = Number(v)
      return typeof v === 'number' || typeof v === 'string' ? (Number.isFinite(n) ? n : undefined) : undefined
    }
    const lo = temp(o.temp_min), hi = temp(o.temp_max)
    if (lo !== undefined) out.temp_min = lo
    if (hi !== undefined) out.temp_max = hi
    return out
  }
  if (typeof o.is_ncc_goods === 'boolean') out.is_ncc_goods = o.is_ncc_goods
  if (typeof o.requires_shelf_life === 'boolean') out.requires_shelf_life = o.requires_shelf_life
  if (typeof o.requires_pallet_per_ea === 'boolean') out.requires_pallet_per_ea = o.requires_pallet_per_ea
  if (typeof o.requires_ncc === 'boolean') out.requires_ncc = o.requires_ncc
  if (typeof o.batch_char === 'string') out.batch_char = o.batch_char.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 1)
  // Loại kho khai điều kiện bảo quản của hàng thuộc loại đó; chuỗi rỗng = gỡ khai (về "không ràng buộc").
  if (typeof o.storage_condition === 'string') out.storage_condition = o.storage_condition.trim() || null
  else if (o.storage_condition === null) out.storage_condition = null
  // Điều vận (26/09): hàng loại này đi kèm đơn (POSM) — không tính khi tách chuyến theo Loại kho
  if (typeof o.dispatch_follow === 'boolean') out.dispatch_follow = o.dispatch_follow
  return out
}

export async function listLookup(req: Request, res: Response) {
  const { type } = req.query as { type?: string }
  if (!type) return fail(res, 'type là bắt buộc')

  // select('*') thay vì liệt kê cột: không vỡ khi DB chưa apply migration thêm cột meta (deploy trước, apply sau)
  const { data, error } = await supabase
    .from('LookupValue')
    .select('*')
    .eq('type', type)
    .order('sort_order')
    .order('created_at')

  if (error) return fail(res, error.message, 500)
  res.json({ success: true, data })
}

export async function addLookup(req: Request, res: Response) {
  const { type, value, meta } = req.body as { type?: string; value?: string; meta?: unknown }
  if (!type || !value?.trim()) return fail(res, 'type và value là bắt buộc')

  const t = new Date().toISOString()
  const { data: existing } = await supabase
    .from('LookupValue')
    .select('id, sort_order')
    .eq('type', type)
    .order('sort_order', { ascending: false })
    .limit(1)

  const nextSort = existing?.length ? Number((existing[0] as any).sort_order ?? 0) + 1 : 1

  const actor = req.user?.name || null
  const { data, error } = await supabase
    .from('LookupValue')
    .insert({ id: randomUUID(), type, value: value.trim(), sort_order: nextSort, meta: sanitizeMeta(meta, type) ?? {}, created_at: t, updated_at: t, created_by: actor, updated_by: actor })
    .select('id, value, sort_order, meta, created_at, updated_at, created_by, updated_by')
    .single()

  if (error) {
    if (error.code === '23505') return fail(res, `"${value.trim()}" đã tồn tại`)
    return fail(res, error.message, 500)
  }
  if (type === 'warehouse_type') {
    invalidateWhTypeMetaCache()
    // LOẠI KHO LÀ DANH MỤC CHUNG (user chốt 21/08): tạo xong thì MỌI kho đều có loại này, setting
    // để trống = theo mặc định của từng kho. Thiếu bước này thì kho nào cũng phải tự khai lại.
    const whs = await fetchAllRowsParallel(() => supabase.from('Warehouse').select('id').order('id'))
    const rows = ((whs ?? []) as { id: string }[]).map(w => ({
      id: randomUUID(), warehouse_id: w.id, type_code: value.trim(),
      sort_order: nextSort, updated_at: t, updated_by: actor,
    }))
    for (let i = 0; i < rows.length; i += 500) {
      const { error: seedErr } = await supabase.from('warehouse_type_configs').insert(rows.slice(i, i + 500))
      if (seedErr) console.error('seed warehouse_type_configs:', seedErr.message)
    }
  }
  res.json({ success: true, data })
}

export async function updateLookup(req: Request, res: Response) {
  const { id } = req.params
  const { value, meta } = req.body as { value?: string; meta?: unknown }
  if (!value?.trim()) return fail(res, 'value là bắt buộc')
  const newValue = value.trim()

  const { data: cur } = await supabase.from('LookupValue').select('type, value').eq('id', id).maybeSingle()
  if (!cur) return fail(res, 'Không tìm thấy giá trị danh mục', 404)
  // CỬA NÀY LÀ CỦA LOẠI KHO. Bản cũ không lọc `type` nên quyền "Quản lý Loại kho" sửa/xoá được cả
  // ĐƠN VỊ TÍNH — đi vòng qua quyền `manage_unit`, và tệ hơn: nó không viết HOA giá trị như tab
  // ĐVT vẫn làm, nên mã hàng đang dùng đơn vị đó mất nhãn ngay (đo 06/09, gói QA 49 phép [44][45]).
  // Đơn vị tính có cửa riêng `/wms/lookup-unit/*` với guard "đang được N mã hàng dùng".
  if (cur.type === 'unit_of_measure') {
    return fail(res, 'Đơn vị tính phải sửa ở tab Đơn vị tính (Cài đặt WMS) — cửa này dành cho Loại kho', 403)
  }

  // Đổi TÊN loại kho = cascade RPC: tên đang lưu dạng text ở ~11 cột dữ liệu (Material/Location/
  // WarehouseZone/Employee.allowed_categories/SlotTemplate/DeliverySlot/TmsOrder/GDO/gate/
  // inbound_plan_lines/ProductionImport) — đổi lẻ danh mục sẽ để lại "tên ma" tàng hình dữ liệu.
  let renamed: Record<string, number> | null = null
  if (cur.type === 'warehouse_type' && newValue !== cur.value) {
    const { data: counts, error: rpcErr } = await supabase.rpc('rename_warehouse_type', {
      p_old: cur.value, p_new: newValue,
    })
    if (rpcErr) {
      if (rpcErr.code === '23505') return fail(res, `"${newValue}" đã tồn tại`)
      if (rpcErr.code === '42883') return fail(res, 'Chưa apply migration 20260710_warehouse_type_options — không thể đổi tên loại kho an toàn', 500)
      return fail(res, rpcErr.message, 500)
    }
    renamed = (counts ?? {}) as Record<string, number>
  }

  const patch: Record<string, unknown> = { value: newValue, updated_at: new Date().toISOString(), updated_by: req.user?.name || null }
  const cleanMeta = sanitizeMeta(meta, cur.type)
  if (cleanMeta) patch.meta = cleanMeta

  const { data, error } = await supabase
    .from('LookupValue')
    .update(patch)
    .eq('id', id)
    .select('id, value, sort_order, meta, created_at, updated_at, created_by, updated_by')
    .single()

  if (error) {
    if (error.code === '23505') return fail(res, `"${newValue}" đã tồn tại`)
    return fail(res, error.message, 500)
  }
  if (cur.type === 'warehouse_type') invalidateWhTypeMetaCache()
  res.json({ success: true, data: renamed ? { ...data, renamed } : data })
}

// Sắp xếp lại thứ tự (kéo-thả) — set sort_order theo vị trí mảng ids
export async function reorderLookup(req: Request, res: Response) {
  const { type, ids } = req.body as { type?: string; ids?: string[] }
  if (!type || !Array.isArray(ids) || ids.length === 0) return fail(res, 'type và ids là bắt buộc')

  const now = new Date().toISOString()
  const actor = req.user?.name || null
  const results = await Promise.all(
    ids.map((id, i) =>
      supabase
        .from('LookupValue')
        .update({ sort_order: i + 1, updated_at: now, updated_by: actor })
        .eq('id', id)
        .eq('type', type),
    ),
  )
  const err = results.find(r => r.error)?.error
  if (err) return fail(res, err.message, 500)
  res.json({ success: true })
}

// ─── Đơn vị tính (unit_of_measure) — tab RIÊNG, quyền manage_unit ────────────────
// type bị KHÓA CỨNG = 'unit_of_measure' để quyền manage_unit KHÔNG sửa được loại kho.
// meta = { role: base|entry|both, label?: tên tiếng Việt, measure?: true }. Base selector (Mã hàng) lấy role∈{base,both};
// Entry selector lấy role∈{entry,both}. Luật: 1 mã không cho Base = Entry (chặn ở materialController + FE).
// measure (28/11 — user: "Cho tự cấu hình đơn vị đo đi. Bởi ko thể phụ thuộc vào hard code đc nhé"): ĐƠN VỊ ĐO (kg, lít…) ⇒ số được
// lẻ, quy cách bao / thùng của mã dùng nó làm đơn vị gốc chỉ là GỢI Ý. Đổi cờ ⇒ trigger DB trg_lookup_unit_measure_sync chuyển các
// mã đó ngay trong cùng giao dịch (material_units_reclassify), chặn khi không chuyển trọn được. Đơn vị chỉ làm Entry thì cờ vô nghĩa.
const UNIT_ROLES = ['base', 'entry', 'both'] as const
type UnitRole = typeof UNIT_ROLES[number]
type UnitMeta = { role: UnitRole; label?: string; measure?: true }
function sanitizeUnitMeta(raw: unknown, prev?: unknown): UnitMeta {
  const o = (raw && typeof raw === 'object') ? raw as Record<string, unknown> : {}
  const p = (prev && typeof prev === 'object') ? prev as Record<string, unknown> : {}
  const r = typeof o.role === 'string' && (UNIT_ROLES as readonly string[]).includes(o.role) ? o.role as UnitRole : 'both'
  const label = typeof o.label === 'string' ? o.label.trim() : ''
  // Client không gửi measure (bản cũ) ⇒ GIỮ cờ đang có — bỏ sót key là tắt cờ là chuyển hàng trăm mã ÂM THẦM
  const measure = r !== 'entry' && (typeof o.measure === 'boolean' ? o.measure : p.measure === true)
  return { role: r, ...(label ? { label } : {}), ...(measure ? { measure: true as const } : {}) }
}
/** Mã hàng đang trỏ vào một đơn vị — base, entry hoặc quy cách gợi ý (cột TEXT, không có khoá ngoại kéo theo). */
async function unitMaterialUsage(code: string): Promise<number> {
  const [b, e, p] = await Promise.all([
    supabase.from('Material').select('id', { count: 'exact', head: true }).eq('base_unit', code),
    supabase.from('Material').select('id', { count: 'exact', head: true }).eq('entry_unit', code),
    supabase.from('Material').select('id', { count: 'exact', head: true }).eq('pack_unit', code),
  ])
  return (b.count ?? 0) + (e.count ?? 0) + (p.count ?? 0)
}

export async function addUnit(req: Request, res: Response) {
  const { value, meta } = req.body as { value?: string; meta?: unknown }
  if (!value?.trim()) return fail(res, 'Mã ĐVT là bắt buộc')
  const code = value.trim().toUpperCase()
  const t = new Date().toISOString()
  const { data: existing } = await supabase.from('LookupValue')
    .select('sort_order').eq('type', 'unit_of_measure').order('sort_order', { ascending: false }).limit(1)
  const nextSort = existing?.length ? Number((existing[0] as any).sort_order ?? 0) + 1 : 1
  const actor = req.user?.name || null
  const { data, error } = await supabase.from('LookupValue')
    .insert({ id: randomUUID(), type: 'unit_of_measure', value: code, sort_order: nextSort, meta: sanitizeUnitMeta(meta), created_at: t, updated_at: t, created_by: actor, updated_by: actor })
    .select('id, value, sort_order, meta, created_at, updated_at, created_by, updated_by').single()
  if (error) {
    if (error.code === '23505') return fail(res, `"${code}" đã tồn tại`)
    return failPg(res, error)
  }
  res.json({ success: true, data })
}

export async function updateUnit(req: Request, res: Response) {
  const { id } = req.params
  const { value, meta } = req.body as { value?: string; meta?: unknown }
  if (!value?.trim()) return fail(res, 'Mã ĐVT là bắt buộc')
  const { data: cur } = await supabase.from('LookupValue').select('type, value, meta').eq('id', id).maybeSingle()
  if (!cur || cur.type !== 'unit_of_measure') return fail(res, 'Không tìm thấy đơn vị tính', 404)
  const code = value.trim().toUpperCase()
  // ĐỔI TÊN đơn vị tính đang được mã hàng dùng: `Material.base_unit/entry_unit` lưu TEXT nên không
  // có gì kéo theo — mã hàng trỏ vào một mã đơn vị không còn tồn tại và mất nhãn tiếng Việt. Xoá
  // thì đã chặn (dưới), đổi tên thì chưa: cùng hậu quả mà chỉ một cửa có rào (gói QA 49 phép [38]).
  if (code !== cur.value) {
    const total = await unitMaterialUsage(cur.value)
    if (total > 0) {
      return fail(res, `ĐVT "${cur.value}" đang được ${total} mã hàng dùng — không đổi được MÃ. `
        + 'Muốn đổi cách gọi thì sửa ô Tên hiển thị; đổi mã thì phải cập nhật các mã hàng đó trước.', 409)
    }
  }
  // Không gửi `meta` thì GIỮ NGUYÊN vai trò + tên hiển thị đang có. Bản cũ ghi đè vô điều kiện nên
  // mỗi lần sửa mã mà quên kèm meta là đơn vị mất vai trò (entry → both) và mất tên tiếng Việt.
  const curMeta = (cur as { meta?: unknown }).meta ?? null
  const nextMeta = meta === undefined ? curMeta : sanitizeUnitMeta(meta, curMeta)
  const { data, error } = await supabase.from('LookupValue')
    .update({ value: code, meta: nextMeta, updated_at: new Date().toISOString(), updated_by: req.user?.name || null })
    .eq('id', id).select('id, value, sort_order, meta, created_at, updated_at, created_by, updated_by').single()
  if (error) {
    if (error.code === '23505') return fail(res, `"${code}" đã tồn tại`)
    // UNIT_RECLASSIFY_BLOCKED (đổi cờ Đơn vị đo mà có mã không chuyển trọn được) ⇒ 409 kèm câu của DB
    return failPg(res, error)
  }
  res.json({ success: true, data })
}

// GET /wms/lookup-unit/:id/measure-impact?measure=true|false — CHẠY THỬ đổi cờ Đơn vị đo: bao nhiêu mã hàng dùng đơn vị này làm đơn vị
// gốc sẽ được chuyển (thùng thật ⇄ quy cách gợi ý), mã nào chặn và vì sao. Không ghi gì — cùng hàm DB với lúc lưu thật (p_apply=false),
// nên con số báo trước không lệch với lúc lưu.
export async function unitMeasureImpact(req: Request, res: Response) {
  const { id } = req.params
  const measure = String(req.query.measure) === 'true'
  const { data: cur } = await supabase.from('LookupValue').select('type, value').eq('id', id).maybeSingle()
  if (!cur || cur.type !== 'unit_of_measure') return fail(res, 'Không tìm thấy đơn vị tính', 404)
  const { data, error } = await supabase.rpc('material_units_reclassify', { p_unit: cur.value, p_measure: measure, p_apply: false })
  if (error) return failPg(res, error)
  res.json({ success: true, data })
}

export async function deleteUnit(req: Request, res: Response) {
  const { id } = req.params
  const { data: cur } = await supabase.from('LookupValue').select('type, value').eq('id', id).maybeSingle()
  if (!cur || cur.type !== 'unit_of_measure') return fail(res, 'Không tìm thấy đơn vị tính', 404)
  // Chặn xóa ĐVT đang được dùng làm base_unit / entry_unit / quy cách gợi ý (BAO của đường trắng) của mã hàng → tránh mã mất đơn vị
  const total = await unitMaterialUsage(cur.value)
  if (total > 0) return fail(res, `ĐVT "${cur.value}" đang được ${total} mã hàng dùng — không thể xóa`, 409)
  const { error } = await supabase.from('LookupValue').delete().eq('id', id)
  if (error) return fail(res, error.message, 500)
  res.json({ success: true })
}

export async function reorderUnit(req: Request, res: Response) {
  const { ids } = req.body as { ids?: string[] }
  if (!Array.isArray(ids) || ids.length === 0) return fail(res, 'ids là bắt buộc')
  const now = new Date().toISOString()
  const actor = req.user?.name || null
  const results = await Promise.all(
    ids.map((id, i) => supabase.from('LookupValue')
      .update({ sort_order: i + 1, updated_at: now, updated_by: actor })
      .eq('id', id).eq('type', 'unit_of_measure')),
  )
  const err = results.find(r => r.error)?.error
  if (err) return fail(res, err.message, 500)
  res.json({ success: true })
}

/**
 * Đếm dữ liệu đang trỏ vào một Loại kho — phải soi ĐỦ MỌI chỗ một Loại kho có thể nằm.
 * Trước 27/07 chỉ soi Location/Material/WarehouseZone → xóa được trong khi Nhân sự (phạm vi
 * loại hàng), Khung giờ, Slot ngày, lệnh TMS… vẫn trỏ vào loại đã mất: dữ liệu mồ côi ÂM THẦM
 * (vd "Thùng": guard báo 2, thực tế còn 39 nhân sự + 174 khung giờ + 90 slot).
 * `skipWarehouseConfigs` cho ca "gỡ loại khỏi kho CUỐI CÙNG" — lúc đó chính dòng gán đang bị bỏ.
 */
export async function warehouseTypeUsage(v: string, opts?: { skipWarehouseConfigs?: boolean }) {
  {
    const one = (table: string, col: string) =>
      supabase.from(table).select('id', { count: 'exact', head: true }).eq(col, v)
    // Cột MẢNG: dùng contains (cs) thay vì eq
    const arr = (table: string, col: string) =>
      supabase.from(table).select('id', { count: 'exact', head: true }).contains(col, [v])
    // Cột CHUỖI GHÉP ('FG01+PM01' — chuyến chở lẫn, luật giao ≥1 chốt 30/07): `eq` KHÔNG khớp
    // phần tử bên trong ⇒ trước 21/08 xoá lọt loại vẫn đang được chuyến chở lẫn trỏ tới.
    // So theo từng ĐOẠN: đúng nó · đầu chuỗi · cuối chuỗi · giữa chuỗi.
    const joined = (table: string, col: string) =>
      supabase.from(table).select('id', { count: 'exact', head: true })
        .or(`${col}.eq.${v},${col}.like.${v}+%,${col}.like.%+${v},${col}.like.%+${v}+%`)

    const CHECKS: [string, () => PromiseLike<{ count: number | null; error?: { message: string } | null }>][] = [
      ['mã hàng',              () => one('Material', 'category')],
      // Vị trí/Khu vực/Nhật ký kiểm kê: cột MẢNG từ 27/07 (khu multi-loại)
      ['vị trí kho',           () => arr('Location', 'categories')],
      ['khu vực kho',          () => arr('WarehouseZone', 'categories')],
      ['nhân sự (phạm vi loại hàng)', () => arr('Employee', 'allowed_categories')],
      ['kho (quét tem thùng)', () => arr('Warehouse', 'carton_scan_categories')],
      ['khung giờ mẫu',        () => one('SlotTemplate', 'cargo_type')],
      ['slot ngày',            () => one('DeliverySlot', 'cargo_type')],
      ['lệnh vận chuyển',      () => joined('TmsOrder', 'warehouse_type')],
      ['chuyến xuất',          () => joined('GroupDeliveryOrder', 'warehouse_type')],
      // Cửa đặt lịch (giá trị ĐƠN, tách khỏi luật giao ≥1) + dòng kế hoạch xuất thô
      ['cửa đặt lịch (lệnh)',  () => one('TmsOrder', 'booking_category')],
      ['dòng kế hoạch xuất',   () => one('khvc_lines', 'booking_category')],
      // Loại kho mà các kho đang VẬN HÀNH (bảng gán 21/08) — xoá loại mà bỏ qua đây thì tập gán
      // + chiến thuật riêng của từng kho mồ côi ÂM THẦM (đúng lớp lỗi mà comment trên đã kể).
      // KHÔNG đếm `warehouse_type_configs`: từ 21/08 mọi kho đều có mọi loại nên dòng gán là MẶC
      // ĐỊNH, không phải bằng chứng "đang dùng" — đếm vào là không bao giờ xoá được loại nào.
      // Xoá loại sẽ dọn luôn các dòng gán (cascade thủ công trong deleteLookup).
      ['phiếu nhập',           () => one('ProductionImport', 'warehouse_type')],
      ['đăng ký cổng',         () => one('gate_registrations', 'warehouse_type')],
      ['dòng kế hoạch nhập',   () => one('inbound_plan_lines', 'warehouse_type')],
      ['lịch sử in tem',       () => one('PalletLabelPrint', 'category')],
      ['nhật ký kiểm kê',      () => arr('StocktakeLog', 'categories')],
      // ST-37 (15/12): bốn cột rename_warehouse_type có đổi mà cửa xoá không đếm ⇒ xoá loại để lại mã mồ côi
      // (cửa xuất chỉ nhận loại đã xoá thì mọi chuyến bị DOCK_CATEGORY_MISMATCH).
      ['cửa xuất / điểm đầu dãy (loại nhận)', () => arr('Location', 'serve_categories')],
      ['quy định date',        () => one('date_rule_master', 'category')],
      ['lệnh fill',            () => one('FillOrder', 'warehouse_type')],
      ['việc đối chiếu SAP',   () => joined('reconcile_tasks', 'warehouse_type')],
      ['kế hoạch tối ưu vị trí', () => arr('SlottingPlan', 'categories')],   // Gemini kiểm lại 16/12 (R3-01): đổi tên có đổi cột này, cửa xoá quên đếm
    ]
    const counts = await Promise.all(CHECKS.map(([, run]) => run()))
    // Đếm LỖI không phải là "không ai dùng" — coi 0 thì xoá lọt loại đang dùng
    const bad = counts.find(c => c.error)
    if (bad?.error) throw pgError(bad.error)
    const used = CHECKS
      .map(([label], i) => ({ label, n: counts[i].count ?? 0 }))
      .filter(x => x.n > 0)
    return { total: used.reduce((s, x) => s + x.n, 0), detail: used.map(x => `${x.label}: ${x.n}`).join(' · ') }
  }
}

export async function deleteLookup(req: Request, res: Response) {
  const { id } = req.params

  const { data: lk } = await supabase.from('LookupValue').select('value, type').eq('id', id).maybeSingle()
  if (!lk) return fail(res, 'Không tìm thấy giá trị danh mục', 404)
  // Cùng lý do với updateLookup: đây là cửa Loại kho. Xoá ĐVT ở đây bỏ qua guard "đang được N mã
  // hàng dùng" của tab ĐVT ⇒ mã hàng mất đơn vị gốc, đụng thẳng lõi số lượng (gói QA 49 phép [45]).
  if (lk.type === 'unit_of_measure') {
    return fail(res, 'Đơn vị tính phải xoá ở tab Đơn vị tính (Cài đặt WMS) — nơi có kiểm "đang được mã hàng nào dùng"', 403)
  }
  // Điều kiện bảo quản đang được Loại kho hoặc dòng xe khai ⇒ xoá là để lại mã mồ côi: hàng mất ràng
  // buộc nhiệt, xe khai phục vụ một mã không còn trong danh mục (đúng lớp lỗi "tên ma" của Loại kho).
  if (lk.type === 'storage_condition' && lk.value) {
    const v = lk.value as string
    const cats = [...(await getStorageConditionByCategory(true)).entries()].filter(([, c]) => c === v).map(([cat]) => cat)   // cửa GÁC đọc tươi, không tin cache 30 s của instance
    const [{ count: veh }, { count: locs }] = await Promise.all([
      supabase.from('vehicle_model').select('id', { count: 'exact', head: true }).contains('storage_conditions', [v]),
      supabase.from('Location').select('id', { count: 'exact', head: true }).eq('storage_condition', v),   // 26/09: ô khai riêng ĐK
    ])
    const used = cats.length + (veh ?? 0) + (locs ?? 0)
    if (used > 0) {
      const parts = [cats.length ? `${cats.length} Loại kho (${cats.join(', ')})` : '', veh ? `${veh} dòng xe` : '', locs ? `${locs} vị trí` : ''].filter(Boolean)
      return fail(res, `Điều kiện bảo quản "${v}" đang được dùng ở ${parts.join(' · ')} — gỡ khai ở đó trước khi xoá.`, 409)
    }
  }
  if (lk.type === 'warehouse_type' && lk.value) {
    const v = lk.value as string
    const { total, detail } = await warehouseTypeUsage(v)
    if (total > 0)
      return fail(res, `Loại kho "${v}" đang được dùng ở ${total} bản ghi — không thể xóa. Chi tiết: ${detail}`, 409)
    // Dọn dòng gán của MỌI kho (không dữ liệu nào dùng loại này nữa) — để lại là mồ côi
    const { error: cErr } = await supabase.from('warehouse_type_configs').delete().eq('type_code', v)
    if (cErr) return fail(res, cErr.message, 500)
  }

  const { error } = await supabase.from('LookupValue').delete().eq('id', id)
  if (error) return fail(res, error.message, 500)
  res.json({ success: true })
}
