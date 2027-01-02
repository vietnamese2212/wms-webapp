// TRUNG TÂM CẢNH BÁO (Đợt 2 roadmap 06/08) — quét điều kiện SỐNG, đồng bộ vòng đời vào
// bảng alert_events, bắn Web Push cho cảnh báo MỚI.
//
// Nguyên tắc:
//   · Điều kiện tính SỐNG mỗi lượt quét — hết điều kiện là cảnh báo TỰ ĐÓNG (resolved_at),
//     không bắt user "resolve" tay. Ack chỉ là "tôi biết rồi" (ẩn khỏi list mặc định).
//   · %Date dùng DUY NHẤT computePctDate (luật CLAUDE.md) — RPC chỉ prefilter SIÊU TẬP.
//   · Không pg_cron → quét LƯỜI kiểu cleanupOldPhotos: gọi khi có traffic, throttle 10'/instance.
//   · Rule nào quét LỖI thì bỏ qua vòng đó (không resolve oan cảnh báo của rule đó).
//   · Ngưỡng TÙY BIẾN qua SystemSetting `alert_thresholds` (user yêu cầu 10/08 — vd 10%→15%);
//     THRESHOLDS = MẶC ĐỊNH khi chưa cấu hình. Sửa ở tab "Cài đặt ngưỡng" trang Thông báo
//     (quyền wms_settings.manage_system); validator ở systemSettingController.
import { randomUUID } from 'crypto'
import { supabase } from '../lib/supabase'
import { computePctDate, type SupplierOverride } from '../utils/shelfLife'
import { qtyLabel } from '../utils/qtyUnits'
import { utcMs } from '../utils/dates'
import { docksHeldTooLong, dockHolderList, DOCK_RELEASE_HINT } from '../utils/dockNote'
import { fetchAllByIdChunks, fetchAllRowsParallel } from '../utils/pagination'
import { recordBackgroundFailure } from '../utils/response'
import { sendPushToPerm } from './pushService'

export const THRESHOLDS = {
  PCT_WARN: 20,          // %Date ≤ 20 → WARNING (khớp ngưỡng đỏ các màn tồn kho)
  PCT_CRIT: 10,          // %Date ≤ 10 → CRITICAL
  GATE_WARN_MIN: 90,     // xe trong cổng chưa ra ≥ 90 phút (khớp mốc đỏ Control Tower)
  GATE_CRIT_MIN: 180,
  TRIP_LATE_DAYS: 14,    // chỉ soi chuyến trễ trong 14 ngày gần (đừng quét cả lịch sử)
  TRIP_STUCK_HOURS: 6,   // chuyến bắt đầu > 6h chưa hoàn thành
  WEIGH_WARN_PCT: 5,     // |cân − KL tính| > 5% (khớp cột đỏ trang Phiếu cân)
  WEIGH_CRIT_PCT: 15,
  PACKING_UNRECV_WARN_H: 12,  // pallet SX ghi sổ đóng gói > 12h mà kho CHƯA quét nhận (user duyệt 13/08)
  PACKING_UNRECV_CRIT_H: 24,
  EXPIRY_WINDOW_DAYS: 120, // cửa sổ prefilter RPC (siêu tập — quyết định thật ở computePctDate)
  // Xe ĐÃ RA khỏi cổng: false = cảnh báo GATE_DWELL tự ẩn (hành vi gốc) · true = GIỮ LẠI cho người
  // vận hành xem rồi tự bấm "Đã biết" (user chốt 19/08 — có kho muốn truy cứu vì sao xe nằm lâu).
  GATE_KEEP_AFTER_EXIT: false,
  // Bảo mật (03/09) — CỐ Ý không cho cấu hình: hạ ngưỡng nhầm là cảnh báo dò mật khẩu im lặng biến mất.
  AUTH_LOCK_WARN: 3,     // ≥3 tài khoản KHÁC NHAU bị khoá trong 1 giờ → WARNING (dò mật khẩu rải)
  AUTH_LOCK_CRIT: 10,    // ≥10 → CRITICAL
  ADMIN_IP_MEMORY_DAYS: 30, // superadmin đăng nhập từ IP chưa thấy trong 30 ngày → WARNING
}
export type AlertThresholds = typeof THRESHOLDS

// CỐ Ý KHÔNG cho cấu hình (audit hardcode 13/08 rà lại, giữ nguyên có lý do — đừng "dọn" thành cờ):
// · EXPIRY_WINDOW_DAYS — prefilter, TỰ suy từ PCT_WARN ở dưới; cho chỉnh tay = user hạ nhầm rồi
//   cảnh báo cận date im lặng biến mất (đúng lớp lỗi "rule chết câm" đã dính 06/08).
// · Cửa sổ quét 48h (gate) / 24h (lỗi BE) / 7 ngày (pallet chưa nhận) — biên KỸ THUẬT của lượt quét
//   lười, không phải chính sách; nới ra chỉ làm nặng mỗi lượt quét mà không đổi việc phải làm.

// Khóa cho phép tùy biến (UI: tab "Cài đặt ngưỡng" trang Thông báo).
// TRIP_LATE_DAYS mở từ 13/08 — "soi ngược bao xa" là CHÍNH SÁCH vận hành, kho tồn đọng nhiều
// chứng từ cũ cần nới; các hằng còn lại CỐ Ý không mở, xem ghi chú dưới THRESHOLDS.
export const ALERT_TH_CONFIG_KEYS = [
  'PCT_WARN', 'PCT_CRIT', 'GATE_WARN_MIN', 'GATE_CRIT_MIN',
  'TRIP_STUCK_HOURS', 'TRIP_LATE_DAYS', 'WEIGH_WARN_PCT', 'WEIGH_CRIT_PCT',
  'PACKING_UNRECV_WARN_H', 'PACKING_UNRECV_CRIT_H',
] as const

