import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import * as XLSX from 'xlsx'
import { supabase } from '../../lib/supabase'
import { ok, fail, failAny, type PgLikeError } from '../../utils/response'
import { fetchAllRowsParallel, fetchAllByIdChunks } from '../../utils/pagination'
import { getMaterialCategoryRules, LEGACY_NO_SHELF_LIFE, LEGACY_PALLET_PER_EA } from '../../utils/warehouseTypeMeta'
import { scopeCategoriesOf, categoryAllowed, splitCategories, CATEGORY_FORBIDDEN_MSG } from '../../utils/categoryScope'
import { buildShortName } from '../../utils/materialShortName'
import { safeSearch, searchLooksLikeInjection, normalizeSearchTerm, SEARCH_INVALID_MSG } from '../../utils/search'
import { parseListParam } from '../../utils/httpQuery'
import { activeCell, missingFromFile } from '../../utils/uploadCatalog'
import { parseSheetByHeader, expandMergedCells, readWorkbookSafe, BAD_EXCEL_MSG, type FieldDef } from '../../utils/excelHeader'
import { excelNumber } from '../../utils/excelNumber'
import { isPreflight, buildPreflight } from '../../utils/uploadPreflight'
import { semiFinishedFlagError } from '../../utils/semiFinished'
import { hasPerm } from '../../middlewares/auth'
import { canEditKitchenShared, SHARED_KITCHENS_MSG } from '../../middlewares/sharedSetting'

/** 25/11 (X9 rà soát MES, user chốt): mã ĐANG được dùng (còn tồn · mẻ mở · phiếu mẻ mở · bồn còn hàng) thì không đổi đơn vị gốc —
 *  MỘT hàm DB material_base_unit_in_use cho cả form sửa mã lẫn nạp Excel. Trả map id → lý do. */
async function baseUnitInUse(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (let i = 0; i < ids.length; i += 300) {
    const { data, error } = await supabase.rpc('material_base_unit_in_use', { p_ids: ids.slice(i, i + 300) })
    if (error) throw error
    for (const r of (data ?? []) as { material_id: string; reason: string }[]) out.set(r.material_id, r.reason)
  }
  return out
}
const baseUnitLockMsg = (reason: string) => `Mã ${reason} — không đổi đơn vị gốc được (số đã ghi theo đơn vị cũ sẽ bị đọc sai). Dùng hết / huỷ trước, hoặc tạo mã mới`
import { materialMissingFields, type MaterialRequiredInput } from '../../utils/materialRequired'
import { palletQtyOnUnitChange } from '../../utils/palletCalc'
import { hasEntry, unitLabel } from '../../utils/qtyUnits'
import { splitEntryPack, declaredEntry, effectiveEntryPair, entryPairError } from '../../utils/materialUnits'
import { loadMeasureUnitCodes } from '../../services/unitCatalog'

/** Trạng thái đơn vị + số / pallet của một mã — dùng cho palletUnitFix. */
type PalletFixState = {
  entry_unit: string | null; units_per_carton: number | null; base_unit: string | null
  cartons_per_pallet: number | null; cartons_per_pallet_mn: number | null; warehouse_pallet_overrides: unknown
}
type PalletOv = { warehouse_id: string; cartons_per_pallet?: number | null }
/**
 * 27/11 (đường trắng: 1 bao = 20 kg) — số / pallet tính theo ĐƠN VỊ QUY CÁCH nếu mã có, không thì theo đơn vị gốc. Thêm / bỏ
 * đơn vị quy cách ⇒ đơn vị của ô số / pallet đổi theo: "1.000 kg / pallet" phải thành "50 bao / pallet", không thì nhập kho gợi ý
 * 1.000 bao = 20.000 kg. MỘT hàm cho API sửa mã và nạp Excel. `cur` = bản trong DB, `next` = giá trị hiệu lực sau khi đắp.
 * Ô mà người dùng KHÔNG gõ số mới (next = cur) thì đổi theo hệ số; gõ số mới thì giữ (hiểu theo đơn vị mới). Không chia hết ⇒ lỗi.
 */
function palletUnitFix(code: string, cur: PalletFixState, next: PalletFixState): { patch: Partial<PalletFixState>; changes: string[]; error: string | null } {
  const patch: Partial<PalletFixState> = {}
  const changes: string[] = []
  const bad: string[] = []
  const fromLbl = hasEntry(cur) ? unitLabel(cur.entry_unit) : unitLabel(cur.base_unit)
  const toLbl = hasEntry(next) ? unitLabel(next.entry_unit) : unitLabel(next.base_unit)
  const conv = (v: number | null | undefined, what: string): number | undefined => {
    const c = palletQtyOnUnitChange(v, cur, next)
    if (c.kind === 'converted') { changes.push(`${what} ${v} ${fromLbl} → ${c.qty} ${toLbl}`); return c.qty }
    if (c.kind === 'not_whole') bad.push(`${what} ${v} ${fromLbl} = ${c.exact} ${toLbl}`)
    return undefined
  }
  const same = (a: unknown, b: unknown) => Number(a ?? 0) === Number(b ?? 0)
  if (same(next.cartons_per_pallet, cur.cartons_per_pallet)) {
    const q = conv(cur.cartons_per_pallet, 'Số / pallet'); if (q !== undefined) patch.cartons_per_pallet = q
  }
  if (same(next.cartons_per_pallet_mn, cur.cartons_per_pallet_mn)) {
    const q = conv(cur.cartons_per_pallet_mn, 'Số / pallet (miền Nam)'); if (q !== undefined) patch.cartons_per_pallet_mn = q
  }
  const curOv = Array.isArray(cur.warehouse_pallet_overrides) ? cur.warehouse_pallet_overrides as PalletOv[] : []
  if (curOv.length && JSON.stringify(next.warehouse_pallet_overrides ?? []) === JSON.stringify(curOv)) {
    let touched = false
    const ov = curOv.map(o => {
      const q = conv(o.cartons_per_pallet, 'Số / pallet riêng của kho')
      if (q === undefined) return o
      touched = true; return { ...o, cartons_per_pallet: q }
    })
    if (touched) patch.warehouse_pallet_overrides = ov
  }
  if (bad.length) return { patch: {}, changes: [], error: `Mã ${code}: ${bad.join('; ')} — không ra số ${toLbl} nguyên. Gõ số ${toLbl} / pallet mới cùng lúc đổi đơn vị quy cách` }
  return { patch, changes, error: null }
}

