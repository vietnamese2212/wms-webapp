// AUTOMATION › Xe nâng (31/12) — camera trên giá càng thấy pallet nào ở ô nào; "ghi" = nhập kho hoặc chuyển vị trí qua đúng cửa có sẵn của app.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AxiosError } from 'axios'
import { apiClient } from './client'
import { fetchAllPages } from './fetchAllPages'
import type { WrapMat, WrapTemRow } from './automationWrap'

export type ForkVerdict = 'GAP' | 'DONE' | 'SKIP' | 'OLD' | 'PICK' | 'NOTEM' | 'BADTEM' | 'NOMAT' | 'NOLOC' | 'BADLOC' | 'SAME' | 'CHANGED' | 'MOVE' | 'OTHER_WH' | 'GONE' | 'OUT' | 'NEW'
export interface ForkRow {
  id: string; station_code: string; source_key: string; warehouse_id: string; warehouse_name: string | null; kind: 'move' | 'seen' | 'gap'; start_at: string; end_at: string
  codes: WrapTemRow[]; pallet_code: string | null; material_code: string | null; material_id: string | null; short_name: string | null; from_code: string | null; loc_code: string | null; location_id: string | null; choices: string[] | null
  sure: boolean; why: string | null; by_hand: boolean; status: 'open' | 'done' | 'skip'; action: 'RECEIVE' | 'MOVE' | 'SAME' | null; action_note: string | null; order_id: string | null; acted_at: string | null; acted_name: string | null; auto: boolean
  error_code: string | null; error: string | null; book_code: string | null; qty: number | null; other_wh_name: string | null; verdict: ForkVerdict
}
export interface ForkReport { rows: ForkRow[]; total: number; page: number; limit: number; counts: Partial<Record<ForkVerdict, number>>; received: number; moved: number; stations: string[]; materials: Record<string, WrapMat | null> }
export type ForkParams = Record<string, string | number | undefined>
export interface ForkApply { id: string; auto?: boolean; pallet_code?: string; location_id?: string; qty_base?: number }

export const forkErr = (e: unknown) => (e as AxiosError<{ error?: { code?: string; message?: string } }>)?.response?.data?.error ?? { code: 'NETWORK', message: 'Không gửi được, kiểm tra mạng rồi thử lại' }

export function useAutomationFork(params: ForkParams, enabled = true) {
  return useQuery({ queryKey: ['automation-fork', params], enabled, staleTime: 3_000, placeholderData: keepPreviousData, queryFn: async () => (await apiClient.get('/wms/automation/fork', { params })).data.data as ForkReport })
}
export async function fetchAllFork(params: ForkParams) {
  const materials: Record<string, WrapMat | null> = {}
  const rows = await fetchAllPages<ForkRow>(async (page, limit) => {
    const d = (await apiClient.get('/wms/automation/fork/export', { params: { ...params, page, limit } })).data.data as ForkReport
    Object.assign(materials, d.materials)
    return d
  }, { pageSize: 1000 })
  return { rows, materials }
}
/** Ghi một lượt vào tồn. Bị từ chối thì dòng vẫn nằm đó kèm lý do, nên lúc nào cũng nạp lại. */
export function useForkApply() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, ...body }: ForkApply) => (await apiClient.post(`/wms/automation/fork/${id}/apply`, body)).data.data as { action: 'RECEIVE' | 'MOVE' | 'SAME'; note: string | null; pallet_code: string; loc_code: string },
    onSettled: (d) => {
      void qc.invalidateQueries({ queryKey: ['automation-fork'] })
      if (d && d.action !== 'SAME') for (const k of ['inventory', 'locations', 'inbound-orders', 'move-log']) void qc.invalidateQueries({ queryKey: [k] })
    },
  })
}
export function useForkSkip() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: async ({ id, on }: { id: string; on: boolean }) => { await apiClient.post(`/wms/automation/fork/${id}/skip`, { on }) }, onSettled: () => qc.invalidateQueries({ queryKey: ['automation-fork'] }) })
}
