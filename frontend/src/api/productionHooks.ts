// Hook API cho SẢN XUẤT — MES giai đoạn 1 (14/11/2026): mẻ chế biến · rút NVL · bồn · truy xuất sản xuất.
// Tách file riêng khỏi hooks.ts (cùng apiClient). Realtime: realtimeEvents map production_batch / batch_consumption /
// production_tank / tank_lot / tank_movement → các key 'prod-*' dưới đây.
import { shiftNow } from '@/utils/shiftNow'
import { useMemo } from 'react'
import type { RecipeImportCatalog } from '@/components/wms/production/recipeTemplate'
import { useMutation, useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query'
import type { AxiosError } from 'axios'
import { apiClient } from './client'
import { confirmDialog } from '@/components/shared/ConfirmDialog'
import { useWarehouses, useImportShifts, useMaterials, excelUploadBody, type UploadResult, type UploadPreflight } from './hooks'
import { useAuthStore } from '@/stores/authStore'
import { can, type ModulePermissions } from '@/config/permissions'
import type { MatUnits } from '@/utils/qtyUnits'
import type { RawEvent, RawSummary, RawReq, RawFill } from '@/utils/consumptionRaw'
import type { FormBlock } from '@/config/processForms'

export interface ProdWarehouse { id: string; code: string; name: string; parent_warehouse_id: string | null; parent_name: string | null
  /** chế độ định mức của kho (Cài đặt MES) · các ô Cài đặt MES mà kho khai riêng, không theo bản chung */
  mes_norm_mode: NormMode; mes_own_keys: MesSettingKey[] }
/** ĐỊNH MỨC của kho, ba chế độ (27/12): FULL = công thức có số lượng · QA_QTY = công thức cho danh sách mã, QA lập mẻ và NHẬP SỐ từng mã (số
 *  phải cấp đúng) · LIST = chỉ danh sách mã, không số. Mẻ nhớ chế độ lúc lập: no_norm (LIST) / qa_qty (QA_QTY). */
export type NormMode = 'FULL' | 'QA_QTY' | 'LIST'
/** Mẻ do QA LẬP theo phiếu chế biến (không có hai bước duyệt): cả chế độ chỉ danh sách mã lẫn chế độ QA nhập số */
export const qaMade = (b: { no_norm?: boolean; qa_qty?: boolean } | null | undefined) => !!(b?.no_norm || b?.qa_qty)
/** Quyền LẬP mẻ ở một kho theo chế độ của nó — cùng luật máy chủ (createBatch) */
export const openBatchAction = (m: NormMode) => (m === 'FULL' ? 'open_batch' : 'approve_qa')
/** KHO CHẾ BIẾN người dùng thao tác được = kho phụ nội bộ đang hoạt động mà kho đó HOẶC kho cha của nó nằm trong phạm vi
 *  (cùng luật `inScope` của productionController). `factories` = các kho cha có ít nhất một kho chế biến — cho bộ lọc. */
export function useProductionWarehouses() {
  const user = useAuthStore(s => s.user)
  const q = useWarehouses(true)
  const data = useMemo(() => {
    const all = (q.data ?? []) as { id: string; code: string; name: string; parent_warehouse_id: string | null; mes_norm_mode?: NormMode | null; mes_own_keys?: MesSettingKey[] | null }[]
    const national = user?.warehouse_scope === 'NATIONAL'
    const ids = new Set(user?.warehouse_ids?.length ? user.warehouse_ids : user?.warehouse_id ? [user.warehouse_id] : [])
    const nameOf = new Map(all.map(w => [w.id, w.name]))
    const kids = all.filter(w => !!w.parent_warehouse_id && (national || ids.size === 0 || ids.has(w.id) || ids.has(w.parent_warehouse_id!)))
      .map(w => ({ id: w.id, code: w.code, name: w.name, parent_warehouse_id: w.parent_warehouse_id, parent_name: nameOf.get(w.parent_warehouse_id!) ?? null, mes_norm_mode: w.mes_norm_mode ?? 'FULL' as const, mes_own_keys: w.mes_own_keys ?? [] }))
      .sort((a, b) => a.name.localeCompare(b.name, 'vi'))
    const parentIds = new Set(kids.map(k => k.parent_warehouse_id))
    // chỉ kho nhà máy người dùng được giao (BE inScope kho cha = kho cha phải nằm trong phạm vi) — không thì lọc theo nó ra 403
    const factories = all.filter(w => parentIds.has(w.id) && (national || ids.size === 0 || ids.has(w.id))).map(w => ({ id: w.id, code: w.code, name: w.name }))
    return { kitchens: kids as ProdWarehouse[], factories }
  }, [q.data, user?.warehouse_scope, user?.warehouse_ids, user?.warehouse_id])
  return { ...q, data }
}

/** Kho chế biến mặc định theo bối cảnh Kho toàn cục ở Header: là kho chế biến thì lấy luôn; là kho NHÀ MÁY thì lấy kho chế biến
 *  trực thuộc nó; không thì kho đầu danh sách. `strict` = chỉ trả khi xác định được một kho (form Mở mẻ: không đoán bừa). */
export function defaultKitchen(kitchens: ProdWarehouse[], globalWh: string | null | undefined, strict = false): string {
  const direct = kitchens.find(k => k.id === globalWh)
  if (direct) return direct.id
  const under = kitchens.filter(k => !!globalWh && k.parent_warehouse_id === globalWh)
  if (under.length === 1 || (!strict && under.length)) return under[0].id
  if (kitchens.length === 1 || !strict) return kitchens[0]?.id ?? ''
  return ''
}

/** Ô chọn "Mã bán thành phẩm" (Mở mẻ · Định mức · Hạn lưu bồn) — CHỈ mã đã đánh dấu "Bán thành phẩm" ở Mã hàng (C117, 16/11).
 *  Trước đây ba ô tự lọc "mã tính L / KG" ⇒ chỉ toàn nguyên liệu. Luật nằm ở server (`semi_finished=1`); BE còn chặn ở mọi cửa ghi.
 *  `none` = danh mục chưa có mã BTP nào (ô tìm trống mà không ra dòng) ⇒ màn hình chỉ lối sang Mã hàng. */
export function useSemiFinishedSearch(term: string, enabled: boolean, activeOnly = false, kind?: 'btp' | 'dich') {
  const q = useMaterials({ search: term || undefined, limit: 50, semi_finished: 1, ...(activeOnly ? { active: true as const } : {}), ...(kind ? { semi_kind: kind } : {}) }, enabled)
  const found = q.data ?? []
  return { found, isFetching: q.isFetching, none: enabled && !term && q.isSuccess && !q.isFetching && found.length === 0 }
}
export const SEMI_FINISHED_PLACEHOLDER = 'Tìm mã bán thành phẩm (mã hoặc tên dịch)'

/** (18/11) bỏ "Đóng mẻ" — mẻ chỉ còn OPEN · CANCELLED; tiến độ của mẻ đọc ở `stage` (hàm DB mes_batch_stage) */
export type BatchStatus = 'OPEN' | 'CANCELLED'
export type BatchQa = 'HOLD' | 'RELEASED' | 'REJECTED'
/** 29/11 — phiếu của mẻ: Base (mã BTP) · Dịch (mã dịch kèm theo) */
export type BatchPart = 'BASE' | 'DICH'
export const PART_VI: Record<BatchPart, string> = { BASE: 'BTP', DICH: 'Dịch' }

export interface BatchRow {
  id: string; warehouse_id: string; warehouse_name: string; batch_code: string
  material_id: string; material_code: string; material_name: string | null; base_unit: string | null
  machine_code: string | null; shift: string | null; cycle?: string | null; prod_date: string; planned_qty: number | null
  /** 1/12: tháng SX 'YYYY-MM' — chu kỳ · số mẻ · mã lô duy nhất trong tháng này */
  prod_period?: string | null
  batch_no: number | null; tank_id: string | null; tank_code: string | null; lead_ok_at: string | null; qa_ok_at: string | null
  status: BatchStatus; qa_status: BatchQa; qa_at: string | null; qa_by_name: string | null
  /** tình trạng theo bước (18/11 — hàm DB mes_batch_stage): new · wait_lead · wait_qa · working · filled · released · rejected · cancelled */
  stage: string
  /** mẻ đang làm: BƯỚC ĐANG TỚI (18/11 d — mes_batch_gate.step, cùng giá trị dải bước của trang mẻ): rm · log · label · pour · fill */
  step?: string | null
  note: string | null; opened_by_name: string | null; created_at: string
  rm_lines: number; rm_materials: number; filled: number; in_tank: number
  /** 1/12: mã các bồn đang giữ dịch của mẻ (lô còn lượng) */
  now_tanks?: string[]
  /** 27/11: mẻ lập lúc kho chạy KHÔNG định mức (nhớ theo mẻ) · 27/12: mẻ QA nhập số từng mã */
  no_norm?: boolean; qa_qty?: boolean
  /** 29/11: một mẻ tối đa 2 PHIẾU (Base · Dịch) — mỗi phiếu một dòng; phiếu Dịch trỏ về phiếu Base. `tank_codes` = mọi bồn phiếu khai */
  part?: BatchPart; parent_batch_id?: string | null; route_name?: string | null; tank_codes?: string[]
  /** 30/11: mẻ dịch đứng riêng — mã lô mẻ BTP nó gắn vào (nếu có) · quy đổi 1 KG = ? L của mẻ */
  parent_code?: string | null; liters_per_kg?: number | null
}
/** ô tổng của danh sách mẻ: số mẻ theo từng tình trạng (trong bộ lọc ngày / kho / tìm) + total theo cả lọc tình trạng */
export interface BatchSummary { total: number; new: number; wait_lead: number; wait_qa: number; working: number; filled: number; closing?: number; released: number; done?: number; rejected: number; cancelled: number }
export interface BatchListParams { warehouse_id?: string; stage?: string; date_from?: string; date_to?: string; search?: string; page?: number; pageSize?: number }

export interface ConsumptionRow {
  id: string; batch_id: string; entry_id: string; pallet_code: string; material_id: string
  production_date: string | null; batch_lot: string | null; qty: number; source: 'SCAN' | 'LOT'
  created_by_name: string | null; created_at: string
  reversed_at: string | null; reversed_by_name: string | null; reverse_reason: string | null
  /** vết luân chuyển lúc cấp (17/11 — cùng bộ cột sổ quét xuất) */
  rotation_violation?: boolean | null; rotation_principle?: string | null; rotation_best_date?: string | null; rotation_override_reason?: string | null
  /** cấp hàng HẾT HẠN đã được QA duyệt cho mẻ (17/11) — id dòng duyệt */
  expiry_approval_id?: string | null
  /** 18/11 — %Date LÚC CẤP (chưa làm tròn, cùng hàm "Lấy ở đâu") + HSD hiệu lực của tem / lô (server tính ở GET mẻ) */
  pct_date?: number | null; expiry_date?: string | null
  /** 25/11 — dòng đã huỷ mà phần NVL không tái dùng được: hàng CHẶN của đúng lô (qty lúc chặn · open = còn chặn, chưa điều chỉnh) */
  block?: { qty: number; open: number } | null
  material: ({ material_code: string; short_name: string | null } & MatUnits) | null
  entry: { cartons_remaining: number | null; expiry_date: string | null; location: { location_code: string } | null } | null
}
export interface TankMoveRow {
  id: string; tank_id?: string; kind: 'FILL' | 'DRAW' | 'TRANSFER_OUT' | 'TRANSFER_IN' | 'ADJUST' | 'DISCARD'
  qty: number; packing_run_id: string | null; reason: string | null; warning: string | null
  /** 29/11: máy trên đường chuyển (UHT) · chuyển ngoài quy trình */
  machine_code?: string | null; off_route?: boolean
  created_by_name: string | null; created_at: string
  tank?: { code: string } | null; batch?: { batch_code: string } | null
}
export interface BatchLot { id: string; tank_id: string; qty_in: number; qty_remaining: number; filled_at: string; expires_at: string | null; status: 'ACTIVE' | 'EMPTY'; tank: { code: string; unit: string } | null
  /** 29/11: chặng của quy trình bồn lô đang đứng · đã ở chặng cuối chưa (null = mẻ không quy trình) · QA của lô TRONG bồn đó */
  step?: string | null; final?: boolean | null; qa_status?: BatchQa }
/** Một dòng của BÀN LÀM VIỆC CỦA MẺ: nguyên liệu có yêu cầu (required ≠ null) hoặc đã cấp ngoài yêu cầu (required = null). */
export interface BoardRow extends MatUnits {
  material_id: string; material_code: string; material_name: string | null
  required: number | null; note: string | null; sort_order: number
  /** 27/11: mã có trong danh sách NVL của mẻ (dòng yêu cầu chưa bỏ) — mẻ không định mức: required luôn null, dùng cờ này */
  listed?: boolean
  /** ĐỊNH MỨC GỐC = công thức × kế hoạch (17/11) — null = dòng tự thêm trên mẻ · tol_pct = mức lệch cho phép (%) */
  standard: number | null; tol_pct: number | null
  /** dòng của công thức đã bị bỏ trên mẻ (required = null) · dấu sửa gần nhất · đổi mã */
  removed: boolean; change_reason: string | null; changed_by_name: string | null; changed_at: string | null
  replaces_code: string | null; replaced_by_code: string | null
  consumed: number; lines: number
  /** tồn cấp được ở kho chế biến (không QA giữ, sau giữ chỗ) · phần KHÔNG có tem · số pallet / bao CÓ tem */
  available: number; available_no_tem: number; tem_pallets: number
}
/** Phiếu theo dõi của mẻ: data = { mã_ô: giá_trị }; blocks = bản sửa riêng cho lần này (null = theo mẫu chung) */
export interface ProcessLog {
  id: string; form: string; data: Record<string, string>; blocks: FormBlock[] | null
  /** mốc giờ đã BẤM (17/11): mã ô → người bấm + lúc bấm (+ người sửa tay về sau) */
  stamps?: Record<string, { by?: string; at?: string; edited_by?: string; edited_at?: string }>
  created_by_name: string | null; updated_by_name: string | null; confirmed_at: string | null; confirmed_by_name: string | null; updated_at: string
}
/** CỔNG CỦA MẺ (hàm DB mes_batch_gate — cùng một hàm chặn nạp bồn): hai bước duyệt · tem · quét tại bồn · NVL thiếu · ô bắt buộc */
export interface BatchGate {
  flow_gate: boolean; lead_ok: boolean; qa_ok: boolean; can_consume: boolean
  label_count: number | null; label_valid: boolean; label_ver: number; scanned: number
  /** mẻ không định mức (27/11): required = null, "thiếu" = mã trong danh sách chưa cấp lần nào */
  short: { material_code: string; name: string | null; required: number | null; issued: number }[]
  /** 27/12: SỐ mã còn thiếu (danh sách `short` rỗng khi người xem không được thấy nguyên liệu của mẻ) */
  short_count?: number
  /** 27/11: mẻ không định mức — không có hai bước duyệt · 27/12: mẻ QA nhập số (cấp đúng số mới nạp bồn được) */
  no_norm?: boolean; qa_qty?: boolean
  missing: { form: string; title: string; key: string; label: string }[]; need_log: boolean
  fill_blockers: string[]
  /** 1/12: tên các chặng sau CHƯA chọn bồn — còn thiếu thì chưa in tem được */
  stage_missing?: string[]
  /** 26/11: phiếu CHÍNH chưa mở (chưa bấm Bắt đầu) ⇒ chưa cấp NVL được (kho chặn theo bước); tên phiếu chưa mở; còn phiếu chưa đóng */
  need_open?: boolean; open_forms?: string | null; log_pending?: boolean
  /** 16/12: dịch đã ra khỏi bồn hết mà QA chưa từng chấm (kho không chặn rút / xả bỏ) */
  empty_no_qa?: boolean
  /** tình trạng của mẻ (18/11) — cùng hàm mes_batch_stage với danh sách */
  stage?: string
  /** BƯỚC ĐANG TỚI (18/11 d; 26/11 Mở phiếu trước Cấp NVL, Đóng phiếu cuối): lead · qa · log · rm · label · pour · fill · tankqa · close; mẻ xong / huỷ = null — dải bước + cột Tình trạng
   *  của danh sách đọc CÙNG giá trị này (không tự tính ở trình duyệt) */
  step?: string | null
  /** mẻ có phiếu nguyên liệu (dòng yêu cầu chưa bỏ) — chưa có thì bước Cấp nguyên liệu chưa xong */
  has_req?: boolean
}
export interface BatchLabel { pallet_no: number; qr: string }
/** NVL HẾT HẠN (17/11 — "chặn và cho qua khi QA duyệt"): yêu cầu / quyết định QA cho MỘT tem (entry_id) hoặc MỘT lô không tem, của MỘT mẻ */
export interface ExpiryApproval {
  id: string; entry_id: string | null; material_id: string; pallet_code?: string | null; production_date: string | null; batch_lot: string | null
  expiry_date?: string | null; status: 'PENDING' | 'APPROVED' | 'REJECTED'
  requested_by_name: string | null; requested_at: string | null; decided_by_name: string | null; decided_at: string | null; note: string | null
  material?: ({ material_code: string; short_name: string | null } & MatUnits) | null
}
/** Tình trạng hạn của tem / lô với mẻ: hết hạn chưa · HSD hiệu lực · dòng QA duyệt */
export interface MesExpiry { expired: boolean; expiry_date: string | null; approval: ExpiryApproval | null }
export interface PourScan { pallet_no: number; scanned_by_name: string | null; created_at: string }
/** 1/12: một CHẶNG SAU của mẻ + các bồn đã chọn cho chặng đó */
export interface StagePlan { node_id: string; name: string; type: string | null; pinned: string[]; tanks: { id: string; code: string }[] }
export interface StageWarning { tank: string; batch: string }
/** mẻ khác đi chung bồn nhưng bồn kế tiếp khác nhau — tới lúc chuyển sẽ bị chặn */
/** *_final: bồn chung là chặng cuối (rót tại đây) của mẻ đó ⇒ không có bồn kế */
export interface NextTankConflict { tank: string; batch: string; mine: string[]; theirs: string[]; mine_final?: boolean; theirs_final?: boolean }
export interface BatchDetail {
  /** 1/12: bồn các chặng sau (rỗng = mẻ không có quy trình / quy trình một chặng) · khoá khi mẻ đã đổ vào bồn */
  stage_plan?: StagePlan[]; stage_locked?: boolean
  /** sơ đồ quy trình của mẻ (ô + mũi tên) — form "Bồn của mẻ" gắn bồn ngay trên sơ đồ */
  route_view?: import('@/utils/batchTankPlan').PlanView | null
  /** các lần HUỶ NẠP BỒN của mẻ (dòng nạp đã gỡ khỏi sổ bồn) */
  fill_voids?: { id: string; kind?: 'FILL' | 'TRANSFER'; from_tank?: { code: string } | null; qty: number; filled_at: string; filled_by_name: string | null; reason: string; voided_by_name: string | null; created_at: string; tank: { code: string } | null }[]
  /** 25/11 — huỷ mẻ: lý do · lúc · người (mẻ hỏng đã cấp NVL) */
  cancel_reason?: string | null; cancelled_at?: string | null; cancelled_by_name?: string | null
  cycle: string | null; prod_period?: string | null; board: BoardRow[]; process_logs: ProcessLog[]
  /** phiếu bổ sung của mẻ (mã mẫu phiếu) — 17/11 */
  extra_forms: string[]
  batch_no: number | null; tank_id: string | null; tank: { id: string; code: string; name: string | null; capacity: number; unit: string } | null
  /** 29/11: mọi bồn phiếu khai (lượng chia đều) · phiếu Base / Dịch · các phiếu còn lại của cùng mẻ · quy trình bồn mẻ giữ lúc mở */
  tanks?: { id: string; code: string; name: string | null; capacity: number; unit: string; tank_type: string | null }[]
  part?: BatchPart; parent_batch_id?: string | null; route_id?: string | null; route_name?: string | null; route_steps?: string[]
  siblings?: { id: string; batch_code: string; part: BatchPart; status: BatchStatus; planned_qty: number | null; cycle?: string | null; batch_no?: number | null; material: { material_code: string; short_name: string | null } | null }[]
  /** 30/11: mẻ BTP ⇒ các mã dịch con của mã (mở mẻ dịch từ mẻ này) · mẻ dịch ⇒ mã BTP cha · quy đổi lít + hạn lưu của MẺ · mẻ cần mẻ dịch */
  dich_codes?: { id: string; material_code: string; short_name: string | null; dich_default: boolean }[]
  btp?: { id: string; material_code: string; short_name: string | null } | null
  liters_per_kg?: number | null; hold_hours?: number | null; dich_required?: boolean
  lead_ok_at: string | null; lead_ok_by_name: string | null; qa_ok_at: string | null; qa_ok_by_name: string | null
  label_count: number | null; label_ver: number; label_at: string | null; label_by_name: string | null
  gate: BatchGate | null; pour_scans: PourScan[]; labels: BatchLabel[]
  recipe_id: string | null; recipe: { id: string; name: string; base_qty: number | null; is_active: boolean } | null
  /** 27/11: mẻ lập lúc kho chạy KHÔNG định mức — QA lập, danh sách mã không số lượng, cấp chỉ chặn mã lạ */
  no_norm?: boolean
  /** 27/12: QA lập mẻ và NHẬP SỐ từng mã — số phải cấp: cấp vượt bị chặn, cấp thiếu chưa nạp bồn được */
  qa_qty?: boolean
  /** 27/12 bảo mật phiếu: người xem không được thấy nguyên liệu (mã, lượng, công thức) của mẻ · phiếu đã đóng thì ẩn hẳn sau `hide_hours` giờ */
  nvl_hidden?: boolean; hide_hours?: number
  id: string; warehouse_id: string; batch_code: string; material_id: string; machine_code: string | null; shift: string | null
  prod_date: string; planned_qty: number | null; status: BatchStatus; qa_status: BatchQa; qa_by_name: string | null; qa_at: string | null; qa_note: string | null
  note: string | null; opened_by_name: string | null; created_at: string; closed_at: string | null; closed_by_name: string | null
  material: ({ id: string; material_code: string; short_name: string | null; category: string | null; tank_hold_hours: number | null; liters_per_kg?: number | null; dich_parent_id?: string | null; dich_required?: boolean } & MatUnits) | null
  warehouse: { id: string; code: string; name: string; parent_warehouse_id: string | null } | null
  consumption: ConsumptionRow[]; movements: TankMoveRow[]; lots: BatchLot[]
  /** NVL hết hạn: yêu cầu / quyết định QA của mẻ (17/11) */
  expiry_approvals?: ExpiryApproval[]
}
export interface ScanEntry {
  id: string; pallet_code: string; material_id: string; cartons_remaining: number | null; cartons_imported: number | null; cartons_reserved: number | null
  production_date: string | null; expiry_date: string | null; batch: string | null
  /** ngày nhập kho (18/11 — FIFO / LIFO so theo ngày này; hiện "nhập dd-mm-yyyy" trên thẻ tem vừa quét) */
  import_date?: string | null
  qa_status_id?: string | null; qa_status: { code: string; name: string } | null; location: { location_code: string } | null
  material: ({ material_code: string; short_name: string | null } & MatUnits) | null
  /** 17/11: %Date + luân chuyển của tem (như quét xuất) · hạn + QA duyệt của mẻ */
  pct_date?: number | null; rotation?: MesRotation; expiry?: MesExpiry
}
export interface StockMaterial extends MatUnits { material_id: string; material_code: string; material_name: string | null; available: number; available_no_tem?: number; lots: number }
export interface StockLot { production_date: string | null; batch_lot: string | null; expiry_date: string | null; available: number; available_no_tem?: number; tem_pallets?: number; pallets: number }
export interface TankLotView {
  id: string; tank_id: string; batch_id: string; qty_in: number; qty_remaining: number; filled_at: string; expires_at: string | null
  batch: { batch_code: string; batch_no?: number | null; cycle?: string | null; shift?: string | null; qa_status: BatchQa; part?: BatchPart; parent_batch_id?: string | null; route_name?: string | null; material: { material_code: string; short_name: string | null } | null } | null
  /** 29/11 QUY TRÌNH BỒN: tên chặng lô đang đứng · mẻ của lô có quy trình không · đã ở chặng cuối (máy rót rút được) */
  step?: string | null; routed?: boolean; final?: boolean; qa_status?: BatchQa
  /** 1/12: ĐƯỜNG ĐI của mẻ qua các bồn (Nạp + Chuyển tới, theo thời gian) — sơ đồ vẽ đường nối, thẻ bồn in gốc tích */
  path?: TankPathStep[]
  /** 2/12: ĐƯỜNG SẮP ĐI (kế hoạch) — từ bồn này tới các bồn đã chọn trên mẻ cho những chặng sau */
  ahead?: { from: string; to: string }[]
}
export interface TankPathStep { tank_id: string; code: string | null; from_tank_id: string | null; from_code: string | null; at: string; kind: 'FILL' | 'TRANSFER_IN'; qty: number; machine: string | null; off_route: boolean }
/** Mẻ đang mở ĐÃ ĐẶT bồn này mà chưa nạp đủ — phần "sắp vào" */
export interface TankIncoming {
  batch_id: string; batch_code: string; cycle: string | null; batch_no: number | null; material_code: string | null; material_name: string | null; qty: number; started: boolean
  /** 18/11 f — sơ đồ bồn: mẻ đứng trên bồn của nó kèm tình trạng + bước đang tới (cùng hàm cổng với danh sách mẻ) */
  shift?: string | null; created_at?: string; stage?: string | null; step?: string | null
}
export type TankQaState = 'EMPTY' | 'HOLD' | 'RELEASED' | 'REJECTED'
export interface TankRow {
  id: string; warehouse_id: string; code: string; name: string | null; capacity: number; unit: 'L' | 'KG'; is_active: boolean; note: string | null
  created_by: string | null; updated_by: string | null; created_at: string; updated_at: string
  warehouse: { code: string; name: string } | null
  content: number; lots: TankLotView[]; qa_pending: boolean; expired: boolean; next_expiry: string | null
  incoming: TankIncoming[]; reserved: number; qa_state: TankQaState
  /** 22/12: mẻ trong bồn đã bị QA loại (kể cả loại ở bồn khác) ⇒ chỉ xả bỏ · lần chuyển cuối còn huỷ được */
  batch_rejected?: boolean; can_undo_transfer?: boolean
  /** sơ đồ 2D (18/11 g): chỗ đặt trong khu kho chế biến — null = tự xếp */
  map_x: number | null; map_y: number | null
  /** sổ đóng gói ĐANG MỞ rút từ bồn (ống ra của bồn tới máy) */
  runs?: TankRun[]
  /** 29/11: loại bồn (danh mục) · các chặng của lô đang chứa · máy rót rút được không */
  tank_type?: string | null; tank_type_name?: string | null; steps?: string[]; can_draw?: boolean
  /** 1/12: thứ tự chặng của loại bồn trong các quy trình đang dùng (0 = chặng đầu) — sơ đồ xếp hàng từ trên xuống */
  stage_rank?: number | null
}
export interface TankRun { id: string; machine_code: string; material_code: string; start_at: string; shift: string | null }
export interface RunTank { id: string; code: string; name: string | null; unit: string; capacity: number; warehouse_id: string; warehouse: { name: string } | null }
export interface GenealogyBatch {
  id: string; batch_code: string; warehouse_id: string; warehouse_name: string; prod_date: string; machine_code: string | null; shift: string | null
  status: BatchStatus; qa_status: BatchQa; material_code: string; material_name: string | null; base_unit: string | null
  /** 27/12 bảo mật phiếu mẻ: full = đủ · lots = mã + lô để thu hồi, KHÔNG số lượng (qty null) · none = không thấy nguyên liệu */
  nvl_view?: 'full' | 'lots' | 'none'
  materials: { pallet_code: string; material_code: string; material_name: string | null; base_unit: string | null; production_date: string | null; batch_lot: string | null; ncc_name: string | null; qty: number | null; source: 'SCAN' | 'LOT'; at: string }[]
  runs: { run_id: string; run_date: string; machine_code: string; material_codes: string[]; warehouse_id: string; tank_code: string | null; qty: number; pallets: string[] }[]
  /** 16/12: lượng rót khai thẳng ở bồn ("Xác nhận rót"), không qua trang Sổ đóng gói */
  direct_draws?: { tank_code: string; qty: number; unit: string | null; machine_code: string | null; at: string; by_name: string | null }[]
  /** 29/11: phiếu Base / Dịch · đường đi qua các bồn (nạp · chuyển, kèm máy UHT) */
  part?: BatchPart; parent_batch_id?: string | null; route_name?: string | null
  tank_path?: { kind: 'FILL' | 'TRANSFER_IN'; tank_code: string; from_tank_code: string | null; step: string | null; qty: number; machine_code: string | null; off_route: boolean; at: string }[]
}

const K = {
  batches: ['prod-batches'] as const, batch: ['prod-batch'] as const, stock: ['prod-stock'] as const,
  tanks: ['prod-tanks'] as const, moves: ['prod-tank-moves'] as const,
}

/** `enabled` = false khi form chứa nó đang đóng — tham số rỗng nghĩa là "mọi kho", không phải "đừng tải" */
export const fetchProductionBatches = async (p: BatchListParams) => (await apiClient.get('/wms/production/batches', { params: p })).data.data as { rows: BatchRow[]; summary: BatchSummary; page: number; page_size: number }
export function useProductionBatches(p: BatchListParams, enabled = true) {
  return useQuery({
    queryKey: [...K.batches, p], enabled, staleTime: 15_000, placeholderData: keepPreviousData,
    queryFn: () => fetchProductionBatches(p),
  })
}
export function useProductionBatch(id: string | undefined) {
  return useQuery({
    queryKey: [...K.batch, id], enabled: !!id, staleTime: 10_000,
    // phiếu đã đóng quá hạn (403) / mẻ không còn (404): hiện câu báo ngay, không thử lại
    retry: (n, e) => n < 1 && ![403, 404].includes((e as AxiosError).response?.status ?? 0),
    queryFn: async () => (await apiClient.get(`/wms/production/batches/${id}`)).data.data as BatchDetail,
  })
}
/** Số mẻ kế tiếp của chu kỳ + mã lô sẽ ghép (17/11: <chữ nhà máy><chu kỳ><số mẻ 4 số><mã bồn>). plant = null ⇒ kho chưa khai Mã NMSX. */
export function useNextBatchCode(p: { warehouse_id?: string; cycle?: string; tank_id?: string; batch_no?: number; part?: BatchPart; prod_period?: string }, enabled = true) {
  return useQuery({
    queryKey: ['prod-next-code', p], enabled: enabled && !!p.warehouse_id, staleTime: 0,
    queryFn: async () => (await apiClient.get('/wms/production/batches/next-code', { params: p })).data.data as { plant: string | null; cycle: string; next_no: number | null; code: string | null },
  })
}
/** Tồn RÚT ĐƯỢC ở kho chế biến: không có `materialId` ⇒ danh sách mã (tìm trên server, ≤50); có ⇒ các lô của mã đó. */
export function useProductionStock(warehouseId: string | undefined, materialId?: string, search?: string) {
  return useQuery({
    queryKey: [...K.stock, warehouseId, materialId ?? '', search ?? ''], enabled: !!warehouseId, staleTime: 5_000,
    queryFn: async () => (await apiClient.get('/wms/production/stock', { params: { warehouse_id: warehouseId, material_id: materialId || undefined, search: search || undefined } })).data.data as { materials?: StockMaterial[]; lots?: StockLot[] },
  })
}
export function useProductionTanks(warehouseId?: string, includeInactive = false, enabled = true) {
  return useQuery({
    queryKey: [...K.tanks, warehouseId ?? '', includeInactive], enabled, staleTime: 10_000,
    queryFn: async () => (await apiClient.get('/wms/production/tanks', { params: { warehouse_id: warehouseId || undefined, include_inactive: includeInactive ? '1' : undefined } })).data.data as TankRow[],
  })
}
/** Lưu chỗ đặt bồn trên sơ đồ 2D (quyền manage_tank) — x / y null = về tự xếp */
export function useSaveTankLayout() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (items: { id: string; x: number | null; y: number | null }[]) =>
      (await apiClient.put('/wms/production/tank-layout', { items })).data.data as { updated: number },
    onSettled: () => { qc.invalidateQueries({ queryKey: K.tanks }) },
  })
}
/** sổ bồn theo trang (200 dòng / trang, mới nhất trước) — 25/11 F5: trước chỉ xem được 200 dòng mới nhất */
export function useTankMovements(tankId: string | null, page = 1) {
  return useQuery({
    queryKey: [...K.moves, tankId, page], enabled: !!tankId, staleTime: 10_000, placeholderData: keepPreviousData,
    queryFn: async () => (await apiClient.get(`/wms/production/tanks/${tankId}/movements`, { params: { page } })).data.data as { rows: TankMoveRow[]; total: number; page?: number; pageSize?: number },
  })
}
export function useTanksForRun(warehouseId: string | undefined) {
  return useQuery({
    queryKey: ['prod-tanks-for-run', warehouseId], enabled: !!warehouseId, staleTime: 60_000,
    queryFn: async () => (await apiClient.get('/wms/production/tanks-for-run', { params: { warehouse_id: warehouseId } })).data.data as RunTank[],
  })
}
export function useGenealogy(kind: 'BATCH' | 'FG_PALLET' | 'RM_PALLET', value: string) {
  return useQuery({
    queryKey: ['prod-genealogy', kind, value], enabled: !!value.trim(), staleTime: 30_000,
    queryFn: async () => (await apiClient.get('/wms/production/genealogy', { params: { kind, value } })).data.data as { batches: GenealogyBatch[] },
  })
}
/** Tra tem quét được trong KHO CỦA MẺ — gọi tay lúc quét (không cache). */
/** Luân chuyển của MỘT tem vừa quét — server chấm bằng CÙNG luật cửa quét xuất (utils/rotation.ts + cấu hình Kho → Loại kho) */
export interface MesRotation {
  principle: 'FEFO' | 'FIFO' | 'LIFO'; required: boolean; source: 'WAREHOUSE' | 'TYPE'; date_label: string
  scanned_date: string | null; violation: boolean; best_date: string | null; best_pallet_code: string | null; best_location_code: string | null
  /** hàng nên lấy trước là hàng KHÔNG tem (chọn ở "Không có tem") — lô / NSX của nó */
  best_no_tem?: boolean; best_lot?: string | null; best_production_date?: string | null
}
/** Một tem (nhóm có tem) hoặc một dòng tồn (lô không tem) trong nhóm của "Lấy ở đâu" */
export interface PickItem {
  entry_id: string; pallet_code: string | null; batch: string | null; location_code: string | null; available: number
  import_date: string | null; expired: boolean; approval: ExpiryApproval | null
}
/** "Lấy ở đâu" GOM THEO DATE (17/11 — như "Tồn kho theo %Date" của Xuất kho): có tem gom theo (ngày · ô · tình trạng), không tem gom theo
 *  LÔ. state: OK = cấp được · EXPIRED = hết hạn chưa QA duyệt · QA = QA giữ. rank 1 = nên lấy trước (chung cả có tem lẫn không tem). */
