import { qaHoldIds } from '../../services/qaStatus'
import { Request, Response } from 'express'
import { IN_SLOT_STATUSES } from '../../utils/slotOccupancy'
import { randomUUID } from 'crypto'
import * as XLSX from 'xlsx'
import { supabase } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { scopeCategoriesOf, categoriesAllAllowed, categoriesAnyAllowed, categoriesOrScopeFilter, CATEGORY_FORBIDDEN_MSG } from '../../utils/categoryScope'
import { fetchAllRowsParallel, fetchAllByIdChunks, isQueryTimeout, QUERY_TIMEOUT_MSG } from '../../utils/pagination'
import { safeFilterValue, safeSearch, searchLooksLikeInjection, normalizeSearchTerm, SEARCH_INVALID_MSG } from '../../utils/search'
import { parseSheetByHeader, expandMergedCells, readWorkbookSafe, BAD_EXCEL_MSG, type FieldDef } from '../../utils/excelHeader'
import { excelNumber } from '../../utils/excelNumber'
import { parseListParam } from '../../utils/httpQuery'
import { countLocationInUse, locationInUseError } from '../../services/locationInUse'
import { normalizeLocScan } from '../../utils/locationScan'
import { isPreflight, buildPreflight } from '../../utils/uploadPreflight'
import { loadPutawayContext, loadSlotFactsRaw, putawayTargetZones } from '../../services/putawayContext'
import { putawayBlock, putawayReason, putawayScore, putawayEnforces, parseLocationMaxMaterials, type PutawayLoc, type PutawayHint } from '../../utils/putaway'
import { locationUploadFields, type LocationUploadCells } from '../../utils/locationUpload'

// location_code = <tiền tố kho>_<khu>_<dãy>_<tầng>. Tiền tố = nmsx_code nếu có, không thì mã kho.
function buildLocationCode(prefix: string, subCode: string, row: string, shelf: string) {
  return [prefix, subCode, row, shelf].filter(Boolean).join('_')
}

// Warehouse-scope: NATIONAL = mọi kho (null), còn lại = danh sách kho được gán.
function scopeWhIds(req: Request): string[] | null {
  return req.user?.warehouse_scope === 'NATIONAL' ? null : (req.user?.warehouse_ids ?? [])
}
// Chặn 403 nếu vị trí (theo id) không thuộc kho trong phạm vi user. NATIONAL bỏ qua.
async function guardLocScope(req: Request, res: Response, locationId: string): Promise<boolean> {
  const scope = scopeWhIds(req)
  const cats = scopeCategoriesOf(req)
  if (scope === null && cats === null) return true
  const { data } = await supabase.from('Location').select('warehouse_id, categories').eq('id', locationId).maybeSingle()
  const row = data as { warehouse_id: string | null; categories: string[] | null } | null
  const wh = row?.warehouse_id ?? null
  if (scope !== null && (!wh || !scope.includes(wh))) { fail(res, 403, 'FORBIDDEN', 'Vị trí không thuộc kho trong phạm vi của bạn'); return false }
  // Scope Loại: MỌI loại của vị trí phải trong phạm vi (vị trí chưa gán loại → cho qua)
  if (!categoriesAllAllowed(req, row?.categories)) { fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG); return false }
  return true
}

// Cột tối thiểu cho dropdown chọn vị trí (view=lite): bỏ audit + join Kho + đếm tồn tổng.
// Giữ max_pallets/categories/slot_no_* vì picker Nhập kho & Slotting đọc.
const LOCATION_LITE_COLS =
  'id, location_code, warehouse_id, sub_code, sub_name, categories, row, shelf,' +
  // `max_materials` (trần số mã của ô, 26/08) đi cùng nhóm max_pallets/slot_no_*: picker Nhập kho
  // chấm luật cất hàng ngay trên danh sách nên phải có, không thì ô bị chặn vẫn hiện ★.
  'max_pallets, max_materials, is_active, requires_stocktake, is_pick_face, slot_no_in, slot_no_out, storage_condition'

// ─── Phân trang SERVER cho TRANG danh mục Vị trí kho ────────────────────────────────────────────
// 1 kho có thể vài nghìn vị trí (Bàu Bàng 1.517) — trước đây render hết + cộng tổng ở máy.
// Bộ lọc parse 1 CHỖ cho cả trang / tổng / gắn-cờ-hàng-loạt.
type LocListCtx = {
  whIds: string[] | null      // rỗng = ngoài phạm vi → trả rỗng
  category: string | null
  scopeCats: string[] | null
  tokens: string[] | null
  subs: string[] | null       // Khu vực kho (sub_code) — [] = có mặt nhưng rỗng ⇒ trả RỖNG
  // Các cờ đều BA TRẠNG THÁI: null = không lọc; true/false = chỉ có / chỉ chưa có cờ
  flag: boolean | null        // requires_stocktake (cần check hàng ngày)
  pickFace: boolean | null    // is_pick_face (vị trí nhặt lẻ)
  noIn: boolean | null        // slot_no_in (không đưa hàng vào — kho tạm/ngoài đường)
  noOut: boolean | null       // slot_no_out (không lấy hàng đi — hàng kẹt)
  inclInactive: boolean
  blocked: boolean
}
// Cờ 3 trạng thái qua query-string: vắng/rỗng = không lọc; '1'|'true'|true = có; còn lại = không.
const tri = (v: unknown): boolean | null =>
  v === undefined || v === '' || v === null ? null : (v === '1' || v === 'true' || v === true)

function getLocListCtx(req: Request, raw?: Record<string, unknown>): LocListCtx {
  const q = (raw ?? req.query) as Record<string, unknown>
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  const warehouseId = str(q.warehouse_id) || null
  const scope = scopeWhIds(req)
  let whIds: string[] | null = warehouseId ? [warehouseId] : null
  let blocked = false
  if (scope !== null) {
    const eff = warehouseId ? scope.filter(id => id === warehouseId) : scope
    blocked = eff.length === 0
    whIds = eff
  }
  const norm = normalizeSearchTerm(str(q.search)).trim()
  return {
    whIds, blocked,
    category: str(q.category) || null,
    scopeCats: scopeCategoriesOf(req),
    tokens: norm ? norm.split(/\s+/).filter(Boolean) : null,
    subs: parseListParam(q.zones),
    // nhận '1' | 'true' | true — cờ boolean qua query-string mỗi client serialize một kiểu
    flag: tri(q.flag),
    pickFace: tri(q.pick_face),
    noIn: tri(q.slot_no_in),
    noOut: tri(q.slot_no_out),
    inclInactive: q.include_inactive === '1' || q.include_inactive === 'true' || q.include_inactive === true,
  }
}
const locRpcParams = (c: LocListCtx) => ({
  p_wh_ids: c.whIds, p_category: c.category, p_scope_cats: c.scopeCats,
  p_tokens: c.tokens, p_flag: c.flag, p_pick_face: c.pickFace, p_subs: c.subs,
  p_slot_no_in: c.noIn, p_slot_no_out: c.noOut,
})

async function listLocationsPaged(req: Request, res: Response) {
  const q = req.query as Record<string, string | undefined>
  const page = Math.max(1, Number(q.page) || 1)
  const pageSize = Math.min(1000, Math.max(1, Number(q.page_size) || 200))
  const ctx = getLocListCtx(req)
  if (ctx.blocked) return ok(res, { rows: [], total: 0 })
  // RPC trả THẲNG dòng + used_slots (migration 20260729, p_with_rows) ⇒ 1 request thay vì 3.
  const { data, error } = await supabase.rpc('locations_page', {
    p_offset: (page - 1) * pageSize, p_limit: pageSize,
    ...locRpcParams(ctx), p_incl_inactive: ctx.inclInactive,
    p_with_rows: true,
  })
  if (error) throw error
  const p = (data ?? {}) as { rows?: unknown[]; total?: number }
  return ok(res, { rows: p.rows ?? [], total: p.total ?? 0 })
}

// GET /api/masterdata/locations/summary — 4 ô SummaryBand trên TOÀN BỘ bộ lọc (chỉ vị trí đang dùng)
export async function listLocationsSummary(req: Request, res: Response) {
  try {
    const ctx = getLocListCtx(req)
    if (ctx.blocked) return ok(res, { count: 0, capacity: 0, used: 0, full: 0 })
    const { data, error } = await supabase.rpc('locations_summary', locRpcParams(ctx))
    if (error) throw error
    return ok(res, data ?? {})
  } catch (e) {
    if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
    console.error(e); return fail(res, 500, 'SERVER_ERROR', 'Lỗi server')
  }
}

// Tập vị trí ĐANG ĐỂ DỞ đúng mã này (layer-1, còn tồn) — nguồn của gợi ý ★ "gom pallet".
// Hỏi DB trả về TẬP VỊ TRÍ chứ không kéo dòng tồn về đếm; trần 300 = trần id trên URL.
async function sameMaterialLocIds(materialId: string, warehouseId: string | null): Promise<string[]> {
  let q = supabase.from('InventoryEntry').select('location_id')
    .eq('material_id', materialId).eq('stack_layer', 1)
    .in('status', ['IN_STOCK', 'PARTIAL']).gt('cartons_remaining', 0)
    .not('location_id', 'is', null).limit(1000)
  if (warehouseId) q = q.eq('warehouse_id', warehouseId)
  const { data } = await q
  return [...new Set((data ?? []).map(r => (r as { location_id: string }).location_id))].slice(0, 300)
}

