// TRANG "BÁO CÁO NVL" — 22/11: TAB MẶC ĐỊNH "Tổng quan" (MesDashboard — dashboard theo thời gian 1 ngày → 3 năm, khuôn "trung tâm điều hành",
// bấm vào số / biểu đồ ⇒ bảng dữ liệu đứng sau). 18/11 f: tab "Theo chu kỳ" (CycleReport — user: "theo chu kỳ, chu kỳ lớn hơn ca, mẻ";
// báo cáo cuối tách ca · mẻ · nhân sự). 18/11 g: tab "Dữ liệu thô" (ConsumptionRaw — tiêu hao NVL mỗi dòng một phát sinh, đủ cột cho SAP).
// Tab "Đếm tồn theo ca" = báo cáo theo ca dưới đây. 25/11 tab "Chênh lệch tồn" (StockVariance — kiểm kê đối chiếu SAP: hàng chặn + điều chỉnh).
// BÁO CÁO SỬ DỤNG NVL THEO CA (MES 14/11/2026) — thay biểu mẫu giấy NB-QA-BM-CB.01 (user: "mục tiêu là bỏ các tờ giấy này đi").
// Một báo cáo = MỘT CA của một kho chế biến. Mọi con số tự ra từ các lần cấp nguyên liệu cho mẻ; người chỉ nhập TỒN CUỐI THỰC TẾ rồi CHỐT ca.
// Cột đúng thứ tự tờ giấy: Tồn đầu thực tế · Nhập · dùng theo TỪNG MẺ (BTP / chu kỳ / mẻ) · Tổng sử dụng · Tồn cuối thực tế · Tồn cuối sổ sách · Chênh lệch.
// Máy tính = bảng; điện thoại = danh sách mỗi nguyên liệu một dòng có ô nhập số đếm.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { CycleReport } from '@/components/wms/production/CycleReport'
import { MesDashboard } from '@/components/wms/production/MesDashboard'
import { ConsumptionRaw } from '@/components/wms/production/ConsumptionRaw'
import { StockVariance } from '@/components/wms/production/StockVariance'
import { ShiftAdjustSheet } from '@/components/wms/production/BlockSheets'
import { useWmsFilterStore } from '@/stores/wmsFilterStore'
import { useMobileTabs } from '@/hooks/useMobileSurface'
import type { AxiosError } from 'axios'
import * as XLSX from 'xlsx'
import { Plus, FileDown, Save, CheckCheck, Scale } from 'lucide-react'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ResizableTable, type RtColDef } from '@/components/shared/ResizableTable'
import { TableEmptyRow } from '@/components/shared/TableEmptyRow'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { FormSheet } from '@/components/shared/FormSheet'
import { useConfirmDialog } from '@/components/shared/ConfirmDialog'
import { useAuthStore } from '@/stores/authStore'
import { useGlobalScopeStore } from '@/stores/globalScopeStore'
import { can, type ModulePermissions } from '@/config/permissions'
import { useProductionWarehouses, useShiftReports, useShiftReport, useOpenShift, useSaveShift, useShiftNames, useShiftNow, defaultKitchen, type ShiftRow } from '@/api/productionHooks'
import { qtyNum, matUnitCode, unitCode } from '@/utils/unitCode'
import { Check } from 'lucide-react'
import { MobileNumHead, MobileNumRow, type NumCol } from '@/components/wms/production/MobileNumGrid'
import { parseVnNumber, vnNumberInput } from '@/utils/vnNumber'
import { formatDate, formatDateTime } from '@/utils/formatters'
import { canSeeFormula } from '@/utils/mesAccess'
import { saveWorkbook } from '@/utils/saveExcel'
import { sanitizeAoa } from '@/utils/excelSafe'

const TD = 'px-2 py-1 text-[10px] whitespace-nowrap'
const NUM = `${TD} text-right font-semibold tabular-nums`
const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Lỗi không xác định'
const todayVN = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const r3 = (n: number) => Math.round(n * 1000) / 1000
const dash = <span className="text-slate-300 font-normal">—</span>
// điện thoại: nhãn cột in một lần, mỗi dòng chỉ con số (user 17/11 "hạn chế văn viết"); ô bên phải = tồn cuối thực tế (đếm)
const MOBILE_COLS: NumCol[] = [
  { label: 'Đầu', title: 'Tồn đầu thực tế' }, { label: 'Nhập' }, { label: 'Dùng', title: 'Tổng sử dụng trong ca' },
  { label: 'Sổ còn', title: 'Tồn cuối sổ sách' }, { label: 'Lệch', title: 'Tồn cuối thực tế − sổ sách · ✓ = khớp' },
]

