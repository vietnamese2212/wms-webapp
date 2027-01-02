import { freeSlotHint } from '../../services/freeSlotHint'
import { locationTakesCategory, locationCategoryError, LOCATION_CATEGORY_CODE } from '../../utils/locationCategory'
import { Request, Response, NextFunction } from 'express'
import { IN_SLOT_STATUSES } from '../../utils/slotOccupancy'
import { inventoryEntryStatus } from '../../utils/inventoryStatus'
import { groupHeadBlock, detachKidsOf } from '../../services/palletMove'
import { randomUUID } from 'crypto'
import { supabase } from '../../lib/supabase'
import { ok, fail, failAny, isMissingRpc } from '../../utils/response'
import { parseInboundQR, type ParsedQR } from '../../utils/qrParser'
import { getLabelFormat } from './systemSettingController'
import { emitInboundChanged } from '../../lib/events'
import { effectiveNoQr } from '../../lib/inventoryMode'
import { noQrPoolPolicy, nsxRequiredMessage } from '../../services/noQrPool'
import { inboundOverPlanMode, inboundOverPlanModes, overPlanCap, overPlanError, overPlanMessage, receivedOfOrder } from '../../services/inboundOverPlan'
import { effCartonsPerPallet } from '../../utils/palletCalc'
import { fetchAllRowsParallel, fetchAllByIdChunks, fetchUpTo, LIST_TOO_LARGE_MSG, rowCapForBytes, pgError, mapLimit, chunkForIn } from '../../utils/pagination'
import { categoryAllowed, CATEGORY_FORBIDDEN_MSG, scopeCategoriesOf } from '../../utils/categoryScope'
import { safeSearch, safeFilterValue } from '../../utils/search'
import { isNccGoodsCategory, categoryRequiresNcc } from '../../utils/warehouseTypeMeta'
import { hasEntry, qtyIntegerError, qtyLabel, qtyFromEntryBase, type MatUnits } from '../../utils/qtyUnits'
import { parseSheetByHeader, expandMergedCells, readWorkbookSafe, BAD_EXCEL_MSG, type FieldDef } from '../../utils/excelHeader'
import { isPreflight, buildPreflight } from '../../utils/uploadPreflight'
import { parseVnNumber } from '../../utils/vnNumber'
import { requireBaseQty } from '../../utils/qtySemantics'
import { parseListParam } from '../../utils/httpQuery'
import { getInboundEditWindowDays, getReceiptRatingCfg } from '../../utils/settings'
import { guardPutaway, guardPutawayBatch, type PutawayLocRow } from '../../services/putawayContext'
import { z, zText, zDay } from '../../middlewares/validate'
import { logEntryChanges } from '../../services/entryChangeLog'
import { putawayEnforces } from '../../utils/putaway'
import type { MaterialShelfInfo } from '../../utils/shelfLife'
import { resolveActorId, actorUuid } from '../../utils/actor'
import { hasPerm } from '../../middlewares/auth'
import { maxSeqFor } from '../../utils/codeSeq'
import { utcMs } from '../../utils/dates'
import { returnHead, returnHoldQaId, logReturnScan, resyncReturnScan, tripPalletShipped, tripPalletReturned, tripMaterialRoom, foreignPalletMsg, createReturnChild, failChild } from './inboundReturnController'

// Quyền duyệt cất khác quy tắc — kiểm TRONG controller vì route /scan gate bằng inbound.scan
// (người quét bình thường vẫn phải vào được), quyền này chỉ mở thêm cửa vượt rào.
const canPutawayOverride = (req: Request): boolean =>
  req.user?.is_superadmin === true ||
  (req.user?.module_permissions ?? {})['inbound']?.includes('putaway_override') === true

// BASE UNIT (đợt 2): tem/định mức đếm THÙNG VẬT LÝ → nhân hệ số ra base khi ghi tồn.
const qtyFactorOf = (m: MatUnits | null | undefined) => (hasEntry(m) ? Number(m!.units_per_carton) : 1)

// Cờ đơn vị: label_format ';' (semicolon) CHỈ nhận tem ';'; '_' (underscore) CHỈ nhận tem '_'
// (mỗi đơn vị 1 format cố định — quét nhầm tem đơn vị khác phải bị chặn).
async function qrFormatMismatch(parsed: ParsedQR): Promise<string | null> {
  const expected = (await getLabelFormat()) === 'semicolon' ? 'v2' : 'v1'
  if (parsed.format === expected) return null
  const name = (f: string) => (f === 'v2' ? 'chấm phẩy (;)' : 'gạch dưới (_)')
  return `Tem định dạng ${name(parsed.format)} không khớp đơn vị (đang dùng ${name(expected)}). Kiểm tra lại tem.`
}

// Kho QTY → ép no-QR hiệu lực cho phiếu (mutate material.no_qr_tracking theo inventory_mode của kho)
function applyInboundMode(
  order: { warehouse?: { inventory_mode?: string | null } | null; material?: { no_qr_tracking?: boolean | null } | null } | null | undefined,
): void {
  if (order?.material) order.material.no_qr_tracking = effectiveNoQr(order.material.no_qr_tracking, order.warehouse?.inventory_mode)
}

// Phạm vi kho của user: null = NATIONAL (toàn bộ); mảng = chỉ các kho được gán
function scopeWhIds(req: Request): string[] | null {
  return req.user?.warehouse_scope === 'NATIONAL' ? null : (req.user?.warehouse_ids ?? [])
}
// Gác CREATE: kho đích phải nằm trong phạm vi user (NATIONAL bỏ qua). Trả false + đã gửi 403 nếu chặn.
function guardWhCreate(req: Request, res: Response, warehouseId: string | null | undefined): boolean {
  const scope = scopeWhIds(req)
  if (scope === null) return true
  if (!warehouseId || !scope.includes(warehouseId)) {
    fail(res, 403, 'FORBIDDEN', 'Ngoài phạm vi kho được giao — không thể thao tác phiếu nhập của kho này')
    return false
  }
  return true
}
/** Phạm vi của MỘT phiếu nhập: kho được giao + loại kho được giao — một luật cho mọi cửa theo id phiếu (guardInboundScope, quét,
 *  quét thử). Trước 16/12 các cửa ghi chỉ kiểm kho, không kiểm loại kho (chỉ màn chi tiết kiểm) ⇒ người chỉ được giao FG01 vẫn sửa /
 *  quét / huỷ được phiếu RM01 qua API; quét thử còn không kiểm gì (rà Gemini 10/12, Nhập kho). Trả câu lỗi hoặc null. */
function inboundScopeError(req: Request, o: { warehouse_id?: string | null; warehouse_type?: string | null } | null): string | null {
  const scope = scopeWhIds(req)
  if (scope !== null && (!o?.warehouse_id || !scope.includes(o.warehouse_id))) return 'Ngoài phạm vi kho được giao — không thể thao tác phiếu nhập của kho này'
  if (o && !categoryAllowed(req, o.warehouse_type)) return CATEGORY_FORBIDDEN_MSG
  return null
}
// Gác theo id: phiếu nhập phải thuộc kho + loại kho trong phạm vi user. Trả false + đã gửi 403 nếu chặn.
/**
 * QUYỀN "Nhận chuyển kho" (tms_plan.confirm_receipt) CHỈ mở phiếu CHUYỂN KHO (22/12). Các route quét / hoàn thành / huỷ nhận quyền này để tab
 * Chuyển kho dùng chung API Nhập kho (docs/rules/rbac.md); trước đó không cửa nào soi loại phiếu ⇒ người chỉ có quyền đó hoàn thành, huỷ được
 * phiếu Nhập SX. `inboundActions` = các quyền Nhập kho đủ để làm việc này trên MỌI loại phiếu.
 */
export function receiptPermOnlyTransfer(...inboundActions: string[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (inboundActions.some(a => hasPerm(req, 'inbound', a))) return next()
    const { data, error } = await supabase.from('ProductionImport').select('source_type').eq('id', req.params.id).maybeSingle()
    if (error) return fail(res, error)
    if (!data) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy phiếu nhập')
    if (data.source_type !== 'TRANSFER') return fail(res, 403, 'FORBIDDEN', 'Quyền "Nhận chuyển kho" chỉ dùng cho phiếu chuyển kho — phiếu này cần quyền Nhập kho')
    return next()
  }
}

// ── Đầu vào tạo / sửa phiếu (22/12): bản cũ nhận kế hoạch âm, ngày 2099, ghi chú dài vô hạn. Trường khác giữ nguyên (looseObject).
const zPlanNum = (max: number, int: boolean) => z.preprocess(v => v === '' ? null : typeof v === 'string' ? Number(v) : v,
  (int ? z.number().int() : z.number()).min(0).max(max).nullish())
const zImportDate = z.preprocess(v => v === '' ? null : typeof v === 'string' ? v.slice(0, 10) : v,
  zDay.refine(d => d <= new Date(Date.now() + 366 * 86400_000).toISOString().slice(0, 10), 'ngày quá xa (hơn một năm)').nullish())
export const zOrderFields = z.looseObject({
  planned_pallets: zPlanNum(100_000, true).optional(), planned_cartons: zPlanNum(1e9, false).optional(),
  import_date: zImportDate.optional(), notes: z.string().max(500).nullish(),
})

async function guardInboundScope(req: Request, res: Response, id: string): Promise<boolean> {
  if (scopeWhIds(req) === null && scopeCategoriesOf(req) === null) return true
  const { data } = await supabase.from('ProductionImport').select('warehouse_id, warehouse_type').eq('id', id).maybeSingle()
  const err = inboundScopeError(req, data as { warehouse_id: string | null; warehouse_type: string | null } | null)
  if (err) { fail(res, 403, 'FORBIDDEN', err); return false }
  return true
}

// ─── Select strings ──────────────────────────────────────────

const ORDER_SELECT = `
  id, import_code, warehouse_id, location_id, material_id, planned_pallets, shift_id, status,
  imported_by, created_by, updated_by, import_date, notes, created_at, updated_at,
  source_type, gate_registration_id, tms_order_id, planned_cartons, warehouse_type, from_gdo_id, posm_entry_id, posm_cartons, location_history, ncc_id, transfer_production_date, return_id, receipt_group,
  inbound_return:inbound_return!return_id(id, return_code, gdo_id, group_code, ship_to_name, reason, qa_hold),
  warehouse:Warehouse(id, code, name, inventory_mode),
  ncc:TransportCompany!ncc_id(id, name),
  location:Location(id, location_code, sub_code, max_pallets),
  material:Material(id, material_code, short_name, material_description, cartons_per_pallet, cartons_per_pallet_mn, warehouse_pallet_overrides, supplier_shelf_life_overrides, category, no_qr_tracking, base_unit, entry_unit, units_per_carton),
  shift:ImportShift(id, code, name),
  gate_registration:gate_registrations!gate_registration_id(id, registration_number, date, license_plate, company_name_raw, driver_name, status, direction),
  tms_order:TmsOrder!tms_order_id(id, order_code, planned_boxes, planned_pallets),
  imported_by_emp:Employee!imported_by(id, name),
  created_by_emp:Employee!created_by(id, name),
  updated_by_emp:Employee!updated_by(id, name)
`.trim()

const ENTRY_SELECT = `
  id, pallet_code, location_id, material_id, manufacturer_id, cycle, machine_code,
  pallet_sequence_no, qa_status_id, batch, expiry_date,
  import_order_id, created_by, updated_by, stack_layer, cartons_imported, production_date,
  status, notes, import_date, update_date, created_at, updated_at,
  location:Location(id, location_code, sub_code),
  material:Material(id, material_code, short_name, base_unit, entry_unit, units_per_carton),
  manufacturer:Manufacturer(id, code, name),
  qa_status:QAStatus(id, code, name),
  created_by_emp:Employee!created_by(id, name),
  updated_by_emp:Employee!updated_by(id, name)
`.trim()

// ─── Helpers ─────────────────────────────────────────────────

// Trả về YYYY-MM-DD theo giờ Hà Nội (UTC+7)
function vnDate(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
}

function generateImportCode(whCode: string, ddmmyy: string, seq: number): string {
  return `${whCode}_N_${ddmmyy}_${String(seq).padStart(2, '0')}`
}

// BẢN LÔ — dùng cho LIST (nhiều phiếu cùng lúc). Bản lẻ bên dưới chỉ còn cho đường 1-phiếu.
// Trước 14/08 list gọi bản lẻ trong `Promise.all(...map())` ⇒ mỗi phiếu TRANSFER tốn ≥3 round-trip,
// trần list ~2.800 phiếu ⇒ hàng nghìn request qua pool PostgREST ~10 khe. Chính khối bulk ngay
// dưới đây (dòng "BULK thay N+1") đã dọn 2 query kia từ trước nhưng BỎ SÓT đường này.
// Giờ: 3 lượt query cho TẤT CẢ phiếu, bất kể bao nhiêu phiếu.
type GdoCartonsReq = { orderId: string; gdoId: string; materialId: string | null }
async function computeGdoTotalCartonsBulk(reqs: GdoCartonsReq[]): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>()
  if (!reqs.length) return out

  const gdoIds = [...new Set(reqs.map(r => r.gdoId))]
  const dos = await fetchAllByIdChunks(gdoIds, chunk =>
    supabase.from('OutboundDelivery').select('id, gdo_id').in('gdo_id', chunk).order('id')) as { id: string; gdo_id: string }[]
  const doIdsByGdo = new Map<string, string[]>()
  for (const d of dos) {
    const arr = doIdsByGdo.get(d.gdo_id) ?? []
    arr.push(d.id); doIdsByGdo.set(d.gdo_id, arr)
  }

  const allDoIds = dos.map(d => d.id)
  const items = allDoIds.length
    ? await fetchAllByIdChunks(allDoIds, chunk =>
        supabase.from('OutboundItem').select('id, do_id, material_id').in('do_id', chunk).order('id')) as { id: string; do_id: string; material_id: string | null }[]
    : []
  const itemsByDo = new Map<string, { id: string; material_id: string | null }[]>()
  for (const i of items) {
    const arr = itemsByDo.get(i.do_id) ?? []
    arr.push({ id: i.id, material_id: i.material_id }); itemsByDo.set(i.do_id, arr)
  }

  const allItemIds = items.map(i => i.id)
  const scans = allItemIds.length
    ? await fetchAllByIdChunks(allItemIds, chunk =>
        supabase.from('OutboundScanEntry').select('item_id, cartons_scanned').in('item_id', chunk).order('id')) as { item_id: string; cartons_scanned: number | null }[]
    : []
  const scannedByItem = new Map<string, number>()
  for (const s of scans) scannedByItem.set(s.item_id, (scannedByItem.get(s.item_id) ?? 0) + (Number(s.cartons_scanned) || 0))

  for (const r of reqs) {
    const doIds = doIdsByGdo.get(r.gdoId) ?? []
    if (!doIds.length) { out.set(r.orderId, null); continue }
    const its = doIds.flatMap(id => itemsByDo.get(id) ?? [])
      .filter(i => !r.materialId || i.material_id === r.materialId)
    if (!its.length) { out.set(r.orderId, null); continue }
    out.set(r.orderId, its.reduce((sum, i) => sum + (scannedByItem.get(i.id) ?? 0), 0))
  }
  return out
}

async function computeGdoTotalCartons(gdoId: string, materialId: string | null): Promise<number | null> {
  // Tổng dùng làm planned_cartons hiển thị — phải ĐỦ MỌI dòng (chuyến >1000 item/scan: cap-1000 cắt âm thầm → tổng thiếu)
  const dos = await fetchAllRowsParallel(() => supabase.from('OutboundDelivery').select('id').eq('gdo_id', gdoId).order('id'))
  const doIds = dos.map((d: any) => d.id as string)
  if (!doIds.length) return null

  const items = await fetchAllByIdChunks(doIds, chunk => {
    let q = supabase.from('OutboundItem').select('id').in('do_id', chunk)
    if (materialId) q = q.eq('material_id', materialId)
    return q.order('id')
  })
  const itemIds = items.map((i: any) => i.id as string)
  if (!itemIds.length) return null

  const scans = await fetchAllByIdChunks(itemIds, chunk =>
    supabase.from('OutboundScanEntry').select('cartons_scanned').in('item_id', chunk).order('id'))
  return scans.reduce((sum: number, s: any) => sum + (Number(s.cartons_scanned) || 0), 0)
}

// Tính thống kê 1 phiếu từ dữ liệu ĐÃ FETCH SẴN (bulk) — tách khỏi query để listOrders gọi 1 lần cho
// TẤT CẢ phiếu (bulk-fetch) thay vì N+1 (mỗi phiếu 2-3 query). Logic GIỮ NGUYÊN như attachCount cũ.
// entries = pallet của phiếu; slotCount = số pallet active layer-1 tại location của phiếu (đếm sẵn);
// gdoCartons = tổng thùng GDO (chỉ transfer thiếu planned_cartons), null nếu không áp dụng.
type OrderEntry = {
  import_order_id: string
  pallet_code: string | null
  cartons_imported: number
  cycle: string | null
  machine_code: string | null
  location: { location_code: string; sub_code: string } | null
}
export function computeOrderStats(
  order: Record<string, unknown>, entries: OrderEntry[], slotCount: number, gdoCartons: number | null,
): Record<string, unknown> {
  const cycles        = [...new Set(entries.map(e => e.cycle).filter((c): c is string => !!c))]
  const machine_codes = [...new Set(entries.map(e => e.machine_code).filter((m): m is string => !!m))]

  // Tính đúng số pallet và thùng cho shared POSM/Loscam pallet
  const posmEntryId  = (order as any).posm_entry_id as string | null
  const posmCartons  = (order as any).posm_cartons  as number | null
  const materialCode = (order as any).material?.material_code as string | null

  // Aggregate theo location thực tế của từng pallet entry (không phụ thuộc vào order.location_id).
  // Pallet no-QR / POSM DÙNG CHUNG mà phiếu này tạo: chỉ tính PHẦN CỦA PHIẾU (posm_cartons), không cả pool — cùng luật ô tổng bên dưới
  // và hàm SQL inbound_orders_summary (bản cũ cộng thô cả pool ⇒ bảng vị trí lệch ô tổng, rà Gemini 10/12).
  const isSharedPool = (e: OrderEntry) => !!posmEntryId && posmCartons != null && !!materialCode && e.pallet_code === materialCode
  const locMap = new Map<string, { pallets: number; cartons: number }>()
  for (const e of entries) {
    const loc = e.location ? `${e.location.location_code}-${e.location.sub_code}` : '(chưa xác định)'
    const cur = locMap.get(loc) ?? { pallets: 0, cartons: 0 }
    cur.pallets++
    cur.cartons += isSharedPool(e) ? Number(posmCartons) : (e.cartons_imported || 0)
    locMap.set(loc, cur)
  }
  const entries_by_location = [...locMap.entries()].map(([loc, v]) => ({ loc, ...v }))
  let count        = entries.length
  let total_cartons = entries.reduce((sum, e) => sum + (e.cartons_imported || 0), 0)

  if (posmEntryId && posmCartons != null) {
    const sharedInMyEntries = materialCode ? entries.find(e => e.pallet_code === materialCode) : null
    if (sharedInMyEntries) {
      // Phiếu này TẠO shared entry → thay thế tổng cộng dồn bằng đóng góp thực của phiếu
      total_cartons = total_cartons - (sharedInMyEntries.cartons_imported || 0) + posmCartons
    } else if (posmCartons > 0) {
      // Phiếu này CỘNG VÀO shared entry có sẵn → thêm đóng góp vào tổng
      total_cartons += posmCartons
      count += 1
    }
  }

  return {
    ...order,
    planned_cartons: order.planned_cartons != null ? order.planned_cartons : (gdoCartons ?? null),
    _count: { inventory_entries: count },
    total_cartons,
    cycles,
    machine_codes,
    location_used_slots: slotCount,
    entries_by_location,
  }
}

// Bản 1-PHIẾU (getOrder / complete / uncomplete / cancel…): fetch dữ liệu cho 1 phiếu rồi computeOrderStats.
// (listOrders KHÔNG dùng hàm này — nó bulk-fetch cho tất cả phiếu để tránh N+1.)
async function attachCount(raw: unknown): Promise<Record<string, unknown>> {
  const order = raw as Record<string, unknown>
  const locationId = order.location_id as string | null
  const fromGdoId = order.from_gdo_id as string | null
  const isTransfer = order.source_type === 'TRANSFER'
  // Phiếu nhập > 1.000 pallet: đọc đủ (bản cũ một truy vấn ⇒ PostgREST cắt âm thầm ở 1.000, số pallet / tổng thùng sai — rà Gemini 10/12)
  const [entriesRes, slotsRes, gdoCartons] = await Promise.all([
    fetchAllRowsParallel(() => supabase.from('InventoryEntry')
      .select('id, import_order_id, pallet_code, cartons_imported, cycle, machine_code, location:Location(location_code, sub_code)')
      .eq('import_order_id', order.id as string).order('id')).then(data => ({ data })),
    locationId
      ? supabase.from('InventoryEntry').select('*', { count: 'exact', head: true })
          .eq('location_id', locationId).in('status', IN_SLOT_STATUSES).eq('stack_layer', 1).gt('cartons_remaining', 0)   // một luật chiếm ô (ST-03)
      : Promise.resolve({ count: 0 } as { count: number | null }),
    isTransfer && fromGdoId && order.planned_cartons == null
      ? computeGdoTotalCartons(fromGdoId, order.material_id as string | null)
      : Promise.resolve(null),
  ])
  return computeOrderStats(order, (entriesRes.data ?? []) as unknown as OrderEntry[], slotsRes.count ?? 0, gdoCartons)
}

// ─── List inbound orders ─────────────────────────────────────

// Ngữ cảnh lọc CHUNG cho list (2 mode) + summary + facets — parse 1 chỗ để 3 endpoint
// không lệch nhau (pager, SummaryBand, option filter cùng 1 bộ lọc).
type InboundListCtx = {
  emptyScope: boolean            // scope kho ∩ filter = ∅ → trả rỗng luôn
  whIds: string[] | null         // kho hiệu lực (scope ∩ ?warehouse_id); null = không giới hạn
  scopeCategories: string[]
  material_category: string | null
  status: string | null
  from: string | null
  to: string | null
  nextDay: string | null
  search: string | null
  searchFilters: string | null   // chuỗi .or() cho mode cũ (PostgREST)
  searchMatIds: string[]         // mã hàng khớp term (cho RPC)
  searchOrderIds: string[]       // phiếu chứa tem pallet khớp term (cho RPC)
  tooBroad: string | null        // search quá chung → 400 (không cắt âm thầm)
  materialIds: string[]          // các filter trước đây lọc CLIENT — nay xuống SQL (mode phân trang)
  cycles: string[]
  machines: string[]
  shiftIds: string[]
  sourceTypes: string[]
  importer: string | null
}

async function getListCtx(req: Request): Promise<InboundListCtx> {
  const q = req.query as Record<string, string>
  const { warehouse_id, status, material_category, search, date, date_from, date_to } = q
  const csv = (s?: string) => parseListParam(s) ?? []

  // Enforce user's warehouse scope from JWT
  const scopeWarehouses = req.user?.warehouse_scope !== 'NATIONAL'
    ? (req.user?.warehouse_ids ?? [])
    : []
  let whIds: string[] | null = null
  let emptyScope = false
  if (scopeWarehouses.length > 0) {
    const effective = warehouse_id
      ? scopeWarehouses.filter(id => id === warehouse_id)
      : scopeWarehouses
    if (effective.length === 0) emptyScope = true
    whIds = effective
  } else if (warehouse_id) {
    whIds = [warehouse_id]
  }

  // Lọc theo warehouse_type lưu trực tiếp trên order
  // NATIONAL scope: không giới hạn category, chỉ lọc theo query param nếu có
  // Cùng luật với mọi cửa khác (scopeCategoriesOf). Lọc ?material_category NGOÀI phạm vi ⇒ rỗng: bản cũ có tham số này thì SQL bỏ qua
  // phạm vi loại kho (`p_category IS NOT NULL OR …`) ⇒ người chỉ được giao FG01 gửi ?material_category=RM01 là xem được phiếu RM01.
  const scopeCategories = scopeCategoriesOf(req) ?? []
  if (material_category && scopeCategories.length > 0 && !scopeCategories.includes(material_category)) emptyScope = true

  // Date range – support legacy ?date= và ?date_from=/?date_to=. Chuẩn hoá về YYYY-MM-DD
  // (slice 10) để robust khi client lỡ gửi kèm time (vd "2026-06-18T00:00:00") → tránh nextDay
  // parse ra Invalid Date làm .toISOString() ném 500.
  const from = (date_from || date || '').slice(0, 10) || null
  const to   = (date_to   || date || '').slice(0, 10) || null
  let nextDay: string | null = null
  if (to) {
    const [y, m, d] = to.split('-').map(Number)
    if (!isNaN(y) && !isNaN(m) && !isNaN(d)) {
      nextDay = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10)
    }
  }

  // Search → resolve material ids ONCE (trước khi phân trang)
  let searchFilters: string | null = null
  let searchMatIds: string[] = []
  let searchOrderIds: string[] = []
  let tooBroad: string | null = null
  if (search) {
    // Khớp quá SEARCH_CAP là tập đã bị CẮT TUỲ Ý (không ORDER BY) ⇒ báo từ khoá quá chung. Bản cũ lấy 500 mã bất kỳ rồi thu hẹp về mã có
    // phiếu, còn < 300 nên coi là đủ: gõ "-" chỉ ra khoảng hai phần ba số phiếu mà không báo gì (rà Gemini 10/12).
    const SEARCH_CAP = 500
    const [matRes, palletRes, rcptRes] = await Promise.all([
      supabase.from('Material').select('id')
        .or(`material_code.ilike.%${safeSearch(search)}%,short_name.ilike.%${safeSearch(search)}%`).limit(SEARCH_CAP + 1),
      // Tem pallet: quét/gõ mã tem (hoặc 1 đoạn) → ra phiếu nhập chứa pallet đó
      supabase.from('InventoryEntry').select('import_order_id')
        .ilike('pallet_code', `%${search}%`).not('import_order_id', 'is', null).limit(SEARCH_CAP + 1),
      // Phiếu chung (26/11): số phiếu app sinh hoặc Số chứng từ (số trên giấy) → mọi dòng mã của phiếu
      supabase.from('inbound_receipts').select('id')
        .or(`receipt_code.ilike.%${safeSearch(search)}%,doc_no.ilike.%${safeSearch(search)}%`).limit(20),
    ])
    const overCap = (matRes.data ?? []).length > SEARCH_CAP
    let matIds = (matRes.data ?? []).map((m: { id: string }) => m.id)
    const rcptIds = ((rcptRes.data ?? []) as { id: string }[]).map(r => r.id)
    const rcptLines = rcptIds.length
      ? ((await supabase.from('ProductionImport').select('id').in('receipt_group', rcptIds).limit(SEARCH_CAP + 1)).data ?? []) as { id: string }[]
      : []
    let palletRows = (palletRes.data ?? []) as { import_order_id: string | null }[]
    const collectOrderIds = () => [...new Set([
      ...palletRows.map(p => p.import_order_id).filter((v): v is string => !!v),
      ...rcptLines.map(r => r.id),
    ])]
    // Term ngắn/phổ biến ("51", "-", "_") khớp hàng trăm mã → `material_id.in.(…)` phình >13KB
    // → PostgREST từ chối → 500 trắng trang (đo 26/07). Thu hẹp về mã CÓ phiếu nhập (RPC DISTINCT,
    // migration 20260726_omni_search_narrow.sql); vẫn quá nhiều → báo 400 rõ, KHÔNG cắt âm thầm.
    if (matIds.length > 60) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: nar, error: narErr } = await (supabase.rpc('omni_narrow_import_material_ids', { p_ids: matIds }) as any)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if (!narErr) matIds = ((nar ?? []) as any[]).map(r => String(r.id))
    }
    // Gõ ĐÚNG mã một mặt hàng bán chạy: mã nằm trong tem nên hơn 500 pallet khớp, nhưng phiếu của chúng đã được phủ bởi bộ lọc theo mã
    // hàng ⇒ chỉ cần tìm pallet NGOÀI các mã đó. Vẫn quá nhiều mới là từ khoá chung (Gemini kiểm lại 16/12, R1-03: chặn oan).
    if (palletRows.length > SEARCH_CAP && !overCap && matIds.length > 0 && matIds.length <= 300) {
      const { data: rest, error: restErr } = await supabase.from('InventoryEntry').select('import_order_id')
        .ilike('pallet_code', `%${search}%`).not('import_order_id', 'is', null).not('material_id', 'in', `(${matIds.join(',')})`).limit(SEARCH_CAP + 1)
      if (restErr) throw pgError(restErr)
      palletRows = (rest ?? []) as { import_order_id: string | null }[]
    }
    const orderIds = collectOrderIds()
    if (overCap || palletRows.length > SEARCH_CAP || rcptLines.length > SEARCH_CAP) {
      tooBroad = `Từ khóa "${search}" quá chung (khớp trên ${SEARCH_CAP} mã hàng hoặc pallet). Gõ thêm ký tự để thu hẹp.`
    } else if (matIds.length + orderIds.length > 300) {
      tooBroad = `Từ khóa "${search}" quá chung (khớp ${matIds.length} mã hàng · ${orderIds.length} pallet). Gõ thêm ký tự để thu hẹp.`
    } else {
      const filters = [`import_code.ilike.%${safeSearch(search)}%`]
      if (matIds.length > 0)   filters.push(`material_id.in.(${matIds.join(',')})`)
      if (orderIds.length > 0) filters.push(`id.in.(${orderIds.join(',')})`)
      searchFilters = filters.join(',')
      searchMatIds = matIds
      searchOrderIds = orderIds
    }
  }

  return {
    emptyScope, whIds, scopeCategories,
    material_category: material_category || null, status: status || null,
    from, to, nextDay,
    search: search || null, searchFilters, searchMatIds, searchOrderIds, tooBroad,
    materialIds: csv(q.material_ids), cycles: csv(q.cycles), machines: csv(q.machines),
    shiftIds: csv(q.shift_ids), sourceTypes: csv(q.source_types), importer: q.importer || null,
  }
}