export async function listLocations(req: Request, res: Response) {
  try {
    const { warehouse_id, sub_code, active, category, material_id, view, search, limit } = req.query
    if (search && searchLooksLikeInjection(search)) return fail(res, 400, 'INVALID_SEARCH', SEARCH_INVALID_MSG)
    // limit=N (typeahead): chỉ N dòng đầu → không kéo cả nghìn vị trí về trình duyệt.
    // Trần 300 (17/08, trước là 200): picker cất hàng xin 300 để kho cỡ thường (Ba Vì 236 ô) thấy
    // TRỌN danh sách một lần — user báo "chỉ hiện vài vị trí, gõ tay mới ra ô khác" vì 50 dòng đầu
    // theo mã vị trí bị lọc Loại kho cắt gần hết. Kho nghìn ô vẫn cắt ở 300 + tìm server.
    const cap = Math.min(Math.max(Number(limit) || 0, 0), 300)
    // ids=... : tra NHÃN cho vị trí ĐANG CHỌN (khuôn useMaterialsByIds). Ô chọn tìm-trên-server chỉ
    // giữ 50 dòng khớp từ khoá HIỆN TẠI, nên value đang chọn phải có đường tra riêng — không thì
    // chip/ô in uuid thô và user tưởng mất dữ liệu (bài học nghiệm thu 29/07). Cap 300 = trần URL.
    const ids = parseListParam(req.query.ids, 300)

    // CỜ NGỮ NGHĨA (15/08) — trả TẬP vị trí mang cờ, thay vì để FE kéo CẢ KHO rồi tự `.filter()`.
    // Đo thật kho Bàu Bàng 1.517 vị trí: **1.030KB / 2,9s MỖI LẦN mở màn** (3 màn Kiểm kho +
    // tab cấu hình Slotting đều làm vậy) — và phần đắt nhất là `used_slots` (quét InventoryEntry
    // chunk 300 = 6 lượt round-trip) mà mấy màn đó KHÔNG dùng tới. Cờ nào cũng là tập CON có chủ
    // đích (vị trí cần kiểm / kho tạm / hàng kẹt), nên trả đủ tập là an toàn — khác hẳn "cả danh mục".
    // ⚠️ Thêm cờ lọc mới thì phải khai ở CẢ HAI nhánh (mảng ở đây + `locations_page` bên dưới).
    // Bắt được 17/08: `pick_face` chỉ có ở nhánh phân trang ⇒ gọi `?pick_face=1` KHÔNG có `page=`
    // trả về TOÀN BỘ vị trí của kho mà không báo gì — người gọi tưởng đã lọc (đo Ba Vì: xin tập ô
    // nhặt lẻ, nhận đủ 236 ô). Đúng lớp lỗi "lọc bị bỏ qua âm thầm" đã dính với chính cờ này ở FE
    // ngày 04/08.
    const flagStk   = tri(req.query.flag)          // requires_stocktake — "cần kiểm kê"
    const flagPick  = tri(req.query.pick_face)     // is_pick_face — vị trí nhặt lẻ
    const flagNoIn  = tri(req.query.slot_no_in)    // Slotting: kho tạm, không đưa hàng vào
    const flagNoOut = tri(req.query.slot_no_out)   // Slotting: hàng kẹt, không lấy hàng đi
    const byFlag = flagStk !== null || flagNoIn !== null || flagNoOut !== null || flagPick !== null

    // Scope kho: ASSIGNED chỉ thấy vị trí kho được gán — kể cả khi KHÔNG truyền warehouse_id
    // (vd Check vị trí để "tất cả kho" trước đây lộ toàn bộ vị trí mọi kho)
    const scope = scopeWhIds(req)
    let effective: string[] | null = null
    if (scope !== null) {
      effective = warehouse_id ? scope.filter(id => id === String(warehouse_id)) : scope
      if (effective.length === 0) return ok(res, [])
    }
    const scopeCats = scopeCategoriesOf(req)

    // Có ?page= → TRANG (trang danh mục Vị trí kho). Không có → giữ mode cũ trả MẢNG cho mọi
    // consumer khác (picker chọn vị trí, gợi ý vị trí theo mã hàng, Slotting…).
    if (req.query.page) return await listLocationsPaged(req, res)

    // Phân trang né cap ~1000 (>1000 vị trí thì list/dropdown mất vị trí)
    const buildQ = () => {
      let query = supabase
        .from('Location')
        .select(view === 'lite' || byFlag ? LOCATION_LITE_COLS : '*, warehouse:Warehouse(id, code, name), InventoryEntry(count)')
        .order('sub_code').order('row').order('shelf').order('id')
      if (ids) query = query.in('id', ids.slice(0, 300))   // cap 300 = trần id trên URL PostgREST
      // Sơ đồ kho (08/09): cửa/bãi/điểm đầu dãy cũng là Location (kind ≠ STORAGE) — KHÔNG đưa vào
      // ô chọn/gợi ý cất hàng (chúng không phải chỗ chứa). Ai cần thì hỏi ?kind= hoặc tra theo ids.
      else if (!req.query.kind) query = query.eq('kind', 'STORAGE')
      if (req.query.kind) query = query.eq('kind', String(req.query.kind))
      if (flagStk   !== null) query = query.eq('requires_stocktake', flagStk)
      if (flagPick  !== null) query = query.eq('is_pick_face', flagPick)
      if (flagNoIn  !== null) query = query.eq('slot_no_in', flagNoIn)
      if (flagNoOut !== null) query = query.eq('slot_no_out', flagNoOut)
      if (effective) {
        query = effective.length === 1 ? query.eq('warehouse_id', effective[0]) : query.in('warehouse_id', effective)
      } else if (warehouse_id) {
        query = query.eq('warehouse_id', String(warehouse_id))
      }
      if (sub_code) query = query.eq('sub_code', String(sub_code))
      if (active === 'true') query = query.eq('is_active', true)
      // category filter: vị trí NHẬN loại này (mảng chứa) OR null (vị trí chưa gán loại = dùng chung)
      if (category) query = (query as any).or(`categories.cs.{"${safeFilterValue(category)}"},categories.is.null`)
      // Scope Loại hàng: không truyền category → vẫn cắt theo allowed_categories (giao ≥1 loại; null vẫn hiện)
      if (scopeCats) query = (query as any).or(categoriesOrScopeFilter('categories', scopeCats))
      // Tìm BỎ DẤU trên cột chuẩn-hoá (mã vị trí + mã khu + tên khu)
      if (search) query = query.ilike('search_norm', `%${safeSearch(normalizeSearchTerm(search))}%`)
      return query
    }
    let data: Record<string, unknown>[]
    if (cap > 0) {
      // Ô chọn tìm-trên-server chỉ lấy `cap` dòng ĐẦU theo thứ tự mã vị trí. Với picker Nhập kho
      // (có material_id) thì vị trí ★ "đang để dở cùng mã" gần như CHẮC CHẮN nằm ngoài 50 dòng đầu
      // ⇒ mất gợi ý gom pallet. Nên khi có material_id: lấy nhóm ★ TRƯỚC (theo tập vị trí đang
      // chứa mã đó) rồi bù danh sách thường cho đủ. 2 truy vấn nhỏ, vẫn rẻ hơn nhiều so với kéo
      // cả kho (Bàu Bàng 1.517 vị trí = 616KB + hàng chục round-trip tính used_slots).
      // Cùng lý do đó, KHU ĐÍCH của chiến thuật ABC cũng phải được nạp TRƯỚC khi cắt: khu đích
      // nằm cuối bảng chữ cái thì bị `limit` cắt gần hết, tức chiến thuật ABC gợi ý vào khu mà
      // picker không hề hiện (đo 17/08 Ba Vì band C = TP3: limit=200 lọt 6/41 vị trí TP3).
      const whForZones = effective?.length === 1 ? effective[0] : (warehouse_id ? String(warehouse_id) : null)
      const [recIds, bandZones] = await Promise.all([
        material_id ? sameMaterialLocIds(String(material_id), warehouse_id ? String(warehouse_id) : null) : Promise.resolve([]),
        material_id ? putawayTargetZones(whForZones, String(material_id)) : Promise.resolve([]),
      ])
      const rec: Record<string, unknown>[] = []
      if (recIds.length) {
        const { data: r, error } = await buildQ().in('id', recIds.slice(0, 300)).limit(cap)
        if (error) throw error
        rec.push(...((r ?? []) as unknown as Record<string, unknown>[]))
      }
      if (bandZones.length) {
        const { data: z, error } = await buildQ().in('sub_code', bandZones.slice(0, 100)).limit(cap)
        if (error) throw error
        rec.push(...((z ?? []) as unknown as Record<string, unknown>[]))
      }
      const { data: page, error } = await buildQ().limit(cap)
      if (error) throw error
      // rec gộp 2 nguồn (★ cùng mã + khu đích ABC) nên tự nó có thể TRÙNG — khử trước, không thì
      // một vị trí hiện 2 dòng trong ô chọn.
      const seen = new Set<string>()
      const recUniq = rec.filter(l => !seen.has(l.id as string) && seen.add(l.id as string))
      data = [...recUniq, ...((page ?? []) as unknown as Record<string, unknown>[]).filter(l => !seen.has(l.id as string))]
    } else {
      data = await fetchAllRowsParallel(buildQ) as unknown as Record<string, unknown>[]
    }

    // Hỏi theo CỜ = chỉ cần biết "vị trí nào mang cờ" (id + mã) → trả thẳng, KHÔNG quét
    // InventoryEntry tính used_slots (chunk 300 = phần đắt nhất của endpoint này).
    if (byFlag) return ok(res, data ?? [])

    // used_slots + "đang để dở cùng mã": HỎI DB TRẢ SỐ (RPC putaway_slot_facts), không kéo dòng
    // tồn về đếm. Trước đây 2 vòng quét InventoryEntry riêng — Bàu Bàng 1.517 vị trí kéo về
    // 15.009 dòng chỉ để đếm; nay tối đa 1.517 dòng, mỗi ô một dòng.
    const locIdsAll = (data ?? []).map((l: Record<string, unknown>) => l.id as string)
    const matId = material_id ? String(material_id) : null

    // Picker CẤT HÀNG ⇒ chấm ★ / lý do chặn theo quy tắc của kho; danh sách thường chỉ cần
    // used_slots, khỏi nạp cấu hình kho.
    // `putaway=1` cho picker KHÔNG biết trước mã hàng — Chuyển vị trí hàng loạt chọn được pallet
    // NHIỀU MÃ, mà suy "có material_id ⇒ là picker cất hàng" thì đúng ca đó picker KHÔNG hiện gì
    // (không "cấm nhập", không "đã đầy"), người dùng chọn xong bấm Chuyển mới ăn 422. Thiếu mã thì
    // các luật phụ thuộc mã tự im (NCC/trộn date cần dữ liệu của pallet), còn luật của Ô vẫn chấm.
    const wantPutaway = !!matId || req.query.putaway === '1'
    const whForRules = effective?.length === 1 ? effective[0] : (warehouse_id ? String(warehouse_id) : null)
    const ctx = wantPutaway && locIdsAll.length > 0
      ? await loadPutawayContext({
          warehouseId: whForRules,
          locIds: locIdsAll,
          incoming: { material_id: matId ?? '', ncc_id: req.query.ncc_id ? String(req.query.ncc_id) : null },
        })
      : null
    const rawFacts = ctx ? null : (locIdsAll.length > 0 ? await loadSlotFactsRaw(locIdsAll, null, false) : [])
    const usedCount = new Map<string, number>()
    if (ctx) for (const [id, f] of ctx.facts) usedCount.set(id, f.pallets)
    else for (const r of rawFacts ?? []) usedCount.set(r.location_id, Number(r.pallets ?? 0))

    const withUsage = (data ?? []).map((loc: Record<string, unknown>) => {
      const { InventoryEntry, ...rest } = loc
      const id = rest.id as string
      const row: Record<string, unknown> = {
        ...rest,
        _count: { inventory_entries: Array.isArray(InventoryEntry) ? ((InventoryEntry[0] as { count: number })?.count ?? 0) : 0 },
        used_slots: usedCount.get(id) ?? 0,
        has_same_material: false,
      }
      if (ctx) {
        const f = ctx.factsOf(id)
        const l: PutawayLoc = {
          id,
          sub_code:     rest.sub_code     as string | null,   // chiến thuật ABC chấm theo KHU
          max_pallets:  rest.max_pallets  as number | null,
          slot_no_in:   rest.slot_no_in   as boolean | null,
          is_pick_face: rest.is_pick_face as boolean | null,
          // Trần số mã của ô (26/08) — thiếu dòng này thì picker vẫn đánh ★ cho ô đã đủ mã rồi
          // cửa ghi mới chặn: người quét bị "gợi ý xong lại từ chối", đúng lớp lỗi tệ nhất ở đây.
          max_materials: rest.max_materials as number | null,
        }
        row.has_same_material = f.sameMaterial
        // FE CHỈ hiển thị khối này, KHÔNG tự tính lại (luật một nguồn — utils/putaway.ts)
        const blocked = putawayBlock(l, f, ctx.incoming, ctx.rules)
        row.putaway = {
          blocked,
          reason:  putawayReason(l, f, ctx.incoming, ctx.rules, ctx.abc),
          enforced: blocked != null && putawayEnforces(ctx.rules, blocked),
        } satisfies PutawayHint
        row._score = putawayScore(l, f, ctx.incoming, ctx.rules, ctx.abc)
      }
      return row
    })

    // Sắp xếp theo quy tắc cất hàng: ★ lên đầu, ô bị chặn xuống cuối, còn lại giữ nguyên thứ tự
    // gốc (mã vị trí) — sort ỔN ĐỊNH nên hai ô cùng điểm không nhảy chỗ giữa các lần gõ.
    if (ctx) {
      withUsage.sort((a, b) => (a._score as number) - (b._score as number))
      for (const r of withUsage) delete r._score
    }

    ok(res, withUsage)
  } catch (e) {
    if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
    console.error(e); fail(res, 500, 'SERVER_ERROR', 'Lỗi server')
  }
}

