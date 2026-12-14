// Dữ liệu bên ngoài → tab "Kế hoạch xuất": CRUD trên bảng RAW khvc_lines (tầng 2 điều vận).
// Nguồn: upload KHVC (uploadKhvc lưu song song); tương lai plan-app/SAP. Cho sửa/xóa tay khi cần.
// Phân trang bắt buộc (bảng có thể hàng triệu dòng). Enrich per-trang: đã sinh chuyến chưa + DO đã sẵn sàng (raw).
import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { supabase } from '../../lib/supabase'
import { ok, fail, failAny } from '../../utils/response'
import { safeFilterValue } from '../../utils/search'
import { fetchAllByIdChunks, fetchAllRowsParallel } from '../../utils/pagination'
import { replanKhvcGroups, looseHeldGdoIds } from '../wms/outboundController'
import { notLoadableDos, FLOW_LABEL } from '../../services/sapFlow'
import { logOutboundEvents, actorOf, type OutboundEventInput } from '../../services/outboundEvents'
import { categoryAllowed } from '../../utils/categoryScope'
import { heldSlotsByVehicle, slotHeldBlockingCategory, slotHeldBlockingDate } from '../../utils/bookingGuards'

const now = () => new Date().toISOString()

// REPLAN sau CRUD (user chốt 02/08): Xuất là KẾT QUẢ DẪN XUẤT của Kế hoạch xuất — sửa/xóa/thêm dòng
// tại đây phải TỰ DỘI xuống chuyến. AUGMENT: lỗi replan không làm hỏng thao tác CRUD gốc (đã ghi raw);
// trả kèm `replan` (hoặc `replan_error`) để FE hiện kết quả.
async function replanAfterCrud(req: Request, groupCodes: string[]): Promise<{ replan?: Record<string, unknown>; replan_error?: string }> {
  try { return { replan: await replanKhvcGroups(req, groupCodes) } }
  catch (e) { console.error('[khvc replan]', e); return { replan_error: String(e) } }
}

// DO đã có dữ liệu VL06O chưa (raw, bỏ dòng OBSOLETE — dòng SAP đã bỏ thì derive cũng không dùng).
// KHÔNG còn chặn nhập (user chốt 03/08: điều vận nạp kế hoạch TRƯỚC khi có VL06O) — chỉ dùng để
// báo cho người nhập biết dòng này sẽ ra chuyến CHỜ dữ liệu.
async function doMissingInRaw(doNo: string): Promise<boolean> {
  const { data } = await supabase.from('erp_outbound_orders')
    .select('id').eq('od_number', doNo).neq('sync_status', 'OBSOLETE').limit(1)
  return !(data ?? []).length
}

// SCOPE KHO cho CRUD (fix check-app 02/08 — lỗ CŨ nhưng nặng lên khi CRUD sinh được chuyến):
// uploadKhvc gác 403 file mang Số xe kho ngoài phạm vi, còn create/update/delete từng KHÔNG gác
// → user kho A ghi được raw kế hoạch kho B (replan may mắn 403 trong processVehicleGroups nhưng
// raw đã lệch). Kho suy từ ĐOẠN ĐẦU Số xe (Mãkho_X_ddmmyy_stt) — cùng cách uploadKhvc.
// Trả chuỗi lỗi = chặn 403; null = qua. Mã kho không tồn tại → qua (validation derive sẽ báo).
// G3-01 (14/12, rà Gemini nhóm 3): so mã kho KHÔNG phân biệt hoa / thường (tiền tố "qa61wh_" từng lọt vì không khớp "QA61WH") và gác cả
// cột Kho (`warehouse_code`) khai riêng — bản cũ chỉ soi tiền tố Số xe nên khai Số xe lạ + Kho của kho khác là ghi được.
async function khvcScopeError(req: Request, groupCodes: (string | null | undefined)[], whCodesExtra: (string | null | undefined)[] = []): Promise<string | null> {
  if (req.user?.warehouse_scope === 'NATIONAL') return null
  const scope = req.user?.warehouse_ids ?? []
  const whCodes = [...new Set([...groupCodes.map(g => String(g ?? '').split('_')[0]), ...whCodesExtra.map(c => String(c ?? ''))]
    .map(c => c.trim().toUpperCase()).filter(Boolean))]
  if (!whCodes.length) return null
  const { data } = await supabase.from('Warehouse').select('id, code').in('code', whCodes)
  const outside = whCodes.filter(c => {
    const w = ((data ?? []) as { id: string; code: string }[]).find(x => String(x.code).toUpperCase() === c)
    return w && !scope.includes(w.id)
  })
  return outside.length ? `Ngoài phạm vi kho — Số xe thuộc kho: ${outside.join(', ')}` : null
}

/** SAP-05 (14/12): mã các kho được giao (viết hoa) để cắt ĐỌC Kế hoạch xuất theo `warehouse_code` — null = không giới hạn.
 *  Cột này luôn = tiền tố Số xe, viết hoa (đo staging 14/12: 168/168 dòng). */
async function allowedWhCodes(req: Request): Promise<string[] | null> {
  if (req.user?.is_superadmin === true || req.user?.warehouse_scope === 'NATIONAL') return null
  const ids = req.user?.warehouse_ids ?? []
  const out = new Set<string>()
  for (let i = 0; i < ids.length; i += 300) {
    const { data } = await supabase.from('Warehouse').select('code').in('id', ids.slice(i, i + 300))
    for (const w of (data ?? []) as { code: string | null }[]) if (w.code) out.add(String(w.code).trim().toUpperCase())
  }
  return [...out]
}

// SỬA NGÀY XUẤT phụ thuộc TÌNH TRẠNG chuyến (user chốt 02/08): chuyến ĐANG XUẤT / ĐÃ HOÀN THÀNH
// → ngày là sự thật vận hành, KHÔNG đổi từ KH (replan vốn skip chuyến bận ⇒ đổi được raw thì
// KH lệch chuyến vĩnh viễn). PENDING/PAUSED/chưa sinh chuyến → đổi tự do, replan dội xuống.
// `newDate` (tùy chọn) để gác thêm luật CẤM DỜI SANG TƯƠNG LAI khi chuyến ĐÃ BẮT ĐẦU.
// Bug thật đo 03/08: chuyến đã Bắt đầu + đã ghi nhận số, TẠM DỪNG rồi dời ngày —
//   · cửa "sửa trên đơn" (updateGDO/patchGDO): 422 FUTURE_DATE (đúng luật CLAUDE.md)
//   · cửa "Kế hoạch xuất" (updateKhvc/bulk-date): CHO QUA 200  ⇒ ĐƯỜNG LÁCH
// Lách được là tạo NGÕ CỤT: tồn đã trừ thật mà chuyến nằm ở ngày tương lai. Trạng thái PAUSED
// KHÔNG nằm trong danh sách chặn cũ nên lỗ này ẩn sau nút "Tạm dừng". Muốn hoãn sang ngày khác
// thì phải Bỏ bắt đầu (hoàn số đã ghi + trả tồn) TRƯỚC — cùng hướng dẫn với futureShiftError.
async function dateLockedGroups(groupCodes: string[], newDate?: string | null): Promise<Map<string, string>> {
  const locked = new Map<string, string>()
  const nd = newDate ? String(newDate).slice(0, 10) : null
  const todayVN = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  for (let i = 0; i < groupCodes.length; i += 300) {
    const { data } = await supabase.from('GroupDeliveryOrder')
      .select('group_code, status, started_at, delivery_date')
      .in('group_code', groupCodes.slice(i, i + 300))
    for (const g of ((data ?? []) as { group_code: string; status: string; started_at: string | null; delivery_date: string | null }[])) {
      if (g.status === 'COMPLETED') {
        locked.set(g.group_code, 'Chuyến bên Xuất ĐÃ HOÀN THÀNH — ngày không đổi được nữa'); continue
      }
      if (g.status === 'IN_PROGRESS') {
        locked.set(g.group_code, 'Chuyến bên Xuất ĐANG XUẤT HÀNG — chờ hoàn thành hoặc Tạm dừng chuyến rồi mới đổi ngày'); continue
      }
      // ĐÃ BẮT ĐẦU (kể cả đang TẠM DỪNG) + dời sang TƯƠNG LAI → chặn
      if (g.started_at && nd && nd > todayVN && nd !== String(g.delivery_date ?? '').slice(0, 10)) {
        const [yy, mm, dd] = nd.split('-')
        locked.set(g.group_code, `Chuyến ĐÃ BẮT ĐẦU xuất hàng — không dời Ngày xuất sang ${dd}/${mm}/${yy} (tương lai). `
          + 'Muốn hoãn sang ngày khác: vào chuyến bấm "Bỏ bắt đầu" (hoàn số đã ghi + trả tồn về kho) rồi dời ngày; '
          + 'nếu hàng đã bốc lên xe thì Hoàn thành theo số thực xuất, phần rớt lại lên kế hoạch ngày mới.')
      }
    }
  }
  return locked
}

