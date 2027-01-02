import { isInboundWeigh } from '../../utils/weighDirection'
import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { staleDockNote } from '../../utils/dockNote'
import * as XLSX from 'xlsx'
import { supabase, db } from '../../lib/supabase'
import { ok, fail, failAny, recordBackgroundFailure, isMissingRpc } from '../../utils/response'
import { resFacade } from '../../utils/resFacade'
import { effectiveNoQr, markItemsNoQrIfQty, isQtyLike } from '../../lib/inventoryMode'
import { noQrPoolPolicy } from '../../services/noQrPool'
import { effCartonsPerPallet } from '../../utils/palletCalc'
import { sumLoads, type LoadMat } from '../../utils/loadCalc'
import { loadUtilization } from '../../services/freight'
import { applyWarehouseOverrides, loadWarehouseOverrides, loadWarehouseOverridesMany, underloadPctAt } from '../../services/vehicleModelScope'
import { estimateFreightSafely, sapLoadRefs, sapRefKey, loadOfWithSap } from '../../services/freightEstimate'
import { normalizeQR } from '../../utils/qrParser'
import { wrongFormatHint, getDeliveryConfirmation } from './systemSettingController'
import { computePctDate, computeDaysLeft, pctDateShown, type MaterialShelfInfo } from '../../utils/shelfLife'
import { inventoryEntryStatus } from '../../utils/inventoryStatus'
import {
  PICKABLE_STATUSES, asRotationPrinciple, availableOf, isPickEligible, isRotationViolation, isRotationReason,
  rotationDateOf, rotationSortKey, ROTATION_DATE_LABEL, ROTATION_LABEL,
  type RotationCheck, type RotationEntry, type RotationPrinciple,
} from '../../utils/rotation'
import { resolveRotation, resolveLoosePolicy, resolveWorkMode, type RotationConfig, type WhTypeConfigRow, type LoosePolicy } from '../../utils/putaway'
import { fetchAllRowsParallel, fetchAllByIdChunks, mapLimit, fetchUpTo, LIST_TOO_LARGE_MSG, rowCapForBytes, isQueryTimeout, QUERY_TIMEOUT_MSG } from '../../utils/pagination'
import { categoryAllowed, scopeCategoriesOf, CATEGORY_FORBIDDEN_MSG } from '../../utils/categoryScope'
import { safeFilterValue, safeSearch, searchLooksLikeInjection } from '../../utils/search'
import { warehouseRequiresCartonScan, warehouseCartonScanPolicy } from '../../utils/cartonScan'
import { reconcileFromSap, reportAddedLines, type OdKey } from '../../services/outboundReconcile'
import { deliveriesByDo, itemsByOds } from '../../services/doLookup'
import { logOutboundEvents, actorOf, type OutboundEventInput } from '../../services/outboundEvents'
import { syncTmsPlanFromKhvc } from '../../services/tmsPlanSync'
import { khvcSourceHint } from '../../services/khvcOwner'
import { logPalletMoves } from '../../services/palletMoveLog'
import { groupChildrenOf, logRideAlong } from '../../services/palletMove'
import { looseProgress } from '../../utils/looseProgress'
import { hasEntry, baseAllowsDecimal, qtyIntegerError, qtyLabel, qtyEntryDecimal, qtySplit, unitLabel, qtyTotalsByUnit, type MatUnits as MatUnitsQ } from '../../utils/qtyUnits'
import { mergeKeepIssues, type KeepIssue } from '../../services/outboundMergeKeep'
import { requireBaseQty } from '../../utils/qtySemantics'
import { parseListParam } from '../../utils/httpQuery'
import { normalizePlate } from '../../utils/plate'
import { isPreflight, buildPreflight, type PreflightExtra } from '../../utils/uploadPreflight'
import { expandMergedCells, readWorkbookSafe, BAD_EXCEL_MSG } from '../../utils/excelHeader'
import { excelNumber } from '../../utils/excelNumber'
import { dayCellProblem, rowCellProblems, type CellKind } from '../../utils/excelCellRules'
import { cellStr, cellNum, parseExcelDate } from '../../utils/excelCells'
import { getSapDoSource } from '../../utils/settings'
import { notLoadableDos, FLOW_LABEL } from '../../services/sapFlow'
import { heldSlotsByVehicle, slotHeldBlockingCategory, slotHeldBlockingDate, deleteVehicleSlotsAndRecount } from '../../utils/bookingGuards'
import { guardPutaway } from '../../services/putawayContext'
import { notifyEmployees, sendPushToPerm } from '../../services/pushService'
import {
  planGdoTasks, replanGdoTasks, cancelGdoTasks, markTaskDoneByScan, skipOnePendingOfItem, skipTasksOnForeignScan,
  servesCategory, dateRuleOf, describeDateRule, checkDateRuleStock, resetUntouchedTasksOfItems, palletMeetsDateRule, splitRuleAllowance, MAX_DATE_CHECK, MAX_RULE_PARTS,
  type DateRulePallet,
  type DateRule, type DateRulePart,
} from '../../services/directedTasks'
import { qaHoldIds, qaNotHeldFilter } from '../../services/qaStatus'
import { pickFaceAcceptor, looseFillMessage, pickFaceFirst } from '../../services/loosePickFace'
import { autoFillSafe } from '../../services/autoFill'
import {
  loadPolicyCtx, resolveDateRule, ensureCustomers, flagNoStock, normShipto, asDateRulePolicy, MAX_MIN_DAYS,
  type AutoApplied, type PolicyCtx,
} from '../../services/dateRulePolicy'
import { applyMasterToOpenOrders, APPLY_MASTER_CAP } from '../../services/dateRuleApply'
import { scanReleaseDelta } from '../../utils/scanRelease'
import { destInfoOfShipto, destInfoForShiptos, isInSitePair, kitchenIssueHeader, orbitErrorOf, asUnlinkedPolicy, linkCustomersByWarehouseCode, type DestInfo } from '../../services/transferDest'

const now = () => new Date().toISOString()

/**
 * NGƯỜI ĐANG ĐĂNG NHẬP, dạng UUID — dùng làm người thực hiện khi client không gửi `employee_id`.
 * Các cột vết (`OutboundScanEntry.scanned_by`…) có KHOÁ NGOẠI tới `Employee(id)` nên chỉ nhận UUID;
 * trả null khi token không mang id hợp lệ, để vết thiếu chứ không làm hỏng lượt ghi nghiệp vụ.
 */
const UUID_ACTOR = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const actorUuid = (req: Request): string | null =>
  UUID_ACTOR.test(req.user?.sub ?? '') ? (req.user?.sub as string) : null

// XÓA theo tập id: filter `.in()` nằm trên URL nên phải CHUNK 300 (đo 27/07 trên PostgREST staging:
// 300 id = URL 11KB OK · 400 id đứt kết nối · 700 id → 400 Bad Request). Chuyến nhiều NPP / upload
// lại file lớn dễ vượt ngưỡng này.
async function deleteByIdsChunked(table: string, ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 300) {
    const { error } = await supabase.from(table).delete().in('id', ids.slice(i, i + 300))
    if (error) throw new Error(error.message)
  }
}

// Chuẩn hóa ô Excel (cellStr / cellNum / parseExcelDate) — chuyển sang utils/excelCells.ts (22/09) để cửa nạp
// ZSD02 dùng chung mà bộ parse của nó vẫn là hàm thuần test được; import ở đầu file.

// ─── Warehouse-scope cho route GHI (mirror guardGateScope/guardInboundScope) ────
// NATIONAL → null (toàn quyền). Khác → danh sách kho được gán cho user.
function scopeWhIds(req: Request): string[] | null {
  return req.user?.warehouse_scope === 'NATIONAL' ? null : (req.user?.warehouse_ids ?? [])
}
// Kiểm 1 kho có thuộc phạm vi user không (KHÔNG truy DB). NATIONAL → luôn true.
function inScope(req: Request, whId: string | null | undefined): boolean {
  const scope = scopeWhIds(req)
  if (scope === null) return true
  return !!whId && scope.includes(whId)
}
// Chống IDOR (kiểm định 02/09): dòng hàng trên URL phải THUỘC chuyến trên URL. Scope kho chỉ kiểm trên GDO, nên
// itemId của kho khác ghép với gdoId hợp lệ của mình là ghi số / hoàn tồn vào kho khác. Ràng ngay trong câu SELECT
// bằng embed `!inner()` (chỉ lọc, KHÔNG trả cột — đo PostgREST 02/09: select=* vẫn 20 cột, không có key `do`)
// ⇒ dòng hàng lệch chuyến = 404 "Không tìm thấy mặt hàng" như dòng không tồn tại, 0 request thêm. QA gói 41 gác 8 route.
const ITEM_IN_GDO = 'do:OutboundDelivery!do_id!inner()'
function itemOfGdo(itemId: string, gdoId: string, cols = '*') {
  // Kiểu: parser select của supabase-js không đọc được chuỗi GHÉP ĐỘNG (ParserError) → khai kiểu như `select('*')`
  // mà 8 chỗ gọi vốn dùng (client chưa có generic Database nên '*' = dòng lỏng, không đổi hành vi kiểu cũ).
  const sel: string = `${cols}, ${ITEM_IN_GDO}`
  return supabase.from('OutboundItem').select(sel as '*').eq('id', itemId).eq('do.gdo_id', gdoId).single()
}
// Chặn 403 nếu chuyến (GDO) không thuộc kho trong phạm vi user (fetch warehouse_id của GDO).
export async function guardGdoScope(req: Request, res: Response, gdoId: string): Promise<boolean> {
  const scope = scopeWhIds(req)
  const cats = scopeCategoriesOf(req)
  if (scope === null && cats === null) return true
  const { data } = await supabase.from('GroupDeliveryOrder')
    .select('warehouse_id, warehouse_type').eq('id', gdoId).maybeSingle()
  const row = data as { warehouse_id: string | null; warehouse_type: string | null } | null
  if (scope !== null && !inScope(req, row?.warehouse_id)) {
    fail(res, 'Chuyến xe không thuộc kho trong phạm vi của bạn', 403); return false
  }
  // Scope Loại: chặn thao tác chuyến có loại HIỆN TẠI ngoài phạm vi (chuyến chưa gán loại → cho qua)
  if (!categoryAllowed(req, row?.warehouse_type)) { fail(res, CATEGORY_FORBIDDEN_MSG, 403); return false }
  return true
}
// Phạm vi của MỘT chuyến đã đọc sẵn: kho + loại kho (giao ≥ 1 loại là thấy; chuyến chưa gán loại cho qua) — cùng luật guardGdoScope.
// OUT-06 (14/12): 11 cửa đọc chuyến rồi chỉ kiểm kho ⇒ tài khoản được giao kho mà KHÔNG được giao loại kho vẫn quét / ghi số /
// xem tồn trên chuyến loại đó. Trả câu lỗi hoặc null.
export type GdoScopeRow = { warehouse_id?: string | null; warehouse_type?: string | null }
export function gdoScopeError(req: Request, g: GdoScopeRow | null | undefined): string | null {
  if (!inScope(req, g?.warehouse_id)) return 'Chuyến xe không thuộc kho trong phạm vi của bạn'
  if (!categoryAllowed(req, g?.warehouse_type)) return CATEGORY_FORBIDDEN_MSG
  return null
}
// Chặn 403 nếu tạo/chuyển dữ liệu sang kho ngoài phạm vi user.
function guardWhCreate(req: Request, res: Response, whId: string | null | undefined): boolean {
  if (!inScope(req, whId)) {
    fail(res, 'Không thể thao tác với kho ngoài phạm vi của bạn', 403); return false
  }
  return true
}

// ─── GATE CÂN XE khi Bắt đầu chuyến xuất (user chốt 01/08 — migration 20260801_weigh_gate) ───
// Kho bật `Warehouse.require_weigh_on_start` → biển số xe phải khớp 1 phiếu cân CHƯA hoàn thành
// (is_complete=false: xe đã cân bì, chưa cân ra) của HÔM NAY (giờ VN) mới được Bắt đầu — chống
// quên cân trước khi làm hàng. Qua cổng thì tự GẮN phiếu ↔ chuyến (đối chiếu KL sau khi cân ra).
// NGOẠI LỆ DUY NHẤT (user chốt 02/08): chuyến gắn đăng ký cổng của xe ĐÃ RA / đang bốc nhiều đơn
// thì phiếu ĐÃ cân xong vẫn tính — xem `weighRelaxAllowed` ngay dưới.
// Xe không cân được (hỏng cân…) → duyệt bỏ qua: quyền `outbound.weigh_waive` (route riêng hoặc
// body weigh_waive=true ngay lúc bấm). Áp cả 3 đường set started_at: startGDO + 2 đường Xuất luôn.

const todayVN = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const hhmmVN = (ts: string | null | undefined) =>
  ts ? new Date(ts).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' }) : '—'

// CHẶN XUẤT SỚM (user chốt 02/08): hôm nay KHÔNG được quét/xuất cho đơn có Ngày xuất ở TƯƠNG LAI
// (ngày VN). Áp mọi đường THỰC THI: Bắt đầu + 2 đường Xuất luôn + quét/Lưu thủ công (phòng chuyến
// đổi ngày sau khi start). NGOẠI LỆ: nhặt lẻ (loose_picking_mode) = SOẠN HÀNG TRƯỚC, chủ đích cho
// làm sớm (chỉ giữ hàng, chưa trừ xuất). Ngày quá khứ vẫn xuất được (xuất trễ là thực tế).
function futureDateError(deliveryDate?: string | null): string | null {
  const d = String(deliveryDate ?? '').slice(0, 10)
  if (!d || d <= todayVN()) return null
  const [y, m, dd] = d.split('-')
  return `Đơn có Ngày xuất ${dd}/${m}/${y} (tương lai) — hôm nay chưa được quét/xuất. Cần đi sớm: đổi Ngày xuất về hôm nay ở nguồn (chuyến SAP: tab Kế hoạch xuất · chuyến thường: Sửa đơn/Chuyển ngày).`
}

// CHỐT %DATE TRƯỚC KHI LẤY HÀNG — CHỈ kho Hướng dẫn (user chốt 10/09).
// Kho GUIDED chạy theo KẾ HOẠCH sinh từ %Date đã chốt: dòng chưa chốt thì KHÔNG có việc nào được
// lập, nên ai lấy hàng lúc đó là lấy theo cảm tính — đúng thứ user sợ ("trong nghĩ là mặc định đi
// làm, sau đó mới update thì sẽ là làm sai"). Trước 10/09 cửa quét chỉ soi `date_required` của
// VL06O nên chốt tay hoàn toàn KHÔNG gác gì.
// XUẤT và NHẶT LẺ là MỘT (user: "bản chất nó là 1"): cùng dòng `OutboundItem`, cùng kho hàng, chỉ
// khác màn hình ⇒ chặn cả hai, đừng để nhặt lẻ thành cửa sau.
// Kho Thủ công (`work_mode` khác GUIDED) giữ nguyên hành vi cũ — không bắt chốt.
type DateRuleGateItem = { date_rule?: unknown; date_required?: number | null; material_code_raw?: string | null }

// CỬA QUÉT PHẢI ĐỌC CHÍNH MỨC ĐÃ CHỐT (C19 tái phát lần 2, đo ca đêm 20/09): dòng theo kênh BHX chốt
// "≥ 80 %" mà thủ kho soạn hàng lẻ từ pallet 78 % vẫn 200 + trừ tồn, `rotation_violation=false` —
// vì hai cửa quét chỉ soi `date_required` của VL06O (trống 100 % trên dữ liệu thật), còn kiểm luân
// chuyển chỉ hỏi "có LỘT thứ tự pallet tốt nhất không" nên pallet KHÔNG ĐẠT (sớm hơn) lại được coi là
// đúng thứ tự. 14/09 đã vá CHỈ ĐƯỜNG đọc rule; cửa trừ tồn — cửa duy nhất làm hàng rời kho — vẫn mù.
// Luật diễn giải vẫn là `palletMeetsDateRule` (một nguồn), đây chỉ là chỗ GỌI nó ở cửa ghi + cửa xem
// trước. Giảm/hoàn không đi qua đây (luật là "không xuất dưới mức", không phải "không sửa sai").
const DATE_RULE_SOURCE_LABEL: Record<string, string> = { CHANNEL: 'theo kênh', CUSTOMER: 'theo khách', SYSTEM: 'hệ thống đặt', MANUAL: 'chốt tay' }
// (Ca đêm 20/09 từng chặn pallet HẾT HẠN ở cửa quét — user hoàn lại cùng ngày: "có trường hợp xuất huỷ thì vẫn xuất".
//  Dòng đòi mức tự chặn pallet 0 % qua dateRuleBelowError; dòng không đòi mốc lấy được. Xem utils/rotation.ts.)
/** Tập pallet đã được ghim cho CHÍNH chuyến này (việc còn treo: ra cửa hoặc hạ xuống ô nhặt lẻ) — loại khỏi phép so "pallet phải lấy trước" */
async function plannedEntryIdsOf(gdoId: string): Promise<Set<string>> {
  const { data } = await supabase.from('wms_tasks').select('entry_id').eq('gdo_id', gdoId).eq('status', 'PENDING').in('kind', ['PICK', 'LOOSE_FEED']).limit(1000)
  return new Set(((data ?? []) as { entry_id: string | null }[]).map(t => t.entry_id).filter((x): x is string => !!x))
}
function dateRuleBelowError(inv: DateRulePallet, mat: MaterialShelfInfo | null, item: DateRuleGateItem, qr: string): string | null {
  const rule = dateRuleOf(item)
  if (!rule || rule.kind === 'FEFO') return null
  if (palletMeetsDateRule(inv, mat, rule)) return null
  const pct = computePctDate(inv, mat), days = computeDaysLeft(inv, mat)
  const measured = rule.kind === 'MIN_DAYS'
    ? (days == null ? 'không đo được hạn dùng' : `còn ${days} ngày`)
    : (pct == null ? 'không đo được %Date' : `%Date còn ${Math.floor(pct)} %`)
  const src = DATE_RULE_SOURCE_LABEL[String(rule.source ?? 'MANUAL')] ?? 'chốt tay'
  return `Pallet "${qr}" ${measured} — dưới mức đã chốt cho dòng này (${describeDateRule(rule)}, ${src}). Lấy pallet đạt mức theo cột "Vị trí lấy" / Việc cần làm; muốn xuất pallet này thì đổi mức ở Quy định date trước.`
}
/**
 * Dòng CHIA PHẦN: pallet mới được nhận tối đa bao nhiêu (số gốc) — phần nó đạt còn trống sau khi chia lượng
 * ĐÃ quét của dòng vào các phần (OUT-11). null = dòng không chia phần. Lượng quét cũ đọc từ sổ quét của dòng
 * (mọi lần quét, cả nhặt lẻ) + pallet nguồn của từng lần quét.
 */
async function splitAllowanceOf(
  item: DateRuleGateItem & { id: string; cartons_ordered?: number | null },
  mat: MaterialShelfInfo | null, inv: DateRulePallet,
): Promise<number | null> { return (await splitStateOf(item, mat, inv))?.allow ?? null }
/** Như splitAllowanceOf + tổng sổ quét của dòng (để biết có lượt quét khác đã đặt gạch mà chưa ghi sổ). */
async function splitStateOf(
  item: DateRuleGateItem & { id: string; cartons_ordered?: number | null },
  mat: MaterialShelfInfo | null, inv: DateRulePallet,
): Promise<{ allow: number; logged: number } | null> {
  const rule = dateRuleOf(item)
  if (!rule || rule.kind !== 'SPLIT') return null
  const rows = await fetchAllRowsParallel(() => supabase.from('OutboundScanEntry')
    .select('inventory_entry_id, cartons_scanned').eq('item_id', item.id).order('id')) as { inventory_entry_id: string | null; cartons_scanned: number | null }[]
  const ids = [...new Set(rows.map(r => r.inventory_entry_id).filter((x): x is string => !!x))]
  const ents = ids.length
    ? (await fetchAllByIdChunks(ids, c => supabase.from('InventoryEntry')
        .select('id, pallet_code, batch, production_date, expiry_date, import_date, shelf_life_days, ncc_id').in('id', c).order('id'))) as (DateRulePallet & { id: string })[]
    : []
  const byId = new Map(ents.map(e => [e.id, e]))
  const prior = rows.flatMap(r => { const p = r.inventory_entry_id ? byId.get(r.inventory_entry_id) : null; return p ? [{ pallet: p, qty: Number(r.cartons_scanned ?? 0) }] : [] })
  return { allow: splitRuleAllowance(rule, Number(item.cartons_ordered ?? 0), prior, mat, inv) ?? 0, logged: rows.reduce((s, r) => s + Number(r.cartons_scanned ?? 0), 0) }
}
/**
 * ĐẶT GẠCH cho dòng CHIA PHẦN (Gemini kiểm lại 16/12, R2-04): phần còn trống của pallet đọc từ sổ quét, mà lượt quét khác đặt gạch xong
 * mới ghi sổ ⇒ hai người quét cùng lúc hai pallet 50 % đều thấy "phần không đòi mốc còn trống" và lấp luôn phần ≥ 90 %.
 * Nay: đọc tổng đã đặt gạch + sổ quét; hai số lệch = có lượt đang ghi dở ⇒ chờ rồi đọc lại; khớp thì tính phần trống và ghi CÓ ĐIỀU KIỆN
 * tổng vẫn như lúc đọc. Lệch mãi (dữ liệu cũ ghi tay không có dòng sổ) thì sau vài lượt vẫn cho đi với số đọc được, không khoá dòng.
 */
async function claimSplitQuota(
  item: DateRuleGateItem & { id: string; cartons_ordered?: number | null }, mat: MaterialShelfInfo | null, inv: DateRulePallet,
  want: number, ceiling: number, statusOf: (total: number) => string,
): Promise<{ grant: number; total: number | null } | 'FULL' | 'SPLIT_FULL' | null> {
  for (let attempt = 0; attempt < 25; attempt++) {
    const { data: it, error } = await supabase.from('OutboundItem').select('cartons_scanned').eq('id', item.id).maybeSingle()
    if (error) throw error
    if (!it) return null
    const cur = Number(it.cartons_scanned ?? 0)
    if (ceiling - cur <= 0) return 'FULL'
    const st = await splitStateOf(item, mat, inv)
    const settled = !st || Math.abs(st.logged - cur) < 1e-6
    if (settled || attempt >= 12) {
      if (st && st.allow <= 0) return 'SPLIT_FULL'
      const grant = Math.min(want, ceiling - cur, st ? st.allow : want)
      const { data: applied, error: upErr } = await supabase.from('OutboundItem')
        .update({ cartons_scanned: cur + grant, status: statusOf(cur + grant), updated_at: now() })
        .eq('id', item.id).eq('cartons_scanned', cur).select('id')
      if (upErr) throw upErr
      if (applied?.length) return { grant, total: cur + grant }
    }
    await new Promise(r => setTimeout(r, 20 + Math.floor(Math.random() * (60 + attempt * 20))))
  }
  return null
}
function splitFullMsg(qr: string, item: DateRuleGateItem): string {
  const rule = dateRuleOf(item)
  return `Pallet "${qr}" chỉ đạt phần đã đủ số lượng của dòng chia phần (${rule ? describeDateRule(rule) : ''}). Lấy pallet đạt phần còn thiếu theo cột "Vị trí lấy" / Việc cần làm.`
}
function dateRuleGateError(
  gdo: unknown, item: DateRuleGateItem, what: 'lấy hàng' | 'nhặt lẻ',
): string | null {
  // Kho chạy Hướng dẫn, HOẶC kho đã BẬT quy định date — cả hai đều là "kho này đi theo quy định
  // date" (user chốt 11/09: "dòng nào không khai thì dòng đó không thao tác được").
  // ⚠️ KHÔNG chặn vô điều kiện mọi kho: cả 153 kho đang để chính sách TẮT, chặn hết là dừng xuất
  // hàng toàn bộ ngay lúc lên máy vì không dòng nào được cấp mức.
  const wh = (gdo as { warehouse?: { work_mode?: string | null; date_rule_policy?: string | null } | null } | null)?.warehouse ?? null
  const gated = wh?.work_mode === 'GUIDED' || asDateRulePolicy(wh?.date_rule_policy) !== 'OFF'
  if (!gated) return null
  if (item.date_rule != null) return null                        // đã khai (tay hoặc máy)
  if (Number(item.date_required ?? 0) > 0) return null            // mức kế thừa từ VL06O = đã có yêu cầu
  const code = item.material_code_raw ? ` ${item.material_code_raw}` : ''
  return `Dòng${code} CHƯA CÓ QUY ĐỊNH DATE — kho này đi theo quy định date nên phải khai trước khi ${what}. `
    + `Vào menu "Quy định date" (hoặc nút Quy định date trên chuyến), chọn mức rồi làm tiếp — khai xong kế hoạch tự sắp lại.`
}
// Chuyến nào cũng cần biết kho chạy chế độ nào + có bật quy định date không ⇒ thêm nhúng này vào
// SELECT của các cửa lấy hàng.
const GDO_WORK_MODE = 'warehouse:Warehouse!warehouse_id(work_mode, date_rule_policy)'
const workModeOf = (gdo: unknown): string | null =>
  ((gdo as { warehouse?: { work_mode?: string | null } | null } | null)?.warehouse?.work_mode) ?? null

// CHUYẾN BẤT ĐỘNG (user chốt 03/08) — 2 lý do, cùng 1 hệ quả: chuyến hiện trên màn nhưng KHÔNG
// thao tác được (chỉ xem + xem lịch sử). Chặn ở ĐÚNG các cửa THỰC THI như luật chặn xuất sớm,
// KHÔNG chặn Hủy/Xóa/xem (phải cho dọn) và không chặn sửa ở NGUỒN (Kế hoạch xuất).
//   awaiting_sap  → còn DO chưa có dữ liệu VL06O: không biết phải xuất hàng gì, số bao nhiêu
//   plan_dropped  → Kế hoạch xuất đã bỏ Số xe này: chuyến giữ lại để tra cứu, không còn hiệu lực
type GdoInertState = { awaiting_sap?: boolean | null; awaiting_dos?: string[] | null; plan_dropped?: boolean | null }
function inertError(gdo: GdoInertState | null | undefined): string | null {
  if (gdo?.plan_dropped)
    return 'Chuyến đã NGỪNG HOẠT ĐỘNG vì kế hoạch không còn Số xe này (điều vận mở lại / huỷ xe, hoặc dòng Kế hoạch xuất bị gỡ) — chỉ xem thông tin và lịch sử. Hàng đã quét trên chuyến: xoá QR đã quét / gỡ nhặt lẻ để trả về tồn, hoặc chờ điều vận xác nhận lại Số xe này (bàn ghép xe) / thêm lại dòng ở tab "Kế hoạch xuất".'
  if (gdo?.awaiting_sap) {
    const dos = (gdo.awaiting_dos ?? []).filter(Boolean)
    return `Chuyến đang CHỜ DỮ LIỆU SAP${dos.length ? ` (DO: ${dos.join(', ')})` : ''} — chưa có dòng hàng nên chưa xuất được. Up VL06O có các DO này là chuyến tự hoạt động trở lại.`
  }
  return null
}
const INERT_COLS = 'awaiting_sap, awaiting_dos, plan_dropped'

/** 10/12 (rà Gemini OUT-03 / OUT-04): chuyến ĐÃ HOÀN THÀNH / ĐÃ HUỶ thì các cửa sửa số trên dòng hàng (xoá QR đã quét · xác nhận / ghi
 *  nhặt lẻ · lưu thủ công) phải đứng yên — bản cũ chỉ chặn PAUSED: xoá QR trên chuyến đã hoàn thành hoàn tồn rồi tự kéo chuyến về
 *  "Đang xuất", tức BỎ HOÀN THÀNH mà không cần quyền outbound.uncomplete, không qua khoá đã giao / đã nhận chuyển kho. */
export function closedTripError(status: string | null | undefined): string | null {
  if (status === 'COMPLETED') return 'Chuyến đã HOÀN THÀNH — muốn sửa số đã xuất thì bấm "Bỏ hoàn thành" trước (cần quyền Bỏ hoàn thành).'
  if (status === 'CANCELLED') return 'Chuyến đã HUỶ — không sửa được số trên chuyến này.'
  return null
}

// CỔNG SAP Ở KHO (03/10 tối — user: "sai lệch ở khâu đơn hàng nếu không được sửa thì cũng ngăn ở xuất hàng, vì xuất hàng lấy chung dữ
// liệu ZSD02"): chuyến có đơn mà SAP đã BỎ / đã THAY (mọi dòng ZSD02 của DO đã OBSOLETE) hoặc còn việc "Cần xử lý" chưa quyết (số
// lượng SAP đổi sau khi đã quét) thì KHÔNG Bắt đầu · không quét · không Lưu thủ công · không Xuất luôn · không Hoàn thành. Người
// quyết ở Dữ liệu bên ngoài → Cần xử lý hoặc Điều vận → Xem đơn, rồi mới làm tiếp. Nhớ 30 s theo chuyến để lượt quét không tốn thêm
// hai câu mỗi phát (pool PostgREST là tài nguyên hiếm).
const sapIssueCache = new Map<string, { at: number; msg: string | null }>()
export function clearSapIssueCache(gdoId?: string) { if (gdoId) sapIssueCache.delete(gdoId); else sapIssueCache.clear() }
export async function sapIssueError(gdoId: string, action: string): Promise<string | null> {
  const hit = sapIssueCache.get(gdoId)
  if (hit && Date.now() - hit.at < 30_000) return hit.msg
  const [{ data: dvs }, { data: tasks }] = await Promise.all([
    supabase.from('OutboundDelivery').select('delivery_code').eq('gdo_id', gdoId),
    // chỉ việc do SAP ĐỔI ĐƠN (số lượng / dòng hàng); KHVC_CHANGED là người sửa Kế hoạch xuất khi chuyến đang xuất — không phải sai lệch đơn hàng, không chặn kho (gói 12 bắt 03/10)
    supabase.from('reconcile_tasks').select('od_number, detail').eq('gdo_id', gdoId).eq('status', 'OPEN').neq('change_type', 'KHVC_CHANGED').limit(20),
  ])
  const dos = [...new Set(((dvs ?? []) as { delivery_code: string | null }[]).flatMap(d => String(d.delivery_code ?? '').split(/,\s*/)).map(s => s.trim()).filter(Boolean))]
  const issues: string[] = []
  if (dos.length) {
    const rows = (await fetchAllByIdChunks(dos, c => supabase.from('erp_outbound_orders').select('od_number, sync_status, replaced_by_od').in('od_number', c).order('od_number'))) as { od_number: string; sync_status: string | null; replaced_by_od: string | null }[]
    const by = new Map<string, typeof rows>()
    for (const r of rows) { const l = by.get(r.od_number) ?? []; l.push(r); by.set(r.od_number, l) }
    for (const [od, rs] of by) {
      if (rs.some(r => r.sync_status !== 'OBSOLETE')) continue
      const rep = rs.find(r => r.replaced_by_od)?.replaced_by_od
      issues.push(rep ? `DO ${od} đã bị SAP THAY bằng ${rep}` : `DO ${od} đã bị SAP BỎ`)
    }
  }
  const tk = (tasks ?? []) as { od_number: string | null; detail: string | null }[]
  if (tk.length) issues.push(`${tk.length} việc "Cần xử lý" chưa quyết (${tk[0].od_number ?? '?'}: ${(tk[0].detail ?? '').slice(0, 80)})`)
  // Đường gỡ (user chốt 03/10 phương án (c) — không "giữ và chạy tiếp"): số lượng đổi → Cần xử lý; DO bị bỏ/thay → chuyến này phải
  // HUỶ rồi điều lại với DO mới: chuyến chưa bắt đầu → xoá Số xe ở tab Kế hoạch xuất; chuyến đã bắt đầu → xoá các QR đã quét
  // (hoàn tồn) → Bỏ bắt đầu → xoá Số xe ở Kế hoạch xuất → Điều vận ghép DO mới. Mọi cửa đó KHÔNG bị cổng này chặn.
  const msg = issues.length
    ? `Chuyến có đơn SAP đã đổi chưa xử lý — ${issues.slice(0, 4).join(' · ')}${issues.length > 4 ? ` … +${issues.length - 4}` : ''}. Số lượng đổi: Dữ liệu bên ngoài → Cần xử lý. DO bị SAP bỏ / thay: huỷ chuyến này rồi điều lại với DO mới — chưa bắt đầu thì xoá Số xe ở tab Kế hoạch xuất; đã bắt đầu thì xoá các QR đã quét (hoàn tồn) → Bỏ bắt đầu → xoá Số xe → Điều vận ghép DO mới. Rồi mới ${action}.`
    : null
  sapIssueCache.set(gdoId, { at: Date.now(), msg })
  return msg
}

// Chuyến ĐÃ BẮT ĐẦU thì KHÔNG được đẩy Ngày xuất sang TƯƠNG LAI: hàng đã ghi nhận/trừ tồn mà ngày
// nhảy lên tương lai là mâu thuẫn (xuất trước ngày xuất), và trước khi có luật này nó tạo ra NGÕ CỤT —
// mọi đường ghi đều 422 nên tồn đã trừ không trả lại được (probe 02/08 B2). Kéo ngày về hôm nay/quá
// khứ vẫn cho (sửa nhầm ngày là nhu cầu thật).
type GdoDateShift = { started_at?: string | null; delivery_date?: string | null }
function futureShiftError(cur: GdoDateShift | null, newDate?: string | null): string | null {
  if (!cur?.started_at || !newDate) return null
  const d = String(newDate).slice(0, 10)
  if (d === String(cur.delivery_date ?? '').slice(0, 10) || d <= todayVN()) return null
  const [y, m, dd] = d.split('-')
  return `Chuyến đã Bắt đầu xuất hàng — không dời Ngày xuất sang ${dd}/${m}/${y} (tương lai). Xuất nhầm ngày thì sửa về hôm nay/ngày đã xuất; muốn hoãn sang ngày khác hãy Bỏ bắt đầu (hoàn số đã ghi) trước.`
}

type WeighGate = { ok: true; ticketId: string | null } | { ok: false; message: string }

// NỚI rule CÂN đúng MỘT tình huống (user chốt 02/08): chuyến gắn ĐĂNG KÝ CỔNG của xe **ĐÃ RA**
// (`exit_at`) — hoặc đăng ký đang dùng chung với chuyến khác (**bốc nhiều đơn**). Đúng 2 nghĩa của
// tick "Trường hợp đặc biệt" ở picker chuyến xe.
// Vì sao cần: xe ra khỏi kho thì phiếu cân ĐÃ HOÀN THÀNH (cân bì + cân ra xong — đo staging
// 7.779/7.964 phiếu, cuối ngày gần 100%), nên bộ lọc "chưa cân xong" chặn oan chuyến ghi nhận
// muộn, mà rule cân KHÔNG có đường nào làm đúng ngoài đi duyệt bỏ qua ⇒ rule thành ngõ cụt.
// Tín hiệu nới lấy TỪ DB (exit_at / gate đã gắn chuyến), KHÔNG tin cờ client gửi lên.
async function weighRelaxAllowed(gateRegId: string | null | undefined, currentGdoId?: string): Promise<boolean> {
  if (!gateRegId) return false
  const { data: g } = await supabase.from('gate_registrations')
    .select('exit_at').eq('id', gateRegId).maybeSingle()
  if ((g as { exit_at?: string | null } | null)?.exit_at) return true
  let q = supabase.from('GroupDeliveryOrder').select('id').eq('gate_registration_id', gateRegId).limit(1)
  if (currentGdoId) q = q.neq('id', currentGdoId)
  const { data: shared } = await q
  return ((shared ?? []) as { id: string }[]).length > 0
}

async function checkWeighGate(
  warehouseId: string | null | undefined, licensePlate: string | null | undefined, currentGdoId?: string,
  gateRegId?: string | null,
): Promise<WeighGate> {
  // Caller đã kiểm cờ require_weigh_on_start của kho (đọc kèm query GDO/Warehouse sẵn có) — hàm này
  // chỉ lo phần khớp phiếu cân, không tự fetch cờ nữa (đỡ 1 roundtrip mỗi lượt Bắt đầu).
  if (!warehouseId) return { ok: true, ticketId: null }
  const plate = normalizePlate(licensePlate)
  if (!plate) return { ok: true, ticketId: null }   // chuyển nội bộ không biển số — đã có guard biển số riêng
  const { data: tks, error } = await supabase.from('WeighTicket')
    .select('id, gdo_id, warehouse_id, is_complete, ticket_no, out_time, direction')
    .eq('weigh_date', todayVN()).eq('license_plate_norm', plate)
    .order('in_time', { ascending: false, nullsFirst: false }).limit(20)
  if (error) return { ok: true, ticketId: null }    // bảng chưa có → như trên, fail-open cửa sổ deploy
  type Tk = { id: string; gdo_id: string | null; warehouse_id: string | null; is_complete: boolean | null; ticket_no: string | null; out_time: string | null; direction: string | null }
  // Phiếu thuộc kho này (phiếu chưa gắn kho vẫn tính — null-inclusive); bỏ phiếu CÂN NHẬP — xe chở hàng tới rồi lấy hàng đi thì lượt cân
  // nhập không thay được cân bì cho chuyến xuất (cùng luật máy tự ghép phiếu; Gemini kiểm lại 16/12, R2-06)
  const ofWh = ((tks ?? []) as Tk[]).filter(t => (!t.warehouse_id || t.warehouse_id === warehouseId) && !isInboundWeigh(t.direction))
  // Ưu tiên gắn phiếu CHƯA gắn chuyến, mới nhất trước (phiếu đã gắn đúng chuyến này thì khỏi gắn lại)
  const pick = (list: Tk[]) => list.find(t => !t.gdo_id)?.id ?? null
  // Luồng THƯỜNG (xe đang trong kho) qua rule khi:
  // - phiếu CHƯA cân xong và chưa gắn chuyến khác (xe vừa cân bì, chờ bốc hàng), HOẶC
  // - phiếu ĐÃ gắn ĐÚNG chuyến này — kể cả đã cân xong (unstart → start lại không bị chặn oan)
  const strict = ofWh.filter(t => (t.gdo_id ? t.gdo_id === currentGdoId : !t.is_complete))
  if (strict.length) return { ok: true, ticketId: pick(strict) }
  if (!ofWh.length) return {
    ok: false,
    message: `Xe ${plate} chưa có phiếu cân hôm nay (xe phải CÂN BÌ trước khi bắt đầu làm hàng). Cho xe lên cân rồi thử lại — trường hợp không cân được (hỏng cân…) cần người có quyền "Duyệt bỏ qua cân".`,
  }
  // CÓ phiếu nhưng đã cân xong / đang thuộc chuyến khác → chỉ qua khi đúng ca "xe đã ra / bốc nhiều đơn"
  if (await weighRelaxAllowed(gateRegId, currentGdoId)) return { ok: true, ticketId: pick(ofWh) }
  const t0 = ofWh[0]
  return {
    ok: false,
    message: `Xe ${plate} có phiếu cân hôm nay (${t0.ticket_no ?? 'không số'}) nhưng ${t0.is_complete ? `đã cân xong lúc ${hhmmVN(t0.out_time)}` : 'đang gắn chuyến khác'} — chuyến này chưa dùng được phiếu đó. Nếu đúng là xe ĐÃ RA hoặc BỐC NHIỀU ĐƠN cùng chuyến: tick "Trường hợp đặc biệt" ở ô Chuyến xe rồi chọn đúng Đăng ký cổng của xe. Xe không có đăng ký cổng → cần người có quyền "Duyệt bỏ qua cân".`,
  }
}

// GATE CỔNG (bổ sung theo user 01/08 — "điều kiện là phải có xe đăng ký cổng VÀ xe cân"):
// kho bật cờ cân = kho quy trình chặt → chuyến phải gắn ĐĂNG KÝ CỔNG thật (đúng kho, chiều XUẤT,
// đã VÀO cổng, biển khớp) — khóa đường nhập biển VÃNG LAI không có đăng ký. Xe ĐÃ RA vẫn hợp lệ
// (user chốt: có đăng ký cổng thật, chỉ là nhập liệu muộn / bốc thêm đơn cùng chuyến).
// Xe vãng lai thật → bảo vệ tạo Đăng ký cổng rồi đi luồng thường; không làm được → Duyệt bỏ qua.
// Trả null = qua cổng; chuỗi = lý do chặn (422 GATE_REQUIRED). Chỉ áp ở startGDO — 2 đường
// "Xuất luôn" (kho QTY/NONE, không có UI chọn cổng) giữ nguyên chỉ gate CÂN.
async function gateRegError(
  gateRegId: string | null | undefined, warehouseId: string | null | undefined, licensePlate: string | null | undefined,
): Promise<string | null> {
  const plate = normalizePlate(licensePlate)
  const MSG = `Xe ${plate ?? ''} chưa gắn Đăng ký cổng — kho này yêu cầu xe phải có ĐĂNG KÝ CỔNG (đã vào) trước khi bắt đầu làm hàng. Xe chưa đăng ký: báo bảo vệ tạo Đăng ký cổng rồi chọn lại; trường hợp đặc biệt (giao lẻ, xe máy, nhân viên nhận…) cần người có quyền "Duyệt bỏ qua cổng/cân" duyệt trên chuyến.`
  if (!gateRegId) return MSG
  const { data: g, error } = await supabase.from('gate_registrations')
    .select('id, warehouse_id, direction, entry_at, license_plate').eq('id', gateRegId).maybeSingle()
  if (error) return null   // bảng lỗi bất thường — fail-open như checkWeighGate (không chặn vận hành)
  if (!g) return MSG
  const gg = g as { warehouse_id: string | null; direction: string | null; entry_at: string | null; license_plate: string | null }
  if (gg.warehouse_id && warehouseId && gg.warehouse_id !== warehouseId)
    return 'Đăng ký cổng đã chọn thuộc KHO KHÁC — chọn đúng chuyến xe của kho này'
  if ((gg.direction ?? 'OUTBOUND') !== 'OUTBOUND')
    return 'Đăng ký cổng đã chọn không phải chiều XUẤT'
  if (!gg.entry_at)
    return 'Xe chưa VÀO cổng (bảo vệ chưa xác nhận vào) — cho xe vào cổng rồi bấm lại'
  const gPlate = normalizePlate(gg.license_plate)
  if (plate && gPlate && gPlate !== plate)
    return 'Biển số không khớp với Đăng ký cổng đã chọn'
  return null
}

// Gắn phiếu cân ↔ chuyến sau khi Bắt đầu thành công (chỉ phiếu chưa gắn — không đè match tay)
async function linkWeighTicket(ticketId: string | null, gdoId: string) {
  if (!ticketId) return
  await supabase.from('WeighTicket')
    .update({ gdo_id: gdoId, matched_at: now(), matched_by: 'auto-start', updated_at: now() })
    .eq('id', ticketId).is('gdo_id', null)
}

// ─── Helpers ──────────────────────────────────────────────────

// GIỮ hàng (reserve) có kiểm DƯỚI KHOÁ DÒNG (OUT-02, 14/12): còn lấy được, không QA giữ, tồn − đang giữ ≥ qty.
// `adjustInventoryAtomic(id, 0, +q)` cộng mù rồi kẹp ⇒ hai người giữ cùng pallet cùng lúc đều "đủ" ⇒ giữ vượt tồn.
// Chỉ dùng cho chiều CỘNG giữ; nhả giữ / trừ tồn vẫn đi `adjustInventoryAtomic`.
async function reserveInventoryExact(invId: string, qty: number): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const { data, error } = await supabase.rpc('outbound_reserve_exact', { p_entry_id: invId, p_qty: qty, p_now: now() })
  if (error) {
    if (isMissingRpc(error))
      return { ok: false, status: 503, message: 'Chưa apply RPC outbound_reserve_exact' }
    throw error
  }
  const d = (data ?? {}) as { ok?: boolean; missing?: boolean; blocked?: string; short?: boolean; available?: number }
  if (d.ok) return { ok: true }
  if (d.missing) return { ok: false, status: 404, message: 'Pallet không còn trong tồn kho' }
  if (d.blocked === 'QA') return { ok: false, status: 400, message: 'Pallet đang bị QA giữ — không được xuất' }
  if (d.blocked) return { ok: false, status: 409, message: 'Pallet không còn ở trạng thái lấy được — tải lại rồi quét lại' }
  if (d.short) return { ok: false, status: 409, message: `Tồn còn trống của pallet vừa thay đổi (người khác vừa giữ) — chỉ còn ${Number(d.available ?? 0)}, thử lại` }
  return { ok: false, status: 409, message: 'Tồn kho mã này vừa thay đổi (thao tác khác) — thử lại' }
}

// Điều chỉnh remaining/reserved của 1 InventoryEntry AN TOÀN ĐUA (optimistic-lock + retry + JITTER).
// delta âm = trừ, dương = cộng. Chỉ ghi khi remaining&reserved CHƯA đổi so với lúc đọc → chặn
// lost-update khi nhiều thao tác (quét / xóa-scan / xác nhận nhặt lẻ) chạm cùng pallet đồng thời.
// Trả về true nếu áp dụng được trong 15 lần thử, false nếu entry biến mất hoặc đua liên tục.
// (Trước: 5 lần KHÔNG jitter → 3+ lượt confirm/xóa cùng pallet gây thundering herd → false âm thầm →
// reserved không giảm = lệch tồn. Nay 15 lần + jitter, khớp consumeInventoryExact/addItemScanned.)
async function adjustInventoryAtomic(
  invId: string, deltaRemaining: number, deltaReserved: number,
): Promise<boolean> {
  // Đường NHANH: khoá dòng trong DB (migration 20260906) — 1 lượt gọi, không thử lại, không ngủ.
  // RPC chưa apply → rơi về vòng CAS bên dưới NGUYÊN VẸN (cửa sổ triển khai).
  {
    const { data, error } = await supabase.rpc('outbound_adjust_entry', {
      p_entry_id: invId, p_delta_remaining: deltaRemaining, p_delta_reserved: deltaReserved, p_now: now(),
    })
    if (!error && data) {
      const d = data as { ok?: boolean; clamped?: boolean }
      // 25/11 (rà soát MES — "xuất lố không ai biết"): lượng trừ vượt tồn ⇒ có cửa khác đã lấy lố phần này. Hàm vẫn kẹp về 0 để
      // người đang nhặt không bị kẹt, nhưng ghi vết vào error_logs thay vì im lặng.
      if (d.clamped) recordBackgroundFailure(`Trừ tồn vượt số còn ở dòng ${invId} (Δcòn ${deltaRemaining}, Δgiữ ${deltaReserved}) — kẹp về 0`, 'STOCK_CLAMPED', 'outbound.adjustInventoryAtomic', null)
      return d.ok === true
    }
  }
  for (let attempt = 0; attempt < 15; attempt++) {
    const { data: inv } = await supabase.from('InventoryEntry')
      .select('cartons_remaining, cartons_imported, cartons_reserved').eq('id', invId).single()
    if (!inv) return false
    const curRemaining = Number(inv.cartons_remaining ?? 0)
    const curReserved  = Number(inv.cartons_reserved ?? 0)
    const newRemaining = Math.max(0, curRemaining + deltaRemaining)
    const newReserved  = Math.max(0, curReserved + deltaReserved)
    const maxImport    = Number(inv.cartons_imported)
    const newStatus    = inventoryEntryStatus(null, newRemaining, maxImport, newReserved)   // MỘT luật (= SQL inventory_entry_status)
    const { data: applied } = await supabase.from('InventoryEntry')
      .update({ cartons_remaining: newRemaining, cartons_reserved: newReserved, status: newStatus, updated_at: now() })
      .eq('id', invId).eq('cartons_remaining', curRemaining).eq('cartons_reserved', curReserved)
      .select('id')
    if (applied?.length) return true
    // CAS trượt → jitter tăng dần phá thundering herd rồi đọc lại (như consumeInventoryExact).
    await new Promise(r => setTimeout(r, 10 + Math.floor(Math.random() * (30 + attempt * 20))))
  }
  return false
}

// VỊ TRÍ CHO PHẦN CÒN LẠI CỦA PALLET (user chốt 30/07) ─────────────────────────────────────────
// Pallet xuất KHÔNG hết thì hàng dư phải được khai đang nằm ở đâu. Trước đây luồng xuất KHÔNG bao
// giờ đụng `location_id` → pallet bị "mổ" vẫn ghi ở vị trí cũ dù thực tế công nhân để khu tạm /
// đầu kệ ⇒ lần sau tới vị trí đó không thấy hàng.
// Dùng lại RPC `move_pallets_to_location` của Tồn kho (khóa dòng Location → đếm sức chứa DƯỚI LOCK
// → move trong cùng transaction) để không đẻ đường ghi location thứ hai, và để 2 người cùng dồn vào
// một vị trí không vượt sức chứa. Trả null = OK, chuỗi = lý do người dùng đọc được.
const KEEP_LOCATION = 'KEEP'   // sentinel FE gửi khi user chọn "giữ chỗ cũ" (phân biệt với BỎ TRỐNG)

async function moveLeftoverPallet(
  invId: string, locationId: string, updatedBy: string | null, t: string,
  from: { location_id: string | null; pallet_code?: string | null } = { location_id: null },
  actorName: string | null = null,
): Promise<string | null> {
  const vnDate = new Date(t).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  const kids = await groupChildrenOf([invId])   // pallet đã dồn: RPC kéo cả nhóm — chụp trước để ghi sổ ô nguồn
  const { data: result, error } = await supabase.rpc('move_pallets_to_location', {
    p_ids: [invId], p_location_id: locationId, p_updated_by: updatedBy, p_update_date: vnDate, p_now: t,
  })
  if (error) return `Không chuyển được vị trí phần còn lại: ${error.message}`
  const parts = String(result ?? '').split('|')
  switch (parts[0]) {
    case 'NO_IDS':    return 'Không xác định được pallet để chuyển vị trí'
    case 'NOT_FOUND': return 'Không tìm thấy vị trí đã chọn'
    case 'INACTIVE':  return 'Vị trí đã chọn đang ngưng sử dụng'
    case 'FULL':      return `Vị trí ${parts[2] ?? ''} vừa hết chỗ (còn ${parts[1] ?? 0} slot) — chọn vị trí khác`
    default:
      // SỔ CHUYỂN VỊ TRÍ — pallet bị "mổ" rồi mang phần dư sang ô khác LÀ một lần đổi chỗ thật;
      // chính vì nó mà cột location_id được đụng tới ở luồng xuất (chốt 30/07). Cửa này bị bỏ quên
      // lúc dựng sổ 17/09 ⇒ hàng dư đi đâu không ai tra được. Ghi SAU khi RPC báo thành công.
      // `mark_stocktake` = false: người quét tem để XUẤT hàng, không phải đi kiểm kê ô.
      await logPalletMoves({
        moved: [{ entry_id: invId, from_location_id: from.location_id, pallet_code: from.pallet_code ?? null }],
        to_location_id: locationId,
        actor_id: updatedBy, actor_name: actorName,
        note: 'Đặt phần còn lại của pallet khi quét xuất',
        where: '/wms/outbound/scan', at: t,
      })
      await logRideAlong(kids, locationId, { actor_id: updatedBy, actor_name: actorName, where: '/wms/outbound/scan', at: t })
      return null
  }
}

// Trả tồn cho MỌI scan entry của tập ITEM trước khi XÓA item — FK OutboundScanEntry ON DELETE CASCADE
// xóa mất scan entry, nếu không nhả TRƯỚC thì cartons_reserved/remaining KẸT vĩnh viễn (bug nhặt lẻ
// pre-start khi xóa/ghi đè chuyến PENDING). 3 công thức KHỚP deleteScanEntry: loose chưa xác nhận → nhả
// reserved; loose đã xác nhận → chỉ hoàn remaining (reserved đã nhả lúc xác nhận); thường → hoàn remaining. Công thức: utils/scanRelease.
async function releaseScansForItems(itemIds: string[]): Promise<void> {
  if (!itemIds.length) return
  // Xoá dòng quét + trả tồn + hạ số đã quét trong MỘT giao dịch (15/12, rà Gemini OUT-N3): bản cũ trả tồn từng dòng rồi mới tới lượt
  // người gọi xoá dòng hàng — bị cắt giờ giữa chừng, bấm lại là trả tồn lần hai. Hỏng thì NÉM: thà không xoá được còn hơn lệch tồn.
  for (let i = 0; i < itemIds.length; i += 500) {
    const { data, error } = await supabase.rpc('outbound_release_scans', { p_item_ids: itemIds.slice(i, i + 500), p_now: now() })
    if (error) throw new Error(`Không trả được tồn của hàng đã quét: ${error.message}`)
    const clamped = (data as { clamped?: string[] } | null)?.clamped ?? []
    if (clamped.length) recordBackgroundFailure(`Trả giữ chỗ vượt số đang giữ ở ${clamped.length} dòng tồn (${clamped.slice(0, 5).join(', ')}) — kẹp về 0`, 'STOCK_CLAMPED', 'outbound.releaseScansForItems', null)
  }
}

// Trả tồn theo tập DO (resolve item → releaseScansForItems) — cho đường xóa theo do_id.
async function releaseScansForDOs(doIds: string[]): Promise<void> {
  if (!doIds.length) return
  const items = await fetchAllByIdChunks(doIds, chunk => supabase.from('OutboundItem')
    .select('id').in('do_id', chunk).order('id')) as { id: string }[]
  await releaseScansForItems((items ?? []).map(i => i.id))
}

// Chuyến đang GIỮ HÀNG NHẶT LẺ (đã soạn — user chốt 05/08: hàng VẬT LÝ đã rời pallet xuống vị trí
// chờ, "nhả trên giấy" là lệch hiện trường). Kế hoạch xuất KHÔNG được tự xóa/ghi đè/ngừng các
// chuyến này — user phải GỠ TRẢ hàng nhặt lẻ trên chuyến trước (trả hàng về chỗ cũ) rồi mới sửa.
// Đếm CẢ loose đã xác nhận lẫn chưa (cùng một thực tế: hàng đang nằm ở khu chờ).
export async function looseHeldGdoIds(gdoIds: string[]): Promise<Set<string>> {
  const held = new Set<string>()
  if (!gdoIds.length) return held
  const dvs = await fetchAllByIdChunks(gdoIds, chunk => supabase.from('OutboundDelivery')
    .select('id, gdo_id').in('gdo_id', chunk).order('id')) as { id: string; gdo_id: string }[]
  if (!dvs.length) return held
  const gdoByDo = new Map(dvs.map(d => [d.id, d.gdo_id]))
  const items = await fetchAllByIdChunks(dvs.map(d => d.id), chunk => supabase.from('OutboundItem')
    .select('id, do_id').in('do_id', chunk).order('id')) as { id: string; do_id: string }[]
  if (!items.length) return held
  const gdoByItem = new Map(items.map(i => [i.id, gdoByDo.get(i.do_id)]))
  const scans = await fetchAllByIdChunks(items.map(i => i.id), chunk => supabase.from('OutboundScanEntry')
    .select('item_id').eq('is_loose_picking', true).gt('cartons_scanned', 0)
    .in('item_id', chunk).order('id')) as { item_id: string }[]
  for (const s of (scans ?? [])) { const g = gdoByItem.get(s.item_id); if (g) held.add(g) }
  return held
}

/** Số BASE đang giữ nhặt lẻ CHƯA xác nhận của từng dòng hàng. LƯU Ý (sửa chú thích 10/12): số này ĐÃ nằm trong
 *  `OutboundItem.cartons_scanned` (cộng lúc soạn); tồn chỉ bị trừ lúc xác nhận ⇒ dùng để CHẶN hoàn thành, không cộng thêm vào "đã làm". */
async function looseUnconfirmedByItem(itemIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (!itemIds.length) return out
  const rows = await fetchAllByIdChunks(itemIds, c => supabase.from('OutboundScanEntry').select('item_id, cartons_scanned')
    .eq('is_loose_picking', true).eq('loose_confirmed', false).gt('cartons_scanned', 0).in('item_id', c).order('id')) as { item_id: string; cartons_scanned: number }[]
  for (const r of rows) out.set(r.item_id, (out.get(r.item_id) ?? 0) + Number(r.cartons_scanned))
  return out
}
/** 24/10 (rà chuỗi điều vận): số BASE kho ĐÃ HẠ / ĐÃ CHUYỂN cho dòng hàng theo Việc cần làm (việc PENDING có lowered_at / moved_at — pallet
 *  đã rời ô nhưng chưa quét). Trước đây Lưu kế hoạch vào chuyến Tạm dừng xoá dòng hàng ⇒ việc bị xoá theo (FK cascade), pallet đã hạ nằm ở
 *  bãi không ai biết phải trả về. Nay tính vào "phần kho đã làm" như đã quét / giữ nhặt lẻ. */
async function loweredPendingByItem(itemIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (!itemIds.length) return out
  const rows = await fetchAllByIdChunks(itemIds, c => supabase.from('wms_tasks').select('item_id, qty_base')
    .eq('status', 'PENDING').or('lowered_at.not.is.null,moved_at.not.is.null').in('item_id', c).order('id')) as { item_id: string | null; qty_base: number | null }[]
  for (const r of rows) if (r.item_id) out.set(r.item_id, (out.get(r.item_id) ?? 0) + Number(r.qty_base ?? 0))
  return out
}
/** Phần kho đang GIỮ trên từng dòng hàng NGOÀI số đã quét: pallet đã hạ / đã chuyển (Việc cần làm).
 *  10/12 (rà Gemini OUT-08): nhặt lẻ chưa xác nhận KHÔNG cộng ở đây — cả hai cửa soạn nhặt lẻ (quét tem `claimItemQuota`,
 *  ghi số tay `addItemScanned`) đã cộng vào `OutboundItem.cartons_scanned` ngay lúc soạn; bản cũ cộng thêm lần nữa ⇒ "đã làm"
 *  gấp đôi ⇒ Lưu bàn ghép xe chặn oan khi giảm kế hoạch. */
async function heldWorkByItem(itemIds: string[]): Promise<Map<string, number>> {
  return loweredPendingByItem(itemIds)
}
/** Dòng hàng nào đang có hàng kho đã làm (đã quét / giữ nhặt lẻ / đã hạ theo Việc cần làm) — đọc SỐNG ngay trước khi xoá dòng */
async function touchedItemIds(itemIds: string[]): Promise<string[]> {
  if (!itemIds.length) return []
  const [its, held] = await Promise.all([
    fetchAllByIdChunks(itemIds, c => supabase.from('OutboundItem').select('id').gt('cartons_scanned', 0).in('id', c).order('id')) as Promise<{ id: string }[]>,
    heldWorkByItem(itemIds),
  ])
  return [...new Set([...its.map(i => i.id), ...held.keys()])]
}
const keepIssueText = (issues: KeepIssue[], mat: (code: string) => MatUnitsQ | null | undefined) => issues.slice(0, 6).map(i => {
  const mu = mat(i.material) ?? null
  return `${i.material} (NPP ${i.npp || '—'}: đã làm ${qtyLabel(i.done, mu)}, kế hoạch mới ${i.qty ? qtyLabel(i.qty, mu) : 'bỏ hẳn'})`
}).join('; ') + (issues.length > 6 ? ` … và ${issues.length - 6} dòng nữa` : '')

/** 23/10 — LƯU của bàn ghép xe kiểm TRƯỚC khi ghi: kế hoạch mới của từng Số xe (dòng Kế hoạch xuất dự kiến) có giữ được phần kho đã làm
 *  trên chuyến hiện tại không (`mergeKeepIssues`). Trả câu lỗi theo Số xe; Số xe không có trong kết quả = áp được. */
export async function keepIssuesForGroups(plans: KhvcPlanRow[], gdoByGc: Map<string, string>): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const gcs = [...gdoByGc.keys()]
  if (!gcs.length) return out
  const { byVehicle } = await buildKhvcByVehicle(plans.filter(p => gdoByGc.has(p.group_code)))
  const gdoIds = [...gdoByGc.values()]
  const dvs = await fetchAllByIdChunks(gdoIds, c => supabase.from('OutboundDelivery').select('id, gdo_id, distributor_name').in('gdo_id', c).order('id')) as { id: string; gdo_id: string; distributor_name: string | null }[]
  const its = dvs.length ? await fetchAllByIdChunks(dvs.map(d => d.id), c => supabase.from('OutboundItem').select('id, do_id, material_code_raw, cartons_scanned').in('do_id', c).order('id')) as { id: string; do_id: string; material_code_raw: string | null; cartons_scanned: number }[] : []
  const loose = await heldWorkByItem(its.map(i => i.id))
  const doOf = new Map(dvs.map(d => [d.id, d]))
  const mats = new Map<string, MatUnitsQ & { is_non_stock: boolean | null }>()
  const matCodes = [...new Set([...its.map(i => String(i.material_code_raw ?? '').trim()), ...[...byVehicle.values()].flat().map(r => String(r['Material'] ?? '').trim())].filter(Boolean))]
  if (matCodes.length) {
    const ms = await fetchAllByIdChunks(matCodes, c => supabase.from('Material').select('material_code, units_per_carton, entry_unit, base_unit, is_non_stock').in('material_code', c).order('material_code')) as (MatUnitsQ & { material_code: string; is_non_stock: boolean | null })[]
    for (const m of ms) mats.set(m.material_code, m)
  }
  for (const [gc, gdoId] of gdoByGc) {
    const existing = its.filter(i => doOf.get(i.do_id)?.gdo_id === gdoId).map(i => ({ npp: String(doOf.get(i.do_id)?.distributor_name ?? ''), material: String(i.material_code_raw ?? ''), done: Number(i.cartons_scanned) + (loose.get(i.id) ?? 0) }))
    // cùng cách dựng dòng hàng với đường dội (processVehicleGroups): NPP = cột "Tên NPP", bỏ mã phi hàng hoá, số = qty_base của dòng OD
    const incoming = (byVehicle.get(gc) ?? []).filter(r => mats.get(String(r['Material'] ?? '').trim())?.is_non_stock !== true)
      .map(r => ({ npp: String(r['Tên NPP'] ?? ''), material: String(r['Material'] ?? ''), qty: ((r.__od_refs ?? []) as { qty_base: number }[]).reduce((a, x) => a + Number(x.qty_base || 0), 0) }))
    const issues = mergeKeepIssues(existing, incoming)
    if (issues.length) out.set(gc, keepIssueText(issues, c => mats.get(c)))
  }
  return out
}

// XUẤT (trừ remaining) NGUYÊN TỬ: chỉ trừ ĐÚNG `amount` nếu tồn còn đủ, dưới optimistic-lock.
// Trả: true=trừ xong · false=KHÔNG đủ tồn (đã bị thao tác khác lấy) · null=tranh chấp sau 5 lần.
// Chống đua + chống xuất-quá-tồn khi nhiều nhân viên quét cùng 1 pallet (giống book_vehicle_slot).
async function consumeInventoryExact(invId: string, amount: number): Promise<boolean | null> {
  // Đường NHANH: khoá dòng trong DB (migration 20260906). Ngữ nghĩa y hệt vòng CAS bên dưới:
  // true = đã trừ · false = KHÔNG ĐỦ tồn · null = không tìm thấy dòng.
  {
    const { data, error } = await supabase.rpc('outbound_consume_exact', {
      p_entry_id: invId, p_amount: amount, p_now: now(),
    })
    if (!error && data) {
      const r = data as { ok?: boolean; missing?: boolean }
      if (r.missing) return null
      return r.ok === true ? true : false
    }
  }
  for (let attempt = 0; attempt < 15; attempt++) {
    const { data: inv } = await supabase.from('InventoryEntry')
      .select('cartons_remaining, cartons_imported, cartons_reserved').eq('id', invId).single()
    if (!inv) return null
    const curRemaining = Number(inv.cartons_remaining ?? inv.cartons_imported ?? 0)
    const curReserved  = Number(inv.cartons_reserved ?? 0)
    if (curRemaining - curReserved < amount) return false   // không đủ tồn để xuất từng ấy nữa (phần đang giữ cho nhặt lẻ không lấy được — 25/11)
    const newRemaining = curRemaining - amount
    const maxImport    = Number(inv.cartons_imported)
    const newStatus    = inventoryEntryStatus(null, newRemaining, maxImport, curReserved)   // MỘT luật (= SQL inventory_entry_status)
    const { data: applied } = await supabase.from('InventoryEntry')
      .update({ cartons_remaining: newRemaining, status: newStatus, updated_at: now() })
      .eq('id', invId).eq('cartons_remaining', curRemaining).eq('cartons_reserved', curReserved)
      .select('id')
    if (applied?.length) return true
    // CAS trượt (người khác vừa đổi tồn): chờ jitter tăng dần phá thundering herd rồi đọc lại.
    await new Promise(r => setTimeout(r, 10 + Math.floor(Math.random() * (30 + attempt * 20))))
  }
  return null
}

// CỘNG DỒN cartons_scanned của item NGUYÊN TỬ (optimistic-CAS) + set status theo TỔNG mới.
// Trước đây ghi mù cartons_scanned = (số đọc cũ + delta) → nhiều người quét CÙNG item làm MẤT cộng dồn
// (item kẹt IN_PROGRESS dù đã quét đủ, đơn không tự hoàn thành). CAS bảo đảm mỗi lượt cộng đúng 1 lần.
// Trả tổng mới, hoặc null nếu tranh chấp sau 15 lần (hiếm — caller giữ giá trị ước tính).
async function addItemScanned(itemId: string, delta: number, statusOf: (total: number) => string): Promise<number | null> {
  for (let attempt = 0; attempt < 15; attempt++) {
    const { data: it } = await supabase.from('OutboundItem')
      .select('cartons_scanned').eq('id', itemId).single()
    if (!it) return null
    const cur = Number(it.cartons_scanned ?? 0)
    const next = cur + delta
    const { data: applied } = await supabase.from('OutboundItem')
      .update({ cartons_scanned: next, status: statusOf(next), updated_at: now() })
      .eq('id', itemId).eq('cartons_scanned', cur).select('id')
    if (applied?.length) return next
    await new Promise(r => setTimeout(r, 10 + Math.floor(Math.random() * (30 + attempt * 20))))
  }
  return null
}

/**
 * Cộng / trừ "đã xuất" của dòng rồi chốt trạng thái theo TỔNG MỚI (delta 0 = chỉ chốt lại trạng thái). Dòng còn nhặt lẻ chờ xác nhận thì
 * chưa "đủ". 22/12 (gói QA 88): xoá lượt quét từng cộng lại từ danh sách rồi GHI MÙ ⇒ nuốt lượt người khác vừa quét ⇒ dòng xuất vượt đơn (44/38).
 */
async function settleItemScanned(itemId: string, delta: number, ordered: number): Promise<{ total: number; status: string } | null> {
  const { count, error } = await supabase.from('OutboundScanEntry').select('id', { count: 'exact', head: true })
    .eq('item_id', itemId).eq('is_loose_picking', true).eq('loose_confirmed', false)
  if (error) throw error
  const statusOf = (n: number) => n <= 0 ? 'PENDING' : n >= ordered && !count ? 'COMPLETED' : 'IN_PROGRESS'
  const total = await addItemScanned(itemId, delta, statusOf)
  return total == null ? null : { total, status: statusOf(total) }
}

/**
 * ĐẶT GẠCH hạn mức của dòng hàng NGUYÊN TỬ — trả SỐ THỰC ĐƯỢC CẤP (có thể nhỏ hơn số muốn).
 *
 * VÌ SAO (bug thật, tái hiện 100% ngày 29/08): trần "còn được quét bao nhiêu" được tính từ bản
 * chụp `item` đọc ở ĐẦU hàm, còn việc cộng dồn thì mãi cuối hàm mới làm ⇒ check-then-act. Ba người
 * cùng quét MỘT dòng hàng đặt 240: cả ba đều thấy "còn 240", cả ba đều được cấp ⇒ dòng hàng ghi
 * **720/240** và tồn bị trừ 720 — tức là **xuất thừa 3 lần lên xe**. Chạy tuần tự thì hai lượt sau
 * bị chặn đúng, nên lỗi chỉ hiện khi đông người — đúng cảnh ca cao điểm.
 * `addItemScanned` (CAS trên TỔNG) không cứu được: nó bảo đảm không MẤT cộng dồn, nhưng không hề
 * kiểm trần ⇒ vẫn cộng vượt.
 *
 * ⇒ Hạn mức phải được ĐẶT GẠCH TRƯỚC mọi thao tác khác. Đặt gạch trước được vì hạn mức là bộ đếm
 * thuần — nhả lại luôn thành công; còn tồn kho và vị trí thì nhả lại có thể HỎNG (ô đã bị người
 * khác lấp đầy), nên không được phép làm chúng trước rồi mới biết mình không có quyền.
 *
 * Trả: số được cấp (>0) · 'FULL' nếu dòng hàng đã đủ · null nếu tranh chấp quá 15 lượt.
 */
async function claimItemQuota(
  itemId: string, want: number, ceiling: number, statusOf: (total: number) => string,
  completeWhenFull?: boolean,
): Promise<{ grant: number; total: number | null } | 'FULL' | null> {
  // Đường NHANH: khoá dòng trong DB (migration 20260906) — 1 lượt gọi thay cho đọc+CAS, và
  // KHÔNG thử lại (người đến sau chờ trên khoá vài ms rồi đọc số mới nhất). Trả luôn TỔNG mới
  // nên caller khỏi đọc lại lần nữa.
  if (completeWhenFull != null) {
    const { data, error } = await supabase.rpc('outbound_claim_quota', {
      p_item_id: itemId, p_want: want, p_ceiling: ceiling,
      p_complete_when_full: completeWhenFull, p_now: now(),
    })
    if (!error && data) {
      const r = data as { grant?: number; total?: number; missing?: boolean }
      if (r.missing) return null
      if (Number(r.grant ?? 0) <= 0) return 'FULL'
      return { grant: Number(r.grant), total: Number(r.total) }
    }
  }
  for (let attempt = 0; attempt < 15; attempt++) {
    const { data: it } = await supabase.from('OutboundItem')
      .select('cartons_scanned').eq('id', itemId).single()
    if (!it) return null
    const cur = Number(it.cartons_scanned ?? 0)
    const grant = Math.min(want, ceiling - cur)
    if (grant <= 0) return 'FULL'
    const next = cur + grant
    const { data: applied } = await supabase.from('OutboundItem')
      .update({ cartons_scanned: next, status: statusOf(next), updated_at: now() })
      .eq('id', itemId).eq('cartons_scanned', cur).select('id')
    if (applied?.length) return { grant, total: next }
    await new Promise(r => setTimeout(r, 10 + Math.floor(Math.random() * (30 + attempt * 20))))
  }
  return null
}

/** Đọc lại TỔNG đã quét của dòng hàng (sau khi hạn mức đã đặt gạch) — chỉ để trả về màn quét. */
async function currentItemScanned(itemId: string): Promise<number | null> {
  const { data } = await supabase.from('OutboundItem').select('cartons_scanned').eq('id', itemId).maybeSingle()
  return data ? Number(data.cartons_scanned ?? 0) : null
}

function parsePlannedDate(group_code: string): string | null {
  const parts = group_code.split('_')
  // New format: warehouseCode_X|N_ddmmyy_stt  (parts[1] is 'X' or 'N')
  // Old format: ddmmyy_Kho_stt                (parts[0] is 6-digit date)
  const rawDate = (parts.length >= 4 && (parts[1] === 'X' || parts[1] === 'N'))
    ? parts[2]
    : parts[0]
  if (!rawDate || rawDate.length !== 6) return null
  const dd = rawDate.slice(0, 2)
  const mm = rawDate.slice(2, 4)
  const yy = rawDate.slice(4, 6)
  const d = new Date(Date.UTC(2000 + parseInt(yy), parseInt(mm) - 1, parseInt(dd)))
  if (isNaN(d.getTime())) return null
  return d.toISOString().slice(0, 10)
}

/** Xoá mềm (OBSOLETE) các dòng OD theo id — lô 300 id/lệnh (20/11: trước đây MỘT lệnh update cho MỖI dòng, bắn song song
 *  không giới hạn ⇒ file VL06O bỏ vài trăm dòng = vài trăm request cùng lúc vào ~10 khe PostgREST, và lỗi bị nuốt). */
export async function markOdLinesObsolete(ids: string[], at: string): Promise<void> {
  for (let i = 0; i < ids.length; i += 300) {
    const { error } = await supabase.from('erp_outbound_orders')
      .update({ sync_status: 'OBSOLETE', updated_at: at }).in('id', ids.slice(i, i + 300))
    if (error) throw new Error(error.message)
  }
}

/** Ô số lượng của file Xuất kho (export cho test — backend/tests/unit/outboundQty.test.ts). */
export function parseDecimal(val: unknown): number {
  // Số lượng/khối lượng xuất — luôn KHÔNG âm & hữu hạn. Âm/Infinity/NaN → 0 (chống
  // giá trị rác từ Excel/paste như "1e999", "-50" làm sai tồn/xuất).
  // Chuẩn số VN qua MỘT nguồn (utils/excelNumber → parseVnNumber). Bản chép tay cũ thiếu nhánh "một chấm + đúng 3 chữ số
  // = nghìn" ⇒ ô chữ "1.234" thùng đọc thành 1,234 (20/11, lớp vnNumber).
  const n = excelNumber(val)
  return n != null && Number.isFinite(n) && n >= 0 ? n : 0
}

function validateGroupCode(gc: string): string | null {
  const parts = gc.split('_')
  // Bắt buộc format mới: Mãkho_X_ddmmyy_stt (vd: 88888888_X_060626_01)
  if (parts.length < 4 || (parts[1] !== 'X' && parts[1] !== 'N'))
    return 'Số xe phải có định dạng Mãkho_X_ddmmyy_stt (vd: 88888888_X_060626_01)'
  if (!/^\d{6}$/.test(parts[2]))              return 'Phần ngày trong Số xe phải là 6 chữ số ddmmyy'
  if (!/^\d+$/.test(parts[parts.length - 1])) return 'Phần cuối Số xe phải là số thứ tự (01, 02…)'
  if (!parsePlannedDate(gc))                  return 'Ngày trong Số xe không hợp lệ'
  return null
}

// parseExcelDate → utils/excelCells.ts (22/09), import ở đầu file.

function isExcludedFromCount(item: any): boolean {
  return item.material?.no_qr_tracking === true
}

// ─── Fetch full GDO ───────────────────────────────────────────

async function fetchGDOFull(id: string) {
  const { data: gdo, error } = await supabase.from('GroupDeliveryOrder')
    // `work_mode` (10/09): trang chuyến phải biết kho có chạy Hướng dẫn không — chuyến ĐANG XUẤT ở kho
    // Hướng dẫn mà 0 việc là BẤT THƯỜNG (bật cờ sau khi chuyến đã bắt đầu ⇒ không ai sắp lại hộ), phải
    // hiện lý do + nút Sắp lại chứ không ẩn khối đi như trước. Đi ké embed sẵn có, không thêm round-trip.
    // `vehicle_model` (31/10): dòng xe CON của chuyến — sơ đồ Xếp xe 3D lấy TẢI TRỌNG ở đây (bốc xá trải tới cửa theo % tải)
    .select('*, warehouse:Warehouse(id,code,name,inventory_mode,work_mode,require_weigh_on_start,require_gate_on_start), gate_registration:gate_registrations!gate_registration_id(id,registration_number,date,license_plate,company_name_raw,driver_name,status,direction,registered_at,entry_at,exit_at,called_at), dock:Location!dock_location_id(id,location_code,row,kind,dock_capacity), vehicle_model:vehicle_model!vehicle_model_id(id,sap_code,name,capacity_mode,max_pallets,max_tons,max_drops,tariff_unit,is_active)')
    .eq('id', id).single()
  if (error || !gdo) return null
  type VmRow = { id: string; sap_code: string; name: string; capacity_mode: string | null; max_pallets: number | null; max_tons: number | string | null; max_drops: number | null; tariff_unit: string | null; is_active: boolean }
  const vm0 = gdo as unknown as { warehouse_id?: string | null; vehicle_model?: VmRow | null }

  // Phiếu cân gắn chuyến + ước tính KL hàng (kg) — đối chiếu KL cân thực với KL tính từ
  // Material.weight_kg (migration 20260801_weigh_gate). RPC quét cả chuyến (DO⋈Item⋈Material) mà
  // fetchGDOFull nằm trên đường nóng (mọi mutation + refetch sau mỗi lần quét) → CHỈ chạy khi kho
  // bật rule cân; kho khác chạy bù nếu chuyến CÓ phiếu gắn tay (hiếm).
  const requireWeighFlag = (gdo as unknown as { warehouse?: { require_weigh_on_start?: boolean | null } | null }).warehouse?.require_weigh_on_start === true
  const [wtRes, westRes0, vmOverrides] = await Promise.all([
    supabase.from('WeighTicket')
      .select('id, ticket_no, weigh_date, license_plate, tare_kg, gross_kg, net_kg, is_complete, in_time, out_time')
      .eq('gdo_id', id).order('in_time', { ascending: true, nullsFirst: false }),
    requireWeighFlag
      ? supabase.rpc('gdo_weight_estimates', { p_gdo_ids: [id] })
      : Promise.resolve({ data: null as unknown }),
    // sức chứa của dòng xe HIỆU LỰC theo kho (kho đè ?? Chung) — cùng luật cột Tải ở danh sách; đi song song, không thêm round-trip
    vm0.vehicle_model && vm0.warehouse_id ? loadWarehouseOverrides(vm0.warehouse_id) : Promise.resolve([]),
  ])
  const vmEff = vm0.vehicle_model
    ? applyWarehouseOverrides([{ ...vm0.vehicle_model, max_tons: vm0.vehicle_model.max_tons == null ? null : Number(vm0.vehicle_model.max_tons) }], vmOverrides)[0]
    : null
  let westData = westRes0.data
  if (!requireWeighFlag && (wtRes.data ?? []).length > 0)
    westData = (await supabase.rpc('gdo_weight_estimates', { p_gdo_ids: [id] })).data
  const weightEstimate = (Array.isArray(westData) ? westData : [])[0] ?? null

  // LOẠI XE DỰ KIẾN từ lệnh vận chuyển (KHVC, order_code = Số xe): chuyến CHƯA gắn biển số thì đây
  // là nguồn DUY NHẤT để sơ đồ xếp xe biết vẽ theo XE PALLET hay xe thường — trước 26/08 màn 3D chỉ
  // suy từ biển số nên mọi chuyến đang lên kế hoạch đều mặc định "Xe thường" (đo đơn thật 15/08:
  // 55/95 chuyến chưa gắn xe có kế hoạch khai XE PALLET, 14 chuyến khai CONTAINER — vẽ sai hẳn kiểu).
  // CHỈ hỏi khi chưa có biển: chuyến đang xuất luôn có biển ⇒ không thêm round-trip vào đường nóng.
  const plateNow = (gdo as unknown as { license_plate?: string | null }).license_plate
  let plannedVehicleType: string | null = null
  if (!plateNow) {
    const { data: tord } = await supabase.from('TmsOrder')
      .select('vehicle_type')
      .eq('order_code', (gdo as unknown as { group_code: string }).group_code)
      .limit(1).maybeSingle()
    plannedVehicleType = (tord as { vehicle_type?: string | null } | null)?.vehicle_type ?? null
  }

  const dos = await fetchAllRowsParallel(() => supabase.from('OutboundDelivery')
    .select('*').eq('gdo_id', id).order('delivery_code').order('id'))

  const doIds = (dos ?? []).map((d: any) => d.id)

  // Detail chuyến phải ĐỦ item/scan (chuyến >1000 scan: cap-1000 làm "đã quét" hiển thị thiếu)
  const items = doIds.length
    ? await fetchAllByIdChunks(doIds, chunk => supabase.from('OutboundItem')
        .select('*, material:Material(id,material_code,short_name,custom_short_name,category,cartons_per_pallet,warehouse_pallet_overrides,weight_kg,shelf_life_days,no_qr_tracking,carton_length_mm,carton_width_mm,carton_height_mm,max_stack_layers,loose_stack_layers,stack_on_top,is_pallet_carrier,pallet_color,base_unit,entry_unit,units_per_carton)')
        .in('do_id', chunk)
        .order('id'))
    : []

  // Kho QTY → ép mọi item thành no-QR hiệu lực (hiển thị + logic manual downstream)
  markItemsNoQrIfQty(
    (items ?? []) as unknown as Parameters<typeof markItemsNoQrIfQty>[0],
    (gdo as unknown as { warehouse?: { inventory_mode?: string | null } | null }).warehouse?.inventory_mode,
  )

  const itemIds = (items ?? []).map((i: any) => i.id)
  const scans = itemIds.length
    ? await fetchAllByIdChunks(itemIds, chunk => supabase.from('OutboundScanEntry')
        .select('*, scanned_by_emp:Employee!scanned_by(id, name)').in('item_id', chunk).order('id'))
    : []

  // Map item_id → shelf_life_days để tính pct_date cho từng scan entry
  const itemShelfMap = new Map<string, number>()
  for (const item of (items ?? [])) {
    itemShelfMap.set(item.id, item.material?.shelf_life_days ? Number(item.material.shelf_life_days) : 0)
  }
  const nowMs = Date.now()

  const scansByItem = new Map<string, any[]>()
  for (const s of (scans ?? [])) {
    // Ưu tiên pct_date đã lưu (cứng tại thời điểm quét); fallback tính động cho entries cũ chưa có
    let pct_date: number | null
    if (s.pct_date !== null && s.pct_date !== undefined) {
      pct_date = s.pct_date
    } else {
      const shelfDays = itemShelfMap.get(s.item_id) ?? 0
      pct_date = null
      if (shelfDays > 0 && s.production_date) {
        // qua helper chung (đọc mốc DB như UTC — C45 lặp 14/12), không tự chép công thức %Date
        const p = computePctDate({ production_date: s.production_date, shelf_life_days: shelfDays }, null, nowMs)
        pct_date = pctDateShown(p)
      }
    }
    const list = scansByItem.get(s.item_id) ?? []
    list.push({ ...s, pct_date })
    scansByItem.set(s.item_id, list)
  }

  const itemsByDO = new Map<string, any[]>()
  for (const item of (items ?? [])) {
    const list = itemsByDO.get(item.do_id) ?? []
    list.push({ ...item, scan_entries: scansByItem.get(item.id) ?? [] })
    itemsByDO.set(item.do_id, list)
  }

  // Ô tổng KẾ HOẠCH LẤY HÀNG (Directed Work 1c) — 1 câu, chỉ để trang chuyến hiện dải "Sắp quét"
  // và thanh tiến độ. Chuyến kho Thủ công không có việc nào ⇒ mảng rỗng, FE tự ẩn khối.
  // Phân trang (OUT-24, 15/12): đọc trần bị cắt ở 1.000 việc ⇒ dải "Sắp quét" đếm thiếu mà không báo.
  const taskRows = await fetchAllRowsParallel(() => supabase.from('wms_tasks')
    .select('status, needs_lower, lowered_at, moved_at').eq('gdo_id', id).order('id'))
  const tr = taskRows as { status: string; needs_lower: boolean; lowered_at: string | null; moved_at: string | null }[]
  const tasksSummary = tr.length ? {
    total:    tr.filter(t => t.status === 'PENDING' || t.status === 'DONE').length,
    pending:  tr.filter(t => t.status === 'PENDING').length,
    done:     tr.filter(t => t.status === 'DONE').length,
    to_lower: tr.filter(t => t.status === 'PENDING' && t.needs_lower && !t.lowered_at).length,
    to_move:  tr.filter(t => t.status === 'PENDING' && !t.moved_at && (!t.needs_lower || !!t.lowered_at)).length,
    skipped:  tr.filter(t => t.status === 'SKIPPED').length,
  } : null

  // Kho nhận theo mối nối khách trỏ kho + gợi ý "trông như kho WMS mà chưa trỏ" theo chính sách của kho xuất (28/09)
  const g0 = gdo as unknown as { warehouse_id?: string | null; shipto_party?: string | null }
  const unl = await unlinkedShiptoInfo(g0.warehouse_id, g0.shipto_party)

  return {
    ...gdo,
    dest_warehouse: unl.dest ? { id: unl.dest.id, code: unl.dest.code, name: unl.dest.name, inventory_mode: unl.dest.inventory_mode } : null,
    unlinked_hint: unl.hint && unl.policy !== 'NONE' ? { ...unl.hint, policy: unl.policy } : null,
    planned_vehicle_type: plannedVehicleType,
    vehicle_model: vmEff ? { id: vmEff.id, sap_code: vmEff.sap_code, name: vmEff.name, capacity_mode: vmEff.capacity_mode, max_pallets: vmEff.max_pallets, max_tons: vmEff.max_tons, tariff_unit: vmEff.tariff_unit, underload_pct: null } : null,
    weigh_tickets: wtRes.data ?? [],
    weight_estimate: weightEstimate,
    tasks_summary: tasksSummary,
    delivery_orders: (dos ?? []).map((d: any) => ({
      ...d,
      items: itemsByDO.get(d.id) ?? [],
    })),
  }
}

// ─── List GDOs ────────────────────────────────────────────────

// Ngữ cảnh lọc CHUNG cho list Xuất (2 mode) + summary + facets — parse 1 chỗ để 3 endpoint
// không lệch nhau. Các filter trước đây lọc CLIENT (loại xe/ĐVVT/NPP/mã hàng/loại kho/tình
// trạng) nay nhận qua query CSV và đẩy xuống RPC.
async function getGdoListCtx(req: Request) {
  const q = req.query as Record<string, string>
  const csv = (s?: string) => parseListParam(s) ?? []
  const scopeWarehouseIds = req.user?.warehouse_scope !== 'NATIONAL' ? (req.user?.warehouse_ids ?? []) : []
  const scopeCats = scopeCategoriesOf(req)

  let whIds: string[] | null = null
  let emptyScope = false
  if (scopeWarehouseIds.length > 0) {
    const effective = q.warehouse_id ? scopeWarehouseIds.filter(id => id === q.warehouse_id) : scopeWarehouseIds
    if (effective.length === 0) emptyScope = true
    whIds = effective
  } else if (q.warehouse_id) {
    whIds = [q.warehouse_id]
  }

  // Tìm kiếm: mã chuyến khớp thẳng trong SQL; mã/tên hàng + NPP + tem pallet resolve Ở ĐÂY
  // thành TẬP ID (khuôn listOrders của Nhập kho) — KHÔNG ghép chuỗi trong SQL vì phải quét
  // toàn bảng, không index nào đỡ (ghi chú đầu file migration 20260728).
  const search = (q.search ?? '').trim() || null
  let searchGdoIds: string[] = []
  let tooBroad: string | null = null
  if (search) {
    // Mã / tên hàng · NPP · tem pallet — DB tìm luôn trong kho + khoảng ngày đang xem (RPC outbound_search_gdo_ids, 15/12). Bản cũ lấy tối đa
    // 500 đơn bất kỳ theo tên NPP ⇒ khách lớn tìm ra thiếu chuyến mà không báo; mã hàng thì kéo mọi dòng hàng của cả lịch sử về đây.
    const { data, error } = await supabase.rpc('outbound_search_gdo_ids', {
      p_term: search, p_warehouse_ids: whIds, p_date_from: q.date_from || q.date || null, p_date_to: q.date_to || q.date || null,
    })
    if (error) throw new Error(error.message)
    const hit = data as { ids?: string[]; too_many?: boolean } | null
    if (hit?.too_many) tooBroad = `Từ khóa "${search}" quá chung (khớp trên 5.000 chuyến). Gõ thêm ký tự hoặc thu hẹp khoảng ngày.`
    searchGdoIds = hit?.ids ?? []
  }

  return {
    emptyScope, whIds, scopeCats, tooBroad,
    status: q.status || null, transfer_status: q.transfer_status || null,
    date: q.date || null, date_from: q.date_from || null, date_to: q.date_to || null,
    warehouse_types: csv(q.warehouse_types), export_types: csv(q.export_types),
    dvvts: csv(q.dvvts), npps: csv(q.npps), material_codes: csv(q.material_codes),
    status_labels: csv(q.status_labels),
    search, searchGdoIds,
  }
}
type GdoListCtx = Awaited<ReturnType<typeof getGdoListCtx>>

// Tham số RPC outbound_gdos_page / _summary (PHẢI khớp chữ ký migration 20260728)
function gdoRpcParams(ctx: GdoListCtx): Record<string, unknown> {
  const arr = (a: string[]) => (a.length ? a : null)
  return {
    p_warehouse_ids:    ctx.whIds,
    p_scope_categories: ctx.scopeCats && ctx.scopeCats.length ? ctx.scopeCats : null,
    p_warehouse_types:  arr(ctx.warehouse_types),
    p_status:           ctx.status,
    p_transfer_status:  ctx.transfer_status,
    p_date_from:        ctx.date_from || ctx.date || null,
    p_date_to:          ctx.date_to   || ctx.date || null,
    p_export_types:     arr(ctx.export_types),
    p_dvvts:            arr(ctx.dvvts),
    p_npps:             arr(ctx.npps),
    p_material_codes:   arr(ctx.material_codes),
    p_status_labels:    arr(ctx.status_labels),
    p_search:           ctx.search,
    p_search_gdo_ids:   ctx.search ? ctx.searchGdoIds : null,
  }
}

export async function listGDOs(req: Request, res: Response) {
  try {
    const { warehouse_id, status, date, date_from, date_to, search, transfer_status, page, limit } = req.query as Record<string, string>

    // ── MODE PHÂN TRANG (?page=) — RPC chọn trang id + đếm dưới DB, chỉ enrich 1 trang ──
    if (page) {
      const ctx = await getGdoListCtx(req)
      if (ctx.tooBroad) return fail(res, ctx.tooBroad, 400)
      const pageNum  = Math.max(1, parseInt(page) || 1)
      const limitNum = Math.min(1000, Math.max(1, parseInt(limit) || 200))
      if (ctx.emptyScope) { ok(res, { items: [], total: 0, page: pageNum, limit: limitNum }); return }
      const { data: pg, error: pgErr } = await supabase.rpc('outbound_gdos_page', {
        p_offset: (pageNum - 1) * limitNum, p_limit: limitNum, ...gdoRpcParams(ctx),
      })
      if (pgErr) throw new Error(pgErr.message)
      const ids   = ((pg as { ids?: string[] } | null)?.ids ?? [])
      const total = Number((pg as { total?: number } | null)?.total ?? 0)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let rows: any[] = []
      if (ids.length) {
        rows = await fetchAllByIdChunks(ids, chunk => supabase.from('GroupDeliveryOrder')
          .select('*, warehouse:Warehouse(id,code,name,inventory_mode,unlinked_shipto_policy,dispatch_load_bands,dispatch_underload_pct), forklift_driver:Employee!forklift_driver_id(id,name)')
          .in('id', chunk).order('id'))
        const pos = new Map(ids.map((v, i) => [v, i]))   // `.in()` không giữ thứ tự RPC đã sắp
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        rows.sort((a: any, b: any) => (pos.get(a.id) ?? 0) - (pos.get(b.id) ?? 0))
      }
      ok(res, { items: await enrichGdos(rows), total, page: pageNum, limit: limitNum })
      return
    }

    // ── MODE CŨ (trả MẢNG — back-compat cho consumer khác) ──
    const scopeWarehouseIds = req.user?.warehouse_scope !== 'NATIONAL'
      ? (req.user?.warehouse_ids ?? [])
      : []
    const scopeCats = scopeCategoriesOf(req)

    // Rebuild query mỗi trang (builder PostgREST dùng 1 lần) — phân trang vượt cap ~1000 dòng/response
    // (kho nhiều chuyến/khoảng ngày rộng → trước đây mất chuyến từ dòng 1001).
    const buildQuery = (): any | null => {
      let q = supabase.from('GroupDeliveryOrder')
        .select('*, warehouse:Warehouse(id,code,name,inventory_mode,unlinked_shipto_policy), forklift_driver:Employee!forklift_driver_id(id,name)')
        .order('delivery_date', { ascending: false })
      // Cắt theo Loại hàng được phép: KHÔNG lọc ở SQL nữa — chuyến chở lẫn lưu chuỗi ghép
      // 'FG01+PM01' nên `in.()` (so khớp nguyên chuỗi) ẨN MẤT chuyến (bug 30/07). Lọc bằng
      // categoryAllowed() ngay dưới đây (giao ≥1 loại) — dữ liệu vẫn không rời server.
      if (scopeWarehouseIds.length > 0) {
        const effective = warehouse_id ? scopeWarehouseIds.filter(id => id === warehouse_id) : scopeWarehouseIds
        if (effective.length === 0) return null
        q = effective.length === 1 ? q.eq('warehouse_id', effective[0]) : q.in('warehouse_id', effective)
      } else if (warehouse_id) {
        q = q.eq('warehouse_id', warehouse_id)
      }
      if (status)          q = q.eq('status', status)
      if (transfer_status) q = q.eq('transfer_status', transfer_status)
      if (date)            q = q.eq('delivery_date', date)
      if (date_from)       q = q.gte('delivery_date', date_from)
      if (date_to)         q = q.lte('delivery_date', date_to)
      if (search)          q = q.ilike('group_code', `%${search}%`)
      return q
    }
    if (buildQuery() === null) return ok(res, [])   // scope kho rỗng
    // Trần theo BYTE, không theo dòng (đo 10/08 với 3 tháng dữ liệu: chuyến enrich ≈ 3.300 B/dòng
    // — trần dòng cũ 10.000 tương đương ~33MB, và 1.450 chuyến/29 ngày đã 4,59MB vượt trần Vercel
    // 4,5MB mà hàng rào KHÔNG chặn). Vượt → BÁO RÕ để user thu hẹp, KHÔNG cắt âm thầm.
    const cap = rowCapForBytes(3300)
    const { rows: data, truncated } = await fetchUpTo(buildQuery, cap)
    if (truncated) return fail(res, 400, 'RANGE_TOO_WIDE', LIST_TOO_LARGE_MSG(cap))
    const scoped = scopeCats
      ? (data ?? []).filter((g: { warehouse_type?: string | null }) => categoryAllowed(req, g.warehouse_type))
      : (data ?? [])
    return ok(res, await enrichGdos(scoped))
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ── Enrich list chuyến (dùng chung mode cũ trả mảng + mode phân trang): bulk DO/item +
// breakdown theo (mã × NPP) + tổng thùng/pallet + qty_unit. Logic GIỮ NGUYÊN. ──
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function enrichGdos(data: any[]): Promise<any[]> {
  {
    const gdoIds = (data ?? []).map((g: any) => g.id)
    if (!gdoIds.length) return []

    // Bulk fetch DOs and items for aggregation — CHUNK id 300/lô (khoảng ngày rộng → hàng nghìn
    // gdo/do id nhồi 1 `.in()` = URL quá dài → PostgREST Bad Request) + phân trang trong lô (cap ~1000).
    const dos = await fetchAllByIdChunks(gdoIds, chunk => supabase.from('OutboundDelivery')
      .select('id, gdo_id, distributor_name, delivery_code')
      .in('gdo_id', chunk).order('id'))

    const doIds = (dos ?? []).map((d: any) => d.id)

    const items = await fetchAllByIdChunks(doIds, chunk => supabase.from('OutboundItem')
      .select('id, do_id, cartons_ordered, cartons_scanned, pallets_estimated, loose_picking, material_type, export_type, material_code_raw, material_id, material:Material!material_id(no_qr_tracking, short_name, base_unit, entry_unit, units_per_carton, cartons_per_pallet, warehouse_pallet_overrides, is_pallet_carrier, is_non_stock, weight_kg)')
      .in('do_id', chunk).order('id'))

    // Dòng xe CON của chuyến (23/09) — tên + sức chứa để in cột Tải / Non tải; freight_* đi thẳng từ select('*')
    const vmIds = [...new Set((data ?? []).map((g: any) => g.vehicle_model_id).filter(Boolean))] as string[]
    const whIdsOfGdos = [...new Set((data ?? []).map((g: any) => g.warehouse_id).filter(Boolean))] as string[]
    type VmLite = { id: string; sap_code: string; name: string; parent_type_id: string | null; capacity_mode: string | null; max_pallets: number | null; max_tons: number | string | null; max_drops: number | null; tariff_unit: string | null; is_active: boolean }
    const [vmRows, vmOverridesBy] = await Promise.all([
      vmIds.length ? fetchAllByIdChunks(vmIds, chunk => supabase.from('vehicle_model')
        .select('id, sap_code, name, parent_type_id, capacity_mode, max_pallets, max_tons, max_drops, tariff_unit, is_active').in('id', chunk).order('id')) as Promise<VmLite[]> : Promise.resolve([] as VmLite[]),
      loadWarehouseOverridesMany(whIdsOfGdos),
    ])
    // 03/10: sức chứa HIỆU LỰC theo kho của chuyến; ngưỡng Non tải đọc từ kho (dải theo cha → ngưỡng kho → 70), ô của dòng xe đã bỏ
    const vmByWh = new Map<string, Map<string, VmLite>>()
    const vmAt = (whId: string | null, id: string): VmLite | null => {
      const k = whId ?? ''
      let m = vmByWh.get(k)
      if (!m) {
        const scoped = applyWarehouseOverrides(vmRows.map(v => ({ ...v, max_tons: v.max_tons == null ? null : Number(v.max_tons) })), whId ? (vmOverridesBy.get(whId) ?? []) : [])
        m = new Map(scoped.map(v => [v.id, v])); vmByWh.set(k, m)
      }
      return m.get(id) ?? null
    }
    // Số tham chiếu SAP theo (OD, mã) — tải rơi về đây khi master thiếu quy cách (cùng luật với freightEstimate)
    const sapRefs = await sapLoadRefs((dos ?? []).map((d: any) => d.delivery_code).filter(Boolean))
    const doCodeById = new Map<string, string | null>((dos ?? []).map((d: any) => [d.id, d.delivery_code ?? null]))

    // Kho QTY → ép no-QR hiệu lực cho item của các GDO QTY (do_id → gdo → inventory_mode)
    const gdoModeById = new Map<string, string | null>((data ?? []).map((g: any) => [g.id, g.warehouse?.inventory_mode ?? null]))
    const doToGdo = new Map<string, string>((dos ?? []).map((d: any) => [d.id, d.gdo_id]))
    const qtyItems = (items ?? []).filter((i: any) => {
      const gid = doToGdo.get(i.do_id)
      return gid != null && isQtyLike(gdoModeById.get(gid))
    })
    markItemsNoQrIfQty(qtyItems as unknown as Parameters<typeof markItemsNoQrIfQty>[0], 'QTY')

    // Build lookup maps
    const dosByGdo = new Map<string, any[]>()
    const distributorByDo = new Map<string, string | null>()
    for (const d of (dos ?? [])) {
      const list = dosByGdo.get(d.gdo_id) ?? []
      list.push(d)
      dosByGdo.set(d.gdo_id, list)
      distributorByDo.set(d.id, d.distributor_name ?? null)
    }

    const itemsByDo = new Map<string, any[]>()
    for (const i of (items ?? [])) {
      const list = itemsByDo.get(i.do_id) ?? []
      list.push(i)
      itemsByDo.set(i.do_id, list)
    }
    // Kho nhận (khách trỏ kho) + gợi ý "trông như kho WMS mà chưa trỏ" — hai truy vấn cho cả trang (28/09)
    const dinfo = await destInfoForShiptos((data ?? []).map((g: any) => g.shipto_party as string | null))

    return (data ?? []).map((g: any) => {
      const gdoDOs   = dosByGdo.get(g.id) ?? []
      const di = dinfo.get(String(g.shipto_party ?? '').trim().toUpperCase()) ?? { dest: null, hint: null }
      const unlPolicy = asUnlinkedPolicy(g.warehouse?.unlinked_shipto_policy)
      const gdoItems = gdoDOs.flatMap((d: any) => itemsByDo.get(d.id) ?? [])
      const noqrItems = gdoItems.filter((i: any) => isExcludedFromCount(i))

      const distributorNames = [...new Set(
        gdoDOs.map((d: any) => d.distributor_name).filter(Boolean)
      )]
      const deliveryCodes = [...new Set(
        gdoDOs.map((d: any) => d.delivery_code).filter(Boolean)
      )]
      const firstExportType = gdoItems.find((i: any) => i.export_type)?.export_type ?? null

      // Phân bổ theo (mã hàng × NPP) — gộp để FE lọc theo mã hàng + tổng theo NPP (expand kiểu Inbound).
      // Tính MỌI item (kể cả no_qr_tracking) để khớp tile Tổng thùng (= tất cả).
      const breakdownMap = new Map<string, { material_code: string; material_name: string | null; distributor_name: string | null; cartons: number; cartons_scanned: number; pallets: number }>()
      // BASE UNIT: tổng/breakdown cross-mã = THÙNG QUY ĐỔI (base ÷ hệ_số per mã; mã không entry giữ số)
      const qEntry = (i: any, v: unknown) => qtyEntryDecimal(Number(v ?? 0), (i.material ?? null) as MatUnitsQ | null)
      // Pallet: cột pallets_estimated chỉ có ở luồng cũ — đơn sinh từ KHVC/SAP lưu 0 → tile "Pallet 0" SAI
      // (user 22/07). Fallback tính sống = thùng quy đổi ÷ Thùng/Pallet hiệu lực theo kho (chỉ hiển thị).
      const palletsOf = (i: any) => {
        // Mã PALLET MANG HÀNG (Loscam, cờ is_pallet_carrier — user 22/07): chính là pallet chứa hàng
        // bên trên → cộng vào đếm Pallet là DOUBLE. Loại khỏi đếm; vẫn nằm ở Tổng (k QR) để giao nhận đếm tấm.
        if (i.material?.is_pallet_carrier) return 0
        const stored = Number(i.pallets_estimated ?? 0)
        if (stored > 0) return stored
        const cpp = effCartonsPerPallet((i.material ?? null) as MatPalletUnits | null, g.warehouse_id ?? null)
        if (cpp > 0) return qEntry(i, i.cartons_ordered) / cpp
        // Master thiếu Thùng/Pallet → số SAP của đúng (OD, mã) — CÙNG nguồn với cột Tải (23/09: cột Pallet in 9 còn Tải in 13/17 cho một xe)
        const ref = sapRefs.get(sapRefKey(doCodeById.get(i.do_id), i.material_code_raw))
        return ref?.sap_pallets != null && ref.sap_pallets > 0 ? Number(ref.sap_pallets) : 0
      }
      for (const i of gdoItems) {
        const material_code = i.material_code_raw ?? '(?)'
        const distributor_name = distributorByDo.get(i.do_id) ?? null
        const key = `${material_code}__${distributor_name ?? ''}`
        const cur = breakdownMap.get(key) ?? { material_code, material_name: i.material?.short_name ?? null, distributor_name, cartons: 0, cartons_scanned: 0, pallets: 0 }
        cur.cartons         += qEntry(i, i.cartons_ordered)
        cur.cartons_scanned += qEntry(i, i.cartons_scanned)
        cur.pallets         += palletsOf(i)
        breakdownMap.set(key, cur)
      }

      // BASE UNIT hiển thị (user 22/07): FE cần hiện "thùng + base" (vd 146 thùng + 4 chai) theo đơn vị
      // KHAI BÁO, không chỉ decimal thùng ("146.083" bị đọc nhầm 146k ở VN). Nếu MỌI item cùng
      // (base_unit,entry_unit,units_per_carton) → gửi tổng BASE thô + qty_unit để FE qtySplit ra thùng+base;
      // nhiều mã khác đơn vị (chai+hộp+kg) → qty_unit=null, FE giữ decimal thùng quy đổi (format vi-VN).
      const unitKeys = new Set(gdoItems.map((i: any) => {
        const m = i.material
        return m ? `${m.base_unit ?? ''}|${m.entry_unit ?? ''}|${m.units_per_carton ?? ''}` : 'null'
      }))
      const uniformMat = (unitKeys.size === 1 && !unitKeys.has('null'))
        ? (gdoItems.find((i: any) => i.material)?.material ?? null) : null
      // một MÃ duy nhất ⇒ gắn id để FE tra quy cách gợi ý (đường: dòng "150 bao" dưới ô tổng)
      const matIds = new Set(gdoItems.map((i: any) => i.material_id ?? null))
      const qty_unit = uniformMat
        ? { base_unit: uniformMat.base_unit ?? null, entry_unit: uniformMat.entry_unit ?? null, units_per_carton: uniformMat.units_per_carton ?? null,
            id: matIds.size === 1 ? ([...matIds][0] as string | null) : null }
        : null
      // 27/11: tổng theo TỪNG đơn vị chính ("10 thùng · 1.000 kg") — không cộng thùng với kg (user chốt; qtyTotalsByUnit dùng chung FE)
      const byUnit = (list: any[]) => qtyTotalsByUnit(list.map((i: any) => ({ qty: Number(i.cartons_ordered ?? 0), mat: (i.material ?? null) as MatUnitsQ | null })))

      // Tải THẬT của chuyến theo master (pallet thập phân + tấn) → % tải so sức chứa dòng xe con. Cột trên list tính
      // SỐNG (không đọc freight_detail) để đổi dòng hàng là đổi ngay; cước thì đọc cột đã ghi (cần bảng cước).
      const loads = gdoItems.map((i: any) => loadOfWithSap(Number(i.cartons_ordered ?? 0), (i.material ?? null) as LoadMat | null, g.warehouse_id ?? null,
        sapRefs.get(sapRefKey(doCodeById.get(i.do_id), i.material_code_raw))))
      const loadSum = sumLoads(loads)
      const vm = g.vehicle_model_id ? vmAt(g.warehouse_id ?? null, g.vehicle_model_id) : null
      const tons = loadSum.kg == null ? null : Math.round(loadSum.kg) / 1000
      const underload_pct = underloadPctAt(g.warehouse ?? null, vm?.parent_type_id ?? null)
      const util = loadUtilization(vm ? { ...vm, underload_pct } : null, loadSum.pallets, tons)

      return {
        ...g,
        dest_warehouse: di.dest ? { id: di.dest.id, code: di.dest.code, name: di.dest.name, inventory_mode: di.dest.inventory_mode } : null,
        unlinked_hint: !di.dest && di.hint && unlPolicy !== 'NONE' ? { ...di.hint, policy: unlPolicy } : null,
        vehicle_model: vm ? { id: vm.id, sap_code: vm.sap_code, name: vm.name, capacity_mode: vm.capacity_mode, max_pallets: vm.max_pallets, max_tons: vm.max_tons, tariff_unit: vm.tariff_unit, underload_pct } : null,
        load: { pallets: loadSum.pallets, tons, incomplete: loadSum.incomplete, ...util },
        do_count:          gdoDOs.length,
        distributor_names: distributorNames as string[],
        delivery_codes:    deliveryCodes as string[],
        export_type:       firstExportType,
        // Tổng thùng = TẤT CẢ item (gồm hàng no_qr); thêm total_cartons_noqr = riêng hàng không QR.
        total_cartons:      gdoItems.reduce((s: number, i: any) => s + qEntry(i, i.cartons_ordered),   0),
        total_cartons_noqr: noqrItems.reduce((s: number, i: any) => s + qEntry(i, i.cartons_ordered),  0),
        total_pallets:      gdoItems.reduce((s: number, i: any) => s + palletsOf(i), 0),
        total_loose:        gdoItems.reduce((s: number, i: any) => s + qEntry(i, i.loose_picking), 0),
        // Tổng BASE thô (chỉ ý nghĩa khi qty_unit != null) → FE tách "thùng + base" theo đơn vị khai báo.
        total_cartons_base: gdoItems.reduce((s: number, i: any) => s + Number(i.cartons_ordered ?? 0), 0),
        total_noqr_base:    noqrItems.reduce((s: number, i: any) => s + Number(i.cartons_ordered ?? 0), 0),
        total_loose_base:   gdoItems.reduce((s: number, i: any) => s + Number(i.loose_picking ?? 0), 0),
        qty_unit,
        qty_by_unit:      byUnit(gdoItems),
        qty_by_unit_noqr: byUnit(noqrItems),
        item_breakdown:    [...breakdownMap.values()],
      }
    })
  }
}

// ── Tổng SummaryBand + bảng "Phân bổ theo NPP" — SQL trên TOÀN BỘ kết quả lọc ──
export async function listGDOsSummary(req: Request, res: Response) {
  try {
    const ctx = await getGdoListCtx(req)
    if (ctx.tooBroad) return fail(res, ctx.tooBroad, 400)
    if (ctx.emptyScope) {
      return ok(res, { count: 0, completed: 0, cartons: 0, cartons_qr: 0, cartons_noqr: 0, pallets: 0, npp_breakdown: [] })
    }
    const { data, error } = await supabase.rpc('outbound_gdos_summary', gdoRpcParams(ctx))
    if (error) throw new Error(error.message)
    return ok(res, data)
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ── Option filter (Loại xe / ĐVVT / NPP / Mã hàng / Loại kho / Tình trạng) — DISTINCT dưới DB ──
export async function listGDOsFacets(req: Request, res: Response) {
  try {
    const ctx = await getGdoListCtx(req)
    if (ctx.emptyScope) {
      return ok(res, { export_types: [], dvvts: [], warehouse_types: [], npps: [], status_labels: [], materials: [] })
    }
    const { data, error } = await supabase.rpc('outbound_gdos_facets', {
      p_warehouse_ids:    ctx.whIds,
      p_scope_categories: ctx.scopeCats && ctx.scopeCats.length ? ctx.scopeCats : null,
      p_date_from:        ctx.date_from || ctx.date || null,
      p_date_to:          ctx.date_to   || ctx.date || null,
    })
    if (error) throw new Error(error.message)
    return ok(res, data)
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Tra cứu chuyến xuất theo tem pallet ──────────────────────
// Cho ô tìm kiếm ở danh sách Xuất: quét/gõ mã tem pallet → ra chuyến đã xuất pallet đó.
// Chỉ chạy khi user gõ search (FE gọi enabled q≥2) → không phình payload endpoint list nóng.
// pallet_code (OutboundScanEntry) → item_id → OutboundItem.do_id → OutboundDelivery.gdo_id
export async function lookupPalletGdos(req: Request, res: Response) {
  try {
    const q = String(req.query.q ?? '').trim()
    if (q.length < 2) return ok(res, [])
    // Cùng hàm tìm với ô tìm của danh sách (chỉ theo tem) và cùng phạm vi kho
    const { data, error } = await supabase.rpc('outbound_search_gdo_ids', {
      p_term: q, p_pallet_only: true,
      p_warehouse_ids: req.user?.warehouse_scope !== 'NATIONAL' ? (req.user?.warehouse_ids ?? []) : null,
    })
    if (error) throw new Error(error.message)
    return ok(res, (data as { ids?: string[] } | null)?.ids ?? [])
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Get GDO detail ───────────────────────────────────────────

export async function getGDO(req: Request, res: Response) {
  try {
    const result = await fetchGDOFull(req.params.id)
    if (!result) return fail(res, 'Không tìm thấy chuyến xe', 404)
    // Chống IDOR: chỉ đọc chuyến thuộc kho + loại trong phạm vi user (mirror listGDOs)
    if (!(await guardGdoScope(req, res, req.params.id))) return
    if (!categoryAllowed(req, (result as { warehouse_type?: string | null }).warehouse_type)) {
      return fail(res, CATEGORY_FORBIDDEN_MSG, 403)
    }
    // Cờ quét-tới-thùng: KHO bật VÀ Loại hàng của chuyến bật → FE mở panel multiscan thùng sau khi quét pallet
    const r = result as { warehouse_id?: string | null; warehouse_type?: string | null; status?: string | null; plan_dropped?: boolean | null }
    // 24/10 (rà chuỗi điều vận): cổng SAP (DO bị SAP bỏ / thay, việc Cần xử lý) trước chỉ lộ ra khi kho BẤM nút và bị 409 — nay trang chi tiết
    // hiện sẵn băng nhắc. Cùng một hàm với cổng chặn (nhớ 30 s) nên không lệch nhau.
    const [cartonPolicy, sap_issue] = await Promise.all([
      warehouseCartonScanPolicy(r.warehouse_id, r.warehouse_type),
      r.status !== 'COMPLETED' && r.plan_dropped !== true ? sapIssueError(req.params.id, 'làm tiếp') : Promise.resolve(null),
    ])
    return ok(res, { ...result, carton_scan_enabled: cartonPolicy.enabled, carton_scan_require_full: cartonPolicy.requireFull, sap_issue })
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// PATCH /wms/outbound/scan-entries/:scanId/cartons — đính danh sách mã THÙNG vào 1 dòng scan pallet
// (truy vết, KHÔNG đụng tồn/cartons_scanned). Lưu CẢ thùng lạ mã hàng (match=false) để giữ vết.
// FE gửi FULL danh sách hiện tại mỗi lần lưu (replace, idempotent).
export async function attachCartonScans(req: Request, res: Response) {
  try {
    const { scanId } = req.params
    const { cartons } = req.body as { cartons?: { code?: string; match?: boolean; at?: string }[] }
    if (!Array.isArray(cartons)) return fail(res, 'cartons phải là mảng', 400)

    const { data: scan } = await supabase.from('OutboundScanEntry').select('id, item_id').eq('id', scanId).maybeSingle()
    if (!scan) return fail(res, 'Không tìm thấy dòng quét', 404)
    // Chuỗi scan → item → DO → GDO để kiểm phạm vi kho (chống IDOR)
    const { data: item } = await supabase.from('OutboundItem').select('do_id').eq('id', (scan as { item_id: string }).item_id).maybeSingle()
    const { data: doRow } = item ? await supabase.from('OutboundDelivery').select('gdo_id').eq('id', (item as { do_id: string }).do_id).maybeSingle() : { data: null }
    const { data: gdo } = doRow ? await supabase.from('GroupDeliveryOrder').select('status, warehouse_id, warehouse_type').eq('id', (doRow as { gdo_id: string }).gdo_id).maybeSingle() : { data: null }
    const g = gdo as { status?: string; warehouse_id?: string | null } | null
    { const se = gdoScopeError(req, g as GdoScopeRow | null); if (se) return fail(res, se, 403) }   // kho + loại kho (OUT-06)
    if (g?.status === 'PAUSED') return fail(res, 'Chuyến xe đang tạm dừng — không thể lưu', 400)

    // Chuẩn hóa + loại trùng theo mã (giữ lần quét đầu)
    const seen = new Set<string>()
    const clean: { code: string; match: boolean; at: string }[] = []
    for (const c of cartons) {
      const code = normalizeQR(String(c?.code ?? ''))
      if (!code || seen.has(code)) continue
      seen.add(code)
      clean.push({ code, match: c?.match !== false, at: typeof c?.at === 'string' ? c.at : now() })
    }
    const { error } = await supabase.from('OutboundScanEntry')
      .update({ carton_scans: clean, updated_at: now() }).eq('id', scanId)
    if (error) return fail(res, `Lỗi lưu mã thùng: ${error.message}`, 500)
    return ok(res, { id: scanId, carton_count: clean.length })
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── DVVT trên phiếu xuất khớp 1 ĐVVT hoặc NCC (code/alias/tên) → chuẩn hoá về TÊN chính tắc ──
// NCC cũng có lúc TỰ CHỞ hàng của họ → nhận cả type NCC làm đơn vị vận tải, không chỉ ĐVVT.
// Trả { ok, name }: trống → ok(null); khớp → ok(tên chính tắc); không khớp → !ok (chặn, báo lỗi).
async function buildDvvtResolver() {
  const data = await fetchAllRowsParallel(() => supabase.from('TransportCompany').select('code, name, alias_codes').in('type', ['ĐVVT', 'NCC']).order('id'))
  const byKey = new Map<string, string>()
  for (const c of data as { code: string; name: string; alias_codes: string[] | null }[]) {
    const nm = String(c.name).trim()
    if (c.code) byKey.set(String(c.code).trim().toLowerCase(), nm)
    byKey.set(nm.toLowerCase(), nm)
    for (const a of (c.alias_codes ?? [])) { const k = String(a).trim().toLowerCase(); if (k) byKey.set(k, nm) }
  }
  return (raw: string | null | undefined): { ok: boolean; name: string | null } => {
    const k = String(raw ?? '').trim().toLowerCase()
    if (!k) return { ok: true, name: null }
    const nm = byKey.get(k)
    return nm ? { ok: true, name: nm } : { ok: false, name: null }
  }
}

// ─── Create GDO manually ──────────────────────────────────────

// Sinh group_code kế tiếp theo prefix + insert GDO — retry+jitter khi đụng unique index group_code
// (nhiều người tạo đơn cùng kho/ngày ĐỒNG THỜI sẽ tính ra cùng số thứ tự; thua race thì tính lại số mới,
// không nhả 500 "duplicate key" cho user). Dùng chung createGDO + quickExportGDO.
async function insertGdoNextCode(prefix: string, row: Record<string, unknown>): Promise<{ group_code: string; error?: undefined; conflict?: undefined } | { error: string; conflict?: boolean; group_code?: undefined }> {
  // Sinh số chuyến tuần tự dưới tranh chấp: đọc max + insert; đụng unique → retry + jitter/backoff.
  // Cạn retry (nhiều người tạo CÙNG kho+ngày cùng lúc) → conflict=true để caller trả 409 RETRYABLE (không 500 che message).
  for (let attempt = 0; attempt < 16; attempt++) {
    // Phân trang (10/12): đọc trần bị cắt ở 1.000 chuyến / kho / ngày ⇒ trùng số mãi. Giữ luật đọc số cũ (đoạn sau dấu _ cuối).
    const existing = await fetchAllRowsParallel(() => supabase.from('GroupDeliveryOrder').select('id, group_code').ilike('group_code', `${prefix}%`).order('id'))
    const maxNum = (existing as { group_code: string }[]).reduce((m, r) => Math.max(m, parseInt(r.group_code.split('_').at(-1) ?? '') || 0), 0)
    const group_code = `${prefix}${String(maxNum + 1).padStart(2, '0')}`
    const { error } = await supabase.from('GroupDeliveryOrder').insert({ ...row, group_code })
    if (!error) return { group_code }
    if (!/duplicate|unique/i.test(error.message)) return { error: error.message }
    await new Promise(r => setTimeout(r, 20 + Math.floor(Math.random() * (60 + attempt * 40))))
  }
  return { error: 'Số chuyến đang bị nhiều người tạo cùng lúc — vui lòng bấm Lưu lại.', conflict: true }
}

// %Date máy áp theo Khách hàng/Kênh cho MỘT chuyến (đơn tạo tay · thêm dòng tay · sửa đơn).
// Đường upload dùng `loadPolicyCtx` một lần cho cả file; ở đây chỉ một kho + một ship-to nên nạp
// gọn rồi trả hàm thuần. Luật nằm ở services/dateRulePolicy.ts — KHÔNG chép lại thang ưu tiên.
// Mức nay phụ thuộc LOẠI HÀNG của mã (khách A: FG01 ≥ 70 %, FG02 ≥ 35 ngày) và HẠN DÙNG khai ở
// danh mục (mã không đo được date thì hệ thống tự đặt "không đòi mốc") ⇒ hàm trả về nhận thêm 2
// trường đó. Thiếu chúng thì mọi dòng rơi về mức "mọi loại hàng" — sai âm thầm, không lỗi nào nổi.
type DateRuleItemIn = {
  header_text: string | null; date_required: number | null
  category?: string | null; shelf_life_days?: number | null
}
async function autoDateRuleFor(
  whId: string | null | undefined, shipto: string | null | undefined, actor: string | null,
): Promise<(it: DateRuleItemIn) => DateRule | null> {
  const ctx = await loadPolicyCtx([whId ?? null], [shipto ?? null])
  return it => resolveDateRule(ctx, {
    warehouseId: whId, shipto, headerText: it.header_text, dateRequired: it.date_required,
    category: it.category ?? null, shelfLifeDays: it.shelf_life_days ?? null,
    existing: null, actor,
  }).rule
}

// ─── Kho phụ nội bộ (Warehouse.parent_warehouse_id) — luật quỹ đạo ───────────
// Kho phụ CHỈ XUẤT tới kho parent của nó (xuất trả) hoặc xuất tiêu hao (không gắn ship-to). Chiều NHẬP: nhận chuyển kho
// từ parent, hoặc tự tạo phiếu nhập như kho thường (user chốt 19/11). Cặp parent↔con được nới biển số khi Bắt đầu/Xuất luôn.
type OrbitWh = { id: string; name: string; parent_warehouse_id: string | null }
type ShiptoWh = { id: string; code: string; name: string; inventory_mode?: string | null; parent_warehouse_id?: string | null }

/**
 * KHO ĐÍCH của một mã ship-to — MỘT cửa tra cho cả 3 chỗ đang cần (chuyển kho tự sinh, luật quỹ đạo
 * kho phụ, cặp nội bộ) = `services/transferDest` — CHỈ `Customer.warehouse_id` (user chốt 28/09: kho WMS là
 * plant, khách trỏ kho là mối nối duy nhất). Nấc `Warehouse.code`/`shipto_codes` và dò TÊN đã bỏ: đo staging
 * 28/09 chúng là đường thật sự chạy (0/213 khách trỏ kho) và đổi tên kho là luật chuyển kho đổi âm thầm.
 */
async function warehouseByShipto(shipto: string | null | undefined): Promise<ShiptoWh | null> {
  const d = (await destInfoOfShipto(shipto)).dest
  return d ? { id: d.id, code: d.code, name: d.name, inventory_mode: d.inventory_mode, parent_warehouse_id: d.parent_warehouse_id } : null
}

/**
 * Chính sách của KHO XUẤT với ship-to "trông như kho WMS mà chưa trỏ" (`Warehouse.unlinked_shipto_policy`, 28/09):
 * NONE = im · WARN = màn hình nhắc (chip, không chặn) · BLOCK = không cho Hoàn thành tới khi trỏ kho. Gợi ý = tên khách
 * trùng đúng một kho đang hoạt động — chính phép dò tên cũ, nay chỉ gợi ý, không tự nối. Khách ngoài không bao giờ bị nhắc.
 */
async function unlinkedShiptoInfo(sourceWhId: string | null | undefined, shipto: string | null | undefined): Promise<DestInfo & { policy: 'NONE' | 'WARN' | 'BLOCK' }> {
  const info = await destInfoOfShipto(shipto)
  if (info.dest || !info.hint || !sourceWhId) return { ...info, policy: 'NONE' }
  const { data } = await supabase.from('Warehouse').select('unlinked_shipto_policy').eq('id', sourceWhId).maybeSingle()
  return { ...info, policy: asUnlinkedPolicy((data as { unlinked_shipto_policy?: string | null } | null)?.unlinked_shipto_policy) }
}
async function shiptoBlockError(sourceWhId: string | null | undefined, shipto: string | null | undefined): Promise<string | null> {
  const u = await unlinkedShiptoInfo(sourceWhId, shipto)
  return u.policy === 'BLOCK' && u.hint
    ? `Ship-to ${String(shipto ?? '').trim()} chưa trỏ kho nhận nhưng trùng tên kho "${u.hint.warehouse_name}" trong WMS — kho này đặt CHẶN hoàn thành tới khi khai (Cài đặt WMS → Kho → Ship-to nhận, hoặc Khách hàng → Kho nhận).`
    : null
}

async function orbitWhByShipto(shipto: string | null | undefined): Promise<OrbitWh | null> {
  const w = await warehouseByShipto(shipto)
  return w ? { id: w.id, name: w.name, parent_warehouse_id: w.parent_warehouse_id ?? null } : null
}

async function parentOfWh(whId: string | null | undefined): Promise<string | null> {
  if (!whId) return null
  const { data } = await supabase.from('Warehouse')
    .select('parent_warehouse_id').eq('id', whId).maybeSingle()
  return (data as { parent_warehouse_id: string | null } | null)?.parent_warehouse_id ?? null
}

// Trả message lỗi khi đơn xuất vi phạm quỹ đạo kho phụ, null nếu hợp lệ. Luật nằm ở `orbitErrorOf` (dùng chung với cửa nhập Excel / Kế hoạch xuất).
async function internalOrbitError(sourceWhId: string | null | undefined, shipto: string | null | undefined): Promise<string | null> {
  const dest = await orbitWhByShipto(shipto)
  const source = sourceWhId ? { id: sourceWhId, parent_warehouse_id: await parentOfWh(sourceWhId) } : null
  return orbitErrorOf(source, shipto, dest)
}

// CHUYẾN TRONG KHUÔN VIÊN → biển số tuỳ chọn, miễn cổng / cân / cửa xuất (hàng đi xe nâng / đẩy tay, không lên xe tải):
//   • cặp parent↔kho phụ (cùng site), hai chiều;
//   • kho phụ XUẤT TIÊU HAO (không ship-to) — 26/11 user: "bản chất kho chế biến đâu có yêu cầu biển số xe". Luật quỹ đạo
//     (`internalOrbitError`) đã chỉ cho kho phụ xuất về kho cha hoặc tiêu hao, nên mọi chuyến của kho phụ đều ở trong khuôn viên.
// FE hỏi cùng câu ở `utils/inSiteTrip.ts` (`isInSiteTrip`) — sửa luật thì sửa cả hai.
async function isInSiteTrip(sourceWhId: string | null | undefined, shipto: string | null | undefined): Promise<boolean> {
  if (!sourceWhId) return false
  if (!String(shipto ?? '').trim()) return (await parentOfWh(sourceWhId)) != null
  const dest = await orbitWhByShipto(shipto)
  if (!dest) return false
  return isInSitePair({ id: sourceWhId, parent_warehouse_id: await parentOfWh(sourceWhId) }, dest)
}

// Số thùng/nhặt lẻ từ client phải là số hữu hạn ≥ 0 — số âm/NaN lọt vào phá tổng, shortage, pool (NaN còn 500 lúc insert)
function invalidItemQty(items: Array<{ material_code: string; cartons_ordered: unknown; loose_picking?: unknown }>): string | null {
  for (const i of items) {
    const c = Number(i.cartons_ordered)
    if (!Number.isFinite(c) || c < 0) return `Số thùng không hợp lệ cho mã "${i.material_code}" — phải là số ≥ 0`
    if (i.loose_picking != null) {
      const l = Number(i.loose_picking)
      if (!Number.isFinite(l) || l < 0) return `Số nhặt lẻ không hợp lệ cho mã "${i.material_code}" — phải là số ≥ 0`
    }
  }
  return null
}

// BASE UNIT (đợt 2): số lượng item = SỐ BASE — mã có entry unit phải là SỐ NGUYÊN (luật user 19/07).
// Gọi SAU khi đã resolve material (cần hệ số); mã không resolve được → bỏ qua (không có hệ số để ràng).
function invalidItemQtyBase(
  items: Array<{ material_code: string; cartons_ordered: unknown; loose_picking?: unknown }>,
  matMap: Map<string, MatUnitsQ | null | undefined>,
): string | null {
  for (const i of items) {
    const m = matMap.get(i.material_code) ?? null
    const e1 = qtyIntegerError(Number(i.cartons_ordered), m)
    if (e1) return `Mã "${i.material_code}": ${e1}`
    if (i.loose_picking != null) {
      const e2 = qtyIntegerError(Number(i.loose_picking), m)
      if (e2) return `Mã "${i.material_code}" (nhặt lẻ): ${e2}`
    }
  }
  return null
}

// Upload KH xuất — BASE UNIT: mã có entry → cột Thùng/Hộp/Nhặt lẻ phải SỐ NGUYÊN
// (Hộp + Nhặt lẻ tính theo ĐƠN VỊ GỐC); qty base = Thùng × hệ_số + Hộp. Lỗi kèm GỢI Ý quy đổi.
/** Cột số của file Kế hoạch xuất. Pallet và %Date vốn là số lẻ nhỏ ("19,112" pallet = mười chín phẩy). */
const OUT_NUM_COLS: [string, CellKind][] = [['Thùng', 'num'], ['Hộp', 'num'], ['Nhặt lẻ', 'num'], ['Tải', 'num'], ['Pallet', 'dec'], ['%Date_Yêu cầu', 'dec']]
function uploadRowQtyError(row: Record<string, any>, mu: MatUnitsQ | null | undefined): string | null {
  if (!hasEntry(mu)) return null
  const f = Number(mu!.units_per_carton)
  const bl = unitLabel(mu!.base_unit)
  const thung = parseDecimal(row['Thùng'])
  const hop   = parseDecimal(row['Hộp'])
  const loose = parseDecimal(row['Nhặt lẻ'])
  if (!Number.isInteger(thung)) {
    const goiY = Math.round((thung - Math.floor(thung)) * f)
    return `cột Thùng "${row['Thùng']}" phải là SỐ NGUYÊN (mã ${f} ${bl}/thùng — ${thung} thùng ≈ ${Math.floor(thung)} thùng + ${goiY} ${bl}: ghi ${goiY} vào cột Hộp)`
  }
  // Hộp / Nhặt lẻ theo đơn vị gốc: được lẻ khi đơn vị gốc là đơn vị đo (kg / lít — 27/11), cùng luật baseAllowsDecimal
  if (baseAllowsDecimal(mu)) return null
  if (!Number.isInteger(hop))   return `cột Hộp "${row['Hộp']}" phải là SỐ NGUYÊN (đơn vị ${bl})`
  if (!Number.isInteger(loose)) return `cột Nhặt lẻ "${row['Nhặt lẻ']}" phải là SỐ NGUYÊN (đơn vị ${bl})`
  return null
}
function uploadRowQtyBase(row: Record<string, any>, mu: MatUnitsQ | null | undefined): number {
  const thung = parseDecimal(row['Thùng'])
  if (!hasEntry(mu)) return thung
  return thung * Number(mu!.units_per_carton) + parseDecimal(row['Hộp'])
}

// Thông tin pallet để tính nhặt lẻ (định mức chung + ngoại lệ theo kho + loại kho để tra policy).
export type MatPalletUnits = MatUnitsQ & {
  cartons_per_pallet?: number | null
  warehouse_pallet_overrides?: { warehouse_id: string; cartons_per_pallet: number }[] | null
  category?: string | null
  // Hạn dùng khai ở danh mục — thang Quy định date cần để biết mã này có ĐO ĐƯỢC date không
  // (0/null + tem không mang HSD ⇒ hệ thống tự đặt "không đòi mốc", xem services/dateRulePolicy).
  shelf_life_days?: number | null
}

// ĐỢT 3 — NHẶT LẺ THEO PALLET (user chốt 20/07) + SETTING 2 TẦNG (user chốt 24/08).
// policy.mode: REMAINDER = phần base KHÔNG đủ xếp 1 pallet nguyên (hành vi gốc — thùng lẻ < 1 pallet
// phải nhặt từng thùng); ALL = TOÀN BỘ SL vào nhặt lẻ (POSM soạn full trước); OFF = không nhặt lẻ.
// Trần policy.max_cartons (THÙNG) chỉ áp REMAINDER: phần lẻ vượt trần → 0 (bốc nguyên pallet + khai
// chỗ đặt phần dư nhanh hơn nhặt tay). Tính trên qty base ĐÃ GỘP (nhiều dòng cùng mã/NPP đã cộng lại)
// — KHÔNG tính per-dòng rồi cộng (sẽ thổi loose). REMAINDER với mã không entry / thiếu
// cartons_per_pallet → 0 (không ép nhặt lẻ). Policy lấy từ looseConfigOf(...).of(kho, loại của MÃ).
export function loosePalletRemainder(
  orderedBase: number, mu: MatPalletUnits | null | undefined,
  warehouseId: string | null | undefined, policy: LoosePolicy,
): number {
  if (policy.mode === 'OFF') return 0
  if (policy.mode === 'ALL') return Math.max(0, Number(orderedBase) || 0)
  if (!hasEntry(mu)) return 0
  const cpp = effCartonsPerPallet(mu, warehouseId ?? null)
  const palletBase = cpp > 0 ? cpp * Number(mu!.units_per_carton) : 0
  if (palletBase <= 0) return 0
  const rem = Number(orderedBase) % palletBase
  // Trần thùng: so trên PHẦN LẺ quy thùng của chính mã đó
  if (policy.max_cartons != null && rem > policy.max_cartons * Number(mu!.units_per_carton)) return 0
  return rem
}

// Resolver policy nhặt lẻ 2 tầng — mirror rotationConfigOf (2 câu cho CẢ danh sách kho; null = mọi
// kho, cho upload nhiều kho). Trả HÀM tra theo (kho, loại kho của MÃ HÀNG) — caller tự ghép 2 map
// là đường đẻ bản luật chép tay thứ hai.
export interface LooseResolver {
  of: (warehouseId: string | null | undefined, category: string | null | undefined) => LoosePolicy
}
export async function looseConfigOf(warehouseIds: string[] | null): Promise<LooseResolver> {
  const FALLBACK: LoosePolicy = { mode: 'REMAINDER', max_cartons: null }
  const ids = warehouseIds ? [...new Set(warehouseIds.filter(Boolean))] : null
  if (ids && !ids.length) return { of: () => FALLBACK }
  const whQ = () => supabase.from('Warehouse').select('id, loose_mode, loose_max_cartons')
  const cfgQ = () => supabase.from('warehouse_type_configs').select('warehouse_id, type_code, loose_mode, loose_max_cartons')
  const [whs, cfgs] = await Promise.all(ids
    ? [fetchAllByIdChunks(ids, chunk => whQ().in('id', chunk).order('id')),
       fetchAllByIdChunks(ids, chunk => cfgQ().in('warehouse_id', chunk).order('warehouse_id'))]
    : [fetchAllRowsParallel(() => whQ()), fetchAllRowsParallel(() => cfgQ())])
  const whById = new Map<string, Record<string, unknown>>()
  const typesByWh = new Map<string, WhTypeConfigRow[]>()
  for (const w of ((whs ?? []) as ({ id: string } & Record<string, unknown>)[])) whById.set(w.id, w)
  for (const c of ((cfgs ?? []) as ({ warehouse_id: string } & WhTypeConfigRow)[])) {
    const arr = typesByWh.get(c.warehouse_id) ?? []
    arr.push(c)
    typesByWh.set(c.warehouse_id, arr)
  }
  return {
    of: (warehouseId, category) => {
      const wh = warehouseId ? whById.get(warehouseId) : null
      if (!wh) return FALLBACK
      return resolveLoosePolicy(wh, typesByWh.get(warehouseId ?? '') ?? [], category ?? null)
    },
  }
}

// Form Tạo/Sửa bên Xuất KHÔNG sửa nhặt lẻ tay (user chốt 22/07): loose LUÔN TỰ TÍNH từ TỔNG
// theo pallet-remainder (cùng luật với upload KHVC) — BE bỏ qua loose_picking client gửi.
async function loosePalletMats(codes: string[]): Promise<Map<string, MatPalletUnits>> {
  if (!codes.length) return new Map()
  const { data } = await supabase.from('Material')
    .select('material_code, base_unit, entry_unit, units_per_carton, cartons_per_pallet, warehouse_pallet_overrides, category, shelf_life_days')
    .in('material_code', codes)   // form tay ≤ vài chục mã/đơn — không cần chunk
  return new Map(((data ?? []) as (MatPalletUnits & { material_code: string })[]).map(m => [String(m.material_code), m]))
}

// SỐ DO TRÙNG khi tạo TAY (user chốt 31/08 "Cảnh báo + xác nhận"): bấm đúp / 2 người cùng nhập
// từng sinh 2 chuyến y hệt (đo dsub 31/08: 201/201) → nguy cơ soạn hàng + trừ tồn ĐÔI cho một đơn.
// Đã có chuyến CHƯA HỦY cùng (Số DO, ngày xuất, kho) → 409 DUPLICATE_DO; tách xe CHỦ ĐÍCH
// ("1 DO đi 2 xe") thì client gửi allow_duplicate_do=true để vượt có chủ ý. Chỉ áp cửa tạo TAY
// (createGDO + quick-export) — upload có luật gộp theo key riêng, KHÔNG đi qua đây.
async function duplicateDoError(
  deliveryCode: string | undefined, deliveryDate: string | undefined,
  warehouseId: string | null | undefined, excludeGdoId?: string,
): Promise<string | null> {
  const dc = String(deliveryCode ?? '').trim()
  if (!dc || !deliveryDate) return null
  const { data } = await supabase.from('OutboundDelivery')
    .select('gdo_id, gdo:GroupDeliveryOrder!gdo_id(id, group_code, status, delivery_date, warehouse_id)')
    .eq('delivery_code', dc).limit(50)
  type DupRow = { gdo_id: string; gdo: { id: string; group_code: string | null; status: string; delivery_date: string | null; warehouse_id: string | null } | null }
  for (const row of ((data ?? []) as unknown as DupRow[])) {
    const g = row.gdo
    if (!g || g.status === 'CANCELLED') continue
    if (excludeGdoId && g.id === excludeGdoId) continue
    if (String(g.delivery_date ?? '') !== String(deliveryDate)) continue
    if (String(g.warehouse_id ?? '') !== String(warehouseId ?? '')) continue
    return `Số DO "${dc}" đã có chuyến ${g.group_code ?? ''} cùng ngày ở kho này. Nếu đúng là tách 1 DO lên 2 xe, tick ô xác nhận rồi lưu lại.`
  }
  return null
}

/** PHIẾU NGẮN của kho chế biến (`kitchen_issue`): điền nơi nhận + số phiếu + loại kho vào body, rồi đi tiếp CÙNG luồng tạo chuyến với form đầy đủ.
 *  false = đã trả lỗi. Dùng cho cả "Lưu" lẫn "Tạo & Xuất luôn". */
async function applyKitchenIssue(req: Request, res: Response): Promise<boolean> {
  const b = req.body as { kitchen_issue?: unknown; reason?: unknown; warehouse_id?: string; warehouse_type?: string | null; items?: { material_code?: string }[] } & Record<string, unknown>
  if (b.kitchen_issue == null) return true
  if (b.kitchen_issue !== 'CONSUME' && b.kitchen_issue !== 'RETURN') { fail(res, 'Loại phiếu của kho chế biến không hợp lệ', 400); return false }
  if (typeof b.warehouse_id !== 'string' || !guardWhCreate(req, res, b.warehouse_id)) { if (!res.headersSent) fail(res, 'Chọn kho xuất', 400); return false }
  const head = await kitchenIssueHeader(b.warehouse_id, b.kitchen_issue, String(b.reason ?? '').slice(0, 200))
  if ('error' in head) { fail(res, 422, 'KITCHEN_ISSUE', head.error); return false }
  // loại kho lấy từ chính mã hàng — một phiếu một loại kho như form đầy đủ
  const codes = [...new Set((Array.isArray(b.items) ? b.items : []).map(i => String(i?.material_code ?? '')).filter(Boolean))]
  if (codes.length > 300) { fail(res, 'Một phiếu tối đa 300 mã', 400); return false }
  const { data: mats, error } = await supabase.from('Material').select('category').in('material_code', codes)
  if (error) { fail(res, error); return false }
  const cats = [...new Set(((mats ?? []) as { category: string | null }[]).map(m => m.category).filter((c): c is string => !!c))]
  if (cats.length > 1) { fail(res, 422, 'KITCHEN_ISSUE', `Các mã thuộc nhiều loại kho (${cats.join(', ')}) — lập riêng mỗi loại kho một phiếu`); return false }
  Object.assign(b, head, { warehouse_type: cats[0] ?? undefined, export_type: undefined, dvvt: undefined })
  return true
}

export async function createGDO(req: Request, res: Response) {
  try {
    if (!requireBaseQty(req, res)) return   // BASE UNIT: chặn payload bundle cũ (thùng thập phân)
    if (!(await applyKitchenIssue(req, res))) return
    const { delivery_date, warehouse_id, dvvt, customer_name, delivery_code, export_type, warehouse_type, shipto_party, items, allow_duplicate_do } = req.body as {
      delivery_date: string; warehouse_id?: string; dvvt?: string
      customer_name?: string; delivery_code?: string; export_type?: string; warehouse_type?: string; shipto_party?: string; allow_duplicate_do?: boolean
      items?: Array<{ material_code: string; cartons_ordered: number; loose_picking?: number; header_text?: string; batch_required?: string; date_required?: number; cs_responsible?: string }>
    }
    if (!delivery_date) return fail(res, 'delivery_date là bắt buộc', 400)
    if (!delivery_code?.trim()) return fail(res, 'Số DO là bắt buộc', 400)
    if (!items?.length) return fail(res, 'Phải có ít nhất 1 mặt hàng', 400)
    const qtyErr = invalidItemQty(items)
    if (qtyErr) return fail(res, qtyErr, 400)
    if (!guardWhCreate(req, res, warehouse_id)) return
    if (!categoryAllowed(req, warehouse_type)) return fail(res, CATEGORY_FORBIDDEN_MSG, 403)
    const orbitErr = await internalOrbitError(warehouse_id ?? null, shipto_party)
    if (orbitErr) return fail(res, orbitErr, 400)

    // Load material info TRƯỚC khi insert GDO (id + category → material_type; units → validate base
    // nguyên — fail ở đây thì chưa ghi gì, không để lại GDO mồ côi)
    const allCodes = [...new Set(items.map(i => i.material_code))]
    const { data: mats } = await supabase.from('Material')
      .select('id, material_code, category, base_unit, entry_unit, units_per_carton, shelf_life_days').in('material_code', allCodes)
    const matMap = new Map<string, { id: string; category: string | null; shelf_life_days: number | null } & MatUnitsQ>(
      (mats ?? []).map((m: any) => [m.material_code, { id: m.id, category: m.category, shelf_life_days: m.shelf_life_days, base_unit: m.base_unit, entry_unit: m.entry_unit, units_per_carton: m.units_per_carton }])
    )
    const baseErr = invalidItemQtyBase(items, matMap)
    if (baseErr) return fail(res, baseErr, 422)

    // ĐVVT: khớp danh mục → dùng tên chính tắc; không khớp → giữ tên gõ tay (ĐVVT vãng lai)
    const dvvtRes = (await buildDvvtResolver())(dvvt)
    const dvvtName = dvvtRes.ok ? dvvtRes.name : (String(dvvt ?? '').trim() || null)

    // Auto-generate group_code: warehouseCode_X_ddmmyy_stt (retry+jitter trong insertGdoNextCode)
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
    const [yr, mo, dy] = today.split('-')
    const ddmmyy = `${dy}${mo}${yr.slice(2)}`
    const whData = warehouse_id ? (await supabase.from('Warehouse').select('code').eq('id', warehouse_id).single()).data : null
    const whCode = (whData as { code?: string } | null)?.code ? String((whData as { code: string }).code) : 'XX'
    const prefix = `${whCode}_X_${ddmmyy}_`

    // Số DO trùng (chưa hủy, cùng ngày+kho) → 409 chờ xác nhận; cờ allow_duplicate_do = tách xe chủ đích
    if (!allow_duplicate_do) {
      const dupErr = await duplicateDoError(delivery_code, delivery_date, warehouse_id ?? null)
      if (dupErr) return fail(res, 409, 'DUPLICATE_DO', dupErr)
    }

    const gdoId = randomUUID()
    const actor = req.user?.name || null
    const ins = await insertGdoNextCode(prefix, {
      id: gdoId, planned_date: delivery_date, delivery_date,
      warehouse_id: warehouse_id ?? null, dvvt: dvvtName,
      warehouse_type: warehouse_type ?? null, shipto_party: shipto_party ?? null, status: 'PENDING',
      origin: 'MANUAL',   // tạo tay — không có nguồn raw, sửa đơn như cũ
      created_by: actor, updated_by: actor, updated_at: now(),
    })
    if (ins.error) return fail(res, ins.conflict ? 409 : 500, ins.conflict ? 'CREATE_CONFLICT' : 'ERROR', ins.error)

    // Single DO for manual orders
    const doId = randomUUID()
    const { error: doErr } = await supabase.from('OutboundDelivery').insert({
      id: doId, gdo_id: gdoId, delivery_code: delivery_code?.trim() || null,
      distributor_name: customer_name ?? null, status: 'PENDING', updated_at: now(),
    })
    if (doErr) return fail(res, doErr)

    // ĐÓNG CỬA SỔ ĐUA của check trên (2 lệnh Lưu bay lên CÙNG mili-giây đều qua pre-check —
    // đo dsub 31/08): sau khi ghi DO, soi lại — vẫn còn chuyến khác trùng thì RÚT bản của mình
    // (DO + GDO, items chưa ghi) và trả 409. Hai bên cùng rút → cả hai 409, user lưu lại là xong;
    // không bao giờ còn chuyến đôi âm thầm.
    if (!allow_duplicate_do) {
      const raceErr = await duplicateDoError(delivery_code, delivery_date, warehouse_id ?? null, gdoId)
      if (raceErr) {
        await supabase.from('OutboundDelivery').delete().eq('id', doId)
        await supabase.from('GroupDeliveryOrder').delete().eq('id', gdoId)
        return fail(res, 409, 'DUPLICATE_DO', raceErr)
      }
    }

    const looseMats = await loosePalletMats(allCodes)
    const loosePol = await looseConfigOf(warehouse_id ? [warehouse_id] : null)
    const autoDate = await autoDateRuleFor(warehouse_id ?? null, shipto_party ?? null, actor)
    const autoApplied: AutoApplied[] = []
    const itemsToInsert = items.map(item => {
      const matInfo = matMap.get(item.material_code)
      const material_type = matInfo?.category ?? null
      const header_text   = item.header_text?.trim() || null
      const date_required = item.date_required || null
      const itemId = randomUUID()
      const rule = autoDate({ header_text, date_required, category: material_type, shelf_life_days: matInfo?.shelf_life_days ?? null })
      if (rule) autoApplied.push({ id: itemId, warehouse_id: warehouse_id ?? null, material_id: matInfo?.id ?? null, rule })
      return {
        id: itemId, do_id: doId,
        material_id: matInfo?.id ?? null,
        material_code_raw: item.material_code,
        cartons_ordered: item.cartons_ordered,
        boxes_display: 0, weight: null, pallets_estimated: 0,
        loose_picking: loosePalletRemainder(item.cartons_ordered, looseMats.get(item.material_code), warehouse_id ?? null,
          loosePol.of(warehouse_id ?? null, looseMats.get(item.material_code)?.category ?? matInfo?.category ?? null)),
        header_text,
        batch_required: item.batch_required?.trim() || null,
        date_required,
        cs_responsible: item.cs_responsible?.trim() || null,
        material_type, export_type: export_type ?? null, cartons_scanned: 0,
        status: 'PENDING', date_rule: rule, updated_at: now(),
      }
    })
    const { error: itemErr } = await supabase.from('OutboundItem').insert(itemsToInsert)
    if (itemErr) return fail(res, itemErr)
    if (autoApplied.length) await flagNoStock(autoApplied)

    const result = await fetchGDOFull(gdoId)
    return ok(res, result, 201)
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Tạo & Xuất luôn (quick-export — hàng không tem: mã no-QR / kho QTY) ──────
// 1 request làm trọn cho đơn tạo tay: tạo đơn → tự gán người tạo phụ trách → Bắt đầu
// (biển số BẮT BUỘC) → ghi nhận SL từng mã (CAS pool tồn dùng chung, như Lưu thủ công)
// → Hoàn thành + maybeAutoCreateTransferOrder. Kho NONE hành xử như Lưu thủ công hiện tại:
// không có dòng tồn → ghi nhận không trừ (kho không theo dõi tồn).
// Mã hụt tồn do tranh chấp GIỮA CHỪNG → đơn dừng IN_PROGRESS + 409 kèm danh sách mã (xử tiếp trên trang chuyến).
export async function quickExportGDO(req: Request, res: Response) {
  try {
    if (!requireBaseQty(req, res)) return   // BASE UNIT: chặn payload bundle cũ (thùng thập phân)
    if (!(await applyKitchenIssue(req, res))) return
    const { delivery_date, warehouse_id, dvvt, customer_name, delivery_code, export_type, warehouse_type, shipto_party, license_plate, gate_registration_id, items, allow_duplicate_do } = req.body as {
      delivery_date: string; warehouse_id?: string; dvvt?: string
      customer_name?: string; delivery_code?: string; export_type?: string; warehouse_type?: string; shipto_party?: string; license_plate?: string
      gate_registration_id?: string | null; allow_duplicate_do?: boolean
      items?: Array<{ material_code: string; cartons_ordered: number; loose_picking?: number; header_text?: string; batch_required?: string; date_required?: number; cs_responsible?: string }>
    }
    if (!delivery_date)             return fail(res, 'delivery_date là bắt buộc', 400)
    const qxFutErr = futureDateError(delivery_date)   // Xuất luôn = xuất NGAY hôm nay — không nhận ngày tương lai
    if (qxFutErr)                   return fail(res, 422, 'FUTURE_DATE', qxFutErr)
    if (!delivery_code?.trim())     return fail(res, 'Số DO là bắt buộc', 400)
    if (!items?.length)             return fail(res, 'Phải có ít nhất 1 mặt hàng', 400)
    const qxQtyErr = invalidItemQty(items)
    if (qxQtyErr)                   return fail(res, qxQtyErr, 400)
    if (!warehouse_id)              return fail(res, 'Chọn kho xuất', 400)
    if (!guardWhCreate(req, res, warehouse_id)) return
    if (!categoryAllowed(req, warehouse_type)) return fail(res, CATEGORY_FORBIDDEN_MSG, 403)
    const orbitErr = await internalOrbitError(warehouse_id, shipto_party)
    if (orbitErr) return fail(res, orbitErr, 400)
    // Biển số bắt buộc, TRỪ chuyển nội bộ parent↔kho phụ (xe nâng/đẩy tay trong site)
    const qxInternal = !license_plate?.trim() && (await isInSiteTrip(warehouse_id, shipto_party))
    if (!license_plate?.trim() && !qxInternal)
      return fail(res, 'Biển số xe là bắt buộc', 400)

    // ĐVVT: khớp danh mục → tên chính tắc; không khớp → giữ tên gõ tay (ĐVVT vãng lai)
    const dvvtRes = (await buildDvvtResolver())(dvvt)
    const dvvtName = dvvtRes.ok ? dvvtRes.name : (String(dvvt ?? '').trim() || null)

    const { data: wh } = await supabase.from('Warehouse').select('code, inventory_mode, require_weigh_on_start, require_gate_on_start, work_mode, date_rule_policy').eq('id', warehouse_id).maybeSingle()
    if (!wh) return fail(res, 'Không tìm thấy kho xuất', 404)
    const whMode = (wh as { inventory_mode?: string | null }).inventory_mode ?? null

    // "Tạo & Xuất luôn" CHỈ áp cho kho QTY (tồn theo số lượng) hoặc NONE (không theo dõi tồn).
    // Kho QR phải đi luồng quét tem — không dùng được xuất luôn.
    if (!isQtyLike(whMode) && whMode !== 'NONE') {
      return fail(res, 422, 'NOT_QTY_NONE', 'Chỉ kho quản lý theo số lượng (QTY) hoặc không theo dõi tồn (NONE) mới dùng được "Tạo & Xuất luôn". Kho QR hãy dùng luồng quét tem.')
    }

    // 2 RULE như startGDO (user chốt 01/08 vòng 2: "Xuất luôn cũng chấp hành như Bắt đầu").
    // GDO chưa tồn tại nên KHÔNG có đường duyệt trước — kho bật rule mà xe không đáp ứng được
    // thì tạo đơn thường (Lưu) → nhờ duyệt trên chuyến → Xuất luôn (không còn lựa chọn lúc bấm).
    if (!qxInternal && (wh as { require_gate_on_start?: boolean }).require_gate_on_start === true) {
      const qxGateErr = await gateRegError(gate_registration_id, warehouse_id, license_plate)
      if (qxGateErr) return fail(res, 422, 'GATE_REQUIRED',
        `${qxGateErr} Với "Tạo & Xuất luôn": Lưu đơn thường → gắn Đăng ký cổng khi Bắt đầu hoặc nhờ duyệt "Bỏ qua cổng" trên chuyến → bấm Xuất luôn.`)
    }
    let qxWeighTicketId: string | null = null
    if (!qxInternal && (wh as { require_weigh_on_start?: boolean }).require_weigh_on_start === true) {
      const qxGate = await checkWeighGate(warehouse_id, license_plate, undefined, gate_registration_id)
      if (!qxGate.ok) return fail(res, 422, 'WEIGH_REQUIRED', `${qxGate.message} Với "Tạo & Xuất luôn": Lưu đơn thường rồi nhờ duyệt trên chuyến, sau đó bấm Xuất luôn.`)
      qxWeighTicketId = qxGate.ticketId
    }

    const allCodes = [...new Set(items.map(i => i.material_code))]
    const { data: mats } = await supabase.from('Material')
      .select('id, material_code, category, no_qr_tracking, base_unit, entry_unit, units_per_carton').in('material_code', allCodes)
    const matMap = new Map<string, { id: string; category: string | null; no_qr: boolean | null } & MatUnitsQ>(
      ((mats ?? []) as { id: string; material_code: string; category: string | null; no_qr_tracking: boolean | null; base_unit: string | null; entry_unit: string | null; units_per_carton: number | null }[])
        .map(m => [m.material_code, { id: m.id, category: m.category, no_qr: m.no_qr_tracking, base_unit: m.base_unit, entry_unit: m.entry_unit, units_per_carton: m.units_per_carton }])
    )
    const missing = allCodes.filter(c => !matMap.has(c))
    if (missing.length) return fail(res, `Mã hàng chưa có trong hệ thống: ${missing.join(', ')}`, 400)
    const qxBaseErr = invalidItemQtyBase(items, matMap)
    if (qxBaseErr) return fail(res, qxBaseErr, 422)

    // Pre-check tồn pool TRƯỚC khi ghi (chỉ mã có dòng tồn; không có dòng → như Lưu thủ công: cho qua, không trừ).
    // GỘP TỔNG mọi dòng cùng mã (pool đa dòng sau nhập lại / QTY_DATE 1 dòng mỗi NSX — Map thô lấy dòng CUỐI
    // làm khả dụng SAI, báo thiếu oan) + chunk mã & phân trang (nhiều mã × nhiều NSX vượt cap 1000 dòng/response).
    // 25/11: khả dụng THẬT (trừ QA giữ + phần giữ cho nhặt lẻ) — cùng luật với lúc ghi (applyPoolAtomic / outbound_pool_apply)
    const poolMap = new Map<string, number>()
    for (const [code, p] of await poolAvailable(warehouse_id, allCodes)) poolMap.set(code, p.available)
    // QTY: mã không có dòng tồn = tồn 0 → tính là thiếu. NONE: không theo dõi tồn → bỏ qua (have=null).
    const availOf = (code: string): number | null =>
      poolMap.has(code) ? poolMap.get(code)! : (isQtyLike(whMode) ? 0 : null)
    // Một mã nằm ở nhiều dòng thì so TỔNG các dòng (15/12, OUT-19): so từng dòng thì 2 dòng × 60 trên tồn 100 đều "đủ", chuyến
    // đã tạo rồi mới hỏng ở dòng thứ hai.
    const needBy = new Map<string, number>()
    for (const i of items) needBy.set(i.material_code, (needBy.get(i.material_code) ?? 0) + Number(i.cartons_ordered))
    const short = [...needBy].filter(([code, need]) => { const h = availOf(code); return h != null && h < need })
    if (short.length) {
      return fail(res, 400, 'INSUFFICIENT_STOCK',
        `Không đủ tồn: ${short.map(([code, need]) => `${code} cần ${qtyLabel(need, matMap.get(code))}, còn ${qtyLabel(availOf(code) ?? 0, matMap.get(code))}`).join(' · ')}`)
    }

    // Số DO trùng (chưa hủy, cùng ngày+kho) → 409 chờ xác nhận — Xuất luôn trừ tồn NGAY nên chuyến
    // đôi ở cửa này nặng hơn cả cửa Lưu thường (user chốt 31/08 "Cảnh báo + xác nhận")
    if (!allow_duplicate_do) {
      const dupErr = await duplicateDoError(delivery_code, delivery_date, warehouse_id ?? null)
      if (dupErr) return fail(res, 409, 'DUPLICATE_DO', dupErr)
    }
    // Kho xuất đặt CHẶN với ship-to trông như kho WMS mà chưa trỏ (28/09) — "Xuất luôn" chốt chuyến ngay nên gác ở đây
    const qxBlock = await shiptoBlockError(warehouse_id ?? null, shipto_party ?? null)
    if (qxBlock) return fail(res, 422, 'SHIPTO_UNLINKED', qxBlock)

    // Group code: warehouseCode_X_ddmmyy_stt (cùng quy tắc createGDO, retry+jitter chống đụng số khi tạo đồng thời)
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
    const [yr, mo, dy] = today.split('-')
    const prefix = `${String((wh as { code?: string }).code ?? 'XX')}_X_${dy}${mo}${yr.slice(2)}_`

    const t = now()
    const gdoId = randomUUID()
    const actor = req.user?.name || null
    const ins = await insertGdoNextCode(prefix, {
      id: gdoId, planned_date: delivery_date, delivery_date,
      warehouse_id, dvvt: dvvtName,
      warehouse_type: warehouse_type ?? null, shipto_party: shipto_party ?? null,
      origin: 'MANUAL',   // Tạo & Xuất luôn — không có nguồn raw
      status: 'IN_PROGRESS',
      assigned_at: t, assigned_by: actor,               // tự gán người tạo phụ trách
      started_at: t, license_plate: normalizePlate(license_plate),
      gate_registration_id: gate_registration_id ?? null,   // vết "đã qua cổng" nếu client gửi
      created_by: actor, updated_by: actor, updated_at: t,
    })
    if (ins.error) return fail(res, ins.conflict ? 409 : 500, ins.conflict ? 'CREATE_CONFLICT' : 'ERROR', ins.error)
    const group_code = ins.group_code

    const doId = randomUUID()
    // Hỏng trước khi có dòng hàng nào được ghi ⇒ gỡ chuyến vừa tạo, không để lại chuyến rỗng "Đang xuất" (15/12, OUT-19)
    const dropNewTrip = async () => {
      await supabase.from('OutboundDelivery').delete().eq('id', doId)
      await supabase.from('GroupDeliveryOrder').delete().eq('id', gdoId)
    }
    const { error: doErr } = await supabase.from('OutboundDelivery').insert({
      id: doId, gdo_id: gdoId, delivery_code: delivery_code.trim(),
      distributor_name: customer_name ?? null, status: 'PENDING', updated_at: t,
    })
    if (doErr) { await dropNewTrip(); return fail(res, doErr) }

    const qxLooseMats = await loosePalletMats(allCodes)
    const qxLoosePol = await looseConfigOf([warehouse_id])
    // "Xuất luôn" TRỪ TỒN THẬT y như quét ⇒ phải đi qua CÙNG cửa gác quy định date, nếu không nó
    // thành đường lách: kho đang chạy theo quy định date mà một nút bấm là hàng ra khỏi kho không
    // cần khai mức nào (cùng lớp lỗi "nhặt lẻ là cửa sau" đã vá 10/09).
    const qxAutoDate = await autoDateRuleFor(warehouse_id ?? null, shipto_party ?? null, actor)
    const qxApplied: AutoApplied[] = []
    const itemRows = items.map(item => {
      const mi = matMap.get(item.material_code)!
      const rule = qxAutoDate({
        header_text: item.header_text?.trim() || null,
        date_required: item.date_required || null,
        category: mi.category, shelf_life_days: qxLooseMats.get(item.material_code)?.shelf_life_days ?? null,
      })
      const itemId = randomUUID()
      if (rule) qxApplied.push({ id: itemId, warehouse_id: warehouse_id ?? null, material_id: mi.id, rule })
      return {
        id: itemId, do_id: doId,
        material_id: mi.id,
        material_code_raw: item.material_code,
        cartons_ordered: item.cartons_ordered,
        boxes_display: 0, weight: null, pallets_estimated: 0,
        loose_picking: loosePalletRemainder(item.cartons_ordered, qxLooseMats.get(item.material_code), warehouse_id,
          qxLoosePol.of(warehouse_id, qxLooseMats.get(item.material_code)?.category ?? mi.category ?? null)),
        header_text: item.header_text?.trim() || null,
        batch_required: item.batch_required?.trim() || null,
        date_required: item.date_required || null,
        cs_responsible: item.cs_responsible?.trim() || null,
        material_type: mi.category,
        export_type: export_type ?? null, cartons_scanned: 0,
        date_rule: rule,
        status: 'PENDING', updated_at: t,
      }
    })
    // Chặn TRƯỚC khi ghi dòng nào: chuyến đã tạo ở trên còn xoá được, chứ tồn đã trừ thì không.
    {
      const gated = { warehouse: { work_mode: (wh as { work_mode?: string | null }).work_mode ?? null,
                                  date_rule_policy: (wh as { date_rule_policy?: string | null }).date_rule_policy ?? null } }
      const bad = itemRows.find(r => dateRuleGateError(gated, r as DateRuleGateItem, 'lấy hàng'))
      if (bad) {
        await dropNewTrip()
        return fail(res, 422, 'DATE_RULE_REQUIRED', dateRuleGateError(gated, bad as DateRuleGateItem, 'lấy hàng')!)
      }
    }
    const { error: itemErr } = await supabase.from('OutboundItem').insert(itemRows)
    if (itemErr) { await dropNewTrip(); return fail(res, itemErr) }
    // Gắn phiếu cân SAU mọi bước còn có thể gỡ chuyến: gắn sớm thì phiếu trỏ vào một chuyến đã xoá, xe đó bị chặn oan lần sau
    await linkWeighTicket(qxWeighTicketId, gdoId)
    if (qxApplied.length) await flagNoStock(qxApplied)

    // Ghi nhận từng mã: pool (CAS) + entry CHỈ cho mã no-QR hiệu lực — khớp quickExportExistingGDO/manualCompleteItem.
    // Kho NONE + mã thường: không theo dõi tồn → chỉ đánh item COMPLETED (không pool, không entry — trước đây
    // sinh entry cho MỌI mã làm kho NONE kẹt "Cần xóa hết QR" khi Gỡ bắt đầu).
    const failed: { material_code: string; message: string }[] = []
    for (const row of itemRows) {
      const ctn = Number(row.cartons_ordered)
      const isSpecial = effectiveNoQr(matMap.get(row.material_code_raw)?.no_qr, whMode)
      if (isSpecial) {
        // MỘT RPC nguyên tử pool + item + vết quét (bug #6 10/08 — chiều xuôi kill giữa chừng
        // là MẤT tồn âm thầm: đã trừ mà không có vết để hoàn)
        const r = await applyPoolAtomic({
          itemId: row.id, materialCode: row.material_code_raw, warehouseId: warehouse_id,
          mode: whMode, newQty: ctn, itemStatus: 'COMPLETED', dateItem: row as DateRuleGateItem,
        })
        if (r.outcome !== 'OK') {
          failed.push({
            material_code: row.material_code_raw,
            message: r.outcome === 'INSUFFICIENT' ? `còn ${qtyLabel(r.available ?? 0, matMap.get(row.material_code_raw))}${belowRuleNote(r)}` : 'tồn đang bận (nhiều người thao tác)',
          })
          continue
        }
      } else {
        await supabase.from('OutboundItem').update({ status: 'COMPLETED', cartons_scanned: ctn, updated_at: now() }).eq('id', row.id)
      }
    }

    if (failed.length) {
      // Đơn giữ IN_PROGRESS — user xử các mã lỗi trên trang chuyến (Lưu thủ công lẻ) rồi Hoàn thành tay
      await supabase.from('OutboundDelivery').update({ status: 'IN_PROGRESS', updated_at: now() }).eq('id', doId)
      const result = await fetchGDOFull(gdoId)
      return res.status(409).json({
        success: false,
        error: {
          code: 'PARTIAL_EXPORT',
          message: `Đơn ${group_code} đã tạo nhưng ${failed.length} mã chưa ghi nhận được — xử tiếp trên trang chuyến: ${failed.map(f => `${f.material_code} (${f.message})`).join(' · ')}`,
        },
        data: result,
      })
    }

    const tEnd = now()
    await Promise.all([
      supabase.from('OutboundDelivery').update({ status: 'COMPLETED', updated_at: tEnd }).eq('id', doId),
      supabase.from('GroupDeliveryOrder')
        .update({ status: 'COMPLETED', completed_at: tEnd, scan_completed_at: tEnd, updated_by: actor, updated_at: tEnd })
        .eq('id', gdoId).neq('status', 'COMPLETED'),
    ])
    await estimateFreightSafely([gdoId], 'ACTUAL')
    await maybeAutoCreateTransferOrder(gdoId, tEnd)

    const result = await fetchGDOFull(gdoId)
    return ok(res, result, 201)
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── "Xuất luôn" trên GDO ĐÃ LƯU (kho QTY/NONE) — 1 bước: nhập biển số → tự Bắt đầu + ghi nhận mọi mã + Hoàn thành ──
// Bỏ nghi thức Giao đơn/Bắt đầu/quét cho kho QTY/NONE. Trừ tồn nguyên tử (chặn xuất quá). Kho QR KHÔNG dùng được.
export async function quickExportExistingGDO(req: Request, res: Response) {
  try {
    if (!requireBaseQty(req, res)) return   // BASE UNIT: chặn payload bundle cũ (thùng thập phân)
    const { gdoId } = req.params
    // gate_registration_id: kho bật rule cổng thì dialog "Xuất luôn" cho chọn chuyến xe ngay tại đó
    // (không thì chuyến PENDING không có đường nào gắn cổng — Sửa thông tin xe đòi đã Bắt đầu).
    const { license_plate, gate_registration_id } = req.body as { license_plate?: string; gate_registration_id?: string | null }
    if (!(await guardGdoScope(req, res, gdoId))) return

    const { data: gdo } = await supabase.from('GroupDeliveryOrder')
      .select(`id, status, warehouse_id, shipto_party, assigned_at, assigned_by, started_at, delivery_date, weigh_waived_at, gate_waived_at, gate_registration_id, ${INERT_COLS}, warehouse:Warehouse(inventory_mode,require_weigh_on_start,require_gate_on_start,work_mode,date_rule_policy)`)
      .eq('id', gdoId).single()
    if (!gdo)                        return fail(res, 'Không tìm thấy chuyến', 404)
    if (gdo.status === 'COMPLETED')  return fail(res, 'Chuyến đã hoàn thành', 400)
    if (gdo.status === 'CANCELLED')  return fail(res, 'Chuyến đã hủy', 400)
    { const inertErr = inertError(gdo as GdoInertState)
      if (inertErr) return fail(res, 422, 'TRIP_INERT', inertErr) }
    { const sapErr = await sapIssueError(gdoId, 'Xuất luôn'); if (sapErr) return fail(res, 409, 'SAP_ISSUE_OPEN', sapErr) }
    const qxeFutErr = futureDateError((gdo as { delivery_date?: string | null }).delivery_date)
    if (qxeFutErr)                   return fail(res, 422, 'FUTURE_DATE', qxeFutErr)
    // PAUSED vẫn cho: user tạm dừng để sửa kế hoạch → "Xuất luôn" = ngầm Tiếp tục + chốt chuyến.
    const whMode = (gdo as { warehouse?: { inventory_mode?: string | null } | null })?.warehouse?.inventory_mode ?? null
    if (!isQtyLike(whMode) && whMode !== 'NONE')
      return fail(res, 422, 'NOT_QTY_NONE', 'Chỉ kho quản lý theo số lượng (QTY) hoặc không theo dõi tồn (NONE) mới dùng "Xuất luôn". Kho QR hãy dùng luồng quét tem.')
    // Biển số bắt buộc, TRỪ chuyển nội bộ parent↔kho phụ và chuyến đã duyệt bỏ qua CỔNG
    // (giao lẻ xe máy/nhân viên nhận không có xe đăng ký)
    const qxeGateWaived  = !!(gdo as { gate_waived_at?: string | null }).gate_waived_at
    const qxeWeighWaived = !!(gdo as { weigh_waived_at?: string | null }).weigh_waived_at
    const qxeInternal = !license_plate?.trim() &&
      (await isInSiteTrip(gdo.warehouse_id as string, (gdo as { shipto_party?: string | null }).shipto_party))
    if (!license_plate?.trim() && !qxeGateWaived && !qxeInternal)
      return fail(res, 'Biển số xe là bắt buộc', 400)

    // RULE 1 CỔNG (user chốt 01/08 vòng 2: "Xuất luôn" cũng chấp hành như nút Bắt đầu — không còn
    // cửa lách). Chỉ khi lượt này chính là lượt Bắt đầu; miễn = gate_waived_at / chuyển nội bộ.
    const qxeGateId = gate_registration_id !== undefined
      ? gate_registration_id                                             // client chọn ngay ở dialog Xuất luôn
      : (gdo as { gate_registration_id?: string | null }).gate_registration_id
    if (!gdo.started_at && !qxeGateWaived && !qxeInternal &&
        (gdo as { warehouse?: { require_gate_on_start?: boolean } | null }).warehouse?.require_gate_on_start === true) {
      const qxeGateErr = await gateRegError(qxeGateId, gdo.warehouse_id as string, license_plate)
      if (qxeGateErr) return fail(res, 422, 'GATE_REQUIRED',
        `${qxeGateErr} Với "Xuất luôn": chọn đúng chuyến xe đã vào cổng ở ô "Chuyến xe / Biển số", hoặc nhờ người có quyền duyệt "Bỏ qua cổng" trên chuyến rồi bấm lại.`)
    }

    // GATE CÂN XE (rule 2) — chỉ khi chuyến CHƯA bắt đầu ("Xuất luôn" lần này chính là lượt Bắt đầu).
    // Miễn = weigh_waived_at (duyệt riêng rule cân — duyệt cổng KHÔNG thoát rule cân).
    let qxeWeighTicketId: string | null = null
    if (!gdo.started_at && !qxeWeighWaived && !qxeInternal &&
        (gdo as { warehouse?: { require_weigh_on_start?: boolean } | null }).warehouse?.require_weigh_on_start === true) {
      if (!license_plate?.trim())
        return fail(res, 422, 'WEIGH_REQUIRED', 'Chuyến không có biển số nhưng kho yêu cầu CÂN XE — cần người có quyền duyệt "Bỏ qua cân" trên chuyến.')
      const qxeGate = await checkWeighGate(gdo.warehouse_id as string, license_plate, gdoId, qxeGateId)
      if (!qxeGate.ok) return fail(res, 422, 'WEIGH_REQUIRED', qxeGate.message)
      qxeWeighTicketId = qxeGate.ticketId
    }

    const { data: dos } = await supabase.from('OutboundDelivery').select('id').eq('gdo_id', gdoId)
    const doIds = ((dos ?? []) as { id: string }[]).map(d => d.id)
    if (!doIds.length) return fail(res, 'Chuyến chưa có đơn/mặt hàng', 400)
    const qxeBlock = await shiptoBlockError(gdo.warehouse_id as string, (gdo as { shipto_party?: string | null }).shipto_party)
    if (qxeBlock) return fail(res, 422, 'SHIPTO_UNLINKED', qxeBlock)
    const { data: items } = await supabase.from('OutboundItem')
      .select('id, do_id, material_id, material_code_raw, cartons_ordered, cartons_scanned, status, date_rule, date_required, material:Material!material_id(material_code, no_qr_tracking, base_unit, entry_unit, units_per_carton)')
      .in('do_id', doIds)
    const pending = ((items ?? []) as Array<{
      id: string; material_id: string | null; material_code_raw: string | null
      cartons_ordered: number; cartons_scanned: number | null; status: string
      date_rule?: unknown; date_required?: number | null
      material?: ({ material_code?: string | null; no_qr_tracking?: boolean | null } & MatUnitsQ) | null
    }>).filter(i => i.status !== 'COMPLETED')

    // CÙNG cửa gác với quét/nhặt lẻ: "Xuất luôn" cũng trừ tồn thật, không được là đường lách.
    for (const it of pending) {
      const drErr = dateRuleGateError(gdo, it as DateRuleGateItem, 'lấy hàng')
      if (drErr) return fail(res, 422, 'DATE_RULE_REQUIRED', drErr)
    }

    const actor = req.user?.name || null
    // Ghi nhận từng mã TRƯỚC (trừ tồn). CHƯA đụng trạng thái GDO — nếu TẤT CẢ fail thì giữ nguyên PENDING
    // để đơn vẫn xóa/sửa được (không kẹt "đã bắt đầu" khi chưa xuất được gì).
    const failed: { material_code: string; message: string }[] = []
    let successCount = 0
    for (const item of pending) {
      const ctn = Number(item.cartons_ordered)
      const isSpecial = effectiveNoQr(item.material?.no_qr_tracking, whMode)
      const matCode: string | null = isSpecial ? (item.material?.material_code ?? item.material_code_raw ?? null) : null
      const hasPool = isSpecial && !!item.material_id && !!matCode
      if (hasPool) {
        // MỘT RPC nguyên tử: khóa item TRƯỚC khi đụng pool nên claim thua đua = CLAIM_LOST và
        // KHÔNG trừ tồn — thay hẳn cú CAS-claim + "hoàn bù" cũ (hoàn bù bị kill giữa chừng là
        // nguồn hoàn đôi, bug #6 10/08).
        const r = await applyPoolAtomic({
          itemId: item.id, materialCode: matCode!, warehouseId: gdo.warehouse_id as string,
          mode: whMode, newQty: ctn, itemStatus: 'COMPLETED', claimOnlyPending: true, dateItem: item as DateRuleGateItem,
        })
        if (r.outcome === 'INSUFFICIENT') { failed.push({ material_code: matCode!, message: `còn ${qtyLabel(r.available ?? 0, item.material ?? null)}${belowRuleNote(r)}` }); continue }
        if (r.outcome === 'CLAIM_LOST' || r.outcome === 'NOT_FOUND') continue   // thua đua — request kia đã xử, không đụng tồn
        successCount++
      } else {
        const t2 = now()
        // CAS claim cho mã thường (không pool): 2 người cùng bấm → chỉ 1 request xử được item
        const { data: claimed } = await supabase.from('OutboundItem')
          .update({ status: 'COMPLETED', cartons_scanned: ctn, updated_at: t2 })
          .eq('id', item.id).neq('status', 'COMPLETED').select('id')
        if (!claimed?.length) continue
        successCount++
      }
    }

    // Không xuất được mã nào VÌ LỖI THẬT (thiếu tồn/bận) → giữ GDO nguyên trạng để user sửa rồi thử lại.
    // pending rỗng = mọi mã ĐÃ ghi nhận đủ; successCount=0 mà failed rỗng = thua đua toàn bộ (request kia
    // đã xử xong) → cả 2 trường hợp đi tiếp tới chốt chuyến (CAS phía dưới đảm bảo chỉ 1 người thắng).
    if (pending.length > 0 && successCount === 0 && failed.length > 0) {
      return res.status(409).json({
        success: false,
        error: { code: 'INSUFFICIENT_STOCK', message: `Không xuất được — ${failed.map(f => `${f.material_code} (${f.message})`).join(' · ')}` },
        data: await fetchGDOFull(gdoId),
      })
    }

    // Có xuất được → tự Bắt đầu + Giao (nếu chưa) + gắn biển số.
    // neq COMPLETED: request thua đua đến sau KHÔNG được lật chuyến đã hoàn thành về IN_PROGRESS.
    const t = now()
    await supabase.from('GroupDeliveryOrder').update({
      status: 'IN_PROGRESS',
      ...(normalizePlate(license_plate) ? { license_plate: normalizePlate(license_plate) } : {}),
      ...(gate_registration_id !== undefined && !gdo.started_at ? { gate_registration_id: gate_registration_id ?? null } : {}),   // giữ vết đã qua cổng
      ...(gdo.assigned_at ? {} : { assigned_at: t, assigned_by: actor }),
      ...(gdo.started_at  ? {} : { started_at: t }),
      updated_by: actor, updated_at: t,
    }).eq('id', gdoId).neq('status', 'COMPLETED')
    await linkWeighTicket(qxeWeighTicketId, gdoId)   // gắn phiếu cân ↔ chuyến (đối chiếu KL)

    // Còn mã thiếu tồn → đơn IN_PROGRESS (đã xuất một phần), user xử tiếp trên trang chuyến.
    if (failed.length) {
      return res.status(409).json({
        success: false,
        error: { code: 'PARTIAL_EXPORT', message: `Đã xuất ${successCount} mã; ${failed.length} mã chưa xuất được — xử tiếp trên trang chuyến: ${failed.map(f => `${f.material_code} (${f.message})`).join(' · ')}` },
        data: await fetchGDOFull(gdoId),
      })
    }

    const tEnd = now()
    // CAS: chỉ winner (người thật sự chuyển GDO sang COMPLETED) mới tạo/đồng bộ lệnh chuyển kho —
    // khớp patchGDO; không thì 2 request đua cùng insert TmsOrder → lệnh TRÙNG.
    const [, { data: winRows }] = await Promise.all([
      supabase.from('OutboundDelivery').update({ status: 'COMPLETED', updated_at: tEnd }).in('id', doIds),
      supabase.from('GroupDeliveryOrder')
        .update({ status: 'COMPLETED', completed_at: tEnd, scan_completed_at: tEnd, updated_by: actor, updated_at: tEnd })
        .eq('id', gdoId).neq('status', 'COMPLETED').select('id'),
    ])
    await estimateFreightSafely([gdoId], 'ACTUAL')
    if ((winRows?.length ?? 0) > 0) await maybeAutoCreateTransferOrder(gdoId, tEnd)
    return ok(res, await fetchGDOFull(gdoId))
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Auto-create/SYNC TmsOrder khi GDO COMPLETED — theo cờ Xác nhận giao hàng ───
// shipto khớp kho DB → QR/QTY/NONE; shipto lạ HOẶC KHÔNG có shipto (khách ngoài danh mục) → OTHER.
// Mục đích user (09/07): loại nào được tick trong cờ là lên TMS Chuyển kho để theo dõi vận chuyển.
// Gỡ hoàn thành GIỮ lệnh + booking (không xóa) → hoàn thành lại rơi vào nhánh SYNC:
// đồng bộ số liệu/đích vào CHÍNH lệnh cũ, tracking không đứt (user chốt 09/07).

type TransferSyncResult = { order_code: string; delivery_mode: 'SELF' | 'SCAN'; dest: { id: string; code: string; name: string } | null; lines: number; lines_error: string | null }
/** `manual` (28/09, nút "Đẩy lại cho kho nhận"): người ở kho xuất chủ động đẩy — bỏ qua cờ Xác nhận giao hàng và trạng thái mồ côi. */
async function maybeAutoCreateTransferOrder(gdoId: string, nowTs: string, opts: { manual?: boolean } = {}): Promise<TransferSyncResult | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  // C236 (02/01): chuyến ĐÃ hoàn thành trước khi tới đây, nên đọc / ghi hỏng giữa chừng mà im lặng là kho nhận không bao giờ
  // thấy hàng. Mọi bước hỏng đều vào error_logs kèm tên bước; lối chữa là nút "Đẩy lại cho kho nhận".
  const lost = (step: string, e: unknown) => recordBackgroundFailure(`Lệnh chuyển kho của chuyến ${gdoId}: ${step} không được — bấm "Đẩy lại cho kho nhận"`, 'TRANSFER_SYNC_FAILED', 'outbound.maybeAutoCreateTransferOrder', e)
  const { data: gdo, error: gdoErr } = await supabase.from('GroupDeliveryOrder')
    .select('id, group_code, shipto_party, transfer_status, license_plate, warehouse_id')
    .eq('id', gdoId).maybeSingle()
  if (gdoErr) { lost('đọc chuyến', gdoErr); return null }
  if (!gdo) return null

  // Lệnh cũ còn sống (sau Bỏ hoàn thành) → SYNC thay vì tạo mới
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: existingRows, error: exErr } = await supabase.from('TmsOrder')
    .select('id').eq('transfer_gdo_id', gdoId).limit(1)
  if (exErr) { lost('đọc lệnh đang có', exErr); return null }   // không biết đã có lệnh chưa thì không được tạo thêm
  const existing = ((existingRows ?? []) as { id: string }[])[0] ?? null
  if (!existing && gdo.transfer_status && !opts.manual) return null   // trạng thái mồ côi (lệnh đã bị xóa tay) — giữ hành vi cũ

  // Cờ Xác nhận giao hàng (Cài đặt hệ thống): tắt → không tạo booking MỚI; bật → chỉ tạo cho hình thức được chọn.
  // Lệnh ĐÃ tồn tại thì vẫn sync bất kể cờ (đổi cờ giữa chừng không được làm đứt tracking).
  const dc = await getDeliveryConfirmation()
  if (!existing && !dc.enabled && !opts.manual) return null

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: dos, error: dosErr } = await supabase.from('OutboundDelivery')
    .select('id, distributor_name').eq('gdo_id', gdoId)
  if (dosErr) { lost('đọc đơn của chuyến', dosErr); return null }
  const doIds = (dos ?? []).map((d: { id: string }) => d.id)
  // Nhãn đích khi KHÔNG nhận diện được kho: tên KH của DO đầu
  const custLabel = ((dos ?? [])[0] as { distributor_name?: string | null } | undefined)?.distributor_name?.trim() || 'KH'

  type DestWh = { id: string; code: string; name: string; inventory_mode?: string | null; parent_warehouse_id?: string | null }
  // Kho đích = khách trỏ kho, KHÔNG còn dò tên (28/09) — ship-to chưa trỏ ⇒ OTHER, kho xuất nhắc/chặn theo cấu hình của nó.
  let destWh: DestWh | null = gdo.shipto_party ? ((await warehouseByShipto(gdo.shipto_party)) as DestWh | null) : null
  // Kho phụ nội bộ của site KHÁC → không auto-transfer, coi như khách ngoài (OTHER).
  if (destWh?.parent_warehouse_id && destWh.parent_warehouse_id !== gdo.warehouse_id) destWh = null
  // Hình thức kho nhận: kho khớp DB → QR/QTY/NONE; không khớp (khách ngoài) → OTHER — hình thức này GỠ khỏi cờ 20/10
  // (DC_MODES) nên khách ngoài không sinh lệnh mới; "Đã giao" của chuyến bán hàng = tài xế xác nhận trên lệnh VC.
  // Lệnh OTHER cũ còn sống vẫn được sync (existing) · "Đẩy lại cho kho nhận" (manual) chỉ chạy khi ship-to đã trỏ kho.
  const modeKey = destWh ? (destWh.inventory_mode === 'NONE' ? 'NONE' : isQtyLike(destWh.inventory_mode) ? 'QTY' : 'QR') : 'OTHER'
  if (!existing && !dc.modes.includes(modeKey) && !opts.manual) return null   // loại này không được chọn → ngắt (không tạo booking mới)
  // NONE / OTHER: tài xế TỰ HOÀN THÀNH (không nhận-quét, không tạo tồn). QR/QTY: nhận-quét như cũ.
  const isSelf = modeKey === 'NONE' || modeKey === 'OTHER'

  // Kế hoạch nhập của chuyến dựng từ list này — phải ĐỦ MỌI item (cap-1000/URL dài: chunk + phân trang)
  const items = doIds.length
    ? await fetchAllByIdChunks(doIds, chunk => supabase.from('OutboundItem')
        .select('material_id, cartons_ordered, material_type, material:Material(category, base_unit, entry_unit, units_per_carton)')
        .in('do_id', chunk).order('id'))
    : ([] as any[])

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const matMap = new Map<string, { material_id: string; planned_boxes: number; category: string | null; units: MatUnitsQ | null }>()
  for (const item of (items ?? []) as any[]) {
    if (!item.material_id) continue
    if (!matMap.has(item.material_id))
      matMap.set(item.material_id, { material_id: item.material_id, planned_boxes: 0, category: item.material?.category ?? null, units: (item.material ?? null) as MatUnitsQ | null })
    matMap.get(item.material_id)!.planned_boxes += item.cartons_ordered || 0
  }
  if (!matMap.size) return null

  // OTHER (khách ngoài, không có kho đích): scope + hiển thị theo KHO XUẤT (gdo.warehouse_id); nhãn = shipto/tên KH.
  const orderWarehouseId = destWh ? destWh.id : (gdo.warehouse_id as string)
  const orderCode = `TRF_${destWh ? destWh.code : (gdo.shipto_party || custLabel)}_${gdo.group_code}`
  const vnDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })

  // ĐVVT KẾ THỪA từ chuyến gốc (20/10, user: "lệnh chuyển kho kế thừa ĐVVT của chuyến gốc — có chứ"): đúng ĐVVT của lệnh VC cùng Số xe
  // (Kế hoạch xuất → tmsPlanSync), KHÔNG dò theo tên `GroupDeliveryOrder.dvvt`. Bản cũ để trống ⇒ ĐVVT nào cũng thấy / khai được lệnh.
  const { data: srcOrd } = await supabase.from('TmsOrder').select('ncc_id')
    .eq('order_code', gdo.group_code).neq('source_type', 'TRANSFER').not('ncc_id', 'is', null).limit(1)
  const srcNcc = ((srcOrd ?? []) as { ncc_id: string | null }[])[0]?.ncc_id ?? null

  const orderId = existing ? existing.id : randomUUID()
  const lineRows = [...matMap.values()].map(m => ({
    id: randomUUID(), tms_order_id: orderId, date: vnDate,
    warehouse_id: orderWarehouseId, warehouse_type: m.category || null,
    material_id: m.material_id, planned_boxes: m.planned_boxes,
    planned_pallets: null, status: 'ACTIVE',
    created_at: nowTs, updated_at: nowTs,
  }))
  // BASE UNIT: line = base per mã; cache cấp LỆNH (cross-mã) = THÙNG QUY ĐỔI (Σ base ÷ hệ_số)
  const totalBoxes = [...matMap.values()].reduce((s, m) => s + qtyEntryDecimal(m.planned_boxes, m.units), 0)

  // ⚠️ THỨ TỰ GHI PHẢI ĐỂ LẠI TRẠNG THÁI BẤM LẠI ĐƯỢC (29/09) — "đã đẩy cho kho nhận" = lệnh CÓ kho đích, và
  // `pushTransferOrder` chặn ngay ở đầu bằng chính dấu đó. Bản trước gắn kho đích + XOÁ dòng cũ TRƯỚC khi chèn dòng
  // mới ⇒ một cú chèn hỏng để lại lệnh CÓ đích mà KHÔNG dòng nào, và câu 409 PLAN_LINES_FAILED bảo người dùng
  // "kiểm tra rồi bấm đẩy lại" trong khi bấm lại chỉ nhận 409 TRANSFER_ALREADY_PUSHED: LỐI THOÁT KHÔNG TỒN TẠI.
  // Nay: chèn dòng MỚI → dọn dòng CŨ → gắn kho đích SAU CÙNG. Hỏng ở bất kỳ bước nào cũng để lại trạng thái CHƯA
  // đẩy, bấm lại là tự lành. Cùng lớp với "ghi hỏng mà báo thành công" ngay dưới đây.
  if (!existing) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error: insErr } = await supabase.from('TmsOrder').insert({
      id: orderId, order_code: orderCode,
      date: vnDate, warehouse_id: orderWarehouseId,
      destination_warehouse_id: null,          // gắn ở bước cuối, sau khi kế hoạch nhập đã nằm trong DB
      direction: 'INBOUND', source_type: 'TRANSFER',
      transfer_gdo_id: gdoId,
      delivery_mode: 'SELF',
      ncc_id: srcNcc,
      planned_boxes: 0, planned_pallets: 0,
      status: 'PENDING',
      created_at: nowTs, updated_at: nowTs,
    })
    if (insErr) lost('tạo lệnh', insErr)   // dòng kế hoạch bên dưới sẽ hỏng theo và trả lines_error cho cửa gọi
  }
  // Ghi kế hoạch nhập KHÔNG được nuốt lỗi (29/09, gói 28 [12c]): bản cũ bỏ qua 23505 của khoá (ngày, kho, NCC, mã) ⇒ lệnh
  // chuyển kho thứ hai cùng mã / cùng kho nhận / cùng ngày im lặng KHÔNG có dòng, kho nhận thấy lệnh mà không thấy hàng.
  // Khoá đã nới theo lệnh (20260929b); còn lỗi gì khác thì ghi error_logs + trả `lines_error` cho cửa gọi nói ra.
  // 09/10 (C5 lặp lần 3, gói 28 [3]): "chèn mới rồi xoá cũ" bằng HAI request đụng chính khoá đó khi hoàn thành lại TRONG
  // NGÀY (cùng ngày · kho · mã · lệnh) ⇒ chèn hỏng, dòng cũ ở lại, kho nhận thấy SỐ CŨ dù kho xuất đã sửa đơn — 8 dòng
  // error_logs 07–09/10 gắn đuôi _RACE oan. Nay xoá cũ + chèn mới trong MỘT giao dịch (RPC 20261009a): hỏng là lăn về
  // nguyên trạng (dòng cũ còn nguyên — đúng mục đích của thứ tự 29/09 ở trên), không đụng khoá, 2 request còn 1.
  const { error: linesErr } = await db.rpc('transfer_plan_lines_replace', { p_order_id: orderId, p_rows: lineRows })
  const linesError = linesErr ? `Kế hoạch nhập của lệnh ${orderCode} không ghi được: ${linesErr.message}` : null
  if (linesErr) recordBackgroundFailure(linesError!, 'TRANSFER_PLAN_LINES_FAILED', 'outbound.maybeAutoCreateTransferOrder', linesErr)

  if (!linesErr) {
    // SYNC: đích/mã/hình thức có thể đổi sau khi sửa đơn — cập nhật TẠI CHỖ, giữ booking + lịch sử.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error: updErr } = await supabase.from('TmsOrder').update({
      order_code: orderCode, warehouse_id: orderWarehouseId,
      destination_warehouse_id: destWh ? destWh.id : null,
      delivery_mode: isSelf ? 'SELF' : 'SCAN',
      // đổi ĐVVT trên bàn sau khi xuất (ghi xuyên lệnh VC) ⇒ hoàn thành lại thì lệnh chuyển kho theo; chuyến không có ĐVVT thì giữ giá trị cũ
      ...(srcNcc ? { ncc_id: srcNcc } : {}),
      planned_boxes: totalBoxes, updated_at: nowTs,
    }).eq('id', orderId)
    if (updErr) lost('gắn kho nhận', updErr)
  }

  const plate: string | null = gdo.license_plate || null
  if (existing) {
    // Biển số đổi khi sửa đơn → cập nhật slot NẾU TMS chưa book chi tiết (chưa có SĐT lái xe)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: slots } = await supabase.from('TmsVehicleSlot')
      .select('id, driver_phone').eq('order_id', orderId).limit(1)
    const slot = ((slots ?? []) as { id: string; driver_phone: string | null }[])[0]
    if (slot && !slot.driver_phone && plate) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await supabase.from('TmsVehicleSlot')
        .update({ license_plate: plate, status: 'BOOKED', updated_at: nowTs }).eq('id', slot.id)
    }
  } else {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error: slotErr } = await supabase.from('TmsVehicleSlot').insert({
      id: randomUUID(), order_id: orderId,
      license_plate: plate,
      status: plate ? 'BOOKED' : 'PENDING',
      created_at: nowTs, updated_at: nowTs,
    })
    if (slotErr) lost('ghi xe của lệnh', slotErr)
  }

  const { error: stErr } = await supabase.from('GroupDeliveryOrder')
    .update({ transfer_status: 'IN_TRANSIT', updated_at: nowTs }).eq('id', gdoId)
  if (stErr) lost('đổi trạng thái chuyến sang đang chuyển', stErr)
  return { order_code: orderCode, delivery_mode: isSelf ? 'SELF' : 'SCAN', dest: destWh ? { id: destWh.id, code: destWh.code, name: destWh.name } : null, lines: linesErr ? 0 : lineRows.length, lines_error: linesError }
}

/**
 * POST /outbound/:id/push-transfer — "Đẩy lại cho kho nhận" (user chốt 28/09: "nếu gắn kho sau thì kho xuất vào đẩy lại
 * một lượt là chủ động nhất — cái nào đã có thì không đẩy được"). KHÔNG có nối lại tự động khi trỏ kho.
 * Chặn: chuyến chưa hoàn thành 409 · ship-to chưa trỏ kho 422 SHIPTO_UNLINKED · lệnh đã có kho nhận (đã đẩy) hoặc đã có
 * người nhận 409 TRANSFER_ALREADY_PUSHED. Chưa có lệnh (cờ OTHER tắt lúc hoàn thành) ⇒ tạo mới.
 */
export async function pushTransferOrder(req: Request, res: Response) {
  try {
    const gdoId = String(req.params.id)
    const { data: gdo } = await supabase.from('GroupDeliveryOrder')
      .select('id, group_code, status, shipto_party, warehouse_id, warehouse_type, transfer_status').eq('id', gdoId).maybeSingle()
    const g = gdo as { id: string; group_code: string; status: string; shipto_party: string | null; warehouse_id: string | null; warehouse_type?: string | null; transfer_status: string | null } | null
    if (!g) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy chuyến')
    { const se = gdoScopeError(req, g as GdoScopeRow | null); if (se) return fail(res, se, 403) }   // kho + loại kho (OUT-06)
    if (g.status !== 'COMPLETED') return fail(res, 409, 'NOT_COMPLETED', 'Chỉ đẩy lại được chuyến ĐÃ HOÀN THÀNH')
    if (!String(g.shipto_party ?? '').trim()) return fail(res, 422, 'SHIPTO_UNLINKED', 'Chuyến không có ship-to — không biết kho nhận nào')
    const dest = await warehouseByShipto(g.shipto_party)
    if (!dest) return fail(res, 422, 'SHIPTO_UNLINKED', `Ship-to ${String(g.shipto_party).trim()} chưa trỏ kho nhận — khai ở Cài đặt WMS → Kho → Ship-to nhận (hoặc Khách hàng → Kho nhận) rồi đẩy lại.`)
    if (dest.parent_warehouse_id && dest.parent_warehouse_id !== g.warehouse_id)
      return fail(res, 422, 'SHIPTO_UNLINKED', `"${dest.name}" là kho phụ của site khác — không nhận chuyến này`)
    const { data: ex } = await supabase.from('TmsOrder')
      .select('id, order_code, destination_warehouse_id, status').eq('transfer_gdo_id', gdoId).limit(1)
    const cur = ((ex ?? []) as { id: string; order_code: string; destination_warehouse_id: string | null; status: string }[])[0] ?? null
    if (cur?.destination_warehouse_id)
      return fail(res, 409, 'TRANSFER_ALREADY_PUSHED', `Lệnh ${cur.order_code} đã đẩy cho kho nhận rồi — không đẩy lại`)
    if (cur && cur.status !== 'PENDING')
      return fail(res, 409, 'TRANSFER_ALREADY_PUSHED', `Lệnh ${cur.order_code} đã ${cur.status === 'COMPLETED' ? 'nhận xong' : 'được xử lý'} — không đẩy lại`)
    if (g.transfer_status && g.transfer_status !== 'IN_TRANSIT')
      return fail(res, 409, 'TRANSFER_ALREADY_PUSHED', `Kho nhận đã ${g.transfer_status === 'RECEIVING' ? 'bắt đầu nhận' : 'nhận xong'} — không đẩy lại`)
    const r = await maybeAutoCreateTransferOrder(gdoId, now(), { manual: true })
    if (!r) return fail(res, 422, 'NO_LINES', 'Chuyến không có dòng hàng để đẩy')
    // Lệnh CHƯA được gắn kho đích khi bước này hỏng (xem ghi chú thứ tự ghi trong maybeAutoCreateTransferOrder),
    // nên "bấm đẩy lại" là lối thoát THẬT — không bị chính guard TRANSFER_ALREADY_PUSHED chặn.
    if (r.lines_error) return fail(res, 409, 'PLAN_LINES_FAILED', `${r.lines_error} — chưa đẩy được cho ${r.dest?.name ?? 'kho nhận'}, bấm đẩy lại sau ít phút.`)
    await logOutboundEvents([{ group_code: g.group_code, gdo_id: gdoId, event_type: 'TRANSFER_PUSHED', source: 'USER', actor: req.user?.name ?? null,
      do_number: null, material_code: null, old_value: cur ? 'lệnh chưa có kho nhận' : 'chưa có lệnh', new_value: `${r.order_code} → ${r.dest?.name ?? '?'} (${r.delivery_mode === 'SCAN' ? 'kho nhận xác nhận trong app' : 'tài xế tự xác nhận'})`,
      detail: `Đẩy lại cho kho nhận: ${r.lines} dòng hàng` }])
    return ok(res, r)
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Delete GDO ───────────────────────────────────────────────

// Xóa lệnh chuyển kho gắn với các GDO — PHẢI gọi TRƯỚC khi xóa GDO
// (FK TmsOrder.transfer_gdo_id NO ACTION: còn lệnh tham chiếu thì xóa GDO nổ lỗi).
async function deleteTransferOrdersOf(gdoIds: string[]) {
  if (!gdoIds.length) return
  // Nạp kế hoạch gọi hàm này với hàng trăm chuyến một lượt — chia lô 300 id (URL) và xoá theo lô, không từng lệnh nối tiếp.
  const orderIds = (await fetchAllByIdChunks(gdoIds, c => supabase.from('TmsOrder').select('id').in('transfer_gdo_id', c).order('id')) as { id: string }[]).map(o => o.id)
  if (!orderIds.length) return
  const eachChunk = async (run: (c: string[]) => PromiseLike<{ error: { message: string } | null }>) => {
    for (let i = 0; i < orderIds.length; i += 300) {
      const { error } = await run(orderIds.slice(i, i + 300))
      if (error) throw new Error(`Không xoá được lệnh chuyển kho của chuyến: ${error.message}`)
    }
  }
  await eachChunk(c => supabase.from('inbound_plan_lines').delete().in('tms_order_id', c))
  // Dòng xe của lệnh có thể ĐANG GIỮ khung giờ — xoá mà không đếm lại thì khung kẹt "Đầy" vĩnh viễn
  // (xem chú thích trong deleteVehicleSlotsAndRecount). Phải xoá TRƯỚC khi xoá lệnh: FK là CASCADE,
  // xoá lệnh trước thì dòng xe biến mất và không còn gì để lần ra khung bị ảnh hưởng.
  await deleteVehicleSlotsAndRecount(orderIds)
  await eachChunk(c => supabase.from('TmsOrder').delete().in('id', c))
}

export async function deleteGDO(req: Request, res: Response) {
  try {
    if (!(await guardGdoScope(req, res, req.params.id))) return
    const { data: gdo } = await supabase.from('GroupDeliveryOrder')
      .select('status, group_code').eq('id', req.params.id).single()
    if (!gdo) return fail(res, 'Không tìm thấy chuyến xe', 404)
    if (gdo.status !== 'PENDING') return fail(res, 'Chỉ có thể xóa đơn ở trạng thái chờ (PENDING)', 400)

    // Chuyến sinh từ upload SAP (Kế hoạch xuất còn raw) → không xóa tại đây (đồng bộ với khóa sửa SL/xóa dòng).
    // Raw đã bị xóa ở tab Kế hoạch xuất → CHO xóa (đường dọn chuyến mồ côi — xóa KHVC không cascade).
    // Chỉ đếm dòng còn SỐNG (fix 02/08): dòng toàn OBSOLETE = kế hoạch đã bỏ, derive cũng bỏ qua —
    // đếm cả chúng thì chuyến kẹt VĨNH VIỄN không đường xóa (kế hoạch không hiển thị gì để mà xóa tiếp).
    const { count: khvcCount } = await supabase.from('khvc_lines')
      .select('id', { count: 'exact', head: true }).eq('group_code', gdo.group_code)
      .neq('sync_status', 'OBSOLETE')
    if ((khvcCount ?? 0) > 0) {
      // xe do BÀN GHÉP XE ghi thì tab Kế hoạch xuất cũng khoá ⇒ chỉ đúng đường về nguồn (khvcSourceHint, cùng các cửa sửa chuyến ở dưới)
      return fail(res, 422, 'SAP_PLAN_LOCKED', `Chuyến "${gdo.group_code}" sinh từ Kế hoạch xuất — không xóa tại đây. Bỏ Số xe ở ${await khvcSourceHint(gdo.group_code)} trước, rồi quay lại xóa chuyến.`)
    }

    // Đơn từng hoàn thành rồi gỡ → lệnh chuyển kho vẫn còn (giữ tracking) — xóa cả chuyến thì xóa lệnh theo
    await deleteTransferOrdersOf([req.params.id])

    const { data: dos } = await supabase.from('OutboundDelivery')
      .select('id').eq('gdo_id', req.params.id)
    const doIds = (dos ?? []).map((d: any) => d.id as string)
    if (doIds.length) {
      await releaseScansForDOs(doIds)   // nhả reserved/hoàn remaining trước khi CASCADE xóa scan (chống kẹt tồn)
      await supabase.from('OutboundItem').delete().in('do_id', doIds)
      await supabase.from('OutboundDelivery').delete().in('id', doIds)
    }
    // Gỡ phiếu cân còn trỏ vào chuyến (soft link không FK) — không thì phiếu kẹt "đã gắn chuyến"
    // vĩnh viễn với chuyến không còn tồn tại (mồ côi, không auto-match lại được)
    await supabase.from('WeighTicket')
      .update({ gdo_id: null, matched_at: null, matched_by: null, updated_at: now() })
      .eq('gdo_id', req.params.id)
    const { error: delErr } = await supabase.from('GroupDeliveryOrder').delete().eq('id', req.params.id)
    if (delErr) return fail(res, delErr)
    return ok(res, { success: true })
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Update GDO (header + items, chỉ PENDING) ─────────────────

export async function updateGDO(req: Request, res: Response) {
  try {
    if (!requireBaseQty(req, res)) return   // BASE UNIT: chặn payload bundle cũ (thùng thập phân)
    const { delivery_date, warehouse_id, dvvt, customer_name, delivery_code, export_type, warehouse_type, items, gate_registration_id, shipto_party } = req.body as {
      delivery_date?: string; warehouse_id?: string; dvvt?: string
      customer_name?: string; delivery_code?: string; export_type?: string; warehouse_type?: string; gate_registration_id?: string | null; shipto_party?: string | null
      items?: Array<{ db_id?: string; material_code: string; cartons_ordered: number; loose_picking?: number; header_text?: string; batch_required?: string; date_required?: number; cs_responsible?: string; npp?: string }>
    }

    if (!(await guardGdoScope(req, res, req.params.id))) return
    if (items?.length) {
      const updQtyErr = invalidItemQty(items)
      if (updQtyErr) return fail(res, updQtyErr, 400)
    }
    if (warehouse_id && !guardWhCreate(req, res, warehouse_id)) return
    if ('warehouse_type' in req.body && !categoryAllowed(req, warehouse_type)) return fail(res, CATEGORY_FORBIDDEN_MSG, 403)

    const { data: gdo } = await supabase.from('GroupDeliveryOrder')
      .select(`status, group_code, shipto_party, warehouse_id, origin, delivery_date, dvvt, warehouse_type, started_at, ${INERT_COLS}`).eq('id', req.params.id).single()
    if (!gdo) return fail(res, 'Không tìm thấy chuyến xe', 404)
    if (!['PENDING', 'PAUSED'].includes(gdo.status)) return fail(res, 'Chỉ sửa được đơn ở trạng thái PENDING hoặc PAUSED', 400)
    // Chuyến bất động: không sửa đơn (thêm dòng hàng tay vào chuyến chưa có kế hoạch = lệch đối soát)
    { const inertErr = inertError(gdo as GdoInertState)
      if (inertErr) return fail(res, 422, 'TRIP_INERT', inertErr) }
    // Chuyến PAUSED có thể đã Bắt đầu + đã ghi nhận số → cấm dời ngày sang tương lai (xem futureShiftError)
    {
      const pushErr = futureShiftError(gdo as GdoDateShift, delivery_date)
      if (pushErr) return fail(res, 422, 'FUTURE_DATE', pushErr)
    }

    // ── CHUYẾN SINH TỪ SAP (origin='SAP', user chốt 02/08): Xuất là KẾT QUẢ DẪN XUẤT của
    // VL06O + Kế hoạch xuất — phần KẾ HOẠCH khóa trên đơn, sửa Ở NGUỒN rồi hệ thống tự dội xuống:
    //   SL/dòng hàng → tab DO SAP (VL06O) · ngày/kho/NPP/ĐVVT/loại xe → tab Kế hoạch xuất.
    // Chỉ so GIÁ TRỊ ĐỔI (FE gửi kèm giá trị hiện tại là bình thường, không chặn oan).
    // Chuyến EXCEL/MANUAL/LEGACY (kho không làm SAP) giữ nguyên sửa tự do.
    const gdoCur = gdo as { status: string; group_code?: string | null; shipto_party?: string | null; warehouse_id?: string | null; origin?: string | null; delivery_date?: string | null; dvvt?: string | null; warehouse_type?: string | null }
    if (gdoCur.origin === 'SAP') {
      // 13/10: Số xe do BÀN GHÉP XE ghi thì tab Kế hoạch xuất cũng khoá ⇒ chỉ đường về bàn (khvcSourceHint, chỉ tra trên đường lỗi)
      const sapTripLock = async (label: string) =>
        fail(res, 422, 'SAP_PLAN_LOCKED', `Chuyến sinh từ SAP — không đổi ${label} tại đây, sửa ở ${await khvcSourceHint(gdoCur.group_code)} — chuyến tự cập nhật theo.`)
      const norm = (v: unknown) => String(v ?? '').trim()
      if (delivery_date !== undefined && norm(delivery_date) !== norm(gdoCur.delivery_date)) return sapTripLock('Ngày xuất')
      if (warehouse_id !== undefined && norm(warehouse_id) !== norm(gdoCur.warehouse_id)) return sapTripLock('Kho')
      if ('shipto_party' in req.body && norm(shipto_party) !== norm(gdoCur.shipto_party)) return sapTripLock('Ship-to')
      if ('warehouse_type' in req.body && norm(warehouse_type) !== norm(gdoCur.warehouse_type)) return sapTripLock('Loại kho')
      if (dvvt !== undefined && norm(dvvt) !== norm(gdoCur.dvvt)) return sapTripLock('Đơn vị vận tải')
      // Dòng hàng THÊM TAY (không db_id) = xuất ngoài SAP → lệch đối soát. Thêm ở nguồn:
      // DO mới → up VL06O + Kế hoạch xuất; item của DO đã có → tự hiện khi up lại VL06O.
      if (items?.some(i => !i.db_id))
        return fail(res, 422, 'SAP_PLAN_LOCKED', 'Chuyến sinh từ SAP — không thêm dòng hàng tay tại đây (xuất ngoài SAP sẽ lệch đối soát). Thêm DO/dòng ở tab DO SAP rồi cập nhật Kế hoạch xuất.')
    }

    // Luật quỹ đạo kho phụ — kiểm theo shipto HIỆU LỰC sau update (body có gửi thì lấy body, không thì giữ cũ)
    const effShipto = 'shipto_party' in req.body ? (shipto_party ?? null) : ((gdo as { shipto_party?: string | null }).shipto_party ?? null)
    // 25/11 (X6 rà soát MES): kho HIỆU LỰC sau update — body không gửi warehouse_id thì giữ kho cũ của chuyến (trước truyền null ⇒ bỏ qua
    // kiểm kho phụ, và chặn oan chiều kho cha → kho phụ)
    const orbitWh = warehouse_id !== undefined ? (warehouse_id ?? null) : (gdoCur.warehouse_id ?? null)   // cùng cách tính kho hiệu lực của nhánh nhặt lẻ bên dưới
    const orbitErr = await internalOrbitError(orbitWh, effShipto)
    if (orbitErr) return fail(res, orbitErr, 400)

    // ĐVVT: khớp danh mục → tên chính tắc; không khớp → giữ tên gõ tay (ĐVVT vãng lai)
    const dvvtRes = (await buildDvvtResolver())(dvvt)
    const dvvtName = dvvtRes.ok ? dvvtRes.name : (String(dvvt ?? '').trim() || null)

    const t = now()

    // ══ VALIDATE HẾT trước — GHI sau (bug 31/08, DAYFLOW): bản cũ update header GDO/DO TRƯỚC rồi
    // mới validate items, nên PUT bị TỪ CHỐI (400/422) vẫn đã ghi một nửa — đo thật: hạ SL dưới mức
    // đã xuất trả 400 nhưng chuyến ĐANG XUẤT đã mất warehouse_id + dvvt (thành chuyến "ma" không
    // thuộc kho nào trong khi tồn ĐÃ TRỪ). Mọi return fail từ đây tới mốc GHI phải đứng TRƯỚC mọi write.
    const { data: dos } = await supabase.from('OutboundDelivery')
      .select('id, distributor_name, delivery_code').eq('gdo_id', req.params.id)
    const doList = dos ?? []
    const isMultiDO = doList.length > 1

    // Chuyến SAP: NPP/Số DO cũng là dữ liệu nguồn — đổi thì 422 chỉ đường, không ghi đè âm thầm
    if (!isMultiDO && doList.length === 1 && gdoCur.origin === 'SAP') {
      const d0 = doList[0] as { distributor_name?: string | null; delivery_code?: string | null }
      const norm = (v: unknown) => String(v ?? '').trim()
      if (customer_name !== undefined && norm(customer_name) !== norm(d0.distributor_name))
        return fail(res, 422, 'SAP_PLAN_LOCKED', `Chuyến sinh từ SAP — không đổi tên NPP tại đây, sửa ở ${await khvcSourceHint(gdoCur.group_code)}.`)
      if ('delivery_code' in req.body && delivery_code !== undefined && norm(delivery_code) !== norm(d0.delivery_code))
        return fail(res, 422, 'SAP_PLAN_LOCKED', 'Chuyến sinh từ SAP — không đổi Số DO tại đây, sửa ở tab DO SAP (Dữ liệu bên ngoài).')
    }

    // Dòng item hiện có — nạp TRƯỚC để validate; phần GHI phía dưới dùng lại, không nạp lần 2.
    type ExItemRow = { id: string; do_id: string; material_code_raw: string | null; cartons_ordered: number; cartons_scanned: number; od_refs?: unknown[] | null; export_type?: string | null; material?: MatUnitsQ | null }
    let existingItems: ExItemRow[] = []
    const sapLinked = (ex: { od_refs?: unknown[] | null } | undefined | null) => ((ex?.od_refs as unknown[] | null)?.length ?? 0) > 0
    const sapQtyLockError = (ex: { material_code_raw?: string | null }) =>
      `Mã "${ex.material_code_raw}" thuộc đơn upload từ SAP — không sửa số lượng tại đây. Sửa Số lượng ở tab DO SAP (Dữ liệu bên ngoài) để đơn và dữ liệu SAP cùng khớp.`
    const sapDeleteLockError = (ex: { material_code_raw?: string | null }) =>
      `Mã "${ex.material_code_raw}" thuộc đơn upload từ SAP — không xóa dòng tại đây. Xóa dòng ở tab DO SAP (Dữ liệu bên ngoài) để đơn và dữ liệu SAP cùng khớp.`
    const sapMaterialLockError = (ex: { material_code_raw?: string | null }) =>
      `Mã "${ex.material_code_raw}" thuộc đơn upload từ SAP — không đổi mã hàng tại đây. Sửa ở tab DO SAP (Dữ liệu bên ngoài) để đơn và dữ liệu SAP cùng khớp.`

    if (items) {
      // BASE UNIT: số item = SỐ BASE — mã có entry phải nguyên (validate trước khi đụng items)
      const codes = [...new Set(items.map(i => i.material_code).filter(Boolean))]
      const { data: umats } = codes.length
        ? await supabase.from('Material').select('material_code, base_unit, entry_unit, units_per_carton').in('material_code', codes)
        : { data: [] }
      const uMap = new Map<string, MatUnitsQ>(((umats ?? []) as any[]).map(m => [m.material_code, m]))
      const bErr = invalidItemQtyBase(items as any[], uMap)
      if (bErr) return fail(res, bErr, 422)

      const doIds = doList.map((d: any) => d.id as string)
      const { data: exData } = doIds.length
        ? await supabase.from('OutboundItem')
            .select('id, do_id, material_code_raw, cartons_ordered, cartons_scanned, od_refs, export_type, material:Material!material_id(base_unit, entry_unit, units_per_carton)').in('do_id', doIds)
        : { data: [] }
      existingItems = (exData ?? []) as unknown as ExItemRow[]
      // Chuyến TẠM DỪNG: pallet kho đã HẠ / ĐÃ ĐƯA RA theo Việc cần làm mà chưa quét cũng là phần đã làm — cùng luật với cửa Kế hoạch
      // xuất / bàn ghép xe (`mergePausedGDO`). Thiếu nó thì xoá dòng là việc bị xoá theo, pallet nằm ở bãi không ai biết phải trả về
      // (15/12, OUT-19).
      const held = gdo.status === 'PAUSED' ? await heldWorkByItem(existingItems.map(i => i.id)) : new Map<string, number>()
      const doneOf = (ex: ExItemRow) => Number(ex.cartons_scanned) + (held.get(ex.id) ?? 0)
      const doneText = (ex: ExItemRow) => {
        const s = Number(ex.cartons_scanned), h = held.get(ex.id) ?? 0, u = ex.material ?? null
        return [s > 0 || !h ? `đã xuất ${qtyLabel(s, u)}` : '', h > 0 ? `đã hạ chờ quét ${qtyLabel(h, u)} (hoàn tác ở Việc cần làm nếu không lấy nữa)` : ''].filter(Boolean).join(' + ')
      }

      // Chuyến SAP: Loại xe (export_type) cũng từ Kế hoạch xuất — update ghi đè per-item nên phải chặn ở đây.
      // So khớp BỎ DẤU + hoa/thường: FE canonical hóa ("xe container"→"Xe Container") nên so thô sẽ chặn oan.
      if (gdoCur.origin === 'SAP' && export_type !== undefined) {
        const laxEt = (s: unknown) => String(s ?? '').normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase().trim()
        const curEt = existingItems.find(i => i.export_type)?.export_type ?? ''
        if (laxEt(export_type) !== laxEt(curEt))
          return fail(res, 422, 'SAP_PLAN_LOCKED', `Chuyến sinh từ SAP — không đổi Loại xe tại đây, sửa ở ${await khvcSourceHint(gdoCur.group_code)}.`)
      }

      if (isMultiDO) {
        const existingById = new Map<string, ExItemRow>(existingItems.map(i => [i.id, i]))
        const requestedDbIds = new Set(items.filter(i => i.db_id).map(i => i.db_id as string))
        // Không xóa item đã xuất + không xóa dòng đơn gốc SAP (xóa = sửa SL về 0)
        for (const [id, ex] of existingById) {
          if (!requestedDbIds.has(id) && doneOf(ex) > 0) {
            return fail(res, `Không thể xóa mã hàng "${ex.material_code_raw}" — ${doneText(ex)}`, 400)
          }
          if (!requestedDbIds.has(id) && sapLinked(ex)) {
            return fail(res, sapDeleteLockError(ex), 422)
          }
        }
        // Số thùng < đã xuất + KHÓA sửa SL / đổi mã đơn gốc SAP
        for (const item of items) {
          if (!item.db_id) continue
          const ex = existingById.get(item.db_id)
          if (ex && item.cartons_ordered < doneOf(ex)) {
            return fail(res, `Số lượng "${ex.material_code_raw}" (${qtyLabel(Number(item.cartons_ordered), ex.material ?? null)}) nhỏ hơn phần kho đã làm: ${doneText(ex)}`, 400)
          }
          if (ex && sapLinked(ex) && Number(item.cartons_ordered) !== Number(ex.cartons_ordered)) {
            return fail(res, sapQtyLockError(ex), 422)
          }
          // Khóa ĐỔI MÃ HÀNG dòng gốc SAP (kể cả chưa quét) — giữ liên kết SAP↔WMS, tránh reconcile báo "đổi mã" oan
          if (ex && sapLinked(ex) && ex.material_code_raw !== item.material_code) {
            return fail(res, sapMaterialLockError(ex), 422)
          }
        }
        // Dòng thêm mới phải chỉ định NPP hợp lệ — validate TRƯỚC (bản cũ kiểm giữa lúc ghi:
        // fail ở đây là các update item khác ĐÃ chạy xong)
        const doByNpp = new Set(doList.map((d: any) => String(d.distributor_name ?? '').trim()))
        for (const item of items.filter(i => !i.db_id && i.material_code)) {
          if (!doByNpp.has(String(item.npp ?? '').trim()))
            return fail(res, `Dòng "${item.material_code}": chưa chọn NPP hợp lệ cho dòng thêm mới`, 400)
        }
      } else if (doList.length === 1) {
        const existingByCode = new Map<string, ExItemRow>(existingItems.map(i => [String(i.material_code_raw), i]))
        const newCodes = new Set(items.map(i => i.material_code))
        // Không xóa item có scan + không xóa dòng đơn gốc SAP (xóa = sửa SL về 0)
        for (const [code, ex] of existingByCode) {
          if (!newCodes.has(code) && doneOf(ex) > 0) {
            return fail(res, `Không thể xóa mã hàng "${code}" — ${doneText(ex)}`, 400)
          }
          if (!newCodes.has(code) && sapLinked(ex)) {
            return fail(res, sapDeleteLockError(ex), 422)
          }
        }
        // Số thùng < đã xuất + KHÓA sửa SL đơn gốc SAP
        for (const item of items) {
          const ex = existingByCode.get(item.material_code)
          if (ex && item.cartons_ordered < doneOf(ex)) {
            return fail(res, `Số lượng "${item.material_code}" (${qtyLabel(Number(item.cartons_ordered), ex.material ?? null)}) nhỏ hơn phần kho đã làm: ${doneText(ex)}`, 400)
          }
          if (ex && sapLinked(ex) && Number(item.cartons_ordered) !== Number(ex.cartons_ordered)) {
            return fail(res, sapQtyLockError(ex), 422)
          }
        }
      }
    }

    // ══ HẾT VALIDATE — từ đây mới GHI ═══════════════════════════════════════════
    // Header GDO: CHỈ ghi field CÓ MẶT trong body (bug 31/08: bản cũ ghi vô điều kiện
    // `warehouse_id ?? null` + `dvvt: dvvtName` nên PUT chỉ-sửa-items xoá trắng Kho + ĐVVT).
    const gdoUpdates: Record<string, unknown> = { updated_at: t }
    if (delivery_date !== undefined) gdoUpdates.delivery_date = delivery_date
    if ('warehouse_id' in req.body) gdoUpdates.warehouse_id = warehouse_id ?? null
    if ('dvvt' in req.body) gdoUpdates.dvvt = dvvtName
    if ('gate_registration_id' in req.body) gdoUpdates.gate_registration_id = gate_registration_id ?? null
    if ('shipto_party' in req.body) gdoUpdates.shipto_party = shipto_party ?? null
    if ('warehouse_type' in req.body) gdoUpdates.warehouse_type = warehouse_type ?? null

    {
      const { error: hdrErr } = await supabase.from('GroupDeliveryOrder').update(gdoUpdates).eq('id', req.params.id)
      if (hdrErr) return fail(res, hdrErr)
    }

    // Update customer_name / delivery_code chỉ cho single-DO (multi-DO có distributor_name riêng mỗi OD)
    // — cũng chỉ ghi field có mặt trong body (cùng lớp bug xoá trắng ở trên)
    if (!isMultiDO && doList.length === 1 && gdoCur.origin !== 'SAP') {
      const singleDOPatch: Record<string, unknown> = { updated_at: t }
      if (customer_name !== undefined) singleDOPatch.distributor_name = customer_name ?? null
      if ('delivery_code' in req.body && delivery_code !== undefined)
        singleDOPatch.delivery_code = delivery_code.trim() || null
      if (Object.keys(singleDOPatch).length > 1) {
        await supabase.from('OutboundDelivery')
          .update(singleDOPatch).eq('id', doList[0].id)
      }
    }

    if (!items) return ok(res, await fetchGDOFull(req.params.id))

    // Nhặt lẻ TỰ TÍNH từ Tổng (pallet-remainder) — bỏ qua loose_picking client gửi (user chốt 22/07)
    const effWh = warehouse_id !== undefined ? (warehouse_id ?? null) : ((gdo as { warehouse_id?: string | null }).warehouse_id ?? null)
    const looseMats = await loosePalletMats([...new Set(items.map(i => i.material_code).filter(Boolean))])
    const upLoosePol = await looseConfigOf(effWh ? [effWh] : null)
    const looseOf = (i: { material_code: string; cartons_ordered: number }) =>
      loosePalletRemainder(i.cartons_ordered, looseMats.get(i.material_code), effWh,
        upLoosePol.of(effWh, looseMats.get(i.material_code)?.category ?? null))

    // export_type là field CẤP BODY áp per-item: chỉ đè khi body có gửi (không thì PUT chỉ-sửa-items
    // xoá trắng Loại xe của mọi dòng — cùng lớp bug 31/08)
    const exportTypePatch = 'export_type' in req.body ? { export_type: export_type ?? null } : {}

    // %Date theo Khách hàng/Kênh — CHỈ cho dòng THÊM MỚI. Dòng đang có giữ nguyên quy tắc của nó
    // (sửa số lượng/ghi chú không phải cơ hội để viết lại quyết định %Date của người khác).
    const autoDate = await autoDateRuleFor(effWh, effShipto, actorOf(req))
    const autoApplied: AutoApplied[] = []
    // Loại hàng đọc thẳng từ `material_type` của chính dòng sắp ghi; hạn dùng truyền vào (không có
    // trên dòng đơn) — thiếu hai thứ này thì mức theo loại hàng không bao giờ khớp.
    const withAutoRule = <T extends { id: string; material_id: string | null; header_text: string | null; date_required: number | null; material_type?: string | null }>(
      row: T, shelfLifeDays?: number | null,
    ): T & { date_rule: DateRule | null } => {
      const rule = autoDate({ ...row, category: row.material_type ?? null, shelf_life_days: shelfLifeDays ?? null })
      if (rule) autoApplied.push({ id: row.id, warehouse_id: effWh, material_id: row.material_id, rule })
      return { ...row, date_rule: rule }
    }

    if (isMultiDO) {
      // Multi-DO: match bằng db_id, cho phép xóa item chưa xuất (đã validate ở trên)
      const existingById = new Map<string, ExItemRow>(existingItems.map(i => [i.id, i]))
      const requestedDbIds = new Set(items.filter(i => i.db_id).map(i => i.db_id as string))

      const toDeleteIds = [...existingById.keys()].filter(id => !requestedDbIds.has(id))
      if (toDeleteIds.length) {
        await deleteByIdsChunked('OutboundItem', toDeleteIds)
      }

      // Load material cho các item chưa xuất mà đổi mã hàng
      const changedMatCodes = items
        .filter(item => item.db_id && existingById.has(item.db_id))
        .filter(item => {
          const ex = existingById.get(item.db_id!)!
          return Number(ex.cartons_scanned) === 0 && ex.material_code_raw !== item.material_code
        })
        .map(item => item.material_code)
      let changedMatMap = new Map<string, { id: string; category: string | null }>()
      if (changedMatCodes.length) {
        const { data: mats } = await supabase.from('Material')
          .select('id, material_code, category').in('material_code', changedMatCodes)
        changedMatMap = new Map((mats ?? []).map((m: any) => [m.material_code as string, { id: m.id, category: m.category }]))
      }

      // Cập nhật song song có trần — lỗi của từng dòng phải nổi lên, không báo "đã lưu" khi một dòng không ghi được (15/12, OUT-19)
      const updErrs = await mapLimit(
        items.filter(item => item.db_id && existingById.has(item.db_id)), 8, async item => {
            const ex = existingById.get(item.db_id!)!
            const scanned = Number(ex.cartons_scanned)
            const newStatus = scanned >= item.cartons_ordered ? 'COMPLETED' : scanned > 0 ? 'IN_PROGRESS' : 'PENDING'
            const fields: Record<string, unknown> = { cartons_ordered: item.cartons_ordered, loose_picking: looseOf(item), header_text: item.header_text?.trim() || null, batch_required: item.batch_required?.trim() || null, date_required: item.date_required || null, cs_responsible: item.cs_responsible?.trim() || null, ...exportTypePatch, status: newStatus, updated_at: t }
            if (scanned === 0 && ex.material_code_raw !== item.material_code) {
              const matInfo = changedMatMap.get(item.material_code)
              fields.material_code_raw = item.material_code
              fields.material_id       = matInfo?.id ?? null
              fields.material_type     = matInfo?.category ?? null
            }
            return (await supabase.from('OutboundItem').update(fields).eq('id', item.db_id!)).error
          })
      { const uErr = updErrs.find(Boolean); if (uErr) return fail(res, uErr) }

      // Dòng THÊM MỚI (không db_id) ở đơn đa-NPP: gắn vào DO của NPP dòng đó chỉ định (NPP đã validate)
      const newRows = items.filter(item => !item.db_id && item.material_code)
      if (newRows.length) {
        const doByNpp = new Map<string, string>(
          doList.map((d: any) => [String(d.distributor_name ?? '').trim(), d.id as string])
        )
        const { data: newMats } = await supabase.from('Material')
          .select('id, material_code, category, shelf_life_days').in('material_code', newRows.map(i => i.material_code))
        const newMatMap = new Map((newMats ?? []).map((m: any) => [m.material_code as string, { id: m.id as string, category: m.category as string | null, shelf_life_days: m.shelf_life_days as number | null }]))
        const inserts = newRows.map(item => {
          const matInfo = newMatMap.get(item.material_code)
          return withAutoRule({
            id: randomUUID(), do_id: doByNpp.get(String(item.npp ?? '').trim())!,
            material_id: matInfo?.id ?? null, material_code_raw: item.material_code,
            cartons_ordered: item.cartons_ordered, boxes_display: 0, weight: null, pallets_estimated: 0,
            loose_picking: looseOf(item),
            header_text: item.header_text?.trim() || null,
            batch_required: item.batch_required?.trim() || null,
            date_required: item.date_required || null,
            cs_responsible: item.cs_responsible?.trim() || null,
            material_type: matInfo?.category ?? null, export_type: export_type ?? null,
            cartons_scanned: 0, status: 'PENDING', updated_at: t,
          }, matInfo?.shelf_life_days ?? null)
        })
        const { error: insErr } = await supabase.from('OutboundItem').insert(inserts)
        if (insErr) return fail(res, insErr)
      }
    } else {
      // Single-DO: CRUD đầy đủ, match bằng material_code (đã validate ở trên)
      const doId = doList[0]?.id
      if (!doId) return ok(res, await fetchGDOFull(req.params.id))

      const existingByCode = new Map<string, ExItemRow>(existingItems.map(i => [String(i.material_code_raw), i]))
      const newCodes = new Set(items.map(i => i.material_code))

      // Xóa items bị loại bỏ
      const toDeleteIds = existingItems
        .filter(i => !newCodes.has(String(i.material_code_raw)))
        .map(i => i.id)
      if (toDeleteIds.length) {
        await deleteByIdsChunked('OutboundItem', toDeleteIds)
      }

      // Load material cho items mới
      const newCodes2 = items.filter(i => !existingByCode.has(i.material_code)).map(i => i.material_code)
      let matMap = new Map<string, { id: string; category: string | null; shelf_life_days: number | null }>()
      if (newCodes2.length) {
        const { data: mats } = await supabase.from('Material')
          .select('id, material_code, category, shelf_life_days').in('material_code', newCodes2)
        matMap = new Map((mats ?? []).map((m: any) => [m.material_code as string, { id: m.id, category: m.category, shelf_life_days: m.shelf_life_days }]))
      }

      // Phân loại update / insert, thực thi song song
      const toUpdate: { id: string; fields: Record<string, unknown> }[] = []
      const toInsert: Record<string, unknown>[] = []
      for (const item of items) {
        const ex = existingByCode.get(item.material_code)
        if (ex) {
          const scanned = Number(ex.cartons_scanned)
          const newStatus = scanned >= item.cartons_ordered ? 'COMPLETED' : scanned > 0 ? 'IN_PROGRESS' : 'PENDING'
          toUpdate.push({ id: ex.id, fields: { cartons_ordered: item.cartons_ordered, loose_picking: looseOf(item), header_text: item.header_text?.trim() || null, batch_required: item.batch_required?.trim() || null, date_required: item.date_required || null, cs_responsible: item.cs_responsible?.trim() || null, ...exportTypePatch, status: newStatus, updated_at: t } })
        } else {
          const matInfo = matMap.get(item.material_code)
          const material_type = matInfo?.category ?? null
          toInsert.push(withAutoRule({ id: randomUUID(), do_id: doId, material_id: matInfo?.id ?? null, material_code_raw: item.material_code, cartons_ordered: item.cartons_ordered, boxes_display: 0, weight: null, pallets_estimated: 0, loose_picking: looseOf(item), header_text: item.header_text?.trim() || null, batch_required: item.batch_required?.trim() || null, date_required: item.date_required || null, cs_responsible: item.cs_responsible?.trim() || null, material_type, export_type: export_type ?? null, cartons_scanned: 0, status: 'PENDING', updated_at: t }, matInfo?.shelf_life_days ?? null))
        }
      }
      const wErrs = await mapLimit(toUpdate, 8, async ({ id, fields }) => (await supabase.from('OutboundItem').update(fields).eq('id', id)).error)
      if (toInsert.length) wErrs.push((await supabase.from('OutboundItem').insert(toInsert)).error)
      { const wErr = wErrs.find(Boolean); if (wErr) return fail(res, wErr) }
    }
    // Chuyến tạm dừng đã có Việc cần làm (kho Hướng dẫn): dòng mới chưa có việc, dòng giảm số còn việc quá cỡ, mà Tiếp tục chuyến không
    // lập lại ⇒ sắp lại ngay, giữ việc đã hạ / đã đưa ra (cùng `mergePausedGDO`).
    if (gdo.status === 'PAUSED') {
      const { count } = await supabase.from('wms_tasks').select('id', { count: 'exact', head: true }).eq('gdo_id', req.params.id)
      if (count) await replanGdoTasks(req.params.id, actorOf(req), 'PLAN_CHANGED')
    }

    if (autoApplied.length) await flagNoStock(autoApplied)
    return ok(res, await fetchGDOFull(req.params.id))
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Patch GDO (delivery_date / status / misc fields) ────────

export async function patchGDO(req: Request, res: Response) {
  try {
    if (!(await guardGdoScope(req, res, req.params.id))) return
    const { delivery_date, status } = req.body as { delivery_date?: string; status?: string }

    // Bóc tách quyền theo NỘI DUNG thay đổi (route nhận anyOf(edit, complete)):
    // - status=COMPLETED (nút "Hoàn thành chuyến") → outbound.complete — trước đây đi ké `edit`
    //   khiến người có edit hoàn thành được chuyến dù không được cấp quyền Hoàn thành.
    // - Thay đổi khác (đổi ngày giao, PAUSED/IN_PROGRESS) → outbound.edit.
    if (req.user?.is_superadmin !== true) {
      const p = req.user?.module_permissions ?? {}
      const wantsComplete = status === 'COMPLETED'
      const changesOther = delivery_date !== undefined || (status !== undefined && status !== 'COMPLETED')
      if (wantsComplete && !p['outbound']?.includes('complete'))
        return fail(res, 'Bạn không có quyền Hoàn thành chuyến', 403)
      if (changesOther && !p['outbound']?.includes('edit'))
        return fail(res, 'Bạn không có quyền Sửa đơn', 403)
    }

    // PAUSED: chỉ cho đổi status (ví dụ resume → IN_PROGRESS), không sửa dữ liệu khác
    if (delivery_date) {
      const { data: current } = await supabase.from('GroupDeliveryOrder')
        .select(`status, group_code, origin, delivery_date, started_at, ${INERT_COLS}`).eq('id', req.params.id).maybeSingle()
      if (!current) return fail(res, 'Không tìm thấy chuyến', 404)
      if (current.status === 'COMPLETED' || current.status === 'CANCELLED')
        return fail(res, 409, 'TRIP_CLOSED', `Chuyến đã ${current.status === 'COMPLETED' ? 'HOÀN THÀNH' : 'HUỶ'} — không đổi được Ngày xuất (báo cáo theo ngày sẽ lệch).`)
      { const inertErr = inertError(current as GdoInertState); if (inertErr) return fail(res, 422, 'TRIP_INERT', inertErr) }
      if (current?.status === 'PAUSED')
        return fail(res, 'Chuyến đang tạm dừng — chỉ được đổi trạng thái, không sửa dữ liệu', 400)
      const pushErr = futureShiftError(current as GdoDateShift | null, delivery_date)
      if (pushErr) return fail(res, 422, 'FUTURE_DATE', pushErr)
      // XUẤT LÀ DỮ LIỆU BỊ ĐỘNG với chuyến SAP (user chốt 02/08): đường "Đổi ngày" nhanh này từng
      // là lỗ sót — updateGDO đã khóa ngày mà PATCH thì không, chuyến SAP vẫn đổi ngày lệch khỏi
      // Kế hoạch xuất. Ngày = thuộc tính kế hoạch → sửa Ngày xuất ở tab Kế hoạch xuất (tự đồng bộ
      // mọi dòng của xe + dội xuống chuyến).
      if ((current as { origin?: string | null } | null)?.origin === 'SAP'
          && String(delivery_date) !== String((current as { delivery_date?: string | null } | null)?.delivery_date ?? ''))
        return fail(res, 422, 'SAP_PLAN_LOCKED', `Chuyến sinh từ SAP — không đổi Ngày xuất tại đây, sửa ở ${await khvcSourceHint((current as { group_code?: string | null } | null)?.group_code)} — mọi dòng của xe tự đồng bộ và chuyến cập nhật theo.`)
    }

    // MÁY TRẠNG THÁI (bug 01/08 — PATCH status tự do lách startGDO): PATCH chỉ được 3 bước
    // Tạm dừng / Tiếp tục / Hoàn thành. Bắt đầu = POST /start (qua rule cổng/cân), Hủy = DELETE.
    // Không có whitelist thì user có quyền edit PATCH {status:'IN_PROGRESS'} trên chuyến PENDING
    // → chuyến "Đang xuất" không biển số, không qua rule nào, started_at vẫn null.
    if (status !== undefined) {
      const { data: curG } = await supabase.from('GroupDeliveryOrder')
        .select(`status, started_at, ${INERT_COLS}`).eq('id', req.params.id).single()
      // Chuyến bất động: không đổi trạng thái (kể cả Hoàn thành) — nhưng vẫn cho HỦY để dọn.
      if (status !== 'CANCELLED') {
        const inertErr = inertError(curG as GdoInertState | null)
        if (inertErr) return fail(res, 422, 'TRIP_INERT', inertErr)
      }
      const cs = curG?.status
      const okTransition =
        (status === 'PAUSED'      && cs === 'IN_PROGRESS') ||
        (status === 'IN_PROGRESS' && cs === 'PAUSED') ||
        (status === 'COMPLETED'   && !!curG?.started_at && (cs === 'IN_PROGRESS' || cs === 'PAUSED'))
      if (!okTransition)
        return fail(res, `Không thể chuyển trạng thái ${cs ?? '?'} → ${status}. Bắt đầu chuyến dùng nút "Bắt đầu" (có kiểm tra cổng/cân), hủy chuyến dùng nút "Hủy".`, 400)
    }

    // Gác hoàn thành: thực quét phải KHỚP kế hoạch — mọi item cartons_scanned >= cartons_ordered.
    // Xuất thiếu (hết tồn/NPP giao thiếu): chuyến tay → sửa SL đơn xuống = thực xuất; chuyến SAP
    // (user chốt 02/08 "bắt buộc SAP và thực xuất khớp nhau, muốn sửa thì sửa ở nguồn trước") →
    // SL khóa trên đơn, sửa DO ở tab DO SAP → engine reconcile dội xuống (đã quét thì qua hàng chờ
    // "Cần xử lý" bấm Áp SAP) → khớp → hoàn thành.
    if (status === 'COMPLETED') {
      // Kho xuất đặt CHẶN hoàn thành với ship-to trông như kho WMS mà chưa trỏ (28/09)
      const { data: gsp } = await supabase.from('GroupDeliveryOrder').select('warehouse_id, shipto_party').eq('id', req.params.id).maybeSingle()
      const gspRow = gsp as { warehouse_id: string | null; shipto_party: string | null } | null
      const blockErr = await shiptoBlockError(gspRow?.warehouse_id, gspRow?.shipto_party)
      if (blockErr) return fail(res, 422, 'SHIPTO_UNLINKED', blockErr)
      { const sapErr = await sapIssueError(req.params.id, 'Hoàn thành chuyến'); if (sapErr) return fail(res, 409, 'SAP_ISSUE_OPEN', sapErr) }
      const { data: dos } = await supabase.from('OutboundDelivery')
        .select('id').eq('gdo_id', req.params.id)
      const doIds = ((dos ?? []) as { id: string }[]).map(d => d.id)
      const EMPTY_TRIP = 'Chuyến không có hàng (không còn DO, hoặc mọi dòng đơn bằng 0) — không hoàn thành được. DO đã bị xoá / giảm về 0 ở SAP thì huỷ chuyến hoặc bỏ DO khỏi xe.'
      if (!doIds.length) return fail(res, 422, 'TRIP_EMPTY', EMPTY_TRIP)
      if (doIds.length) {
        // Cắt lô 300 + phân trang (OUT-24, 15/12): gác "đủ số" đọc thiếu dòng là cho hoàn thành chuyến còn thiếu.
        const items = await fetchAllByIdChunks(doIds, c => supabase.from('OutboundItem')
          .select('id, material_id, material_code_raw, cartons_ordered, cartons_scanned, material:Material!material_id(base_unit, entry_unit, units_per_carton)').in('do_id', c).order('id'))
        const itemRows = items as { id: string; material_id: string | null; material_code_raw: string | null; cartons_ordered: number; cartons_scanned: number; material?: MatUnitsQ | null }[]
        // CHUYẾN RỖNG (22/12): mọi dòng đơn 0 và chưa quét gì ⇒ "đủ số" đúng một cách vô nghĩa, hoàn thành là DO bị tính "đã xuất" mà không có hàng
        if (!itemRows.some(i => Number(i.cartons_ordered) > 0 || Number(i.cartons_scanned) > 0))
          return fail(res, 422, 'TRIP_EMPTY', EMPTY_TRIP)
        const short = itemRows.filter(i => Number(i.cartons_scanned) < Number(i.cartons_ordered))
        if (short.length) {
          const e = short[0]
          const { data: og } = await supabase.from('GroupDeliveryOrder').select('origin').eq('id', req.params.id).maybeSingle()
          const fixHint = (og as { origin?: string | null } | null)?.origin === 'SAP'
            ? 'Chuyến sinh từ SAP: sửa Số lượng DO ở tab DO SAP (Dữ liệu bên ngoài) → hệ thống dội xuống đơn (dòng đã quét sẽ vào "Cần xử lý" — bấm Áp SAP) → khớp rồi hoàn thành.'
            // Câu này phải nói ĐỦ BA BƯỚC: đơn ĐANG XUẤT không sửa được (updateGDO chỉ nhận
            // PENDING/PAUSED), nên bỏ bước "Tạm dừng" là đẩy người vận hành vào ngõ cụt —
            // họ làm đúng lời hướng dẫn rồi nhận tiếp lỗi thứ hai (đo thật 06/09).
            : 'Bấm "Tạm dừng" chuyến → sửa số lượng đơn xuống bằng thực xuất → "Tiếp tục" → Hoàn thành.'
          return fail(res, `Chưa thể hoàn thành — còn ${short.length} mã chưa xuất đủ kế hoạch (vd ${e.material_code_raw ?? '?'}: ${qtyLabel(Number(e.cartons_scanned), e.material ?? null)}/${qtyLabel(Number(e.cartons_ordered), e.material ?? null)}). ${fixHint}`, 400)
        }
        // 10/12 (rà Gemini OUT-01): lượt SOẠN nhặt lẻ đã cộng vào `cartons_scanned` nên phép "đủ số" ở trên qua được, nhưng tồn
        // chỉ bị trừ lúc XÁC NHẬN. Hoàn thành khi còn nhặt lẻ chưa xác nhận ⇒ hàng rời kho mà tồn không giảm, phần giữ chỗ kẹt mãi.
        { const unconf = await looseUnconfirmedByItem(itemRows.map(i => i.id))
          if (unconf.size) {
            const e = itemRows.find(i => unconf.has(i.id))
            return fail(res, 422, 'LOOSE_UNCONFIRMED', `Chưa thể hoàn thành — còn ${unconf.size} mã nhặt lẻ chưa xác nhận (vd ${e?.material_code_raw ?? '?'}: ${qtyLabel(unconf.get(e?.id ?? '') ?? 0, e?.material ?? null)}). Vào Nhặt lẻ bấm "Xác nhận" rồi hoàn thành chuyến.`)
          } }

        // Gác QUÉT ĐỦ TEM THÙNG (kho chọn "Bắt buộc" trong Cài đặt Kho, user chốt 15/07):
        // mỗi pallet đã quét phải có số tem thùng KHỚP mã >= số thùng của pallet.
        // Loại khỏi gác: dòng nhặt lẻ (chưa có UI quét thùng) + item no-QR (hàng không tem).
        const { data: gRow } = await supabase.from('GroupDeliveryOrder')
          .select('warehouse_id, warehouse_type').eq('id', req.params.id).maybeSingle()
        const gr = gRow as { warehouse_id?: string | null; warehouse_type?: string | null } | null
        const cartonPolicy = await warehouseCartonScanPolicy(gr?.warehouse_id, gr?.warehouse_type)
        if (cartonPolicy.requireFull) {
          const matIds = [...new Set(itemRows.map(i => i.material_id).filter(Boolean))] as string[]
          const mats = await fetchAllByIdChunks(matIds, c => supabase.from('Material').select('id, no_qr_tracking').in('id', c).order('id'))
          const noQrSet = new Set((mats as { id: string; no_qr_tracking?: boolean | null }[])
            .filter(m => m.no_qr_tracking === true).map(m => m.id))
          const qrItemIds = itemRows.filter(i => !i.material_id || !noQrSet.has(i.material_id)).map(i => i.id)
          if (qrItemIds.length) {
            const scans = await fetchAllByIdChunks(qrItemIds, c => supabase.from('OutboundScanEntry')
              .select('pallet_code, cartons_scanned, carton_scans, is_loose_picking, item:OutboundItem!item_id(material:Material!material_id(base_unit, entry_unit, units_per_carton))').in('item_id', c).order('id'))
            // BASE UNIT: cartons_scanned = base → số TEM THÙNG vật lý cần = ceil(base ÷ hệ_số)
            const missing = (scans as { pallet_code: string; cartons_scanned: number; carton_scans?: { match?: boolean }[] | null; is_loose_picking?: boolean | null; item?: { material?: MatUnitsQ | null } | null }[])
              .filter(s => !s.is_loose_picking && Number(s.cartons_scanned) > 0)
              .map(s => ({ pallet: s.pallet_code, need: Math.ceil(qtyEntryDecimal(Number(s.cartons_scanned), s.item?.material ?? null)), got: (s.carton_scans ?? []).filter(c => c?.match !== false).length }))
              .filter(s => s.got < s.need)
            if (missing.length) {
              const e = missing[0]
              return fail(res, `Kho yêu cầu QUÉT ĐỦ tem thùng — còn ${missing.length} pallet thiếu (vd ${e.pallet}: ${e.got}/${e.need} thùng). Bấm nút quét thùng trên dòng pallet để quét bổ sung rồi hoàn thành.`, 400)
            }
          }
        }
      }
    }

    const t = now()
    const patch: Record<string, unknown> = { updated_at: t }
    if (delivery_date !== undefined) patch.delivery_date = delivery_date
    if (status !== undefined) {
      patch.status = status
      if (status === 'COMPLETED') patch.completed_at = t
    }

    // CAS khi hoàn thành: chỉ winner đầu (status chưa COMPLETED) mới đổi → cascade
    // maybeAutoCreateTransferOrder (tạo TmsOrder chuyển kho) chạy ĐÚNG 1 lần, không tạo trùng.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let upd = supabase.from('GroupDeliveryOrder').update(patch).eq('id', req.params.id)
    if (status === 'COMPLETED') upd = upd.neq('status', 'COMPLETED')
    const { data: updRows, error } = await upd.select('id')
    if (error) return fail(res, error)
    // Hoàn thành → tính lại cước theo THỰC XUẤT (pallet/tấn từ số đã quét) — augment, không chặn
    if (status === 'COMPLETED' && (updRows ?? []).length) await estimateFreightSafely([req.params.id], 'ACTUAL')

    if (status === 'COMPLETED' && (updRows?.length ?? 0) > 0) await maybeAutoCreateTransferOrder(req.params.id, t)
    // Chuyến chốt sổ ⇒ việc còn treo hết hiệu lực. Việc ĐÃ XONG giữ nguyên: đó là vết ai làm gì lúc
    // nào, và bảng vẫn hiện chúng (gạch ngang) tới khi chuyến rời trạng thái đang chạy.
    if (status === 'COMPLETED' && (updRows?.length ?? 0) > 0)
      await cancelGdoTasks(req.params.id, 'GDO_COMPLETED', req.user?.name ?? null)

    const result = await fetchGDOFull(req.params.id)
    return ok(res, result)
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Assign GDO (Giao đơn) ────────────────────────────────────

export async function assignGDO(req: Request, res: Response) {
  try {
    if (!(await guardGdoScope(req, res, req.params.id))) return
    // Chuyến bất động: giao đơn cho người soạn hàng là vô nghĩa (chưa/không còn dòng hàng nào)
    {
      const { data: cur } = await supabase.from('GroupDeliveryOrder').select(`status, ${INERT_COLS}`).eq('id', req.params.id).maybeSingle()
      if (!cur) return fail(res, 'Không tìm thấy chuyến — có thể đã bị xoá', 404)
      if (cur.status === 'COMPLETED' || cur.status === 'CANCELLED')
        return fail(res, 409, 'TRIP_CLOSED', `Chuyến đã ${cur.status === 'COMPLETED' ? 'HOÀN THÀNH' : 'HUỶ'} — không giao đơn được nữa.`)
      const inertErr = inertError(cur as GdoInertState | null)
      if (inertErr) return fail(res, 422, 'TRIP_INERT', inertErr)
    }
    const { assigned_by } = req.body as { assigned_by?: string }
    const { error } = await supabase.from('GroupDeliveryOrder')
      .update({ assigned_at: now(), assigned_by: assigned_by ?? null, updated_at: now() })
      .eq('id', req.params.id)
    if (error) return fail(res, error)
    const result = await fetchGDOFull(req.params.id)
    return ok(res, result)
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Unassign GDO (Gỡ giao đơn) ──────────────────────────────

export async function unassignGDO(req: Request, res: Response) {
  try {
    if (!(await guardGdoScope(req, res, req.params.id))) return
    const { data: gdo } = await supabase.from('GroupDeliveryOrder')
      .select('assigned_at, started_at, status').eq('id', req.params.id).maybeSingle()
    // Chuyến không còn (đã xoá / link cũ) phải nói ĐÚNG lý do. Bản cũ nuốt lỗi `.single()` rồi rơi
    // vào nhánh dưới, trả "Đơn chưa được giao đơn" — người dùng hiểu là chuyến vẫn còn và đi tìm
    // nút giao đơn không tồn tại (đo 06/09, gói QA 52 phép [47]).
    if (!gdo) return fail(res, 'Không tìm thấy chuyến — có thể đã bị xoá', 404)
    // Chuyến đã huỷ / hoàn thành: gỡ giao đơn sẽ ghi PENDING = HỒI SINH chuyến (Gemini kiểm lại 16/12, R2-05)
    { const closedErr = closedTripError(gdo.status); if (closedErr) return fail(res, 409, 'TRIP_CLOSED', closedErr) }
    if (!gdo.assigned_at) return fail(res, 'Đơn chưa được giao đơn', 400)
    if (gdo?.started_at)   return fail(res, 'Cần gỡ bắt đầu trước khi gỡ giao đơn', 400)
    const { error } = await supabase.from('GroupDeliveryOrder')
      .update({ assigned_at: null, assigned_by: null, status: 'PENDING', updated_at: now() })
      .eq('id', req.params.id)
    if (error) return fail(res, error)
    return ok(res, await fetchGDOFull(req.params.id))
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── CỬA XUẤT có sức chứa xe (Directed Work đợt 1a, 09/09) ──────────────────
// Cửa = Location kind DOCK_OUT trên Sơ đồ kho, `dock_capacity` = số xe tối đa (NULL = không giới hạn).
// Chuyến ghi `dock_location_id`; suất cửa tính theo status IN_PROGRESS/PAUSED (nhả khi Hoàn thành / Huỷ /
// bỏ Bắt đầu). Gán qua RPC gdo_assign_dock (khoá dòng cửa, đếm theo XE). Tình trạng cửa = RPC
// warehouse_docks_status — 1 round-trip nuôi cả ô chọn lúc Bắt đầu lẫn lớp phủ trên bản vẽ.

export type DockStatus = {
  id: string; location_code: string; name: string; kind: 'DOCK_OUT' | 'DOCK_IN'
  capacity: number | null; occupied: number
  // Loại kho cửa phục vụ (10/09). Rỗng = mọi loại — bản vẽ cũ giữ nguyên hành vi.
  serve_categories: string[]
  // `vehicle_type` + `container_number` (10/09, migration 20260910i): sơ đồ 3D vẽ xe container khác xe tải.
  // RPC tra hộ vì loại xe không nằm trên chuyến (biển số → Vehicle → VehicleType, chưa gắn biển thì lấy ở lệnh VC).
  vehicles: { gdo_id: string; group_code: string; license_plate: string | null; status: string; dock_assigned_at: string | null; started_at: string | null; vehicle_type?: string | null; container_number?: string | null }[]
  grid_x: number | null; grid_y: number | null
}

async function docksStatusOf(warehouseId: string | null | undefined): Promise<DockStatus[]> {
  if (!warehouseId) return []
  const { data, error } = await supabase.rpc('warehouse_docks_status', { p_warehouse_id: warehouseId })
  if (error) throw error
  return Array.isArray(data) ? (data as DockStatus[]) : []
}

// "Còn trống: Cửa Pallet 1 (0/1), Cửa SCA (0/1)" — người bấm biết đi đâu, không phải mở bản vẽ mới biết
function dockFreeHint(docks: DockStatus[]): string {
  const free = docks.filter(d => d.capacity == null || d.occupied < d.capacity)
  if (!free.length) return 'Hiện KHÔNG còn cửa nào trống — chờ xe đang bốc Hoàn thành chuyến.'
  return 'Còn trống: ' + free.map(d => `${d.name} (${d.occupied}/${d.capacity ?? '∞'})`).join(', ') + '.'
}

type AssignDockResult =
  | { ok: true; occupied: number; capacity: number | null }
  | { ok: false; status: number; code: string; message: string }
async function assignDock(gdoId: string, dockId: string, plate: string | null, actor: string | null): Promise<AssignDockResult> {
  const { data, error } = await supabase.rpc('gdo_assign_dock', { p_gdo_id: gdoId, p_dock_id: dockId, p_plate: plate, p_actor: actor })
  if (error) throw error
  const r = (data ?? {}) as { ok?: boolean; error?: string; occupied?: number; capacity?: number | null; plates?: string[]; dock_name?: string }
  if (r.ok) return { ok: true, occupied: r.occupied ?? 0, capacity: r.capacity ?? null }
  switch (r.error) {
    case 'NOT_FOUND':       return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Không tìm thấy cửa này trên Sơ đồ kho (đã gỡ?)' }
    case 'NOT_DOCK':        return { ok: false, status: 400, code: 'NOT_DOCK', message: 'Ô này không phải cửa xuất' }
    case 'WRONG_WAREHOUSE': return { ok: false, status: 400, code: 'WRONG_WAREHOUSE', message: 'Cửa này thuộc kho khác, không phải kho của chuyến' }
    case 'DOCK_FULL': {
      const { data: held } = await db.from('GroupDeliveryOrder').select('group_code, license_plate, dock_assigned_at')
        .eq('dock_location_id', dockId).in('status', ['IN_PROGRESS', 'PAUSED']).neq('id', gdoId).order('dock_assigned_at').limit(50)
      return { ok: false, status: 422, code: 'DOCK_FULL',
      message: `${r.dock_name ?? 'Cửa'} đang đủ ${r.occupied}/${r.capacity} xe${(r.plates ?? []).length ? ` (${(r.plates ?? []).join(', ')})` : ''} — chờ xe đó Hoàn thành chuyến hoặc chọn cửa khác.${staleDockNote(held ?? [], todayVN())}` }
    }
    default:                return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Không gán được cửa' }
  }
}

// GET /outbound/docks?warehouse_id= — tình trạng cửa xuất/nhập của kho (ô chọn lúc Bắt đầu, lớp phủ Cửa trên bản vẽ)
export async function listDocks(req: Request, res: Response) {
  try {
    const whId = String(req.query.warehouse_id ?? '')
    if (!whId || whId.length > 100 || searchLooksLikeInjection(whId)) return fail(res, 400, 'BAD_ID', 'Thiếu hoặc sai mã kho')
    // PHẠM VI KHO: tham số do người gọi đặt — kho ngoài phạm vi thì 403 (không lộ biển số xe kho khác)
    const myWhs = scopeWhIds(req)
    if (myWhs && !myWhs.includes(whId)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    return ok(res, await docksStatusOf(whId))
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

/** Đặt chuyến vào cửa: đúng Loại kho cửa phục vụ (10/09) + còn chỗ theo XE. Dùng chung cho Đổi cửa và Sửa thông tin xe (15/12, OUT-18). */
async function moveToDock(gdoId: string, g: { warehouse_id: string | null; warehouse_type: string | null }, dockId: string, plate: string | null, actor: string | null): Promise<AssignDockResult> {
  const outDocks = (await docksStatusOf(g.warehouse_id)).filter(d => d.kind === 'DOCK_OUT')
  const picked = outDocks.find(d => d.id === dockId)
  if (picked && !servesCategory(picked, g.warehouse_type))
    return { ok: false, status: 422, code: 'DOCK_CATEGORY_MISMATCH', message: `${picked.name} chỉ nhận ${(picked.serve_categories ?? []).join(', ')} — chuyến này chở ${g.warehouse_type ?? 'loại khác'}. ${dockFreeHint(outDocks.filter(d => servesCategory(d, g.warehouse_type)))}` }
  return assignDock(gdoId, dockId, plate, actor)
}

// PATCH /outbound/:id/dock { dock_location_id } — đổi cửa giữa chuyến (cùng luật đếm xe như lúc Bắt đầu)
export async function changeDockGDO(req: Request, res: Response) {
  try {
    if (!(await guardGdoScope(req, res, req.params.id))) return
    const dockId = (req.body ?? {}).dock_location_id
    if (typeof dockId !== 'string' || !dockId || dockId.length > 100 || searchLooksLikeInjection(dockId))
      return fail(res, 400, 'BAD_ID', 'Thiếu hoặc sai mã cửa')
    const { data: gdo } = await supabase.from('GroupDeliveryOrder')
      .select('started_at, status, license_plate, dock_location_id, warehouse_id, warehouse_type').eq('id', req.params.id).maybeSingle()
    if (!gdo) return fail(res, 'Không tìm thấy chuyến', 404)
    const g = gdo as { started_at: string | null; status: string; license_plate: string | null; dock_location_id: string | null; warehouse_id: string | null; warehouse_type: string | null }
    if (!g.started_at || !['IN_PROGRESS', 'PAUSED'].includes(g.status))
      return fail(res, 'Chỉ đổi cửa cho chuyến ĐANG XUẤT (đã Bắt đầu, chưa Hoàn thành)', 400)
    if (g.dock_location_id === dockId) return ok(res, await fetchGDOFull(req.params.id))
    const r = await moveToDock(req.params.id, g, dockId, normalizePlate(g.license_plate) ?? null, req.user?.name ?? null)
    if (!r.ok) return fail(res, r.status, r.code, r.message)
    // Cửa đổi ⇒ đường đi đổi ⇒ thứ tự việc phải tính lại từ cửa mới (kế hoạch cũ chỉ về cửa cũ)
    await planGdoTasks(req.params.id, req.user?.name ?? null)
    return ok(res, await fetchGDOFull(req.params.id))
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── CÁCH LÀM VIỆC của chuyến (Directed Work 1c) ────────────────────────────
// Cờ 2 tầng Kho + Loại kho, ghép bằng resolveWorkMode (utils/putaway) — KHÔNG suy lại ở đây.
// Chuyến chở LẪN loại (`FG01+PM01`): chạy Hướng dẫn nếu BẤT KỲ loại nào của chuyến bật — hàng đã
// lên cùng một xe thì không tách vai được, thà chỉ đường cho phần chỉ đường được.
async function workModeOfGdo(
  warehouseId: string | null, whRow: Record<string, unknown> | null, tripCategories: string | null,
): Promise<'MANUAL' | 'GUIDED'> {
  if (!warehouseId || !whRow) return 'MANUAL'
  const { data: cfgs } = await supabase.from('warehouse_type_configs')
    .select('type_code, work_mode, lower_from_level').eq('warehouse_id', warehouseId)
  const rows = (cfgs ?? []) as WhTypeConfigRow[]
  const cats = String(tripCategories ?? '').split('+').map(s => s.trim()).filter(Boolean)
  if (!cats.length) return resolveWorkMode(whRow, rows, null).mode
  return cats.some(c => resolveWorkMode(whRow, rows, c).mode === 'GUIDED') ? 'GUIDED' : 'MANUAL'
}

const MAX_FORKLIFT_DRIVERS = 20   // trần khai rõ: một chuyến không có 20 lái xe nâng

/** Ai LÀM ĐƯỢC ở kho này: phạm vi toàn quốc, hoặc được giao kho ở `UserWarehouseAccess` (KHÔNG phải cột `Employee.warehouse_id`).
 *  Một luật cho cả ô chọn lái xe nâng (`getWarehouseEmployees`) lẫn cửa ghi (`validForkliftIds`) — 15/12, rà Gemini OUT-23: ô chọn
 *  lọc theo kho gốc còn cửa ghi theo kho được giao ⇒ hiện tên mà bấm Bắt đầu bị 400, hoặc được giao mà không thấy tên. */
async function employeesWorkingAt(emps: { id: string; warehouse_scope: string | null }[], warehouseId: string): Promise<Set<string>> {
  const okIds = new Set(emps.filter(e => e.warehouse_scope === 'NATIONAL').map(e => e.id))
  const assigned = emps.filter(e => e.warehouse_scope !== 'NATIONAL').map(e => e.id)
  const acc = assigned.length ? await fetchAllByIdChunks(assigned, c => supabase.from('UserWarehouseAccess')
    .select('employee_id').eq('warehouse_id', warehouseId).in('employee_id', c).order('employee_id')) as { employee_id: string }[] : []
  for (const a of acc) okIds.add(a.employee_id)
  return okIds
}

// Danh sách lái xe nâng chuyển: id phải là nhân sự ĐANG LÀM và THUỘC KHO của chuyến (id lạ = 400,
// không im lặng bỏ qua — bảng việc lọc theo danh sách này nên sai một id là mất người nhận việc).
async function validForkliftIds(
  ids: unknown, legacyId: string | undefined, warehouseId: string | null,
): Promise<{ ids: string[]; names: string | null } | { error: string; code: string }> {
  const raw = Array.isArray(ids) ? ids : (legacyId ? [legacyId] : [])
  const list = [...new Set(raw.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(s => s.trim()))]
  if (!list.length) return { ids: [], names: null }
  if (list.length > MAX_FORKLIFT_DRIVERS) return { error: `Tối đa ${MAX_FORKLIFT_DRIVERS} người lái xe nâng cho một chuyến`, code: 'TOO_MANY_FORKLIFT' }
  if (list.some(id => id.length > 100 || searchLooksLikeInjection(id))) return { error: 'Mã nhân sự không hợp lệ', code: 'BAD_ID' }
  const { data, error } = await supabase.from('Employee')
    .select('id, name, warehouse_scope, job_title_id').in('id', list).eq('is_active', true).limit(MAX_FORKLIFT_DRIVERS)
  if (error) throw error
  const found = (data ?? []) as { id: string; name: string | null; warehouse_scope: string | null; job_title_id: string | null }[]
  const missing = list.filter(id => !found.some(f => f.id === id))
  if (missing.length) return { error: 'Có người không còn làm việc hoặc không tồn tại — chọn lại', code: 'EMPLOYEE_NOT_FOUND' }
  // VAI TRÒ đọc theo CỜ `JobTitle.is_forklift_driver`, KHÔNG so tên tiếng Việt (luật 14/08).
  // Trước 18/09 cửa này chỉ gác "có thật" + "đúng kho" ⇒ Admin và tài khoản mô phỏng lọt vào
  // `forklift_driver_ids` của 3 chuyến đang xuất: bảng "Cần đưa ra" giao việc cho người không lái
  // xe nâng, và khối Giám sát → "theo người" đếm sai công cả kho. Ô chọn trên màn có lọc nhưng lọc
  // ở FE thì gọi thẳng API vẫn ghi được — lọc là gợi ý, gác mới là luật.
  const jtIds = [...new Set(found.map(f => f.job_title_id).filter((x): x is string => !!x))]
  const { data: jts } = jtIds.length
    // ≤ MAX_FORKLIFT_DRIVERS chức danh (jtIds rút từ chính `list` đã kẹp trần) — không dính cap 1000
    ? await db.from('JobTitle').select('id, is_forklift_driver').in('id', jtIds).limit(MAX_FORKLIFT_DRIVERS)
    : { data: [] as { id: string; is_forklift_driver: boolean }[] }
  const okJt = new Set((jts ?? []).filter(j => j.is_forklift_driver).map(j => j.id))
  const notDriver = found.filter(f => !f.job_title_id || !okJt.has(f.job_title_id))
  if (notDriver.length) {
    return { error: `${notDriver.map(o => o.name ?? o.id).join(', ')} không phải chức danh lái xe nâng — tick "Là chức danh lái xe nâng" ở Chức danh nếu đúng người`, code: 'NOT_FORKLIFT' }
  }
  if (warehouseId) {
    const okIds = await employeesWorkingAt(found, warehouseId)
    const outside = found.filter(f => !okIds.has(f.id))
    if (outside.length) return { error: `${outside.map(o => o.name ?? o.id).join(', ')} không được giao kho của chuyến này`, code: 'FORKLIFT_OUT_OF_SCOPE' }
  }
  const byId = new Map(found.map(f => [f.id, f.name ?? '']))
  return { ids: list, names: list.map(id => byId.get(id) ?? '').filter(Boolean).join(', ') || null }
}

// ─── Start GDO (Bắt đầu xuất kho) ────────────────────────────

export async function startGDO(req: Request, res: Response) {
  try {
    const {
      license_plate, container_number, exporter_name,
      loader_name, forklift_driver_id, forklift_driver_names, forklift_driver_ids,
      gate_registration_id, allow_shared_gate, dock_location_id,
    } = req.body as {
      license_plate?: string; container_number?: string; exporter_name?: string
      loader_name?: string; forklift_driver_id?: string; forklift_driver_names?: string
      forklift_driver_ids?: string[]
      gate_registration_id?: string | null; allow_shared_gate?: boolean
      dock_location_id?: string | null
    }
    if (!(await guardGdoScope(req, res, req.params.id))) return
    if (dock_location_id != null && (typeof dock_location_id !== 'string' || dock_location_id.length > 100 || searchLooksLikeInjection(dock_location_id)))
      return fail(res, 400, 'BAD_ID', 'Mã cửa không hợp lệ')

    // Khóa cứng 1 chuyến = 1 phiếu: nếu chuyến cổng đã gắn GDO khác → chặn, trừ khi user xác nhận đặc biệt (bốc thêm đơn cùng chuyến)
    if (gate_registration_id && !allow_shared_gate) {
      const { data: taken } = await supabase.from('GroupDeliveryOrder')
        .select('id, group_code')
        .eq('gate_registration_id', gate_registration_id)
        .neq('id', req.params.id)
        .limit(1)
      if (taken && taken.length > 0) {
        return fail(res, `Chuyến này đã gắn phiếu ${taken[0].group_code ?? ''} — tích "Trường hợp đặc biệt" nếu xe bốc thêm đơn cùng chuyến`, 409)
      }
    }

    // Kho QTY/NONE: không bắt buộc Phân công — ai bấm Bắt đầu tự thành người phụ trách (kho QR giữ nghi thức Phân công)
    const { data: cur } = await supabase.from('GroupDeliveryOrder')
      .select(`assigned_at, started_at, status, warehouse_id, warehouse_type, shipto_party, delivery_date, weigh_waived_at, gate_waived_at, ${INERT_COLS}, warehouse:Warehouse(inventory_mode,require_weigh_on_start,require_gate_on_start,work_mode,lower_from_level)`).eq('id', req.params.id).maybeSingle()
    // Chặn start đúp/start ngược trạng thái: 2 người cùng bấm → người sau đè biển số người trước;
    // tệ hơn, start trên chuyến ĐÃ hoàn thành kéo status về IN_PROGRESS (lách quyền uncomplete).
    const curStatus = (cur as { status?: string } | null)?.status
    if ((cur as { started_at?: string | null } | null)?.started_at || curStatus === 'COMPLETED' || curStatus === 'CANCELLED') {
      return fail(res, 'Chuyến đã bắt đầu hoặc đã kết thúc — dùng "Sửa thông tin xe" nếu cần đổi biển số', 400)
    }
    // chuyến NGỪNG (kế hoạch đã rút xe) nói trước ngày tương lai (17/10): kế hoạch ngày mai bị huỷ, thủ kho bấm Bắt đầu từng được bảo
    // "đổi Ngày xuất ở nguồn" trong khi dòng nguồn đã không còn
    { const inertErr = inertError(cur as GdoInertState | null)
      if (inertErr) return fail(res, 422, 'TRIP_INERT', inertErr) }
    { const sapErr = await sapIssueError(req.params.id, 'Bắt đầu chuyến'); if (sapErr) return fail(res, 409, 'SAP_ISSUE_OPEN', sapErr) }
    const startFutErr = futureDateError((cur as { delivery_date?: string | null } | null)?.delivery_date)
    if (startFutErr) return fail(res, 422, 'FUTURE_DATE', startFutErr)
    const curMode = (cur as { warehouse?: { inventory_mode?: string | null } | null } | null)?.warehouse?.inventory_mode ?? null
    const autoAssign = !(cur as { assigned_at?: string | null } | null)?.assigned_at && curMode !== 'QR'

    // 2 RULE ĐỘC LẬP per kho + 2 VẾT DUYỆT RIÊNG (user chốt 01/08: "phân thành 2 tình huống và 2
    // action riêng — có khi đăng ký cổng nhưng không cân hoặc ngược lại"):
    //   Rule 1 require_gate_on_start  → đăng ký cổng hợp lệ  · miễn = gate_waived_at  (outbound.gate_waive)
    //   Rule 2 require_weigh_on_start → phiếu cân hôm nay    · miễn = weigh_waived_at (outbound.weigh_waive)
    // Duyệt rule nào thoát rule đó; kho bật cả 2 mà chỉ duyệt 1 → rule kia vẫn chặn. Không còn lựa
    // chọn nào lúc bấm Bắt đầu ("bắt đầu và chọn là rủi ro").
    const gateWaived  = !!(cur as { gate_waived_at?: string | null } | null)?.gate_waived_at
    const weighWaived = !!(cur as { weigh_waived_at?: string | null } | null)?.weigh_waived_at
    const isInternal = !license_plate?.trim() &&
      (await isInSiteTrip((cur as { warehouse_id?: string | null } | null)?.warehouse_id, (cur as { shipto_party?: string | null } | null)?.shipto_party))
    // Biển số bắt buộc, TRỪ nội bộ parent↔kho phụ và chuyến đã duyệt bỏ qua CỔNG (giao lẻ NV nhận không xe)
    if (!license_plate?.trim() && !gateWaived && !isInternal)
      return fail(res, 'Biển số xe là bắt buộc', 400)
    const whFlags = (cur as { warehouse?: { require_weigh_on_start?: boolean; require_gate_on_start?: boolean } | null } | null)?.warehouse
    let weighTicketId: string | null = null
    if (!isInternal) {
      if (whFlags?.require_gate_on_start === true && !gateWaived) {
        const gErr = await gateRegError(gate_registration_id, (cur as { warehouse_id?: string | null } | null)?.warehouse_id, license_plate)
        if (gErr) return fail(res, 422, 'GATE_REQUIRED', gErr)
      }
      if (whFlags?.require_weigh_on_start === true && !weighWaived) {
        // Chuyến không biển số (đã duyệt cổng — giao lẻ) vẫn phải được duyệt CÂN riêng nếu kho bật rule 2
        if (!license_plate?.trim())
          return fail(res, 422, 'WEIGH_REQUIRED', 'Chuyến không có biển số nhưng kho yêu cầu CÂN XE — cần người có quyền duyệt "Bỏ qua cân" trên chuyến (giao lẻ/xe máy/nhân viên nhận không cân được).')
        const gate = await checkWeighGate((cur as { warehouse_id?: string | null } | null)?.warehouse_id, license_plate, req.params.id, gate_registration_id)
        if (!gate.ok) return fail(res, 422, 'WEIGH_REQUIRED', gate.message)
        weighTicketId = gate.ticketId
      }
    }

    // XE NÂNG CHUYỂN — kho HƯỚNG DẪN bắt buộc chọn ít nhất một người (user chốt 10/09 vòng 6):
    // bảng "Cần đưa ra" lọc việc theo danh sách này, không có ai thì kế hoạch sinh ra mà không ai
    // nhận. Kho Thủ công giữ nguyên: tuỳ chọn như hôm nay. "Xuất luôn" không đi qua đây.
    // Đứng TRƯỚC khối cửa (15/12, OUT-19): gán cửa là một lượt GHI — bị từ chối vì thiếu lái xe mà đã giữ cửa thì xe khác thấy
    // cửa đầy suốt 2 phút giữ chỗ.
    const startWhId = (cur as { warehouse_id?: string | null } | null)?.warehouse_id ?? null
    const startDrivers = await validForkliftIds(forklift_driver_ids, forklift_driver_id, startWhId)
    if ('error' in startDrivers) return fail(res, 400, startDrivers.code, startDrivers.error)
    const startWorkMode = await workModeOfGdo(startWhId, (cur as { warehouse?: Record<string, unknown> | null } | null)?.warehouse ?? null, (cur as { warehouse_type?: string | null } | null)?.warehouse_type ?? null)
    if (startWorkMode === 'GUIDED' && !startDrivers.ids.length)
      return fail(res, 422, 'FORKLIFT_REQUIRED', 'Kho này chạy chế độ Hướng dẫn — chọn ít nhất một người lái xe nâng chuyển để giao việc lấy hàng.')

    // RULE 3 — CỬA XUẤT (Directed Work đợt 1a, user chốt 09/09): kho CÓ cửa xuất trên Sơ đồ kho ⇒ chuyến phải
    // ghi đậu cửa nào; cửa có số xe tối đa, đầy thì xe sau chờ xe trước Hoàn thành. Kho chưa vẽ cửa = hành vi cũ,
    // không cờ riêng (ai vẽ cửa đầu tiên cho kho là tự bật luật — đúng ý "kho có cửa thì mới bắt").
    // Cặp nội bộ (Ba Vì → Chế biến) MIỄN: hàng đi xe nâng trong khuôn viên, không lên xe tải ở cửa.
    // Đếm suất theo XE (cùng biển không tốn suất) — nằm trong RPC gdo_assign_dock (khoá dòng cửa).
    let dockId: string | null = null
    if (!isInternal) {
      const docks = await docksStatusOf(startWhId)
      // CỬA PHỤC VỤ LOẠI KHO NÀO (10/09): kho thật đang phân cửa bằng TÊN ("Cửa FG01", "Cửa sca") —
      // nay khai được. Khớp GIAO ≥ 1 với loại hàng chuyến chở (chuyến chở lẫn `FG01+PM01` vào được
      // cửa khai một trong hai); cửa để trống = phục vụ mọi loại.
      const tripCats = (cur as { warehouse_type?: string | null } | null)?.warehouse_type ?? null
      const outDocks = docks.filter(d => d.kind === 'DOCK_OUT')
      const fitDocks = outDocks.filter(d => servesCategory(d, tripCats))
      if (outDocks.length) {
        if (!dock_location_id) return fail(res, 422, 'DOCK_REQUIRED', `Kho này có ${outDocks.length} cửa xuất trên Sơ đồ kho — chọn cửa xe đang đậu. ${dockFreeHint(fitDocks.length ? fitDocks : outDocks)}`)
        const picked = outDocks.find(d => d.id === dock_location_id)
        if (picked && !servesCategory(picked, tripCats))
          return fail(res, 422, 'DOCK_CATEGORY_MISMATCH', `${picked.name} chỉ nhận ${(picked.serve_categories ?? []).join(', ')} — chuyến này chở ${tripCats ?? 'loại khác'}. ${dockFreeHint(fitDocks)}`)
        const r = await assignDock(req.params.id, dock_location_id, normalizePlate(license_plate) ?? null, req.user?.name ?? null)
        if (!r.ok) return fail(res, r.status, r.code, r.message + (r.code === 'DOCK_FULL' ? ` ${dockFreeHint(fitDocks.length ? fitDocks : outDocks)}` : ''))
        dockId = dock_location_id
      }
    }

    // CAS trên started_at: 2 người bấm Bắt đầu đồng thời → chỉ 1 người thắng, người sau 409
    // (không thì người sau đè biển số/phiếu cổng và có thể gắn 2 phiếu cân vào cùng chuyến)
    const { data: startedRows, error } = await supabase.from('GroupDeliveryOrder')
      .update({
        started_at: now(),
        license_plate: normalizePlate(license_plate),
        container_number:       container_number       ?? null,
        exporter_name:          exporter_name          ?? null,
        loader_name:            loader_name            ?? null,
        // Ghi CẢ HAI dạng: `forklift_driver_ids` là nguồn mới (nhiều người, lọc bảng việc), 2 cột cũ
        // giữ đồng bộ để bundle PWA cũ + báo cáo cũ đọc được (id = người đầu, names = tên nối).
        forklift_driver_ids:    startDrivers.ids.length ? startDrivers.ids : null,
        forklift_driver_id:     startDrivers.ids[0]     ?? forklift_driver_id ?? null,
        forklift_driver_names:  startDrivers.names      ?? forklift_driver_names ?? null,
        gate_registration_id:   gate_registration_id   ?? null,
        // Ghi lại cửa TRONG cùng câu CAS: hai người cùng bấm, RPC của cả hai đều có thể đã chạy — người
        // thắng CAS mới là người quyết định cửa của chuyến (người thua không để lại cửa của mình trên dòng).
        ...(dockId ? { dock_location_id: dockId, dock_assigned_at: now() } : {}),
        ...(autoAssign ? { assigned_at: now(), assigned_by: req.user?.name ?? null } : {}),
        status:     'IN_PROGRESS',
        updated_at: now(),
      })
      .eq('id', req.params.id).is('started_at', null).select('id')
    if (error || !startedRows || startedRows.length === 0) {
      // Thua CAS (người khác đã Bắt đầu) hoặc lỗi ghi → NHẢ suất cửa vừa giữ ở RPC (dòng PENDING gán cửa <2 phút
      // đang được tính là chiếm suất — 20260910b). Chỉ nhả khi chuyến vẫn chưa started (của người thắng thì giữ).
      if (dockId) await supabase.from('GroupDeliveryOrder').update({ dock_location_id: null, dock_assigned_at: null }).eq('id', req.params.id).is('started_at', null)
      if (error) return fail(res, error)
      return fail(res, 'Chuyến vừa được người khác Bắt đầu — tải lại trang để xem trạng thái mới', 409)
    }
    await linkWeighTicket(weighTicketId, req.params.id)   // gắn phiếu cân ↔ chuyến (đối chiếu KL)
    // KẾ HOẠCH LẤY HÀNG (Directed Work 1c) — chạy SAU khi đã thắng CAS, và KHÔNG BAO GIỜ làm Bắt đầu
    // hỏng: lập kế hoạch lỗi thì chuyến vẫn xuất như chế độ Thủ công, chỉ kèm cảnh báo trên màn hình.
    // Không fire-and-forget (`void fn()`) — serverless đóng băng lambda ngay sau response.
    const plan = startWorkMode === 'GUIDED' ? await planGdoTasks(req.params.id, req.user?.name ?? null) : null
    const result = await fetchGDOFull(req.params.id)
    // BÁO NGƯỜI ĐƯỢC GIAO XE NÂNG (12/09): trước đó tài xế chỉ biết có việc nếu tự mở trang — chuông
    // (feed Cá nhân + push theo cài đặt "Được giao việc") là đường duy nhất tới người đang ngồi trên xe.
    // Không báo cho chính người bấm Bắt đầu; url mang id chuyến để mỗi chuyến là một thông báo riêng.
    await notifyForkliftDrivers(startDrivers.ids, req.user?.sub ?? null, req.user?.name ?? null,
      result as { group_code?: string | null; license_plate?: string | null; warehouse_id?: string | null } | null, req.params.id)
    if (plan && (plan.warning || plan.unset_items > 0)) {
      return ok(res, {
        ...(result as Record<string, unknown>),
        plan_warning: plan.warning,
        plan_unset_items: plan.unset_items,
        plan_created: plan.created,
      })
    }
    return ok(res, result)
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

/** Chuông cho lái xe nâng vừa được gắn vào chuyến (Bắt đầu / Sửa thông tin xe). Không bao giờ throw. */
async function notifyForkliftDrivers(
  ids: string[], selfId: string | null, actor: string | null,
  gdo: { group_code?: string | null; license_plate?: string | null; warehouse_id?: string | null } | null, gdoId: string,
) {
  const targets = ids.filter(id => id && id !== selfId)
  if (!targets.length) return
  const code = gdo?.group_code ?? gdoId
  await notifyEmployees(targets, 'ASSIGN', 'assign', {
    title: `Chuyến ${code}${gdo?.license_plate ? ` · ${gdo.license_plate}` : ''}`,
    body: `${actor ?? 'Thủ kho'} giao bạn làm xe nâng chuyển cho chuyến này — mở Việc cần làm để xem thứ tự lấy hàng`,
    // mang KHO (08/10): người có nhiều kho mở chuông khi đang chọn kho khác thì bảng không có chuyến này
    url: `/wms/directed?tab=MOVE&trip=${gdoId}${gdo?.warehouse_id ? `&wh=${gdo.warehouse_id}` : ''}`,
    tag: `directed-${gdoId}`,
  })
}

// ─── Duyệt bỏ qua TỪNG RULE — 2 tình huống, 2 action, 2 quyền riêng (user chốt 01/08:
// "có khi đăng ký cổng nhưng không cân hoặc ngược lại"). Người duyệt có thể KHÁC người bấm
// Bắt đầu: duyệt trước trên chuyến → công nhân start bình thường. Duyệt rule nào thoát rule đó.

/** Bốn cửa duyệt / huỷ duyệt bỏ qua: chuyến đã đóng thì vết duyệt là chứng từ, không ghi đè / xoá (Gemini kiểm lại 16/12, R2-07).
 *  Trả true khi được ghi; false = đã gửi lỗi. */
async function waiveAllowed(req: Request, res: Response): Promise<boolean> {
  if (!(await guardGdoScope(req, res, req.params.gdoId))) return false
  const { data, error } = await supabase.from('GroupDeliveryOrder').select('status').eq('id', req.params.gdoId).maybeSingle()
  if (error) { fail(res, error); return false }
  if (!data) { fail(res, 'Không tìm thấy chuyến', 404); return false }
  const closedErr = closedTripError(data.status)
  if (closedErr) { fail(res, 409, 'TRIP_CLOSED', closedErr); return false }
  return true
}

// POST /outbound/:gdoId/weigh-waive  { reason? } — CHỈ rule CÂN (outbound.weigh_waive)
export async function waiveWeighGDO(req: Request, res: Response) {
  try {
    const { reason } = req.body as { reason?: string }
    if (!(await waiveAllowed(req, res))) return
    const { data, error } = await supabase.from('GroupDeliveryOrder')
      .update({
        weigh_waived_at: now(), weigh_waived_by: req.user?.name ?? null,
        weigh_waive_reason: String(reason ?? '').trim() || null, updated_at: now(),
      })
      .eq('id', req.params.gdoId).select('id').maybeSingle()
    if (error) return fail(res, error)
    if (!data) return fail(res, 'Không tìm thấy chuyến', 404)
    return ok(res, await fetchGDOFull(req.params.gdoId))
  } catch (e) { return fail(res, String(e)) }
}

// POST /outbound/:gdoId/gate-waive  { reason? } — CHỈ rule ĐĂNG KÝ CỔNG (outbound.gate_waive).
// Duyệt cổng ⇒ biển số thành tùy chọn (giao lẻ/xe máy/nhân viên nhận không có xe đăng ký).
export async function waiveGateGDO(req: Request, res: Response) {
  try {
    const { reason } = req.body as { reason?: string }
    if (!(await waiveAllowed(req, res))) return
    const { data, error } = await supabase.from('GroupDeliveryOrder')
      .update({
        gate_waived_at: now(), gate_waived_by: req.user?.name ?? null,
        gate_waive_reason: String(reason ?? '').trim() || null, updated_at: now(),
      })
      .eq('id', req.params.gdoId).select('id').maybeSingle()
    if (error) return fail(res, error)
    if (!data) return fail(res, 'Không tìm thấy chuyến', 404)
    return ok(res, await fetchGDOFull(req.params.gdoId))
  } catch (e) { return fail(res, String(e)) }
}

// DELETE /outbound/:gdoId/gate-waive — hủy duyệt bỏ qua cổng
export async function unwaiveGateGDO(req: Request, res: Response) {
  try {
    if (!(await waiveAllowed(req, res))) return
    const { data, error } = await supabase.from('GroupDeliveryOrder')
      .update({ gate_waived_at: null, gate_waived_by: null, gate_waive_reason: null, updated_at: now() })
      .eq('id', req.params.gdoId).select('id').maybeSingle()
    if (error) return fail(res, error)
    if (!data) return fail(res, 'Không tìm thấy chuyến', 404)
    return ok(res, await fetchGDOFull(req.params.gdoId))
  } catch (e) { return fail(res, String(e)) }
}

// DELETE /outbound/:gdoId/weigh-waive — hủy duyệt (bấm nhầm; chuyến chưa bắt đầu mới có ý nghĩa)
export async function unwaiveWeighGDO(req: Request, res: Response) {
  try {
    if (!(await waiveAllowed(req, res))) return
    const { data, error } = await supabase.from('GroupDeliveryOrder')
      .update({ weigh_waived_at: null, weigh_waived_by: null, weigh_waive_reason: null, updated_at: now() })
      .eq('id', req.params.gdoId).select('id').maybeSingle()
    if (error) return fail(res, error)
    if (!data) return fail(res, 'Không tìm thấy chuyến', 404)
    return ok(res, await fetchGDOFull(req.params.gdoId))
  } catch (e) { return fail(res, String(e)) }
}

// ─── Update transport info (Sửa thông tin xe) ────────────────

export async function updateTransport(req: Request, res: Response) {
  try {
    const {
      license_plate, container_number, exporter_name,
      loader_name, forklift_driver_id, forklift_driver_names, forklift_driver_ids,
      gate_registration_id, allow_shared_gate, dock_location_id,
    } = req.body as {
      license_plate?: string; container_number?: string; exporter_name?: string
      loader_name?: string; forklift_driver_id?: string; forklift_driver_names?: string
      forklift_driver_ids?: string[]
      gate_registration_id?: string | null; allow_shared_gate?: boolean
      dock_location_id?: string | null
    }
    if (!(await guardGdoScope(req, res, req.params.id))) return
    if (dock_location_id != null && (typeof dock_location_id !== 'string' || dock_location_id.length > 100 || searchLooksLikeInjection(dock_location_id)))
      return fail(res, 400, 'BAD_ID', 'Mã cửa không hợp lệ')

    const { data: gdo } = await supabase.from('GroupDeliveryOrder')
      .select('status, started_at, warehouse_id, warehouse_type, shipto_party, group_code, license_plate, dock_location_id, dock_assigned_at, gate_waived_at, weigh_waived_at, forklift_driver_ids, warehouse:Warehouse(require_gate_on_start,require_weigh_on_start,work_mode,lower_from_level)')
      .eq('id', req.params.id).maybeSingle()
    if (!gdo) return fail(res, 'Không tìm thấy chuyến', 404)
    if (!gdo.started_at) return fail(res, 'Chuyến chưa được bắt đầu', 400)
    if (gdo.status === 'COMPLETED' || gdo.status === 'CANCELLED')
      return fail(res, 409, 'TRIP_CLOSED', gdo.status === 'COMPLETED' ? 'Chuyến đã HOÀN THÀNH — bấm "Bỏ hoàn thành" trước khi sửa thông tin xe.' : 'Chuyến đã HUỶ — không sửa được thông tin xe.')
    const utGateWaived  = !!(gdo as { gate_waived_at?: string | null }).gate_waived_at
    const utWeighWaived = !!(gdo as { weigh_waived_at?: string | null }).weigh_waived_at
    // Biển số bắt buộc TRỪ chuyến đã duyệt bỏ qua cổng (giao lẻ/xe máy/NV nhận không có xe) —
    // và chuyến TRONG KHUÔN VIÊN (kho cha ↔ kho phụ · xuất tiêu hao, 15/12 OUT-18) —
    // mirror startGDO, không thì chuyến giao lẻ không sửa được người xuất/bốc xếp (400 oan)
    const utInSite = !license_plate?.trim() && (await isInSiteTrip(gdo.warehouse_id, gdo.shipto_party))
    if (!license_plate?.trim() && !utGateWaived && !utInSite) return fail(res, 'Biển số xe là bắt buộc', 400)

    // Khóa cứng 1 chuyến = 1 phiếu (như startGDO): chuyến đã gắn GDO khác → chặn, trừ khi xác nhận đặc biệt
    if (gate_registration_id && !allow_shared_gate) {
      const { data: taken } = await supabase.from('GroupDeliveryOrder')
        .select('id, group_code')
        .eq('gate_registration_id', gate_registration_id)
        .neq('id', req.params.id)
        .limit(1)
      if (taken && taken.length > 0) {
        return fail(res, `Chuyến này đã gắn phiếu ${taken[0].group_code ?? ''} — tích "Trường hợp đặc biệt" nếu xe bốc thêm đơn cùng chuyến`, 409)
      }
    }

    // SỬA XE cũng phải chấp hành 2 rule như Bắt đầu (bug 01/08: start bằng xe hợp lệ rồi
    // "Sửa thông tin xe" đổi sang biển bất kỳ = lách rule; phiếu cân cũ vẫn gắn → đối chiếu KL sai xe)
    const utFlags = (gdo as { warehouse?: { require_gate_on_start?: boolean; require_weigh_on_start?: boolean } | null }).warehouse
    if (utFlags?.require_gate_on_start === true && !utGateWaived && !utInSite) {
      const gErr = await gateRegError(gate_registration_id, (gdo as { warehouse_id?: string | null }).warehouse_id, license_plate)
      if (gErr) return fail(res, 422, 'GATE_REQUIRED', gErr)
    }
    const utNewPlate = normalizePlate(license_plate)
    const utPlateChanged = utNewPlate !== normalizePlate((gdo as { license_plate?: string | null }).license_plate)
    let utTicketId: string | null = null
    if (utFlags?.require_weigh_on_start === true && !utWeighWaived && utPlateChanged && utNewPlate) {
      const gate = await checkWeighGate((gdo as { warehouse_id?: string | null }).warehouse_id, license_plate, req.params.id, gate_registration_id)
      if (!gate.ok) return fail(res, 422, 'WEIGH_REQUIRED', gate.message)
      utTicketId = gate.ticketId
    }

    // XE NÂNG CHUYỂN — thêm/bớt sau khi đã Bắt đầu (user chốt 10/09 "có thể bổ sung khi cần").
    // Kho HƯỚNG DẪN: không cho về RỖNG khi chuyến còn việc treo — bảng "Cần đưa ra" lọc theo danh
    // sách này, rỗng là việc còn đó mà không ai thấy.
    const utGdoRow = gdo as unknown as { warehouse_id: string | null; warehouse_type: string | null; forklift_driver_ids: string[] | null; warehouse: Record<string, unknown> | null }
    const utDrivers = forklift_driver_ids !== undefined || forklift_driver_id !== undefined
      ? await validForkliftIds(forklift_driver_ids, forklift_driver_id, utGdoRow.warehouse_id)
      : { ids: utGdoRow.forklift_driver_ids ?? [], names: null as string | null }
    if ('error' in utDrivers) return fail(res, 400, utDrivers.code, utDrivers.error)
    if (forklift_driver_ids !== undefined && !utDrivers.ids.length) {
      const utMode = await workModeOfGdo(utGdoRow.warehouse_id, utGdoRow.warehouse, utGdoRow.warehouse_type)
      if (utMode === 'GUIDED') {
        const { count: openTasks } = await supabase.from('wms_tasks')
          .select('id', { count: 'exact', head: true }).eq('gdo_id', req.params.id).eq('status', 'PENDING')
        if ((openTasks ?? 0) > 0)
          return fail(res, 422, 'FORKLIFT_REQUIRED', `Chuyến còn ${openTasks} việc lấy hàng chưa xong — phải giữ ít nhất một người lái xe nâng chuyển.`)
      }
    }

    // CỬA XUẤT đếm theo XE ⇒ đổi biển số cũng phải xếp lại chỗ ở cửa (15/12, OUT-18: hai chuyến ghép chung biển đứng một suất, đổi
    // biển một chuyến là cửa sức chứa 1 thành 2 xe). Đổi cửa và đổi biển đi CHUNG một lượt gọi này, kiểm xong hết mới ghi: bản cũ FE
    // gọi đổi cửa trước rồi mới lưu xe — lưu bị từ chối thì cửa đã đổi mất rồi.
    const utDock = dock_location_id || gdo.dock_location_id || null
    const utDockChanged = !!utDock && utDock !== gdo.dock_location_id
    if (utDock && (utDockChanged || (utPlateChanged && !utInSite))) {
      const r = await moveToDock(req.params.id, gdo, utDock, utNewPlate ?? null, req.user?.name ?? null)
      if (!r.ok) return fail(res, r.status, r.code, r.message)
    }

    const { error } = await supabase.from('GroupDeliveryOrder')
      .update({
        // cùng cửa thì giữ nguyên giờ vào cửa (RPC xếp chỗ ghi lại mốc giờ)
        ...(utDock && !utDockChanged ? { dock_assigned_at: gdo.dock_assigned_at } : {}),
        license_plate:         utNewPlate ?? null,
        container_number:      container_number?.trim()      || null,
        exporter_name:         exporter_name?.trim()         || null,
        loader_name:           loader_name?.trim()           || null,
        forklift_driver_ids:   utDrivers.ids.length ? utDrivers.ids : null,
        forklift_driver_id:    utDrivers.ids[0]   || forklift_driver_id            || null,
        forklift_driver_names: utDrivers.names    || forklift_driver_names?.trim() || null,
        gate_registration_id:  gate_registration_id          ?? null,
        updated_at: now(),
      })
      .eq('id', req.params.id)
    if (error) return fail(res, error)
    // Người MỚI được thêm vào danh sách xe nâng chuyển → chuông (người đã có từ trước không báo lại)
    {
      const oldIds = new Set(utGdoRow.forklift_driver_ids ?? [])
      await notifyForkliftDrivers(utDrivers.ids.filter(id => !oldIds.has(id)), req.user?.sub ?? null, req.user?.name ?? null,
        { group_code: (gdo as { group_code?: string | null }).group_code ?? null, license_plate: utNewPlate ?? null, warehouse_id: utGdoRow.warehouse_id }, req.params.id)
    }
    if (utPlateChanged) {
      // Biển đổi → phiếu cân auto của biển CŨ không còn thuộc chuyến này (match tay giữ nguyên)
      await supabase.from('WeighTicket')
        .update({ gdo_id: null, matched_at: null, matched_by: null, updated_at: now() })
        .eq('gdo_id', req.params.id).eq('matched_by', 'auto-start')
        .neq('license_plate_norm', utNewPlate ?? '')
      await linkWeighTicket(utTicketId, req.params.id)
    }
    // Cửa đổi ⇒ đường đi đổi ⇒ thứ tự việc tính lại từ cửa mới (cùng changeDockGDO)
    if (utDockChanged) await planGdoTasks(req.params.id, req.user?.name ?? null)
    return ok(res, await fetchGDOFull(req.params.id))
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Unstart GDO (Gỡ bắt đầu) ────────────────────────────────

export async function unstartGDO(req: Request, res: Response) {
  try {
    if (!(await guardGdoScope(req, res, req.params.id))) return
    const { data: gdo } = await supabase.from('GroupDeliveryOrder')
      .select('status, started_at, warehouse:Warehouse(inventory_mode)').eq('id', req.params.id).single()
    // 10/12 (rà Gemini OUT-04): chuyến đã hoàn thành / đã huỷ không gỡ bắt đầu được (bản cũ lật về PENDING, xoá biển số + cửa
    // trong khi tồn đã trừ — đường vòng qua quyền Bỏ hoàn thành).
    { const closedErr = closedTripError((gdo as { status?: string | null } | null)?.status); if (closedErr) return fail(res, 409, 'TRIP_CLOSED', closedErr) }
    if (!gdo?.started_at) return fail(res, 'Đơn chưa được bắt đầu', 400)
    const gdoMode = (gdo as unknown as { warehouse?: { inventory_mode?: string | null } | null }).warehouse?.inventory_mode

    // Kiểm tra chưa có QR nào được quét (bỏ qua POSM/Pallet Loscam và nhặt lẻ chưa confirm).
    // Kho NONE: không theo dõi tồn → không bao giờ quét QR pallet; entry (nếu có — dữ liệu "Xuất luôn" cũ)
    // chỉ là ghi tay, KHÔNG được chặn gỡ bắt đầu (trước đây kho NONE kẹt "Cần xóa hết QR" vô lý).
    const { data: doList } = await supabase.from('OutboundDelivery')
      .select('id').eq('gdo_id', req.params.id)
    const doIds = (doList ?? []).map((d: any) => d.id)
    if (doIds.length && gdoMode !== 'NONE') {
      // Cắt lô 300 + phân trang (OUT-24, 15/12)
      const items = await fetchAllByIdChunks(doIds, c => supabase.from('OutboundItem')
        .select('id, material_type, material_code_raw, material_id, cartons_scanned, material:Material!material_id(no_qr_tracking)').in('do_id', c).order('id'))
      markItemsNoQrIfQty(items as unknown as Parameters<typeof markItemsNoQrIfQty>[0], gdoMode)  // kho QTY → mọi item no-QR, không có QR để chặn gỡ bắt đầu
      // Chỉ kiểm tra item có thể scan thực sự (bỏ POSM, Pallet Loscam, 810000)
      const blockableIds = (items ?? [])
        .filter((i: any) => !isExcludedFromCount(i))
        .map((i: any) => i.id as string)
      if (blockableIds.length) {
        // Chỉ đếm scan entries thực sự (không phải nhặt lẻ chưa confirm) — từng lô 300 id, gặp một dòng là đủ
        let count = 0
        for (let i = 0; i < blockableIds.length && !count; i += 300) {
          const { count: n, error: cErr } = await supabase.from('OutboundScanEntry')
            .select('id', { count: 'exact', head: true })
            .in('item_id', blockableIds.slice(i, i + 300))
            .or('is_loose_picking.eq.false,is_loose_picking.is.null,loose_confirmed.eq.true')
          if (cErr) return fail(res, cErr)
          count = n ?? 0
        }
        if (count > 0)
          return fail(res, 'Cần xóa hết QR đã quét trước khi gỡ bắt đầu', 400)
      }
      // Hàng KHÔNG TEM (và mọi mã ở kho theo số lượng) trừ tồn qua số ghi tay — không có dòng quét nên phép trên không thấy.
      // Số ghi tay còn > 0 (ngoài phần nhặt lẻ chưa xác nhận) thì gỡ bắt đầu sẽ để tồn đã trừ mồ côi (10/12, OUT-04).
      const noQr = ((items ?? []) as { id: string; material_code_raw: string | null; cartons_scanned: number | null }[])
        .filter(i => isExcludedFromCount(i) && Number(i.cartons_scanned ?? 0) > 0)
      if (noQr.length) {
        const unconf = await looseUnconfirmedByItem(noQr.map(i => i.id))
        const manual = noQr.filter(i => Number(i.cartons_scanned ?? 0) - (unconf.get(i.id) ?? 0) > 0)
        if (manual.length)
          return fail(res, 409, 'MANUAL_QTY_LEFT', `Cần ghi số tay về 0 trước khi gỡ bắt đầu — còn ${manual.length} mã đã ghi số (vd ${manual[0].material_code_raw ?? '?'}).`)
      }
    }

    const t = now()
    const { error } = await supabase.from('GroupDeliveryOrder')
      .update({
        started_at: null, license_plate: null, container_number: null,
        exporter_name: null, loader_name: null,
        forklift_driver_id: null, forklift_driver_names: null, forklift_driver_ids: null,
        gate_registration_id: null,   // trả phiếu cổng — không thì chuyến đã gỡ vẫn "chiếm" phiếu (409 oan chuyến khác)
        dock_location_id: null, dock_assigned_at: null,   // nhả cửa (suất cửa tính theo status, nhưng dòng PENDING không nên còn trỏ cửa)
        status: 'PENDING', updated_at: t,
      })
      .eq('id', req.params.id)
    if (error) return fail(res, error)
    // Kế hoạch lấy hàng của chuyến hết hiệu lực — không thì 3 bảng còn chỉ người đi lấy hàng cho
    // một chuyến đã quay về trạng thái chờ.
    await cancelGdoTasks(req.params.id, 'UNSTART', req.user?.name ?? null)
    // Gỡ phiếu cân đã gắn TỰ ĐỘNG lúc Bắt đầu (bug 01/08: phiếu kẹt với chuyến đã gỡ → xe bị chặn
    // OAN 422 khi start chuyến khác). Match TAY (người trạm cân chủ động gắn) giữ nguyên.
    await supabase.from('WeighTicket')
      .update({ gdo_id: null, matched_at: null, matched_by: null, updated_at: t })
      .eq('gdo_id', req.params.id).eq('matched_by', 'auto-start')
    return ok(res, await fetchGDOFull(req.params.id))
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Uncomplete GDO (Bỏ hoàn thành) ──────────────────────────

/** Mã phiếu nhập hàng trả về CÒN HIỆU LỰC (chưa huỷ) của chuyến — `inbound_return` → `ProductionImport.return_id`. */
async function liveReturnImportCodes(gdoId: string): Promise<string[]> {
  const ids = (await fetchAllRowsParallel(() => supabase.from('inbound_return').select('id').eq('gdo_id', gdoId).order('id')) as { id: string }[]).map(r => r.id)
  if (!ids.length) return []
  const imps = (await fetchAllByIdChunks(ids, c => supabase.from('ProductionImport')
    .select('id, import_code').in('return_id', c).neq('status', 'CANCELLED').order('id'))) as { import_code: string | null }[]
  return [...new Set(imps.map(i => i.import_code ?? ''))].filter(Boolean)
}
export async function uncompleteGDO(req: Request, res: Response) {
  try {
    if (!(await guardGdoScope(req, res, req.params.id))) return
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: gdo } = await supabase.from('GroupDeliveryOrder')
      .select('status, transfer_status, dock_location_id, license_plate').eq('id', req.params.id).single()
    if (gdo?.status !== 'COMPLETED') return fail(res, 'Đơn chưa hoàn thành', 400)

    // Hàng của chuyến đã (đang) nhập trả ⇒ mở lại rồi xoá lượt quét là hoàn tồn LẦN HAI cho cùng số hàng (OUT-09)
    const returnImports = await liveReturnImportCodes(req.params.id)
    if (returnImports.length)
      return fail(res, 409, 'RETURN_OPEN', `Chuyến đã có phiếu nhập hàng trả về (${returnImports.slice(0, 5).join(', ')}${returnImports.length > 5 ? '…' : ''}) — hủy phiếu trả trước khi bỏ hoàn thành`)

    const ts = gdo.transfer_status as string | null

    if (ts === 'DELIVERED')
      return fail(res, 400, 'TRANSFER_DELIVERED', 'Kho NPP đã hoàn thành nhận hàng — không thể bỏ hoàn thành')

    if (ts === 'RECEIVING') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: openImports } = await supabase.from('ProductionImport')
        .select('import_code').eq('from_gdo_id', req.params.id).neq('status', 'CANCELLED')
      const codes = (openImports ?? []).map((r: { import_code: string }) => r.import_code).join(', ')
      return fail(res, 400, 'INBOUND_OPEN', `Kho NPP đã tạo phiếu nhập (${codes}) — hủy phiếu trước khi bỏ hoàn thành`)
    }

    // Phương án A (user chốt 09/07): GIỮ lệnh chuyển kho + booking khi gỡ (tracking không đứt).
    // Hoàn thành lại → maybeAutoCreateTransferOrder nhánh SYNC đồng bộ số liệu vào chính lệnh cũ.
    // transfer_status giữ IN_TRANSIT để kho nhận thấy lệnh (nhưng BỊ CHẶN nhận khi gdo.status != COMPLETED).
    let keepTransfer = false
    if (ts === 'IN_TRANSIT') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: tmsOrders } = await supabase.from('TmsOrder')
        .select('id').eq('transfer_gdo_id', req.params.id).limit(1)
      keepTransfer = ((tmsOrders ?? []) as { id: string }[]).length > 0
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await supabase.from('GroupDeliveryOrder')
      .update({ status: 'IN_PROGRESS', completed_at: null, scan_completed_at: null, transfer_status: keepTransfer ? 'IN_TRANSIT' : null, updated_at: now() })
      .eq('id', req.params.id)
    if (error) return fail(res, error)

    // Cửa đã NHẢ lúc hoàn thành, xe khác có thể đã vào ⇒ giữ cửa cũ phải đi qua cùng cửa kiểm sức chứa với lúc Bắt đầu;
    // hết chỗ thì chuyến mở lại KHÔNG giữ cửa, người ở kho chọn cửa khác (OUT-09).
    const dockId = (gdo.dock_location_id as string | null) ?? null
    if (dockId) {
      const kept = await assignDock(req.params.id, dockId, (gdo.license_plate as string | null) ?? null, req.user?.name ?? null)
      if (!kept.ok) {
        const { error: dErr } = await supabase.from('GroupDeliveryOrder')
          .update({ dock_location_id: null, dock_assigned_at: null, updated_at: now() }).eq('id', req.params.id)
        if (dErr) return fail(res, dErr)
      }
    }
    return ok(res, await fetchGDOFull(req.params.id))
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Kho đích của một ship-to (form Tạo / Sửa đơn xuất) ──
// 26/11 (C137): form từng tra qua danh mục Khách hàng (`customers.view`) để biết ship-to trỏ kho nào ⇒ vai không có quyền
// đó (Phó phòng QA ở kho chế biến) tra ra rỗng, form không nhận ra chuyển nội bộ về kho cha và đòi ĐVVT / Loại xe / biển số,
// trong khi máy chủ (`isInSiteTrip`) vẫn miễn. Cửa này chỉ cần quyền xem Xuất kho và trả CÙNG nguồn với máy chủ
// (`destInfoOfShipto` = khách trỏ kho). Chỉ lộ mã / tên kho — vốn đọc mở ở /masterdata/warehouses.
export async function getShiptoDest(req: Request, res: Response) {
  try {
    const d = (await destInfoOfShipto(String(req.query.shipto ?? ''))).dest
    return ok(res, { dest: d ? { id: d.id, code: d.code, name: d.name } : null })
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return failAny(res, e) }
}

// ─── Get warehouse employees (for forklift driver dropdown) ──

export async function getWarehouseEmployees(req: Request, res: Response) {
  try {
    const { warehouse_id } = req.query as Record<string, string>
    // PHẠM VI KHO: `warehouse_id` là tham số do người gọi tự đặt, không phải phạm vi của họ. Bản cũ
    // lọc thẳng theo tham số đó ⇒ tài khoản chỉ được giao Kho Ba Vì đổi id trên đường dẫn là đọc
    // được HỌ TÊN, MÃ NV, CHỨC DANH của nhân sự kho khác (đo 06/09, gói QA 52 phép [81]). Route này
    // nuôi cả ô "Giao lệnh fill cho ai" lẫn ô chọn lái xe nâng bên Xuất kho.
    const myWhs = scopeWhIds(req)                       // null = không giới hạn (superadmin/toàn quốc)
    if (myWhs && warehouse_id && !myWhs.includes(warehouse_id))
      return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    // Phân trang đủ (cap ~1000/response — nhân sự có thể >1000)
    type EmpRow = { id: string; name: string; employee_code: string; job_title_id: string | null; warehouse_scope: string | null }
    const EMP_COLS = 'id, name, employee_code, job_title_id, warehouse_scope'
    const base = await fetchAllRowsParallel(() => {
      let q = supabase.from('Employee').select(EMP_COLS).eq('is_active', true).order('name').order('id')
      if (warehouse_id) q = q.eq('warehouse_id', warehouse_id)
      else if (myWhs) q = myWhs.length ? q.in('warehouse_id', myWhs) : q.eq('id', '__none__')
      return q
    }) as EmpRow[]
    // LÁI XE NÂNG của kho = người LÀM ĐƯỢC ở kho (`employeesWorkingAt`, cùng luật với cửa ghi), kể cả người có kho gốc khác.
    // Chức danh khác giữ như cũ (theo kho gốc) — kéo mọi người toàn quốc vào ô "Người xuất" chỉ làm danh sách dài vô ích.
    const drvJtIds = warehouse_id
      ? (await fetchAllRowsParallel(() => supabase.from('JobTitle').select('id').eq('is_forklift_driver', true).order('id')) as { id: string }[]).map(j => j.id)
      : []
    const drivers = warehouse_id && drvJtIds.length
      ? await fetchAllByIdChunks(drvJtIds, c => supabase.from('Employee').select(EMP_COLS).eq('is_active', true).in('job_title_id', c).order('name').order('id')) as EmpRow[] : []
    const canDrive = warehouse_id ? await employeesWorkingAt(drivers, warehouse_id) : new Set<string>()
    const seen = new Set(base.map(e => e.id))
    const emps = [...base, ...drivers.filter(d => canDrive.has(d.id) && !seen.has(d.id))]
      .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'vi'))
    // Kèm tên chức danh (hiển thị) + CỜ lái xe nâng (để FE lọc ô chọn). FE từng lọc bằng cách so tên
    // chứa "lái xe nâng" — đổi tên chức danh trong danh mục là ô chọn rỗng mà không lỗi nào nổ; cờ
    // `is_forklift_driver` nay là nguồn DUY NHẤT, dùng chung với cửa gác `validForkliftIds`.
    const jtIds = [...new Set(emps.map(e => e.job_title_id).filter(Boolean))] as string[]
    const { data: jts } = jtIds.length
      ? await db.from('JobTitle').select('id, name, is_forklift_driver').in('id', jtIds)
      : { data: [] as { id: string; name: string; is_forklift_driver: boolean }[] }
    const jtMap = new Map((jts ?? []).map(j => [j.id, j]))
    const result = emps.map(e => {
      const jt = e.job_title_id ? jtMap.get(e.job_title_id) : undefined
      return {
        id: e.id, name: e.name, employee_code: e.employee_code,
        job_title: jt?.name ?? null,
        is_forklift_driver: jt?.is_forklift_driver === true && (!warehouse_id || canDrive.has(e.id)),
      }
    })
    return ok(res, result)
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Merge upload for PAUSED GDO ─────────────────────────────

// Gộp các dòng CÙNG MÃ HÀNG trong 1 NPP (file SAP tách theo DO): cộng dồn số lượng.
// YÊU CẦU GIAO gộp theo mức NGHIÊM NHẤT, KHÔNG nuốt của dòng khác (bug cũ first-non-empty làm giao sai lô):
//   %Date → MAX (hạn cao nhất) · Batch + HEADER TEXT → nối DISTINCT (' | '). Field xe (loại/CS) → đầu tiên.
// (Xung đột batch-cụ-thể khác nhau trên cùng mã = nợ Đợt 2 với od_refs — hiện data batch rỗng, nối để không mất.)
function mergeNppRows(rows: Record<string, any>[]): Record<string, any>[] {
  const byMat = new Map<string, Record<string, any>>()
  const joinDistinct = (a: unknown, b: unknown): string =>
    [...new Set([String(a ?? '').trim(), String(b ?? '').trim()].filter(Boolean))].join(' | ')
  for (const row of rows) {
    const code = String(row['Material'] ?? '').trim()
    const cur = byMat.get(code)
    // clone __od_refs sang mảng MỚI để lần gộp sau không mutate mảng của dòng gốc (share-ref)
    if (!cur) { byMat.set(code, { ...row, __od_refs: [...(Array.isArray(row['__od_refs']) ? row['__od_refs'] : [])] }); continue }
    cur['__od_refs'] = [...(cur['__od_refs'] ?? []), ...(Array.isArray(row['__od_refs']) ? row['__od_refs'] : [])]
    for (const f of ['Thùng', 'Hộp', 'Tải', 'Nhặt lẻ']) cur[f] = parseDecimal(cur[f]) + parseDecimal(row[f])
    cur['Pallet'] = parseDecimal(cur['Pallet']) + parseDecimal(row['Pallet'])   // phẩy = thập phân đã nằm trong parseDecimal
    const pd = Math.max(parseDecimal(cur['%Date_Yêu cầu']), parseDecimal(row['%Date_Yêu cầu']))
    cur['%Date_Yêu cầu'] = pd > 0 ? pd : (String(cur['%Date_Yêu cầu'] ?? '').trim() || row['%Date_Yêu cầu'])
    cur['Batch_Yêu cầu'] = joinDistinct(cur['Batch_Yêu cầu'], row['Batch_Yêu cầu'])
    cur['HEADER TEXT']   = joinDistinct(cur['HEADER TEXT'], row['HEADER TEXT'])
    for (const f of ['Material_type', 'Loại xuất', 'CS phụ trách'])
      if (!String(cur[f] ?? '').trim()) cur[f] = row[f]
  }
  return [...byMat.values()]
}

// Khớp theo NPP + mã hàng (chuẩn nghiệp vụ 04/07) — DO chỉ là tham khảo.
// Giả định sau script gộp: mỗi GDO có đúng 1 DO / NPP (legacy nhiều DO cùng NPP → DO đầu là canonical, item được re-point).
async function mergePausedGDO(
  gdoId: string,
  group_code: string,
  delivery_date: string,
  planned_date: string,
  warehouse_id: string | null,
  dvvt: string | null,
  warehouse_type: string | null,
  byNpp: Map<string, Record<string, any>[]>,
  matMap: Map<string, { id: string } & MatPalletUnits>,
  autoLoosePallet = false,   // true (KHVC/SAP): loose theo policy nhặt lẻ của (kho, loại) — mặc định phần thùng lẻ < 1 pallet
  loosePol: LooseResolver,   // policy 2 tầng (24/08) — OFF ép 0 cả cột "Nhặt lẻ" ghi tay
  // %Date theo Khách hàng/Kênh (11/09) — CHỈ áp cho dòng MỚI thêm vào chuyến tạm dừng; dòng cũ giữ
  // nguyên quy tắc đang có (merge là thêm hàng, không phải cơ hội để viết lại quyết định cũ).
  dateCtx?: { ctx: PolicyCtx; shipto: string | null; actor: string | null; out: AutoApplied[]; vehicleModelId?: string | null },
): Promise<{ group_code: string; id?: string; merged?: boolean; skipped?: boolean; reason?: string }> {
  const t = now()

  const { data: existingDOs } = await supabase.from('OutboundDelivery')
    .select('id, delivery_code, distributor_name').eq('gdo_id', gdoId)

  const existingDoIds = (existingDOs ?? []).map((d: any) => d.id as string)
  // Chunk 300 (chuyến nhiều NPP → nhiều DO): `.in()` quá ~300 id là vỡ URL PostgREST
  const existingItems = existingDoIds.length
    ? await fetchAllByIdChunks(existingDoIds, chunk => supabase.from('OutboundItem')
        .select('id, do_id, material_code_raw, cartons_scanned').in('do_id', chunk).order('id'))
    : []

  const nppOf = (d: any) => String(d.distributor_name ?? '').trim()
  const existingDOByNpp = new Map<string, any>()
  for (const d of (existingDOs ?? [])) if (!existingDOByNpp.has(nppOf(d))) existingDOByNpp.set(nppOf(d), d)
  const doIdToNpp = new Map<string, string>((existingDOs ?? []).map((d: any) => [d.id as string, nppOf(d)]))

  // item cũ theo (npp, mã hàng) — có scan ưu tiên giữ
  const existingItemByNppMat = new Map<string, any>()
  for (const i of (existingItems ?? [])) {
    const k = `${doIdToNpp.get(i.do_id) ?? ''}::${i.material_code_raw ?? ''}`
    const cur = existingItemByNppMat.get(k)
    if (!cur || Number(i.cartons_scanned) > Number(cur.cartons_scanned)) existingItemByNppMat.set(k, i)
  }

  // File mới: gộp dòng cùng mã trong NPP rồi build set npp::mã
  const mergedByNpp = new Map<string, Record<string, any>[]>()
  const newFileItemKeys = new Set<string>()
  for (const [npp, rows] of byNpp) {
    const merged = mergeNppRows(rows)
    mergedByNpp.set(npp, merged)
    for (const row of merged) newFileItemKeys.add(`${npp}::${String(row['Material'] ?? '').trim()}`)
  }
  const newNpps = new Set([...byNpp.keys()])

  // PHẦN KHO ĐÃ LÀM phải còn chỗ trong kế hoạch mới (`mergeKeepIssues` — cùng hàm với cửa Lưu của bàn ghép xe, 23/10): đã quét + đang giữ
  // nhặt lẻ chưa xác nhận, khớp NPP + mã, số mới ≥ số đã làm. Trước 23/10 chỉ đếm đã quét — chuyến tạm dừng đang giữ nhặt lẻ bị derive bỏ qua
  // từ trước (looseHeldGcs), nay bàn ghép xe gửi được tới đây nên phần nhặt lẻ cũng phải giữ.
  const looseBy = await heldWorkByItem((existingItems ?? []).map((i: any) => i.id as string))
  const keepIssues = mergeKeepIssues(
    (existingItems ?? []).map((i: any) => ({ npp: doIdToNpp.get(i.do_id) ?? '', material: String(i.material_code_raw ?? ''), done: Number(i.cartons_scanned) + (looseBy.get(i.id) ?? 0) })),
    [...mergedByNpp].flatMap(([npp, rows]) => rows.map(row => { const mc = String(row['Material'] ?? '').trim(); return { npp, material: mc, qty: uploadRowQtyBase(row, matMap.get(mc) ?? null) } })),
  )
  if (keepIssues.length) {
    return { group_code, skipped: true, reason: `Kế hoạch mới ít hơn phần kho đã làm: ${keepIssueText(keepIssues, c => matMap.get(c))}` }
  }

  // Cleanup: xóa item cũ không còn trong file (đều chưa làm — đã chặn ở trên). Đọc lại phần đã làm NGAY trước khi xoá: kho có thể vừa quét /
  // nhặt lẻ dòng đó sau lượt kiểm (khoảng hở nhỏ nhưng xoá dòng đang giữ hàng là mất dấu hàng thật).
  const staleItemIds = (existingItems ?? [])
    .filter((i: any) => !newFileItemKeys.has(`${doIdToNpp.get(i.do_id) ?? ''}::${i.material_code_raw ?? ''}`))
    .map((i: any) => i.id as string)
  if (staleItemIds.length) {
    const touched = await touchedItemIds(staleItemIds)
    if (touched.length) return { group_code, skipped: true, reason: `Kho vừa quét / nhặt lẻ ${touched.length} dòng hàng mà kế hoạch mới bỏ — chưa áp, Lưu lại sau khi đối chiếu` }
    await deleteByIdsChunked('OutboundItem', staleItemIds)
  }

  // Update GDO header — preserve workflow fields (started_at, assigned_at, status, license_plate, etc.)
  await supabase.from('GroupDeliveryOrder')
    .update({ delivery_date, planned_date, warehouse_id, dvvt, warehouse_type, ...(dateCtx && 'vehicleModelId' in dateCtx ? { vehicle_model_id: dateCtx.vehicleModelId ?? null } : {}), updated_at: t })
    .eq('id', gdoId)

  // Upsert DO (1/NPP) + items — item cũ được re-point về DO canonical (do_id trong fields)
  for (const [npp, mergedRows] of mergedByNpp) {
    const deliveryRefs = [...new Set((byNpp.get(npp) ?? []).map(r => String(r['Delivery'] ?? '').trim()).filter(Boolean))].join(', ') || null
    const existingDO = existingDOByNpp.get(npp)
    let doId: string

    const stopSeq = stopSeqOf(byNpp.get(npp) ?? [])
    // 08/10 — khách của CHÍNH đơn này (xe nhiều khách); file không mang cột ⇒ khách của xe
    const doShipto = shiptoOfRows(byNpp.get(npp) ?? []) ?? normShipto(dateCtx?.shipto ?? null)
    if (existingDO) {
      doId = existingDO.id as string
      await supabase.from('OutboundDelivery').update({ distributor_name: npp || null, delivery_code: deliveryRefs, stop_seq: stopSeq, ship_to_code: doShipto, updated_at: t }).eq('id', doId)
    } else {
      doId = randomUUID()
      await supabase.from('OutboundDelivery').insert({
        id: doId, gdo_id: gdoId, delivery_code: deliveryRefs, distributor_name: npp || null, status: 'PENDING', stop_seq: stopSeq, ship_to_code: doShipto, updated_at: t,
      })
    }

    for (const row of mergedRows) {
      const mat_code      = String(row['Material'] ?? '').trim()
      const material_type = String(row['Material_type'] ?? '').trim() || null
      const mu            = matMap.get(mat_code) ?? null
      const newCartons    = uploadRowQtyBase(row, mu)
      const fields = {
        do_id:             doId,
        material_id:       mu?.id ?? null,
        material_code_raw: mat_code,
        cartons_ordered:   newCartons,
        boxes_display:     parseDecimal(row['Hộp']),
        weight:            parseDecimal(row['Tải']),
        loose_picking:     autoLoosePallet
          ? loosePalletRemainder(newCartons, mu, warehouse_id, loosePol.of(warehouse_id, mu?.category ?? null))
          // Kho OFF ép 0 cả số ghi tay (user chốt 24/08) — file cũ không lách được setting
          : (loosePol.of(warehouse_id, mu?.category ?? null).mode === 'OFF' ? 0 : parseDecimal(row['Nhặt lẻ'])),
        pallets_estimated: parseDecimal(row['Pallet']),
        material_type,
        export_type:    String(row['Loại xuất']     ?? '').trim() || null,
        header_text:    String(row['HEADER TEXT']   ?? '').trim() || null,
        batch_required: String(row['Batch_Yêu cầu'] ?? '').trim() || null,
        date_required:  parseDecimal(row['%Date_Yêu cầu']) || null,
        cs_responsible: String(row['CS phụ trách']  ?? '').trim() || null,
        od_refs:        Array.isArray(row['__od_refs']) ? row['__od_refs'] : [],   // recompute liên kết OD khi up lại (KHVC); file gộp trực tiếp → []
        updated_at: t,
      }

      const existing = existingItemByNppMat.get(`${npp}::${mat_code}`)
      if (existing) {
        const scanned   = Number(existing.cartons_scanned)
        const newStatus = scanned >= newCartons ? 'COMPLETED'
          : scanned > 0 ? 'IN_PROGRESS'
          : 'PENDING'
        await supabase.from('OutboundItem').update({ ...fields, status: newStatus }).eq('id', existing.id)
      } else {
        const itemId = randomUUID()
        const auto = dateCtx ? resolveDateRule(dateCtx.ctx, {
          warehouseId: warehouse_id, shipto: doShipto,
          headerText: fields.header_text, dateRequired: fields.date_required,
          category: mu?.category ?? null, shelfLifeDays: mu?.shelf_life_days ?? null,
          existing: null, actor: dateCtx.actor,
        }).rule : null
        if (auto && dateCtx) dateCtx.out.push({ id: itemId, warehouse_id, material_id: mu?.id ?? null, rule: auto })
        await supabase.from('OutboundItem').insert({
          id: itemId, ...fields,
          cartons_scanned: 0,
          status: 'PENDING',
          date_rule: auto,
        })
      }
    }
  }

  // Cleanup DO thừa SAU khi item đã re-point: NPP không còn trong file, hoặc DO dư cùng NPP (legacy)
  const staleDOIds = (existingDOs ?? [])
    .filter((d: any) => {
      const npp = nppOf(d)
      return !newNpps.has(npp) || existingDOByNpp.get(npp)?.id !== d.id
    })
    .map((d: any) => d.id as string)
  if (staleDOIds.length) {
    // GIỮ DO thừa còn item scanned>0 (dữ liệu đã xuất — mất là hỏng; legacy hiếm) — chỉ xóa DO RỖNG.
    const { data: staleItemsChk } = await supabase.from('OutboundItem')
      .select('do_id, cartons_scanned').in('do_id', staleDOIds)
    const doWithScanned = new Set(((staleItemsChk ?? []) as { do_id: string; cartons_scanned: number }[])
      .filter(i => Number(i.cartons_scanned) > 0).map(i => i.do_id))
    const safeToDelete = staleDOIds.filter(id => !doWithScanned.has(id))
    if (safeToDelete.length) {
      await releaseScansForDOs(safeToDelete)   // nhả tồn trước cascade (an toàn — DO rỗng thường no-op)
      await deleteByIdsChunked('OutboundDelivery', safeToDelete)
    }
  }

  // 24/10 (rà chuỗi điều vận): chuyến đã có VIỆC CẦN LÀM (kho chế độ Hướng dẫn) — kế hoạch vừa gộp đổi dòng hàng: dòng MỚI chưa có việc, dòng
  // bị giảm số còn việc cũ quá cỡ, và lúc Tiếp tục chuyến không lập lại. Sắp lại ngay: bỏ việc CHƯA AI ĐỤNG rồi lập theo dòng hàng hiện tại
  // (giữ việc đã hạ / đã chuyển — `replanGdoTasks`). Không có việc nào (chế độ Thủ công) thì thôi.
  {
    const { count } = await supabase.from('wms_tasks').select('id', { count: 'exact', head: true }).eq('gdo_id', gdoId)
    if (count) await replanGdoTasks(gdoId, dateCtx?.actor ?? 'Kế hoạch đổi', 'PLAN_CHANGED')
  }

  return { group_code, id: gdoId, merged: true }
}

// ─── Upload Excel ─────────────────────────────────────────────

export async function uploadExcel(req: Request, res: Response) {
  try {
    if (!req.file) return fail(res, 'Không có file upload', 400)
    const { warehouse_id } = req.body as { warehouse_id?: string }

    const wb = readWorkbookSafe(req.file.buffer)
    if (!wb) return fail(res, BAD_EXCEL_MSG, 400)
    const ws = wb.Sheets[wb.SheetNames[0]]
    // Ô GỘP: file KH xuất gộp ô "Số xe" cho nhiều DO của cùng một xe — không trải thì mọi DO trừ
    // dòng đầu mất Số xe và bị vòng gom dưới đây bỏ ÂM THẦM (xem `expandMergedCells`).
    expandMergedCells(ws)
    const rows = XLSX.utils.sheet_to_json<Record<string, any>>(ws, { defval: '' })

    if (!rows.length) return fail(res, 'File Excel trống hoặc không đúng định dạng', 400)

    // Group rows by Số xe
    const byVehicle = new Map<string, Record<string, any>[]>()
    for (const row of rows) {
      const code = String(row['Số xe'] ?? row['So xe'] ?? '').trim()
      if (!code) continue
      const list = byVehicle.get(code) ?? []
      list.push(row)
      byVehicle.set(code, list)
    }
    if (!byVehicle.size) return fail(res, 'Không tìm thấy cột "Số xe" hoặc dữ liệu trống', 400)

    return await processVehicleGroups(req, res, byVehicle, warehouse_id)
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── CHUYẾN BẤT ĐỘNG: chờ dữ liệu SAP / kế hoạch đã bỏ (user chốt 03/08) ───────
// Hai tình huống, cùng một hệ quả (chuyến hiện nhưng không thao tác được), khác lý do:
//   awaiting_sap  = còn DO chưa có dữ liệu VL06O  → chờ kho up VL06O (hoặc API SAP) là tự sống
//   plan_dropped  = Kế hoạch xuất không còn dòng nào cho Số xe này → chờ kế hoạch có lại
// KHÔNG xóa chuyến trong cả hai (user: "chỉ có thể xem được info của nó — từ đó xem được lịch sử").
type PrevGdoState = { id: string; status: string; awaiting: boolean; dropped: boolean }

// Dọn dòng hàng của chuyến vừa chuyển sang CHỜ dữ liệu. An toàn tuyệt đối: có BẤT KỲ thùng nào
// đã quét thì KHÔNG đụng (giữ dữ liệu vận hành + ghi sổ để người xử), và nhả tồn giữ chỗ trước khi xóa.
async function clearItemsForAwaiting(gdoId: string, gc: string, actor: string, events: OutboundEventInput[]): Promise<void> {
  const { data: dvs } = await supabase.from('OutboundDelivery').select('id').eq('gdo_id', gdoId)
  const doIds = ((dvs ?? []) as { id: string }[]).map(d => d.id)
  if (!doIds.length) return
  const its = await fetchAllByIdChunks(doIds, c => supabase.from('OutboundItem')
    .select('id, cartons_scanned').in('do_id', c).order('id')) as { id: string; cartons_scanned: number }[]
  if (!its.length) return
  if (its.some(i => Number(i.cartons_scanned) > 0)) {
    events.push({ group_code: gc, gdo_id: gdoId, event_type: 'AWAITING_KEEP_SCANNED', source: 'SAP', actor,
      detail: 'Chuyến quay lại chờ dữ liệu SAP nhưng ĐÃ CÓ HÀNG QUÉT — giữ nguyên dòng hàng, cần người đối chiếu' })
    return
  }
  await releaseScansForDOs(doIds)   // nhả tồn nhặt lẻ đã giữ chỗ (nếu có) trước khi xóa
  for (let i = 0; i < doIds.length; i += 300) {
    const c = doIds.slice(i, i + 300)
    await supabase.from('OutboundItem').delete().in('do_id', c)
    await supabase.from('OutboundDelivery').delete().in('id', c)
  }
}

async function applyAwaitingState(
  req: Request,
  awaitingByGc: Map<string, AwaitingGroup>,
  processedGcs: string[],
  prev: Map<string, PrevGdoState>,
): Promise<{ awaiting: number; shells: number; cleared: number; reopened: number }> {
  const out = { awaiting: 0, shells: 0, cleared: 0, reopened: 0 }
  const gcs = [...new Set([...processedGcs, ...awaitingByGc.keys()])]
  if (!gcs.length) return out
  const t = now()
  const actor = actorOf(req)
  const events: OutboundEventInput[] = []

  // Chuyến HIỆN TẠI (sau khi derive đã ghi xong) — id có thể MỚI so với prev (nhánh xóa+tạo lại)
  const cur = await fetchAllByIdChunks(gcs, chunk => supabase.from('GroupDeliveryOrder')
    .select('id, group_code, status, awaiting_sap, awaiting_dos, plan_dropped').in('group_code', chunk).order('id')) as
    { id: string; group_code: string; status: string; awaiting_sap: boolean; awaiting_dos: string[] | null; plan_dropped: boolean }[]
  const byGc = new Map(cur.map(g => [g.group_code, g]))

  // Kho theo mã (Số xe = Mãkho_X_ddmmyy_stt) — chỉ cho nhánh dựng chuyến vỏ
  const shellGcs = [...awaitingByGc.keys()].filter(gc => !byGc.has(gc))
  const whByCode = new Map<string, string>()
  if (shellGcs.length) {
    const codes = [...new Set(shellGcs.map(gc => gc.split('_')[0]).filter(Boolean))]
    const { data: whs } = await supabase.from('Warehouse').select('id, code').in('code', codes)
    for (const w of ((whs ?? []) as { id: string; code: string }[])) whByCode.set(w.code, w.id)
  }
  const resolveDvvt = shellGcs.length ? await buildDvvtResolver() : null

  // (1) Xe còn DO chờ dữ liệu
  for (const [gc, a] of awaitingByGc) {
    const g = byGc.get(gc)
    if (g) {
      // Chuyến đang chạy/đã xong thì KHÔNG tự khóa (replan đã đẩy "Cần xử lý" cho người quyết)
      if (g.status === 'IN_PROGRESS' || g.status === 'COMPLETED') continue
      const sameDos = JSON.stringify([...(g.awaiting_dos ?? [])].sort()) === JSON.stringify([...a.dos].sort())
      if (g.awaiting_sap && sameDos && !g.plan_dropped) { out.awaiting++; continue }
      // Chuyến ĐANG ĐỦ dữ liệu nay quay lại CHỜ (SAP bỏ dòng / điều vận thêm DO chưa có raw):
      // dọn dòng hàng cũ để chuyến chờ luôn là VỎ — nếu giữ, đó là kế hoạch CŨ đứng im, không bao
      // giờ được cập nhật cho tới khi dữ liệu về, mà nhìn trên màn lại như kế hoạch thật.
      // CHỈ dọn khi CHƯA quét gì (đã quét = dữ liệu vận hành, không tự xóa — giữ nguyên + ghi sổ).
      await clearItemsForAwaiting(g.id, gc, actor, events)
      await supabase.from('GroupDeliveryOrder')
        .update({ awaiting_sap: true, awaiting_dos: a.dos, plan_dropped: false, plan_dropped_at: null, updated_at: t })
        .eq('id', g.id)
      // Chuyến ĐANG NGỪNG mà kế hoạch có lại NHƯNG vẫn thiếu dữ liệu SAP: vẫn phải ghi vết "hết
      // ngừng" — nếu không, sổ chỉ có "NGỪNG HOẠT ĐỘNG" rồi im, người đọc không biết kế hoạch đã
      // quay lại lúc nào (nhánh (2) bên dưới bỏ qua xe còn chờ nên không ghi hộ được).
      if (prev.get(gc)?.dropped) {
        events.push({ group_code: gc, gdo_id: g.id, event_type: 'PLAN_VEHICLE_REOPENED', source: 'PLAN', actor,
          detail: 'Kế hoạch xuất có lại dòng cho Số xe này — chuyến hết NGỪNG HOẠT ĐỘNG (vẫn chờ dữ liệu SAP)' })
        out.reopened++
      }
      if (!prev.get(gc)?.awaiting)
        events.push({ group_code: gc, gdo_id: g.id, event_type: 'AWAITING_SET', source: 'PLAN', actor,
          new_value: a.dos.join(', '), detail: `Chuyến chờ dữ liệu SAP — thiếu DO: ${a.dos.join(', ')}` })
      out.awaiting++
      continue
    }
    // Chưa có chuyến nào → dựng CHUYẾN VỎ (chưa có dòng hàng vì dòng hàng nằm ở VL06O)
    // Định dạng Số xe phải kiểm Y HỆT derive thường: nếu không, Số xe sai định dạng sẽ đẻ ra chuyến vỏ
    // KHÔNG BAO GIỜ derive được (dữ liệu về vẫn 400) — chuyến ma nằm lại trên màn (bắt được khi dựng QA 13).
    if (validateGroupCode(gc)) continue
    const whId = whByCode.get(gc.split('_')[0]) ?? null
    const delivery_date = parseExcelDate(a.plan.export_date)
    const planned_date = parsePlannedDate(gc)
    if (!whId || !delivery_date || !planned_date) continue      // kho/ngày không hợp lệ → derive thường đã báo lỗi
    if (!inScope(req, whId)) continue                            // không dựng chuyến cho kho ngoài phạm vi
    const gdoId = randomUUID()
    const { error } = await supabase.from('GroupDeliveryOrder').insert({
      id: gdoId, group_code: gc, planned_date, delivery_date, warehouse_id: whId,
      dvvt: a.plan.dvvt ? resolveDvvt!(a.plan.dvvt).name : null,
      warehouse_type: null,                 // chưa biết Loại kho (suy từ mã hàng — mà mã hàng nằm ở VL06O)
      origin: 'SAP', status: 'PENDING',
      awaiting_sap: true, awaiting_dos: a.dos,
      created_by: actor, updated_by: actor, updated_at: t,
    })
    if (error) { console.error('[applyAwaitingState] tạo chuyến vỏ:', error.message); continue }
    events.push({ group_code: gc, gdo_id: gdoId, event_type: 'AWAITING_SET', source: 'PLAN', actor,
      new_value: a.dos.join(', '),
      detail: `Tạo chuyến từ Kế hoạch xuất khi CHƯA có dữ liệu VL06O — chờ DO: ${a.dos.join(', ')}` })
    out.shells++; out.awaiting++
  }

  // (2) Xe đã đủ dữ liệu → gỡ cờ chờ. Chuyến CHỜ/NGỪNG được GIỮ NGUYÊN bản ghi (nhánh preserve)
  //     nên cờ vẫn còn true ở đây và phải gỡ thật; vết sổ vẫn ghi theo trạng thái TRƯỚC derive.
  for (const gc of processedGcs) {
    if (awaitingByGc.has(gc)) continue
    const g = byGc.get(gc)
    const was = prev.get(gc)
    if (g && (g.awaiting_sap || g.plan_dropped)) {
      await supabase.from('GroupDeliveryOrder')
        .update({ awaiting_sap: false, awaiting_dos: null, plan_dropped: false, plan_dropped_at: null, updated_at: t })
        .eq('id', g.id)
      // 17/10: bàn xác nhận lại cùng Số xe ⇒ việc "Điều vận rút xe" tự đóng — chuyến sống lại với hàng đã quét, kho quét tiếp
      if (g.plan_dropped) await supabase.from('reconcile_tasks')
        .update({ status: 'RESOLVED', resolution: 'Kế hoạch có lại Số xe — chuyến hoạt động trở lại, hàng đã quét giữ nguyên', resolved_by: actor, resolved_at: t, updated_at: t })
        .eq('gdo_id', g.id).eq('change_type', 'PLAN_PULLED').eq('status', 'OPEN')
    }
    if (was?.awaiting) {
      events.push({ group_code: gc, gdo_id: g?.id ?? null, event_type: 'AWAITING_CLEARED', source: 'SAP', actor,
        detail: 'Đã có dữ liệu VL06O cho mọi DO — chuyến hoạt động trở lại' })
      out.cleared++
    }
    if (was?.dropped) {
      events.push({ group_code: gc, gdo_id: g?.id ?? null, event_type: 'PLAN_VEHICLE_REOPENED', source: 'PLAN', actor,
        detail: 'Kế hoạch xuất có lại dòng cho Số xe này — chuyến hoạt động trở lại' })
      out.reopened++
    }
  }

  await logOutboundEvents(events)
  return out
}

// Xử lý CHUNG cho mọi nguồn upload kế hoạch xuất — nhận map (Số xe → các dòng theo row-shape file gộp):
//  - uploadExcel : file gộp 1 sheet (Số xe + mọi cột trong 1 hàng)
//  - uploadKhvc  : join VL06O(raw) + KHVC → reshape về CÙNG row-shape rồi gọi hàm này
// Tách ra để TÁI DÙNG nguyên vẹn logic re-upload (ghi đè PENDING / giữ đã-gán / merge PAUSED / bỏ ĐANG XUẤT).
async function processVehicleGroups(
  req: Request, res: Response,
  byVehicle: Map<string, Record<string, any>[]>,
  warehouse_id: string | undefined,
  extraResult?: Record<string, unknown>,
  autoLoosePallet = false,   // true (KHVC/SAP): nhặt lẻ = thùng lẻ < 1 pallet, auto theo cartons_per_pallet
  preflightExtra?: PreflightExtra[],   // số liệu rủi ro riêng của luồng (KHVC: DO thiếu, chuyến đã có…)
  awaitingByGc?: Map<string, AwaitingGroup>,   // xe còn DO chưa có VL06O → chuyến CHỜ (không chặn file nữa)
  beforeWrite?: () => Promise<void>,           // ghi tầng raw CHỈ khi đã qua validate (kiểm trước khi ghi)
  planFp?: Map<string, string>,                // vân tay kế hoạch lúc BẮT ĐẦU dội (chống đua — xem planFingerprints)
  healDepth = 0,                               // chặn đệ quy khi tự dội lại
  // 23/10 — Số xe mà kho ĐÃ LÀM (đã quét / giữ nhặt lẻ) do Lưu của bàn ghép xe gửi xuống (đã kiểm `keepIssuesForGroups`): đi đường GỘP giữ
  // hàng (`mergePausedGDO`) kể cả chuyến chưa bắt đầu, không xoá-tạo-lại; đang giữ nhặt lẻ cũng gộp (phần nhặt lẻ nằm trong phép kiểm giữ hàng)
  keepWork?: Set<string>,
): Promise<Response> {
    // NGUỒN chuyến (user chốt 02/08): KHVC (autoLoosePallet=true) = 'SAP' → khóa sửa phần kế hoạch
    // trên đơn, mọi đổi đi qua VL06O/Kế hoạch xuất; upload kiểu cũ = 'EXCEL' → sửa như cũ (kho không SAP).
    // Re-upload cũng ĐÓNG DẤU LẠI: chuyến LEGACY được up lại qua KHVC sẽ thành SAP (và ngược lại không xảy ra
    // vì 2 luồng upload khác file — cùng group_code up kiểu khác là chủ đích của user).
    const gdoOrigin = autoLoosePallet ? 'SAP' : 'EXCEL'
    // Pre-load warehouses, materials, warehouse types, and existing GDOs in parallel
    // Gồm CẢ xe đang chờ dữ liệu (không có dòng hàng nào) — cần trạng thái TRƯỚC derive để ghi sổ
    // "đã kích hoạt trở lại"; các map phân loại bên dưới chỉ tra theo xe CÓ dòng nên không ảnh hưởng.
    const allGroupCodes = [...new Set([...byVehicle.keys(), ...(awaitingByGc?.keys() ?? [])])]
    const [warehousesRes, whTypesRes, vehicleTypesRes, existingGdos, allMaterials] = await Promise.all([
      supabase.from('Warehouse').select('id, code, name, parent_warehouse_id').eq('is_active', true),
      // LookupValue KHÔNG có cột is_active — lọc theo nó làm query lỗi → validWhTypes rỗng → chặn oan mọi file
      supabase.from('LookupValue').select('value').eq('type', 'warehouse_type'),
      supabase.from('VehicleType').select('code, name').eq('is_active', true),
      // Chunk + phân trang: file nhiều nghìn Số xe → .in() 1 phát vừa vượt URL vừa bị cap-1000
      // (GDO thứ 1001+ bị coi là "mới" → tạo trùng)
      fetchAllByIdChunks(allGroupCodes, chunk => supabase.from('GroupDeliveryOrder')
        .select('id, group_code, status, assigned_at, assigned_by, shipto_party, awaiting_sap, plan_dropped')
        .in('group_code', chunk).order('id')),
      // PHÂN TRANG: >1000 mã → nếu không phân trang bị cap 1000 → mã ngoài 1000 bị báo oan "chưa có trong hệ thống"
      fetchAllRowsParallel(() => supabase.from('Material').select('id, material_code, base_unit, entry_unit, units_per_carton, cartons_per_pallet, warehouse_pallet_overrides, is_non_stock, category, shelf_life_days')) as Promise<({ id: string; material_code: string; is_non_stock?: boolean } & MatPalletUnits)[]>,
    ])
    // Policy nhặt lẻ 2 tầng — file trải nhiều kho nên nạp MỌI kho 1 lượt (2 câu, không per-group)
    const uploadLoosePol = await looseConfigOf(null)

    const warehouseByKey = new Map<string, string>()
    const warehouseById = new Map<string, { id: string; parent_warehouse_id: string | null }>()
    for (const w of (warehousesRes.data ?? []) as { id: string; code: string; name: string; parent_warehouse_id: string | null }[]) {
      warehouseByKey.set(w.code.trim().toLowerCase(), w.id)
      warehouseByKey.set(w.name.trim().toLowerCase(), w.id)
      warehouseById.set(w.id, w)
    }
    const matMap = new Map<string, { id: string; is_non_stock?: boolean } & MatPalletUnits>(
      allMaterials.map(m => [String(m.material_code).trim(), m])
    )
    // Mã PHI HÀNG HÓA (chiết khấu/dịch vụ) — LOẠI khỏi chuyến (không sinh dòng cần quét); vẫn giữ ở raw erp_outbound_orders.
    const isNonStock = (code: string) => matMap.get(String(code).trim())?.is_non_stock === true
    const validWhTypes = new Set<string>(
      (whTypesRes.data ?? []).map((t: any) => String(t.value).trim())
    )
    // Resolver Loại xuất theo danh mục Loại xe TMS: khớp tên HOẶC mã, bỏ dấu + hoa/thường (như FE)
    const normVt = (s: string) => s.normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase().trim()
    const vtByKey = new Map<string, string>()   // key chuẩn hoá → TÊN chính tắc
    for (const v of ((vehicleTypesRes.data ?? []) as { code: string | null; name: string }[])) {
      const nm = String(v.name).trim()
      vtByKey.set(normVt(nm), nm)
      if (v.code) vtByKey.set(normVt(String(v.code)), nm)
    }
    const resolveVehicleType = (raw: string): string | null => vtByKey.get(normVt(raw)) ?? null

    // Classify existing GDOs
    // pendingSimpleMap   : PENDING, no assignment → delete+recreate GDO
    // pendingPreserveMap : PENDING, has assignment → keep GDO row, replace DOs/Items
    // pausedGDOMap       : PAUSED → merge (strict validation)
    // blockedMap         : IN_PROGRESS / COMPLETED → skip
    const pendingSimpleMap   = new Map<string, string>()
    const pendingPreserveMap = new Map<string, string>() // group_code → id
    // Giữ nguyên bản ghi vì NHIỀU lý do (phân công / đang chờ SAP / đang ngừng) — riêng ô đếm
    // "giữ phân công đã gán" ở bản kiểm trước chỉ được tính xe THẬT SỰ có phân công.
    const assignedGcs = new Set<string>()
    const pausedGDOMap       = new Map<string, string>()
    const blockedMap         = new Map<string, string>() // group_code → status
    // Ship-to đã gán tay trên đơn PENDING — mang theo khi upload đè (xóa+tạo lại), không để mất âm thầm
    const shiptoByGroupCode  = new Map<string, string>()

    // 24/10 (rà chuỗi điều vận): chuyến chưa bắt đầu mà ĐÃ có phiếu cân khớp tay — xoá + tạo lại (id mới) để phiếu cân trỏ vào chuyến không
    // còn (gdo_id không có khoá ngoại), tụt khỏi chuỗi tình trạng xe và khớp lại thì bị chặn 409 ⇒ giữ nguyên bản ghi như chuyến đã phân công
    const pendingIds = (existingGdos ?? []).filter(g => g.status === 'PENDING').map(g => g.id as string)
    const weighedGdo = new Set(pendingIds.length
      ? ((await fetchAllByIdChunks(pendingIds, c => supabase.from('WeighTicket').select('gdo_id').in('gdo_id', c).order('gdo_id'))) as { gdo_id: string | null }[]).map(w => w.gdo_id).filter((x): x is string => !!x)
      : [])
    // Trạng thái TRƯỚC derive (derive có thể xóa+tạo lại chuyến PENDING → mất dấu vết cũ)
    const prevGdoState = new Map<string, PrevGdoState>()
    for (const g of (existingGdos ?? [])) {
      prevGdoState.set(g.group_code as string, {
        id: g.id as string, status: g.status as string,
        awaiting: g.awaiting_sap === true, dropped: g.plan_dropped === true,
      })
      if (g.shipto_party) shiptoByGroupCode.set(g.group_code as string, g.shipto_party as string)
      if (g.status === 'PENDING' && keepWork?.has(g.group_code as string)) {
        pausedGDOMap.set(g.group_code as string, g.id)   // kho đã làm trên chuyến chưa bắt đầu (nhặt lẻ) ⇒ gộp giữ hàng, không xoá-tạo-lại
      } else if (g.status === 'PENDING') {
        // GIỮ NGUYÊN bản ghi (không xóa+tạo lại) khi chuyến đã có "danh tính" người dùng đang cầm:
        //  · assigned_at   → giữ phân công
        //  · awaiting_sap  → người đang mở trang chuyến CHỜ; VL06O về mà đổi id thì trang họ 404
        //  · plan_dropped  → user chốt 03/08: "chuyến KHÔNG bị xóa… kế hoạch có lại thì hoạt động
        //                    trở lại VỚI LỊCH SỬ ĐƯỢC BỔ SUNG" — đổi id là mất chính cái lịch sử đó
        // (đo 03/08: id đổi ⇒ trang đang mở 404 + vết sổ trỏ vào bản ghi đã chết)
        if (g.assigned_at || g.awaiting_sap || g.plan_dropped || weighedGdo.has(g.id as string)) {
          pendingPreserveMap.set(g.group_code as string, g.id)
          if (g.assigned_at) assignedGcs.add(g.group_code as string)
        } else {
          pendingSimpleMap.set(g.group_code as string, g.id)
        }
      } else if (g.status === 'PAUSED') {
        pausedGDOMap.set(g.group_code as string, g.id)
      } else {
        blockedMap.set(g.group_code as string, g.status)
      }
    }

    // %DATE ĐÃ CHỐT TAY — MANG THEO khi derive ghi đè (cùng lớp với shipto ở trên; user hỏi 10/09
    // "dữ liệu bên ngoài thay đổi thì có ảnh hưởng gì không"). Đo thật 10/09: thủ kho chốt ≥60 % rồi
    // điều vận sửa MỘT ô ĐVVT trên Kế hoạch xuất ⇒ derive xóa+tạo lại dòng hàng ⇒ chốt biến mất
    // KHÔNG một lời báo, chuyến vào ca không sinh việc nào. Khớp theo (Số xe, NPP, mã hàng) — đổi mã
    // thì không mang theo (đúng: quy tắc đó chốt cho mã cũ).
    const keptItemRules = new Map<string, { date_rule: unknown; pinned_pallets: unknown }>()
    {
      const gcById = new Map<string, string>()
      for (const [gc, id] of pendingSimpleMap)   gcById.set(id, gc)
      for (const [gc, id] of pendingPreserveMap) gcById.set(id, gc)
      const rebuildIds = [...gcById.keys()]
      if (rebuildIds.length) {
        const dvs = await fetchAllByIdChunks(rebuildIds, c => supabase.from('OutboundDelivery')
          .select('id, gdo_id, distributor_name').in('gdo_id', c).order('id')) as { id: string; gdo_id: string; distributor_name: string | null }[]
        const doById = new Map(dvs.map(d => [d.id, d]))
        const its = dvs.length
          ? await fetchAllByIdChunks(dvs.map(d => d.id), c => supabase.from('OutboundItem')
              .select('do_id, material_code_raw, date_rule, pinned_pallets').in('do_id', c).order('do_id')) as
              { do_id: string; material_code_raw: string | null; date_rule: unknown; pinned_pallets: unknown }[]
          : []
        for (const i of its) {
          if (i.date_rule == null && i.pinned_pallets == null) continue
          const d = doById.get(i.do_id); if (!d) continue
          const gc = gcById.get(d.gdo_id); if (!gc) continue
          keptItemRules.set(`${gc}::${String(d.distributor_name ?? '').trim()}::${String(i.material_code_raw ?? '').trim()}`,
            { date_rule: i.date_rule ?? null, pinned_pallets: i.pinned_pallets ?? null })
        }
      }
    }

    // Chuyến PENDING/PAUSED đang GIỮ HÀNG NHẶT LẺ → KHÔNG ghi đè/merge (user chốt 05/08): ghi đè
    // là xóa-tạo-lại item nên tự nhả phần giữ TRÊN GIẤY, trong khi hàng VẬT LÝ đã rời pallet nằm ở
    // vị trí chờ — user phải gỡ trả hàng nhặt lẻ trên chuyến trước rồi mới sửa/dội kế hoạch.
    const looseHeldGcs = new Set<string>()
    {
      const openIds = (existingGdos ?? [])
        .filter(g => g.status === 'PENDING' || g.status === 'PAUSED')
        .map(g => g.id as string)
      const held = await looseHeldGdoIds(openIds)
      for (const g of (existingGdos ?? []))
        if (held.has(g.id as string)) looseHeldGcs.add(g.group_code as string)
    }

    // ── %DATE THEO KHÁCH HÀNG / KÊNH (user chốt 11/09) ──────────────────────────────────────
    // Quét TRƯỚC một lượt để nạp chính sách kho + khách + kênh trong 3 truy vấn; hỏi per-dòng là
    // 1.000 lượt trên pool 10 khe của PostgREST. Khách lạ được TẠO ngay tại đây (kênh TRỐNG ⇒ vẫn
    // KHÔNG được cấp %Date tự động) để danh mục tự nuôi, không ai phải nhớ đi khai.
    const shiptoSeen = new Map<string, string>()     // mã ship-to → tên NPP gặp đầu tiên
    const shiptosByGc = new Map<string, string[]>()  // Số xe → mọi ship-to của xe (kiểm luật kho phụ ở Phase 1)
    const whSeen = new Set<string>()
    for (const [gc, groupRows] of byVehicle) {
      const khoV = String(groupRows[0]['Kho xuất'] ?? groupRows[0]['Kho xuat'] ?? '').trim()
      const whId = khoV ? warehouseByKey.get(khoV.toLowerCase()) ?? null : (warehouse_id ?? null)
      if (whId) whSeen.add(whId)
      // 08/10 — MỌI ship-to của xe (xe nhiều khách): mức %Date của mỗi đơn theo khách của CHÍNH đơn đó, không theo khách đứng tên xe
      let anyCol = false
      for (const r of groupRows) {
        const code = normShipto(String(r['Shipto party'] ?? r['Shipto_party'] ?? '').trim() || null)
        if (!code) continue
        anyCol = true
        const own = shiptosByGc.get(gc) ?? []
        if (!own.includes(code)) shiptosByGc.set(gc, [...own, code])
        if (!shiptoSeen.has(code)) shiptoSeen.set(code, String(r['Tên NPP'] ?? '').trim() || code)
      }
      const fb = anyCol ? null : normShipto(shiptoByGroupCode.get(gc) ?? null)   // file không mang cột ⇒ ship-to đã gán tay của xe
      if (fb) shiptosByGc.set(gc, [fb])
      if (fb && !shiptoSeen.has(fb)) shiptoSeen.set(fb, String(groupRows[0]['Tên NPP'] ?? '').trim() || fb)
    }
    if (!isPreflight(req) && shiptoSeen.size) {
      const madeNew = await ensureCustomers([...shiptoSeen].map(([ship_to_code, name]) => ({ ship_to_code, name })), req.user?.name ?? null)
      // 28/09: ship-to mới trùng MÃ kho đang hoạt động ⇒ tự trỏ kho (cùng luật với cửa ZSD02)
      if (madeNew > 0) await linkCustomersByWarehouseCode([...shiptoSeen.keys()], req.user?.name ?? null)
    }
    const policyCtx = await loadPolicyCtx([...whSeen], [...shiptoSeen.keys()])
    const destByShipto = await destInfoForShiptos([...shiptoSeen.keys()])   // kho đích của mọi ship-to, một lượt
    const autoApplied: AutoApplied[] = []            // dòng máy vừa áp → soi tồn sau khi ghi xong

    // ── Phase 1: pre-validate ALL vehicles, block entire upload on any error ──

    const resolveDvvt = await buildDvvtResolver()
    const validationErrors: { group_code: string; errors: string[] }[] = []

    for (const [group_code, groupRows] of byVehicle) {
      const errs: string[] = []

      const fmtErr = validateGroupCode(group_code)
      if (fmtErr) errs.push(fmtErr)

      if (!parseExcelDate(groupRows[0]['Ngày xuất']))
        errs.push(`Ngày xuất không hợp lệ: "${groupRows[0]['Ngày xuất'] ?? ''}"`)
      // Ô ngày ở các dòng sau (chuyến lấy ngày dòng đầu) mà gõ sai cũng phải báo — không thì người nạp tưởng app đã đọc
      for (const p of new Set(groupRows.slice(1).map(r => dayCellProblem(r['Ngày xuất'])))) if (p) errs.push(`Ngày xuất ${p}`)

      const kho_xuat_v = String(groupRows[0]['Kho xuất'] ?? groupRows[0]['Kho xuat'] ?? '').trim()
      if (kho_xuat_v && !warehouseByKey.has(kho_xuat_v.toLowerCase()))
        errs.push(`Kho xuất "${kho_xuat_v}" không có trong hệ thống`)
      else if (!kho_xuat_v && !warehouse_id)
        errs.push('Thiếu cột Kho xuất')
      else {
        // Scope: chặn upload tạo chuyến cho kho ngoài phạm vi user
        const resolvedWh = kho_xuat_v ? warehouseByKey.get(kho_xuat_v.toLowerCase()) ?? null : (warehouse_id ?? null)
        if (!inScope(req, resolvedWh)) errs.push(`Kho xuất "${kho_xuat_v || ''}" ngoài phạm vi của bạn`)
        // Luật kho phụ — cùng hàm với form tạo / sửa chuyến (trước 17/12 cửa nhập Excel không kiểm). Chuyến sẽ bị bỏ qua (đang xuất,
        // đã hoàn thành, đang giữ hàng nhặt lẻ) không kiểm: không ghi gì lên nó nên không được chặn cả file vì nó.
        const skipped = blockedMap.has(group_code) || (looseHeldGcs.has(group_code) && !keepWork?.has(group_code))
        if (!skipped) {
          const source = resolvedWh ? warehouseById.get(resolvedWh) ?? null : null
          const orbit = (shiptosByGc.get(group_code) ?? []).map(code => {
            const e = orbitErrorOf(source, code, destByShipto.get(code)?.dest)
            return e ? `Ship-to ${code}: ${e}` : null
          })
          for (const e of orbit) if (e) errs.push(e)
        }
      }

      const loaiKhoVals = [...new Set(
        groupRows.map(r => String(r['Loại kho'] ?? r['Loai kho'] ?? '').trim()).filter(Boolean)
      )]
      const invalidWhTypes = loaiKhoVals.filter(v => !validWhTypes.has(v))
      if (loaiKhoVals.length === 0)
        errs.push('Thiếu cột Loại kho')
      else if (invalidWhTypes.length)
        errs.push(`Loại kho "${invalidWhTypes.join(', ')}" không có trong hệ thống`)
      // Scope Loại hàng: chặn upload tạo chuyến loại ngoài phạm vi user
      const outScopeTypes = loaiKhoVals.filter(v => !categoryAllowed(req, v))
      if (outScopeTypes.length) errs.push(`Loại kho "${outScopeTypes.join(', ')}" ngoài phạm vi của bạn`)

      const unknownMatsV = [...new Set(
        groupRows.filter(r => String(r['Material'] ?? '').trim()).map(r => String(r['Material']).trim())
      )].filter(c => !matMap.has(c))
      if (unknownMatsV.length) errs.push(`Mã hàng chưa có trong hệ thống: ${unknownMatsV.join(', ')}`)

      const dvvt_v = String(groupRows[0]['DVVT'] ?? groupRows[0]['Đơn vị'] ?? '').trim()
      if (dvvt_v && !resolveDvvt(dvvt_v).ok) errs.push(`ĐVVT "${dvvt_v}" không khớp danh mục (mã/alias/tên)`)

      if (groupRows.some(r => !String(r['Material'] ?? '').trim()))
        errs.push('Có dòng trống cột Material')

      // Loại xuất bắt buộc (Material_type KHÔNG bắt buộc — vd dòng Pallet Loscam để trống hợp lý)
      // Mã phi hàng hóa (chiết khấu/dịch vụ) LOẠI khỏi validate dòng (không bắt Loại xuất/số nguyên) — sẽ bỏ khỏi chuyến
      const dataRows = groupRows.filter(r => { const c = String(r['Material'] ?? '').trim(); return c && !isNonStock(c) })
      const missExport = dataRows.filter(r => !String(r['Loại xuất'] ?? '').trim()).length
      if (missExport) errs.push(`Thiếu Loại xuất ở ${missExport} dòng`)
      // Loại xuất PHẢI khớp danh mục Loại xe TMS (Material_type thì không khóa)
      const badExport = [...new Set(dataRows.map(r => String(r['Loại xuất'] ?? '').trim()).filter(Boolean))]
        .filter(v => !resolveVehicleType(v))
      if (badExport.length) errs.push(`Loại xuất "${badExport.join(', ')}" không khớp danh mục Loại xe TMS`)

      // BASE UNIT (luật user 19/07): mã có entry → Thùng/Hộp/Nhặt lẻ SỐ NGUYÊN — lỗi theo dòng kèm gợi ý quy đổi
      for (const r of dataRows) {
        const mc = String(r['Material']).trim()
        const bad = rowCellProblems(OUT_NUM_COLS.map(([col, kind]) => [col, kind, r[col]]))   // C209: "1,900" / chữ trong ô số, trước đây thành 1,9 hoặc 0
        if (bad.length) { errs.push(`Mã ${mc}: ${bad.join('; ')}`); continue }
        const qe = uploadRowQtyError(r, matMap.get(mc) ?? null)
        if (qe) errs.push(`Mã ${mc}: ${qe}`)
      }

      // Chuyến Đang xuất / Đã hoàn thành: KHÔNG chặn cả file (user chốt 04/07) — bỏ qua chuyến đó
      // ở Phase 2 + báo rõ trong kết quả; chỉ lỗi DỮ LIỆU thật mới chặn toàn file.

      if (errs.length) validationErrors.push({ group_code, errors: errs })
    }

    if (validationErrors.length > 0) {
      // KIỂM TRƯỚC: trả 200 + báo cáo chuẩn (dialog hiện bảng vấn đề) thay vì 400 — chưa ghi gì cả.
      if (isPreflight(req)) return ok(res, buildPreflight({
        unit: 'chuyến', total: byVehicle.size,
        errors: validationErrors.flatMap(v => v.errors.map(e => `Số xe ${v.group_code} — ${e}`)),
        extra: preflightExtra,
      }))
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_FAILED', message: `File có ${validationErrors.length} chuyến xe lỗi — không upload` },
        validation_errors: validationErrors,
      })
    }

    // Chuẩn hoá Loại xuất về TÊN chính tắc (vd "xe container" → "XE CONTAINER") — mọi giá trị đã validate khớp
    for (const [, groupRows] of byVehicle) {
      for (const r of groupRows) {
        const ev = String(r['Loại xuất'] ?? '').trim()
        if (ev) r['Loại xuất'] = resolveVehicleType(ev) ?? ev
      }
    }

    // ── Phase 2: build insert lists (all vehicles already validated) ──

    const created:  any[] = []
    let pausedMerges = 0          // chỉ dùng ở nhánh preflight (đếm chuyến TẠM DỪNG sẽ được merge)
    const gdoInserts:  any[] = []
    const doInserts:   any[] = []
    const itemInserts: any[] = []
    const toReplaceIds:   string[] = []
    const toPreserveIds:  string[] = []
    const preserveGDOUpdates: { id: string; fields: Record<string, unknown> }[] = []

    for (const [group_code, groupRows] of byVehicle) {
      // Chuyến Đang xuất / Đã hoàn thành → bỏ qua (không ghi đè), up các chuyến còn lại
      if (blockedMap.has(group_code)) {
        created.push({
          group_code, skipped: true,
          reason: blockedMap.get(group_code) === 'COMPLETED'
            ? 'Đã hoàn thành — bỏ qua, không ghi đè'
            : 'Đang xuất — bỏ qua, không ghi đè',
        })
        continue
      }
      if (looseHeldGcs.has(group_code) && !keepWork?.has(group_code)) {
        created.push({
          group_code, skipped: true,
          reason: 'Đang GIỮ HÀNG NHẶT LẺ ở vị trí chờ — gỡ trả hàng nhặt lẻ trên chuyến rồi mới sửa/ghi đè kế hoạch',
        })
        continue
      }

      const delivery_date = parseExcelDate(groupRows[0]['Ngày xuất'])!
      const planned_date  = parsePlannedDate(group_code)!

      const dvvt     = resolveDvvt(String(groupRows[0]['DVVT'] ?? groupRows[0]['Đơn vị'] ?? '')).name
      const kho_xuat = String(groupRows[0]['Kho xuất'] ?? groupRows[0]['Kho xuat'] ?? '').trim()
      const priority = String(groupRows[0]['Ưu tiên'] ?? groupRows[0]['Uu tien'] ?? '').trim() || null   // ĐỢT 3: ưu tiên chuyến (KHVC)
      const transport_note = String(groupRows[0]['Note'] ?? groupRows[0]['Ghi chú'] ?? '').trim() || null // ĐỢT 3: ghi chú điều vận (KHVC, cấp chuyến)
      // Dòng xe CON (23/09) — uuid đã validate ở cửa ghi khvc_lines (CRUD/upload); chỉ luồng KHVC có, luồng cũ để null
      const vehicle_model_id = String(groupRows[0]['Dòng xe con'] ?? '').trim() || null
      const loaiKhoSet = [...new Set(groupRows.map(r => String(r['Loại kho'] ?? r['Loai kho'] ?? '').trim()).filter(Boolean))]
      const loai_kho = loaiKhoSet.length ? loaiKhoSet.join('+') : null

      const resolved_warehouse_id = kho_xuat
        ? warehouseByKey.get(kho_xuat.toLowerCase())!
        : (warehouse_id ?? null)

      // Gom theo TÊN NPP (chuẩn nghiệp vụ chốt 04/07): NPP mới là chìa khóa tách dòng trong 1 chuyến;
      // DO/Delivery chỉ là THAM KHẢO từ SAP — lưu nối chuỗi vào delivery_code, không có vai trò khác.
      const byNpp = new Map<string, Record<string, any>[]>()
      for (const row of groupRows) {
        if (isNonStock(String(row['Material'] ?? '').trim())) continue   // bỏ mã phi hàng hóa khỏi chuyến (giữ ở raw)
        const npp = String(row['Tên NPP'] ?? '').trim()
        const list = byNpp.get(npp) ?? []
        list.push(row)
        byNpp.set(npp, list)
      }
      // Cả chuyến chỉ toàn mã phi hàng hóa → không tạo chuyến rỗng
      if (byNpp.size === 0) {
        created.push({ group_code, skipped: true, reason: 'Chỉ có mã phi hàng hóa (chiết khấu/dịch vụ) — không tạo chuyến' })
        continue
      }

      // Ship-to = giá trị GỐC từ cột "Shipto party" của file (verbatim) — KHÔNG suy từ Tên NPP,
      // KHÔNG chặn/lọc theo kho (SAP điền mã ship-to mọi khách hàng; lưu nguyên để hiển thị).
      // Chuyển kho (Kế hoạch VC) tự lọc kho QR/QTY khi Hoàn thành. File không có → giữ ship-to đã gán tay.
      const shiptoColVals = [...new Set(groupRows.map(r => String(r['Shipto party'] ?? r['Shipto_party'] ?? '').trim()).filter(Boolean))]
      const resolvedShipto = shiptoColVals[0] ?? shiptoByGroupCode.get(group_code) ?? null

      // PAUSED → merge (strict: scanned items must all exist in new file)
      if (pausedGDOMap.has(group_code)) {
        // KIỂM TRƯỚC: mergePausedGDO GHI ngay (merge vào chuyến cũ) → nhánh preflight phải nhảy qua,
        // chỉ đếm để báo "sẽ merge N chuyến tạm dừng". Không có dòng này thì "kiểm trước" lại ghi thật.
        if (isPreflight(req)) { pausedMerges++; continue }
        const mergeResult = await mergePausedGDO(
          pausedGDOMap.get(group_code)!,
          group_code, delivery_date, planned_date,
          resolved_warehouse_id, dvvt, loai_kho,
          byNpp, matMap, autoLoosePallet, uploadLoosePol,
          { ctx: policyCtx, shipto: resolvedShipto, actor: req.user?.name ?? null, out: autoApplied, vehicleModelId: vehicle_model_id },
        )
        // Kế hoạch bị từ chối (ít hơn phần kho đã làm) thì không đụng gì tới chuyến — kể cả ship-to (15/12, OUT-20)
        if (resolvedShipto && !mergeResult.skipped) {
          await supabase.from('GroupDeliveryOrder')
            .update({ shipto_party: resolvedShipto, updated_at: now() })
            .eq('id', pausedGDOMap.get(group_code)!)
        }
        created.push(mergeResult)
        continue
      }

      // Helper: build DO + Item rows for a given gdoId — 1 DO / NPP; delivery_code = các mã Delivery nối ', ' (tham khảo)
      const collectDOsAndItems = (gdoId: string) => {
        for (const [npp, nppRows] of byNpp) {
          const doId = randomUUID()
          const deliveryRefs = [...new Set(nppRows.map(r => String(r['Delivery'] ?? '').trim()).filter(Boolean))].join(', ') || null
          const doShipto = shiptoOfRows(nppRows) ?? normShipto(resolvedShipto)
          doInserts.push({ id: doId, gdo_id: gdoId, delivery_code: deliveryRefs, distributor_name: npp || null, status: 'PENDING', stop_seq: stopSeqOf(nppRows), ship_to_code: doShipto, updated_at: now() })
          for (const row of mergeNppRows(nppRows)) {
            const mat_code      = String(row['Material'] ?? '').trim()
            const material_type = String(row['Material_type'] ?? '').trim() || null
            const mu            = matMap.get(mat_code) ?? null
            const orderedBase   = uploadRowQtyBase(row, mu)
            const headerText    = String(row['HEADER TEXT'] ?? '').trim() || null
            const dateReq       = parseDecimal(row['%Date_Yêu cầu']) || null
            // %Date đã chốt TAY sống sót qua lần dội này (keptItemRules) — nó thắng mọi thứ máy tính ra.
            const keptRule      = keptItemRules.get(`${group_code}::${String(npp ?? '').trim()}::${mat_code}`)
            const auto          = keptRule ? null : resolveDateRule(policyCtx, {
              warehouseId: resolved_warehouse_id, shipto: doShipto,
              headerText, dateRequired: dateReq,
              // Loại hàng: ưu tiên cột của file (Material_type), thiếu thì lấy của danh mục
              category: material_type ?? mu?.category ?? null,
              shelfLifeDays: mu?.shelf_life_days ?? null,
              existing: null, actor: req.user?.name ?? null,
            }).rule
            const itemId        = randomUUID()
            if (auto) autoApplied.push({ id: itemId, warehouse_id: resolved_warehouse_id, material_id: mu?.id ?? null, rule: auto })
            itemInserts.push({
              id: itemId, do_id: doId,
              material_id:       mu?.id ?? null,
              material_code_raw: mat_code,
              cartons_ordered:   orderedBase,
              boxes_display:     parseDecimal(row['Hộp']),
              weight:            parseDecimal(row['Tải']),
              loose_picking:     autoLoosePallet
                ? loosePalletRemainder(orderedBase, mu, resolved_warehouse_id, uploadLoosePol.of(resolved_warehouse_id, mu?.category ?? null))
                : (uploadLoosePol.of(resolved_warehouse_id, mu?.category ?? null).mode === 'OFF' ? 0 : parseDecimal(row['Nhặt lẻ'])),
              pallets_estimated: parseDecimal(row['Pallet']),
              material_type,
              export_type:    String(row['Loại xuất']     ?? '').trim() || null,
              header_text:    headerText,
              batch_required: String(row['Batch_Yêu cầu'] ?? '').trim() || null,
              date_required:  dateReq,
              cs_responsible: String(row['CS phụ trách']  ?? '').trim() || null,
              od_refs:        Array.isArray(row['__od_refs']) ? row['__od_refs'] : [],   // liên kết ngược dòng OD (KHVC); file gộp trực tiếp → []
              cartons_scanned: 0,
              status: 'PENDING',
              // %Date máy áp theo Khách hàng/Kênh (null nếu không đủ điều kiện — xem dateRulePolicy)
              date_rule: auto,
              // Chốt %Date của thủ kho sống sót qua lần dội dữ liệu ngoài này (xem keptItemRules) —
              // đặt SAU nên nó ĐÈ quy tắc máy vừa tính: người chốt luôn thắng.
              ...(keptRule ?? {}),
              updated_at: now(),
            })
          }
        }
      }

      // PENDING with assignment → keep GDO row + assigned_at, replace DOs/Items
      if (pendingPreserveMap.has(group_code)) {
        const gdoId = pendingPreserveMap.get(group_code)!
        toPreserveIds.push(gdoId)
        preserveGDOUpdates.push({
          id: gdoId,
          fields: { delivery_date, planned_date, warehouse_id: resolved_warehouse_id, dvvt, warehouse_type: loai_kho, shipto_party: resolvedShipto, priority, transport_note, vehicle_model_id, origin: gdoOrigin, updated_at: now() },
        })
        collectDOsAndItems(gdoId)
        created.push({ group_code, id: gdoId, created: true, preserved_assignment: assignedGcs.has(group_code) })
        continue
      }

      // PENDING (no assignment) or new → create fresh GDO
      if (pendingSimpleMap.has(group_code)) {
        toReplaceIds.push(pendingSimpleMap.get(group_code)!)
      }
      const gdoId = randomUUID()
      const actor = req.user?.name || null
      gdoInserts.push({
        id: gdoId, group_code, planned_date, delivery_date,
        warehouse_id: resolved_warehouse_id, dvvt, warehouse_type: loai_kho,
        shipto_party: resolvedShipto,   // cột > khớp Tên NPP > ship-to đã gán tay (upload đè không làm mất)
        priority,                       // ĐỢT 3: ưu tiên chuyến (null = không đặt)
        transport_note,                 // ĐỢT 3: ghi chú điều vận (null = không có)
        vehicle_model_id,               // dòng xe CON (mã SAP) — cước/tải tính theo nó (23/09)
        origin: gdoOrigin,              // 'SAP' (KHVC) khóa sửa kế hoạch trên đơn · 'EXCEL' như cũ
        status: 'PENDING', created_by: actor, updated_by: actor, updated_at: now(),
      })
      collectDOsAndItems(gdoId)
      created.push({ group_code, id: gdoId, created: true })
    }

    // ── KIỂM TRƯỚC (preflight): đã build xong mọi thứ, CHƯA ghi 1 dòng nào → trả báo cáo rồi dừng.
    // Đếm lấy từ chính các mảng sắp ghi: chuyến mới = gdoInserts, ghi đè kế hoạch cũ = toReplace +
    // toPreserve (chuyến PENDING đã gán người thì giữ phân công), bỏ qua = chuyến đang xuất/đã HT.
    if (isPreflight(req)) {
      const looseSkipped = created.filter((c: any) => c.skipped && /NHẶT LẺ/.test(String(c.reason ?? ''))).length
      const skippedTrips = created.filter((c: any) => c.skipped).length
      const overwrite = toReplaceIds.length + toPreserveIds.length
      const preservedAssigned = created.filter((c: any) => c.preserved_assignment).length
      const awaitingCount = awaitingByGc?.size ?? 0
      return ok(res, buildPreflight({
        unit: 'chuyến', total: byVehicle.size + awaitingCount,
        toInsert: gdoInserts.length + awaitingCount, toUpdate: overwrite + pausedMerges, skipped: skippedTrips,
        extra: [
          ...(preflightExtra ?? []),
          { label: 'Dòng hàng sẽ ghi', value: itemInserts.length },
          ...(awaitingCount ? [{ label: 'Chuyến CHỜ dữ liệu SAP (tạo trước, chưa xuất được)', value: awaitingCount, warn: true }] : []),
          ...(pausedMerges ? [{ label: 'Chuyến TẠM DỪNG sẽ merge thêm hàng', value: pausedMerges, warn: true }] : []),
          ...(overwrite ? [{ label: 'Chuyến GHI ĐÈ kế hoạch cũ', value: overwrite, warn: true }] : []),
          ...(preservedAssigned ? [{ label: 'Trong đó giữ phân công đã gán', value: preservedAssigned }] : []),
          ...(skippedTrips - looseSkipped ? [{ label: 'Bỏ qua (đang xuất / đã hoàn thành)', value: skippedTrips - looseSkipped, warn: true }] : []),
          ...(looseSkipped ? [{ label: 'Bỏ qua (đang GIỮ HÀNG NHẶT LẺ — gỡ trả trên chuyến rồi up lại)', value: looseSkipped, warn: true }] : []),
        ],
      }))
    }

    // ĐÃ QUA VALIDATE → giờ mới được ghi tầng raw của luồng gọi (uploadKhvc: khvc_lines).
    // Trước 03/08 uploadKhvc upsert raw NGAY khi vào hàm: file lỗi validate vẫn ghi đè kế hoạch cũ
    // rồi mới trả 400 — "kiểm trước khi ghi" chỉ đúng ở pha preflight, pha Xác nhận thì không.
    if (beforeWrite) await beforeWrite()

    // ── Delete validated PENDING GDOs ──
    // .in() với danh sách id lớn phải chia lô 300 — file nhiều nghìn xe → URL quá dài (414/Bad Request)
    const idChunks = (arr: string[], n = 300): string[][] =>
      Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n))

    // Simple PENDING → cascade delete entire GDO
    if (toReplaceIds.length) {
      // GDO PENDING vẫn có thể còn lệnh chuyển kho (Bỏ HT → Gỡ BĐ giữ lệnh) — xóa lệnh trước, không thì FK chặn xóa GDO
      await deleteTransferOrdersOf(toReplaceIds)
      const dosToDelete = await fetchAllByIdChunks(toReplaceIds, c => supabase.from('OutboundDelivery')
        .select('id').in('gdo_id', c).order('id'))
      const doIdsToDelete = (dosToDelete ?? []).map((d: any) => d.id as string)
      await releaseScansForDOs(doIdsToDelete)   // nhả tồn trước CASCADE (chống kẹt tồn nhặt lẻ pre-start)
      for (const c of idChunks(doIdsToDelete)) {
        await supabase.from('OutboundItem').delete().in('do_id', c)
        await supabase.from('OutboundDelivery').delete().in('id', c)
      }
      for (const c of idChunks(toReplaceIds)) {
        await supabase.from('GroupDeliveryOrder').delete().in('id', c)
      }
    }

    // Preserve PENDING → delete DOs/Items only, update GDO header
    if (toPreserveIds.length) {
      const dosToDelete = await fetchAllByIdChunks(toPreserveIds, c => supabase.from('OutboundDelivery')
        .select('id').in('gdo_id', c).order('id'))
      const doIdsToDelete = (dosToDelete ?? []).map((d: any) => d.id as string)
      await releaseScansForDOs(doIdsToDelete)   // nhả tồn trước CASCADE (chống kẹt tồn nhặt lẻ pre-start)
      for (const c of idChunks(doIdsToDelete)) {
        await supabase.from('OutboundItem').delete().in('do_id', c)
        await supabase.from('OutboundDelivery').delete().in('id', c)
      }
      // ⚠️ TỪNG LÀ 1 REQUEST/CHUYẾN, TUẦN TỰ. Vô hại khi nhánh này chỉ ôm vài chuyến "đã gán người",
      // nhưng bản vá 03/08 (giữ nguyên id cho chuyến CHỜ/NGỪNG) đẩy 100% xe trên đường KÍCH HOẠT vào
      // đây ⇒ file 300 xe = 300 round-trip nối tiếp, mỗi request 1 khe pool + 3 câu SQL → chạm trần
      // 60s của Vercel và chết GIỮA CHỪNG (đúng lớp lỗi đã đo ở nhánh "bỏ kế hoạch hàng loạt").
      // Gom theo BỘ GIÁ TRỊ: 1 lượt nạp thường cùng ngày/kho/ĐVVT nên vài nhóm là hết, mỗi nhóm 1 câu.
      // updated_at để NGOÀI khoá gom (mỗi push gọi now() lệch mili-giây thì không nhóm được gì).
      {
        const t = now()
        const byFields = new Map<string, { fields: Record<string, unknown>; ids: string[] }>()
        for (const { id, fields } of preserveGDOUpdates) {
          const { updated_at: _skip, ...rest } = fields as Record<string, unknown>
          const k = JSON.stringify(rest)
          const g = byFields.get(k) ?? { fields: { ...rest, updated_at: t }, ids: [] }
          g.ids.push(id); byFields.set(k, g)
        }
        const tasks = [...byFields.values()].flatMap(({ fields, ids }) =>
          idChunks(ids).map(c => async () => { await supabase.from('GroupDeliveryOrder').update(fields).in('id', c) }))
        for (let i = 0; i < tasks.length; i += 8)   // trần 8: pool PostgREST ~10 khe, bắn hết là tự chặn mình
          await Promise.all(tasks.slice(i, i + 8).map(f => f()))
      }
    }

    // ── Batch inserts ──
    const CHUNK = 500
    async function batchInsert(table: string, rows: any[]) {
      for (let i = 0; i < rows.length; i += CHUNK) {
        const { error } = await supabase.from(table).insert(rows.slice(i, i + CHUNK))
        if (error) {
          const err = new Error(`${table}: ${error.message}`) as Error & { pgCode?: string }
          err.pgCode = error.code
          throw err
        }
      }
    }

    try {
      if (gdoInserts.length)  await batchInsert('GroupDeliveryOrder', gdoInserts)
      if (doInserts.length)   await batchInsert('OutboundDelivery',   doInserts)
      if (itemInserts.length) await batchInsert('OutboundItem',       itemInserts)
    } catch (e) {
      // Thua đua với upload khác cùng group_code (unique GroupDeliveryOrder_group_code_key) —
      // chuyến của người kia đã ghi xong; upload lại là idempotent (thấy PENDING → ghi đè chuẩn).
      if ((e as { pgCode?: string }).pgCode === '23505')
        return fail(res, 'Có người khác vừa upload trùng chuyến đúng cùng lúc — dữ liệu của họ đã được ghi. Bấm Upload lại file để ghi đè/kiểm tra.', 409)
      throw e
    }

    // Máy vừa áp %Date → soi xem kho còn pallet nào đạt không. KHÔNG chặn upload (đó là chuyện tồn
    // kho, không phải lỗi file) nhưng phải gắn cờ "cần xem", nếu không chuyến vào ca sinh 0 việc mà
    // không ai biết vì sao — đúng lỗi bắt được trong diễn tập 10/09.
    if (autoApplied.length) await flagNoStock(autoApplied)

    // Cờ CHỜ DỮ LIỆU: đặt cho xe còn DO thiếu, gỡ cho xe vừa đủ dữ liệu (+ ghi sổ sự kiện)
    const awaitingResult = await applyAwaitingState(req, awaitingByGc ?? new Map(), [...byVehicle.keys()], prevGdoState)

    // CƯỚC DỰ TÍNH + TẢI theo kế hoạch (đợt 1 mục 15, 23/09) — AUGMENT: chuyến vừa dựng/ghi đè/merge đều tính lại;
    // thiếu bảng cước hay chưa chọn dòng xe con thì ghi lý do, không chặn.
    if (autoLoosePallet) {
      const freightIds = created.filter(c => c.id && !c.skipped).map(c => c.id as string)
      if (freightIds.length) await estimateFreightSafely(freightIds, 'PLAN')
    }

    // KẾ HOẠCH VC tự sinh theo Số xe (chỉ luồng KHVC/SAP — kho không làm SAP vẫn up tay bên TMS như cũ)
    let tmsSync: Awaited<ReturnType<typeof syncTmsPlanFromKhvc>> | null = null
    if (autoLoosePallet) {
      try { tmsSync = await syncTmsPlanFromKhvc(req, allGroupCodes) }
      catch (e) { console.error('[processVehicleGroups] đồng bộ Kế hoạch VC:', e); tmsSync = { created: 0, updated: 0, dropped: 0, reopened: 0, slots_released: 0, rebooked: 0, errors: [`đồng bộ lệnh VC: ${e instanceof Error ? e.message : String(e)}`] } }
    }

    // TỰ CHỮA khi kế hoạch đổi GIỮA CHỪNG (2 người cùng sửa 1 xe / upload đè lúc người kia thêm DO):
    // so vân tay kế hoạch trước-sau; xe nào đổi thì dội lại đúng xe đó. Không có bước này, chuyến giữ
    // bản kế hoạch cũ vĩnh viễn cho tới lần sửa kế tiếp (đo T2 trước khi vá: 2/24 xe lệch số lượng).
    let healed: Record<string, unknown> | null = null
    if (autoLoosePallet && planFp && planFp.size && healDepth < 2) {
      try {
        const fresh = await fetchAllByIdChunks([...planFp.keys()], chunk => supabase.from('khvc_lines')
          .select('group_code, do_no, export_date, npp, veh_type, dvvt, vehicle_model_id')
          .in('group_code', chunk).neq('sync_status', 'OBSOLETE').order('group_code')) as PlanFpRow[]
        const nowFp = planFingerprints(fresh ?? [])
        const drifted = [...planFp.keys()].filter(gc => (nowFp.get(gc) ?? '') !== (planFp.get(gc) ?? ''))
        if (drifted.length) {
          // jitter: 2 lượt cùng phát hiện lệch thì không lao vào dội lại cùng lúc (thundering herd)
          await new Promise(r => setTimeout(r, 60 + Math.floor(Math.random() * 140)))
          healed = await replanKhvcGroups(req, drifted, healDepth + 1)
        }
      } catch (e) { console.error('[processVehicleGroups] tự chữa lệch kế hoạch:', e) }
    }

    return ok(res, {
      created,
      ...(awaitingResult.awaiting || awaitingResult.cleared || awaitingResult.reopened ? { awaiting: awaitingResult } : {}),
      ...(tmsSync && (tmsSync.created || tmsSync.updated || tmsSync.dropped || tmsSync.rebooked || tmsSync.errors.length) ? { tms_plan: tmsSync } : {}),
      ...(healed ? { healed_drift: healed } : {}),
      ...(extraResult ?? {}),
    }, 201)
}

// ─── ĐỢT 3 (BASE UNIT): "Up kế hoạch VC" — 2 tầng raw SAP → derived ──────────────
// Tầng 1: uploadVl06o → BẢN SAO NGUYÊN VĂN dòng VL06O vào erp_outbound_orders (raw không mất).
// Tầng 2: uploadKhvc  → JOIN raw theo DO → sinh GDO/DO/Item (số = BASE từ Actual delivery qty).

type ErpRawLine = {
  od_number: string; od_item: string; material_code: string | null; qty_base: number | null
  ship_to_code: string | null; ship_to_name: string | null; batch: string | null
  pct_date_req: number | null; note_delivery: string | null; note_invoice: string | null
}

// Upload VL06O (SAP) → tầng RAW. Giữ NGUYÊN tên cột SAP (map theo header) — endpoint SAP tương lai
// dump ra là ingest được ngay; cột `raw` jsonb ôm TOÀN BỘ dòng gốc (an toàn cột thêm sau).
// ── SCOPE KHO cho file SAP (user chốt 26/07: "siết theo kho") — dùng chung VL06O + ZSD02 ──
// Dòng SAP mang mã `plant` + `storage_location` (KHÔNG phải Warehouse.code) → map qua 2 cột khai per kho
// `Warehouse.sap_plant` / `sap_storage_locations` (migration 20260726_warehouse_sap_mapping). Khớp (plant, sloc)
// trước, không thấy thì khớp theo plant. Dòng map ĐƯỢC mà kho ngoài phạm vi → caller CHẶN (all-or-nothing);
// dòng KHÔNG map được kho nào → cho qua + đếm cảnh báo (fail-open có chủ đích: fail-closed sẽ chặn upload
// tới khi khai đủ map = chặn vận hành).
export async function sapScopeCheck(req: Request, records: { plant?: unknown; storage_location?: unknown }[]): Promise<{ outside: string[]; unmapped: number }> {
  const scope = scopeWhIds(req)
  if (scope === null) return { outside: [], unmapped: 0 }
  const { data: whMapRows } = await supabase.from('Warehouse')
    .select('id, code, name, sap_plant, sap_storage_locations').not('sap_plant', 'is', null)
  const whMap = (whMapRows ?? []) as { id: string; code: string; name: string; sap_plant: string | null; sap_storage_locations: string[] | null }[]
  const norm = (v: unknown) => String(v ?? '').trim().toUpperCase()
  const resolveWh = (plant: unknown, sloc: unknown) => {
    const p = norm(plant), s = norm(sloc)
    if (!p) return null
    const byPair = whMap.find(w => norm(w.sap_plant) === p && (w.sap_storage_locations ?? []).some(x => norm(x) === s))
    if (byPair) return byPair
    return whMap.find(w => norm(w.sap_plant) === p && (w.sap_storage_locations ?? []).length === 0) ?? null
  }
  const outside = new Map<string, string>()   // kho ngoài phạm vi → nhãn
  let unmapped = 0
  for (const r of records) {
    const wh = resolveWh(r.plant, r.storage_location)
    if (!wh) { unmapped++; continue }
    if (!scope.includes(wh.id)) outside.set(wh.id, `${wh.name} (plant ${norm(r.plant)}${norm(r.storage_location) ? `/${norm(r.storage_location)}` : ''})`)
  }
  return { outside: [...outside.values()], unmapped }
}

// ── KÍCH HOẠT chuyến đang CHỜ DỮ LIỆU (user chốt 03/08: "realtime kích hoạt trở lại khi đủ dữ liệu") ──
// Dữ liệu SAP vừa về → xe nào trong Kế hoạch xuất trỏ tới DO đó mà đang chờ thì derive lại NGAY.
// Chỉ replan xe THẬT SỰ đang chờ (không quét cả kế hoạch): 1 file có thể chạm hàng trăm DO. Lỗi ở đây
// KHÔNG làm hỏng upload cốt lõi (trả null + log). Dùng chung VL06O + ZSD02.
export async function activateAwaitingForDos(req: Request, fileDos: Iterable<string>, where: string): Promise<Record<string, unknown> | null> {
  try {
    const khLines = await fetchAllByIdChunks([...fileDos], chunk => supabase.from('khvc_lines')
      .select('group_code').in('do_no', chunk).neq('sync_status', 'OBSOLETE').order('group_code')) as { group_code: string }[]
    const gcs = [...new Set((khLines ?? []).map(l => l.group_code).filter(Boolean))]
    const waiting: string[] = []
    for (let i = 0; i < gcs.length; i += 300) {
      const { data } = await supabase.from('GroupDeliveryOrder').select('group_code')
        .in('group_code', gcs.slice(i, i + 300)).eq('awaiting_sap', true)
      for (const g of ((data ?? []) as { group_code: string }[])) waiting.push(g.group_code)
    }
    // Xe có dòng kế hoạch mà CHƯA hề có chuyến (up KH lúc chưa có dữ liệu SAP, chuyến vỏ dựng hụt) — cũng derive
    const known = new Set<string>()
    for (let i = 0; i < gcs.length; i += 300) {
      const { data } = await supabase.from('GroupDeliveryOrder').select('group_code').in('group_code', gcs.slice(i, i + 300))
      for (const g of ((data ?? []) as { group_code: string }[])) known.add(g.group_code)
    }
    const target = [...new Set([...waiting, ...gcs.filter(gc => !known.has(gc))])]
    return target.length ? await replanKhvcGroups(req, target) : null
  } catch (e) { console.error(`[${where}] kích hoạt chuyến chờ:`, e); return null }
}

export async function uploadVl06o(req: Request, res: Response) {
  try {
    // Công tắc nguồn (22/09): ZSD02 đã là nguồn duy nhất thì cửa này đóng — hai nguồn ghi cùng sổ theo khoá (od, item).
    if ((await getSapDoSource()) === 'ZSD02') return fail(res, 409, 'SOURCE_DISABLED',
      'Nguồn DO SAP đang đặt là ZSD02 — nạp file ZSD02 thay cho VL06O (đổi cờ "Nguồn DO SAP" ở Cài đặt WMS → Hệ thống nếu cần đường lui).')
    if (!req.file) return fail(res, 'Không có file upload', 400)
    const wb = readWorkbookSafe(req.file.buffer)
    if (!wb) return fail(res, BAD_EXCEL_MSG, 400)
    const ws = wb.Sheets[wb.SheetNames[0]]   // SHEET ĐẦU TIÊN (chốt user)
    expandMergedCells(ws)   // bản SAP xuất qua Excel hay gộp ô Delivery cho nhiều Item
    const rows = XLSX.utils.sheet_to_json<Record<string, any>>(ws, { defval: '' })
    if (!rows.length) return fail(res, 'File VL06O trống hoặc không đúng định dạng', 400)

    // Guard HEADER (U5): phân biệt CỘT thiếu (chặn, báo rõ) vs Ô rỗng (bỏ dòng đó). sheet_to_json giữ mọi cột có trong sheet làm key.
    const headerKeys = new Set(Object.keys(rows[0] ?? {}))
    const missingCols = ['Delivery', 'Item'].filter(c => !headerKeys.has(c))
    if (missingCols.length) return fail(res, `File thiếu cột bắt buộc: ${missingCols.join(', ')} — kiểm tra đúng file VL06O (sheet đầu tiên)`, 400)

    // Materials để CHẶN đơn vị lệch (base/sales unit) + cross-check số lượng (cảnh báo)
    const mats = await fetchAllRowsParallel(() => supabase.from('Material')
      .select('material_code, base_unit, entry_unit, units_per_carton, short_name')) as { material_code: string; base_unit: string | null; entry_unit: string | null; units_per_carton: number | null; short_name: string | null }[]
    const matByCode = new Map(mats.map(m => [String(m.material_code).trim(), m]))

    const actor = req.user?.name || null
    const t = now()
    const records: Record<string, unknown>[] = []
    const seen = new Set<string>()
    const warnings: string[] = []
    // CHẶN: đơn vị trong file không khớp Material master (base_unit / sales unit) — gom theo mã để hiện BẢNG
    type UnitErr = { material_code: string; material_name: string; kind: string; file_value: string; system_value: string }
    const unitErrs = new Map<string, UnitErr>()
    let skippedNoKey = 0

    for (const r of rows) {
      const od = cellStr(r['Delivery']); const item = cellStr(r['Item'])
      if (!od || !item) { skippedNoKey++; continue }
      const key = `${od}__${item}`
      if (seen.has(key)) continue      // trùng od+item trong cùng file → giữ dòng đầu
      seen.add(key)

      const mc = cellStr(r['Material'])
      const qtyBase  = cellNum(r['Actual delivery qty'])
      const qtySales = cellNum(r['Delivery Quantity'])
      const baseUnit = cellStr(r['Base Unit of Measure'])
      const salesUnit = cellStr(r['Sales Unit'])
      const mat = mc ? matByCode.get(mc) : null
      // CHẶN 1 — Đơn vị GỐC file ≠ khai báo hệ thống (sửa base_unit ở Mã hàng rồi up lại)
      if (mat && baseUnit && mat.base_unit && baseUnit.toUpperCase() !== String(mat.base_unit).toUpperCase())
        unitErrs.set(`${mc}|base`, { material_code: mc!, material_name: mat.short_name ?? (cellStr(r['Item Description']) ?? ''), kind: 'Đơn vị gốc', file_value: baseUnit, system_value: String(mat.base_unit) })
      // CHẶN 2 — Đơn vị BÁN (Sales Unit) không thuộc đơn vị hệ thống biết (thùng entry_unit HOẶC gốc base_unit)
      if (mat && salesUnit) {
        const allowed = [mat.entry_unit, mat.base_unit].filter(Boolean).map(x => String(x).toUpperCase())
        if (allowed.length && !allowed.includes(salesUnit.toUpperCase()))
          unitErrs.set(`${mc}|sales`, { material_code: mc!, material_name: mat.short_name ?? (cellStr(r['Item Description']) ?? ''), kind: 'Đơn vị bán', file_value: salesUnit, system_value: [mat.entry_unit, mat.base_unit].filter(Boolean).join(' / ') })
      }
      // Kiểm chéo SL: Actual delivery qty phải khớp Delivery Quantity theo ĐÚNG Sales Unit —
      // bán theo GỐC (Sales Unit = Base Unit) → Actual == Delivery Qty; bán theo THÙNG → × hệ_số.
      // (Trước: luôn ×hệ_số → báo nhầm hàng loạt khi SAP bán thẳng đơn vị gốc HOP/EA.)
      if (mat && qtySales != null && qtyBase != null && salesUnit && baseUnit) {
        const su = salesUnit.toUpperCase(), bu = baseUnit.toUpperCase()
        const upc = Number(mat.units_per_carton) || 0
        if (su === bu) {
          if (Math.round(qtySales) !== Math.round(qtyBase))
            warnings.push(`DO ${od}/${item} mã ${mc}: bán theo ${salesUnit} nhưng Actual ${qtyBase} ≠ SL ${qtySales}`)
        } else if (upc > 0 && Math.round(qtySales * upc) !== Math.round(qtyBase)) {
          warnings.push(`DO ${od}/${item} mã ${mc}: ${qtySales} ${salesUnit} × ${upc} ≠ ${qtyBase} ${baseUnit} (Actual)`)
        }
      }

      records.push({
        od_number: od, od_item: item,      // id gán ở bước classify (giữ id cũ nếu UPDATE — chống churn PK)
        material_code: mc, material_name: cellStr(r['Item Description']),
        qty_sales: qtySales, sales_unit: cellStr(r['Sales Unit']),
        qty_base: qtyBase, base_unit: baseUnit,
        ship_to_code: cellStr(r['Ship-to Party']), ship_to_name: cellStr(r['Name ship-to party']),
        plant: cellStr(r['Plant']), storage_location: cellStr(r['Storage Location']),
        batch: cellStr(r['Batch']), batch_so: cellStr(r['Batch SO']),
        date_req: cellNum(r['Date (Ngày)']), pct_date_req: cellNum(r['Date (%)']),
        note_delivery: cellStr(r['Ghi chú giao hàng']), note_invoice: cellStr(r['Ghi chú hoá đơn']),
        shipping_point: cellStr(r['Shipping Point/Receiving Pt']), license_plate: cellStr(r['Biển số xe']),
        source: 'EXCEL', raw: r, uploaded_by: actor, sync_status: 'ACTIVE', last_synced_at: t, updated_at: t,
      })
    }
    if (!records.length) return fail(res, 'Không có dòng hợp lệ (thiếu Delivery/Item)', 400)

    // ── SCOPE KHO cho file SAP (user chốt 26/07: "siết theo kho") — dùng chung với cửa ZSD02 (22/09) ──
    const sapScope = await sapScopeCheck(req, records)
    if (sapScope.outside.length) return fail(res,
      `Ngoài phạm vi kho — file VL06O chứa dòng của: ${sapScope.outside.join(', ')}. Chỉ upload file của kho được giao.`, 403)
    const sapUnmapped = sapScope.unmapped

    // ── Nạp CÓ SO SÁNH (ingest-with-comparison) — thay "upsert mù"; phân loại TRƯỚC kiểm-trước để bảng
    // kiểm-trước nói đúng thêm / cập nhật / không đổi (kiểm lại 22/09: nạp lại file cũ mà in "Sẽ thêm N"). Chỉ ĐỌC. ──
    // (1) Vá churn PK: pre-fetch (od,item)→id, GIỮ id cũ khi UPDATE, randomUUID CHỈ khi INSERT.
    // (2) Idempotent: dòng y hệt (hash cột nghiệp vụ đã chuẩn hóa) = NO-OP → không ghi, không đổi id/updated_at.
    // (3) KHÔNG auto-OBSOLETE (v2.3): dòng vắng khỏi file để NGUYÊN — up tay chỉ cộng thêm/sửa.
    const BIZ = ['material_code', 'material_name', 'qty_sales', 'sales_unit', 'qty_base', 'base_unit',
      'ship_to_code', 'ship_to_name', 'plant', 'storage_location', 'batch', 'batch_so',
      'date_req', 'pct_date_req', 'note_delivery', 'note_invoice', 'shipping_point', 'license_plate'] as const
    const NUMF = new Set(['qty_sales', 'qty_base', 'date_req', 'pct_date_req'])
    const bizHash = (r: Record<string, unknown>) => JSON.stringify(BIZ.map(f => {
      const v = r[f]
      if (v == null || v === '') return null
      return NUMF.has(f) ? Number(v) : String(v)
    }))

    const odNumbers = [...new Set(records.map(r => String(r.od_number)))]
    const priorRows = await fetchAllByIdChunks(odNumbers, chunk => supabase.from('erp_outbound_orders')
      .select('id, od_number, od_item, sync_status, ' + BIZ.join(', '))
      .in('od_number', chunk).order('id')) as (Record<string, unknown> & { id: string; od_number: string; od_item: string; sync_status: string | null })[]
    const priorByKey = new Map<string, { id: string; hash: string; dead: boolean }>()
    for (const p of (priorRows ?? [])) priorByKey.set(`${p.od_number}__${p.od_item}`, { id: p.id, hash: bizHash(p), dead: p.sync_status !== 'ACTIVE' })

    let inserted = 0, updated = 0, noop = 0
    const toWrite: Record<string, unknown>[] = []
    const updatedKeys: OdKey[] = []   // dòng SỬA (đổi cột nghiệp vụ) → reconcile
    const addedKeys: OdKey[] = []     // dòng MỚI của DO đã có trong sổ → dội xuống chuyến (cùng luật cửa ZSD02)
    const priorDos = new Set((priorRows ?? []).map(p => String(p.od_number)))
    for (const rec of records) {
      const key = `${rec.od_number}__${rec.od_item}`
      const prior = priorByKey.get(key)
      if (!prior) {
        toWrite.push({ id: randomUUID(), ...rec }); inserted++
        if (priorDos.has(String(rec.od_number))) addedKeys.push({ od_number: String(rec.od_number), od_item: String(rec.od_item) })
        continue
      }
      if (!prior.dead && prior.hash === bizHash(rec)) { noop++; continue }   // NO-OP: giữ id/created_at/updated_at cũ (không ghi)
      // UPDATE: GIỮ id cũ (không churn), created_at DB giữ (không đưa vào payload); SAP/Excel đè lại → gỡ cờ sửa tay.
      // Dòng đã xoá mềm mà file lại có ⇒ sống lại (24/10, cùng luật cửa ZSD02)
      toWrite.push({ id: prior.id, ...rec, manual_edited_at: null, ...(prior.dead ? { replaced_by_od: null, replaced_at: null } : {}) }); updated++
      updatedKeys.push({ od_number: String(rec.od_number), od_item: String(rec.od_item) })
    }

    // ── Phát hiện dòng THIẾU trong DO CÓ MẶT (v2.3: VL06O luôn xuất trọn dòng của DO) ──
    // DO có trong file → dòng ACTIVE cũ của DO đó KHÔNG có trong file = SAP đã bỏ dòng → OBSOLETE (KHÔNG hard-delete,
    // giữ raw cho post-back; derive/engine bỏ qua OBSOLETE). DO cả-DO-vắng = mơ hồ → ĐỂ NGUYÊN (post-back gác).
    const fileKeys = new Set(records.map(r => `${r.od_number}__${r.od_item}`))
    const fileDos = new Set(records.map(r => String(r.od_number)))
    const removedKeys: OdKey[] = []
    const removedIds: string[] = []
    for (const p of (priorRows ?? [])) {
      const k = `${p.od_number}__${p.od_item}`
      if (fileDos.has(String(p.od_number)) && !fileKeys.has(k) && p.sync_status !== 'OBSOLETE') {
        removedKeys.push({ od_number: String(p.od_number), od_item: String(p.od_item) })
        removedIds.push(p.id)
      }
    }

    // ── PREFLIGHT: kiểm + cảnh báo TRƯỚC khi ghi — file chứa DO đã lên chuyến? (KHÔNG ghi gì) ──
    if (isPreflight(req)) {
      const dos = odNumbers
      const found = await deliveriesByDo(dos)
      const dosSet = new Set(dos)
      const dosOnTrips = new Set(found.flatMap(d => d.dos).filter(d => dosSet.has(d)))
      const tripStatus = new Map(found.map(d => [d.gdo_id, d.status]))
      const tripsInProgress = [...tripStatus.values()].filter(s => s === 'IN_PROGRESS' || s === 'PAUSED').length
      let scannedItems = 0
      const gdoIds = [...tripStatus.keys()]
      if (gdoIds.length) {
        const dvs = await fetchAllByIdChunks(gdoIds, c => supabase.from('OutboundDelivery').select('id').in('gdo_id', c).order('id')) as { id: string }[]
        const dvIds = (dvs ?? []).map(x => x.id)
        const its = await fetchAllByIdChunks(dvIds, c => supabase.from('OutboundItem').select('cartons_scanned').in('do_id', c).order('id')) as { cartons_scanned: number }[]
        scannedItems = (its ?? []).filter(i => Number(i.cartons_scanned) > 0).length
      }
      // Báo cáo CHUẨN (utils/uploadPreflight) — cùng khuôn với mọi upload khác. Lỗi đơn vị lệch hệ
      // thống là lỗi CHẶN (all-or-nothing) nên đưa vào errors → nút Xác nhận tự tắt.
      return ok(res, buildPreflight({
        unit: 'dòng', total: rows.length, toInsert: inserted, toUpdate: updated + removedKeys.length, skipped: skippedNoKey,   // xoá mềm dòng SAP bỏ cũng là ghi (C102)
        errors: [...unitErrs.values()].map(u =>
          `Mã ${u.material_code} (${u.material_name}) — ${u.kind} trong file "${u.file_value}" ≠ hệ thống "${u.system_value}"`),
        warnings,
        extra: [
          { label: 'Số DO trong file', value: dos.length },
          ...(noop ? [{ label: 'Không đổi (đã có y hệt)', value: noop }] : []),
          ...(removedKeys.length ? [{ label: 'Dòng SAP đã bỏ → OBSOLETE', value: removedKeys.length, warn: true }] : []),
          ...(sapUnmapped ? [{ label: 'Dòng không map được kho SAP', value: sapUnmapped, warn: true }] : []),
          ...(dosOnTrips.size ? [{ label: 'DO đã lên chuyến', value: dosOnTrips.size, warn: true }] : []),
          ...(tripsInProgress ? [{ label: 'Chuyến ĐANG XUẤT bị ảnh hưởng', value: tripsInProgress, warn: true }] : []),
          ...(scannedItems ? [{ label: 'Dòng đã quét thực tế', value: scannedItems, warn: true }] : []),
        ],
      }))
    }

    // CHẶN TOÀN BỘ nếu có đơn vị lệch hệ thống — KHÔNG ghi raw, trả bảng để user sửa Mã hàng rồi up lại
    if (unitErrs.size) {
      return res.status(400).json({
        success: false,
        error: { code: 'UNIT_MISMATCH', message: `${unitErrs.size} mã có đơn vị không khớp hệ thống — sửa Đơn vị ở trang Mã hàng rồi up lại.` },
        unit_errors: [...unitErrs.values()],
      })
    }

    // ── GHI (đã phân loại ở trên): upsert theo (od_number, od_item) — CHỈ dòng INSERT/UPDATE; chunk 500 ──
    const CHUNK = 500
    for (let i = 0; i < toWrite.length; i += CHUNK) {
      const { error } = await supabase.from('erp_outbound_orders')
        .upsert(toWrite.slice(i, i + CHUNK), { onConflict: 'od_number,od_item' })
      if (error) throw new Error(error.message)
    }
    await markOdLinesObsolete(removedIds, t)

    // ── Engine đối chiếu (AUGMENT — lỗi engine KHÔNG được làm hỏng upload cốt lõi) ──
    let reconcile: Awaited<ReturnType<typeof reconcileFromSap>> | null = null
    let reconcile_error: string | null = null
    const changedKeys = [...updatedKeys, ...removedKeys]
    if (changedKeys.length) {
      try { reconcile = await reconcileFromSap(changedKeys, { actor: req.user?.name || 'SAP-UPLOAD' }) }
      catch (e) { reconcile_error = String(e); console.error('[reconcileFromSap] uploadVl06o:', e) }
    }

    // ── KÍCH HOẠT chuyến đang CHỜ DỮ LIỆU — dùng chung với cửa ZSD02 (22/09) ──
    const activated = await activateAwaitingForDos(req, fileDos, 'uploadVl06o')
    const { chain, chain_error, added_tasks } = await chainSapLineChanges(req, [...updatedKeys, ...addedKeys].map(k => k.od_number), [...addedKeys, ...updatedKeys], req.user?.name || 'SAP-UPLOAD')
    if (chain_error) warnings.push(`Chưa dội xong chuyến Xuất kho / lệnh VC theo đơn SAP đổi: ${chain_error}`)
    if (added_tasks) warnings.push(`SAP thêm ${added_tasks} dòng hàng vào DO của chuyến đang xuất / đã xong — xem Dữ liệu bên ngoài → Cần xử lý.`)

    const deliveries = new Set(records.map(r => r.od_number)).size
    // Nhắc khai map SAP→kho: còn dòng chưa map được thì phần đó CHƯA được siết theo kho
    if (sapUnmapped > 0) warnings.push(
      `${sapUnmapped} dòng không xác định được kho từ Plant/Storage Location SAP — khai "Plant SAP" + "Storage Location" cho kho ở Cài đặt WMS → tab Kho để chặn được file của kho khác.`)
    return ok(res, {
      rows: records.length, inserted, updated, noop, obsoleted: removedKeys.length, deliveries, skipped_no_key: skippedNoKey,
      sap_unmapped: sapUnmapped,
      reconcile, reconcile_error, ...(activated ? { activated } : {}), ...(chain ? { chain } : {}), ...(chain_error ? { chain_error } : {}),
      warning_count: warnings.length, warnings: warnings.slice(0, 50),
    })
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ── Reshape dòng Kế hoạch xuất → byVehicle (row-shape file gộp) — DÙNG CHUNG 2 đường:
// uploadKhvc (upload file) + replanKhvcGroups (CRUD tab Kế hoạch xuất tự dội xuống chuyến, 02/08).
// Số BASE từ VL06O.Actual, tách Thùng+Hộp qua qtySplit. Dòng raw OBSOLETE bị BỎ (luật v2.3 —
// trước 02/08 uploadKhvc quên lọc: DO line SAP đã bỏ vẫn bị cộng lại vào chuyến khi re-up KHVC).
export type KhvcPlanRow = {
  group_code: string; do_no: string; npp: string; export_date: unknown
  veh_type: string; dvvt: string; priority: string; cs: string; note: string
  vehicle_model_id?: string | null   // dòng xe CON (mã SAP) — cấp xe, điều vận dùng để tính cước/tải (23/09)
  stop_seq?: number | null           // 08/10 — thứ tự giao của DO trên xe (điều vận ghi lúc Xác nhận)
}
/** 08/10 — thứ tự giao của MỘT đơn (NPP) trên chuyến = số điểm NHỎ NHẤT trong các DO của NPP (dòng dội từ Kế hoạch xuất mang
 *  'Thứ tự giao'; file / nạp tay không có ⇒ null — không đoán). */
const stopSeqOf = (rows: Record<string, unknown>[]): number | null => {
  const xs = rows.map(r => Number(r['Thứ tự giao'])).filter(n => Number.isInteger(n) && n > 0)
  return xs.length ? Math.min(...xs) : null
}
/** 08/10 — khách (ship-to) của MỘT đơn (NPP) trên chuyến = cột 'Shipto party' của các dòng thuộc NPP. Xe nhiều khách: mức %Date của
 *  mỗi đơn theo khách của CHÍNH đơn đó (`OutboundDelivery.ship_to_code`), không theo khách đứng tên xe. File không mang ⇒ null. */
const shiptoOfRows = (rows: Record<string, unknown>[]): string | null =>
  rows.map(r => normShipto(String(r['Shipto party'] ?? r['Shipto_party'] ?? '').trim() || null)).find((x): x is string => !!x) ?? null
// DẤU VÂN TAY KẾ HOẠCH của 1 Số xe — dùng để phát hiện "kế hoạch đã đổi TRONG LÚC đang dội xuống".
// Hai người cùng sửa 1 xe (hoặc upload đè trong lúc người kia thêm DO): lượt chạy sau đọc kế hoạch
// TRƯỚC khi lượt kia ghi xong ⇒ chuyến dựng theo bản kế hoạch CŨ và đứng im như vậy (đo T2: 2/24 xe
// lệch số lượng). Kế hoạch trong DB vẫn đúng — chỉ bản dẫn xuất bị cũ, và không có gì tự sửa.
// Chốt: so vân tay TRƯỚC/SAU khi dội; khác nhau ⇒ dội lại đúng những xe đó (có chặn độ sâu).
type PlanFpRow = { group_code: string; do_no: string; export_date?: unknown; npp?: string | null; veh_type?: string | null; dvvt?: string | null; vehicle_model_id?: string | null }
function planFingerprints(rows: PlanFpRow[]): Map<string, string> {
  const byGc = new Map<string, string[]>()
  for (const r of rows) {
    const gc = String(r.group_code ?? ''); if (!gc) continue
    const a = byGc.get(gc) ?? []
    a.push([String(r.do_no ?? ''), String(parseExcelDate(r.export_date) ?? ''),
            String(r.npp ?? '').trim(), String(r.veh_type ?? '').trim(), String(r.dvvt ?? '').trim(), String(r.vehicle_model_id ?? '')].join('|'))
    byGc.set(gc, a)
  }
  const out = new Map<string, string>()
  for (const [gc, a] of byGc) out.set(gc, a.sort().join('#'))
  return out
}

// Xe còn DO chưa có dữ liệu VL06O → chuyến vẫn được sinh nhưng ở dạng CHỜ (user chốt 03/08).
// Giữ luôn 1 dòng kế hoạch mẫu của xe để dựng được chuyến vỏ khi CHƯA có DO nào có dữ liệu.
export type AwaitingGroup = { dos: string[]; plan: KhvcPlanRow }
async function buildKhvcByVehicle(khvcRows: KhvcPlanRow[]): Promise<{ byVehicle: Map<string, Record<string, any>[]>; missingDos: Set<string>; awaitingByGc: Map<string, AwaitingGroup> }> {
  const allDos = [...new Set(khvcRows.map(k => k.do_no))]
  // Nạp raw VL06O theo DO (.in chunk + phân trang) + Material (category + đơn vị)
  const raws = (await fetchAllByIdChunks(allDos, chunk => supabase.from('erp_outbound_orders')
    .select('od_number, od_item, material_code, qty_base, ship_to_code, ship_to_name, batch, pct_date_req, note_delivery, note_invoice, sync_status')
    .in('od_number', chunk).order('od_number')) as (ErpRawLine & { sync_status?: string | null })[])
    .filter(r => r.sync_status !== 'OBSOLETE')
  const rawByDo = new Map<string, ErpRawLine[]>()
  for (const r of raws) { const l = rawByDo.get(r.od_number) ?? []; l.push(r); rawByDo.set(r.od_number, l) }

  // Tra Material theo ĐÚNG mã có mặt trong raw (luật catalogue-payload) — CRUD 1 dòng kế hoạch
  // không phải kéo cả danh mục 2.7k mã mỗi lần replan; upload lớn cũng chỉ tra mã của file.
  const matCodes = [...new Set(raws.map(r => String(r.material_code ?? '').trim()).filter(Boolean))]
  const allMats = matCodes.length
    ? await fetchAllByIdChunks(matCodes, chunk => supabase.from('Material')
        .select('id, material_code, category, base_unit, entry_unit, units_per_carton, shelf_life_days')
        .in('material_code', chunk).order('id')) as ({ id: string; material_code: string; category: string | null; shelf_life_days: number | null } & MatUnitsQ)[]
    : []
  const matByCode = new Map(allMats.map(m => [String(m.material_code).trim(), m]))

  const byVehicle = new Map<string, Record<string, any>[]>()
  const missingDos = new Set<string>()
  const awaitingByGc = new Map<string, AwaitingGroup>()
  for (const k of khvcRows) {
    const lines = rawByDo.get(k.do_no)
    if (!lines || !lines.length) {
      missingDos.add(k.do_no)
      const a = awaitingByGc.get(k.group_code) ?? { dos: [], plan: k }
      if (!a.dos.includes(k.do_no)) a.dos.push(k.do_no)
      awaitingByGc.set(k.group_code, a)
      continue
    }
    const list = byVehicle.get(k.group_code) ?? []
    const whCode = k.group_code.split('_')[0]     // Mãkho = đoạn đầu Số xe (Mãkho_X_ddmmyy_stt)
    for (const ln of lines) {
      const mc = String(ln.material_code ?? '').trim()
      if (!mc) continue                            // dòng raw không có mã → bỏ (không thể thành item)
      const mat = mc ? matByCode.get(mc) : undefined
      const qtyBase = Number(ln.qty_base ?? 0)
      const sp = qtySplit(qtyBase, mat)            // base → thùng + hộp lẻ
      const header = [ln.note_delivery, ln.note_invoice].map(x => String(x ?? '').trim()).filter(Boolean).join(' | ')
      list.push({
        'Số xe': k.group_code,
        'Ngày xuất': k.export_date,
        'Kho xuất': whCode,
        'Loại kho': mat?.category ?? '',
        'DVVT': k.dvvt,
        'Delivery': k.do_no,
        'Tên NPP': k.npp || ln.ship_to_name || ln.ship_to_code || '',
        'Material': mc,
        // cartons_ordered = qty_base: mã có entry → Thùng×hệ_số + Hộp; mã không entry → chỉ Thùng
        'Thùng':   hasEntry(mat) ? sp.entry : qtyBase,
        'Hộp':     hasEntry(mat) ? sp.base  : 0,
        'Nhặt lẻ': 0,   // loose TÍNH AUTO theo pallet ở processVehicleGroups (trên qty base ĐÃ GỘP, chống thổi khi 1 mã nhiều dòng)
        'Loại xuất': k.veh_type,
        'Dòng xe con': k.vehicle_model_id ?? '',   // uuid vehicle_model — cấp xe, đọc ở groupRows[0] như DVVT
        'Ưu tiên': k.priority,
        'CS phụ trách': k.cs,
        'Note': k.note,
        'Thứ tự giao': k.stop_seq ?? null,   // 08/10 — đơn của chuyến (1 NPP) lấy số nhỏ nhất (`stopSeqOf`)
        'Shipto party': ln.ship_to_code ?? '',
        'HEADER TEXT': header,
        'Batch_Yêu cầu': ln.batch ?? '',
        '%Date_Yêu cầu': ln.pct_date_req ?? '',
        // Liên kết ngược dòng OD (Đợt 1): mỗi dòng raw = 1 od_ref; mergeNppRows gộp thành mảng cho od_refs của item
        __od_refs: [{ od_number: k.do_no, od_item: ln.od_item, qty_base: qtyBase }],
      })
    }
    byVehicle.set(k.group_code, list)
  }
  // Bỏ chuyến rỗng (mọi DO của nó đều thiếu material trong raw)
  for (const [gc, l] of byVehicle) if (!l.length) byVehicle.delete(gc)
  return { byVehicle, missingDos, awaitingByGc }
}

// ── REPLAN từ tab Kế hoạch xuất (user chốt 02/08): Xuất là KẾT QUẢ DẪN XUẤT — sửa/xóa/thêm dòng
// khvc_lines phải TỰ DỘI xuống chuyến, không bắt user up lại file. Gọi từ khvcController sau khi ghi raw.
// Tái dùng NGUYÊN derivation processVehicleGroups (res-facade bắt kết quả thay vì trả HTTP) — không
// chép lại luật gộp NPP/loose/merge-PAUSED. Hành xử per trạng thái chuyến (khớp 5 vùng):
//   PENDING/PAUSED chưa quét → ghi đè/merge như re-upload · ĐANG XUẤT/ĐÃ HT → skip + reconcile_task
//   (không tự đụng chuyến đang chạy — luật "auto chỉ khi chưa đụng") · group hết dòng → xóa chuyến
//   PENDING chưa quét, còn lại → task. Lỗi replan KHÔNG làm hỏng thao tác CRUD gốc (caller bọc try/catch).
export async function replanKhvcGroups(req: Request, groupCodes: string[], healDepth = 0, opts: { keepWork?: string[] } = {}): Promise<Record<string, unknown>> {
  const gcs = [...new Set(groupCodes.map(g => String(g ?? '').trim()).filter(Boolean))]
  if (!gcs.length) return { replanned: 0 }
  const actor = req.user?.name || 'KHVC-EDIT'
  const t = now()

  type KLine = { group_code: string; do_no: string; npp: string | null; veh_type: string | null; dvvt: string | null; priority: string | null; cs: string | null; note: string | null; export_date: string | null; sync_status: string | null; vehicle_model_id: string | null; stop_seq: number | null }
  const lines = (await fetchAllByIdChunks(gcs, chunk => supabase.from('khvc_lines')
    .select('group_code, do_no, npp, veh_type, dvvt, priority, cs, note, export_date, sync_status, vehicle_model_id, stop_seq')
    .in('group_code', chunk).order('id')) as KLine[])
    .filter(l => (l.sync_status ?? 'ACTIVE') !== 'OBSOLETE')
  const gcWithLines = new Set(lines.map(l => l.group_code))

  const report: Record<string, unknown>[] = []
  // 24/10 (rà chuỗi điều vận): lỗi từng phần (ngừng chuyến · lệnh VC · dựng chuyến) trước chỉ console.error ⇒ Xoá kế hoạch / đổi ngày báo xong
  // trong khi chuyến Xuất kho còn sống, lệnh VC còn giữ khung giờ. Gom vào `errors` — cửa gọi coi là replan_error, người bấm Thử lại.
  const errors: string[] = []
  const tasks: Record<string, unknown>[] = []
  const mkTask = (gdo: { id: string; group_code: string }, detail: string) => tasks.push({
    id: randomUUID(), gdo_id: gdo.id, group_code: gdo.group_code,
    change_type: 'KHVC_CHANGED', zone: 'Z3', action: 'NEEDS_REVIEW', status: 'OPEN',
    detail, actor, created_at: t, updated_at: t,
  })

  // (a) Group HẾT dòng kế hoạch → chuyến NGỪNG HOẠT ĐỘNG, KHÔNG xóa (user chốt 03/08:
  //     "chuyến hàng đó bên Xuất sẽ không bị xóa mà vào trạng thái không hoạt động, chỉ xem được
  //     info của nó — từ đó xem được lịch sử"). Kế hoạch có lại → applyAwaitingState mở lại.
  //     Tồn giữ chỗ (nhặt lẻ đã soạn) phải NHẢ ngay, không thì kẹt tồn trên một chuyến bất động.
  const events: OutboundEventInput[] = []
  const emptyGcs = gcs.filter(gc => !gcWithLines.has(gc))
  if (emptyGcs.length) {
    const gdos = await fetchAllByIdChunks(emptyGcs, c => supabase.from('GroupDeliveryOrder')
      .select('id, group_code, status, started_at, plan_dropped, warehouse_id').in('group_code', c).order('id')) as { id: string; group_code: string; status: string; started_at: string | null; plan_dropped: boolean; warehouse_id: string | null }[]
    // GOM TRUY VẤN theo LÔ, không lặp từng xe: điều vận bỏ cả ngày là chuyện thật (đo 03/08 —
    // bản lặp từng xe tốn ~0,23s/xe ⇒ 250 xe là chạm trần 60s của Vercel, chết giữa chừng).
    // 23/10 (user chốt "một khi bên Xuất đã quét / đã bắt đầu thì bên Xuất phải gỡ ra thì bên Kế hoạch mới xoá được"): BỎ đường "bàn rút xe
    // đang có hàng" của 17/10 (`forceDrop` — chuyến ngừng giữ hàng + việc PLAN_PULLED). Cửa xoá của bàn ghép xe nay CHẶN trước khi gọi tới đây
    // nếu chuyến đã bắt đầu / đã quét / giữ nhặt lẻ; ở đây chỉ còn lưới cho đường khác (tab Kế hoạch xuất): chuyến đang làm không tự ngừng, chỉ việc.
    const openOnes = gdos.filter(g => (g.status === 'PENDING' || g.status === 'PAUSED') && !g.plan_dropped)
    for (const g of gdos) {
      if (g.status === 'COMPLETED' || g.status === 'IN_PROGRESS') {
        mkTask(g, `Kế hoạch xuất đã XÓA HẾT dòng của chuyến nhưng chuyến đang ${g.status === 'COMPLETED' ? 'ĐÃ HOÀN THÀNH' : 'ĐANG XUẤT'} — chỉ đối soát/xử tay.`)
        report.push({ group_code: g.group_code, action: 'task', reason: g.status })
      } else if (g.plan_dropped) report.push({ group_code: g.group_code, action: 'already_dropped' })
    }
    if (openOnes.length) {
      const allDos = await fetchAllByIdChunks(openOnes.map(g => g.id), c => supabase.from('OutboundDelivery')
        .select('id, gdo_id').in('gdo_id', c).order('id')) as { id: string; gdo_id: string }[]
      const gdoByDo = new Map((allDos ?? []).map(d => [d.id, d.gdo_id]))
      const allItems = allDos.length
        ? await fetchAllByIdChunks(allDos.map(d => d.id), c => supabase.from('OutboundItem')
            .select('id, do_id, cartons_scanned').in('do_id', c).order('id')) as { id: string; do_id: string; cartons_scanned: number }[]
        : []
      const scannedGdos = new Set<string>()
      for (const it of (allItems ?? [])) if (Number(it.cartons_scanned) > 0) {
        const gid = gdoByDo.get(it.do_id); if (gid) scannedGdos.add(gid)
      }
      // Đang GIỮ HÀNG NHẶT LẺ (soạn chưa xác nhận — cartons_scanned chưa tăng nên lọt lưới trên):
      // hàng vật lý đã ở vị trí chờ, KHÔNG tự ngừng + tự nhả (user chốt 05/08) — task để gỡ trả tay.
      const looseHeld = await looseHeldGdoIds(openOnes.map(g => g.id))
      // Pallet đã HẠ / ĐƯA RA theo Việc cần làm mà chưa quét: hàng thật đang ở bãi — cũng là "kho đã làm", không tự ngừng (15/12, OUT-19)
      const loweredHeld = new Set<string>()
      {
        const pausedIds = new Set(openOnes.filter(g => g.status === 'PAUSED').map(g => g.id))
        const held = await heldWorkByItem(allItems.filter(i => pausedIds.has(gdoByDo.get(i.do_id) ?? '')).map(i => i.id))
        for (const i of allItems) if (held.has(i.id)) { const gid = gdoByDo.get(i.do_id); if (gid) loweredHeld.add(gid) }
      }
      const toDrop = openOnes.filter(g => !scannedGdos.has(g.id) && !looseHeld.has(g.id) && !loweredHeld.has(g.id))
      for (const g of openOnes.filter(g => loweredHeld.has(g.id) && !scannedGdos.has(g.id) && !looseHeld.has(g.id))) {
        mkTask(g, 'Kế hoạch xuất đã XÓA HẾT dòng của chuyến nhưng kho ĐÃ HẠ HÀNG chờ quét — hoàn tác ở Việc cần làm (trả pallet về ô) rồi xử tay (chuyến không tự ngừng).')
        report.push({ group_code: g.group_code, action: 'task', reason: 'đã hạ hàng' })
      }
      for (const g of openOnes.filter(g => scannedGdos.has(g.id))) {
        mkTask(g, 'Kế hoạch xuất đã XÓA HẾT dòng của chuyến nhưng chuyến ĐÃ CÓ HÀNG QUÉT — xác nhận trả hàng rồi xử tay (chuyến không tự xóa).')
        report.push({ group_code: g.group_code, action: 'task', reason: 'đã quét' })
      }
      for (const g of openOnes.filter(g => looseHeld.has(g.id) && !scannedGdos.has(g.id))) {
        mkTask(g, 'Kế hoạch xuất đã XÓA HẾT dòng của chuyến nhưng chuyến ĐANG GIỮ HÀNG NHẶT LẺ ở vị trí chờ — gỡ trả hàng nhặt lẻ trên chuyến rồi xử tay (chuyến không tự ngừng).')
        report.push({ group_code: g.group_code, action: 'task', reason: 'đang giữ nhặt lẻ' })
      }
      if (toDrop.length) {
        const dropIds = new Set(toDrop.map(g => g.id))
        const doIds = (allDos ?? []).filter(d => dropIds.has(d.gdo_id)).map(d => d.id)
        await releaseScansForDOs(doIds)   // nhả tồn nhặt lẻ đã giữ chỗ (chuyến bất động không được ôm tồn)
        for (let i = 0; i < toDrop.length; i += 300) {
          const { error } = await supabase.from('GroupDeliveryOrder')
            // nhả cửa: suất cửa tính theo status, chuyến Tạm dừng bị ngừng mà còn trỏ cửa là cửa đầy mãi
            .update({ plan_dropped: true, plan_dropped_at: t, awaiting_sap: false, awaiting_dos: null, dock_location_id: null, dock_assigned_at: null, updated_by: actor, updated_at: t })
            .in('id', toDrop.slice(i, i + 300).map(g => g.id))
          if (error) errors.push(`ngừng chuyến Xuất kho: ${error.message}`)
        }
        // Việc lấy hàng của chuyến đã ngừng hết hiệu lực — không thì bảng Cần hạ vẫn chỉ xe nâng đi lấy hàng cho xe đã bỏ
        await mapLimit(toDrop.filter(g => g.status === 'PAUSED'), 6, g => cancelGdoTasks(g.id, 'PLAN_DROPPED', actor))
        for (const g of toDrop) {
          events.push({ group_code: g.group_code, gdo_id: g.id, event_type: 'PLAN_VEHICLE_DROPPED', source: 'PLAN', actor,
            detail: 'Kế hoạch xuất không còn dòng nào cho Số xe này — chuyến ngừng hoạt động (giữ lại để tra cứu, không xóa)' })
          report.push({ group_code: g.group_code, action: 'plan_dropped', reason: 'kế hoạch không còn dòng nào' })
        }
      }
    }
  }

  // (b) Group còn dòng → re-derive nguyên bộ luật upload (ghi đè PENDING, merge PAUSED, skip đang chạy)
  let derive: Record<string, unknown> | null = null
  const replanGcs = gcs.filter(gc => gcWithLines.has(gc))
  if (replanGcs.length) {
    const khvcRows: KhvcPlanRow[] = lines.filter(l => replanGcs.includes(l.group_code)).map(l => ({
      group_code: l.group_code, do_no: l.do_no, npp: l.npp ?? '', export_date: l.export_date,
      veh_type: l.veh_type ?? '', dvvt: l.dvvt ?? '', priority: l.priority ?? '', cs: l.cs ?? '', note: l.note ?? '',
      vehicle_model_id: l.vehicle_model_id ?? null, stop_seq: l.stop_seq ?? null,
    }))
    const { byVehicle, missingDos, awaitingByGc } = await buildKhvcByVehicle(khvcRows)
    if (missingDos.size) {
      // DO chưa có trong VL06O: xe dính DO đó KHÔNG dựng dòng hàng (all-or-nothing per chuyến),
      // nhưng vẫn giữ/tạo chuyến ở dạng CHỜ — applyAwaitingState lo phần đó bên trong derive.
      for (const gc of awaitingByGc.keys()) byVehicle.delete(gc)
      report.push({ action: 'awaiting_missing_do', groups: [...awaitingByGc.keys()], missing_dos: [...missingDos] })
    }
    if (byVehicle.size || awaitingByGc.size) {
      // res-facade: bắt status+payload của processVehicleGroups thay vì trả thẳng HTTP.
      // req truyền NGUYÊN (cần req.user cho scope guard); các route CRUD không có ?preflight nên chạy thật.
      const facade = resFacade()
      await processVehicleGroups(req, facade as unknown as Response, byVehicle, undefined, undefined, true, undefined, awaitingByGc, undefined, planFingerprints(lines), healDepth, opts.keepWork?.length ? new Set(opts.keepWork) : undefined)
      derive = { status: facade.statusCode, ...(typeof facade.payload === 'object' && facade.payload ? facade.payload as Record<string, unknown> : { raw: facade.payload }) }
      {
        // dựng chuyến bị từ chối (derive.status ≥ 400) KHÔNG gom ở đây — cửa Xác nhận / Lưu có luật riêng (derive_failed + gỡ lại)
        const dp = facade.payload as { data?: { tms_plan?: { errors?: string[] } }; tms_plan?: { errors?: string[] } } | null
        errors.push(...(dp?.data?.tms_plan?.errors ?? dp?.tms_plan?.errors ?? []))
      }
      // Chuyến bị skip (đang xuất/đã hoàn thành) → kế hoạch đổi mà chuyến không nhận được → task.
      // ok() bọc payload {success,data} → created nằm ở data.created
      const pl = facade.payload as { created?: unknown; data?: { created?: unknown } } | null
      const createdArr = ((pl?.data?.created ?? pl?.created ?? []) as { group_code: string; id?: string; skipped?: boolean; reason?: string }[])
      for (const c of createdArr) {
        if (!c.skipped || !c.reason || /phi hàng hóa/.test(c.reason)) continue
        const { data: g } = await supabase.from('GroupDeliveryOrder').select('id, group_code').eq('group_code', c.group_code).maybeSingle()
        if (g) mkTask(g as { id: string; group_code: string }, `Kế hoạch xuất đổi nhưng chuyến ${c.reason} — không tự áp; đối chiếu rồi xử tay (Tạm dừng chuyến rồi sửa lại kế hoạch nếu cần áp).`)
      }
    }
  }

  if (tasks.length) {
    const { error } = await supabase.from('reconcile_tasks').insert(tasks)
    if (error) console.error('[replanKhvcGroups] ghi reconcile_tasks:', error.message)
  }
  if (replanGcs.length) { try { await closeAddedLineTasks(replanGcs, actor) } catch (e) { errors.push(`đóng việc "SAP thêm dòng": ${e instanceof Error ? e.message : String(e)}`) } }
  await logOutboundEvents(events)
  // Xe bị bỏ khỏi kế hoạch KHÔNG đi qua derive (không có dòng nào) → phải gọi đồng bộ riêng để
  // lệnh vận chuyển ngừng hiệu lực + NHẢ khung giờ cho xe khác (user chốt 03/08).
  let tmsDrop: Awaited<ReturnType<typeof syncTmsPlanFromKhvc>> | null = null
  if (emptyGcs.length) {
    try { tmsDrop = await syncTmsPlanFromKhvc(req, emptyGcs); errors.push(...tmsDrop.errors) }
    catch (e) { console.error('[replanKhvcGroups] nhả khung giờ xe bị bỏ:', e); errors.push(`ngừng lệnh VC + nhả khung giờ: ${e instanceof Error ? e.message : String(e)}`) }
  }
  const swept = await sweepOrphanDeliveries([...new Set(lines.map(l => l.do_no).filter(Boolean))])
  return { replanned: replanGcs.length, deleted_or_tasked: report, derive, tasks: tasks.length, ...(tmsDrop ? { tms_plan_drop: tmsDrop } : {}), ...(swept ? { orphan_dos_cleaned: swept } : {}), ...(errors.length ? { errors } : {}) }
}

/** Việc "SAP thêm dòng" tự đóng khi chuyến vừa dựng lại ĐÃ mang dòng đó — dù do ai dựng (Áp SAP · nạp lại SAP · Lưu ở bàn ghép xe). Không đóng thì cổng
 *  SAP chặn Hoàn thành chuyến vì một việc đã xong. Dựng lại chuyến chưa bắt đầu sinh id chuyến mới ⇒ việc trỏ theo id đang sống. */
async function closeAddedLineTasks(gcs: string[], actor: string): Promise<void> {
  const open = (await fetchAllByIdChunks(gcs, c => supabase.from('reconcile_tasks').select('id, group_code, gdo_id, od_number, od_item').eq('change_type', 'LINE_ADDED').eq('status', 'OPEN').in('group_code', c).order('id'))) as { id: string; group_code: string; gdo_id: string | null; od_number: string; od_item: string }[]
  if (!open.length) return
  const on = new Map((await deliveriesByDo(open.map(t => t.od_number))).map(d => [d.do_id, d]))
  const has = new Map<string, string>()   // Số xe | DO | dòng → id chuyến đang mang
  for (const i of await itemsByOds(open.map(t => t.od_number))) { const d = on.get(i.do_id); if (d) for (const r of i.od_refs ?? []) has.set(`${d.group_code}|${r.od_number}|${r.od_item}`, d.gdo_id) }
  await mapLimit(open, 6, async t => {
    const gdoId = has.get(`${t.group_code}|${t.od_number}|${t.od_item}`)
    if (!gdoId) return
    const { error } = await supabase.from('reconcile_tasks').update({ status: 'RESOLVED', resolution: 'apply', gdo_id: gdoId, resolved_by: actor, resolved_at: now(), updated_at: now() }).eq('id', t.id).eq('status', 'OPEN')
    if (error) throw new Error(error.message)
    if (t.gdo_id) clearSapIssueCache(t.gdo_id)
    clearSapIssueCache(gdoId)
  })
}

/** DỘI XUỐNG CHUYẾN sau khi dòng DO SAP đổi / thêm — MỘT chỗ cho ba cửa ghi sổ DO: nạp ZSD02 · nạp VL06O · thêm tay (16/12, SAP-14: hai cửa sau
 *  từng không dội gì nên dòng SAP thêm không bao giờ tới chuyến).
 *  24/10 (rà chuỗi điều vận): reconcile chỉ vá dòng hàng ĐÃ CÓ của chuyến; dòng mới không vào, lệnh VC giữ pallet / tấn cũ. Số xe chưa bắt đầu / tạm
 *  dừng ⇒ dựng lại dòng hàng theo dữ liệu hiện tại, giữ phần kho đã làm; chuyến đang xuất / đã xong không dựng lại (kho đang cầm) — lệnh VC cập nhật
 *  số, dòng THÊM thành việc ở Cần xử lý (`reportAddedLines`). Lỗi không làm hỏng thao tác ghi sổ: trả `chain_error` để màn báo. */
export async function chainSapLineChanges(req: Request, touchedOds: string[], addedKeys: OdKey[], actor: string): Promise<{ chain: { replanned: number; tms_updated: number } | null; chain_error: string | null; added_tasks: number }> {
  const ods = [...new Set(touchedOds.filter(Boolean))]
  const errs: string[] = []
  let chain: { replanned: number; tms_updated: number } | null = null, added_tasks = 0
  if (!ods.length) return { chain, chain_error: null, added_tasks }
  try {
    const kl = (await fetchAllByIdChunks(ods, c => supabase.from('khvc_lines').select('group_code').in('do_no', c).neq('sync_status', 'OBSOLETE').order('group_code'))) as { group_code: string }[]
    const gcs = [...new Set(kl.map(k => k.group_code).filter(Boolean))]
    if (gcs.length) {
      const gd = (await fetchAllByIdChunks(gcs, c => supabase.from('GroupDeliveryOrder').select('group_code, status, plan_dropped').in('group_code', c).order('group_code'))) as { group_code: string; status: string; plan_dropped: boolean | null }[]
      const open = gd.filter(g => !g.plan_dropped && (g.status === 'PENDING' || g.status === 'PAUSED')).map(g => g.group_code)
      const rest = gd.filter(g => !g.plan_dropped && !open.includes(g.group_code)).map(g => g.group_code)
      const CAP = 150   // ~0,2 s / xe — nạp quá đông xe một lượt thì phần dư người bấm Thử lại ở Điều vận
      const rp = open.length ? await replanKhvcGroups(req, open.slice(0, CAP)) : null
      const tms = rest.length ? await syncTmsPlanFromKhvc(req, rest) : null
      errs.push(...(((rp?.errors as string[] | undefined) ?? [])), ...(tms?.errors ?? []))
      // dựng chuyến bị TỪ CHỐI (mã chưa khai, thiếu loại xe…) là chuyến chưa nhận gì — phải nói ra, không im lặng (C5)
      const dv = rp?.derive as { status?: number; error?: { message?: string } } | null | undefined
      if (dv?.status && dv.status >= 400) errs.push(`dựng chuyến Xuất kho: ${dv.error?.message ?? `lỗi ${dv.status}`}`)
      if (open.length > CAP) errs.push(`${open.length - CAP} Số xe chưa dội (vượt ${CAP} xe một lượt) — vào Điều vận bấm Thử lại / mở kế hoạch ngày đó`)
      chain = { replanned: Math.min(open.length, CAP), tms_updated: tms?.updated ?? 0 }
    }
  } catch (e) { errs.push(e instanceof Error ? e.message : String(e)); console.error('[chainSapLineChanges] dội chuyến theo SAP đổi:', e) }
  try { const al = await reportAddedLines(addedKeys, { actor }); added_tasks = al.review + al.recon }
  catch (e) { errs.push(`báo dòng SAP thêm: ${e instanceof Error ? e.message : String(e)}`); console.error('[chainSapLineChanges] dòng SAP thêm:', e) }
  return { chain, chain_error: errs.length ? errs.join(' · ') : null, added_tasks }
}

// DỌN DO MỒ CÔI (probe 02/08 C5b): replan/upload trên chuyến PENDING = XÓA chuyến cũ rồi TẠO lại.
// Hai lượt chạy song song trên cùng Số xe (2 người bấm "Đổi ngày", hoặc đổi ngày + upload cùng lúc)
// thì lượt B có thể ghi DO gắn vào chuyến mà lượt A vừa xóa → OutboundDelivery trỏ GDO không còn.
// Rác này không hiện ở màn nào (list đi từ chuyến) nhưng vẫn giữ OutboundItem/od_refs → nhiễu đối chiếu SAP.
// Tự chữa: chỉ xóa DO mà GDO của nó KHÔNG CÒN TỒN TẠI (an toàn tuyệt đối — không đụng dữ liệu sống).
async function sweepOrphanDeliveries(doNos: string[]): Promise<number> {
  if (!doNos.length) return 0
  const dos = await fetchAllByIdChunks(doNos, c => supabase.from('OutboundDelivery')
    .select('id, gdo_id').in('delivery_code', c).order('id')) as { id: string; gdo_id: string | null }[]
  if (!dos.length) return 0
  const gdoIds = [...new Set(dos.map(d => d.gdo_id).filter(Boolean) as string[])]
  const alive = new Set<string>()
  for (let i = 0; i < gdoIds.length; i += 300) {
    const { data } = await supabase.from('GroupDeliveryOrder').select('id').in('id', gdoIds.slice(i, i + 300))
    for (const g of ((data ?? []) as { id: string }[])) alive.add(g.id)
  }
  const orphanIds = dos.filter(d => !d.gdo_id || !alive.has(d.gdo_id)).map(d => d.id)
  if (!orphanIds.length) return 0
  console.warn(`[sweepOrphanDeliveries] dọn ${orphanIds.length} DO mồ côi (chuyến đã bị xóa khi replan đua)`)
  const items = await fetchAllByIdChunks(orphanIds, c => supabase.from('OutboundItem')
    .select('id').in('do_id', c).order('id')) as { id: string }[]
  const itemIds = items.map(i => i.id)
  for (let i = 0; i < itemIds.length; i += 300)
    await supabase.from('OutboundScanEntry').delete().in('item_id', itemIds.slice(i, i + 300))
  for (let i = 0; i < orphanIds.length; i += 300) {
    const c = orphanIds.slice(i, i + 300)
    await supabase.from('OutboundItem').delete().in('do_id', c)
    await supabase.from('OutboundDelivery').delete().in('id', c)
  }
  return orphanIds.length
}

// Upload KHVC (kế hoạch điều vận, tự soạn) → JOIN raw VL06O theo DO → reshape về row-shape file gộp
// → processVehicleGroups (tái dùng nguyên logic re-upload). Số lượng = BASE từ VL06O.Actual.
export async function uploadKhvc(req: Request, res: Response) {
  try {
    if (!req.file) return fail(res, 'Không có file upload', 400)
    const wb = readWorkbookSafe(req.file.buffer)
    if (!wb) return fail(res, BAD_EXCEL_MSG, 400)
    const ws = wb.Sheets[wb.SheetNames[0]]   // SHEET ĐẦU TIÊN (chốt user)
    // Trải ô GỘP trước khi đọc: file điều vận hay gộp ô "Số xe" cho nhiều DO của cùng một xe, mà ô
    // gộp chỉ mang giá trị ở dòng đầu ⇒ các DO còn lại mất Số xe và bị bỏ ÂM THẦM ở vòng dưới.
    const mergedFilled = expandMergedCells(ws)
    const rows = XLSX.utils.sheet_to_json<Record<string, any>>(ws, { defval: '' })
    if (!rows.length) return fail(res, 'File KHVC trống hoặc không đúng định dạng', 400)

    type KRow = { group_code: string; do_no: string; npp: string; export_date: any; veh_type: string; dvvt: string; priority: string; cs: string; note: string; booking_category: string; vehicle_sap: string; vehicle_model_id: string | null; raw: Record<string, any> }
    const khvcRows: KRow[] = []
    const allDos = new Set<string>()
    // Dòng BỊ BỎ (thiếu Số xe hoặc DO) phải ĐẾM ĐƯỢC và báo ra, không bỏ im lặng: người nạp đang
    // tin cả file đã vào. Số dòng Excel = index + 2 (1 dòng tiêu đề, đếm từ 1) để chỉ đúng chỗ sửa.
    const droppedRows: string[] = []
    // Trùng (Số xe, DO) NGAY TRONG FILE: upsert 2 dòng cùng khóa trong MỘT câu → Postgres 21000
    // ("ON CONFLICT ... cannot affect row a second time") ⇒ kiểm-trước XANH rồi bấm Xác nhận ăn 500.
    // Và kể cả không nổ thì dòng lặp cũng bị cộng số lượng HAI LẦN vào chuyến. Theo chuẩn upload của
    // dự án: tự GỘP (dòng sau thắng) + cảnh báo, chứ không chặn cả file.
    const byKey = new Map<string, KRow>()       // `${gc}__${do}` → dòng (lần sau ĐÈ lần trước)
    const dupKeys: string[] = []
    for (const [idx, r] of rows.entries()) {
      const gc = String(r['Số xe'] ?? r['So xe'] ?? '').trim()
      const doNo = String(r['DO'] ?? r['Delivery'] ?? '').trim()
      if (!gc || !doNo) {
        // dòng trống hoàn toàn (Excel hay để dòng thừa cuối bảng) thì bỏ qua im lặng, không báo oan
        if (Object.values(r).some(v => String(v ?? '').trim())) droppedRows.push(
          `dòng ${idx + 2}${gc ? ` (Số xe ${gc}, thiếu DO)` : doNo ? ` (DO ${doNo}, thiếu Số xe)` : ''}`)
        continue
      }
      allDos.add(doNo)
      const key = `${gc}__${doNo}`
      if (byKey.has(key)) dupKeys.push(`${gc}/${doNo}`)
      byKey.set(key, {
        group_code: gc, do_no: doNo,
        npp: String(r['Tên NPP'] ?? '').trim(),
        export_date: r['Ngày xuất'],
        veh_type: String(r['Loại xe'] ?? '').trim(),
        dvvt: String(r['DVVT'] ?? '').trim(),
        priority: String(r['Ưu tiên'] ?? r['Uu tien'] ?? '').trim(),
        cs: String(r['CS phụ trách'] ?? r['CS phu trach'] ?? '').trim(),
        note: String(r['Note'] ?? r['Ghi chú'] ?? '').trim(),
        // CỬA đặt lịch (user chốt 03/08) — 1 Số xe chỉ 1 giá trị, validate ngay dưới.
        // Nhận cả biến thể tiêu đề hay gặp: có dấu * (đánh dấu bắt buộc), không dấu tiếng Việt.
        booking_category: String(r['Loại kho booking'] ?? r['Loại kho booking *'] ?? r['Loai kho booking']
          ?? r['Loai kho booking *'] ?? r['Cửa booking'] ?? r['Cua booking'] ?? '').trim(),
        // DÒNG XE CON (23/09) — cột TÙY CHỌN mang mã SAP 9100000xx (đúng chữ "Mã xe SAP" của bảng cước); resolve → id ở dưới
        vehicle_sap: String(r['Mã xe SAP'] ?? r['Ma xe SAP'] ?? r['Dòng xe con'] ?? r['Dong xe con'] ?? '').replace(/\.0$/, '').trim(),
        vehicle_model_id: null,
        raw: r,
      })
    }
    khvcRows.push(...byKey.values())
    if (!khvcRows.length) return fail(res, 'Không tìm thấy cột "Số xe"/"DO" hoặc dữ liệu trống', 400)

    // ── PREFLIGHT: cảnh báo TRƯỚC khi sinh chuyến — ngày/Số xe này đã có chuyến? VL06O đã mới chưa?
    // KHÔNG return ở đây nữa (29/07): tính số liệu rủi ro rồi CHẠY TIẾP để kiểm luôn từng chuyến/dòng
    // (processVehicleGroups sẽ trả báo cáo chuẩn). Toàn bộ nhánh preflight KHÔNG ghi gì: tầng raw
    // khvc_lines bị bỏ qua bên dưới, reshape chỉ ĐỌC erp_outbound_orders + Material.
    const preflightExtra: PreflightExtra[] = []
    if (isPreflight(req)) {
      const gcs = [...new Set(khvcRows.map(k => k.group_code))]
      const existGdos = await fetchAllByIdChunks(gcs, chunk => supabase.from('GroupDeliveryOrder')
        .select('status').in('group_code', chunk).order('id')) as { status: string }[]
      const trips = { total: (existGdos ?? []).length, in_progress: 0, completed: 0, pending: 0, paused: 0 }
      for (const g of (existGdos ?? [])) {
        if (g.status === 'IN_PROGRESS') trips.in_progress++
        else if (g.status === 'COMPLETED') trips.completed++
        else if (g.status === 'PAUSED') trips.paused++
        else trips.pending++
      }
      // VL06O đồng bộ lần cuối lúc nào (DO thiếu tính ở dưới, theo ĐÚNG luật derive — lọc dòng OBSOLETE)
      const rawDos = await fetchAllByIdChunks([...allDos], chunk => supabase.from('erp_outbound_orders')
        .select('od_number, updated_at').in('od_number', chunk).order('od_number')) as { od_number: string; updated_at: string }[]
      const lastSynced = (rawDos ?? []).reduce<string | null>((mx, r) => (!mx || r.updated_at > mx ? r.updated_at : mx), null)

      // DO trong file đã nằm trong CHUYẾN SỐNG mang Số xe KHÁC (quy ước đơn rớt 22/07: kho chuyển ngày,
      // KHÔNG gửi lại KH — gửi lại dưới Số xe MỚI sẽ sinh chuyến TRÙNG DO → kế hoạch double). Cảnh báo, chưa chặn.
      const fileGcByDo = new Map<string, Set<string>>()
      for (const k of khvcRows) { const s = fileGcByDo.get(k.do_no) ?? new Set<string>(); s.add(k.group_code); fileGcByDo.set(k.do_no, s) }
      const crossTrip = new Set<string>()
      for (const [d, s] of fileGcByDo) if (s.size > 1) crossTrip.add(`${d} → ${s.size} Số xe ngay trong file`)
      for (const o of await deliveriesByDo(allDos)) {
        if (o.status === 'COMPLETED') continue   // chuyến sống = PENDING / IN_PROGRESS / PAUSED
        for (const d of o.dos) if (fileGcByDo.has(d) && !fileGcByDo.get(d)!.has(o.group_code)) crossTrip.add(`${d} → đang ở xe ${o.group_code}`)
      }
      const crossArr = [...crossTrip]

      preflightExtra.push(
        { label: 'Số DO trong file', value: allDos.size },
        // 3 ô dưới là các thứ TRƯỚC ĐÂY XẢY RA ÂM THẦM — người nạp không có cách nào biết
        ...(mergedFilled ? [{ label: 'Ô GỘP đã trải ra', value: `${mergedFilled} ô (giữ nguyên file gốc)` }] : []),
        ...(droppedRows.length ? [{ label: 'Dòng BỊ BỎ (thiếu Số xe/DO)',
          value: `${droppedRows.length}: ${droppedRows.slice(0, 3).join(' · ')}${droppedRows.length > 3 ? '…' : ''}`, warn: true }] : []),
        ...(dupKeys.length ? [{ label: 'Dòng TRÙNG (Số xe + DO) đã gộp',
          value: `${dupKeys.length}: ${dupKeys.slice(0, 3).join(' · ')}${dupKeys.length > 3 ? '…' : ''}`, warn: true }] : []),
        { label: 'VL06O đồng bộ lúc', value: lastSynced
            ? new Date(lastSynced).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false })
            : 'CHƯA có dữ liệu raw', warn: !lastSynced },
        ...(trips.total ? [{ label: 'Số xe trong file ĐÃ có chuyến', value: trips.total, warn: true }] : []),
        ...(trips.in_progress ? [{ label: 'Trong đó ĐANG XUẤT (sẽ bỏ qua)', value: trips.in_progress, warn: true }] : []),
        ...(trips.completed ? [{ label: 'Trong đó ĐÃ HOÀN THÀNH (sẽ bỏ qua)', value: trips.completed, warn: true }] : []),
        // (DO chưa có trong VL06O tính Ở DƯỚI theo đúng luật derive — lọc dòng OBSOLETE)
        ...(crossArr.length ? [{ label: 'DO đang ở Số xe khác', value: `${crossArr.length}: ${crossArr.slice(0, 3).join(' · ')}${crossArr.length > 3 ? '…' : ''}`, warn: true }] : []),
      )
      // CHẠY TIẾP (không return) → kiểm tiếp từng chuyến ở processVehicleGroups
    }

    // ── SCOPE KHO phải gác TRƯỚC khi ghi tầng raw ──
    // Guard kho/loại vốn nằm trong processVehicleGroups (gọi ở CUỐI hàm) nhưng khvc_lines đã upsert
    // NGAY dưới đây ⇒ verify 26/07: user kho A up file mang Số xe của kho B → chuyến bị 400 nhưng
    // kế hoạch raw kho B ĐÃ bị đè + mất cờ manual_edited_at. Chặn ngay từ đầu (all-or-nothing).
    {
      const scope = scopeWhIds(req)
      if (scope !== null) {
        const whCodes = [...new Set(khvcRows.map(k => k.group_code.split('_')[0]).filter(Boolean))]
        const { data: whRows } = await supabase.from('Warehouse').select('id, code').in('code', whCodes)
        const idByCode = new Map(((whRows ?? []) as { id: string; code: string }[]).map(w => [w.code, w.id]))
        const outside = whCodes.filter(c => { const id = idByCode.get(c); return id && !scope.includes(id) })
        if (outside.length)
          return fail(res, `Ngoài phạm vi kho — file chứa Số xe của kho: ${outside.join(', ')}`, 403)
      }
    }

    // ── LOẠI KHO BOOKING: bắt buộc + 1 Số xe CHỈ 1 loại (user chốt 03/08 "làm khóa cứng") ──
    // Xe chở lẫn FG01+PM01+FG02 chỉ đậu MỘT cửa; để picker gộp khung của mọi loại xe chở = nguy cơ
    // đặt SAI CỬA. Cửa KHÔNG suy diễn được (không phải cứ loại hạng cao nhất — có xe giữ nốt FG02),
    // nên kế hoạch phải KHAI. Gác ALL-OR-NOTHING và gác TRƯỚC khi ghi raw: file sai thì không được
    // để lại nửa vời (cùng lý do khối scope kho ở trên).
    //
    // BÁO LỖI THEO TỪNG SỐ XE, đi qua ĐÚNG khuôn báo cáo "kiểm trước khi ghi" (user 03/08: một dòng
    // chữ dài gộp hết vấn đề thì không đọc được) → dialog hiện BẢNG "Ở đâu · Vấn đề" + chip lọc +
    // tải lỗi ra Excel như mọi upload khác. Trả `fail()` chuỗi ở đây là ĐI TẮT qua khuôn đó.
    // Dòng ĐANG CÓ của các Số xe trong file — nạp SỚM (trước khối gác) để dùng cho CẢ 2 việc:
    // (a) gác "file khai cửa khác dòng cũ còn lại" ngay ở pha kiểm-trước, (b) giữ id cũ khi upsert.
    // Nạp 1 lần dùng 2 chỗ — đừng hỏi DB hai lượt cho cùng một tập dòng.
    const khActor = req.user?.name || null
    const khGcs = [...new Set(khvcRows.map(k => k.group_code))]
    const priorKh = await fetchAllByIdChunks(khGcs, chunk => supabase.from('khvc_lines')
      .select('id, group_code, do_no, booking_category, sync_status, source').in('group_code', chunk)
      .order('id')) as { id: string; group_code: string; do_no: string; booking_category: string | null; sync_status: string | null; source: string | null }[]
    const khIdByKey = new Map((priorKh ?? []).map(k => [`${k.group_code}__${k.do_no}`, k.id]))

    {
      const { data: whTypeRows } = await supabase.from('LookupValue').select('value').eq('type', 'warehouse_type')
      const validByUpper = new Map(((whTypeRows ?? []) as { value: string }[])
        .map(v => [String(v.value).trim().toUpperCase(), String(v.value).trim()]))
      const hopLe = [...validByUpper.values()].join(' · ')
      const allGcs = new Set(khvcRows.map(k => k.group_code))
      const byGc = new Map<string, Set<string>>()
      const blankGcs = new Set<string>()
      for (const k of khvcRows) {
        if (!k.booking_category) { blankGcs.add(k.group_code); continue }
        const set = byGc.get(k.group_code) ?? new Set<string>()
        set.add(k.booking_category.toUpperCase())
        byGc.set(k.group_code, set)
      }
      // 1 dòng lỗi = 1 (Số xe · vấn đề) để lên bảng; giữ đúng quy ước "<ở đâu> — <vấn đề>"
      const perGc = new Map<string, string[]>()
      const addErr = (gc: string, msg: string) => perGc.set(gc, [...(perGc.get(gc) ?? []), msg])
      for (const k of khvcRows) { const p = dayCellProblem(k.export_date); if (p) addErr(k.group_code, `DO ${k.do_no}: Ngày xuất ${p}`) }
      for (const gc of blankGcs)
        if (!byGc.has(gc)) addErr(gc, `thiếu "Loại kho booking" (bắt buộc) — hợp lệ: ${hopLe}`)
        else addErr(gc, `có dòng bỏ trống "Loại kho booking" — mọi dòng của 1 Số xe phải cùng 1 loại`)
      for (const [gc, s] of byGc) {
        if (s.size > 1) addErr(gc, `khai ${s.size} loại kho booking khác nhau (${[...s].join(' + ')}) — 1 Số xe chỉ được 1 loại (xe chỉ đậu 1 cửa)`)
        for (const v of s) {
          if (!validByUpper.has(v)) addErr(gc, `Loại kho booking "${v}" không có trong danh mục — hợp lệ: ${hopLe}`)
          else if (!categoryAllowed(req, validByUpper.get(v)!)) addErr(gc, `Loại kho booking "${validByUpper.get(v)}" ngoài phạm vi loại kho của bạn`)
        }
      }
      // ⭐ File chỉ chứa MỘT PHẦN số DO của xe: dòng cũ KHÔNG có trong file vẫn ở lại với cửa cũ,
      // nên "trong file thống nhất" CHƯA đủ — trạng thái SAU KHI GHI mới là thứ phải hợp lệ.
      // Thiếu phép gác này thì kiểm-trước báo xanh, user bấm Xác nhận rồi ăn 500 từ trigger DB
      // (đo thật 04/08: preflight will_write=2 → ghi thật HTTP 500 "Lỗi hệ thống") — vừa mất niềm
      // tin vào pha kiểm-trước, vừa đẩy 5xx vào telemetry mà không ai biết vì sao.
      const fileKeys = new Set(khvcRows.map(k => `${k.group_code}__${k.do_no}`))
      const survivorCat = new Map<string, { cat: string; do_no: string }>()
      for (const p of (priorKh ?? [])) {
        if (p.sync_status === 'OBSOLETE' || !p.booking_category) continue
        if (fileKeys.has(`${p.group_code}__${p.do_no}`)) continue          // dòng này sẽ bị file ghi đè
        if (!survivorCat.has(p.group_code)) survivorCat.set(p.group_code, { cat: p.booking_category, do_no: p.do_no })
      }
      for (const [gc, s] of byGc) {
        const old = survivorCat.get(gc)
        if (!old || s.size !== 1) continue                                 // sai kiểu khác đã báo ở trên
        const fileCat = validByUpper.get([...s][0]) ?? [...s][0]
        if (fileCat !== old.cat)
          addErr(gc, `file khai cửa "${fileCat}" nhưng xe đang có DO ${old.do_no} ở cửa "${old.cat}" (không nằm trong file) `
            + `— 1 Số xe chỉ 1 cửa: đưa đủ DO của xe vào file, hoặc đổi cửa ở tab "Kế hoạch xuất" trước`)
      }

      // ⭐ UPLOAD LÀ CỬA GHI THỨ 6 — 5 cửa kia (thêm dòng / sửa dòng / đổi ngày lẻ / đổi ngày hàng
      // loạt / đặt lịch) đều đã chặn "xe đang GIỮ khung giờ mà đổi cửa hoặc đổi ngày", riêng file thì
      // không ⇒ nạp lại file là dựng đúng cái trạng thái vừa cấm: xe đậu khung của cửa/ngày khác.
      // Cùng ngữ nghĩa: CHẶN + bắt nhả khung trước, KHÔNG tự nhả hộ.
      {
        const heldByGc = await heldSlotsByVehicle([...allGcs])
        const dateByGc = new Map<string, string>()
        for (const k of khvcRows) {
          const d = parseExcelDate(k.export_date)
          if (d && !dateByGc.has(k.group_code)) dateByGc.set(k.group_code, d)
        }
        for (const gc of allGcs) {
          const held = heldByGc.get(gc); if (!held?.length) continue
          const s = byGc.get(gc)
          if (s?.size === 1) {
            const fileCat = validByUpper.get([...s][0]) ?? [...s][0]
            const msg = slotHeldBlockingCategory(held, fileCat)
            if (msg) addErr(gc, `file khai cửa "${fileCat}" nhưng ${msg}`)
          }
          const fileDate = dateByGc.get(gc)
          if (fileDate) {
            const msg = slotHeldBlockingDate(held, fileDate)
            if (msg) addErr(gc, msg)
          }
        }
      }
      // ⭐ 13/10 ĐẠI PHẪU Kế hoạch xuất (user chốt): Số xe do BÀN GHÉP XE ghi (dòng source DISPATCH) thì bàn là cửa ghi duy nhất —
      // file nạp đè (upsert theo Số xe + DO, đổi source thành EXCEL) là cửa thứ 7 lách qua gác 409 của 5 cửa tab Kế hoạch xuất.
      // Chặn cả xe, báo theo khuôn "Số xe — vấn đề"; Excel chỉ cho kho chưa dùng bàn.
      {
        const fromBoard = new Set((priorKh ?? []).filter(p => p.source === 'DISPATCH' && p.sync_status !== 'OBSOLETE').map(p => p.group_code))
        for (const gc of allGcs) if (fromBoard.has(gc))
          addErr(gc, 'Số xe do bàn ghép xe ghi — không nạp đè bằng file; đổi ĐVVT / dòng xe trên bàn, thêm bớt DO hay dời ngày thì "Mở lại" xe trên bàn')
      }
      // ⭐ DO KHÔNG LÊN XE (ZSD02 22/09): flow RETURN (trả pallet/trả hàng = chiều nhập) · DISCOUNT (không có hàng) ·
      // UNKNOWN (mã SAP chưa phân loại). VL06O không mang cột này nên trước đây file điều vận có DO trả về vẫn sinh chuyến.
      {
        const bad = await notLoadableDos([...allDos])
        for (const k of khvcRows) {
          const f = bad.get(k.do_no)
          if (f) addErr(k.group_code, `DO ${k.do_no} là dòng ${FLOW_LABEL[f] ?? f} theo SAP — không lên xe được`)
        }
      }
      if (perGc.size) {
        // Cả file trống cột → 1 dòng chẩn đoán thay vì N dòng giống nhau (file trăm xe đọc không nổi)
        const thieuHet = blankGcs.size === allGcs.size
        const errors = thieuHet
          ? [`Toàn bộ file — không có cột "Loại kho booking" (hoặc để trống hết). Tải lại mẫu ở nút "Up KH điều vận"; hợp lệ: ${hopLe}`]
          : [...perGc].flatMap(([gc, msgs]) => msgs.map(m => `Số xe ${gc} — ${m}`))
        if (isPreflight(req)) return ok(res, buildPreflight({
          unit: 'chuyến', total: allGcs.size, errors, extra: preflightExtra,
        }))
        return res.status(400).json({
          success: false,
          error: { code: 'BOOKING_CATEGORY_INVALID',
            message: thieuHet
              ? `File thiếu cột "Loại kho booking" — không upload`
              : `File có ${perGc.size} Số xe không nạp được (cửa đặt lịch · khung giờ đang giữ · DO không lên xe · xe do bàn ghép xe ghi) — xem bảng lỗi, không upload` },
          validation_errors: [...perGc].map(([group_code, errs]) => ({ group_code, errors: errs })),
        })
      }
      // Chuẩn hoá về đúng chữ trong danh mục (file gõ 'fg01' vẫn nhận, lưu 'FG01')
      for (const k of khvcRows) k.booking_category = validByUpper.get(k.booking_category.toUpperCase()) ?? k.booking_category
    }

    // ── DÒNG XE CON theo mã SAP (tùy chọn, 23/09): có khai thì phải đúng danh mục + 1 Số xe 1 dòng xe; không khai → null ──
    {
      const saps = [...new Set(khvcRows.map(k => k.vehicle_sap).filter(Boolean))]
      if (saps.length) {
        const { data: vms } = await supabase.from('vehicle_model').select('id, sap_code, is_active').in('sap_code', saps.slice(0, 300))
        const vmBySap = new Map(((vms ?? []) as { id: string; sap_code: string; is_active: boolean }[]).map(m => [String(m.sap_code).trim(), m]))
        const perGc = new Map<string, string[]>()
        const addErr = (gc: string, msg: string) => perGc.set(gc, [...(perGc.get(gc) ?? []), msg])
        const byGc = new Map<string, Set<string>>()
        for (const k of khvcRows) {
          if (!k.vehicle_sap) continue
          const m = vmBySap.get(k.vehicle_sap)
          if (!m) { addErr(k.group_code, `Mã xe SAP "${k.vehicle_sap}" không có trong danh mục dòng xe (Cài đặt TMS → Mã dòng xe)`); continue }
          if (!m.is_active) { addErr(k.group_code, `Dòng xe mã SAP "${k.vehicle_sap}" đang tạm dừng`); continue }
          k.vehicle_model_id = m.id
          const s = byGc.get(k.group_code) ?? new Set<string>(); s.add(k.vehicle_sap); byGc.set(k.group_code, s)
        }
        for (const [gc, s] of byGc) if (s.size > 1) addErr(gc, `khai ${s.size} mã xe SAP khác nhau (${[...s].join(' + ')}) — 1 Số xe chỉ 1 dòng xe`)
        // Dòng của xe không khai mã (cột trống) thì theo dòng có khai — không bắt điền đủ mọi dòng
        for (const k of khvcRows) if (!k.vehicle_model_id) { const s = byGc.get(k.group_code); if (s?.size === 1) k.vehicle_model_id = vmBySap.get([...s][0])?.id ?? null }
        if (perGc.size) {
          const errors = [...perGc].flatMap(([gc, msgs]) => msgs.map(m => `Số xe ${gc} — ${m}`))
          if (isPreflight(req)) return ok(res, buildPreflight({ unit: 'chuyến', total: new Set(khvcRows.map(k => k.group_code)).size, errors, extra: preflightExtra }))
          return res.status(400).json({
            success: false,
            error: { code: 'VEHICLE_MODEL_INVALID', message: `File có ${perGc.size} Số xe khai sai "Mã xe SAP" — không upload` },
            validation_errors: [...perGc].map(([group_code, errs]) => ({ group_code, errors: errs })),
          })
        }
      }
    }

    // ── Lưu TẦNG RAW "Kế hoạch xuất" (khvc_lines) — giữ lại kế hoạch để xem/đối chiếu/up lại ──
    // Churn-safe: (group_code, do_no)→id nạp Ở TRÊN (cùng lượt với gác cửa), GIỮ id cũ khi up lại
    // (không đổi PK). Upsert chunk 500.
    const khNow = now()
    const khvcRecords = khvcRows.map(k => ({
      id: khIdByKey.get(`${k.group_code}__${k.do_no}`) ?? randomUUID(),
      group_code: k.group_code, do_no: k.do_no,
      warehouse_code: k.group_code.split('_')[0] || null,
      npp: k.npp || null, veh_type: k.veh_type || null, dvvt: k.dvvt || null,
      priority: k.priority || null, cs: k.cs || null, note: k.note || null,
      booking_category: k.booking_category || null,
      // File không có cột Mã xe SAP → GIỮ dòng xe con đã chọn tay ở tab Kế hoạch xuất (up lại file không xoá lựa chọn)
      ...(k.vehicle_sap ? { vehicle_model_id: k.vehicle_model_id } : {}),
      export_date: parseExcelDate(k.export_date), source: 'EXCEL', sync_status: 'ACTIVE',
      raw: k.raw, uploaded_by: khActor, updated_at: khNow, manual_edited_at: null,   // upload đè lại → gỡ cờ sửa tay
    }))
    // Ghi tầng raw để processVehicleGroups gọi SAU khi validate xong (kiểm trước khi ghi).
    // PREFLIGHT thì không ghi gì cả → toàn nhánh kiểm-trước sạch 100%, phần dưới chỉ ĐỌC.
    const writeKhvcRaw = async () => {
      if (isPreflight(req)) return
      for (let i = 0; i < khvcRecords.length; i += 500) {
        const { error } = await supabase.from('khvc_lines').upsert(khvcRecords.slice(i, i + 500), { onConflict: 'group_code,do_no' })
        if (error) throw new Error(error.message)
      }
    }

    const { byVehicle, missingDos, awaitingByGc } = await buildKhvcByVehicle(khvcRows)

    // DO chưa có trong VL06O KHÔNG còn chặn file (user chốt 03/08): điều vận nạp kế hoạch TRƯỚC,
    // kho up VL06O sau. Xe thiếu dữ liệu vẫn sinh chuyến nhưng ở dạng CHỜ — không xuất được cho tới
    // khi dữ liệu về (rồi tự kích hoạt). Trước đây chặn cả file nên điều vận không nạp được gì.
    if (!byVehicle.size && !awaitingByGc.size) return fail(res, 'Không có dữ liệu hợp lệ trong KHVC', 400)
    // ALL-OR-NOTHING PER XE: xe còn DO thiếu dữ liệu thì KHÔNG dựng dòng hàng phần đã biết —
    // chuyến chờ là VỎ. Thiếu dòng này, cùng một file upload lại cho ra trạng thái KHÁC đường sửa
    // kế hoạch (replan đã lọc): chuyến chờ có hàng một nửa, trông như kế hoạch đủ (đo T1 case 2e).
    for (const gc of awaitingByGc.keys()) byVehicle.delete(gc)
    if (missingDos.size) preflightExtra.push({ label: 'DO chưa có trong VL06O (chuyến sẽ CHỜ dữ liệu)',
      value: `${missingDos.size}: ${[...missingDos].slice(0, 5).join(', ')}${missingDos.size > 5 ? '…' : ''}`, warn: true })

    // KHVC/SAP → nhặt lẻ auto theo pallet; preflightExtra = số liệu rủi ro tính ở trên (nếu đang kiểm trước)
    return await processVehicleGroups(req, res, byVehicle, undefined, undefined, true, preflightExtra, awaitingByGc, writeKhvcRaw, planFingerprints(khvcRows))
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Get available inventory for an item ─────────────────────

// Tồn khả dụng của 1 mã hàng trong 1 kho (FEFO list) — dùng chung cho getItemInventory
// và getInventoryByMaterial (nút search tồn kho ở bảng chuẩn bị). Trả [] nếu kho không có vị trí.
async function fetchMaterialInventory(materialId: string, warehouseId: string | null, scopeIds: string[] | null = null) {
  // Lọc kho bằng INNER JOIN Location — KHÔNG kéo danh sách location id về trước
  // (kho lớn >1000 vị trí: locIds bị cap-1000 cắt → tồn ở vị trí thứ 1001+ "biến mất" âm thầm).
  // Phân trang đủ (cap ~1000/response) — .order('id') phụ để phân trang ổn định
  const data = await fetchAllRowsParallel(() => {
    let q = supabase.from('InventoryEntry')
      .select(`id, pallet_code, cartons_imported, cartons_remaining, cartons_reserved, production_date, expiry_date, import_date, qa_status_id, ncc_id, shelf_life_days, qa_status:QAStatus(id,code,name), location:Location${warehouseId ? '!inner' : ''}(location_code, warehouse_id), material:Material!material_id(shelf_life_days, supplier_shelf_life_overrides)`)
      .eq('material_id', materialId)
      .in('status', ['IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING'])
      .gt('cartons_remaining', 0) // tồn=0 hợp lệ trong DB (upload snapshot) nhưng không phải tồn khả dụng
    if (warehouseId) q = q.eq('location.warehouse_id', warehouseId)
    else if (scopeIds) q = q.in('warehouse_id', scopeIds)   // không chọn kho ⇒ chỉ các kho được giao (OUT-06)
    return q.order('created_at').order('id')
  })

  const now = Date.now()
  return (data ?? []).map((e: any) => {
    const pctRaw = computePctDate(e, e.material, now)   // ưu tiên HSD tường minh (tem V2)
    const pct_date: number | null = pctDateShown(pctRaw)
    const reserved = Number(e.cartons_reserved ?? 0)
    return {
      id:                e.id,
      pallet_code:       e.pallet_code,
      cartons_remaining: e.cartons_remaining,
      cartons_imported:  e.cartons_imported,
      cartons_reserved:  reserved,
      location_code:     e.location?.location_code ?? null,
      production_date:   e.production_date ?? null,
      import_date:       e.import_date ?? null,
      pct_date,
      available:         Math.max(0, (e.cartons_remaining ?? e.cartons_imported) - reserved),
      qa_status:         e.qa_status_id ? (e.qa_status ?? null) : null,
    }
  })
}

export async function getItemInventory(req: Request, res: Response) {
  try {
    const { gdoId, itemId } = req.params
    const [itemRes, gdoRes] = await Promise.all([
      itemOfGdo(itemId, gdoId, 'material_id'),
      supabase.from('GroupDeliveryOrder').select('warehouse_id, warehouse_type').eq('id', gdoId).single(),
    ])
    { const se = gdoScopeError(req, gdoRes.data as GdoScopeRow | null); if (se) return fail(res, se, 403) }   // kho + loại kho (OUT-06)
    if (!itemRes.data) return fail(res, 'Không tìm thấy mặt hàng', 404)
    return ok(res, await fetchMaterialInventory(itemRes.data.material_id, gdoRes.data?.warehouse_id ?? null))
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Cảnh báo thiếu tồn theo (kho, ngày giao) ─────────────────
// RPC outbound_shortage_stats (migration 20260705) tính trong DB: demand = còn phải xuất
// của MỌI đơn chưa hủy trong ngày; available = tồn loại QA giữ + QUARANTINE; planned = KH
// nhập (hôm nay → ngày giao) TRỪ lượng thực đã nhập từng chuyến. Level: 1 = tồn thiếu nhưng
// tồn + KH đủ (push hàng về đúng KH); 2 = tồn + KH vẫn thiếu.
export async function getOutboundShortages(req: Request, res: Response) {
  try {
    const { warehouse_id, date } = req.query as Record<string, string>
    if (!warehouse_id || !date) return fail(res, 'warehouse_id và date là bắt buộc', 400)
    if (!inScope(req, warehouse_id)) return fail(res, 'Kho không thuộc phạm vi của bạn', 403)   // OUT-06
    const { data, error } = await supabase.rpc('outbound_shortage_stats', { p_warehouse_id: warehouse_id, p_date: date })
    if (error) {
      // Migration chưa apply → trả rỗng để trang không vỡ (chỉ mất cảnh báo)
      console.error('outbound_shortage_stats:', error.message)
      return ok(res, [])
    }
    const rows = ((data ?? []) as Array<{ material_id: string; demand: number; available: number; planned_remaining: number }>)
      .map(r => {
        const demand = Number(r.demand), available = Number(r.available), planned = Number(r.planned_remaining)
        const level = available >= demand ? 0 : available + planned >= demand ? 1 : 2
        return { material_id: r.material_id, demand, available, planned, level }
      })
      .filter(r => r.level > 0)
    return ok(res, rows)
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// Tồn theo mã hàng + kho (nút search tồn kho ở bảng chuẩn bị, không gắn item cụ thể)
export async function getInventoryByMaterial(req: Request, res: Response) {
  try {
    const { material_id, warehouse_id } = req.query as Record<string, string>
    if (!material_id) return fail(res, 'material_id là bắt buộc', 400)
    if (warehouse_id && !inScope(req, warehouse_id)) return fail(res, 'Kho không thuộc phạm vi của bạn', 403)   // OUT-06
    return ok(res, await fetchMaterialInventory(material_id, warehouse_id || null, scopeWhIds(req)))
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Gợi ý vị trí lấy FEFO theo mã hàng (dùng chung: board Chuẩn bị hàng + cột "Vị trí lấy") ──
// Chunk matIds (URL dài) + phân trang (cap ~1000, tồn 1 mã có thể >1000 pallet);
// lọc kho bằng INNER JOIN Location (không nhồi nghìn location_id vào .in()).
// Trả map material_id → danh sách vị trí ĐÃ SORT (hòa %Date → ít hàng nhất trước → tên) — caller tự slice.
// `is_pick_face` = ô này có phải VỊ TRÍ NHẶT LẺ không. Cần ở đây vì phần lẻ lấy bằng TAY: nó phải
// được nhặt ở vị trí nhặt lẻ, còn pallet chẵn thì lấy ngay trên kệ — cùng một danh sách gợi ý mà
// hai việc đọc theo hai cách, nên cờ phải đi kèm từng ô thay vì để caller tự tra lại.
export type FefoSuggestion = { location_code: string | null; pct_date: number | null; available: number; rot_date: string | null; is_pick_face: boolean }
// Hạng nhặt của từng khu, khoá `${warehouse_id}|${sub_code}` — 1 câu cho cả danh sách kho.
// Cùng nguồn với trang Tối ưu vị trí và với chiến thuật cất hàng ABC (WarehouseZone.pick_rank),
// nên "gần cửa" ở hai luồng nhập/xuất là CÙNG một định nghĩa, không phải hai bản chép tay.
async function pickRankByZone(warehouseIds: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>()
  if (!warehouseIds.length) return map
  const rows = await fetchAllByIdChunks(warehouseIds, chunk => supabase.from('WarehouseZone')
    .select('warehouse_id, code, pick_rank').in('warehouse_id', chunk).eq('is_active', true)) as unknown as
    { warehouse_id: string; code: string; pick_rank: number | null }[]
  for (const z of rows) if (z.pick_rank != null) map.set(`${z.warehouse_id}|${z.code}`, Number(z.pick_rank))
  return map
}

// Pallet ứng viên nhìn từ hàm gợi ý — đủ trường để caller tự lọc thêm (vd "có đạt mức %Date đã chốt
// trên dòng đơn không"), không phải đoán từ kết quả đã gộp.
export type SuggestionEntry = RotationEntry & {
  material_id: string
  pallet_code: string | null
  batch: string | null
  location: { location_code: string | null; warehouse_id: string | null; sub_code: string | null; is_pick_face: boolean | null } | null
  material: (MaterialShelfInfo & { category?: string | null }) | null
}
/**
 * Một "câu hỏi gợi ý": lấy hàng cho KHOÁ nào, của mã nào, và pallet nào được tính.
 * Có `accept` vì quy tắc date thuộc về DÒNG ĐƠN chứ không thuộc về mã hàng — hai dòng cùng mã có
 * thể đòi hai mức khác nhau, nên kết quả phải khoá theo dòng, không khoá theo mã.
 */
export interface SuggestionGroup { key: string; material_id: string; accept?: (e: SuggestionEntry) => boolean }

/** Giữ nguyên cửa cũ: mỗi mã một câu hỏi, không lọc thêm gì. */
export async function rotationSuggestionsByMaterial(
  matIds: string[], warehouseIds: string[], rotCfg: RotationResolver,
): Promise<Map<string, FefoSuggestion[]>> {
  return rotationSuggestionsFor(matIds.map(id => ({ key: id, material_id: id })), warehouseIds, rotCfg)
}

// export (14/09): đường đi nhặt lẻ (`directedWorkController.getLooseRoute`) dùng CÙNG gợi ý này để
// xếp thứ tự ghé — vị trí lấy và thứ tự đi phải nói về cùng một pallet, không hai bản luật.
export async function rotationSuggestionsFor(
  groups: SuggestionGroup[], warehouseIds: string[], rotCfg: RotationResolver,
): Promise<Map<string, FefoSuggestion[]>> {
  const out = new Map<string, FefoSuggestion[]>()
  const matIds = [...new Set(groups.map(g => g.material_id))]
  if (!matIds.length) return out
  const useWhFilter = warehouseIds.length > 0
  const [qaFilter, qaHold] = await Promise.all([qaNotHeldFilter(), qaHoldIds()])
  const entryChunks = await Promise.all(
    Array.from({ length: Math.ceil(matIds.length / 200) }, (_, ci) => matIds.slice(ci * 200, ci * 200 + 200)).map(chunk =>
      fetchAllRowsParallel(() => {
        let q = supabase.from('InventoryEntry')
          // `category` = khóa chọn chiến thuật tầng 2 (mỗi loại kho có thể chạy nguyên tắc riêng)
          // `pallet_code`/`batch`: quy tắc date kiểu CHỈ ĐỊNH khớp theo tem hoặc mã lô — thiếu 2 cột
          // này thì bộ lọc của caller sẽ loại sạch pallet và màn hình nói "không còn hàng đạt mức".
          // `import_date` = khoá của FIFO / LIFO (18/11) — thiếu là kho FIFO gợi ý sai thứ tự mà không báo gì
          .select(`material_id, pallet_code, batch, qa_status_id, cartons_remaining, cartons_imported, cartons_reserved, production_date, import_date, expiry_date, ncc_id, shelf_life_days, location:Location${useWhFilter ? '!inner' : ''}(location_code, warehouse_id, sub_code, is_pick_face), material:Material!material_id(category, shelf_life_days, supplier_shelf_life_overrides)`)
          .in('material_id', chunk)
          .in('status', [...PICKABLE_STATUSES])
          // Pallet bị QA GIỮ thì lúc quét bị chặn thẳng ⇒ gợi ý mà còn liệt kê là đẩy người ta đi tới
          // nơi rồi mới biết không lấy được (lỗi thật, vá 14/08). Lọc ở DB cho nhẹ, JS kiểm lại bằng
          // isPickEligible để luật chỉ có MỘT bản.
          // "GIỮ" = dấu QA khác `OK`; dấu OK là ĐÃ DUYỆT và cửa quét vẫn cho xuất (services/qaStatus.ts).
          .or(qaFilter)
          .gt('cartons_remaining', 0) // bỏ pallet tồn=0 từ DB (JS bên dưới cũng skip, filter sớm đỡ kéo hàng chục nghìn dòng chết)
          .order('id')
        if (useWhFilter) q = q.in('location.warehouse_id', warehouseIds)
        return q
      })
    )
  )
  const entries = entryChunks.flat() as SuggestionEntry[]
  // HẠNG NHẶT của khu = khu đó gần cửa xuất tới đâu (1 = gần nhất). Kho đã xếp hạng ở trang Tối ưu
  // vị trí và luồng CẤT hàng đã dùng (chiến thuật ABC), nhưng luồng LẤY hàng thì chưa đọc dòng nào:
  // hoà ngày là xếp theo TÊN vị trí (alphabet) — người nhặt bị đẩy sang khu xa trong khi khu gần
  // cũng có đúng ngày đó. Chỉ dùng làm TIE-BREAK: nguyên tắc luân chuyển (FEFO/FIFO/LIFO) vẫn
  // đứng trước, không bao giờ vì gần cửa mà lấy sai thứ tự.
  const rankByZone = await pickRankByZone([...new Set(entries.map(e => e.location?.warehouse_id).filter((x): x is string => !!x))])
  const nowMs = Date.now()
  type Agg = FefoSuggestion & { rot_key: number | null; pick_rank: number }
  const eligibleByMat = new Map<string, SuggestionEntry[]>()
  for (const e of (entries ?? [])) {
    if (!isPickEligible(e, qaHold)) continue
    eligibleByMat.set(e.material_id, [...(eligibleByMat.get(e.material_id) ?? []), e])
  }
  for (const g of groups) {
    const locMap = new Map<string, Agg>()
    for (const e of eligibleByMat.get(g.material_id) ?? []) {
      if (g.accept && !g.accept(e)) continue
      const principle = rotCfg.of(e.location?.warehouse_id, e.material?.category).principle
      const pctRaw = computePctDate(e, e.material, nowMs)   // ưu tiên HSD tường minh (tem V2)
      const pct_date: number | null = pctDateShown(pctRaw)
      const rot_key  = rotationSortKey(e, e.material, principle)
      const rot_date = rotationDateOf(e, e.material, principle)
      const loc = e.location?.location_code ?? '(chưa xác định)'
      // Khu chưa xếp hạng → đẩy xuống cuối nhóm cùng ngày (không có thông tin thì không ưu ái)
      const pick_rank = rankByZone.get(`${e.location?.warehouse_id ?? ''}|${e.location?.sub_code ?? ''}`) ?? Number.MAX_SAFE_INTEGER
      const k = `${rot_key ?? 'n'}|${loc}`
      const cur = locMap.get(k) ?? { location_code: loc, pct_date, available: 0, rot_date, rot_key, pick_rank, is_pick_face: e.location?.is_pick_face === true }
      cur.available += Number(e.cartons_remaining ?? e.cartons_imported ?? 0) - Number(e.cartons_reserved ?? 0)
      locMap.set(k, cur)
    }
    if (!locMap.size) continue
    // Thứ tự = ĐÚNG nguyên tắc luân chuyển của kho (không còn cứng %Date). Hòa ngày → KHU GẦN CỬA
    // XUẤT trước (hạng nhặt, 17/08) → vị trí ÍT hàng nhất (dọn hàng lẻ trước) → tên vị trí.
    // Hạng nhặt đứng SAU rot_key: đi ít bước là để nhanh, không bao giờ đổi được thứ tự lấy hàng.
    out.set(g.key, [...locMap.values()].sort((a, b) => {
      const ka = a.rot_key ?? Infinity, kb = b.rot_key ?? Infinity
      if (ka !== kb) return ka - kb
      if (a.pick_rank !== b.pick_rank) return a.pick_rank - b.pick_rank
      if (a.available !== b.available) return a.available - b.available
      return (a.location_code ?? '').localeCompare(b.location_code ?? '')
    }).map(({ rot_key: _k, pick_rank: _r, ...rest }) => rest))
  }
  return out
}

// Cấu hình luân chuyển 2 TẦNG của các kho — mặc định kho + override theo LOẠI KHO (21/08).
// Trả về HÀM tra thay vì Map thô: nguyên tắc bây giờ phụ thuộc (kho, loại kho của MÃ HÀNG), caller
// mà tự ghép lại từ hai map là đúng đường đẻ ra bản luật chép tay thứ hai.
// 2 câu cho CẢ danh sách kho (không phải mỗi kho một câu).
interface RotationResolver {
  of: (warehouseId: string | null | undefined, category: string | null | undefined) => RotationConfig
}
export async function rotationConfigOf(warehouseIds: string[]): Promise<RotationResolver> {
  const whById = new Map<string, Record<string, unknown>>()
  const typesByWh = new Map<string, WhTypeConfigRow[]>()
  const ids = [...new Set(warehouseIds.filter(Boolean))]
  const FALLBACK: RotationConfig = { principle: asRotationPrinciple(null), required: false, source: 'WAREHOUSE' }
  if (!ids.length) return { of: () => FALLBACK }

  const [whs, cfgs] = await Promise.all([
    fetchAllByIdChunks(ids, chunk => supabase.from('Warehouse')
      .select('id, rotation_principle, rotation_required').in('id', chunk).order('id')),
    fetchAllByIdChunks(ids, chunk => supabase.from('warehouse_type_configs')
      .select('warehouse_id, type_code, rotation_principle, rotation_required')
      .in('warehouse_id', chunk).order('warehouse_id')),
  ])
  for (const w of ((whs ?? []) as ({ id: string } & Record<string, unknown>)[])) whById.set(w.id, w)
  for (const c of ((cfgs ?? []) as ({ warehouse_id: string } & WhTypeConfigRow)[])) {
    const arr = typesByWh.get(c.warehouse_id) ?? []
    arr.push(c)
    typesByWh.set(c.warehouse_id, arr)
  }
  return {
    of: (warehouseId, category) => {
      const wh = warehouseId ? whById.get(warehouseId) : null
      if (!wh) return FALLBACK
      return resolveRotation(wh, typesByWh.get(warehouseId ?? '') ?? [], category ?? null)
    },
  }
}

// KIỂM LUÂN CHUYỂN của 1 lượt quét — dùng CHUNG cho preview (checkScanItem) và ghi (scanItem),
// nên hai màn không bao giờ nói hai chuyện khác nhau như trước 14/08.
// Kéo pallet cùng mã trong CÙNG kho rồi so bằng helper: đo trên staging (material, kho) trung bình
// 27 pallet, p95 135 ⇒ thường 1 request. KHÔNG dùng order+limit(1) của SQL được vì HSD hiệu lực
// phải suy từ shelf-life theo LÔ/NCC — DB không biết luật đó (và chép luật xuống SQL = đẻ bản thứ 2).
async function rotationCheckOf(args: {
  entry: RotationEntry; material: MaterialShelfInfo | null; materialId: string | null
  warehouseId: string | null; principle: RotationPrinciple; required: boolean
  source?: 'WAREHOUSE' | 'TYPE'
  // QUY TẮC DATE CỦA DÒNG ĐƠN: pallet không đạt mức KHÔNG xuất được cho dòng này (bị chặn ở bước
  // kiểm %Date) nên không được đề cử làm "pallet phải lấy trước" — nếu không, dòng đòi date cao ở
  // kho bật "bắt buộc" sẽ KẸT: mọi pallet đạt yêu cầu đều "sai thứ tự" so với pallet không đạt
  // (cùng lớp lỗi "gợi ý chỉ vào pallet không lấy được" ở đầu utils/rotation.ts, đã fix cho QA-giữ).
  // ⚠️ Phải đọc CẢ `date_rule` chốt tay chứ không chỉ `date_required` của VL06O (vá 15/09, lớp C19):
  // bản cũ chỉ biết %Date của SAP, nên dòng chốt tay "≥ 80 %" ở kho bật bắt buộc bị so với pallet
  // 9 % ⇒ 422 sai thứ tự cho ĐÚNG pallet mà chính app vừa chỉ tới. Luật diễn giải DateRule vẫn là
  // `palletMeetsDateRule`, không đẻ bản hai.
  rule?: DateRule | null
  // PALLET ĐÃ NẰM TRONG KẾ HOẠCH CỦA CHÍNH CHUYẾN NÀY (ca đêm 20/09): 6/9 "vi phạm luân chuyển" đo được là
  // thủ kho quét các pallet mà app tự ghim cho chuyến, theo thứ tự ĐƯỜNG ĐI của bảng (13/07 rồi 14/07 rồi
  // 07/07). Cả ba cùng rời kho trên một xe nên thứ tự quét giữa chúng không đổi được gì về luân chuyển —
  // mà kho bật "bắt buộc" thì cửa quét sẽ 422 đúng pallet app vừa chỉ. "Pallet tốt nhất" chỉ so với pallet
  // NGOÀI kế hoạch của chuyến.
  excludeEntryIds?: ReadonlySet<string>
}): Promise<RotationCheck> {
  const { entry, material, materialId, warehouseId, principle, required } = args
  const rule = args.rule ?? null
  const exclude = args.excludeEntryIds ?? null
  const base: RotationCheck = {
    principle, required, source: args.source ?? 'WAREHOUSE',
    violation: false, date_label: ROTATION_DATE_LABEL[principle],
    scanned_date: rotationDateOf(entry, material, principle),
    best_date: null, best_pallet_code: null, best_location_code: null,
  }
  if (!materialId || !warehouseId) return base

  // "QA giữ" = dấu QA khác `OK` (services/qaStatus.ts) — cùng luật với cửa quét xuất bên dưới.
  const [qaFilter, qaHold] = await Promise.all([qaNotHeldFilter(), qaHoldIds()])
  const rows = await fetchAllRowsParallel(() => supabase.from('InventoryEntry')
    .select('id, pallet_code, batch, qa_status_id, cartons_remaining, cartons_imported, cartons_reserved, production_date, import_date, expiry_date, ncc_id, shelf_life_days, location:Location!inner(location_code, warehouse_id, is_pick_face)')
    .eq('material_id', materialId)
    .eq('location.warehouse_id', warehouseId)
    .in('status', [...PICKABLE_STATUSES])
    .or(qaFilter)
    .gt('cartons_remaining', 0)
    .order('id')) as Array<RotationEntry & { id: string; pallet_code: string | null; batch: string | null; location: { location_code: string | null; is_pick_face: boolean | null } | null }>

  let best: (typeof rows)[number] | null = null
  let bestKey: number | null = null
  for (const r of rows) {
    if (exclude?.has(r.id)) continue
    if (!isPickEligible(r, qaHold)) continue
    // Dòng có quy tắc date: pallet không đạt sẽ bị chặn lúc quét cho dòng này → loại khỏi tập so
    // sánh, "pallet tốt nhất" = tốt nhất TRONG SỐ lấy được.
    if (rule && !palletMeetsDateRule(r, material, rule)) continue
    const k = rotationSortKey(r, material, principle)
    if (k == null) continue
    if (bestKey == null || k < bestKey) { bestKey = k; best = r }
  }
  if (!best) return base

  const scannedKey = rotationSortKey(entry, material, principle)
  return {
    ...base,
    violation: isRotationViolation(scannedKey, bestKey),
    best_date: rotationDateOf(best, material, principle),
    best_pallet_code: best.pallet_code ?? null,
    best_location_code: best.location?.location_code ?? null,
  }
}

// Quyền duyệt lấy khác thứ tự — kiểm TRONG controller vì route /scan gate bằng outbound.scan
// (người quét bình thường vẫn phải vào được), quyền này chỉ mở thêm cửa vượt rào.
const canRotationOverride = (req: Request): boolean =>
  req.user?.is_superadmin === true ||
  (req.user?.module_permissions ?? {})['outbound']?.includes('rotation_override') === true

// Quyền duyệt CẤT khác quy tắc — dùng chung một quyền cho cả app (`inbound.putaway_override`,
// xem inventoryController): nó là một NĂNG LỰC ("được cất lệch luật"), không phải một cái nút.
const canPutawayOverride = (req: Request): boolean =>
  req.user?.is_superadmin === true ||
  (req.user?.module_permissions ?? {})['inbound']?.includes('putaway_override') === true

// Thông báo chặn khi kho bật "bắt buộc" — nói rõ pallet nào nên lấy + lấy ở đâu, để người quét
// còn đi lấy được, thay vì chỉ bị từ chối.
function rotationBlockMessage(r: RotationCheck): string {
  const where = r.best_location_code ? ` tại ${r.best_location_code}` : ''
  const what  = r.best_pallet_code ? ` (pallet ${r.best_pallet_code})` : ''
  return `Kho yêu cầu lấy đúng ${ROTATION_LABEL[r.principle]}. Còn hàng ${r.date_label} ${r.best_date ?? '—'}${what}${where} phải đi trước.`
}

// Gợi ý vị trí lấy cho MỌI mã của 1 chuyến — cột "Vị trí lấy" trang chi tiết Xuất/Nhặt lẻ
// (thủ kho xem trên MÀN thay vì in giấy — user 19/07; chi tiết đầy đủ vẫn ở kính lúp tồn kho)
export async function getGdoPickSuggestions(req: Request, res: Response) {
  try {
    const { id } = req.params
    const { data: gdo } = await supabase.from('GroupDeliveryOrder').select('warehouse_id, warehouse_type').eq('id', id).single()
    if (!gdo) return fail(res, 'Không tìm thấy chuyến xe', 404)
    { const se = gdoScopeError(req, gdo as GdoScopeRow | null); if (se) return fail(res, se, 403) }   // kho + loại kho (OUT-06)
    const dos = await fetchAllByIdChunks([id], chunk => supabase.from('OutboundDelivery')
      .select('id').in('gdo_id', chunk).order('id'))
    const doIds = (dos ?? []).map((d: { id: string }) => d.id)
    if (!doIds.length) return ok(res, {})
    const items = await fetchAllByIdChunks(doIds, chunk => supabase.from('OutboundItem')
      .select('id, material_id, date_rule, date_required').in('do_id', chunk).order('id')) as Array<{
        id: string; material_id: string | null; date_rule: unknown; date_required: number | null
      }>
    const matIds = [...new Set(items.map(i => i.material_id).filter(Boolean))] as string[]
    const whIds = gdo.warehouse_id ? [gdo.warehouse_id] : []
    // Mức %Date thuộc về DÒNG ĐƠN, không thuộc về mã hàng (14/09) ⇒ dòng nào đã chốt mức thì trả
    // thêm khoá theo ID DÒNG, đã lọc đúng mức đó. Khoá theo MÃ giữ nguyên nghĩa cũ để bundle PWA
    // cũ (tra theo material_id) không mất cột; bản mới tra theo dòng trước, rơi về mã nếu chưa chốt.
    const groups: SuggestionGroup[] = matIds.map(m => ({ key: m, material_id: m }))
    for (const it of items) {
      const rule = dateRuleOf(it)
      if (!rule || !it.material_id) continue
      groups.push({ key: it.id, material_id: it.material_id, accept: e => palletMeetsDateRule(e, e.material, rule) })
    }
    const sugByKey = await rotationSuggestionsFor(groups, whIds, await rotationConfigOf(whIds))
    // `?loose=1` — màn NHẶT LẺ hỏi: phần lẻ lấy bằng TAY nên ô đúng là VỊ TRÍ NHẶT LẺ giữ đúng lô
    // (cùng phép so với bảng "Theo vị trí", `services/loosePickFace.ts`). Trang Xuất kho lấy nguyên
    // pallet thì KHÔNG bật cờ này: rút pallet khỏi kho lẻ là lấy mất chỗ nhặt tay của người khác.
    const looseView = String(req.query.loose ?? '') === '1'
    return ok(res, Object.fromEntries([...sugByKey.entries()]
      .map(([k, v]) => [k, (looseView ? pickFaceFirst(v) : v).slice(0, 2)])))
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Bảng chuẩn bị hàng — gom ≥1 GDO, tính pallet CÒN PHẢI chuẩn bị + gợi ý vị trí FEFO ──
// Realtime: FE dùng queryKey ['gdo','prepare',…] → OutboundItem/OutboundScanEntry đổi sẽ tự
// invalidate (prefix 'gdo'), pallet cần chuẩn bị giảm dần khi quét. KHÔNG giữ chỗ (reserve).
export async function getPrepareBoard(req: Request, res: Response) {
  try {
    const gdoIds = parseListParam(req.query.gdo_ids) ?? []
    if (!gdoIds.length) return ok(res, { rows: [], total_cartons: 0, total_pallets: 0 })

    const { data: gdos } = await supabase.from('GroupDeliveryOrder')
      .select('id, warehouse_id, warehouse_type, warehouse:Warehouse(inventory_mode)').in('id', gdoIds)
    const warehouseIds = [...new Set((gdos ?? []).map((g: any) => g.warehouse_id).filter(Boolean))] as string[]
    // Scope kho + loại kho (OUT-06): board chỉ xem được chuyến thuộc kho / loại được giao
    const offScope = ((gdos ?? []) as GdoScopeRow[]).map(g => gdoScopeError(req, g)).find(Boolean)
    if (offScope) {
      return fail(res, `Ngoài phạm vi được giao — không thể xem board chuẩn bị của chuyến này (${offScope})`, 403)
    }
    // Ngoại lệ Thùng/Pallet theo kho — chỉ áp khi board gom đúng 1 kho (trường hợp thường);
    // gom nhiều kho khác override → fallback định mức chung (hiếm).
    const prepareWarehouseId = warehouseIds.length === 1 ? warehouseIds[0] : null
    // do_id → kho QTY? (kho QTY → mã hành xử như no_qr_tracking)
    const qtyGdoIds = new Set((gdos ?? []).filter((g: any) => isQtyLike(g.warehouse?.inventory_mode)).map((g: any) => g.id as string))

    const dos = await fetchAllByIdChunks(gdoIds, chunk => supabase.from('OutboundDelivery')
      .select('id, gdo_id').in('gdo_id', chunk).order('id'))
    const doIds = (dos ?? []).map((d: any) => d.id)
    if (!doIds.length) return ok(res, { rows: [], total_cartons: 0, total_pallets: 0 })
    const qtyDoIds = new Set((dos ?? []).filter((d: any) => qtyGdoIds.has(d.gdo_id)).map((d: any) => d.id as string))

    // Board gom nhiều chuyến — thiếu item (cap-1000) = thiếu dòng cần chuẩn bị → chunk + phân trang
    const items = await fetchAllByIdChunks(doIds, chunk => supabase.from('OutboundItem')
      .select('do_id, material_id, material_code_raw, cartons_ordered, cartons_scanned, loose_picking, material:Material!material_id(short_name, cartons_per_pallet, warehouse_pallet_overrides, no_qr_tracking, base_unit, entry_unit, units_per_carton)')
      .in('do_id', chunk).order('id')) as Array<{
        do_id: string; material_id: string | null; material_code_raw: string | null
        cartons_ordered: number | null; cartons_scanned: number | null; loose_picking: number | null
        material: { short_name: string | null; cartons_per_pallet: number | null; warehouse_pallet_overrides: { warehouse_id: string; cartons_per_pallet: number }[] | null; no_qr_tracking: boolean | null; base_unit: string | null; entry_unit: string | null; units_per_carton: number | null } | null
      }>

    // Gom theo mã hàng (material_id, fallback material_code_raw)
    type Row = {
      material_id: string | null; material_code: string; material_name: string | null
      cartons_ordered: number; cartons_scanned: number; cartons_remaining: number
      cartons_per_pallet: number; pallets_remaining: number; no_qr_tracking: boolean
      base_unit: string | null; entry_unit: string | null; units_per_carton: number | null
      suggestions: FefoSuggestion[]; available_total: number
    }
    const rowMap = new Map<string, Row>()
    for (const i of (items ?? [])) {
      const key = i.material_id ?? `raw:${i.material_code_raw ?? ''}`
      const itemNoQr = effectiveNoQr(i.material?.no_qr_tracking, qtyDoIds.has(i.do_id) ? 'QTY' : 'QR')
      const cur = rowMap.get(key) ?? {
        material_id: i.material_id ?? null,
        material_code: i.material_code_raw ?? '(?)',
        material_name: i.material?.short_name ?? null,
        cartons_ordered: 0, cartons_scanned: 0, cartons_remaining: 0,
        cartons_per_pallet: effCartonsPerPallet(i.material, prepareWarehouseId),
        pallets_remaining: 0, no_qr_tracking: itemNoQr,
        base_unit: i.material?.base_unit ?? null,
        entry_unit: i.material?.entry_unit ?? null,
        units_per_carton: i.material?.units_per_carton ?? null,
        suggestions: [], available_total: 0,
      }
      cur.no_qr_tracking = cur.no_qr_tracking || itemNoQr
      cur.cartons_ordered += Number(i.cartons_ordered ?? 0)
      cur.cartons_scanned += Number(i.cartons_scanned ?? 0)
      rowMap.set(key, cur)
    }

    // Gợi ý vị trí lấy — helper dùng chung với cột "Vị trí lấy" trang chi tiết đơn, sắp theo
    // nguyên tắc luân chuyển của TỪNG kho (board có thể gom nhiều kho).
    const matIds = [...new Set([...rowMap.values()].map(r => r.material_id).filter(Boolean))] as string[]
    const sugByMat = await rotationSuggestionsByMaterial(matIds, warehouseIds, await rotationConfigOf(warehouseIds))
    for (const r of rowMap.values()) {
      if (!r.material_id) continue
      // Tổng tồn lấy được ở MỌI vị trí — cộng hai vị trí gợi ý thì hàng rải nhiều ô luôn bị báo thiếu (OUT-22)
      const all = sugByMat.get(r.material_id) ?? []
      r.available_total = all.reduce((s, x) => s + Number(x.available ?? 0), 0)
      r.suggestions = all.slice(0, 2)
    }

    // Tính còn lại + pallet cần; chỉ giữ mã còn phải chuẩn bị
    // BASE UNIT: cartons_remaining = base; pallet cần = ceil(thùng quy đổi ÷ thùng/pallet vật lý)
    const rows = [...rowMap.values()].map(r => {
      r.cartons_remaining = Math.max(0, r.cartons_ordered - r.cartons_scanned)
      r.pallets_remaining = r.cartons_per_pallet > 0 ? Math.ceil(qtyEntryDecimal(r.cartons_remaining, r) / r.cartons_per_pallet) : 0
      return r
    }).filter(r => r.cartons_remaining > 0)

    // Sắp theo vị trí FEFO (đi 1 vòng theo vị trí), rồi mã hàng
    rows.sort((a, b) => {
      const la = a.suggestions[0]?.location_code ?? '￿'
      const lb = b.suggestions[0]?.location_code ?? '￿'
      if (la !== lb) return la < lb ? -1 : 1
      return a.material_code.localeCompare(b.material_code)
    })

    return ok(res, {
      rows,
      // BASE UNIT: tổng cross-mã = thùng quy đổi
      total_cartons: rows.reduce((s, r) => s + qtyEntryDecimal(r.cartons_remaining, r), 0),
      total_pallets: rows.reduce((s, r) => s + r.pallets_remaining, 0),
    })
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── CHỐT %DATE cho dòng đơn — HÀNG LOẠT (user chốt 10/09 vòng 3–4) ──────────────────────────
// VÌ SAO có bước này: kho KHÔNG chạy FEFO toàn bộ. NPP đi ≥ 60 % nếu CS không ghi chú; CS ghi chú
// bằng CHỮ và mỗi lần một kiểu — dữ liệu thật trên staging: "XX GIAO DATE 50%-70%", "Giao date >75%"
// nằm lẫn với "Trả pallet", "kho thạch hà". KHÔNG parser nào bền, nên máy KHÔNG đọc ghi chú: thủ kho
// đọc rồi CHỐT thành số. Và FEFO cũng phải BẤM XÁC NHẬN — dòng chưa chốt thì không sinh việc, để
// không ai "tưởng mặc định rồi đi làm, sau mới update = làm sai".
//
/**
 * Đọc + kiểm quy tắc date từ body. MỘT chỗ dùng chung cho cả cửa HỎI TRƯỚC lẫn cửa GHI, để hai bên
 * không bao giờ hiểu khác nhau về cùng một payload.
 */
type ParsedRule = { rule: DateRule } | { err: { status: number; code: string; msg: string } }
function parseDateRuleBody(raw: unknown): ParsedRule {
  const bad = (msg: string, status = 422, code = 'VALIDATION_ERROR') => ({ err: { status, code, msg } })
  const r = (raw ?? {}) as { kind?: unknown; value?: unknown; parts?: unknown }
  const kind = String(r.kind ?? '')
  if (kind === 'FEFO') return { rule: { kind: 'FEFO' } }
  if (kind === 'MIN_PCT') {
    const n = Number(r.value)
    if (!Number.isFinite(n) || n < 0 || n > 100) return bad('% hạn dùng tối thiểu phải trong khoảng 0–100')
    return { rule: { kind: 'MIN_PCT', value: Math.round(n) } }
  }
  // "Còn tối thiểu N ngày" (11/09) — với hàng hạn ngắn thì % không diễn đạt nổi: FG02 hạn 45–60
  // ngày nên "còn ≥ 35 ngày" ra 77,8 % trên mã này và 58,3 % trên mã kia.
  if (kind === 'MIN_DAYS') {
    const n = Number(r.value)
    if (!Number.isInteger(n) || n < 1 || n > MAX_MIN_DAYS)
      return bad(`Số ngày còn lại phải là số nguyên trong khoảng 1–${MAX_MIN_DAYS}`)
    return { rule: { kind: 'MIN_DAYS', value: n } }
  }
  if (kind === 'EXACT') {
    const v = String(r.value ?? '').trim()
    if (!v) return bad('Chọn NSX / HSD / mã lô / tem pallet cần lấy')
    if (v.length > 120 || searchLooksLikeInjection(v)) return bad('Giá trị chỉ định không hợp lệ', 400, 'BAD_ID')
    return { rule: { kind: 'EXACT', value: v } }
  }
  // CHIA PHẦN THEO SỐ LƯỢNG — "250 thùng date 60, 30 thùng date 90" trên CÙNG một dòng đơn
  if (kind === 'SPLIT') {
    const list = Array.isArray(r.parts) ? r.parts : []
    if (!list.length) return bad('Chia phần thì phải khai ít nhất một phần')
    if (list.length > MAX_RULE_PARTS) return bad(`Tối đa ${MAX_RULE_PARTS} phần cho một dòng`)
    const parts: DateRulePart[] = []
    for (const p of list as Array<{ qty_base?: unknown; kind?: unknown; value?: unknown }>) {
      const q = Number(p?.qty_base)
      if (!Number.isFinite(q) || q <= 0) return bad('Mỗi phần phải khai số lượng lớn hơn 0')
      const sub = parseDateRuleBody({ kind: p?.kind, value: p?.value })
      if ('err' in sub) return sub
      if (sub.rule.kind === 'SPLIT') return bad('Không lồng chia phần trong chia phần')
      parts.push({ qty_base: Math.round(q), kind: sub.rule.kind, value: sub.rule.value ?? null })
    }
    return { rule: { kind: 'SPLIT', parts } }
  }
  return bad('Quy định date không hợp lệ (không đòi mốc / ≥ % hạn dùng / ≥ số ngày còn lại / chỉ định NSX-lô-tem / chia phần)')
}

// Nguồn quy tắc dùng để LỌC trên màn khai. MANUAL/CUSTOMER/CHANNEL/SYSTEM/SAP là giá trị thật của
// cột `source`; UNSET (chưa khai) và REVIEW (cần xem lại) là hai LÁT CẮT.
const DATE_RULE_SOURCES = ['MANUAL', 'CUSTOMER', 'CHANNEL', 'SYSTEM', 'SAP', 'UNSET', 'REVIEW'] as const as readonly string[]
// Kiểu quy định dùng để LỌC (ô "Kiểu" trên thanh lọc)
const DATE_RULE_KINDS = ['FEFO', 'MIN_PCT', 'MIN_DAYS', 'EXACT', 'SPLIT'] as const as readonly string[]

/**
 * GET /outbound/date-rule-lines — MÀN CHỐT %DATE: mọi DÒNG HÀNG của mọi chuyến trong khoảng ngày.
 * User chốt 10/09: "trước lúc xuất, nv SAP kiểm tra TẤT CẢ đơn rồi input — cần nhìn hết đơn hàng
 * (filter được) và thấy tất cả các dòng". Một RPC trả dòng + tổng + ô band (đừng kéo dòng về đếm).
 */
export async function getDateRuleLines(req: Request, res: Response) {
  try {
    const from = String(req.query.date_from ?? '')
    const to = String(req.query.date_to ?? '') || from
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to))
      return fail(res, 'Thiếu hoặc sai khoảng ngày (date_from/date_to dạng YYYY-MM-DD)', 400)
    const span = (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000
    if (span < 0 || span > 62) return fail(res, 'Khoảng ngày tối đa 62 ngày', 400)

    const whId = req.query.warehouse_id ? String(req.query.warehouse_id) : null
    if (whId && (whId.length > 100 || searchLooksLikeInjection(whId))) return fail(res, 400, 'BAD_ID', 'Mã kho không hợp lệ')
    const scope = scopeWhIds(req)
    if (whId && scope && !scope.includes(whId)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)

    const state = String(req.query.state ?? 'ALL').toUpperCase()
    if (!['ALL', 'SET', 'UNSET'].includes(state)) return fail(res, 400, 'VALIDATION_ERROR', 'Trạng thái chốt không hợp lệ')
    const search = req.query.search ? String(req.query.search).slice(0, 120) : null
    if (search && searchLooksLikeInjection(search)) return fail(res, 400, 'BAD_ID', 'Từ khoá tìm kiếm không hợp lệ')

    const pageSize = Math.min(1000, Math.max(1, Number(req.query.page_size ?? 200) || 200))
    const page = Math.max(1, Number(req.query.page ?? 1) || 1)
    const cats = scopeCategoriesOf(req)

    // Lọc theo NGUỒN quy tắc (11/09). UNSET/REVIEW là hai LÁT CẮT, không phải giá trị của cột nguồn.
    const srcRaw = parseListParam(req.query.source) ?? []
    const src = srcRaw.map(s => s.toUpperCase()).filter(s => DATE_RULE_SOURCES.includes(s))
    if (srcRaw.length && !src.length) return fail(res, 400, 'VALIDATION_ERROR', 'Nguồn quy định date không hợp lệ')

    // Lọc theo LOẠI HÀNG của mã (khác `p_categories` = loại hàng CHUYẾN chở, dùng cắt phạm vi)
    const mcatRaw = parseListParam(req.query.material_category) ?? []
    const mcat = mcatRaw.map(s => s.toUpperCase().trim()).filter(s => /^[A-Z0-9_]{1,30}$/.test(s))
    if (mcatRaw.length && !mcat.length) return fail(res, 400, 'VALIDATION_ERROR', 'Loại hàng không hợp lệ')
    // Lọc theo KIỂU quy định
    const kindRaw = parseListParam(req.query.kind) ?? []
    const kinds = kindRaw.map(s => s.toUpperCase()).filter(s => DATE_RULE_KINDS.includes(s))
    if (kindRaw.length && !kinds.length) return fail(res, 400, 'VALIDATION_ERROR', 'Kiểu quy định date không hợp lệ')
    // Lọc theo KÊNH của khách (20/10, user: dòng có ghi chú không liên quan date thì lọc kênh rồi tick khai một lượt).
    // '__NO_CHANNEL__' = khách chưa có trong danh mục / chưa phân kênh.
    const chanRaw = parseListParam(req.query.channel) ?? []
    const chans = chanRaw.map(s => s.toUpperCase().trim()).filter(s => /^[A-Z0-9_]{1,40}$/.test(s))
    if (chanRaw.length && chans.length !== chanRaw.length) return fail(res, 400, 'VALIDATION_ERROR', 'Kênh không hợp lệ')

    const { data, error } = await supabase.rpc('outbound_date_rule_lines', {
      p_from: from, p_to: to,
      p_scope_wh: scope, p_warehouse_id: whId,
      p_categories: cats && cats.length ? cats : null,
      p_state: state, p_search: search,
      p_limit: pageSize, p_offset: (page - 1) * pageSize,
      p_source: src.length ? src : null,
      p_mat_categories: mcat.length ? mcat : null,
      p_kinds: kinds.length ? kinds : null,
      p_channels: chans.length ? chans : null,
    })
    if (error) return fail(res, error)
    return ok(res, { ...(data ?? { rows: [], total: 0, summary: {} }), page, page_size: pageSize })
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

/**
 * POST /outbound/items/date-rule/check { rules: [{ item_id, rule }] } — HỎI TRƯỚC KHI CHỐT.
 * Màn chốt gọi lúc người ta vừa gõ xong mức %Date: dòng nào không còn tồn nào đạt thì đỏ NGAY và
 * không cho Lưu (user chốt 10/09). Một lời gọi cho CẢ BẢNG — đừng hỏi từng dòng.
 */
export async function checkItemsDateRule(req: Request, res: Response) {
  try {
    const raw = (req.body ?? {}) as { rules?: unknown }
    const list = Array.isArray(raw.rules) ? raw.rules : []
    if (!list.length) return fail(res, 400, 'VALIDATION_ERROR', 'Chưa có dòng nào để kiểm')
    if (list.length > MAX_DATE_CHECK) return fail(res, 400, 'VALIDATION_ERROR', `Tối đa ${MAX_DATE_CHECK} dòng mỗi lần kiểm`)

    const reqs: Array<{ item_id: string; rule: DateRule }> = []
    for (const r of list as Array<{ item_id?: unknown; rule?: { kind?: unknown; value?: unknown } }>) {
      const id = String(r?.item_id ?? '')
      if (!id || id.length > 100 || searchLooksLikeInjection(id)) return fail(res, 400, 'BAD_ID', 'Mã dòng hàng không hợp lệ')
      if (!r?.rule?.kind) continue                      // dòng chưa chốt → không kiểm
      const parsed = parseDateRuleBody(r.rule)
      if ('err' in parsed) return fail(res, parsed.err.status, parsed.err.code, parsed.err.msg)
      reqs.push({ item_id: id, rule: parsed.rule })
    }
    if (!reqs.length) return ok(res, [])

    // PHẠM VI KHO: không cho dò tồn của kho ngoài phạm vi bằng cách đoán id dòng hàng
    // + LOẠI KHO (OUT-06, 14/12): cùng luật gdoScopeError với các cửa chuyến
    if (scopeWhIds(req) || scopeCategoriesOf(req)) {
      const rows = await fetchAllByIdChunks(reqs.map(r => r.item_id), chunk => supabase.from('OutboundItem')
        .select('id, delivery:OutboundDelivery!do_id(gdo:GroupDeliveryOrder!gdo_id(warehouse_id, warehouse_type))')
        .in('id', chunk).order('id')) as unknown as Array<{ id: string; delivery: { gdo: GdoScopeRow | null } | null }>
      const outside = rows.filter(r => r.delivery?.gdo && gdoScopeError(req, r.delivery.gdo))
      if (outside.length) return fail(res, `${outside.length} dòng thuộc kho / loại kho ngoài phạm vi được giao`, 403)
    }

    return ok(res, await checkDateRuleStock(reqs))
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// PATCH /outbound/items/date-rule { item_ids: string[], rule: {kind, value} | null }
// Nhiều dòng, nhiều chuyến trong MỘT lần lưu (bảng chốt tick nhiều dòng rồi Lưu một lần).
export async function setItemsDateRule(req: Request, res: Response) {
  try {
    const body = (req.body ?? {}) as { item_ids?: unknown; rule?: unknown }
    const ids = Array.isArray(body.item_ids) ? body.item_ids : []
    if (!ids.length) return fail(res, 400, 'VALIDATION_ERROR', 'Chưa chọn dòng hàng nào')
    if (ids.length > 500) return fail(res, 400, 'VALIDATION_ERROR', 'Tối đa 500 dòng mỗi lần lưu')
    if (ids.some(id => typeof id !== 'string' || !id || id.length > 100 || searchLooksLikeInjection(id)))
      return fail(res, 400, 'BAD_ID', 'Mã dòng hàng không hợp lệ')

    // rule = null ⇒ XOÁ chốt (quay lại "chưa chốt"); dòng đó lập tức rời khỏi Việc cần làm
    let rule: DateRule | null = null
    if (body.rule != null) {
      const parsed = parseDateRuleBody(body.rule)
      if ('err' in parsed) return fail(res, parsed.err.status, parsed.err.code, parsed.err.msg)
      rule = parsed.rule
    }

    // PHẠM VI KHO: dòng hàng thuộc chuyến kho nào — cắt theo phạm vi NGƯỜI GỌI, tất cả hoặc không.
    // Chuỗi tra ngược item → DO → chuyến; chunk 300 vì id đi trên URL của PostgREST.
    const idList = ids as string[]
    const itemRows = await fetchAllByIdChunks(idList, chunk => supabase.from('OutboundItem')
      .select('id, do_id, material_code_raw, cartons_ordered, cartons_scanned, date_rule, date_required, delivery:OutboundDelivery!do_id(gdo_id, delivery_code, gdo:GroupDeliveryOrder!gdo_id(id, group_code, warehouse_id, warehouse_type))')
      .in('id', chunk).order('id')) as unknown as Array<{
        id: string; do_id: string; material_code_raw: string | null
        cartons_ordered: number | null; cartons_scanned: number | null
        date_rule: unknown; date_required: number | null
        delivery: { gdo_id: string | null; delivery_code: string | null; gdo: { id: string; group_code: string; warehouse_id: string | null; warehouse_type?: string | null } | null } | null
      }>
    if (!itemRows.length) return fail(res, 'Không tìm thấy dòng hàng nào (có thể đã bị xoá)', 404)
    // + LOẠI KHO (OUT-06, 14/12): cùng luật gdoScopeError với các cửa chuyến
    {
      const outside = itemRows.filter(r => r.delivery?.gdo && gdoScopeError(req, r.delivery.gdo))
      if (outside.length) return fail(res, `${outside.length} dòng thuộc kho / loại kho ngoài phạm vi được giao`, 403)
    }

    // CHIA PHẦN: tổng SL các phần không được vượt SL đặt của dòng — vượt là người khai nhầm đơn vị
    // (gõ thùng vào ô base) chứ không phải ý định thật; nhận vào rồi thì phần thừa lặng lẽ bị cắt.
    if (rule?.kind === 'SPLIT') {
      const sum = (rule.parts ?? []).reduce((s, p) => s + Number(p.qty_base ?? 0), 0)
      const over = itemRows.filter(r => sum > Number(r.cartons_ordered ?? 0))
      if (over.length)
        return fail(res, 422, 'VALIDATION_ERROR',
          `Tổng các phần (${sum}) vượt số lượng đặt của ${over.length} dòng (nhỏ nhất ${Math.min(...over.map(r => Number(r.cartons_ordered ?? 0)))}).`)
    }

    // CHỐT PHẢI CÓ HÀNG ĐỂ LẤY (user chốt 10/09): đòi %Date mà kho không còn pallet nào đạt thì
    // chốt xong cũng KHÔNG sinh được việc — im lặng nhận rồi để người ta chờ là kiểu hỏng tệ nhất.
    // Màn chốt đã cảnh báo tại chỗ; gác lại ở đây vì lọc trên UI chỉ là gợi ý (gọi thẳng API vẫn đặt
    // được nếu không chặn). FEFO không ràng mốc date nào nên không gác.
    if (rule && rule.kind !== 'FEFO') {
      const stock = await checkDateRuleStock(itemRows.map(r => ({ item_id: r.id, rule })))
      const bad = stock.filter(s => !s.ok)
      if (bad.length) {
        // BA TÌNH HUỐNG, BA LỜI KHUYÊN (14/09) — gộp chung một câu "chọn mức khác" là khuyên sai
        // đúng lúc người ta cần tin: hàng bị QA giữ thì đổi mức bao nhiêu cũng không ra pallet.
        const noStock = bad.filter(b => b.total_base <= 0 && b.held_pallets <= 0)
        const held = bad.filter(b => b.total_base <= 0 && b.held_pallets > 0)
        const below = bad.filter(b => b.total_base > 0)
        const best = below.map(b => b.best_pct).filter((x): x is number => x != null)
        // LÀM TRÒN XUỐNG: đây là mức người ta CHỌN ĐƯỢC. Làm tròn lên thì tồn cao nhất 98,8 % hiện
        // ra "99 %" — đúng con số vừa bị từ chối, câu thông báo tự mâu thuẫn (đo thật 10/09).
        const parts: string[] = []
        if (held.length) parts.push(`${held.length} dòng có hàng nhưng TOÀN BỘ ${held.reduce((s, b) => s + b.held_pallets, 0)} pallet đang bị QA giữ — gỡ QA ở trang Tồn kho rồi chốt, đổi mức không giúp được`)
        if (noStock.length) parts.push(`${noStock.length} dòng không còn tồn mã đó trong kho`)
        if (below.length) parts.push(`${below.length} dòng có hàng nhưng không pallet nào đạt "${describeDateRule(rule)}"${
          rule.kind === 'MIN_PCT' && best.length ? ` (%Date cao nhất còn trong kho là ${Math.floor(Math.max(...best))} %)` : ''} — chọn mức khác hoặc để chưa chốt`)
        return fail(res, 422, 'DATE_RULE_NO_STOCK', `Không chốt được: ${parts.join('; ')}.`)
      }
    }

    const t = now()
    // source = MANUAL: người chốt là bất khả xâm phạm — mọi đường máy áp (`dateRulePolicy`) đều
    // dừng lại trước dòng này, kể cả nút "Áp lại theo master". Ghi lại cả object nên cờ `review`
    // (nếu có từ lần máy áp trước) tự biến mất — người đã tự quyết thì không còn gì để nhắc.
    const payload = rule ? { ...rule, source: 'MANUAL', set_by: req.user?.name ?? null, set_at: t } : null
    // Chunk 300: id đi trên URL của PostgREST kể cả ở filter của UPDATE (500 uuid = ~18KB, đứt)
    const updated: { id: string }[] = []
    for (let i = 0; i < itemRows.length; i += 300) {
      const { data: upd, error } = await supabase.from('OutboundItem')
        .update({ date_rule: payload, updated_at: t })
        .in('id', itemRows.slice(i, i + 300).map(r => r.id)).select('id')
      if (error) return fail(res, error)
      updated.push(...((upd ?? []) as { id: string }[]))
    }

    // SỔ LỊCH SỬ (user 10/09: "cần có info xem được lịch sử input, sửa"): ghi CŨ → MỚI cho từng
    // dòng vào chính sổ sự kiện của chuyến, nên nút "Thông tin" trên chuyến hiện luôn, không phải
    // dựng màn mới. Ghi sổ hỏng KHÔNG được làm hỏng việc chốt (logOutboundEvents tự bọc).
    await logOutboundEvents(itemRows
      .filter(r => r.delivery?.gdo?.group_code)
      .map(r => {
        const before = describeDateRule(dateRuleOf(r))
        const after = describeDateRule(rule)
        return {
          group_code: r.delivery!.gdo!.group_code,
          gdo_id: r.delivery!.gdo!.id,
          event_type: rule ? 'DATE_RULE_SET' : 'DATE_RULE_CLEARED',
          source: 'USER' as const,
          actor: req.user?.name ?? null,
          do_number: r.delivery?.delivery_code ?? null,
          material_code: r.material_code_raw ?? null,
          old_value: before,
          new_value: after,
          detail: rule
            ? `Chốt %Date lấy hàng: ${before} → ${after}`
            : `Xoá chốt %Date (dòng quay lại "chưa chốt", không sinh việc): ${before} → chưa chốt`,
        }
      }))

    // Chuyến ĐANG XUẤT thì kế hoạch lấy hàng phải sắp lại ngay — chốt xong là việc hiện ra, không
    // phải chờ ai bấm gì thêm (realtime đẩy bảng tự cập nhật). Bỏ việc CHƯA AI ĐỤNG của chính các
    // dòng vừa đổi TRƯỚC khi sắp lại — không thì việc cũ (trỏ pallet theo mức date CŨ) vẫn ăn hết
    // nhu cầu và lần sửa này thành vô tác dụng.
    await resetUntouchedTasksOfItems(itemRows.map(r => r.id), req.user?.name ?? null)
    const gdoIds = [...new Set(itemRows.map(r => r.delivery?.gdo?.id).filter((x): x is string => !!x))]
    for (const g of gdoIds) await planGdoTasks(g, req.user?.name ?? null)

    return ok(res, { updated: updated.length, trips_replanned: gdoIds.length })
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

/**
 * POST /outbound/items/date-rule/apply-master?preflight=1 — ÁP LẠI %DATE THEO MASTER.
 *
 * Từ 12/09 đổi cấu hình đã TỰ áp ngay (`services/dateRuleApply.ts`), nên nút này còn dùng cho hai
 * việc mà đường tự động không phủ: áp cho KHOẢNG NGÀY khác cửa sổ mặc định, và chạy lại sau khi TỒN
 * KHO đổi (dòng gắn cờ "cần xem" nay đã có hàng đạt mức).
 *
 * CHỈ đụng dòng máy áp (CUSTOMER/CHANNEL) hoặc chưa chốt. Dòng CHỐT TAY không bao giờ đụng tới —
 * `resolveDateRule` chặn ở bậc 1, kể cả khi gọi với overwriteAuto.
 */
export async function applyDateRuleMaster(req: Request, res: Response) {
  try {
    const body = (req.body ?? {}) as { from?: unknown; to?: unknown; warehouse_id?: unknown }
    const from = String(body.from ?? '')
    const to = String(body.to ?? '') || from
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to))
      return fail(res, 'Thiếu hoặc sai khoảng ngày (from/to dạng YYYY-MM-DD)', 400)
    const span = (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000
    if (span < 0 || span > 62) return fail(res, 'Khoảng ngày tối đa 62 ngày', 400)

    const whId = body.warehouse_id ? String(body.warehouse_id) : null
    if (whId && (whId.length > 100 || searchLooksLikeInjection(whId))) return fail(res, 400, 'BAD_ID', 'Mã kho không hợp lệ')
    const scope = scopeWhIds(req)
    if (whId && scope && !scope.includes(whId)) return fail(res, 'Kho này ngoài phạm vi được giao', 403)
    const cats = scopeCategoriesOf(req)

    const out = await applyMasterToOpenOrders({
      from, to, warehouseId: whId, scopeWh: scope, categories: cats,
      actor: req.user?.name ?? null, dryRun: isPreflight(req),
    })
    if (out.capped)
      return fail(res, 400, 'TOO_MANY_LINES', `Khoảng ngày này có hơn ${APPLY_MASTER_CAP.toLocaleString('vi-VN')} dòng cần xét — thu hẹp khoảng ngày hoặc lọc theo kho rồi áp lại.`)

    // KIỂM TRƯỚC: chưa ghi gì, trả báo cáo để người bấm biết chính xác sẽ đụng bao nhiêu dòng.
    if (isPreflight(req)) return ok(res, buildPreflight({
      unit: 'dòng', total: out.scanned,
      toInsert: out.applied, toUpdate: 0, skipped: out.scanned - out.applied - out.cleared,
      extra: [
        { label: 'Sẽ áp %Date theo khách / kênh', value: out.applied },
        ...(out.cleared ? [{ label: 'Sẽ XOÁ chốt máy đã áp (kho đổi chính sách / có ghi chú CS)', value: out.cleared, warn: true }] : []),
        { label: 'Giữ nguyên vì đã CHỐT TAY', value: out.kept_manual },
        { label: 'Không đổi', value: Math.max(0, out.scanned - out.applied - out.cleared) },
      ],
    }))
    return ok(res, out)
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── STT chuẩn bị theo booking khung giờ (user chốt 24/08) ───
// Số DẪN XUẤT (không lưu cột): RPC booking_sequence đánh ROW_NUMBER theo
// (kho, ngày, chiều) sort (khung giờ, giờ đặt) — đổi/hủy booking là số tự cập nhật.
// Read-only, gate outbound view|prepare; kho cắt theo scope như getPrepareBoard.
export async function getBookingSequence(req: Request, res: Response) {
  try {
    const dateFrom = typeof req.query.date_from === 'string' ? req.query.date_from : ''
    const dateTo   = typeof req.query.date_to === 'string' && req.query.date_to ? req.query.date_to : dateFrom
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
      return fail(res, 'Thiếu hoặc sai khoảng ngày (date_from/date_to dạng YYYY-MM-DD)', 400)
    }
    // Chặn khoảng vô lý (fuzz 1900→9999) — list Xuất kho lấy range từ trang hiện tại nên ≤ vài tháng
    const spanDays = (new Date(`${dateTo}T00:00:00Z`).getTime() - new Date(`${dateFrom}T00:00:00Z`).getTime()) / 86_400_000
    if (spanDays < 0 || spanDays > 190) return fail(res, 'Khoảng ngày tối đa 190 ngày', 400)
    const scope = req.user?.warehouse_scope !== 'NATIONAL' ? (req.user?.warehouse_ids ?? []) : null
    const whParam = typeof req.query.warehouse_id === 'string' && req.query.warehouse_id ? req.query.warehouse_id : null
    if (whParam && scope && !scope.includes(whParam)) {
      return fail(res, 'Ngoài phạm vi kho được giao — không thể xem thứ tự booking của kho này', 403)
    }
    const whIds = whParam ? [whParam] : scope   // null = NATIONAL không lọc kho
    if (whIds && whIds.length === 0) return ok(res, [])
    const { data, error } = await supabase.rpc('booking_sequence', {
      p_warehouse_ids: whIds, p_from: dateFrom, p_to: dateTo,
    })
    if (error) throw error
    return ok(res, data ?? [])
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Check scan validity (no save) ───────────────────────────

// Pallet KHÔNG nằm trong tồn khả dụng của kho này → phân biệt 3 trường hợp cho THÔNG BÁO ĐÚNG:
//  (a) sai định dạng tem đơn vị khác  (b) ĐÃ HẾT TỒN / ĐÃ XUẤT (+ truy vết chuyến + số xe đã chở)
//  (c) thật sự chưa nhập kho. Trace pallet→chuyến theo từng bước (OutboundScanEntry→Item.do_id→Delivery.gdo_id→GDO),
//  giống lookupPalletGdos (nested embed 3 bảng dễ vỡ) — chỉ 1 pallet nên vài query nhỏ là chấp nhận được.
async function palletUnavailableFail(res: Response, qr: string, warehouseId: string | null | undefined) {
  const hint = await wrongFormatHint(qr)
  if (hint) return fail(res, hint, 404)
  const { data: past } = await supabase.from('InventoryEntry')
    .select('id, location:Location!location_id(warehouse_id)').eq('pallet_code', qr)
  const rows = (past ?? []) as { location?: { warehouse_id?: string | null } | null }[]
  const existed = warehouseId ? rows.some(r => r.location?.warehouse_id === warehouseId) : rows.length > 0
  if (!existed) return fail(res, `Pallet "${qr}" chưa được nhập kho — kiểm tra lại phiếu nhập inbound`, 404)
  // Truy vết chuyến đã xuất pallet này (lần xuất gần nhất)
  let where = ''
  const { data: sc } = await supabase.from('OutboundScanEntry')
    .select('item_id').eq('pallet_code', qr).order('scanned_at', { ascending: false }).limit(1).maybeSingle()
  const itemId = (sc as { item_id: string | null } | null)?.item_id
  if (itemId) {
    const { data: it } = await supabase.from('OutboundItem').select('do_id').eq('id', itemId).maybeSingle()
    const doId = (it as { do_id: string | null } | null)?.do_id
    if (doId) {
      const { data: dv } = await supabase.from('OutboundDelivery').select('gdo_id').eq('id', doId).maybeSingle()
      const gdoId2 = (dv as { gdo_id: string | null } | null)?.gdo_id
      if (gdoId2) {
        const { data: g } = await supabase.from('GroupDeliveryOrder').select('group_code, license_plate').eq('id', gdoId2).maybeSingle()
        const gg = g as { group_code?: string | null; license_plate?: string | null } | null
        if (gg?.group_code) where = ` — đã xuất ở chuyến ${gg.group_code}${gg.license_plate ? ` (xe ${gg.license_plate})` : ''}`
      }
    }
  }
  return fail(res, `Pallet "${qr}" đã hết tồn (đã xuất hết)${where}`, 400)
}

// Chặn quét TRÙNG pallet CHỈ trong CÙNG chế độ (user chốt 22/07): người NHẶT LẺ và người XUẤT
// được quét CÙNG 1 pallet trên cùng mã (2 người 2 việc — số lượng đã có tồn khả dụng + reserve gác,
// không lấy quá được). Cùng chế độ vẫn chặn: chống quét đúp vô tình + offline replay dedup
// (scanQueue DUP_RE dựa vào lỗi "đã được quét" để xác nhận bản ghi đã lên từ lần gửi trước).
function dupScanQuery(itemId: string, qr: string, loose: boolean) {
  let q = supabase.from('OutboundScanEntry').select('id').eq('item_id', itemId).eq('pallet_code', qr)
  q = loose ? q.eq('is_loose_picking', true) : q.or('is_loose_picking.eq.false,is_loose_picking.is.null')
  return q.limit(1).maybeSingle()
}

/**
 * QUÉT NHẦM MÃ — thông báo phải nói MÃ HÀNG + TÊN, KHÔNG in id nội bộ.
 *
 * Bug thật (đo 06/09): hai nhánh quét xuất trả `pallet "904ac939-fbd6-…" không khớp với phiếu
 * "a431693b-b5b0-…"` — người quét cầm máy PDA đọc hai dãy uuid thì không biết mình vừa lấy hàng
 * gì và dòng hàng đang cần gì, trong khi màn NHẬP kho từ lâu đã nói tử tế
 * (`QR có "510000084" (KUN STC Hương Cam …) nhưng phiếu nhập yêu cầu "510000364"`).
 * Tra tên chỉ chạy trên ĐƯỜNG LỖI (hiếm) nên không thêm chi phí cho lượt quét bình thường.
 */
async function materialMismatchFail(
  res: Response, qr: string, palletMatId: string | null, itemMatId: string | null,
) {
  const ids = [palletMatId, itemMatId].filter(Boolean) as string[]
  // .limit(2) khai RÕ: danh sách này luôn đúng 1–2 id (pallet + dòng hàng), không bao giờ là
  // tập mở — nên không cần chunk/phân trang, và cổng tĩnh không phải đoán.
  const { data } = ids.length
    ? await supabase.from('Material').select('id, material_code, short_name').in('id', ids).limit(2)
    : { data: [] as { id: string; material_code: string; short_name: string | null }[] }
  const by = new Map(((data ?? []) as { id: string; material_code: string; short_name: string | null }[])
    .map(m => [m.id, m]))
  const label = (id: string | null): string => {
    const m = id ? by.get(id) : null
    if (!m) return 'mã không xác định'
    return `"${m.material_code}"${m.short_name ? ` (${m.short_name})` : ''}`
  }
  return fail(res, `Quét nhầm mã hàng — tem "${qr}" là ${label(palletMatId)} nhưng dòng hàng đang cần ${label(itemMatId)}`, 400)
}

export async function checkScanItem(req: Request, res: Response) {
  try {
    const { gdoId, itemId } = req.params
    const { qr_code, loose_picking_mode } = req.body as { qr_code: string; loose_picking_mode?: boolean }
    const qr = normalizeQR(qr_code ?? '')   // tem V2 (`;`) đệm space từng đoạn → chuẩn hóa để khớp pallet_code đã lưu
    if (!qr) return fail(res, 'qr_code là bắt buộc', 400)

    const [
      { data: gdo },
      { data: item, error: itemErr },
      { data: invList },
      { data: dupCheck },
    ] = await Promise.all([
      supabase.from('GroupDeliveryOrder').select(`status, started_at, warehouse_id, warehouse_type, delivery_date, ${INERT_COLS}, ${GDO_WORK_MODE}`).eq('id', gdoId).single(),
      itemOfGdo(itemId, gdoId),
      supabase.from('InventoryEntry').select('*, qa_status:QAStatus(code,name), location:Location!location_id(id, location_code, warehouse_id, is_pick_face)').eq('pallet_code', qr).in('status', ['IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING']),
      dupScanQuery(itemId, qr, !!loose_picking_mode),
    ])
    { const se = gdoScopeError(req, gdo as GdoScopeRow | null); if (se) return fail(res, se, 403) }   // kho + loại kho (OUT-06)
    const inv = ((invList ?? []) as any[]).find((e: any) => e.location?.warehouse_id === gdo?.warehouse_id) ?? null

    if (gdo?.status === 'PAUSED') return fail(res, 'Chuyến xe đang tạm dừng — không thể quét', 400)
    // Chuyến bất động (chờ dữ liệu SAP / kế hoạch đã bỏ): chặn CẢ nhặt lẻ — khác luật ngày tương lai,
    // vì ở đây chuyến chưa/không còn dòng hàng để soạn, không phải chuyện sớm hay muộn.
    { const inertErr = inertError(gdo as GdoInertState | null)
      if (inertErr) return fail(res, 422, 'TRIP_INERT', inertErr) }
    // Mirror guard của scanItem: preview cũng chặn sớm để người quét biết ngay lý do
    if (!loose_picking_mode && !(gdo as { started_at?: string | null } | null)?.started_at)
      return fail(res, 'Chuyến chưa Bắt đầu — bấm "Bắt đầu" chuyến (qua kiểm tra cổng/cân nếu kho yêu cầu) rồi mới quét xuất', 400)
    {
      // Chặn xuất sớm (đơn ngày tương lai) — nhặt lẻ được miễn (soạn hàng trước là chủ đích)
      const futErr = loose_picking_mode ? null : futureDateError((gdo as { delivery_date?: string | null } | null)?.delivery_date)
      if (futErr) return fail(res, 422, 'FUTURE_DATE', futErr)
    }
    if (itemErr || !item) return fail(res, 'Không tìm thấy mặt hàng', 404)
    // Kho Hướng dẫn: chưa chốt %Date thì chưa được lấy hàng (xem dateRuleGateError). Báo ở BƯỚC XEM
    // TRƯỚC luôn để người quét biết ngay trên màn, không phải bấm Lưu mới lộ.
    { const drErr = dateRuleGateError(gdo, item as DateRuleGateItem, loose_picking_mode ? 'nhặt lẻ' : 'lấy hàng')
      if (drErr) return fail(res, 422, 'DATE_RULE_REQUIRED', drErr) }
    if (item.status === 'COMPLETED') return fail(res, 'Mặt hàng này đã xuất đủ số lượng', 400)
    if (!inv) return palletUnavailableFail(res, qr, gdo?.warehouse_id)
    if (inv.qa_status_id && inv.qa_status?.code !== 'OK') {
      return fail(res, `Pallet bị giữ QA: ${inv.qa_status?.name ?? inv.qa_status_id} — không được xuất`, 400)
    }
    if (dupCheck) return fail(res, `Pallet "${qr}" đã được quét trong phiếu này`, 400)

    const available = Number(inv.cartons_remaining ?? inv.cartons_imported) - Number(inv.cartons_reserved ?? 0)
    if (available <= 0) return fail(res, `Pallet "${qr}" đã xuất hết số thùng`, 400)

    const remaining_on_item = Number(item.cartons_ordered) - Number(item.cartons_scanned)
    if (remaining_on_item <= 0) return fail(res, 'Mặt hàng đã đủ số lượng', 400)

    if (item.material_id && inv.material_id !== item.material_id) {
      return await materialMismatchFail(res, qr, inv.material_id ?? null, item.material_id)
    }

    // Shelf-life của mã: cần cho CẢ kiểm %Date lẫn kiểm luân chuyển → nạp MỘT lần.
    const matId = item.material_id ?? inv.material_id
    const { data: mat } = matId
      ? await supabase.from('Material').select('category, shelf_life_days, supplier_shelf_life_overrides').eq('id', matId).single()
      : { data: null }

    const dateReqPct = Number(item.date_required ?? 0)
    if (dateReqPct > 0) {
      // Ưu tiên HSD tường minh trên tem (V2) → không cần khai Shelf Life mã vẫn kiểm %Date được; fallback NSX+shelflife (V1).
      const pct = computePctDate(inv, mat)
      if (pct == null) return fail(res, `Pallet "${qr}" thiếu HSD hoặc NSX+Shelf Life — không thể kiểm tra %Date`, 400)
      if (pct < dateReqPct) {
        return fail(res, `%Date còn lại: ${Math.floor(pct)}% < yêu cầu ${dateReqPct}%`, 400)
      }
    }
    // Mức đã chốt trên dòng (tay / khách / kênh) — báo ngay ở bước xem trước, cùng luật với cửa ghi
    { const belowErr = dateRuleBelowError(inv as DateRulePallet, mat as MaterialShelfInfo | null, item as DateRuleGateItem, qr)
      if (belowErr) return fail(res, 400, 'DATE_RULE_BELOW', belowErr) }
    // Dòng chia phần: phần pallet này đạt đã đủ thì chặn ngay ở bước xem trước (cùng luật cửa ghi — OUT-11)
    { const allow = await splitAllowanceOf(item as DateRuleGateItem & { id: string }, mat as MaterialShelfInfo | null, inv as DateRulePallet)
      if (allow != null && allow <= 0) return fail(res, 400, 'DATE_RULE_SPLIT_FULL', splitFullMsg(qr, item as DateRuleGateItem)) }

    // Kiểm luân chuyển (FEFO/FIFO/LIFO theo cấu hình kho) — ở đây CHỈ báo cáo, không chặn: đây là
    // bước xem trước để FE hiện cảnh báo / hỏi lý do. Cửa chặn thật nằm ở scanItem (gọi thẳng API
    // vẫn phải qua đó — luật "lọc ở picker chỉ là gợi ý, gác ở BE").
    const rotCfg = (await rotationConfigOf(gdo?.warehouse_id ? [gdo.warehouse_id] : []))
      .of(gdo?.warehouse_id, (mat as { category?: string | null } | null)?.category)
    let rotation = await rotationCheckOf({
      entry: inv as RotationEntry, material: mat as MaterialShelfInfo | null,
      materialId: inv.material_id ?? null, warehouseId: gdo?.warehouse_id ?? null,
      principle: rotCfg.principle, required: rotCfg.required, source: rotCfg.source,
      rule: dateRuleOf(item as DateRuleGateItem),
      excludeEntryIds: await plannedEntryIdsOf(gdoId),
    })
    // CÙNG điều kiện cửa ghi scanItem (LOOSE_PICK_FACE_REQUIRED) — ST-36 (15/12)
    if (loose_picking_mode && rotCfg.required
      && (inv as { location?: { is_pick_face?: boolean | null } | null }).location?.is_pick_face !== true
      && (await pickFaceAcceptor(gdo?.warehouse_id)).accepts((mat as { category?: string | null } | null)?.category ?? null))
      rotation = { ...rotation, violation: true, pick_face_msg: looseFillMessage(rotation.best_location_code) }

    return res.json({
      success: true,
      data: {
        pallet_code:       qr,
        production_date:   inv.production_date ?? null,
        rotation,
        available_cartons: available,
        suggested_cartons: Math.min(available, remaining_on_item),
        // Vị trí phần còn lại: FE cần biết pallet đang ở đâu + còn bao nhiêu để hỏi "để hàng dư ở đâu"
        // (dư = pallet_remaining − số sắp xuất; nhặt lẻ thì luôn còn vì chỉ giữ hàng, không trừ).
        inventory_entry_id: inv.id,
        pallet_remaining:   Number(inv.cartons_remaining ?? inv.cartons_imported),
        location_id:        inv.location_id ?? null,
        location_code:      inv.location?.location_code ?? null,
        warehouse_id:       gdo?.warehouse_id ?? null,
      },
    })
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Scan QR for an item ──────────────────────────────────────

export async function scanItem(req: Request, res: Response) {
  try {
    if (!requireBaseQty(req, res)) return   // BASE UNIT: chặn payload bundle cũ (thùng thập phân)
    const { gdoId, itemId } = req.params
    const { qr_code, employee_id, cartons_override, loose_picking_mode, leftover_location_id, leftover_ui, rotation_override_reason } = req.body as { qr_code: string; employee_id?: string; cartons_override?: number; loose_picking_mode?: boolean; leftover_location_id?: string; leftover_ui?: boolean; rotation_override_reason?: string }
    const qr = normalizeQR(qr_code ?? '')   // tem V2 (`;`) đệm space từng đoạn → chuẩn hóa để khớp pallet_code đã lưu
    if (!qr) return fail(res, 'qr_code là bắt buộc', 400)

    const [
      { data: gdo },
      { data: item, error: itemErr },
      { data: invList },
      { data: dupCheck },
      { data: empCheck },
    ] = await Promise.all([
      supabase.from('GroupDeliveryOrder').select(`status, started_at, warehouse_id, warehouse_type, delivery_date, ${INERT_COLS}, ${GDO_WORK_MODE}`).eq('id', gdoId).single(),
      itemOfGdo(itemId, gdoId),
      supabase.from('InventoryEntry').select('*, qa_status:QAStatus(code,name), location:Location!location_id(warehouse_id, is_pick_face)').eq('pallet_code', qr).in('status', ['IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING']),
      dupScanQuery(itemId, qr, !!loose_picking_mode),
      employee_id
        ? supabase.from('Employee').select('id').eq('id', employee_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ])
    { const se = gdoScopeError(req, gdo as GdoScopeRow | null); if (se) return fail(res, se, 403) }   // kho + loại kho (OUT-06)
    const inv = ((invList ?? []) as any[]).find((e: any) => e.location?.warehouse_id === gdo?.warehouse_id) ?? null
    const resolved_employee_id = empCheck ? employee_id : null
    if (gdo?.status === 'PAUSED') return fail(res, 'Chuyến xe đang tạm dừng — không thể quét', 400)
    // Chuyến bất động (chờ dữ liệu SAP / kế hoạch đã bỏ): chặn CẢ nhặt lẻ — khác luật ngày tương lai,
    // vì ở đây chuyến chưa/không còn dòng hàng để soạn, không phải chuyện sớm hay muộn.
    { const inertErr = inertError(gdo as GdoInertState | null)
      if (inertErr) return fail(res, 422, 'TRIP_INERT', inertErr) }
    { const sapErr = await sapIssueError(gdoId, 'quét tiếp'); if (sapErr) return fail(res, 409, 'SAP_ISSUE_OPEN', sapErr) }
    // Chưa Bắt đầu → không quét (bug 01/08: quét lật IN_PROGRESS + trừ tồn, lách rule cổng/cân).
    // Nhặt lẻ pre-start (xe chưa tới) là chủ đích → miễn.
    if (!loose_picking_mode && !gdo?.started_at)
      return fail(res, 'Chuyến chưa Bắt đầu — bấm "Bắt đầu" chuyến (qua kiểm tra cổng/cân nếu kho yêu cầu) rồi mới quét xuất', 400)
    {
      // Chặn xuất sớm (đơn ngày tương lai — chuyến có thể bị đổi ngày SAU khi start) — nhặt lẻ miễn
      const futErr = loose_picking_mode ? null : futureDateError((gdo as { delivery_date?: string | null } | null)?.delivery_date)
      if (futErr) return fail(res, 422, 'FUTURE_DATE', futErr)
    }
    if (itemErr || !item) return fail(res, 'Không tìm thấy mặt hàng', 404)
    // Kho Hướng dẫn: chưa chốt %Date thì chưa được lấy hàng — cửa GHI, gác kể cả khi gọi thẳng API
    { const drErr = dateRuleGateError(gdo, item as DateRuleGateItem, loose_picking_mode ? 'nhặt lẻ' : 'lấy hàng')
      if (drErr) return fail(res, 422, 'DATE_RULE_REQUIRED', drErr) }
    if (item.status === 'COMPLETED') return fail(res, 'Mặt hàng này đã xuất đủ số lượng', 400)
    if (!inv) return palletUnavailableFail(res, qr, gdo?.warehouse_id)
    if (inv.qa_status_id && inv.qa_status?.code !== 'OK') {
      return fail(res, `Pallet bị giữ QA: ${inv.qa_status?.name ?? inv.qa_status_id} — không được xuất`, 400)
    }

    // Fetch shelf_life_days + cấu hình luân chuyển của kho song song (cả hai chỉ cần dữ liệu bước trên)
    const matId = item.material_id ?? inv.material_id
    const [{ data: shelfMat }, rotResolver] = await Promise.all([
      matId
        ? supabase.from('Material').select('category, shelf_life_days, supplier_shelf_life_overrides, base_unit, entry_unit, units_per_carton').eq('id', matId).single()
        : Promise.resolve({ data: null }),
      rotationConfigOf(gdo?.warehouse_id ? [gdo.warehouse_id] : []),
    ])
    const rotCfg = rotResolver.of(gdo?.warehouse_id, (shelfMat as { category?: string | null } | null)?.category)
    const rotation = await rotationCheckOf({
      entry: inv as RotationEntry, material: shelfMat as MaterialShelfInfo | null,
      materialId: inv.material_id ?? null, warehouseId: gdo?.warehouse_id ?? null,
      principle: rotCfg.principle, required: rotCfg.required, source: rotCfg.source,
      rule: dateRuleOf(item as DateRuleGateItem),
      excludeEntryIds: await plannedEntryIdsOf(gdoId),
    })

    // ── CHẶN khi kho bật "bắt buộc lấy đúng thứ tự" ──────────────────────────
    // Van xả PHẢI có: pallet đúng thứ tự có thể đang nằm dưới chồng / bị chắn / rách. Không có
    // đường ra hợp lệ thì người quét kẹt giữa ca và sẽ tự tìm cách lách (quét pallet khác rồi sửa
    // số, hoặc bỏ không quét) — tệ hơn hẳn so với cho qua kèm LÝ DO có vết.
    let rotationOverride: string | null = null
    if (rotation.required && rotation.violation) {
      const raw  = String(rotation_override_reason ?? '').trim()
      const code = raw.split(':')[0].trim()
      if (!canRotationOverride(req))
        return fail(res, 422, 'ROTATION_VIOLATION', `${rotationBlockMessage(rotation)} Cần người có quyền duyệt lấy khác thứ tự.`)
      if (!isRotationReason(code))
        return fail(res, 422, 'ROTATION_REASON_REQUIRED', `${rotationBlockMessage(rotation)} Chọn lý do để tiếp tục.`)
      rotationOverride = raw.slice(0, 200)
    }
    // ── CHẶN nhặt lẻ NGOÀI vị trí nhặt lẻ khi kho bật "bắt buộc lấy đúng thứ tự" ──────────────
    // Kho tích bắt buộc = cam kết đi đúng thứ tự luân chuyển. Hàng lẻ lấy bằng TAY, nên lô đúng thứ
    // tự phải được FILL xuống vị trí nhặt lẻ rồi mới nhặt: nhặt thẳng trên kệ vừa nguy hiểm (tầng
    // 4) vừa để kho lẻ mãi giữ lô mới không ai đụng — tức chính lô cũ ở lại kho. Luật + van xả:
    // `services/loosePickFace.ts`. Đo 15/09: 0/153 kho đang tích, nên cửa này nằm im tới khi kho bật.
    // Điều kiện phải hỏi theo LOẠI KHO của chính mã đang quét: kho khai ô lẻ cho FG01 mà chặn cả hàng
    // FG02 thì loại đó không ai lấy được — Fill hàng không có đích nào để hạ nó xuống (vá 15/09).
    if (loose_picking_mode && rotCfg.required
      && (inv as { location?: { is_pick_face?: boolean | null } | null }).location?.is_pick_face !== true
      && (await pickFaceAcceptor(gdo?.warehouse_id)).accepts(shelfMat?.category ?? null)) {
      const raw  = String(rotation_override_reason ?? '').trim()
      const code = raw.split(':')[0].trim()
      const msg  = looseFillMessage(rotation.best_location_code)
      if (!canRotationOverride(req))
        return fail(res, 422, 'LOOSE_PICK_FACE_REQUIRED', `${msg} Cần người có quyền duyệt lấy khác thứ tự.`)
      if (!isRotationReason(code))
        return fail(res, 422, 'ROTATION_REASON_REQUIRED', `${msg} Chọn lý do để tiếp tục.`)
      rotationOverride = raw.slice(0, 200)
    }
    // %Date pallet: ưu tiên HSD tường minh trên tem (V2) → fallback NSX+shelflife (V1). Tính 1 lần, tái dùng cho check + lưu.
    const pctRaw = computePctDate(inv, shelfMat)

    // Kiểm tra % shelf life còn lại nếu item có yêu cầu
    const dateReqPct = Number(item.date_required ?? 0)
    if (dateReqPct > 0) {
      if (pctRaw == null) {
        return fail(res, `Pallet "${qr}" thiếu HSD hoặc NSX+Shelf Life — không thể kiểm tra %Date`, 400)
      }
      if (pctRaw < dateReqPct) {
        return fail(res, `%Date còn lại: ${Math.floor(pctRaw)}% < yêu cầu ${dateReqPct}%`, 400)
      }
    }
    // Mức đã chốt trên dòng (tay / khách / kênh) — CỬA GHI: gọi thẳng API vẫn phải qua đây
    { const belowErr = dateRuleBelowError(inv as DateRulePallet, shelfMat as MaterialShelfInfo | null, item as DateRuleGateItem, qr)
      if (belowErr) return fail(res, 400, 'DATE_RULE_BELOW', belowErr) }
    // Dòng chia phần: pallet chỉ được lấp phần nó đạt còn trống (OUT-11) — hết chỗ thì chặn, còn thì giới hạn SL
    const splitAllow = await splitAllowanceOf(item as DateRuleGateItem & { id: string }, shelfMat as MaterialShelfInfo | null, inv as DateRulePallet)
    if (splitAllow != null && splitAllow <= 0) return fail(res, 400, 'DATE_RULE_SPLIT_FULL', splitFullMsg(qr, item as DateRuleGateItem))

    if (item.material_id && inv.material_id !== item.material_id) {
      return await materialMismatchFail(res, qr, inv.material_id ?? null, item.material_id)
    }

    if (dupCheck) return fail(res, `Pallet "${qr}" đã được quét trong phiếu này`, 400)

    const available = Number(inv.cartons_remaining ?? inv.cartons_imported) - Number(inv.cartons_reserved ?? 0)
    if (available <= 0) return fail(res, `Pallet "${qr}" đã xuất hết số thùng`, 400)
    const remaining_on_item = Number(item.cartons_ordered) - Number(item.cartons_scanned)
    if (remaining_on_item <= 0) return fail(res, 'Mặt hàng đã đủ số lượng', 400)

    let cap = Math.min(available, remaining_on_item)
    if (splitAllow != null) cap = Math.min(cap, splitAllow)

    if (loose_picking_mode) {
      const { data: looseEntries } = await supabase.from('OutboundScanEntry')
        .select('cartons_scanned').eq('item_id', itemId).eq('is_loose_picking', true)
      const loose_scanned = (looseEntries ?? []).reduce((s: number, e: any) => s + Number(e.cartons_scanned), 0)
      const loose_remaining = looseProgress({ ordered: Number(item.cartons_ordered), scanned: Number(item.cartons_scanned),
        loose: Number(item.loose_picking), looseScanned: loose_scanned }).remaining
      if (loose_remaining <= 0) return fail(res, 'Mặt hàng đã đủ số lượng nhặt lẻ', 400)
      cap = Math.min(cap, loose_remaining)
    }

    // BASE UNIT: cartons_override từ FE = SỐ BASE — mã có entry phải nguyên (0,5 hộp không tồn tại)
    // Số âm / 0 / không phải số ⇒ 422, KHÔNG kẹp về 1 (bản cũ kẹp: gửi -5 vẫn trừ tồn 1 thùng — QA đêm 22/12, F6)
    const overrideGiven = cartons_override != null && String(cartons_override) !== ''
    if (overrideGiven) {
      const ov = Number(cartons_override)
      if (!Number.isFinite(ov) || ov <= 0) return fail(res, 422, 'INVALID_QTY', 'Số lượng lấy phải là số lớn hơn 0')
      const ie = qtyIntegerError(ov, (shelfMat ?? null) as MatUnitsQ | null)
      if (ie) return fail(res, ie, 422)
    }
    const wanted = overrideGiven ? Math.min(Number(cartons_override), cap) : cap

    // ── ĐẶT GẠCH HẠN MỨC DÒNG HÀNG (nguyên tử) TRƯỚC KHI GHI BẤT CỨ THỨ GÌ ──────────
    // Nhặt lẻ chưa xác nhận thì dòng hàng KHÔNG được tự COMPLETE dù đủ số — hỏi trước vì trạng thái
    // mới được chốt ngay trong lượt đặt gạch này.
    const { data: unconfirmedLoose } = await supabase.from('OutboundScanEntry')
      .select('id').eq('item_id', itemId).eq('is_loose_picking', true).eq('loose_confirmed', false)
    const blockComplete = (unconfirmedLoose ?? []).length > 0
    const ordered = Number(item.cartons_ordered)
    const statusOfTotal = loose_picking_mode ? () => 'IN_PROGRESS' : (n: number) => (n >= ordered && !blockComplete) ? 'COMPLETED' : 'IN_PROGRESS'
    const claimed = splitAllow != null
      ? await claimSplitQuota(item as DateRuleGateItem & { id: string }, shelfMat as MaterialShelfInfo | null, inv as DateRulePallet, wanted, ordered, statusOfTotal)
      : await claimItemQuota(itemId, wanted, ordered, statusOfTotal, !loose_picking_mode && !blockComplete)
    if (claimed === 'SPLIT_FULL') return fail(res, 400, 'DATE_RULE_SPLIT_FULL', splitFullMsg(qr, item as DateRuleGateItem))
    if (claimed === 'FULL') return fail(res, 'Mặt hàng đã đủ số lượng — người khác vừa quét xong', 400)
    if (claimed === null)   return fail(res, 'Dòng hàng này đang có nhiều người cùng quét — thử lại', 409)
    const to_take = claimed.grant
    // TỔNG mới do chính lượt đặt gạch chốt ra — khớp đúng con số vừa ghi vào DB, khỏi đọc lại.
    const claimedTotal = claimed.total
    // Từ đây trở đi hạn mức đã là CỦA MÌNH: mọi đường thoát lỗi phải NHẢ lại, nếu không dòng hàng
    // sẽ kẹt "đã quét" số hàng chưa hề rời kệ.
    const releaseQuota = () => addItemScanned(itemId, -to_take, n => n >= ordered ? 'COMPLETED' : n > 0 ? 'IN_PROGRESS' : 'PENDING')

    // ── PALLET ĐI KHÔNG HẾT → BẮT KHAI VỊ TRÍ CHO PHẦN CÒN LẠI (user chốt 30/07) ──
    // Nhặt lẻ chỉ GIỮ hàng (reserve), remaining không đổi ⇒ pallet luôn còn hàng trên đó.
    // Kiểm vị trí TRƯỚC khi ghi bất cứ thứ gì: sai vị trí thì không được để lại scan entry mồ côi.
    const palletRemaining = Number(inv.cartons_remaining ?? inv.cartons_imported)
    const leftoverQty = loose_picking_mode ? palletRemaining : palletRemaining - to_take
    let moveLeftoverTo: string | null = null
    if (leftoverQty > 0) {
      const pick = String(leftover_location_id ?? '').trim()
      // ⚠️ KHÔNG chặn bundle CŨ (PWA còn cache bản trước 30/07): giao diện cũ không có ô chọn vị trí
      // nên người quét KHÔNG CÓ CÁCH NÀO tuân thủ — chặn ở đây là khoá luôn việc quét của họ
      // (đúng lỗi user gặp 30/07: "không thấy nút chọn vị trí mà lưu thì báo chưa chọn").
      // `leftover_ui` = cờ FE bản mới TỰ KHAI có ô chọn ⇒ chỉ bản mới mới bị siết; bản cũ giữ
      // hành vi cũ (pallet dư ở nguyên chỗ). App tự cập nhật nên cửa sổ này rất ngắn.
      if (!pick && !leftover_ui) {
        // bản cũ (không khai cờ, không gửi vị trí) → GIỮ CHỖ CŨ y như trước, KHÔNG lỗi.
        // Phải thoát hẳn khối này: pick rỗng mà chạy tiếp sẽ tra Location id='' → 422 "không tồn tại".
      } else if (!pick) {
        await releaseQuota()
        return fail(res, `Pallet còn ${qtyLabel(leftoverQty, (shelfMat ?? null) as MatUnitsQ | null)} chưa xuất — phải chọn vị trí để phần còn lại (giữ chỗ cũ hoặc chọn vị trí khác)`, 422)
      } else if (pick !== KEEP_LOCATION && pick !== inv.location_id) {
        const { data: loc } = await supabase.from('Location')
          .select('id, location_code, is_active, warehouse_id').eq('id', pick).maybeSingle()
        if (!loc || !loc.is_active || loc.warehouse_id !== gdo?.warehouse_id) await releaseQuota()
        if (!loc)           return fail(res, 'Vị trí đã chọn không tồn tại', 422)
        if (!loc.is_active) return fail(res, `Vị trí ${loc.location_code} đang ngưng sử dụng — chọn vị trí khác`, 422)
        if (loc.warehouse_id !== gdo?.warehouse_id)
          return fail(res, `Vị trí ${loc.location_code} không thuộc kho của chuyến xe này`, 422)
        moveLeftoverTo = pick
      }
    }

    // ── HÀNG DƯ ĐẶT SANG Ô KHÁC = MỘT LẦN CẤT HÀNG (user chốt 18/08) ────────────────────
    // Bốc xong còn dư mà mang sang ô mới thì đó đúng nghĩa "đưa hàng vào ô đó" ⇒ phải theo cùng
    // quy tắc cất của kho: mức CẢNH BÁO thì cho qua + nói ra, mức BẮT BUỘC thì không cho.
    // "Giữ chỗ cũ" KHÔNG chấm: pallet đã nằm sẵn ở đó, chặn chỉ tạo ngõ cụt (không cho giữ mà cũng
    // chẳng dời được hàng đi đâu) — luật là "không ĐƯA hàng vào", không phải "không được ở lại".
    let putLeftoverWarn: string | null = null
    if (moveLeftoverTo) {
      const put = await guardPutaway({
        warehouseId: gdo?.warehouse_id ?? null,
        locationId:  moveLeftoverTo,
        incoming: {
          material_id:     inv.material_id,
          ncc_id:          inv.ncc_id ?? null,
          production_date: inv.production_date ?? null,
          import_date:     inv.import_date ?? null,   // phần lẻ giữ ngày nhập của pallet gốc (kho FIFO so trộn date theo ngày nhập)
          expiry_date:     inv.expiry_date ?? null,
          shelf_life_days: inv.shelf_life_days ?? null,
        },
        overrideReason: (req.body as { putaway_override_reason?: unknown }).putaway_override_reason,
        canOverride:    canPutawayOverride(req),
        material:       shelfMat as MaterialShelfInfo | null,
      })
      if (put.error) {
        await releaseQuota()
        return fail(res, put.error.code === 'FORBIDDEN' ? 403 : 422, put.error.code, put.error.message)
      }
      putLeftoverWarn = put.warning
    }

    // pct_date tại thời điểm quét — khóa cứng, không thay đổi theo thời gian (dùng lại pctRaw đã tính trên)
    const pct_date: number | null = pctDateShown(pctRaw)

    const t = now()

    // Insert scan entry TRƯỚC khi thay đổi inventory — nếu lỗi thì không có gì bị ảnh hưởng
    const scanId = randomUUID()
    const { error: insertErr } = await supabase.from('OutboundScanEntry').insert({
      id: scanId, item_id: itemId, inventory_entry_id: inv.id,
      pallet_code: qr, cartons_scanned: to_take,
      nmsx: inv.nmsx ?? null,   // NMSX (đoạn 6 QR) kế thừa từ pallet tồn
      production_date: inv.production_date ?? null,
      // Vết luân chuyển — chốt cứng tại thời điểm quét (kho đổi cấu hình sau không làm đổi nghĩa
      // dòng cũ). best_available_date CŨ không ghi nữa: nghĩa của nó là MIN(NSX) chỉ đếm
      // IN_STOCK/PARTIAL, lệch với luật quét thật.
      rotation_principle:       rotation.principle,
      rotation_violation:       rotation.violation,
      rotation_best_date:       rotation.best_date,
      rotation_override_reason: rotationOverride,
      pct_date,
      is_loose_picking: !!loose_picking_mode,
      // AI QUÉT — lấy từ body, THIẾU thì rơi về người đang đăng nhập (17/09). `employee_id` do
      // CLIENT gửi nên bundle cũ / tích hợp / script không gửi là mất vết mà không ai thấy: đo
      // staging 17/09 **288/288 dòng quét xuất không có tên người**. Sổ pallet trả lời câu "ai
      // tác động vào hàng" mà đúng bước làm tồn giảm nhiều nhất lại trống thì sổ vô dụng.
      scanned_by: resolved_employee_id ?? actorUuid(req), scanned_at: t,
      created_at: t, updated_at: t,
    })
    if (insertErr) {
      await releaseQuota()
      // 23503: pallet vừa bị xoá giữa lúc đọc và ghi (hoàn tác tách, xoá pallet vừa nhập) — đua thường gặp, không phải hỏng
      if (insertErr.code === '23503') return fail(res, 409, 'STOCK_CHANGED', `Pallet "${qr}" vừa được người khác hoàn tác hoặc xóa — kiểm lại tem rồi quét lại`)
      return fail(res, `Lỗi lưu scan entry: ${insertErr.message}`, 500, req.originalUrl)
    }

    // Hạn mức đã đặt gạch ở trên ⇒ tổng mới là con số CHÍNH THỨC, không đọc lại bản chụp cũ.
    let new_scanned = to_take

    // Chuyển vị trí phần dư NGAY SAU khi trừ/giữ tồn, TRƯỚC khi cộng dồn item: hỏng (vị trí vừa
    // bị người khác lấp đầy) thì hoàn nguyên đúng thao tác vừa làm + xóa scan entry rồi báo 409 —
    // không bao giờ để lại trạng thái "đã trừ tồn mà không biết hàng dư nằm đâu".
    const applyLeftoverMove = async (revert: () => Promise<unknown>): Promise<string | null> => {
      if (!moveLeftoverTo) return null
      const err = await moveLeftoverPallet(inv.id, moveLeftoverTo, resolved_employee_id ?? actorUuid(req), t,
        { location_id: inv.location_id ?? null, pallet_code: inv.pallet_code ?? qr }, req.user?.name ?? null)
      if (!err) return null
      await revert()
      await supabase.from('OutboundScanEntry').delete().eq('id', scanId)
      return err
    }

    // Loose picking: giữ hàng (reserve) thay vì xuất ngay; item không tự COMPLETE
    let new_item_status: string
    if (loose_picking_mode) {
      new_item_status = 'IN_PROGRESS'
      // Giữ hàng (reserve) an toàn đua: chỉ +reserved, KHÔNG đụng remaining.
      // Nếu tồn vừa bị thao tác khác đổi liên tục → rollback scan entry đã insert để không lệch.
      const reserved = await reserveInventoryExact(inv.id, to_take)
      if (!reserved.ok) {
        await supabase.from('OutboundScanEntry').delete().eq('id', scanId)
        await releaseQuota()
        return fail(res, reserved.message, reserved.status)
      }
      const moveErr = await applyLeftoverMove(() => adjustInventoryAtomic(inv.id, 0, -to_take))
      if (moveErr) { await releaseQuota(); return fail(res, moveErr, 409) }
      const cum = claimedTotal ?? await currentItemScanned(itemId)
      if (cum != null) new_scanned = cum
    } else {
      // Trừ tồn NGUYÊN TỬ chống đua + chống xuất-quá-tồn (trước đây ghi mù remaining=available-to_take
      // → 2 người quét cùng pallet làm mất cập nhật / xuất quá số). Lỗi → rollback scan entry đã insert.
      const consumed = await consumeInventoryExact(inv.id, to_take)
      if (consumed !== true) {
        await supabase.from('OutboundScanEntry').delete().eq('id', scanId)
        await releaseQuota()
        return fail(res, consumed === false
          ? `Pallet "${qr}" vừa được người khác xuất bớt — tồn không đủ, quét lại`
          : 'Tồn kho mã này đang bận (nhiều người thao tác) — thử lại', 409)
      }
      const moveErr = await applyLeftoverMove(() => adjustInventoryAtomic(inv.id, to_take, 0))
      if (moveErr) { await releaseQuota(); return fail(res, moveErr, 409) }
      // Tổng + trạng thái đã được chốt NGUYÊN TỬ lúc đặt gạch hạn mức; ở đây chỉ đọc lại con số
      // thật để trả về cho màn quét (người khác có thể vừa quét thêm dòng này).
      const cum = claimedTotal ?? await currentItemScanned(itemId)
      if (cum != null) new_scanned = cum
      new_item_status = (new_scanned >= ordered && !blockComplete) ? 'COMPLETED' : 'IN_PROGRESS'
    }

    // Nhặt lẻ mode: skip DO/GDO cascade khi chưa bắt đầu (xe chưa tới)
    const skipCascade = !!loose_picking_mode && !gdo?.started_at

    if (!skipCascade) {
      // Parallel: count pending items in DO + count pending DOs in GDO (gdoId đã biết từ params)
      // Item đã được UPDATE ở bước trên nên count phản ánh trạng thái mới
      const [{ count: pendingItems }, { count: pendingDOs }] = await Promise.all([
        supabase.from('OutboundItem')
          .select('id', { count: 'exact', head: true })
          .eq('do_id', item.do_id).neq('status', 'COMPLETED'),
        supabase.from('OutboundDelivery')
          .select('id', { count: 'exact', head: true })
          .eq('gdo_id', gdoId).neq('status', 'COMPLETED').neq('id', item.do_id),
      ])
      const doCompleted = pendingItems === 0
      const gdoCompleted = doCompleted && pendingDOs === 0
      await Promise.all([
        supabase.from('OutboundDelivery')
          .update({ status: doCompleted ? 'COMPLETED' : 'IN_PROGRESS', updated_at: t })
          .eq('id', item.do_id),
        supabase.from('GroupDeliveryOrder')
          .update({
            status:          'IN_PROGRESS',
            last_scanned_at: t,
            ...(gdoCompleted ? { scan_completed_at: t } : {}),
            updated_at:      t,
          })
          .eq('id', gdoId),
      ])
    }

    // ── KẾ HOẠCH LẤY HÀNG: đóng việc theo lượt quét (Directed Work 1c) ──────────────────────────
    // Quét là SỰ THẬT; kế hoạch chỉ đi theo. KHÔNG chặn gì ở đây (chế độ Hướng dẫn là chỉ đường,
    // không phải rào), và mọi lỗi ở khối này KHÔNG được làm hỏng lượt quét đã ghi xong.
    try {
      // Pallet TƯƠNG ĐƯƠNG (cùng mã · cùng NSX; 08/10: kể cả KHÁC Ô) với pallet kế hoạch ghim thì cũng là ĐÚNG việc
      // (user 14/09: "43 pallet chung một date thì pallet nào cũng được") — markTaskDoneByScan tự đổi ghim.
      const closed = await markTaskDoneByScan(gdoId, inv.id as string, scanId, req.user?.name ?? null, itemId)
      // Quét pallet KHÁC DATE so với mọi việc treo: bỏ một việc treo của dòng rồi sắp bù — kế hoạch tự lành
      if (!closed) await skipOnePendingOfItem(gdoId, itemId, 'OTHER_PALLET', req.user?.name ?? null)
      // Pallet này đang là việc của CHUYẾN KHÁC (hai chuyến cùng cần một pallet) → chuyến kia mất
      // pallet, phải biết ngay và được sắp bù
      await skipTasksOnForeignScan(inv.id as string, gdoId, req.user?.name ?? null)
      if (!closed) await planGdoTasks(gdoId, req.user?.name ?? null)
    } catch (e) {
      recordBackgroundFailure(String((e as Error)?.message ?? e), 'TASK_SYNC_FAILED', req.originalUrl, e)
    }

    return ok(res, {
      scan_entry: { id: scanId, pallet_code: qr, cartons_scanned: to_take },
      item: { ...item, cartons_scanned: new_scanned, status: new_item_status },
      leftover: leftoverQty > 0 ? { qty: leftoverQty, moved: !!moveLeftoverTo } : null,
      // Kho chưa bật "bắt buộc" → đã chuyển rồi nhưng NÓI RA (hook FE bật toast). Khác màn quét
      // NHẬP (im lặng): ở đây vị trí vừa được chọn ngay lượt này, chưa qua cửa duyệt nào.
      ...(putLeftoverWarn ? { putaway_warning: putLeftoverWarn } : {}),
    })
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Delete scan entry (hủy QR đã quét) ─────────────────────

export async function deleteScanEntry(req: Request, res: Response) {
  try {
    const { gdoId, itemId, scanId } = req.params

    const [{ data: gdo }, { data: itemRef }] = await Promise.all([
      supabase.from('GroupDeliveryOrder').select('status, warehouse_id, warehouse_type').eq('id', gdoId).single(),
      itemOfGdo(itemId, gdoId, 'id'),
    ])
    { const se = gdoScopeError(req, gdo as GdoScopeRow | null); if (se) return fail(res, se, 403) }   // kho + loại kho (OUT-06)
    if (gdo?.status === 'PAUSED') return fail(res, 'Chuyến xe đang tạm dừng — không thể xóa QR', 400)
    { const closedErr = closedTripError(gdo?.status); if (closedErr) return fail(res, 409, 'TRIP_CLOSED', closedErr) }
    if (!itemRef) return fail(res, 'Không tìm thấy mặt hàng', 404)

    const { data: found } = await supabase.from('OutboundScanEntry')
      .select('id').eq('id', scanId).eq('item_id', itemId).maybeSingle()
    if (!found) return fail(res, 'Không tìm thấy bản ghi quét', 404)

    const t = now()

    // CHIẾM trước, hoàn tồn sau (10/12, rà Gemini OUT-03): bản cũ hoàn tồn rồi mới xoá ⇒ hai lượt xoá cùng một QR (bấm đúp, mạng
    // chập chờn, hai máy) đều đọc thấy dòng và đều hoàn ⇒ tồn tăng gấp đôi. Nay chỉ lượt XOÁ ĐƯỢC dòng mới hoàn tồn.
    const { data: gone, error: delErr } = await supabase.from('OutboundScanEntry').delete().eq('id', scanId)
      .select('cartons_scanned, is_loose_picking, loose_confirmed, inventory_entry_id')
    if (delErr) return fail(res, delErr)
    if (!gone?.length) return fail(res, 409, 'ALREADY_REMOVED', 'QR này vừa được xoá ở phiên khác — tải lại để xem số mới.')
    const scan = gone[0]   // dòng LÚC XOÁ, không dùng bản đọc trước: "Check nhặt lẻ" có thể vừa trừ tồn xong ở giữa ⇒ hoàn sai cột
    if (scan.inventory_entry_id) {
      // Công thức chung ở utils/scanRelease (đã xác nhận ⇒ chỉ hoàn remaining; reserved đã nhả lúc xác nhận)
      const d = scanReleaseDelta(scan)
      await adjustInventoryAtomic(scan.inventory_entry_id, d.remaining, d.reserved)
    }

    // Recalculate item
    const { data: item } = await supabase.from('OutboundItem')
      .select('*').eq('id', itemId).single()
    if (item) {
      const settled = await settleItemScanned(itemId, -Number(scan.cartons_scanned), Number(item.cartons_ordered))
      if (!settled) return fail(res, 409, 'STOCK_BUSY', 'Đã xóa lượt quét và trả tồn, nhưng dòng hàng đang quá nhiều người thao tác nên chưa trừ được số đã xuất — báo quản lý kiểm lại dòng này')
      const newItemStatus = settled.status

      // Recalculate DO
      const { data: siblingItems } = await supabase.from('OutboundItem')
        .select('id, status').eq('do_id', item.do_id)
      const allStatuses = (siblingItems ?? []).map((i: any) =>
        i.id === itemId ? newItemStatus : i.status
      )
      const doCompleted   = allStatuses.every((s: string) => s === 'COMPLETED')
      const doAnyProgress = allStatuses.some((s: string) => s !== 'PENDING')
      const doStatus      = doCompleted ? 'COMPLETED' : doAnyProgress ? 'IN_PROGRESS' : 'PENDING'
      const { data: doRow } = await supabase.from('OutboundDelivery')
        .update({ status: doStatus, updated_at: t })
        .eq('id', item.do_id).select('gdo_id').single()

      // Recalculate GDO (respect started_at — once started, minimum IN_PROGRESS)
      if (doRow?.gdo_id) {
        const { data: gdo } = await supabase.from('GroupDeliveryOrder')
          .select('started_at').eq('id', gdoId).single()
        const { data: siblingDOs } = await supabase.from('OutboundDelivery')
          .select('id, status').eq('gdo_id', doRow.gdo_id)
        const doStatuses = (siblingDOs ?? []).map((d: any) =>
          d.id === item.do_id ? doStatus : d.status
        )
        const gdoCompleted   = doStatuses.every((s: string) => s === 'COMPLETED')
        const gdoAnyProgress = doStatuses.some((s: string) => s !== 'PENDING')
        let gdoStatus = gdoAnyProgress ? 'IN_PROGRESS' : 'PENDING'
        if (gdo?.started_at && gdoStatus === 'PENDING') gdoStatus = 'IN_PROGRESS'
        await supabase.from('GroupDeliveryOrder')
          .update({
            status: gdoStatus,
            ...(!gdoCompleted ? { scan_completed_at: null } : {}),
            updated_at: t,
          }).eq('id', doRow.gdo_id)
      }
    }

    return ok(res, { success: true })
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Confirm loose picking entries for an item ────────────────

export async function confirmLoosePickingItem(req: Request, res: Response) {
  try {
    const { gdoId, itemId } = req.params
    const { employee_id } = req.body as { employee_id?: string }

    const [{ data: gdo }, { data: item }, { data: empCheck }] =
      await Promise.all([
        supabase.from('GroupDeliveryOrder').select(`status, started_at, warehouse_id, warehouse_type, delivery_date, ${INERT_COLS}, ${GDO_WORK_MODE}`).eq('id', gdoId).single(),
        itemOfGdo(itemId, gdoId),
        employee_id
          ? supabase.from('Employee').select('id').eq('id', employee_id).maybeSingle()
          : Promise.resolve({ data: null }),
      ])
    const confirmed_by = empCheck ? employee_id : null

    { const se = gdoScopeError(req, gdo as GdoScopeRow | null); if (se) return fail(res, se, 403) }   // kho + loại kho (OUT-06)
    if (gdo?.status === 'PAUSED') return fail(res, 'Chuyến xe đang tạm dừng', 400)
    { const closedErr = closedTripError(gdo?.status); if (closedErr) return fail(res, 409, 'TRIP_CLOSED', closedErr) }
    { const inertErr = inertError(gdo as GdoInertState | null)
      if (inertErr) return fail(res, 422, 'TRIP_INERT', inertErr) }
    if (!item) return fail(res, 'Không tìm thấy mặt hàng', 404)
    // 22/12 (user chốt): soạn nhặt lẻ chỉ GIỮ HÀNG; trừ tồn là bước kiểm lại lúc xuất ⇒ chuyến phải đã Bắt đầu (màn hình vốn chỉ hiện nút khi đó)
    if (!(gdo as { started_at?: string | null } | null)?.started_at)
      return fail(res, 409, 'TRIP_NOT_STARTED', 'Chuyến chưa Bắt đầu — hàng nhặt lẻ đang được giữ. Bấm "Bắt đầu" chuyến rồi mới Check nhặt lẻ (trừ tồn).')
    // Kho Hướng dẫn: XÁC NHẬN nhặt lẻ là bước TRỪ TỒN THẬT ⇒ cũng phải có %Date đã chốt như xuất
    { const drErr = dateRuleGateError(gdo, item as DateRuleGateItem, 'nhặt lẻ')
      if (drErr) return fail(res, 422, 'DATE_RULE_REQUIRED', drErr) }
    // SOẠN nhặt lẻ trước ngày = OK (chỉ giữ hàng/reserved), nhưng XÁC NHẬN = TRỪ TỒN THẬT = hàng rời kho
    // ⇒ phải đúng ngày xuất (probe 02/08: đây là đường lách FUTURE_DATE duy nhất còn trừ được tồn).
    const clFutErr = futureDateError((gdo as { delivery_date?: string | null } | null)?.delivery_date)
    if (clFutErr) return fail(res, 422, 'FUTURE_DATE',
      `${clFutErr} (Hàng đã soạn vẫn được giữ — chỉ chờ đến ngày xuất mới xác nhận.)`)

    const t = now()

    // ── CHIẾM NGUYÊN TỬ (atomic claim) ────────────────────────────
    // Chiếm các loose entry CHƯA xác nhận bằng MỘT câu UPDATE...RETURNING (1 statement = atomic + row-lock).
    // Hai lượt confirm đồng thời: lượt đầu set loose_confirmed=true & nhận rows; lượt sau khớp 0 dòng (vì
    // loose_confirmed đã = true) → nhận [] → KHÔNG trừ tồn lần nữa. Đây là CHỐT chống "2 người xác nhận cùng lúc".
    const { data: claimed, error: claimErr } = await supabase.from('OutboundScanEntry')
      .update({ loose_confirmed: true, loose_confirmed_at: t, loose_confirmed_by: confirmed_by, updated_at: t })
      .eq('item_id', itemId).eq('is_loose_picking', true).eq('loose_confirmed', false)
      .select('id, inventory_entry_id, cartons_scanned')
    if (claimErr) return fail(res, `Lỗi DB: ${claimErr.message}`, 500)
    if (!claimed?.length) return fail(res, 'Không có nhặt lẻ chờ xác nhận', 400)

    // Gộp số thùng cần trừ theo inventory_entry_id (CHỈ trên các entry vừa chiếm được — của riêng request này)
    const invDeduct = new Map<string, number>()
    for (const entry of (claimed as any[])) {
      if (entry.inventory_entry_id) {
        invDeduct.set(entry.inventory_entry_id, (invDeduct.get(entry.inventory_entry_id) ?? 0) + Number(entry.cartons_scanned))
      }
    }

    // Trừ remaining + reserved từng InventoryEntry an toàn đua (optimistic-lock + retry)
    for (const [invId, amount] of invDeduct) {
      await adjustInventoryAtomic(invId, -amount, -amount)
    }

    // Re-check item completion
    const newItemStatus = (await settleItemScanned(itemId, 0, Number(item.cartons_ordered)))?.status ?? 'IN_PROGRESS'

    // Cascade DO → GDO (chỉ khi xe đã bắt đầu)
    if (gdo?.started_at) {
      const { data: siblingItems } = await supabase.from('OutboundItem')
        .select('id, status').eq('do_id', item.do_id)
      const doCompleted = (siblingItems ?? []).every((i: any) =>
        i.id === itemId ? newItemStatus === 'COMPLETED' : i.status === 'COMPLETED'
      )
      const { data: doRow } = await supabase.from('OutboundDelivery')
        .update({ status: doCompleted ? 'COMPLETED' : 'IN_PROGRESS', updated_at: t })
        .eq('id', item.do_id).select('gdo_id').single()

      if (doRow?.gdo_id) {
        const { data: siblingDOs } = await supabase.from('OutboundDelivery')
          .select('status').eq('gdo_id', doRow.gdo_id)
        const gdoCompleted = (siblingDOs ?? []).every((d: any) =>
          d.id === item.do_id ? doCompleted : d.status === 'COMPLETED'
        )
        await supabase.from('GroupDeliveryOrder')
          .update({
            status:          'IN_PROGRESS',
            last_scanned_at: t,
            ...(gdoCompleted ? { scan_completed_at: t } : {}),
            updated_at:      t,
          })
          .eq('id', doRow.gdo_id)
      }
    }

    return ok(res, { confirmed: (claimed as any[]).length })
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Lưu thủ công nhặt lẻ (hàng no-QR: POSM/Loscam) ───────────
// Ghi số thùng nhặt lẻ THỦ CÔNG (không quét camera) cho mã không-QR. Upsert 1 loose scan entry
// (is_loose_picking=true, CHƯA xác nhận) + RESERVE tồn theo delta — trừ tồn thật khi "Check nhặt lẻ".
// Entry POSM chung có location_id=null → tra theo cột warehouse_id trực tiếp (KHÔNG join Location như scanItem).
export async function manualLooseItem(req: Request, res: Response) {
  try {
    if (!requireBaseQty(req, res)) return   // BASE UNIT: chặn payload bundle cũ (thùng thập phân)
    const { gdoId, itemId } = req.params
    const { cartons } = req.body as { cartons?: number }
    if (cartons == null || !Number.isFinite(Number(cartons)) || Number(cartons) < 0) return fail(res, 'Số thùng không hợp lệ', 400)

    const [{ data: gdo }, { data: item }] = await Promise.all([
      supabase.from('GroupDeliveryOrder').select(`status, warehouse_id, warehouse_type, ${INERT_COLS}, warehouse:Warehouse(inventory_mode, work_mode)`).eq('id', gdoId).single(),
      itemOfGdo(itemId, gdoId, 'id, do_id, material_id, material_code_raw, cartons_ordered, cartons_scanned, loose_picking, date_rule, date_required, material:Material!material_id(material_code, no_qr_tracking, base_unit, entry_unit, units_per_carton, shelf_life_days, supplier_shelf_life_overrides)'),
    ])
    { const se = gdoScopeError(req, gdo as GdoScopeRow | null); if (se) return fail(res, se, 403) }   // kho + loại kho (OUT-06)
    if (gdo?.status === 'PAUSED') return fail(res, 'Chuyến xe đang tạm dừng — không thể cập nhật', 400)
    { const closedErr = closedTripError(gdo?.status); if (closedErr) return fail(res, 409, 'TRIP_CLOSED', closedErr) }
    { const inertErr = inertError(gdo as GdoInertState | null)
      if (inertErr) return fail(res, 422, 'TRIP_INERT', inertErr) }
    if (!item) return fail(res, 'Không tìm thấy mặt hàng', 404)
    // Kho Hướng dẫn: ghi số nhặt lẻ thủ công (hàng no-QR) cũng là lấy hàng ⇒ chốt %Date trước.
    // Ghi số 0 = HOÀN lại phần đã soạn: luật là "chưa chốt thì chưa lấy", không phải "không sửa sai".
    if (Number(cartons) > 0) {
      const drErr = dateRuleGateError(gdo, item as DateRuleGateItem, 'nhặt lẻ')
      if (drErr) return fail(res, 422, 'DATE_RULE_REQUIRED', drErr)
    }

    // BASE UNIT: cartons = SỐ BASE (nhặt lẻ đếm hộp nguyên) — mã có entry phải nguyên
    {
      const ie = qtyIntegerError(Number(cartons), (item.material ?? null) as MatUnitsQ | null)
      if (ie) return fail(res, ie, 422)
    }

    const gdoMode = (gdo as { warehouse?: { inventory_mode?: string | null } | null } | null)?.warehouse?.inventory_mode
    if (!effectiveNoQr((item.material as any)?.no_qr_tracking, gdoMode)) return fail(res, 'Chỉ áp dụng cho hàng không theo dõi QR', 400)
    const matCode: string | null = (item.material as any)?.material_code ?? item.material_code_raw ?? null
    if (!matCode || !gdo?.warehouse_id) return fail(res, 'Thiếu mã hàng hoặc kho', 400)

    // Loose entries hiện có → tính effective loose + tìm bản ghi thủ công đang sửa
    const { data: looseEntries } = await supabase.from('OutboundScanEntry')
      .select('id, cartons_scanned, loose_confirmed, inventory_entry_id, pallet_code')
      .eq('item_id', itemId).eq('is_loose_picking', true)
    const existing = (looseEntries ?? []).find((e: any) => !e.loose_confirmed && e.pallet_code === matCode) as
      { id: string; cartons_scanned: number } | undefined
    const oldQty          = Number(existing?.cartons_scanned ?? 0)
    const looseScannedTot = (looseEntries ?? []).reduce((s: number, e: any) => s + Number(e.cartons_scanned), 0)
    const effectiveLoose  = looseProgress({ ordered: Number(item.cartons_ordered), scanned: Number(item.cartons_scanned),
      loose: Number(item.loose_picking), looseScanned: looseScannedTot }).effective
    const otherLoose      = looseScannedTot - oldQty
    const looseCap        = Math.max(0, effectiveLoose - otherLoose)

    // Tồn chung theo warehouse_id trực tiếp (entry POSM location_id=null).
    // KHÔNG maybeSingle: pool no-QR có thể 2+ dòng cùng pallet_code sau nhập lại (bài học
    // ed92e2a — maybeSingle gặp 2 dòng trả error → 404 "chưa có tồn" OAN dù tồn dư; POSM
    // mode ALL 24/08 đi qua đây hằng ngày). Bản ghi soạn cũ giữ ĐÚNG dòng đã reserve;
    // bản ghi mới chọn dòng khả dụng cao nhất.
    const [{ data: invRows }, qaHold] = await Promise.all([
      supabase.from('InventoryEntry').select(POOL_COLS)
        .eq('pallet_code', matCode).eq('warehouse_id', gdo.warehouse_id)
        .gt('cartons_remaining', -1).limit(50),
      qaHoldIds(),
    ])
    const pool = ((invRows ?? []) as PoolRow[])
    const availOf = (r: PoolRow) => Number(r.cartons_remaining ?? r.cartons_imported ?? 0) - Number(r.cartons_reserved ?? 0)
    // OUT-10 (14/12, rà Gemini): dòng MỚI chỉ chọn trong dòng lấy được — cùng luật cửa tồn gộp (isPoolPickable: trạng thái + QA giữ) và
    // mức date của dòng đơn. Bản cũ chọn dòng nhiều tồn nhất bất kể QA ⇒ dòng QA giữ 50 thắng dòng sạch 20, giữ chỗ báo "QA giữ" oan;
    // và không xét date ⇒ đơn chốt ≥ 80 % giữ được hàng còn 10 %.
    const gate = dateGateOf(item as DateRuleGateItem)
    const shelf = (item.material ?? null) as MaterialShelfInfo | null
    const pickable = pool.filter(r => isPoolPickable(r, qaHold) && (!gate || poolRowMeetsDate(r, shelf, gate)))
    const existingEntryId = (looseEntries ?? []).find((e: any) => !e.loose_confirmed && e.pallet_code === matCode)?.inventory_entry_id as string | undefined
    // Bản ghi soạn cũ giữ ĐÚNG dòng đã giữ chỗ (để sửa giảm / hoàn); ghi THÊM vào dòng cũ thì dòng đó cũng phải còn lấy được
    const existingRow = existingEntryId ? pool.find(r => r.id === existingEntryId) : undefined
    if (existingRow && Number(cartons) > oldQty && !pickable.some(r => r.id === existingRow.id))
      return fail(res, 422, 'DATE_RULE_REQUIRED', `Dòng tồn đang soạn của mã "${matCode}" không còn lấy được (QA giữ hoặc dưới mức date của dòng này) — hạ số về 0 rồi soạn lại`)
    const invEntry = existingRow ?? [...pickable].sort((a, b) => availOf(b) - availOf(a))[0]
    if (!invEntry) {
      if (gate && pool.some(r => isPoolPickable(r, qaHold)))
        return fail(res, 422, 'DATE_RULE_REQUIRED', `Mã "${matCode}" không còn dòng tồn đạt mức date của dòng này (${describeDateRule(gate)}) — đổi mức ở Quy định date nếu muốn xuất hàng này`)
      return fail(res, `Mã "${matCode}" chưa có tồn trong kho — kiểm tra phiếu nhập`, 404)
    }

    // OUT-07: KHÔNG làm tròn — mã đo (KG / L) nhặt 2,6 là 2,6 (mã có thùng đã bị qtyIntegerError chặn số lẻ ở trên)
    let newQty = Math.min(Number(cartons), looseCap)
    // Cap theo tồn khả dụng (remaining - reserved) + phần đang giữ của chính bản ghi này (oldQty)
    const availForThis = Number(invEntry.cartons_remaining ?? invEntry.cartons_imported ?? 0) - Number(invEntry.cartons_reserved ?? 0) + oldQty
    if (newQty > availForThis) newQty = Math.max(0, availForThis)
    const delta = newQty - oldQty

    // RESERVE delta nguyên tử (không trừ remaining — trừ khi confirm). delta<0 = nhả bớt.
    if (delta > 0) {
      const r2 = await reserveInventoryExact(invEntry.id, delta)
      if (!r2.ok) return fail(res, r2.message, r2.status)
    } else if (delta < 0) {
      const ok2 = await adjustInventoryAtomic(invEntry.id, 0, delta)
      if (!ok2) return fail(res, 'Tồn kho mã này đang bận (nhiều người thao tác) — thử lại', 409)
    }

    const t = now()
    // Upsert bản ghi lẻ thủ công
    if (existing) {
      if (newQty === 0) await supabase.from('OutboundScanEntry').delete().eq('id', existing.id)
      else await supabase.from('OutboundScanEntry').update({ cartons_scanned: newQty, updated_at: t }).eq('id', existing.id)
    } else if (newQty > 0) {
      await supabase.from('OutboundScanEntry').insert({
        id: randomUUID(), item_id: itemId, inventory_entry_id: invEntry.id,
        pallet_code: matCode, cartons_scanned: newQty,
        is_loose_picking: true, loose_confirmed: false,
        scanned_by: actorUuid(req),   // cửa ghi số TAY (hàng không tem) — trước 17/09 không ghi ai cả
        scanned_at: t, created_at: t, updated_at: t,
      })
    }

    // Cập nhật cartons_scanned của item theo delta (chưa complete — loose chưa xác nhận)
    if (delta !== 0) await addItemScanned(itemId, delta, n => n === 0 ? 'PENDING' : 'IN_PROGRESS')

    return ok(res, { scan_entry: { pallet_code: matCode, cartons_scanned: newQty } })
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── List loose picking items (nhặt lẻ) ──────────────────────

const looseCsv = (v?: string | string[]) => {
  const out = parseListParam(v) ?? []
  return out.length ? out : null
}

// Ô chọn bộ lọc trang Nhặt lẻ — tính trên phạm vi NGÀY + KHO trong DB (đường cũ dựng option từ
// tập đã tải về trình duyệt, phân trang xong sẽ chỉ còn giá trị của trang đang xem).
export async function getLoosePickingFacets(req: Request, res: Response) {
  const { warehouse_id, date, date_from, date_to } = req.query as Record<string, string | undefined>
  const scope = req.user?.warehouse_scope !== 'NATIONAL' ? (req.user?.warehouse_ids ?? []) : null
  if (scope && warehouse_id && !scope.includes(warehouse_id)) return ok(res, {})
  const { data, error } = await supabase.rpc('loose_picking_facets', {
    p_wh_scope:     scope,
    p_cat_scope:    scopeCategoriesOf(req),
    p_warehouse_id: warehouse_id || null,
    p_from:         date || date_from || null,
    p_to:           date || date_to || null,
  })
  if (error) return fail(res, error)
  return ok(res, data ?? {})
}

// NÚT "TÍNH LẠI NHẶT LẺ" (user chốt 24/08 — sau khi đổi setting nhặt lẻ giữa chừng):
// setting KHÔNG hồi tố đơn đã tạo (chủ đích — số tự nhảy khi đang soạn là loạn hiện trường);
// đây là đường ÁP LẠI có kiểm soát, phạm vi hẹp:
// - Chỉ chuyến CHƯA BẮT ĐẦU (PENDING, không CHỜ SAP / NGỪNG) của MỘT kho (+ khoảng ngày nếu lọc).
// - Dòng đã soạn/giữ hoặc đã xác nhận: chỉ cập nhật khi số MỚI ≥ số ĐÃ SOẠN (nới rule 20→50 vẫn
//   lên 50 được, phần đã soạn giữ nguyên); số mới < số đã soạn → GIỮ NGUYÊN + đếm báo lại
//   (không tự cắt dưới số người ta đã soạn — muốn hạ thì gỡ soạn trước).
// - Số "Nhặt lẻ" nhập tay từ file cũ (chuyến origin EXCEL/LEGACY): giữ nguyên — trừ setting OFF
//   (OFF ép 0 mọi đường, vẫn qua gác "đã soạn" ở trên).
export async function recalcLoosePicking(req: Request, res: Response) {
  try {
    const { warehouse_id, date_from, date_to } = req.body as { warehouse_id?: string; date_from?: string; date_to?: string }
    if (!warehouse_id) return fail(res, 'Chọn Kho xuất trước khi tính lại — setting nhặt lẻ đặt theo kho', 422)
    if (req.user?.warehouse_scope !== 'NATIONAL' && !(req.user?.warehouse_ids ?? []).includes(warehouse_id))
      return fail(res, 'Kho ngoài phạm vi được gán', 403)

    const gdosAll = await fetchAllRowsParallel(() => {
      let q = supabase.from('GroupDeliveryOrder')
        .select('id, group_code, warehouse_type, origin, awaiting_sap, plan_dropped')
        .eq('warehouse_id', warehouse_id).eq('status', 'PENDING')
      if (date_from) q = q.gte('delivery_date', date_from)
      if (date_to)   q = q.lte('delivery_date', date_to)
      return q
    }) as { id: string; group_code: string; warehouse_type: string | null; origin: string | null; awaiting_sap?: boolean | null; plan_dropped?: boolean | null }[]
    // Chuyến bất động (chờ SAP / ngừng) không có gì để tính; scope Loại hàng = giao ≥1 như mọi cửa ghi GDO
    const gdos = gdosAll.filter(g => !g.awaiting_sap && !g.plan_dropped && categoryAllowed(req, g.warehouse_type))
    const originByGdo = new Map(gdos.map(g => [g.id, g.origin ?? null]))

    const dels = await fetchAllByIdChunks(gdos.map(g => g.id), chunk =>
      supabase.from('OutboundDelivery').select('id, gdo_id').in('gdo_id', chunk)) as { id: string; gdo_id: string }[]
    const gdoByDo = new Map(dels.map(d => [d.id, d.gdo_id]))
    const items = await fetchAllByIdChunks(dels.map(d => d.id), chunk =>
      supabase.from('OutboundItem').select('*').in('do_id', chunk).neq('status', 'CANCELLED')) as Record<string, any>[]

    // Số ĐÃ SOẠN/GIỮ/XÁC NHẬN per dòng (base) — gác "không cắt dưới số đã soạn"
    const looseScans = await fetchAllByIdChunks(items.map(i => String(i.id)), chunk =>
      supabase.from('OutboundScanEntry').select('item_id, cartons_scanned')
        .eq('is_loose_picking', true).in('item_id', chunk)) as { item_id: string; cartons_scanned: number }[]
    const scannedByItem = new Map<string, number>()
    for (const s of looseScans)
      scannedByItem.set(s.item_id, (scannedByItem.get(s.item_id) ?? 0) + Number(s.cartons_scanned || 0))

    const codes = [...new Set(items.map(i => String(i.material_code_raw ?? '').trim()).filter(Boolean))]
    const mats = await fetchAllByIdChunks(codes, chunk =>
      supabase.from('Material')
        .select('material_code, base_unit, entry_unit, units_per_carton, cartons_per_pallet, warehouse_pallet_overrides, category')
        .in('material_code', chunk)) as (MatPalletUnits & { material_code: string })[]
    const matByCode = new Map(mats.map(m => [String(m.material_code), m]))
    const loosePol = await looseConfigOf([warehouse_id])

    const changed: { id: string; from: number; to: number }[] = []
    let keptScanned = 0, keptManual = 0
    for (const it of items) {
      const gdoId = gdoByDo.get(String(it.do_id))
      if (!gdoId) continue
      const cur = Number(it.loose_picking ?? 0)
      const mu = matByCode.get(String(it.material_code_raw ?? '').trim()) ?? null
      const policy = loosePol.of(warehouse_id, mu?.category ?? null)
      const origin = originByGdo.get(gdoId)
      let next: number
      if (origin === 'EXCEL' || origin === 'LEGACY') {
        // Số nhặt lẻ nhập tay từ file — công thức không đè, chỉ OFF mới ép 0
        if (policy.mode !== 'OFF') { if (cur > 0) keptManual++; continue }
        next = 0
      } else {
        next = loosePalletRemainder(Number(it.cartons_ordered ?? 0), mu, warehouse_id, policy)
      }
      if (next === cur) continue
      const done = scannedByItem.get(String(it.id)) ?? 0
      if (next < done) { keptScanned++; continue }   // đã soạn nhiều hơn số mới → giữ, báo lại
      changed.push({ id: String(it.id), from: cur, to: next })
    }

    // ST-N01 (15/12): ghi ĐÚNG cột loose_picking qua RPC, có điều kiện "số vẫn như lúc đọc" + chuyến còn chưa bắt đầu + không dưới
    // số đã soạn (kiểm lại lúc ghi). Trước là upsert NGUYÊN BẢN CHỤP dòng đơn ⇒ ai chốt %Date / quét nhặt lẻ sớm / sửa ghi chú
    // trên cùng dòng đúng lúc đó bị ghi đè mất. Dòng vừa có người đổi thì bỏ qua và báo lại (bấm tính lại lần nữa).
    let updated = 0, skippedConcurrent = 0
    for (let i = 0; i < changed.length; i += 500) {
      const { data, error } = await supabase.rpc('outbound_items_set_loose', { p_rows: changed.slice(i, i + 500) })
      if (error) return fail(res, error)
      const r = (data ?? {}) as { updated?: number; skipped?: number }
      updated += Number(r.updated ?? 0); skippedConcurrent += Number(r.skipped ?? 0)
    }
    return ok(res, {
      gdos: gdos.length, items_checked: items.length, updated,
      kept_scanned: keptScanned, kept_manual: keptManual, skipped_concurrent: skippedConcurrent,
    })
  } catch (e) {
    return fail(res, e instanceof Error ? e.message : 'Lỗi tính lại nhặt lẻ')
  }
}

export async function listLoosePickingItems(req: Request, res: Response) {
  try {
    const { warehouse_id, date, date_from, date_to } = req.query as { warehouse_id?: string; date?: string; date_from?: string; date_to?: string }
    const q = req.query as Record<string, string | undefined>

    const scopeWhIds = req.user?.warehouse_scope !== 'NATIONAL'
      ? (req.user?.warehouse_ids ?? [])
      : []

    // Cắt theo Loại hàng được phép (đồng bộ listGDOs)
    const looseCats = scopeCategoriesOf(req)

    let effectiveWh: string[] | null = null
    if (scopeWhIds.length > 0) {
      const effective = warehouse_id
        ? scopeWhIds.filter(id => id === warehouse_id)
        : scopeWhIds
      if (effective.length === 0) return ok(res, { items: [], total: 0, page: 1, page_size: 0, items_n: 0, pending_n: 0, loose_total: 0, loose_done: 0 })
      effectiveWh = effective
    } else if (warehouse_id) {
      effectiveWh = [warehouse_id]
    }

    // TỰ RA LỆNH FILL (15/09) — xả hàng đợi đối chiếu (kho, ngày xuất), một RPC. Đặt ở ĐÂY chứ không
    // chỉ ở trang Việc cần làm: trang đó chỉ có nghĩa với kho Hướng dẫn, mà kho nhiều ô nhặt lẻ nhất
    // (Bàu Bàng, 25/28 ô) đang chạy THỦ CÔNG ⇒ móc một chỗ là bỏ sót đúng kho cần nhất. Chỉ chạy khi
    // người xem đang đứng ở MỘT kho cụ thể — lọc rỗng là "mọi kho trong phạm vi", không rõ kho nào.
    if (warehouse_id && effectiveWh?.length === 1) await autoFillSafe(warehouse_id)

    // TRANG = CHUYẾN XE, chọn trong RPC `loose_picking_page` (migration 20260728_loose_picking_paged_rpc.sql).
    // Đường cũ nạp HẾT chuyến trong khoảng ngày rồi mới lọc `loose_picking > 0` ở tầng thứ ba —
    // vừa không có trần, vừa ngược chiều (điều kiện chọn-lọc-nhất áp cuối cùng).
    const pageNum  = Math.max(1, parseInt(String(q.page ?? '1'), 10) || 1)
    const pageSize = Math.min(500, Math.max(1, parseInt(String(q.page_size ?? '100'), 10) || 100))
    const { data: pageData, error: pageErr } = await supabase.rpc('loose_picking_page', {
      p_wh_scope:     effectiveWh,
      p_cat_scope:    looseCats,
      p_warehouse_id: null,          // đã gộp vào p_wh_scope ở trên
      p_from:         date || date_from || null,
      p_to:           date || date_to || null,
      p_wh_types:     looseCsv(q.wh_types),
      p_export_types: looseCsv(q.export_types),
      p_dvvts:        looseCsv(q.dvvts),
      p_npps:         looseCsv(q.npps),
      p_search:       q.search || null,
      p_offset:       (pageNum - 1) * pageSize,
      p_limit:        pageSize,
    })
    if (pageErr) return fail(res, pageErr)
    const pd = (pageData ?? {}) as {
      gdo_ids?: string[]; items?: unknown[]; total?: number; items_n?: number; pending_n?: number
      loose_total?: number; loose_done?: number
    }
    const meta = {
      total: pd.total ?? 0, page: pageNum, page_size: pageSize,
      items_n: pd.items_n ?? 0, pending_n: pd.pending_n ?? 0,
      loose_total: Number(pd.loose_total ?? 0), loose_done: Number(pd.loose_done ?? 0),
    }
    const gdoIdsPage = pd.gdo_ids ?? []
    if (!gdoIdsPage.length) return ok(res, { items: [], ...meta })

    // RPC trả THẲNG items đầy đủ (material + gdo + loose_scanned — migration 20260729)
    // ⇒ 1 request thay vì 5 (trước: nạp GDO + OutboundDelivery + OutboundItem + OutboundScanEntry).
    if (pd.items) return ok(res, { items: pd.items, ...meta })

    // Nhánh dự phòng cửa sổ triển khai (code mới chạy trước khi migration được apply)
    const gdos = await fetchAllByIdChunks(gdoIdsPage, chunk => supabase.from('GroupDeliveryOrder')
      .select('id, group_code, delivery_date, planned_date, status, started_at, dvvt, warehouse_type, warehouse:Warehouse(id,code,name)')
      .in('id', chunk).order('id'))

    if (!gdos?.length) return ok(res, { items: [], ...meta })

    const gdoIds = (gdos as any[]).map((g: any) => g.id as string)
    // CHUNK id 300/lô — hàng nghìn id trong 1 `.in()` = URL quá dài → PostgREST Bad Request (đồng bộ listGDOs)
    const dos = await fetchAllByIdChunks(gdoIds, chunk => supabase.from('OutboundDelivery')
      .select('id, gdo_id, distributor_name').in('gdo_id', chunk).order('id'))

    const doIds = (dos ?? []).map((d: any) => d.id as string)
    if (!doIds.length) return ok(res, { items: [], ...meta })

    const items = await fetchAllByIdChunks(doIds, chunk => supabase.from('OutboundItem')
      .select('*, material:Material(id,material_code,short_name,base_unit,entry_unit,units_per_carton)')
      .in('do_id', chunk)
      .gt('loose_picking', 0)
      .neq('status', 'CANCELLED')
      .order('id'))

    if (!items?.length) return ok(res, { items: [], ...meta })

    const doToGdoId: Record<string, string> = {}
    for (const d of (dos ?? [])) doToGdoId[d.id] = d.gdo_id
    const gdoById: Record<string, any> = {}
    for (const g of (gdos as any[])) gdoById[g.id] = g

    const nppByGdo: Record<string, string[]> = {}
    for (const d of (dos ?? [])) {
      if (!nppByGdo[d.gdo_id]) nppByGdo[d.gdo_id] = []
      if (d.distributor_name && !nppByGdo[d.gdo_id].includes(d.distributor_name))
        nppByGdo[d.gdo_id].push(d.distributor_name)
    }

    // Tính loose_scanned (thùng thực sự quét qua chế độ nhặt lẻ) per item — chunk id + phân trang.
    const itemIds = (items as any[]).map((i: any) => i.id as string)
    const looseScans = await fetchAllByIdChunks(itemIds, chunk => supabase.from('OutboundScanEntry')
      .select('item_id, cartons_scanned').in('item_id', chunk).eq('is_loose_picking', true).order('id'))
    const looseScannedByItem: Record<string, number> = {}
    for (const scan of (looseScans ?? [])) {
      looseScannedByItem[scan.item_id] = (looseScannedByItem[scan.item_id] ?? 0) + Number(scan.cartons_scanned)
    }

    const exportTypeByGdo: Record<string, string | null> = {}
    for (const item of (items as any[])) {
      const gId = doToGdoId[item.do_id]
      if (gId && !exportTypeByGdo[gId] && item.export_type) exportTypeByGdo[gId] = item.export_type
    }

    const result = (items as any[]).map((item: any) => {
      const gdoId  = doToGdoId[item.do_id as string]
      const gdoRaw = gdoId ? gdoById[gdoId] : null
      const gdo    = gdoRaw ? { ...gdoRaw, distributor_names: nppByGdo[gdoId] ?? [], export_type: exportTypeByGdo[gdoId] ?? null } : null
      return { ...item, gdo, loose_scanned: looseScannedByItem[item.id] ?? 0 }
    })

    return ok(res, { items: result, ...meta })
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Get stock for manual-complete dialog ─────────────────────

export async function getManualItemStock(req: Request, res: Response) {
  try {
    const { gdoId, itemId } = req.params
    const [{ data: gdo }, { data: item }] = await Promise.all([
      supabase.from('GroupDeliveryOrder').select('warehouse_id, warehouse_type, warehouse:Warehouse(inventory_mode)').eq('id', gdoId).single(),
      itemOfGdo(itemId, gdoId, 'material_code_raw, cartons_ordered, cartons_scanned, material:Material!material_id(material_code, category)'),
    ])
    { const se = gdoScopeError(req, gdo as GdoScopeRow | null); if (se) return fail(res, se, 403) }   // kho + loại kho (OUT-06)
    if (!gdo || !item) return fail(res, 'Không tìm thấy', 404)
    const itemMat = item.material as unknown as { material_code?: string | null; category?: string | null } | null
    const materialCode = itemMat?.material_code ?? item.material_code_raw
    // GỘP qua mọi dòng cùng pallet_code (mã pool có thể có nhiều dòng sau khi xuất hết rồi nhập lại) — KHÔNG maybeSingle.
    // 25/11: số hiện = khả dụng THẬT (trừ hàng QA giữ + phần đang giữ cho nhặt lẻ) — cùng luật với lúc ghi (applyPoolAtomic)
    const pool = (await poolAvailable(gdo.warehouse_id as string, [materialCode])).get(materialCode)
    const sumRemaining = pool?.available ?? 0
    const sumImported  = pool?.imported ?? 0
    // Tồn gộp THEO NSX (kho QTY_DATE · kho QR bật "Hàng không tem theo NSX" — 26/11, cùng hàm với cửa ghi):
    // liệt kê pool theo NSX (cũ nhất trước) để FE cho chọn dòng date khi cần
    const invMode = (gdo as { warehouse?: { inventory_mode?: string | null } | null }).warehouse?.inventory_mode ?? null
    const poolPolicy = await noQrPoolPolicy(gdo.warehouse_id as string, itemMat?.category ?? null)
    const date_pools = poolPolicy.byDate
      ? [...(pool?.pools ?? new Map<string, number>()).entries()].filter(([, q]) => q > 0)
          .map(([d, q]) => ({ production_date: d || null, cartons_remaining: q }))
          .sort((a, b) => ((a.production_date ?? '9999-99-99') < (b.production_date ?? '9999-99-99') ? -1 : 1))
      : undefined
    return ok(res, {
      cartons_imported:  sumImported,
      cartons_remaining: sumRemaining,
      cartons_ordered:   item.cartons_ordered,
      cartons_scanned:   item.cartons_scanned ?? 0,
      inventory_mode:    invMode,                                           // NONE → không có trần tồn (FE)
      pool_by_date:      poolPolicy.byDate,                                 // hộp Lưu số lượng hiện ô chọn NSX + luôn có trần tồn
      ...(date_pools ? { date_pools } : {}),
      has_pool:          (pool?.rows ?? 0) > 0,                                   // có dòng tồn = được theo dõi
    })
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Manual complete item ─────────────────────────────────────

// ── GHI NHẬN/HOÀN pool no-QR NGUYÊN TỬ (bug #6 10/08 — hoàn tồn khống dưới bão 504) ──
// RPC outbound_pool_apply (migration 20260810d) gói TRỌN: khóa item → delta tính từ chính
// cartons_scanned trong transaction → trừ/hoàn pool có khóa dòng → update item + vết quét.
// Số truyền vào là TUYỆT ĐỐI (newQty) nên gọi lại lần 2 delta=0 — hoàn đôi bất khả thi;
// Vercel kill giữa chừng = rollback trọn, pool và scanned không bao giờ lệch nhau.
// Semantics pool GIỮ NGUYÊN applySharedPoolDelta cũ (đã gỡ 10/08): QTY/QTY_DATE thiếu →
// INSUFFICIENT; NONE/không dòng → OK không đụng tồn; QTY_DATE trừ FEFO + lọc NSX chọn tay;
// gộp đa-dòng cùng pallet_code (dòng EXPORTED nhập lại). claimOnlyPending=true thay cú
// CAS-claim + hoàn-bù của "Xuất luôn" (thua đua = CLAIM_LOST, KHÔNG đụng tồn).
type PoolApplyOutcome = { outcome: 'OK' | 'INSUFFICIENT' | 'CLAIM_LOST' | 'NOT_FOUND' | 'ROTATION'; inv_entry_id?: string | null; available?: number
  rotation?: { principle: RotationPrinciple; chosen_date: string | null; best_date: string | null }
  /** số dòng tồn bị loại vì dưới mức date của dòng đơn (chỉ khi INSUFFICIENT) */
  below_rule?: number }
/** Phần đuôi câu "không đủ tồn" khi có dòng tồn bị loại vì mức date — người đọc biết vì sao tồn có mà không lấy được */
const belowRuleNote = (r: PoolApplyOutcome): string => r.below_rule ? ` (đã loại ${r.below_rule} dòng tồn dưới mức date của dòng này)` : ''

// ── CỬA TỒN GỘP (Lưu thủ công · Xuất luôn · thêm vào chuyến) — 25/11 rà soát MES, user chốt: theo đúng luật của cửa cấp NVL / cửa quét:
//   • "lấy được" = trạng thái trong PICKABLE_STATUSES + KHÔNG bị QA giữ + khả dụng = còn − giữ cho nhặt lẻ (isPickEligible / availableOf);
//   • thứ tự lấy = nguyên tắc luân chuyển hiệu lực của kho × loại kho (rotationSortKey — CÙNG helper với cửa quét), truyền xuống RPC;
//   • kho BẮT BUỘC mà người chọn NSX không phải NSX phải lấy trước ⇒ chặn (không bắt buộc ⇒ cho qua, như cửa quét).
// Trước đây RPC cộng SUM(remaining) mọi dòng ⇒ lấy cả hàng QA giữ + phần đang giữ cho nhặt lẻ (xuất lố không ai biết).
type PoolRow = RotationEntry & { id: string; status: string | null; production_date?: string | null }
/** OUT-10 (14/12, rà Gemini nhóm 2): dòng tồn GỘP đạt mức date của dòng đơn? Đo bằng CHÍNH luật của cửa quét (palletMeetsDateRule).
 *  Khác cửa quét ở MỘT chỗ: dòng không mang ngày nào (kho không theo dõi NSX cho tồn gộp) thì không đo được và KHÔNG chặn — pallet có tem
 *  luôn có NSX, còn tồn gộp kho QTY có thể không; chặn ở đây là khoá chết mọi lượt xuất tay của dòng có quy định date. */
function poolRowMeetsDate(r: PoolRow, shelf: MaterialShelfInfo | null, rule: DateRule): boolean {
  if (!r.production_date && !(r as { expiry_date?: string | null }).expiry_date) return true
  return palletMeetsDateRule(r as DateRulePallet, shelf, rule)
}
/** Mức date mà cửa TRỪ tồn phải chốt cho dòng đơn — null = dòng không đòi mốc (FEFO / không khai). */
function dateGateOf(item: DateRuleGateItem | null | undefined): DateRule | null {
  const rule = item ? dateRuleOf(item) : null
  return rule && rule.kind !== 'FEFO' ? rule : null
}
const POOL_COLS = 'id, pallet_code, status, qa_status_id, cartons_remaining, cartons_imported, cartons_reserved, production_date, import_date, expiry_date, ncc_id, shelf_life_days'
const isPoolPickable = (r: PoolRow, qaHold: ReadonlySet<string>) =>
  (PICKABLE_STATUSES as readonly string[]).includes(String(r.status)) && isPickEligible(r, qaHold)
/** Khả dụng THẬT của tồn gộp theo mã (một lời gọi cho nhiều mã — chia lô 300) — số màn hình hiện = trần RPC trừ */
async function poolAvailable(warehouseId: string, codes: string[]): Promise<Map<string, { available: number; imported: number; rows: number; pools: Map<string, number> }>> {
  const qaHold = await qaHoldIds()
  const out = new Map<string, { available: number; imported: number; rows: number; pools: Map<string, number> }>()
  for (let i = 0; i < codes.length; i += 300) {
    const rows = await fetchAllRowsParallel(() => supabase.from('InventoryEntry').select(POOL_COLS)
      .eq('warehouse_id', warehouseId).in('pallet_code', codes.slice(i, i + 300)).order('id')) as (PoolRow & { pallet_code: string })[]
    for (const r of rows) {
      const o = out.get(r.pallet_code) ?? { available: 0, imported: 0, rows: 0, pools: new Map<string, number>() }
      o.rows += 1
      o.imported += Number(r.cartons_imported ?? 0)
      if (isPoolPickable(r, qaHold)) {
        const a = availableOf(r)
        o.available += a
        const d = String(r.production_date ?? '').slice(0, 10)
        o.pools.set(d, (o.pools.get(d) ?? 0) + a)
      }
      out.set(r.pallet_code, o)
    }
  }
  return out
}
/** Thứ tự lấy theo luân chuyển + kiểm NSX chọn tay (kho bắt buộc) — một mã */
async function poolPickOrder(warehouseId: string, materialCode: string, chosenDate: string | null, dateItem?: DateRuleGateItem | null) {
  const [{ data: rows, error }, { data: mat, error: mErr }, qaHold, rot] = await Promise.all([
    supabase.from('InventoryEntry').select(POOL_COLS).eq('warehouse_id', warehouseId).eq('pallet_code', materialCode).order('id').limit(1000),
    supabase.from('Material').select('category, shelf_life_days, supplier_shelf_life_overrides').eq('material_code', materialCode).limit(1).maybeSingle(),
    qaHoldIds(), rotationConfigOf([warehouseId]),
  ])
  if (error) throw error
  if (mErr) throw mErr
  const cfg = rot.of(warehouseId, (mat as { category?: string | null } | null)?.category ?? null)
  const shelf = (mat ?? null) as MaterialShelfInfo | null
  const eligible = ((rows ?? []) as PoolRow[]).filter(r => isPoolPickable(r, qaHold))
  const gate = dateGateOf(dateItem)
  const pickable = gate ? eligible.filter(r => poolRowMeetsDate(r, shelf, gate)) : eligible
  const keyed = pickable
    .map(r => ({ r, k: rotationSortKey(r, shelf, cfg.principle) }))
    .sort((a, b) => (a.k ?? Infinity) - (b.k ?? Infinity) || String(a.r.production_date ?? '').localeCompare(String(b.r.production_date ?? '')) || a.r.id.localeCompare(b.r.id))
  let violation: PoolApplyOutcome['rotation'] | null = null
  if (chosenDate && cfg.required && keyed.length) {
    const chosen = keyed.find(x => String(x.r.production_date ?? '').slice(0, 10) === chosenDate)
    if (chosen && isRotationViolation(chosen.k, keyed[0].k))
      violation = { principle: cfg.principle, chosen_date: chosenDate, best_date: String(keyed[0].r.production_date ?? '').slice(0, 10) || null }
  }
  // allow: có mức date ⇒ RPC CHỈ được trừ các dòng đạt (p_allow_ids); p_order_ids chỉ sắp thứ tự
  return { order: keyed.map(x => x.r.id), violation, allow: gate ? keyed.map(x => x.r.id) : null, belowRule: eligible.length - pickable.length }
}
async function applyPoolAtomic(args: {
  itemId: string; materialCode: string; warehouseId: string; mode?: string | null
  newQty: number; itemStatus: string; chosenDate?: string | null; claimOnlyPending?: boolean
  /** kiểm NSX chọn tay theo luân chuyển (chỉ khi GHI THÊM — sửa giảm / hoàn luôn cho) */
  enforceRotation?: boolean
  /** dòng đơn (date_rule / date_required) — có mức thì chỉ trừ dòng tồn đạt mức; chiều hoàn không bị ảnh hưởng */
  dateItem?: DateRuleGateItem | null
}): Promise<PoolApplyOutcome> {
  const pick = await poolPickOrder(args.warehouseId, args.materialCode, args.enforceRotation ? (args.chosenDate ?? null) : null, args.dateItem)
  if (pick.violation) return { outcome: 'ROTATION', rotation: pick.violation }
  const { data, error } = await supabase.rpc('outbound_pool_apply', {
    p_item_id: args.itemId, p_material_code: args.materialCode, p_warehouse_id: args.warehouseId,
    p_mode: args.mode ?? null, p_new_qty: args.newQty, p_item_status: args.itemStatus,
    p_chosen_date: args.chosenDate ?? null, p_claim_only_pending: args.claimOnlyPending ?? false,
    p_touch_pool: true, p_order_ids: pick.order, p_allow_ids: pick.allow,
  })
  if (error) throw new Error(error.message)
  const out = (data ?? { outcome: 'NOT_FOUND' }) as PoolApplyOutcome
  return out.outcome === 'INSUFFICIENT' && pick.belowRule > 0 ? { ...out, below_rule: pick.belowRule } : out
}

export async function manualCompleteItem(req: Request, res: Response) {
  try {
    if (!requireBaseQty(req, res)) return   // BASE UNIT: chặn payload bundle cũ (thùng thập phân)
    const { gdoId, itemId } = req.params

    const { cartons, production_date } = req.body as { cartons?: number; production_date?: string | null }
    // Số gửi lên phải hợp lệ — TUYỆT ĐỐI không fallback sang KH (số âm/NaN mà thành "xuất đủ" là mất hàng oan)
    if (cartons != null && (!Number.isFinite(Number(cartons)) || Number(cartons) < 0)) {
      return fail(res, 'Số thùng không hợp lệ — phải là số ≥ 0', 400)
    }

    const [{ data: gdo }, { data: item }] = await Promise.all([
      supabase.from('GroupDeliveryOrder').select(`status, started_at, warehouse_id, warehouse_type, delivery_date, ${INERT_COLS}, warehouse:Warehouse(inventory_mode, work_mode)`).eq('id', gdoId).single(),
      itemOfGdo(itemId, gdoId, 'id, do_id, material_id, material_type, material_code_raw, cartons_ordered, cartons_scanned, date_rule, date_required, material:Material!material_id(material_code, category, no_qr_tracking, base_unit, entry_unit, units_per_carton)'),
    ])
    { const se = gdoScopeError(req, gdo as GdoScopeRow | null); if (se) return fail(res, se, 403) }   // kho + loại kho (OUT-06)
    if (gdo?.status === 'PAUSED') return fail(res, 'Chuyến xe đang tạm dừng — không thể cập nhật', 400)
    { const closedErr = closedTripError(gdo?.status); if (closedErr) return fail(res, 409, 'TRIP_CLOSED', closedErr) }
    { const inertErr = inertError(gdo as GdoInertState | null)
      if (inertErr) return fail(res, 422, 'TRIP_INERT', inertErr) }
    { const sapErr = await sapIssueError(gdoId, 'Lưu thủ công'); if (sapErr) return fail(res, 409, 'SAP_ISSUE_OPEN', sapErr) }
    // Chưa Bắt đầu → không "Lưu thủ công" (bug 01/08: đường này lật IN_PROGRESS + trừ pool tồn,
    // lách rule cổng/cân — kho QTY/NONE dùng đường này là chính nên lỗ càng rộng)
    if (!(gdo as { started_at?: string | null } | null)?.started_at)
      return fail(res, 'Chuyến chưa Bắt đầu — bấm "Bắt đầu" chuyến (qua kiểm tra cổng/cân nếu kho yêu cầu) rồi mới ghi nhận số lượng', 400)
    if (!item) return fail(res, 'Không tìm thấy mặt hàng', 404)
    // Chặn xuất sớm CHỈ khi GHI THÊM. Sửa GIẢM / hoàn về 0 luôn cho phép — nếu không, chuyến lỡ bị
    // đẩy sang ngày tương lai sau khi đã ghi nhận sẽ KẸT: tồn đã trừ mà không đường nào trả lại
    // (probe 02/08 B2). Luật là "không xuất sớm", không phải "không sửa sai".
    const mcAdding = (cartons == null || Number(cartons) > Number(item.cartons_scanned))
    const mcFutErr = mcAdding
      ? futureDateError((gdo as { delivery_date?: string | null } | null)?.delivery_date)
      : null
    if (mcFutErr) return fail(res, 422, 'FUTURE_DATE', mcFutErr)
    // Kho Hướng dẫn: cùng lý do — GHI THÊM là lấy hàng, sửa GIẢM/hoàn thì luôn cho
    if (mcAdding) {
      const drErr = dateRuleGateError(gdo, item as DateRuleGateItem, 'lấy hàng')
      if (drErr) return fail(res, 422, 'DATE_RULE_REQUIRED', drErr)
    }

    // BASE UNIT: cartons từ FE = SỐ BASE — mã có entry phải là số nguyên
    if (cartons != null) {
      const ie = qtyIntegerError(Number(cartons), (item.material ?? null) as MatUnitsQ | null)
      if (ie) return fail(res, ie, 422)
    }
    // OUT-07 (14/12, rà Gemini): KHÔNG làm tròn — mã đo (KG / L) xuất 12,5 là 12,5; mã có thùng đã bị qtyIntegerError chặn số lẻ ở trên.
    const ctn = (cartons != null && Number(cartons) >= 0) ? Number(cartons) : Number(item.cartons_ordered)

    if (ctn > Number(item.cartons_ordered)) {
      return fail(res, 400, 'EXCEEDS_PLAN', `Số lượng (${qtyLabel(ctn, (item.material ?? null) as MatUnitsQ)}) vượt kế hoạch (${qtyLabel(Number(item.cartons_ordered), (item.material ?? null) as MatUnitsQ)})`)
    }

    // Kho QTY → ép no-QR hiệu lực (xuất tay qua pool dùng chung như mã no_qr_tracking)
    const gdoMode = (gdo as { warehouse?: { inventory_mode?: string | null } | null } | null)?.warehouse?.inventory_mode
    const isSpecial = effectiveNoQr((item.material as any)?.no_qr_tracking, gdoMode)

    // ── CỬA NÀY CHỈ DÀNH CHO HÀNG KHÔNG TEM ────────────────────────────────────
    // Với hàng CÓ tem, đường ghi nhận xuất là QUÉT. Nhánh dưới của hàm này ghi thẳng
    // `cartons_scanned = ctn` mà KHÔNG đụng tồn và KHÔNG đụng vết quét ⇒ gọi trên hàng có tem sẽ
    // làm bộ đếm của dòng hàng lệch khỏi vết quét thật VÀ lệch khỏi tồn đã trừ — đúng thứ bất biến
    // "bộ đếm = Σ vết quét" mà bộ QA đang gác. FE vốn chỉ hiện nút này cho hàng không tem
    // (`no_qr_tracking === true`), nên chặn ở đây là khớp FE, không cắt việc của ai.
    // Phát hiện 29/08 khi diễn tập 100 người: BE không hề gác, gọi thẳng API là desync được.
    if (!isSpecial) {
      return fail(res, 400, 'QR_ITEM_MANUAL_FORBIDDEN',
        'Mặt hàng này theo dõi bằng tem QR — ghi nhận xuất bằng cách QUÉT. Muốn sửa số đã ghi thì xóa lượt quét tương ứng.')
    }
    const specialMatCode: string | null = isSpecial ? ((item.material as any)?.material_code ?? item.material_code_raw ?? null) : null

    // Chỉ COMPLETED khi nhập đủ kế hoạch — thiếu thì IN_PROGRESS (giống hàng QR).
    // Muốn chốt đơn thiếu: sửa cartons_ordered xuống = thực xuất rồi mới hoàn thành.
    const newItemStatus = ctn >= Number(item.cartons_ordered) ? 'COMPLETED' : 'IN_PROGRESS'
    const t = now()

    if (isSpecial && item.material_id && gdo?.warehouse_id && specialMatCode) {
      // MỘT RPC nguyên tử: pool + item.cartons_scanned + vết quét cùng transaction (bug #6 10/08 —
      // trước đây 3 request rời, Vercel kill giữa chừng → lượt hoàn sau hoàn ĐÔI tồn khống)
      // Tồn gộp THEO NSX (kho QTY_DATE · kho QR bật "Hàng không tem theo NSX" — 26/11): chọn được NSX, RPC chạy luật
      // theo NSX (không có dòng tồn = THIẾU, không còn "mã không theo dõi"). Cùng hàm với hộp Lưu số lượng + cửa nhập tay.
      const mcPool = await noQrPoolPolicy(gdo.warehouse_id as string, (item.material as { category?: string | null } | null)?.category ?? item.material_type ?? null)
      const chosenDate = mcPool.byDate && production_date ? String(production_date).slice(0, 10) : null
      const r = await applyPoolAtomic({
        itemId, materialCode: specialMatCode, warehouseId: gdo.warehouse_id as string,
        mode: mcPool.poolMode, newQty: ctn, itemStatus: newItemStatus, chosenDate, enforceRotation: mcAdding,
        dateItem: item as DateRuleGateItem,
      })
      if (r.outcome === 'ROTATION' && r.rotation) {
        const rt = r.rotation
        return fail(res, 422, 'ROTATION_REQUIRED', `Kho bắt buộc lấy hàng theo ${ROTATION_LABEL[rt.principle]}: còn NSX ${rt.best_date ?? '?'} phải lấy trước NSX ${rt.chosen_date} — chọn NSX đó`)
      }
      if (r.outcome === 'INSUFFICIENT') {
        const mu = (item.material ?? null) as MatUnitsQ | null
        const oldCartons = Number(item.cartons_scanned) || 0
        return fail(res, 400, 'INSUFFICIENT_STOCK',
          `Không đủ tồn kho${chosenDate ? ` NSX ${chosenDate}` : ''} — còn ${qtyLabel(r.available ?? 0, mu)}${oldCartons > 0 ? `, cần thêm ${qtyLabel(ctn - oldCartons, mu)}` : ''}${belowRuleNote(r)}`)
      }
      if (r.outcome === 'NOT_FOUND') return fail(res, 'Không tìm thấy mặt hàng', 404)
    } else {
      await supabase.from('OutboundItem')
        .update({ status: newItemStatus, cartons_scanned: ctn, updated_at: t }).eq('id', itemId)
    }

    // Parallel: count pending items in DO + count pending DOs in GDO (gdoId đã biết từ params)
    const [{ count: pendingItems }, { count: pendingDOs }] = await Promise.all([
      supabase.from('OutboundItem')
        .select('id', { count: 'exact', head: true })
        .eq('do_id', item.do_id).neq('status', 'COMPLETED').neq('id', itemId),
      supabase.from('OutboundDelivery')
        .select('id', { count: 'exact', head: true })
        .eq('gdo_id', gdoId).neq('status', 'COMPLETED').neq('id', item.do_id),
    ])
    const doCompleted = pendingItems === 0 && newItemStatus === 'COMPLETED'
    const gdoCompleted = doCompleted && pendingDOs === 0
    await Promise.all([
      supabase.from('OutboundDelivery')
        .update({ status: doCompleted ? 'COMPLETED' : 'IN_PROGRESS', updated_at: t })
        .eq('id', item.do_id),
      supabase.from('GroupDeliveryOrder')
        .update({
          status:     'IN_PROGRESS',
          ...(gdoCompleted ? { scan_completed_at: t } : {}),
          updated_at: t,
        })
        .eq('id', gdoId),
    ])

    return ok(res, { success: true })
  } catch (e) { if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG); return fail(res, String(e)) }
}

// ─── Scan log (lịch sử quét xuất kho) ───────────────────────────────────────
export async function getScanLog(req: Request, res: Response) {
  const {
    from_date, to_date, warehouse_ids, material_category,
    group_code, distributor, delivery_code,
    pallet_code, material, machine_codes, cycles, scanner_name, nmsx,
    rotation,           // '' | 'BAD' (chỉ lượt sai thứ tự) | 'OK'
    page = '1', limit = '500',
  } = req.query

  const pageNum  = Math.max(1, parseInt(String(page), 10) || 1)
  const limitNum = Math.min(1000, Math.max(1, parseInt(String(limit), 10) || 500))
  const offset   = (pageNum - 1) * limitNum

  // Enforce warehouse scope from JWT
  const scopeWhIds = req.user?.warehouse_scope !== 'NATIONAL'
    ? (req.user?.warehouse_ids ?? [])
    : []
  let effectiveWarehouseIds: string | null = null
  if (scopeWhIds.length > 0) {
    const requested = parseListParam(warehouse_ids) ?? []
    const effective = requested.length > 0
      ? requested.filter(id => scopeWhIds.includes(id))
      : scopeWhIds
    if (effective.length === 0) return ok(res, { rows: [], total: 0, page: pageNum, limit: limitNum })
    effectiveWarehouseIds = effective.join(',')
  } else {
    effectiveWarehouseIds = warehouse_ids ? String(warehouse_ids) : null
  }

  // Scope Loại hàng: chọn loại ngoài phạm vi → rỗng; không chọn → cắt theo scope (RPC p_allowed_categories)
  const scanCats = scopeCategoriesOf(req)
  if (scanCats && material_category && !scanCats.includes(String(material_category))) {
    return ok(res, { rows: [], total: 0, page: pageNum, limit: limitNum })
  }
  const rpcParams: Record<string, unknown> = {
    p_from_date:         from_date         ? String(from_date)         : null,
    p_to_date:           to_date           ? String(to_date)           : null,
    p_warehouse_ids:     effectiveWarehouseIds,
    p_material_category: material_category ? String(material_category) : null,
    p_group_code:        group_code        ? String(group_code)        : null,
    p_distributor:       distributor       ? String(distributor)       : null,
    p_delivery_code:     delivery_code     ? String(delivery_code)     : null,
    p_pallet_code:       pallet_code       ? String(pallet_code)       : null,
    p_material:          material          ? String(material)          : null,
    p_machine_codes:     machine_codes     ? String(machine_codes)     : null,
    p_cycles:            cycles            ? String(cycles)            : null,
    p_scanner_name:      scanner_name      ? String(scanner_name)      : null,
    p_nmsx:              nmsx              ? String(nmsx)              : null,
    p_limit:  limitNum,
    p_offset: offset,
  }
  if (scanCats) rpcParams.p_allowed_categories = scanCats.join(',')
  const rotFilter = rotation === 'BAD' || rotation === 'OK' ? String(rotation) : null
  if (rotFilter) rpcParams.p_rotation = rotFilter
  let { data, error } = await supabase.rpc('get_outbound_scan_log', rpcParams)
  // Fallback khi RPC chưa lên bản mới (20260814d chưa apply): bỏ param lạ rồi gọi lại — trang
  // vẫn chạy, chỉ mất cột/bộ lọc luân chuyển.
  if (error && rotFilter && /p_rotation|function|schema cache/i.test(error.message)) {
    delete rpcParams.p_rotation
    ;({ data, error } = await supabase.rpc('get_outbound_scan_log', rpcParams))
  }
  // Fallback trước khi apply migration 20260702_scanlog_category_scope (RPC chưa có param mới)
  if (error && scanCats && /p_allowed_categories|function|schema cache/i.test(error.message)) {
    delete rpcParams.p_allowed_categories
    ;({ data, error } = await supabase.rpc('get_outbound_scan_log', rpcParams))
  }

  // Quá hạn tính khi đông người cùng truy vấn KHÔNG phải lỗi app: 503 kèm câu người dùng LÀM ĐƯỢC
  // gì đó (thu hẹp khoảng ngày / chọn 1 kho), thay vì 500 "Lỗi hệ thống" — mà 500 rác còn làm rule
  // cảnh báo "lỗi BE 24h" kêu oan (đo 29/08: 35 dòng error_logs của riêng màn này trong 3 giờ).
  if (error && isQueryTimeout(error)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
  if (error) return fail(res, error)

  const first = (data as any[])?.[0]
  const total = first?.total_count ?? 0
  // Tuân thủ luân chuyển của CẢ DẢI đang xem (không đổi theo bộ lọc rotation — xem ghi chú trong
  // migration 20260814d). measured = số lượt ĐO ĐƯỢC; dòng cũ/thiếu NSX-HSD không vào mẫu số.
  return ok(res, {
    rows: data ?? [], total, page: pageNum, limit: limitNum,
    rotation_violations: Number(first?.viol_count ?? 0),
    rotation_measured:   Number(first?.measured_count ?? 0),
  })
}

// SEARCH TỔNG lịch sử quét (user chốt 15/07): 1 ô tìm mọi thứ (QR pallet/tem thùng/NPP/tên
// hàng/mã hàng/DO/số xe/biển số/vị trí/người quét) — BYPASS chọn Kho+Loại kho ở FE nhưng
// VẪN cắt theo scope kho + loại hàng của user (JWT). RPC search_outbound_scan_log
// (migration 20260715_scanlog_search) — shape giống get_outbound_scan_log để FE tái dùng bảng.
export async function searchScanLog(req: Request, res: Response) {
  const { q, page = '1', limit = '500' } = req.query
  const query = normalizeQR(String(q ?? ''))   // tem V2 đệm space → chuẩn hóa như mọi điểm quét
  const pageNum  = Math.max(1, parseInt(String(page), 10) || 1)
  const limitNum = Math.min(1000, Math.max(1, parseInt(String(limit), 10) || 500))
  if (query.length < 2) return ok(res, { rows: [], total: 0, page: pageNum, limit: limitNum })

  // Scope kho từ JWT (không nhận warehouse_ids từ FE — search toàn phạm vi user được thấy)
  const whScope = req.user?.warehouse_scope !== 'NATIONAL' ? (req.user?.warehouse_ids ?? []) : []
  const scanCats = scopeCategoriesOf(req)
  const rpcParams: Record<string, unknown> = {
    p_q: query,
    p_warehouse_ids: whScope.length > 0 ? whScope.join(',') : null,
    p_allowed_categories: scanCats ? scanCats.join(',') : null,
    p_limit: limitNum,
    p_offset: (pageNum - 1) * limitNum,
  }
  const { data, error } = await supabase.rpc('search_outbound_scan_log', rpcParams)
  if (error) {
    // RPC chưa apply migration → báo rõ thay vì lỗi mù
    if (/search_outbound_scan_log|schema cache/i.test(error.message))
      return fail(res, 'Chức năng search chưa sẵn sàng — cần apply migration 20260715_scanlog_search', 503)
    if (isQueryTimeout(error)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
    return fail(res, error)
  }
  const rows = (data ?? []) as { total_count?: number }[]
  const total = rows[0]?.total_count ?? 0
  return ok(res, { rows, total: Number(total), page: pageNum, limit: limitNum })
}

export async function getScanLogFacets(req: Request, res: Response) {
  const { material_category, warehouse_ids, from_date, to_date } = req.query

  // Enforce warehouse scope từ JWT (giống getScanLog) → facets KHÔNG rò mã máy/chu kỳ kho khác
  const scopeWhIds = req.user?.warehouse_scope !== 'NATIONAL'
    ? (req.user?.warehouse_ids ?? [])
    : []
  let effectiveWarehouseIds: string | null = null
  if (scopeWhIds.length > 0) {
    const requested = parseListParam(warehouse_ids) ?? []
    const effective = requested.length > 0
      ? requested.filter(id => scopeWhIds.includes(id))
      : scopeWhIds
    if (effective.length === 0) return ok(res, { machines: [], cycles: [] })
    effectiveWarehouseIds = effective.join(',')
  } else {
    effectiveWarehouseIds = warehouse_ids ? String(warehouse_ids) : null
  }

  // Scope Loại hàng (giống getScanLog): chọn loại ngoài phạm vi → rỗng; truyền allowed cho RPC (có fallback)
  const scanCats = scopeCategoriesOf(req)
  if (scanCats && material_category && !scanCats.includes(String(material_category))) {
    return ok(res, { machines: [], cycles: [] })
  }
  const facetParams: Record<string, unknown> = {
    p_material_category: material_category ? String(material_category) : null,
    p_warehouse_ids:     effectiveWarehouseIds,
  }
  // Chỉ máy / chu kỳ CÓ trong khoảng ngày đang xem (OUT-14): không gửi ngày thì quét toàn bộ lịch sử như cũ
  if (from_date) facetParams.p_from_date = String(from_date)
  if (to_date)   facetParams.p_to_date   = String(to_date)
  if (scanCats) facetParams.p_allowed_categories = scanCats.join(',')
  let { data, error } = await supabase.rpc('get_scan_log_facets', facetParams)
  // Fallback nếu RPC chưa có param p_allowed_categories (chưa apply migration) → giữ hành vi cũ (cắt kho)
  if (error && scanCats && /p_allowed_categories|function|schema cache/i.test(error.message)) {
    delete facetParams.p_allowed_categories
    ;({ data, error } = await supabase.rpc('get_scan_log_facets', facetParams))
  }
  if (error && isQueryTimeout(error)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
  if (error) return fail(res, error)
  const row = (data as any[])?.[0] ?? {}
  return ok(res, { machines: row.machines ?? [], cycles: row.cycles ?? [] })
}