export interface PickGroup {
  key: string; kind: 'TEM' | 'LOT'; state: 'OK' | 'EXPIRED' | 'QA'; rank: number | null
  /** vị trí trong thứ tự CHUNG của cả có tem lẫn không tem (server xếp) — gộp hai danh sách thì xếp theo số này, không tự so ngày */
  pos?: number
  rot_date: string | null; pct_date: number | null; expiry_date: string | null; production_date: string | null; batch_lot: string | null
  location_code: string | null; locations: string[]; available: number; count: number; qa_name: string | null
  /** nhóm có hàng quá HSD (đã được QA duyệt cho mẻ thì state vẫn là OK) */
  expired: boolean
  /** lấy nhóm này là SAI thứ tự luân chuyển (server chấm) */
  violation: boolean; approval: ExpiryApproval | null; items: PickItem[]
}
export interface PickList {
  principle: 'FEFO' | 'FIFO' | 'LIFO'; required: boolean; source: 'WAREHOUSE' | 'TYPE'; date_label: string; today: string; total: number; truncated: boolean
  best: { kind: 'TEM' | 'LOT'; pallet_code: string | null; location_code: string | null; rot_date: string | null; batch_lot: string | null; production_date: string | null } | null
  tem_groups: PickGroup[]; lot_groups: PickGroup[]
}
/** Ô nên lấy trước của từng mã còn thiếu — cùng thứ tự luân chuyển với "Lấy ở đâu" */
export function usePickNext(batchId: string | undefined, materialIds: string[]) {
  const ids = [...materialIds].sort().join(',')
  return useQuery({
    queryKey: [...K.stock, 'pick-next', batchId, ids], enabled: !!batchId && !!ids, staleTime: 5_000, placeholderData: keepPreviousData,
    queryFn: async () => (await apiClient.get(`/wms/production/batches/${batchId}/pick-next`, { params: { material_ids: ids } })).data.data as { material_id: string; location_code: string | null; no_tem: boolean }[],
  })
}
export function usePickList(batchId: string | undefined, materialId: string | undefined) {
  return useQuery({
    // dưới tiền tố prod-stock ⇒ cấp xong / realtime batch_consumption tự tải lại
    queryKey: [...K.stock, 'pick-list', batchId, materialId], enabled: !!batchId && !!materialId, staleTime: 5_000,
    queryFn: async () => (await apiClient.get(`/wms/production/batches/${batchId}/pick-list`, { params: { material_id: materialId } })).data.data as PickList,
  })
}
export async function scanCheck(batchId: string, code: string): Promise<ScanEntry> {
  return (await apiClient.get(`/wms/production/batches/${batchId}/scan-check`, { params: { code } })).data.data as ScanEntry
}