// tab cấp trang — key khớp PAGE_TABS['/wms/production/usage-report'] (config/mobileSurface.ts)
const TABS = [{ key: 'dash', label: 'Tổng quan' }, { key: 'cycle', label: 'Theo chu kỳ' }, { key: 'raw', label: 'Dữ liệu thô' }, { key: 'shift', label: 'Đếm tồn theo ca' }, { key: 'variance', label: 'Chênh lệch tồn' }] as const
// 27/12 (user chốt "khóa, giữ phần cần để làm"): ba tab đầu nói thực cấp theo từng mẻ = công thức ⇒ cần quyền Xem công thức; máy chủ cũng chặn
const OPEN_TABS = TABS.filter(t => t.key === 'shift' || t.key === 'variance')

export default function ProductionUsageReport() {
  const f = useWmsFilterStore(s => s.productionReport)
  const setF = useWmsFilterStore(s => s.setProductionReport)
  const formula = canSeeFormula(useAuthStore(s => s.user)?.module_permissions as ModulePermissions | null)
  const [sp, setSp] = useSearchParams()
  // lối từ sơ đồ bồn: ?wh=&cycle= ⇒ mở đúng kho + chu kỳ (rồi gỡ khỏi địa chỉ để tải lại trang không ghim lại)
  useEffect(() => {
    const wh = sp.get('wh'), cycle = sp.get('cycle')
    if (!wh && !cycle) return
    setF({ rtab: 'cycle', ...(wh ? { warehouseId: wh } : {}), cycle: cycle ?? '', cyclePeriod: sp.get('period') ?? '' })
    setSp({}, { replace: true })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const tabs = useMobileTabs('/wms/production/usage-report', formula ? TABS : OPEN_TABS, f.rtab, k => setF({ rtab: k }))
  // tab nhớ từ trước mà nay không được xem ⇒ vẽ ngay tab đầu còn được (không gọi API sẽ bị từ chối)
  const rtab = tabs.some(t => t.key === f.rtab) ? f.rtab : tabs[0].key
  const tabBar = (
    // điện thoại: chip rời tự xuống hàng (22/11 — thêm tab Tổng quan thì 4 tab không vừa 390 px); máy tính: dải liền như cũ
    <div className="flex flex-wrap gap-1 w-full text-xs font-medium sm:w-auto sm:flex-nowrap sm:gap-0 sm:rounded-lg sm:border sm:border-slate-200 sm:overflow-hidden sm:shrink-0" role="tablist" aria-label="Báo cáo NVL">
      {tabs.map((t, i) => (
        <button key={t.key} type="button" role="tab" aria-selected={rtab === t.key} onClick={() => setF({ rtab: t.key })} data-tab={t.key}
          className={`h-9 sm:h-7 px-3 whitespace-nowrap rounded-md border border-slate-200 sm:rounded-none sm:border-0 transition-colors ${i > 0 ? 'sm:border-l sm:border-slate-200 ' : ''}${rtab === t.key ? 'bg-primary text-white border-primary' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>{t.label}</button>
      ))}
    </div>
  )
  return rtab === 'variance' ? <StockVariance tabBar={tabBar} /> : rtab === 'shift' ? <ShiftReportView tabBar={tabBar} /> : rtab === 'raw' ? <ConsumptionRaw tabBar={tabBar} /> : rtab === 'cycle' ? <CycleReport tabBar={tabBar} /> : <MesDashboard tabBar={tabBar} />
}

function ShiftReportView({ tabBar }: { tabBar: ReactNode }) {
  const navigate = useNavigate()
  const perms = useAuthStore(s => s.user)?.module_permissions as ModulePermissions | null ?? null
  const canWrite = can(perms, 'production', 'shift_report')
  const canExport = can(perms, 'production', 'export')
  // 25/11 (NVL đã mất, user chốt): "Điều chỉnh tồn theo số đếm" — quyền Điều chỉnh tồn của Tồn kho (cùng sức nặng: sửa số tồn)
  const canAdjust = can(perms, 'inventory', 'adjust')
  const [adjOpen, setAdjOpen] = useState(false)
  const { data: { kitchens } } = useProductionWarehouses()
  // 25/11 (F4 rà soát MES): CÙNG kho với 3 tab còn lại của trang (bộ lọc productionReport — đổi Kho toàn cục cũng theo), không giữ state riêng
  const fr = useWmsFilterStore(s => s.productionReport)
  const setFr = useWmsFilterStore(s => s.setProductionReport)
  const wh = kitchens.some(k => k.id === fr.warehouseId) ? fr.warehouseId : defaultKitchen(kitchens, fr.warehouseId || useGlobalScopeStore.getState().warehouseId)
  const listQ = useShiftReports(wh || undefined)
  const reports = listQ.data ?? []
  const [pick, setPick] = useState('')
  const reportId = reports.some(r => r.id === pick) ? pick : (reports.find(r => r.status === 'OPEN') ?? reports[0])?.id ?? ''
  const q = useShiftReport(reportId || undefined)
  // chỉ dùng số của ĐÚNG báo cáo đang chọn — đổi kho / đổi ca mà còn hiện bảng cũ thì nút Chốt ca bấm vào báo cáo của kho khác
  const data = q.data && q.data.report.id === reportId ? q.data : undefined
  const rep = data?.report
  const isOpen = rep?.status === 'OPEN'
  const editable = isOpen && canWrite
  const batches = data?.batches ?? []
  const rows = data?.rows ?? []
  const openMut = useOpenShift()
  const saveMut = useSaveShift()
  const [ask, confirmNode] = useConfirmDialog()
  const [err, setErr] = useState('')
  const [openForm, setOpenForm] = useState(false)

  // BẢN NHÁP số đếm — material_id → chuỗi đang gõ
  // Tải lại (realtime, người khác lưu) chỉ ghi đè ô mà SỐ TRÊN SERVER vừa đổi — ô đang gõ dở của mình giữ nguyên.
  const [draft, setDraft] = useState<Record<string, string>>({})
  const serverRef = useRef<{ id: string; vals: Record<string, string> }>({ id: '', vals: {} })
  const stamp = rep ? `${rep.id}|${rows.map(r => `${r.material_id}:${r.actual ?? ''}`).join(',')}` : ''
  useEffect(() => {
    const vals = Object.fromEntries(rows.map(r => [r.material_id, vnNumberInput(r.actual)]))
    const prev = serverRef.current
    if (!rep || prev.id !== rep.id) { setDraft(vals); setErr('') }
    else setDraft(d => { const next = { ...d }; for (const [k, v] of Object.entries(vals)) if (!(k in d) || prev.vals[k] !== v) next[k] = v; return next })
    serverRef.current = { id: rep?.id ?? '', vals }
  }, [stamp]) // eslint-disable-line react-hooks/exhaustive-deps
  const parsed = (id: string): number | null | undefined => {   // undefined = gõ sai
    const t = (draft[id] ?? '').trim()
    if (!t) return null
    const n = parseVnNumber(t)
    return n == null || n < 0 ? undefined : r3(n)
  }
  const actualOf = (r: ShiftRow) => (editable ? parsed(r.material_id) : r.actual)
  const diffOf = (r: ShiftRow) => { const a = actualOf(r); return a == null ? null : r3(Number(a) - Number(r.book)) }
  const changed = rows.filter(r => { const p = parsed(r.material_id); return p !== undefined && (p ?? null) !== (r.actual == null ? null : Number(r.actual)) })
  const invalid = rows.some(r => parsed(r.material_id) === undefined)
  const counted = rows.filter(r => actualOf(r) != null).length
  const off = rows.filter(r => { const d = diffOf(r); return d != null && d !== 0 }).length

  async function save(close: boolean) {
    if (!rep) return
    let note: string | null | undefined
    if (close) {
      const missing = rows.length - counted
      const ans = await ask({
        title: `Chốt ${rep.shift} ngày ${formatDate(rep.report_date)} — ${kitchens.find(k => k.id === rep.warehouse_id)?.name ?? 'kho chế biến'}?`,
        body: `${missing > 0 ? `Còn ${missing} nguyên liệu CHƯA nhập tồn cuối thực tế — vẫn chốt được, các dòng đó để trống. ` : ''}Chốt xong báo cáo không sửa được nữa; ca sau lấy số đếm này làm tồn đầu.`,
        input: { label: 'Ghi chú giao ca (tùy chọn)', placeholder: 'VD: nguyên liệu đã cấp cho mẻ nào, còn chờ gì…' },
      })
      if (ans === null) return
      note = ans || null
    }
    setErr('')
    try {
      await saveMut.mutateAsync({ id: rep.id, items: (close ? rows : changed).map(r => ({ material_id: r.material_id, qty_actual: parsed(r.material_id) ?? null })), ...(close ? { note, close: true } : {}) })
    } catch (e) { setErr(apiMsg(e)) }
  }

  // 25/11 (user chốt): hủy cấp lần cấp của ca đã chốt ⇒ cột "Hoàn từ ca trước" — chỉ hiện khi ca có hoàn (giữ đúng mẫu giấy lúc không có)
  const hasRet = rows.some(r => Number(r.returned ?? 0) > 0)
  // 25/11 (NVL đã mất): cột "Điều chỉnh" chỉ hiện khi ca có điều chỉnh tồn (tay / kiểm kê / xóa hàng chặn); tồn sổ GỒM phần đang chặn
  const hasAdj = rows.some(r => Number(r.adjusted ?? 0) !== 0)
  const hasBlk = rows.some(r => Number(r.blocked ?? 0) > 0)
  const shortage = rows.some(r => { const d = diffOf(r); return d != null && d < 0 })
  function exportExcel() {
    if (!rep) return
    const whName = kitchens.find(k => k.id === rep.warehouse_id)?.name ?? ''
    const head = ['Nguyên liệu', 'Tên', 'Đơn vị', 'Tồn đầu thực tế', 'Nhập']
    const aoa: unknown[][] = [
      ['BÁO CÁO SỬ DỤNG NGUYÊN VẬT LIỆU'],
      [`Kho chế biến: ${whName}`, '', '', `Ngày: ${formatDate(rep.report_date)}`, `Ca: ${rep.shift}`, `Từ ${formatDateTime(rep.from_at)}${rep.to_at ? ` đến ${formatDateTime(rep.to_at)}` : ' — CHƯA CHỐT'}`],
      [...head, ...batches.map(b => `BTP: ${b.material_code}`), 'Tổng SDụng thực tế', ...(hasRet ? ['Hoàn từ ca trước'] : []), ...(hasAdj ? ['Điều chỉnh tồn'] : []), 'Tồn cuối thực tế', 'Tồn cuối sổ sách', ...(hasBlk ? ['Trong đó đang chặn'] : []), 'Chênh lệch NL dư'],
      ['', '', '', '', '', ...batches.map(b => `Chu kỳ: ${b.cycle ?? ''}`), '', ...(hasRet ? [''] : []), ...(hasAdj ? [''] : []), '', '', ...(hasBlk ? [''] : []), ''],
      ['', '', '', '', '', ...batches.map(b => `Mẻ: ${b.batch_code}`), '', ...(hasRet ? [''] : []), ...(hasAdj ? [''] : []), '', '', ...(hasBlk ? [''] : []), ''],
      ...rows.map(r => {
        const d = diffOf(r)
        return [r.material_code, r.material_name ?? '', unitCode(r.base_unit), Number(r.opening), Number(r.received),
          ...batches.map(b => (r.by_batch[b.id] != null ? Number(r.by_batch[b.id]) : '')), Number(r.used), ...(hasRet ? [Number(r.returned ?? 0) || ''] : []), ...(hasAdj ? [Number(r.adjusted ?? 0) || ''] : []), actualOf(r) ?? '', Number(r.book), ...(hasBlk ? [Number(r.blocked ?? 0) || ''] : []), d ?? '']
      }),
      [],
      [`Giao ca: ${rep.note ?? ''}`],
      [`Người mở: ${rep.opened_by_name ?? ''}`, '', '', `Người chốt: ${rep.closed_by_name ?? ''}`],
      ...(rep.stock_adjusted_at ? [[`Điều chỉnh tồn theo số đếm: ${rep.stock_adjusted_by_name ?? ''} · ${formatDateTime(rep.stock_adjusted_at)}`]] : []),
    ]
    const ws = XLSX.utils.aoa_to_sheet(sanitizeAoa(aoa))
    ws['!cols'] = [{ wch: 16 }, { wch: 28 }, { wch: 9 }, { wch: 14 }, { wch: 10 }, ...batches.map(() => ({ wch: 18 })), { wch: 16 }, ...(hasRet ? [{ wch: 16 }] : []), ...(hasAdj ? [{ wch: 14 }] : []), { wch: 16 }, { wch: 16 }, ...(hasBlk ? [{ wch: 16 }] : []), { wch: 16 }]
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'BCSD NVL')
    void saveWorkbook(wb, `bao_cao_su_dung_nvl_${rep.report_date}_${rep.shift.replace(/\s+/g, '')}.xlsx`)
  }

  const cols: RtColDef[] = useMemo(() => [
    { id: 'mat', label: 'Nguyên liệu', w: 210 }, { id: 'unit', label: 'ĐVT', w: 56 },
    { id: 'open', label: 'Tồn đầu thực tế', w: 110, align: 'right' }, { id: 'in', label: 'Nhập', w: 90, align: 'right' },
    ...batches.map(b => ({ id: `b_${b.id}`, label: `${b.material_code}${b.cycle ? ` · CK ${b.cycle}` : ''} · ${b.batch_code}`, w: 150, align: 'right' as const })),
    { id: 'used', label: 'Tổng sử dụng', w: 110, align: 'right' },
    ...(hasRet ? [{ id: 'ret', label: 'Hoàn từ ca trước', w: 120, align: 'right' as const }] : []),
    ...(hasAdj ? [{ id: 'adj', label: 'Điều chỉnh', w: 100, align: 'right' as const }] : []),
    { id: 'actual', label: 'Tồn cuối thực tế', w: 130, align: 'right' },
    { id: 'book', label: 'Tồn cuối sổ sách', w: 120, align: 'right' }, { id: 'diff', label: 'Chênh lệch', w: 110, align: 'right' },
  ], [batches, hasRet, hasAdj])

  const hasOpen = reports.some(r => r.status === 'OPEN')
  const actions: ActionItem[] = []
  if (editable) {
    actions.push({ key: 'close', icon: CheckCheck, label: 'Chốt ca', tip: 'Chốt ca: chụp mọi con số, ca sau lấy số đếm này làm tồn đầu', primary: true, variant: 'default', onClick: () => void save(true), disabled: invalid || saveMut.isPending })
    actions.push({ key: 'draft', icon: Save, label: 'Lưu số đếm', tip: 'Lưu các ô tồn cuối thực tế vừa nhập (chưa chốt ca)', primary: true, onClick: () => void save(false), disabled: !changed.length || invalid || saveMut.isPending })
  }
  if (canWrite && !hasOpen && !!wh) actions.push({ key: 'open', icon: Plus, label: 'Mở ca', tip: 'Mở báo cáo cho ca mới — tính từ lúc chốt ca trước', primary: true, variant: 'default', onClick: () => setOpenForm(true) })
  // ca đã chốt MỚI NHẤT, chưa điều chỉnh, có mã đếm thiếu ⇒ xóa các lô đang chặn của mã đó (xem trước rồi xác nhận)
  if (canAdjust && rep && !isOpen && rep.latest_closed && !rep.stock_adjusted_at && shortage)
    actions.push({ key: 'adjust', icon: Scale, label: 'Điều chỉnh tồn theo số đếm', primary: true, onClick: () => setAdjOpen(true),
      tip: 'Mã đếm thiếu: xóa khỏi tồn các lô đang chặn (NVL hoàn về khi hủy cấp nhưng không tái dùng được) — đúng lô đã chặn, có xem trước' })
  if (canExport && rep) actions.push({ key: 'xlsx', icon: FileDown, label: 'Xuất Excel', tip: 'Xuất báo cáo ca theo mẫu NB-QA-BM-CB.01', onClick: exportExcel, mobileHidden: true })

  const diffCell = (r: ShiftRow) => {
    const d = diffOf(r)
    if (d == null) return dash
    const wo = Number(r.written_off ?? 0)
    const woNote = wo > 0 ? <span className="block text-[10px] font-normal text-slate-500" title="Đã xóa hàng chặn theo số đếm của ca này">đã xóa {qtyNum(wo, r)} chặn</span> : null
    if (d === 0) return <><Check className="inline h-3.5 w-3.5 text-green-600" aria-label="Khớp" />{woNote}</>
    return <span className={d < 0 ? 'text-red-600' : 'text-amber-700'}>{d > 0 ? '+' : '−'}{qtyNum(Math.abs(d), r)}{woNote}</span>
  }
  // tồn sổ GỒM phần đang chặn (NVL hoàn về khi hủy cấp nhưng không tái dùng được — "tồn về làm tồn ảo trước")
  const bookCell = (r: ShiftRow) => (
    <>{qtyNum(Number(r.book), r)}{Number(r.blocked ?? 0) > 0 && <span className="block text-[10px] font-normal text-amber-700" title="Trong tồn sổ có phần đang chặn — không cấp / xuất được, chờ điều chỉnh">gồm {qtyNum(Number(r.blocked), r)} chặn</span>}</>
  )
  const input = (r: ShiftRow, cls: string) => (
    <Input value={draft[r.material_id] ?? ''} onChange={e => setDraft(s => ({ ...s, [r.material_id]: e.target.value }))} inputMode="decimal" placeholder="đếm"
      aria-label={`Tồn cuối thực tế ${r.material_code}`} className={`${cls} text-right tabular-nums ${parsed(r.material_id) === undefined ? 'border-red-400' : ''}`} />
  )

  return (
    <div className="flex flex-col h-full sm:p-3">
      <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        <div className="border-b bg-white px-3 py-1.5 space-y-1 sm:py-2 shrink-0 sm:rounded-t-xl">
          <div className="flex items-center gap-1.5 flex-wrap xl:flex-nowrap">
            {tabBar}
            {kitchens.length === 1 && <span className="hidden sm:inline text-xs text-slate-500 shrink-0">{kitchens[0].name}</span>}
            {kitchens.length > 1 && (
              <div className="w-40 sm:w-48 min-w-0 shrink">
                <SingleSelect value={wh} onChange={v => { setFr({ warehouseId: v }); setPick('') }} triggerClassName="h-9 sm:h-7" placeholder="Kho chế biến" options={kitchens.map(k => ({ value: k.id, label: k.name }))} />
              </div>
            )}
            <div className="flex-1 min-w-[150px] max-w-xs">
              <SingleSelect value={reportId} onChange={setPick} triggerClassName="h-9 sm:h-7" placeholder={listQ.isLoading ? 'Đang tải…' : listQ.isError ? 'Không tải được' : 'Chưa có báo cáo ca nào'} searchable={false}
                options={reports.map(r => ({ value: r.id, label: `${formatDate(r.report_date)} · ${r.shift}`, sub: r.status === 'OPEN' ? 'đang mở' : `đã chốt${r.closed_by_name ? ` · ${r.closed_by_name}` : ''}` }))} />
            </div>
            <ActionCluster mobileInline className="sm:ml-auto" items={actions} />
          </div>
          {rep && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-600">
              <StatusBadge tone={isOpen ? 'amber' : 'green'}>{isOpen ? 'Ca đang mở' : 'Đã chốt'}</StatusBadge>
              <span>Từ <b className="tabular-nums">{formatDateTime(rep.from_at)}</b>{rep.to_at ? <> đến <b className="tabular-nums">{formatDateTime(rep.to_at)}</b></> : ' đến bây giờ'}</span>
              {rep.closed_by_name && <span>Chốt: {rep.closed_by_name}</span>}
              {rep.note && <span className="text-slate-500 truncate max-w-full" title={rep.note}>Giao ca: {rep.note}</span>}
              {rep.stock_adjusted_at && <span className="text-slate-600" data-testid="shift-adjusted">Đã điều chỉnh tồn theo số đếm: {rep.stock_adjusted_by_name ?? ''} · {formatDateTime(rep.stock_adjusted_at)}</span>}
            </div>
          )}
          {err && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-1.5 text-xs text-red-700">{err}</div>}
          {listQ.isError && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-1.5 text-xs text-red-700">Không tải được danh sách ca: {apiMsg(listQ.error)}</div>}
          {q.isError && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-1.5 text-xs text-red-700">{apiMsg(q.error)}</div>}
        </div>
        <SummaryBand tiles={[
          { label: 'Nguyên liệu', value: rows.length.toLocaleString('vi-VN') },
          ...(data?.by_batch_hidden ? [] : [{ label: 'Mẻ trong ca', value: batches.length.toLocaleString('vi-VN'), tip: 'Số mẻ có nhận nguyên liệu trong khoảng thời gian của ca' }]),
          { label: 'Đã đếm', value: `${counted}/${rows.length}`, accent: isOpen && counted < rows.length, tip: 'Số nguyên liệu đã nhập tồn cuối thực tế' },
          { label: 'Lệch sổ', value: off.toLocaleString('vi-VN'), danger: off > 0, tip: 'Số nguyên liệu có tồn cuối thực tế khác tồn cuối sổ sách. Báo cáo không tự sửa tồn. Phần NVL đã chặn khi hủy cấp: người có quyền Điều chỉnh tồn bấm "Điều chỉnh tồn theo số đếm" ở ca đã chốt mới nhất; phần lệch khác điều chỉnh từng lô ở Tồn kho.' },
        ]} />
        <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
          {!kitchens.length && <p className="p-3 text-xs text-amber-700">Chưa có kho chế biến trong phạm vi — khai kho phụ nội bộ ở Cài đặt WMS → Kho.</p>}
          {!!kitchens.length && !listQ.isLoading && !listQ.isError && !reports.length && (
            <p className="p-3 text-xs text-slate-500">Kho này chưa có báo cáo ca nào.{canWrite ? ' Bấm "Mở ca" để bắt đầu — từ đó mọi lần cấp nguyên liệu cho mẻ tự vào báo cáo.' : ''}</p>
          )}
          {/* ĐIỆN THOẠI: bảng thu nhỏ — nhãn cột một lần, mỗi dòng mã · tên · ĐVT rồi chỉ con số + ô nhập số đếm */}
          {rep && (
            <div className="sm:hidden">
              {!rows.length && <p className="px-3 py-3 text-xs text-slate-400">{q.isLoading ? 'Đang tải…' : 'Ca này chưa có nguyên liệu nào (kho chế biến trống, chưa cấp gì).'}</p>}
              {rows.length > 0 && <MobileNumHead cols={MOBILE_COLS} asideClass="w-20" asideLabel="Thực tế" />}
              <div className="divide-y divide-slate-100">
                {rows.map(r => (
                  <MobileNumRow key={r.material_id} asideClass="w-20"
                    head={<>
                      <span className="font-mono font-semibold shrink-0">{r.material_code}</span>
                      <span className="truncate text-slate-600">{r.material_name ?? ''}</span>
                      <span className="ml-auto shrink-0 font-mono text-[10px] text-slate-400">{matUnitCode(r)}</span>
                    </>}
                    cells={[
                      <span className="font-normal" title={r.opening_src === 'BOOK' ? 'Chưa có số đếm của ca trước — lấy theo sổ lúc mở ca' : undefined}>{qtyNum(Number(r.opening), r)}</span>,
                      Number(r.received) > 0 ? <span className="font-normal">{qtyNum(Number(r.received), r)}</span> : dash,
                      Number(r.used) > 0 || Number(r.returned ?? 0) > 0
                        ? <span>{Number(r.used) > 0 ? qtyNum(Number(r.used), r) : '0'}{Number(r.returned ?? 0) > 0 && <span className="block text-[10px] font-normal text-amber-700" title="Hoàn từ ca trước">+{qtyNum(Number(r.returned), r)} hoàn</span>}</span>
                        : dash,
                      <span className="font-normal">{bookCell(r)}</span>,
                      diffCell(r),
                    ]}
                    aside={editable ? input(r, 'h-10 w-20 text-sm') : <span className="text-xs font-semibold tabular-nums">{r.actual != null ? qtyNum(Number(r.actual), r) : dash}</span>} />
                ))}
              </div>
            </div>
          )}
          {rep && (
            <div className="hidden sm:block">
              <ResizableTable storageKey={`production_usage_cols_v2_${batches.length}${hasRet ? "_r" : ""}${hasAdj ? "_a" : ""}`} cols={cols}>
                <TableBody>
                  {!rows.length && <TableEmptyRow colSpan={cols.length}>{q.isLoading ? 'Đang tải…' : 'Ca này chưa có nguyên liệu nào (kho chế biến trống, chưa cấp gì).'}</TableEmptyRow>}
                  {rows.map(r => (
                    <TableRow key={r.material_id}>
                      <TableCell className={`${TD} sticky left-0 z-10 bg-white truncate`} title={r.material_name ?? ''}><span className="font-mono font-semibold">{r.material_code}</span> {r.material_name ?? ''}</TableCell>
                      <TableCell className={`${TD} font-mono text-slate-500`}>{matUnitCode(r)}</TableCell>
                      <TableCell className={NUM} title={r.opening_src === 'BOOK' ? 'Chưa có số đếm của ca trước — lấy theo sổ lúc mở ca' : 'Số đếm lúc chốt ca trước'}>
                        {qtyNum(Number(r.opening), r)}{r.opening_src === 'BOOK' && <span className="ml-1 font-normal text-slate-400">(sổ)</span>}
                      </TableCell>
                      <TableCell className={NUM}>{Number(r.received) > 0 ? qtyNum(Number(r.received), r) : dash}</TableCell>
                      {batches.map(b => (
                        <TableCell key={b.id} className={`${NUM} cursor-pointer hover:bg-sky-50`} title={`Mở mẻ ${b.batch_code}`} onClick={() => navigate(`/wms/production/${b.id}`)}>
                          {r.by_batch[b.id] != null ? qtyNum(Number(r.by_batch[b.id]), r) : dash}
                        </TableCell>
                      ))}
                      <TableCell className={NUM}>{Number(r.used) > 0 ? qtyNum(Number(r.used), r) : dash}</TableCell>
                      {hasRet && <TableCell className={NUM} title="Lần cấp của ca trước bị hủy trong ca này — hàng về lại tồn">{Number(r.returned ?? 0) > 0 ? qtyNum(Number(r.returned), r) : dash}</TableCell>}
                      {hasAdj && <TableCell className={NUM} title="Điều chỉnh tồn trong ca: tay / kiểm kê / nạp Excel / xóa hàng chặn">{Number(r.adjusted ?? 0) !== 0 ? <span className={Number(r.adjusted) < 0 ? 'text-red-600' : 'text-amber-700'}>{Number(r.adjusted) > 0 ? '+' : '−'}{qtyNum(Math.abs(Number(r.adjusted)), r)}</span> : dash}</TableCell>}
                      <TableCell className={`${NUM} !py-0.5`}>{editable ? input(r, 'h-7 w-full text-[11px]') : r.actual != null ? qtyNum(Number(r.actual), r) : dash}</TableCell>
                      <TableCell className={NUM}>{bookCell(r)}</TableCell>
                      <TableCell className={NUM}>{diffCell(r)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </ResizableTable>
            </div>
          )}
        </div>
      </div>
      {rep && <ShiftAdjustSheet open={adjOpen} onClose={() => setAdjOpen(false)} reportId={rep.id}
        title={`${rep.shift} ngày ${formatDate(rep.report_date)} — ${kitchens.find(k => k.id === rep.warehouse_id)?.name ?? 'kho chế biến'}`} />}
      <OpenShiftSheet open={openForm} onClose={() => setOpenForm(false)} busy={openMut.isPending}
        onOpen={async (date, shift) => { const r = await openMut.mutateAsync({ warehouse_id: wh, report_date: date, shift }); setPick(r.id) }} />
      {confirmNode}
    </div>
  )
}

function OpenShiftSheet({ open, onClose, onOpen, busy }: { open: boolean; onClose: () => void; busy: boolean; onOpen: (date: string, shift: string) => Promise<void> }) {
  const [date, setDate] = useState(todayVN())
  const shifts = useShiftNames()
  const [shift, setShift] = useState('')
  const [err, setErr] = useState('')
  // ca theo giờ hiện tại (Cài đặt WMS → Ca nhập → Giờ bắt đầu); chưa khai giờ thì để trống cho người mở tự chọn — không đoán Ca 1.
  // Ca đêm mở sau 0 giờ vẫn thuộc NGÀY BẮT ĐẦU ca (hôm qua), nếu không tối đó mở Ca 3 sẽ trùng phiếu.
  const nowShift = useShiftNow()
  useEffect(() => {
    if (!open) return
    const n = nowShift()
    setShift(n?.name ?? ''); setErr('')
    setDate(n?.dayOffset ? new Date(Date.now() - 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }) : todayVN())
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const shiftVal = shifts.includes(shift) ? shift : ''
  async function go() {
    setErr('')
    try { await onOpen(date, shiftVal); onClose() } catch (e) { setErr(apiMsg(e)) }
  }
  return (
    <FormSheet open={open} onClose={onClose} title="Mở báo cáo ca"
      description="Báo cáo tính từ lúc chốt ca trước tới lúc chốt ca này. Tồn đầu lấy theo số đếm của ca trước."
      footer={<>
        <Button variant="outline" size="sm" className="h-8" onClick={onClose}>Hủy</Button>
        <Button size="sm" className="h-8" disabled={busy || !date || !shiftVal} onClick={() => void go()}>{busy ? 'Đang mở…' : 'Mở ca'}</Button>
      </>}>
      <div className="space-y-3">
        {err && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{err}</div>}
        <div>
          <Label className="text-xs">Ngày <span className="text-red-500">*</span></Label>
          <Input type="date" value={date} onChange={e => setDate(e.target.value)} className="h-9 sm:h-8 text-xs mt-0.5" />
        </div>
        <div>
          <Label className="text-xs">Ca <span className="text-red-500">*</span></Label>
          <SingleSelect value={shiftVal} onChange={setShift} searchable={false} placeholder="Chọn ca" options={shifts.map(s => ({ value: s, label: s }))} />
        </div>
      </div>
    </FormSheet>
  )
}