// Ngưỡng hiệu lực = mặc định đắp giá trị user lưu; cache 30s như getLabelFormat (mỗi lượt quét
// 1 câu đọc là thừa — cờ đổi rất hiếm, TTL 30s đủ cho các instance serverless khác bắt kịp).
let _thCache: { value: AlertThresholds; at: number } | null = null
export async function getAlertThresholds(): Promise<AlertThresholds> {
  if (_thCache && Date.now() - _thCache.at < 30_000) return _thCache.value
  const t: AlertThresholds = { ...THRESHOLDS }
  try {
    const { data } = await supabase.from('SystemSetting').select('value').eq('key', 'alert_thresholds').maybeSingle()
    const v = (data?.value ?? {}) as Record<string, unknown>
    for (const k of ALERT_TH_CONFIG_KEYS) {
      const n = Number(v[k])
      if (Number.isFinite(n) && n > 0) t[k] = n
    }
    t.GATE_KEEP_AFTER_EXIT = v.GATE_KEEP_AFTER_EXIT === true   // boolean riêng, không đi qua vòng số
  } catch { /* đọc lỗi → dùng mặc định, đừng làm chết lượt quét */ }
  // Cửa sổ prefilter EXPIRY phải PHỦ ngưỡng cảnh báo: item %Date ≤ PCT_WARN còn tối đa
  // PCT_WARN% × shelf-life ngày. 6×PCT_WARN giữ nguyên 120 ngày ở mặc định 20% và tự nới khi tăng.
  t.EXPIRY_WINDOW_DAYS = Math.max(THRESHOLDS.EXPIRY_WINDOW_DAYS, Math.ceil(6 * t.PCT_WARN))
  _thCache = { value: t, at: Date.now() }
  return t
}
export function invalidateAlertThresholdsCache(): void { _thCache = null }

// Sổ rule DUY NHẤT — alertController lấy danh sách filter từ đây (bug 13/08: RULES chép tay thiếu
// PACKING_UNRECEIVED → filter rule mới bị lọc rớt âm thầm). Thêm rule mới = thêm vào mảng này.
export const ALERT_RULES = ['EXPIRY', 'GATE_DWELL', 'TRIP_LATE', 'WEIGH_DIFF', 'BE_ERRORS', 'PACKING_UNRECEIVED', 'AUTH_LOCKOUT', 'ADMIN_NEW_IP'] as const
export type AlertRule = typeof ALERT_RULES[number]
/** Rule nêu tên đăng nhập / IP quản trị: danh sách + chuông chỉ tới người có quyền Quản lý người dùng. */
export const SECURITY_RULES = ['AUTH_LOCKOUT', 'ADMIN_NEW_IP'] as const satisfies readonly AlertRule[]
export interface AlertCandidate {
  rule: AlertRule
  dedup_key: string
  severity: 'CRITICAL' | 'WARNING'
  warehouse_id: string | null
  warehouse_name?: string | null   // scanner tự đắp sau (resolve tên 1 lần/lượt quét)
  category: string | null
  title: string
  detail: string
  object_url: string | null
}

const now = () => new Date().toISOString()
const vnToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const nf = (n: number) => n.toLocaleString('vi-VN', { maximumFractionDigits: 1 })
const fmtDMY = (d: string | null | undefined) => {
  if (!d) return '?'
  const [y, m, day] = d.slice(0, 10).split('-')
  return `${day}/${m}/${y}`
}

