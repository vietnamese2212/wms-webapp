import { Request, Response } from 'express'
import { IN_SLOT_STATUSES } from '../../utils/slotOccupancy'
import { fail } from '../../utils/response'
import { randomUUID } from 'crypto'
import { supabase } from '../../lib/supabase'
import { scopeCategoriesOf } from '../../utils/categoryScope'
import { fetchAllRowsParallel, isQueryTimeout, QUERY_TIMEOUT_MSG } from '../../utils/pagination'
import { normalizeQR } from '../../utils/qrParser'
import { parseListParam } from '../../utils/httpQuery'
import { safeFilterValue } from '../../utils/search'
import { zoneAccepts, zonesOverlap, eligibleRankedZones, bandOfIndex, type Band } from '../../utils/slottingBands'
import { invalidatePutawayZones } from '../../services/putawayContext'
import { logPalletMoves } from '../../services/palletMoveLog'
import { movePalletsChecked, logRideAlong } from '../../services/palletMove'
import { fetchAllByIdChunks } from '../../utils/pagination'
import { locationTakesCategory } from '../../utils/locationCategory'
import { getMonitorCacheSeconds } from '../../utils/settings'
import { slottingNeverTarget, slottingTakesMaterial } from '../../utils/putaway'

// ─── Slotting v2 (Tối ưu vị trí) — user chỉnh rule 17/07 ────────────────────
// 3 MỨC ĐỘ (filter trên trang, không cài đặt kho): EASY = gom mã về ít vị trí (giải
// phóng chỗ, không quan tâm date) · NORMAL = gom theo DATE + nguyên tắc FIFO/FEFO/LIFO
// (LIFO: date dài dồn VÀO vị trí date ngắn; FIFO/FEFO: date ngắn dồn vào vị trí date dài)
// · HARD = NORMAL + đảo khu theo ABC velocity (cần chỗ trống đệm).
// KHU ĐẶC THÙ (SCA lạnh…) = LOẠI KHO có sẵn (user chốt v3 — không trường khớp tay): khu có Loại
// CHỈ nhận mã đúng Loại; pallet nằm sai Loại khu → CẢNH BÁO; checkbox "kéo về đúng khu" lúc tạo KH
// (pull_wrong_zone) mới sinh lệnh kéo — mặc định tắt (hàng để tạm có chủ đích không bị đuổi).
// DÒNG KẾ HOẠCH GOM theo (mã + date): "Mã A date X — N pallet: vị trí 1 → 2", không per-pallet;
// tiến độ x/N suy sống từ vị trí hiện tại của các pallet trong entry_ids.

function ok(res: Response, data: unknown) {
  return res.status(200).json({ success: true, data })
}
function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n))
  return out
}

function guardWarehouse(req: Request, res: Response, warehouseId: string): boolean {
  if (req.user?.warehouse_scope === 'ASSIGNED') {
    const allowed: string[] = req.user.warehouse_ids ?? []
    if (!allowed.includes(warehouseId)) {
      fail(res, 403, 'FORBIDDEN', 'Kho ngoài phạm vi được phân quyền')
      return false
    }
  }
  return true
}

type Level = 'EASY' | 'NORMAL' | 'HARD'
type Principle = 'FIFO' | 'FEFO' | 'LIFO'
const LEVELS: Level[] = ['EASY', 'NORMAL', 'HARD']
const PRINCIPLES: Principle[] = ['FIFO', 'FEFO', 'LIFO']
// Số dòng cảnh báo "sai khu" gửi về FE (FE hiện 6 dòng + tooltip). Tổng vẫn đếm trên TOÀN BỘ.
const WARN_PREVIEW = 50

// ─── Kiểu dữ liệu từ RPC ─────────────────────────────────────────────────────
interface StatsZone { id: string; code: string; name: string; categories: string[] | null; pick_rank: number | null; flow_type: string | null; capacity: number; used_slots: number }
interface StatsMaterial { material_id: string; code: string; name: string | null; category: string | null; picks: number; cartons_out: number; pallets_touched: number; stock_pallets: number; stock_cartons: number; abc: 'A' | 'B' | 'C'; cum_share: number }
interface StatsPlacement { material_id: string; sub_code: string | null; pallets: number; cartons: number }
// slot_no_in = vị trí KHÔNG đưa hàng vào (kho tạm — không làm đích, hàng ở đó luôn kéo đi)
// slot_no_out = vị trí KHÔNG lấy hàng đi (hàng kẹt — loại khỏi nguồn). Optional: RPC cũ chưa có cột → undefined = false.
// is_pick_face = vị trí NHẶT LẺ (hàng do lệnh Fill hạ xuống) — P1 phải chừa ra, xem ghi chú ở P1.
interface StatsLocation { id: string; location_code: string; sub_code: string | null; max_pallets: number; used_slots: number; slot_no_in?: boolean; slot_no_out?: boolean; is_pick_face?: boolean }
interface Stats { total_picks: number; materials: StatsMaterial[]; placement: StatsPlacement[]; zones: StatsZone[]; locations: StatsLocation[] }

async function fetchStats(warehouseId: string, categories: string[] | null, days: number): Promise<{ stats?: Stats; notReady?: boolean; error?: string }> {
  const args = {
    p_warehouse_id: warehouseId,
    p_categories: categories && categories.length > 0 ? categories : null,
    p_days: days,
  }
  // CACHE (29/08): engine ABC quét lượt nhặt 30 ngày — 1 trong 3 endpoint duy nhất còn trả 500
  // (statement timeout) khi đông người, đo trong diễn tập 100 người dùng. Phân tích lịch sử 30
  // ngày thì không ai cần từng giây, nên cache là đổi rẻ nhất. Bản _cached chống cả giẫm đạp
  // (N người cùng miss → CHỈ MỘT tính). Tuổi tối đa = cờ `monitor_cache_seconds`, 0 = tắt.
  const ttl = await getMonitorCacheSeconds()
  let { data, error } = await supabase.rpc('slotting_stats_cached', { ...args, p_ttl_seconds: ttl })
  // Nhánh dự phòng cửa sổ triển khai (20260829 chưa apply) — đường cũ KHÔNG cache, nguyên vẹn.
  if (error?.code === 'PGRST202') ({ data, error } = await supabase.rpc('slotting_stats', args))
  if (error) {
    if (error.code === 'PGRST202' || /slotting_stats/i.test(error.message)) return { notReady: true }
    return { error: error.message }
  }
  return { stats: data as Stats }
}

// Luật khớp hàng ↔ khu + xếp band theo hạng nhặt: đã dời sang `utils/slottingBands.ts` (15/08) vì
// chiến thuật cất hàng "Theo ABC" cũng phải dùng ĐÚNG luật này — để mỗi bên một bản là hai module
// lại chỉ vào hai khu khác nhau, đúng bệnh cũ.

interface EnrichedMaterial extends StatsMaterial {
  zones_current: { sub_code: string | null; pallets: number; cartons: number }[]
  suggested_zones: string[]
  misplaced_pallets: number
}
function enrichMaterials(stats: Stats): EnrichedMaterial[] {
  const placementByMat = new Map<string, StatsPlacement[]>()
  for (const p of stats.placement) {
    const arr = placementByMat.get(p.material_id) ?? []
    arr.push(p)
    placementByMat.set(p.material_id, arr)
  }
  return stats.materials.map(mat => {
    const ranked = eligibleRankedZones(stats.zones, mat)
    const bands = new Map<string, Band>()
    ranked.forEach((z, i) => bands.set(z.code, bandOfIndex(i, ranked.length)))
    const placement = (placementByMat.get(mat.material_id) ?? []).sort((a, b) => b.pallets - a.pallets)
    const suggested = ranked.filter(z => bands.get(z.code) === mat.abc).map(z => z.code)
    let misplaced = 0
    for (const p of placement) {
      if (!p.sub_code) continue
      const band = bands.get(p.sub_code)
      if (band && band !== mat.abc) misplaced += p.pallets
    }
    return { ...mat, zones_current: placement.map(p => ({ sub_code: p.sub_code, pallets: p.pallets, cartons: p.cartons })), suggested_zones: suggested, misplaced_pallets: misplaced }
  })
}

// Cảnh báo LOẠI (từ placement — dùng cho GET analysis + preview): pallet nằm ở khu có Loại
// khác Loại của mã (vd hàng thường trong khu SCA, hoặc mã SCA lạc ra khu Thành phẩm).
// CHỈ cảnh báo mặc định; sinh lệnh kéo về = checkbox pull_wrong_zone lúc tạo kế hoạch.
interface CategoryWarning { type: 'WRONG_CATEGORY'; material_code: string; material_name: string | null; material_category: string | null; zone_code: string; zone_category: string; pallets: number }
function categoryWarnings(stats: Stats): CategoryWarning[] {
  const zoneByCode = new Map(stats.zones.map(z => [z.code, z]))
  const matById = new Map(stats.materials.map(m => [m.material_id, m]))
  const out: CategoryWarning[] = []
  for (const p of stats.placement) {
    if (!p.sub_code) continue
    const zone = zoneByCode.get(p.sub_code)
    const mat = matById.get(p.material_id)
    if (!zone || !mat || !zone.categories?.length) continue
    if (!zoneAccepts(zone, mat))
      out.push({ type: 'WRONG_CATEGORY', material_code: mat.code, material_name: mat.name, material_category: mat.category, zone_code: zone.code, zone_category: zone.categories.join(', '), pallets: p.pallets })
  }
  return out.sort((a, b) => b.pallets - a.pallets)
}

function parseDays(raw: unknown): number {
  const n = Number(raw ?? 30)
  if (!Number.isFinite(n)) return 30
  return Math.min(365, Math.max(7, Math.round(n)))
}

