import { useQuery, useMutation, useQueryClient, keepPreviousData, type QueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { ASSUMED_CARTON } from '@/utils/loadPlan'
import type { HolidayOverrides } from '@/utils/vnHolidays'
import { parsePctBands, type PctBands } from '@/utils/pctDateBands'
import {
  mockInventory, mockTransactions, mockVehicles,
  mockEmployees,
  mockLocations,
} from '@/utils/mockData'
import { apiClient } from './client'
import { askIfJustDone } from './justDone'
import { supabaseClient } from '@/lib/supabase'
import { toast } from '@/components/ui/use-toast'
import { suppressTmsOrdersRealtime, isRealtimeLive } from './realtimeEvents'
import { applyDispatchDelta, applyDispatchTrip, type DispatchPlanDelta } from '@/utils/dispatchDelta'
import { useActiveInboundStore } from '@/stores/activeInboundStore'
import { useActiveVehiclesStore } from '@/stores/activeVehiclesStore'
import type { InboundOrder, PalletEntry, Department, JobTitle, EmployeeRecord, GDO, InventoryEntry, TmsVehicleType, SlotTemplate, TransportCompany, TmsVehicle, Material, DockStatus, DirectedBoard, DateRule, WorkInbox, DirectedSupervision } from '@/types'
import type { WhTypeMeta } from '@/utils/cargoCategory'
import type { EditSig } from '@/components/tms/dispatchEdit'
import { qtyEntryDecimal, unitCodeOf, type MatUnits } from '@/utils/qtyUnits'
import { fetchAllPages } from './fetchAllPages'
import { invalidateInbound } from './inboundKeys'

const delay = (ms = 600) => new Promise((r) => setTimeout(r, ms))

// ─── MASTERDATA (gọi API thật) ────────────────────────────────

// MỘT lần tải cho cả hai biến thể (28/11, đo hạn mức): `useWarehouses(true)` và `useWarehouses()` từng là hai khoá riêng ⇒ cùng
// ~150 kho (~75 KB, kèm đếm vị trí + nhân sự mỗi kho trên DB) tải hai lần mỗi phiên. Nay tải trọn một lần rồi lọc tại máy bằng đúng
// luật server từng áp cho `active=true`: is_active = true. Khoá vẫn bắt đầu bằng 'warehouses' nên mọi invalidate / realtime cũ vẫn ăn.
export function useWarehouses(onlyActive = false) {
  return useQuery({
    queryKey: ['warehouses', 'all'],
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/warehouses')
      return data.data as any[]
    },
    select: rows => (onlyActive ? rows.filter((w: { is_active?: boolean } | null) => w?.is_active === true) : rows),
  })
}

// ncc_id: chỉ dùng cho picker CẤT HÀNG — để BE chấm được luật "không trộn NCC trong 1 vị trí".
// `putaway: 1` = picker CẤT HÀNG chưa biết mã hàng (lô nhiều mã) — bắt BE vẫn chấm luật của Ô
// (cấm nhận hàng / đã đầy / nhặt lẻ / QA giữ). Có `material_id` thì tự bật, khỏi truyền.
type LocationListParams = { warehouse_id?: string; sub_code?: string; category?: string; material_id?: string; ncc_id?: string; search?: string; limit?: number; putaway?: 1 }

/** Cột view=lite của Location (LOCATION_LITE_COLS ở BE) + 2 cột tính thêm. */
export type LocationLite = {
  id: string; location_code: string; warehouse_id: string
  sub_code: string | null; sub_name: string | null
  categories: string[] | null; row: string | null; shelf: string | null
  max_pallets: number; is_active: boolean
  requires_stocktake?: boolean | null; is_pick_face?: boolean | null
  slot_no_in?: boolean | null; slot_no_out?: boolean | null
  used_slots?: number; has_same_material?: boolean
  // Khối do BE chấm theo quy tắc cất hàng của kho — FE chỉ hiển thị (xem utils/putaway.ts)
  putaway?: { blocked: string | null; reason: string | null } | null
}

/**
 * Vị trí kho — MẶC ĐỊNH bản GỌN (`view=lite`): bỏ audit + join Kho + đếm tồn tổng.
 * Đo 27/07: 1 kho 1.517 vị trí = 938KB. Trang Vị trí kho (list + form Sửa) dùng
 * `useLocationsFull()`; ô chọn vị trí dùng `search` + `limit` (tìm trên server).
 */
export function useLocationsReal(params?: LocationListParams, enabled = true) {
  return useQuery({
    queryKey: ['locations-real', 'lite', params],
    // params vắng = "chưa đủ điều kiện để hỏi" (mọi chỗ gọi viết `kho ? {...} : undefined`). Trước 17/11 vắng
    // tham số vẫn gọi API KHÔNG lọc kho ⇒ ô chọn vị trí liệt kê vị trí của MỌI kho (Chuyển vị trí ở Tồn kho
    // với pallet chưa xếp ô của kho chế biến). Lớp C118.
    enabled: enabled && params !== undefined,
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/locations', { params: { ...params, view: 'lite' } })
      return data.data as any[]
    },
  })
}

/**
 * NHÃN cho vị trí ĐANG CHỌN (khuôn `useMaterialsByIds`, chunk 300 = trần URL).
 * Ô chọn vị trí tìm-trên-server chỉ giữ 50 dòng khớp từ khoá HIỆN TẠI ⇒ value đang chọn phải
 * có đường tra riêng, không thì ô in uuid thô và user tưởng mất dữ liệu (bài học 29/07).
 */
/**
 * TẬP vị trí mang một CỜ (cần kiểm kê / kho tạm / hàng kẹt) — BE tự lọc và trả bản gọn.
 * Dùng thay cho "kéo cả kho về rồi `.filter(l => l.requires_stocktake)`": đo 15/08 kho Bàu Bàng
 * 1.517 vị trí = 1.030KB / 2,9s mỗi lần mở màn, trong khi tập mang cờ chỉ vài chục dòng.
 * Cờ là tập CON có chủ đích nên trả đủ là an toàn — đây KHÔNG phải nạp cả danh mục.
 */
export function useLocationsByFlag(
  flag: 'requires_stocktake' | 'slot_no_in' | 'slot_no_out',
  params: { warehouse_id?: string; category?: string },
  enabled = true,
) {
  const qs = flag === 'requires_stocktake' ? { flag: '1' } : { [flag]: '1' }
  return useQuery({
    queryKey: ['locations-real', 'by-flag', flag, params],
    enabled: enabled && !!params.warehouse_id,
    staleTime: 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/locations', { params: { ...params, ...qs, view: 'lite' } })
      return data.data as LocationLite[]
    },
  })
}

export function useLocationsByIds(ids: (string | null | undefined)[], enabled = true) {
  const key = [...new Set(ids.filter((x): x is string => !!x))].sort()
  return useQuery({
    queryKey: ['locations-real', 'by-ids', key],
    enabled: enabled && key.length > 0,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const out: LocationLite[] = []
      for (let i = 0; i < key.length; i += 300) {
        const { data } = await apiClient.get('/masterdata/locations', {
          params: { ids: key.slice(i, i + 300).join(','), view: 'lite' },
        })
        out.push(...(data.data as LocationLite[]))
      }
      return out
    },
  })
}

/**
 * QUÉT TEM VỊ TRÍ → tra ĐÚNG 1 vị trí theo mã (BE `GET /masterdata/locations/resolve`).
 * KHÔNG dùng `?search=` để tra tem: search là khớp-chứa trên cả tên khu nên một phát quét có thể
 * ra nhiều dòng, và lấy "dòng đầu" thì tem `..._5_T1` nhận về `..._5_T10` — pallet đi sai ô mà
 * không ai biết. BE khớp TRỌN mã, nhiều dòng thì báo mơ hồ chứ không đoán.
 * Không phải hook: người quét bắn từng phát rời rạc, cache theo mã không có ích.
 */
export async function resolveLocationByCode(params: {
  code: string; warehouse_id?: string | null; material_id?: string | null; ncc_id?: string | null; putaway?: 1
}): Promise<LocationLite> {
  const { data } = await apiClient.get('/masterdata/locations/resolve', {
    params: {
      code: params.code,
      warehouse_id: params.warehouse_id || undefined,
      material_id: params.material_id || undefined,
      ncc_id: params.ncc_id || undefined,
      putaway: params.putaway,
    },
  })
  return data.data as LocationLite
}

/**
 * "Ô này đang CHỨA GÌ" — gom theo MÃ cho MỘT vị trí (user yêu cầu 17/08).
 * Chỉ gọi khi người dùng đã CHỌN một vị trí ⇒ 1 request, không phải mỗi lần gõ phím tìm.
 */
export interface LocationContentRow {
  material_id: string; material_code: string | null; short_name: string | null
  pallets: number; qty_base: number; qa_hold: number
  date_min: string | null; date_max: string | null
  /** BE nói rõ ngày trên là HSD hay NSX — FE KHÔNG đoán theo nguyên tắc luân chuyển của kho */
  date_kind: 'HSD' | 'NSX' | null
  base_unit: string | null; entry_unit: string | null; units_per_carton: number | null
}
export interface LocationContents {
  location_code: string; max_pallets: number; pallets: number; qa_hold: number
  materials: LocationContentRow[]
}
export function useLocationContents(locationId?: string | null) {
  return useQuery({
    queryKey: ['location-contents', locationId],
    enabled: !!locationId,
    staleTime: 30_000,
    queryFn: async () => {
      const { data } = await apiClient.get(`/masterdata/locations/${locationId}/contents`)
      return data.data as LocationContents
    },
  })
}

/** Bản ĐỦ CỘT (kèm Kho + audit) — trang Vị trí kho. */
export function useLocationsFull(params?: LocationListParams, enabled = true) {
  return useQuery({
    queryKey: ['locations-real', 'full', params],
    enabled,
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/locations', { params })
      return data.data as any[]
    },
  })
}

// ─── Trang DANH MỤC Vị trí kho: phân trang SERVER ───────────────────────────────────────────────
// 1 kho có thể vài nghìn vị trí; tổng (sức chứa / đang dùng / đầy) tính bằng SQL trên toàn bộ lọc.
// flag / pick_face = BA trạng thái: undefined (không lọc) · true (có cờ) · false (chưa có cờ)
export type LocationsListParams = {
  warehouse_id?: string; category?: string; search?: string; zones?: string[]
  flag?: boolean; pick_face?: boolean; slot_no_in?: boolean; slot_no_out?: boolean; include_inactive?: boolean
}
export type LocationsSummary = { count: number; capacity: number; used: number; full: number }

// Kiểu trả `Record<keyof LocationsListParams, …>` là RÀNG BUỘC CỐ Ý: thêm field lọc mới mà quên
// ánh xạ xuống query-string = LỖI BIÊN DỊCH. (Bug 04/08: `pick_face` không có ở đây nên bị bỏ
// âm thầm — chip lọc bật, danh sách vẫn đủ 1.517 dòng, không lỗi nào để lần ra.)
// EXPORT vì mọi chỗ tự gọi GET /masterdata/locations (vd Xuất Excel) PHẢI dùng chung bản map
// này — tự dựng params bằng tay là tái diễn đúng bug trên ở một đường khác.
export function locationsQp(p: LocationsListParams): Record<keyof LocationsListParams, string | undefined> {
  const tri = (v?: boolean) => (v === undefined ? undefined : v ? '1' : '0')
  // Đọc qua destructure có chủ đích: ratchet `putaway_rule_hand_rolled` bắt mẫu `x.slot_no_in`
  // (FE tự đoán luật cất) — đây chỉ là map query-param lọc, không phải kết luận gì từ cờ.
  const { slot_no_in: noIn, slot_no_out: noOut } = p
  return {
    warehouse_id: p.warehouse_id || undefined, category: p.category || undefined,
    search: p.search || undefined,
    zones: p.zones?.length ? p.zones.join(',') : undefined,
    flag: tri(p.flag), pick_face: tri(p.pick_face), slot_no_in: tri(noIn), slot_no_out: tri(noOut),
    include_inactive: p.include_inactive ? '1' : undefined,
  }
}

export function useLocationsPaged(params: (LocationsListParams & { page: number; page_size: number }) | undefined) {
  const qp = params ? { ...locationsQp(params), page: params.page, page_size: params.page_size } : undefined
  return useQuery({
    queryKey: ['locations-paged', qp],
    enabled: !!params,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/locations', { params: qp })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return data.data as { rows: any[]; total: number }
    },
  })
}

export function useLocationsSummary(params?: LocationsListParams) {
  const qp = params ? locationsQp(params) : undefined
  return useQuery({
    queryKey: ['locations-summary', qp],
    enabled: !!params,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/locations/summary', { params: qp })
      return data.data as LocationsSummary
    },
  })
}

// ─── Pallet label prints (truy vết in tem) ───────────────────
export type PalletPrintRow = {
  id: string; batch_id: string | null; qr_code: string; material_code: string | null; category: string | null
  cycle: string | null; machine: string | null; seq: string | null; nmsx: string | null
  qty: number | null; mode: string; printed_by_name: string | null; created_at: string
  // Kho của TỪNG TEM — cần để tra cờ is_ncc_goods đúng kho khi in lại (cờ khai riêng theo kho từ
  // 21/08, mà 1 lệnh in có thể gồm tem của nhiều kho). Optional: BE cũ trong cửa sổ deploy.
  warehouse_id?: string | null
}
export function useLogPalletPrints() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { mode: 'GENERATE' | 'REPRINT'; labels: Record<string, unknown>[] }) =>
      apiClient.post('/wms/pallet-prints', body).then(r => r.data.data as { logged: number; batch_id?: string }),
    // Đủ 3 khoá như useCancelPalletPrintBatch — thiếu 2 khoá sau thì Lịch sử in (trang + ô lọc) không hiện lần in vừa xong
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['pallet-prints'] })
      qc.invalidateQueries({ queryKey: ['pallet-prints-paged'] })
      qc.invalidateQueries({ queryKey: ['pallet-print-facets'] })
      // in lại tem của lô Nhập upload từ Lịch sử in ⇒ số lần in ở lô cũng đổi
      qc.invalidateQueries({ queryKey: ['inbound-uploads'] })
      qc.invalidateQueries({ queryKey: ['inbound-upload'] })
    },
  })
}
/** Gỡ MỘT lần ghi in của chính mình (≤ 30 phút) khi hộp in bị huỷ / chưa in ra giấy — C127 */
export function useCancelPalletPrintBatch() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (batchId: string) => apiClient.delete(`/wms/pallet-prints/batch/${batchId}`).then(r => r.data.data as { removed: number }),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['pallet-prints'] })
      qc.invalidateQueries({ queryKey: ['inbound-upload'] })    // lô Nhập upload đếm số lần in từ cùng sổ này
      qc.invalidateQueries({ queryKey: ['inbound-uploads'] })
      qc.invalidateQueries({ queryKey: ['pallet-prints-paged'] })
      qc.invalidateQueries({ queryKey: ['pallet-print-facets'] })
    },
  })
}
// Lịch sử in tem — phân trang theo PHIẾU IN. Mọi bộ lọc phải đi xuống server: lọc trên tập đã
// tải = lọc trong 1 trang (ra thiếu), còn ô chọn thì chỉ liệt kê giá trị của trang đó.
export type PalletPrintsPageParams = {
  date_from?: string; date_to?: string; search?: string
  modes?: string; material_codes?: string; cycles?: string; machines?: string; printers?: string
  page?: number; page_size?: number
}
export type PalletPrintsPage = {
  rows: PalletPrintRow[]
  total: number        // số PHIẾU IN khớp bộ lọc (đơn vị trang)
  total_rows: number   // số TEM khớp bộ lọc
  new_n: number; reprint_n: number
  page: number; page_size: number
}
export type PalletPrintFacets = {
  modes: string[]; materials: string[]; cycles: string[]
  machines: { v: string; c: string | null }[]; printers: string[]
}

export function usePalletPrintsPaged(params: PalletPrintsPageParams, enabled = true) {
  return useQuery({
    queryKey: ['pallet-prints-paged', params],
    enabled,
    queryFn: async () => {
      const q: Record<string, string> = {}
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q[k] = String(v)
      const { data } = await apiClient.get('/wms/pallet-prints', { params: q })
      return data.data as PalletPrintsPage
    },
    placeholderData: keepPreviousData,
  })
}

export function usePalletPrintFacets(params: { date_from?: string; date_to?: string; search?: string }, enabled = true) {
  return useQuery({
    queryKey: ['pallet-print-facets', params],
    enabled,
    queryFn: async () => {
      const q: Record<string, string> = {}
      for (const [k, v] of Object.entries(params)) if (v) q[k] = String(v)
      const { data } = await apiClient.get('/wms/pallet-prints/facets', { params: q })
      return data.data as PalletPrintFacets
    },
  })
}

// Tra sổ in theo TẬP mã pallet thì dùng usePalletPrintsByCodes — `qr_codes` không còn đi trên URL (16/12).
export function usePalletPrints(params: { qr_code?: string; search?: string; date_from?: string; date_to?: string; categories?: string; cycles?: string; machines?: string; nmsx?: string; material_codes?: string }, enabled = true) {
  return useQuery({
    queryKey: ['pallet-prints', params],
    enabled,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/pallet-prints', { params })
      return data.data as PalletPrintRow[]
    },
  })
}
/** Trần số mã mỗi lần gọi — khớp PRINT_LOOKUP_MAX của backend (palletPrintController). */
const PRINT_LOOKUP_MAX = 1000
/**
 * Sổ in của MỘT TẬP mã pallet (In lại: cảnh báo "đã in"; Truy cứu: số lần in) — mã đi trong THÂN request
 * (POST /wms/pallet-prints/lookup). Bản cũ nhồi tới 500 mã vào query string: mã tem `;` dài ~66 ký tự ⇒ URL ~43 KB,
 * quá trần ~14–16 KB của máy chủ ⇒ request đứt, màn hình báo "chưa in" sai. Khoá bắt đầu 'pallet-prints' để
 * realtime + useLogPalletPrints làm mới được.
 */
export function usePalletPrintsByCodes(codes: string[], enabled = true) {
  return useQuery({
    queryKey: ['pallet-prints', 'by-codes', codes],
    enabled: enabled && codes.length > 0,
    queryFn: async () => {
      const out: PalletPrintRow[] = []
      for (let i = 0; i < codes.length; i += PRINT_LOOKUP_MAX) {
        const { data } = await apiClient.post('/wms/pallet-prints/lookup', { qr_codes: codes.slice(i, i + PRINT_LOOKUP_MAX) })
        out.push(...(data.data as PalletPrintRow[]))
      }
      return out
    },
  })
}

// ── Dồn / Tách pallet ──
function useInvalidateInventory() {
  const qc = useQueryClient()
  return () => {
    qc.invalidateQueries({ queryKey: ['inventory-entries'] })
    qc.invalidateQueries({ queryKey: ['inventory-facets'] })
    qc.invalidateQueries({ queryKey: ['inventory'] })
  }
}
// Mọi thao tác Dồn / Gỡ / Tách / Hoàn tác ghi PalletOperation ⇒ làm mới CẢ hai danh sách lịch sử (bản cũ ba cửa đầu quên
// 'pallet-ops-paged' — tab Lịch sử đứng im tới khi realtime về; ST-46, 15/12). Thêm danh sách mới thì thêm ở đây.
function invalidatePalletOps(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ['pallet-ops-log'] })
  qc.invalidateQueries({ queryKey: ['pallet-ops-paged'] })
}
export function useMergePallets() {
  const inv = useInvalidateInventory()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { target_pallet_code: string; child_pallet_codes: string[]; warehouse_id?: string; putaway_override_reason?: string }) =>
      apiClient.post('/wms/pallet-ops/merge', body).then(r => r.data.data),
    onSuccess: () => { inv(); invalidatePalletOps(qc) },
  })
}
export function useUngroupPallets() {
  const inv = useInvalidateInventory()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { pallet_codes: string[]; warehouse_id?: string }) =>
      apiClient.post('/wms/pallet-ops/ungroup', body).then(r => r.data.data),
    onSuccess: () => { inv(); invalidatePalletOps(qc) },
  })
}
export function useSplitPallet() {
  const inv = useInvalidateInventory()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { source_pallet_code: string; children: { qty: number }[]; warehouse_id?: string; location_id?: string; putaway_override_reason?: string }) =>
      apiClient.post('/wms/pallet-ops/split', body).then(r => r.data.data as { source: string; source_remaining: number; children: InventoryEntry[] }),
    onSuccess: () => { inv(); invalidatePalletOps(qc) },
  })
}

export type PalletOpRow = {
  id: string; type: string; source_codes: string[]; target_codes: string[]
  detail: any; operated_by_name: string | null; created_at: string
  undone_at: string | null; undone_by_name: string | null
}
export function usePalletOps(params: { search?: string; type?: string; warehouse_id?: string; date_from?: string; date_to?: string }, enabled = true) {
  return useQuery({
    queryKey: ['pallet-ops-log', params],
    enabled,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/pallet-ops', { params })
      return data.data as PalletOpRow[]
    },
  })
}
// Lịch sử dồn/tách — PHÂN TRANG SERVER. Đường không phân trang cắt âm thầm ở 5.000 thao tác
// (kho vài trăm lượt/ngày ⇒ chạm trần trong ~2 tuần). Lọc Loại kho cũng gửi xuống server:
// lọc ở client sau khi phân trang là lọc trên đúng 1 trang → số dòng và ô tổng đều sai.
export interface PalletOpsPage {
  items: PalletOpRow[]; total: number; merge_n: number; split_n: number; undone_n: number
  page: number; page_size: number
}
export function usePalletOpsPaged(
  params: { search?: string; type?: string; category?: string; warehouse_id?: string; date_from?: string; date_to?: string; page: number; page_size: number },
  enabled = true,
) {
  return useQuery({
    queryKey: ['pallet-ops-paged', params],
    enabled,
    placeholderData: prev => prev,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/pallet-ops', { params })
      return data.data as PalletOpsPage
    },
  })
}
export function useUndoPalletOp() {
  const inv = useInvalidateInventory()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.post(`/wms/pallet-ops/${id}/undo`).then(r => r.data.data),
    onSuccess: () => { inv(); invalidatePalletOps(qc) },
  })
}

export function useManufacturers() {
  return useQuery({
    queryKey: ['manufacturers'],
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/manufacturers')
      return data.data as any[]
    },
  })
}

/**
 * Danh mục mã hàng — MẶC ĐỊNH bản GỌN (`view=lite`): đủ cột cho dropdown/tra cứu/tính số lượng,
 * bỏ cột chỉ trang Danh mục dùng (dims, khối lượng, ảnh, ghi chú, old_code, audit, NSX).
 * Đo 27/07: 2.740 mã = 2.566KB (full) → xem `MaterialLite` bên dưới. Trang Danh mục Mã hàng
 * gọi `useMaterialsFull()` để có đủ cột cho form Sửa.
 * `limit` = ô gõ tìm mã (typeahead) — chỉ lấy N dòng đầu, KHÔNG kéo cả danh mục.
 */
export type MaterialLite = Pick<import('@/types').Material,
  'id' | 'material_code' | 'material_description' | 'short_name' | 'product_type' | 'category'
  | 'is_active' | 'cartons_per_pallet' | 'pallet_per_ea' | 'units_per_carton' | 'base_unit'
  | 'entry_unit' | 'shelf_life_days' | 'no_qr_tracking' | 'is_non_stock' | 'is_pallet_carrier' | 'is_semi_finished'
  | 'batch_prefix' | 'warehouse_pallet_overrides' | 'supplier_shelf_life_overrides'
  | 'dich_parent_id' | 'dich_default' | 'dich_required' | 'liters_per_kg' | 'tank_hold_hours'>

// semi_finished: 1 = chỉ mã BÁN THÀNH PHẨM (ô chọn của Sản xuất — C117) · active: true = bỏ mã ngừng dùng
// semi_kind: 'btp' = chỉ mã BTP (không lấy mã dịch) · 'dich' = chỉ mã dịch · dich_parent_id = các mã dịch con của MỘT mã BTP (30/11)
type MaterialListParams = { goods_only?: 1; search?: string; manufacturer_id?: string; category?: string; limit?: number; semi_finished?: 1; active?: true; semi_kind?: 'btp' | 'dich'; dich_parent_id?: string }

export function useMaterials(params?: MaterialListParams, enabled = true) {
  return useQuery({
    queryKey: ['materials', 'lite', params],
    enabled,
    // Danh mục mã hàng đổi ít → cache 5' để form Thêm/Sửa mở lại tức thì, không tải lại mỗi lần.
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/materials', { params: { ...params, view: 'lite' } })
      return data.data as MaterialLite[]
    },
  })
}

/**
 * Tra mã hàng theo DANH SÁCH MÃ đang có trên màn (dán Excel / gõ tay) — thay cho việc nạp cả
 * danh mục để dựng map code→mã. Chunk 300 mã/lượt đúng trần URL của PostgREST.
 */
export function useMaterialsByCodes(codes: string[], enabled = true) {
  const key = [...new Set(codes.map(c => c.trim().toUpperCase()).filter(Boolean))].sort()
  return useQuery({
    queryKey: ['materials', 'by-codes', key],
    enabled: enabled && key.length > 0,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const out: MaterialLite[] = []
      for (let i = 0; i < key.length; i += 300) {
        const { data } = await apiClient.get('/masterdata/materials', {
          params: { codes: key.slice(i, i + 300).join(','), view: 'lite' },
        })
        out.push(...(data.data as MaterialLite[]))
      }
      return out
    },
  })
}

/**
 * Tra mã hàng theo DANH SÁCH ID — dùng cho NHÃN của filter "Tên hàng" đang được chọn.
 * Vì sao cần: ô chọn mã hàng TÌM TRÊN SERVER nên `options` chỉ chứa kết quả của từ khóa hiện tại.
 * Mã đã chọn mà không khớp từ khóa (hoặc từ khóa rỗng sau khi mở lại app — filter được NHỚ theo
 * user) sẽ không có nhãn để tra → FilterBar in giá trị thô, người dùng thấy chip là một chuỗi uuid
 * và bảng trống, tưởng mất dữ liệu. Chunk 300 đúng trần URL của PostgREST.
 */
export function useMaterialsByIds(ids: string[], enabled = true) {
  const key = [...new Set(ids.filter(Boolean))].sort()
  return useQuery({
    queryKey: ['materials', 'by-ids', key],
    enabled: enabled && key.length > 0,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const out: MaterialLite[] = []
      for (let i = 0; i < key.length; i += 300) {
        const { data } = await apiClient.get('/masterdata/materials', {
          params: { ids: key.slice(i, i + 300).join(','), view: 'lite' },
        })
        out.push(...(data.data as MaterialLite[]))
      }
      return out
    },
  })
}

/**
 * Tra mã hàng theo mã, gọi TRỰC TIẾP trong handler (dán Excel): phải có kết quả TRƯỚC khi
 * điền dòng vì số lượng được quy đổi theo hệ số của mã (`qtyFromEntryBase`) — vá sau là ra số sai.
 * Dùng chung cache với `useMaterialsByCodes`.
 */
export async function fetchMaterialsByCodes(qc: QueryClient, codes: string[]): Promise<Map<string, MaterialLite>> {
  const key = [...new Set(codes.map(c => c.trim().toUpperCase()).filter(Boolean))].sort()
  if (key.length === 0) return new Map()
  const rows = await qc.fetchQuery({
    queryKey: ['materials', 'by-codes', key],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const out: MaterialLite[] = []
      for (let i = 0; i < key.length; i += 300) {
        const { data } = await apiClient.get('/masterdata/materials', {
          params: { codes: key.slice(i, i + 300).join(','), view: 'lite' },
        })
        out.push(...(data.data as MaterialLite[]))
      }
      return out
    },
  })
  return new Map(rows.map(m => [String(m.material_code).trim().toUpperCase(), m]))
}

/** Bản ĐỦ CỘT — chỉ trang Danh mục Mã hàng (list + form Sửa) cần. */
export function useMaterialsFull(params?: MaterialListParams, enabled = true) {
  return useQuery({
    queryKey: ['materials', 'full', params],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/materials', { params })
      return data.data as import('@/types').Material[]
    },
  })
}

// ─── Trang DANH MỤC Mã hàng: phân trang SERVER ──────────────────────────────────────────────────
// Trang gốc cần đủ cột nhưng chỉ 1 trang. 2 luật "Trùng tên" / "Thiếu thông tin" tính bằng SQL
// trên TOÀN bảng (không suy được từ 200 dòng đang xem) — server gắn cờ `is_dup_name` per dòng.
export type MaterialsListParams = {
  search?: string; categories?: string[]; status?: string[]; qr?: string[]; dq?: string[]
  // dims: 'has_dims' | 'no_dims' (đã khai D×R×C thùng chưa) · flags: 'non_stock' | 'pallet_carrier' | 'stack_on_top'
  // ratios: quy đổi "1 KG = ? L" của bán thành phẩm — 'none' (chưa khai) hoặc '0.9'
  dims?: string[]; flags?: string[]; ratios?: string[]
}
export type MaterialsPage = { rows: (import('@/types').Material & { is_dup_name?: boolean })[]; total: number }
export type MaterialsSummary = { total: number; active: number; inactive: number; no_qr: number; incomplete: number; dup: number; no_dims: number; ratios?: { v: string; n: number }[] }

/**
 * MỌI query key của danh mục Mã hàng — dùng ở TẤT CẢ mutation đụng Material.
 * Bẫy đã cắn 26/08 (user: "áp kích thước cho 51 mã, lưu xong không có dữ liệu"): dữ liệu ĐÃ ghi
 * xuống DB nhưng trang vẫn hiện bản cũ vì mutation chỉ `invalidateQueries(['materials'])`, trong
 * khi trang danh mục (phân trang SERVER từ 28/07) đọc `['materials-paged']` / `['materials-summary']`
 * — TanStack khớp key theo TỪNG PHẦN TỬ nên `'materials'` KHÔNG khớp `'materials-paged'`.
 * Thêm key mới cho Material → thêm vào đây (và vào TABLE_QUERY_MAP.Material cho realtime).
 */
// (`['materials','lite'|'by-codes'|'by-ids'|'full']` đã nằm dưới tiền tố ['materials'] nên khỏi liệt kê)
export const MATERIAL_QUERY_KEYS: string[][] = [
  ['materials'], ['materials-paged'], ['materials-summary'], ['materials-pallet-carriers'], ['material-pack-hints'],
]
export function invalidateMaterialQueries(qc: ReturnType<typeof useQueryClient>): void {
  for (const k of MATERIAL_QUERY_KEYS) qc.invalidateQueries({ queryKey: k })
}

function materialsCsvParams(p: MaterialsListParams) {
  const j = (a?: string[]) => (a?.length ? a.join(',') : undefined)
  return { search: p.search || undefined, categories: j(p.categories), status: j(p.status), qr: j(p.qr), dq: j(p.dq),
    dims: j(p.dims), flags: j(p.flags), ratios: j(p.ratios) }
}

/** Một trang danh mục mã hàng — màn danh sách và nút Xuất Excel gọi cùng một chỗ */
export async function fetchMaterialsPage({ page, page_size, ...p }: MaterialsListParams & { page: number; page_size: number }): Promise<MaterialsPage> {
  return (await apiClient.get('/masterdata/materials', { params: { ...materialsCsvParams(p), page, page_size } })).data.data
}
export async function fetchMaterialsByIds(ids: string[]): Promise<{ id: string; material_code: string }[]> {
  const out: { id: string; material_code: string }[] = []
  for (let i = 0; i < ids.length; i += 300) out.push(...(await apiClient.get('/masterdata/materials', { params: { view: 'lite', ids: ids.slice(i, i + 300).join(',') } })).data.data)
  return out
}

export function useMaterialsPaged(params: MaterialsListParams & { page: number; page_size: number }) {
  const qp = { ...materialsCsvParams(params), page: params.page, page_size: params.page_size }
  return useQuery({
    queryKey: ['materials-paged', qp],
    placeholderData: keepPreviousData,
    queryFn: () => fetchMaterialsPage(params),
  })
}

export function useMaterialsSummary(params: MaterialsListParams) {
  const qp = materialsCsvParams(params)
  return useQuery({
    queryKey: ['materials-summary', qp],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/materials/summary', { params: qp })
      return data.data as MaterialsSummary
    },
  })
}

export function useImportShifts() {
  return useQuery({
    queryKey: ['import-shifts'],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/import-shifts')
      return data.data as import('@/types').ImportShift[]
    },
  })
}

export function useQAStatuses() {
  return useQuery({
    queryKey: ['qa-statuses'],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/qa-statuses')
      return data.data as import('@/types').QAStatus[]
    },
  })
}

// Máy theo Kho (user 13/08 — Sổ đóng gói + In tem validate máy ở đây). Đọc hở user đăng nhập;
// ghi = wms_settings.manage_machine. Kho có máy → form phải chọn trong danh mục; chưa setup → điền tự do.
export interface WarehouseMachine { id: string; warehouse_id: string; code: string; note: string | null; is_active: boolean; created_at: string }
export function useMachines(warehouseId?: string) {
  return useQuery({
    queryKey: ['machines', warehouseId ?? ''],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/machines', { params: warehouseId ? { warehouse_id: warehouseId } : {} })
      return data.data as WarehouseMachine[]
    },
  })
}
export function useCreateMachine() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { warehouse_id: string; code: string; note?: string }) =>
      apiClient.post('/masterdata/machines', body).then(r => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['machines'] }),
  })
}
export function useUpdateMachine() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; code?: string; note?: string; is_active?: boolean }) =>
      apiClient.put(`/masterdata/machines/${id}`, body).then(r => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['machines'] }),
  })
}
export function useDeleteMachine() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/masterdata/machines/${id}`).then(r => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['machines'] }),
  })
}

// Cờ hệ thống (SystemSetting — multi-tenant silo, cờ theo khác biệt). Đọc hở user đăng nhập; ghi = wms_settings.manage_system
export interface SystemSetting { key: string; value: unknown; updated_by: string | null; updated_at: string }
export function useSystemSettings() {
  return useQuery({
    queryKey: ['system-settings'],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/settings')
      return data.data as SystemSetting[]
    },
  })
}
export function useUpdateSystemSetting() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ key, value }: { key: string; value: unknown }) =>
      apiClient.put(`/wms/settings/${key}`, { value }).then(r => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['system-settings'] }),
  })
}

// Đọc 1 THAM SỐ VẬN HÀNH dạng số (đợt 2 chống hardcode 13/08) — fallback MIRROR mặc định BE
// utils/settings.ts. Chưa tải xong / chưa cấu hình / giá trị bậy → dùng fallback (không chặn UI).
export function useSettingNumber(key: string, fallback: number): number {
  const { data } = useSystemSettings()
  const v = Number(data?.find(s => s.key === key)?.value)
  return Number.isFinite(v) && v > 0 ? v : fallback
}

// Thang màu %Date toàn app (SystemSetting `pct_date_bands`, mặc định 60/30) — dùng cặp với
// pctDateCls() ở utils/pctDateBands. Đây là NGUỒN DUY NHẤT của ngưỡng màu %Date hiển thị.
export function usePctBands(): PctBands {
  const { data } = useSystemSettings()
  return useMemo(
    () => parsePctBands(data?.find(s => s.key === 'pct_date_bands')?.value),
    [data],
  )
}

// Ngưỡng thời gian xe NẰM TRONG CỔNG (phút) — cùng nguồn với rule cảnh báo GATE_DWELL, để màn
// Giám sát vận hành tô màu khớp với ngưỡng admin đã đặt. Mặc định mirror BE THRESHOLDS = 90/180.
export function useGateDwellThresholds(): { warn: number; crit: number } {
  const { data } = useSystemSettings()
  return useMemo(() => {
    const th = data?.find(s => s.key === 'alert_thresholds')?.value as Record<string, unknown> | undefined
    const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d)
    return { warn: num(th?.GATE_WARN_MIN, 90), crit: num(th?.GATE_CRIT_MIN, 180) }
  }, [data])
}

// Lịch nghỉ lễ KHAI TAY theo năm (SystemSetting `vn_holidays`, tab Hệ thống) — truyền vào
// getHoliday(ds, overrides). Chưa khai năm nào thì năm đó vẫn tự tính bằng thuật toán âm lịch.
export function useHolidayOverrides(): HolidayOverrides {
  const { data } = useSystemSettings()
  return useMemo(() => {
    const v = data?.find(s => s.key === 'vn_holidays')?.value
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    const out: HolidayOverrides = {}
    for (const [year, list] of Object.entries(v as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue
      const m: Record<string, string> = {}
      for (const it of list) {
        const d = (it as { date?: unknown })?.date, n = (it as { name?: unknown })?.name
        if (typeof d === 'string' && typeof n === 'string') m[d] = n
      }
      out[year] = m
    }
    return out
  }, [data])
}

// Cỡ thùng GIẢ ĐỊNH cho mã chưa khai kích thước (sơ đồ xếp xe 3D) — đọc `org_profile`
// (tab Hệ thống). Mặc định mirror BE ORG_PROFILE_DEFAULT = 422×233×100mm (cỡ user đưa 12/07).
export function useAssumedCarton(): { l: number; w: number; h: number } {
  const { data } = useSystemSettings()
  return useMemo(() => {
    const c = (data?.find(s => s.key === 'org_profile')?.value as Record<string, unknown> | undefined)
      ?.assumed_carton_mm as Record<string, unknown> | undefined
    const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d)
    return { l: n(c?.l, ASSUMED_CARTON.l), w: n(c?.w, ASSUMED_CARTON.w), h: n(c?.h, ASSUMED_CARTON.h) }
  }, [data])
}

// GIỜ CÔNG CHUẨN của 1 ngày công (SystemSetting `standard_work_hours`, tab Hệ thống) — bảng công
// quy ngày công ra giờ. PHẢI cùng nguồn với BE (attendanceController), nếu không "công" hiện trên
// màn và "công" trong báo cáo sẽ lệch nhau. Mặc định 8 = mirror STANDARD_WORK_HOURS_DEFAULT.
export function useStandardWorkHours(): number {
  const { data } = useSystemSettings()
  const v = data?.find(s => s.key === 'standard_work_hours')?.value
  return typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= 24 ? v : 8
}

// Ngưỡng LỆCH CÂN (%) tô đỏ — đọc từ `alert_thresholds` (tab Cài đặt ngưỡng trang Thông báo),
// CÙNG nguồn với rule cảnh báo WEIGH_DIFF (audit 13/08: trước đó Phiếu cân + detail chuyến tô đỏ
// theo 5% CỨNG, admin đổi ngưỡng cảnh báo mà màu không theo). Mặc định mirror BE THRESHOLDS = 5.
export function useWeighWarnPct(): number {
  const { data } = useSystemSettings()
  return useMemo(() => {
    const th = data?.find(s => s.key === 'alert_thresholds')?.value as Record<string, unknown> | undefined
    const n = Number(th?.WEIGH_WARN_PCT)
    return Number.isFinite(n) && n > 0 ? n : 5
  }, [data])
}

// Ca nhập — tạo/sửa (gate wms_settings.manage_global ở BE)
export function useCreateImportShift() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { code: string; name: string; display_order?: number; start_time?: string | null }) =>
      apiClient.post('/masterdata/import-shifts', body).then(r => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['import-shifts'] }),
  })
}
export function useUpdateImportShift() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; code?: string; name?: string; display_order?: number; is_active?: boolean; start_time?: string | null }) =>
      apiClient.put(`/masterdata/import-shifts/${id}`, body).then(r => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['import-shifts'] }),
  })
}

// Tình trạng QA — tạo/sửa (gate wms_settings.manage_global ở BE)
export function useCreateQAStatus() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { code: string; name: string; display_order?: number }) =>
      apiClient.post('/masterdata/qa-statuses', body).then(r => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['qa-statuses'] }),
  })
}
export function useUpdateQAStatus() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; code?: string; name?: string; display_order?: number; is_active?: boolean }) =>
      apiClient.put(`/masterdata/qa-statuses/${id}`, body).then(r => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['qa-statuses'] }),
  })
}

// Mutations
export function useCreateWarehouse() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { code: string; name: string; address?: string; warehouse_type: string; inventory_mode?: string; shipto_codes?: string; nmsx_code?: string; parent_warehouse_id?: string | null; carton_scan_override?: boolean | null; carton_scan_categories?: string[] | null; carton_scan_require_full?: boolean; sap_plant?: string; sap_storage_locations?: string; require_weigh_on_start?: boolean; require_gate_on_start?: boolean; rotation_principle?: string; rotation_required?: boolean; scan_code_types?: string; camera_model?: string | null; date_rule_policy?: string; separate_lowering_forklift?: boolean; cross_trip_pick_radius?: number; unlinked_shipto_policy?: string; dispatch_allow_mix_channels?: boolean; dispatch_allow_mix_categories?: boolean; dispatch_underload_pct?: number | null; dispatch_max_vehicles_per_trip?: number; copy_from_warehouse_id?: string | null }) =>
      apiClient.post('/masterdata/warehouses', body).then((r) => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['warehouses'] }),
  })
}

export function useUpdateWarehouse() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; name?: string; address?: string; is_active?: boolean; warehouse_type?: string; inventory_mode?: string; shipto_codes?: string; nmsx_code?: string; parent_warehouse_id?: string | null; carton_scan_override?: boolean | null; carton_scan_categories?: string[] | null; carton_scan_require_full?: boolean; sap_plant?: string; sap_storage_locations?: string; require_weigh_on_start?: boolean; require_gate_on_start?: boolean; rotation_principle?: string; rotation_required?: boolean; scan_code_types?: string; camera_model?: string | null; date_rule_policy?: string; separate_lowering_forklift?: boolean; cross_trip_pick_radius?: number; unlinked_shipto_policy?: string; dispatch_allow_mix_channels?: boolean; dispatch_allow_mix_categories?: boolean; dispatch_underload_pct?: number | null; dispatch_max_vehicles_per_trip?: number }) =>
      apiClient.put(`/masterdata/warehouses/${id}`, body).then((r) => r.data.data as WarehouseSaved),
    // Bật/tắt "Áp %Date tự động" ghi thẳng vào dòng hàng của đơn đang mở (BE áp ngay từ 12/09) →
    // phải làm mới cả màn Quy định date và bảng việc, không đợi người dùng bấm lại.
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['warehouses'] })
      if (data?.date_rule_applied?.updated) {
        for (const k of [['date-rule-lines'], ['gdo'], ['gdos'], ['directed-board'], ['work-inbox']])
          qc.invalidateQueries({ queryKey: k })
      }
    },
  })
}

/** Kết quả áp %Date theo master mà BE trả kèm mỗi lần đổi cấu hình (kho / khách / kênh). */
export interface DateRuleApplied {
  scanned: number; applied: number; cleared: number; kept_manual: number
  updated: number; trips_replanned: number; capped: boolean; note?: string
}
export type WarehouseSaved = Record<string, unknown> & { date_rule_applied?: DateRuleApplied }

export function useDeleteWarehouse() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiClient.delete(`/masterdata/warehouses/${id}`).then((r) => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['warehouses'] }),
  })
}

// ─── Loại kho mỗi kho VẬN HÀNH + chiến thuật riêng theo loại (21/08) ────────
// Dòng tồn tại = kho có loại đó; cột chiến thuật null = kế thừa mặc định kho.
export interface WhTypeConfig {
  id?:                         string
  type_code:                   string
  /** Thứ tự RIÊNG của kho này (kéo-thả tab Loại kho); null = theo danh mục dùng chung */
  sort_order?:                 number | null
  // 3 cờ VẬN HÀNH khai riêng theo kho (21/08) — null = theo danh mục chung
  is_ncc_goods?:               boolean | null
  requires_ncc?:               boolean | null
  batch_char?:                 string | null
  rotation_principle?:         string | null
  rotation_required?:          boolean | null
  putaway_priority?:           string | null
  putaway_date_mix?:           string | null
  putaway_block_pick_face?:    boolean | null
  putaway_block_qa_hold?:      boolean | null
  putaway_block_full?:         boolean | null
  putaway_single_ncc?:         boolean | null
  putaway_enforced?:           string[] | null
  // Luật ép về CHỈ CẢNH BÁO dù kho đang bắt buộc (25/08). Không có mặt ở CẢ HAI cột = theo kho —
  // trước đó mảng `putaway_enforced` thay thế nguyên khối nên khai 1 luật là tắt hết luật còn lại.
  putaway_enforced_off?:       string[] | null
  putaway_same_mat_date_pref?: string | null
  putaway_fallback?:           string | null
  // Nhặt lẻ tự sinh 2 tầng (24/08) — null = theo mặc định kho
  loose_mode?:                 string | null
  loose_max_cartons?:          number | null
  auto_fill?:                  boolean | null   // tự ra lệnh fill (15/09) — null = theo kho
  work_mode?:                  string | null
  lower_from_level?:           number | null
  noqr_date_tracking?:         boolean | null   // hàng không tem theo NSX ở kho QR (26/11) — null = theo kho
  inbound_over_plan?:          string | null   // nhập vượt kế hoạch (26/11): ALLOW / BLOCK — null = theo kho
}

export function useWhTypeConfigs(warehouseId: string | null | undefined) {
  return useQuery<WhTypeConfig[]>({
    queryKey: ['wh-type-configs', warehouseId],
    queryFn: () => apiClient.get(`/masterdata/warehouses/${warehouseId}/type-configs`).then(r => r.data.data),
    enabled: !!warehouseId,
  })
}

// Cờ khai riêng của MỌI kho — cho màn cần tra theo kho của TỪNG DÒNG (In tem: 1 lệnh in gồm tem
// của nhiều kho). Chỉ trả dòng CÓ khai riêng nên payload theo số khai riêng, không theo số kho.
export type WhTypeFlagOverride = {
  warehouse_id: string; type_code: string
  is_ncc_goods: boolean | null; requires_ncc: boolean | null; batch_char: string | null
}
export function useWhTypeFlagOverrides() {
  return useQuery<WhTypeFlagOverride[]>({
    queryKey: ['wh-type-flag-overrides'],
    queryFn: () => apiClient.get('/masterdata/warehouses/type-flag-overrides').then(r => r.data.data),
    staleTime: 5 * 60_000,
  })
}

export function useSaveWhTypeConfigs() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, items }: { id: string; items: WhTypeConfig[] }) =>
      apiClient.put(`/masterdata/warehouses/${id}/type-configs`, { items }).then(r => r.data.data),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ['wh-type-configs', v.id] })
      qc.invalidateQueries({ queryKey: ['warehouses'] })
    },
  })
}

export function useCreateLocation() {
  const qc = useQueryClient()
  return useMutation({
    // Loại của vị trí KẾ THỪA từ Khu vực (không gửi category — BE tự lấy từ zone)
    mutationFn: (body: { warehouse_id: string; sub_code: string; sub_name?: string; row: string; shelf?: string; max_pallets?: number; max_materials?: number | null; storage_condition?: string | null }) =>
      apiClient.post('/masterdata/locations', body).then((r) => r.data.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['locations-real'] })
      qc.invalidateQueries({ queryKey: ['warehouses'] })
    },
  })
}

export function useUpdateLocation() {
  const qc = useQueryClient()
  return useMutation({
    // sub_code/row/shelf (14/09): đổi mã khi ô TRỐNG — BE gác 409 nếu còn hàng / việc treo
    mutationFn: ({ id, ...body }: { id: string; sub_code?: string; row?: string; shelf?: string; sub_name?: string; max_pallets?: number; max_materials?: number | null; is_active?: boolean; requires_stocktake?: boolean; is_pick_face?: boolean; slot_no_in?: boolean; slot_no_out?: boolean; storage_condition?: string | null }) =>
      apiClient.put(`/masterdata/locations/${id}`, body).then((r) => r.data.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['locations-real'] })
      qc.invalidateQueries({ queryKey: ['locations-paged'] })
      qc.invalidateQueries({ queryKey: ['locations-summary'] })
      qc.invalidateQueries({ queryKey: ['fill-demand'] })   // đổi cờ nhặt lẻ ⇒ đề xuất fill đổi theo
    },
  })
}

export function useDeleteLocation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiClient.delete(`/masterdata/locations/${id}`).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['locations-real'] })
      qc.invalidateQueries({ queryKey: ['warehouses'] })
    },
  })
}

// Gắn/bỏ cờ "cần kiểm kê" hàng loạt cho nhiều vị trí (vị trí quan trọng)
export function useBulkFlagLocations() {
  const qc = useQueryClient()
  return useMutation({
    // Danh sách đã phân trang → gửi CỜ bộ lọc (`by_filter`) để BE tự resolve TOÀN BỘ vị trí khớp,
    // thay vì nhồi hàng nghìn id qua mạng. Vẫn nhận `ids` cho chỗ gọi cũ.
    // 4 cờ: requires_stocktake (cần kiểm kê) · is_pick_face (vị trí nhặt lẻ — nguồn của Fill hàng)
    // · slot_no_in (không đưa hàng vào — kho tạm/ngoài đường) · slot_no_out (không lấy hàng đi).
    // Gửi cờ nào thì BE ghi cờ đó; thiếu tất cả → 400 (không ghi mù).
    mutationFn: (body: { ids?: string[]; by_filter?: boolean; filter?: Record<string, unknown>
                         requires_stocktake?: boolean; is_pick_face?: boolean
                         slot_no_in?: boolean; slot_no_out?: boolean
                         // Trần số mã của ô (26/08) — KHÔNG phải cờ: `null` = gỡ giới hạn (giá trị
                         // thật), vắng field = đừng đụng cột. Vì thế kiểu phải cho phép null.
                         max_materials?: number | null
                         // ĐK bảo quản riêng của ô (26/09): null = về theo Loại kho, vắng = đừng đụng
                         storage_condition?: string | null }) =>
      apiClient.patch('/masterdata/locations/bulk-flag', body).then((r) => r.data.data as { updated: number }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['locations-real'] })
      qc.invalidateQueries({ queryKey: ['locations-paged'] })
      qc.invalidateQueries({ queryKey: ['locations-summary'] })
      qc.invalidateQueries({ queryKey: ['fill-demand'] })   // khai vị trí nhặt lẻ ⇒ đề xuất fill đổi theo
    },
  })
}

export function useCreateMaterial() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: {
      material_code: string; material_description: string
      // null = ô để trống (16/12: form gửi null, không gửi undefined — utils/materialForm)
      custom_short_name?: string | null; category?: string | null; product_type?: string | null
      unit?: string; manufacturer_id?: string; notes?: string | null; old_code?: string | null
      weight_kg?: number | null; cartons_per_pallet?: number | null
      units_per_carton?: number | null; shelf_life_days?: number | null; no_qr_tracking?: boolean
      pallet_per_ea?: number | null
      warehouse_pallet_overrides?: import('@/types').WarehousePalletOverride[]
      supplier_shelf_life_overrides?: import('@/types').SupplierShelfLifeOverride[]
    }) => apiClient.post('/masterdata/materials', body).then((r) => r.data.data),
    onSuccess: () => invalidateMaterialQueries(qc),
  })
}

export function useUpdateMaterial() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: {
      // null = xoá ô (16/12: form gửi null cho ô để trống — undefined bị JSON bỏ nên API hiểu là "không đổi")
      id: string; material_description?: string; custom_short_name?: string | null
      category?: string | null; product_type?: string | null; unit?: string
      manufacturer_id?: string; notes?: string | null; old_code?: string | null
      weight_kg?: number | null; cartons_per_pallet?: number | null
      units_per_carton?: number | null; shelf_life_days?: number | null
      is_active?: boolean; no_qr_tracking?: boolean; pallet_per_ea?: number | null
      carton_length_mm?: number | null; carton_width_mm?: number | null; carton_height_mm?: number | null
      max_stack_layers?: number | null; loose_stack_layers?: number | null; stack_on_top?: boolean
      warehouse_pallet_overrides?: import('@/types').WarehousePalletOverride[]
      supplier_shelf_life_overrides?: import('@/types').SupplierShelfLifeOverride[]
    }) => apiClient.put(`/masterdata/materials/${id}`, body).then((r) => r.data.data),
    onSuccess: () => invalidateMaterialQueries(qc),
  })
}

export function useDeleteMaterial() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiClient.delete(`/masterdata/materials/${id}`).then((r) => r.data.data),
    onSuccess: () => invalidateMaterialQueries(qc),
  })
}

export function useCreateManufacturer() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { code: string; name?: string }) =>
      apiClient.post('/masterdata/manufacturers', body).then((r) => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['manufacturers'] }),
  })
}

// ─── WMS – Inbound Orders (API thật) ────────────────────────

// Helpers: persist query results to localStorage so data shows instantly on refresh/cold start
function lsGet<T>(key: string): T | undefined {
  try { const r = localStorage.getItem(key); return r ? (JSON.parse(r) as T) : undefined }
  catch { return undefined }
}
function lsSet(key: string, val: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(val)) } catch {}
}
export function useInboundOrders(params?: { warehouse_id?: string; status?: string; search?: string; date?: string; date_from?: string; date_to?: string; shift_id?: string; material_category?: string; gate_registration_id?: string; receipt_group?: string }) {
  return useQuery({
    queryKey: ['inbound-orders', params],
    // undefined = caller CHƯA sẵn điều kiện (quy ước cả 2 consumer) — không được fetch,
    // vì request không tham số kéo CẢ BẢNG (vượt trần 10k → 400 khi dữ liệu lớn, đo 27/07)
    enabled: params !== undefined,
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/inbound-orders', { params })
      return data.data as InboundOrder[]
    },
  })
}

// ── Nhập kho PHÂN TRANG SERVER (27/07) — user xem CẢ THÁNG+ (~500 phiếu/ngày) nên list
// không thể trả toàn bộ. BE: RPC inbound_orders_page chọn trang id dưới DB. ──
export interface InboundListPage { items: InboundOrder[]; total: number; total_pages?: number | null; page: number; limit: number }
export interface InboundSummary {
  total_orders: number; sx: number; ncc: number; tf: number; rt: number; completed: number
  total_pallets: number; total_cartons: number
  locations: { loc: string; pallets: number; cartons: number }[]
}
export interface InboundFacets { materials: { value: string; label: string }[]; cycles: string[]; machines: string[] }

export interface InboundListFilterParams {
  warehouse_id?: string; search?: string; date_from?: string; date_to?: string; material_category?: string
  material_ids?: string[]; cycles?: string[]; machines?: string[]; shift_ids?: string[]; source_types?: string[]
  importer?: string
}
// Mảng → CSV cho query string (BE parse lại); mảng rỗng = bỏ param
function inboundCsvParams(p: InboundListFilterParams) {
  return {
    warehouse_id: p.warehouse_id, search: p.search, date_from: p.date_from, date_to: p.date_to,
    material_category: p.material_category, importer: p.importer,
    material_ids: p.material_ids?.length ? p.material_ids.join(',') : undefined,
    cycles:       p.cycles?.length       ? p.cycles.join(',')       : undefined,
    machines:     p.machines?.length     ? p.machines.join(',')     : undefined,
    shift_ids:    p.shift_ids?.length    ? p.shift_ids.join(',')    : undefined,
    source_types: p.source_types?.length ? p.source_types.join(',') : undefined,
  }
}

// key + queryFn dùng chung cho hook của trang VÀ prefetch ở Shell — prefetch phải trúng ĐÚNG
// key trang mới có tác dụng (bản cũ prefetch key ['inbound-orders', {}] không tham số: kéo cả
// bảng rồi vứt đi vì không khớp key nào).
export function inboundPagedQueryOptions(params: InboundListFilterParams & { page: number; limit: number }) {
  const qp = { ...inboundCsvParams(params), page: params.page, limit: params.limit }
  return {
    queryKey: ['inbound-orders-paged', qp] as const,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/inbound-orders', { params: qp })
      return data.data as InboundListPage
    },
  }
}

// Bộ lọc trang Nhập kho → tham số API. Khai 1 CHỖ để trang và prefetch không lệch nhau.
export function inboundListParamsOf(
  f: {
    search: string; dateFrom: string; dateTo: string; warehouseId: string; materialCategory: string
    filterMaterials?: string[]; filterCycles?: string[]; filterMachines?: string[]
    filterShiftIds?: string[]; filterSourceTypes?: string[]; importerSearch?: string
  },
  userWarehouseId?: string | null,
  searchOverride?: string,
): InboundListFilterParams {
  return {
    warehouse_id:      f.warehouseId || userWarehouseId || undefined,
    search:            (searchOverride ?? f.search) || undefined,
    date_from:         f.dateFrom || undefined,
    date_to:           f.dateTo   || undefined,
    material_category: f.materialCategory || undefined,
    material_ids:      f.filterMaterials ?? [],
    cycles:            f.filterCycles    ?? [],
    machines:          f.filterMachines  ?? [],
    shift_ids:         f.filterShiftIds  ?? [],
    source_types:      f.filterSourceTypes ?? [],
    importer:          f.importerSearch || undefined,
  }
}

export function useInboundOrdersPaged(params: InboundListFilterParams & { page: number; limit: number }) {
  return useQuery({
    ...inboundPagedQueryOptions(params),
    staleTime: 0,
    refetchOnWindowFocus: true,
    placeholderData: keepPreviousData,   // lật trang giữ bảng cũ, không nháy trắng
  })
}

// Tổng SummaryBand + bảng "Vị trí hàng nhập" — SQL trên TOÀN BỘ kết quả lọc (không phải trang)
export function useInboundSummary(params: InboundListFilterParams) {
  const qp = inboundCsvParams(params)
  return useQuery({
    queryKey: ['inbound-summary', qp],
    staleTime: 0,
    refetchOnWindowFocus: true,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/inbound-orders/summary', { params: qp })
      return data.data as InboundSummary
    },
  })
}

// Option filter Material / Chu kỳ / Máy — DISTINCT dưới DB theo filter nền (kho/loại/ngày)
export function useInboundFacets(params: { warehouse_id?: string; material_category?: string; date_from?: string; date_to?: string }) {
  return useQuery({
    queryKey: ['inbound-facets', params],
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/inbound-orders/facets', { params })
      return data.data as InboundFacets
    },
  })
}

export function useInboundOrder(id?: string) {
  const qc = useQueryClient()
  return useQuery({
    queryKey: ['inbound-order', id],
    enabled: !!id,
    staleTime: 0,
    refetchOnWindowFocus: true,
    // 1) list cache (instant navigate from list), 2) localStorage (direct URL / refresh)
    placeholderData: () => {
      const caches = qc.getQueriesData<InboundOrder[]>({ queryKey: ['inbound-orders'] })
      for (const [, list] of caches) {
        const found = list?.find((o) => o.id === id)
        if (found) return found
      }
      return lsGet<InboundOrder>(`wms:io-detail:${id}`)
    },
    queryFn: async () => {
      const { data } = await apiClient.get(`/wms/inbound-orders/${id}`)
      lsSet(`wms:io-detail:${id}`, data.data)
      return data.data as InboundOrder
    },
  })
}

// Kho CHƯA bật "bắt buộc cất đúng quy tắc" thì vị trí vi phạm vẫn lưu được — nhưng phải NÓI RA,
// không thì y hệt hành vi cũ và cấu hình kho thành vô nghĩa. Đặt ở HOOK (khuôn warnKhvcReplan)
// để mọi màn gọi mutation này đều báo, khỏi phải nhớ nối ở từng trang.
function warnPutaway(data: unknown) {
  const msg = (data as { putaway_warning?: string } | null)?.putaway_warning
  if (msg) toast({ title: 'Đã lưu — nhưng vị trí này lệch quy tắc cất hàng', description: String(msg).slice(0, 300) })
}

export function useCreateInboundOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: {
      warehouse_id: string
      material_id: string
      location_id?: string
      shift_id?: string
      import_date?: string
      notes?: string
      imported_by?: string
      source_type?: string
      warehouse_type?: string
      gate_registration_id?: string
      tms_order_id?: string
      planned_cartons?: number
      ncc_id?: string
      putaway_override_reason?: string   // vị trí của phiếu bị kho chặn + người có quyền duyệt cất khác quy tắc
    }) => apiClient.post('/wms/inbound-orders', body).then((r) => r.data.data),
    onSuccess: (data) => { warnPutaway(data); invalidateInbound(qc) },
  })
}

/** NHẬP NHIỀU MÃ (26/11): một chứng từ nhiều mã nhiều NCC ⇒ mỗi mã một phiếu, chung `receipt_group`. Một request, kiểm hết rồi ghi một lô.
 *  Có `receipt_group` = thêm mã vào nhóm đang có (Sửa nhóm). Số lượng = BASE. */
export function useCreateInboundGroup() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: {
      warehouse_id: string; warehouse_type: string; import_date: string; shift_id: string
      location_id?: string | null; notes?: string | null; ncc_id?: string | null; receipt_group?: string | null
      putaway_override_reason?: string | null
      doc_no?: string | null; source_type?: 'FACTORY' | 'NCC'; gate_registration_id?: string | null   // phiếu chung (26/11)
      lines: { material_id: string; planned_cartons: number }[]
    }) => apiClient.post('/wms/inbound-orders/group', body).then((r) => r.data.data as { receipt_group: string; receipt_code: string | null; orders: InboundOrder[]; putaway_warning?: string }),
    onSuccess: (data) => { warnPutaway(data); invalidateInbound(qc); qc.invalidateQueries({ queryKey: ['inbound-receipt'] }) },
  })
}

/** Upload Excel "Nhập nhiều mã" (26/11) — CHỈ tạo nhóm mới (user chốt); đầu phiếu (kho · vị trí · ngày · ca · NCC · ghi chú) đi kèm file.
 *  preflight = kiểm trước, không ghi (chuẩn upload 2 pha). Loại kho theo từng mã. */
export function useUploadInboundGroup() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ file, preflight, head }: { file: File; preflight: boolean; head: Record<string, string | undefined> }) => {
      const { body, headers } = await excelUploadBody(file, head)
      return (await apiClient.post(`/wms/inbound-orders/group/upload${preflight ? '?preflight=1' : ''}`, body, { headers, timeout: 120000 })).data.data as
        UploadResult & Partial<UploadPreflight> & { first_order_id?: string | null; receipt_group?: string | null; receipt_code?: string | null }
    },
    onSuccess: (_d, v) => { if (!v.preflight) invalidateInbound(qc) },
  })
}

/** Một phiếu trong báo cáo thao tác cả nhóm (xem trước / kết quả) — số theo BASE của mã */
export interface InboundGroupBrief {
  id: string; import_code: string; material_code: string | null; planned: number | null; received: number; pallets: number
  base_unit: string | null; entry_unit: string | null; units_per_carton: number | null; reason?: string
}
/** Thao tác CẢ NHÓM "Nhập nhiều mã" (26/11): huỷ phiếu chưa có hàng · hoàn thành phiếu đã nhận · Sửa nhóm đổi NCC / vị trí cho phiếu chưa quét.
 *  preview = máy chủ trả danh sách sẽ làm / giữ lại, không ghi (hộp xác nhận liệt kê). */
export function useInboundGroupActs() {
  const qc = useQueryClient()
  const inv = () => { invalidateInbound(qc); qc.invalidateQueries({ queryKey: ['inbound-order'] }); qc.invalidateQueries({ queryKey: ['inbound-receipt'] }) }
  const cancel = useMutation({
    mutationFn: async ({ group, preview }: { group: string; preview: boolean }) =>
      (await apiClient.post(`/wms/inbound-orders/group/${group}/cancel${preview ? '?preview=1' : ''}`, {})).data.data as
        { will?: InboundGroupBrief[]; keep?: InboundGroupBrief[]; kept?: InboundGroupBrief[]; cancelled?: number },
    onSuccess: (_d, v) => { if (!v.preview) inv() },
  })
  const complete = useMutation({
    mutationFn: async ({ group, preview }: { group: string; preview: boolean }) =>
      (await apiClient.post(`/wms/inbound-orders/group/${group}/complete${preview ? '?preview=1' : ''}`, {})).data.data as
        { will?: InboundGroupBrief[]; short?: InboundGroupBrief[]; keep?: InboundGroupBrief[]; kept?: InboundGroupBrief[]; completed?: number; done?: number },
    onSuccess: (_d, v) => { if (!v.preview) inv() },
  })
  const patch = useMutation({
    mutationFn: async ({ group, ...body }: { group: string; location_id?: string; ncc_id?: string | null; doc_no?: string | null; putaway_override_reason?: string }) =>
      (await apiClient.patch(`/wms/inbound-orders/group/${group}`, body)).data.data as { location_updated: number; ncc_updated: number; kept: InboundGroupBrief[] },
    onSuccess: inv,
  })
  return { cancel, complete, patch }
}

// ── PHIẾU NHẬP CHUNG (26/11 — user chốt: Nhập nhiều mã + nhóm NCC là MỘT phiếu nhiều mã như chuyến Xuất kho) ──
export type InboundOverPlan = 'ALLOW' | 'BLOCK' | null
export interface InboundReceiptMat {
  id: string; material_code: string; short_name: string | null; material_description: string | null; no_qr_tracking: boolean | null
  category: string | null; base_unit: string | null; entry_unit: string | null; units_per_carton: number | null; cartons_per_pallet?: number | null
}
export interface InboundReceiptLine {
  id: string; import_code: string; status: string; source_type: string; warehouse_type: string | null
  material: InboundReceiptMat | null; location: { id: string; location_code: string } | null; ncc: { id: string; name: string } | null; notes: string | null
  planned_cartons: number | null; received: number; pallets: number; posm_entry_id: string | null
  no_qr: boolean; diff: number | null; over_plan: InboundOverPlan; tied: boolean
}
export interface InboundReceiptEntry {
  id: string; import_order_id: string; pallet_code: string; cartons_imported: number; cartons_remaining: number
  production_date: string | null; created_at: string; stack_layer: number | null; location: { location_code: string } | null; material_code: string | null
  created_by_emp: { name: string | null } | null
}
export interface InboundReceiptData {
  receipt: { id: string; receipt_code: string | null; doc_no: string | null; source_type: string; warehouse_id: string; created_at: string | null }
  head: {
    warehouse: { id: string; name: string; code: string | null; inventory_mode: string | null } | null
    import_date: string | null; shift: { id: string; name: string } | null; ncc: { id: string; name: string } | null
    location: { id: string; location_code: string } | null; license_plate: string | null; gate_registration_id: string | null
    notes: string | null; imported_by: string | null; inventory_mode: string | null
    /** phiếu sinh từ lô Nhập upload (27/12) — hàng vào không qua quét, truy ngược về file và kho xuất */
    upload_batch?: { id: string; batch_code: string; issue_no: string; file_name: string | null; source_warehouse: { id: string; name: string } | null } | null
  }
  lines: InboundReceiptLine[]
  entries: InboundReceiptEntry[]
}
export function useInboundReceipt(group: string | undefined) {
  return useQuery({
    queryKey: ['inbound-receipt', group], enabled: !!group, staleTime: 5_000,
    queryFn: async () => (await apiClient.get(`/wms/inbound-receipts/${group}`)).data.data as InboundReceiptData,
  })
}

// ── NHẬP HÀNG TRẢ VỀ (26/10) — số lượng luôn BASE ──
export interface ReturnTripHit { gdo_id: string; group_code: string | null; license_plate: string | null; delivery_date: string | null; completed_at: string | null; dos: string[]; customers: string[]; returns: string[] }
export interface ReturnMat { id: string; material_code: string; short_name: string | null; base_unit: string | null; entry_unit: string | null; units_per_carton: number | null; category: string | null; no_qr_tracking: boolean | null }
export interface ReturnTripLine { od_number: string; ship_to_code: string | null; customer: string | null; material_id: string; material: ReturnMat | null; shipped_base: number; returned_base: number; pallets: { pallet_code: string; qty_base: number; production_date: string | null }[] }
/** Tìm CHUYẾN XUẤT GỐC đã hoàn thành theo Số xe · DO · khách · biển số */
export function useReturnTrips(warehouseId: string, q: string) {
  return useQuery({
    queryKey: ['inbound-return-trips', warehouseId, q], enabled: !!warehouseId, staleTime: 30_000,
    queryFn: async () => (await apiClient.get('/wms/inbound-returns/trips', { params: { warehouse_id: warehouseId, q: q || undefined } })).data.data.items as ReturnTripHit[],
  })
}
export function useReturnTrip(gdoId: string | null) {
  return useQuery({
    queryKey: ['inbound-return-trip', gdoId], enabled: !!gdoId, staleTime: 0,
    queryFn: async () => (await apiClient.get(`/wms/inbound-returns/trips/${gdoId}`)).data.data as { trip: { id: string; group_code: string | null; license_plate: string | null; delivery_date: string | null }; lines: ReturnTripLine[] },
  })
}
export function useCreateReturn() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { warehouse_id: string; gdo_id?: string; ship_to_code?: string; ship_to_name?: string; reason_code: string; reason?: string; recall_id?: string; qa_hold: boolean; lines: { od_number?: string | null; material_id: string; qty_base: number }[] }) =>
      apiClient.post('/wms/inbound-returns', { ...body, qty_semantics: 'base' }).then(r => r.data.data as { return_id: string; return_code: string; imports: { id: string; import_code: string; material_id: string }[] }),
    onSuccess: () => {
      invalidateInbound(qc)
      for (const k of ['inbound-return-trips', 'inbound-return-trip', 'inbound-return-report', 'recall-breakdown']) qc.invalidateQueries({ queryKey: [k] })
    },
  })
}
export interface ReturnByOrder {
  id: string; return_code: string; gdo_id: string | null; group_code: string | null; license_plate: string | null; ship_to_code: string | null; ship_to_name: string | null
  reason: string | null; reason_code: string | null; reason_label: string | null; recall_id: string | null; recall: { code: string; name: string | null } | null
  qa_hold: boolean; created_by_name: string | null; created_at: string
  lines: { od_number: string | null; qty_base: number; shipped_base: number | null }[]
  scans: { source_pallet_code: string | null; qty_base: number; merged: boolean; surplus: boolean; entry_id: string | null; created_at: string }[]
  pallets: { pallet_code: string; qty_base: number; production_date: string | null; returned_base: number; surplus_base: number }[]
}

// ── Lý do trả hàng (danh mục LookupValue 'return_reason', sửa ở Cài đặt WMS) · đợt thu hồi · thống kê (26/10 tối) ──
export type ReturnReasonRow = { id: string; value: string; sort_order: number; meta?: { label?: string; requires_recall?: boolean } | null }
export const returnReasonLabel = (rows: ReturnReasonRow[] | undefined, code: string | null | undefined) =>
  code ? (rows?.find(r => r.value === code)?.meta?.label?.trim() || code) : '—'
export function useReturnReasons() {
  return useQuery({
    queryKey: ['lookup', 'return_reason'], staleTime: 10 * 60_000,
    queryFn: async () => (await apiClient.get('/wms/lookup', { params: { type: 'return_reason' } })).data.data as ReturnReasonRow[],
  })
}
export function useSaveReturnReason() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string; value: string; meta: ReturnReasonRow['meta'] }) =>
      (id ? apiClient.put(`/wms/lookup/${id}`, input) : apiClient.post('/wms/lookup', { type: 'return_reason', ...input })).then(r => r.data.data as ReturnReasonRow),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lookup', 'return_reason'] }),
  })
}
export function useDeleteReturnReason() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/wms/lookup/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lookup', 'return_reason'] }),
  })
}
export interface RecallRow { id: string; code: string; name: string | null; note: string | null; status: 'OPEN' | 'CLOSED'; created_by_name: string | null; created_at: string; closed_at: string | null }
export function useRecalls(status?: 'OPEN' | 'CLOSED') {
  return useQuery({
    queryKey: ['recalls', status ?? 'all'], staleTime: 60_000,
    queryFn: async () => (await apiClient.get('/wms/recalls', { params: { status } })).data.data.items as RecallRow[],
  })
}
export function useSaveRecall() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id?: string; code?: string; name?: string; note?: string; status?: 'OPEN' | 'CLOSED' }) =>
      (id ? apiClient.patch(`/wms/recalls/${id}`, body) : apiClient.post('/wms/recalls', body)).then(r => r.data.data as RecallRow),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['recalls'] }); qc.invalidateQueries({ queryKey: ['recall-breakdown'] }) },
  })
}
export interface RecallBreakdown {
  recall: Omit<RecallRow, 'created_by_name'>
  by_material: { material_id: string; material_code: string; short_name: string | null; base_unit: string | null; entry_unit: string | null; units_per_carton: number | null; qty_base: number; phieu: number }[]
  by_party: { party: string; phieu: number; n_mat: number }[]
  by_party_material: { party: string; material_id: string; qty_base: number }[]
}
export function useRecallBreakdown(id: string | null) {
  return useQuery({
    queryKey: ['recall-breakdown', id], enabled: !!id, staleTime: 0,
    queryFn: async () => (await apiClient.get(`/wms/recalls/${id}/breakdown`)).data.data as RecallBreakdown,
  })
}
export interface ReturnReportRow {
  kind: 'RT' | 'NPP'; id: string; code: string; day: string; warehouse_id: string | null; trip: string | null; gdo_id: string | null; party: string | null
  reason_code: string | null; note: string | null; recall_id: string | null; by_name: string | null; n_mat: number
  declared: number; received: number; surplus: number; held_pallets: number; done: boolean; any_mat: string | null; n_codes: number; first_import: string | null
}
export interface ReturnReportSummary { phieu: number; rt: number; npp: number; declared: number; received: number; surplus: number; held_pallets: number; open: number; no_reason: number }
export interface ReturnReportParams { warehouse_id?: string; date_from?: string; date_to?: string; kind?: 'RT' | 'NPP'; reason?: string; recall_id?: string; search?: string }
export function useReturnReport(p: ReturnReportParams) {
  return useQuery({
    queryKey: ['inbound-return-report', p], staleTime: 30_000, placeholderData: keepPreviousData,
    queryFn: async () => (await apiClient.get('/wms/inbound-returns/report', { params: p })).data.data as { rows: ReturnReportRow[]; total: number; summary: ReturnReportSummary | null },
  })
}
export interface NppReturnTag { gdo_id: string; group_code: string | null; is_npp: boolean; npp_name: string | null; imports: number; missing: number; reason_code: string | null; note: string | null; recall_id: string | null }
export function useNppReturn(gdoId: string | null | undefined) {
  return useQuery({
    queryKey: ['inbound-return-npp', gdoId], enabled: !!gdoId, staleTime: 30_000,
    queryFn: async () => (await apiClient.get(`/wms/inbound-returns/npp/${gdoId}`)).data.data as NppReturnTag,
  })
}
export function useTagNppReturn() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ gdoId, ...body }: { gdoId: string; reason_code: string; note?: string; recall_id?: string | null }) =>
      apiClient.patch(`/wms/inbound-returns/npp/${gdoId}`, body).then(r => r.data.data as { updated: number }),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ['inbound-return-npp', v.gdoId] })
      qc.invalidateQueries({ queryKey: ['inbound-return-report'] })
      qc.invalidateQueries({ queryKey: ['recall-breakdown'] })
    },
  })
}
export function useReturnByOrder(orderId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['inbound-return-by-order', orderId], enabled: !!orderId && enabled, staleTime: 0,
    queryFn: async () => (await apiClient.get(`/wms/inbound-returns/by-order/${orderId}`)).data.data as ReturnByOrder,
  })
}
/** Nhận HÀNG LẺ trả về theo TEM GỐC ⇒ tem con ".N" mang lô / NSX gốc */
export function useReturnLoose() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ orderId, ...body }: { orderId: string; source_pallet_code: string; qty_base: number; location_id: string; putaway_override_reason?: string; production_date?: string }) =>
      apiClient.post(`/wms/inbound-orders/${orderId}/return-loose`, { ...body, qty_semantics: 'base' }).then(r => r.data.data as { entry_id: string; pallet_code: string; surplus_base: number; warnings: string[] }),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ['inbound-order', v.orderId] })
      qc.invalidateQueries({ queryKey: ['inbound-return-by-order', v.orderId] })
      invalidateInbound(qc)
      qc.invalidateQueries({ queryKey: ['inbound-return-report'] })
    },
  })
}

export function useUpdateInboundOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; planned_pallets?: number; planned_cartons?: number | null; shift_id?: string; import_date?: string; notes?: string }) =>
      apiClient.patch(`/wms/inbound-orders/${id}`, body).then((r) => r.data.data),
    onSuccess: (_d, v) => {
      invalidateInbound(qc)
      qc.invalidateQueries({ queryKey: ['inbound-order', v.id] })
    },
  })
}

// Đổi vị trí phiếu — endpoint riêng (gate edit_pallet/force_edit_pallet, KHÔNG dùng quyền edit).
// Optimistic: cập nhật ngay cache detail (vị trí mới hiện tức thì) + dùng order PATCH trả về để
// merge cache, KHÔNG refetch getOrder chặn UI. Realtime sẽ reconcile nền. `location_code` truyền
// từ component để hiện code mới ngay; thiếu cũng không sao (chỉ chậm hiện code tới khi PATCH về).
type InboundOrderCache = {
  location_id: string | null
  location: { id: string; location_code: string } | null
  [k: string]: unknown
}
export function useSetInboundOrderLocation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, location_id }: { id: string; location_id: string; location_code?: string }) =>
      apiClient.patch(`/wms/inbound-orders/${id}/location`, { location_id }).then((r) => r.data.data),
    onMutate: async ({ id, location_id, location_code }) => {
      await qc.cancelQueries({ queryKey: ['inbound-order', id] })
      const prev = qc.getQueryData<InboundOrderCache>(['inbound-order', id])
      if (prev) {
        qc.setQueryData<InboundOrderCache>(['inbound-order', id], {
          ...prev,
          location_id,
          location: location_code ? { id: location_id, location_code } : prev.location,
        })
      }
      return { prev, id }
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(['inbound-order', ctx.id], ctx.prev)
    },
    onSuccess: (data: Partial<InboundOrderCache>, v) => {
      warnPutaway(data)
      // PATCH trả về order đầy đủ (ORDER_SELECT + count) → merge, GIỮ inventory_entries hiện có.
      qc.setQueryData<InboundOrderCache>(['inbound-order', v.id], (old) =>
        old ? { ...old, ...data } : old)
    },
    onSettled: () => {
      // Chỉ invalidate list ở nền (cho trang DS nếu đang mở). Detail đã cập nhật qua cache +
      // realtime tự reconcile → tránh refetch getOrder chặn.
      invalidateInbound(qc)
    },
  })
}

export function useCompleteInboundOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.post(`/wms/inbound-orders/${id}/complete`).then((r) => r.data.data),
    onSuccess: (_d, id) => {
      invalidateInbound(qc)
      qc.invalidateQueries({ queryKey: ['inbound-order', id] })
      tmsOrdersInvalidate(qc)
      qc.invalidateQueries({ queryKey: ['tms-orders-transfer'] })
      qc.invalidateQueries({ queryKey: ['transfer-goods'] })
    },
  })
}

export function useUncompleteInboundOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.post(`/wms/inbound-orders/${id}/uncomplete`).then((r) => r.data.data),
    onSuccess: (_d, id) => {
      invalidateInbound(qc)
      qc.invalidateQueries({ queryKey: ['inbound-order', id] })
      tmsOrdersInvalidate(qc)
      qc.invalidateQueries({ queryKey: ['tms-orders-transfer'] })
      qc.invalidateQueries({ queryKey: ['transfer-goods'] })
    },
  })
}

export function useCancelInboundOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.post(`/wms/inbound-orders/${id}/cancel`).then((r) => r.data.data),
    onSuccess: (_d, id) => {
      useActiveInboundStore.getState().unpin(id)
      invalidateInbound(qc)
      qc.invalidateQueries({ queryKey: ['inbound-order', id] })
      // Hủy phiếu hoàn tồn + gỡ dòng panel Nhận chuyển kho (cancel-cascade có thể đổi cả TmsOrder/GDO)
      qc.invalidateQueries({ queryKey: ['inventory-entries'] })
      qc.invalidateQueries({ queryKey: ['inventory-summary'] })
      qc.invalidateQueries({ queryKey: ['inbound-by-gdo'] })
      qc.invalidateQueries({ queryKey: ['transfer-goods'] })
      qc.invalidateQueries({ queryKey: ['tms-orders-transfer'] })
      qc.invalidateQueries({ queryKey: ['gdos'] })
    },
  })
}

// Quét/lưu tay/sửa/xóa pallet đụng cả LIST Nhập (cột Thực nhập/Tiến độ gộp từ InventoryEntry)
// + trang Tồn kho — invalidate cùng lượt cho chính user, không chờ realtime/refetchInterval
function invalidateAfterPalletMutation(qc: ReturnType<typeof useQueryClient>, orderId: string) {
  qc.invalidateQueries({ queryKey: ['inbound-order', orderId] })
  invalidateInbound(qc)
  qc.invalidateQueries({ queryKey: ['inventory-entries'] })
  qc.invalidateQueries({ queryKey: ['inventory-summary'] })
}

export function useScanPallet() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ orderId, ...body }: {
      orderId: string
      qr_code: string
      location_id: string
      stack_layer?: number
      cartons_override?: number
      qa_status_id?: string
      employee_id?: string
      ncc_id?: string
      shelf_life_days?: number
      // mã lý do vượt rào quy tắc cất hàng (kho bật "bắt buộc") — danh sách cố định ở utils/putaway
      putaway_override_reason?: string
      // timeout 12s: sóng yếu → fail sớm → InboundScanSheet tự xếp vào hàng đợi offline
    }) => apiClient.post(`/wms/inbound-orders/${orderId}/scan`, body, { timeout: 12000 }).then((r) => r.data.data),

    // Optimistic: add entry to table immediately, before API responds
    onMutate: async ({ orderId, qr_code, location_id }) => {
      await qc.cancelQueries({ queryKey: ['inbound-order', orderId] })
      const previous = qc.getQueryData<InboundOrder>(['inbound-order', orderId])

      // Tem V2 (`;`) không có Chu kỳ/Máy ở vị trí 3/4 — chỉ bóc cho tem V1 (`_`)
      const isV2 = qr_code.includes(';')
      const parts = isV2 ? [] : qr_code.split('_')
      const tempEntry = {
        id: `_temp_${Date.now()}`,
        pallet_code: qr_code.trim(),   // GIỮ đệm space (tem V2) — lưu đúng như quét, khớp pallet_code server
        location: previous?.location ?? { id: location_id, location_code: '…', sub_code: '' },
        material: previous?.material ?? { id: '', material_code: '', short_name: null },
        manufacturer: null,
        cycle:              parts[2] ?? null,
        machine_code:       parts[3] ?? null,
        pallet_sequence_no: null,
        qa_status_id:       null,
        qa_status:          null,
        stack_layer:        1,
        // BASE UNIT: quy cách là THÙNG → nhân units_per_carton ra base, không thì dòng tạm hiện
        // số nhỏ hơn thật đúng bằng hệ số rồi tự nhảy khi server trả (người quét thấy số giật)
        cartons_imported:   (previous?.material?.cartons_per_pallet ?? 0) * (Number(previous?.material?.units_per_carton) > 0 ? Number(previous?.material?.units_per_carton) : 1),
        production_date:    null,
        status:             'IN_STOCK',
        created_by_emp:     null,
        updated_by_emp:     null,
        import_date:        new Date().toISOString(),
        update_date:        new Date().toISOString(),
        created_at:         new Date().toISOString(),
        updated_at:         new Date().toISOString(),
      }

      qc.setQueryData<InboundOrder>(['inbound-order', orderId], (old) => {
        if (!old) return old
        return {
          ...old,
          inventory_entries: [...(old.inventory_entries ?? []), tempEntry],
          _count: { inventory_entries: old._count.inventory_entries + 1 },
        }
      })

      return { previous, orderId }
    },

    // Rollback on error
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous) qc.setQueryData(['inbound-order', ctx.orderId], ctx.previous)
    },

    // Always sync real data after settle
    onSettled: (_d, _e, v) => invalidateAfterPalletMutation(qc, v.orderId),
  })
}

export function useScanManualPallet() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ orderId, ...body }: {
      orderId: string
      pallet_code?: string
      cartons: number
      location_id?: string
      employee_id?: string
      production_date?: string   // kho QTY_DATE: NSX bắt buộc (pool tách theo date)
    }) => apiClient.post(`/wms/inbound-orders/${orderId}/scan-manual`, body).then((r) => r.data.data),

    onMutate: async ({ orderId, cartons }) => {
      await qc.cancelQueries({ queryKey: ['inbound-order', orderId] })
      const previous = qc.getQueryData<InboundOrder>(['inbound-order', orderId])
      const tempEntry = {
        id: `_temp_${Date.now()}`,
        pallet_code: `MNL-${Date.now()}`,
        location: { id: '', location_code: '—', sub_code: '' },
        material: previous?.material ?? null,
        manufacturer: null,
        cycle: null, machine_code: null, pallet_sequence_no: null,
        qa_status_id: null, qa_status: null, stack_layer: 1,
        cartons_imported: cartons, cartons_remaining: cartons,
        production_date: null, status: 'IN_STOCK',
        created_by_emp: null, updated_by_emp: null,
        import_date: new Date().toISOString(),
        update_date: new Date().toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      } as PalletEntry
      qc.setQueryData<InboundOrder>(['inbound-order', orderId], (old) => {
        if (!old) return old
        return {
          ...old,
          inventory_entries: [...(old.inventory_entries ?? []), tempEntry],
          _count: { inventory_entries: old._count.inventory_entries + 1 },
        }
      })
      return { previous, orderId }
    },
    onError: (_e, _v, ctx: any) => {
      if (ctx?.previous) qc.setQueryData(['inbound-order', ctx.orderId], ctx.previous)
    },
    onSettled: (_d, _e, v) => invalidateAfterPalletMutation(qc, v.orderId),
  })
}

export function useDeletePalletEntry() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ orderId, entryId, employeeId }: { orderId: string; entryId: string; employeeId?: string }) =>
      apiClient.delete(`/wms/inbound-orders/${orderId}/entries/${entryId}`, {
        data: { employee_id: employeeId },
      }).then((r) => r.data.data),
    onMutate: async ({ orderId, entryId }) => {
      await qc.cancelQueries({ queryKey: ['inbound-order', orderId] })
      const prev = qc.getQueryData<InboundOrder>(['inbound-order', orderId])
      qc.setQueryData<InboundOrder>(['inbound-order', orderId], (old) => {
        if (!old) return old
        return {
          ...old,
          inventory_entries: (old.inventory_entries ?? []).filter((e: PalletEntry) => e.id !== entryId),
          _count: { inventory_entries: Math.max(0, (old._count?.inventory_entries ?? 1) - 1) },
        }
      })
      return { prev, orderId }
    },
    onError: (_e, _v, ctx: any) => {
      if (ctx?.prev) qc.setQueryData(['inbound-order', ctx.orderId], ctx.prev)
    },
    onSettled: (_d, _e, v) => invalidateAfterPalletMutation(qc, v.orderId),
  })
}

export function useDeletePalletEntries() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ orderId, entryIds, employeeId }: { orderId: string; entryIds: string[]; employeeId?: string }) =>
      apiClient.delete(`/wms/inbound-orders/${orderId}/entries`, {
        data: { entry_ids: entryIds, employee_id: employeeId },
      }).then((r) => r.data.data),
    onSuccess: (_d, v) => invalidateAfterPalletMutation(qc, v.orderId),
  })
}

export function useUpdatePalletEntry() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ orderId, entryId, ...body }: {
      orderId: string
      entryId: string
      cartons_imported?: number
      stack_layer?: number
      employee_id?: string
    }) => apiClient.patch(`/wms/inbound-orders/${orderId}/entries/${entryId}`, body).then((r) => r.data.data),
    onSuccess: (_d, v) => invalidateAfterPalletMutation(qc, v.orderId),
  })
}

export function useMaterialCategories() {
  return useQuery({
    queryKey: ['material-categories'],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/materials/categories')
      return data.data as string[]
    },
  })
}

export type WarehouseTypeRow = { id: string; value: string; sort_order: number; meta?: WhTypeMeta | null }

export function useWarehouseTypes() {
  return useQuery({
    queryKey: ['lookup', 'warehouse_type'],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/lookup', { params: { type: 'warehouse_type' } })
      return data.data as WarehouseTypeRow[]
    },
  })
}

export function useAddWarehouseType() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: { value: string; meta?: WhTypeMeta }) =>
      apiClient.post('/wms/lookup', { type: 'warehouse_type', ...input }).then(r => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lookup', 'warehouse_type'] }),
  })
}

export function useUpdateWarehouseType() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, value, meta }: { id: string; value: string; meta?: WhTypeMeta }) =>
      apiClient.put(`/wms/lookup/${id}`, { value, meta }).then(r => r.data.data as WarehouseTypeRow & { renamed?: Record<string, number> }),
    // Đổi TÊN loại kho = cascade toàn DB (Material/Location/đơn hàng/quyền…) → invalidate toàn bộ cache query
    onSuccess: data => {
      if (data?.renamed) qc.invalidateQueries()
      else qc.invalidateQueries({ queryKey: ['lookup', 'warehouse_type'] })
    },
  })
}

export function useDeleteWarehouseType() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/wms/lookup/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lookup', 'warehouse_type'] }),
  })
}

// Kéo-thả sắp thứ tự loại kho (sort_order) — ids theo thứ tự mới
export function useReorderWarehouseTypes() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (ids: string[]) =>
      apiClient.put('/wms/lookup/reorder', { type: 'warehouse_type', ids }).then(r => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lookup', 'warehouse_type'] }),
  })
}

// ─── Điều kiện bảo quản (storage_condition) — danh mục dùng CHUNG cho hàng (theo Loại kho) và xe (24/09) ──
// Dùng chính cửa /wms/lookup như Loại kho: queryKey ['lookup', type] nên realtime LookupValue tự bắt.
export type StorageConditionRow = { id: string; value: string; sort_order: number; meta?: { label?: string; temp_min?: number | null; temp_max?: number | null; badge_color?: string } | null }
export type StorageConditionInput = { value: string; meta?: StorageConditionRow['meta'] }
/** Nhãn hiển thị: nhãn khai trong danh mục, thiếu thì rơi về chính mã (không bịa chữ). */
export const conditionLabel = (r: StorageConditionRow | undefined, code?: string) => r?.meta?.label?.trim() || r?.value || code || '—'

export function useStorageConditions() {
  return useQuery({
    queryKey: ['lookup', 'storage_condition'],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/lookup', { params: { type: 'storage_condition' } })
      return data.data as StorageConditionRow[]
    },
  })
}
export function useAddStorageCondition() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: StorageConditionInput) => apiClient.post('/wms/lookup', { type: 'storage_condition', ...input }).then(r => r.data.data as StorageConditionRow),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lookup', 'storage_condition'] }),
  })
}
export function useUpdateStorageCondition() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...input }: StorageConditionInput & { id: string }) => apiClient.put(`/wms/lookup/${id}`, input).then(r => r.data.data as StorageConditionRow),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lookup', 'storage_condition'] }),
  })
}
export function useDeleteStorageCondition() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/wms/lookup/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lookup', 'storage_condition'] }),
  })
}

// ─── Đơn vị tính (unit_of_measure) — danh mục Base/Entry Unit (tab Cài đặt WMS) ──
export type UnitRole = 'base' | 'entry' | 'both'
// measure (28/11): ĐƠN VỊ ĐO (kg, lít…) — số được lẻ, bao / thùng của mã dùng nó làm đơn vị gốc chỉ là quy cách GỢI Ý. Cấu hình ở đây,
// không có danh sách cố định trong code; đổi cờ ⇒ DB chuyển các mã đang dùng đơn vị đó ngay khi lưu.
export type UnitMeta = { role?: UnitRole; label?: string; measure?: boolean }
export type UnitRow = { id: string; value: string; sort_order: number; meta?: UnitMeta | null; created_at?: string; updated_at?: string; created_by?: string | null; updated_by?: string | null }
/** Kết quả CHẠY THỬ đổi cờ Đơn vị đo (material_units_reclassify, p_apply = false). */
export type UnitMeasureImpact = {
  unit: string; measure: boolean; total: number; blocked: number
  sample: { code: string; name: string | null; from: string }[]
  blockers: { code: string; name: string | null; reason: string }[]
}

export function useUnits() {
  return useQuery({
    queryKey: ['lookup', 'unit_of_measure'],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/lookup', { params: { type: 'unit_of_measure' } })
      return data.data as UnitRow[]
    },
  })
}
export function useAddUnit() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: { value: string; meta?: UnitMeta }) =>
      apiClient.post('/wms/lookup-unit', input).then(r => r.data.data as UnitRow),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lookup', 'unit_of_measure'] }),
  })
}
export function useUpdateUnit() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, value, meta }: { id: string; value: string; meta?: UnitMeta }) =>
      apiClient.put(`/wms/lookup-unit/${id}`, { value, meta }).then(r => r.data.data as UnitRow),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['lookup', 'unit_of_measure'] })
      qc.invalidateQueries({ queryKey: ['unit-measure-impact'] })
      invalidateMaterialQueries(qc)   // đổi cờ Đơn vị đo ⇒ DB vừa chuyển thùng thật ⇄ quy cách gợi ý của các mã dùng đơn vị này
    },
  })
}
/** Chạy thử đổi cờ Đơn vị đo của một đơn vị đã có — chỉ đọc, gọi khi người dùng vừa đổi ô trong form. */
export function useUnitMeasureImpact(id: string | null | undefined, measure: boolean, enabled: boolean) {
  return useQuery({
    queryKey: ['unit-measure-impact', id, measure],
    enabled: enabled && !!id,
    staleTime: 0,
    queryFn: async () => {
      const { data } = await apiClient.get(`/wms/lookup-unit/${id}/measure-impact`, { params: { measure: String(measure) } })
      return data.data as UnitMeasureImpact
    },
  })
}
export function useDeleteUnit() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/wms/lookup-unit/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lookup', 'unit_of_measure'] }),
  })
}
export function useReorderUnits() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (ids: string[]) => apiClient.put('/wms/lookup-unit/reorder', { ids }).then(r => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lookup', 'unit_of_measure'] }),
  })
}

export type WarehouseZone = { id: string; warehouse_id: string; code: string; name: string; categories: string[] | null; sort_order: number; pick_rank?: number | null; flow_type?: string | null; max_pallets?: number | null; is_active: boolean; created_at?: string; updated_at?: string; created_by?: string | null; updated_by?: string | null }

/** Không truyền kho = khu vực của mọi kho (bộ lọc Vị trí, Nhập kho). Màn cài đặt bắt chọn kho thì truyền enabled để không tải thừa. */
export function useWarehouseZones(warehouseId?: string, opts?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ['warehouse-zones', warehouseId ?? 'all'],
    enabled: opts?.enabled ?? true,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/zones', {
        params: warehouseId ? { warehouse_id: warehouseId } : undefined,
      })
      return data.data as WarehouseZone[]
    },
  })
}

export function useCreateWarehouseZone() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { warehouse_id: string; name: string; categories: string[]; code?: string; max_pallets?: number | null }) =>
      apiClient.post('/wms/zones', body).then(r => r.data.data as WarehouseZone),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['warehouse-zones'] }),
  })
}

export function useUpdateWarehouseZone() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; name?: string; categories?: string[]; is_active?: boolean; max_pallets?: number | null }) =>
      apiClient.put(`/wms/zones/${id}`, body).then(r => r.data.data as WarehouseZone),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['warehouse-zones'] }),
  })
}

export function useDeleteWarehouseZone() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/wms/zones/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['warehouse-zones'] }),
  })
}

// WMS – Inventory (API thật)
export function useInventoryEntries(params?: {
  warehouse_ids?: string[]
  categories?: string[]
  filter_locations?: string[]
  filter_material_ids?: string[]
  qa_status_ids?: string[]
  status?: string
  search?: string
  page?: number
  limit?: number
  manufacturer_id?: string
  filter_cycles?: string[]
  filter_machines?: string[]
  filter_nmsx?: string[]
  ncc_ids?: string[]
  date_pct_ranges?: string[]
  import_date_from?: string   // lọc theo NGÀY NHẬP KHO (BE đã hỗ trợ sẵn ở cả list, tổng hợp, facets)
  import_date_to?: string
}, enabled = true) {
  return useQuery({
    queryKey: ['inventory-entries', params],
    enabled,
    staleTime: 30_000,
    placeholderData: keepPreviousData, // đổi trang/lọc: giữ dữ liệu cũ, không trắng bảng (cảm giác tức thì)
    queryFn: async () => {
      const { warehouse_ids, categories, filter_locations, filter_material_ids, qa_status_ids, filter_cycles, filter_machines, filter_nmsx, ncc_ids, date_pct_ranges, ...rest } = params ?? {}
      const { data } = await apiClient.get('/wms/inventory', {
        params: {
          ...rest,
          ...(warehouse_ids?.length       ? { warehouse_ids:      warehouse_ids.join(',')       } : {}),
          ...(categories?.length          ? { categories:         categories.join(',')          } : {}),
          ...(filter_locations?.length    ? { filter_locations:   filter_locations.join(',')    } : {}),
          ...(filter_material_ids?.length ? { filter_material_ids:filter_material_ids.join(',') } : {}),
          ...(qa_status_ids?.length       ? { qa_status_ids:      qa_status_ids.join(',')       } : {}),
          ...(filter_cycles?.length       ? { filter_cycles:      filter_cycles.join(',')       } : {}),
          ...(filter_machines?.length     ? { filter_machines:    filter_machines.join(',')     } : {}),
          ...(filter_nmsx?.length         ? { filter_nmsx:        filter_nmsx.join(',')         } : {}),
          ...(ncc_ids?.length             ? { ncc_ids:            ncc_ids.join(',')             } : {}),
          ...(date_pct_ranges?.length     ? { date_pct_ranges:    date_pct_ranges.join(',')     } : {}),
        },
      })
      return data.data as { entries: InventoryEntry[]; total: number; page: number; limit: number; total_cartons_remaining: number; total_pallets_in_stock?: number; by_unit?: { unit: string; qty: number }[] }
    },
  })
}

export interface InventorySummaryGroup {
  warehouse_id: string | null
  warehouse_name: string
  material_id: string
  material_code: string | null
  short_name: string | null
  category: string | null
  production_date: string | null
  date_pct: number | null
  ncc_name: string | null
  cartons_imported: number
  cartons_remaining: number
  cartons_exported: number
  pallet_count: number
  base_unit: string | null
  entry_unit: string | null
  units_per_carton: number | null
}

// View tổng hợp tồn kho theo Kho × Mã hàng × Ngày SX. Dùng CHUNG params filter với useInventoryEntries.
export function useInventorySummary(params?: Parameters<typeof useInventoryEntries>[0], enabled = true) {
  return useQuery({
    queryKey: ['inventory-summary', params],
    enabled,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { warehouse_ids, categories, filter_locations, filter_material_ids, qa_status_ids, filter_cycles, filter_machines, filter_nmsx, ncc_ids, date_pct_ranges, ...rest } = params ?? {}
      const { data } = await apiClient.get('/wms/inventory/summary', {
        params: {
          ...rest,
          ...(warehouse_ids?.length       ? { warehouse_ids:      warehouse_ids.join(',')       } : {}),
          ...(categories?.length          ? { categories:         categories.join(',')          } : {}),
          ...(filter_locations?.length    ? { filter_locations:   filter_locations.join(',')    } : {}),
          ...(filter_material_ids?.length ? { filter_material_ids:filter_material_ids.join(',') } : {}),
          ...(qa_status_ids?.length       ? { qa_status_ids:      qa_status_ids.join(',')       } : {}),
          ...(filter_cycles?.length       ? { filter_cycles:      filter_cycles.join(',')       } : {}),
          ...(filter_machines?.length     ? { filter_machines:    filter_machines.join(',')     } : {}),
          ...(filter_nmsx?.length         ? { filter_nmsx:        filter_nmsx.join(',')         } : {}),
          ...(ncc_ids?.length             ? { ncc_ids:            ncc_ids.join(',')             } : {}),
          ...(date_pct_ranges?.length     ? { date_pct_ranges:    date_pct_ranges.join(',')     } : {}),
        },
      })
      return data.data as { groups: InventorySummaryGroup[]; total: number; total_cartons_remaining: number; page: number; limit: number; by_unit?: { unit: string; qty: number }[] }
    },
  })
}

// Xuất Excel view Tổng hợp: /summary giờ trả 1 TRANG (41.107 nhóm = 18MB, vượt trần 4,5MB),
// nên phải duyệt hết trang — nếu lấy `groups` của trang đang xem thì file Excel bị CẮT âm thầm.
const SUMMARY_EXPORT_PAGE = 1000
export async function fetchAllInventorySummary(
  params?: Parameters<typeof useInventoryEntries>[0], maxPages = 50,
): Promise<InventorySummaryGroup[]> {
  const out: InventorySummaryGroup[] = []
  for (let page = 1; page <= maxPages; page++) {
    const { warehouse_ids, categories, filter_locations, filter_material_ids, qa_status_ids, filter_cycles, filter_machines, filter_nmsx, ncc_ids, date_pct_ranges, ...rest } = params ?? {}
    const { data } = await apiClient.get('/wms/inventory/summary', {
      params: {
        ...rest, page, limit: SUMMARY_EXPORT_PAGE,
        ...(warehouse_ids?.length       ? { warehouse_ids:      warehouse_ids.join(',')       } : {}),
        ...(categories?.length          ? { categories:         categories.join(',')          } : {}),
        ...(filter_locations?.length    ? { filter_locations:   filter_locations.join(',')    } : {}),
        ...(filter_material_ids?.length ? { filter_material_ids:filter_material_ids.join(',') } : {}),
        ...(qa_status_ids?.length       ? { qa_status_ids:      qa_status_ids.join(',')       } : {}),
        ...(filter_cycles?.length       ? { filter_cycles:      filter_cycles.join(',')       } : {}),
        ...(filter_machines?.length     ? { filter_machines:    filter_machines.join(',')     } : {}),
        ...(filter_nmsx?.length         ? { filter_nmsx:        filter_nmsx.join(',')         } : {}),
        ...(ncc_ids?.length             ? { ncc_ids:            ncc_ids.join(',')             } : {}),
        ...(date_pct_ranges?.length     ? { date_pct_ranges:    date_pct_ranges.join(',')     } : {}),
      },
    })
    const d = data.data as { groups: InventorySummaryGroup[]; total: number }
    out.push(...(d.groups ?? []))
    if (out.length >= (d.total ?? 0) || (d.groups?.length ?? 0) < SUMMARY_EXPORT_PAGE) break
  }
  return out
}

// Lấy TOÀN BỘ entry khớp filter để export Excel (BE phân trang nội bộ). On-demand, không phải useQuery.
export async function fetchInventoryExport(params?: Parameters<typeof useInventoryEntries>[0]): Promise<InventoryEntry[]> {
  const { warehouse_ids, categories, filter_locations, filter_material_ids, qa_status_ids, filter_cycles, filter_machines, filter_nmsx, ncc_ids, date_pct_ranges, page, limit, ...rest } = params ?? {}
  void page; void limit
  // BE trả TỪNG LÔ 1.500 dòng + next_after (phản hồi Vercel tối đa 4,5 MB) — gọi lặp rồi ghép (C166).
  const out: InventoryEntry[] = []
  let after: string | null = null
  for (let guard = 0; guard < 1000; guard++) {
    const { data }: { data: { data?: { entries?: InventoryEntry[]; next_after?: string | null } } } =
      await apiClient.get('/wms/inventory/export', {
      params: {
        ...rest,
        ...(after ? { after_id: after } : {}),
        ...(warehouse_ids?.length       ? { warehouse_ids:      warehouse_ids.join(',')       } : {}),
        ...(categories?.length          ? { categories:         categories.join(',')          } : {}),
        ...(filter_locations?.length    ? { filter_locations:   filter_locations.join(',')    } : {}),
        ...(filter_material_ids?.length ? { filter_material_ids:filter_material_ids.join(',') } : {}),
        ...(qa_status_ids?.length       ? { qa_status_ids:      qa_status_ids.join(',')       } : {}),
        ...(filter_cycles?.length       ? { filter_cycles:      filter_cycles.join(',')       } : {}),
        ...(filter_machines?.length     ? { filter_machines:    filter_machines.join(',')     } : {}),
        ...(filter_nmsx?.length         ? { filter_nmsx:        filter_nmsx.join(',')         } : {}),
        ...(ncc_ids?.length             ? { ncc_ids:            ncc_ids.join(',')             } : {}),
        ...(date_pct_ranges?.length     ? { date_pct_ranges:    date_pct_ranges.join(',')     } : {}),
      },
    })
    out.push(...(data.data?.entries ?? []))
    after = data.data?.next_after ?? null
    if (!after) break
  }
  return out
}

export function useInventoryFacets(params?: { warehouse_ids?: string[]; categories?: string[] }, enabled = true) {
  return useQuery({
    queryKey: ['inventory-facets', params],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { warehouse_ids, categories } = params ?? {}
      const { data } = await apiClient.get('/wms/inventory/facets', {
        params: {
          ...(warehouse_ids?.length ? { warehouse_ids: warehouse_ids.join(',') } : {}),
          ...(categories?.length    ? { categories:    categories.join(',')    } : {}),
        },
      })
      // `materials` + `locations` ĐÃ BỎ khỏi facet (2.740 mã + 1.753 vị trí ≈ 420KB/lần mở trang)
      // → 2 filter đó dùng tìm-trên-server: useMaterials/useLocationsReal với `search` + `limit`.
      return data.data as {
        cycles:    string[]
        machines:  string[]
        nccs:      { id: string; name: string }[]
      }
    },
  })
}

export interface AdjustmentLog {
  id: string
  delta: number
  cartons_before: number
  cartons_after: number
  note: string | null
  actor_name: string | null
  actor_id: string | null
  adjusted_at: string
}

interface InvListCache {
  entries: InventoryEntry[]; total: number; page: number; limit: number
  total_cartons_remaining: number; by_unit?: { unit: string; qty: number }[]
}

export function useAdjustInventory() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, adjustment, employee_id, note, actor_name }: {
      id: string; adjustment: number; employee_id?: string; note?: string; actor_name?: string
    }) => {
      const { data } = await askIfJustDone(again => apiClient.patch(`/wms/inventory/${id}/adjust`, { adjustment, employee_id, note, actor_name, again }))
      return data.data as { entry: InventoryEntry }
    },
    // Optimistic: cộng ngay delta vào dòng + ô tổng của MỌI cache inventory-entries đang giữ → user thấy
    // số mới TỨC THÌ (không chờ refetch ~1.5s). Trạng thái badge để refetch nền chỉnh (delta không đủ suy ra).
    onMutate: async ({ id, adjustment }) => {
      await qc.cancelQueries({ queryKey: ['inventory-entries'] })
      const snapshots = qc.getQueriesData<InvListCache>({ queryKey: ['inventory-entries'] })
      qc.setQueriesData<InvListCache>({ queryKey: ['inventory-entries'] }, (old) => {
        if (!old?.entries) return old
        let hit: InventoryEntry | null = null
        const entries = old.entries.map(e => {
          if (e.id !== id) return e
          hit = e
          return { ...e, cartons_remaining: Number(e.cartons_remaining ?? 0) + adjustment }
        })
        if (!hit) return old
        // Dòng giữ số GỐC; ô tổng "Thùng" và tách theo đơn vị là số QUY ĐỔI (thùng nếu mã có thùng) ⇒ đổi delta qua qtyUnits
        // (ST-46, 15/12 — bản cũ cộng thẳng số gốc: chỉnh +24 hộp làm ô Thùng nhảy +24 rồi tụt về +1 khi tải lại).
        const mat = (hit as InventoryEntry).material as MatUnits | null | undefined
        const dConv = qtyEntryDecimal(adjustment, mat)
        const unit = unitCodeOf(mat)
        return {
          ...old, entries,
          total_cartons_remaining: Number(old.total_cartons_remaining ?? 0) + dConv,
          by_unit: old.by_unit?.map(u => (u.unit ?? '').toUpperCase() === unit ? { ...u, qty: Number(u.qty) + dConv } : u),
        }
      })
      return { snapshots }
    },
    onError: (_e, _v, ctx) => {
      ctx?.snapshots?.forEach(([key, data]) => qc.setQueryData(key, data))
    },
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['adjustment-log', vars.id] })
    },
    onSettled: () => {
      // Reconcile nền: lấy giá trị + trạng thái chuẩn từ server (không chặn UI đã cập nhật optimistic).
      qc.invalidateQueries({ queryKey: ['inventory-entries'] })
      qc.invalidateQueries({ queryKey: ['inventory-summary'] })
    },
  })
}

export function useAdjustmentLog(entryId: string) {
  return useQuery({
    queryKey: ['adjustment-log', entryId],
    queryFn: async () => {
      const { data } = await apiClient.get(`/wms/inventory/${entryId}/adjustment-log`)
      return data.data as AdjustmentLog[]
    },
    enabled: !!entryId,
  })
}

/** Một tác động lên pallet — hình dạng CHUNG mà `pallet_ledger` quy mọi nguồn về. */
export interface PalletLedgerEvent {
  grp: 'STOCK' | 'TASK'          // STOCK = hàng thật sự bị động vào · TASK = việc được giao/nhận/huỷ
  at: string
  kind: string                   // PACKED · RECEIVED · MOVED · COUNTED · ADJUSTED · MERGED · SPLIT · UNGROUPED · UNDONE · FILLED · PICKED · TASK_*
  actor: string | null           // tên người; null = đường ghi không mang người (upload / script / dữ liệu cũ)
  from_code: string | null
  to_code: string | null
  qty_base: number | null        // mọi nguồn theo BASE…
  qty_cartons: number | null     // …trừ sổ đóng gói ghi theo THÙNG (không quy đổi trong SQL)
  qty_hidden?: boolean           // rút vào mẻ MES mà người xem không được thấy số của phiếu mẻ đó (27/12)
  warehouse_id: string | null
  ref: string | null             // chứng từ liên quan: Số xe · mã lệnh fill · máy SX
  note: string | null
}
export interface PalletLedgerEntry {
  entry_id: string; status: string | null
  warehouse_id: string | null; warehouse_name: string | null; location_code: string | null
  material_code: string | null; material_name: string | null; category: string | null
  entry_unit: string | null; base_unit: string | null; units_per_carton: number | null
  cartons_imported: number | null; cartons_remaining: number | null
  production_date: string | null; expiry_date: string | null; batch: string | null; import_date: string | null
}
export interface PalletLedger {
  pallet_code: string
  entries: PalletLedgerEntry[]
  events: PalletLedgerEvent[]
}

/**
 * SỔ PALLET (17/09) — "tem này ai đã tác động vào, lúc nào". Hợp nhất 7 sổ sẵn có ở máy chủ
 * (nhập · chuyển ô · kiểm kê · điều chỉnh · dồn/tách · fill · xuất · nhật ký việc), KHÔNG có bảng
 * mới nào. `grp` tách "tác động lên HÀNG" với "nhật ký VIỆC" — xem `pallet_ledger` để biết vì sao.
 */
export function usePalletLedger(palletCode: string | null) {
  return useQuery({
    queryKey: ['pallet-ledger', palletCode],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/inventory/pallet-ledger', { params: { pallet_code: palletCode } })
      return data.data as PalletLedger
    },
    enabled: !!palletCode,
  })
}

export function useBulkUpdateInventoryQA() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ ids, qa_status_id, employee_id }: { ids: string[]; qa_status_id: string | null; employee_id?: string }) => {
      const { data } = await apiClient.patch('/wms/inventory/bulk-qa', { ids, qa_status_id, employee_id })
      return data.data as { updated: number }
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['inventory-entries'] }) },
  })
}

export function useBulkUpdateInventoryNcc() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ ids, ncc_id, shelf_life_days, employee_id }: { ids: string[]; ncc_id: string | null; shelf_life_days?: number | null; employee_id?: string }) => {
      const { data } = await apiClient.patch('/wms/inventory/bulk-ncc', { ids, ncc_id, shelf_life_days, employee_id })
      return data.data as { updated: number }
    },
    // NCC đổi → %Date tính lại ở cả list & tổng hợp
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['inventory-entries'] })
      qc.invalidateQueries({ queryKey: ['inventory-summary'] })
    },
  })
}

export function useBulkTransferLocation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ ids, location_id, employee_id, putaway_override_reason, count_as_stocktake }: {
      ids: string[]; location_id: string; employee_id?: string; putaway_override_reason?: string
      count_as_stocktake?: boolean   // màn Chuyển vị trí quét QR: 1 lần chuyển = 1 lượt kiểm kê
    }) => {
      const { data } = await apiClient.patch('/wms/inventory/bulk-location',
        { ids, location_id, employee_id, putaway_override_reason, count_as_stocktake })
      return data.data as { updated: number; location_code: string; putaway_warning?: string }
    },
    // Kho CHƯA bật "bắt buộc": vẫn chuyển được nhưng phải nói ra là lệch quy tắc (không im lặng)
    onSuccess: (data) => { warnPutaway(data); qc.invalidateQueries({ queryKey: ['inventory-entries'] }) },
  })
}

export function useBulkTransferMaterial() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ ids, material_id, employee_id }: { ids: string[]; material_id: string; employee_id?: string }) => {
      const { data } = await apiClient.patch('/wms/inventory/bulk-material', { ids, material_id, employee_id })
      return data.data as { updated: number; material_code: string }
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['inventory-entries'] }) },
  })
}

export function useBulkUpdateProductionDate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ ids, production_date, employee_id }: { ids: string[]; production_date: string; employee_id?: string }) => {
      const { data } = await apiClient.patch('/wms/inventory/bulk-production-date', { ids, production_date, employee_id })
      return data.data as { updated: number }
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['inventory-entries'] }) },
  })
}

export function useStocktakeEntry() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: string; employee_id?: string; new_location_id?: string; physical_count?: number }) => {
      const { data } = await apiClient.post(`/wms/inventory/${id}/stocktake`, body)
      return data.data as { ok: boolean }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['inventory-entries'] })
      qc.invalidateQueries({ queryKey: ['stocktake-entries'] })
      qc.invalidateQueries({ queryKey: ['stocktake-log'] })
    },
  })
}

export function useUnflagEntry() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const { data } = await apiClient.patch(`/wms/inventory/${id}/unflag`)
      return data.data as { ok: boolean }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['inventory-entries'] })
      qc.invalidateQueries({ queryKey: ['stocktake-entries'] })
    },
  })
}

export interface StocktakeEntryRow {
  id:                  string
  pallet_code:         string
  cartons_remaining:   number
  import_date:         string
  stocktake_flagged:   boolean
  stocktake_flag_note: string | null
  stocktake_at:        string | null
  location:            { id: string; location_code: string } | null
  material:            { material_code: string; short_name: string | null; base_unit?: string | null; entry_unit?: string | null; units_per_carton?: number | null } | null
  stocktake_by_emp:    { id: string; name: string } | null
}

export interface StocktakeEntriesResult {
  stats:   { total: number; checked: number; unchecked: number; flagged: number; matched: number }
  entries: StocktakeEntryRow[]
  total_filtered?: number   // tổng dòng khớp view đang chọn (toàn bộ, không chỉ trang này)
  page?: number
  page_size?: number
  date_from?: string
  date_to?:   string
}

export type StocktakeEntriesParams = {
  warehouse_id?: string; category?: string; location_ids?: string; requires_only?: string
  view?: string; date_from?: string; date_to?: string; page?: number; page_size?: number
}

// requires_only='1': lọc "chỉ vị trí cần check" bằng CỜ, để BE tự resolve vị trí — KHÔNG nhồi
// hàng nghìn id vào query string (kho 1.517 vị trí = URL 55KB → Vercel 414, trang trắng; đo 27/07:
// ngưỡng ~800 id / 32KB). Xem [[cap-1000-campaign]] họ lỗi "danh sách id trong URL".
export function useStocktakeEntries(params: StocktakeEntriesParams, enabled = true) {
  return useQuery({
    queryKey: ['stocktake-entries', params],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/inventory/stocktake-entries', { params: stkParams(params) })
      return data.data as StocktakeEntriesResult
    },
    enabled,
    placeholderData: keepPreviousData,   // đổi trang không trắng bảng
  })
}

function stkParams(p: StocktakeEntriesParams): Record<string, string> {
  const q: Record<string, string> = {}
  for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== '') q[k] = String(v)
  return q
}

// Xuất Excel = duyệt HẾT các trang của bộ lọc đang áp (không chỉ trang đang xem — file cụt là
// kiểu sai âm thầm: người nhận không biết thiếu). Trần 50 trang × 1000 = 50k dòng/lần xuất.
export async function fetchAllStocktakeEntries(params: StocktakeEntriesParams): Promise<StocktakeEntryRow[]> {
  return fetchAllPages(async (page, page_size) => {
    const { data } = await apiClient.get('/wms/inventory/stocktake-entries', { params: stkParams({ ...params, page, page_size }) })
    const res = data.data as StocktakeEntriesResult
    return { rows: res.entries ?? [], total: res.total_filtered ?? 0 }
  }, { pageSize: 1000 })
}

export interface StocktakeLogRow {
  id:               string
  pallet_code:      string
  location_code:    string | null
  warehouse_id:     string | null
  category:         string | null
  material_code:    string | null
  short_name:       string | null
  base_unit:        string | null
  entry_unit:       string | null
  units_per_carton: number | null
  app_qty:          number | null
  physical_qty:     number | null
  diff:             number | null
  is_flagged:       boolean
  note:             string | null
  location_changed_to: string | null
  counted_by_name:  string | null
  counted_at:       string
}

export interface StocktakeLogResult {
  rows: StocktakeLogRow[]
  total: number       // 3 ô dưới đây đếm trên TOÀN BỘ bộ lọc (BE), không phải trang đang xem
  counted?: number
  flagged?: number
  page?: number
  page_size?: number
  date_from?: string
  date_to?: string
}

export type StocktakeLogParams = {
  warehouse_id?: string; category?: string; location_ids?: string; requires_only?: string
  date_from?: string; date_to?: string; search?: string; page?: number; page_size?: number
}

export function useStocktakeLog(params: StocktakeLogParams, enabled = true) {
  return useQuery({
    queryKey: ['stocktake-log', params],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/inventory/stocktake-log', { params: stkParams(params) })
      return data.data as StocktakeLogResult
    },
    enabled,
    placeholderData: keepPreviousData,
  })
}

// Xuất Excel lịch sử kiểm = duyệt hết trang của bộ lọc (xem `fetchAllStocktakeEntries`)
export async function fetchAllStocktakeLog(params: StocktakeLogParams): Promise<StocktakeLogRow[]> {
  return fetchAllPages(async (page, page_size) => {
    const { data } = await apiClient.get('/wms/inventory/stocktake-log', { params: stkParams({ ...params, page, page_size }) })
    const res = data.data as StocktakeLogResult
    return { rows: res.rows ?? [], total: res.total ?? 0 }
  }, { pageSize: 1000 })
}

// Lịch sử CHUYỂN VỊ TRÍ (tab Lịch sử màn Chuyển vị trí, 20/08) — dòng StocktakeLog có
// location_changed_to (gồm cả lượt "kiểm kê đổi vị trí" bên trang Kiểm kê)
export interface MoveLogRow extends StocktakeLogRow {
  categories: string[] | null
  location_from_code: string | null
}
export type MoveLogParams = {
  warehouse_id?: string; category?: string; date_from?: string; date_to?: string
  search?: string; page?: number; page_size?: number
}
export function useMoveLog(params: MoveLogParams, enabled = true) {
  return useQuery({
    queryKey: ['move-log', params],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/inventory/move-log', { params })
      return data.data as { rows: MoveLogRow[]; total: number }
    },
    enabled,
    placeholderData: keepPreviousData,
  })
}

// WMS (mock — legacy, không dùng nữa)
export function useInventory() {
  return useQuery({
    queryKey: ['inventory'],
    queryFn: async () => { await delay(); return mockInventory },
  })
}

export function useTransactions(limit?: number) {
  return useQuery({
    queryKey: ['transactions', limit],
    queryFn: async () => {
      await delay()
      return limit ? mockTransactions.slice(0, limit) : mockTransactions
    },
  })
}

// ─── Dashboard tổng quan (data thật) ─────────────────────────
export type DashboardStats = {
  // Số liệu tính lúc nào (RPC dashboard_all_cached, 20261011g) — cache 30 phút nên trang chủ phải nói tuổi số liệu
  computed_at?: string
  inventory: Array<{
    warehouse_id: string; warehouse_name: string; inventory_mode: string | null
    category: string; pallets: number; cartons: number; materials: number
  }>
  // Tồn tách theo ĐVT hiển thị (RPC 20260730) — qty đã quy đổi per-mã; thiếu khi BE chạy fallback JS
  by_unit?: Array<{ unit: string; pallets: number; qty: number; materials: number }>
  today: {
    inbound_orders: number; inbound_cartons: number
    outbound_gdos: number; outbound_planned: number; outbound_scanned: number
  }
  zones?: Array<{
    zone_id: string; warehouse_id: string; warehouse_name: string
    code: string; name: string; category: string | null
    capacity: number; used: number
  }>
  source?: 'rpc' | 'fallback'
}
export function useDashboardStats(warehouseId?: string) {
  return useQuery<DashboardStats>({
    queryKey: ['dashboard', warehouseId || 'all'],
    staleTime: 60_000,
    queryFn: () => apiClient.get('/wms/dashboard', {
      params: warehouseId ? { warehouse_id: warehouseId } : undefined,
    }).then(r => r.data.data),
  })
}

// ─── Năng suất kho theo khoảng ngày (tab "Năng suất" của Dashboard, 27/08) ───────────────────
// Tấn = CHỨNG TỪ cả 2 chiều nhập+xuất; công = module Chấm công. Số thô do BE trả — mọi TỶ SỐ
// (tấn/công, tỷ lệ tăng ca…) tính ở `productivity.ts` để công thức nằm MỘT chỗ.
export type ProductivityRow = {
  warehouse_id: string; warehouse_name: string
  tons_in: number; tons_out: number; tons: number
  pallets_in: number; trips: number
  work_days: number; work_hours: number; ot_hours: number; early_hours: number
  leave_days: number; headcount: number; lines_no_weight: number
  // TIỀN — chỉ có khi người gọi có quyền `warehouse_cost.view` (BE cắt khỏi payload nếu không)
  cost?: number; cost_own?: number; cost_labor?: number
}
export type ProductivityData = {
  from: string; to: string; std_hours: number; categories_filtered: boolean
  rows: ProductivityRow[]
  by_month: Array<{ month: string; tons_in: number; tons_out: number; tons: number
    trips: number; work_days: number; work_hours: number; ot_hours: number }>
  totals: Omit<ProductivityRow, 'warehouse_id' | 'warehouse_name'> & {
    warehouses_no_labor: number; warehouses_no_cost?: number
    // Tháng CÓ HÀNG mà chưa khai chi phí — kỳ nhiều tháng mà chỉ 1 tháng có chi phí thì
    // "chi phí/tấn" đọc ra rẻ giả tạo, phải nói ra (migration 20260827e)
    months_total?: number; months_no_cost?: number
  }
  cost_prorated?: boolean    // khoảng ngày LẺ → chi phí là số PHÂN BỔ theo ngày, phải nói rõ
  cost_shared?: number       // chi phí CHUNG (chưa gán kho) đã gộp vào tổng
  cost_hidden?: boolean      // thiếu quyền xem tiền → mọi khoá tiền đã bị cắt
  cached?: boolean
}
export function useProductivity(
  params: { warehouseId?: string; from: string; to: string },
  enabled: boolean,
) {
  return useQuery<ProductivityData>({
    queryKey: ['dashboard-productivity', params.warehouseId || 'all', params.from, params.to],
    // `enabled`: CHỈ gọi khi người dùng đang xem tab Năng suất — các tab khác của trang chủ
    // vẫn dùng chung một lời gọi đã cache, không ai phải trả giá cho tab mình không mở.
    enabled: enabled && !!params.from && !!params.to,
    staleTime: 60_000,
    queryFn: () => apiClient.get('/wms/dashboard/productivity', {
      params: {
        ...(params.warehouseId ? { warehouse_id: params.warehouseId } : {}),
        date_from: params.from, date_to: params.to,
      },
    }).then(r => r.data.data),
  })
}

// ─── Chi phí kho (27/08) — SỔ KÊ KHAI: 1 dòng = Kho · Kỳ tháng · Khoản mục · Số tiền ─────────
export type CostItem = { code: string; label: string; is_labor: boolean; group: string | null; sort_order: number }
export type CostLine = {
  id: string
  warehouse_id: string | null; warehouse_name: string
  period: string
  cost_item: string; item_label: string; is_labor: boolean
  amount: number; note: string | null
  updated_at: string | null; updated_by: string | null
  locked: boolean
}
export type CostBook = {
  period: string; period_from: string; period_to: string
  can_edit_shared: boolean
  items: CostItem[]
  rows: CostLine[]
  total: number; page: number; pageSize: number
  totals: { amount: number; labor: number; warehouses: number; lines: number; vouchers: number }
  locks: Array<{ warehouse_id: string | null; period: string; locked_at: string; locked_by: string | null }>
}

export function useCostBook(params: {
  periodFrom: string; periodTo: string
  warehouseId?: string; items?: string[]; search?: string; page: number; pageSize: number
}) {
  return useQuery<CostBook>({
    queryKey: ['warehouse-costs', 'lines', params],
    enabled: !!params.periodFrom,
    queryFn: () => apiClient.get('/wms/warehouse-costs', {
      params: {
        period_from: params.periodFrom, period_to: params.periodTo || params.periodFrom,
        ...(params.warehouseId ? { warehouse_id: params.warehouseId } : {}),
        ...(params.items?.length ? { items: params.items.join(',') } : {}),
        ...(params.search ? { search: params.search } : {}),
        page: params.page, pageSize: params.pageSize,
      },
    }).then(r => r.data.data),
  })
}

// ── CHẤT LƯỢNG PHỤC VỤ (28/08) — giao đủ / đúng hạn / sao, theo khoảng ngày ───────────────────
export type ServiceLevel = {
  summary: {
    trips: number; lines: number; lines_short: number
    demand: number; shipped: number
    fill_rate: number | null; on_time_pct: number | null; in_full_pct: number | null; otif_pct: number | null
    avg_stars: number | null; rated_trips: number; ratable_trips: number
  }
  by_warehouse: Array<{
    warehouse_id: string | null; warehouse_name: string; trips: number
    on_time_pct: number | null; in_full_pct: number | null
    demand: number; shipped: number; fill_rate: number | null
  }>
  top_short: Array<{ material_code: string | null; lines: number; missing: number; demand: number }>
}
export function useServiceLevel(p: { from: string; to: string; warehouseId?: string }) {
  return useQuery<ServiceLevel>({
    queryKey: ['service-level', p],
    enabled: !!p.from && !!p.to,
    queryFn: () => apiClient.get('/wms/service-level', {
      params: { from: p.from, to: p.to, ...(p.warehouseId ? { warehouse_id: p.warehouseId } : {}) },
    }).then(r => r.data.data),
  })
}

// ─── Tab KPI của Dashboard (08/09) — 24 KPI đo được từ "Warehouse KPI Master List" ───────────────
// Định nghĩa KPI (tên, đơn vị, chiều tốt, công thức, ghi chú đo một phần) do BE trả trong `defs` —
// FE KHÔNG có bản chép; đèn G/Y/R cũng do BE tính theo mục tiêu đã cấu hình.
export type KpiDir = 'up' | 'down' | 'band'
export type KpiDefPublic = {
  id: string; no: number; name: string; short: string; group: string; unit: string; dir: KpiDir
  kind: 'pct' | 'ratio' | 'doh' | 'turnover'; decimals: number; defaults: number[] | null
  formula: string; note: string | null; snapshot: boolean; cost: boolean
  empty_hint: string      // thiếu dữ liệu thì cần cài đặt / thao tác gì để có
  meaning: string         // ý nghĩa KPI — hiện trong nút ⓘ trên thẻ cùng cách tính
}
export type KpiValue = {
  id: string; value: number | null; num: number | null; den: number | null
  rag: 'G' | 'Y' | 'R' | null; t: number[] | null; t_source: 'default' | 'global' | 'warehouse'; sub: string | null
  prev: number | null; delta: number | null
}
export type KpiData = {
  from: string; to: string; days: number
  compare: { mode: 'prev' | 'yoy'; from: string; to: string; days: number } | null
  pct_low: number; slow_days: number; dead_days: number
  groups: Array<{ key: string; label: string }>
  defs: KpiDefPublic[]
  unavailable: Array<{ no: number; name: string; group: string; need: string }>
  target_scope: string | null
  kpis: KpiValue[]
  by_warehouse: Array<{ warehouse_id: string; warehouse_name: string; kpis: KpiValue[] }>
  notes: { lines_no_weight: number; loc_uncapped: number; warehouses_no_labor: number; categories_filtered: boolean
    cost_shared: number; cost_hidden: boolean; cached: boolean }
}
export function useWarehouseKpi(p: { warehouseId?: string; from: string; to: string; compare: string }, enabled: boolean) {
  return useQuery<KpiData>({
    queryKey: ['warehouse-kpi', p.warehouseId || 'all', p.from, p.to, p.compare || 'none'],
    enabled: enabled && !!p.from && !!p.to,     // chỉ gọi khi đang xem tab KPI
    staleTime: 60_000,
    queryFn: () => apiClient.get('/wms/kpi', {
      params: { ...(p.warehouseId ? { warehouse_id: p.warehouseId } : {}), date_from: p.from, date_to: p.to,
        ...(p.compare ? { compare: p.compare } : {}) },
    }).then(r => r.data.data),
  })
}
// Chuỗi theo chu kỳ ngày/tuần/tháng/năm cho biểu đồ đường thực tế ↔ mục tiêu (chỉ KPI theo kỳ)
export type KpiGrain = 'day' | 'week' | 'month' | 'year'
export type KpiBucket = { key: string; from: string; to: string; days: number; values: Record<string, number | null> }
export type KpiSeries = {
  grain: KpiGrain; from: string; to: string; defs: KpiDefPublic[]; targets: Record<string, number[] | null>
  buckets: KpiBucket[]
  compare: { mode: 'prev' | 'yoy'; from: string; to: string; buckets: KpiBucket[] } | null
}
export function useWarehouseKpiSeries(p: { warehouseId?: string; grain: KpiGrain; from: string; to: string; compare: string }, enabled: boolean) {
  return useQuery<KpiSeries>({
    queryKey: ['warehouse-kpi-series', p.warehouseId || 'all', p.grain, p.from, p.to, p.compare || 'none'],
    enabled: enabled && !!p.from && !!p.to,
    staleTime: 5 * 60_000,
    // Kỳ đổi thì giữ khung cũ mờ đi (không skeleton, không nhảy layout) — luật dataviz "refetch keeps the frame"
    placeholderData: prev => prev,
    // BE nhận ≤ 60 kỳ / 1 request (timeout 60s của Vercel). Khoảng dài (2 năm theo tuần = 105 kỳ) → tách
    // thành các đoạn ≤ 30 kỳ trùng ranh giới kỳ, gọi 2 đoạn song song rồi GHÉP — người dùng thấy một chuỗi liền.
    queryFn: async () => {
      const { chunkRanges } = await import('@/utils/kpiPeriods')
      const segs = chunkRanges(p.grain, p.from, p.to, 30)
      const fetchSeg = (s: { from: string; to: string }) => apiClient.get('/wms/kpi/series', {
        params: { ...(p.warehouseId ? { warehouse_id: p.warehouseId } : {}), grain: p.grain, date_from: s.from, date_to: s.to,
          ...(p.compare ? { compare: p.compare } : {}) },
      }).then(r => r.data.data as KpiSeries)
      const parts: KpiSeries[] = []
      for (let i = 0; i < segs.length; i += 2) parts.push(...await Promise.all(segs.slice(i, i + 2).map(fetchSeg)))
      const head = parts[0]
      return {
        ...head, from: p.from, to: p.to,
        buckets: parts.flatMap(x => x.buckets),
        compare: head.compare ? { ...head.compare, buckets: parts.flatMap(x => x.compare?.buckets ?? []) } : null,
      }
    },
  })
}
export type KpiTargetMap = Record<string, number[] | null>
export type KpiTargets = {
  default: KpiTargetMap; by_warehouse: Record<string, KpiTargetMap>; params: { slow_days: number; dead_days: number }
  defs: KpiDefPublic[]; groups: Array<{ key: string; label: string }>
}
export function useKpiTargets(enabled: boolean) {
  return useQuery<KpiTargets>({
    queryKey: ['kpi-targets'], enabled, staleTime: 60_000,
    queryFn: () => apiClient.get('/wms/kpi/targets').then(r => r.data.data),
  })
}
export function useSaveKpiTargets() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { warehouse_id: string | null; targets: KpiTargetMap; params?: { slow_days: number; dead_days: number } }) =>
      apiClient.put('/wms/kpi/targets', body).then(r => r.data.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['kpi-targets'] })
      qc.invalidateQueries({ queryKey: ['warehouse-kpi'] })
      qc.invalidateQueries({ queryKey: ['warehouse-kpi-series'] })
    },
  })
}

// ── DIỄN GIẢI KPI (nút ⓘ) — sửa được trong app, lưu ở cờ `kpi_meanings` (09/09) ───────────────
export type KpiMeaningRow = {
  id: string; no: number; name: string; group: string; unit: string; formula: string
  meaning: string; meaning_default: string; custom: boolean
}
export type KpiMeanings = {
  meanings: Record<string, string>; defs: KpiMeaningRow[]; groups: Array<{ key: string; label: string }>
}
export function useKpiMeanings(enabled: boolean) {
  return useQuery<KpiMeanings>({
    queryKey: ['kpi-meanings'], enabled, staleTime: 60_000,
    queryFn: () => apiClient.get('/wms/kpi/meanings').then(r => r.data.data),
  })
}
export function useSaveKpiMeanings() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (meanings: Record<string, string>) => apiClient.put('/wms/kpi/meanings', { meanings }).then(r => r.data.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['kpi-meanings'] })
      qc.invalidateQueries({ queryKey: ['warehouse-kpi'] })       // defs mang câu diễn giải → thẻ đọc lại
      qc.invalidateQueries({ queryKey: ['warehouse-kpi-series'] })
      qc.invalidateQueries({ queryKey: ['kpi-targets'] })
    },
  })
}

// ── ĐÁNH GIÁ SAO CHUYẾN GIAO (28/08) — kho nhận chấm lúc xác nhận đơn ─────────────────────────
export type ReceiptRatingMode = 'off' | 'optional' | 'required'
export type ReceiptRating = {
  stars: number; reason_code: string | null; note: string | null
  rated_by_name: string | null; rated_at: string
}
export function useReceiptRating(orderId: string | null | undefined) {
  return useQuery<{ mode: ReceiptRatingMode; ratable: boolean; can_rate: boolean; rating: ReceiptRating | null }>({
    queryKey: ['receipt-rating', orderId],
    enabled: !!orderId,
    queryFn: () => apiClient.get(`/tms/orders/${orderId}/receipt-rating`).then(r => r.data.data),
  })
}
export function useRateReceipt() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (p: { orderId: string; stars: number; reason_code?: string | null; note?: string | null }) =>
      apiClient.post(`/tms/orders/${p.orderId}/receipt-rating`,
        { stars: p.stars, reason_code: p.reason_code ?? null, note: p.note ?? null }).then(r => r.data.data),
    onSettled: (_d, _e, p) => {
      qc.invalidateQueries({ queryKey: ['receipt-rating', p.orderId] })
      qc.invalidateQueries({ queryKey: ['tms-orders-transfer'] })
    },
  })
}

// ── TRUY XUẤT LÔ (28/08) — 1 lời gọi trả cả "đã giao đi đâu" lẫn "còn trong kho" ───────────────
export type TraceKind = 'pallet' | 'material' | 'batch' | 'prod' | 'npp' | 'trip' | 'plate'
/** Đơn vị của mã trên dòng (17/12). Hồ sơ lưu trước đó không có `base_unit` ⇒ màn in số trơn. */
export type TraceRowUnits = { base_unit?: string | null; entry_unit?: string | null; units_per_carton?: number | null }
export type TraceUnitTotal = { unit: string; qty: number }
export type TraceShipment = TraceRowUnits & {
  pallet_code: string; cartons_scanned: number; scanned_at: string | null; pct_date: number | null
  /** 26/10: phần đã NHẬN TRẢ VỀ của (tem, chuyến) — gán ở dòng đầu của cặp đó */
  returned?: number
  production_date: string | null; expiry_date: string | null; batch: string | null
  material_code: string | null; short_name: string | null
  group_code: string; delivery_date: string | null; license_plate: string | null; trip_status: string
  delivery_code: string | null; distributor_name: string | null; warehouse_name: string | null
}
export type TraceStock = TraceRowUnits & {
  pallet_code: string; cartons_remaining: number; status: string
  production_date: string | null; expiry_date: string | null; batch: string | null; import_date: string | null
  material_code: string | null; short_name: string | null
  warehouse_name: string | null; location_code: string | null
}
export type TraceResult = {
  codes: number
  shipments: TraceShipment[]
  stock: TraceStock[]
  summary: {
    pallets: number; shipments: number; stock_rows: number; customers: number; trips: number
    qty_shipped: number; qty_on_hand: number; truncated: boolean
    qty_returned?: number   // 26/10: nhận trả về (đã giao khách thật = qty_shipped − qty_returned)
    /** 17/12: cùng ba tổng trên nhưng cộng theo TỪNG đơn vị chính — màn in cái này; hồ sơ cũ không có */
    shipped_by_unit?: TraceUnitTotal[]; returned_by_unit?: TraceUnitTotal[]; on_hand_by_unit?: TraceUnitTotal[]
  }
}
// FILTER CHUẨN (user chốt 01/09 tối lần 3): mỗi tiêu chí một chip, điền ô nào lọc ô đó — 1 lời
// gọi kind='fwd' (xuôi, tổ hợp trên tồn) hoặc 'rev' (ngược, tổ hợp trên đường giao).
export type TraceDir = 'fwd' | 'rev'
export type LotTraceQuery = {
  dir: TraceDir
  pallet?: string; material?: string; batch?: string
  cycle?: string; machine?: string; nmsx?: string
  npp?: string; trip?: string; plate?: string
  prodFrom?: string; prodTo?: string; shipFrom?: string; shipTo?: string
}
function lotTraceParams(p: LotTraceQuery) {
  const t = (v?: string) => (v ?? '').trim()
  const put = (k: string, v?: string) => (t(v) ? { [k]: t(v) } : {})
  return {
    kind: p.dir,
    ...put('pallet', p.pallet), ...put('material', p.material), ...put('batch', p.batch),
    ...put('cycle', p.cycle), ...put('machine', p.machine), ...put('nmsx', p.nmsx),
    ...put('npp', p.npp), ...put('trip', p.trip), ...put('plate', p.plate),
    ...(p.prodFrom ? { prod_from: p.prodFrom } : {}), ...(p.prodTo ? { prod_to: p.prodTo } : {}),
    ...(p.shipFrom ? { ship_from: p.shipFrom } : {}), ...(p.shipTo ? { ship_to: p.shipTo } : {}),
  }
}
/** Xuất hồ sơ truy xuất: xin trần 2.000 dòng/sheet của BE (màn hình chỉ lấy 500). Còn `summary.truncated` thì người gọi phải từ chối. */
export async function fetchLotTraceForExport(p: LotTraceQuery): Promise<TraceResult> {
  const { data } = await apiClient.get('/wms/trace', { params: { ...lotTraceParams(p), limit: 2000 }, timeout: 120000 })
  return data.data as TraceResult
}
export function useLotTrace(p: LotTraceQuery) {
  const t = (v?: string) => (v ?? '').trim()
  // Có bất kỳ điều kiện nào của chiều đang chọn là tìm (tiền tố tem cần ≥4 ký tự — BE cũng chặn)
  const enough = p.dir === 'fwd'
    ? !!(t(p.pallet).length >= 4 || t(p.material) || t(p.batch) || t(p.cycle) || t(p.machine)
         || t(p.nmsx) || p.prodFrom || p.prodTo)
    : !!(t(p.npp) || t(p.trip) || t(p.plate) || p.shipFrom || p.shipTo)
  return useQuery<TraceResult>({
    queryKey: ['lot-trace', p],
    enabled: enough,
    queryFn: () => apiClient.get('/wms/trace', { params: lotTraceParams(p) }).then(r => r.data.data),
  })
}

// ── TRUY XUẤT THEO THÙNG (01/09 v2) — gợi ý sổ đóng gói ±3 ngày → chọn sổ → hành trình toàn cty ──
export type TraceRun = {
  id: string; run_date: string | null; shift: string | null; cycle: string | null
  material_code: string | null; material_codes: string[] | null; machine_code: string | null
  warehouse_id: string | null; warehouse_name: string | null; warehouse_nmsx: string | null
  start_at: string | null; end_at: string | null
  qty_total: number | null; qty_conv?: number | null; pallet_count: number | null; status: string
  opened_by_name: string | null
}
export type CartonMatch = {
  pallet_code: string; material_code: string | null; machine_code: string | null
  warehouse_id: string | null; qty_cartons: number | null
  prod_start_at: string | null; prod_end_at: string | null
  packed_by_name: string | null; status: string
  time_hit?: boolean
}
export type TraceInbound = {
  pallet_code: string; import_date: string | null; warehouse_id: string | null
  warehouse_name: string | null; cartons_imported: number | null
  cartons_remaining: number | null; status: string; created_at: string
}
export type InvestigateTrace = TraceResult & { run?: TraceRun; inbound?: TraceInbound[] }
export type InvestigateInput = {
  run_id: string; carton_date: string; carton_time: string
  machine_code: string; cycle: string; material_code?: string
}
export type InvestigateResult = { run: TraceRun; matched: CartonMatch[]; trace: InvestigateTrace }
export type TraceInvestigation = {
  id: string; run_id: string | null; carton_at: string; material_code: string | null
  machine_code: string | null; cycle: string | null
  note: string | null; result_note: string | null
  photos: string[]; matched: CartonMatch[]
  summary?: TraceResult['summary'] | null            // list: trace->summary
  run?: TraceRun | null                               // list: trace->run
  trace?: InvestigateTrace | null                     // detail: full snapshot
  photo_urls?: { path: string; url: string }[]        // detail: signed URL 1h
  performed_by_name: string | null; created_at: string
}
/** Gợi ý "giá trị cần tìm" cho Truy xuất lô — DISTINCT trong RPC; material rỗng vẫn trả 50 mã đầu. */
// kind nhận thêm 3 kiểu gợi ý riêng cho dropdown thông số SX: 'cycle' | 'machine' | 'nmsx'
// (danh mục nhỏ — chưa gõ gì vẫn gợi ý, như material); `on` để tắt query khi ô chưa hiện.
export type TraceSuggestKind = TraceKind | 'cycle' | 'machine' | 'nmsx'
export function useTraceSuggest(kind: TraceSuggestKind, term: string, on = true) {
  const rich = kind === 'material' || kind === 'cycle' || kind === 'machine' || kind === 'nmsx'
  return useQuery<{ value: string; label: string }[]>({
    queryKey: ['trace-suggest', kind, term],
    enabled: on && (rich || term.trim().length >= 1),
    staleTime: 60_000,
    queryFn: () => apiClient.get('/wms/trace/suggest', {
      params: { kind, ...(term.trim() ? { search: term.trim() } : {}) },
    }).then(r => r.data.data),
  })
}
export function useTraceRuns(p: { machine: string; cycle: string; date: string; material_code?: string; nmsx?: string }) {
  const enough = !!p.machine.trim() && !!p.cycle.trim() && !!p.date
  return useQuery<TraceRun[]>({
    queryKey: ['trace-runs', p],
    enabled: enough,
    queryFn: () => apiClient.get('/wms/trace/runs', {
      params: { machine: p.machine.trim(), cycle: p.cycle.trim(), date: p.date,
        ...(p.material_code ? { material_code: p.material_code } : {}),
        ...(p.nmsx?.trim() ? { nmsx: p.nmsx.trim() } : {}) },
    }).then(r => r.data.data),
  })
}
export function useTraceRunPallets(runId: string | null) {
  return useQuery<{ run: TraceRun; pallets: CartonMatch[] }>({
    queryKey: ['trace-runs', 'pallets', runId],
    enabled: !!runId,
    queryFn: () => apiClient.get(`/wms/trace/runs/${runId}`).then(r => r.data.data),
  })
}
export function useInvestigatePreview() {
  return useMutation({
    mutationFn: (p: InvestigateInput) =>
      apiClient.post('/wms/trace/investigations/preview', p).then(r => r.data.data as InvestigateResult),
  })
}
export function useCreateInvestigation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (p: InvestigateInput & { note?: string; result_note?: string; photos?: string[] }) =>
      apiClient.post('/wms/trace/investigations', p).then(r => r.data.data as TraceInvestigation),
    onSettled: () => qc.invalidateQueries({ queryKey: ['trace-investigations'] }),
  })
}
export function useTraceInvestigations(params: { from?: string; to?: string; search?: string; page: number }) {
  return useQuery<{ rows: TraceInvestigation[]; total: number; page: number; page_size: number }>({
    queryKey: ['trace-investigations', params],
    queryFn: () => apiClient.get('/wms/trace/investigations', {
      params: {
        ...(params.from ? { from: params.from } : {}), ...(params.to ? { to: params.to } : {}),
        ...(params.search ? { search: params.search } : {}), page: params.page,
      },
    }).then(r => r.data.data),
  })
}
export function useTraceInvestigation(id: string | null) {
  return useQuery<TraceInvestigation>({
    queryKey: ['trace-investigations', 'detail', id],
    enabled: !!id,
    queryFn: () => apiClient.get(`/wms/trace/investigations/${id}`).then(r => r.data.data),
  })
}

// ── PHIẾU chi phí = (Kho × Kỳ tháng) — mở phiếu ra để thêm/sửa các khoản trong đó ─────────────
export type CostVoucher = {
  warehouse_id: string | null; warehouse_name: string
  period: string
  lines: number; amount: number; labor: number
  updated_at: string | null; updated_by: string | null
  locked: boolean
}
export type CostVoucherList = {
  period_from: string; period_to: string
  can_edit_shared: boolean
  items: CostItem[]
  rows: CostVoucher[]
  total: number
  totals: { amount: number; labor: number; lines: number; vouchers: number }
}
export function useCostVouchers(params: {
  periodFrom: string; periodTo: string; warehouseId?: string; search?: string; page: number; pageSize: number
}) {
  return useQuery<CostVoucherList>({
    queryKey: ['warehouse-costs', 'vouchers', params],
    enabled: !!params.periodFrom,
    queryFn: () => apiClient.get('/wms/warehouse-costs/vouchers', {
      params: {
        period_from: params.periodFrom, period_to: params.periodTo || params.periodFrom,
        ...(params.warehouseId ? { warehouse_id: params.warehouseId } : {}),
        ...(params.search ? { search: params.search } : {}),
        page: params.page, pageSize: params.pageSize,
      },
    }).then(r => r.data.data),
  })
}

export type CostVoucherLine = {
  id: string; cost_item: string; item_label: string; is_labor: boolean
  amount: number; note: string | null; updated_at: string | null; updated_by: string | null
}
export type CostVoucherDetail = {
  period: string; warehouse_id: string | null; warehouse_name: string; locked: boolean
  items: CostItem[]; rows: CostVoucherLine[]
  totals: { amount: number; labor: number; lines: number }
}
export function useCostVoucher(warehouseKey: string, period: string) {
  return useQuery<CostVoucherDetail>({
    queryKey: ['warehouse-costs', 'voucher', warehouseKey, period],
    enabled: !!warehouseKey && !!period,
    queryFn: () => apiClient.get('/wms/warehouse-costs/voucher', {
      params: { warehouse_id: warehouseKey, period },
    }).then(r => r.data.data),
  })
}
/** Lưu TRỌN phiếu trong một lần bấm (thêm/sửa/xoá dòng) — giống form nhập/xuất. */
export function useSaveCostVoucher() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: {
      period: string; warehouse_id: string | null
      lines: Array<{ id?: string; cost_item: string; amount: number; note: string | null }>
      base?: Array<{ cost_item: string; updated_at: string | null }>
    }) => apiClient.put('/wms/warehouse-costs/voucher', body).then(r => r.data.data),
    onSuccess: () => invalidateCost(qc),
  })
}

// Thêm/sửa/xoá TỪNG dòng vẫn còn ở BE (POST/PATCH/DELETE /wms/warehouse-costs) cho tích hợp,
// nhưng màn hình chỉ còn MỘT cửa sửa: mở phiếu ra sửa cả cụm rồi Lưu (useSaveCostVoucher).

/** Danh mục khoản mục — kế toán tự thêm "Thuê pallet"… (quyền `warehouse_cost.manage_item`). */
export function useSaveCostItem() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { code?: string; label: string; is_labor?: boolean }) =>
      apiClient.post('/wms/warehouse-costs/items', body).then(r => r.data.data),
    onSuccess: () => invalidateCost(qc),
  })
}
export function useDeleteCostItem() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (code: string) => apiClient.delete(`/wms/warehouse-costs/items/${code}`).then(r => r.data.data),
    onSuccess: () => invalidateCost(qc),
  })
}
/** Mọi mutation chi phí đều đụng cả lưới LẪN ô chi phí/tấn ở Dashboard → invalidate cả hai. */
function invalidateCost(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ['warehouse-costs'] })
  qc.invalidateQueries({ queryKey: ['dashboard-productivity'] })
}
export function useCopyPrevCosts() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (period: string) => apiClient.post('/wms/warehouse-costs/copy-previous', { period }).then(r => r.data.data),
    onSuccess: () => invalidateCost(qc),
  })
}
export function useLockCostPeriod() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { period: string; warehouse_id: string | null; locked: boolean }) =>
      apiClient.post('/wms/warehouse-costs/lock', body).then(r => r.data.data),
    onSuccess: () => invalidateCost(qc),
  })
}
/** Upload 2 pha (chuẩn UploadExcelDialog): preflight=true trả UploadPreflight, false trả UploadResult. */
export function useUploadCosts() {
  const qc = useQueryClient()
  return useMutation<UploadResult & Partial<UploadPreflight>, unknown, { period: string; file: File; preflight: boolean }>({
    // Thân qua excelUploadBody như mọi cửa nạp Excel: file > 4 MB đi qua kho tạm (Vercel chặn thân > 4,5 MB)
    mutationFn: async ({ period, file, preflight }) => {
      const { body, headers } = await excelUploadBody(file, { period })
      return apiClient.post('/wms/warehouse-costs/upload', body, { headers, params: preflight ? { preflight: 1 } : {}, timeout: 60000 })
        .then(r => r.data.data)
    },
    // Pha xem trước KHÔNG ghi gì → không cần invalidate; chỉ pha ghi thật mới nạp lại
    onSuccess: (_d, v) => { if (!v.preflight) invalidateCost(qc) },
  })
}

export function useLocations() {
  return useQuery({
    queryKey: ['locations'],
    queryFn: async () => { await delay(); return mockLocations },
  })
}

// TMS
export function useVehicles() {
  return useQuery({
    queryKey: ['vehicles'],
    queryFn: async () => { await delay(); return mockVehicles },
  })
}

// HR (mock)
export function useEmployees() {
  return useQuery({
    queryKey: ['employees'],
    queryFn: async () => { await delay(); return mockEmployees },
  })
}

// ─── Permission masterdata (API thật) ────────────────────────────────────────

export function useDepartments() {
  return useQuery({
    queryKey: ['departments'],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/departments')
      return data.data as Department[]
    },
  })
}

export function useJobTitles(departmentId?: string) {
  return useQuery({
    queryKey: ['job-titles', departmentId],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/job-titles', {
        params: departmentId ? { department_id: departmentId } : {},
      })
      return data.data as JobTitle[]
    },
  })
}

// `view: 'lite'` → chỉ id/tên/mã/chức danh/phòng ban + danh sách id kho (không kèm hồ sơ đầy đủ).
// Dùng cho Sơ đồ tổ chức và ô chọn nhân viên: hồ sơ đầy đủ ≈ 830 B/dòng ⇒ 1.539 người đã
// 1.230KB và ~5.400 người là vượt trần 4,5MB của Vercel.
export function useEmployeeRecords(params?: { department_id?: string; search?: string; is_active?: string; include_deleted?: boolean; view?: 'lite' }) {
  return useQuery({
    queryKey: ['employee-records', params],
    // Bảng Employee bị khóa khỏi realtime anon (bảo mật) → poll 60s để DS nhân viên tự cập nhật
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/employees', { params })
      return data.data as EmployeeRecord[]
    },
    staleTime: 0,
  })
}

// Quản lý người dùng — phân trang SERVER. Đo thật 28/07: trả cả bảng thì 3.000 nhân sự =
// 2.495KB/lần gọi (trần 4,5MB response của Vercel ở ~5.400 NV) và mọi bộ lọc chạy ở trình duyệt.
export type EmployeesPageParams = {
  department_id?: string; job_title_id?: string; warehouse_id?: string; search?: string
  is_active?: string; include_deleted?: boolean; status?: string
  page?: number; page_size?: number
}
export type EmployeesPage = {
  rows: EmployeeRecord[]
  total: number
  active: number; paused: number; hidden: number   // đếm trên TOÀN BỘ bộ lọc, không phải trang
  page: number; page_size: number
}

export function useEmployeesPaged(params: EmployeesPageParams) {
  return useQuery({
    queryKey: ['employee-records-paged', params],
    queryFn: async () => {
      const q: Record<string, string> = {}
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q[k] = String(v)
      const { data } = await apiClient.get('/masterdata/employees', { params: q })
      return data.data as EmployeesPage
    },
    placeholderData: keepPreviousData,
  })
}

// Bảng công ma trận — TRANG = NGƯỜI. Đo thật: 3.000 NV × 28 ngày = 44MB/18,9s nếu trả cả bảng.
// `work_dates` = ngày CẦN chấm công, FE tính (giữ bảng lễ VN + bỏ CN + chỉ ngày đã qua) rồi
// truyền xuống để server đếm "thiếu công" trên TOÀN BỘ roster, không chỉ trang đang xem.
export type AttendanceMatrixParams = {
  warehouse_id?: string; department_id?: string; job_title?: string; search?: string
  date_from: string; date_to: string; work_dates: string; status?: string
  page?: number; page_size?: number
}
export type AttendanceMatrixResult = {
  employees: { id: string; name: string; code: string; job: string | null; left?: boolean }[]   // left = đã nghỉ việc / tạm dừng, hiện vì có công trong khoảng lọc
  rows: AttendanceRow[]
  total: number; roster_total: number; missing_total: number
  work_days: number; leave_days: number; ot: number; early: number
  page: number; page_size: number
  /** Cột "Ôn quy định" (module Quy định & KPI, 19/12): null khi máy chủ không đọc được, mảng rỗng khi chưa kho nào bật. */
  quiz?: { days: { employee_id: string; work_date: string; asked: number; correct: number; completed_at: string | null }[]; applicable: string[] } | null
}

/** Xuất bảng công: duyệt HẾT trang nhân viên (BE trần page_size 500) rồi gom dòng công — không chỉ người của trang đang xem. */
export async function fetchAttendanceRowsAll(params: Omit<AttendanceMatrixParams, 'page' | 'page_size'>): Promise<AttendanceRow[]> {
  const q: Record<string, string> = {}
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q[k] = String(v)
  const out: AttendanceRow[] = []
  await fetchAllPages(async (page, page_size) => {
    const { data } = await apiClient.get('/hr/attendance/matrix', { params: { ...q, page, page_size } })
    const d = data.data as AttendanceMatrixResult
    out.push(...(d.rows ?? []))
    return { rows: d.employees ?? [], total: Number(d.total) || 0 }
  }, { pageSize: 500, maxRows: 20_000 })
  return out
}

export function useAttendanceMatrix(params: AttendanceMatrixParams, enabled = true) {
  return useQuery({
    queryKey: ['hr-attendance-matrix', params],
    enabled,
    queryFn: async () => {
      const q: Record<string, string> = {}
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q[k] = String(v)
      const { data } = await apiClient.get('/hr/attendance/matrix', { params: q })
      return data.data as AttendanceMatrixResult
    },
    placeholderData: keepPreviousData,
  })
}

export function useEmployeeRecord(id?: string) {
  return useQuery({
    queryKey: ['employee-record', id],
    enabled: !!id,
    queryFn: async () => {
      const { data } = await apiClient.get(`/masterdata/employees/${id}`)
      return data.data as EmployeeRecord
    },
  })
}

export function useCreateEmployee() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: {
      name: string; employee_code: string; email?: string; phone?: string
      department_id?: string | null; job_title_id?: string | null
      allowed_categories?: string[]; warehouse_scope?: string
      warehouse_ids?: string[]
      ncc_id?: string | null; is_driver?: boolean
    }) => apiClient.post('/masterdata/employees', body).then(r => r.data.data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['employee-records'] }); qc.invalidateQueries({ queryKey: ['employee-records-paged'] }) },
  })
}

export function useUpdateEmployee() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: {
      id: string; name?: string; phone?: string; email?: string
      department_id?: string | null; job_title_id?: string | null
      allowed_categories?: string[]; warehouse_scope?: string
      is_active?: boolean; warehouse_ids?: string[]
      ncc_id?: string | null; is_driver?: boolean
    }) => apiClient.patch(`/masterdata/employees/${id}`, body).then(r => r.data.data),
    onSuccess: (updated: EmployeeRecord, v) => {
      // Cập nhật cache ngay lập tức thay vì refetch toàn bộ
      qc.setQueriesData<EmployeeRecord[]>(
        { queryKey: ['employee-records'] },
        old => old?.map(e => e.id === v.id ? updated : e)
      )
    },
  })
}

export function useSetManager() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, manager_id }: { id: string; manager_id: string | null }) =>
      apiClient.patch(`/masterdata/employees/${id}/manager`, { manager_id }).then(r => r.data.data as EmployeeRecord),
    onSuccess: (updated, v) => {
      qc.setQueriesData<EmployeeRecord[]>({ queryKey: ['employee-records'] }, old => old?.map(e => e.id === v.id ? updated : e))
    },
  })
}

export function useDeleteEmployee() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/masterdata/employees/${id}`).then(r => r.data.data as { message: string; deleted: 'hard' | 'soft' }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['employee-records'] }); qc.invalidateQueries({ queryKey: ['employee-records-paged'] }) },
  })
}

// Nhật ký quản trị (03/09) — bảng admin_audit_events không realtime (bảng nội bộ) → poll 60s
export type AdminAuditRow = {
  id: string; actor_id: string | null; actor_name: string | null; ip: string | null
  action: string; target_type: string; target_id: string | null; target_label: string | null
  before: Record<string, unknown> | null; after: Record<string, unknown> | null; created_at: string
}
export type AdminAuditPage = { rows: AdminAuditRow[]; total: number; page: number; page_size: number; actions: string[] }
export function useAdminAudit(params: { page: number; page_size: number; action?: string; search?: string; from?: string; to?: string }, enabled = true) {
  return useQuery({
    queryKey: ['admin-audit', params],
    enabled,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const q: Record<string, string> = {}
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q[k] = String(v)
      const { data } = await apiClient.get('/masterdata/admin-audit', { params: q })
      return data.data as AdminAuditPage
    },
  })
}

// Mở khoá đăng nhập (khoá 10 lần sai/15') — bảng auth_attempts không có realtime nên invalidate tay
export function useUnlockAccount() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/masterdata/employees/${id}/lock`).then(r => r.data.data as { message: string }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['employee-records'] }); qc.invalidateQueries({ queryKey: ['employee-records-paged'] }) },
  })
}

export function useRestoreEmployee() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.post(`/masterdata/employees/${id}/restore`).then(r => r.data.data as EmployeeRecord),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['employee-records'] }); qc.invalidateQueries({ queryKey: ['employee-records-paged'] }) },
  })
}

export function useSetEmployeeWarehouses() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, warehouse_ids }: { id: string; warehouse_ids: string[] }) =>
      apiClient.put(`/masterdata/employees/${id}/warehouses`, { warehouse_ids }).then(r => r.data.data),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ['employee-records'] }); qc.invalidateQueries({ queryKey: ['employee-records-paged'] })
      qc.invalidateQueries({ queryKey: ['employee-record', v.id] })
    },
  })
}

export function useCreateDepartment() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { name: string; code: string; allowed_modules?: string[]; is_carrier?: boolean }) =>
      apiClient.post('/masterdata/departments', body).then(r => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['departments'] }),
  })
}

export function useUpdateDepartment() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; name?: string; code?: string; is_active?: boolean; is_carrier?: boolean }) =>
      apiClient.put(`/masterdata/departments/${id}`, body).then(r => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['departments'] }),
  })
}

export function useCreateJobTitle() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: {
      name: string; department_id: string; parent_id?: string | null; in_chart?: boolean; is_driver?: boolean
      landing_page?: string | null
      allowed_categories?: string[]; warehouse_scope?: string
      module_permissions?: Record<string, string[]>
    }) => apiClient.post('/masterdata/job-titles', body).then(r => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['job-titles'] }),
  })
}

export function useSetJobTitleParent() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, parent_id, in_chart }: { id: string; parent_id: string | null; in_chart?: boolean }) =>
      apiClient.patch(`/masterdata/job-titles/${id}/parent`, { parent_id, in_chart }).then(r => r.data.data),
    onSettled: () => qc.invalidateQueries({ queryKey: ['job-titles'] }),
  })
}

export function useUpdateJobTitle() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: {
      id: string; name?: string; is_driver?: boolean; is_forklift_driver?: boolean; landing_page?: string | null
      /** 19/11: đổi phòng ban — nhân viên mang chức danh này đang ở phòng ban cũ chuyển theo (server trả employees_moved) */
      department_id?: string
      allowed_categories?: string[]; warehouse_scope?: string; is_active?: boolean
      module_permissions?: Record<string, string[]>
    }) => apiClient.put(`/masterdata/job-titles/${id}`, body).then(r => r.data.data as { employees_moved?: number }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['job-titles'] })
      qc.invalidateQueries({ queryKey: ['employee-records'] })
      qc.invalidateQueries({ queryKey: ['employee-records-paged'] })
    },
  })
}

// ─── Outbound (API thật) ─────────────────────────────────────────────────────

/** Phiếu ngắn của kho chế biến: máy chủ tự điền nơi nhận, số phiếu, loại kho */
export type KitchenIssuePayload = { kitchen_issue: 'CONSUME' | 'RETURN'; reason?: string; warehouse_id: string; delivery_date: string; items: { material_code: string; cartons_ordered: number }[] }
type GDOFormPayload = {
  delivery_date: string
  warehouse_id?: string
  warehouse_type?: string
  shipto_party?: string
  dvvt: string
  customer_name: string
  delivery_code?: string
  export_type: string
  items?: Array<{ db_id?: string; material_code: string; cartons_ordered: number; loose_picking?: number; header_text?: string; batch_required?: string; date_required?: number; cs_responsible?: string; npp?: string }>
  allow_duplicate_do?: boolean   // Số DO trùng cùng ngày+kho: tick xác nhận tách xe mới gửi (31/08)
}

export type LookupItem = { id: string; value: string }

export function useLookup(type: string) {
  return useQuery({
    queryKey: ['lookup', type],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/lookup', { params: { type } })
      return data.data as LookupItem[]
    },
  })
}

export function useAddLookup() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ type, value }: { type: string; value: string }) => {
      const { data } = await apiClient.post('/wms/lookup', { type, value })
      return data.data as LookupItem
    },
    onSuccess: (_d, vars) => qc.invalidateQueries({ queryKey: ['lookup', vars.type] }),
  })
}

export function useDeleteLookup() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ type, id }: { type: string; id: string }) => {
      await apiClient.delete(`/wms/lookup/${id}`)
    },
    onSuccess: (_d, vars) => qc.invalidateQueries({ queryKey: ['lookup', vars.type] }),
  })
}

// ─── Loose picking (nhặt lẻ) ─────────────────────────────────

export type LoosePickingItem = {
  id: string
  do_id: string
  material_id: string | null
  material_code_raw: string | null
  // BASE UNIT: units để quy đổi thùng khi cộng loose cross-mã ở list (BE đã embed sẵn)
  material: { id: string; material_code: string; short_name: string; base_unit?: string | null; entry_unit?: string | null; units_per_carton?: number | null } | null
  cartons_ordered: number
  loose_picking: number
  cartons_scanned: number
  loose_scanned: number
  status: string
  header_text: string | null
  batch_required: string | null
  date_required: number | null
  gdo: {
    id: string
    group_code: string
    delivery_date: string | null
    planned_date: string | null
    status: string
    started_at: string | null
    dvvt: string | null
    warehouse_type: string | null
    export_type: string | null
    distributor_names: string[]
    warehouse: { id: string; code: string; name: string }
  } | null
}

export type LoosePickingParams = {
  warehouse_id?: string; date_from?: string; date_to?: string
  wh_types?: string; export_types?: string; dvvts?: string; npps?: string; search?: string
  page?: number; page_size?: number
}
export type LoosePickingResult = {
  items: LoosePickingItem[]
  total: number         // số CHUYẾN khớp bộ lọc (đơn vị trang)
  page: number; page_size: number
  items_n: number; pending_n: number; loose_total: number; loose_done: number
}
export type LoosePickingFacets = { dvvts: string[]; npps: string[]; wh_types: string[]; export_types: string[] }

// Trang = CHUYẾN XE; mọi bộ lọc + 4 ô tổng do server tính (lọc/đếm ở FE sau phân trang = 1 trang)
export function useLoosePickingItems(params: LoosePickingParams) {
  return useQuery({
    queryKey: ['loosepicking', params],
    queryFn: async () => {
      const q: Record<string, string> = {}
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q[k] = String(v)
      const { data } = await apiClient.get('/wms/loosepicking', { params: q })
      return data.data as LoosePickingResult
    },
    placeholderData: keepPreviousData,
  })
}

export function useLoosePickingFacets(params: { warehouse_id?: string; date_from?: string; date_to?: string }) {
  return useQuery({
    queryKey: ['loosepicking-facets', params],
    queryFn: async () => {
      const q: Record<string, string> = {}
      for (const [k, v] of Object.entries(params)) if (v) q[k] = String(v)
      const { data } = await apiClient.get('/wms/loosepicking/facets', { params: q })
      return data.data as LoosePickingFacets
    },
  })
}

export function useScanLoosePickingItem() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ gdoId, itemId, ...body }: {
      gdoId: string; itemId: string; qr_code: string; cartons_override?: number
      // Nhặt lẻ luôn để lại hàng trên pallet → BẮT BUỘC khai chỗ đặt lại ('KEEP' hoặc id vị trí mới)
      leftover_location_id?: string; leftover_ui?: boolean
      rotation_override_reason?: string   // kho bật "bắt buộc" + quét sai thứ tự → phải có lý do
    }) => apiClient.post(`/wms/outbound/${gdoId}/items/${itemId}/scan`, {
      ...body, loose_picking_mode: true,
    }).then(r => r.data.data),
    onSuccess: (data) => {
      warnPutaway(data)   // hàng dư đặt sang ô lệch quy tắc cất (kho chưa bật bắt buộc)
      qc.invalidateQueries({ queryKey: ['loosepicking'] }); qc.invalidateQueries({ queryKey: ['loosepicking-facets'] })
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['gdo'] })
      // quét nhặt lẻ reserve tồn → làm mới tồn kho & gợi ý FEFO
      qc.invalidateQueries({ queryKey: ['inventory-entries'] })
      qc.invalidateQueries({ queryKey: ['item-inventory'] })
      qc.invalidateQueries({ queryKey: ['inventory-by-material'] })
    },
  })
}

// Tính lại số nhặt lẻ theo setting hiện tại (24/08) — setting không hồi tố, nút này áp lại
// cho chuyến CHƯA BẮT ĐẦU của 1 kho; dòng đã soạn nhiều hơn số mới / số nhập tay giữ nguyên
export type RecalcLooseResult = { gdos: number; items_checked: number; updated: number; kept_scanned: number; kept_manual: number; skipped_concurrent?: number }
export function useRecalcLoosePicking() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { warehouse_id: string; date_from?: string; date_to?: string }) =>
      apiClient.post('/wms/loosepicking/recalc', body).then(r => r.data.data as RecalcLooseResult),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['loosepicking'] }); qc.invalidateQueries({ queryKey: ['loosepicking-facets'] })
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['gdo'] })
    },
  })
}

// Lưu thủ công nhặt lẻ cho hàng no-QR (POSM/Loscam) — ghi số thùng tay, reserve tồn (trừ khi Check nhặt lẻ)
export function useManualLooseItem() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ gdoId, itemId, cartons }: { gdoId: string; itemId: string; cartons: number }) =>
      apiClient.post(`/wms/outbound/${gdoId}/items/${itemId}/manual-loose`, { cartons }).then(r => r.data.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['loosepicking'] }); qc.invalidateQueries({ queryKey: ['loosepicking-facets'] })
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['gdo'] })
      qc.invalidateQueries({ queryKey: ['inventory-entries'] })
      qc.invalidateQueries({ queryKey: ['item-inventory'] })
      qc.invalidateQueries({ queryKey: ['inventory-by-material'] })
    },
  })
}

export function useCreateGDO() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (body: GDOFormPayload | KitchenIssuePayload) => {
      const { data } = await apiClient.post('/wms/outbound', body)
      return data.data as GDO
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['gdos'] }),
  })
}

// Tạo & Xuất luôn (hàng không tem): tạo đơn + tự Bắt đầu + ghi nhận SL + Hoàn thành trong 1 request.
// Hoàn thành có thể sinh booking chuyển kho → invalidate cả tms; trừ tồn → invalidate inventory.
export function useQuickExportGDO() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (body: (GDOFormPayload & { license_plate: string }) | KitchenIssuePayload) => {
      const { data } = await apiClient.post('/wms/outbound/quick-export', body)
      return data.data as GDO
    },
    onSettled: () => {   // 409 PARTIAL_EXPORT vẫn đã tạo đơn + trừ tồn một phần → invalidate cả khi lỗi
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['inventory-entries'] })
      qc.invalidateQueries({ queryKey: ['inventory-facets'] })
      qc.invalidateQueries({ queryKey: ['inventory-summary'] })
      qc.invalidateQueries({ queryKey: ['inventory'] })
      tmsOrdersInvalidate(qc)
      qc.invalidateQueries({ queryKey: ['tms-orders-transfer'] })
    },
  })
}

// "Xuất luôn" trên GDO đã lưu (kho QTY/NONE): nhập biển số → tự Bắt đầu + ghi nhận mọi mã + Hoàn thành + trừ tồn.
export function useQuickExportExistingGDO() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ gdoId, ...body }: { gdoId: string; license_plate: string; gate_registration_id?: string | null }) => {
      const { data } = await apiClient.post(`/wms/outbound/${gdoId}/quick-export`, body)
      return data.data as GDO
    },
    onSettled: (_d, _e, { gdoId }) => {   // 409 PARTIAL vẫn đã trừ tồn một phần → invalidate cả khi lỗi
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['gdo', gdoId] })
      qc.invalidateQueries({ queryKey: ['inventory-entries'] })
      qc.invalidateQueries({ queryKey: ['inventory-facets'] })
      qc.invalidateQueries({ queryKey: ['inventory-summary'] })
      qc.invalidateQueries({ queryKey: ['inventory'] })
      qc.invalidateQueries({ queryKey: ['manual-item-stock'] })
      tmsOrdersInvalidate(qc)
      qc.invalidateQueries({ queryKey: ['tms-orders-transfer'] })
    },
  })
}

export function useUpdateGDO() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: GDOFormPayload & { id: string }) =>
      apiClient.put(`/wms/outbound/${id}`, body).then(r => r.data.data),
    onSuccess: (_, { id }) => {
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['gdo', id] })
    },
  })
}

export function useDeleteGDO() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/wms/outbound/${id}`).then(r => r.data.data),
    onSuccess: (_d, id) => {
      useActiveVehiclesStore.getState().unpin(id)
      qc.invalidateQueries({ queryKey: ['gdos'] })
    },
  })
}

export function useGDOs(params?: { warehouse_id?: string; status?: string; transfer_status?: string; date?: string; date_from?: string; date_to?: string; search?: string }) {
  return useQuery({
    // Người gọi truyền `undefined` nghĩa là "chưa cần" (trang chi tiết lúc chưa mở phần cổng, hộp gắn phiếu cân chưa có ngày). Bản cũ vẫn
    // gọi — KHÔNG kèm bộ lọc nào ⇒ tải TOÀN BỘ chuyến của mọi kho, dữ liệu lớn thì máy chủ trả 400 "quá lớn" (nghiệm thu 15/12).
    enabled: params !== undefined,
    queryKey: ['gdos', params],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/outbound', { params })
      return data.data as GDO[]
    },
  })
}

// ── Xuất kho PHÂN TRANG SERVER (28/07) — cùng khuôn Nhập kho ──
export interface GdoListPage { items: GDO[]; total: number; total_pages?: number | null; page: number; limit: number }
// too_wide = phạm vi lọc vượt trần an toàn (số DÒNG HÀNG phải quét) → BE cố ý KHÔNG tính tổng
// (các trường số trả null) để không chiếm DB của người khác; FE hiện "—" + hướng dẫn thu hẹp.
export interface OutboundSummary {
  count: number | null; completed: number | null
  cartons: number | null; cartons_qr: number | null; cartons_noqr: number | null; pallets: number | null
  npp_breakdown: { npp: string; planned: number; scanned: number }[]
  too_wide?: boolean
}
export interface OutboundFacets {
  export_types: string[]; dvvts: string[]; warehouse_types: string[]
  npps: string[]; status_labels: string[]
  materials: { value: string; label: string }[]
}
export interface OutboundListFilterParams {
  warehouse_id?: string; search?: string; date_from?: string; date_to?: string
  warehouse_types?: string[]; export_types?: string[]; dvvts?: string[]
  npps?: string[]; material_codes?: string[]; status_labels?: string[]
}
function outboundCsvParams(p: OutboundListFilterParams) {
  const j = (a?: string[]) => (a?.length ? a.join(',') : undefined)
  return {
    warehouse_id: p.warehouse_id, search: p.search, date_from: p.date_from, date_to: p.date_to,
    warehouse_types: j(p.warehouse_types), export_types: j(p.export_types), dvvts: j(p.dvvts),
    npps: j(p.npps), material_codes: j(p.material_codes), status_labels: j(p.status_labels),
  }
}

export function useGDOsPaged(params: OutboundListFilterParams & { page: number; limit: number }, enabled = true) {
  const qp = { ...outboundCsvParams(params), page: params.page, limit: params.limit }
  return useQuery({
    enabled,
    queryKey: ['gdos-paged', qp],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/outbound', { params: qp })
      return data.data as GdoListPage
    },
  })
}

// Tổng SummaryBand + phân bổ NPP — SQL trên TOÀN BỘ kết quả lọc (không phải trang)
export function useOutboundSummary(params: OutboundListFilterParams, enabled = true) {
  const qp = outboundCsvParams(params)
  return useQuery({
    enabled,
    queryKey: ['outbound-summary', qp],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/outbound/summary', { params: qp })
      return data.data as OutboundSummary
    },
  })
}

// Option filter — DISTINCT dưới DB theo filter nền (kho + ngày)
export function useOutboundFacets(params: { warehouse_id?: string; date_from?: string; date_to?: string }, enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['outbound-facets', params],
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/outbound/facets', { params })
      return data.data as OutboundFacets
    },
  })
}

// Tra cứu chuyến xuất theo tem pallet (ô tìm kiếm danh sách Xuất) — chỉ chạy khi q≥2
export function useOutboundPalletLookup(q?: string) {
  const term = (q ?? '').trim()
  return useQuery({
    queryKey: ['outbound-pallet-lookup', term],
    enabled: term.length >= 2,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/outbound/pallet-lookup', { params: { q: term } })
      return data.data as string[]
    },
  })
}

export function useGDO(id?: string) {
  return useQuery({
    queryKey: ['gdo', id],
    enabled: !!id,
    queryFn: async () => {
      const { data } = await apiClient.get(`/wms/outbound/${id}`)
      return data.data as GDO
    },
  })
}

export function usePatchGDO() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; delivery_date?: string; status?: string }) =>
      apiClient.patch(`/wms/outbound/${id}`, body).then(r => r.data.data),
    onMutate: async ({ id, status }) => {
      if (!status) return
      await qc.cancelQueries({ queryKey: ['gdo', id] })
      const prev = qc.getQueryData(['gdo', id])
      qc.setQueryData(['gdo', id], (old: any) => old ? { ...old, status } : old)
      return { prev, id }
    },
    onError: (_, __, ctx: any) => ctx && qc.setQueryData(['gdo', ctx.id], ctx.prev),
    onSettled: (_, __, { id }) => {
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['gdo', id] })
      tmsOrdersInvalidate(qc)
      qc.invalidateQueries({ queryKey: ['tms-orders-transfer'] })
    },
  })
}

// Vercel serverless chặn request body >4.5MB (trả 413 text thô, không phải JSON app). Tới 28/09 FE chặn từ 4MB và bảo
// "tách file" — ZSD02 79 cột của SAP 8,4 MB bị chặn (user 29/09: "chuyện gì thế này, sao lại không cho upload file").
// Nay file > 4MB đi ĐƯỜNG LỚN: xin vé ký (POST /wms/uploads/sign) → đẩy THẲNG lên bucket riêng tư `excel-uploads` bằng vé
// (không qua Vercel) → gọi cửa nạp như cũ với thân JSON { storage_path } — BE tải về, dựng req.file, xoá file. Trần mới 10MB
// (multer) / 30MB (bucket). Mọi hook upload Excel đi qua `excelUploadBody`, đừng tự append FormData rải rác.
const UPLOAD_DIRECT_MAX_BYTES = 4 * 1024 * 1024
const UPLOAD_STORAGE_MAX_BYTES = 10 * 1024 * 1024
export const UPLOAD_TOO_LARGE_MSG = 'File quá lớn (giới hạn 10MB) — hãy tách nhỏ file rồi upload từng phần.'
const uploadErr = (msg: string) => Object.assign(new Error(msg), { response: { data: { error: { message: msg } } } })
/** Thân request cho cửa nạp Excel: multipart khi file nhỏ; file lớn đẩy lên Storage rồi gửi `{ storage_path }` (+ các ô kèm). */
export async function excelUploadBody(file: File, extra: Record<string, string | undefined> = {}): Promise<{ body: FormData | Record<string, string>; headers: Record<string, string> }> {
  if (file.size > UPLOAD_STORAGE_MAX_BYTES) throw uploadErr(`File ${(file.size / 1024 / 1024).toFixed(1)}MB vượt giới hạn 10MB — hãy tách nhỏ file rồi upload từng phần.`)
  const fields = Object.fromEntries(Object.entries(extra).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== ''))
  if (file.size <= UPLOAD_DIRECT_MAX_BYTES) {
    const form = new FormData()
    form.append('file', file)
    for (const [k, v] of Object.entries(fields)) form.append(k, v)
    return { body: form, headers: { 'Content-Type': 'multipart/form-data' } }
  }
  if (!supabaseClient) throw uploadErr('Trình duyệt chưa cấu hình Supabase — không tải được file lớn hơn 4MB')
  const sign = (await apiClient.post('/wms/uploads/sign', { filename: file.name })).data.data as { path: string; token: string; bucket: string }
  const { error } = await supabaseClient.storage.from(sign.bucket).uploadToSignedUrl(sign.path, sign.token, file, { upsert: false })
  if (error) throw uploadErr(`Không đẩy được file lên kho tạm: ${error.message}`)
  return { body: { storage_path: sign.path, ...fields }, headers: {} }
}

export function useUploadGDOExcel() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ file, warehouse_id, preflight }: { file: File; warehouse_id?: string; preflight?: boolean }) => {
      const { body, headers } = await excelUploadBody(file, { warehouse_id })
      return apiClient.post(`/wms/outbound/upload${preflight ? '?preflight=1' : ''}`, body, { headers, timeout: 60000 }).then(r => r.data.data)
    },
    onSuccess: (_d, vars) => { if (!vars.preflight) qc.refetchQueries({ queryKey: ['gdos'] }) },
  })
}

// ĐỢT 3: Up VL06O (raw SAP → erp_outbound_orders). Bảng DO SAP đang mở phải đổi ngay (user 29/09: "up vào thì hiện luôn trên table");
// ['gdos'] vì chuyến chờ dữ liệu SAP tự kích hoạt khi DO về.
export function useUploadVl06o() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ file, preflight }: { file: File; preflight?: boolean }) => {
      const { body, headers } = await excelUploadBody(file)
      return apiClient.post(`/wms/outbound/upload-vl06o${preflight ? '?preflight=1' : ''}`, body, { headers, timeout: 310000 }).then(r => r.data.data)
    },
    onSuccess: (_d, vars) => {
      if (vars.preflight) return
      for (const key of [['do-sap'], ['do-sap-facets'], ['gdos']]) qc.invalidateQueries({ queryKey: key })
    },
  })
}

// ZSD02 (22/09): nguồn DO thay VL06O — dòng CÓ OD vào sổ OD (`erp_outbound_orders`), MỌI dòng vào sổ SO (`erp_so_lines`).
export interface Zsd02UploadResult {
  rows: number; skipped_no_key: number
  delivery_range: { from: string; to: string } | null   // khoảng Ngày giao của file — tab "Chưa có OD" lọc theo đây sau khi nạp
  od: { rows: number; deliveries: number; inserted: number; updated: number; noop: number; obsoleted: number; gone?: number; cover_gone_sos?: number; kept_shipped?: number; lineage_edges?: number; replaced?: { od_number: string; by: string }[] }
  so: { rows: number; orders: number; without_od: number; inserted: number; updated: number; noop: number; obsoleted: number; unresolved: number; cancelled: number }
  flows: Record<string, number>; not_loadable: number
  routes: number; customers: { created: number; filled: number; conflicts: number } | null
  sap_unmapped: number; warning_count: number; warnings: string[]
  coverage?: Zsd02Coverage
}
/** Trường kèm file ZSD02 (24/10): kiểu nạp (Bao phủ / Lẻ) · khoảng NGÀY TẠO SO đã lọc (chỉ Bao phủ) · xác nhận SAP xoá hàng loạt ·
 *  tên file gốc (file lớn đi qua bucket mang tên ngẫu nhiên) cho sổ các lần nạp */
export type Zsd02UploadKind = 'COVER' | 'PARTIAL'
export type Zsd02UploadFields = { kind: Zsd02UploadKind; created_from?: string; created_to?: string; confirm_gone?: '1'; file_name?: string }
export function useUploadZsd02() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ file, preflight, fields }: { file: File; preflight?: boolean; fields?: Zsd02UploadFields }) => {
      const { body, headers } = await excelUploadBody(file, fields ?? {})
      return apiClient.post(`/external/do-sap/upload-zsd02${preflight ? '?preflight=1' : ''}`, body, { headers, timeout: 310000 }).then(r => r.data.data)
    },
    onSuccess: (_d, vars) => {
      if (vars.preflight) return
      for (const key of [['do-sap'], ['do-sap-facets'], ['so-lines'], ['so-lines-summary'], ['customers'], ['gdos'], ['zsd02-upload-log'], ['zsd02-coverage']]) qc.invalidateQueries({ queryKey: key })
    },
  })
}

/** Sổ các lần nạp ZSD02 (24/10) — hộp upload hiện để người nạp biết đã nạp gì, lúc nào, kiểu nào. */
export interface Zsd02UploadLogRow {
  id: string; uploaded_at: string; uploaded_by: string | null; file_name: string | null; kind: Zsd02UploadKind; plants: string[]
  so_from: string | null; so_to: string | null; so_count: number; od_count: number; row_count: number
  summary: { od?: { inserted?: number; updated?: number; obsoleted?: number; gone?: number; replaced?: unknown[]; kept_shipped?: number }; warnings?: number } | null
}
export function useZsd02UploadLog(plant?: string | null, limit = 20) {
  return useQuery({
    queryKey: ['zsd02-upload-log', plant ?? null, limit], staleTime: 30_000,
    queryFn: async () => (await apiClient.get('/external/do-sap/upload-log', { params: { plant: plant || undefined, limit } })).data.data.items as Zsd02UploadLogRow[],
  })
}

// Sổ SO (tab "Chưa có OD") — dòng ZSD02 chưa có OD; số base là DẪN XUẤT (cờ qty_base_derived / derive_source), không lên xe được.
export interface SoLineRow {
  id: string; so_number: string; so_item: string; od_number: string | null
  material_code: string | null; material_name: string | null
  qty_so_sales: number | null; sales_unit: string | null; qty_so_cartons: number | null
  qty_so_base: number | null; qty_base_derived: boolean; derive_source: string | null; qty_unresolved: boolean; base_unit: string | null
  ship_to_code: string | null; ship_to_name: string | null; sold_to_code: string | null
  plant: string | null; storage_location: string | null; delivery_date: string | null
  flow: string | null; so_type: string | null; item_category: string | null
  status: 'OPEN' | 'HAS_OD' | 'CANCELLED'; cancel_reason: string | null; approval_status: string | null
  ward_code: string | null; region_code: string | null; route_code: string | null; route_name: string | null
  sap_pallets: number | null; sap_m3: number | null; gross_weight_kg: number | null; note_delivery: string | null
  source: string; uploaded_by: string | null; created_at: string; updated_at: string
  loadable?: boolean
  raw?: Record<string, unknown> | null   // trọn dòng file nguồn (panel chi tiết đọc cột không có cột riêng)
}
export interface SoLinesSummary { rows: number; open: number; has_od: number; cancelled: number; unresolved: number; not_loadable: number; so_numbers: number; ship_tos: number; sap_pallets: number; kg: number }
export function useSoLines(params: Record<string, string | number | undefined>, enabled = true) {
  return useQuery({
    queryKey: ['so-lines', params],
    queryFn: async () => {
      const qs = new URLSearchParams()
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '' && v !== '__all__') qs.set(k, String(v))
      const r = await apiClient.get(`/external/so-lines?${qs.toString()}`)
      return r.data.data as { items: SoLineRow[]; total: number; page: number; page_size: number; summary: SoLinesSummary }
    },
    enabled,
    placeholderData: keepPreviousData,
  })
}

// ĐỢT 3: Up KHVC (join raw theo DO → sinh GDO/DO/Item) → refetch danh sách chuyến.
// DO luôn bắt buộc: thiếu DO khớp VL06O → BE chặn toàn bộ (MISSING_DO); xuất tay không DO dùng "Tạo đơn".
export function useUploadKhvc() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ file, preflight }: { file: File; preflight?: boolean }) => {
      const { body, headers } = await excelUploadBody(file)
      return apiClient.post(`/wms/outbound/upload-khvc${preflight ? '?preflight=1' : ''}`, body, { headers, timeout: 310000 }).then(r => r.data.data)
    },
    onSuccess: (_d, vars) => {
      if (vars.preflight) return
      qc.refetchQueries({ queryKey: ['gdos'] })
      // tab Kế hoạch xuất (khvc_lines) + cột "Trong KH" của DO SAP phải đổi ngay sau khi nạp (29/09)
      for (const key of [['khvc'], ['khvc-facets'], ['do-sap']]) qc.invalidateQueries({ queryKey: key })
    },
  })
}

// ─── Dữ liệu bên ngoài → DO SAP (raw erp_outbound_orders) ─────────────────────
export interface DoSapRow {
  id: string; od_number: string; od_item: string
  material_code: string | null; material_name: string | null
  qty_sales: number | null; sales_unit: string | null; qty_base: number | null; base_unit: string | null
  ship_to_code: string | null; ship_to_name: string | null
  plant: string | null; storage_location: string | null
  batch: string | null; batch_so: string | null; date_req: number | null; pct_date_req: number | null
  note_delivery: string | null; note_invoice: string | null; shipping_point: string | null; license_plate: string | null
  source: string | null; uploaded_by: string | null; created_at: string; updated_at: string
  sync_status?: string | null; last_synced_at?: string | null
  manual_edited_at?: string | null   // dòng bị SỬA TAY (PUT/POST) — upload đè lại từ SAP/Excel sẽ gỡ; FE hiện ✎ sau số DO
  used?: boolean; unit_mismatch?: boolean   // enrich từ BE list (đã sinh chuyến? / lệch đơn vị vs Material)
  in_plan?: boolean; plan_group_code?: string | null; plan_group_count?: number; plan_export_date?: string | null   // kế hoạch VC gắn với DO
  mat_units?: { base_unit: string | null; entry_unit: string | null; units_per_carton: number | null } | null   // quy cách mã (Material master) — tách Thùng+Hộp khi sửa qty_base
  // Cột ZSD02 (22/09) — VL06O để trống
  so_number?: string | null; so_type?: string | null; item_category?: string | null; flow?: string | null
  delivery_date?: string | null; ward_code?: string | null; region_code?: string | null; route_code?: string | null; route_name?: string | null
  dvvt_code?: string | null; dvvt_raw?: string | null; driver_name?: string | null; sap_dispatch_status?: 'ASSIGNED' | 'UNASSIGNED' | null
  qty_so_sales?: number | null; qty_issued_base?: number | null; gross_weight_kg?: number | null; sap_pallets?: number | null; sap_m3?: number | null
  mat_doc?: string | null; billing_no?: string | null
  so_item?: string | null; sold_to_code?: string | null; sales_org?: string | null; dist_channel?: string | null; sales_district?: string | null
  so_created_at?: string | null; od_created_at?: string | null; approval_status?: string | null; customer_ref?: string | null
  raw?: Record<string, unknown> | null   // trọn dòng file nguồn theo key bộ đọc — 26 cột ZSD02 không có cột riêng chỉ sống ở đây (panel chi tiết)
}
export function useDoSapOrders(params: Record<string, string | number | undefined>, enabled = true) {
  return useQuery({
    queryKey: ['do-sap', params],
    queryFn: async () => {
      const qs = new URLSearchParams()
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '' && v !== '__all__') qs.set(k, String(v))
      const r = await apiClient.get(`/external/do-sap?${qs.toString()}`)
      return r.data.data as { items: DoSapRow[]; total: number; page: number; page_size: number; plan_filter_warning?: string }
    },
    enabled,   // bắt buộc chọn ngày mới fetch (không tự kéo cả bảng)
    placeholderData: keepPreviousData,
  })
}
export function useDoSapFacets() {
  return useQuery({
    queryKey: ['do-sap-facets'],
    queryFn: async () => (await apiClient.get('/external/do-sap/facets')).data.data as { plants: string[]; sources: string[]; shiptos: { code: string; name: string }[]; flows?: string[] },
  })
}
// DO SAP mutations invalidate CHÉO: ['khvc'] (cột "Trong DO SAP") + reconcile keys + ['gdos']
// — vì sửa/xóa raw kích engine reconcileFromSap: có thể TỰ ÁP vào đơn Xuất (Z1/Z2) + sinh task "Cần xử lý".
function invalidateDoSapRelated(qc: ReturnType<typeof useQueryClient>) {
  for (const key of [['do-sap'], ['khvc'], ['reconcile-tasks'], ['reconcile-open-count'], ['gdos']])
    qc.invalidateQueries({ queryKey: key })
}
export function useCreateDoSap() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: Partial<DoSapRow>) => apiClient.post('/external/do-sap', body).then(r => r.data.data as DoSapRow),
    onSuccess: () => { invalidateDoSapRelated(qc); qc.invalidateQueries({ queryKey: ['do-sap-facets'] }) },
  })
}
export function useUpdateDoSap() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: Partial<DoSapRow> & { id: string }) => apiClient.put(`/external/do-sap/${id}`, body).then(r => r.data.data as DoSapRow),
    onSuccess: () => invalidateDoSapRelated(qc),
  })
}
export function useDeleteDoSap() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/external/do-sap/${id}`).then(r => r.data.data),
    onSuccess: () => invalidateDoSapRelated(qc),
  })
}
export function useBulkDeleteDoSap() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (ids: string[]) => apiClient.post('/external/do-sap/bulk-delete', { ids }).then(r => r.data.data),
    onSuccess: () => invalidateDoSapRelated(qc),
  })
}

// ─── Dữ liệu bên ngoài → Kế hoạch xuất (raw khvc_lines) ──────────────────────
export interface KhvcRow {
  id: string; group_code: string; do_no: string; warehouse_code: string | null
  npp: string | null; veh_type: string | null; dvvt: string | null
  priority: string | null; cs: string | null; note: string | null
  stop_seq?: number | null           // 08/10 — thứ tự giao của DO trên xe (điều vận ghi lúc Xác nhận)
  booking_category: string | null   // CỬA đặt lịch — 1 Số xe chỉ 1 giá trị (trigger DB gác); chỉ dùng cho khung giờ
  vehicle_model_id?: string | null   // dòng xe CON (mã SAP) — cấp xe, điều vận dùng tính cước/tải (23/09)
  vehicle_model?: { id: string; sap_code: string; name: string } | null   // enrich từ BE list
  extra_vehicle_models?: { id: string; sap_code: string; name: string }[]   // xe PHỤ của thẻ nhiều xe (điều vận 27/09) — booking đủ số xe
  export_date: string | null; source: string | null; sync_status: string | null
  gdo_id: string | null; uploaded_by: string | null; created_at: string; updated_at: string
  manual_edited_at?: string | null   // dòng bị SỬA TAY — upload KHVC đè lại sẽ gỡ; FE hiện ✎ sau DO
  materialized?: boolean; gdo_status?: string | null; do_ready?: boolean   // enrich từ BE list
  // 13/10: dòng do bàn ghép xe ghi (source DISPATCH) → xe · kế hoạch đang cầm Số xe; tab Kế hoạch xuất khoá dòng này, "Sửa ở bàn ghép xe"
  dispatch?: { trip_id: string; plan_id: string; warehouse_id: string; segment: string; plan_date: string } | null
  gdo_date?: string | null   // ngày chuyến bên Xuất (enrich) — ≠ export_date ⇒ lệch ngày (chuyến bị chuyển ngày)
}
export function useKhvcLines(params: Record<string, string | number | undefined>, enabled = true) {
  return useQuery({
    queryKey: ['khvc', params],
    queryFn: async () => {
      const qs = new URLSearchParams()
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '' && v !== '__all__') qs.set(k, String(v))
      const r = await apiClient.get(`/external/khvc?${qs.toString()}`)
      return r.data.data as { items: KhvcRow[]; total: number; page: number; page_size: number; do_sap_filter_warning?: string; gdo_issue_warning?: string }
    },
    enabled,   // bắt buộc chọn ngày mới fetch (không tự kéo cả bảng)
    placeholderData: keepPreviousData,
  })
}
export function useKhvcFacets() {
  return useQuery({
    queryKey: ['khvc-facets'],
    queryFn: async () => (await apiClient.get('/external/khvc/facets')).data.data as { warehouses: string[]; veh_types: string[]; sources: string[]; npps: string[] },
  })
}
// KHVC mutations invalidate CHÉO cả ['do-sap'] — cột "Số xe (KH)"/"Ngày xuất (KH)" bên DO SAP
// enrich từ khvc_lines (mirror TABLE_QUERY_MAP khvc_lines→[khvc, khvc-facets, do-sap]; realtime chỉ lo cross-user).
// CRUD Kế hoạch xuất TỰ DỘI xuống chuyến (replan 02/08). Replan là AUGMENT — có thể lỗi riêng
// (validation Số xe/ĐVVT, scope loại hàng…) trong khi dòng kế hoạch ĐÃ LƯU ⇒ phải BÁO cho user
// biết "kế hoạch đã lưu nhưng chuyến CHƯA cập nhật", không để lệch âm thầm.
function warnKhvcReplan(data: unknown) {
  const d = data as { replan?: { derive?: { status?: number; error?: { message?: string } } | null }; replan_error?: string } | null
  const st = d?.replan?.derive?.status
  const msg = d?.replan_error ?? (st && st >= 400 ? (d?.replan?.derive?.error?.message ?? `lỗi ${st}`) : null)
  if (msg) toast({
    variant: 'destructive', title: 'Kế hoạch đã lưu nhưng CHUYẾN chưa cập nhật',
    description: String(msg).slice(0, 300),
  })
}
export function useCreateKhvc() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: Partial<KhvcRow>) => apiClient.post('/external/khvc', body).then(r => r.data.data as KhvcRow),
    onSuccess: (data) => { warnKhvcReplan(data); qc.invalidateQueries({ queryKey: ['khvc'] }); qc.invalidateQueries({ queryKey: ['khvc-facets'] }); qc.invalidateQueries({ queryKey: ['do-sap'] }) },
  })
}
export function useUpdateKhvc() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: Partial<KhvcRow> & { id: string }) => apiClient.put(`/external/khvc/${id}`, body).then(r => r.data.data as KhvcRow),
    onSuccess: (data) => { warnKhvcReplan(data); qc.invalidateQueries({ queryKey: ['khvc'] }); qc.invalidateQueries({ queryKey: ['do-sap'] }) },
  })
}
export function useDeleteKhvc() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/external/khvc/${id}`).then(r => r.data.data),
    onSuccess: (data) => { warnKhvcReplan(data); qc.invalidateQueries({ queryKey: ['khvc'] }); qc.invalidateQueries({ queryKey: ['do-sap'] }) },
  })
}
export function useBulkDeleteKhvc() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (ids: string[]) => apiClient.post('/external/khvc/bulk-delete', { ids }).then(r => r.data.data),
    onSuccess: (data) => { warnKhvcReplan(data); qc.invalidateQueries({ queryKey: ['khvc'] }); qc.invalidateQueries({ queryKey: ['do-sap'] }) },
  })
}
// Đổi Ngày xuất HÀNG LOẠT theo Số xe (tick dòng nào → đổi CẢ XE đó); xe có chuyến đang xuất/đã HT bị chặn per-xe
export interface BulkDateKhvcResult { updated_groups: number; updated_lines: number; blocked: { group_code: string; reason: string }[] }
export function useBulkDateKhvc() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { ids: string[]; export_date: string }) =>
      apiClient.post('/external/khvc/bulk-date', body).then(r => r.data.data as BulkDateKhvcResult),
    onSuccess: (data) => { warnKhvcReplan(data); qc.invalidateQueries({ queryKey: ['khvc'] }); qc.invalidateQueries({ queryKey: ['do-sap'] }) },
  })
}

// ─── Đối chiếu SAP↔WMS → hàng chờ "Cần xử lý" (reconcile_tasks) ───────────────
export interface ReconcileTask {
  id: string; item_id: string | null; gdo_id: string | null; group_code: string | null
  material_code: string | null; material_name: string | null; od_number: string | null; od_item: string | null
  change_type: string; zone: string; action: string; status: string
  old_ordered: number | null; new_ordered: number | null; scanned: number | null
  detail: string | null; actor: string | null; resolution: string | null
  resolved_by: string | null; resolved_at: string | null; created_at: string; updated_at: string
}
export function useReconcileTasks(params: Record<string, string | number | undefined>, enabled = true) {
  return useQuery({
    queryKey: ['reconcile-tasks', params],
    queryFn: async () => {
      const qs = new URLSearchParams()
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '' && v !== '__all__') qs.set(k, String(v))
      const r = await apiClient.get(`/wms/outbound/reconcile-tasks?${qs.toString()}`)
      return r.data.data as { items: ReconcileTask[]; total: number; page: number; page_size: number }
    },
    enabled,
    placeholderData: keepPreviousData,
  })
}
// Lịch sử thay đổi của 1 chuyến (nút "Thông tin") — chỉ tải khi mở hộp thoại
export function useOutboundEvents(gdoId: string | null, enabled = true) {
  return useQuery({
    queryKey: ['gdo-events', gdoId],
    queryFn: async () => (await apiClient.get(`/wms/outbound/${gdoId}/events`)).data.data as
      { items: import('@/types').OutboundEvent[]; group_code: string },
    enabled: !!gdoId && enabled,
  })
}
export function useReconcileOpenCount(enabled = true) {
  return useQuery({
    queryKey: ['reconcile-open-count'],
    queryFn: async () => (await apiClient.get('/wms/outbound/reconcile-tasks/count')).data.data as { open: number },
    enabled,
  })
}
export function useResolveReconcileTask() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, resolution }: { id: string; resolution: 'apply' | 'keep' | 'manual_done' }) =>
      apiClient.post(`/wms/outbound/reconcile-tasks/${id}/resolve`, { resolution }).then(r => r.data.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['reconcile-tasks'] })
      qc.invalidateQueries({ queryKey: ['reconcile-open-count'] })
      qc.invalidateQueries({ queryKey: ['gdos'] })   // đơn xuất đổi số sau khi Áp SAP
    },
  })
}

export interface UploadResult { inserted: number; updated?: number; skipped?: number; errors: string[] }

// Báo cáo "KIỂM TRƯỚC KHI GHI" (?preflight=1) — khuôn CHUẨN chung mọi upload, khớp
// backend/src/utils/uploadPreflight.ts. Hiện bằng <UploadPreflightPanel/>.
export interface UploadPreflight {
  preflight: true
  unit: string
  total: number
  to_insert: number
  to_update: number
  skipped: number
  will_write: number
  mode: 'all_or_nothing' | 'per_row'
  errors: string[]
  errors_total: number
  warnings: string[]
  warnings_total: number
  extra: { label: string; value: string | number; warn?: boolean }[]
  /** ZSD02 (24/10): kiểu nạp · khoảng ngày tạo SO đã khai · đơn chưa xuất phải phủ theo từng plant · cờ nghi xoá hàng loạt */
  coverage?: Zsd02Coverage
}
export interface Zsd02PlantCoverage { plant: string; pending_ods: number; required: { date: string; ods: number }[]; missing: { date: string; ods: number }[]; suggest: { from: string; to: string } | null; no_so_date: number }
export interface Zsd02Coverage { kind: Zsd02UploadKind; declared: { from: string; to: string } | null; file_range: { from: string; to: string } | null; plants: Zsd02PlantCoverage[]; gone_blocked?: boolean
  /** SO chưa xuất sẽ bị xoá mềm vì vắng file bao phủ (tối đa 200 SO, `total` = tất cả) — luôn đòi tick xác nhận */
  gone?: { total: number; items: { so_number: string; ods: string[] }[] } }
/** GET /external/do-sap/coverage — NGÀY TẠO SO cần phủ khi nạp Bao phủ cho một plant (đơn chưa xuất theo lịch sử app) + đơn cũ nhất. */
export interface Zsd02CoverageNeed { plant: string; pending_ods: number; no_so_date: number; no_so_date_ods: string[]; by_so_created: { date: string; ods: number }[]; so_span: { from: string; to: string } | null; oldest: { od_number: string; so_number: string; so_created: string }[] }
export function useZsd02Coverage(plant: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: ['zsd02-coverage', plant], enabled: !!plant && enabled, staleTime: 60_000,
    queryFn: async () => (await apiClient.get('/external/do-sap/coverage', { params: { plant } })).data.data as Zsd02CoverageNeed,
  })
}

export function useUploadMaterialsExcel() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ file, preflight }: { file: File; preflight?: boolean }): Promise<UploadResult & Partial<UploadPreflight>> => {
      const { body, headers } = await excelUploadBody(file)
      return apiClient.post(`/masterdata/materials/upload${preflight ? '?preflight=1' : ''}`, body, { headers, timeout: 120000 }).then(r => r.data.data)
    },
    onSuccess: (_d, vars) => {
      if (vars.preflight) return           // chỉ KIỂM TRƯỚC, DB không đổi → khỏi refetch
      invalidateMaterialQueries(qc)
      qc.invalidateQueries({ queryKey: ['material-categories'] })
    },
  })
}

export function useUploadLocationsExcel() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ file, preflight }: { file: File; preflight?: boolean }): Promise<UploadResult & Partial<UploadPreflight>> => {
      const { body, headers } = await excelUploadBody(file)
      return apiClient.post(`/masterdata/locations/upload${preflight ? '?preflight=1' : ''}`, body, { headers, timeout: 120000 }).then(r => r.data.data)
    },
    onSuccess: (_d, vars) => {
      if (vars.preflight) return           // chỉ KIỂM TRƯỚC, DB không đổi → khỏi refetch
      qc.invalidateQueries({ queryKey: ['locations-real'] })
      qc.invalidateQueries({ queryKey: ['locations'] })
      qc.invalidateQueries({ queryKey: ['sub-groups'] })
      qc.invalidateQueries({ queryKey: ['warehouses'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
    },
  })
}

export function useUploadInventoryExcel() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ file, preflight }: { file: File; preflight?: boolean }): Promise<UploadResult & Partial<UploadPreflight>> => {
      const { body, headers } = await excelUploadBody(file)
      return apiClient.post(`/wms/inventory/upload${preflight ? '?preflight=1' : ''}`, body, { headers, timeout: 120000 }).then(r => r.data.data)
    },
    onSuccess: (_d, vars) => {
      if (vars.preflight) return           // chỉ KIỂM TRƯỚC, DB không đổi → khỏi refetch
      qc.invalidateQueries({ queryKey: ['inventory-entries'] })
      qc.invalidateQueries({ queryKey: ['inventory-facets'] })
      qc.invalidateQueries({ queryKey: ['inventory-summary'] })
      qc.invalidateQueries({ queryKey: ['inventory'] })
    },
  })
}

export function useScanOutboundItem() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ gdoId, itemId, ...body }: {
      gdoId: string; itemId: string; qr_code: string; employee_id?: string; cartons_override?: number
      // Pallet đi không hết → vị trí cho phần dư: 'KEEP' (giữ chỗ cũ) hoặc id vị trí mới.
      // leftover_ui: bản FE này CÓ ô chọn vị trí ⇒ BE được phép siết 422 khi thiếu. Bundle cũ
      // (PWA chưa cập nhật) không gửi cờ này nên vẫn quét được như trước, không bị khoá.
      leftover_location_id?: string; leftover_ui?: boolean
      // Lý do lấy khác thứ tự luân chuyển — CHỈ cần khi kho bật "bắt buộc" và pallet quét sai thứ tự.
      // Dạng 'CODE' hoặc 'OTHER: ghi chú'. Thiếu → BE trả 422 ROTATION_REASON_REQUIRED.
      rotation_override_reason?: string
      // timeout 12s: sóng yếu → fail sớm → ScanDialog tự xếp vào hàng đợi offline
    }) => apiClient.post(`/wms/outbound/${gdoId}/items/${itemId}/scan`, body, { timeout: 12000 }).then(r => r.data.data),
    onSuccess: (data: { scan_entry: { id: string; pallet_code: string; cartons_scanned: number }; item: { cartons_scanned: number; status: string } }, v) => {
      warnPutaway(data)   // hàng dư đặt sang ô lệch quy tắc cất (kho chưa bật bắt buộc)
      qc.setQueryData(['gdo', v.gdoId], (old: any) => {
        if (!old) return old
        return {
          ...old,
          delivery_orders: old.delivery_orders?.map((d: any) => ({
            ...d,
            items: d.items?.map((item: any) => {
              if (item.id !== v.itemId) return item
              return {
                ...item,
                cartons_scanned: data.item.cartons_scanned,
                status:          data.item.status,
                scan_entries:    [...(item.scan_entries ?? []), {
                  ...data.scan_entry,
                  is_loose_picking: false, loose_confirmed: false, loose_confirmed_at: null,
                  scanned_by: null, scanned_at: new Date().toISOString(),
                  pct_date: null, production_date: null, rotation_violation: null,
                }],
              }
            }),
          })),
        }
      })
      qc.invalidateQueries({ queryKey: ['gdo', v.gdoId] })
      // quét xuất trừ tồn InventoryEntry → làm mới tồn kho & gợi ý FEFO
      qc.invalidateQueries({ queryKey: ['inventory-entries'] })
      qc.invalidateQueries({ queryKey: ['inventory-summary'] })
      qc.invalidateQueries({ queryKey: ['item-inventory'] })
      qc.invalidateQueries({ queryKey: ['inventory-by-material'] })
    },
  })
}

// Đính danh sách mã THÙNG (multiscan) vào 1 dòng scan pallet — truy vết, không đụng tồn.
export function useAttachCartonScans() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ scanId, cartons }: { gdoId: string; scanId: string; cartons: { code: string; match: boolean; at: number }[] }) =>
      apiClient.patch(`/wms/outbound/scan-entries/${scanId}/cartons`,
        { cartons: cartons.map(c => ({ code: c.code, match: c.match, at: new Date(c.at).toISOString() })) }).then(r => r.data.data),
    onSuccess: (_d, v) => qc.invalidateQueries({ queryKey: ['gdo', v.gdoId] }),
  })
}

export function useManualCompleteItem() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ gdoId, itemId, cartons, production_date }: { gdoId: string; itemId: string; cartons?: number; production_date?: string }) =>
      apiClient.post(`/wms/outbound/${gdoId}/items/${itemId}/manual-complete`,
        { ...(cartons != null ? { cartons } : {}), ...(production_date ? { production_date } : {}) }).then(r => r.data.data),
    onMutate: async ({ gdoId, itemId, cartons }) => {
      await qc.cancelQueries({ queryKey: ['gdo', gdoId] })
      const prev = qc.getQueryData(['gdo', gdoId])
      qc.setQueryData(['gdo', gdoId], (old: any) => {
        if (!old) return old
        return {
          ...old,
          delivery_orders: old.delivery_orders?.map((d: any) => ({
            ...d,
            items: d.items?.map((item: any) =>
              item.id === itemId
                ? { ...item, status: 'COMPLETED', cartons_scanned: cartons ?? item.cartons_ordered }
                : item
            ),
          })),
        }
      })
      return { prev }
    },
    onError: (_e, { gdoId }, ctx: any) => {
      if (ctx?.prev) qc.setQueryData(['gdo', gdoId], ctx.prev)
    },
    onSettled: (_d, _e, { gdoId, itemId }) => {
      qc.invalidateQueries({ queryKey: ['gdo', gdoId] })
      qc.invalidateQueries({ queryKey: ['manual-item-stock', gdoId, itemId] })
      // manual-complete có thể trừ tồn → làm mới tồn kho & gợi ý FEFO
      qc.invalidateQueries({ queryKey: ['inventory-entries'] })
      qc.invalidateQueries({ queryKey: ['inventory-summary'] })
      qc.invalidateQueries({ queryKey: ['inventory-by-material'] })
    },
  })
}

export function useDeleteOutboundScanEntry() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ gdoId, itemId, scanId }: { gdoId: string; itemId: string; scanId: string }) =>
      apiClient.delete(`/wms/outbound/${gdoId}/items/${itemId}/scans/${scanId}`).then(r => r.data.data),
    onMutate: async ({ gdoId, itemId, scanId }) => {
      await qc.cancelQueries({ queryKey: ['gdo', gdoId] })
      const prev = qc.getQueryData(['gdo', gdoId])
      qc.setQueryData(['gdo', gdoId], (old: any) => {
        if (!old) return old
        return {
          ...old,
          delivery_orders: old.delivery_orders?.map((d: any) => ({
            ...d,
            items: d.items?.map((item: any) => {
              if (item.id !== itemId) return item
              const entry = (item.scan_entries ?? []).find((e: any) => e.id === scanId)
              const removed = Number(entry?.cartons_scanned ?? 0)
              const newScanned = Math.max(0, Number(item.cartons_scanned) - removed)
              return {
                ...item,
                cartons_scanned: newScanned,
                status: newScanned === 0 ? 'PENDING' : newScanned < Number(item.cartons_ordered) ? 'IN_PROGRESS' : item.status,
                scan_entries: (item.scan_entries ?? []).filter((e: any) => e.id !== scanId),
              }
            }),
          })),
        }
      })
      return { prev, gdoId }
    },
    onError: (_e, _v, ctx: any) => {
      if (ctx?.prev) qc.setQueryData(['gdo', ctx.gdoId], ctx.prev)
    },
    onSettled: (_d, _e, v) => {
      qc.invalidateQueries({ queryKey: ['gdo', v.gdoId] })
      qc.invalidateQueries({ queryKey: ['manual-item-stock', v.gdoId, v.itemId] })
      // xóa scan hoàn tồn kho lại → làm mới tồn kho & gợi ý FEFO
      qc.invalidateQueries({ queryKey: ['inventory-entries'] })
      qc.invalidateQueries({ queryKey: ['inventory-summary'] })
      qc.invalidateQueries({ queryKey: ['item-inventory'] })
      qc.invalidateQueries({ queryKey: ['inventory-by-material'] })
    },
  })
}

export type ItemInventoryEntry = {
  id:                string
  pallet_code:       string
  cartons_remaining: number
  cartons_imported:  number
  location_code:     string | null
  production_date:   string | null
  import_date:       string | null
  pct_date:          number | null
  available:         number
  qa_status:         { id: string; code: string; name: string } | null
}

// Gợi ý vị trí lấy FEFO theo mã hàng của 1 chuyến (cột "Vị trí lấy" — thủ kho xem trên màn).
// Key prefix 'gdo' → realtime tự invalidate khi quét (reserve tồn đổi ⇒ gợi ý đổi).
// Dùng chung type PickSuggestion khai ở phần Bảng chuẩn bị hàng (bên dưới).
// `loose` = màn NHẶT LẺ (phần lẻ lấy bằng tay ⇒ ưu tiên VỊ TRÍ NHẶT LẺ giữ đúng lô). Trang Xuất kho
// để mặc định: lấy nguyên pallet thì không nên rút hàng khỏi kho lẻ.
export function useGdoPickSuggestions(gdoId: string | undefined, loose = false) {
  return useQuery({
    queryKey: ['gdo', 'pick-suggestions', gdoId, loose],
    queryFn: () => apiClient.get(`/wms/outbound/${gdoId}/pick-suggestions${loose ? '?loose=1' : ''}`)
      .then(r => r.data.data as Record<string, PickSuggestion[]>),
    enabled: !!gdoId,
  })
}

// ĐƯỜNG ĐI NHẶT LẺ (14/09): thứ tự ghé vị trí lấy từ cửa của chuyến (BFS trên Sơ đồ kho, cùng phép
// đo với vòng đi xe nâng). Key prefix 'gdo' → realtime tự làm mới khi quét / tồn đổi.
export interface LooseRouteMaterial {
  item_id: string; material_id: string; material_code: string | null; material_name: string | null
  units: MatUnits | null
  remaining_base: number          // còn lấy nhặt lẻ (BASE) — cùng công thức itemLooseProgress; BE đã lọc dòng = 0
  effective_base: number; scanned_base: number   // cần / đã lấy (BASE) — in "đã/cần" theo thùng
  pct_date: number | null; available: number
  // Ô đang giữ lô ĐÚNG THỨ TỰ khi ô đó KHÔNG phải vị trí nhặt lẻ ⇒ "nên fill xuống rồi hãy nhặt"
  // (cảnh báo; kho tích "bắt buộc đúng thứ tự" thì dòng nằm ở `unlocated` với reason NEED_FILL).
  need_fill_from?: string | null
  // Việc fill ấy ĐÃ CÓ LỆNH treo chưa (16/09) — có rồi thì màn nói "chờ hạ" thay vì giục ra lệnh
  fill_order_id?: string | null; fill_order_code?: string | null; fill_pending_base?: number
  rule_unset?: boolean            // dòng chưa chốt %Date — màn nói "chốt %Date trước" thay vì giục fill (ST-36)
  feed_pending_base?: number      // việc LOOSE_FEED (xe nâng) đang hạ xuống ô lẻ cho chính dòng này
}
/** Dòng đã lấy đủ phần lẻ — vẫn nằm cuối bảng lộ trình, gạch ngang (phòng bị quên) */
export interface LooseRouteDone {
  item_id: string; material_id: string | null; material_code: string | null; material_name: string | null
  units: MatUnits | null; effective_base: number; scanned_base: number; location_code: string | null
}
export interface LooseRouteStop {
  seq: number; location_id: string; location_code: string; is_pick_face: boolean
  dist_from_prev_cells: number | null   // quãng (ô lưới) từ điểm đứng trước; null = chưa có bản vẽ / không tới được
  materials: LooseRouteMaterial[]
}
export interface LooseRoute {
  routed: boolean; start_code: string | null; cell_m: number | null
  stops: LooseRouteStop[]
  unlocated: Array<{
    item_id: string; material_id: string | null; material_code: string | null; material_name: string | null
    units: MatUnits | null; remaining_base: number
    effective_base?: number; scanned_base?: number; rule_unset?: boolean; feed_pending_base?: number
    // NO_MATCH  = kho CÒN hàng mã này nhưng không pallet nào đạt mức %Date đã chốt trên dòng
    // NEED_FILL = kho tích "bắt buộc đúng thứ tự": lô đúng thứ tự đang trên kệ, phải fill xuống
    //             vị trí nhặt lẻ rồi mới nhặt được (services/loosePickFace.ts)
    reason?: 'NO_STOCK' | 'NO_MATCH' | 'NEED_FILL'
    fill_from?: string | null
    fill_order_id?: string | null; fill_order_code?: string | null; fill_pending_base?: number
  }>
  done: LooseRouteDone[]
}
export function useLooseRoute(gdoId: string | undefined) {
  return useQuery({
    queryKey: ['gdo', 'loose-route', gdoId],
    queryFn: () => apiClient.get(`/wms/directed/loose-route?gdo_id=${gdoId}`).then(r => r.data.data as LooseRoute),
    enabled: !!gdoId,
  })
}

export type CheckOutboundScanResult = {
  pallet_code:       string
  production_date:   string | null
  // Kiểm luân chuyển do BE tính (FE KHÔNG tự so ngày — xem frontend/src/utils/rotation.ts).
  // Optional: bundle FE mới có thể gặp BE cũ trong cửa sổ deploy.
  rotation?:         import('@/utils/rotation').RotationCheck
  available_cartons: number
  suggested_cartons: number
  // Vị trí phần còn lại (30/07): pallet đi không hết thì phải khai hàng dư nằm ở đâu
  inventory_entry_id?: string
  pallet_remaining?:   number
  location_id?:        string | null
  location_code?:      string | null
  warehouse_id?:       string | null
}

export function useConfirmLoosePickingItem() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ gdoId, itemId, employee_id }: { gdoId: string; itemId: string; employee_id?: string }) =>
      apiClient.post(`/wms/outbound/${gdoId}/items/${itemId}/confirm-loose`, { employee_id }).then(r => r.data.data),
    onSuccess: (_d, v) => {
      // confirm-loose giảm tồn InventoryEntry → làm mới cả tồn kho & list nhặt lẻ
      qc.invalidateQueries({ queryKey: ['gdo', v.gdoId] })
      qc.invalidateQueries({ queryKey: ['inventory-entries'] })
      qc.invalidateQueries({ queryKey: ['loosepicking'] }); qc.invalidateQueries({ queryKey: ['loosepicking-facets'] })
      qc.invalidateQueries({ queryKey: ['item-inventory'] })
      qc.invalidateQueries({ queryKey: ['inventory-by-material'] })
    },
  })
}

export function useCheckOutboundScan() {
  return useMutation({
    // loose_picking_mode BẮT BUỘC khai (15/12, OUT-15): GdoScanSheet chế độ nhặt lẻ từng quên cờ ⇒ BE coi là quét xuất thường,
    // chặn 'Chuyến chưa Bắt đầu' / FUTURE_DATE khi soạn hàng trước. Bắt buộc ở kiểu ⇒ caller mới quên là lỗi tsc.
    mutationFn: ({ gdoId, itemId, qr_code, loose_picking_mode }: { gdoId: string; itemId: string; qr_code: string; loose_picking_mode: boolean }) =>
      // timeout 12s (thay vì 30s mặc định): sóng kho chập chờn làm request treo —
      // fail sớm để flow quét chuyển sang hàng đợi offline, không bắt user đứng chờ
      // loose_picking_mode: chặn trùng CHỈ trong cùng chế độ (nhặt lẻ và Xuất quét được cùng pallet)
      apiClient.post(`/wms/outbound/${gdoId}/items/${itemId}/check-scan`, { qr_code, loose_picking_mode }, { timeout: 12000 }).then(r => r.data.data as CheckOutboundScanResult),
  })
}

export interface CheckScanResult {
  pallet_code: string
  production_date: string | null
  suggested_cartons: number
  outbound_cartons?: number | null
  will_merge?: boolean
  will_split?: boolean   // phiếu trả GIỮ QA + tem còn tồn ⇒ tách tem con giữ QA thay vì cộng dồn
  cartons_existing?: number
  existing_entry_id?: string
  merge_warning?: string
}

export function useCheckInboundScan() {
  return useMutation({
    mutationFn: ({ orderId, qr_code, location_id, stack_layer }: {
      orderId: string; qr_code: string; location_id: string; stack_layer: number
    }) =>
      // timeout 12s: sóng yếu → fail sớm, không treo camera 30s
      apiClient.post(`/wms/inbound-orders/${orderId}/check-scan`, { qr_code, location_id, stack_layer }, { timeout: 12000 })
        .then(r => r.data.data as CheckScanResult),
  })
}

export function useItemInventory(gdoId: string | undefined, itemId: string | undefined) {
  return useQuery({
    queryKey: ['item-inventory', gdoId, itemId],
    queryFn: async () => {
      const { data } = await apiClient.get(`/wms/outbound/${gdoId}/items/${itemId}/inventory`)
      return data.data as ItemInventoryEntry[]
    },
    enabled: !!gdoId && !!itemId,
    staleTime: 30_000,
  })
}

// Gợi ý vị trí lấy hàng FEFO (Bảng chuẩn bị hàng + cột "Vị trí lấy" trang chi tiết đơn).
export type PickSuggestion = { location_code: string | null; pct_date: number | null; available: number }

// Bảng chuẩn bị hàng — gom nhiều GDO. queryKey bắt đầu 'gdo' → OutboundItem/ScanEntry đổi
// tự invalidate (realtime trừ dần pallet cần chuẩn bị khi quét).
export type PrepareRow = {
  material_id: string | null; material_code: string; material_name: string | null
  cartons_ordered: number; cartons_scanned: number; cartons_remaining: number
  cartons_per_pallet: number; pallets_remaining: number; no_qr_tracking: boolean
  base_unit: string | null; entry_unit: string | null; units_per_carton: number | null
  suggestions: PickSuggestion[]
  /** Tổng tồn còn lấy được của mã ở MỌI vị trí (không chỉ hai vị trí gợi ý) */
  available_total: number
}
export type PrepareBoard = { rows: PrepareRow[]; total_cartons: number; total_pallets: number }

// Tồn kho theo mã hàng + kho (nút search tồn kho ở bảng chuẩn bị)
export function useInventoryByMaterial(materialId: string | null, warehouseId: string | undefined) {
  return useQuery({
    queryKey: ['inventory-by-material', materialId, warehouseId],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/outbound/inventory-by-material', {
        params: { material_id: materialId, warehouse_id: warehouseId || undefined },
      })
      return data.data as ItemInventoryEntry[]
    },
    enabled: !!materialId,
    staleTime: 15_000,
  })
}

export function usePrepareBoard(gdoIds: string[]) {
  const key = [...gdoIds].sort().join(',')
  return useQuery({
    queryKey: ['gdo', 'prepare', key],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/outbound/prepare', { params: { gdo_ids: key } })
      return data.data as PrepareBoard
    },
    enabled: gdoIds.length > 0,
    staleTime: 10_000,
  })
}

// STT chuẩn bị theo booking khung giờ — số DẪN XUẤT từ RPC booking_sequence
// (kho, ngày, chiều) → 1,2,3… theo (khung giờ, giờ đặt). Đổi/hủy booking là số tự cập nhật.
export type BookingSeqRow = {
  warehouse_id: string; date: string; direction: 'OUTBOUND' | 'INBOUND'; stt: number
  order_code: string; license_plate: string | null; time_from: string; time_to: string
}
export function useBookingSequence(warehouseId: string | null | undefined, dateFrom: string | null | undefined, dateTo: string | null | undefined) {
  return useQuery({
    queryKey: ['booking-sequence', warehouseId ?? '', dateFrom, dateTo],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/outbound/booking-sequence', {
        params: { warehouse_id: warehouseId || undefined, date_from: dateFrom, date_to: dateTo },
      })
      return data.data as BookingSeqRow[]
    },
    enabled: !!dateFrom && !!dateTo,
    staleTime: 15_000,
  })
}

// Cảnh báo thiếu tồn theo (kho, ngày giao) — level 1: tồn thiếu nhưng tồn + KH nhập đủ
// (push hàng về đúng KH); level 2: tồn + KH nhập vẫn thiếu. Chỉ trả mã có cảnh báo.
export type OutboundShortage = { material_id: string; demand: number; available: number; planned: number; level: 1 | 2 }
export function useOutboundShortages(warehouseId: string | null | undefined, date: string | null | undefined) {
  return useQuery({
    queryKey: ['outbound-shortages', warehouseId, date],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/outbound/shortages', {
        params: { warehouse_id: warehouseId, date },
      })
      return data.data as OutboundShortage[]
    },
    enabled: !!warehouseId && !!date,
    staleTime: 15_000,
  })
}

export function useManualItemStock(gdoId: string | undefined, itemId: string | undefined) {
  return useQuery({
    queryKey: ['manual-item-stock', gdoId, itemId],
    queryFn: async () => {
      const { data } = await apiClient.get(`/wms/outbound/${gdoId}/items/${itemId}/manual-stock`)
      return data.data as { cartons_imported: number; cartons_remaining: number; cartons_ordered: number; cartons_scanned: number; inventory_mode: string | null; has_pool: boolean; pool_by_date?: boolean; date_pools?: { production_date: string | null; cartons_remaining: number }[] }
    },
    enabled: !!gdoId && !!itemId,
    staleTime: 0,
  })
}

export function useInventoryEntry(id?: string | null) {
  return useQuery({
    queryKey: ['inventory-entry', id],
    enabled: !!id,
    queryFn: async () => {
      const { data } = await apiClient.get(`/wms/inventory/${id}`)
      return data.data as InventoryEntry
    },
    staleTime: 60_000,
  })
}

export function useAssignGDO() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, assigned_by }: { id: string; assigned_by?: string }) =>
      apiClient.post(`/wms/outbound/${id}/assign`, { assigned_by }).then(r => r.data.data),
    onMutate: async ({ id }) => {
      await qc.cancelQueries({ queryKey: ['gdo', id] })
      const prev = qc.getQueryData(['gdo', id])
      qc.setQueryData(['gdo', id], (old: any) => old ? { ...old, assigned_at: new Date().toISOString() } : old)
      return { prev, id }
    },
    onError: (_, __, ctx: any) => ctx && qc.setQueryData(['gdo', ctx.id], ctx.prev),
    onSettled: (_, __, { id }) => {
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['gdo', id] })
    },
  })
}

export function useStartGDO() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: {
      id: string; license_plate?: string; container_number?: string
      exporter_name?: string; loader_name?: string
      // Một chuyến giao được NHIỀU lái xe nâng ⇒ gửi `forklift_driver_ids`. Cột số ít
      // `forklift_driver_id` là dạng CŨ, BE chỉ dùng khi không có mảng — gửi nó là tự cắt
      // danh sách còn một người (xem ghi chú ở StartDialog/EditTransportDialog).
      forklift_driver_ids?: string[]; forklift_driver_names?: string
      gate_registration_id?: string | null; allow_shared_gate?: boolean
      dock_location_id?: string | null   // cửa xuất (bắt buộc khi kho có cửa trên Sơ đồ kho — BE 422 DOCK_REQUIRED/DOCK_FULL)
      // 2 rule cổng/cân per kho: KHÔNG có cờ bỏ qua nào ở đây — miễn trừ duy nhất là duyệt
      // trước trên chuyến (useWaiveWeighGDO, quyền outbound.weigh_waive)
    }) => apiClient.post(`/wms/outbound/${id}/start`, body).then(r => r.data.data),
    onMutate: async ({ id }) => {
      await qc.cancelQueries({ queryKey: ['gdo', id] })
      const prev = qc.getQueryData(['gdo', id])
      qc.setQueryData(['gdo', id], (old: any) => old ? { ...old, started_at: new Date().toISOString(), status: 'IN_PROGRESS' } : old)
      return { prev, id }
    },
    onError: (_, __, ctx: any) => ctx && qc.setQueryData(['gdo', ctx.id], ctx.prev),
    onSettled: (_, __, { id }) => {
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['gdo', id] })
    },
  })
}

// ── Cửa xuất có sức chứa xe (09/09) ──
// Tình trạng cửa của kho: 1 RPC. Nuôi ô chọn cửa lúc Bắt đầu / Sửa xe và lớp phủ Cửa trên Sơ đồ kho.
// Realtime: GroupDeliveryOrder + Location đổi → key 'outbound-docks' tự invalidate (realtimeEvents.ts).
export function useWarehouseDocks(warehouseId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: ['outbound-docks', warehouseId],
    enabled: !!warehouseId && enabled,
    staleTime: 15_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/outbound/docks', { params: { warehouse_id: warehouseId } })
      return data.data as DockStatus[]
    },
  })
}
// ─── VIỆC CẦN LÀM (Directed Work 1c, 10/09) ────────────────────────────────────────────────────
export function useDirectedBoard(
  warehouseId: string | null | undefined,
  mode: 'LOWER' | 'MOVE' | 'SCAN',
  opts: { gdoId?: string | null; driverId?: string | null; enabled?: boolean } = {},
) {
  const { gdoId = null, driverId = null, enabled = true } = opts
  return useQuery({
    queryKey: ['directed-board', warehouseId, mode, gdoId, driverId],
    // Bảng "Sắp quét" vô nghĩa nếu chưa chọn chuyến — đừng gọi để nhận 400
    enabled: !!warehouseId && enabled && (mode !== 'SCAN' || !!gdoId),
    staleTime: 10_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/directed/board', {
        params: { warehouse_id: warehouseId, mode, ...(gdoId ? { gdo_id: gdoId } : {}), ...(driverId ? { driver_id: driverId } : {}) },
      })
      return data.data as DirectedBoard
    },
  })
}

/** Nút "✓ Xong" — gửi CẢ NHÓM việc của một vị trí trong một lần bấm. BOTH = "Hạ & đưa ra" (kho không xe hạ riêng). */
export function useConfirmTasks() {
  const qc = useQueryClient()
  return useMutation({
    // restore: hoàn tác việc NHẶT LẺ và ghi pallet lại về ô cũ (chỉ khi người bấm xác nhận hàng chưa đưa xuống)
    mutationFn: (body: { task_ids: string[]; stage: 'LOWER' | 'MOVE' | 'BOTH'; undo?: boolean; restore?: boolean }) =>
      apiClient.post('/wms/directed/tasks/confirm', body).then(r => r.data.data as { changed: number; moved_pallets: number }),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['directed-board'] })
      qc.invalidateQueries({ queryKey: ['gdo'] })
      qc.invalidateQueries({ queryKey: ['inventory'] })   // LOOSE_FEED chuyển pallet thật trong tồn
    },
  })
}

/** Nút "Nhận" việc chung (12/09) — khoá mềm 10 phút, không chặn người khác bấm ✓ Xong. */
export function useClaimTasks() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { task_ids: string[]; undo?: boolean }) =>
      apiClient.post('/wms/directed/tasks/claim', body).then(r => r.data.data as { changed: number; held_by: string | null }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['directed-board'] }),
  })
}

/** Hộp việc theo người (đợt C) — whId null = mọi kho trong phạm vi (badge bottom-nav). */
export function useWorkInbox(whId: string | null, enabled = true) {
  return useQuery({
    queryKey: ['work-inbox', whId ?? ''],
    enabled,
    staleTime: 20_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/directed/inbox', { params: whId ? { warehouse_id: whId } : {} })
      return data.data as WorkInbox
    },
  })
}

/** Góc nhìn giám sát Việc cần làm (quyền replan): ai đang làm · chờ hạ lâu nhất · % làm đúng kế hoạch. */
export function useDirectedSupervision(whId: string | null | undefined, days = 7, enabled = true) {
  return useQuery({
    queryKey: ['directed-supervision', whId, days],
    enabled: enabled && !!whId,
    staleTime: 30_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/directed/supervision', { params: { warehouse_id: whId, days } })
      return data.data as DirectedSupervision
    },
  })
}

export function useReplanGdo() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (gdoId: string) =>
      apiClient.post(`/wms/directed/gdos/${gdoId}/replan`, {}).then(r => r.data.data as { created: number; cancelled: number; unset_items: number; warning: string | null }),
    onSettled: (_d, _e, gdoId) => {
      qc.invalidateQueries({ queryKey: ['directed-board'] })
      qc.invalidateQueries({ queryKey: ['gdo', gdoId] })
    },
  })
}

/** Chốt %Date HÀNG LOẠT — nhiều dòng, nhiều chuyến, lưu một lần. `rule: null` = xoá chốt. */
/** Màn "Chốt %Date": MỌI dòng hàng của MỌI chuyến trong khoảng ngày — nv SAP soi cả ngày một lượt. */
export interface DateRuleLine {
  item_id: string; gdo_id: string; group_code: string | null; license_plate: string | null
  delivery_date: string; gdo_status: string
  warehouse_id: string | null; warehouse_name: string | null; warehouse_type: string | null
  delivery_code: string | null; distributor_name: string | null
  material_id: string | null; material_code: string | null; material_name: string | null
  units_per_carton: number | null; base_unit: string | null; entry_unit: string | null
  cartons_ordered: number; cartons_scanned: number; remaining: number
  header_text: string | null; batch_required: string | null; date_required: number | null
  date_rule: DateRule | null; is_set: boolean
  // Khách hàng / Kênh + nguồn quy tắc (11/09) — để biết con số trước mặt là quyết định của AI
  shipto_party: string | null; customer_name: string | null; channel: string | null
  customer_known: boolean; customer_has_channel: boolean
  source: 'MANUAL' | 'CUSTOMER' | 'CHANNEL' | 'SYSTEM' | 'SAP' | null
  review: 'NO_STOCK' | 'BELOW_MASTER' | null
  reason: 'NO_SHELF_LIFE' | null
  // Loại hàng của MÃ + hạn dùng khai ở danh mục (đợt 2) — trục thứ hai của mức
  material_category: string | null; shelf_life_days: number | null
  rule_kind: string | null
}
export function useDateRuleLines(p: {
  from: string; to: string; warehouseId?: string; state?: string; search?: string
  source?: string[]; matCategory?: string[]; kind?: string[]; channel?: string[]; page: number; pageSize: number
}) {
  return useQuery({
    queryKey: ['date-rule-lines', p],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/outbound/date-rule-lines', {
        params: {
          date_from: p.from, date_to: p.to,
          warehouse_id: p.warehouseId || undefined,
          state: p.state || undefined,
          search: p.search || undefined,
          source: p.source?.length ? p.source.join(',') : undefined,
          material_category: p.matCategory?.length ? p.matCategory.join(',') : undefined,
          kind: p.kind?.length ? p.kind.join(',') : undefined,
          channel: p.channel?.length ? p.channel.join(',') : undefined,
          page: p.page, page_size: p.pageSize,
        },
      })
      return data.data as {
        rows: DateRuleLine[]; total: number; page: number; page_size: number
        summary: { lines: number; set: number; unset: number; with_note: number; trips: number
                   review: number; no_channel: number; no_shelf_life: number }
      }
    },
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  })
}

/**
 * Loại hàng khai được quy định date — kèm số mã CÓ khai hạn dùng để màn khai làm MỜ đúng loại
 * không đo được date (đo 11/09: PM01 = 0/888 mã) thay vì im lặng bỏ.
 */
export interface DateRuleCategory {
  value: string; label: string; materials: number; with_shelf_life: number; measurable: boolean
  // Khoảng hạn dùng thật của loại này — để màn khai quy đổi SỐNG ("≥ 60 % ≈ còn 27–36 ngày")
  min_shelf_life: number | null; max_shelf_life: number | null
}
export function useDateRuleCategories() {
  return useQuery({
    queryKey: ['date-rule-categories'],
    queryFn: async () => (await apiClient.get('/masterdata/date-rules/categories')).data.data as DateRuleCategory[],
    staleTime: 300_000,
  })
}

/** Hỏi TRƯỚC khi chốt: mức %Date đang gõ còn tồn nào đạt không (một lời gọi cho cả bảng). */
export interface DateRuleStockPart { ok: boolean; qty_base: number; matched_base: number; matched_pallets: number }
export interface DateRuleStock {
  item_id: string; ok: boolean
  matched_base: number; matched_pallets: number; total_base: number
  held_pallets: number        // pallet còn hàng nhưng QA đang giữ — lời khuyên là "gỡ QA", không phải "đổi mức"
  best_pct: number | null; need_base: number
  parts?: DateRuleStockPart[]
  // Tranh chấp giữa các đơn cùng mã · cùng kho · cùng ngày xuất (14/09) — máy nói ra, người chốt chia
  competing_lines?: number; competing_base?: number; rule_pool_base?: number
}
const DATE_RULE_CHUNK = 400   // trần BE = 500 dòng / lượt (MAX_DATE_CHECK)
const chunksOf = <T,>(list: T[], n: number): T[][] => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n))

export function useCheckDateRule(rules: Array<{ item_id: string; rule: DateRule }>, enabled: boolean) {
  return useQuery({
    queryKey: ['date-rule-check', JSON.stringify(rules)],
    // Máy chủ nhận tối đa 500 dòng một lượt — màn Quy định date chọn được cả nghìn dòng (OUT-22: trước đây vượt là lỗi 400, cảnh báo tồn tắt lặng lẽ)
    queryFn: async () => (await Promise.all(chunksOf(rules, DATE_RULE_CHUNK).map(part =>
      apiClient.post('/wms/outbound/items/date-rule/check', { rules: part }).then(r => r.data.data as DateRuleStock[])))).flat(),
    enabled: enabled && rules.length > 0,
    staleTime: 15_000,
  })
}

export function useSetItemsDateRule() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (body: { item_ids: string[]; rule: DateRule | null }) => {
      const sum = { updated: 0, trips_replanned: 0 }
      for (const part of chunksOf(body.item_ids, DATE_RULE_CHUNK)) {
        const r = (await apiClient.patch('/wms/outbound/items/date-rule', { item_ids: part, rule: body.rule })).data.data as typeof sum
        sum.updated += r.updated ?? 0; sum.trips_replanned += r.trips_replanned ?? 0
      }
      return sum
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['directed-board'] })
      qc.invalidateQueries({ queryKey: ['gdo'] })
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['outbound-prepare'] })
      // Chính màn "Chốt %Date" — thiếu key này thì chốt xong bảng vẫn ghi "Chưa chốt" (đo trên
      // Preview 10/09), người chốt tưởng mình bấm hụt và chốt lại lần nữa.
      qc.invalidateQueries({ queryKey: ['date-rule-lines'] })
    },
  })
}

// ─── KHÁCH HÀNG / NƠI NHẬN + KÊNH (11/09) — master data nuôi %Date tự động ────────────────────
/** Một dòng mức: loại hàng (null = mọi loại còn lại) + quy tắc. Bảng `date_rule_master`. */
export interface MasterRuleRow { id?: string; category: string | null; rule: DateRule }
export interface Customer {
  id: string; ship_to_code: string; name: string; channel: string | null
  warehouse_id: string | null
  is_active: boolean; auto_created: boolean; note: string | null
  /** 27/09: dòng xe (vehicle_model.id) khách được vào theo Loại kho {"*": [...], FG02: [...]} — khoá vắng = theo kênh */
  dispatch_vehicles?: Record<string, string[]>
  /** 28/09 (không tự ép — config hết): đi xe riêng khi điều vận (mặc định tắt) · số khách tối đa cùng xe (null = không giới hạn, theo kênh) */
  dispatch_separate?: boolean
  max_customers_per_trip?: number | null
  /** 04/10: số khách tối đa cùng xe THEO LOẠI KHO {FG01: 1, FG02: 4} — loại không khai ⇒ số chung ⇒ kênh */
  max_customers_by_category?: Record<string, number>
  /** 03/10 tối: khách TRUNG CHUYỂN — đơn của khách vào mảng Trung chuyển trên bàn điều vận (còn lại = Bán hàng) */
  dispatch_transfer?: boolean
  /** Địa chỉ + phường + vùng từ ZSD02 (22/09) */
  address?: string | null; ward_code?: string | null; region_code?: string | null; region_name?: string | null
  /** 01/10: toạ độ điểm giao — nguồn MANUAL (chấm bản đồ) · GPS (điện thoại tại chỗ) · GOONG (máy định vị); null = chưa định vị */
  geo_lat?: number | null; geo_lng?: number | null; geo_source?: CustomerGeoSource | null
  geo_accuracy_m?: number | null; geo_address?: string | null; geo_at?: string | null; geo_by?: string | null
  created_at: string; updated_at: string; created_by: string | null; updated_by: string | null
  // Mức của CHÍNH khách này, và mức của KÊNH khách thuộc về (chỉ để hiện "đang thừa hưởng gì")
  rules: MasterRuleRow[]
  channel_rules: MasterRuleRow[]
}
// OSM (02/10): máy định vị OpenStreetMap miễn phí — ghim ở TÂM PHƯỜNG/XÃ theo địa chỉ, không tới số nhà
export type CustomerGeoSource = 'MANUAL' | 'GPS' | 'GOONG' | 'OSM'
export const GEO_SOURCE_VI: Record<CustomerGeoSource, string> = { MANUAL: 'Chấm tay', GPS: 'GPS tại chỗ', GOONG: 'Máy định vị', OSM: 'Máy · phường/xã' }
/** Trạng thái máy định vị / máy đo km (BE services/geo geoProviderStatus) */
export interface GeoProviderStatus {
  provider: 'goong' | 'osm' | 'none'; configured: string
  ready: boolean; matrix: boolean; precision: 'exact' | 'ward' | null
  reason: string | null; matrix_reason: string | null
}
/** Toạ độ của một khách (cột trên dòng Customer) */
export type CustomerGeo = Pick<Customer, 'id' | 'ship_to_code' | 'name' | 'address' | 'geo_lat' | 'geo_lng' | 'geo_source' | 'geo_accuracy_m' | 'geo_address' | 'geo_at' | 'geo_by'>
export function useCustomerGeoStatus(enabled = true) {
  return useQuery({
    queryKey: ['customer-geo-status'],
    queryFn: async () => (await apiClient.get('/masterdata/customers/geo-status')).data.data as {
      total_active: number; located: number; remaining: number; untried: number; by_source: Record<string, number>
      provider: GeoProviderStatus
    },
    enabled, staleTime: 30_000,
  })
}
/** Chấm tay / GPS / xoá ghim — quyền customers.locate (riêng, không đi ké edit) */
export function useSetCustomerLocation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string } & ({ lat: number; lng: number; source: 'MANUAL' | 'GPS'; accuracy_m?: number | null } | { lat: null; lng: null })) =>
      apiClient.patch(`/masterdata/customers/${id}/location`, body).then(r => r.data.data as CustomerGeo),
    onSettled: () => { invalidateCustomers(qc); qc.invalidateQueries({ queryKey: ['customer-geo-status'] }); qc.invalidateQueries({ queryKey: ['dispatch-plan-geo'] }) },
  })
}
/** Máy định vị hàng loạt (quyền customers.geocode) — mỗi lượt tối đa 100 khách, trả `remaining` để bấm tiếp */
export function useGeocodeCustomers() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { ids?: string[]; limit?: number } = {}) => apiClient.post('/masterdata/customers/geocode', body).then(r => r.data.data as {
      done: { id: string; ship_to_code: string; lat: number; lng: number }[]; failed: { id: string; ship_to_code: string; reason: string }[]; remaining: number
      untried: number; provider: string; precision: 'exact' | 'ward' | null; stopped_at_deadline: boolean
    }),
    onSettled: () => { invalidateCustomers(qc); qc.invalidateQueries({ queryKey: ['customer-geo-status'] }); qc.invalidateQueries({ queryKey: ['dispatch-plan-geo'] }) },
  })
}
/** Toạ độ khách của một kế hoạch điều vận (tab Bản đồ) — chỉ đọc cột geo_* của Customer, không gọi dịch vụ ngoài */
/** km từ kho tới khách — GOONG = đã đo đường bộ · HAVERSINE = ước lượng chim bay × 1,3 (chưa đo) */
export interface GeoDist { km: number; minutes: number | null; source: 'GOONG' | 'HAVERSINE' }
export interface DispatchPlanGeoCustomer { ship_to_code: string; name: string; geo_lat: number | null; geo_lng: number | null; geo_source: CustomerGeoSource | null; geo_accuracy_m: number | null; from_wh: GeoDist | null }
export interface DispatchPlanGeo {
  warehouse: { id: string; code: string; name: string; geo_lat: number | null; geo_lng: number | null; geo_source: CustomerGeoSource | null } | null
  customers: DispatchPlanGeoCustomer[]
  /** cặp (kho→khách, khách↔khách gần nhau) CHƯA có số đo + máy đo có sẵn sàng không */
  measure: { pending: number; provider: GeoProviderStatus }
}
export function useDispatchPlanGeo(planId: string | null | undefined) {
  return useQuery({
    queryKey: ['dispatch-plan-geo', planId],
    queryFn: async () => (await apiClient.get(`/tms/dispatch/plans/${planId}/geo`)).data.data as DispatchPlanGeo,
    enabled: !!planId, staleTime: 60_000,
  })
}
/** Đo km đường bộ (Goong) cho kế hoạch, ghi sổ — quyền dispatch.plan; 422 GEO_NOT_CONFIGURED / WAREHOUSE_NOT_LOCATED nói thẳng lý do */
export function useMeasurePlanGeo() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (planId: string) => apiClient.post(`/tms/dispatch/plans/${planId}/geo/measure`).then(r => r.data.data as { measured: number; failed: number; calls: number; stopped_at_limit: boolean; pending: number; located: number; unlocated: number }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['dispatch-plan-geo'] }),
  })
}
/** Bản đồ theo KHÁCH HÀNG (02/10): hạng pallet SAP đã xuất trong kênh của kho × N ngày (RPC dispatch_customer_rank) */
export interface DispatchCustomerRank {
  ship_to_code: string; name: string | null; channel: string | null; is_active: boolean | null
  geo_lat: number | null; geo_lng: number | null; geo_source: CustomerGeoSource | null; region_name: string | null; ward_code: string | null
  pallets: number; tons: number; ods: number; last_date: string | null; rank_in_channel: number; rank_all: number
}
export type CustomersMapDays = 7 | 30 | 90 | 180
export function useDispatchCustomersMap(warehouseId: string | null | undefined, days: CustomersMapDays, enabled = true) {
  return useQuery({
    queryKey: ['dispatch-customers-map', warehouseId, days],
    queryFn: async () => (await apiClient.get('/tms/dispatch/customers-map', { params: { warehouse_id: warehouseId, days } })).data.data as {
      warehouse: { id: string; name: string; sap_plant: string | null }; from: string | null; to: string | null; days: number; rows: DispatchCustomerRank[]
    },
    enabled: enabled && !!warehouseId, staleTime: 120_000,
  })
}
/** Máy định vị kho từ địa chỉ (02/10) — 409 HUMAN_PIN khi kho đã có ghim do người, 422 khi máy tắt / không thấy */
export function useGeocodeWarehouse() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.post(`/masterdata/warehouses/${id}/geocode`).then(r => r.data.data as { id: string; geo_lat: number; geo_lng: number; geo_source: CustomerGeoSource; precision: 'exact' | 'ward'; formatted: string | null }),
    onSettled: () => { qc.invalidateQueries({ queryKey: ['warehouses'] }); qc.invalidateQueries({ queryKey: ['dispatch-plan-geo'] }) },
  })
}
/** Ghim kho (Cài đặt WMS → Kho) — quyền wms_settings.manage_warehouse */
export function useSetWarehouseLocation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string } & ({ lat: number; lng: number; source: 'MANUAL' | 'GPS'; accuracy_m?: number | null } | { lat: null; lng: null })) =>
      apiClient.patch(`/masterdata/warehouses/${id}/location`, body).then(r => r.data.data as { id: string; geo_lat: number | null; geo_lng: number | null; geo_source: CustomerGeoSource | null }),
    onSettled: () => { qc.invalidateQueries({ queryKey: ['warehouses'] }); qc.invalidateQueries({ queryKey: ['dispatch-plan-geo'] }) },
  })
}
export interface CustomerFilters {
  search?: string; channel?: string[]; hasChannel?: '' | '1' | '0'
  warehouseId?: string; active?: '' | '1' | '0'; hasRule?: '' | '1' | '0'
  page: number; pageSize: number
}
export function useCustomers(f: CustomerFilters) {
  return useQuery({
    queryKey: ['customers', f],
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/customers', {
        params: {
          search: f.search || undefined,
          channel: f.channel?.length ? f.channel.join(',') : undefined,
          has_channel: f.hasChannel || undefined,
          warehouse_id: f.warehouseId || undefined,
          active: f.active || undefined,
          has_rule: f.hasRule || undefined,
          page: f.page, page_size: f.pageSize,
        },
      })
      return data.data as {
        rows: Customer[]; total: number; page: number; page_size: number
        summary: { total: number; no_channel: number; with_warehouse: number; auto_created: number
                   inactive: number; no_rule: number }
      }
    },
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  })
}

export interface CustomerChannel {
  id: string; value: string; label: string; rules: MasterRuleRow[]; sort_order: number | null; customers: number
  /** 27/09: dòng xe MẶC ĐỊNH của kênh theo Loại kho — khách không khai riêng thì theo đây */
  dispatch_vehicles?: Record<string, string[]>
  /** 28/09: mã kênh SAP (10 = General Trade…) — khách chưa có kênh được tự điền kênh này lúc nạp ZSD02; null = gán tay (vd BHX) */
  sap_dist_channel?: string | null
  /** 28/09: số khách tối đa cùng xe mặc định của kênh (khách khai riêng thì thắng); null = không giới hạn */
  max_customers_per_trip?: number | null
  /** 04/10: số khách tối đa cùng xe của kênh THEO LOẠI KHO {FG01: 1, FG02: 4} */
  max_customers_by_category?: Record<string, number>
  /** 04/10: kênh Trung chuyển — khách của kênh vào mảng Trung chuyển trên bàn điều vận (khách tick riêng cũng được) */
  dispatch_transfer?: boolean
}
export function useCustomerChannels() {
  return useQuery({
    queryKey: ['customer-channels'],
    queryFn: async () => (await apiClient.get('/masterdata/customer-channels')).data.data as CustomerChannel[],
    staleTime: 60_000,
  })
}

/** Ứng viên nạp danh mục — mã ship-to đã thấy trong VL06O hoặc trên chuyến. */
export interface CustomerCandidate {
  ship_to_code: string; name: string; erp_lines: number; trips: number; last_date: string | null
  exists_already: boolean; current_name: string | null; current_channel: string | null
  current_warehouse_id: string | null
  // GỢI Ý kho khớp (20260911h): 44/102 mã ship-to chờ nạp chính là kho đã có trong danh mục Kho.
  // `match_by`: CODE = trùng mã kho · SHIPTO = nằm trong ship-to phụ của kho · NAME = trùng TÊN
  // và tên đó duy nhất trong danh mục (khớp tên thì người nạp nên liếc lại trước khi tick).
  wh_id: string | null; wh_code: string | null; wh_name: string | null
  wh_mode: string | null; match_by: 'CODE' | 'SHIPTO' | 'NAME' | null
}
export function useCustomerSeedCandidates(enabled: boolean) {
  return useQuery({
    queryKey: ['customer-seed-candidates'],
    queryFn: async () => (await apiClient.get('/masterdata/customers/seed-candidates')).data.data as
      { rows: CustomerCandidate[]; total: number; new_count: number; days: number },
    enabled,
    staleTime: 60_000,
  })
}

const invalidateCustomers = (qc: ReturnType<typeof useQueryClient>) => {
  qc.invalidateQueries({ queryKey: ['customers'] })
  qc.invalidateQueries({ queryKey: ['customer-channels'] })
  qc.invalidateQueries({ queryKey: ['customer-seed-candidates'] })
  // Màn Chốt %Date hiện tên khách + kênh của từng dòng — đổi danh mục là bảng đó phải đổi theo
  qc.invalidateQueries({ queryKey: ['date-rule-lines'] })
}

export type CustomerPatch = Partial<Pick<Customer, 'ship_to_code' | 'name' | 'channel' | 'warehouse_id' | 'is_active' | 'note' | 'dispatch_vehicles' | 'dispatch_separate' | 'max_customers_per_trip' | 'max_customers_by_category' | 'dispatch_transfer'>>
/** Thao tác hàng loạt "kiểu đi cho MỘT Loại kho" — gộp vào bảng kiểu đi từng khách (mode null = về kiểu chung). */
export type CustomerBulkPatch = CustomerPatch
  /** 27/09: dòng xe được vào cho MỘT khoá Loại kho (null = mọi loại) — Thay / Thêm / Bớt / Về theo kênh */
  | { dispatch_vehicles: { category: string | null; mode: 'SET' | 'ADD' | 'REMOVE' | 'CLEAR'; vehicle_model_ids: string[] } }
export function useSaveCustomer() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: CustomerPatch & { id?: string }) =>
      (id ? apiClient.put(`/masterdata/customers/${id}`, body) : apiClient.post('/masterdata/customers', body))
        .then(r => r.data.data as Customer),
    onSettled: () => invalidateCustomers(qc),
  })
}
export function useDeactivateCustomer() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/masterdata/customers/${id}`).then(r => r.data.data as Customer),
    onSettled: () => invalidateCustomers(qc),
  })
}
/** Thao tác hàng loạt: `ids` (dòng đã tick) HOẶC `filter` (chọn tất cả theo bộ lọc) — không cả hai. */
export function useBulkUpdateCustomers() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { ids?: string[]; filter?: Record<string, unknown>; patch: CustomerBulkPatch }) =>
      apiClient.patch('/masterdata/customers/bulk', body).then(r => r.data.data as { updated: number }),
    onSettled: () => invalidateCustomers(qc),
  })
}
export function useSeedCustomers() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ rows, preflight }: {
      rows: { ship_to_code: string; name: string; warehouse_id?: string | null }[]; preflight?: boolean
    }) =>
      apiClient.post(`/masterdata/customers/seed${preflight ? '?preflight=1' : ''}`, { rows })
        .then(r => r.data.data as { created?: number; skipped?: number; linked?: number } & Partial<UploadPreflight>),
    onSettled: () => invalidateCustomers(qc),
  })
}
/**
 * THAY TRỌN bộ mức của MỘT khách / MỘT kênh. Thay trọn chứ không sửa lẻ vì màn khai là một BẢNG
 * nhỏ: người dùng thêm/xoá/sửa dòng rồi bấm Lưu một lần — sửa lẻ thì ca "xoá dòng chưa kịp gửi"
 * sẽ để lại mức cũ đang chạy mà người khai tưởng đã bỏ.
 */
export function useSaveDateRules() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ scope, key, rules }: {
      scope: 'CUSTOMER' | 'CHANNEL'; key: string
      rules: Array<{ category: string | null; kind: string; value?: string | number | null }>
    }) => apiClient.put(`/masterdata/date-rules/${scope}/${encodeURIComponent(key)}`, { rules })
      .then(r => r.data.data as { rules: MasterRuleRow[]; date_rule_applied?: DateRuleApplied }),
    // Lưu mức xong BE đã áp ngay cho đơn đang mở (12/09) → làm mới cả màn Quy định date và bảng việc
    onSettled: () => { invalidateCustomers(qc); invalidateAfterDateRule(qc) },
  })
}

/** Sau khi đổi cấu hình %Date: dòng hàng của đơn đang mở đã bị ghi lại, mọi màn đọc nó phải nạp lại. */
function invalidateAfterDateRule(qc: ReturnType<typeof useQueryClient>) {
  for (const k of [['date-rule-lines'], ['gdo'], ['gdos'], ['gdos-paged'], ['directed-board'], ['work-inbox']])
    qc.invalidateQueries({ queryKey: k })
}

/** Đặt MỘT mức (một loại hàng) cho NHIỀU khách — đường khai chính cho lần đầu. */
export function useBulkSetDateRule() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: {
      ids?: string[]; filter?: Record<string, unknown>
      category: string | null; kind?: string | null; value?: string | number | null
    }) => apiClient.patch('/masterdata/customers/bulk-rule', body)
      .then(r => r.data.data as { updated: number; cleared: boolean; date_rule_applied?: DateRuleApplied }),
    onSettled: () => { invalidateCustomers(qc); invalidateAfterDateRule(qc) },
  })
}

export function useUpdateCustomerChannel() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; label?: string; dispatch_vehicles?: Record<string, string[]>; sap_dist_channel?: string | null; max_customers_per_trip?: number | null; max_customers_by_category?: Record<string, number>; dispatch_transfer?: boolean }) =>
      apiClient.put(`/masterdata/customer-channels/${id}`, body).then(r => r.data.data),
    onSettled: () => { invalidateCustomers(qc); invalidateAfterDateRule(qc) },
  })
}
/** Thêm kênh (28/09) — kể cả kênh không có trên SAP (vd Bách hoá xanh). */
export function useCreateCustomerChannel() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { value: string; label: string; sap_dist_channel?: string | null }) =>
      apiClient.post('/masterdata/customer-channels', body).then(r => r.data.data),
    onSettled: () => invalidateCustomers(qc),
  })
}

/**
 * ÁP LẠI %DATE THEO MASTER cho đơn đang mở. Từ 12/09 đổi cấu hình đã tự áp ngay, nên nút này còn
 * dùng cho KHOẢNG NGÀY ngoài cửa sổ tự động và cho lần chạy lại sau khi tồn kho đổi — 2 pha:
 * `preflight` đếm trước, người xem rồi mới bấm Xác nhận.
 */
export interface ApplyMasterResult {
  scanned: number; applied: number; cleared: number; kept_manual: number; updated: number; trips_replanned: number
}
export function useApplyDateRuleMaster() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ preflight, ...body }: { from: string; to: string; warehouse_id?: string; preflight?: boolean }) =>
      apiClient.post(`/wms/outbound/items/date-rule/apply-master${preflight ? '?preflight=1' : ''}`, body)
        .then(r => r.data.data as ApplyMasterResult & Partial<UploadPreflight>),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['date-rule-lines'] })
      qc.invalidateQueries({ queryKey: ['gdo'] })
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['directed-board'] })
    },
  })
}

export function useUpdateTransport() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: {
      id: string; license_plate?: string; container_number?: string   // biển TÙY CHỌN khi chuyến đã duyệt bỏ qua cổng (giao lẻ)
      exporter_name?: string; loader_name?: string
      // Như useStartGDO: gửi MẢNG, đừng gửi cột số ít (sẽ cắt danh sách còn một người).
      forklift_driver_ids?: string[]; forklift_driver_names?: string
      gate_registration_id?: string | null; allow_shared_gate?: boolean
      dock_location_id?: string   // đổi cửa đi CÙNG lượt lưu: kiểm hết rồi mới ghi, không còn cửa đã đổi mà thông tin xe bị từ chối
    }) => apiClient.patch(`/wms/outbound/${id}/transport`, body).then(r => r.data.data as GDO),
    onSuccess: (data, { id }) => {
      qc.setQueryData(['gdo', id], data)
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['outbound-docks'] })
    },
  })
}

function makeUndoGDOMutation(path: string, optimisticFn?: (old: any) => any, extraInvalidate?: string[][]) {
  return function() {
    const qc = useQueryClient()
    return useMutation({
      mutationFn: (id: string) => apiClient.post(`/wms/outbound/${id}/${path}`).then(r => r.data.data),
      onMutate: async (id: string) => {
        if (!optimisticFn) return
        await qc.cancelQueries({ queryKey: ['gdo', id] })
        const prev = qc.getQueryData(['gdo', id])
        qc.setQueryData(['gdo', id], (old: any) => old ? optimisticFn(old) : old)
        return { prev, id }
      },
      onError: (_, _id, ctx: any) => ctx?.prev && qc.setQueryData(['gdo', ctx.id], ctx.prev),
      onSettled: (_d, _e, id) => {
        qc.invalidateQueries({ queryKey: ['gdos'] })
        qc.invalidateQueries({ queryKey: ['gdo', id] })
        extraInvalidate?.forEach(key => qc.invalidateQueries({ queryKey: key }))
      },
    })
  }
}
// Duyệt / hủy duyệt BỎ QUA CÂN trên chuyến (quyền outbound.weigh_waive) — người duyệt có thể
// khác người bấm Bắt đầu: duyệt trước trên chuyến rồi công nhân start bình thường.
export function useWaiveWeighGDO() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason?: string }) =>
      apiClient.post(`/wms/outbound/${id}/weigh-waive`, { reason }).then(r => r.data.data),
    onSettled: (_, __, { id }) => {
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['gdo', id] })
    },
  })
}
export function useUnwaiveWeighGDO() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiClient.delete(`/wms/outbound/${id}/weigh-waive`).then(r => r.data.data),
    onSettled: (_, __, id) => {
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['gdo', id] })
    },
  })
}
// Rule 1 — đăng ký cổng (quyền outbound.gate_waive): duyệt cổng ⇒ biển số tùy chọn (giao lẻ/NV nhận)
export function useWaiveGateGDO() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason?: string }) =>
      apiClient.post(`/wms/outbound/${id}/gate-waive`, { reason }).then(r => r.data.data),
    onSettled: (_, __, { id }) => {
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['gdo', id] })
    },
  })
}
export function useUnwaiveGateGDO() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiClient.delete(`/wms/outbound/${id}/gate-waive`).then(r => r.data.data),
    onSettled: (_, __, id) => {
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['gdo', id] })
    },
  })
}

export const useUnassignGDO   = makeUndoGDOMutation('unassign',
  old => ({ ...old, assigned_at: null, assigned_by: null, status: 'PENDING' }))
export const useUnstartGDO    = makeUndoGDOMutation('unstart',
  // Xoá cả `forklift_driver_ids` (nguồn thật) chứ không riêng cột số ít, kẻo màn hình còn giữ
  // danh sách người của chuyến vừa bỏ Bắt đầu cho tới lượt nạp lại.
  old => ({ ...old, started_at: null, license_plate: null, container_number: null, exporter_name: null, loader_name: null, forklift_driver_id: null, forklift_driver_ids: null, forklift_driver_names: null, status: 'PENDING' }))
export const useUncompleteGDO = makeUndoGDOMutation('uncomplete',
  old => ({ ...old, status: 'IN_PROGRESS', completed_at: null, scan_completed_at: null }),
  [['tms-orders-paged'], ['tms-orders-summary'], ['tms-orders-transfer']])

/** 28/09 — "Đẩy lại cho kho nhận": chuyến ĐÃ hoàn thành mà ship-to mới được trỏ kho; đã đẩy rồi thì BE trả 409. */
export function usePushTransfer() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.post(`/wms/outbound/${id}/push-transfer`, {})
      .then(r => r.data.data as { order_code: string; delivery_mode: 'SELF' | 'SCAN'; dest: { id: string; code: string; name: string } | null; lines: number }),
    onSuccess: (_d, id) => {
      for (const k of [['gdo', id], ['gdos'], ['tms-orders-paged'], ['tms-orders-summary'], ['tms-orders-transfer'], ['inbound-plan']])
        qc.invalidateQueries({ queryKey: k })
    },
  })
}
/** Kho đích của ĐÚNG mã ship-to (form Tạo/Sửa chuyến cần biết ship-to đang gõ có trỏ kho nào — BE là nơi giữ mối nối).
 *  26/11 (C137): KHÔNG tra qua danh mục Khách hàng nữa — cửa đó cần quyền Khách hàng, vai kho (Phó phòng QA ở kho chế biến)
 *  không có nên form đòi ĐVVT cho chuyến trả về kho cha. Cửa `/wms/outbound/shipto-dest` chỉ cần quyền xem Xuất kho. */
export function useShiptoDest(code: string | null | undefined) {
  const c = String(code ?? '').trim().toUpperCase()
  return useQuery({
    queryKey: ['shipto-dest', c],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/outbound/shipto-dest', { params: { shipto: c } })
      return (data.data?.dest ?? null) as { id: string; code: string; name: string } | null
    },
    enabled: c.length >= 1 && c.length <= 40,
    staleTime: 30_000,
  })
}

export function useWarehouseEmployees(warehouse_id?: string | null) {
  return useQuery({
    queryKey: ['warehouse-employees', warehouse_id],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/outbound/employees', {
        params: warehouse_id ? { warehouse_id } : undefined,
      })
      // `is_forklift_driver` = cờ chức danh (JobTitle) do BE trả — ô chọn lái xe nâng lọc theo cờ này,
      // KHÔNG so tên chức danh (đổi tên danh mục là ô chọn rỗng mà không lỗi nào nổ).
      return data.data as { id: string; name: string; employee_code: string; job_title?: string | null; is_forklift_driver?: boolean }[]
    },
  })
}

// ─── Outbound scan log (lịch sử quét xuất kho) ──────────────────────────────

export type OutboundScanLogEntry = {
  id: string
  pallet_code: string
  cartons_scanned: number
  production_date: string | null
  best_available_date: string | null      // LEGACY (dòng trước 14/08) — xem utils/rotation.scanRotationOf
  rotation_violation: boolean | null
  rotation_best_date: string | null
  rotation_principle: string | null
  rotation_override_reason: string | null
  scanned_at: string
  is_loose_picking: boolean
  loose_confirmed_at: string | null
  loose_confirmed_by_name: string | null
  group_code: string
  delivery_date: string | null
  license_plate: string | null
  container_number: string | null
  forklift_driver_names: string | null
  loader_name: string | null
  assigned_at: string | null
  started_at: string | null
  last_scanned_at: string | null
  completed_at: string | null
  warehouse_name: string
  delivery_code: string | null
  distributor_name: string | null
  header_text: string | null
  material_code_raw: string | null
  material_code: string | null
  material_name: string | null
  material_category: string | null
  shelf_life_days: number | null
  cycle: string | null
  machine_code: string | null
  nmsx: string | null
  import_date: string | null
  location_code: string | null
  scanner_name: string | null
  total_count: number
  // BASE UNIT (đợt 2): RPC trả kèm units để FE format "N thùng + M hộp"
  base_unit?: string | null
  entry_unit?: string | null
  units_per_carton?: number | null
  // %Date đúng nguồn (migration 20260813g): nguyên liệu thô để FE tính computePctDate CHUNG
  // (HSD tường minh tem V2 + shelf-life theo LÔ + override NCC) với nowMs = thời điểm quét
  entry_shelf_life_days?: number | null
  expiry_date?: string | null
  ncc_id?: string | null
  supplier_shelf_life_overrides?: { transport_company_id: string; shelf_life_days: number }[] | null
  // Chỉ có ở SEARCH TỔNG (search_outbound_scan_log) — click dòng kết quả → mở đơn xuất
  gdo_id?: string | null
  item_id?: string | null
}

export type ScanLogParams = {
  from_date?: string
  to_date?: string
  warehouse_ids?: string       // comma-separated
  material_category?: string
  group_code?: string
  distributor?: string
  delivery_code?: string
  pallet_code?: string
  material?: string
  machine_codes?: string       // comma-separated
  cycles?: string              // comma-separated
  scanner_name?: string
  nmsx?: string                // comma-separated
  rotation?: string            // '' | 'BAD' (chỉ lượt lấy sai thứ tự) | 'OK'
  page?: number
  limit?: number
}

export function useOutboundScanLog(params: ScanLogParams, enabled = true) {
  return useQuery({
    queryKey: ['outbound-scan-log', params],
    enabled,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/outbound/scan-log', { params })
      return data.data as {
        rows: OutboundScanLogEntry[]; total: number; page: number; limit: number
        // Tuân thủ luân chuyển của cả dải đang xem (mẫu số = số lượt ĐO ĐƯỢC, không phải total)
        rotation_violations?: number; rotation_measured?: number
      }
    },
    staleTime: 30_000,
    placeholderData: keepPreviousData, // đổi trang/lọc: giữ dữ liệu cũ, không trắng bảng
  })
}

// SEARCH TỔNG lịch sử quét — 1 ô tìm mọi thứ, bypass chọn Kho/Loại kho (BE vẫn cắt scope user)
export function useScanLogSearch(q: string, page: number, limit: number, enabled = true) {
  return useQuery({
    queryKey: ['outbound-scan-log-search', q, page, limit],
    enabled: enabled && q.trim().length >= 2,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/outbound/scan-log/search', { params: { q, page, limit } })
      return data.data as { rows: OutboundScanLogEntry[]; total: number; total_pages?: number | null; page: number; limit: number }
    },
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  })
}

export function useOutboundScanLogFacets(materialCategory?: string, fromDate?: string, toDate?: string) {
  return useQuery({
    queryKey: ['scan-log-facets', materialCategory, fromDate, toDate],
    placeholderData: keepPreviousData,
    enabled: !!materialCategory,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/outbound/scan-log/facets', {
        params: { material_category: materialCategory, from_date: fromDate, to_date: toDate },
      })
      return data.data as { machines: string[]; cycles: string[] }
    },
  })
}

// Export ScanLog: loop phân trang (BE cap limit=1000) gom toàn bộ dòng khớp filter đã áp.
/** Xuất Lịch sử quét: đang TÌM (ô tìm ≥ 2 ký tự) ⇒ xuất đúng kết quả tìm như trên màn; còn lại theo bộ lọc. */
export async function fetchScanLogExport(applied: ScanLogParams, search?: string, maxRows?: number): Promise<OutboundScanLogEntry[]> {
  const q = (search ?? '').trim()
  return fetchAllPages(async (page, limit) => {
    const { data } = q.length >= 2
      ? await apiClient.get('/wms/outbound/scan-log/search', { params: { q, page, limit } })
      : await apiClient.get('/wms/outbound/scan-log', { params: { ...applied, page, limit } })
    const d = data.data as { rows: OutboundScanLogEntry[]; total: number }
    return { rows: d.rows ?? [], total: Number(d.total) || 0 }
  }, { pageSize: 1000, maxRows })
}

// ─── Phiếu cân trạm cân (WeighTicket) ────────────────────────────────────────
export interface WeighTicket {
  id: string
  station_code: string
  source_id: number
  ticket_no: string | null
  weigh_date: string | null
  license_plate: string | null      // NGUYÊN VĂN phần mềm cân in ra ("89G-00451") — giữ để đối chiếu phiếu giấy
  license_plate_norm: string | null // bỏ gạch/space + IN HOA ("89G00451") — dạng DÙNG CHUNG toàn app, ưu tiên hiển thị
  direction: string | null          // 'Cân Xuất' / 'Cân Nhập' (nguyên văn PM cân)
  goods_name: string | null
  trans_company: string | null
  tare_kg: number | null
  tare_at: string | null
  gross_kg: number | null
  gross_at: string | null
  net_kg: number | null
  in_time: string | null
  out_time: string | null
  is_complete: boolean
  gdo_id: string | null
  matched_at: string | null
  matched_by: string | null         // 'auto' hoặc tên user
  warehouse_id?: string | null      // kho của trạm cân (agent khai)
  warehouse_name?: string | null    // join tay từ BE
  gdo_group_code?: string | null    // join tay từ BE
  gdo_status?: string | null
  // Ước tính KL HÀNG của chuyến đã gắn (RPC gdo_weight_estimates) — đối chiếu với net_kg cân thực
  est_kg_planned?: number | null    // theo SL kế hoạch
  est_kg_actual?: number | null     // theo thực xuất (đã quét/ghi nhận)
  est_items_missing?: number | null // số mã thiếu KL (Material.weight_kg) — ước tính chưa trọn
  est_items_total?: number | null
}
export type WeighTicketParams = {
  from_date?: string; to_date?: string; q?: string
  direction?: string; match_state?: string; warehouse_ids?: string; page?: number; limit?: number
}
export function useWeighTickets(params: WeighTicketParams) {
  return useQuery({
    queryKey: ['weigh-tickets', params],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/weigh-tickets', { params })
      return data.data as { rows: WeighTicket[]; total: number; done: number; matched: number; page: number; limit: number }
    },
    staleTime: 15_000,
    placeholderData: keepPreviousData,
  })
}
// Option filter Kho = chỉ các kho THỰC CÓ phiếu cân (BE cắt scope)
export function useWeighTicketWarehouses() {
  return useQuery({
    queryKey: ['weigh-ticket-warehouses'],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/weigh-tickets/warehouses')
      return data.data as { id: string; name: string }[]
    },
    staleTime: 5 * 60_000,
  })
}
export function useMatchWeighTicket() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, gdo_id }: { id: string; gdo_id: string | null }) =>
      apiClient.patch(`/wms/weigh-tickets/${id}/match`, { gdo_id }).then(r => r.data.data),
    // Gắn / gỡ phiếu đổi luôn khối lượng cân và cổng cân trên trang chuyến ⇒ không làm mới thì người kho thấy "chưa cân" dù vừa gắn xong
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['weigh-tickets'] })
      qc.invalidateQueries({ queryKey: ['gdo'] })
      qc.invalidateQueries({ queryKey: ['gdos'] })
      qc.invalidateQueries({ queryKey: ['gdos-paged'] })
    },
  })
}

// ─── Control Tower (Giám sát vận hành) ───────────────────────────────────────
export interface ControlTowerGateRow {
  plate: string | null; company: string | null; direction: string | null
  entry_at: string | null; warehouse_name: string | null; content: string | null
  warehouse_type?: string | null; vehicle_type?: string | null
}
export interface ControlTowerTrip {
  id: string; group_code: string; status: string; plate: string | null
  warehouse_name: string | null; planned: number; scanned: number; started_at: string | null
  npp: string | null; n_materials: number
  warehouse_type?: string | null; export_type?: string | null
}
export interface ControlTowerMatOut {
  code: string; name: string; category: string; ordered: number; scanned: number; loose: number
}
export interface ControlTowerMatIn {
  code: string; name: string; category: string; pallets: number; cartons: number
  // Đơn vị THẬT của `cartons`: entry_unit (mã có quy cách thùng) hoặc base_unit (EA/KG).
  // optional — RPC cũ (trước 20260729c) không trả field này.
  unit?: string | null
}
// Khối RESOURCES + cycle-time (console Manhattan 20/08) — RPC control_tower_resources, null nếu chưa apply
export interface ControlTowerResources {
  staff_out:  { n: number; scans: number }
  top_out:    { name: string; scans: number }[]
  staff_in:   { n: number; pallets: number }
  stocktake:  { n: number; checks: number; moves: number }
  forklift:   { total: number; active: number; idle: number; unchecked: number; issues: number }
  inventory:  { total: number; locked: number }
  gate_cycle: { done_n: number; inout_mins: number | null; wait_mins: number | null }
}
export interface ControlTowerData {
  date: string
  // Hệ thống nghẽn → BE trả số ĐÃ TÍNH lần trước thay vì báo lỗi (06/09). Màn hình phải NÓI RA.
  stale?: boolean
  computed_at?: string
  resources?: ControlTowerResources | null
  gate: { registered: number; called: number; inside: number; completed: number; inside_list: ControlTowerGateRow[] }
  outbound: { pending: number; in_progress: number; paused: number; completed: number; total: number
              planned: number; scanned: number; loose_planned?: number; loose_scanned?: number
              active: ControlTowerTrip[] }
  // 2 nhánh v2/v3 — optional: RPC cũ chưa re-apply thì FE vẫn chạy, khối hàng-theo-mã tự ẩn
  out_by_material?: { n_materials: number; n_done?: number; n_short?: number; list: ControlTowerMatOut[] }
  in_by_material?:  { n_materials: number; list: ControlTowerMatIn[] }
  inbound: { orders: number; pallets: number; cartons: number }
  weigh: { tickets: number; pending2: number; net_kg: number }
  hourly: { h: number; out_cartons: number; out_scans: number; in_pallets: number }[]
}
/** Mở màn: hiện NGAY số gần nhất đã tính trong ngày (`last=1`, máy chủ không tính lại) rồi thay bằng số mới khi tính xong. */
export function useControlTower(warehouseIds: string[], categories: string[] = [], materialCodes: string[] = []) {
  const key = [warehouseIds.join(','), categories.join(','), materialCodes.join(',')]
  const main = useQuery({
    queryKey: ['control-tower', ...key],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/control-tower', { params: ctParams(warehouseIds, categories, materialCodes) })
      return data.data as ControlTowerData
    },
    staleTime: 20_000,
    placeholderData: keepPreviousData,
  })
  const waiting = main.data === undefined || main.isPlaceholderData
  const last = useQuery({
    queryKey: ['control-tower-last', ...key], enabled: waiting, staleTime: 0, gcTime: 0, retry: false,
    queryFn: async () => (await apiClient.get('/wms/control-tower', { params: { ...ctParams(warehouseIds, categories, materialCodes), last: 1 } })).data.data as ControlTowerData | null,
  })
  const old = waiting ? last.data ?? undefined : undefined
  // số cũ của đúng bộ lọc này thắng số của bộ lọc trước; lượt tính mới hỏng thì vẫn giữ số cũ trên màn
  return { data: old ?? main.data, isLoading: main.isLoading && !old, isError: main.isError && !old, error: main.error, refreshing: !!old && !main.isError }
}
function ctParams(warehouseIds: string[], categories: string[], materialCodes: string[]) {
  const params: Record<string, string> = {}
  if (warehouseIds.length > 0) params.warehouse_ids = warehouseIds.join(',')
  if (categories.length > 0) params.categories = categories.join(',')
  if (materialCodes.length > 0) params.material_codes = materialCodes.join(',')
  return params
}

// ─── Slotting (Tối ưu vị trí) ────────────────────────────────────────────────
export type SlottingLevel = 'EASY' | 'NORMAL' | 'HARD'
export type SlottingPrinciple = 'FIFO' | 'FEFO' | 'LIFO'
export interface SlottingZone {
  id: string; code: string; name: string; categories: string[] | null
  pick_rank: number | null; flow_type: string | null
  capacity: number; used_slots: number; band: 'A' | 'B' | 'C' | null
}
export interface SlottingMaterial {
  material_id: string; code: string; name: string | null; category: string | null
  picks: number; cartons_out: number; pallets_touched: number
  stock_pallets: number; stock_cartons: number; abc: 'A' | 'B' | 'C'; cum_share: number
  zones_current: { sub_code: string | null; pallets: number; cartons: number }[]
  suggested_zones: string[]; misplaced_pallets: number
}
// Pallet nằm ở khu có Loại KHÁC Loại của mã (vd hàng thường trong khu SCA) — chỉ cảnh báo
export interface SlottingWarning {
  type: 'WRONG_CATEGORY'
  material_code: string; material_name: string | null; material_category: string | null
  zone_code: string; zone_category: string; pallets: number
}
export interface SlottingData {
  window_days: number; total_picks: number; has_ranked_zones: boolean
  zones: SlottingZone[]; materials: SlottingMaterial[]
  // `warnings` chỉ là PHẦN ĐẦU (tối đa 50 dòng) — tổng đếm trên toàn bộ nằm ở 2 field dưới.
  // Trước đây trả cả danh sách: 3.269 dòng = 598KB chỉ để đổ vào 1 tooltip không ai đọc hết.
  warnings: SlottingWarning[]; warnings_total?: number; warnings_pallets?: number
  // `materials` chỉ là 1 TRANG (2.378 mã = 902KB; 10.000 mã ≈ 3,8MB vượt trần 4,5MB).
  // Xếp hạng A/B/C vẫn tính trên ĐỦ TẬP ở server (là % lũy kế — cắt trang trước khi xếp hạng
  // thì trang nào cũng toàn hạng A). 5 số dưới cũng đếm trên đủ tập khớp lọc.
  materials_total?: number; page?: number; page_size?: number
  n_a?: number; n_b?: number; n_c?: number
  misplaced_mats?: number; misplaced_pallets?: number
}
export function useSlotting(
  warehouseId: string, categories: string[] = [], days = 30,
  page = 1, pageSize = 200, search = '',
) {
  return useQuery({
    queryKey: ['slotting', warehouseId, categories.join(','), days, page, pageSize, search],
    enabled: !!warehouseId,
    queryFn: async () => {
      const params: Record<string, string> = {
        warehouse_id: warehouseId, days: String(days),
        page: String(page), page_size: String(pageSize),
      }
      if (categories.length > 0) params.categories = categories.join(',')
      if (search) params.search = search           // tìm mã/tên trên SERVER
      const { data } = await apiClient.get('/wms/slotting', { params })
      return data.data as SlottingData
    },
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  })
}

// Dòng kế hoạch GOM theo (mã + date) — user chốt 17/07, không per-pallet
export interface SlottingPlanLineDraft {
  material_id: string; material_code: string | null; material_name: string | null
  date_key: string | null; n_pallets: number; entry_ids: string[]
  abc: 'A' | 'B' | 'C' | null; reason: string; flow_note: string | null
  from_location_id: string | null; from_location_code: string | null
  to_location_id: string; to_location_code: string | null
  // Phân tích kỳ vọng (chỉ có trong preview — không lưu vào plan): đích đang chứa gì / chỗ trống còn lại sau chuyển
  to_current?: string
  to_free_after?: number
}
// Kết quả kỳ vọng nếu thực hiện đủ kế hoạch (tính trên danh sách dòng preview đã cắt trần)
export interface SlottingImpact {
  lines: number; moved_pallets: number
  freed_locations: number; freed_location_codes: string[]
  wrong_zone_pallets: number; temp_cleared_pallets: number
  abc_pallets: number; date_group_pallets: number; free_group_pallets: number
}
export interface SlottingPlanRow {
  id: string; warehouse_id: string; name: string; status: 'ACTIVE' | 'COMPLETED' | 'CANCELLED'
  level: SlottingLevel | null; principle: SlottingPrinciple | null
  note: string | null; window_days: number | null; n_lines: number
  created_by: string | null; created_at: string; completed_at: string | null; completed_by: string | null
  progress: { done_pallets: number; total_pallets: number; done_lines: number; total_lines: number } | null
}
export interface SlottingPlanLineRow {
  id: string; material_code: string | null; material_name: string | null; date_key: string | null
  abc: string | null; reason: string | null; flow_note: string | null
  from_location_id: string | null
  from_location_code: string | null; to_location_code: string | null; to_location_id: string
  from_pallets_now?: number | null; to_pallets_now?: number | null // số pallet HIỆN có ở vị trí đi/đích
  n_pallets: number
  status: 'PENDING' | 'PARTIAL' | 'DONE' | 'GONE'
  done: number; pending: number; moved_other: number; gone: number
  moved_at: string | null; moved_by_name: string | null
}
export interface SlottingPlanDetailData extends Omit<SlottingPlanRow, 'progress'> {
  summary: {
    total_lines: number; done_lines: number; partial_lines: number; pending_lines: number
    total_pallets: number; done_pallets: number; gone_pallets: number; moved_other_pallets: number; pending_pallets: number
  }
  lines: SlottingPlanLineRow[]
}
export function useSlottingPlans(warehouseId?: string) {
  return useQuery({
    queryKey: ['slotting-plans', warehouseId ?? 'all'],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/slotting/plans', {
        params: warehouseId ? { warehouse_id: warehouseId } : undefined,
      })
      return data.data as SlottingPlanRow[]
    },
    staleTime: 20_000,
  })
}
export function useSlottingPlan(id: string | undefined) {
  return useQuery({
    queryKey: ['slotting-plan', id],
    enabled: !!id,
    queryFn: async () => {
      const { data } = await apiClient.get(`/wms/slotting/plans/${id}`)
      return data.data as SlottingPlanDetailData
    },
    staleTime: 10_000,
  })
}
export function useSlottingPreview() {
  return useMutation({
    mutationFn: (body: { warehouse_id: string; level: SlottingLevel; principle: SlottingPrinciple; days: number; max_moves: number; pull_wrong_zone?: boolean; pallet_kind?: 'FULL' | 'PARTIAL' | 'ALL'; categories?: string[] }) =>
      apiClient.post('/wms/slotting/plans/preview', body).then(r => r.data.data as {
        lines: SlottingPlanLineDraft[]; impact: SlottingImpact | undefined; total_generated?: number
        skipped_no_capacity: number; warnings: SlottingWarning[]; message?: string
      }),
  })
}
export function useCreateSlottingPlan() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { warehouse_id: string; name: string; level: SlottingLevel; principle: SlottingPrinciple; window_days?: number; note?: string; lines: SlottingPlanLineDraft[] }) =>
      apiClient.post('/wms/slotting/plans', body).then(r => r.data.data as { id: string; n_lines: number }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['slotting-plans'] }),
  })
}
export function useUpdateSlottingPlan() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'COMPLETED' | 'CANCELLED' | 'ACTIVE' }) =>
      apiClient.patch(`/wms/slotting/plans/${id}`, { status }).then(r => r.data.data),
    onSettled: (_d, _e, v) => {
      qc.invalidateQueries({ queryKey: ['slotting-plans'] })
      qc.invalidateQueries({ queryKey: ['slotting-plan', v.id] })
    },
  })
}
export function useDeleteSlottingPlan() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/wms/slotting/plans/${id}`).then(r => r.data),
    onSettled: () => qc.invalidateQueries({ queryKey: ['slotting-plans'] }),
  })
}
// Cấu hình slotting của KHU (tab Cài đặt trang Tối ưu vị trí — quyền slotting.configure)
export function useUpdateSlottingZoneConfig() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; pick_rank?: number | null; flow_type?: string | null }) =>
      apiClient.patch(`/wms/slotting/zone-config/${id}`, body).then(r => r.data.data),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['warehouse-zones'] })
      qc.invalidateQueries({ queryKey: ['slotting'] })
    },
  })
}

// ─── FILL HÀNG phục vụ nhặt lẻ (04/08) ───────────────────────────────────────
// Mọi số lượng từ API là BASE UNIT — quy đổi "thùng" chỉ ở tầng hiển thị, và tổng cross-mã
// phải qua qtyEntryDecimal per-mã (nhãn QTY_CONVERTED_LABEL), không cộng base thô.

export interface FillSuggestion {
  entry_id: string; pallet_code: string
  from_location_id: string | null; from_location_code: string | null
  avail: number; production_date: string | null; expiry_date: string | null
}
// Pallet ứng viên cho dialog "Chọn date" (fill_candidates — FEFO, cùng điều kiện nguồn fill_demand)
export interface FillCandidate {
  entry_id: string; pallet_code: string
  from_location_id: string | null; from_location_code: string | null
  avail: number; production_date: string | null; fefo_key: string | null
}
export function useFillCandidates(params?: { warehouse_id: string; material_id: string }) {
  return useQuery({
    queryKey: ['fill-candidates', params],
    enabled: !!params?.warehouse_id && !!params?.material_id,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/fill/candidates', { params })
      return data.data as { rows: FillCandidate[] }
    },
  })
}
export interface FillDemandRow {
  material_id: string; material_code: string | null; material_name: string | null
  category: string | null
  base_unit: string | null; entry_unit: string | null; units_per_carton: number | null
  demand_base: number; pick_face_base: number; pick_face_pallets: number
  // Trong số đang có ở kho lẻ, bao nhiêu là ĐÚNG LÔ theo nguyên tắc luân chuyển (15/09) — `short_base`
  // tính theo số này, vì nhặt lẻ lấy lô khác là vi phạm chính luật kho đang chạy.
  pick_face_ok_base?: number; lot_date?: string | null
  /** NSX của lô đúng thứ tự — màn hình in cột này (`lot_date` là HẠN DÙNG, khoá FEFO) */
  lot_nsx?: string | null
  /** Người đã huỷ tay dòng máy đặt cho mã này hôm nay — máy không đặt lại; màn tách khỏi bảng mặc định (16/09) */
  veto?: { reason: string; at: string | null } | null
  // Phần nhu cầu đã có việc LOOSE_FEED lo (tách riêng khỏi `pending_base` gộp cả dòng lệnh fill)
  feed_pending_base?: number
  pending_base: number; pending_n: number; short_base: number
  to_location: { id: string; code: string } | null
  suggestions: FillSuggestion[]
}
export interface FillDemandData {
  rows: FillDemandRow[]; pick_face_locations: number; error?: string
  /** Mã CÓ nhu cầu nhặt lẻ nhưng kho không có ô nhặt lẻ nào nhận Loại kho của nó — RPC không đề xuất được, phải NÓI RA (16/09) */
  excluded?: { material_id: string; material_code: string | null; material_name: string | null; category: string | null; demand_base: number }[]
  /** Mã có nhặt lẻ hôm nay nhưng dòng đơn CHƯA CHỐT %Date — không phải mã thiếu, tách khỏi `rows` (16/09) */
  unset?: { material_id: string; material_code: string | null; material_name: string | null; category: string | null; demand_base: number }[]
  /** Mã có người đã bác hôm nay (huỷ tay dòng máy đặt) — vẫn nằm trong `rows` kèm `veto`, màn tách ra băng riêng */
  vetoed?: { material_id: string; material_code: string | null; material_name: string | null; category: string | null; demand_base: number; reason: string; at: string | null }[]
}
export function useFillDemand(params?: { warehouse_id: string; date: string }) {
  return useQuery({
    queryKey: ['fill-demand', params?.warehouse_id, params?.date],
    enabled: !!params?.warehouse_id,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/fill/demand', { params })
      return data.data as FillDemandData
    },
  })
}

export type FillTaskStatus = 'PENDING' | 'DONE' | 'CANCELLED'
// DÒNG của lệnh fill (v3 05/08 — chỉ định theo DATE, không ghim pallet)
export interface FillTaskRow {
  id: string; fill_order_id: string; warehouse_id: string; target_date: string
  material_id: string; material_code: string | null; material_name: string | null
  required_date: string | null; required_expiry: string | null
  required_pallets: number; scanned_pallets: number
  qty_base: number; qty_done_base: number
  from_location_code: string | null            // gợi ý "lấy tại đâu" chụp lúc ra lệnh
  to_location_id: string; to_location_code: string | null
  status: FillTaskStatus
  assignee_id: string | null; assignee_name: string | null
  assigned_by: string | null; assigned_at: string | null
  done_by: string | null; done_by_name: string | null; done_at: string | null
  cancel_reason: string | null; created_by: string | null; created_at: string
  entry_unit: string | null; units_per_carton: number | null; base_unit: string | null
}
// LỆNH fill (gom nhiều dòng mã — một lần "Ra lệnh fill")
export interface FillOrderRow {
  id: string; order_code: string; warehouse_id: string; target_date: string
  status: FillTaskStatus; created_by: string | null; created_at: string
  auto_created?: boolean | null            // lệnh do HỆ THỐNG tự đặt (15/09), không phải người bấm
  warehouse_type?: string | null           // lệnh theo NGÀY: một lệnh cho mỗi (kho, ngày, loại kho)
  lines_n: number; pending_lines: number; done_lines: number; cancelled_lines: number
  pallets_req: number; pallets_done: number
  qty_req_entry: number; qty_done_entry: number
  assignees: string | null; mat_codes: string | null; mat_names: string | null
  src_hints: string | null; dest_codes: string | null   // vị trí LẤY / VỀ của việc còn treo (card mobile)
}
export interface FillOrdersData {
  rows: FillOrderRow[]; total: number
  pending_n: number; done_n: number; cancelled_n: number; done_qty_entry: number
}
export function useFillOrders(params?: {
  warehouse_id: string; date_from?: string; date_to?: string
  status?: string; assignee_id?: string; mine?: string; search?: string
  page?: number; page_size?: number
}) {
  return useQuery({
    queryKey: ['fill-orders', params],
    enabled: !!params?.warehouse_id,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/fill/orders', { params })
      return data.data as FillOrdersData
    },
  })
}
export interface FillScanRow {
  id: string; task_id: string; entry_id: string; pallet_code: string
  qty_base: number; production_date: string | null
  from_location_code: string | null; to_location_code: string | null
  scanned_by_name: string | null; created_at: string
}
export function useFillOrder(orderId?: string) {
  return useQuery({
    queryKey: ['fill-order', orderId],
    enabled: !!orderId,
    queryFn: async () => {
      const { data } = await apiClient.get(`/wms/fill/orders/${orderId}`)
      const d = data.data as {
        order: { id: string; order_code: string; warehouse_id: string; target_date: string
                 status: FillTaskStatus; created_by: string | null; created_at: string
                 // Lệnh theo NGÀY (15/09): một lệnh cho mỗi (kho, ngày, loại kho), gán người cả ngày
                 warehouse_type: string | null; auto_created: boolean | null
                 assignee_id: string | null; assignee_name: string | null
                 closed_at: string | null; closed_by: string | null }
        lines: (FillTaskRow & { material: { entry_unit: string | null; units_per_carton: number | null; base_unit: string | null } | null })[]
        scans: FillScanRow[]
      }
      // Trải đơn vị của mã lên dòng để qtyLabel dùng thẳng
      return { ...d, lines: d.lines.map(l => ({ ...l, ...(l.material ?? {}) })) }
    },
  })
}

export interface FillReportRow {
  assignee_id: string | null; assignee_name: string
  total_n: number; done_n: number; pending_n: number
  missed_n?: number            // dòng bị huỷ lúc CHỐT NGÀY vì chưa thực hiện (vẫn nằm trong mẫu số)
  done_qty_entry: number; total_qty_entry: number
  avg_minutes: number | null; rate: number
}
export function useFillReport(params?: { warehouse_id: string; date_from?: string; date_to?: string }) {
  return useQuery({
    queryKey: ['fill-report', params],
    enabled: !!params?.warehouse_id,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/fill/report', { params })
      return data.data as { rows: FillReportRow[]; total: number; done: number; missed?: number; unassigned: number; qty_entry: number }
    },
  })
}

// materialId: BE lọc luôn theo LOẠI KHO của mã — đừng bày lựa chọn mà lưu sẽ bị 400
export function usePickFaceLocations(warehouseId?: string, materialId?: string) {
  return useQuery({
    queryKey: ['fill-pick-face-locations', warehouseId, materialId ?? null],
    enabled: !!warehouseId,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/fill/pick-face-locations', {
        params: { warehouse_id: warehouseId, material_id: materialId || undefined },
      })
      return data.data as { id: string; location_code: string; sub_code: string | null; max_pallets: number }[]
    },
  })
}

/** Danh sách nhân sự theo kho cho ô "Giao cho" — route riêng của Fill (quyền fill.assign). */
export function useFillEmployees(warehouseId?: string) {
  return useQuery({
    queryKey: ['fill-employees', warehouseId],
    enabled: !!warehouseId,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/fill/employees', { params: { warehouse_id: warehouseId } })
      return data.data as { id: string; name: string; employee_code: string; job_title?: string | null }[]
    },
  })
}

const invalidateFill = (qc: ReturnType<typeof useQueryClient>) => {
  qc.invalidateQueries({ queryKey: ['fill-orders'] })
  qc.invalidateQueries({ queryKey: ['fill-order'] })
  qc.invalidateQueries({ queryKey: ['fill-demand'] })   // dòng treo trừ vào phần "thiếu"
  qc.invalidateQueries({ queryKey: ['fill-report'] })
}

export interface FillOrderSkipped { material_code?: string; required_date?: string | null; reason: string }
// Đơn phát sinh: dòng trùng (mã, date) với dòng đang treo → BE CỘNG DỒN vào dòng cũ (05/08)
export interface FillOrderMerged {
  material_code: string; required_date: string | null
  added_qty: number; added_pallets: number; order_code: string | null
}
export function useCreateFillOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: {
      warehouse_id: string; target_date?: string   // bỏ trống = BE lấy hôm nay (giờ VN)
      assignee_id?: string
      lines: {
        material_id: string; required_date?: string | null; required_expiry?: string | null
        qty_base: number; required_pallets: number; src_hint?: string; to_location_id?: string
      }[]
    }) => apiClient.post('/wms/fill/orders', body)
      .then(r => r.data.data as { created: number; skipped: FillOrderSkipped[]; merged: FillOrderMerged[]; order_id?: string; order_code?: string }),
    onSettled: () => invalidateFill(qc),
  })
}

export function useCancelFillOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason?: string }) =>
      apiClient.delete(`/wms/fill/orders/${id}`, { data: reason ? { reason } : undefined }).then(r => r.data.data),
    onSettled: () => invalidateFill(qc),
  })
}

// Gán CẢ LỆNH NGÀY cho một người — "người đó nhận kế hoạch cả ngày" (15/09): dòng máy thêm vào
// sau đó cũng thuộc về họ, không phải nhận lại từng lần.
export function useAssignFillOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, assignee_id }: { id: string; assignee_id: string | null }) =>
      apiClient.patch(`/wms/fill/orders/${id}`, { assignee_id })
        .then(r => r.data.data as { assignee_id: string | null; assignee_name: string | null; lines: number }),
    onSettled: () => invalidateFill(qc),
  })
}

// Chốt ngày — đóng sổ lệnh của ngày, huỷ nốt dòng chưa thực hiện (có vết để báo cáo còn mẫu số)
export function useCloseFillOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id }: { id: string }) =>
      apiClient.post(`/wms/fill/orders/${id}/close`).then(r => r.data.data as { cancelled_lines: number }),
    onSettled: () => invalidateFill(qc),
  })
}

export function useUpdateFillTask() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; assignee_id?: string | null; to_location_id?: string }) =>
      apiClient.patch(`/wms/fill/tasks/${id}`, body).then(r => r.data.data as FillTaskRow),
    onSettled: () => invalidateFill(qc),
  })
}

export function useCancelFillTask() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason?: string }) =>
      apiClient.delete(`/wms/fill/tasks/${id}`, { data: reason ? { reason } : undefined }).then(r => r.data.data),
    onSettled: () => invalidateFill(qc),
  })
}

// ─── TMS ─────────────────────────────────────────────────────────────────────

export function useVehicleTypesByWarehouse(warehouseId: string | null, cargoType?: string) {
  return useQuery<TmsVehicleType[]>({
    queryKey: ['tms-vehicle-types-by-warehouse', warehouseId, cargoType ?? null],
    enabled: !!warehouseId,
    staleTime: 30 * 60_000,
    queryFn: async () => {
      const params: Record<string, string> = { warehouse_id: warehouseId! }
      if (cargoType) params.cargo_type = cargoType
      const { data } = await apiClient.get('/tms/slot-templates/vehicle-types', { params })
      return data.data as TmsVehicleType[]
    },
  })
}

export function useVehicleTypes(onlyActive = false) {
  return useQuery({
    queryKey: ['tms-vehicle-types', onlyActive],
    staleTime: 30 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/tms/vehicle-types', {
        params: onlyActive ? { is_active: 'true' } : {},
      })
      return data.data as TmsVehicleType[]
    },
  })
}

export function useCreateVehicleType() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { code: string; name: string; box_length_mm?: number | null; box_width_mm?: number | null; box_height_mm?: number | null; is_pallet_truck?: boolean; allow_multi_vehicle?: boolean; detour_pct?: number | null }) =>
      apiClient.post('/tms/vehicle-types', body).then(r => r.data.data as TmsVehicleType),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tms-vehicle-types'] }),
  })
}

// Kéo-thả sắp thứ tự loại xe (sort_order) — ids theo thứ tự mới
export function useReorderVehicleTypes() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (ids: string[]) =>
      apiClient.put('/tms/vehicle-types/reorder', { ids }).then(r => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tms-vehicle-types'] }),
  })
}

export function useUpdateVehicleType() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; code?: string; name?: string; is_active?: boolean; box_length_mm?: number | null; box_width_mm?: number | null; box_height_mm?: number | null; is_pallet_truck?: boolean; allow_multi_vehicle?: boolean; detour_pct?: number | null }) =>
      apiClient.put(`/tms/vehicle-types/${id}`, body).then(r => r.data.data as TmsVehicleType),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tms-vehicle-types'] }),
  })
}

export function useDeleteVehicleType() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/tms/vehicle-types/${id}`).then(r => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tms-vehicle-types'] }),
  })
}

// ─── DÒNG XE CON (vehicle_model, mã SAP 9100000xx) — cha = VehicleType (23/09) ───────────────────────
export type VehicleModelTemp = 'HOT' | 'COLD' | 'MIXED' | 'DRY'
/** Các giá trị KHO được cấu hình riêng cho một dòng xe (03/10) — master data còn lại chỉ ở bản Chung. `allow_multi_vehicle` (07/10):
 *  ghép nhiều xe trên một thẻ — null = theo tầng trên (kho → dòng xe Chung → loại xe cha). `detour_pct` (08/10): xe tuyến liên tỉnh —
 *  đường vòng tối đa %, cùng thang; 0 = tắt ở tầng đó. */
export interface VehicleModelWhValues { is_active: boolean; max_pallets: number | null; max_tons: number | null; max_drops: number | null; allow_multi_vehicle: boolean | null; detour_pct: number | null }
export interface VehicleModel extends VehicleModelWhValues {
  id: string; sap_code: string; name: string
  parent_type_id: string | null
  parent: { code: string; name: string; allow_multi_vehicle: boolean; detour_pct: number | null } | null
  /** Ghép nhiều xe — giá trị HIỆU LỰC (kho → dòng xe → cha → mặc định có) */
  multi_vehicle: boolean
  /** Đường vòng % — giá trị HIỆU LỰC (kho → dòng xe → cha); null = không ghép khác tỉnh lên xe dòng này */
  detour_eff: number | null
  temp_mode: VehicleModelTemp | null
  storage_conditions: string[]      // điều kiện bảo quản xe chở được; dòng MỚI bắt buộc ≥ 1 (02/10); dòng cũ rỗng = mọi điều kiện
  capacity_mode: 'PALLET' | 'TON'   // một thước đo (02/10): PALLET chỉ so pallet, TON chỉ so tấn; ô kia là ghi chú
  allow_mix_channels: boolean
  tariff_unit: 'PER_PALLET' | 'PER_TRIP'
  sort_order: number
  created_at: string; updated_at: string; created_by: string | null; updated_by: string | null
  /** Khi gọi với `warehouse_id`: is_active / sức chứa / điểm giao là giá trị ĐANG HIỆU LỰC tại kho (ô kho đã chỉnh ?? bản Chung);
   *  `wh_fields` = các ô kho đang giữ RIÊNG (ô khác vẫn theo Chung — 03/10 chiều), `wh_override` = có ô nào riêng; `shared` = bản
   *  Chung để in "Theo chung: 16". Không có kho ⇒ wh_override false, wh_fields rỗng, shared null. */
  wh_override: boolean
  wh_fields: VehicleModelWhField[]
  shared: VehicleModelWhValues | null
}
export type VehicleModelWhField = 'is_active' | 'max_pallets' | 'max_tons' | 'max_drops' | 'allow_multi_vehicle' | 'detour_pct'
export type VehicleModelPatch = Partial<Omit<VehicleModel, 'id' | 'sap_code' | 'parent' | 'multi_vehicle' | 'detour_eff' | 'created_at' | 'updated_at' | 'created_by' | 'updated_by' | 'wh_override' | 'wh_fields' | 'shared'>>
export function useVehicleModels(params?: { parent_type_id?: string; unassigned?: boolean; is_active?: boolean; warehouse_id?: string }) {
  return useQuery({
    queryKey: ['vehicle-models', params ?? null],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const q: Record<string, string> = {}
      if (params?.parent_type_id) q.parent_type_id = params.parent_type_id
      if (params?.unassigned) q.unassigned = '1'
      if (params?.is_active !== undefined) q.is_active = String(params.is_active)
      if (params?.warehouse_id) q.warehouse_id = params.warehouse_id
      const { data } = await apiClient.get('/tms/vehicle-models', { params: q })
      return data.data as { items: VehicleModel[]; warehouse_id: string | null; unassigned: number; unconditioned: number }
    },
  })
}
/** Kho chỉnh RIÊNG TỪNG Ô một dòng xe: gửi ô nào ghi ô đó, `null` = ô đó về theo Chung, không gửi = giữ. Trả bản hiệu lực + wh_fields. */
export function useSetWarehouseVehicleModel() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, warehouse_id, ...body }: { id: string; warehouse_id: string; is_active?: boolean | null; max_pallets?: number | null; max_tons?: number | null; max_drops?: number | null; allow_multi_vehicle?: boolean | null; detour_pct?: number | null }) =>
      apiClient.put(`/tms/vehicle-models/${id}/warehouses/${warehouse_id}`, body).then(r => r.data.data as VehicleModelWhValues & { id: string; wh_override: boolean; wh_fields: VehicleModelWhField[] }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['vehicle-models'] }),
  })
}
/** "Về theo chung" CẢ bốn ô: bỏ cấu hình riêng của kho cho dòng xe. */
export function useClearWarehouseVehicleModel() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, warehouse_id }: { id: string; warehouse_id: string }) => apiClient.delete(`/tms/vehicle-models/${id}/warehouses/${warehouse_id}`).then(r => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['vehicle-models'] }),
  })
}
export function useCreateVehicleModel() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: VehicleModelPatch & { sap_code: string; name: string }) => apiClient.post('/tms/vehicle-models', body).then(r => r.data.data as VehicleModel),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['vehicle-models'] }),
  })
}
export function useUpdateVehicleModel() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: VehicleModelPatch & { id: string }) => apiClient.put(`/tms/vehicle-models/${id}`, body).then(r => r.data.data as VehicleModel),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['vehicle-models'] }),
  })
}
/** Gán cha cho nhiều dòng con một lượt (02/10: cha bắt buộc — không còn gỡ cha). */
export function useAssignVehicleModelParent() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { ids: string[]; parent_type_id: string }) => apiClient.patch('/tms/vehicle-models/assign-parent', body).then(r => r.data.data as { updated: number; missing: number }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['vehicle-models'] }),
  })
}
/** Khai điều kiện bảo quản cho NHIỀU dòng xe một lượt (60 dòng, khai lẻ là 60 nhát bấm). */
export function useAssignVehicleModelConditions() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { ids: string[]; storage_conditions: string[] }) => apiClient.patch('/tms/vehicle-models/assign-conditions', body).then(r => r.data.data as { updated: number; missing: number }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['vehicle-models'] }),
  })
}
export function useDeleteVehicleModel() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/tms/vehicle-models/${id}`).then(r => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['vehicle-models'] }),
  })
}

// ─── CƯỚC VẬN CHUYỂN (đợt 1 TMS điều vận, 23/09) ──────────────────────────────────────────────────
type FreightRef = { warehouse: { code: string; name: string } | null; company: { code: string; name: string } | null; model: { sap_code: string; name: string; tariff_unit: string; parent_type_id: string | null } | null }
type Effective = { effective_from: string; effective_to: string | null; is_active: boolean; note: string | null; created_at: string; updated_at: string; created_by: string | null; updated_by: string | null }
export interface FreightTariff extends FreightRef, Effective {
  id: string; from_warehouse_id: string; transport_company_id: string; vehicle_model_id: string
  ward_code: string; price: number; distance_km: number | null
  province_old: string | null; district_old: string | null; province_new: string | null; ward_raw: string | null
}
export type SurchargePer = 'PER_STOP' | 'PER_TRIP' | 'PER_PALLET' | 'PER_TON'
export interface FreightSurcharge extends FreightRef, Effective {
  id: string; from_warehouse_id: string; transport_company_id: string; vehicle_model_id: string | null
  kind: string; amount: number; per: SurchargePer; count_mode: 'ALL_STOPS' | 'EXTRA_STOPS'; min_stops: number
}
export interface SurchargeKind { value: string; label: string; default_per: SurchargePer }
export interface CarrierAllocation extends FreightRef, Effective {
  id: string; from_warehouse_id: string; area_kind: 'WARD' | 'REGION'; area_code: string; transport_company_id: string; priority: number; effective_now: boolean
}
export interface CarrierShare extends FreightRef, Effective {
  id: string; from_warehouse_id: string; transport_company_id: string; share_pct: number; basis: 'TRIPS' | 'PALLETS' | 'TONS'; period: 'MONTH'; effective_now: boolean
}
export type FreightListParams = { warehouse_id?: string; company_id?: string; model_id?: string; ward?: string; active_on?: string; q?: string; page?: number; pageSize?: number }
const freightParams = (p: FreightListParams) => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined && v !== '' && v !== null).map(([k, v]) => [k, String(v)]))
const invalidateFreight = (qc: ReturnType<typeof useQueryClient>) => {
  qc.invalidateQueries({ queryKey: ['freight-tariffs'] }); qc.invalidateQueries({ queryKey: ['freight-surcharges'] }); qc.invalidateQueries({ queryKey: ['freight-allocations'] })
}
export function useFreightTariffs(p: FreightListParams, enabled = true) {
  return useQuery({
    queryKey: ['freight-tariffs', p], enabled, placeholderData: keepPreviousData, staleTime: 60_000,
    queryFn: async () => (await apiClient.get('/tms/freight/tariffs', { params: freightParams(p) })).data.data as { items: FreightTariff[]; total: number; page: number; pageSize: number },
  })
}
export type FreightTariffBody = { from_warehouse_id: string; transport_company_id: string; vehicle_model_id: string; ward_code: string; price: number; distance_km?: number | null; province_new?: string | null; effective_from?: string; effective_to?: string | null; is_active?: boolean; note?: string | null }
export function useSaveFreightTariff() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: Partial<FreightTariffBody> & { id?: string }) =>
      (id ? apiClient.put(`/tms/freight/tariffs/${id}`, body) : apiClient.post('/tms/freight/tariffs', body)).then(r => r.data.data as FreightTariff),
    onSuccess: () => invalidateFreight(qc),
  })
}
export function useDeleteFreightTariff() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: (id: string) => apiClient.delete(`/tms/freight/tariffs/${id}`).then(r => r.data), onSuccess: () => invalidateFreight(qc) })
}
/** Upload bảng cước 2 pha (chuẩn UploadExcelDialog). `warehouse_id` dùng khi file không có cột "Kho xuất". */
export function useUploadFreightTariffs() {
  const qc = useQueryClient()
  return useMutation<UploadResult & Partial<UploadPreflight>, unknown, { file: File; preflight: boolean; warehouse_id?: string; effective_from?: string }>({
    mutationFn: async ({ file, preflight, warehouse_id, effective_from }) => {
      const { body, headers } = await excelUploadBody(file, { warehouse_id, effective_from })
      return apiClient.post(`/tms/freight/tariffs/upload${preflight ? '?preflight=1' : ''}`, body, { headers, timeout: 120000 }).then(r => r.data.data)
    },
    onSuccess: (_d, v) => { if (!v.preflight) invalidateFreight(qc) },
  })
}
export function useFreightSurcharges(p: FreightListParams, enabled = true) {
  return useQuery({
    queryKey: ['freight-surcharges', p], enabled, staleTime: 60_000,
    queryFn: async () => (await apiClient.get('/tms/freight/surcharges', { params: freightParams(p) })).data.data as { items: FreightSurcharge[]; kinds: SurchargeKind[] },
  })
}
export type FreightSurchargeBody = { from_warehouse_id: string; transport_company_id: string; vehicle_model_id?: string | null; kind: string; amount: number; per: SurchargePer; count_mode?: 'ALL_STOPS' | 'EXTRA_STOPS'; min_stops?: number; effective_from?: string; effective_to?: string | null; is_active?: boolean; note?: string | null }
export function useSaveFreightSurcharge() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: Partial<FreightSurchargeBody> & { id?: string }) => {
      if (id) { const { from_warehouse_id: _w, transport_company_id: _c, ...rest } = body; return apiClient.put(`/tms/freight/surcharges/${id}`, rest).then(r => r.data.data as FreightSurcharge) }
      return apiClient.post('/tms/freight/surcharges', body).then(r => r.data.data as FreightSurcharge)
    },
    onSuccess: () => invalidateFreight(qc),
  })
}
export function useDeleteFreightSurcharge() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: (id: string) => apiClient.delete(`/tms/freight/surcharges/${id}`).then(r => r.data), onSuccess: () => invalidateFreight(qc) })
}
export function useCarrierAllocations(p: FreightListParams, enabled = true) {
  return useQuery({
    queryKey: ['freight-allocations', p], enabled, staleTime: 60_000,
    queryFn: async () => (await apiClient.get('/tms/freight/allocations', { params: freightParams(p) })).data.data as { allocations: CarrierAllocation[]; shares: CarrierShare[] },
  })
}
export type CarrierAllocationBody = { from_warehouse_id: string; area_kind: 'WARD' | 'REGION'; area_code: string; transport_company_id: string; priority?: number; effective_from?: string; effective_to?: string | null; is_active?: boolean; note?: string | null }
export function useSaveCarrierAllocation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: Partial<CarrierAllocationBody> & { id?: string }) => {
      if (id) { const { priority, effective_from, effective_to, is_active, note } = body; return apiClient.put(`/tms/freight/allocations/${id}`, { priority, effective_from, effective_to, is_active, note }).then(r => r.data.data as CarrierAllocation) }
      return apiClient.post('/tms/freight/allocations', body).then(r => r.data.data as CarrierAllocation)
    },
    onSuccess: () => invalidateFreight(qc),
  })
}
export function useDeleteCarrierAllocation() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: (id: string) => apiClient.delete(`/tms/freight/allocations/${id}`).then(r => r.data), onSuccess: () => invalidateFreight(qc) })
}
export type CarrierShareBody = { from_warehouse_id: string; transport_company_id: string; share_pct: number; basis?: 'TRIPS' | 'PALLETS' | 'TONS'; effective_from?: string; effective_to?: string | null; is_active?: boolean; note?: string | null }
export function useSaveCarrierShare() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: Partial<CarrierShareBody> & { id?: string }) => {
      if (id) { const { share_pct, basis, effective_from, effective_to, is_active, note } = body; return apiClient.put(`/tms/freight/shares/${id}`, { share_pct, basis, effective_from, effective_to, is_active, note }).then(r => r.data.data as CarrierShare) }
      return apiClient.post('/tms/freight/shares', body).then(r => r.data.data as CarrierShare)
    },
    onSuccess: () => invalidateFreight(qc),
  })
}
export function useDeleteCarrierShare() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: (id: string) => apiClient.delete(`/tms/freight/shares/${id}`).then(r => r.data), onSuccess: () => invalidateFreight(qc) })
}

export function useSlotTemplates(params?: { warehouse_id?: string; vehicle_type_id?: string }) {
  return useQuery({
    queryKey: ['tms-slot-templates', params],
    queryFn: async () => {
      const { data } = await apiClient.get('/tms/slot-templates', { params })
      return data.data as SlotTemplate[]
    },
    enabled: !!params?.warehouse_id,
  })
}

export function useCreateSlotTemplate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: {
      warehouse_id: string; vehicle_type_id: string; cargo_type?: string
      days_of_week: number[]; time_from: string; time_to: string; max_vehicles: number
    }) => apiClient.post('/tms/slot-templates', body).then(r => r.data.data as SlotTemplate[]),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tms-slot-templates'] }),
  })
}

export function useUpdateSlotTemplate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; time_from?: string; time_to?: string; max_vehicles?: number; cargo_type?: string; is_active?: boolean }) =>
      apiClient.put(`/tms/slot-templates/${id}`, body).then(r => r.data.data as SlotTemplate),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tms-slot-templates'] })
      qc.invalidateQueries({ queryKey: ['tms-delivery-slots'] })   // reapply đổi slot ngày tương lai
    },
  })
}

export function useDeleteSlotTemplate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/tms/slot-templates/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tms-slot-templates'] })
      qc.invalidateQueries({ queryKey: ['tms-delivery-slots'] })
    },
  })
}

// Lưu cả cụm khung giờ (lưới thứ × khung giờ) của 1 loại xe
export function useBatchSlotTemplates() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: {
      warehouse_id: string; vehicle_type_id: string; cargo_type: string
      days_of_week: number[]; time_slots: { time_from: string; time_to: string; max_vehicles: number }[]
    }) => apiClient.post('/tms/slot-templates/batch', body).then(r => r.data.data as { inserted: number; updated: number; removed: number }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tms-slot-templates'] })
      qc.invalidateQueries({ queryKey: ['tms-delivery-slots'] })
      qc.invalidateQueries({ queryKey: ['tms-vehicle-types-by-warehouse'] })
    },
  })
}

// Xóa cả cụm khung giờ (rule) của 1 loại xe + loại kho
export function useDeleteSlotTemplateCluster() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (params: { warehouse_id: string; vehicle_type_id: string; cargo_type: string }) =>
      apiClient.delete('/tms/slot-templates/cluster', { params }).then(r => r.data.data as { deleted: number; deactivated: number }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tms-slot-templates'] })
      qc.invalidateQueries({ queryKey: ['tms-delivery-slots'] })
      qc.invalidateQueries({ queryKey: ['tms-vehicle-types-by-warehouse'] })
    },
  })
}

export interface SlotApplyInfo {
  today: string
  applicable_from: string | null
  nearest_blocked: { date: string; booked: number } | null
}
export function useSlotApplyInfo(params: { warehouse_id?: string; vehicle_type_id?: string; cargo_type?: string }) {
  return useQuery({
    queryKey: ['tms-slot-apply-info', params],
    queryFn: async () => {
      const { data } = await apiClient.get('/tms/slot-templates/apply-info', { params })
      return data.data as SlotApplyInfo
    },
    enabled: !!params.warehouse_id && !!params.vehicle_type_id,
  })
}

// ─── Điều vận — kế hoạch ghép chuyến NHÁP (đợt 2, 24/09) ─────────────────────
export interface DispatchTripOd {
  id: string; plan_id: string; trip_id: string | null   // trip_id null = OD nằm KHUNG CHỜ (bàn ghép xe, 25/09)
  od_number: string; ship_to_code: string | null; ship_to_name: string | null; ward_code: string | null; region_code?: string | null; region_name?: string | null
  pallets: number | string | null; tons: number | string | null; lines: number; part_index: number | null; part_of: number | null; material_codes: string[]
  conditions?: string[]; cat_load?: Record<string, number> | null; delivery_date?: string | null   // ngày giao SAP — chỉ hiển thị (05/10 khuya)
  so_created_date?: string | null   // 20/10: ngày tạo SO (VN) chụp lúc nạp — > ngày kế hoạch = "SO sau ngày đi" (đơn bù): không tự vào kế hoạch
  is_transfer?: boolean                // trung chuyển giữa các kho của mình — chỉ loại OD này được lên container
  allowed_models?: string[] | null      // dòng xe khách được vào (chụp lúc lập / lúc sửa trên bàn) — [] = khách + kênh chưa khai (28/09: máy không chọn xe) · null = dòng chụp trước 28/09
  note?: string | null                  // ghi chú giao hàng SAP (27/09) — người review đọc, máy không đọc
  separate?: boolean | null             // khách "Đi xe riêng" (chụp lúc lập)
  max_customers?: number | null         // số khách tối đa cùng xe của khách / kênh (chụp lúc lập) — null = chưa khai = 1
  channel?: string | null               // kênh khách (chụp lúc lập, 15/10) — luật không trộn kênh đọc bản chụp này, đổi kênh thì "Tối ưu lại"
  // 07/10: RANH GIỚI kế hoạch — dòng khung chờ chưa có mốc = CHỜ ĐIỀU (tab Bán hàng / Trung chuyển của Xem đơn); có mốc = thuộc kế hoạch
  // (khung chờ của bàn ghép xe). Dòng trên xe luôn thuộc kế hoạch. Dùng `inPlanRow` (dispatchIssues), đừng tự đọc cột này rải rác.
  reviewed_at?: string | null
  reviewed_by?: string | null
}
/** ĐVVT xếp hạng theo cước cho MỘT xe (đổi ĐVVT ngay trên thẻ xe, 25/09) — cùng `priceFor` với engine. */
export interface DispatchCarrierOption { id: string; code: string; name: string; tender_required: boolean; current: boolean; freight: number | null; reason: string | null; share_pct: number | null; target_pct: number | null; alloc: string | null }
export function useDispatchTripCarriers(tripId: string | null, enabled = true) {
  return useQuery({
    queryKey: ['dispatch-trip-carriers', tripId], enabled: !!tripId && enabled, staleTime: 15_000,
    queryFn: async () => (await apiClient.get(`/tms/dispatch/trips/${tripId}/carriers`)).data.data as { vehicle_model: { id: string; name: string } | null; items: DispatchCarrierOption[] },
  })
}
/** Cờ sống của OD so với ZSD02 hiện tại — phát sinh SAU khi lập nháp (pool lũy tiến, 25/09). */
/** replaced_all (24/10): SAP tách 1 → N ⇒ mọi DO thay (bàn hiện một nút "Thay bằng …" cho từng DO; DO không chọn về Chờ điều) */
export interface DispatchOdFlag { od_number: string; kind: 'REPLACED' | 'GONE' | 'SHIPPED' | 'SAP_ASSIGNED' | 'IN_PLAN' | 'CHANGED' | 'KIN_SHIPPED' | 'WH_SCANNED'; info: string | null; replaced_by?: string | null; replaced_all?: string[] }
export interface DispatchExcludedDetail { ship_to_code: string | null; ship_to_name: string | null; ward_code: string | null; region_code: string | null; region_name: string | null; pallets: number | null; tons: number | null; delivery_date: string | null; note: string | null }
/** OD KHÔNG nằm trên kế hoạch — HELD mang `until` (có ngày = Không điều ngày này · null = Không điều) + `reason`; `d` để bảng Xem đơn in dòng. */
// NO_MATERIAL (03/10): OD có mã chưa khai trong Mã hàng — máy không ghép, nằm ở tab Điều dạng "Không lên xe" cho tới khi khai mã
// OUTSIDE_APP (03/10 tối): dấu tay "Ngoài app" — đơn đã xử lý ngoài bàn; `ref` (OTHER_DRAFT): nháp nào · ai · xe số mấy đang xếp đơn
export interface DispatchOtherDraftRef { plan_id: string; plan_date: string; created_by: string | null; created_at: string; seq: number | null }
export interface DispatchExcluded { od_number: string; kind: 'IN_PLAN' | 'OTHER_DRAFT' | 'SAP_ASSIGNED' | 'SHIPPED' | 'HELD' | 'REDO_DISPATCHED' | 'NO_MATERIAL' | 'OUTSIDE_APP'; info: string | null; until?: string | null; reason?: string; d?: DispatchExcludedDetail; ref?: DispatchOtherDraftRef
  by?: string | null; at?: string | null }   // /backlog (05/10): ai ghi / sửa dòng Kế hoạch xuất gần nhất · lúc nào
export interface DispatchTripDetail {
  freight: { total: number | null; base: number | null; billed_pallets: number | null; unit: 'PER_PALLET' | 'PER_TRIP' | null; tariff_id: string | null; ward: string | null; surcharges: { kind: string; per: string; unit_amount: number; qty: number; total: number }[]; reason: string | null }
  load: { basis: 'PALLET' | 'TON' | null; used: number | null; cap: number | null; pct: number | null; underload: boolean | null; underload_pct: number; max_pct?: number }   // max_pct (01/10): trần dải tải — quá mức này mới là "vượt"
  categories: string[]; conditions?: string[]; booking_category: string | null; cluster: string
  carrier_reasons: string[]; warnings: string[]; merge_hint: string | null
  /** 08/10 — thứ tự giao: ship-to theo thứ tự kho → điểm gần trước + km (Goong / ước lượng); null = thiếu ghim */
  route?: { order: string[]; km: number; direct_km: number; detour_pct: number } | null
  vehicle_model: { id: string; sap_code: string; name: string; parent_type_name: string | null } | null
  /** thẻ nhiều xe (27/09): các xe + phần tải + cước riêng; 1 phần tử = một xe */
  vehicles?: { id: string; sap_code: string; name: string; parent_type_name: string | null; pallets: number | null; tons: number | null; freight: number | null }[]
  carrier: { id: string; code: string; name: string; tender_required?: boolean } | null
}
/** Vòng đời một xe nháp (24/09): DRAFT → TENDERED (chờ ĐVVT) → CONFIRMED (đã vào Kế hoạch xuất) | DECLINED (ĐVVT từ chối) · DISCARDED (bỏ). */
export type DispatchTripStatus = 'DRAFT' | 'TENDERED' | 'DECLINED' | 'CONFIRMED' | 'DISCARDED'
export interface DispatchTrip {
  id: string; plan_id: string; seq: number; group_code: string
  vehicle_model_id: string | null; transport_company_id: string | null
  extra_vehicle_model_ids?: string[]   // xe PHỤ của thẻ (luật 11) — rỗng = một xe
  stops: number; wards: string[]; pallets: number | string | null; tons: number | string | null; load_pct: number | string | null
  underload: boolean; oversize: boolean; freight_estimated: number | string | null; detail: DispatchTripDetail; manual_edited: boolean
  status: DispatchTripStatus; tendered_at: string | null; responded_at: string | null; response_by: string | null; response_note: string | null; confirmed_at: string | null
  locked?: boolean
  allow_mix_categories?: boolean | null // switch "Ghép Loại kho khác" của xe (27/09); null = theo kế hoạch
  allow_extra_drops?: boolean           // công tắc "Cho vượt số khách" của xe (16/10): luật số khách cùng xe không chặn riêng xe này
  ods: DispatchTripOd[]
}
export interface DispatchShare { transport_company_id: string; code: string; name: string; trips: number; pallets: number; tons: number; pct: number | null; target_pct: number | null; basis: 'TRIPS' | 'PALLETS' | 'TONS' }
export interface DispatchSummary {
  trips: number; ods: number; pallets: number; tons: number; freight_total: number; unpriced: number; underload: number; oversize: number; tendered?: number; declined?: number; confirmed?: number; shares: DispatchShare[]
  confirmed_group_codes?: string[]   // 18/10: Số xe đã chốt — tab Kế hoạch hỏi chuỗi tình trạng xe (trip-flow) cho ngày gần
  // dải chỉ số bàn ghép xe (25/09)
  by_model?: { key: string; sap_code: string | null; name: string; parent: string | null; trips: number; pallets: number }[]
  avg_load_pct?: number | null; freight_per_pallet?: number | null; overload?: number; pool_ods?: number; unreviewed_ods?: number; pool_pallets?: number; empty_trips?: number; locked?: number
  baseline?: { trips: number; freight_total: number; pallets: number; underload: number; unpriced: number } | null
}
/** Chỗ khai THIẾU làm máy xếp sai mà không lỗi nào nổ (26/09): Loại kho chưa khai ĐK bảo quản · mã hàng chưa khai Loại kho. */
export interface DispatchConfigGaps {
  no_condition: { category: string; ods: number }[]; no_category: { ods: number; materials: string[] }
  /** 02/10: dòng xe chưa khai điểm giao · kênh chưa khai số khách cùng xe · OD của khách không kênh — chưa khai = mỗi khách một xe */
  no_drops?: { models: string[]; channels: string[]; no_channel_ods: number }
  /** 03/10: OD có mã KHÔNG có trong Mã hàng — loại khỏi đợt ghép cho tới khi khai */
  no_material?: { ods: number; materials: string[] }
}
/** Dải % tải theo dòng xe CHA (01/10): `min` = dưới mức này máy KHÔNG tạo xe (07/10 — trước là cờ Non tải) · `max` = máy được xếp tới
 *  mức này (105 = cho vượt 5 %). Khoá = VehicleType.id. */
export type DispatchLoadBands = Record<string, { min: number; max: number }>
/** Lô máy không tạo xe vì dưới Tối thiểu % (07/10): xe máy định dùng ("2 × Bộ cont 40" nếu thẻ nhiều xe) · % tải · mức tối thiểu · số OD ·
 *  `lot` = mã lô (15/10, OD nhỏ nhất của lô) — kế hoạch ghép trước 15/10 không có, bàn đoán lô theo phường + xe + % như cũ */
export interface DispatchUnderMin { vehicle: string; pct: number; min: number; ods: number; lot?: string }
/** OD lớn hơn xe lớn nhất được vào mà loại xe không được ghép nhiều xe trên một thẻ (07/10) — xe · % tải · trần dải */
export interface DispatchTooBig { vehicle: string; pct: number; max: number }
/** MẢNG điều vận (03/10 tối): mỗi kho × ngày một nháp cho MỖI mảng — Trung chuyển (khách tick) · Bán hàng (còn lại). */
export type DispatchSegment = 'TRANSFER' | 'SALES'
export const SEGMENT_VI: Record<DispatchSegment, string> = { TRANSFER: 'Trung chuyển', SALES: 'Bán hàng' }
export interface DispatchPlan {
  id: string; warehouse_id: string; plan_date: string; status: 'DRAFT' | 'TENDERED' | 'CONFIRMED' | 'DISCARDED'
  segment: DispatchSegment
  /** OD người ĐANG XEM đã đánh dấu "Không liên quan" trên kế hoạch này (dấu riêng của người đó) */
  hidden?: string[]
  params: { day?: string; max_drops?: number; allow_mix_channels?: boolean; allow_mix_categories?: boolean; follow_categories?: string[]; underload_pct?: number | null; pool_ods?: number; in_plan?: number; start_seq?: number; max_vehicles?: number; backlog_days?: number; excluded?: DispatchExcluded[]; config_gaps?: DispatchConfigGaps; fresh_ods?: string[]; load_bands?: DispatchLoadBands; load_bypass?: boolean
    /** 07/10 cận dưới bắt buộc: OD máy không tạo xe vì dưới Tối thiểu % — xe máy định dùng · % tải · mức tối thiểu · số OD của lô */
    under_min?: Record<string, DispatchUnderMin>
    /** 07/10: OD lớn hơn xe lớn nhất được vào mà loại xe KHÔNG được ghép nhiều xe — xe · % tải · trần */
    too_big?: Record<string, DispatchTooBig> }
  summary: DispatchSummary; unplanned: { od_number: string; ship_to_code: string | null; reason: string }[]
  engine_version: string | null; created_by: string | null; confirmed_by: string | null; confirmed_at: string | null; created_at: string; updated_at: string
  warehouse?: { id: string; code: string; name: string } | null
  trips: DispatchTrip[]
  pool?: DispatchTripOd[]
  in_plan?: { od_number: string; group_code: string }[]
  /** dấu phiên bản (06/10) — bàn nhận tín hiệu realtime thì hỏi dấu, trùng thì không tải lại cả kế hoạch */
  stamp?: string | null
  /** 23/10: đang Sửa — có bản đã lưu để Khôi phục (ai bấm Sửa · lúc nào); null = không có thay đổi chưa Lưu */
  edit?: ({ started_at: string; started_by: string | null } & Partial<EditSig>) | null
}
export type DispatchPlanListItem = Omit<DispatchPlan, 'trips' | 'params' | 'unplanned'>
/** 23/10 — bên Xuất đã làm gì trên chuyến của xe đã chốt: trạng thái chuyến + đơn đã thực thi (đã quét / giữ nhặt lẻ, số BASE) */
export interface DispatchTripWork { group_code: string; status: string; scanned: number; loose_held: boolean }
export interface DispatchOdWork { od_number: string; group_code: string; done: number }
const invalidateDispatch = (qc: ReturnType<typeof useQueryClient>) => { qc.invalidateQueries({ queryKey: ['dispatch-plans'] }); qc.invalidateQueries({ queryKey: ['dispatch-plan'] }); qc.invalidateQueries({ queryKey: ['dispatch-sync'] }); qc.invalidateQueries({ queryKey: ['dispatch-trip-carriers'] }) }
/** Thả OD xong server trả NGUYÊN kế hoạch ⇒ đặt thẳng vào cache (không chờ tải lại) rồi mới làm mới danh sách/cờ. */
const putDispatchPlan = (qc: ReturnType<typeof useQueryClient>, p: DispatchPlan) => {
  qc.setQueryData(['dispatch-plan', p.id], (old: DispatchPlan | undefined) => ({ ...(old ?? {}), ...p }))
  // không làm mới dispatch-sync sau mỗi lần kéo thả (03/10, quota egress) — cờ SAP / OD mới chỉ đổi khi ZSD02 đổi, có poll + realtime riêng
  qc.invalidateQueries({ queryKey: ['dispatch-plans'] }); qc.invalidateQueries({ queryKey: ['dispatch-trip-carriers'] })
}
export function useDispatchPlanSync(id: string | null, enabled = true) {
  const qc = useQueryClient()
  return useQuery({
    queryKey: ['dispatch-sync', id], enabled: !!id && enabled, staleTime: 30_000,
    queryFn: async () => {
      const d = (await apiClient.get(`/tms/dispatch/plans/${id}/sync`)).data.data as { flags: DispatchOdFlag[]; new_ods: number; new_od_numbers?: string[]; healed?: { to_confirmed: number; to_draft: number }; work?: { trips: DispatchTripWork[]; ods: DispatchOdWork[] } }
      // 11/10: server vừa chữa xe lệch Kế hoạch xuất (xe nháp có dòng ⇒ Đã vào KH; xe đã vào KH hết dòng ⇒ nháp) ⇒ bàn tải lại kế hoạch
      if (d.healed && (d.healed.to_confirmed || d.healed.to_draft)) { qc.invalidateQueries({ queryKey: ['dispatch-plan', id] }); qc.invalidateQueries({ queryKey: ['dispatch-plans'] }) }
      return d
    },
  })
}
/** Bảng Xem đơn (27/09 khuya): thông tin SAP của từng OD trong kế hoạch — SO, người tạo, ghi chú, SL quy đổi, Loại kho,
 *  OD này thay OD nào (sửa SO), lần "Không điều ngày này" trước đó. Gọi riêng, không nhồi vào GET kế hoạch. */
export interface DispatchReviewInfo {
  so: string[]; so_types: string[]; created_by: string[]; note_delivery: string | null; note_invoice: string | null; customer_ref: string | null
  sold_to: string | null; route_name: string | null; od_created_at: string | null; flow: string | null
  // 03/10: phần còn lại của ZSD02 nối cuối bảng Xem đơn (số = cộng các dòng của OD; mã chứng từ = gộp duy nhất)
  so_created_at: string | null; sales_district: string | null; dist_channel: string | null; dvvt_raw: string | null; driver_name: string | null
  license_plate: string | null; sap_pallets: number | null; sap_m3: number | null; qty_issued_base: number | null
  mat_doc: string | null; billing_no: string | null; approval_status: string | null
  last_synced_at: string | null   // 03/10 tối: lần ZSD02 cuối chạm OD này — chip "SAP N ngày" khi cũ
  channel?: string | null         // 04/10: kênh của khách (Customer.channel) — bộ lọc Kênh của bảng Xem đơn
  lines: number; materials: number; qty_conv: number; units: string[]; categories: string[]
  replaces: { od: string; group_code: string | null }[]
  held_before: { until: string; reason: string; by: string | null } | null
  // 03/10 đợt 2 — tiến độ KHO của OD đã vào Kế hoạch xuất (Số xe · ngày xuất · trạng thái chuyến); null = chưa vào
  // by / at / source (05/10): người ghi / sửa dòng Kế hoạch xuất gần nhất (xác nhận điều vận · upload · sửa tay)
  khvc: { group_code: string; export_date: string | null; gdo_status: string | null; gdo_id: string | null; plan_dropped: boolean; by?: string | null; at?: string | null; source?: string | null } | null
  taken?: { segment: DispatchSegment; by: string | null; at: string | null } | null   // 05/10: người "Lấy sang" mảng kia
}
export function useDispatchPlanReview(id: string | null, stamp?: string | null) {
  return useQuery({
    queryKey: ['dispatch-review', id, stamp ?? ''], enabled: !!id, staleTime: 30_000, placeholderData: keepPreviousData,
    queryFn: async () => (await apiClient.get(`/tms/dispatch/plans/${id}/review`)).data.data as { ods: Record<string, DispatchReviewInfo> },
  })
}
/** Tab Đã điều — "Xem cả đơn đã điều ngày khác" (30/09): OD đã có trong Kế hoạch xuất với NGÀY XUẤT khác ngày lập (hoặc DO tạo lại),
 *  không ghi vào kế hoạch, tải theo yêu cầu; server trả 1.000 đơn gần nhất theo ngày xuất + `total` (05/10 khuya: không theo ngày giao SAP). */
export function useDispatchPlanBacklog(id: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['dispatch-backlog', id], enabled: !!id && enabled, staleTime: 60_000,
    queryFn: async () => (await apiClient.get(`/tms/dispatch/plans/${id}/backlog`)).data.data as { excluded: DispatchExcluded[]; total: number },
  })
}
/** Ba tab DẤU TAY (05/10): Không điều ngày này · Không điều · Ngoài app — đọc thẳng sổ dấu của kho, không chép vào kế hoạch.
 *  `kind` null = chỉ lấy số đếm ba tab (luôn gọi khi mở bảng); có `kind` = dòng + thông tin SAP của tab đó — `limit` dấu GẦN NHẤT,
 *  `total` = số dấu khớp; `q` tìm trong TOÀN BỘ sổ (dấu tăng theo lịch sử — giả lập 6 ngày: Ngoài app 2.794 đơn = 3,2 MB). */
export type DispatchMarkKind = 'DAY' | 'NEVER' | 'OUTSIDE'
export interface DispatchMarkRow {
  od_number: string; kind: DispatchMarkKind; hold_until: string | null; reason: string | null; marked_by: string | null; marked_at: string | null
  ship_to_code: string | null; ship_to_name: string | null; ward_code: string | null; region_code: string | null; region_name: string | null
  pallets: number | null; tons: number | null; delivery_date: string | null; note: string | null
}
export function useDispatchPlanMarks(id: string | null, kind: DispatchMarkKind | null, q = '') {
  return useQuery({
    queryKey: ['dispatch-marks', id, kind ?? '', q], enabled: !!id, staleTime: 30_000,
    // gõ tìm trong CÙNG tab: giữ dòng đang thấy tới khi kết quả về; đổi tab thì không (dòng tab khác không được hiện nhầm)
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[1] === id && prevQuery?.queryKey[2] === (kind ?? '') ? prev : undefined),
    queryFn: async () => (await apiClient.get(`/tms/dispatch/plans/${id}/marks`, { params: { ...(kind ? { kind } : {}), ...(q ? { q } : {}) } })).data.data as {
      counts: Record<DispatchMarkKind, number> | null; rows: DispatchMarkRow[]; info: Record<string, DispatchReviewInfo>; total: number; limit: number },
  })
}
export interface DispatchOdMaterial { material_code: string; short_name: string | null; category: string | null; base_unit: string | null; entry_unit: string | null; units_per_carton: number | null }
export function useDispatchPlanOd(id: string | null, od: string | null) {
  return useQuery({
    queryKey: ['dispatch-od', id, od], enabled: !!id && !!od, staleTime: 30_000,
    queryFn: async () => (await apiClient.get(`/tms/dispatch/plans/${id}/ods/${encodeURIComponent(od!)}`)).data.data as { od_number: string; lines: DoSapRow[]; materials: DispatchOdMaterial[] },
  })
}
// 'pool' = khung chờ CỦA kế hoạch (vẫn thuộc kế hoạch) · 'unplan' (07/10) = trả về Chờ điều (rời kế hoạch, ở lại tab Chờ điều để tick lại)
export type DispatchMoveTo = 'trip' | 'new' | 'pool' | 'remove' | 'unplan'
/** Khoá chung của các thao tác bàn ghép xe — realtime hoãn hỏi dấu kế hoạch khi chính người này còn đang ghi (06/10). */
export const DISPATCH_WRITE_KEY = ['dispatch-write'] as const
/** Xe nguồn chụp lúc chuyển (15/10): xe hết OD bị bỏ ngay ⇒ Hoàn tác dựng lại đúng xe đó (`move {to:'new', restore}`). */
export interface DispatchTripRestore { seq: number; vehicle_model_ids: string[]; transport_company_id: string | null; locked: boolean; allow_mix_categories: boolean | null; allow_extra_drops: boolean }
export const tripRestoreOf = (t: DispatchTrip): DispatchTripRestore => ({
  seq: t.seq, vehicle_model_ids: t.vehicle_model_id ? [t.vehicle_model_id, ...(t.extra_vehicle_model_ids ?? [])] : [],
  transport_company_id: t.transport_company_id, locked: t.locked === true, allow_mix_categories: t.allow_mix_categories ?? null, allow_extra_drops: t.allow_extra_drops === true,
})
export function useMoveDispatchOds() {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: DISPATCH_WRITE_KEY,
    // 06/10 (user: "thao tác ở phần thay đổi"): server trả CÁC XE BỊ ĐỤNG + tổng kết + dấu, không trả cả kế hoạch (709 xe = 3,9 MB);
    // ghép vào kế hoạch đang giữ. Chưa có kế hoạch trong cache (hiếm) thì tải một lần.
    mutationFn: async ({ plan_id, ids, to, to_trip_id, restore }: { plan_id: string; ids: string[]; to: DispatchMoveTo; to_trip_id?: string; restore?: DispatchTripRestore }) => {
      const d = (await apiClient.post(`/tms/dispatch/plans/${plan_id}/move`, { ids, to, ...(to_trip_id ? { to_trip_id } : {}), ...(restore ? { restore } : {}), delta: true })).data.data as DispatchPlanDelta
      const old = qc.getQueryData<DispatchPlan>(['dispatch-plan', plan_id])
      return old ? applyDispatchDelta(old, d) : (await apiClient.get(`/tms/dispatch/plans/${plan_id}`)).data.data as DispatchPlan
    },
    onSuccess: p => putDispatchPlan(qc, p),
    onError: () => invalidateDispatch(qc),
  })
}
export interface DispatchMovePreview { trip_id: string; pallets: number | null; tons: number | null; stops: number; load_pct: number | null; underload: boolean; oversize: boolean; freight_estimated: number | null; freight_before: number | string | null; freight_reason: string | null; warnings: string[]; blocked?: string | null }
export const previewDispatchMove = (plan_id: string, ids: string[], to_trip_id: string) =>
  apiClient.post(`/tms/dispatch/plans/${plan_id}/preview-move`, { ids, to_trip_id }).then(r => r.data.data as DispatchMovePreview)
/** XE CÒN NHẬN ĐƯỢC ĐƠN KHÔNG (15/10) — mỗi cặp (dòng khung chờ, xe cùng tuyến) hỏi ĐÚNG luật ghép xe của cửa kéo thả. Chỉ gọi khi bật lọc
 *  "Có xe cùng tuyến"; khoá theo dấu kế hoạch ⇒ thả / kéo xong (dấu đổi) thì hỏi lại, không thì giữ kết quả. `kind` (15/10 tối): fit · full =
 *  chỉ vướng sức chứa · off = cấu hình không cho đơn lên xe đó (bàn bỏ xe khỏi ký hiệu) — BE `routeKind`. */
export interface DispatchFitResult { row_id: string; trip_id: string; fits: boolean; kind: 'fit' | 'full' | 'off'; reason: string | null }
export function useDispatchFitCheck(planId: string, pairs: { row_id: string; trip_id: string }[], enabled: boolean, stamp: string) {
  return useQuery({
    queryKey: ['dispatch-fit-check', planId, stamp, pairs.length], enabled: enabled && pairs.length > 0, staleTime: Infinity,
    queryFn: async () => (await apiClient.post(`/tms/dispatch/plans/${planId}/fit-check`, { pairs }, { timeout: 120_000 })).data.data.results as DispatchFitResult[],
  })
}
export function useReoptimizeDispatchPlan() {
  const qc = useQueryClient()
  return useMutation({
    // ids = "Tạo kế hoạch" (đơn Chờ điều đã tick vào kế hoạch + ghép) / ghép các dòng đã chọn · không ids = xe chưa khoá + khung chờ
    // CỦA kế hoạch (07/10 — không kéo đơn Chờ điều) · review_all = cả khung chờ (chỉ còn cho bản cũ)
    // load_bands / load_bypass (01/10) = dải tải theo dòng xe cha cho lượt ghép này (ghi vào kế hoạch + nhớ cho kho)
    mutationFn: (arg: string | { id: string; ids?: string[]; review_all?: boolean; load_bands?: DispatchLoadBands; load_bypass?: boolean }) => {
      const { id, ids, review_all, load_bands, load_bypass } = typeof arg === 'string' ? { id: arg, ids: undefined, review_all: undefined, load_bands: undefined, load_bypass: undefined } : arg
      const body = { ...(ids ? { ids } : review_all ? { review_all: true } : {}), ...(load_bands ? { load_bands } : {}), ...(load_bypass !== undefined ? { load_bypass } : {}) }
      return apiClient.post(`/tms/dispatch/plans/${id}/reoptimize`, body, { timeout: 120_000 }).then(r => r.data.data as DispatchPlan & { reoptimized: { trips: number; kept: number; left_in_pool: number; under_min?: number; too_big?: number } })
    },
    onSuccess: p => putDispatchPlan(qc, p),
  })
}
/** Đổi dải tải / bypass của kế hoạch ĐANG MỞ ngay trên bàn (01/10) — xe nháp tính lại Non tải / vượt, không ghép lại. */
export function useUpdateDispatchPlanParams() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ plan_id, ...body }: { plan_id: string; load_bands?: DispatchLoadBands; load_bypass?: boolean }) =>
      apiClient.patch(`/tms/dispatch/plans/${plan_id}/params`, body, { timeout: 120_000 }).then(r => r.data.data as DispatchPlan),
    onSuccess: p => { putDispatchPlan(qc, p); qc.invalidateQueries({ queryKey: ['warehouses'] }) },
  })
}
/** HOÃN tới ngày / KHÔNG ĐIỀU các dòng OD (27/09) — dấu giữ qua mọi lần "Nạp OD mới"; OD rời kế hoạch, xe bị đụng tính lại. */
export function useHoldDispatchOds() {
  const qc = useQueryClient()
  return useMutation({
    // ids = dòng OD trên kế hoạch (tab Điều) · od_numbers = OD đang hoãn (đổi giữa Không điều ngày này ⇄ Không điều); reason tuỳ chọn.
    // timeout 120 s như mọi cửa ghi đọc cả kế hoạch (04/10 kiểm UI: lô 100 đơn trên nháp 1.890 đơn lúc staging quá tải chạy > 30 s —
    // axios mặc định 30 s cắt chờ, máy chủ VẪN ghi xong mà màn hình báo "không chuyển được" và dừng cả loạt); hold/unhold/outside/unoutside/pull-od
    mutationFn: ({ plan_id, ...body }: { plan_id: string; ids?: string[]; od_numbers?: string[]; until: string | null; reason?: string }) => apiClient.post(`/tms/dispatch/plans/${plan_id}/hold`, body, { timeout: 120_000 }).then(r => r.data.data as DispatchPlan & { held: { ods: number; until: string | null } }),
    onSuccess: p => { putDispatchPlan(qc, p); qc.invalidateQueries({ queryKey: ['dispatch-marks'] }) },
  })
}
export function useUnholdDispatchOds() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ plan_id, od_numbers }: { plan_id: string; od_numbers: string[] }) => apiClient.post(`/tms/dispatch/plans/${plan_id}/unhold`, { od_numbers }, { timeout: 120_000 }).then(r => r.data.data as DispatchPlan & { unheld: { ods: number; back_to_pool: number } }),
    onSuccess: p => { putDispatchPlan(qc, p); qc.invalidateQueries({ queryKey: ['dispatch-marks'] }) },
  })
}
// 03/10 tối — dấu tay "Ngoài app" (đơn đã xử lý ngoài bàn này; cờ SAP post / gắn xe chỉ còn là tham chiếu) · bỏ dấu
export function useOutsideDispatchOds() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ plan_id, ...body }: { plan_id: string; ids?: string[]; od_numbers?: string[]; reason: string }) => apiClient.post(`/tms/dispatch/plans/${plan_id}/outside`, body, { timeout: 120_000 }).then(r => r.data.data as DispatchPlan & { outside: { ods: number; trips_removed: number } }),
    onSuccess: p => { putDispatchPlan(qc, p); qc.invalidateQueries({ queryKey: ['dispatch-marks'] }); qc.invalidateQueries({ queryKey: ['zsd02-coverage'] }); qc.invalidateQueries({ queryKey: ['dispatch-decisions'] }) },
  })
}
export function useUnoutsideDispatchOds() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ plan_id, od_numbers }: { plan_id: string; od_numbers: string[] }) => apiClient.post(`/tms/dispatch/plans/${plan_id}/unoutside`, { od_numbers }, { timeout: 120_000 }).then(r => r.data.data as DispatchPlan & { unoutside: { ods: number; back_to_pool: number } }),
    onSuccess: p => { putDispatchPlan(qc, p); qc.invalidateQueries({ queryKey: ['dispatch-marks'] }); qc.invalidateQueries({ queryKey: ['zsd02-coverage'] }) },
  })
}
/** Kéo OD đang XẾP trên xe của nháp khác về khung chờ kế hoạch này (gỡ bên kia, có vết ở cả hai kế hoạch). */
export function usePullDispatchOd() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ plan_id, od_number }: { plan_id: string; od_number: string }) => apiClient.post(`/tms/dispatch/plans/${plan_id}/pull-od`, { od_number }, { timeout: 120_000 }).then(r => r.data.data as DispatchPlan & { pulled: { od_number: string; from_plan_date: string; from_by: string | null; back_to_pool: number; trips_removed_there: number } }),
    onSuccess: p => { putDispatchPlan(qc, p); qc.invalidateQueries({ queryKey: ['dispatch-plan'] }) },
  })
}
/** "Xác nhận đơn bổ sung" (03/10, user chốt): OD cùng dòng SO với OD cũ ĐÃ ĐI — người xác nhận là giao thêm ⇒ rào DB thôi chặn, cờ KIN_SHIPPED tắt. */
export function useConfirmSupplementDispatchOds() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ plan_id, od_numbers }: { plan_id: string; od_numbers: string[] }) => apiClient.post(`/tms/dispatch/plans/${plan_id}/confirm-supplement`, { od_numbers }).then(r => r.data.data as DispatchPlan & { supplement: { ods: number; edges: number } }),
    onSuccess: p => { putDispatchPlan(qc, p); qc.invalidateQueries({ queryKey: ['dispatch-sync', p.id] }); qc.invalidateQueries({ queryKey: ['dispatch-decisions'] }) },
  })
}
/** HÀNG CHỜ "CẦN XỬ LÝ" của điều vận (03/10 đợt 2): DO đã vào Kế hoạch xuất mà SAP bỏ (GONE) / thay (REPLACED) · họ hàng của DO đã
 *  đi (KIN) · SAP đổi số lượng sau khi kho quét (QTY, việc ở Dữ liệu bên ngoài). Tính sống theo KHO, không theo kế hoạch. */
/** Quy cách của mã khi DO chỉ có MỘT mã (25/10) — để in "N thùng + M hộp"; null = nhiều mã ⇒ in số quy đổi */
export interface DispatchDecisionMat { base_unit: string | null; entry_unit: string | null; units_per_carton: number | null }
export interface DispatchDecisionNewOd { od: string; kind: string | null; active: boolean; in_khvc: boolean; outside: boolean; on_vehicle: boolean; delivery_date: string | null; qty_base: number | string | null; same_customer: boolean
  /** 25/10: Σ base ÷ thùng của TỪNG mã (mã không entry giữ base) */
  qty_entry?: number | string | null; mat?: DispatchDecisionMat | null }
export interface DispatchDecision {
  od_number: string; kind: 'GONE' | 'REPLACED' | 'KIN' | 'QTY' | 'SHIPTO'; group_code: string; export_date: string | null; gdo_id: string | null; gdo_status: string | null
  detected_at: string | null; ship_to_code: string | null; ship_to_name: string | null; qty_base: number | string | null; sap_pallets: number | string | null; delivery_date: string | null
  new_ods: DispatchDecisionNewOd[]; all_free: boolean; same_content: boolean; any_merge: boolean; detail: string | null; task_id: string | null; action: string | null
  /** KIN (24/10): số base kho ĐÃ QUÉT cho DO cũ trên chuyến — gợi ý DO mới nào là "phần đã đi" (cùng số lượng) */
  shipped_base?: number | string | null
  /** 25/10: cùng số đó quy đổi thùng TỪNG mã + quy cách khi DO một mã — để hiển thị (shipped_base chỉ dùng so khớp) */
  shipped_entry?: number | string | null; shipped_mat?: DispatchDecisionMat | null
}
export function useDispatchDecisions(warehouseId: string | null, enabled = true) {
  return useQuery({
    queryKey: ['dispatch-decisions', warehouseId], enabled: !!warehouseId && enabled, staleTime: 60_000,
    queryFn: async () => (await apiClient.get('/tms/dispatch/decisions', { params: { warehouse_id: warehouseId } })).data.data as { count: number; rows: DispatchDecision[] },
  })
}
const invalidateDecisions = (qc: ReturnType<typeof useQueryClient>) => { for (const k of ['dispatch-decisions', 'dispatch-plans', 'dispatch-plan', 'dispatch-sync', 'dispatch-review', 'khvc', 'gdos-paged', 'gdo']) qc.invalidateQueries({ queryKey: [k] }) }
/** Gỡ MỘT DO khỏi Số xe trong Kế hoạch xuất (SAP bỏ / thay, hoặc gỡ chủ động có lý do) — chuyến chưa bắt đầu; replan dội xuống chuyến. */
export function useRemoveKhvcOd() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { warehouse_id: string; od_number: string; group_code: string; reason?: string }) =>
      apiClient.post('/tms/dispatch/khvc/remove', body, { timeout: 120_000 }).then(r => r.data.data as { removed: number; trip_rows_removed: number; replan_error: string | null }),
    onSuccess: () => invalidateDecisions(qc),
  })
}
/** Đổi số DO trên Số xe đã vào Kế hoạch xuất (SAP thay 1→1 / tách 1→N cùng xe) — chuyến chưa bắt đầu. */
export function useRenumberKhvcOd() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { warehouse_id: string; od_number: string; group_code: string; new_ods?: string[] }) =>
      apiClient.post('/tms/dispatch/khvc/renumber', body, { timeout: 120_000 }).then(r => r.data.data as { from: string; to: string[]; lines: number; replan_error: string | null }),
    onSuccess: () => invalidateDecisions(qc),
  })
}
/** Lấy đơn của mảng kia về mảng mình (03/10 tối): dấu theo kho × OD, đơn rời khung chờ / xe nháp bên kia, vào khung chờ kế hoạch đích đang mở. */
export function useTakeDispatchSegment() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { warehouse_id: string; od_numbers: string[]; segment: DispatchSegment; plan_id?: string }) =>
      apiClient.post('/tms/dispatch/segment/take', body, { timeout: 120_000 }).then(r => r.data.data as { taken: number; segment: DispatchSegment; moved_from: { plan_id: string; plan_date: string; segment: string; rows: number; trips_removed: number }[]; added_to_plan: number }),
    onSuccess: () => invalidateDispatch(qc),
  })
}
/** "Không liên quan" theo từng người (03/10 tối): dấu riêng của người xem trên MỘT kế hoạch — người khác không thấy. */
export function useHideDispatchOds() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ plan_id, od_numbers, undo }: { plan_id: string; od_numbers: string[]; undo?: boolean }) =>
      apiClient.post(`/tms/dispatch/plans/${plan_id}/${undo ? 'unhide' : 'hide'}`, { od_numbers }).then(r => ({ plan_id, ...(r.data.data as { hidden: string[] }) })),
    onSuccess: r => qc.setQueryData(['dispatch-plan', r.plan_id], (old: DispatchPlan | undefined) => (old ? { ...old, hidden: r.hidden } : old)),
  })
}
/** Dòng xe khách được vào — NGOẠI LỆ chỉ cho xe của một dòng OD (15/10, user: "chỉ thay đổi cho chuyến đó thôi"): `current` = bản chụp
 *  đang áp trên dòng · `config` = theo cấu hình khách (trang Khách hàng) · `models` = dòng xe đang dùng ở kho. Cấu hình gốc KHÔNG sửa ở đây. */
export interface DispatchRowVehicles {
  row_id: string; od_number: string; ship_to_code: string | null; ship_to_name: string | null; customer_found: boolean; channel_label: string | null
  trip: { id: string; seq: number; vehicle_model_id: string | null } | null; editable: boolean; ods: string[]
  current: string[] | null; config: string[]; exception: boolean
  models: { id: string; sap_code: string; name: string; parent_type_name: string | null }[]
}
export function useDispatchRowVehicles(planId: string | null, rowId: string | null) {
  return useQuery({
    queryKey: ['dispatch-row-vehicles', planId, rowId], enabled: !!planId && !!rowId, staleTime: 0,
    queryFn: async () => (await apiClient.get(`/tms/dispatch/plans/${planId}/rows/${rowId}/vehicles`)).data.data as DispatchRowVehicles,
  })
}
/** `allowed_models: null` = về theo cấu hình khách */
export function useSetDispatchRowVehicles() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ plan_id, row_id, allowed_models }: { plan_id: string; row_id: string; allowed_models: string[] | null }) =>
      apiClient.put(`/tms/dispatch/plans/${plan_id}/rows/${row_id}/vehicles`, { allowed_models }).then(r => r.data.data as DispatchPlan & { row_vehicles: { ods: string[]; trip_seq: number | null; reset: boolean } }),
    onSuccess: p => { putDispatchPlan(qc, p); qc.invalidateQueries({ queryKey: ['dispatch-row-vehicles'] }) },
  })
}
export function useRefreshDispatchPool() {
  const qc = useQueryClient()
  return useMutation({
    // review_all (16/10): nút "Sửa" kế hoạch đã xác nhận — mọi đơn Chờ điều vào thẳng khung chờ của bàn
    mutationFn: (v: { id: string; review_all?: boolean }) => apiClient.post(`/tms/dispatch/plans/${v.id}/refresh-pool`, v.review_all ? { review_all: true } : {}, { timeout: 120_000 })
      .then(r => r.data.data as DispatchPlan & { refreshed: { added: number; skipped_not_loadable: number; reviewed: number; late_skipped?: number } }),
    onSuccess: p => { putDispatchPlan(qc, p); qc.invalidateQueries({ queryKey: ['dispatch-sync', p.id] }) },
  })
}
export function useReplaceDispatchOd() {
  const qc = useQueryClient()
  return useMutation({
    // new_od (24/10): SAP tách 1 → N ⇒ DO người chọn ở lại xe; DO còn lại ở Chờ điều
    mutationFn: ({ plan_id, od_number, new_od }: { plan_id: string; od_number: string; new_od?: string }) => apiClient.post(`/tms/dispatch/plans/${plan_id}/replace-od`, { od_number, ...(new_od ? { new_od } : {}) }).then(r => r.data.data as DispatchPlan & { replaced: { from: string; to: string } }),
    onSuccess: p => putDispatchPlan(qc, p),
  })
}
/** OD bị SAP SỬA (SL / dòng hàng / ghi chú) sau khi đã xem ⇒ chụp lại theo ZSD02, OD ở nguyên chỗ, xe tính lại. */
export function useResyncDispatchOd() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ plan_id, od_number }: { plan_id: string; od_number: string }) => apiClient.post(`/tms/dispatch/plans/${plan_id}/resync-od`, { od_number }).then(r => r.data.data as DispatchPlan & { resynced: { od_number: string; pallets_before: number; pallets_after: number | null; tons_before: number; tons_after: number | null } }),
    onSuccess: p => putDispatchPlan(qc, p),
  })
}
/** MỞ KHOÁ xe đã vào Kế hoạch xuất để sửa trên bàn (23/10: chỉ về nháp — Kế hoạch xuất / chuyến / khung giờ giữ nguyên tới khi Lưu). */
export function useReopenDispatchPlan() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ plan_id, trip_ids }: { plan_id: string; trip_ids?: string[] }) => apiClient.post(`/tms/dispatch/plans/${plan_id}/reopen`, trip_ids ? { trip_ids } : {}, { timeout: 120_000 }).then(r => r.data.data as DispatchPlan & { reopened: { trips: number; group_codes: string[]; blocked: { group_code: string; reason: string }[]; plan_status: DispatchPlan['status'] } }),
    onSuccess: p => putDispatchPlan(qc, p),
  })
}
/** THỬ LẠI dội xuống chuyến Xuất kho + lệnh VC (24/10) — sau Xoá kế hoạch / đổi ngày / Lưu báo `replan_error`. Quyền dispatch.confirm. */
export function useResyncDispatchOutbound() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (planId: string) => apiClient.post(`/tms/dispatch/plans/${planId}/resync-outbound`, {}, { timeout: 120_000 }).then(r => r.data.data as { plan_id: string; group_codes: number; replan_error: string | null }),
    onSuccess: () => { invalidateDispatch(qc); for (const k of [['khvc'], ['gdos'], ['gdos-paged'], ['trip-flow']]) qc.invalidateQueries({ queryKey: k }) },
  })
}
/** SỬA (chụp bản đã lưu) · KHÔI PHỤC (bỏ mọi thay đổi chưa Lưu, về bản đã lưu) — 23/10 */
export function useEditDispatchPlan() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ plan_id, action }: { plan_id: string; action: 'begin' | 'restore' | 'end' }) => apiClient.post(`/tms/dispatch/plans/${plan_id}/edit`, { action }, { timeout: 120_000 }).then(r => r.data.data as Partial<DispatchPlan> & { restored?: { trips: number; ods: number; plan_status: DispatchPlan['status'] } }),
    // 23/10 ("phần chuyển phải mượt"): Sửa / về Xem KHÔNG đổi xe hay đơn — vá chữ ký bản lưu + dấu phiên bản vào kế hoạch đang giữ (dấu khớp ⇒
    // tín hiệu realtime của chính lần bấm này không kéo lại cả kế hoạch). Bản trước tải lại MỌI kế hoạch điều vận + danh sách + cờ SAP mỗi lần
    // bấm ⇒ bàn 56 xe vẽ lại nhiều lượt. Khôi phục đổi xe / đơn thật ⇒ vẫn tải lại.
    onSuccess: (r, v) => {
      if (v.action === 'restore') { invalidateDispatch(qc); return }
      qc.setQueryData(['dispatch-plan', v.plan_id], (old: DispatchPlan | undefined) => old ? { ...old, edit: r.edit ?? null, ...(r.stamp !== undefined ? { stamp: r.stamp } : {}) } : old)
    },
  })
}
/** Phần kế hoạch đi kèm cửa sửa / bỏ MỘT xe (06/10) — tổng kết + mốc + dấu, để vá thẳng vào kế hoạch đang giữ. */
type DispatchPlanBits = { summary?: DispatchSummary; updated_at?: string; stamp?: string | null }
/** Vá kế hoạch đang giữ có chứa xe `tripId`; không thấy (cache trống) thì tải lại như cũ. */
function patchDispatchPlanOf(qc: ReturnType<typeof useQueryClient>, tripId: string, fn: (p: DispatchPlan) => DispatchPlan) {
  let hit = false
  for (const [key, p] of qc.getQueriesData<DispatchPlan>({ queryKey: ['dispatch-plan'] })) {
    if (!p?.trips?.some(t => t.id === tripId)) continue
    qc.setQueryData(key, fn(p)); hit = true
  }
  if (!hit) qc.invalidateQueries({ queryKey: ['dispatch-plan'] })
  qc.invalidateQueries({ queryKey: ['dispatch-plans'] }); qc.invalidateQueries({ queryKey: ['dispatch-trip-carriers'] })
}
export function useDeleteDispatchTrip() {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: DISPATCH_WRITE_KEY,
    mutationFn: (id: string) => apiClient.delete(`/tms/dispatch/trips/${id}`).then(r => r.data.data as { id: string; deleted: boolean; _plan?: DispatchPlanBits }),
    onSuccess: r => patchDispatchPlanOf(qc, r.id, p => applyDispatchDelta(p, { trips: [], pool_add: [], removed_od_ids: [], removed_trip_ids: [r.id], ...r._plan })),
  })
}
/** `status: 'OPEN'` (12/10, tab Nháp) = DRAFT + TENDERED của kho, mọi ngày. */
export function useDispatchPlans(p: { warehouse_id?: string; date_from?: string; date_to?: string; status?: 'DRAFT' | 'TENDERED' | 'CONFIRMED' | 'DISCARDED' | 'OPEN' }, enabled = true) {
  return useQuery({
    queryKey: ['dispatch-plans', p], enabled, staleTime: 30_000,
    queryFn: async () => (await apiClient.get('/tms/dispatch/plans', { params: freightParams(p) })).data.data as { items: DispatchPlanListItem[] },
  })
}
/** 19/10 (user: "đổi ngày dễ như bên Kế hoạch xuất"): dời CẢ XE sang ngày khác — giữ Số xe, nhả khung giờ đã đặt, dội chuyến + lệnh VC.
 *  Trả kế hoạch NGUỒN (đã bớt xe) + `moved` (xe đã dời, xe bị chừa kèm lý do, kế hoạch đích). Quyền dispatch.confirm. */
export function useMoveDispatchTripsDate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ plan_id, ...body }: { plan_id: string; trip_ids: string[]; new_date: string; reason?: string }) =>
      apiClient.post(`/tms/dispatch/plans/${plan_id}/move-date`, body, { timeout: 120_000 }).then(r => r.data.data as DispatchPlan & {
        moved: { trips: number; group_codes: string[]; lines: number; slots_released: number; blocked: { group_code: string; seq: number; reason: string }[]; target_plan_id: string; target_created: boolean; target_status: string; plan_status: string; replan_error: string | null }
      }),
    onSuccess: p => { putDispatchPlan(qc, p); invalidateDispatch(qc); for (const k of [['khvc'], ['do-sap'], ['gdos'], ['gdos-paged'], ['tms-orders-paged'], ['trip-flow']]) qc.invalidateQueries({ queryKey: k }) },
  })
}
export function useDispatchPlan(id: string | null) {
  return useQuery({
    queryKey: ['dispatch-plan', id], enabled: !!id, staleTime: 15_000,
    queryFn: async () => (await apiClient.get(`/tms/dispatch/plans/${id}`)).data.data as DispatchPlan,
  })
}
export function useCreateDispatchPlan() {
  const qc = useQueryClient()
  return useMutation({
    // force (03/10): nháp của NGƯỜI KHÁC vừa cập nhật ⇒ 409 PLAN_RECENTLY_EDITED, người bấm xác nhận ghi đè rồi gửi lại với force
    // reuse (07/10, nút "Xem đơn"): đã có kế hoạch đang mở của kho × ngày × mảng ⇒ server trả lại đúng kế hoạch đó (`reused`), không thay
    mutationFn: (body: { warehouse_id: string; plan_date: string; segment?: DispatchSegment; max_drops?: number; allow_mix_channels?: boolean; underload_pct?: number | null; load_bands?: DispatchLoadBands; load_bypass?: boolean; force?: boolean; reuse?: boolean }) =>
      apiClient.post('/tms/dispatch/plan', body, { timeout: 120_000 }).then(r => r.data.data as DispatchPlan & { reused?: boolean }),
    onSuccess: () => { invalidateDispatch(qc); qc.invalidateQueries({ queryKey: ['warehouses'] }) },
  })
}
export function useUpdateDispatchTrip() {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: DISPATCH_WRITE_KEY,
    mutationFn: ({ id, ...body }: { id: string; vehicle_model_id?: string | null; vehicle_model_ids?: string[]; transport_company_id?: string | null; locked?: boolean; allow_mix_categories?: boolean | null; allow_extra_drops?: boolean }) => apiClient.patch(`/tms/dispatch/trips/${id}`, body).then(r => r.data.data as DispatchTrip & { _plan?: DispatchPlanBits }),
    // 06/10: vá đúng xe vừa sửa (+ tổng kết, dấu) vào kế hoạch đang giữ — không tải lại cả kế hoạch
    onSuccess: ({ _plan, ...trip }) => patchDispatchPlanOf(qc, trip.id, p => applyDispatchTrip(p, trip, _plan)),
  })
}
export function useMoveDispatchOd() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ trip_id, od_number, to_trip_id }: { trip_id: string; od_number: string; to_trip_id?: string }) =>
      apiClient.post(`/tms/dispatch/trips/${trip_id}/move-od`, { od_number, ...(to_trip_id ? { to_trip_id } : {}) }).then(r => r.data.data as DispatchPlan),
    onSuccess: () => invalidateDispatch(qc),
  })
}
export function useConfirmDispatchPlan() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.post(`/tms/dispatch/plans/${id}/confirm`, {}, { timeout: 120_000 }).then(r => r.data.data as { plan_id: string; status: DispatchPlan['status']; trips: number; tendered: number; tendered_group_codes: string[]; discarded_empty: number; lines: number; group_codes: string[]; unchanged?: number; removed?: number; replan: Record<string, unknown> | null; replan_error: string | null; derive_failed: boolean; derive_message: string | null; rolled_back?: boolean }),
    onSuccess: () => { invalidateDispatch(qc); for (const k of [['khvc'], ['do-sap'], ['gdos'], ['gdos-paged']]) qc.invalidateQueries({ queryKey: k }) },
  })
}
type TripSettleResult = { trip_id: string; group_code: string; trip_status: DispatchTripStatus; plan_status: DispatchPlan['status']; lines?: number; replan_error?: string | null; derive_failed?: boolean; derive_message?: string | null; rolled_back?: boolean }
/** Chốt MỘT xe của kế hoạch đang chờ ĐVVT (xe nháp / xe bị từ chối đã đổi ĐVVT): ĐVVT không cần phản hồi ⇒ vào Kế hoạch xuất ngay, cần ⇒ chờ. */
export function useSettleDispatchTrip() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (tripId: string) => apiClient.post(`/tms/dispatch/trips/${tripId}/settle`, {}, { timeout: 120_000 }).then(r => r.data.data as TripSettleResult),
    onSuccess: () => { invalidateDispatch(qc); for (const k of [['khvc'], ['do-sap'], ['gdos'], ['gdos-paged']]) qc.invalidateQueries({ queryKey: k }) },
  })
}
/** Ghi câu trả lời của ĐVVT cho xe đang chờ (đợt A: điều vận ghi thay sau khi gọi/Zalo). */
export function useRespondDispatchTrip() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ tripId, accept, note }: { tripId: string; accept: boolean; note?: string }) => apiClient.post(`/tms/dispatch/trips/${tripId}/respond`, { accept, ...(note ? { note } : {}) }, { timeout: 120_000 }).then(r => r.data.data as TripSettleResult),
    onSuccess: () => { invalidateDispatch(qc); for (const k of [['khvc'], ['do-sap'], ['gdos'], ['gdos-paged']]) qc.invalidateQueries({ queryKey: k }) },
  })
}
export function useDiscardDispatchPlan() {
  const qc = useQueryClient()
  // 23/10: XOÁ KẾ HOẠCH (mọi trạng thái) — xe đã vào Kế hoạch xuất bị gỡ ⇒ chuyến bên Xuất ngừng, khung giờ nhả
  return useMutation({ mutationFn: (id: string) => apiClient.delete(`/tms/dispatch/plans/${id}`, { timeout: 120_000 }).then(r => r.data.data as { id: string; status: DispatchPlan['status']; discarded_trips: number; removed_from_khvc?: number; replan_error?: string | null }), onSuccess: () => { invalidateDispatch(qc); for (const k of [['khvc'], ['do-sap'], ['gdos'], ['gdos-paged'], ['trip-flow']]) qc.invalidateQueries({ queryKey: k }) } })
}

// MỘT lần tải cho mọi biến thể (28/11, đo hạn mức): trước đây mỗi cặp (chỉ đang dùng, loại) là một khoá riêng ⇒ cùng danh mục
// ~110 công ty (~34 KB) tải lại 3–4 lần mỗi phiên khi đi qua Tồn kho · Đặt lịch · Cài đặt TMS · Đăng ký cổng. Nay tải trọn một lần
// (server vẫn cắt theo ĐVVT của người dùng) rồi lọc tại máy bằng đúng luật server từng áp: is_active = true · type khớp chính xác.
export function useTransportCompanies(onlyActive = false, type?: 'NCC' | 'ĐVVT') {
  return useQuery({
    queryKey: ['tms-transport-companies', 'all'],
    staleTime: 30 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/tms/transport-companies')
      return data.data as TransportCompany[]
    },
    select: (rows: TransportCompany[]) => (onlyActive || type)
      ? rows.filter(c => (!onlyActive || c.is_active === true) && (!type || c.type === type))
      : rows,
  })
}

export function useCreateTransportCompany() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { code: string; name: string; type?: 'ĐVVT' | 'NCC'; contact_name?: string; contact_phone?: string; alias_codes?: string; tender_required?: boolean }) =>
      apiClient.post('/tms/transport-companies', body).then(r => r.data.data as TransportCompany),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tms-transport-companies'] }),
  })
}

/** Nhập Excel NCC / ĐVVT; preflight = chỉ kiểm, không ghi */
export function useUploadTransportCompanies(type: 'NCC' | 'ĐVVT') {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ file, preflight }: { file: File; preflight?: boolean }): Promise<UploadResult & Partial<UploadPreflight>> => {
      const { body, headers } = await excelUploadBody(file)
      return apiClient.post('/tms/transport-companies/upload', body, { headers, params: { type, ...(preflight ? { preflight: 1 } : {}) }, timeout: 60000 }).then(r => r.data.data)
    },
    onSuccess: (_d, v) => { if (!v.preflight) qc.invalidateQueries({ queryKey: ['tms-transport-companies'] }) },
  })
}

export function useUpdateTransportCompany() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; code?: string; name?: string; type?: 'ĐVVT' | 'NCC'; contact_name?: string; contact_phone?: string; is_active?: boolean; alias_codes?: string; tender_required?: boolean }) =>
      apiClient.put(`/tms/transport-companies/${id}`, body).then(r => r.data.data as TransportCompany),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tms-transport-companies'] }),
  })
}

export function useTmsVehicles(params?: { ncc_id?: string; is_active?: string; unassigned?: string; pool_branches?: string }, enabled = true) {
  return useQuery({
    queryKey: ['tms-vehicles', params],
    enabled,
    staleTime: 30 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/tms/vehicles', { params })
      return data.data as TmsVehicle[]
    },
  })
}

// Danh mục XE phân trang SERVER — tab "Xe" trước đây nạp cả đội xe (4.953 xe = 2.300KB) rồi lọc
// client; biển số xe thuộc nhóm danh mục KHÔNG được nạp cả vào trình duyệt (CLAUDE.md).
export interface TmsVehiclesPage {
  items: TmsVehicle[]; total: number; active: number; inactive: number; page: number; page_size: number
}
export function useTmsVehiclesPaged(
  params: { ncc_ids?: string[]; vehicle_type_ids?: string[]; is_active?: string; search?: string; page: number; page_size: number },
  enabled = true,
) {
  return useQuery({
    queryKey: ['tms-vehicles-paged', params],
    enabled,
    placeholderData: prev => prev,
    queryFn: async () => {
      const { ncc_ids, vehicle_type_ids, ...rest } = params
      const { data } = await apiClient.get('/tms/vehicles', {
        params: {
          ...rest,
          ...(ncc_ids?.length          ? { ncc_ids:          ncc_ids.join(',')          } : {}),
          ...(vehicle_type_ids?.length ? { vehicle_type_ids: vehicle_type_ids.join(',') } : {}),
        },
      })
      return data.data as TmsVehiclesPage
    },
  })
}

// Xe ĐÃ KHAI lòng thùng (has_box=1) — sơ đồ xếp xe 3D nạp sẵn dropdown chọn xe (vài chục xe,
// không nạp cả đội ~950 chiếc; xe khác vẫn tra được bằng ô tìm theo biển số)
export function useTmsVehiclesWithBox(enabled = true) {
  return useQuery({
    queryKey: ['tms-vehicles-with-box'],
    enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/tms/vehicles', { params: { has_box: 1, is_active: true, limit: 200 } })
      return (data.data ?? []) as TmsVehicle[]
    },
  })
}

// Danh mục MÃ PALLET (Material.is_pallet_carrier) — sơ đồ xếp xe 3D lấy quy cách chân/đế + màu vẽ
// từ đây (vài dòng; BE bỏ cắt scope loại hàng cho nhánh này vì là tham số VẼ dùng chung)
export function usePalletCarrierMaterials(enabled = true) {
  return useQuery({
    queryKey: ['materials-pallet-carriers'],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/masterdata/materials', {
        params: { pallet_carrier: 1, active: true, limit: 50 },
      })
      return (data.data ?? []) as Material[]
    },
  })
}

export function useCreateTmsVehicle() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { ncc_id: string; license_plate: string; vehicle_type_id: string; box_length_mm?: number | null; box_width_mm?: number | null; box_height_mm?: number | null }) =>
      apiClient.post('/tms/vehicles', body).then(r => r.data.data as TmsVehicle),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tms-vehicles'] })
      qc.invalidateQueries({ queryKey: ['tms-vehicles-paged'] })
    },
  })
}

export function useUpdateTmsVehicle() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; ncc_id?: string; license_plate?: string; vehicle_type_id?: string; is_active?: boolean; box_length_mm?: number | null; box_width_mm?: number | null; box_height_mm?: number | null }) =>
      apiClient.put(`/tms/vehicles/${id}`, body).then(r => r.data.data as TmsVehicle),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tms-vehicles'] })
      qc.invalidateQueries({ queryKey: ['tms-vehicles-paged'] })
    },
  })
}

export function useDeleteTmsVehicle() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/tms/vehicles/${id}`).then(r => r.data.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tms-vehicles'] })
      qc.invalidateQueries({ queryKey: ['tms-vehicles-paged'] })
      qc.invalidateQueries({ queryKey: ['employees'] })
    },
  })
}

export function useDeleteTransportCompany() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/tms/transport-companies/${id}`).then(r => r.data.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tms-transport-companies'] })
      qc.invalidateQueries({ queryKey: ['tms-vehicles'] })
      qc.invalidateQueries({ queryKey: ['employees'] })
    },
  })
}

// ── TMS Delivery Slots ────────────────────────────────────────────────────────

export function useDeliverySlots(params?: { date?: string; warehouse_id?: string; direction?: string }) {
  return useQuery({
    queryKey: ['tms-delivery-slots', params],
    queryFn: async () => {
      const { data } = await apiClient.get('/tms/slots', { params })
      return data.data as import('@/types').DeliverySlot[]
    },
    enabled: !!params?.date && !!params?.warehouse_id,
  })
}

export function useGenerateSlots() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { warehouse_id: string; dates: string[] }) =>
      apiClient.post('/tms/slots/generate', body).then(r => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tms-delivery-slots'] }),
  })
}

// ── TMS Orders ───────────────────────────────────────────────────────────────

// ─── Lưới Kế hoạch vận chuyển: PHÂN TRANG SERVER ────────────────────────────────────────────────
// Đơn vị trang = CỤM xe gom (đơn chủ + đơn gom chung xe) → lưới rowspan không bị cắt ngang trang;
// vì thế số đơn mỗi trang xê dịch, `page_from`/`page_to` do SERVER trả (FE không tự nhân page*size).
export type TmsListFilterParams = {
  date_from: string; date_to: string; warehouse_id?: string
  directions?: string[]; dvvt?: string[]; wh_types?: string[]; vehicle_types?: string[]
  slot_ids?: string[]; unbooked?: boolean
  search?: string          // ô tìm nhanh — LỌC TRÊN SERVER (lưới phân trang, lọc client chỉ soi 1 trang)
}
export type TmsOrdersPage = {
  rows: import('@/types').TmsOrder[]
  total: number; total_pages: number; page_from: number; page_to: number
}
export type TmsOrdersSummary = { orders: number; vehicles: number; boxes: number; pallets: number; tons: number; done: number }
export type TmsOrdersFacets = { dvvt: { id: string; name: string }[]; wh_types: string[]; vehicle_types: string[]; npp_names: string[] }

export function tmsCsvParams(p: TmsListFilterParams) {
  const j = (a?: string[]) => (a?.length ? a.join(',') : undefined)
  return {
    date_from: p.date_from, date_to: p.date_to, warehouse_id: p.warehouse_id || undefined,
    directions: j(p.directions), dvvt: j(p.dvvt), wh_types: j(p.wh_types),
    vehicle_types: j(p.vehicle_types), slot_ids: j(p.slot_ids),
    unbooked: p.unbooked ? '1' : undefined,
    search: p.search?.trim() || undefined,
  }
}

export function useTmsOrdersPaged(params: (TmsListFilterParams & { page: number; page_size: number }) | undefined) {
  const qp = params ? { ...tmsCsvParams(params), page: params.page, page_size: params.page_size } : undefined
  return useQuery({
    queryKey: ['tms-orders-paged', qp],
    enabled: !!params,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data } = await apiClient.get('/tms/orders', { params: qp })
      return data.data as TmsOrdersPage
    },
  })
}

export function useTmsOrdersSummary(params?: TmsListFilterParams) {
  const qp = params ? tmsCsvParams(params) : undefined
  return useQuery({
    queryKey: ['tms-orders-summary', qp],
    enabled: !!params,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data } = await apiClient.get('/tms/orders/summary', { params: qp })
      return data.data as TmsOrdersSummary
    },
  })
}

export function useTmsOrdersFacets(params?: { date_from: string; date_to: string; warehouse_id?: string }) {
  return useQuery({
    queryKey: ['tms-orders-facets', params],
    enabled: !!params,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data } = await apiClient.get('/tms/orders/facets', { params })
      return data.data as TmsOrdersFacets
    },
  })
}

// Đơn có thể GOM CHUNG XE với đơn đang đặt lịch (cùng ngày/ĐVVT/hướng, xe chính còn PENDING).
// Hỏi server vì danh sách đã phân trang — trước đây lọc trong mảng đơn tải sẵn ở máy.
export function useConsolidatableOrders(orderId?: string) {
  return useQuery({
    queryKey: ['tms-consolidatable', orderId],
    enabled: !!orderId,
    staleTime: 10_000,
    queryFn: async () => {
      const { data } = await apiClient.get('/tms/orders/consolidatable', { params: { order_id: orderId } })
      return data.data as import('@/types').TmsOrder[]
    },
  })
}

export type TransferGDO = {
  id: string; group_code: string; shipto_party: string | null; transfer_status: string | null
  status?: string   // trạng thái GDO nguồn — != COMPLETED nghĩa là kho xuất đang gỡ HT để sửa (badge "Kho đang sửa")
  delivery_date?: string | null
  dvvt?: string | null
  license_plate?: string | null
  warehouse?: { id: string; code: string; name: string } | null
  delivery_codes?: string[]
  customer_label?: string | null   // tên KH (DO đầu) — hiển thị "Kho nhận" cho lệnh OTHER không có kho đích
}
export type TransferOrder = import('@/types').TmsOrder & {
  transfer_gdo?: TransferGDO | null
  receiving_started_at?: string | null
  actual_received?: number
  delivery_mode?: string | null   // 'SELF' (kho NONE / khách ngoài: tài xế tự Hoàn thành) | 'SCAN'/null (nhận-quét)
}

// destination_warehouse_id: nếu truyền, lọc theo kho nhận (dùng ở Inbound để hiển thị đúng kho)
// Nếu không truyền: hiển thị tất cả lệnh TRANSFER (dùng ở TMS Bookings)
export function useTransferOrders(destination_warehouse_id?: string, range?: { from?: string; to?: string }) {
  return useQuery({
    queryKey: ['tms-orders-transfer', destination_warehouse_id ?? 'all', range?.from ?? '', range?.to ?? ''],
    queryFn: async () => {
      const params: Record<string, string> = { source_type: 'TRANSFER' }
      if (destination_warehouse_id) params.destination_warehouse_id = destination_warehouse_id
      // Lọc server-side theo ngày lệnh — lệnh chuyển kho tích lũy vô hạn, kéo ALL sẽ phình theo thời gian
      if (range?.from) params.date_from = range.from
      if (range?.to)   params.date_to = range.to
      const { data } = await apiClient.get('/tms/orders', { params })
      return data.data as TransferOrder[]
    },
  })
}

export type TransferGoodsRow = {
  material_id: string
  material_code: string | null
  material_name: string | null
  unit: string | null
  // BASE UNIT: planned_boxes/actual_boxes = BASE; units để FE quy đổi hiển thị (thùng quy đổi)
  units_per_carton?: number | null
  entry_unit?: string | null
  base_unit?: string | null
  planned_boxes: number
  actual_boxes: number
  no_qr_tracking?: boolean
  pallets: { pallet_code: string; cartons_outbound: number; cartons_inbound: number; inbound_at: string | null }[]
}

export function useTransferGoods(orderId?: string | null) {
  return useQuery({
    queryKey: ['transfer-goods', orderId],
    queryFn: async () => {
      const { data } = await apiClient.get(`/tms/orders/${orderId}/transfer-goods`)
      return data.data as TransferGoodsRow[]
    },
    enabled: !!orderId,
    staleTime: 0,
  })
}

// Dòng hàng của lệnh XUẤT theo Số xe (Kế hoạch xuất + VL06O) — read-only cho điều vận lúc booking.
// Chuyến chờ dữ liệu SAP: lines rỗng + awaiting_dos, KHÔNG chặn thao tác booking nào.
export type PlanGoodsData = {
  gdo_status: string | null
  awaiting_sap: boolean
  awaiting_dos: string[]
  plan_dropped: boolean
  lines: {
    do_refs: string[]; npp: string | null
    material_code: string | null; material_name: string | null
    qty_base: number; scanned_base: number
    base_unit: string | null; entry_unit: string | null; units_per_carton: number | null
  }[]
}

export function usePlanGoods(orderId?: string | null, enabled = true) {
  return useQuery({
    queryKey: ['tms-plan-goods', orderId],
    queryFn: async () => {
      const { data } = await apiClient.get(`/tms/orders/${orderId}/plan-goods`)
      return data.data as PlanGoodsData
    },
    enabled: !!orderId && enabled,
    staleTime: 0,
  })
}

export type MaterialSummaryRow = {
  material_id: string
  material_code: string
  material_name: string
  unit: string
  planned_boxes: number
  actual_boxes: number
  diff: number
}

// Tổng hợp theo mã hàng across danh sách đơn (band tra cứu). order_ids = các đơn ĐÃ lọc trên UI → band khớp list.
// Theo danh sách id — dùng cho tab Chuyển kho (danh sách nhỏ, chưa phân trang).
export function useMaterialSummary(orderIds: string[], enabled: boolean) {
  return useQuery({
    queryKey: ['tms-material-summary', [...orderIds].sort().join(',')],
    queryFn: async () => {
      const { data } = await apiClient.post('/tms/orders/material-summary', { order_ids: orderIds })
      return data.data as MaterialSummaryRow[]
    },
    enabled: enabled && orderIds.length > 0,
    staleTime: 15_000,
  })
}

// Band "Tổng hợp mã hàng" của lưới Kế hoạch: gửi CỜ bộ lọc (BE tự resolve đơn NHẬP của bộ lọc) —
// danh sách đã phân trang nên client không còn đủ id, và nhồi hàng nghìn id qua mạng là sai luật.
export function useMaterialSummaryByFilter(filter?: Record<string, string | undefined>) {
  return useQuery({
    queryKey: ['tms-material-summary', filter],
    enabled: !!filter,
    queryFn: async () => {
      const { data } = await apiClient.post('/tms/orders/material-summary', { by_filter: true, filter })
      return data.data as MaterialSummaryRow[]
    },
    staleTime: 15_000,
  })
}

export function useConfirmTransferReceipt() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (orderId: string) =>
      apiClient.post(`/tms/orders/${orderId}/confirm-receipt`).then(r => r.data.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tms-orders-transfer'] })
      qc.invalidateQueries({ queryKey: ['gdos'] })
      invalidateInbound(qc)
    },
  })
}

// Booking SELF (kho nhận NONE / khách ngoài): tài xế TỰ HOÀN THÀNH — không nhận-quét, không tạo tồn.
export function useSelfCompleteTransfer() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (orderId: string) =>
      apiClient.post(`/tms/orders/${orderId}/self-complete`).then(r => r.data.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tms-orders-transfer'] })
      qc.invalidateQueries({ queryKey: ['gdos'] })
    },
  })
}

export function useCancelTransferReceipt() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (orderId: string) =>
      apiClient.post(`/tms/orders/${orderId}/cancel-receipt`).then(r => r.data.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tms-orders-transfer'] })
      qc.invalidateQueries({ queryKey: ['gdos'] })
      invalidateInbound(qc)
      qc.invalidateQueries({ queryKey: ['inbound-by-gdo'] })
    },
  })
}

export function useCreateOneInbound() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ tmsOrderId, ...body }: { tmsOrderId: string; material_id: string; production_date?: string; planned_cartons?: number }) =>
      apiClient.post(`/tms/orders/${tmsOrderId}/create-one-inbound`, body).then(r => r.data.data),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ['inbound-by-gdo'] })
      invalidateInbound(qc)
      qc.invalidateQueries({ queryKey: ['transfer-goods', v.tmsOrderId] })
    },
  })
}

export function useActiveImportsByGdo(gdoId?: string | null) {
  return useQuery({
    queryKey: ['inbound-by-gdo', gdoId],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/inbound-orders', { params: { from_gdo_id: gdoId } })
      return data.data as {
        material_id: string; status: string; id: string; import_code: string
        planned_cartons: number | null; planned_pallets?: number | null; total_cartons?: number
        posm_entry_id?: string | null
        transfer_production_date?: string | null
        // BASE UNIT: planned_cartons/total_cartons = BASE; material.units để FE quy đổi hiển thị (giữ base cho save)
        material?: { no_qr_tracking?: boolean | null; units_per_carton?: number | null; entry_unit?: string | null; base_unit?: string | null } | null
      }[]
    },
    enabled: !!gdoId,
    staleTime: 15_000,
  })
}

type OrderWriteBody = {
  order_code?: string; date?: string; warehouse_id?: string
  ncc_id?: string | null; npp_name?: string | null
  vehicle_type?: string | null; direction?: string | null; warehouse_type?: string | null
  planned_boxes?: number | null; planned_pallets?: number | null; planned_tons?: number | null
  gdo_refs?: string | null; notes?: string | null; status?: string
  eta?: string | null
}

// ── Cache lưới Kế hoạch (đã phân trang server) ──────────────────────────────────────────────────
// Cache là { rows, total… } chứ KHÔNG còn là mảng đơn; và mỗi lần đổi dòng thì TỔNG cũng đổi.
// Gom 4 helper để mọi mutation chạm đủ cả 2 (rows + summary) — sót 1 chỗ là số liệu lệch im lặng.
type QC = ReturnType<typeof useQueryClient>
type TmsOrderT = import('@/types').TmsOrder
const tmsOrdersCancel = (qc: QC) => qc.cancelQueries({ queryKey: ['tms-orders-paged'] })
const tmsOrdersSnapshot = (qc: QC) =>
  qc.getQueriesData({ queryKey: ['tms-orders-paged'] }) as [unknown, unknown][]
function tmsOrdersPatch(qc: QC, fn: (rows: TmsOrderT[]) => TmsOrderT[]) {
  qc.setQueriesData<TmsOrdersPage>({ queryKey: ['tms-orders-paged'] },
    old => (old?.rows ? { ...old, rows: fn(old.rows) } : old))
}
function tmsOrdersInvalidate(qc: QC) {
  qc.invalidateQueries({ queryKey: ['tms-orders-paged'] })
  qc.invalidateQueries({ queryKey: ['tms-orders-summary'] })
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tmsRollback = (qc: QC) => (_e: unknown, _v: unknown, ctx: any) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ctx?.snapshots?.forEach(([k, d]: any) => qc.setQueryData(k, d))

export function useCreateOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: OrderWriteBody) =>
      apiClient.post('/tms/orders', body).then(r => r.data.data as import('@/types').TmsOrder),
    onSuccess: () => { tmsOrdersInvalidate(qc); qc.invalidateQueries({ queryKey: ['tms-orders-facets'] }) },
  })
}

export function useUpdateOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: OrderWriteBody & { id: string }) =>
      apiClient.patch(`/tms/orders/${id}`, body).then(r => r.data.data as import('@/types').TmsOrder),
    onSuccess: () => {
      tmsOrdersInvalidate(qc)
      qc.invalidateQueries({ queryKey: ['tms-orders-transfer'] })
    },
  })
}

export function useDeleteOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/tms/orders/${id}`).then(() => id),
    // Optimistic: gỡ đơn khỏi mọi cache lưới NGAY khi bấm (không chờ refetch — xóa lẻ lẫn hàng loạt đều mượt).
    onMutate: async (id: string) => {
      await tmsOrdersCancel(qc)
      tmsOrdersPatch(qc, rows => rows.filter(o => o.id !== id))
    },
    // Lỗi → refetch trả dòng về (rollback bằng dữ liệu thật, an toàn khi xóa song song nhiều đơn).
    onError: () => tmsOrdersInvalidate(qc),
    onSuccess: () => tmsOrdersInvalidate(qc),
  })
}

export function useBulkCreateOrders() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (orders: OrderWriteBody[]) =>
      apiClient.post('/tms/orders/bulk', { orders }, { timeout: 120000 }).then(r => r.data.data as { inserted: number }),
    onSuccess: () => { tmsOrdersInvalidate(qc); qc.invalidateQueries({ queryKey: ['tms-orders-facets'] }) },
  })
}

export function useBulkUpdateOrderDate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ ids, date }: { ids: string[]; date: string }) =>
      apiClient.patch('/tms/orders/bulk-date', { ids, date }).then(r => r.data.data as { updated: number }),
    onMutate: async ({ ids }) => {
      await tmsOrdersCancel(qc)
      const snapshots = tmsOrdersSnapshot(qc)
      const idSet = new Set(ids)
      tmsOrdersPatch(qc, rows => rows.filter(o => !idSet.has(o.id)))
      return { snapshots }
    },
    onError: tmsRollback(qc),
    onSettled: () => tmsOrdersInvalidate(qc),
  })
}

// ── TMS Vehicle Slots ─────────────────────────────────────────────────────────

type VehicleSlotWriteBody = {
  slot_id?: string | null; license_plate?: string | null
  driver_name?: string | null; driver_phone?: string | null; status?: string
  consolidation_order_ids?: string[]
}

export function useAddVehicleSlot() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (orderId: string) =>
      apiClient.post(`/tms/orders/${orderId}/vehicle-slots`).then(r => r.data.data as import('@/types').TmsVehicleSlot),
    onMutate: async (orderId: string) => {
      await tmsOrdersCancel(qc)
      const snapshots = tmsOrdersSnapshot(qc)
      const tempSlot: import('@/types').TmsVehicleSlot = {
        id: `_temp_${Date.now()}`, order_id: orderId,
        slot_id: null, slot: null, license_plate: null,
        driver_name: null, driver_phone: null, status: 'PENDING', booked_by: null,
        consolidation_group_id: null, is_consolidation_primary: false,
        gate_export_status: null, gate_registered_at: null, gate_entry_at: null, gate_exit_at: null,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }
      tmsOrdersPatch(qc, rows => rows.map(o => o.id === orderId ? { ...o, vehicle_slots: [...o.vehicle_slots, tempSlot] } : o))
      return { snapshots }
    },
    onSuccess: (newSlot) => {
      // Thay thế temp slot bằng real UUID ngay khi server trả về — tránh action button dùng _temp_ id
      tmsOrdersPatch(qc, rows => rows.map(o => o.id === newSlot.order_id
        ? { ...o, vehicle_slots: o.vehicle_slots.map(vs => vs.id.startsWith('_temp_') && vs.order_id === newSlot.order_id ? newSlot : vs) }
        : o))
    },
    onError: tmsRollback(qc),
    onSettled: () => tmsOrdersInvalidate(qc),
  })
}

export function useUpdateVehicleSlot() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: VehicleSlotWriteBody & { id: string }) =>
      apiClient.patch(`/tms/vehicle-slots/${id}`, body).then(r => r.data.data as import('@/types').TmsVehicleSlot),
    onSuccess: (updated) => {
      // Patch booked_count trực tiếp từ server response — không chờ Realtime/refetch
      if (updated.slot_id && updated.slot) {
        qc.setQueriesData<import('@/types').DeliverySlot[]>(
          { queryKey: ['tms-delivery-slots'] },
          old => old?.map(s => s.id === updated.slot_id ? { ...s, booked_count: (updated.slot as import('@/types').DeliverySlot).booked_count } : s)
        )
      }
      tmsOrdersInvalidate(qc)
      qc.invalidateQueries({ queryKey: ['tms-orders-transfer'] })
      qc.invalidateQueries({ queryKey: ['tms-delivery-slots'] })
    },
  })
}

export function useReleaseVehicleSlot() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiClient.patch(`/tms/vehicle-slots/${id}/release`).then(r => r.data.data as import('@/types').TmsVehicleSlot),
    onMutate: async (id: string) => {
      suppressTmsOrdersRealtime(5000)
      await tmsOrdersCancel(qc)
      const snapshots = tmsOrdersSnapshot(qc)
      tmsOrdersPatch(qc, rows => rows.map(o => ({
        ...o,
        vehicle_slots: o.vehicle_slots.map(vs => vs.id === id
          ? { ...vs, slot_id: null, slot: null, license_plate: null, driver_phone: null, status: 'PENDING', consolidation_group_id: null, is_consolidation_primary: false, gate_export_status: null, gate_registered_at: null, gate_entry_at: null, gate_exit_at: null }
          : vs
        ),
      })))
      return { snapshots }
    },
    onError: tmsRollback(qc),
    onSettled: () => {
      suppressTmsOrdersRealtime(2500)
      tmsOrdersInvalidate(qc)
      qc.invalidateQueries({ queryKey: ['tms-delivery-slots'] })
    },
  })
}

export function useRevokeVehicleSlot() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiClient.patch(`/tms/vehicle-slots/${id}/revoke`).then(r => r.data.data as import('@/types').TmsVehicleSlot),
    onMutate: async (id: string) => {
      suppressTmsOrdersRealtime(5000)
      await tmsOrdersCancel(qc)
      const snapshots = tmsOrdersSnapshot(qc)
      tmsOrdersPatch(qc, rows => rows.map(o => ({
        ...o,
        vehicle_slots: o.vehicle_slots.map(vs => vs.id === id
          ? { ...vs, slot_id: null, slot: null, license_plate: null, driver_phone: null, status: 'PENDING', consolidation_group_id: null, is_consolidation_primary: false, gate_export_status: null, gate_registered_at: null, gate_entry_at: null, gate_exit_at: null }
          : vs
        ),
      })))
      return { snapshots }
    },
    onError: tmsRollback(qc),
    onSettled: () => {
      suppressTmsOrdersRealtime(2500)
      tmsOrdersInvalidate(qc)
      qc.invalidateQueries({ queryKey: ['tms-delivery-slots'] })
    },
  })
}

// ── Gate Registrations (cho Inbound NCC picker) ──────────────────────────────

export function useActiveGateRegistrations(params?: {
  date?: string; date_from?: string; date_to?: string
  warehouse_id?: string; warehouse_type?: string; direction?: string; status?: string
}) {
  return useQuery({
    queryKey: ['gate-registrations', params],
    queryFn: async () => {
      const { data } = await apiClient.get('/tms/gate-registrations', { params })
      return data.data as any[]
    },
    enabled: !!((params?.date || params?.date_from) && params?.warehouse_id),
  })
}

// ── Inbound Plan Lines (kế hoạch nhập ngoài NCC) ─────────────────────────────

export function useInboundPlanLines(params?: {
  date?: string; date_from?: string; date_to?: string; warehouse_id?: string; tms_order_id?: string
}) {
  return useQuery({
    queryKey: ['inbound-plan-lines', params],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/inbound-plan', { params })
      return data.data as any[]
    },
    enabled: !!(params?.tms_order_id || ((params?.date || params?.date_from) && params?.warehouse_id)),
  })
}

export function useCreatePlanLine() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: {
      date: string; warehouse_id: string; warehouse_type?: string; vehicle_type?: string
      ncc_id?: string; material_id?: string; po_number?: string
      planned_boxes?: number; planned_pallets?: number
    }) => apiClient.post('/wms/inbound-plan', body).then(r => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['inbound-plan-lines'] }),
  })
}

export function useBulkCreatePlanLines() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (lines: Record<string, unknown>[]) =>
      apiClient.post('/wms/inbound-plan/bulk', { lines }).then(r => r.data.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['inbound-plan-lines'] })
      tmsOrdersInvalidate(qc)
    },
  })
}

export function useUpdatePlanLine() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: {
      id: string
      material_id?: string; po_number?: string; planned_boxes?: number; planned_pallets?: number
      date?: string; warehouse_type?: string | null; vehicle_type?: string | null; ncc_id?: string | null
    }) =>
      apiClient.patch(`/wms/inbound-plan/${id}`, body).then(r => r.data.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['inbound-plan-lines'] })
      tmsOrdersInvalidate(qc)
      qc.invalidateQueries({ queryKey: ['inbound-report'] })
    },
  })
}

export function useDeletePlanLine() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/wms/inbound-plan/${id}`).then(() => id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['inbound-plan-lines'] })
      tmsOrdersInvalidate(qc)
    },
  })
}

export function useCancelPlanLine() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, cancel_reason }: { id: string; cancel_reason: string }) =>
      apiClient.patch(`/wms/inbound-plan/${id}/cancel`, { cancel_reason }).then(r => r.data.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['inbound-plan-lines'] })
      tmsOrdersInvalidate(qc)
    },
  })
}

// Fetch plan lines cho 1 TmsOrder (dùng trong booking detail)
export function usePlanLinesByOrder(orderId: string | null) {
  return useQuery({
    queryKey: ['inbound-plan-lines-by-order', orderId],
    enabled: !!orderId,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/inbound-plan', { params: { tms_order_id: orderId } })
      return data.data as any[]
    },
  })
}

// Fetch bảng so sánh kế hoạch vs thực tế cho 1 TmsOrder
export function usePlanVsActual(orderId: string | null) {
  return useQuery({
    queryKey: ['plan-vs-actual', orderId],
    enabled: !!orderId,
    queryFn: async () => {
      const { data } = await apiClient.get(`/tms/orders/${orderId}/plan-vs-actual`)
      return data.data as any[]
    },
  })
}

// Upload plan lines trực tiếp vào 1 TmsOrder đã có
export function useBulkCreatePlanLinesForOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ tms_order_id, lines }: { tms_order_id: string; lines: Record<string, unknown>[] }) =>
      apiClient.post('/wms/inbound-plan/bulk-for-order', { tms_order_id, lines }).then(r => r.data.data),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['inbound-plan-lines-by-order', vars.tms_order_id] })
      qc.invalidateQueries({ queryKey: ['plan-vs-actual', vars.tms_order_id] })
      qc.invalidateQueries({ queryKey: ['inbound-plan-lines'] })
      tmsOrdersInvalidate(qc)
    },
  })
}

export function useDeleteVehicleSlot() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/tms/vehicle-slots/${id}`).then(() => id),
    onMutate: async (id: string) => {
      await tmsOrdersCancel(qc)
      const snapshots = tmsOrdersSnapshot(qc)
      tmsOrdersPatch(qc, rows => rows.map(o => ({ ...o, vehicle_slots: o.vehicle_slots.filter(vs => vs.id !== id) })))
      return { snapshots }
    },
    onError: tmsRollback(qc),
    onSettled: () => {
      tmsOrdersInvalidate(qc)
      qc.invalidateQueries({ queryKey: ['tms-delivery-slots'] })
    },
  })
}

// Báo cáo nhập hàng: KH vs thực tế theo date range
export type InboundReportRow = {
  date: string; warehouse_name: string; po_number: string
  ncc_code: string; ncc_name: string
  material_code: string; material_name: string; unit: string; material_category: string
  planned_boxes: number; actual_boxes: number; pct: number | null
  plan_line_id?: string
  note?: string | null
}

export function useInboundReport(params?: { date_from: string; date_to: string; warehouse_id?: string }) {
  return useQuery({
    queryKey: ['inbound-report', params],
    queryFn: async () => {
      const { data } = await apiClient.get('/tms/reports/inbound', { params })
      return data.data as InboundReportRow[]
    },
    enabled: !!(params?.date_from && params?.date_to),
  })
}

// ═══ HR — Lịch làm việc & Chấm công ═══════════════════════════════════════════

export type SkillRow = {
  id: string; job_title_id: string | null; job_title: string | null
  name: string; shift_tag: string | null; sort_order: number; is_active: boolean
}

// Danh mục skill — theo chức danh (job_title_id), phòng (department_id), hoặc tất cả (all)
export function useSkills(params: { job_title_id?: string; job_title_ids?: string; department_id?: string; all?: boolean; include_inactive?: boolean; with_descendants?: boolean }, enabled = true) {
  const { all, ...rest } = params
  return useQuery({
    queryKey: ['hr-skills', params],
    enabled: enabled && !!(params.job_title_id || params.job_title_ids || params.department_id || all),
    queryFn: async () => {
      const { data } = await apiClient.get('/hr/skills', { params: rest })
      return data.data as SkillRow[]
    },
  })
}

export function useCreateSkill() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { job_title_id: string; name: string; shift_tag?: string | null; sort_order?: number }) =>
      apiClient.post('/hr/skills', body).then(r => r.data.data),
    onSettled: () => { qc.invalidateQueries({ queryKey: ['hr-skills'] }); qc.invalidateQueries({ queryKey: ['hr-emp-skills'] }) },
  })
}
export function useUpdateSkill() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; name?: string; shift_tag?: string | null; sort_order?: number; is_active?: boolean }) =>
      apiClient.put(`/hr/skills/${id}`, body).then(r => r.data.data),
    onSettled: () => { qc.invalidateQueries({ queryKey: ['hr-skills'] }); qc.invalidateQueries({ queryKey: ['hr-emp-skills'] }) },
  })
}
export function useDeleteSkill() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/hr/skills/${id}`).then(r => r.data.data),
    onSettled: () => { qc.invalidateQueries({ queryKey: ['hr-skills'] }); qc.invalidateQueries({ queryKey: ['hr-emp-skills'] }) },
  })
}

// Skill của 1 nhân viên (theo chức danh) + ưu tiên hiện có
export type EmpSkillsResp = {
  job_title_id: string | null
  skills: { id: string; name: string; shift_tag: string | null; sort_order: number; priority: number; job_title_id: string | null; job_title: string | null }[]
}
export function useEmployeeSkills(employeeId?: string, enabled = true) {
  return useQuery({
    queryKey: ['hr-emp-skills', employeeId],
    enabled: enabled && !!employeeId,
    queryFn: async () => {
      const { data } = await apiClient.get(`/hr/employees/${employeeId}/skills`)
      return data.data as EmpSkillsResp
    },
  })
}
export function useSetEmployeeSkills() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ employee_id, skills }: { employee_id: string; skills: { skill_id: string; priority: number }[] }) =>
      apiClient.put(`/hr/employees/${employee_id}/skills`, { skills }).then(r => r.data.data),
    onSettled: (_d, _e, v) => qc.invalidateQueries({ queryKey: ['hr-emp-skills', v.employee_id] }),
  })
}

// ── Nghỉ phép ──
export type LeaveRow = {
  id: string; employee_id: string; warehouse_id: string | null
  date_from: string; date_to: string; leave_type: string | null; reason: string | null
  /** máy chủ đã che lý do + loại nghỉ (đơn của người khác) */
  private?: boolean
  status: 'PENDING' | 'APPROVED' | 'REJECTED'; approved_by: string | null; approved_at: string | null
  created_at: string
  employee: { id: string; name: string; employee_code: string; department_id: string | null; job_title: string | null } | null
}
export function useLeaves(params: { warehouse_id?: string; department_id?: string; employee_id?: string; status?: string; date_from?: string; date_to?: string }, enabled = true) {
  return useQuery({
    queryKey: ['hr-leaves', params],
    enabled,
    queryFn: async () => {
      const { data } = await apiClient.get('/hr/leaves', { params })
      return data.data as LeaveRow[]
    },
  })
}

// Tab Nghỉ phép — PHÂN TRANG SERVER. Lọc ngày mặc định của trang là CẢ NĂM: 6.001 đơn = 3.812KB
// (đo 28/07), sát trần 4,5MB của Vercel ⇒ vượt trần ngay ở màn hình mặc định khi công ty đông.
// `jt` (chức danh) gửi xuống server — lọc client sau khi phân trang là lọc trên đúng 1 trang.
export interface LeavesPage {
  items: LeaveRow[]; total: number; pending: number; approved: number; rejected: number
  page: number; page_size: number
}
export type LeavesPageParams = {
  warehouse_id?: string; department_id?: string; employee_id?: string; jt?: string
  status?: string; date_from?: string; date_to?: string; to_approve?: boolean; direct?: boolean; page: number; page_size: number
}
export function useLeavesPaged(params: LeavesPageParams, enabled = true) {
  return useQuery({
    queryKey: ['hr-leaves-paged', params],
    enabled,
    placeholderData: prev => prev,
    queryFn: async () => {
      const { data } = await apiClient.get('/hr/leaves', { params })
      return data.data as LeavesPage
    },
  })
}

// Xuất Excel đơn nghỉ: phải duyệt HẾT trang, không thì file bị cắt âm thầm theo trang đang xem.
export async function fetchAllLeaves(params: Omit<LeavesPageParams, 'page' | 'page_size'>): Promise<LeaveRow[]> {
  return fetchAllPages(async (page, page_size) => {
    const { data } = await apiClient.get('/hr/leaves', { params: { ...params, page, page_size } })
    const d = data.data as LeavesPage
    return { rows: d.items ?? [], total: d.total ?? 0 }
  }, { pageSize: 500 })
}
// Đơn nghỉ đổi là bảng công đổi theo (duyệt sinh công nghỉ, xoá / từ chối gỡ công)
function invalidateLeaves(qc: ReturnType<typeof useQueryClient>) {
  for (const k of ['hr-leaves', 'hr-leaves-paged', 'hr-attendance', 'hr-attendance-matrix', 'hr-att-report']) qc.invalidateQueries({ queryKey: [k] })
}
export function useCreateLeave() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { employee_id?: string; warehouse_id?: string; date_from: string; date_to: string; leave_type?: string; reason?: string }) =>
      apiClient.post('/hr/leaves', body).then(r => r.data.data),
    onSettled: () => invalidateLeaves(qc),
  })
}
export type DecideLeaveResult = LeaveRow & { conflicts: { work_date: string; prev_kind: string }[]; scheduled?: { work_date: string; layout: string | null; published: boolean }[] }
export function useDecideLeave() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, status, expect }: { id: string; status: 'APPROVED' | 'REJECTED'; expect?: string }) =>
      apiClient.patch(`/hr/leaves/${id}/decide`, { status, expect }).then(r => r.data.data as DecideLeaveResult),
    onSettled: () => invalidateLeaves(qc),
  })
}
export function useDeleteLeave() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/hr/leaves/${id}`).then(r => r.data.data),
    onSettled: () => invalidateLeaves(qc),
  })
}

// ── Layout (mẫu gom skill theo Kho) ──
export type LayoutRow = { id: string; warehouse_id: string; name: string; note: string | null; is_active: boolean; positions: number; people: number }
export type LayoutSkillRow = { id: string; skill_id: string; required_count: number; sort_order: number; name: string; shift_tag: string | null; job_title: string | null; note: string | null }
export type LayoutDetail = { id: string; warehouse_id: string; name: string; note: string | null; is_active: boolean; skills: LayoutSkillRow[]; job_title_ids: string[] }

export function useLayouts(warehouse_id?: string, enabled = true) {
  return useQuery({
    queryKey: ['hr-layouts', warehouse_id],
    enabled,
    queryFn: async () => {
      const { data } = await apiClient.get('/hr/layouts', { params: { warehouse_id } })
      return data.data as LayoutRow[]
    },
  })
}
export function useLayout(id?: string) {
  return useQuery({
    queryKey: ['hr-layout', id],
    enabled: !!id,
    queryFn: async () => {
      const { data } = await apiClient.get(`/hr/layouts/${id}`)
      return data.data as LayoutDetail
    },
  })
}
export function useCreateLayout() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { warehouse_id: string; name: string; note?: string }) => apiClient.post('/hr/layouts', body).then(r => r.data.data as LayoutRow),
    onSettled: () => qc.invalidateQueries({ queryKey: ['hr-layouts'] }),
  })
}
export function useUpdateLayout() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; name?: string; note?: string; is_active?: boolean }) => apiClient.put(`/hr/layouts/${id}`, body).then(r => r.data.data),
    onSettled: (_d, _e, v) => { qc.invalidateQueries({ queryKey: ['hr-layouts'] }); qc.invalidateQueries({ queryKey: ['hr-layout', v.id] }) },
  })
}
export function useDeleteLayout() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/hr/layouts/${id}`).then(r => r.data.data),
    onSettled: () => qc.invalidateQueries({ queryKey: ['hr-layouts'] }),
  })
}
export function useSetLayoutSkills() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ layout_id, skills, keep_others }: { layout_id: string; keep_others?: boolean; skills: { skill_id: string; required_count: number; sort_order?: number; note?: string }[] }) =>
      apiClient.put(`/hr/layouts/${layout_id}/skills`, { skills, keep_others }).then(r => r.data.data),
    onSettled: (_d, _e, v) => { qc.invalidateQueries({ queryKey: ['hr-layout', v.layout_id] }); qc.invalidateQueries({ queryKey: ['hr-layouts'] }) },
  })
}
export function useSetLayoutJobTitles() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ layout_id, job_title_ids }: { layout_id: string; job_title_ids: string[] }) =>
      apiClient.put(`/hr/layouts/${layout_id}/job-titles`, { job_title_ids }).then(r => r.data.data),
    onSettled: (_d, _e, v) => { qc.invalidateQueries({ queryKey: ['hr-layout', v.layout_id] }); qc.invalidateQueries({ queryKey: ['hr-layouts'] }) },
  })
}

// ── Phân công lịch làm việc (theo layout) ──
export type SheetRow = {
  id: string; work_date: string; warehouse_id: string; layout_id: string | null; layout_name: string | null
  warehouse_name: string | null
  status: 'DRAFT' | 'PUBLISHED'; note: string | null; published_at: string | null
  created_at: string | null; updated_at: string | null; created_by: string | null; updated_by: string | null
  total_required: number; total_assigned: number; total_on_leave: number
}
export type SheetDetail = {
  id: string; work_date: string; warehouse_id: string; layout_id: string | null; layout_name: string | null
  status: 'DRAFT' | 'PUBLISHED'; note: string | null; published_at: string | null
  created_at: string | null; updated_at: string | null; created_by: string | null; updated_by: string | null
  skills: { id: string; name: string; shift_tag: string | null; sort_order: number; job_title: string | null }[]
  demands: { id: string; skill_id: string; required_count: number; note: string | null }[]
  assignments: {
    id: string; employee_id: string; skill_id: string | null
    status: 'ASSIGNED' | 'LEAVE' | 'UNASSIGNED'; is_manual: boolean; note: string | null
    employee: { id: string; name: string; employee_code: string; job_title: string | null } | null
  }[]
}
export function useSheets(params: { warehouse_id?: string; layout_id?: string; date_from?: string; date_to?: string; status?: string }, enabled = true) {
  return useQuery({
    queryKey: ['hr-sheets', params],
    enabled,
    queryFn: async () => {
      const { data } = await apiClient.get('/hr/sheets', { params })
      return data.data as SheetRow[]
    },
  })
}
export function useSheet(id?: string) {
  return useQuery({
    queryKey: ['hr-sheet', id],
    enabled: !!id,
    queryFn: async () => {
      const { data } = await apiClient.get(`/hr/sheets/${id}`)
      return data.data as SheetDetail
    },
  })
}
export function useUpsertSheet() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { layout_id: string; work_date: string; note?: string; create_only?: boolean; demands?: { skill_id: string; required_count: number; note?: string }[] }) =>
      apiClient.post('/hr/sheets', body).then(r => r.data.data as { id: string }),
    onSettled: () => { qc.invalidateQueries({ queryKey: ['hr-sheets'] }); qc.invalidateQueries({ queryKey: ['hr-sheet'] }) },
  })
}
export function useAutoAssign() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ sheetId, demands }: { sheetId: string; demands?: { skill_id: string; required_count: number; note?: string }[] }) =>
      apiClient.post(`/hr/sheets/${sheetId}/auto-assign`, { demands }).then(r => r.data.data as { assigned: number; on_leave: number; busy_elsewhere?: number; shortfalls: { skill_id: string; required: number; short: number }[] }),
    onSettled: (_d, _e, v) => { qc.invalidateQueries({ queryKey: ['hr-sheet', v.sheetId] }); qc.invalidateQueries({ queryKey: ['hr-sheets'] }) },
  })
}
export function useAssignOne() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ sheet_id, employee_id, skill_id }: { sheet_id: string; employee_id: string; skill_id: string | null }) =>
      apiClient.post(`/hr/sheets/${sheet_id}/assign-one`, { employee_id, skill_id }).then(r => r.data.data),
    onSettled: (_d, _e, v) => { qc.invalidateQueries({ queryKey: ['hr-sheet', v.sheet_id] }); qc.invalidateQueries({ queryKey: ['hr-sheets'] }) },
  })
}
// đặt danh sách vị trí cho 1 NV (1 người làm nhiều vị trí)
export function useSetPositions() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ sheet_id, employee_id, skill_ids }: { sheet_id: string; employee_id: string; skill_ids: string[] }) =>
      apiClient.post(`/hr/sheets/${sheet_id}/assign-positions`, { employee_id, skill_ids }).then(r => r.data.data),
    onSettled: (_d, _e, v) => { qc.invalidateQueries({ queryKey: ['hr-sheet', v.sheet_id] }); qc.invalidateQueries({ queryKey: ['hr-sheets'] }) },
  })
}
export function usePublishSheet() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, publish }: { id: string; publish: boolean }) =>
      apiClient.post(`/hr/sheets/${id}/publish`, { publish }).then(r => r.data.data),
    onSettled: (_d, _e, v) => { qc.invalidateQueries({ queryKey: ['hr-sheet', v.id] }); qc.invalidateQueries({ queryKey: ['hr-sheets'] }) },
  })
}
// ── Quy tắc nghỉ giữa ca ──
export type ShiftRuleRow = { id: string; from_shift: string; to_shift: string }
export function useShiftRules(enabled = true) {
  return useQuery({
    queryKey: ['hr-shift-rules'], enabled,
    queryFn: async () => { const { data } = await apiClient.get('/hr/shift-rules'); return data.data as ShiftRuleRow[] },
  })
}
export function useCreateShiftRule() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (b: { from_shift: string; to_shift: string }) => apiClient.post('/hr/shift-rules', b).then(r => r.data.data),
    onSettled: () => qc.invalidateQueries({ queryKey: ['hr-shift-rules'] }),
  })
}
export function useDeleteShiftRule() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/hr/shift-rules/${id}`).then(r => r.data.data),
    onSettled: () => qc.invalidateQueries({ queryKey: ['hr-shift-rules'] }),
  })
}

export function useDeleteSheet() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/hr/sheets/${id}`).then(r => r.data.data),
    // xóa lạc quan: bỏ phiếu khỏi mọi cache danh sách ngay, không chờ refetch
    onMutate: (id) => { qc.setQueriesData<SheetRow[]>({ queryKey: ['hr-sheets'] }, old => Array.isArray(old) ? old.filter(s => s.id !== id) : old) },
    onSettled: () => qc.invalidateQueries({ queryKey: ['hr-sheets'] }),
  })
}

// ── Chấm công ──
export type AttendanceRow = {
  id: string; employee_id: string; warehouse_id: string | null; work_date: string
  kind: 'CA1' | 'CA2' | 'CA3' | 'HC' | 'LEAVE'; ot_hours: number; early_leave_hours: number; note: string | null
  employee: { id: string; name: string; employee_code: string; department_id: string | null; job_title: string | null } | null
}
export function useAttendance(params: { warehouse_id?: string; department_id?: string; employee_id?: string; date_from?: string; date_to?: string }, enabled = true) {
  return useQuery({
    queryKey: ['hr-attendance', params],
    enabled,
    queryFn: async () => {
      const { data } = await apiClient.get('/hr/attendance', { params })
      return data.data as AttendanceRow[]
    },
  })
}
export function useUpsertAttendance() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { employee_id?: string; warehouse_id?: string; work_date: string; kind: string; ot_hours?: number; early_leave_hours?: number; note?: string }) =>
      apiClient.post('/hr/attendance', body).then(r => r.data.data),
    onSettled: () => { for (const k of ['hr-attendance', 'hr-attendance-matrix', 'hr-att-report']) qc.invalidateQueries({ queryKey: [k] }) },
  })
}
export function useDeleteAttendance() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/hr/attendance/${id}`).then(r => r.data.data),
    onSettled: () => { for (const k of ['hr-attendance', 'hr-attendance-matrix', 'hr-att-report']) qc.invalidateQueries({ queryKey: [k] }) },
  })
}
export type AttReportRow = {
  employee_id: string; ca1: number; ca2: number; ca3: number; hc: number; leave: number
  ot_hours: number; early_hours: number; work_days: number; total_hours: number
  employee: { id: string; name: string; employee_code: string; department_id: string | null; job_title: string | null } | null
}
export function useAttendanceReport(params: { warehouse_id?: string; department_id?: string; date_from: string; date_to: string }, enabled = true) {
  return useQuery({
    queryKey: ['hr-att-report', params],
    enabled,
    queryFn: async () => {
      const { data } = await apiClient.get('/hr/attendance/report', { params })
      return data.data as AttReportRow[]
    },
  })
}

// ─── XE NÂNG (forklift) — check list an toàn hàng ngày + giờ vận hành ────────
export type ForkliftVehicle = {
  id: string; code: string; name: string | null; warehouse_id: string; is_active: boolean
  created_by: string | null; updated_by: string | null; created_at: string; updated_at: string
  warehouse?: { id: string; code: string; name: string } | null
}
export type ForkliftItem = {
  id: string; label: string; sort_order: number; is_active: boolean
  warehouse_id: string | null   // null = hạng mục DÙNG CHUNG mọi kho
  warehouse?: { id: string; code: string; name: string } | null
}
export type ForkliftChecklistResult = { item_id: string; label: string; ok: boolean; note?: string | null }
export type ForkliftLog = {
  id: string; forklift_id: string; log_date?: string; status: 'ACTIVE' | 'IDLE'
  hour_meter: number | null; checklist: ForkliftChecklistResult[]; issue_count: number
  note: string | null; checked_by: string | null; updated_at: string
  photo_url?: string | null   // signed URL 1h (bucket riêng tư) — ảnh chụp xe lúc check
}
export type ForkliftBoardVehicle = {
  id: string; code: string; name: string | null; warehouse_id: string
  warehouse?: { id: string; code: string; name: string } | null
  log: ForkliftLog | null
  prev: { log_date: string; hour_meter: number } | null
}
export type ForkliftReportRow = {
  id: string; forklift_id: string; code: string; forklift_name: string | null; warehouse_id: string
  log_date: string; status: 'ACTIVE' | 'IDLE'; hour_meter: number | null; issue_count: number
  checked_by: string | null; note: string | null; checked_at: string
  next_meter: number | null; next_date: string | null; hours_run: number | null
}
export type ForkliftReportSummary = {
  forklift_id: string; code: string; forklift_name: string | null; warehouse_id: string
  total_hours: number; active_days: number; idle_days: number; open_days: number; issue_count: number
  last_meter: number | null; last_date: string | null
}

export function useForklifts(includeInactive = false) {
  return useQuery({
    queryKey: ['forklifts', includeInactive],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/forklifts', { params: includeInactive ? { include_inactive: '1' } : undefined })
      return data.data as ForkliftVehicle[]
    },
  })
}
export function useCreateForklift() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { code: string; name?: string | null; warehouse_id: string }) =>
      apiClient.post('/wms/forklifts', body).then(r => r.data.data),
    onSettled: () => { qc.invalidateQueries({ queryKey: ['forklifts'] }); qc.invalidateQueries({ queryKey: ['forklift-board'] }) },
  })
}
export function useUpdateForklift() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; code?: string; name?: string | null; warehouse_id?: string; is_active?: boolean }) =>
      apiClient.patch(`/wms/forklifts/${id}`, body).then(r => r.data.data),
    onSettled: () => { qc.invalidateQueries({ queryKey: ['forklifts'] }); qc.invalidateQueries({ queryKey: ['forklift-board'] }) },
  })
}
export function useDeleteForklift() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/wms/forklifts/${id}`).then(r => r.data.data),
    onSettled: () => { qc.invalidateQueries({ queryKey: ['forklifts'] }); qc.invalidateQueries({ queryKey: ['forklift-board'] }) },
  })
}

export function useForkliftItems(opts: { includeInactive?: boolean; warehouseId?: string } = {}) {
  return useQuery({
    queryKey: ['forklift-items', opts],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/forklift-items', {
        params: {
          include_inactive: opts.includeInactive ? '1' : undefined,
          warehouse_id: opts.warehouseId || undefined,
        },
      })
      return data.data as ForkliftItem[]
    },
  })
}
export function useCreateForkliftItem() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { label: string; sort_order?: number; warehouse_id?: string | null }) =>
      apiClient.post('/wms/forklift-items', body).then(r => r.data.data),
    onSettled: () => qc.invalidateQueries({ queryKey: ['forklift-items'] }),
  })
}
export function useUpdateForkliftItem() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; label?: string; sort_order?: number; is_active?: boolean; warehouse_id?: string | null }) =>
      apiClient.patch(`/wms/forklift-items/${id}`, body).then(r => r.data.data),
    onSettled: () => qc.invalidateQueries({ queryKey: ['forklift-items'] }),
  })
}
export function useDeleteForkliftItem() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/wms/forklift-items/${id}`).then(r => r.data.data),
    onSettled: () => qc.invalidateQueries({ queryKey: ['forklift-items'] }),
  })
}

export function useForkliftBoard(date: string) {
  return useQuery({
    queryKey: ['forklift-board', date],
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/forklift-board', { params: { date } })
      return data.data as { date: string; vehicles: ForkliftBoardVehicle[] }
    },
  })
}
export function useSaveForkliftLog() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: {
      forklift_id: string; log_date?: string; status: 'ACTIVE' | 'IDLE'
      hour_meter?: number | null; checklist?: ForkliftChecklistResult[]; note?: string | null
      photo_data?: string | null   // data URL đã nén — bắt buộc khi ACTIVE (trừ khi log cũ đã có ảnh)
    }) => apiClient.post('/wms/forklift-logs', body).then(r => r.data.data),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['forklift-board'] })
      qc.invalidateQueries({ queryKey: ['forklift-report'] })
      qc.invalidateQueries({ queryKey: ['forklift-log'] })
      qc.invalidateQueries({ queryKey: ['forklift-logs-matrix'] })   // tab Ma trận cùng dữ liệu log
    },
  })
}
export function useDeleteForkliftLog() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/wms/forklift-logs/${id}`).then(r => r.data.data),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['forklift-board'] })
      qc.invalidateQueries({ queryKey: ['forklift-report'] })
      qc.invalidateQueries({ queryKey: ['forklift-log'] })           // dialog chi tiết đang mở
      qc.invalidateQueries({ queryKey: ['forklift-logs-matrix'] })
    },
  })
}
/** Ma trận check list 1 xe: log đầy đủ checklist theo từng ngày trong khoảng (≤92 ngày). */
export function useForkliftLogs(params: { forklift_id: string; from: string; to: string }, enabled = true) {
  return useQuery({
    queryKey: ['forklift-logs-matrix', params],
    enabled: enabled && !!params.forklift_id,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/forklift-logs', { params })
      return data.data as (ForkliftLog & { log_date: string })[]
    },
  })
}
export function useForkliftLog(id: string | undefined) {
  return useQuery({
    queryKey: ['forklift-log', id],
    enabled: !!id,
    queryFn: async () => {
      const { data } = await apiClient.get(`/wms/forklift-logs/${id}`)
      return data.data as ForkliftLog & { log_date: string; forklift: { id: string; code: string; name: string | null } | null }
    },
  })
}
export function useForkliftReport(params: { from: string; to: string; warehouse_id?: string }, enabled = true) {
  return useQuery({
    queryKey: ['forklift-report', params],
    enabled,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/forklift-report', { params })
      return data.data as {
        from: string; to: string; rows: ForkliftReportRow[]; summary: ForkliftReportSummary[]
        issue_items: { label: string; cnt: number }[]
      }
    },
  })
}

// ─── Trung tâm cảnh báo (Đợt 2 roadmap 06/08) ─────────────────────────────────
export type AlertRule = 'EXPIRY' | 'GATE_DWELL' | 'TRIP_LATE' | 'WEIGH_DIFF' | 'BE_ERRORS' | 'PACKING_UNRECEIVED' | 'AUTH_LOCKOUT' | 'ADMIN_NEW_IP'
export interface AlertRow {
  id: string; rule: AlertRule; severity: 'CRITICAL' | 'WARNING'
  warehouse_id: string | null; warehouse_name: string | null; category: string | null
  title: string; detail: string | null; object_url: string | null
  first_seen: string; last_seen: string
  ack_by: string | null; ack_at: string | null; resolved_at: string | null
}
export function useAlerts(params: { status: string; rule?: string; severity?: string; warehouse_id?: string }, enabled = true) {
  return useQuery({
    queryKey: ['alerts-list', params],
    enabled,   // chuông Header tắt query khi user không có alerts.view (khỏi 403 ồn)
    // quét lười phía BE throttle 10' — refetch chỉ đọc bảng. alert_events có trong TABLE_QUERY_MAP: kênh chung sống ⇒ chỉ hỏi
    // 15'/lần làm lưới cuối; kênh đứt ⇒ 2' như cũ (28/11 — chuông mount ở MỌI trang nên hỏi 2' là ~750 KB + 30 lượt Vercel / giờ / tab)
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/alerts', { params })
      return data.data as { rows: AlertRow[]; total: number }
    },
  })
}
// Kích hoạt lượt quét cảnh báo — ĐƯỜNG RIÊNG, không nằm trong GET danh sách (21/08).
// Trước đây GET /wms/alerts tự quét nên người mở trang chờ ~1,9s; nay trang hiện ngay, quét chạy
// song song rồi invalidate để cảnh báo mới trồi lên. Throttle nằm ở BE (10' / 20s khi fresh).
export function useScanAlerts() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (fresh?: boolean) =>
      // Body `{}` chứ KHÔNG phải `null`: axios gửi `null` thành chuỗi JSON "null" kèm
      // Content-Type: application/json, mà `express.json()` mặc định strict ⇒ **400** entity.parse.
      // Triệu chứng đúng kiểu "chết câm": mutation vẫn onSettled → danh sách vẫn refetch, nên nhìn
      // như chạy bình thường, chỉ có LƯỢT QUÉT là không bao giờ chạy. Bắt được nhờ soi console thật
      // trên Preview (gọi bằng fetch tay thì 200 — fetch không body khác axios body null).
      apiClient.post('/wms/alerts/scan', {}, { params: fresh ? { fresh: 1 } : undefined }).then(r => r.data.data),
    // Lượt quét nền (chuông, lúc mở app + mỗi 10') mà kênh chung SỐNG ⇒ không tự tải lại: cảnh báo mới / đóng đều ghi alert_events
    // và realtime đã báo; tải lại vô điều kiện = thêm một lần ~25 KB mỗi lần mở app dù không gì đổi (28/11, đo hạn mức). Người bấm
    // quét tay (fresh) hoặc realtime đứt ⇒ vẫn tải lại như cũ.
    onSettled: (_d, _e, fresh) => { if (fresh || !isRealtimeLive('kênh chung')) qc.invalidateQueries({ queryKey: ['alerts-list'] }) },
  })
}
export function useAckAlert() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ack }: { id: string; ack: boolean }) =>
      (ack ? apiClient.post(`/wms/alerts/${id}/ack`) : apiClient.delete(`/wms/alerts/${id}/ack`)).then(r => r.data.data),
    onSettled: () => qc.invalidateQueries({ queryKey: ['alerts-list'] }),
  })
}

// ─── Kiểm kê luân phiên ABC (Đợt 3 roadmap 06/08) ─────────────────────────────
export interface CycleCountRow {
  material_id: string; material_code: string; short_name: string | null; category: string | null
  abc: 'A' | 'B' | 'C'; picks: number; stock_pallets: number; stock_cartons: number
  cycle_days: number; last_counted_at: string | null; days_since: number | null
  due_in: number; never_counted: boolean
  loc_ids: string[]; loc_codes: string[]; loc_count?: number
}
export function useCycleCount(params?: { warehouse_id: string; categories?: string }) {
  return useQuery({
    queryKey: ['cycle-count', params],
    enabled: !!params?.warehouse_id,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/stocktake/cycle', { params })
      return data.data as {
        rows: CycleCountRow[]
        summary: { total: number; due: number; due_a: number; due_b: number; due_c: number; never: number }
        cycle_days: Record<'A' | 'B' | 'C', number>
        window_days: number
      }
    },
  })
}

// ─── Nút chuông: feed cá nhân + cài đặt chuông (06/08) ────────────────────────
export interface NotifyFeedRow {
  id: string; kind: string; title: string; body: string | null; url: string | null
  read_at: string | null; created_at: string
}
export function useNotifyFeed(enabled = true) {
  return useQuery({
    queryKey: ['notify-feed'],
    enabled,
    // user_notifications đi kênh cá nhân (TABLE_QUERY_MAP) ⇒ kênh sống chỉ hỏi 15'/lần làm lưới cuối, đứt thì 2' như cũ (28/11)
    queryFn: async () => {
      const { data } = await apiClient.get('/notify/feed')
      return data.data as { rows: NotifyFeedRow[]; unread: number }
    },
  })
}
export function useMarkFeedRead() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (ids?: string[]) => apiClient.post('/notify/feed/read', ids?.length ? { ids } : {}).then(r => r.data.data),
    onSettled: () => qc.invalidateQueries({ queryKey: ['notify-feed'] }),
  })
}
export function useNotifyPrefs(enabled = true) {
  return useQuery({
    queryKey: ['notify-prefs'],
    enabled,
    queryFn: async () => {
      const { data } = await apiClient.get('/notify/prefs')
      return data.data as { prefs: Record<string, boolean> }
    },
  })
}
export function useUpdateNotifyPrefs() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (prefs: Record<string, boolean>) => apiClient.put('/notify/prefs', { prefs }).then(r => r.data.data),
    onSettled: () => qc.invalidateQueries({ queryKey: ['notify-prefs'] }),
  })
}

// ─── SỔ ĐÓNG GÓI ĐIỆN TỬ (11/08) — packing_logs ──────────────────────────────
export interface PackingLog {
  id: string
  pallet_code: string
  run_id: string | null
  material_code: string | null
  material_id: string | null
  machine_code: string | null
  warehouse_id: string | null
  qty_cartons: number | null
  qty_source: 'LABEL' | 'SPEC' | 'MANUAL'   // SPEC = tự điền theo quy cách thùng/pallet (tem không có lịch sử in)
  status: 'OPEN' | 'CLOSED' | 'CANCELLED'
  open_scan_at: string
  close_scan_at: string | null
  prod_start_at: string | null
  prod_end_at: string | null
  prod_start_src: 'AI' | 'OCR' | 'MANUAL' | null
  prod_end_src: 'AI' | 'OCR' | 'MANUAL' | null
  ocr_start_raw: string | null
  ocr_end_raw: string | null
  photo_start_url?: string | null
  photo_end_url?: string | null
  packed_by_name: string | null
  note: string | null
  received_at?: string | null   // đối chiếu SX↔Kho: kho quét nhập lần đầu lúc nào (null = CHƯA nhận)
  received_qty?: number | null  // số thùng kho NHẬP (entry đầu tiên) — so với qty_cartons sổ ghi
  is_qty_diff?: boolean         // kho đã nhận + 2 bên đều có số + KHÁC nhau → theo dõi lệch
}
export interface PackingProdTime { prod_at: string | null; src: 'OCR' | 'MANUAL' | null; ocr_raw?: string | null }

export function usePackingBoard(warehouseId = '', enabled = true) {
  return useQuery({
    queryKey: ['packing-board', warehouseId],
    enabled,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/packing-logs/board', {
        params: { warehouse_id: warehouseId || undefined },
      })
      return data.data as PackingLog[]
    },
  })
}
export function usePackingLogs(params: {
  status?: string; date_from?: string; date_to?: string; machine?: string; cycle?: string; warehouse_id?: string; search?: string
  received?: string   // 'YES' | 'NO' | 'DIFF' (đã nhận nhưng LỆCH số lượng) — đối chiếu SX↔Kho
  page?: number; pageSize?: number
}) {
  return useQuery({
    queryKey: ['packing-logs', params],
    placeholderData: (prev) => prev,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/packing-logs', { params })
      return data.data as {
        rows: PackingLog[]; total: number; page: number; pageSize: number
        received_count: number; missing_count: number; diff_count: number   // đếm theo BỘ LỌC (loại dòng hủy)
      }
    },
  })
}
function invalidatePacking(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ['packing-board'] })
  qc.invalidateQueries({ queryKey: ['packing-logs'] })
  qc.invalidateQueries({ queryKey: ['packing-run-board'] })
  qc.invalidateQueries({ queryKey: ['packing-runs'] })
  qc.invalidateQueries({ queryKey: ['packing-run'] })
}
export function useOpenPackingLog() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: {
      qr_code: string; run_id?: string | null; warehouse_id?: string | null; qty_cartons?: number | null
      photo_data?: string | null; prod_start_at?: string | null; prod_start_src?: string | null; ocr_raw?: string | null
      photo_end_data?: string | null; prod_end_at?: string | null; prod_end_src?: string | null; ocr_end_raw?: string | null
      complete?: boolean
    }) =>
      apiClient.post('/wms/packing-logs/open', body).then(r => r.data.data as PackingLog),
    onSettled: () => invalidatePacking(qc),
  })
}
export function useClosePackingLog() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; qty_cartons?: number | null; photo_data?: string | null; prod_end_at?: string | null; prod_end_src?: string | null; ocr_raw?: string | null; note?: string | null }) =>
      apiClient.post(`/wms/packing-logs/${id}/close`, body).then(r => r.data.data as PackingLog),
    onSettled: () => invalidatePacking(qc),
  })
}
export function useUpdatePackingLog() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; prod_start_at?: string | null; prod_end_at?: string | null; qty_cartons?: number; note?: string | null }) =>
      apiClient.patch(`/wms/packing-logs/${id}`, body).then(r => r.data.data as PackingLog),
    onSettled: () => invalidatePacking(qc),
  })
}
export function useCancelPackingLog() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note?: string }) =>
      apiClient.post(`/wms/packing-logs/${id}/cancel`, { note }).then(r => r.data.data),
    onSettled: () => invalidatePacking(qc),
  })
}

// ─── TRANG SỔ ĐÓNG GÓI (packing_runs — 11/08 chiều): mở trang trước → mới quét tem ───
export interface PackingRun {
  id: string
  warehouse_id: string
  run_date: string
  shift: string | null
  cycle: string | null
  material_code: string
  material_codes?: string[] | null   // 1 trang ghi NHIỀU mã (13/08) — material_code = mã đầu
  material_id: string | null
  machine_code: string
  start_at: string
  end_at: string | null
  qty_total: number | null           // Σ BASE (hộp) — cột lưu
  qty_conv?: number | null           // Σ thùng quy đổi per mã (BE tính sống) — thứ hiện dưới nhãn "SL (quy đổi)"
  pallet_count: number | null
  status: 'OPEN' | 'CLOSED' | 'CANCELLED'
  opened_by_name: string | null
  closed_by_name: string | null
  note: string | null
  // board/list đính kèm
  pallet_open?: number
  // MES 14/11: bồn của trang + các lần rút (chi tiết trang)
  tank_id?: string | null
  tank?: { id: string; code: string; name: string | null; unit: string } | null
  tank_draws?: { id: string; qty: number; warning: string | null; reason?: string | null; created_at: string; created_by_name: string | null; batch: { batch_code: string } | null }[]
  // đối chiếu SX↔Kho cấp TRANG (15/08): recv_total = pallet SỐNG (mẫu số symbol — trang CLOSED
  // giữ pallet_count đã CHỐT nên có thể lệch nếu sau đó hủy pallet)
  received_count?: number
  recv_total?: number
  recv_diff_count?: number
  pallets?: PackingLog[]
}
export function usePackingRunBoard(warehouseId = '', enabled = true) {
  return useQuery({
    queryKey: ['packing-run-board', warehouseId],
    enabled,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/packing-runs/board', {
        params: { warehouse_id: warehouseId || undefined },
      })
      return data.data as PackingRun[]
    },
  })
}
export function usePackingRun(id: string | null) {
  return useQuery({
    queryKey: ['packing-run', id],
    enabled: !!id,
    queryFn: async () => {
      const { data } = await apiClient.get(`/wms/packing-runs/${id}`)
      return data.data as PackingRun
    },
  })
}
export function usePackingRuns(params: {
  status?: string; date_from?: string; date_to?: string; machine?: string; cycle?: string; warehouse_id?: string; search?: string
  page?: number; pageSize?: number
}) {
  return useQuery({
    queryKey: ['packing-runs', params],
    placeholderData: (prev) => prev,
    queryFn: async () => {
      const { data } = await apiClient.get('/wms/packing-runs', { params })
      return data.data as { rows: PackingRun[]; total: number; page: number; pageSize: number }
    },
  })
}
/** Xuất Excel trang sổ / sổ pallet: lấy HẾT trang theo đúng bộ lọc của list (PAGE_MAX của BE = 500). */
type PackingListParams = { status?: string; date_from?: string; date_to?: string; machine?: string; cycle?: string; warehouse_id?: string; search?: string; received?: string }
export function fetchAllPackingRuns(params: PackingListParams): Promise<PackingRun[]> {
  return fetchAllPages(async (page, pageSize) => {
    const { data } = await apiClient.get('/wms/packing-runs', { params: { ...params, page, pageSize } })
    return { rows: (data.data?.rows ?? []) as PackingRun[], total: Number(data.data?.total) || 0 }
  }, { pageSize: 500 })
}
export function fetchAllPackingLogs(params: PackingListParams): Promise<PackingLog[]> {
  return fetchAllPages(async (page, pageSize) => {
    const { data } = await apiClient.get('/wms/packing-logs', { params: { ...params, page, pageSize } })
    return { rows: (data.data?.rows ?? []) as PackingLog[], total: Number(data.data?.total) || 0 }
  }, { pageSize: 500 })
}
export function useOpenPackingRun() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: {
      warehouse_id: string; run_date?: string; shift?: string | null; cycle?: string | null
      material_codes: string[]; material_id?: string | null; machine_code: string; start_at?: string | null; note?: string | null
      tank_id?: string | null   // MES 14/11: rút bán thành phẩm từ bồn nào (tuỳ chọn)
    }) =>
      apiClient.post('/wms/packing-runs', body).then(r => r.data.data as PackingRun),
    onSettled: () => invalidatePacking(qc),
  })
}
export function useClosePackingRun() {
  const qc = useQueryClient()
  return useMutation({
    // tank_qty (MES 14/11): lượng bán thành phẩm đã rút từ bồn của trang — BE đóng trang + rút bồn trong MỘT giao dịch
    mutationFn: ({ id, end_at, tank_qty, finish }: { id: string; end_at?: string | null; tank_qty?: number | null; finish?: boolean }) =>
      apiClient.post(`/wms/packing-runs/${id}/close`, { end_at, tank_qty, finish }).then(r => r.data.data as PackingRun & { tank_warnings?: string[] }),
    // đóng trang có khai lượng rút ⇒ bồn + mẻ đổi trong cùng giao dịch — cùng bộ khoá với Sửa lượng rút (không trông vào realtime)
    onSettled: () => {
      invalidatePacking(qc)
      for (const k of [['prod-tanks'], ['prod-tank-moves'], ['prod-batch'], ['prod-batches'], ['prod-genealogy']]) void qc.invalidateQueries({ queryKey: k })
    },
  })
}
/** Sửa / khai bù TỔNG lượng một trang ĐÃ ĐÓNG rút từ bồn (14/11 tối) — BE ghi thêm vào sổ bồn, không sửa dòng cũ. */
export function useRedrawPackingRun() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, tank_qty, reason }: { id: string; tank_qty: number; reason: string }) =>
      apiClient.post(`/wms/packing-runs/${id}/tank-draw`, { tank_qty, reason }).then(r => r.data.data as { drawn: number; delta: number; warnings: string[] }),
    onSettled: () => {
      invalidatePacking(qc)
      for (const k of [['prod-tanks'], ['prod-tank-moves'], ['prod-batch'], ['prod-batches'], ['prod-genealogy']]) void qc.invalidateQueries({ queryKey: k })
    },
  })
}
export function useUpdatePackingRun() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: {
      id: string; shift?: string | null; cycle?: string | null; machine_code?: string
      start_at?: string | null; end_at?: string | null; qty_total?: number; note?: string | null; tank_id?: string | null
    }) =>
      apiClient.patch(`/wms/packing-runs/${id}`, body).then(r => r.data.data as PackingRun),
    onSettled: () => invalidatePacking(qc),
  })
}
export function useCancelPackingRun() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note?: string }) =>
      apiClient.post(`/wms/packing-runs/${id}/cancel`, { note }).then(r => r.data.data),
    onSettled: () => invalidatePacking(qc),
  })
}

// ── CHUỖI TÌNH TRẠNG XE (18/10, user: "tình trạng xe xem được ở mọi nơi liên quan như workflow SAP — có số chứng từ, mở ra được") ──
// Một Số xe đi qua 8 sổ (bàn → KH xuất → khung giờ → cổng → cân → chuyến → ra cổng → đã giao); BE `services/tripFlow` là nguồn duy nhất.
// Các màn chỉ cầm Số xe ⇒ `useTripFlow(code)` — mọi lời hỏi trong cùng ~25 ms được GOM thành MỘT request (≤ 100 mã), không N+1 request
// khi bảng 50 dòng mỗi dòng một chip. Realtime: mọi bảng của 8 sổ đều kéo ['trip-flow'] (realtimeEvents) ⇒ chip đổi ngay.
export type TripFlowKey = 'PLAN' | 'KHVC' | 'BOOKING' | 'GATE_IN' | 'WEIGH' | 'OUTBOUND' | 'GATE_OUT' | 'DELIVERED'
export type TripFlowState = 'done' | 'active' | 'pending' | 'off' | 'blocked'
export type TripFlowStep = {
  key: TripFlowKey; state: TripFlowState; label: string; doc: string | null; at: string | null; by: string | null
  ref: { kind: 'plan' | 'khvc' | 'order' | 'gate' | 'weigh' | 'gdo' | 'transfer'; id: string; date?: string | null } | null; note: string | null
}
export type TripFlow = {
  group_code: string; warehouse_id: string | null; ncc_id: string | null; steps: TripFlowStep[]; current: TripFlowKey | null
  delivery: { kind: 'TRANSFER' | 'SALES'; slot_id: string | null; delivered_at: string | null; delivered_by: string | null; note: string | null; ready: boolean }
}
type FlowWaiter = { resolve: (f: TripFlow | null) => void; reject: (e: unknown) => void }
const flowQueue = new Map<string, FlowWaiter[]>()
let flowTimer: ReturnType<typeof setTimeout> | null = null
async function flushTripFlowQueue() {
  const pending = [...flowQueue.entries()]
  flowQueue.clear(); flowTimer = null
  for (let i = 0; i < pending.length; i += 100) {
    const chunk = pending.slice(i, i + 100)
    try {
      const d = (await apiClient.get('/tms/trip-flow', { params: { codes: chunk.map(([c]) => c).join(',') } })).data.data as { flows: TripFlow[] }
      const by = new Map(d.flows.map(f => [f.group_code, f]))
      for (const [code, ws] of chunk) for (const w of ws) w.resolve(by.get(code) ?? null)
    } catch (e) { for (const [, ws] of chunk) for (const w of ws) w.reject(e) }
  }
}
function loadTripFlow(code: string): Promise<TripFlow | null> {
  return new Promise((resolve, reject) => {
    const l = flowQueue.get(code) ?? []; l.push({ resolve, reject }); flowQueue.set(code, l)
    if (!flowTimer) flowTimer = setTimeout(() => void flushTripFlowQueue(), 25)
  })
}
export function useTripFlow(code: string | null | undefined, enabled = true) {
  return useQuery({ queryKey: ['trip-flow', code ?? ''], enabled: !!code && enabled, staleTime: 60_000, queryFn: () => loadTripFlow(code!) })
}
/** Nhiều Số xe một lần (tab Kế hoạch: tiến độ cả ngày) — một request cho cả danh sách. */
export function useTripFlows(codes: string[], enabled = true) {
  const key = [...new Set(codes)].sort().join(',')
  return useQuery({
    queryKey: ['trip-flow', 'batch', key], enabled: enabled && key.length > 0, staleTime: 60_000,
    queryFn: async () => {
      const list = key.split(',')
      const out: TripFlow[] = []
      for (let i = 0; i < list.length; i += 200) out.push(...((await apiClient.get('/tms/trip-flow', { params: { codes: list.slice(i, i + 200).join(',') } })).data.data as { flows: TripFlow[] }).flows)
      return out
    },
  })
}
/** Lịch sử thao tác của Số xe (outbound_events: ai · lúc nào · việc gì) — 19/10, user: "ghi nhận ai làm gì, giờ nào — đi theo dòng". */
export type TripFlowEvent = { id: string; created_at: string; actor: string | null; event_type: string; source: string | null; do_number: string | null; detail: string | null; old_value: string | null; new_value: string | null }
/** MỘT Số xe kèm lịch sử — cho popup tình trạng xe (không gom lô; key vẫn dưới ['trip-flow'] để realtime làm mới). */
export function useTripFlowDetail(code: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: ['trip-flow', 'detail', code ?? ''], enabled: !!code && enabled, staleTime: 30_000,
    queryFn: async () => (((await apiClient.get('/tms/trip-flow', { params: { codes: code, events: '1' } })).data.data as { flows: (TripFlow & { events?: TripFlowEvent[] })[] }).flows[0] ?? null),
  })
}
/** LỊCH SỬ ĐIỀU VẬN của kho (20/10, user: "lịch sử toàn bộ, có search / filter — nơi tập kết và kiểm tra"): vết mức kế hoạch + mọi Số xe,
 *  kể cả xe đã bỏ / đã xoá; phân trang server; key dưới ['trip-flow'] để realtime outbound_events làm mới. */
export type DispatchHistoryItem = TripFlowEvent & { group_code: string }
export type DispatchHistoryParams = { warehouse_id: string; plan_date?: string; from?: string; to?: string; types?: string; q?: string; page: number; page_size: number }
export function useDispatchHistory(p: DispatchHistoryParams, enabled = true) {
  return useQuery({
    // key RIÊNG (không nằm dưới 'trip-flow'): tab chỉ cần làm mới khi outbound_events đổi — không refetch theo khvc_lines / phiếu cân / khung giờ
    queryKey: ['dispatch-history', p], enabled: !!p.warehouse_id && enabled, staleTime: 30_000, placeholderData: keepPreviousData,
    queryFn: async () => (await apiClient.get('/tms/dispatch/history', { params: p })).data.data as { code: string; items: DispatchHistoryItem[]; total: number; page: number; page_size: number },
  })
}
/** Tệp đã lưu trữ (20/10): CSV.gz theo tháng (tháng lớn chia phần `.pN`) trong bucket `ledger-archive` + vé tải 1 giờ. */
export type ArchiveFile = { month: string; part: number; name: string; size: number | null; updated_at: string | null; url: string | null }
export function useLedgerArchives(enabled = true) {
  return useQuery({
    queryKey: ['dispatch-history', 'archives'], enabled, staleTime: 5 * 60_000,
    queryFn: async () => (await apiClient.get('/tms/dispatch/history/archives')).data.data as { files: ArchiveFile[] },
  })
}
/** Bảo trì dữ liệu lớn theo năm (20/10): mọi sổ đã lưu trữ + lượt chạy gần nhất — chỉ quản trị hệ thống (wms_settings.manage_system). */
export type DataArchiveTable = { table: string; label: string; group: string; files: ArchiveFile[] }
export function useDataArchives(enabled = true) {
  return useQuery({
    queryKey: ['data-archives'], enabled, staleTime: 5 * 60_000,
    queryFn: async () => (await apiClient.get('/wms/maintenance/archives')).data.data as { tables: DataArchiveTable[]; last_run_at: string | null; last_result: unknown },
  })
}
export type DataArchiveRun = { status: 'busy' | 'recent' } | { status: 'ran'; ms: number; results: ({ table: string; status: string } | { task: 'sap_raw'; status: string })[] }
/** Lượt bảo trì nền — gọi sau khi app đã hiện; máy chủ tự giãn 30 phút + ổ khoá (hai lượt không chạy chồng). */
export function useRunDataArchive() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => apiClient.post('/wms/maintenance/archive', {}).then(r => r.data.data as DataArchiveRun),
    onSuccess: d => {
      if (d.status === 'ran' && d.results.some(r => r.status === 'archived')) {
        qc.invalidateQueries({ queryKey: ['data-archives'] })
        qc.invalidateQueries({ queryKey: ['dispatch-history'] })
      }
    },
  })
}
/** Tài xế / ĐVVT / điều vận xác nhận xe ĐÃ GIAO (undo = hoàn tác) — quyền tms_plan.confirm_delivery. */
export function useConfirmDelivery() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ slot_id, note, undo }: { slot_id: string; note?: string; undo?: boolean }) =>
      apiClient.post(`/tms/vehicle-slots/${slot_id}/delivered`, { ...(note ? { note } : {}), ...(undo ? { undo: true } : {}) }).then(r => r.data.data as { slot_id: string; delivered_at: string | null; delivered_by: string | null; flow: TripFlow | null }),
    onSuccess: d => { if (d.flow) qc.setQueryData(['trip-flow', d.flow.group_code], d.flow); qc.invalidateQueries({ queryKey: ['trip-flow'] }); qc.invalidateQueries({ queryKey: ['tms-orders-paged'] }); qc.invalidateQueries({ queryKey: ['gdo-events'] }) },
  })
}
