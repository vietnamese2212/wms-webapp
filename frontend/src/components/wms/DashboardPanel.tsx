// Thẻ số dùng chung của Dashboard + Giám sát vận hành — phong cách báo cáo hiện đại:
// nhãn tinh gọn · icon tùy chọn · số lớn tabular-nums · thanh tiến độ · dòng phụ.
// Khung khối dùng KpiPanel (KpiCharts.tsx). Phải nằm trong phần tử có lớp .kpi-console để nhận bộ màu --k-*.
import type { ReactNode } from 'react'

export type StatTone = 'ok' | 'warn' | 'bad' | 'info'
const TONE_VAR: Record<StatTone, string> = {
  ok: 'var(--k-ok)',
  warn: 'var(--k-warn)',
  bad: 'var(--k-bad)',
  info: 'var(--k-data)',
}
const TONE_ICON_BG: Record<StatTone, string> = {
  ok: 'bg-emerald-500/10 text-emerald-600',
  warn: 'bg-amber-500/10 text-amber-600',
  bad: 'bg-red-500/10 text-red-600',
  info: 'bg-blue-500/10 text-blue-600',
}

/** Số 8+ chữ số không được cắt (đọc SAI cấp nghìn/triệu) ⇒ co cỡ chữ theo độ dài. */
const valueSize = (s: string) => (s.length >= 10 ? 'text-lg' : s.length >= 8 ? 'text-[22px]' : 'text-[26px]')

export function StatCard({ label, value, unit, sub, pct, tone, icon, badge, title, twoLines, className = '' }: {
  label: ReactNode; value: string; unit?: ReactNode; sub?: ReactNode; pct?: number | null; tone?: StatTone
  icon?: ReactNode; badge?: ReactNode; title?: string
  /** Hàng thẻ hẹp: giữ sẵn chỗ 2 dòng cho nhãn + dòng phụ từ 1280 trở lên, để chiều cao hàng không đổi theo cỡ màn. */
  twoLines?: boolean; className?: string
}) {
  const color = tone ? TONE_VAR[tone] : undefined
  return (
    <div className={`k-card flex flex-col justify-between gap-2 px-4 py-3.5 transition-colors hover:border-slate-300/80 ${className}`} title={title}>
      <div className="flex items-start justify-between gap-2">
        <div className={`text-xs font-medium text-[var(--k-muted)] leading-snug ${twoLines ? 'xl:min-h-[2.6em]' : ''}`}>{label}</div>
        {badge ? (
          <span className="shrink-0">{badge}</span>
        ) : icon ? (
          <span className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${tone ? TONE_ICON_BG[tone] : 'bg-[var(--k-surface-2)] text-[var(--k-muted)]'}`}>
            {icon}
          </span>
        ) : null}
      </div>
      <div className="space-y-1.5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
          <span className={`${valueSize(value)} font-bold leading-none tabular-nums tracking-tight`} style={{ color }}>{value}</span>
          {unit && <span className="text-xs font-medium text-[var(--k-muted)]">{unit}</span>}
        </div>
        {pct != null && (
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--k-line)]">
            <div className="h-full rounded-full transition-all duration-300" style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: color ?? 'var(--k-data)' }} />
          </div>
        )}
        {sub && <div className={`text-[11px] leading-snug text-[var(--k-muted)] ${twoLines ? 'xl:min-h-[2.4em]' : ''}`}>{sub}</div>}
      </div>
    </div>
  )
}

/** Nền skeleton dùng chung. */
export const DASH_SK = 'bg-slate-200/80'