// ─── QUÉT TEM VỊ TRÍ ────────────────────────────────────────────────────────────────────────────
// GET /masterdata/locations/resolve?code=&warehouse_id=&material_id=&putaway=1
// Tra ĐÚNG MỘT vị trí theo mã quét từ tem (user chốt 21/08: mọi chỗ chọn vị trí đều quét được).
//
// Vì sao KHÔNG dùng lại `?search=` của listLocations: search là `ilike %…%` trên `search_norm`
// (gồm cả mã khu + TÊN khu) nên một phát quét có thể ra nhiều dòng, và "dòng đầu tiên" thì phụ
// thuộc thứ tự sắp xếp — quét tem ô `B_TP1_5_T1` mà nhận về `B_TP1_5_T10` là pallet đi sai ô mà
// không ai biết. Ở đây bắt buộc khớp TRỌN mã: 1 dòng thì nhận, nhiều dòng thì báo mơ hồ.
//
// Trả về CÙNG HÌNH DẠNG với một dòng của listLocations (`used_slots` + khối `putaway`) để màn quét
// hiện y nguyên nhãn "đã đầy / không đưa hàng vào / ★ đang để dở cùng mã" như khi bấm chọn tay —
// luật một nguồn, FE không tự chấm lại.
export async function resolveLocation(req: Request, res: Response) {
  try {
    const code = normalizeLocScan(req.query.code)
    if (!code) return fail(res, 400, 'MISSING_CODE', 'Chưa có mã vị trí để tra')
    if (searchLooksLikeInjection(code)) return fail(res, 400, 'INVALID_SEARCH', SEARCH_INVALID_MSG)

    const warehouseId = req.query.warehouse_id ? String(req.query.warehouse_id) : null
    const scope = scopeWhIds(req)
    let effective: string[] | null = null
    if (scope !== null) {
      effective = warehouseId ? scope.filter(id => id === warehouseId) : scope
      if (effective.length === 0) {
        return fail(res, 404, 'LOCATION_NOT_FOUND', `Không tìm thấy vị trí "${code}" trong phạm vi kho của bạn`)
      }
    }
    type LocRow = {
      id: string; location_code: string; warehouse_id: string | null
      sub_code: string | null; max_pallets: number | null; categories: string[] | null
      slot_no_in: boolean | null; is_pick_face: boolean | null; is_active: boolean | null
      max_materials: number | null; kind: string | null
    }

    // Khoanh SQL bằng đúng MỘT kho (nếu người gọi khai) rồi CẮT SCOPE TRONG JS trên vài dòng khớp
    // mã. Cố ý không nhồi cả danh sách kho/loại vào URL: một phát quét chỉ có thể khớp vài dòng,
    // nên lọc trong JS vừa đúng vừa khỏi dính 2 trần đã biết (id-list-url-limits + cap 1000).
    const inScope = (rows: LocRow[]) => rows.filter(l =>
      (!effective || (l.warehouse_id != null && effective.includes(l.warehouse_id)))
      && categoriesAnyAllowed(req, l.categories))
    const buildQ = () => {
      const q = supabase.from('Location').select(LOCATION_LITE_COLS + ', kind')
      return warehouseId ? q.eq('warehouse_id', warehouseId) : q
    }
    // Vòng 1 — khớp CHÍNH XÁC (ilike không wildcard = bỏ qua hoa/thường, giữ nguyên dấu).
    // limit 50 (không phải 5): cắt scope làm ở JS nên phải chắc dòng THUỘC scope không bị `limit`
    // gạt ra trước khi lọc — mã vị trí gần như duy nhất nên 50 là dư sức.
    const { data: exact, error: e1 } = await buildQ().ilike('location_code', safeSearch(code)).limit(50)
    if (e1) throw e1
    let rows = inScope((exact ?? []) as unknown as LocRow[])

    // Vòng 2 — tem in KHÔNG DẤU (máy in nhãn thiếu font tiếng Việt là chuyện thường). So trên cột
    // chuẩn-hoá bỏ dấu rồi lọc lại trong JS để chỉ nhận đúng MÃ: `search_norm` còn chứa tên khu,
    // không lọc lại thì quét "TP1" ra cả trăm ô.
    if (rows.length === 0) {
      const norm = normalizeSearchTerm(code)
      const { data: fuzzy, error: e2 } = await buildQ().ilike('search_norm', `%${safeSearch(norm)}%`).limit(200)
      if (e2) throw e2
      rows = inScope((fuzzy ?? []) as unknown as LocRow[]).filter(l => normalizeSearchTerm(l.location_code) === norm)
    }

    if (rows.length === 0) {
      return fail(res, 404, 'LOCATION_NOT_FOUND',
        `Không tìm thấy vị trí "${code}"${warehouseId ? ' trong kho này' : ''}`)
    }
    // ST-46 (15/12): mọi màn gọi cửa này quét Ô ĐỂ CẤT HÀNG (nhập, ô hạ fill, ô để phần còn lại). Cửa / điểm đầu dãy trên Sơ đồ
    // kho cũng là dòng Location nhưng không phải ô chứa — danh sách chọn ô đã lọc STORAGE, cửa quét thì chưa ⇒ quét tem cửa là
    // cất được pallet vào cửa. Nói rõ là cửa, không báo "không tìm thấy" (404 làm màn cha hiểu là tem pallet).
    const storageRows = rows.filter(l => (l.kind ?? 'STORAGE') === 'STORAGE')
    if (storageRows.length === 0) {
      return fail(res, 422, 'LOCATION_NOT_STORAGE',
        `Mã "${rows[0].location_code}" là cửa / điểm đầu dãy trên Sơ đồ kho — không phải ô chứa hàng`)
    }
    rows = storageRows
    // Cùng một mã ở 2 kho (chưa chọn kho) → KHÔNG tự đoán, bắt chọn kho. Đoán sai = pallet nhảy kho.
    if (rows.length > 1) {
      return fail(res, 409, 'LOCATION_AMBIGUOUS',
        `Mã "${code}" đang có ở ${rows.length} kho — chọn kho trước khi quét`)
    }

    const loc = rows[0]
    // Ô ngưng sử dụng VẪN trả về (kèm `is_active:false`) để màn quét nói đúng "ô này đã ngưng sử
    // dụng" thay vì "không tìm thấy" — người quét đứng trước tem thật, báo không-tìm-thấy là bắt họ
    // quét lại vô ích. Chặn chọn là việc của FE + của các cửa ghi.
    const matId = req.query.material_id ? String(req.query.material_id) : null
    const wantPutaway = !!matId || req.query.putaway === '1'
    const row: Record<string, unknown> = { ...loc, has_same_material: false }

    if (wantPutaway) {
      const ctx = await loadPutawayContext({
        warehouseId: loc.warehouse_id,
        locIds: [loc.id],
        incoming: { material_id: matId ?? '', ncc_id: req.query.ncc_id ? String(req.query.ncc_id) : null },
      })
      const f = ctx.factsOf(loc.id)
      const l: PutawayLoc = {
        id: loc.id, sub_code: loc.sub_code, max_pallets: loc.max_pallets,
        slot_no_in: loc.slot_no_in, is_pick_face: loc.is_pick_face, max_materials: loc.max_materials,
      }
      const blocked = putawayBlock(l, f, ctx.incoming, ctx.rules)
      row.used_slots = f.pallets
      row.has_same_material = f.sameMaterial
      row.putaway = {
        blocked,
        reason: putawayReason(l, f, ctx.incoming, ctx.rules, ctx.abc),
        enforced: blocked != null && putawayEnforces(ctx.rules, blocked),
      } satisfies PutawayHint
    } else {
      const facts = await loadSlotFactsRaw([loc.id], null, false)
      row.used_slots = Number(facts?.[0]?.pallets ?? 0)
    }
    ok(res, row)
  } catch (e) {
    if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
    console.error(e); fail(res, 500, 'SERVER_ERROR', 'Lỗi server')
  }
}