// ── R1: Tồn cận %Date ────────────────────────────────────────────────────────
async function ruleExpiry(TH: AlertThresholds): Promise<AlertCandidate[]> {
  const { data, error } = await supabase.rpc('alerts_expiry_candidates', { p_days: TH.EXPIRY_WINDOW_DAYS })
  if (error) throw new Error(error.message)
  type Cand = {
    warehouse_id: string | null; warehouse_name: string | null
    material_id: string; material_code: string | null; short_name: string | null; category: string | null
    entry_unit: string | null; base_unit: string | null; units_per_carton: number | null
    production_date: string | null; expiry_date: string | null; shelf_life_days: number | null; ncc_id: string | null
    mat_shelf_life_days: number | null
    supplier_shelf_life_overrides: SupplierOverride[] | null
    qty_base: number; pallets: number
  }
  // Gộp per (kho, mã): mỗi mã 1 cảnh báo/kho — lô nào dưới ngưỡng mới tính (tránh trăm alert/lô)
  const byKey = new Map<string, { c: Cand; worst: number; lots: number; qty: number; pallets: number }>()
  for (const c of ((data ?? []) as Cand[])) {
    const pct = computePctDate(
      { production_date: c.production_date, expiry_date: c.expiry_date, shelf_life_days: c.shelf_life_days, ncc_id: c.ncc_id },
      { shelf_life_days: c.mat_shelf_life_days, supplier_shelf_life_overrides: c.supplier_shelf_life_overrides },
    )
    if (pct == null || pct > TH.PCT_WARN) continue
    const key = `EXPIRY|${c.warehouse_id ?? ''}|${c.material_id}`
    const cur = byKey.get(key)
    if (cur) {
      cur.worst = Math.min(cur.worst, pct); cur.lots++
      cur.qty += Number(c.qty_base); cur.pallets += Number(c.pallets)
    } else byKey.set(key, { c, worst: pct, lots: 1, qty: Number(c.qty_base), pallets: Number(c.pallets) })
  }
  return [...byKey.entries()].map(([key, g]) => ({
    rule: 'EXPIRY' as const, dedup_key: key,
    severity: g.worst <= TH.PCT_CRIT ? 'CRITICAL' as const : 'WARNING' as const,
    warehouse_id: g.c.warehouse_id, category: g.c.category,
    title: `Tồn cận date: ${g.c.material_code ?? '?'} — %Date thấp nhất ${nf(g.worst)}%`,
    // Số lượng hiển thị PHẢI qua qtyLabel ("N thùng + M hộp") — luật BASE UNIT của CLAUDE.md;
    // ghi số base thô thì mã 1 CAR=48 HOP hiện "48" mà thực chất là 1 thùng (check-app 06/08).
    detail: `${g.c.short_name ?? g.c.material_code ?? ''} tại ${g.c.warehouse_name ?? 'kho ?'}: ${g.lots} lô ≤ ${TH.PCT_WARN}%Date, ${qtyLabel(g.qty, g.c)} / ${g.pallets} pallet`,
    // Mở Tồn kho ĐÃ LỌC sẵn đúng mã + kho (user chốt 06/08) — bấm vào là thấy ngay lô nào cận date,
    // không phải tự gõ lại mã. Trang Inventory đọc 2 param này rồi xoá khỏi URL.
    object_url: `/wms/inventory?${g.c.warehouse_id ? `warehouse_id=${g.c.warehouse_id}&` : ''}search=${encodeURIComponent(g.c.material_code ?? '')}`,
  }))
}

// ── R2: Xe nằm trong cổng quá lâu ────────────────────────────────────────────
async function ruleGateDwell(TH: AlertThresholds): Promise<AlertCandidate[]> {
  const cutWarn = new Date(Date.now() - TH.GATE_WARN_MIN * 60_000).toISOString()
  const floor48 = new Date(Date.now() - 48 * 3600_000).toISOString()
  const { data, error } = await supabase.from('gate_registrations')
    .select('id, license_plate, warehouse_id, warehouse_type, direction, content, entry_at, company_name_raw')
    .not('entry_at', 'is', null).is('exit_at', null)
    .gte('entry_at', floor48).lte('entry_at', cutWarn)
    .order('entry_at').limit(500)
  if (error) throw new Error(error.message)
  return (data ?? []).map((g) => {
    const mins = Math.round((Date.now() - utcMs(g.entry_at as string)) / 60_000)
    return {
      rule: 'GATE_DWELL' as const, dedup_key: `GATE|${g.id}`,
      severity: mins >= TH.GATE_CRIT_MIN ? 'CRITICAL' as const : 'WARNING' as const,
      warehouse_id: (g.warehouse_id as string | null) ?? null,
      category: (g.warehouse_type as string | null) ?? null,
      title: `Xe ${g.license_plate ?? '?'} trong cổng ${Math.floor(mins / 60)}h${String(mins % 60).padStart(2, '0')}p chưa ra`,
      detail: `${g.direction === 'OUTBOUND' ? 'Chiều xuất' : 'Chiều nhập'} · vào ${new Date(utcMs(g.entry_at as string)).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' })}${g.company_name_raw ? ` · ${g.company_name_raw}` : ''}${g.content ? ` · ${g.content}` : ''}`,
      object_url: '/tms/gate',
    }
  })
}

