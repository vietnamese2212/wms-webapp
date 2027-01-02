// MES GIAI ĐOẠN 1 (14/11/2026 — kế hoạch docs/plans/MES_PHASE1_PLAN.md): MẺ CHẾ BIẾN · RÚT NVL · BỒN · TRUY XUẤT SẢN XUẤT.
//   • Kho chế biến = KHO PHỤ NỘI BỘ (Warehouse.parent_warehouse_id) — mẻ chỉ mở được ở kho phụ.
//   • Mọi lệnh ghi chạm ≥ 2 bảng đi qua hàm DB (khoá dòng, một giao dịch) — migration 20261114*.
//   • Lỗi nghiệp vụ từ hàm DB: 'MESERR:<MÃ>|<câu>' ⇒ `mesFail` dịch ra 404 / 422 / 409.
// Quyền: module `production` (view · open_batch · consume · reverse · qa_release · manage_tank · tank_ops · export).
import { parseListParam } from '../../utils/httpQuery'
import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { db } from '../../lib/supabase'
import { z, zText, zDay } from '../../middlewares/validate'
import { ok, fail, failAny, recordBackgroundFailure } from '../../utils/response'
import { hasPerm } from '../../middlewares/auth'
import { resolveActorId, resolveActorName } from '../../utils/actor'
import { normalizeQR } from '../../utils/qrParser'
import { qtyIntegerError } from '../../utils/qtyUnits'
import type { Tables, TablesUpdate, Json } from '../../types/database'
import { normalizeBatchCode } from '../../utils/batchCode'
import { normalizeCycle, CYCLE_RE, parseBatchLabel, batchLabelQr } from '../../utils/batchLabel'
import { processBlocksError, processNumCellError, type ProcessBlock } from '../../utils/processBlocks'
import { parseVnNumber } from '../../utils/vnNumber'
import { btpUseError } from '../../utils/semiFinished'
import { transferUndoable, parseRouteGraph, routeIsFinal, routeNodeName, routeTypeRanks, batchTankPaths, routeStageNodes, routeAhead, type RouteGraph, type TankMove } from '../../utils/tankRoute'
import { PRODUCTION_QA_GATES } from '../../utils/putaway'
import { invalidatePutawayConfig } from '../../services/putawayContext'
import { categoryAllowed, scopeCategoriesOf, CATEGORY_FORBIDDEN_MSG } from '../../utils/categoryScope'
import { rotationConfigOf } from './outboundController'
import { qaHoldIds } from '../../services/qaStatus'
import { fetchAllRowsParallel, fetchAllByIdChunks } from '../../utils/pagination'
import { computePctDate, type MaterialShelfInfo } from '../../utils/shelfLife'
import {
  rotationSortKey, rotationDateOf, isRotationViolation, isPickEligible, isRotationReason, availableOf, ROTATION_DATE_LABEL, ROTATION_LABEL,
  type RotationEntry, type RotationPrinciple,
} from '../../utils/rotation'
import { vnDayOf, utcMs } from '../../utils/dates'
import { parseSheetByHeader, expandMergedCells, readWorkbookSafe, BAD_EXCEL_MSG } from '../../utils/excelHeader'
import { isPreflight, buildPreflight } from '../../utils/uploadPreflight'
import { MES_BATCH_STAGES } from '../../utils/mesStage'
import { recipeView, recipeLinesView } from '../../utils/recipeView'
import { batchView, gateView, genealogyMaterials, type BatchView } from '../../utils/batchSecrecy'
import { logAdmin, logAdminOnce } from '../../services/adminAudit'
import { canEditKitchenShared, SHARED_KITCHENS_MSG } from '../../middlewares/sharedSetting'
import {
  RECIPE_IMPORT_FIELDS, RECIPE_IMPORT_MAX_ROWS, RECIPE_IMPORT_MAX_RECIPES, codeKey, planRecipeImport, btpImportError, type ImpMaterial, type ImpExisting,
} from '../../utils/recipeImport'

const nowIso = () => new Date().toISOString()
const scopeOf = (req: Request): string[] | null => (req.user?.warehouse_scope === 'NATIONAL' ? null : (req.user?.warehouse_ids ?? []))
/** Phạm vi của module Sản xuất: kho được giao, HOẶC kho CHA của nó được giao — kho phụ (kho chế biến) là tổ nội bộ của
 *  chính nhà máy đó, người coi nhà máy coi luôn kho chế biến (user chốt 14/11 qua bối cảnh Kho toàn cục = kho nhà máy). */
export async function inScope(req: Request, wh: string | null | undefined): Promise<boolean> {
  const s = scopeOf(req)
  if (s === null) return true
  if (!wh) return false
  if (s.includes(wh)) return true
  const { data, error } = await db.from('Warehouse').select('parent_warehouse_id').eq('id', wh).maybeSingle()
  if (error) throw error   // 25/11 B9: lỗi đọc (quá tải 57014) ⇒ failAny trả 503, không thành 403 oan
  return !!data?.parent_warehouse_id && s.includes(data.parent_warehouse_id)
}
/** Kho đang lọc + các kho phụ trực thuộc (lọc theo kho nhà máy ⇒ thấy kho chế biến của nó). */
async function withChildren(wh: string): Promise<string[]> {
  const { data } = await db.from('Warehouse').select('id').eq('parent_warehouse_id', wh).limit(300)
  return [wh, ...(data ?? []).map(k => k.id)]
}
/** Mọi kho người gọi được thấy ở module này (được giao + kho phụ của chúng). null = toàn quốc. */
async function scopeWithChildren(req: Request): Promise<string[] | null> {
  const s = scopeOf(req)
  if (s === null || !s.length) return s
  const { data } = await db.from('Warehouse').select('id').in('parent_warehouse_id', s.slice(0, 300)).limit(1000)   // ≤300: phạm vi kho của MỘT người
  return [...new Set([...s, ...(data ?? []).map(k => k.id)])]
}
export const SCOPE_MSG = 'Ngoài phạm vi kho được giao'
/** 27/11 bảo mật công thức: SỐ LƯỢNG trong công thức chỉ cho "Xem công thức" (view_recipe) hoặc "Khai định mức" (manage_recipe) — utils/recipeView */
const canSeeRecipeQty = (req: Request) => hasPerm(req, 'production', 'view_recipe') || hasPerm(req, 'production', 'manage_recipe')
const jitter = (n: number) => new Promise(r => setTimeout(r, 20 + Math.floor(Math.random() * (60 + n * 40))))
/** Lượng trong bồn giữ tối đa 3 số lẻ (hàm chia theo tỷ lệ làm tròn 3 số lẻ — số lẻ hơn sẽ không chia khớp). */
export const round3 = (n: number) => Math.round(n * 1000) / 1000
const QTY3_MSG = 'Lượng tối thiểu 0,001 — nhập tối đa 3 số lẻ'
export const actor = (req: Request) => ({ actor_id: resolveActorId(req), actor_name: resolveActorName(req) })

/** Lỗi nghiệp vụ ném từ hàm DB ('MESERR:MÃ|câu') ⇒ đúng mã HTTP; còn lại để fail() dịch mã Postgres. */
const MES_RE = /MESERR:([A-Z_]+)\|([\s\S]+)$/
export function mesFail(res: Response, e: unknown): Response {
  const msg = String((e as { message?: string } | null)?.message ?? '')
  const m = MES_RE.exec(msg)
  if (!m) return failAny(res, e)
  const [, code, text] = m
  const status = code === 'NOT_FOUND' ? 404 : ['QTY', 'REASON', 'UNIT', 'KIND', 'SAME_TANK', 'DUPLICATE', 'SELF', 'NAME', 'MISMATCH', 'RECIPE_MISMATCH', 'RECIPE_INACTIVE', 'CYCLE', 'BATCH_NO', 'TANK', 'NO_PLANT', 'FORM_INVALID',
    'EXPIRED', 'EXPIRED_REJECTED', 'NOT_EXPIRED', 'DECISION', 'SUBJECT', 'KEY', 'TIME', 'NUM', 'TOO_LONG', 'DATE_RANGE', 'WAREHOUSE', 'BLOCK_QTY', 'BAD_INPUT',
    'ROUTE_INVALID', 'ROUTE_MISMATCH', 'ROUTE_TANK', 'MACHINE', 'DEFAULT', 'DICH', 'RATIO', 'PERIOD'].includes(code) ? 422 : 409
  return fail(res, status, `MES_${code}`, text.trim())
}

type BatchRow = { id: string; warehouse_id: string; status: string; material_id: string; batch_code: string; planned_qty: number | null
  cycle: string | null; batch_no: number | null; tank_id: string | null; lead_ok_at: string | null; qa_ok_at: string | null; no_norm: boolean; qa_qty: boolean; closed_at: string | null; hide_hours: number; view: BatchView }
async function loadBatch(req: Request, id: string): Promise<BatchRow | null> {
  const { data, error } = await db.from('production_batch')
    .select('id, warehouse_id, status, material_id, batch_code, planned_qty, cycle, batch_no, tank_id, lead_ok_at, qa_ok_at, no_norm, qa_qty, closed_at, warehouse:Warehouse!production_batch_warehouse_id_fkey(mes_closed_hide_hours)').eq('id', id).maybeSingle()
  if (error) throw error   // 25/11 B9: lỗi đọc ⇒ 503 qua failAny, không thành 404 "không tìm thấy mẻ"
  if (!data) return null
  const { warehouse, ...b } = data
  const hide_hours = hideHoursOf(warehouse)
  return { ...b, hide_hours, view: batchView(can(req), { closed_at: b.closed_at, hide_hours }) }
}
const can = (req: Request) => (action: string) => hasPerm(req, 'production', action)
const hideHoursOf = (w: unknown) => Number((w as { mes_closed_hide_hours?: number } | null)?.mes_closed_hide_hours ?? 12)
const hiddenMsg = (code: string, hours: number) =>
  `Phiếu mẻ ${code} đã đóng${hours > 0 ? ` quá ${hours} giờ` : ''} — chỉ người có quyền "Xem phiếu mẻ đã đóng" mới mở được`
/** CỬA CHUNG của mọi API theo một mẻ: có mẻ · trong phạm vi kho · phiếu chưa bị ẩn với người gọi (27/12, batchSecrecy). null = đã trả lỗi. */
async function batchFor(req: Request, res: Response, id: string): Promise<BatchRow | null> {
  const b = await loadBatch(req, id)
  if (!b) { fail(res, 404, 'NOT_FOUND', 'Không tìm thấy mẻ'); return null }
  if (!(await inScope(req, b.warehouse_id))) { fail(res, 403, 'FORBIDDEN', SCOPE_MSG); return null }
  if (b.view === 'hidden') { fail(res, 403, 'MES_BATCH_HIDDEN', hiddenMsg(b.batch_code, b.hide_hours)); return null }
  return b
}
/** Cửa chạm vào NGUYÊN LIỆU của mẻ (tra chỗ lấy, quét thử, cấp, sửa danh sách): thêm điều kiện người gọi còn được thấy nguyên liệu. Phiếu vừa
 *  đóng thì câu trả lời của cửa ("mã không có trong phiếu", "đã cấp N") cũng là một cách dò công thức (28/12, Gemini kiểm lại R1-01). */
async function batchNvlFor(req: Request, res: Response, id: string): Promise<BatchRow | null> {
  const b = await batchFor(req, res, id)
  if (b && b.view !== 'full') { fail(res, 403, 'MES_NVL_HIDDEN', 'Nguyên liệu của mẻ này chỉ hiện với người có quyền'); return null }
  return b
}
/** Phần cổng của mẻ (mes_batch_gate) mà việc ĐÓNG phiếu đọc. Tình trạng đã qua QA bồn: chờ đóng phiếu · QA đạt · QA loại. */
type CloseGate = { flow_gate: boolean; stage: string | null; missing: { form: string; label: string }[] }
const CLOSABLE_STAGES = new Set(['closing', 'released', 'done', 'rejected'])
function closeGateOf(j: unknown): CloseGate {
  const o = (j && typeof j === 'object' && !Array.isArray(j) ? j : {}) as Record<string, unknown>
  const miss = Array.isArray(o.missing) ? o.missing : []
  return {
    flow_gate: o.flow_gate === true,
    stage: typeof o.stage === 'string' ? o.stage : null,
    missing: miss.flatMap(m => {
      const r = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>
      return typeof r.form === 'string' ? [{ form: r.form, label: String(r.label ?? r.key ?? '') }] : []
    }),
  }
}
/** QA đã duyệt phiếu ⇒ phiếu khoá: muốn sửa định mức / kế hoạch / mã thì QA bỏ duyệt trước (user chốt 17/11). */
const APPROVED_MSG = 'QA đã duyệt phiếu của mẻ — bỏ duyệt rồi mới sửa được'
/** 27/11 KHÔNG ĐỊNH MỨC (Warehouse.mes_no_norm — user chốt): kho chạy "chỉ danh sách mã" ⇒ QA LẬP mẻ theo phiếu chế biến giấy, không
 *  có hai bước duyệt. Quyền theo chế độ của kho / mẻ — route khai requireAnyPerm, hàm dưới chốt:
 *    • lập mẻ: kho không định mức = `approve_qa` (lập mẻ là lần duyệt của QA, trưởng ca không lập) · kho có định mức = `open_batch` như cũ;
 *    • sửa / huỷ mẻ không định mức: `open_batch` HOẶC `approve_qa` · danh sách NVL của mẻ: `edit_requirement` HOẶC `approve_qa`.
 *  27/12 thêm chế độ ở giữa QA_QTY (production_batch.qa_qty): công thức cho danh sách mã, QA lập mẻ và NHẬP SỐ từng mã — cùng luật quyền
 *  với không định mức (`byQa`); số QA nhập là số phải cấp (hàm DB chặn cấp vượt · chặn nạp bồn khi thiếu). */
const NORM_MODES = ['FULL', 'QA_QTY', 'LIST'] as const
type NormMode = typeof NORM_MODES[number]
const normModeOf = (v: unknown): NormMode => NORM_MODES.find(m => m === v) ?? 'FULL'
async function warehouseNormMode(whId: string): Promise<NormMode> {
  const { data, error } = await db.from('Warehouse').select('mes_norm_mode').eq('id', whId).maybeSingle()
  if (error) throw error
  return normModeOf(data?.mes_norm_mode)
}
const byQa = (b: { no_norm: boolean; qa_qty: boolean }) => b.no_norm || b.qa_qty
const QA_OPEN_MSG = 'Ở kho này QA lập mẻ theo phiếu chế biến (cần quyền QA duyệt phiếu)'
/** Số QA nhập phải CẤP ĐÚNG ĐƯỢC: mã đếm theo thùng / hộp thì số nguyên như lúc cấp (qtyIntegerError) — nếu không, mẻ không bao giờ đủ. */
async function qaQtyError(items: { material_id: string; qty?: number | null }[]): Promise<string | null> {
  const withQty = items.filter(i => i.qty != null)
  const mats: { id: string; material_code: string; base_unit: string | null; entry_unit: string | null; units_per_carton: number | null }[] = await fetchAllByIdChunks(
    [...new Set(withQty.map(i => i.material_id))], ids => db.from('Material').select('id, material_code, base_unit, entry_unit, units_per_carton').in('id', ids))
  const byId = new Map(mats.map(m => [m.id, m]))
  for (const i of withQty) {
    const m = byId.get(i.material_id)
    const e = m ? qtyIntegerError(round3(i.qty as number), m) : null
    if (e) return `Mã ${m?.material_code}: ${e}`
  }
  return null
}
function batchEditPermError(req: Request, qaMade: boolean): string | null {
  if (hasPerm(req, 'production', 'open_batch')) return null
  return qaMade && hasPerm(req, 'production', 'approve_qa') ? null : 'Cần quyền Mở mẻ (mẻ do QA lập: quyền QA duyệt phiếu)'
}
function batchListPermError(req: Request, qaMade: boolean): string | null {
  if (hasPerm(req, 'production', 'edit_requirement')) return null
  return qaMade && hasPerm(req, 'production', 'approve_qa') ? null : 'Cần quyền Sửa định mức của mẻ (mẻ do QA lập: quyền QA duyệt phiếu)'
}
/** Kho bật "luồng chặt" (Warehouse.mes_flow_gate): chưa đủ hai bước duyệt thì CHƯA cấp nguyên liệu. Luật nằm ở MỘT hàm DB
 *  mes_consume_flow_gate — hai hàm cấp gọi lại trong giao dịch trừ tồn (25/11 N1: trước chỉ kiểm ở đây, đọc lỗi ⇒ cho cấp). Gọi sớm ở
 *  controller chỉ để báo lỗi này trước các bước kiểm khác (luân chuyển…); lỗi đọc ⇒ trả lỗi, không cho qua. */
async function consumeGateFail(res: Response, b: BatchRow): Promise<Response | null> {
  const { error } = await db.rpc('mes_consume_flow_gate', { p_batch_id: b.id })
  return error ? mesFail(res, error) : null
}
type TankRow = { id: string; warehouse_id: string; code: string; unit: string; capacity: number; is_active: boolean }
async function loadTank(id: string): Promise<TankRow | null> {
  const { data, error } = await db.from('production_tank').select('id, warehouse_id, code, unit, capacity, is_active').eq('id', id).maybeSingle()
  if (error) throw error
  return (data as TankRow | null) ?? null
}
/** Kho chế biến hợp lệ = kho PHỤ nội bộ đang hoạt động. Trả lỗi hoặc null. */
export async function productionWhError(whId: string): Promise<string | null> {
  const { data: w, error } = await db.from('Warehouse').select('id, name, parent_warehouse_id, is_active').eq('id', whId).maybeSingle()
  if (error) throw error
  if (!w) return 'Không tìm thấy kho'
  if (!w.parent_warehouse_id) return `"${w.name}" không phải kho chế biến — khai kho chế biến là kho phụ nội bộ (Cài đặt WMS → Kho → Trực thuộc kho)`
  if (w.is_active === false) return `Kho "${w.name}" đang ngừng hoạt động`
  return null
}

// ═══ MẺ ═════════════════════════════════════════════════════════════════════════════════════════

