// Dashboard Tổng quan — phong cách báo cáo điều hành hiện đại (Hiến pháp UI v2):
// · 1 hàng 4 KPI chủ lực không trùng lặp (Tồn kho · Sức chứa tổng · Nhập hôm nay · Xuất hôm nay)
// · Biểu đồ cơ cấu CategoryBreakdown (Donut + % + thanh phân bổ, thay Treemap 1 màu) + RankBars có % + HeroPanel gọn
// · Sức chứa khu vực kho ưu tiên khu có tồn / cảnh báo ≥ 80% (ẩn bớt khu 0% bằng toggle)
// · Bảng Tồn kho theo kho trải đủ 100% bề rộng trên PC (bỏ card Thao tác nhanh trùng Sidebar; giữ thanh pill gọn trên mobile)
// LOGIC SỐ LIỆU GIỮ NGUYÊN 100% (RPC dashboard_stats, gộp kho×loại, sức chứa xếp % cao nhất lên đầu).
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Package, PackagePlus, PackageMinus, Truck, LayoutDashboard, Boxes, Warehouse, AlertTriangle } from 'lucide-react'
import { Skeleton } from '@/components/ui/skeleton'
import { useDashboardStats, type DashboardStats } from '@/api/hooks'
import { formatTimestampTime } from '@/utils/formatters'
import { useScopedWarehouses } from '@/hooks/useUserScope'
import { useMobileTabs } from '@/hooks/useMobileSurface'
import { useWmsFilterStore } from '@/stores/wmsFilterStore'
import { DashboardProductivity } from '@/components/wms/DashboardProductivity'
import { DashboardService } from '@/components/wms/DashboardService'
import { DashboardKpi } from '@/components/wms/DashboardKpi'
import { StatCard, DASH_SK } from '@/components/wms/DashboardPanel'
import { CategoryBreakdown, HeroPanel, HeroStat, KpiPanel, RankBars, RingMeter, TickGauge } from '@/components/wms/KpiCharts'
import { StatusBadge, type BadgeTone } from '@/components/shared/StatusBadge'
import { QTY_CONVERTED_LABEL, QTY_CONVERTED_TIP, unitLabel } from '@/utils/qtyUnits'
import { useCanSeePath } from '@/hooks/useCanSeePath'

type ZoneCap = NonNullable<DashboardStats['zones']>[number]

const nf = (n: number) => Number(n ?? 0).toLocaleString('vi-VN')
const nf0 = (n: number) => Math.round(Number(n ?? 0)).toLocaleString('vi-VN')

const MODE_TONE: Record<string, BadgeTone> = {
  QR: 'green',
  QTY: 'blue',
  QTY_DATE: 'purple',
  NONE: 'slate',
}

// Chưa đầy thật thì không làm tròn lên "100%" (99.6% → 99%)
const pctText = (pct: number) => (pct >= 100 ? Math.round(pct) : pct >= 10 ? Math.min(99, Math.round(pct)) : Math.round(pct * 10) / 10)