// Cap an toàn cho filter chéo "Trong DO SAP" (đối xứng erpOrderController): tập DO của cửa sổ đưa vào .in()
// không được quá lớn → vượt thì bỏ filter + trả cảnh báo (không cắt âm thầm). Ngày đơn lẻ luôn dưới ngưỡng.
// 800 ≈ 9KB URL. ĐO 27/07 trên PostgREST staging: 1000 giá trị 9 ký tự = 9,8KB → 200; 1300 = 12,7KB
// → đứt kết nối. Cap cũ 1500 (≈16KB) là VƯỢT NGƯỠNG — lọc rộng sẽ lỗi thay vì hiện cảnh báo.
const DOSAP_FILTER_CAP = 800

// v2.2 — luật XÓA an toàn: dòng Kế hoạch mà chuyến đã sinh CÓ HÀNG ĐÃ QUÉT → CHẶN xóa cứng.
type KDelRow = { id: string; group_code: string }
/** Tình trạng chuyến bên Xuất của từng Số xe — dùng chung cho gác xoá ở tab Kế hoạch xuất (`classifyKhvcDelete`) và cửa "Mở lại" / Huỷ của
 *  bàn ghép xe (17/10: bàn rút xe được kể cả chuyến đã quét / đang xuất — nhưng phải HỎI một lần và báo kho). Số xe chưa có chuyến ⇒ không có mục. */
export type OutboundHold = { gdo_id: string; status: string; scanned: number; loose_held: boolean }
export async function outboundHoldState(gcs0: string[]): Promise<Map<string, OutboundHold>> {
  const gcs = [...new Set(gcs0)]
  const out = new Map<string, OutboundHold>()
  for (let i = 0; i < gcs.length; i += 100) {
    const { data: gdos } = await supabase.from('GroupDeliveryOrder').select('id, group_code, status').in('group_code', gcs.slice(i, i + 100))
    const gcByGdoId = new Map<string, string>()
    for (const g of ((gdos ?? []) as { id: string; group_code: string; status: string }[])) { gcByGdoId.set(g.id, g.group_code); out.set(g.group_code, { gdo_id: g.id, status: g.status, scanned: 0, loose_held: false }) }
    const gdoIds = [...gcByGdoId.keys()]
    if (!gdoIds.length) continue
    const { data: dvs } = await supabase.from('OutboundDelivery').select('id, gdo_id').in('gdo_id', gdoIds)
    const gcByDo = new Map<string, string>()
    for (const d of ((dvs ?? []) as { id: string; gdo_id: string }[])) { const gc = gcByGdoId.get(d.gdo_id); if (gc) gcByDo.set(d.id, gc) }
    const doIds = [...gcByDo.keys()]
    if (doIds.length) {
      const its = await fetchAllByIdChunks(doIds, c => supabase.from('OutboundItem').select('do_id, cartons_scanned').in('do_id', c).order('id')) as { do_id: string; cartons_scanned: number }[]
      for (const it of (its ?? [])) { const h = out.get(gcByDo.get(it.do_id) ?? ''); if (h) h.scanned += Number(it.cartons_scanned) || 0 }
    }
    const held = await looseHeldGdoIds(gdoIds)
    for (const gid of held) { const h = out.get(gcByGdoId.get(gid) ?? ''); if (h) h.loose_held = true }
  }
  return out
}

export async function classifyKhvcDelete(rows: KDelRow[]): Promise<{ deletable: KDelRow[]; blocked: (KDelRow & { reason: string })[] }> {
  // CẤM xóa kế hoạch của chuyến ĐÃ HOÀN THÀNH / ĐANG XUẤT (user chốt 03/08: "user xóa đi các đơn hàng
  // Kế hoạch xuất mà bên Xuất đã hoàn thành — việc này là không được phép"). Chuyến đã xuất là CHỨNG TỪ:
  // xóa nguồn của nó làm mất đường đối chiếu SAP↔thực xuất. Chặn theo TRẠNG THÁI, không chỉ theo "đã quét"
  // (chuyến hoàn thành với 0 thùng quét vẫn là chuyến đã chốt).
  // Chuyến đang GIỮ HÀNG NHẶT LẺ (soạn — hàng vật lý đã rời pallet xuống vị trí chờ, user chốt
  // 05/08): chặn xóa kế hoạch, user gỡ trả hàng nhặt lẻ trên chuyến trước rồi mới được xóa.
  const hold = await outboundHoldState(rows.map(r => r.group_code))
  const deletable: KDelRow[] = [], blocked: (KDelRow & { reason: string })[] = []
  for (const r of rows) {
    const h = hold.get(r.group_code)
    if (h?.status === 'COMPLETED') blocked.push({ ...r, reason: 'Chuyến bên Xuất ĐÃ HOÀN THÀNH — không xóa được kế hoạch của chuyến đã xuất (muốn sửa số thì sửa DO ở tab DO SAP)' })
    else if (h?.status === 'IN_PROGRESS') blocked.push({ ...r, reason: 'Chuyến bên Xuất ĐANG XUẤT HÀNG — chờ hoàn thành hoặc Tạm dừng chuyến rồi mới sửa kế hoạch' })
    else if (h?.loose_held) blocked.push({ ...r, reason: 'Chuyến đang GIỮ HÀNG NHẶT LẺ ở vị trí chờ — gỡ trả hàng nhặt lẻ trên chuyến rồi mới xóa kế hoạch' })
    else if (h && h.scanned > 0) blocked.push({ ...r, reason: 'Chuyến đã có hàng đã quét — không xóa cứng' })
    else deletable.push(r)
  }
  return { deletable, blocked }
}

const STR_FIELDS = [
  'group_code', 'do_no', 'warehouse_code', 'npp', 'veh_type', 'dvvt',
  // SAP-10 (14/12): `source` / `sync_status` là cột HỆ THỐNG (DISPATCH = bàn ghép xe ghi, OBSOLETE = SAP đã bỏ) — không nhận từ người gọi
  'priority', 'cs', 'note', 'booking_category',
] as const

// ── 13/10 — ĐẠI PHẪU Kế hoạch xuất (user chốt): kho dùng BÀN GHÉP XE thì bàn là cửa ghi DUY NHẤT của sổ này ─────────────────
// Dòng `source='DISPATCH'` (bàn ghi lúc Xác nhận) KHÔNG sửa / đổi ngày / xoá / thêm DO ở tab Kế hoạch xuất: ĐVVT · dòng xe đổi
// ngay trên bàn (xe đã chốt vẫn đổi, PATCH /tms/dispatch/trips/:id ghi thẳng xuống đây); thêm / bớt DO hay dời ngày thì "Mở lại"
// xe trên bàn. Vì sao: tới 13/10 sổ này có HAI chủ — đổi ĐVVT ở đây thì bàn vẫn in ĐVVT lúc xác nhận (hai cửa cùng một sổ khác
// luật). Dòng EXCEL / MANUAL (kho chưa dùng bàn) sửa như cũ. KHÔNG cờ cấu hình — khoá theo NGUỒN TỪNG DÒNG, kho dùng bàn tự
// nhiên chỉ có dòng loại này. Cửa của chính điều vận (khvc/remove · renumber · Mở lại) không đi qua đây.
const FROM_DISPATCH_CODE = 'KHVC_LINE_FROM_DISPATCH'
const fromDispatchMsg = (gc: string) =>
  `Số xe ${gc} do bàn ghép xe ghi — đổi ĐVVT / dòng xe ngay trên bàn (Điều vận → Bàn ghép xe → bấm xe); thêm / bớt DO hay dời ngày thì "Mở lại" xe trên bàn.`

// ── LOẠI KHO BOOKING (cửa đặt lịch) — luật khoá cứng user chốt 03/08 ─────────────────────────
// 1 Số xe CHỈ 1 giá trị. Trigger DB `khvc_booking_category_uniform` là lá chắn cuối; ở đây gác sớm
// để trả lỗi tiếng Việt rõ ràng + ÉP theo xe (thêm dòng vào xe đã có cửa thì theo cửa đó, y hệt
// cách Ngày xuất đã làm — 1 xe vật lý 1 ngày, 1 xe 1 cửa).
async function resolveBookingCategory(req: Request, raw: unknown): Promise<{ value: string } | { error: string; status: number }> {
  const v = String(raw ?? '').trim()
  if (!v) return { error: 'Thiếu "Loại kho booking" — cửa đặt lịch là bắt buộc (1 Số xe chỉ 1 loại)', status: 400 }
  const { data } = await supabase.from('LookupValue').select('value').eq('type', 'warehouse_type')
  const byUpper = new Map(((data ?? []) as { value: string }[]).map(x => [String(x.value).trim().toUpperCase(), String(x.value).trim()]))
  const hit = byUpper.get(v.toUpperCase())
  if (!hit) return { error: `Loại kho booking "${v}" không có trong danh mục (hợp lệ: ${[...byUpper.values()].join(', ')})`, status: 400 }
  if (!categoryAllowed(req, hit)) return { error: `Loại kho booking "${hit}" ngoài phạm vi loại kho của bạn`, status: 403 }
  return { value: hit }
}