// GET /masterdata/locations/:id/contents — "Ô này đang chứa GÌ" (user yêu cầu 17/08).
// Người cất hàng nhìn ★/used-slots vẫn phải đoán: cùng mã hay khác mã? date nào? có pallet QA giữ
// không? Trả bản GỌN gom theo MÃ (không trả từng pallet — ô nặng nhất staging 69 mã / hàng trăm
// pallet) và CHỈ cho MỘT vị trí (1 request khi người dùng chọn, không phải mỗi lần gõ phím).
export async function getLocationContents(req: Request, res: Response) {
  try {
    const id = req.params.id
    if (!(await guardLocScope(req, res, id))) return
    const { data: locRaw } = await supabase.from('Location')
      .select('id, location_code, max_pallets, categories, is_pick_face, slot_no_in')
      .eq('id', id).maybeSingle()
    const loc = locRaw as { id: string; location_code: string; max_pallets: number | null
                            categories: string[] | null; is_pick_face: boolean | null; slot_no_in: boolean | null } | null
    if (!loc) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy vị trí')

    // Cùng ĐỊNH NGHĨA "đang chiếm chỗ" với putaway_slot_facts / used_slots (lớp 1, còn tồn) —
    // lệch định nghĩa là hai màn nói hai số rồi người dùng mất tin.
    type Ent = {
      material_id: string; pallet_code: string | null; status: string
      qa_status_id: string | null; cartons_remaining: number; production_date: string | null; expiry_date: string | null
    }
    // "QA giữ" = trạng thái cách ly HOẶC cờ QA khác OK (services/qaStatus) — 22/12: chỉ đọc trạng thái thì pallet mang cờ X hiện như hàng tốt
    const qaHold = await qaHoldIds()
    const held = (e: Ent) => e.status === 'QUARANTINE' || (!!e.qa_status_id && qaHold.has(e.qa_status_id))
    const ents = await fetchAllRowsParallel(() => supabase.from('InventoryEntry')
      .select('material_id, pallet_code, status, qa_status_id, cartons_remaining, production_date, expiry_date')
      .eq('location_id', id).eq('stack_layer', 1)
      .in('status', IN_SLOT_STATUSES)   // pallet đang nhặt lẻ cũng đang nằm ở ô (ST-03)
      .gt('cartons_remaining', 0).order('material_id')) as unknown as Ent[]

    const live = ents.filter(e => e.status !== 'QUARANTINE')
    type Grp = { material_id: string; pallets: number; qty_base: number
                 date_min: string | null; date_max: string | null; date_kind: 'HSD' | 'NSX' | null; qa_hold: number }
    const byMat = new Map<string, Grp>()
    for (const e of ents) {
      const g: Grp = byMat.get(e.material_id)
        ?? { material_id: e.material_id, pallets: 0, qty_base: 0, date_min: null, date_max: null, date_kind: null, qa_hold: 0 }
      g.pallets += 1
      g.qty_base += Number(e.cartons_remaining ?? 0)
      if (held(e)) g.qa_hold += 1
      // Ngày để người cất so "hàng trong ô cũ hay mới hơn pallet mình cầm" — ưu tiên HSD tường minh
      // (tem V2), không có thì NSX. Trả kèm date_kind để FE in ĐÚNG CHỮ, khỏi đoán theo nguyên tắc
      // luân chuyển của kho (đoán sai là dán nhãn HSD lên một cái ngày sản xuất). Chỉ để HIỂN THỊ —
      // luật trộn date vẫn nằm ở BE lúc quét.
      const kind: 'HSD' | 'NSX' | null = e.expiry_date ? 'HSD' : e.production_date ? 'NSX' : null
      const d = e.expiry_date ?? e.production_date
      if (d) {
        if (!g.date_min || d < g.date_min) g.date_min = d
        if (!g.date_max || d > g.date_max) g.date_max = d
        // Ô trộn cả 2 kiểu (hàng cũ chưa có HSD tường minh) → ghi 'HSD' vì đó là mốc rõ nghĩa hơn
        g.date_kind = g.date_kind === null ? kind : (g.date_kind === kind ? kind : 'HSD')
      }
      byMat.set(e.material_id, g)
    }
    type MatLite = { id: string; material_code: string; short_name: string | null
                     base_unit: string | null; entry_unit: string | null; units_per_carton: number | null }
    const mats = await fetchAllByIdChunks([...byMat.keys()], chunk => supabase.from('Material')
      .select('id, material_code, short_name, base_unit, entry_unit, units_per_carton').in('id', chunk)) as unknown as MatLite[]
    const matById = new Map(mats.map(m => [m.id, m]))
    const rows = [...byMat.values()]
      .map(g => ({
        ...g,
        material_code: matById.get(g.material_id)?.material_code ?? null,
        short_name:    matById.get(g.material_id)?.short_name ?? null,
        base_unit:     matById.get(g.material_id)?.base_unit ?? null,
        units_per_carton: matById.get(g.material_id)?.units_per_carton ?? null,
        entry_unit:    matById.get(g.material_id)?.entry_unit ?? null,
      }))
      .sort((a, b) => b.pallets - a.pallets)

    return ok(res, {
      location_code: loc.location_code,
      max_pallets: loc.max_pallets ?? 0,
      pallets: live.length,                       // = used_slots (không tính pallet QA giữ)
      qa_hold: ents.filter(held).length,
      materials: rows,
    })
  } catch (e) {
    if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
    console.error(e); return fail(res, 500, 'SERVER_ERROR', 'Lỗi server')
  }
}

export async function listSubGroups(req: Request, res: Response) {
  try {
    const { warehouse_id } = req.query
    if (!warehouse_id) return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu warehouse_id')
    const zoneScope = scopeWhIds(req)
    if (zoneScope !== null && !zoneScope.includes(String(warehouse_id))) return ok(res, [])

    // Phân trang (kho lớn >1000 vị trí → sót khu)
    const data = await fetchAllRowsParallel(() => supabase
      .from('Location')
      .select('sub_code, sub_name, sub_type')
      .eq('warehouse_id', String(warehouse_id))
      .eq('is_active', true)
      .order('sub_code').order('id'))

    const groupMap = new Map<string, { sub_code: string; sub_name: string | null; sub_type: string | null; location_count: number }>()
    for (const loc of data ?? []) {
      const key = loc.sub_code
      if (!groupMap.has(key)) groupMap.set(key, { sub_code: loc.sub_code, sub_name: loc.sub_name, sub_type: loc.sub_type, location_count: 0 })
      groupMap.get(key)!.location_count++
    }
    ok(res, Array.from(groupMap.values()))
  } catch (e) {
    if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
    console.error(e); fail(res, 500, 'SERVER_ERROR', 'Lỗi server')
  }
}

