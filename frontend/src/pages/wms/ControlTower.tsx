// Control Tower — Giám sát vận hành trong ngày (phong cách trung tâm điều hành hiện đại):
// · Dải điểm nóng cần xử lý ngay (AttentionStrip — bấm mở thẳng trang xử lý)
// · 4 KPI chu trình tinh gọn (không lặp lại Tiến độ xuất / Xe nâng / Trạm cân)
// · Dải Tiến độ xuất hôm nay (nguồn duy nhất) + 5 card khâu full-width (không bẻ chữ 2 dòng ở 1280px)
// · Vùng chi tiết Active-first: khối có dữ liệu lên trước, khối (0) thu gọn thành 1 dòng trạng thái
// · Chế độ TV treo tường dùng scope `.tv-console` tối chuyên biệt (chữ sáng trên thẻ tối, tách hẳn Light Mode toàn app)
// Dữ liệu: RPC control_tower_stats + control_tower_resources (giữ nguyên 1 request duy nhất).
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Activity, Tv, X, Forklift, ShieldAlert, Box, AlertTriangle, CheckCircle2, Clock, Scale, ArrowUpRight, Truck } from 'lucide-react'
import type { AxiosError } from 'axios'
import { FilterBar, FilterSheetButton, type FilterDef } from '@/components/shared/FilterBar'
import { useControlTower, useMaterials, useGateDwellThresholds, useWarehouseDocks, type ControlTowerData, type ControlTowerGateRow, type ControlTowerTrip, type ControlTowerResources } from '@/api/hooks'
import { useWarehouseMap, useWarehouseMapOccupancy } from '@/api/warehouseMap'
import { WarehouseMap3D } from '@/components/wms/WarehouseMap3D'
import { StatCard } from '@/components/wms/DashboardPanel'
import { KpiPanel, RingMeter } from '@/components/wms/KpiCharts'
import { groupFootprints, zoneColorMap } from '@/utils/warehouseFootprint'
import { naturalCompare } from '@/utils/warehouseGrid'
import { useScopedWarehouses, useScopedWhTypes } from '@/hooks/useUserScope'
import { useCanSeePath } from '@/hooks/useCanSeePath'
import { useWmsFilterStore } from '@/stores/wmsFilterStore'
import { formatDate, formatTimestampTime } from '@/utils/formatters'
import { QTY_CONVERTED_LABEL, QTY_CONVERTED_TIP } from '@/utils/qtyUnits'

const nf = new Intl.NumberFormat('vi-VN')

// ─── helpers ──────────────────────────────────────────────────────────────────
function dwellMinutes(entryAt: string | null, now: Date): number | null {
  if (!entryAt) return null
  const t = new Date(entryAt).getTime()
  if (isNaN(t)) return null
  return Math.max(0, Math.floor((now.getTime() - t) / 60000))
}
function dwellClass(mins: number | null, warn: number, crit: number): string {
  if (mins == null) return 'text-[var(--k-muted)]'
  if (mins > crit) return 'text-[var(--k-bad)] font-semibold'
  if (mins > warn) return 'text-[var(--k-warn)] font-semibold'
  return 'text-[var(--k-muted)]'
}
function fmtDwell(mins: number | null): string {
  if (mins == null) return '—'
  if (mins < 60) return `${mins}p`
  return `${Math.floor(mins / 60)}g${String(mins % 60).padStart(2, '0')}`
}
function fmtHM(mins: number | null | undefined): string {
  if (mins == null) return '—'
  return `${Math.floor(mins / 60)}:${String(Math.round(mins) % 60).padStart(2, '0')}`
}
const pctOf = (num: number, den: number): number | null =>
  den > 0 ? Math.min(100, Math.round((num / den) * 100)) : null

function Block({ title, count, extra, children }: {
  title: string; count?: number; extra?: React.ReactNode; children: React.ReactNode
}) {
  return (
    <KpiPanel title={<>{title}{count != null && <span className="ml-1.5 font-medium text-[var(--k-muted)]">({nf.format(count)})</span>}</>} right={extra}>
      <div className="overflow-auto">{children}</div>
    </KpiPanel>
  )
}

function StackBar({ segs }: { segs: { v: number; cls: string; label: string }[] }) {
  const total = segs.reduce((s, x) => s + x.v, 0)
  return (
    <div className="h-3 rounded-full bg-[var(--k-surface-2)] flex gap-[2px] overflow-hidden">
      {total > 0 && segs.filter(s => s.v > 0).map((s, i) => (
        <div key={i} className={`${s.cls} h-full min-w-[4px] rounded-full transition-all duration-300`} style={{ width: `${(s.v / total) * 100}%` }}
          title={`${s.label}: ${nf.format(s.v)}`} />
      ))}
    </div>
  )
}