// Xe ĐANG GIỮ khung giờ của cửa CŨ thì không cho đổi cửa âm thầm: đổi xong khung đang giữ thuộc
// cửa khác = dữ liệu tự mâu thuẫn. Bắt nhả khung trước (KHÔNG tự nhả hộ — mất chỗ âm thầm còn tệ hơn).
// Luật + cách đo nằm ở `utils/bookingGuards` (dùng chung với gác ĐỔI NGÀY — cùng một họ lỗi).
async function bookedSlotBlockingCategory(groupCode: string, newCat: string): Promise<string | null> {
  return slotHeldBlockingCategory((await heldSlotsByVehicle([groupCode])).get(groupCode), newCat)
}

// Đổi NGÀY xuất khi xe đang giữ khung giờ của NGÀY KHÁC → chặn per-xe (trả Map gc→lý do).
async function dateBlockedByHeldSlot(groupCodes: string[], newDate: string): Promise<Map<string, string>> {
  const held = await heldSlotsByVehicle(groupCodes)
  const out = new Map<string, string>()
  for (const gc of groupCodes) {
    const msg = slotHeldBlockingDate(held.get(gc), newDate)
    if (msg) out.set(gc, msg)
  }
  return out
}

function pickFields(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of STR_FIELDS) if (f in body) { const v = body[f]; out[f] = v == null || v === '' ? null : String(v).trim() }
  if ('export_date' in body) { const v = body.export_date; out.export_date = v == null || v === '' ? null : String(v) }
  // DÒNG XE CON (uuid, 23/09) — cột FK, KHÔNG đi qua nhánh String() chung: chuỗi rác tới Postgres là 22P02 → 500.
  // Validate ở resolveVehicleModel; ở đây chỉ chuẩn hoá rỗng → null.
  if ('vehicle_model_id' in body) { const v = body.vehicle_model_id; out.vehicle_model_id = v == null || v === '' ? null : String(v).trim() }
  return out
}

// ── DÒNG XE CON (mã SAP) — thuộc tính CẤP XE như cửa đặt lịch (1 xe vật lý = 1 dòng xe): kho chỉ quan tâm
// dòng CHA (veh_type) để booking, điều vận chọn dòng CON để tính cước/tải. Rác/không tồn tại/tạm dừng → 400.
async function resolveVehicleModel(raw: unknown): Promise<{ id: string | null } | { error: string; status: number }> {
  const v = String(raw ?? '').trim()
  if (!v) return { id: null }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) return { error: `Dòng xe con "${v}" không hợp lệ`, status: 400 }
  const { data } = await supabase.from('vehicle_model').select('id, name, is_active').eq('id', v).maybeSingle()
  const m = data as { id: string; name: string; is_active: boolean } | null
  if (!m) return { error: 'Dòng xe con không có trong danh mục (Cài đặt TMS → Mã dòng xe)', status: 400 }
  if (!m.is_active) return { error: `Dòng xe con "${m.name}" đang tạm dừng — chọn dòng khác hoặc mở lại ở Cài đặt TMS`, status: 400 }
  return { id: m.id }
}