// Tham số cho RPC inbound_orders_page / inbound_orders_summary (PHẢI khớp chữ ký migration
// 20260727_inbound_orders_paged_rpc.sql). Filter Người nhập: resolve tên → Employee.id ở đây
// ([] = có gõ tên nhưng không khớp ai → RPC trả 0 dòng, đúng ngữ nghĩa).
async function inboundRpcFilterParams(ctx: InboundListCtx): Promise<Record<string, unknown>> {
  let importerIds: string[] | null = null
  if (ctx.importer) {
    const { data: emps, error: empErr } = await supabase.from('Employee')
      .select('id').ilike('name', `%${safeSearch(ctx.importer)}%`).limit(100)
    if (empErr) throw pgError(empErr)
    importerIds = ((emps ?? []) as { id: string }[]).map(e => e.id)
  }
  return {
    p_warehouse_ids:    ctx.whIds,
    p_scope_categories: ctx.scopeCategories.length ? ctx.scopeCategories : null,
    p_category:         ctx.material_category,
    p_status:           ctx.status,
    p_date_from:        ctx.from,
    p_date_to:          ctx.to,
    p_material_ids:     ctx.materialIds.length ? ctx.materialIds : null,
    p_cycles:           ctx.cycles.length ? ctx.cycles : null,
    p_machines:         ctx.machines.length ? ctx.machines : null,
    p_shift_ids:        ctx.shiftIds.length ? ctx.shiftIds : null,
    p_source_types:     ctx.sourceTypes.length ? ctx.sourceTypes : null,
    p_importer_ids:     importerIds,
    p_search:           ctx.search,
    p_search_mat_ids:   ctx.search ? ctx.searchMatIds : null,
    p_search_order_ids: ctx.search ? ctx.searchOrderIds : null,
  }
}

export async function listOrders(req: Request, res: Response) {
  try {
    const { status, material_id, material_category, shift_id, from_gdo_id, gate_registration_id, receipt_group, page, limit } = req.query as Record<string, string>
    const ctx = await getListCtx(req)
    if (ctx.tooBroad) return fail(res, ctx.tooBroad, 400)

    // ── MODE PHÂN TRANG (?page=) — RPC chọn trang id + đếm tổng dưới DB, chỉ enrich 1 trang.
    // User xem CẢ THÁNG+ (~500 phiếu/ngày) nên không thể trả toàn bộ như mode cũ. ──
    if (page) {
      const pageNum  = Math.max(1, parseInt(page) || 1)
      const limitNum = Math.min(1000, Math.max(1, parseInt(limit) || 500))
      if (ctx.emptyScope) { ok(res, { items: [], total: 0, page: pageNum, limit: limitNum }); return }
      const rpcParams = await inboundRpcFilterParams(ctx)
      const { data: pg, error: pgErr } = await supabase.rpc('inbound_orders_page', {
        p_offset: (pageNum - 1) * limitNum, p_limit: limitNum, ...rpcParams,
      })
      if (pgErr) throw pgError(pgErr)
      const ids   = ((pg as { ids?: string[] } | null)?.ids ?? [])
      const total = Number((pg as { total?: number } | null)?.total ?? 0)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let rows: any[] = []
      if (ids.length) {
        rows = await fetchAllByIdChunks(ids, chunk =>
          supabase.from('ProductionImport').select(ORDER_SELECT).in('id', chunk).order('id'))
        // `.in()` không giữ thứ tự → sắp lại theo ids (RPC đã sắp ngày desc + nhóm chuyến)
        const pos = new Map(ids.map((v, i) => [v, i]))
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        rows.sort((a: any, b: any) => (pos.get(a.id) ?? 0) - (pos.get(b.id) ?? 0))
      }
      // total_pages do SQL tính (phiếu chung nằm trọn một trang nên số trang có thể ít hơn total / limit)
      ok(res, { items: await enrichOrders(rows), total, total_pages: (pg as { total_pages?: number } | null)?.total_pages ?? null, page: pageNum, limit: limitNum })
      return
    }

    // ── MODE CŨ (trả MẢNG — giữ back-compat cho consumer khác: dialog phiếu gần đây,
    // InboundDetail, bundle cũ đang mở). Có trần cứng chống kéo vô hạn. ──
    if (ctx.emptyScope) { ok(res, []); return }

    // Rebuild query mỗi trang (PostgREST builder dùng 1 lần) — phân trang để vượt cap ~1000 dòng/response.
    const buildQuery = () => {
      let q = supabase.from('ProductionImport').select(ORDER_SELECT)
        .order('import_date', { ascending: false })
        .order('created_at',  { ascending: false })
      if (ctx.whIds) {
        q = ctx.whIds.length === 1
          ? q.eq('warehouse_id', ctx.whIds[0])
          : q.in('warehouse_id', ctx.whIds)
      }
      if (status)      q = q.eq('status', status)
      else             q = q.neq('status', 'CANCELLED')
      if (material_id) q = q.eq('material_id', material_id)
      if (shift_id)    q = q.eq('shift_id', shift_id)
      if (from_gdo_id) q = q.eq('from_gdo_id', from_gdo_id)
      if (gate_registration_id) q = q.eq('gate_registration_id', gate_registration_id)
      if (receipt_group) q = q.eq('receipt_group', receipt_group)   // trọn một nhóm 'Nhập nhiều mã' (Sửa nhóm · quét cả nhóm)
      if (material_category) { const mc = String(material_category).replace(/[",()]/g, ''); q = q.or(`warehouse_type.eq."${mc}",source_type.eq.TRANSFER`) }
      if (ctx.from)    q = q.gte('import_date', ctx.from)
      if (ctx.nextDay) q = q.lt('import_date', ctx.nextDay)
      if (ctx.searchFilters) q = q.or(ctx.searchFilters)
      return q
    }

    // Trần theo BYTE, không theo dòng (chiến dịch 10/08 — cùng lớp với listGDOs: dòng phiếu nhập
    // đo thật ≈ 1.550 B ⇒ trần dòng cũ 10.000 tương đương ~15MB vượt xa trần Vercel 4,5MB).
    // Vượt → BÁO RÕ để user thu hẹp, KHÔNG cắt âm thầm (luật CLAUDE.md).
    const cap = rowCapForBytes(1600)
    const { rows, truncated } = await fetchUpTo(buildQuery, cap)
    if (truncated) return fail(res, 400, 'RANGE_TOO_WIDE', LIST_TOO_LARGE_MSG(cap))
    const data = rows

    // Post-filter: TRANSFER luôn hiển thị bất kể category scope của user
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let filtered: any[] = data ?? []
    if (ctx.scopeCategories.length > 0) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      filtered = filtered.filter((o: any) =>
        o.source_type === 'TRANSFER' || ctx.scopeCategories.includes(o.warehouse_type ?? '')
      )
    }

    ok(res, await enrichOrders(filtered))
  } catch (e) { console.error(e); failAny(res, e) }
}

// ── Enrich list phiếu (dùng chung mode cũ trả mảng + mode phân trang): applyInboundMode +
// bulk entries + đếm slot theo vị trí + GDO cartons + mã DO transfer. Logic GIỮ NGUYÊN. ──
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function enrichOrders(orders: any[]): Promise<any[]> {
  const filtered = orders
  filtered.forEach(applyInboundMode)  // kho QTY → ép no-QR hiệu lực

    // ── BULK thay N+1 (trước: mỗi phiếu 2-3 query → hàng trăm phiếu × trăm user = cạn connection) ──
    // 1 query entries cho TẤT CẢ phiếu (chunk id ≤100 tránh URL dài + phân trang né cap-1000) + 1 query
    // đếm slot theo location + computeGdoTotalCartons chỉ cho transfer thiếu planned_cartons (subset).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const orderIds = filtered.map((o: any) => o.id as string)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const locationIds = [...new Set(filtered.map((o: any) => o.location_id as string | null).filter(Boolean))] as string[]

    const entriesByOrder = new Map<string, OrderEntry[]>()
    const slotByLoc = new Map<string, number>()
    if (orderIds.length) {
      const CHUNK = 100
      const idChunks: string[][] = []
      for (let i = 0; i < orderIds.length; i += CHUNK) idChunks.push(orderIds.slice(i, i + CHUNK))
      const [entryGroups, slotRows] = await Promise.all([
        Promise.all(idChunks.map(slice => fetchAllRowsParallel(() => supabase.from('InventoryEntry')
          .select('import_order_id, pallet_code, cartons_imported, cycle, machine_code, location:Location(location_code, sub_code)')
          .in('import_order_id', slice).order('id'), 1000, 4))),
        // Chunk 300 vị trí/lô (fetchAllByIdChunks): kho lớn (Bàu Bàng 1.517 vị trí) nhét cả danh
        // sách vào `.in()` = URL 55KB → PostgREST 400/đứt kết nối (đo 27/07 — cùng bug filter Kho
        // trang Tồn kho). KHÔNG bỏ chunk dù thấy "kho mình ít vị trí".
        locationIds.length
          ? fetchAllByIdChunks(locationIds, lc => supabase.from('InventoryEntry')
              .select('location_id').in('location_id', lc).eq('stack_layer', 1)
              .in('status', ['IN_STOCK', 'PARTIAL']).gt('cartons_remaining', 0).order('id'))
          : Promise.resolve([] as unknown[]),
      ])
      for (const e of (entryGroups.flat() as OrderEntry[])) {
        const arr = entriesByOrder.get(e.import_order_id) ?? []
        arr.push(e); entriesByOrder.set(e.import_order_id, arr)
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const s of (slotRows as any[])) slotByLoc.set(s.location_id, (slotByLoc.get(s.location_id) ?? 0) + 1)
    }

    // GDO cartons cho transfer thiếu planned_cartons (subset) — chạy song song
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const transfersNeedGdo = filtered.filter((o: any) => o.source_type === 'TRANSFER' && o.from_gdo_id && o.planned_cartons == null)
    const gdoCartonsMap = await computeGdoTotalCartonsBulk(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      transfersNeedGdo.map((o: any) => ({
        orderId: o.id as string, gdoId: o.from_gdo_id as string, materialId: (o.material_id ?? null) as string | null,
      }))
    )

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const withCount = filtered.map((o: any) => computeOrderStats(
      o, entriesByOrder.get(o.id as string) ?? [], slotByLoc.get(o.location_id as string) ?? 0, gdoCartonsMap.get(o.id as string) ?? null))

    // Batch-fetch delivery codes for TRANSFER orders
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const transferGdoIds = [...new Set(filtered.filter((o: any) => o.source_type === 'TRANSFER' && o.from_gdo_id).map((o: any) => o.from_gdo_id as string))]
    const codesByGdo = new Map<string, string[]>()
    if (transferGdoIds.length > 0) {
      // Phân trang (cap ~1000/response) — khoảng ngày rộng nhiều chuyến transfer → DO dễ vượt 1000
      // + chia lô id (> ~300 chuyến chuyển kho trên một trang ⇒ URL quá dài ⇒ cả danh sách 500)
      const dos = await fetchAllByIdChunks(transferGdoIds, c => supabase.from('OutboundDelivery')
        .select('id, gdo_id, delivery_code').in('gdo_id', c).order('id'))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const d of (dos ?? []) as any[]) {
        if (!d.delivery_code) continue
        const arr = codesByGdo.get(d.gdo_id) ?? []
        arr.push(d.delivery_code)
        codesByGdo.set(d.gdo_id, arr)
      }
    }
    // Đầu phiếu chung (26/11): số phiếu + số chứng từ của các nhóm trên trang — một lượt đọc
    const receiptById = await receiptHeadsOf(withCount.map((o: { receipt_group?: string | null }) => o.receipt_group))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return withCount.map((o: any) => ({
      ...o,
      from_gdo_delivery_codes: o.from_gdo_id ? (codesByGdo.get(o.from_gdo_id) ?? []) : [],
      receipt: o.receipt_group ? (receiptById.get(o.receipt_group) ?? null) : null,
    }))
}

type ReceiptHead = { id: string; receipt_code: string; doc_no: string | null; source_type: string; warehouse_id: string; created_at: string }
/** Đầu phiếu chung theo danh sách receipt_group (bỏ trùng / rỗng) — chia lô 300 */
async function receiptHeadsOf(groups: (string | null | undefined)[]): Promise<Map<string, ReceiptHead>> {
  const ids = [...new Set(groups.filter((g): g is string => !!g))]
  if (!ids.length) return new Map()
  const rows = await fetchAllByIdChunks(ids, chunk => supabase.from('inbound_receipts').select('id, receipt_code, doc_no, source_type, warehouse_id, created_at').in('id', chunk))
  return new Map((rows as ReceiptHead[]).map(r => [r.id, r]))
}

// ─── Create inbound order ────────────────────────────────────

// ── Tổng SummaryBand + bảng "Vị trí hàng nhập" — SQL trên TOÀN BỘ kết quả lọc (không kéo
// dòng về Node). Cùng bộ lọc với mode phân trang của listOrders → số không lệch trang. ──
export async function listOrdersSummary(req: Request, res: Response) {
  try {
    const ctx = await getListCtx(req)
    if (ctx.tooBroad) return fail(res, ctx.tooBroad, 400)
    if (ctx.emptyScope) {
      ok(res, { total_orders: 0, sx: 0, ncc: 0, tf: 0, rt: 0, completed: 0, total_pallets: 0, total_cartons: 0, locations: [] })
      return
    }
    const { data, error } = await supabase.rpc('inbound_orders_summary', await inboundRpcFilterParams(ctx))
    if (error) throw pgError(error)
    ok(res, data)
  } catch (e) { console.error(e); failAny(res, e) }
}

// ── Option filter Material / Chu kỳ / Máy — DISTINCT dưới DB theo filter NỀN (kho/loại/ngày).
// Thay cho việc FE gom option từ toàn bộ dòng đã tải (mode cũ). ──
export async function listOrdersFacets(req: Request, res: Response) {
  try {
    const ctx = await getListCtx(req)
    if (ctx.emptyScope) { ok(res, { materials: [], cycles: [], machines: [] }); return }
    const { data, error } = await supabase.rpc('inbound_orders_facets', {
      p_warehouse_ids:    ctx.whIds,
      p_scope_categories: ctx.scopeCategories.length ? ctx.scopeCategories : null,
      p_category:         ctx.material_category,
      p_status:           ctx.status,
      p_date_from:        ctx.from,
      p_date_to:          ctx.to,
    })
    if (error) throw pgError(error)
    ok(res, data)
  } catch (e) { console.error(e); failAny(res, e) }
}

export async function createOrder(req: Request, res: Response) {
  try {
    if (!requireBaseQty(req, res)) return   // BASE UNIT: chặn payload bundle cũ (thùng thập phân)
    const {
      warehouse_id, material_id, location_id, planned_pallets, shift_id, import_date, notes, imported_by,
      source_type, gate_registration_id, tms_order_id, planned_cartons, warehouse_type, from_gdo_id, ncc_id,
    } = req.body
    if (!warehouse_id) return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu warehouse_id')
    if (!material_id)  return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu material_id')
    if (!guardWhCreate(req, res, warehouse_id)) return
    if (!categoryAllowed(req, warehouse_type)) return fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG)
    const resolvedSourceType = source_type === 'NCC' ? 'NCC' : source_type === 'TRANSFER' ? 'TRANSFER' : 'FACTORY'
    // Nhập NCC bắt buộc chọn NCC (để áp HSD ngoại lệ); SX/chuyển kho tùy chọn
    if (resolvedSourceType === 'NCC' && !ncc_id) return fail(res, 400, 'VALIDATION_ERROR', 'Nhập NCC phải chọn Nhà cung cấp')
    const resolvedNccId = ncc_id ?? null

    // Nhập SX = nơi nhập tay MỌI mã (kể cả no-QR: POSM/Loscam, nhập tồn đầu, dự phòng khi luồng khác sai).
    // Mã no-QR (hoặc kho QTY ép no-QR hiệu lực) → location_id tự = null, nhập số lượng thủ công ở trang chi tiết.
    const [{ data: matCheck }, { data: whMode }] = await Promise.all([
      supabase.from('Material').select('no_qr_tracking, base_unit, entry_unit, units_per_carton').eq('id', material_id).maybeSingle(),
      supabase.from('Warehouse').select('inventory_mode').eq('id', warehouse_id).maybeSingle(),
    ])
    // BASE UNIT: planned_cartons từ FE = SỐ BASE — mã có entry phải là số nguyên
    if (planned_cartons != null && planned_cartons !== '') {
      const ie = qtyIntegerError(Number(planned_cartons), matCheck as MatUnits | null)
      if (ie) return fail(res, 422, 'VALIDATION_ERROR', ie)
    }
    // Kho NONE = không theo dõi tồn (NPP/khách hàng, điểm đến xuất bán) → nhập kho vô nghĩa, chặn hẳn.
    if ((whMode as { inventory_mode?: string | null } | null)?.inventory_mode === 'NONE') {
      return fail(res, 400, 'VALIDATION_ERROR', 'Kho không theo dõi tồn (NONE) — không thể tạo phiếu nhập kho')
    }
    // Kho phụ nội bộ (kho chế biến) TẠO PHIẾU NHẬP TRỰC TIẾP ĐƯỢC như kho thường — user chốt 19/11 ("cứ cho nhập đi thôi,
    // không sao"; trước đó 10/07 → 19/11 chỉ nhận qua chuyển kho từ kho parent). Nhận chuyển kho từ parent vẫn chạy như cũ.
    const noQrEffective = effectiveNoQr(matCheck?.no_qr_tracking, (whMode as { inventory_mode?: string | null } | null)?.inventory_mode)
    const resolvedLocationId = noQrEffective ? null : (location_id ?? null)

    // Quy tắc cất hàng: phiếu tạo với vị trí sẵn cũng là một lần CHỌN CHỖ CẤT → gác luôn ở đây,
    // không thì tạo phiếu vào ô cấm rồi mới bị chặn lúc quét (công nhân đã đẩy hàng tới nơi).
    let putWarn: string | null = null
    if (resolvedLocationId) {
      const put = await guardPutaway({
        warehouseId: warehouse_id ?? null,
        locationId:  resolvedLocationId,
        incoming:    { material_id: material_id ?? '', ncc_id: req.body.ncc_id ?? null },
        overrideReason: req.body.putaway_override_reason,
        canOverride: canPutawayOverride(req),
      })
      if (put.error) return fail(res, put.error.code === 'FORBIDDEN' ? 403 : 422, put.error.code, put.error.message)
      putWarn = put.warning
    }

    const todayStr = vnDate()

    // Validate imported_by — skip if employee doesn't exist (e.g. mock/dev user IDs)
    let resolvedImportedBy: string | null = null
    if (imported_by) {
      const { data: emp } = await supabase.from('Employee').select('id').eq('id', imported_by).maybeSingle()
      resolvedImportedBy = emp?.id ?? null
    }

    // 1 lượt xe (gate) có thể có NHIỀU phiếu nhập (NCC nhiều mã cùng chuyến) — KHÔNG xóa phiếu anh em.
    // (Trước đây xóa phiếu rỗng cùng gate để ép "1 gate = 1 phiếu" → NCC nhiều mã tạo song song tự xóa lẫn nhau.)
    // Đồng thời lấy tms_order_id từ gate registration để link báo cáo.
    let resolvedTmsOrderId: string | null = tms_order_id ?? null
    if (gate_registration_id) {
      const { data: gateReg } = await supabase
        .from('gate_registrations')
        .select('tms_order_id, id')
        .eq('id', gate_registration_id)
        .maybeSingle()
      if (gateReg) {
        // Propagate tms_order_id từ gate registration nếu chưa có
        if (!resolvedTmsOrderId && gateReg.tms_order_id) {
          resolvedTmsOrderId = gateReg.tms_order_id
        }
      }
    }

    // Lấy warehouse code để tạo import_code theo format mới
    const [y, mo, d] = todayStr.split('-')
    const ddmmyy = `${d}${mo}${y.slice(2)}`
    const { data: whRow } = await supabase.from('Warehouse').select('code').eq('id', warehouse_id).maybeSingle()
    const whCode = whRow?.code ? String(whRow.code) : 'XX'
    const importPrefix = `${whCode}_N_${ddmmyy}_`

    // Retry khi 2 request song song → cùng import_code → 23505.
    // 12 lần (5 từng cạn khi ~10 người cùng tạo phiếu 1 kho — đo QA 10/07: 13/120 lỗi 409 oan).
    let order: unknown = null
    for (let attempt = 0; attempt < 12; attempt++) {
      const maxSeq = await maxSeqFor('ProductionImport', 'import_code', importPrefix)

      const import_code = generateImportCode(whCode, ddmmyy, maxSeq + 1)

      const { data, error } = await supabase
        .from('ProductionImport')
        .insert({
          id:                   randomUUID(),
          import_code,
          warehouse_id,
          material_id,
          location_id:          resolvedLocationId,
          planned_pallets:      planned_pallets ? Number(planned_pallets) : null,
          shift_id:             shift_id ?? null,
          import_date:          import_date ? import_date.slice(0, 10) : todayStr,
          notes:                notes ?? null,
          imported_by:          resolvedImportedBy,
          created_by:           resolvedImportedBy,
          status:               'OPEN',
          source_type:          resolvedSourceType,
          warehouse_type:       warehouse_type ?? null,
          gate_registration_id: gate_registration_id ?? null,
          tms_order_id:         resolvedTmsOrderId,
          from_gdo_id:          from_gdo_id ?? null,
          planned_cartons:      planned_cartons ? Number(planned_cartons) : null,
          ncc_id:               resolvedNccId,
          created_at:           new Date().toISOString(),
          updated_at:           new Date().toISOString(),
        })
        .select(ORDER_SELECT)
        .single()

      if (!error) { order = data; break }
      if (error.code === '23505') {
        // Race cấp số: jitter phá thundering herd rồi đếm lại (retry trần → các request đua lại cùng seq)
        await new Promise(r => setTimeout(r, 15 + Math.floor(Math.random() * (40 + attempt * 25))))
        continue
      }
      if (error.code === '23503') return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy kho hoặc hàng hóa — kiểm tra warehouse_id, material_id, location_id, shift_id')
      throw error
    }

    if (!order) return fail(res, 409, 'DUPLICATE', 'Không thể tạo mã phiếu — thử lại')
    applyInboundMode(order as Parameters<typeof applyInboundMode>[0])

    emitInboundChanged()
    ok(res, {
      order: { ...(order as unknown as Record<string, unknown>), _count: { inventory_entries: 0 } },
      ...(putWarn ? { putaway_warning: putWarn } : {}),   // kho chỉ CẢNH BÁO: vẫn tạo nhưng nói ra
    })
  } catch (e) { console.error(e); failAny(res, e) }
}