function LegendNum({ dot, label, value, to, title }: { dot: string; label: string; value: number | string; to?: string; title?: string }) {
  const inner = (
    <span className="flex items-center gap-1.5 min-w-0" title={title}>
      <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${dot}`} />
      <span className="flex-1 min-w-0 text-xs text-[var(--k-muted)] truncate">{label}</span>
      <span className="text-sm font-bold tabular-nums text-[var(--k-ink)]">{typeof value === 'number' ? nf.format(value) : value}</span>
    </span>
  )
  return to ? <Link to={to} className="hover:opacity-80 min-w-0">{inner}</Link> : inner
}

// ─── Dải điểm nóng cần xử lý ngay (Actionable Exceptions) ─────────────────────
function AttentionStrip({ data, dwellAvg, dwellTh, tv }: {
  data: ControlTowerData; dwellAvg: number | null; dwellTh: { warn: number; crit: number }; tv: boolean
}) {
  const canOpen = useCanSeePath()
  const r = data.resources
  const alerts: { key: string; tone: 'bad' | 'warn'; label: string; to: string }[] = []

  if (data.outbound.paused > 0) {
    alerts.push({ key: 'paused', tone: 'bad', label: `${nf.format(data.outbound.paused)} chuyến xuất đang tạm dừng`, to: '/wms/outbound' })
  }
  if (dwellAvg != null && dwellAvg > dwellTh.warn) {
    alerts.push({
      key: 'dwell',
      tone: dwellAvg > dwellTh.crit ? 'bad' : 'warn',
      label: `Xe trong cổng TB ${fmtHM(dwellAvg)} (${nf.format(data.gate.inside)} xe)`,
      to: '/tms/gate',
    })
  }
  if (r && r.forklift.issues > 0) {
    alerts.push({ key: 'fl-issue', tone: 'bad', label: `${nf.format(r.forklift.issues)} hạng mục xe nâng lỗi`, to: '/wms/forklift' })
  }
  if (r && r.forklift.unchecked > 0) {
    alerts.push({ key: 'fl-uncheck', tone: 'warn', label: `${nf.format(r.forklift.unchecked)}/${nf.format(r.forklift.total)} xe nâng chưa checklist`, to: '/wms/forklift' })
  }
  if (data.weigh.pending2 > 0) {
    alerts.push({ key: 'weigh2', tone: 'warn', label: `${nf.format(data.weigh.pending2)} xe chờ cân lần 2`, to: '/wms/weigh-tickets' })
  }
  if (r && r.inventory.locked > 0) {
    alerts.push({ key: 'qa-lock', tone: 'warn', label: `${nf.format(r.inventory.locked)} pallet đang bị giữ QA / cách ly`, to: '/wms/inventory' })
  }

  if (alerts.length === 0) {
    return (
      <div className="k-card px-3.5 py-2 flex items-center gap-2 text-xs text-[var(--k-ok)]">
        <CheckCircle2 className="h-4 w-4 shrink-0" />
        <span className="font-medium">Không có điểm nóng nghẽn trong ngày — mọi khâu đang ổn định.</span>
      </div>
    )
  }

  return (
    <div className="k-card px-3.5 py-2.5 flex items-center gap-2 flex-wrap">
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--k-ink)] shrink-0 mr-1">
        <AlertTriangle className="h-3.5 w-3.5 text-[var(--k-warn)]" /> Cần chú ý ({alerts.length})
      </span>
      {alerts.map(a => {
        const cls = a.tone === 'bad'
          ? 'bg-red-500/12 text-[var(--k-bad)] border-red-500/25 hover:bg-red-500/20'
          : 'bg-amber-500/12 text-[var(--k-warn)] border-amber-500/25 hover:bg-amber-500/20'
        const chip = (
          <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${cls}`}>
            <span>{a.label}</span>
            {!tv && canOpen(a.to) && <ArrowUpRight className="h-3 w-3 opacity-75" />}
          </span>
        )
        return !tv && canOpen(a.to) ? <Link key={a.key} to={a.to}>{chip}</Link> : <span key={a.key}>{chip}</span>
      })}
    </div>
  )
}

// ─── Card từng KHÂU (full-width 5 cột từ xl → đủ rộng 1 dòng tiêu đề, không bẻ chữ) ───────────
function DeptCard({ title, pct, big, bigUnit, rows, to }: {
  title: string; pct: number | null; big?: string; bigUnit?: string
  rows: { label: string; value: string; cls?: string }[]; to: string
}) {
  const open = useCanSeePath()(to)
  const cls = `k-card ${open ? 'hover:border-[var(--k-data)] transition-colors' : ''} flex flex-col justify-between gap-2.5 px-4 py-3.5`
  const body = (
    <>
      <div className="flex items-center justify-between gap-2 min-h-[48px]">
        <div className="text-sm font-semibold text-[var(--k-ink)] whitespace-nowrap">{title}</div>
        {big != null ? (
          <div className="flex items-baseline gap-1 shrink-0 rounded-xl bg-[var(--k-surface-2)] px-2.5 py-1.5 border border-[var(--k-line)]">
            <span className="text-xl font-bold tabular-nums leading-none text-[var(--k-data)]">{big}</span>
            {bigUnit && <span className="text-[10px] font-medium text-[var(--k-muted)]">{bigUnit}</span>}
          </div>
        ) : (
          <RingMeter pct={pct} size={48} stroke={6} label={`${title} ${pct ?? '—'}%`} />
        )}
      </div>
      <div className="min-w-0 space-y-1 border-t border-[var(--k-line)] pt-2">
        {rows.map(r => (
          <div key={r.label} className="flex items-baseline justify-between gap-1.5 text-xs">
            <span className="text-[var(--k-muted)] truncate min-w-0">{r.label}</span>
            <span className={`tabular-nums font-semibold shrink-0 ${r.cls ?? 'text-[var(--k-ink)]'}`}>{r.value}</span>
          </div>
        ))}
      </div>
    </>
  )
  return open ? <Link to={to} className={cls}>{body}</Link> : <div className={cls}>{body}</div>
}

