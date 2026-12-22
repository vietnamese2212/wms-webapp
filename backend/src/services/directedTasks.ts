/**
 * DIRECTED WORK — SINH VÀ ĐÓNG VIỆC LẤY HÀNG (đợt 1c, user chốt 10/09/2026).
 *
 * ĐÂY LÀ ĐƯỜNG DUY NHẤT ghi `wms_tasks`. Ratchet `task_status_written_outside_service` (cổng tĩnh 09)
 * gác: controller nào tự `.from('wms_tasks').update(...)` là đỏ. Lý do: trạng thái việc bị đổi từ 6 chỗ
 * (Bắt đầu, quét, bỏ Bắt đầu, huỷ, hoàn thành, nút ✓ Xong) — mỗi chỗ một bản luật là đúng khuôn lỗi
 * "4 bản chép tay" của luật luân chuyển hồi 14/08.
 *
 * LUẬT KHÔNG ĐƯỢC CHÉP LẠI Ở ĐÂY:
 *   • thứ tự pallet  → `utils/rotation.ts` (rotationSortKey / isPickEligible / PICKABLE_STATUSES)
 *   • %Date          → `utils/shelfLife.ts` (computePctDate)
 *   • khoảng cách    → `utils/warehouseGrid.ts` (BFS trên lưới Sơ đồ kho)
 *   • cờ 2 tầng      → `utils/putaway.ts` (resolveWorkMode / resolveRotation)
 *
 * GIỮ CHỖ MỀM (user chốt qua 0.2-A của plan): pallet "đã có chủ" = đang là việc PENDING của chuyến
 * khác — KHÔNG đụng `cartons_reserved`. Cột đó là của NHẶT LẺ và `availableOf()` trừ nó ở MỌI cửa
 * quét, nên giữ chỗ cứng cho chuyến A sẽ làm chính thủ kho chuyến A quét pallet đó bị "đã xuất hết"
 * oan. Tranh chấp thật giải quyết lúc quét: việc của người thua → SKIPPED PALLET_TAKEN + sắp bù.
 */
import { locationTakesCategory } from '../utils/locationCategory'
import { randomUUID } from 'crypto'
import { supabase } from '../lib/supabase'
import { recordServerError, recordBackgroundFailure } from '../utils/response'
import { computeDaysLeft, computePctDate, type MaterialShelfInfo } from '../utils/shelfLife'
import {
  PICKABLE_STATUSES, isPickEligible, availableOf, rotationSortKey,
  type RotationEntry, type RotationPrinciple,
} from '../utils/rotation'
import { resolveRotation, resolveWorkMode, type WhTypeConfigRow } from '../utils/putaway'
import { qaHoldIds, qaNotHeldFilter } from './qaStatus'
import { logPalletMoves, type MovedPallet } from './palletMoveLog'
import { groupChildrenOf, logRideAlong, type RideAlongChild } from './palletMove'
import { looseProgress } from '../utils/looseProgress'
import { isMissingRpc } from '../utils/response'
import { qtyLabel, type MatUnits } from '../utils/qtyUnits'
import { utcMs } from '../utils/dates'

// `InventoryEntry.updated_by` là KHOÁ NGOẠI tới `Employee(id)` — ghi TÊN vào là 23503. Mọi cửa
// chuyển vị trí trong app đều gác bằng đúng khuôn này (Tồn kho · Slotting · phần dư khi quét).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
import { fetchAllRowsParallel, fetchAllByIdChunks } from '../utils/pagination'
import {
  buildBlockedMask, bfsFrom, distanceToCells, footprintCells, orderByNearest, naturalCompare,
  type GridFrame, type GridLoc, type GridCell,
} from '../utils/warehouseGrid'

const now = () => new Date().toISOString()

// TRẦN KHAI RÕ cho các câu `.in(...)`: mọi danh sách id ở service này đều CÓ BIÊN (một nhóm ô trên
// bảng xe nâng, các việc trên MỘT pallet, một chuyến) — khai ra để cổng tĩnh không phải đoán và để
// người đọc sau biết vì sao chỗ này không cần phân trang.
export const MAX_CONFIRM = 200              // ≤ 200 việc mỗi lần bấm "✓ Xong" (controller chặn)
const MAX_TASKS_PER_PALLET = 50             // một pallet không thể là việc của 50 chuyến
const CHUNK_IDS = 300                       // trần id trên URL của PostgREST
const REPLAN_LEASE_S = 60                   // ổ khoá xả hàng đợi sắp lại của một kho (= trần 60 s của Vercel)

// ─── Quy tắc date của DÒNG ĐƠN (user chốt vòng 4) ──────────────────────────────────────────────
// NULL = CHƯA CHỐT ⇒ dòng KHÔNG sinh việc. FEFO phải BẤM XÁC NHẬN, không phải mặc định ngầm —
// nếu không, người trong kho "tưởng mặc định rồi đi làm, sau mới update thì đã làm sai".
// SPLIT = MỘT dòng đơn nhưng nhiều mức date theo SỐ LƯỢNG (user 10/09: "đơn 280 thùng nhưng 250
// thùng date 60, 30 thùng date 90"). Dòng đơn đến từ SAP nên KHÔNG tách đôi được — phải chia ngay
// trên quy tắc. Các phần chia hàng THEO THỨ TỰ KHAI; phần nào không khai hết SL thì phần dư của
// dòng coi như CHƯA CHỐT (không sinh việc), đúng luật "chưa chốt thì không tự đi làm".
// MIN_DAYS = "còn tối thiểu N ngày" (11/09). Vì sao không dùng % cho mọi ca: FG02 hạn dùng chỉ
// 45–60 ngày nên "còn ≥ 35 ngày" ra 77,8 % trên mã hạn 45 và 58,3 % trên mã hạn 60 — KHÔNG con số
// phần trăm nào phục vụ được cả nhóm, và mức chung ≥ 60 % chỉ đòi 27 ngày trên mã hạn 45.
export type DateRuleKind = 'FEFO' | 'MIN_PCT' | 'MIN_DAYS' | 'EXACT' | 'SPLIT'
export type SimpleRuleKind = Exclude<DateRuleKind, 'SPLIT'>
export interface DateRulePart { qty_base: number; kind: SimpleRuleKind; value?: string | number | null }
export interface DateRule {
  kind: DateRuleKind
  value?: string | number | null
  parts?: DateRulePart[]                    // chỉ có nghĩa khi kind = 'SPLIT'
  set_by?: string | null; set_at?: string | null
  // AI ĐẶT quy tắc này (11/09) — nằm TRONG jsonb chứ không phải cột riêng để `keptItemRules` của
  // processVehicleGroups tự mang theo qua mỗi lần dữ liệu ngoài dội xuống. Thiếu khoá = MANUAL
  // (mọi dòng chốt trước 11/09 đều do người chốt). Luật gán: services/dateRulePolicy.ts
  source?: 'MANUAL' | 'CUSTOMER' | 'CHANNEL' | 'SYSTEM' | null
  // Cờ "cần xem" (không chặn, chỉ nhắc):
  //   NO_STOCK     — lúc máy áp, kho KHÔNG còn pallet nào đạt mức này
  //   BELOW_MASTER — %Date của VL06O quy ra ngày còn THẤP HƠN mức khách đã khai (VL06O vẫn thắng,
  //                  nhưng im lặng nhận là giao thiếu date mà không ai biết)
  review?: 'NO_STOCK' | 'BELOW_MASTER' | null
  // Vì sao HỆ THỐNG tự đặt (chỉ đi kèm source = 'SYSTEM'): mã không đo được date.
  reason?: 'NO_SHELF_LIFE' | null
}
export const MAX_RULE_PARTS = 10

const isSimpleKind = (k: unknown): k is SimpleRuleKind =>
  k === 'FEFO' || k === 'MIN_PCT' || k === 'MIN_DAYS' || k === 'EXACT'

/** Đọc quy tắc của một dòng đơn. `date_required` cũ > 0 = đã có người quyết % ⇒ coi như MIN_PCT. */
export function dateRuleOf(item: { date_rule?: unknown; date_required?: number | null }): DateRule | null {
  const r = item.date_rule as DateRule | null | undefined
  if (r && isSimpleKind(r.kind)) return r
  if (r && r.kind === 'SPLIT' && Array.isArray(r.parts) && r.parts.length) return r
  const pct = Number(item.date_required ?? 0)
  return pct > 0 ? { kind: 'MIN_PCT', value: pct } : null
}

const describeSimple = (k: SimpleRuleKind, v: unknown): string =>
  // "FEFO" KHÔNG quyết định thứ tự — thứ tự do nguyên tắc luân chuyển của kho quyết (rotation.ts).
  // Nó chỉ có nghĩa "không đòi mốc nào", nên nhãn phải nói đúng như vậy: kho đặt LIFO mà nhãn ghi
  // "hạn ngắn nhất trước" là nói dối người đọc.
  k === 'FEFO' ? 'không đòi mốc'
    : k === 'MIN_PCT' ? `≥ ${Number(v ?? 0)} %`
      : k === 'MIN_DAYS' ? `còn ≥ ${Number(v ?? 0)} ngày`
        : `đúng ${String(v ?? '')}`

export function describeDateRule(r: DateRule | null): string {
  if (!r) return 'chưa chốt'
  if (r.kind === 'SPLIT')
    return (r.parts ?? []).map(p => `${Number(p.qty_base)} × ${describeSimple(p.kind, p.value)}`).join(' · ')
  return describeSimple(r.kind as SimpleRuleKind, r.value)
}

/** Quy tắc → danh sách phần (SL, quy tắc con). Dòng thường = một phần ăn trọn nhu cầu. */
export function rulePartsOf(rule: DateRule, need: number): Array<{ qty: number; rule: DateRule }> {
  if (rule.kind !== 'SPLIT') return [{ qty: need, rule }]
  const out: Array<{ qty: number; rule: DateRule }> = []
  let budget = need
  for (const p of rule.parts ?? []) {
    if (budget <= 0) break
    const q = Math.min(budget, Math.max(0, Number(p.qty_base ?? 0)))
    if (q <= 0) continue
    out.push({ qty: q, rule: { kind: p.kind, value: p.value ?? null } })
    budget -= q
  }
  return out
}

// ─── Kiểu nội bộ ───────────────────────────────────────────────────────────────────────────────
type Cand = RotationEntry & {
  id: string; pallet_code: string; material_id: string | null
  location_id: string | null
  production_date?: string | null
  batch?: string | null
}
type LocRow = {
  id: string; location_code: string; kind: string; is_rack: boolean | null; level_no: number | null
  grid_x: number | null; grid_y: number | null; grid_w: number | null; grid_h: number | null
  max_pallets: number | null; is_pick_face: boolean | null; serve_categories: string[] | null; categories: string[] | null
}
export interface PlanResult {
  created: number; cancelled: number; unset_items: number; warning: string | null
  pins?: string[]      // CHỈ khi chạy thử (dryRun): bộ `${entry_id}:${qty_base}` mà kế hoạch SẼ ghim — để so với việc đang treo
}
/** Tuỳ chọn lập kế hoạch — mặc định = hành vi cũ. */
export interface PlanOpts {
  dryRun?: boolean                // KHÔNG ghi gì (không huỷ, không chèn, không sắp lại seq); trả `pins`
  ignoreTaskIds?: Set<string>     // coi các việc treo này như KHÔNG TỒN TẠI (nhu cầu tính lại, pallet của chúng tự do)
}

const EMPTY: PlanResult = { created: 0, cancelled: 0, unset_items: 0, warning: null }

// ─── Sổ sự kiện ────────────────────────────────────────────────────────────────────────────────
async function logEvents(rows: { task_id: string; event: string; actor: string | null; note?: string | null }[]) {
  if (!rows.length) return
  const t = now()
  await supabase.from('wms_task_events').insert(
    rows.map(r => ({ id: randomUUID(), task_id: r.task_id, event: r.event, actor: r.actor ?? null, at: t, note: r.note ?? null })),
  )
}

/**
 * LẬP KẾ HOẠCH LẤY HÀNG cho một chuyến. Gọi lại được (idempotent): việc còn treo được TÍNH VÀO
 * nhu cầu nên chạy lần hai không đẻ thêm; chỉ bù đúng phần còn thiếu.
 * KHÔNG BAO GIỜ ném ra ngoài — Bắt đầu chuyến không được hỏng vì lập kế hoạch hỏng.
 */
export async function planGdoTasks(gdoId: string, actor: string | null, opts: PlanOpts = {}): Promise<PlanResult> {
  try {
    return await planInner(gdoId, actor, opts)
  } catch (e) {
    // Lập kế hoạch là bước NẶNG (quét tồn + BFS bản vẽ) nên chạm trần câu lệnh lúc DB bận là chuyện
    // quá tải, không phải hỏng — ghi 503 để khỏi dựng cờ đỏ oan (15/09).
    recordBackgroundFailure(String((e as Error)?.message ?? e), 'PLAN_FAILED', `directedTasks.planGdoTasks/${gdoId}`, e)
    return { ...EMPTY, warning: 'Không lập được kế hoạch lấy hàng cho chuyến này — chuyến vẫn xuất bình thường như chế độ Thủ công.' }
  }
}

/**
 * "SẮP LẠI KẾ HOẠCH" bấm tay = BỎ việc CHƯA AI ĐỤNG rồi sinh lại (user chốt 14/09).
 * Vì sao không gọi thẳng `planGdoTasks`: hàm đó idempotent — việc treo TÍNH VÀO nhu cầu nên gọi
 * lại ra "0 việc mới" và ghim CŨ vẫn đứng nguyên. Đo thật 14/09: 16/18 việc treo ở Ba Vì lập từ
 * 12/09 với bộ lọc QA lỗi (dấu OK bị coi là giữ) nên trỏ pallet date 80 % trong khi date ngắn hơn
 * còn đầy; vá lọc tối 13/09 xong bấm "Sắp lại" vẫn y nguyên — nút "làm lại" mà không làm lại gì.
 * Cùng khuôn với `resetUntouchedTasksOfItems` (đổi %Date). GIỮ việc đã hạ / đã đưa ra (công người
 * ta bỏ ra thật) và việc ĐANG có người cầm trong hạn `CLAIM_TTL_MS` (xe nâng đang trên đường tới).
 */