// ── R3: Chuyến xuất trễ ngày / bắt đầu lâu chưa xong ─────────────────────────
const DOCK_HELD_HOURS = 24
async function ruleTripLate(TH: AlertThresholds): Promise<AlertCandidate[]> {
  const today = vnToday()
  const floor = new Date(Date.now() - TH.TRIP_LATE_DAYS * 86400_000)
    .toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  const out: AlertCandidate[] = []

  const { data: late, error: e1 } = await supabase.from('GroupDeliveryOrder')
    .select('id, group_code, warehouse_id, warehouse_type, delivery_date, status, awaiting_sap, plan_dropped')
    .in('status', ['PENDING', 'IN_PROGRESS', 'PAUSED'])
    .gte('delivery_date', floor).lt('delivery_date', today)
    .order('delivery_date').limit(500)
  if (e1) throw new Error(e1.message)
  for (const g of (late ?? [])) {
    if (g.awaiting_sap === true || g.plan_dropped === true) continue  // chuyến bất động/ngừng — có màn riêng
    out.push({
      rule: 'TRIP_LATE', dedup_key: `TRIP|${g.id}|LATE`, severity: 'WARNING',
      warehouse_id: (g.warehouse_id as string | null) ?? null,
      category: (g.warehouse_type as string | null) ?? null,
      title: `Chuyến ${g.group_code} trễ ngày xuất (${fmtDMY(g.delivery_date as string)})`,
      detail: `Trạng thái ${g.status} — ngày xuất đã qua mà chưa hoàn thành. Xuất tiếp / đổi ngày ở Kế hoạch xuất / hủy.`,
      object_url: `/wms/outbound/${g.id}`,
    })
  }

  const cutStuck = new Date(Date.now() - TH.TRIP_STUCK_HOURS * 3600_000).toISOString()
  const { data: stuck, error: e2 } = await supabase.from('GroupDeliveryOrder')
    .select('id, group_code, warehouse_id, warehouse_type, started_at, delivery_date')
    .eq('status', 'IN_PROGRESS').is('scan_completed_at', null)
    .lte('started_at', cutStuck).gte('delivery_date', floor)
    .order('started_at').limit(500)
  if (e2) throw new Error(e2.message)
  for (const g of (stuck ?? [])) {
    const hrs = Math.floor((Date.now() - utcMs(g.started_at as string)) / 3600_000)
    out.push({
      rule: 'TRIP_LATE', dedup_key: `TRIP|${g.id}|STUCK`, severity: 'WARNING',
      warehouse_id: (g.warehouse_id as string | null) ?? null,
      category: (g.warehouse_type as string | null) ?? null,
      title: `Chuyến ${g.group_code} bắt đầu ${hrs}h chưa hoàn thành`,
      detail: `Bắt đầu xuất từ ${new Date(utcMs(g.started_at as string)).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' })} — kiểm tra vướng gì (thiếu hàng / quên bấm Hoàn thành).`,
      object_url: `/wms/outbound/${g.id}`,
    })
  }

  // 24/10 (rà chuỗi điều vận): hai lỗ của R3 — (a) cảnh báo từng chuyến chỉ soi TRIP_LATE_DAYS ngày ⇒ chuyến kẹt lâu hơn TỰ BIẾN dù vẫn mở;
  // (b) chuyến bán hàng hoàn thành mà tài xế / ĐVVT chưa xác nhận "Đã giao" không ai nhắc. Mỗi kho MỘT dòng tổng (không dội từng chuyến);
  // đếm bằng RPC trip_overdue_counts (không kéo dòng). Đã giao: chỉ soi 30 ngày gần, quá UNDELIVERED_DAYS ngày.
  const UNDELIVERED_DAYS = 2
  const { data: od, error: e3 } = await supabase.rpc('trip_overdue_counts', {
    p_before: floor, p_since: new Date(Date.now() - 30 * 86400_000).toISOString(), p_delivered_before: new Date(Date.now() - UNDELIVERED_DAYS * 86400_000).toISOString(),
  })
  if (e3) throw new Error(e3.message)
  for (const r of ((od ?? []) as { warehouse_id: string | null; kind: string; n: number; oldest: string | null }[])) {
    const n = Number(r.n)
    if (!n) continue
    out.push(r.kind === 'OLD_OPEN'
      ? { rule: 'TRIP_LATE', dedup_key: `TRIP_OLD|${r.warehouse_id ?? '-'}`, severity: 'WARNING', warehouse_id: r.warehouse_id, category: null,
          title: `${n} chuyến quá ngày xuất hơn ${TH.TRIP_LATE_DAYS} ngày vẫn chưa xong`,
          detail: `Cũ nhất ${fmtDMY(r.oldest ?? '')} — cảnh báo từng chuyến chỉ soi ${TH.TRIP_LATE_DAYS} ngày gần nên các chuyến này không còn hiện riêng. Xuất tiếp, đổi ngày hoặc xoá kế hoạch ở Điều vận.`,
          object_url: '/wms/outbound' }
      : { rule: 'TRIP_LATE', dedup_key: `TRIP_UNDELIVERED|${r.warehouse_id ?? '-'}`, severity: 'WARNING', warehouse_id: r.warehouse_id, category: null,
          title: `${n} chuyến bán hàng hoàn thành quá ${UNDELIVERED_DAYS} ngày chưa xác nhận "Đã giao"`,
          detail: `Hoàn thành sớm nhất ${new Date(utcMs(r.oldest ?? '')).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })} — tài xế / ĐVVT xác nhận ở Kế hoạch VC → Đặt lịch (nút Đã giao).`,
          object_url: '/tms/bookings' })
  }

  // Xe giữ CỬA quá 24 giờ: cửa chỉ nhả khi chuyến hoàn thành, nên một chuyến quên bấm là chiếm suất cửa mãi (02/01/2027: cửa Sca Kho Ba Vì bị
  // hai chuyến giữ từ 16/09 và 22/12, xe thật không vào được). Mỗi cửa MỘT cảnh báo, không cắt theo ngày giao — giữ càng lâu càng phải báo.
  const { data: held, error: e4 } = await supabase.from('GroupDeliveryOrder')
    .select('id, group_code, license_plate, warehouse_id, dock_location_id, dock_assigned_at')
    .in('status', ['IN_PROGRESS', 'PAUSED']).not('dock_location_id', 'is', null)
    .lte('dock_assigned_at', new Date(Date.now() - DOCK_HELD_HOURS * 3600_000).toISOString())
    .order('dock_assigned_at').limit(500)
  if (e4) throw new Error(e4.message)
  const byDock = docksHeldTooLong((held ?? []) as { id: string; group_code: string | null; license_plate: string | null; warehouse_id: string | null; dock_location_id: string | null; dock_assigned_at: string | null }[], Date.now(), DOCK_HELD_HOURS)
  if (byDock.size) {
    const { data: locs, error: e5 } = await supabase.from('Location').select('id, location_code').in('id', [...byDock.keys()].slice(0, 300))
    if (e5) throw new Error(e5.message)
    const codeOf = new Map((locs ?? []).map(l => [String(l.id), l.location_code as string]))
    for (const [dock, gs] of byDock) out.push({
      rule: 'TRIP_LATE', dedup_key: `DOCK|${dock}`, severity: 'WARNING', warehouse_id: gs[0].warehouse_id, category: null,
      title: `Cửa ${codeOf.get(dock) ?? ''} bị ${gs.length} xe giữ quá một ngày`,
      detail: `${dockHolderList(gs)} — ${DOCK_RELEASE_HINT}`,
      object_url: gs.length === 1 ? `/wms/outbound/${gs[0].id}` : '/wms/outbound',
    })
  }
  return out
}