// ─── NHẬP NHIỀU MÃ — một chứng từ, nhiều mã, nhiều NCC (26/11) ─────────────────
// User 26/11 (nhập nội bộ ở kho chế biến: 1 phiếu vài chục mã của nhiều NCC — Nhập SX từng mã một lâu, Nhập NCC bắt chọn từng NCC).
// Chốt: khai trước mã + số lượng (form hoặc UPLOAD Excel — upload chỉ TẠO nhóm mới); mỗi MÃ một phiếu FACTORY như Nhập SX (quét / lưu
// thủ công / hoàn thành dùng nguyên màn chi tiết), cùng `receipt_group`; vị trí MẶC ĐỊNH cho cả nhóm (màn quét đổi được từng tem);
// NCC tuỳ chọn cho cả nhóm — để trống thì đọc trên tem; dùng ở MỌI kho. Loại kho: form chọn một loại; upload lấy THEO TỪNG MÃ.
// Thao tác cả nhóm: huỷ (phiếu chưa có hàng) · hoàn thành (phiếu đã nhận) · Sửa nhóm đổi NCC / vị trí → mọi phiếu chưa quét.
// MỘT bộ kiểm (prepareGroup) cho form, upload (kiểm trước + ghi) — kiểm hết rồi mới ghi, ghi một lô.
export const zCreateGroup = z.object({
  warehouse_id:   zText(1, 64),
  warehouse_type: zText(1, 30),
  import_date:    zDay,
  shift_id:       zText(1, 64),
  location_id:    zText(1, 64).nullable().optional(),
  notes:          zText(0, 500).nullable().optional(),
  ncc_id:         zText(1, 64).nullable().optional(),
  receipt_group:  z.string().uuid().nullable().optional(),
  putaway_override_reason: zText(0, 300).nullable().optional(),
  doc_no:         zText(0, 60).nullable().optional(),              // Số chứng từ (số trên giấy / phiếu nội bộ) — tuỳ chọn
  source_type:    z.enum(['FACTORY', 'NCC']).optional(),           // NCC = tab Nhập NCC (phiếu chung theo lượt xe + NCC)
  gate_registration_id: z.string().uuid().nullable().optional(),   // cột uuid — sai định dạng phải là 400, không rơi xuống DB thành 500
  qty_semantics:  z.literal('base'),
  lines: z.array(z.object({
    material_id:     zText(1, 64),
    planned_cartons: z.number().positive().max(10_000_000),
  })).min(1).max(200),
})
const GROUP_SEQ_RETRIES = 8
const GROUP_MAX_LINES = 200

type GroupHead = {
  warehouse_id: string; warehouse_type: string | null   // null = loại kho theo TỪNG MÃ (upload)
  import_date: string; shift_id: string; location_id?: string | null; notes?: string | null; ncc_id?: string | null
  putaway_override_reason?: string | null
  doc_no?: string | null
  source_type?: 'FACTORY' | 'NCC'                        // mặc định FACTORY (Nhập nhiều mã)
  gate_registration_id?: string | null; tms_order_id?: string | null
}
type GroupLine = { material_id: string; planned_cartons: number; notes?: string | null }
type GroupMat = { id: string; material_code: string; category: string | null; no_qr_tracking: boolean | null; is_non_stock: boolean | null } & MatUnits
type GroupPrep = {
  fatal?: { status: number; code: string; message: string }
  errors: string[]
  wh?: { id: string; code: string | null; inventory_mode: string | null }
  matById: Map<string, GroupMat>
  isQrLine: (id: string) => boolean
  putWarn: string | null
}
const GROUP_MAT_COLS = 'id, material_code, category, no_qr_tracking, is_non_stock, base_unit, entry_unit, units_per_carton'

/** Vị trí mặc định của nhóm: có thật · đang hoạt động · đúng kho · hợp loại hàng của MỌI mã có tem (cùng luật cửa đổi vị trí phiếu). */
async function groupLocationError(locationId: string, warehouseId: string, cats: (string | null)[]): Promise<string | null> {
  const { data: loc } = await supabase.from('Location').select('id, location_code, is_active, categories, warehouse_id').eq('id', locationId).maybeSingle()
  if (!loc) return 'Không tìm thấy vị trí mặc định'
  const l = loc as { location_code: string; is_active: boolean; categories: string[] | null; warehouse_id: string | null }
  if (!l.is_active) return `Vị trí ${l.location_code} không hoạt động`
  if (l.warehouse_id !== warehouseId) return `Vị trí ${l.location_code} không thuộc kho của phiếu`
  const locCats = l.categories ?? []
  const bad = [...new Set(cats.filter((c): c is string => !!c && locCats.length > 0 && !locCats.includes(c)))]
  return bad.length ? `Vị trí ${l.location_code} thuộc loại "${locCats.join(', ')}" — không nhận hàng loại ${bad.join(', ')}. Chọn vị trí dùng chung hoặc đúng loại.` : null
}

async function prepareGroup(req: Request, h: GroupHead, lines: GroupLine[], receiptGroup: string | null): Promise<GroupPrep> {
  const empty: GroupPrep = { errors: [], matById: new Map(), isQrLine: () => false, putWarn: null }
  if (h.warehouse_type && !categoryAllowed(req, h.warehouse_type)) return { ...empty, fatal: { status: 403, code: 'FORBIDDEN', message: CATEGORY_FORBIDDEN_MSG } }
  const matIds = [...new Set(lines.map(l => l.material_id))]
  const [{ data: wh }, mats, exist] = await Promise.all([
    supabase.from('Warehouse').select('id, code, inventory_mode').eq('id', h.warehouse_id).maybeSingle(),
    fetchAllByIdChunks(matIds, chunk => supabase.from('Material').select(GROUP_MAT_COLS).in('id', chunk)),
    receiptGroup
      ? supabase.from('ProductionImport').select('id, material_id, warehouse_id, status').eq('receipt_group', receiptGroup).neq('status', 'CANCELLED')
      : Promise.resolve({ data: null }),
  ])
  if (!wh) return { ...empty, fatal: { status: 404, code: 'NOT_FOUND', message: 'Không tìm thấy kho' } }
  const w = wh as { id: string; code: string | null; inventory_mode: string | null }
  if (w.inventory_mode === 'NONE') return { ...empty, fatal: { status: 400, code: 'VALIDATION_ERROR', message: 'Kho không theo dõi tồn (NONE) — không thể tạo phiếu nhập kho' } }

  const matById = new Map((mats as GroupMat[]).map(m => [m.id, m]))
  const codeOf = (id: string) => matById.get(id)?.material_code ?? id
  const errs: string[] = []
  if (h.source_type === 'NCC' && !h.ncc_id) errs.push('Nhập NCC phải chọn Nhà cung cấp')
  const seen = new Set<string>(), dup = new Set<string>()
  for (const l of lines) { if (seen.has(l.material_id)) dup.add(codeOf(l.material_id)); seen.add(l.material_id) }
  if (dup.size) errs.push(`Mã hàng bị trùng: ${[...dup].join(', ')}`)
  if (lines.length > GROUP_MAX_LINES) errs.push(`Tối đa ${GROUP_MAX_LINES} mã một nhóm — đang có ${lines.length}, hãy tách chứng từ`)
  const missing = matIds.filter(id => !matById.has(id))
  if (missing.length) errs.push(`Không tìm thấy ${missing.length} mã hàng`)
  if (h.warehouse_type) {
    const wrongCat = matIds.filter(id => matById.has(id) && matById.get(id)!.category !== h.warehouse_type).map(codeOf)
    if (wrongCat.length) errs.push(`Mã không thuộc loại kho ${h.warehouse_type}: ${wrongCat.join(', ')}`)
  } else {
    // upload: loại kho THEO TỪNG MÃ — mã chưa khai loại kho / ngoài loại hàng được giao thì báo
    const noCat = matIds.filter(id => matById.has(id) && !matById.get(id)!.category).map(codeOf)
    if (noCat.length) errs.push(`Mã chưa khai loại kho (sửa ở Mã hàng): ${noCat.join(', ')}`)
    const outScope = matIds.filter(id => { const c = matById.get(id)?.category; return !!c && !categoryAllowed(req, c) }).map(codeOf)
    if (outScope.length) errs.push(`Mã ngoài loại hàng bạn được giao: ${outScope.join(', ')}`)
  }
  const nonStock = matIds.filter(id => matById.get(id)?.is_non_stock).map(codeOf)
  if (nonStock.length) errs.push(`Mã phi hàng hoá không nhập kho: ${nonStock.join(', ')}`)
  for (const l of lines) {
    const m = matById.get(l.material_id)
    const ie = m ? qtyIntegerError(l.planned_cartons, m) : null
    if (ie) errs.push(`${m!.material_code}: ${ie}`)
  }
  if (receiptGroup) {
    const ex = ((exist as { data: unknown }).data ?? []) as { material_id: string | null; warehouse_id: string | null }[]
    if (!ex.length) return { ...empty, fatal: { status: 404, code: 'NOT_FOUND', message: 'Không tìm thấy nhóm phiếu (đã huỷ hết?)' } }
    if (ex.some(o => o.warehouse_id !== h.warehouse_id)) return { ...empty, fatal: { status: 422, code: 'GROUP_WAREHOUSE', message: 'Nhóm phiếu thuộc kho khác' } }
    const had = new Set(ex.map(o => o.material_id))
    const again = matIds.filter(id => had.has(id)).map(codeOf)
    if (again.length) errs.push(`Đã có trong nhóm (sửa số lượng ở dòng sẵn có): ${again.join(', ')}`)
  }

  // Mã theo tem cần vị trí; mã không tem (hoặc kho QTY) nhập số lượng ở trang chi tiết — không vị trí (như Nhập SX)
  const isQrLine = (id: string) => !effectiveNoQr(matById.get(id)?.no_qr_tracking, w.inventory_mode)
  const qrIds = matIds.filter(id => matById.has(id) && isQrLine(id))
  let putWarn: string | null = null
  if (qrIds.length && !h.location_id && h.source_type !== 'NCC') {
    errs.push(`Chọn vị trí mặc định — ${qrIds.length} mã quản lý theo tem cần chỗ cất`)
  } else if (qrIds.length && h.location_id) {
    const locErr = await groupLocationError(h.location_id, h.warehouse_id, qrIds.map(id => h.warehouse_type ?? matById.get(id)?.category ?? null))
    if (locErr) errs.push(locErr)
    else if (!errs.length) {
      // Quy tắc cất hàng chấm CẢ LÔ mã vào vị trí mặc định trong một lần (ràng buộc trên tập như Chuyển vị trí hàng loạt)
      const put = await guardPutawayBatch({
        warehouseId: h.warehouse_id, locationId: h.location_id,
        entries: qrIds.map(id => ({ material_id: id, ncc_id: h.ncc_id ?? null, category: matById.get(id)?.category ?? null })),
        overrideReason: h.putaway_override_reason, canOverride: canPutawayOverride(req),
      })
      if (put.error) return { ...empty, fatal: { status: put.error.code === 'FORBIDDEN' ? 403 : 422, code: put.error.code, message: put.error.message } }
      putWarn = put.warning
    }
  }
  return { errors: errs, wh: w, matById, isQrLine, putWarn }
}

/** ĐẦU PHIẾU CHUNG (26/11): số <KHO>_PN_<ddmmyy>_<seq> cấp theo kho + ngày; đua cấp số ⇒ 23505 ⇒ đếm lại. null = hết lượt thử. */
async function createReceiptHeader(req: Request, id: string, whId: string, whCode: string, docNo: string | null, source: 'FACTORY' | 'NCC'): Promise<string | null> {
  const [y, mo, d] = vnDate().split('-')
  const prefix = `${whCode}_PN_${d}${mo}${y.slice(2)}_`
  for (let attempt = 0; attempt < GROUP_SEQ_RETRIES; attempt++) {
    const max = await maxSeqFor('inbound_receipts', 'receipt_code', prefix)
    const code = `${prefix}${String(max + 1).padStart(3, '0')}`
    const now = new Date().toISOString()
    const { error } = await supabase.from('inbound_receipts').insert({
      id, receipt_code: code, doc_no: docNo, warehouse_id: whId, source_type: source, created_by: actorUuid(req), created_at: now, updated_at: now,
    })
    if (!error) return code
    if (error.code === '23505') { await new Promise(r => setTimeout(r, 20 + Math.floor(Math.random() * (60 + attempt * 40)))); continue }
    throw error
  }
  return null
}

/** Ghi CẢ LÔ (một insert) — cấp số phiếu liền nhau; đua với người khác cùng kho cùng ngày ⇒ 23505 ⇒ đếm lại, thử lại (không ghi dở).
 *  `isNew` ⇒ tạo đầu phiếu chung trước (dòng trỏ FK về đầu phiếu); dòng không ghi được thì xoá lại đầu phiếu vừa tạo. */
async function insertGroup(req: Request, h: GroupHead, lines: GroupLine[], prep: GroupPrep, group: string, isNew: boolean): Promise<{ orders: unknown[]; receipt_code: string | null } | { fatal: { status: number; code: string; message: string } }> {
  const importedBy = actorUuid(req)   // người nhập = người đang đăng nhập (token phát từ Employee)
  const todayStr = vnDate()
  const [y, mo, d] = todayStr.split('-')
  const ddmmyy = `${d}${mo}${y.slice(2)}`
  const whCode = prep.wh?.code ? String(prep.wh.code) : 'XX'
  const importPrefix = `${whCode}_N_${ddmmyy}_`
  let receiptCode: string | null = null
  if (isNew) {
    receiptCode = await createReceiptHeader(req, group, h.warehouse_id, whCode, h.doc_no?.trim() || null, h.source_type ?? 'FACTORY')
    if (!receiptCode) return { fatal: { status: 409, code: 'DUPLICATE', message: 'Không cấp được số phiếu (nhiều người tạo cùng lúc) — bấm lại' } }
  }
  const dropHead = async () => { if (isNew) await supabase.from('inbound_receipts').delete().eq('id', group) }
  for (let attempt = 0; attempt < GROUP_SEQ_RETRIES; attempt++) {
    const maxSeq = await maxSeqFor('ProductionImport', 'import_code', importPrefix)
    const now = new Date().toISOString()
    const rows = lines.map((l, i) => ({
      id:              randomUUID(),
      import_code:     generateImportCode(whCode, ddmmyy, maxSeq + 1 + i),
      warehouse_id:    h.warehouse_id,
      material_id:     l.material_id,
      location_id:     prep.isQrLine(l.material_id) ? (h.location_id ?? null) : null,
      shift_id:        h.shift_id,
      import_date:     h.import_date,
      notes:           l.notes ?? h.notes ?? null,
      imported_by:     importedBy,
      created_by:      importedBy,
      status:          'OPEN',
      source_type:     h.source_type ?? 'FACTORY',
      warehouse_type:  h.warehouse_type ?? prep.matById.get(l.material_id)?.category ?? null,
      planned_cartons: l.planned_cartons,
      ncc_id:          h.ncc_id ?? null,
      gate_registration_id: h.gate_registration_id ?? null,
      tms_order_id:    h.tms_order_id ?? null,
      receipt_group:   group,
      created_at:      now,
      updated_at:      now,
    }))
    const { data, error } = await supabase.from('ProductionImport').insert(rows).select(ORDER_SELECT)
    if (!error) {
      for (const o of data ?? []) applyInboundMode(o as Parameters<typeof applyInboundMode>[0])
      return { orders: data ?? [], receipt_code: receiptCode }
    }
    if (error.code === '23505') { await new Promise(r => setTimeout(r, 20 + Math.floor(Math.random() * (60 + attempt * 40)))); continue }
    await dropHead()
    if (error.code === '23503') return { fatal: { status: 404, code: 'NOT_FOUND', message: 'Không tìm thấy kho, ca, vị trí, NCC hoặc lượt xe — tải lại trang rồi thử lại' } }
    throw error
  }
  await dropHead()
  return { fatal: { status: 409, code: 'DUPLICATE', message: 'Không cấp được số phiếu (nhiều người tạo cùng lúc) — bấm lại' } }
}

export async function createOrderGroup(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zCreateGroup>
    if (!guardWhCreate(req, res, b.warehouse_id)) return
    // Nhóm NCC (tab Nhập NCC) cũng là phiếu chung (26/11): lượt xe vào cổng ⇒ lệnh TMS của lượt (báo cáo KH vs thực nhận theo lệnh)
    let tmsId: string | null = null
    if (b.gate_registration_id) {
      const { data: gr, error: grErr } = await supabase.from('gate_registrations').select('id, tms_order_id').eq('id', b.gate_registration_id).maybeSingle()
      if (grErr) throw grErr
      if (!gr) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy lượt xe vào cổng')
      tmsId = (gr as { tms_order_id: string | null }).tms_order_id ?? null
    }
    const h: GroupHead = { warehouse_id: b.warehouse_id, warehouse_type: b.warehouse_type, import_date: b.import_date, shift_id: b.shift_id,
      location_id: b.location_id ?? null, notes: b.notes ?? null, ncc_id: b.ncc_id ?? null, putaway_override_reason: b.putaway_override_reason ?? null,
      doc_no: b.doc_no ?? null, source_type: b.source_type ?? 'FACTORY', gate_registration_id: b.gate_registration_id ?? null, tms_order_id: tmsId }
    const lines: GroupLine[] = b.lines.map(l => ({ material_id: l.material_id, planned_cartons: l.planned_cartons }))
    const prep = await prepareGroup(req, h, lines, b.receipt_group ?? null)
    if (prep.fatal) return fail(res, prep.fatal.status, prep.fatal.code, prep.fatal.message)
    if (prep.errors.length) {
      const locMissing = prep.errors.some(e => e.startsWith('Chọn vị trí mặc định'))
      return fail(res, 422, locMissing && prep.errors.length === 1 ? 'LOCATION_REQUIRED' : 'VALIDATION_ERROR', prep.errors.join(' · '))
    }
    const r = await insertGroup(req, h, lines, prep, b.receipt_group ?? randomUUID(), !b.receipt_group)
    if ('fatal' in r) return fail(res, r.fatal.status, r.fatal.code, r.fatal.message)
    emitInboundChanged()
    ok(res, { receipt_group: (r.orders[0] as { receipt_group?: string } | undefined)?.receipt_group ?? null, receipt_code: r.receipt_code, orders: r.orders, ...(prep.putWarn ? { putaway_warning: prep.putWarn } : {}) })
  } catch (e) { console.error(e); failAny(res, e) }
}

// ── UPLOAD Excel (26/11 — user: "tính năng upload để làm cho nhanh"; chốt CHỈ TẠO NHÓM MỚI, loại kho THEO TỪNG MÃ) ──
// Đầu phiếu (kho · vị trí mặc định · ngày · ca · NCC · ghi chú) chọn trên form tab "Nhập nhiều mã", gửi kèm file. File: Mã hàng * ·
// Số thùng · Số lẻ (ĐVT gốc) · Ghi chú. Đọc cột theo TÊN (sheet đầu); mã trùng trong file ⇒ cộng gộp + cảnh báo. Kiểm trước (?preflight=1)
// chạy CÙNG bộ kiểm với lần ghi; một lỗi là không ghi gì.
export const zGroupUploadQuery = z.object({ preflight: z.enum(['1']).optional() })
const zGroupUploadHead = z.object({
  warehouse_id: zText(1, 64), import_date: zDay, shift_id: zText(1, 64),
  location_id: zText(1, 64).optional(), notes: zText(0, 500).optional(), ncc_id: zText(1, 64).optional(),
  putaway_override_reason: zText(0, 300).optional(), doc_no: zText(0, 60).optional(),
})
const GROUP_UPLOAD_FIELDS: FieldDef[] = [
  { key: 'material_code', label: 'Mã hàng',          aliases: ['ma hang', 'ma', 'ma nvl', 'material', 'material code'], required: true },
  { key: 'cartons',       label: 'Số thùng',         aliases: ['so thung', 'thung'], kind: 'num' },
  { key: 'base',          label: 'Số lẻ (ĐVT gốc)', aliases: ['so le', 'so le dvt goc', 'so luong', 'so luong dvt goc', 'sl', 'le', 'hop', 'hop le', 'kg'], kind: 'num' },
  { key: 'note',          label: 'Ghi chú',          aliases: ['ghi chu', 'note'] },
]
export async function uploadOrderGroup(req: Request, res: Response) {
  try {
    if (!req.file) return fail(res, 400, 'VALIDATION_ERROR', 'Không có file upload')
    const hp = zGroupUploadHead.safeParse(req.body ?? {})
    if (!hp.success) return fail(res, 400, 'VALIDATION', `Thiếu thông tin đầu phiếu (${hp.error.issues[0]?.path.join('.') ?? '?'}) — chọn Kho, Ngày, Ca trên form rồi nạp lại`)
    const hb = hp.data
    if (!guardWhCreate(req, res, hb.warehouse_id)) return
    const wb = readWorkbookSafe(req.file.buffer)
    if (!wb) return fail(res, 400, 'VALIDATION_ERROR', BAD_EXCEL_MSG)
    const ws = wb.Sheets[wb.SheetNames[0]]
    expandMergedCells(ws)
    const { rows, missingRequired, rowNums, badCells } = parseSheetByHeader(ws, GROUP_UPLOAD_FIELDS)
    if (missingRequired.length) return fail(res, 400, 'VALIDATION_ERROR', `File thiếu cột bắt buộc: ${missingRequired.join(', ')} — tải file mẫu ở nút "Nạp Excel"`)
    const used = rows.map((r, i) => ({ r, row: rowNums[i], bad: badCells.get(i) })).filter(x => String(x.r.material_code ?? '').trim())
    if (!used.length) return fail(res, 400, 'VALIDATION_ERROR', 'Sheet đầu tiên không có dòng mã hàng nào')
    if (used.length > 1000) return fail(res, 400, 'VALIDATION_ERROR', `File có ${used.length.toLocaleString('vi-VN')} dòng — tối đa 1.000, hãy tách file`)

    const key = (v: unknown) => String(v ?? '').trim().toUpperCase()
    const codes = [...new Set(used.map(x => key(x.r.material_code)))]
    const matByCode = new Map<string, GroupMat>()
    for (let i = 0; i < codes.length; i += 300) {
      const { data, error } = await supabase.from('Material').select(GROUP_MAT_COLS).in('material_code', codes.slice(i, i + 300))
      if (error) throw error
      for (const m of (data ?? []) as GroupMat[]) matByCode.set(key(m.material_code), m)
    }
    const errors: string[] = [], warnings: string[] = []
    const byMat = new Map<string, { qty: number; notes: string[]; rows: number[] }>()
    for (const { r, row, bad } of used) {
      const code = key(r.material_code)
      if (bad) { errors.push(`Dòng ${row} — ${bad.join('; ')}`); continue }
      const m = matByCode.get(code)
      if (!m) { errors.push(`Dòng ${row}: mã "${String(r.material_code).trim()}" không có trong danh mục Mã hàng`); continue }
      const c = r.cartons === '' || r.cartons == null ? 0 : parseVnNumber(r.cartons)
      const bq = r.base === '' || r.base == null ? 0 : parseVnNumber(r.base)
      if (c == null || bq == null || c < 0 || bq < 0) { errors.push(`Dòng ${row}: số lượng của ${m.material_code} không hợp lệ`); continue }
      if (c > 0 && !hasEntry(m)) { errors.push(`Dòng ${row}: mã ${m.material_code} không khai quy cách thùng — ghi số lượng ở cột "Số lẻ (ĐVT gốc)"`); continue }
      const qty = qtyFromEntryBase(c, bq, m)
      if (!(qty > 0)) { errors.push(`Dòng ${row}: thiếu số lượng của ${m.material_code}`); continue }
      const cur = byMat.get(m.id) ?? { qty: 0, notes: [], rows: [] }
      cur.qty += qty; cur.rows.push(row)
      const note = String(r.note ?? '').trim()
      if (note) cur.notes.push(note)
      byMat.set(m.id, cur)
    }
    for (const [id, v] of byMat) if (v.rows.length > 1)
      warnings.push(`Mã ${[...matByCode.values()].find(m => m.id === id)?.material_code} có ${v.rows.length} dòng (dòng ${v.rows.join(', ')}) — đã cộng gộp thành một phiếu`)
    const lines: GroupLine[] = [...byMat].map(([material_id, v]) => ({ material_id, planned_cartons: Math.round(v.qty * 1000) / 1000, notes: v.notes.length ? v.notes.join(' · ').slice(0, 500) : null }))
    const h: GroupHead = { warehouse_id: hb.warehouse_id, warehouse_type: null, import_date: hb.import_date, shift_id: hb.shift_id,
      location_id: hb.location_id ?? null, notes: hb.notes ?? null, ncc_id: hb.ncc_id ?? null, putaway_override_reason: hb.putaway_override_reason ?? null,
      doc_no: hb.doc_no ?? null, source_type: 'FACTORY' }
    const prep = lines.length ? await prepareGroup(req, h, lines, null) : null
    if (prep?.fatal) return fail(res, prep.fatal.status, prep.fatal.code, prep.fatal.message)
    if (prep) errors.push(...prep.errors)
    const qrCount = prep ? lines.filter(l => prep.isQrLine(l.material_id)).length : 0
    const cats = prep ? [...new Set(lines.map(l => prep.matById.get(l.material_id)?.category).filter(Boolean))] : []

    if (isPreflight(req)) return ok(res, buildPreflight({
      unit: 'mã', total: lines.length, toInsert: lines.length, toUpdate: 0, errors, warnings, mode: 'all_or_nothing',
      extra: [
        { label: 'Mã có tem (cất vào vị trí mặc định)', value: qrCount },
        { label: 'Mã không tem (lưu thủ công ở phiếu)', value: lines.length - qrCount },
        { label: 'Loại kho', value: cats.join(', ') || '—' },
      ],
    }))
    if (errors.length) return ok(res, { inserted: 0, errors })
    if (!prep || !lines.length) return fail(res, 400, 'VALIDATION_ERROR', 'File không có mã nào dùng được')
    const r = await insertGroup(req, h, lines, prep, randomUUID(), true)
    if ('fatal' in r) return fail(res, r.fatal.status, r.fatal.code, r.fatal.message)
    emitInboundChanged()
    const first = r.orders[0] as { id?: string; receipt_group?: string } | undefined
    ok(res, { inserted: r.orders.length, errors: [], warnings, receipt_group: first?.receipt_group ?? null, receipt_code: r.receipt_code, first_order_id: first?.id ?? null,
      ...(prep.putWarn ? { putaway_warning: prep.putWarn } : {}) })
  } catch (e) { console.error(e); failAny(res, e) }
}

// ── THAO TÁC CẢ NHÓM (26/11 — user chốt: Huỷ cả nhóm · Hoàn thành cả nhóm · Sửa nhóm đổi NCC / vị trí → mọi phiếu chưa quét) ──
// Cùng điều kiện với cửa của TỪNG phiếu: huỷ chỉ phiếu chưa có hàng (cancelOrder); hoàn thành chỉ phiếu đã nhận hàng. `?preview=1`
// trả trước danh sách sẽ làm / giữ lại (hộp xác nhận liệt kê) — không ghi gì. Phiếu nhóm là FACTORY, không gắn lệnh TMS / chuyến nguồn
// nên không có bước nối của chuyển kho; phiếu nào lỡ mang các gắn đó thì giữ lại, làm ở trang phiếu.
export const zGroupParams = z.object({ group: z.string().uuid() })
export const zGroupActQuery = z.object({ preview: z.enum(['1']).optional() })
export const zGroupPatch = z.object({
  location_id: zText(1, 64).optional(), ncc_id: zText(1, 64).nullable().optional(),
  doc_no: zText(0, 60).nullable().optional(),
  putaway_override_reason: zText(0, 300).nullable().optional(),
  qty_semantics: z.literal('base').optional(),
}).refine(b => b.location_id !== undefined || b.ncc_id !== undefined || b.doc_no !== undefined, 'Cần location_id, ncc_id hoặc doc_no')