export async function replanGdoTasks(gdoId: string, actor: string | null, reason = 'REPLANNED'): Promise<PlanResult> {
  const ids = (await untouchedTasksOf(gdoId)).map(t => t.id)
  const reset = await cancelTasks(ids, actor, reason, 'UNTOUCHED_UNCLAIMED')
  const r = await planGdoTasks(gdoId, actor)
  return { ...r, cancelled: r.cancelled + reset }
}

/** Việc treo CHƯA AI ĐỤNG của chuyến: chưa hạ, chưa đưa ra, không ai đang cầm trong hạn `CLAIM_TTL_MS`. */
async function untouchedTasksOf(gdoId: string): Promise<Array<{ id: string; entry_id: string | null; qty_base: number }>> {
  const { data } = await supabase.from('wms_tasks')
    .select('id, entry_id, qty_base, claimed_by, claimed_at').eq('gdo_id', gdoId).eq('status', 'PENDING')
    .is('lowered_at', null).is('moved_at', null)
  const stale = Date.now() - CLAIM_TTL_MS
  return ((data ?? []) as Array<{ id: string; entry_id: string | null; qty_base: number; claimed_by: string | null; claimed_at: string | null }>)
    .filter(t => !t.claimed_by || !t.claimed_at || utcMs(t.claimed_at) < stale)
}

/**
 * XẢ HÀNG ĐỢI SẮP LẠI THEO TỒN (user chốt 14/09: "tại thời điểm hạ họ check được tồn mới nhất… chỉ đặt
 * việc lúc Bắt đầu là bước lùi"). Trigger `trg_wms_replan_enqueue` (migration 20260914e) ghi (kho, mã)
 * vào `wms_replan_queue` mỗi khi tồn của mã đang có việc treo chưa ai đụng thay đổi. Gọi ở đầu mỗi lần
 * tải bảng Việc cần làm / Hộp việc của kho đó ⇒ xe nâng mở bảng lúc sắp đi lấy là thấy đúng tồn hiện tại.
 *
 * Chỉ SẮP LẠI KHI KẾT QUẢ KHÁC: chạy thử kế hoạch (coi việc chưa ai đụng như không có) rồi so bộ pallet;
 * trùng thì không đụng gì — nếu không, mỗi lần chuyến CHÍNH NÓ quét một pallet cũng đổi id mọi việc còn
 * lại (sổ sự kiện đầy rác, màn nháy). Việc đã hạ / đã đưa ra / đang có người cầm không bao giờ bị đụng.
 * Hai người cùng tải bảng: câu DELETE … RETURNING là lượt "nhận" — người xoá được dòng mới làm.
 */
export async function drainReplanQueue(whId: string, actor = 'hệ thống — tồn đổi'): Promise<{ replanned: number; checked: number }> {
  // ST-34 (15/12): THUÊ KHO trước khi lấy hàng đợi — hai người mở bảng cùng lúc từng cùng sắp lại MỘT chuyến song song.
  // Lượt khác đang giữ ⇒ hàng đợi để nguyên cho lượt đó (không xoá hộ). Lượt chết giữa chừng ⇒ hết hạn tự nhả.
  const token = randomUUID()
  const { data: taken, error: takeErr } = await supabase.rpc('wms_replan_take', { p_wh: whId, p_token: token, p_lease_s: REPLAN_LEASE_S })
  if (takeErr) {
    // Chưa áp migration 20261215f (cửa sổ triển khai) ⇒ chạy như cũ, không khoá
    if (!isMissingRpc(takeErr)) throw takeErr
  } else if (taken !== true) return { replanned: 0, checked: 0 }
  let mats: string[] = []
  try {
    return await drainInner(whId, actor, m => { mats = m })
  } catch (e) {
    // Trả các mã đã lấy khỏi hàng đợi về chỗ cũ — bản cũ để chúng mất hẳn, việc treo cứ trỏ pallet cũ tới lần tồn đổi sau.
    // Sắp lại chỉ ghi khi kết quả KHÁC nên làm lại mã đã xong là vô hại.
    if (mats.length) await supabase.from('wms_replan_queue')
      .upsert(mats.map(m => ({ warehouse_id: whId, material_id: m, queued_at: now() })), { onConflict: 'warehouse_id,material_id', ignoreDuplicates: true })
    throw e
  } finally {
    if (!takeErr) await supabase.rpc('wms_replan_release', { p_wh: whId, p_token: token })
  }
}

async function drainInner(whId: string, actor: string, onClaimed: (mats: string[]) => void): Promise<{ replanned: number; checked: number }> {
  const { data: claimed, error: claimErr } = await supabase.from('wms_replan_queue')
    .delete().eq('warehouse_id', whId).select('material_id')
  if (claimErr) throw claimErr
  const mats = [...new Set(((claimed ?? []) as { material_id: string }[]).map(r => r.material_id))]
  onClaimed(mats)
  if (!mats.length) return { replanned: 0, checked: 0 }
  // Chuyến bị ảnh hưởng = có việc treo chưa ai đụng của các mã vừa đổi tồn (mats có biên: số mã đổi tồn
  // từ lần tải trước — thường 1–3; chunk 300 cho chắc)
  const gdos = new Set<string>()
  for (let i = 0; i < mats.length; i += CHUNK_IDS) {
    const { data } = await supabase.from('wms_tasks').select('gdo_id')
      .eq('warehouse_id', whId).eq('status', 'PENDING').is('lowered_at', null).is('moved_at', null)
      .in('material_id', mats.slice(i, i + CHUNK_IDS))
    for (const r of (data ?? []) as { gdo_id: string }[]) gdos.add(r.gdo_id)
  }
  let replanned = 0
  for (const gdoId of gdos) {
    const untouched = await untouchedTasksOf(gdoId)
    if (!untouched.length) continue
    const trial = await planGdoTasks(gdoId, actor, { dryRun: true, ignoreTaskIds: new Set(untouched.map(t => t.id)) })
    const cur = untouched.map(t => `${t.entry_id}:${t.qty_base}`).sort().join('|')
    const next = (trial.pins ?? []).slice().sort().join('|')
    if (cur === next) continue
    await replanGdoTasks(gdoId, actor, 'STOCK_CHANGED')
    replanned++
  }
  return { replanned, checked: gdos.size }
}