// GET /external/khvc — list phân trang + filter + search (+ in_do_sap)
export async function listKhvc(req: Request, res: Response) {
  try {
    const { q, group_code, group_code_eq, do_no, warehouse_code, veh_type, source, sync_status, date_from, date_to, export_from, export_to, in_do_sap, gdo_issue } = req.query as Record<string, string>
    const page = Math.max(1, Number(req.query.page) || 1)
    const pageSize = Math.min(200, Math.max(1, Number(req.query.page_size) || 50))
    const s = q && q.trim() ? safeFilterValue(q.trim()) : ''
    const gteFrom = date_from ? new Date(`${date_from}T00:00:00+07:00`).toISOString() : ''
    const lteTo   = date_to   ? new Date(`${date_to}T23:59:59.999+07:00`).toISOString() : ''
    // Ngày XUẤT (export_date) = cột date-only, so thẳng chuỗi YYYY-MM-DD — KHÁC "Ngày nạp" (created_at,
    // timestamp UTC phải quy giờ VN). Điều vận tìm theo ngày xe chạy chứ không theo ngày up file.
    const expFrom = /^\d{4}-\d{2}-\d{2}$/.test(export_from ?? '') ? export_from : ''
    const expTo   = /^\d{4}-\d{2}-\d{2}$/.test(export_to ?? '')   ? export_to   : ''
    // SAP-05 (14/12, rà Gemini): cắt theo kho được giao — bản cũ trả mọi kho cho tài khoản theo kho
    const scopeCodes = await allowedWhCodes(req)
    if (scopeCodes && !scopeCodes.length) return ok(res, { items: [], total: 0, page, page_size: pageSize })

    // ── Filter chéo "Trong DO SAP" (in_do_sap: '1'=có / '0'=không) ──
    // DO của cửa sổ đang xem CÓ/KHÔNG có trong erp_outbound_orders (raw VL06O, bất kể ngày nạp).
    // Scalable: chỉ lấy tập DO CỦA CỬA SỔ (đã date-gate) rồi hỏi raw — KHÔNG kéo cả bảng raw.
    let restrictDos: string[] | null = null
    let doSapWarning: string | null = null
    if (in_do_sap === '1' || in_do_sap === '0') {
      const winRows = await fetchAllRowsParallel(() => {
        // Bộ lọc inline (KHÔNG tách helper generic — builder supabase deep-instantiate → TS2589)
        let wq = supabase.from('khvc_lines').select('do_no')
        if (gteFrom) wq = wq.gte('created_at', gteFrom)
        if (lteTo)   wq = wq.lte('created_at', lteTo)
        if (expFrom) wq = wq.gte('export_date', expFrom)
        if (expTo)   wq = wq.lte('export_date', expTo)
        if (group_code)     wq = wq.ilike('group_code', `%${safeFilterValue(group_code)}%`)
        if (do_no)          wq = wq.ilike('do_no', `%${safeFilterValue(do_no)}%`)
        if (warehouse_code) wq = wq.eq('warehouse_code', warehouse_code)
        if (scopeCodes) wq = wq.in('warehouse_code', scopeCodes)
        if (veh_type)       wq = wq.eq('veh_type', veh_type)
        if (source)         wq = wq.eq('source', source)
        if (sync_status)    wq = wq.eq('sync_status', sync_status)
        if (s) wq = wq.or(`group_code.ilike.%${s}%,do_no.ilike.%${s}%,npp.ilike.%${s}%,note.ilike.%${s}%`)
        return wq.order('do_no')
      }) as { do_no: string }[]
      const windowDos = [...new Set(winRows.map(r => String(r.do_no ?? '')).filter(Boolean))]
      const present = new Set<string>()
      // LỌC OBSOLETE: DO mà SAP đã bỏ hết dòng thì derive coi như CHƯA CÓ — cột/bộ lọc phải nói
      // cùng một sự thật với engine, không thì user thấy "có DO" mà chuyến vẫn chờ dữ liệu.
      // Chunk 300 là để không vượt trần URL, nhưng CHƯA đủ: mỗi chunk vẫn có thể trả >1000 DÒNG
      // (1 DO nhiều mã hàng) nên phải phân trang TRONG chunk — fetchAllByIdChunks làm cả hai.
      // Thiếu bước này thì bộ lọc "Trong DO SAP" phân loại sai đúng như cột badge (bug 03/08).
      const rawsWin = await fetchAllByIdChunks(windowDos, chunk => supabase.from('erp_outbound_orders')
        .select('od_number').in('od_number', chunk).neq('sync_status', 'OBSOLETE').order('od_number'))
      for (const r of (rawsWin ?? []) as { od_number: string }[]) present.add(String(r.od_number))
      restrictDos = in_do_sap === '1' ? windowDos.filter(d => present.has(d)) : windowDos.filter(d => !present.has(d))
      if (restrictDos.length > DOSAP_FILTER_CAP) {
        doSapWarning = `Khoảng ngày quá rộng để lọc theo DO SAP (${restrictDos.length} DO) — thu hẹp Ngày nạp rồi lọc lại.`
        restrictDos = null
      } else if (restrictDos.length === 0) {
        return ok(res, { items: [], total: 0, page, page_size: pageSize, do_sap_filter_warning: doSapWarning ?? undefined })
      }
    }

    // ── Filter "Lệch với Xuất" (gdo_issue: 'missing' = không còn chuyến / 'date_mismatch' = ngày chuyến ≠ Ngày xuất KH) ──
    // Cùng pattern window+cap như in_do_sap: lấy tập Số xe CỦA CỬA SỔ rồi hỏi GroupDeliveryOrder — không kéo cả bảng.
    // Restrict theo group_code (vấn đề là cấp CHUYẾN); lệch ngày so per-xe (mọi dòng cùng xe chung Ngày xuất).
    let restrictGcs: string[] | null = null
    let gdoIssueWarning: string | null = null
    if (gdo_issue === 'missing' || gdo_issue === 'date_mismatch') {
      const winRows = await fetchAllRowsParallel(() => {
        let wq = supabase.from('khvc_lines').select('group_code, export_date')
        if (gteFrom) wq = wq.gte('created_at', gteFrom)
        if (lteTo)   wq = wq.lte('created_at', lteTo)
        if (expFrom) wq = wq.gte('export_date', expFrom)
        if (expTo)   wq = wq.lte('export_date', expTo)
        if (group_code)     wq = wq.ilike('group_code', `%${safeFilterValue(group_code)}%`)
        if (do_no)          wq = wq.ilike('do_no', `%${safeFilterValue(do_no)}%`)
        if (warehouse_code) wq = wq.eq('warehouse_code', warehouse_code)
        if (scopeCodes) wq = wq.in('warehouse_code', scopeCodes)
        if (veh_type)       wq = wq.eq('veh_type', veh_type)
        if (source)         wq = wq.eq('source', source)
        if (sync_status)    wq = wq.eq('sync_status', sync_status)
        if (s) wq = wq.or(`group_code.ilike.%${s}%,do_no.ilike.%${s}%,npp.ilike.%${s}%,note.ilike.%${s}%`)
        if (restrictDos) wq = wq.in('do_no', restrictDos)
        return wq.order('group_code')
      }) as { group_code: string | null; export_date: string | null }[]
      const dateByGc = new Map<string, string | null>()
      for (const r of winRows) { const gc = String(r.group_code ?? ''); if (gc && !dateByGc.has(gc)) dateByGc.set(gc, r.export_date ?? null) }
      const winGcs = [...dateByGc.keys()]
      const gdoDateByGc = new Map<string, string | null>()
      for (let i = 0; i < winGcs.length; i += 300) {
        const { data: gdos } = await supabase.from('GroupDeliveryOrder').select('group_code, delivery_date').in('group_code', winGcs.slice(i, i + 300))
        for (const g of (gdos ?? []) as { group_code: string; delivery_date: string | null }[])
          if (!gdoDateByGc.has(g.group_code)) gdoDateByGc.set(g.group_code, g.delivery_date)
      }
      restrictGcs = winGcs.filter(gc => gdo_issue === 'missing'
        ? !gdoDateByGc.has(gc)
        : gdoDateByGc.has(gc) && String(gdoDateByGc.get(gc) ?? '') !== String(dateByGc.get(gc) ?? ''))
      if (restrictGcs.length > DOSAP_FILTER_CAP) {
        gdoIssueWarning = `Khoảng ngày quá rộng để lọc Lệch với Xuất (${restrictGcs.length} Số xe) — thu hẹp Ngày nạp rồi lọc lại.`
        restrictGcs = null
      } else if (restrictGcs.length === 0) {
        return ok(res, { items: [], total: 0, page, page_size: pageSize, do_sap_filter_warning: doSapWarning ?? undefined, gdo_issue_warning: gdoIssueWarning ?? undefined })
      }
    }

    let query = supabase.from('khvc_lines').select('*', { count: 'exact' })
    if (gteFrom) query = query.gte('created_at', gteFrom)
    if (lteTo)   query = query.lte('created_at', lteTo)
    if (expFrom) query = query.gte('export_date', expFrom)
    if (expTo)   query = query.lte('export_date', expTo)
    if (group_code)     query = query.ilike('group_code', `%${safeFilterValue(group_code)}%`)
    if (group_code_eq)  query = query.eq('group_code', group_code_eq)   // editor gom theo Số xe — khớp CHÍNH XÁC
    if (do_no)          query = query.ilike('do_no', `%${safeFilterValue(do_no)}%`)
    if (warehouse_code) query = query.eq('warehouse_code', warehouse_code)
    if (scopeCodes) query = query.in('warehouse_code', scopeCodes)
    if (veh_type)       query = query.eq('veh_type', veh_type)
    if (source)         query = query.eq('source', source)
    if (sync_status)    query = query.eq('sync_status', sync_status)
    if (s) query = query.or(`group_code.ilike.%${s}%,do_no.ilike.%${s}%,npp.ilike.%${s}%,note.ilike.%${s}%`)
    if (restrictDos) query = query.in('do_no', restrictDos)
    if (restrictGcs) query = query.in('group_code', restrictGcs)
    query = query.order('group_code', { ascending: true }).order('do_no', { ascending: true })
      .range((page - 1) * pageSize, page * pageSize - 1)

    const { data, count, error } = await query
    if (error) throw error
    const items = (data ?? []) as Record<string, unknown>[]

    // Enrich per-dòng của TRANG (bounded ≤ pageSize):
    // (a) chuyến đã sinh chưa (khớp group_code với GroupDeliveryOrder) + trạng thái chuyến
    const gcs = [...new Set(items.map(i => String(i.group_code ?? '')).filter(Boolean))]
    const gdoByGc = new Map<string, { status: string; delivery_date: string | null }>()
    if (gcs.length) {
      const { data: gdos } = await supabase.from('GroupDeliveryOrder').select('group_code, status, delivery_date').in('group_code', gcs)
      for (const g of (gdos ?? []) as { group_code: string; status: string; delivery_date: string | null }[])
        if (!gdoByGc.has(g.group_code)) gdoByGc.set(g.group_code, { status: g.status, delivery_date: g.delivery_date })
    }
    // (b) DO đã sẵn sàng trong raw (VL06O) chưa — B4a: kế hoạch phụ thuộc DO
    const dos = [...new Set(items.map(i => String(i.do_no ?? '')).filter(Boolean))]
    const readyDos = new Set<string>()
    if (dos.length) {
      // PHẢI phân trang (fetchAllByIdChunks = chunk 300 + range-loop). 1 DO có NHIỀU dòng VL06O
      // (mỗi mã hàng 1 dòng) nên 200 DO của 1 trang đã cho ~1.000+ dòng ⇒ query trần bị cap ~1000
      // CẮT ÂM THẦM và những DO rơi vào phần bị cắt hiện sai thành "DO chưa có" (bug thật user báo
      // 03/08: đo được 200 DO → 1.047 dòng, mất 47 dòng, dù 200/200 DO đều có trong VL06O).
      // dòng SAP đã bỏ (OBSOLETE) = coi như chưa có, khớp engine derive.
      const raws = await fetchAllByIdChunks(dos, chunk => supabase.from('erp_outbound_orders')
        .select('od_number').in('od_number', chunk).neq('sync_status', 'OBSOLETE').order('od_number'))
      for (const r of (raws ?? []) as { od_number: string }[]) readyDos.add(String(r.od_number))
    }
    // (c) tên dòng xe con (mã SAP) — uuid không đọc được trên bảng
    // + xe PHỤ của thẻ nhiều xe (điều vận luật 11, 27/09) — để ĐVVT booking đủ số xe
    const vmIds = [...new Set(items.flatMap(i => [String(i.vehicle_model_id ?? ''), ...((i.extra_vehicle_model_ids as string[] | null) ?? [])]).filter(Boolean))]
    const vmById = new Map<string, { id: string; sap_code: string; name: string }>()
    if (vmIds.length) {
      const { data: vms } = await supabase.from('vehicle_model').select('id, sap_code, name').in('id', vmIds.slice(0, 300))
      for (const m of (vms ?? []) as { id: string; sap_code: string; name: string }[]) vmById.set(m.id, m)
    }
    // (d) dòng do bàn ghép xe ghi (13/10) → xe · kế hoạch đang cầm Số xe, để nút "Sửa ở bàn ghép xe" nhảy đúng kho · ngày · mảng · xe
    //     (≤300: gcs ≤ page_size 200). Xe của kế hoạch chưa bỏ, ưu tiên xe đã chốt.
    const dGcs = gcs.filter(gc => items.some(i => i.group_code === gc && i.source === 'DISPATCH'))
    const dispatchByGc = new Map<string, { trip_id: string; plan_id: string; warehouse_id: string; segment: string; plan_date: string }>()
    if (dGcs.length) {
      const tRows = await fetchAllByIdChunks(dGcs, c => supabase.from('dispatch_trip').select('id, plan_id, group_code, status').in('group_code', c).neq('status', 'DISCARDED').order('id')) as { id: string; plan_id: string; group_code: string; status: string }[]
      const planIds = [...new Set(tRows.map(t => t.plan_id))]
      const plans = planIds.length ? await fetchAllByIdChunks(planIds, c => supabase.from('dispatch_plan').select('id, warehouse_id, segment, plan_date, status').in('id', c).neq('status', 'DISCARDED').order('id')) as { id: string; warehouse_id: string; segment: string | null; plan_date: string }[] : []
      const planById = new Map(plans.map(p => [p.id, p]))
      for (const t of tRows.sort((a, b) => Number(b.status === 'CONFIRMED') - Number(a.status === 'CONFIRMED'))) {
        const p = planById.get(t.plan_id)
        if (p && !dispatchByGc.has(t.group_code)) dispatchByGc.set(t.group_code, { trip_id: t.id, plan_id: p.id, warehouse_id: p.warehouse_id, segment: p.segment ?? 'SALES', plan_date: p.plan_date })
      }
    }
    for (const i of items) {
      const gc = String(i.group_code ?? '')
      const g = gdoByGc.get(gc)
      i.dispatch = i.source === 'DISPATCH' ? (dispatchByGc.get(gc) ?? null) : null
      i.materialized = gdoByGc.has(gc)
      i.gdo_status = g?.status ?? null
      i.gdo_date = g?.delivery_date ?? null   // ngày chuyến bên Xuất — FE so với export_date để báo lệch
      i.do_ready = readyDos.has(String(i.do_no ?? ''))
      i.vehicle_model = i.vehicle_model_id ? (vmById.get(String(i.vehicle_model_id)) ?? null) : null
      i.extra_vehicle_models = ((i.extra_vehicle_model_ids as string[] | null) ?? []).map(id => vmById.get(id) ?? { id, sap_code: '', name: id })
    }
    return ok(res, { items, total: count ?? 0, page, page_size: pageSize, do_sap_filter_warning: doSapWarning ?? undefined, gdo_issue_warning: gdoIssueWarning ?? undefined })
  } catch (e) { return failAny(res, e) }
}