// GET /wms/slotting?warehouse_id=&categories=a,b&days=30
export async function getSlotting(req: Request, res: Response) {
  try {
    const warehouseId = String(req.query.warehouse_id ?? '')
    if (!warehouseId) return fail(res, 400, 'INVALID_INPUT', 'Thiếu warehouse_id')
    if (!guardWarehouse(req, res, warehouseId)) return
    const scopeCats = scopeCategoriesOf(req)
    // safeFilterValue: ký tự điều khiển (%00…) xuống Postgres text[] là 22021 → 500 (QA 21 bắt 06/08, cùng lỗ với cycle-count)
    const reqCats = (parseListParam(req.query.categories) ?? []).map(c => safeFilterValue(c)).filter(Boolean)
    const effCats = scopeCats
      ? (reqCats.length > 0 ? reqCats.filter(c => scopeCats.includes(c)) : scopeCats)
      : reqCats
    if (reqCats.length > 0 && effCats.length === 0)
      return fail(res, 403, 'FORBIDDEN', 'Loại kho chọn ngoài phạm vi được phân quyền')
    const days = parseDays(req.query.days)

    const { stats, notReady, error } = await fetchStats(warehouseId, effCats.length > 0 ? effCats : null, days)
    if (notReady) return fail(res, 503, 'NOT_READY', 'Chưa apply migration 20260717_slotting + 20260718_slotting_v2 (RPC slotting_stats)')
    // Quá hạn tính khi đông người truy vấn KHÔNG phải lỗi app — trả 503 kèm câu hướng dẫn thay vì
    // 500 "Lỗi hệ thống" (đo 29/08: 67 dòng error_logs của riêng màn này trong 3 giờ chạy tải,
    // đủ để rule cảnh báo "lỗi BE 24h" kêu oan).
    if (error && isQueryTimeout({ message: error })) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
    if (error || !stats) return fail(res, 500, 'DB_ERROR', error ?? 'RPC không trả dữ liệu')

    const materials = enrichMaterials(stats)
    const hasRanked = stats.zones.some(z => z.pick_rank != null)
    const zones = stats.zones.map(z => {
      // band hiển thị = band trong nhóm khu cùng nhóm Loại (giao ≥1 loại) với chính khu đó
      const ranked = stats.zones
        .filter(zz => zz.pick_rank != null && zonesOverlap(zz.categories, z.categories))
        .sort((a, b) => (a.pick_rank! - b.pick_rank!) || a.code.localeCompare(b.code))
      const idx = ranked.findIndex(r => r.code === z.code)
      return { ...z, band: z.pick_rank != null && idx >= 0 ? bandOfIndex(idx, ranked.length) : null }
    })
    // Cảnh báo "hàng nằm sai khu": TRẢ TỐI ĐA 50 DÒNG + tổng đếm trên toàn bộ.
    // FE chỉ hiện 6 dòng đầu + "…+N", còn lại nhồi vào tooltip — mà tooltip 3.269 dòng thì
    // không ai đọc. Đo 28/07: gửi cả danh sách = 598KB/3.269 dòng (~183 B/dòng) ⇒ kho lớn hơn
    // là vượt trần 4,5MB của Vercel chỉ vì phần tooltip không dùng được.
    const allWarnings = categoryWarnings(stats)

    // Bảng ABC: PHÂN TRANG. Đo 28/07 với 2.378 mã = 902KB; danh mục 10.000 mã ≈ 3,8MB, cộng phần
    // còn lại là vượt trần 4,5MB của Vercel.
    // ⚠️ XẾP HẠNG vẫn phải tính trên TOÀN BỘ mã: hạng A/B/C là % LŨY KẾ lượt nhặt, cắt trang trước
    // khi xếp hạng thì trang 2 sẽ toàn hạng A (mỗi trang tự tính lũy kế lại) — sai hoàn toàn.
    // Nên: engine xếp hạng đủ tập → mới cắt trang → và các ô SummaryBand đếm trên ĐỦ TẬP.
    const pageNum  = Math.max(1, parseInt(String(req.query.page ?? '1'), 10) || 1)
    const pageSize = Math.min(1000, Math.max(1, parseInt(String(req.query.page_size ?? '200'), 10) || 200))
    // Tìm mã/tên: lọc ở SERVER (lọc client sau khi phân trang = lọc trên đúng 1 trang)
    const term = String(req.query.search ?? '').trim().toLowerCase()
    const filtered = term
      ? materials.filter(m => `${m.code} ${m.name ?? ''}`.toLowerCase().includes(term))
      : materials
    const offset = (pageNum - 1) * pageSize

    return ok(res, {
      window_days: days, total_picks: stats.total_picks, has_ranked_zones: hasRanked,
      zones,
      materials: filtered.slice(offset, offset + pageSize),
      materials_total: filtered.length,
      page: pageNum, page_size: pageSize,
      // 5 ô SummaryBand đếm trên TOÀN BỘ mã khớp lọc (đếm ở FE = chỉ đếm trang đang xem)
      n_a: filtered.filter(m => m.abc === 'A').length,
      n_b: filtered.filter(m => m.abc === 'B').length,
      n_c: filtered.filter(m => m.abc === 'C').length,
      misplaced_mats:    filtered.filter(m => m.misplaced_pallets > 0).length,
      misplaced_pallets: filtered.reduce((s, m) => s + m.misplaced_pallets, 0),
      warnings: allWarnings.slice(0, WARN_PREVIEW),
      warnings_total: allWarnings.length,
      warnings_pallets: allWarnings.reduce((s, w) => s + w.pallets, 0),
    })
  } catch (e) { console.error(e); return fail(res, 500, 'SERVER_ERROR', String(e)) }
}

// ─── Engine sinh gợi ý (preview) ─────────────────────────────────────────────
interface EntryRow { id: string; material_id: string; location_id: string; production_date: string | null; import_date: string | null; expiry_date: string | null }

// date đại diện theo nguyên tắc: FEFO = HSD (thiếu thì NSX); FIFO/LIFO = NGÀY NHẬP KHO (18/11 — cùng nghĩa FIFO của luật
// luân chuyển utils/rotation.ts: user chốt "FIFO theo ngày nhập"). Đọc phần ngày của chuỗi, không qua đồng hồ máy chủ.
function dateKeyOf(e: EntryRow, principle: Principle): string | null {
  const raw = principle === 'FEFO' ? (e.expiry_date ?? e.production_date) : e.import_date
  return raw ? String(raw).slice(0, 10) : null
}
function flowNote(zone: StatsZone | undefined, principle: Principle): string | null {
  if (!zone?.flow_type) return null
  if (zone.flow_type === 'FLOW_THROUGH') return 'Đưa pallet vào từ ĐẦU NHẬP của dãy'
  // SAME_END: pallet cần lấy trước phải nằm NGOÀI — FIFO/FEFO = date ngắn ngoài; LIFO = date dài ngoài
  return principle === 'LIFO'
    ? 'Xuất nhập cùng 1 đầu — xếp date DÀI ở ngoài cùng (LIFO lấy hàng mới trước)'
    : `Xuất nhập cùng 1 đầu — xếp date NGẮN ở ngoài cùng (${principle} lấy date ngắn trước)`
}

interface PlanLineDraft {
  material_id: string; material_code: string | null; material_name: string | null
  date_key: string | null; n_pallets: number; entry_ids: string[]
  abc: Band | null; reason: string; flow_note: string | null; priority: number; pass: number
  from_location_id: string | null; from_location_code: string | null
  to_location_id: string; to_location_code: string | null
}

