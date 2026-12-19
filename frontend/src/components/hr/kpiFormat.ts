// Định dạng dùng chung cho các màn KPI nhân viên (19/12/2026).
import type { BadgeTone } from '@/components/shared/StatusBadge'
import type { KpiLevel } from '@/api/staffKpi'

/** Điểm KPI: tối đa 2 chữ số lẻ, dấu phẩy thập phân kiểu Việt. */
export const fmtPts = (v: number | null | undefined): string =>
  v == null ? '—' : (Math.round(v * 100) / 100).toLocaleString('vi-VN', { maximumFractionDigits: 2 })

/** Xếp loại 1–5 là kết quả chính thức của công ty: 5–4 tốt, 3 đạt, 2–1 cần chú ý. */
export const gradeTone = (g: number | null | undefined): BadgeTone =>
  g == null ? 'slate' : g >= 4 ? 'green' : g === 3 ? 'blue' : g === 2 ? 'amber' : 'red'

export const levelName = (levels: KpiLevel[], code: string | null | undefined): string =>
  levels.find(l => l.code === code)?.name ?? code ?? '—'

export const eventStatusTone = (s: string): BadgeTone => s === 'approved' ? 'blue' : s === 'rejected' ? 'slate' : 'amber'
export const eventStatusLabel = (s: string): string => s === 'approved' ? 'Đã tính' : s === 'rejected' ? 'Không tính' : 'Chờ duyệt'