export async function getLocation(req: Request, res: Response) {
  try {
    if (!(await guardLocScope(req, res, req.params.id))) return
    const { data: loc, error } = await supabase
      .from('Location').select('*, warehouse:Warehouse(id, code, name)').eq('id', req.params.id).maybeSingle()
    if (error) throw error
    if (!loc) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy vị trí')

    const { data: entries, error: entErr } = await supabase
      .from('InventoryEntry')
      .select('*, material:Material(id, material_code, short_name)')
      .eq('location_id', req.params.id)
      .in('status', ['IN_STOCK', 'PARTIAL'])
      .gt('cartons_remaining', 0) // pallet tồn=0 không còn nằm ở vị trí
      .order('stack_layer')
    if (entErr) throw entErr

    ok(res, { ...loc, inventory_entries: entries ?? [] })
  } catch (e) {
    if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
    console.error(e); fail(res, 500, 'SERVER_ERROR', 'Lỗi server')
  }
}

/** ĐK bảo quản RIÊNG của ô (26/09, user: "trong kho RM01 có thể có cả kho lạnh, thường — mặc định theo loại kho").
 *  `null`/'' = theo Loại kho; còn lại phải là mã trong danh mục ĐK bảo quản (Cài đặt WMS → ĐK bảo quản). Một bộ đọc
 *  cho Thêm · Sửa · khai hàng loạt — hai cửa cùng một cột mà khác luật là mẫu lỗi hay gặp nhất. */
async function parseStorageCondition(v: unknown): Promise<{ value: string | null } | { error: string }> {
  if (v === null || v === '' || v === undefined) return { value: null }
  if (typeof v !== 'string') return { error: 'Điều kiện bảo quản không hợp lệ' }
  const code = v.trim()
  const { data } = await supabase.from('LookupValue').select('value').eq('type', 'storage_condition').eq('value', code).maybeSingle()
  if (!data) return { error: `Điều kiện bảo quản "${code}" không có trong danh mục (Cài đặt WMS → ĐK bảo quản)` }
  return { value: code }
}

export async function createLocation(req: Request, res: Response) {
  try {
    const { warehouse_id, sub_code, sub_name, sub_type, row, shelf, max_pallets } = req.body
    if (!warehouse_id || !sub_code || !row)
      return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu warehouse_id, sub_code hoặc row')
    const maxMat = parseLocationMaxMaterials(req.body.max_materials)
    if ('error' in maxMat) return fail(res, 400, 'VALIDATION_ERROR', maxMat.error)
    const cond = await parseStorageCondition(req.body.storage_condition)
    if ('error' in cond) return fail(res, 400, 'VALIDATION_ERROR', cond.error)
    // Sức chứa ÂM = tắt lá chắn quá tải (RPC chỉ kiểm khi > 0) — xem ghi chú ở updateLocation
    if (max_pallets !== undefined && max_pallets !== null && max_pallets !== ''
        && (!Number.isFinite(Number(max_pallets)) || Number(max_pallets) < 0))
      return fail(res, 400, 'VALIDATION_ERROR', 'Sức chứa phải là số không âm (0 = không giới hạn)')
    const scope = scopeWhIds(req)
    if (scope !== null && !scope.includes(String(warehouse_id)))
      return fail(res, 403, 'FORBIDDEN', 'Không thể tạo vị trí ở kho ngoài phạm vi của bạn')

    const { data: wh, error: whErr } = await supabase
      .from('Warehouse').select('code, nmsx_code').eq('id', warehouse_id).maybeSingle()
    if (whErr) throw whErr
    if (!wh) return fail(res, 404, 'NOT_FOUND', 'Kho không tồn tại')

    const prefix = (wh.nmsx_code && String(wh.nmsx_code).trim()) || wh.code
    const location_code = buildLocationCode(
      prefix,
      String(sub_code).trim().toUpperCase(),
      String(row).trim(),
      String(shelf ?? '').trim()
    )

    // KHU LÀ CHUẨN (27/07): Loại của vị trí KẾ THỪA từ WarehouseZone — không nhận từ body.
    // Khu chưa khai → chặn (khớp luật upload), tránh vị trí mồ côi loại.
    const subUpper = String(sub_code).trim().toUpperCase()
    const { data: zone } = await supabase.from('WarehouseZone')
      .select('name, categories').eq('warehouse_id', warehouse_id).eq('code', subUpper).maybeSingle()
    if (!zone) return fail(res, 400, 'VALIDATION_ERROR', `Khu "${subUpper}" chưa có trong Khu vực của kho — tạo khu ở Cài đặt WMS → Khu vực trước`)
    const zoneCats = (zone as { categories: string[] | null }).categories ?? null
    if (!categoriesAllAllowed(req, zoneCats)) return fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG)

    const actor = req.user?.name || null
    const { data, error } = await supabase
      .from('Location')
      .insert({
        id:          randomUUID(),
        warehouse_id,
        sub_code: subUpper,
        sub_name: sub_name ? String(sub_name).trim() : ((zone as { name: string | null }).name ?? null),
        sub_type: sub_type ?? null,
        categories: zoneCats,
        location_code,
        row: String(row).trim(),
        shelf: String(shelf ?? '').trim(),
        // Để trống = 1 (mặc định cũ). 0 = KHÔNG GIỚI HẠN như form Sửa và RPC chuyển / quét (chỉ kiểm khi > 0) —
        // trước 14/12 `max_pallets ? … : 1` biến 0 thành 1 (ST-18).
        max_pallets: max_pallets === undefined || max_pallets === null || max_pallets === '' ? 1 : Number(max_pallets),
        max_materials: maxMat.value,          // null = không giới hạn (mặc định)
        storage_condition: cond.value,        // null = theo Loại kho (mặc định)
        created_by: actor, updated_by: actor,
        updated_at: new Date().toISOString(),
      })
      .select('*, warehouse:Warehouse(id, code, name)')
      .single()

    if (error) {
      if (error.code === '23505') return fail(res, 409, 'DUPLICATE', 'Vị trí này đã tồn tại')
      throw error
    }
    ok(res, data)
  } catch (e) {
    if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
    console.error(e); fail(res, 500, 'SERVER_ERROR', 'Lỗi server')
  }
}