type GroupOrderRow = {
  id: string; import_code: string; status: string; source_type: string; warehouse_id: string; warehouse_type: string | null; material_id: string | null
  location_id: string | null; ncc_id: string | null; planned_cartons: number | null; posm_entry_id: string | null; posm_cartons: number | null
  tms_order_id: string | null; from_gdo_id: string | null; return_id: string | null
  material: { material_code: string; no_qr_tracking: boolean | null; category: string | null; base_unit: string | null; entry_unit: string | null; units_per_carton: number | null } | null
}
type GroupState = GroupOrderRow & { received: number; pallets: number }
/** Nạp trọn nhóm + số đã nhận của từng phiếu; gác phạm vi kho + loại hàng (thiếu quyền một loại trong nhóm ⇒ 403). null = đã trả lỗi. */
async function loadGroupState(req: Request, res: Response, group: string): Promise<{ whId: string; inventoryMode: string | null; orders: GroupState[] } | null> {
  const { data, error } = await supabase.from('ProductionImport')
    .select('id, import_code, status, source_type, warehouse_id, warehouse_type, material_id, location_id, ncc_id, planned_cartons, posm_entry_id, posm_cartons, tms_order_id, from_gdo_id, return_id, material:Material(material_code, no_qr_tracking, category, base_unit, entry_unit, units_per_carton)')
    .eq('receipt_group', group).neq('status', 'CANCELLED').order('import_code')
  if (error) throw error
  const rows = (data ?? []) as unknown as GroupOrderRow[]
  if (!rows.length) { fail(res, 404, 'NOT_FOUND', 'Không tìm thấy nhóm phiếu'); return null }
  const whId = rows[0].warehouse_id
  if (!guardWhCreate(req, res, whId)) return null
  if (rows.some(o => !categoryAllowed(req, o.warehouse_type))) { fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG); return null }
  const ids = rows.map(o => o.id)
  const ents = await fetchAllByIdChunks(ids, chunk => supabase.from('InventoryEntry').select('import_order_id, cartons_imported').in('import_order_id', chunk))
  const posmIds = rows.map(o => o.posm_entry_id).filter((x): x is string => !!x)
  const livePosm = new Set(posmIds.length
    ? ((await fetchAllByIdChunks(posmIds, chunk => supabase.from('InventoryEntry').select('id').in('id', chunk))) as { id: string }[]).map(e => e.id)
    : [])
  const agg = new Map<string, { q: number; n: number }>()
  for (const e of ents as { import_order_id: string; cartons_imported: number | null }[]) {
    const a = agg.get(e.import_order_id) ?? { q: 0, n: 0 }; a.q += Number(e.cartons_imported) || 0; a.n += 1; agg.set(e.import_order_id, a)
  }
  const { data: wh } = await supabase.from('Warehouse').select('inventory_mode').eq('id', whId).maybeSingle()
  const orders = rows.map(o => {
    const a = agg.get(o.id) ?? { q: 0, n: 0 }
    // phiếu không tem lưu thủ công GÓP vào dòng tồn chung (không trỏ import_order_id) — đóng góp nằm ở posm_cartons khi dòng chung còn
    const posm = o.posm_entry_id && livePosm.has(o.posm_entry_id) && !agg.has(o.id) ? Number(o.posm_cartons) || 0 : 0
    return { ...o, received: a.q + posm, pallets: a.n + (posm > 0 ? 1 : 0) }
  })
  return { whId, inventoryMode: (wh as { inventory_mode?: string | null } | null)?.inventory_mode ?? null, orders }
}
/** Ghi theo lô 300 id (nhóm thêm mã nhiều lần có thể vượt trần một câu) — trả tổng số dòng đã ghi */
async function forGroupIdChunks(ids: string[], fn: (chunk: string[]) => Promise<number>): Promise<number> {
  let n = 0
  for (let i = 0; i < ids.length; i += 300) n += await fn(ids.slice(i, i + 300))
  return n
}
/** Dòng mang gắn chuyển kho / trả về ⇒ làm ở trang dòng. Dòng NCC chỉ mang lệnh TMS của lượt xe (đặt lịch NCC) vẫn làm cả phiếu được. */
const groupTied = (o: GroupState) => !!o.from_gdo_id || !!o.return_id || (!!o.tms_order_id && o.source_type !== 'NCC')
const brief = (o: GroupState) => ({ id: o.id, import_code: o.import_code, material_code: o.material?.material_code ?? null, planned: o.planned_cartons, received: o.received, pallets: o.pallets,
  base_unit: o.material?.base_unit ?? null, entry_unit: o.material?.entry_unit ?? null, units_per_carton: o.material?.units_per_carton ?? null })

// POST /wms/inbound-orders/group/:group/cancel[?preview=1] — HUỶ CẢ NHÓM: xoá mọi phiếu ĐANG MỞ CHƯA CÓ HÀNG (như Huỷ ở từng phiếu);
// phiếu đã có pallet / đã lưu thủ công / đã hoàn thành giữ lại và báo ra.
/** Phiếu chung hết dòng ⇒ xoá luôn đầu phiếu (số phiếu không tái dùng). Một hàm cho huỷ cả nhóm và huỷ từng dòng: bản cũ huỷ từng
 *  dòng (hộp Sửa nhóm huỷ lần lượt từng dòng) không dọn ⇒ đầu phiếu mồ côi (rà Gemini 10/12, Nhập kho). */
async function dropEmptyReceiptHead(group: string | null | undefined): Promise<void> {
  if (!group) return
  const { count, error } = await supabase.from('ProductionImport').select('id', { count: 'exact', head: true }).eq('receipt_group', group)
  if (error) throw error
  if (!count) {
    const { error: dErr } = await supabase.from('inbound_receipts').delete().eq('id', group)
    if (dErr) throw dErr
  }
}

export async function cancelOrderGroup(req: Request, res: Response) {
  try {
    const st = await loadGroupState(req, res, String(req.params.group)); if (!st) return
    const will = st.orders.filter(o => o.status === 'OPEN' && o.pallets === 0 && !groupTied(o))
    const keep = st.orders.filter(o => !will.includes(o)).map(o => ({ ...brief(o),
      reason: o.status === 'COMPLETED' ? 'đã hoàn thành' : o.pallets > 0 ? 'đã có hàng — xoá pallet ở phiếu trước' : 'phiếu gắn chuyển kho / trả về — huỷ ở trang phiếu' }))
    if (req.query.preview === '1') return ok(res, { will: will.map(brief), keep })
    if (will.length) {
      await forGroupIdChunks(will.map(o => o.id), async chunk => {
        const { error } = await supabase.from('ProductionImport').delete().in('id', chunk).eq('status', 'OPEN')
        if (error) throw error
        return chunk.length
      })
      await dropEmptyReceiptHead(String(req.params.group))
      emitInboundChanged()
    }
    ok(res, { cancelled: will.length, kept: keep })
  } catch (e) { console.error(e); failAny(res, e) }
}

// POST /wms/inbound-orders/group/:group/complete[?preview=1] — HOÀN THÀNH CẢ NHÓM: mọi phiếu ĐANG MỞ ĐÃ NHẬN HÀNG ⇒ COMPLETED (CAS
// status OPEN như cửa từng phiếu); phiếu chưa nhận gì giữ mở. Preview nêu riêng phiếu nhận THIẾU so kế hoạch để người bấm quyết.
export async function completeOrderGroup(req: Request, res: Response) {
  try {
    const st = await loadGroupState(req, res, String(req.params.group)); if (!st) return
    const open = st.orders.filter(o => o.status === 'OPEN')
    const will = open.filter(o => o.pallets > 0 && !groupTied(o))
    const short = will.filter(o => o.planned_cartons != null && o.received + 1e-9 < Number(o.planned_cartons)).map(brief)
    const keep = open.filter(o => !will.includes(o)).map(o => ({ ...brief(o), reason: o.pallets === 0 ? 'chưa nhận hàng' : 'phiếu gắn chuyển kho / trả về — hoàn thành ở trang phiếu' }))
    if (req.query.preview === '1') return ok(res, { will: will.map(brief), short, keep, done: st.orders.filter(o => o.status === 'COMPLETED').length })
    let completed = 0
    if (will.length) {
      const done = { status: 'COMPLETED', updated_by: resolveActorId(req, undefined), updated_at: new Date().toISOString() }
      completed = await forGroupIdChunks(will.map(o => o.id), async chunk => {
        const { data, error } = await supabase.from('ProductionImport').update(done).in('id', chunk).eq('status', 'OPEN').select('id')
        if (error) throw error
        return (data ?? []).length
      })
      // dòng NCC mang lệnh TMS của lượt xe: cùng bước nối như Hoàn thành từng phiếu (mọi phiếu của lệnh xong ⇒ lệnh DONE)
      for (const t of new Set(will.map(o => o.tms_order_id).filter((x): x is string => !!x))) await syncTmsAfterComplete(t, 'NCC', done.updated_at)
      emitInboundChanged()
    }
    ok(res, { completed, kept: keep })
  } catch (e) { console.error(e); failAny(res, e) }
}

// PATCH /wms/inbound-orders/group/:group — Sửa nhóm đổi NCC / VỊ TRÍ MẶC ĐỊNH ⇒ áp cho MỌI phiếu đang mở CHƯA CÓ HÀNG (user chốt);
// phiếu đã quét giữ nguyên (pallet đã nằm chỗ cũ). Vị trí chỉ áp cho mã có tem; cùng kiểm vị trí + quy tắc cất hàng như lúc tạo nhóm.
export async function patchOrderGroup(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zGroupPatch>
    const st = await loadGroupState(req, res, String(req.params.group)); if (!st) return
    if (b.doc_no !== undefined) {
      const { error: dErr } = await supabase.from('inbound_receipts').update({ doc_no: b.doc_no?.trim() || null, updated_at: new Date().toISOString() }).eq('id', String(req.params.group))
      if (dErr) throw dErr
      if (b.location_id === undefined && b.ncc_id === undefined) { emitInboundChanged(); return ok(res, { location_updated: 0, ncc_updated: 0, kept: [], doc_no_updated: true }) }
    }
    const targets = st.orders.filter(o => o.status === 'OPEN' && o.pallets === 0)
    const qrTargets = targets.filter(o => !effectiveNoQr(o.material?.no_qr_tracking, st.inventoryMode))
    if (b.location_id !== undefined && qrTargets.length) {
      const locErr = await groupLocationError(b.location_id, st.whId, qrTargets.map(o => o.warehouse_type))
      if (locErr) return fail(res, 422, 'LOCATION_INVALID', locErr)
      const put = await guardPutawayBatch({
        warehouseId: st.whId, locationId: b.location_id,
        entries: qrTargets.map(o => ({ material_id: o.material_id ?? '', ncc_id: (b.ncc_id !== undefined ? b.ncc_id : o.ncc_id) ?? null, category: o.warehouse_type })),
        overrideReason: b.putaway_override_reason, canOverride: canPutawayOverride(req),
      })
      if (put.error) return fail(res, put.error.code === 'FORBIDDEN' ? 403 : 422, put.error.code, put.error.message)
    }
    const now = new Date().toISOString()
    const actorId = resolveActorId(req, undefined)
    let locUpdated = 0, nccUpdated = 0
    if (b.location_id !== undefined && qrTargets.length) {
      const { data: loc } = await supabase.from('Location').select('location_code').eq('id', b.location_id).maybeSingle()
      const code = (loc as { location_code?: string } | null)?.location_code ?? ''
      // lịch sử vị trí từng phiếu (như cửa đổi vị trí) — phiếu đổi thật mới ghi; nhóm ≤ 200 phiếu, ghi song song từng phiếu vì mỗi phiếu một mảng lịch sử
      const changed = qrTargets.filter(o => o.location_id !== b.location_id)
      const hist = changed.length
        ? await fetchAllByIdChunks(changed.map(o => o.id), chunk => supabase.from('ProductionImport').select('id, location_history').in('id', chunk))
        : []
      const histById = new Map((hist as { id: string; location_history: unknown }[]).map(r => [r.id, r]))
      // vị trí MẶC ĐỊNH của PHIẾU (chưa có pallet nào) — không phải đổi chỗ pallet; dựng patch riêng như cửa đổi vị trí phiếu (setOrderLocation)
      const phieuPatch = (id: string): Record<string, unknown> => ({
        location_id: b.location_id, updated_by: actorId, updated_at: now,
        location_history: appendLocHistory(histById.get(id) ?? { location_history: null }, code, 'detail', req.user),
      })
      // Mỗi dòng có location_history riêng nên không gộp được một lệnh; chạy tối đa 4 lệnh cùng lúc (nhóm vài trăm dòng ⇒ bản cũ bắn
      // một lượt vài trăm request, chiếm hết khe PostgREST của cả app)
      const results = await mapLimit(changed, 4, async o => await supabase.from('ProductionImport')
        .update(phieuPatch(o.id)).eq('id', o.id).eq('status', 'OPEN').select('id'))
      for (const r of results) { if (r.error) throw r.error; locUpdated += (r.data ?? []).length }
    }
    if (b.ncc_id !== undefined && targets.length) {
      nccUpdated = await forGroupIdChunks(targets.map(o => o.id), async chunk => {
        const { data, error } = await supabase.from('ProductionImport').update({ ncc_id: b.ncc_id, updated_by: actorId, updated_at: now })
          .in('id', chunk).eq('status', 'OPEN').select('id')
        if (error) throw error
        return (data ?? []).length
      })
    }
    if (locUpdated || nccUpdated) emitInboundChanged()
    const kept = st.orders.filter(o => o.status === 'OPEN' && o.pallets > 0).map(brief)
    ok(res, { location_updated: locUpdated, ncc_updated: nccUpdated, kept })
  } catch (e) { console.error(e); failAny(res, e) }
}

// ─── Get single order ────────────────────────────────────────

export async function getOrder(req: Request, res: Response) {
  try {
    if (!(await guardInboundScope(req, res, req.params.id))) return   // chống IDOR: chỉ đọc phiếu thuộc kho trong phạm vi
    // Pallet của phiếu đọc ĐỦ (fetchAllRowsParallel): phiếu > 1.000 pallet bản cũ chỉ hiện 1.000 (rà Gemini 10/12)
    const [{ data: order, error: oErr }, entries] = await Promise.all([
      supabase.from('ProductionImport').select(ORDER_SELECT).eq('id', req.params.id).maybeSingle(),
      fetchAllRowsParallel(() => supabase.from('InventoryEntry').select(ENTRY_SELECT).eq('import_order_id', req.params.id).order('created_at').order('id')),
    ])
    if (oErr) throw oErr
    if (!order) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy phiếu nhập')
    if (!categoryAllowed(req, (order as { warehouse_type?: string | null }).warehouse_type))
      return fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG)
    applyInboundMode(order as unknown as Parameters<typeof applyInboundMode>[0])
    // Hộp Lưu thủ công cần biết có bắt NSX không — BE trả KẾT LUẬN (cùng hàm với cửa ghi), FE không tự suy từ chế độ kho
    const om = order as { warehouse_id?: string | null; material?: { no_qr_tracking?: boolean | null; category?: string | null } | null }
    const rg = (order as { receipt_group?: string | null }).receipt_group ?? null
    const [noqrPoolByDate, overPlan, rcpt] = await Promise.all([
      om.material?.no_qr_tracking === true ? noQrPoolPolicy(om.warehouse_id, om.material?.category ?? null).then(p => p.byDate) : Promise.resolve(false),
      // luật nhập vượt kế hoạch (26/11) — màn hình dừng / không dừng nút quét theo KẾT LUẬN này, không tự suy
      inboundOverPlanMode(om.warehouse_id, (order as { warehouse_type?: string | null }).warehouse_type ?? om.material?.category ?? null),
      rg ? receiptHeadsOf([rg]) : Promise.resolve(new Map<string, ReceiptHead>()),
    ])

    let allEntries = entries ?? []

    // POSM/Loscam: shared pallet — hiển thị đóng góp của từng phiếu (posm_cartons), không phải tổng cộng dồn
    const posmEntryId = (order as any).posm_entry_id as string | null
    const posmCartons = (order as any).posm_cartons  as number | null
    if (posmEntryId) {
      const alreadyInList = allEntries.find((e: any) => e.id === posmEntryId)
      if (alreadyInList) {
        // Phiếu này TẠO shared entry — override cartons_imported bằng đóng góp thực (posm_cartons)
        if (posmCartons != null) {
          allEntries = allEntries.map((e: any) =>
            e.id === posmEntryId ? { ...e, cartons_imported: posmCartons, cartons_remaining: posmCartons } : e
          )
        }
        // posm_cartons = null (dữ liệu cũ trước migration) → giữ nguyên để không phá dữ liệu cũ
      } else if (posmCartons != null && posmCartons > 0) {
        // Phiếu này CỘNG VÀO entry chung có sẵn — hiển thị đóng góp với metadata của CHÍNH phiếu
        // (entry chung chỉ có 1 bộ Ngày/Giờ/Người của phiếu tạo ra nó — không dùng cho phiếu này)
        const { data: posmEntry } = await supabase
          .from('InventoryEntry').select(ENTRY_SELECT).eq('id', posmEntryId).maybeSingle()
        if (posmEntry) {
          const scannerId = (order as any).imported_by ?? (order as any).created_by ?? null
          let scannerEmp: { id: string; name: string } | null = null
          if (scannerId) {
            const { data: emp } = await supabase.from('Employee').select('id, name').eq('id', scannerId).maybeSingle()
            scannerEmp = (emp as any) ?? null
          }
          allEntries = [{
            ...(posmEntry as any),
            cartons_imported:  posmCartons,
            cartons_remaining: posmCartons,
            import_date:       (order as any).import_date ?? (posmEntry as any).import_date,
            created_at:        (order as any).updated_at  ?? (posmEntry as any).created_at,
            created_by:        scannerId,
            created_by_emp:    scannerEmp,
          }, ...allEntries]
        }
      }
      // posmCartons = null hoặc = 0 và entry không do phiếu này tạo → không hiển thị (đã bấm nhầm hoặc 0 thùng)
    }

    // Attach delivery codes (Số DO) for TRANSFER orders
    const fromGdoId = (order as any).from_gdo_id as string | null
    let fromGdoDeliveryCodes: string[] = []
    if (fromGdoId) {
      const { data: dos } = await supabase.from('OutboundDelivery')
        .select('delivery_code').eq('gdo_id', fromGdoId)
      fromGdoDeliveryCodes = ((dos ?? []) as any[]).map((d: any) => d.delivery_code).filter(Boolean)
    }

    ok(res, {
      ...(order as unknown as Record<string, unknown>),
      inventory_entries: allEntries,
      _count: { inventory_entries: allEntries.length },
      from_gdo_delivery_codes: fromGdoDeliveryCodes,
      noqr_pool_by_date: noqrPoolByDate,
      over_plan: overPlan,
      receipt: rg ? (rcpt.get(rg) ?? null) : null,
    })
  } catch (e) { console.error(e); failAny(res, e) }
}

// ─── Update order header ─────────────────────────────────────

export async function updateOrder(req: Request, res: Response) {
  try {
    if (!requireBaseQty(req, res)) return   // BASE UNIT: chặn payload bundle cũ (thùng thập phân)
    if (!(await guardInboundScope(req, res, req.params.id))) return
    // KHÔNG nhận location_id ở đây — đổi vị trí có route riêng PATCH /:id/location
    // (gate edit_pallet/force_edit_pallet); nhận ở PATCH chung = quyền `edit` sửa được vị trí ké.
    const { planned_pallets, planned_cartons, shift_id, import_date, notes, updated_by } = req.body

    const { data: existing } = await supabase
      .from('ProductionImport').select('status').eq('id', req.params.id).maybeSingle()
    if (!existing) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy phiếu nhập')
    if (existing.status !== 'OPEN') return fail(res, 400, 'ORDER_CLOSED', 'Phiếu nhập đã đóng, không thể sửa')

    // BASE UNIT: planned_cartons = SỐ BASE — validate nguyên theo mã của phiếu
    if (planned_cartons !== undefined && planned_cartons !== null) {
      const { data: ord } = await supabase.from('ProductionImport')
        .select('material:Material!material_id(base_unit, entry_unit, units_per_carton)').eq('id', req.params.id).maybeSingle()
      const ie = qtyIntegerError(Number(planned_cartons), (ord as any)?.material as MatUnits | null)
      if (ie) return fail(res, 422, 'VALIDATION_ERROR', ie)
    }

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
    if (planned_pallets !== undefined) patch.planned_pallets = planned_pallets === null ? null : Number(planned_pallets)
    if (planned_cartons !== undefined) patch.planned_cartons = planned_cartons === null ? null : Number(planned_cartons)
    if (shift_id        !== undefined) patch.shift_id = shift_id
    if (import_date     !== undefined) patch.import_date = import_date
    if (notes           !== undefined) patch.notes = notes
    // Sửa phiếu LUÔN ghi người sửa (FE không gửi trường này) — không còn phụ thuộc client có gửi hay không.
    patch.updated_by = resolveActorId(req, updated_by)

    const { data: updated, error } = await supabase
      .from('ProductionImport').update(patch).eq('id', req.params.id).select(ORDER_SELECT).maybeSingle()
    if (error) throw error
    if (!updated) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy phiếu nhập')

    const withCount = await attachCount(updated)
    emitInboundChanged()
    ok(res, withCount)
  } catch (e) { console.error(e); failAny(res, e) }
}

// ─── Lịch sử vị trí ──────────────────────────────────────────
// Mô hình "1 phiếu = 1 vị trí": vị trí phiếu = vị trí CHỌN CUỐI CÙNG (persist order.location_id).
// KHÔNG giới hạn số vị trí (không có khái niệm "tràn"). Mỗi lần đổi → ghi location_history.
type LocHistoryEntry = { location_code: string; by_id: string | null; by_name: string | null; at: string; source: 'scan' | 'detail' }

function appendLocHistory(order: unknown, location_code: string, source: 'scan' | 'detail', user: { sub?: string; name?: string } | undefined): LocHistoryEntry[] {
  const cur = Array.isArray((order as any).location_history) ? (order as any).location_history as LocHistoryEntry[] : []
  return [...cur, { location_code, by_id: user?.sub ?? null, by_name: user?.name ?? null, at: new Date().toISOString(), source }]
}

// ─── Set order location (TÁCH RIÊNG khỏi updateOrder) ────────
// Đổi vị trí phiếu = thao tác đặt/định tuyến pallet, KHÔNG phải "sửa nhóm phiếu NCC".
// Gate bằng edit_pallet/force_edit_pallet (xem route) — không gộp vào quyền `edit`.
export async function setOrderLocation(req: Request, res: Response) {
  try {
    if (!(await guardInboundScope(req, res, req.params.id))) return
    const { location_id, updated_by } = req.body as { location_id?: string; updated_by?: string }
    if (!location_id) return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu location_id')

    const { data: order } = await supabase
      .from('ProductionImport').select('status, warehouse_id, warehouse_type, location_id, location_history, material_id, ncc_id').eq('id', req.params.id).maybeSingle()
    if (!order) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy phiếu nhập')
    if (order.status !== 'OPEN') return fail(res, 400, 'ORDER_CLOSED', 'Phiếu nhập đã đóng, không thể đổi vị trí')

    const { data: location } = await supabase
      .from('Location').select('id, location_code, is_active, categories, warehouse_id').eq('id', location_id).maybeSingle()
    if (!location) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy vị trí kho')
    if (!location.is_active) return fail(res, 400, 'LOCATION_INACTIVE', 'Vị trí kho không hoạt động')
    if ((order as any).warehouse_id && location.warehouse_id !== (order as any).warehouse_id)
      return fail(res, 400, 'WRONG_WAREHOUSE', 'Vị trí không thuộc kho của phiếu')
    // Multi-loại (27/07): vị trí nhận hàng nếu loại phiếu ∈ mảng loại của vị trí (null = dùng chung)
    const orderCategory = (order as any).warehouse_type as string | null
    const locCats = (location as { categories?: string[] | null }).categories ?? null
    if (!locationTakesCategory(locCats, orderCategory))
      return fail(res, 422, LOCATION_CATEGORY_CODE, locationCategoryError({ location_code: location.location_code, categories: locCats }, orderCategory)!)
    // Quy tắc cất hàng (20260815d/e). Ở đây CHƯA có pallet nên không so được date — luật trộn date
    // chỉ kết luận lúc quét; các ràng buộc còn lại (cấm nhập / đầy / nhặt lẻ / QA giữ / số mã / NCC)
    // áp được ngay từ lúc chọn vị trí cho phiếu.
    const ord = order as { warehouse_id?: string | null; material_id?: string | null; ncc_id?: string | null }
    const put = await guardPutaway({
      warehouseId: ord.warehouse_id ?? null,
      locationId:  location_id,
      incoming:    { material_id: ord.material_id ?? '', ncc_id: ord.ncc_id ?? null },
      overrideReason: (req.body as { putaway_override_reason?: unknown }).putaway_override_reason,
      canOverride: canPutawayOverride(req),
    })
    if (put.error) return fail(res, put.error.code === 'FORBIDDEN' ? 403 : 422, put.error.code, put.error.message)

    const changed = location_id !== (order as any).location_id
    // `location_history` ngay dòng dưới đã đọc `req.user`; cột `updated_by` cạnh nó thì đọc thân
    // request — hai vết của CÙNG một thao tác lấy từ hai nguồn, nên một cái có tên một cái không.
    const patch: Record<string, unknown> = { location_id, updated_by: resolveActorId(req, updated_by), updated_at: new Date().toISOString() }
    if (changed) patch.location_history = appendLocHistory(order, location.location_code, 'detail', req.user)

    const { data: updated, error } = await supabase
      .from('ProductionImport')
      .update(patch)
      .eq('id', req.params.id).select(ORDER_SELECT).maybeSingle()
    if (error) throw error
    if (!updated) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy phiếu nhập')

    const withCount = await attachCount(updated)
    emitInboundChanged()
    // Kho chưa bật "bắt buộc" → vẫn lưu nhưng NÓI RA (FE hiện banner vàng), không im lặng
    ok(res, put.warning ? { ...withCount, putaway_warning: put.warning } : withCount)
  } catch (e) { console.error(e); failAny(res, e) }
}

// ─── Complete order ──────────────────────────────────────────