// POST /wms/slotting/plans/preview { warehouse_id, level, principle, days, max_moves, pull_wrong_zone?, categories? }
export async function previewPlan(req: Request, res: Response) {
  try {
    const { warehouse_id, level: rawLevel, principle: rawPrinciple, days: rawDays, max_moves, pull_wrong_zone, categories, pallet_kind } = req.body as {
      warehouse_id?: string; level?: string; principle?: string; days?: number; max_moves?: number; pull_wrong_zone?: boolean; categories?: string[]; pallet_kind?: string
    }
    // Hàng chẵn/lẻ (user 18/07 "hầu hết chỉ dồn hàng chẵn"): FULL = pallet ĐỦ TẢI 1 pallet đầy
    // (tồn ≥ cartons_per_pallet × units_per_carton) · PARTIAL = pallet CHƯA đủ tải (nhập lẻ HOẶC
    // đã bốc dở) · ALL = cả hai. Mã chưa khai cartons_per_pallet → fallback tồn ≥ nhập (logic cũ).
    // KHÔNG dùng "tồn ≥ nhập" làm chuẩn đầy: pallet NHẬP LẺ (tồn = nhập nhưng ít hơn 1 pallet đầy,
    // vd 7 hộp / 1440) là hàng lẻ nhưng bị lọt vào "chẵn" (user báo lỗi 23/07). Pallet bị loại
    // vẫn tính CHIẾM CHỖ ở vị trí (không làm nguồn/không bị xáo trộn).
    const palletKind: 'FULL' | 'PARTIAL' | 'ALL' = pallet_kind === 'PARTIAL' || pallet_kind === 'ALL' ? pallet_kind : pallet_kind === 'FULL' ? 'FULL' : 'ALL'
    if (!warehouse_id) return fail(res, 400, 'INVALID_INPUT', 'Thiếu warehouse_id')
    if (!guardWarehouse(req, res, warehouse_id)) return
    const level: Level = LEVELS.includes(rawLevel as Level) ? rawLevel as Level : 'NORMAL'
    const principle: Principle = PRINCIPLES.includes(rawPrinciple as Principle) ? rawPrinciple as Principle : 'FEFO'
    const scopeCats = scopeCategoriesOf(req)
    const reqCats = Array.isArray(categories) ? categories.filter(Boolean) : []
    const effCats = scopeCats
      ? (reqCats.length > 0 ? reqCats.filter(c => scopeCats.includes(c)) : scopeCats)
      : reqCats
    // Nguyên tắc (user 18/07): PHẢI chọn Loại kho mới được sinh kế hoạch —
    // kế hoạch đi theo từng loại hàng, không trộn Thành phẩm/Thùng/Raw trong 1 bản
    if (reqCats.length === 0)
      return fail(res, 400, 'CHOOSE_CATEGORY', 'Chọn Loại kho (filter) trước khi sinh kế hoạch sắp xếp')
    if (effCats.length === 0)
      return fail(res, 403, 'FORBIDDEN', 'Loại kho chọn ngoài phạm vi được phân quyền')
    const days = parseDays(rawDays)
    // Trần 500 = khớp trần 500 dòng/kế hoạch (user 18/07: 100 quá thấp — nếu cắt phải BÁO còn bao nhiêu)
    const cap = Math.min(500, Math.max(1, Math.round(Number(max_moves ?? 300)) || 300))

    const { stats, notReady, error } = await fetchStats(warehouse_id, effCats, days)
    if (notReady) return fail(res, 503, 'NOT_READY', 'Chưa apply migration slotting (RPC slotting_stats)')
    if (error || !stats) return fail(res, 500, 'DB_ERROR', error ?? 'RPC không trả dữ liệu')
    if (level === 'HARD' && !stats.zones.some(z => z.pick_rank != null))
      return fail(res, 422, 'NO_RANK', 'Mức Hard cần "Hạng nhặt" của khu — vào Cài đặt WMS → Khu vực xếp hạng (1 = gần cửa xuất nhất), hoặc chọn mức Normal/Easy')

    const matById = new Map(stats.materials.map(m => [m.material_id, m]))
    const locById = new Map(stats.locations.map(l => [l.id, l]))
    const zoneByCode = new Map(stats.zones.map(z => [z.code, z]))
    const zoneOfLoc = (locId: string | null) => {
      const sub = locId ? locById.get(locId)?.sub_code : null
      return sub ? zoneByCode.get(sub) : undefined
    }
    const freeByLoc = new Map<string, number>()
    // Vị trí "không đưa hàng vào" → free = 0: không bao giờ được chọn làm đích ở mọi bước.
    // ST-38 (15/12): ô NHẶT LẺ cũng không làm đích — ô đó do Fill quản (hạ đúng lô cho nhặt lẻ); máy gom pallet nguyên vào
    // là chiếm chỗ Fill cần và làm Fill tính "đang có ở ô lẻ" bằng lô không ai đòi. Cùng lý do P1 không kéo hàng ra khỏi ô này.
    // max_pallets = 0 ("không giới hạn") cũng ra free = 0 — CỐ Ý: engine rót vào ô trống nhiều nhất trước, coi ô không trần
    // là đích thì mọi pallet đổ dồn vào đó.
    const noTarget = (l: StatsLocation) => slottingNeverTarget(l)
    for (const l of stats.locations) freeByLoc.set(l.id, noTarget(l) ? 0 : Math.max(0, l.max_pallets - l.used_slots))

    // Kéo toàn bộ tồn của kho (mọi mã trong scope) — engine gom cần nhìn đủ
    const matIds = stats.materials.map(m => m.material_id)
    // "Nguyên pallet" (FULL) = tồn ĐỦ 1 pallet đầy (base) = cartons_per_pallet × units_per_carton.
    // Mã chưa khai cartons_per_pallet → không có trong map → fallback tồn ≥ nhập ở vòng lọc dưới.
    const fullBaseByMat = new Map<string, number>()
    for (const ids of chunk(matIds, 300)) {
      const { data } = await supabase.from('Material').select('id, cartons_per_pallet, units_per_carton').in('id', ids)
      for (const m of (data ?? []) as { id: string; cartons_per_pallet: number | null; units_per_carton: number | null }[]) {
        const cpp = Number(m.cartons_per_pallet ?? 0), upc = Number(m.units_per_carton ?? 0)
        if (cpp > 0 && upc > 0) fullBaseByMat.set(m.id, cpp * upc)
      }
    }
    // Pallet ĐANG BỊ QA GIỮ = hàng bị đóng băng chờ phán quyết (KPH / chờ tái kiểm), thường được
    // gom vào đúng những ô đánh dấu "không đưa hàng vào" (đo Ba Vì 17/08: 40/95 pallet QA giữ nằm
    // trong 4 ô như thế). Không loại ra thì bước P1 lên kế hoạch KÉO CHÍNH SỐ HÀNG ĐÓ về rack
    // thường — trộn hàng chưa được phép dùng vào tồn tốt, mà Xuất kho thì vẫn từ chối xuất nó.
    // Cùng lý lẽ với `cartons_reserved > 0` ngay dưới: vẫn CHIẾM chỗ, nhưng KHÔNG được xáo trộn.
    const { data: qaRows } = await supabase.from('QAStatus').select('id, code')
    const qaHoldIds = new Set((qaRows ?? [])
      .filter((q: { code: string | null }) => (q.code ?? '') !== 'OK')
      .map((q: { id: string }) => q.id))

    // ST-38 (15/12): TRẦN SỐ MÃ của ô (`Location.max_materials`, 26/08) — cửa chuyển vị trí (movePalletsChecked) chặn
    // MAX_MATERIALS, nên kế hoạch đưa mã thứ hai vào ô chỉ nhận một mã là lệnh không làm được. Tập mã chỉ đọc
    // cho ô có khai trần (thường rất ít); tập mã đang ở ô tính MỌI loại kho, không chỉ loại đang lập kế hoạch.
    const maxMatByLoc = new Map<string, number>()
    // 22/12: LOẠI KHO của chính ô (khu nhận loại này nhưng ô có thể khai hẹp hơn) — cửa quét thực hiện chặn, nên không được đề xuất.
    const catsByLoc = new Map<string, string[]>()
    {
      const rows = await fetchAllRowsParallel(() => supabase.from('Location')
        .select('id, max_materials, categories').eq('warehouse_id', warehouse_id).order('id'))
      for (const r of rows as { id: string; max_materials: number | null; categories: string[] | null }[]) {
        if (r.max_materials != null && locById.has(r.id)) maxMatByLoc.set(r.id, Number(r.max_materials))
        if (r.categories?.length) catsByLoc.set(r.id, r.categories)
      }
    }
    const matsAtLoc = new Map<string, Set<string>>()
    for (const c of chunk([...maxMatByLoc.keys()], 300)) {
      const rows = await fetchAllRowsParallel(() => supabase.from('InventoryEntry')
        .select('id, location_id, material_id').in('location_id', c)
        .in('status', IN_SLOT_STATUSES).gt('cartons_remaining', 0).order('id'))
      for (const r of rows as { location_id: string | null; material_id: string }[]) {
        if (!r.location_id) continue
        const s = matsAtLoc.get(r.location_id) ?? new Set<string>()
        s.add(r.material_id); matsAtLoc.set(r.location_id, s)
      }
    }
    const canTake = (locId: string, matId: string) => locationTakesCategory(catsByLoc.get(locId), matById.get(matId)?.category)
      && slottingTakesMaterial({ max_materials: maxMatByLoc.get(locId) ?? null }, matsAtLoc.get(locId), matId)

    const entries: EntryRow[] = []
    // Ảnh chụp "đang chứa gì" per vị trí (trong phạm vi loại đã chọn) — gồm CẢ pallet reserved/kẹt
    // (không được chuyển nhưng vẫn CHIẾM chỗ): dùng cho phân tích kết quả kỳ vọng + cột "Đích đang chứa"
    const rowsAtLoc = new Map<string, EntryRow[]>()
    for (const ids of chunk(matIds, 300)) {
      const rows = await fetchAllRowsParallel(() => supabase
        .from('InventoryEntry')
        .select('id, material_id, location_id, production_date, import_date, expiry_date, cartons_reserved, cartons_remaining, cartons_imported, qa_status_id')
        .eq('warehouse_id', warehouse_id)
        .in('material_id', ids)
        .in('status', ['IN_STOCK', 'PARTIAL', 'QUARANTINE'])
        .gt('cartons_remaining', 0)
        .order('id'))
      for (const r of rows) {
        if (r.location_id) {
          const arr = rowsAtLoc.get(r.location_id) ?? []
          arr.push(r)
          rowsAtLoc.set(r.location_id, arr)
        }
        if ((r.cartons_reserved ?? 0) > 0) continue       // đang giữ cho đơn xuất — không xáo trộn
        if (r.qa_status_id && qaHoldIds.has(r.qa_status_id)) continue   // QA giữ — đóng băng tại chỗ
        if (!r.location_id) continue                       // chưa có vị trí — không gợi ý
        if (locById.get(r.location_id)?.slot_no_out) continue  // vị trí không lấy hàng được — loại khỏi nguồn
        const fullBase = fullBaseByMat.get(r.material_id)
        const isFull = fullBase != null
          ? Number(r.cartons_remaining) >= fullBase                    // đủ tải 1 pallet đầy
          : Number(r.cartons_remaining) >= Number(r.cartons_imported)  // fallback: chưa bốc dở (mã chưa khai cartons_per_pallet)
        if (palletKind === 'FULL' && !isFull) continue     // chỉ dồn pallet đủ tải — pallet lẻ để yên
        if (palletKind === 'PARTIAL' && isFull) continue   // chỉ dồn pallet lẻ (chưa đủ tải)
        entries.push(r)
      }
    }

    // ── Mô phỏng ẢO nhiều lượt (fix hội tụ 18/07 — user test: làm xong vòng 1 mà sinh lại
    // vẫn ra yêu cầu nghĩa là vòng 1 sai). 3 mấu chốt:
    // (a) locOf = vị trí ẢO của pallet, cập nhật khi gán lệnh — các bước sau nhìn thấy trạng thái SAU lệnh trước;
    // (b) pallet đã gán lệnh vẫn làm MỎ NEO nhóm gom (không bốc lại, nhưng được tính "mã đang ở đây");
    // (c) lặp các bước tới khi không sinh thêm lệnh — chỗ trống giải phóng ở nguồn được cộng lại giữa các lượt.
    const locOf = new Map<string, string>()
    for (const e of entries) locOf.set(e.id, e.location_id)
    const zoneOfEntry = (eid: string) => zoneOfLoc(locOf.get(eid) ?? null)

    const draftMap = new Map<string, PlanLineDraft>()
    const movedEntry = new Set<string>()
    // Mỗi pallet rời đi giải phóng đúng 1 chỗ — KHỚP thước đo của RPC move_pallets_to_location
    // (đếm mọi tầng; migration 20260718_slotting_capacity_fix đồng bộ slotting_stats theo cùng thước)
    const movedOutCnt = new Map<string, number>()
    const movedInCnt = new Map<string, number>()
    let pass = 0
    function addMoves(list: EntryRow[], toLoc: StatsLocation, reason: string, priority: number) {
      for (const e of list) {
        const mat = matById.get(e.material_id)!
        const dk = dateKeyOf(e, principle)
        const fromId = locOf.get(e.id)!                    // = vị trí gốc (pallet chỉ được gán lệnh 1 lần)
        const fromLoc = locById.get(fromId)
        // Khóa gộp CÓ pass: lệnh của lượt sau phụ thuộc chỗ trống do lệnh lượt trước giải phóng —
        // gộp chung 1 dòng sẽ tạo lệnh "chuyển N cùng lúc" vượt chỗ trống tại-thời-điểm (test hội tụ 18/07:
        // dòng x23 vào vị trí chỉ trống 19 → LOCATION_FULL). Tách dòng theo lượt = thực hiện được tuần tự.
        const key = `${e.material_id}|${dk ?? ''}|${fromId}|${toLoc.id}|${pass}`
        let d = draftMap.get(key)
        if (!d) {
          d = {
            material_id: e.material_id, material_code: mat.code, material_name: mat.name,
            date_key: dk, n_pallets: 0, entry_ids: [],
            abc: mat.abc, reason, flow_note: flowNote(zoneOfLoc(toLoc.id) ?? zoneByCode.get(toLoc.sub_code ?? ''), principle),
            priority, pass,
            from_location_id: fromId, from_location_code: fromLoc?.location_code ?? null,
            to_location_id: toLoc.id, to_location_code: toLoc.location_code,
          }
          draftMap.set(key, d)
        }
        d.n_pallets++
        d.entry_ids.push(e.id)
        movedEntry.add(e.id)
        movedOutCnt.set(fromId, (movedOutCnt.get(fromId) ?? 0) + 1)
        movedInCnt.set(toLoc.id, (movedInCnt.get(toLoc.id) ?? 0) + 1)
        locOf.set(e.id, toLoc.id)
        freeByLoc.set(toLoc.id, (freeByLoc.get(toLoc.id) ?? 1) - 1)
        if (maxMatByLoc.has(toLoc.id)) {
          const s = matsAtLoc.get(toLoc.id) ?? new Set<string>()
          s.add(e.material_id); matsAtLoc.set(toLoc.id, s)
        }
      }
    }
    // Chọn dãy vị trí đích trong 1 tập khu, rót theo sức chứa còn lại.
    // ƯU TIÊN vị trí ĐANG chứa cùng mã (tránh tự tạo phân mảnh — bài học test hội tụ 18/07),
    // sau đó mới quét theo thứ tự khu (chỗ trống nhiều trước).
    function assignTargets(list: EntryRow[], targetZones: StatsZone[], reason: string, priority: number, matId?: string): number {
      // Hàng đợi rót theo CHIỀU DATE (user 18/07 "date nào xếp vào trước"): FEFO/FIFO date DÀI vào
      // vị trí neo trước (date ngắn tràn ra chỗ phụ để lấy trước); LIFO ngược lại. Không sort →
      // pallet date dài nhất văng vào chỗ tràn phụ = sinh "mỏ neo mới" không hội tụ.
      const queue = list.filter(e => !movedEntry.has(e.id)).sort((a, b) => {
        const da = dateKeyOf(a, principle) ?? '0000', db2 = dateKeyOf(b, principle) ?? '0000'
        if (da === db2) return 0
        return principle === 'LIFO' ? (da < db2 ? -1 : 1) : (da > db2 ? -1 : 1)
      })
      const pour = (locs: StatsLocation[]) => {
        for (const loc of locs) {
          if (queue.length === 0) break
          const free = freeByLoc.get(loc.id) ?? 0
          if (free <= 0) continue
          if (!canTake(loc.id, queue[0].material_id)) continue     // ô đã đủ số mã (hàng đợi luôn cùng một mã)
          const take = queue.splice(0, free).filter(e => locOf.get(e.id) !== loc.id)   // không "chuyển" vào chính nó
          addMoves(take, loc, reason, priority)
        }
      }
      if (matId) {
        // Thứ tự rót cùng-mã = ĐÚNG thứ tự mỏ neo của bước gom P3 (FEFO/FIFO: date dài nhất trước;
        // LIFO: date ngắn nhất; EASY: đông pallet nhất) — rót lệch mỏ neo thì P3 vòng sau muốn dồn tiếp
        // nhưng pallet đã đi 1 lần không đi lần 2 → dư việc sang kế hoạch sau (test hội tụ 18/07 còn 15 dòng)
        const zoneOk = new Set(targetZones.map(z => z.code))
        const byLoc = new Map<string, EntryRow[]>()
        for (const e of entries) {
          if (e.material_id !== matId) continue
          const lid = locOf.get(e.id)!
          const arr = byLoc.get(lid) ?? []
          arr.push(e)
          byLoc.set(lid, arr)
        }
        const anchorStats = [...byLoc.entries()].map(([lid, list]) => {
          const dates = list.map(e => dateKeyOf(e, principle)).filter(Boolean) as string[]
          return {
            loc: locById.get(lid),
            n: list.length,
            minDate: dates.length ? dates.reduce((a, b) => a < b ? a : b) : '9999',
            maxDate: dates.length ? dates.reduce((a, b) => a > b ? a : b) : '0000',
          }
        })
        pour(anchorStats
          .filter((s): s is typeof s & { loc: StatsLocation } =>
            !!s.loc && !!s.loc.sub_code && zoneOk.has(s.loc.sub_code) && (freeByLoc.get(s.loc.id) ?? 0) > 0)
          .sort((a, b) => {
            if (level !== 'EASY') {
              if (principle === 'LIFO') { if (a.minDate !== b.minDate) return a.minDate < b.minDate ? -1 : 1 }
              else { if (a.maxDate !== b.maxDate) return a.maxDate > b.maxDate ? -1 : 1 }
            }
            return (b.n - a.n) || a.loc.location_code.localeCompare(b.loc.location_code)
          })
          .map(s => s.loc))
      }
      for (const z of targetZones) {
        if (queue.length === 0) break
        pour(stats!.locations
          .filter(l => l.sub_code === z.code && (freeByLoc.get(l.id) ?? 0) > 0)
          .sort((a, b) => (freeByLoc.get(b.id)! - freeByLoc.get(a.id)!) || a.location_code.localeCompare(b.location_code)))
      }
      return queue.length
    }

    let skippedNoCapacity = 0

    // Pallet nằm SAI LOẠI khu: mặc định ĐÓNG BĂNG (chỉ cảnh báo — hàng để tạm có chủ đích
    // không bị đuổi); pull_wrong_zone=true → P0 kéo về khu đúng Loại (ưu tiên cao nhất).
    const frozen = new Set<string>()
    for (const e of entries) {
      const z = zoneOfLoc(e.location_id)
      const mat = matById.get(e.material_id)
      if (z?.categories?.length && mat && !zoneAccepts(z, mat)) frozen.add(e.id)
    }

    const homeZonesOf = (mat: StatsMaterial) => stats!.zones
      .filter(z => zoneAccepts(z, mat))
      .sort((a, b) => ((a.pick_rank ?? 9999) - (b.pick_rank ?? 9999)) || a.code.localeCompare(b.code))

    // Vòng lặp mô phỏng: mỗi lượt tính lại chỗ trống ẢO (đã cộng slot giải phóng ở nguồn),
    // chạy đủ các bước; dừng khi không sinh thêm lệnh nào (đã hội tụ). Trần 20 chỉ là chốt an toàn —
    // thực tế hội tụ sau vài lượt (test 18/07: trần 4 → dư 15 dòng, trần 6 → dư 7; đừng hạ lại).
    let prevDrafts = -1
    for (pass = 0; pass < 20 && draftMap.size !== prevDrafts; pass++) {
      prevDrafts = draftMap.size
      skippedNoCapacity = 0   // chỉ giữ số của lượt cuối (lượt sau đã xử được phần lượt trước bỏ)
      for (const l of stats.locations) {
        freeByLoc.set(l.id, noTarget(l) ? 0
          : Math.max(0, Math.max(0, l.max_pallets - l.used_slots) + (movedOutCnt.get(l.id) ?? 0) - (movedInCnt.get(l.id) ?? 0)))
      }

      // ── P0 (checkbox): kéo pallet sai loại khu về khu đúng Loại
      if (pull_wrong_zone) {
        const wrongByMat = new Map<string, EntryRow[]>()
        for (const e of entries) {
          if (!frozen.has(e.id) || movedEntry.has(e.id)) continue
          const arr = wrongByMat.get(e.material_id) ?? []
          arr.push(e)
          wrongByMat.set(e.material_id, arr)
        }
        for (const [mid, list] of wrongByMat) {
          const mat = matById.get(mid)!
          const homeZones = homeZonesOf(mat)
          if (homeZones.length === 0) continue             // kho không có khu nào nhận loại này
          skippedNoCapacity += assignTargets(list, homeZones,
            `Nằm sai loại khu — kéo về khu ${mat.category ?? 'đúng loại'}`, 0, mid)
          for (const e of list) if (movedEntry.has(e.id)) frozen.delete(e.id)
        }
      }

      // ── P1: VỊ TRÍ KHÔNG ĐƯA HÀNG VÀO (kho tạm) — hàng nằm đó LUÔN bị kéo đi
      // NGOẠI TRỪ vị trí NHẶT LẺ: hàng ở đó do lệnh Fill CHỦ ĐỘNG hạ xuống để công nhân với tay
      // lấy, không phải hàng "để tạm cần dọn". Không trừ ra thì hai tính năng giằng nhau — Fill
      // đẩy hàng xuống, Slotting lên kế hoạch bốc chính số hàng đó đi, dọn xong Fill lại báo
      // thiếu (đo staging 17/08 kho Ba Vì: 3 ô nhặt lẻ bị gắn cấm-nhập = 207 pallet vào diện dọn
      // mỗi lượt lập kế hoạch). Người dùng gắn cờ lên ô nhặt lẻ là để cấm cất PALLET NGUYÊN vào
      // đó — ý đó đã có luật riêng "Không cất pallet nguyên vào vị trí nhặt lẻ" phục vụ.
      {
        const tempByMat = new Map<string, EntryRow[]>()
        for (const e of entries) {
          if (movedEntry.has(e.id)) continue
          const srcLoc = locById.get(locOf.get(e.id)!)
          if (!srcLoc?.slot_no_in || srcLoc.is_pick_face) continue
          const arr = tempByMat.get(e.material_id) ?? []
          arr.push(e)
          tempByMat.set(e.material_id, arr)
        }
        for (const [mid, list] of tempByMat) {
          const mat = matById.get(mid)!
          const homeZones = homeZonesOf(mat)
          if (homeZones.length === 0) continue
          skippedNoCapacity += assignTargets(list, homeZones, 'Vị trí tạm (không chứa hàng) — kéo hàng đi', 1, mid)
          for (const e of list) if (movedEntry.has(e.id)) frozen.delete(e.id)
        }
      }

      // ── P2 (chỉ HARD): đảo khu theo ABC velocity
      if (level === 'HARD') {
        interface Cand { e: EntryRow; mat: StatsMaterial; prio: number }
        const cands: Cand[] = []
        for (const e of entries) {
          if (movedEntry.has(e.id) || frozen.has(e.id)) continue
          const mat = matById.get(e.material_id)
          if (!mat) continue
          const ranked = eligibleRankedZones(stats.zones, mat)
          if (ranked.length === 0) continue
          const bands = new Map<string, Band>()
          ranked.forEach((z, i) => bands.set(z.code, bandOfIndex(i, ranked.length)))
          const z = zoneOfEntry(e.id)
          const band = z ? bands.get(z.code) : undefined
          if (!band || band === mat.abc) continue
          const prio =
            mat.abc === 'A' && band === 'C' ? 1 :
            mat.abc === 'A' && band === 'B' ? 2 :
            mat.abc === 'C' && band === 'A' ? 3 :
            mat.abc === 'C' && band === 'B' ? 4 : 5
          cands.push({ e, mat, prio })
        }
        cands.sort((a, b) => (a.prio - b.prio) || (b.mat.picks - a.mat.picks))
        // gán theo từng mã để giữ nhóm gọn
        const byMat = new Map<string, Cand[]>()
        for (const c of cands) {
          const arr = byMat.get(c.e.material_id) ?? []
          arr.push(c)
          byMat.set(c.e.material_id, arr)
        }
        for (const [mid, list] of byMat) {
          const mat = matById.get(mid)!
          const ranked = eligibleRankedZones(stats.zones, mat)
          const bands = new Map<string, Band>()
          ranked.forEach((z, i) => bands.set(z.code, bandOfIndex(i, ranked.length)))
          const targetZones = ranked.filter(z => bands.get(z.code) === mat.abc)
          const reason = mat.abc === 'A'
            ? 'Mã nhặt nhiều (A) đang ở khu xa cửa — đưa về khu gần cửa'
            : mat.abc === 'C' ? 'Mã nhặt ít (C) chiếm khu gần cửa — chuyển ra khu xa'
            : 'Mã hạng B lệch khu'
          skippedNoCapacity += assignTargets(list.map(c => c.e), targetZones, reason, 2, mid)
        }
      }

      // ── P3/P4: GOM trong-cùng-mã (mọi mức; NORMAL/HARD thêm hướng theo date).
      // Nhóm theo vị trí ẢO của TẤT CẢ pallet của mã — pallet đã gán lệnh vẫn là MỎ NEO
      // (đích nhận thêm), chỉ pallet CHƯA gán lệnh mới được bốc đi.
      for (const mat of stats.materials) {
        const all = entries.filter(e => e.material_id === mat.material_id && !frozen.has(e.id)
          && (() => { const z = zoneOfEntry(e.id); return z ? zoneAccepts(z, mat) : false })())
        if (all.length === 0) continue
        const byLoc = new Map<string, EntryRow[]>()
        for (const e of all) {
          const lid = locOf.get(e.id)!
          const arr = byLoc.get(lid) ?? []
          arr.push(e)
          byLoc.set(lid, arr)
        }
        if (byLoc.size <= 1) continue

        interface LocGroup { loc: StatsLocation; movable: EntryRow[]; total: number; minDate: string; maxDate: string }
        const groups: LocGroup[] = []
        for (const [locId, list] of byLoc) {
          const loc = locById.get(locId)
          if (!loc) continue
          const dates = list.map(e => dateKeyOf(e, principle)).filter(Boolean) as string[]
          groups.push({
            loc, movable: list.filter(e => !movedEntry.has(e.id)), total: list.length,
            minDate: dates.length ? dates.reduce((a, b) => a < b ? a : b) : '9999',
            maxDate: dates.length ? dates.reduce((a, b) => a > b ? a : b) : '0000',
          })
        }
        if (groups.length <= 1 || !groups.some(g => g.movable.length > 0)) continue

        const useDate = level !== 'EASY' && groups.some(g => g.minDate !== '9999')
        // anchors[0] = vị trí NHẬN (đích); cuối mảng = nguồn bốc đi trước
        // LIFO: đích = vị trí chứa date NGẮN nhất (dồn date dài vào) · FIFO/FEFO: đích = chứa date DÀI nhất
        // Tie-break khi date BẰNG NHAU: nhóm TỔNG khối lượng lớn (kể cả pallet mỏ neo đã gán lệnh)
        // làm neo hút hàng — tie-break theo movable làm nhóm nhỏ-nhưng-bốc-được bị "phong" neo oan,
        // không bao giờ thành nguồn dù neo thật (đông + còn chỗ) nằm sau (test hội tụ 18/07, mã 510000084)
        const anchors = [...groups].sort((a, b) => {
          if (useDate) {
            if (principle === 'LIFO') { if (a.minDate !== b.minDate) return a.minDate < b.minDate ? -1 : 1 }
            else { if (a.maxDate !== b.maxDate) return a.maxDate > b.maxDate ? -1 : 1 }
          }
          return b.total - a.total
        })
        const reason = !useDate
          ? 'Gom mã về ít vị trí — giải phóng chỗ'
          : principle === 'LIFO' ? 'Dồn date dài vào vị trí chứa date ngắn (LIFO)'
          : principle === 'FEFO' ? 'Dồn date ngắn (theo HSD) vào vị trí chứa date dài (FEFO)'
          : 'Dồn date ngắn vào vị trí chứa date dài (FIFO)'
        const priority = useDate ? 3 : 4

        // GOM chỉ có ích khi GIẢI PHÓNG được vị trí NGUỒN (user 23/07: "đích 31, đến 33 rồi,
        // dồn cũng chẳng giải quyết gì"). Đích = anchor còn nhận được hàng đầu tiên (bỏ khu
        // "không đưa hàng vào" — không bao giờ làm đích). Mỗi NGUỒN chỉ dời khi:
        //  (a) đích còn đủ chỗ nhận HẾT pallet bốc được của nguồn (dồn trọn, không nửa vời), VÀ
        //  (b) bốc hết là vị trí nguồn TRỐNG HẲN (occ nguồn = số pallet bốc — không còn mã khác /
        //      pallet giữ đơn / hàng kẹt nằm lại). Không thỏa → BỎ (không xáo giữa 2 rack đều gần đầy).
        // "Không đưa hàng vào" KHÔNG bị luật này chặn kéo ra: P1 (chạy trước, mỗi lượt) đã kéo hàng
        // khu tạm về kho chuẩn khi có chỗ — không đòi dọn sạch (user: "vẫn cần đưa hàng ra nếu cần").
        const dest = anchors.find(a => !locById.get(a.loc.id)?.slot_no_in) ?? anchors[0]
        for (const src of anchors) {
          if (src.loc.id === dest.loc.id || src.movable.length === 0) continue
          if ((freeByLoc.get(dest.loc.id) ?? 0) < src.movable.length) continue        // (a) đích không nhận hết
          if (!canTake(dest.loc.id, mat.material_id)) continue
          const srcOcc = src.loc.max_pallets - (freeByLoc.get(src.loc.id) ?? 0)
          if (srcOcc !== src.movable.length) continue                                 // (b) bốc hết vẫn không trống → bỏ
          const ordered = [...src.movable].sort((a, b) => {
            const da = dateKeyOf(a, principle) ?? '0000', db2 = dateKeyOf(b, principle) ?? '0000'
            return principle === 'LIFO' ? (da < db2 ? -1 : da > db2 ? 1 : 0) : (da > db2 ? -1 : da < db2 ? 1 : 0)
          })
          addMoves(ordered, dest.loc, reason, priority)
          src.movable = []
        }
      }
    }

    // Chốt danh sách — thứ tự dòng = THỨ TỰ THỰC HIỆN (trên xuống):
    // 1) LƯỢT mô phỏng trước (lệnh lượt sau cần chỗ do lệnh lượt trước giải phóng — trong 1 lượt thì
    //    đảo thứ tự vẫn an toàn vì engine không tính chỗ giải-phóng-trong-lượt);
    // 2) trong lượt: gom CÙNG MÃ cạnh nhau → cùng VỊ TRÍ ĐÍCH liền nhau (user 18/07);
    // 3) cùng đích nhiều date: dòng XẾP VÀO TRƯỚC nằm trên — FEFO/FIFO: date DÀI vào trước (vào sâu,
    //    date ngắn nằm ngoài lấy trước); LIFO: date NGẮN vào trước.
    // KHÔNG cắt âm thầm: trả total_generated để FE báo "còn M dòng chưa hiện".
    const dateIn = (a: PlanLineDraft, b: PlanLineDraft) => {
      const da = a.date_key ?? '', db2 = b.date_key ?? ''
      if (da === db2) return 0
      if (!da) return 1
      if (!db2) return -1
      return principle === 'LIFO' ? (da < db2 ? -1 : 1) : (da > db2 ? -1 : 1)
    }
    const totalGenerated = draftMap.size
    const lines = [...draftMap.values()]
      .sort((a, b) => (a.pass - b.pass)
        || (a.material_code ?? '').localeCompare(b.material_code ?? '')
        || (a.to_location_code ?? '').localeCompare(b.to_location_code ?? '')
        || dateIn(a, b)
        || (a.priority - b.priority))
      .slice(0, cap)

    // ── Phân tích kết quả kỳ vọng (user 18/07: "biết làm nhưng chưa biết đúng sai") ──
    // Tính trên danh sách dòng ĐÃ CẮT trần (đúng những gì sẽ vào kế hoạch).
    const movedOutByLoc = new Map<string, number>()
    const movedInByLoc = new Map<string, number>()
    for (const l of lines) {
      if (l.from_location_id) movedOutByLoc.set(l.from_location_id, (movedOutByLoc.get(l.from_location_id) ?? 0) + l.n_pallets)
      movedInByLoc.set(l.to_location_id, (movedInByLoc.get(l.to_location_id) ?? 0) + l.n_pallets)
    }
    // Vị trí được GIẢI PHÓNG HOÀN TOÀN: mọi pallet đang nằm đó đều chuyển đi + không có pallet nào chuyển đến
    const freedCodes: string[] = []
    for (const [locId, rows] of rowsAtLoc) {
      if (rows.length > 0 && (movedOutByLoc.get(locId) ?? 0) === rows.length && (movedInByLoc.get(locId) ?? 0) === 0)
        freedCodes.push(locById.get(locId)?.location_code ?? '?')
    }
    freedCodes.sort()
    const palletsByPrio = (p: number) => lines.filter(l => l.priority === p).reduce((s, l) => s + l.n_pallets, 0)
    const impact = {
      lines: lines.length,
      moved_pallets: lines.reduce((s, l) => s + l.n_pallets, 0),
      freed_locations: freedCodes.length,
      freed_location_codes: freedCodes.slice(0, 30),
      wrong_zone_pallets: palletsByPrio(0),   // kéo về đúng loại khu (P0)
      temp_cleared_pallets: palletsByPrio(1), // dọn khỏi vị trí tạm (P1)
      abc_pallets: palletsByPrio(2),          // đảo khu theo ABC (HARD)
      date_group_pallets: palletsByPrio(3),   // gom theo date (NORMAL/HARD)
      free_group_pallets: palletsByPrio(4),   // gom giải phóng chỗ (EASY)
    }
    // Mô tả vị trí đích ĐANG chứa gì (trước khi chuyển) — để user tự soi gợi ý đúng/sai
    const describeLoc = (locId: string, materialId: string): string => {
      const rows = rowsAtLoc.get(locId) ?? []
      if (rows.length === 0) return 'Trống'
      const same = rows.filter(r => r.material_id === materialId)
      const parts: string[] = []
      if (same.length > 0) {
        const dates = same.map(e => dateKeyOf(e, principle)).filter(Boolean).sort() as string[]
        const dr = dates.length === 0 ? ''
          : dates[0] === dates[dates.length - 1] ? ` (date ${dates[0]})` : ` (date ${dates[0]} → ${dates[dates.length - 1]})`
        parts.push(`${same.length} pallet cùng mã${dr}`)
      }
      const other = rows.length - same.length
      if (other > 0) {
        const nMats = new Set(rows.filter(r => r.material_id !== materialId).map(r => r.material_id)).size
        parts.push(`${other} pallet ${nMats} mã khác`)
      }
      return parts.join(' + ')
    }

    return ok(res, {
      level, principle,
      lines: lines.map(({ priority: _p, pass: _pass, ...rest }) => ({
        ...rest,
        to_current: describeLoc(rest.to_location_id, rest.material_id),
        // Chỗ trống còn lại ở đích SAU khi thực hiện kế hoạch (freeByLoc đã trừ dần khi gán)
        to_free_after: Math.max(0, freeByLoc.get(rest.to_location_id) ?? 0),
      })),
      impact,
      total_generated: totalGenerated,
      skipped_no_capacity: skippedNoCapacity,
      warnings: pull_wrong_zone ? [] : categoryWarnings(stats),
      message: lines.length === 0 ? 'Không có gì cần sắp xếp theo mức độ/nguyên tắc đã chọn' : undefined,
    })
  } catch (e) { console.error(e); return fail(res, 500, 'SERVER_ERROR', String(e)) }
}