// ── Ghi: mọi mutation làm mới đủ key liên quan (mẻ · danh sách mẻ · tồn kho chế biến · bồn · sổ bồn · trang sổ) ──
function useProdMutation<TVars, TRes = unknown>(fn: (v: TVars) => Promise<TRes>) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      for (const k of [K.batches, K.batch, K.stock, K.tanks, K.moves, ['prod-recipes'], ['prod-recipe'], ['prod-shift-reports'], ['prod-shift-report'], ['prod-shift-adjust-plan'], ['prod-stock-variance'], ['prod-next-code'], ['prod-genealogy'], ['inventory-entries'], ['inventory-summary'], ['pallet-ledger'], ['packing-run'], ['packing-runs'], ['packing-run-board']])
        void qc.invalidateQueries({ queryKey: k })
    },
  })
}
const post = async <T,>(url: string, body: unknown = {}) => (await apiClient.post(url, body)).data.data as T
/** Cửa GHI CỘNG DỒN (cấp NVL · nạp · rót · xả · chuyển bồn): người khác (hoặc chính tài khoản này) vừa ghi đúng việc, đúng lượng trong 60 giây ⇒ máy chủ trả MES_JUST_DONE;
 *  hỏi ngay tại đây, chọn Ghi thêm thì gửi lại kèm again. Không ghi thêm ⇒ ném lại lỗi để form in lời máy chủ (C243). */