export async function completeOrder(req: Request, res: Response) {
  try {
    if (!(await guardInboundScope(req, res, req.params.id))) return
    const { data: existing } = await supabase
      .from('ProductionImport').select('id, status, source_type, tms_order_id, from_gdo_id, return_reason_code').eq('id', req.params.id).maybeSingle()
    if (!existing) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy phiếu nhập')
    if (existing.status === 'COMPLETED') return fail(res, 400, 'ALREADY_COMPLETED', 'Phiếu nhập đã hoàn thành')

    // HÀNG NPP CHUYỂN VỀ (user 26/10 "bắt buộc luôn"): phiếu nhận chuyển kho mà chuyến nguồn ở kho loại NPP phải GẮN LÝ DO
    // TRẢ trước khi hoàn thành — đây là cửa DUY NHẤT đặt COMPLETED cho phiếu nhập (nút Hoàn thành ở Nhập kho lẫn tab Chuyển kho).
    const ex = existing as { source_type: string; from_gdo_id: string | null; return_reason_code: string | null }
    if (ex.source_type === 'TRANSFER' && ex.from_gdo_id && !ex.return_reason_code) {
      const { data: src } = await supabase.from('GroupDeliveryOrder').select('warehouse:Warehouse!warehouse_id(warehouse_type)').eq('id', ex.from_gdo_id).maybeSingle()
      if ((src?.warehouse as { warehouse_type?: string | null } | null)?.warehouse_type === 'NPP')
        return fail(res, 422, 'NPP_RETURN_REASON_REQUIRED', 'Hàng NPP chuyển về — gắn LÝ DO TRẢ (khối "Hàng NPP chuyển về" trên phiếu / tab Chuyển kho) trước khi hoàn thành')
    }

    // Kho nhận phải CHẤM SAO chuyến giao trước khi chốt phiếu (chỉ khi đơn vị bật `required`).
    // Chặn ở bước HOÀN THÀNH chứ không ở bước xác nhận: lúc xác nhận người ta chưa mở hàng ra xem,
    // chấm lúc đó là chấm mò. Chỉ áp cho phiếu SINH RA TỪ CHUYỂN KHO — nhập NCC/sản xuất không có
    // ai để chấm.
    if (existing.source_type === 'TRANSFER' && existing.tms_order_id) {
      const { mode } = await getReceiptRatingCfg()
      if (mode === 'required') {
        const { data: tmsOrder } = await supabase.from('TmsOrder')
          .select('transfer_gdo_id').eq('id', existing.tms_order_id).maybeSingle()
        const gdoId = (tmsOrder as { transfer_gdo_id: string | null } | null)?.transfer_gdo_id
        if (gdoId) {
          const { count } = await supabase.from('receipt_ratings')
            .select('id', { count: 'exact', head: true }).eq('gdo_id', gdoId)
          if (!count)
            return fail(res, 422, 'RATING_REQUIRED',
              'Cần đánh giá chuyến giao (chấm sao) trước khi hoàn thành phiếu nhận')
        }
      }
    }

    const nowTs = new Date().toISOString()
    // CAS: chỉ đổi nếu CHƯA completed → 2 lượt "hoàn thành" cùng lúc thì chỉ 1 thắng,
    // cascade (TmsOrder DONE / GDO DELIVERED) chạy ĐÚNG 1 lần (tránh xử lý trùng).
    const { data: updated, error } = await supabase
      .from('ProductionImport')
      // AI HOÀN THÀNH — FE gọi nút này KHÔNG kèm thân request, nên bản cũ (`req.body.updated_by
      // ?? null`) vừa không bao giờ ghi được tên, vừa GHI NULL ĐÈ lên tên đã có. Đo 18/09:
      // 0/22.986 phiếu ĐÃ HOÀN THÀNH có người, trong khi `created_by` đầy 22.983 — tức chỉ đường
      // cập nhật mất vết. Cột này là khoá ngoại Employee và được SELECT ra `updated_by_emp` để
      // hiện "Người sửa", nên nó vốn được thiết kế để hiện tên. Rơi về người đang đăng nhập.
      .update({ status: 'COMPLETED', updated_by: resolveActorId(req, req.body?.updated_by), updated_at: nowTs })
      .eq('id', req.params.id)
      .neq('status', 'COMPLETED')
      .select(ORDER_SELECT).maybeSingle()
    if (error) throw error
    if (!updated) return fail(res, 400, 'ALREADY_COMPLETED', 'Phiếu nhập đã hoàn thành')

    if (existing.tms_order_id) await syncTmsAfterComplete(existing.tms_order_id, existing.source_type, nowTs)

    const withCount = await attachCount(updated)
    emitInboundChanged()
    ok(res, withCount)
  } catch (e) { console.error(e); failAny(res, e) }
}

/** Bước nối sau khi một / nhiều phiếu của lệnh TMS hoàn thành: mọi phiếu của lệnh xong ⇒ lệnh DONE (+ chuyến nguồn DELIVERED nếu
 *  chuyển kho). Dùng chung cho Hoàn thành từng phiếu và Hoàn thành cả phiếu chung (26/11 — trước đó nằm trong completeOrder). */
async function syncTmsAfterComplete(tmsOrderId: string, sourceType: string, nowTs: string): Promise<void> {
  const { data: allSiblings } = await supabase
    .from('ProductionImport').select('id, status').eq('tms_order_id', tmsOrderId)
  const allDone = (allSiblings ?? []).length > 0 && (allSiblings ?? []).every((s: { status: string }) => s.status === 'COMPLETED')
  if (!allDone) return
  const { data: tmsOrder } = await supabase.from('TmsOrder')
    .select('transfer_gdo_id').eq('id', tmsOrderId).maybeSingle()
  await supabase.from('TmsOrder')
    .update({ status: 'DONE', completed_at: nowTs, updated_at: nowTs })
    .eq('id', tmsOrderId)
  if (sourceType === 'TRANSFER' && tmsOrder?.transfer_gdo_id) {
    await supabase.from('GroupDeliveryOrder')
      .update({ transfer_status: 'DELIVERED', updated_at: nowTs })
      .eq('id', tmsOrder.transfer_gdo_id)
  }
  // RE-CHECK sau khi ghi DONE: check-siblings→ghi ở trên không nguyên tử — nếu 1 phiếu anh em
  // vừa bị bỏ-hoàn-thành ĐÚNG giữa lúc đọc và ghi (uncomplete đọc TmsOrder trước khi DONE được
  // ghi nên không tự hoàn) → hoàn về PENDING/RECEIVING tại đây. Hai chiều đều hội tụ.
  const { data: recheck } = await supabase
    .from('ProductionImport').select('id, status').eq('tms_order_id', tmsOrderId)
  const stillDone = (recheck ?? []).length > 0 && (recheck ?? []).every((s: { status: string }) => s.status === 'COMPLETED')
  if (!stillDone) {
    await supabase.from('TmsOrder')
      .update({ status: 'PENDING', completed_at: null, updated_at: nowTs })
      .eq('id', tmsOrderId).eq('status', 'DONE')
    if (sourceType === 'TRANSFER' && tmsOrder?.transfer_gdo_id) {
      await supabase.from('GroupDeliveryOrder')
        .update({ transfer_status: 'RECEIVING', updated_at: nowTs })
        .eq('id', tmsOrder.transfer_gdo_id).eq('transfer_status', 'DELIVERED')
    }
  }
}

// ─── PHIẾU NHẬP CHUNG (26/11 — user chốt: Nhập nhiều mã + nhóm NCC là MỘT phiếu nhiều mã, như chuyến Xuất kho) ───
// GET /wms/inbound-receipts/:group — đầu phiếu + từng dòng mã (kế hoạch · đã nhận · chênh · pallet · luật nhập vượt) + mọi pallet
// của phiếu. Cùng gác phạm vi kho + loại hàng như thao tác cả nhóm. Bên trong mỗi mã vẫn là một phiếu dòng (ProductionImport).
export async function getReceipt(req: Request, res: Response) {
  try {
    const group = String(req.params.group)
    const st = await loadGroupState(req, res, group); if (!st) return
    const ids = st.orders.map(o => o.id)
    const [{ data: head, error: hErr }, { data: lineRows, error: lErr }, ents, { data: upBatch, error: uErr }] = await Promise.all([
      supabase.from('inbound_receipts').select('id, receipt_code, doc_no, source_type, warehouse_id, created_at').eq('id', group).maybeSingle(),
      supabase.from('ProductionImport')
        .select('id, import_date, shift_id, notes, created_at, location_id, gate_registration_id, material:Material(id, material_code, short_name, material_description, no_qr_tracking, category, base_unit, entry_unit, units_per_carton, cartons_per_pallet), location:Location(id, location_code), ncc:TransportCompany!ncc_id(id, name), shift:ImportShift(id, name), warehouse:Warehouse(id, name, code, inventory_mode), gate_registration:gate_registrations(license_plate), imported_by_emp:Employee!imported_by(name)')
        .eq('receipt_group', group).neq('status', 'CANCELLED'),
      fetchAllByIdChunks(ids, chunk => supabase.from('InventoryEntry')
        .select('id, import_order_id, pallet_code, cartons_imported, cartons_remaining, production_date, created_at, stack_layer, location:Location(location_code), created_by_emp:Employee!created_by(name)')
        .in('import_order_id', chunk)),
      // phiếu sinh từ một lô Nhập upload (27/12) ⇒ trang phiếu nói rõ nguồn: mã lô, phiếu xuất, kho xuất
      supabase.from('inbound_upload_batches').select('id, batch_code, issue_no, file_name, source_warehouse:Warehouse!source_warehouse_id(id, name)').eq('receipt_id', group).limit(1).maybeSingle(),
    ])
    if (hErr) throw hErr
    if (lErr) throw lErr
    if (uErr) throw uErr
    type LineX = { id: string; import_date: string | null; shift_id: string | null; notes: string | null; created_at: string; gate_registration_id: string | null
      material: Record<string, unknown> | null; location: { id: string; location_code: string } | null; ncc: { id: string; name: string } | null
      shift: { id: string; name: string } | null; warehouse: { id: string; name: string; code: string | null; inventory_mode: string | null } | null
      gate_registration: { license_plate: string | null } | null; imported_by_emp: { name: string | null } | null }
    const xById = new Map(((lineRows ?? []) as unknown as LineX[]).map(r => [r.id, r]))
    const modes = await inboundOverPlanModes(st.whId, st.orders.map(o => o.warehouse_type ?? o.material?.category ?? null))
    const lines = st.orders.map(o => {
      const x = xById.get(o.id)
      const planned = o.planned_cartons != null ? Number(o.planned_cartons) : null
      const mode = modes.get(o.warehouse_type ?? o.material?.category ?? '') ?? null
      return {
        id: o.id, import_code: o.import_code, status: o.status, source_type: o.source_type, warehouse_type: o.warehouse_type,
        material: x?.material ?? o.material, location: x?.location ?? null, ncc: x?.ncc ?? null, notes: x?.notes ?? null,
        planned_cartons: planned, received: o.received, pallets: o.pallets, posm_entry_id: o.posm_entry_id,
        no_qr: effectiveNoQr(o.material?.no_qr_tracking, st.inventoryMode),
        diff: planned != null ? o.received - planned : null,
        over_plan: mode,
        tied: groupTied(o),
      }
    })
    const first = xById.get(st.orders[0].id)
    const lineOf = new Map(st.orders.map(o => [o.id, o]))
    const entries = (ents as { id: string; import_order_id: string; pallet_code: string; cartons_imported: number; cartons_remaining: number; production_date: string | null; created_at: string; stack_layer: number | null; location: { location_code: string } | null; created_by_emp: { name: string | null } | null }[])
      .map(e => ({ ...e, material_code: lineOf.get(e.import_order_id)?.material?.material_code ?? null }))
      .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))
    ok(res, {
      receipt: head ?? { id: group, receipt_code: null, doc_no: null, source_type: st.orders[0].source_type, warehouse_id: st.whId, created_at: first?.created_at ?? null },
      head: {
        warehouse: first?.warehouse ?? null, import_date: first?.import_date ?? null, shift: first?.shift ?? null, ncc: first?.ncc ?? null,
        // vị trí mặc định = vị trí của dòng có tem đầu tiên (Sửa phiếu đổi cho mọi dòng chưa quét)
        location: st.orders.map(o => xById.get(o.id)?.location).find(Boolean) ?? null,
        license_plate: first?.gate_registration?.license_plate ?? null, gate_registration_id: first?.gate_registration_id ?? null,
        notes: first?.notes ?? null, imported_by: first?.imported_by_emp?.name ?? null, inventory_mode: st.inventoryMode,
        upload_batch: upBatch ?? null,
      },
      lines, entries,
    })
  } catch (e) { console.error(e); failAny(res, e) }
}

// ─── Uncomplete order (revert COMPLETED → OPEN) ───────────────

export async function uncompleteOrder(req: Request, res: Response) {
  try {
    if (!(await guardInboundScope(req, res, req.params.id))) return
    const { data: existing } = await supabase
      .from('ProductionImport').select('id, status, source_type, tms_order_id').eq('id', req.params.id).maybeSingle()
    if (!existing) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy phiếu nhập')
    if (existing.status !== 'COMPLETED') return fail(res, 400, 'NOT_COMPLETED', 'Phiếu nhập chưa ở trạng thái hoàn thành')

    const nowTs = new Date().toISOString()
    const { data: updated, error } = await supabase
      .from('ProductionImport')
      .update({ status: 'OPEN', updated_by: resolveActorId(req, req.body?.updated_by), updated_at: nowTs })
      .eq('id', req.params.id)
      .select(ORDER_SELECT).maybeSingle()
    if (error) throw error

    if (existing.tms_order_id) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: tmsOrder } = await supabase.from('TmsOrder')
        .select('status, transfer_gdo_id').eq('id', existing.tms_order_id).maybeSingle()
      if (tmsOrder?.status === 'DONE') {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await supabase.from('TmsOrder')
          .update({ status: 'PENDING', completed_at: null, updated_at: nowTs })
          .eq('id', existing.tms_order_id)
        if (existing.source_type === 'TRANSFER' && tmsOrder.transfer_gdo_id) {
          // Còn phiếu nhập → vẫn đang nhận hàng; chỉ về IN_TRANSIT khi xóa hết phiếu
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await supabase.from('GroupDeliveryOrder')
            .update({ transfer_status: 'RECEIVING', updated_at: nowTs })
            .eq('id', tmsOrder.transfer_gdo_id)
        }
      }
    }

    const withCount = await attachCount(updated)
    emitInboundChanged()
    ok(res, withCount)
  } catch (e) { console.error(e); failAny(res, e) }
}

// ─── Cancel order ────────────────────────────────────────────

export async function cancelOrder(req: Request, res: Response) {
  try {
    if (!(await guardInboundScope(req, res, req.params.id))) return
    const { data: existing } = await supabase
      .from('ProductionImport')
      .select('status, source_type, from_gdo_id, tms_order_id, posm_entry_id, return_id, receipt_group')
      .eq('id', req.params.id).maybeSingle()
    if (!existing) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy phiếu nhập')
    if (existing.status === 'COMPLETED') return fail(res, 400, 'ALREADY_COMPLETED', 'Phiếu nhập đã hoàn thành, không thể hủy')

    const { count: entriesCount } = await supabase
      .from('InventoryEntry').select('id', { count: 'exact', head: true }).eq('import_order_id', req.params.id)
    if (entriesCount && entriesCount > 0)
      return fail(res, 400, 'HAS_ENTRIES', 'Phiếu đã có pallet nhập, xóa hết pallet trước khi hủy')
    // POSM GÓP VÀO pool có sẵn: pool không trỏ import_order_id về phiếu này → check trên không thấy.
    // Hủy thẳng sẽ để đóng góp nằm lại trong tồn (tồn ảo). Bắt xóa đóng góp (removeEntry — trừ pool
    // CAS đúng) trước khi hủy. Pool đã bị xóa rồi → cho hủy bình thường.
    if ((existing as { posm_entry_id?: string | null }).posm_entry_id) {
      const { data: poolE } = await supabase.from('InventoryEntry')
        .select('id').eq('id', (existing as { posm_entry_id: string }).posm_entry_id).maybeSingle()
      if (poolE)
        return fail(res, 400, 'HAS_ENTRIES', 'Phiếu đã lưu hàng no-QR vào tồn — xóa pallet của phiếu trước khi hủy')
    }

    const nowTs = new Date().toISOString()
    // Phiếu nhập TRẢ VỀ: huỷ = rút phần đã khai của mã này (không thì dòng khai mồ côi vẫn chiếm "đã khai trả" — C105);
    // đầu phiếu trả hết mã thì bỏ luôn (chuyến gốc / chuỗi tình trạng xe không còn ghi "có trả về").
    const returnId = (existing as { return_id?: string | null }).return_id ?? null
    if (returnId) {
      const { error: lErr } = await supabase.from('inbound_return_line').delete().eq('import_order_id', req.params.id)
      if (lErr) throw lErr
    }
    const { error } = await supabase.from('ProductionImport').delete().eq('id', req.params.id)
    if (error) throw error
    await dropEmptyReceiptHead((existing as { receipt_group?: string | null }).receipt_group)
    if (returnId) {
      const { count } = await supabase.from('ProductionImport').select('id', { count: 'exact', head: true }).eq('return_id', returnId)
      if (!count) await supabase.from('inbound_return').delete().eq('id', returnId)
    }

    // Nếu là phiếu TRANSFER: kiểm tra các phiếu còn lại
    // - Hết phiếu → reset GDO transfer_status về IN_TRANSIT để NPP bắt đầu nhận lại
    // - Còn phiếu và TẤT CẢ đã COMPLETED → chạy cascade hoàn tất như completeOrder (TmsOrder DONE +
    //   GDO DELIVERED). Không có bước này: xóa 1 dòng NSX thừa sau khi mọi dòng khác đã nhận xong
    //   → không còn phiếu nào để bấm Hoàn thành → lệnh kẹt "chưa hoàn thành" vĩnh viễn (user báo 11/07).
    if (existing.source_type === 'TRANSFER' && existing.from_gdo_id) {
      const { data: siblings } = await supabase
        .from('ProductionImport')
        .select('id, status')
        .eq('from_gdo_id', existing.from_gdo_id)
      if (!(siblings ?? []).length) {
        await supabase.from('GroupDeliveryOrder')
          .update({ transfer_status: 'IN_TRANSIT', updated_at: nowTs })
          .eq('id', existing.from_gdo_id)
      } else if (existing.tms_order_id && (siblings ?? []).every((s: { status: string }) => s.status === 'COMPLETED')) {
        await supabase.from('TmsOrder')
          .update({ status: 'DONE', completed_at: nowTs, updated_at: nowTs })
          .eq('id', existing.tms_order_id).neq('status', 'DONE')
        await supabase.from('GroupDeliveryOrder')
          .update({ transfer_status: 'DELIVERED', updated_at: nowTs })
          .eq('id', existing.from_gdo_id).eq('transfer_status', 'RECEIVING')
      }
    }

    emitInboundChanged()
    ok(res, { deleted: true })
  } catch (e) { console.error(e); failAny(res, e) }
}

// ─── Scan QR → create InventoryEntry ────────────────────────

// ─── Check scan validity (no save) ──────────────────────────

export async function checkScanQR(req: Request, res: Response) {
  try {
    const { id: order_id } = req.params
    const { qr_code, location_id, stack_layer = 1 } = req.body as { qr_code: string; location_id: string; stack_layer?: number }

    if (!qr_code)     return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu qr_code')
    if (!location_id) return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu location_id')

    const { data: order } = await supabase
      .from('ProductionImport')
      .select('id, import_code, status, source_type, return_id, material_id, warehouse_id, warehouse_type, location_id, location_history, material:Material(material_code, cartons_per_pallet), warehouse:Warehouse(id, nmsx_code)')
      .eq('id', order_id).maybeSingle()
    if (!order)                  return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy phiếu nhập')
    { const se = inboundScopeError(req, order); if (se) return fail(res, 403, 'FORBIDDEN', se) }
    if (order.status !== 'OPEN') return fail(res, 400, 'ORDER_CLOSED', 'Phiếu nhập không còn ở trạng thái mở')
    if (!order.material_id)      return fail(res, 400, 'NO_MATERIAL', 'Phiếu nhập chưa có hàng hóa')
    const retHead = order.source_type === 'RETURN' ? await returnHead(order.return_id) : null

    const parsed = parseInboundQR(qr_code)
    if (!parsed.is_valid) return fail(res, 400, 'INVALID_QR', parsed.error ?? 'QR không hợp lệ')
    const fmtErr = await qrFormatMismatch(parsed)
    if (fmtErr) return fail(res, 422, 'QR_FORMAT_MISMATCH', fmtErr)

    const orderWarehouseId = (order as any).warehouse_id as string
    // Nhập TRẢ VỀ (26/10) đi cùng đường hàng quay lại của chuyển kho: tem còn tồn ⇒ cộng dồn, tem đã xuất ⇒ dòng tồn mới cùng mã
    const srcType = (order as { source_type?: string | null }).source_type
    const isTransfer = srcType === 'TRANSFER' || srcType === 'RETURN'

    const [matResult, dupResult, locResult, obScanResult] = await Promise.all([
      // shelf_life_days + supplier_shelf_life_overrides: quy tắc cất hàng cần để suy HSD hiệu lực
      // (thiếu 2 cột này thì luật trộn date ở PREVIEW im lặng trong khi lúc GHI lại chặn)
      supabase.from('Material').select('id, material_code, category, cartons_per_pallet, warehouse_pallet_overrides, shelf_life_days, supplier_shelf_life_overrides').eq('material_code', parsed.material_code).maybeSingle(),
      supabase.from('InventoryEntry').select('id, status, cartons_remaining, import_order_id, location:Location!location_id(warehouse_id)').eq('pallet_code', parsed.pallet_code).in('status', ['IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING']),
      // slot_no_in + is_pick_face + max_materials: 3 thuộc tính quy tắc cất hàng CỦA CHÍNH Ô —
      // thiếu thì preview KHÔNG thấy ô bị cấm trong khi lúc quét thật lại chặn (người quét đi tới
      // nơi mới biết). Dòng này được truyền THẲNG vào `guardPutaway({ loc })` để đỡ 1 round-trip,
      // nên cột nào thiếu ở đây là luật đó IM LẶNG KHÔNG CHẠY ở cửa quét — không có lỗi, không có
      // cảnh báo. Thêm thuộc tính mới vào `PutawayLoc` thì phải thêm vào câu select này.
      supabase.from('Location').select('id, warehouse_id, location_code, max_pallets, is_active, categories, slot_no_in, is_pick_face, max_materials').eq('id', location_id).maybeSingle(),
      isTransfer
        ? supabase.from('OutboundScanEntry').select('cartons_scanned').eq('pallet_code', parsed.pallet_code).order('created_at', { ascending: false }).limit(1).maybeSingle()
        : Promise.resolve({ data: null }),
    ])

    const material = matResult.data
    let outboundCartons: number | null = isTransfer ? ((obScanResult as any).data?.cartons_scanned ?? null) : null
    const existingPallet = ((dupResult.data ?? []) as any[]).find(
      (e: any) => e.location?.warehouse_id === orderWarehouseId
    ) as { id: string; status: string; cartons_remaining: number; import_order_id: string | null } | undefined
    const location = locResult.data

    if (!material) return fail(res, 400, 'MATERIAL_NOT_FOUND', `Mã hàng "${parsed.material_code}" từ QR không tồn tại trong hệ thống`)
    if (material.id !== order.material_id) {
      const orderMat = order.material as { material_code?: string } | null
      return fail(res, 400, 'MATERIAL_MISMATCH', `Hàng hóa không khớp: QR có "${parsed.material_code}" nhưng phiếu nhập yêu cầu "${orderMat?.material_code}"`)
    }
    // Phiếu trả THEO CHUYẾN: tem phải đi trên chuyến đó; số gợi ý = số tem đó đã xuất trên chuyến (không phải lần quét xuất gần nhất)
    if (retHead?.gdo_id) {
      const shippedOnTrip = await tripPalletShipped(retHead.gdo_id, material.id, parsed.pallet_code)
      if (!shippedOnTrip) return fail(res, 422, 'RETURN_FOREIGN_PALLET', foreignPalletMsg(parsed.pallet_code, retHead.group_code))
      outboundCartons = shippedOnTrip
    }
    if (existingPallet) {
      // TRANSFER + pallet từ phiếu KHÁC (IN_STOCK hoặc PARTIAL) → cho phép merge
      if (isTransfer && ['IN_STOCK', 'PARTIAL'].includes(existingPallet.status) && existingPallet.import_order_id !== order_id) {
        const mat = material as { cartons_per_pallet?: number | null }
        const split = !!retHead?.qa_hold   // phiếu trả GIỮ QA: không cộng dồn — tách tem con (scanQR)
        // BASE UNIT: outboundCartons (OutboundScanEntry) đã là base; định mức thùng/pallet × hệ số
        return ok(res, {
          pallet_code:       parsed.pallet_code,
          production_date:   parsed.production_date ?? null,
          suggested_cartons: outboundCartons ?? (mat.cartons_per_pallet ?? 0) * qtyFactorOf(material as MatUnits),
          outbound_cartons:  outboundCartons,
          will_merge:        !split,
          will_split:        split,
          cartons_existing:  existingPallet.cartons_remaining,
          existing_entry_id: existingPallet.id,
          merge_warning:     split
            ? `Pallet này còn ${qtyLabel(Number(existingPallet.cartons_remaining), material as MatUnits)} trong kho (QA OK). Phiếu trả đang GIỮ QA nên hàng trả sẽ tách thành tem con giữ QA, không cộng vào pallet đang có.`
            : `Pallet này còn ${qtyLabel(Number(existingPallet.cartons_remaining), material as MatUnits)} trong kho. Quét sẽ cộng thêm số mới vào tồn hiện tại.`,
        })
      }
      // TRANSFER + cùng phiếu = quét nhầm 2 lần → block rõ ràng
      if (isTransfer && existingPallet.import_order_id === order_id) {
        return fail(res, 409, 'DUPLICATE_PALLET', `Pallet "${parsed.pallet_code}" đã được quét trong phiếu nhập này`)
      }
      const msg = existingPallet.status === 'PARTIAL'
        ? `Pallet "${parsed.pallet_code}" còn ${qtyLabel(Number(existingPallet.cartons_remaining), material as MatUnits)} trong kho này. Để cộng thêm hàng trả về, dùng chức năng điều chỉnh tồn kho.`
        : `Pallet "${parsed.pallet_code}" đang tồn kho tại đây, chưa được xuất`
      return fail(res, 409, 'DUPLICATE_PALLET', msg)
    }
    if (!location)      return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy vị trí kho')
    // Vị trí phải thuộc kho của phiếu — cùng luật cửa lưu tay / đổi vị trí phiếu. Bản cũ cửa quét không kiểm: gọi API với id ô của kho
    // khác là pallet mang kho A mà nằm ở ô kho B (rà Gemini 10/12, Nhập kho).
    if (location.warehouse_id !== orderWarehouseId) return fail(res, 400, 'WRONG_WAREHOUSE', 'Vị trí không thuộc kho của phiếu')
    if (!location.is_active) return fail(res, 400, 'LOCATION_INACTIVE', 'Vị trí kho không hoạt động')

    // Chốt loại hàng ↔ loại vị trí (multi-loại: loại phiếu phải ∈ mảng; null = dùng chung mọi loại)
    const orderCategory = (order as any).warehouse_type as string | null
    const locCats = ((location as any).categories ?? null) as string[] | null
    { const ce = locationCategoryError({ location_code: location.location_code, categories: locCats }, orderCategory); if (ce) return fail(res, 422, LOCATION_CATEGORY_CODE, ce) }

    const stackLayerNum = Number(stack_layer)
    if (stackLayerNum === 1) {
      // Đếm pallet đang CHIẾM CHỖ layer 1: IN_STOCK + PARTIAL (xuất dở vẫn nằm đó) + QUARANTINE (cách ly vẫn chiếm chỗ) — khớp bulkTransferLocation.
      // Loại tồn=0 (bản ghi snapshot upload — pallet không còn trên sàn, đếm vào là báo đầy oan)
      const { count: usedSlots } = await supabase
        .from('InventoryEntry').select('*', { count: 'exact', head: true })
        .eq('location_id', location_id).in('status', IN_SLOT_STATUSES).eq('stack_layer', 1).gt('cartons_remaining', 0)   // một luật chiếm ô (ST-03)
      if ((usedSlots ?? 0) >= location.max_pallets) {
        return fail(res, 422, 'LOCATION_FULL',
          `Vị trí ${location.location_code} đã đầy (${usedSlots}/${location.max_pallets} pallet). Chọn tầng chồng hoặc vị trí khác.`
          + await freeSlotHint({ warehouseId: orderWarehouseId, fullLocationId: location_id, category: orderCategory ?? material?.category,
            incoming: { material_id: order.material_id, production_date: parsed.production_date ?? null, import_date: vnDate(), expiry_date: parsed.expiry_date ?? null } }))
      }
    } else {
      const { data: baseArr } = await supabase.from('InventoryEntry').select('id')
        .eq('location_id', location_id).eq('stack_layer', stackLayerNum - 1).eq('status', 'IN_STOCK').limit(1)
      if (!baseArr?.[0]) {
        return fail(res, 422, 'NO_BASE_LAYER', `Không có pallet tầng ${stackLayerNum - 1} tại vị trí này để chồng lên`)
      }
    }

    const mat = material as { cartons_per_pallet?: number | null; warehouse_pallet_overrides?: { warehouse_id: string; cartons_per_pallet: number }[] | null }
    // Quy tắc cất hàng — ở PREVIEW chỉ BÁO TRƯỚC, không chặn (điểm chặn thật là scanQR). Preview
    // chưa resolve NCC theo tem nên dùng NCC của phiếu; sai lệch chỉ làm preview "hiền" hơn thực tế.
    const putPrev = await guardPutaway({
      warehouseId: orderWarehouseId,
      locationId:  location_id,
      incoming: {
        material_id:     material.id,
        ncc_id:          (order as { ncc_id?: string | null }).ncc_id ?? null,
        production_date: parsed.production_date ?? null,
        import_date:     vnDate(),   // pallet quét nhập hôm nay — cùng giá trị ghi vào dòng tồn bên dưới (kho FIFO so trộn date theo ngày nhập)
        expiry_date:     parsed.expiry_date ?? null,
      },
      overrideReason: null, canOverride: false,
      loc: location as PutawayLocRow, material: material as MaterialShelfInfo,
    })
    // BASE UNIT: gợi ý = base (định mức thùng/pallet vật lý × hệ số; outboundCartons đã là base)
    return ok(res, {
      pallet_code:       parsed.pallet_code,
      production_date:   parsed.production_date ?? null,
      suggested_cartons: outboundCartons ?? effCartonsPerPallet(mat, orderWarehouseId) * qtyFactorOf(material as MatUnits),
      outbound_cartons:  outboundCartons,
      putaway: {
        // CHỈ nói khi CHẶN THẬT (kho bật bắt buộc). Mức cảnh báo → im lặng ở màn quét, cùng lý lẽ
        // với `warnings` trong scanQR: vị trí đã được duyệt ở bước chọn chỗ cất.
        violation: putPrev.error ? putPrev.blocked : null,
        message:   putPrev.error?.message ?? null,
        // true = kho BẮT BUỘC ⇒ FE phải bắt chọn lý do trước khi cho Lưu
        required:  !!putPrev.error,
      },
    })
  } catch (e) { console.error(e); failAny(res, e) }
}