// Màu pallet vẽ trên sơ đồ xếp xe (26/08) — chỉ có nghĩa với mã is_pallet_carrier.
// null = màu mặc định; chuỗi lạ → 400 (DB cũng có CHECK hex, đây là lưới trước để lỗi ra tiếng Việt).
function parsePalletColor(v: unknown): { value: string | null } | { error: string } {
  if (v === null || v === undefined || v === '') return { value: null }
  const t = String(v).trim()
  if (!/^#[0-9a-fA-F]{6}$/.test(t)) return { error: 'Màu pallet phải dạng #rrggbb (vd #2563eb) — để trống = màu mặc định' }
  return { value: t.toLowerCase() }
}

// Cột TỐI THIỂU cho dropdown/bảng tra (view=lite) — bỏ cột chỉ trang Danh mục Mã hàng dùng
// (dims/khối lượng/ảnh/ghi chú/old_code/audit + join NSX). Payload/dòng giảm ~2,5× vì tên cột
// lặp lại theo SỐ DÒNG: cột rỗng 100% vẫn tốn ~60KB/2.740 mã. Đo 27/07: 2.566KB → xem verify.
const MATERIAL_LITE_COLS =
  'id, material_code, material_description, short_name, product_type, category, is_active,' +
  'cartons_per_pallet, pallet_per_ea, units_per_carton, base_unit, entry_unit, shelf_life_days,' +
  'no_qr_tracking, is_non_stock, is_pallet_carrier, is_semi_finished, batch_prefix,' +
  'dich_parent_id, dich_default, dich_required, liters_per_kg, tank_hold_hours,' +
  'warehouse_pallet_overrides, supplier_shelf_life_overrides'

// ─── Phân trang SERVER cho TRANG DANH MỤC Mã hàng ───────────────────────────────────────────────
// Trang gốc cần ĐỦ CỘT nhưng chỉ 1 trang; 2 luật "Trùng tên" / "Thiếu thông tin" phải tính trên
// TOÀN BẢNG nên nằm trong RPC (xem 20260728_materials_paged_rpc.sql).
type MatListCtx = {
  tokens: string[] | null
  categories: string[] | null
  scopeCats: string[] | null
  status: string[] | null
  qr: string[] | null
  dq: string[] | null
  dims: string[] | null    // 'has_dims' | 'no_dims' — đã khai D×R×C thùng chưa
  flags: string[] | null   // 'non_stock' | 'pallet_carrier' | 'stack_on_top'
  ratios: string[] | null  // bán thành phẩm theo "1 KG = ? L": 'none' (chưa khai) hoặc số dạng chữ '0.9'
}
const matCsv = (v?: string | string[]): string[] | null => {
  const a = parseListParam(v) ?? []
  return a.length ? a : null
}
function getMatListCtx(req: Request): MatListCtx {
  const q = req.query as Record<string, string | string[] | undefined>
  const rawSearch = typeof q.search === 'string' ? q.search : ''
  // Chuẩn hoá bằng ĐÚNG công thức của cột `search_norm` rồi tách token (khớp AND như omniMatch FE)
  const norm = normalizeSearchTerm(rawSearch).trim()
  return {
    tokens: norm ? norm.split(/\s+/).filter(Boolean) : null,
    categories: matCsv(q.categories),
    scopeCats: scopeCategoriesOf(req),
    status: matCsv(q.status),
    qr: matCsv(q.qr),
    dq: matCsv(q.dq),
    dims: matCsv(q.dims),
    flags: matCsv(q.flags),
    ratios: matCsv(q.ratios),
  }
}
async function matRpcParams(c: MatListCtx) {
  return {
    p_tokens: c.tokens, p_categories: c.categories, p_scope_cats: c.scopeCats,
    p_status: c.status, p_qr: c.qr, p_dq: c.dq, p_dims: c.dims, p_flags: c.flags, p_ratios: c.ratios,
    p_cat_rules: await getMaterialCategoryRules(),
    p_legacy_no_sl: LEGACY_NO_SHELF_LIFE, p_legacy_pe: LEGACY_PALLET_PER_EA,
  }
}

// GET /api/masterdata/materials?page=1&page_size=200&… — 1 TRANG danh mục (đủ cột)
async function listMaterialsPaged(req: Request, res: Response) {
  const q = req.query as Record<string, string | undefined>
  const page = Math.max(1, Number(q.page) || 1)
  const pageSize = Math.min(1000, Math.max(1, Number(q.page_size) || 200))
  const ctx = getMatListCtx(req)
  const { data, error } = await supabase.rpc('materials_page', {
    p_offset: (page - 1) * pageSize, p_limit: pageSize, ...(await matRpcParams(ctx)),
  })
  if (error) throw error
  const p = (data ?? {}) as { ids?: string[]; dup_ids?: string[]; total?: number }
  const ids = p.ids ?? []
  const dupSet = new Set(p.dup_ids ?? [])
  const rows = ids.length
    ? await fetchAllByIdChunks(ids, chunk => supabase.from('Material')
        .select('*, manufacturer:Manufacturer(id, code, name)').in('id', chunk).order('material_code'))
    : []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const byId = new Map<string, any>((rows as any[]).map(r => [r.id as string, r]))
  // `is_dup_name` phải do SERVER gắn: "trùng tên" chỉ đúng khi soi toàn bảng, không suy được từ 1 trang
  const ordered = ids.map(id => byId.get(id)).filter(Boolean)
  for (const r of ordered) r.is_dup_name = dupSet.has(r.id)
  return ok(res, { rows: ordered, total: p.total ?? 0 })
}

// GET /api/masterdata/materials/summary — 6 ô SummaryBand trên TOÀN BỘ bộ lọc
export async function listMaterialsSummary(req: Request, res: Response) {
  try {
    const ctx = getMatListCtx(req)
    const { data, error } = await supabase.rpc('materials_summary', await matRpcParams(ctx))
    if (error) throw error
    return ok(res, data ?? {})
  } catch (e) { return failAny(res, e) }
}

export async function listMaterials(req: Request, res: Response) {
  try {
    const { active, search, manufacturer_id, storage_category, category, view, limit, codes, ids, pallet_carrier, semi_finished, semi_kind, dich_parent_id, goods_only } = req.query
    // Từ khóa dạng SQL-injection bị WAF trước Supabase chặn (trả HTML) → từng thành 500; báo 400 rõ.
    if (search && searchLooksLikeInjection(search)) return fail(res, 400, 'INVALID_SEARCH', SEARCH_INVALID_MSG)
    // Scope Loại hàng: chỉ thấy mã hàng thuộc loại được phân quyền (mã chưa gán loại vẫn hiện)
    const scopeCats = scopeCategoriesOf(req)
    // limit=N (typeahead): chỉ lấy N dòng đầu, KHÔNG kéo cả danh mục về trình duyệt
    const cap = Math.min(Math.max(Number(limit) || 0, 0), 200)
    // codes=A,B,C — chặn 300/lượt đúng trần URL của PostgREST (xem memory id-list-url-limits)
    // Xét theo SỰ CÓ MẶT của tham số, không theo truthy: `?codes=` (chuỗi rỗng) là "tra 0 mã" →
    // phải trả []. Dùng `codes ?` thì chuỗi rỗng thành falsy ⇒ bỏ lọc ⇒ TRẢ CẢ DANH MỤC 2.740 mã
    // (~2,5MB). Ngữ nghĩa này nằm trong parseListParam (utils/httpQuery) — đừng tự split.
    const codeList = parseListParam(codes, 300)
    if (codeList && codeList.length === 0) return ok(res, [])
    // ids=uuid1,uuid2 — tra nhãn cho các mã ĐANG ĐƯỢC CHỌN ở filter (chip lọc), cùng trần 300 như codes.
    const idList = parseListParam(ids, 300)
    if (idList && idList.length === 0) return ok(res, [])

    // Có ?page= → TRANG danh mục (trang Mã hàng). Không có → giữ mode cũ trả MẢNG cho mọi
    // consumer khác (dropdown lite, codes=…, typeahead limit=N).
    if (req.query.page) return await listMaterialsPaged(req, res)

    // Rebuild mỗi trang — phân trang vượt cap ~1000 dòng/response của PostgREST.
    // Đã >1000 mã hàng active → không phân trang thì 4+ mã biến mất khỏi mọi list + dropdown chọn mã (Inbound/Outbound/TMS...).
    const buildQuery = () => {
      let query = supabase
        .from('Material')
        .select(view === 'lite' ? MATERIAL_LITE_COLS : '*, manufacturer:Manufacturer(id, code, name)')
        .order('material_code')
      if (active === 'true') query = query.eq('is_active', true)
      if (manufacturer_id) query = query.eq('manufacturer_id', String(manufacturer_id))
      if (storage_category) query = query.eq('storage_category', String(storage_category))
      // Lệnh xe chở lẫn ('FG01+PM01') lọc mã theo MỘT trong các loại (Gemini kiểm lại 16/12, R1-02: eq cả chuỗi ghép ⇒ 0 mã)
      const cats = splitCategories(String(category ?? ''))
      if (cats.length === 1) query = query.eq('category', cats[0])
      else if (cats.length > 1) query = query.or(`category.in.(${cats.map(c => `"${safeSearch(c)}"`).join(',')})`)
      // pallet_carrier=1: danh mục MÃ PALLET (vài dòng) cho sơ đồ xếp xe 3D lấy quy cách + màu vẽ.
      // KHÔNG cắt scope loại hàng cho nhánh này: quy cách pallet là tham số VẼ dùng chung — user
      // chỉ có scope Thành phẩm vẫn phải thấy pallet (mã pallet thường thuộc loại Thùng/bao bì).
      if (pallet_carrier === '1') query = query.eq('is_pallet_carrier', true)
      // semi_finished=1: ô chọn "Mã bán thành phẩm" của Sản xuất (Mở mẻ · Định mức · Hạn lưu bồn) — chỉ mã đã đánh dấu BTP (C117)
      if (semi_finished === '1') query = query.eq('is_semi_finished', true)
      // goods_only=1: ô chọn mã để SINH TEM PALLET — bỏ bán thành phẩm (nằm trong bồn) và mã phi hàng hoá, không bao giờ có pallet (user 16/12)
      if (goods_only === '1') query = query.not('is_non_stock', 'is', true).not('is_semi_finished', 'is', true)
      // 30/11 mã dịch là mã CON của mã BTP: ô chọn "Mẻ BTP" chỉ lấy mã BTP (semi_kind=btp), "Mẻ dịch" chỉ lấy mã dịch (semi_kind=dich);
      // dich_parent_id=<mã BTP> = các mã dịch con của một mã (khối "Mã dịch" trong form Mã hàng)
      if (semi_kind === 'btp') query = query.is('dich_parent_id', null)
      if (semi_kind === 'dich') query = query.not('dich_parent_id', 'is', null)
      if (dich_parent_id) query = query.eq('dich_parent_id', String(dich_parent_id))
      if (scopeCats && pallet_carrier !== '1') query = query.or(`category.is.null,category.in.(${scopeCats.map(c => `"${c}"`).join(',')})`)
      // codes=A,B,C — tra ĐÚNG các mã đang có trên màn (luồng dán Excel / gõ tay), thay cho
      // việc nạp cả danh mục về trình duyệt chỉ để dựng map code→mã hàng.
      if (codeList) query = query.in('material_code', codeList)
      if (idList) query = query.in('id', idList)
      // Tìm BỎ DẤU trên cột chuẩn-hoá `search_norm` (mã + mô tả + tên ngắn + mã cũ):
      // gõ "nha dam" ra "Nha Đam". Từ khóa chuẩn hoá bằng ĐÚNG công thức của cột (normalizeSearchTerm).
      if (search) query = query.ilike('search_norm', `%${safeSearch(normalizeSearchTerm(search))}%`)
      return query
    }
    // limit=N → 1 round-trip, dừng ở N dòng (typeahead). Không limit: phân trang SONG SONG
    // (helper) — >1000 mã cần 2+ round-trip, chạy đồng thời giảm độ trễ (trước ~3.5s nối tiếp).
    if (cap > 0) {
      const { data, error } = await buildQuery().limit(cap)
      if (error) throw error
      return ok(res, data ?? [])
    }
    const out = await fetchAllRowsParallel(buildQuery)
    ok(res, out)
  } catch (e) { return failAny(res, e) }
}

export async function getMaterial(req: Request, res: Response) {
  try {
    const { data, error } = await supabase
      .from('Material')
      .select('*, manufacturer:Manufacturer(id, code, name)')
      .eq('id', req.params.id)
      .maybeSingle()
    if (error) throw error
    if (!data) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy hàng hóa')
    ok(res, data)
  } catch (e) { return failAny(res, e) }
}

/**
 * HAI LÁ CHẮN CỦA CỬA UPLOAD, NAY DÙNG CHUNG CHO CẢ FORM (chốt 07/09).
 *
 * Cửa upload đã chặn loại hàng lạ từ 26/07 (`whTypeSet` trong `uploadExcel`), nhưng form Thêm/Sửa
 * mã hàng thì không — gửi `category:"QA49-LOAI-MA"` là ghi thẳng vào DB (đo 07/09, gói QA 49 phép
 * [16][24]). Loại mồ côi không nằm trong danh mục nên mọi bộ lọc/phân quyền theo Loại kho đều
 * không thấy mã đó: mã tồn tại mà biến mất khỏi màn hình của mọi người.
 * Cùng đợt: quy cách nhận SỐ ÂM (`cartons_per_pallet:-5`) — sức chứa âm thì phép đếm chỗ trống
 * của vị trí kho tính ra số vô nghĩa.
 * `categoryAllowed` (phạm vi của NGƯỜI DÙNG) và hàm này (giá trị CÓ THẬT trong danh mục) là hai
 * câu hỏi khác nhau — phải hỏi cả hai.
 */
async function unknownCategoryError(category: unknown): Promise<string | null> {
  const c = category == null ? '' : String(category).trim()
  if (!c) return null
  const { data } = await supabase.from('LookupValue').select('value').eq('type', 'warehouse_type')
  const known = ((data ?? []) as { value: string }[]).map(r => String(r.value))
  if (known.includes(c)) return null
  return `Loại hàng "${c}" không có trong danh mục Loại kho (${known.join(', ') || 'danh mục đang trống'})`
    + ' — khai ở Cài đặt WMS › Loại kho trước, đừng gõ tự do.'
}

// Trường quy cách nhận số ÂM ở cả form lẫn API; tên field giữ nguyên như body để câu lỗi chỉ đúng ô.
const NON_NEGATIVE_FIELDS: Record<string, string> = {
  weight_kg: 'Khối lượng', cartons_per_pallet: 'Thùng/Pallet', cartons_per_pallet_mn: 'Thùng/Pallet (MN)',
  units_per_carton: 'Hộp/Thùng', pallet_per_ea: 'Pallet/EA', shelf_life_days: 'Hạn dùng (ngày)',
  carton_length_mm: 'Dài thùng', carton_width_mm: 'Rộng thùng', carton_height_mm: 'Cao thùng',
  max_stack_layers: 'Số lớp chồng tối đa', loose_stack_layers: 'Chồng khi xếp xá',
}
function negativeNumberError(body: Record<string, unknown>): string | null {
  for (const [key, label] of Object.entries(NON_NEGATIVE_FIELDS)) {
    const raw = body[key]
    if (raw === undefined || raw === null || raw === '') continue
    const n = Number(raw)
    if (Number.isFinite(n) && n < 0) return `${label} không được là số âm (đang nhận ${raw})`
  }
  return null
}

// Hạn lưu bồn (giờ) của mã bán thành phẩm — MES 14/11. Trống = không giới hạn. Một validator cho create + update.
function tankHoldHoursOf(v: unknown): { value: number | null } | { error: string } {
  if (v === null || v === undefined || v === '') return { value: null }
  const n = Number(v)
  if (typeof v === 'boolean' || !Number.isInteger(n) || n < 1 || n > 8760) return { error: 'Hạn lưu bồn phải là số giờ nguyên từ 1 tới 8760 (để trống = không giới hạn)' }
  return { value: n }
}
// Khai hạn lưu bồn chỉ cho mã bán thành phẩm (cùng luật cửa Cài đặt MES — `btpUseError`); gỡ (null) thì mã nào cũng được.
const HOLD_NOT_BTP_MSG = 'Hạn lưu bồn chỉ khai cho mã bán thành phẩm — tích "Bán thành phẩm" cho mã này trước'
// 30/11 — bốn trường MES của mã bán thành phẩm: quy đổi 1 KG = ? lít (bồn tính lít) · mã BTP cha của mã DỊCH · mã dịch mặc định · mã yêu cầu mẻ dịch.
// Một hàm đọc cho create + update; luật cha / con (cha phải là mã BTP, không lồng hai tầng, một mặc định) do trigger DB material_dich_guard gác.
function mesFieldsOf(body: Record<string, unknown>): { patch: Record<string, unknown> } | { error: string } {
  const patch: Record<string, unknown> = {}
  if (body.liters_per_kg !== undefined) {
    if (body.liters_per_kg === null || body.liters_per_kg === '') patch.liters_per_kg = null
    else {
      const n = Number(body.liters_per_kg)
      if (typeof body.liters_per_kg === 'boolean' || !Number.isFinite(n) || n <= 0 || n > 100) return { error: 'Quy đổi 1 KG ra lít phải là số lớn hơn 0 và không quá 100' }
      patch.liters_per_kg = Math.round(n * 10000) / 10000
    }
  }
  if (body.dich_parent_id !== undefined) patch.dich_parent_id = body.dich_parent_id ? String(body.dich_parent_id) : null
  if (body.dich_default !== undefined) patch.dich_default = Boolean(body.dich_default)
  if (body.dich_required !== undefined) patch.dich_required = Boolean(body.dich_required)
  return { patch }
}
/** 30/11 (user: "chức năng ở MES này thì có admin và Phó phòng QA, Trưởng phòng QA làm được thôi"): 4 trường MES của mã hàng cần quyền riêng
 *  production.manage_dich ở MỌI cửa ghi Mã hàng (form · Excel · cửa Sản xuất gọi lại đúng hai hàm create / update dưới đây). */
export const MES_MATERIAL_KEYS = ['liters_per_kg', 'dich_parent_id', 'dich_default', 'dich_required'] as const
export const MES_PERM_MSG = 'Khai mã dịch / quy đổi lít / "mã yêu cầu mẻ dịch" cần quyền "Khai mã dịch" của Sản xuất (MES)'
/** Quy đổi lít, mã dịch, hạn lưu bồn là mục dùng chung của Sản xuất: sửa qua Mã hàng cũng theo đúng luật của Cài đặt MES (28/12) — quyền "Khai mã dịch"
 *  VÀ phạm vi (Toàn quốc hoặc giữ đủ kho chế biến). null = được sửa. */
async function mesDenied(req: Request, isNew: boolean): Promise<[code: string, message: string] | null> {
  const b = req.body as Record<string, unknown>
  const dich = MES_MATERIAL_KEYS.some(k => b[k] !== undefined)
  if (dich && !hasPerm(req, 'production', 'manage_dich')) return ['FORBIDDEN', MES_PERM_MSG]
  const hold = isNew ? b.tank_hold_hours != null && b.tank_hold_hours !== '' : b.tank_hold_hours !== undefined
  return (dich || hold) && !(await canEditKitchenShared(req)) ? ['SCOPE_LIMITED', SHARED_KITCHENS_MSG] : null
}
/** 30/11 (user: "Mã BTP bắt buộc phải khai quy đổi lít kg"): mã bán thành phẩm tính KG (kể cả mã dịch) phải có "1 KG = ? L" — bồn tính lít,
 *  thiếu số này thì mở mẻ không quy đổi được. Kiểm khi TẠO mã BTP, khi BẬT cờ BTP, khi xoá trống quy đổi, khi đổi đơn vị (form · cửa Sản xuất · Excel). */
export const BTP_RATIO_MSG = 'Mã bán thành phẩm tính KG phải khai quy đổi "1 KG = ? L" (bồn tính lít) — người khai cần quyền "Khai mã dịch" của Sản xuất (MES)'
const notLiter = (u: unknown) => String(u ?? '').trim().toUpperCase() !== 'L'
const MES_NOT_BTP_MSG = 'Quy đổi lít / mã dịch chỉ khai cho mã bán thành phẩm — tích "Bán thành phẩm" cho mã này trước'

export async function createMaterial(req: Request, res: Response) {
  try {
    const {
      material_code, material_description, custom_short_name,
      category, product_type, manufacturer_id, notes, no_qr_tracking,
      weight_kg, cartons_per_pallet, cartons_per_pallet_mn,
      units_per_carton, pallet_per_ea, shelf_life_days, storage_category, old_code, image_url,
      warehouse_pallet_overrides, supplier_shelf_life_overrides, batch_prefix,
      carton_length_mm, carton_width_mm, carton_height_mm, max_stack_layers, loose_stack_layers, stack_on_top,
      base_unit, entry_unit, is_non_stock, is_pallet_carrier, tank_hold_hours, is_semi_finished,
    } = req.body
    if (!material_code || !material_description)
      return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu material_code hoặc material_description')
    const th = tankHoldHoursOf(tank_hold_hours)
    if ('error' in th) return fail(res, 400, 'VALIDATION_ERROR', th.error)
    const tankHold = th.value
    const btpErr = semiFinishedFlagError({ is_semi_finished: Boolean(is_semi_finished), base_unit, is_non_stock: Boolean(is_non_stock), is_pallet_carrier: Boolean(is_pallet_carrier) })
    if (btpErr) return fail(res, 400, 'VALIDATION_ERROR', btpErr)
    if (tankHold != null && !is_semi_finished) return fail(res, 400, 'VALIDATION_ERROR', HOLD_NOT_BTP_MSG)
    const denied = await mesDenied(req, true)
    if (denied) return fail(res, 403, ...denied)
    const mes = mesFieldsOf(req.body as Record<string, unknown>)
    if ('error' in mes) return fail(res, 400, 'VALIDATION_ERROR', mes.error)
    if (!is_semi_finished && (mes.patch.liters_per_kg != null || mes.patch.dich_parent_id || mes.patch.dich_required)) return fail(res, 400, 'VALIDATION_ERROR', MES_NOT_BTP_MSG)
    if (is_semi_finished && notLiter(base_unit) && mes.patch.liters_per_kg == null) return fail(res, 400, 'VALIDATION_ERROR', BTP_RATIO_MSG)
    // Scope Loại hàng: không tạo mã thuộc loại ngoài phạm vi (mã chưa gán loại → cho qua)
    if (!categoryAllowed(req, category)) return fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG)
    const catErr = await unknownCategoryError(category)
    if (catErr) return fail(res, 400, 'VALIDATION_ERROR', catErr)
    const negErr = negativeNumberError(req.body as Record<string, unknown>)
    if (negErr) return fail(res, 400, 'VALIDATION_ERROR', negErr)
    // Entry unit đòi hệ số 1 Entry = N Base (dùng lại units_per_carton) + Entry PHẢI KHÁC Base (bằng nhau thì nhân EA/thùng sẽ sai) —
    // cùng một luật với form sửa mã và nạp Excel (entryPairError)
    {
      const pairErr = entryPairError(effectiveEntryPair({ entry: entry_unit, factor: units_per_carton, base: base_unit }, null))
      if (pairErr === 'factor') return fail(res, 400, 'VALIDATION_ERROR', 'Có Đơn vị nhập liệu (entry) thì hệ số "1 Entry = N Base" (ô Hộp/thùng) phải > 0')
      if (pairErr === 'same') return fail(res, 400, 'VALIDATION_ERROR', 'Entry Unit phải KHÁC Base Unit (vd Base=HOP thì Entry không được HOP)')
    }

    const short_name = buildShortName(material_description, material_code, custom_short_name)
    const palColor = parsePalletColor(req.body.pallet_color)
    if ('error' in palColor) return fail(res, 400, 'VALIDATION_ERROR', palColor.error)
    // 27/11: mã đơn vị đo (KG, L… — cờ ở danh mục Đơn vị tính) khai Entry Unit ⇒ quy cách GỢI Ý (pack_unit / pack_size)
    const unitCols = splitEntryPack(base_unit, entry_unit, units_per_carton != null ? Number(units_per_carton) : null, await loadMeasureUnitCodes())

    const { data, error } = await supabase
      .from('Material')
      .insert({
        id:            randomUUID(),
        material_code: String(material_code).trim(),
        material_description: String(material_description).trim(),
        short_name,
        custom_short_name: custom_short_name ? String(custom_short_name).trim() : null,
        category: category ?? null,
        product_type: product_type ?? null,
        weight_kg: weight_kg != null ? weight_kg : null,
        cartons_per_pallet: cartons_per_pallet != null ? Number(cartons_per_pallet) : null,
        cartons_per_pallet_mn: cartons_per_pallet_mn != null ? Number(cartons_per_pallet_mn) : null,
        units_per_carton: unitCols.units_per_carton,
        pack_unit: unitCols.pack_unit,
        pack_size: unitCols.pack_size,
        pallet_per_ea: pallet_per_ea != null ? Number(pallet_per_ea) : null,
        shelf_life_days: shelf_life_days != null ? Number(shelf_life_days) : null,
        carton_length_mm: carton_length_mm != null ? Number(carton_length_mm) : null,
        carton_width_mm:  carton_width_mm  != null ? Number(carton_width_mm)  : null,
        carton_height_mm: carton_height_mm != null ? Number(carton_height_mm) : null,
        max_stack_layers: max_stack_layers != null ? Number(max_stack_layers) : null,
        loose_stack_layers: loose_stack_layers != null ? Number(loose_stack_layers) : null,
        stack_on_top:     Boolean(stack_on_top),
        base_unit: base_unit ? String(base_unit).trim().toUpperCase() : null,
        entry_unit: unitCols.entry_unit,
        is_non_stock: Boolean(is_non_stock),
        is_pallet_carrier: Boolean(is_pallet_carrier),   // mã PALLET mang hàng (Loscam) — loại khỏi đếm Pallet chuyến
        is_semi_finished: Boolean(is_semi_finished),     // bán thành phẩm (dịch trộn, vào bồn) — Sản xuất chỉ nhận mã này (C117)
        pallet_color: palColor.value,                    // màu vẽ pallet trên sơ đồ 3D (chỉ nghĩa khi là pallet)
        storage_category: storage_category ?? null,
        old_code: old_code ? String(old_code).trim() : null,
        batch_prefix: batch_prefix ? String(batch_prefix).trim().toUpperCase() : null,
        tank_hold_hours: tankHold,
        ...mes.patch,
        image_url: image_url ?? null,
        manufacturer_id: manufacturer_id ?? null,
        notes: notes ?? null,
        no_qr_tracking: Boolean(no_qr_tracking),
        warehouse_pallet_overrides: Array.isArray(warehouse_pallet_overrides) ? warehouse_pallet_overrides : [],
        supplier_shelf_life_overrides: Array.isArray(supplier_shelf_life_overrides) ? supplier_shelf_life_overrides : [],
        created_by: req.user?.name || null,
        updated_by: req.user?.name || null,
        updated_at: new Date().toISOString(),
      })
      .select('*, manufacturer:Manufacturer(id, code, name)')
      .single()

    if (error) {
      if (error.code === '23505') return fail(res, 409, 'DUPLICATE', 'Mã hàng đã tồn tại')
      if (error.code === '23503') return fail(res, 404, 'NOT_FOUND', 'Nhà máy không tồn tại')
      return fail(res, error)   // chốt chặn đơn vị của DB (trg_material_unit_kind) nói câu tiếng người ⇒ 409, không thành 500
    }
    ok(res, data)
  } catch (e) { return failAny(res, e) }
}

