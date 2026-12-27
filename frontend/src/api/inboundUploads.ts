// NHẬP UPLOAD (27/12) — Nhập kho › tab "Nhập upload": lô nạp từ Excel → chia pallet → tạo tem → in → nhập kho.
// Mọi lệnh ghi trả về CHI TIẾT LÔ mới ⇒ đổ thẳng vào cache, màn không phải tải lại.
import { useMutation, useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { apiClient } from './client'
import { invalidateInbound } from './inboundKeys'
import { excelUploadBody, type UploadPreflight, type UploadResult } from './hooks'
import type { MatUnits } from '@/utils/qtyUnits'
import type { PrintStatus } from '@/utils/inboundUpload'

export type UploadStatus = 'DRAFT' | 'LABELED' | 'PARTIAL' | 'RECEIVED' | 'CANCELLED'
type Ref = { id: string; code: string | null; name: string }

export interface UploadBatchRow {
  id: string; batch_code: string; status: UploadStatus; import_date: string; issue_no: string; file_name: string | null
  warehouse: Ref | null; source_warehouse: Ref | null; ncc_names: string[] | null; cats: string[] | null
  n_lines: number; n_materials: number; plan_pallets: number; missing_split: number
  pallets: number; received: number; skipped: number; open: number; printed: number; print_status: PrintStatus | null
  receipt_id: string | null; receipt_code: string | null; created_at: string; created_by_name: string | null
}
export interface UploadBatchPage {
  rows: UploadBatchRow[]; total: number; draft: number; labeled: number; partial: number; done: number
  print_none: number; print_part: number; print_done: number
  pallets: number; received: number; waiting: number; page: number; page_size: number
}
export interface UploadMat extends MatUnits { id: string; material_code: string; short_name: string | null; material_description: string | null; category: string | null }
export interface UploadLine {
  id: string; line_no: number; material_id: string; qty: number; lot: string; lot_raw: string | null; production_date: string
  ncc_id: string; ncc_code: string; ncc_name: string; location_id: string; location_code: string; doc_header: string | null
  per_pallet: number | null; pallet_qtys: number[]; material: UploadMat
}
export interface UploadPallet {
  id: string; line_id: string; seq: number; qr_code: string; qty: number; cancelled_at: string | null; received_at: string | null
  entry_id: string | null; prints: number; last_print_at: string | null
  entry: { status: string; remaining: number; location_code: string | null; import_order_id: string | null; by: string | null } | null
}
/** Một lần in của một tem; `nth` = lần thứ mấy */
export interface UploadPrint { id: string; pallet_id: string; nth: number; at: string; by: string | null }
export interface UploadConflict { key: string; lots: string[] | null; stock_pallets: number; source_qty: number | null }
export interface UploadDetail {
  batch: UploadBatchRow & { warehouse_id: string; nmsx: string; confirmed_at: string | null; confirmed_by_name: string | null; cancelled_at: string | null; cancelled_by_name: string | null; cancel_reason: string | null }
  lines: UploadLine[]; pallets: UploadPallet[]; conflicts: UploadConflict[]; can_write: boolean
  created?: number; received_now?: number; changed?: number; warnings?: string[]
}
export type UploadListParams = Record<string, string | number | undefined>

export function useInboundUploads(params: UploadListParams, enabled = true) {
  return useQuery({
    queryKey: ['inbound-uploads', params], enabled, staleTime: 5_000, placeholderData: keepPreviousData,
    queryFn: async () => (await apiClient.get('/wms/inbound-uploads', { params })).data.data as UploadBatchPage,
  })
}
export function useInboundUpload(id: string | undefined) {
  return useQuery({
    queryKey: ['inbound-upload', id], enabled: !!id, staleTime: 5_000,
    queryFn: async () => (await apiClient.get(`/wms/inbound-uploads/${id}`)).data.data as UploadDetail,
  })
}

/** Lịch sử in từng tem của lô — khoá nằm dưới ['inbound-upload', id] nên mọi lượt làm mới lô kéo theo */
export function useInboundUploadPrints(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ['inbound-upload', id, 'prints'], enabled: enabled && !!id, staleTime: 5_000,
    queryFn: async () => (await apiClient.get(`/wms/inbound-uploads/${id}/prints`)).data.data as UploadPrint[],
  })
}