// ── R4: Lệch cân vs KL tính từ chuyến ────────────────────────────────────────
async function ruleWeighDiff(TH: AlertThresholds): Promise<AlertCandidate[]> {
  const { data, error } = await supabase.from('WeighTicket')
    .select('id, ticket_no, license_plate, net_kg, gdo_id, weigh_date')
    .eq('weigh_date', vnToday()).eq('is_complete', true).not('gdo_id', 'is', null)
    .gt('net_kg', 0).order('id').limit(500)
  if (error) throw new Error(error.message)
  const tickets = (data ?? []) as { id: string; ticket_no: string | null; license_plate: string | null; net_kg: number; gdo_id: string }[]
  if (!tickets.length) return []

  const gdoIds = [...new Set(tickets.map(tk => tk.gdo_id))]
  type Est = { gdo_id: string; kg_planned: number | null; kg_actual: number | null; items_total: number; items_missing: number }
  const estById = new Map<string, Est>()
  for (let i = 0; i < gdoIds.length; i += 300) {
    const { data: ests, error: estErr } = await supabase.rpc('gdo_weight_estimates', { p_gdo_ids: gdoIds.slice(i, i + 300) })
    if (estErr) throw estErr   // đọc lỗi mà coi là "không có số" ⇒ lượt quét tự đóng mọi cảnh báo lệch cân đang mở
    for (const e of ((ests ?? []) as Est[])) estById.set(e.gdo_id, e)
  }
  // đủ mọi chuyến (chia lô 300): chuyến thiếu kho thì cảnh báo thành "toàn hệ thống", kho nào cũng thấy
  const gdos = await fetchAllByIdChunks(gdoIds, chunk => supabase.from('GroupDeliveryOrder')
    .select('id, group_code, warehouse_id, warehouse_type').in('id', chunk).order('id')) as { id: string; group_code: string; warehouse_id: string | null; warehouse_type: string | null }[]
  const gdoById = new Map(gdos.map(g => [g.id, g]))

  const out: AlertCandidate[] = []
  for (const tk of tickets) {
    const est = estById.get(tk.gdo_id)
    // Có mã thiếu KL khai báo (dấu *) → KL tính không đáng tin, đừng báo oan
    if (!est || est.items_missing > 0) continue
    const kg = est.kg_actual ?? est.kg_planned
    if (!kg || kg <= 0) continue
    const diffPct = Math.abs(Number(tk.net_kg) - kg) / kg * 100
    if (diffPct <= TH.WEIGH_WARN_PCT) continue
    const g = gdoById.get(tk.gdo_id)
    out.push({
      rule: 'WEIGH_DIFF', dedup_key: `WEIGH|${tk.id}`,
      severity: diffPct > TH.WEIGH_CRIT_PCT ? 'CRITICAL' : 'WARNING',
      warehouse_id: (g?.warehouse_id as string | null) ?? null,
      category: (g?.warehouse_type as string | null) ?? null,
      title: `Lệch cân ${nf(diffPct)}%: xe ${tk.license_plate ?? '?'} (phiếu ${tk.ticket_no ?? tk.id})`,
      detail: `Cân ${nf(Number(tk.net_kg))} kg vs KL tính ${nf(kg)} kg — chuyến ${g?.group_code ?? tk.gdo_id}. Kiểm tra thiếu/thừa hàng hoặc KL khai báo mã.`,
      object_url: '/wms/weigh-tickets',
    })
  }
  return out
}

// ── R5: Lỗi hệ thống BE trong 24h ────────────────────────────────────────────
async function ruleBeErrors(): Promise<AlertCandidate[]> {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString()
  // Bỏ 503 (quá tải / chưa sẵn sàng) — tình huống đã lường trước, không phải lỗi app.
  // Cùng lý do và cùng câu lọc với /api/telemetry/digest (xem `isSoftStatus` utils/response.ts).
  const { count, error } = await supabase.from('error_logs')
    .select('id', { count: 'exact', head: true }).eq('source', 'be').gte('created_at', since)
    .or('status.is.null,status.neq.503')
  if (error) throw new Error(error.message)
  if (!count) return []
  return [{
    rule: 'BE_ERRORS', dedup_key: `BEERR|${vnToday()}`, severity: 'CRITICAL',
    warehouse_id: null, category: null,
    title: `${count} lỗi hệ thống (backend) trong 24h`,
    detail: 'Soi bảng error_logs (staging/production tương ứng) — lỗi 5xx do app tự ghi lại.',
    object_url: null,
  }]
}