// GET /external/khvc/facets — giá trị lọc
export async function khvcFacets(req: Request, res: Response) {
  try {
    // SAP-05: ô lọc chỉ mang giá trị của kho được giao (bản cũ lộ mã kho + tên NPP của kho khác)
    const scopeCodes = await allowedWhCodes(req)
    if (scopeCodes && !scopeCodes.length) return ok(res, { warehouses: [], veh_types: [], sources: [], npps: [] })
    // Phân trang né cap-1000: .limit(5000) KHÔNG vượt cap PostgREST (~1000) → facet thiếu giá trị khi bảng >1000 dòng
    const data = await fetchAllRowsParallel(() => {
      let q = supabase.from('khvc_lines').select('warehouse_code, veh_type, source, npp')
      if (scopeCodes) q = q.in('warehouse_code', scopeCodes)
      return q.order('id')
    })
    const warehouses = [...new Set((data ?? []).map(r => r.warehouse_code).filter(Boolean))].sort()
    const vehTypes = [...new Set((data ?? []).map(r => r.veh_type).filter(Boolean))].sort()
    const sources = [...new Set((data ?? []).map(r => r.source).filter(Boolean))].sort()
    const npps = [...new Set((data ?? []).map(r => r.npp).filter(Boolean))].sort()
    return ok(res, { warehouses, veh_types: vehTypes, sources, npps })
  } catch (e) { return failAny(res, e) }
}

// POST /external/khvc — thêm tay 1 dòng
export async function createKhvc(req: Request, res: Response) {
  try {
    const fields = pickFields(req.body as Record<string, unknown>)
    if (!fields.group_code || !fields.do_no) return fail(res, 'Thiếu Số xe hoặc DO', 400)
    const scopeErr = await khvcScopeError(req, [String(fields.group_code)], [fields.warehouse_code as string | null | undefined])
    if (scopeErr) return fail(res, scopeErr, 403)
    const { data: dup } = await supabase.from('khvc_lines').select('id')
      .eq('group_code', fields.group_code).eq('do_no', fields.do_no).maybeSingle()
    if (dup) return fail(res, `Đã tồn tại dòng Số xe ${fields.group_code} / DO ${fields.do_no}`, 409)
    // thêm DO vào xe do bàn ghi = sửa xe đã chốt ⇒ bàn ("Mở lại")
    const { data: sibDispatch } = await supabase.from('khvc_lines').select('id')
      .eq('group_code', fields.group_code).eq('source', 'DISPATCH').neq('sync_status', 'OBSOLETE').limit(1).maybeSingle()
    if (sibDispatch) return fail(res, 409, FROM_DISPATCH_CODE, fromDispatchMsg(String(fields.group_code)))
    // DO KHÔNG LÊN XE (ZSD02 22/09): trả pallet/trả hàng là chiều NHẬP, chiết khấu không có hàng, mã chưa phân loại chưa biết —
    // VL06O không có thông tin này nên trước đây không chặn được. Dòng flow NULL (VL06O) vẫn qua.
    const badFlow = await notLoadableDos([String(fields.do_no)])
    if (badFlow.size) return fail(res,
      `DO ${fields.do_no} là dòng ${FLOW_LABEL[badFlow.get(String(fields.do_no)) ?? ''] ?? badFlow.get(String(fields.do_no))} theo SAP — không lên xe được (Kế hoạch xuất chỉ nhận dòng bán hàng / chuyển kho / nội bộ / pallet đi cùng)`, 400)
    const awaitingData = await doMissingInRaw(String(fields.do_no))   // chỉ để BÁO, không chặn
    // NGÀY XUẤT LÀ THUỘC TÍNH CẤP XE (1 xe vật lý chạy 1 ngày): thêm DO vào xe ĐÃ CÓ thì phải theo
    // ngày của xe. Không ép thì xe mang 2 ngày và ngày chuyến phụ thuộc dòng nào đứng đầu — probe
    // 02/08 C1 tái hiện được. Muốn đổi ngày cả xe: dùng "Đổi ngày" (bulk-date) / sửa dòng.
    let dateForcedTo: string | null = null
    let bookingCatForcedTo: string | null = null
    let vehicleModelForcedTo: string | null = null
    let syncVehicleModelToGroup = false
    if (fields.vehicle_model_id) {   // xe MỚI (chưa có dòng nào) vẫn phải validate — nhánh dưới chỉ chạy khi có dòng anh em
      const vm = await resolveVehicleModel(fields.vehicle_model_id)
      if ('error' in vm) return fail(res, vm.error, vm.status)
      fields.vehicle_model_id = vm.id
    }
    {
      // Lấy dòng ĐÃ CHỐT CỬA làm mẫu (nullsFirst:false). Xe di sản có dòng cửa NULL lẫn dòng có cửa
      // (sau migration, MỌI dòng cũ đều NULL cho tới khi ai đó khai): bốc đúng dòng NULL thì code
      // tưởng "xe chưa có cửa" → cho khai cửa khác → trigger DB chặn 23514 → user ăn 500 vô cớ.
      const { data: sib } = await supabase.from('khvc_lines').select('export_date, booking_category, vehicle_model_id')
        .eq('group_code', fields.group_code).neq('sync_status', 'OBSOLETE')
        .order('booking_category', { nullsFirst: false }).limit(1).maybeSingle()
      const sibRow = sib as { export_date?: string | null; booking_category?: string | null; vehicle_model_id?: string | null } | null
      // DÒNG XE CON cũng là thuộc tính CẤP XE: xe đã có dòng con → dòng mới theo xe; xe chưa có mà dòng mới khai
      // → validate rồi (sau insert) áp cho cả xe.
      if (sibRow?.vehicle_model_id) {
        if (String(fields.vehicle_model_id ?? '') !== sibRow.vehicle_model_id) vehicleModelForcedTo = sibRow.vehicle_model_id
        fields.vehicle_model_id = sibRow.vehicle_model_id
      } else if (fields.vehicle_model_id) {
        const vm = await resolveVehicleModel(fields.vehicle_model_id)
        if ('error' in vm) return fail(res, vm.error, vm.status)
        fields.vehicle_model_id = vm.id
        syncVehicleModelToGroup = !!sib && !!vm.id
      }
      const xeDate = sibRow?.export_date ?? null
      if (sib && String(xeDate ?? '') !== String(fields.export_date ?? '')) {
        fields.export_date = xeDate
        dateForcedTo = xeDate
      }
      // CỬA cũng là thuộc tính CẤP XE: thêm DO vào xe đã có cửa → theo cửa đó, không cho khai lệch
      const xeCat = sibRow?.booking_category ?? null
      if (xeCat) {
        if (String(fields.booking_category ?? '') !== xeCat) bookingCatForcedTo = xeCat
        fields.booking_category = xeCat
      } else {
        const bc = await resolveBookingCategory(req, fields.booking_category)
        if ('error' in bc) return fail(res, bc.error, bc.status)
        fields.booking_category = bc.value
      }
      // ĐƯỜNG "NHẬN NUÔI" (probe 04/08): Số xe này có thể ĐÃ có lệnh vận chuyển tạo tay và ĐÃ đặt
      // khung giờ TRƯỚC khi kế hoạch khai cửa. Dòng kế hoạch đầu tiên khai cửa khác ⇒ lệnh bị
      // syncTmsPlanFromKhvc đóng dấu cửa mới trong khi vẫn đậu khung của cửa cũ — đúng trạng thái mà
      // luật "đổi cửa" đang chặn ở updateKhvc, chỉ khác là lọt qua cửa TẠO. Gác cùng ngữ nghĩa.
      const heldErr = await bookedSlotBlockingCategory(String(fields.group_code), String(fields.booking_category))
      if (heldErr) return fail(res, 422, 'BOOKING_CATEGORY_SLOT_HELD', heldErr)
    }
    const row = {
      id: randomUUID(), ...fields,
      warehouse_code: String(fields.warehouse_code ?? String(fields.group_code).split('_')[0] ?? '').trim().toUpperCase() || null,
      source: 'MANUAL', sync_status: 'ACTIVE',
      uploaded_by: req.user?.name ?? null, updated_at: now(), manual_edited_at: now(),
    }
    const { data, error } = await supabase.from('khvc_lines').insert(row).select().single()
    if (error) throw error
    // Dòng mới khai dòng xe con cho xe CHƯA có → áp cho mọi dòng còn sống của xe (1 xe 1 dòng xe)
    if (syncVehicleModelToGroup) {
      await supabase.from('khvc_lines').update({ vehicle_model_id: String(fields.vehicle_model_id), updated_at: now() })
        .eq('group_code', String(fields.group_code)).neq('sync_status', 'OBSOLETE').is('vehicle_model_id', null)
    }
    await logOutboundEvents([{
      group_code: String(fields.group_code), event_type: 'PLAN_DO_ADDED', source: 'PLAN', actor: actorOf(req),
      do_number: String(fields.do_no), new_value: String(fields.export_date ?? ''),
      detail: `Thêm DO ${fields.do_no} vào Số xe ${fields.group_code}${awaitingData ? ' (DO chưa có dữ liệu VL06O — chuyến sẽ chờ)' : ''}`,
    }])
    const extra = await replanAfterCrud(req, [String(fields.group_code)])
    return ok(res, { ...(data as Record<string, unknown>), ...extra, ...(awaitingData ? { awaiting_sap: true } : {}), ...(dateForcedTo !== null ? { date_forced_to: dateForcedTo } : {}), ...(bookingCatForcedTo !== null ? { booking_category_forced_to: bookingCatForcedTo } : {}), ...(vehicleModelForcedTo !== null ? { vehicle_model_forced_to: vehicleModelForcedTo } : {}) }, 201)
  } catch (e) { return failAny(res, e) }
}