// POST /wms/slotting/plans { warehouse_id, name, level, principle, window_days?, note?, lines: [...] }
export async function createPlan(req: Request, res: Response) {
  try {
    const { warehouse_id, name, level, principle, window_days, note, lines } = req.body as {
      warehouse_id?: string; name?: string; level?: string; principle?: string
      window_days?: number; note?: string
      lines?: { material_id: string; material_code?: string | null; material_name?: string | null; date_key?: string | null; n_pallets: number; entry_ids: string[]; abc?: string | null; reason?: string; flow_note?: string | null; from_location_id?: string | null; from_location_code?: string | null; to_location_id: string; to_location_code?: string | null }[]
    }
    if (!warehouse_id || !name?.trim()) return fail(res, 400, 'INVALID_INPUT', 'Thiếu warehouse_id hoặc tên kế hoạch')
    if (!Array.isArray(lines) || lines.length === 0) return fail(res, 400, 'INVALID_INPUT', 'Kế hoạch phải có ít nhất 1 dòng chuyển')
    if (lines.length > 500) return fail(res, 400, 'INVALID_INPUT', 'Tối đa 500 dòng / kế hoạch — chia thành nhiều kế hoạch nhỏ')
    if (lines.some(l => !l.material_id || !l.to_location_id || !Array.isArray(l.entry_ids) || l.entry_ids.length === 0))
      return fail(res, 400, 'INVALID_INPUT', 'Dòng chuyển thiếu mã hàng / vị trí đích / danh sách pallet')
    if (!guardWarehouse(req, res, warehouse_id)) return

    // ST-14 (14/12): ô đích và pallet của mọi dòng phải thuộc ĐÚNG kho của kế hoạch. Trước đây thân request đặt gì
    // cũng nhận ⇒ kế hoạch kho A trỏ ô của kho B (người chỉ được giao kho A cũng lập được), quét thực hiện là pallet
    // nằm kệ kho B mà sổ vẫn ghi kho A.
    const toIds = [...new Set(lines.map(l => l.to_location_id))]
    const entryIds = [...new Set(lines.flatMap(l => l.entry_ids))]
    const [locs, ents] = await Promise.all([
      fetchAllByIdChunks(toIds, c => supabase.from('Location').select('id, warehouse_id').in('id', c)),
      fetchAllByIdChunks(entryIds, c => supabase.from('InventoryEntry').select('id, warehouse_id, material_id').in('id', c)),
    ])
    const badLoc = toIds.filter(id => (locs as { id: string; warehouse_id: string | null }[]).find(l => l.id === id)?.warehouse_id !== warehouse_id)
    const badEnt = entryIds.filter(id => (ents as { id: string; warehouse_id: string | null }[]).find(e => e.id === id)?.warehouse_id !== warehouse_id)
    if (badLoc.length || badEnt.length)
      return fail(res, 422, 'CROSS_WAREHOUSE',
        `Kế hoạch có ${badLoc.length} vị trí đích và ${badEnt.length} pallet không thuộc kho của kế hoạch (hoặc không tồn tại) — lập lại kế hoạch từ màn Tối ưu vị trí.`)

    // Mã khai trên dòng phải là mã THẬT của pallet: phạm vi Loại kho bên dưới xét theo mã khai, khai mã FG01 mà đưa pallet PM01 là lọt
    // (Gemini kiểm lại 16/12, R3-02).
    const matOfEntry = new Map((ents as { id: string; material_id: string | null }[]).map(e => [e.id, e.material_id]))
    const badMat = lines.filter(l => l.entry_ids.some(id => matOfEntry.get(id) !== l.material_id))
    if (badMat.length)
      return fail(res, 422, 'MATERIAL_MISMATCH', `Kế hoạch có ${badMat.length} dòng mà mã hàng không khớp pallet — lập lại kế hoạch từ màn Tối ưu vị trí.`)

    // ST-38 (15/12): mã của mọi dòng phải thuộc Loại kho người lập được giao (màn Xem trước đã cắt, thân request thì chưa);
    // kế hoạch nhớ tập Loại kho để cửa đọc / thực hiện cắt phạm vi.
    const matIds = [...new Set(lines.map(l => l.material_id))]
    const mats = await fetchAllByIdChunks(matIds, c => supabase.from('Material').select('id, category').in('id', c)) as { id: string; category: string | null }[]
    const planCats = [...new Set(mats.map(m => m.category).filter((c): c is string => !!c))].sort()
    const scopeCats = scopeCategoriesOf(req)
    if (scopeCats) {
      const out = mats.filter(m => !m.category || !scopeCats.includes(m.category))
      if (out.length > 0) return fail(res, 403, 'FORBIDDEN', `Kế hoạch có ${out.length} mã ngoài Loại kho được giao`)
    }

    const now = new Date().toISOString()
    const planId = randomUUID()
    const actor = req.user?.name ?? null
    const { error: planErr } = await supabase.from('SlottingPlan').insert({
      id: planId, warehouse_id, name: name.trim(), status: 'ACTIVE',
      level: LEVELS.includes(level as Level) ? level : null,
      principle: PRINCIPLES.includes(principle as Principle) ? principle : null,
      note: note?.trim() || null, window_days: window_days ?? null, n_lines: lines.length, categories: planCats,
      created_by: actor, updated_by: actor, updated_at: now,
    })
    if (planErr) return fail(res, planErr)

    // seq = thứ tự máy xếp ở Xem trước (lượt dọn chỗ trước) — màn chọn dòng giữ nguyên thứ tự đó
    const rows = lines.map((l, i) => ({
      id: randomUUID(), plan_id: planId, seq: i + 1,
      material_id: l.material_id, material_code: l.material_code ?? null, material_name: l.material_name ?? null,
      date_key: l.date_key ?? null, n_pallets: l.entry_ids.length, entry_ids: l.entry_ids,
      abc: l.abc ?? null, reason: l.reason ?? null, flow_note: l.flow_note ?? null,
      from_location_id: l.from_location_id ?? null, from_location_code: l.from_location_code ?? null,
      to_location_id: l.to_location_id, to_location_code: l.to_location_code ?? null,
      updated_at: now,
    }))
    for (const c of chunk(rows, 500)) {
      const { error: lineErr } = await supabase.from('SlottingPlanLine').insert(c)
      if (lineErr) {
        await supabase.from('SlottingPlan').delete().eq('id', planId)
        return fail(res, 500, 'DB_ERROR', `Ghi dòng kế hoạch thất bại: ${lineErr.message}`)
      }
    }
    return ok(res, { id: planId, n_lines: lines.length })
  } catch (e) { console.error(e); return fail(res, 500, 'SERVER_ERROR', String(e)) }
}