export async function scanQR(req: Request, res: Response) {
  try {
    if (!requireBaseQty(req, res)) return   // BASE UNIT: chặn payload bundle cũ (thùng thập phân)
    const { id: order_id } = req.params
    const { qr_code, location_id, stack_layer = 1, cartons_override, qa_status_id, employee_id, ncc_id: ncc_override, shelf_life_days: shelf_override } = req.body

    if (!qr_code)     return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu qr_code')
    if (!location_id) return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu location_id')
    // cartons_override âm/NaN tạo tồn ÂM (imported=-N) — chặn ngay (cả nhánh merge & tạo mới đọc giá trị này)
    if (cartons_override !== undefined && cartons_override !== null &&
        (!Number.isFinite(Number(cartons_override)) || Number(cartons_override) < 0)) {
      return fail(res, 400, 'VALIDATION_ERROR', 'Số thùng không hợp lệ — phải là số ≥ 0')
    }

    // Load order with material + source_type
    const { data: order } = await supabase
      .from('ProductionImport')
      .select('id, import_code, status, source_type, return_id, material_id, warehouse_id, warehouse_type, location_id, location_history, ncc_id, planned_cartons, material:Material(material_code, cartons_per_pallet, warehouse_pallet_overrides, category), warehouse:Warehouse(id, nmsx_code)')
      .eq('id', order_id).maybeSingle()
    if (!order)                     return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy phiếu nhập')
    if (order.status !== 'OPEN')    return fail(res, 400, 'ORDER_CLOSED', 'Phiếu nhập không còn ở trạng thái mở')
    if (!order.material_id)         return fail(res, 400, 'NO_MATERIAL', 'Phiếu nhập chưa có hàng hóa')
    // Scope kho + loại kho inline từ order vừa tải (cùng luật guardInboundScope — tránh query phiếu 2 lần, quét là hot-path)
    { const se = inboundScopeError(req, order); if (se) return fail(res, 403, 'FORBIDDEN', se) }

    // Parse QR
    const parsed = parseInboundQR(qr_code)
    if (!parsed.is_valid) return fail(res, 400, 'INVALID_QR', parsed.error ?? 'QR không hợp lệ')
    const fmtErr = await qrFormatMismatch(parsed)
    if (fmtErr) return fail(res, 422, 'QR_FORMAT_MISMATCH', fmtErr)

    // Parallel: material lookup + duplicate check + location lookup
    const [matResult, dupResult, locResult] = await Promise.all([
      supabase.from('Material').select('*').eq('material_code', parsed.material_code).maybeSingle(),
      supabase.from('InventoryEntry').select('id, status, cartons_remaining, adjustment_qty, import_order_id, location:Location!location_id(warehouse_id)').eq('pallet_code', parsed.pallet_code).in('status', ['IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING']),
      supabase.from('Location').select('*').eq('id', location_id).maybeSingle(),
    ])

    const material = matResult.data
    const orderWarehouseId = (order as any).warehouse_id as string
    // Nhập TRẢ VỀ (26/10) đi cùng đường hàng quay lại của chuyển kho (cộng dồn tem còn tồn · kế thừa NCC/shelflife · miễn
    // bắt NCC) + ghi SỔ NHẬN TRẢ + công tắc QA của phiếu trả
    const srcType = (order as { source_type?: string | null }).source_type
    const isReturn = srcType === 'RETURN'
    const isTransfer = srcType === 'TRANSFER' || isReturn
    const ret = isReturn ? await returnHead((order as { return_id?: string | null }).return_id) : null
    const existingPallet = ((dupResult.data ?? []) as any[]).find(
      (e: any) => e.location?.warehouse_id === orderWarehouseId
    ) as { id: string; status: string; cartons_remaining: number; adjustment_qty: number; import_order_id: string | null } | undefined
    const location = locResult.data

    if (!material) {
      return fail(res, 400, 'MATERIAL_NOT_FOUND',
        `Mã hàng "${parsed.material_code}" từ QR không tồn tại trong hệ thống`)
    }
    if (material.id !== order.material_id) {
      const orderMat = order.material as { material_code?: string } | null
      return fail(res, 400, 'MATERIAL_MISMATCH',
        `Hàng hóa không khớp: QR có "${parsed.material_code}" (${material.material_description}) nhưng phiếu nhập yêu cầu "${orderMat?.material_code}"`)
    }

    // TRANSFER + pallet từ phiếu KHÁC (IN_STOCK hoặc PARTIAL) → merge (cộng tồn)
    // BASE UNIT (đợt 2): cartons_override từ FE = SỐ BASE (FE quy đổi tại rìa qua QtyInput);
    // KHÔNG override → định mức thùng/pallet (vật lý) × hệ số. Payload cũ bị chặn ở guard qty_semantics.
    const qtyFactor = qtyFactorOf(material as MatUnits)
    if (cartons_override !== undefined && cartons_override !== null) {
      const ie = qtyIntegerError(Number(cartons_override), material as MatUnits)
      if (ie) return fail(res, 400, 'VALIDATION_ERROR', ie)
    }
    // Số nhận lượt này (BASE): người quét khai, không khai thì định mức thùng/pallet
    let qtyIn = cartons_override ? Number(cartons_override) : effCartonsPerPallet(material, orderWarehouseId) * qtyFactor
    // C138 (26/11, nghiệm thu "Nhập nhiều mã" bằng vai Phó phòng QA): mã CHƯA khai quy cách pallet + người quét không gõ số
    // ⇒ qtyIn = 0 ⇒ từng tạo PALLET 0 KG (staging 26/11: 219/398 mã RM01, 535/1005 mã PK01 chưa khai quy cách). Chặn — phải gõ số.
    if (!(qtyIn > 0))
      return fail(res, 422, 'QTY_REQUIRED', `Mã ${(material as { material_code?: string }).material_code ?? ''} chưa khai quy cách pallet — gõ số lượng của pallet này rồi mới Lưu`)
    // Nhập vượt kế hoạch (26/11, cờ 2 tầng — services/inboundOverPlan): chỉ kho đặt "Chặn"; phiếu trả về có luật hàng THỪA riêng
    // Trần đọc MỘT lần: kiểm sớm ở đây (câu báo rõ) + chốt lại DƯỚI KHOÁ DÒNG phiếu trong `scan_insert_pallet` (IN-04, 14/12 —
    // hai người quét cùng phiếu cùng lúc đều thấy "còn chỗ" rồi cùng ghi ⇒ vượt).
    const overCap = isReturn ? null : await overPlanCap({
      warehouseId: orderWarehouseId, category: (order as { warehouse_type?: string | null }).warehouse_type ?? (material as { category?: string | null }).category,
      planned: (order as { planned_cartons?: number | null }).planned_cartons,
    })
    const overMsg = (received: number) => overPlanMessage({ planned: overCap ?? 0, received, qtyIn,
      materialCode: (material as { material_code?: string }).material_code, mat: material as MatUnits })
    if (overCap != null) {
      const received = await receivedOfOrder(order_id)
      if (received + qtyIn > overCap + 1e-9) return fail(res, 422, 'OVER_PLAN', overMsg(received))
    }
    // Phiếu trả THEO CHUYẾN (user 26/10): chỉ nhận tem đã đi trên chuyến đó (lập tay thì không ràng); mỗi tem chỉ "trả về"
    // tới số tem đó đã xuất − đã nhận về, phần VƯỢT là HÀNG THỪA ⇒ tự tách TEM CON mang NSX / lô tem gốc (sổ nhận trả ghi
    // `surplus`, truy xuất lô không trừ phần thừa khỏi "đã giao khách").
    let surplusQty = 0, retTrip: { gdo_id: string; shipped: number } | null = null
    if (isReturn && ret?.gdo_id) {
      const shippedOnTrip = await tripPalletShipped(ret.gdo_id, material.id, parsed.pallet_code)
      if (!shippedOnTrip) return fail(res, 422, 'RETURN_FOREIGN_PALLET', foreignPalletMsg(parsed.pallet_code, ret.group_code))
      const room = Math.max(0, shippedOnTrip - await tripPalletReturned(ret.gdo_id, parsed.pallet_code))
      retTrip = { gdo_id: ret.gdo_id, shipped: shippedOnTrip }
      if (qtyIn > room) { surplusQty = qtyIn - room; qtyIn = room }
    }
    const childInput = (qty: number, note: string) => ({
      orderId: order_id, source_pallet_code: parsed.pallet_code, qty_base: qty, location_id, stack_layer: Number(stack_layer) || 1,
      putaway_override_reason: req.body.putaway_override_reason as string | undefined, note,
    })
    // Trả kết quả + tách phần THỪA (nếu có) thành tem con — phần chính đã ghi xong nên lỗi tách chỉ cảnh báo, người
    // nhận làm lại bằng "Nhận hàng lẻ" theo tem gốc (cũng tự ghi thừa).
    const respond = async (payload: { warnings: string[] } & Record<string, unknown>) => {
      if (surplusQty > 0) {
        const s = await createReturnChild(req, childInput(surplusQty, `Hàng THỪA trả về theo tem gốc ${parsed.pallet_code}`))
        if (s.ok) { payload.surplus = { pallet_code: s.childCode, qty_base: surplusQty }; payload.warnings.unshift(`Thừa ${qtyLabel(surplusQty, material as MatUnits)} so với số tem đã xuất trên chuyến — đã tách thành tem con ${s.childCode} (hàng thừa). In tem ở In tem pallet.`) }
        else payload.warnings.unshift(`Chưa tách được ${qtyLabel(surplusQty, material as MatUnits)} hàng thừa: ${'message' in s ? s.message : 'lỗi ghi'} — nhận phần thừa bằng "Nhận hàng lẻ" theo tem ${parsed.pallet_code}.`)
      }
      return ok(res, payload)
    }
    // Cả lượt quét đều là phần thừa (tem đã nhận về đủ số đã xuất) ⇒ chỉ tách tem con
    if (surplusQty > 0 && qtyIn === 0) {
      const s = await createReturnChild(req, childInput(surplusQty, `Hàng THỪA trả về theo tem gốc ${parsed.pallet_code}`))
      if (!s.ok) return failChild(res, s)
      const { data: child } = await supabase.from('InventoryEntry').select(ENTRY_SELECT).eq('id', s.entryId).single()
      return ok(res, { entry: child, surplus: { pallet_code: s.childCode, qty_base: surplusQty },
        warnings: [`Tem ${parsed.pallet_code} đã nhận về đủ số đã xuất trên chuyến — ${qtyLabel(surplusQty, material as MatUnits)} này là hàng THỪA, đã tách thành tem con ${s.childCode}.`, ...s.warnings] })
    }
    // Phiếu trả GIỮ QA + tem còn tồn ⇒ KHÔNG cộng dồn vào pallet đang OK — tách TEM CON ".N" mang QA giữ (user 26/10)
    if (isReturn && ret?.qa_hold && existingPallet && ['IN_STOCK', 'PARTIAL'].includes(existingPallet.status) && existingPallet.import_order_id !== order_id) {
      const r = await createReturnChild(req, childInput(qtyIn, `Hàng trả về GIỮ QA theo tem gốc ${parsed.pallet_code} (tem gốc còn tồn — không cộng dồn)`))
      if (!r.ok) return failChild(res, r)
      const { data: child } = await supabase.from('InventoryEntry').select(ENTRY_SELECT).eq('id', r.entryId).single()
      return respond({ entry: child, child_of: parsed.pallet_code,
        warnings: [`Phiếu giữ QA — tem ${parsed.pallet_code} còn tồn nên hàng trả tách thành tem con ${r.childCode} (QA giữ). In tem con ở In tem pallet.`, ...r.warnings] })
    }

    if (isTransfer && existingPallet && ['IN_STOCK', 'PARTIAL'].includes(existingPallet.status) && existingPallet.import_order_id !== order_id) {
      const addCartons = qtyIn
      const now = new Date().toISOString()
      const importCode = (order as any).import_code as string

      // Đọc–tính–ghi NGUYÊN TỬ (optimistic-CAS + jitter): 2 lượt quét cùng pallet trả-về đồng thời mà
      // ghi mù `cartons = đọc + delta` sẽ MẤT cộng dồn. CAS .eq('cartons_remaining', before) chỉ cho 1
      // lượt thắng mỗi vòng; lượt trượt đọc lại số mới rồi cộng tiếp. Lần thử đầu dùng số vừa fetch
      // (dupResult) — không thêm round-trip khi không tranh chấp.
      let curRemaining = Number(existingPallet.cartons_remaining)
      let curAdjust    = Number(existingPallet.adjustment_qty ?? 0)
      let mergedBefore = 0, mergedAfter = 0, done = false
      for (let attempt = 0; attempt < 15; attempt++) {
        if (attempt > 0) {
          const { data: cur } = await supabase.from('InventoryEntry')
            .select('cartons_remaining, adjustment_qty').eq('id', existingPallet.id).maybeSingle()
          if (!cur) return fail(res, 404, 'NOT_FOUND', 'Pallet tồn không còn tồn tại')
          curRemaining = Number(cur.cartons_remaining)
          curAdjust    = Number(cur.adjustment_qty ?? 0)
        }
        const before = curRemaining
        const after  = before + addCartons
        const { data: upd, error: uErr } = await supabase.from('InventoryEntry').update({
          cartons_remaining: after,
          adjustment_qty:    curAdjust + addCartons,
          status:            'IN_STOCK',
          updated_at:        now,
          update_date:       vnDate(),
          updated_by:        resolveActorId(req, employee_id),
        }).eq('id', existingPallet.id).eq('cartons_remaining', before).select('id')
        if (uErr) return fail(res, uErr)
        if (upd?.length) {
          // Audit log — KHÔNG nuốt lỗi âm thầm. cartons_before/after khớp thật (sau CAS).
          const { error: logErr } = await supabase.from('InventoryAdjustmentLog' as any).insert({
            id:             randomUUID(),
            entry_id:       existingPallet.id,
            delta:          addCartons,
            cartons_before: before,
            cartons_after:  after,
            note:           isReturn ? `Nhập trả về ${ret?.return_code ?? importCode}${ret?.group_code ? ` · chuyến ${ret.group_code}` : ''} (phiếu ${importCode})` : `Nhập trả về từ phiếu transfer ${importCode}`,
            // CÙNG BẢNG với dòng "Điều chỉnh tồn" đã vá 18/09 nhưng là cửa KHÁC — và cửa này còn
            // để `actor_name` NULL CỨNG, tức dòng sổ chắc chắn không có tên dù ai làm.
            actor_name:     req.user?.name ?? null,
            actor_id:       resolveActorId(req, employee_id),
            adjusted_at:    now,
          })
          if (logErr) console.error('[scanQR merge] Ghi InventoryAdjustmentLog thất bại:', logErr.message)
          mergedBefore = before; mergedAfter = after; done = true
          break
        }
        // CAS trượt (người khác vừa cộng/trừ tồn pallet này): chờ jitter rồi đọc lại
        await new Promise(r => setTimeout(r, 10 + Math.floor(Math.random() * (30 + attempt * 20))))
      }
      if (!done) return fail(res, 409, 'STOCK_CHANGED', 'Tồn pallet này đang bận (nhiều người nhập) — thử lại')

      const logWarn = ret ? (await logReturnScan({ return_id: ret.id, import_order_id: order_id, entry_id: existingPallet.id, source_pallet_code: parsed.pallet_code, merged: true, qty_base: addCartons, actor: resolveActorId(req, employee_id), trip: retTrip })).warn : null
      emitInboundChanged()
      return respond({
        merged:        true,
        entry_id:      existingPallet.id,
        added_cartons: addCartons,
        new_remaining: mergedAfter,
        warnings:      [`Đã cộng ${qtyLabel(addCartons, material as MatUnits)} vào tồn hiện tại (${qtyLabel(mergedBefore, material as MatUnits)} → ${qtyLabel(mergedAfter, material as MatUnits)}). Log ghi nhận tại phiếu ${isReturn ? 'trả về' : 'transfer'} ${importCode}.`, ...(logWarn ? [logWarn] : [])],
      })
    }

    if (existingPallet) {
      if (isTransfer && existingPallet.import_order_id === order_id) {
        return fail(res, 409, 'DUPLICATE_PALLET', `Pallet "${parsed.pallet_code}" đã được quét trong phiếu nhập này`)
      }
      const msg = existingPallet.status === 'PARTIAL'
        ? `Pallet "${parsed.pallet_code}" còn ${qtyLabel(Number(existingPallet.cartons_remaining), material as MatUnits)} trong kho này. Để cộng thêm hàng trả về, dùng chức năng điều chỉnh tồn kho.`
        : `Pallet "${parsed.pallet_code}" đang tồn kho tại đây, chưa được xuất`
      return fail(res, 409, 'DUPLICATE_PALLET', msg)
    }
    if (!location)      return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy vị trí kho')
    // Vị trí phải thuộc kho của phiếu — cùng luật cửa lưu tay / đổi vị trí phiếu. Bản cũ cửa quét không kiểm: gọi API với id ô của kho
    // khác là pallet mang kho A mà nằm ở ô kho B (rà Gemini 10/12, Nhập kho).
    if (location.warehouse_id !== orderWarehouseId) return fail(res, 400, 'WRONG_WAREHOUSE', 'Vị trí không thuộc kho của phiếu')
    if (!location.is_active) return fail(res, 400, 'LOCATION_INACTIVE', 'Vị trí kho không hoạt động')

    // Chốt loại hàng ↔ loại vị trí (defense-in-depth — FE đã lọc dropdown theo category).
    // Multi-loại (27/07): loại phiếu phải ∈ mảng; vị trí chưa gán loại (null) = dùng chung mọi loại.
    const orderCategory = (order as any).warehouse_type as string | null
    const locCats2 = ((location as any).categories ?? null) as string[] | null
    { const ce = locationCategoryError({ location_code: location.location_code, categories: locCats2 }, orderCategory); if (ce) return fail(res, 422, LOCATION_CATEGORY_CODE, ce) }

    // Fire manufacturer lookup now so it runs in parallel with the location capacity check below.
    // LƯU Ý: Supabase builder chỉ bắn request khi await/.then — phải bọc Promise.resolve() để bắn NGAY
    // (không thì 2 lookup này chạy TUẦN TỰ sau capacity check → quét chậm thêm 1-2 round-trip).
    const manufacturerP: Promise<{ data: { id: string; code: string; name: string } | null }> = parsed.manufacturer_code
      ? Promise.resolve(supabase.from('Manufacturer').select('id, code, name').eq('code', parsed.manufacturer_code).maybeSingle())
      : Promise.resolve({ data: null })
    // Đoạn 6 QR cũng có thể là mã NMSX của kho tổng (Warehouse.nmsx_code, vd B/D) — hợp lệ, không được cảnh báo
    const whNmsxP: Promise<{ data: { id: string }[] | null }> = parsed.manufacturer_code
      ? Promise.resolve(supabase.from('Warehouse').select('id').eq('nmsx_code', parsed.manufacturer_code).limit(1))
      : Promise.resolve({ data: null })

    const stackLayerNum = Number(stack_layer)
    // Sức chứa/kiểm tầng dưới làm NGUYÊN TỬ trong RPC scan_insert_pallet (khóa Location) — xem block insert bên dưới.

    // Lookup manufacturer by code — start in parallel with the location check above
    const manufacturer = parsed.manufacturer_code
      ? (await manufacturerP).data
      : null

    const cartons_imported = qtyIn

    // NCC + shelflife của pallet:
    // - Ưu tiên giá trị operator chọn ở sheet (ncc_override + shelf_override) — selector NCC-biến-thể.
    // - Nếu trống & là chuyển kho → kế thừa NCC + shelflife từ pallet GỐC cùng pallet_code.
    //   (pallet đổi tên A→B không kế thừa được → operator chọn ở sheet.)
    // - shelflife lưu thẳng trên pallet vì 1 mã+1 NCC có thể nhiều shelflife (không suy được từ NCC).
    // Hàng nhập NCC (cờ is_ncc_goods của Loại kho): đoạn 4 QR = MÃ NCC (không phải Máy) → lưu vào ncc_id.
    const isNccGoods = await isNccGoodsCategory(((order as any).material?.category ?? '') as string, (order as { warehouse_id?: string | null }).warehouse_id ?? null)

    let resolvedNcc: string | null = ncc_override ?? (order as { ncc_id?: string | null }).ncc_id ?? null
    let resolvedShelf: number | null = (shelf_override != null && Number(shelf_override) > 0) ? Number(shelf_override) : null
    // Chưa có NCC & là hàng NCC → resolve từ đoạn 4 QR (chỉ tem V1 — tem V2 `;` không mang mã NCC)
    if (parsed.format === 'v1' && isNccGoods && !resolvedNcc && parsed.machine_code?.trim()) {
      const seg4 = safeFilterValue(parsed.machine_code.trim())
      const { data: co } = await supabase.from('TransportCompany')
        .select('id').eq('type', 'NCC')
        .or(`code.eq.${seg4},alias_codes.cs.{${seg4}}`).limit(1).maybeSingle()
      resolvedNcc = (co as { id?: string } | null)?.id ?? resolvedNcc
    }
    if (isTransfer && (!resolvedNcc || resolvedShelf == null)) {
      const { data: src } = await supabase.from('InventoryEntry')
        .select('ncc_id, shelf_life_days').eq('pallet_code', parsed.pallet_code)
        .or('ncc_id.not.is.null,shelf_life_days.not.is.null')
        .order('created_at', { ascending: false }).limit(1).maybeSingle()
      const s = src as { ncc_id?: string | null; shelf_life_days?: number | null } | null
      if (!resolvedNcc) resolvedNcc = s?.ncc_id ?? null
      if (resolvedShelf == null && s?.shelf_life_days != null && Number(s.shelf_life_days) > 0) resolvedShelf = Number(s.shelf_life_days)
    }

    // Cờ requires_ncc của Loại kho (user chốt 10/07): pallet tồn MỚI phải có NCC — chặn cứng.
    // Chuyển kho KHÔNG chặn (kế thừa từ pallet gốc ở trên, gốc không có thì thôi).
    const matCategory = ((order as any).material?.category ?? '') as string
    if (!isTransfer && !resolvedNcc && await categoryRequiresNcc(matCategory, (order as { warehouse_id?: string | null }).warehouse_id ?? null)) {
      return fail(res, 422, 'NCC_REQUIRED', `Loại kho "${matCategory}" bắt buộc chọn NCC — chọn NCC ở panel quét rồi lưu lại`)
    }

    // Tem V2 (`;`) mang sẵn QA trên tem (1=OK, khác=X) → tự gán khi operator không chọn tay.
    // User chốt 07/07: QA=0 (X) VẪN CHO NHẬP — chỉ gán trạng thái, không chặn.
    let resolvedQa: string | null = qa_status_id ?? null
    // Phiếu trả bật công tắc giữ QA ⇒ mặc định 'X' (người quét chọn tay vẫn thắng)
    if (!resolvedQa && ret?.qa_hold) resolvedQa = await returnHoldQaId()
    if (!resolvedQa && parsed.qa_ok !== null) {
      const { data: qa } = await supabase.from('QAStatus').select('id')
        .eq('code', parsed.qa_ok ? 'OK' : 'X').maybeSingle()
      resolvedQa = (qa as { id?: string } | null)?.id ?? null
    }

    // QUY TẮC CẤT HÀNG (20260815d/e) — chặn ở CỬA GHI, không phải ở dropdown: lọc trên picker chỉ
    // là gợi ý, gọi thẳng API vẫn cất được. Đây là điểm DUY NHẤT trong luồng nhập biết đủ NSX/HSD
    // của pallet nên cũng là nơi duy nhất kết luận được luật trộn date.
    const put = await guardPutaway({
      warehouseId: orderWarehouseId,
      locationId:  location_id,
      incoming: {
        material_id:     material.id,
        ncc_id:          resolvedNcc,
        production_date: parsed.production_date ?? null,
        import_date:     vnDate(),   // = import_date của dòng tồn sắp ghi (kho FIFO / LIFO so trộn date theo ngày nhập, 18/11)
        expiry_date:     parsed.expiry_date ?? null,
        shelf_life_days: resolvedShelf,
      },
      overrideReason: req.body.putaway_override_reason,
      canOverride: canPutawayOverride(req),
      // Dùng lại 2 dòng đã nạp ở Promise.all phía trên — quét là đường ghi nóng nhất, pool
      // PostgREST chỉ ~10 khe nên mỗi request thừa ở đây làm chậm CẢ APP.
      loc: location as PutawayLocRow,
      material: material as MaterialShelfInfo,
    })
    if (put.error) return fail(res, put.error.code === 'FORBIDDEN' ? 403 : 422, put.error.code, put.error.message)

    const entryObj = {
      id:              randomUUID(),
      pallet_code:     parsed.pallet_code,
      ...put.trace,
      location_id,
      warehouse_id:    orderWarehouseId,   // set để unique (warehouse_id, pallet_code) hoạt động (no-QR cùng mã ở nhiều kho vẫn OK)
      material_id:     material.id,
      manufacturer_id: manufacturer?.id ?? null,
      nmsx:               parsed.manufacturer_code || null,   // đoạn 6 QR (B/D/O) = NMSX (hàng NCC = nơi nhận đầu tiên)
      cycle:              parsed.cycle || null,
      machine_code:       isNccGoods ? null : (parsed.machine_code || null),   // hàng NCC: đoạn 4 là mã NCC → vào ncc_id, không phải máy
      pallet_sequence_no: parsed.pallet_sequence_no,
      stack_layer:        stackLayerNum,
      cartons_imported,
      cartons_remaining:  cartons_imported,
      production_date:    parsed.production_date,
      qa_status_id:       resolvedQa,
      batch:              parsed.batch,                                                        // tem V2: mã lô nguyên văn
      expiry_date:        parsed.expiry_date ? parsed.expiry_date.toISOString().slice(0, 10) : null,  // tem V2: HSD tường minh (Date UTC từ thành phần — không lệch ngày)
      import_order_id:    order_id,
      created_by:         resolveActorId(req, employee_id),
      updated_by:         resolveActorId(req, employee_id),
      status:             'IN_STOCK',
      ncc_id:             resolvedNcc,
      shelf_life_days:    resolvedShelf,
      import_date:        vnDate(),
      update_date:        vnDate(),
      created_at:         new Date().toISOString(),
      updated_at:         new Date().toISOString(),
    }

    // NGUYÊN TỬ: RPC khóa dòng Location → đếm sức chứa/kiểm tầng dưới DƯỚI LOCK → insert cùng transaction.
    // Chống đua quá-tải khi nhiều người quét cùng 1 vị trí (check-rồi-insert cũ có thể vượt max). Loại tồn=0 khớp preview/move.
    let entry: unknown = null
    const { data: rpcRes, error: rpcErr } = await supabase.rpc('scan_insert_pallet', {
      p_entry: entryObj, p_location_id: location_id, p_stack_layer: stackLayerNum,
      // "Tối đa N mã / vị trí" là ĐẾM trên tài nguyên dùng chung ⇒ phải chốt DƯỚI ROW-LOCK, không
      // thể tin phép kiểm ở backend (đo 15/08: 6 lượt đồng thời vào ô giới hạn 1 mã → lọt 3 mã).
      // NULL khi luật tắt HOẶC đã được duyệt vượt rào — backend vẫn là nơi quyết định.
      // Chỉ chốt dưới row-lock khi luật này ở mức BẮT BUỘC — mức Cảnh báo thì backend đã nói ra rồi,
      // RPC mà vẫn chặn là mức "cảnh báo" hoá ra chặn cứng.
      p_max_materials: (putawayEnforces(put.rules, 'MAX_MATERIALS') && !put.trace.putaway_override_reason)
        ? put.max_materials : null,
      // Chỉ pallet MỚI của chính phiếu (cộng dồn tem còn tồn đi nhánh khác) — null = không chặn.
      p_max_total: overCap,
    })
    if (!rpcErr) {
      const parts = String(rpcRes ?? '').split('|')
      switch (parts[0]) {
        case 'OVER_PLAN': return fail(res, 422, 'OVER_PLAN', overMsg(Number(parts[1])))
        case 'NOLOC':   return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy vị trí')
        case 'MAXMAT':  return fail(res, 422, 'PUTAWAY_VIOLATION',
          `Vị trí ${location.location_code} đang có ${parts[1]} mã, kho giới hạn ${parts[2]} mã cho một vị trí. Kho yêu cầu cất đúng quy tắc — cần người có quyền duyệt cất khác quy tắc.`)
        case 'FULL':    return fail(res, 422, 'LOCATION_FULL',
          `Vị trí ${location.location_code} đã đầy (${parts[1]}/${parts[2]} pallet). Chọn tầng chồng (layer 2/3) hoặc vị trí khác.`
          + await freeSlotHint({ warehouseId: orderWarehouseId, fullLocationId: location_id, category: material.category,
            incoming: { material_id: material.id, ncc_id: resolvedNcc, production_date: parsed.production_date, import_date: vnDate(), expiry_date: parsed.expiry_date, shelf_life_days: resolvedShelf } }))
        case 'NO_BASE': return fail(res, 422, 'NO_BASE_LAYER', `Không có pallet tầng ${stackLayerNum - 1} tại vị trí này để chồng lên`)
        case 'DUP':     return fail(res, 409, 'DUPLICATE_PALLET', 'Pallet đã tồn tại trong hệ thống')
      }
      const { data: e } = await supabase.from('InventoryEntry').select(ENTRY_SELECT).eq('id', parts[1]).single()
      entry = e
    } else {
      // RPC vắng mặt ⇒ BÁO LỖI, KHÔNG tự đi đường vòng. Nhánh dự phòng cũ (check-rồi-insert) không
      // nguyên tử VÀ không chốt được luật "tối đa N mã/vị trí" dưới row-lock — nó cứu được tính năng
      // nhưng lại lặng lẽ tắt 2 lớp bảo vệ, đúng kiểu lỗi không ai nhìn thấy. Cùng cách xử như
      // slottingController.scanMove.
      if (isMissingRpc(rpcErr))
        return fail(res, 503, 'NOT_READY', 'Chưa apply RPC scan_insert_pallet')
      return fail(res, rpcErr)
    }

    // Persist vị trí "hiện tại" của phiếu = vị trí vừa quét + ghi lịch sử khi đổi (quyền scan)
    if (location_id !== (order as any).location_id) {
      await supabase.from('ProductionImport').update({
        location_id,
        location_history: appendLocHistory(order, location.location_code, 'scan', req.user),
        updated_at: new Date().toISOString(),
      }).eq('id', order_id)
    }

    const warnings: string[] = []
    // Tem đang tồn ở KHO KHÁC (22/12): nhập được (mã tem duy nhất theo kho) nhưng phải nói ra — hàng thường đi qua chuyển kho, không nhập lại.
    // Phiếu chuyển kho / trả về thì chuyện này là bình thường.
    if (!isTransfer && ((dupResult.data ?? []) as unknown as { location: { warehouse_id: string | null } | null }[]).some(e => e.location?.warehouse_id && e.location.warehouse_id !== orderWarehouseId))
      warnings.push(`Tem ${parsed.pallet_code} đang CÒN TỒN ở kho khác — kiểm lại, hàng có thể bị tính hai lần`)
    if (parsed.production_date && parsed.production_date.toISOString().slice(0, 10) > vnDate())
      warnings.push('NSX trên tem là ngày tương lai — kiểm lại tem')
    if (ret) {
      const { warn: w } = await logReturnScan({ return_id: ret.id, import_order_id: order_id, entry_id: (entry as { id?: string } | null)?.id ?? null, source_pallet_code: parsed.pallet_code, merged: false, qty_base: cartons_imported, actor: resolveActorId(req, employee_id), trip: retTrip })
      if (w) warnings.push(w)
    }
    // QUÉT NHẬP KHÔNG CẢNH BÁO QUY TẮC CẤT (user chốt 18/08). Chỗ QUYẾT ĐỊNH nơi cất là lúc CHỌN
    // VỊ TRÍ (tạo phiếu / đổi vị trí / picker trong màn quét) — cả 3 cửa đó đều đã gác và đều nói
    // ra khi lệch. Tới lượt quét thì hoặc đã bị chặn (kho bật bắt buộc → 422 ở guardPutaway phía
    // trên), hoặc vị trí đã được chấp nhận ⇒ nhắc lại mỗi tem chỉ dạy người quét bấm bỏ qua cảnh
    // báo. Vết `put.trace` VẪN ghi vào InventoryEntry để báo cáo tuân thủ không mất mẫu số.
    if (!manufacturer && parsed.manufacturer_code) {
      // Chỉ cảnh báo khi đoạn 6 KHÔNG khớp cả Nhà sản xuất lẫn mã NMSX kho (Warehouse.nmsx_code) — vd "B" = Kho Ba Vì là hợp lệ
      const isWhNmsx = (((await whNmsxP).data ?? []) as { id: string }[]).length > 0
      if (!isWhNmsx) warnings.push(`NMSX "${parsed.manufacturer_code}" chưa có trong hệ thống – đã bỏ qua`)
    }
    if (cartons_imported === 0) {
      warnings.push('Số thùng/pallet chưa được cấu hình cho hàng hóa này – đã nhập 0')
    }
    // Cảnh báo khi KHÔNG xác định được shelflife thực: mã hàng CÓ ngoại lệ nhưng pallet ra HSD mặc định.
    // Tem V2 mang HSD tường minh (expiry_date) → %Date dùng HSD thật, KHÔNG cảnh báo.
    const matOverrides = ((material as { supplier_shelf_life_overrides?: { transport_company_id: string; shelf_life_days: number }[] | null }).supplier_shelf_life_overrides) ?? []
    if (!parsed.expiry_date && resolvedShelf == null && matOverrides.length > 0) {
      const matchCount = resolvedNcc ? matOverrides.filter(o => o.transport_company_id === resolvedNcc).length : 0
      if (!resolvedNcc) {
        warnings.push('Chưa xác định NCC – HSD/%Date dùng mặc định. Chọn NCC nếu cần đúng hạn theo NCC.')
      } else if (matchCount > 1) {
        warnings.push('NCC này có nhiều shelflife – chưa chọn lô nên HSD/%Date dùng mặc định. Chọn đúng shelflife (số ngày).')
      }
    }

    // ĐỐI CHIẾU SỔ ĐÓNG GÓI: RULE user chốt 13/08 (vòng 3) — "CÓ trong sổ mà chưa nhập tồn → cảnh báo
    // Ở SỔ ĐÓNG GÓI (rule PACKING_UNRECEIVED, alertScanner); KHÔNG có trong sổ thì KHÔNG SAO."
    // ⇒ nhập kho KHÔNG cảnh báo pallet ngoài sổ (đã thử rồi gỡ: NCC/trung chuyển/hàng return
    // nhập cùng mã là hợp lệ, mọi biến thể gate đều còn ca báo oan — QA 22 [18] gác chiều KHÔNG bắn).

    emitInboundChanged()
    await respond({ entry, warnings })
  } catch (e) { console.error(e); failAny(res, e) }
}