export async function updateLocation(req: Request, res: Response) {
  try {
    if (!(await guardLocScope(req, res, req.params.id))) return
    // Loại của vị trí KHÔNG sửa lẻ ở đây — kế thừa từ Khu (sửa loại = sửa ở Khu vực, tự cascade)
    const { sub_name, sub_type, max_pallets, is_active, requires_stocktake, is_pick_face, slot_no_in, slot_no_out } = req.body
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: req.user?.name || null }

    // ĐỔI MÃ (Khu · Dãy · Tầng) KHI Ô TRỐNG — user 14/09: "khi thêm và sửa thì các nội dung khi thêm không
    // sửa được khá nhiều, không hợp lý". Gõ nhầm "09" thành "9" lúc tạo mà phải XOÁ rồi TẠO LẠI là mất
    // toạ độ trên Sơ đồ kho, các cờ đã tick và lịch sử gắn với id. Mã vị trí = Kho_Khu_Dãy_Tầng nằm trên
    // tem QR dán kệ và trên bảng việc, nên chỉ cho đổi khi ô KHÔNG có hàng và KHÔNG việc treo trỏ vào;
    // giữ nguyên id ⇒ bản vẽ / cờ / lịch sử còn nguyên. Kho KHÔNG bao giờ đổi (pallet thuộc kho).
    const body = req.body as { sub_code?: unknown; row?: unknown; shelf?: unknown }
    if (body.sub_code !== undefined || body.row !== undefined || body.shelf !== undefined) {
      const { data: curRaw } = await supabase.from('Location')
        .select('id, warehouse_id, sub_code, row, shelf, location_code, kind, grid_x, grid_y, grid_w, grid_h').eq('id', req.params.id).maybeSingle()
      if (!curRaw) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy vị trí')
      const cur = curRaw as { id: string; warehouse_id: string; sub_code: string; row: string; shelf: string | null; location_code: string; kind: string | null; grid_x: number | null; grid_y: number | null; grid_w: number | null; grid_h: number | null }
      const sub   = body.sub_code !== undefined ? String(body.sub_code).trim().toUpperCase() : cur.sub_code
      const row   = body.row      !== undefined ? String(body.row).trim() : cur.row
      const shelf = body.shelf    !== undefined ? String(body.shelf ?? '').trim() : (cur.shelf ?? '')
      if (!sub || !row) return fail(res, 400, 'VALIDATION_ERROR', 'Khu vực và Vị trí không được để trống')
      if (sub !== cur.sub_code || row !== cur.row || shelf !== (cur.shelf ?? '')) {
        if (cur.kind && cur.kind !== 'STORAGE')
          return fail(res, 400, 'VALIDATION_ERROR', 'Cửa / điểm đầu dãy đổi tên ở trang Sơ đồ kho')
        // Tem QR dán kệ mang mã cũ ⇒ ô phải rảnh (cùng luật với tắt / xoá vị trí — services/locationInUse)
        const busy = locationInUseError(await countLocationInUse(cur.id), 'đổi mã')
        if (busy) return fail(res, busy.status, busy.code, busy.message)
        // Khu mới phải có trong Khu vực của kho + loại của khu trong phạm vi người sửa — cùng luật lúc tạo
        const { data: zone } = await supabase.from('WarehouseZone')
          .select('name, categories').eq('warehouse_id', cur.warehouse_id).eq('code', sub).maybeSingle()
        if (!zone) return fail(res, 400, 'VALIDATION_ERROR', `Khu "${sub}" chưa có trong Khu vực của kho — tạo khu ở Cài đặt WMS → Khu vực trước`)
        const zoneCats = (zone as { name: string | null; categories: string[] | null }).categories ?? null
        if (!categoriesAllAllowed(req, zoneCats)) return fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG)
        const { data: wh } = await supabase.from('Warehouse').select('code, nmsx_code').eq('id', cur.warehouse_id).maybeSingle()
        if (!wh) return fail(res, 404, 'NOT_FOUND', 'Kho không tồn tại')
        const w = wh as { code: string; nmsx_code: string | null }
        const newCode = buildLocationCode((w.nmsx_code && String(w.nmsx_code).trim()) || w.code, sub, row, shelf)
        const { data: dup } = await supabase.from('Location').select('id')
          .eq('warehouse_id', cur.warehouse_id).eq('location_code', newCode).neq('id', cur.id).limit(1)
        if ((dup ?? []).length) return fail(res, 409, 'DUPLICATE', `Mã ${newCode} đã có vị trí khác dùng`)
        patch.sub_code = sub; patch.row = row; patch.shelf = shelf; patch.location_code = newCode
        if (sub !== cur.sub_code) {
          patch.categories = zoneCats                       // loại kế thừa theo khu MỚI
          if (sub_name === undefined) patch.sub_name = (zone as { name: string | null }).name ?? null
        }
        // ST-39 (15/12): CHÂN KỆ trên Sơ đồ kho = (Khu, Dãy). Đổi Khu / Dãy mà giữ toạ độ thì ô này thành chân kệ khác nằm
        // chồng lên chân kệ cũ (bản vẽ chặn hai chân kệ chung ô, nhưng đường này đi vòng qua). Chân kệ mới đã đặt trên bản vẽ ⇒
        // theo đúng toạ độ của nó. Chưa đặt ⇒ ô này là CẢ chân kệ cũ (Dãy cũ không còn ô nào khác trên bản vẽ) thì giữ toạ độ —
        // đó là đổi tên kệ gõ nhầm, đúng luật 14/09 "đổi mã ô trống giữ toạ độ Sơ đồ kho" (gói 57 [26a]); Dãy cũ còn ô khác đứng
        // đó thì gỡ khỏi bản vẽ (về danh sách "chưa đặt" để vẽ lại) — giữ là hai chân kệ chung một chỗ (gói 54 [10c]).
        if ((sub !== cur.sub_code || row !== cur.row) && cur.grid_x != null) {
          const placedOf = (s: string | null, r: string | null) => supabase.from('Location').select('grid_x, grid_y, grid_w, grid_h')
            .eq('warehouse_id', cur.warehouse_id).eq('sub_code', s ?? '').eq('row', r ?? '').eq('kind', 'STORAGE')
            .eq('is_active', true)   // ô đã xoá mềm còn giữ toạ độ cũ, không còn trên bản vẽ (Gemini kiểm lại 16/12, R4-02)
            .not('grid_x', 'is', null).neq('id', cur.id).limit(1)
          const [{ data: mate, error: mErr }, { data: oldMates, error: oErr }] = await Promise.all([placedOf(sub, row), placedOf(cur.sub_code, cur.row)])
          if (mErr || oErr) return fail(res, (mErr ?? oErr)!)
          const m = (mate ?? [])[0] as { grid_x: number; grid_y: number; grid_w: number; grid_h: number } | undefined
          if (m) {
            patch.grid_x = m.grid_x; patch.grid_y = m.grid_y; patch.grid_w = m.grid_w ?? 1; patch.grid_h = m.grid_h ?? 1
          } else if ((oldMates ?? []).length) {
            patch.grid_x = null; patch.grid_y = null; patch.grid_w = 1; patch.grid_h = 1
          }
        }
        // Text copy trên ĐIỂM ĐẶT / ĐÍCH của việc đã xong giữ nguyên (lịch sử); việc treo không có (đã gác)
      }
    }
    if (sub_name !== undefined)          patch.sub_name          = sub_name ? String(sub_name).trim() : null
    if (sub_type !== undefined)          patch.sub_type          = sub_type
    // Sức chứa ÂM/không phải số: RPC move_pallets_to_location chỉ kiểm sức chứa khi `v_max > 0`,
    // nên một ô để max_pallets = -3 là ô KHÔNG CÒN GIỚI HẠN — tắt lá chắn quá tải mà không ai thấy
    // (đo 06/09: API nhận -3 và ghi thẳng vào DB).
    if (max_pallets !== undefined) {
      const n = Number(max_pallets)
      if (!Number.isFinite(n) || n < 0)
        return fail(res, 400, 'VALIDATION_ERROR', 'Sức chứa phải là số không âm (0 = không giới hạn)')
      patch.max_pallets = n
    }
    if (is_active !== undefined) {
      patch.is_active = Boolean(is_active)
      // Tắt ô còn hàng / còn việc xe nâng = tồn mồ côi trên ô ẩn (ST-16) — cùng luật với Xoá
      if (!patch.is_active) {
        const busy = locationInUseError(await countLocationInUse(req.params.id), 'tắt vị trí')
        if (busy) return fail(res, busy.status, busy.code, busy.message)
      }
    }
    if (requires_stocktake !== undefined) patch.requires_stocktake = Boolean(requires_stocktake)
    if (is_pick_face !== undefined)      patch.is_pick_face       = Boolean(is_pick_face)
    // Trần số mã của ô (26/08) — để trống = không giới hạn. CÙNG parser với khai hàng loạt + upload.
    if (req.body.max_materials !== undefined) {
      const m = parseLocationMaxMaterials(req.body.max_materials)
      if ('error' in m) return fail(res, 400, 'VALIDATION_ERROR', m.error)
      patch.max_materials = m.value
    }
    if (req.body.storage_condition !== undefined) {
      const c = await parseStorageCondition(req.body.storage_condition)
      if ('error' in c) return fail(res, 400, 'VALIDATION_ERROR', c.error)
      patch.storage_condition = c.value
    }
    // 2 cờ "Vị trí đặc biệt". Trang này là ĐƯỜNG KHAI DUY NHẤT từ 18/08 — khối multi-select
    // replace-all ở tab Cài đặt trang Tối ưu vị trí đã gỡ (user chê khó config; và một cờ hai chỗ
    // khai thì thêm cờ mới là quên một bên).
    if (slot_no_in !== undefined)        patch.slot_no_in         = Boolean(slot_no_in)
    if (slot_no_out !== undefined)       patch.slot_no_out        = Boolean(slot_no_out)

    const { data, error } = await supabase
      .from('Location').update(patch).eq('id', req.params.id).select().maybeSingle()
    // ST-39 (15/12): hai người đổi về cùng mã một lúc qua được phép kiểm trùng ⇒ 23505 ở DB — trả 409, không 500
    if (error) return fail(res, error)
    if (!data) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy vị trí')
    ok(res, data)
  } catch (e) {
    if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
    console.error(e); fail(res, 500, 'SERVER_ERROR', 'Lỗi server')
  }
}