const postOnce = async <T,>(url: string, body: Record<string, unknown>): Promise<T> => {
  try { return await post<T>(url, body) } catch (e) {
    const er = (e as AxiosError<{ error?: { code?: string; message?: string } }>)?.response?.data?.error
    if (er?.code !== 'MES_JUST_DONE') throw e
    if (await confirmDialog({ title: 'Ghi thêm một lần nữa?', body: er.message, confirmLabel: 'Ghi thêm', cancelLabel: 'Không ghi' }) === null) throw e
    return post<T>(url, { ...body, again: true })
  }
}
const patch = async <T,>(url: string, body: unknown) => (await apiClient.patch(url, body)).data.data as T

// ── Cài đặt MES: bảy ô Vận hành hai tầng CHUNG → KHO (28/12) · công tắc theo Loại kho của một kho · hạn lưu bồn theo mã (dùng chung) ──
export interface MesSettings {
  production_qa_gate: string
  /** luồng chặt (17/11): chưa duyệt đủ thì chưa cấp NVL · chưa đủ điều kiện thì chưa nạp bồn */
  mes_flow_gate: boolean
  /** chế độ định mức · 27/12: phiếu mẻ đóng quá số giờ này thì ẩn với người không có quyền "Xem phiếu mẻ đã đóng" */
  mes_norm_mode: NormMode; mes_closed_hide_hours: number
  /** 25/11: chặn huỷ cấp NVL của ca đã chốt */
  mes_block_reverse_closed: boolean
  /** 22/11 — mục tiêu của dashboard Báo cáo NVL (null = mặc định 0,5 % / 95 %) */
  mes_dev_target_pct: number | null
  mes_pass_target_pct: number | null
}
export type MesSettingKey = keyof MesSettings
/** warehouse_id null = bản CHUNG. Của kho: giá trị đang áp, `own` = ô kho khai riêng, `common` = bản chung để in "Theo chung: X". */
export interface ProductionSettings extends MesSettings {
  warehouse_id: string | null
  own: MesSettingKey[]
  common: MesSettings | null
  types: { type_code: string; production_qa_gate: string | null }[]
  hold_hours: { id: string; material_code: string; short_name: string | null; category: string | null; base_unit: string | null; tank_hold_hours: number | null }[]
}
/** warehouseId trống = bản chung mọi kho chế biến */
export function useProductionSettings(warehouseId: string) {
  return useQuery({
    queryKey: ['prod-settings', warehouseId], staleTime: 10_000,
    queryFn: async () => (await apiClient.get('/wms/production/settings', { params: { warehouse_id: warehouseId || undefined } })).data.data as ProductionSettings,
  })
}
export interface ProductionSettingsInput extends Partial<MesSettings> { warehouse_id: string | null; /** ô trả về theo bản chung */ inherit?: MesSettingKey[]
  types?: { type_code: string; production_qa_gate: string | null }[]; hold_hours?: { material_id: string; tank_hold_hours: number | null }[] }
export function useSaveProductionSettings() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (b: ProductionSettingsInput) => (await apiClient.put('/wms/production/settings', b)).data.data as ProductionSettings,
    onSuccess: (data, v) => { qc.setQueryData(['prod-settings', v.warehouse_id ?? ''], data); void qc.invalidateQueries({ queryKey: ['prod-dash'] }) },
    onSettled: () => {
      for (const k of [['prod-settings'], ['materials'], ['materials-paged'], K.batch, K.batches, K.tanks, ['prod-cycle'], ['warehouses'], ['wh-type-configs']]) void qc.invalidateQueries({ queryKey: k })
    },
  })
}

/** 29/11 phiếu Dịch của mẻ (mã có dịch kèm theo): bồn trộn dịch · lượng dịch · công thức / danh sách mã của MÃ DỊCH */
export interface DichInput { material_id?: string; batch_no?: number; tank_ids: string[]; planned_qty?: number | null; recipe_id?: string; items?: { material_id: string; qty?: number }[]; liters_per_kg?: number; hold_hours?: number }
export interface BatchInput { part?: BatchPart; parent_batch_id?: string; liters_per_kg?: number | null; hold_hours?: number | null; dich_required?: boolean; warehouse_id: string; material_id: string; prod_date: string; prod_period?: string; cycle: string; batch_no?: number; tank_id?: string; tank_ids?: string[]; route_id?: string; dich?: DichInput; machine_code?: string; shift?: string; planned_qty?: number | null; note?: string; recipe_id?: string; extra_forms?: string[]
  /** kho mà QA lập mẻ: danh sách mã QA đối chiếu với phiếu chế biến (thay danh sách của công thức) · 27/12 kho "QA nhập số": kèm lượng từng mã */
  items?: { material_id: string; qty?: number }[] }
export const useCreateBatch = () => useProdMutation((b: BatchInput) => post<BatchDetail & { dich_id?: string | null; dich_code?: string | null }>('/wms/production/batches', b))
export const useUpdateBatch = () => useProdMutation(({ id, ...b }: { id: string } & Partial<Omit<BatchInput, 'warehouse_id' | 'machine_code' | 'shift' | 'note' | 'recipe_id' | 'dich' | 'route_id' | 'part' | 'parent_batch_id' | 'dich_required'>> & { machine_code?: string | null; shift?: string | null; note?: string | null; stages?: { node_id: string; tank_ids: string[] }[] }) => patch<BatchDetail & { relabel?: boolean; stage_warnings?: StageWarning[]; next_conflicts?: NextTankConflict[] }>(`/wms/production/batches/${id}`, b))
/** đặt phiếu bổ sung của mẻ (trưởng ca · QA) — phiếu đã ghi không bỏ được */
export const useSetBatchForms = () => useProdMutation(({ id, forms }: { id: string; forms: string[] }) => apiClient.put(`/wms/production/batches/${id}/forms`, { forms }).then(r => r.data.data as { extra_forms: string[] }))
// ── Luồng của mẻ (17/11): hai bước duyệt · tem pallet · bấm ghi giờ · đổ bồn · QA ở bồn ──
export const useApproveBatch = () => useProdMutation(({ id, step, approve }: { id: string; step: 'lead' | 'qa'; approve: boolean }) => post(`/wms/production/batches/${id}/approve-${step}`, { approve }))
export const useBatchLabels = () => useProdMutation(({ id, count }: { id: string; count: number }) =>
  post<{ batch_code: string; count: number; ver: number; reprint: boolean; labels: BatchLabel[] }>(`/wms/production/batches/${id}/labels`, { count }))
/** PHIẾU GHI TỪNG Ô (18/11 — user: "cho nút ở các input, bấm vào sẽ hiện lên yêu cầu Input, nếu thời gian thì tự lấy thời gian").
 *  value vắng + ô Giờ ⇒ giờ máy chủ; value = '' ⇒ xoá ô. Hiện NGAY (vá cache trang mẻ), tải lại trang mẻ ở nền (cổng · ô bắt buộc). */
export function useLogCell() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ batchId, form, key, value }: { batchId: string; form: string; key: string; value?: string }) =>
      post<{ key: string; value: string | null; changed: boolean }>(`/wms/production/batches/${batchId}/process-log/${form}/cell`, { key, ...(value !== undefined ? { value } : {}) }),
    onSuccess: (r, v) => {
      qc.setQueryData<BatchDetail>([...K.batch, v.batchId], old => {
        if (!old) return old
        const has = old.process_logs.some(l => l.form === v.form)
        const put = (d: Record<string, string>) => { const n = { ...d }; if (r.value == null || r.value === '') delete n[r.key]; else n[r.key] = r.value; return n }
        return { ...old, process_logs: has ? old.process_logs.map(l => (l.form === v.form ? { ...l, data: put(l.data ?? {}) } : l)) : old.process_logs }
      })
    },
    onSettled: (_r, _e, v) => { void qc.invalidateQueries({ queryKey: [...K.batch, v.batchId] }) },
  })
}
/** BẮT ĐẦU phiếu: tạo phiếu (điền sẵn máy / kế hoạch) + giờ máy chủ vào mốc giờ đầu tiên (nếu còn trống) */
export function useLogStart() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ batchId, form }: { batchId: string; form: string }) =>
      post<{ key: string | null; value: string | null; changed: boolean }>(`/wms/production/batches/${batchId}/process-log/${form}/start`, {}),
    onSettled: (_r, _e, v) => { void qc.invalidateQueries({ queryKey: [...K.batch, v.batchId] }) },
  })
}
export const useTankQa = () => useProdMutation(({ tankId, qa_status, note }: { tankId: string; qa_status: BatchQa; note?: string }) =>
  post<{ batches: number; batch_codes: string }>(`/wms/production/tanks/${tankId}/qa`, { qa_status, note }))