// PUT /external/khvc/:id — sửa tay
export async function updateKhvc(req: Request, res: Response) {
  try {
    const fields = pickFields(req.body as Record<string, unknown>)
    if (!Object.keys(fields).length) return fail(res, 'Không có trường nào để cập nhật', 400)
    // Group_code CŨ cần cho replan (đổi Số xe = chuyến cũ mất 1 dòng + chuyến mới thêm 1 dòng — dội CẢ HAI)
    const { data: cur } = await supabase.from('khvc_lines').select('group_code, do_no, export_date, booking_category, vehicle_model_id, source').eq('id', req.params.id).maybeSingle()
    if (!cur) return fail(res, 'Không tìm thấy dòng', 404)
    if (cur.source === 'DISPATCH') return fail(res, 409, FROM_DISPATCH_CODE, fromDispatchMsg(String(cur.group_code ?? '')))
    // Scope kho: gác CẢ dòng đang sửa (kho cũ) lẫn Số xe mới (kho đích nếu đổi xe)
    const scopeErr = await khvcScopeError(req, [String(cur.group_code ?? ''), String(fields.group_code ?? '')], [fields.warehouse_code as string | null | undefined])
    if (scopeErr) return fail(res, scopeErr, 403)
    if ('warehouse_code' in fields && fields.warehouse_code) fields.warehouse_code = String(fields.warehouse_code).trim().toUpperCase()
    // ĐO THAY ĐỔI BẰNG GIÁ TRỊ, KHÔNG BẰNG "key có mặt trong body" (bug 04/08 — xem chú thích dưới):
    // FE gửi NGUYÊN dòng mỗi lần lưu, nên `'x' in fields` luôn đúng và mọi nhánh dựa vào nó chết lặng.
    const movingVehicle = 'group_code' in fields && String(fields.group_code ?? '') !== String(cur.group_code ?? '')
    const changingDate  = 'export_date' in fields && String(fields.export_date ?? '') !== String(cur.export_date ?? '')
    const changingCat   = 'booking_category' in fields && String(fields.booking_category ?? '') !== String(cur.booking_category ?? '')
    const changingModel = 'vehicle_model_id' in fields && String(fields.vehicle_model_id ?? '') !== String(cur.vehicle_model_id ?? '')
    // 08/10 — số điểm giao (điều vận ghi lúc Xác nhận) là thứ tự trên XE CŨ / của DO CŨ: đổi xe hay đổi DO thì bỏ, không mang "Điểm 2"
    // sang xe đích đang có Điểm 2 của nó (không đo được thì để trống, không đoán)
    const changingDo = 'do_no' in fields && String(fields.do_no ?? '') !== String(cur.do_no ?? '')
    const staleStop = movingVehicle || changingDo
    // SAP-10 (14/12, rà Gemini): sửa dòng = rút DO khỏi xe cũ + thêm DO vào xe (mới) — phải qua CÙNG chốt của cửa Xoá và cửa Thêm.
    // Bản cũ: PUT đổi Số xe rút được dòng khỏi chuyến ĐÃ HOÀN THÀNH (cửa Xoá trả 409), đổi DO sang DO trả hàng (cửa Thêm trả 400).
    if (movingVehicle || changingDo) {
      const { blocked } = await classifyKhvcDelete([{ id: req.params.id, group_code: String(cur.group_code ?? '') }])
      if (blocked.length) return fail(res, 409, 'KHVC_TRIP_LOCKED', blocked[0].reason)
    }
    if (changingDo) {
      const badFlow = await notLoadableDos([String(fields.do_no)])
      if (badFlow.size) return fail(res,
        `DO ${fields.do_no} là dòng ${FLOW_LABEL[badFlow.get(String(fields.do_no)) ?? ''] ?? badFlow.get(String(fields.do_no))} theo SAP — không lên xe được (Kế hoạch xuất chỉ nhận dòng bán hàng / chuyển kho / nội bộ / pallet đi cùng)`, 400)
    }
    if (movingVehicle) {   // chuyển DO sang xe do bàn ghi = thêm DO vào xe đã chốt ⇒ bàn ("Mở lại")
      const { data: tgDispatch } = await supabase.from('khvc_lines').select('id')
        .eq('group_code', String(fields.group_code ?? '')).eq('source', 'DISPATCH').neq('sync_status', 'OBSOLETE').limit(1).maybeSingle()
      if (tgDispatch) return fail(res, 409, FROM_DISPATCH_CODE, fromDispatchMsg(String(fields.group_code ?? '')))
    }
    if (changingModel) {
      const vm = await resolveVehicleModel(fields.vehicle_model_id)
      if ('error' in vm) return fail(res, vm.error, vm.status)
      fields.vehicle_model_id = vm.id
    }

    // Đổi Ngày xuất phụ thuộc tình trạng chuyến — gác trên xe ĐÍCH (đổi cả Số xe thì dòng theo xe mới)
    if (changingDate) {
      const targetGc = String((fields.group_code ?? cur.group_code) ?? '')
      const locked = targetGc ? await dateLockedGroups([targetGc], String(fields.export_date ?? '')) : new Map<string, string>()
      const lockMsg = locked.get(targetGc)
      if (lockMsg) return fail(res, 422, 'GDO_STATUS_LOCKED', `${lockMsg} (xe ${targetGc}).`)
      // …và trên KHUNG GIỜ đang giữ: dời ngày mà giữ nguyên khung của ngày cũ = xe chiếm chỗ ngày nó
      // không chạy, còn ngày nó chạy thì không có khung (probe 04/08 P4).
      const heldMsg = targetGc ? (await dateBlockedByHeldSlot([targetGc], String(fields.export_date ?? ''))).get(targetGc) : null
      if (heldMsg) return fail(res, 422, 'BOOKING_SLOT_HELD_DATE', `${heldMsg} (xe ${targetGc}).`)
    }
    // ĐỔI CỬA đặt lịch: validate danh mục + scope, và chặn nếu xe đang giữ khung giờ của cửa cũ
    if (changingCat) {
      const bc = await resolveBookingCategory(req, fields.booking_category)
      if ('error' in bc) return fail(res, bc.error, bc.status)
      fields.booking_category = bc.value
      const targetGc = String((fields.group_code ?? cur.group_code) ?? '')
      const blocking = targetGc ? await bookedSlotBlockingCategory(targetGc, bc.value) : null
      if (blocking) return fail(res, 422, 'BOOKING_CATEGORY_SLOT_HELD', blocking)
    }
    if ('group_code' in fields || 'do_no' in fields) {
      const gc = (fields.group_code ?? cur?.group_code) as string | null
      const dn = (fields.do_no ?? cur?.do_no) as string | null
      if (gc && dn) {
        const { data: dup } = await supabase.from('khvc_lines').select('id')
          .eq('group_code', gc).eq('do_no', dn).neq('id', req.params.id).maybeSingle()
        if (dup) return fail(res, `Đã tồn tại dòng Số xe ${gc} / DO ${dn}`, 409)
      }
    }
    // CHUYỂN dòng sang xe KHÁC → dòng phải mang ngày của xe ĐÍCH (1 xe 1 ngày). Không ép thì xe đích
    // mang 2 ngày y hệt lỗi thêm-dòng (probe 02/08 C1). Không áp khi cùng lượt chỉ định export_date mới.
    let dateForcedTo: string | null = null
    let bookingCatForcedTo: string | null = null
    let vehicleModelForcedTo: string | null = null
    if (movingVehicle) {
      const { data: sib } = await supabase.from('khvc_lines').select('export_date, booking_category, vehicle_model_id')
        .eq('group_code', String(fields.group_code ?? '')).neq('id', req.params.id)
        .neq('sync_status', 'OBSOLETE')
        .order('booking_category', { nullsFirst: false })    // ưu tiên dòng ĐÃ chốt cửa (xem chú thích ở createKhvc)
        .limit(1).maybeSingle()
      const sibRow = sib as { export_date?: string | null; booking_category?: string | null; vehicle_model_id?: string | null } | null
      // Dòng chuyển sang xe khác thì mang DÒNG XE CON của xe đích (1 xe 1 dòng xe) — xe đích chưa có thì giữ của dòng
      if (sibRow?.vehicle_model_id && String(fields.vehicle_model_id ?? cur.vehicle_model_id ?? '') !== sibRow.vehicle_model_id) {
        fields.vehicle_model_id = sibRow.vehicle_model_id
        vehicleModelForcedTo = sibRow.vehicle_model_id
      }
      const xeDate = sibRow?.export_date ?? null
      if (sib && !changingDate && String(xeDate ?? '') !== String(cur.export_date ?? '')) {
        fields.export_date = xeDate
        dateForcedTo = xeDate
      }
      // Dòng chuyển sang xe khác thì mang CỬA của xe đích (1 xe 1 cửa) — không thì trigger DB chặn
      const xeCat = sibRow?.booking_category ?? null
      if (xeCat && String(fields.booking_category ?? cur.booking_category ?? '') !== xeCat) {
        fields.booking_category = xeCat
        bookingCatForcedTo = xeCat
      }
    }
    // ⚠ CỬA phải ghi CẢ XE trong MỘT câu và ghi TRƯỚC câu sửa dòng lẻ. Sửa dòng lẻ trước rồi mới
    // đồng bộ (như export_date đang làm) sẽ tạo trạng thái LỆCH giữa 2 câu — mà 2 câu này là 2
    // TRANSACTION riêng qua PostgREST nên trigger `khvc_booking_category_uniform` chặn ngay câu đầu
    // (đo thật 03/08: PUT trả 500). DEFERRABLE không cứu được vì lệch đã COMMIT ở transaction 1.
    let bookingCatSynced = 0
    if (changingCat && !movingVehicle) {
      const { data: synced, error: syncErr } = await supabase.from('khvc_lines')
        .update({ booking_category: (fields.booking_category ?? null) as string | null, updated_at: now() })
        .eq('group_code', String(cur.group_code ?? '')).neq('sync_status', 'OBSOLETE').select('id')
      if (syncErr) throw new Error(syncErr.message)
      bookingCatSynced = Math.max(0, (synced ?? []).length - 1)   // trừ chính dòng đang sửa
    }
    // DÒNG XE CON: cùng luật cấp xe — đổi ở 1 dòng = đổi cả xe (không có trigger DB nên thứ tự không bắt buộc,
    // vẫn ghi cả xe trong MỘT câu để không có lúc nào xe mang 2 dòng xe).
    let vehicleModelSynced = 0
    if (changingModel && !movingVehicle) {
      const { data: synced, error: syncErr } = await supabase.from('khvc_lines')
        // đổi dòng xe TAY ở đây = thẻ về MỘT xe (xe phụ do bàn ghép xe đề xuất không còn khớp dòng xe chính mới)
        .update({ vehicle_model_id: (fields.vehicle_model_id ?? null) as string | null, extra_vehicle_model_ids: [], updated_at: now() })
        .eq('group_code', String(cur.group_code ?? '')).neq('sync_status', 'OBSOLETE').select('id')
      if (syncErr) throw new Error(syncErr.message)
      vehicleModelSynced = Math.max(0, (synced ?? []).length - 1)
    }
    const { data, error } = await supabase.from('khvc_lines')
      .update({ ...fields, ...(staleStop ? { stop_seq: null } : {}), uploaded_by: req.user?.name ?? null, updated_at: now(), manual_edited_at: now() })
      .eq('id', req.params.id).select().maybeSingle()
    if (error) throw error
    if (!data) return fail(res, 'Không tìm thấy dòng', 404)
    // NGÀY XUẤT là thuộc tính CẤP XE lưu per-dòng (1 xe vật lý chạy 1 ngày; chuyến lấy ngày dòng đầu):
    // đổi ngày 1 dòng → ĐỒNG BỘ mọi dòng còn sống của xe, không thì xe mang 2 ngày + ngày chuyến
    // phụ thuộc dòng nào đứng đầu (hớ thật khi xe hoãn sang ngày khác mà điều vận chỉ sửa 1 dòng).
    // Không đồng bộ khi cùng lượt đổi cả Số xe (dòng chuyển sang xe khác thì theo ngày xe ĐÍCH).
    let dateSynced = 0
    if (changingDate && !movingVehicle) {
      const { data: synced } = await supabase.from('khvc_lines')
        .update({ export_date: (fields.export_date ?? null) as string | null, updated_at: now() })
        .eq('group_code', String((data as { group_code?: string }).group_code ?? ''))
        .neq('id', req.params.id).neq('sync_status', 'OBSOLETE').select('id')
      dateSynced = (synced ?? []).length
    }
    // (CỬA đặt lịch đã đồng bộ CẢ XE ở TRÊN — phải ghi trước câu sửa dòng lẻ, xem chú thích ở đó)
    const gcs = [...new Set([String(cur.group_code ?? ''), String((data as { group_code?: string }).group_code ?? '')].filter(Boolean))]
    // Ghi sổ: đổi ngày / chuyển DO sang xe khác — 2 thay đổi kế hoạch hay gây thắc mắc nhất khi truy vết
    {
      const evs: OutboundEventInput[] = []
      const actor = actorOf(req)
      const newGc = String((data as { group_code?: string }).group_code ?? '')
      const doNo = String((data as { do_no?: string }).do_no ?? cur.do_no ?? '')
      if (newGc && newGc !== String(cur.group_code ?? '')) {
        evs.push({ group_code: String(cur.group_code ?? ''), event_type: 'PLAN_DO_REMOVED', source: 'PLAN', actor, do_number: doNo,
          detail: `Chuyển DO ${doNo} sang Số xe ${newGc}` })
        evs.push({ group_code: newGc, event_type: 'PLAN_DO_ADDED', source: 'PLAN', actor, do_number: doNo,
          detail: `Nhận DO ${doNo} từ Số xe ${cur.group_code}` })
      }
      if ('export_date' in fields && String(fields.export_date ?? '') !== String(cur.export_date ?? ''))
        evs.push({ group_code: newGc || String(cur.group_code ?? ''), event_type: 'PLAN_DATE_CHANGED', source: 'PLAN', actor,
          do_number: doNo, old_value: cur.export_date as string | null, new_value: fields.export_date as string | null,
          detail: `Đổi Ngày xuất: ${cur.export_date ?? '—'} → ${fields.export_date ?? '—'}${dateSynced ? ` (đồng bộ ${dateSynced} dòng cùng xe)` : ''}` })
      if ('booking_category' in fields && String(fields.booking_category ?? '') !== String(cur.booking_category ?? ''))
        evs.push({ group_code: newGc || String(cur.group_code ?? ''), event_type: 'PLAN_BOOKING_CATEGORY_CHANGED', source: 'PLAN', actor,
          do_number: doNo, old_value: (cur.booking_category ?? null) as string | null, new_value: fields.booking_category as string | null,
          detail: `Đổi Loại kho booking (cửa đặt lịch): ${cur.booking_category ?? '—'} → ${fields.booking_category ?? '—'}${bookingCatSynced ? ` (đồng bộ ${bookingCatSynced} dòng cùng xe)` : ''}` })
      if (changingModel) {
        const ids = [cur.vehicle_model_id, fields.vehicle_model_id].filter((x): x is string => !!x)
        const { data: vms } = ids.length ? await supabase.from('vehicle_model').select('id, sap_code, name').in('id', ids.slice(0, 2)) : { data: [] }
        const nameOf = (id: unknown) => { const m = ((vms ?? []) as { id: string; sap_code: string; name: string }[]).find(x => x.id === id); return m ? `${m.sap_code} ${m.name}` : '—' }
        evs.push({ group_code: newGc || String(cur.group_code ?? ''), event_type: 'PLAN_VEHICLE_MODEL_CHANGED', source: 'PLAN', actor,
          do_number: doNo, old_value: (cur.vehicle_model_id ?? null) as string | null, new_value: (fields.vehicle_model_id ?? null) as string | null,
          detail: `Đổi dòng xe con: ${nameOf(cur.vehicle_model_id)} → ${nameOf(fields.vehicle_model_id)}${vehicleModelSynced ? ` (đồng bộ ${vehicleModelSynced} dòng cùng xe)` : ''}` })
      }
      await logOutboundEvents(evs)
    }
    const extra = await replanAfterCrud(req, gcs)
    return ok(res, { ...(data as Record<string, unknown>), ...extra, ...(dateSynced ? { date_synced_lines: dateSynced } : {}), ...(dateForcedTo !== null ? { date_forced_to: dateForcedTo } : {}), ...(bookingCatSynced ? { booking_category_synced_lines: bookingCatSynced } : {}), ...(bookingCatForcedTo !== null ? { booking_category_forced_to: bookingCatForcedTo } : {}), ...(vehicleModelSynced ? { vehicle_model_synced_lines: vehicleModelSynced } : {}), ...(vehicleModelForcedTo !== null ? { vehicle_model_forced_to: vehicleModelForcedTo } : {}) })
  } catch (e) { return failAny(res, e) }
}