// ── R6: Pallet SX ghi sổ đóng gói quá hạn mà kho CHƯA quét nhận (user duyệt 13/08) ──
// Gộp PER KHO (nhà máy) — tránh trăm alert lẻ mỗi pallet; RPC làm NOT EXISTS trong SQL.
// Tự đóng khi kho quét nhận hết / pallet ra khỏi cửa sổ 7 ngày.
async function rulePackingUnreceived(TH: AlertThresholds): Promise<AlertCandidate[]> {
  const { data, error } = await supabase.rpc('alerts_packing_unreceived', { p_hours: TH.PACKING_UNRECV_WARN_H, p_window_days: 7 })
  if (error) throw new Error(error.message)
  type Row = { warehouse_id: string | null; n: number; oldest_hours: number }
  return ((data ?? []) as Row[]).map(r => ({
    rule: 'PACKING_UNRECEIVED' as const,
    dedup_key: `PACKUNRECV|${r.warehouse_id ?? ''}`,
    severity: Number(r.oldest_hours) >= TH.PACKING_UNRECV_CRIT_H ? 'CRITICAL' as const : 'WARNING' as const,
    warehouse_id: r.warehouse_id, category: null,
    title: `Sổ đóng gói: ${Number(r.n).toLocaleString('vi-VN')} pallet SX ghi sổ > ${TH.PACKING_UNRECV_WARN_H}h kho chưa nhận`,
    detail: `Pallet lâu nhất đã ${nf(Number(r.oldest_hours))}h chưa được kho quét nhập — đối chiếu với xưởng (hàng thất lạc / quên quét nhập).`,
    object_url: '/wms/packing?tab=log&received=NO',   // mở Sổ pallet đã LỌC sẵn "SX tạo — kho chưa nhận"
  }))
}

// ── R7: Nhiều tài khoản bị KHOÁ đăng nhập trong 1 giờ (dò mật khẩu rải nhiều tài khoản, 03/09) ──
// Nguồn = auth_login_events reason='LOCKED' (migration 20260903). 1 tài khoản gõ sai là chuyện thường;
// NHIỀU tài khoản khác nhau cùng bị khoá trong 1 giờ mới là dấu hiệu tấn công. Tự đóng khi hết cửa sổ 1h.
async function ruleAuthLockout(TH: AlertThresholds): Promise<AlertCandidate[]> {
  const since = new Date(Date.now() - 3600_000).toISOString()
  const { data, error } = await supabase.from('auth_login_events')
    .select('email, ip').eq('reason', 'LOCKED').gte('created_at', since).limit(1000)
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as { email: string | null; ip: string | null }[]
  const accounts = new Set(rows.map(r => (r.email ?? '').toLowerCase()).filter(Boolean))
  const ips = new Set(rows.map(r => r.ip).filter(Boolean))
  if (accounts.size < TH.AUTH_LOCK_WARN) return []
  return [{
    rule: 'AUTH_LOCKOUT', dedup_key: `AUTHLOCK|${vnToday()}`,
    severity: accounts.size >= TH.AUTH_LOCK_CRIT ? 'CRITICAL' : 'WARNING',
    warehouse_id: null, category: null,
    title: `${accounts.size} tài khoản bị khoá đăng nhập trong 1 giờ (${ips.size} địa chỉ IP)`,
    detail: `Dấu hiệu dò mật khẩu: ${[...accounts].slice(0, 5).join(', ')}${accounts.size > 5 ? '…' : ''}. Kiểm tra Quản lý người dùng (badge Khoá), nhật ký auth_login_events; cân nhắc đổi mật khẩu các tài khoản này.`,
    object_url: '/masterdata/users',
  }]
}

// ── R8: Superadmin đăng nhập từ IP CHƯA TỪNG THẤY (03/09) ─────────────────────
// Tài khoản toàn quyền đăng nhập thành công từ địa chỉ mới trong 24h qua mà 30 ngày trước đó chưa thấy
// email đó đăng nhập từ IP đó. Cảnh báo per (email, ip), tự đóng sau 24h (đợt mới nếu IP lạ khác).
async function ruleAdminNewIp(TH: AlertThresholds): Promise<AlertCandidate[]> {
  const { data: admins, error: e0 } = await supabase.from('Employee').select('id, email').eq('is_superadmin', true).limit(100)
  if (e0) throw new Error(e0.message)
  const adminEmails = new Set(((admins ?? []) as { email: string | null }[]).map(a => (a.email ?? '').toLowerCase()).filter(Boolean))
  if (!adminEmails.size) return []
  const memory = new Date(Date.now() - TH.ADMIN_IP_MEMORY_DAYS * 86400_000).toISOString()
  const recent = new Date(Date.now() - 24 * 3600_000).toISOString()
  // HỎI DB TRẢ TẬP (email, ip) — ĐỪNG kéo dòng về rồi tự dựng tập bằng vòng lặp. Bản cũ
  // `.select(...).limit(5000)` KHÔNG vượt được trần ~1.000 dòng của PostgREST nên chỉ thấy 1.000
  // lượt CŨ NHẤT trong 30 ngày: đo 13/09 lúc 02:48 thì 11 GIỜ đăng nhập gần nhất nằm ngoài tầm
  // — mà "IP lạ" hoàn toàn là chuyện của dòng MỚI, nên cảnh báo im lặng đúng lúc cần kêu và càng
  // đông người dùng càng mù thêm. Số dòng nay bị chặn bởi SỐ CẶP (đo: 14) chứ không bởi số lượt.
  const { data, error } = await supabase.rpc('admin_login_ip_pairs', {
    p_emails: [...adminEmails].slice(0, 100), p_memory: memory, p_recent: recent,
  })
  if (error) throw new Error(error.message)
  const pairs = (data ?? []) as { email: string; ip: string; has_old: boolean; has_new: boolean; first_new_at: string | null }[]
  // email có lịch sử >24h — ngày đầu bật (chưa có lịch sử) thì KHÔNG báo oan mọi IP
  const hasHistory = new Set(pairs.filter(p => p.has_old).map(p => p.email))
  return pairs.filter(p => p.has_new && !p.has_old && hasHistory.has(p.email)).map(p => ({
    rule: 'ADMIN_NEW_IP' as const, dedup_key: `ADMINIP|${p.email}|${p.ip}`, severity: 'WARNING' as const,
    warehouse_id: null, category: null,
    title: `Tài khoản quản trị ${p.email} đăng nhập từ IP mới ${p.ip}`,
    detail: `Lúc ${new Date(p.first_new_at ?? Date.now()).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })} — IP này chưa thấy trong ${TH.ADMIN_IP_MEMORY_DAYS} ngày. Không phải bạn? Đổi mật khẩu admin ngay và soi nhật ký quản trị.`,
    object_url: '/masterdata/users',
  }))
}

