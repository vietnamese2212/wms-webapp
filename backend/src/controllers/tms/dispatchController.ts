/**
 * ĐIỀU VẬN — kế hoạch ghép chuyến NHÁP (đợt 2 TMS điều vận; plan docs/plans/TMS_DISPATCH_PLAN.md mục 7; user chốt 24/09/2026).
 *
 * Luồng: POST /tms/dispatch/plan (kho × ngày giao) → nạp POOL = OD ZSD02 của plant kho, ngày giao đó, còn ACTIVE, CHƯA nằm
 * trong Kế hoạch xuất → tải từng dòng (Material master, rơi về tham chiếu SAP) → phường/vùng/kênh/khách nội bộ từ Customer →
 * dòng xe con (đã gán cha) · bảng cước · phụ phí · phân tuyến · tỷ trọng kỳ (chuyến đã có trong tháng) → `runDispatch`
 * (services/dispatchEngine.ts, thuần, có test) → ghi dispatch_plan/trip/trip_od (MỘT bản nháp mỗi kho×ngày).
 * Người sửa nháp: đổi dòng xe/ĐVVT (PATCH trip — cước tính lại bằng đúng `priceFor` của engine) · chuyển OD giữa chuyến.
 * Xác nhận = ghi `khvc_lines` đúng cột upload Kế hoạch xuất tay đang dùng → `replanKhvcGroups` → GDO + TmsOrder tự sinh như
 * hôm nay. MÁY ĐỀ XUẤT, NGƯỜI XÁC NHẬN — sau xác nhận mọi thứ đi đường cũ, bảng nháp chỉ còn là vết.
 *
 * VÒNG ĐỜI CHUYẾN (24/09 chiều, user chốt "config: vận tải cần phản hồi hoặc không cần phản hồi"):
 *   `TransportCompany.tender_required` FALSE (mặc định) ⇒ Xác nhận ghi THẲNG xe vào Kế hoạch xuất (trip CONFIRMED); muốn đổi
 *   ĐVVT sau đó thì điều vận sửa tay ở tab Kế hoạch xuất. TRUE ⇒ xe đứng TENDERED chờ ĐVVT nhận/từ chối — đợt A điều vận
 *   ghi lại câu trả lời (`POST /trips/:id/respond`), đợt B ĐVVT tự trả lời trên link chào chuyến. Từ chối ⇒ DECLINED: sửa
 *   ĐVVT/dòng xe (về DRAFT) rồi `POST /trips/:id/settle` chốt lại xe đó. Kế hoạch: DRAFT → TENDERED (còn xe chờ) → CONFIRMED.
 *   Chỉ chuyến DRAFT/DECLINED của kế hoạch DRAFT/TENDERED mới sửa được; chuyến đã vào Kế hoạch xuất không đụng ở đây nữa.
 * Phạm vi kho: mọi cửa đọc/ghi gác theo `warehouse_ids` của user (kho ngoài phạm vi → 403).
 */
import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { db } from '../../lib/supabase'
import { haversineKm, geoProviderStatus, GeoNotConfigured } from '../../services/geo'
import { distancesFor, unmeasured, measurePairs, whKey, custKey } from '../../services/geoDistance'
import { ok, fail, raisedUserError, recordServerError, type PgLikeError } from '../../utils/response'
import { carrierNccOf, tmsScopeWhIds } from '../../utils/tmsScope'
import { categoryAllowed } from '../../utils/categoryScope'
import { fetchAllByIdChunks, fetchAllRowsParallel, isQueryTimeout } from '../../utils/pagination'
import { utcMs, vnDayOf } from '../../utils/dates'
import { parseListParam } from '../../utils/httpQuery'
import { z, zId, zDay, zBool, zText } from '../../middlewares/validate'
import { normDvvt } from '../../utils/sapUnits'
import { getDispatchCategoryConfig } from '../../utils/warehouseTypeMeta'
import { makeDvvtResolver } from '../../services/sapFlow'
import { loadOfWithSap, estimateFreightSafely } from '../../services/freightEstimate'
import { replacementEdges } from '../../services/odLineage'
import { qtyEntryDecimal } from '../../utils/qtyUnits'
import { effectiveAt } from '../../services/freight'
import {
  runDispatch, buildCtx, priceFor, tripLoad, codePrefixOf, isTransferOd, sharePct, pickBookingCategory, sumLines, servesConditions, catLoadOf, bookingFromCatLoads, suggestVehicle,
  type EngineInput, type EngineOd, type EngineLine, type EngineModel, type EngineCarrier, type EngineTariff, type EngineSurcharge,
  type EngineAllocation, type EngineShareTarget, type ShareActual, type DispatchTrip, type TripFreight, type CarrierShare, type ShareBasis, type TripOd,
  odStopsCap, modelDrops, condsOf, mainCatsOf, lineConditions, resolveAllowedModels, resolveMaxCustomers, type MaxCustomersCfg, mixBlockReason, dropsBlockReason, manualRuleBlocks, type RuleBlock, routeKind, type RouteKind, priceCombo, comboModel, splitLoad, basisOf,
  type TripVehicle, withLoadBands, type LoadBand, type EngineGeo, type UnderMin, type TooBig, routeOf,
} from '../../services/dispatchEngine'
import { splitPool, redoDispatchedOf, shareBaseRange, splitOnLocked, type ExcludedOd, type ExcludedDetail, type ExcludeKind, type PoolCandidateRow, type OtherDraft } from '../../services/dispatchPool'
import { editDirty, type EditSig } from '../../services/dispatchEdit'
import { releaseBookingsFor, syncTmsPlanFromKhvc } from '../../services/tmsPlanSync'
import { applyWarehouseOverrides, loadWarehouseOverrides, multiVehicleOf, detourPctOf } from '../../services/vehicleModelScope'
import { replanKhvcGroups, keepIssuesForGroups, type KhvcPlanRow } from '../wms/outboundController'
import { classifyKhvcDelete, outboundHoldState } from '../external/khvcController'
import { logOutboundEvents, actorOf, type OutboundEventInput } from '../../services/outboundEvents'
import type { Database, Json } from '../../types/database'
import type { LoadMat } from '../../utils/loadCalc'

type Tables = Database['public']['Tables']
type PlanRow = Tables['dispatch_plan']['Row']
type TripRow = Tables['dispatch_trip']['Row']
type TripOdRow = Tables['dispatch_trip_od']['Row']
type WhRow = { id: string; code: string; name: string; sap_plant: string | null; sap_storage_locations: string[] | null; dispatch_allow_mix_channels: boolean; dispatch_allow_mix_categories: boolean; dispatch_underload_pct: number | string | null; dispatch_max_vehicles_per_trip: number; dispatch_load_bands: unknown }

type TripStatus = 'DRAFT' | 'TENDERED' | 'DECLINED' | 'CONFIRMED' | 'DISCARDED'
const EDITABLE_TRIP: TripStatus[] = ['DRAFT', 'DECLINED']
/** Theo kịp SAP (thay OD · cập nhật theo SAP) làm được CẢ trên xe đang CHỜ ĐVVT: ghi "ĐVVT nhận" đòi OD khớp SAP, nên chặn ở
 *  đây là ngõ cụt — lối ra duy nhất từng là ghi "từ chối" dù ĐVVT đã nhận (check-app 27/09 tối). Xe vẫn đứng chờ. */
const SAP_SYNC_TRIP: TripStatus[] = [...EDITABLE_TRIP, 'TENDERED']
const OPEN_PLAN = ['DRAFT', 'TENDERED']
/** SỬA KẾ HOẠCH ĐÃ XÁC NHẬN (16/10, user chốt "mở từng xe"): kế hoạch CONFIRMED vẫn nhận thao tác ở MỨC XE — nạp khung chờ, xe mới
 *  từ đơn chờ, kéo thả vào xe nháp, mở lại từng xe, bỏ các xe chưa chốt; xe đã vào Kế hoạch xuất tự gác bằng EDITABLE_TRIP. Chỉ DISCARDED đóng. */
const EDIT_PLAN = [...OPEN_PLAN, 'CONFIRMED']

const ENGINE_VERSION = '2026-10-01.1'   // dải tải theo dòng xe cha
const now = () => new Date().toISOString()
const CHUNK = 500
const uniq = <T,>(a: T[]) => [...new Set(a)]
const numOrNull = (v: unknown): number | null => { const n = Number(v); return v == null || !Number.isFinite(n) ? null : n }
const asJson = (v: unknown): Json => JSON.parse(JSON.stringify(v ?? null)) as Json
/** Ném NGUYÊN đối tượng lỗi PostgREST (giữ code 22P02/23505…) để fail() dịch thành 400/409 — bậc fast 24/09 bắt id rác trên :id ra 500 vì bản cũ ném new Error(message). */
// 09/10: câu 503 chung "thu hẹp KHOẢNG NGÀY hoặc chọn 1 Kho" sai với bàn điều vận (đã là một kho × một ngày) — nói đúng việc phải làm
/** Tên BƯỚC đang chạy của một cửa nặng (Xác nhận · Mở lại · ghép · /sync) — 503 QUERY_TIMEOUT chỉ nói "quá hạn", không nói câu nào;
 *  11/10 Mở lại lô 150 xe quá hạn một lần mà không truy được. failAny ghi error_logs kèm bước cuối cùng đã đặt. */
const step = (res: Response, s: string) => { res.locals.step = s }
const failAny = (res: Response, e: unknown) => {
  if (isQueryTimeout(e)) {
    const st = (res.locals as { step?: string } | undefined)?.step
    if (st) recordServerError('be', `QUERY_TIMEOUT ở bước: ${st}`, 503, 'QUERY_TIMEOUT_STEP', String((res.req as Request | undefined)?.originalUrl ?? 'tms/dispatch'))
    return fail(res, 503, 'QUERY_TIMEOUT', `Hệ thống đang bận, chưa làm xong thao tác này trên kế hoạch của kho${st ? ` (dừng ở bước: ${st})` : ''} — chờ một phút rồi bấm lại (không cần đổi ngày hay kho).`)
  }
  if (e && typeof e === 'object') {
    // 11/10: cửa điều vận KHÔNG có khoá nào do người nhập ⇒ 23505 không mang tiền tố rào (OD_ALREADY_PLANNED…) là LỖI CODE, không phải
    // "kiểm tra lại mã/tên đang nhập". Vẫn trả 409 cho người dùng, nhưng ghi error_logs kèm `details` (tên ràng buộc + khoá) để truy được —
    // chạy thử 11/10 gặp một lần ở "Mở lại", không có dấu vết nào vì 409 không được ghi.
    const pe = e as PgLikeError & { details?: string }
    if (pe.code === '23505' && !raisedUserError(pe)) recordServerError('be', `Trùng khoá ngoài ý muốn ở điều vận: ${pe.details ?? pe.message ?? ''}`, 409, 'UNIQUE_VIOLATION', String((res.req as Request | undefined)?.originalUrl ?? 'tms/dispatch'))
    return fail(res, pe)
  }
  return fail(res, String(e), 500)
}

// ── Phạm vi kho ────────────────────────────────────────────────────────────────────────────────────────
const scopeWhIds = (req: Request) => tmsScopeWhIds(req)
function whAllowed(req: Request, whId: string): boolean {
  const s = scopeWhIds(req)
  return s === null || s.includes(whId)
}

// ── Zod ────────────────────────────────────────────────────────────────────────────────────────────────
// DẢI TẢI theo dòng xe CHA (01/10, user: "container SCA 60–100 %, xe pallet 16–17 90–105 %; chỉnh ngay trên bàn lúc Ghép / Lập lại;
// có nút tick bỏ qua %"): khoá = VehicleType.id; min = ngưỡng Non tải, max = trần xếp (≤ 130 — hơn thế là xe không chở nổi, không
// phải dung sai). Tối đa 50 cha. `load_bypass` = bỏ qua dải (min 0 / max 100 cho mọi xe).
const zLoadBand = z.object({ min: z.number().min(0).max(100), max: z.number().min(50).max(130) }).refine(b => b.min <= b.max, 'Tối thiểu phải ≤ tối đa')
export const zLoadBands = z.record(z.string().min(1).max(64), zLoadBand).refine(o => Object.keys(o).length <= 50, 'Tối đa 50 dòng xe cha')
// MẢNG điều vận (03/10 tối, user: "một kế hoạch tổng, mỗi người lo một mảng — Trung chuyển và Bán hàng; lên kế hoạch riêng cho hai mảng"):
// mỗi kho × ngày có MỘT nháp mở cho MỖI mảng. Mảng của đơn = dấu "lấy sang" (kho, OD) → ô tick Trung chuyển của khách → Bán hàng.
export type Segment = 'TRANSFER' | 'SALES'
export const zSegment = z.enum(['TRANSFER', 'SALES'])
const SEGMENT_VI: Record<Segment, string> = { TRANSFER: 'Trung chuyển', SALES: 'Bán hàng' }
export const zPlanBody = z.object({
  warehouse_id: zId,
  plan_date: zDay,
  segment: zSegment.optional(),              // thiếu = Bán hàng (kế hoạch cũ)
  allow_mix_channels: zBool.optional(),
  allow_mix_categories: zBool.optional(),   // đè "cho ghép nhiều Loại kho" của kho cho lượt lập này
  underload_pct: z.number().min(1).max(100).nullable().optional(),
  load_bands: zLoadBands.optional(),        // thiếu = lần chọn gần nhất của kho (Warehouse.dispatch_load_bands)
  load_bypass: zBool.optional(),
  // Bản PWA cũ còn gửi cờ này (27/09 chiều là công tắc tuỳ chọn). Từ 27/09 tối XEM ĐƠN LÀ BẮT BUỘC — cờ được nhận nhưng bỏ qua.
  review_first: zBool.optional(),
  // 03/10 (nhiều người cùng một bàn): nháp do NGƯỜI KHÁC lập và vừa cập nhật trong 15 phút ⇒ 409 PLAN_RECENTLY_EDITED; force = đã xác nhận ghi đè
  force: zBool.optional(),
  // 07/10 nút "Xem đơn" (user: "nút là Xem đơn, tức là load lấy các đơn"): đã có kế hoạch đang mở của kho × ngày × mảng ⇒ trả lại
  // đúng kế hoạch đó, KHÔNG thay — xem đơn không bao giờ xoá xe người khác đang làm
  reuse: zBool.optional(),
})
// PATCH /dispatch/plans/:id/params — đổi dải tải / bypass trên kế hoạch ĐANG MỞ mà không ghép lại: xe nháp tính lại cờ Non tải / vượt
export const zPlanParams = z.object({ load_bands: zLoadBands.optional(), load_bypass: zBool.optional() }).refine(b => b.load_bands !== undefined || b.load_bypass !== undefined, 'Không có gì để đổi')
export const zListQuery = z.object({
  warehouse_id: zId.optional(), date_from: zDay.optional(), date_to: zDay.optional(),
  // OPEN (12/10, tab "Nháp"): nháp còn mở = DRAFT + TENDERED của kho, MỌI ngày — một lời gọi thay băng "nháp quá ngày"
  status: z.enum(['DRAFT', 'TENDERED', 'CONFIRMED', 'DISCARDED', 'OPEN']).optional(),
}).passthrough()
export const zTripPatch = z.object({
  vehicle_model_id: zId.nullable().optional(),          // MỘT xe — bỏ các xe phụ của thẻ
  vehicle_model_ids: z.array(zId).min(1).max(5).optional(),   // thẻ NHIỀU xe (luật 11): [0] = xe chính, còn lại = xe phụ
  transport_company_id: zId.nullable().optional(),
  locked: zBool.optional(),            // khoá xe: "Tối ưu lại phần chưa khoá" không đụng vào
  allow_mix_categories: zBool.nullable().optional(),   // switch trên thẻ xe (27/09): cho thả OD khác Loại kho; null = theo kế hoạch
  allow_extra_drops: zBool.optional(),   // công tắc "Cho vượt số khách" của xe (16/10): bỏ luật số khách cùng xe cho riêng xe này
})
// Bàn ghép xe (25/09): một cửa cho mọi lần thả — id là DÒNG OD của kế hoạch (một OD bị tách có nhiều dòng)
export const zMove = z.object({
  ids: z.array(zId).min(1).max(300),
  // xe có sẵn · xe mới (máy chọn dòng xe/ĐVVT) · khung chờ của kế hoạch · bỏ khỏi kế hoạch · TRẢ VỀ CHỜ ĐIỀU (07/10: rời kế hoạch, ở lại tab
  // Chờ điều để tick lại — ngược của "Tạo kế hoạch")
  to: z.enum(['trip', 'new', 'pool', 'remove', 'unplan']),
  to_trip_id: zId.optional(),
  delta: zBool.optional(),   // 06/10: trả PHẦN THAY ĐỔI (xe bị đụng + tổng kết + dấu) thay cả kế hoạch
  // 15/10: xe hết OD bị bỏ ngay ⇒ Hoàn tác (to:'new') DỰNG LẠI xe đó — số xe (nếu còn trống) · dòng xe · ĐVVT · khoá · switch ghép loại
  // của xe cũ, thay vì để máy chọn như "Xe mới"
  restore: z.object({
    seq: z.number().int().min(1).max(99999),
    vehicle_model_ids: z.array(zId).max(5),   // [0] = xe chính; rỗng = máy chọn
    transport_company_id: zId.nullable(),
    locked: zBool,
    allow_mix_categories: zBool.nullable(),
    allow_extra_drops: zBool.optional(),   // 16/10: công tắc "Cho vượt số khách" của xe cũ
  }).optional(),
}).refine(v => !v.restore || v.to === 'new', { message: 'restore chỉ đi với to = new', path: ['restore'] })
export const zPreview =z.object({ ids: z.array(zId).min(1).max(300), to_trip_id: zId })
// new_od (24/10): SAP TÁCH 1 → N (A 100 → B 80 + C 20) ⇒ người chọn DO nào thay A trên xe; DO còn lại ở Chờ điều. Vắng = DO mới đầu tiên.
export const zReplaceOd = z.object({ od_number: zText(1, 50), new_od: zText(1, 50).optional() })
export const zMoveOd = z.object({
  od_number: zText(1, 50),
  to_trip_id: zId.optional(),          // bỏ trống = tách ra chuyến MỚI
})
export const zRespond = z.object({
  accept: zBool,
  note: zText(0, 500).optional(),      // lý do từ chối / ghi chú ĐVVT — điều vận ghi lại (đợt A)
})

// ── Danh mục / tham chiếu dùng chung cho engine và cho các cửa sửa nháp ───────────────────────────────
// `geo` (08/10): có thì xe tính lại kèm THỨ TỰ GIAO mới (`routeOf`); không có thì giữ thứ tự cũ khi tập điểm giao không đổi
type Refs = Pick<EngineInput, 'models' | 'carriers' | 'tariffs' | 'surcharges' | 'allocations' | 'share_targets'> & { geo?: EngineGeo }

async function loadWarehouse(id: string): Promise<WhRow | null> {
  const { data, error } = await db.from('Warehouse').select('id, code, name, sap_plant, sap_storage_locations, dispatch_allow_mix_channels, dispatch_allow_mix_categories, dispatch_underload_pct, dispatch_max_vehicles_per_trip, dispatch_load_bands').eq('id', id).maybeSingle()
  if (error) throw error
  return (data as WhRow | null) ?? null
}
/** Dải tải đọc từ jsonb (kho nhớ lần chọn gần nhất / params kế hoạch) — chỉ giữ phần tử đúng dạng, phần còn lại coi như không khai. */
function loadBandsOf(raw: unknown): Record<string, LoadBand> {
  const out: Record<string, LoadBand> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const b = v as { min?: unknown; max?: unknown } | null
    const min = Number(b?.min), max = Number(b?.max)
    if (Number.isFinite(min) && Number.isFinite(max) && min >= 0 && max > 0 && min <= max) out[k] = { min, max }
  }
  return out
}
/** Nhớ dải tải vừa chọn làm mặc định cho kho (hộp thoại trên bàn là chỗ khai duy nhất — không có form riêng). */
async function rememberLoadBands(whId: string, bands: Record<string, LoadBand>) {
  const { error } = await db.from('Warehouse').update({ dispatch_load_bands: asJson(bands) }).eq('id', whId)
  if (error) throw error
}

/** Dòng xe ĐANG DÙNG của một kho (03/10: nạp CẢ danh mục — kể cả Chung tắt vì kho có thể bật riêng — đè bản chụp của kho rồi mới lọc
 *  is_active). Tách khỏi `loadRefs` 14/10: cửa kéo thả hỏi luật ghép xe TRƯỚC khi ghi chỉ cần dòng xe, không cần bảng cước / phân tuyến. */
async function loadModels(whId: string): Promise<EngineModel[]> {
  const [vmRes, vtRes, overrides] = await Promise.all([
    db.from('vehicle_model').select('id, sap_code, name, parent_type_id, capacity_mode, max_pallets, max_tons, tariff_unit, max_drops, allow_multi_vehicle, detour_pct, storage_conditions, is_active').order('sap_code'),
    db.from('VehicleType').select('id, name, allow_multi_vehicle, detour_pct'),
    loadWarehouseOverrides(whId),
  ])
  for (const r of [vmRes, vtRes]) if (r.error) throw r.error
  const vtRows = (vtRes.data ?? []) as { id: string; name: string; allow_multi_vehicle: boolean; detour_pct: number | string | null }[]
  const vtName = new Map(vtRows.map(v => [v.id, v.name]))
  const vtMulti = new Map(vtRows.map(v => [v.id, v.allow_multi_vehicle]))
  const vtDetour = new Map(vtRows.map(v => [v.id, v.detour_pct]))
  const vmRaw = ((vmRes.data ?? []) as { id: string; sap_code: string; name: string; parent_type_id: string | null; capacity_mode: string | null; max_pallets: number | null; max_tons: number | string | null; tariff_unit: string | null; max_drops: number | null; allow_multi_vehicle: boolean | null; detour_pct: number | string | null; storage_conditions: string[] | null; is_active: boolean }[])
    .map(m => ({ ...m, max_pallets: numOrNull(m.max_pallets), max_tons: numOrNull(m.max_tons), max_drops: numOrNull(m.max_drops), detour_pct: numOrNull(m.detour_pct) }))
  return applyWarehouseOverrides(vmRaw, overrides).filter(m => m.is_active).map(m => ({
    id: m.id, sap_code: m.sap_code, name: m.name,
    parent_type_id: m.parent_type_id ?? null,   // khoá dải tải theo cha (01/10)
    parent_type_name: m.parent_type_id ? (vtName.get(m.parent_type_id) ?? null) : null,
    capacity_mode: m.capacity_mode === 'TON' ? 'TON' : m.capacity_mode === 'PALLET' ? 'PALLET' : null,
    max_pallets: m.max_pallets, max_tons: m.max_tons,
    tariff_unit: m.tariff_unit === 'PER_TRIP' ? 'PER_TRIP' : 'PER_PALLET',
    max_drops: m.max_drops, is_active: m.is_active,
    serve_conditions: (m.storage_conditions ?? []).filter(Boolean),   // rỗng = chở được mọi điều kiện
    // 07/10 — ghép nhiều xe trên một thẻ: kho → dòng xe → loại xe cha (applyWarehouseOverrides đã đè kho lên dòng xe)
    multi_vehicle: multiVehicleOf(m.allow_multi_vehicle, m.parent_type_id ? vtMulti.get(m.parent_type_id) : null),
    // 08/10 — xe tuyến liên tỉnh: đường vòng tối đa % theo cùng thang (kho → dòng xe → loại xe cha); trước 08/10 là một ô ở form Kho
    detour_pct: detourPctOf(m.detour_pct, m.parent_type_id ? vtDetour.get(m.parent_type_id) : null),
  }))
}

async function loadRefs(whId: string, day: string, wards: string[]): Promise<Refs> {
  const [models, tariffs, surcharges, allocRes, shareRes] = await Promise.all([
    loadModels(whId),
    wards.length ? fetchAllByIdChunks(wards, c => db.from('freight_tariff')
      .select('id, transport_company_id, vehicle_model_id, ward_code, price, distance_km, effective_from, effective_to, is_active')
      .eq('from_warehouse_id', whId).eq('is_active', true).in('ward_code', c).order('id')) as Promise<EngineTariff[]> : Promise.resolve([] as EngineTariff[]),
    fetchAllRowsParallel(() => db.from('freight_surcharge')
      .select('id, transport_company_id, vehicle_model_id, kind, amount, per, count_mode, min_stops, effective_from, effective_to, is_active')
      .eq('from_warehouse_id', whId).eq('is_active', true).order('id')) as Promise<EngineSurcharge[]>,
    // phân trang (16/12, SAP-15): phân tuyến khai theo phường, kho lớn vượt 1.000 dòng thì PostgREST cắt im lặng ⇒ máy chọn ĐVVT thiếu luật
    fetchAllRowsParallel(() => db.from('carrier_allocation').select('area_kind, area_code, transport_company_id, priority, effective_from, effective_to, is_active').eq('from_warehouse_id', whId).eq('is_active', true).order('id')) as Promise<EngineAllocation[]>,
    fetchAllRowsParallel(() => db.from('carrier_share_target').select('transport_company_id, share_pct, basis, effective_from, effective_to, is_active').eq('from_warehouse_id', whId).eq('is_active', true).order('id')) as Promise<(EngineShareTarget & { effective_from: string; effective_to: string | null; is_active: boolean })[]>,
  ])
  const allocations = allocRes.map(a => ({ ...a, priority: Number(a.priority) }))
  const shareRows = effectiveAt(shareRes, day)
  const share_targets: EngineShareTarget[] = shareRows.map(s => ({ transport_company_id: s.transport_company_id, share_pct: Number(s.share_pct), basis: (['TRIPS', 'PALLETS', 'TONS'].includes(String(s.basis)) ? s.basis : 'TRIPS') as ShareBasis }))
  const coIds = uniq([...tariffs.map(t => t.transport_company_id), ...allocations.map(a => a.transport_company_id), ...share_targets.map(s => s.transport_company_id)])
  const carriers = coIds.length
    ? (await fetchAllByIdChunks(coIds, c => db.from('TransportCompany').select('id, code, name, tender_required').in('id', c).order('id'))) as EngineCarrier[]
    : []
  return { models, carriers, tariffs, surcharges, allocations, share_targets }
}

/** Tỷ trọng kỳ ĐANG CÓ: chuyến của kho từ đầu THÁNG tới TRƯỚC ngày của kế hoạch (chưa huỷ, chưa ngừng), gom theo ĐVVT (dvvt → mã qua
 *  resolver alias). 22/10 (user: "tối ưu 2 lần ra 1 kết quả, xoá đi tạo lại ra kết quả khác — 1 phương pháp tính cần ra 1 kết quả"):
 *  bản cũ đếm cả tháng KỂ CẢ chính ngày đó, và đếm luôn chuyến NGỪNG (plan_dropped — xe vừa bị xoá / rút) ⇒ mỗi lần xoá + tạo lại, tỷ trọng
 *  đọc vào khác (đo staging Ba Vì 02/10: 15/8/7 chuyến → 31/18/15) ⇒ hãng dưới chỉ tiêu đổi ⇒ giá đổi ⇒ cách ghép đổi. Nay cùng một ngày =
 *  cùng một con số, không phụ thuộc thứ tự thao tác trong ngày. Test `dispatchShareBase` gác. */
async function loadShareActual(whId: string, day: string, carriers: EngineCarrier[]): Promise<Record<string, ShareActual>> {
  const { from, before } = shareBaseRange(day)
  const [rows, resolve] = await Promise.all([
    fetchAllRowsParallel(() => db.from('GroupDeliveryOrder').select('id, dvvt, freight_detail').eq('warehouse_id', whId).gte('delivery_date', from).lt('delivery_date', before)
      .neq('status', 'CANCELLED').eq('plan_dropped', false).order('id')) as Promise<{ dvvt: string | null; freight_detail: { pallets?: number | null; tons?: number | null } | null }[]>,
    makeDvvtResolver(),
  ])
  const byCode = new Map(carriers.map(c => [c.code, c.id]))
  const out: Record<string, ShareActual> = {}
  for (const r of rows) {
    const code = resolve(normDvvt(r.dvvt) ?? '')
    const id = code ? byCode.get(code) : null
    if (!id) continue
    const a = out[id] ?? { trips: 0, pallets: 0, tons: 0 }
    a.trips += 1; a.pallets += Number(r.freight_detail?.pallets ?? 0) || 0; a.tons += Number(r.freight_detail?.tons ?? 0) || 0
    out[id] = a
  }
  return out
}

// ── POOL LŨY TIẾN: OD ZSD02 của kho — ngày giao đó + tồn đọng — chưa được lo ở đâu (luật: services/dispatchPool) ──────
type PoolRow = PoolCandidateRow & { od_item: string; material_code: string | null; qty_base: number | string | null; ship_to_code: string | null; ship_to_name: string | null; ward_code: string | null; region_code: string | null; flow: string | null; sap_pallets: number | string | null; gross_weight_kg: number | string | null; storage_location: string | null; note_delivery: string | null; so_created_at: string | null }
type MatRow = LoadMat & { material_code: string; category: string | null }
type CustRow = { ship_to_code: string; ward_code: string | null; region_code: string | null; region_name: string | null; channel: string | null; warehouse_id: string | null; is_active: boolean; dispatch_vehicles: Record<string, unknown> | null; dispatch_separate: boolean | null; max_customers_per_trip: number | null; max_customers_by_category: Record<string, unknown> | null }
const CUST_COLS = 'ship_to_code, ward_code, region_code, region_name, channel, warehouse_id, is_active, dispatch_vehicles, dispatch_separate, max_customers_per_trip, max_customers_by_category'
/** Mảng của từng OD (03/10 tối): dấu "lấy sang" của kho thắng; rồi ô tick "Trung chuyển" của KHÁCH hoặc của KÊNH khách thuộc về
 *  (`LookupValue(customer_channel).meta.dispatch_transfer`, 04/10 — user lập kênh Trung chuyển với 7 khách mà chỉ 5 có ô tick); không có gì = Bán hàng. */
async function segmentOfOds(whId: string, rows: { od_number: string; ship_to_code: string | null }[]): Promise<Map<string, Segment>> {
  const ods = uniq(rows.map(r => r.od_number))
  const ships = uniq(rows.map(r => r.ship_to_code).filter((x): x is string => !!x))
  const [ov, custs, chans] = await Promise.all([
    fetchAllByIdChunks(ods, c => db.from('dispatch_od_segment').select('od_number, segment').eq('warehouse_id', whId).in('od_number', c).order('od_number')) as Promise<{ od_number: string; segment: string }[]>,
    fetchAllByIdChunks(ships, c => db.from('Customer').select('ship_to_code, dispatch_transfer, channel').in('ship_to_code', c).order('ship_to_code')) as Promise<{ ship_to_code: string; dispatch_transfer: boolean | null; channel: string | null }[]>,
    db.from('LookupValue').select('value, meta').eq('type', 'customer_channel').limit(200).then(r => { if (r.error) throw r.error; return (r.data ?? []) as { value: string; meta: Record<string, unknown> | null }[] }),
  ])
  const ovBy = new Map(ov.map(o => [o.od_number, o.segment as Segment]))
  const chanTransfer = new Set(chans.filter(c => c.meta?.dispatch_transfer === true).map(c => c.value))
  const transfer = new Set(custs.filter(c => c.dispatch_transfer === true || (c.channel && chanTransfer.has(c.channel))).map(c => c.ship_to_code))
  const out = new Map<string, Segment>()
  for (const r of rows) if (!out.has(r.od_number)) out.set(r.od_number, ovBy.get(r.od_number) ?? (r.ship_to_code && transfer.has(r.ship_to_code) ? 'TRANSFER' : 'SALES'))
  return out
}
type CatCfg = Awaited<ReturnType<typeof getDispatchCategoryConfig>>
/** Chỗ khai THIẾU làm máy xếp sai mà không lỗi nào nổ (user 26/09: "nếu không khai báo đúng thì FG02 có thể dùng container
 *  mất") — màn Điều vận hiện băng cảnh báo từ đây. Loại "đi kèm đơn" không cần ĐK bảo quản riêng. */
export type ConfigGaps = {
  no_condition: { category: string; ods: number }[]; no_category: { ods: number; materials: string[] }
  /** 03/10: OD có mã KHÔNG có trong Mã hàng — bị loại khỏi đợt ghép (excluded NO_MATERIAL) cho tới khi khai mã */
  no_material?: { ods: number; materials: string[] }
  /** 02/10 (user: "khách và dòng xe muốn được ghép phải khai, không khai thì cảnh báo"): dòng xe chưa khai điểm giao · kênh chưa khai số khách cùng xe · OD của khách không kênh */
  no_drops?: { models: string[]; channels: string[]; no_channel_ods: number }
}
/** Chưa khai số điểm giao / số khách cùng xe = máy xếp MỖI khách một xe — phải nói ra, không thì người tưởng máy không biết ghép. */
function dropGaps(ods: EngineOd[], models: Pick<EngineModel, 'id' | 'name' | 'max_drops' | 'is_active'>[]): NonNullable<ConfigGaps['no_drops']> {
  const listed = new Set(ods.flatMap(o => o.allowed_models ?? []))
  const anyOpen = ods.some(o => !o.allowed_models)
  const noDrops = models.filter(m => m.is_active && m.max_drops == null && (anyOpen || listed.has(m.id))).map(m => m.name).sort()
  const open = ods.filter(o => o.max_customers == null)
  return { models: noDrops, channels: uniq(open.map(o => o.channel).filter((x): x is string => !!x)).sort(), no_channel_ods: open.filter(o => !o.channel).length }
}
type OdMeta = { delivery_date: string | null; region_code: string | null; region_name: string | null; note: string | null; sig: string; so_created_at: string | null }
/** Chữ ký dòng hàng SAP của một OD (item | mã | SL base) lúc chụp — ZSD02 nạp lại mà chữ ký khác = SAP đã SỬA đơn sau khi người
 *  đã xem (27/09 tối, user: "chú ý việc sửa đơn, điều chỉnh thì xử lý thế nào"). */
type SigRow = { od_item: string; material_code: string | null; qty_base: number | string | null }
const odSig = (rs: SigRow[]) => rs.map(r => `${r.od_item}|${r.material_code ?? ''}|${Number(r.qty_base) || 0}`).sort().join(';')
/** Ghi chú giao hàng SAP gộp của một OD ("GIAO 10/9" · "NPP không nhận CN") — người xem đọc, máy KHÔNG đọc. */
const noteOf = (rs: { note_delivery: string | null }[]) => uniq(rs.map(r => (r.note_delivery ?? '').trim()).filter(n => n && n !== '0')).join(' · ') || null
/** Dòng của kho: kho khai Sloc thì bỏ dòng thuộc Sloc khác (dòng không ghi Sloc vẫn tính) — một luật cho nạp OD lẫn soi đổi. */
const slocsOf = (wh: Pick<WhRow, 'sap_storage_locations'> | null) => (wh?.sap_storage_locations ?? []).map(s => String(s).trim().toUpperCase()).filter(Boolean)
const inSlocs = <R extends { storage_location: string | null }>(rows: R[], slocs: string[]) => (slocs.length ? rows.filter(r => !r.storage_location || slocs.includes(String(r.storage_location).trim().toUpperCase())) : rows)
/** Dòng điều vận cầm: chỉ phân loại lên xe được — chiết khấu / trả về không phải việc của xe. 05/10 khuya (user: "ZSD02 không có ngày
 *  giao đáng tin cậy, user sẽ là người chọn") bỏ nhánh "dòng đúng ngày lập giữ hết": không có ngày giao thì đơn trả về không còn ngày
 *  nào để hiện, giữ lại là nằm tab Điều mãi. MỘT luật cho cả nạp OD (bản chụp) lẫn soi đổi (/sync) — 29/09 Ba Vì: 17 OD bị cờ "SAP đã
 *  sửa" oan vì bản chụp bỏ dòng chiết khấu mã 9100000xx còn phép so đếm cả, người phải bấm "Cập nhật theo SAP" 17 lần cho không gì. */
const loadableLines = <R extends { flow: string | null }>(rows: R[]) => rows.filter(r => LOADABLE_FLOW.has(String(r.flow)))
/** Mốc "đã xem" của một dòng OD: người xác nhận đơn ở bước Xem đơn (hoặc thao tác chính tay trên OD đó — bỏ hoãn, thay OD, cập nhật theo SAP). */
type Rev = { at: string; by: string | null } | null
const POOL_COLS = 'od_number, od_item, material_code, qty_base, ship_to_code, ship_to_name, ward_code, region_code, flow, sap_pallets, gross_weight_kg, storage_location, delivery_date, sap_dispatch_status, mat_doc, qty_issued_base, dvvt_raw, license_plate, note_delivery, so_created_at'
const shiftDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
const dmyOf = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`   // ngày lịch (date, không múi giờ) → dd/mm/yyyy cho câu báo

/** OD đang nằm trong bản nháp ĐANG MỞ của kho (trừ `skipPlanId`) — xe chưa bỏ / chưa vào Kế hoạch xuất, hoặc khung chờ. */
/** OD đang LÊN XE ở một kế hoạch đang mở KHÁC của kho (03/10 tối: khung chờ không giữ chỗ — chỉ xe mới giữ; rào DB
 *  `trg_dispatch_od_one_open_vehicle` là lớp cứng, hàm này là lớp báo cho người). Kèm nháp ngày nào · ai lập · lúc nào · xe số mấy. */
async function openDraftOds(whId: string, odNos: string[], skipPlanId: string | null): Promise<Map<string, OtherDraft>> {
  const out = new Map<string, OtherDraft>()
  if (!odNos.length) return out
  const rows = (await fetchAllByIdChunks(odNos, c => db.from('dispatch_trip_od').select('od_number, plan_id, trip_id').in('od_number', c).not('trip_id', 'is', null).order('id'))) as { od_number: string; plan_id: string; trip_id: string | null }[]
  const planIds = uniq(rows.map(r => r.plan_id).filter(p => p !== skipPlanId))
  if (!planIds.length) return out
  const plans = (await fetchAllByIdChunks(planIds, c => db.from('dispatch_plan').select('id, plan_date, status, warehouse_id, created_by, created_at').in('id', c).order('id'))) as { id: string; plan_date: string; status: string; warehouse_id: string; created_by: string | null; created_at: string }[]
  const openBy = new Map(plans.filter(p => OPEN_PLAN.includes(p.status) && p.warehouse_id === whId).map(p => [p.id, p]))
  const tripIds = uniq(rows.filter(r => openBy.has(r.plan_id) && r.trip_id).map(r => r.trip_id!))
  const trips = tripIds.length ? (await fetchAllByIdChunks(tripIds, c => db.from('dispatch_trip').select('id, status, seq').in('id', c).order('id'))) as { id: string; status: string; seq: number }[] : []
  const tripBy = new Map(trips.map(t => [t.id, t]))
  for (const r of rows) {
    const p = openBy.get(r.plan_id)
    const t = r.trip_id ? tripBy.get(r.trip_id) : undefined
    if (!p || !t || t.status === 'DISCARDED') continue
    if (!out.has(r.od_number)) {
      const at = new Date(utcMs(p.created_at)).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })
      out.set(r.od_number, { info: `nháp ngày ${p.plan_date} · xe #${t.seq} · ${p.created_by ?? '?'} · ${at}`, plan_id: p.id, plan_date: p.plan_date, created_by: p.created_by, created_at: p.created_at, seq: t.seq })
    }
  }
  return out
}
/** Dấu "Ngoài app" của kho (03/10 tối) — bảng nhỏ, đọc trọn như holds. */
async function loadOutside(whId: string): Promise<Map<string, { reason: string; by: string | null }>> {
  const rows = (await fetchAllRowsParallel(() => db.from('dispatch_od_outside').select('od_number, reason, created_by').eq('warehouse_id', whId).order('od_number'))) as { od_number: string; reason: string; created_by: string | null }[]
  return new Map(rows.map(r => [r.od_number, { reason: r.reason, by: r.created_by }]))
}

/** OD đang HOÃN / KHÔNG ĐIỀU của kho (27/09) — bảng nhỏ (một dòng mỗi OD người đánh dấu), đọc trọn. */
async function loadHolds(whId: string): Promise<Map<string, { until: string | null; reason: string }>> {
  const rows = (await fetchAllRowsParallel(() => db.from('dispatch_od_hold').select('od_number, hold_until, reason').eq('warehouse_id', whId).order('od_number'))) as { od_number: string; hold_until: string | null; reason: string }[]
  return new Map(rows.map(r => [r.od_number, { until: r.hold_until, reason: r.reason }]))
}
/** Nạp ứng viên + phân loại lũy tiến. `onlyOds` = chỉ những OD này (tối ưu lại / thay OD), bỏ lọc theo ngày. `ignoreKhvc` = dòng Kế hoạch xuất
 *  KHÔNG tính là "đã điều" (`letGoRows`): mở khoá xe đã chốt thì Kế hoạch xuất còn giữ dòng của nó tới khi Lưu (16/12 — trước đó "Cập nhật theo
 *  SAP" / "Thay bằng DO mới" trên xe đang mở khoá luôn 409). */
async function loadCandidates(wh: WhRow, day: string, cfg: CatCfg, opts: { onlyOds?: string[]; skipPlanId?: string | null; countOnly?: boolean; reportAll?: boolean; segment?: Segment | null; ignoreKhvc?: KhvcIgnore } = {}): Promise<{ ods: EngineOd[]; meta: Map<string, OdMeta>; excluded: ExcludedOd[]; include: string[]; gaps: ConfigGaps }> {
  const { condByCat } = cfg
  const follow = new Set(cfg.follow)
  const [holds, outside] = await Promise.all([loadHolds(wh.id), loadOutside(wh.id)])
  // NGÀY GIAO ZSD02 KHÔNG QUYẾT ĐƠN VÀO / RA (05/10 khuya, user: "gỡ luật, dữ liệu trong zsd02 mặc kệ nó, trong đó không có ngày giao
  // đáng tin cậy. USER sẽ là người chọn"): mọi đơn chưa có trong lịch sử app, không mang dấu tay, là CHƯA ĐI ⇒ vào tab Điều của mảng nó,
  // ngày giao nào cũng vậy (trước đó chỉ ngày giao ≤ ngày lập — đơn ghi ngày giao sau, kể cả gõ nhầm năm 2040, không ở tab nào).
  // Người quyết bằng các tab: giữ ở Điều · Không điều ngày này (chọn ngày) · Không điều · Ngoài app · Không liên quan.
  // Lịch sử ZSD02 tăng mãi ⇒ DB bỏ đơn ĐÃ ĐIỀU (có trong Kế hoạch xuất) trước khi trả (RPC dispatch_pool_rows); đơn có NGÀY XUẤT = ngày
  // lập vẫn về để báo "Đã có trong KH xuất" (tab Đã điều của ngày đó). Số dòng kéo về = đơn chưa đi thật, không theo lịch sử.
  const rows = (opts.onlyOds
    ? await fetchAllByIdChunks(opts.onlyOds, c => db.from('erp_outbound_orders').select(POOL_COLS).in('od_number', c).eq('sync_status', 'ACTIVE').order('od_number').order('od_item'))
    // p_warehouse_id (05/10, 20261005d): đơn mang dấu tay còn hiệu lực của kho không về — tab dấu đọc thẳng sổ dấu (GET /marks)
    : await fetchAllRowsParallel(() => db.rpc('dispatch_pool_rows', { p_plant: wh.sap_plant ?? '', p_day: day, p_warehouse_id: wh.id, p_flows: [...LOADABLE_FLOW] })
      .select(POOL_COLS).order('od_number').order('od_item'))) as unknown as PoolRow[]
  const mine0 = inSlocs(rows, slocsOf(wh))
  let mine = loadableLines(mine0)
  // MẢNG (03/10 tối): kế hoạch của một mảng chỉ thấy đơn của mảng đó — đơn mảng kia không vào pool cũng không vào "bị bỏ ra"
  // (nó đứng ở tab của mảng kia). Cửa `onlyOds` (tối ưu lại / thay OD) không lọc: dòng đã ở trên kế hoạch thì giữ.
  if (opts.segment && !opts.onlyOds) {
    const segBy = await segmentOfOds(wh.id, mine)
    mine = mine.filter(r => segBy.get(r.od_number) === opts.segment)
  }
  const odNos = uniq(mine.map(r => r.od_number))
  const [khvc0, drafts, olds] = await Promise.all([
    fetchAllByIdChunks(odNos, c => db.from('khvc_lines').select('do_no, group_code').in('do_no', c).neq('sync_status', 'OBSOLETE').order('do_no')) as Promise<{ do_no: string; group_code: string }[]>,
    openDraftOds(wh.id, odNos, opts.skipPlanId ?? null),
    // OD cũ mà SAP đã thay bằng các OD này (sửa SO · tách 1 → N) — đa số lần nạp không có dòng nào
    replacementEdges('new_od', odNos),
  ])
  const notOwn = (rs: { do_no: string; group_code: string }[]) => (opts.ignoreKhvc ? rs.filter(k => !opts.ignoreKhvc!(k)) : rs)
  const khvc = notOwn(khvc0)
  const inPlan = new Map<string, string>()
  for (const k of khvc) if (!inPlan.has(k.do_no)) inPlan.set(k.do_no, k.group_code)
  // DO tạo lại – đã điều (28/09): OD cũ đã nằm Kế hoạch xuất ⇒ OD mới sang tab Đã điều. Cùng thước "đã có trong KH xuất" như inPlan.
  const oldOds = uniq(olds.map(o => o.old_od))
  const oldKhvc = notOwn(oldOds.length ? (await fetchAllByIdChunks(oldOds, c => db.from('khvc_lines').select('do_no, group_code').in('do_no', c).neq('sync_status', 'OBSOLETE').order('do_no'))) as { do_no: string; group_code: string }[] : [])
  const split = splitPool(mine, day, { inPlan, otherDraft: drafts, held: holds, redo: redoDispatchedOf(olds, oldKhvc), outside })
  // `mine` chỉ còn dòng lên xe được (loadableLines) ⇒ mọi OD qua splitPool đều là "OD cần xếp"
  const include0 = [...split.include.keys()]
  // MÃ CHƯA KHAI ⇒ OD KHÔNG VÀO ĐỢT GHÉP (03/10, user: "mã chưa có thì phải xử lý trước khi ghép đơn"). Trước đó mã lạ cho
  // mat = null ⇒ tải rơi về số SAP (OD chỉ mã lạ ghi 0,007 pallet), category null ⇒ ĐK bảo quản rỗng ⇒ xe nào cũng nhận, và
  // chỉ cửa Xác nhận mới chặn (422 MATERIAL_UNKNOWN) — tức người ghép xong 50 xe mới biết. Nay loại ngay lúc nạp: OD nằm ở
  // tab Điều dạng "Không lên xe" nêu đích danh mã, chip Khai thiếu liệt kê; khai xong thì cửa sync thấy OD "mới" ⇒ tự vào khung chờ.
  // Danh mục tra TRƯỚC nhánh countOnly vì cửa sync (đếm OD mới) cũng phải loại chúng — không thì sync báo "có OD mới" mãi.
  const kept = mine.filter(r => split.include.has(r.od_number))
  const matCodes = uniq(kept.map(r => r.material_code).filter((x): x is string => !!x))
  const mats = (await fetchAllByIdChunks(matCodes, c => db.from('Material')
    .select('material_code, category, base_unit, entry_unit, units_per_carton, cartons_per_pallet, warehouse_pallet_overrides, weight_kg, is_pallet_carrier, is_non_stock').in('material_code', c).order('material_code'))) as MatRow[]
  const matBy = new Map(mats.map(m => [m.material_code, m]))
  const missingBy = new Map<string, string[]>()
  for (const r of kept) if (r.material_code && !matBy.has(r.material_code)) { const l = missingBy.get(r.od_number) ?? []; if (!l.includes(r.material_code)) l.push(r.material_code); missingBy.set(r.od_number, l) }
  const noMat: ExcludedOd[] = [...missingBy.entries()].map(([od, codes]) => ({ od_number: od, kind: 'NO_MATERIAL', info: `Mã chưa khai trong Mã hàng: ${[...codes].sort().join(', ')}` }))
  const include = include0.filter(od => !missingBy.has(od))
  const gapNoMat = { ods: missingBy.size, materials: uniq([...missingBy.values()].flat()).sort().slice(0, 50) }
  const noGaps: ConfigGaps = { no_condition: [], no_category: { ods: 0, materials: [] }, no_material: gapNoMat }
  // dấu tay (Không điều · Ngoài app) vẫn loại đơn khỏi khung chờ qua splitPool nhưng KHÔNG vào `excluded` (05/10, user: "bản chất nó bị
  // loại bỏ khỏi kế hoạch") — chép vào params là mỗi kế hoạch mang theo mọi đơn từng đánh dấu; ba tab đó đọc GET /marks
  const excluded0 = [...split.excluded.filter(x => !MARK_KINDS.has(x.kind)), ...noMat]
  if (opts.countOnly) {
    if (!opts.reportAll) return { ods: [], meta: new Map(), excluded: excluded0, include, gaps: noGaps }
    // cửa "Xem cả đơn tồn đọng đã đi": bảng Xem đơn cần khách · phường · vùng · pallet · ngày của từng OD bị loại
    const allBy0 = new Map<string, PoolRow[]>()
    for (const r of mine) { const l = allBy0.get(r.od_number) ?? []; l.push(r); allBy0.set(r.od_number, l) }
    const custs0 = (await fetchAllByIdChunks(uniq(mine.map(r => r.ship_to_code).filter((x): x is string => !!x)), c => db.from('Customer')
      .select(CUST_COLS).in('ship_to_code', c).order('ship_to_code'))) as CustRow[]
    const custBy0 = new Map(custs0.map(c => [c.ship_to_code, c]))
    return { ods: [], meta: new Map(), excluded: excluded0.map(x => ({ ...x, d: odDetailOf(allBy0.get(x.od_number) ?? [], custBy0) })), include, gaps: noGaps }
  }
  const [custs, chRes] = await Promise.all([
    // khách của MỌI OD (kể cả OD bị bỏ ra) — bảng Xem đơn in tên vùng cho cả dòng Đã điều / Không điều
    fetchAllByIdChunks(uniq(mine.map(r => r.ship_to_code).filter((x): x is string => !!x)), c => db.from('Customer')
      .select(CUST_COLS).in('ship_to_code', c).order('ship_to_code')) as Promise<CustRow[]>,
    // Luật 10 (27/09): dòng xe được vào mặc định theo KÊNH — danh mục 7 dòng
    db.from('LookupValue').select('value, meta').eq('type', 'customer_channel'),
  ])
  if (chRes.error) throw chRes.error
  const chanRows = (chRes.data ?? []) as { value: string; meta: Record<string, unknown> | null }[]
  const chanVeh = new Map(chanRows.map(r => [r.value, (r.meta?.dispatch_vehicles ?? null) as Record<string, unknown> | null]))
  // 28/09: số khách tối đa cùng xe mặc định của KÊNH (khách khai riêng thì thắng); 04/10: thêm bảng theo Loại kho (`meta.max_customers_by_category`)
  const chanMax = new Map<string, MaxCustomersCfg>(chanRows.map(r => [r.value, {
    max: typeof r.meta?.max_customers_per_trip === 'number' ? r.meta.max_customers_per_trip as number : null,
    by_category: (r.meta?.max_customers_by_category ?? null) as Record<string, unknown> | null,
  }]))
  const custBy = new Map(custs.map(c => [c.ship_to_code, c]))
  const gapCat = new Map<string, Set<string>>()
  const gapNoCat = { ods: new Set<string>(), materials: new Set<string>() }
  const byOd = new Map<string, PoolRow[]>()
  for (const r of kept) if (!missingBy.has(r.od_number)) { const l = byOd.get(r.od_number) ?? []; l.push(r); byOd.set(r.od_number, l) }
  const meta = new Map<string, OdMeta>()
  const ods: EngineOd[] = []
  for (const [od, rs] of byOd) {
    const first = rs[0]
    const cust = first.ship_to_code ? custBy.get(first.ship_to_code) : undefined
    const lines: EngineLine[] = rs.map(r => {
      const mat = r.material_code ? matBy.get(r.material_code) ?? null : null
      const q = Number(r.qty_base) || 0
      const l = loadOfWithSap(q, mat, wh.id, { sap_pallets: numOrNull(r.sap_pallets), gross_weight_kg: numOrNull(r.gross_weight_kg) })
      const cat = mat?.category ?? null
      // Điều kiện bảo quản THEO LOẠI KHO của mã hàng (Cài đặt WMS → Loại kho) — hàng → đơn → xe. ĐK của VỊ TRÍ là việc của
      // WMS, KHÔNG đi vào điều vận (user chốt 27/09: "vị trí lấy ĐK bảo quản là để phục vụ cho WMS"). Loại chưa khai ⇒ rỗng
      // ⇒ không ràng buộc dòng xe (có băng "khai thiếu").
      const catCond = (cat && condByCat.get(cat)) || null
      const conditions = lineConditions(catCond, undefined, !!cat && follow.has(cat))
      if (!cat) { gapNoCat.ods.add(od); if (r.material_code) gapNoCat.materials.add(r.material_code) }
      else if (!catCond && !follow.has(cat)) gapCat.set(cat, (gapCat.get(cat) ?? new Set()).add(od))
      return { material_code: r.material_code ?? '?', qty_base: q, pallets: l.pallets, kg: l.kg, category: cat, condition: catCond, conditions }
    })
    ods.push({
      od_number: od, ship_to_code: first.ship_to_code, ship_to_name: first.ship_to_name,
      ward_code: first.ward_code ?? cust?.ward_code ?? null, region_code: first.region_code ?? cust?.region_code ?? null,
      channel: cust?.is_active === false ? null : (cust?.channel ?? null),
      // 28/09 (user: "không tự ép gì cả, config hết"): đi xe riêng + số khách tối đa cùng xe đều là CẤU HÌNH (khách → kênh);
      // "khách trỏ kho" chỉ quyết việc NHẬN ở Xuất kho, không còn ép xe riêng ở đây
      separate: cust?.is_active !== false && cust?.dispatch_separate === true,
      // 04/10: theo Loại kho CHÍNH của đơn (khách Trung chuyển: FG01 một mình, FG02 ghép 3–4) — cùng thứ tự bậc với dòng xe được vào
      max_customers: cust?.is_active === false ? null : resolveMaxCustomers({ max: cust?.max_customers_per_trip, by_category: cust?.max_customers_by_category }, cust?.channel ? chanMax.get(cust.channel) : null, mainCatsOf(lines, follow)),
      flow: first.flow ?? 'UNKNOWN', lines,
      // luật 10 (27/09): dòng xe được vào — Khách × Loại kho → Khách → Kênh × Loại kho → Kênh; không khai = [] = không xe nào (28/09)
      allowed_models: resolveAllowedModels(cust?.dispatch_vehicles, cust?.is_active === false || !cust?.channel ? null : chanVeh.get(cust.channel), mainCatsOf(lines, follow)),
    })
    const inc = split.include.get(od)!
    // ghi chú giao hàng SAP (vd "GIAO 10/9", "NPP không nhận hàng chủ nhật") — người REVIEW đọc, máy KHÔNG đọc (luật 10/09)
    meta.set(od, { delivery_date: inc.delivery_date, region_code: first.region_code ?? cust?.region_code ?? null, region_name: cust?.region_name ?? null, note: noteOf(rs), sig: odSig(rs),
      so_created_at: rs.map(r => r.so_created_at).filter((x): x is string => !!x).sort()[0] ?? null })   // 20/10: ngày tạo SO (sớm nhất) — so với ngày đi hàng
  }
  const gaps: ConfigGaps = {
    no_condition: [...gapCat.entries()].map(([category, s]) => ({ category, ods: s.size })).sort((a, b) => b.ods - a.ods || a.category.localeCompare(b.category)),
    no_category: { ods: gapNoCat.ods.size, materials: [...gapNoCat.materials].sort().slice(0, 50) },
    no_material: gapNoMat,
  }
  // OD bị bỏ ra mang theo thông tin để bảng Xem đơn in được dòng của nó (tab Đã điều / Không điều ngày này / Không điều)
  const allBy = new Map<string, PoolRow[]>()
  for (const r of mine) { const l = allBy.get(r.od_number) ?? []; l.push(r); allBy.set(r.od_number, l) }
  const excluded = excluded0.map(x => ({ ...x, d: odDetailOf(allBy.get(x.od_number) ?? [], custBy) }))
  return { ods, meta, excluded, include, gaps }
}
/** Tóm tắt một OD từ dòng ZSD02 thô (pallet/tấn theo số SAP — OD bị bỏ ra không qua bộ đo tải của máy). */
function odDetailOf(rs: PoolRow[], custBy: Map<string, CustRow>): ExcludedDetail | undefined {
  const first = rs[0]
  if (!first) return undefined
  const cust = first.ship_to_code ? custBy.get(first.ship_to_code) : undefined
  const sum = (k: 'sap_pallets' | 'gross_weight_kg') => rs.reduce((s, r) => s + (Number(r[k]) || 0), 0)
  return { ship_to_code: first.ship_to_code, ship_to_name: first.ship_to_name, ward_code: first.ward_code ?? cust?.ward_code ?? null,
    region_code: first.region_code ?? cust?.region_code ?? null, region_name: cust?.region_name ?? null,
    pallets: sum('sap_pallets') || null, tons: sum('gross_weight_kg') / 1000 || null,
    delivery_date: rs.map(r => r.delivery_date).filter((x): x is string => !!x).sort().pop() ?? null, note: noteOf(rs) }
}
const LOADABLE_FLOW = new Set(['SALE', 'STO', 'INTERNAL', 'PALLET'])
const MARK_KINDS = new Set<ExcludeKind>(['HELD', 'OUTSIDE_APP'])

/** Dòng dispatch_trip_od từ một phần OD engine đã xếp (hoặc cả OD nằm khung chờ khi trip = null). */
function odRow(planId: string, tripId: string | null, o: TripOd, m: OdMeta | undefined, t: string, rev: Rev): Tables['dispatch_trip_od']['Insert'] {
  return {
    id: randomUUID(), plan_id: planId, trip_id: tripId, od_number: o.od_number, ship_to_code: o.ship_to_code, ship_to_name: o.ship_to_name, ward_code: o.ward_code,
    pallets: o.pallets, tons: o.tons, lines: o.lines, part_index: o.part?.index ?? null, part_of: o.part?.of ?? null, material_codes: o.material_codes,
    conditions: o.conditions, cat_load: asJson(o.cat_load), region_code: m?.region_code ?? null, region_name: m?.region_name ?? null, delivery_date: m?.delivery_date ?? null,
    is_transfer: o.transfer, allowed_models: o.allowed_models, note: m?.note ?? null, updated_at: t,
    separate: o.separate, max_customers: o.max_customers, channel: o.channel,
    sap_sig: m?.sig ?? null, reviewed_at: rev?.at ?? null, reviewed_by: rev?.by ?? null,
    so_created_date: vnDayOf(m?.so_created_at ?? null),   // 20/10: bản chụp ngày tạo SO (VN) — > plan_date = "SO sau ngày đi"
  }
}
/** SO TẠO SAU NGÀY ĐI HÀNG (20/10, user: "khoá tự động đưa vào kế hoạch SO có ngày tạo sau ngày đi hàng, chỉ đưa vào khi user đưa bằng tay —
 *  đơn bù để tính cước; có dấu hiệu nhận biết"): dòng OD mang `so_created_date` > ngày kế hoạch ⇒ Sửa (`refresh-pool review_all`) và
 *  Tối ưu lại (`review_all`) KHÔNG đặt mốc / không ghép; chỉ tick ở Xem đơn hoặc kéo tay trên bàn mới lên xe. Mirror FE `isLateSo`. */
const lateSo = (o: { so_created_date: string | null }, planDate: string) => !!o.so_created_date && o.so_created_date > planDate
/** DO SAP TẠO THAY cho mỗi DO cũ (24/10) — `services/odLineage`. Tách 1 → N thì có nhiều DO ⇒ người chọn DO nào ở lại xe, DO còn lại về Chờ điều. */
async function replacementsOf(olds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  for (const r of await replacementEdges('old_od', olds)) { const l = out.get(r.old_od) ?? []; l.push(r.new_od); out.set(r.old_od, l) }
  return out
}
/** DO MỚI CÙNG DÒNG SO VỚI DO ĐÃ XUẤT (phả hệ AFTER_POST chưa quyết — 24/10, user: SAP xoá A đã đi, tạo B "phần đã đi" + C "phần còn lại"
 *  thì B KHÔNG được vào kế hoạch kẻo đi lần hai): Sửa / Tối ưu lại không tự ghép; người quyết "Phần đã đi" / "Giao thêm" ở Cần xử lý.
 *  Cạnh AFTER_POST chưa quyết là tập NHỎ (vài dòng) còn khung chờ có thể vài nghìn đơn ⇒ đọc cả tập cạnh (phân trang) rồi giao trong JS — một
 *  request thay cho n/300. */
async function kinPendingOds(ods: string[]): Promise<Set<string>> {
  if (!ods.length) return new Set()
  const rows = (await fetchAllRowsParallel(() => db.from('od_lineage').select('new_od').eq('kind', 'AFTER_POST').is('resolved_at', null).order('new_od'))) as { new_od: string }[]
  const want = new Set(ods)
  return new Set(rows.map(r => r.new_od).filter(od => want.has(od)))
}
/** Cả một OD (chưa tách) → TripOd — cho OD vào khung chờ (nạp OD mới / thay OD). */
function wholeOd(od: EngineOd): TripOd {
  const s = sumLines(od.lines)
  return { od_number: od.od_number, ship_to_code: od.ship_to_code, ship_to_name: od.ship_to_name, ward_code: od.ward_code, pallets: s.pallets, tons: s.tons, lines: od.lines.length, part: null,
    material_codes: od.lines.map(l => l.material_code), conditions: condsOf(od.lines), cat_load: catLoadOf(od.lines), transfer: isTransferOd(od), allowed_models: od.allowed_models ?? null,
    separate: od.separate === true, max_customers: od.max_customers ?? null, channel: od.channel ?? null }
}
async function insertOdRows(rows: Tables['dispatch_trip_od']['Insert'][]) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const { error } = await db.from('dispatch_trip_od').insert(rows.slice(i, i + CHUNK))
    if (error) throw error
  }
}

/** Danh mục điều kiện bảo quản: mã → nhãn tiếng Việt. Engine chỉ dùng để VIẾT CÂU cảnh báo, không dùng để quyết định. */
async function loadConditionLabels(): Promise<Record<string, string>> {
  const { data, error } = await db.from('LookupValue').select('value, meta').eq('type', 'storage_condition').order('sort_order')
  if (error) throw error
  const out: Record<string, string> = {}
  for (const r of (data ?? []) as { value: string; meta: unknown }[]) {
    const label = (r.meta as { label?: unknown } | null)?.label
    out[r.value] = typeof label === 'string' && label.trim() ? label.trim() : r.value
  }
  return out
}

/** STT kế tiếp = max STT đã có trong Kế hoạch xuất của kho×ngày VÀ trên xe nháp của MỌI kế hoạch còn sống cùng kho×ngày + 1
 *  (03/10 tối: hai mảng Trung chuyển / Bán hàng là hai kế hoạch cùng tiền tố Số xe — đếm riêng từng kế hoạch là trùng Số xe khi xác nhận). */
/** 23/10 (user chốt: "kế hoạch đã xoá thì chuyến bên Xuất vẫn phải được giữ lại, không ghi đè, tạo lại thì có số xe mới"): Số xe đã từng
 *  có CHUYẾN bên Xuất (GroupDeliveryOrder — kể cả chuyến đã ngừng vì xoá kế hoạch / xoá xe) KHÔNG BAO GIỜ dùng lại. Thay luật 22/10 (C92: chỉ
 *  giữ số của chuyến ngừng còn giữ hàng, xe chở lại đúng đơn cũ được lấy lại số) — sửa kế hoạch nay là bản nháp + Lưu ghi đè CÙNG Số xe, không
 *  còn đường "rút xe rồi xác nhận lại cho chuyến sống lại". Số chỉ ở bàn (xe nháp chưa từng chốt bị bỏ) thì dùng lại — liền mạch (12/10). */
async function takenSeqs(prefix: string, excludeTripIds: string[] = []): Promise<Set<number>> {
  const [kh, tr, gd] = await Promise.all([
    fetchAllRowsParallel(() => db.from('khvc_lines').select('group_code').like('group_code', `${prefix}%`).order('group_code')) as Promise<{ group_code: string }[]>,
    fetchAllRowsParallel(() => db.from('dispatch_trip').select('id, group_code').like('group_code', `${prefix}%`).neq('status', 'DISCARDED').order('group_code')) as Promise<{ id: string; group_code: string }[]>,
    fetchAllRowsParallel(() => db.from('GroupDeliveryOrder').select('group_code').like('group_code', `${prefix}%`).order('group_code')) as Promise<{ group_code: string }[]>,
  ])
  const ex = new Set(excludeTripIds)
  const taken = new Set<number>()
  for (const code of [...kh.map(r => r.group_code), ...tr.filter(t => !ex.has(t.id)).map(t => t.group_code), ...gd.map(g => g.group_code)]) {
    const n = Number(code.slice(prefix.length)); if (Number.isFinite(n) && n > 0) taken.add(n)
  }
  return taken
}
async function nextSeq(prefix: string): Promise<number> {
  return Math.max(0, ...await takenSeqs(prefix)) + 1
}
/** SỐ XE LIỀN MẠCH cho lượt ghép lại (12/10, đóng vai 12/10: khoá #1 #2 rồi Tối ưu lại ⇒ xe mới #11…#18, #3–#10 biến mất): các STT
 *  còn trống sau khi bỏ số của xe sắp làm lại (`excludeTripIds`) + STT nối tiếp. Xe khoá / đã chốt / Kế hoạch xuất / mảng kia giữ số. */
async function seqPlan(prefix: string, excludeTripIds: string[], need: number): Promise<{ free_seqs: number[]; start_seq: number }> {
  const taken = await takenSeqs(prefix, excludeTripIds)
  const max = Math.max(0, ...taken)
  const free: number[] = []
  for (let n = 1; n < max && free.length < need; n++) if (!taken.has(n)) free.push(n)
  return { free_seqs: free, start_seq: max + 1 }
}

// ── Ghi / đọc bản nháp ─────────────────────────────────────────────────────────────────────────────────
/** Các xe của thẻ để màn hình in (luật 11): dòng xe + phần tải + cước riêng. Một xe ⇒ mảng một phần tử. */
const vehiclesRef = (vs: TripVehicle[]) => vs.map(v => ({ id: v.model.id, sap_code: v.model.sap_code, name: v.model.name, parent_type_name: v.model.parent_type_name, pallets: v.pallets, tons: v.tons, freight: v.freight }))
function tripDetail(t: DispatchTrip) {
  return {
    freight: t.freight, load: t.load, categories: t.categories, conditions: t.conditions, booking_category: t.booking_category, cluster: t.cluster,
    carrier_reasons: t.carrier_reasons, warnings: t.warnings, merge_hint: t.merge_hint,
    route: t.route ?? null,   // 08/10 — thứ tự giao + km (xe tuyến in lên Kế hoạch xuất / chuyến Xuất kho)
    vehicle_model: t.vehicle_model ? { id: t.vehicle_model.id, sap_code: t.vehicle_model.sap_code, name: t.vehicle_model.name, parent_type_name: t.vehicle_model.parent_type_name } : null,
    vehicles: vehiclesRef(t.vehicles),
    carrier: t.carrier ? { id: t.carrier.id, code: t.carrier.code, name: t.carrier.name, tender_required: t.carrier.tender_required === true } : null,
  }
}
type Detail = ReturnType<typeof tripDetail>
const detailOf = (t: Pick<TripRow, 'detail'>): Detail => (t.detail ?? {}) as unknown as Detail
const statusOf = (t: Pick<TripRow, 'status'>): TripStatus => (t.status as TripStatus) ?? 'DRAFT'
const carrierRef = (c: EngineCarrier) => ({ id: c.id, code: c.code, name: c.name, tender_required: c.tender_required === true })

async function readPlan(planId: string) {
  const { data: plan, error } = await db.from('dispatch_plan').select('*').eq('id', planId).maybeSingle()
  if (error) throw error
  if (!plan) return null
  const [trips, ods] = await Promise.all([
    fetchAllRowsParallel(() => db.from('dispatch_trip').select('*').eq('plan_id', planId).order('seq')) as Promise<TripRow[]>,
    fetchAllRowsParallel(() => db.from('dispatch_trip_od').select('*').eq('plan_id', planId).order('od_number').order('id')) as Promise<TripOdRow[]>,
  ])
  const odsBy = new Map<string, TripOdRow[]>()
  const pool: TripOdRow[] = []
  for (const o of ods) { if (!o.trip_id) { pool.push(o); continue } const l = odsBy.get(o.trip_id) ?? []; l.push(o); odsBy.set(o.trip_id, l) }
  return { ...(plan as PlanRow), trips: trips.map(t => ({ ...t, ods: odsBy.get(t.id) ?? [] })), pool }
}
// ── ĐỌC ĐÚNG PHẦN BỊ ĐỤNG (06/10, user: "đúng là chỉ thao tác ở phần trả") ──────────────────────────────────────────────────────
// Đo Bàu Bàng 709 xe / 2.457 đơn: một lần thả đọc CẢ kế hoạch 4 lần (kiểm · sau khi ghi · tổng kết · trả về, ~4 MB mỗi lần) rồi gửi
// 3,9 MB về trình duyệt ⇒ bàn bận 8–21 s. Thao tác nay chỉ đọc các xe bị đụng; tổng kết đọc vài cột nhẹ; trả phần thay đổi + dấu.
/** Các xe (kèm dòng OD) theo id, trong một kế hoạch. */
async function readTrips(planId: string, tripIds: string[]): Promise<(TripRow & { ods: TripOdRow[] })[]> {
  const ids = uniq(tripIds)
  if (!ids.length) return []
  const [trips, ods] = await Promise.all([
    fetchAllByIdChunks(ids, c => db.from('dispatch_trip').select('*').eq('plan_id', planId).in('id', c).order('seq')) as Promise<TripRow[]>,
    fetchAllByIdChunks(ids, c => db.from('dispatch_trip_od').select('*').eq('plan_id', planId).in('trip_id', c).order('od_number').order('id')) as Promise<TripOdRow[]>,
  ])
  const by = new Map<string, TripOdRow[]>()
  for (const o of ods) { const l = by.get(o.trip_id ?? '') ?? []; l.push(o); by.set(o.trip_id ?? '', l) }
  return trips.sort((a, b) => a.seq - b.seq).map(t => ({ ...t, ods: by.get(t.id) ?? [] }))
}
/** Dòng xe / dòng OD rút gọn — đủ cho tổng kết + tỷ trọng ĐVVT, không kéo `detail` lớn / mảng mã hàng / ghi chú (~0,4 MB thay ~4 MB). */
type SumTrip = Pick<TripRow, 'id' | 'group_code' | 'status' | 'transport_company_id' | 'pallets' | 'tons' | 'load_pct' | 'freight_estimated' | 'underload' | 'oversize' | 'locked' | 'detail'> & { ods: Pick<TripOdRow, 'od_number'>[] }
type SumPool = Pick<TripOdRow, 'od_number' | 'pallets' | 'reviewed_at'>
async function readPlanLight(planId: string): Promise<{ trips: SumTrip[]; pool: SumPool[] }> {
  const [trips, ods] = await Promise.all([
    fetchAllRowsParallel(() => db.from('dispatch_trip').select('id, group_code, status, transport_company_id, pallets, tons, load_pct, freight_estimated, underload, oversize, locked, vm:detail->vehicle_model').eq('plan_id', planId).order('seq')) as Promise<(Omit<SumTrip, 'detail' | 'ods'> & { vm: Json | null })[]>,
    fetchAllRowsParallel(() => db.from('dispatch_trip_od').select('id, trip_id, od_number, pallets, reviewed_at').eq('plan_id', planId).order('od_number').order('id')) as Promise<(SumPool & { id: string; trip_id: string | null })[]>,
  ])
  const by = new Map<string, Pick<TripOdRow, 'od_number'>[]>()
  const pool: SumPool[] = []
  for (const o of ods) { if (!o.trip_id) { pool.push(o); continue } const l = by.get(o.trip_id) ?? []; l.push(o); by.set(o.trip_id, l) }
  return { trips: trips.map(({ vm, ...t }) => ({ ...t, detail: asJson({ vehicle_model: vm }), ods: by.get(t.id) ?? [] })), pool }
}
/** Dấu phiên bản của kế hoạch (RPC `dispatch_plan_stamp`) — bàn hỏi dấu khi có tín hiệu realtime, trùng thì không tải lại. */
async function planStamp(planId: string): Promise<{ warehouse_id: string; stamp: string } | null> {
  const { data, error } = await db.rpc('dispatch_plan_stamp', { p_plan_id: planId })
  if (error) throw error
  const v = data as { warehouse_id?: string; stamp?: string } | null
  return v?.stamp ? { warehouse_id: String(v.warehouse_id ?? ''), stamp: v.stamp } : null
}

/** Tổng kết lại từ các chuyến đang có trong nháp (sau khi người sửa) — tỷ trọng = nền kỳ (lúc chạy) + chuyến trong nháp.
 *  Chuyến đã bỏ và XE TRỐNG (người kéo hết OD ra, chưa bỏ xe) không tính. Dải chỉ số của bàn ghép xe đọc thẳng từ đây. */
function summarizeRows(plan: PlanRow, allTrips: SumTrip[], pool: SumPool[] = []) {
  const trips = allTrips.filter(t => statusOf(t) !== 'DISCARDED' && t.ods.length > 0)
  const params = (plan.params ?? {}) as { share_base?: Record<string, ShareActual>; share_targets?: EngineShareTarget[]; carriers?: EngineCarrier[] }
  const actual: Record<string, ShareActual> = {}
  for (const [k, v] of Object.entries(params.share_base ?? {})) actual[k] = { ...v }
  for (const t of trips) {
    if (!t.transport_company_id) continue
    const a = actual[t.transport_company_id] ?? { trips: 0, pallets: 0, tons: 0 }
    a.trips += 1; a.pallets += Number(t.pallets ?? 0); a.tons += Number(t.tons ?? 0)
    actual[t.transport_company_id] = a
  }
  const totals: ShareActual = { trips: 0, pallets: 0, tons: 0 }
  for (const a of Object.values(actual)) { totals.trips += a.trips; totals.pallets += a.pallets; totals.tons += a.tons }
  const shares: CarrierShare[] = (params.carriers ?? []).map(c => {
    const a = actual[c.id] ?? { trips: 0, pallets: 0, tons: 0 }
    const tg = (params.share_targets ?? []).find(s => s.transport_company_id === c.id)
    const basis: ShareBasis = tg?.basis ?? 'TRIPS'
    const den = basis === 'TRIPS' ? totals.trips : basis === 'PALLETS' ? totals.pallets : totals.tons
    const num = basis === 'TRIPS' ? a.trips : basis === 'PALLETS' ? a.pallets : a.tons
    return { transport_company_id: c.id, code: c.code, name: c.name, trips: a.trips, pallets: Math.round(a.pallets * 1000) / 1000, tons: Math.round(a.tons * 1000) / 1000, pct: den > 0 ? Math.round((num / den) * 1000) / 10 : null, target_pct: tg ? Number(tg.share_pct) : null, basis }
  }).filter(s => s.trips > 0 || s.target_pct != null)
  // số chuyến theo dòng xe — "bao nhiêu xe 10 pallet, bao nhiêu cont" là câu điều vận hỏi đầu tiên khi gọi nhà xe
  const byModel = new Map<string, { key: string; sap_code: string | null; name: string; parent: string | null; trips: number; pallets: number }>()
  for (const t of trips) {
    const vm = detailOf(t).vehicle_model
    const k = vm?.id ?? '—'
    const a = byModel.get(k) ?? { key: k, sap_code: vm?.sap_code ?? null, name: vm?.name ?? 'Chưa chọn dòng xe', parent: vm?.parent_type_name ?? null, trips: 0, pallets: 0 }
    a.trips += 1; a.pallets += Number(t.pallets ?? 0)
    byModel.set(k, a)
  }
  const loads = trips.map(t => Number(t.load_pct)).filter(n => Number.isFinite(n) && n > 0)
  const pallets = trips.reduce((s, t) => s + Number(t.pallets ?? 0), 0)
  const freightTotal = trips.reduce((s, t) => s + Number(t.freight_estimated ?? 0), 0)
  const pricedPallets = trips.filter(t => t.freight_estimated != null).reduce((s, t) => s + Number(t.pallets ?? 0), 0)
  const baseline = (plan.params as { baseline?: unknown } | null)?.baseline ?? null
  return {
    by_model: [...byModel.values()].sort((a, b) => b.trips - a.trips || (a.sap_code ?? '').localeCompare(b.sap_code ?? '')).map(m => ({ ...m, pallets: Math.round(m.pallets * 10) / 10 })),
    avg_load_pct: loads.length ? Math.round((loads.reduce((s, n) => s + n, 0) / loads.length) * 10) / 10 : null,
    freight_per_pallet: pricedPallets > 0 ? Math.round(freightTotal / pricedPallets) : null,
    // 08/10: "vượt" = quá TRẦN dải tải của dòng xe cha (cờ `oversize`, 01/10) — bản cũ đếm > 100 % nên dải chỉ số báo "17 vượt tải"
    // (container 101–105 % là dung sai) trong khi Soát · hộp Xác nhận đếm 0
    overload: trips.filter(t => t.oversize).length,
    pool_ods: uniq(pool.map(o => o.od_number)).length,
    unreviewed_ods: uniq(pool.filter(o => !o.reviewed_at).map(o => o.od_number)).length,   // CHỜ ĐIỀU (07/10) — khung chờ của kế hoạch = pool_ods − số này
    pool_pallets: Math.round(pool.reduce((s, o) => s + Number(o.pallets ?? 0), 0) * 10) / 10,
    empty_trips: allTrips.filter(t => statusOf(t) !== 'DISCARDED' && !t.ods.length).length,
    locked: trips.filter(t => t.locked).length,
    baseline,
    trips: trips.length,
    ods: uniq(trips.flatMap(t => t.ods.map(o => o.od_number))).length,
    pallets: Math.round(pallets * 1000) / 1000,
    tons: Math.round(trips.reduce((s, t) => s + Number(t.tons ?? 0), 0) * 1000) / 1000,
    freight_total: freightTotal,
    unpriced: trips.filter(t => t.freight_estimated == null).length,
    underload: trips.filter(t => t.underload).length,
    oversize: trips.filter(t => t.oversize).length,
    tendered: trips.filter(t => statusOf(t) === 'TENDERED').length,
    declined: trips.filter(t => statusOf(t) === 'DECLINED').length,
    confirmed: trips.filter(t => statusOf(t) === 'CONFIRMED').length,
    // 18/10: Số xe đã chốt — tab Kế hoạch hỏi chuỗi tình trạng (GET /tms/trip-flow) để in "k/N đã xuất · j đã giao" cho ngày gần
    confirmed_group_codes: trips.filter(t => statusOf(t) === 'CONFIRMED').map(t => t.group_code),
    shares,
  }
}
/** Trạng thái kế hoạch SUY từ trạng thái các chuyến: mọi chuyến (chưa bỏ) đã vào Kế hoạch xuất ⇒ CONFIRMED · còn chuyến đã
 *  chào/đã chốt một phần ⇒ TENDERED · chưa chốt gì ⇒ DRAFT. Kế hoạch đã DISCARDED giữ nguyên. */
async function syncPlanStatus(plan: PlanRow, actor: string | null): Promise<string> {
  if (plan.status === 'DISCARDED') return plan.status
  const trips = (await fetchAllRowsParallel(() => db.from('dispatch_trip').select('id, status').eq('plan_id', plan.id).order('seq'))) as { id: string; status: string }[]
  const live = trips.filter(t => t.status !== 'DISCARDED')
  let next = live.length && live.every(t => t.status === 'CONFIRMED') ? 'CONFIRMED'
    : live.some(t => t.status !== 'DRAFT') || trips.some(t => t.status === 'DISCARDED') ? 'TENDERED' : 'DRAFT'
  // đang Sửa mà xe đã chốt bị rút hết đơn (xe biến khỏi bàn, Kế hoạch xuất + chuyến còn tới khi Lưu) ⇒ chưa phải "đã xác nhận" (16/12, R1-02)
  if (next === 'CONFIRMED') {
    const base = await editBaseOf(plan.id), ids = new Set(live.map(t => t.id))
    if (base?.trips.some(t => t.status === 'CONFIRMED' && !ids.has(t.id))) next = 'TENDERED'
  }
  if (next !== plan.status) {
    const t = now()
    const patch: Tables['dispatch_plan']['Update'] = { status: next, updated_at: t }
    if (next === 'CONFIRMED') { patch.confirmed_by = actor; patch.confirmed_at = t }
    const { error } = await db.from('dispatch_plan').update(patch).eq('id', plan.id)
    if (error) throw error
  }
  return next
}
/** Tổng kết lại + ghi vào kế hoạch — đọc bản RÚT GỌN (06/10); trả tổng kết + mốc để cửa trả "phần thay đổi" mang theo. */
async function writeSummary(plan: PlanRow) {
  const light = await readPlanLight(plan.id)
  const summary = summarizeRows(plan, light.trips, light.pool)
  const updated_at = now()
  const { error } = await db.from('dispatch_plan').update({ summary: asJson(summary), updated_at }).eq('id', plan.id)
  if (error) throw error
  return { summary, updated_at }
}

// ── POST /tms/dispatch/plan ────────────────────────────────────────────────────────────────────────────
/** Toạ độ + km cho máy ghép (02/10): ghim kho, ghim khách của các OD, km đã đo (GOONG) hoặc ước lượng cho kho→khách và khách↔khách
 *  gần nhau (≤ 80 km chim bay). Kho chưa ghim ⇒ geo.wh null ⇒ engine không gộp khác tỉnh (không đoán). Chỉ đọc DB, không gọi ngoài. */
async function engineGeo(whId: string, ods: Pick<EngineOd, 'ship_to_code'>[]): Promise<EngineGeo | undefined> {
  const codes = uniq(ods.map(o => o.ship_to_code).filter((x): x is string => !!x))
  if (!codes.length) return undefined
  const [{ data: wh }, custs] = await Promise.all([
    db.from('Warehouse').select('geo_lat, geo_lng').eq('id', whId).maybeSingle(),
    fetchAllByIdChunks(codes, c => db.from('Customer').select('ship_to_code, geo_lat, geo_lng').in('ship_to_code', c).not('geo_lat', 'is', null).order('ship_to_code')) as Promise<{ ship_to_code: string; geo_lat: number; geo_lng: number }[]>,
  ])
  const points: EngineGeo['points'] = {}
  for (const c of custs) points[c.ship_to_code] = { lat: Number(c.geo_lat), lng: Number(c.geo_lng) }
  const whPt = wh?.geo_lat != null && wh.geo_lng != null ? { lat: Number(wh.geo_lat), lng: Number(wh.geo_lng) } : null
  const km: Record<string, number> = {}
  if (whPt && custs.length) {
    const whNode = { key: whKey(whId), pt: whPt }
    const nodes = custs.map(c => ({ key: custKey(c.ship_to_code), pt: points[c.ship_to_code] }))
    const pairs = [...nodes.map(n => ({ from: whNode, to: n })), ...custPairs(nodes)]
    const ds = await distancesFor(pairs)
    const label = (k: string) => (k.startsWith('WH:') ? 'WH' : k.slice(3))
    pairs.forEach((p, i) => { km[`${label(p.from.key)}|${label(p.to.key)}`] = ds[i].km })
  }
  return { wh: whPt, points, km }
}
export async function createPlan(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zPlanBody>
    if (!whAllowed(req, b.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    const wh = await loadWarehouse(b.warehouse_id)
    if (!wh) return fail(res, 'Không tìm thấy kho', 404)
    if (!wh.sap_plant) return fail(res, 422, 'PLANT_REQUIRED', `Kho ${wh.name} chưa khai "Plant SAP" (Cài đặt WMS → Kho) — không xác định được pool OD ZSD02 của kho.`)
    const seg: Segment = b.segment ?? 'SALES'
    // 23/10 (lỗi thật, Ba Vì 02/10): "Xem đơn" nạp kèm mảng kia với `reuse` — trước chỉ nhận nháp / chờ ĐVVT nên mảng kia ĐÃ XÁC NHẬN bị lập
    // thêm một nháp thứ hai cùng ngày (tab Kế hoạch hiện "Nháp" che bản đã xác nhận, ngày thành "Đang mở"). Nay nhận cả bản đã xác nhận;
    // thêm đơn vào ngày đã xác nhận = "Sửa".
    if (b.reuse) {
      const { data: cur, error: cErr } = await db.from('dispatch_plan').select('id, status').eq('warehouse_id', wh.id).eq('plan_date', b.plan_date).eq('segment', seg).in('status', ['DRAFT', 'TENDERED', 'CONFIRMED']).order('created_at', { ascending: false }).limit(20)
      if (cErr) throw cErr
      const hit = (cur ?? []).find(p => p.status !== 'CONFIRMED') ?? cur?.[0]
      if (hit) return ok(res, { ...(await readPlan(hit.id)), reused: true })
    }
    // kế hoạch đang CHỜ ĐVVT phản hồi: OD của các xe chờ chưa nằm trong Kế hoạch xuất nên lập lại sẽ xếp trùng — xử lý xong (nhận / từ chối / bỏ xe chờ) rồi mới lập lại
    const { data: open } = await db.from('dispatch_plan').select('id, status').eq('warehouse_id', wh.id).eq('plan_date', b.plan_date).eq('segment', seg).in('status', ['TENDERED', 'CONFIRMED']).order('status', { ascending: false }).limit(1).maybeSingle()
    // 22/12: ngày đã xác nhận thì thêm đơn bằng "Sửa", không lập kế hoạch thứ hai (C95 trước đây chỉ giữ ở cờ reuse; DB gác bằng uq_dispatch_plan_live)
    if (open?.status === 'CONFIRMED') return fail(res, 409, 'PLAN_CONFIRMED_EXISTS', `Kho × ngày này (mảng ${SEGMENT_VI[seg]}) đã có kế hoạch xác nhận — bấm Xem đơn để mở lại, rồi Sửa để thêm đơn.`)
    if (open) return fail(res, 409, 'PLAN_TENDERED_EXISTS', `Kho × ngày này (mảng ${SEGMENT_VI[seg]}) đang có kế hoạch chờ ĐVVT phản hồi — ghi phản hồi (nhận / từ chối) hoặc bỏ các xe chờ trước khi lập lại.`)

    const [catCfg, condition_labels] = await Promise.all([getDispatchCategoryConfig(), loadConditionLabels()])
    // kế hoạch nháp CŨ của chính kho×ngày×mảng này sắp bị thay ⇒ OD của nó không tính là "đang nằm nháp khác"
    const { data: oldDrafts } = await db.from('dispatch_plan').select('id, created_by, updated_at').eq('warehouse_id', wh.id).eq('plan_date', b.plan_date).eq('segment', seg).eq('status', 'DRAFT')
    // MỘT nháp mỗi kho×ngày (chốt 03/10 sau khi đo: 9 người có quyền lập ở Ba Vì nhưng 30 ngày không có hai người cùng lập một ngày) —
    // lưới rẻ nhất cho ca nhiều điều vận: nháp của NGƯỜI KHÁC vừa cập nhật (≤ 15 phút) thì "Lập lại" phải xác nhận ghi đè (force),
    // không thì phần họ đang kéo thả mất không ai hay. Cùng người hoặc nháp đã yên lâu ⇒ như cũ.
    const me = req.user?.name ?? null
    const busyOther = (oldDrafts ?? []).find(d => d.created_by && d.created_by !== me && Date.now() - utcMs(d.updated_at) < 15 * 60_000)
    if (busyOther && !b.force) {
      const hm = new Date(utcMs(busyOther.updated_at)).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' })
      return fail(res, 409, 'PLAN_RECENTLY_EDITED', `Nháp ngày này do ${busyOther.created_by} lập và vừa cập nhật lúc ${hm} — Lập lại sẽ xoá phần họ đang làm (xe đã sửa tay, đơn đã hoãn). Trao đổi với họ trước, hoặc xác nhận ghi đè.`)
    }
    const { ods, meta, excluded, gaps } = await loadCandidates(wh, b.plan_date, catCfg, { skipPlanId: oldDrafts?.[0]?.id ?? null, segment: seg })
    const in_plan = excluded.filter(x => x.kind === 'IN_PLAN').map(x => ({ od_number: x.od_number, group_code: x.info ?? '' }))
    const wards = uniq(ods.map(o => o.ward_code).filter((x): x is string => !!x))
    const refs = await loadRefs(wh.id, b.plan_date, wards)
    const share_actual = await loadShareActual(wh.id, b.plan_date, refs.carriers)
    const prefix = codePrefixOf(wh.code, b.plan_date)
    const params = {
      day: b.plan_date,
      // 02/10: không còn "điểm giao tối đa" của kho — dòng xe (`max_drops`) và khách/kênh ("số khách tối đa cùng xe") tự khai, chưa khai = 1
      allow_mix_channels: b.allow_mix_channels ?? wh.dispatch_allow_mix_channels === true,
      underload_pct: b.underload_pct === undefined ? numOrNull(wh.dispatch_underload_pct) : b.underload_pct,
      code_prefix: prefix,
      start_seq: await nextSeq(prefix),
      // luật 9 (26/09): mặc định KHÔNG ghép nhiều Loại kho trên một chuyến; POSM (Loại kho "đi kèm đơn") không tính
      allow_mix_categories: b.allow_mix_categories ?? wh.dispatch_allow_mix_categories === true,
      follow_categories: catCfg.follow,
      // luật 4b: các mức Loại kho CHÍNH có khai — xe chở được ≥ 2 mức này là xe kết hợp, chỉ ưu tiên khi chuyến cần ≥ 2 mức
      combo_conditions: uniq([...catCfg.condByCat.entries()].filter(([c]) => !catCfg.follow.includes(c)).map(([, v]) => v)).sort(),
      // luật 11 (27/09): số dòng xe tối đa trên một thẻ — form Kho, nhóm "XUẤT — Điều vận" (1 = một xe như trước)
      max_vehicles: Math.min(5, Math.max(1, Number(wh.dispatch_max_vehicles_per_trip) || 1)),
      // dải tải theo dòng xe cha (01/10): gửi lên = dùng + nhớ cho kho; không gửi = lần chọn gần nhất của kho
      load_bands: b.load_bands !== undefined ? loadBandsOf(b.load_bands) : loadBandsOf(wh.dispatch_load_bands),
      load_bypass: b.load_bypass === true,
    }
    if (b.load_bands !== undefined) await rememberLoadBands(wh.id, params.load_bands)
    // XEM ĐƠN LÀ BƯỚC BẮT BUỘC (user chốt 27/09 tối: "bước đầu tiên trên bàn làm việc là xem tất cả các đơn open chưa có trong
    // ghép xe — xác nhận xong mới tới điều xe"). Máy chạy ở đây CHỈ để biết OD nào không lên xe được (trả về · không đo được tải…);
    // mọi OD còn lại vào khung chờ CHƯA XEM, không xe nào được dựng. Ghép = reoptimize sau khi người xác nhận đơn.
    // 07/10 (user: "đơn không tick ở lại Chờ điều"): dòng khung chờ CHƯA có mốc reviewed_at = CHỜ ĐIỀU — chưa thuộc kế hoạch; chỉ đơn
    // người tick rồi "Tạo kế hoạch" (reoptimize `ids`) mới vào kế hoạch. Ranh giới là mốc đó, không thêm cột.
    const result = runDispatch({ ods, ...refs, share_actual, condition_labels, params, geo: await engineGeo(wh.id, ods) })
    // OD thiếu KHAI BÁO dòng xe (khách/kênh chưa khai — 28/09) vẫn vào khung chờ: khai xong bấm Ghép là máy xếp được; để vào
    // "không lên xe" thì OD kẹt ở đó tới khi lập lại cả kế hoạch
    const unplannedReal = result.unplanned.filter(u => !u.code)   // có `code` = OD ở lại khung chờ (chưa khai xe · chỉ POSM chờ đơn chính)
    const unplannedSet = new Set(unplannedReal.map(u => u.od_number))

    // MỘT bản nháp mỗi kho×ngày×MẢNG: nháp cũ (kể cả người đã sửa) bị thay — người bấm "Lập kế hoạch" là chủ ý chạy lại
    // SAP-11 (14/12, rà Gemini): xoá ĐÚNG các nháp đã đọc ở trên, không xoá "mọi nháp của ngày" — hai lượt lập cùng lúc thì lượt sau
    // từng xoá nháp lượt trước vừa ghi (cả hai nhận 201, một bản đã mất). Nay lượt sau vấp chỉ mục một-nháp-mỗi-ngày ⇒ 409 rõ ràng.
    const oldIds = (oldDrafts ?? []).map(d => (d as { id: string }).id)
    if (oldIds.length) {
      // 22/12 (gói 90): nháp có xe ĐÃ CHỐT đang mở khoá sửa ⇒ Kế hoạch xuất + chuyến của xe đó còn sống; xoá nháp là bỏ rơi chúng (và mất bản để Khôi phục)
      const { data: held, error: hErr } = await db.from('dispatch_trip').select('group_code').in('plan_id', oldIds).not('confirmed_at', 'is', null).neq('status', 'DISCARDED').limit(20)
      if (hErr) throw hErr
      const { data: base, error: bErr } = await db.from('dispatch_plan_edit').select('plan_id, base').in('plan_id', oldIds)
      if (bErr) throw bErr
      const saved = uniq([...(held ?? []).map(x => x.group_code), ...(base ?? []).flatMap(x => ((x.base as unknown as EditBase | null)?.trips ?? []).filter(tr => tr.confirmed_at != null).map(tr => tr.group_code))])
      if (saved.length) return fail(res, 409, 'PLAN_EDITING_SAVED', `Kế hoạch ngày này đang sửa xe đã vào Kế hoạch xuất (${saved.slice(0, 5).join(', ')}) — bấm Lưu hoặc Khôi phục trước rồi mới lập lại.`)
      // chỉ xoá nháp KHÔNG ai đang ghi (thuê kế hoạch): lập lại giữa lúc người khác Xác nhận / ghép thì nhường
      const { data: gone, error: delErr } = await db.from('dispatch_plan').delete().in('id', oldIds).eq('status', 'DRAFT').or(`busy_until.is.null,busy_until.lt."${now()}"`).select('id')
      if (delErr) throw delErr
      if ((gone ?? []).length !== oldIds.length) return fail(res, 409, 'PLAN_BUSY', 'Kế hoạch ngày này đang được người khác cập nhật (ghép / xác nhận) — đợi vài giây rồi tải lại.')
    }
    const t = now()
    const planId = randomUUID()
    const { error: pErr } = await db.from('dispatch_plan').insert({
      id: planId, warehouse_id: wh.id, plan_date: b.plan_date, segment: seg, status: 'DRAFT', engine_version: ENGINE_VERSION,
      params: asJson({
        ...params, pool_ods: ods.length, in_plan: in_plan.length, share_base: share_actual, share_targets: refs.share_targets, carriers: refs.carriers, wh_code: wh.code,
        excluded, config_gaps: { ...gaps, no_drops: dropGaps(ods, refs.models) },
        // mốc "máy lập" để dải chỉ số nói người sửa đã làm tốt hơn hay tệ hơn đề xuất — đặt ở lần ghép đầu (sau bước Xem đơn)
        baseline: null,
      }),
      summary: asJson({}), unplanned: asJson(unplannedReal),
      created_by: req.user?.name ?? null, updated_at: t,
    })
    if ((pErr as { code?: string } | null)?.code === '23505')
      return fail(res, 409, 'PLAN_BUSY', 'Kế hoạch ngày này vừa được lập ở một lượt khác (bấm hai lần hoặc người khác cùng lập) — tải lại để xem bản mới nhất.')
    if (pErr) throw pErr
    await insertOdRows(ods.filter(o => !unplannedSet.has(o.od_number)).map(o => odRow(planId, null, wholeOd(o), meta.get(o.od_number), t, null)))
    const full = await readPlan(planId)
    if (full) await writeSummary(full as PlanRow)
    if (full) await logPlanEvent(full as PlanRow, actorOf(req), 'DISPATCH_PLAN_CREATED', `lập${b.force ? ' (ghi đè nháp người khác đang làm)' : ''}${(oldDrafts ?? []).length ? ' · thay nháp cũ' : ''} · ${ods.length} đơn vào Chờ điều`)
    return ok(res, { ...(await readPlan(planId)), in_plan }, 201)
  } catch (e) { return failAny(res, e) }
}

// ── GET /tms/dispatch/plans · GET /tms/dispatch/plans/:id ──────────────────────────────────────────────
export async function listPlans(req: Request, res: Response) {
  try {
    const q = req.query as z.infer<typeof zListQuery>
    let query = db.from('dispatch_plan').select('id, warehouse_id, plan_date, segment, status, summary, engine_version, created_by, confirmed_by, confirmed_at, created_at, updated_at').order('plan_date', { ascending: false }).order('created_at', { ascending: false }).limit(200)
    if (q.warehouse_id) {
      if (!whAllowed(req, q.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
      query = query.eq('warehouse_id', q.warehouse_id)
    } else {
      const s = scopeWhIds(req)
      if (s !== null) { if (!s.length) return ok(res, { items: [] }); query = query.in('warehouse_id', s.slice(0, 300)) }
    }
    if (q.date_from) query = query.gte('plan_date', q.date_from)
    if (q.date_to) query = query.lte('plan_date', q.date_to)
    if (q.status === 'OPEN') query = query.in('status', ['DRAFT', 'TENDERED'])
    else if (q.status) query = query.eq('status', q.status)
    const { data, error } = await query
    if (error) return fail(res, error)
    const whIds = uniq((data ?? []).map(p => p.warehouse_id))
    const whs = whIds.length ? (await db.from('Warehouse').select('id, code, name').in('id', whIds.slice(0, 300))).data ?? [] : []
    const whBy = new Map(whs.map(w => [w.id, w]))
    return ok(res, { items: (data ?? []).map(p => ({ ...p, warehouse: whBy.get(p.warehouse_id) ?? null })) })
  } catch (e) { return failAny(res, e) }
}
// GET /tms/dispatch/plans/:id/geo — toạ độ khách của kế hoạch cho tab Bản đồ (01/10): CHỈ đọc Customer.geo_* (của mình),
// không gọi dịch vụ ngoài — nhà cung cấp định vị sập giữa ngày thì bàn vẫn vẽ. Khách chưa có toạ độ trả về với lat/lng null
// để màn hình liệt kê "chưa định vị" thay vì im lặng thiếu ghim.
type PlanGeoCust = { ship_to_code: string; name: string; geo_lat: number | null; geo_lng: number | null; geo_source: string | null; geo_accuracy_m: number | null }
async function planGeoInput(planId: string) {
  const full = await readPlan(planId)
  if (!full) return null
  const codes = uniq([...full.trips.flatMap(t => t.ods), ...full.pool].map(o => o.ship_to_code).filter((x): x is string => !!x))
  const customers = codes.length ? (await fetchAllByIdChunks(codes, c => db.from('Customer')
    .select('ship_to_code, name, geo_lat, geo_lng, geo_source, geo_accuracy_m').in('ship_to_code', c).order('ship_to_code'))) as PlanGeoCust[] : []
  const { data: wh } = await db.from('Warehouse').select('id, code, name, geo_lat, geo_lng, geo_source').eq('id', full.warehouse_id).maybeSingle()
  const whNode = wh?.geo_lat != null && wh.geo_lng != null ? { key: whKey(wh.id), pt: { lat: Number(wh.geo_lat), lng: Number(wh.geo_lng) } } : null
  const nodes = customers.filter(c => c.geo_lat != null && c.geo_lng != null).map(c => ({ key: custKey(c.ship_to_code), pt: { lat: Number(c.geo_lat), lng: Number(c.geo_lng) } }))
  return { full, customers, wh, whNode, nodes }
}
// Cặp khách ↔ khách đáng đo: cùng kế hoạch VÀ đường chim bay dưới ngưỡng (hai khách cách nhau 400 km không bao giờ chung xe,
// đo là đốt lượt). Ba Vì 179 khách: đủ cặp là 32.000, dưới 80 km còn vài nghìn.
const PAIR_MAX_KM = 80
function custPairs(nodes: { key: string; pt: { lat: number; lng: number } }[]) {
  const out: { from: typeof nodes[number]; to: typeof nodes[number] }[] = []
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++)
    if (haversineKm(nodes[i].pt, nodes[j].pt) <= PAIR_MAX_KM) out.push({ from: nodes[i], to: nodes[j] })
  return out
}
// GET /tms/dispatch/plans/:id/geo — toạ độ kho + khách của kế hoạch cho tab Bản đồ (01/10; 02/10 thêm kho + km từ kho): CHỈ đọc
// DB của mình, không gọi dịch vụ ngoài lúc xem. Khách chưa có toạ độ trả về với lat/lng null để màn hình liệt kê "chưa định vị".
// km từ kho: số đo GOONG nếu đã đo, chưa thì ước lượng chim bay × 1,3 (nguồn HAVERSINE) — màn hình phải nói "ước lượng".
export async function getPlanGeo(req: Request, res: Response) {
  try {
    const g = await planGeoInput(String(req.params.id))
    if (!g) return fail(res, 'Không tìm thấy kế hoạch', 404)
    if (!whAllowed(req, g.full.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    const kmBy = new Map<string, { km: number; minutes: number | null; source: string }>()
    if (g.whNode && g.nodes.length) {
      const ds = await distancesFor(g.nodes.map(n => ({ from: g.whNode!, to: n })))
      g.nodes.forEach((n, i) => kmBy.set(n.key, ds[i]))
    }
    const pairs = g.whNode ? custPairs(g.nodes) : []
    const pending = g.whNode ? (await unmeasured([...g.nodes.map(n => ({ from: g.whNode!, to: n })), ...pairs])).length : 0
    return ok(res, {
      warehouse: g.wh ? { id: g.wh.id, code: g.wh.code, name: g.wh.name, geo_lat: g.wh.geo_lat, geo_lng: g.wh.geo_lng, geo_source: g.wh.geo_source } : null,
      customers: g.customers.map(c => ({ ...c, from_wh: kmBy.get(custKey(c.ship_to_code)) ?? null })),
      measure: { pending, provider: await geoProviderStatus() },
    })
  } catch (e) { return failAny(res, e) }
}
// GET /tms/dispatch/customers-map?warehouse_id=&days=30 — cách xem "THEO KHÁCH HÀNG" của tab Bản đồ (02/10, user: "ghim là vị trí
// của khách, icon theo kênh, số = hạng pallet quy đổi đã xuất trong kênh, để thấy top khách ở đâu"). Một RPC trả dòng đã xếp hạng
// (pallet SAP theo ngày giao, dòng chảy lên xe được, plant của kho) — không kéo ZSD02 về cộng.
export const zCustomersMapQuery = z.object({ warehouse_id: zId, days: z.coerce.number().int().refine(n => [7, 30, 90, 180].includes(n), 'days ∈ 7|30|90|180').default(30) })
export interface CustomerRankRow {
  ship_to_code: string; name: string | null; channel: string | null; is_active: boolean | null
  geo_lat: number | null; geo_lng: number | null; geo_source: string | null; region_name: string | null; ward_code: string | null
  pallets: number; tons: number; ods: number; last_date: string | null; rank_in_channel: number; rank_all: number
}
export async function getCustomersMap(req: Request, res: Response) {
  try {
    const { warehouse_id, days } = req.query as unknown as z.infer<typeof zCustomersMapQuery>
    if (!whAllowed(req, warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    const wh = await loadWarehouse(warehouse_id)
    if (!wh) return fail(res, 'Không tìm thấy kho', 404)
    if (!wh.sap_plant) return ok(res, { warehouse: { id: wh.id, name: wh.name, sap_plant: null }, from: null, to: null, days, rows: [] })
    const vnDay = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
    const to = vnDay(Date.now()), from = vnDay(Date.now() - (days - 1) * 86_400_000)
    // bộ sinh kiểu đã đọc đúng tên tham số hàm SQL từ 09/10 (gen-db-types ::text[]) — không còn ép kiểu
    const { data, error } = await db.rpc('dispatch_customer_rank', { p_plant: wh.sap_plant, p_from: from, p_to: to })
    if (error) return fail(res, error)
    return ok(res, { warehouse: { id: wh.id, name: wh.name, sap_plant: wh.sap_plant }, from, to, days, rows: (data ?? []) as unknown as CustomerRankRow[] })
  } catch (e) { return failAny(res, e) }
}
// POST /tms/dispatch/plans/:id/geo/measure — đo km đường bộ (Goong, xe tải) cho kho → khách và khách ↔ khách gần nhau của kế hoạch,
// ghi sổ geo_distance. Mỗi lượt tối đa 200 lời gọi (~45 s, dưới trần hàm) — trả `pending` để bấm tiếp. 422 khi chưa có máy đo.
export const zMeasureBody = z.object({ max_calls: z.number().int().min(1).max(200).optional() })
export async function measurePlanGeo(req: Request, res: Response) {
  try {
    const g = await planGeoInput(String(req.params.id))
    if (!g) return fail(res, 'Không tìm thấy kế hoạch', 404)
    if (!whAllowed(req, g.full.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    // việc người sửa được NGAY trong app (ghim kho) nói trước, việc cần IT (khoá nhà cung cấp) nói sau
    if (!g.whNode) return fail(res, 422, 'WAREHOUSE_NOT_LOCATED', `${g.wh?.name ?? 'Kho xuất'} chưa có toạ độ — chấm ghim kho ở Cài đặt WMS → Kho trước.`)
    const st = await geoProviderStatus()
    if (!st.matrix) return fail(res, 422, 'GEO_NOT_CONFIGURED', st.matrix_reason ?? 'Chưa cấu hình máy đo km')
    const todo = await unmeasured([...g.nodes.map(n => ({ from: g.whNode!, to: n })), ...custPairs(g.nodes)])
    // max_calls: trần lượt gọi nhà cung cấp cho MỘT lần bấm (mặc định 200). Gói QA 61 [12h] chấm ghim kho GIẢ rồi bấm Đo km mỗi lượt CI ⇒
    // trước đây mỗi lượt kiểm đốt vài chục lượt Goong đo cặp không bao giờ dùng (user hỏi phí 02/10) — QA truyền 1.
    const r = await measurePairs(todo, { maxCalls: (req.body as z.infer<typeof zMeasureBody>).max_calls ?? 200 })
    const pending = (await unmeasured([...g.nodes.map(n => ({ from: g.whNode!, to: n })), ...custPairs(g.nodes)])).length
    return ok(res, { ...r, pending, located: g.nodes.length, unlocated: g.customers.length - g.nodes.length })
  } catch (e) {
    if (e instanceof GeoNotConfigured) return fail(res, 422, 'GEO_NOT_CONFIGURED', e.message)
    return failAny(res, e)
  }
}
export async function getPlan(req: Request, res: Response) {
  try {
    // DẤU PHIÊN BẢN chụp TRƯỚC khi đọc nội dung (13/10, đo realtime hai phiên): một cửa ghi dài (Mở lại = RPC xe về nháp → dội chuyến →
    // trạng thái kế hoạch) đang chạy giữa chừng thì bàn kia đọc được xe ĐÃ về nháp nhưng kế hoạch CHƯA đổi trạng thái; dấu chụp SAU
    // (bản cũ) lại mang mốc ghi cuối ⇒ mọi lượt hỏi dấu về sau đều "trùng", bàn đứng ở "Đã xác nhận" không nút Xác nhận tới lượt
    // /sync 120 s. Dấu chụp trước thì chỉ có thể CŨ hơn nội dung — lượt hỏi dấu kế tiếp thấy khác và tải lại.
    const st = await planStamp(String(req.params.id))
    const full = await readPlan(String(req.params.id))
    if (!full) return fail(res, 'Không tìm thấy kế hoạch', 404)
    if (!whAllowed(req, full.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    const [wh, hidden, edit] = await Promise.all([
      db.from('Warehouse').select('id, code, name').eq('id', full.warehouse_id).maybeSingle().then(r => r.data ?? null),
      // "Không liên quan" của CHÍNH người đang xem (03/10 tối) — người khác không thấy dấu này
      db.from('dispatch_od_hidden').select('od_number').eq('plan_id', full.id).eq('user_id', userKey(req)).limit(1000).then(r => { if (r.error) throw r.error; return uniq((r.data ?? []).map(x => x.od_number)) }),
      // 23/10: có bản đã lưu đang chờ (đang Sửa) ⇒ bàn hiện Lưu + Khôi phục; kèm CHỮ KÝ bản chụp (id · trạng thái xe + cặp đơn–xe, không
      // kéo `detail`) để bàn tự biết đã có thay đổi chưa — khoá công tắc Xem | Sửa
      editSigOf(full.id),
    ])
    return ok(res, { ...full, warehouse: wh, hidden, edit, stamp: st?.stamp ?? null })
  } catch (e) { return failAny(res, e) }
}
/** GET /plans/:id/stamp — dấu phiên bản (06/10): bàn nhận tín hiệu realtime của xe / dòng OD thì hỏi dấu trước, trùng thì không tải lại
 *  cả kế hoạch (tiếng vọng của chính mình · tín hiệu của kế hoạch khác). Một lần gọi RPC, gác phạm vi kho theo kho của kế hoạch. */
export async function getPlanStamp(req: Request, res: Response) {
  try {
    const st = await planStamp(String(req.params.id))
    if (!st) return fail(res, 'Không tìm thấy kế hoạch', 404)
    if (!whAllowed(req, st.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    return ok(res, { stamp: st.stamp })
  } catch (e) { return failAny(res, e) }
}
/** GET /inputs-stamp?warehouse_id= — dấu ĐẦU VÀO của bàn điều vận một kho (06/10, migration 20261006c): ZSD02 của plant · Kế hoạch
 *  xuất · sổ dấu tay · phả hệ DO. Tín hiệu realtime của các bảng đó không mang kho ⇒ trước đây ghi ở kho nào cũng làm mọi bàn tải lại
 *  Xem đơn / sync / dấu tay / hàng chờ (đo: gói 61 ở kho QA61 ⇒ bàn Ba Vì tải lại review 36 lần / 10 phút). Bàn hỏi dấu này trước. */
export const zInputsStampQuery = z.object({ warehouse_id: zId })
export async function getInputsStamp(req: Request, res: Response) {
  try {
    const { warehouse_id } = req.query as z.infer<typeof zInputsStampQuery>
    if (!whAllowed(req, warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    const { data, error } = await db.rpc('dispatch_inputs_stamp', { p_warehouse_id: warehouse_id })
    if (error) return failAny(res, error)
    if (!data) return fail(res, 'Không tìm thấy kho', 404)
    return ok(res, { stamp: String(data) })
  } catch (e) { return failAny(res, e) }
}
/** Khoá người dùng cho dấu theo-người (id tài khoản; không có thì tên). */
const userKey = (req: Request) => String(req.user?.sub ?? req.user?.name ?? '')

// ── Sửa nháp: tính lại MỘT chuyến theo dòng xe/ĐVVT đang chọn (cùng `priceFor` của engine) ────────────
type TripErr = { err: [string, number, string?] }
const sendErr = (res: Response, e: TripErr) => (e.err[2] ? fail(res, e.err[1], e.err[2], e.err[0]) : fail(res, e.err[0], e.err[1]))
const TRIP_STATUS_VI: Record<TripStatus, string> = { DRAFT: 'nháp', TENDERED: 'đang chờ ĐVVT phản hồi', DECLINED: 'ĐVVT đã từ chối', CONFIRMED: 'đã vào Kế hoạch xuất', DISCARDED: 'đã bỏ' }

/** Chuyến + kế hoạch của nó, gác phạm vi kho. `editable` = kế hoạch còn mở (DRAFT/TENDERED) và chuyến DRAFT/DECLINED. */
async function loadTrip(req: Request, tripId: string, opts: { editable?: boolean; allow?: TripStatus[]; planAllow?: string[] } = {}): Promise<{ plan: PlanRow; trip: TripRow & { ods: TripOdRow[] } } | TripErr> {
  const { data: trip, error } = await db.from('dispatch_trip').select('*').eq('id', tripId).maybeSingle()
  if (error) throw error
  if (!trip) return { err: ['Không tìm thấy chuyến nháp', 404] }
  const { data: plan } = await db.from('dispatch_plan').select('*').eq('id', trip.plan_id).maybeSingle()
  if (!plan) return { err: ['Không tìm thấy kế hoạch', 404] }
  if (!whAllowed(req, plan.warehouse_id)) return { err: ['Kho này ngoài phạm vi được giao', 403] }
  if (!(opts.planAllow ?? OPEN_PLAN).includes(plan.status)) return { err: ['Kế hoạch đã xác nhận / đã bỏ — không sửa được bản nháp', 409, 'PLAN_NOT_DRAFT'] }
  const st = statusOf(trip as TripRow)
  const allow = opts.allow ?? (opts.editable ? EDITABLE_TRIP : null)
  if (allow && !allow.includes(st)) return { err: [`Xe ${trip.group_code} ${TRIP_STATUS_VI[st]} — không sửa được ở bước này`, 409, 'TRIP_NOT_EDITABLE'] }
  const ods = (await db.from('dispatch_trip_od').select('*').eq('trip_id', trip.id).order('od_number')).data ?? []
  return { plan: plan as PlanRow, trip: { ...(trip as TripRow), ods: ods as TripOdRow[] } }
}
const loadDraftTrip = (req: Request, tripId: string) => loadTrip(req, tripId, { editable: true })

/** Cấu hình Loại kho cho một kế hoạch ĐANG MỞ: danh sách "đi kèm đơn" lấy từ BẢN CHỤP của kế hoạch (`params.follow_categories`),
 *  cùng nguồn với máy ghép (`engineParams`). 01/10: Tối ưu lại đọc cờ SỐNG để nạp OD (dòng xe được vào, Loại kho chính) còn máy ghép đọc
 *  bản chụp ⇒ gói QA 61 tạm bật "đi kèm" cho FG01 trên staging 35 s, lượt Tối ưu lại của người dùng rơi đúng cửa sổ đó: Blue Star khai
 *  Xe 4/6 pallet riêng mà OD chụp danh sách của kênh (16/17) — hai cửa cùng một kế hoạch khác luật. Đổi cờ ⇒ "Lập lại" mới áp. */
async function planCatCfg(plan: PlanRow): Promise<CatCfg> {
  const cfg = await getDispatchCategoryConfig()
  return { ...cfg, follow: engineParams(plan).follow_categories ?? cfg.follow }
}
function engineParams(plan: PlanRow): EngineInput['params'] {
  const params = (plan.params ?? {}) as { max_drops?: number; allow_mix_channels?: boolean; underload_pct?: number | null; code_prefix?: string; start_seq?: number; allow_mix_categories?: boolean; follow_categories?: string[]; combo_conditions?: string[]; max_vehicles?: number; load_bands?: unknown; load_bypass?: boolean }
  // kế hoạch lập trước 26/09 không có `allow_mix_categories` ⇒ undefined = cho trộn loại như lúc nó được lập;
  // lập trước 27/09 không có `max_vehicles` ⇒ một xe / thẻ như lúc nó được lập; `pallet_max_stops` của kế hoạch cũ bỏ qua (29/09)
  return { day: plan.plan_date, allow_mix_channels: params.allow_mix_channels ?? false, underload_pct: params.underload_pct ?? null, code_prefix: params.code_prefix ?? '', start_seq: params.start_seq ?? 1,
    allow_mix_categories: params.allow_mix_categories, follow_categories: params.follow_categories ?? [], combo_conditions: params.combo_conditions ?? [], max_vehicles: params.max_vehicles ?? 1,
    load_bands: loadBandsOf(params.load_bands), load_bypass: params.load_bypass === true }
}
/** VẾT MỨC KẾ HOẠCH (19/10, user hỏi "lịch sử với xoá chuyến, xoá kế hoạch thì sao"): lập · xác nhận · mở lại · bỏ / huỷ ghi lên
 *  `outbound_events` với group_code = TIỀN TỐ Số xe của kho×ngày KHÔNG có STT (vd `20000016_X_191026`). Cửa "Lịch sử ngày" ở tab Kế hoạch
 *  đọc mọi vết `tiền tố%` ⇒ gom cả vết của từng Số xe — KỂ CẢ xe đã bỏ / đã xoá (popup tình trạng xe chỉ mở được khi xe còn trên bàn),
 *  cả hai mảng Bán hàng / Trung chuyển (cùng tiền tố). Vết mức xe bị bỏ / xoá: `PLAN_TRIP_DISCARDED` / `PLAN_TRIP_DELETED` ở từng cửa. */
const planCode = (plan: PlanRow) => engineParams(plan).code_prefix.replace(/_$/, '')
const planLabel = (plan: PlanRow) => `Kế hoạch ${SEGMENT_VI[(plan.segment ?? 'SALES') as Segment]} ${dmyOf(plan.plan_date)}`
async function logPlanEvent(plan: PlanRow, actor: string | null, event_type: string, detail: string) {
  const code = planCode(plan)
  if (!code) return
  await logOutboundEvents([{ group_code: code, event_type, source: 'PLAN', actor, detail: `${planLabel(plan)} — ${detail}` }])
}
type RuleTrip = { vehicle_model_id: string | null; extra_vehicle_model_ids?: string[] | null; allow_mix_categories?: boolean | null; allow_extra_drops?: boolean | null }
/** LUẬT GHÉP XE cho xe đích SAU một thao tác tay (14/10, user: "làm sai rule cần hiện popup và ngăn chặn — không chỉ số khách") —
 *  nạp dòng xe của kho (+ dải tải của kế hoạch) và nhãn điều kiện bảo quản rồi hỏi `manualRuleBlocks`. MỌI cửa làm tay + cửa Xác nhận đi
 *  qua đây — không cửa nào tự kiểm lẻ một luật (C80: cửa kéo tay từng khác luật máy). Kênh khách đọc BẢN CHỤP trên dòng OD (15/10 — trước
 *  đó tra sống `Customer.channel`, đổi kênh sau khi lập là Xác nhận chặn xe máy vừa xếp đúng). `whole` = cửa Xác nhận (hỏi cả xe). */
async function ruleBlocksFor(plan: PlanRow, trip: RuleTrip, staying: TripOdRow[], moving: TripOdRow[], opts: { modelOnly?: boolean; whole?: boolean; models?: EngineModel[]; condLabels?: Record<string, string> } = {}): Promise<RuleBlock[]> {
  const P = engineParams(plan)
  const [models, condLabels] = await Promise.all([opts.models ?? loadModels(plan.warehouse_id), opts.condLabels ?? loadConditionLabels()])
  const banded = withLoadBands(models, P)
  const main = trip.vehicle_model_id ? banded.find(m => m.id === trip.vehicle_model_id) ?? null : null
  const fleet = main ? [main, ...(trip.extra_vehicle_model_ids ?? []).map(id => banded.find(m => m.id === id)).filter((m): m is EngineModel => !!m)] : []
  return manualRuleBlocks(fleet, staying, moving, {
    allowMixCategories: trip.allow_mix_categories ?? P.allow_mix_categories, allowMixChannels: P.allow_mix_channels, follow: P.follow_categories ?? [],
    condLabel: c => condLabels[c] ?? c, maxVehicles: P.max_vehicles, modelOnly: opts.modelOnly, whole: opts.whole,
    posmFollows: P.allow_mix_categories === false,
    allowExtraDrops: trip.allow_extra_drops === true,   // 16/10: công tắc "Cho vượt số khách" của xe
  })
}
/** 409 với mã của luật ưu tiên nhất; nhiều luật thì liệt kê từng dòng (FE hiện HỘP THOẠI, không toast). */
const ruleFail = (res: Response, prefix: string, blocks: RuleBlock[]) =>
  fail(res, 409, blocks[0].code, blocks.length === 1 ? `${prefix}${blocks[0].message}` : `${prefix}\n${blocks.map(b => `• ${b.message}`).join('\n')}`)
/** Tính lại MỘT chuyến theo dòng xe/ĐVVT đang chọn và các OD ĐANG nằm trên xe — KHÔNG ghi (bàn ghép xe dùng để xem trước khi thả). */
function computeTripPatch(plan: PlanRow, trip: TripRow & { ods: TripOdRow[] }, modelId: string | null, carrierId: string | null, refs: Refs, whUnderloadPct: number | null, condLabels: Record<string, string> = {}) {
  const params = engineParams(plan)
  const ctx = buildCtx({ ods: [], ...refs, share_actual: {}, params })
  // dải tải theo cha của KẾ HOẠCH (01/10) đi vào bản sao dòng xe — % tải, Non tải, "vượt" của xe sửa tay đọc cùng dải máy ghép
  const banded = withLoadBands(refs.models, params)
  const model = modelId ? banded.find(m => m.id === modelId) ?? null : null
  const carrier = carrierId ? refs.carriers.find(c => c.id === carrierId) ?? null : null
  const lines = trip.ods.map(o => ({ material_code: '', qty_base: 0, pallets: o.pallets == null ? null : Number(o.pallets), kg: o.tons == null ? null : Number(o.tons) * 1000, category: null, condition: null }))
  const sum = trip.ods.length ? sumLines(lines) : { pallets: 0, tons: 0 }
  const wards = uniq(trip.ods.map(o => o.ward_code).filter((x): x is string => !!x))
  const stops = trip.ods.length ? Math.max(uniq(trip.ods.map(o => o.ship_to_code ?? o.od_number)).length, 1) : 0
  const prev = detailOf(trip)
  // Điều kiện bảo quản + cửa đặt lịch SUY TỪ OD đang trên xe (dòng mới mang sẵn) — chuyển OD mà hai thứ này đứng yên là
  // hàng lạnh lên xe thường không ai báo. Dòng cũ (kế hoạch lập trước 25/09) không có thì giữ bản chụp lúc máy lập.
  const fromOds = trip.ods.length > 0 && trip.ods.every(o => o.cat_load != null)
  const conds = fromOds ? uniq(trip.ods.flatMap(o => o.conditions ?? [])).sort() : (prev.conditions ?? []).filter(Boolean)
  const catLoads = trip.ods.map(o => (o.cat_load ?? {}) as Record<string, number>)
  const categories = fromOds ? uniq(catLoads.flatMap(m => Object.keys(m))).sort() : prev.categories
  const booking = fromOds ? bookingFromCatLoads(catLoads) : prev.booking_category
  const warnings: string[] = []
  // Luật 11: thẻ nhiều xe — dòng xe chính + các xe phụ (`extra_vehicle_model_ids`); dòng xe phụ đã ngừng dùng thì bỏ ra
  const extras = model ? (trip.extra_vehicle_model_ids ?? []).map(id => banded.find(m => m.id === id)).filter((m): m is EngineModel => !!m) : []
  const fleet = model ? [model, ...extras] : []
  const loadModel = fleet.length > 1 ? comboModel(fleet) : model
  let freight: TripFreight
  let vehicles: TripVehicle[] = model ? [{ model, pallets: sum.pallets, tons: sum.tons, freight: null }] : []
  if (!trip.ods.length) freight = { total: null, base: null, billed_pallets: null, unit: null, tariff_id: null, ward: null, surcharges: [], reason: 'Xe trống' }
  else if (!model) freight = { total: null, base: null, billed_pallets: null, unit: null, tariff_id: null, ward: null, surcharges: [], reason: 'Chưa chọn dòng xe con' }
  else if (!carrier) {
    freight = { total: null, base: null, billed_pallets: null, unit: model.tariff_unit, tariff_id: null, ward: null, surcharges: [], reason: 'Chưa chọn ĐVVT' }
    if (fleet.length > 1) { const sh = splitLoad(fleet, sum.pallets, sum.tons); vehicles = fleet.map((m, i) => ({ model: m, pallets: sh?.[i].pallets ?? null, tons: sh?.[i].tons ?? null, freight: null })) }
  } else { const pc = priceCombo(ctx, fleet, carrier.id, wards, stops, sum.pallets, sum.tons); freight = pc.freight; vehicles = pc.parts }
  const load = tripLoad(loadModel, sum.pallets, sum.tons, whUnderloadPct ?? params.underload_pct ?? null)
  const maxPct = load.max_pct ?? 100
  // Hàm này chỉ TÍNH + ghi cảnh báo. Chặn sai luật nằm ở cửa thao tác (`ruleBlocksFor`, 14/10 — user: "làm sai rule cần popup và ngăn
  // chặn"; thay chốt 25/09 "vượt tải cho thả, đánh dấu đỏ") và cửa Xác nhận (`tripGuards`); xe vượt từ trước vẫn mang cảnh báo này.
  // 01/10: "vượt" = quá TRẦN DẢI TẢI của dòng xe cha (vd 105 %), không phải quá 100 % — trong dải là máy được xếp, người cũng vậy.
  if (model && load.pct != null && load.pct > maxPct) warnings.push(fleet.length > 1 ? `Vượt sức chứa ${fleet.length} xe cộng lại (${load.pct}% > trần ${maxPct}%) — thêm xe hoặc tách OD` : `Vượt sức chứa dòng xe ${model.name} (${load.pct}% > trần ${maxPct}%)`)
  if (fleet.length > 1 && uniq(fleet.map(basisOf)).length > 1)
    warnings.push('Các xe trên thẻ đo sức chứa khác nhau (pallet / tấn) — % tải chỉ tính gần đúng')
  // Xe không có dòng xe mà IM LẶNG là lỗi đã gặp (Ba Vì 25/09: 2 xe kéo tay "chưa chọn dòng xe" không một cảnh báo nào)
  if (!model && trip.ods.length) warnings.push(`Chưa có dòng xe (xe đang chở ${sum.pallets ?? '?'} pallet / ${sum.tons ?? '?'} tấn) — bấm vào xe để chọn dòng xe, hoặc tách bớt OD`)
  // 02/10: trần = nhỏ nhất trong (dòng xe `max_drops` · khách/kênh khắt khe nhất trên xe); CHƯA KHAI = 1 (không còn số của kho)
  const maxDrops = Math.min(model ? modelDrops(model) : Infinity, odStopsCap(trip.ods))
  // 16/10: xe bật "Cho vượt số khách" ⇒ không phải sai luật (người cho phép có chủ đích) — bàn in nhãn "vượt khách" thay câu đỏ
  if (trip.ods.length && Number.isFinite(maxDrops) && stops > maxDrops && trip.allow_extra_drops !== true) warnings.push(`Vượt số khách cùng xe (${stops} > ${maxDrops})`)
  // Thẻ nhiều xe: MỖI xe phải qua đủ luật như xe chính — hỏi từng xe, câu cảnh báo nêu đúng tên xe
  for (const m of uniq(fleet)) {
    // Người tự chọn dòng xe thì KHÔNG chặn (đây là bản nháp, người quyết) — nhưng phải nói ra khi xe không phục vụ đủ
    // điều kiện bảo quản của hàng trên xe, kẻo hàng lạnh lên xe thường mà màn hình im lặng.
    if (conds.length && !servesConditions(m, conds))
      warnings.push(`Dòng xe ${m.name} không phục vụ điều kiện bảo quản ${conds.map(c => condLabels[c] ?? c).join(' + ')}`)
    // Luật 10: khách chỉ được vào danh sách dòng xe đã khai — người tự chọn / kéo OD lên xe khác thì không chặn nhưng nói rõ khách nào
    // (khách chưa khai = danh sách rỗng, câu riêng ở dưới vòng lặp)
    // OD CHỈ hàng đi kèm (POSM) đi xe của đơn chính, không mang danh sách riêng (01/10 — cùng luật `followOnlyOd` của engine)
    const posmOnly = (o: TripOdRow) => params.allow_mix_categories === false && Object.keys((o.cat_load ?? {}) as Record<string, unknown>).length > 0
      && !mainCatsOf(Object.keys((o.cat_load ?? {}) as Record<string, unknown>).map(k => ({ category: k })), params.follow_categories ?? []).length
    const outList = trip.ods.filter(o => o.allowed_models?.length && !o.allowed_models.includes(m.id) && !posmOnly(o))
    if (outList.length) {
      const who = uniq(outList.map(o => o.ship_to_name ?? o.ship_to_code ?? o.od_number))
      warnings.push(`Khách ${who.slice(0, 2).join(', ')}${who.length > 2 ? '…' : ''} không được vào dòng xe ${m.name} — cho riêng xe này: icon xe tải trên dòng đơn của khách; đổi hẳn: Khách hàng → Dòng xe được vào`)
    }
  }
  // 28/09 (user: "khách không khai thì không chọn"): người vẫn tự đặt xe cho khách chưa khai được — không chặn, nhưng nói ra
  const undeclared = uniq(trip.ods.filter(o => Array.isArray(o.allowed_models) && !o.allowed_models.length).map(o => o.ship_to_name ?? o.ship_to_code ?? o.od_number))
  if (undeclared.length && trip.ods.length)
    warnings.push(`Khách ${undeclared.slice(0, 2).join(', ')}${undeclared.length > 2 ? '…' : ''} chưa khai Dòng xe được vào (Khách hàng — theo kênh hoặc riêng khách)`)
  // Luật 9: xe chở lẫn nhiều Loại kho chính mà switch của xe (không có thì của kế hoạch) đang TẮT — chỉ còn gặp khi một OD tự chứa
  // hai loại hoặc switch vừa tắt trên xe đang lẫn; cửa thả đã chặn ca kéo thêm (mixBlockReason)
  const mainCats = mainCatsOf(categories.map(c => ({ category: c })), params.follow_categories ?? [])
  if ((trip.allow_mix_categories ?? params.allow_mix_categories) === false && mainCats.length > 1)
    warnings.push(`Xe chở lẫn ${mainCats.join(' + ')} — switch "Ghép Loại kho khác" của xe đang tắt`)
  // 08/10 — thứ tự giao: có toạ độ thì tính lại theo đúng các điểm đang trên xe; không có thì giữ thứ tự cũ nếu tập điểm KHÔNG đổi
  // (đổi dòng xe / ĐVVT), còn đổi tập điểm mà không đo được thì bỏ (thứ tự cũ sai còn tệ hơn không có)
  const stopKeys = uniq(trip.ods.map(o => o.ship_to_code).filter((x): x is string => !!x)).sort()
  const route = refs.geo ? routeOf(stopKeys, refs.geo)
    : (prev.route && [...prev.route.order].sort().join('|') === stopKeys.join('|') ? prev.route : null)
  // cùng câu với máy ghép: phường của xe thiếu cước ⇒ cước đang tính theo phường còn lại, có thể thấp hơn thật
  if (freight.total != null && freight.missing_wards?.length)
    warnings.push(`Chưa có cước phường ${freight.missing_wards.join(', ')} cho ĐVVT × dòng xe này — cước đang tính theo phường còn lại, có thể thấp hơn thật (Cước vận chuyển → Bảng cước)`)
  const detail: Detail = {
    ...prev, freight, load, warnings, merge_hint: null, conditions: conds, categories, booking_category: booking, route,
    // chỉ chuyển OD (ĐVVT giữ nguyên) thì lý do chọn ĐVVT của máy vẫn đúng; người đổi ĐVVT thì lý do là người
    carrier_reasons: carrier ? (carrier.id === trip.transport_company_id ? prev.carrier_reasons : ['Người điều vận chọn']) : [],
    vehicle_model: model ? { id: model.id, sap_code: model.sap_code, name: model.name, parent_type_name: model.parent_type_name } : null,
    vehicles: vehiclesRef(vehicles),
    carrier: carrier ? carrierRef(carrier) : null,
  }
  // KHÔNG ghi `status` ở đây (11/10): bản cũ chép lại trạng thái đọc lúc vào ⇒ kéo OD đua với Xác nhận đè CONFIRMED về DRAFT
  // (xe nháp mà Kế hoạch xuất đã có dòng — đo 11/10 trên QA61WH). Trạng thái chỉ đổi bằng câu UPDATE có điều kiện ở repriceTrip.
  return {
    vehicle_model_id: model?.id ?? null, extra_vehicle_model_ids: extras.map(m => m.id), transport_company_id: carrier?.id ?? null,
    stops, wards, pallets: sum.pallets, tons: sum.tons, load_pct: load.pct, underload: load.pct != null && load.pct < load.underload_pct,
    oversize: load.pct != null && load.pct > maxPct, freight_estimated: freight.total, detail: asJson(detail), manual_edited: true,
    updated_at: now(),
  }
}
async function repriceTrip(plan: PlanRow, trip: TripRow & { ods: TripOdRow[] }, modelId: string | null, carrierId: string | null, refs: Refs, whUnderloadPct: number | null, condLabels: Record<string, string> = {}) {
  const patch = computeTripPatch(plan, trip, modelId, carrierId, refs, whUnderloadPct, condLabels)
  const { error } = await db.from('dispatch_trip').update(patch).eq('id', trip.id)
  if (error) throw error
  // chuyến ĐVVT đã từ chối mà người sửa lại ⇒ về nháp để chốt lại (ghi chú từ chối giữ trên dòng làm vết) — UPDATE có điều kiện,
  // không chép trạng thái đã đọc (xem computeTripPatch)
  let status: TripStatus = statusOf(trip)
  if (status === 'DECLINED') {
    const { data, error: sErr } = await db.from('dispatch_trip').update({ status: 'DRAFT', updated_at: patch.updated_at }).eq('id', trip.id).eq('status', 'DECLINED').select('id')
    if (sErr) throw sErr
    if (data?.length) status = 'DRAFT'
  }
  return { ...trip, ...patch, status }
}

// ── PATCH /tms/dispatch/trips/:id ──────────────────────────────────────────────────────────────────────
// 13/10 (user chốt "sửa trên bàn, không sửa trên Kế hoạch xuất"): xe ĐÃ CHỐT vẫn đổi ĐVVT / dòng xe NGAY TRÊN BÀN, không "Mở lại" —
// ghi xe → ghi thẳng dòng Kế hoạch xuất của Số xe (dvvt · veh_type · vehicle_model_id · xe phụ) → dội chuyến Xuất kho + lệnh VC
// (ghi thẳng hai trường dẫn xuất — xem chú thích "làm lại cho tôi ưu" bên dưới; derive đầy đủ chỉ ở Xác nhận) → cước tính lại. Khoá / chở lẫn / kéo OD vào ra / dời ngày vẫn phải "Mở lại". Chuyến bên Xuất đang xuất / đã
// hoàn thành ⇒ 409 (xe + ngày là sự thật vận hành). Tab Kế hoạch xuất khoá dòng DISPATCH (khvcController) nên đây là cửa duy nhất.
async function updateTripInner(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zTripPatch>
    const got = await loadTrip(req, String(req.params.id), { allow: [...EDITABLE_TRIP, 'CONFIRMED'], planAllow: [...OPEN_PLAN, 'CONFIRMED'] })
    if ('err' in got) return sendErr(res, got)
    const { plan, trip } = got
    const confirmed = statusOf(trip) === 'CONFIRMED'
    // chụp xe phụ TRƯỚC khi nhánh `vehicle_model_ids` ghi đè lên `trip` ở dưới — so sau khi ghi đè thì đổi chỉ xe phụ không bao giờ ra sự kiện (gói 61 [3f9])
    const extras0 = [...(trip.extra_vehicle_model_ids ?? [])]
    if (!confirmed && !OPEN_PLAN.includes(plan.status)) return fail(res, 409, 'PLAN_NOT_DRAFT', 'Kế hoạch đã xác nhận / đã bỏ — không sửa được bản nháp')
    if (confirmed) {
      // sửa xe ĐÃ CHỐT = sửa Kế hoạch xuất đã xác nhận ⇒ đòi quyền chốt (dispatch.confirm) hoặc quyền sửa sổ Kế hoạch xuất
      // (external_khvc.edit) — route chỉ gác dispatch.plan (đủ cho nháp), không để người chỉ lập nháp đổi xe đã chốt
      const perms = req.user?.module_permissions ?? {}
      if (!(req.user?.is_superadmin === true || perms.dispatch?.includes('confirm') || perms.external_khvc?.includes('edit')))
        return fail(res, 403, 'FORBIDDEN', 'Xe đã vào Kế hoạch xuất — cần quyền "Xác nhận" của Điều vận hoặc quyền sửa Kế hoạch xuất để đổi ĐVVT / dòng xe')
      if (b.locked !== undefined || b.allow_mix_categories !== undefined || b.allow_extra_drops !== undefined) return fail(res, 409, 'TRIP_NOT_EDITABLE', `Xe ${trip.group_code} đã vào Kế hoạch xuất — ở đây chỉ đổi ĐVVT / dòng xe; khoá, chở lẫn, vượt số khách, thêm bớt OD thì "Mở lại" xe.`)
      if (b.vehicle_model_id === undefined && b.vehicle_model_ids === undefined && b.transport_company_id === undefined) return fail(res, 'Không có gì để đổi', 400)
    }
    // TẮT "Ghép Loại kho khác" trên xe ĐANG chở lẫn ⇒ CHẶN (14/10 — trước đó cho tắt rồi xe mang cảnh báo "chở lẫn — switch tắt")
    if (b.allow_mix_categories === false && trip.ods.length) {
      const follow = engineParams(plan).follow_categories ?? []
      const cats = mainCatsOf(uniq(trip.ods.flatMap(o => Object.keys((o.cat_load ?? {}) as Record<string, unknown>))).map(c => ({ category: c })), follow)
      if (mixBlockReason(false, [], trip.ods, follow)) return fail(res, 409, 'CATEGORY_MIX_BLOCKED', `Xe ${trip.group_code} đang chở lẫn ${cats.join(' + ')} — kéo các OD khác loại ra khỏi xe trước khi tắt "Ghép Loại kho khác".`)
    }
    // TẮT "Cho vượt số khách" trên xe ĐANG chở quá trần ⇒ CHẶN (cùng khuôn switch Loại kho): tắt xong xe thành sai luật, Xác nhận chặn
    if (b.allow_extra_drops === false && trip.allow_extra_drops && trip.ods.length) {
      const models = await loadModels(plan.warehouse_id)
      const m0 = trip.vehicle_model_id ? models.find(m => m.id === trip.vehicle_model_id) ?? null : null
      const why = dropsBlockReason(m0, [], trip.ods, true)
      if (why) return fail(res, 409, 'DROPS_EXCEEDED', `Xe ${trip.group_code}: ${why} Kéo bớt khách trước khi tắt "Cho vượt số khách".`)
    }
    if (b.locked !== undefined || b.allow_extra_drops !== undefined) {
      const { error } = await db.from('dispatch_trip').update({ ...(b.locked !== undefined ? { locked: b.locked } : {}), ...(b.allow_extra_drops !== undefined ? { allow_extra_drops: b.allow_extra_drops } : {}), updated_at: now() }).eq('id', trip.id)
      if (error) throw error
      if (b.locked !== undefined) trip.locked = b.locked
      if (b.allow_extra_drops !== undefined) trip.allow_extra_drops = b.allow_extra_drops
      // chỉ khoá / mở khoá ⇒ không đụng cước (khoá không đổi gì trên xe); công tắc vượt khách thì tính lại (câu cảnh báo số khách đổi theo)
      if (b.allow_extra_drops === undefined && b.vehicle_model_id === undefined && b.vehicle_model_ids === undefined && b.transport_company_id === undefined && b.allow_mix_categories === undefined) return ok(res, { ...trip, _plan: await planAfterWrite(plan) })
    }
    if (b.allow_mix_categories !== undefined) {
      // switch trên thẻ xe — ghi cột rồi tính lại (cảnh báo "xe chở lẫn" đổi theo switch)
      const { error } = await db.from('dispatch_trip').update({ allow_mix_categories: b.allow_mix_categories, updated_at: now() }).eq('id', trip.id)
      if (error) throw error
      trip.allow_mix_categories = b.allow_mix_categories
    }
    const wards = uniq(trip.ods.map(o => o.ward_code).filter((x): x is string => !!x))
    // một lượt chờ cho mọi thứ đọc (kho · bảng cước · nhãn ĐK · chuyến bên Xuất của xe đã chốt) — trước đây nối tiếp 3 lượt
    const [wh, refs, condLabels, gdo] = await Promise.all([loadWarehouse(plan.warehouse_id), loadRefs(plan.warehouse_id, plan.plan_date, wards), loadConditionLabels(),
      confirmed ? gdosOfGroups([trip.group_code]).then(m => m.get(trip.group_code)) : Promise.resolve(undefined)])
    if (gdo && (gdo.status === 'IN_PROGRESS' || gdo.status === 'COMPLETED')) return fail(res, 409, 'GDO_STATUS_LOCKED', `Chuyến bên Xuất của xe ${trip.group_code} ${gdo.status === 'COMPLETED' ? 'ĐÃ HOÀN THÀNH' : 'ĐANG XUẤT HÀNG'} — không đổi ĐVVT / dòng xe nữa.`)
    let modelId = b.vehicle_model_id === undefined ? trip.vehicle_model_id : b.vehicle_model_id
    let carrierId = b.transport_company_id === undefined ? trip.transport_company_id : b.transport_company_id
    // chọn MỘT dòng xe ⇒ thẻ về một xe; chọn danh sách ⇒ thẻ nhiều xe (người quyết tổ hợp, máy chia tải + tính cước từng xe)
    if (b.vehicle_model_ids) {
      const bad = b.vehicle_model_ids.find(id => !refs.models.some(m => m.id === id))
      if (bad) return fail(res, 400, 'VEHICLE_MODEL_INVALID', 'Có dòng xe không tồn tại, đang ngừng dùng hoặc chưa gán dòng xe cha')
      modelId = b.vehicle_model_ids[0]
      trip.extra_vehicle_model_ids = b.vehicle_model_ids.slice(1)
    } else if (b.vehicle_model_id !== undefined) trip.extra_vehicle_model_ids = []
    if (modelId && !refs.models.some(m => m.id === modelId)) return fail(res, 400, 'VEHICLE_MODEL_INVALID', 'Dòng xe con không tồn tại, đang ngừng dùng hoặc chưa gán dòng xe cha')
    // ĐỔI dòng xe / tổ hợp xe sang thứ SAI LUẬT với hàng đang trên xe ⇒ CHẶN (14/10): số điểm của dòng xe · điều kiện bảo quản · dòng xe
    // khách được vào · sức chứa (trần dải tải) · ghép nhiều xe — cùng hàm với cửa kéo thả. Chỉ hỏi khi xe THẬT đổi (đổi ĐVVT thì không).
    const fleetChanged = modelId !== trip.vehicle_model_id || JSON.stringify(extras0) !== JSON.stringify(trip.extra_vehicle_model_ids ?? [])
    if (modelId && fleetChanged && trip.ods.length) {
      const blocks = await ruleBlocksFor(plan, { vehicle_model_id: modelId, extra_vehicle_model_ids: trip.extra_vehicle_model_ids, allow_extra_drops: trip.allow_extra_drops }, [], trip.ods, { modelOnly: true, models: refs.models, condLabels })
      if (blocks.length) return ruleFail(res, `Xe ${trip.group_code}: `, blocks)
    }
    if (carrierId && !refs.carriers.some(c => c.id === carrierId)) {
      // ĐVVT chưa có cước/phân tuyến ở kho này vẫn cho chọn (cước = null có lý do) — nhưng phải là ĐVVT thật
      const co = (await db.from('TransportCompany').select('id, code, name, tender_required').eq('id', carrierId).maybeSingle()).data
      if (!co) return fail(res, 400, 'CARRIER_INVALID', 'ĐVVT không tồn tại')
      refs.carriers.push(co as EngineCarrier)
    }
    if (!confirmed) return ok(res, { ...(await repriceTrip(plan, trip, modelId, carrierId, refs, numOrNull(wh?.dispatch_underload_pct), condLabels)), _plan: await planAfterWrite(plan) })
    // xe đã chốt: ghi xuyên xuống Kế hoạch xuất (cùng cột writeTrips ghi lúc Xác nhận) + hai trường dẫn xuất ở chuyến / lệnh VC
    const patch = computeTripPatch(plan, trip, modelId, carrierId, refs, numOrNull(wh?.dispatch_underload_pct), condLabels)
    const updated = { ...trip, ...patch, status: 'CONFIRMED' as TripStatus }
    const d = detailOf(updated)
    const t = now(), actor = actorOf(req)
    const d0 = detailOf(trip)
    const evs: OutboundEventInput[] = []
    if ((d0.carrier?.id ?? null) !== (d.carrier?.id ?? null))
      evs.push({ group_code: trip.group_code, gdo_id: gdo?.id ?? null, event_type: 'PLAN_DVVT_CHANGED', source: 'PLAN', actor, old_value: d0.carrier?.name ?? null, new_value: d.carrier?.name ?? null,
        detail: `Bàn ghép xe đổi ĐVVT xe đã chốt: ${d0.carrier?.name ?? '—'} → ${d.carrier?.name ?? '—'}` })
    if (trip.vehicle_model_id !== updated.vehicle_model_id || JSON.stringify(extras0) !== JSON.stringify(updated.extra_vehicle_model_ids ?? []))
      // old/new = TÊN dòng xe (hộp "Thông tin chuyến" in thẳng hai giá trị này dưới câu detail — uuid thì người đọc không hiểu)
      evs.push({ group_code: trip.group_code, gdo_id: gdo?.id ?? null, event_type: 'PLAN_VEHICLE_MODEL_CHANGED', source: 'PLAN', actor, old_value: d0.vehicle_model?.name ?? null, new_value: d.vehicle_model?.name ?? null,
        detail: `Bàn ghép xe đổi dòng xe xe đã chốt: ${d0.vehicle_model?.name ?? '—'} → ${d.vehicle_model?.name ?? '—'}${(updated.extra_vehicle_model_ids ?? []).length ? ` (+${(updated.extra_vehicle_model_ids ?? []).length} xe phụ)` : ''}` })
    step(res, 'ghi Kế hoạch xuất · chuyến Xuất kho · lệnh VC theo xe đã chốt')
    // 13/10 tối (user: "làm lại cho tôi ưu"): KHÔNG dội cả đường derive (`replanKhvcGroups` đọc lại VL06O, dựng lại DO / dòng hàng, đồng bộ
    // lệnh VC qua ~8 truy vấn + RPC — đo 7–8 s mỗi lần đổi ĐVVT). Đơn và số liệu của xe KHÔNG đổi, chỉ hai trường dẫn xuất đổi ⇒ ghi
    // thẳng chúng ở ba sổ trong MỘT lượt chờ: Kế hoạch xuất (dvvt · veh_type · dòng xe · xe phụ) · chuyến Xuất kho (dvvt · vehicle_model_id,
    // chỉ chuyến còn mở — đang xuất / đã xong đã chặn ở trên) · lệnh VC (ncc_id · vehicle_type, lệnh còn hiệu lực). Kết quả y như derive
    // (gói 61 [3f2], test_1310h H2–H4 so cả ba sổ).
    // 16/12 (SAP-13): xe trên bàn + ba sổ nằm trong MỘT giao dịch (RPC dispatch_apply_fleet, khoá chuyến và kiểm lại trạng thái trong khoá) —
    // trước ghi bốn lệnh rời: hỏng một lệnh là bàn nói ĐVVT mới, kho / lệnh VC vẫn ĐVVT cũ; kho bấm Bắt đầu đúng lúc đó vẫn bị đổi xe.
    const { data: apRaw, error: apErr } = await db.rpc('dispatch_apply_fleet', { p_trip_id: trip.id, p_trip: asJson(patch), p_dvvt: d.carrier?.name ?? null, p_veh_type: d.vehicle_model?.parent_type_name ?? null, p_actor: actor })
    if (apErr) throw apErr
    const ap = (apRaw ?? {}) as { blocked?: string; lines?: number; gdo?: number; tms?: string[] }
    if (ap.blocked) return fail(res, 409, 'GDO_STATUS_LOCKED', ap.blocked === 'TRIP' ? `Xe ${trip.group_code} vừa được mở khoá / thay đổi bởi người khác — tải lại bàn.` : `Chuyến bên Xuất của xe ${trip.group_code} vừa ${ap.blocked === 'COMPLETED' ? 'HOÀN THÀNH' : 'BẮT ĐẦU XUẤT'} — không đổi ĐVVT / dòng xe nữa.`)
    const tmsIds = ap.tms ?? []
    if (evs.length) await logOutboundEvents(evs)
    // đang ở chế độ Sửa: bản chụp phải mang ĐVVT / dòng xe mới, không thì Khôi phục kéo bàn về xe cũ trong khi ba sổ đã ghi xe mới
    await rebaseEdit(plan.id, [trip.id], true, true)
    // cước dự tính trên chuyến Xuất kho tính lại theo ĐVVT / dòng xe mới (trước đó giữ số của ĐVVT cũ tới khi hoàn thành chuyến)
    if (gdo && ap.gdo) await estimateFreightSafely([gdo.id], 'PLAN')
    // 24/10 (user chốt "không cần ĐVVT phản hồi"): đổi ĐVVT xe đã chốt ⇒ khung giờ / biển số / tài xế là của bên CŨ — nhả theo CÙNG luật với
    // đường đồng bộ lệnh VC (`releaseBookingsFor`); đường tắt này trước ghi thẳng ncc_id nên đi vòng qua luật (gói 61 [11k] bắt)
    let rebook: { released: number; errors: string[] } | null = null
    if (trip.transport_company_id !== updated.transport_company_id && tmsIds.length) {
      const rb = await releaseBookingsFor(tmsIds.map(id => ({ orderId: id, gc: trip.group_code, gdoId: gdo?.id ?? null, why: `đổi ĐVVT ${d0.carrier?.name ?? '—'} → ${d.carrier?.name ?? '—'}` })), actor)
      await logOutboundEvents(rb.events)
      rebook = { released: rb.released, errors: rb.errors }
    }
    return ok(res, { ...updated, khvc_lines: ap.lines ?? 0, derived: { gdo: ap.gdo ?? 0, tms: tmsIds.length }, ...(rebook ? { rebook } : {}), _plan: await planAfterWrite(plan) })
  } catch (e) { return failAny(res, e) }
}
/** Sau một lần sửa xe: tổng kết lại + dấu phiên bản — trình duyệt vá thẳng xe vào kế hoạch đang giữ, không tải lại cả kế hoạch (06/10). */
async function planAfterWrite(plan: PlanRow) {
  const sum = await writeSummary(plan)
  return { summary: sum.summary, updated_at: sum.updated_at, stamp: (await planStamp(plan.id))?.stamp ?? null }
}

// ── GET /tms/dispatch/trips/:id/carriers — ĐVVT XẾP HẠNG theo cước cho ĐÚNG xe này ─────────────────────
// User 25/09: "việc đổi ĐVVT có thể đổi theo thẻ, có tiền trong đó (xếp theo rank)". Cùng `priceFor` với engine và với
// cửa PATCH trip ⇒ số tiền trên danh sách = số tiền xe nhận sau khi chọn. Tỷ trọng tính trên các xe KHÁC của kế hoạch
// (+ nền kỳ lúc lập) để người chọn thấy ĐVVT đó đang đứng ở đâu so với mục tiêu nếu KHÔNG tính xe này.
export async function tripCarriers(req: Request, res: Response) {
  try {
    const got = await loadTrip(req, String(req.params.id), { planAllow: [...OPEN_PLAN, 'CONFIRMED'] })   // 13/10: xe đã chốt vẫn đổi ĐVVT ⇒ bảng xếp hạng đọc được
    if ('err' in got) return sendErr(res, got)
    const { plan, trip } = got
    const wards = uniq(trip.ods.map(o => o.ward_code).filter((x): x is string => !!x))
    const [refs, full] = await Promise.all([loadRefs(plan.warehouse_id, plan.plan_date, wards), readPlan(plan.id)])
    if (trip.transport_company_id && !refs.carriers.some(c => c.id === trip.transport_company_id)) {
      const co = (await db.from('TransportCompany').select('id, code, name, tender_required').eq('id', trip.transport_company_id).maybeSingle()).data
      if (co) refs.carriers.push(co as EngineCarrier)
    }
    const model = trip.vehicle_model_id ? refs.models.find(m => m.id === trip.vehicle_model_id) ?? null : null
    const ctx = buildCtx({ ods: [], ...refs, share_actual: {}, params: engineParams(plan) })
    const sum = trip.ods.length ? sumLines(trip.ods.map(o => ({ material_code: '', qty_base: 0, pallets: numOrNull(o.pallets), kg: o.tons == null ? null : Number(o.tons) * 1000, category: null, condition: null }))) : { pallets: 0, tons: 0 }
    const stops = trip.ods.length ? Math.max(uniq(trip.ods.map(o => o.ship_to_code ?? o.od_number)).length, 1) : 0
    const others = actualNow(plan, (full?.trips ?? []).filter(t => t.id !== trip.id))
    const totals: ShareActual = { trips: 0, pallets: 0, tons: 0 }
    for (const a of Object.values(others)) { totals.trips += a.trips; totals.pallets += a.pallets; totals.tons += a.tons }
    const region = trip.ods.find(o => o.region_code)?.region_code ?? null
    const allocOf = (cid: string): string | null => {
      const w = ctx.allocs.filter(a => a.transport_company_id === cid && a.area_kind === 'WARD' && wards.includes(a.area_code))
      if (w.length) return `phân tuyến phường (ưu tiên ${Math.min(...w.map(a => Number(a.priority)))})`
      const r = ctx.allocs.filter(a => a.transport_company_id === cid && a.area_kind === 'REGION' && a.area_code === region)
      return r.length ? `phân tuyến vùng ${region} (ưu tiên ${Math.min(...r.map(a => Number(a.priority)))})` : null
    }
    // thẻ nhiều xe ⇒ giá của ĐVVT = Σ cước từng xe (cùng `priceCombo` với cửa PATCH trip — số trên danh sách = số xe nhận)
    const fleet = model ? [model, ...(trip.extra_vehicle_model_ids ?? []).map(id => refs.models.find(m => m.id === id)).filter((m): m is EngineModel => !!m)] : []
    const items = refs.carriers.map(c => {
      const fr = model && trip.ods.length ? priceCombo(ctx, fleet, c.id, wards, stops, sum.pallets, sum.tons).freight : null
      const t = refs.share_targets.find(s => s.transport_company_id === c.id)
      return {
        id: c.id, code: c.code, name: c.name, tender_required: c.tender_required === true, current: c.id === trip.transport_company_id,
        freight: fr?.total ?? null, reason: fr ? fr.reason : model ? 'Xe trống' : 'Chưa chọn dòng xe',
        share_pct: t ? sharePct(t.basis, others[c.id] ?? { trips: 0, pallets: 0, tons: 0 }, totals) : null,
        target_pct: t ? Number(t.share_pct) : null, alloc: allocOf(c.id),
      }
    }).sort((a, b) => carrierNccOf(req) ? a.code.localeCompare(b.code) /* thứ hạng giá cũng là giá (22/12) */ : (Number(a.freight == null) - Number(b.freight == null)) || ((a.freight ?? 0) - (b.freight ?? 0)) || a.code.localeCompare(b.code))
    return ok(res, { vehicle_model: model ? { id: model.id, name: model.name } : null, items })
  } catch (e) { return failAny(res, e) }
}

// ── POST /tms/dispatch/trips/:id/move-od ───────────────────────────────────────────────────────────────
async function moveOdInner(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zMoveOd>
    const got = await loadDraftTrip(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan, trip: src } = got
    const moving = src.ods.filter(o => o.od_number === b.od_number)
    if (!moving.length) return fail(res, 'OD không nằm trong chuyến này', 404)
    const t = now()
    let targetId = b.to_trip_id ?? null
    if (targetId) {
      const tg = (await db.from('dispatch_trip').select('id, plan_id, status, group_code, allow_mix_categories, allow_extra_drops, vehicle_model_id, extra_vehicle_model_ids').eq('id', targetId).maybeSingle()).data
      if (!tg || tg.plan_id !== plan.id) return fail(res, 'Chuyến đích không thuộc cùng kế hoạch', 400)
      if (tg.id === src.id) return fail(res, 'Chuyến đích trùng chuyến nguồn', 400)
      const tgSt = (tg.status as TripStatus) ?? 'DRAFT'
      if (!EDITABLE_TRIP.includes(tgSt)) return fail(res, 409, 'TRIP_NOT_EDITABLE', `Xe đích ${tg.group_code} ${TRIP_STATUS_VI[tgSt]} — không nhận thêm OD ở đây; đổi ở tab Kế hoạch xuất.`)
      const tgOds0 = ((await db.from('dispatch_trip_od').select('*').eq('trip_id', tg.id).order('od_number')).data ?? []) as TripOdRow[]
      // MỌI luật ghép xe (14/10) — cùng hàm với cửa kéo thả của bàn (`moveOdsInner`) và cửa Xác nhận
      const blocks = await ruleBlocksFor(plan, tg, tgOds0, moving)
      if (blocks.length) return ruleFail(res, `Xe ${tg.group_code}: `, blocks)
    } else {
      // tách ra chuyến MỚI: STT kế tiếp trong nháp, kế thừa dòng xe/ĐVVT của chuyến nguồn
      const params = (plan.params ?? {}) as { code_prefix?: string }
      const seq = await nextSeq(params.code_prefix ?? '')   // đếm cả kế hoạch mảng kia cùng kho×ngày (03/10 tối)
      targetId = randomUUID()
      const { error } = await db.from('dispatch_trip').insert({
        id: targetId, plan_id: plan.id, seq, group_code: `${params.code_prefix ?? ''}${seq}`,
        vehicle_model_id: src.vehicle_model_id, extra_vehicle_model_ids: src.extra_vehicle_model_ids ?? [], transport_company_id: src.transport_company_id,
        stops: 1, wards: [], detail: asJson({ ...detailOf(src), warnings: [], merge_hint: null }), manual_edited: true, status: 'DRAFT', updated_at: t,
      })
      if (error) throw error
    }
    const { error: mvErr } = await db.from('dispatch_trip_od').update({ trip_id: targetId, updated_at: t }).in('id', moving.map(o => o.id).slice(0, 300))
    if (mvErr) { if (!b.to_trip_id) await dropNewTrip(plan.id, targetId); throw mvErr }

    const wh = await loadWarehouse(plan.warehouse_id)
    const allWards = uniq([...src.ods.map(o => o.ward_code)].filter((x): x is string => !!x))
    const [refs0, condLabels] = await Promise.all([loadRefs(plan.warehouse_id, plan.plan_date, allWards), loadConditionLabels()])
    const tgOdsGeo = ((await db.from('dispatch_trip_od').select('ship_to_code').eq('trip_id', targetId)).data ?? []) as { ship_to_code: string | null }[]
    const refs: Refs = { ...refs0, geo: await engineGeo(plan.warehouse_id, [...src.ods, ...tgOdsGeo]) }
    // nguồn: còn OD thì tính lại, hết OD thì xoá chuyến
    const srcLeft = src.ods.filter(o => o.od_number !== b.od_number)
    if (srcLeft.length) await repriceTrip(plan, { ...src, ods: srcLeft }, src.vehicle_model_id, src.transport_company_id, refs, numOrNull(wh?.dispatch_underload_pct), condLabels)
    else {
      const { error } = await db.from('dispatch_trip').delete().eq('id', src.id)
      if (error) throw error
      // 19/10: xe hết đơn bị bỏ = vết (gói 61 [4d] bắt cửa này chưa ghi — 20/10)
      await logOutboundEvents([{ group_code: src.group_code, event_type: 'PLAN_TRIP_DISCARDED', source: 'PLAN', actor: actorOf(req), do_number: b.od_number,
        detail: `Xe #${src.seq} ${src.group_code} hết đơn sau khi chuyển DO ${b.od_number} sang xe khác ⇒ bỏ xe · DO: ${b.od_number}` }])
    }
    // đích
    const tgTrip = (await db.from('dispatch_trip').select('*').eq('id', targetId).maybeSingle()).data as TripRow | null
    if (tgTrip) {
      const tgOds = ((await db.from('dispatch_trip_od').select('*').eq('trip_id', targetId).order('od_number')).data ?? []) as TripOdRow[]
      const tgWards = uniq(tgOds.map(o => o.ward_code).filter((x): x is string => !!x))
      const refs2: Refs = tgWards.every(w => allWards.includes(w)) ? refs : { ...await loadRefs(plan.warehouse_id, plan.plan_date, uniq([...allWards, ...tgWards])), geo: refs.geo }
      await repriceTrip(plan, { ...tgTrip, ods: tgOds }, tgTrip.vehicle_model_id, tgTrip.transport_company_id, refs2, numOrNull(wh?.dispatch_underload_pct), condLabels)
    }
    await writeSummary(plan)
    return ok(res, await readPlan(plan.id))
  } catch (e) { return failAny(res, e) }
}

// ══ BÀN GHÉP XE (25/09) — kéo thả OD giữa khung chờ / các xe / xe mới; tối ưu lại phần chưa khoá; OD mới về; OD bị thay ══
type PlanTrip = TripRow & { ods: TripOdRow[] }
async function loadOpenPlan(req: Request, planId: string): Promise<{ plan: PlanRow } | TripErr> {
  const { data: plan, error } = await db.from('dispatch_plan').select('*').eq('id', planId).maybeSingle()
  if (error) throw error
  if (!plan) return { err: ['Không tìm thấy kế hoạch', 404] }
  if (!whAllowed(req, plan.warehouse_id)) return { err: ['Kho này ngoài phạm vi được giao', 403] }
  if (!EDIT_PLAN.includes(plan.status)) return { err: ['Kế hoạch đã bỏ — không sửa được', 409, 'PLAN_NOT_DRAFT'] }
  return { plan: plan as PlanRow }
}
/** Kế hoạch ĐÃ XÁC NHẬN nhận thêm xe nháp (16/10 — "Sửa": xe mới từ khung chờ / Tạo kế hoạch ở chế độ sửa) ⇒ kế hoạch mở MỘT PHẦN
 *  (TENDERED) để cửa Xác nhận ghi các xe nháp đó; xe đã chốt giữ nguyên. CAS trên status — hai người cùng bấm chỉ một câu ghi. */
async function planPartlyOpen(plan: PlanRow) {
  if (plan.status !== 'CONFIRMED') return
  const { error } = await db.from('dispatch_plan').update({ status: 'TENDERED', updated_at: now() }).eq('id', plan.id).eq('status', 'CONFIRMED')
  if (error) throw error
  plan.status = 'TENDERED'
}
/** THUÊ một kế hoạch cho thao tác DỰNG LẠI / CHÈN dòng OD (ghép · tối ưu lại · nạp OD mới · thay OD · cập nhật theo SAP) — hai
 *  người cùng bấm thì chỉ một người chạy, người sau 409 PLAN_BUSY. Đo 27/09 tối (check-app): hai lượt "Xác nhận & ghép" đồng thời
 *  trên Bàu Bàng 173 OD ⇒ 150 xe, MỌI OD nằm hai xe, cả hai 200. Bản vá đầu (CAS trên updated_at lúc vào) chỉ chặn khi hai người
 *  đọc CÙNG lúc — người tới sau 100 ms đọc mốc mới rồi cũng qua. Thuê có hạn 90 s (tiến trình chết thì tự nhả), nhả ở finally.
 *  KHÔNG thử lại: lượt thua không có gì để làm, chạy lại là vứt kết quả người thắng. */
const LEASE_MS = 90_000
async function leasePlan(planId: string): Promise<string | null> {
  const token = randomUUID()
  const { data, error } = await db.from('dispatch_plan').update({ busy_until: new Date(Date.now() + LEASE_MS).toISOString(), busy_token: token })
    .eq('id', planId).or(`busy_until.is.null,busy_until.lt."${now()}"`).select('id')
  if (error) throw error
  return (data ?? []).length === 1 ? token : null
}
async function releasePlan(planId: string, token: string) {
  const { error } = await db.from('dispatch_plan').update({ busy_until: null, busy_token: null }).eq('id', planId).eq('busy_token', token)
  if (error) console.error('[dispatch] nhả thuê kế hoạch hỏng', planId, error.message)   // hết hạn 90 s thì tự nhả
}
/** Chạy một cửa ghi dưới thuê kế hoạch `planId`. Không thuê được mà kế hoạch không tồn tại ⇒ để cửa tự trả 404 / 403 như cũ.
 *  11/10 (chạy thử QA61WH): MỌI cửa ghi của kế hoạch đi qua đây — kể cả Xác nhận / chốt xe / Mở lại / kéo OD / sửa xe / bỏ xe. Bản cũ
 *  chỉ bọc cửa dựng lại dòng OD ⇒ "Xác nhận" ∥ "kéo OD" cùng 200: bàn nói OD ở xe 2, Kế hoạch xuất + chuyến Xuất kho nói xe 1 (3/3 lần). */
async function leasedRun(req: Request, res: Response, planId: string, h: (req: Request, res: Response) => Promise<unknown>) {
  try {
    const id = planId
    const token = await leasePlan(id)
    if (!token) {
      const { data } = await db.from('dispatch_plan').select('id').eq('id', id).maybeSingle()
      if (data) return fail(res, 409, 'PLAN_BUSY', 'Kế hoạch đang được người khác cập nhật (ghép / kéo OD / xác nhận / nạp OD) — đợi vài giây rồi làm tiếp; bàn tự tải lại.')
      return h(req, res)
    }
    // NHẢ TRƯỚC KHI TRẢ LỜI: nhả trong finally là nhả SAU khi phản hồi đã đi — người bấm tiếp ngay (thay OD rồi cập nhật OD khác)
    // gặp 409 PLAN_BUSY oan (bậc full 27/09 bắt ở gói 61 [10o][15e3]). Trên serverless việc chạy sau phản hồi còn có thể bị đóng băng.
    // Cửa chỉ coi là xong khi đã nhả VÀ đã gửi (16/12, SAP-N2): trước đó hàm kết thúc trong lúc câu nhả còn đang chạy, phản hồi gửi sau đó.
    let releasing: Promise<void> | null = null
    const release = () => (releasing ??= releasePlan(id, token).catch(e => console.error('[dispatch] nhả thuê kế hoạch hỏng', id, e)))   // hết hạn 90 s thì tự nhả
    let sending: Promise<unknown> | null = null
    const send = res.json.bind(res)
    res.json = ((body: unknown) => { sending = release().then(() => send(body)); return res }) as typeof res.json
    try { return await h(req, res) } finally { await release(); await sending }
  } catch (e) { return failAny(res, e) }
}
/** Cửa `/plans/:id/...` — thuê theo id kế hoạch trên đường dẫn. */
const withPlanLease = (h: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) => leasedRun(req, res, String(req.params.id), h)
/** Cửa `/trips/:id/...` — tra kế hoạch của xe rồi thuê; xe không tồn tại / id rác ⇒ để cửa tự trả 404 / 400 như cũ. */
const withTripPlanLease = (h: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
  try {
    const { data, error } = await db.from('dispatch_trip').select('plan_id').eq('id', String(req.params.id)).maybeSingle()
    if (error) throw error
    if (!data?.plan_id) return h(req, res)
    return leasedRun(req, res, data.plan_id, h)
  } catch (e) { return failAny(res, e) }
}
/** Cửa nhận SỐ XE (Cần xử lý: gỡ / đổi số DO) — thuê kế hoạch đang giữ xe đó, kẻo đua với người đang sửa trên bàn (16/12, SAP-08). Số xe không
 *  do bàn ghi (Kế hoạch xuất nạp tay) ⇒ không có gì để thuê. */
const withGroupPlanLease = (h: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
  try {
    const gc = String((req.body as { group_code?: unknown })?.group_code ?? '')
    const planId = gc ? (await boardTripOfGroup(gc))?.plan.id : null
    return planId ? leasedRun(req, res, planId, h) : h(req, res)
  } catch (e) { return failAny(res, e) }
}
/** Tính lại (và ghi) các chuyến bị đụng — MỘT lần nạp bảng cước cho hợp các phường. */
async function repriceMany(plan: PlanRow, trips: PlanTrip[]): Promise<PlanTrip[]> {
  if (!trips.length) return []
  const wh = await loadWarehouse(plan.warehouse_id)
  const wards = uniq(trips.flatMap(t => t.ods.map(o => o.ward_code)).filter((x): x is string => !!x))
  // 08/10: kèm toạ độ để xe sửa tay có lại THỨ TỰ GIAO (chỉ ghim của khách trên các xe bị đụng + km đã đo)
  const [refs0, condLabels, geo] = await Promise.all([loadRefs(plan.warehouse_id, plan.plan_date, wards), loadConditionLabels(), engineGeo(plan.warehouse_id, trips.flatMap(t => t.ods))])
  const refs: Refs = { ...refs0, geo }
  return Promise.all(trips.map(t => repriceTrip(plan, t, t.vehicle_model_id, t.transport_company_id, refs, numOrNull(wh?.dispatch_underload_pct), condLabels)))
}
/** Tỷ trọng HIỆN TẠI của kế hoạch = nền kỳ lúc lập + các xe đang có (để xe mới do máy chọn ĐVVT vẫn nhìn tỷ trọng). */
function actualNow(plan: PlanRow, trips: SumTrip[]): Record<string, ShareActual> {
  const base = ((plan.params ?? {}) as { share_base?: Record<string, ShareActual> }).share_base ?? {}
  const out: Record<string, ShareActual> = {}
  for (const [k, v] of Object.entries(base)) out[k] = { ...v }
  for (const t of trips) {
    if (!t.transport_company_id || !t.ods.length || statusOf(t) === 'DISCARDED') continue
    const a = out[t.transport_company_id] ?? { trips: 0, pallets: 0, tons: 0 }
    a.trips += 1; a.pallets += Number(t.pallets ?? 0); a.tons += Number(t.tons ?? 0)
    out[t.transport_company_id] = a
  }
  return out
}
// flow 'STO' khi dòng OD mang cờ trung chuyển — chỉ để `isTransferOd` của luật 8 đọc đúng (dòng không còn phân loại SAP gốc)
const rowAsEngineOd = (o: TripOdRow): EngineOd => ({ od_number: o.od_number, ship_to_code: o.ship_to_code, ship_to_name: o.ship_to_name, ward_code: o.ward_code, region_code: o.region_code ?? null, channel: null, flow: o.is_transfer ? 'STO' : 'SALE', lines: [], allowed_models: o.allowed_models ?? null, separate: o.separate === true, max_customers: o.max_customers ?? null })
/** Xe còn OD mà CHƯA có dòng xe ⇒ máy chọn (ba bậc, trong danh sách dòng xe khách được vào) trước khi tính lại — sửa trên object, repriceTrip ghi. */
// `all` = các xe của kế hoạch cho tỷ trọng ĐVVT — truyền hàm nạp để chỉ đọc khi THẬT có xe thiếu dòng xe (06/10)
async function fillMissingVehicles(plan: PlanRow, trips: PlanTrip[], all: () => Promise<SumTrip[]>) {
  const need = trips.filter(t => t.ods.length && !t.vehicle_model_id)
  if (!need.length) return
  const wards = uniq(need.flatMap(t => t.ods.map(o => o.ward_code)).filter((x): x is string => !!x))
  const [refs, allTrips] = await Promise.all([loadRefs(plan.warehouse_id, plan.plan_date, wards), all()])
  for (const t of need) {
    const sug = suggestVehicle({ ods: [], ...refs, share_actual: {}, params: engineParams(plan) },
      t.ods.map(o => ({ od: rowAsEngineOd(o), pallets: numOrNull(o.pallets), tons: numOrNull(o.tons), conditions: o.conditions ?? [] })), actualNow(plan, allTrips))
    t.vehicle_model_id = sug.model?.id ?? null
    t.extra_vehicle_model_ids = sug.vehicles.slice(1).map(v => v.model.id)
    t.transport_company_id = t.transport_company_id ?? sug.carrier?.id ?? null
  }
}

/** Đặt mốc "đã xem" cho các dòng OD (chỉ dòng chưa có mốc) — trả map OD → mốc để dòng mới dựng lại mang theo. */
async function markReviewed(rows: TripOdRow[], actor: string | null, t: string): Promise<Map<string, Rev>> {
  const ids = rows.filter(o => !o.reviewed_at).map(o => o.id)
  for (let i = 0; i < ids.length; i += 300) {
    const { error } = await db.from('dispatch_trip_od').update({ reviewed_at: t, reviewed_by: actor, updated_at: t }).in('id', ids.slice(i, i + 300)).is('reviewed_at', null)
    if (error) throw error
  }
  return new Map(rows.map(o => [o.od_number, o.reviewed_at ? { at: o.reviewed_at, by: o.reviewed_by } : { at: t, by: actor }] as const))
}

// POST /tms/dispatch/plans/:id/move — thả OD (một hay nhiều dòng) vào xe · xe mới · khung chờ · bỏ khỏi kế hoạch
/** Xe MỚI vừa dựng mà đơn không lên được (rào DB) ⇒ bỏ xe, kẻo bàn còn xe rỗng — kế hoạch đã xác nhận thì thành "có xe nháp" (22/12, gói 90). */
async function dropNewTrip(planId: string, tripId: string) {
  const { error } = await db.from('dispatch_trip').delete().eq('id', tripId).eq('plan_id', planId).eq('status', 'DRAFT')
  if (error) console.error('[dispatch] bỏ xe mới không nhận được đơn: hỏng', tripId, error.message)
}
async function moveOdsInner(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zMove>
    const got = await loadOpenPlan(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    // CHỈ đọc phần bị đụng (06/10): các dòng đang kéo + xe nguồn + xe đích — không đọc cả kế hoạch (709 xe = ~4 MB mỗi lần)
    const ids = uniq(b.ids)
    const rows = (await fetchAllByIdChunks(ids, c => db.from('dispatch_trip_od').select('*').eq('plan_id', plan.id).in('id', c).order('id'))) as TripOdRow[]
    if (rows.length !== ids.length) return fail(res, 'Có dòng OD không thuộc kế hoạch này (có thể vừa bị người khác chuyển — tải lại trang)', 404)
    const before = await readTrips(plan.id, [...rows.map(o => o.trip_id).filter((x): x is string => !!x), ...(b.to === 'trip' && b.to_trip_id ? [b.to_trip_id] : [])])
    const tripBy = new Map(before.map(t => [t.id, t]))
    for (const o of rows) {
      const src = o.trip_id ? tripBy.get(o.trip_id) : null
      if (src && !EDITABLE_TRIP.includes(statusOf(src))) return fail(res, 409, 'TRIP_NOT_EDITABLE', `Xe ${src.group_code} ${TRIP_STATUS_VI[statusOf(src)]} — không kéo OD ra khỏi xe này ở đây.`)
    }
    const t = now()
    let targetId: string | null = null
    if (b.to === 'trip') {
      const tg = b.to_trip_id ? tripBy.get(b.to_trip_id) : undefined
      if (!tg) return fail(res, 'Xe đích không thuộc kế hoạch này', 400)
      if (!EDITABLE_TRIP.includes(statusOf(tg))) return fail(res, 409, 'TRIP_NOT_EDITABLE', `Xe đích ${tg.group_code} ${TRIP_STATUS_VI[statusOf(tg)]} — không nhận thêm OD ở đây; đổi ở tab Kế hoạch xuất.`)
      // SAI LUẬT GHÉP XE ⇒ CHẶN + hộp thoại (14/10, user: "nếu vượt thì chặn luôn và có popup" → "không chỉ số khách mà còn những cái
      // khác nữa") — trước đó chỉ trộn Loại kho bị chặn, còn lại (số khách · tải · điều kiện · dòng xe được vào…) chỉ cảnh báo xám
      const blocks = await ruleBlocksFor(plan, tg, tg.ods.filter(o => !ids.includes(o.id)), rows)
      if (blocks.length) return ruleFail(res, `Xe ${tg.group_code}: `, blocks)
      targetId = tg.id
    } else if (b.to === 'new') {
      // xe mới: máy chọn dòng xe + ĐVVT theo đúng ba bậc của lượt ghép (người vẫn đổi được)
      const wards = uniq(rows.map(o => o.ward_code).filter((x): x is string => !!x))
      const refs = await loadRefs(plan.warehouse_id, plan.plan_date, wards)
      const sug = suggestVehicle({ ods: [], ...refs, share_actual: {}, params: engineParams(plan) },
        rows.map(o => ({ od: rowAsEngineOd(o), pallets: numOrNull(o.pallets), tons: numOrNull(o.tons), conditions: o.conditions ?? [] })), actualNow(plan, (await readPlanLight(plan.id)).trips))
      // Hoàn tác dựng lại xe đã bỏ (15/10): giữ dòng xe / ĐVVT của xe cũ khi kho còn dùng — không thì như Xe mới
      const r = b.restore
      const fleet = r?.vehicle_model_ids.length && r.vehicle_model_ids.every(id => refs.models.some(m => m.id === id)) ? r.vehicle_model_ids
        : sug.model ? [sug.model.id, ...sug.vehicles.slice(1).map(v => v.model.id)] : []
      const model = fleet.length ? refs.models.find(m => m.id === fleet[0]) ?? null : null
      const carrier = (r?.transport_company_id ? refs.carriers.find(c => c.id === r.transport_company_id) : undefined) ?? sug.carrier ?? null
      // xe mới cũng qua đủ luật ghép xe (14/10) — với dòng xe vừa chọn (không chọn được thì chỉ các luật không phụ thuộc xe)
      const blocks = await ruleBlocksFor(plan, { vehicle_model_id: model?.id ?? null, extra_vehicle_model_ids: fleet.slice(1), allow_mix_categories: r?.allow_mix_categories ?? null, allow_extra_drops: r?.allow_extra_drops === true }, [], rows, { models: refs.models })
      if (blocks.length) return ruleFail(res, 'Xe mới: ', blocks)
      const prefix = engineParams(plan).code_prefix
      const taken = await takenSeqs(prefix)   // đếm cả kế hoạch mảng kia cùng kho×ngày (03/10 tối)
      const seq = r && !taken.has(r.seq) ? r.seq : Math.max(0, ...taken) + 1
      targetId = randomUUID()
      const { error } = await db.from('dispatch_trip').insert({
        id: targetId, plan_id: plan.id, seq, group_code: `${prefix}${seq}`,
        vehicle_model_id: model?.id ?? null, extra_vehicle_model_ids: fleet.slice(1), transport_company_id: carrier?.id ?? null, stops: 0, wards: [],
        detail: asJson({ freight: sug.freight, load: tripLoad(model, 0, 0, null), categories: [], conditions: [], booking_category: null, cluster: 'MANUAL',
          carrier_reasons: carrier?.id === sug.carrier?.id ? sug.reasons : ['Người điều vận chọn'], warnings: sug.warnings, merge_hint: null,
          vehicle_model: model ? { id: model.id, sap_code: model.sap_code, name: model.name, parent_type_name: model.parent_type_name } : null,
          carrier: carrier ? carrierRef(carrier) : null }),
        manual_edited: true, status: 'DRAFT', locked: r?.locked === true, allow_mix_categories: r?.allow_mix_categories ?? null, allow_extra_drops: r?.allow_extra_drops === true, updated_at: t,
      })
      if (error) throw error
    }
    if (b.to === 'remove') {
      const { error } = await db.from('dispatch_trip_od').delete().in('id', ids.slice(0, 300)).eq('plan_id', plan.id)
      if (error) throw error
    } else if (b.to === 'unplan') {
      const { error } = await db.from('dispatch_trip_od').update({ trip_id: null, reviewed_at: null, reviewed_by: null, updated_at: t }).in('id', ids.slice(0, 300)).eq('plan_id', plan.id)
      if (error) throw error
    } else {
      // kéo vào xe / khung chờ của kế hoạch = đơn THUỘC kế hoạch (07/10): dòng Chờ điều nhận mốc, dòng đã có mốc giữ vết cũ
      const fresh = new Set(rows.filter(o => !o.reviewed_at).map(o => o.id))
      // ≤300: zMove chặn. MỘT câu cho mọi dòng (22/12, gói 90): rào DB chặn một dòng (đơn đang trên xe ngày khác) thì không dòng nào sang nửa chừng
      const { error } = await db.from('dispatch_trip_od').update({ trip_id: targetId, updated_at: t }).in('id', ids.slice(0, 300)).eq('plan_id', plan.id)
      if (error) { if (b.to === 'new' && targetId) await dropNewTrip(plan.id, targetId); throw error }
      if (fresh.size) {
        const { error: rErr } = await db.from('dispatch_trip_od').update({ reviewed_at: t, reviewed_by: req.user?.name ?? null }).in('id', [...fresh].slice(0, 300)).eq('plan_id', plan.id)
        if (rErr) throw rErr
      }
    }
    // XE HẾT OD ⇒ BỎ NGAY (15/10, user: "gỡ đơn ra khỏi xe 31 thì phải xoá cả xe — nó vẫn đang treo ở đó") — như Không điều / Ngoài app /
    // kéo về / chuyển từng OD vẫn làm. 25/09 cửa này giữ xe trống để Hoàn tác thả lại đúng xe; nay Hoàn tác dựng lại xe từ `restore`.
    const touched = uniq([...rows.map(o => o.trip_id).filter((x): x is string => !!x), ...(targetId ? [targetId] : [])])
    const read = await readTrips(plan.id, touched)
    const emptied = read.filter(x => !x.ods.length && EDITABLE_TRIP.includes(statusOf(x))).map(x => x.id)
    for (let i = 0; i < emptied.length; i += 300) {
      const { error } = await db.from('dispatch_trip').delete().in('id', emptied.slice(i, i + 300)).eq('plan_id', plan.id)
      if (error) throw error
    }
    // 19/10: xe bị bỏ vì hết đơn cũng là "xoá chuyến" — ghi ai · lúc nào lên tiền tố Số xe (Lịch sử ngày ở tab Kế hoạch)
    if (emptied.length) await logOutboundEvents(read.filter(x => emptied.includes(x.id)).map(x => ({
      group_code: x.group_code, event_type: 'PLAN_TRIP_DISCARDED', source: 'PLAN' as const, actor: actorOf(req),
      detail: `Xe #${x.seq} ${x.group_code} hết đơn sau khi kéo đơn ${b.to === 'pool' ? 'về khung chờ' : b.to === 'unplan' ? 'về Chờ điều' : b.to === 'trip' || b.to === 'new' ? 'sang xe khác' : 'ra khỏi kế hoạch'} ⇒ bỏ xe · DO: ${uniq(rows.filter(o => o.trip_id === x.id).map(o => o.od_number)).join(', ')}`,
    })))
    const hit = read.filter(x => !emptied.includes(x.id))
    await fillMissingVehicles(plan, hit, async () => (await readPlanLight(plan.id)).trips)
    const repriced = await repriceMany(plan, hit)
    if (b.to === 'new' || b.to === 'trip') await planPartlyOpen(plan)   // 16/10: kế hoạch đã xác nhận có thêm xe nháp ⇒ mở một phần
    const sum = await writeSummary(plan)
    // `delta` (bàn ghép xe từ 06/10): trả PHẦN THAY ĐỔI — các xe bị đụng (đủ dòng OD) · dòng về khung chờ · id các dòng vừa chuyển ·
    // tổng kết · dấu phiên bản. Không cờ ⇒ cả kế hoạch như trước (gói QA 61 + bản app cũ còn nằm trong bộ nhớ đệm trình duyệt).
    if (!b.delta) return ok(res, await readPlan(plan.id))
    const st = await planStamp(plan.id)
    const pool_add = b.to === 'pool' || b.to === 'unplan' ? ((await fetchAllByIdChunks(ids, c => db.from('dispatch_trip_od').select('*').eq('plan_id', plan.id).in('id', c).order('id'))) as TripOdRow[]).sort((x, y) => x.od_number.localeCompare(y.od_number)) : []
    return ok(res, { delta: true, trips: repriced, pool_add, removed_od_ids: ids, removed_trip_ids: emptied, summary: sum.summary, updated_at: sum.updated_at, stamp: st?.stamp ?? null, target_trip_id: targetId })
  } catch (e) { return failAny(res, e) }
}

// POST /tms/dispatch/plans/:id/preview-move — xem trước khi thả: xe đích SAU khi nhận các dòng OD này (không ghi gì)
export async function previewMove(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zPreview>
    const got = await loadOpenPlan(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    // mỗi lần rê qua một xe là một lần gọi — chỉ đọc xe đích + các dòng đang kéo (06/10: trước đọc CẢ kế hoạch, 709 xe ⇒ 2–9 s)
    const [tg] = await readTrips(plan.id, [b.to_trip_id])
    if (!tg) return fail(res, 'Xe đích không thuộc kế hoạch này', 400)
    const moving = ((await fetchAllByIdChunks(uniq(b.ids), c => db.from('dispatch_trip_od').select('*').eq('plan_id', plan.id).in('id', c).order('id'))) as TripOdRow[])
      .filter(o => o.trip_id !== tg.id).sort((x, y) => x.od_number.localeCompare(y.od_number))
    const next = { ...tg, ods: [...tg.ods, ...moving] }
    const wh = await loadWarehouse(plan.warehouse_id)
    const wards = uniq(next.ods.map(o => o.ward_code).filter((x): x is string => !!x))
    const [refs, condLabels] = await Promise.all([loadRefs(plan.warehouse_id, plan.plan_date, wards), loadConditionLabels()])
    // xe sẽ sai luật ghép xe (switch Loại kho · số khách · tải · điều kiện · dòng xe được vào · đi xe riêng · kênh — 14/10) ⇒ rê qua là
    // thấy NGAY xe không nhận và vì sao, không phải thả rồi mới biết; cùng hàm cửa thả dùng
    const rb = await ruleBlocksFor(plan, tg, tg.ods, moving, { models: refs.models, condLabels })
    const blocked = rb.length ? rb.map(b => b.message).join(' · ') : null
    const p = computeTripPatch(plan, next, tg.vehicle_model_id, tg.transport_company_id, refs, numOrNull(wh?.dispatch_underload_pct), condLabels)
    const d = p.detail as unknown as Detail
    return ok(res, {
      trip_id: tg.id, pallets: p.pallets, tons: p.tons, stops: p.stops, load_pct: p.load_pct, underload: p.underload, oversize: p.oversize,
      freight_estimated: p.freight_estimated, freight_before: tg.freight_estimated, freight_reason: d.freight.reason, warnings: d.warnings,
      blocked,
    })
  } catch (e) { return failAny(res, e) }
}

// POST /tms/dispatch/plans/:id/fit-check — XE CÒN NHẬN ĐƯỢC ĐƠN KHÔNG (15/10, user: "khung chờ đánh dấu + lọc đơn đang có xe cùng tuyến mà
// chưa lên được; bên bàn có ký hiệu tiếp nhận"; chốt "nhận được" = ĐỦ luật ghép xe). Mỗi cặp (dòng OD, xe) hỏi ĐÚNG hàm của cửa kéo thả
// (`ruleBlocksFor`) ⇒ nhãn xanh trên bàn thì thả chắc chắn qua. Bàn tự chọn cặp (xe cùng tuyến của đơn khung chờ — `routeMatches` ở
// dispatchIssues); cửa này KHÔNG có khái niệm tuyến và KHÔNG ghi gì. Một lời gọi cho cả khung chờ (thân POST, không dính trần URL).
// `kind` (15/10 tối, user: "nhận diện phải theo config"): fit · full (chỉ vướng sức chứa) · off (cấu hình không cho / xe không sửa được ở bàn —
// bàn bỏ xe đó khỏi ký hiệu) — `routeKind`.
export const zFitCheck = z.object({ pairs: z.array(z.object({ row_id: zId, trip_id: zId })).min(1).max(5000) })
export async function fitCheck(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zFitCheck>
    const { data: plan, error } = await db.from('dispatch_plan').select('*').eq('id', String(req.params.id)).maybeSingle()
    if (error) throw error
    if (!plan) return fail(res, 'Không tìm thấy kế hoạch', 404)
    if (!whAllowed(req, plan.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    const rowIds = uniq(b.pairs.map(p => p.row_id)), tripIds = uniq(b.pairs.map(p => p.trip_id))
    const [rows, trips, models, condLabels] = await Promise.all([
      fetchAllByIdChunks(rowIds, c => db.from('dispatch_trip_od').select('*').eq('plan_id', plan.id).in('id', c).order('id')) as Promise<TripOdRow[]>,
      readTrips(plan.id, tripIds), loadModels(plan.warehouse_id), loadConditionLabels(),
    ])
    const rowBy = new Map(rows.map(r => [r.id, r])), tripBy = new Map(trips.map(t => [t.id, t]))
    const open = EDIT_PLAN.includes(plan.status)
    const P = engineParams(plan), follow = P.follow_categories ?? []
    const results: { row_id: string; trip_id: string; fits: boolean; kind: RouteKind; reason: string | null }[] = []
    for (const p of b.pairs) {
      const r = rowBy.get(p.row_id), t = tripBy.get(p.trip_id)
      if (!r || !t) { results.push({ ...p, fits: false, kind: 'off', reason: 'Đơn / xe không còn trên kế hoạch — bàn vừa đổi, tải lại' }); continue }
      const st = statusOf(t)
      if (!open || !EDITABLE_TRIP.includes(st)) { results.push({ ...p, fits: false, kind: 'off', reason: `Xe #${t.seq} ${TRIP_STATUS_VI[st]} — không nhận thêm đơn ở bàn` }); continue }
      if (r.trip_id === t.id) { results.push({ ...p, fits: true, kind: 'fit', reason: null }); continue }
      const blocks = await ruleBlocksFor(plan, t, t.ods, [r], { models, condLabels })
      const main = t.vehicle_model_id ? models.find(m => m.id === t.vehicle_model_id) ?? null : null
      const kind = routeKind(main, t.ods, [r], blocks, { posmFollows: P.allow_mix_categories === false, follow })
      // `fits` = lời của cửa kéo thả (giữ nguyên); đơn chỉ hàng đi kèm lên xe khách khác thì cửa thả vẫn cho nhưng không phải xe của đơn
      const reason = blocks.length ? blocks.map(x => x.message).join(' · ')
        : kind === 'off' ? `Đơn chỉ có hàng đi kèm đơn (${Object.keys((r.cat_load ?? {}) as Record<string, unknown>).join(', ')}) — đi cùng xe với hàng chính của chính khách; xe #${t.seq} không chở khách này` : null
      results.push({ ...p, fits: !blocks.length, kind, reason })
    }
    return ok(res, { results })
  } catch (e) { return failAny(res, e) }
}

// DELETE /tms/dispatch/trips/:id — bỏ một XE TRỐNG khỏi nháp (xe còn OD thì phải kéo OD ra trước)
async function deleteTripInner(req: Request, res: Response) {
  try {
    const got = await loadDraftTrip(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    if (got.trip.ods.length) return fail(res, 409, 'TRIP_NOT_EMPTY', `Xe ${got.trip.group_code} còn ${uniq(got.trip.ods.map(o => o.od_number)).length} OD — kéo OD sang xe khác hoặc về khung chờ trước khi bỏ xe.`)
    const { error } = await db.from('dispatch_trip').delete().eq('id', got.trip.id)
    if (error) throw error
    // 19/10 (user: "lịch sử với xoá chuyến"): xoá xe cũng phải có vết ai · lúc nào — xe không còn trên bàn nên vết đọc ở Lịch sử ngày (tab Kế hoạch)
    await logOutboundEvents([{ group_code: got.trip.group_code, event_type: 'PLAN_TRIP_DELETED', source: 'PLAN', actor: actorOf(req),
      detail: `Xoá xe trống #${got.trip.seq} ${got.trip.group_code} khỏi ${planLabel(got.plan)}` }])
    return ok(res, { id: got.trip.id, deleted: true, _plan: await planAfterWrite(got.plan) })
  } catch (e) { return failAny(res, e) }
}

// POST /tms/dispatch/plans/:id/reoptimize — chạy lại máy ghép cho khung chờ + các xe CHƯA KHOÁ (xe khoá / đã chào / đã vào KH xuất giữ nguyên)
// `ids` (27/09): chỉ ghép CÁC DÒNG OD ĐÃ CHỌN ở khung chờ thành xe mới; mọi xe đang có giữ nguyên.
// (27/09 tối → 06/10: máy ghép MỌI OD ở khung chờ — đơn không đi phải chuyển "Không điều" trước khi bấm.)
// 07/10 (user: "đơn không tick ở lại Chờ điều"): khung chờ tách hai — dòng ĐÃ có mốc reviewed_at thuộc kế hoạch, dòng chưa có = CHỜ ĐIỀU.
// Không cờ ("Tối ưu lại") ⇒ chỉ xe chưa khoá + khung chờ CỦA KẾ HOẠCH, không bao giờ kéo đơn Chờ điều lên xe. `ids` ("Tạo kế hoạch" ở
// Xem đơn · "Ghép phần đã chọn" trên bàn) ⇒ đúng các dòng đó, đặt mốc = đưa vào kế hoạch. `review_all` = cả khung chờ, chỉ còn cho bundle cũ.
// `ids` tối đa 5.000: "Chọn tất cả" ở kho Ba Vì ~3.500 đơn/ngày (thân POST, không dính trần URL).
// `load_bands` / `load_bypass` (01/10): dải tải theo dòng xe cha CHO LƯỢT GHÉP NÀY — ghi vào params kế hoạch (và nhớ cho kho) trước khi máy chạy
export const zReoptimize = z.object({ ids: z.array(zId).min(1).max(5000).optional(), review_all: zBool.optional(), load_bands: zLoadBands.optional(), load_bypass: zBool.optional() })
/** Ghi dải tải / bypass vào params của kế hoạch đang mở (+ nhớ dải cho kho). Trả về true khi có gì đổi. */
async function applyLoadBands(plan: PlanRow, b: { load_bands?: Record<string, LoadBand>; load_bypass?: boolean }, t: string): Promise<boolean> {
  if (b.load_bands === undefined && b.load_bypass === undefined) return false
  const pp = (plan.params ?? {}) as Record<string, unknown>
  const next = { ...pp, ...(b.load_bands !== undefined ? { load_bands: loadBandsOf(b.load_bands) } : {}), ...(b.load_bypass !== undefined ? { load_bypass: b.load_bypass === true } : {}) }
  const { error } = await db.from('dispatch_plan').update({ params: asJson(next), updated_at: t }).eq('id', plan.id)
  if (error) throw error
  plan.params = asJson(next)
  if (b.load_bands !== undefined) await rememberLoadBands(plan.warehouse_id, loadBandsOf(b.load_bands))
  return true
}
async function reoptimizePlanInner(req: Request, res: Response) {
  try {
    const b = (req.body ?? {}) as z.infer<typeof zReoptimize>
    const got = await loadOpenPlan(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    const wh = await loadWarehouse(plan.warehouse_id)
    if (!wh) return fail(res, 'Không tìm thấy kho', 404)
    const bandsChanged = await applyLoadBands(plan, b, now())
    // (08/10) "đường vòng tối đa %" nay thuộc DÒNG XE — `loadRefs` đọc giá trị hiện tại mỗi lượt ghép, không chụp vào kế hoạch
    const full = (await readPlan(plan.id))!
    let redo = full.trips.filter(t => !t.locked && EDITABLE_TRIP.includes(statusOf(t)))
    // 20/10: SO sau ngày đi không tự ghép · 24/10: DO mới cùng dòng SO với đơn đã xuất cũng không
    const kin = b.review_all ? await kinPendingOds(full.pool.map(o => o.od_number)) : new Set<string>()
    let src = b.review_all ? full.pool.filter(o => !lateSo(o, plan.plan_date) && !kin.has(o.od_number)) : full.pool.filter(o => o.reviewed_at)
    if (b.ids) {
      const want = new Set(b.ids)
      src = full.pool.filter(o => want.has(o.id))
      if (src.length !== want.size) return fail(res, 404, 'NOT_IN_POOL', 'Có dòng OD đã chọn không còn ở khung chờ (vừa có người kéo lên xe — tải lại trang)')
      redo = []
    }
    const keep = full.trips.filter(t => !redo.includes(t))
    // dải tải vừa đổi ⇒ xe GIỮ NGUYÊN (khoá / không ghép lại) cũng phải đọc dải mới, kẻo hai xe cạnh nhau hai thước Non tải
    if (bandsChanged) await repriceMany(plan, keep.filter(t => EDITABLE_TRIP.includes(statusOf(t))))
    const odNos = uniq([...redo.flatMap(t => t.ods), ...src].map(o => o.od_number))
    if (!odNos.length) return fail(res, 422, 'NOTHING_TO_OPTIMIZE', 'Không còn OD nào ngoài các xe đã khoá — mở khoá xe hoặc kéo OD về khung chờ trước.')
    const t0 = now()
    const revBy = new Map([...redo.flatMap(x => x.ods).map(o => [o.od_number, { at: o.reviewed_at ?? t0, by: o.reviewed_by }] as const), ...await markReviewed(src, req.user?.name ?? null, t0)])
    const cand = await loadCandidates(wh, plan.plan_date, await planCatCfg(plan), { onlyOds: odNos, skipPlanId: plan.id, ignoreKhvc: letGoRows(full, await editBaseOf(plan.id), redo.map(t => t.id)) })
    const wards = uniq(cand.ods.map(o => o.ward_code).filter((x): x is string => !!x))
    const [refs, condition_labels] = await Promise.all([loadRefs(wh.id, plan.plan_date, wards), loadConditionLabels()])
    // đếm cả kế hoạch mảng kia cùng kho×ngày (03/10 tối); xe sắp làm lại nhả số ⇒ xe mới lấp chỗ trống, liền mạch sau xe giữ nguyên (12/10)
    const seqs = await seqPlan(engineParams(plan).code_prefix, redo.map(t => t.id), odNos.length)
    const result = runDispatch({ ods: cand.ods, ...refs, share_actual: actualNow(plan, keep), condition_labels, params: { ...engineParams(plan), ...seqs }, geo: await engineGeo(wh.id, cand.ods) })
    const t = now()
    const redoIds = redo.map(x => x.id)
    const placed = uniq(result.trips.flatMap(tr => tr.ods.map(o => o.od_number)))
    const tripRows = result.trips.map(tr => ({
      id: randomUUID(), plan_id: plan.id, seq: tr.seq, group_code: tr.group_code,
      vehicle_model_id: tr.vehicle_model?.id ?? null, transport_company_id: tr.carrier?.id ?? null,
      stops: tr.stops, wards: tr.wards, pallets: tr.pallets, tons: tr.tons, load_pct: tr.load.pct, underload: tr.underload, oversize: tr.oversize,
      freight_estimated: tr.freight.total, detail: asJson(tripDetail(tr)), manual_edited: false, status: 'DRAFT',
      extra_vehicle_model_ids: tr.vehicles.slice(1).map(v => v.model.id), updated_at: t,
    }))
    // GHI MỚI TRƯỚC, DỌN CŨ SAU (06/10): Ba Vì 15:28 lượt ghép 3.529 đơn bị cắt 503 QUERY_TIMEOUT ở bước ghi dòng OD — bản cũ đã đưa đơn của
    // xe làm lại về khung chờ, xoá xe, xoá dòng khung chờ của đơn đã xếp TRƯỚC khi ghi dòng mới ⇒ 896 xe rỗng, 3.517 đơn rời kế hoạch.
    // Nay hỏng ở bước ghi xe / dòng mới ⇒ xoá các xe vừa tạo (CASCADE dòng của chúng), kế hoạch về đúng như trước khi bấm. Cùng một đơn
    // nằm tạm hai dòng (cũ + mới) trong lúc ghi là chấp nhận được — không ràng buộc duy nhất nào, bước dọn ngay sau đó gỡ dòng cũ.
    const newTripIds = tripRows.map(r => r.id)
    try {
      for (let i = 0; i < tripRows.length; i += CHUNK) {
        const { error } = await db.from('dispatch_trip').insert(tripRows.slice(i, i + CHUNK))
        if (error) throw error
      }
      await insertOdRows(result.trips.flatMap((tr, i) => tr.ods.map(o => odRow(plan.id, tripRows[i].id, o, cand.meta.get(o.od_number), t, revBy.get(o.od_number) ?? { at: t, by: req.user?.name ?? null }))))
    } catch (e) {
      for (let i = 0; i < newTripIds.length; i += 300) {
        const { error } = await db.from('dispatch_trip').delete().in('id', newTripIds.slice(i, i + 300))
        if (error) console.error('[dispatch] ghép hỏng — dọn xe vừa tạo hỏng', plan.id, error.message)
      }
      throw e
    }
    if (tripRows.length) await planPartlyOpen(plan)   // 16/10: "Tạo kế hoạch" ở chế độ Sửa kế hoạch đã xác nhận ⇒ mở một phần
    // dọn cũ: OD của xe làm lại mà máy KHÔNG xếp được (hoặc đã bị SAP điều / thay) về khung chờ; xoá xe làm lại (CASCADE dòng đã xếp lại
    // ở xe mới); xoá dòng khung chờ của đơn đã lên xe mới
    const placedSet = new Set(placed)
    const backToPool = redo.flatMap(x => x.ods).filter(o => !placedSet.has(o.od_number)).map(o => o.id)
    for (let i = 0; i < backToPool.length; i += 300) {
      const { error } = await db.from('dispatch_trip_od').update({ trip_id: null, updated_at: t }).in('id', backToPool.slice(i, i + 300))
      if (error) throw error
    }
    for (let i = 0; i < redoIds.length; i += 300) {
      const { error } = await db.from('dispatch_trip').delete().in('id', redoIds.slice(i, i + 300))
      if (error) throw error
    }
    for (let i = 0; i < placed.length; i += 300) {
      const { error } = await db.from('dispatch_trip_od').delete().eq('plan_id', plan.id).is('trip_id', null).in('od_number', placed.slice(i, i + 300))
      if (error) throw error
    }
    // Đơn lượt này KHÔNG xếp được (về / ở lại khung chờ) cũng lấy lại BẢN CHỤP cấu hình khách từ lần nạp vừa rồi (15/10 — kênh · đi xe riêng ·
    // số khách · dòng xe được vào): "Tối ưu lại" = áp cấu hình mới cho MỌI đơn nó đụng, không thì kéo tay đơn đó lên xe sẽ hỏi luật theo cấu hình
    // cũ (gói 61 [21k]). Sửa TẠI CHỖ (giữ id dòng — ô người đang tick ở khung chờ còn nguyên), chỉ dòng có cấu hình thật đổi, gom theo giá trị
    // (mỗi bộ cấu hình một câu, chia lô 300). Đơn không còn trong lần nạp (SAP bỏ / thay) giữ dòng cũ cùng cờ của nó.
    type Snap = Pick<TripOdRow, 'channel' | 'separate' | 'max_customers' | 'allowed_models'>
    const fresh = new Map<string, Snap>(cand.ods.filter(o => !placedSet.has(o.od_number)).map(o => [o.od_number,
      { channel: o.channel ?? null, separate: o.separate === true, max_customers: o.max_customers ?? null, allowed_models: o.allowed_models ?? null }]))
    const groups = new Map<string, { patch: Snap; ids: string[] }>()
    for (const r of [...redo.flatMap(x => x.ods), ...src]) {
      const f = fresh.get(r.od_number)
      if (!f || (r.channel === f.channel && r.separate === f.separate && r.max_customers === f.max_customers && JSON.stringify(r.allowed_models) === JSON.stringify(f.allowed_models))) continue
      const k = JSON.stringify(f), g = groups.get(k) ?? { patch: f, ids: [] }
      g.ids.push(r.id); groups.set(k, g)
    }
    for (const g of groups.values()) for (let i = 0; i < g.ids.length; i += 300) {
      const { error } = await db.from('dispatch_trip_od').update({ ...g.patch, updated_at: t }).in('id', g.ids.slice(i, i + 300))
      if (error) throw error
    }
    // kế hoạch chưa có mốc máy lập (bước Xem đơn đi trước) ⇒ lần ghép đầu là mốc để dải chỉ số so người sửa với máy
    const pp = (plan.params ?? {}) as Record<string, unknown>
    // CẬN DƯỚI BẮT BUỘC (07/10): OD máy không tạo xe vì dưới Tối thiểu % ở lại khung chờ — `params.under_min[od]` = xe máy định dùng · % ·
    // mức · số OD của lô, bàn in chip. Lượt này thay mục của MỌI OD vừa ghép (lên xe rồi thì hết chip); OD ngoài lượt giữ mục cũ.
    // 07/10 (cùng khuôn): OD lớn hơn xe lớn nhất mà loại xe không được ghép nhiều xe ⇒ `params.too_big[od]` = xe · % tải · trần
    const under = result.unplanned.filter(u => u.code === 'UNDER_MIN' && u.under)
    const tooBig = result.unplanned.filter(u => u.code === 'TOO_BIG' && u.too_big)
    const odSet = new Set(odNos)
    const prevUnder = (pp.under_min ?? {}) as Record<string, UnderMin>
    const prevBig = (pp.too_big ?? {}) as Record<string, TooBig>
    const hadUnder = Object.keys(prevUnder).some(od => odSet.has(od)), hadBig = Object.keys(prevBig).some(od => odSet.has(od))
    const keepOthers = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([od]) => !odSet.has(od)))
    const params2 = {
      ...pp,
      ...(pp.baseline == null ? { baseline: { trips: result.summary.trips, freight_total: result.summary.freight_total, pallets: result.summary.pallets, underload: result.summary.underload, unpriced: result.summary.unpriced } } : {}),
      ...(under.length || hadUnder ? { under_min: { ...keepOthers(prevUnder), ...Object.fromEntries(under.map(u => [u.od_number, u.under!])) } } : {}),
      ...(tooBig.length || hadBig ? { too_big: { ...keepOthers(prevBig), ...Object.fromEntries(tooBig.map(u => [u.od_number, u.too_big!])) } } : {}),
    }
    if (pp.baseline == null || under.length || hadUnder || tooBig.length || hadBig) {
      const { error } = await db.from('dispatch_plan').update({ params: asJson(params2), updated_at: t }).eq('id', plan.id)
      if (error) throw error
      plan.params = asJson(params2)
    }
    await writeSummary(plan)
    return ok(res, { ...(await readPlan(plan.id)), reoptimized: { trips: result.trips.length, kept: keep.length, left_in_pool: odNos.length - placed.length, under_min: under.length, too_big: tooBig.length } })
  } catch (e) { return failAny(res, e) }
}

// ── PATCH /tms/dispatch/plans/:id/params — dải tải / bypass đổi NGAY TRÊN BÀN (01/10, user: "config chọn xong hiện lên bàn") ────
// Không ghép lại: mọi xe nháp tính lại % tải · Non tải · vượt theo dải mới (cùng `computeTripPatch` của mọi cửa sửa tay).
async function updatePlanParamsInner(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zPlanParams>
    const got = await loadOpenPlan(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    await applyLoadBands(plan, b, now())
    const full = (await readPlan(plan.id))!
    await repriceMany(plan, full.trips.filter(t => EDITABLE_TRIP.includes(statusOf(t))))
    await writeSummary(plan)
    return ok(res, await readPlan(plan.id))
  } catch (e) { return failAny(res, e) }
}

/** Tình trạng SỐNG của các OD trong kế hoạch so với ZSD02 hiện tại — cờ "cần xử lý" phát sinh SAU khi lập:
 *  SAP đã thay OD (sửa SO) · SAP đã bỏ OD · đã xuất kho · SAP đã điều cho ĐVVT khác · đã có người đưa vào Kế hoạch xuất. */
// KIN_SHIPPED (03/10, user chốt (b)): OD mới cùng dòng SO với OD cũ ĐÃ ĐI (phả hệ AFTER_POST chưa giải quyết, OD cũ còn ở Kế hoạch xuất) —
// rào DB không cho OD mới đi ngày khác tới khi người bấm "Xác nhận đơn bổ sung" (ghi resolved_* vào od_lineage). Cờ CỨNG: chặn Xác nhận.
type OdFlag = { od_number: string; kind: 'REPLACED' | 'GONE' | 'SHIPPED' | 'SAP_ASSIGNED' | 'IN_PLAN' | 'CHANGED' | 'KIN_SHIPPED' | 'WH_SCANNED'; info: string | null; replaced_by?: string | null; replaced_all?: string[] }
/** HÀNG ĐÃ QUÉT bên Xuất kho trên chuyến của xe mà bàn đã RÚT (17/10): od_number → Số xe cũ + số đã quét. Chuyến `plan_dropped` cùng kho ×
 *  ngày xuất của kế hoạch (nhỏ — vài xe). Dùng cho cờ WH_SCANNED ở /sync (bàn tô đỏ xe mang đơn) và gác Xác nhận SCANNED_OD_REMOVED. */
async function scannedOnDroppedTrips(full: Pick<FullPlan, 'warehouse_id' | 'plan_date'>): Promise<Map<string, { group_code: string; scanned: number }>> {
  const out = new Map<string, { group_code: string; scanned: number }>()
  const { data: dropped, error } = await db.from('GroupDeliveryOrder').select('id, group_code').eq('warehouse_id', full.warehouse_id).eq('plan_dropped', true).eq('delivery_date', full.plan_date).limit(500)
  if (error) throw error
  if (!dropped?.length) return out
  const gcByGdo = new Map(dropped.map(g => [g.id, g.group_code]))
  const dos = (await fetchAllByIdChunks([...gcByGdo.keys()], c => db.from('OutboundDelivery').select('id, gdo_id').in('gdo_id', c).order('id'))) as { id: string; gdo_id: string }[]
  if (!dos.length) return out
  const gcByDo = new Map(dos.map(d => [d.id, gcByGdo.get(d.gdo_id)!]))
  const items = (await fetchAllByIdChunks(dos.map(d => d.id), c => db.from('OutboundItem').select('do_id, cartons_scanned, od_refs').in('do_id', c).gt('cartons_scanned', 0).order('id'))) as { do_id: string; cartons_scanned: number | string | null; od_refs: { od_number?: string | null }[] | null }[]
  for (const it of items) for (const r of (Array.isArray(it.od_refs) ? it.od_refs : [])) {
    if (!r?.od_number) continue
    const cur = out.get(r.od_number)
    out.set(r.od_number, { group_code: gcByDo.get(it.do_id)!, scanned: (cur?.scanned ?? 0) + (Number(it.cartons_scanned) || 0) })
  }
  return out
}
/** BÊN XUẤT ĐÃ LÀM GÌ trên chuyến của các xe đã chốt (23/10, user: "trên bàn cần thể hiện đơn nào không thể xoá được (màu sắc) — đã có đơn thực
 *  thi rồi thì chỉ xoá được những đơn chưa thực thi"): trạng thái chuyến + từng OD đã quét / đang giữ nhặt lẻ (theo `od_refs` của dòng hàng —
 *  dòng gộp nhiều OD cùng khách cùng mã thì mọi OD của dòng đó tính là đã thực thi: thà khoá nhầm còn hơn cho xoá đơn đang có hàng). */
type TripWork = { group_code: string; status: string; scanned: number; loose_held: boolean }
type OdWork = { od_number: string; group_code: string; done: number }
async function outboundWorkOf(gcs: string[]): Promise<{ trips: TripWork[]; ods: OdWork[] }> {
  if (!gcs.length) return { trips: [], ods: [] }
  const gdos = (await fetchAllByIdChunks(uniq(gcs), c => db.from('GroupDeliveryOrder').select('id, group_code, status').in('group_code', c).eq('plan_dropped', false).order('id'))) as { id: string; group_code: string; status: string }[]
  if (!gdos.length) return { trips: [], ods: [] }
  const gcOf = new Map(gdos.map(g => [g.id, g.group_code]))
  const dos = (await fetchAllByIdChunks([...gcOf.keys()], c => db.from('OutboundDelivery').select('id, gdo_id').in('gdo_id', c).order('id'))) as { id: string; gdo_id: string }[]
  const gcByDo = new Map(dos.map(d => [d.id, gcOf.get(d.gdo_id)!]))
  const items = dos.length ? (await fetchAllByIdChunks(dos.map(d => d.id), c => db.from('OutboundItem').select('id, do_id, cartons_scanned, od_refs').in('do_id', c).order('id'))) as { id: string; do_id: string; cartons_scanned: number | string | null; od_refs: { od_number?: string | null }[] | null }[] : []
  const loose = items.length ? (await fetchAllByIdChunks(items.map(i => i.id), c => db.from('OutboundScanEntry').select('item_id, cartons_scanned')
    .eq('is_loose_picking', true).eq('loose_confirmed', false).gt('cartons_scanned', 0).in('item_id', c).order('id'))) as { item_id: string; cartons_scanned: number | string }[] : []
  const looseBy = new Map<string, number>()
  for (const l of loose) looseBy.set(l.item_id, (looseBy.get(l.item_id) ?? 0) + Number(l.cartons_scanned))
  const tw = new Map(gdos.map(g => [g.group_code, { group_code: g.group_code, status: g.status, scanned: 0, loose_held: false } as TripWork]))
  const ow = new Map<string, OdWork>()
  for (const it of items) {
    const gc = gcByDo.get(it.do_id)!, sc = Number(it.cartons_scanned) || 0, lh = looseBy.get(it.id) ?? 0
    const w = tw.get(gc)!
    w.scanned += sc; if (lh > 0) w.loose_held = true
    if (sc + lh <= 0) continue
    for (const r of (Array.isArray(it.od_refs) ? it.od_refs : [])) {
      if (!r?.od_number) continue
      const cur = ow.get(r.od_number)
      ow.set(r.od_number, { od_number: r.od_number, group_code: gc, done: (cur?.done ?? 0) + sc + lh })
    }
  }
  return { trips: [...tw.values()], ods: [...ow.values()] }
}
/** Bản chụp của OD trên kế hoạch (chữ ký dòng hàng + ghi chú) — để biết SAP đã SỬA cùng OD đó sau khi người xem. */
// ship_to (08/10, user chốt "cờ Cần xử lý"): SAP đổi KHÁCH GIAO của cùng OD sau khi chụp ⇒ xe đang chở tới khách cũ
type OdSnap = { sig: string | null; note: string | null; ship_to?: string | null }
const snapsOf = (rows: TripOdRow[]) => new Map(rows.map(o => [o.od_number, { sig: o.sap_sig, note: o.note, ship_to: o.ship_to_code }] as const))
const normShipTo = (s: string | null | undefined) => String(s ?? '').trim().toUpperCase()
async function odFlags(odNos: string[], ownGroupCodes: string[], snaps: Map<string, OdSnap> = new Map(), slocs: string[] = []): Promise<OdFlag[]> {
  if (!odNos.length) return []
  const [rows, khvc, kin] = await Promise.all([
    fetchAllByIdChunks(odNos, c => db.from('erp_outbound_orders').select('od_number, od_item, material_code, qty_base, note_delivery, storage_location, delivery_date, flow, sync_status, replaced_by_od, sap_dispatch_status, mat_doc, qty_issued_base, dvvt_raw, license_plate, ship_to_code').in('od_number', c).order('od_number')) as Promise<(SigRow & { od_number: string; note_delivery: string | null; ship_to_code: string | null; storage_location: string | null; delivery_date: string | null; flow: string | null; sync_status: string | null; replaced_by_od: string | null; sap_dispatch_status: string | null; mat_doc: string | null; qty_issued_base: number | string | null; dvvt_raw: string | null; license_plate: string | null })[]>,
    fetchAllByIdChunks(odNos, c => db.from('khvc_lines').select('do_no, group_code').in('do_no', c).neq('sync_status', 'OBSOLETE').order('do_no')) as Promise<{ do_no: string; group_code: string }[]>,
    fetchAllByIdChunks(odNos, c => db.from('od_lineage').select('old_od, new_od').eq('kind', 'AFTER_POST').is('resolved_at', null).in('new_od', c).order('new_od')) as Promise<{ old_od: string; new_od: string }[]>,
  ])
  // OD cũ của cạnh AFTER_POST còn ở Kế hoạch xuất ⇒ rào DB chặn OD mới đi ngày khác (kiểm trên cả họ)
  const kinOld = uniq(kin.map(e => e.old_od))
  const kinKhvc = kinOld.length ? (await fetchAllByIdChunks(kinOld, c => db.from('khvc_lines').select('do_no, group_code, export_date').in('do_no', c).neq('sync_status', 'OBSOLETE').order('do_no'))) as { do_no: string; group_code: string; export_date: string | null }[] : []
  const by = new Map<string, typeof rows>()
  for (const r of rows) { const l = by.get(r.od_number) ?? []; l.push(r); by.set(r.od_number, l) }
  const out: OdFlag[] = []
  for (const od of odNos) {
    const rs = by.get(od) ?? []
    const live = rs.filter(r => r.sync_status !== 'OBSOLETE')
    if (!live.length) {
      const rep = rs.find(r => r.replaced_by_od)?.replaced_by_od ?? null
      out.push(rep ? { od_number: od, kind: 'REPLACED', info: `SAP thay bằng ${rep}`, replaced_by: rep } : { od_number: od, kind: 'GONE', info: 'SAP đã bỏ OD này' })
      continue
    }
    const k = khvc.find(x => x.do_no === od && !ownGroupCodes.includes(x.group_code))
    if (k) { out.push({ od_number: od, kind: 'IN_PLAN', info: `đã có trong Kế hoạch xuất (${k.group_code})` }); continue }
    const kk = kin.filter(e => e.new_od === od).map(e => kinKhvc.find(x => x.do_no === e.old_od)).find(Boolean)
    if (kk) { out.push({ od_number: od, kind: 'KIN_SHIPPED', info: `cùng dòng SO với DO ${kk.do_no} đã xuất${kk.export_date ? ` ngày ${dmyOf(kk.export_date)}` : ''} (xe ${kk.group_code}) — có thể chính là phần đã đi mang số mới; quyết ở tab Cần xử lý: "Phần đã đi" hoặc "Giao thêm"` }); continue }
    // CÙNG OD mà SAP sửa (SL / dòng hàng / ghi chú giao hàng) sau khi chụp — kế hoạch đang tính tải + cước theo bản CŨ.
    // Xét TRƯỚC hai cờ tham chiếu bên dưới (02/10, gói 61 [10m] bắt): từ 03/10 SHIPPED / SAP_ASSIGNED không chặn Xác nhận nữa,
    // nên nếu để chúng `continue` trước thì một OD vừa "SAP đã gắn xe" vừa "SAP đã sửa số lượng" lọt qua cổng với tải cũ.
    const snap = snaps.get(od)
    if (snap?.sig) {
      const active = inSlocs(live.filter(r => r.sync_status === 'ACTIVE'), slocs)
      const mine = loadableLines(active)   // ĐÚNG tập dòng lúc chụp (loadCandidates): Sloc của kho + chỉ dòng lên xe được
      const qty = odSig(mine) !== snap.sig, cur = noteOf(mine), note = (cur ?? '') !== (snap.note ?? '')
      // khách giao: chỉ kết luận khi SAP mang ĐÚNG MỘT ship-to cho OD (nhiều giá trị = dữ liệu lẫn, không đoán)
      const shipNow = uniq(mine.map(r => normShipTo(r.ship_to_code)).filter(Boolean))
      const ship = !!normShipTo(snap.ship_to) && shipNow.length === 1 && shipNow[0] !== normShipTo(snap.ship_to)
      if (qty || note || ship) { out.push({ od_number: od, kind: 'CHANGED', info: [qty ? 'SAP đã sửa số lượng / dòng hàng' : null, note ? `ghi chú giao hàng đổi thành «${cur ?? 'trống'}»` : null, ship ? `SAP đổi khách giao ${normShipTo(snap.ship_to)} → ${shipNow[0]}` : null].filter(Boolean).join(' · ') }); continue }
    }
    const sh = live.find(r => (r.mat_doc && String(r.mat_doc).trim()) || Number(r.qty_issued_base ?? 0) > 0)
    // 25/10 (user): nhãn "Posted" — chỉ là tình trạng SAP; "đã xuất" chỉ tính theo chuyến Xuất kho hoàn thành trong app
    if (sh) { out.push({ od_number: od, kind: 'SHIPPED', info: `đã post trong SAP${sh.mat_doc ? ` (Mat Doc ${sh.mat_doc})` : ''} — chỉ là tình trạng SAP; đơn đã xuất hay chưa tính theo chuyến Xuất kho hoàn thành trong app` }); continue }
    const as = live.find(r => r.sap_dispatch_status === 'ASSIGNED')
    if (as) out.push({ od_number: od, kind: 'SAP_ASSIGNED', info: `SAP đã điều: ${[as.dvvt_raw, as.license_plate].filter(Boolean).join(' · ') || 'đã điều phối'}` })
  }
  // 24/10: SAP tách 1 → N ⇒ bàn hiện một nút "Thay bằng …" cho TỪNG DO thay (người chọn DO nào ở lại xe, DO còn lại về Chờ điều)
  const repOds = out.filter(f => f.kind === 'REPLACED').map(f => f.od_number)
  if (repOds.length) {
    const all = await replacementsOf(repOds)
    for (const f of out) if (f.kind === 'REPLACED') { const l = all.get(f.od_number) ?? []; if (l.length > 1) { f.replaced_all = l; f.info = `SAP tách thành ${l.join(', ')}` } }
  }
  return out
}

/** Đơn người đã KÉO từ kế hoạch này sang kế hoạch khác (`params.pulled_away`) mà còn nằm ở một kế hoạch mở của kho — /sync và Nạp OD
 *  mới của kế hoạch này KHÔNG coi là "OD mới" (04/10, giả lập hai ngày: kéo 4 đơn từ nháp 05/10 sang 06/10 xong, 05/10 báo chính 4 đơn
 *  đó là "OD mới", bấm Nạp là kéo ngược về). Bên kia bỏ kế hoạch / đơn rời đó thì đơn lại là việc của mọi bàn. */
async function pulledAwayHeld(plan: { id: string; warehouse_id: string; params: unknown }): Promise<Set<string>> {
  const notes = ((plan.params ?? {}) as { pulled_away?: { od_number?: unknown }[] }).pulled_away ?? []
  const ods = uniq(notes.map(p => p?.od_number).filter((x): x is string => typeof x === 'string'))
  if (!ods.length) return new Set()
  const rows = (await fetchAllByIdChunks(ods, c => db.from('dispatch_trip_od').select('od_number, plan_id').in('od_number', c).neq('plan_id', plan.id).order('id'))) as { od_number: string; plan_id: string }[]
  const planIds = uniq(rows.map(r => r.plan_id))
  if (!planIds.length) return new Set()
  const plans = (await fetchAllByIdChunks(planIds, c => db.from('dispatch_plan').select('id').in('id', c).eq('warehouse_id', plan.warehouse_id).in('status', OPEN_PLAN).order('id'))) as { id: string }[]
  const open = new Set(plans.map(p => p.id))
  return new Set(rows.filter(r => open.has(r.plan_id)).map(r => r.od_number))
}

// GET /tms/dispatch/plans/:id/sync — cờ sống của OD trong kế hoạch + số OD MỚI (ZSD02 vừa nạp) chưa có trong kế hoạch
export async function planSync(req: Request, res: Response) {
  try {
    step(res, 'đọc kế hoạch')
    let full = await readPlan(String(req.params.id))
    if (!full) return fail(res, 'Không tìm thấy kế hoạch', 404)
    if (!whAllowed(req, full.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    step(res, 'tự chữa xe ↔ Kế hoạch xuất (RPC dispatch_trip_khvc_heal)')
    // TỰ CHỮA xe ↔ Kế hoạch xuất (11/10, RPC 20261011a): xe nháp mà Số xe đã có dòng Kế hoạch xuất ⇒ CONFIRMED (đua Xác nhận ∥ kéo OD
    // của bản cũ, hoặc bất kỳ đường nào về sau); xe CONFIRMED hết dòng (Số xe bị xoá ở tab Kế hoạch xuất) ⇒ về NHÁP. Bàn hỏi /sync
    // mỗi 120 s và sau mỗi lần đổi đầu vào ⇒ người dùng thấy đúng trạng thái mà không cần ai tay sửa DB.
    const { data: healRaw, error: hErr } = await db.rpc('dispatch_trip_khvc_heal', { p_plan_id: full.id })
    if (hErr) throw hErr
    const healed = (healRaw ?? { to_confirmed: 0, to_draft: 0 }) as { to_confirmed: number; to_draft: number }
    if (full.status !== 'DISCARDED' && (healed.to_confirmed || healed.to_draft)) {
      await syncPlanStatus(full as PlanRow, null)
      await writeSummary(full as PlanRow)
      full = (await readPlan(full.id)) ?? full
    }
    if (!EDIT_PLAN.includes(full.status)) return ok(res, { flags: [], new_ods: 0, healed, work: { trips: [], ods: [] } })   // 16/10: kế hoạch đã xác nhận ở chế độ Sửa vẫn cần cờ SAP + đơn mới
    // 23/10: xe đã chốt (kể cả đang mở khoá sửa) — Số xe của mọi xe chưa bỏ; Số xe chưa có chuyến thì outboundWorkOf tự bỏ qua
    const ownGcs = full.trips.filter(t => statusOf(t) !== 'DISCARDED').map(t => t.group_code)
    const live = full.trips.filter(t => EDITABLE_TRIP.includes(statusOf(t)) || statusOf(t) === 'TENDERED')
    const liveRows = [...live.flatMap(t => t.ods), ...full.pool]
    const odNos = uniq(liveRows.map(o => o.od_number))
    const wh = await loadWarehouse(full.warehouse_id)
    // OD MỚI đếm trong SQL (RPC dispatch_new_ods, 03/10 — quota egress): bản cũ loadCandidates(countOnly) kéo cả ZSD02
    // ZSD02 của plant (Ba Vì 9.094 dòng = 4 MB) về backend mỗi 120 s cho MỖI bàn đang mở, chỉ để lọc ra vài số OD.
    // Ba câu chạy song song ⇒ 503 ghi tên cả cụm; câu nặng duy nhất đo được là dispatch_new_ods (11/10: 6,8 s trước chỉ mục phủ 20261011b).
    // 24/10 (rà chuỗi điều vận): xe ĐÃ CHỐT cũng phải thấy khi SAP thay / bỏ / sửa số lượng đơn của nó — trước chỉ xe nháp có cờ, nên SAP tăng
    // số lượng trên xe đã chốt thì kho tự cập nhật dòng hàng mà bàn không báo, không ai kiểm lại tải. Thấy cờ ⇒ mở khoá xe → "Cập nhật theo SAP"
    // → Lưu (cửa Lưu kiểm luật ghép xe / tải như mọi lần). Chỉ ba loại cờ đó — cờ tham chiếu (đã post / SAP gắn xe) trên xe đã chốt là nhiễu.
    const savedRows = full.trips.filter(t => statusOf(t) === 'CONFIRMED').flatMap(t => t.ods)
    const savedOds = uniq(savedRows.map(o => o.od_number)).filter(od => !odNos.includes(od))
    step(res, 'cờ sống của OD + đếm OD mới (RPC dispatch_new_ods)')
    const [flags, freshRaw, pulled, whScanned, work, savedFlags] = await Promise.all([
      // Số xe CỦA kế hoạch này (23/10: kể cả xe đã chốt đang mở khoá — Kế hoạch xuất còn dòng của nó tới khi Lưu) không làm OD thành "đã điều"
      odFlags(odNos, ownGcs, snapsOf(liveRows), slocsOf(wh)),
      wh?.sap_plant
        // ngày giao không quyết (05/10 khuya, 20261005f — cùng luật loadCandidates); p_from / p_to hàm không còn đọc
        ? db.rpc('dispatch_new_ods', { p_plant: wh.sap_plant, p_from: null, p_to: full.plan_date, p_day: full.plan_date,
            p_slocs: slocsOf(wh), p_warehouse_id: wh.id, p_plan_id: full.id, p_segment: full.segment }).then(r => { if (r.error) throw r.error; return (r.data ?? []) as unknown as string[] })
        : Promise.resolve([] as string[]),
      pulledAwayHeld(full),
      scannedOnDroppedTrips(full),
      outboundWorkOf(ownGcs),
      odFlags(savedOds, ownGcs, snapsOf(savedRows), slocsOf(wh)).then(fs => fs.filter(f => f.kind === 'REPLACED' || f.kind === 'GONE' || f.kind === 'CHANGED')),
    ])
    flags.push(...savedFlags)
    // 17/10: đơn có hàng ĐÃ QUÉT trên chuyến của xe đã rút ⇒ cờ WH_SCANNED (bàn tô đỏ xe mang đơn; về đúng xe cũ thì Xác nhận sống lại chuyến)
    const flagged = new Set(flags.map(f => f.od_number))
    for (const od of odNos) { const s = whScanned.get(od); if (s && !flagged.has(od)) flags.push({ od_number: od, kind: 'WH_SCANNED', info: `kho đã quét ${s.scanned} (base) trên chuyến ${s.group_code} đã rút — về lại xe đó rồi Xác nhận, hoặc thủ kho trả hàng` }) }
    const inPlan = new Set([...full.trips.flatMap(t => t.ods), ...full.pool].map(o => o.od_number))
    for (const u of (full.unplanned ?? []) as { od_number?: string }[]) if (u?.od_number) inPlan.add(u.od_number)   // máy đã thấy, không đo được tải
    const fresh = freshRaw.filter(od => !inPlan.has(od) && !pulled.has(od))
    return ok(res, { flags, new_ods: fresh.length, new_od_numbers: fresh.slice(0, 50), healed, work })
  } catch (e) { return failAny(res, e) }
}

// POST /tms/dispatch/plans/:id/refresh-pool — nạp OD mới (ZSD02 vừa về, lũy tiến) vào KHUNG CHỜ của kế hoạch
// `review_all` (16/10 tối, nút "Sửa" kế hoạch đã xác nhận — user: "khi sửa thì đơn chờ phải là mới nhất"): mọi dòng Chờ điều của kế hoạch
// (cũ lẫn vừa nạp) nhận mốc reviewed_at ⇒ hiện ngay ở khung chờ trên bàn, không phải sang Xem đơn tick từng đơn
export const zRefreshPool = z.object({ review_all: z.boolean().optional() })
async function refreshPoolInner(req: Request, res: Response) {
  try {
    const b = (req.body ?? {}) as z.infer<typeof zRefreshPool>
    const got = await loadOpenPlan(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    const wh = await loadWarehouse(plan.warehouse_id)
    if (!wh) return fail(res, 'Không tìm thấy kho', 404)
    // 12/10: cửa này tự chạy khi /sync báo OD mới; thử trên nháp 3.529 đơn Chờ điều gặp 503 quá hạn — nêu TÊN BƯỚC như Xác nhận / Mở lại (C79)
    step(res, 'đọc kế hoạch')
    const full = (await readPlan(plan.id))!
    const inPlan = new Set([...full.trips.flatMap(t => t.ods), ...full.pool].map(o => o.od_number))
    step(res, 'nạp đơn chưa đi từ ZSD02 (loadCandidates) + dấu đã kéo đi')
    const [cand, pulled] = await Promise.all([
      loadCandidates(wh, plan.plan_date, await getDispatchCategoryConfig(), { skipPlanId: plan.id, segment: plan.segment as Segment, ignoreKhvc: letGoRows(full, await editBaseOf(plan.id)) }),
      pulledAwayHeld(plan),
    ])
    const fresh = cand.ods.filter(o => !inPlan.has(o.od_number) && !pulled.has(o.od_number))
    const loadable = fresh.filter(o => LOADABLE_FLOW.has(o.flow) && o.lines.length)
    const t = now()
    // OD mới về vào khung chờ = tab Điều (user chốt 28/09: tự vào, gắn nhãn "Mới"). `fresh_ods` = OD về SAU khi lập kế hoạch
    // mà còn nằm khung chờ — nhãn tự hết khi OD lên xe; OD đã rời khung chờ thì lần nạp sau bỏ khỏi danh sách.
    step(res, `ghi ${loadable.length} dòng OD mới vào khung chờ`)
    await insertOdRows(loadable.map(o => odRow(plan.id, null, wholeOd(o), cand.meta.get(o.od_number), t, null)))
    // Sửa kế hoạch: mọi dòng Chờ điều (cũ + vừa nạp) vào khung chờ — lọc theo kế hoạch, không theo danh sách id (không dính trần URL)
    // 20/10 (user: "upload ngày mới rồi Sửa ngày cũ + Tối ưu ⇒ đơn ngày mới nhảy vào ngày cũ"): SO tạo SAU ngày đi hàng ở lại Chờ điều —
    // không nhận mốc, Tối ưu lại không đụng; chỉ tick / kéo tay (đơn bù). `late_skipped` để màn nói rõ.
    const isLate = (so: string | null) => !!so && (vnDayOf(so) ?? '') > plan.plan_date
    const late_skipped = b.review_all ? full.pool.filter(o => !o.reviewed_at && lateSo(o, plan.plan_date)).length + loadable.filter(o => isLate(cand.meta.get(o.od_number)?.so_created_at ?? null)).length : 0
    let reviewed = b.review_all ? full.pool.filter(o => !o.reviewed_at).length + loadable.length - late_skipped : 0
    if (b.review_all) {
      step(res, `đưa ${reviewed} dòng Chờ điều vào khung chờ`)
      const { error } = await db.from('dispatch_trip_od').update({ reviewed_at: t, reviewed_by: req.user?.name ?? null, updated_at: t })
        .eq('plan_id', plan.id).is('trip_id', null).is('reviewed_at', null).or(`so_created_date.is.null,so_created_date.lte.${plan.plan_date}`)
      if (error) throw error
      // "Không liên quan" CỦA CHÍNH NGƯỜI BẤM (dấu riêng từng người, tab Xem đơn) ở lại Chờ điều — tự soi 16/10 tối: bản đầu kéo cả chúng
      // lên khung chờ. Gỡ mốc vừa ghi (đúng mốc t) theo lô 300; thường rỗng ⇒ không thêm request
      const { data: hid, error: hErr } = await db.from('dispatch_od_hidden').select('od_number').eq('plan_id', plan.id).eq('user_id', userKey(req)).limit(1000)
      if (hErr) throw hErr
      // 24/10: DO mới cùng dòng SO với đơn ĐÃ XUẤT (chờ người quyết "Phần đã đi" / "Giao thêm") cũng ở lại Chờ điều
      const kin = await kinPendingOds(uniq([...full.pool.map(o => o.od_number), ...loadable.map(o => o.od_number)]))
      const hidden = uniq([...(hid ?? []).map(x => x.od_number), ...kin])
      for (let i = 0; i < hidden.length; i += 300) {
        const { data: back, error: bErr } = await db.from('dispatch_trip_od').update({ reviewed_at: null, reviewed_by: null, updated_at: t })
          .eq('plan_id', plan.id).is('trip_id', null).eq('reviewed_at', t).in('od_number', hidden.slice(i, i + 300)).select('id')
        if (bErr) throw bErr
        reviewed -= (back ?? []).length
      }
    }
    const prev = (plan.params ?? {}) as Record<string, unknown>
    const inPool = new Set(full.pool.map(o => o.od_number))
    const fresh_ods = uniq([...((prev.fresh_ods ?? []) as string[]).filter(od => inPool.has(od)), ...loadable.map(o => o.od_number)])
    step(res, 'ghi tham số kế hoạch (excluded · config_gaps · fresh_ods)')
    const params = { ...prev, excluded: cand.excluded, config_gaps: { ...cand.gaps, no_drops: dropGaps(cand.ods, (await loadRefs(plan.warehouse_id, plan.plan_date, [])).models) }, fresh_ods }
    const { error } = await db.from('dispatch_plan').update({ params: asJson(params), updated_at: t }).eq('id', plan.id)
    if (error) throw error
    step(res, 'tổng kết kế hoạch')
    await writeSummary({ ...plan, params: asJson(params) })
    step(res, 'đọc lại kế hoạch để trả về')
    return ok(res, { ...(await readPlan(plan.id)), refreshed: { added: loadable.length, skipped_not_loadable: fresh.length - loadable.length, reviewed, late_skipped } })
  } catch (e) { return failAny(res, e) }
}

// POST /tms/dispatch/plans/:id/replace-od — OD cũ bị SAP thay (sửa SO) ⇒ đưa OD MỚI vào đúng chỗ của OD cũ (xe hoặc khung chờ)
async function replaceOdInner(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zReplaceOd>
    const got = await loadOpenPlan(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    const wh = await loadWarehouse(plan.warehouse_id)
    if (!wh) return fail(res, 'Không tìm thấy kho', 404)
    const full = (await readPlan(plan.id))!
    const all = [...full.trips.flatMap(t => t.ods), ...full.pool]
    const olds = all.filter(o => o.od_number === b.od_number)
    if (!olds.length) return fail(res, 'OD không nằm trong kế hoạch này', 404)
    const tripId = olds[0].trip_id
    const tr = tripId ? full.trips.find(x => x.id === tripId) : null
    if (tr && !SAP_SYNC_TRIP.includes(statusOf(tr))) return fail(res, 409, 'TRIP_NOT_EDITABLE', `Xe ${tr.group_code} ${TRIP_STATUS_VI[statusOf(tr)]} — không thay OD ở đây.`)
    const cands = (await replacementsOf([b.od_number])).get(b.od_number) ?? []
    if (!cands.length) return fail(res, 422, 'NOT_REPLACED', `OD ${b.od_number} chưa được SAP thay bằng OD nào (ZSD02 chưa có OD mới cho dòng SO này).`)
    if (b.new_od && !cands.includes(b.new_od)) return fail(res, 422, 'NOT_A_REPLACEMENT', `${b.new_od} không phải DO SAP tạo thay cho ${b.od_number} (DO thay: ${cands.join(', ')}).`)
    const newOd = b.new_od ?? cands[0]
    const elsewhere = all.filter(o => o.od_number === newOd && o.trip_id && o.trip_id !== tripId)
    if (elsewhere.length) return fail(res, 409, 'NEW_OD_ON_OTHER_TRIP', `OD mới ${newOd} đang nằm ở xe ${full.trips.find(x => x.id === elsewhere[0].trip_id)?.group_code ?? '?'} — kéo về một xe trước.`)
    const t = now()
    // người bấm "Thay bằng OD mới" là đã xem OD mới ⇒ đặt mốc đã xem (nó vào thẳng xe của OD cũ). 07/10: OD cũ còn ở Chờ điều (chưa
    // thuộc kế hoạch) ⇒ OD mới cũng ở Chờ điều — thay đơn không phải là đưa đơn vào kế hoạch
    const rev: Rev = tripId || olds.some(o => o.reviewed_at) ? { at: t, by: req.user?.name ?? null } : null
    const poolNew = all.filter(o => o.od_number === newOd && !o.trip_id)
    if (poolNew.length) {
      const { error } = await db.from('dispatch_trip_od').update({ trip_id: tripId, updated_at: t, ...(rev && poolNew.some(o => !o.reviewed_at) ? { reviewed_at: rev.at, reviewed_by: rev.by } : {}) }).in('id', poolNew.map(o => o.id).slice(0, 300))
      if (error) throw error
    } else if (!all.some(o => o.od_number === newOd)) {
      const cand = await loadCandidates(wh, plan.plan_date, await planCatCfg(plan), { onlyOds: [newOd], skipPlanId: plan.id, ignoreKhvc: letGoRows(full, await editBaseOf(plan.id), tripId ? [tripId] : []) })
      const od = cand.ods.find(o => o.od_number === newOd)
      if (!od) {
        const ex = cand.excluded.find(x => x.od_number === newOd)
        return fail(res, 409, 'NEW_OD_NOT_AVAILABLE', `OD mới ${newOd} không đưa vào được${ex ? ` — ${ex.kind === 'SAP_ASSIGNED' ? 'SAP đã điều' : ex.kind === 'SHIPPED' ? 'Posted trong SAP' : ex.kind === 'IN_PLAN' ? 'đã có trong Kế hoạch xuất' : 'đang nằm ở nháp khác'}${ex.info ? ` (${ex.info})` : ''}` : ' (chưa có trong ZSD02 hoặc không thuộc kho này)'}.`)
      }
      await insertOdRows([odRow(plan.id, tripId, wholeOd(od), cand.meta.get(newOd), t, rev)])
    }
    const { error } = await db.from('dispatch_trip_od').delete().in('id', olds.map(o => o.id).slice(0, 300))
    if (error) throw error
    const after = (await readPlan(plan.id))!
    await repriceMany(plan, after.trips.filter(x => x.id === tripId))
    await writeSummary(plan)
    return ok(res, { ...(await readPlan(plan.id)), replaced: { from: b.od_number, to: newOd } })
  } catch (e) { return failAny(res, e) }
}

// POST /tms/dispatch/plans/:id/resync-od — CÙNG OD mà SAP sửa (SL / dòng hàng / ghi chú) sau khi chụp ⇒ chụp lại theo ZSD02
// hiện tại, OD ở NGUYÊN chỗ (xe hoặc khung chờ; OD đang bị tách phần thì gom về chỗ của phần đầu), xe tính lại tải + cước.
// Người bấm là đã xem bản mới ⇒ mốc "đã xem" đặt lại. Kiểu đi (Pallet / Xá) người đã đổi trên nháp giữ nguyên.
async function resyncOdInner(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zReplaceOd>
    const got = await loadOpenPlan(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    const wh = await loadWarehouse(plan.warehouse_id)
    if (!wh) return fail(res, 'Không tìm thấy kho', 404)
    const full = (await readPlan(plan.id))!
    const olds = [...full.trips.flatMap(t => t.ods), ...full.pool].filter(o => o.od_number === b.od_number)
    if (!olds.length) return fail(res, 'OD không nằm trong kế hoạch này', 404)
    const tripBy = new Map(full.trips.map(t => [t.id, t]))
    const locked = olds.map(o => (o.trip_id ? tripBy.get(o.trip_id) : null)).find(t => t && !SAP_SYNC_TRIP.includes(statusOf(t)))
    if (locked) return fail(res, 409, 'TRIP_NOT_EDITABLE', `Xe ${locked.group_code} ${TRIP_STATUS_VI[statusOf(locked)]} — không cập nhật OD của xe này ở đây.`)
    const cand = await loadCandidates(wh, plan.plan_date, await planCatCfg(plan), { onlyOds: [b.od_number], skipPlanId: plan.id, ignoreKhvc: letGoRows(full, await editBaseOf(plan.id), olds.map(o => o.trip_id).filter((x): x is string => !!x)) })
    const od = cand.ods.find(o => o.od_number === b.od_number)
    if (!od || !od.lines.length) {
      const ex = cand.excluded.find(x => x.od_number === b.od_number)
      return fail(res, 409, 'OD_NOT_AVAILABLE', `OD ${b.od_number} không còn đưa vào kế hoạch được${ex ? ` — ${ex.info ?? ex.kind}` : ' (SAP đã bỏ / thay OD này)'} — gỡ OD khỏi kế hoạch.`)
    }
    const t = now()
    const tripId = olds[0].trip_id
    const before = { pallets: olds.reduce((s, o) => s + Number(o.pallets ?? 0), 0), tons: olds.reduce((s, o) => s + Number(o.tons ?? 0), 0) }
    const { error } = await db.from('dispatch_trip_od').delete().in('id', olds.map(o => o.id).slice(0, 300)).eq('plan_id', plan.id)
    if (error) throw error
    // 07/10: OD đang ở Chờ điều (khung chờ, chưa mốc) chụp lại vẫn ở Chờ điều — cập nhật theo SAP không đưa đơn vào kế hoạch
    const row = odRow(plan.id, tripId, wholeOd(od), cand.meta.get(od.od_number), t, tripId || olds.some(o => o.reviewed_at) ? { at: t, by: req.user?.name ?? null } : null)
    await insertOdRows([row])
    const touched = uniq(olds.map(o => o.trip_id).filter((x): x is string => !!x))
    const after = (await readPlan(plan.id))!
    await repriceMany(plan, after.trips.filter(x => touched.includes(x.id) && x.ods.length))
    await writeSummary(plan)
    return ok(res, { ...(await readPlan(plan.id)), resynced: { od_number: od.od_number, pallets_before: Math.round(before.pallets * 1000) / 1000, pallets_after: row.pallets ?? null, tons_before: Math.round(before.tons * 1000) / 1000, tons_after: row.tons ?? null } })
  } catch (e) { return failAny(res, e) }
}

// ── Ghi các chuyến vào Kế hoạch xuất — dùng chung cho Xác nhận cả kế hoạch · chốt một xe · ĐVVT nhận ─────
type FullPlan = NonNullable<Awaited<ReturnType<typeof readPlan>>>
type FullTrip = FullPlan['trips'][number]

/** Gác trước khi ghi: (a) một OD một xe (soi trên CẢ kế hoạch, kể cả xe chưa chốt) · (b) có cửa đặt lịch · (c) OD chưa bị ai
 *  đưa vào Kế hoạch xuất trong lúc nháp nằm chờ · (d) Số xe chưa bị dùng. Trả lỗi hoặc null. */
/** `own` = Số xe mà chính lượt Lưu này ghi đè / xoá (xe đã chốt đang sửa) — dòng Kế hoạch xuất hiện có của chúng sắp được thay, không tính là
 *  "OD đã có trong Kế hoạch xuất" / "Số xe đã dùng" (23/10). */
async function tripGuards(req: Request, full: FullPlan, subset: FullTrip[], own: Set<string> = new Set()): Promise<TripErr | null> {
  // PHẠM VI LOẠI HÀNG của người bấm (11/10, chạy thử 513 đơn Ba Vì bằng vai chỉ được giao FG01/PM01): đường dội xuống (`processVehicleGroups`)
  // từ chối "Loại kho ngoài phạm vi của bạn" cho TỪNG loại trên xe và từ chối CẢ GÓI ⇒ 458 dòng Kế hoạch xuất đã ghi mà 0/149 chuyến sinh,
  // toast chỉ nói "10 chuyến xe lỗi" không nêu xe nào. Chặn TẠI ĐÂY, nêu đích danh xe + loại, trước khi ghi gì.
  const outScope = subset.map(t => ({ t, cats: (detailOf(t).categories ?? []).filter(c => !categoryAllowed(req, c)) })).filter(x => x.cats.length)
  if (outScope.length) {
    const cats = uniq(outScope.flatMap(x => x.cats))
    return { err: [`${outScope.length} xe chở Loại kho ngoài phạm vi được giao của bạn (${cats.join(', ')}): ${outScope.slice(0, 5).map(x => x.t.group_code).join(', ')}${outScope.length > 5 ? '…' : ''} — kéo các OD loại đó ra khỏi xe / Trả về Chờ điều, hoặc nhờ người được giao loại này xác nhận.`, 403, 'CATEGORY_OUT_OF_SCOPE'] }
  }
  // LUẬT GHÉP XE ở cửa chốt (14/10, user: "làm sai rule cần hiện popup và ngăn chặn") — CÙNG hàm với cửa kéo thả: xe sai luật (vượt tải ·
  // vượt số khách · đi xe riêng · trộn kênh / Loại kho · điều kiện bảo quản · dòng xe khách được vào) không vào Kế hoạch xuất. Xe vượt từ
  // trước khi có luật, hay cấu hình khách / dòng xe đổi sau lúc lập, đều dừng ở đây, nêu đích danh xe + luật. Trước 14/10 vượt tải và vượt
  // số khách vẫn chốt được (chỉ hộp thoại nhắc). Mọi cấu hình khách (kể cả kênh — 15/10) là BẢN CHỤP lúc lập trên dòng OD: đổi cấu hình
  // sau khi lập thì "Tối ưu lại" mới áp, Xác nhận không tự đổi luật của xe đã xếp.
  const loaded = subset.filter(t => t.ods.length)
  if (loaded.length) {
    const [models, condLabels] = await Promise.all([loadModels(full.warehouse_id), loadConditionLabels()])
    const bad: { t: FullTrip; blocks: RuleBlock[] }[] = []
    for (const t of loaded) {
      const blocks = await ruleBlocksFor(full, t, [], t.ods, { models, condLabels, whole: true })
      if (blocks.length) bad.push({ t, blocks })
    }
    if (bad.length) return { err: [`${bad.length} xe sai quy định ghép xe — chưa vào Kế hoạch xuất được:\n${bad.slice(0, 6).map(x => `• Xe #${x.t.seq} ${x.t.group_code}: ${x.blocks.map(b => b.message).join(' ')}`).join('\n')}${bad.length > 6 ? `\n• … và ${bad.length - 6} xe nữa` : ''}\nSửa trên Bàn ghép xe (chip "Sai quy định" / "Vượt tải") rồi xác nhận lại.`, 409, 'TRIP_RULE_VIOLATION'] }
  }
  // XE CHƯA CÓ DÒNG XE (20/10, chạy thử một ngày Ba Vì): "Xe mới" cho OD lớn hơn mọi dòng xe khách được vào (17,15 pallet / xe 17 pallet)
  // tạo xe KHÔNG dòng xe — luật ghép không đo được tải nên không chặn. Đường dội xuống cần Loại xe ("Thiếu Loại xuất") và từ chối CẢ LÔ ⇒
  // xác nhận 34 xe ra 0 chuyến Xuất kho, bàn vẫn hiện "Đã vào KH" (lớp C5). Chặn TẠI ĐÂY, nêu đích danh xe.
  const noModel = loaded.filter(t => !t.vehicle_model_id)
  if (noModel.length) {
    const plOf = (t: FullTrip) => t.ods.reduce((a, o) => a + Number(o.pallets ?? 0), 0).toLocaleString('vi-VN', { maximumFractionDigits: 2 })
    return { err: [`${noModel.length} xe chưa có dòng xe — chưa vào Kế hoạch xuất được: ${noModel.slice(0, 6).map(t => `Xe #${t.seq} ${t.group_code} (${plOf(t)} pallet)`).join(', ')}${noModel.length > 6 ? ` … và ${noModel.length - 6} xe nữa` : ''}. Bấm vào xe chọn dòng xe; OD lớn hơn mọi dòng xe khách được vào thì trả OD về Chờ điều.`, 422, 'VEHICLE_MODEL_REQUIRED'] }
  }
  const live = full.trips.filter(t => statusOf(t) !== 'DISCARDED' && t.ods.length)
  const tripsByOd = new Map<string, string[]>()
  for (const t of live) for (const od of uniq(t.ods.map(o => o.od_number))) { const l = tripsByOd.get(od) ?? []; l.push(t.group_code); tripsByOd.set(od, l) }
  const subOds = uniq(subset.flatMap(t => t.ods.map(o => o.od_number)))
  const splitOds = subOds.filter(od => (tripsByOd.get(od) ?? []).length > 1)
  if (splitOds.length) return { err: [`${splitOds.length} OD đang nằm ở nhiều xe (${splitOds.slice(0, 5).map(od => `${od}: ${tripsByOd.get(od)!.join(' + ')}`).join('; ')}) — app chưa tách một DO ra hai xe, gom OD về một xe trước khi xác nhận.`, 422, 'OD_SPLIT_ACROSS_TRIPS'] }
  // OD đổi tình trạng ở SAP SAU khi lập nháp (25/09 — pool lũy tiến): một chuyến trỏ tới OD không còn (SAP thay / bỏ) hoặc OD bị
  // SAP sửa mà chưa cập nhật ⇒ chặn. 03/10 tối: "SAP đã post" / "SAP đã gắn xe" chỉ là cờ THAM CHIẾU (người đã quyết ở tab Điều khi
  // không đánh dấu Ngoài app) — không chặn ở đây; FE hỏi lại một lần trước khi gửi.
  // Số xe của CHÍNH các xe đang chốt là "của mình" (rà Gemini SAP-03, 10/12): truyền [] thì OD của xe đã chốt đang Lưu lại bị gắn IN_PLAN
  // (dòng Kế hoạch xuất của chính nó) rồi `continue` ⇒ không bao giờ xét CHANGED / KIN_SHIPPED — SAP sửa số lượng vẫn lọt qua cổng.
  const bad = (await odFlags(subOds, uniq(subset.map(t => t.group_code)), snapsOf(subset.flatMap(t => t.ods)), slocsOf(await loadWarehouse(full.warehouse_id)))).filter(f => f.kind !== 'IN_PLAN' && f.kind !== 'SHIPPED' && f.kind !== 'SAP_ASSIGNED')
  if (bad.length) {
    const odOf = new Map(subset.flatMap(t => t.ods.map(o => [o.od_number, t.group_code] as const)))
    return { err: [`${bad.length} OD đổi tình trạng ở SAP từ lúc lập nháp — ${bad.slice(0, 5).map(f => `${f.od_number} (${odOf.get(f.od_number) ?? '?'}): ${f.info}`).join('; ')}${bad.length > 5 ? '…' : ''}. Trên bàn ghép xe: "Cập nhật theo SAP" (OD bị sửa) · "Thay bằng OD mới" (OD bị thay) · gỡ OD đã điều / đã xuất · tab Xem đơn: "Xác nhận đơn bổ sung" (họ hàng đã đi) — rồi xác nhận lại.`, 409, 'OD_CHANGED_IN_SAP'] }
  }
  // HÀNG ĐÃ QUÉT bên Xuất trên chuyến của xe đã RÚT (17/10): đơn chỉ chốt lại sau khi kho trả hàng (xoá QR / gỡ nhặt lẻ) — không thì đơn chốt
  // ở xe khác trong khi pallet của nó còn nằm trên chuyến cũ. Từ 23/10 bàn không còn rút được xe đang có hàng (chặn ở cửa Lưu / Xoá); lưới này
  // còn cho chuyến đã bị rút trước 23/10.
  {
    const held = await scannedOnDroppedTrips(full)
    if (held.size) {
      const bad: string[] = []
      for (const t of subset) {
        const ods = uniq(t.ods.map(o => o.od_number))
        for (const od of ods) { const h = held.get(od); if (h && h.group_code !== t.group_code) bad.push(`${od} đã quét ${h.scanned} (base) trên chuyến ${h.group_code} đã rút, nay ở xe ${t.group_code}`) }
        for (const [od, h] of held) if (h.group_code === t.group_code && !ods.includes(od)) bad.push(`${od} đã quét ${h.scanned} (base) trên chuyến ${t.group_code} nhưng không còn trên xe`)
      }
      if (bad.length) return { err: [`${bad.length} đơn có HÀNG ĐÃ QUÉT bên Xuất kho trên chuyến của xe đã rút: ${bad.slice(0, 5).join('; ')}${bad.length > 5 ? '…' : ''}. Thủ kho trả hàng (xoá QR đã quét / gỡ nhặt lẻ) trên chuyến cũ trước rồi Lưu lại.`, 409, 'SCANNED_OD_REMOVED'] }
    }
  }
  // MÃ HÀNG PHẢI CÓ TRONG DANH MỤC — chặn TẠI ĐÂY thay vì để đường derive từ chối sau khi đã ghi.
  // Vì sao (đo 24/09): 5 % dòng OD của SAP trỏ tới mã chưa đồng bộ sang WMS (4 mã: 810000020 ·
  // 510000442 · 510000444 · 510000440 ⇒ 47 OD Ba Vì + 19 OD Bàu Bàng). Đường `replanKhvcGroups`
  // → derive validate mã hàng và từ chối TRỌN GÓI ("18 chuyến xe lỗi — không upload"), nên xác nhận
  // 50 xe xong ra **0 chuyến** trong khi API vẫn trả 200. Chặn trước khi ghi thì không có trạng thái
  // nửa vời (kế hoạch đã vào sổ mà không chuyến nào), và người dùng biết ĐÍCH DANH mã phải khai.
  // Kiểm TRƯỚC "Loại kho booking": xe toàn mã lạ thì không có Loại kho — nói "khai mã X" mới là việc làm được (01/10).
  const odMats = (await fetchAllByIdChunks(subOds, c => db.from('erp_outbound_orders')
    .select('od_number, material_code').in('od_number', c).eq('sync_status', 'ACTIVE').order('od_number'))) as { od_number: string; material_code: string | null }[]
  const wantMats = uniq(odMats.map(r => r.material_code).filter((x): x is string => !!x))
  if (wantMats.length) {
    const haveMats = new Set(((await fetchAllByIdChunks(wantMats, c => db.from('Material')
      .select('material_code').in('material_code', c).order('material_code'))) as { material_code: string }[]).map(m => m.material_code))
    const missing = wantMats.filter(m => !haveMats.has(m))
    if (missing.length) {
      const odOf = new Map(subset.flatMap(t => t.ods.map(o => [o.od_number, t.group_code] as const)))
      const hitGc = uniq(odMats.filter(r => r.material_code && missing.includes(r.material_code)).map(r => odOf.get(r.od_number)).filter((x): x is string => !!x))
      return { err: [`${missing.length} mã hàng chưa có trong danh mục Mã hàng: ${missing.slice(0, 6).join(', ')} — ${hitGc.length} xe vướng (${hitGc.slice(0, 4).join(', ')}). Khai mã ở Cài đặt → Mã hàng rồi xác nhận lại; nếu không, kế hoạch ghi vào sổ mà KHÔNG sinh được chuyến nào.`, 422, 'MATERIAL_UNKNOWN'] }
    }
  }
  const noCat = subset.filter(t => !detailOf(t).booking_category)
  if (noCat.length) return { err: [`${noCat.length} xe không xác định được Loại kho booking (mã hàng chưa khai loại): ${noCat.slice(0, 5).map(t => t.group_code).join(', ')}`, 422, 'BOOKING_CATEGORY_REQUIRED'] }
  const taken = ((await fetchAllByIdChunks(subOds, c => db.from('khvc_lines').select('do_no, group_code').in('do_no', c).neq('sync_status', 'OBSOLETE').order('do_no'))) as { do_no: string; group_code: string }[])
    .filter(x => !own.has(x.group_code))
  if (taken.length) {
    // đơn kéo từ một xe đã chốt KHÁC đang sửa mà chưa Lưu xe đó (chốt lẻ một xe) ⇒ nói đúng việc: Lưu cả kế hoạch
    const sameDay = taken.filter(x => full.trips.some(t => t.group_code === x.group_code))
    return { err: [sameDay.length
      ? `${uniq(sameDay.map(x => x.do_no)).length} OD còn nằm trong Kế hoạch xuất của xe khác trong kế hoạch này (${sameDay.slice(0, 5).map(x => `${x.do_no} → ${x.group_code}`).join('; ')}) — bấm Lưu cả kế hoạch để ghi cùng lúc cả hai xe.`
      : `${uniq(taken.map(x => x.do_no)).length} OD đã có trong Kế hoạch xuất từ lúc lập nháp (${taken.slice(0, 5).map(x => `${x.do_no} → ${x.group_code}`).join('; ')}) — lập lại kế hoạch để loại các OD đó.`, 409, 'OD_ALREADY_PLANNED'] }
  }
  const gcs = subset.map(t => t.group_code).filter(gc => !own.has(gc))
  const usedGc = (await fetchAllByIdChunks(gcs, c => db.from('khvc_lines').select('group_code').in('group_code', c).neq('sync_status', 'OBSOLETE').order('group_code'))) as { group_code: string }[]
  if (usedGc.length) return { err: [`Số xe ${uniq(usedGc.map(x => x.group_code)).slice(0, 5).join(', ')} đã có trong Kế hoạch xuất — lập lại kế hoạch để lấy STT mới.`, 409, 'GROUP_CODE_TAKEN'] }
  return null
}

// ── BẢN ĐÃ LƯU (23/10, user chốt "khi bấm Sửa ⇒ thay đổi gì sẽ có nút Lưu, lưu xong thì mới tính kế hoạch mới. Có nút Khôi phục — chưa lưu
// bấm vào thì trở lại bản đã lưu") ─────────────────────────────────────────────────────────────────────────────────────────────────────
// Bản chụp xe + đơn trên xe lúc bấm Sửa / mở khoá xe đầu tiên (`dispatch_plan_edit`, RPC 20261023). Mở khoá xe đã chốt KHÔNG còn đụng Kế hoạch
// xuất / chuyến / khung giờ (trước 23/10: gỡ dòng ngay, chuyến ngừng, nhả khung) — Lưu mới so với bản chụp và ghi phần đổi (`writeTrips`).
type EditBase = { trips: TripRow[]; ods: TripOdRow[] }
async function editBaseOf(planId: string): Promise<EditBase | null> {
  const { data, error } = await db.from('dispatch_plan_edit').select('base').eq('plan_id', planId).maybeSingle()
  if (error) throw error
  return data ? (data.base as unknown as EditBase) : null
}
/** SỐ XE CỦA CHÍNH KẾ HOẠCH NÀY trong Kế hoạch xuất (rà Gemini SAP-02, 14/12). `khvc_lines` không mang id kế hoạch, chỉ mang Số xe ⇒
 *  trước đây "có dòng Kế hoạch xuất mang Số xe này" được coi là "của mình": cổng GROUP_CODE_TAKEN lọc bỏ mọi Số xe của các xe đang chốt
 *  (thành code chết), còn Xoá kế hoạch / Lưu gỡ dòng của KẾ HOẠCH KHÁC khi hai kế hoạch lỡ trùng STT. Của mình = xe kế hoạch này ĐÃ TỪNG
 *  ghi (`confirmed_at` — mở khoá vẫn giữ mốc) hoặc nằm trong bản chụp Sửa. Xe nháp chưa từng chốt thì Số xe chưa là của ai. */
function ownGcsOf(full: FullPlan, base: EditBase | null): Set<string> {
  return new Set([
    ...full.trips.filter(t => t.confirmed_at != null).map(t => t.group_code),
    ...(base?.trips ?? []).filter(t => t.confirmed_at != null).map(t => t.group_code),
  ])
}
type KhvcIgnore = (k: { do_no: string; group_code: string }) => boolean
/** Dòng Kế hoạch xuất của kế hoạch này mà đơn ĐÃ RỜI xe đó trên bàn (xe mở khoá, chưa Lưu) ⇒ không tính "đã điều". Xe CÒN CHỞ đơn thì vẫn tính —
 *  kẻo DO con của SAP tách (A còn trên xe đã chốt) lọt vào khung chờ và hàng đi hai lần. `moving` = các xe đang được làm lại / thay đơn ngay lúc này. */
function letGoRows(full: FullPlan, base: EditBase | null, moving: string[] = []): KhvcIgnore {
  const own = ownGcsOf(full, base), mv = new Set(moving)
  const holding = new Set(full.trips.filter(t => statusOf(t) !== 'DISCARDED' && !mv.has(t.id)).flatMap(t => t.ods.map(o => `${t.group_code}|${o.od_number}`)))
  return k => own.has(k.group_code) && !holding.has(`${k.group_code}|${k.do_no}`)
}
async function beginEdit(planId: string, actor: string | null) {
  const { error } = await db.rpc('dispatch_edit_begin', { p_plan_id: planId, p_actor: actor ?? '' })
  if (error) throw error
}
type EditSigRow = EditSig & { started_at: string; started_by: string | null }
async function editSigOf(planId: string): Promise<EditSigRow | null> {
  const { data, error } = await db.rpc('dispatch_edit_sig', { p_plan_id: planId })
  if (error) throw error
  return (data ?? null) as unknown as EditSigRow | null
}
async function dropEdit(planId: string) {
  const { error } = await db.from('dispatch_plan_edit').delete().eq('plan_id', planId)
  if (error) throw error
}
/** Sau khi chốt LẺ (một xe · ĐVVT nhận) hay dời xe sang kế hoạch khác: bản chụp phải theo kịp, không thì Khôi phục kéo xe vừa chốt về bản
 *  cũ (hoặc xoá xe vừa dời tới — RPC restore xoá mọi xe sống không có trong bản chụp). `readd` = chép trạng thái MỚI của các xe đó vào bản
 *  chụp; false = bỏ hẳn khỏi bản chụp (xe đã rời kế hoạch). Kế hoạch hết xe nháp ⇒ không còn gì để khôi phục — xoá bản chụp; TRỪ KHI còn xe đã
 *  chốt bị kéo hết đơn mà chưa Lưu (16/12: xoá bản chụp lúc đó là quên mất xe phải gỡ, Kế hoạch xuất giữ xe ma). `keep` = người vẫn đang ở chế
 *  độ Sửa (đổi ĐVVT · đổi số DO trên xe đã chốt) ⇒ chỉ cập nhật bản chụp, không đóng. */
async function rebaseEdit(planId: string, tripIds: string[], readd = true, keep = false) {
  const base = await editBaseOf(planId)
  if (!base || !tripIds.length) return
  const ids = new Set(tripIds)
  if (!keep) {
    const live = (await fetchAllRowsParallel(() => db.from('dispatch_trip').select('id, status').eq('plan_id', planId).neq('status', 'DISCARDED').order('id'))) as { id: string; status: string }[]
    const liveIds = new Set(live.map(t => t.id))
    if (!live.some(t => t.status === 'DRAFT') && base.trips.every(t => ids.has(t.id) || liveIds.has(t.id))) return dropEdit(planId)
  }
  let [rows, ods] = readd ? await Promise.all([
    fetchAllByIdChunks(tripIds, c => db.from('dispatch_trip').select('*').in('id', c).order('id')) as Promise<TripRow[]>,
    fetchAllByIdChunks(tripIds, c => db.from('dispatch_trip_od').select('*').in('trip_id', c).order('id')) as Promise<TripOdRow[]>,
  ]) : [[] as TripRow[], [] as TripOdRow[]]
  // 22/12 (gói 90): xe NHÁP mang đơn mà bản đã lưu đang ghi trên xe ĐÃ CHỐT khác (đơn rời xe mở khoá sang ngày kia rồi quay về) ⇒ bản đã lưu
  // thắng: không chép xe nháp đó, kẻo Khôi phục trả xe đã chốt thiếu đơn trong khi Kế hoạch xuất còn đủ
  const savedTrips = new Set(base.trips.filter(t => t.status === 'CONFIRMED' && !ids.has(t.id)).map(t => t.id))
  const savedOds = new Set(base.ods.filter(o => savedTrips.has(o.trip_id ?? '')).map(o => o.od_number))
  const clash = new Set(rows.filter(t => t.status !== 'CONFIRMED' && ods.some(o => o.trip_id === t.id && savedOds.has(o.od_number))).map(t => t.id))
  rows = rows.filter(t => !clash.has(t.id)); ods = ods.filter(o => !clash.has(o.trip_id ?? ''))
  const odNos = new Set(ods.map(o => o.od_number))
  const next: EditBase = {
    trips: [...base.trips.filter(t => !ids.has(t.id)), ...rows],
    ods: [...base.ods.filter(o => !ids.has(o.trip_id ?? '') && !odNos.has(o.od_number)), ...ods],
  }
  const { error } = await db.from('dispatch_plan_edit').update({ base: asJson(next), updated_at: now() }).eq('plan_id', planId)
  if (error) throw error
}
/** Dội Số xe xuống chuyến Xuất kho + lệnh VC (24/10, rà chuỗi điều vận): lỗi NÉM RA hoặc GOM trong `replan.errors` (ngừng chuyến · lệnh VC ·
 *  nhả khung giờ — trước chỉ console.error) ⇒ `replan_error` để màn báo kèm nút Thử lại (`POST /plans/:id/resync-outbound`).
 *  deriveErr: cửa không có luật derive_failed riêng (đổi ngày · gỡ / đổi số DO) ⇒ dựng chuyến bị từ chối cũng là lỗi. */
async function replanSafe(req: Request, gcs: string[], tag: string, opts: { keepWork?: string[]; deriveErr?: boolean } = {}): Promise<{ replan: Record<string, unknown> | null; replan_error: string | null }> {
  try {
    const replan = await replanKhvcGroups(req, gcs, 0, opts.keepWork ? { keepWork: opts.keepWork } : {})
    const errs = [...((replan.errors as string[] | undefined) ?? [])]
    const d = replan.derive as { status?: number; error?: { message?: string } } | null | undefined
    if (opts.deriveErr && d?.status && d.status >= 400) errs.unshift(`dựng chuyến Xuất kho: ${d.error?.message ?? `lỗi ${d.status}`}`)
    return { replan, replan_error: errs.length ? errs.join(' · ') : null }
  } catch (e) {
    console.error(`[dispatch ${tag}] replan:`, e)
    return { replan: null, replan_error: e instanceof Error ? e.message : String(e) }
  }
}
/** Số xe nào đang có dòng Kế hoạch xuất (đã chốt — kể cả đang mở khoá sửa) */
async function savedGcsOf(gcs: string[]): Promise<Set<string>> {
  if (!gcs.length) return new Set()
  const rows = (await fetchAllByIdChunks(uniq(gcs), c => db.from('khvc_lines').select('group_code').in('group_code', c).neq('sync_status', 'OBSOLETE').order('group_code'))) as { group_code: string }[]
  return new Set(rows.map(r => r.group_code))
}
type SavedRef = { id: string | null; group_code: string; seq: number }
/** Xe ĐÃ CHỐT mà nay không còn trên bàn / hết đơn (người xoá xe, kéo hết đơn, Tối ưu lại) — so với bản chụp + xe nháp trống của kế hoạch.
 *  Lưu sẽ gỡ dòng Kế hoạch xuất của chúng (chuyến bên Xuất ngừng, khung giờ nhả) — nếu bên Xuất chưa làm gì. */
async function removedSaved(full: FullPlan): Promise<SavedRef[]> {
  const base = await editBaseOf(full.id)
  const liveWithOds = new Set(full.trips.filter(t => statusOf(t) !== 'DISCARDED' && t.ods.length).map(t => t.group_code))
  const cands = new Map<string, SavedRef>()
  for (const t of base?.trips ?? []) if (!liveWithOds.has(t.group_code)) cands.set(t.group_code, { id: t.id, group_code: t.group_code, seq: t.seq })
  for (const t of full.trips) if (statusOf(t) === 'DRAFT' && !t.ods.length && !cands.has(t.group_code)) cands.set(t.group_code, { id: t.id, group_code: t.group_code, seq: t.seq })
  if (!cands.size) return []
  const saved = await savedGcsOf([...cands.keys()])
  const own = ownGcsOf(full, base)
  return [...cands.values()].filter(c => saved.has(c.group_code) && own.has(c.group_code))
}

/** BÊN XUẤT ĐÃ LÀM GÌ trên chuyến của các xe sắp ghi đè / xoá (23/10, user chốt "đơn kho chưa động chạm thì áp thẳng; kho đã bắt đầu / quét /
 *  nhặt lẻ thì cứ cho sửa, nhưng muốn Lưu thì kho phải Tạm dừng; tạm dừng rồi mà vướng — đơn cũ đã lên nhiều hàng hơn đơn mới — thì cảnh báo,
 *  không cho lưu; khớp rồi mới lưu"; "đã quét / đã bắt đầu thì bên Xuất phải gỡ ra thì Kế hoạch mới xoá được"; không có tính năng gửi yêu cầu
 *  cho kho — hai bên trao đổi ngoài app). Trả các xe bị chặn (lý do + việc kho phải làm) và các Số xe đi đường GỘP giữ hàng. */
async function outboundBlocks(edits: { t: { group_code: string; seq: number }; kind: 'EDIT' | 'DELETE' }[], plans: KhvcPlanRow[]): Promise<{ blocks: { group_code: string; seq: number; reason: string }[]; keepWork: string[] }> {
  const blocks: { group_code: string; seq: number; reason: string }[] = []
  if (!edits.length) return { blocks, keepWork: [] }
  const hold = await outboundHoldState(edits.map(e => e.t.group_code))
  const keep = new Map<string, string>()
  const seqOf = new Map(edits.map(e => [e.t.group_code, e.t.seq]))
  for (const e of edits) {
    const h = hold.get(e.t.group_code)
    if (!h) continue   // chưa có chuyến bên Xuất (đang chờ SAP / chưa dội) — ghi thoải mái
    const touched = h.scanned > 0 || h.loose_held
    const what = [h.scanned > 0 ? `đã quét ${h.scanned} (base)` : null, h.loose_held ? 'đang giữ hàng nhặt lẻ' : null].filter(Boolean).join(', ')
    const push = (reason: string) => blocks.push({ group_code: e.t.group_code, seq: e.t.seq, reason })
    if (h.status === 'COMPLETED') push('chuyến bên Xuất ĐÃ HOÀN THÀNH — không sửa / xoá được nữa')
    else if (e.kind === 'DELETE') {
      if (h.status === 'IN_PROGRESS' || h.status === 'PAUSED') push(`chuyến bên Xuất ĐÃ BẮT ĐẦU${what ? ` (${what})` : ''} — kho xoá QR đã quét / gỡ nhặt lẻ rồi Huỷ bắt đầu trước, Kế hoạch mới xoá được xe`)
      else if (touched) push(`bên Xuất ${what} — kho xoá QR đã quét / gỡ trả nhặt lẻ trước, Kế hoạch mới xoá được xe`)
    }
    else if (h.status === 'IN_PROGRESS') push(`chuyến bên Xuất ĐANG XUẤT${what ? ` (${what})` : ''} — kho bấm Tạm dừng chuyến rồi Lưu lại`)
    else if (h.status === 'PAUSED' || touched) keep.set(e.t.group_code, h.gdo_id)
  }
  if (keep.size) {
    const issues = await keepIssuesForGroups(plans, keep)
    for (const [gc, msg] of issues) blocks.push({ group_code: gc, seq: seqOf.get(gc) ?? 0, reason: `kế hoạch mới ít hơn phần kho đã làm — ${msg}. Giữ lại phần đó trên xe, hoặc kho xoá QR / gỡ nhặt lẻ phần đó trước` })
  }
  return { blocks, keepWork: [...keep.keys()].filter(gc => !blocks.some(b => b.group_code === gc)) }
}
/** Ghi dòng Kế hoạch xuất của các Số xe trong MỘT giao dịch mỗi lô (RPC `dispatch_commit_lines`: xoá dòng hiện có của Số xe rồi chèn bản mới) */
async function commitLines(gcs: string[], rows: Record<string, unknown>[]) {
  for (let i = 0; i < gcs.length; i += 60) {   // lô 60 xe như Mở lại 11/10 — câu xoá lật cờ in_khvc của ZSD02 qua trigger
    const part = new Set(gcs.slice(i, i + 60))
    const { error } = await db.rpc('dispatch_commit_lines', { p_gcs: [...part], p_rows: asJson(rows.filter(r => part.has(String(r.group_code)))) })
    if (error) throw error
  }
}

/** Ghi khvc_lines cho các chuyến đã qua gác → trip CONFIRMED → dội xuống chuyến/lệnh VC như upload tay.
 *  23/10: MỘT cửa cho xe mới · xe đã chốt có sửa (ghi đè CÙNG Số xe — chuyến bên Xuất cập nhật tại chỗ, kho đã làm thì đi đường gộp giữ hàng) ·
 *  xe đã chốt bị xoá (`removed` — chỉ gỡ dòng ⇒ chuyến ngừng, khung giờ nhả). Xe đã chốt mở khoá mà không đổi gì (so bản chụp) thì chỉ khoá
 *  lại, không ghi. Kiểm bên Xuất TRƯỚC khi ghi bất cứ gì — một xe vướng là cả lượt không ghi (`OUTBOUND_WORK_BLOCKS`). */
type WriteResult = { lines: number; group_codes: string[]; unchanged: number; removed: number; replan: Record<string, unknown> | null; replan_error: string | null; derive_failed: boolean; derive_message: string | null; rolled_back: boolean }
async function writeTrips(req: Request, res: Response, full: FullPlan, wh: WhRow, trips: FullTrip[], removed: SavedRef[] = []): Promise<WriteResult | TripErr> {
  const t = now()
  const actor = actorOf(req)
  const [base, saved] = await Promise.all([editBaseOf(full.id), savedGcsOf([...trips.map(x => x.group_code), ...removed.map(x => x.group_code)])])
  const baseTrip = new Map((base?.trips ?? []).map(x => [x.id, x]))
  const baseOds = new Map<string, string[]>()
  for (const o of base?.ods ?? []) if (o.trip_id) baseOds.set(o.trip_id, [...(baseOds.get(o.trip_id) ?? []), o.od_number])
  const sameSet = (a: string[], b: string[]) => { const x = uniq(a).sort(), y = uniq(b).sort(); return x.length === y.length && x.every((v, i) => v === y[i]) }
  const unchanged = trips.filter(tr => {
    const b = baseTrip.get(tr.id)
    return saved.has(tr.group_code) && !!b && statusOf(b) === 'CONFIRMED' && b.group_code === tr.group_code && b.vehicle_model_id === tr.vehicle_model_id
      && b.transport_company_id === tr.transport_company_id && sameSet((b.extra_vehicle_model_ids ?? []).map(String), (tr.extra_vehicle_model_ids ?? []).map(String))
      && sameSet(baseOds.get(tr.id) ?? [], tr.ods.map(o => o.od_number))
  })
  const unchangedIds = new Set(unchanged.map(x => x.id))
  const changed = trips.filter(tr => !unchangedIds.has(tr.id))
  step(res, 'dòng Kế hoạch xuất dự kiến')
  const rows = changed.flatMap(tr => {
    const d = detailOf(tr)
    // 08/10 — thứ tự giao (kho → điểm gần trước) của xe ⇒ số điểm của DO; không đo được thì để trống, không đoán
    const stopOf = new Map((d.route?.order ?? []).map((s, i) => [s, i + 1]))
    return uniq(tr.ods.map(o => o.od_number)).map(od => {
      const o = tr.ods.find(x => x.od_number === od)!
      return {
        id: randomUUID(), group_code: tr.group_code, do_no: od, warehouse_code: wh.code,
        stop_seq: (o.ship_to_code && stopOf.get(o.ship_to_code)) || null,
        npp: o.ship_to_name ?? o.ship_to_code ?? null, veh_type: d.vehicle_model?.parent_type_name ?? null, dvvt: d.carrier?.name ?? null,
        export_date: full.plan_date, booking_category: d.booking_category, vehicle_model_id: tr.vehicle_model_id,
        // luật 11: thẻ nhiều xe ⇒ Kế hoạch xuất ghi cả xe phụ để ĐVVT booking đủ xe (chuyến xuất vẫn MỘT biển — user chấp nhận lệch)
        extra_vehicle_model_ids: tr.vehicle_model_id ? (tr.extra_vehicle_model_ids ?? []) : [],
        source: 'DISPATCH', sync_status: 'ACTIVE', uploaded_by: req.user?.name ?? null, updated_at: t,
      }
    })
  })
  const removedGcs = removed.map(x => x.group_code).filter(gc => saved.has(gc))
  step(res, 'bên Xuất đã làm gì trên các chuyến sắp đổi (đã bắt đầu / đã quét / giữ nhặt lẻ)')
  const ob = await outboundBlocks([
    ...changed.filter(x => saved.has(x.group_code)).map(x => ({ t: x, kind: 'EDIT' as const })),
    ...removed.filter(x => saved.has(x.group_code)).map(x => ({ t: x, kind: 'DELETE' as const })),
  ], rows.map(r => ({ group_code: r.group_code, do_no: r.do_no, npp: r.npp ?? '', export_date: r.export_date, veh_type: r.veh_type ?? '', dvvt: r.dvvt ?? '', priority: '', cs: '', note: '', vehicle_model_id: r.vehicle_model_id, stop_seq: r.stop_seq })))
  if (ob.blocks.length) {
    const bs = ob.blocks
    return { err: [`${bs.length} xe chưa Lưu được vì bên Xuất kho đã làm trên chuyến — KHÔNG có gì được ghi:\n${bs.slice(0, 8).map(b => `• Xe #${b.seq} ${b.group_code}: ${b.reason}`).join('\n')}${bs.length > 8 ? `\n• … và ${bs.length - 8} xe nữa` : ''}\nTrao đổi với kho xử lý bên Xuất (hoặc trả xe đó về như cũ / Khôi phục) rồi Lưu lại.`, 409, 'OUTBOUND_WORK_BLOCKS'] } satisfies TripErr
  }
  const gcs = uniq([...changed.map(x => x.group_code), ...removedGcs])
  // bản cũ của các Số xe sắp ghi đè / gỡ — để trả lại nguyên trạng nếu đường dội từ chối cả lô
  const oldRows = gcs.length ? (await fetchAllByIdChunks(gcs, c => db.from('khvc_lines').select('*').in('group_code', c).neq('sync_status', 'OBSOLETE').order('id'))) as Record<string, unknown>[] : []
  step(res, 'ghi dòng Kế hoạch xuất (RPC dispatch_commit_lines)')
  await commitLines(gcs, rows)
  // CHIA LÔ 300, không `.slice(0, 300)` (08/10, C7 lặp): Xác nhận cả kế hoạch Ba Vì 04/10 có 819 xe — dòng Kế hoạch xuất ghi đủ 819
  // mà chỉ 300 xe đổi CONFIRMED, 519 xe nằm NHÁP (kéo thả được, Xác nhận lại 409, kế hoạch hiện "chờ ĐVVT")
  step(res, 'đổi xe sang CONFIRMED')
  for (let i = 0; i < changed.length; i += 300) {
    const { error } = await db.from('dispatch_trip').update({ status: 'CONFIRMED', confirmed_at: t, updated_at: t }).in('id', changed.slice(i, i + 300).map(x => x.id))
    if (error) throw error
  }
  for (let i = 0; i < unchanged.length; i += 300) {   // mở khoá rồi không đổi gì ⇒ chỉ khoá lại, giữ mốc chốt cũ
    const { error } = await db.from('dispatch_trip').update({ status: 'CONFIRMED', updated_at: t }).in('id', unchanged.slice(i, i + 300).map(x => x.id))
    if (error) throw error
  }
  let replan: Record<string, unknown> | null = null, replan_error: string | null = null
  step(res, 'dội chuyến Xuất kho + lệnh VC (replanKhvcGroups)')
  if (gcs.length) ({ replan, replan_error } = await replanSafe(req, gcs, 'confirm', { keepWork: ob.keepWork }))
  // KHÔNG ĐƯỢC BÁO THÀNH CÔNG KHI CHUYẾN KHÔNG SINH RA. `replanKhvcGroups` không NÉM lỗi khi đường
  // derive từ chối — nó trả về một object lồng `{derive:{success:false,…}}` mà trước nay không ai đọc,
  // nên API trả 200 kèm `replan_error: null` trong khi thực tế 0/50 chuyến được tạo (đo 24/09).
  // Đây là lớp C5 "trả 200 im lặng". Gác `tripGuards` ở trên chặn ca thường gặp (mã hàng lạ);
  // chỗ này bắt MỌI lý do từ chối còn lại để màn hình còn nói được.
  const derive = (replan as { derive?: { success?: boolean; error?: { message?: string }; validation_errors?: { group_code: string; errors: string[] }[] } } | null)?.derive
  const derive_failed = !!derive && derive.success === false
  // nêu ĐÍCH DANH xe + lý do đầu (11/10): "File có 10 chuyến xe lỗi" mà không nói xe nào là người dùng không sửa được
  const ve = derive?.validation_errors ?? []
  const derive_message = derive_failed
    ? `${String(derive.error?.message ?? 'đường sinh chuyến từ chối kế hoạch')}${ve.length ? ` — ${ve.slice(0, 3).map(v => `${v.group_code}: ${v.errors[0]}`).join(' · ')}${ve.length > 3 ? ` … +${ve.length - 3} xe` : ''}` : ''}`
    : null
  if (derive_failed) console.error('[dispatch confirm] derive từ chối:', JSON.stringify(derive).slice(0, 500))
  // TỪ CHỐI TRƯỚC KHI GHI (400 VALIDATION_FAILED "File có N chuyến xe lỗi — không upload" — cả lô, chưa sinh gì) ⇒ trả dòng Kế hoạch xuất
  // về NGUYÊN TRẠNG (bản cũ của xe đã chốt, gỡ dòng xe mới) + xe về trạng thái cũ (20/10; 23/10 thêm bản cũ của xe ghi đè). Gác `tripGuards`
  // lo ca đã biết; đây là lưới cho ca chưa biết.
  let rolled_back = false
  if (derive_failed && (derive as { status?: number }).status === 400) {
    await commitLines(gcs, oldRows)
    for (const st of uniq(changed.map(statusOf))) {
      const ids = changed.filter(x => statusOf(x) === st).map(x => x.id)
      for (let i = 0; i < ids.length; i += 300) {
        const { error } = await db.from('dispatch_trip').update({ status: st, confirmed_at: null, updated_at: now() }).in('id', ids.slice(i, i + 300))
        if (error) throw error
      }
    }
    rolled_back = true
  }
  if (!rolled_back) {
    // xe đã chốt bị xoá còn dòng xe (nháp trống) ⇒ ĐÃ BỎ — giữ vết; vết sổ: xe sửa (+ / − DO so bản đã lưu) · xe xoá (danh sách DO cũ)
    const goneIds = removed.map(x => x.id).filter((x): x is string => !!x)
    for (let i = 0; i < goneIds.length; i += 300) {
      const { error } = await db.from('dispatch_trip').update({ status: 'DISCARDED', updated_at: t }).in('id', goneIds.slice(i, i + 300)).neq('status', 'DISCARDED')
      if (error) throw error
    }
    const ev: OutboundEventInput[] = []
    for (const tr of changed.filter(x => saved.has(x.group_code))) {
      const was = uniq(baseOds.get(tr.id) ?? []), now_ = uniq(tr.ods.map(o => o.od_number))
      const add = now_.filter(o => !was.includes(o)), del = was.filter(o => !now_.includes(o))
      ev.push({ group_code: tr.group_code, event_type: 'PLAN_TRIP_UPDATED', source: 'PLAN', actor,
        detail: `Lưu sửa kế hoạch: xe #${tr.seq} ${tr.group_code}${add.length ? ` · thêm DO ${add.join(', ')}` : ''}${del.length ? ` · bớt DO ${del.join(', ')}` : ''}${!add.length && !del.length ? ' · đổi dòng xe / ĐVVT' : ''}${ob.keepWork.includes(tr.group_code) ? ' · chuyến bên Xuất đã có hàng — gộp, giữ nguyên hàng đã quét / nhặt lẻ' : ''}` })
    }
    for (const r of removed.filter(x => saved.has(x.group_code))) {
      ev.push({ group_code: r.group_code, event_type: 'PLAN_TRIP_DELETED', source: 'PLAN', actor,
        detail: `Lưu sửa kế hoạch: xoá xe #${r.seq} ${r.group_code} · DO: ${uniq((base?.ods ?? []).filter(o => o.trip_id === r.id).map(o => o.od_number)).join(', ') || '(trống)'} — chuyến bên Xuất ngừng, khung giờ nhả` })
    }
    await logOutboundEvents(ev)
  }
  return { lines: rolled_back ? 0 : rows.length, group_codes: gcs, unchanged: unchanged.length, removed: removedGcs.length, replan, replan_error, derive_failed, derive_message, rolled_back }
}

/** ĐVVT của chuyến có cần phản hồi không — đọc CỜ HIỆN TẠI của danh mục, không tin bản chụp trong detail lúc lập. */
async function tenderFlags(trips: FullTrip[]): Promise<Map<string, boolean>> {
  const ids = uniq(trips.map(t => t.transport_company_id).filter((x): x is string => !!x))
  if (!ids.length) return new Map()
  const rows = (await fetchAllByIdChunks(ids, c => db.from('TransportCompany').select('id, tender_required').in('id', c).order('id'))) as { id: string; tender_required: boolean }[]
  return new Map(rows.map(r => [r.id, r.tender_required === true]))
}
async function markTendered(trips: FullTrip[]) {
  if (!trips.length) return
  const t = now()
  for (let i = 0; i < trips.length; i += 300) {   // chia lô như writeTrips — kế hoạch lớn có hơn 300 xe chờ ĐVVT
    const { error } = await db.from('dispatch_trip').update({ status: 'TENDERED', tendered_at: t, responded_at: null, response_by: null, response_note: null, updated_at: t }).in('id', trips.slice(i, i + 300).map(x => x.id))
    if (error) throw error
  }
}

/** Xác nhận xong thì ĐƠN CÒN Ở KHUNG CHỜ (có mốc "trong kế hoạch" mà không lên xe — thường là lô dưới tối thiểu) VỀ CHỜ ĐIỀU ngay
 *  (13/10, user: "trả về luôn chứ"). Trước: chúng đứng "Trong kế hoạch dd/mm" trên kế hoạch đã xác nhận, không tick / không trả về
 *  được (409 PLAN_NOT_DRAFT) tới khi lập ngày khác. Chỉ bỏ MỐC — dòng vẫn thuộc kế hoạch (Chờ điều của ngày đó), tick lại là
 *  "Tạo kế hoạch" được. Gọi sau Xác nhận cả kế hoạch và sau khi xe cuối cùng chốt lẻ (kế hoạch thành CONFIRMED). */
async function releasePoolToWait(planId: string): Promise<number> {
  const { data, error } = await db.from('dispatch_trip_od').update({ reviewed_at: null, reviewed_by: null, updated_at: now() })
    .eq('plan_id', planId).is('trip_id', null).not('reviewed_at', 'is', null).select('id')
  if (error) throw error
  return (data ?? []).length
}

// ── POST /tms/dispatch/plans/:id/confirm — XÁC NHẬN (kế hoạch nháp) = LƯU (kế hoạch đang sửa, 23/10): xe nháp vào Kế hoạch xuất, xe đã chốt có
// sửa ghi đè cùng Số xe, xe đã chốt bị xoá gỡ khỏi Kế hoạch xuất — một lượt; xe của ĐVVT "cần phản hồi" (xe MỚI) chờ ĐVVT ──────────────
async function confirmPlanInner(req: Request, res: Response) {
  try {
    const full = await readPlan(String(req.params.id))
    if (!full) return fail(res, 'Không tìm thấy kế hoạch', 404)
    if (!whAllowed(req, full.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    // Kế hoạch đang mở một phần (vừa mở khoá vài xe, xe khác vẫn trong Kế hoạch xuất / chờ ĐVVT) vẫn xác nhận được các xe NHÁP
    const trips = full.trips.filter(t => t.ods.length && statusOf(t) === 'DRAFT')
    if (full.status === 'DISCARDED') return fail(res, 409, 'PLAN_NOT_DRAFT', 'Kế hoạch đã xoá')
    step(res, 'xe đã chốt bị xoá trong lúc sửa (so bản đã lưu)')
    const removed = await removedSaved(full)
    // 16/10 (Sửa kế hoạch đã xác nhận): có xe NHÁP là xác nhận được, kế hoạch đang ở trạng thái nào cũng vậy — xe đã chốt giữ nguyên
    if (!trips.length && !removed.length) return full.status === 'DRAFT' ? fail(res, 422, 'PLAN_EMPTY', 'Kế hoạch không có chuyến nào để xác nhận')
      : fail(res, 409, 'PLAN_NOT_DRAFT', 'Không có thay đổi nào để Lưu — mở khoá xe cần sửa rồi sửa trên bàn')
    const wh = await loadWarehouse(full.warehouse_id)
    if (!wh) return fail(res, 'Không tìm thấy kho', 404)
    // của mình = xe ĐANG lưu (nháp + đã chốt bị bỏ) mà kế hoạch này đã từng ghi — xe đã chốt khác của kế hoạch không tính (giữ cổng OD_ALREADY_PLANNED)
    const ownAll = ownGcsOf(full, await editBaseOf(full.id))
    const own = new Set([...trips.map(t => t.group_code), ...removed.map(r => r.group_code)].filter(gc => ownAll.has(gc)))
    step(res, 'gác trước khi ghi (OD đổi ở SAP · mã hàng · Số xe đã dùng)')
    const g = trips.length ? await tripGuards(req, full, trips, own) : null
    if (g) return sendErr(res, g)

    // xe đã chốt đang sửa KHÔNG đi lại vòng chào ĐVVT (ĐVVT đã nhận xe này) — chỉ xe MỚI của ĐVVT "cần phản hồi" mới chờ
    const saved = await savedGcsOf(trips.map(t => t.group_code))
    const flags = await tenderFlags(trips)
    const direct = trips.filter(t => saved.has(t.group_code) || !t.transport_company_id || !flags.get(t.transport_company_id))
    const tender = trips.filter(t => !direct.includes(t))
    const w: WriteResult | TripErr = direct.length || removed.length ? await writeTrips(req, res, full, wh, direct, removed) : { lines: 0, group_codes: [], unchanged: 0, removed: 0, replan: null, replan_error: null, derive_failed: false, derive_message: null, rolled_back: false }
    if ('err' in w) return sendErr(res, w)
    step(res, 'bỏ xe trống')
    // XE TRỐNG bị bỏ lúc xác nhận (11/10): xác nhận xong mà còn xe nháp trống thì kế hoạch thành "Chờ ĐVVT phản hồi" với 0 xe chờ
    // (syncPlanStatus thấy xe DRAFT cạnh xe CONFIRMED) — đo 11/10 trên QA61WH. Từ 15/10 kéo thả cũng bỏ xe hết OD ngay; đây còn gác xe
    // trống sót từ trước. Xe đã chốt bị kéo hết đơn đã thành ĐÃ BỎ ở writeTrips (giữ vết).
    const removedIds = new Set(removed.map(r => r.id))
    const empties = full.trips.filter(t => !t.ods.length && statusOf(t) === 'DRAFT' && !removedIds.has(t.id))
    for (let i = 0; i < empties.length; i += 300) {
      const { error } = await db.from('dispatch_trip').delete().in('id', empties.slice(i, i + 300).map(t => t.id))
      if (error) throw error
    }
    step(res, 'đánh dấu xe chờ ĐVVT')
    if (!w.rolled_back) await markTendered(tender)
    if (!w.rolled_back) await logPlanEvent(full as PlanRow, actorOf(req), full.status === 'DRAFT' ? 'DISPATCH_PLAN_CONFIRMED' : 'DISPATCH_PLAN_SAVED',
      `${full.status === 'DRAFT' ? 'xác nhận' : 'LƯU sửa kế hoạch —'} ${direct.length - w.unchanged} xe ghi vào Kế hoạch xuất${w.unchanged ? ` · ${w.unchanged} xe mở khoá không đổi (khoá lại)` : ''}${w.removed ? ` · xoá ${w.removed} xe đã chốt` : ''}${tender.length ? ` · ${tender.length} xe chờ ĐVVT phản hồi` : ''}${empties.length ? ` · bỏ ${empties.length} xe trống` : ''}`)
    if (!w.rolled_back) await dropEdit(full.id)   // đã lưu hết — bản chụp không còn gì để khôi phục (trước syncPlanStatus: nó soi bản chụp)
    const status = await syncPlanStatus(full as PlanRow, req.user?.name ?? null)
    step(res, 'đơn còn ở khung chờ về Chờ điều')
    const returned_to_wait = w.rolled_back ? 0 : await releasePoolToWait(full.id)
    await writeSummary(full as PlanRow)
    return ok(res, { plan_id: full.id, status, trips: w.rolled_back ? 0 : direct.length, tendered: w.rolled_back ? 0 : tender.length, tendered_group_codes: w.rolled_back ? [] : tender.map(t => t.group_code), discarded_empty: empties.length, returned_to_wait, lines: w.lines, group_codes: w.group_codes, unchanged: w.unchanged, removed: w.removed, replan: w.replan, replan_error: w.replan_error, derive_failed: w.derive_failed, derive_message: w.derive_message, rolled_back: w.rolled_back })
  } catch (e) { return failAny(res, e) }
}

// ── POST /tms/dispatch/trips/:id/settle — chốt MỘT xe (kế hoạch đang chờ ĐVVT: xe nháp / xe bị từ chối đã sửa ĐVVT; xe đã chốt vừa sửa) ─
async function settleTripInner(req: Request, res: Response) {
  try {
    const got = await loadTrip(req, String(req.params.id), { editable: true })
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    const full = (await readPlan(plan.id))!
    const trip = full.trips.find(t => t.id === got.trip.id)!
    if (!trip.ods.length) return fail(res, 422, 'TRIP_EMPTY', 'Xe không còn OD nào')
    const wh = await loadWarehouse(plan.warehouse_id)
    if (!wh) return fail(res, 'Không tìm thấy kho', 404)
    const g = await tripGuards(req, full, [trip], new Set([trip.group_code].filter(gc => ownGcsOf(full, null).has(gc))))
    if (g) return sendErr(res, g)
    const saved = (await savedGcsOf([trip.group_code])).has(trip.group_code)
    const flags = await tenderFlags([trip])
    const needs = !saved && !!trip.transport_company_id && flags.get(trip.transport_company_id) === true
    let w: WriteResult | null = null
    if (needs) await markTendered([trip])
    else {
      const r = await writeTrips(req, res, full, wh, [trip])
      if ('err' in r) return sendErr(res, r)
      w = r
    }
    await rebaseEdit(plan.id, [trip.id])
    const status = await syncPlanStatus(plan, req.user?.name ?? null)
    if (status === 'CONFIRMED') await releasePoolToWait(plan.id)   // xe cuối cùng chốt ⇒ đơn còn ở khung chờ về Chờ điều (13/10)
    await writeSummary(plan)
    return ok(res, { trip_id: trip.id, group_code: trip.group_code, trip_status: needs ? 'TENDERED' : w?.rolled_back ? statusOf(trip) : 'CONFIRMED', plan_status: status, lines: w?.lines ?? 0, replan: w?.replan ?? null, replan_error: w?.replan_error ?? null, derive_failed: w?.derive_failed ?? false, derive_message: w?.derive_message ?? null, rolled_back: w?.rolled_back ?? false })
  } catch (e) { return failAny(res, e) }
}

// ── POST /tms/dispatch/trips/:id/respond — ghi câu trả lời của ĐVVT cho xe đang chờ (đợt A: điều vận ghi thay) ───
async function respondTripInner(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zRespond>
    const got = await loadTrip(req, String(req.params.id), { allow: ['TENDERED'] })
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    const t = now()
    const actor = req.user?.name ?? null
    if (!b.accept) {
      const { error } = await db.from('dispatch_trip').update({ status: 'DECLINED', responded_at: t, response_by: actor, response_note: b.note?.trim() || null, updated_at: t }).eq('id', got.trip.id)
      if (error) throw error
      const status = await syncPlanStatus(plan, actor)
      await writeSummary(plan)
      return ok(res, { trip_id: got.trip.id, group_code: got.trip.group_code, trip_status: 'DECLINED', plan_status: status })
    }
    const full = (await readPlan(plan.id))!
    const trip = full.trips.find(x => x.id === got.trip.id)!
    const wh = await loadWarehouse(plan.warehouse_id)
    if (!wh) return fail(res, 'Không tìm thấy kho', 404)
    const g = await tripGuards(req, full, [trip])
    if (g) return sendErr(res, g)
    const { error } = await db.from('dispatch_trip').update({ responded_at: t, response_by: actor, response_note: b.note?.trim() || null, updated_at: t }).eq('id', trip.id)
    if (error) throw error
    const w = await writeTrips(req, res, full, wh, [trip])
    if ('err' in w) return sendErr(res, w)
    await rebaseEdit(plan.id, [trip.id])
    const status = await syncPlanStatus(plan, actor)
    if (status === 'CONFIRMED') await releasePoolToWait(plan.id)   // xe chờ cuối cùng được nhận ⇒ đơn còn ở khung chờ về Chờ điều (13/10)
    await writeSummary(plan)
    return ok(res, { trip_id: trip.id, group_code: trip.group_code, trip_status: w.rolled_back ? statusOf(trip) : 'CONFIRMED', plan_status: status, lines: w.lines, replan: w.replan, replan_error: w.replan_error, derive_failed: w.derive_failed, derive_message: w.derive_message, rolled_back: w.rolled_back })
  } catch (e) { return failAny(res, e) }
}

// ── POST /tms/dispatch/plans/:id/reopen — MỞ KHOÁ xe đã vào Kế hoạch xuất để sửa trên bàn ghép xe ─────────────────────────────────────
// 23/10 (user chốt "khi bấm Sửa ⇒ thay đổi gì sẽ có nút Lưu, lưu xong thì mới tính kế hoạch mới"): mở khoá chỉ đưa xe về NHÁP trên bàn —
// Kế hoạch xuất · chuyến bên Xuất · khung giờ GIỮ NGUYÊN tới khi Lưu (cửa Xác nhận) hoặc Khôi phục. Trước 23/10 mở khoá gỡ dòng Kế hoạch xuất
// ngay (RPC dispatch_reopen_trips), chuyến ngừng, khung giờ nhả — kể cả chuyến đang có hàng (17/10, hỏi một lần rồi `force`). Chụp bản đã lưu
// (nếu chưa có) trước khi đổi gì. Chuyến bên Xuất ĐÃ HOÀN THÀNH thì không mở khoá (không còn gì sửa được). Không trip_ids = mọi xe đã chốt.
export const zReopen = z.object({ trip_ids: z.array(zId).min(1).max(300).optional() })
async function reopenPlanInner(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zReopen>
    const full = await readPlan(String(req.params.id))
    if (!full) return fail(res, 'Không tìm thấy kế hoạch', 404)
    if (!whAllowed(req, full.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    if (full.status === 'DISCARDED') return fail(res, 409, 'PLAN_NOT_DRAFT', 'Kế hoạch đã xoá')
    const want = full.trips.filter(t => statusOf(t) === 'CONFIRMED' && (!b.trip_ids || b.trip_ids.includes(t.id)))
    if (!want.length) return fail(res, 422, 'NOTHING_TO_REOPEN', 'Không có xe nào đã vào Kế hoạch xuất để mở khoá')
    step(res, 'tình trạng chuyến bên Xuất của các xe (đã hoàn thành)')
    const hold = await outboundHoldState(want.map(t => t.group_code))
    const blockedGc = new Map<string, string>()
    for (const t of want) if (hold.get(t.group_code)?.status === 'COMPLETED') blockedGc.set(t.group_code, 'Chuyến bên Xuất ĐÃ HOÀN THÀNH — chứng từ đã chốt, không sửa được (muốn sửa số thì sửa DO ở tab DO SAP)')
    const open = want.filter(t => !blockedGc.has(t.group_code))
    const actor = actorOf(req)
    if (open.length) {
      step(res, 'chụp bản đã lưu (RPC dispatch_edit_begin)')
      await beginEdit(full.id, actor)
      // MỞ KHOÁ TỪNG XE (trip_ids) = xe sửa được ngay ⇒ gỡ luôn cờ khoá tay (22/10, C94); "Mở lại" CẢ kế hoạch giữ cờ cũ (khoá để Tối ưu lại không đụng)
      const ids = open.map(t => t.id)
      for (let i = 0; i < ids.length; i += 300) {
        const { error } = await db.from('dispatch_trip').update({ status: 'DRAFT', updated_at: now(), ...(b.trip_ids?.length ? { locked: false } : {}) }).in('id', ids.slice(i, i + 300)).eq('status', 'CONFIRMED')
        if (error) throw error
      }
      await logPlanEvent(full as PlanRow, actor, 'DISPATCH_PLAN_REOPENED', `mở khoá ${open.length} xe để sửa trên bàn (Kế hoạch xuất · chuyến · khung giờ giữ nguyên tới khi Lưu): ${open.map(t => t.group_code).slice(0, 8).join(', ')}${open.length > 8 ? ` … +${open.length - 8} xe` : ''}`)
    }
    step(res, 'trạng thái + tổng kết kế hoạch')
    const status = await syncPlanStatus(full as PlanRow, req.user?.name ?? null)
    await writeSummary(full as PlanRow)
    return ok(res, { ...(await readPlan(full.id)), reopened: { trips: open.length, group_codes: open.map(t => t.group_code), blocked: want.filter(t => blockedGc.has(t.group_code)).map(t => ({ group_code: t.group_code, reason: blockedGc.get(t.group_code)! })), warned: [], plan_status: status, replan_error: null } })
  } catch (e) { return failAny(res, e) }
}

// ── POST /tms/dispatch/plans/:id/edit — SỬA (chụp bản đã lưu) · KHÔI PHỤC (bỏ mọi thay đổi chưa Lưu) — 23/10 ──────────────────────────
export const zEdit = z.object({ action: z.enum(['begin', 'restore', 'end']) })
async function editPlanInner(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zEdit>
    const full = await readPlan(String(req.params.id))
    if (!full) return fail(res, 'Không tìm thấy kế hoạch', 404)
    if (!whAllowed(req, full.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    if (full.status === 'DISCARDED') return fail(res, 409, 'PLAN_NOT_DRAFT', 'Kế hoạch đã xoá')
    const actor = actorOf(req)
    if (b.action === 'begin') {
      await beginEdit(full.id, actor)
      // trả chữ ký bản chụp + dấu phiên bản (23/10, "phần chuyển phải mượt"): bàn vá thẳng vào kế hoạch đang giữ, không tải lại cả kế hoạch
      const [edit, st] = await Promise.all([editSigOf(full.id), planStamp(full.id)])
      return ok(res, { plan_id: full.id, edit, stamp: st?.stamp ?? null })
    }
    // VỀ CHẾ ĐỘ XEM (23/10, công tắc Xem | Sửa trên bàn): chỉ khi bàn CHƯA khác bản đã lưu — có thay đổi thì phải Lưu hoặc Khôi phục.
    // Bỏ bản chụp (không còn gì để khôi phục); thuê kế hoạch (withPlanLease) nên không ai kéo thả chen giữa lúc so và lúc bỏ.
    if (b.action === 'end') {
      const sig = await editSigOf(full.id)
      if (!sig) return ok(res, { plan_id: full.id, edit: null, stamp: (await planStamp(full.id))?.stamp ?? null })
      const cur: EditSig = { trips: full.trips.map(t => ({ id: t.id, status: t.status })), ods: full.trips.flatMap(t => t.ods.map(o => ({ od_number: o.od_number, trip_id: t.id }))) }
      if (editDirty(sig, cur)) return fail(res, 409, 'EDIT_DIRTY', `${planLabel(full as PlanRow)} có thay đổi chưa Lưu — bấm Lưu hoặc Khôi phục rồi mới về chế độ Xem.`)
      await dropEdit(full.id)
      const { error: uErr } = await db.from('dispatch_plan').update({ updated_at: now() }).eq('id', full.id)   // dấu phiên bản đổi ⇒ bàn khác ẩn Lưu / Khôi phục
      if (uErr) throw uErr
      return ok(res, { plan_id: full.id, edit: null, stamp: (await planStamp(full.id))?.stamp ?? null })
    }
    // hỏi trước (đang giữ thuê kế hoạch nên không đua): RPC báo NO_EDIT bằng P0002, PostgREST đổi thành 500 không mã ⇒ người bấm thấy "Lỗi hệ thống"
    if (!(await editBaseOf(full.id))) return fail(res, 409, 'NO_EDIT', 'Kế hoạch không có thay đổi nào chưa Lưu — không có gì để khôi phục')
    step(res, 'khôi phục bản đã lưu (RPC dispatch_edit_restore)')
    const { data, error } = await db.rpc('dispatch_edit_restore', { p_plan_id: full.id })
    if (error) {
      if (error.code === 'P0002') return fail(res, 409, 'NO_EDIT', 'Kế hoạch không có thay đổi nào chưa Lưu — không có gì để khôi phục')
      throw error
    }
    const r = (data ?? {}) as { trips?: number; ods?: number }
    await logPlanEvent(full as PlanRow, actor, 'DISPATCH_PLAN_RESTORED', `KHÔI PHỤC bản đã lưu — bỏ mọi thay đổi chưa Lưu (${r.trips ?? 0} xe · ${r.ods ?? 0} dòng đơn dựng lại)`)
    const status = await syncPlanStatus(full as PlanRow, actor)
    await writeSummary(full as PlanRow)
    return ok(res, { ...(await readPlan(full.id)), restored: { trips: r.trips ?? 0, ods: r.ods ?? 0, plan_status: status } })
  } catch (e) { return failAny(res, e) }
}
export const editPlan = withPlanLease(editPlanInner)

// ── POST /tms/dispatch/plans/:id/move-date — ĐỔI NGÀY CẢ XE (19/10, user: "đổi ngày dễ như bên Kế hoạch xuất; giữ Số xe; xe đã đặt
// khung giờ thì cho đổi và nhả khung") ──────────────────────────────────────────────────────────────────────────────────────────
// Dời NGUYÊN xe (đơn · ĐVVT · dòng xe · Số xe giữ nguyên như Excel bulk-date, mã mang ngày cũ — chấp nhận) sang kế hoạch cùng kho / mảng
// của ngày mới (đang mở hoặc đã xác nhận đều nhận; chưa có thì lập — toàn xe đã chốt ⇒ kế hoạch mới ở trạng thái đã xác nhận).
// Xe ĐÃ CHỐT: dòng Kế hoạch xuất đổi ngày xuất ⇒ dội chuyến Xuất kho (ngày giao) + lệnh VC (ngày); khung giờ đã đặt bị NHẢ vì khung gắn
// ngày (RPC nguyên tử, ĐVVT đặt lại) — ghi sự kiện PLAN_DATE_CHANGED (ai · lúc nào · lý do) lên chuỗi tình trạng xe.
// Chặn PER-XE (cùng luật đổi ngày của tab Kế hoạch xuất, KHÔNG có force — dời ngày một xe đang bốc hàng không có nghĩa): chuyến đã
// hoàn thành / đang xuất / đã quét / giữ nhặt lẻ ⇒ đơn rớt lẻ thì đổi ngày TỪNG ĐƠN (FE: mở lại xe → hoãn đơn → xác nhận lại).
// Xe nháp / chờ ĐVVT / từ chối: chỉ chuyển dòng kế hoạch. Quyền dispatch.confirm (đụng xe đã chốt).
export const zMoveDate = z.object({ trip_ids: z.array(zId).min(1).max(300), new_date: zDay, reason: zText(1, 500).optional() })
async function moveTripsDateInner(req: Request, res: Response) {
  let tgLease: { id: string; token: string } | null = null   // kế hoạch ĐÍCH cũng phải thuê (22/12): nạp đơn / ghép bên đó chen giữa là đơn đứng hai dòng
  const freeTarget = async () => { const l = tgLease; tgLease = null; if (l) await releasePlan(l.id, l.token) }
  try {
    const b = req.body as z.infer<typeof zMoveDate>
    const full = await readPlan(String(req.params.id))
    if (!full) return fail(res, 'Không tìm thấy kế hoạch', 404)
    if (!whAllowed(req, full.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    if (full.status === 'DISCARDED') return fail(res, 409, 'PLAN_NOT_DRAFT', 'Kế hoạch đã bỏ')
    if (b.new_date === full.plan_date) return fail(res, 400, 'SAME_DATE', `Xe đang ở ngày ${dmyOf(full.plan_date)} rồi — chọn ngày khác`)
    const want = full.trips.filter(t => b.trip_ids.includes(t.id) && statusOf(t) !== 'DISCARDED')
    if (!want.length) return fail(res, 404, 'TRIP_NOT_FOUND', 'Không có xe nào như đã chọn trong kế hoạch này (tải lại trang)')
    // 23/10: xe đã chốt đang MỞ KHOÁ sửa (nháp mà Số xe còn dòng Kế hoạch xuất) — phần đã lưu và phần đang sửa khác nhau, dời ngày lúc này
    // là dời bản nào? Lưu (hoặc Khôi phục) trước
    const editingSaved = await savedGcsOf(want.filter(t => statusOf(t) !== 'CONFIRMED').map(t => t.group_code))
    if (editingSaved.size) return fail(res, 409, 'TRIP_EDITING', `Xe ${[...editingSaved].join(', ')} đang mở khoá sửa chưa Lưu — bấm Lưu (hoặc Khôi phục) trước rồi đổi ngày`)
    const confirmed = want.filter(t => statusOf(t) === 'CONFIRMED')
    step(res, 'tình trạng chuyến bên Xuất của các xe (đã hoàn thành / đang xuất / đã quét / giữ nhặt lẻ)')
    const hold = await outboundHoldState(confirmed.map(t => t.group_code))
    const blocked: { group_code: string; seq: number; reason: string }[] = []
    for (const t of confirmed) {
      const h = hold.get(t.group_code)
      if (!h) continue
      const why = h.status === 'COMPLETED' ? 'Chuyến bên Xuất ĐÃ HOÀN THÀNH — ngày không đổi được nữa'
        : h.status === 'IN_PROGRESS' ? 'Chuyến bên Xuất ĐANG XUẤT HÀNG — chờ hoàn thành rồi mới đổi ngày'
        // 24/10 (rà chuỗi): Tạm dừng = kho ĐÃ BẮT ĐẦU (giữ cửa xuất, có việc kho) — dời sang ngày sau thì kho quét bị chặn "ngày tương lai"
        // mà cửa vẫn bị chiếm tới khi ai đó Bỏ bắt đầu; kho Bỏ bắt đầu trước
        : h.status === 'PAUSED' ? 'Chuyến bên Xuất ĐÃ BẮT ĐẦU (đang Tạm dừng, giữ cửa xuất) — kho Bỏ bắt đầu trước rồi mới đổi ngày'
        : h.scanned > 0 ? `Chuyến đã quét ${h.scanned} (base) — hàng đã lên xe thì không dời cả xe; đơn rớt lẻ: đổi ngày TỪNG ĐƠN (chưa quét)`
        : h.loose_held ? 'Chuyến đang GIỮ HÀNG NHẶT LẺ ở vị trí chờ — gỡ trả hàng trên chuyến rồi mới đổi ngày' : null
      if (why) blocked.push({ group_code: t.group_code, seq: t.seq, reason: why })
    }
    const blockedGc = new Set(blocked.map(x => x.group_code))
    const moving = want.filter(t => !blockedGc.has(t.group_code))
    if (!moving.length) return fail(res, 409, 'ALL_BLOCKED', blocked.map(x => `#${x.seq} ${x.group_code}: ${x.reason}`).join('\n'))
    // ĐƠN MÁY CHIA HAI XE (24/10): một DO trên xe dời và cả trên xe KHÔNG dời ⇒ một đơn hai ngày — chọn cả các xe đó (rào DB cũng chặn,
    // nhưng nói rõ xe nào ở đây thì người biết phải làm gì)
    {
      const movingIds = new Set(moving.map(x => x.id))
      const live = full.trips.filter(x => statusOf(x) !== 'DISCARDED')
      const split = uniq(moving.flatMap(x => x.ods.map(o => o.od_number)))
        .map(od => ({ od, others: live.filter(x => !movingIds.has(x.id) && x.ods.some(o => o.od_number === od)) }))
        .filter(x => x.others.length)
      if (split.length) return fail(res, 409, 'OD_SPLIT_ACROSS_TRIPS', split.slice(0, 5).map(x => `DO ${x.od} còn phần trên xe ${x.others.map(o => `#${o.seq}`).join(', ')}`).join('\n') + '\nĐơn máy chia nhiều xe phải dời CÙNG nhau — chọn thêm các xe đó rồi đổi ngày.')
    }
    const t = now()
    const actor = actorOf(req)
    // kế hoạch đích: cùng kho + mảng, ngày mới — ưu tiên bản đang mở, không có thì bản đã xác nhận, không có nữa thì lập
    step(res, `kế hoạch đích ngày ${dmyOf(b.new_date)}`)
    const seg = full.segment ?? 'SALES'
    const { data: cands, error: cErr } = await db.from('dispatch_plan').select('*').eq('warehouse_id', full.warehouse_id).eq('plan_date', b.new_date).eq('segment', seg).neq('status', 'DISCARDED').order('created_at', { ascending: false })
    if (cErr) throw cErr
    const candRows = (cands ?? []) as PlanRow[]
    let target: PlanRow | null = candRows.find(p => p.status === 'DRAFT' || p.status === 'TENDERED') ?? candRows[0] ?? null
    let targetCreated = false
    if (!target) {
      const allConfirmed = moving.every(x => statusOf(x) === 'CONFIRMED')
      const { data: np, error: iErr } = await db.from('dispatch_plan').insert({
        id: randomUUID(), warehouse_id: full.warehouse_id, plan_date: b.new_date, segment: seg, status: allConfirmed ? 'CONFIRMED' : 'DRAFT', engine_version: ENGINE_VERSION,
        params: asJson({ ...((full.params ?? {}) as Record<string, unknown>), pool_ods: 0, in_plan: 0, excluded: [], baseline: null, moved_from: full.plan_date }),
        summary: asJson({}), unplanned: asJson([]), created_by: actor, updated_at: t,
        ...(allConfirmed ? { confirmed_at: t, confirmed_by: actor } : {}),
      }).select('*').single()
      if (iErr?.code === '23505') return fail(res, 409, 'PLAN_BUSY', `Kế hoạch ngày ${dmyOf(b.new_date)} vừa được lập ở một lượt khác — tải lại rồi đổi ngày lại.`)
      if (iErr) throw iErr
      target = np as PlanRow
      targetCreated = true
      await logPlanEvent(target, actor, 'DISPATCH_PLAN_CREATED', `tự lập khi dời ${moving.length} xe từ ngày ${dmyOf(full.plan_date)}${b.reason ? ` · ${b.reason}` : ''}`)
    }
    const tgToken = await leasePlan(target.id)
    if (!tgToken) return fail(res, 409, 'PLAN_BUSY', `Kế hoạch ngày ${dmyOf(b.new_date)} đang được người khác cập nhật — đợi vài giây rồi đổi ngày lại.`)
    tgLease = { id: target.id, token: tgToken }
    // số thứ tự nối tiếp trong kế hoạch đích (Số xe giữ nguyên)
    const { data: tgTop, error: tErr } = await db.from('dispatch_trip').select('seq').eq('plan_id', target.id).order('seq', { ascending: false }).limit(1)
    if (tErr) throw tErr
    let seq = Number((tgTop ?? [])[0]?.seq ?? 0)
    // 24/10: xe + dòng đơn sang kế hoạch đích + Kế hoạch xuất đổi ngày trong MỘT giao dịch (RPC dispatch_move_trips_date) — bản cũ ghi từng
    // bước rời: đơn máy chia hai xe vấp rào "một đơn một ngày" GIỮA CHỪNG ⇒ xe đã sang ngày mới mà Kế hoạch xuất vẫn ngày cũ
    step(res, `chuyển ${moving.length} xe sang kế hoạch ${dmyOf(b.new_date)} + Kế hoạch xuất đổi ngày (một giao dịch)`)
    const gcs = moving.filter(x => statusOf(x) === 'CONFIRMED').map(x => x.group_code)   // ≤ 300 (trip_ids tối đa 300)
    const { data: nLines, error: mErr } = await db.rpc('dispatch_move_trips_date', {
      p_trip_ids: moving.map(x => x.id), p_seqs: moving.map((_, i) => seq + i + 1), p_target: target.id, p_gcs: gcs, p_date: b.new_date, p_actor: actor ?? '',
    })
    if (mErr) {
      // giao dịch đã quay lui — kế hoạch đích vừa tự lập (rỗng) không được ở lại thành "kế hoạch 0 xe" của ngày đó
      if (targetCreated) await db.from('dispatch_plan').delete().eq('id', target.id)
      throw mErr
    }
    // bản đã lưu của HAI kế hoạch theo kịp (23/10): Khôi phục bên cũ không dựng lại xe đã đi, bên mới không xoá xe vừa tới
    await rebaseEdit(full.id, moving.map(x => x.id), false)
    await rebaseEdit(target.id, moving.map(x => x.id))
    let lines = Number(nLines ?? 0), released = 0, replan_error: string | null = null
    if (gcs.length) {
      // khung giờ gắn NGÀY ⇒ nhả chỗ đã đặt qua RPC nguyên tử (đếm chỗ không ghi tay); ĐVVT đặt lại ở ngày mới
      step(res, 'nhả khung giờ đã đặt của các xe')
      const ords = (await fetchAllByIdChunks(gcs, c => db.from('TmsOrder').select('id, order_code').in('order_code', c).or('plan_dropped.is.null,plan_dropped.eq.false').order('id'))) as { id: string; order_code: string }[]
      const gcOfOrder = new Map(ords.map(o => [o.id, o.order_code]))
      const relByGc = new Map<string, number>()
      if (gcOfOrder.size) {
        const { data: slots, error: sErr } = await db.from('TmsVehicleSlot').select('id, order_id').in('order_id', [...gcOfOrder.keys()]).not('slot_id', 'is', null)
        if (sErr) throw sErr
        for (const s of slots ?? []) {
          const { error } = await db.rpc('vehicle_slot_release', { p_vslot_id: s.id, p_actor: actor })
          if (error) throw error
          released++
          const gc = gcOfOrder.get(s.order_id) ?? ''
          relByGc.set(gc, (relByGc.get(gc) ?? 0) + 1)
        }
      }
      await logOutboundEvents(moving.filter(x => statusOf(x) === 'CONFIRMED').map(x => ({
        group_code: x.group_code, event_type: 'PLAN_DATE_CHANGED', source: 'PLAN' as const, actor, old_value: full.plan_date, new_value: b.new_date,
        detail: `Bàn ghép xe dời xe #${x.seq} ${x.group_code} từ ${dmyOf(full.plan_date)} sang ${dmyOf(b.new_date)}${b.reason ? ` — ${b.reason}` : ''}${relByGc.get(x.group_code) ? ` · đã nhả ${relByGc.get(x.group_code)} khung giờ, ĐVVT đặt lại` : ''}`,
      })))
      step(res, 'dội chuyến Xuất kho + lệnh VC theo ngày mới')
      replan_error = (await replanSafe(req, gcs, 'move-date', { deriveErr: true })).replan_error
    }
    step(res, 'trạng thái + tổng kết hai kế hoạch')
    const plan_status = await syncPlanStatus(full as PlanRow, actor)
    await writeSummary(full as PlanRow)
    const target_status = await syncPlanStatus(target, actor)
    await writeSummary(target)
    await freeTarget()   // nhả trước khi trả lời, như leasedRun
    return ok(res, { ...(await readPlan(full.id)), moved: { trips: moving.length, group_codes: moving.map(x => x.group_code), lines, slots_released: released, blocked, target_plan_id: target.id, target_created: targetCreated, target_status, plan_status, replan_error } })
  } catch (e) { return failAny(res, e) } finally { await freeTarget().catch(e => console.error('[dispatch] nhả thuê kế hoạch đích hỏng', e)) }
}
export const moveTripsDate = withPlanLease(moveTripsDateInner)

// ── DELETE /tms/dispatch/plans/:id — XOÁ KẾ HOẠCH (23/10, user: "đơn giản chỉ là 1 nút để giải quyết lỡ tay tạo nhầm kế hoạch — xoá nó đi") ─
// MỘT cửa cho mọi trạng thái (thay Bỏ nháp · Bỏ xe chưa chốt · Huỷ kế hoạch = mở lại + bỏ). XOÁ MỀM: kế hoạch + xe ở lại với trạng thái ĐÃ XOÁ
// (xem lại được, vết từng Số xe vẫn ở popup tình trạng xe); xe đã chốt giữ dòng đơn làm lịch sử. Xe đã vào Kế hoạch xuất: gỡ dòng ⇒ chuyến bên
// Xuất NGỪNG (giữ lại, không ghi đè — Số xe đó không bao giờ dùng lại, `takenSeqs`), lệnh VC nhả khung giờ. Bên Xuất đã bắt đầu / đã quét /
// giữ nhặt lẻ / hoàn thành ở BẤT KỲ xe nào ⇒ chặn cả kế hoạch, nêu từng xe (user chốt "bắt buộc bên Xuất phải gỡ ra thì Kế hoạch mới xoá được").
async function discardPlanInner(req: Request, res: Response) {
  try {
    const full = await readPlan(String(req.params.id))
    if (!full) return fail(res, 'Không tìm thấy kế hoạch', 404)
    if (!whAllowed(req, full.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    if (full.status === 'DISCARDED') return fail(res, 409, 'PLAN_NOT_DRAFT', 'Kế hoạch đã xoá')
    const t = now()
    const actor = actorOf(req)
    step(res, 'xe đã vào Kế hoạch xuất (kể cả xe đang mở khoá / đã xoá trong lúc sửa)')
    const base = await editBaseOf(full.id)
    const liveTrips = full.trips.filter(x => statusOf(x) !== 'DISCARDED')
    const refs = new Map<string, SavedRef>()
    for (const x of [...liveTrips, ...(base?.trips ?? [])]) if (!refs.has(x.group_code)) refs.set(x.group_code, { id: x.id, group_code: x.group_code, seq: x.seq })
    // Chỉ Số xe kế hoạch này ĐÃ ghi (ownGcsOf) — Số xe nháp lỡ trùng dòng của kế hoạch khác thì không gỡ dòng kia (SAP-02)
    const own = ownGcsOf(full, base)
    const saved = new Set([...await savedGcsOf([...refs.keys()])].filter(gc => own.has(gc)))
    const savedRefs = [...refs.values()].filter(r => saved.has(r.group_code))
    // route chỉ đòi dispatch.plan (xoá nháp); gỡ xe đã vào Kế hoạch xuất là việc của quyền XÁC NHẬN — cùng quyền với cửa Mở khoá / Lưu
    if (savedRefs.length && req.user?.is_superadmin !== true && !(req.user?.module_permissions?.dispatch ?? []).includes('confirm'))
      return fail(res, 403, 'FORBIDDEN', `Kế hoạch có ${savedRefs.length} xe đã vào Kế hoạch xuất — xoá cần quyền Xác nhận điều vận`)
    if (savedRefs.length) {
      step(res, 'bên Xuất đã làm gì trên các chuyến (đã bắt đầu / đã quét / giữ nhặt lẻ / hoàn thành)')
      const ob = await outboundBlocks(savedRefs.map(r => ({ t: r, kind: 'DELETE' as const })), [])
      if (ob.blocks.length) {
        const bs = ob.blocks
        return fail(res, 409, 'PLAN_HAS_OUTBOUND_WORK', `Chưa xoá được kế hoạch — ${bs.length} xe bên Xuất kho đã làm, KHÔNG có gì bị xoá:\n${bs.slice(0, 8).map(b => `• Xe #${b.seq} ${b.group_code}: ${b.reason}`).join('\n')}${bs.length > 8 ? `\n• … và ${bs.length - 8} xe nữa` : ''}\nTrao đổi với kho gỡ bên Xuất trước; hoặc chỉ bỏ các đơn / xe chưa thực thi ở chế độ Sửa rồi Lưu.`)
      }
      step(res, 'gỡ dòng Kế hoạch xuất (RPC dispatch_commit_lines)')
      await commitLines([...saved], [])
    }
    // danh sách DO của từng xe (20/10, user: "cần biết list các DO trong chiếc xe bị xoá") — đọc TRƯỚC khi dọn dòng OD
    const odsOf = (r: SavedRef) => uniq([...(full.trips.find(x => x.id === r.id)?.ods ?? []), ...(base?.ods ?? []).filter(o => o.trip_id === r.id)].map(o => o.od_number))
    step(res, 'xe + kế hoạch ⇒ ĐÃ XOÁ')
    const liveIds = liveTrips.map(x => x.id)
    for (let i = 0; i < liveIds.length; i += 300) {
      const { error } = await db.from('dispatch_trip').update({ status: 'DISCARDED', updated_at: t }).in('id', liveIds.slice(i, i + 300))
      if (error) throw error
    }
    // DỌN DÒNG OD (11/10): khung chờ + dòng của xe CHỈ ở bàn (chưa từng chốt) — Ba Vì mỗi nháp mang ~3.500 dòng Chờ điều. Xe đã chốt GIỮ dòng (lịch sử).
    const { error: poolErr } = await db.from('dispatch_trip_od').delete().eq('plan_id', full.id).is('trip_id', null)
    if (poolErr) throw poolErr
    const draftOnly = liveTrips.filter(x => !saved.has(x.group_code)).map(x => x.id)
    for (let i = 0; i < draftOnly.length; i += 300) {
      const { error } = await db.from('dispatch_trip_od').delete().eq('plan_id', full.id).in('trip_id', draftOnly.slice(i, i + 300))
      if (error) throw error
    }
    const { error: pErr } = await db.from('dispatch_plan').update({ status: 'DISCARDED', updated_at: t }).eq('id', full.id)
    if (pErr) throw pErr
    await dropEdit(full.id)
    await logOutboundEvents([...refs.values()].map(r => ({ group_code: r.group_code, event_type: saved.has(r.group_code) ? 'PLAN_TRIP_DELETED' : 'PLAN_TRIP_DISCARDED', source: 'PLAN' as const, actor,
      detail: `Xoá kế hoạch ngày ${dmyOf(full.plan_date)} — xe #${r.seq} ${r.group_code}${saved.has(r.group_code) ? ' (đã vào Kế hoạch xuất: gỡ dòng, chuyến bên Xuất ngừng giữ lại để tra cứu, khung giờ nhả)' : ''} · DO: ${odsOf(r).join(', ') || '(trống)'}` })))
    let replan_error: string | null = null
    if (saved.size) {
      step(res, 'dội chuyến Xuất kho (ngừng chuyến + nhả khung giờ)')
      replan_error = (await replanSafe(req, [...saved], 'delete plan')).replan_error
    }
    await logPlanEvent(full as PlanRow, actor, 'DISPATCH_PLAN_DISCARDED', `XOÁ kế hoạch · ${liveTrips.length} xe${saved.size ? ` (${saved.size} xe đã vào Kế hoạch xuất — gỡ dòng, chuyến ngừng)` : ''}`)
    return ok(res, { id: full.id, status: 'DISCARDED', discarded_trips: liveTrips.length, removed_from_khvc: saved.size, replan_error })
  } catch (e) { return failAny(res, e) }
}

// ── GET /tms/dispatch/history — LỊCH SỬ ĐIỀU VẬN của kho (19/10 hỏi "lịch sử với xoá chuyến, xoá kế hoạch"; 20/10 user: "thay vì lịch sử
// ngày, cho lịch sử toàn bộ, có search / filter — nơi tập kết và kiểm tra"): mọi vết outbound_events mang tiền tố Số xe của kho (`<MãKho>_X_`)
// — vết mức kế hoạch (lập · xác nhận · mở lại · bỏ / huỷ) + vết của TỪNG Số xe, KỂ CẢ xe đã bỏ / đã xoá (không còn trên bàn nên popup tình
// trạng xe không mở được). Phân trang SERVER (sổ vết lớn theo lịch sử — không kéo cả bảng); lọc: ngày kế hoạch (tiền tố kho×ngày) · khoảng
// ngày thao tác (ngày VN) · loại việc · tìm (Số xe / DO / người / chi tiết). Mới nhất trước.
export const zHistoryQuery = z.object({
  warehouse_id: zId, plan_date: zDay.optional(), from: zDay.optional(), to: zDay.optional(),
  types: zText(1, 2000).optional(), q: zText(1, 100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(), page_size: z.coerce.number().int().min(1).max(200).optional(),
})
export async function dispatchHistory(req: Request, res: Response) {
  try {
    const qy = req.query as unknown as z.infer<typeof zHistoryQuery>
    if (!whAllowed(req, qy.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    const wh = await loadWarehouse(qy.warehouse_id)
    if (!wh) return fail(res, 'Không tìm thấy kho', 404)
    const prefix = qy.plan_date ? codePrefixOf(wh.code, qy.plan_date).replace(/_$/, '') : `${wh.code}_X_`
    const page = qy.page ?? 1, size = qy.page_size ?? 100
    const q = (qy.q ?? '').replace(/[,()%*\\"']/g, ' ').trim()   // ký tự điều khiển của bộ lọc PostgREST bỏ đi — tìm chữ, không tìm biểu thức
    // SỔ VẾT SỐNG VÀI NĂM (user 20/10: "dữ liệu của nó sẽ là rất nhiều ngày, vài năm") — ước lượng Ba Vì ~1.500–2.000 vết/ngày ⇒ ~0,5 triệu/năm.
    // Không lọc ngày kế hoạch (tiền tố một ngày đã hẹp) thì khoảng thời gian là THỨ GIỮ câu lệnh nhẹ: tối đa 1 năm; tìm chữ (ilike trong tập
    // đã lọc) tối đa 3 tháng. Vượt ⇒ 400 nêu cách thu hẹp, KHÔNG cắt âm thầm (luật danh sách lớn). Không gửi "từ" ⇒ lùi đúng trần.
    let from = qy.from ?? null, to = qy.to ?? null
    if (!qy.plan_date) {
      to = to ?? vnDayOf(new Date())
      const cap = q ? 92 : 365
      from = from ?? shiftDay(to!, -cap)
      const span = Math.round((Date.parse(to!) - Date.parse(from)) / 86_400_000) + 1
      if (span > 366) return fail(res, 400, 'WINDOW_TOO_WIDE', 'Khoảng "Thời gian thao tác" tối đa 1 năm — sổ vết sống nhiều năm, mỗi năm hàng trăm nghìn dòng. Thu hẹp khoảng ngày, hoặc lọc theo Ngày kế hoạch.')
      if (q && span > 93) return fail(res, 400, 'WINDOW_TOO_WIDE', 'Tìm chữ chỉ trong tối đa 3 tháng — thu hẹp "Thời gian thao tác", hoặc lọc theo Ngày kế hoạch rồi tìm.')
    }
    let sel = db.from('outbound_events').select('id, created_at, actor, event_type, source, group_code, do_number, detail, old_value, new_value', { count: 'exact' })
      .like('group_code', `${prefix}%`)
    if (from) sel = sel.gte('created_at', new Date(`${from}T00:00:00+07:00`).toISOString())
    if (to) sel = sel.lt('created_at', new Date(`${shiftDay(to, 1)}T00:00:00+07:00`).toISOString())
    const types = (parseListParam(qy.types) ?? []).filter(s => /^[A-Z_]+$/.test(s))
    if (types.length) sel = sel.in('event_type', types.slice(0, 50))
    if (q) sel = sel.or(`group_code.ilike.*${q}*,do_number.ilike.*${q}*,actor.ilike.*${q}*,detail.ilike.*${q}*`)
    const { data, error, count } = await sel.order('created_at', { ascending: false }).order('id', { ascending: false }).range((page - 1) * size, page * size - 1)
    if (error) throw error
    return ok(res, { code: prefix, items: data ?? [], total: count ?? 0, page, page_size: size, from, to })
  } catch (e) { return failAny(res, e) }
}

// ══ HOÃN / KHÔNG ĐIỀU (27/09, user: "đơn key một ngày nhưng có thể điều ngày khác · đơn note khác — không tự động được, user
// review đơn trước khi tự ghép") — dấu GIỮ qua mọi lần "Nạp OD mới" / lập lại. Bảng Xem đơn (27/09 tối) chia 4 tab theo dấu này:
// Điều (không dấu) · Không điều ngày này (có ngày) · Không điều (null) · Đã điều — chuyển qua lại được giữa ba tab đầu. ══
export const zHold = z.object({
  ids: z.array(zId).max(300).optional(),                   // dòng OD của kế hoạch (khung chờ hoặc xe còn sửa được) — tab Điều
  od_numbers: z.array(zText(1, 50)).max(300).optional(),   // OD ĐANG hoãn — đổi giữa "Không điều ngày này" ⇄ "Không điều"
  until: zDay.nullable(),                                  // null = KHÔNG ĐIỀU (tới khi chuyển lại Điều)
  reason: zText(1, 500).optional(),                        // tuỳ chọn — chuyển tab là một cú bấm, lý do ghi thêm nếu muốn
}).refine(v => (v.ids?.length ?? 0) + (v.od_numbers?.length ?? 0) > 0, { message: 'Chọn ít nhất một OD', path: ['ids'] })
export const zUnhold = z.object({ od_numbers: z.array(zText(1, 50)).min(1).max(300) })
const holdLabel = (until: string | null) => (until ? 'Không điều ngày này' : 'Không điều')
/** "Điều lại" (bỏ dấu hoãn / Ngoài app): xoá dấu trước là cái KHOÁ — hai người cùng bấm thì người sau nhận 404, không ai nạp đơn
 *  hai lần. Hỏng SAU khi xoá mà đơn CHƯA vào khung chờ ⇒ ghi lại dấu vừa xoá (05/10: trước đó đơn mất dấu mà không về Điều, bảng
 *  vẫn in ở tab cũ từ bản chụp, bấm lại báo "không mang dấu"). Đơn đã vào khung chờ thì để yên — bấm lại Điều lại là xong. */
type MarkRestore = { table: 'dispatch_od_hold'; rows: Tables['dispatch_od_hold']['Insert'][] } | { table: 'dispatch_od_outside'; rows: Tables['dispatch_od_outside']['Insert'][] }
async function restoreMarks(m: MarkRestore) {
  if (!m.rows.length) return
  try {
    const { error } = m.table === 'dispatch_od_hold'
      ? await db.from('dispatch_od_hold').upsert(m.rows, { onConflict: 'warehouse_id,od_number' })
      : await db.from('dispatch_od_outside').upsert(m.rows, { onConflict: 'warehouse_id,od_number' })
    if (error) console.error(`[dispatch ${m.table}] ghi lại dấu sau lỗi:`, error)
  } catch (e) { console.error(`[dispatch ${m.table}] ghi lại dấu sau lỗi:`, e) }   // đang trong nhánh lỗi — lỗi gốc mới là thứ trả về
}

/** Dấu tay TOÀN KHO (hoãn · Ngoài app) đặt theo số OD lên đơn đang TRÊN XE nháp của kế hoạch khác ⇒ câu 409 (04/10, giả lập hai ngày:
 *  băng quá hạn của 06/10 cho bấm "Không điều" lên đơn đang trên xe nháp 05/10, chốt 05/10 là đơn "Không điều" vào Kế hoạch xuất).
 *  Khung chờ nơi khác thì không chặn — trigger `dispatch_od_mark_leave_pools` rút đơn khỏi đó. */
async function onOtherPlanTruck(plan: PlanRow, ods: string[]): Promise<string | null> {
  const hit = [...(await openDraftOds(plan.warehouse_id, ods, plan.id)).entries()]
  if (!hit.length) return null
  const [od, r] = hit[0]
  const where = typeof r === 'string' ? r : `xe #${r.seq ?? '?'} của nháp ${dmyOf(r.plan_date)} (${r.created_by ?? '?'})`
  return `OD ${od}${hit.length > 1 ? ` và ${hit.length - 1} đơn khác` : ''} đang xếp trên ${where} — mở nháp đó để Kéo về đây hoặc chuyển trạng thái ở đó.`
}

/** ĐƠN MÁY CHIA NHIỀU XE (24/10, user duyệt) — luật thuần ở services/dispatchPool `splitOnLockedTrip` (có test) */
const splitOnLockedTrip = (all: { od_number: string; trip_id: string | null }[], ods: string[], tripBy: Map<string, FullTrip>, what: string) =>
  splitOnLocked(all, ods, new Map([...tripBy].map(([id, tr]) => [id, { seq: tr.seq, group_code: tr.group_code, locked: !EDITABLE_TRIP.includes(statusOf(tr)) }])), what)
// POST /tms/dispatch/plans/:id/hold — chuyển OD sang "Không điều ngày này" / "Không điều": OD rời kế hoạch (mọi phần), xe bị đụng tính lại.
// OD đang hoãn (od_numbers) thì chỉ đổi dấu — không nằm trên kế hoạch nên không xe nào phải tính lại.
async function holdOdsInner(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zHold>
    const got = await loadOpenPlan(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    if (b.until && b.until <= plan.plan_date) return fail(res, 400, 'HOLD_DATE_INVALID', `Ngày điều lại phải SAU ngày lập kế hoạch (${plan.plan_date}) — hoặc chọn "Không điều".`)
    const full = (await readPlan(plan.id))!
    const all = [...full.trips.flatMap(t => t.ods), ...full.pool]
    const ids = uniq(b.ids ?? [])
    const byId = all.filter(o => ids.includes(o.id))
    if (byId.length !== ids.length) return fail(res, 'Có dòng OD không thuộc kế hoạch này (tải lại trang)', 404)
    // od_numbers trỏ tới OD ĐANG trên kế hoạch này ⇒ xử như chọn theo dòng (rời kế hoạch) — hai cửa một luật (02/10, gói 61 [15b]/[17h])
    const odNums = uniq(b.od_numbers ?? [])
    const picked = uniq([...byId, ...all.filter(o => odNums.includes(o.od_number))])
    const tripBy = new Map(full.trips.map(t => [t.id, t]))
    const locked = picked.map(o => (o.trip_id ? tripBy.get(o.trip_id) : null)).find(t => t && !EDITABLE_TRIP.includes(statusOf(t)))
    if (locked) return fail(res, 409, 'TRIP_NOT_EDITABLE', `Xe ${locked.group_code} ${TRIP_STATUS_VI[statusOf(locked)]} — không hoãn OD của xe này ở đây.`)
    const planOds = uniq(picked.map(o => o.od_number))
    const split = splitOnLockedTrip(all, planOds, tripBy, 'hoãn / đổi ngày')
    if (split) return fail(res, 409, 'OD_SPLIT_ACROSS_TRIPS', split)
    const heldOds = odNums.filter(od => !planOds.includes(od))
    const onTruck = await onOtherPlanTruck(plan, heldOds)
    if (onTruck) return fail(res, 409, 'OD_ON_OTHER_PLAN', onTruck)
    const ods = [...planOds, ...heldOds]
    const t = now()
    const actor = req.user?.name ?? null
    const prev = (await fetchAllByIdChunks(ods, c => db.from('dispatch_od_hold').select('id, od_number').eq('warehouse_id', plan.warehouse_id).in('od_number', c).order('od_number'))) as { id: string; od_number: string }[]
    const idOf = new Map(prev.map(p => [p.od_number, p.id]))
    // od_numbers không đang hoãn và không nằm trên kế hoạch này (03/10 tối, cho băng "quá hạn" — băng bỏ 05/10 nhưng cửa API giữ):
    // chỉ cần OD thuộc plant của kho này
    const notHeld = heldOds.filter(od => !idOf.has(od))
    if (notHeld.length) {
      const bad = await odsOutsidePlant(plan.warehouse_id, notHeld)
      if (bad.length) return fail(res, 404, 'OD_NOT_FOUND', `${bad.slice(0, 5).join(', ')} không có trong ZSD02 của kho này (tải lại trang)`)
    }
    const reason = b.reason?.trim() || holdLabel(b.until)
    const rows = ods.map(od => ({ id: idOf.get(od) ?? randomUUID(), warehouse_id: plan.warehouse_id, od_number: od, hold_until: b.until, reason, created_by: actor, updated_at: t }))
    // SAP-11 (14/12): khoá tự nhiên, không phải id — hai người cùng bấm một OD thì lượt sau ghi đè dấu, không nổ 23505 "đã tồn tại"
    const { error: hErr } = await db.from('dispatch_od_hold').upsert(rows, { onConflict: 'warehouse_id,od_number' })
    if (hErr) throw hErr
    // một đơn MỘT trạng thái — dấu hoãn thay cho dấu Ngoài app (chiều ngược ở outsideOdsInner; review 03/10: trước chỉ có một chiều)
    for (let i = 0; i < ods.length; i += 300) {
      const { error } = await db.from('dispatch_od_outside').delete().eq('warehouse_id', plan.warehouse_id).in('od_number', ods.slice(i, i + 300))
      if (error) throw error
    }
    // MỌI phần của OD rời kế hoạch (OD đã bị máy tách thì các phần nằm ở nhiều xe)
    const leaving = all.filter(o => planOds.includes(o.od_number))
    const rowIds = leaving.map(o => o.id)
    for (let i = 0; i < rowIds.length; i += 300) {
      const { error } = await db.from('dispatch_trip_od').delete().in('id', rowIds.slice(i, i + 300)).eq('plan_id', plan.id)
      if (error) throw error
    }
    // 05/10: dấu tay KHÔNG chép vào kế hoạch nữa — tab Không điều đọc thẳng sổ dấu (GET /marks); chỉ gỡ dòng cũ của các OD này
    const params = (plan.params ?? {}) as { excluded?: ExcludedOd[] }
    const excluded = (params.excluded ?? []).filter(x => !ods.includes(x.od_number))
    const p2 = { ...(plan.params as Record<string, unknown>), excluded }
    const { error: pErr } = await db.from('dispatch_plan').update({ params: asJson(p2), updated_at: t }).eq('id', plan.id)
    if (pErr) throw pErr
    const touched = uniq(leaving.filter(o => o.trip_id).map(o => o.trip_id!))
    // 19/10 (user: "ghi nhận ai làm gì, giờ nào — đi theo dòng"): đơn rút khỏi XE để hoãn ⇒ vết trên chuỗi tình trạng của Số xe đó
    await logOutboundEvents(uniq(leaving.filter(o => o.trip_id && tripBy.get(o.trip_id)).map(o => `${o.trip_id}|${o.od_number}`)).map(k => {
      const [tid, od] = k.split('|'); const tr = tripBy.get(tid)!
      return { group_code: tr.group_code, event_type: 'PLAN_OD_HELD', source: 'PLAN' as const, actor: actorOf(req), do_number: od,
        detail: `${b.until ? `Hoãn tới ${dmyOf(b.until)}` : 'Không điều'} — rút DO ${od} khỏi xe #${tr.seq} ${tr.group_code}${b.reason ? ` · ${b.reason}` : ''}` }
    }))
    const after = (await readPlan(plan.id))!
    await repriceMany(plan, after.trips.filter(x => touched.includes(x.id) && x.ods.length))
    // xe bị rút HẾT đơn ⇒ bỏ luôn (01/10: Ba Vì xe #2 / #10 trống mà vẫn ghi 3,3 pallet · 812 k, đếm vào Non tải) — từ 15/10 kéo thả
    // cũng vậy (user: "gỡ đơn ra khỏi xe thì xoá cả xe")
    const emptied = after.trips.filter(x => touched.includes(x.id) && !x.ods.length && EDITABLE_TRIP.includes(statusOf(x))).map(x => x.id)
    if (emptied.length) {
      const { error } = await db.from('dispatch_trip').delete().in('id', emptied.slice(0, 300)).eq('plan_id', plan.id)
      if (error) throw error
      await logOutboundEvents(after.trips.filter(x => emptied.includes(x.id)).map(x => ({ group_code: x.group_code, event_type: 'PLAN_TRIP_DISCARDED', source: 'PLAN' as const, actor,
        detail: `Xe #${x.seq} ${x.group_code} hết đơn sau khi ${b.until ? `hoãn đơn tới ${dmyOf(b.until)}` : 'chuyển đơn sang Không điều'} ⇒ bỏ xe · DO: ${uniq(leaving.filter(o => o.trip_id === x.id).map(o => o.od_number)).join(', ')}` })))
      // 19/10 (đổi ngày từng đơn trên xe đã chốt: mở lại → hoãn → xe hết đơn bị bỏ, KHÔNG còn bước xác nhận lại): xe vừa bỏ có thể là xe nháp
      // duy nhất của kế hoạch đã xác nhận ⇒ trạng thái kế hoạch phải chốt lại theo các xe còn lại (chụp 19/10: tab Kế hoạch in "1 nháp",
      // bàn "Đang sửa · 0/1 xe mở" dù mọi xe còn lại đã CONFIRMED)
      await syncPlanStatus(plan, actor)
    }
    await writeSummary({ ...plan, params: asJson(p2) })
    return ok(res, { ...(await readPlan(plan.id)), held: { ods: ods.length, until: b.until, trips_removed: emptied.length } })
  } catch (e) { return failAny(res, e) }
}

// POST /tms/dispatch/plans/:id/unhold — bỏ hoãn: OD quay lại KHUNG CHỜ của kế hoạch này ngay (nếu vẫn chưa được lo ở đâu)
async function unholdOdsInner(req: Request, res: Response) {
  let gone: Tables['dispatch_od_hold']['Row'][] = [], backIn = false
  try {
    const b = req.body as z.infer<typeof zUnhold>
    const got = await loadOpenPlan(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    const wh = await loadWarehouse(plan.warehouse_id)
    if (!wh) return fail(res, 'Không tìm thấy kho', 404)
    const ods = uniq(b.od_numbers)
    const { data, error } = await db.from('dispatch_od_hold').delete().eq('warehouse_id', plan.warehouse_id).in('od_number', ods.slice(0, 300)).select('*')
    if (error) throw error
    gone = data ?? []
    if (!gone.length) return fail(res, 404, 'NOT_HELD', 'Các OD này không đang hoãn ở kho này')
    const full = (await readPlan(plan.id))!
    const inPlan = new Set([...full.trips.flatMap(t => t.ods), ...full.pool].map(o => o.od_number))
    const cand = await loadCandidates(wh, plan.plan_date, await planCatCfg(plan), { onlyOds: ods, skipPlanId: plan.id, ignoreKhvc: letGoRows(full, await editBaseOf(plan.id)) })
    const back = cand.ods.filter(o => !inPlan.has(o.od_number) && LOADABLE_FLOW.has(o.flow) && o.lines.length)
    const t = now()
    // 07/10: bỏ hoãn = đơn về CHỜ ĐIỀU (không mốc) — người tick rồi "Tạo kế hoạch" mới vào kế hoạch (trước: vào thẳng khung chờ có mốc)
    await insertOdRows(back.map(o => odRow(plan.id, null, wholeOd(o), cand.meta.get(o.od_number), t, null)))
    backIn = true
    const params = (plan.params ?? {}) as { excluded?: ExcludedOd[] }
    const p2 = { ...(plan.params as Record<string, unknown>), excluded: [...(params.excluded ?? []).filter(x => !(x.kind === 'HELD' && ods.includes(x.od_number))), ...cand.excluded] }
    const { error: pErr } = await db.from('dispatch_plan').update({ params: asJson(p2), updated_at: t }).eq('id', plan.id)
    if (pErr) throw pErr
    await writeSummary({ ...plan, params: asJson(p2) })
    return ok(res, { ...(await readPlan(plan.id)), unheld: { ods: gone.length, back_to_pool: back.length } })
  } catch (e) {
    if (!backIn) await restoreMarks({ table: 'dispatch_od_hold', rows: gone })
    return failAny(res, e)
  }
}

// ══ DÒNG XE ĐƯỢC VÀO — NGOẠI LỆ CHỈ MỘT XE (15/10, user: "icon xe tải chỉ để thay đổi cho chuyến đó hay thay đổi luôn setting — tôi muốn
// chỉ thay đổi cho chuyến đó thôi", chọn "Ngoại lệ chỉ xe đó"). Thay cửa 27/09 ghi `Customer.dispatch_vehicles` từ bàn: cấu hình GỐC của
// khách nay chỉ sửa ở trang Khách hàng. Cửa này sửa BẢN CHỤP `dispatch_trip_od.allowed_models` của các đơn CÙNG KHÁCH trên ĐÚNG XE của
// dòng được bấm (dòng ở khung chờ: chỉ dòng đó) — luật "dòng xe khách được vào" (cửa làm tay · Xác nhận · cảnh báo xe) đọc bản chụp nên
// xe đó qua luật; xe khác / kế hoạch khác vẫn theo cấu hình khách. "Tối ưu lại" dựng lại xe (không khoá) ⇒ dòng chụp lại từ cấu hình khách,
// ngoại lệ hết. `allowed_models: null` = về theo cấu hình khách. ══
export const zRowParam = z.object({ id: zId, rowId: zId })
export const zRowVehicles = z.object({ allowed_models: z.array(zId).min(1).max(100).nullable() })
async function customerVehiclesCtx(shipTo: string) {
  const { data: cust, error } = await db.from('Customer').select('id, ship_to_code, name, channel, is_active, dispatch_vehicles').eq('ship_to_code', shipTo).maybeSingle()
  if (error) throw error
  if (!cust) return null
  const ch = cust.channel ? (await db.from('LookupValue').select('value, meta').eq('type', 'customer_channel').eq('value', cust.channel).maybeSingle()).data : null
  const meta = (ch?.meta ?? null) as { label?: string; dispatch_vehicles?: Record<string, unknown> } | null
  return { cust, channel_label: meta?.label ?? cust.channel ?? null, channel_vehicles: (meta?.dispatch_vehicles ?? null) as Record<string, unknown> | null }
}
/** Dòng đích của ngoại lệ: đơn CÙNG KHÁCH trên xe của dòng `rowId` (dòng ở khung chờ: chỉ dòng đó) + danh sách theo cấu hình khách của
 *  TỪNG dòng (cùng `resolveAllowedModels` lúc lập — Loại kho CHÍNH của OD). Đọc đúng xe đó, không nạp cả kế hoạch. */
async function rowVehiclesCtx(plan: PlanRow, rowId: string) {
  const { data: row, error } = await db.from('dispatch_trip_od').select('*').eq('id', rowId).eq('plan_id', plan.id).maybeSingle()
  if (error) throw error
  if (!row) return null
  const trip = row.trip_id ? (await readTrips(plan.id, [row.trip_id]))[0] ?? null : null
  const rows: TripOdRow[] = trip ? trip.ods.filter(o => o.ship_to_code === row.ship_to_code) : [row]
  const c = row.ship_to_code ? await customerVehiclesCtx(row.ship_to_code) : null
  const follow = engineParams(plan).follow_categories ?? []
  const chan = c && c.cust.is_active !== false && c.cust.channel ? c.channel_vehicles : null
  const configOf = (o: TripOdRow) => resolveAllowedModels((c?.cust.dispatch_vehicles ?? null) as Record<string, unknown> | null, chan,
    mainCatsOf(Object.keys((o.cat_load ?? {}) as Record<string, unknown>).map(k => ({ category: k })), follow))
  return { row, trip, rows, c, configOf }
}
const sameModels = (a: string[] | null, b: string[] | null) => JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...(b ?? [])].sort())
export async function getRowVehicles(req: Request, res: Response) {
  try {
    const { data: plan, error } = await db.from('dispatch_plan').select('*').eq('id', String(req.params.id)).maybeSingle()
    if (error) throw error
    if (!plan) return fail(res, 'Không tìm thấy kế hoạch', 404)
    if (!whAllowed(req, plan.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    const ctx = await rowVehiclesCtx(plan, String(req.params.rowId))
    if (!ctx) return fail(res, 404, 'ROW_NOT_FOUND', 'Không thấy dòng OD này trên kế hoạch — bàn vừa đổi, tải lại rồi mở lại.')
    const models = await loadModels(plan.warehouse_id)
    const config = ctx.configOf(ctx.row)
    // "đang ngoại lệ" so trên dòng xe CỦA KHO — bản chụp và cấu hình chỉ khác ở dòng xe kho khác (khai theo kênh) thì không phải ngoại lệ
    const inWh = new Set(models.map(m => m.id)), here = (l: string[] | null) => (l ?? []).filter(id => inWh.has(id))
    return ok(res, {
      row_id: ctx.row.id, od_number: ctx.row.od_number, ship_to_code: ctx.row.ship_to_code, ship_to_name: ctx.row.ship_to_name,
      customer_found: !!ctx.c, channel_label: ctx.c?.channel_label ?? null,
      trip: ctx.trip ? { id: ctx.trip.id, seq: ctx.trip.seq, vehicle_model_id: ctx.trip.vehicle_model_id } : null,
      editable: EDIT_PLAN.includes(plan.status) && (!ctx.trip || EDITABLE_TRIP.includes(statusOf(ctx.trip))),
      ods: uniq(ctx.rows.map(o => o.od_number)),
      current: ctx.row.allowed_models, config, exception: !sameModels(here(ctx.row.allowed_models), here(config)),
      models: models.map(m => ({ id: m.id, sap_code: m.sap_code, name: m.name, parent_type_name: m.parent_type_name ?? null })),
    })
  } catch (e) { return failAny(res, e) }
}
async function setRowVehiclesInner(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zRowVehicles>
    const got = await loadOpenPlan(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    const ctx = await rowVehiclesCtx(plan, String(req.params.rowId))
    if (!ctx) return fail(res, 404, 'ROW_NOT_FOUND', 'Không thấy dòng OD này trên kế hoạch — bàn vừa đổi, tải lại rồi mở lại.')
    if (ctx.trip && !EDITABLE_TRIP.includes(statusOf(ctx.trip))) return fail(res, 409, 'TRIP_NOT_EDITABLE', `Xe #${ctx.trip.seq} đã gửi ĐVVT / đã chốt — không sửa được.`)
    if (b.allowed_models) {
      const known = new Set((await loadModels(plan.warehouse_id)).map(m => m.id))
      const bad = b.allowed_models.filter(id => !known.has(id))
      if (bad.length) return fail(res, 400, 'VALIDATION', `Dòng xe không có / không dùng ở kho này: ${bad.slice(0, 3).join(', ')}`)
    }
    // mỗi dòng: danh sách người chọn, hoặc (null) danh sách theo cấu hình khách của CHÍNH dòng đó — gom theo giá trị, mỗi giá trị một câu
    const t = now()
    const by = new Map<string, { list: string[]; ids: string[] }>()
    for (const o of ctx.rows) {
      const list = b.allowed_models ? uniq(b.allowed_models).sort() : ctx.configOf(o)
      const k = JSON.stringify(list), g = by.get(k) ?? { list, ids: [] }
      g.ids.push(o.id); by.set(k, g)
    }
    for (const g of by.values()) for (let i = 0; i < g.ids.length; i += 300) {
      const { error } = await db.from('dispatch_trip_od').update({ allowed_models: g.list, updated_at: t }).in('id', g.ids.slice(i, i + 300))
      if (error) throw error
    }
    // xe chở các dòng đó tính lại cảnh báo ("Khách … không được vào dòng xe …" hết / có) — như mọi cửa sửa tay
    if (ctx.trip) await repriceMany(plan, await readTrips(plan.id, [ctx.trip.id]))
    await writeSummary(plan)
    return ok(res, { ...(await readPlan(plan.id)), row_vehicles: { ods: uniq(ctx.rows.map(o => o.od_number)), trip_seq: ctx.trip?.seq ?? null, reset: b.allowed_models === null } })
  } catch (e) { return failAny(res, e) }
}
export const setRowVehicles = withPlanLease(setRowVehiclesInner)

export { pickBookingCategory }

export const reoptimizePlan = withPlanLease(reoptimizePlanInner)
// 11/10 — cửa chốt / sửa tay cũng thuê kế hoạch (đua Xác nhận ∥ kéo OD làm bàn ≠ Kế hoạch xuất; chi tiết ở leasedRun)
export const confirmPlan = withPlanLease(confirmPlanInner)
export const reopenPlan = withPlanLease(reopenPlanInner)
export const discardPlan = withPlanLease(discardPlanInner)

// ── POST /tms/dispatch/plans/:id/resync-outbound — THỬ LẠI dội xuống chuyến Xuất kho + lệnh VC (24/10, rà chuỗi điều vận) ───────────────
// Xoá kế hoạch / đổi ngày / Lưu trả `replan_error` ⇒ người bấm Thử lại. Dội lại MỌI Số xe của kế hoạch (kể cả xe đã bỏ — kế hoạch đã xoá
// thì chuyến của nó phải ngừng) theo Kế hoạch xuất HIỆN TẠI: không đổi gì bên bàn, chạy lại nhiều lần vẫn ra cùng kết quả.
export const zResyncOutbound = z.object({})   // không strict: mọi lệnh ghi của app gửi kèm qty_semantics (gói 61 [11k] bắt 400)
async function resyncOutboundInner(req: Request, res: Response) {
  try {
    const full = await readPlan(String(req.params.id))
    if (!full) return fail(res, 'Không tìm thấy kế hoạch', 404)
    if (!whAllowed(req, full.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    // 16/12 (SAP-N3): CHỈ Số xe kế hoạch này đã ghi (xe nháp chưa từng chốt không có gì để dội, Số xe có thể là của kế hoạch khác) + xe đã chốt bị
    // xoá lúc Lưu (không còn dòng xe — lấy từ vết PLAN_TRIP_DELETED của cùng tiền tố, chỉ khi Kế hoạch xuất cũng hết dòng).
    const own = ownGcsOf(full, await editBaseOf(full.id))
    const prefix = engineParams(full as PlanRow).code_prefix
    const del = prefix ? (await fetchAllRowsParallel(() => db.from('outbound_events').select('id, group_code').eq('event_type', 'PLAN_TRIP_DELETED').like('group_code', `${prefix.replace(/[%_\\]/g, '\\$&')}%`).order('id'))) as { group_code: string }[] : []
    const delGcs = uniq(del.map(e => e.group_code)).filter(gc => !own.has(gc))
    const delLive = await savedGcsOf(delGcs)
    const gcs = uniq([...own, ...delGcs.filter(gc => !delLive.has(gc))])
    if (!gcs.length) return ok(res, { plan_id: full.id, group_codes: 0, replan_error: null })
    step(res, `dội lại ${gcs.length} Số xe xuống chuyến Xuất kho + lệnh VC`)
    // Chuyến Tạm dừng / đã có hàng đi đường GỘP giữ hàng như lúc Lưu; chuyến đang xuất / đã xong không dựng lại (mỗi lần Thử lại từng đẻ thêm một
    // việc đối soát) — chỉ đồng bộ lệnh VC.
    const lines = (await fetchAllByIdChunks(gcs, c => db.from('khvc_lines').select('group_code, do_no, npp, export_date, veh_type, dvvt, priority, cs, note, vehicle_model_id, stop_seq').in('group_code', c).neq('sync_status', 'OBSOLETE').order('id'))) as (Omit<KhvcPlanRow, 'npp' | 'veh_type' | 'dvvt' | 'priority' | 'cs' | 'note'> & { npp: string | null; veh_type: string | null; dvvt: string | null; priority: string | null; cs: string | null; note: string | null })[]
    const withLines = new Set(lines.map(l => l.group_code))
    const seqOf = new Map(full.trips.map(t => [t.group_code, t.seq]))
    const ob = await outboundBlocks(gcs.filter(gc => withLines.has(gc)).map(gc => ({ t: { group_code: gc, seq: seqOf.get(gc) ?? 0 }, kind: 'EDIT' as const })),
      lines.map(l => ({ ...l, npp: l.npp ?? '', veh_type: l.veh_type ?? '', dvvt: l.dvvt ?? '', priority: l.priority ?? '', cs: l.cs ?? '', note: l.note ?? '' })))
    const hold = await outboundHoldState(ob.blocks.map(x => x.group_code))
    const running = ob.blocks.filter(x => ['IN_PROGRESS', 'COMPLETED'].includes(hold.get(x.group_code)?.status ?? '')).map(x => x.group_code)
    const stuck = ob.blocks.filter(x => !running.includes(x.group_code))
    const skip = new Set(ob.blocks.map(x => x.group_code))
    const errs: string[] = stuck.map(x => `${x.group_code}: ${x.reason}`)
    const { replan_error: rErr } = await replanSafe(req, gcs.filter(gc => !skip.has(gc)), 'resync-outbound', { deriveErr: true, keepWork: ob.keepWork })
    if (rErr) errs.unshift(rErr)
    if (running.length) errs.push(...(await syncTmsPlanFromKhvc(req, running)).errors)
    const replan_error = errs.length ? errs.join(' · ') : null
    await logPlanEvent(full as PlanRow, actorOf(req), 'DISPATCH_PLAN_RESYNCED', `Thử lại dội ${gcs.length} Số xe xuống chuyến Xuất kho + lệnh VC${replan_error ? ` — vẫn lỗi: ${replan_error.slice(0, 300)}` : ' — xong'}`)
    return ok(res, { plan_id: full.id, group_codes: gcs.length, replan_error })
  } catch (e) { return failAny(res, e) }
}
export const resyncOutbound = withPlanLease(resyncOutboundInner)
export const moveOds = withPlanLease(moveOdsInner)
export const updatePlanParams = withPlanLease(updatePlanParamsInner)
export const settleTrip = withTripPlanLease(settleTripInner)
export const respondTrip = withTripPlanLease(respondTripInner)
export const updateTrip = withTripPlanLease(updateTripInner)
export const deleteTrip = withTripPlanLease(deleteTripInner)
export const moveOd = withTripPlanLease(moveOdInner)
export const refreshPool = withPlanLease(refreshPoolInner)
export const replaceOd = withPlanLease(replaceOdInner)
export const resyncOd = withPlanLease(resyncOdInner)
export const holdOds = withPlanLease(holdOdsInner)
export const unholdOds = withPlanLease(unholdOdsInner)

/** OD nào trong danh sách KHÔNG có dòng ZSD02 còn hiệu lực thuộc plant của kho — để cửa dấu tay không nhận số OD gõ bừa. */
async function odsOutsidePlant(whId: string, ods: string[]): Promise<string[]> {
  if (!ods.length) return []
  const wh = await loadWarehouse(whId)
  const rows = (await fetchAllByIdChunks(ods, c => db.from('erp_outbound_orders').select('od_number').eq('plant', wh?.sap_plant ?? '').eq('sync_status', 'ACTIVE').in('od_number', c).order('od_number'))) as { od_number: string }[]
  const have = new Set(rows.map(r => r.od_number))
  return ods.filter(od => !have.has(od))
}

// ══ DẤU "NGOÀI APP" (03/10 tối — user: "lấy theo đơn đã điều (lịch sử của app) và manual xác nhận của user"): đơn đã được xử lý
// ngoài bàn này (điều tay · trước khi dùng app · SAP tự gắn xe). Cờ SAP (Mat Doc / gắn xe) không tự loại đơn nữa — người bấm dấu này,
// thường hàng loạt theo bộ lọc "SAP đã post". Đơn mang dấu rời tab Điều, không tính vào "ngày tạo cần phủ" khi nạp ZSD02. ══
export const zOutside = z.object({
  ids: z.array(zId).max(300).optional(),                   // dòng OD của kế hoạch (khung chờ / xe còn sửa được)
  od_numbers: z.array(zText(1, 50)).max(300).optional(),   // OD không nằm trong kế hoạch (đang hoãn · ngoài kế hoạch) — phải thuộc plant kho
  reason: zText(1, 500),
}).refine(v => (v.ids?.length ?? 0) + (v.od_numbers?.length ?? 0) > 0, { message: 'Chọn ít nhất một OD', path: ['ids'] })
export const zUnoutside = z.object({ od_numbers: z.array(zText(1, 50)).min(1).max(300) })
async function outsideOdsInner(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zOutside>
    const got = await loadOpenPlan(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    const full = (await readPlan(plan.id))!
    const all = [...full.trips.flatMap(t => t.ods), ...full.pool]
    const ids = uniq(b.ids ?? [])
    const byId = all.filter(o => ids.includes(o.id))
    if (byId.length !== ids.length) return fail(res, 'Có dòng OD không thuộc kế hoạch này (tải lại trang)', 404)
    const odNums = uniq(b.od_numbers ?? [])
    const picked = uniq([...byId, ...all.filter(o => odNums.includes(o.od_number))])   // như hold: OD đang trên kế hoạch thì rời kế hoạch
    const tripBy = new Map(full.trips.map(t => [t.id, t]))
    const locked = picked.map(o => (o.trip_id ? tripBy.get(o.trip_id) : null)).find(t => t && !EDITABLE_TRIP.includes(statusOf(t)))
    if (locked) return fail(res, 409, 'TRIP_NOT_EDITABLE', `Xe ${locked.group_code} ${TRIP_STATUS_VI[statusOf(locked)]} — không đánh dấu OD của xe này ở đây.`)
    const planOds = uniq(picked.map(o => o.od_number))
    const split = splitOnLockedTrip(all, planOds, tripBy, 'đánh dấu Ngoài app')
    if (split) return fail(res, 409, 'OD_SPLIT_ACROSS_TRIPS', split)
    const extra = odNums.filter(od => !planOds.includes(od))
    const bad = await odsOutsidePlant(plan.warehouse_id, extra)
    if (bad.length) return fail(res, 404, 'OD_NOT_FOUND', `${bad.slice(0, 5).join(', ')} không có trong ZSD02 của kho này (tải lại trang)`)
    const onTruck = await onOtherPlanTruck(plan, extra)
    if (onTruck) return fail(res, 409, 'OD_ON_OTHER_PLAN', onTruck)
    const ods = [...planOds, ...extra]
    const t = now(), actor = req.user?.name ?? null
    const reason = b.reason.trim()
    const prev = (await fetchAllByIdChunks(ods, c => db.from('dispatch_od_outside').select('id, od_number').eq('warehouse_id', plan.warehouse_id).in('od_number', c).order('od_number'))) as { id: string; od_number: string }[]
    const idOf = new Map(prev.map(p => [p.od_number, p.id]))
    const rows = ods.map(od => ({ id: idOf.get(od) ?? randomUUID(), warehouse_id: plan.warehouse_id, od_number: od, reason, created_by: actor, updated_at: t }))
    const { error: xErr } = await db.from('dispatch_od_outside').upsert(rows, { onConflict: 'warehouse_id,od_number' })
    if (xErr) throw xErr
    // dấu Ngoài app thay cho dấu hoãn (một đơn một trạng thái) — ods tới 600 (ids 300 + od_numbers 300) ⇒ chunk 300, không nuốt lỗi
    for (let i = 0; i < ods.length; i += 300) {
      const { error } = await db.from('dispatch_od_hold').delete().eq('warehouse_id', plan.warehouse_id).in('od_number', ods.slice(i, i + 300))
      if (error) throw error
      // đợt 2 (03/10): OD mới thay cho DO đã đi mà người nói "Ngoài app" (hàng đã đi dưới số DO cũ) ⇒ quan hệ phả hệ coi như đã giải quyết —
      // rào họ hàng thôi giữ, hàng chờ Cần xử lý hết dòng đó. Không xoá cạnh: phả hệ còn tra được ai quyết lúc nào.
      const { error: lErr } = await db.from('od_lineage').update({ resolved_at: t, resolved_by: actor, resolution: 'OUTSIDE_APP', updated_at: t })
        .is('resolved_at', null).in('new_od', ods.slice(i, i + 300))
      if (lErr) throw lErr
    }
    const leaving = all.filter(o => planOds.includes(o.od_number))
    const rowIds = leaving.map(o => o.id)
    for (let i = 0; i < rowIds.length; i += 300) {
      const { error } = await db.from('dispatch_trip_od').delete().in('id', rowIds.slice(i, i + 300)).eq('plan_id', plan.id)
      if (error) throw error
    }
    // 05/10: dấu Ngoài app KHÔNG chép vào kế hoạch — tab Ngoài app đọc thẳng sổ dấu (GET /marks); chỉ gỡ dòng cũ của các OD này
    const params = (plan.params ?? {}) as { excluded?: ExcludedOd[] }
    const excluded = (params.excluded ?? []).filter(x => !ods.includes(x.od_number))
    const p2 = { ...(plan.params as Record<string, unknown>), excluded }
    const { error: pErr } = await db.from('dispatch_plan').update({ params: asJson(p2), updated_at: t }).eq('id', plan.id)
    if (pErr) throw pErr
    const touched = uniq(leaving.filter(o => o.trip_id).map(o => o.trip_id!))
    // đơn rút khỏi XE ⇒ vết trên chuỗi tình trạng của Số xe đó (cùng khuôn cửa Hoãn 19/10; cửa này từng quên — SAP-15)
    await logOutboundEvents(uniq(leaving.filter(o => o.trip_id && tripBy.get(o.trip_id)).map(o => `${o.trip_id}|${o.od_number}`)).map(k => {
      const [tid, od] = k.split('|'); const tr = tripBy.get(tid)!
      return { group_code: tr.group_code, event_type: 'PLAN_OD_HELD', source: 'PLAN' as const, actor: actorOf(req), do_number: od, detail: `Ngoài app — rút DO ${od} khỏi xe #${tr.seq} ${tr.group_code} · ${reason}` }
    }))
    const after = (await readPlan(plan.id))!
    await repriceMany(plan, after.trips.filter(x => touched.includes(x.id) && x.ods.length))
    const emptied = after.trips.filter(x => touched.includes(x.id) && !x.ods.length && EDITABLE_TRIP.includes(statusOf(x))).map(x => x.id)
    if (emptied.length) {
      const { error } = await db.from('dispatch_trip').delete().in('id', emptied.slice(0, 300)).eq('plan_id', plan.id)
      if (error) throw error
      await logOutboundEvents(after.trips.filter(x => emptied.includes(x.id)).map(x => ({ group_code: x.group_code, event_type: 'PLAN_TRIP_DISCARDED', source: 'PLAN' as const, actor: actorOf(req),
        detail: `Xe #${x.seq} ${x.group_code} hết đơn sau khi đánh dấu Ngoài app ⇒ bỏ xe · DO: ${uniq(leaving.filter(o => o.trip_id === x.id).map(o => o.od_number)).join(', ')}` })))
      await syncPlanStatus(plan, actor)   // như Hoãn (19/10): xe vừa bỏ có thể là xe nháp duy nhất của kế hoạch đã xác nhận
    }
    await writeSummary({ ...plan, params: asJson(p2) })
    return ok(res, { ...(await readPlan(plan.id)), outside: { ods: ods.length, trips_removed: emptied.length } })
  } catch (e) { return failAny(res, e) }
}
async function unoutsideOdsInner(req: Request, res: Response) {
  let gone: Tables['dispatch_od_outside']['Row'][] = [], backIn = false
  try {
    const b = req.body as z.infer<typeof zUnoutside>
    const got = await loadOpenPlan(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    const wh = await loadWarehouse(plan.warehouse_id)
    if (!wh) return fail(res, 'Không tìm thấy kho', 404)
    const ods = uniq(b.od_numbers)
    const { data, error } = await db.from('dispatch_od_outside').delete().eq('warehouse_id', plan.warehouse_id).in('od_number', ods.slice(0, 300)).select('*')
    if (error) throw error
    gone = data ?? []
    if (!gone.length) return fail(res, 404, 'NOT_OUTSIDE', 'Các OD này không mang dấu Ngoài app ở kho này')
    const full = (await readPlan(plan.id))!
    const inPlan = new Set([...full.trips.flatMap(t => t.ods), ...full.pool].map(o => o.od_number))
    const cand = await loadCandidates(wh, plan.plan_date, await planCatCfg(plan), { onlyOds: ods, skipPlanId: plan.id, ignoreKhvc: letGoRows(full, await editBaseOf(plan.id)) })
    const back = cand.ods.filter(o => !inPlan.has(o.od_number) && LOADABLE_FLOW.has(o.flow) && o.lines.length)
    const t = now()
    // 07/10: bỏ dấu Ngoài app = đơn về CHỜ ĐIỀU (không mốc), tick + "Tạo kế hoạch" mới vào kế hoạch
    await insertOdRows(back.map(o => odRow(plan.id, null, wholeOd(o), cand.meta.get(o.od_number), t, null)))
    backIn = true
    const params = (plan.params ?? {}) as { excluded?: ExcludedOd[] }
    const p2 = { ...(plan.params as Record<string, unknown>), excluded: [...(params.excluded ?? []).filter(x => !(x.kind === 'OUTSIDE_APP' && ods.includes(x.od_number))), ...cand.excluded] }
    const { error: pErr } = await db.from('dispatch_plan').update({ params: asJson(p2), updated_at: t }).eq('id', plan.id)
    if (pErr) throw pErr
    await writeSummary({ ...plan, params: asJson(p2) })
    return ok(res, { ...(await readPlan(plan.id)), unoutside: { ods: gone.length, back_to_pool: back.length } })
  } catch (e) {
    if (!backIn) await restoreMarks({ table: 'dispatch_od_outside', rows: gone })
    return failAny(res, e)
  }
}
export const outsideOds = withPlanLease(outsideOdsInner)
export const unoutsideOds = withPlanLease(unoutsideOdsInner)

// ══ KÉO VỀ ĐÂY (03/10 tối): OD đang XẾP trên xe nháp của kế hoạch khác ⇒ gỡ khỏi xe kia (xe kia tính lại tải/cước, xe rỗng tự bỏ), đưa
// vào khung chờ kế hoạch này. Thuê cả hai kế hoạch; xe kia đang chờ ĐVVT / đã vào KH xuất thì không kéo (bên kia phải gỡ trước). ══
export const zPullOd = z.object({ od_number: zText(1, 50) })
async function pullOdInner(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zPullOd>
    const got = await loadOpenPlan(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    const wh = await loadWarehouse(plan.warehouse_id)
    if (!wh) return fail(res, 'Không tìm thấy kho', 404)
    const other = (await openDraftOds(plan.warehouse_id, [b.od_number], plan.id)).get(b.od_number)
    if (!other || typeof other === 'string') return fail(res, 404, 'NOT_ELSEWHERE', `OD ${b.od_number} không đang xếp trên xe của nháp nào khác — tải lại trang.`)
    const token = await leasePlan(other.plan_id)
    if (!token) return fail(res, 409, 'PLAN_BUSY', `Nháp ngày ${other.plan_date} đang được người khác cập nhật — đợi vài giây rồi kéo lại.`)
    try {
      const src = (await readPlan(other.plan_id))!
      const rows = [...src.trips.flatMap(t => t.ods), ...src.pool].filter(o => o.od_number === b.od_number)
      const tripBy = new Map(src.trips.map(t => [t.id, t]))
      const locked = rows.map(o => (o.trip_id ? tripBy.get(o.trip_id) : null)).find(t => t && !EDITABLE_TRIP.includes(statusOf(t)))
      if (locked) return fail(res, 409, 'TRIP_NOT_EDITABLE', `Xe ${locked.group_code} của nháp ${other.plan_date} ${TRIP_STATUS_VI[statusOf(locked)]} — bên đó phải gỡ OD trước.`)
      const t = now()
      const ids = rows.map(o => o.id)
      for (let i = 0; i < ids.length; i += 300) {
        const { error } = await db.from('dispatch_trip_od').delete().in('id', ids.slice(i, i + 300)).eq('plan_id', other.plan_id)
        if (error) throw error
      }
      const touched = uniq(rows.filter(o => o.trip_id).map(o => o.trip_id!))
      const after = (await readPlan(other.plan_id))!
      await repriceMany(src, after.trips.filter(x => touched.includes(x.id) && x.ods.length))
      const emptied = after.trips.filter(x => touched.includes(x.id) && !x.ods.length && EDITABLE_TRIP.includes(statusOf(x))).map(x => x.id)
      if (emptied.length) { const { error } = await db.from('dispatch_trip').delete().in('id', emptied.slice(0, 300)).eq('plan_id', other.plan_id); if (error) throw error }
      await writeSummary(src)
      // vào CHỜ ĐIỀU của kế hoạch này (đã rời xe kia nên không còn là OTHER_DRAFT; 07/10: không mốc — tick + "Tạo kế hoạch" mới vào kế hoạch)
      const full = (await readPlan(plan.id))!
      const inPlan = new Set([...full.trips.flatMap(x => x.ods), ...full.pool].map(o => o.od_number))
      // xe bên kia vừa mở khoá còn dòng Kế hoạch xuất tới khi bên kia Lưu ⇒ không tính là "đã điều" (không thì đơn rời bên kia mà không về đây)
      const here = letGoRows(full, await editBaseOf(plan.id)), there = letGoRows(after, await editBaseOf(src.id))
      const cand = await loadCandidates(wh, plan.plan_date, await planCatCfg(plan), { onlyOds: [b.od_number], skipPlanId: plan.id, ignoreKhvc: k => here(k) || there(k) })
      const back = cand.ods.filter(o => !inPlan.has(o.od_number) && LOADABLE_FLOW.has(o.flow) && o.lines.length)
      await insertOdRows(back.map(o => odRow(plan.id, null, wholeOd(o), cand.meta.get(o.od_number), t, null)))
      const params = (plan.params ?? {}) as { excluded?: ExcludedOd[] }
      // vết: ai kéo, lúc nào, từ nháp nào — ghi vào params của CẢ hai kế hoạch (bên kia mở ra thấy "OD X bị kéo sang 03/10 bởi Lâm")
      const pullNote = { od_number: b.od_number, at: t, by: req.user?.name ?? null, from_plan_id: other.plan_id, from_plan_date: other.plan_date, from_by: other.created_by, to_plan_id: plan.id, to_plan_date: plan.plan_date }
      const pulls = ((params as { pull_log?: unknown[] }).pull_log ?? []).slice(-49)
      const p2 = { ...(plan.params as Record<string, unknown>), excluded: [...(params.excluded ?? []).filter(x => x.od_number !== b.od_number), ...cand.excluded], pull_log: [...pulls, pullNote] }
      const { error: pErr } = await db.from('dispatch_plan').update({ params: asJson(p2), updated_at: t }).eq('id', plan.id)
      if (pErr) throw pErr
      const srcParams = (src.params ?? {}) as { pulled_away?: unknown[] }
      await db.from('dispatch_plan').update({ params: asJson({ ...(src.params as Record<string, unknown>), pulled_away: [...(srcParams.pulled_away ?? []).slice(-49), pullNote] }), updated_at: t }).eq('id', other.plan_id)
      await writeSummary({ ...plan, params: asJson(p2) })
      return ok(res, { ...(await readPlan(plan.id)), pulled: { od_number: b.od_number, from_plan_date: other.plan_date, from_by: other.created_by, back_to_pool: back.length, trips_removed_there: emptied.length } })
    } finally { await releasePlan(other.plan_id, token) }
  } catch (e) { return failAny(res, e) }
}
export const pullOd = withPlanLease(pullOdInner)

// ══ XÁC NHẬN ĐƠN BỔ SUNG (03/10, user chốt (b)): OD mới cùng dòng SO với OD cũ ĐÃ ĐI (cạnh AFTER_POST) bị rào DB chặn đi ngày khác
// tới khi NGƯỜI xác nhận "đúng là giao thêm" — ghi resolved_* vào od_lineage (ai · lúc nào · SUPPLEMENT), od_family bỏ cạnh đó, cờ
// KIN_SHIPPED tắt, Xác nhận kế hoạch đi tiếp. Không xoá cạnh: phả hệ vẫn tra được. ══
export const zConfirmSupplement = z.object({ od_numbers: z.array(zText(1, 50)).min(1).max(300) })
async function confirmSupplementInner(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zConfirmSupplement>
    const got = await loadOpenPlan(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    const ods = uniq(b.od_numbers)
    const bad = await odsOutsidePlant(plan.warehouse_id, ods)
    if (bad.length) return fail(res, 404, 'OD_NOT_FOUND', `${bad.slice(0, 5).join(', ')} không có trong ZSD02 của kho này (tải lại trang)`)
    const t = now()
    let n = 0
    for (let i = 0; i < ods.length; i += 300) {
      const { data, error } = await db.from('od_lineage').update({ resolved_at: t, resolved_by: req.user?.name ?? null, resolution: 'SUPPLEMENT', updated_at: t })
        .eq('kind', 'AFTER_POST').is('resolved_at', null).in('new_od', ods.slice(i, i + 300)).select('id')
      if (error) throw error
      n += data?.length ?? 0
    }
    if (!n) return fail(res, 422, 'NOT_KIN', 'Các OD này không có cạnh "họ hàng đã đi" nào đang chờ xác nhận (tải lại trang)')
    await writeSummary(plan)
    return ok(res, { ...(await readPlan(plan.id)), supplement: { ods: ods.length, edges: n } })
  } catch (e) { return failAny(res, e) }
}
export const confirmSupplement = withPlanLease(confirmSupplementInner)

// ══ MẢNG ĐIỀU VẬN — "lấy đơn của bên kia về mảng mình" (03/10 tối) ══
// Kho × ngày có hai kế hoạch (Trung chuyển · Bán hàng). Người bên Bán hàng muốn ghép một đơn trung chuyển lên xe NPP thì LẤY đơn đó sang
// mảng mình: dấu (kho, OD) → mảng mới (thắng ô tick của khách, giữ qua mọi lần nạp / lập lại); đơn rời khung chờ / xe nháp của mảng cũ
// (xe đã chốt / chờ ĐVVT ⇒ 409, bên kia phải Mở lại trước); có `plan_id` kế hoạch đích đang mở ⇒ đơn vào thẳng khung chờ bên đó.
export const zSegmentTake = z.object({ warehouse_id: zId, od_numbers: z.array(zText(1, 50)).min(1).max(300), segment: zSegment, plan_id: zId.optional() })
export async function takeSegment(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zSegmentTake>
    if (!whAllowed(req, b.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    const wh = await loadWarehouse(b.warehouse_id)
    if (!wh) return fail(res, 'Không tìm thấy kho', 404)
    const ods = uniq(b.od_numbers)
    const bad = await odsOutsidePlant(wh.id, ods)
    if (bad.length) return fail(res, 404, 'OD_NOT_FOUND', `${bad.slice(0, 5).join(', ')} không có trong ZSD02 của kho này (tải lại trang)`)
    // dòng của các OD này trên mọi kế hoạch ĐANG MỞ của kho thuộc mảng KHÁC
    const rows = (await fetchAllByIdChunks(ods, c => db.from('dispatch_trip_od').select('id, od_number, plan_id, trip_id').in('od_number', c).order('id'))) as { id: string; od_number: string; plan_id: string; trip_id: string | null }[]
    const planIds = uniq(rows.map(r => r.plan_id))
    const plans = planIds.length ? (await fetchAllByIdChunks(planIds, c => db.from('dispatch_plan').select('id, warehouse_id, plan_date, status, segment, params').in('id', c).order('id'))) as PlanRow[] : []
    const srcPlans = plans.filter(p => p.warehouse_id === wh.id && OPEN_PLAN.includes(p.status) && p.segment !== b.segment)
    const srcIds = new Set(srcPlans.map(p => p.id))
    const leaving = rows.filter(r => srcIds.has(r.plan_id))
    const tripIds = uniq(leaving.map(r => r.trip_id).filter((x): x is string => !!x))
    const trips = tripIds.length ? (await fetchAllByIdChunks(tripIds, c => db.from('dispatch_trip').select('id, plan_id, group_code, status').in('id', c).order('id'))) as { id: string; plan_id: string; group_code: string; status: string | null }[] : []
    const locked = trips.find(t => !EDITABLE_TRIP.includes((t.status as TripStatus) ?? 'DRAFT'))
    if (locked) return fail(res, 409, 'TRIP_NOT_EDITABLE', `Xe ${locked.group_code} bên mảng kia ${TRIP_STATUS_VI[(locked.status as TripStatus) ?? 'DRAFT']} — bên đó phải "Mở lại" xe rồi mới lấy đơn sang được.`)
    const t = now(), actor = req.user?.name ?? null
    // 1. dấu mảng (kho, OD)
    const prev = (await fetchAllByIdChunks(ods, c => db.from('dispatch_od_segment').select('id, od_number').eq('warehouse_id', wh.id).in('od_number', c).order('od_number'))) as { id: string; od_number: string }[]
    const idOf = new Map(prev.map(p => [p.od_number, p.id]))
    const { error: sErr } = await db.from('dispatch_od_segment').upsert(ods.map(od => ({ id: idOf.get(od) ?? randomUUID(), warehouse_id: wh.id, od_number: od, segment: b.segment, created_by: actor, updated_at: t })), { onConflict: 'warehouse_id,od_number' })
    if (sErr) throw sErr
    // 2. rời kế hoạch mảng cũ (khung chờ + xe nháp); xe rỗng bỏ; tải/cước xe tính lại; vết `params.taken_away`
    const left: KhvcIgnore[] = []   // xe vừa mở khoá của kế hoạch nguồn còn dòng Kế hoạch xuất tới khi bên đó Lưu (như pullOd)
    const moved_from: { plan_id: string; plan_date: string; segment: string; rows: number; trips_removed: number }[] = []
    for (const p of srcPlans) {
      const mine = leaving.filter(r => r.plan_id === p.id)
      for (let i = 0; i < mine.length; i += 300) { const { error } = await db.from('dispatch_trip_od').delete().in('id', mine.slice(i, i + 300).map(r => r.id)).eq('plan_id', p.id); if (error) throw error }
      const touched = uniq(mine.map(r => r.trip_id).filter((x): x is string => !!x))
      const after = (await readPlan(p.id))!
      left.push(letGoRows(after, await editBaseOf(p.id)))
      await repriceMany(p, after.trips.filter(x => touched.includes(x.id) && x.ods.length))
      const emptied = after.trips.filter(x => touched.includes(x.id) && !x.ods.length && EDITABLE_TRIP.includes(statusOf(x))).map(x => x.id)
      if (emptied.length) { const { error } = await db.from('dispatch_trip').delete().in('id', emptied.slice(0, 300)).eq('plan_id', p.id); if (error) throw error }
      const prevP = (p.params ?? {}) as Record<string, unknown>
      const taken = [...((prevP.taken_away ?? []) as unknown[]), ...uniq(mine.map(r => r.od_number)).map(od => ({ od_number: od, at: t, by: actor, to_segment: b.segment }))].slice(-500)
      const params = { ...prevP, taken_away: taken }
      const { error: pErr } = await db.from('dispatch_plan').update({ params: asJson(params), updated_at: t }).eq('id', p.id)
      if (pErr) throw pErr
      await writeSummary({ ...p, params: asJson(params) })
      moved_from.push({ plan_id: p.id, plan_date: p.plan_date, segment: String(p.segment), rows: mine.length, trips_removed: emptied.length })
    }
    // 3. vào CHỜ ĐIỀU của kế hoạch đích (nếu người gửi kế hoạch đang mở của mảng đích, cùng kho) — không mốc (07/10): người bên kia tick
    // rồi "Tạo kế hoạch" mới vào kế hoạch của họ
    let added = 0
    if (b.plan_id) {
      const { data: dest, error } = await db.from('dispatch_plan').select('*').eq('id', b.plan_id).maybeSingle()
      if (error) throw error
      if (dest && dest.warehouse_id === wh.id && dest.segment === b.segment && OPEN_PLAN.includes(dest.status)) {
        const full = (await readPlan(dest.id))!
        const have = new Set([...full.trips.flatMap(x => x.ods), ...full.pool].map(o => o.od_number))
        const want = ods.filter(od => !have.has(od))
        if (want.length) {
          const cand = await loadCandidates(wh, dest.plan_date, await planCatCfg(dest as PlanRow), { onlyOds: want, skipPlanId: dest.id, ignoreKhvc: k => left.some(f => f(k)) })
          const loadable = cand.ods.filter(o => LOADABLE_FLOW.has(o.flow) && o.lines.length)
          await insertOdRows(loadable.map(o => odRow(dest.id, null, wholeOd(o), cand.meta.get(o.od_number), t, null)))
          added = loadable.length
          await writeSummary(dest as PlanRow)
        }
      }
    }
    return ok(res, { taken: ods.length, segment: b.segment, moved_from, added_to_plan: added })
  } catch (e) { return failAny(res, e) }
}

// ══ "KHÔNG LIÊN QUAN" THEO TỪNG NGƯỜI (03/10 tối, user: "user 1 loại DO khỏi kế hoạch cho lần điều đó, chỉ mình user 1 thấy là đã
// loại, user khác vẫn làm việc bình thường") — dấu (kế hoạch, OD, người): đơn vẫn nằm trong kế hoạch, người đánh dấu không thấy ở
// Điều / bàn ghép xe và máy ghép của người đó bỏ qua (FE gửi `ids` loại trừ); người khác thấy như thường. Xoá theo kế hoạch.
export const zHide = z.object({ od_numbers: z.array(zText(1, 50)).min(1).max(300) })
export async function hideOds(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zHide>
    const got = await loadOpenPlan(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    const ods = uniq(b.od_numbers), uid = userKey(req), t = now()
    const prev = (await fetchAllByIdChunks(ods, c => db.from('dispatch_od_hidden').select('id, od_number').eq('plan_id', plan.id).eq('user_id', uid).in('od_number', c).order('od_number'))) as { id: string; od_number: string }[]
    const idOf = new Map(prev.map(p => [p.od_number, p.id]))
    const { error } = await db.from('dispatch_od_hidden').upsert(ods.map(od => ({ id: idOf.get(od) ?? randomUUID(), plan_id: plan.id, od_number: od, user_id: uid, updated_at: t })), { onConflict: 'plan_id,od_number,user_id' })
    if (error) throw error
    const { data } = await db.from('dispatch_od_hidden').select('od_number').eq('plan_id', plan.id).eq('user_id', uid).limit(1000)
    return ok(res, { hidden: uniq((data ?? []).map(x => x.od_number)), added: ods.length })
  } catch (e) { return failAny(res, e) }
}
export async function unhideOds(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zHide>
    const got = await loadOpenPlan(req, String(req.params.id))
    if ('err' in got) return sendErr(res, got)
    const { plan } = got
    const ods = uniq(b.od_numbers), uid = userKey(req)
    for (let i = 0; i < ods.length; i += 300) {
      const { error } = await db.from('dispatch_od_hidden').delete().eq('plan_id', plan.id).eq('user_id', uid).in('od_number', ods.slice(i, i + 300))
      if (error) throw error
    }
    const { data } = await db.from('dispatch_od_hidden').select('od_number').eq('plan_id', plan.id).eq('user_id', uid).limit(1000)
    return ok(res, { hidden: uniq((data ?? []).map(x => x.od_number)), removed: ods.length })
  } catch (e) { return failAny(res, e) }
}

// ══ HÀNG CHỜ "CẦN XỬ LÝ" CỦA ĐIỀU VẬN — đợt 2 vòng đời OD (03/10; thiết kế docs/plans/DISPATCH_OD_LIFECYCLE_2026-10-03.md mục 6) ══
// Đợt 1 cắm cờ trên bàn và rào ở DB; chỗ còn thiếu là MỘT danh sách gom mọi việc người điều vận phải quyết sau khi ZSD02 đổi:
//   GONE / REPLACED — DO đã ở Kế hoạch xuất mà SAP bỏ / thay (cột B chưa bắt đầu: Gỡ khỏi kế hoạch · Đổi số DO; cột C đang xuất: chỉ
//   đường (c) huỷ rồi điều lại; cột D đã đi: Ngoài app cho DO mới) · KIN — họ hàng của DO đã đi (Xác nhận đơn bổ sung / Ngoài app) ·
//   QTY — SAP đổi số lượng sau khi kho đã quét (việc ở Dữ liệu bên ngoài → Cần xử lý, chỉ dẫn link).
// Tính SỐNG bằng RPC `dispatch_decisions` (SQL, tập nhỏ) — không có bảng hàng chờ: dòng tự biến mất khi người xử xong.
// Công tắc MANUAL | AUTO trong thiết kế KHÔNG làm: user chốt "không tự ép gì" ⇒ mọi ô là người bấm.
export const zDecisionsQuery = z.object({ warehouse_id: zId })
export async function listDecisions(req: Request, res: Response) {
  try {
    const q = req.query as z.infer<typeof zDecisionsQuery>
    if (!whAllowed(req, q.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    const { data, error } = await db.rpc('dispatch_decisions', { p_warehouse_id: q.warehouse_id })
    if (error) throw error
    return ok(res, data as unknown as { count: number; rows: unknown[] })
  } catch (e) { return failAny(res, e) }
}

type KhvcFull = Tables['khvc_lines']['Row']
/** Dòng Kế hoạch xuất còn hiệu lực của MỘT DO trên MỘT Số xe, kèm gác phạm vi kho (Số xe thuộc kho đã khai). */
async function khvcLinesOf(req: Request, whId: string, od: string, gc: string): Promise<{ lines: KhvcFull[]; wh: WhRow } | { err: TripErr['err'] }> {
  if (!whAllowed(req, whId)) return { err: ['Kho này ngoài phạm vi được giao', 403] }
  const wh = await loadWarehouse(whId)
  if (!wh) return { err: ['Không tìm thấy kho', 404] }
  const { data, error } = await db.from('khvc_lines').select('*').eq('group_code', gc).eq('do_no', od).neq('sync_status', 'OBSOLETE').limit(50)
  if (error) throw error
  const lines = (data ?? []) as KhvcFull[]
  if (!lines.length) return { err: [`DO ${od} không còn ở Số xe ${gc} trong Kế hoạch xuất (đã có người xử — tải lại trang)`, 404, 'KHVC_LINE_NOT_FOUND'] }
  if (lines.some(l => l.warehouse_code && l.warehouse_code !== wh.code)) return { err: ['Số xe này thuộc kho khác', 403] }
  return { lines, wh }
}
/** XE CỦA BÀN GHÉP XE đang giữ Số xe này (đã ghi vào Kế hoạch xuất) + kế hoạch của nó — gỡ / đổi số DO ở Cần xử lý phải khớp cả bàn. `in_edit` =
 *  xe đang mở khoá sửa (kể cả đã bị kéo hết đơn): bàn và bản chụp đang khác nhau, không cửa nào ngoài bàn được chen vào. null = Số xe không do bàn
 *  ghi (Kế hoạch xuất nạp tay). */
async function boardTripOfGroup(gc: string): Promise<{ plan: PlanRow; trip: PlanTrip | null; in_edit: { by: string | null } | null } | null> {
  const [{ data: rows, error }, { data: edits, error: eErr }] = await Promise.all([
    db.from('dispatch_trip').select('id, plan_id, status, confirmed_at').eq('group_code', gc).neq('status', 'DISCARDED').limit(20),
    db.from('dispatch_plan_edit').select('plan_id, started_by').contains('base', { trips: [{ group_code: gc }] }).limit(5),
  ])
  if (error) throw error
  if (eErr) throw eErr
  const own = (rows ?? []).find(t => t.status === 'CONFIRMED') ?? (rows ?? []).find(t => t.confirmed_at != null) ?? null
  const planId = own?.plan_id ?? edits?.[0]?.plan_id ?? null
  if (!planId) return null
  const { data: plan, error: pErr } = await db.from('dispatch_plan').select('*').eq('id', planId).maybeSingle()
  if (pErr) throw pErr
  if (!plan) return null
  const trip = own ? (await readTrips(plan.id, [own.id]))[0] ?? null : null
  return { plan: plan as PlanRow, trip, in_edit: own?.status === 'CONFIRMED' ? null : { by: edits?.find(e => e.plan_id === planId)?.started_by ?? null } }
}
type BoardTrip = NonNullable<Awaited<ReturnType<typeof boardTripOfGroup>>>
const inEditErr = (gc: string, b: BoardTrip, what: string): TripErr => ({ err: [`Xe ${gc} đang mở khoá sửa trên bàn ghép xe (kế hoạch ${dmyOf(b.plan.plan_date)}${b.in_edit?.by ? `, ${b.in_edit.by}` : ''}) — ${what} ngay trên bàn rồi Lưu, hoặc Lưu / Khôi phục kế hoạch đó trước.`, 409, 'TRIP_IN_EDIT'] })
/** Sau khi đổi đơn của một xe đã chốt từ ngoài bàn: tính lại tải + cước của xe, cập nhật bản chụp Sửa, trạng thái + tổng kết kế hoạch. Kế hoạch xuất và
 *  chuyến đã ghi xong nên lỗi ở đây KHÔNG làm hỏng thao tác — trả câu lỗi để màn báo. */
async function settleBoardTrip(b: BoardTrip, actor: string | null): Promise<string | null> {
  try {
    const trip = b.trip!
    const cur = (await readTrips(b.plan.id, [trip.id]))[0]
    const gone = !cur || statusOf(cur) === 'DISCARDED'
    if (!gone) await repriceMany(b.plan, [cur])
    await rebaseEdit(b.plan.id, [trip.id], !gone, true)
    await syncPlanStatus(b.plan, actor)
    await writeSummary(b.plan)
    return null
  } catch (e) {
    console.error('[dispatch] tính lại xe trên bàn sau khi gỡ / đổi số DO:', e)
    return `tính lại tải / cước của xe trên bàn: ${e instanceof Error ? e.message : String(e)}`
  }
}

// POST /tms/dispatch/khvc/remove — GỠ MỘT DO KHỎI KẾ HOẠCH XUẤT (SAP bỏ / thay, hoặc người chủ động gỡ — có lý do, có nhật ký).
// Cùng luật với tab Kế hoạch xuất (classifyKhvcDelete: chuyến đang xuất / đã hoàn thành / đã quét / đang giữ nhặt lẻ ⇒ 409) rồi
// replan Số xe: xe hết dòng ⇒ chuyến ngừng hoạt động + nhả tồn giữ chỗ (replanKhvcGroups). Quyền: người chốt kế hoạch (dispatch.confirm)
// hoặc người quản sổ Kế hoạch xuất (external_khvc.delete) — nút ở trang Điều vận nhưng chạm sổ của module khác ⇒ requireAnyPerm.
export const zKhvcRemove = z.object({ warehouse_id: zId, od_number: zText(1, 50), group_code: zText(1, 80), reason: zText(1, 500).optional() })
async function removeFromKhvcInner(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zKhvcRemove>
    const got = await khvcLinesOf(req, b.warehouse_id, b.od_number, b.group_code)
    if ('err' in got) return sendErr(res, { err: got.err })
    const { lines } = got
    const board = await boardTripOfGroup(b.group_code)
    if (board?.in_edit) return sendErr(res, inEditErr(b.group_code, board, 'gỡ đơn'))
    const { blocked } = await classifyKhvcDelete(lines.map(l => ({ id: l.id, group_code: l.group_code })))
    if (blocked.length) return fail(res, 409, 'KHVC_LINE_LOCKED', `${blocked[0].reason}. DO bị SAP bỏ / thay trên chuyến đã bắt đầu: xoá các QR đã quét (hoàn tồn) → Bỏ bắt đầu → rồi gỡ ở đây.`)
    const { data: del, error } = await db.from('khvc_lines').delete().in('id', lines.map(l => l.id).slice(0, 50)).select('id')
    if (error) throw error
    if (!del?.length) return fail(res, 'Dòng vừa bị người khác gỡ (tải lại trang)', 404)
    const actor = actorOf(req)
    const why = b.reason?.trim() || 'SAP đã bỏ / thay DO'
    const gdo = (await gdosOfGroups([b.group_code])).get(b.group_code)
    await logOutboundEvents([{ group_code: b.group_code, gdo_id: gdo?.id ?? null, event_type: 'PLAN_DO_REMOVED', source: 'PLAN', actor, do_number: b.od_number,
      detail: `Điều vận gỡ DO ${b.od_number} khỏi Số xe ${b.group_code} — ${why}` }])
    // bàn điều vận: dòng OD trên xe đã xác nhận mang Số xe này cũng rời đi; xe rỗng thì bỏ (chuyến bên Xuất đã ngừng)
    const tripOds = (board?.trip?.ods ?? []).filter(o => o.od_number === b.od_number)
    if (board?.trip && tripOds.length) {
      const { error: dErr } = await db.from('dispatch_trip_od').delete().in('id', tripOds.map(o => o.id).slice(0, 100))   // ≤100: các phần của MỘT DO trên MỘT xe
      if (dErr) throw dErr
      if (board.trip.ods.length === tripOds.length) {
        const { error: tErr } = await db.from('dispatch_trip').update({ status: 'DISCARDED', updated_at: now() }).eq('id', board.trip.id)
        if (tErr) throw tErr
        await logOutboundEvents([{ group_code: b.group_code, event_type: 'PLAN_TRIP_DISCARDED', source: 'PLAN', actor, do_number: b.od_number, detail: `Xe ${b.group_code} hết đơn sau khi gỡ DO ${b.od_number} ⇒ bỏ xe · DO: ${b.od_number}` }])
      }
    }
    const { replan, replan_error } = await replanSafe(req, [b.group_code], 'khvc remove', { deriveErr: true })
    const board_error = board?.trip && tripOds.length ? await settleBoardTrip(board, actor) : null
    return ok(res, { removed: del.length, od_number: b.od_number, group_code: b.group_code, trip_rows_removed: tripOds.length, replan, replan_error: [replan_error, board_error].filter(Boolean).join(' · ') || null })
  } catch (e) { return failAny(res, e) }
}
export const removeFromKhvc = withGroupPlanLease(removeFromKhvcInner)

// POST /tms/dispatch/khvc/renumber — ĐỔI SỐ DO trên Số xe đã vào Kế hoạch xuất: SAP thay DO cũ bằng DO mới (1→1, hoặc tách 1→N).
// 24/10 (user chốt, SAP tách đơn cả trước khi điều, sau khi điều và khi kho đang xếp — vd A 100 ⇒ B 80 + C 20, xe chỉ chở 80):
//   • `new_ods` = DO NGƯỜI CHỌN ở lại xe (tập con các DO thay); DO thay còn lại về Chờ điều (cạnh phả hệ resolved TO_POOL).
//   • Kho đã làm (đã quét / nhặt lẻ) ⇒ CÙNG luật với nút Lưu của bàn (`outboundBlocks`): chuyến đang xuất ⇒ kho bấm Tạm dừng; Tạm dừng ⇒ đường
//     GỘP giữ hàng (khớp NPP + mã — phần đã quét chuyển sang DO mới, không quét lại), kế hoạch mới ít hơn phần đã làm ⇒ 409, không ghi gì;
//     chuyến hoàn thành ⇒ chặn (đơn đã xuất: quyết ở Cần xử lý). Bản trước chặn mọi chuyến đã bắt đầu (kho phải xoá quét, quét lại).
// Dòng KH xuất đổi do_no (rào DB kiểm họ hàng — cùng ngày xuất nên qua), phần tách thêm ghi dòng mới cùng Số xe; dòng OD trên xe của bàn
// đổi theo; replan dựng lại chuyến với DO mới. Gộp N→1 (MERGE) không đổi số được ⇒ 422, gỡ từng DO cũ rồi điều DO mới.
export const zKhvcRenumber = z.object({ warehouse_id: zId, od_number: zText(1, 50), group_code: zText(1, 80), new_ods: z.array(zText(1, 50)).min(1).max(20).optional() })
async function renumberKhvcInner(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zKhvcRenumber>
    const got = await khvcLinesOf(req, b.warehouse_id, b.od_number, b.group_code)
    if ('err' in got) return sendErr(res, { err: got.err })
    const { lines, wh } = got
    const board = await boardTripOfGroup(b.group_code)
    if (board?.in_edit) return sendErr(res, inEditErr(b.group_code, board, 'bấm "Thay bằng …" trên dòng đơn'))
    // DO mới: người gửi, hoặc suy từ phả hệ chưa giải quyết + replaced_by_od
    const [{ data: edges, error: eErr }, { data: olds, error: oErr }] = await Promise.all([
      db.from('od_lineage').select('new_od, kind').eq('old_od', b.od_number).is('resolved_at', null).limit(50),
      db.from('erp_outbound_orders').select('replaced_by_od').eq('od_number', b.od_number).not('replaced_by_od', 'is', null).limit(5),
    ])
    if (eErr) throw eErr
    if (oErr) throw oErr
    const edgeList = (edges ?? []) as { new_od: string; kind: string }[]
    if (edgeList.some(e => e.kind === 'MERGE')) return fail(res, 422, 'MERGE_NOT_RENUMBER', `DO ${b.od_number} bị SAP GỘP vào DO khác cùng nhiều DO cũ — không đổi số trên một xe được. Gỡ từng DO cũ khỏi kế hoạch rồi điều DO mới trên bàn.`)
    const derived = uniq([...edgeList.filter(e => e.kind !== 'AFTER_POST').map(e => e.new_od), ...((olds ?? []) as { replaced_by_od: string | null }[]).map(o => o.replaced_by_od).filter((x): x is string => !!x)])
    const newOds = uniq(b.new_ods ?? derived).filter(od => od !== b.od_number)
    if (!newOds.length) return fail(res, 422, 'NOT_REPLACED', `ZSD02 chưa có DO mới nào thay cho ${b.od_number} — nếu SAP chỉ bỏ DO thì dùng "Gỡ khỏi kế hoạch".`)
    const notRep = derived.length ? newOds.filter(od => !derived.includes(od)) : []
    if (notRep.length) return fail(res, 422, 'NOT_A_REPLACEMENT', `${notRep.join(', ')} không phải DO SAP tạo thay cho ${b.od_number} (DO thay: ${derived.join(', ')}).`)
    // DO cũ máy chia cho NHIỀU xe ⇒ xe kia còn phải chọn DO của nó: chưa trả DO nào về Chờ điều (16/12, R1-01)
    const { data: elseK, error: ekErr } = await db.from('khvc_lines').select('group_code').eq('do_no', b.od_number).neq('group_code', b.group_code).neq('sync_status', 'OBSOLETE').limit(1)
    if (ekErr) throw ekErr
    const toPool = elseK?.length ? [] : derived.filter(od => !newOds.includes(od))
    // DO mới phải còn ACTIVE thuộc plant kho, chưa ở Kế hoạch xuất, chưa trên xe nháp mở
    const bad = await odsOutsidePlant(wh.id, newOds)
    if (bad.length) return fail(res, 422, 'NEW_OD_NOT_ACTIVE', `${bad.join(', ')} không còn ACTIVE trong ZSD02 của kho này`)
    const [{ data: inK }, { data: onV }] = await Promise.all([
      db.from('khvc_lines').select('do_no, group_code').in('do_no', newOds).neq('sync_status', 'OBSOLETE').limit(20),
      db.from('dispatch_trip_od').select('od_number, trip_id, plan_id').in('od_number', newOds).not('trip_id', 'is', null).limit(50),
    ])
    const k0 = ((inK ?? []) as { do_no: string; group_code: string }[])[0]
    if (k0) return fail(res, 409, 'NEW_OD_IN_PLAN', `DO mới ${k0.do_no} đã có trong Kế hoạch xuất (Số xe ${k0.group_code}) — gỡ bên đó hoặc "Gỡ khỏi kế hoạch" DO cũ.`)
    const onRows = (onV ?? []) as { od_number: string; trip_id: string | null; plan_id: string }[]
    if (onRows.length) {
      const [{ data: pl }, { data: tr }] = await Promise.all([
        db.from('dispatch_plan').select('id, status').in('id', uniq(onRows.map(o => o.plan_id)).slice(0, 50)).limit(50),
        db.from('dispatch_trip').select('id, status').in('id', uniq(onRows.map(o => o.trip_id).filter((x): x is string => !!x)).slice(0, 50)).limit(50),
      ])
      const openPlans = new Set((pl ?? []).filter(p => OPEN_PLAN.includes(p.status)).map(p => p.id))
      const liveTrips = new Set((tr ?? []).filter(t => t.status !== 'DISCARDED').map(t => t.id))
      const v0 = onRows.find(o => openPlans.has(o.plan_id) && o.trip_id && liveTrips.has(o.trip_id))
      if (v0) return fail(res, 409, 'NEW_OD_ON_DRAFT', `DO mới ${v0.od_number} đang xếp trên xe của một bản nháp — gỡ ở đó trước (Kéo về / Không điều) rồi đổi số.`)
    }
    // Bên Xuất đã làm gì trên chuyến của Số xe này — kế hoạch SAU khi đổi số (DO cũ ⇒ các DO được chọn) phải ≥ phần kho đã làm theo NPP + mã
    const { data: gl, error: gErr } = await db.from('khvc_lines').select('group_code, do_no, npp, export_date, veh_type, dvvt, priority, cs, note, vehicle_model_id, stop_seq')
      .eq('group_code', b.group_code).neq('sync_status', 'OBSOLETE').limit(500)
    if (gErr) throw gErr
    const planRow = (l: NonNullable<typeof gl>[number], od: string): KhvcPlanRow => ({ group_code: l.group_code, do_no: od, npp: l.npp ?? '', export_date: l.export_date,
      veh_type: l.veh_type ?? '', dvvt: l.dvvt ?? '', priority: l.priority ?? '', cs: l.cs ?? '', note: l.note ?? '', vehicle_model_id: l.vehicle_model_id ?? null, stop_seq: l.stop_seq ?? null })
    const after = (gl ?? []).flatMap(l => (l.do_no === b.od_number ? newOds.map(od => planRow(l, od)) : [planRow(l, l.do_no)]))
    const { blocks, keepWork } = await outboundBlocks([{ t: { group_code: b.group_code, seq: 0 }, kind: 'EDIT' }], after)
    if (blocks.length) return fail(res, 409, 'OUTBOUND_WORK_BLOCKS', `Số xe ${b.group_code}: ${blocks[0].reason}.`)
    const t = now(), actor = actorOf(req)
    // BÀN GHÉP XE nhận ĐỦ các DO được chọn, mỗi DO mang tải / tấn / ĐK bảo quản của chính nó (16/12, SAP-08). Trước chỉ DO đầu lên bàn và giữ tải
    // của DO cũ; DO tách thêm chỉ nằm ở Kế hoạch xuất ⇒ lần Lưu sau dựng lại dòng theo bàn và XOÁ DO đó khỏi Kế hoạch xuất + chuyến.
    const oldTripOds = (board?.trip?.ods ?? []).filter(o => o.od_number === b.od_number)
    let newTripOds: Tables['dispatch_trip_od']['Insert'][] = []
    if (board?.trip && oldTripOds.length) {
      const cand = await loadCandidates(wh, board.plan.plan_date, await planCatCfg(board.plan), { onlyOds: newOds, skipPlanId: board.plan.id, ignoreKhvc: k => k.do_no === b.od_number })   // DO cũ đang được thay — kể cả phần của nó trên xe khác
      const byOd = new Map(cand.ods.filter(o => o.lines.length).map(o => [o.od_number, o]))
      const miss = newOds.find(od => !byOd.has(od))
      if (miss) { const ex = cand.excluded.find(x => x.od_number === miss); return fail(res, 409, 'NEW_OD_NOT_AVAILABLE', `DO mới ${miss} chưa đưa lên xe được${ex?.info ? ` — ${ex.info}` : ' (không có dòng hàng lên xe được ở kho này)'}. Xử lý xong rồi đổi số lại; Kế hoạch xuất giữ DO ${b.od_number}.`) }
      newTripOds = newOds.map(od => odRow(board.plan.id, board.trip!.id, wholeOd(byOd.get(od)!), cand.meta.get(od), t, { at: t, by: req.user?.name ?? null }))
    }
    const newTripOdIds = newTripOds.map(r => r.id)
    const undo = async () => {
      const bad = (await Promise.all([
        db.from('khvc_lines').update({ do_no: b.od_number, updated_at: now() }).in('id', lines.map(l => l.id).slice(0, 50)),   // ≤50: đọc limit 50
        ...(extra.length ? [db.from('khvc_lines').delete().in('id', extra.map(x => x.id).slice(0, 20))] : []),   // ≤20: new_ods tối đa 20 (zod)
        db.from('od_lineage').update({ resolved_at: null, resolved_by: null, resolution: null, updated_at: now() }).eq('old_od', b.od_number).eq('resolved_at', t),
        ...(newTripOdIds.length ? [db.from('dispatch_trip_od').delete().in('id', newTripOdIds.slice(0, 20)), db.from('dispatch_trip_od').upsert(oldTripOds, { onConflict: 'id' })] : []),   // ≤20: new_ods tối đa 20 (zod)
      ])).find(r => r.error)
      if (bad?.error) throw bad.error
    }
    // dòng đầu đổi số sang DO mới thứ nhất; DO mới thêm (tách 1→N) = dòng mới cùng Số xe, chép thuộc tính xe
    const first = lines[0]
    const extra = newOds.slice(1).map(od => ({ ...first, id: randomUUID(), do_no: od, created_at: t, updated_at: t, manual_edited_at: t, uploaded_by: actor, gdo_id: first.gdo_id }))
    try {
    const { error: uErr } = await db.from('khvc_lines').update({ do_no: newOds[0], updated_at: t, manual_edited_at: t, uploaded_by: actor }).in('id', lines.map(l => l.id).slice(0, 50))
    if (uErr) throw uErr
    if (extra.length) { const { error } = await db.from('khvc_lines').insert(extra); if (error) throw error }
    const { error: lErr } = await db.from('od_lineage').update({ resolved_at: t, resolved_by: actor, resolution: 'RENUMBER', updated_at: t })
      .eq('old_od', b.od_number).is('resolved_at', null).in('new_od', newOds.slice(0, 20))
    if (lErr) throw lErr
    // DO thay KHÔNG chọn ⇒ về Chờ điều như đơn thường (phần còn lại của SO): cạnh phả hệ của chúng coi như đã quyết
    for (let i = 0; i < toPool.length; i += 300) {
      const { error } = await db.from('od_lineage').update({ resolved_at: t, resolved_by: actor, resolution: 'TO_POOL', updated_at: t })
        .eq('old_od', b.od_number).is('resolved_at', null).neq('kind', 'AFTER_POST').in('new_od', toPool.slice(i, i + 300))
      if (error) throw error
    }
    if (newTripOds.length && board?.trip) {
      // dòng khung chờ của chính các DO này (vừa nạp) nhường chỗ cho dòng trên xe
      const { error: pErr } = await db.from('dispatch_trip_od').delete().eq('plan_id', board.plan.id).is('trip_id', null).in('od_number', newOds.slice(0, 20))   // ≤20: new_ods tối đa 20 (zod)
      if (pErr) throw pErr
      await insertOdRows(newTripOds)
      const { error } = await db.from('dispatch_trip_od').delete().in('id', oldTripOds.map(o => o.id).slice(0, 100))   // ≤100: các phần của MỘT DO trên MỘT xe
      if (error) throw error
    }
    } catch (e) { await undo(); throw e }   // hỏng giữa chừng ⇒ ba sổ về nguyên trạng, người bấm lại được
    const { replan, replan_error } = await replanSafe(req, [b.group_code], 'khvc renumber', { deriveErr: true, keepWork })
    // 24/10: chuyến bên Xuất TỪ CHỐI dựng lại theo DO mới (thiếu dữ liệu dòng xe / kho đã làm vừa đổi…) ⇒ HOÀN TÁC, không để Kế hoạch xuất mang
    // DO mới trong khi chuyến (có thể đang Tạm dừng, đã quét) vẫn mang DO cũ — cổng SAP sẽ khoá kho mà không ai biết vì sao
    const der = replan?.derive as { status?: number } | null | undefined
    if (der?.status && der.status >= 400) {
      await undo()
      return fail(res, 409, 'DERIVE_REJECTED', `Chuyến bên Xuất của Số xe ${b.group_code} không dựng lại được theo DO mới — đã hoàn tác, Kế hoạch xuất giữ DO ${b.od_number}. Lý do: ${replan_error ?? 'không rõ'}`)
    }
    const gdo = (await gdosOfGroups([b.group_code])).get(b.group_code)
    await logOutboundEvents([{ group_code: b.group_code, gdo_id: gdo?.id ?? null, event_type: 'PLAN_DO_RENUMBERED', source: 'PLAN', actor, do_number: newOds[0],
      old_value: b.od_number, new_value: newOds.join(', '), detail: `Điều vận đổi số DO ${b.od_number} → ${newOds.join(', ')} trên Số xe ${b.group_code} (SAP thay DO)${toPool.length ? ` — ${toPool.join(', ')} về Chờ điều` : ''}${keepWork.length ? ' — giữ phần kho đã làm' : ''}` }])
    const board_error = newTripOds.length ? await settleBoardTrip(board!, actor) : null
    return ok(res, { from: b.od_number, to: newOds, to_pool: toPool, kept_work: keepWork.length > 0, group_code: b.group_code, lines: lines.length + extra.length, trip_rows_renumbered: newTripOds.length, replan, replan_error: [replan_error, board_error].filter(Boolean).join(' · ') || null })
  } catch (e) { return failAny(res, e) }
}
export const renumberKhvc = withGroupPlanLease(renumberKhvcInner)

// ══ BẢNG XEM ĐƠN — thông tin SAP của từng OD (27/09 khuya, user: "thiếu nhiều thông tin quá: SO, người tạo, ghi chú đủ chưa,
// thùng, loại kho… và cần xem được detail"). Tách khỏi GET kế hoạch: bàn ghép xe gọi kế hoạch sau MỖI lần thả, còn mấy cột
// này chỉ tab Xem đơn cần — nhồi vào kế hoạch là bắt mọi lần thả kéo thêm vài nghìn dòng ZSD02. ══
/** Chuyến bên Xuất của từng Số xe — bản còn hiệu lực mới nhất (một Số xe có thể có nhiều bản do replan; CANCELLED xếp sau). */
type GdoLite = { id: string; group_code: string; status: string; plan_dropped: boolean | null; created_at: string }
async function gdosOfGroups(gcs: string[]): Promise<Map<string, GdoLite>> {
  const out = new Map<string, GdoLite>()
  if (!gcs.length) return out
  const rows = (await fetchAllByIdChunks(gcs, c => db.from('GroupDeliveryOrder').select('id, group_code, status, plan_dropped, created_at').in('group_code', c).order('id'))) as GdoLite[]
  const rank = (g: GdoLite) => `${g.status === 'CANCELLED' ? 0 : 1}|${g.created_at}`
  for (const g of rows) { const cur = out.get(g.group_code); if (!cur || rank(g) > rank(cur)) out.set(g.group_code, g) }
  return out
}
type ReviewInfo = {
  so: string[]; so_types: string[]; created_by: string[]; note_delivery: string | null; note_invoice: string | null; customer_ref: string | null
  sold_to: string | null; route_name: string | null; od_created_at: string | null; flow: string | null
  // 03/10 (user: "sao không có Ngày tạo SO và các dữ liệu khác ở phía sau table"): phần còn lại của ZSD02 nối cuối bảng Xem đơn
  so_created_at: string | null; sales_district: string | null; dist_channel: string | null; dvvt_raw: string | null; driver_name: string | null
  license_plate: string | null; sap_pallets: number | null; sap_m3: number | null; qty_issued_base: number | null
  mat_doc: string | null; billing_no: string | null; approval_status: string | null
  last_synced_at: string | null   // 03/10 tối: tuổi dữ liệu SAP của OD — chip "SAP N ngày" khi quá cũ
  channel: string | null          // 04/10: kênh của khách (Customer.channel) — bộ lọc Kênh của bảng Xem đơn
  lines: number; materials: number; qty_conv: number; units: string[]; categories: string[]
  replaces: { od: string; group_code: string | null }[]            // SO sửa ⇒ OD này THAY OD cũ (có thể đã điều ở xe khác)
  held_before: { until: string; reason: string; by: string | null } | null   // đã "Không điều ngày này", nay về lại Điều
  // 03/10 đợt 2 — TIẾN ĐỘ KHO của OD đã vào Kế hoạch xuất: Số xe · ngày xuất · trạng thái chuyến (chờ / đang xuất / đã đi / ngừng); null = chưa vào
  // by / at / source (05/10, user: "phải có dấu vết ai đưa vào tab Chung"): người ghi / sửa dòng Kế hoạch xuất gần nhất (xác nhận điều vận · upload · sửa tay)
  khvc: { group_code: string; export_date: string | null; gdo_status: string | null; gdo_id: string | null; plan_dropped: boolean; by: string | null; at: string | null; source: string | null } | null
  // 05/10: đơn người "Lấy sang" mảng kia — mảng đích · ai · lúc nào (dấu theo kho × OD, chung cho mọi người)
  taken: { segment: string; by: string | null; at: string | null } | null
}
async function planOdSet(planId: string): Promise<{ plan: PlanRow; ods: string[] } | null> {
  const { data: plan, error } = await db.from('dispatch_plan').select('*').eq('id', planId).maybeSingle()
  if (error) throw error
  if (!plan) return null
  const rows = (await fetchAllRowsParallel(() => db.from('dispatch_trip_od').select('od_number').eq('plan_id', planId).order('id'))) as { od_number: string }[]
  const p = (plan.params ?? {}) as { excluded?: ExcludedOd[] }
  const un = ((plan.unplanned ?? []) as { od_number?: string }[]).map(u => u?.od_number).filter((x): x is string => !!x)
  return { plan: plan as PlanRow, ods: uniq([...rows.map(r => r.od_number), ...(p.excluded ?? []).map(x => x.od_number), ...un]) }
}
type RevLine = { od_number: string; ship_to_code: string | null; material_code: string | null; qty_base: number | string | null; so_number: string | null; so_type: string | null; note_delivery: string | null; note_invoice: string | null; customer_ref: string | null; sold_to_code: string | null; route_name: string | null; od_created_at: string | null; flow: string | null; created_by: string | null
  so_created_at: string | null; sales_district: string | null; dist_channel: string | null; dvvt_raw: string | null; driver_name: string | null; license_plate: string | null
  sap_pallets: number | string | null; sap_m3: number | string | null; qty_issued_base: number | string | null; mat_doc: string | null; billing_no: string | null; approval_status: string | null; last_synced_at: string | null }
const REVIEW_COLS = 'od_number, ship_to_code, material_code, qty_base, so_number, so_type, note_delivery, note_invoice, customer_ref, sold_to_code, route_name, od_created_at, flow, created_by:raw->>created_by, '
  + 'so_created_at, sales_district, dist_channel, dvvt_raw, driver_name, license_plate, sap_pallets, sap_m3, qty_issued_base, mat_doc, billing_no, approval_status, last_synced_at'
const sumN = (rs: RevLine[], k: 'sap_pallets' | 'sap_m3' | 'qty_issued_base'): number | null => {
  const vs = rs.map(r => r[k]).filter(v => v != null && v !== '').map(Number).filter(n => Number.isFinite(n))
  return vs.length ? Math.round(vs.reduce((a, b) => a + b, 0) * 1000) / 1000 : null
}
const joinU = (rs: RevLine[], k: 'mat_doc' | 'billing_no' | 'approval_status'): string | null => uniq(rs.map(r => (r[k] ?? '').trim()).filter(Boolean)).join(' · ') || null

// GET /tms/dispatch/plans/:id/review — mỗi OD của kế hoạch (trên xe · khung chờ · không điều · đã điều) một khối thông tin SAP
export async function getPlanReview(req: Request, res: Response) {
  try {
    const got = await planOdSet(String(req.params.id))
    if (!got) return fail(res, 'Không tìm thấy kế hoạch', 404)
    const { plan, ods } = got
    if (!whAllowed(req, plan.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    return ok(res, { ods: await reviewInfoOf(plan, ods) })
  } catch (e) { return failAny(res, e) }
}
/** Khối thông tin SAP cho một tập OD — dùng chung GET /review (OD của kế hoạch) và GET /marks (OD mang dấu tay, 05/10). */
async function reviewInfoOf(plan: PlanRow, ods: string[]): Promise<Record<string, ReviewInfo>> {
    const [lines, olds, holds, segs] = await Promise.all([
      fetchAllByIdChunks(ods, c => db.from('erp_outbound_orders')
        .select(REVIEW_COLS)
        .in('od_number', c).neq('sync_status', 'OBSOLETE').order('od_number').order('od_item')) as unknown as Promise<RevLine[]>,
      // OD cũ mà SAP đã thay bằng OD của kế hoạch này (sửa SO)
      replacementEdges('new_od', ods),
      fetchAllByIdChunks(ods, c => db.from('dispatch_od_hold').select('od_number, hold_until, reason, created_by').eq('warehouse_id', plan.warehouse_id).in('od_number', c).order('od_number')) as Promise<{ od_number: string; hold_until: string | null; reason: string; created_by: string | null }[]>,
      fetchAllByIdChunks(ods, c => db.from('dispatch_od_segment').select('od_number, segment, created_by, updated_at').eq('warehouse_id', plan.warehouse_id).in('od_number', c).order('od_number')) as Promise<{ od_number: string; segment: string; created_by: string | null; updated_at: string | null }[]>,
    ])
    const oldOds = uniq(olds.map(o => o.old_od))
    type KhvcLite = { do_no: string; group_code: string; export_date: string | null; uploaded_by: string | null; updated_at: string | null; source: string | null }
    const [mats, khvc, ownKhvc, custs] = await Promise.all([
      fetchAllByIdChunks(uniq(lines.map(l => l.material_code).filter((x): x is string => !!x)), c => db.from('Material')
        .select('material_code, category, base_unit, entry_unit, units_per_carton').in('material_code', c).order('material_code')) as Promise<{ material_code: string; category: string | null; base_unit: string | null; entry_unit: string | null; units_per_carton: number | null }[]>,
      oldOds.length ? fetchAllByIdChunks(oldOds, c => db.from('khvc_lines').select('do_no, group_code').in('do_no', c).order('do_no')) as Promise<{ do_no: string; group_code: string }[]> : Promise.resolve([] as { do_no: string; group_code: string }[]),
      // tiến độ kho (đợt 2): OD của kế hoạch này đang ở Kế hoạch xuất nào — một câu cho cả bảng, không tra từng dòng
      fetchAllByIdChunks(ods, c => db.from('khvc_lines').select('do_no, group_code, export_date, uploaded_by, updated_at, source').in('do_no', c).neq('sync_status', 'OBSOLETE').order('do_no')) as Promise<KhvcLite[]>,
      fetchAllByIdChunks(uniq(lines.map(l => l.ship_to_code).filter((x): x is string => !!x)), c => db.from('Customer')
        .select('ship_to_code, channel').in('ship_to_code', c).order('ship_to_code')) as Promise<{ ship_to_code: string; channel: string | null }[]>,
    ])
    const chanOf = new Map(custs.map(c => [c.ship_to_code, c.channel]))
    // chuyến bên Xuất tra theo SỐ XE — `khvc_lines.gdo_id` không cửa nào ghi (0/63 dòng trên staging), gói 61 [18a] bắt lượt đầu
    const gdoBy = await gdosOfGroups(uniq(ownKhvc.map(k => k.group_code)))
    const khvcBy = new Map<string, KhvcLite>()
    for (const k of ownKhvc) if (!khvcBy.has(k.do_no)) khvcBy.set(k.do_no, k)
    const matBy = new Map(mats.map(m => [m.material_code, m]))
    const gcOf = new Map(khvc.map(k => [k.do_no, k.group_code]))
    const repBy = new Map<string, { od: string; group_code: string | null }[]>()
    for (const o of olds) { const l = repBy.get(o.new_od) ?? []; if (!l.some(x => x.od === o.old_od)) l.push({ od: o.old_od, group_code: gcOf.get(o.old_od) ?? null }); repBy.set(o.new_od, l) }
    const holdBy = new Map(holds.map(h => [h.od_number, h]))
    const segBy = new Map(segs.map(s => [s.od_number, s]))
    const byOd = new Map<string, RevLine[]>()
    for (const l of lines) { const a = byOd.get(l.od_number) ?? []; a.push(l); byOd.set(l.od_number, a) }
    const out: Record<string, ReviewInfo> = {}
    for (const od of ods) {
      const rs = byOd.get(od) ?? []
      const f = rs[0]
      const h = holdBy.get(od)
      const units = new Set<string>(), cats = new Set<string>()
      let conv = 0
      for (const r of rs) {
        const m = r.material_code ? matBy.get(r.material_code) : undefined
        // tổng CROSS-MÃ = quy về thùng TỪNG mã rồi mới cộng (luật base-unit); mã không có thùng giữ nguyên số base
        conv += qtyEntryDecimal(Number(r.qty_base) || 0, m)
        units.add(m && m.entry_unit && Number(m.units_per_carton) > 0 ? m.entry_unit : (m?.base_unit ?? '?'))
        if (m?.category) cats.add(m.category)
      }
      out[od] = {
        so: uniq(rs.map(r => r.so_number).filter((x): x is string => !!x)), so_types: uniq(rs.map(r => r.so_type).filter((x): x is string => !!x)),
        created_by: uniq(rs.map(r => r.created_by).filter((x): x is string => !!x)),
        note_delivery: noteOf(rs), note_invoice: uniq(rs.map(r => (r.note_invoice ?? '').trim()).filter(Boolean)).join(' · ') || null,
        customer_ref: uniq(rs.map(r => (r.customer_ref ?? '').trim()).filter(Boolean)).join(' · ') || null,
        sold_to: f?.sold_to_code ?? null, route_name: f?.route_name ?? null, od_created_at: f?.od_created_at ?? null, flow: f?.flow ?? null,
        // ngày tạo SO = SỚM NHẤT trong các dòng của OD — cùng cách với bản chụp `so_created_date` (luật "SO sau ngày đi"), không lấy dòng đầu
        so_created_at: rs.map(r => r.so_created_at).filter((x): x is string => !!x).sort()[0] ?? null, sales_district: f?.sales_district ?? null, dist_channel: f?.dist_channel ?? null, dvvt_raw: f?.dvvt_raw ?? null,
        driver_name: f?.driver_name ?? null, license_plate: f?.license_plate ?? null,
        sap_pallets: sumN(rs, 'sap_pallets'), sap_m3: sumN(rs, 'sap_m3'), qty_issued_base: sumN(rs, 'qty_issued_base'),
        mat_doc: joinU(rs, 'mat_doc'), billing_no: joinU(rs, 'billing_no'), approval_status: joinU(rs, 'approval_status'),
        last_synced_at: rs.map(r => r.last_synced_at).filter((x): x is string => !!x).sort().pop() ?? null,
        channel: (f?.ship_to_code ? chanOf.get(f.ship_to_code) : null) ?? null,
        lines: rs.length, materials: new Set(rs.map(r => r.material_code)).size, qty_conv: Math.round(conv * 1000) / 1000, units: [...units], categories: [...cats].sort(),
        replaces: repBy.get(od) ?? [],
        // hoãn có ngày đã tới ⇒ OD về lại Điều — nói ra lần hoãn trước (user chốt 27/09 khuya)
        held_before: h && h.hold_until && h.hold_until <= plan.plan_date ? { until: h.hold_until, reason: h.reason, by: h.created_by } : null,
        khvc: (() => { const k = khvcBy.get(od); if (!k) return null; const g = gdoBy.get(k.group_code)
          return { group_code: k.group_code, export_date: k.export_date, gdo_status: g?.status ?? null, gdo_id: g?.id ?? null, plan_dropped: g?.plan_dropped === true,
            by: k.uploaded_by, at: k.updated_at, source: k.source } })(),
        taken: (() => { const s = segBy.get(od); return s ? { segment: s.segment, by: s.created_by, at: s.updated_at } : null })(),
      }
    }
    return out
}

// GET /tms/dispatch/plans/:id/marks — ba tab DẤU TAY của bảng Xem đơn (05/10, user: "bản chất nó bị loại bỏ khỏi kế hoạch"):
// Không điều ngày này · Không điều · Ngoài app đọc THẲNG sổ dấu của kho (RPC dispatch_marked_ods), không chép vào kế hoạch — trước
// đó mỗi kế hoạch về sau mang theo mọi đơn từng đánh dấu (Ngoài app / Không điều không bao giờ vào Kế hoạch xuất nên chỉ tăng).
// Không `kind` = chỉ số đếm ba tab (một câu đếm trong DB); có `kind` = dòng + thông tin SAP của tab đó. Cùng tập dòng ZSD02 với cửa
// nạp + lọc MẢNG như cửa nạp — cả hai làm trong DB (20261005e). Dấu tăng theo LỊCH SỬ (giả lập 6 ngày × ~600 đơn: Ngoài app 2.794 đơn
// = 3,2 MB, số đếm 3–15 s) ⇒ như tab Đã điều: MARKS_MAX dấu GẦN NHẤT + `total`; `q` tìm trong TOÀN BỘ sổ (user duyệt 05/10).
const MARKS_MAX = 1000
export const zMarksQuery = z.object({ kind: z.enum(['DAY', 'NEVER', 'OUTSIDE']).optional(), q: zText(1, 100).optional() })
type MarkRow = { od_number: string; kind: 'DAY' | 'NEVER' | 'OUTSIDE'; hold_until: string | null; reason: string | null; marked_by: string | null; marked_at: string | null
  ship_to_code: string | null; ship_to_name: string | null; ward_code: string | null; region_code: string | null; region_name: string | null
  pallets: number | null; tons: number | null; delivery_date: string | null; note: string | null; total: number }
export async function getPlanMarks(req: Request, res: Response) {
  try {
    const q = req.query as z.infer<typeof zMarksQuery>
    const { data: plan, error } = await db.from('dispatch_plan').select('*').eq('id', String(req.params.id)).maybeSingle()
    if (error) throw error
    if (!plan) return fail(res, 'Không tìm thấy kế hoạch', 404)
    if (!whAllowed(req, plan.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    const counts = { DAY: 0, NEVER: 0, OUTSIDE: 0 }
    const wh = await loadWarehouse(plan.warehouse_id)
    if (!wh?.sap_plant) return ok(res, { counts: q.kind ? null : counts, rows: [], info: {}, total: 0, limit: MARKS_MAX })
    const args = { p_warehouse_id: wh.id, p_plant: wh.sap_plant, p_day: plan.plan_date, p_slocs: slocsOf(wh), p_flows: [...LOADABLE_FLOW], p_segment: plan.segment ?? 'SALES' }
    // kiểu sinh tự động đã đúng từ 09/10 (gen-db-types) — hai hàm này gọi có kiểm kiểu như mọi RPC
    if (!q.kind) {
      const { data, error: cErr } = await db.rpc('dispatch_marked_counts', args)
      if (cErr) throw cErr
      for (const c of (data ?? []) as unknown as { kind: string; n: number | string }[]) if (c.kind === 'DAY' || c.kind === 'NEVER' || c.kind === 'OUTSIDE') counts[c.kind] = Number(c.n) || 0
      return ok(res, { counts, rows: [], info: {}, total: 0, limit: MARKS_MAX })
    }
    const { data, error: rErr } = await db.rpc('dispatch_marked_ods', { ...args, p_kind: q.kind, p_search: q.q?.trim() || null })
      .order('marked_at', { ascending: false, nullsFirst: false }).order('od_number').limit(MARKS_MAX)
    if (rErr) throw rErr
    const rows = (data ?? []) as unknown as MarkRow[]
    const info = rows.length ? await reviewInfoOf(plan as PlanRow, rows.map(r => r.od_number)) : {}
    return ok(res, { counts: null, rows, info, total: Number(rows[0]?.total ?? 0), limit: MARKS_MAX })
  } catch (e) { return failAny(res, e) }
}

// GET /tms/dispatch/plans/:id/backlog — OD đã có trong Kế hoạch xuất với NGÀY XUẤT khác ngày lập (đơn có ngày xuất = ngày lập đứng sẵn
// ở tab Đã điều qua cửa nạp). Không ghi vào params (lịch sử) — tab Đã điều tải theo yêu cầu (user 30/09: "170 đơn đi đâu mất, sao
// không nằm trong Đã điều"). Lịch sử tăng mãi: 1.000 đơn gần nhất THEO NGÀY XUẤT (dòng ~300 B, trần 4,5 MB của Vercel). 05/10 khuya:
// chọn theo ngày xuất của app, không theo ngày giao ZSD02 (user: "trong đó không có ngày giao đáng tin cậy").
const BACKLOG_MAX = 1000
export async function getPlanBacklog(req: Request, res: Response) {
  try {
    const got = await planOdSet(String(req.params.id))
    if (!got) return fail(res, 'Không tìm thấy kế hoạch', 404)
    const { plan } = got
    if (!whAllowed(req, plan.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    const wh = await loadWarehouse(plan.warehouse_id)
    if (!wh) return fail(res, 'Không tìm thấy kho', 404)
    // cửa nạp chung (dispatch_pool_rows) đã bỏ đơn đã điều ngày khác ⇒ tập lịch sử hỏi riêng: BACKLOG_MAX đơn gần nhất theo ngày xuất (20261005f)
    const { data: hist, error: hErr } = await db.rpc('dispatch_planned_ods', { p_plant: wh.sap_plant ?? '', p_day: plan.plan_date, p_limit: BACKLOG_MAX })
    if (hErr) throw hErr
    const ods = (hist ?? []) as unknown as string[]
    const cand = await loadCandidates(wh, plan.plan_date, { condByCat: new Map(), follow: [], all: [] }, { onlyOds: ods, skipPlanId: plan.id, countOnly: true, reportAll: true })
    const kinds = new Set(['SHIPPED', 'SAP_ASSIGNED', 'IN_PLAN', 'REDO_DISPATCHED'])
    const hit = cand.excluded.filter(x => kinds.has(x.kind))
    // cửa `onlyOds` không lọc mảng ⇒ lọc ở đây (đơn của mảng kia đứng ở bàn bên đó); giữ thứ tự ngày xuất giảm dần của RPC
    const segBy = plan.segment ? await segmentOfOds(wh.id, hit.map(x => ({ od_number: x.od_number, ship_to_code: x.d?.ship_to_code ?? null }))) : null
    const rank = new Map(ods.map((od, i) => [od, i]))
    const mine = hit.filter(x => !segBy || segBy.get(x.od_number) === plan.segment)
      .sort((a, b) => (rank.get(a.od_number) ?? 0) - (rank.get(b.od_number) ?? 0))
    // ai đưa vào Kế hoạch xuất · lúc nào (05/10, user: "phải có dấu vết ai đưa vào tab Chung") — dòng ghi / sửa gần nhất
    const kh = (await fetchAllByIdChunks(mine.map(x => x.od_number), c => db.from('khvc_lines').select('do_no, uploaded_by, updated_at').in('do_no', c).neq('sync_status', 'OBSOLETE').order('do_no'))) as { do_no: string; uploaded_by: string | null; updated_at: string | null }[]
    const khBy = new Map<string, { uploaded_by: string | null; updated_at: string | null }>()
    for (const k of kh) { const cur = khBy.get(k.do_no); if (!cur || (k.updated_at ?? '') > (cur.updated_at ?? '')) khBy.set(k.do_no, k) }
    const excluded = mine.map(x => ({ ...x, by: khBy.get(x.od_number)?.uploaded_by ?? null, at: khBy.get(x.od_number)?.updated_at ?? null }))
    return ok(res, { excluded, total: excluded.length })
  } catch (e) { return failAny(res, e) }
}

/** OD mang dấu tay (hoãn / Ngoài app) ở kho này. */
async function markedAt(whId: string, od: string): Promise<boolean> {
  const [h, x] = await Promise.all([
    db.from('dispatch_od_hold').select('id').eq('warehouse_id', whId).eq('od_number', od).limit(1),
    db.from('dispatch_od_outside').select('id').eq('warehouse_id', whId).eq('od_number', od).limit(1),
  ])
  if (h.error) throw h.error
  if (x.error) throw x.error
  return !!(h.data?.length || x.data?.length)
}
// GET /tms/dispatch/plans/:id/ods/:od — các dòng ZSD02 của MỘT OD (panel chi tiết); OD phải thuộc kế hoạch này
export const zPlanOdParam = z.object({ id: zId, od: zText(1, 50) })
export async function getPlanOd(req: Request, res: Response) {
  try {
    const got = await planOdSet(String(req.params.id))
    if (!got) return fail(res, 'Không tìm thấy kế hoạch', 404)
    if (!whAllowed(req, got.plan.warehouse_id)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    const od = String(req.params.od)
    // 05/10: đơn mang dấu tay không còn nằm trong kế hoạch — vẫn mở chi tiết được nếu dấu thuộc kho của kế hoạch (tab Không điều / Ngoài app)
    if (!got.ods.includes(od) && !(await markedAt(got.plan.warehouse_id, od))) return fail(res, 404, 'OD_NOT_IN_PLAN', `OD ${od} không thuộc kế hoạch này`)
    const { data: rows, error } = await db.from('erp_outbound_orders').select('*').eq('od_number', od).order('od_item').limit(500)
    if (error) throw error
    const codes = uniq((rows ?? []).map(r => r.material_code).filter((x): x is string => !!x))
    const mats = (await fetchAllByIdChunks(codes, c => db.from('Material').select('material_code, short_name, category, base_unit, entry_unit, units_per_carton').in('material_code', c).order('material_code'))) as { material_code: string; short_name: string | null; category: string | null; base_unit: string | null; entry_unit: string | null; units_per_carton: number | null }[]
    return ok(res, { od_number: od, lines: rows ?? [], materials: mats })
  } catch (e) { return failAny(res, e) }
}