export async function updateMaterial(req: Request, res: Response) {
  try {
    const {
      material_description, custom_short_name, category, product_type,
      manufacturer_id, notes, is_active, no_qr_tracking,
      weight_kg, cartons_per_pallet, cartons_per_pallet_mn,
      units_per_carton, pallet_per_ea, shelf_life_days, storage_category, old_code, image_url,
      warehouse_pallet_overrides, supplier_shelf_life_overrides, batch_prefix,
      carton_length_mm, carton_width_mm, carton_height_mm, max_stack_layers, loose_stack_layers, stack_on_top,
      base_unit, entry_unit, is_non_stock, is_pallet_carrier, tank_hold_hours, is_semi_finished,
    } = req.body

    // Scope Loại hàng: chỉ sửa mã thuộc loại được phép + không đổi sang loại ngoài phạm vi (mã chưa gán loại → cho qua)
    {
      const { data: curCat } = await supabase.from('Material').select('category').eq('id', req.params.id).maybeSingle()
      if (!categoryAllowed(req, (curCat as { category: string | null } | null)?.category)) return fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG)
      if (category !== undefined && !categoryAllowed(req, category)) return fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG)
    }
    if (category !== undefined) {
      const catErr = await unknownCategoryError(category)
      if (catErr) return fail(res, 400, 'VALIDATION_ERROR', catErr)
    }
    const negErr = negativeNumberError(req.body as Record<string, unknown>)
    if (negErr) return fail(res, 400, 'VALIDATION_ERROR', negErr)

    // Bán thành phẩm — kiểm theo GIÁ TRỊ HIỆU LỰC sau patch (đổi đơn vị của mã BTP sang EA cũng bị chặn; DB còn CHECK làm lưới cuối)
    const holdSet = tank_hold_hours !== undefined && tank_hold_hours !== null && tank_hold_hours !== ''
    if (is_semi_finished !== undefined || base_unit !== undefined || is_non_stock !== undefined || is_pallet_carrier !== undefined || holdSet) {
      const { data: cur } = await supabase.from('Material')
        .select('base_unit, is_semi_finished, is_non_stock, is_pallet_carrier').eq('id', req.params.id).maybeSingle()
      const eff = {
        is_semi_finished: is_semi_finished !== undefined ? Boolean(is_semi_finished) : Boolean(cur?.is_semi_finished),
        base_unit: base_unit !== undefined ? (base_unit ? String(base_unit) : null) : cur?.base_unit ?? null,
        is_non_stock: is_non_stock !== undefined ? Boolean(is_non_stock) : Boolean(cur?.is_non_stock),
        is_pallet_carrier: is_pallet_carrier !== undefined ? Boolean(is_pallet_carrier) : Boolean(cur?.is_pallet_carrier),
      }
      const btpErr = semiFinishedFlagError(eff)
      if (btpErr) return fail(res, 400, 'VALIDATION_ERROR', btpErr)
      if (holdSet && !eff.is_semi_finished) return fail(res, 400, 'VALIDATION_ERROR', HOLD_NOT_BTP_MSG)
      if (base_unit !== undefined && (eff.base_unit ?? '').toUpperCase() !== String(cur?.base_unit ?? '').toUpperCase()) {
        const inUse = (await baseUnitInUse([req.params.id])).get(req.params.id)
        if (inUse) return fail(res, 409, 'BASE_UNIT_IN_USE', baseUnitLockMsg(inUse))
      }
    }

    // Entry unit đòi hệ số 1 Entry = N Base + Entry PHẢI KHÁC Base — kiểm theo GIÁ TRỊ HIỆU LỰC sau patch
    let palletPatch: Partial<PalletFixState> = {}
    let unitPatch: Record<string, unknown> = {}
    if (entry_unit !== undefined || units_per_carton !== undefined || base_unit !== undefined) {
      const { data: cur } = await supabase.from('Material')
        .select('material_code, entry_unit, units_per_carton, pack_unit, pack_size, base_unit, cartons_per_pallet, cartons_per_pallet_mn, warehouse_pallet_overrides').eq('id', req.params.id).maybeSingle()
      // Entry "như người dùng thấy" = entry unit thật hoặc quy cách gợi ý (form hiện cả hai ở cùng ô) — cùng hàm với nạp Excel
      const eff = effectiveEntryPair({ entry: entry_unit, factor: units_per_carton, base: base_unit }, cur)
      const { entry: effEntry, factor: effUpc, base: effBase } = eff
      const pairErr = entryPairError(eff)
      if (pairErr === 'factor')
        return fail(res, 400, 'VALIDATION_ERROR', 'Có Đơn vị nhập liệu (entry) thì hệ số "1 Entry = N Base" (ô EA/thùng) phải > 0')
      if (pairErr === 'same')
        return fail(res, 400, 'VALIDATION_ERROR', 'Entry Unit phải KHÁC Base Unit (vd Base=HOP thì Entry không được HOP)')
      // 27/11: mã đơn vị đo (KG, L…) ⇒ Entry Unit khai ở form là quy cách GỢI Ý (pack_unit / pack_size), không phải entry unit
      const uc = splitEntryPack(effBase, effEntry, effUpc, await loadMeasureUnitCodes())
      unitPatch = { ...uc }
      // thêm / bỏ entry unit THẬT ⇒ số / pallet đổi đơn vị theo (palletUnitFix — chung với nạp Excel); quy cách gợi ý không đổi số / pallet
      if (cur) {
        const c = cur as PalletFixState & { material_code: string }
        const fix = palletUnitFix(c.material_code, c, {
          entry_unit: uc.entry_unit, units_per_carton: uc.units_per_carton, base_unit: effBase,
          cartons_per_pallet: cartons_per_pallet !== undefined ? (cartons_per_pallet != null ? Number(cartons_per_pallet) : null) : c.cartons_per_pallet,
          cartons_per_pallet_mn: cartons_per_pallet_mn !== undefined ? (cartons_per_pallet_mn != null ? Number(cartons_per_pallet_mn) : null) : c.cartons_per_pallet_mn,
          warehouse_pallet_overrides: warehouse_pallet_overrides !== undefined ? warehouse_pallet_overrides : c.warehouse_pallet_overrides,
        })
        if (fix.error) return fail(res, 400, 'VALIDATION_ERROR', fix.error)
        palletPatch = fix.patch
      }
    }

    let short_name: string | undefined
    if (material_description !== undefined || custom_short_name !== undefined) {
      const { data: current } = await supabase
        .from('Material').select('material_code, material_description, custom_short_name').eq('id', req.params.id).maybeSingle()
      if (!current) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy hàng hóa')
      short_name = buildShortName(
        material_description ?? current.material_description,
        current.material_code,
        custom_short_name !== undefined ? custom_short_name : current.custom_short_name
      )
    }

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
    if (material_description !== undefined) patch.material_description = String(material_description).trim()
    if (custom_short_name !== undefined) patch.custom_short_name = custom_short_name ? String(custom_short_name).trim() : null
    if (short_name !== undefined) patch.short_name = short_name
    if (category !== undefined) patch.category = category
    if (product_type !== undefined) patch.product_type = product_type
    if (weight_kg !== undefined) patch.weight_kg = weight_kg
    if (cartons_per_pallet !== undefined) patch.cartons_per_pallet = cartons_per_pallet != null ? Number(cartons_per_pallet) : null
    if (cartons_per_pallet_mn !== undefined) patch.cartons_per_pallet_mn = cartons_per_pallet_mn != null ? Number(cartons_per_pallet_mn) : null
    if (units_per_carton !== undefined) patch.units_per_carton = units_per_carton != null ? Number(units_per_carton) : null
    if (pallet_per_ea !== undefined) patch.pallet_per_ea = pallet_per_ea != null ? Number(pallet_per_ea) : null
    if (shelf_life_days !== undefined) patch.shelf_life_days = shelf_life_days != null ? Number(shelf_life_days) : null
    if (carton_length_mm !== undefined) patch.carton_length_mm = carton_length_mm != null ? Number(carton_length_mm) : null
    if (carton_width_mm  !== undefined) patch.carton_width_mm  = carton_width_mm  != null ? Number(carton_width_mm)  : null
    if (carton_height_mm !== undefined) patch.carton_height_mm = carton_height_mm != null ? Number(carton_height_mm) : null
    if (max_stack_layers !== undefined) patch.max_stack_layers = max_stack_layers != null ? Number(max_stack_layers) : null
    if (loose_stack_layers !== undefined) patch.loose_stack_layers = loose_stack_layers != null ? Number(loose_stack_layers) : null
    if (stack_on_top     !== undefined) patch.stack_on_top     = Boolean(stack_on_top)
    if (base_unit !== undefined)  patch.base_unit  = base_unit ? String(base_unit).trim().toUpperCase() : null
    if (entry_unit !== undefined) patch.entry_unit = entry_unit ? String(entry_unit).trim().toUpperCase() : null
    if (is_non_stock !== undefined) patch.is_non_stock = Boolean(is_non_stock)
    if (is_pallet_carrier !== undefined) patch.is_pallet_carrier = Boolean(is_pallet_carrier)
    if (is_semi_finished !== undefined) patch.is_semi_finished = Boolean(is_semi_finished)
    if (req.body.pallet_color !== undefined) {
      const pc = parsePalletColor(req.body.pallet_color)
      if ('error' in pc) return fail(res, 400, 'VALIDATION_ERROR', pc.error)
      patch.pallet_color = pc.value
    }
    if (storage_category !== undefined) patch.storage_category = storage_category
    if (old_code !== undefined) patch.old_code = old_code ? String(old_code).trim() : null
    if (batch_prefix !== undefined) patch.batch_prefix = batch_prefix ? String(batch_prefix).trim().toUpperCase() : null
    if (tank_hold_hours !== undefined) {
      const th = tankHoldHoursOf(tank_hold_hours)
      if ('error' in th) return fail(res, 400, 'VALIDATION_ERROR', th.error)
      patch.tank_hold_hours = th.value
    }
    {
      const denied = await mesDenied(req, false)
      if (denied) return fail(res, 403, ...denied)
      const mes = mesFieldsOf(req.body as Record<string, unknown>)
      if ('error' in mes) return fail(res, 400, 'VALIDATION_ERROR', mes.error)
      Object.assign(patch, mes.patch)
      // mã BTP tính KG phải có quy đổi lít — chỉ xét khi yêu cầu này CHẠM tới điều đó (bật cờ BTP · xoá trống quy đổi · đổi đơn vị)
      if (is_semi_finished === true || mes.patch.liters_per_kg === null || base_unit !== undefined) {
        const { data: c2 } = await supabase.from('Material').select('base_unit, is_semi_finished, liters_per_kg').eq('id', req.params.id).maybeSingle()
        const cur2 = c2 as { base_unit: string | null; is_semi_finished: boolean | null; liters_per_kg: number | null } | null
        const effBtp = is_semi_finished !== undefined ? Boolean(is_semi_finished) : Boolean(cur2?.is_semi_finished)
        const effBase = base_unit !== undefined ? base_unit : cur2?.base_unit
        const effL = mes.patch.liters_per_kg !== undefined ? mes.patch.liters_per_kg : cur2?.liters_per_kg ?? null
        const touched = (is_semi_finished === true && !cur2?.is_semi_finished) || mes.patch.liters_per_kg === null || (base_unit !== undefined && notLiter(base_unit) !== notLiter(cur2?.base_unit))
        if (effBtp && notLiter(effBase) && effL == null && touched) return fail(res, 400, 'VALIDATION_ERROR', BTP_RATIO_MSG)
      }
    }
    if (image_url !== undefined) patch.image_url = image_url
    if (manufacturer_id !== undefined) patch.manufacturer_id = manufacturer_id || null
    if (notes !== undefined) patch.notes = notes
    if (is_active !== undefined) patch.is_active = Boolean(is_active)
    if (no_qr_tracking !== undefined) patch.no_qr_tracking = Boolean(no_qr_tracking)
    if (warehouse_pallet_overrides !== undefined) patch.warehouse_pallet_overrides = Array.isArray(warehouse_pallet_overrides) ? warehouse_pallet_overrides : []
    if (supplier_shelf_life_overrides !== undefined) patch.supplier_shelf_life_overrides = Array.isArray(supplier_shelf_life_overrides) ? supplier_shelf_life_overrides : []
    Object.assign(patch, unitPatch)     // entry unit thật / quy cách gợi ý đã tách theo đơn vị gốc (splitEntryPack)
    Object.assign(patch, palletPatch)   // số / pallet đã đổi theo đơn vị quy cách mới (palletUnitFix)
    patch.updated_by = req.user?.name || null

    const { data, error } = await supabase
      .from('Material')
      .update(patch)
      .eq('id', req.params.id)
      .select('*, manufacturer:Manufacturer(id, code, name)')
      .maybeSingle()
    if (error) return fail(res, error)   // chốt chặn đơn vị của DB (trg_material_unit_kind) ⇒ 409 kèm câu, không thành 500
    if (!data) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy hàng hóa')
    ok(res, data)
  } catch (e) { return failAny(res, e) }
}