// ── Đồng bộ vòng đời + push cảnh báo MỚI ─────────────────────────────────────
const SCAN_INTERVAL_MS = 10 * 60_000
const FORCE_INTERVAL_MS = 20_000   // nút "Quét lại" / QA — vẫn đủ chặn spam liên hồi
let _lastScanAt = 0

export async function runAlertScan(force = false): Promise<void> {
  const min = force ? FORCE_INTERVAL_MS : SCAN_INTERVAL_MS
  if (Date.now() - _lastScanAt < min) return
  _lastScanAt = Date.now()
  try {
    // Vercel chạy nhiều bản song song, mỗi bản có mốc riêng trong bộ nhớ: giành lượt ở DB để chỉ một bản quét + báo chuông.
    // Lỗi giành lượt (hàm chưa có / DB bận) ⇒ quét như cũ.
    const { data: mine, error: claimErr } = await supabase.rpc('alert_scan_claim', { p_min_seconds: Math.floor(min / 1000) - 1 })
    if (!claimErr && mine === false) return
    const TH = await getAlertThresholds()
    const found: AlertCandidate[] = []
    const okRules: AlertRule[] = []
    const runners: [AlertRule, () => Promise<AlertCandidate[]>][] = [
      ['EXPIRY', () => ruleExpiry(TH)], ['GATE_DWELL', () => ruleGateDwell(TH)],
      ['TRIP_LATE', () => ruleTripLate(TH)], ['WEIGH_DIFF', () => ruleWeighDiff(TH)],
      ['BE_ERRORS', ruleBeErrors],
      ['PACKING_UNRECEIVED', () => rulePackingUnreceived(TH)],
      ['AUTH_LOCKOUT', () => ruleAuthLockout(TH)], ['ADMIN_NEW_IP', () => ruleAdminNewIp(TH)],
    ]
    for (const [rule, fn] of runners) {
      try { found.push(...await fn()); okRules.push(rule) }
      catch (e) {
        // KHÔNG để rule chết CÂM: check-app 06/08 phát hiện rule EXPIRY nổ 42883 suốt từ lúc ship
        // mà không ai biết (console.error trên serverless không ai đọc) — tính năng "có" mà không
        // chạy còn nguy hơn không có. Ghi error_logs → digest hằng ngày dựng cờ đỏ + chính rule
        // BE_ERRORS sẽ nổi cảnh báo ngay vòng quét này.
        console.error(`[alerts] rule ${rule} lỗi (bỏ qua vòng này):`, e)
        // Quá tải (chạm trần câu lệnh lúc DB bận) ≠ rule hỏng: ghi 503 để digest đếm vào overload,
        // không dựng cờ đỏ và gửi email báo hỏng khi app vẫn chạy bình thường.
        recordBackgroundFailure(`[alerts] rule ${rule} lỗi: ${String((e as Error)?.message ?? e)}`,
          'ALERT_RULE_FAILED', `alertScanner/${rule}`, e)
      }
    }
    if (!okRules.length) return
    const t = now()

    // Đắp TÊN KHO (user góp ý 06/08: "thông báo chung phải nói rõ kho nào") — resolve 1 lần
    {
      const { data: whs } = await supabase.from('Warehouse').select('id, name').limit(1000)
      const nameOf = new Map((whs ?? []).map(w => [String(w.id), w.name as string]))
      for (const f of found) if (f.warehouse_id && !f.warehouse_name) f.warehouse_name = nameOf.get(String(f.warehouse_id)) ?? null
    }

    // Nạp dòng hiện có theo dedup_key (kể cả đã resolved — unique toàn cục)
    type ExRow = { id: string; dedup_key: string; first_seen: string; pushed_at: string | null
      ack_by: string | null; ack_at: string | null; resolved_at: string | null }
    const exByKey = new Map<string, ExRow>()
    const keys = found.map(f => f.dedup_key)
    // Khoá dài ~80 ký tự: 300 khoá một lượt là URL 24 KB ⇒ PostgREST từ chối, và lỗi đó từng bị bỏ qua ⇒ từ ~150 cảnh báo mở trở lên thì MỖI
    // lượt quét coi tất cả là mới: báo chuông lại cả loạt và mất dấu "Đã biết" (16/12). Chia lô theo độ dài URL, lỗi đọc thì ném.
    for (const r of await fetchAllByIdChunks(keys, chunk => supabase.from('alert_events')
      .select('id, dedup_key, first_seen, pushed_at, ack_by, ack_at, resolved_at').in('dedup_key', chunk).order('id')) as ExRow[]) exByKey.set(r.dedup_key, r)

    // Upsert theo dedup_key — FULL RECORD merge trong JS (chuẩn upload): dòng cũ giữ first_seen/
    // pushed_at/ack; dòng resolved tái xuất hiện = ĐỢT MỚI (first_seen mới, push lại, xóa ack).
    const newOnes: (AlertCandidate & { id: string })[] = []
    const rows = found.map(f => {
      const ex = exByKey.get(f.dedup_key)
      const reopened = !!ex?.resolved_at
      const isNew = !ex || reopened
      const id = ex?.id ?? randomUUID()
      if (isNew) newOnes.push({ ...f, id })
      return {
        id, rule: f.rule, dedup_key: f.dedup_key, severity: f.severity,
        warehouse_id: f.warehouse_id, warehouse_name: f.warehouse_name ?? null, category: f.category,
        title: f.title, detail: f.detail, object_url: f.object_url,
        last_seen: t,
        resolved_at: null,
        updated_at: t,
        // Dòng cũ: KHÔNG gửi first_seen / pushed_at / ack_* — người dùng vừa bấm "Đã biết" giữa lượt quét thì ghi lại bản đọc trước đó là mất dấu
        ...(isNew ? { first_seen: t, pushed_at: null, ack_by: null, ack_at: null, created_at: t } : {}),
      }
    })
    for (let i = 0; i < rows.length; i += 500) {
      const batch = rows.slice(i, i + 500)
      // Cùng lô lẫn dòng có/không created_at → PostgREST dựng cột theo HỢP các key (bẫy NULL-đè).
      // Tách 2 lô theo hình dạng để không đè created_at cũ thành NULL.
      const withCreated = batch.filter(r => 'created_at' in r)
      const withoutCreated = batch.filter(r => !('created_at' in r))
      for (const part of [withCreated, withoutCreated]) {
        if (!part.length) continue
        const { error } = await supabase.from('alert_events').upsert(part, { onConflict: 'dedup_key' })
        if (error) console.error('[alerts] upsert lỗi:', error.message)
      }
    }

    // Tự đóng: dòng OPEN của các rule ĐÃ QUÉT OK mà không còn trong kết quả
    const liveKeys = new Set(found.map(f => f.dedup_key))
    const openRows = await fetchAllRowsParallel(() => supabase.from('alert_events')
      .select('id, dedup_key, rule').in('rule', okRules).is('resolved_at', null).order('id'))
    let closable = (openRows as { id: string; dedup_key: string; rule: string }[])
      .filter(r => !liveKeys.has(r.dedup_key))
    // Chế độ GIỮ LẠI (Cài đặt ngưỡng): xe ĐÃ RA thì cảnh báo KHÔNG tự đóng — người vận hành xem
    // rồi tự "Đã biết". Chỉ miễn đóng đúng ca "đã ra"; dòng rớt khỏi ứng viên vì lý do khác
    // (nới ngưỡng, quá cửa sổ quét 48h) vẫn đóng như cũ — giữ lại cả đám đó là rác vĩnh viễn.
    if (TH.GATE_KEEP_AFTER_EXIT) {
      const gateIds = closable.filter(r => r.rule === 'GATE_DWELL')
        .map(r => r.dedup_key.split('|')[1]).filter(Boolean)
      const exited = new Set<string>()
      for (let i = 0; i < gateIds.length; i += 300) {
        const { data: gs } = await supabase.from('gate_registrations')
          .select('id').in('id', gateIds.slice(i, i + 300)).not('exit_at', 'is', null)
        for (const g of (gs ?? []) as { id: string }[]) exited.add(g.id)
      }
      closable = closable.filter(r => !(r.rule === 'GATE_DWELL' && exited.has(r.dedup_key.split('|')[1] ?? '')))
    }
    const closeIds = closable.map(r => r.id)
    for (let i = 0; i < closeIds.length; i += 300) {
      await supabase.from('alert_events')
        .update({ resolved_at: t, updated_at: t }).in('id', closeIds.slice(i, i + 300))
    }

    // Push cảnh báo MỚI — gộp per (kho, rule): tiêu đề nêu RÕ TÊN KHO (user góp ý 06/08),
    // tách theo rule để cài đặt chuông per-trường-hợp lọc được từng người (notification_prefs).
    const byWhRule = new Map<string, (AlertCandidate & { id: string })[]>()
    for (const a of newOnes) {
      const k = `${a.warehouse_id ?? ''}|${a.rule}`
      byWhRule.set(k, [...(byWhRule.get(k) ?? []), a])
    }
    for (const [, list] of byWhRule) {
      const first = list[0]
      const crit = list.filter(a => a.severity === 'CRITICAL').length
      const whLabel = first.warehouse_name ?? (first.warehouse_id ? 'kho ?' : 'toàn hệ thống')
      const security = (SECURITY_RULES as readonly string[]).includes(first.rule)
      await sendPushToPerm(security ? 'user_admin' : 'alerts', 'view', first.warehouse_id, {
        title: `${whLabel}: ${list.length} cảnh báo mới${crit ? ` (${crit} nghiêm trọng)` : ''}`,
        body: list.slice(0, 3).map(a => `· ${a.title}`).join('\n') + (list.length > 3 ? `\n… +${list.length - 3}` : ''),
        url: '/wms/alerts',
        tag: `alerts-${first.warehouse_id ?? 'all'}-${first.rule}`,
      }, first.rule)
      const ids = list.map(a => a.id)
      for (let i = 0; i < ids.length; i += 300) {
        await supabase.from('alert_events')
          .update({ pushed_at: now(), updated_at: now() }).in('id', ids.slice(i, i + 300))
      }
    }
  } catch (e) { console.error('[alerts] scan lỗi:', e) }
}