async function planInner(gdoId: string, actor: string | null, opts: PlanOpts = {}): Promise<PlanResult> {
  const { data: gdoRow } = await supabase.from('GroupDeliveryOrder')
    .select('id, warehouse_id, status, started_at, delivery_date, dock_location_id, warehouse:Warehouse(id,inventory_mode,work_mode,lower_from_level,rotation_principle,rotation_required)')
    .eq('id', gdoId).maybeSingle()
  if (!gdoRow) return EMPTY
  const gdo = gdoRow as unknown as {
    id: string; warehouse_id: string | null; status: string; started_at: string | null
    delivery_date: string | null; dock_location_id: string | null
    warehouse: Record<string, unknown> | null
  }
  const whId = gdo.warehouse_id
  if (!whId) return EMPTY
  // Chuyến chưa chạy / đã kết thúc: không có việc gì để lập (huỷ việc treo là đường riêng)
  if (!gdo.started_at || !['IN_PROGRESS', 'PAUSED'].includes(gdo.status)) return EMPTY

  const { data: typeCfgs } = await supabase.from('warehouse_type_configs')
    .select('type_code, work_mode, lower_from_level, rotation_principle, rotation_required')
    .eq('warehouse_id', whId)
  const typeRows = (typeCfgs ?? []) as WhTypeConfigRow[]

  // ── Dòng hàng còn phải lấy ───────────────────────────────────────────────────────────────────
  const dos = await fetchAllRowsParallel(() => supabase.from('OutboundDelivery').select('id').eq('gdo_id', gdoId).order('id'))
  const doIds = (dos ?? []).map((d: { id: string }) => d.id)
  if (!doIds.length) return EMPTY
  const items = await fetchAllByIdChunks(doIds, chunk => supabase.from('OutboundItem')
    .select('id, material_id, material_code_raw, cartons_ordered, cartons_scanned, loose_picking, date_required, date_rule, pinned_pallets, batch_required, material:Material!material_id(category, short_name, shelf_life_days, supplier_shelf_life_overrides, no_qr_tracking, units_per_carton, entry_unit, base_unit)')
    .in('do_id', chunk).order('id')) as unknown as Array<{
      id: string; material_id: string | null; material_code_raw: string | null
      cartons_ordered: number | null; cartons_scanned: number | null; loose_picking: number | null
      date_required: number | null; date_rule: unknown; pinned_pallets: string[] | null; batch_required: string | null
      material: (MaterialShelfInfo & MatUnits & { category?: string | null; short_name?: string | null; no_qr_tracking?: boolean | null }) | null
    }>

  // Phần đã quét ở chế độ NHẶT LẺ của từng dòng có hàng lẻ — để tính phần lẻ còn phải lấy bằng CÙNG công thức cửa quét (ST-31)
  const looseIds = items.filter(it => Number(it.loose_picking ?? 0) > 0).map(it => it.id)
  const looseScannedOf = new Map<string, number>()
  if (looseIds.length) {
    const ls = await fetchAllByIdChunks(looseIds, c => supabase.from('OutboundScanEntry')
      .select('item_id, cartons_scanned').in('item_id', c).eq('is_loose_picking', true).order('id')) as { item_id: string; cartons_scanned: number | null }[]
    for (const s of ls) looseScannedOf.set(s.item_id, (looseScannedOf.get(s.item_id) ?? 0) + Number(s.cartons_scanned ?? 0))
  }

  // Việc còn treo của CHÍNH chuyến này = phần đã lập trước đó (tính vào nhu cầu ⇒ idempotent)
  const { data: mineRaw } = await supabase.from('wms_tasks')
    .select('id, item_id, entry_id, qty_base, seq').eq('gdo_id', gdoId).eq('status', 'PENDING')
  // `ignoreTaskIds` (chạy thử của hàng đợi sắp lại): coi các việc đó như chưa có — nhu cầu tính lại, pallet tự do
  const mine = ((mineRaw ?? []) as { id: string; item_id: string; entry_id: string | null; qty_base: number; seq: number }[])
    .filter(t => !opts.ignoreTaskIds?.has(t.id))
  const openByItem = new Map<string, { qty: number; rows: typeof mine }>()
  for (const t of mine) {
    const cur = openByItem.get(t.item_id) ?? { qty: 0, rows: [] as typeof mine }
    cur.qty += Number(t.qty_base); cur.rows.push(t)
    openByItem.set(t.item_id, cur)
  }

  // Nhu cầu từng dòng + phân loại theo cờ 2 tầng
  type Need = { item: (typeof items)[number]; rule: DateRule; qty: number; loose: number; lowerFrom: number }
  const needs: Need[] = []
  let unset = 0
  const cancelIds: string[] = []
  for (const it of items) {
    const cfg = resolveWorkMode(gdo.warehouse, typeRows, it.material?.category ?? null)
    const ordered = Number(it.cartons_ordered ?? 0), scanned = Number(it.cartons_scanned ?? 0)
    const open = openByItem.get(it.id)
    const remain = Math.max(0, ordered - scanned)
    if (cfg.mode !== 'GUIDED') {
      // Loại kho này chạy Thủ công: việc cũ (nếu có, do đổi cờ giữa chừng) phải dọn, không để rác
      for (const r of open?.rows ?? []) cancelIds.push(r.id)
      continue
    }
    // Đơn bị hạ SL (SAP dội xuống / sửa tay) ⇒ huỷ việc ĐUÔI cho khớp nhu cầu mới
    if ((open?.qty ?? 0) > remain) {
      let over = (open?.qty ?? 0) - remain
      for (const r of [...(open?.rows ?? [])].sort((a, b) => b.seq - a.seq)) {
        if (over <= 0) break
        cancelIds.push(r.id); over -= Number(r.qty_base)
      }
    }
    if (it.material?.no_qr_tracking) continue          // mã không theo tem: không có pallet để chỉ đường
    const rule = dateRuleOf(it)
    const need = remain - (open?.qty ?? 0)
    if (need <= 0) continue
    if (!rule) { unset++; continue }                   // CHƯA CHỐT date ⇒ không sinh việc (user chốt)
    // Dòng chia phần theo SL → mỗi phần là một nhu cầu riêng, chia THEO THỨ TỰ KHAI. Phần hàng LẺ
    // gắn vào phần CUỐI được chia (thùng lẻ nằm ở đuôi đợt lấy).
    // ST-31 (15/12): bản cũ `loose_picking − cartons_scanned` coi mọi lượt quét CHẴN là đã trừ vào phần lẻ ⇒ quét đủ phần chẵn là
    // phần lẻ về 0, phần còn lại thành việc chở cả pallet ra cửa. Nay cùng công thức cửa quét (utils/looseProgress).
    const looseAll = looseProgress({ ordered, scanned, loose: Number(it.loose_picking ?? 0), looseScanned: looseScannedOf.get(it.id) ?? 0 }).remaining
    const parts = rulePartsOf(rule, need)
    parts.forEach((p, idx) => needs.push({
      item: it, rule: p.rule, qty: p.qty,
      loose: idx === parts.length - 1 ? looseAll : 0,
      lowerFrom: cfg.lowerFromLevel,
    }))
  }

  let cancelled = 0
  if (cancelIds.length && !opts.dryRun) cancelled = await cancelTasks(cancelIds, actor, 'PLAN_CHANGED')
  if (!needs.length) return { created: 0, cancelled, unset_items: unset, warning: null, ...(opts.dryRun ? { pins: [] } : {}) }

  // ── Bản vẽ kho: lưới + vị trí (BFS từ cửa của chuyến) ────────────────────────────────────────
  const [{ data: mapRow }, locsRaw] = await Promise.all([
    supabase.from('warehouse_maps').select('width, height, cell_m, blocked').eq('warehouse_id', whId).maybeSingle(),
    fetchAllRowsParallel(() => supabase.from('Location')
      .select('id, location_code, kind, is_rack, level_no, grid_x, grid_y, grid_w, grid_h, max_pallets, is_pick_face, serve_categories, categories')
      .eq('warehouse_id', whId).eq('is_active', true).order('id')),
  ])
  const locs = (locsRaw ?? []) as LocRow[]
  const locById = new Map(locs.map(l => [l.id, l]))
  const map = mapRow as { width: number; height: number; cell_m: number; blocked: [number, number][] | null } | null
  let frame: GridFrame | null = null
  let dist: Int32Array | null = null
  let mask: Uint8Array | null = null
  let warning: string | null = null
  if (!map) {
    warning = 'Kho chưa có Sơ đồ kho — việc vẫn được lập nhưng KHÔNG có thứ tự đường đi. Vẽ Sơ đồ kho để có thứ tự.'
  } else {
    frame = { width: map.width, height: map.height }
    mask = buildBlockedMask(frame, map.blocked ?? [], locs as unknown as GridLoc[])
    // Xuất phát = cửa của chuyến; chuyến nội bộ / kho chưa vẽ cửa → điểm đầu dãy đầu tiên
    const startLoc = (gdo.dock_location_id ? locById.get(gdo.dock_location_id) : null)
      ?? locs.find(l => l.kind === 'DROP' && l.grid_x != null) ?? null
    const startCell: GridCell | null = startLoc && startLoc.grid_x != null && startLoc.grid_y != null
      ? { x: startLoc.grid_x, y: startLoc.grid_y } : null
    if (startCell) dist = bfsFrom(frame, mask, startCell, false).dist
    else warning = 'Chuyến chưa gắn cửa và kho chưa có điểm đầu dãy trên bản vẽ — việc không có thứ tự đường đi.'
  }
  const distOf = (l: LocRow | null | undefined): number | null => {
    if (!l || !frame || !dist || !mask) return null
    const cells = footprintCells(l as unknown as GridLoc)
    if (!cells.length) return null
    const d = distanceToCells(frame, mask, dist, cells)
    return d < 0 ? null : d
  }
  // Đường đi từ một ĐIỂM ĐÍCH (điểm đầu dãy / vị trí nhặt lẻ — vài điểm) tới Ô NGUỒN của pallet. BFS
  // từ mỗi điểm đích ĐÚNG MỘT LẦN rồi tra cho mọi pallet. Vì sao không dùng `distOf`: đó là khoảng cách
  // tới CỬA — chọn điểm đặt "gần cửa nhất" là bắt xe hạ chở pallet SCA băng qua nửa kho tới điểm đặt
  // của dãy FG01 (user 14/09: "SCA ở FG02 thì đâu hạ chỗ đó nhỉ"); điểm đầu dãy phải là dãy CỦA pallet.
  const fromTarget = new Map<string, Int32Array>()
  const distBetween = (target: LocRow, from: LocRow | null | undefined): number | null => {
    if (!frame || !mask || !from || target.grid_x == null || target.grid_y == null) return null
    let d = fromTarget.get(target.id)
    if (!d) { d = bfsFrom(frame, mask, { x: target.grid_x, y: target.grid_y }, false).dist; fromTarget.set(target.id, d) }
    const cells = footprintCells(from as unknown as GridLoc)
    if (!cells.length) return null
    const r = distanceToCells(frame, mask, d, cells)
    return r < 0 ? null : r
  }

  // ── Ứng viên pallet theo mã (một câu cho cả chuyến) ──────────────────────────────────────────
  const matIds = [...new Set(needs.map(n => n.item.material_id).filter((x): x is string => !!x))]
  if (!matIds.length) return { created: 0, cancelled, unset_items: unset, warning }
  const [qaFilter, qaHold] = await Promise.all([qaNotHeldFilter(), qaHoldIds()])
  const candRaw = await fetchAllByIdChunks(matIds, chunk => supabase.from('InventoryEntry')
    .select('id, pallet_code, material_id, location_id, batch, qa_status_id, cartons_remaining, cartons_imported, cartons_reserved, production_date, import_date, expiry_date, ncc_id, shelf_life_days')
    .in('material_id', chunk)
    .eq('warehouse_id', whId)
    .in('status', [...PICKABLE_STATUSES])
    // Pallet bị QA giữ thì lúc quét bị chặn — chỉ đường tới đó là đẩy người đi vô ích.
    // "GIỮ" = dấu QA khác `OK`; dấu OK nghĩa ĐÃ DUYỆT và cửa quét vẫn cho xuất (services/qaStatus.ts).
    .or(qaFilter)
    .gt('cartons_remaining', 0)
    .order('id')) as unknown as Cand[]

  // Pallet ĐÃ CÓ CHỦ: đang là việc treo của chuyến KHÁC trong kho này (giữ chỗ mềm)
  // ST-47 (15/12): đọc ĐỦ — kho bận có > 1.000 việc treo thì PostgREST cắt âm thầm ở 1.000 dòng ⇒ pallet chuyến khác đang giữ
  // rơi khỏi tập "đã có chủ" ⇒ hai chuyến được chỉ cùng một pallet.
  const takenRaw = await fetchAllRowsParallel(() => supabase.from('wms_tasks')
    .select('entry_id, gdo_id').eq('warehouse_id', whId).eq('status', 'PENDING').not('entry_id', 'is', null).order('id'))
  const taken = new Set((takenRaw ?? [])
    .filter((t: { gdo_id: string }) => t.gdo_id !== gdoId)
    .map((t: { entry_id: string | null }) => t.entry_id)
    .filter((x: string | null): x is string => !!x))
  // Pallet chính chuyến này đã lập việc rồi → không lập lần hai (unique riêng phần cũng gác ở DB)
  for (const t of mine) if (t.entry_id) taken.add(t.entry_id)

  const byMat = new Map<string, Cand[]>()
  for (const c of (candRaw ?? [])) {
    if (!c.material_id || taken.has(c.id)) continue
    if (!isPickEligible(c, qaHold)) continue
    const arr = byMat.get(c.material_id) ?? []
    arr.push(c); byMat.set(c.material_id, arr)
  }

  // ── Vị trí NHẶT LẺ đủ điều kiện (đích của việc LOOSE_FEED) ───────────────────────────────────
  const pickFaces = locs.filter(l => l.kind === 'STORAGE' && l.is_pick_face === true)

  // ⚠️ HAI ĐƯỜNG FILL PHẢI BIẾT NHAU (15/09). Lệnh fill đang treo cũng là "hàng sắp xuống ô nhặt lẻ"
  // — máy tự ra lệnh (services/autoFill.ts) đặt nó TRƯỚC lúc xe vào cửa, nên tới đây mà không đếm thì
  // chuyến sinh thêm một việc LOOSE_FEED cho ĐÚNG nhu cầu đó ⇒ cùng một mã bị hạ hai lần. Chưa nổ
  // suốt 6 tuần chỉ vì chưa ai ra lệnh fill nào (đo 15/09: 0 lệnh / 9 việc LOOSE_FEED).
  // ST-31 (15/12): mỗi dòng lệnh fill mang ĐÚNG MỘT NSX (required_date / required_expiry) — chỉ được trừ vào nhu cầu
  // của dòng đơn khi lô đó ĐẠT mức date của dòng (cùng `matchesRule` với pallet). Bản cũ cộng gộp theo mã ⇒ lệnh fill
  // hạ lô 60 % cũng "lo" cho dòng đòi ≥ 85 %, dòng đó không có việc hạ nào.
  type FillLot = DateRulePallet & { remain: number; used: number }
  const fillPending = new Map<string, FillLot[]>()
  const gdoDay = (gdo.delivery_date ?? '').slice(0, 10)
  if (gdoDay && needs.some(n => n.loose > 0)) {
    const { data: ft } = await supabase.from('FillTask')
      .select('material_id, qty_base, qty_done_base, required_date, required_expiry')
      .eq('warehouse_id', whId).eq('status', 'PENDING').eq('target_date', gdoDay)
    for (const f of ((ft ?? []) as { material_id: string | null; qty_base: number; qty_done_base: number | null; required_date: string | null; required_expiry: string | null }[])) {
      if (!f.material_id) continue
      const remain = Math.max(0, Number(f.qty_base) - Number(f.qty_done_base ?? 0))
      if (remain <= 0) continue
      const lots = fillPending.get(f.material_id) ?? []
      lots.push({ production_date: f.required_date, expiry_date: f.required_expiry, remain, used: 0 })
      fillPending.set(f.material_id, lots)
    }
  }
  // Phần đã có lệnh fill lo chỉ được tính MỘT LẦN cho cả chuyến — hai dòng cùng mã (hai NPP) mà mỗi
  // dòng tự trừ trọn phần đó là bỏ sót việc thật. Sổ "đã dùng" nằm trên từng dòng lệnh (`FillLot.used`).

  // ── Chia việc ────────────────────────────────────────────────────────────────────────────────
  const nowT = now()
  type NewTask = Record<string, unknown> & { from_location_id: string | null }
  const built: NewTask[] = []

  // Pallet ĐÃ CHIA TRONG CHÍNH LƯỢT LẬP NÀY — `availableOf` đọc từ tồn nên không biết việc vừa dựng
  // trong bộ nhớ. Thiếu sổ này thì hai nhu cầu cùng mã (hai NPP trên một chuyến, hoặc hai PHẦN của
  // dòng chia theo SL) sẽ cùng trỏ vào một pallet ⇒ đụng unique (gdo, entry) WHERE PENDING, cả mẻ
  // insert hỏng. Trừ dần ở đây là chỗ DUY NHẤT biết được.
  const usedInPlan = new Map<string, number>()
  const freeOf = (c: Cand) => availableOf(c) - (usedInPlan.get(c.id) ?? 0)
  // Dòng ĐÃ CÓ mức date nhưng kho KHÔNG còn pallet nào đạt → gom lại để báo, đừng im lặng
  const unmet: Array<{ code: string; rule: string; hint: string }> = []

  for (const n of needs) {
    const it = n.item
    const mat = it.material ?? null
    const rot = resolveRotation(gdo.warehouse, typeRows, mat?.category ?? null)
    const principle: RotationPrinciple = rot.principle
    // Pallet đã QUÁ HẠN vẫn được ghim cho dòng "không đòi mốc" (user 20/09: xuất huỷ/trả hàng vẫn xuất) — dòng đòi mức
    // tự loại nó qua matchesRule (pct 0). Đừng thêm bộ lọc hết hạn ở đây.
    let pool = (byMat.get(it.material_id ?? '') ?? []).filter(c => matchesRule(c, mat, n.rule) && freeOf(c) > 0)
    if (!pool.length) {
      // KHÔNG CÓ PALLET NÀO ĐẠT MỨC ⇒ dòng này KHÔNG có việc. Phải NÓI RA: cửa chốt tay đã gác
      // (422 DATE_RULE_NO_STOCK) nhưng mức KẾ THỪA TỪ SAP (`date_required`) không đi qua cửa đó —
      // upload xong là có ngay, và nếu kho không còn hàng đạt thì bảng việc trống trơn mà không ai
      // biết vì sao (đo thật 10/09: SAP đòi 90 %, kho cao nhất 72 % ⇒ 0 việc, 0 lời cảnh báo).
      const all = byMat.get(it.material_id ?? '') ?? []
      // Nói bằng ĐÚNG thước mà quy tắc đang đòi — quy tắc tính theo ngày mà báo "%Date cao nhất
      // 58 %" thì người đọc không biết mình phải hạ xuống bao nhiêu NGÀY.
      const byDays = n.rule.kind === 'MIN_DAYS'
      const best = all
        .map(c => (byDays ? computeDaysLeft(c, mat) : computePctDate(c, mat)))
        .filter((x): x is number => x != null)
      unmet.push({
        code: it.material_code_raw ?? '?',
        rule: describeDateRule(n.rule),
        hint: 'không có pallet nào đạt — ' + (all.length === 0 ? 'kho không còn tồn mã này'
          : best.length
            ? (byDays
                ? `còn nhiều ngày nhất trong kho là ${Math.floor(Math.max(...best))} ngày`
                : `%Date cao nhất còn trong kho ${Math.floor(Math.max(...best))} %`)
            : 'tồn còn nhưng không khớp mức yêu cầu'),
      })
      continue
    }

    // Thứ tự: LUẬT LUÂN CHUYỂN trước (không bao giờ vì gần cửa mà lấy sai thứ tự), rồi gần cửa,
    // rồi tầng thấp (đỡ phải hạ), rồi ô ít hàng nhất (dọn hàng lẻ), rồi mã ô.
    const keyOf = new Map<string, number | null>()
    const dOf = new Map<string, number | null>()
    for (const c of pool) {
      keyOf.set(c.id, rotationSortKey(c, mat, principle))
      dOf.set(c.id, distOf(c.location_id ? locById.get(c.location_id) : null))
    }
    pool = pool.sort((a, b) => {
      const ka = keyOf.get(a.id) ?? Infinity, kb = keyOf.get(b.id) ?? Infinity
      if (ka !== kb) return ka - kb
      const da = dOf.get(a.id) ?? Infinity, db = dOf.get(b.id) ?? Infinity
      if (da !== db) return da - db
      const la = locById.get(a.location_id ?? '')?.level_no ?? 0, lb = locById.get(b.location_id ?? '')?.level_no ?? 0
      if (la !== lb) return la - lb
      const va = freeOf(a), vb = freeOf(b)
      if (va !== vb) return va - vb
      return naturalCompare(locById.get(a.location_id ?? '')?.location_code ?? '', locById.get(b.location_id ?? '')?.location_code ?? '')
    })

    // Phần NHẶT LẺ đã có sẵn ở vị trí nhặt lẻ thì không phải hạ thêm (user chốt 0.9).
    // ⚠️ Kho tích "BẮT BUỘC lấy đúng thứ tự" (15/09): chỉ tính là "có sẵn" khi ĐÚNG LÔ — kho lẻ
    // đang giữ lô MỚI trong khi lô cũ nằm trên kệ thì nhặt ở đó là vi phạm chính luật kho vừa bật,
    // việc phải làm là FILL lô cũ xuống (services/loosePickFace.ts). Kho không tích ⇒ y như cũ.
    const bestKey = pool.length ? keyOf.get(pool[0].id) ?? null : null
    const onPickFace = (c: Cand) => locById.get(c.location_id ?? '')?.is_pick_face === true
      && (!rot.required || (keyOf.get(c.id) ?? null) === bestKey)
    const facePallets = n.loose > 0 ? pool.filter(onPickFace) : []
    const atPickFace = facePallets.reduce((s, c) => s + freeOf(c), 0)
    // ST-31 (15/12): phần lẻ của dòng này sẽ được nhặt TỪ hàng ở ô nhặt lẻ ⇒ trừ vào sổ `usedInPlan`, nếu không
    // dòng thứ hai cùng mã (DO khác trên cùng chuyến) lại thấy nguyên số đó: ô lẻ 60, hai dòng mỗi dòng 50 ⇒ không ai hạ 40 thiếu.
    let faceTake = Math.min(n.loose, atPickFace)
    for (const c of facePallets) {
      if (faceTake <= 0) break
      const t = Math.min(faceTake, freeOf(c))
      if (t <= 0) continue
      usedInPlan.set(c.id, (usedInPlan.get(c.id) ?? 0) + t)
      faceTake -= t
    }
    // Phần đã có LỆNH FILL treo lo = coi như đã có người đi hạ, đừng đặt việc thứ hai cho cùng nhu cầu —
    // nhưng chỉ dòng lệnh mang lô ĐẠT mức date của dòng đơn này.
    let fillWant = n.loose > 0 ? Math.max(0, n.loose - atPickFace) : 0
    let fillTake = 0
    for (const lot of fillPending.get(it.material_id ?? '') ?? []) {
      if (fillWant <= 0) break
      if (!matchesRule(lot, mat, n.rule)) continue
      const t = Math.min(fillWant, lot.remain - lot.used)
      if (t <= 0) continue
      lot.used += t; fillWant -= t; fillTake += t
    }
    const looseOnHand = atPickFace + fillTake
    let looseLeft = Math.max(0, n.loose - looseOnHand)

    // Phần lẻ ĐÃ NẰM SẴN ở vị trí nhặt lẻ = KHÔNG có việc gì để giao ⇒ trừ THẲNG khỏi nhu cầu.
    // Bản trước trừ dần TRONG vòng lặp, chỉ khi đi ngang đúng pallet ở vị trí nhặt lẻ — mà thứ tự
    // pool là theo luật luân chuyển, nên một pallet TRÊN KỆ sắp trước sẽ ăn mất phần đó và đẻ ra
    // việc xe nâng THỪA. Đo thật 10/09 (Ba Vì, mã 610000022): 4.100 đơn vị đã nằm ở 3 vị trí nhặt
    // lẻ mà kế hoạch vẫn sai xe nâng đi lấy 420 từ ô kệ B_TP1_21_T4 — và vì `looseLeft` đã về 0 nên
    // việc đó còn ra CỬA thay vì về vị trí nhặt lẻ, tức thủ kho nhặt lẻ ngay tại cửa.
    let left = Math.max(0, n.qty - Math.min(n.loose, looseOnHand))
    for (const c of pool) {
      if (left <= 0) break
      const loc = c.location_id ? locById.get(c.location_id) : null
      // Pallet đang nằm sẵn ở vị trí nhặt lẻ: thủ kho lấy tại chỗ, không cần xe nâng (đã trừ ở trên).
      // Kho bắt buộc đúng thứ tự: pallet ở kho lẻ mà SAI LÔ cũng bỏ qua — nó không giải quyết được
      // phần lẻ (nhặt ở đó là vi phạm), và sinh việc "chuyển từ kho lẻ về kho lẻ" là việc rỗng.
      if (loc?.is_pick_face === true && (looseOnHand > 0 || (rot.required && looseLeft > 0))) continue
      const take = Math.min(left, freeOf(c))
      if (take <= 0) continue
      const isLoose = looseLeft > 0
      const dest = isLoose ? pickFaceFor(pickFaces, mat?.category ?? null, loc, distBetween, distOf) : null
      if (isLoose && !dest) {
        // Kho chưa khai vị trí nhặt lẻ → nói ra, không im lặng biến phần lẻ thành việc ra cửa
        warning = warning ?? (pickFaces.length
          ? `Không có vị trí nhặt lẻ nào nhận Loại kho ${mat?.category ?? ''} — phần hàng lẻ chưa có chỗ hạ xuống (khai ở trang Vị trí kho).`
          : 'Kho chưa khai VỊ TRÍ NHẶT LẺ — phần hàng lẻ chưa có chỗ hạ xuống (khai ở trang Vị trí kho).')
      }
      const kind = isLoose && dest ? 'LOOSE_FEED' : 'PICK'
      const lvl = loc?.level_no ?? null
      // Cần XE NÂNG HẠ: việc ra cửa theo ngưỡng tầng của kho; việc về nhặt lẻ thì MỌI ô KỆ đều cần
      // (user 10/09: "cần hạ thì cũng phải lấy xuống chứ xe nâng chuyển không tự lấy").
      const needsLower = kind === 'LOOSE_FEED'
        ? loc?.is_rack === true
        : (lvl != null && lvl >= n.lowerFrom)
      const drop = kind === 'PICK' && needsLower ? dropFor(locs, mat?.category ?? null, loc, distBetween, distOf) : null
      built.push({
        id: randomUUID(), warehouse_id: whId, gdo_id: gdoId, item_id: it.id,
        entry_id: c.id, pallet_code: c.pallet_code,
        material_id: it.material_id ?? null, material_code: it.material_code_raw ?? null,
        qty_base: take, is_partial: take < freeOf(c),
        kind,
        from_location_id: loc?.id ?? null, from_location_code: loc?.location_code ?? null,
        level_no: lvl, needs_lower: needsLower,
        drop_location_id: drop?.id ?? null,
        to_location_id: kind === 'LOOSE_FEED' ? dest?.id ?? null : gdo.dock_location_id,
        to_kind: kind === 'LOOSE_FEED' ? 'PICK_FACE' : (gdo.dock_location_id ? 'DOCK' : null),
        dist_cells: dOf.get(c.id) ?? null,
        seq: 0, status: 'PENDING', plan_version: 1,
        created_at: nowT, updated_at: nowT,
      })
      usedInPlan.set(c.id, (usedInPlan.get(c.id) ?? 0) + take)
      left -= take
      if (isLoose) looseLeft -= Math.min(looseLeft, take)
    }
    // THIẾU MỘT PHẦN cũng phải nói (14/09): pool có 1 pallet đạt mà dòng cần 2 thì trên đây chỉ báo
    // khi pool RỖNG — dòng được nửa việc và im lặng về nửa còn lại. Người bấm Bắt đầu tưởng đủ.
    if (left > 0) {
      unmet.push({
        code: it.material_code_raw ?? '?',
        rule: describeDateRule(n.rule),
        hint: `chỉ đủ ${qtyLabel(n.qty - left, mat)}/${qtyLabel(n.qty, mat)} đạt mức, thiếu ${qtyLabel(left, mat)}`,
      })
    }
  }

  // CHẠY THỬ: trả bộ pallet sẽ ghim, không ghi gì (hàng đợi sắp lại so với việc đang treo)
  if (opts.dryRun) {
    return {
      created: built.length, cancelled: 0, unset_items: unset, warning: warning ?? unmetWarning(unmet),
      pins: built.map(b => `${b.entry_id}:${b.qty_base}`),
    }
  }

  // ── Thứ tự đi: vòng ngắn nhất từ cửa qua các VỊ TRÍ (cùng vị trí thì tầng cao trước) ─────────
  // Đánh số trên CẢ việc cũ còn treo lẫn việc mới: đổi cửa giữa chuyến thì đường đi đổi, mà kế hoạch
  // cũ vẫn trỏ cửa cũ ⇒ xe nâng đi sai chỗ. Việc cũ được cập nhật đích + thứ tự cho khớp cửa hiện tại
  // (mốc "đã hạ / đã đưa ra" của chúng giữ nguyên — người ta đã làm rồi).
  const { data: openNowRaw } = await supabase.from('wms_tasks')
    .select('id, from_location_id, level_no, seq, kind, to_location_id, to_kind, dist_cells')
    .eq('gdo_id', gdoId).eq('status', 'PENDING')
  const openNow = ((openNowRaw ?? []) as Array<Record<string, unknown> & { id: string; from_location_id: string | null }>)
    .filter(r => !cancelIds.includes(r.id as string))
  const all = [...openNow, ...built]
  // ⚠ Cửa ra này là ca THƯỜNG GẶP NHẤT của lỗi "im lặng": không lập được việc nào ⇒ `all` rỗng ⇒
  // thoát ở đây. Quên đắp `unmetWarning` vào đúng chỗ này thì cảnh báo viết ở cửa ra cuối không bao
  // giờ tới được người dùng (đo thật 10/09: [15v] đỏ với cảnh báo rỗng).
  if (!all.length) return { created: 0, cancelled, unset_items: unset, warning: warning ?? unmetWarning(unmet) }
  // Chụp lại giá trị CŨ trước khi đánh số — assignSeq ghi đè `seq` tại chỗ, so sau đó là so với chính nó
  const before = new Map(openNow.map(r => [r.id, { seq: r.seq as number, to: r.to_location_id as string | null, kind: r.to_kind as string | null, dist: r.dist_cells as number | null }]))
  assignSeq(all, locById, frame, mask, dist, gdo.dock_location_id, locById.get(gdo.dock_location_id ?? '') ?? null)

  // Chèn theo lô; đụng unique (chuyến, pallet) = pallet vừa bị lập ở lượt khác → bỏ dòng đó, không hỏng cả mẻ
  let created = 0
  const inserted: string[] = []
  if (built.length) {
    const { error } = await supabase.from('wms_tasks').insert(built)
    if (error) {
      if (error.code !== '23505') throw error
      for (const row of built) {
        const { error: e1 } = await supabase.from('wms_tasks').insert(row)
        if (!e1) { created++; inserted.push(row.id as string) }
      }
    } else { created = built.length; inserted.push(...built.map(b => b.id as string)) }
    await logEvents(inserted.map(id => ({ task_id: id, event: 'PLANNED', actor })))
  }

  // Cập nhật việc CŨ nếu đích hoặc thứ tự đổi (đổi cửa / vẽ lại bản đồ / có thêm việc chen vào)
  for (const r of openNow) {
    const wantTo = r.kind === 'LOOSE_FEED' ? (r.to_location_id as string | null) : gdo.dock_location_id
    const wantKind = r.kind === 'LOOSE_FEED' ? 'PICK_FACE' : (gdo.dock_location_id ? 'DOCK' : null)
    const wantDist = distOf(locById.get((r.from_location_id ?? '') as string))
    const old = before.get(r.id)
    if (old && old.seq === r.seq && old.to === wantTo && old.kind === wantKind && old.dist === wantDist) continue
    await supabase.from('wms_tasks').update({
      seq: r.seq, to_location_id: wantTo, to_kind: wantKind, dist_cells: wantDist, updated_at: nowT,
    }).eq('id', r.id).eq('status', 'PENDING')
  }

  return { created, cancelled, unset_items: unset, warning: warning ?? unmetWarning(unmet) }
}