// ─── Manual scan (POSM / Loscam) — no QR format, location optional ───────────

export async function scanManual(req: Request, res: Response) {
  try {
    if (!requireBaseQty(req, res)) return   // BASE UNIT: chặn payload bundle cũ (thùng thập phân)
    if (!(await guardInboundScope(req, res, req.params.id))) return
    const { id: order_id } = req.params
    const { cartons, employee_id, production_date } = req.body

    if (!cartons && cartons !== 0) return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu số thùng')

    const { data: order } = await supabase
      .from('ProductionImport')
      .select('id, status, source_type, return_id, material_id, warehouse_id, warehouse_type, planned_cartons, posm_entry_id, posm_cartons, ncc_id, transfer_production_date, material:Material!material_id(material_code, category, base_unit, entry_unit, units_per_carton)')
      .eq('id', order_id).maybeSingle()
    if (!order)                  return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy phiếu nhập')
    if (order.status !== 'OPEN') return fail(res, 400, 'ORDER_CLOSED', 'Phiếu nhập không còn ở trạng thái mở')
    if (!order.material_id)      return fail(res, 400, 'NO_MATERIAL', 'Phiếu nhập chưa có hàng hóa')

    // BASE UNIT: cartons từ FE = SỐ BASE — mã có entry phải là số nguyên
    {
      const ie = qtyIntegerError(Number(cartons), (order as any).material as MatUnits)
      if (ie) return fail(res, 422, 'VALIDATION_ERROR', ie)
    }

    // Cờ requires_ncc của Loại kho: lưu thủ công (no-QR — entry pool không mang NCC riêng)
    // → NCC phải có ở cấp PHIẾU (ProductionImport.ncc_id). Thiếu → chặn cứng (user chốt 10/07).
    const manualCategory = ((order as any).material?.category ?? '') as string
    const isReturn = (order as { source_type?: string }).source_type === 'RETURN'   // hàng trả về: NCC đã có từ lúc nhập gốc, không bắt lại
    if (!isReturn && !(order as any).ncc_id && await categoryRequiresNcc(manualCategory, (order as { warehouse_id?: string | null }).warehouse_id ?? null)) {
      return fail(res, 422, 'NCC_REQUIRED', `Loại kho "${manualCategory}" bắt buộc có NCC — sửa phiếu nhập, chọn NCC rồi lưu lại`)
    }

    // 1 lần mỗi phiếu — enforce qua posm_entry_id (trừ khi entry bị xóa)
    if ((order as any).posm_entry_id) {
      const { data: existingPosmEntry } = await supabase
        .from('InventoryEntry').select('id').eq('id', (order as any).posm_entry_id).maybeSingle()
      if (existingPosmEntry) {
        return fail(res, 409, 'ALREADY_SAVED', 'Phiếu nhập này đã được lưu thủ công rồi')
      }
      // Entry đã bị xóa → cho phép scan lại, sẽ ghi đè posm_entry_id ở cuối
    }

    const now = new Date().toISOString()
    const cartonsNum = Number(cartons)
    if (!Number.isFinite(cartonsNum) || cartonsNum < 0) return fail(res, 400, 'VALIDATION_ERROR', 'Số lượng phải là số không âm')
    const warehouseId = (order as { warehouse_id?: string | null }).warehouse_id ?? null
    // Nhập vượt kế hoạch (26/11, cờ 2 tầng) — cùng luật cửa quét tem; phiếu trả về có luật hàng THỪA riêng
    if (!isReturn) {
      const opErr = await overPlanError({
        warehouseId, category: (order as { warehouse_type?: string | null }).warehouse_type ?? manualCategory,
        planned: (order as { planned_cartons?: number | null }).planned_cartons, received: () => receivedOfOrder(order_id), qtyIn: cartonsNum,
        materialCode: ((order as { material?: { material_code?: string } | null }).material)?.material_code, mat: (order as { material?: MatUnits | null }).material ?? null,
      })
      if (opErr) return fail(res, 422, 'OVER_PLAN', opErr)
    }
    // Phiếu trả theo chuyến: phần vượt "đã xuất − đã nhận về" của mã trên chuyến = HÀNG THỪA (đếm TRƯỚC khi ghi)
    const retHeadM = isReturn ? await returnHead((order as { return_id?: string | null }).return_id) : null
    // Phiếu chưa lưu lần nào còn hiệu lực (chốt ở trên) ⇒ dòng sổ không-tem còn sót là của lần lưu đã mất pallet: dọn trước khi đếm
    const returnIdM = (order as { return_id?: string | null }).return_id ?? null
    if (isReturn && returnIdM)
      await resyncReturnScan({ orderId: order_id, returnId: returnIdM, materialId: order.material_id, entryId: null, qtyBase: 0, actor: resolveActorId(req, employee_id) })
    const roomM = retHeadM?.gdo_id ? await tripMaterialRoom(retHeadM.gdo_id, order.material_id) : null

    // Tồn gộp THEO NSX (kho QTY_DATE, hoặc kho QR bật "Hàng không tem theo NSX" — 26/11, `noQrPoolPolicy`): pool tách
    // theo NSX. Ưu tiên body production_date (người nhận SỬA được NSX khi tem thực tế lệch dữ liệu quét) → fallback NSX
    // của PHIẾU (transfer_production_date — kế thừa từ tem quét xuất, bulk "Nhận đủ theo xuất" không gửi body).
    // Không có cả hai → 422. Còn lại: 1 dòng / (kho, mã), không NSX.
    const pool = await noQrPoolPolicy(warehouseId, manualCategory)
    const phieuNsx = ((order as { transfer_production_date?: string | null }).transfer_production_date ?? '').slice(0, 10)
    const bodyNsx = String(production_date ?? '').slice(0, 10)
    const prodDate = pool.byDate ? (/^\d{4}-\d{2}-\d{2}$/.test(bodyNsx) ? bodyNsx : phieuNsx) : ''
    if (pool.byDate && !/^\d{4}-\d{2}-\d{2}$/.test(prodDate)) {
      return fail(res, 422, 'NSX_REQUIRED', nsxRequiredMessage(pool))
    }
    if (pool.byDate && prodDate > vnDate()) {
      return fail(res, 422, 'NSX_FUTURE', `NSX ${prodDate} là ngày tương lai — kiểm tra lại ngày sản xuất trên bao bì`)
    }

    // Mã không-QR: 1 entry shared cho mỗi (kho, vật tư), pallet_code = mã hàng.
    // (Tồn gộp theo NSX: 1 entry / (kho, vật tư, NSX) — nhiều dòng active cùng mã, khác production_date.)
    // Đóng góp của từng phiếu lưu ở ProductionImport.posm_cartons (detail hiển thị đúng phần của phiếu).
    const sharedPalletCode = ((order as any).material as any)?.material_code
      ?? `POSM-${order.material_id.replace(/-/g, '').slice(0, 12)}`

    // Ba bước (22/12 — bấm đúp "Xác nhận" từng cộng tồn hai lần mà phiếu chỉ ghi một):
    //   (1) tìm-hoặc-tạo dòng tồn chung (1 dòng / (kho, mã[, NSX]), pallet_code = mã hàng) — chưa cộng số;
    //   (2) GIỮ PHIẾU bằng ghi có điều kiện "posm_entry_id vẫn như lúc đọc" — chỉ một lời gọi qua, lời gọi trùng nhận 409;
    //   (3) cộng số vào dòng tồn chung bằng CAS (nhiều phiếu cùng (kho, mã) cộng song song không mất phần nhau).
    const actorId = resolveActorId(req, employee_id)
    let target: { id: string; created: boolean } | null = null
    for (let attempt = 0; attempt < 15 && !target; attempt++) {
      // Theo NSX: lọc ĐÚNG NSX ngay từ DB (kho tích lũy 1 dòng/NSX — tránh kéo cả trăm dòng + cap 1000)
      let candQ = supabase
        .from('InventoryEntry')
        .select('id, warehouse_id, location:Location!location_id(warehouse_id)')
        .eq('pallet_code', sharedPalletCode)
        .in('status', ['IN_STOCK', 'PARTIAL', 'LOOSE_PICKING'])
      if (pool.byDate) candQ = candQ.eq('production_date', `${prodDate}T00:00:00`)
      const { data: candidates } = await candQ
      const existingPallet = ((candidates ?? []) as unknown as Array<{ id: string; warehouse_id: string | null; location: { warehouse_id: string | null } | null }>)
        .find(e => (e.warehouse_id ?? e.location?.warehouse_id) === warehouseId) ?? null
      if (existingPallet) { target = { id: existingPallet.id, created: false }; break }
      const { data: newEntry, error: insErr } = await supabase
        .from('InventoryEntry')
        .insert({
          id:                randomUUID(),
          pallet_code:       sharedPalletCode,
          location_id:       null,
          warehouse_id:      warehouseId,
          material_id:       order.material_id,
          production_date:   prodDate ? `${prodDate}T00:00:00` : null,
          cartons_imported:  0,
          cartons_remaining: 0,
          stack_layer:       1,
          import_order_id:   order_id,
          created_by:        actorId,
          updated_by:        actorId,
          status:            'IN_STOCK',
          import_date:       vnDate(),
          update_date:       vnDate(),
          created_at:        now,
          updated_at:        now,
        })
        .select('id')
        .single()
      if (!insErr) { target = { id: newEntry.id, created: true }; break }
      if (insErr.code !== '23505') throw insErr
      // 23505: phiếu khác vừa tạo dòng chung → jitter rồi đọc lại
      await new Promise(r => setTimeout(r, 10 + Math.floor(Math.random() * (30 + attempt * 20))))
    }
    if (!target) return fail(res, 409, 'STOCK_CHANGED', 'Tồn POSM đang bận (nhiều người lưu) — thử lại')
    const dropEmptyNew = async () => {
      if (target?.created) await supabase.from('InventoryEntry').delete().eq('id', target.id).eq('cartons_imported', 0)
    }

    // (2) Giữ phiếu — imported_by = người quét thực tế (detail hiển thị đúng người/giờ của phiếu này)
    const prevPosm = ((order as { posm_entry_id?: string | null }).posm_entry_id) ?? null
    const orderPatch: Record<string, unknown> = { posm_entry_id: target.id, posm_cartons: cartonsNum, updated_at: now }
    if (employee_id) orderPatch.imported_by = employee_id
    // Đồng bộ nhãn NSX của phiếu = NSX thực lưu (người nhận sửa NSX / phiếu chưa gắn NSX gõ tay)
    if (pool.byDate && prodDate && prodDate !== phieuNsx) orderPatch.transfer_production_date = prodDate
    let claimQ = supabase.from('ProductionImport').update(orderPatch).eq('id', order_id).eq('status', 'OPEN')
    claimQ = prevPosm ? claimQ.eq('posm_entry_id', prevPosm) : claimQ.is('posm_entry_id', null)
    const { data: claimed, error: claimErr } = await claimQ.select('id')
    if (claimErr) { await dropEmptyNew(); throw claimErr }
    if (!claimed?.length) {
      await dropEmptyNew()
      return fail(res, 409, 'ALREADY_SAVED', 'Phiếu nhập này vừa được lưu thủ công (bấm hai lần?) — tải lại để xem số đã lưu')
    }

    // (3) Cộng số vào dòng tồn chung — CAS "số còn vẫn như lúc đọc"
    let entryId: string | null = null
    for (let attempt = 0; attempt < 15 && !entryId; attempt++) {
      const { data: cur } = await supabase.from('InventoryEntry')
        .select('cartons_remaining, cartons_imported').eq('id', target.id).maybeSingle()
      if (!cur) break
      const before = Number(cur.cartons_remaining)
      const { data: upd, error: updErr } = await supabase
        .from('InventoryEntry')
        .update({
          cartons_remaining: before + cartonsNum,
          cartons_imported:  Number(cur.cartons_imported) + cartonsNum,
          warehouse_id:      warehouseId,
          update_date:       vnDate(),
          updated_at:        now,
          updated_by:        actorId,
        })
        .eq('id', target.id).eq('cartons_remaining', before).select('id')
      if (updErr) throw updErr
      if (upd?.length) { entryId = target.id; break }
      await new Promise(r => setTimeout(r, 10 + Math.floor(Math.random() * (30 + attempt * 20))))
    }
    if (!entryId) {
      // Không cộng được ⇒ nhả phiếu về như cũ để người dùng bấm lại
      await supabase.from('ProductionImport').update({ posm_entry_id: prevPosm, posm_cartons: (order as { posm_cartons?: number | null }).posm_cartons ?? null, updated_at: new Date().toISOString() })
        .eq('id', order_id).eq('posm_entry_id', target.id)
      await dropEmptyNew()
      return fail(res, 409, 'STOCK_CHANGED', 'Tồn POSM đang bận (nhiều người lưu) — thử lại')
    }

    // Trả entry đã cập nhật
    const { data: entry } = await supabase
      .from('InventoryEntry').select(ENTRY_SELECT).eq('id', entryId).single()

    // Phiếu trả (mã không theo QR): sổ nhận trả không có tem gốc. Pool chung nên KHÔNG gắn QA giữ (giữ cả pool) — FE nói rõ.
    const retWarn = isReturn && (order as { return_id?: string | null }).return_id
      ? (await logReturnScan({ return_id: (order as { return_id: string }).return_id, import_order_id: order_id, entry_id: null, source_pallet_code: null, merged: true, qty_base: cartonsNum, actor: resolveActorId(req, employee_id), room: roomM })).warn
      : null
    const surplusM = roomM == null ? 0 : Math.max(0, cartonsNum - roomM)
    emitInboundChanged()
    ok(res, { entry, warnings: [
      ...(surplusM > 0 ? [`${qtyLabel(surplusM, (order as { material?: MatUnits | null }).material ?? undefined)} vượt số đã xuất trên chuyến — ghi là hàng THỪA.`] : []),
      ...(retWarn ? [retWarn] : []),
    ] })
  } catch (e) { console.error(e); failAny(res, e) }
}

// ─── Update a pallet entry ───────────────────────────────────