// Gắn / bỏ cờ HÀNG LOẠT — "cần kiểm kê" / "vị trí nhặt lẻ" / "không đưa hàng vào" / "không lấy
// hàng đi" (2 cờ sau = Vị trí đặc biệt, chỉ khai ở trang này). Chỉ áp cho vị
// trí TRONG phạm vi kho + loại của user (bỏ qua id ngoài scope, không báo lỗi cả lô). Chunk 300/lô.
export async function bulkFlagLocations(req: Request, res: Response) {
  try {
    const { ids, requires_stocktake, is_pick_face, slot_no_in, slot_no_out } = req.body as {
      ids?: unknown; requires_stocktake?: unknown; is_pick_face?: unknown; slot_no_in?: unknown; slot_no_out?: unknown
    }
    const flags: Record<string, unknown> = {}
    if (requires_stocktake !== undefined) flags.requires_stocktake = Boolean(requires_stocktake)
    if (is_pick_face       !== undefined) flags.is_pick_face       = Boolean(is_pick_face)
    if (slot_no_in         !== undefined) flags.slot_no_in         = Boolean(slot_no_in)
    if (slot_no_out        !== undefined) flags.slot_no_out        = Boolean(slot_no_out)
    // Trần số mã (26/08) — KHÔNG phải cờ boolean: `null` là GIÁ TRỊ THẬT ("không giới hạn"), khác
    // hẳn `undefined` ("đừng đụng cột này"). Vì thế phải kiểm `!== undefined` chứ đừng dùng
    // truthiness — `Boolean(null)` sẽ biến "gỡ giới hạn" thành "không làm gì".
    if (req.body.max_materials !== undefined) {
      const m = parseLocationMaxMaterials(req.body.max_materials)
      if ('error' in m) return fail(res, 400, 'VALIDATION_ERROR', m.error)
      flags.max_materials = m.value
    }
    // ĐK bảo quản riêng (26/09) — cũng không phải cờ: `null` = "về theo Loại kho", khác `undefined` = không đụng
    if (req.body.storage_condition !== undefined) {
      const c = await parseStorageCondition(req.body.storage_condition)
      if ('error' in c) return fail(res, 400, 'VALIDATION_ERROR', c.error)
      flags.storage_condition = c.value
    }
    if (Object.keys(flags).length === 0)
      return fail(res, 400, 'INVALID_INPUT', 'Thiếu cờ cần gắn')
    let idList = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
    // Danh sách đã PHÂN TRANG → client không còn đủ id của bộ lọc: gửi CỜ bộ lọc, BE tự resolve
    // (luật id-list-url-limits: không nhồi hàng nghìn id qua mạng).
    const body = req.body as { by_filter?: boolean; filter?: Record<string, unknown> }
    if (!idList.length && body.by_filter) {
      const ctx = getLocListCtx(req, body.filter ?? {})
      if (ctx.blocked) return ok(res, { updated: 0, ...flags })
      const { data, error } = await supabase.rpc('locations_page', {
        p_offset: 0, p_limit: 1_000_000, ...locRpcParams(ctx), p_incl_inactive: false,
      })
      if (error) throw error
      idList = ((data ?? {}) as { ids?: string[] }).ids ?? []
    }
    if (!idList.length) return fail(res, 400, 'INVALID_INPUT', 'Thiếu danh sách vị trí')

    const scope = scopeWhIds(req)
    const cats  = scopeCategoriesOf(req)
    const now   = new Date().toISOString()
    const by    = req.user?.name || null

    let updated = 0
    for (let i = 0; i < idList.length; i += 300) {
      const chunk = idList.slice(i, i + 300)
      // Lọc id thuộc phạm vi (kho + loại) — KHÔNG tin id từ client
      let q = supabase.from('Location').select('id, warehouse_id, categories').in('id', chunk)
      if (scope !== null) q = scope.length === 1 ? q.eq('warehouse_id', scope[0]) : q.in('warehouse_id', scope)
      const { data, error } = await q
      if (error) throw error
      const allowed = ((data ?? []) as { id: string; categories: string[] | null }[])
        .filter(r => categoriesAllAllowed(req, r.categories))
        .map(r => r.id)
      if (!allowed.length) continue
      const { error: upErr } = await supabase.from('Location')
        .update({ ...flags, updated_at: now, updated_by: by })
        .in('id', allowed)
      if (upErr) throw upErr
      updated += allowed.length
    }
    ok(res, { updated, ...flags })
  } catch (e) {
    if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
    console.error(e); fail(res, 500, 'SERVER_ERROR', 'Lỗi server')
  }
}

// ─── UPLOAD EXCEL VỊ TRÍ KHO ────────────────────────────────────────────────
// Mirror `scripts/import_locations.js` (chuẩn skill upload-download-standard):
//  • map theo TÊN cột (chịu đảo cột / đổi nhãn) — sheet ĐẦU TIÊN
//  • KHU VỰC (WarehouseZone) là CHUẨN: Loại hàng + Tên khu LẤY TỪ ZONE theo (kho, mã khu),
//    KHÔNG lấy từ file; khu chưa khai trong Khu vực kho → BÁO LỖI (không tự tạo zone)
//  • ALL-OR-NOTHING: còn 1 dòng lỗi thì KHÔNG ghi gì (giống upload Tồn kho — bước kế tiếp
//    của cùng luồng dựng kho mới, tránh nửa vời phải dò thủ công)
//  • Idempotent theo `location_code` (unique DB): đã có → CẬP NHẬT sức chứa/kiểu, mới → THÊM
const L_FIELDS: FieldDef[] = [
  { key: 'warehouse',   label: 'Kho',      aliases: ['ma kho', 'ten kho'], required: true },
  { key: 'sub_code',    label: 'Khu',      aliases: ['ma khu', 'khu vuc'], required: true },
  { key: 'row',         label: 'Dãy',      aliases: ['hang'], required: true },
  { key: 'shelf',       label: 'Tầng',     aliases: ['ke'] },
  { key: 'max_pallets', label: 'Sức chứa', aliases: ['so pallet toi da', 'max pallets'], kind: 'num' },
  // Trần số mã của ô (26/08) — ô trống = không giới hạn, nên KHÔNG required.
  { key: 'max_materials', label: 'Số mã tối đa', aliases: ['so ma toi da', 'max materials', 'so ma'], kind: 'num' },
  { key: 'sub_type',    label: 'Kiểu',     aliases: ['kieu vi tri', 'sub type'] },
]

const lcStr = (v: unknown): string => String(v ?? '').trim()
// 27/12: bản cũ bỏ mọi ký tự không phải chữ số nên 2,5 (kể cả ô số thật) thành 25 — nay đọc qua excelNumber, số lẻ là lỗi
const lcInt = (v: unknown): number | null => { const n = excelNumber(v); return n != null && Number.isInteger(n) && n > 0 ? n : null }

type ExistingLoc = Record<string, unknown> & { id: string; location_code: string }