/** Câu báo cho các dòng THIẾU pallet đạt mức date (không có hoặc chỉ đủ một phần) — gộp gọn, nêu mã + mức + vì sao. */
function unmetWarning(unmet: Array<{ code: string; rule: string; hint: string }>): string | null {
  if (!unmet.length) return null
  const seen = new Map<string, { code: string; rule: string; hint: string }>()
  for (const u of unmet) seen.set(`${u.code}|${u.rule}`, u)
  const list = [...seen.values()]
  const head = list.slice(0, 3).map(u => `${u.code} cần ${u.rule} (${u.hint})`).join(' · ')
  return `${list.length} dòng THIẾU pallet đạt mức date yêu cầu nên chưa lập đủ việc: ${head}`
    + (list.length > 3 ? ` … và ${list.length - 3} dòng nữa.` : '.')
    + ' Sửa mức ở "Chốt %Date" (hoặc sửa Số lượng/Date ở DO SAP), hoặc chờ hàng mới về.'
}

/**
 * Pallet nhìn từ góc "có đạt quy tắc date không" — đúng những trường mọi nhánh của `matchesRule`
 * cần. Rộng hơn `Cand` để CỬA CHỈ ĐƯỜNG (gợi ý vị trí lấy) gọi được mà không phải nạp cả dòng việc.
 */
export type DateRulePallet = RotationEntry & { pallet_code?: string | null; batch?: string | null }