export async function deleteMaterial(req: Request, res: Response) {
  try {
    const { data, error } = await supabase
      .from('Material').update({ is_active: false, updated_at: new Date().toISOString() }).eq('id', req.params.id).select().maybeSingle()
    if (error) throw error
    if (!data) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy hàng hóa')
    ok(res, data)
  } catch (e) { return failAny(res, e) }
}

export async function listCategories(_req: Request, res: Response) {
  try {
    // DISTINCT dưới DB (RPC `material_categories`) — trước đây quét MỌI dòng Material về Node
    // rồi mới Set(): 10 round-trip ở 10.000 mã, chỉ để lấy ~5 giá trị.
    const { data, error } = await supabase.rpc('material_categories')
    if (error) throw error
    const cats = ((data ?? []) as { category: string }[]).map(r => r.category)
    ok(res, cats)
  } catch (e) { return failAny(res, e) }
}

// ─── Upload Excel: UPSERT Material theo material_code ────────────────────────
// Mirror scripts/import_materials.js: mã MỚI → thêm (Tên hàng bắt buộc); mã ĐÃ CÓ → cập nhật
// chỉ ô CÓ GIÁ TRỊ trong file (ô trống = giữ nguyên). short_name tự ghép khi file có Tên hàng hoặc Tên rút gọn (buildShortName).
// Map theo TÊN CỘT (đồng bộ VL06O/KHVC) — chịu ĐẢO cột + đổi tên nhãn; alias = {key + nhãn VN}.
// 'unit' (ĐVT cũ, cột Material.unit đã bỏ) giữ để đọc file cũ nhưng KHÔNG persist. batch_prefix (ĐV2 tem `;`),
// base_unit/entry_unit (Base Unit) — file ĐV1 không có các cột này thì bỏ trống (không bắt buộc).
const M_FIELDS: FieldDef[] = [
  { key: 'material_code',        label: 'Mã hàng',            aliases: ['ma hang'], required: true },
  { key: 'material_description', label: 'Tên hàng',           aliases: ['ten hang'] },
  { key: 'category',             label: 'Loại hàng',          aliases: ['loai hang'] },
  { key: 'unit',                 label: 'ĐVT (bỏ)',           aliases: [] },
  { key: 'cartons_per_pallet',   label: 'Thùng/Pallet',       aliases: ['thung pallet'], kind: 'num' },
  { key: 'units_per_carton',     label: 'Đv/Thùng',           aliases: ['dv thung'], kind: 'num' },
  { key: 'pallet_per_ea',        label: 'Pallet/EA',          aliases: ['pallet ea'], kind: 'num' },
  { key: 'weight_kg',            label: 'KL (kg)',            aliases: ['kl kg', 'kl', 'weight'], kind: 'num' },
  { key: 'shelf_life_days',      label: 'HSD (ngày)',         aliases: ['hsd ngay', 'hsd'], kind: 'num' },
  { key: 'product_type',         label: 'Loại SP',            aliases: ['loai sp'] },
  { key: 'custom_short_name',    label: 'Tên rút gọn',        aliases: ['ten rut gon'] },
  { key: 'notes',                label: 'Ghi chú',            aliases: ['ghi chu'] },
  { key: 'batch_prefix',         label: 'Mã tắt (mã lô)',     aliases: ['ma tat ma lo', 'ma tat'] },
  { key: 'carton_length_mm',     label: 'Thùng dài (mm)',     aliases: ['thung dai mm', 'thung dai'], kind: 'num' },
  { key: 'carton_width_mm',      label: 'Thùng rộng (mm)',    aliases: ['thung rong mm', 'thung rong'], kind: 'num' },
  { key: 'carton_height_mm',     label: 'Thùng cao (mm)',     aliases: ['thung cao mm', 'thung cao'], kind: 'num' },
  { key: 'max_stack_layers',     label: 'Số lớp tối đa',      aliases: ['so lop toi da'], kind: 'num' },
  { key: 'loose_stack_layers',   label: 'Chồng xá (lớp)',     aliases: ['chong xa lop', 'chong xa', 'chong khi xep xa'], kind: 'num' },
  { key: 'stack_on_top',         label: 'Xếp trên hàng khác', aliases: ['xep tren hang khac 1 0', 'xep tren hang khac'] },
  { key: 'is_active',            label: 'Trạng thái',         aliases: [] },
  { key: 'base_unit',            label: 'Base Unit',          aliases: ['base unit'] },
  { key: 'entry_unit',           label: 'Entry Unit',         aliases: ['entry unit'] },
  // '… 1 0' = nhãn dòng 1 của file mẫu ("Không quản QR (1/0)") — bỏ dòng key (dòng 2) không mất cột (20/11)
  { key: 'no_qr_tracking',       label: 'Không quản QR',      aliases: ['khong quan qr', 'khong quan qr 1 0'] },
  { key: 'is_non_stock',         label: 'Mã phi hàng hóa',    aliases: ['ma phi hang hoa', 'ma phi hang hoa 1 0'] },
  { key: 'is_pallet_carrier',    label: 'Pallet mang hàng',   aliases: ['pallet mang hang', 'pallet mang hang 1 0'] },
  { key: 'is_semi_finished',     label: 'Bán thành phẩm',     aliases: ['ban thanh pham', 'btp', 'ban thanh pham 1 0'] },
  // 30/11 — MES: quy đổi lít · mã dịch con · mã yêu cầu mẻ dịch (cùng luật + cùng quyền production.manage_dich với form)
  { key: 'liters_per_kg',        label: '1 KG = ? L',         aliases: ['1 kg l', '1 kg ? l', 'quy doi lit', 'lit kg', 'l kg'], kind: 'dec' },
  { key: 'dich_parent_code',     label: 'Mã dịch của mã BTP', aliases: ['ma dich cua ma btp', 'ma dich cua', 'ma btp cha', 'ma btp cua ma dich'] },
  { key: 'dich_default',         label: 'Mã dịch mặc định',   aliases: ['ma dich mac dinh', 'ma dich mac dinh 1 0'] },
  { key: 'dich_required',        label: 'Yêu cầu mẻ dịch',    aliases: ['yeu cau me dich', 'yeu cau me dich 1 0', 'ma yeu cau me dich'] },
]