export async function uploadExcel(req: Request, res: Response) {
  try {
    if (!req.file) return fail(res, 400, 'VALIDATION_ERROR', 'Không có file upload')
    const wb = readWorkbookSafe(req.file.buffer)
    if (!wb) return fail(res, 400, 'VALIDATION_ERROR', BAD_EXCEL_MSG)
    const ws = wb.Sheets[wb.SheetNames[0]]
    expandMergedCells(ws)   // file dựng kho hay gộp ô Kho/Khu cho cả cụm vị trí
    const { rows, missingRequired, rowNums, badCells } = parseSheetByHeader(ws, L_FIELDS)
    if (missingRequired.length)
      return fail(res, 400, 'VALIDATION_ERROR', `File thiếu cột bắt buộc: ${missingRequired.join(', ')} — kiểm tra đúng mẫu Vị trí kho`)
    if (!rows.length) return fail(res, 400, 'VALIDATION_ERROR', 'Không có dòng dữ liệu nào')

    // Danh mục: kho (khớp MÃ hoặc TÊN) + khu vực — phân trang né cap-1000
    const whs = await fetchAllRowsParallel(() => supabase.from('Warehouse')
      .select('id, code, name, nmsx_code').order('id')) as { id: string; code: string; name: string; nmsx_code: string | null }[]
    const whByCode = new Map(whs.map(w => [lcStr(w.code).toLowerCase(), w]))
    const whByName = new Map(whs.map(w => [lcStr(w.name).toLowerCase(), w]))
    const zones = await fetchAllRowsParallel(() => supabase.from('WarehouseZone')
      .select('warehouse_id, code, name, categories').order('id')) as { warehouse_id: string; code: string; name: string | null; categories: string[] | null }[]
    const zoneMap = new Map(zones.map(z => [`${z.warehouse_id}|${lcStr(z.code).toLowerCase()}`, z]))

    // ── PHA 1: validate TOÀN BỘ (all-or-nothing) ─────────────────────────────
    const errors: string[] = []
    // 3 cột tuỳ chọn giữ dạng "ô trống = null" — dòng mới lấy mặc định, vị trí đã có GIỮ giá trị cũ (locationUploadFields)
    type Parsed = { code: string; wh_id: string; sub_code: string; sub_name: string | null
                    categories: string[] | null; row: string; shelf: string; cells: LocationUploadCells }
    const parsed: Parsed[] = []
    const seenCode = new Map<string, number>()
    const scope = scopeWhIds(req)
    let lineNo = 0

    for (const r of rows) {
      lineNo++
      const whRaw = lcStr(r.warehouse), subRaw = lcStr(r.sub_code), rowRaw = lcStr(r.row)
      const shelf = lcStr(r.shelf)
      // Đánh số theo DÒNG DỮ LIỆU (đã bỏ dòng tiêu đề) — nhắc rõ trong hint dialog để user không lệch.
      // Kèm số dòng THẬT trong Excel: dòng trống giữa file làm "dòng dữ liệu #n" lệch khỏi dòng Excel.
      const at = rowNums[lineNo - 1] ? `dòng ${rowNums[lineNo - 1]} trong Excel (dữ liệu #${lineNo})` : `dòng dữ liệu #${lineNo}`

      const missing: string[] = []
      if (!whRaw) missing.push('kho')
      if (!subRaw) missing.push('khu')
      if (!rowRaw) missing.push('dãy')
      if (missing.length) {
        // Kèm các ô ĐÃ điền để user dò ra đúng dòng trong file (dòng thiếu thì không có mã vị trí để bám)
        const co = [whRaw && `kho "${whRaw}"`, subRaw && `khu "${subRaw}"`, rowRaw && `dãy "${rowRaw}"`, shelf && `tầng "${shelf}"`].filter(Boolean)
        errors.push(`${at} — thiếu: ${missing.join(', ')}${co.length ? ` (đang có ${co.join(' · ')})` : ' (dòng trống các cột bắt buộc)'}`)
        continue
      }

      const wh = whByCode.get(whRaw.toLowerCase()) ?? whByName.get(whRaw.toLowerCase())
      if (!wh) { errors.push(`${at} — kho không khớp danh mục: "${whRaw}" (điền MÃ kho hoặc TÊN kho)`); continue }
      if (scope !== null && !scope.includes(wh.id)) {
        errors.push(`${at} — kho "${whRaw}" ngoài phạm vi của bạn`); continue
      }

      const sub = subRaw.toUpperCase()
      // Khu vực là CHUẨN: chưa khai khu thì KHÔNG tự tạo (Loại hàng của vị trí suy từ khu)
      const zone = zoneMap.get(`${wh.id}|${sub.toLowerCase()}`)
      if (!zone) {
        errors.push(`${at} — khu "${sub}" chưa có trong Khu vực của kho "${wh.name}" — tạo khu ở Cài đặt WMS → Khu vực trước`); continue
      }
      if (!categoriesAllAllowed(req, zone.categories)) {
        errors.push(`${at} — khu "${sub}" thuộc loại hàng "${(zone.categories ?? []).join(', ')}" ngoài phạm vi của bạn`); continue
      }

      const bad = badCells.get(lineNo - 1)
      if (bad) { errors.push(`${at} — ${bad.join('; ')}`); continue }
      const maxRaw = lcStr(r.max_pallets)
      const max_pallets = lcInt(r.max_pallets)
      if (maxRaw && max_pallets == null) { errors.push(`${at} — sức chứa phải là số nguyên > 0 (nhận "${maxRaw}")`); continue }
      // Ô trống = KHÔNG GIỚI HẠN (mặc định). Cùng parser với form sửa + khai hàng loạt.
      const mmRaw = lcStr(r.max_materials)
      const mm = parseLocationMaxMaterials(mmRaw === "" ? null : excelNumber(r.max_materials) ?? mmRaw)
      if ("error" in mm) { errors.push(`${at} — ${mm.error} (nhận "${mmRaw}")`); continue }

      const prefix = (wh.nmsx_code && lcStr(wh.nmsx_code)) || wh.code
      const code = buildLocationCode(prefix, sub, rowRaw, shelf)
      const dup = seenCode.get(code.toLowerCase())
      if (dup) { errors.push(`${at} — trùng vị trí "${code}" với dòng dữ liệu #${dup} trong cùng file`); continue }
      seenCode.set(code.toLowerCase(), lineNo)

      parsed.push({
        code, wh_id: wh.id, sub_code: sub, sub_name: zone.name ?? null, categories: zone.categories ?? null,
        row: rowRaw, shelf, cells: { max_pallets, max_materials: mm.value, sub_type: lcStr(r.sub_type) || null },
      })
    }
    // KIỂM TRƯỚC (preflight): file có lỗi → báo cáo luôn, khỏi phải đếm insert/update
    if (errors.length) {
      if (isPreflight(req)) return ok(res, buildPreflight({ unit: 'vị trí', total: rows.length, errors }))
      return ok(res, { inserted: 0, updated: 0, errors })
    }

    // ── PHA 2: ghi theo LÔ ───────────────────────────────────────────────────
    // Nạp vị trí đã có bằng select('*') → merge FULL RECORD (cột không khai trong file
    // giữ nguyên; upsert lô lấy HỢP key cả lô nên thiếu cột = bị ghi NULL đè).
    const codes = [...new Set(parsed.flatMap(p => [p.code, p.code.toUpperCase()]))]   // 22/12: DB chặn trùng không phân biệt hoa thường
    const exRows: ExistingLoc[] = []
    for (let i = 0; i < codes.length; i += 300) {
      exRows.push(...await fetchAllRowsParallel(() => supabase.from('Location')
        .select('*').in('location_code', codes.slice(i, i + 300)).order('id')) as ExistingLoc[])
    }
    const exMap = new Map(exRows.map(e => [lcStr(e.location_code).toLowerCase(), e]))

    const now = new Date().toISOString()
    const actor = req.user?.name || null
    const buildNew = (p: Parsed) => ({
      id: randomUUID(), location_code: p.code, warehouse_id: p.wh_id,
      sub_code: p.sub_code, sub_name: p.sub_name, categories: p.categories,
      row: p.row, shelf: p.shelf, ...locationUploadFields(p.cells, null),
      is_active: true, created_at: now, updated_at: now, created_by: actor, updated_by: actor,
    })
    // Vị trí đã có → cập nhật sức chứa/kiểu (ô trống GIỮ giá trị cũ) + đồng bộ lại Tên khu & Loại theo ZONE.
    // KHÔNG đụng is_active/requires_stocktake/slot_no_in/slot_no_out (quản ở nơi khác).
    const buildUpdate = (ex: ExistingLoc, p: Parsed) => ({
      ...ex, sub_name: p.sub_name, categories: p.categories, ...locationUploadFields(p.cells, ex),
      updated_at: now, updated_by: actor,
    })
    const parsedByCode = new Map(parsed.map(p => [p.code.toLowerCase(), p]))
    const inserts: Record<string, unknown>[] = []
    const updates: Record<string, unknown>[] = []
    // Mã vị trí là duy nhất TOÀN HỆ THỐNG, còn tiền tố mã = mã NMSX của kho (sửa được) ⇒ hai kho trùng tiền
    // tố sẽ khớp nhầm ô của kho kia và cập nhật đè (khu, loại, sức chứa) dù kho kia ngoài phạm vi (ST-18).
    const crossWh: string[] = []
    for (const p of parsed) {
      const ex = exMap.get(p.code.toLowerCase())
      if (ex && ex.warehouse_id !== p.wh_id) crossWh.push(p.code)
      else if (ex) updates.push(buildUpdate(ex, p))
      else inserts.push(buildNew(p))
    }
    if (crossWh.length) {
      const errs = crossWh.slice(0, 50).map(c => `vị trí "${c}" đã có ở KHO KHÁC (hai kho trùng tiền tố mã) — không ghi đè; đổi mã NMSX của kho hoặc đổi khu / dãy`)
      if (isPreflight(req)) return ok(res, buildPreflight({ unit: 'vị trí', total: rows.length, errors: errs }))
      return ok(res, { inserted: 0, updated: 0, errors: errs })
    }

    // File sạch → báo cáo "sẽ thêm / sẽ cập nhật" rồi DỪNG (chưa ghi gì). Đếm lấy từ chính 2 mảng
    // sắp ghi nên số trên dialog = số thật sau khi bấm Xác nhận.
    if (isPreflight(req)) return ok(res, buildPreflight({
      unit: 'vị trí', total: rows.length, toInsert: inserts.length, toUpdate: updates.length,
    }))

    let inserted = 0, updated = 0
    for (let i = 0; i < inserts.length; i += 500) {
      const chunk = inserts.slice(i, i + 500)
      const { error } = await supabase.from('Location').insert(chunk)
      if (!error) { inserted += chunk.length; continue }
      if (error.code !== '23505') { console.error('[locations upload]', error.message); return fail(res, 500, 'DB_ERROR', 'Lỗi ghi dữ liệu') }
      // Thua đua (người khác vừa tạo cùng mã) → jitter rồi chuyển các mã đã tồn tại thành UPDATE
      await new Promise(r => setTimeout(r, 100 + Math.floor(Math.random() * 300)))
      const chunkCodes = chunk.map(c => String(c.location_code))
      const winners = await fetchAllRowsParallel(() => supabase.from('Location')
        .select('*').in('location_code', chunkCodes).order('id')) as ExistingLoc[]
      const winMap = new Map(winners.map(w => [lcStr(w.location_code).toLowerCase(), w]))
      const retryIns: Record<string, unknown>[] = []
      for (const rec of chunk) {
        const w = winMap.get(String(rec.location_code).toLowerCase())
        if (!w) { retryIns.push(rec); continue }
        if (w.warehouse_id !== rec.warehouse_id)
          return fail(res, 409, 'CROSS_WAREHOUSE', `Vị trí "${w.location_code}" vừa được tạo ở kho khác — không ghi đè`)
        // Bản người thắng đã có ⇒ cùng luật cập nhật như nhánh thường (trước đây bỏ sót max_materials)
        updates.push(buildUpdate(w, parsedByCode.get(String(rec.location_code).toLowerCase())!))
      }
      if (retryIns.length) {
        const { error: e2 } = await supabase.from('Location').insert(retryIns)
        if (e2) return fail(res, 409, 'CONFLICT', 'Có người khác vừa tạo vị trí trùng mã — bấm upload lại để cập nhật')
        inserted += retryIns.length
      }
    }
    for (let i = 0; i < updates.length; i += 500) {
      const chunk = updates.slice(i, i + 500)
      const { error } = await supabase.from('Location').upsert(chunk, { onConflict: 'id' })
      if (error) { console.error('[locations upload]', error.message); return fail(res, 500, 'DB_ERROR', 'Lỗi ghi dữ liệu') }
      updated += chunk.length
    }
    ok(res, { inserted, updated, errors: [] })
  } catch (e) {
    if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
    console.error(e); fail(res, 500, 'SERVER_ERROR', 'Lỗi server')
  }
}

export async function deleteLocation(req: Request, res: Response) {
  try {
    if (!(await guardLocScope(req, res, req.params.id))) return
    // Chặn xoá vị trí còn hàng (mọi status, kể cả QUARANTINE) hoặc còn việc xe nâng → tránh tồn mồ côi
    const busy = locationInUseError(await countLocationInUse(req.params.id), 'xoá')
    if (busy) return fail(res, busy.status, busy.code, busy.message)

    const { data, error } = await supabase
      .from('Location').update({ is_active: false, updated_at: new Date().toISOString() }).eq('id', req.params.id).select().maybeSingle()
    if (error) throw error
    if (!data) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy vị trí')
    ok(res, data)
  } catch (e) {
    if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
    console.error(e); fail(res, 500, 'SERVER_ERROR', 'Lỗi server')
  }
}