/** Pallet có khớp quy tắc date của dòng đơn không. Đây là chỗ DUY NHẤT diễn giải DateRule. */
function matchesRule(c: DateRulePallet, mat: MaterialShelfInfo | null, rule: DateRule): boolean {
  if (rule.kind === 'FEFO') return true
  if (rule.kind === 'MIN_PCT') {
    const pct = computePctDate(c, mat)
    return pct != null && pct >= Number(rule.value ?? 0)
  }
  // "Còn tối thiểu N ngày" — đo thẳng bằng ngày, KHÔNG quy về %. null = không biết hạn ⇒ không đạt
  // (đúng như MIN_PCT: không chứng minh được thì không được lấy).
  if (rule.kind === 'MIN_DAYS') {
    const days = computeDaysLeft(c, mat)
    return days != null && days >= Number(rule.value ?? 0)
  }
  // EXACT: khớp NSX (yyyy-mm-dd) · HSD · mã lô · hoặc tem pallet
  const v = String(rule.value ?? '').trim()
  if (!v) return false
  // utcMs: mốc DB không offset là UTC — `new Date(x)` hiểu theo GIỜ MÁY, máy chủ giờ VN lệch một ngày (C45 lặp 14/12)
  const d = (x: string | Date | null | undefined) => { const ms = x ? utcMs(x) : NaN; return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : '' }
  return d(c.production_date) === v || d(c.expiry_date) === v || (c.batch ?? '') === v || c.pallet_code === v
}

/**
 * CỬA CHỈ ĐƯỜNG PHẢI ĐI CÙNG LUẬT VỚI BỘ SINH VIỆC (vá 14/09, đo trên fixture tự chứa).
 *
 * Trước đó gợi ý "Vị trí lấy" và lộ trình nhặt lẻ đi FEFO thuần, KHÔNG đọc mức %Date đã chốt trên
 * dòng đơn ⇒ cùng một dòng hàng, bảng "Việc cần làm" chỉ sang ô đạt mức còn bảng "Theo vị trí" chỉ
 * sang ô date 9 %. Người nhặt đi theo màn nào thì lấy hàng theo màn đó, và KHÔNG lỗi nào nổ: cửa
 * quét chỉ soi `date_required` của VL06O, không soi quy tắc chốt tay.
 *
 * Quy tắc CHIA PHẦN: đạt MỘT phần bất kỳ là được — ô đó có hàng cho ít nhất một phần của dòng.
 */
export function palletMeetsDateRule(
  e: DateRulePallet, mat: MaterialShelfInfo | null, rule: DateRule | null | undefined,
): boolean {
  if (!rule) return true
  // Ngân sách LỚN để `rulePartsOf` trả về MỌI phần (truyền 1 thì chỉ ra phần đầu) — không chép lại
  // cách bóc tách phần, dùng chính hàm mà bộ sinh việc dùng.
  return rulePartsOf(rule, Number.MAX_SAFE_INTEGER).some(p => matchesRule(e, mat, p.rule))
}

/** Độ khắt khe của một phần — phần khó lấp được lấp trước (EXACT > MIN_PCT cao > MIN_DAYS dài > FEFO). */
function partStrictness(r: DateRule): number {
  if (r.kind === 'EXACT') return 1e9
  if (r.kind === 'MIN_PCT') return 1e6 + Number(r.value ?? 0)
  if (r.kind === 'MIN_DAYS') return 1e3 + Math.min(999, Number(r.value ?? 0))
  return 0
}

/**
 * HẠN MỨC CỦA TỪNG PHẦN ở dòng CHIA PHẦN (OUT-11, 15/12). `palletMeetsDateRule` chỉ hỏi "pallet đạt MỘT
 * phần bất kỳ không" — đủ cho cửa chỉ đường, nhưng ở cửa QUÉT thì thiếu: dòng "10 × ≥ 90 % · 10 × không đòi
 * mốc" quét liền 20 thùng pallet 50 % vẫn lọt (pallet đạt phần FEFO), phần ≥ 90 % không bao giờ được lấp.
 *
 * Trả số gốc TỐI ĐA pallet mới được nhận: lượng đã quét của dòng chia vào các phần (phần khắt khe trước,
 * pallet tràn sang phần kế nếu phần đó đã đầy), rồi cộng phần còn trống của những phần pallet mới đạt.
 * null = dòng không chia phần ⇒ không giới hạn thêm. Hàm thuần: cửa quét nạp `prior` rồi gọi.
 */
export function splitRuleAllowance(
  rule: DateRule | null | undefined, need: number,
  prior: Array<{ pallet: DateRulePallet; qty: number }>,
  mat: MaterialShelfInfo | null, pallet: DateRulePallet,
): number | null {
  if (!rule || rule.kind !== 'SPLIT') return null
  const parts = rulePartsOf(rule, Math.max(0, need))
    .map(p => ({ ...p, left: p.qty }))
    .sort((a, b) => partStrictness(b.rule) - partStrictness(a.rule))
  for (const s of prior) {
    let q = Math.max(0, Number(s.qty) || 0)
    for (const p of parts) {
      if (q <= 0) break
      if (p.left <= 0 || !matchesRule(s.pallet, mat, p.rule)) continue
      const take = Math.min(q, p.left)
      p.left -= take; q -= take
    }
  }
  return parts.reduce((sum, p) => sum + (matchesRule(pallet, mat, p.rule) ? p.left : 0), 0)
}

/**
 * PALLET ĐÃ GHIM CÒN ĐẠT MỨC DATE CỦA DÒNG ĐƠN KHÔNG (08/10, đóng vai lái xe nâng): việc treo lâu thì pallet ghim lúc lập (đạt
 * ≥ 90 %) có thể đã tụt xuống 86 % — thẻ tô theo thang %Date CHUNG nên vẫn XANH, người đi hạ đúng pallet đó rồi bị cửa quét chặn.
 * Đo bằng CHÍNH luật của cửa quét (`palletMeetsDateRule`); bảng Việc cần làm chỉ đọc cờ `date_ok`. Dòng gom nhiều mức (nhiều mã)
 * thì pallet đạt MỘT mức bất kỳ là đạt — không biết pallet thuộc dòng hàng nào thì không được kết luận "sai".
 * null = dòng không đòi mức nào / không còn pallet chưa làm.
 */
export type DateCheckRow = {
  pallets?: Array<DateRulePallet & { done?: boolean; skipped?: boolean; mat_shelf_days?: number | null; mat_overrides?: MaterialShelfInfo['supplier_shelf_life_overrides'] }> | null
  date_rules?: unknown[] | null; date_required?: number | null; date_ok?: boolean | null
}
export function markRowsDateOk(rows: DateCheckRow[]): void {
  for (const r of rows) {
    const rules = (r.date_rules ?? []).map(x => dateRuleOf({ date_rule: x })).filter((x): x is DateRule => !!x)
    if (!rules.length) { const one = dateRuleOf({ date_required: r.date_required ?? null }); if (one) rules.push(one) }
    const open = (r.pallets ?? []).filter(p => !p.done && !p.skipped)
    r.date_ok = rules.length && open.length
      ? open.every(p => rules.some(rule => palletMeetsDateRule(p, { shelf_life_days: p.mat_shelf_days ?? null, supplier_shelf_life_overrides: p.mat_overrides ?? null }, rule)))
      : null
  }
}

/**
 * ĐỔI QUY TẮC DATE THÌ VIỆC CHƯA AI ĐỤNG PHẢI BỎ rồi sắp lại. Đo 10/09: đổi ≥30 % → ≥90 % mà kế
 * hoạch KHÔNG đổi — nhu cầu = đặt − đã quét − VIỆC CÒN TREO, việc treo cũ đã ăn hết nhu cầu nên
 * không sinh thêm, còn bản thân chúng vẫn trỏ pallet sai date ⇒ sửa xong y như không sửa.
 * CHỈ bỏ việc chưa có mốc nào — đã hạ / đã đưa ra là công người ta bỏ ra thật, giữ nguyên.
 */
export async function resetUntouchedTasksOfItems(itemIds: string[], actor: string | null): Promise<number> {
  if (!itemIds.length) return 0
  const ids: string[] = []
  for (let i = 0; i < itemIds.length; i += CHUNK_IDS) {
    const { data } = await supabase.from('wms_tasks')
      .select('id').in('item_id', itemIds.slice(i, i + CHUNK_IDS))
      .eq('status', 'PENDING').is('lowered_at', null).is('moved_at', null)
    ids.push(...((data ?? []) as { id: string }[]).map(r => r.id))
  }
  return ids.length ? cancelTasks(ids, actor, 'DATE_RULE_CHANGED', 'UNTOUCHED') : 0
}

// ─── CHỐT %DATE CÓ HÀNG ĐỂ LẤY KHÔNG (user chốt 10/09: "yêu cầu %date mà mã đó không còn thì phải
// cảnh báo NGAY LÚC CHỌN và không cho chọn") ────────────────────────────────────────────────────
// Không chép lại luật khớp date: gọi chính `matchesRule` mà lúc sinh việc dùng — nếu không, màn
// chốt sẽ nói "được" còn lúc chia hàng lại không ra pallet nào, đúng khuôn lỗi "4 bản chép tay".
export interface DateRuleStockPart { ok: boolean; qty_base: number; matched_base: number; matched_pallets: number }
export interface DateRuleStock {
  item_id: string
  ok: boolean                 // false = quy tắc có ràng buộc date mà KHÔNG pallet nào đạt
  matched_base: number        // tồn dùng được ĐẠT quy tắc
  matched_pallets: number
  total_base: number          // tồn dùng được của mã trong kho (không xét quy tắc)
  held_pallets: number        // pallet CÒN HÀNG nhưng đang bị QA GIỮ — tồn có mà không lấy được; khuyên "gỡ QA", không khuyên "đổi mức"
  best_pct: number | null     // %Date CAO NHẤT còn trong kho — để người chốt biết gõ số nào mới được
  best_days: number | null    // SỐ NGÀY còn lại cao nhất còn trong kho (cho quy tắc MIN_DAYS)
  need_base: number           // còn phải lấy = đặt − đã quét
  parts?: DateRuleStockPart[] // chỉ với quy tắc chia phần — để màn chốt chỉ ĐÚNG phần nào hỏng
  // TRANH CHẤP GIỮA CÁC ĐƠN (14/09): các dòng KHÁC cùng mã · cùng kho · cùng ngày xuất đang mở, và
  // tổng tồn ĐẠT MỨC này (đã trừ pallet chuyến khác ghim). Máy nói ra, người chốt quyết chia cho ai.
  competing_lines: number
  competing_base: number
  rule_pool_base: number
}

export const MAX_DATE_CHECK = 500