export async function updateEntry(req: Request, res: Response) {
  try {
    if (!requireBaseQty(req, res)) return   // BASE UNIT: chặn payload bundle cũ (thùng thập phân)
    if (!(await guardInboundScope(req, res, req.params.id))) return
    const { id: order_id, entryId } = req.params
    const { cartons_imported, stack_layer, employee_id } = req.body

    const [{ data: order }, { data: entry }] = await Promise.all([
      supabase.from('ProductionImport')
        .select('status, warehouse_id, warehouse_type, source_type, return_id, material_id, planned_cartons, posm_entry_id, posm_cartons, created_by, imported_by, import_date, created_at, material:Material!material_id(material_code, category, base_unit, entry_unit, units_per_carton)')
        .eq('id', order_id).maybeSingle(),
      supabase.from('InventoryEntry')
        .select('id, import_order_id, created_by, import_date, created_at, status, cartons_reserved, adjustment_qty, cartons_imported, cartons_remaining, material:Material!material_id(base_unit, entry_unit, units_per_carton)')
        .eq('id', entryId).maybeSingle(),
    ])
    if (!order)                  return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy phiếu nhập')
    if (order.status !== 'OPEN') return fail(res, 400, 'ORDER_CLOSED', 'Phiếu nhập đã đóng')
    if (!entry)                  return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy pallet')
    const entryMat = (entry as unknown as { material: MatUnits | null }).material

    // BASE UNIT: cartons_imported từ FE = SỐ BASE — mã có entry phải là số nguyên
    if (cartons_imported !== undefined) {
      // Số nhập ÂM / không phải số: đo 06/09 cửa này nhận thẳng `-5` và ghi vào DB (API trả 200).
      // Pallet mang số nhập âm làm hỏng mọi phép cộng tồn phía sau mà không có lỗi nào nổi lên.
      const n = Number(cartons_imported)
      if (!Number.isFinite(n) || n < 0)
        return fail(res, 422, 'VALIDATION_ERROR', 'Số lượng nhập phải là số không âm')
      // Pallet có tem mà số 0 = pallet ma chiếm chỗ trong ô (22/12) — nhập nhầm thì xoá pallet
      if (n === 0 && (order as { posm_entry_id?: string | null }).posm_entry_id !== entryId)
        return fail(res, 422, 'VALIDATION_ERROR', 'Số lượng phải lớn hơn 0 — nhập nhầm pallet thì bấm Xoá pallet')
      const ie = qtyIntegerError(n, entryMat as MatUnits)
      if (ie) return fail(res, 422, 'VALIDATION_ERROR', ie)
    }

    if (stack_layer !== undefined && !(Number.isInteger(Number(stack_layer)) && Number(stack_layer) >= 1 && Number(stack_layer) <= 20))
      return fail(res, 422, 'VALIDATION_ERROR', 'Tầng chồng phải là số nguyên từ 1')

    // posm_entry_id chỉ được set bởi scanManual (chỉ dùng cho mã no_qr_tracking) → đây chính là phân biệt theo no-QR
    const isNoQrShared = (order as any).posm_entry_id === entryId
    if (!isNoQrShared && entry.import_order_id !== order_id)
      return fail(res, 400, 'ENTRY_NOT_IN_ORDER', 'Pallet không thuộc phiếu nhập này')

    const hasForceEdit = hasPerm(req, 'inbound', 'force_edit_pallet')
    const permTarget = isNoQrShared
      ? [{ created_by: (order as any).imported_by ?? (order as any).created_by ?? null, import_date: (order as any).import_date as string | null, created_at: (order as any).created_at as string }]
      : [entry]
    const perm = await checkDeletePermission(actorUuid(req), permTarget, hasForceEdit)
    if (!perm.allowed) return fail(res, 403, 'FORBIDDEN', perm.reason!)

    // IN-04 (14/12): sửa TĂNG số nhập cũng là nhận thêm hàng ⇒ cùng luật "Chặn nhập vượt kế hoạch" với
    // cửa quét tem / nhập tay (services/inboundOverPlan). Phiếu trả về có luật hàng THỪA riêng nên bỏ qua.
    if (cartons_imported !== undefined && (order as { source_type?: string | null }).source_type !== 'RETURN') {
      const oldQty = isNoQrShared && (order as { posm_cartons?: number | null }).posm_cartons != null
        ? Number((order as { posm_cartons?: number | null }).posm_cartons) : Number(entry.cartons_imported ?? 0)
      const delta = Math.max(0, Number(cartons_imported)) - oldQty
      if (delta > 0) {
        const om = (order as { material?: (MatUnits & { material_code?: string | null; category?: string | null }) | null }).material ?? null
        const opErr = await overPlanError({
          warehouseId: order.warehouse_id, category: (order as { warehouse_type?: string | null }).warehouse_type ?? om?.category ?? null,
          planned: (order as { planned_cartons?: number | null }).planned_cartons, received: () => receivedOfOrder(order_id), qtyIn: delta,
          materialCode: om?.material_code ?? null, mat: om,
        })
        if (opErr) return fail(res, 422, 'OVER_PLAN', opErr)
      }
    }

    const nowTs = new Date().toISOString()
    // Phiếu trả về: sửa số ⇒ sổ nhận trả theo cùng số (resyncReturnScan)
    const syncReturn = async (qtyBase: number) => {
      const o = order as { return_id?: string | null; source_type?: string | null; material_id?: string | null }
      if (o.source_type === 'RETURN' && o.return_id)
        await resyncReturnScan({ orderId: order_id, returnId: o.return_id, materialId: o.material_id ?? null, entryId: isNoQrShared ? null : entryId, qtyBase, actor: resolveActorId(req, employee_id) })
    }

    if (isNoQrShared) {
      // Sửa đóng góp no-QR → cộng/trừ delta vào entry chung (cho phép kể cả khi PARTIAL)
      if (cartons_imported === undefined) { emitInboundChanged(); return ok(res, entry) }
      const oldContribution = (order as any).posm_cartons != null ? Number((order as any).posm_cartons) : Number(entry.cartons_imported)
      const newContribution = Math.max(0, Number(cartons_imported))
      const delta = newContribution - oldContribution
      // Entry POSM dùng chung nhiều phiếu → cộng/trừ delta NGUYÊN TỬ (CAS trên cartons_remaining + jitter),
      // đọc lại số mới mỗi lần trượt. Ghi mù sẽ mất cập nhật khi phiếu khác cũng đang sửa/lưu cùng entry.
      let updatedEntry: any = null
      let stockBefore = 0   // tồn NGAY TRƯỚC lần ghi thành công — ENTRY_SELECT không mang cartons_remaining, suy từ dòng trả về là NaN (C233)
      for (let attempt = 0; attempt < 15; attempt++) {
        const { data: cur } = await supabase.from('InventoryEntry')
          .select('cartons_remaining, cartons_imported, cartons_reserved, status').eq('id', entryId).maybeSingle()
        if (!cur) return fail(res, 404, 'NOT_FOUND', 'Pallet không còn tồn tại')
        const before = Number(cur.cartons_remaining)
        const newRemaining = before + delta
        const newImported = Number(cur.cartons_imported) + delta
        // 25/11 (rà soát MES): tổng nhập của dòng chung không được âm (dòng từng được điều chỉnh tăng ở Tồn kho)
        if (newImported < 0) return fail(res, 400, 'INVENTORY_CHANGED', 'Dòng tồn chung không còn đủ số nhập để giảm tới mức này — kiểm lại số đã nhập / điều chỉnh tồn')
        // Không cho giảm xuống dưới phần đã xuất/giữ cho đơn xuất
        if (newRemaining < Number(cur.cartons_reserved ?? 0))
          return fail(res, 400, 'INVENTORY_CHANGED', 'Một phần hàng đã xuất hoặc đang được giữ — không thể giảm xuống mức này')
        const { data: upd, error } = await supabase
          .from('InventoryEntry')
          // 25/11 (X5 rà soát MES): tính lại trạng thái — dòng đã EXPORTED được cộng thêm phải về PARTIAL / IN_STOCK, nếu không cửa
          // cấp NVL vào mẻ (lọc IN_STOCK / PARTIAL) không thấy phần mới nhập. MỘT luật: inventoryEntryStatus (= SQL inventory_entry_status)
          .update({ cartons_imported: newImported, cartons_remaining: newRemaining,
            status: inventoryEntryStatus(cur.status, newRemaining, newImported, cur.cartons_reserved), update_date: vnDate(), updated_at: nowTs })
          .eq('id', entryId).eq('cartons_remaining', before).select(ENTRY_SELECT)
        // hồi dòng EXPORTED trong khi phiếu sau đã tạo dòng mới cùng mã ⇒ chỉ mục duy nhất của dòng đang dùng chặn (23505)
        if (error?.code === '23505') return fail(res, 409, 'POOL_ROW_REPLACED', 'Mã này đã có dòng tồn mới (phiếu nhập sau tạo) — sửa số ở phiếu mới nhất hoặc điều chỉnh tồn ở Tồn kho')
        if (error) throw error
        if (upd?.length) { updatedEntry = upd[0]; stockBefore = before; break }
        await new Promise(r => setTimeout(r, 10 + Math.floor(Math.random() * (30 + attempt * 20))))
      }
      if (!updatedEntry) return fail(res, 409, 'STOCK_CHANGED', 'Tồn POSM đang bận (nhiều người sửa) — thử lại')
      const { error: cErr } = await supabase.from('ProductionImport').update({ posm_cartons: newContribution, updated_at: nowTs }).eq('id', order_id)
      if (cErr) throw cErr
      emitInboundChanged()
      if (delta !== 0) await logEntryChanges([{ entry_id: entryId, before: stockBefore, after: stockBefore + delta,
        note: `Sửa số nhập của phiếu: ${qtyLabel(oldContribution, entryMat)} → ${qtyLabel(newContribution, entryMat)}` }],
        { actor_id: actorUuid(req), actor_name: req.user?.name ?? null }, 'PATCH /wms/inbound-orders/entries')
      await syncReturn(newContribution)
      // Trả về đóng góp của phiếu (không phải tổng entry chung) để detail hiển thị đúng
      return ok(res, { ...updatedEntry, cartons_imported: newContribution, cartons_remaining: newContribution })
    }

    // Pallet QR thường: phải còn nguyên IN_STOCK, chưa xuất/giữ/điều chỉnh
    const inv = checkInventoryUnchanged([entry])
    if (!inv.allowed) return fail(res, 400, 'INVENTORY_CHANGED', inv.reason!)

    const patch: Record<string, unknown> = { updated_at: nowTs, update_date: vnDate() }
    // SỬA SỐ NHẬP PHẢI KÉO THEO SỐ TỒN (đo 06/09): trước đây chỉ ghi `cartons_imported`, nên sửa
    // 6.720 → 6.672 cho pallet CHƯA xuất lượt nào vẫn để tồn 6.720 ⇒ tồn LỚN HƠN số nhập, và số
    // dôi ra đó không đến từ đâu cả (staging đang có 2 dòng đúng dạng này). An toàn vì ngay trên
    // `checkInventoryUnchanged` đã bắt buộc pallet còn NGUYÊN (chưa xuất / chưa giữ chỗ / chưa
    // điều chỉnh) ⇒ tại đây luôn có tồn = số nhập, sửa số nhập tức là sửa cả hai.
    if (cartons_imported !== undefined) {
      patch.cartons_imported = Number(cartons_imported)
      patch.cartons_remaining = Number(cartons_imported)
    }
    if (stack_layer      !== undefined) patch.stack_layer = Number(stack_layer)

    let upd = supabase.from('InventoryEntry').update(patch).eq('id', entryId)
    // Sửa số = ghi đè số tồn ⇒ chỉ ghi khi pallet VẪN nguyên như lúc đọc (22/12, gói QA 88: người khác điều chỉnh +5 đúng lúc này thì +5 bị
    // xoá mất mà cả hai đều được báo thành công; quét xuất / soạn nhặt lẻ chen vào cũng vậy)
    if (cartons_imported !== undefined)
      upd = upd.eq('status', 'IN_STOCK').eq('cartons_remaining', Number(entry.cartons_remaining)).or('cartons_reserved.is.null,cartons_reserved.eq.0')
    const { data: updated, error } = await upd.select(ENTRY_SELECT).maybeSingle()
    if (error) throw error
    if (!updated) return cartons_imported !== undefined
      ? fail(res, 409, 'INVENTORY_CHANGED', 'Pallet vừa được người khác điều chỉnh, giữ hoặc xuất — tải lại rồi sửa')
      : fail(res, 404, 'NOT_FOUND', 'Không tìm thấy pallet')

    emitInboundChanged()
    if (cartons_imported !== undefined && Number(cartons_imported) !== Number(entry.cartons_imported))
      await logEntryChanges([{ entry_id: entryId, before: Number(entry.cartons_remaining), after: Number(cartons_imported),
        note: `Sửa số nhập: ${qtyLabel(Number(entry.cartons_imported), entryMat)} → ${qtyLabel(Number(cartons_imported), entryMat)}` }],
        { actor_id: actorUuid(req), actor_name: req.user?.name ?? null }, 'PATCH /wms/inbound-orders/entries')
    if (cartons_imported !== undefined) await syncReturn(Number(cartons_imported))
    ok(res, updated)
  } catch (e) { console.error(e); failAny(res, e) }
}

// ─── Permission helper ───────────────────────────────────────

// Chủ thể kiểm quyền là NGƯỜI ĐĂNG NHẬP (token), KHÔNG phải `employee_id` trong thân request (10/12, rà Gemini IN-01):
// bản cũ đọc body và "thiếu / không tìm thấy nhân viên ⇒ cho qua" ⇒ ai có delete_pallet bỏ trống employee_id là xoá được
// pallet của người khác, quá cửa sổ ngày. Quyền force_* đọc qua hasPerm (superadmin qua hết, cùng luật requirePerm).
export async function checkDeletePermission(
  employee_id: string | null,
  entries: { created_by: string | null; import_date: string | null; created_at: string }[],
  forceAllowed = false
): Promise<{ allowed: boolean; reason?: string }> {
  if (forceAllowed) return { allowed: true } // bypass creator/window check
  if (!employee_id) return { allowed: false, reason: 'Không xác định được người thao tác — đăng nhập lại rồi thử lại' }

  // Phải là NGƯỜI NHẬP + trong cửa sổ cho phép — số ngày = cờ `inbound_edit_window_days`
  // (mặc định 2; Cài đặt WMS › Hệ thống). Quá hạn = chứng từ đã chốt, cần quyền force_*.
  const windowDays = await getInboundEditWindowDays()
  const now = Date.now()
  for (const entry of entries) {
    if (entry.created_by !== employee_id) {
      return { allowed: false, reason: 'Bạn không có quyền xóa pallet của người khác' }
    }
    const importDate = utcMs(entry.import_date ?? entry.created_at)
    if ((now - importDate) / 86_400_000 > windowDays) {
      return { allowed: false, reason: `Chỉ có thể sửa/xóa pallet trong vòng ${windowDays} ngày sau khi nhập` }
    }
  }
  return { allowed: true }
}

// Đảm bảo tồn kho chưa bị thay đổi (xuất/điều chỉnh/đặt trước)
function checkInventoryUnchanged(
  entries: { status: string; cartons_reserved: number | null; adjustment_qty: number | null }[]
): { allowed: boolean; reason?: string } {
  for (const e of entries) {
    if (e.status !== 'IN_STOCK') {
      return { allowed: false, reason: 'Pallet đã được xuất hoặc thay đổi trạng thái trong tồn kho, không thể xóa' }
    }
    if ((e.cartons_reserved ?? 0) > 0) {
      return { allowed: false, reason: 'Pallet đang được đặt cho đơn xuất, không thể xóa' }
    }
    if (e.adjustment_qty != null && e.adjustment_qty !== 0) {
      return { allowed: false, reason: 'Pallet đã được điều chỉnh tồn kho, không thể xóa' }
    }
  }
  return { allowed: true }
}

// ─── Remove a single pallet entry ───────────────────────────

export async function removeEntry(req: Request, res: Response) {
  try {
    if (!(await guardInboundScope(req, res, req.params.id))) return
    const { id: order_id, entryId } = req.params
    const { employee_id } = req.body ?? {}

    const [{ data: order }, { data: entry }] = await Promise.all([
      supabase.from('ProductionImport')
        .select('status, warehouse_id, source_type, return_id, material_id, posm_entry_id, posm_cartons, created_by, imported_by, import_date, created_at')
        .eq('id', order_id).maybeSingle(),
      supabase.from('InventoryEntry')
        .select('id, import_order_id, created_by, import_date, created_at, status, cartons_reserved, adjustment_qty, cartons_imported, cartons_remaining')
        .eq('id', entryId).maybeSingle(),
    ])
    if (!order)                  return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy phiếu nhập')
    if (order.status !== 'OPEN') return fail(res, 400, 'ORDER_CLOSED', 'Phiếu nhập đã đóng')
    if (!entry)                  return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy pallet')

    // posm_entry_id chỉ được set bởi scanManual (chỉ dùng cho mã no_qr_tracking) → đây chính là phân biệt theo no-QR
    const isNoQrShared = (order as any).posm_entry_id === entryId
    // Pallet thường phải thuộc đúng phiếu; POSM shared thì entry chung (import_order_id = phiếu tạo) nên bỏ qua check này
    if (!isNoQrShared && entry.import_order_id !== order_id)
      return fail(res, 400, 'ENTRY_NOT_IN_ORDER', 'Pallet không thuộc phiếu nhập này')

    const hasForceDelete = hasPerm(req, 'inbound', 'force_delete_pallet')
    // POSM: quyền/giới hạn 2 ngày tính theo phiếu (người nhập phiếu), không theo người tạo entry chung
    const permTarget = isNoQrShared
      ? [{ created_by: (order as any).imported_by ?? (order as any).created_by ?? null, import_date: (order as any).import_date as string | null, created_at: (order as any).created_at as string }]
      : [entry]
    const perm = await checkDeletePermission(actorUuid(req), permTarget, hasForceDelete)
    if (!perm.allowed) return fail(res, 403, 'FORBIDDEN', perm.reason!)

    const nowTs = new Date().toISOString()

    if (isNoQrShared) {
      // Pool dùng chung: cho phép trừ kể cả khi entry đã PARTIAL (đã xuất 1 phần),
      // miễn phần còn trống (remaining - reserved) đủ để trừ đóng góp của phiếu.
      // Trừ NGUYÊN TỬ (CAS trên cartons_remaining + jitter — mirror updateEntry nhánh POSM):
      // ghi mù từ số đọc đầu hàm sẽ mất cập nhật khi phiếu khác cộng/sửa cùng entry đồng thời.
      const contribution = (order as any).posm_cartons != null
        ? Number((order as any).posm_cartons)
        : Number(entry.cartons_imported) // dữ liệu cũ chưa có posm_cartons → coi như phiếu này là toàn bộ
      let done = false
      for (let attempt = 0; attempt < 15; attempt++) {
        const { data: cur } = await supabase.from('InventoryEntry')
          .select('cartons_imported, cartons_remaining, cartons_reserved, adjustment_qty, status').eq('id', entryId).maybeSingle()
        if (!cur) { done = true; break }   // entry chung đã bị phiếu khác xóa hết → đóng góp cũng không còn
        const curRem = Number(cur.cartons_remaining)
        if (contribution > curRem - Number(cur.cartons_reserved ?? 0))
          return fail(res, 400, 'INVENTORY_CHANGED', 'Một phần hàng đã xuất hoặc đang được giữ cho đơn xuất — không thể xóa đóng góp của phiếu này')
        const newImported  = Number(cur.cartons_imported) - contribution
        const newRemaining = curRem - contribution
        if (newImported <= 0) {
          // 25/11 (rà soát MES): còn hàng từ điều chỉnh / kiểm kê ⇒ KHÔNG xoá dòng (xoá là mất luôn tồn đó + nhật ký điều chỉnh, khoá ngoại CASCADE)
          if (newRemaining > 0 || Number(cur.adjustment_qty ?? 0) !== 0)
            return fail(res, 409, 'HAS_ADJUSTMENT', 'Dòng tồn chung còn hàng / có điều chỉnh ở Tồn kho — không xoá đóng góp của phiếu được; điều chỉnh tồn trước')
          // Xóa cũng phải CAS (khớp remaining vừa đọc) — không nuốt phần vừa được phiếu khác cộng thêm
          const { data: del, error } = await supabase.from('InventoryEntry')
            .delete().eq('id', entryId).eq('cartons_remaining', curRem).select('id')
          if (error) return fail(res, error)   // 23503: dòng đã từng cấp vào mẻ / có lịch sử ⇒ 409, không 500 (X8)
          if (del?.length) { done = true; break }
        } else {
          const { data: upd, error } = await supabase.from('InventoryEntry')
            .update({ cartons_imported: newImported, cartons_remaining: newRemaining,
              status: inventoryEntryStatus(cur.status, newRemaining, newImported, cur.cartons_reserved), update_date: vnDate(), updated_at: nowTs })
            .eq('id', entryId).eq('cartons_remaining', curRem).select('id')
          if (error) throw error
          if (upd?.length) { done = true; break }
        }
        await new Promise(r => setTimeout(r, 10 + Math.floor(Math.random() * (30 + attempt * 20))))
      }
      if (!done) return fail(res, 409, 'STOCK_CHANGED', 'Tồn POSM đang bận (nhiều người thao tác) — thử lại')
      await supabase.from('ProductionImport')
        .update({ posm_entry_id: null, posm_cartons: null, updated_at: nowTs })
        .eq('id', order_id)
      emitInboundChanged()
      // Phiếu trả về: pallet có tem xoá thì khoá ngoại tự dọn dòng sổ; phần lưu thủ công không gắn pallet nên dọn tay
      const o = order as { return_id?: string | null; source_type?: string | null; material_id?: string | null }
      if (o.source_type === 'RETURN' && o.return_id)
        await resyncReturnScan({ orderId: order_id, returnId: o.return_id, materialId: o.material_id ?? null, entryId: null, qtyBase: 0, actor: resolveActorId(req, employee_id) })
      return ok(res, { deleted: true })
    }

    // Pallet QR thường: phải còn nguyên IN_STOCK, chưa xuất/giữ/điều chỉnh
    const inv = checkInventoryUnchanged([entry])
    if (!inv.allowed) return fail(res, 400, 'INVENTORY_CHANGED', inv.reason!)

    const grp = await groupHeadBlock([entryId])
    if (grp.message) return fail(res, 409, 'GROUP_HEAD', grp.message)

    const { error } = await supabase.from('InventoryEntry').delete().eq('id', entryId)
    if (!error) await detachKidsOf(grp.heads)
    if (error) return fail(res, error)   // 25/11 (X8): đã từng cấp vào mẻ (batch_consumption) ⇒ 23503 → 409, không 500

    emitInboundChanged()
    ok(res, { deleted: true })
  } catch (e) { console.error(e); failAny(res, e) }
}

// ─── Bulk remove pallet entries ──────────────────────────────

export async function removeEntries(req: Request, res: Response) {
  try {
    if (!(await guardInboundScope(req, res, req.params.id))) return
    const { id: order_id } = req.params
    const { entry_ids, employee_id } = req.body ?? {}

    if (!Array.isArray(entry_ids) || entry_ids.length === 0) {
      return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu entry_ids')
    }

    const { data: order } = await supabase
      .from('ProductionImport').select('status, warehouse_id, posm_entry_id').eq('id', order_id).maybeSingle()
    if (!order)                  return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy phiếu nhập')
    if (order.status !== 'OPEN') return fail(res, 400, 'ORDER_CLOSED', 'Phiếu nhập đã đóng')

    // Chia lô id (bản cũ một .in() ⇒ vài trăm id là URL quá dài, lỗi bị bỏ qua ⇒ báo oan "Không tìm thấy pallet" — rà Gemini 10/12)
    const ids = [...new Set(entry_ids.map(String))]
    // Dòng tồn CHUNG của hàng không tem: xoá = rút PHẦN CỦA PHIẾU (cửa xoá một dòng), không xoá cả dòng — bản cũ xoá thẳng ⇒ mất luôn phần
    // các phiếu khác đã góp vào cùng dòng (16/12)
    const poolId = (order as { posm_entry_id?: string | null }).posm_entry_id
    if (poolId && ids.includes(poolId)) {
      if (ids.length > 1) return fail(res, 400, 'VALIDATION_ERROR', 'Phần lưu thủ công của phiếu phải xoá riêng, không chung với pallet có tem')
      req.params.entryId = poolId
      return removeEntry(req, res)
    }
    const entries = (await fetchAllByIdChunks(ids, c => supabase
      .from('InventoryEntry')
      .select('id, import_order_id, created_by, import_date, created_at, status, cartons_reserved, adjustment_qty')
      .in('id', c).order('id'))) as { id: string; import_order_id: string | null; created_by: string | null; import_date: string | null; created_at: string; status: string; cartons_reserved: number | null; adjustment_qty: number | null }[]
    if (!entries.length) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy pallet')

    const wrongOrder = entries.find(e => e.import_order_id !== order_id)
    if (wrongOrder) return fail(res, 400, 'ENTRY_NOT_IN_ORDER', 'Một số pallet không thuộc phiếu nhập này')

    const hasForceDelete = hasPerm(req, 'inbound', 'force_delete_pallet')
    const perm = await checkDeletePermission(actorUuid(req), entries, hasForceDelete)
    if (!perm.allowed) return fail(res, 403, 'FORBIDDEN', perm.reason!)

    const inv = checkInventoryUnchanged(entries)
    if (!inv.allowed) return fail(res, 400, 'INVENTORY_CHANGED', inv.reason!)

    const grp = await groupHeadBlock(entries.map(e => e.id))
    if (grp.message) return fail(res, 409, 'GROUP_HEAD', grp.message)

    for (const c of chunkForIn(entries.map(e => e.id))) {
      const { error } = await supabase
        .from('InventoryEntry').delete().in('id', c).eq('import_order_id', order_id)
      if (error) return fail(res, error)   // 25/11 (X8): 23503 → 409
      await detachKidsOf(grp.heads.filter(h => c.includes(h.id)))
    }

    emitInboundChanged()
    ok(res, { deleted: entries.length })
  } catch (e) { console.error(e); failAny(res, e) }
}

// ─── Gợi ý vị trí cất hàng: ĐÃ GỠ 14/08 ──────────────────────
// Có `getLocationSuggestions` + `getLocationSuggestionsData` chạy 1 TRUY VẤN / 1 VỊ TRÍ
// (kho Bàu Bàng 1.517 vị trí = 1.517 request PostgREST mỗi lần TẠO PHIẾU NHẬP), trong khi
// pool PostgREST chỉ ~10 khe ⇒ mỗi phiếu nhập làm nghẽn CẢ APP, không riêng trang Nhập.
// Nặng hơn: nó chạy SAU khi phiếu đã INSERT và commit, nên quá hạn 60s = user thấy "Lỗi server"
// trên một phiếu ĐÃ TỒN TẠI → bấm lại = phiếu thứ hai (ProductionImport chỉ unique import_code,
// không có khóa nghiệp vụ chặn trùng).
// Và toàn bộ chi phí đó là VÔ ÍCH: frontend không đọc `location_suggestions` ở đâu cả (hook
// useInboundLocationSuggestions khai rồi không trang nào gọi) — di sản của tính năng đã đổi UI.
// Dựng lại gợi ý cất hàng ở Đợt 2 (Gom / Rải / Theo ABC) thì viết bằng MỘT câu GROUP BY, không
// bao giờ quay lại kiểu 1-câu-mỗi-vị-trí (ratchet `n_plus_1_supabase_in_map` gác).