export interface PourView {
  batch: { id: string; batch_code: string; cycle: string | null; batch_no: number | null; planned_qty: number | null; liters_per_kg?: number | null; label_count: number | null; label_ver: number; label_at: string | null
    tank_id: string | null; status: BatchStatus; material: { material_code: string; short_name: string | null; base_unit: string | null } | null
    tank: { id: string; code: string; capacity: number; unit: string } | null
    /** 29/11: mọi bồn phiếu khai — tem quét được ở bất kỳ bồn nào trong số này */
    tanks?: { id: string; code: string; capacity: number; unit: string }[]; part?: BatchPart }
  scans: PourScan[]; gate: BatchGate | null; filled: number
}
/** "Check trước khi đổ bồn trộn" mở từ trang mẻ: tình trạng quét tem của mẻ đó (18/11 — chỉ quét, không khai chu kỳ / số mẻ) — gọi tay, không cache */
export async function fetchPourStatus(batchId: string): Promise<PourView> {
  return (await apiClient.get('/wms/production/pour-status', { params: { batch_id: batchId } })).data.data as PourView
}
/** Quét một tem pallet của mẻ tại bồn. Không gửi batch_id (mở ở thẻ bồn) ⇒ server lấy mẻ từ mã lô in trong tem; sai bồn ⇒ 409 */
export const usePourScan = () => useProdMutation((b: { batch_id?: string; tank_id: string; code: string }) => post<PourView & { pallet_no: number }>('/wms/production/pour-scan', b))
// ── Bàn làm việc của mẻ: yêu cầu nguyên liệu + định mức ──
/** Sửa phiếu của mẻ (quyền edit_requirement, 17/11): có thay đổi thì BẮT BUỘC lý do · `replaces` = đổi mã (dòng mới thay cho mã cũ) */
export const useSetRequirements = () => useProdMutation(({ batchId, items, reason }: { batchId: string; items: { material_id: string; qty: number | null; replaces?: string }[]; reason?: string }) =>
  (async () => (await apiClient.put(`/wms/production/batches/${batchId}/requirements`, { items, reason })).data.data as { count: number; changed: number })())
/** Chép công thức vào mẻ — recipe_id trống = công thức của mẻ / mặc định; replace = bỏ hết phiếu cũ trước ("đổi công thức") */
export const useApplyRecipe = () => useProdMutation(({ batchId, replace, recipe_id }: { batchId: string; replace?: boolean; recipe_id?: string }) =>
  post<{ count: number; recipe_id?: string; recipe_name?: string }>(`/wms/production/batches/${batchId}/apply-recipe`, { replace, recipe_id }))
type RecipeMat = ({ id: string; material_code: string; short_name: string | null; category: string | null } & MatUnits) | null
/** Một CÔNG THỨC của mã bán thành phẩm (17/11: một mã có nhiều công thức, đúng một công thức mặc định) */
export interface RecipeRow {
  /** base_qty null = công thức CHỈ DANH SÁCH MÃ (27/11 — kho không định mức) */
  id: string; material_id: string; name: string; base_qty: number | null; note: string | null; is_active: boolean; is_default: boolean
  /** 27/11: list_only = công thức chỉ danh sách mã (đúng theo dữ liệu, kể cả khi số bị ẩn) · qty_hidden = người xem không có quyền
   *  "Xem công thức" ⇒ server bỏ cỡ mẻ + số (base_qty null KHÔNG có nghĩa là chỉ mã — đọc list_only) */
  list_only?: boolean; qty_hidden?: boolean
  updated_at: string; updated_by: string | null; material: RecipeMat; line_count?: number
}
/** công thức CHỈ DANH SÁCH MÃ (27/11) — đọc cờ của server; API cũ chưa có cờ thì suy từ cỡ mẻ trống */
export const recipeListOnly = (r: { base_qty: number | null; list_only?: boolean }) => r.list_only ?? r.base_qty == null
export interface RecipeLine { id: string; material_id: string; qty: number | null; tol_pct: number | null; sort_order: number; note: string | null; material: RecipeMat }
export interface RecipeDetail extends RecipeRow { lines: RecipeLine[] }
/** materialId = chỉ công thức của mã đó (form Mở mẻ, Đổi công thức) · activeOnly = bỏ công thức đã ngừng */
export function useRecipes(materialId?: string, activeOnly = false, enabled = true) {
  return useQuery({
    queryKey: ['prod-recipes', materialId ?? 'all', activeOnly], enabled, staleTime: 30_000,
    queryFn: async () => (await apiClient.get('/wms/production/recipes', { params: { material_id: materialId, active: activeOnly ? '1' : undefined } })).data.data as RecipeRow[],
  })
}
export function useRecipe(id: string | undefined) {
  return useQuery({
    queryKey: ['prod-recipe', id], enabled: !!id, staleTime: 10_000,
    queryFn: async () => (await apiClient.get(`/wms/production/recipes/${id}`)).data.data as RecipeDetail,
  })
}
// ── 28/12 CẶP TỶ LỆ NGUYÊN LIỆU (Cài đặt MES → Cặp tỷ lệ; form lập mẻ "QA nhập số" tự tính) ──
export interface RatioMat { id: string; material_code: string; short_name: string | null; base_unit: string | null }
/** warehouse_id null = bản chung mọi kho chế biến; một mã gốc ra nhiều mã đích = nhiều dòng (utils/mesRatio ratioGroups) */
export interface RatioRow { id: string; warehouse_id: string | null; btp_id: string | null; source_id: string; target_id: string; source_qty: number; target_qty: number; target_whole: boolean
  btp: RatioMat | null; source: RatioMat | null; target: RatioMat | null; updated_by_name: string | null; updated_at: string }
/** mảng rỗng DÙNG CHUNG (đứng yên giữa các lần vẽ) cho nơi chưa có / không dùng cặp tỷ lệ */
export const NO_RATIOS: RatioRow[] = []
/** Tỷ lệ cũng là công thức: chỉ người lập mẻ (QA duyệt) / xem công thức / khai định mức đọc được — server chốt cùng luật */
export const canSeeRatios = (perms: ModulePermissions | null) => (['view_recipe', 'manage_recipe', 'approve_qa'] as const).some(a => can(perms, 'production', a))
/** warehouseId có = bản chung + phần kho đó khai riêng; '' = chỉ bản chung; undefined = chưa biết kho, không tải */
export function useMaterialRatios(warehouseId: string | undefined, enabled = true) {
  const perms = useAuthStore(s => s.user)?.module_permissions as ModulePermissions | null ?? null
  return useQuery({
    queryKey: ['prod-ratios', warehouseId], enabled: enabled && warehouseId !== undefined && canSeeRatios(perms), staleTime: 30_000,
    queryFn: async () => (await apiClient.get('/wms/production/material-ratios', { params: { warehouse_id: warehouseId || undefined } })).data.data as RatioRow[],
  })
}
function useRatioMutation<TVars>(fn: (v: TVars) => Promise<{ count: number }>) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: fn, onSettled: () => { void qc.invalidateQueries({ queryKey: ['prod-ratios'] }) } })
}
/** Một nhóm: mã gốc ⇒ các mã đích. `ids` = các dòng của nhóm lúc mở form (trống = nhóm mới). */
export interface RatioInput { ids: string[]; warehouse_id: string | null; btp_id: string | null; source_id: string; source_qty: number; targets: { target_id: string; target_qty: number }[] }
export const useSaveRatio = () => useRatioMutation(({ ids, ...b }: RatioInput) =>
  (ids.length ? apiClient.put('/wms/production/material-ratios', { ...b, ids }) : apiClient.post('/wms/production/material-ratios', b)).then(r => r.data.data as { count: number }))
/** Xóa cả nhóm mà dòng `id` thuộc về */
export const useDeleteRatio = () => useRatioMutation(({ id, warehouse_id }: { id: string; warehouse_id: string | null }) =>
  apiClient.delete(`/wms/production/material-ratios/${id}`, { params: { warehouse_id: warehouse_id || undefined } }).then(r => r.data.data as { count: number }))
export interface RecipeInput {
  id?: string; material_id: string; name: string; base_qty: number | null; note: string | null; is_active: boolean; is_default: boolean
  lines: { material_id: string; qty: number | null; tol_pct: number | null }[]
}
/** id có ⇒ sửa công thức đó; trống ⇒ tạo công thức MỚI cho mã */
export const useSaveRecipe = () => useProdMutation(({ id, material_id, ...b }: RecipeInput) =>
  (async () => (id
    ? await apiClient.put(`/wms/production/recipes/${id}`, b)
    : await apiClient.post('/wms/production/recipes', { material_id, ...b })).data.data as { id: string; lines: number; is_default: boolean })())
/** Nạp định mức từ Excel (19/11): preflight = chỉ kiểm, không ghi (khỏi nạp lại danh sách); lần ghi thật làm mới Định mức */
/** Danh sách mã cho file mẫu Nạp định mức (20/11) — gọi khi bấm Tải mẫu, không cache. */
export async function fetchRecipeImportCatalog(): Promise<RecipeImportCatalog> {
  return (await apiClient.get('/wms/production/recipes/import-catalog', { timeout: 60000 })).data.data as RecipeImportCatalog
}

export function useImportRecipes() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ file, preflight }: { file: File; preflight: boolean }): Promise<UploadResult & Partial<UploadPreflight>> => {
      const { body, headers } = await excelUploadBody(file)
      return (await apiClient.post(`/wms/production/recipes/import${preflight ? '?preflight=1' : ''}`, body, { headers, timeout: 120000 })).data.data
    },
    onSuccess: (_d, v) => {
      if (v.preflight) return
      void qc.invalidateQueries({ queryKey: ['prod-recipes'] })
      void qc.invalidateQueries({ queryKey: ['prod-recipe'] })
    },
  })
}
/** blocks: mảng = lưu bản sửa riêng · null = về theo mẫu chung · bỏ trống = giữ nguyên */
/** data vắng = chỉ lưu cấu trúc (18/11 — giá trị ghi từng ô qua useLogCell, lưu cấu trúc không đè giá trị người khác vừa ghi) */
export const useSaveProcessLog = () => useProdMutation(({ batchId, form, data, blocks }: { batchId: string; form: string; data?: Record<string, string>; blocks?: FormBlock[] | null }) =>
  (async () => (await apiClient.put(`/wms/production/batches/${batchId}/process-log/${form}`, { ...(data !== undefined ? { data } : {}), ...(blocks !== undefined ? { blocks } : {}) })).data.data as ProcessLog)())
export const useConfirmProcessLog = () => useProdMutation(({ batchId, form, confirm }: { batchId: string; form: string; confirm: boolean }) =>
  post<ProcessLog>(`/wms/production/batches/${batchId}/process-log/${form}/confirm`, { confirm }))