// ─── rail RESOURCES — 100% dùng CSS var --k-* để sáng rõ ở cả Light & TV Dark ─────────────────
function ResourceRail({ r }: { r: ControlTowerResources }) {
  const canOpen = useCanSeePath()
  const maxScans = Math.max(1, ...r.top_out.map(t => t.scans))
  const row = (label: string, n: number, sub: string) => (
    <div className="flex items-baseline justify-between gap-2 px-3.5 py-1.5 text-xs">
      <span className="text-[var(--k-muted)]">{label}</span>
      <span className="tabular-nums text-[var(--k-ink)]"><b className="text-sm">{nf.format(n)}</b> người · <span className="text-[var(--k-muted)]">{sub}</span></span>
    </div>
  )
  return (
    <KpiPanel title="Nguồn lực hôm nay">
      <div className="py-1.5 border-b border-[var(--k-line)]">
        <div className="px-3.5 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--k-muted)]">Nhân sự theo khâu</div>
        {row('Quét xuất', r.staff_out.n, `${nf.format(r.staff_out.scans)} lượt`)}
        {row('Nhập kho', r.staff_in.n, `${nf.format(r.staff_in.pallets)} pallet`)}
        {row('Kiểm / chuyển vị trí', r.stocktake.n, `${nf.format(r.stocktake.checks)} lượt`)}
        {r.stocktake.moves > 0 && (
          <div className="px-3.5 pb-1 text-[10px] text-[var(--k-muted)]">trong đó {nf.format(r.stocktake.moves)} lượt chuyển vị trí</div>
        )}
      </div>

      {r.top_out.length > 0 && (
        <div className="py-1.5 border-b border-[var(--k-line)]">
          <div className="px-3.5 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--k-muted)]">Top người quét xuất</div>
          {r.top_out.map(t => (
            <div key={t.name} className="px-3.5 py-1">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="text-[var(--k-ink)] truncate" title={t.name}>{t.name}</span>
                <span className="tabular-nums text-[var(--k-ink)] font-semibold">{nf.format(t.scans)}</span>
              </div>
              <div className="h-1.5 rounded-full bg-[var(--k-line)] mt-1 overflow-hidden">
                <div className="h-full rounded-full bg-[var(--k-data)]" style={{ width: `${(t.scans / maxScans) * 100}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="py-2 border-b border-[var(--k-line)]">
        <div className="px-3.5 pb-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--k-muted)] flex items-center gap-1.5">
          <Forklift className="h-3.5 w-3.5" /> Xe nâng ({nf.format(r.forklift.active)}/{nf.format(r.forklift.total)} hoạt động)
        </div>
        <div className="px-3.5 grid grid-cols-2 gap-x-2 gap-y-1 text-xs">
          <span className="text-[var(--k-muted)]">Hoạt động</span>
          <span className="text-right tabular-nums font-semibold text-[var(--k-ok)]">{nf.format(r.forklift.active)}</span>
          <span className="text-[var(--k-muted)]">Xe nghỉ</span>
          <span className="text-right tabular-nums font-semibold text-[var(--k-ink)]">{nf.format(r.forklift.idle)}</span>
          <span className="text-[var(--k-muted)]">Chưa checklist</span>
          <span className={`text-right tabular-nums font-semibold ${r.forklift.unchecked > 0 ? 'text-[var(--k-warn)]' : 'text-[var(--k-ink)]'}`}>{nf.format(r.forklift.unchecked)}</span>
          <span className="text-[var(--k-muted)]">Hạng mục lỗi</span>
          <span className={`text-right tabular-nums font-semibold ${r.forklift.issues > 0 ? 'text-[var(--k-bad)]' : 'text-[var(--k-ink)]'}`}>{nf.format(r.forklift.issues)}</span>
        </div>
        {canOpen('/wms/forklift') && <Link to="/wms/forklift" className="block px-3.5 pt-1.5 text-[11px] font-medium text-[var(--k-data)] hover:underline">Mở trang Xe nâng →</Link>}
      </div>

      <div className="py-2 px-3.5">
        <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--k-muted)] flex items-center gap-1.5">
          <ShieldAlert className="h-3.5 w-3.5" /> Tồn bị giữ (QA / cách ly)
        </div>
        <div className="mt-1 text-xs text-[var(--k-muted)]">
          <b className={`text-sm tabular-nums ${r.inventory.locked > 0 ? 'text-[var(--k-warn)]' : 'text-[var(--k-ok)]'}`}>{nf.format(r.inventory.locked)}</b>
          {' '}/ {nf.format(r.inventory.total)} pallet đang tồn
        </div>
      </div>
    </KpiPanel>
  )
}

// ─── dải tiến độ xuất (nguồn duy nhất của Tiến độ xuất hôm nay) ───────────────
function OutProgressStrip({ data }: { data: ControlTowerData }) {
  const o = data.outbound
  const remaining = Math.max(0, o.planned - o.scanned)
  const pct = pctOf(o.scanned, o.planned) ?? 0
  const stat = (label: string, v: number) => (
    <span className="text-xs text-white/80 whitespace-nowrap">{label} <span className="ml-1 text-base font-bold tabular-nums text-white">{nf.format(v)}</span></span>
  )
  return (
    <section className="rounded-xl bg-gradient-to-r from-blue-600 via-blue-600 to-indigo-700 px-4 py-3.5 text-white shadow-sm sm:px-5">
      <div className="flex items-center gap-x-6 gap-y-1.5 flex-wrap xl:flex-nowrap">
        <h2 className="text-[15px] font-semibold whitespace-nowrap">Tiến độ xuất hôm nay</h2>
        {stat('Kế hoạch', o.planned)}
        {stat('Đã xuất', o.scanned)}
        {stat('Còn lại', remaining)}
        <span className="ml-auto text-2xl sm:text-[28px] font-bold leading-none tabular-nums">{pct}%</span>
      </div>
      <div className="mt-2.5 h-2.5 rounded-full bg-white/20 overflow-hidden">
        <div className="h-full rounded-full bg-white transition-all duration-300" style={{ width: `${pct}%` }} />
      </div>
    </section>
  )
}

// ─── 2 panel CHUYẾN XUẤT / NHẬN HÀNG (màu khớp Hiến pháp UI v2: Hoàn thành = xanh dương) ──
function OutboundPanel({ data }: { data: ControlTowerData }) {
  const o = data.outbound
  return (
    <KpiPanel title="Chuyến xuất" hint={`${nf.format(o.total)} chuyến`}>
      <div className="px-4 py-3.5 space-y-2.5">
        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 min-w-0">
          <LegendNum dot="bg-[var(--k-none)]" label="Chờ soạn" value={o.pending} to="/wms/outbound" />
          <LegendNum dot="bg-[var(--k-warn)]" label="Đang soạn" value={o.in_progress} to="/wms/outbound" />
          {o.paused > 0 && <LegendNum dot="bg-[var(--k-bad)]" label="Tạm dừng" value={o.paused} to="/wms/outbound" />}
          <LegendNum dot="bg-[var(--k-brand)]" label="Hoàn thành" value={o.completed} to="/wms/outbound" />
        </div>
        <StackBar segs={[
          { v: o.pending, cls: 'bg-[var(--k-none)]', label: 'Chờ soạn' },
          { v: o.in_progress, cls: 'bg-[var(--k-warn)]', label: 'Đang soạn' },
          { v: o.paused, cls: 'bg-[var(--k-bad)]', label: 'Tạm dừng' },
          { v: o.completed, cls: 'bg-[var(--k-brand)]', label: 'Hoàn thành' },
        ]} />
      </div>
    </KpiPanel>
  )
}

function InboundPanel({ data }: { data: ControlTowerData }) {
  const i = data.inbound
  const hours = data.hourly ?? []
  const maxIn = Math.max(1, ...hours.map(h => h.in_pallets))
  return (
    <KpiPanel title="Nhận hàng">
      <div className="px-4 py-3.5 space-y-2.5">
        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 min-w-0">
          <LegendNum dot="bg-[var(--k-data)]" label="Phiếu nhập" value={i.orders} to="/wms/inbound" />
          <LegendNum dot="bg-[var(--k-ok)]" label="Pallet đã nhận" value={i.pallets} to="/wms/inbound" />
          <div className="col-span-2 min-w-0"><LegendNum dot="bg-[var(--k-none)]" label={QTY_CONVERTED_LABEL} value={i.cartons} title={QTY_CONVERTED_TIP} /></div>
        </div>
        <div className="flex items-end gap-px h-4 border-b border-[var(--k-line)]">
          {hours.map(h => (
            <div key={h.h} className="flex-1 rounded-t-[2px] bg-[var(--k-ok)]"
              style={{ height: `${Math.round((h.in_pallets / maxIn) * 100)}%`, minHeight: h.in_pallets ? 2 : 0 }}
              title={`${h.h}h — ${nf.format(h.in_pallets)} pallet`} />
          ))}
        </div>
      </div>
    </KpiPanel>
  )
}

// ─── Các khối chi tiết ────────────────────────────────────────────────────────
function OutMatBlock({ data }: { data: ControlTowerData }) {
  const list = data.out_by_material?.list ?? []
  const total = data.out_by_material?.n_materials ?? 0
  const nDone = data.out_by_material?.n_done ?? 0
  const nShort = data.out_by_material?.n_short ?? 0
  return (
    <Block title="Hàng xuất hôm nay theo mã" count={total}
      extra={total > 0 ? (
        <span className="ml-auto flex items-center gap-1.5 text-[10px] font-semibold">
          <span className="px-2 py-0.5 rounded-full bg-blue-500/15 text-[var(--k-data)]">{nf.format(nDone)} đủ</span>
          <span className={`px-2 py-0.5 rounded-full ${nShort > 0 ? 'bg-amber-500/15 text-[var(--k-warn)]' : 'bg-[var(--k-surface-2)] text-[var(--k-muted)]'}`}>{nf.format(nShort)} còn thiếu</span>
        </span>
      ) : undefined}>
      <table className="w-full">
        <thead>
          <tr className="text-[10px] uppercase text-[var(--k-muted)] border-b border-[var(--k-line)]">
            <th className="px-3 py-1.5 text-left font-semibold">Mã hàng</th>
            <th className="px-1.5 py-1.5 text-right font-semibold">KH</th>
            <th className="px-1.5 py-1.5 text-right font-semibold">Đã xuất</th>
            <th className="px-1.5 py-1.5 text-right font-semibold">Còn</th>
            <th className="px-3 py-1.5 text-right font-semibold">%</th>
          </tr>
        </thead>
        <tbody>
          {list.map(m => {
            const remaining = Math.max(0, m.ordered - m.scanned)
            const pct = pctOf(m.scanned, m.ordered) ?? 0
            const full = m.ordered > 0 && m.scanned >= m.ordered
            return (
              <tr key={m.code} className="border-b last:border-0 border-[var(--k-line)]">
                <td className="px-3 py-1.5 whitespace-nowrap">
                  <div className="text-xs font-medium truncate max-w-[180px] text-[var(--k-ink)]" title={`${m.code} — ${m.name}`}>{m.name}</div>
                  <div className="text-[10px] text-[var(--k-muted)]">{m.code} · {m.category}{m.loose > 0 ? ` · lẻ ${nf.format(m.loose)}` : ''}</div>
                </td>
                <td className="px-1.5 py-1.5 text-right text-xs tabular-nums whitespace-nowrap text-[var(--k-muted)]">{nf.format(m.ordered)}</td>
                <td className="px-1.5 py-1.5 text-right text-xs tabular-nums font-semibold whitespace-nowrap text-[var(--k-data)]">{nf.format(m.scanned)}</td>
                <td className={`px-1.5 py-1.5 text-right text-xs tabular-nums whitespace-nowrap ${remaining > 0 ? 'text-[var(--k-warn)]' : 'text-[var(--k-muted)]'}`}>{nf.format(remaining)}</td>
                <td className="px-3 py-1.5 text-right text-xs font-semibold tabular-nums whitespace-nowrap" style={full ? { color: 'var(--k-data)' } : undefined}>{pct}%</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {total > list.length && (
        <p className="px-3 py-1.5 text-[11px] border-t text-[var(--k-muted)] border-[var(--k-line)] xl:truncate">
          Hiện 30 mã còn thiếu nhiều nhất trong {nf.format(total)} mã — lọc thêm để soi chi tiết.
        </p>
      )}
    </Block>
  )
}

function InMatBlock({ data }: { data: ControlTowerData }) {
  const list = data.in_by_material?.list ?? []
  const total = data.in_by_material?.n_materials ?? 0
  const orders = data.inbound.orders
  return (
    <Block title="Hàng nhập hôm nay theo mã" count={total}
      extra={
        <span className={`ml-auto text-[10px] font-semibold px-2 py-0.5 rounded-full ${orders > 0 ? 'bg-emerald-500/15 text-[var(--k-ok)]' : 'bg-[var(--k-surface-2)] text-[var(--k-muted)]'}`}>
          {nf.format(orders)} phiếu nhập
        </span>
      }>
      <table className="w-full">
        <thead>
          <tr className="text-[10px] uppercase text-[var(--k-muted)] border-b border-[var(--k-line)]">
            <th className="px-3 py-1.5 text-left font-semibold">Mã hàng</th>
            <th className="px-1.5 py-1.5 text-right font-semibold">Pallet</th>
            <th className="px-3 py-1.5 text-right font-semibold" title={QTY_CONVERTED_TIP}>{QTY_CONVERTED_LABEL}</th>
          </tr>
        </thead>
        <tbody>
          {list.map(m => (
            <tr key={m.code} className="border-b last:border-0 border-[var(--k-line)]">
              <td className="px-3 py-1.5 whitespace-nowrap">
                <div className="text-xs font-medium truncate max-w-[200px] text-[var(--k-ink)]" title={`${m.code} — ${m.name}`}>{m.name}</div>
                <div className="text-[10px] text-[var(--k-muted)]">{m.code} · {m.category}</div>
              </td>
              <td className="px-1.5 py-1.5 text-right text-xs tabular-nums whitespace-nowrap text-[var(--k-muted)]">{nf.format(m.pallets)}</td>
              <td className="px-3 py-1.5 text-right text-xs tabular-nums font-semibold whitespace-nowrap text-[var(--k-ok)]">
                {nf.format(m.cartons)}
                {m.unit && <span className="ml-1 font-normal text-[var(--k-muted)]">{m.unit}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Block>
  )
}

function GateBlock({ data, now }: { data: ControlTowerData; now: Date }) {
  const dwellTh = useGateDwellThresholds()
  const list = data.gate.inside_list ?? []
  return (
    <Block title="Xe trong cổng" count={data.gate.inside}>
      <table className="w-full">
        <tbody>
          {list.map((g: ControlTowerGateRow, i) => {
            const mins = dwellMinutes(g.entry_at, now)
            return (
              <tr key={i} className="border-b last:border-0 border-[var(--k-line)]">
                <td className="px-3 py-1.5 text-xs font-mono font-semibold whitespace-nowrap text-[var(--k-ink)]">{g.plate ?? '—'}</td>
                <td className={`px-1.5 py-1.5 text-xs text-right whitespace-nowrap tabular-nums ${dwellClass(mins, dwellTh.warn, dwellTh.crit)}`} title="Thời gian ở trong cổng">{fmtDwell(mins)}</td>
                <td className="px-1.5 py-1.5 text-xs whitespace-nowrap text-[var(--k-muted)]" title="Giờ vào cổng">{g.entry_at ? formatTimestampTime(g.entry_at).slice(0, 5) : '—'}</td>
                <td className="px-2 py-1.5 text-xs whitespace-nowrap text-[var(--k-ink)]">
                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold mr-1.5 ${g.direction === 'INBOUND' ? 'bg-emerald-500/15 text-[var(--k-ok)]' : 'bg-blue-500/15 text-[var(--k-data)]'}`}>
                    {g.direction === 'INBOUND' ? 'Nhập' : 'Xuất'}
                  </span>
                  <span className="truncate">{g.company ?? '—'}</span>
                </td>
                <td className="px-2 py-1.5 text-xs whitespace-nowrap text-[var(--k-muted)]">{g.warehouse_name ?? '—'}</td>
                <td className="px-2 py-1.5 text-xs whitespace-nowrap text-[var(--k-muted)]">{g.warehouse_type ?? '—'}</td>
                <td className="px-2 py-1.5 text-xs whitespace-nowrap text-[var(--k-muted)]">{g.vehicle_type ?? '—'}</td>
                <td className="px-2 py-1.5 text-xs whitespace-nowrap text-[var(--k-muted)]">
                  {g.content ? <span className="block truncate max-w-[140px]" title={g.content}>{g.content}</span> : '—'}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </Block>
  )
}

function TripsBlock({ data }: { data: ControlTowerData }) {
  const list = data.outbound.active ?? []
  return (
    <Block title="Chuyến đang soạn hàng" count={list.length}>
      <div className="divide-y divide-[var(--k-line)]">
        {list.map((t: ControlTowerTrip) => {
          const pct = pctOf(t.scanned, t.planned) ?? 0
          const full = t.planned > 0 && t.scanned >= t.planned
          return (
            <div key={t.id} className="px-3.5 py-2">
              <div className="flex items-center gap-2 min-w-0 whitespace-nowrap">
                <span className="text-xs font-mono font-semibold text-[var(--k-ink)]">{t.group_code}</span>
                {t.status === 'PAUSED' && <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-500/15 text-[var(--k-bad)] font-semibold">Tạm dừng</span>}
                {t.npp && <span className="flex-1 text-xs font-medium truncate min-w-0 text-[var(--k-ink)]" title={t.npp}>{t.npp}</span>}
                <span className={`ml-auto shrink-0 text-xs tabular-nums font-semibold ${full ? 'text-[var(--k-data)]' : 'text-[var(--k-warn)]'}`}>
                  {nf.format(t.scanned)}/{nf.format(t.planned)} · {pct}%
                </span>
              </div>
              <div className="mt-0.5 flex items-center gap-2 min-w-0 whitespace-nowrap text-[11px] text-[var(--k-muted)] overflow-hidden">
                {t.plate && <span className="font-mono">{t.plate}</span>}
                {t.warehouse_type && <span className="px-1.5 rounded bg-[var(--k-surface-2)]">{t.warehouse_type}</span>}
                {t.export_type && <span>{t.export_type}</span>}
                {t.n_materials > 0 && <span>{t.n_materials} mã</span>}
              </div>
              <div className="mt-1.5 h-1.5 rounded-full bg-[var(--k-line)] overflow-hidden">
                <div className={`h-full rounded-full ${full ? 'bg-[var(--k-data)]' : 'bg-[var(--k-warn)]'}`} style={{ width: `${pct}%` }} />
              </div>
            </div>
          )
        })}
      </div>
    </Block>
  )
}

function HourlyBlock({ data }: { data: ControlTowerData }) {
  const [hoverH, setHoverH] = useState<number | null>(null)
  const rows = data.hourly ?? []
  const byH = new Map(rows.map(r => [r.h, r]))
  const dataHours = rows.map(r => r.h)
  const from = Math.min(6, ...(dataHours.length ? dataHours : [6]))
  const to   = Math.max(18, ...(dataHours.length ? dataHours : [18]))
  const hours = Array.from({ length: to - from + 1 }, (_, i) => from + i)
  const outVals = hours.map(h => byH.get(h)?.out_cartons ?? 0)
  const inVals  = hours.map(h => byH.get(h)?.in_pallets ?? 0)
  const maxOut = Math.max(1, ...outVals), maxIn = Math.max(1, ...inVals)
  const sumOut = outVals.reduce((a, b) => a + b, 0), sumIn = inVals.reduce((a, b) => a + b, 0)
  const hoverRow = hoverH != null ? byH.get(hoverH) : null

  return (
    <Block title="Nhịp độ theo giờ"
      extra={
        <span className="text-[11px] text-[var(--k-muted)] tabular-nums">
          {hoverH != null
            ? <><b className="text-[var(--k-ink)]">{hoverH}:00</b> · Xuất {nf.format(hoverRow?.out_cartons ?? 0)} · Nhập {nf.format(hoverRow?.in_pallets ?? 0)} pl</>
            : <>Xuất <b className="text-[var(--k-ink)]">{nf.format(sumOut)}</b> · Nhập <b className="text-[var(--k-ink)]">{nf.format(sumIn)}</b> pl</>}
        </span>
      }>
      <div className="px-4 py-3 space-y-2">
        <div className="flex h-24 items-end gap-1 border-b border-[var(--k-line)] pb-1">
          {hours.map((h, i) => (
            <div key={h}
              onMouseEnter={() => setHoverH(h)} onMouseLeave={() => setHoverH(null)}
              title={`${h}h — Xuất: ${nf.format(outVals[i])} (quy đổi) · Nhập: ${nf.format(inVals[i])} pallet`}
              className={`flex h-full flex-1 items-end justify-center gap-[2px] rounded-t px-0.5 transition-colors ${hoverH === h ? 'bg-[var(--k-surface-2)]' : ''}`}>
              <div className="w-full max-w-[8px] rounded-t-[3px] bg-[var(--k-data)]" style={{ height: `${(outVals[i] / maxOut) * 100}%`, minHeight: outVals[i] ? 3 : 0 }} />
              <div className="w-full max-w-[8px] rounded-t-[3px] bg-[var(--k-ok)]" style={{ height: `${(inVals[i] / maxIn) * 100}%`, minHeight: inVals[i] ? 3 : 0 }} />
            </div>
          ))}
        </div>
        <div className="flex gap-1">
          {hours.map(h => <div key={h} className="flex-1 text-center text-[10px] tabular-nums text-[var(--k-muted)]">{h}</div>)}
        </div>
        <div className="flex items-center gap-4 text-[11px] text-[var(--k-muted)]">
          <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[var(--k-data)]" />SL xuất (quy đổi)</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[var(--k-ok)]" />Pallet nhập</span>
        </div>
      </div>
    </Block>
  )
}

function WeighBlock({ data }: { data: ControlTowerData }) {
  const w = data.weigh
  const canWeigh = useCanSeePath()('/wms/weigh-tickets')
  const cell = 'flex-1 rounded-lg px-3.5 py-2.5 bg-[var(--k-surface-2)] border border-[var(--k-line)]'
  const label = 'text-[10px] font-semibold uppercase tracking-wide text-[var(--k-muted)]'
  const num = 'mt-0.5 text-xl font-bold tabular-nums text-[var(--k-ink)]'
  return (
    <Block title="Trạm cân hôm nay"
      extra={canWeigh ? <Link to="/wms/weigh-tickets" className="text-xs font-medium text-[var(--k-data)] hover:underline">Mở Phiếu cân →</Link> : undefined}>
      <div className="p-3.5 flex gap-2.5">
        <div className={cell}><div className={label}>Lượt cân</div><div className={num}>{nf.format(w.tickets)}</div></div>
        <div className={cell}><div className={label}>Chờ cân lần 2</div><div className={`${num} ${w.pending2 > 0 ? '!text-[var(--k-warn)]' : ''}`}>{nf.format(w.pending2)}</div></div>
        <div className={cell}><div className={label}>KL hàng (tấn)</div><div className={num}>{nf.format(Math.round(w.net_kg / 100) / 10)}</div></div>
      </div>
    </Block>
  )
}

// ─── Thân console (dùng chung màn thường + TV) ────────────────────────────────
function ConsoleBody({ data, now, tv = false }: { data: ControlTowerData; now: Date; tv?: boolean }) {
  const dwellTh = useGateDwellThresholds()
  const r = data.resources ?? null

  const insideMins = (data.gate.inside_list ?? [])
    .map(g => dwellMinutes(g.entry_at, now)).filter((m): m is number => m != null)
  const dwellAvg = insideMins.length ? Math.round(insideMins.reduce((s, m) => s + m, 0) / insideMins.length) : null
  const cleanPct = r && r.inventory.total > 0 ? Math.round(((r.inventory.total - r.inventory.locked) / r.inventory.total) * 100) : null
  const outPct = pctOf(data.outbound.scanned, data.outbound.planned)
  const loosePct = pctOf(data.outbound.loose_scanned ?? 0, data.outbound.loose_planned ?? 0)
  const gateTotal = data.gate.registered + data.gate.called + data.gate.inside + data.gate.completed
  const weighDonePct = pctOf(data.weigh.tickets - data.weigh.pending2, data.weigh.tickets)

  // Phân loại khối chi tiết: có phát sinh lên trên, khối (0) thu gọn thành 1 dòng trạng thái
  const detailBlocks: { key: string; label: string; active: boolean; node: React.ReactNode }[] = [
    { key: 'outMat', label: 'Hàng xuất theo mã (0)', active: (data.out_by_material?.list?.length ?? 0) > 0, node: <OutMatBlock data={data} /> },
    { key: 'trips',  label: 'Chuyến đang soạn (0)',  active: (data.outbound.active?.length ?? 0) > 0,     node: <TripsBlock data={data} /> },
    { key: 'inMat',  label: 'Hàng nhập theo mã (0)', active: (data.in_by_material?.list?.length ?? 0) > 0,  node: <InMatBlock data={data} /> },
    { key: 'gate',   label: 'Xe trong cổng (0)',     active: (data.gate.inside_list?.length ?? 0) > 0,     node: <GateBlock data={data} now={now} /> },
    { key: 'weigh',  label: 'Trạm cân (0)',          active: data.weigh.tickets > 0,                       node: <WeighBlock data={data} /> },
  ]
  const activeDetails = detailBlocks.filter(b => b.active)
  const idleDetails = detailBlocks.filter(b => !b.active)

  return (
    <div className="kpi-console space-y-3 sm:space-y-4">
      {/* 1. Dải Điểm nóng cần xử lý ngay */}
      <AttentionStrip data={data} dwellAvg={dwellAvg} dwellTh={dwellTh} tv={tv} />

      {/* 2. Dải 4 KPI chu trình (không lặp Tiến độ xuất / Xe nâng) */}
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
        <StatCard label="Thời gian xe trong cổng" value={fmtHM(dwellAvg)}
          icon={<Clock className="h-4 w-4" />}
          sub={`giờ:phút · ${nf.format(data.gate.inside)} xe đang trong cổng`}
          tone={dwellAvg == null ? undefined : dwellAvg > dwellTh.crit ? 'bad' : dwellAvg > dwellTh.warn ? 'warn' : 'ok'} />
        <StatCard label="Đăng ký → vào cổng TB" value={fmtHM(r?.gate_cycle.wait_mins)}
          icon={<Truck className="h-4 w-4" />}
          sub="giờ:phút · hôm nay" />
        <StatCard label="Vào → ra cổng TB" value={fmtHM(r?.gate_cycle.inout_mins)}
          icon={<Scale className="h-4 w-4" />}
          sub={`giờ:phút · ${nf.format(r?.gate_cycle.done_n ?? 0)} xe đã ra`} />
        <StatCard label="Tồn sạch (không QA giữ)" value={cleanPct == null ? '—' : `${cleanPct}%`}
          icon={<ShieldAlert className="h-4 w-4" />}
          sub={r ? `${nf.format(r.inventory.locked)} / ${nf.format(r.inventory.total)} pallet bị giữ` : ''}
          tone={cleanPct == null ? undefined : cleanPct >= 97 ? 'ok' : cleanPct >= 90 ? 'warn' : 'bad'} />
      </div>

      {/* 3. Dải Tiến độ xuất hôm nay (nguồn duy nhất) */}
      <OutProgressStrip data={data} />

      {/* 4. Hàng 5 khâu full-width (không bị rail trái bóp hẹp → tiêu đề 1 dòng gọn) */}
      <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
        <DeptCard title="Cổng" to="/tms/gate"
          pct={pctOf(data.gate.completed, gateTotal)}
          rows={[
            { label: 'Trong cổng', value: nf.format(data.gate.inside), cls: data.gate.inside > 0 ? 'text-[var(--k-warn)]' : undefined },
            { label: 'Chờ gọi', value: nf.format(data.gate.registered + data.gate.called) },
            { label: 'Đã xong', value: `${nf.format(data.gate.completed)}/${nf.format(gateTotal)}` },
          ]} />
        <DeptCard title="Xuất kho" to="/wms/outbound"
          pct={outPct}
          rows={[
            { label: 'Đang soạn', value: nf.format(data.outbound.in_progress), cls: data.outbound.in_progress > 0 ? 'text-[var(--k-warn)]' : undefined },
            { label: 'Tạm dừng', value: nf.format(data.outbound.paused), cls: data.outbound.paused > 0 ? 'text-[var(--k-bad)]' : undefined },
            { label: 'Hoàn thành', value: `${nf.format(data.outbound.completed)}/${nf.format(data.outbound.total)}`, cls: 'text-[var(--k-data)]' },
          ]} />
        <DeptCard title="Nhặt lẻ" to="/wms/loosepicking"
          pct={loosePct}
          rows={[
            { label: 'KH lẻ (quy đổi)', value: nf.format(data.outbound.loose_planned ?? 0) },
            { label: 'Đã nhặt', value: nf.format(data.outbound.loose_scanned ?? 0) },
          ]} />
        <DeptCard title="Nhập kho" to="/wms/inbound"
          pct={null} big={nf.format(data.inbound.pallets)} bigUnit="pl"
          rows={[
            { label: 'Pallet đã nhận', value: nf.format(data.inbound.pallets), cls: 'text-[var(--k-ok)]' },
            { label: 'Phiếu nhập', value: nf.format(data.inbound.orders) },
          ]} />
        <DeptCard title="Trạm cân" to="/wms/weigh-tickets"
          pct={weighDonePct}
          rows={[
            { label: 'Lượt cân', value: nf.format(data.weigh.tickets) },
            { label: 'Chờ lần 2', value: nf.format(data.weigh.pending2), cls: data.weigh.pending2 > 0 ? 'text-[var(--k-warn)]' : undefined },
            { label: 'KL (tấn)', value: nf.format(Math.round(data.weigh.net_kg / 100) / 10) },
          ]} />
      </div>

      {/* 5. Rail Nguồn lực + Dòng chảy Chuyến xuất / Nhận hàng / Nhịp độ giờ */}
      <div className="grid grid-cols-1 xl:grid-cols-[290px_minmax(0,1fr)] gap-3 sm:gap-4">
        {r
          ? <ResourceRail r={r} />
          : <div className="k-card p-3.5 text-xs text-[var(--k-muted)]">Khối nguồn lực chưa sẵn sàng.</div>}
        <div className="space-y-3 sm:space-y-4 min-w-0">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-4">
            <OutboundPanel data={data} />
            <InboundPanel data={data} />
          </div>
          {(!tv || (data.hourly?.length ?? 0) > 0) && <HourlyBlock data={data} />}
        </div>
      </div>

      {/* 6. Khối chi tiết — ưu tiên khối CÓ hoạt động lên trước */}
      {activeDetails.length > 0 && (
        <div className={`grid grid-cols-1 gap-3 sm:gap-4 ${activeDetails.length > 1 ? 'lg:grid-cols-2' : ''}`}>
          {activeDetails.map(b => <div key={b.key} className="min-w-0">{b.node}</div>)}
        </div>
      )}

      {/* Khối chưa phát sinh (0) — thu gọn thành 1 dải gọn ở màn thường (ẩn trên TV) */}
      {!tv && idleDetails.length > 0 && (
        <div className="k-card px-4 py-2.5 flex items-center gap-2 flex-wrap text-xs text-[var(--k-muted)]">
          <span className="font-semibold text-[var(--k-ink)]">Chưa phát sinh hôm nay:</span>
          {idleDetails.map((b, i) => (
            <span key={b.key} className="inline-flex items-center gap-1.5">
              {i > 0 && <span className="opacity-40">·</span>}
              <span>{b.label}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

// ─── trang chính ──────────────────────────────────────────────────────────────
export default function ControlTower() {
  const filters = useWmsFilterStore(s => s.controlTower)
  const setF    = useWmsFilterStore(s => s.setControlTower)
  const { data: warehouses = [] } = useScopedWarehouses(true)
  const { data: whTypes = [] } = useScopedWhTypes()
  const [matTerm, setMatTerm] = useState('')
  const { data: allMaterials = [], isFetching: matFetching } =
    useMaterials({ search: matTerm || undefined, limit: 50 }, !!matTerm)
  const { data, isLoading, isError, error, refreshing } = useControlTower(filters.warehouse_ids, filters.categories, filters.material_codes)

  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(t)
  }, [])

  const [tv, setTv] = useState(false)
  function enterTv() {
    setTv(true)
    document.documentElement.requestFullscreen?.().catch(() => {})
  }
  function exitTv() {
    setTv(false)
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
  }
  useEffect(() => {
    const onFs = () => { if (!document.fullscreenElement) setTv(false) }
    document.addEventListener('fullscreenchange', onFs)
    return () => document.removeEventListener('fullscreenchange', onFs)
  }, [])

  const [tvZoom, setTvZoom] = useState(1)
  useEffect(() => {
    if (!tv) return
    const calc = () => setTvZoom(Math.min(1.7, Math.max(1, window.innerWidth / 1366)))
    calc()
    window.addEventListener('resize', calc)
    return () => window.removeEventListener('resize', calc)
  }, [tv])

  const tvWhId = filters.warehouse_ids.length === 1 ? filters.warehouse_ids[0] : ''
  const [tv3d, setTv3d] = useState(false)
  const map3dOn = tv && tv3d && !!tvWhId
  const mapQ = useWarehouseMap(map3dOn ? tvWhId : '')
  const mapOccQ = useWarehouseMapOccupancy(tvWhId, map3dOn && !!mapQ.data?.map)
  const docksQ = useWarehouseDocks(tvWhId, map3dOn)
  const fps3d = useMemo(() => groupFootprints(mapQ.data?.locations ?? []).filter(f => f.anchor), [mapQ.data])
  const zone3d = useMemo(() => zoneColorMap(fps3d, naturalCompare), [fps3d])
  const occ3d = useMemo(() => new Map((mapOccQ.data ?? []).map(o => [o.location_id, o])), [mapOccQ.data])
  const dock3d = useMemo(() => new Map((docksQ.data ?? []).map(d => [d.id, d])), [docksQ.data])

  const filterDefs: FilterDef[] = [
    { key: 'warehouse', label: 'Kho', type: 'multi', searchable: true,
      options: (warehouses as { id: string; name: string }[]).map(w => ({ value: w.id, label: w.name })),
      selected: filters.warehouse_ids,
      onChange: v => setF({ warehouse_ids: v }) },
    { key: 'category', label: 'Loại kho', type: 'multi',
      options: (whTypes as { value: string }[]).map(t => ({ value: t.value, label: t.value })),
      selected: filters.categories,
      onChange: v => setF({ categories: v }) },
    { key: 'material', label: 'Mã hàng', type: 'multi', searchable: true,
      serverSearch: true, onSearchChange: setMatTerm, loading: matFetching,
      options: allMaterials.map(m => ({ value: m.material_code, label: `${m.material_code} — ${m.short_name ?? ''}` })),
      selectedOpts: filters.material_codes.map(c => ({ value: c, label: c })),
      selected: filters.material_codes,
      onChange: v => setF({ material_codes: v }) },
  ]

  const clock = now.toLocaleTimeString('vi-VN', { hour12: false })
  const whNameById = new Map((warehouses as { id: string; name: string }[]).map(w => [w.id, w.name]))
  const tvFilterChips: string[] = []
  if (filters.warehouse_ids.length > 0) tvFilterChips.push('Kho: ' + filters.warehouse_ids.map(id => whNameById.get(id) ?? id).join(', '))
  if (filters.categories.length > 0) tvFilterChips.push('Loại: ' + filters.categories.join(', '))
  if (filters.material_codes.length > 0) tvFilterChips.push(`Mã hàng: ${filters.material_codes.length} mã`)
  if (tvFilterChips.length === 0) tvFilterChips.push('Đang xem: Toàn bộ kho')

  return (
    <div className="kpi-console flex flex-col h-full bg-slate-100">
      {/* Header console */}
      <div className="border-b border-slate-200 bg-white px-3 sm:px-4 py-2 shrink-0 space-y-2">
        <div className="flex items-center gap-2 flex-wrap xl:flex-nowrap">
          <span className="hidden sm:flex text-sm font-semibold text-slate-900 items-center gap-1.5 shrink-0">
            <Activity className="h-4 w-4 text-primary" /> Giám sát vận hành
          </span>
          {/* điện thoại: lúc đang cập nhật, nhãn số liệu đứng vào chỗ ngày + giờ để thanh trên không nhảy hàng */}
          <span className={`text-xs text-slate-500 ${refreshing ? 'hidden sm:inline' : ''}`}>{data ? formatDate(data.date) : ''}</span>
          <span className={`${refreshing ? 'hidden sm:inline-flex' : 'inline-flex'} items-center gap-1.5 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-mono font-semibold text-primary tabular-nums`}>
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
            {clock}
          </span>
          {data?.stale && (
            <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 whitespace-nowrap">
              <span className={refreshing ? 'hidden sm:inline' : ''}>Số liệu lúc </span>{data.computed_at ? formatTimestampTime(data.computed_at) : '—'} · {refreshing ? 'đang cập nhật…' : 'hệ thống đang bận'}
            </span>
          )}
          <span className="flex-1" />
          <FilterSheetButton defs={filterDefs} className="sm:hidden" />
          <button type="button" onClick={enterTv}
            className="h-8 sm:h-7 px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-1.5 transition-colors">
            <Tv className="h-3.5 w-3.5 text-slate-500" /> Chế độ TV
          </button>
        </div>
        <FilterBar defs={filterDefs} className="hidden sm:flex" />
      </div>

      <div className="flex-1 min-h-0 overflow-auto p-3 sm:p-4 pb-20 lg:pb-6">
        {isLoading ? (
          <p className="p-6 text-center text-sm text-slate-500">Đang tải số liệu…</p>
        ) : isError ? (
          <div className="p-6 text-center text-sm text-red-600">
            {(error as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Lỗi tải số liệu giám sát.'}
          </div>
        ) : data ? (
          <ConsoleBody data={data} now={now} />
        ) : null}
      </div>

      {tv && data && (
        <div className="tv-console fixed inset-0 z-[45] bg-slate-900 text-slate-100 flex flex-col px-5 py-4 gap-4 overflow-auto">
          <div className="flex items-center gap-3 shrink-0 flex-wrap">
            <Activity className="h-7 w-7 text-sky-400" />
            <span className="text-2xl font-bold uppercase tracking-wide">Giám sát vận hành</span>
            <span className="text-base text-slate-300">{formatDate(data.date)}</span>
            {tvFilterChips.map(c => (
              <span key={c} className="text-xs px-2.5 py-1 rounded-full bg-sky-500/20 text-sky-200 border border-sky-500/40 max-w-[360px] truncate" title={c}>{c}</span>
            ))}
            <FilterSheetButton defs={filterDefs} />
            {tvWhId && (
              <button type="button" onClick={() => setTv3d(v => !v)} title={tv3d ? 'Về bảng số liệu' : 'Sơ đồ kho 3D của kho đang lọc'}
                className={`h-9 px-3 rounded-lg border text-sm font-medium flex items-center gap-1.5 ${tv3d ? 'border-sky-400 bg-sky-500/20 text-sky-200' : 'border-slate-600 text-slate-300 hover:bg-white/10'}`}>
                <Box className="h-4 w-4" /> {tv3d ? 'Bảng số liệu' : 'Sơ đồ 3D'}
              </button>
            )}
            <span className="ml-auto text-4xl font-mono font-bold tabular-nums text-sky-300 leading-none">{clock}</span>
            <button type="button" onClick={exitTv} className="h-10 w-10 inline-flex items-center justify-center rounded-lg hover:bg-white/10" title="Thóat chế độ TV">
              <X className="h-6 w-6" />
            </button>
          </div>
          {map3dOn ? (
            mapQ.data?.map ? (
              <WarehouseMap3D frame={{ width: mapQ.data.map.width, height: mapQ.data.map.height }} cellM={Number(mapQ.data.map.cell_m) || 1.2}
                blocked={mapQ.data.map.blocked ?? []} footprints={fps3d} zoneColor={zone3d} occByLoc={occ3d} dockByLoc={dock3d}
                autoRotate className="relative flex-1 min-h-[60vh] rounded-xl overflow-hidden" />
            ) : (
              <p className="p-6 text-lg text-slate-300">
                {mapQ.isLoading ? 'Đang tải bản vẽ…' : mapQ.isError ? 'Không mở được bản vẽ kho này (cần quyền Sơ đồ kho → Xem).' : 'Kho này chưa có bản vẽ ở Sơ đồ kho — dựng bản vẽ rồi mở lại.'}
              </p>
            )
          ) : (
            <div style={{ zoom: tvZoom }} className="flex-1">
              <ConsoleBody data={data} now={now} tv />
            </div>
          )}
        </div>
      )}
    </div>
  )
}