// GET /wms/production/batches — danh sách mẻ phân trang (dòng + tổng + ô band trong MỘT lời gọi)
export const zBatchListQuery = z.object({
  warehouse_id: zText(1, 64).optional(),
  // tình trạng của mẻ (18/11 — hàm SQL mes_batch_stage, một luật cho dòng · ô tổng · lọc) thay lọc Trạng thái + QA
  stage: z.enum(MES_BATCH_STAGES).optional(),   // một bản: utils/mesStage.ts (26/11 + closing — C142)
  date_from: zDay.optional(), date_to: zDay.optional(),
  search: zText(0, 80).optional(),
  page: z.coerce.number().int().min(1).max(100000).optional(),
  pageSize: z.coerce.number().int().min(1).max(1000).optional(),
})
export async function listBatches(req: Request, res: Response) {
  try {
    const q = req.query as unknown as z.infer<typeof zBatchListQuery>
    let whIds: string[]
    if (q.warehouse_id) {
      if (!(await inScope(req, q.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
      whIds = await withChildren(q.warehouse_id)
    } else {
      const s = await scopeWithChildren(req)
      if (s === null) {
        const { data } = await db.from('Warehouse').select('id').not('parent_warehouse_id', 'is', null).limit(1000)
        whIds = (data ?? []).map(w => w.id)
      } else whIds = s
    }
    if (!whIds.length) return ok(res, { rows: [], summary: { total: 0 }, page: 1, page_size: q.pageSize ?? 100 })
    const { data, error } = await db.rpc('mes_batch_page', { p: {
      wh_ids: whIds, stage: q.stage ?? null, date_from: q.date_from ?? null, date_to: q.date_to ?? null,
      search: q.search ?? null, page: q.page ?? 1, page_size: q.pageSize ?? 100,
      see_closed: hasPerm(req, 'production', 'view_closed'),   // 27/12: không có quyền ⇒ bỏ mẻ đóng quá số giờ của kho (cả dòng lẫn ô tổng)
    } })
    if (error) return fail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// THÁNG SẢN XUẤT của mẻ (1/12 — user: "mỗi tháng sẽ reset về chu kỳ cũ"): 'YYYY-MM'. Chu kỳ · số mẻ · mã lô chỉ duy nhất TRONG một tháng SX;
// vắng ⇒ DB lấy tháng của ngày sản xuất (hàm mes_period — một chỗ). Mã lô không mang tháng (theo SAP).
export const zPeriod = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, 'Tháng sản xuất dạng YYYY-MM')
const periodLabel = (p: string | null | undefined) => (p ? `${p.slice(5, 7)}/${p.slice(0, 4)}` : '')
// GET /wms/production/batches/next-code — số mẻ kế tiếp của chu kỳ TRONG THÁNG SX + mã lô sẽ ghép (17/11: <chữ nhà máy><chu kỳ><số mẻ 4 số><mã bồn>)
export const zNextCodeQuery = z.object({ warehouse_id: zText(1, 64), cycle: zText(0, 20).optional(), tank_id: zText(1, 64).optional(), batch_no: z.coerce.number().int().min(1).max(9999).optional(), part: z.enum(['BASE', 'DICH']).optional(),
  prod_period: zPeriod.optional(), prod_date: zDay.optional() })
export async function nextCode(req: Request, res: Response) {
  try {
    const q = req.query as unknown as z.infer<typeof zNextCodeQuery>
    if (!(await inScope(req, q.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const { data: plant } = await db.rpc('mes_plant_letter', { p_wh: q.warehouse_id })
    const cycle = normalizeCycle(q.cycle)
    // bồn phải thuộc đúng kho đang mở mẻ (route hai id — B11 rà soát 25/11)
    const { data: t, error: tErr } = q.tank_id
      ? await db.from('production_tank').select('code').eq('id', q.tank_id).eq('warehouse_id', q.warehouse_id).maybeSingle()
      : { data: null, error: null }
    if (tErr) return fail(res, tErr)
    let next_no: number | null = null
    if (CYCLE_RE.test(cycle)) {
      // MỘT luật số kế tiếp với hàm tạo mẻ (mes_next_batch_no — nhảy qua mã lô của mẻ đã huỷ trên cùng bồn, B2 rà soát 25/11)
      const { data: nx, error: nErr } = await db.rpc('mes_next_batch_no', { p_wh: q.warehouse_id, p_cycle: cycle, p_tank: (t ? q.tank_id! : null) as string, p_part: q.part ?? 'BASE',   // 30/11: mẻ dịch có dãy số riêng
        p_period: (q.prod_period ?? (q.prod_date ? q.prod_date.slice(0, 7) : null)) as string })   // 1/12: số kế tiếp tính trong tháng SX (vắng ⇒ tháng hiện tại)
      if (nErr) return mesFail(res, nErr)
      next_no = Number(nx)
    }
    const no = q.batch_no ?? next_no
    let code: string | null = null
    if (plant && CYCLE_RE.test(cycle) && no && t) code = `${plant}${cycle}${String(no).padStart(4, '0')}${t.code}${q.part === 'DICH' ? '-D' : ''}`
    return ok(res, { plant: plant || null, cycle, next_no, code })
  } catch (e) { return failAny(res, e) }
}

/** Dòng cấp của mẻ kèm mã + tem (join theo khoá ngoại — kiểu sinh không có quan hệ nên khai tay) */
type ConsJoin = Tables<'batch_consumption'> & {
  material: { material_code: string; short_name: string | null; base_unit: string | null; entry_unit: string | null; units_per_carton: number | null
    shelf_life_days: number | null; supplier_shelf_life_overrides: unknown } | null
  entry: { cartons_remaining: number | null; production_date: string | null; expiry_date: string | null; expiry_calc: string | null
    shelf_life_days: number | null; ncc_id: string | null; location: { location_code: string | null } | null } | null
}
// GET /wms/production/batches/:id — đầu mẻ + NVL đã rút + bồn đã nạp + lần rút cho trang sổ
export async function getBatch(req: Request, res: Response) {
  try {
    const { data: b, error } = await db.from('production_batch')
      .select('*, material:Material!production_batch_material_id_fkey(id, material_code, short_name, base_unit, entry_unit, units_per_carton, category, tank_hold_hours, liters_per_kg, dich_parent_id, dich_required), warehouse:Warehouse!production_batch_warehouse_id_fkey(id, code, name, parent_warehouse_id, mes_closed_hide_hours), recipe:production_recipe!production_batch_recipe_id_fkey(id, name, base_qty, is_active), tank:production_tank!production_batch_tank_id_fkey(id, code, name, capacity, unit)')
      .eq('id', req.params.id).maybeSingle()
    if (error) return fail(res, error)
    if (!b) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy mẻ')
    if (!(await inScope(req, b.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    // 27/12 BẢO MẬT PHIẾU: người không có quyền thấy mẻ / bồn / bước, không thấy nguyên liệu; phiếu đóng quá hạn thì không mở được
    const hide_hours = hideHoursOf(b.warehouse)
    const view = batchView(can(req), { closed_at: b.closed_at, hide_hours })
    if (view === 'hidden') return fail(res, 403, 'MES_BATCH_HIDDEN', hiddenMsg(b.batch_code, hide_hours))
    if (b.closed_at && view === 'full') await logAdminOnce(req, { action: 'BATCH_CLOSED_VIEW', target_type: 'ProductionBatch', target_id: b.id, target_label: `Mẻ ${b.batch_code}` })
    const full = view === 'full'
    const SIB = 'id, batch_code, part, status, planned_qty, cycle, batch_no, prod_period, material:Material!production_batch_material_id_fkey(material_code, short_name)'
    const dichParentId = (b.material as unknown as { dich_parent_id: string | null } | null)?.dich_parent_id ?? null
    const parts = await Promise.all([
      db.from('batch_consumption')
        .select('*, material:Material!batch_consumption_material_id_fkey(material_code, short_name, base_unit, entry_unit, units_per_carton, shelf_life_days, supplier_shelf_life_overrides), entry:InventoryEntry!batch_consumption_entry_id_fkey(cartons_remaining, production_date, expiry_date, expiry_calc, shelf_life_days, ncc_id, location:Location(location_code))')
        .eq('batch_id', b.id).order('created_at').limit(2000),
      db.from('tank_movement').select('id, tank_id, kind, qty, packing_run_id, reason, warning, machine_code, off_route, created_by_name, created_at, tank:production_tank!tank_movement_tank_id_fkey(code)')
        .eq('batch_id', b.id).order('created_at').limit(2000),
      db.from('tank_lot').select('id, tank_id, qty_in, qty_remaining, filled_at, expires_at, status, node_id, qa_status, tank:production_tank!tank_lot_tank_id_fkey(code, unit)')
        .eq('batch_id', b.id).order('filled_at').limit(500),
      db.rpc('mes_batch_board', { p_batch_id: b.id }),
      db.from('batch_process_log').select('id, form, data, blocks, stamps, created_by_name, updated_by_name, confirmed_at, confirmed_by_name, updated_at').eq('batch_id', b.id).limit(100),
      db.rpc('mes_batch_gate', { p_batch_id: b.id }),
      db.from('batch_pour_scan').select('pallet_no, scanned_by_name, created_at').eq('batch_id', b.id).eq('label_ver', b.label_ver).order('pallet_no').limit(100),
      // NVL hết hạn: yêu cầu / quyết định QA của mẻ (17/11)
      db.from('mes_expiry_approval').select('id, entry_id, material_id, pallet_code, production_date, batch_lot, expiry_date, status, requested_by_name, requested_at, decided_by_name, decided_at, note, material:Material!mes_expiry_approval_material_id_fkey(material_code, short_name, base_unit, entry_unit, units_per_carton)')
        .eq('batch_id', b.id).order('created_at').limit(500),
      // 25/11 hàng chặn: phần không tái dùng được của dòng cấp đã huỷ (hoàn về lô nhưng chặn — chờ điều chỉnh)
      db.from('inventory_block').select('consumption_id, qty, qty_written_off, qty_released').eq('batch_id', b.id).limit(2000),
      // 29/11 mẻ nhiều bồn + phiếu Base / Dịch: các bồn phiếu này khai · các phiếu còn lại của CÙNG mẻ
      db.from('production_batch_tank').select('sort_order, tank:production_tank!production_batch_tank_tank_id_fkey(id, code, name, capacity, unit, tank_type)').eq('batch_id', b.id).order('sort_order').limit(20),
      // 30/11: mẻ dịch ĐỨNG RIÊNG — mẻ dịch trả mẻ BTP nó gắn vào (nếu có), mẻ BTP trả các mẻ dịch đang gắn
      b.part === 'DICH'
        ? (b.parent_batch_id ? db.from('production_batch').select(SIB).eq('id', b.parent_batch_id).limit(1) : Promise.resolve({ data: [], error: null }))
        : db.from('production_batch').select(SIB).eq('parent_batch_id', b.id).neq('status', 'CANCELLED').order('created_at').limit(100),
      // mã dịch là mã CON của mã BTP: mẻ BTP ⇒ các mã dịch của mã (nút "Mở mẻ dịch"); mẻ dịch ⇒ mã BTP cha
      dichParentId
        ? db.from('Material').select('id, material_code, short_name, dich_default').eq('id', dichParentId).limit(1)
        : db.from('Material').select('id, material_code, short_name, dich_default').eq('dich_parent_id', b.material_id).eq('is_active', true).order('material_code').limit(50),
    ])
    // 25/11 B9: một phần đọc lỗi (quá tải 57014) ⇒ báo lỗi (failAny → 503), KHÔNG trả 200 với bàn NVL trống / cổng rỗng
    const partErr = parts.find(x => x.error)?.error
    if (partErr) throw partErr
    const [{ data: cons }, { data: moves }, { data: lots }, { data: board }, { data: plogs }, { data: gate }, { data: scans }, { data: expiry }, { data: blocks }, { data: btanks }, { data: sibs }, { data: dmats }] = parts
    const blockOf = new Map<string, { qty: number; open: number }>()
    for (const k of (blocks ?? []) as { consumption_id: string | null; qty: number; qty_written_off: number; qty_released: number }[])
      if (k.consumption_id) blockOf.set(k.consumption_id, { qty: Number(k.qty), open: Number(k.qty) - Number(k.qty_written_off) - Number(k.qty_released) })
    // tem pallet của mẻ đang hiệu lực (in lại không cần gọi thêm)
    const labels = b.label_at && b.label_count
      ? Array.from({ length: b.label_count }, (_, i) => ({ pallet_no: i + 1, qr: batchLabelQr(b.batch_code, i + 1, b.label_count as number, b.label_ver) })) : []
    // DÒNG MỞ RỘNG của bàn (18/11 — user: "expand sau khi quét xong tương tự bên xuất"): mỗi dòng cấp kèm %Date LÚC CẤP (giờ ghi
    // dòng, cùng computePctDate của "Lấy ở đâu" ⇒ khớp số người cấp thấy khi quét; như pct_date khoá lúc quét của Xuất kho) và
    // HSD hiệu lực (cột expiry_calc — cùng cột cửa cấp dùng chặn hàng hết hạn). Hạn dùng của mã chỉ để tính, không trả về.
    const consumption = ((cons ?? []) as unknown as ConsJoin[]).map(({ material, entry, ...c }) => {
      const shelf = material ? ({ shelf_life_days: material.shelf_life_days, supplier_shelf_life_overrides: material.supplier_shelf_life_overrides } as unknown as MaterialShelfInfo) : null
      const at = utcMs(c.created_at)
      const pct = computePctDate({ production_date: c.production_date ?? entry?.production_date ?? null, expiry_date: entry?.expiry_date ?? null,
        shelf_life_days: entry?.shelf_life_days ?? null, ncc_id: entry?.ncc_id ?? c.ncc_id ?? null }, shelf, Number.isFinite(at) ? at : Date.now())
      return { ...c,
        material: material ? { material_code: material.material_code, short_name: material.short_name, base_unit: material.base_unit, entry_unit: material.entry_unit, units_per_carton: material.units_per_carton } : null,
        entry: entry ? { cartons_remaining: entry.cartons_remaining, expiry_date: entry.expiry_date, location: entry.location } : null,
        pct_date: pct, expiry_date: dayOf(entry?.expiry_calc), block: blockOf.get(c.id) ?? null }
    })
    const recipe = full && b.recipe ? recipeView(b.recipe as unknown as { id: string; name: string; base_qty: number | null; is_active: boolean }, canSeeRecipeQty(req)) : null
    // 29/11 QUY TRÌNH BỒN: lô kèm tên CHẶNG đang đứng; sơ đồ đầy đủ không trả về (chỉ dãy tên chặng của nhánh phiếu này)
    const graph = parseRouteGraph(b.route_graph)
    const lotsOut = ((lots ?? []) as unknown as { node_id: string | null }[]).map(l => ({ ...l, step: routeNodeName(graph, l.node_id), final: graph ? routeIsFinal(graph, l.node_id) : null }))
    // 1/12 BỒN CÁC CHẶNG SAU: mỗi chặng (ô của sơ đồ mẻ) + các bồn đã chọn; khoá khi mẻ đã đổ vào bồn (có dòng sổ bồn)
    const stageNodes = routeStageNodes(graph, b.part)
    let stagePlan: { node_id: string; name: string; type: string | null; pinned: string[]; tanks: { id: string; code: string }[] }[] = []
    if (stageNodes.length) {
      const { data: st, error: stErr } = await db.from('production_batch_stage_tank')
        .select('node_id, sort_order, tank:production_tank!production_batch_stage_tank_tank_id_fkey(id, code)').eq('batch_id', b.id).order('sort_order').limit(200)
      if (stErr) throw stErr
      const rows = (st ?? []) as unknown as { node_id: string; tank: { id: string; code: string } | null }[]
      stagePlan = stageNodes.map(n => ({ node_id: n.id, name: n.name, type: n.type, pinned: n.tank_ids, tanks: rows.filter(r => r.node_id === n.id).flatMap(r => (r.tank ? [r.tank] : [])) }))
    }
    const { route_graph: _graph, ...head } = b
    const { data: voids, error: vErr } = await db.from('tank_fill_void').select('id, kind, qty, filled_at, filled_by_name, reason, voided_by_name, created_at, tank:production_tank!tank_fill_void_tank_id_fkey(code), from_tank:production_tank!tank_fill_void_from_tank_id_fkey(code)')
      .eq('batch_id', b.id).order('created_at', { ascending: false }).limit(50)
    if (vErr) throw vErr
    const routeView = graph ? { nodes: graph.nodes.map(n => ({ id: n.id, kind: n.kind, name: n.name, type: n.type ?? null, branch: n.branch ?? null, pinned: n.tank_ids ?? [] })), edges: graph.edges.map(e => ({ from: e.from, to: e.to, machine: e.machine ?? null })) } : null
    return ok(res, { ...head, route_steps: graph ? graph.nodes.filter(n => n.kind === 'tank' && (n.branch === b.part || n.branch === 'MIX')).map(n => n.name) : [],
      recipe, consumption: full ? consumption : [], movements: moves ?? [], lots: lotsOut, board: full ? board ?? [] : [], process_logs: plogs ?? [],
      gate: gateView(gate, view), pour_scans: scans ?? [], labels, expiry_approvals: full ? expiry ?? [] : [], nvl_hidden: !full, hide_hours,
      tanks: ((btanks ?? []) as unknown as { tank: unknown }[]).map(x => x.tank).filter(Boolean), siblings: sibs ?? [],
      dich_codes: dichParentId ? [] : dmats ?? [], btp: dichParentId ? (dmats ?? [])[0] ?? null : null,
      stage_plan: stagePlan, stage_locked: (moves ?? []).length > 0, route_view: routeView, fill_voids: voids ?? [] })
  } catch (e) { return failAny(res, e) }
}

/** Mẻ khác đang đi chung một bồn mà chọn bồn kế tiếp khác ⇒ báo ngay lúc chọn (chỉ báo). Đã ghi xong rồi nên hàm hỏng thì bỏ qua, không biến thành lỗi lưu. */
async function nextTankConflicts(batchId: string): Promise<Json> {
  const { data, error } = await db.rpc('mes_batch_next_tank_conflicts', { p_batch: batchId })
  if (error) { recordBackgroundFailure(`Soi bồn kế tiếp của mẻ lỗi: ${error.message}`, 'NEXT_TANK_CHECK_FAILED', 'productionController', error); return [] }
  return data ?? []
}

// POST /wms/production/batches/:id/stage-tanks — khai BỒN CỦA CÁC CHẶNG SAU (1/12; thay trọn danh sách). Phải chọn xong trước khi in tem;
// đã đổ vào bồn thì không sửa (hàm mes_batch_set_stage_tanks kiểm). Trả cảnh báo khi mẻ khác đang mở cũng chọn bồn đó (không giữ chỗ).
const zStages = z.array(z.object({ node_id: zText(1, 40), tank_ids: z.array(zText(1, 64)).max(12) })).max(40)
export const zBatchStageTanks = z.object({ stages: zStages })
export async function setBatchStageTanks(req: Request, res: Response) {
  try {
    const b = await batchFor(req, res, req.params.id)
    if (!b) return res
    const body = req.body as z.infer<typeof zBatchStageTanks>
    const { data, error } = await db.rpc('mes_batch_set_stage_tanks', { p: { batch_id: b.id, stages: body.stages, actor_name: actor(req).actor_name } })
    if (error) return mesFail(res, error)
    return ok(res, { ...(data as Record<string, Json>), next_conflicts: await nextTankConflicts(b.id) })
  } catch (e) { return failAny(res, e) }
}

// POST /wms/production/batches — MỞ MẺ. 17/11: chu kỳ · số mẻ · bồn BẮT BUỘC; mã lô do DB ghép (hàm mes_batch_create khoá bồn,
// kiểm chỗ, sinh mã, ghi mẻ trong một giao dịch). Số mẻ để trống ⇒ số kế tiếp của chu kỳ.
const zOpenItems = z.array(z.object({ material_id: zText(1, 64), qty: z.number().positive().max(10_000_000).nullable().optional() })).max(300)
export const zBatchCreate = z.object({
  warehouse_id: zText(1, 64), material_id: zText(1, 64), prod_date: zDay,
  prod_period: zPeriod.optional(),   // tháng SX — vắng = tháng của ngày sản xuất
  cycle: zText(1, 20), batch_no: z.number().int().min(1).max(9999).optional(),
  // 29/11 mẻ khai NHIỀU bồn (lượng chia đều) — `tank_id` giữ cho client cũ; bồn ĐẦU TIÊN nuôi mã lô
  tank_id: zText(1, 64).optional(), tank_ids: z.array(zText(1, 64)).min(1).max(12).optional(),
  route_id: zText(1, 64).optional(),   // quy trình bồn (trống = quy trình mặc định của mã)
  // 30/11: MẺ BTP hay MẺ DỊCH (mã dịch = mã con của mã BTP). Mẻ dịch đứng riêng; `parent_batch_id` = gắn vào một mẻ BTP (tuỳ chọn)
  part: z.enum(['BASE', 'DICH']).optional(), parent_batch_id: zText(1, 64).optional(),
  // quy đổi 1 KG = ? lít và hạn lưu (giờ) của MẺ — vắng = lấy theo mã
  liters_per_kg: z.number().positive().max(100).optional(), hold_hours: z.number().int().min(1).max(8760).optional(),
  dich_required: z.boolean().optional(),   // false = tắt yêu cầu mẻ dịch của mã (cần quyền QA duyệt phiếu)
  // MỞ KÈM MẺ DỊCH: mã dịch (bắt buộc khi mã BTP có hơn một mã dịch) · bồn trộn dịch · lượng dịch (+ công thức / danh sách mã)
  dich: z.object({
    material_id: zText(1, 64).optional(), batch_no: z.number().int().min(1).max(9999).optional(),
    liters_per_kg: z.number().positive().max(100).optional(), hold_hours: z.number().int().min(1).max(8760).optional(),
    tank_ids: z.array(zText(1, 64)).min(1).max(12), planned_qty: z.number().positive().max(10_000_000).nullable().optional(),
    recipe_id: zText(1, 64).optional(), items: zOpenItems.optional(),
    extra_forms: z.array(zText(1, 20)).max(20).optional(),
  }).optional(),
  // CA BẮT BUỘC (21/11 — user chốt): báo cáo NVL chia lệch định mức theo ca của từng ngày; mẻ không ca rơi vào "Chưa ghi ca"
  machine_code: zText(0, 20).optional(), shift: zText(1, 40),
  planned_qty: z.number().positive().max(10_000_000).nullable().optional(), note: zText(0, 500).optional(),
  recipe_id: zText(1, 64).optional(),   // công thức chọn lúc mở (trống = công thức mặc định của mã)
  extra_forms: z.array(zText(1, 20)).max(20).optional(),   // phiếu bổ sung của mẻ (vắng = mặc định theo mã BTP)
  // 27/11 kho không định mức: danh sách mã QA đối chiếu với phiếu chế biến giấy (thay danh sách của công thức; không số lượng)
  // 27/12 kho QA nhập số lượng: mã + `qty` (đơn vị gốc) — số phải cấp, bắt buộc từng mã
  items: zOpenItems.optional(),
})
export async function createBatch(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zBatchCreate>
    if (!(await inScope(req, body.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const tankIds = body.tank_ids ?? (body.tank_id ? [body.tank_id] : [])
    if (!tankIds.length) return fail(res, 422, 'MES_TANK', 'Chọn bồn cho mẻ')
    const whErr = await productionWhError(body.warehouse_id)
    if (whErr) return fail(res, 422, 'NOT_PRODUCTION_WAREHOUSE', whErr)
    const mode = await warehouseNormMode(body.warehouse_id)
    const qaMade = mode !== 'FULL', qaQty = mode === 'QA_QTY'
    if (qaMade ? !hasPerm(req, 'production', 'approve_qa') : !hasPerm(req, 'production', 'open_batch'))
      return fail(res, 403, 'FORBIDDEN', qaMade ? QA_OPEN_MSG : 'Cần quyền Mở mẻ')
    if (qaMade && body.planned_qty == null) return fail(res, 422, 'MES_QTY', 'Nhập lượng mẻ (theo phiếu chế biến)')
    const { data: m } = await db.from('Material').select('id, material_code, batch_prefix, base_unit, is_active, is_semi_finished, dich_parent_id').eq('id', body.material_id).maybeSingle()
    if (!m) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy mã bán thành phẩm')
    const btpErr = btpUseError(m)
    if (btpErr) return fail(res, 422, btpErr.code, btpErr.message)
    const part = body.part ?? 'BASE'
    if ((part === 'DICH') !== !!m.dich_parent_id)
      return fail(res, 422, 'MES_KIND', m.dich_parent_id ? `Mã ${m.material_code} là mã dịch — chọn "Mẻ dịch" khi mở mẻ` : `Mã ${m.material_code} không phải mã dịch — chọn "Mẻ BTP" cho mã này`)
    if (body.dich_required === false && !hasPerm(req, 'production', 'approve_qa')) return fail(res, 403, 'FORBIDDEN', 'Tắt yêu cầu mẻ dịch cần quyền QA duyệt phiếu')
    // công thức chọn lúc mở phải thuộc ĐÚNG mã và đang dùng — kiểm TRƯỚC khi tạo mẻ (không để mẻ ra đời với bàn trống vì chọn sai)
    if (body.recipe_id) {
      const { data: rc } = await db.from('production_recipe').select('id, material_id, name, is_active').eq('id', body.recipe_id).maybeSingle()
      if (!rc || rc.material_id !== m.id) return fail(res, 422, 'MES_RECIPE_MISMATCH', 'Công thức không thuộc mã bán thành phẩm đã chọn')
      if (!rc.is_active) return fail(res, 422, 'MES_RECIPE_INACTIVE', `Công thức "${rc.name}" đã ngừng dùng`)
    }
    const cycle = normalizeCycle(body.cycle)
    if (!CYCLE_RE.test(cycle)) return fail(res, 422, 'MES_CYCLE', 'Chu kỳ gồm 1–6 chữ / số, viết liền')
    // kho không định mức: chỉ mã, bỏ số nếu có gửi · kho QA nhập số: mã + số (thiếu số ⇒ hàm DB báo còn mấy mã)
    const itemsOf = (l: z.infer<typeof zOpenItems>) => l.map(i => ({ material_id: i.material_id, ...(qaQty && i.qty != null ? { qty: round3(i.qty) } : {}) }))
    if (qaQty) {
      const qe = await qaQtyError([...(body.items ?? []), ...(body.dich?.items ?? [])])
      if (qe) return fail(res, 422, 'QTY_NOT_INTEGER', qe)
    }
    const a = actor(req)
    for (let attempt = 0; attempt < 6; attempt++) {
      const { data, error } = await db.rpc('mes_batch_create', { p: {
        warehouse_id: body.warehouse_id, material_id: m.id, prod_date: body.prod_date, ...(body.prod_period ? { prod_period: body.prod_period } : {}), cycle, batch_no: body.batch_no ?? null, tank_ids: tankIds,
        route_id: body.route_id ?? null, part, ...(part === 'DICH' && body.parent_batch_id ? { parent_batch_id: body.parent_batch_id } : {}),
        ...(body.liters_per_kg != null ? { liters_per_kg: body.liters_per_kg } : {}), ...(body.hold_hours != null ? { hold_hours: body.hold_hours } : {}),
        ...(body.dich_required === false ? { dich_required: false } : {}),
        ...(body.dich && part === 'BASE' ? { dich: { tank_ids: body.dich.tank_ids, planned_qty: body.dich.planned_qty == null ? null : round3(body.dich.planned_qty), recipe_id: body.dich.recipe_id ?? null,
          ...(body.dich.material_id ? { material_id: body.dich.material_id } : {}), ...(body.dich.batch_no ? { batch_no: body.dich.batch_no } : {}),
          ...(body.dich.liters_per_kg != null ? { liters_per_kg: body.dich.liters_per_kg } : {}), ...(body.dich.hold_hours != null ? { hold_hours: body.dich.hold_hours } : {}),
          ...(qaMade && body.dich.items ? { items: itemsOf(body.dich.items) } : {}),
          ...(body.dich.extra_forms ? { extra_forms: body.dich.extra_forms } : {}) } } : {}),
        machine_code: body.machine_code ? body.machine_code.toUpperCase() : null, shift: body.shift || null,
        planned_qty: body.planned_qty == null ? null : round3(body.planned_qty), note: body.note || null, ...a,
        // bàn làm việc (chép ĐỊNH MỨC — công thức chọn hoặc mặc định) + phiếu bổ sung làm TRONG hàm tạo mẻ, cùng giao dịch:
        // lỗi ⇒ không có mẻ nào (25/11 B3 — trước đây nuốt lỗi, trả 201 với bàn trống / mất phiếu bổ sung)
        recipe_id: body.recipe_id ?? null, ...(body.extra_forms ? { extra_forms: body.extra_forms } : {}),
        ...(qaMade && body.items ? { items: itemsOf(body.items) } : {}),
      } })
      if (!error) return ok(res, data as { id: string; requirement_count: number; dich_id: string | null; dich_code: string | null }, 201)
      if (error.code !== '23505') return mesFail(res, error)
      if (body.batch_no) return fail(res, 409, 'BATCH_NO_DUP', `Tháng ${periodLabel(body.prod_period ?? body.prod_date.slice(0, 7))} · chu kỳ ${cycle} đã có mẻ số ${body.batch_no} — đổi số mẻ hoặc để trống cho app lấy số kế tiếp`)
      await jitter(attempt)   // hai người cùng mở mẻ một lúc ⇒ người sau lấy số kế
    }
    return fail(res, 409, 'BUSY', 'Nhiều người đang mở mẻ cùng lúc — thử lại')
  } catch (e) { return failAny(res, e) }
}

// PATCH /wms/production/batches/:id — sửa mẻ.
//   • Chu kỳ / số mẻ / BỒN (17/11): đổi được tới khi mẻ nạp bồn; mã lô ghép lại theo, tem đã in mất hiệu lực (trả `relabel`).
//   • Mã BTP: chỉ khi mẻ chưa rút NVL và chưa nạp bồn. QA đã duyệt phiếu ⇒ khoá mã / kế hoạch.
export const zBatchUpdate = z.object({
  material_id: zText(1, 64).optional(), prod_date: zDay.optional(), prod_period: zPeriod.optional(),
  cycle: zText(1, 20).optional(), batch_no: z.number().int().min(1).max(9999).optional(), tank_id: zText(1, 64).optional(),
  tank_ids: z.array(zText(1, 64)).min(1).max(12).optional(),   // 29/11 mẻ nhiều bồn
  machine_code: zText(0, 20).nullable().optional(), shift: zText(1, 40).optional(),   // ca bắt buộc (21/11): sửa mẻ không xoá được ca
  planned_qty: z.number().positive().max(10_000_000).nullable().optional(), note: zText(0, 500).nullable().optional(),
  extra_forms: z.array(zText(1, 20)).max(20).optional(),   // phiếu bổ sung — lưu CÙNG lệnh sửa (25/11 F9: trước là hai API nối nhau)
  // 30/11: quy đổi lít + hạn lưu của mẻ — đổi được tới khi nạp bồn (null = bỏ, lấy theo mã lúc nạp)
  liters_per_kg: z.number().positive().max(100).nullable().optional(), hold_hours: z.number().int().min(1).max(8760).nullable().optional(),
  // 16/12: form "Gắn bồn" đổi bồn chặng đầu VÀ các chặng sau trong một lệnh (hoán hai bồn cho nhau thì hai lệnh nối nhau không lưu được)
  stages: zStages.optional(),
})
export async function updateBatch(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zBatchUpdate>
    const b = await batchFor(req, res, req.params.id)
    if (!b) return res
    const pe = batchEditPermError(req, byQa(b))
    if (pe) return fail(res, 403, 'FORBIDDEN', pe)
    if (b.status === 'CANCELLED') return fail(res, 409, 'BATCH_CANCELLED', 'Mẻ đã huỷ — không sửa được')
    // kiểm tĩnh (danh mục) ở đây; mọi kiểm theo TRẠNG THÁI mẻ / bồn nằm trong mes_batch_update sau khoá
    if (body.material_id !== undefined && body.material_id !== b.material_id) {
      const { data: m, error: mErr } = await db.from('Material').select('id, material_code, base_unit, is_active, is_semi_finished').eq('id', body.material_id).maybeSingle()
      if (mErr) return fail(res, mErr)
      if (!m) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy mã bán thành phẩm')
      const btpErr = btpUseError(m)
      if (btpErr) return fail(res, 422, btpErr.code, btpErr.message)
    }
    const cycle = body.cycle !== undefined ? normalizeCycle(body.cycle) : undefined
    if (cycle !== undefined && !CYCLE_RE.test(cycle)) return fail(res, 422, 'MES_CYCLE', 'Chu kỳ gồm 1–6 chữ / số, viết liền')
    // 25/11 (B4 rà soát): MỘT giao dịch — khoá bồn + mẻ, kiểm, ghi, đổi mã lô, tính lại bàn NVL, đặt phiếu bổ sung. Lỗi ⇒ không ghi gì.
    // Trước đây ghi patch trước rồi mới đổi mã lô / tính bàn ⇒ lỗi giữa chừng để mẻ mang kế hoạch / mã mới mà bàn không bao giờ tính lại.
    const p: Record<string, unknown> = { batch_id: b.id, actor_name: actor(req).actor_name }
    if (body.material_id !== undefined) p.material_id = body.material_id
    if (body.planned_qty !== undefined) p.planned_qty = body.planned_qty == null ? null : round3(body.planned_qty)
    if (body.prod_date !== undefined) p.prod_date = body.prod_date
    if (body.machine_code !== undefined) p.machine_code = body.machine_code ?? null
    if (body.shift !== undefined) p.shift = body.shift
    if (body.note !== undefined) p.note = body.note ?? null
    if (cycle !== undefined) p.cycle = cycle
    if (body.prod_period !== undefined) p.prod_period = body.prod_period
    if (body.batch_no !== undefined) p.batch_no = body.batch_no
    if (body.tank_ids !== undefined) p.tank_ids = body.tank_ids
    else if (body.tank_id !== undefined) p.tank_id = body.tank_id
    if (body.extra_forms !== undefined) p.extra_forms = body.extra_forms
    if (body.stages !== undefined) p.stages = body.stages
    if (body.liters_per_kg !== undefined) p.liters_per_kg = body.liters_per_kg
    if (body.hold_hours !== undefined) p.hold_hours = body.hold_hours
    const { data, error } = await db.rpc('mes_batch_update', { p: p as Json })
    if (error) {
      if (error.code === '23505') return fail(res, 409, 'BATCH_NO_DUP', 'Tháng sản xuất + chu kỳ này đã có mẻ mang số đó — đổi số mẻ')
      const code = MES_RE.exec(String(error.message ?? ''))?.[1]
      if (code === 'BATCH_LOCKED' || code === 'BATCH_CANCELLED') return fail(res, 409, code, String(error.message).split('|')[1]?.trim() ?? '')
      return mesFail(res, error)
    }
    const row = data as Record<string, unknown> & { relabel?: boolean }
    const next = body.stages !== undefined || body.tank_ids !== undefined || body.tank_id !== undefined ? await nextTankConflicts(b.id) : []
    return ok(res, { ...row, relabel: row.relabel === true, next_conflicts: next })
  } catch (e) { return failAny(res, e) }
}

// PUT /wms/production/batches/:id/forms — PHIẾU BỔ SUNG của mẻ (trưởng ca · QA thêm / bớt khi mẻ còn mở). Phiếu đã ghi không bỏ được.
// POST /wms/production/batches/:id/dich-required — bật / tắt "mẻ này cần mẻ dịch" (mã BTP khai sẵn; QA tắt khi mẻ không cần dịch, bật lại khi tắt nhầm)
export const zDichRequired = z.object({ required: z.boolean() })
export async function setDichRequired(req: Request, res: Response) {
  try {
    const b = await batchFor(req, res, req.params.id)
    if (!b) return res
    if (b.status === 'CANCELLED') return fail(res, 409, 'BATCH_CANCELLED', 'Mẻ đã huỷ — không sửa được')
    const { data, error } = await db.rpc('mes_batch_update', { p: { batch_id: b.id, dich_required: (req.body as z.infer<typeof zDichRequired>).required, actor_name: actor(req).actor_name } })
    if (error) return mesFail(res, error)
    return ok(res, { id: b.id, dich_required: (data as { dich_required?: boolean } | null)?.dich_required === true })
  } catch (e) { return failAny(res, e) }
}

// POST /wms/production/batches/:id/dich-parent — GẮN một mẻ dịch đang đứng riêng vào một mẻ BTP (parent_batch_id), hoặc gỡ ra (null).
// Luật nằm trong hàm DB mes_batch_link_parent (cùng luật với lúc mở kèm: cùng kho · đúng mã BTP cha · mẻ BTP chưa có mẻ dịch · cùng quy trình).
export const zDichParentLink = z.object({ parent_batch_id: zText(1, 64).nullable() })
export async function linkDichParent(req: Request, res: Response) {
  try {
    const b = await batchFor(req, res, req.params.id)
    if (!b) return res
    const { data, error } = await db.rpc('mes_batch_link_parent', { p: { batch_id: b.id, parent_batch_id: (req.body as z.infer<typeof zDichParentLink>).parent_batch_id, actor_name: actor(req).actor_name } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// GET /wms/production/batches/dich-parents?warehouse_id=&material_id=<mã dịch> — mẻ BTP đang mở của mã cha (ô "Thuộc mẻ BTP" của form mở mẻ dịch · nút "Gắn vào mẻ BTP"); mẻ đã có mẻ dịch vẫn hiện — một mẻ BTP gắn được nhiều mẻ dịch
export const zDichParentsQuery = z.object({ warehouse_id: zText(1, 64), material_id: zText(1, 64) })
export async function dichParents(req: Request, res: Response) {
  try {
    const q = req.query as unknown as z.infer<typeof zDichParentsQuery>
    if (!(await inScope(req, q.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const { data: m, error: mErr } = await db.from('Material').select('dich_parent_id').eq('id', q.material_id).maybeSingle()
    if (mErr) return fail(res, mErr)
    if (!m?.dich_parent_id) return ok(res, [])
    const { data, error } = await db.from('production_batch').select('id, batch_code, cycle, batch_no, prod_date, prod_period, shift, planned_qty, route_name, route_id')
      .eq('warehouse_id', q.warehouse_id).eq('material_id', m.dich_parent_id).eq('part', 'BASE').eq('status', 'OPEN').order('created_at', { ascending: false }).limit(60)
    if (error) return fail(res, error)
    return ok(res, data ?? [])   // 30/11 c: một mẻ BTP gắn được nhiều mẻ dịch ⇒ không còn loại mẻ BTP đã có mẻ dịch
  } catch (e) { return failAny(res, e) }
}

export const zBatchForms = z.object({ forms: z.array(zText(1, 20)).max(20) })
export async function setBatchForms(req: Request, res: Response) {
  try {
    const b = await batchFor(req, res, req.params.id)
    if (!b) return res
    const { data, error } = await db.rpc('mes_batch_set_forms', { p: { batch_id: b.id, forms: (req.body as z.infer<typeof zBatchForms>).forms } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// POST /wms/production/batches/:id/approve-lead · approve-qa — HAI BƯỚC DUYỆT PHIẾU (17/11): trưởng ca → QA.
// QA duyệt cần trưởng ca đã duyệt; trưởng ca bỏ duyệt cần QA chưa duyệt; QA bỏ duyệt chỉ khi mẻ chưa nạp bồn. CAS theo cột đang NULL / NOT NULL.
export const zApprove = z.object({ approve: z.boolean() })
async function approveStep(req: Request, res: Response, step: 'lead' | 'qa') {
  const { approve } = req.body as z.infer<typeof zApprove>
  const b = await batchFor(req, res, req.params.id)
  if (!b) return res
  if (b.status !== 'OPEN') return fail(res, 409, 'BATCH_STATUS', 'Mẻ không còn mở')
  // 25/11 (G3 rà soát): mes_batch_approve khoá mẻ rồi mới kiểm — QA bỏ duyệt chờ lượt nạp bồn đang chạy; trước đây phép đếm
  // "đã nạp" chạy rời, lỗi đọc ⇒ count rỗng ⇒ cho bỏ duyệt cả mẻ đã nạp
  const { data, error } = await db.rpc('mes_batch_approve', { p: { batch_id: b.id, step, approve, ...actor(req) } })
  if (error) {
    const m = MES_RE.exec(String(error.message ?? ''))
    if (m?.[1] === 'BATCH_STATUS') return fail(res, 409, 'BATCH_STATUS', m[2].trim())
    return mesFail(res, error)
  }
  return ok(res, data)
}
export async function approveLead(req: Request, res: Response) { try { return await approveStep(req, res, 'lead') } catch (e) { return failAny(res, e) } }
export async function approveQa(req: Request, res: Response) { try { return await approveStep(req, res, 'qa') } catch (e) { return failAny(res, e) } }

// ─── BÀN LÀM VIỆC CỦA MẺ: yêu cầu nguyên liệu (14/11 đêm) ──────────────────────────────────────────────────────────
// PUT /wms/production/batches/:id/requirements — thay TRỌN danh sách yêu cầu của mẻ (mẻ đang mở). Dòng vắng mặt = bỏ yêu cầu;
// phần ĐÃ CẤP không bị đụng (vẫn hiện trên bàn là "ngoài yêu cầu").
// 17/11 (phiếu chế biến giấy): quyền RIÊNG `edit_requirement` (trưởng ca) · có thay đổi thì BẮT BUỘC lý do (hàm báo MESERR:REASON) ·
// dòng của công thức bị bỏ = bỏ MỀM (giữ định mức gốc) · `replaces` = đổi mã (dòng mới "thay cho" mã cũ của phiếu).
export const zRequirements = z.object({
  // qty: mẻ không định mức (27/11) gửi trống — hàm DB bỏ số; mẻ có định mức thiếu số ⇒ MESERR:QTY
  items: z.array(z.object({ material_id: zText(1, 64), qty: z.number().positive().max(10_000_000).nullable().optional(), note: zText(0, 200).optional(),
    replaces: zText(1, 64).optional() })).max(300),
  reason: zText(0, 200).optional(),
})
export async function setRequirements(req: Request, res: Response) {
  try {
    const b = await batchNvlFor(req, res, req.params.id)
    if (!b) return res
    const pe = batchListPermError(req, byQa(b))
    if (pe) return fail(res, 403, 'FORBIDDEN', pe)
    if (b.qa_ok_at && !b.qa_qty) return fail(res, 409, 'MES_APPROVED', APPROVED_MSG)
    const { items, reason } = req.body as z.infer<typeof zRequirements>
    if (b.qa_qty) {
      const qe = await qaQtyError(items)
      if (qe) return fail(res, 422, 'QTY_NOT_INTEGER', qe)
    }
    const { data, error } = await db.rpc('mes_batch_set_requirements', { p: { batch_id: b.id, items: items.map(i => ({ ...i, qty: i.qty == null ? null : round3(i.qty) })),
      reason: reason?.trim() || null, actor_name: actor(req).actor_name } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}
// POST /wms/production/batches/:id/apply-recipe — chép CÔNG THỨC vào mẻ (recipe_id trống = công thức của mẻ / mặc định;
// replace = bỏ hết yêu cầu cũ trước — "đổi công thức")
export const zApplyRecipe = z.object({ replace: z.boolean().optional(), recipe_id: zText(1, 64).optional() })
export async function applyRecipe(req: Request, res: Response) {
  try {
    const b = await batchNvlFor(req, res, req.params.id)
    if (!b) return res
    const pe = batchListPermError(req, byQa(b))
    if (pe) return fail(res, 403, 'FORBIDDEN', pe)
    if (b.qa_ok_at && !b.qa_qty) return fail(res, 409, 'MES_APPROVED', APPROVED_MSG)
    const body = req.body as z.infer<typeof zApplyRecipe>
    const { data, error } = await db.rpc('mes_batch_apply_recipe', { p: { batch_id: b.id, replace: body.replace === true, recipe_id: body.recipe_id ?? null, actor_name: actor(req).actor_name } })
    if (error) return mesFail(res, error)
    if ((data as { no_recipe?: boolean } | null)?.no_recipe) return fail(res, 409, 'MES_NO_RECIPE', 'Mã bán thành phẩm này chưa có công thức đang dùng — khai ở Sản xuất (MES) → Định mức, hoặc tự thêm nguyên liệu cho mẻ')
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// ─── MẪU PHIẾU THEO DÕI (14/11 khuya — user: "những cái khác bạn cho nó là số liệu config được" + "cài đặt và cho phép sửa theo
// từng lần nếu muốn tại bàn"). Mỗi mẫu = một dòng production_process_form; blocks = các khối ô theo thứ tự hiện trên form.
// Một phiếu của mẻ có thể mang BẢN SỬA RIÊNG (batch_process_log.blocks) — thêm lần đổ / thêm ô cho riêng lần đó, mẫu chung không đổi.
// Mã ô (key) là thứ phiếu đã ghi bám vào ⇒ FE sinh một lần lúc thêm ô và không cho sửa; BE chỉ kiểm hình dạng + trùng.
const zFormCode = z.string().trim().regex(/^[A-Z][A-Z0-9_]{1,19}$/, 'Mã mẫu phiếu: chữ IN HOA / số / _, 2–20 ký tự')
const zFieldKind = z.enum(['num', 'time', 'text'])
const zFormField = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,29}$/), label: zText(1, 120), kind: zFieldKind,
  unit: z.string().trim().max(20).optional(), min: z.number().finite().optional(), max: z.number().finite().optional(),
  wide: z.boolean().optional(), prefill: z.enum(['machine_code', 'planned_qty']).optional(),
  required: z.boolean().optional(),   // ô phải ghi trước khi ĐÓNG phiếu (26/11 — trước: trước khi nạp bồn; hàm mes_batch_gate đọc)
}).strict()
const zFieldsBlock = z.object({ type: z.literal('fields'), title: zText(1, 80), hint: z.string().trim().max(160).optional(), fields: z.array(zFormField).min(1).max(60) }).strict()
const zGridBlock = z.object({
  type: z.literal('grid'), key: z.string().regex(/^[a-z][a-z0-9]{0,11}$/), title: zText(1, 80), hint: z.string().trim().max(160).optional(),
  rows: z.number().int().min(1).max(30),
  cols: z.array(z.object({ key: z.string().regex(/^[a-z0-9]{1,8}$/), label: zText(1, 40) }).strict()).min(1).max(8),
  cells: z.array(z.object({ key: z.string().regex(/^[a-z0-9]{1,8}$/), label: zText(1, 20), kind: zFieldKind }).strict()).min(1).max(5),
}).strict()
const zBlocks = z.array(z.discriminatedUnion('type', [zFieldsBlock, zGridBlock])).min(1).max(30)
export const zProcessFormParams = z.object({ code: zFormCode })
export const zProcessFormPut = z.object({
  title: zText(1, 120), short: zText(1, 30), is_active: z.boolean(), sort_order: z.number().int().min(0).max(9999).optional(), blocks: zBlocks,
  // phiếu BỔ SUNG (17/11): chỉ có ở mẻ được chọn · material_ids = mã BTP mặc định có phiếu này
  optional: z.boolean().optional(), material_ids: z.array(zText(1, 64)).max(200).optional(),
})
/** luật hình dạng chung với FE `blocksError` — utils/processBlocks.ts (mirror test) */
export { processBlocksError }
// GET /wms/production/process-forms — mọi mẫu phiếu (kể cả đã ngưng dùng — trang mẻ tự lọc)
export async function listProcessForms(_req: Request, res: Response) {
  try {
    const { data, error } = await db.from('production_process_form').select('code, title, short, blocks, sort_order, is_active, optional, material_ids, updated_by_name, updated_at')
      .order('sort_order').order('code').limit(100)
    if (error) return fail(res, error)
    return ok(res, data ?? [])
  } catch (e) { return failAny(res, e) }
}
// PUT /wms/production/process-forms/:code — tạo / sửa một mẫu (quyền configure). Phiếu đã ghi giữ nguyên dữ liệu.
export async function putProcessForm(req: Request, res: Response) {
  try {
    const { code } = req.params as unknown as z.infer<typeof zProcessFormParams>
    const b = req.body as z.infer<typeof zProcessFormPut>
    const bad = processBlocksError(b.blocks)
    if (bad) return fail(res, 422, 'PROCESS_FORM_INVALID', bad)
    const mids = b.material_ids ? [...new Set(b.material_ids)] : undefined
    if (mids?.length) {
      const { data: ms } = await db.from('Material').select('id').in('id', mids).eq('is_semi_finished', true).limit(200)
      if ((ms?.length ?? 0) !== mids.length) return fail(res, 422, 'PROCESS_FORM_INVALID', 'Danh sách mã mặc định có mã không phải bán thành phẩm')
    }
    const row = { title: b.title, short: b.short, blocks: b.blocks, is_active: b.is_active, updated_by_name: actor(req).actor_name, updated_at: nowIso(),
      ...(b.sort_order != null ? { sort_order: b.sort_order } : {}), ...(b.optional !== undefined ? { optional: b.optional } : {}), ...(mids ? { material_ids: mids } : {}) }
    const { data: cur } = await db.from('production_process_form').select('code').eq('code', code).maybeSingle()
    if (cur) {
      const { data, error } = await db.from('production_process_form').update(row).eq('code', code).select('*')
      if (error) return fail(res, error)
      if (!data?.length) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy mẫu phiếu')
      return ok(res, data[0])
    }
    const { data, error } = await db.from('production_process_form').insert({ code, sort_order: 0, ...row }).select('*').single()
    if (error) return fail(res, error)
    return ok(res, data, 201)
  } catch (e) { return failAny(res, e) }
}

// ─── PHIẾU THEO DÕI của mẻ — thay phiếu giấy; ô theo MẪU PHIẾU, hoặc theo bản sửa riêng của phiếu (blocks) ────────────
// PUT /wms/production/batches/:id/process-log/:form — lưu TRỌN nội dung phiếu ({ mã_ô: giá_trị }); phiếu QA đã xác nhận ⇒ khoá
// blocks: mảng = bản sửa riêng cho lần này · null = về theo mẫu chung · bỏ trống = giữ nguyên
const zForm = zFormCode
export const zProcessLogParams = z.object({ id: zText(1, 64), form: zForm })
export const zProcessLogPut = z.object({
  // vắng = chỉ lưu CẤU TRÚC (18/11: phiếu ghi từng ô qua /cell — lưu cấu trúc không được đè giá trị người khác vừa ghi)
  data: z.record(z.string().regex(/^[a-z0-9_]{1,40}$/), z.string().max(300)).refine(o => Object.keys(o).length <= 300, 'Phiếu quá nhiều ô').optional(),
  blocks: zBlocks.nullable().optional(),
})
export async function putProcessLog(req: Request, res: Response) {
  try {
    const { form } = req.params as unknown as z.infer<typeof zProcessLogParams>
    const b = await batchFor(req, res, req.params.id)
    if (!b) return res
    if (b.status === 'CANCELLED') return fail(res, 409, 'BATCH_CANCELLED', 'Mẻ đã huỷ — không ghi phiếu được')
    const { data: raw, blocks } = req.body as z.infer<typeof zProcessLogPut>
    if (blocks) { const bad = processBlocksError(blocks); if (bad) return fail(res, 422, 'PROCESS_FORM_INVALID', bad) }
    const custom = blocks === undefined ? {} : { blocks }
    if (raw === undefined && blocks === undefined) return fail(res, 422, 'VALIDATION_ERROR', 'Không có gì để lưu')
    // bỏ ô trống ⇒ phiếu chỉ giữ ô đã ghi. data vắng ⇒ chỉ lưu cấu trúc, giữ nguyên giá trị đang có
    const data = raw === undefined ? undefined : Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v.trim()] as const).filter(([, v]) => v !== ''))
    const who = actor(req).actor_name
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data: cur } = await db.from('batch_process_log').select('id, confirmed_at, data, stamps, blocks').eq('batch_id', b.id).eq('form', form).maybeSingle()
      if (cur?.confirmed_at) return fail(res, 409, 'PROCESS_LOG_CONFIRMED', 'Phiếu đã được QA xác nhận — bỏ xác nhận rồi mới sửa được')
      if (data) {   // ô SỐ chỉ nhận số — cùng luật cửa ghi từng ô (mes_log_cell · MES_NUM, 22/12); cấu trúc = bản gửi kèm > bản riêng của phiếu > mẫu
        let eff: unknown = blocks !== undefined ? blocks : cur?.blocks
        if (eff == null) eff = (await db.from('production_process_form').select('blocks').eq('code', form).maybeSingle()).data?.blocks
        const bad = Array.isArray(eff) ? processNumCellError(eff as ProcessBlock[], data, v => parseVnNumber(v) != null) : null
        if (bad) return fail(res, 422, 'MES_NUM', bad)
      }
      if (!cur) {   // phiếu MỚI: mẫu đang dùng + phiếu có trên mẻ (phiếu bổ sung) — một luật với bấm giờ (mes_batch_form_error)
        const { data: why } = await db.rpc('mes_batch_form_error', { p_batch_id: b.id, p_form: form })
        if (why) { const [code, msg] = String(why).split('|'); return fail(res, code === 'NOT_FOUND' ? 404 : 409, code === 'NOT_FOUND' ? code : code === 'PROCESS_FORM_INACTIVE' ? code : `MES_${code}`, msg) }
      }
      if (cur) {
        // mốc giờ đã BẤM (stamps) mà nay sửa tay / xoá ⇒ ghi thêm người sửa + lúc sửa (lưu vết, user chốt 17/11)
        const old = (cur.data ?? {}) as Record<string, string>
        const stamps = { ...((cur.stamps ?? {}) as Record<string, Record<string, string>>) }
        if (data) for (const k of Object.keys(stamps)) if ((old[k] ?? '') !== (data[k] ?? '')) stamps[k] = { ...stamps[k], edited_by: who ?? '', edited_at: nowIso() }
        const { data: up, error } = await db.from('batch_process_log').update({ ...(data ? { data, stamps } : {}), ...custom, updated_by_name: who, updated_at: nowIso() })
          .eq('id', cur.id).is('confirmed_at', null).select('*')
        if (error) return fail(res, error)
        if (!up?.length) return fail(res, 409, 'PROCESS_LOG_CONFIRMED', 'Phiếu vừa được QA xác nhận — tải lại')
        return ok(res, up[0])
      }
      const { data: ins, error } = await db.from('batch_process_log')
        .insert({ id: randomUUID(), batch_id: b.id, form, data: data ?? {}, ...custom, created_by_name: who, updated_by_name: who, updated_at: nowIso() }).select('*').single()
      if (!error) return ok(res, ins, 201)
      if (error.code !== '23505') return fail(res, error)   // hai người cùng ghi lần đầu ⇒ vòng lại thành cập nhật
    }
    return fail(res, 409, 'BUSY', 'Phiếu đang được người khác ghi — thử lại')
  } catch (e) { return failAny(res, e) }
}
// PHIẾU GHI TỪNG Ô (18/11 — user: "chỉ để 1 nút mở phiếu ghi nhận tình trạng Bắt đầu, và cho nút ở các input, bấm vào sẽ hiện lên
// yêu cầu Input, nếu thời gian thì tự lấy thời gian"). Một hàm DB mes_log_cell: gộp đúng MỘT khoá dưới khoá tư vấn (mẻ, phiếu) ⇒
// nhiều người ghi các ô khác nhau không đè nhau (PUT trọn phiếu thì có thể đè).
async function logCell(req: Request, res: Response, p: Record<string, unknown>) {
  const { form } = req.params as unknown as z.infer<typeof zProcessLogParams>
  const b = await batchFor(req, res, req.params.id)
  if (!b) return res
  const { data, error } = await db.rpc('mes_log_cell', { p: { ...p, batch_id: b.id, form, actor_name: actor(req).actor_name } })
  if (error) return mesFail(res, error)
  return ok(res, data)
}
// POST /wms/production/batches/:id/process-log/:form/start — BẮT ĐẦU phiếu: tạo phiếu (điền sẵn máy / kế hoạch) + giờ máy chủ vào mốc giờ đầu
export async function startProcessLog(req: Request, res: Response) {
  try { return await logCell(req, res, { op: 'start' }) } catch (e) { return failAny(res, e) }
}
// POST /wms/production/batches/:id/process-log/:form/cell { key, value? } — ghi MỘT ô (ô nhóm hoặc ô bảng theo dõi).
// Không gửi value + ô Giờ ⇒ giờ máy chủ + người bấm (ô đã có giờ ⇒ 409 ALREADY); gửi value ⇒ ghi giá trị ('' = xoá ô), ô đã có thì giữ vết người sửa.
export const zProcessLogCell = z.object({ key: z.string().regex(/^[a-z0-9_]{1,40}$/), value: z.string().max(300).nullable().optional() })
export async function setProcessLogCell(req: Request, res: Response) {
  try {
    const { key, value } = req.body as z.infer<typeof zProcessLogCell>
    // ô số: đọc số ở đây (parseVnNumber — một luật đọc số), hàm DB biết ô nào là ô số và chặn chữ (MES_NUM, 22/12)
    return await logCell(req, res, { op: 'set', key, ...(typeof value === 'string' ? { value, num_ok: parseVnNumber(value) != null } : {}) })
  } catch (e) { return failAny(res, e) }
}
// POST /wms/production/batches/:id/process-log/:form/confirm — QA xác nhận / bỏ xác nhận phiếu (quyền qa_release)
export const zProcessLogConfirm = z.object({ confirm: z.boolean() })
export async function confirmProcessLog(req: Request, res: Response) {
  try {
    const { form } = req.params as unknown as z.infer<typeof zProcessLogParams>
    const b = await batchFor(req, res, req.params.id)
    if (!b) return res
    // 25/11 (B12 rà soát): cùng luật với ghi phiếu (putProcessLog · mes_log_cell) — mẻ đã huỷ thì phiếu khoá
    if (b.status === 'CANCELLED') return fail(res, 409, 'BATCH_CANCELLED', 'Mẻ đã huỷ — không xác nhận phiếu được')
    const { confirm } = req.body as z.infer<typeof zProcessLogConfirm>
    // 26/11 (user chốt): ĐÓNG phiếu (QA xác nhận) sau QA bồn; ô bắt buộc = điều kiện đóng phiếu (thôi chặn nạp bồn). Kho chặn theo bước.
    // Đọc cổng của mẻ (mes_batch_gate: stage + missing) — không tự tính điều kiện ở đây. Bỏ xác nhận không bị chặn.
    if (confirm) {
      const { data: gj, error: gErr } = await db.rpc('mes_batch_gate', { p_batch_id: b.id })
      if (gErr) return fail(res, gErr)
      const g = closeGateOf(gj)
      if (g.flow_gate) {
        if (!CLOSABLE_STAGES.has(g.stage ?? ''))
          return fail(res, 409, 'MES_LOG_CLOSE_EARLY', 'Đóng phiếu sau khi QA kết luận ở bồn — mẻ chưa qua bước QA bồn (vẫn ghi phiếu được bình thường)')
        const miss = g.missing.filter(m => m.form === form)
        if (miss.length)
          return fail(res, 409, 'MES_LOG_REQUIRED', `Phiếu còn ${miss.length} ô bắt buộc chưa ghi: ${miss.slice(0, 5).map(m => m.label).join(', ')}${miss.length > 5 ? '…' : ''}`)
      }
    }
    const a = actor(req)
    // xác nhận ⇒ chụp mẫu đang áp vào phiếu (nếu phiếu chưa có bản sửa riêng) — hồ sơ lô không đổi khi mẫu chung sửa về sau
    // bỏ xác nhận ⇒ bản chụp còn y hệt mẫu chung thì gỡ, để phiếu lại "theo mẫu chung" (không hiện thành "sửa riêng")
    let snap: { blocks?: TablesUpdate<'batch_process_log'>['blocks'] } = {}
    const { data: cur, error: curErr } = await db.from('batch_process_log').select('blocks').eq('batch_id', b.id).eq('form', form).maybeSingle()
    if (curErr) return fail(res, curErr)
    if (cur && (confirm ? cur.blocks == null : cur.blocks != null)) {
      const { data: pf, error: pfErr } = await db.from('production_process_form').select('blocks').eq('code', form).maybeSingle()
      if (pfErr) return fail(res, pfErr)
      if (pf && confirm) snap = { blocks: pf.blocks }
      if (pf && !confirm && JSON.stringify(pf.blocks) === JSON.stringify(cur.blocks)) snap = { blocks: null }
    }
    let q = db.from('batch_process_log')
      .update(confirm ? { ...snap, confirmed_at: nowIso(), confirmed_by: a.actor_id, confirmed_by_name: a.actor_name, updated_at: nowIso() }
        : { ...snap, confirmed_at: null, confirmed_by: null, confirmed_by_name: null, updated_at: nowIso() })
      .eq('batch_id', b.id).eq('form', form)
    // chụp mẫu chỉ khi phiếu VẪN chưa có bản sửa riêng (CAS) — không đè bản sửa riêng vừa lưu giữa lúc đọc và lúc ghi
    if (confirm && snap.blocks !== undefined) q = q.is('blocks', null)
    const { data, error } = await q.select('*')
    if (error) return fail(res, error)
    if (!data?.length) {
      if (cur) return fail(res, 409, 'BUSY', 'Phiếu vừa được sửa — tải lại rồi xác nhận')
      return fail(res, 404, 'NOT_FOUND', 'Phiếu chưa có nội dung — ghi phiếu trước rồi mới xác nhận')
    }
    return ok(res, data[0])
  } catch (e) { return failAny(res, e) }
}

// ─── ĐỊNH MỨC nguyên liệu của mã bán thành phẩm (một định mức / mã, cho một cỡ mẻ chuẩn) ──────────────────────────
const MAT_COLS = 'id, material_code, short_name, base_unit, entry_unit, units_per_carton, category'
// 17/11 — NHIỀU CÔNG THỨC cho một mã BTP (user: "ở nhiều thời điểm công thức sẽ khác nhau ⇒ tạo được nhiều để chọn dễ dàng").
// Mỗi mã có công thức đang dùng thì có đúng một công thức MẶC ĐỊNH (form Mở mẻ chọn sẵn). Tên công thức duy nhất trong một mã.
const RECIPE_COLS = `id, material_id, name, base_qty, note, is_active, is_default, updated_at, updated_by, material:Material!production_recipe_material_id_fkey(${MAT_COLS})`
export const zRecipeListQuery = z.object({ material_id: zText(1, 64).optional(), active: z.enum(['1']).optional() })
// GET /wms/production/recipes[?material_id=&active=1] — danh sách công thức (cấu hình: vài chục – vài trăm) + số dòng nguyên liệu
export async function listRecipes(req: Request, res: Response) {
  try {
    const q = req.query as unknown as z.infer<typeof zRecipeListQuery>
    let query = db.from('production_recipe').select(`${RECIPE_COLS}, lines:production_recipe_line(count)`)
    if (q.material_id) query = query.eq('material_id', q.material_id)
    if (q.active === '1') query = query.eq('is_active', true)
    const { data, error } = await query.order('updated_at', { ascending: false }).limit(1000)
    if (error) return fail(res, error)
    const see = canSeeRecipeQty(req)
    const rows = (data ?? [])
      .filter(r => categoryAllowed(req, (r.material as unknown as { category: string | null } | null)?.category))
      .map(({ lines, ...r }) => ({ ...recipeView(r, see), line_count: (lines as unknown as { count: number }[] | null)?.[0]?.count ?? 0 }))
    return ok(res, rows)
  } catch (e) { return failAny(res, e) }
}
// GET /wms/production/recipes/:id — một công thức + các dòng
export async function getRecipe(req: Request, res: Response) {
  try {
    const { data: r, error } = await db.from('production_recipe').select(RECIPE_COLS).eq('id', req.params.id).maybeSingle()
    if (error) return fail(res, error)
    if (!r) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy công thức')
    if (!categoryAllowed(req, (r.material as unknown as { category: string | null } | null)?.category)) return fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG)
    const { data: lines, error: lErr } = await db.from('production_recipe_line')
      .select(`id, material_id, qty, tol_pct, sort_order, note, material:Material!production_recipe_line_material_id_fkey(${MAT_COLS})`)
      .eq('recipe_id', r.id).order('sort_order').limit(500)
    if (lErr) return fail(res, lErr)
    const see = canSeeRecipeQty(req)
    if (see) {   // 27/11: nhật ký ai mở công thức (có số lượng) — một dòng / người / công thức / 10 phút
      const code = (r.material as unknown as { material_code?: string } | null)?.material_code ?? ''
      await logAdminOnce(req, { action: 'RECIPE_VIEW', target_type: 'Recipe', target_id: r.id, target_label: `${code} · ${r.name}` })
    }
    return ok(res, { ...recipeView(r, see), lines: recipeLinesView(lines ?? [], see) })
  } catch (e) { return failAny(res, e) }
}
const zRecipeLines = z.array(z.object({
  // 27/11: công thức CHỈ DANH SÁCH MÃ — qty trống ở mọi dòng + base_qty trống (hàm DB chặn nửa vời)
  material_id: zText(1, 64), qty: z.number().positive().max(10_000_000).nullable().optional(), tol_pct: z.number().min(0).max(100).nullable().optional(), note: zText(0, 200).optional(),
})).max(300)
// PUT /wms/production/recipes/:id — sửa một công thức (thay trọn danh sách dòng) — quyền manage_recipe
export const zRecipePut = z.object({
  name: zText(1, 80), base_qty: z.number().positive().max(10_000_000).nullable().optional(), note: zText(0, 500).nullable().optional(),
  is_active: z.boolean().optional(), is_default: z.boolean().optional(), lines: zRecipeLines,
})
// POST /wms/production/recipes — tạo công thức MỚI cho một mã BTP (mã đã có công thức khác vẫn tạo thêm được)
export const zRecipeCreate = zRecipePut.extend({ material_id: zText(1, 64) })
async function saveRecipe(req: Request, res: Response, materialId: string, id: string | null) {
  const body = req.body as z.infer<typeof zRecipePut>
  const { data: m } = await db.from('Material').select('id, material_code, base_unit, category, is_semi_finished').eq('id', materialId).maybeSingle()
  if (!m) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy mã bán thành phẩm')
  if (!categoryAllowed(req, m.category)) return fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG)
  const btpErr = btpUseError(m)   // không xét is_active: công thức của mã đã ngừng vẫn sửa được (như trước)
  if (btpErr) return fail(res, 422, btpErr.code, btpErr.message)
  const { data, error } = await db.rpc('mes_recipe_save', { p: {
    id, material_id: m.id, name: body.name.trim(), base_qty: body.base_qty == null ? null : round3(body.base_qty), note: body.note ?? null,
    is_active: body.is_active ?? true, is_default: body.is_default ?? false,
    lines: body.lines.map(l => ({ ...l, qty: l.qty == null ? null : round3(l.qty), tol_pct: l.tol_pct ?? null })), actor_name: actor(req).actor_name,
  } })
  if (error) return mesFail(res, error)
  return ok(res, data, id ? 200 : 201)
}
export async function createRecipe(req: Request, res: Response) {
  try { return await saveRecipe(req, res, (req.body as z.infer<typeof zRecipeCreate>).material_id, null) } catch (e) { return failAny(res, e) }
}
export async function putRecipe(req: Request, res: Response) {
  try {
    const { data: cur } = await db.from('production_recipe').select('id, material_id').eq('id', req.params.id).maybeSingle()
    if (!cur) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy công thức')
    return await saveRecipe(req, res, cur.material_id, cur.id)
  } catch (e) { return failAny(res, e) }
}

// GET /wms/production/recipes/import-catalog — DANH SÁCH MÃ cho file mẫu "Nạp định mức" (20/11, user: "validate file excel tải về ở
// Định mức, đảm bảo mã hàng"). Mã BTP = mã qua CHÍNH hàm kiểm của lần nạp (btpImportError, gồm cắt loại hàng được giao);
// Mã NVL = mọi mã trong Mã hàng (lần nạp nhận mọi mã có trong danh mục, mã ngừng dùng chỉ cảnh báo). Cùng quyền với nút Nạp Excel.
// ~2.800 mã × 4 trường ≈ 200 KB, chỉ gọi khi bấm Tải mẫu.
export async function recipeImportCatalog(req: Request, res: Response) {
  try {
    const mats = await fetchAllRowsParallel(() => db.from('Material')
      .select('id, material_code, short_name, base_unit, category, is_semi_finished, is_active').order('material_code')) as ImpMaterial[]
    const row = (m: ImpMaterial) => ({ code: m.material_code, name: m.short_name ?? null, unit: m.base_unit ?? null, active: m.is_active !== false })
    return ok(res, {
      btp: mats.filter(m => btpImportError(m, cat => categoryAllowed(req, cat)) == null).map(row),
      nvl: mats.map(row),
    })
  } catch (e) { return failAny(res, e) }
}

// POST /wms/production/recipes/import[?preflight=1] — NẠP ĐỊNH MỨC TỪ EXCEL (19/11), quyền manage_recipe (cùng quyền Thêm / Sửa công thức).
// Mỗi dòng một nguyên liệu; cùng Mã BTP + Tên công thức = một công thức; đã có ⇒ thay trọn. TẤT CẢ HOẶC KHÔNG GÌ.
// Luật kiểm ở `utils/recipeImport.ts` (hàm thuần, có test) — preflight và lần ghi chạy CÙNG một đoạn kiểm.
export const zRecipeImportQuery = z.object({ preflight: z.enum(['1']).optional() })
export async function importRecipes(req: Request, res: Response) {
  try {
    if (!req.file) return fail(res, 400, 'VALIDATION_ERROR', 'Không có file upload')
    const wb = readWorkbookSafe(req.file.buffer)
    if (!wb) return fail(res, 400, 'VALIDATION_ERROR', BAD_EXCEL_MSG)
    const ws = wb.Sheets[wb.SheetNames[0]]
    expandMergedCells(ws)   // file định mức hay gộp ô Mã BTP / Tên công thức / Cỡ mẻ cho cả cụm nguyên liệu
    const { rows, missingRequired, rowNums } = parseSheetByHeader(ws, RECIPE_IMPORT_FIELDS)
    if (missingRequired.length)
      return fail(res, 400, 'VALIDATION_ERROR', `File thiếu cột bắt buộc: ${missingRequired.join(', ')} — tải file mẫu ở nút "Nạp Excel" của trang Định mức`)
    if (!rows.length) return fail(res, 400, 'VALIDATION_ERROR', 'Sheet đầu tiên không có dòng dữ liệu nào')
    if (rows.length > RECIPE_IMPORT_MAX_ROWS) return fail(res, 400, 'VALIDATION_ERROR', `File có ${rows.length.toLocaleString('vi-VN')} dòng — tối đa ${RECIPE_IMPORT_MAX_ROWS.toLocaleString('vi-VN')}, hãy tách file`)

    // tra danh mục: mọi mã trong file (BTP + NVL), lô 300 mã / lần
    const codes = [...new Set(rows.flatMap(r => [codeKey(r.btp_code), codeKey(r.nvl_code)]).filter(Boolean))]
    const matByCode = new Map<string, ImpMaterial>()
    for (let i = 0; i < codes.length; i += 300) {
      const { data, error } = await db.from('Material').select('id, material_code, short_name, base_unit, category, is_semi_finished, is_active')
        .in('material_code', codes.slice(i, i + 300))
      if (error) return fail(res, error)
      for (const m of data ?? []) matByCode.set(codeKey(m.material_code), m)
    }
    const btpIds = [...new Set(rows.map(r => matByCode.get(codeKey(r.btp_code))?.id).filter((x): x is string => !!x))]
    const existing: ImpExisting[] = []
    for (let i = 0; i < btpIds.length; i += 300) {
      const { data, error } = await db.from('production_recipe').select('id, material_id, name, note, is_active, is_default, lines:production_recipe_line(count)')
        .in('material_id', btpIds.slice(i, i + 300))
      if (error) return fail(res, error)
      for (const { lines, ...r } of data ?? []) existing.push({ ...r, line_count: (lines as unknown as { count: number }[] | null)?.[0]?.count ?? 0 })
    }
    const plan = planRecipeImport(rows, rowNums, { matByCode, existing, categoryOk: cat => categoryAllowed(req, cat) })
    if (plan.recipes.length > RECIPE_IMPORT_MAX_RECIPES)
      plan.errors.push(`File có ${plan.recipes.length} công thức — tối đa ${RECIPE_IMPORT_MAX_RECIPES} mỗi lần nạp, hãy tách file`)

    if (isPreflight(req)) return ok(res, buildPreflight({
      unit: 'công thức', total: plan.recipes.length, toInsert: plan.toInsert, toUpdate: plan.toUpdate,
      errors: plan.errors, warnings: plan.warnings, mode: 'all_or_nothing',
      extra: [{ label: 'Mã bán thành phẩm', value: plan.btpCount }, { label: 'Dòng nguyên liệu', value: plan.lineCount }],
    }))
    if (plan.errors.length) return ok(res, { inserted: 0, updated: 0, errors: plan.errors })
    if (!plan.recipes.length) return fail(res, 400, 'VALIDATION_ERROR', 'File không có công thức nào dùng được')

    const { data, error } = await db.rpc('mes_recipe_import', { p: { recipes: plan.recipes, actor_name: actor(req).actor_name } })
    if (error) {
      // hai lượt nạp / hai người lưu cùng lúc: trùng tên (chỉ mục) hoặc kẹt chéo ⇒ cả lượt đã huỷ, nạp lại là xong
      if (['23505', '40P01'].includes(String((error as { code?: string }).code)))
        return fail(res, 409, 'MES_RECIPE_RACE', 'Có người vừa lưu công thức của cùng mã — không ghi gì; tải lại trang rồi nạp lại file')
      return mesFail(res, error)
    }
    const d = data as { created: number; updated: number; lines: number } | null
    return ok(res, { inserted: d?.created ?? 0, updated: d?.updated ?? 0, lines: d?.lines ?? 0, errors: [] })
  } catch (e) { return failAny(res, e) }
}

// (18/11) không còn "Đóng mẻ" / "Mở lại" — mẻ chỉ OPEN · CANCELLED; "xong" = đã nạp BTP vào bồn (tình trạng mes_batch_stage).
// 25/11: huỷ mẻ đi qua hàm DB mes_batch_cancel (khoá mẻ — hai người cùng bấm ⇒ một người thắng, người kia 409 MES_BATCH_STATUS).
// POST /wms/production/batches/:id/cancel — HUỶ MẺ (25/11 "NVL đã mất", user chốt): mẻ đã cấp NVL (mẻ hỏng trước khi nạp bồn) huỷ được
// trong MỘT giao dịch (hàm mes_batch_cancel): mỗi dòng cấp HOÀN ĐỦ về đúng lô, phần không tái dùng được (qty_block) thành HÀNG CHẶN của
// lô đó, có lý do — chờ người có quyền Điều chỉnh tồn xoá (theo số đếm ca) hoặc bỏ chặn. lines = đúng tập dòng cấp còn hiệu lực lúc mở màn.
export const zBatchCancel = z.object({
  reason: zText(0, 500).optional(),
  lines: z.array(z.object({ consumption_id: zText(1, 100), qty_block: z.number().min(0).max(10_000_000) })).max(2000).optional(),
  qty_semantics: z.literal('base').optional(),
})
export async function cancelBatch(req: Request, res: Response) {
  try {
    const b = await batchFor(req, res, req.params.id)
    if (!b) return res
    const pe = batchEditPermError(req, byQa(b))
    if (pe) return fail(res, 403, 'FORBIDDEN', pe)
    const body = req.body as z.infer<typeof zBatchCancel>
    const lines = body.lines ?? []
    if (!lines.length) {
      const { count: nc, error: cErr } = await db.from('batch_consumption').select('id', { count: 'exact', head: true }).eq('batch_id', b.id).is('reversed_at', null)
      if (cErr) return fail(res, cErr)
      if ((nc ?? 0) > 0) return fail(res, 409, 'BATCH_HAS_CONSUMPTION', `Mẻ còn ${nc} dòng NVL đã cấp — mở "Huỷ mẻ" để chọn hoàn về tồn / chặn phần không tái dùng của từng dòng`)
    }
    // huỷ mẻ đã cấp = huỷ cấp từng dòng ⇒ cần thêm quyền Huỷ cấp (như nút huỷ từng dòng)
    if (lines.length && !hasPerm(req, 'production', 'reverse'))
      return fail(res, 403, 'FORBIDDEN', 'Mẻ đã cấp nguyên liệu — huỷ mẻ cần thêm quyền "Huỷ dòng cấp" (hoàn / chặn từng dòng)')
    const { data, error } = await db.rpc('mes_batch_cancel', { p: {
      batch_id: b.id, reason: body.reason?.trim() ?? '',
      lines: lines.map(l => ({ consumption_id: l.consumption_id, qty_block: round3(l.qty_block) })), ...actor(req),
    } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// (17/11) QA đạt / không đạt KHÔNG còn bấm ở mẻ — kết luận ở BỒN: POST /wms/production/tanks/:id/qa (hàm mes_tank_qa).

// ═══ RÚT NVL VÀO MẺ ════════════════════════════════════════════════════════════════════════════

// GET /wms/production/batches/:id/scan-check?code= — tra tem quét được trong KHO CỦA MẺ (cho màn xác nhận trước khi rút)
export const zScanCheckQuery = z.object({ code: zText(1, 200) })
export async function scanCheck(req: Request, res: Response) {
  try {
    const b = await batchNvlFor(req, res, req.params.id)
    if (!b) return res
    const code = normalizeQR(String((req.query as { code: string }).code))
    const { data: rows, error } = await db.from('InventoryEntry')
      // import_date: khoá FIFO / LIFO (18/11) + hiện "nhập dd-mm-yyyy" trên thẻ tem vừa quét
      .select('id, pallet_code, material_id, cartons_remaining, cartons_imported, cartons_reserved, status, production_date, import_date, expiry_date, batch, ncc_id, shelf_life_days, qa_status_id, qa_status:QAStatus(code, name), location:Location(location_code), material:Material(material_code, short_name, base_unit, entry_unit, units_per_carton)')
      .eq('warehouse_id', b.warehouse_id).eq('pallet_code', code).in('status', ['IN_STOCK', 'PARTIAL']).limit(20)
    if (error) return fail(res, error)
    if (!rows?.length) {
      // 1/12: tem có trong kho này nhưng đã hết ⇒ nói rõ "đã cấp hết" (trước đây báo chung "không tìm thấy tồn" — người quét tưởng sai tem)
      const { data: used } = await db.from('InventoryEntry').select('id').eq('warehouse_id', b.warehouse_id).eq('pallet_code', code).limit(1).maybeSingle()
      if (used) return fail(res, 409, 'PALLET_EMPTY', `Tem ${code} đã cấp hết, không còn tồn — lấy tem khác`)
      const { data: other } = await db.from('InventoryEntry').select('warehouse:Warehouse(name)').eq('pallet_code', code).in('status', ['IN_STOCK', 'PARTIAL']).limit(1).maybeSingle()
      const whName = (other?.warehouse as unknown as { name: string } | null)?.name
      return fail(res, 404, 'NOT_IN_WAREHOUSE', whName
        ? `Tem ${code} đang ở kho "${whName}", không ở kho của mẻ — chuyển hàng sang kho chế biến trước`
        : `Không tìm thấy tồn của tem ${code} trong kho của mẻ`)
    }
    if (rows.length > 1)
      return fail(res, 409, 'POOLED_CODE', `Mã ${code} là tồn gộp nhiều lô — dùng "Không có tem" để chọn đúng lô`)
    if (byQa(b)) {   // 27/11: mẻ QA lập (không định mức · QA nhập số) — mã không có trong danh sách ⇒ chặn (một hàm DB với hai cửa cấp)
      const { error: ce } = await db.rpc('mes_no_norm_code_check', { p_batch_id: b.id, p_material_id: rows[0].material_id })
      if (ce) return mesFail(res, ce)
    }
    // như quét xuất: %Date + đúng / sai thứ tự luân chuyển (17/11) · HẠN + dòng QA duyệt của mẻ (hàng hết hạn chỉ cấp khi QA duyệt)
    const ctx = await mesPickContext(b.warehouse_id, rows[0].material_id, b.id)
    const e0 = rows[0] as unknown as PickRow
    return ok(res, { ...rows[0], pct_date: computePctDate(e0, ctx.material), rotation: mesRotationCheck(ctx, e0),
      expiry: expiryView(ctx.ranked.find(r => r.row.id === e0.id)) })
  } catch (e) { return failAny(res, e) }
}

// POST /wms/production/batches/:id/consume-scan — rút theo TEM (một dòng tồn)
/** C243: màn đã hỏi "người khác vừa ghi đúng việc này" và người dùng chọn GHI THÊM (mes_just_done) */
const zAgain = z.boolean().optional()
export const zConsumeScan = z.object({
  again: zAgain,
  entry_id: zText(1, 100), qty: z.number().positive().max(10_000_000), qty_semantics: z.literal('base'),
  // lấy khác thứ tự khi kho bật "bắt buộc" — mã lý do của ROTATION_REASONS (+ ": ghi chú"), quyền outbound.rotation_override
  rotation_override_reason: zText(1, 200).optional(),
})
export async function consumeScan(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zConsumeScan>
    // 22/12: lượng cấp giữ tối đa 3 số lẻ như bồn / số đếm (round3) — 4 số lẻ từng tạo lệch giả 0,0001 với số đếm ca
    const qty = round3(body.qty)
    if (qty <= 0) return fail(res, 422, 'MES_QTY', QTY3_MSG)
    const b = await batchNvlFor(req, res, req.params.id)
    if (!b) return res
    const gateRes = await consumeGateFail(res, b)
    if (gateRes) return gateRes
    const { data: e, error: eErr } = await db.from('InventoryEntry')
      .select('id, pallet_code, material_id, warehouse_id, status, production_date, import_date, expiry_date, shelf_life_days, ncc_id, qa_status_id, cartons_remaining, cartons_imported, cartons_reserved, material:Material(base_unit, entry_unit, units_per_carton)')
      .eq('id', body.entry_id).maybeSingle()
    if (eErr) return fail(res, eErr)
    if (!e) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy dòng tồn')
    // tem kho khác / không còn trong kho ⇒ báo đúng lý do TRƯỚC khi so luân chuyển của kho mẻ (25/11 B10 — trước trả nhầm ROTATION_VIOLATION).
    // Câu chữ y như hàm ghi mes_consume_scan (hàm vẫn tự chặn lại trong giao dịch).
    if (e.warehouse_id !== b.warehouse_id) return fail(res, 409, 'MES_WRONG_WAREHOUSE', `Tem ${e.pallet_code} không nằm trong kho của mẻ — chuyển hàng sang kho chế biến trước`)
    if (e.status !== 'IN_STOCK' && e.status !== 'PARTIAL') return fail(res, 409, 'MES_NOT_IN_STOCK', `Tem ${e.pallet_code} không còn là hàng trong kho (trạng thái ${e.status}) — không rút vào mẻ được`)
    const intErr = qtyIntegerError(qty, e.material as unknown as { base_unit: string | null; entry_unit: string | null; units_per_carton: number | null } | null)
    if (intErr) return fail(res, 422, 'QTY_NOT_INTEGER', intErr)
    // LUÂN CHUYỂN — cùng luật cửa quét xuất (outboundController.scanItem): kho / loại kho bật "bắt buộc" ⇒ sai thứ tự
    // phải có người có quyền duyệt + lý do trong danh sách; không bật ⇒ chỉ ghi vết (màn hình nhắc trước khi bấm).
    // HẾT HẠN: cửa ghi mes_consume_scan tự chặn (expiry_calc + sổ duyệt của mẻ, một giao dịch với phép trừ tồn).
    const rot = mesRotationCheck(await mesPickContext(b.warehouse_id, e.material_id, b.id), e as unknown as PickRow)
    const gate = rotationGate(req, rot, body.rotation_override_reason)
    if (gate.error) return fail(res, 422, gate.error[0], gate.error[1])
    const { data, error } = await db.rpc('mes_consume_scan', { p: { batch_id: b.id, entry_id: body.entry_id, qty, again: body.again === true, ...actor(req),
      rotation: { violation: rot.violation, principle: rot.principle, best_date: rot.best_date, override_reason: gate.override } } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// ── LUÂN CHUYỂN KHI CẤP NVL (17/11 — user: "khi quét tem trong Mẻ thì cũng phải có các chức năng như bên xuất hàng … xem
// được tồn kho đang ở đâu, date là gì, FIFO đã phù hợp chưa. Bản chất nó cũng là 1 loại xuất hàng"). CÙNG luật với quét
// xuất: nguyên tắc + "bắt buộc" theo cấu hình 2 tầng Kho → Loại kho (`rotationConfigOf`), khoá xếp `rotationSortKey`,
// vi phạm `isRotationViolation`, pallet so được `isPickEligible`, lý do vượt rào `ROTATION_REASONS`, quyền
// `outbound.rotation_override` (một NĂNG LỰC "được lấy khác thứ tự", như `inbound.putaway_override`).
// Khác DUY NHẤT là TẬP SO SÁNH: tồn của KHO CHẾ BIẾN theo cột warehouse_id, trạng thái IN_STOCK / PARTIAL (đúng tập mà
// mes_consume_scan cho rút) — pallet ở kho chế biến thường chưa xếp ô, tập của cửa xuất (lọc theo kho của Ô) sẽ bỏ sót.
type PickRow = RotationEntry & { id: string; pallet_code: string | null; batch?: string | null; material_id?: string
  qa_status?: { code: string; name: string } | null; location?: { location_code: string | null } | null
  /** HSD hiệu lực do trigger DB tính (inventory_expiry_calc) — CÙNG cột mà cửa ghi mes_consume_* dùng để chặn hàng hết hạn */
  expiry_calc?: string | null; import_date?: string | null }
type ExpiryApproval = { id: string; entry_id: string | null; material_id: string; production_date: string | null; batch_lot: string | null
  status: 'PENDING' | 'APPROVED' | 'REJECTED'; requested_by_name: string | null; requested_at: string | null
  decided_by_name: string | null; decided_at: string | null; note: string | null }
type Ranked = { row: PickRow; key: number | null; eligible: boolean; noTem: boolean; qaHeld: boolean; expired: boolean; approval: ExpiryApproval | null }
type PickCtx = { principle: RotationPrinciple; required: boolean; source: 'WAREHOUSE' | 'TYPE'; material: MaterialShelfInfo | null; ranked: Ranked[] }
const dayOf = (v: unknown): string | null => (v ? String(v).slice(0, 10) : null)
const lotOf = (v: unknown): string | null => String(v ?? '').trim() || null
/** NVL HẾT HẠN (user chốt 17/11 "chặn và cho qua khi QA duyệt"): HSD hiệu lực < hôm nay giờ VN — khớp `expiry_calc < mes_vn_today()`
 *  ở cửa ghi (migration 20261117e). Ngày HSD còn dùng được; không biết HSD ⇒ không chặn. */
const isExpiredDay = (expiryCalc: unknown, today: string): boolean => { const d = dayOf(expiryCalc); return !!d && d < today }
/** Dòng duyệt của một TEM (entry) hay một LÔ không tem (mã + NSX + mã lô) — so theo cột của sổ duyệt, không ghép chuỗi khoá */
function approvalOf(list: ExpiryApproval[], row: PickRow, noTem: boolean): ExpiryApproval | null {
  return list.find(a => noTem
    ? !a.entry_id && a.material_id === row.material_id && dayOf(a.production_date) === dayOf(row.production_date) && lotOf(a.batch_lot) === lotOf(row.batch)
    : a.entry_id === row.id) ?? null
}
/** Tập so sánh luân chuyển của một mã trong kho chế biến. `batchId` có ⇒ đọc thêm sổ duyệt hàng hết hạn của mẻ: tem / lô hết hạn
 *  CHƯA được QA duyệt cho mẻ này KHÔNG được xếp hạng (không bắt người cấp "lấy hàng hết hạn trước") và đứng cuối như hàng QA giữ. */
async function mesPickContext(warehouseId: string, materialId: string, batchId?: string): Promise<PickCtx> {
  return (await mesPickContexts(warehouseId, [materialId], batchId)).get(materialId)!
}
/** NHIỀU mã trong một lượt đọc (≤ 60 mã) — số request không tăng theo số mã */
async function mesPickContexts(warehouseId: string, materialIds: string[], batchId?: string): Promise<Map<string, PickCtx>> {
  const [{ data: mats }, resolver, qaHold, appr] = await Promise.all([
    db.from('Material').select('id, material_code, category, shelf_life_days, supplier_shelf_life_overrides').in('id', materialIds.slice(0, 60)),
    rotationConfigOf([warehouseId]), qaHoldIds(),
    batchId
      ? db.from('mes_expiry_approval').select('id, entry_id, material_id, production_date, batch_lot, status, requested_by_name, requested_at, decided_by_name, decided_at, note')
          .eq('batch_id', batchId).in('material_id', materialIds.slice(0, 60)).limit(1000)
      : Promise.resolve({ data: [] as ExpiryApproval[] }),
  ])
  const approvals = (appr.data ?? []) as ExpiryApproval[]
  const today = vnDayOf(new Date()) as string
  const rows = await fetchAllRowsParallel(() => db.from('InventoryEntry')
    .select('id, pallet_code, batch, material_id, qa_status_id, qa_status:QAStatus(code, name), cartons_remaining, cartons_imported, cartons_reserved, production_date, expiry_date, expiry_calc, import_date, ncc_id, shelf_life_days, location:Location(location_code)')
    .eq('warehouse_id', warehouseId).in('material_id', materialIds.slice(0, 60)).in('status', ['IN_STOCK', 'PARTIAL']).gt('cartons_remaining', 0).order('id')) as PickRow[]
  const byMat = new Map<string, PickRow[]>()
  for (const r of rows) { const k = r.material_id ?? '', l = byMat.get(k); if (l) l.push(r); else byMat.set(k, [r]) }
  const order = (r: Ranked) => (r.eligible ? 0 : r.qaHeld ? 2 : 1)   // cấp được → hết hạn chưa duyệt → QA giữ
  return new Map(materialIds.map(materialId => {
  const mat = (mats ?? []).find(m => m.id === materialId) ?? null
  const cfg = resolver.of(warehouseId, mat?.category ?? null)
  const material = mat as unknown as MaterialShelfInfo | null
  const code = String(mat?.material_code ?? '').toUpperCase()
  const ranked: Ranked[] = (byMat.get(materialId) ?? []).map(row => {
    const noTem = String(row.pallet_code ?? '').toUpperCase() === code
    const expired = isExpiredDay(row.expiry_calc, today)
    const approval = approvalOf(approvals, row, noTem)
    const qaHeld = !!row.qa_status_id && qaHold.has(row.qa_status_id)
    const eligible = isPickEligible(row, qaHold) && (!expired || approval?.status === 'APPROVED')
    return { row, key: rotationSortKey(row, material, cfg.principle), eligible, noTem, qaHeld, expired, approval }
  }).sort((a, b) => (order(a) - order(b)) || ((a.key ?? Infinity) - (b.key ?? Infinity))
      || (a.row.pallet_code ?? '').localeCompare(b.row.pallet_code ?? ''))
  return [materialId, { principle: cfg.principle, required: cfg.required, source: cfg.source, material, ranked }] as const
  }))
}
/** Hàng nên lấy trước (cả có tem lẫn không tem) — null khi chưa có hàng nào cấp được có ngày */
const bestOf = (ctx: PickCtx) => ctx.ranked.find(r => r.eligible && r.key != null) ?? null
/** Chấm luân chuyển cho một khoá xếp (một tem vừa quét, hoặc một lô không tem đã chọn) — CÙNG luật cửa quét xuất */
function mesRotationVerdict(ctx: PickCtx, scannedKey: number | null, scannedDate: string | null, isBest: (r: Ranked) => boolean) {
  const best = bestOf(ctx)
  return {
    principle: ctx.principle, required: ctx.required, source: ctx.source, date_label: ROTATION_DATE_LABEL[ctx.principle],
    scanned_date: scannedDate,
    violation: !!best && !isBest(best) && isRotationViolation(scannedKey, best.key),
    best_date: best ? rotationDateOf(best.row, ctx.material, ctx.principle) : null,
    best_pallet_code: best && !best.noTem ? best.row.pallet_code : null, best_location_code: best?.row.location?.location_code ?? null,
    /** hàng nên lấy trước là hàng KHÔNG tem (chọn ở "Không có tem") — kèm lô / NSX để người cấp tìm */
    best_no_tem: !!best?.noTem, best_lot: best?.noTem ? lotOf(best.row.batch) : null,
    best_production_date: best?.noTem ? dayOf(best.row.production_date) : null,
  }
}
function mesRotationCheck(ctx: PickCtx, entry: PickRow) {
  return mesRotationVerdict(ctx, rotationSortKey(entry, ctx.material, ctx.principle), rotationDateOf(entry, ctx.material, ctx.principle),
    r => r.row.id === entry.id)
}
function mesRotationMessage(r: ReturnType<typeof mesRotationCheck>): string {
  const what = r.best_no_tem ? ` (hàng không tem${r.best_lot ? `, lô ${r.best_lot}` : ''})` : r.best_pallet_code ? ` (tem ${r.best_pallet_code})` : ''
  const where = r.best_location_code ? ` tại ${r.best_location_code}` : ''
  return `Kho yêu cầu lấy đúng ${ROTATION_LABEL[r.principle]}. Còn hàng ${r.date_label} ${r.best_date ?? '—'}${what}${where} phải dùng trước.`
}
/** Chặn lấy khác thứ tự khi kho / loại kho bật "bắt buộc" — một hàm cho hai cửa cấp (quét tem · chọn lô) */
function rotationGate(req: Request, rot: ReturnType<typeof mesRotationCheck>, rawReason: string | undefined): { error?: [string, string]; override: string | null } {
  if (!(rot.required && rot.violation)) return { override: null }
  const raw = String(rawReason ?? '').trim()
  if (!canRotationOverride(req)) return { error: ['ROTATION_VIOLATION', `${mesRotationMessage(rot)} Cần người có quyền duyệt lấy khác thứ tự.`], override: null }
  if (!isRotationReason(raw.split(':')[0].trim())) return { error: ['ROTATION_REASON_REQUIRED', `${mesRotationMessage(rot)} Chọn lý do để tiếp tục.`], override: null }
  return { override: raw.slice(0, 200) }
}
/** Tình trạng HẠN của một tem / lô với mẻ: hết hạn chưa · HSD · dòng QA duyệt (nếu có) */
const expiryView = (r: Ranked | undefined | null) => r
  ? { expired: r.expired, expiry_date: dayOf(r.row.expiry_calc), approval: r.approval }
  : { expired: false, expiry_date: null, approval: null }
const canRotationOverride = (req: Request): boolean =>
  req.user?.is_superadmin === true || (req.user?.module_permissions ?? {})['outbound']?.includes('rotation_override') === true

// GET /wms/production/batches/:id/pick-list?material_id= — "LẤY Ở ĐÂU" GOM THEO DATE như "Tồn kho theo %Date" của Xuất kho (user
// 17/11: "1 mã có 200 pallet thì có 200 dòng ư?"). Hàng CÓ TEM gom theo (ngày luân chuyển · ô · tình trạng); hàng KHÔNG TEM gom theo
// LÔ (NSX + mã lô — đơn vị chọn của cửa "Không có tem"); mỗi nhóm mở ra thấy từng tem / dòng tồn. Xếp như cửa cấp: cấp được (theo
// ngày, nhóm ít hàng trước — dọn hàng lẻ) → hết hạn chưa QA duyệt → QA giữ. Hạng 1 = nên lấy trước, tính CHUNG cả có tem lẫn không tem.
export const zPickListQuery = z.object({ material_id: zText(1, 64) })
type PickItem = { entry_id: string; pallet_code: string | null; batch: string | null; location_code: string | null; available: number
  import_date: string | null; expired: boolean; approval: ExpiryApproval | null }
type PickGroup = { key: string; kind: 'TEM' | 'LOT'; state: 'OK' | 'EXPIRED' | 'QA'; rank: number | null
  /** vị trí trong thứ tự CHUNG của cả có tem lẫn không tem (18/11 — "Lấy ở đâu" của cửa quét tem hiện cả hai, đúng thứ tự server) */
  pos: number
  rot_date: string | null; pct_date: number | null; expiry_date: string | null; production_date: string | null; batch_lot: string | null
  location_code: string | null; locations: string[]; available: number; count: number; qa_name: string | null
  /** nhóm có hàng quá HSD (kể cả đã được QA duyệt cho mẻ — khi đó state = OK) */
  expired: boolean; violation: boolean; approval: ExpiryApproval | null; items: PickItem[] }
const PICK_ITEM_CAP = 3000   // kho chế biến chỉ giữ hàng vài ngày — chặn trần phòng dữ liệu lạ, nhóm vẫn cộng đủ
export async function pickList(req: Request, res: Response) {
  try {
    const b = await batchNvlFor(req, res, req.params.id)
    if (!b) return res
    const ctx = await mesPickContext(b.warehouse_id, (req.query as unknown as z.infer<typeof zPickListQuery>).material_id, b.id)
    const best = bestOf(ctx)
    const groups = new Map<string, PickGroup & { minKey: number | null }>()
    let nItems = 0
    for (const r of ctx.ranked) {
      const row = r.row
      const avail = availableOf(row)
      if (avail <= 0) continue
      const state: PickGroup['state'] = r.qaHeld ? 'QA' : r.expired && r.approval?.status !== 'APPROVED' ? 'EXPIRED' : 'OK'
      const rotDate = rotationDateOf(row, ctx.material, ctx.principle)
      const loc = row.location?.location_code ?? null
      const pd = dayOf(row.production_date), lot = lotOf(row.batch)
      const pct = computePctDate(row, ctx.material)
      const gk = r.noTem ? `L|${pd ?? ''}|${lot ?? ''}|${state}` : `T|${rotDate ?? ''}|${loc ?? ''}|${state}`
      let g = groups.get(gk)
      if (!g) {
        g = { key: gk, kind: r.noTem ? 'LOT' : 'TEM', state, rank: null, pos: 0, rot_date: rotDate, pct_date: pct, expiry_date: dayOf(row.expiry_calc),
          production_date: pd, batch_lot: r.noTem ? lot : null, location_code: r.noTem ? null : loc, locations: [], available: 0, count: 0,
          qa_name: r.qaHeld ? (row.qa_status?.name ?? row.qa_status?.code ?? null) : null, expired: false, violation: false,
          approval: r.noTem ? r.approval : null, items: [], minKey: r.key }
        groups.set(gk, g)
      }
      g.available += avail; g.count++
      if (r.expired) g.expired = true
      if (loc && !g.locations.includes(loc)) g.locations.push(loc)
      if (pct != null && (g.pct_date == null || pct < g.pct_date)) g.pct_date = pct   // FIFO / LIFO gom theo NSX — HSD trên tem có thể khác nhau
      if (r.key != null && (g.minKey == null || r.key < g.minKey)) g.minKey = r.key
      if (nItems < PICK_ITEM_CAP) {
        g.items.push({ entry_id: row.id, pallet_code: row.pallet_code, batch: row.batch ?? null, location_code: loc, available: avail,
          import_date: dayOf(row.import_date), expired: r.expired, approval: r.noTem ? null : r.approval })
        nItems++
      }
    }
    const stateOrder = { OK: 0, EXPIRED: 1, QA: 2 } as const
    const sorted = [...groups.values()].sort((a, b) => (stateOrder[a.state] - stateOrder[b.state])
      || ((a.minKey ?? Infinity) - (b.minKey ?? Infinity)) || (a.available - b.available) || a.key.localeCompare(b.key))
    let rank = 0
    const out: PickGroup[] = sorted.map(({ minKey, ...g }, i) => ({ ...g, pos: i,
      rank: g.state === 'OK' ? ++rank : null,
      violation: g.state === 'OK' && !!best && isRotationViolation(minKey, best.key) }))
    return ok(res, {
      principle: ctx.principle, required: ctx.required, source: ctx.source, date_label: ROTATION_DATE_LABEL[ctx.principle],
      today: vnDayOf(new Date()), total: ctx.ranked.length, truncated: nItems >= PICK_ITEM_CAP,
      best: best ? { kind: best.noTem ? 'LOT' : 'TEM', pallet_code: best.noTem ? null : best.row.pallet_code, location_code: best.row.location?.location_code ?? null,
        rot_date: rotationDateOf(best.row, ctx.material, ctx.principle), batch_lot: best.noTem ? lotOf(best.row.batch) : null,
        production_date: best.noTem ? dayOf(best.row.production_date) : null } : null,
      tem_groups: out.filter(g => g.kind === 'TEM'), lot_groups: out.filter(g => g.kind === 'LOT'),
    })
  } catch (e) { return failAny(res, e) }
}

// GET /wms/production/batches/:id/pick-next?material_ids=a,b — Ô NÊN LẤY TRƯỚC của từng mã còn thiếu (form cấp mở từ "Quét cấp NVL"):
// cùng thứ tự luân chuyển với "Lấy ở đâu", chỉ trả hạng 1. Mã hết hàng cấp được ⇒ không có dòng.
export const zPickNextQuery = z.object({ material_ids: zText(1, 4000) })
export async function pickNext(req: Request, res: Response) {
  try {
    const b = await batchNvlFor(req, res, req.params.id)
    if (!b) return res
    const ids = [...new Set(parseListParam(req.query.material_ids, 60) ?? [])]
    const ctxs = await mesPickContexts(b.warehouse_id, ids, b.id)
    return ok(res, ids.flatMap(id => {
      const ctx = ctxs.get(id), r = ctx && (bestOf(ctx) ?? ctx.ranked.find(x => x.eligible))
      return r ? [{ material_id: id, location_code: r.row.location?.location_code ?? null, no_tem: r.noTem }] : []
    }))
  } catch (e) { return failAny(res, e) }
}

// POST /wms/production/batches/:id/consume-lot — rút theo LÔ (không có tem): mã + NSX / mã lô + số lượng, FEFO trong lô
export const zConsumeLot = z.object({
  again: zAgain,
  material_id: zText(1, 64), production_date: zDay.nullable(), batch_lot: zText(1, 60).nullable().optional(),
  qty: z.number().positive().max(10_000_000), qty_semantics: z.literal('base'),
  // 17/11 — đồng bộ cửa quét tem: lấy khác thứ tự khi kho bật "bắt buộc" (mã lý do ROTATION_REASONS, quyền outbound.rotation_override)
  rotation_override_reason: zText(1, 200).optional(),
})
export async function consumeLot(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zConsumeLot>
    const qty = round3(body.qty)   // 22/12: tối đa 3 số lẻ — cùng luật cửa quét tem
    if (qty <= 0) return fail(res, 422, 'MES_QTY', QTY3_MSG)
    const b = await batchNvlFor(req, res, req.params.id)
    if (!b) return res
    const gateRes = await consumeGateFail(res, b)
    if (gateRes) return gateRes
    const { data: m } = await db.from('Material').select('base_unit, entry_unit, units_per_carton').eq('id', body.material_id).maybeSingle()
    if (!m) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy mã nguyên liệu')
    const intErr = qtyIntegerError(qty, m)
    if (intErr) return fail(res, 422, 'QTY_NOT_INTEGER', intErr)
    // LUÂN CHUYỂN — ĐỒNG BỘ cửa quét tem (17/11 "đồng bộ luôn phần không có tem"): lô đã chọn chấm như một tem — khoá xếp
    // của lô = sớm nhất trong các dòng không tem của lô; so với hàng nên lấy trước của CẢ mã (có tem lẫn không tem).
    const ctx = await mesPickContext(b.warehouse_id, body.material_id, b.id)
    const lot = lotOf(body.batch_lot)
    const inLot = (r: Ranked) => r.noTem && !r.qaHeld && dayOf(r.row.production_date) === body.production_date && lotOf(r.row.batch) === lot
    const mine = ctx.ranked.filter(inLot)
    const lotKey = mine.reduce<number | null>((k, r) => (r.key == null ? k : k == null ? r.key : Math.min(k, r.key)), null)
    const head = mine.find(r => r.key === lotKey) ?? mine[0]
    const rot = mesRotationVerdict(ctx, lotKey, head ? rotationDateOf(head.row, ctx.material, ctx.principle) : null, inLot)
    const gate = rotationGate(req, rot, body.rotation_override_reason)
    if (gate.error) return fail(res, 422, gate.error[0], gate.error[1])
    // HẾT HẠN: cửa ghi mes_consume_lot tự chặn lô quá HSD chưa có QA duyệt cho mẻ này
    const { data, error } = await db.rpc('mes_consume_lot', { p: {
      batch_id: b.id, material_id: body.material_id, production_date: body.production_date, batch_lot: body.batch_lot ?? null,
      qty, again: body.again === true, ...actor(req),
      rotation: { violation: rot.violation, principle: rot.principle, best_date: rot.best_date, override_reason: gate.override },
    } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// ── NVL HẾT HẠN (user chốt 17/11 "chặn và cho qua khi QA duyệt") — duyệt TỪNG TEM hoặc TỪNG LÔ không tem, cho TỪNG MẺ ──
//   POST /batches/:id/expiry-approvals         (consume)         người cấp gửi QA duyệt  → PENDING (đã REJECTED thì gửi lại)
//   POST /batches/:id/expiry-approvals/decide  (approve_expired) QA duyệt / từ chối, kèm căn cứ — chưa có yêu cầu vẫn duyệt thẳng được
// Cả hai đi hàm DB (mes_expiry_request / mes_expiry_decide): mẻ phải đang mở, đối tượng phải ở kho của mẻ và ĐANG hết hạn
// (cùng định nghĩa `expiry_calc < hôm nay` với cửa cấp).
const zExpirySubject = {
  entry_id: zText(1, 100).optional(), material_id: zText(1, 64).optional(),
  production_date: zDay.nullable().optional(), batch_lot: zText(1, 60).nullable().optional(),
}
export const zExpiryRequest = z.object({ ...zExpirySubject, note: zText(0, 500).optional() })
export const zExpiryDecide = z.object({ ...zExpirySubject, decision: z.enum(['APPROVED', 'REJECTED']), note: zText(1, 500) })
async function expiryCall(req: Request, res: Response, fn: 'mes_expiry_request' | 'mes_expiry_decide', extra: Record<string, unknown>) {
  try {
    const body = req.body as z.infer<typeof zExpiryRequest>
    if (!body.entry_id && !body.material_id) return fail(res, 422, 'MES_SUBJECT', 'Chọn tem hoặc lô cần duyệt')
    const b = await batchNvlFor(req, res, req.params.id)
    if (!b) return res
    const { data, error } = await db.rpc(fn, { p: {
      batch_id: b.id, entry_id: body.entry_id ?? null, material_id: body.entry_id ? null : (body.material_id ?? null),
      production_date: body.production_date ?? null, batch_lot: body.batch_lot ?? null, note: body.note ?? null, ...extra, ...actor(req),
    } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}
export const expiryRequest = (req: Request, res: Response) => expiryCall(req, res, 'mes_expiry_request', {})
export const expiryDecide = (req: Request, res: Response) =>
  expiryCall(req, res, 'mes_expiry_decide', { decision: (req.body as z.infer<typeof zExpiryDecide>).decision })

// POST /wms/production/consumption/:id/reverse — huỷ dòng rút ghi nhầm (hoàn tồn, giữ vết)
// qty_block (25/11): phần KHÔNG tái dùng được — hoàn về đúng lô nhưng thành hàng chặn (không cấp / xuất được), chờ điều chỉnh. Đơn vị gốc.
export const zReverse = z.object({ reason: zText(1, 500), qty_block: z.number().min(0).max(10_000_000).optional(), qty_semantics: z.literal('base').optional() })
export async function reverseConsumption(req: Request, res: Response) {
  try {
    const { data: c } = await db.from('batch_consumption').select('id, batch:production_batch!batch_consumption_batch_id_fkey(warehouse_id)').eq('id', req.params.id).maybeSingle()
    if (!c) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy dòng rút')
    if (!(await inScope(req, (c.batch as unknown as { warehouse_id: string } | null)?.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const body = req.body as z.infer<typeof zReverse>
    const { data, error } = await db.rpc('mes_consume_reverse', { p: { consumption_id: c.id, reason: body.reason,
      ...(body.qty_block ? { qty_block: round3(body.qty_block) } : {}), ...actor(req) } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// GET /wms/production/stock?warehouse_id=&material_id=&search= — tồn rút được ở kho chế biến: danh sách MÃ, hoặc các LÔ của một mã
export const zStockQuery = z.object({ warehouse_id: zText(1, 64), material_id: zText(1, 64).optional(), search: zText(0, 80).optional() })
export async function stock(req: Request, res: Response) {
  try {
    const q = req.query as unknown as z.infer<typeof zStockQuery>
    if (!(await inScope(req, q.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const { data, error } = await db.rpc('mes_stock', { p_wh: q.warehouse_id, p_material: q.material_id ?? undefined, p_search: q.search ?? undefined, p_limit: 50 })
    if (error) return fail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// ═══ BỒN ═══════════════════════════════════════════════════════════════════════════════════════

type LotView = { id: string; tank_id: string; batch_id: string; qty_in: number; qty_remaining: number; filled_at: string; expires_at: string | null;
  node_id: string | null; qa_status: string; material: { material_code: string; short_name: string | null } | null
  batch: { batch_code: string; batch_no: number | null; cycle: string | null; shift: string | null; qa_status: string; part: string; parent_batch_id: string | null; route_name: string | null; route_graph: unknown
    material: { material_code: string; short_name: string | null } | null } | null }

// GET /wms/production/tanks?warehouse_id= — bồn của kho + lô đang chứa (mỗi kho vài chục bồn — không phân trang)
export const zTankListQuery = z.object({ warehouse_id: zText(1, 64).optional(), include_inactive: z.enum(['0', '1']).optional() })
export async function listTanks(req: Request, res: Response) {
  try {
    const q = req.query as unknown as z.infer<typeof zTankListQuery>
    if (q.warehouse_id && !(await inScope(req, q.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    let tq = db.from('production_tank').select('*, warehouse:Warehouse!production_tank_warehouse_id_fkey(code, name)').order('warehouse_id').order('code').limit(1000)
    if (q.warehouse_id) tq = tq.in('warehouse_id', (await withChildren(q.warehouse_id)).slice(0, 301))   // kho + ≤300 kho phụ trực thuộc (withChildren đã limit 300)
    else { const s = await scopeWithChildren(req); if (s !== null) { if (!s.length) return ok(res, []); tq = tq.in('warehouse_id', s.slice(0, 300)) } }   // ≤300: phạm vi kho của MỘT người
    if (q.include_inactive !== '1') tq = tq.eq('is_active', true)
    const { data: tanks, error } = await tq
    if (error) return fail(res, error)
    const ids = (tanks ?? []).map(t => t.id)
    const lots: LotView[] = []
    // SƠ ĐỒ BỒN 2D (18/11 g): sổ đóng gói ĐANG MỞ rút từ bồn ⇒ ống ra của bồn chạy tới máy đóng gói (đọc song song với lô)
    type RunView = { id: string; tank_id: string | null; machine_code: string; material_code: string; start_at: string; shift: string | null }
    const runs: RunView[] = []
    await Promise.all([
      (async () => {
        for (let i = 0; i < ids.length; i += 300) {
          const { data, error: le } = await db.from('tank_lot')
            .select('id, tank_id, batch_id, qty_in, qty_remaining, filled_at, expires_at, node_id, qa_status, material:Material!tank_lot_material_id_fkey(material_code, short_name), batch:production_batch!tank_lot_batch_id_fkey(batch_code, batch_no, cycle, shift, qa_status, part, parent_batch_id, route_name, route_graph, material:Material!production_batch_material_id_fkey(material_code, short_name))')
            .in('tank_id', ids.slice(i, i + 300)).eq('status', 'ACTIVE').order('filled_at').limit(1000)
          if (le) throw le
          lots.push(...((data ?? []) as unknown as LotView[]))
        }
      })(),
      (async () => {
        for (let i = 0; i < ids.length; i += 300) {
          const { data, error: re } = await db.from('packing_runs').select('id, tank_id, machine_code, material_code, start_at, shift')
            .in('tank_id', ids.slice(i, i + 300)).eq('status', 'OPEN').order('start_at').limit(1000)
          if (re) throw re
          runs.push(...((data ?? []) as RunView[]))
        }
      })(),
    ])
    // mẻ đang mở ĐÃ ĐẶT bồn mà CHƯA nạp lần nào ⇒ phần "sắp vào" của bồn (sơ đồ bồn vẽ phần này; tạo mẻ trừ phần này khỏi chỗ trống).
    // 25/11 (B1 rà soát): MỘT hàm mes_tank_incoming (cùng luật mes_tank_room_check, chỉ mục một phần theo first_filled_at) — trước đây
    // lấy mẻ OPEN theo created_at TĂNG + limit 1000 ⇒ mẻ nạp rồi vẫn OPEN mãi nên sau ~1.000 mẻ sơ đồ mất mẻ MỚI
    type Incoming = { batch_id: string; tank_id: string; batch_code: string; cycle: string | null; batch_no: number | null
      planned_qty: number | null; shift: string | null; created_at: string; material_code: string | null; short_name: string | null }
    const planned: Incoming[] = []
    for (let i = 0; i < ids.length; i += 300) {
      const { data, error: pe } = await db.rpc('mes_tank_incoming', { p_tank_ids: ids.slice(i, i + 300) })
      if (pe) throw pe
      planned.push(...((data ?? []) as Incoming[]))
    }
    const pids = planned.map(x => x.batch_id)
    // 29/11: tên loại bồn in ngay trên thẻ bồn (danh mục vài dòng)
    const { data: ttypes, error: ttErr } = await db.from('production_tank_type').select('code, name').limit(200)
    if (ttErr) throw ttErr
    const typeName = new Map((ttypes ?? []).map(x => [x.code, x.name]))
    const waitIds = pids
    let steps: Record<string, { stage: string | null; step: string | null }> = {}
    if (waitIds.length) {
      const { data, error: se } = await db.rpc('mes_batch_steps', { p_ids: waitIds.slice(0, 2000) })
      if (se) return fail(res, se)
      steps = (data ?? {}) as typeof steps
    }
    // 1/12 SƠ ĐỒ THEO QUY TRÌNH: (a) thứ tự chặng của từng loại bồn (đọc các quy trình đang dùng — vài chục) ⇒ sơ đồ xếp hàng từ trên xuống;
    // (b) ĐƯỜNG ĐI của các mẻ còn dịch trong bồn (sổ bồn: Nạp + Chuyển tới) ⇒ đường nối giữa các bồn, tự mất khi mẻ rút hết.
    const { data: routeRows, error: rtErr } = await db.from('production_route').select('graph').eq('is_active', true).limit(500)
    if (rtErr) throw rtErr
    const typeRank = routeTypeRanks((routeRows ?? []).map(r => parseRouteGraph(r.graph)))
    const liveBatches = [...new Set(lots.map(l => l.batch_id))]
    // 16/12 (rà Gemini): mỗi mẻ vài dòng sổ bồn ⇒ một lô 300 mẻ vượt 1.000 dòng là PostgREST cắt âm thầm — nạp đủ trang
    const moves = await fetchAllByIdChunks(liveBatches, chunk => db.from('tank_movement').select('batch_id, tank_id, ref_tank_id, kind, qty, machine_code, off_route, created_at')
      .in('batch_id', chunk).order('created_at').order('id')) as TankMove[]
    const tankCode = new Map((tanks ?? []).map(t => [t.id, t.code]))
    const strange = [...new Set(moves.flatMap(m => [m.tank_id, m.ref_tank_id]).filter((x): x is string => !!x && !tankCode.has(x)))]
    for (let i = 0; i < strange.length; i += 300) {   // bồn ngoài danh sách đang xem (đã ngừng / kho khác) — chỉ lấy mã để in đường đi
      const { data, error: ce } = await db.from('production_tank').select('id, code').in('id', strange.slice(i, i + 300)).limit(300)
      if (ce) throw ce
      for (const x of data ?? []) tankCode.set(x.id, x.code)
    }
    const paths = batchTankPaths(moves.filter(m => m.kind === 'FILL' || m.kind === 'TRANSFER_IN'), id => (id ? tankCode.get(id) ?? null : null))
    // 2/12 ĐƯỜNG SẮP ĐI: bồn đã chọn trên mẻ cho các chặng sau (kế hoạch) — sơ đồ chỉ vẽ khi bấm một bồn, nét khác hẳn đường đã đi
    const stageTanks = new Map<string, string[]>()   // batch|node → bồn
    const picked = await fetchAllByIdChunks(liveBatches, chunk => db.from('production_batch_stage_tank').select('batch_id, node_id, tank_id')
      .in('batch_id', chunk).order('batch_id').order('node_id').order('sort_order').order('tank_id')) as { batch_id: string; node_id: string; tank_id: string }[]
    for (const r of picked) { const k = r.batch_id + '|' + r.node_id; const a = stageTanks.get(k); if (a) a.push(r.tank_id); else stageTanks.set(k, [r.tank_id]) }
    const now = Date.now()
    // 29/11 QUY TRÌNH BỒN: mỗi lô kèm CHẶNG đang đứng (tên ô của sơ đồ mẻ giữ lúc mở) + có phải chặng cuối không; mã hiển thị = mã HIỆU LỰC
    // của lô trong bồn (bồn hoà chung: lô Dịch mang mã BTP); QA đọc theo lô TRONG BỒN. Sơ đồ đầy đủ không trả về (nặng, không cần).
    const graphs = new Map<string, RouteGraph | null>()
    const graphOf = (l: LotView) => { if (!graphs.has(l.batch_id)) graphs.set(l.batch_id, parseRouteGraph(l.batch?.route_graph)); return graphs.get(l.batch_id) ?? null }
    const lotOut = (l: LotView) => {
      const g = graphOf(l)
      const { route_graph: _g, ...batch } = l.batch ?? ({} as NonNullable<LotView['batch']>)
      return { ...l, batch: l.batch ? { ...batch, qa_status: l.qa_status, material: l.material ?? l.batch.material } : null,
        step: routeNodeName(g, l.node_id), routed: !!g, final: g ? routeIsFinal(g, l.node_id) : true, path: paths.get(l.batch_id) ?? [],
        ahead: Number(l.qty_remaining) > 0 ? routeAhead(g, l.node_id, l.tank_id, n => stageTanks.get(l.batch_id + '|' + n) ?? []) : [] }
    }
    const out = (tanks ?? []).map(t => {
      const ls = lots.filter(l => l.tank_id === t.id).map(lotOut)
      const content = ls.reduce((s, l) => s + Number(l.qty_remaining), 0)
      // mẻ GIỮ CHỖ tới lần nạp đầu tiên (18/11 — bỏ "đóng mẻ": trước đây đóng mẻ mới nhả phần chưa nạp; cùng luật hàm mes_tank_room_check)
      const incoming = planned.filter(x => x.tank_id === t.id)
        .map(x => ({ batch_id: x.batch_id, batch_code: x.batch_code, cycle: x.cycle, batch_no: x.batch_no, material_code: x.material_code,
          material_name: x.short_name, qty: round3(Math.max(Number(x.planned_qty ?? 0), 0)), started: false,
          shift: x.shift, created_at: x.created_at, stage: steps[x.batch_id]?.stage ?? null, step: steps[x.batch_id]?.step ?? null }))
        .filter(x => x.qty > 0)
      const qa = ls.map(l => l.qa_status)
      return {
        ...t, content, lots: ls, incoming, tank_type_name: t.tank_type ? typeName.get(t.tank_type) ?? t.tank_type : null,
        stage_rank: t.tank_type && typeRank.has(t.tank_type) ? typeRank.get(t.tank_type) ?? null : null,
        steps: [...new Set(ls.map(l => l.step).filter((x): x is string => !!x))], can_draw: ls.every(l => l.final), reserved: round3(incoming.reduce((s, x) => s + x.qty, 0)),
        runs: runs.filter(r => r.tank_id === t.id).map(r => ({ id: r.id, machine_code: r.machine_code, material_code: r.material_code, start_at: r.start_at, shift: r.shift })),
        qa_state: !ls.length ? 'EMPTY' : qa.includes('REJECTED') ? 'REJECTED' : qa.some(x => x !== 'RELEASED') ? 'HOLD' : 'RELEASED',
        qa_pending: ls.some(l => l.qa_status !== 'RELEASED'),
        // 22/12: mẻ bị QA loại (dù loại ở bồn khác) ⇒ dịch ở bồn này chỉ được xả bỏ (mes_tank_take)
        batch_rejected: lots.some(l => l.tank_id === t.id && l.batch?.qa_status === 'REJECTED'),
        can_undo_transfer: transferUndoable(moves, t.id),
        expired: ls.some(l => !!l.expires_at && Date.parse(l.expires_at) < now),
        next_expiry: ls.map(l => l.expires_at).filter((x): x is string => !!x).sort()[0] ?? null,
      }
    })
    return ok(res, out)
  } catch (e) { return failAny(res, e) }
}

// GET /wms/production/tanks/:id/movements?page= — sổ bồn
export const zTankMovesQuery = z.object({ page: z.coerce.number().int().min(1).max(100000).optional() })
export async function tankMovements(req: Request, res: Response) {
  try {
    const t = await loadTank(req.params.id)
    if (!t) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy bồn')
    if (!(await inScope(req, t.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const page = Number((req.query as { page?: number }).page ?? 1), size = 200
    const { data, error, count } = await db.from('tank_movement')
      .select('id, kind, qty, packing_run_id, ref_tank_id, reason, warning, created_by_name, created_at, batch:production_batch!tank_movement_batch_id_fkey(batch_code)', { count: 'exact' })
      .eq('tank_id', t.id).order('created_at', { ascending: false }).range((page - 1) * size, page * size - 1)
    if (error) return fail(res, error)
    return ok(res, { rows: data ?? [], total: count ?? 0, page, pageSize: size })
  } catch (e) { return failAny(res, e) }
}

// PUT /wms/production/tank-layout — chỗ đặt bồn trên SƠ ĐỒ 2D (18/11 g, quyền manage_tank): [{ id, x, y }] theo điểm sơ đồ, tính trong khung
// kho chế biến của bồn; x = y = null ⇒ về tự xếp. Mọi bồn phải thuộc kho trong phạm vi người sửa. Ghi một lượt (RPC), realtime qua production_tank.
export const zTankLayout = z.object({
  items: z.array(z.object({
    id: zText(1, 64), x: z.number().int().min(0).max(100000).nullable(), y: z.number().int().min(0).max(100000).nullable(),
  }).refine(v => (v.x === null) === (v.y === null), 'x và y cùng có giá trị hoặc cùng để trống')).min(1).max(500),
})
export async function saveTankLayout(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zTankLayout>
    const ids = [...new Set(body.items.map(i => i.id))]
    if (ids.length !== body.items.length) return fail(res, 422, 'DUPLICATE', 'Một bồn chỉ có một chỗ đặt')
    const found: { id: string; warehouse_id: string }[] = []
    for (let i = 0; i < ids.length; i += 300) {
      const { data, error } = await db.from('production_tank').select('id, warehouse_id').in('id', ids.slice(i, i + 300))
      if (error) return fail(res, error)
      found.push(...(data ?? []))
    }
    if (found.length !== ids.length) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy bồn')
    const whs = [...new Set(found.map(t => t.warehouse_id))]
    for (const w of whs) if (!(await inScope(req, w))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const { data, error } = await db.rpc('mes_tank_layout_save', { p: { items: body.items, warehouse_ids: whs, actor_name: actor(req).actor_name } })
    if (error) return mesFail(res, error)
    return ok(res, { updated: Number(data ?? 0) })
  } catch (e) { return failAny(res, e) }
}

// POST /wms/production/tanks · PATCH /wms/production/tanks/:id — danh mục bồn (manage_tank)
export const zTankCreate = z.object({
  warehouse_id: zText(1, 64), code: zText(1, 20), name: zText(0, 100).optional(), capacity: z.number().positive().max(10_000_000),
  unit: z.literal('L').optional(), note: zText(0, 500).optional(), tank_type: zText(1, 20).nullable().optional(),   // 30/11: bồn nào cũng tính lít
})
export async function createTank(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zTankCreate>
    if (!(await inScope(req, body.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const whErr = await productionWhError(body.warehouse_id)
    if (whErr) return fail(res, 422, 'NOT_PRODUCTION_WAREHOUSE', whErr)
    const code = normalizeBatchCode(body.code)
    if (!/^[A-Z0-9][A-Z0-9_.-]{0,19}$/.test(code)) return fail(res, 422, 'TANK_CODE', 'Mã bồn chỉ gồm chữ, số và _ . - (tối đa 20 ký tự)')
    // 30/11 (user): loại bồn BẮT BUỘC khi khai bồn — bồn không loại thì không chặng nào của quy trình nhận
    if (!body.tank_type) return fail(res, 422, 'TANK_TYPE', 'Chọn loại bồn (Trộn, Đệm, Asep…) — bồn phải có loại để vào đúng chặng của quy trình')
    const typeErr = await tankTypeError(body.tank_type)
    if (typeErr) return fail(res, 422, 'TANK_TYPE', typeErr)
    const a = actor(req)
    const { data, error } = await db.from('production_tank').insert({
      id: randomUUID(), warehouse_id: body.warehouse_id, code, name: body.name || null, capacity: body.capacity, unit: 'L',
      note: body.note || null, tank_type: body.tank_type || null, is_active: true, created_by: a.actor_name, updated_by: a.actor_name, updated_at: nowIso(),
    }).select('*').single()
    if (error) return error.code === '23505' ? fail(res, 409, 'TANK_DUP', `Bồn ${code} đã có ở kho này`) : fail(res, error)
    return ok(res, data, 201)
  } catch (e) { return failAny(res, e) }
}
export const zTankUpdate = z.object({
  name: zText(0, 100).nullable().optional(), capacity: z.number().positive().max(10_000_000).optional(),
  unit: z.literal('L').optional(), is_active: z.boolean().optional(), note: zText(0, 500).nullable().optional(),
  tank_type: zText(1, 20).nullable().optional(),
})
export async function updateTank(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zTankUpdate>
    const t = await loadTank(req.params.id)
    if (!t) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy bồn')
    if (!(await inScope(req, t.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    // 25/11 (B8 rà soát): mes_tank_update khoá bồn rồi mới kiểm — bồn còn hàng HOẶC đã đặt cho mẻ chưa nạp thì không đổi đơn vị /
    // không ngừng dùng (trước đây đọc tồn bồn ngoài giao dịch và bỏ qua mẻ đã đặt ⇒ mẻ kẹt không nạp được)
    if (body.tank_type !== undefined) {
      if (!body.tank_type) return fail(res, 422, 'TANK_TYPE', 'Bồn phải có loại — chọn loại khác, không bỏ trống được')
      const typeErr = await tankTypeError(body.tank_type)
      if (typeErr) return fail(res, 422, 'TANK_TYPE', typeErr)
    }
    const p: Record<string, unknown> = { tank_id: t.id, actor_name: resolveActorName(req) }
    if (body.name !== undefined) p.name = body.name ?? null
    if (body.capacity !== undefined) p.capacity = body.capacity
    if (body.is_active !== undefined) p.is_active = body.is_active
    if (body.note !== undefined) p.note = body.note ?? null
    if (body.tank_type) p.tank_type = body.tank_type   // 16/12 (rà Gemini): cùng giao dịch — trước là câu UPDATE rời, đổi được cả loại của bồn đang chứa dịch
    const { data, error } = await db.rpc('mes_tank_update', { p: p as Json })
    if (error) {
      const m = MES_RE.exec(String(error.message ?? ''))
      if (m?.[1] === 'TANK_NOT_EMPTY') return fail(res, 409, 'TANK_NOT_EMPTY', m[2].trim())
      return mesFail(res, error)
    }
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// POST /wms/production/tanks/:id/fill — nạp BTP của mẻ vào bồn
export const zTankFill = z.object({ again: zAgain, batch_id: zText(1, 64), qty: z.number().positive().max(10_000_000) })
export async function fillTank(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zTankFill>
    const t = await loadTank(req.params.id)
    if (!t) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy bồn')
    if (!(await inScope(req, t.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const { data, error } = await db.rpc('mes_tank_fill', { p: { tank_id: t.id, batch_id: body.batch_id, qty: round3(body.qty), again: body.again === true, ...actor(req) } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// POST /wms/production/tanks/:id/adjust — khớp mức bồn với đồng hồ (bắt buộc lý do)
export const zTankAdjust = z.object({ level: z.number().min(0).max(10_000_000), reason: zText(1, 500) })
export async function adjustTank(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zTankAdjust>
    const t = await loadTank(req.params.id)
    if (!t) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy bồn')
    if (!(await inScope(req, t.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const { data, error } = await db.rpc('mes_tank_adjust', { p: { tank_id: t.id, level: round3(body.level), reason: body.reason, ...actor(req) } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// POST /wms/production/tanks/:id/transfer — chuyển sang bồn khác cùng kho
export const zTankTransfer = z.object({ again: zAgain, to_tank_id: zText(1, 64), qty: z.number().positive().max(10_000_000), reason: zText(0, 500).optional(),
  machine_code: zText(0, 20).optional(),   // máy trên đường chuyển (UHT) — bắt buộc khi mũi tên của quy trình có máy
  off_route: z.boolean().optional() })    // chuyển NGOÀI quy trình (sự cố) — quyền production.off_route + lý do
export async function transferTank(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zTankTransfer>
    const t = await loadTank(req.params.id)
    if (!t) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy bồn')
    if (!(await inScope(req, t.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    if (body.off_route && !hasPerm(req, 'production', 'off_route')) return fail(res, 403, 'FORBIDDEN', 'Cần quyền Chuyển ngoài quy trình')
    if (body.off_route && !body.reason?.trim()) return fail(res, 422, 'MES_REASON', 'Chuyển ngoài quy trình phải ghi lý do')
    const { data, error } = await db.rpc('mes_tank_transfer', { p: { from_tank_id: t.id, to_tank_id: body.to_tank_id, qty: round3(body.qty), reason: body.reason ?? null,
      machine_code: body.machine_code ?? null, off_route: body.off_route === true, again: body.again === true, ...actor(req) } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// GET /wms/production/tanks/:id/targets — bồn ĐÍCH của form Chuyển bồn: bồn cùng kho kèm "đúng chặng kế tiếp không" · tên chặng · máy trên đường
export async function tankTargets(req: Request, res: Response) {
  try {
    const t = await loadTank(req.params.id)
    if (!t) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy bồn')
    if (!(await inScope(req, t.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const { data, error } = await db.rpc('mes_tank_targets', { p_tank: t.id })
    if (error) return mesFail(res, error)
    // 1/12: mẻ đã khai bồn các chặng sau ⇒ form Chuyển chỉ đưa ra bồn ĐÃ CHỌN trên mẻ (hàm mes_tank_transfer chặn lại lần nữa)
    // 2/12: "đã chọn" tính theo CHẶNG KẾ của từng lô (trước: gộp bồn của MỌI chặng sau ⇒ bồn hoà chung cũng thành "đã chọn" khi dịch còn ở
    // bồn đệm, form có hai bồn để chọn và không tự điền được — user: "cái này được khai trước đó rồi, tại sao vẫn hỏi"). Cùng luật với mes_tank_transfer.
    const { data: srcLots, error: slErr } = await db.from('tank_lot').select('batch_id, node_id, batch:production_batch!tank_lot_batch_id_fkey(route_graph)')
      .eq('tank_id', t.id).eq('status', 'ACTIVE').gt('qty_remaining', 0).limit(200)
    if (slErr) return fail(res, slErr)
    const lots = (srcLots ?? []) as unknown as { batch_id: string; node_id: string | null; batch: { route_graph: unknown } | null }[]
    const bids = [...new Set(lots.map(l => l.batch_id))]
    const plan = new Map<string, Set<string>>()
    if (bids.length) {
      const { data: st, error: stErr } = await db.from('production_batch_stage_tank').select('batch_id, tank_id, node_id').in('batch_id', bids.slice(0, 200)).limit(2000)
      if (stErr) return fail(res, stErr)
      const rows = st ?? []
      for (const l of lots) {
        if (!rows.some(r => r.batch_id === l.batch_id)) continue   // mẻ chưa khai bồn chặng sau: không ràng
        const g = parseRouteGraph(l.batch?.route_graph)
        const next = new Set((g?.edges ?? []).filter(e => e.from === l.node_id).map(e => e.to))
        const ok = new Set(rows.filter(r => r.batch_id === l.batch_id && next.has(r.node_id)).map(r => r.tank_id))
        const a = plan.get(l.batch_id)
        if (a) { for (const id of [...a]) if (!ok.has(id)) a.delete(id) } else plan.set(l.batch_id, ok)
      }
    }
    const out = data as { source: Record<string, unknown>; targets: { id: string }[] }
    return ok(res, { source: { ...out.source, plan_enforced: plan.size > 0 },
      targets: (out.targets ?? []).map(x => ({ ...x, planned: plan.size > 0 && [...plan.values()].every(p => p.has(x.id)) })) })
  } catch (e) { return failAny(res, e) }
}

// POST /wms/production/batches/:id/unfill { reason } — HUỶ NẠP BỒN (1/12): huỷ ghi nhận nạp khi dịch còn nguyên (chưa chuyển / rút / QA bồn);
// mẻ quay về bước trước: sửa được bồn, sổ nguyên liệu mở lại, tem pallet phải quét lại. Luật ở hàm DB mes_batch_unfill.
export const zBatchUnfill = z.object({ reason: zText(3, 500) })
export async function unfillBatch(req: Request, res: Response) {
  try {
    const b = await batchFor(req, res, req.params.id)
    if (!b) return res
    const { data, error } = await db.rpc('mes_batch_unfill', { p: { batch_id: b.id, reason: (req.body as z.infer<typeof zBatchUnfill>).reason, ...actor(req) } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// POST /wms/production/tanks/:id/discard — xả bỏ (bắt buộc lý do)
export const zTankDiscard = z.object({ again: zAgain, qty: z.number().positive().max(10_000_000), reason: zText(1, 500) })
export async function discardTank(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zTankDiscard>
    const t = await loadTank(req.params.id)
    if (!t) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy bồn')
    if (!(await inScope(req, t.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const { data, error } = await db.rpc('mes_tank_take', { p: { tank_id: t.id, qty: round3(body.qty), kind: 'DISCARD', reason: body.reason, again: body.again === true, ...actor(req) } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// POST /wms/production/tanks/:id/transfer-undo { reason } — HUỶ LẦN CHUYỂN CUỐI vào bồn này (2/12 "quay lại một bước"): dịch về lại bồn nguồn.
// Chỉ khi sau lần chuyển chưa có thao tác bồn nào khác; chặng đích đã QA thì gỡ QA trước. Luật ở hàm DB mes_tank_transfer_undo.
/** seen_at = mốc của lần chuyển người dùng đang nhìn (C243): hai người cùng bấm huỷ thì người sau không gỡ nhầm lần chuyển trước đó */
export const zTankTransferUndo = z.object({ reason: zText(3, 500), seen_at: zText(0, 40).optional() })
export async function undoTransferTank(req: Request, res: Response) {
  try {
    const t = await loadTank(req.params.id)
    if (!t) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy bồn')
    if (!(await inScope(req, t.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const body = req.body as z.infer<typeof zTankTransferUndo>
    if (body.seen_at && Number.isNaN(Date.parse(body.seen_at))) return fail(res, 422, 'MES_TIME', 'Mốc lần chuyển không đúng định dạng')
    const { data, error } = await db.rpc('mes_tank_transfer_undo', { p: { tank_id: t.id, reason: body.reason, seen_at: body.seen_at ?? null, ...actor(req) } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// POST /wms/production/tanks/:id/draw { qty, finish?, machine_code?, reason? } — XÁC NHẬN RÓT ở mẻ / bồn (2/12, user: "người có quyền mẻ cũng
// xác nhận rót được"): khai lượng đã rót mà không cần trang Sổ đóng gói; finish = RÓT XONG ⇒ phần còn lại ghi xả bỏ, bồn về trống.
// CÙNG luật với cửa Sổ đóng gói (mes_close_run): cả hai rút qua mes_tank_take kind DRAW — chặng cuối, lô QA loại chặn, công tắc QA của kho.
export const zTankDraw = z.object({ again: zAgain, qty: z.number().min(0).max(10_000_000), finish: z.boolean().optional(),
  machine_code: zText(0, 20).optional(), reason: zText(0, 400).optional() })
export async function drawTank(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zTankDraw>
    const t = await loadTank(req.params.id)
    if (!t) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy bồn')
    if (!(await inScope(req, t.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    if (!(body.qty > 0) && !body.finish) return fail(res, 422, 'MES_QTY', 'Nhập lượng đã rót (lớn hơn 0), hoặc chọn Rót xong')
    const { data, error } = await db.rpc('mes_tank_draw', { p: { tank_id: t.id, qty: round3(body.qty), finish: body.finish === true, again: body.again === true,
      machine_code: body.machine_code ?? null, reason: body.reason ?? null, ...actor(req) } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// POST /wms/production/tanks/:id/qa — QA ĐẠT / KHÔNG ĐẠT / chờ ở BỒN (17/11): áp cho mọi mẻ đang có trong bồn — quyền qa_release
export const zTankQa = z.object({ qa_status: z.enum(['HOLD', 'RELEASED', 'REJECTED']), note: zText(0, 500).optional() })
export async function tankQa(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zTankQa>
    const t = await loadTank(req.params.id)
    if (!t) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy bồn')
    if (!(await inScope(req, t.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const { data, error } = await db.rpc('mes_tank_qa', { p: { tank_id: t.id, qa_status: body.qa_status, note: body.note ?? null, ...actor(req) } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// ─── TEM PALLET CỦA MẺ + ĐỔ BỒN (17/11) ────────────────────────────────────────────────────────────────────────
// POST /wms/production/batches/:id/labels { count } — QA in tem pallet i/n của mẻ. Cùng số pallet + tem còn hiệu lực = in lại;
// đổi số pallet = bộ tem MỚI (tem cũ quét sẽ bị từ chối). Quyền print_label.
export const zBatchLabels = z.object({ count: z.number().int().min(1).max(99) })
export async function batchLabels(req: Request, res: Response) {
  try {
    const b = await batchFor(req, res, req.params.id)
    if (!b) return res
    const { data, error } = await db.rpc('mes_batch_labels', { p: { batch_id: b.id, count: (req.body as z.infer<typeof zBatchLabels>).count, actor_name: actor(req).actor_name } })
    if (error) return mesFail(res, error)
    const r = data as { batch_code: string; count: number; ver: number; reprint: boolean }
    return ok(res, { ...r, labels: Array.from({ length: r.count }, (_, i) => ({ pallet_no: i + 1, qr: batchLabelQr(r.batch_code, i + 1, r.count, r.ver) })) })
  } catch (e) { return failAny(res, e) }
}

// "CHECK TRƯỚC KHI ĐỔ BỒN" CHỈ QUÉT (18/11 — user: "cái này chỉ quét, ko điền nhé"): bỏ khai chu kỳ · số mẻ · bồn đang đứng.
// Mẻ đến từ trang mẻ đang mở (batch_id), hoặc từ CHÍNH tem quét đầu tiên khi mở ở thẻ bồn (mã lô trong QR `MEB;<mã lô>;i;n;bản`);
// bồn đang đứng = thẻ bồn đã bấm ⇒ tem của mẻ thuộc bồn khác vẫn bị báo SAI BỒN ngay (mes_pour_scan).
// GET /wms/production/pour-status?batch_id= — tình trạng quét tem của một mẻ (form mở từ trang mẻ)
export const zPourStatusQuery = z.object({ batch_id: zText(1, 64) })
async function pourView(batchId: string, view: BatchView) {
  const [{ data: b }, { data: gate }] = await Promise.all([
    db.from('production_batch').select('id, batch_code, cycle, batch_no, planned_qty, liters_per_kg, label_count, label_ver, label_at, tank_id, status, part, material:Material!production_batch_material_id_fkey(material_code, short_name, base_unit), tank:production_tank!production_batch_tank_id_fkey(id, code, capacity, unit)')
      .eq('id', batchId).maybeSingle(),
    db.rpc('mes_batch_gate', { p_batch_id: batchId }),
  ])
  if (!b) return null
  const { data: bts } = await db.from('production_batch_tank').select('sort_order, tank:production_tank!production_batch_tank_tank_id_fkey(id, code, capacity, unit)').eq('batch_id', batchId).order('sort_order').limit(20)
  const tanks = ((bts ?? []) as unknown as { tank: { id: string; code: string; capacity: number; unit: string } | null }[]).flatMap(x => (x.tank ? [x.tank] : []))
  const [{ data: scans }, { data: mv }] = await Promise.all([
    db.from('batch_pour_scan').select('pallet_no, tank_id, scanned_by_name, created_at').eq('batch_id', b.id).eq('label_ver', b.label_ver).order('pallet_no').limit(100),
    db.from('tank_movement').select('qty').eq('batch_id', b.id).eq('kind', 'FILL').limit(500),
  ])
  return { batch: { ...b, tanks }, scans: scans ?? [], gate: gateView(gate, view), filled: round3((mv ?? []).reduce((s, x) => s + Number(x.qty), 0)) }
}
export async function pourStatus(req: Request, res: Response) {
  try {
    const q = req.query as unknown as z.infer<typeof zPourStatusQuery>
    const b = await batchFor(req, res, q.batch_id)
    if (!b) return res
    return ok(res, await pourView(b.id, b.view))
  } catch (e) { return failAny(res, e) }
}
// POST /wms/production/pour-scan { tank_id, code, batch_id? } — quét MỘT tem pallet của mẻ tại bồn; khớp mẻ + bồn + bản tem mới nhận.
// Không gửi batch_id (form mở ở thẻ bồn, chưa biết mẻ) ⇒ mẻ = mẻ ĐANG MỞ có mã lô in trong tem, cùng kho với bồn. Quyền pour.
export const zPourScan = z.object({ batch_id: zText(1, 64).optional(), tank_id: zText(1, 64), code: zText(1, 200) })
export async function pourScan(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zPourScan>
    const label = parseBatchLabel(body.code)
    if (!label) return fail(res, 422, 'NOT_BATCH_LABEL', 'Đây không phải tem pallet của mẻ — quét tem QA đã dán lên pallet của mẻ')
    let batchId = body.batch_id
    if (!batchId) {
      const t = await loadTank(body.tank_id)
      if (!t) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy bồn')
      if (!(await inScope(req, t.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
      // 1/12: mã lô lặp lại giữa các THÁNG SX ⇒ có thể hơn một mẻ đang mở cùng mã: lấy mẻ CHƯA nạp bồn trước, rồi tháng mới nhất
      const { data: hits } = await db.from('production_batch').select('id')
        .eq('warehouse_id', t.warehouse_id).eq('batch_code', label.batch_code).eq('status', 'OPEN')
        .order('first_filled_at', { ascending: true, nullsFirst: true }).order('prod_period', { ascending: false }).limit(1)
      const hit = hits?.[0]
      if (!hit) return fail(res, 404, 'MES_LABEL_NO_BATCH', `Không có mẻ đang mở mã lô ${label.batch_code} ở kho của bồn ${t.code} — tem cũ (mẻ đã đổi bồn / số mẻ) thì nhờ QA in lại tem`)
      batchId = hit.id
    }
    const b = await batchFor(req, res, batchId)
    if (!b) return res
    if (body.batch_id) {   // route hai id (B11 rà soát 25/11): bồn phải cùng kho với mẻ — không để thông báo lộ mã bồn kho khác
      const t = await loadTank(body.tank_id)
      if (!t || t.warehouse_id !== b.warehouse_id) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy bồn ở kho của mẻ')
    }
    const { error } = await db.rpc('mes_pour_scan', { p: { batch_id: b.id, tank_id: body.tank_id, label_code: label.batch_code, pallet_no: label.pallet_no,
      pallet_total: label.pallet_total, label_ver: label.label_ver, ...actor(req) } })
    if (error) return mesFail(res, error)
    return ok(res, { pallet_no: label.pallet_no, ...(await pourView(b.id, b.view)) })
  } catch (e) { return failAny(res, e) }
}

// ─── CÀI ĐẶT MES (14/11 tối — user: "setting nào liên quan thì chuyển sang Cài đặt MES") ─────────────────────────
// MỘT cửa đọc + MỘT cửa ghi cho ba phần:
//   • bảy ô VẬN HÀNH, hai tầng CHUNG → KHO CHẾ BIẾN (28/12 — user: "Chung trước, rồi mới tới kho… muốn theo từng kho thì filter mà setting"):
//     không gửi warehouse_id = bản Chung (SystemSetting mes_common, mục dùng chung của Sản xuất); có = kho đó, khai riêng TỪNG Ô, ô không khai đi theo
//     Chung. Cột trên Warehouse luôn là giá trị ĐANG ÁP (trigger mes_wh_inherit), nên mọi nơi khác đọc như cũ. Ghi đi qua hàm DB mes_settings_save.
//   • công tắc "rút bồn còn lô CHỜ QA" theo Loại kho của một kho (warehouse_type_configs.production_qa_gate). Lô QA LOẠI luôn chặn, không có công tắc.
//   • hạn lưu bồn (giờ) của mã bán thành phẩm (Material.tank_hold_hours) — dùng chung mọi kho.
const zGate = z.enum(PRODUCTION_QA_GATES)
const zMesSettings = z.object({
  production_qa_gate: zGate,
  mes_flow_gate: z.boolean(),   // 17/11: chưa duyệt đủ thì chưa cấp NVL · chưa đủ điều kiện thì chưa nạp bồn (mặc định tắt = như cũ)
  // 27/12: FULL công thức có số lượng (mặc định, như cũ) · QA_QTY công thức cho mã, QA nhập số khi lập mẻ · LIST chỉ danh sách mã (27/11)
  mes_norm_mode: z.enum(NORM_MODES),
  mes_closed_hide_hours: z.number().int().min(0).max(8760),   // phiếu mẻ đóng quá số giờ này ⇒ ẩn với người không có quyền view_closed
  mes_block_reverse_closed: z.boolean(),   // 25/11: chặn huỷ cấp NVL của ca đã chốt (NVL thường đã mất) — mặc định tắt = như cũ
  // 22/11 — mục tiêu của dashboard Báo cáo NVL (user: "mục tiêu để dạng config tự đặt"); null = mặc định 0,5 % / 95 % (bản Chung) · theo Chung (bản kho)
  mes_dev_target_pct: z.number().positive().max(50).nullable(),
  mes_pass_target_pct: z.number().positive().max(100).nullable(),
})
type MesSettings = z.infer<typeof zMesSettings>
type MesKey = keyof MesSettings
const MES_KEYS = Object.keys(zMesSettings.shape) as [MesKey, ...MesKey[]]
export const zSettingsQuery = z.object({ warehouse_id: zText(1, 64).optional() })
export const zSettingsPut = zMesSettings.partial().extend({
  warehouse_id: zText(1, 64).nullable().optional(),
  /** ô thôi khai riêng, trả về theo bản Chung (chỉ với kho) */
  inherit: z.array(z.enum(MES_KEYS)).max(MES_KEYS.length).optional(),
  types: z.array(z.object({ type_code: zText(1, 64), production_qa_gate: zGate.nullable() })).max(200).optional(),
  hold_hours: z.array(z.object({ material_id: zText(1, 64), tank_hold_hours: z.number().int().min(1).max(8760).nullable() })).max(300).optional(),
})
const pctOf = (v: unknown) => (v == null ? null : Number(v))
/** Bảy ô từ một dòng Warehouse hoặc từ bản Chung */
function mesSettingsOf(s: Partial<Record<MesKey, unknown>> | null): MesSettings {
  return {
    production_qa_gate: PRODUCTION_QA_GATES.find(g => g === s?.production_qa_gate) ?? 'WARN',
    mes_flow_gate: s?.mes_flow_gate === true,
    mes_norm_mode: normModeOf(s?.mes_norm_mode),
    mes_closed_hide_hours: hideHoursOf(s),
    mes_block_reverse_closed: s?.mes_block_reverse_closed === true,
    mes_dev_target_pct: pctOf(s?.mes_dev_target_pct),
    mes_pass_target_pct: pctOf(s?.mes_pass_target_pct),
  }
}

/** whId trống = bản Chung. Của kho: giá trị đang áp + `own` (ô khai riêng) + `common` (để màn in "Theo chung: X"). */
async function settingsOf(req: Request, whId: string | null) {
  const scope = scopeCategoriesOf(req)
  let mq = db.from('Material').select('id, material_code, short_name, category, base_unit, tank_hold_hours')
    .not('tank_hold_hours', 'is', null).order('material_code').limit(500)
  if (scope) mq = mq.or(`category.is.null,category.in.(${scope.map(c => `"${c.replace(/"/g, '')}"`).join(',')})`)
  const [common, wh, types, mats] = await Promise.all([
    db.rpc('mes_common_settings'),
    whId ? db.from('Warehouse').select(`id, mes_own_keys, ${MES_KEYS.join(', ')}` as 'id, mes_own_keys, production_qa_gate').eq('id', whId).maybeSingle() : null,
    whId ? db.from('warehouse_type_configs').select('type_code, production_qa_gate, sort_order').eq('warehouse_id', whId)
      .order('sort_order', { ascending: true, nullsFirst: false }).order('type_code').limit(200) : null,
    mq,
  ])
  const error = common.error ?? wh?.error ?? types?.error ?? mats.error
  if (error) throw error   // lỗi đọc không được biến thành giá trị mặc định — bấm Lưu là ghi đè cài đặt thật
  const shared = mesSettingsOf(common.data as Partial<Record<MesKey, unknown>>)
  return {
    warehouse_id: whId,
    ...(whId ? mesSettingsOf(wh?.data ?? null) : shared),
    own: whId ? wh?.data?.mes_own_keys ?? [] : [],
    common: whId ? shared : null,
    types: (types?.data ?? []).filter(t => categoryAllowed(req, t.type_code)).map(t => ({ type_code: t.type_code, production_qa_gate: t.production_qa_gate })),
    hold_hours: mats.data ?? [],
  }
}

export async function getSettings(req: Request, res: Response) {
  try {
    const { warehouse_id } = req.query as unknown as z.infer<typeof zSettingsQuery>
    if (warehouse_id) {
      if (!(await inScope(req, warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
      const whErr = await productionWhError(warehouse_id)
      if (whErr) return fail(res, 422, 'NOT_PRODUCTION_WAREHOUSE', whErr)
    }
    return ok(res, await settingsOf(req, warehouse_id ?? null))
  } catch (e) { return failAny(res, e) }
}

export async function putSettings(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zSettingsPut>
    const wh = body.warehouse_id ?? null
    const types = body.types ?? [], holds = body.hold_hours ?? []
    const set = Object.fromEntries(MES_KEYS.filter(k => body[k] !== undefined).map(k => [k, body[k]])) as Partial<MesSettings>
    const inherit = new Set<MesKey>(body.inherit ?? [])
    if (wh) {
      if (!(await inScope(req, wh))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
      const whErr = await productionWhError(wh)
      if (whErr) return fail(res, 422, 'NOT_PRODUCTION_WAREHOUSE', whErr)
      // hai mục tiêu bỏ trống ở kho = theo bản Chung
      for (const k of ['mes_dev_target_pct', 'mes_pass_target_pct'] as const) if (set[k] === null) { delete set[k]; inherit.add(k) }
      if (Object.keys(set).some(k => inherit.has(k as MesKey))) return fail(res, 422, 'INVALID_INPUT', 'Một ô không thể vừa khai riêng vừa theo chung')
    } else if (types.length || inherit.size) return fail(res, 422, 'INVALID_INPUT', 'Khai theo Loại kho hoặc trả về theo chung thì phải chọn kho')
    const now = new Date().toISOString()
    const who = req.user?.name || null
    // kiểm hết rồi mới ghi — không ghi dở một nửa
    // bản Chung và hạn lưu bồn là mục DÙNG CHUNG mọi kho chế biến; cùng một cửa lưu với bản của MỘT kho nên xét ở đây (28/12)
    if ((!wh || holds.length) && !(await canEditKitchenShared(req))) return fail(res, 403, 'SCOPE_LIMITED', SHARED_KITCHENS_MSG)
    if (types.some(t => !categoryAllowed(req, t.type_code))) return fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG)
    if (new Set(types.map(t => t.type_code)).size !== types.length) return fail(res, 422, 'DUPLICATE', 'Loại kho bị khai trùng')
    if (new Set(holds.map(h => h.material_id)).size !== holds.length) return fail(res, 422, 'DUPLICATE', 'Mã hàng bị khai trùng')
    if (holds.length) {
      const { data: mats } = await db.from('Material').select('id, material_code, category, base_unit, is_semi_finished').in('id', holds.map(h => h.material_id)).limit(300)   // ≤300: zod chặn
      if ((mats ?? []).length !== holds.length) return fail(res, 404, 'NOT_FOUND', 'Có mã hàng không còn trong danh mục')
      if ((mats ?? []).some(m => !categoryAllowed(req, m.category))) return fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG)
      // KHAI hạn lưu bồn chỉ cho mã BTP; GỠ hạn (null) thì mã nào cũng được — dọn được hạn cũ
      const setIds = new Set(holds.filter(h => h.tank_hold_hours != null).map(h => h.material_id))
      for (const m of mats ?? []) {
        const e = setIds.has(m.id) ? btpUseError(m) : null
        if (e) return fail(res, 422, e.code, e.message)
      }
    }
    if (wh && types.length) {
      const { data: cur } = await db.from('warehouse_type_configs').select('type_code').eq('warehouse_id', wh).limit(500)
      const known = new Set((cur ?? []).map(r => r.type_code))
      const miss = types.find(t => !known.has(t.type_code))
      if (miss) return fail(res, 422, 'UNKNOWN_TYPE', `Kho này chưa có Loại kho "${miss.type_code.slice(0, 30)}"`)
    }

    // số dòng = số Loại kho của MỘT kho / số mã đổi trong MỘT lần lưu (cấu hình, ≤ vài chục) — gom theo GIÁ TRỊ để ghi theo lô
    const byGate = new Map<string, string[]>()
    for (const t of types) { const k = t.production_qa_gate ?? ''; byGate.set(k, [...(byGate.get(k) ?? []), t.type_code]) }
    if (wh) for (const [k, codes] of byGate) for (let i = 0; i < codes.length; i += 300) {
      const chunk = codes.slice(i, i + 300)
      const { error } = await db.from('warehouse_type_configs').update({ production_qa_gate: k || null, updated_at: now, updated_by: who })
        .eq('warehouse_id', wh).in('type_code', chunk)
      if (error) return fail(res, error)
    }
    // 25/11 (F11 rà soát MES): warehouse_type_configs không phát tín hiệu realtime ⇒ đổi công tắc theo LOẠI KHO cũng đi qua hàm này (chạm dòng Kho), SAU khi đã
    // ghi Loại kho để máy khác tải lại là thấy số mới
    if (Object.keys(set).length || inherit.size || types.length) {
      const { error } = await db.rpc('mes_settings_save', { p_wh: wh, p_set: set, p_common: [...inherit], p_who: who })
      if (error) return mesFail(res, error)
    }
    const byHours = new Map<string, string[]>()
    for (const h of holds) { const k = h.tank_hold_hours == null ? '' : String(h.tank_hold_hours); byHours.set(k, [...(byHours.get(k) ?? []), h.material_id]) }
    for (const [k, ids] of byHours) for (let i = 0; i < ids.length; i += 300) {
      const chunk = ids.slice(i, i + 300)
      const { error } = await db.from('Material').update({ tank_hold_hours: k ? Number(k) : null, updated_at: now })
        .in('id', chunk)
      if (error) return fail(res, error)
    }
    if (wh) invalidatePutawayConfig(wh)
    return ok(res, await settingsOf(req, wh))
  } catch (e) { return failAny(res, e) }
}

// ─── BÁO CÁO SỬ DỤNG NGUYÊN VẬT LIỆU THEO CA (thay biểu mẫu giấy NB-QA-BM-CB.01 — 14/11 đêm) ───────────────────────
// Một báo cáo = một ca của một kho chế biến. Số tự tính từ các lần cấp nguyên liệu cho mẻ; người chỉ nhập TỒN CUỐI THỰC TẾ rồi chốt.
export const zShiftListQuery = z.object({ warehouse_id: zText(1, 64) })
export async function listShiftReports(req: Request, res: Response) {
  try {
    const { warehouse_id } = req.query as unknown as z.infer<typeof zShiftListQuery>
    if (!(await inScope(req, warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const { data, error } = await db.from('production_shift_report')
      .select('id, warehouse_id, report_date, shift, from_at, to_at, status, note, opened_by_name, closed_by_name, created_at')
      .eq('warehouse_id', warehouse_id).order('from_at', { ascending: false }).limit(120)
    if (error) return fail(res, error)
    return ok(res, data ?? [])
  } catch (e) { return failAny(res, e) }
}
export const zShiftOpen = z.object({ warehouse_id: zText(1, 64), report_date: zDay, shift: zText(1, 40) })
export async function openShiftReport(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zShiftOpen>
    if (!(await inScope(req, body.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const whErr = await productionWhError(body.warehouse_id)
    if (whErr) return fail(res, 422, 'NOT_PRODUCTION_WAREHOUSE', whErr)
    const { data, error } = await db.rpc('mes_shift_open', { p: { ...body, shift: body.shift.trim(), actor_name: actor(req).actor_name } })
    if (error) return mesFail(res, error)
    return ok(res, data, 201)
  } catch (e) { return failAny(res, e) }
}
async function shiftWh(id: string): Promise<string | null> {
  const { data } = await db.from('production_shift_report').select('warehouse_id').eq('id', id).maybeSingle()
  return data?.warehouse_id ?? null
}
/** 27/12: phần CHIA THEO MẺ của báo cáo ca (NVL × mẻ) là công thức đã nhân ra ⇒ chỉ người có quyền Xem công thức; người đếm tồn thấy tổng của ca. */
function shiftView(req: Request, data: unknown): unknown {
  if (canSeeRecipeQty(req) || !data || typeof data !== 'object') return data
  const d = data as { rows?: Record<string, unknown>[] }
  return { ...d, batches: [], rows: (d.rows ?? []).map(r => ({ ...r, by_batch: {} })), by_batch_hidden: true }
}
export async function getShiftReport(req: Request, res: Response) {
  try {
    const wh = await shiftWh(req.params.id)
    if (!wh) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy báo cáo ca')
    if (!(await inScope(req, wh))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const { data, error } = await db.rpc('mes_shift_report', { p_report_id: req.params.id })
    if (error) return mesFail(res, error)
    return ok(res, shiftView(req, data))
  } catch (e) { return failAny(res, e) }
}
// PUT /wms/production/shift-reports/:id — lưu số đếm tồn cuối thực tế (nháp) hoặc CHỐT ca (close = true ⇒ chụp mọi con số, không sửa lại được)
export const zShiftSave = z.object({
  items: z.array(z.object({ material_id: zText(1, 64), qty_actual: z.number().min(0).max(100_000_000).nullable() })).max(500),
  note: zText(0, 1000).nullable().optional(), close: z.boolean().optional(),
})
export async function saveShiftReport(req: Request, res: Response) {
  try {
    const wh = await shiftWh(req.params.id)
    if (!wh) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy báo cáo ca')
    if (!(await inScope(req, wh))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const body = req.body as z.infer<typeof zShiftSave>
    if (new Set(body.items.map(i => i.material_id)).size !== body.items.length) return fail(res, 422, 'DUPLICATE', 'Một nguyên liệu bị khai hai lần')
    const a = actor(req)
    const { error } = await db.rpc('mes_shift_save', { p: {
      report_id: req.params.id, items: body.items.map(i => ({ material_id: i.material_id, qty_actual: i.qty_actual == null ? null : round3(i.qty_actual) })),
      ...(body.note !== undefined ? { note: body.note } : {}), close: body.close === true, actor_id: a.actor_id, actor_name: a.actor_name,
    } })
    if (error) return mesFail(res, error)
    const { data } = await db.rpc('mes_shift_report', { p_report_id: req.params.id })
    return ok(res, shiftView(req, data))
  } catch (e) { return failAny(res, e) }
}

// ── HÀNG CHẶN · ĐIỀU CHỈNH TỒN THEO SỐ ĐẾM · SỔ CHÊNH LỆCH (25/11 "NVL đã mất" — user chốt; migration 20261125h) ─────────────────
// "Huỷ lô nào thì tồn lô đó hồi về, block đúng lô. Điều chỉnh thì làm đúng lô block." — xoá / bỏ chặn: quyền Điều chỉnh tồn (inventory.adjust).
// GET /wms/production/shift-reports/:id/adjust-plan — xem trước: mã đếm thiếu ⇒ lô chặn sẽ xoá (cũ trước, tối đa bằng phần thiếu)
export async function shiftAdjustPlan(req: Request, res: Response) {
  try {
    const wh = await shiftWh(req.params.id)
    if (!wh) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy báo cáo ca')
    if (!(await inScope(req, wh))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const { data, error } = await db.rpc('mes_shift_adjust_plan', { p_report_id: req.params.id })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}
// POST /wms/production/shift-reports/:id/adjust — xoá các lô chặn theo kế hoạch (chỉ ca đã chốt mới nhất, một lần)
export const zShiftAdjust = z.object({ material_ids: z.array(zText(1, 64)).min(1).max(500).optional() })
export async function shiftAdjust(req: Request, res: Response) {
  try {
    const wh = await shiftWh(req.params.id)
    if (!wh) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy báo cáo ca')
    if (!(await inScope(req, wh))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const body = req.body as z.infer<typeof zShiftAdjust>
    const { data, error } = await db.rpc('mes_shift_adjust', { p: { report_id: req.params.id, ...(body.material_ids ? { material_ids: body.material_ids } : {}), ...actor(req) } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}
// POST /wms/production/blocks/:id/write-off | release — xoá khỏi tồn sổ (điều chỉnh) / bỏ chặn (trả về dùng được) đúng lô chặn
export const zBlockAct = z.object({ qty: z.number().positive().max(10_000_000).optional(), note: zText(0, 500).optional(), qty_semantics: z.literal('base').optional() })
async function blockAct(req: Request, res: Response, kind: 'WRITE_OFF' | 'RELEASE') {
  try {
    const { data: k, error: kErr } = await db.from('inventory_block').select('id, warehouse_id').eq('id', req.params.id).maybeSingle()
    if (kErr) return fail(res, kErr)
    if (!k) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy dòng hàng chặn')
    if (!(await inScope(req, k.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const body = req.body as z.infer<typeof zBlockAct>
    const { data, error } = await db.rpc('mes_block_act', { p: { block_id: k.id, kind, ...(body.qty != null ? { qty: round3(body.qty) } : {}),
      note: body.note?.trim() || null, ...actor(req) } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}
export const writeOffBlock = (req: Request, res: Response) => blockAct(req, res, 'WRITE_OFF')
export const releaseBlock = (req: Request, res: Response) => blockAct(req, res, 'RELEASE')
// GET /wms/production/stock-variance?warehouse_id=&date_from=&date_to=&part=summary|events|blocks — sổ chênh lệch tồn để kiểm kê đối chiếu SAP
// (user 25/11: "phần mềm chạy riêng, kiểm kê thực tế đối chiếu SAP ⇒ cần show phần chênh lệch là gì"): mỗi mã — đang chặn chưa điều chỉnh ·
// xoá hàng chặn · điều chỉnh khác (tay / kiểm kê / nạp Excel) trong kỳ; từng tác động; hàng đang chặn. Chỉ kho chế biến (user chốt).
const zVarBase = { warehouse_id: zText(1, 64), date_from: zDay, date_to: zDay, part: z.enum(['summary', 'events', 'blocks']).optional(),
  material_id: zText(1, 64).optional(), page: z.coerce.number().int().min(1).max(100000).optional() }
export const zVarianceQuery = z.object({ ...zVarBase, page_size: z.coerce.number().int().min(1).max(1000).optional() })
export const zVarianceExportQuery = z.object({ ...zVarBase, page_size: z.coerce.number().int().min(1).max(2000).optional() })
const VAR_MAX_DAYS = 400
async function varianceCall(req: Request, res: Response) {
  try {
    const q = req.query as unknown as z.infer<typeof zVarianceExportQuery>
    if (!(await inScope(req, q.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const whErr = await productionWhError(q.warehouse_id)
    if (whErr) return fail(res, 422, 'NOT_PRODUCTION_WAREHOUSE', whErr)
    const d0 = Date.parse(`${q.date_from}T00:00:00Z`), d1 = Date.parse(`${q.date_to}T00:00:00Z`)
    const days = (d1 - d0) / 86_400_000
    if (!Number.isFinite(days) || days < 0 || days > VAR_MAX_DAYS)
      return fail(res, 400, 'DATE_RANGE', `Khoảng ngày không hợp lệ — Đến ngày phải sau Từ ngày, tối đa ${VAR_MAX_DAYS + 1} ngày`)
    const size = q.page_size ?? 200
    const { data, error } = await db.rpc('mes_stock_variance', { p: {
      warehouse_id: q.warehouse_id, date_from: q.date_from, date_to: q.date_to, part: q.part ?? 'summary', material_id: q.material_id ?? null,
      limit: size, offset: ((q.page ?? 1) - 1) * size,
    } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}
export const stockVariance = varianceCall
export const stockVarianceExport = varianceCall

// ── BÁO CÁO NVL THEO CHU KỲ (18/11 f — user: "theo chu kỳ, chu kỳ là lớn hơn ca, mẻ" · "cuối chu kỳ, nhưng tách ra ca, mẻ — từ đó ra được
// các chỉ số của nhân sự, số liệu"). Chu kỳ = (kho chế biến, production_batch.cycle); ca của mẻ = ca khai lúc mở mẻ. Mọi con số tính ở DB
// (mes_cycle_list / mes_cycle_report — chỉ đọc sổ gốc; sheet thô của file đọc mes_consumption_raw), màn hình xem realtime qua chính các sổ đó.
export const zCycleListQuery = z.object({ warehouse_id: zText(1, 64), search: zText(0, 20).optional() })
export async function listCycles(req: Request, res: Response) {
  try {
    const q = req.query as unknown as z.infer<typeof zCycleListQuery>
    if (!(await inScope(req, q.warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const search = q.search ? normalizeCycle(q.search) : ''
    const { data, error } = await db.rpc('mes_cycle_list', { p: { warehouse_id: q.warehouse_id, search: search || null } })
    if (error) return fail(res, error)
    return ok(res, data ?? [])
  } catch (e) { return failAny(res, e) }
}
// for=export (27/11): màn gọi lại ngay trước khi dựng file Excel ⇒ cần quyền export, ghi nhật ký "xuất dữ liệu định mức"
export const zCycleQuery = z.object({ warehouse_id: zText(1, 64), cycle: zText(1, 20), prod_period: zPeriod.optional(), for: z.enum(['export']).optional() })
/** kho trong phạm vi + chu kỳ đúng dạng (cùng luật ô Chu kỳ của form Mở mẻ) — trả null khi đã trả lỗi */
async function cycleArgs(req: Request, res: Response): Promise<{ wh: string; cycle: string; period: string | null } | null> {
  const q = req.query as unknown as z.infer<typeof zCycleQuery>
  if (!(await inScope(req, q.warehouse_id))) { fail(res, 403, 'FORBIDDEN', SCOPE_MSG); return null }
  const cycle = normalizeCycle(q.cycle)
  if (!CYCLE_RE.test(cycle)) { fail(res, 400, 'BAD_CYCLE', 'Chu kỳ chỉ gồm chữ và số, tối đa 6 ký tự'); return null }
  return { wh: q.warehouse_id, cycle, period: q.prod_period ?? null }
}
// GET /wms/production/cycles/report?warehouse_id=&cycle=&prod_period= — mẻ · NVL × mẻ (định mức ↔ thực cấp) · nhân sự của một chu kỳ TRONG MỘT THÁNG SX
// (1/12: chu kỳ lặp lại mỗi tháng; không gửi tháng ⇒ tháng mới nhất có chu kỳ đó)
export async function cycleReport(req: Request, res: Response) {
  try {
    const a = await cycleArgs(req, res)
    if (!a) return res
    const forExport = (req.query as { for?: string }).for === 'export'
    if (forExport && !hasPerm(req, 'production', 'export')) return fail(res, 403, 'FORBIDDEN', 'Xuất file cần quyền Xuất dữ liệu sản xuất')
    const { data, error } = await db.rpc('mes_cycle_report', { p_wh: a.wh, p_cycle: a.cycle, ...(a.period ? { p_period: a.period } : {}) })
    if (error) return fail(res, error)
    if (forExport) await logAdmin(req, { action: 'RECIPE_EXPORT', target_type: 'ProductionReport', target_id: a.wh, target_label: `Báo cáo NVL chu kỳ ${a.cycle}${a.period ? ` tháng ${periodLabel(a.period)}` : ''}` })
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}
// ── DASHBOARD BÁO CÁO NVL THEO THỜI GIAN (22/11 — user: "báo cáo chưa chuyên nghiệp, học hỏi MES hiện đại" · "1 ngày 36 mẻ, nhiều tháng, nhiều
// năm thì sao" · "từ dashboard click vào thì ra dữ liệu xem được"). Kỳ 1 ngày → 3 năm (tối đa 1.100 ngày), gom sẵn ở DB: mẻ đã nạp bồn đọc sổ
// tổng hợp production_batch_fact (dựng một lần lúc nạp), mẻ chưa nạp tính trực tiếp. MỘT lời gọi cho mọi khối của dashboard (mes_dashboard);
// bấm vào biểu đồ ⇒ mes_dashboard_detail (từng mẻ hoặc từng NVL lệch, tối đa 500 dòng kèm tổng). Migration 20261122.
const zDashBase = { warehouse_id: zText(1, 64), date_from: zDay, date_to: zDay }
// 23/11: kỳ THEO LỊCH quanh mốc (utils/mesDash.ts periodOf) — gom theo năm cho 3 năm; kỳ so (▲▼) do màn gửi = kỳ liền trước cùng kiểu
export const zDashQuery = z.object({ ...zDashBase, grain: z.enum(['batch', 'day', 'week', 'month', 'year']).optional(), prev_from: zDay.optional(), prev_to: zDay.optional() })
export const zDashDetailQuery = z.object({
  ...zDashBase, kind: z.enum(['batches', 'lines']), shift: zText(0, 40).optional(), btp_id: zText(0, 64).optional(), material_id: zText(0, 64).optional(),
  only: z.enum(['dev', 'fail', 'pass', 'filled', 'running', 'edited', 'exec', 'qa_rejected', 'rm_bad', 'over', 'under', 'extra']).optional(),
})
const DASH_MAX_DAYS = 1100
/** kho trong phạm vi + khoảng ngày hợp lệ (tối đa ~3 năm) — trả null khi đã trả lỗi */
async function dashArgs(req: Request, res: Response): Promise<z.infer<typeof zDashDetailQuery> | null> {
  const q = req.query as unknown as z.infer<typeof zDashDetailQuery>
  if (!(await inScope(req, q.warehouse_id))) { fail(res, 403, 'FORBIDDEN', SCOPE_MSG); return null }
  const days = (Date.parse(q.date_to) - Date.parse(q.date_from)) / 86_400_000
  if (!(days >= 0) || days > DASH_MAX_DAYS) { fail(res, 400, 'DATE_RANGE', 'Khoảng ngày không hợp lệ — Đến ngày phải sau Từ ngày, tối đa 3 năm'); return null }
  return q
}
// GET /wms/production/dashboard?warehouse_id=&date_from=&date_to=&grain=
export async function dashboard(req: Request, res: Response) {
  try {
    const q = await dashArgs(req, res)
    if (!q) return res
    const dq = req.query as unknown as z.infer<typeof zDashQuery>
    const grain = dq.grain ?? 'day'
    if ((dq.prev_from == null) !== (dq.prev_to == null)) return fail(res, 400, 'DATE_RANGE', 'Kỳ so cần đủ Từ ngày và Đến ngày')
    if (dq.prev_from && dq.prev_to) {
      const pd = (Date.parse(dq.prev_to) - Date.parse(dq.prev_from)) / 86_400_000
      if (!(pd >= 0) || pd > DASH_MAX_DAYS) return fail(res, 400, 'DATE_RANGE', 'Kỳ so không hợp lệ — tối đa 3 năm')
    }
    const { data, error } = await db.rpc('mes_dashboard', { p: { warehouse_id: q.warehouse_id, date_from: q.date_from, date_to: q.date_to, grain,
      ...(dq.prev_from && dq.prev_to ? { prev_from: dq.prev_from, prev_to: dq.prev_to } : {}) } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}
// GET /wms/production/dashboard/detail?…&kind=batches|lines&shift=&btp_id=&material_id=&only= — dữ liệu đứng sau một con số của dashboard
export async function dashboardDetail(req: Request, res: Response) {
  try {
    const q = await dashArgs(req, res)
    if (!q) return res
    const { data, error } = await db.rpc('mes_dashboard_detail', { p: {
      warehouse_id: q.warehouse_id, date_from: q.date_from, date_to: q.date_to, kind: q.kind,
      shift: q.shift || null, btp_id: q.btp_id || null, material_id: q.material_id || null, only: q.only ?? null,
    } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}
// ── DỮ LIỆU THÔ TIÊU HAO NVL (18/11 g — user: "tiêu hao NVL phải làm dạng raw data, có đầy đủ thông tin hết — để còn làm việc với ERP SAP").
// Mỗi dòng MỘT phát sinh như chứng từ kho của SAP: CẤP (+SL, lúc cấp) · HUỶ CẤP (−SL, lúc huỷ) — lọc theo ngày của chính phát sinh (giờ VN).
// MỘT hàm DB (mes_consumption_raw) cho màn "Dữ liệu thô", file xuất của nó và sheet thô của báo cáo chu kỳ ⇒ hai file cùng khuôn cột.
const zRawBase = {
  warehouse_id: zText(1, 64), date_from: zDay.optional(), date_to: zDay.optional(), cycle: zText(0, 20).optional(), prod_period: zPeriod.optional(), search: zText(0, 80).optional(),
  event: z.enum(['ISSUE', 'REVERSAL']).optional(), flag: z.enum(['rotation', 'expiry', 'reversed']).optional(), sort: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).max(100000).optional(),
}
export const zRawQuery = z.object({ ...zRawBase, page_size: z.coerce.number().int().min(1).max(1000).optional() })
export const zRawExportQuery = z.object({ ...zRawBase, part: z.enum(['events', 'req', 'fill']).optional(), page_size: z.coerce.number().int().min(1).max(2000).optional() })
const RAW_MAX_DAYS = 366
/** kho trong phạm vi · chu kỳ đúng dạng · khoảng ngày đủ hai đầu, tối đa 367 ngày (không chọn chu kỳ thì bắt buộc) — trả null khi đã trả lỗi */
async function rawArgs(req: Request, res: Response): Promise<Record<string, string | number | null> | null> {
  const q = req.query as unknown as z.infer<typeof zRawExportQuery>
  if (!(await inScope(req, q.warehouse_id))) { fail(res, 403, 'FORBIDDEN', SCOPE_MSG); return null }
  let cycle: string | null = null
  if (q.cycle) {
    cycle = normalizeCycle(q.cycle)
    if (!CYCLE_RE.test(cycle)) { fail(res, 400, 'BAD_CYCLE', 'Chu kỳ chỉ gồm chữ và số, tối đa 6 ký tự'); return null }
  }
  const from = q.date_from ?? null, to = q.date_to ?? null
  if (!!from !== !!to) { fail(res, 400, 'DATE_RANGE', 'Chọn đủ Từ ngày và Đến ngày'); return null }
  if (!cycle && !from) { fail(res, 400, 'DATE_RANGE', 'Chọn khoảng ngày (hoặc một chu kỳ)'); return null }
  if (from && to) {
    const d0 = Date.parse(`${from}T00:00:00Z`), d1 = Date.parse(`${to}T00:00:00Z`)
    if (!Number.isFinite(d0) || !Number.isFinite(d1)) { fail(res, 400, 'DATE_RANGE', 'Ngày không hợp lệ'); return null }
    const days = (d1 - d0) / 86_400_000
    if (days < 0 || days > RAW_MAX_DAYS) { fail(res, 400, 'DATE_RANGE', `Khoảng ngày không hợp lệ — Đến ngày phải sau Từ ngày, tối đa ${RAW_MAX_DAYS + 1} ngày`); return null }
  }
  return {
    warehouse_id: q.warehouse_id, date_from: from, date_to: to, cycle, prod_period: cycle ? q.prod_period ?? null : null, search: q.search?.trim() || null, event: q.event ?? null, flag: q.flag ?? null,
    sort: q.sort ?? 'desc', page: q.page ?? 1,
  }
}
// GET /wms/production/consumption-raw — màn "Dữ liệu thô": một trang phát sinh + tổng + dải số (quyền view)
export async function consumptionRaw(req: Request, res: Response) {
  try {
    const a = await rawArgs(req, res)
    if (!a) return res
    const size = (req.query as unknown as z.infer<typeof zRawQuery>).page_size ?? 200
    const { data, error } = await db.rpc('mes_consumption_raw', { p: { ...a, part: 'events', mode: 'page', page_size: size } })
    if (error) return mesFail(res, error)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}
// GET /wms/production/consumption-raw/export?part=events|req|fill — file xuất (và sheet thô của báo cáo chu kỳ): lật trang tới hết (quyền export)
export async function consumptionRawExport(req: Request, res: Response) {
  try {
    const a = await rawArgs(req, res)
    if (!a) return res
    const q = req.query as unknown as z.infer<typeof zRawExportQuery>
    // file thô đi theo thứ tự thời gian (cũ → mới) như sổ chứng từ, trừ khi gọi chỉ rõ
    const { data, error } = await db.rpc('mes_consumption_raw', { p: { ...a, sort: q.sort ?? 'asc', part: q.part ?? 'events', mode: 'rows', page_size: q.page_size ?? 2000 } })
    if (error) return mesFail(res, error)
    // phần "định mức – thực cấp" (27/11): ghi nhật ký xuất (một dòng / lần xuất — trang 1)
    if (q.part === 'req' && (q.page ?? 1) === 1) await logAdmin(req, { action: 'RECIPE_EXPORT', target_type: 'ProductionReport', target_id: q.warehouse_id,
      target_label: `Dữ liệu thô — định mức · thực cấp ${a.cycle ? `chu kỳ ${a.cycle}` : `${a.date_from} → ${a.date_to}`}` })
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// GET /wms/production/tanks-for-run?warehouse_id= — bồn chọn được cho trang sổ đóng gói ở kho này:
// bồn của chính kho + bồn của các KHO PHỤ trực thuộc (nhà máy đóng gói rút từ bồn ở kho chế biến của mình)
export const zTanksForRunQuery = z.object({ warehouse_id: zText(1, 64) })
export async function tanksForRun(req: Request, res: Response) {
  try {
    const { warehouse_id } = req.query as unknown as z.infer<typeof zTanksForRunQuery>
    if (!(await inScope(req, warehouse_id))) return fail(res, 403, 'FORBIDDEN', SCOPE_MSG)
    const { data: kids } = await db.from('Warehouse').select('id').eq('parent_warehouse_id', warehouse_id).limit(300)
    const whs = [warehouse_id, ...(kids ?? []).map(k => k.id)]
    const { data, error } = await db.from('production_tank').select('id, code, name, unit, capacity, tank_type, warehouse_id, warehouse:Warehouse!production_tank_warehouse_id_fkey(name)')
      .in('warehouse_id', whs).eq('is_active', true).order('code').limit(500)
    if (error) return fail(res, error)
    // 29/11 QUY TRÌNH BỒN: Sổ đóng gói chỉ thấy bồn ở CHẶNG CUỐI (bồn trộn / đệm / bồn Dịch không hiện)
    const bad = await tanksNotDrawable((data ?? []).map(t => ({ id: t.id, tank_type: t.tank_type })))
    return ok(res, (data ?? []).filter(t => !bad.has(t.id)))
  } catch (e) { return failAny(res, e) }
}

/** 29/11 QUY TRÌNH BỒN — bồn KHÔNG rút cho máy rót được: đang chứa lô của mẻ có quy trình mà chưa ở chặng cuối; hoặc bồn TRỐNG mang loại bồn
 *  không phải loại của chặng cuối nào (khi đã có quy trình). Bồn chưa khai loại / chưa có quy trình nào: như trước. Hàm rút (mes_tank_take) kiểm lại lúc ghi. */
async function tanksNotDrawable(tanks: { id: string; tank_type: string | null }[]): Promise<Set<string>> {
  const bad = new Set<string>()
  if (!tanks.length) return bad
  const ids = tanks.map(t => t.id)
  const lots: { tank_id: string; node_id: string | null; batch: { route_graph: unknown } | null }[] = []
  for (let i = 0; i < ids.length; i += 300) {
    const { data, error } = await db.from('tank_lot').select('tank_id, node_id, batch:production_batch!tank_lot_batch_id_fkey(route_graph)')
      .in('tank_id', ids.slice(i, i + 300)).eq('status', 'ACTIVE').gt('qty_remaining', 0).limit(1000)
    if (error) throw error
    lots.push(...((data ?? []) as unknown as typeof lots))
  }
  const { data: routes, error: rErr } = await db.from('production_route').select('graph').eq('is_active', true).limit(500)
  if (rErr) throw rErr
  const finalTypes = new Set<string>(), finalPinned = new Set<string>()
  for (const r of routes ?? []) {
    const g = parseRouteGraph(r.graph)
    for (const n of g?.nodes ?? []) if (n.kind === 'tank' && g && routeIsFinal(g, n.id)) { if (n.type) finalTypes.add(n.type); n.tank_ids.forEach(x => finalPinned.add(x)) }
  }
  const filled = new Set(lots.map(l => l.tank_id))
  for (const l of lots) { const g = parseRouteGraph(l.batch?.route_graph); if (g && !routeIsFinal(g, l.node_id)) bad.add(l.tank_id) }
  if ((routes ?? []).length) for (const t of tanks)
    if (!filled.has(t.id) && t.tank_type && !finalTypes.has(t.tank_type) && !finalPinned.has(t.id)) bad.add(t.id)
  // 1/12 (user đồng ý đề xuất): bồn TRỐNG cùng LOẠI với bồn chặng cuối (Asep 1 / Asep 2 so với Asep hoà chung) vẫn hiện ở ô chọn của Sổ đóng gói.
  // Mẻ đang mở đã chọn bồn cho từng chặng ⇒ bồn trống chỉ được chọn cho chặng CHƯA phải cuối (và không mẻ nào chọn nó cho chặng cuối) thì ẩn.
  const empty = tanks.filter(t => !filled.has(t.id) && !bad.has(t.id)).map(t => t.id)
  // Đếm trong DB (mes_tank_stage_use): mẻ nạp xong vẫn OPEN nên bảng này chỉ có dài thêm — kéo về đây là vượt 1.000 dòng, mất đúng bồn của mẻ mới.
  for (let i = 0; i < empty.length; i += 300) {
    const { data, error } = await db.rpc('mes_tank_stage_use', { p_ids: empty.slice(i, i + 300) })
    if (error) throw error
    for (const r of (data ?? []) as { tank_id: string; is_final: boolean; is_mid: boolean }[]) if (r.is_mid && !r.is_final) bad.add(r.tank_id)
  }
  return bad
}
async function tankTypeError(code: string | null | undefined): Promise<string | null> {
  if (!code) return null
  const { data, error } = await db.from('production_tank_type').select('code, is_active').eq('code', code).maybeSingle()
  if (error) throw error
  return !data ? 'Loại bồn không có trong danh mục' : !data.is_active ? 'Loại bồn đã ngừng dùng' : null
}

/** Bồn `tankId` có được gắn vào trang sổ của kho `runWh` không (cùng kho hoặc kho phụ trực thuộc). Trả lỗi hoặc null. */
export async function tankForRunError(tankId: string, runWh: string): Promise<string | null> {
  const t = await loadTank(tankId)
  if (!t) return 'Không tìm thấy bồn'
  if (!t.is_active) return `Bồn ${t.code} đang ngừng dùng`
  const { data: tt } = await db.from('production_tank').select('tank_type').eq('id', t.id).maybeSingle()
  if ((await tanksNotDrawable([{ id: t.id, tank_type: tt?.tank_type ?? null }])).has(t.id))
    return `Bồn ${t.code} không ở chặng cuối của quy trình bồn — máy rót chỉ rút từ bồn chặng cuối`
  if (t.warehouse_id === runWh) return null
  const { data: w } = await db.from('Warehouse').select('parent_warehouse_id').eq('id', t.warehouse_id).maybeSingle()
  return w?.parent_warehouse_id === runWh ? null : `Bồn ${t.code} không thuộc kho này hay kho chế biến trực thuộc`
}

// ═══ TRUY XUẤT SẢN XUẤT ═══════════════════════════════════════════════════════════════════════

// GET /wms/production/genealogy?kind=BATCH|FG_PALLET|RM_PALLET&value= — gia phả lô: NVL → mẻ → bồn → trang sổ → pallet TP
// Phạm vi: kho được giao + KHO PHỤ trực thuộc (người coi nhà máy truy được tới kho chế biến của nhà máy đó; chỉ ĐỌC).
export const zGenealogyQuery = z.object({ kind: z.enum(['BATCH', 'FG_PALLET', 'RM_PALLET']), value: zText(1, 200) })
export async function genealogy(req: Request, res: Response) {
  try {
    const q = req.query as unknown as z.infer<typeof zGenealogyQuery>
    const whIds = await scopeWithChildren(req)
    const { data, error } = await db.rpc('mes_genealogy', { p_kind: q.kind, p_value: normalizeQR(q.value), p_wh_ids: whIds ?? undefined, p_limit: 50 })
    if (error) return mesFail(res, error)
    // 27/12: số lượng nguyên liệu của mẻ theo CÙNG luật với phiếu mẻ (batchSecrecy). Quyền Truy xuất lô luôn thấy mã + lô để thu hồi.
    const recall = hasPerm(req, 'traceability', 'view')
    const batches = ((data as { batches?: { closed_at: string | null; materials?: { qty?: number | null }[] }[] } | null)?.batches ?? []).map(b => {
      const show = batchView(can(req), { closed_at: b.closed_at, hide_hours: 0 }) === 'full' ? 'full' : recall ? 'lots' : 'none'
      return { ...b, materials: genealogyMaterials(b.materials ?? [], show), nvl_view: show }
    })
    return ok(res, { batches })
  } catch (e) { return failAny(res, e) }
}