// ── Mẫu phiếu theo dõi (cấu hình ở Cài đặt MES) ──
/** optional = phiếu BỔ SUNG (chỉ có ở mẻ được chọn) · material_ids = mã BTP mặc định có phiếu này (17/11) */
export interface ProcessFormDef { code: string; title: string; short: string; blocks: FormBlock[]; sort_order: number; is_active: boolean; optional: boolean; material_ids: string[]; updated_by_name: string | null; updated_at: string }
export function useProcessForms() {
  return useQuery({ queryKey: ['prod-process-forms'], staleTime: 60_000,
    queryFn: async () => (await apiClient.get('/wms/production/process-forms')).data.data as ProcessFormDef[] })
}
export function useSaveProcessForm() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ code, ...b }: { code: string; title: string; short: string; is_active: boolean; sort_order?: number; blocks: FormBlock[]; optional?: boolean; material_ids?: string[] }) =>
      (await apiClient.put(`/wms/production/process-forms/${code}`, b)).data.data as ProcessFormDef,
    onSettled: () => { for (const k of [['prod-process-forms'], K.batch, K.batches, K.tanks]) void qc.invalidateQueries({ queryKey: k }) },
  })
}
// ── Báo cáo sử dụng NVL theo ca ──
export interface ShiftReportHead {
  id: string; warehouse_id: string; report_date: string; shift: string; from_at: string; to_at: string | null; status: 'OPEN' | 'CLOSED'
  note: string | null; opened_by_name: string | null; closed_by_name: string | null; created_at: string
  /** 25/11 — ca đã chốt MỚI NHẤT của kho (chỉ ca này điều chỉnh tồn theo số đếm được) · đã điều chỉnh lúc / người */
  latest_closed?: boolean; stock_adjusted_at?: string | null; stock_adjusted_by_name?: string | null
}
export interface ShiftRow extends MatUnits {
  material_id: string; material_code: string; material_name: string | null
  opening: number; opening_src: 'COUNT' | 'BOOK'; received: number; used: number; book: number; actual: number | null
  /** 25/11: lần cấp của ca TRƯỚC bị huỷ trong ca này (hàng về lại tồn) — sổ cân: đầu + nhập − dùng + hoàn = sổ */
  returned?: number
  /** 25/11 (NVL đã mất): trong tồn sổ có phần ĐANG CHẶN (hoàn về lô nhưng không tái dùng được) · điều chỉnh tồn trong ca ·
   *  đã xoá hàng chặn bởi "Điều chỉnh tồn theo số đếm" của báo cáo này. Sổ cân: đầu + nhập − dùng + hoàn + điều chỉnh = sổ */
  blocked?: number; adjusted?: number; written_off?: number
  by_batch: Record<string, number>
}
export interface ShiftReport {
  report: ShiftReportHead
  batches: { id: string; batch_code: string; cycle: string | null; shift: string | null; machine_code: string | null; material_code: string; material_name: string | null }[]
  rows: ShiftRow[]
  /** 27/12: không có quyền Xem công thức ⇒ chỉ tổng theo mã của ca, không chia theo mẻ */
  by_batch_hidden?: boolean
}
// ── BÁO CÁO NVL THEO CHU KỲ (18/11 f — chu kỳ lớn hơn ca, mẻ; báo cáo cuối tách ca · mẻ · nhân sự) ────────────────────────────────────
export interface CycleListRow {
  /** 1/12: một dòng / (tháng SX, chu kỳ) — chu kỳ lặp lại mỗi tháng */
  prod_period: string
  cycle: string; batches: number; cancelled: number; filled: number; first_at: string; last_at: string
  date_from: string | null; date_to: string | null; shifts: string[]; btp: string[]
}
export interface CycleBatch {
  id: string; batch_code: string; batch_no: number | null; shift: string | null; prod_date: string | null
  material_id: string; material_code: string; material_name: string | null; base_unit: string | null
  tank_id: string | null; tank_code: string | null; planned_qty: number | null; status: BatchStatus; qa_status: BatchQa
  stage: string; step: string | null; created_at: string; opened_by_name: string | null
  lead_ok_at: string | null; lead_ok_by_name: string | null; qa_ok_at: string | null; qa_ok_by_name: string | null
  label_at: string | null; label_by_name: string | null; label_count: number | null
  rm_first_at: string | null; rm_last_at: string | null; rm_lines: number
  /** lần cấp sai thứ tự luân chuyển · hàng hết hạn QA duyệt · dòng cấp đã huỷ */
  rm_bad: number; rm_exp: number; rm_rev: number
  filled_qty: number; filled_at: string | null; filled_by_name: string | null; tank_qa_at: string | null; tank_qa_by_name: string | null
  /** 27/11: mẻ không định mức — cột so định mức in "—" */
  no_norm?: boolean
}
/** một ô NVL × mẻ (21/11): req = phiếu đang hiệu lực (null = dòng đã bỏ / mã ngoài phiếu) · std = ĐỊNH MỨC GỐC theo công thức (null = dòng
 *  thêm tay / ngoài phiếu) · rm = dòng đã bỏ khỏi phiếu · why = lý do sửa phiếu · mức lệch % · thực cấp · số lần cấp */
export interface CycleCell { req: number | null; std: number | null; rm: boolean; why: string | null; tol: number | null; iss: number; n: number
  /** 27/11: ô của mẻ không định mức — chỉ có thực cấp */
  nn?: boolean }
export interface CycleRow extends MatUnits { material_id: string; material_code: string; material_name: string | null; cells: Record<string, CycleCell> }
export interface CyclePerson {
  name: string; open: number; lead: number; qaok: number; label: number; rm: number; rm_rev: number; rm_bad: number; rm_exp: number; rm_batches: number
  pour: number; fill: number; tankqa: number; log: number; logok: number; batches: number; shifts: string[]; first_at: string | null; last_at: string | null
}
export interface CycleReport { warehouse_id: string; cycle: string; prod_period?: string | null; batches: CycleBatch[]; rows: CycleRow[]; people: CyclePerson[] }
export function useCycles(warehouseId: string | undefined, search = '') {
  return useQuery({
    queryKey: ['prod-cycles', warehouseId, search], enabled: !!warehouseId, staleTime: 15_000, placeholderData: keepPreviousData,
    queryFn: async () => (await apiClient.get('/wms/production/cycles', { params: { warehouse_id: warehouseId, search: search || undefined } })).data.data as CycleListRow[],
  })
}
export function useCycleReport(warehouseId: string | undefined, cycle: string | undefined, period?: string) {
  return useQuery({
    queryKey: ['prod-cycle', warehouseId, cycle, period ?? ''], enabled: !!warehouseId && !!cycle, staleTime: 10_000,
    queryFn: async () => (await apiClient.get('/wms/production/cycles/report', { params: { warehouse_id: warehouseId, cycle, prod_period: period || undefined } })).data.data as CycleReport,
  })
}
// ── DASHBOARD BÁO CÁO NVL THEO THỜI GIAN (22/11) — mes_dashboard: mọi khối trong MỘT lời gọi; mes_dashboard_detail: dữ liệu khi bấm vào ──
export type DashGrain = 'batch' | 'day' | 'week' | 'month' | 'year'
interface DashKg { std_kg: number; total_kg: number }
export interface DashTotals extends DashKg {
  batches: number; filled: number; pass: number; dev_batches: number; lines: number; pending: number; ok: number; over: number; under: number; extra: number
  /** 27/11: mẻ đã nạp CÓ định mức (mẫu số của "mẻ đạt") · số mẻ không định mức (không tính lệch) */
  filled_norm?: number; no_norm?: number
  edited: number; sheet_kg: number; iss_kg: number; edit_kg: number; exec_kg: number; avg_min: number | null; rm_bad: number; qa_released: number; qa_rejected: number
}
export interface DashPrev extends DashKg { batches: number; filled: number; filled_norm?: number; no_norm?: number; pass: number; over: number; under: number; extra: number; avg_min: number | null; qa_released: number; qa_rejected: number }
export interface DashBucket extends DashKg { k: string; batches: number; filled: number; filled_norm?: number; no_norm?: number; pass: number; dev_batches: number; dev_lines: number; edit_kg: number; exec_kg: number }
export interface DashPoint extends DashKg { id: string; code: string; no: number | null; shift: string | null; at: string; filled: boolean; pct: number | null; dev: number; pending: number }
export interface DashHeat extends DashKg { shift: string | null; k: string; batches: number; dev_batches: number }
export interface DashGroup extends DashKg { batches: number; filled: number; filled_norm?: number; no_norm?: number; pass: number; dev_lines: number }
export interface DashShift extends DashGroup { shift: string | null }
export interface DashBtp extends DashGroup { btp_id: string; code: string; name: string | null }
export interface DashPareto { material_id: string; code: string; name: string | null; unit: string | null; n: number; batches: number; over: number; under: number; extra: number; std: number; iss: number }
export interface DashSpc { id: string; code: string; no: number | null; shift: string | null; d: string; at: string; pct: number; dev: number; filled: boolean }
export interface DashExc extends DashKg {
  id: string; code: string; no: number | null; shift: string | null; d: string; btp: string; filled: boolean; pct: number; dev: number; edit_kg: number; exec_kg: number; extra: number
  mat: { code: string; name: string | null; unit: string | null; state: string; diff: number } | null
}
export interface MesDashboard {
  warehouse_id: string; date_from: string; date_to: string; grain: DashGrain; computed_at: string; prev_from: string; prev_to: string
  targets: { dev_pct: number; pass_pct: number }
  totals: DashTotals; prev: DashPrev; buckets: DashBucket[]; points: DashPoint[] | null; heat: DashHeat[]; shifts: DashShift[]; btp: DashBtp[]
  pareto_total: number; pareto: DashPareto[]; spc: DashSpc[]; exc: DashExc[]
}
/** prev_from / prev_to (23/11) = kỳ so liền trước cùng kiểu (tháng trước · năm trước…); vắng ⇒ cùng số ngày liền trước */
export interface DashQuery { warehouse_id: string; date_from: string; date_to: string; grain: DashGrain; prev_from?: string; prev_to?: string }
export function useMesDashboard(q: DashQuery | null) {
  return useQuery({
    queryKey: ['prod-dash', q?.warehouse_id, q?.date_from, q?.date_to, q?.grain, q?.prev_from, q?.prev_to], enabled: !!q?.warehouse_id, staleTime: 30_000, placeholderData: keepPreviousData,
    queryFn: async () => (await apiClient.get('/wms/production/dashboard', { params: q })).data.data as MesDashboard,
  })
}
export type DashOnly = 'dev' | 'fail' | 'pass' | 'filled' | 'running' | 'edited' | 'exec' | 'qa_rejected' | 'rm_bad' | 'over' | 'under' | 'extra'
export interface DashDetailQuery { warehouse_id: string; date_from: string; date_to: string; kind: 'batches' | 'lines'; shift?: string; btp_id?: string; material_id?: string; only?: DashOnly }
export interface DashBatchRow {
  id: string; code: string; no: number | null; shift: string | null; d: string; at: string; btp: string; btp_name: string | null; filled: boolean; qa_status: string
  open_min: number | null; rm_bad: number; lines: number; pending: number; over: number; under: number; extra: number; edited: number
  std_kg: number; iss_kg: number; edit_kg: number; exec_kg: number; total_kg: number; pct: number | null
}
export interface DashLineRow {
  batch_id: string; code: string; no: number | null; shift: string | null; d: string; filled: boolean; btp: string; mat_id: string; mat_code: string
  mat_name: string | null; unit: string | null; state: 'over' | 'under' | 'extra'; std: number; sheet: number; iss: number; diff: number; edit: number; exec: number
  pct: number | null; why: string | null
}
export type MesDashDetail = { kind: 'batches'; total: number; rows: DashBatchRow[] } | { kind: 'lines'; total: number; rows: DashLineRow[] }
export function useMesDashboardDetail(q: DashDetailQuery | null) {
  return useQuery({
    queryKey: ['prod-dash-detail', q], enabled: !!q?.warehouse_id, staleTime: 30_000,
    queryFn: async () => (await apiClient.get('/wms/production/dashboard/detail', { params: q })).data.data as MesDashDetail,
  })
}
/** DỮ LIỆU THÔ TIÊU HAO NVL (18/11 g — "để làm việc với ERP SAP"): mỗi dòng một phát sinh Cấp (+) / Huỷ cấp (−). Lọc theo ngày của phát sinh
 *  (giờ VN) hoặc theo chu kỳ. Màn hình: một trang + tổng + dải số. */
export interface RawFilter {
  warehouse_id: string; date_from?: string; date_to?: string; cycle?: string; prod_period?: string; search?: string
  event?: 'ISSUE' | 'REVERSAL'; flag?: 'rotation' | 'expiry' | 'reversed'
}
export function useConsumptionRaw(f: RawFilter & { page: number; page_size: number }, enabled = true) {
  return useQuery({
    queryKey: ['prod-consumption-raw', f], enabled: enabled && !!f.warehouse_id && (!!f.cycle || (!!f.date_from && !!f.date_to)),
    staleTime: 10_000, placeholderData: keepPreviousData,
    queryFn: async () => (await apiClient.get('/wms/production/consumption-raw', { params: f })).data.data as { rows: RawEvent[]; total: number; summary: RawSummary },
  })
}
/** File xuất (quyền export): lật trang 2.000 dòng tới hết. part = events (phát sinh) · req (định mức – thực cấp theo mẻ) · fill (nạp bồn). */
export async function fetchRawAll<P extends 'events' | 'req' | 'fill'>(f: RawFilter, part: P, onProgress?: (n: number) => void):
  Promise<P extends 'events' ? RawEvent[] : P extends 'req' ? RawReq[] : RawFill[]> {
  const size = 2000
  const out: unknown[] = []
  for (let page = 1; page <= 500; page++) {
    const rows = (await apiClient.get('/wms/production/consumption-raw/export', { params: { ...f, part, sort: 'asc', page, page_size: size } })).data.data.rows as unknown[]
    out.push(...rows)
    onProgress?.(out.length)
    if (rows.length < size) break
  }
  return out as P extends 'events' ? RawEvent[] : P extends 'req' ? RawReq[] : RawFill[]
}