/** Nạp file (kiểm trước → ghi). Kết quả ghi kèm các lô vừa tạo để màn mở thẳng lô. */
export function useUploadInboundFile() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ file, preflight }: { file: File; preflight: boolean }) => {
      const { body, headers } = await excelUploadBody(file)
      return (await apiClient.post(`/wms/inbound-uploads/upload${preflight ? '?preflight=1' : ''}`, body, { headers, timeout: 120_000 })).data.data as
        UploadResult & Partial<UploadPreflight> & { batches?: { id: string; batch_code: string }[] }
    },
    onSuccess: (_d, v) => { if (!v.preflight) void qc.invalidateQueries({ queryKey: ['inbound-uploads'] }) },
  })
}

export type LinePatch = { pallet_count: number } | { per_pallet: number } | { pallet_qtys: number[] } | { location_id: string }

/** Hàng vừa vào kho / vừa gỡ khỏi kế hoạch phiếu ⇒ danh sách phiếu, trang phiếu chung, tồn kho và ô vị trí cùng đổi */
function invalidateStock(qc: QueryClient) {
  invalidateInbound(qc)
  for (const k of ['inbound-receipt', 'inbound-order', 'inventory-entries', 'inventory-summary', 'inventory-facets', 'locations-real']) void qc.invalidateQueries({ queryKey: [k] })
}

export function useInboundUploadActs(id: string) {
  const qc = useQueryClient()
  const put = (d: UploadDetail) => { qc.setQueryData(['inbound-upload', id], d); void qc.invalidateQueries({ queryKey: ['inbound-uploads'] }) }
  // Máy chủ từ chối vì lô đã khác (người khác vừa làm) ⇒ tải lại để màn hiện đúng tình trạng thật
  const stale = () => { void qc.invalidateQueries({ queryKey: ['inbound-upload', id] }) }
  const post = async (path: string, body: unknown) => (await apiClient.post(`/wms/inbound-uploads/${id}/${path}`, body, { timeout: 60_000 })).data.data as UploadDetail
  return {
    patchLine: useMutation({
      mutationFn: async ({ lineId, body }: { lineId: string; body: LinePatch }) => (await apiClient.patch(`/wms/inbound-uploads/${id}/lines/${lineId}`, body)).data.data as UploadDetail,
      onSuccess: put, onError: stale,
    }),
    confirm: useMutation({ mutationFn: (ack: boolean) => post('confirm', { ack_conflicts: ack }), onSuccess: put, onError: stale }),
    receive: useMutation({ mutationFn: (palletIds?: string[]) => post('receive', palletIds ? { pallet_ids: palletIds } : {}), onSuccess: d => { put(d); invalidateStock(qc) }, onError: stale }),
    skip: useMutation({ mutationFn: (v: { ids: string[]; skip: boolean }) => post('skip', { pallet_ids: v.ids, skip: v.skip }), onSuccess: d => { put(d); invalidateStock(qc) }, onError: stale }),
    cancel: useMutation({ mutationFn: (reason: string) => post('cancel', { reason }), onSuccess: put, onError: stale }),
    /** Ghi Lịch sử in TRƯỚC khi mở hộp in; nội dung tem do máy chủ dựng */
    print: useMutation({
      mutationFn: async (palletIds: string[]) => (await apiClient.post(`/wms/inbound-uploads/${id}/prints`, { pallet_ids: palletIds })).data.data as { logged: number; batch_id: string },
      onSettled: () => { for (const k of [['inbound-upload', id], ['inbound-uploads'], ['pallet-prints'], ['pallet-prints-paged'], ['pallet-print-facets']]) void qc.invalidateQueries({ queryKey: k }) },
    }),
  }
}

/** Tem của các lô upload CHƯA vào kho có cùng tiền tố — In tem pallet › Sinh tem mới báo trùng (tồn kho chỉ biết pallet đã nhập) */
export function useUploadLotCodes(prefix: string, enabled: boolean) {
  return useQuery({
    queryKey: ['inbound-upload-codes', prefix], enabled: enabled && prefix.length >= 8, staleTime: 10_000,
    queryFn: async () => (await apiClient.get('/wms/pallet-prints/upload-codes', { params: { prefix } })).data.data as { qr_code: string; batch_code: string | null }[],
  })
}