export default function Dashboard() {
  const { data: scopedWhs = [] } = useScopedWarehouses(true)
  const whId = useWmsFilterStore(s => s.dashboard.warehouseId)
  // Kho đã chọn không còn trong scope (đổi phân quyền) → coi như "Tất cả kho"
  const effWhId = scopedWhs.length > 0 && whId && !scopedWhs.some(w => w.id === whId) ? '' : whId
  const { data: stats, isLoading, isError } = useDashboardStats(effWhId)
  const canOpen = useCanSeePath()
  const today = new Date().toLocaleDateString('vi-VN', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' })

  // Gộp theo kho (RPC trả dòng kho×loại) + tổng toàn scope
  const { byWarehouse, totals, byCategory } = useMemo(() => {
    const rows = stats?.inventory ?? []
    const map = new Map<string, {
      warehouse_id: string; warehouse_name: string; inventory_mode: string | null
      pallets: number; cartons: number
      cats: { category: string; pallets: number; cartons: number; materials: number }[]
    }>()
    const catMap = new Map<string, number>()
    let pallets = 0, cartons = 0
    for (const r of rows) {
      let w = map.get(r.warehouse_id)
      if (!w) {
        w = { warehouse_id: r.warehouse_id, warehouse_name: r.warehouse_name, inventory_mode: r.inventory_mode, pallets: 0, cartons: 0, cats: [] }
        map.set(r.warehouse_id, w)
      }
      w.pallets += Number(r.pallets); w.cartons += Number(r.cartons)
      w.cats.push({ category: r.category, pallets: Number(r.pallets), cartons: Number(r.cartons), materials: Number(r.materials) })
      pallets += Number(r.pallets); cartons += Number(r.cartons)
      const c = r.category || 'Chưa phân loại'
      catMap.set(c, (catMap.get(c) ?? 0) + Number(r.pallets))
    }
    const list = [...map.values()].sort((a, b) => b.pallets - a.pallets)
    return {
      byWarehouse: list,
      totals: { pallets, cartons, warehouses: list.length },
      byCategory: [...catMap.entries()].map(([k, value]) => ({ key: k, label: k, value })),
    }
  }, [stats])

  const t = stats?.today

  // Sức chứa khu vực: gom theo kho, xếp % dùng cao nhất lên đầu + đếm khu cảnh báo ≥ 80% và khu trống
  const { zonesByWh, capTotal, hotZones, emptyZoneCount } = useMemo(() => {
    const map = new Map<string, { warehouse_name: string; zones: ZoneCap[]; used: number; cap: number }>()
    let hot = 0, empty = 0
    for (const z of stats?.zones ?? []) {
      let g = map.get(z.warehouse_id)
      if (!g) { g = { warehouse_name: z.warehouse_name, zones: [], used: 0, cap: 0 }; map.set(z.warehouse_id, g) }
      g.zones.push(z); g.used += z.used; g.cap += z.capacity
      if (z.capacity > 0 && (z.used / z.capacity) >= 0.8) hot++
      if (z.used <= 0) empty++
    }
    const pctOf = (g: { used: number; cap: number }) => (g.cap > 0 ? g.used / g.cap : g.used > 0 ? -1 : -2)
    const grouped = [...map.values()].sort((a, b) => pctOf(b) - pctOf(a))
    const zs = (stats?.zones ?? []).filter(z => z.capacity > 0)
    const used = zs.reduce((s, z) => s + z.used, 0), cap = zs.reduce((s, z) => s + z.capacity, 0)
    return {
      zonesByWh: grouped,
      capTotal: { used, cap, pct: cap > 0 ? (used / cap) * 100 : null, undeclared: (stats?.zones?.length ?? 0) - zs.length },
      hotZones: hot,
      emptyZoneCount: empty,
    }
  }, [stats])

  const [showEmptyZones, setShowEmptyZones] = useState(false)
  const [showAllWh, setShowAllWh] = useState(false)
  const WH_SHOW_CAP = 12

  const filteredZonesByWh = useMemo(() => {
    if (showEmptyZones) return zonesByWh
    const active = zonesByWh
      .map(g => ({ ...g, zones: g.zones.filter(z => z.used > 0) }))
      .filter(g => g.zones.length > 0)
    return active.length > 0 ? active : zonesByWh
  }, [zonesByWh, showEmptyZones])

  const visibleWhGroups = showAllWh ? filteredZonesByWh : filteredZonesByWh.slice(0, WH_SHOW_CAP)

  const sk = DASH_SK
  const outPct = t && t.outbound_planned > 0 ? Math.min(100, Math.round((t.outbound_scanned / t.outbound_planned) * 100)) : null

  const TABS = useMemo(() => [
    { key: 'all',   label: 'Tổng quan' },
    { key: 'in',    label: 'Nhập' },
    { key: 'out',   label: 'Xuất' },
    { key: 'stock', label: 'Tồn kho' },
    { key: 'prod',  label: 'Năng suất' },
    { key: 'svc',   label: 'Dịch vụ' },
    { key: 'kpi',   label: 'KPI' },
  ] as const, [])
  type TabKey = typeof TABS[number]['key']
  const [tab, setTab] = useState<TabKey>('all')
  const tabs = useMobileTabs('/', TABS, tab, setTab)
  const isReport = tab === 'prod' || tab === 'svc' || tab === 'kpi'
  const show = (k: Exclude<TabKey, 'all' | 'prod' | 'svc' | 'kpi'>) => !isReport && (tab === 'all' || tab === k)

  const remaining = Math.max(0, (t?.outbound_planned ?? 0) - (t?.outbound_scanned ?? 0))
  const unitSummary = (stats?.by_unit ?? []).slice(0, 3).map(u => `${nf0(u.qty)} ${unitLabel(u.unit)}`).join(' · ')

  const outHero = (
    <HeroPanel title="Tiến độ xuất hôm nay" hint={<span title={QTY_CONVERTED_TIP}>{QTY_CONVERTED_LABEL}</span>}
      top={
        <div className="mt-3 flex items-center gap-4">
          <RingMeter pct={outPct} size={84} stroke={9} color="#fff" track="rgba(255,255,255,.22)" label={`Tiến độ xuất ${outPct ?? 0}%`} />
          <div className="min-w-0 text-sm leading-snug">
            {t?.outbound_planned
              ? <><b className="text-xl font-bold tabular-nums">{nf0(t.outbound_scanned)}</b><span className="text-white/80"> / {nf0(t.outbound_planned)} KH</span></>
              : <span className="text-white/85">Chưa có kế hoạch xuất hôm nay</span>}
          </div>
        </div>
      }>
      <HeroStat label="Còn phải xuất" value={nf0(remaining)} title={QTY_CONVERTED_TIP} />
      <HeroStat label="Chuyến xuất" value={nf(t?.outbound_gdos ?? 0)} />
    </HeroPanel>
  )

  const quickLinks = [
    { to: '/wms/inbound', icon: PackagePlus, label: 'Nhập kho' },
    { to: '/wms/outbound', icon: PackageMinus, label: 'Xuất kho' },
    { to: '/wms/inventory', icon: Package, label: 'Tồn kho' },
    { to: '/tms/bookings', icon: Truck, label: 'Kế hoạch VC' },
  ].filter(q => canOpen(q.to))

  return (
    <div className="kpi-console flex flex-col h-full bg-slate-100">
      {/* Header console — 1 nguồn phạm vi kho duy nhất ở Header chính, bỏ ô chọn kho lặp và bỏ chữ "thời gian thực" mâu thuẫn */}
      <div className="border-b border-slate-200 bg-white px-3 sm:px-4 py-2 shrink-0">
        <div className="flex items-center gap-2 flex-wrap xl:flex-nowrap">
          <span className="hidden sm:flex text-sm font-semibold text-slate-900 items-center gap-1.5 shrink-0">
            <LayoutDashboard className="h-4 w-4 text-primary" /> Tổng quan hệ thống
          </span>
          <span className="text-xs text-slate-500 sm:border-l sm:border-slate-200 sm:pl-2">{today}</span>
          <span className="flex-1" />
          {stats?.computed_at && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 whitespace-nowrap"
              title="Số liệu tổng hợp toàn công ty được làm mới định kỳ (tối đa 30 phút) hoặc ngay khi lọc 1 kho cụ thể.">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              Cập nhật {formatTimestampTime(stats.computed_at).slice(0, 5)}
            </span>
          )}
        </div>
        {/* Thanh tab chủ đề — 1 hàng cuộn ngang trên mobile, bo khối gọn trên PC */}
        <div className="mt-2 flex overflow-x-auto no-scrollbar gap-1 text-xs font-semibold sm:w-fit sm:gap-0 sm:rounded-lg sm:border sm:border-slate-200 sm:overflow-hidden">
          {tabs.map(({ key, label }) => (
            <button key={key} type="button" onClick={() => setTab(key)}
              className={`h-9 sm:h-8 shrink-0 whitespace-nowrap rounded-md border border-slate-200 px-3 transition-colors sm:rounded-none sm:border-0 sm:border-l sm:first:border-l-0 ${
                tab === key
                  ? 'bg-primary text-white border-primary'
                  : 'bg-white text-slate-600 hover:bg-slate-50'}`}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-auto p-3 sm:p-4 pb-20 lg:pb-6 space-y-3 sm:space-y-4">
        {isError && !isReport && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
            Không tải được số liệu dashboard — thử tải lại trang.
          </div>
        )}

        {tab === 'prod' && <DashboardProductivity warehouseId={effWhId} />}
        {tab === 'svc'  && <DashboardService warehouseId={effWhId} />}
        {tab === 'kpi'  && <DashboardKpi warehouseId={effWhId} />}

        {/* Hàng 1 — 4 KPI Executive chủ lực (không lặp lại thông tin giữa các thẻ) */}
        {!isReport && (
          <div className={`grid gap-3 sm:gap-4 ${tab === 'all' ? 'grid-cols-2 lg:grid-cols-4' : 'grid-cols-2 lg:grid-cols-3'}`}>
            {isLoading ? (
              Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className={`h-[112px] rounded-xl ${sk}`} />)
            ) : (
              <>
                {show('stock') && (
                  <StatCard
                    label="Pallet đang tồn"
                    value={nf0(totals.pallets)}
                    unit={`${totals.warehouses} kho`}
                    tone="info"
                    icon={<Boxes className="h-4 w-4" />}
                    sub={unitSummary || `${nf0(totals.cartons)} quy đổi`}
                    title={(stats?.by_unit ?? []).map(u => `${nf(u.qty)} ${unitLabel(u.unit)}`).join(' · ') || undefined}
                  />
                )}
                {show('stock') && (
                  <StatCard
                    label="Sức chứa hệ thống"
                    value={capTotal.pct == null ? '—' : `${pctText(capTotal.pct)}%`}
                    pct={capTotal.pct}
                    tone={capTotal.pct == null ? undefined : capTotal.pct >= 95 ? 'bad' : capTotal.pct >= 80 ? 'warn' : 'info'}
                    icon={<Warehouse className="h-4 w-4" />}
                    badge={hotZones > 0 ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-700">
                        <AlertTriangle className="h-3 w-3" /> {hotZones} khu ≥80%
                      </span>
                    ) : undefined}
                    sub={capTotal.cap > 0 ? `${nf(capTotal.used)} / ${nf(capTotal.cap)} pallet` : 'Chưa khai sức chứa'}
                  />
                )}
                {show('in') && (
                  <StatCard
                    label="Nhập hôm nay"
                    value={nf(t?.inbound_cartons ?? 0)}
                    unit="quy đổi"
                    tone={(t?.inbound_orders ?? 0) > 0 ? 'ok' : undefined}
                    icon={<PackagePlus className="h-4 w-4" />}
                    sub={`${nf(t?.inbound_orders ?? 0)} phiếu nhập trong ngày`}
                    title={QTY_CONVERTED_TIP}
                  />
                )}
                {show('out') && (
                  <StatCard
                    label="Xuất hôm nay"
                    value={nf0(t?.outbound_scanned ?? 0)}
                    unit={t?.outbound_planned ? `/ ${nf0(t.outbound_planned)} KH` : 'quy đổi'}
                    pct={outPct}
                    tone={outPct != null && outPct >= 100 ? 'ok' : outPct != null && outPct > 0 ? 'info' : undefined}
                    icon={<PackageMinus className="h-4 w-4" />}
                    sub={t?.outbound_gdos ? `${nf(t.outbound_gdos)} chuyến xuất · còn ${nf0(remaining)}` : 'Chưa có chuyến xuất hôm nay'}
                    title={QTY_CONVERTED_TIP}
                  />
                )}
              </>
            )}
          </div>
        )}

        {/* Hàng 2 — Sức chứa & cảnh báo khu vực kho (đẩy lên vùng ưu tiên, lọc bớt khu 0% mặc định) */}
        {show('stock') && (isLoading || zonesByWh.length > 0) && (
          <KpiPanel
            title="Sức chứa khu vực kho"
            hint={hotZones > 0 ? `${hotZones} khu chạm ngưỡng ≥ 80%` : 'pallet tồn / pallet tối đa'}
            right={emptyZoneCount > 0 ? (
              <button type="button" onClick={() => setShowEmptyZones(v => !v)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 transition-colors whitespace-nowrap">
                {showEmptyZones ? 'Ẩn khu trống (0%)' : `Hiện thêm ${emptyZoneCount} khu trống`}
              </button>
            ) : undefined}
          >
            {isLoading ? (
              <div className="p-4 space-y-2">
                {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className={`h-6 rounded ${sk}`} />)}
              </div>
            ) : (
              <div className="grid grid-cols-1 xl:grid-cols-[230px_minmax(0,1fr)]">
                <div className="flex flex-col justify-center gap-1 border-b border-[var(--k-line)] px-4 py-3 xl:border-b-0 xl:border-r">
                  <TickGauge value={capTotal.pct} marks={[80]}
                    label={capTotal.pct == null ? '—' : `${pctText(capTotal.pct)}%`}
                    sub={capTotal.cap > 0 ? `${nf(capTotal.used)} / ${nf(capTotal.cap)} pallet` : 'chưa khai sức chứa'} />
                  <p className="text-center text-[11px] leading-snug text-[var(--k-muted)]">
                    Vạch đậm: mốc 80%{capTotal.undeclared > 0 ? ` · ${capTotal.undeclared} khu chưa khai` : ''}
                  </p>
                </div>
                <div className="p-3 sm:p-4">
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-8 gap-y-3">
                    {visibleWhGroups.map(g => {
                      const tUsed = g.used, tCap = g.cap
                      return (
                        <div key={g.warehouse_name} className="self-start min-w-0">
                          <div className="flex items-baseline justify-between gap-2 border-b border-[var(--k-line)] pb-1.5">
                            <p className="text-xs font-semibold text-slate-800 truncate">{g.warehouse_name}</p>
                            <p className="shrink-0 text-[11px] tabular-nums font-medium text-[var(--k-muted)]">
                              {nf(tUsed)} / {tCap > 0 ? nf(tCap) : '—'}
                            </p>
                          </div>
                          {g.zones.map(z => {
                            const pct = z.capacity > 0 ? (z.used / z.capacity) * 100 : null
                            const barColor = pct == null ? 'var(--k-none)'
                              : pct >= 100 ? 'var(--k-bad)'
                              : pct >= 80 ? 'var(--k-warn)'
                              : 'var(--k-data)'
                            const pctTxt = pct == null ? null : pctText(pct)
                            const isHot = pct != null && pct >= 80
                            return (
                              <div key={z.zone_id} className={`flex items-center gap-2 py-1.5 px-1.5 -mx-1.5 rounded-md border-b border-[var(--k-line)] last:border-0 ${isHot ? 'bg-amber-50/40' : ''}`}
                                title={`${z.name} (${z.code})${z.category ? ` · ${z.category}` : ''} — ${pct == null
                                  ? 'chưa khai pallet tối đa'
                                  : `${pctTxt}% đã dùng · còn ${nf(Math.max(0, z.capacity - z.used))} chỗ`}`}>
                                <p className="flex-1 min-w-0 truncate text-xs font-medium text-slate-700">
                                  {z.name}<span className="ml-1.5 text-[10px] font-mono text-[var(--k-muted)]">{z.code}</span>
                                </p>
                                <div className="hidden sm:block w-20 shrink-0 h-2 overflow-hidden rounded-full bg-[var(--k-line)]">
                                  <div className="h-full rounded-full transition-all duration-300" style={{ width: `${pct == null ? 0 : Math.min(100, pct)}%`, background: barColor }} />
                                </div>
                                <p className="w-[104px] shrink-0 whitespace-nowrap text-right text-[11px] font-medium tabular-nums">
                                  {nf(z.used)}<span className="font-normal text-[var(--k-muted)]"> / {z.capacity > 0 ? nf(z.capacity) : '—'}</span>
                                </p>
                                <p className="w-11 shrink-0 text-right text-[11px] font-bold tabular-nums"
                                  style={{ color: pct == null ? 'var(--k-muted)' : pct >= 100 ? 'var(--k-bad)' : pct >= 80 ? 'var(--k-warn)' : 'var(--k-muted)' }}>
                                  {pct == null ? '—' : `${pctTxt}%`}
                                </p>
                              </div>
                            )
                          })}
                        </div>
                      )
                    })}
                  </div>
                  {filteredZonesByWh.length > WH_SHOW_CAP && (
                    <button type="button" onClick={() => setShowAllWh(v => !v)}
                      className="mt-2.5 w-full rounded-lg border border-[var(--k-line)] py-1.5 text-xs font-medium text-[var(--k-muted)] hover:bg-[var(--k-surface-2)]">
                      {showAllWh ? 'Thu gọn' : `Hiện tất cả ${filteredZonesByWh.length} kho (đang hiện ${WH_SHOW_CAP} kho căng chỗ nhất)`}
                    </button>
                  )}
                </div>
              </div>
            )}
          </KpiPanel>
        )}

        {/* Hàng 3 — Cơ cấu tồn theo loại (Donut + %) · Xếp hạng Pallet theo kho · Tiến độ xuất hôm nay */}
        {!isReport && !isLoading && (show('out') || show('stock')) && (
          <div className={`grid grid-cols-1 gap-3 sm:gap-4 ${tab === 'all'
            ? 'lg:grid-cols-2 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1.1fr)_minmax(0,0.9fr)]'
            : tab === 'stock' ? 'lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]' : 'lg:grid-cols-2'}`}>
            {show('stock') && (
              <KpiPanel title="Cơ cấu tồn theo loại hàng" hint={`${nf0(totals.pallets)} pallet`}>
                <CategoryBreakdown items={byCategory} unit="pallet" />
              </KpiPanel>
            )}
            {show('stock') && (
              <KpiPanel title="Pallet theo kho" hint={`${totals.warehouses} kho có tồn`}>
                <RankBars showShare empty="Chưa có tồn kho trong phạm vi của bạn."
                  rows={byWarehouse.map(w => ({
                    key: w.warehouse_id,
                    label: w.warehouse_name,
                    value: w.pallets,
                    text: nf(w.pallets),
                    title: `${w.warehouse_name}: ${nf(w.pallets)} pallet — ${w.cats.map(c => `${c.category} ${nf(c.pallets)}`).join(' · ')}`,
                  }))} />
              </KpiPanel>
            )}
            {show('out') && <div className={tab === 'all' ? 'lg:col-span-2 xl:col-span-1' : ''}>{outHero}</div>}
          </div>
        )}

        {/* Lối tắt nhanh CHỈ hiện trên mobile (PC đã luôn có Sidebar trái) */}
        {!isReport && quickLinks.length > 0 && (
          <div className="flex lg:hidden gap-2 overflow-x-auto no-scrollbar">
            {quickLinks.map(({ to, icon: Icon, label }) => (
              <Link key={to} to={to}
                className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 shadow-sm active:scale-[0.98]">
                <Icon className="h-4 w-4 text-primary" />
                {label}
              </Link>
            ))}
          </div>
        )}

        {/* Hàng 4 — Bảng tồn kho theo kho trải đủ 100% bề rộng */}
        {show('stock') && (
          <KpiPanel title="Chi tiết tồn kho theo kho"
            hint={`${totals.warehouses} kho`}
            right={canOpen('/wms/inventory') ? <Link to="/wms/inventory" className="text-xs font-medium text-primary hover:underline">Mở bảng Tồn kho →</Link> : undefined}>
            {isLoading ? (
              <div className="p-4 space-y-2">
                {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className={`h-9 ${sk}`} />)}
              </div>
            ) : byWarehouse.length === 0 ? (
              <p className="px-4 py-6 text-xs text-[var(--k-muted)]">Chưa có tồn kho trong phạm vi của bạn.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px]">
                  <thead>
                    <tr className="border-b border-[var(--k-line)] bg-slate-50/80">
                      <th className="px-4 py-2 text-left text-[10px] font-semibold uppercase tracking-wide text-[var(--k-muted)] whitespace-nowrap">Kho</th>
                      <th className="px-3 py-2 text-left text-[10px] font-semibold uppercase tracking-wide text-[var(--k-muted)] whitespace-nowrap">Loại hàng</th>
                      <th className="px-3 py-2 text-right text-[10px] font-semibold uppercase tracking-wide text-[var(--k-muted)] whitespace-nowrap">Pallet</th>
                      <th className="px-3 py-2 text-right text-[10px] font-semibold uppercase tracking-wide text-[var(--k-muted)] whitespace-nowrap" title={QTY_CONVERTED_TIP}>{QTY_CONVERTED_LABEL}</th>
                      <th className="px-4 py-2 text-right text-[10px] font-semibold uppercase tracking-wide text-[var(--k-muted)] whitespace-nowrap">Mã hàng</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byWarehouse.map(w => (
                      w.cats.map((c, ci) => (
                        <tr key={`${w.warehouse_id}-${c.category}`} className={`border-b border-[var(--k-line)] hover:bg-slate-50/70 transition-colors ${ci === 0 ? '[&_td]:border-t [&_td]:border-t-slate-200' : ''}`}>
                          <td className="px-4 py-2 whitespace-nowrap">
                            {ci === 0 && (
                              <span className="flex items-center gap-2">
                                <span className="max-w-[220px] truncate text-xs font-semibold text-slate-800" title={w.warehouse_name}>{w.warehouse_name}</span>
                                {w.inventory_mode && (
                                  <StatusBadge tone={MODE_TONE[w.inventory_mode] ?? 'slate'}>{w.inventory_mode}</StatusBadge>
                                )}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-xs text-slate-600 whitespace-nowrap">{c.category}</td>
                          <td className="px-3 py-2 text-xs text-right font-semibold tabular-nums whitespace-nowrap">{nf(c.pallets)}</td>
                          <td className="px-3 py-2 text-xs text-right font-semibold tabular-nums whitespace-nowrap">{nf(c.cartons)}</td>
                          <td className="px-4 py-2 text-xs text-right tabular-nums text-[var(--k-muted)] whitespace-nowrap">{nf(c.materials)}</td>
                        </tr>
                      ))
                    ))}
                    <tr className="bg-slate-50 font-semibold">
                      <td className="px-4 py-2.5 text-xs" colSpan={2}>Tổng cộng ({totals.warehouses} kho)</td>
                      <td className="px-3 py-2.5 text-xs text-right tabular-nums">{nf(totals.pallets)}</td>
                      <td className="px-3 py-2.5 text-xs text-right tabular-nums">{nf(totals.cartons)}</td>
                      <td className="px-4 py-2.5" />
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </KpiPanel>
        )}
      </div>
    </div>
  )
}