export function useShiftReports(warehouseId: string | undefined) {
  return useQuery({
    queryKey: ['prod-shift-reports', warehouseId], enabled: !!warehouseId, staleTime: 15_000,
    queryFn: async () => (await apiClient.get('/wms/production/shift-reports', { params: { warehouse_id: warehouseId } })).data.data as ShiftReportHead[],
  })
}
/** Tên ca lấy từ danh mục ca dùng chung (Cài đặt WMS → Ca — cùng nguồn với Sổ đóng gói) để mẻ · báo cáo ca · trang sổ
 *  cùng một nhãn. Danh mục trống ⇒ Ca 1–3. `current` (giá trị đang lưu không có trong danh mục) được giữ làm một lựa chọn. */
export function useShiftNames(current?: string | null): string[] {
  const { data } = useImportShifts()
  return useMemo(() => {
    const names = ((data ?? []) as { name?: string | null; code?: string | null; is_active?: boolean | null }[])
      .filter(s => s.is_active !== false).map(s => (s.name || s.code || '').trim()).filter(Boolean)
    const base = names.length ? names : ['Ca 1', 'Ca 2', 'Ca 3']
    return current && !base.includes(current) ? [...base, current] : base
  }, [data, current])
}
/** Ca đang chạy theo giờ bắt đầu đã khai (null = chưa khai giờ ⇒ người dùng tự chọn) */
export function useShiftNow(): () => { name: string; dayOffset: 0 | -1 } | null {
  const { data } = useImportShifts()
  return () => { const r = shiftNow(data); const name = (r?.shift.name || r?.shift.code || '').trim(); return r && name ? { name, dayOffset: r.dayOffset } : null }
}
export function useShiftReport(id: string | undefined) {
  return useQuery({
    queryKey: ['prod-shift-report', id], enabled: !!id, staleTime: 10_000,
    queryFn: async () => (await apiClient.get(`/wms/production/shift-reports/${id}`)).data.data as ShiftReport,
  })
}
export const useOpenShift = () => useProdMutation((b: { warehouse_id: string; report_date: string; shift: string }) => post<{ id: string }>('/wms/production/shift-reports', b))
export const useSaveShift = () => useProdMutation(({ id, ...b }: { id: string; items: { material_id: string; qty_actual: number | null }[]; note?: string | null; close?: boolean }) =>
  (async () => (await apiClient.put(`/wms/production/shift-reports/${id}`, b)).data.data as ShiftReport)())
/** HUỶ MẺ (25/11): mẻ đã cấp NVL gửi ĐỦ các dòng cấp còn hiệu lực + phần chặn (không tái dùng) của từng dòng; mẻ chưa cấp gửi rỗng */
export const useCancelBatch = () => useProdMutation(({ id, reason, lines }: { id: string; reason?: string; lines?: { consumption_id: string; qty_block: number }[] }) =>
  post<{ reversed: number; kept: number; blocked: number }>(`/wms/production/batches/${id}/cancel`,
    { ...(reason ? { reason } : {}), ...(lines?.length ? { lines, qty_semantics: 'base' } : {}) }))
export const useConsumeScan = () => useProdMutation(({ batchId, entry_id, qty, rotation_override_reason }: { batchId: string; entry_id: string; qty: number; rotation_override_reason?: string }) =>
  postOnce<{ rows: { pallet_code: string; qty: number; remaining: number; rotation_violation?: boolean | null }[] }>(`/wms/production/batches/${batchId}/consume-scan`,
    { entry_id, qty, ...(rotation_override_reason ? { rotation_override_reason } : {}) }))
export const useConsumeLot = () => useProdMutation(({ batchId, rotation_override_reason, ...b }: { batchId: string; material_id: string; production_date: string | null; batch_lot: string | null; qty: number; rotation_override_reason?: string }) =>
  postOnce<{ rows: { pallet_code: string; qty: number; remaining: number; rotation_violation?: boolean | null }[] }>(`/wms/production/batches/${batchId}/consume-lot`,
    { ...b, ...(rotation_override_reason ? { rotation_override_reason } : {}) }))
/** Đối tượng xin / duyệt dùng hàng HẾT HẠN: một tem, hoặc một lô không tem (mã + NSX + mã lô) */
export type ExpirySubject = { entry_id: string } | { material_id: string; production_date: string | null; batch_lot: string | null }
/** người cấp gửi QA duyệt (đã từ chối thì gửi lại) */
export const useExpiryRequest = () => useProdMutation(({ batchId, subject, note }: { batchId: string; subject: ExpirySubject; note?: string }) =>
  post<ExpiryApproval>(`/wms/production/batches/${batchId}/expiry-approvals`, { ...subject, ...(note ? { note } : {}) }))
/** QA duyệt / từ chối (kèm căn cứ) — quyền production.approve_expired */
export const useExpiryDecide = () => useProdMutation(({ batchId, subject, decision, note }: { batchId: string; subject: ExpirySubject; decision: 'APPROVED' | 'REJECTED'; note: string }) =>
  post<ExpiryApproval>(`/wms/production/batches/${batchId}/expiry-approvals/decide`, { ...subject, decision, note }))
/** huỷ một dòng cấp — qty_block (25/11) = phần KHÔNG tái dùng được: hoàn về đúng lô nhưng thành hàng chặn, chờ điều chỉnh */
export const useReverseConsumption = () => useProdMutation(({ id, reason, qty_block }: { id: string; reason: string; qty_block?: number }) =>
  post(`/wms/production/consumption/${id}/reverse`, { reason, ...(qty_block ? { qty_block, qty_semantics: 'base' } : {}) }))

// ── HÀNG CHẶN · ĐIỀU CHỈNH TỒN THEO SỐ ĐẾM · SỔ CHÊNH LỆCH (25/11 — NVL đã mất, user chốt) ─────────────────────────────────
export interface AdjustPlanBlock { block_id: string; pallet_code: string; open: number; take: number; reason: string; created_at: string; created_by_name: string | null }
export interface AdjustPlanMat extends MatUnits {
  material_id: string; material_code: string; material_name: string | null
  book: number; actual: number; diff: number; write_off: number; unexplained: number; blocks: AdjustPlanBlock[]
}
export interface AdjustPlan { ok: boolean; reason: string | null; materials: AdjustPlanMat[] }
export function useShiftAdjustPlan(id: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['prod-shift-adjust-plan', id], enabled: !!id && enabled, staleTime: 0,
    queryFn: async () => (await apiClient.get(`/wms/production/shift-reports/${id}/adjust-plan`)).data.data as AdjustPlan,
  })
}
export const useShiftAdjust = () => useProdMutation(({ id, material_ids }: { id: string; material_ids: string[] }) =>
  post<{ blocks: number }>(`/wms/production/shift-reports/${id}/adjust`, { material_ids }))
export const useBlockAct = () => useProdMutation(({ id, kind, qty, note }: { id: string; kind: 'WRITE_OFF' | 'RELEASE'; qty?: number; note?: string }) =>
  post(`/wms/production/blocks/${id}/${kind === 'WRITE_OFF' ? 'write-off' : 'release'}`, { ...(qty != null ? { qty, qty_semantics: 'base' } : {}), ...(note ? { note } : {}) }))
export interface VarianceRow extends MatUnits {
  material_id: string; material_code: string; material_name: string | null
  /** tồn sổ hiện tại (dùng được + đang chặn) · đang chặn chưa điều chỉnh (hiện tại) */
  book: number; blocked_open: number
  /** trong kỳ: chặn mới · bỏ chặn · xoá hàng chặn · điều chỉnh khác (tay / kiểm kê / nạp Excel, có dấu) · số lần điều chỉnh khác */
  blocked: number; released: number; written_off: number; adjusted: number; adjust_count: number
  /** chênh lệch so sổ SAP trong kỳ = điều chỉnh khác − xoá hàng chặn */
  variance: number
}
export type VarianceKind = 'BLOCK' | 'RELEASE' | 'WRITE_OFF' | 'ADJUST'
export interface VarianceEvent extends MatUnits {
  at: string; kind: VarianceKind; material_id: string; material_code: string; material_name: string | null
  pallet_code: string; production_date: string | null; batch_lot: string | null
  /** lượng của tác động · effect = phần làm ĐỔI TỒN SỔ (xoá hàng chặn −, điều chỉnh có dấu; chặn / bỏ chặn = 0) */
  qty: number; effect: number; note: string | null; actor: string | null; ref: string | null
}
export interface BlockRow extends MatUnits {
  id: string; entry_id: string; pallet_code: string; material_id: string; material_code: string; material_name: string | null
  production_date: string | null; batch_lot: string | null; qty: number; open: number; written_off: number; released: number
  reason: string; source: 'REVERSE' | 'BATCH_CANCEL'; batch_id: string | null; batch_code: string | null; created_at: string; created_by_name: string | null
}
export interface VarianceParams { warehouse_id: string; date_from: string; date_to: string; material_id?: string; page?: number; page_size?: number }
export function useStockVariance<T>(part: 'summary' | 'events' | 'blocks', p: VarianceParams, enabled = true) {
  return useQuery({
    queryKey: ['prod-stock-variance', part, p], enabled: enabled && !!p.warehouse_id, staleTime: 15_000, placeholderData: keepPreviousData,
    queryFn: async () => (await apiClient.get('/wms/production/stock-variance', { params: { ...p, part } })).data.data as { rows: T[]; total?: number },
  })
}
/** file Excel: lật trang tới hết (quyền export) */
export async function fetchVarianceEvents(p: VarianceParams): Promise<VarianceEvent[]> {
  const out: VarianceEvent[] = []
  for (let page = 1; page <= 200; page++) {
    const d = (await apiClient.get('/wms/production/stock-variance/export', { params: { ...p, part: 'events', page, page_size: 2000 } })).data.data as { rows: VarianceEvent[]; total: number }
    out.push(...d.rows)
    if (!d.rows.length || out.length >= d.total) break
  }
  return out
}

export interface TankInput { warehouse_id: string; code: string; name?: string; capacity: number; unit?: 'L'; note?: string; tank_type?: string | null }
export const useCreateTank = () => useProdMutation((t: TankInput) => post<TankRow>('/wms/production/tanks', t))
export const useUpdateTank = () => useProdMutation(({ id, ...t }: { id: string; name?: string | null; capacity?: number; unit?: 'L' | 'KG'; is_active?: boolean; note?: string | null; tank_type?: string | null }) => patch<TankRow>(`/wms/production/tanks/${id}`, t))
export const useTankFill = () => useProdMutation(({ tankId, batch_id, qty }: { tankId: string; batch_id: string; qty: number }) => postOnce(`/wms/production/tanks/${tankId}/fill`, { batch_id, qty }))
export const useTankAdjust = () => useProdMutation(({ tankId, level, reason }: { tankId: string; level: number; reason: string }) => post(`/wms/production/tanks/${tankId}/adjust`, { level, reason }))
export const useTankTransfer = () => useProdMutation(({ tankId, ...b }: { tankId: string; to_tank_id: string; qty: number; reason?: string; machine_code?: string; off_route?: boolean }) => postOnce(`/wms/production/tanks/${tankId}/transfer`, b))