const mStr = (v: unknown): string | null => { const s = String(v ?? '').trim(); return s || null }
// Trường số lượng/quy cách: chỉ nhận số HỮU HẠN, KHÔNG âm (âm/Infinity → null = coi như ô trống, giữ giá trị cũ khi merge)
// Số kiểu VN qua MỘT nguồn (utils/excelNumber): ô chữ "1.000" = một nghìn (bản cũ parseInt/parseFloat đọc ra 1 — 20/11, lớp vnNumber).
// Cột số nguyên giữ cách cắt phần lẻ như parseInt cũ.
const mNum = (v: unknown): number | null => { const n = excelNumber(v); return (n == null || !Number.isFinite(n) || n < 0) ? null : n }
const mInt = (v: unknown): number | null => { const n = mNum(v); return n == null ? null : Math.trunc(n) }
// Trường "N đơn vị TRONG 1 đơn vị khác" (Đv/Thùng, Thùng/Pallet, Pallet/EA): 0 là VÔ NGHĨA
// (hệ số quy đổi / sức chứa không thể bằng 0) → coi như ô TRỐNG. File thật 27/07 điền 0 cho
// 2.292 mã, ghi thẳng vào DB thành số rác. KHÁC với HSD=0 ("không hạn") và KL=0 — 0 ở đó CÓ nghĩa.
// Giữ đúng kiểu cột: Đv/Thùng + Thùng/Pallet là integer, Pallet/EA là numeric.
const mQtyInt = (v: unknown): number | null => { const n = mInt(v); return n != null && n > 0 ? n : null }
const mQtyNum = (v: unknown): number | null => { const n = mNum(v); return n != null && n > 0 ? n : null }
// Cờ 1/x/có/yes → true; 0/không/no → false; ô TRỐNG → null = giữ nguyên giá trị cũ
const mBool = (v: unknown): boolean | null => {
  const s = mStr(v)?.toLowerCase() ?? null
  return s == null ? null : ['1', 'x', 'true', 'có', 'co', 'yes'].includes(s)
}