// ─── Tiến độ dòng gom: đếm pallet theo vị trí hiện tại ───────────────────────
type LineStatus = 'PENDING' | 'PARTIAL' | 'DONE' | 'GONE'
interface LineWithStatus {
  id: string; material_code: string | null; material_name: string | null; date_key: string | null
  abc: string | null; reason: string | null; flow_note: string | null
  from_location_id: string | null
  from_location_code: string | null; to_location_code: string | null; to_location_id: string
  n_pallets: number
  status: LineStatus
  done: number; pending: number; moved_other: number; gone: number
  moved_at: string | null; moved_by_name: string | null
}
interface RawLine {
  id: string; material_id: string; material_code: string | null; material_name: string | null
  date_key: string | null; n_pallets: number; entry_ids: string[]
  abc: string | null; reason: string | null; flow_note: string | null
  from_location_id: string | null; from_location_code: string | null
  to_location_id: string; to_location_code: string | null
}
async function deriveLineStatuses(lines: RawLine[]): Promise<LineWithStatus[]> {
  const allIds = [...new Set(lines.flatMap(l => Array.isArray(l.entry_ids) ? l.entry_ids : []))]
  const entryMap = new Map<string, { location_id: string | null; status: string; cartons_remaining: number; updated_at: string | null; updated_by: string | null }>()
  // ST-38 (15/12): lỗi đọc (quá tải, hết giờ) PHẢI nổ — nuốt đi thì mọi pallet "không thấy" thành GONE và cả kế hoạch hiện
  // xong 100 %. Pallet không có trong sổ chỉ khi đọc THÀNH CÔNG mà không ra dòng.
  for (const ids of chunk(allIds, 300)) {
    const { data, error } = await supabase.from('InventoryEntry')
      .select('id, location_id, status, cartons_remaining, updated_at, updated_by')
      .in('id', ids)
    if (error) throw error
    for (const e of data ?? []) entryMap.set(e.id, e)
  }
  const empIds = [...new Set([...entryMap.values()].map(e => e.updated_by).filter(v => v && /^[0-9a-f-]{36}$/i.test(v)))] as string[]
  const empMap = new Map<string, string>()
  for (const ids of chunk(empIds, 300)) {
    const { data, error } = await supabase.from('Employee').select('id, name').in('id', ids)
    if (error) throw error
    for (const e of data ?? []) empMap.set(e.id, e.name)
  }
  return lines.map(l => {
    let done = 0, pending = 0, movedOther = 0, gone = 0
    let lastAt: string | null = null, lastBy: string | null = null
    for (const eid of (l.entry_ids ?? [])) {
      const e = entryMap.get(eid)
      if (!e || Number(e.cartons_remaining) <= 0 || e.status === 'EXPORTED') { gone++; continue }
      if (e.location_id === l.to_location_id) {
        done++
        if (e.updated_at && (!lastAt || e.updated_at > lastAt)) { lastAt = e.updated_at; lastBy = e.updated_by ? (empMap.get(e.updated_by) ?? null) : null }
      }
      else if (e.location_id === l.from_location_id) pending++
      else movedOther++
    }
    const total = (l.entry_ids ?? []).length
    const status: LineStatus =
      gone === total ? 'GONE'
      : done + gone === total ? 'DONE'
      : done + movedOther === 0 ? 'PENDING'
      : 'PARTIAL'
    return {
      id: l.id, material_code: l.material_code, material_name: l.material_name, date_key: l.date_key,
      abc: l.abc, reason: l.reason, flow_note: l.flow_note,
      from_location_id: l.from_location_id,
      from_location_code: l.from_location_code, to_location_code: l.to_location_code, to_location_id: l.to_location_id,
      n_pallets: total, status, done, pending, moved_other: movedOther, gone,
      moved_at: lastAt, moved_by_name: lastBy,
    }
  })
}