// ── 29/11 LOẠI BỒN · QUY TRÌNH BỒN · MÃ BTP ⇄ QUY TRÌNH + MÃ DỊCH ──────────────────────────────────────────────────
export interface TankType { code: string; name: string; sort_order: number; is_active: boolean; tanks: number }
export type RouteBranch = 'BASE' | 'DICH' | 'MIX'
export interface RouteNode { id: string; kind: 'tank' | 'fill'; name: string; type: string | null; branch: RouteBranch | null; tank_ids: string[]; qa: boolean; x: number; y: number }
export interface RouteEdge { from: string; to: string; machine: string | null }
export interface RouteGraph { nodes: RouteNode[]; edges: RouteEdge[] }
/** ô ĐẦU của một nhánh — form mở mẻ chọn bồn theo đây: đúng loại bồn + (ô không ghim hoặc bồn nằm trong danh sách ghim) */
export interface RouteStart { node_id: string; name: string; type: string | null; tank_ids: string[] }
export interface RouteRow { id: string; name: string; note: string | null; is_active: boolean; updated_at: string; updated_by_name: string | null
  has_dich: boolean; starts: { BASE: RouteStart[]; DICH: RouteStart[] }; steps: number; machines: string[]; graph?: RouteGraph; materials?: number; is_default?: boolean }
export interface BtpRouteRow { material_id: string; material_code: string; short_name: string | null; base_unit: string | null; is_active: boolean
  liters_per_kg: number | null; tank_hold_hours: number | null; dich_required: boolean; dich_codes: DichCode[]; routes: { route_id: string; is_default: boolean }[] }
/** Mã dịch = mã con của một mã BTP (khai ở Mã hàng) */
export interface DichCode { id: string; material_code: string; short_name: string | null; base_unit: string | null; is_default: boolean; is_active: boolean; liters_per_kg: number | null; tank_hold_hours: number | null }
/** Form mở mẻ: mã BTP ⇒ quy trình + mã dịch con; mã dịch ⇒ mã BTP cha + các quy trình CÓ NHÁNH DỊCH của mã cha */
export interface BtpRoutes { material_id: string; kind: 'BTP' | 'DICH'; base_unit: string | null; liters_per_kg: number | null; tank_hold_hours: number | null; dich_required: boolean
  parent: { id: string; material_code: string; short_name: string | null } | null; dich_codes: DichCode[]; parent_routes: number; routes: RouteRow[] }
export interface DichParentBatch { id: string; batch_code: string; cycle: string | null; batch_no: number | null; prod_date: string; prod_period?: string | null; shift: string | null; planned_qty: number | null; route_name: string | null; route_id: string | null }
export interface TankTarget { id: string; code: string; name: string | null; tank_type: string | null; capacity: number; unit: string; content: number; on_route: boolean; step: string | null; machine: string | null
  /** 1/12: bồn này nằm trong các bồn mẻ đã chọn cho chặng sau (chỉ có nghĩa khi source.plan_enforced) */
  planned?: boolean
  /** C244: câu chặn khi bồn này đang chứa lô khác chặng cuối / chặng giữa với lô sắp đổ vào; null = đổ được */
  clash?: string | null }
export interface TankTargets { source: { routed: number; lots: number; steps: string[]; route_names: string[]; final: boolean; qa_wait: string[]; plan_enforced?: boolean }; targets: TankTarget[] }
const RK = { types: ['prod-tank-types'] as const, routes: ['prod-routes'] as const, btp: ['prod-btp-routes'] as const }
/** bồn `t` có khớp một trong các ô đầu không (chỉ để LỌC danh sách chọn — server kiểm lại bằng mes_route_match) */
export const tankFitsStarts = (t: { id: string; tank_type?: string | null }, starts: RouteStart[]) =>
  starts.some(s => s.type === (t.tank_type ?? null) && (!s.tank_ids.length || s.tank_ids.includes(t.id)))
export function useTankTypes(enabled = true) {
  return useQuery({ queryKey: RK.types, enabled, staleTime: 5 * 60_000, queryFn: async () => (await apiClient.get('/wms/production/tank-types')).data.data as TankType[] })
}
export function useTankRoutes(enabled = true) {
  return useQuery({ queryKey: RK.routes, enabled, staleTime: 60_000, queryFn: async () => (await apiClient.get('/wms/production/routes')).data.data as RouteRow[] })
}
export function useBtpRouteList(enabled = true) {
  return useQuery({ queryKey: RK.btp, enabled, staleTime: 60_000, queryFn: async () => (await apiClient.get('/wms/production/btp-routes')).data.data as BtpRouteRow[] })
}
/** quy trình của MỘT mã BTP (form mở mẻ) — kèm mã dịch + ô đầu từng nhánh */
export function useBtpRoutes(materialId: string | undefined, enabled = true) {
  return useQuery({ queryKey: [...RK.btp, materialId], enabled: enabled && !!materialId, staleTime: 30_000,
    queryFn: async () => (await apiClient.get(`/wms/production/btp-routes/${materialId}`)).data.data as BtpRoutes })
}
/** bồn đích của form Chuyển bồn — đọc lúc mở form, không giữ cache (bồn đổi liên tục) */
export function useTankTargets(tankId: string | undefined, enabled = true) {
  return useQuery({ queryKey: [...K.tanks, 'targets', tankId], enabled: enabled && !!tankId, staleTime: 0,
    queryFn: async () => (await apiClient.get(`/wms/production/tanks/${tankId}/targets`)).data.data as TankTargets })
}
function useRouteMutation<TVars, TRes = unknown>(fn: (v: TVars) => Promise<TRes>) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: fn, onSettled: () => { for (const k of [RK.types, RK.routes, RK.btp, K.tanks, K.batch, ['prod-tanks-for-run'], ['materials'], ['materials-paged'], ['materials-summary']]) void qc.invalidateQueries({ queryKey: k }) } })
}
export const useCreateTankType = () => useRouteMutation((b: { name: string }) => post<TankType>('/wms/production/tank-types', b))
export const useUpdateTankType = () => useRouteMutation(({ code, ...b }: { code: string; name?: string; sort_order?: number; is_active?: boolean }) => patch<TankType>(`/wms/production/tank-types/${code}`, b))
export const useSaveRoute = () => useRouteMutation(({ id, ...b }: { id?: string; name: string; note?: string | null; is_active?: boolean; graph: RouteGraph }) =>
  (id ? apiClient.put(`/wms/production/routes/${id}`, b) : apiClient.post('/wms/production/routes', b)).then(r => r.data.data as RouteRow))
export const useDeleteRoute = () => useRouteMutation((id: string) => apiClient.delete(`/wms/production/routes/${id}`).then(r => r.data.data as { id: string }))
/** Mẻ BTP đang mở của mã cha mà chưa có mẻ dịch — ô "Thuộc mẻ BTP" khi mở mẻ dịch */
export function useDichParents(warehouseId: string | undefined, materialId: string | undefined, enabled = true) {
  return useQuery({ queryKey: ['prod-batches', 'dich-parents', warehouseId, materialId], enabled: enabled && !!warehouseId && !!materialId, staleTime: 15_000,
    queryFn: async () => (await apiClient.get('/wms/production/batches/dich-parents', { params: { warehouse_id: warehouseId, material_id: materialId } })).data.data as DichParentBatch[] })
}
export const useSetDichRequired = () => useProdMutation(({ id, required }: { id: string; required: boolean }) => post<{ id: string; dich_required: boolean }>(`/wms/production/batches/${id}/dich-required`, { required }))
export const useSaveBtpRoutes = () => useRouteMutation(({ materialId, ...b }: { materialId: string; routes: { route_id: string; is_default: boolean }[] }) =>
  apiClient.put(`/wms/production/btp-routes/${materialId}`, b).then(r => r.data.data as { routes: number }))
/** Mã dịch · quy đổi lít · "mã yêu cầu mẻ dịch" — cửa ghi của Sản xuất (quyền production.manage_dich) */
export const useCreateDichCode = () => useRouteMutation(({ parentId, ...b }: { parentId: string; material_code?: string; name: string; liters_per_kg?: number | null }) =>
  post<{ id: string }>(`/wms/production/btp/${parentId}/dich-codes`, b))
export const useUpdateDichCode = () => useRouteMutation(({ id, ...b }: { id: string; name?: string; liters_per_kg?: number | null; dich_default?: true }) =>
  apiClient.put(`/wms/production/dich-codes/${id}`, b).then(r => r.data.data as { id: string }))
export const useSaveBtpMes = () => useRouteMutation(({ materialId, ...b }: { materialId: string; liters_per_kg?: number | null; dich_required?: boolean }) =>
  apiClient.put(`/wms/production/btp/${materialId}/mes`, b).then(r => r.data.data as { id: string }))
/** Một mức quy đổi lít cho nhiều mã bán thành phẩm (màn Mã hàng) */
export const useSaveBtpRatio = () => useRouteMutation((b: { material_ids: string[]; liters_per_kg: number }) =>
  apiClient.put('/wms/production/btp-ratio', b).then(r => r.data.data as { updated: number; skipped: number }))
/** Gắn mẻ dịch đang đứng riêng vào một mẻ BTP (parent_batch_id), hoặc gỡ ra (null) */
/** Khai bồn các chặng sau của mẻ (thay trọn danh sách) — trả cảnh báo khi mẻ khác đang mở cũng chọn bồn đó */
/** HUỶ NẠP BỒN (1/12): huỷ ghi nhận nạp khi dịch còn nguyên — mẻ quay về bước trước */
export const useUnfillBatch = () => useProdMutation(({ id, reason }: { id: string; reason: string }) => post<{ batch_id: string; rows: number; qty: number }>(`/wms/production/batches/${id}/unfill`, { reason }))
export function useSetStageTanks() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, stages }: { id: string; stages: { node_id: string; tank_ids: string[] }[] }) =>
      (await apiClient.post('/wms/production/batches/' + id + '/stage-tanks', { stages })).data.data as { batch_id: string; missing: string[]; warnings: StageWarning[]; next_conflicts?: NextTankConflict[] },
    onSettled: () => { for (const k of [['prod-batch'], ['prod-batches'], ['prod-tanks'], ['prod-tank-targets']]) void qc.invalidateQueries({ queryKey: k }) },
  })
}
export const useLinkDichParent = () => useProdMutation(({ id, parent_batch_id }: { id: string; parent_batch_id: string | null }) =>
  post<{ id: string; parent_batch_id: string | null; parent_code: string | null }>(`/wms/production/batches/${id}/dich-parent`, { parent_batch_id }))
/** XÁC NHẬN RÓT ở mẻ / bồn (2/12): qty = lượng đã rót; finish = Rót xong ⇒ phần còn lại ghi xả bỏ, bồn về trống */
export const useTankDraw = () => useProdMutation(({ tankId, ...b }: { tankId: string; qty: number; finish?: boolean; machine_code?: string; reason?: string }) =>
  postOnce<{ drawn: number; warnings: string[]; content: number }>(`/wms/production/tanks/${tankId}/draw`, b))
/** HUỶ LẦN CHUYỂN CUỐI vào một bồn — dịch về lại bồn trước (bắt buộc lý do) */
export const useTankTransferUndo = () => useProdMutation(({ tankId, reason, seen_at }: { tankId: string; reason: string; seen_at?: string }) =>
  post<{ from_code: string; to_code: string; qty: number; batch_codes: string }>(`/wms/production/tanks/${tankId}/transfer-undo`, { reason, ...(seen_at ? { seen_at } : {}) }))
export const useTankDiscard = () => useProdMutation(({ tankId, qty, reason }: { tankId: string; qty: number; reason: string }) => postOnce(`/wms/production/tanks/${tankId}/discard`, { qty, reason }))

export const BATCH_STATUS_VI: Record<BatchStatus, string> = { OPEN: 'Đang mở', CANCELLED: 'Đã huỷ' }
export const BATCH_QA_VI: Record<BatchQa, string> = { HOLD: 'Chờ QA', RELEASED: 'QA đạt', REJECTED: 'QA không đạt' }
export const TANK_MOVE_VI: Record<TankMoveRow['kind'], string> = { FILL: 'Nạp từ mẻ', DRAW: 'Rút đóng gói', TRANSFER_OUT: 'Chuyển đi', TRANSFER_IN: 'Chuyển đến', ADJUST: 'Điều chỉnh', DISCARD: 'Xả bỏ' }