export async function uploadExcel(req: Request, res: Response) {
  try {
    if (!req.file) return fail(res, 'Không có file upload', 400)
    const wb = readWorkbookSafe(req.file.buffer)
    if (!wb) return fail(res, BAD_EXCEL_MSG, 400)
    const ws = wb.Sheets[wb.SheetNames[0]]
    expandMergedCells(ws)   // file danh mục hay gộp ô Loại hàng/Nhóm cho cả cụm mã
    const { rows, missingRequired, rowNums, badCells } = parseSheetByHeader(ws, M_FIELDS)   // map theo TÊN cột (chịu đảo cột)
    if (missingRequired.length) return fail(res, `File thiếu cột bắt buộc: ${missingRequired.join(', ')} — kiểm tra đúng mẫu Mã hàng`, 400)
    if (!rows.length) return fail(res, 'Không có dòng dữ liệu nào', 400)

    // Nạp TẤT CẢ mã đã có (đủ cột để MERGE: ô trống trong file giữ giá trị cũ) — phân trang né cap-1000.
    // ⚠️ PHẢI đủ MỌI cột mà file có thể đắp: PostgREST upsert lấy HỢP các key của CẢ LÔ, nên cột chỉ
    // xuất hiện ở VÀI dòng sẽ bị set NULL ở những dòng còn lại. Thiếu cột ở đây = mất dữ liệu âm thầm
    // (26/07: file sửa 3 mã entry_unit + 25 mã category cùng lô → 25 mã kia MẤT entry_unit='CAR').
    type ExistingMat = {
      id: string; material_code: string; material_description: string | null; short_name: string | null
      custom_short_name: string | null; category: string | null; product_type: string | null
      weight_kg: number | null; cartons_per_pallet: number | null; units_per_carton: number | null
      pallet_per_ea: number | null; shelf_life_days: number | null; notes: string | null
      base_unit: string | null; entry_unit: string | null; batch_prefix: string | null
      carton_length_mm: number | null; carton_width_mm: number | null; carton_height_mm: number | null
      max_stack_layers: number | null; loose_stack_layers: number | null; stack_on_top: boolean
      no_qr_tracking: boolean; is_non_stock: boolean; is_pallet_carrier: boolean; is_semi_finished: boolean
      // 27/11: cần cho palletUnitFix (file thêm / bỏ đơn vị quy cách ⇒ số / pallet đổi đơn vị) — có mặt ở MỌI bản ghi upsert
      cartons_per_pallet_mn: number | null; warehouse_pallet_overrides: unknown
      // 27/11: quy cách gợi ý của mã đơn vị đo (splitEntryPack) — có mặt ở MỌI bản ghi upsert, thiếu là bị ghi NULL đè
      pack_unit: string | null; pack_size: number | null
      // 30/11: 4 cột MES — có mặt ở MỌI bản ghi upsert (thiếu là bị ghi NULL / false đè)
      liters_per_kg: number | null; dich_parent_id: string | null; dich_default: boolean; dich_required: boolean
      is_active: boolean
    }
    const existing = await fetchAllRowsParallel(() => supabase.from('Material').select(
      'id, material_code, material_description, short_name, custom_short_name, category, product_type, weight_kg, cartons_per_pallet, units_per_carton, pallet_per_ea, shelf_life_days, notes, base_unit, entry_unit, batch_prefix, carton_length_mm, carton_width_mm, carton_height_mm, max_stack_layers, loose_stack_layers, stack_on_top, no_qr_tracking, is_non_stock, is_pallet_carrier, is_semi_finished, cartons_per_pallet_mn, warehouse_pallet_overrides, pack_unit, pack_size, liters_per_kg, dich_parent_id, dich_default, dich_required, is_active'
    ).order('id')) as ExistingMat[]
    const existingByCode = new Map<string, ExistingMat>()
    for (const m of existing) existingByCode.set(String(m.material_code).trim(), m)
    // 22/12: file gõ mã khác chữ hoa thường ("abc1" / "ABC1") là CHÍNH mã đã có, không phải mã mới (DB chặn trùng không phân biệt hoa thường)
    const codeByUpper = new Map(existing.map(m => [String(m.material_code).trim().toUpperCase(), String(m.material_code).trim()]))
    const canonCode = (raw: unknown): string | null => {
      const s = mStr(raw); if (!s) return s
      const k = s.toUpperCase(); if (!codeByUpper.has(k)) codeByUpper.set(k, s)
      return codeByUpper.get(k) ?? s
    }

    // Danh mục Loại kho hợp lệ (để chặn loại lạ trong file → loại mồ côi)
    const { data: whTypes } = await supabase.from('LookupValue').select('value').eq('type', 'warehouse_type')
    const whTypeSet = new Set(((whTypes ?? []) as { value: string }[]).map(r => String(r.value)))

    const now = new Date().toISOString()
    let skipped = 0
    const errors: string[] = []

    // Gom record (không ghi DB trong vòng lặp) → mã đã có = UPSERT lô, mã mới = INSERT lô (nhanh như upload Tồn kho)
    const upsertByCode = new Map<string, Record<string, unknown>>()
    const insertByCode = new Map<string, Record<string, unknown>>()
    // 30/11 — cột MES: mã BTP cha khai bằng MÃ (đổi ra id sau khi đọc hết file, vì mã cha có thể nằm ở dòng dưới)
    const dichParentCode = new Map<string, string>()   // mã dịch → mã BTP cha (file khai)
    const dichDefaultSet = new Set<string>()           // mã dịch file khai là MẶC ĐỊNH
    let mesTouched = false

    for (const [i, row] of rows.entries()) {
      const material_code = canonCode(row.material_code)
      if (!material_code) { skipped++; continue }
      const bad = badCells.get(i)   // ô số gõ sai kiểu (C209): trước đây coi như ô trống hoặc đọc ra số khác
      if (bad) { errors.push(`Dòng ${rowNums[i]} (${material_code}) — ${bad.join('; ')}`); continue }

      const active = activeCell(row.is_active)
      if (active === undefined) { errors.push(`${material_code} — Trạng thái "${mStr(row.is_active)}" không hiểu được, chỉ nhận "Đang dùng" hoặc "Đã ẩn"`); continue }
      const description  = mStr(row.material_description)
      const customShort  = mStr(row.custom_short_name)
      const category     = mStr(row.category)
      const product_type = mStr(row.product_type)
      const weight_kg    = mNum(row.weight_kg)
      const cpp          = mQtyInt(row.cartons_per_pallet)   // 0 = ô trống (xem mQtyInt)
      const upc          = mQtyInt(row.units_per_carton)
      const ppe          = mQtyNum(row.pallet_per_ea)
      const sld          = mInt(row.shelf_life_days)
      const notes        = mStr(row.notes)
      const batchPrefix  = (() => { const s = mStr(row.batch_prefix); return s ? s.toUpperCase() : null })()  // ĐV2: mã tắt mã lô
      const cLen         = mNum(row.carton_length_mm)
      const cWid         = mNum(row.carton_width_mm)
      const cHei         = mNum(row.carton_height_mm)
      const maxLayers    = mInt(row.max_stack_layers)
      const looseLayers  = mQtyInt(row.loose_stack_layers)   // chồng khi xếp xá — trống = như số lớp pallet
      // Xếp trên hàng khác: 1/x/có/yes → true; 0/không/no → false; ô trống → giữ nguyên
      const onTop        = mBool(row.stack_on_top)
      const noQr         = mBool(row.no_qr_tracking)      // mã không quản QR (kho QTY, hàng không tem)
      const nonStock     = mBool(row.is_non_stock)        // mã chiết khấu/dịch vụ — loại khỏi Xuất/Nhập/Tồn
      const palletCarry  = mBool(row.is_pallet_carrier)   // pallet mang hàng (Loscam) — không đếm trùng
      const dichOf       = canonCode(row.dich_parent_code)     // mã dịch của mã BTP nào (mã hàng của mã cha)
      const semiFin      = dichOf ? true : mBool(row.is_semi_finished)    // bán thành phẩm (dịch trộn, vào bồn) — C117; mã dịch luôn là BTP
      const lpkRaw       = mStr(row.liters_per_kg) == null ? null : excelNumber(row.liters_per_kg)
      const dichDef      = mBool(row.dich_default)
      const dichReq      = mBool(row.dich_required)
      if (mStr(row.liters_per_kg) != null && !(lpkRaw != null && Number.isFinite(lpkRaw) && lpkRaw > 0 && lpkRaw <= 100)) { errors.push(`${material_code} — cột "1 KG = ? L" phải là số lớn hơn 0 và không quá 100`); continue }
      const lpk          = lpkRaw == null ? null : Math.round(lpkRaw * 10000) / 10000
      if (dichOf != null || lpk != null || dichDef != null || dichReq != null) mesTouched = true
      if (dichOf != null) dichParentCode.set(material_code, dichOf)
      if (dichDef === true) dichDefaultSet.add(material_code); else if (dichDef === false) dichDefaultSet.delete(material_code)
      const baseUnit     = (() => { const s = mStr(row.base_unit);  return s ? s.toUpperCase() : null })()
      const entryUnit    = (() => { const s = mStr(row.entry_unit); return s ? s.toUpperCase() : null })()
      // Đắp ô CÓ GIÁ TRỊ lên base (ô trống → giữ nguyên base)
      const apply = (base: Record<string, unknown>) => {
        if (description  != null) base.material_description = description
        if (customShort  != null) base.custom_short_name = customShort
        if (description != null || customShort != null) base.short_name = buildShortName(base.material_description as string | null, material_code, base.custom_short_name as string | null)
        if (category     != null) base.category = category
        if (product_type != null) base.product_type = product_type
        if (weight_kg    != null) base.weight_kg = weight_kg
        if (cpp          != null) base.cartons_per_pallet = cpp
        if (upc          != null) base.units_per_carton = upc
        if (ppe          != null) base.pallet_per_ea = ppe
        if (sld          != null) base.shelf_life_days = sld
        if (notes        != null) base.notes = notes
        if (batchPrefix  != null) base.batch_prefix = batchPrefix
        if (cLen         != null) base.carton_length_mm = cLen
        if (cWid         != null) base.carton_width_mm  = cWid
        if (cHei         != null) base.carton_height_mm = cHei
        if (maxLayers    != null) base.max_stack_layers = maxLayers
        if (looseLayers  != null) base.loose_stack_layers = looseLayers
        if (onTop        != null) base.stack_on_top = onTop
        if (baseUnit     != null) base.base_unit = baseUnit
        if (entryUnit    != null) base.entry_unit = entryUnit
        if (noQr         != null) base.no_qr_tracking = noQr
        if (nonStock     != null) base.is_non_stock = nonStock
        if (palletCarry  != null) base.is_pallet_carrier = palletCarry
        if (semiFin      != null) base.is_semi_finished = semiFin
        if (lpk          != null) base.liters_per_kg = lpk
        if (dichDef      != null) base.dich_default = dichDef
        if (dichReq      != null) base.dich_required = dichReq
        if (active       != null) base.is_active = active
        base.updated_at = now
        return base
      }

      const dbRow = existingByCode.get(material_code)
      // Scope Loại hàng: bỏ qua (báo lỗi) mã thuộc loại ngoài phạm vi user (mã mới chưa gán loại vẫn cho)
      const effCat = category ?? dbRow?.category ?? null
      if (!categoryAllowed(req, effCat)) { errors.push(`${material_code} — Loại hàng "${effCat ?? ''}" ngoài phạm vi của bạn`); continue }
      // Loại hàng phải CÓ trong danh mục Loại kho — file ghi loại lạ (vd 'PM01' khi danh mục là
      // 'POSM') từng ghi thẳng vào DB, sinh loại mồ côi: mã không lọt filter/scope nào, khu vực và
      // phân quyền theo loại không khớp. Chặn tại đây để user sửa file hoặc đổi tên loại trước.
      if (category && !whTypeSet.has(category)) {
        errors.push(`${material_code} — Loại hàng "${category}" không có trong danh mục Loại kho (hiện có: ${[...whTypeSet].join(', ')})`); continue
      }
      // BASE UNIT: validate cặp đơn vị theo GIÁ TRỊ HIỆU LỰC sau merge (file đắp lên DB) — cùng luật
      // với form tạo/sửa mã (createMaterial): entry đòi hệ số > 0, entry ≠ base. Thiếu guard này
      // upload từng cho tạo mã khai entry mà không hệ số → app coi như không entry (phát hiện smoke 23/07).
      {
        // Mã lặp nhiều dòng trong file: dòng trước đã đắp giá trị → tính vào hiệu lực (acc trước dbRow).
        // Ô trống = giữ bản đang có, đọc như form (entry unit thật hoặc quy cách gợi ý) — cùng hàm effectiveEntryPair với form sửa mã.
        const acc = (upsertByCode.get(material_code) ?? insertByCode.get(material_code)) as Record<string, unknown> | undefined
        const eff = effectiveEntryPair({ entry: entryUnit ?? undefined, factor: upc ?? undefined, base: baseUnit ?? undefined },
          (acc ?? dbRow) as Parameters<typeof effectiveEntryPair>[1])
        const { entry: effEntry, base: effBase } = eff
        const pairErr = entryPairError(eff)
        if (pairErr === 'factor') {
          errors.push(`${material_code} — có Entry Unit "${effEntry}" thì phải điền cột "Đv/Thùng" (số ${effBase ?? 'base'} trong 1 ${effEntry}) > 0`); continue
        }
        if (pairErr === 'same') {
          errors.push(`${material_code} — Entry unit phải KHÁC Base unit (đang cùng "${effEntry}")`); continue
        }
      }
      if (dbRow || upsertByCode.has(material_code)) {
        // Mã đã có (hoặc đã gặp ở dòng trước) → merge full record để UPSERT (giữ created_at vì không đưa vào payload)
        const base = upsertByCode.get(material_code) ?? {
          id: dbRow!.id, material_code,
          material_description: dbRow!.material_description, short_name: dbRow!.short_name,
          custom_short_name: dbRow!.custom_short_name, category: dbRow!.category, product_type: dbRow!.product_type,
          weight_kg: dbRow!.weight_kg, cartons_per_pallet: dbRow!.cartons_per_pallet,
          units_per_carton: dbRow!.units_per_carton, pallet_per_ea: dbRow!.pallet_per_ea,
          shelf_life_days: dbRow!.shelf_life_days, notes: dbRow!.notes,
          // Các cột dưới BẮT BUỘC có mặt dù file không đắp — xem cảnh báo ở khối nạp `existing`:
          // dòng nào thiếu key mà lô có key sẽ bị PostgREST ghi NULL đè.
          base_unit: dbRow!.base_unit, entry_unit: dbRow!.entry_unit, batch_prefix: dbRow!.batch_prefix,
          carton_length_mm: dbRow!.carton_length_mm, carton_width_mm: dbRow!.carton_width_mm,
          carton_height_mm: dbRow!.carton_height_mm, max_stack_layers: dbRow!.max_stack_layers,
          loose_stack_layers: dbRow!.loose_stack_layers,
          stack_on_top: dbRow!.stack_on_top, no_qr_tracking: dbRow!.no_qr_tracking,
          is_non_stock: dbRow!.is_non_stock, is_pallet_carrier: dbRow!.is_pallet_carrier,
          is_semi_finished: dbRow!.is_semi_finished,
          cartons_per_pallet_mn: dbRow!.cartons_per_pallet_mn, warehouse_pallet_overrides: dbRow!.warehouse_pallet_overrides,
          pack_unit: dbRow!.pack_unit, pack_size: dbRow!.pack_size,
          liters_per_kg: dbRow!.liters_per_kg, dich_parent_id: dbRow!.dich_parent_id, dich_default: dbRow!.dich_default, dich_required: dbRow!.dich_required,
          is_active: dbRow!.is_active,
        }
        upsertByCode.set(material_code, apply(base))
      } else if (insertByCode.has(material_code)) {
        apply(insertByCode.get(material_code)!)   // mã mới lặp lại trong cùng file → merge tiếp
      } else {
        if (!description) { errors.push(`${material_code} — thiếu Tên hàng (mã mới)`); continue }
        insertByCode.set(material_code, {
          id: randomUUID(), material_code, material_description: description, short_name: buildShortName(description, material_code, customShort),
          custom_short_name: customShort, category, product_type, weight_kg,
          cartons_per_pallet: cpp, units_per_carton: upc, pallet_per_ea: ppe,
          shelf_life_days: sld, notes, batch_prefix: batchPrefix,
          carton_length_mm: cLen, carton_width_mm: cWid, carton_height_mm: cHei,
          max_stack_layers: maxLayers, loose_stack_layers: looseLayers, stack_on_top: onTop ?? false,
          base_unit: baseUnit, entry_unit: entryUnit, pack_unit: null, pack_size: null,
          no_qr_tracking: noQr ?? false, is_non_stock: nonStock ?? false, is_pallet_carrier: palletCarry ?? false,
          is_semi_finished: semiFin ?? false,
          liters_per_kg: lpk, dich_parent_id: null, dich_default: dichDef ?? false, dich_required: dichReq ?? false,
          is_active: active ?? true, created_at: now, updated_at: now,
        })
      }
    }
    // Ẩn / hiện lại mã qua file: cùng quyền với nút Ẩn và form Sửa
    if (!hasPerm(req, 'materials', 'edit') && !hasPerm(req, 'materials', 'delete')) {
      for (const [code, rec] of upsertByCode) if (rec.is_active !== existingByCode.get(code)?.is_active) errors.push(`${code} — đổi Trạng thái cần quyền Sửa hoặc Ẩn mã hàng`)
    }
    // 30/11 — cột MES: cần quyền production.manage_dich (như form); mã BTP cha đổi từ MÃ ra id; cùng luật với trigger material_dich_guard
    // (cha phải là mã BTP, không lồng hai tầng) để báo lỗi TRƯỚC khi ghi (file là all-or-nothing).
    if (mesTouched && !hasPerm(req, 'production', 'manage_dich')) errors.push(`File có cột quy đổi lít / mã dịch / yêu cầu mẻ dịch — ${MES_PERM_MSG}. Xoá các cột đó khỏi file rồi nạp lại`)
    else if (mesTouched && !(await canEditKitchenShared(req))) errors.push(`File có cột quy đổi lít / mã dịch / yêu cầu mẻ dịch — ${SHARED_KITCHENS_MSG}. Xoá các cột đó khỏi file rồi nạp lại`)
    {
      const recOf = (code: string) => upsertByCode.get(code) ?? insertByCode.get(code)
      for (const [code, pCode] of dichParentCode) {
        const rec = recOf(code); if (!rec) continue   // dòng đã bị loại vì lỗi khác
        const pRec = recOf(pCode), pDb = existingByCode.get(pCode)
        const pid = (pRec?.id ?? pDb?.id) as string | undefined
        if (!pid) { errors.push(`${code} — cột "Mã dịch của mã BTP": không có mã hàng ${pCode}`); continue }
        if (pCode === code) { errors.push(`${code} — một mã không thể là mã dịch của chính nó`); continue }
        if (!(pRec ? pRec.is_semi_finished : pDb?.is_semi_finished)) { errors.push(`${code} — mã ${pCode} chưa là Bán thành phẩm nên không nhận mã dịch`); continue }
        if (dichParentCode.has(pCode) || (!pRec && pDb?.dich_parent_id) || (pRec && pRec.dich_parent_id)) { errors.push(`${code} — mã ${pCode} đang là mã dịch của mã khác (mã dịch không có mã dịch con)`); continue }
        rec.dich_parent_id = pid
      }
      // mã dịch file khai MẶC ĐỊNH ⇒ các mã dịch khác cùng cha có mặt trong file bỏ cờ (mã vắng mặt do trigger DB tự bỏ)
      for (const code of dichDefaultSet) {
        const rec = recOf(code); if (!rec?.dich_parent_id) { if (rec) errors.push(`${code} — "Mã dịch mặc định" chỉ khai cho mã dịch (điền cột "Mã dịch của mã BTP")`); continue }
        for (const [c2, r2] of [...upsertByCode, ...insertByCode]) if (c2 !== code && r2.dich_parent_id === rec.dich_parent_id && !dichDefaultSet.has(c2)) r2.dich_default = false
      }
      // mã MỚI là BTP / mã có sẵn được file BẬT cờ BTP, tính KG ⇒ phải có quy đổi lít (cùng luật form — BTP_RATIO_MSG)
      for (const [code, rec] of [...upsertByCode, ...insertByCode]) {
        const was = existingByCode.get(code)
        if (rec.is_semi_finished && !was?.is_semi_finished && notLiter(rec.base_unit) && rec.liters_per_kg == null) errors.push(`${code} — ${BTP_RATIO_MSG} (điền cột "1 KG = ? L")`)
      }
      for (const [code, rec] of [...upsertByCode, ...insertByCode]) {
        if (!rec.is_semi_finished && (rec.liters_per_kg != null || rec.dich_parent_id || rec.dich_required)) errors.push(`${code} — ${MES_NOT_BTP_MSG}`)
        if (rec.dich_parent_id && rec.dich_required) errors.push(`${code} — "Yêu cầu mẻ dịch" khai ở mã BTP, không khai ở mã dịch`)
      }
    }
    // Bán thành phẩm — cùng luật form (semiFinishedFlagError) trên bản CUỐI đã merge (mã khai nhiều dòng thì xét sau dòng cuối);
    // còn lỗi là cả file không ghi (all-or-nothing). DB còn CHECK material_semi_finished_chk làm lưới cuối.
    for (const [code, rec] of [...upsertByCode, ...insertByCode]) {
      const btpErr = semiFinishedFlagError(rec as Parameters<typeof semiFinishedFlagError>[0])
      if (btpErr) errors.push(`${code} — ${btpErr}`)
    }
    // 25/11 (X9): mã có sẵn mà file đổi đơn vị gốc trong lúc mã đang được dùng ⇒ lỗi (cả file không ghi — cùng luật form)
    const unitChanged = [...upsertByCode].filter(([code, rec]) => {
      const db0 = existingByCode.get(code)
      return !!db0 && String(rec.base_unit ?? '').toUpperCase() !== String(db0.base_unit ?? '').toUpperCase()
    })
    if (unitChanged.length) {
      const inUse = await baseUnitInUse(unitChanged.map(([code]) => existingByCode.get(code)!.id))
      for (const [code] of unitChanged) { const why = inUse.get(existingByCode.get(code)!.id); if (why) errors.push(`${code} — ${baseUnitLockMsg(why)}`) }
    }
    // 27/11: file thêm / bỏ đơn vị quy cách ⇒ số / pallet đổi đơn vị theo — CÙNG hàm palletUnitFix với form sửa mã.
    // Ô "Số / pallet" của file giữ nguyên số cũ (vd file xuất ra rồi chỉ điền thêm Entry Unit) ⇒ app tự đổi; gõ số mới ⇒ giữ số đã gõ.
    // 27/11: Entry Unit + Đv/Thùng của file ⇒ entry unit THẬT (mã đếm) hoặc QUY CÁCH GỢI Ý (mã đơn vị đo: KG, L…) — cùng hàm với
    // form (splitEntryPack). Ô trống giữ giá trị cũ: entry hiệu lực = entry unit hoặc quy cách gợi ý đang có (declaredEntry).
    const measureUnits = await loadMeasureUnitCodes()   // cờ Đơn vị đo của danh mục — đọc một lần cho cả file
    for (const rec of [...upsertByCode.values(), ...insertByCode.values()]) {
      const d = declaredEntry(rec as Parameters<typeof declaredEntry>[0])
      Object.assign(rec, splitEntryPack(rec.base_unit as string | null, d.entry, d.factor, measureUnits))
    }
    const palletNotes: string[] = []
    for (const [code, rec] of upsertByCode) {
      const db0 = existingByCode.get(code)
      if (!db0) continue
      const fix = palletUnitFix(code, db0, rec as unknown as PalletFixState)
      if (fix.error) { errors.push(fix.error); continue }
      Object.assign(rec, fix.patch)
      if (fix.changes.length) palletNotes.push(`${code} — đổi theo đơn vị quy cách mới: ${fix.changes.join('; ')}`)
    }
    // Mã MỚI phải đủ ô bắt buộc như form Thêm mã hàng (C125) — mã đã có thì không ép (sửa từng ô bằng file vẫn được)
    if (insertByCode.size) {
      const catRules = new Map((await getMaterialCategoryRules()).map(r => [r.c, r]))
      for (const [code, rec] of insertByCode) {
        const miss = materialMissingFields(rec as MaterialRequiredInput, catRules.get(String(rec.category ?? '')))
        if (miss.length) errors.push(`${code} — mã mới thiếu ${miss.join(', ')} (bắt buộc như khi thêm mã ở form)`)
      }
    }

    // ALL-OR-NOTHING (user chốt 27/07): còn 1 dòng lỗi là KHÔNG ghi gì.
    // Trước đây ghi per-row (dòng hợp lệ vẫn vào, dòng lỗi bị loại) → file 3.5k dòng có vài dòng
    // "khai entry mà thiếu số hộp/thùng" ghi vào 2.662 mã dở dang, phải xoá tay rồi up lại.
    // Đồng bộ với upload Tồn kho + Vị trí kho: sửa file rồi up lại, DB không bao giờ nửa vời.
    if (errors.length) {
      if (isPreflight(req)) return ok(res, buildPreflight({ unit: 'mã hàng', total: rows.length, skipped, errors, warnings: palletNotes }))
      return ok(res, { inserted: 0, updated: 0, skipped, errors })
    }

    let inserted = 0, updated = 0
    const insertRecords = [...insertByCode.values()]
    // Nhập lại cả danh mục đã tải về: chỉ ghi mã có ô khác đi, để số "Sẽ cập nhật" và ngày sửa nói đúng mã nào thật sự đổi
    const upsertRecords = [...upsertByCode].filter(([code, rec]) => {
      const was = existingByCode.get(code) as Record<string, unknown> | undefined
      return !was || Object.keys(rec).some(k => k !== 'updated_at' && JSON.stringify(rec[k] ?? null) !== JSON.stringify(was[k] ?? null))
    }).map(([, rec]) => rec)
    const unchanged = upsertByCode.size - upsertRecords.length
    const cats = new Set([...upsertByCode.values(), ...insertByCode.values()].map(r => String(r.category ?? '')))
    const missing = missingFromFile(existing.filter(x => x.is_active && cats.has(x.category ?? '')), x => upsertByCode.has(String(x.material_code).trim()))
    const missNotes = missing.map(x => `${x.material_code} — ${x.material_description ?? ''}: đang dùng trong app nhưng không có trong file. Giữ nguyên, không tự ẩn`)

    // KIỂM TRƯỚC: file sạch → báo "sẽ thêm N mã / sẽ cập nhật M mã" rồi dừng (chưa ghi)
    if (isPreflight(req)) return ok(res, buildPreflight({
      unit: 'mã hàng', total: rows.length, skipped,
      toInsert: insertRecords.length, toUpdate: upsertRecords.length, warnings: [...palletNotes, ...missNotes],
      extra: [{ label: 'Giống hệt trong app', value: unchanged }, ...(missing.length ? [{ label: 'Có trong app, vắng trong file', value: missing.length, warn: true }] : [])],
    }))

    // INSERT mã mới theo lô 500 (lỗi lô → từng dòng để chỉ đúng mã hỏng). 30/11: mã DỊCH mới ghi SAU CÙNG (sau cả lượt cập nhật) —
    // lúc đó mã BTP cha đã có trong DB và đã mang cờ Bán thành phẩm (trigger material_dich_guard đọc mã cha).
    const insertRecs = async (list: Record<string, unknown>[]) => {
    for (let i = 0; i < list.length; i += 500) {
      const chunk = list.slice(i, i + 500)
      const { error } = await supabase.from('Material').insert(chunk)
      if (!error) { inserted += chunk.length; continue }
      for (const rec of chunk) {
        const { error: e1 } = await supabase.from('Material').insert(rec)
        if (!e1) { inserted++; continue }
        if (e1.code === '23505') {
          // Thua đua: mã vừa được người khác tạo cùng lúc → chuyển thành UPDATE đè lên bản người thắng (last-write-wins)
          const { data: winner } = await supabase.from('Material').select('id').eq('material_code', rec.material_code).maybeSingle()
          if (winner?.id) {
            const { error: e2 } = await supabase.from('Material').upsert({ ...(rec as Record<string, unknown>), id: winner.id }, { onConflict: 'id' })
            if (!e2) { updated++; continue }
          }
          errors.push(`${rec.material_code} — mã vừa được người khác tạo cùng lúc, upload lại để cập nhật`)
          continue
        }
        errors.push(`${rec.material_code} — lỗi thêm: ${e1.message}`)
      }
    }
    }
    await insertRecs(insertRecords.filter(r => !r.dich_parent_id))

    // UPSERT mã đã có theo lô 500 (onConflict id) — thay 1800 update lẻ bằng ~4 roundtrip
    for (let i = 0; i < upsertRecords.length; i += 500) {
      const chunk = upsertRecords.slice(i, i + 500)
      const { error } = await supabase.from('Material').upsert(chunk, { onConflict: 'id' })
      if (!error) { updated += chunk.length; continue }
      for (const rec of chunk) {
        const { error: e1 } = await supabase.from('Material').upsert(rec, { onConflict: 'id' })
        if (e1) errors.push(`${rec.material_code} — lỗi cập nhật: ${e1.message}`)
        else updated++
      }
    }
    await insertRecs(insertRecords.filter(r => !!r.dich_parent_id))

    ok(res, { inserted, updated, unchanged, skipped, errors, warnings: palletNotes })
  } catch (e) { return failAny(res, e) }
}

// GET /api/masterdata/materials/pack-hints — QUY CÁCH GỢI Ý của mã cân / đong (27/11: đường 1 bao = 20 kg) cho dòng "50 bao" ở mọi
// màn số lượng (Tồn kho, Nhập, Xuất…). FE nạp MỘT lần lúc khởi động (setPackHints) — vài mã, không phải cả danh mục. Ai đăng nhập
// cũng đọc được (người xem tồn / xuất không có quyền Mã hàng); chỉ trả id + mã + quy cách, không trả gì khác của mã hàng.
export async function listPackHints(_req: Request, res: Response) {
  try {
    const rows = await fetchAllRowsParallel(() => supabase.from('Material')
      .select('id, material_code, pack_unit, pack_size').not('pack_unit', 'is', null).order('id'))
    ok(res, rows)
  } catch (e) { fail(res, e as PgLikeError) }
}