// DELETE /external/khvc/:id (?check=1 = chỉ kiểm, không xóa)
export async function deleteKhvc(req: Request, res: Response) {
  try {
    const { data: row } = await supabase.from('khvc_lines').select('group_code, source').eq('id', req.params.id).maybeSingle()
    if (!row) return fail(res, 'Không tìm thấy dòng', 404)
    if (row.source === 'DISPATCH') return fail(res, 409, FROM_DISPATCH_CODE, fromDispatchMsg(String(row.group_code)))
    const delScopeErr = await khvcScopeError(req, [String(row.group_code)])
    if (delScopeErr) return fail(res, delScopeErr, 403)
    const dr: KDelRow = { id: req.params.id, group_code: String(row.group_code) }
    const { deletable, blocked } = await classifyKhvcDelete([dr])
    if (req.query.check === '1') return ok(res, { deletable: deletable.map(d => d.id), blocked })
    if (!deletable.length) return fail(res, blocked[0]?.reason ?? 'Không xóa được dòng này', 409)
    const { data: full } = await supabase.from('khvc_lines').select('do_no').eq('id', req.params.id).maybeSingle()
    const { error } = await supabase.from('khvc_lines').delete().eq('id', req.params.id)
    if (error) throw error
    await logOutboundEvents([{
      group_code: dr.group_code, event_type: 'PLAN_DO_REMOVED', source: 'PLAN', actor: actorOf(req),
      do_number: (full as { do_no?: string } | null)?.do_no ?? null,
      detail: `Xóa DO ${(full as { do_no?: string } | null)?.do_no ?? ''} khỏi Số xe ${dr.group_code}`,
    }])
    const extra = await replanAfterCrud(req, [dr.group_code])
    return ok(res, { deleted: 1, blocked, ...extra })
  } catch (e) { return failAny(res, e) }
}