export async function checkDateRuleStock(reqs: Array<{ item_id: string; rule: DateRule }>): Promise<DateRuleStock[]> {
  const ruleOf = new Map(reqs.map(r => [r.item_id, r.rule]))
  const ids = [...ruleOf.keys()].slice(0, MAX_DATE_CHECK)
  if (!ids.length) return []

  const items = await fetchAllByIdChunks(ids, chunk => supabase.from('OutboundItem')
    .select('id, material_id, cartons_ordered, cartons_scanned, material:Material!material_id(shelf_life_days, supplier_shelf_life_overrides), delivery:OutboundDelivery!do_id(gdo:GroupDeliveryOrder!gdo_id(id, warehouse_id, delivery_date))')
    .in('id', chunk).order('id')) as unknown as Array<{
      id: string; material_id: string | null; cartons_ordered: number | null; cartons_scanned: number | null
      material: MaterialShelfInfo | null
      delivery: { gdo: { id: string; warehouse_id: string | null; delivery_date: string | null } | null } | null
    }>

  // Ứng viên pallet: gom theo KHO rồi hỏi một câu cho mọi mã của kho đó (đừng hỏi từng dòng đơn —
  // một chuyến chục dòng sẽ thành chục round-trip trên cùng cái pool 10 khe của PostgREST).
  const matsByWh = new Map<string, Set<string>>()
  for (const it of items) {
    const wh = it.delivery?.gdo?.warehouse_id ?? null
    if (!wh || !it.material_id) continue
    const s = matsByWh.get(wh) ?? new Set<string>()
    s.add(it.material_id); matsByWh.set(wh, s)
  }
  const poolOf = new Map<string, Cand[]>()     // `${wh}::${material_id}` → pallet dùng được
  // Pallet ĐANG BỊ QA GIỮ đếm riêng (14/09): câu từ chối "không còn tồn nào đạt" từng gộp ba tình
  // huống rất khác nhau — hết hàng · hàng có nhưng QA giữ · hàng có nhưng hết date. Khi hàng bị giữ
  // thì lời khuyên "chọn mức khác" không bao giờ đúng, việc phải làm là gỡ QA. Đo Ba Vì 13/09: mã
  // 510000306 có 72 pallet mà 70 bị giữ, người chốt nhìn panel thấy hàng, app bảo hết hàng.
  const heldOf = new Map<string, number>()
  const qaHold = await qaHoldIds()
  for (const [wh, mats] of matsByWh) {
    const cand = await fetchAllByIdChunks([...mats], chunk => supabase.from('InventoryEntry')
      .select('id, pallet_code, material_id, location_id, batch, qa_status_id, cartons_remaining, cartons_imported, cartons_reserved, production_date, import_date, expiry_date, ncc_id, shelf_life_days')
      .in('material_id', chunk)
      .eq('warehouse_id', wh)
      .in('status', [...PICKABLE_STATUSES])
      .gt('cartons_remaining', 0)
      .order('id')) as unknown as Cand[]
    for (const c of cand) {
      if (!c.material_id) continue
      const k = `${wh}::${c.material_id}`
      // dấu QA `OK` = ĐÃ DUYỆT, vẫn xuất được — luật một nguồn services/qaStatus.ts
      if (c.qa_status_id && qaHold.has(c.qa_status_id)) { heldOf.set(k, (heldOf.get(k) ?? 0) + 1); continue }
      if (!isPickEligible(c, qaHold) || availableOf(c) <= 0) continue
      poolOf.set(k, [...(poolOf.get(k) ?? []), c])
    }
  }

  // TRANH CHẤP GIỮA CÁC ĐƠN (user hỏi 14/09: "1 pallet đạt date, 5 đơn cần 10 pallet thì sao?").
  // Bản trước so TỪNG DÒNG với TOÀN tồn kho: 5 đơn đều thấy "chỉ đủ 1/2" và đều lưu được, tổng 5 đơn
  // cần 10 mà kho có 1 thì không ai thấy cho tới khi từng chuyến Bắt đầu. Nay gom nhu cầu các dòng
  // KHÁC cùng mã · cùng kho · cùng NGÀY XUẤT đang mở để màn chốt so TỔNG nhu cầu với TỔNG tồn đạt mức.
  // Máy chỉ NÓI RA — người chốt quyết chia pallet cho đơn nào (mức của các dòng đó có thể khác nên
  // không cộng trừ thay). Cửa gác `ok` KHÔNG đổi: giữ chỗ là mềm, chuyến sau vẫn được chốt và quét.
  const competing = new Map<string, Array<{ item_id: string; need: number }>>()   // `${wh}::${mat}::${date}`
  // Ngày xuất của các dòng đang hỏi — ≤ MAX_DATE_CHECK dòng nên danh sách ngày có biên (thường 1–2 ngày)
  const dates = [...new Set(items.map(it => it.delivery?.gdo?.delivery_date).filter((d): d is string => !!d))]
  for (const wh of dates.length ? matsByWh.keys() : []) {
    const others = await fetchAllByIdChunks([...(matsByWh.get(wh) ?? [])], chunk => supabase.from('OutboundItem')
      .select('id, material_id, cartons_ordered, cartons_scanned, delivery:OutboundDelivery!do_id!inner(gdo:GroupDeliveryOrder!gdo_id!inner(warehouse_id, status, delivery_date, plan_dropped, awaiting_sap))')
      .in('material_id', chunk)
      .eq('delivery.gdo.warehouse_id', wh)
      .in('delivery.gdo.status', ['PENDING', 'IN_PROGRESS', 'PAUSED'])
      .in('delivery.gdo.delivery_date', dates.slice(0, MAX_DATE_CHECK))
      .order('id'))
    for (const o of (others ?? []) as unknown as Array<{
      id: string; material_id: string | null; cartons_ordered: number | null; cartons_scanned: number | null
      delivery: { gdo: { delivery_date: string | null; plan_dropped: boolean | null; awaiting_sap: boolean | null } | null } | null
    }>) {
      const g = o.delivery?.gdo
      if (!g || g.plan_dropped || g.awaiting_sap || !o.material_id || !g.delivery_date) continue   // chuyến bất động không tranh hàng
      const need = Math.max(0, Number(o.cartons_ordered ?? 0) - Number(o.cartons_scanned ?? 0))
      if (need <= 0) continue
      const k = `${wh}::${o.material_id}::${g.delivery_date}`
      competing.set(k, [...(competing.get(k) ?? []), { item_id: o.id, need }])
    }
  }

  return items.map(it => {
    const rule = ruleOf.get(it.id)!
    const wh = it.delivery?.gdo?.warehouse_id ?? null
    const pool = (wh && it.material_id) ? (poolOf.get(`${wh}::${it.material_id}`) ?? []) : []
    const rivals = (wh && it.material_id && it.delivery?.gdo?.delivery_date)
      ? (competing.get(`${wh}::${it.material_id}::${it.delivery.gdo.delivery_date}`) ?? []).filter(x => x.item_id !== it.id)
      : []
    const pcts = pool.map(c => computePctDate(c, it.material)).filter((x): x is number => x != null)
    const dayss = pool.map(c => computeDaysLeft(c, it.material)).filter((x): x is number => x != null)
    const need = Math.max(0, Number(it.cartons_ordered ?? 0) - Number(it.cartons_scanned ?? 0))
    const total = pool.reduce((s, c) => s + availableOf(c), 0)

    // Đo TỪNG PHẦN, trừ dần pallet đã dùng cho phần trước — đúng cách bộ sinh việc sẽ chia, nếu không
    // thì phần 2 được báo "đủ hàng" bằng chính pallet mà phần 1 đã lấy.
    const used = new Map<string, number>()
    const free = (c: Cand) => availableOf(c) - (used.get(c.id) ?? 0)
    const parts = rulePartsOf(rule, need).map(p => {
      const cand = pool.filter(c => matchesRule(c, it.material, p.rule) && free(c) > 0)
      let left = p.qty, got = 0, pallets = 0
      for (const c of cand) {
        if (left <= 0) break
        const take = Math.min(left, free(c))
        if (take <= 0) continue
        used.set(c.id, (used.get(c.id) ?? 0) + take)
        got += take; left -= take; pallets++
      }
      return {
        // FEFO không ĐÒI mốc date nào nên không có gì để mâu thuẫn với tồn — hết hàng thì màn chốt
        // báo vàng, vẫn lưu được (hàng có thể về trong ca). Chỉ MIN_PCT/EXACT mới chặn.
        ok: p.rule.kind === 'FEFO' ? true : cand.length > 0,
        qty_base: p.qty, matched_base: got, matched_pallets: pallets,
      }
    })
    return {
      item_id: it.id,
      ok: parts.every(p => p.ok),
      matched_base: parts.reduce((s, p) => s + p.matched_base, 0),
      matched_pallets: parts.reduce((s, p) => s + p.matched_pallets, 0),
      total_base: total,
      held_pallets: (wh && it.material_id) ? (heldOf.get(`${wh}::${it.material_id}`) ?? 0) : 0,
      best_pct: pcts.length ? Math.max(...pcts) : null,
      best_days: dayss.length ? Math.max(...dayss) : null,
      need_base: need,
      parts: rule.kind === 'SPLIT' ? parts : undefined,
      competing_lines: rivals.length,
      competing_base: rivals.reduce((s, x) => s + x.need, 0),
      rule_pool_base: (() => {
        const rules = rulePartsOf(rule, Math.max(need, 1)).map(p => p.rule)
        return pool.filter(c => rules.some(pr => matchesRule(c, it.material, pr))).reduce((s, c) => s + availableOf(c), 0)
      })(),
    }
  })
}

type DistBetween = (target: LocRow, from: LocRow | null | undefined) => number | null
type DistOf = (l: LocRow | null | undefined) => number | null

/** Điểm đích gần Ô NGUỒN nhất (BFS từ đích tới ô pallet); không đo được thì rơi về gần cửa, rồi mã ô. */
function nearestTo(cands: LocRow[], from: LocRow | null | undefined, distBetween: DistBetween, distOf: DistOf): LocRow | null {
  const key = (l: LocRow) => distBetween(l, from) ?? distOf(l) ?? Infinity
  return cands.slice().sort((a, b) => key(a) - key(b) || naturalCompare(a.location_code, b.location_code))[0] ?? null
}

/** Vị trí nhặt lẻ đích: đúng Loại kho phục vụ, gần pallet nhất. */
export function pickFaceFor(
  faces: LocRow[], category: string | null, from: LocRow | null | undefined, distBetween: DistBetween, distOf: DistOf,
): LocRow | null {
  return nearestTo(faces.filter(f => servesCategory(f, category) && locationTakesCategory(f.categories, category)), from, distBetween, distOf)
}

/**
 * Điểm đầu dãy để xe hạ đặt pallet xuống: đúng Loại kho phục vụ, gần Ô NGUỒN nhất. Bản trước sắp theo
 * khoảng cách tới CỬA (tham số `_from` bị bỏ không dùng) ⇒ mọi pallet của chuyến cùng đổ về một điểm
 * gần cửa, kể cả pallet nằm ở dãy tận đầu kia — đo Ba Vì 14/09: 4 điểm đặt đều để "mọi loại", pallet SCA
 * (x≈78) được giao đặt ở điểm x=65 của dãy FG01 chỉ vì nó gần Cửa sca hơn.
 */
function dropFor(
  locs: LocRow[], category: string | null, from: LocRow | null | undefined, distBetween: DistBetween, distOf: DistOf,
): LocRow | null {
  return nearestTo(locs.filter(l => l.kind === 'DROP' && servesCategory(l, category)), from, distBetween, distOf)
}

/**
 * Cửa / điểm đầu dãy có phục vụ Loại kho này không — GIAO ≥ 1 như luật chuyến chở lẫn.
 * Rỗng/NULL = phục vụ MỌI loại (mặc định, bản vẽ cũ không đổi hành vi).
 */
export function servesCategory(loc: { serve_categories?: string[] | null } | null | undefined, category: string | null | undefined): boolean {
  const list = (loc?.serve_categories ?? []).filter(Boolean)
  if (!list.length) return true
  if (!category) return true          // hàng không khai loại: không kết luận, cho qua (null-inclusive)
  return category.split('+').map(s => s.trim()).filter(Boolean).some(c => list.includes(c))
}

/** Đánh số thứ tự đi: vòng ngắn nhất từ cửa qua các VỊ TRÍ khác nhau; cùng vị trí thì tầng cao trước. */
function assignSeq(
  rows: Array<Record<string, unknown> & { from_location_id: string | null }>,
  locById: Map<string, LocRow>,
  frame: GridFrame | null, mask: Uint8Array | null, dist: Int32Array | null,
  dockId: string | null, dockLoc: LocRow | null,
) {
  const groups = new Map<string, typeof rows>()
  for (const r of rows) {
    const k = r.from_location_id ?? '(chưa đặt)'
    const arr = groups.get(k) ?? []
    arr.push(r); groups.set(k, arr)
  }
  const keys = [...groups.keys()]
  let order = keys
  if (frame && mask && dist && dockLoc && dockLoc.grid_x != null && dockLoc.grid_y != null) {
    const targets = keys.map(k => {
      const l = locById.get(k)
      return l ? footprintCells(l as unknown as GridLoc) : []
    })
    const idx = orderByNearest(frame, mask, { x: dockLoc.grid_x, y: dockLoc.grid_y }, targets)
    order = idx.map(i => keys[i])
  } else {
    // Không có bản vẽ / chưa gắn cửa: ít nhất đi theo mã vị trí cho khỏi nhảy loạn xạ
    order = keys.slice().sort((a, b) => naturalCompare(locById.get(a)?.location_code ?? a, locById.get(b)?.location_code ?? b))
  }
  let seq = 1
  for (const k of order) {
    const arr = (groups.get(k) ?? []).slice()
      .sort((a, b) => Number(b.level_no ?? 0) - Number(a.level_no ?? 0))   // tầng cao trước (hạ từ trên xuống)
    for (const r of arr) r.seq = seq++
  }
  void dockId
}

// ─── ĐÓNG VIỆC ─────────────────────────────────────────────────────────────────────────────────

/** Thủ kho quét đúng pallet đang có việc → việc XONG (điền nốt mốc chặng còn trống). */
// ─── PALLET TƯƠNG ĐƯƠNG (user chốt 14/09) ──────────────────────────────────────────────────────
// "Trên dãy có 43 pallet đều thoả điều kiện (chung một date) thì pallet nào cũng được." Kế hoạch
// GHIM một entry_id chỉ để giữ chỗ mềm giữa các chuyến; cái ghim đó KHÔNG phải mệnh lệnh. Đo Ba Vì
// 14/09: 14/17 việc đang treo có pallet tương đương ngay trong cùng ô (TB 5, nhiều nhất 10) — trước
// đó quét bất kỳ pallet nào khác cái ghim là việc bị huỷ `OTHER_PALLET` và "% làm đúng kế hoạch"
// trừ điểm người làm ĐÚNG nghiệp vụ. Tương đương = cùng ô · cùng mã · cùng NSX (tem V2: cùng HSD +
// mã lô). Cùng ô + cùng date thì mọi luật date/luân chuyển cho ra cùng kết luận, không cần so lại.
// 08/10 (user: "vẫn đúng kế hoạch — không chỉ định pallet"): lệnh chỉ tới mức DATE ⇒ pallet cùng mã cùng date ở Ô KHÁC cũng là
// đúng kế hoạch khi QUÉT (`sameDate`); đổi ghim lặng lẽ khi chuyến khác lấy mất pallet vẫn chỉ trong cùng ô (`sameKey` — giữ tuyến
// đi của kế hoạch).
type EntryKey = { location_id: string | null; material_id: string | null; production_date: string | null; expiry_date: string | null; batch: string | null }
const sameDate = (a: EntryKey, b: EntryKey) =>
  !!a.material_id && a.material_id === b.material_id
  && (a.production_date ?? '') === (b.production_date ?? '') && (a.expiry_date ?? '') === (b.expiry_date ?? '')
  && (a.batch ?? '') === (b.batch ?? '')
const sameKey = (a: EntryKey, b: EntryKey) => !!a.location_id && a.location_id === b.location_id && sameDate(a, b)
async function entryKeyOf(entryId: string): Promise<(EntryKey & { pallet_code: string | null }) | null> {
  const { data } = await supabase.from('InventoryEntry')
    .select('location_id, material_id, production_date, expiry_date, batch, pallet_code').eq('id', entryId).limit(1)
  return ((data ?? [])[0] as (EntryKey & { pallet_code: string | null }) | undefined) ?? null
}