// ST-38 (15/12): kế hoạch mang tập Loại kho của các mã trong nó (`SlottingPlan.categories`). Người bị giới hạn Loại kho thấy
// kế hoạch khi được giao ÍT NHẤT một loại trong đó (luật chung bản ghi nhiều loại kho); kế hoạch chưa có tập loại = không thấy.
function planInScope(req: Request, cats: string[] | null | undefined): boolean {
  const scope = scopeCategoriesOf(req)
  if (!scope) return true
  return (cats ?? []).some(c => scope.includes(c))
}
const isPgErr = (e: unknown): e is { code?: string; message?: string } => !!e && typeof e === 'object' && 'message' in e

const LINE_SELECT = 'seq, id, material_id, material_code, material_name, date_key, n_pallets, entry_ids, abc, reason, flow_note, from_location_id, from_location_code, to_location_id, to_location_code'

// GET /wms/slotting/plans?warehouse_id=
export async function listPlans(req: Request, res: Response) {
  try {
    let query = supabase.from('SlottingPlan')
      .select('id, warehouse_id, name, status, level, principle, note, window_days, n_lines, categories, created_by, created_at, completed_at, completed_by, updated_at')
      .order('created_at', { ascending: false })
      .limit(200)
    const scopeCats = scopeCategoriesOf(req)
    if (scopeCats) query = query.overlaps('categories', scopeCats)
    const warehouseId = req.query.warehouse_id ? String(req.query.warehouse_id) : null
    if (warehouseId) {
      if (!guardWarehouse(req, res, warehouseId)) return
      query = query.eq('warehouse_id', warehouseId)
    } else if (req.user?.warehouse_scope === 'ASSIGNED') {
      const allowed: string[] = req.user.warehouse_ids ?? []
      if (allowed.length === 0) return ok(res, [])
      query = query.in('warehouse_id', allowed)
    }
    const { data: plans, error } = await query
    if (error) return fail(res, error)

    // Tiến độ sống chỉ tính cho plan ACTIVE (ít) — plan đã đóng hiển thị n_lines tĩnh.
    // ST-38 (15/12): MỘT lượt đọc dòng cho mọi kế hoạch đang làm + MỘT lượt suy tiến độ (trước đây tuần tự từng kế hoạch: N+1).
    const active = (plans ?? []).filter(p => p.status === 'ACTIVE')
    const progress = new Map<string, { done_pallets: number; total_pallets: number; done_lines: number; total_lines: number }>()
    if (active.length > 0) {
      const lines = await fetchAllByIdChunks(active.map(p => p.id), c => supabase.from('SlottingPlanLine')
        .select(`plan_id, ${LINE_SELECT}`).in('plan_id', c).order('id')) as (RawLine & { plan_id: string })[]
      const withStatus = await deriveLineStatuses(lines)
      const planOf = new Map(lines.map(l => [l.id, l.plan_id]))
      for (const p of active) {
        const ls = withStatus.filter(l => planOf.get(l.id) === p.id)
        progress.set(p.id, {
          done_pallets: ls.reduce((s, l) => s + l.done + l.gone, 0),
          total_pallets: ls.reduce((s, l) => s + l.n_pallets, 0),
          done_lines: ls.filter(l => l.status === 'DONE' || l.status === 'GONE').length,
          total_lines: ls.length,
        })
      }
    }
    return ok(res, (plans ?? []).map(p => ({ ...p, progress: progress.get(p.id) ?? null })))
  } catch (e) { console.error(e); return isPgErr(e) ? fail(res, e) : fail(res, 500, 'SERVER_ERROR', String(e)) }
}