// POST /external/khvc/bulk-date { ids, export_date } — ĐỔI NGÀY XUẤT HÀNG LOẠT (user chốt 02/08:
// "cần có nút sửa ngày xuất hàng loạt, phụ thuộc tình trạng đơn bên Xuất mà cho sửa hay không").
// Đơn vị đổi = CẢ XE (mọi dòng sống của group_code — 1 xe chạy 1 ngày), tick dòng nào cũng tính theo xe đó.
// Xe có chuyến ĐANG XUẤT/ĐÃ HOÀN THÀNH → bị chặn per-xe (trả blocked, các xe còn lại vẫn đổi).
export async function bulkDateKhvc(req: Request, res: Response) {
  try {
    const { ids, export_date } = req.body as { ids?: string[]; export_date?: string }
    if (!Array.isArray(ids) || !ids.length) return fail(res, 'Không có dòng nào được chọn', 400)
    if (!export_date || !/^\d{4}-\d{2}-\d{2}$/.test(export_date)) return fail(res, 'Ngày xuất không hợp lệ (YYYY-MM-DD)', 400)
    const gcSet = new Set<string>()
    const fromDispatch = new Set<string>()   // xe do bàn ghi ⇒ dời ngày trên bàn ("Mở lại" → Chờ điều → lập ngày khác)
    for (let i = 0; i < ids.length; i += 300) {
      const { data } = await supabase.from('khvc_lines').select('group_code, source').in('id', ids.slice(i, i + 300))
      for (const r of ((data ?? []) as { group_code: string | null; source: string | null }[])) if (r.group_code) { gcSet.add(String(r.group_code)); if (r.source === 'DISPATCH') fromDispatch.add(String(r.group_code)) }
    }
    const allCodes = [...gcSet]
    if (!allCodes.length) return fail(res, 'Không tìm thấy dòng', 404)
    const scopeErr = await khvcScopeError(req, allCodes)
    if (scopeErr) return fail(res, scopeErr, 403)
    const groupCodes = allCodes.filter(g => !fromDispatch.has(g))
    const locked = new Map<string, string>([...fromDispatch].map(g => [g, fromDispatchMsg(g)]))
    for (const [g, why] of await dateLockedGroups(groupCodes, export_date)) locked.set(g, why)
    // Xe đang GIỮ khung giờ của ngày cũ cũng bị chặn per-xe (không tự nhả hộ) — cùng ngữ nghĩa với
    // gác đổi CỬA, và khôi phục luật vốn có bên TMS ("lệnh đang giữ booking thì không đổi ngày"):
    // lệnh tự sinh bị 422 TMS_PLAN_DERIVED ở cửa TMS nên cửa này là cửa DUY NHẤT, thiếu gác = mất luật.
    const heldBlocked = await dateBlockedByHeldSlot(groupCodes.filter(g => !locked.has(g)), export_date)
    const allowed = groupCodes.filter(g => !locked.has(g) && !heldBlocked.has(g))
    const blocked = [...locked, ...heldBlocked].map(([group_code, reason]) => ({ group_code, reason }))
    let updatedLines = 0
    for (let i = 0; i < allowed.length; i += 300) {
      const { data: upd, error } = await supabase.from('khvc_lines')
        .update({ export_date, uploaded_by: req.user?.name ?? null, updated_at: now(), manual_edited_at: now() })
        .in('group_code', allowed.slice(i, i + 300)).neq('sync_status', 'OBSOLETE').select('id')
      if (error) throw error
      updatedLines += (upd ?? []).length
    }
    const extra = allowed.length ? await replanAfterCrud(req, allowed) : {}
    return ok(res, { updated_groups: allowed.length, updated_lines: updatedLines, blocked, ...extra })
  } catch (e) { return failAny(res, e) }
}

// POST /external/khvc/bulk-delete (?check=1 = chỉ kiểm) — xóa nhiều, guard từng dòng
export async function bulkDeleteKhvc(req: Request, res: Response) {
  try {
    const ids = (req.body as { ids?: string[] })?.ids ?? []
    if (!Array.isArray(ids) || !ids.length) return fail(res, 'Không có dòng nào được chọn', 400)
    const rows: KDelRow[] = []
    const dispatchRows: (KDelRow & { reason: string })[] = []   // dòng do bàn ghi ⇒ gỡ DO trên bàn ("Mở lại" / Gỡ khỏi kế hoạch)
    for (let i = 0; i < ids.length; i += 300) {
      const { data } = await supabase.from('khvc_lines').select('id, group_code, source').in('id', ids.slice(i, i + 300))
      for (const r of ((data ?? []) as (KDelRow & { source: string | null })[])) {
        if (r.source === 'DISPATCH') dispatchRows.push({ id: r.id, group_code: String(r.group_code), reason: fromDispatchMsg(String(r.group_code)) })
        else rows.push({ id: r.id, group_code: String(r.group_code) })
      }
    }
    const bulkScopeErr = await khvcScopeError(req, [...rows, ...dispatchRows].map(r => r.group_code))
    if (bulkScopeErr) return fail(res, bulkScopeErr, 403)
    const cls = await classifyKhvcDelete(rows)
    const deletable = cls.deletable, blocked = [...dispatchRows, ...cls.blocked]
    const blockedOut = blocked.map(b => ({ group_code: b.group_code, reason: b.reason }))
    if (req.query.check === '1') return ok(res, { deletable_count: deletable.length, blocked_count: blocked.length, blocked: blockedOut })
    const delIds = deletable.map(d => d.id)
    const delRows = new Map<string, string>()   // id → do_no (lấy TRƯỚC khi xóa để ghi sổ)
    for (let i = 0; i < delIds.length; i += 300) {
      const { data } = await supabase.from('khvc_lines').select('id, do_no').in('id', delIds.slice(i, i + 300))
      for (const r of ((data ?? []) as { id: string; do_no: string }[])) delRows.set(r.id, r.do_no)
    }
    for (let i = 0; i < delIds.length; i += 300) {
      const { error } = await supabase.from('khvc_lines').delete().in('id', delIds.slice(i, i + 300))
      if (error) throw error
    }
    await logOutboundEvents(deletable.map(d => ({
      group_code: d.group_code, event_type: 'PLAN_DO_REMOVED', source: 'PLAN' as const, actor: actorOf(req),
      do_number: delRows.get(d.id) ?? null,
      detail: `Xóa DO ${delRows.get(d.id) ?? ''} khỏi Số xe ${d.group_code} (xóa hàng loạt)`,
    })))
    const extra = await replanAfterCrud(req, [...new Set(deletable.map(d => d.group_code))])
    return ok(res, { deleted: delIds.length, blocked_count: blocked.length, blocked: blockedOut, ...extra })
  } catch (e) { return failAny(res, e) }
}