/**
 * Thủ kho quét một pallet → đóng việc của chuyến. Khớp ĐÚNG pallet ghim thì đóng ngay; không thì tìm
 * việc treo của chuyến mà pallet ghim CÙNG MÃ CÙNG DATE với pallet vừa quét — ưu tiên việc ở đúng ô
 * vừa quét, rồi cùng dòng hàng — ⇒ đổi ghim sang pallet thật rồi đóng. Chỉ khi không có gì cùng date
 * mới trả false để controller ghi `OTHER_PALLET` (khác date — đó mới là lệch kế hoạch thật).
 */
export async function markTaskDoneByScan(
  gdoId: string, entryId: string | null, scanEntryId: string | null, actor: string | null, itemId: string | null = null,
): Promise<boolean> {
  if (!entryId) return false
  type T = { id: string; item_id: string | null; lowered_at: string | null; moved_at: string | null; needs_lower: boolean }
  const { data } = await supabase.from('wms_tasks')
    .select('id, item_id, lowered_at, moved_at, needs_lower').eq('gdo_id', gdoId).eq('entry_id', entryId).eq('status', 'PENDING').limit(1)
  let t = (data ?? [])[0] as T | undefined
  let swapped: string | null = null, otherCell = false
  if (!t) {
    const key = await entryKeyOf(entryId)
    if (!key?.location_id || !key.material_id) return false
    // ≤ 50: việc treo của MỘT mã trong MỘT chuyến (một xe ≤ ~35 pallet)
    const { data: cand } = await supabase.from('wms_tasks')
      .select('id, item_id, lowered_at, moved_at, needs_lower, seq, entry:InventoryEntry!entry_id(location_id, material_id, production_date, expiry_date, batch, pallet_code)')
      .eq('gdo_id', gdoId).eq('status', 'PENDING').eq('material_id', key.material_id)
      .order('seq').limit(MAX_TASKS_PER_PALLET)
    const rows = ((cand ?? []) as unknown as Array<T & { seq: number; entry: (EntryKey & { pallet_code: string | null }) | null }>)
      .filter(r => r.entry && sameDate(r.entry, key))
    // Đúng ô vừa quét trước (giữ tuyến đi của kế hoạch), trong đó cùng dòng hàng trước (đúng đơn); rồi mới tới ô khác
    const here = rows.filter(r => r.entry?.location_id === key.location_id), there = rows.filter(r => r.entry?.location_id !== key.location_id)
    const byItem = (xs: typeof rows) => xs.find(r => itemId && r.item_id === itemId) ?? xs[0]
    const pick = byItem(here) ?? byItem(there)
    if (!pick) return false
    t = pick
    swapped = pick.entry?.pallet_code ?? null
    otherCell = pick.entry?.location_id !== key.location_id
    await supabase.from('wms_tasks').update({ entry_id: entryId, pallet_code: key.pallet_code, updated_at: now() }).eq('id', pick.id).eq('status', 'PENDING')
  }
  const at = now()
  await supabase.from('wms_tasks').update({
    status: 'DONE', done_at: at, done_by: actor, scan_entry_id: scanEntryId,
    confirm_source: 'SCAN',
    ...(t.needs_lower && !t.lowered_at ? { lowered_at: at, lowered_by: actor } : {}),
    ...(t.moved_at ? {} : { moved_at: at, moved_by: actor }),
    updated_at: at,
  }).eq('id', t.id)
  await logEvents([{ task_id: t.id, event: 'DONE', actor, note: swapped ? `quét đủ — pallet tương đương${otherCell ? ' ở ô khác, cùng date' : ''} (kế hoạch ghim ${swapped})` : 'quét đủ' }])
  return true
}

/** Quét pallet KHÁC cùng dòng hàng → bỏ một việc treo của dòng đó (kế hoạch tự lành sau khi sắp bù). */
export async function skipOnePendingOfItem(gdoId: string, itemId: string, reason: string, actor: string | null): Promise<boolean> {
  const { data } = await supabase.from('wms_tasks')
    .select('id').eq('gdo_id', gdoId).eq('item_id', itemId).eq('status', 'PENDING')
    .order('seq', { ascending: false }).limit(1)
  const id = (data ?? [])[0]?.id as string | undefined
  if (!id) return false
  await supabase.from('wms_tasks').update({ status: 'SKIPPED', skip_reason: reason, updated_at: now() }).eq('id', id)
  await logEvents([{ task_id: id, event: 'SKIPPED', actor, note: reason }])
  return true
}

/** Chuyến khác vừa lấy mất pallet đang là việc của mình → bỏ việc đó + sắp bù cho chuyến bị mất. */
export async function skipTasksOnForeignScan(entryId: string | null, exceptGdoId: string, actor: string | null): Promise<void> {
  if (!entryId) return
  const { data } = await supabase.from('wms_tasks')
    .select('id, gdo_id').eq('entry_id', entryId).eq('status', 'PENDING').neq('gdo_id', exceptGdoId)
  const rows = (data ?? []) as { id: string; gdo_id: string }[]
  if (!rows.length) return
  // PALLET TƯƠNG ĐƯƠNG (14/09): chuyến kia chỉ mất một cái ghim, không mất hàng — còn pallet cùng ô
  // cùng date chưa ai ghim thì đổi ghim lặng lẽ, việc của họ vẫn nguyên, không huỷ, không sắp lại.
  const key = await entryKeyOf(entryId)
  const survivors: { id: string; gdo_id: string }[] = []
  if (key?.location_id && key.material_id) {
    const [{ data: same }, qaHold] = await Promise.all([
      supabase.from('InventoryEntry')
        .select('id, pallet_code, location_id, material_id, production_date, expiry_date, batch, qa_status_id, cartons_remaining, cartons_imported, cartons_reserved')
        .eq('location_id', key.location_id).eq('material_id', key.material_id).neq('id', entryId)
        .in('status', [...PICKABLE_STATUSES]).gt('cartons_remaining', 0).order('pallet_code').limit(200),
      qaHoldIds(),
    ])
    // ST-45 (15/12): pallet QA đang giữ không phải "tương đương" — cùng luật lấy hàng với bộ lập kế hoạch (isPickEligible);
    // bản cũ chỉ xét còn hàng nên ghim sang pallet bị giữ, xe nâng hạ xuống rồi cửa quét xuất mới chặn.
    const pool = ((same ?? []) as unknown as Array<EntryKey & Cand>).filter(e => sameKey(e, key) && isPickEligible(e, qaHold))
    if (pool.length) {
      const { data: taken } = await supabase.from('wms_tasks').select('entry_id').eq('status', 'PENDING')
        .in('entry_id', pool.map(p => p.id).slice(0, CHUNK_IDS))
      const busy = new Set(((taken ?? []) as { entry_id: string | null }[]).map(x => x.entry_id))
      const free = pool.filter(p => !busy.has(p.id))
      for (const r of rows) {
        const alt = free.shift()
        if (!alt) break
        await supabase.from('wms_tasks').update({ entry_id: alt.id, pallet_code: alt.pallet_code, updated_at: now() }).eq('id', r.id).eq('status', 'PENDING')
        await logEvents([{ task_id: r.id, event: 'REPLANNED', actor, note: `đổi ghim sang pallet tương đương ${alt.pallet_code} (chuyến khác đã lấy pallet cũ)` }])
        survivors.push(r)
      }
    }
  }
  const lost = rows.filter(r => !survivors.some(s => s.id === r.id))
  if (!lost.length) return
  await supabase.from('wms_tasks')
    .update({ status: 'SKIPPED', skip_reason: 'PALLET_TAKEN', updated_at: now() })
    .in('id', lost.map(r => r.id)).limit(MAX_TASKS_PER_PALLET)
  await logEvents(lost.map(r => ({ task_id: r.id, event: 'SKIPPED', actor, note: 'PALLET_TAKEN' })))
  for (const g of [...new Set(lost.map(r => r.gdo_id))]) await planGdoTasks(g, actor)
}

/**
 * `guard` — điều kiện "chưa ai đụng" phải nằm Ở MỆNH ĐỀ GHI, không chỉ lúc đọc (ST-34, 15/12): giữa lúc đọc danh sách và
 * lúc huỷ, xe nâng có thể vừa bấm ✓ Xong (ghi `lowered_at`) hoặc vừa Nhận việc — bản cũ chỉ kiểm `status = PENDING` nên
 * huỷ luôn việc vừa hạ xuống sàn. UNTOUCHED: chưa hạ / chưa đưa ra · UNTOUCHED_UNCLAIMED: thêm không ai đang cầm trong hạn.
 */
async function cancelTasks(ids: string[], actor: string | null, reason: string,
  guard: 'NONE' | 'UNTOUCHED' | 'UNTOUCHED_UNCLAIMED' = 'NONE'): Promise<number> {
  if (!ids.length) return 0
  const staleIso = new Date(Date.now() - CLAIM_TTL_MS).toISOString()
  // Chunk 300: id đi trên URL của PostgREST (kể cả filter của UPDATE) — chuyến nhiều pallet là ca thường
  const done: { id: string }[] = []
  for (let i = 0; i < ids.length; i += CHUNK_IDS) {
    let q = supabase.from('wms_tasks')
      .update({ status: 'CANCELLED', skip_reason: reason, updated_at: now() })
      .in('id', ids.slice(i, i + CHUNK_IDS)).eq('status', 'PENDING')
    if (guard !== 'NONE') q = q.is('lowered_at', null).is('moved_at', null)
    if (guard === 'UNTOUCHED_UNCLAIMED') q = q.or(`claimed_by.is.null,claimed_at.is.null,claimed_at.lt.${staleIso}`)
    const { data } = await q.select('id')
    done.push(...((data ?? []) as { id: string }[]))
  }
  await logEvents(done.map(r => ({ task_id: r.id, event: 'CANCELLED', actor, note: reason })))
  return done.length
}

/** Bỏ Bắt đầu / Huỷ / Hoàn thành chuyến → mọi việc còn treo của chuyến đó hết hiệu lực. */
export async function cancelGdoTasks(gdoId: string, reason: string, actor: string | null): Promise<number> {
  const { data } = await supabase.from('wms_tasks').select('id').eq('gdo_id', gdoId).eq('status', 'PENDING')
  return cancelTasks((data ?? []).map((r: { id: string }) => r.id), actor, reason)
}

// ─── NÚT "✓ XONG" (xe nâng tự đánh dấu — phòng quên) ───────────────────────────────────────────
// BOTH (12/09) = kho KHÔNG có xe hạ riêng (`Warehouse.separate_lowering_forklift = false`): một người vừa
// hạ vừa chuyển bấm MỘT nút "Hạ & đưa ra" — trước đó phải đổi tab hai lần + bấm hai lần cho một pallet.
export type ConfirmStage = 'LOWER' | 'MOVE' | 'BOTH'
export interface ConfirmResult { ok: true; changed: number; moved_pallets: number }

/**
 * Đánh dấu / bỏ đánh dấu một NHÓM việc (bảng xe nâng gom theo vị trí nên FE gửi cả nhóm).
 * Việc LOOSE_FEED khi xác nhận xong chặng của nó thì CHUYỂN PALLET trong tồn về vị trí nhặt lẻ —
 * thủ kho sẽ trừ thùng tại đó nên tồn phải nằm đúng chỗ (khác PICK: pallet ra cửa rồi rời kho).
 */