// GET /wms/slotting/plans/:id
export async function getPlan(req: Request, res: Response) {
  try {
    const { data: plan } = await supabase.from('SlottingPlan')
      .select('id, warehouse_id, name, status, level, principle, note, window_days, n_lines, categories, created_by, created_at, completed_at, completed_by, updated_at')
      .eq('id', req.params.id).maybeSingle()
    if (!plan) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy kế hoạch')
    if (!guardWarehouse(req, res, plan.warehouse_id)) return
    if (!planInScope(req, plan.categories)) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy kế hoạch')

    // Thứ tự làm = seq (máy xếp lúc lập); kế hoạch trước 15/12 không có seq ⇒ theo id như cũ
    const lines = await fetchAllRowsParallel(() => supabase.from('SlottingPlanLine')
      .select(LINE_SELECT).eq('plan_id', plan.id).order('seq', { ascending: true, nullsFirst: false }).order('id'))
    const withStatus = await deriveLineStatuses(lines)

    // Số pallet HIỆN TẠI ở từng vị trí đi/đích (user 18/07) — đếm theo chuẩn sức chứa:
    // IN_STOCK/PARTIAL/QUARANTINE + cartons_remaining > 0 (xem location-capacity-exclude-zero).
    const locIds = [...new Set(withStatus.flatMap(l =>
      [l.from_location_id, l.to_location_id].filter((v): v is string => !!v)))]
    const occ = new Map<string, number>()
    for (const ids of chunk(locIds, 300)) {
      const rows = await fetchAllRowsParallel(() => supabase.from('InventoryEntry')
        .select('id, location_id').in('location_id', ids)
        .in('status', IN_SLOT_STATUSES).eq('stack_layer', 1).gt('cartons_remaining', 0).order('id'))   // một luật chiếm ô (ST-03)
      for (const r of rows as { location_id: string | null }[])
        if (r.location_id) occ.set(r.location_id, (occ.get(r.location_id) ?? 0) + 1)
    }
    const linesOut = withStatus.map(l => ({
      ...l,
      from_pallets_now: l.from_location_id ? (occ.get(l.from_location_id) ?? 0) : null,
      to_pallets_now: occ.get(l.to_location_id) ?? 0,
    }))
    const summary = {
      total_lines: withStatus.length,
      done_lines: withStatus.filter(l => l.status === 'DONE' || l.status === 'GONE').length,
      partial_lines: withStatus.filter(l => l.status === 'PARTIAL').length,
      pending_lines: withStatus.filter(l => l.status === 'PENDING').length,
      total_pallets: withStatus.reduce((s, l) => s + l.n_pallets, 0),
      done_pallets: withStatus.reduce((s, l) => s + l.done, 0),
      gone_pallets: withStatus.reduce((s, l) => s + l.gone, 0),
      moved_other_pallets: withStatus.reduce((s, l) => s + l.moved_other, 0),
      pending_pallets: withStatus.reduce((s, l) => s + l.pending, 0),
    }
    return ok(res, { ...plan, summary, lines: linesOut })
  } catch (e) { console.error(e); return isPgErr(e) ? fail(res, e) : fail(res, 500, 'SERVER_ERROR', String(e)) }
}

// PATCH /wms/slotting/plans/:id { status: 'COMPLETED' | 'CANCELLED' | 'ACTIVE' }
export async function updatePlan(req: Request, res: Response) {
  try {
    const { status } = req.body as { status?: string }
    if (!status || !['COMPLETED', 'CANCELLED', 'ACTIVE'].includes(status))
      return fail(res, 400, 'INVALID_INPUT', 'status phải là COMPLETED / CANCELLED / ACTIVE')
    // Hoàn thành / Hủy / Mở lại = 3 quyền riêng (tách 05/08) — route gộp requireAnyPerm nên
    // kiểm đúng quyền theo status ở đây (đừng để người chỉ có complete hủy được kế hoạch)
    {
      const need = status === 'COMPLETED' ? 'complete' : status === 'CANCELLED' ? 'cancel' : 'reopen'
      const isAdmin = req.user?.is_superadmin === true
      if (!isAdmin && !(req.user?.module_permissions?.slotting ?? []).includes(need)) {
        const label = need === 'complete' ? 'hoàn thành' : need === 'cancel' ? 'hủy' : 'mở lại'
        return fail(res, 403, 'FORBIDDEN', `Không có quyền ${label} kế hoạch sắp xếp`)
      }
    }
    const { data: plan } = await supabase.from('SlottingPlan')
      .select('id, warehouse_id, status, categories').eq('id', req.params.id).maybeSingle()
    if (!plan) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy kế hoạch')
    if (!guardWarehouse(req, res, plan.warehouse_id)) return
    if (!planInScope(req, plan.categories)) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy kế hoạch')

    const now = new Date().toISOString()
    const actor = req.user?.name ?? null
    const patch: Record<string, unknown> = { status, updated_at: now, updated_by: actor }
    if (status === 'COMPLETED' || status === 'CANCELLED') { patch.completed_at = now; patch.completed_by = actor }
    else { patch.completed_at = null; patch.completed_by = null }
    // Cùng luật với nút trên màn (22/12): Hoàn thành / Hủy chỉ từ Đang thực hiện, Mở lại chỉ khi đã đóng — bản cũ hủy được kế hoạch đã hoàn thành.
    // Điều kiện nằm trong lệnh ghi nên hai người bấm cùng lúc thì chỉ một người được.
    let q = supabase.from('SlottingPlan').update(patch).eq('id', plan.id)
    q = status === 'ACTIVE' ? q.neq('status', 'ACTIVE') : q.eq('status', 'ACTIVE')
    const { data: done, error } = await q.select('id')
    if (error) return fail(res, error)
    if (!done?.length) return fail(res, 409, 'PLAN_STATUS_CHANGED', status === 'ACTIVE' ? 'Kế hoạch đang thực hiện rồi — tải lại trang.' : 'Kế hoạch đã đóng (hoàn thành / hủy) — mở lại rồi mới đổi được.')
    return ok(res, { id: plan.id, status })
  } catch (e) { console.error(e); return fail(res, 500, 'SERVER_ERROR', String(e)) }
}

