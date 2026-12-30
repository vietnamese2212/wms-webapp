// AUTOMATION › Máy quấn (30/12) — kết quả camera máy quấn, đọc theo chu kỳ hoặc từng pallet. Chỉ đọc; dòng do máy cắm camera gửi lên qua cổng tích hợp.
import { useQuery, keepPreviousData } from '@tanstack/react-query'
import { apiClient } from './client'
import { fetchAllPages } from './fetchAllPages'
import type { MatUnits } from '@/utils/qtyUnits'

export type WrapView = 'cycles' | 'passes'
export type WrapRowResult = 'ok' | 'none' | 'again' | 'multi' | 'gap'
/** Một tem của lượt, máy chủ đã tách sẵn (khoá ngắn: backend/src/utils/wrapTem.ts). */
export interface WrapTemRow {
  t: string; r: 'own' | 'other' | 'unsure'; v: boolean; n: number; prev?: string
  mat?: string; nsx?: string; exp?: string; cyc?: string; mc?: string; seq?: string; no?: number; nm?: string; lot?: string
}
export interface WrapMachine { mc: string; pallets: number; unsure: number; lo: number | null; hi: number | null; missing: number; miss: number[] | null; first_at: string; last_at: string }
export interface WrapCycleRow {
  warehouse_id: string; warehouse_name: string | null; nsx: string; mat: string; cyc: string; pallets: number; unsure: number; missing: number
  first_at: string; last_at: string; machines: WrapMachine[]; qty: number | null; per_pallet: number | null
}
export interface WrapPassRow {
  id: string; station_code: string; source_key: string; warehouse_id: string; warehouse_name: string | null; start_at: string; end_at: string
  result: WrapRowResult; codes: WrapTemRow[]; spin_ms: number | null; n_photos: number | null; note: string | null
}
export type WrapMat = MatUnits & { material_code: string; short_name: string | null }
interface Report<T> {
  rows: T[]; total: number; page: number; limit: number
  cycles: number; pallets: number; missing: number; turns: number; none: number; unsure: number; blind_ms: number
  qty_text: string; no_spec: string[]; materials: Record<string, WrapMat | null>
  facets: { materials: { code: string; name: string | null }[]; cycles: string[]; machines: string[] }
}
export type WrapReport = Report<WrapCycleRow | WrapPassRow>
export type WrapParams = Record<string, string | number | undefined>

export function useAutomationWrap(params: WrapParams) {
  return useQuery({
    queryKey: ['automation-wrap', params], staleTime: 5_000, placeholderData: keepPreviousData,
    queryFn: async () => ({ view: params.view as WrapView, ...((await apiClient.get('/wms/automation/wrap', { params })).data.data as WrapReport) }),
  })
}
/** Mọi dòng của bộ lọc để xuất Excel. */
export async function fetchAllWrap<T extends WrapCycleRow | WrapPassRow>(params: WrapParams) {
  const materials: Record<string, WrapMat | null> = {}
  const rows = await fetchAllPages<T>(async (page, limit) => {
    const d = (await apiClient.get('/wms/automation/wrap/export', { params: { ...params, page, limit } })).data.data as Report<T>
    Object.assign(materials, d.materials)
    return d
  }, { pageSize: 1000 })
  return { rows, materials }
}