export async function confirmTasks(
  taskIds: string[], stage: ConfirmStage, undo: boolean, actor: string | null, actorId: string | null = null,
  // HOÀN TÁC việc nhặt lẻ (14/09): `restore = true` ⇒ ghi pallet TRỞ LẠI ô nó vừa rời. Chỉ con người
  // biết hàng đã được đẩy xuống thật hay chưa nên FE hỏi đúng một câu rồi truyền cờ này; mặc định
  // (không truyền) = chỉ bỏ dấu, tồn giữ nguyên như trước.
  restore = false,
): Promise<ConfirmResult | { ok: false; status: number; code: string; message: string }> {
  if (!taskIds.length) return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Chưa chọn việc nào' }
  const { data } = await supabase.from('wms_tasks')
    .select('id, kind, status, needs_lower, entry_id, to_location_id, lowered_at, moved_at, from_location_id, from_location_code')
    .in('id', taskIds).limit(MAX_CONFIRM)   // trần khai ở controller: một lần bấm = một nhóm ô
  const rows = (data ?? []) as {
    id: string; kind: string; status: string; needs_lower: boolean; entry_id: string | null
    to_location_id: string | null; lowered_at: string | null; moved_at: string | null
    from_location_id: string | null; from_location_code: string | null
  }[]
  if (!rows.length) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Không tìm thấy việc (có thể đã bị huỷ hoặc chuyến đã kết thúc)' }
  const open = rows.filter(r => r.status === 'PENDING')
  if (!open.length) return { ok: false, status: 409, code: 'ALREADY_DONE', message: 'Việc này đã xong hoặc không còn hiệu lực' }
  if (stage === 'BOTH') {
    // Hạ (chỉ những việc cần hạ mà chưa hạ) rồi đưa ra — hai chặng, hai vết, một cú bấm.
    if (!undo) {
      const needLower = open.filter(r => r.needs_lower && !r.lowered_at).map(r => r.id)
      if (needLower.length) {
        const low = await confirmTasks(needLower, 'LOWER', false, actor, actorId)
        if (!low.ok) return low
      }
    }
    const mv = await confirmTasks(open.map(r => r.id), 'MOVE', undo, actor, actorId, restore)
    if (undo && mv.ok) {
      // Bấm nhầm "Hạ & đưa ra" thì bỏ CẢ HAI mốc — để lại mốc "đã hạ" là kể một câu chuyện không có thật
      const lowered = open.filter(r => r.needs_lower && r.lowered_at).map(r => r.id)
      if (lowered.length) await confirmTasks(lowered, 'LOWER', true, actor, actorId)
    }
    return mv
  }
  if (stage === 'LOWER' && open.some(r => !r.needs_lower))
    return { ok: false, status: 400, code: 'NOT_LOWERABLE', message: 'Có việc không thuộc diện phải hạ' }

  const at = now()
  const patch = undo
    ? (stage === 'LOWER' ? { lowered_at: null, lowered_by: null } : { moved_at: null, moved_by: null })
    : (stage === 'LOWER' ? { lowered_at: at, lowered_by: actor } : { moved_at: at, moved_by: actor })

  // CHỈ làm việc trên dòng THẬT SỰ ĐỔI TRẠNG THÁI. Việc đã hạ vẫn giữ status PENDING (giai đoạn là
  // MỐC GIỜ, không phải status) nên lần bấm thứ hai vẫn khớp bộ lọc cũ ⇒ ghi đè mốc giờ + đẻ thêm
  // một loạt dòng sổ. Đo thật 10/09: 8 lượt bấm cùng lúc trên 5 việc = 40 dòng LOWERED cho 5 lần hạ
  // — sổ này là nguồn "giờ công theo việc" của KPI sau, nhân 8 lần là hỏng số. Bấm nhầm hai lần
  // KHÔNG phải lỗi ⇒ trả 200 với changed = 0, không ném 409 vào mặt người đang đeo găng bấm PDA.
  const todo = undo
    ? open.filter(r => (stage === 'LOWER' ? r.lowered_at : r.moved_at) != null)
    : open.filter(r => (stage === 'LOWER' ? r.lowered_at : r.moved_at) == null)
  if (!todo.length) return { ok: true, changed: 0, moved_pallets: 0 }

  // Hàng về vị trí nhặt lẻ: xác nhận = pallet ĐÃ NẰM ở đó ⇒ ghi tồn theo. Đích đầy thì KHÔNG đánh dấu
  // (không tạo ngõ cụt: việc vẫn treo, người bấm được báo chọn chỗ khác — cùng luật Fill).
  //
  // ⚠️ HAI LỖI ĐÃ VÁ 13/09 (diễn tập vận hành bắt được — app báo "đã chuyển 1 pallet" mà tồn KHÔNG đổi):
  //  1. `p_updated_by` ghi vào `InventoryEntry.updated_by`, cột này có KHOÁ NGOẠI tới `Employee(id)`.
  //     Truyền TÊN người dùng ⇒ 23503, RPC ném lỗi, pallet đứng nguyên trên kệ. Mọi cửa chuyển vị trí
  //     khác (Tồn kho · Slotting · phần dư khi quét) đều gác `updatedBy` bằng UUID hoặc null — chỗ này
  //     là chỗ DUY NHẤT lệch. ⇒ nhận `actorId` riêng, chỉ nhận UUID.
  //  2. `error` của RPC bị VỨT và `movedPallets++` chạy vô điều kiện ⇒ đếm SỐ LẦN THỬ chứ không phải
  //     số lần chuyển được, nên hỏng vẫn báo thành công. Thủ kho ra vị trí nhặt lẻ thì không có hàng,
  //     mà sổ tồn vẫn nói pallet nằm trên kệ. Nay chỉ tính khi RPC trả "OK|…", hỏng thì việc VẪN TREO.
  let movedPallets = 0
  // Chiều xuôi (hành vi cũ, giữ nguyên): về vị trí nhặt lẻ. Chiều hoàn tác + `restore`: về lại ô
  // xuất phát — cùng RPC, cùng luật sức chứa, ô cũ đầy thì KHÔNG bỏ dấu (không tạo trạng thái
  // "dấu đã bỏ mà hàng ghi lửng lơ"). Ở đường BOTH cờ restore chỉ đi vào lượt MOVE (lượt LOWER
  // kế tiếp nhận mặc định false) nên pallet chỉ được ghi lại MỘT lần.
  // CHỈ chặng MOVE ghi tồn (ST-12, 14/12): bản cũ lọc không theo chặng nên bấm "đã hạ" đã ghi pallet sang ô
  // nhặt lẻ (pallet mới nằm dưới sàn cạnh kệ), "Hạ & đưa ra" chuyển HAI lần, và Fill đếm pallet vừa hạ cả
  // "đang có ở ô lẻ" lẫn "đang có lệnh" (moved_at còn trống — xem ST-09).
  const looseMoves = stage !== 'MOVE' ? [] : todo.filter(x => x.kind === 'LOOSE_FEED' && x.entry_id
    && (undo ? restore && x.from_location_id : x.to_location_id))
  // Vết cho SỔ CHUYỂN VỊ TRÍ (17/09) — gom theo ô ĐÍCH rồi ghi một lượt sau vòng lặp. Xem
  // `services/palletMoveLog.ts`: nút ✓ Xong là cửa DUY NHẤT trong app đổi chỗ pallet chỉ bằng một
  // nhát bấm (không quét tem), nên nó càng phải để lại dòng tra cứu được.
  const logByDest = new Map<string, MovedPallet[]>()
  // Hỏng giữa lô (ô đầy ở pallet thứ 3…): bản cũ return NGAY ⇒ pallet 1–2 đã đổi ô mà việc chưa đánh dấu và
  // Sổ chuyển vị trí không có dòng nào (ST-12). Nay dừng vòng, vẫn ghi sổ + đánh dấu phần ĐÃ chuyển, rồi báo lỗi.
  let failure: { ok: false; status: number; code: string; message: string } | null = null
  const notMoved = new Set<string>()
  // Pallet đã dồn: RPC kéo cả nhóm theo đầu nhóm — chụp tem con TRƯỚC vòng chuyển để ghi sổ ô nguồn.
  const kidsOf = new Map<string, RideAlongChild[]>()
  for (const k of await groupChildrenOf(looseMoves.map(r => r.entry_id as string)))
    kidsOf.set(k.head_id, [...(kidsOf.get(k.head_id) ?? []), k])
  const rideByDest = new Map<string, RideAlongChild[]>()
  for (const r of looseMoves) {
    if (failure) { notMoved.add(r.id); continue }
    const dest = undo ? r.from_location_id : r.to_location_id
    const { data: mv, error: mvErr } = await supabase.rpc('move_pallets_to_location', {
      p_ids: [r.entry_id], p_location_id: dest,
      p_updated_by: UUID_RE.test(actorId ?? '') ? actorId : null,
      p_update_date: at.slice(0, 10), p_now: at,
    })
    const msg = String(mv ?? '')
    if (msg.startsWith('FULL')) {
      notMoved.add(r.id)
      failure = undo
        ? { ok: false, status: 409, code: 'LOCATION_FULL', message: `Ô cũ ${r.from_location_code ?? ''} đã đầy — chưa ghi lại được. Dấu ✓ vẫn giữ; chuyển pallet ở trang Tồn kho nếu hàng chưa đưa xuống.` }
        : { ok: false, status: 409, code: 'LOCATION_FULL', message: `Vị trí nhặt lẻ đã đầy — đổi vị trí đến rồi bấm lại (pallet ${r.from_location_code ?? ''}).` }
      continue
    }
    if (mvErr || !msg.startsWith('OK')) {
      recordServerError('be', `LOOSE_FEED chuyển pallet hỏng (${undo ? 'hoàn tác' : 'xác nhận'}): ${mvErr?.message ?? `RPC trả "${msg}"`}`,
        409, 'MOVE_FAILED', '/wms/directed/tasks/confirm')
      notMoved.add(r.id)
      failure = {
        ok: false, status: 409, code: 'MOVE_FAILED',
        message: undo
          ? `Chưa ghi lại được pallet về ô ${r.from_location_code ?? ''} — dấu ✓ vẫn giữ, thử lại.`
          : `Chưa chuyển được pallet ${r.from_location_code ?? ''} về vị trí nhặt lẻ — việc vẫn còn đó, thử lại hoặc đổi vị trí đến.`,
      }
      continue
    }
    movedPallets++
    if (dest) {
      const arr = logByDest.get(dest) ?? []
      // Hoàn tác thì hai đầu đảo chiều: pallet đang ở ô nhặt lẻ, quay về ô cũ.
      arr.push({
        entry_id: r.entry_id as string,
        from_location_id: undo ? r.to_location_id : r.from_location_id,
        from_location_code: undo ? null : r.from_location_code,
      })
      logByDest.set(dest, arr)
      const kids = kidsOf.get(r.entry_id as string)
      if (kids) rideByDest.set(dest, [...(rideByDest.get(dest) ?? []), ...kids])
    }
  }
  for (const [dest, kids] of rideByDest)
    await logRideAlong(kids, dest, { actor_id: UUID_RE.test(actorId ?? '') ? actorId : null, actor_name: actor, where: '/wms/directed/tasks/confirm' })
  for (const [dest, moved] of logByDest)
    await logPalletMoves({
      moved, to_location_id: dest, actor_id: UUID_RE.test(actorId ?? '') ? actorId : null, actor_name: actor,
      note: undo ? 'Hoàn tác ✓ Xong — ghi pallet về ô cũ (Việc cần làm)' : 'Hạ xuống kho lẻ — ✓ Xong ở Việc cần làm',
      where: '/wms/directed/tasks/confirm',
    })

  // CAS trên chính cột mốc giờ: hai người bấm cùng lúc thì chỉ một lượt khớp `is null`, lượt kia
  // trả 0 dòng ⇒ không ghi đè mốc, không ghi sổ lần hai.
  const confirmIds = todo.map(r => r.id).filter(id => !notMoved.has(id))
  if (!confirmIds.length) return failure ?? { ok: true, changed: 0, moved_pallets: movedPallets }
  let q = supabase.from('wms_tasks')
    .update({ ...patch, confirm_source: undo ? null : 'MANUAL', updated_at: at })
    .in('id', confirmIds).eq('status', 'PENDING').limit(MAX_CONFIRM)
  const col = stage === 'LOWER' ? 'lowered_at' : 'moved_at'
  q = undo ? q.not(col, 'is', null) : q.is(col, null)
  const { data: upd } = await q.select('id')
  const changed = ((upd ?? []) as { id: string }[]).length
  await logEvents(((upd ?? []) as { id: string }[]).map(r => ({
    task_id: r.id, event: undo ? 'REPLANNED' : (stage === 'LOWER' ? 'LOWERED' : 'MOVED'), actor,
    note: undo ? `bỏ đánh dấu ${stage}${restore ? ' — pallet ghi lại về ô cũ' : ''}` : null,
  })))
  if (failure) return { ...failure, message: movedPallets ? `Đã chuyển ${movedPallets} pallet. ${failure.message}` : failure.message }
  return { ok: true, changed, moved_pallets: movedPallets }
}

// ─── NÚT "NHẬN" — việc CHUNG có người cầm (12/09) ─────────────────────────────────────────────
// Bảng "Cần hạ" là việc chung toàn kho: hai xe hạ cùng ca nhìn cùng dòng số 1 và cùng chạy tới cùng ô.
// Nhận = KHOÁ MỀM `CLAIM_TTL_MS`: không bấm ✓ Xong trong hạn thì việc tự nhả (xe hỏng, đổi ca…), không
// ai bị kẹt; và KHÔNG chặn người khác bấm ✓ Xong (Hướng dẫn là chỉ đường, không phải rào).
export const CLAIM_TTL_MS = 10 * 60_000
export interface ClaimResult { ok: true; changed: number; held_by: string | null }

export async function claimTasks(
  taskIds: string[], actorId: string | null, actor: string | null, undo: boolean,
): Promise<ClaimResult | { ok: false; status: number; code: string; message: string }> {
  if (!taskIds.length) return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Chưa chọn việc nào' }
  if (!actorId) return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Không xác định được người nhận việc' }
  const at = now()
  if (undo) {
    const { data } = await supabase.from('wms_tasks')
      .update({ claimed_by: null, claimed_at: null, updated_at: at })
      .in('id', taskIds).eq('claimed_by', actorId).limit(MAX_CONFIRM).select('id')
    const ids = ((data ?? []) as { id: string }[]).map(r => r.id)
    await logEvents(ids.map(id => ({ task_id: id, event: 'UNCLAIMED', actor })))
    return { ok: true, changed: ids.length, held_by: null }
  }
  // CAS: chỉ giành được việc KHÔNG ai giữ, hoặc người giữ đã quá hạn, hoặc chính mình (bấm lại = gia hạn)
  const stale = new Date(Date.now() - CLAIM_TTL_MS).toISOString()
  const { data } = await supabase.from('wms_tasks')
    .update({ claimed_by: actorId, claimed_at: at, updated_at: at })
    .in('id', taskIds).eq('status', 'PENDING').limit(MAX_CONFIRM)   // trần khai: một lần bấm = một nhóm ô
    .or(`claimed_by.is.null,claimed_at.lt.${stale},claimed_by.eq.${actorId}`)
    .select('id')
  const ids = ((data ?? []) as { id: string }[]).map(r => r.id)
  await logEvents(ids.map(id => ({ task_id: id, event: 'CLAIMED', actor })))
  let heldBy: string | null = null
  if (!ids.length) {
    // Thua: nói ai đang giữ để người bấm biết đường đi việc khác. `claimed_by` KHÔNG có FK sang Employee
    // (nhân sự nghỉ việc vẫn giữ được vết) nên không embed được — tra tên bằng câu thứ hai, không có thì in id.
    const { data: holder } = await supabase.from('wms_tasks')
      .select('claimed_by').in('id', taskIds).not('claimed_by', 'is', null).limit(1)
    const hid = ((holder ?? []) as { claimed_by: string | null }[])[0]?.claimed_by ?? null
    if (hid) {
      const { data: emp } = await supabase.from('Employee').select('name').eq('id', hid).maybeSingle()
      heldBy = (emp as { name?: string | null } | null)?.name ?? hid
    }
  }
  return { ok: true, changed: ids.length, held_by: heldBy }
}