// PATCH /wms/slotting/zone-config/:id { pick_rank?, flow_type? } — cấu hình slotting của KHU
// (tab Cài đặt trang Tối ưu vị trí, quyền slotting.configure). Route RIÊNG, không đi ké
// PUT /wms/zones (quyền manage_zone sửa tên/loại khu) — tránh gộp quyền.
export async function updateZoneConfig(req: Request, res: Response) {
  try {
    const { pick_rank, flow_type } = req.body as { pick_rank?: number | null; flow_type?: string | null }
    const { data: zone } = await supabase.from('WarehouseZone')
      .select('id, warehouse_id, categories').eq('id', req.params.id).maybeSingle()
    if (!zone) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy khu vực')
    if (!guardWarehouse(req, res, zone.warehouse_id)) return
    // ST-38 (15/12): khu có khai Loại kho thì người sửa phải được giao ít nhất một loại đó (khu không khai = khu chung, ai
    // quản kho cũng sửa được — cùng luật đọc Sơ đồ / Khu vực)
    {
      const scope = scopeCategoriesOf(req)
      const zc = (zone.categories ?? []) as string[]
      if (scope && zc.length > 0 && !zc.some(c => scope.includes(c)))
        return fail(res, 403, 'FORBIDDEN', 'Khu này thuộc Loại kho ngoài phạm vi được giao')
    }

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: req.user?.name ?? null }
    if (pick_rank !== undefined) {
      const n = pick_rank === null ? null : Number(pick_rank)
      if (n !== null && (!Number.isInteger(n) || n < 1 || n > 999))
        return fail(res, 400, 'INVALID_INPUT', 'Hạng nhặt phải là số nguyên 1–999 (hoặc trống)')
      patch.pick_rank = n
    }
    if (flow_type !== undefined) {
      if (flow_type !== null && !['SAME_END', 'FLOW_THROUGH'].includes(flow_type))
        return fail(res, 400, 'INVALID_INPUT', 'flow_type phải là SAME_END / FLOW_THROUGH / null')
      patch.flow_type = flow_type
    }
    const { data, error } = await supabase.from('WarehouseZone').update(patch).eq('id', zone.id)
      .select('id, code, name, categories, pick_rank, flow_type').single()
    if (error) return fail(res, error)
    // Chiến thuật cất hàng "Theo ABC" đọc hạng nhặt khu qua cache 5 phút → đổi xong phải xoá ngay,
    // không thì sửa hạng khu mà gợi ý cất hàng vẫn chỉ vào khu cũ.
    invalidatePutawayZones(String(zone.warehouse_id ?? ''))
    return ok(res, data)
  } catch (e) { console.error(e); return fail(res, 500, 'SERVER_ERROR', String(e)) }
}


// POST /wms/slotting/plans/:id/scan-move { qr } — QUÉT THỰC HIỆN lệnh (nút inline tab Kế hoạch,
// user chốt 19/07): pallet phải ĐANG Ở ĐÚNG vị trí nguồn của lệnh mới nhận; nhận là TỰ chuyển
// sang vị trí đích qua RPC move_pallets_to_location (khóa sức chứa — đích đầy trả LOCATION_FULL,
// công nhân bỏ qua quét pallet khác). Quyền: inventory.move_location (đúng quyền "Chuyển vị trí";
// nút nằm ở trang Slotting → cross-module, ghi bảng bản đồ CLAUDE.md).
export async function scanMovePlanPallet(req: Request, res: Response) {
  try {
    const { qr } = req.body as { qr?: string }
    if (!qr || !String(qr).trim()) return fail(res, 400, 'INVALID_INPUT', 'Thiếu mã QR')
    const { data: plan } = await supabase.from('SlottingPlan')
      .select('id, warehouse_id, status, categories').eq('id', req.params.id).maybeSingle()
    if (!plan) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy kế hoạch')
    if (!guardWarehouse(req, res, plan.warehouse_id)) return
    if (!planInScope(req, plan.categories)) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy kế hoạch')
    if (plan.status !== 'ACTIVE') return fail(res, 409, 'PLAN_NOT_ACTIVE', 'Kế hoạch không ở trạng thái Đang thực hiện')

    const code = normalizeQR(String(qr))
    const { data: entries } = await supabase.from('InventoryEntry')
      .select('id, location_id, status, cartons_remaining')
      .eq('warehouse_id', plan.warehouse_id).eq('pallet_code', code)
    if (!entries || entries.length === 0)
      return fail(res, 404, 'PALLET_NOT_FOUND', 'Không tìm thấy pallet trong kho của kế hoạch')

    const lines = await fetchAllRowsParallel(() => supabase.from('SlottingPlanLine')
      .select('id, material_id, entry_ids, material_code, material_name, date_key, n_pallets, from_location_id, from_location_code, to_location_id, to_location_code, flow_note')
      .eq('plan_id', plan.id).order('seq', { ascending: true, nullsFirst: false }).order('id'))
    type ScanLine = (typeof lines)[number]
    const lineByEntry = new Map<string, ScanLine>()
    for (const l of lines) for (const eid of ((l.entry_ids ?? []) as string[])) lineByEntry.set(eid, l)

    const inPlan = entries.filter(e => lineByEntry.has(e.id))
    if (inPlan.length === 0) return fail(res, 404, 'NOT_IN_PLAN', 'Pallet không nằm trong kế hoạch này')
    const alive = inPlan.filter(e => Number(e.cartons_remaining) > 0 && e.status !== 'EXPORTED')
    if (alive.length === 0) return fail(res, 409, 'GONE', 'Pallet trong kế hoạch đã hết tồn / đã xuất')

    // Luật user 19/07: CHỈ nhận pallet đang ở ĐÚNG vị trí nguồn của lệnh
    const candidate = alive.find(e => e.location_id === lineByEntry.get(e.id)!.from_location_id)
    if (!candidate) {
      if (alive.some(e => e.location_id === lineByEntry.get(e.id)!.to_location_id))
        return fail(res, 409, 'ALREADY_DONE', 'Pallet đã ở vị trí đích')
      const curId = alive[0].location_id
      const { data: cur } = curId
        ? await supabase.from('Location').select('location_code').eq('id', curId).maybeSingle()
        : { data: null }
      return fail(res, 409, 'NOT_AT_SOURCE',
        `Pallet không còn ở vị trí nguồn của lệnh (đang ở ${cur?.location_code ?? 'vị trí khác'}) — không nhận`)
    }
    const line = lineByEntry.get(candidate.id)!
    // ST-38 (15/12): pallet thuộc Loại kho ngoài phạm vi thì không thực hiện (kế hoạch nhiều loại vẫn mở xem được)
    {
      const scope = scopeCategoriesOf(req)
      if (scope) {
        const { data: m, error: mErr } = await supabase.from('Material').select('category').eq('id', line.material_id).maybeSingle()
        if (mErr) return fail(res, mErr)
        if (!m?.category || !scope.includes(m.category)) return fail(res, 403, 'FORBIDDEN', 'Pallet thuộc Loại kho ngoài phạm vi được giao')
      }
    }

    const now = new Date().toISOString()
    const vnDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
    const updatedBy = (req.user?.sub && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.user.sub))
      ? req.user.sub : null
    // ST-14 (14/12): CÙNG đường với Chuyển vị trí (`services/palletMove`) — chặn khác kho, quy tắc cất hàng, RPC khoá
    // sức chứa. Trước đây gọi thẳng RPC: bỏ qua luật cất hàng bắt buộc và không chặn ô của kho khác.
    const mv = await movePalletsChecked(req, [candidate.id], line.to_location_id, updatedBy, now, vnDate)
    if (!mv.ok) {
      if (mv.pgError) return fail(res, mv.pgError)
      if (mv.code === 'LOCATION_FULL')
        return fail(res, 400, 'LOCATION_FULL', `Đích ${line.to_location_code ?? ''} đã đầy — bỏ qua, quét pallet khác`)
      return fail(res, mv.status, mv.code, mv.message)
    }

    // Vết vào SỔ CHUYỂN VỊ TRÍ dùng chung (17/09) — trước đó cửa này đổi ô pallet mà tab Lịch sử
    // của màn Chuyển vị trí không có dòng nào: người tra "pallet này ai chuyển, từ đâu" chỉ thấy
    // khoảng trống. Xem `services/palletMoveLog.ts`.
    await logPalletMoves({
      moved: [{
        entry_id: candidate.id,
        from_location_id: candidate.location_id,          // chụp TRƯỚC khi RPC đổi ô
        from_location_code: line.from_location_code,
        pallet_code: code,
        material_code: line.material_code,
        short_name: line.material_name,
      }],
      to_location_id: line.to_location_id,
      actor_id: updatedBy, actor_name: req.user?.name ?? null,
      note: 'Quét chuyển vị trí — kế hoạch Tối ưu vị trí',
      where: '/wms/slotting/plans/:id/scan-move',
    })
    await logRideAlong(mv.children, line.to_location_id, { actor_id: updatedBy, actor_name: req.user?.name ?? null, where: '/wms/slotting/plans/:id/scan-move', at: now })

    // Tiến độ dòng sau khi chuyển (để hiện "x/N" trên màn quét). ST-38 (15/12): chia lô 300 id — dòng gom ô gộp lớn có thể
    // hơn 300 pallet, một lượt `.in` dài quá URL thì lỗi SAU khi pallet đã chuyển.
    let doneCnt = 0
    for (const c of chunk((line.entry_ids ?? []) as string[], 300)) {
      const { count } = await supabase.from('InventoryEntry')
        .select('id', { count: 'exact', head: true })
        .in('id', c).eq('location_id', line.to_location_id)
      doneCnt += count ?? 0
    }
    return ok(res, {
      pallet_code: code,
      material_code: line.material_code, material_name: line.material_name, date_key: line.date_key,
      from_location_code: line.from_location_code, to_location_code: line.to_location_code,
      flow_note: line.flow_note, done: doneCnt, total: line.n_pallets,
    })
  } catch (e) { console.error(e); return fail(res, 500, 'SERVER_ERROR', String(e)) }
}

// DELETE /wms/slotting/plans/:id — cascade lines
export async function deletePlan(req: Request, res: Response) {
  try {
    const { data: plan } = await supabase.from('SlottingPlan')
      .select('id, warehouse_id, categories').eq('id', req.params.id).maybeSingle()
    if (!plan) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy kế hoạch')
    if (!guardWarehouse(req, res, plan.warehouse_id)) return
    if (!planInScope(req, plan.categories)) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy kế hoạch')
    const { error } = await supabase.from('SlottingPlan').delete().eq('id', plan.id)
    if (error) return fail(res, error)
    return ok(res, { id: plan.id })
  } catch (e) { console.error(e); return fail(res, 500, 'SERVER_ERROR', String(e)) }
}
