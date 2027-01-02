// CHI TIẾT MẺ CHẾ BIẾN (MES giai đoạn 1, 14/11/2026). Header: mã lô + TÌNH TRẠNG theo bước (18/11 — hàm DB mes_batch_stage) + nút.
// 17/11 — LUỒNG CỦA MẺ: dải bước dưới header; kho bật "chặn theo từng bước" thì NÚT CHÍNH là đúng bước đang tới (bước trước xong mới tới bước sau).
// Khối NGUYÊN LIỆU ĐÃ RÚT (sổ tiêu hao: tem · NSX · lượng · cách ghi · hủy dòng hoàn tồn) · khối RA BỒN (lô của mẻ trong từng bồn +
// sổ nạp / rút). Số lượng NVL in CON SỐ TRẦN + cột ĐVT bằng mã danh mục (utils/unitCode — user 17/11 "hạn chế văn viết"), số bồn in theo đơn vị bồn.
// 27/11 — MẺ KHÔNG ĐỊNH MỨC (b.no_norm): QA lập (không hai bước duyệt) · bảng NVL chỉ "Đã cấp" + tồn (không Cần / Thiếu) · "Sửa danh sách
// NVL" (chỉ mã) · đủ / thiếu đối chiếu tay với phiếu chế biến giấy. Server chặn mã ngoài danh sách và nạp bồn khi còn mã chưa cấp.
import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { periodDiffers, periodLabel } from '@/utils/prodPeriod'
import { useNavigate, useParams } from 'react-router-dom'
import type { AxiosError } from 'axios'
import { ArrowLeft, Plus, Pencil, XCircle, ShieldCheck, Container, Undo2, Copy, AlertTriangle, ListChecks, Check, Printer, Play, FileText, FileCheck, ArrowDownToLine, RotateCcw, Search, ChevronDown, ChevronRight, Bookmark, Maximize2, Unlink, Link2, Lock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { MesStockDialog } from '@/components/wms/production/MesStockGroups'
import { ConsumedTems, consumedNoun } from '@/components/wms/production/ConsumedTems'
import { PinnedTabsBar, PinnedTab } from '@/components/shared/PinnedTabs'
import { useActiveBatchesStore, batchTabDot } from '@/stores/activeBatchesStore'
import { usePctBands } from '@/api/hooks'
import type { ConsumptionRow } from '@/api/productionHooks'
import { ReverseLineSheet, CancelBatchSheet } from '@/components/wms/production/BlockSheets'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { ResizableTable, type RtColDef } from '@/components/shared/ResizableTable'
import { TableEmptyRow } from '@/components/shared/TableEmptyRow'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { Fact } from '@/components/shared/FactGrid'
import { FormSheet } from '@/components/shared/FormSheet'
import { Label } from '@/components/ui/label'
import { StageTanksSheet } from '@/components/wms/production/StageTanksSheet'
import { useTankOps } from '@/components/wms/production/TankOps'
import { BatchBackSheet, type LiquidRow, type BackItem } from '@/components/wms/production/BatchLiquid'
import { InfoTip } from '@/components/shared/InfoTip'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { CollapseSection } from '@/components/shared/CollapseSection'
import { useConfirmDialog } from '@/components/shared/ConfirmDialog'
import { BatchFormSheet } from '@/components/wms/production/BatchFormSheet'
import { ConsumeSheet } from '@/components/wms/production/ConsumeSheet'
import { RequirementSheet } from '@/components/wms/production/RequirementSheet'
import { ProcessLogSheet } from '@/components/wms/production/ProcessLogSheet'
import { formProgress, formsOfBatch } from '@/config/processForms'
import { NoProcessFormNotice } from '@/components/wms/production/NoProcessFormNotice'
import { FlowStrip, BatchLabelSheet, PourSheet, type FlowStep } from '@/components/wms/production/BatchFlow'
import { ScanIcon } from '@/components/shared/ScanIcon'
import { BatchFillSheet, nfQty } from '@/components/wms/production/TankSheets'
import { useSetDichRequired, useLinkDichParent, useDichParents, useProductionTanks, useMaterialRatios, useSetRequirements, NO_RATIOS } from '@/api/productionHooks'
import { TakeBtn, AddBtn, OffQty, RatioChanges, BY_RATIO, MISSING_TEXT, missingNotes } from '@/components/wms/production/RatioNotes'
import { savedRatio, takePlan } from '@/utils/mesRatio'
import { actionsOfStep } from '@/utils/mesStepAction'
import { MobileNumHead, MobileNumRow, type NumCol } from '@/components/wms/production/MobileNumGrid'
import { MesQty } from '@/components/wms/production/MesQty'
import { BatchOverviewSheet } from '@/components/wms/production/BatchOverviewSheet'
import { QtyPackHintLine } from '@/components/shared/QtyText'
import { useAuthStore } from '@/stores/authStore'
import { useCanSeePath } from '@/hooks/useCanSeePath'
import { can, type ModulePermissions } from '@/config/permissions'
import { rowText } from '@/lib/rowStatus'
import {
  qaMade, useProductionBatch, useCancelBatch, useApproveBatch, useLogStart, TANK_MOVE_VI,
  useProcessForms, useSetBatchForms, useExpiryDecide, useUnfillBatch, type BatchDetail, type ExpiryApproval,
} from '@/api/productionHooks'
import { StageBadge, BATCH_STAGE, BATCH_STEP_LABEL, stageOf, stageText, stageTabMark } from '@/components/wms/production/BatchStage'
import { qtyNum, qtyCode, matUnitCode, unitCode } from '@/utils/unitCode'
import { formatDate, formatDateTime } from '@/utils/formatters'
import { reqLineState, devLabel, type ReqLineResult } from '@/utils/reqTolerance'
import { rotationReasonLabel } from '@/utils/rotation'
import { batchPlannedLiters, fillOverPlan } from '@/utils/mesLiters'

const TD = 'px-2 py-1 text-[10px] whitespace-nowrap'
const NUM = `${TD} text-right font-semibold tabular-nums`
const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Lỗi không xác định'
// BÀN LÀM VIỆC: mỗi nguyên liệu của mẻ một dòng — cần · đã cấp · còn thiếu · tồn ở kho chế biến · cách cấp.
// Ô số in CON SỐ TRẦN, ĐVT in một lần ở cột ĐVT bằng mã của danh mục (user 17/11: "hạn chế văn viết, dùng đơn vị tính của app").
const BOARD_COLS: RtColDef[] = [
  { id: 'mat', label: 'Nguyên liệu', w: 220 }, { id: 'unit', label: 'ĐVT', w: 56 }, { id: 'req', label: 'Cần', w: 110, align: 'right' },
  { id: 'done', label: 'Đã cấp', w: 100, align: 'right' }, { id: 'need', label: 'Thiếu', w: 100, align: 'right' },
  { id: 'stock', label: 'Tồn kho', w: 100, align: 'right' }, { id: 'how', label: 'Cách cấp', w: 100 }, { id: 'st', label: 'Tình trạng', w: 100 },
  { id: 'act', label: '', w: 76, stickyRight: true },
]
// 28/12 mẻ "QA nhập số" có cặp tỷ lệ: thêm cột số theo tỷ lệ + nút "Số tỷ lệ" cạnh "Cần" (điện thoại: nút ở dòng mã, chỉ khi lệch)
const RATIO_W: Record<string, number> = { mat: 180, req: 100, done: 94, need: 94, stock: 96, how: 92 }   // bớt chỗ cho cột thêm: màn 1280 không phải cuộn ngang
const RATIO_BOARD_COLS: RtColDef[] = BOARD_COLS.map(c => ({ ...c, w: RATIO_W[c.id] ?? c.w })).flatMap(c => (c.id === 'req' ? [c, { id: 'ratio', label: 'Theo tỷ lệ', w: 124, align: 'right' as const }] : [c]))
// điện thoại: cùng bốn cột số, nhãn in một lần ở đầu danh sách
// cột "Cần" rộng hơn: số + "gốc …" CÙNG HÀNG (user 18/11: "các số cùng 1 hàng — gốc không cho xuống hàng")
const MOBILE_BOARD_TPL = 'minmax(0, 1.6fr) repeat(3, minmax(0, 1fr))'
const MOBILE_BOARD_COLS: NumCol[] = [
  { label: 'Cần' }, { label: 'Đã cấp' }, { label: 'Thiếu', title: 'Còn thiếu · ✓ = đủ · +x% = cấp vượt mức lệch cho phép' }, { label: 'Tồn kho', title: 'Tồn ở kho chế biến' },
]
// mẻ KHÔNG định mức (27/11): không có "Cần" / "Thiếu" — chỉ số đã cấp + tồn
const NN_BOARD_COLS: RtColDef[] = BOARD_COLS.filter(c => c.id !== 'req' && c.id !== 'need')
const NN_MOBILE_TPL = 'minmax(0, 1.6fr) repeat(2, minmax(0, 1fr))'
const NN_MOBILE_COLS: NumCol[] = [{ label: 'Đã cấp' }, { label: 'Tồn kho', title: 'Tồn ở kho chế biến' }]
const RM_COLS: RtColDef[] = [
  { id: 'mat', label: 'Nguyên liệu', w: 170 }, { id: 'qty', label: 'Lượng rút', w: 100, align: 'right' }, { id: 'unit', label: 'ĐVT', w: 56 }, { id: 'pallet', label: 'Tem', w: 210 },
  { id: 'nsx', label: 'NSX', w: 78 }, { id: 'lot', label: 'Mã lô', w: 110 }, { id: 'src', label: 'Cách ghi', w: 86 },
  { id: 'at', label: 'Lúc', w: 120 }, { id: 'by', label: 'Người rút', w: 130 }, { id: 'act', label: '', w: 60, stickyRight: true },
]
const LOT_COLS: RtColDef[] = [
  { id: 'tank', label: 'Bồn', w: 90 }, { id: 'step', label: 'Chặng', w: 130 }, { id: 'in', label: 'Đã vào', w: 100, align: 'right' }, { id: 'rem', label: 'Còn trong bồn', w: 110, align: 'right' },
  { id: 'filled', label: 'Nạp lúc', w: 120 }, { id: 'exp', label: 'Hạn lưu bồn', w: 120 }, { id: 'qa', label: 'QA ở bồn', w: 90 }, { id: 'st', label: 'Trạng thái', w: 90 },
]
const MOVE_COLS: RtColDef[] = [
  { id: 'at', label: 'Lúc', w: 120 }, { id: 'kind', label: 'Việc', w: 110 }, { id: 'tank', label: 'Bồn', w: 80 },
  { id: 'qty', label: 'Lượng', w: 100, align: 'right' }, { id: 'by', label: 'Người', w: 130 }, { id: 'note', label: 'Lý do / cảnh báo', w: 260 },
]

/** Gắn key theo id: "Mở mẻ giống" chuyển từ mẻ này sang mẻ mới trên CÙNG route — không dựng lại thì form Rút NVL không tự mở
 *  và trạng thái (lỗi, dòng đang cấp) của mẻ cũ dính sang mẻ mới. */
export default function ProductionBatchDetailPage() {
  const { id } = useParams<{ id: string }>()
  return <ProductionBatchDetail key={id} />
}

function ProductionBatchDetail() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const perms = useAuthStore(s => s.user)?.module_permissions as ModulePermissions | null ?? null
  // khối thông số trên ĐIỆN THOẠI: một dòng tóm tắt, bấm mới mở đủ (máy tính luôn hiện một hàng)
  const [factsOpen, setFactsOpen] = useState(false)
  const [stageOpen, setStageOpen] = useState(false)
  const [unfillOpen, setUnfillOpen] = useState(false)
  const q = useProductionBatch(id)
  const b = q.data
  const cancelMut = useCancelBatch()
  const approve = useApproveBatch()
  const logStart = useLogStart()
  const setForms = useSetBatchForms()
  const [ask, confirmNode] = useConfirmDialog()
  const canSeeTanks = useCanSeePath()('/wms/production/tanks')
  // mở mẻ xong KHÔNG tự bật form cấp NVL (user 18/11: "mở mẻ xong đừng tự động vào scan") — bước kế theo luồng là duyệt phiếu
  const [consumeOpen, setConsumeOpen] = useState(false)
  const [focusId, setFocusId] = useState<string | null>(null)
  // bàn không nghe sổ tồn của cả app (quá nhiều sự kiện) ⇒ dòng "kho hết" vẫn bấm được: tải lại bàn rồi mở form — form tra tồn sống
  const openConsume = (materialId: string, stale: boolean) => { if (stale) void q.refetch(); setFocusId(materialId); setConsumeOpen(true) }
  const [reqOpen, setReqOpen] = useState(false)
  const setReqs = useSetRequirements()   // nút "Số tỷ lệ" / "Thêm" trên bảng: xác nhận là ghi luôn
  const [offOnly, setOffOnly] = useState(false)   // bảng chỉ hiện mã lệch tỷ lệ (nút đếm ở dòng tiêu đề)
  const [logForm, setLogForm] = useState<string | null>(null)
  const { data: processForms = [], isSuccess: formsLoaded } = useProcessForms()
  const [fillOpen, setFillOpen] = useState(false)
  const [labelOpen, setLabelOpen] = useState(false)
  const [pourOpen, setPourOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [dichOpen, setDichOpen] = useState(false)
  const setDichReq = useSetDichRequired()
  // 30/11: gắn mẻ dịch đang đứng riêng vào một mẻ BTP (hoặc gỡ ra) sau khi đã mở
  const linkParent = useLinkDichParent()
  const [linking, setLinking] = useState(false)
  const parentCands = useDichParents(q.data?.warehouse_id, q.data?.material_id, linking && q.data?.part === 'DICH')
  const [cloneOpen, setCloneOpen] = useState(false)
  // kính lúp cột Tồn kho (như cột Kho của Xuất kho): tồn của một mã trong kho chế biến gom theo %Date
  const [stockMat, setStockMat] = useState<string | null>(null)
  // TOÀN CẢNH MẺ (27/11): thông số cơ bản + mã · đã cấp — đối chiếu phiếu chế biến giấy
  const [overviewOpen, setOverviewOpen] = useState(false)
  // dòng của bàn đang MỞ RỘNG (xem từng tem / lô đã cấp — như "pallet đã quét" của Xuất kho, user 18/11)
  const [openMats, setOpenMats] = useState<Set<string>>(new Set())
  const toggleMat = (m: string) => setOpenMats(prev => { const n = new Set(prev); if (n.has(m)) n.delete(m); else n.add(m); return n })
  const bands = usePctBands()
  // MẺ ĐANG LÀM (🔖 + dải tab "Đang làm:" như Xuất kho — user 18/11: "cho lựa chọn tab để làm nhiều mẻ 1 lúc")
  const { batches: pinnedBatches, pin: pinBatch, unpin: unpinBatch, isPinned: isBatchPinned } = useActiveBatchesStore()
  // mẻ đang đánh dấu: ghi lại mã lô + tình trạng mới nhất (mã lô đổi khi đổi bồn / chu kỳ / số mẻ)
  useEffect(() => {
    if (b && isBatchPinned(b.id)) pinBatch({ id: b.id, code: b.batch_code, stage: b.gate?.stage ?? '' })
  }, [b?.id, b?.batch_code, b?.gate?.stage]) // eslint-disable-line react-hooks/exhaustive-deps
  // mẻ không còn (404) hoặc phiếu đã ẩn với mình (403) ⇒ gỡ khỏi dải
  useEffect(() => {
    const st = (q.error as AxiosError | null)?.response?.status
    if (q.isError && (st === 404 || st === 403) && id) unpinBatch(id)
  }, [q.isError]) // eslint-disable-line react-hooks/exhaustive-deps
  const [err, setErr] = useState('')
  // 25/11 (NVL đã mất): hủy dòng cấp có ô "Chặn" (phần không tái dùng) · hủy mẻ đã cấp NVL = hoàn / chặn từng dòng trong một lần
  const [revLine, setRevLine] = useState<ConsumptionRow | null>(null)
  const [cancelOpen, setCancelOpen] = useState(false)
  // 2/12 DỊCH CỦA MẺ (user: "thao tác trên mẻ làm được mọi việc"): bồn đang giữ dịch của mẻ + mọi thao tác bồn ngay trên trang mẻ —
  // cùng bộ luật / form với màn Bồn (useTankOps). Chỉ tải bồn khi mẻ đã có dòng nạp.
  const tanksQ = useProductionTanks(b?.warehouse_id, false, !!b && b.movements.length > 0)
  const tankOps = useTankOps(tanksQ.data ?? [])
  const [backOpen, setBackOpen] = useState(false)
  // 28/12 CẶP TỶ LỆ trên phiếu (user, mẻ B12310001B67: số lệch tỷ lệ mà trang mẻ không nói gì). Chỉ khi số còn sửa được: mẻ "QA nhập số" đang mở,
  // chưa nạp bồn. So với cặp ĐANG khai, như form "Sửa số lượng NVL"; người không được xem tỷ lệ thì hook không tải (máy chủ cũng chặn).
  const ratioRules = useMaterialRatios(b?.warehouse_id, !!b?.qa_qty && b.status === 'OPEN' && !b.nvl_hidden && !b.movements.some(m => m.kind === 'FILL')).data ?? NO_RATIOS

  if (q.isLoading) return <div className="p-6 text-sm text-slate-500">Đang tải mẻ…</div>
  if (q.isError || !b) return (
    <div className="p-6 text-sm space-y-2">
      <p className="text-red-600">{q.isError ? apiMsg(q.error) : 'Không tìm thấy mẻ'}</p>
      <button type="button" onClick={() => navigate('/wms/production')} className="inline-flex items-center gap-1 text-blue-600 hover:underline">
        <ArrowLeft className="h-4 w-4" />Về danh sách mẻ
      </button>
    </div>
  )

  const u = unitCode(b.material?.base_unit)
  const open = b.status === 'OPEN'
  // 30/11: bồn tính LÍT — lượng kế hoạch theo đơn vị của mã × quy đổi của mẻ
  const ratio = u === 'L' ? 1 : b.liters_per_kg != null ? Number(b.liters_per_kg) : null
  const plannedL = batchPlannedLiters(b.planned_qty, b.material?.base_unit, b.liters_per_kg)
  const isDichBatch = b.part === 'DICH'
  // 30/11 c: một mẻ BTP gắn được NHIỀU mẻ dịch
  const dichKids = isDichBatch ? [] : (b.siblings ?? []).filter(s => s.status !== 'CANCELLED')
  const dichKid = dichKids[0]
  const parentBatch = isDichBatch ? (b.siblings ?? [])[0] : undefined
  const live = b.consumption.filter(c => !c.reversed_at)
  const filled = b.movements.filter(m => m.kind === 'FILL').reduce((s, m) => s + Number(m.qty), 0)
  const overFill = fillOverPlan(plannedL, filled)
  const inTank = b.lots.filter(l => l.status === 'ACTIVE').reduce((s, l) => s + Number(l.qty_remaining), 0)
  // 0 − tổng (không phải −tổng): chưa rút lần nào thì tổng = 0 và −0 in ra "-0"
  const drawn = 0 - b.movements.filter(m => m.kind === 'DRAW').reduce((s, m) => s + Number(m.qty), 0)
  const rmMats = new Set(live.map(c => c.material_id)).size
  // tem / lô đã cấp (dòng còn hiệu lực) theo nguyên liệu — nuôi dòng mở rộng của bàn
  const consByMat = new Map<string, ConsumptionRow[]>()
  for (const c of live) { const a = consByMat.get(c.material_id); if (a) a.push(c); else consByMat.set(c.material_id, [c]) }
  const board = b.board ?? []
  const reqRows = board.filter(r => !r.removed && r.required != null)
  const nn = !!b.no_norm
  // QA LẬP mẻ (27/11 không định mức · 27/12 QA nhập số từng mã) ⇒ không có hai bước duyệt, QA sửa danh sách / số
  const byQa = qaMade(b)
  // 27/12 BẢO MẬT PHIẾU: máy chủ đã bỏ nguyên liệu (mã · lượng · công thức) ⇒ màn còn mẻ, bồn, bước + một câu nói vì sao
  const hid = !!b.nvl_hidden
  // mẻ không định mức: DANH SÁCH MÃ (cờ listed) thay cho dòng có số; "xong" của một mã = đã cấp ít nhất một lần (đủ / thiếu so tay với phiếu giấy)
  const listRows = nn ? board.filter(r => !r.removed && r.listed === true) : reqRows
  // trạng thái một dòng theo MỨC LỆCH cho phép (17/11) — một luật cho bảng máy tính, danh sách điện thoại và ô "NVL đã đủ"
  // mẻ đã nạp BTP vào bồn = xong phần sản xuất ⇒ phần còn thiếu là thiếu thật, tô đỏ (18/11 — thay cho "mẻ đã đóng")
  const stOf = (r: (typeof board)[number]): ReqLineResult => reqLineState(r, filled > 0)
  const reqDone = nn ? listRows.filter(r => Number(r.consumed) > 0).length : reqRows.filter(r => ['ok', 'over'].includes(stOf(r).state)).length
  const offTol = nn ? 0 : reqRows.filter(r => stOf(r).outOfTol).length
  const nfq = (n: number) => Number(n).toLocaleString('vi-VN', { maximumFractionDigits: 3 })
  // ô Yêu cầu: số đang hiệu lực + dấu sửa (gốc / thêm / thay cho) — tooltip ghi lý do, người, giờ
  const changeTip = (r: (typeof board)[number]) => r.changed_at ? `${r.change_reason ?? ''} — ${r.changed_by_name ?? ''} · ${formatDateTime(r.changed_at)}` : undefined
  const statusBadge = (r: (typeof board)[number]) => {
    if (nn) {
      if (r.removed) return <StatusBadge tone="slate" title={changeTip(r)}>Đã bỏ</StatusBadge>
      if (!r.listed) return <StatusBadge tone="red">Ngoài danh sách</StatusBadge>
      return Number(r.consumed) > 0 ? <StatusBadge tone="green" title="Đủ / thiếu: đối chiếu với phiếu chế biến giấy">Đã cấp</StatusBadge> : <StatusBadge tone="slate">Chưa cấp</StatusBadge>
    }
    const st = stOf(r)
    if (st.state === 'removed') return <StatusBadge tone="slate" title={changeTip(r)}>Đã bỏ{r.replaced_by_code ? ` → ${r.replaced_by_code}` : ''}</StatusBadge>
    if (st.state === 'extra') return <StatusBadge tone="slate">Ngoài phiếu</StatusBadge>
    if (st.state === 'over') return <StatusBadge tone="red" title={r.tol_pct != null ? `Mức lệch cho phép ±${nfq(r.tol_pct)}%` : undefined}>{r.tol_pct != null ? `Lệch ${devLabel(st.devPct)}` : 'Vượt yêu cầu'}</StatusBadge>
    if (st.state === 'under') return <StatusBadge tone="red">Thiếu {devLabel(st.devPct) || 'chưa cấp'}</StatusBadge>
    if (st.state === 'ok') return <StatusBadge tone="green" title={st.devPct ? `Lệch ${devLabel(st.devPct)} — trong mức cho phép` : undefined}>Đủ</StatusBadge>
    if (st.state === 'progress') return <StatusBadge tone="amber">Đang cấp</StatusBadge>
    return <StatusBadge tone="slate">Chưa cấp</StatusBadge>
  }
  const reqNote = (r: (typeof board)[number]) => r.removed
    ? <span className="text-slate-400 font-normal">gốc {r.standard != null ? nfq(r.standard) : '—'}</span>
    : r.standard == null ? <span className="ml-1 text-[10px] font-normal text-blue-700" title={changeTip(r)}>{r.replaces_code ? `thay ${r.replaces_code}` : 'thêm'}</span>
    : Math.abs(Number(r.required) - Number(r.standard)) > 0.0005 ? <span className="ml-1 text-[10px] font-normal text-amber-700" title={changeTip(r)}>gốc {nfq(r.standard)}</span> : null

  async function run(fn: () => Promise<unknown>) { setErr(''); try { await fn() } catch (e) { setErr(apiMsg(e)) } }
  async function doApprove(step: 'lead' | 'qa', ok: boolean) {
    if (!ok) {
      const c = await ask({ title: step === 'qa' ? 'QA bỏ duyệt phiếu?' : 'Trưởng ca bỏ duyệt phiếu?', body: 'Bỏ duyệt để sửa phiếu của mẻ. Chưa duyệt lại thì chưa cấp tiếp nguyên liệu được.' })
      if (c === null) return
    }
    await run(() => approve.mutateAsync({ id: b!.id, step, approve: ok }))
  }
  // PHIẾU BỔ SUNG của mẻ (17/11): trưởng ca / QA thêm, bớt — phiếu đã ghi không bỏ được (BE chặn)
  const doForms = (forms: string[]) => run(() => setForms.mutateAsync({ id: b!.id, forms }))
  async function dropForm(code: string, title: string) {
    if (await ask({ title: `Bỏ phiếu "${title}" khỏi mẻ?`, body: 'Phiếu chưa ghi gì. Thêm lại được khi cần.', confirmLabel: 'Bỏ phiếu', danger: true }) === null) return
    await doForms((b!.extra_forms ?? []).filter(c => c !== code))
  }
  // PHIẾU THEO DÕI — MỘT nút (user 18/11): phiếu chưa ghi ⇒ "Bắt đầu" = ghi giờ bắt đầu (giờ máy chủ, mốc giờ đầu của phiếu) rồi mở phiếu;
  // phiếu đã ghi ⇒ mở phiếu. Trong phiếu mỗi ô là một nút (ô giờ bấm là ghi giờ, ô khác hiện khung nhập).
  async function openLog(form: string, start: boolean) {
    if (start) {
      setErr('')
      try { await logStart.mutateAsync({ batchId: b!.id, form }); await q.refetch() } catch (e) { setErr(apiMsg(e)); return }
    }
    setLogForm(form)
  }
  async function doCancel() {
    // mẻ đã cấp NVL (mẻ hỏng trước khi nạp bồn) ⇒ form hoàn / chặn từng dòng (25/11)
    if (live.length) { setCancelOpen(true); return }
    const ok = await ask({ title: `Hủy mẻ ${b!.batch_code}?`, danger: true, body: 'Mẻ chưa cấp nguyên liệu, chưa nạp bồn.' })
    if (ok === null) return
    await run(() => cancelMut.mutateAsync({ id: b!.id }))
  }

  const busy = cancelMut.isPending || approve.isPending
  const P = (a: string) => can(perms, 'production', a)
  // CỔNG CỦA MẺ (hàm DB mes_batch_gate — cũng là hàm chặn nạp bồn): kho bật "chặn theo từng bước" ⇒ strict
  const g = b.gate
  const strict = !!g?.flow_gate
  const hasFill = filled > 0
  const labelsOk = !!g?.label_valid && !!g?.label_count
  const scannedAll = labelsOk && (g?.scanned ?? 0) >= (g?.label_count ?? 0)
  const rmOk = (hid ? !!g?.has_req : listRows.length > 0) && (g?.short_count ?? g?.short.length ?? 0) === 0
  const no4 = b.batch_no ? String(b.batch_no).padStart(4, '0') : '—'
  // PHIẾU CỦA MẺ: phiếu chính (mẫu đang dùng) + phiếu bổ sung đã chọn + phiếu đã ghi
  const logged = (b.process_logs ?? []).map(l => l.form)
  const batchForms = formsOfBatch(processForms, b.extra_forms ?? [], logged)
  const noForms = formsLoaded && !batchForms.length   // 17/12: chưa có mẫu phiếu ⇒ bỏ hai bước phiếu khỏi dải (trước: tích xanh như đã làm) và báo vàng
  const closedForms = new Set((b.process_logs ?? []).filter(l => !!l.confirmed_at).map(l => l.form))
  // 26/11 (user chốt): MỞ phiếu (Bắt đầu — giờ bắt đầu của mẻ) trước khi cấp NVL; ĐÓNG phiếu sau QA bồn (ô bắt buộc là điều kiện đóng)
  const logOpened = g && 'need_open' in g ? !g.need_open : logged.length > 0
  const L = BATCH_STEP_LABEL   // MỘT bộ tên bước cho dải bước này và cột Tình trạng của danh sách
  const stepDefs = [
    // mẻ không định mức (27/11): QA lập mẻ thay hai bước duyệt
    ...(byQa ? [{ key: 'make', label: 'Lập mẻ (QA)', done: true, detail: b.opened_by_name ?? undefined }]
      : [{ key: 'lead', label: L.lead, done: !!b.lead_ok_at }, { key: 'qa', label: L.qa, done: !!b.qa_ok_at }]),
    { key: 'log', label: L.log, done: logOpened },
    { key: 'rm', label: L.rm, done: rmOk, detail: listRows.length ? `${reqDone}/${listRows.length}${nn ? ' mã' : ''}` : undefined },
    { key: 'label', label: L.label, done: labelsOk, detail: labelsOk ? `${g?.label_count} tem` : undefined },
    { key: 'pour', label: L.pour, done: scannedAll, detail: labelsOk ? `${g?.scanned}/${g?.label_count}` : undefined },
    { key: 'fill', label: L.fill, done: hasFill },
    { key: 'tankqa', label: g?.empty_no_qa ? 'Chưa chấm QA bồn' : L.tankqa, done: hasFill && b.qa_status === 'RELEASED', bad: b.qa_status === 'REJECTED' || !!g?.empty_no_qa },
    { key: 'close', label: L.close, done: !!g && g.log_pending === false,
      detail: batchForms.length ? `${batchForms.filter(d => closedForms.has(d.code)).length}/${batchForms.length} phiếu` : undefined },
  ].filter(s => !noForms || (s.key !== 'log' && s.key !== 'close'))
  // BƯỚC ĐANG TỚI do DB tính (mes_batch_gate.step — cùng giá trị cột Tình trạng của danh sách, 18/11 d); API cũ chưa có thì tự tính như trước
  const curKey = g && 'step' in g ? (g.step ?? null) : (stepDefs.find(s => !s.done)?.key ?? null)
  const cur = stepDefs.findIndex(s => s.key === curKey)
  // bước nào là VIỆC CỦA NGƯỜI ĐANG XEM (quyền của chức danh — cùng quyền gác nút của bước đó): bước đang tới không phải việc của mình
  // ⇒ dải in "chờ" (user 18/11 "các user tương tác theo quyền hạn của nó … có nên cho họ thấy không")
  const mineOf: Record<string, boolean> = {
    make: false, lead: P('approve_lead'), qa: P('approve_qa'), log: P('process_log'), rm: P('consume'),
    label: P('print_label'), pour: P('pour') || P('tank_ops'), fill: P('tank_ops'), tankqa: P('qa_release'), close: P('qa_release'),
  }
  const steps: FlowStep[] = stepDefs.map((s, i) => ({ key: s.key, label: s.label, detail: s.detail, mine: mineOf[s.key], state: s.bad ? 'bad' : i === cur ? 'now' : s.done ? 'done' : 'todo' }))
  // 2/12 (user: "phiếu nào vào phiếu đó — theo các bước công đoạn của quy trình bồn của mã BTP đó, bổ sung thêm các bồn phía sau là xong"):
  // dải bước của mẻ nối thêm CÁC CHẶNG SAU của quy trình (Đệm → Asep → hoà chung) rồi Rót. Chặng dịch đã tới = xong (kèm lít đang nằm đó);
  // chặng kế tiếp phải chuyển tới = đang tới (sau khi QA bồn đạt). Dịch ra khỏi bồn hết ⇒ mọi chặng + Rót xong.
  const routeSteps = b.route_steps ?? []
  const liveLots = b.lots.filter(l => l.status === 'ACTIVE' && Number(l.qty_remaining) > 0)
  const lotPos = liveLots.map(l => routeSteps.indexOf(l.step ?? '')).filter(i => i >= 0)
  const minPos = lotPos.length ? Math.min(...lotPos) : -1
  const filledAny = b.movements.some(m => m.kind === 'FILL')
  const liquidGone = filledAny && liveLots.length === 0
  const canMoveOn = ['closing', 'released', 'done'].includes(g?.stage ?? '')
  if (routeSteps.length > 1 || (routeSteps.length === 1 && filledAny)) {
    for (let i = 1; i < routeSteps.length; i++) {
      const here = liveLots.filter(l => l.step === routeSteps[i]).reduce((s2, l) => s2 + Number(l.qty_remaining), 0)
      steps.push({ key: `stage-${i}`, label: routeSteps[i], mine: P('tank_ops'), detail: here > 0 ? `${nfQty(here)} L` : undefined,
        state: liquidGone || (minPos >= 0 && i <= minPos) ? 'done' : canMoveOn && minPos >= 0 && i === minPos + 1 ? 'now' : 'todo' })
    }
    steps.push({ key: 'draw', label: 'Rót', mine: P('tank_ops'), state: liquidGone ? 'done' : canMoveOn && minPos >= 0 && minPos === routeSteps.length - 1 ? 'now' : 'todo' })
  }
  // luồng chặt: chỉ BƯỚC ĐANG TỚI là nút chính (bước trước xong mới tới bước sau); không chặt: như trước (Cấp NVL + Nạp bồn)
  const prim = (k: string) => (strict ? curKey === k : k === 'rm' || k === 'fill')
  // mẻ đã nạp BTP vào bồn ⇒ sổ nguyên liệu KHOÁ (user 18/11 "ok" khóa cấp / hủy sau khi nạp — BE: mes_open_batch_wh, 409 MES_BATCH_FILLED)
  const canConsume = open && !hasFill && P('consume') && (g?.can_consume ?? true)
  const canFill = b.status !== 'CANCELLED' && b.qa_status !== 'REJECTED' && P('tank_ops')
  // mẻ không định mức: QA (người lập) sửa / hủy được — cùng luật server (batchEditPermError)
  const canEditBatch = P('open_batch') || (byQa && P('approve_qa'))
  const canEditTank = open && canEditBatch && !b.movements.length
  const canEditForms = open && (P('open_batch') || P('approve_lead') || P('approve_qa'))
  const addableForms = processForms.filter(d => d.optional && d.is_active && !(b.extra_forms ?? []).includes(d.code) && !logged.includes(d.code))
  // phiếu của nút: phiếu chính chưa mở ⇒ còn ô bắt buộc ⇒ phiếu chưa ghi ⇒ phiếu chưa đóng ⇒ phiếu đầu
  const mainUnopened = batchForms.find(d => !d.optional && !logged.includes(d.code))?.code
  const firstForm = mainUnopened ?? g?.missing[0]?.form ?? batchForms.find(d => !logged.includes(d.code))?.code
    ?? batchForms.find(d => !closedForms.has(d.code))?.code ?? batchForms[0]?.code ?? null
  const closeForm = curKey === 'close' ? (g?.missing[0]?.form ?? batchForms.find(d => !closedForms.has(d.code))?.code ?? null) : null
  // ── NÚT CỦA MẺ (18/11 — user: "cái nào liên quan tới VẬN HÀNH đưa ra ngoài theo tuần tự công việc, cái nào liên quan tới QUẢN TRỊ
  //    (sửa, đóng, duplicate…) thì để trong 3 chấm"). Vận hành (`ops`) xếp ĐÚNG thứ tự dải bước, luôn ngoài ⋮ kể cả điện thoại, có chữ;
  //    nút nền xanh = bước đang tới (luồng chặt) / Cấp NVL + Nạp bồn (không chặt). Quản trị (`admin`) luôn trong ⋮, kể cả máy tính.
  const opsOf = (k: string) => ({ ops: true, primary: prim(k), variant: prim(k) ? 'default' as const : undefined })
  // 1/12 BỒN CÁC CHẶNG SAU: chọn ngay trên mẻ, phải xong trước khi in tem; đã đổ vào bồn thì khóa
  const stagePlan = b.stage_plan ?? []
  const stageMiss = g?.stage_missing ?? stagePlan.filter(x => !x.tanks.length).map(x => x.name)
  const canStage = open && !b.stage_locked && (P('open_batch') || P('approve_qa'))
  // 2/12: bồn đang giữ dịch của mẻ (xếp theo chặng) + việc làm được trên từng bồn — cùng bộ luật với màn Bồn (useTankOps)
  const liquidRows: LiquidRow[] = (tanksQ.data ?? []).flatMap(t => {
    const mine = t.lots.filter(l => l.batch_id === b.id)
    return mine.length ? [{ tank: t, mine: mine.reduce((s2, l) => s2 + Number(l.qty_remaining), 0), step: mine[0].step ?? null, acts: tankOps.actsFor(t) }] : []
  }).sort((x, y) => (x.tank.stage_rank ?? 99) - (y.tank.stage_rank ?? 99) || x.tank.code.localeCompare(y.tank.code))
  const tl = savedRatio(reqRows, r => Number(r.required), b.qa_qty && open && !hid && !hasFill ? ratioRules : NO_RATIOS, b.material_id, b.planned_qty == null ? null : Number(b.planned_qty))
  const ratioMiss = missingNotes(tl.missing, ratioRules)   // mã đích của cặp mà phiếu chưa có: dòng mờ cuối bảng
  const ratioOff = new Set(tl.diffs.map(d => d.line.material_id))
  const offTotal = ratioOff.size + ratioMiss.length
  if (offOnly && !offTotal) setOffOnly(false)   // sửa hết rồi thì bảng tự hiện đủ mã
  const rows = offOnly ? board.filter(r => ratioOff.has(r.material_id)) : board
  const withRatio = ratioMiss.length > 0 || [...tl.calc.values()].some(v => v != null)
  const boardCols = nn ? NN_BOARD_COLS : withRatio ? RATIO_BOARD_COLS : BOARD_COLS
  const actions: ActionItem[] = []
  if (open && !byQa && !b.lead_ok_at && P('approve_lead'))
    actions.push({ key: 'ok-lead', icon: ShieldCheck, label: 'Duyệt phiếu', tip: 'Trưởng ca duyệt phiếu nguyên liệu của mẻ (duyệt 1)', ...opsOf('lead'), onClick: () => void doApprove('lead', true), disabled: busy })
  if (open && !byQa && !!b.lead_ok_at && !b.qa_ok_at && P('approve_qa'))
    actions.push({ key: 'ok-qa', icon: ShieldCheck, label: 'QA duyệt', tip: 'QA duyệt phiếu của mẻ (duyệt 2) — duyệt xong phiếu khóa, mới cấp nguyên liệu', ...opsOf('qa'), onClick: () => void doApprove('qa', true), disabled: busy })
  // phiếu theo dõi (26/11: MỞ phiếu trước khi cấp NVL): phiếu chưa ghi gì ⇒ "Bắt đầu phiếu" (ghi giờ bắt đầu); đã mở ⇒ "Phiếu theo dõi"
  //   — ghi suốt quá trình; tới bước Đóng phiếu thì QA có nút riêng ở cuối
  if (open && firstForm && P('process_log') && !(closeForm && P('qa_release'))) {
    const startLog = !logged.includes(firstForm)
    const short = processForms.find(d => d.code === firstForm)?.short ?? firstForm
    actions.push({ key: 'log', icon: startLog ? Play : FileText, label: startLog ? 'Bắt đầu phiếu' : 'Phiếu theo dõi',
      tip: startLog ? `Bắt đầu phiếu ${short}: ghi giờ bắt đầu (giờ máy chủ) rồi mở phiếu để ghi từng ô${strict ? ' — phải bắt đầu phiếu rồi mới cấp nguyên liệu' : ''}` : `Mở phiếu ${short} — bấm từng ô để ghi`,
      ...opsOf('log'), busy: logStart.isPending, onClick: () => void openLog(firstForm, startLog) })
  }
  if (canConsume)
    actions.push({ key: 'consume', icon: ScanIcon, label: 'Quét cấp NVL', tip: 'Quét tem nguyên liệu để cấp cho mẻ — app tự khớp vào đúng dòng của bàn và điền sẵn lượng còn thiếu', ...opsOf('rm'), onClick: () => { setFocusId(null); setConsumeOpen(true) } })
  else if (strict && open && !hasFill && P('consume') && (nn || (!!g?.lead_ok && !!g?.qa_ok)) && g?.need_open)
    // đủ hai duyệt mà phiếu chưa mở ⇒ nút KHOÁ kèm lý do, nằm trong ⋮ (như Nạp BTP vào bồn khi chưa đủ điều kiện)
    actions.push({ key: 'consume', icon: ScanIcon, label: 'Quét cấp NVL', disabled: true, onClick: () => {},
      tip: `Chưa cấp được: chưa mở phiếu theo dõi (${g.open_forms ?? 'phiếu chính'}) — bấm "Bắt đầu phiếu" để ghi giờ bắt đầu trước` })
  if (open && !!b.tank_id && P('print_label') && (!strict || nn || !!b.qa_ok_at))
    actions.push({ key: 'label', icon: Printer, label: labelsOk ? 'In lại tem' : 'In tem pallet', tip: stageMiss.length && !labelsOk ? `Chưa chọn bồn cho chặng: ${stageMiss.join(', ')} — bấm "Gắn bồn"` : 'In tem pallet của mẻ (QR 1/n … n/n) để dán lên pallet nguyên liệu đã cấp', ...(hasFill ? { admin: true } : opsOf('label')), disabled: stageMiss.length > 0 && !labelsOk, onClick: () => setLabelOpen(true) })
  if (open && labelsOk && !hasFill && (P('pour') || P('tank_ops')))
    actions.push({ key: 'pour', icon: ArrowDownToLine, label: 'Check trước khi đổ bồn trộn', tip: `Đứng ở bồn ${(b.tanks?.length ? b.tanks.map(t => t.code).join(', ') : b.tank?.code ?? '')}, quét từng tem pallet của ${b.part === 'DICH' ? 'mẻ dịch' : 'mẻ'} — đúng mẻ, đúng bồn mới đổ`, ...opsOf('pour'), onClick: () => setPourOpen(true) })
  // Nạp BTP vào bồn: cổng của mẻ chưa cho nạp (mes_batch_gate.fill_blockers — chỉ có ở luồng chặt) ⇒ nút KHOÁ kèm lý do và KHÔNG chiếm
  // chỗ ngoài ⋮ (điện thoại xem lý do ở dòng menu; máy tính rê chuột) — tới bước thì ra ngoài như bước khác
  const fillBlock = g?.fill_blockers ?? []
  if (canFill)
    // 1/12: mẻ ĐÃ nạp bồn (dịch có thể đã sang chặng sau) ⇒ nạp thêm là việc hiếm — vào ⋮, không đứng cạnh nút của bước đang tới
    actions.push({ key: 'fill', icon: Container, label: hasFill ? 'Nạp thêm vào bồn' : 'Nạp BTP vào bồn', tip: fillBlock.length ? `Chưa nạp được: ${fillBlock.join(' · ')}` : hasFill ? 'Nạp thêm bán thành phẩm của mẻ vào bồn chặng đầu' : 'Nạp bán thành phẩm của mẻ vào bồn đã chọn',
      ...(hasFill ? { admin: true } : fillBlock.length ? {} : opsOf('fill')), disabled: fillBlock.length > 0, onClick: () => setFillOpen(true) })
  // CÁC BƯỚC Ở BỒN (2/12) — QA bồn · chuyển sang chặng kế · xác nhận rót: nút đầu trang như mọi bước khác, theo thứ tự dải bước; việc tới
  // lượt là nút nền xanh. Dịch nằm ở nhiều bồn thì mỗi bồn một nút, kèm mã bồn. Xả bỏ · điều chỉnh mức · sổ bồn vào ⋮; các bước gỡ ở "Quay lại".
  const manyTanks = liquidRows.length > 1
  // người xem đang có nút "Đóng phiếu" tới lượt (QA) ⇒ nút đó giữ vai nút chính (một nút nền xanh; điện thoại chỉ một nút ngoài ⋮)
  const closeMine = !!closeForm && P('qa_release')
  for (const r of liquidRows) {
    const at = manyTanks ? ` ${r.tank.code}` : ''
    const nextStage = r.step ? routeSteps[routeSteps.indexOf(r.step) + 1] : undefined
    for (const a of r.acts) {
      if (a.group === 'back') continue
      const main = a.group === 'next' && !a.danger && !!a.primary
      const label = a.key === 'move' && a.group === 'next' && nextStage ? `Chuyển sang ${nextStage}${manyTanks || !main ? ` (từ ${r.tank.code})` : ''}` : `${a.label}${at || (main ? '' : ` ${r.tank.code}`)}`
      actions.push({ key: `tank-${a.key}-${r.tank.id}`, icon: a.icon as ActionItem['icon'], label, tip: a.tip ? `Bồn ${r.tank.code}: ${a.tip}` : `Bồn ${r.tank.code}`, onClick: a.onClick, disabled: a.disabled,
        ...(main ? { ops: true, primary: !closeMine, variant: closeMine ? undefined : 'default' as const } : { admin: true, danger: a.danger }) })
    }
  }
  // ĐÓNG PHIẾU — bước cuối (26/11): sau QA bồn, QA mở phiếu chưa đóng (ưu tiên phiếu còn ô bắt buộc) rồi bấm "Đóng phiếu" trong phiếu
  if (closeForm && P('qa_release')) {
    const short = processForms.find(d => d.code === closeForm)?.short ?? closeForm
    actions.push({ key: 'close', icon: FileCheck, label: 'Đóng phiếu', ...opsOf('close'),
      tip: `Mở phiếu ${short}: kiểm đủ ô bắt buộc rồi bấm "Đóng phiếu" — phiếu khóa, mẻ xong`, onClick: () => setLogForm(closeForm) })
  }
  // ── QUẢN TRỊ (⋮) ──
  if (canEditBatch && b.status !== 'CANCELLED')
    actions.push({ key: 'edit', icon: Pencil, label: 'Sửa mẻ', tip: 'Sửa ngày / máy / ca / kế hoạch; đổi chu kỳ · số mẻ khi chưa nạp bồn. Bồn: nút "Gắn bồn"', admin: true, onClick: () => setEditOpen(true) })
  if (!hid && (byQa ? open && !hasFill && (P('edit_requirement') || P('approve_qa')) : open && !b.qa_ok_at && can(perms, 'production', 'edit_requirement')))
    actions.push({ key: 'req', icon: ListChecks, label: nn ? 'Sửa danh sách NVL' : byQa ? 'Sửa số lượng NVL' : 'Sửa định mức', admin: true, onClick: () => setReqOpen(true),
      tip: nn ? 'Thêm / bỏ mã cho khớp phiếu chế biến giấy (bắt buộc lý do). Mã đã cấp không bỏ được' : byQa ? 'Sửa số QA đã nhập, thêm / bỏ mã (bắt buộc lý do) — tới khi mẻ nạp bồn; số không thấp hơn phần đã cấp' : 'Sửa định mức của riêng mẻ này: sửa số · thêm · bỏ · đổi mã · đổi công thức (bắt buộc lý do, giữ định mức gốc)' })
  if (open && !byQa && !!b.lead_ok_at && !b.qa_ok_at && P('approve_lead'))
    actions.push({ key: 'no-lead', icon: RotateCcw, label: 'Bỏ duyệt', tip: 'Trưởng ca bỏ duyệt để sửa phiếu của mẻ', admin: true, onClick: () => void doApprove('lead', false), disabled: busy })
  if (open && !byQa && !!b.qa_ok_at && !hasFill && P('approve_qa'))
    actions.push({ key: 'no-qa', icon: RotateCcw, label: 'Bỏ duyệt QA', tip: 'QA bỏ duyệt để sửa phiếu của mẻ — chưa duyệt lại thì chưa làm tiếp được', admin: true, onClick: () => void doApprove('qa', false), disabled: busy })
  // HUỶ NẠP BỒN (1/12): chỉ khi dịch còn nguyên — mẻ chỉ có dòng nạp, lô còn đủ, QA bồn chưa kết luận (server kiểm lại: mes_batch_unfill)
  const unfillWhy = b.movements.some(m => m.kind !== 'FILL') || b.lots.some(l => l.status !== 'ACTIVE' || Number(l.qty_remaining) !== Number(l.qty_in)) ? 'dịch đã chuyển / rút / điều chỉnh / xả — hủy chuyển trước (nếu vừa chuyển)'
    : b.qa_status !== 'HOLD' || b.lots.some(l => (l.qa_status ?? 'HOLD') !== 'HOLD') ? 'QA bồn đã kết luận — gỡ QA bồn trước' : ''
  if (open && hasFill && P('unfill')) {
    const why = unfillWhy
    actions.push({ key: 'unfill', icon: Undo2, label: 'Hủy nạp bồn', admin: true, disabled: !!why, onClick: () => setUnfillOpen(true),
      tip: why ? `Không hủy nạp được: ${why}` : 'Nạp nhầm / sai bồn: hủy ghi nhận nạp khi dịch còn nguyên trong bồn — mẻ quay về bước trước (sửa bồn, cấp lại NVL, quét lại tem). Không phải đổ dịch đi.' })
  }
  // GẮN / GỠ MẺ DỊCH ↔ MẺ BTP — trong ⋮ (1/12, user: "muốn gỡ liên kết thì dùng action, không để hiện lên như vậy")
  if (isDichBatch && open && P('open_batch')) {
    if (parentBatch) actions.push({ key: 'unlink-parent', icon: Unlink, label: 'Gỡ khỏi mẻ BTP', admin: true, disabled: linkParent.isPending,
      tip: `Mẻ dịch đứng riêng, không còn gắn với mẻ ${parentBatch.batch_code}. Gắn lại được sau.`,
      onClick: () => void run(async () => { if (await ask({ title: 'Gỡ mẻ dịch khỏi mẻ BTP?', body: `Mẻ dịch ${b.batch_code} sẽ đứng riêng, không còn gắn với mẻ ${parentBatch.batch_code}. Gắn lại được sau.`, confirmLabel: 'Gỡ' }) !== null) await linkParent.mutateAsync({ id: b.id, parent_batch_id: null }) }) })
    else actions.push({ key: 'link-parent', icon: Link2, label: 'Gắn vào mẻ BTP', admin: true, tip: 'Chọn một mẻ BTP đang mở của mã cha để gắn mẻ dịch này vào', onClick: () => setLinking(true) })
  }
  if (canEditBatch) {
    actions.push({ key: 'clone', icon: Copy, label: 'Mở mẻ giống', tip: 'Mở mẻ mới cùng kho · mã bán thành phẩm · chu kỳ · bồn · máy · ca · kế hoạch (số mẻ kế tiếp)', admin: true, onClick: () => setCloneOpen(true) })
    // mẻ đã cấp NVL: hủy mẻ = hủy từng dòng cấp (hoàn / chặn) ⇒ cần thêm quyền Hủy dòng cấp (BE cũng chặn)
    const needRev = live.length > 0 && !P('reverse')
    if (b.status !== 'CANCELLED') actions.push({ key: 'cancel', icon: XCircle, label: 'Hủy mẻ', admin: true, danger: true, onClick: () => void doCancel(), disabled: busy || needRev,
      tip: needRev ? 'Mẻ đã cấp nguyên liệu — hủy mẻ cần thêm quyền "Hủy dòng cấp"' : live.length ? 'Hủy mẻ chưa nạp bồn: hoàn từng dòng NVL về đúng tem / lô, phần không tái dùng được thì chặn (kèm lý do)' : 'Hủy mẻ mở nhầm (chưa cấp, chưa nạp)' })
  }
  const editReq = actions.find(a => a.key === 'req')
  // SỐ TỶ LỆ ở trang phiếu (user 28/12 tối: "xác nhận lấy số tỷ lệ -> ok là sửa luôn k mở detail nữa"): `only` = một mã, bỏ trống = mọi mã đang lệch.
  // Cùng cửa lưu với form (ghi cả danh sách một lần) ⇒ xác nhận xong đọc lại phiếu, khác lúc hỏi thì dừng, không đè số người khác vừa sửa.
  async function doTake(only?: string) {
    const planOf = (d: BatchDetail) => takePlan(d.board.filter(r => !r.removed && r.required != null), r => Number(r.required), r => Number(r.consumed), ratioRules, d.material_id, d.planned_qty == null ? null : Number(d.planned_qty), only)
    const info = (id: string) => { const r = board.find(x => x.material_id === id), n = ratioMiss.find(x => x.material_id === id); return { code: r?.material_code ?? n?.code ?? id, name: r?.material_name ?? n?.name ?? null, unit: r?.base_unit ?? n?.unit ?? null } }
    const plan = planOf(b!), adding = !!only && ratioMiss.some(n => n.material_id === only), one = only ? info(only).code : ''
    const body = <RatioChanges changes={plan.changes.map(c => ({ ...info(c.material_id), from: c.from, to: c.to }))} kept={plan.kept.map(k => ({ ...info(k.material_id), issued: k.issued, want: k.want }))} />
    if (!plan.changes.length) { await ask({ title: 'Chưa đổi sang số tỷ lệ được', body, cancelLabel: null }); return }
    if (await ask({ title: adding ? `Thêm ${one} vào phiếu theo số tỷ lệ?` : only ? `Đổi ${one} sang số tỷ lệ?` : `Đổi ${plan.changes.length} mã sang số tỷ lệ?`, body, confirmLabel: adding ? 'Thêm' : 'Đổi' }) === null) return
    await run(async () => {
      const now = await q.refetch()
      if (now.error) throw now.error
      if (!now.data || JSON.stringify(planOf(now.data).items) !== JSON.stringify(plan.items)) { setErr('Phiếu vừa được người khác sửa nên chưa đổi số nào. Xem lại số mới rồi bấm lại.'); return }
      await setReqs.mutateAsync({ batchId: b!.id, items: plan.items, reason: BY_RATIO })
    })
  }
  const takeRatio = editReq && ((id?: string) => void doTake(id))
  // BƯỚC ĐANG SÁNG BẤM ĐƯỢC (28/12): chạy đúng nút của bước ở trên. Nút đang khóa thì bấm bước nói lý do; thiếu bồn thì mở luôn "Gắn bồn"
  const flowSteps: FlowStep[] = steps.map(s => {
    if (s.state !== 'now' || s.mine === false) return s
    const from = s.key.startsWith('stage-') ? routeSteps[Number(s.key.slice(6)) - 1] : s.key === 'draw' ? routeSteps[routeSteps.length - 1] : undefined
    const all = actionsOfStep(s.key, actions, from ? new Set(liquidRows.filter(r => r.step === from).map(r => r.tank.id)) : undefined)
    if (s.key === 'label' && open && (stageMiss.length > 0 || !b.tank_id)) return { ...s, acts: [{ key: 'tanks', label: 'Gắn bồn (chưa chọn đủ bồn thì chưa in tem được)', onClick: () => setStageOpen(true) }] }
    const ready = all.filter(a => !a.disabled && !a.busy)
    if (ready.length) return { ...s, acts: ready.map(a => ({ key: a.key, label: a.label, onClick: () => { setErr(''); a.onClick() } })) }
    const why = all.find(a => !a.busy && a.tip)
    return why ? { ...s, acts: [{ key: why.key, label: why.label, onClick: () => setErr(why.tip!) }] } : s
  })
  // XEM TEM ĐÃ CẤP của CẢ MẺ — nút ở thanh "Nguyên liệu của mẻ", không nằm trong ⋮ (user 18/11: "cho nút mở rộng này ra khỏi ba chấm")
  const anyOpen = [...openMats].some(m => consByMat.has(m))
  const dichLine = isDichBatch ? (
              // 1/12 (user: "đọc hơi rối — chỉ cần thể hiện đây là Mẻ dịch và mẻ liên quan có đường link; gỡ liên kết thì dùng action"):
              // dải chỉ còn nhãn + link tới mẻ BTP; Gắn / Gỡ nằm trong ⋮ (nhóm quản trị)
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs w-fit max-w-full" data-testid="batch-dich-line">
                <span className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white" title={b.btp ? `Mẻ dịch của mã BTP ${b.btp.material_code} ${b.btp.short_name ?? ''}` : undefined}>MẺ DỊCH</span>
                {parentBatch
                  ? <button type="button" onClick={() => navigate(`/wms/production/${parentBatch.id}`)} className="relative max-sm:min-h-[26px] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-2.5 max-sm:after:content-[''] inline-flex items-center gap-1 font-semibold text-sky-700 hover:underline" data-testid="go-parent-batch">Mẻ BTP <span className="font-mono">{parentBatch.batch_code}</span> →</button>
                  : <span className="text-slate-500" data-testid="dich-no-parent">chưa gắn mẻ BTP</span>}
                {linking && !parentBatch && (
                  <span className="basis-full flex flex-wrap items-center gap-1.5" data-testid="link-parent-list">
                    <span className="text-slate-600">Gắn vào:</span>
                    {parentCands.isLoading && <span className="text-slate-500">Đang tìm mẻ BTP…</span>}
                    {!parentCands.isLoading && !(parentCands.data ?? []).length && <span className="text-slate-600">Không có mẻ BTP đang mở nào của mã {b.btp?.material_code ?? 'cha'}.</span>}
                    {(parentCands.data ?? []).map(c => (
                      <button key={c.id} type="button" disabled={linkParent.isPending} onClick={() => void run(async () => { await linkParent.mutateAsync({ id: b.id, parent_batch_id: c.id }); setLinking(false) })}
                        className="relative max-sm:min-h-[26px] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-2.5 max-sm:after:content-[''] inline-flex items-center gap-1 rounded-md border border-sky-300 bg-white px-2 py-0.5 text-sky-800 hover:bg-sky-50 disabled:opacity-50" data-parent={c.batch_code}>
                        <span className="font-mono font-semibold">{c.batch_code}</span><span className="text-slate-500">chu kỳ {c.cycle ?? '—'} · mẻ {c.batch_no ?? '—'}</span></button>
                    ))}
                    <button type="button" onClick={() => setLinking(false)} className="relative max-sm:min-h-[26px] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-2.5 max-sm:after:content-[''] text-slate-500 underline decoration-dotted underline-offset-2">Thôi</button>
                  </span>
                )}
              </div>
            ) : (!!dichKid || !!b.dich_codes?.length) && (
              <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-2.5 py-1.5 text-xs w-fit max-w-full ${dichKid ? 'border-amber-300 bg-amber-50 text-amber-900' : b.dich_required && open ? 'border-red-300 bg-red-50 text-red-800' : 'border-slate-200 bg-slate-50 text-slate-600'} max-sm:py-0.5`} data-testid="batch-dich-line">
                <span className="font-semibold">Mẻ dịch:</span>
                {dichKids.length
                  ? dichKids.map(k => <button key={k.id} type="button" onClick={() => navigate(`/wms/production/${k.id}`)} className="relative max-sm:min-h-[26px] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-2.5 max-sm:after:content-[''] inline-flex items-center gap-1 rounded-md border border-amber-400 bg-white px-2 py-0.5 font-semibold text-amber-900 hover:bg-amber-100" data-testid="go-dich-batch"><span className="font-mono">{k.batch_code}</span> <span className="font-normal max-sm:hidden">{k.material?.material_code ?? ''}</span> →</button>)
                  : <span data-testid="dich-none">{b.dich_required ? <><span className="sm:hidden">bắt buộc — chưa có</span><span className="hidden sm:inline" title="Mã này bắt buộc có mẻ dịch — chưa có mẻ dịch thì chưa nạp bồn được">bắt buộc — chưa có, chưa nạp bồn được</span></> : b.material?.dich_required ? 'chưa có · QA đã tắt yêu cầu cho mẻ này' : 'chưa có'}</span>}
                {open && !!b.dich_codes?.length && (byQa ? P('approve_qa') : P('open_batch')) && <button type="button" onClick={() => setDichOpen(true)} className={`relative max-sm:min-h-[26px] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-2.5 max-sm:after:content-[''] inline-flex items-center rounded-md px-2.5 py-0.5 font-semibold ${dichKid ? 'border border-amber-400 bg-white text-amber-900 hover:bg-amber-100' : 'bg-amber-500 text-white hover:bg-amber-600'}`} data-testid="open-dich-batch">{dichKid ? <><span className="sm:hidden" aria-label="Mở thêm mẻ dịch">+ Thêm</span><span className="hidden sm:inline">Mở thêm mẻ dịch</span></> : 'Mở mẻ dịch'}</button>}
                {!dichKid && open && P('approve_qa') && !!b.material?.dich_required && (
                  <button type="button" disabled={setDichReq.isPending} onClick={() => setDichReq.mutate({ id: b.id, required: !b.dich_required })} className="relative max-sm:min-h-[26px] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-2.5 max-sm:after:content-[''] underline decoration-dotted underline-offset-2 disabled:opacity-50" data-testid="toggle-dich-required">{b.dich_required ? 'Mẻ này không cần dịch' : 'Bật lại yêu cầu'}</button>
                )}
              </div>
            )
  const pinInfo = (<>
            <button type="button" onClick={() => isBatchPinned(b.id) ? unpinBatch(b.id) : pinBatch({ id: b.id, code: b.batch_code, stage: g?.stage ?? '' })}
              className={`p-1 rounded transition-colors shrink-0 ${isBatchPinned(b.id) ? 'text-amber-500' : 'text-slate-300 hover:text-slate-500'}`}
              title={isBatchPinned(b.id) ? 'Bỏ đánh dấu đang làm' : 'Đánh dấu đang làm mẻ này — hiện thành tab để chuyển nhanh giữa các mẻ'}
              aria-label={isBatchPinned(b.id) ? 'Bỏ đánh dấu đang làm' : 'Đánh dấu đang làm'} aria-pressed={isBatchPinned(b.id)}>
              <Bookmark className="h-3.5 w-3.5" fill={isBatchPinned(b.id) ? 'currentColor' : 'none'} />
            </button>
            <span className="shrink-0" data-testid="batch-people"><InfoTip tip={<BatchPeople b={b} byQa={byQa} />} /></span>
  </>)
  const tankMissing = open && !b.stage_locked && stageMiss.length > 0
  const tankBtn = (testid: string) => (
    <button type="button" onClick={() => setStageOpen(true)} data-testid={testid}
      title={tankMissing ? `Chưa chọn bồn: ${stageMiss.join(', ')}` : canEditTank || canStage ? 'Chọn / đổi bồn của mọi chặng' : 'Xem bồn của mọi chặng'}
      className={`relative max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-2 max-sm:after:content-[''] shrink-0 inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md border px-2 text-[11px] font-semibold ${tankMissing ? 'border-red-300 bg-red-50 text-red-700 hover:bg-red-100' : 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'}`}>
      <Container className="h-3.5 w-3.5" />{canEditTank || canStage ? 'Gắn bồn' : 'Xem bồn'}
    </button>
  )
  const tankText = (b.tanks?.length ? b.tanks.map(t => t.code).join(', ') : b.tank?.code ?? '') || ''
  // 1/12: dịch của mẻ ĐANG Ở bồn nào (lô còn lượng) — dải bước chỉ nói việc của mẻ, không nói dịch đã đi tới chặng nào
  const nowIn = b.lots.filter(l => l.status === 'ACTIVE' && Number(l.qty_remaining) > 0 && l.tank)
  const nowInEl = nowIn.length > 0 ? (
    <span className="font-semibold text-emerald-700" data-testid="batch-now-in">Đang ở {nowIn.map((l, i) => <span key={l.id} className="whitespace-nowrap">{i ? ', ' : ''}<span className="font-mono">{l.tank!.code}</span> {nfQty(l.qty_remaining)} {l.tank!.unit}</span>)}</span>
  ) : null
  const temTotal = consumedNoun(live)
  const stepShown = strict && b.status !== 'CANCELLED' && steps.some(s => s.state === 'now')
  // mẻ QA nhập số: mã đã đủ thì cửa cấp chặn mọi lượng thêm ⇒ không còn nút; mẻ định mức vẫn cấp thêm được (trong / ngoài mức lệch) ⇒ nút lùi về xám
  const giveState = (r: (typeof board)[number]): 'none' | 'more' | 'need' => nn || r.required == null ? 'need' : stOf(r).need > 0 ? 'need' : b.qa_qty ? 'none' : 'more'
  const canReverse = open && !hasFill && can(perms, 'production', 'reverse')
  // ── 2/12 QUAY LẠI BƯỚC TRƯỚC (user: "việc tìm thao tác gỡ đang hơi khó"): mọi bước gỡ được, bước làm SAU CÙNG ở trên ──
  const backItems: BackItem[] = []
  if (P('qa_release')) for (const d of batchForms) if (closedForms.has(d.code))
    backItems.push({ key: `log-${d.code}`, label: `Mở lại phiếu ${d.short ?? d.code}`, detail: 'Mở phiếu rồi bấm "Mở lại phiếu" — mẻ về "Chờ đóng phiếu"', onClick: () => setLogForm(d.code) })
  for (const r of [...liquidRows].reverse()) for (const a of r.acts) if (a.group === 'back')
    backItems.push({ key: `${a.key}-${r.tank.id}`, label: a.key === 'undo-qa' ? `${a.label} ${r.tank.code}` : a.label, detail: a.tip, onClick: a.onClick })
  if (open && hasFill && P('unfill'))
    backItems.push({ key: 'unfill', label: 'Hủy nạp bồn', detail: 'Mẻ về trước bước nạp: sửa được bồn, cấp lại nguyên liệu, quét lại tem', blocked: unfillWhy || undefined, onClick: () => setUnfillOpen(true) })
  if (open && !byQa && !!b.qa_ok_at && P('approve_qa'))
    backItems.push({ key: 'no-qa', label: 'Bỏ duyệt QA', detail: 'Phiếu của mẻ mở lại để sửa — chưa duyệt lại thì chưa làm tiếp được', blocked: hasFill ? 'mẻ đã nạp bồn — hủy nạp bồn trước' : undefined, onClick: () => void doApprove('qa', false) })
  if (open && !byQa && !!b.lead_ok_at && P('approve_lead'))
    backItems.push({ key: 'no-lead', label: 'Bỏ duyệt (trưởng ca)', detail: 'Trưởng ca bỏ duyệt để sửa phiếu của mẻ', blocked: b.qa_ok_at ? 'QA đã duyệt — bỏ duyệt QA trước' : undefined, onClick: () => void doApprove('lead', false) })
  if (open && live.length > 0 && P('reverse'))
    backItems.push({ key: 'rm', label: 'Hủy dòng cấp nguyên liệu', detail: 'Mở "Nhật ký cấp nguyên liệu" bên dưới, bấm ↶ trên dòng cần hủy', blocked: hasFill ? 'mẻ đã nạp bồn — sổ nguyên liệu khóa, hủy nạp bồn trước' : undefined })
  if (backItems.length && b.status !== 'CANCELLED')
    actions.push({ key: 'back', icon: Undo2, label: 'Quay lại', tip: 'Quay lại bước trước: xem mọi bước gỡ được của mẻ (gỡ QA bồn · hủy chuyển bồn · hủy nạp bồn · bỏ duyệt…)', ops: true, onClick: () => setBackOpen(true) })

  return (
    <div className="flex flex-col h-full sm:p-3">
      <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        <div className="border-b bg-white px-3 pt-1 pb-1 space-y-0.5 sm:px-4 sm:pt-2 sm:pb-2 sm:space-y-1.5 shrink-0 sm:rounded-t-xl">
          {/* điện thoại: thường một hàng (mã mẻ + nút tới lượt); nút chữ dài hoặc có vài nút mà phần mã còn dưới 184px ⇒ nút xuống hàng dưới, không ép mã mẻ thành cột chữ */}
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 xl:flex-nowrap">
            <div className="flex items-center gap-1 sm:gap-2 min-w-0 max-sm:flex-[999_1_184px]">
              <button type="button" onClick={() => navigate('/wms/production')} className="p-1 rounded hover:bg-slate-100 text-slate-500 shrink-0 transition-colors" title="Về danh sách mẻ">
                <ArrowLeft className="h-4 w-4" />
              </button>
              <span data-stage={stageOf(g?.stage)} className={`font-semibold font-mono text-xs sm:text-sm leading-tight break-all whitespace-normal sm:whitespace-nowrap sm:shrink-0 min-w-0 ${stageText(g?.stage)}`}>{b.batch_code}</span>
              {/* điện thoại: dải bước ngay dưới đã nói mẻ đang ở bước nào ⇒ không in nhãn lần nữa */}
              <span className={stepShown ? 'hidden sm:contents' : 'contents'}><StageBadge stage={g?.stage} step={g?.step} title={stageOf(g?.stage) === 'rejected' && b.qa_note ? `QA loại: ${b.qa_note}` : undefined} /></span>
              {g?.empty_no_qa && <StatusBadge tone="amber" title="Dịch đã rót / xả hết mà QA chưa chấm ở bồn — bồn trống nên không chấm lại được">Chưa chấm QA</StatusBadge>}
              <span className="hidden sm:inline-flex items-center gap-2 shrink-0">{pinInfo}</span>
            </div>
            <div className="hidden 2xl:block min-w-0 mr-auto empty:hidden">{dichLine}</div>
            <ActionCluster mobileInline mobilePrimaryOnly items={actions} />
          </div>
          {/* THÔNG SỐ MẺ (1/12, làm lại theo user: "table NVL cần nhiều không gian nhất — tiêu chuẩn 70:30; người làm, người sửa đưa vào nút info"):
              MỘT hàng ô thẳng cột (nhãn nhỏ trên · giá trị dưới, vạch ngăn giữa các ô) — không thẻ, không tiêu đề nhóm. Điện thoại: một dòng tóm tắt, bấm mới mở.
              Người mở / duyệt / ghi chú / kho nằm trong nút ⓘ cạnh mã lô. */}
          <div data-testid="batch-facts">
            <div className="sm:hidden flex items-center gap-1">
            <button type="button" onClick={() => setFactsOpen(v => !v)} aria-expanded={factsOpen} data-testid="batch-facts-toggle"
              className="flex min-w-0 flex-1 items-start gap-1 text-left text-[11px] leading-snug text-slate-600">
              <ChevronDown className={`mt-0.5 h-3.5 w-3.5 shrink-0 transition-transform ${factsOpen ? '' : '-rotate-90'}`} />
              <span className="min-w-0 break-words"><span className="font-mono font-semibold text-slate-900">{b.material?.material_code}</span> {b.material?.short_name ?? ''} · <span className="font-mono font-semibold text-slate-800">{tankText || 'chưa có bồn'}</span>{b.shift ? ` · ${b.shift}` : ''}{nowInEl && <> · {nowInEl}</>}</span>
            </button>
            {tankBtn('batch-stage-open-m')}
            <span className="inline-flex items-center gap-1.5 shrink-0">{pinInfo}</span>
            </div>
            <dl className={`${factsOpen ? 'mt-1 grid' : 'hidden'} grid-cols-2 gap-x-3 gap-y-1.5 sm:mt-0 sm:flex sm:flex-wrap sm:gap-0 sm:divide-x sm:divide-slate-200 sm:rounded-lg sm:border sm:border-slate-200 sm:bg-slate-50/60 xl:flex-nowrap`} data-testid="batch-facts-grid">
              <Fact label={isDichBatch ? 'Mã dịch' : 'Bán thành phẩm'} className="col-span-2 sm:px-2.5 sm:py-0.5 sm:flex-[2.2_1_0%]"><span className="font-mono font-semibold">{b.material?.material_code}</span> <span className="font-normal text-slate-700">{b.material?.short_name ?? ''}</span></Fact>
              {!hid && <Fact label="Công thức" className="sm:px-2.5 sm:py-0.5 sm:flex-[1.3_1_0%]">{b.recipe?.name ?? <span className="font-normal text-slate-400">—</span>}{nn && <span className="ml-1 rounded bg-slate-200 px-1 py-px text-[10px] font-semibold text-slate-600" data-testid="no-norm-note" title="Mẻ không định mức — app chỉ chặn mã ngoài danh sách; đủ / thiếu đối chiếu số đã cấp với phiếu chế biến giấy">không định mức</span>}</Fact>}
              <Fact label="Ngày SX" className="sm:px-2.5 sm:py-0.5 sm:flex-[0.9_1_0%]"><span className="whitespace-nowrap">{formatDate(b.prod_date)}</span>{periodDiffers(b.prod_period, b.prod_date) && <span className="ml-1 whitespace-nowrap text-[10px] font-normal text-amber-700" title="Tháng SX của mẻ — chu kỳ và số mẻ đếm theo tháng này" data-testid="batch-period-fact">T{periodLabel(b.prod_period)}</span>}</Fact>
              <Fact label="Chu kỳ · Mẻ" className="sm:px-2.5 sm:py-0.5 sm:flex-[0.9_1_0%]"><span className="font-mono font-semibold">{b.cycle ?? '—'} · {no4}</span></Fact>
              <Fact label="Máy · Ca" className="sm:px-2.5 sm:py-0.5 sm:flex-[0.9_1_0%]">{[b.machine_code, b.shift].filter(Boolean).join(' · ') || '—'}</Fact>
              <Fact label="Bồn" className="col-span-2 sm:px-2.5 sm:py-0.5 sm:flex-[3_1_0%]" testid="batch-stage-tanks">
                <span className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 break-words"><span className="font-mono font-semibold">{tankText || '—'}</span>
                    {stagePlan.map(x => <span key={x.node_id}> · <span><span className="font-normal text-slate-500">{x.name}</span> {x.tanks.length ? <span className="font-mono font-semibold">{x.tanks[0].code}</span> : <span className="font-semibold text-red-600">chưa chọn</span>}</span>{x.tanks.slice(1).map(t => <span key={t.id} className="font-mono font-semibold whitespace-nowrap">, {t.code}</span>)}</span>)}{nowInEl && <span className="block">{nowInEl}</span>}</span>
                  <span className="hidden sm:inline-flex ml-auto">{tankBtn('batch-stage-open')}</span>
                </span>
              </Fact>
              {b.route_name && <Fact label="Quy trình bồn" className="col-span-2 sm:px-2.5 sm:py-0.5 sm:flex-[1.8_1_0%]" testid="batch-route-name">{b.route_name}</Fact>}
              <Fact label={u !== 'L' ? 'Quy đổi · Hạn lưu' : 'Hạn lưu bồn'} className="col-span-2 sm:px-2.5 sm:py-0.5 sm:flex-[1.4_1_0%]" testid="batch-ratio-line">
                {u !== 'L' && (ratio != null ? <>1 KG = <b className="tabular-nums">{nfQty(ratio)}</b> L</> : <span className="text-red-600">chưa khai quy đổi</span>)}{u !== 'L' && ' · '}
                {(b.hold_hours ?? b.material?.tank_hold_hours) ? `${b.hold_hours ?? b.material?.tank_hold_hours} giờ` : <span className="font-normal text-slate-500">không hạn</span>}
              </Fact>
            </dl>
            {b.status === 'CANCELLED' && (b.cancel_reason || b.cancelled_by_name) && (
              <p className="mt-1 text-[11px] text-red-700" data-testid="cancel-reason"><span className="text-slate-500">Hủy mẻ:</span> {b.cancel_reason ?? ''}{b.cancelled_by_name ? ` · ${b.cancelled_by_name}` : ''}{b.cancelled_at ? ` · ${formatDateTime(b.cancelled_at)}` : ''}</p>
            )}
          </div>
          <div className="2xl:hidden empty:hidden" data-testid="batch-dich-row">{dichLine}</div>
          {strict && b.status !== 'CANCELLED' && <FlowStrip steps={flowSteps} short={actions.some(a => a.primary && !a.mobileHidden)} />}
          {open && b.label_ver > 0 && !b.label_at && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-1.5 text-xs text-amber-800 flex items-center gap-1.5 flex-wrap">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" /><span>Mã lô đã đổi — tem pallet in trước đó mất hiệu lực.</span>
              {P('print_label') && <button type="button" className="underline font-semibold" onClick={() => setLabelOpen(true)}>In lại tem</button>}
            </div>
          )}
          {open && noForms && <NoProcessFormNotice canConfigure={P('configure')} text="Chưa có mẫu phiếu theo dõi nào đang dùng: mẻ này không ghi được phiếu." />}
          {err && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-1.5 text-xs text-red-700">{err}</div>}
          {b.qa_status === 'REJECTED' && inTank > 0 && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-1.5 text-xs text-red-700 flex items-center gap-1.5 flex-wrap">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>Lô bị QA loại còn <b className="tabular-nums">{nfQty(inTank)} L</b> trong bồn — bồn đó không rút cho đóng gói được cho tới khi xả bỏ.</span>
              {canSeeTanks && <button type="button" className="underline font-semibold" onClick={() => navigate('/wms/production/tanks')}>Mở màn Bồn</button>}
            </div>
          )}
        </div>
        {pinnedBatches.length > 0 && (
          <PinnedTabsBar>
            {pinnedBatches.map(pb => (
              <PinnedTab key={pb.id} label={pb.code} dot={batchTabDot(pb.stage)} mark={stageTabMark(pb.stage)} current={pb.id === b.id}
                title={`${pb.code} · ${BATCH_STAGE[stageOf(pb.stage)].label}`}
                onClick={() => { if (pb.id !== b.id) navigate(`/wms/production/${pb.id}`) }} onClose={() => unpinBatch(pb.id)} />
            ))}
          </PinnedTabsBar>
        )}
        <SummaryBand tiles={[
          ...(hid ? [] : [nn ? { label: 'Mã đã cấp', value: listRows.length ? `${reqDone}/${listRows.length}` : '—', accent: listRows.length > 0 && reqDone < listRows.length,
            tip: 'Số mã đã cấp ít nhất một lần / số mã trong danh sách của mẻ. Không định mức: đủ / thiếu đối chiếu với phiếu chế biến giấy' }
          : { label: 'NVL đã đủ', value: reqRows.length ? `${reqDone}/${reqRows.length}` : '—', accent: reqRows.length > 0 && reqDone < reqRows.length,
            tip: reqRows.length ? 'Số nguyên liệu đã cấp đủ (trong mức lệch cho phép) / tổng số nguyên liệu trên phiếu của mẻ' : 'Mẻ chưa có phiếu nguyên liệu (mã bán thành phẩm chưa có công thức)' }]),
          ...(offTol ? [{ label: 'Lệch mức', value: offTol.toLocaleString('vi-VN'), accent: true, tip: 'Số nguyên liệu cấp ngoài mức lệch cho phép (tô đỏ — vẫn cho cấp)' }] : []),
          ...(hid ? [] : [{ label: 'Lần cấp', value: live.length.toLocaleString('vi-VN'), tip: `${rmMats} mã nguyên liệu đã cấp vào mẻ (không tính dòng đã hủy)` }]),
          { label: `${byQa ? 'Lượng mẻ' : 'Kế hoạch'} (${u})`, value: b.planned_qty != null ? nfQty(b.planned_qty) : '—' },
          ...(u !== 'L' ? [{ label: 'Vào bồn (L)', value: plannedL != null ? nfQty(plannedL) : '—', tip: 'Lượng kế hoạch × quy đổi 1 KG = ? L của mẻ' }] : []),
          { label: 'Đã nạp (L)', danger: overFill > 0, value: overFill > 0 ? `${nfQty(filled)} · vượt ${nfQty(overFill)}` : nfQty(filled),
            tip: overFill > 0 ? `Đã nạp nhiều hơn kế hoạch ${nfQty(overFill)} L. Chỉ báo, không chặn — nếu ghi nhầm hai lần thì hủy nạp rồi nạp lại đúng số` : undefined },
          { label: 'Còn bồn (L)', value: nfQty(inTank) },
          { label: 'Đã đóng gói (L)', value: nfQty(drawn), tip: 'Phần của mẻ đã rút khỏi bồn cho các trang Sổ đóng gói (bồn nhiều mẻ ⇒ chia theo tỷ lệ)' },
        ]} mobilePairs />
        <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
          {hid ? (
            <p className="border-b border-slate-200 px-3 py-3 text-xs text-slate-600 sm:px-4" data-testid="nvl-hidden">
              <Lock className="mr-1 inline h-3.5 w-3.5 text-slate-400" />{b.closed_at
                ? <>Phiếu đã đóng — nguyên liệu của mẻ chỉ hiện cho người có quyền "Xem phiếu mẻ đã đóng".{b.hide_hours ? ` Sau ${b.hide_hours} giờ kể từ lúc đóng, cả phiếu này sẽ ẩn.` : ''}</>
                : 'Nguyên liệu của mẻ chỉ hiện cho người cấp, lập, duyệt phiếu.'}
            </p>
          ) : (<>
          <div className={`px-3 sm:px-4 bg-slate-100 border-b border-slate-200 flex items-center gap-1.5 py-1`}>
            <span className="h-3.5 w-1 rounded-full bg-sky-500" />
            {/* điện thoại: tiêu đề + hai nút trên MỘT hàng (27/11 — "xem được càng nhiều thông tin table càng tốt") ⇒ chữ ngắn, không xuống dòng */}
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-600 whitespace-nowrap"><span className="sm:hidden">Nguyên liệu</span><span className="hidden sm:inline">Nguyên liệu của mẻ</span></h2>
            {b.qa_qty && <span className={`${offTotal ? 'hidden sm:inline' : ''} rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 whitespace-nowrap`} data-testid="qa-qty-note" title="QA nhập số lượng từng mã lúc lập mẻ. Phải cấp đúng số này: cấp dư bị chặn, còn thiếu thì chưa nạp bồn được">QA nhập số</span>}
            {open && hasFill && (P('consume') || P('reverse')) && <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 whitespace-nowrap" data-testid="nvl-locked" title="Mẻ đã nạp BTP vào bồn — sổ nguyên liệu khóa: không cấp thêm, không hủy dòng cấp">Đã khóa</span>}
            {/* 28/12 lệch cặp tỷ lệ: KHÔNG dựng khung riêng (user: "trên đt nó sẽ chiếm chỗ") — chỉ một nút đếm ở đây, bấm thì bảng lọc còn các mã đó; số và nút thay nằm trên dòng của mã */}
            {offTotal > 0 && (
              <button type="button" onClick={() => setOffOnly(v => !v)} aria-pressed={offOnly} data-testid="ratio-off" data-off={ratioOff.size} data-missing={ratioMiss.length}
                title={[ratioOff.size ? `${ratioOff.size} mã khác số theo tỷ lệ` : '', ratioMiss.length ? `${ratioMiss.length} mã theo tỷ lệ ${MISSING_TEXT}` : ''].filter(Boolean).join(' · ')}
                className={`${takeRatio && ratioOff.size && !offOnly ? 'hidden sm:inline-flex' : 'inline-flex'} h-7 items-center gap-1 whitespace-nowrap rounded-md border px-2 text-[11px] font-semibold ${offOnly ? 'border-amber-500 bg-amber-100 text-amber-900' : 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'}`}>
                {offOnly ? <>Xem đủ {board.length} mã</> : <>{offTotal}<span className="hidden sm:inline"> mã</span> lệch<span className="hidden sm:inline"> tỷ lệ</span></>}
              </button>
            )}
            {takeRatio && ratioOff.size > 0 && (
              <button type="button" onClick={() => takeRatio()} disabled={setReqs.isPending} data-testid="ratio-take-all" title="Đổi mọi mã đang lệch sang số theo tỷ lệ (hỏi xác nhận trước khi ghi)"
                className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md border border-amber-400 bg-amber-200 px-2 text-[11px] font-semibold text-amber-950 hover:bg-amber-300 disabled:opacity-50">
                {setReqs.isPending ? 'Đang lưu…' : <>Lấy hết <span className="hidden sm:inline">số </span>tỷ lệ ({ratioOff.size})</>}
              </button>
            )}
            {/* như "Xem pallet" của Xuất kho: mở / thu MỌI dòng đã cấp — nút ở ngay thanh của khối, không nằm trong ⋮ (user 18/11) */}
            <div className="ml-auto flex items-center gap-1.5 shrink-0">
            {consByMat.size > 0 && (
              <button type="button" onClick={() => setOpenMats(anyOpen ? new Set() : new Set(consByMat.keys()))} aria-expanded={anyOpen} data-testid="expand-all"
                title={anyOpen ? 'Thu gọn danh sách tem / lô đã cấp' : 'Mở danh sách tem / lô đã cấp của mọi nguyên liệu'}
                className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-800">
                <ChevronDown className={`h-3.5 w-3.5 transition-transform ${anyOpen ? 'rotate-180' : ''}`} />{anyOpen ? 'Thu gọn' : <><span className="hidden sm:inline">Xem tem đã cấp · </span><span className="sm:hidden">Tem · </span>{temTotal}</>}
              </button>
            )}
            {/* TOÀN CẢNH MẺ (27/11, user): chỉ thông số cơ bản + mã · đã cấp — đối chiếu phiếu chế biến cầm trên tay */}
            {board.length > 0 && (
              <button type="button" onClick={() => setOverviewOpen(true)} data-testid="batch-overview-open"
                title="Mở rộng — xem toàn cảnh mẻ: thông số cơ bản, mã và số đã cấp (đối chiếu phiếu chế biến giấy)"
                className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-800">
                <Maximize2 className="h-3.5 w-3.5" /><span className={takeRatio && ratioOff.size > 0 && consByMat.size > 0 ? 'hidden sm:inline' : ''}>Mở rộng</span>
              </button>
            )}
            </div>
          </div>
          <ExpiryApprovalsBlock b={b} canDecide={open && !hasFill && can(perms, 'production', 'approve_expired')} />
          {/* ĐIỆN THOẠI: bảng thu nhỏ — nhãn cột in một lần, mỗi dòng mã · tên · ĐVT rồi chỉ CON SỐ (user 17/11 "hạn chế văn viết");
              nút Cấp thấy ngay, không phải cuộn ngang. Trạng thái bằng màu số: thiếu cam · đủ ✓ xanh · ngoài mức lệch đỏ. */}
          <div className="sm:hidden">
            {!board.length && <p className="px-3 py-3 text-xs text-slate-400">{open && nn ? 'Chưa có mã nào — ⋮ → "Sửa danh sách NVL".' : open ? 'Chưa có nguyên liệu — ⋮ → "Sửa định mức".' : 'Mẻ không có nguyên liệu nào.'}</p>}
            {board.length > 0 && <MobileNumHead cols={nn ? NN_MOBILE_COLS : MOBILE_BOARD_COLS} template={nn ? NN_MOBILE_TPL : MOBILE_BOARD_TPL} asideClass={canConsume ? 'w-16' : undefined} />}
            <div className="divide-y divide-slate-100">
              {rows.map(r => {
                const st = stOf(r)
                const outside = st.state === 'extra' || st.state === 'removed'
                const done = st.state === 'ok' || st.state === 'over'
                const noStock = Number(r.available) <= 0
                const short = !outside && !done && st.need > Number(r.available)
                const byScan = Number(r.tem_pallets) > 0
                const dash = <span className="font-normal text-slate-300">—</span>
                const changed = !outside && r.standard != null && Math.abs(Number(r.required) - Number(r.standard)) > 0.0005
                const consRows = consByMat.get(r.material_id) ?? []
                const exp = openMats.has(r.material_id) && consRows.length > 0
                return (
                  <div key={r.material_id} data-board-row={r.material_id}>
                  <MobileNumRow className={`${r.removed ? 'opacity-60' : ''} ${exp ? 'bg-sky-50' : ''}`} template={nn ? NN_MOBILE_TPL : MOBILE_BOARD_TPL} asideClass={canConsume ? 'w-16' : undefined}
                    head={<>
                      <span className={`font-mono font-semibold shrink-0 ${r.removed ? 'line-through' : ''}`}>{r.material_code}</span>
                      <span className={`truncate text-slate-600 ${r.removed ? 'line-through' : ''}`} title={r.change_reason ?? undefined}>{r.material_name ?? ''}</span>
                      {r.removed && <span className="shrink-0"><StatusBadge tone="slate" title={changeTip(r)}>Đã bỏ{r.replaced_by_code ? ` → ${r.replaced_by_code}` : ''}</StatusBadge></span>}
                      {!nn && st.state === 'extra' && <span className="shrink-0"><StatusBadge tone="slate">Ngoài phiếu</StatusBadge></span>}
                      {ratioOff.has(r.material_id) && <span className="shrink-0 text-[10px] font-semibold text-amber-700" data-board-ratio={r.material_code}>{takeRatio
                        ? <TakeBtn code={r.material_code} want={tl.calc.get(r.material_id)!} withNumber disabled={setReqs.isPending} onClick={() => takeRatio(r.material_id)} /> : <>tỷ lệ {nfq(tl.calc.get(r.material_id)!)}</>}</span>}
                      {nn && !r.removed && !r.listed && <span className="shrink-0"><StatusBadge tone="red">Ngoài danh sách</StatusBadge></span>}
                      {!nn && !outside && r.standard == null && <span className="shrink-0 text-[10px] text-blue-700" title={changeTip(r)}>{r.replaces_code ? `thay ${r.replaces_code}` : 'thêm'}</span>}
                      {consRows.length > 0 && (
                        <button type="button" onClick={() => toggleMat(r.material_id)} aria-expanded={exp} aria-label={`${exp ? 'Thu gọn' : 'Xem'} tem đã cấp ${r.material_code}`}
                          className="shrink-0 inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-1 min-h-[1.5rem] text-[10px] text-slate-600">
                          {exp ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}{consumedNoun(consRows)}
                        </button>
                      )}
                      <span className="ml-auto shrink-0 font-mono text-[10px] text-slate-400">{matUnitCode(r)}</span>
                    </>}
                    cells={nn ? [
                      Number(r.consumed) > 0 ? <MesQty qty={Number(r.consumed)} mat={r} /> : dash,
                      r.removed ? dash : <><button type="button" onClick={() => setStockMat(r.material_id)} aria-label={`Xem tồn ${r.material_code} theo %Date`}
                        className="underline decoration-dotted underline-offset-2 font-normal text-slate-500" title="Xem tồn theo %Date">{qtyNum(Math.max(Number(r.available), 0), r)}</button>
                        <QtyPackHintLine qty={Math.max(Number(r.available), 0)} mat={r} /></>,
                    ] : [
                      r.removed ? <s className="font-normal text-slate-400">{r.standard != null ? qtyNum(Number(r.standard), r) : '—'}</s>
                        : st.state === 'extra' ? dash
                        : <>{ratioOff.has(r.material_id) ? <OffQty want={tl.calc.get(r.material_id)!}>{qtyNum(Number(r.required), r)}</OffQty> : qtyNum(Number(r.required), r)}{changed && <span className="ml-1 text-[10px] font-normal text-amber-700" title={changeTip(r)}>gốc {qtyNum(Number(r.standard), r)}</span>}<QtyPackHintLine qty={Number(r.required)} mat={r} /></>,
                      Number(r.consumed) > 0 ? <span className={st.outOfTol ? 'text-red-600' : done ? 'text-green-700' : ''}><MesQty qty={Number(r.consumed)} mat={r} /></span> : dash,
                      outside ? dash
                        : st.state === 'ok' ? <Check className="inline h-3.5 w-3.5 text-green-600" aria-label="Đủ" />
                        : st.state === 'over' ? <span className="text-red-600" title={r.tol_pct != null ? `Mức lệch cho phép ±${nfq(r.tol_pct)}%` : 'Vượt yêu cầu'}>{r.tol_pct != null ? devLabel(st.devPct) : `+${qtyNum(Number(r.consumed) - Number(r.required), r)}`}</span>
                        : <span className={st.outOfTol ? 'text-red-600' : 'text-amber-700'}><MesQty qty={st.need} mat={r} /></span>,
                      r.removed ? dash : <><button type="button" onClick={() => setStockMat(r.material_id)} aria-label={`Xem tồn ${r.material_code} theo %Date`}
                        className={`underline decoration-dotted underline-offset-2 ${short ? 'text-red-600' : 'font-normal text-slate-500'}`} title={short ? 'Tồn ở kho chế biến không đủ phần còn thiếu — bấm xem tồn theo %Date' : 'Xem tồn theo %Date'}>{qtyNum(Math.max(Number(r.available), 0), r)}</button>
                        <QtyPackHintLine qty={Math.max(Number(r.available), 0)} mat={r} /></>,
                    ]}
                    aside={canConsume && !r.removed && giveState(r) !== 'none' ? (
                      <button type="button" onClick={() => openConsume(r.material_id, noStock)} aria-label={`Cấp ${r.material_code}`}
                        className={`touch-target inline-flex items-center gap-1 rounded border px-2.5 py-1.5 text-xs ${giveState(r) === 'more' ? 'border-slate-200 bg-white text-slate-500' : 'border-blue-200 bg-blue-50 text-blue-700'} ${noStock ? 'opacity-60' : ''}`}>
                        {byScan ? <ScanIcon className="h-4 w-4" /> : <Plus className="h-4 w-4" />}Cấp
                      </button>
                    ) : null} />
                  {exp && <div className="ml-4 mr-3 mt-1 mb-2 pl-2.5 border-l-2 border-sky-300" data-board-expand={r.material_id}><ConsumedTems rows={consRows} mat={r} bands={bands} /></div>}
                  </div>
                )
              })}
              {ratioMiss.map(n => (
                <div key={n.material_id} className="flex items-center gap-2 px-3 py-1.5 text-xs text-slate-500" data-ratio-missing={n.code}>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex min-w-0 items-center gap-1.5"><span className="shrink-0 font-mono font-semibold">{n.code}</span><span className="truncate">{n.name ?? ''}</span><span className="ml-auto shrink-0 font-mono text-[10px] text-slate-400">{unitCode(n.unit)}</span></div>
                    <div className="text-[11px] text-amber-700">{MISSING_TEXT} · tỷ lệ <b className="tabular-nums">{nfq(n.want)}</b></div>
                  </div>
                  {takeRatio && <AddBtn code={n.code} want={n.want} disabled={setReqs.isPending} onClick={() => takeRatio(n.material_id)} className="w-16 text-xs" />}
                </div>
              ))}
            </div>
          </div>
          <div className="hidden sm:block">
          <ResizableTable key={nn ? 'nn' : withRatio ? 'ratio' : 'norm'} storageKey={nn ? 'production_batch_board_nn_cols_v1' : withRatio ? 'production_batch_board_ratio_cols_v2' : 'production_batch_board_cols_v2'} cols={boardCols}>
            <TableBody>
              {!board.length && (
                <TableEmptyRow colSpan={boardCols.length}>
                  {open && nn ? 'Chưa có mã nào — ⋮ → "Sửa danh sách NVL".' : open ? 'Chưa có nguyên liệu — ⋮ → "Sửa định mức".' : 'Mẻ không có nguyên liệu nào.'}
                </TableEmptyRow>
              )}
              {rows.map(r => {
                const st = stOf(r)
                const need = st.need
                const extra = st.state === 'extra' || st.state === 'removed'
                const done = st.state === 'ok' || st.state === 'over'
                const started = Number(r.consumed) > 0
                const noStock = Number(r.available) <= 0
                const byScan = Number(r.tem_pallets) > 0
                const consRows = consByMat.get(r.material_id) ?? []
                const exp = openMats.has(r.material_id) && consRows.length > 0
                return (
                  <Fragment key={r.material_id}>
                  <TableRow data-board-row={r.material_id} className={`${r.removed ? 'text-slate-400' : nn ? '' : done ? rowText('full') : started ? rowText('inProgress') : ''} ${exp ? 'bg-sky-50 hover:bg-sky-50' : ''}`}>
                    <TableCell className={`${TD} sticky left-0 z-10 ${exp ? 'bg-sky-50' : 'bg-white'} truncate ${r.removed ? 'line-through' : ''}`} title={[r.material_name, r.note, r.replaces_code ? `thay cho ${r.replaces_code}` : null].filter(Boolean).join(' · ')}>
                      <div className="truncate"><span className="font-mono font-semibold">{r.material_code}</span> {r.material_name ?? ''}</div>
                      {consRows.length > 0 && (
                        <button type="button" onClick={() => toggleMat(r.material_id)} aria-expanded={exp} aria-label={`${exp ? 'Thu gọn' : 'Xem'} tem đã cấp ${r.material_code}`}
                          className="mt-0.5 inline-flex items-center gap-0.5 rounded px-0.5 -ml-0.5 text-[10px] text-slate-500 hover:bg-blue-50 hover:text-blue-700">
                          {exp ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}{consumedNoun(consRows)}
                        </button>
                      )}
                    </TableCell>
                    <TableCell className={`${TD} font-mono text-slate-500`}>{matUnitCode(r)}</TableCell>
                    {!nn && <TableCell className={NUM} title={changeTip(r)}>{r.removed ? reqNote(r) : extra ? <span className="text-slate-300 font-normal">—</span> : <>{ratioOff.has(r.material_id) ? <OffQty want={tl.calc.get(r.material_id)!}>{qtyNum(Number(r.required), r)}</OffQty> : qtyNum(Number(r.required), r)}{reqNote(r)}<QtyPackHintLine qty={Number(r.required)} mat={r} /></>}</TableCell>}
                    {withRatio && !nn && (() => { const v = r.removed ? null : tl.calc.get(r.material_id), offR = ratioOff.has(r.material_id); return (
                      <TableCell className={`${NUM} ${offR ? 'text-amber-700' : 'font-normal text-slate-500'}`} data-board-ratio={r.material_code} title={offR ? 'Số trên phiếu đang khác số theo cặp tỷ lệ' : undefined}>
                        <span className="inline-flex items-center justify-end gap-1.5">{v == null ? <span className="font-normal text-slate-300">—</span> : qtyNum(v, r)}
                          {offR && v != null && takeRatio && <TakeBtn code={r.material_code} want={v} disabled={setReqs.isPending} onClick={() => takeRatio(r.material_id)} />}</span></TableCell>) })()}
                    <TableCell className={`${NUM} ${st.outOfTol ? 'text-red-600' : ''}`}>{started ? <MesQty qty={Number(r.consumed)} mat={r} /> : <span className="text-slate-300 font-normal">—</span>}</TableCell>
                    {!nn && <TableCell className={`${NUM} ${need > 0 ? 'text-amber-700' : ''}`}>{need > 0 ? <MesQty qty={need} mat={r} /> : <span className="text-slate-300 font-normal">—</span>}</TableCell>}
                    <TableCell className={`${NUM} ${!done && need > Number(r.available) ? 'text-red-600' : ''}`} title={!done && need > Number(r.available) ? 'Tồn ở kho chế biến không đủ phần còn thiếu — chuyển thêm hàng sang kho chế biến' : undefined}>
                      <button type="button" onClick={() => setStockMat(r.material_id)} aria-label={`Xem tồn ${r.material_code} theo %Date`} title="Xem tồn theo %Date — vị trí, HSD, từng tem"
                        className="inline-flex items-center gap-1 rounded px-1 -mr-1 hover:bg-blue-50 hover:text-blue-700">
                        <Search className="h-3 w-3 text-slate-400" />{qtyNum(Math.max(Number(r.available), 0), r)}
                      </button>
                      <QtyPackHintLine qty={Math.max(Number(r.available), 0)} mat={r} />
                    </TableCell>
                    <TableCell className={TD}>{noStock ? <span className="text-slate-300">—</span> : byScan ? <StatusBadge tone="sky">Quét tem</StatusBadge> : <StatusBadge tone="purple">Chọn lô</StatusBadge>}</TableCell>
                    <TableCell className={TD}>{statusBadge(r)}</TableCell>
                    <TableCell className={`${TD} sticky right-0 z-10 ${exp ? 'bg-sky-50' : 'bg-white'} text-right`}>
                      {canConsume && !r.removed && giveState(r) !== 'none' && (
                        <button type="button" onClick={() => openConsume(r.material_id, noStock)}
                          className={`touch-target inline-flex items-center gap-1 rounded border px-2 py-1 ${giveState(r) === 'more' ? 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50' : 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'} ${noStock ? 'opacity-60' : ''}`}
                          title={noStock ? 'Lần tải trước kho chế biến hết mã này — bấm để kiểm lại (hàng vừa chuyển sang vẫn cấp được)' : byScan ? 'Quét tem để cấp nguyên liệu này' : 'Chọn lô để cấp nguyên liệu này (hàng không có tem)'}>
                          {byScan ? <ScanIcon className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}Cấp
                        </button>
                      )}
                    </TableCell>
                  </TableRow>
                  {exp && (
                    <TableRow className="hover:bg-transparent" data-board-expand={r.material_id}>
                      <TableCell colSpan={boardCols.length} className="p-0 border-b border-slate-100">
                        <div className="sticky left-0 w-fit ml-4 my-1 pl-3 pr-3 py-1 border-l-2 border-sky-300"><ConsumedTems rows={consRows} mat={r} bands={bands} /></div>
                      </TableCell>
                    </TableRow>
                  )}
                  </Fragment>
                )
              })}
              {ratioMiss.map(n => (
                <TableRow key={n.material_id} className="text-slate-500" data-ratio-missing={n.code}>
                  <TableCell className={`${TD} sticky left-0 z-10 bg-white truncate`} title={n.name ?? ''}><span className="font-mono font-semibold">{n.code}</span> {n.name ?? ''}</TableCell>
                  <TableCell className={`${TD} font-mono`}>{unitCode(n.unit)}</TableCell>
                  <TableCell className={`${NUM} text-slate-300`}>—</TableCell>
                  <TableCell className={`${NUM} text-amber-700`}><span className="inline-flex items-center justify-end gap-1.5">{nfq(n.want)}{takeRatio && <AddBtn code={n.code} want={n.want} disabled={setReqs.isPending} onClick={() => takeRatio(n.material_id)} />}</span></TableCell>
                  <TableCell colSpan={boardCols.length - 4} className={`${TD} text-amber-700`}>{MISSING_TEXT}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </ResizableTable>
          </div>
          </>)}

          {/* PHIẾU THEO DÕI — thay phiếu giấy; danh sách = mẫu đang dùng (Cài đặt MES) + mẫu đã ngưng mà mẻ này đã có phiếu */}
          <CollapseSection className="mt-3" defaultOpen={false} testid="sec-forms" title="Phiếu theo dõi" badge={batchForms.length ? `${batchForms.filter(d => closedForms.has(d.code)).length}/${batchForms.length} đã đóng` : undefined}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-3">
            {!processForms.length && <p className="text-[11px] text-slate-400">Chưa có mẫu phiếu — khai ở Cài đặt MES → Mẫu phiếu theo dõi.</p>}
            {batchForms.map(d => {
              const k = d.code
              const lg = (b.process_logs ?? []).find(l => l.form === k)
              const pr = formProgress(lg?.blocks ?? d.blocks, lg?.data)
              const confirmed = !!lg?.confirmed_at
              const canWriteLog = open && P('process_log') && !confirmed
              const doneActs = pr.actions.filter(f => String(lg?.data?.[f.key] ?? '').trim())
              return (
                <div key={k} data-form={k} data-state={confirmed ? 'confirmed' : pr.state}
                  className={`rounded-lg border px-3 py-2 space-y-1.5 ${confirmed || pr.state === 'done' ? 'border-green-200 bg-green-50/40' : pr.state === 'progress' ? 'border-amber-200 bg-amber-50/30' : 'border-slate-200'}`}>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => setLogForm(k)} className="text-xs font-semibold text-slate-800 flex-1 min-w-0 truncate text-left hover:underline">{d.title}</button>
                    {confirmed ? <StatusBadge tone="green">Đã đóng phiếu</StatusBadge> : pr.state === 'done' ? <StatusBadge tone="green">Đã ghi đủ</StatusBadge>
                      : pr.state === 'progress' ? <StatusBadge tone="amber">Đang ghi</StatusBadge> : <StatusBadge tone="slate">Chưa ghi</StatusBadge>}
                  </div>
                  {doneActs.length > 0 && (
                    <p className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500">
                      {doneActs.slice(-4).map(f => {
                        const st = lg?.stamps?.[f.key]
                        return <span key={f.key} className="inline-flex items-center gap-0.5 max-w-full" title={st ? `${st.by ?? ''}${st.edited_by ? ` · sửa bởi ${st.edited_by}` : ''}` : undefined}>
                          <Check className="h-3 w-3 text-green-600 shrink-0" /><span className="truncate max-w-[9rem]">{f.label}</span> <b className="tabular-nums text-slate-700">{lg?.data?.[f.key]}</b></span>
                      })}
                    </p>
                  )}
                  <div className="flex items-center gap-1.5 min-w-0">
                    {/* MỘT nút (user 18/11): chưa ghi ⇒ "Bắt đầu" ghi giờ bắt đầu (giờ máy chủ) rồi mở phiếu; đã ghi ⇒ mở phiếu, trong phiếu bấm từng ô */}
                    {!lg && canWriteLog
                      ? <button type="button" disabled={logStart.isPending} onClick={() => void openLog(k, true)} data-start-form={k}
                          title={pr.actions[0] ? `Ghi "${pr.actions[0].label}" = giờ hiện tại rồi mở phiếu` : 'Mở phiếu để ghi'}
                          className="touch-target inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60 shrink-0">
                          <Play className="h-3.5 w-3.5" />Bắt đầu
                        </button>
                      : <button type="button" onClick={() => setLogForm(k)} data-open-form={k}
                          className={`touch-target inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs shrink-0 ${canWriteLog ? 'border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 font-semibold' : 'border border-slate-200 text-slate-700 hover:bg-slate-50'}`}>
                          <FileText className="h-3.5 w-3.5" />{canWriteLog ? 'Mở phiếu' : 'Xem phiếu'}
                        </button>}
                    {d.optional && !lg && canEditForms && (
                      <button type="button" disabled={setForms.isPending} onClick={() => void dropForm(k, d.short)} title="Bỏ phiếu bổ sung này khỏi mẻ"
                        className="touch-target inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-slate-500 hover:bg-red-50 hover:text-red-600 shrink-0 disabled:opacity-60">
                        <XCircle className="h-3.5 w-3.5" />Bỏ
                      </button>
                    )}
                    <span className="ml-auto shrink-0 text-[10px] text-slate-400 tabular-nums">{d.optional ? 'bổ sung · ' : ''}{pr.actions.length ? `${pr.done}/${pr.actions.length} mốc` : ''}{pr.requiredMissing.length ? ` · còn ${pr.requiredMissing.length} ô bắt buộc` : ''}{lg?.blocks ? ' · sửa riêng' : ''}</span>
                  </div>
                </div>
              )
            })}
            {canEditForms && addableForms.map(d => (
              <button key={d.code} type="button" disabled={setForms.isPending} onClick={() => void doForms([...(b.extra_forms ?? []), d.code])} data-add-form={d.code}
                title={`Thêm phiếu bổ sung "${d.title}" cho mẻ này`}
                className="touch-target rounded-lg border border-dashed border-slate-300 px-3 py-2 text-xs text-slate-600 hover:bg-slate-50 inline-flex items-center gap-1.5 disabled:opacity-60">
                <Plus className="h-3.5 w-3.5 shrink-0" /><span className="truncate">Thêm phiếu {d.short}</span>
              </button>
            ))}
          </div>
          </CollapseSection>
          {!hid && <CollapseSection defaultOpen={false} testid="sec-rm-log" title="Nhật ký cấp nguyên liệu" badge={`${live.length} dòng${b.consumption.length > live.length ? ` · ${b.consumption.length - live.length} đã hủy` : ''}`}>

          <div className="px-3 py-1.5 sm:px-4 sm:py-2 bg-slate-100 border-y border-slate-200 flex items-center gap-1.5">
            <span className="h-3.5 w-1 rounded-full bg-sky-500" />
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-600">Nhật ký cấp nguyên liệu</h2>
            <span className="text-[11px] text-slate-400">{live.length} dòng{b.consumption.length > live.length ? ` · ${b.consumption.length - live.length} dòng đã hủy` : ''}</span>
          </div>
          <ResizableTable storageKey="production_batch_rm_cols_v3" cols={RM_COLS}>
            <TableBody>
              {!b.consumption.length && <TableEmptyRow colSpan={RM_COLS.length}>{open ? 'Chưa cấp nguyên liệu nào.' : 'Mẻ không có lần cấp nguyên liệu nào.'}</TableEmptyRow>}
              {b.consumption.map(c => {
                const gone = !!c.reversed_at
                return (
                  <TableRow key={c.id} className={gone ? `${rowText('completed')} opacity-70` : ''} title={gone ? `Hủy: ${c.reversed_by_name ?? ''} · ${c.reverse_reason ?? ''}` : undefined}>
                    <TableCell className={`${TD} sticky left-0 z-10 bg-white truncate`} title={c.material?.short_name ?? ''}><span className="font-mono font-semibold">{c.material?.material_code}</span> {c.material?.short_name ?? ''}</TableCell>
                    <TableCell className={NUM}><MesQty qty={Number(c.qty)} mat={c.material} /></TableCell>
                    <TableCell className={`${TD} font-mono text-slate-500`}>{matUnitCode(c.material)}</TableCell>
                    <TableCell className={`${TD} font-mono truncate`} title={c.pallet_code}>{c.pallet_code}</TableCell>
                    <TableCell className={`${TD} tabular-nums`}>{c.production_date ? formatDate(c.production_date) : <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className={`${TD} font-mono`}>{c.batch_lot ?? <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className={TD}>{gone ? <StatusBadge tone="slate">Đã hủy</StatusBadge> : <StatusBadge tone={c.source === 'SCAN' ? 'sky' : 'purple'}>{c.source === 'SCAN' ? 'Quét tem' : 'Theo lô'}</StatusBadge>}
                      {/* lấy khác thứ tự luân chuyển (17/11) — như cột "Thứ tự lấy" của Lịch sử quét xuất */}
                      {!gone && c.expiry_approval_id && <span className="ml-1"><StatusBadge tone="red" title="Nguyên liệu quá HSD — QA đã duyệt cho dùng vào mẻ này (xem mục NVL hết hạn)">Hết hạn · QA duyệt</StatusBadge></span>}
                      {gone && c.block && <span className="ml-1"><StatusBadge tone="amber" title={c.block.open > 0 ? `Phần không tái dùng được — vẫn trong tồn sổ, chặn không cấp / xuất được; còn ${qtyCode(c.block.open, c.material)} chờ điều chỉnh` : 'Phần chặn đã xử lý (xóa khỏi tồn / bỏ chặn)'}>Chặn {qtyCode(c.block.qty, c.material)}</StatusBadge></span>}
                      {!gone && c.rotation_violation && <span className="ml-1"><StatusBadge tone="amber" title={`Còn ${c.rotation_principle ?? ''} ${c.rotation_best_date ? formatDate(c.rotation_best_date) : ''} phải dùng trước${c.rotation_override_reason ? ` · lý do: ${rotationReasonLabel(c.rotation_override_reason)}` : ''}`}>Sai thứ tự</StatusBadge></span>}
                    </TableCell>
                    <TableCell className={`${TD} tabular-nums`}>{formatDateTime(c.created_at)}</TableCell>
                    <TableCell className={`${TD} truncate`}>{c.created_by_name ?? '—'}</TableCell>
                    <TableCell className={`${TD} sticky right-0 z-10 bg-white text-right`}>
                      {canReverse && !gone && (
                        <button type="button" onClick={e => { e.stopPropagation(); setRevLine(c) }} aria-label={`Hủy dòng cấp ${c.pallet_code}`}
                          className="touch-target px-1.5 py-1 rounded text-slate-500 hover:text-red-600 hover:bg-red-50" title="Hủy dòng cấp: hoàn về đúng tem / lô (phần không tái dùng được thì chặn)">
                          <Undo2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </ResizableTable>
          </CollapseSection>}
          <CollapseSection defaultOpen={false} testid="sec-lots" title="Ra bồn" badge={`${b.lots.length} lần vào bồn`}>
            {!!b.route_steps?.length && <p className="px-3 sm:px-4 py-1 text-[11px] text-slate-500">Đường đi: {b.route_steps.join(' → ')} → Rót</p>}
          <ResizableTable storageKey="production_batch_lot_cols_v2" cols={LOT_COLS}>
            <TableBody>
              {!b.lots.length && <TableEmptyRow colSpan={LOT_COLS.length}>Chưa nạp bồn nào.</TableEmptyRow>}
              {b.lots.map(l => {
                const expired = !!l.expires_at && Date.parse(l.expires_at) < Date.now() && l.status === 'ACTIVE'
                return (
                  <TableRow key={l.id} className={l.status === 'EMPTY' ? rowText('full') : ''}>
                    <TableCell className={`${TD} sticky left-0 z-10 bg-white font-mono font-semibold`}>{l.tank?.code ?? '—'}</TableCell>
                    <TableCell className={`${TD} truncate`} title={l.step ?? undefined}>{l.step ? <>{l.step}{l.final && l.status === 'ACTIVE' ? <span className="text-emerald-700"> · chặng cuối</span> : null}</> : <span className="text-slate-300">—</span>}</TableCell>
                    <TableCell className={NUM}>{nfQty(l.qty_in)} <span className="text-slate-400 font-normal">{l.tank?.unit}</span></TableCell>
                    <TableCell className={NUM}>{nfQty(l.qty_remaining)} <span className="text-slate-400 font-normal">{l.tank?.unit}</span></TableCell>
                    <TableCell className={`${TD} tabular-nums`}>{formatDateTime(l.filled_at)}</TableCell>
                    <TableCell className={`${TD} tabular-nums ${expired ? 'text-red-600 font-semibold' : ''}`}>{l.expires_at ? formatDateTime(l.expires_at) : <span className="text-slate-300">không giới hạn</span>}</TableCell>
                    <TableCell className={TD}>{l.status !== 'ACTIVE' || !l.qa_status ? <span className="text-slate-300">—</span> : l.qa_status === 'RELEASED' ? <StatusBadge tone="green">Đạt</StatusBadge> : l.qa_status === 'REJECTED' ? <StatusBadge tone="red">Không đạt</StatusBadge> : <StatusBadge tone="amber">Chờ QA</StatusBadge>}</TableCell>
                    <TableCell className={TD}>{l.status === 'ACTIVE' ? (expired ? <StatusBadge tone="red">Quá hạn lưu</StatusBadge> : <StatusBadge tone="green">Trong bồn</StatusBadge>) : <StatusBadge tone="slate">Đã hết</StatusBadge>}</TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </ResizableTable>
          </CollapseSection>
          <div>
            <CollapseSection defaultOpen={false} testid="sec-moves" title="Sổ nạp / rút của mẻ" badge={`${b.movements.length} dòng${b.fill_voids?.length ? ` · ${b.fill_voids.length} lần hủy` : ''}`}>
              {!!b.fill_voids?.length && (
                <ul className="px-3 sm:px-4 py-1.5 space-y-0.5 text-[11px] text-slate-600" data-testid="fill-voids">
                  {b.fill_voids.map(v => <li key={v.id}><span className="font-semibold text-red-700">{v.kind === 'TRANSFER' ? 'Hủy chuyển' : 'Hủy nạp'}</span> <span className="font-mono font-semibold">{v.kind === 'TRANSFER' ? `${v.from_tank?.code ?? '—'} → ` : ''}{v.tank?.code ?? '—'}</span> <span className="tabular-nums">{nfQty(v.qty)} L</span> · nạp {formatDateTime(v.filled_at)} {v.filled_by_name ?? ''} · hủy {formatDateTime(v.created_at)} {v.voided_by_name ?? ''} · {v.reason}</li>)}
                </ul>
              )}
              <ResizableTable storageKey="production_batch_move_cols_v1" cols={MOVE_COLS}>
                <TableBody>
                  {!b.movements.length && <TableEmptyRow colSpan={MOVE_COLS.length}>Chưa có thao tác bồn nào.</TableEmptyRow>}
                  {b.movements.map(m => (
                    <TableRow key={m.id}>
                      <TableCell className={`${TD} sticky left-0 z-10 bg-white tabular-nums`}>{formatDateTime(m.created_at)}</TableCell>
                      <TableCell className={TD}>{TANK_MOVE_VI[m.kind]}</TableCell>
                      <TableCell className={`${TD} font-mono`}>{m.tank?.code ?? '—'}</TableCell>
                      <TableCell className={NUM}>{m.qty > 0 ? '+' : ''}{nfQty(m.qty)}</TableCell>
                      <TableCell className={`${TD} truncate`}>{m.created_by_name ?? '—'}</TableCell>
                      <TableCell className={`${TD} truncate`} title={[m.reason, m.warning].filter(Boolean).join(' · ')}>
                        {m.reason ?? ''}{m.warning && <span className="text-amber-700">{m.reason ? ' · ' : ''}{m.warning}</span>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </ResizableTable>
            </CollapseSection>
          </div>
        </div>
      </div>
      {open && <ConsumeSheet open={consumeOpen} onClose={() => setConsumeOpen(false)} batch={b} focusId={focusId} />}
      <BatchOverviewSheet open={overviewOpen} onClose={() => setOverviewOpen(false)} b={b} rows={board} />
      {stockMat && (() => {
        const r = board.find(x => x.material_id === stockMat)
        return <MesStockDialog batchId={b.id} materialId={stockMat} mat={r ?? null}
          title={`${r?.material_code ?? ''} · ${r?.material_name ?? ''}`} onClose={() => setStockMat(null)} />
      })()}
      {open && <RequirementSheet open={reqOpen} onClose={() => setReqOpen(false)} batch={b} />}
      {logForm && processForms.some(d => d.code === logForm) && <ProcessLogSheet open onClose={() => setLogForm(null)} batch={b} def={processForms.find(d => d.code === logForm)!}
        canWrite={can(perms, 'production', 'process_log')} canConfirm={can(perms, 'production', 'qa_release')} canExport={can(perms, 'production', 'export')} />}
      <BatchFillSheet open={fillOpen} onClose={() => setFillOpen(false)} batchId={b.id} batchCode={b.batch_code} warehouseId={b.warehouse_id} unit="L"
        materialCode={b.material?.material_code ?? null} plannedL={plannedL} filledL={filled}
        fixedTankId={b.tank_id} fixedTankIds={b.tanks?.map(t => t.id)} blockers={g?.fill_blockers ?? []} />
      <BatchLabelSheet open={labelOpen} onClose={() => setLabelOpen(false)} batch={b} />
      <PourSheet open={pourOpen} onClose={() => setPourOpen(false)} warehouseId={b.warehouse_id} batchId={b.id} tankId={b.tank_id ?? ''}
        canScan={P('pour')} canFill={canFill} />
      <StageTanksSheet open={stageOpen} onClose={() => setStageOpen(false)} batch={b} P={P} />
      <UnfillSheet open={unfillOpen} onClose={() => setUnfillOpen(false)} batchId={b.id} batchCode={b.batch_code} qty={filled} />
      <BatchFormSheet open={editOpen} onClose={() => setEditOpen(false)} batch={b} />
      <BatchFormSheet open={dichOpen} onClose={() => setDichOpen(false)} dichFor={b} onSaved={nid => navigate(`/wms/production/${nid}`)} />
      <BatchFormSheet open={cloneOpen} onClose={() => setCloneOpen(false)} template={b}
        onSaved={nid => navigate(`/wms/production/${nid}`)} />
      <ReverseLineSheet line={revLine} onClose={() => setRevLine(null)} />
      <CancelBatchSheet open={cancelOpen} onClose={() => setCancelOpen(false)} batchId={b.id} batchCode={b.batch_code} lines={live} />
      {tankOps.node}
      <BatchBackSheet open={backOpen} onClose={() => setBackOpen(false)} batchCode={b.batch_code} items={backItems} />
      {confirmNode}
    </div>
  )
}

/** HUỶ NẠP BỒN — bắt buộc lý do; luật ở hàm DB mes_batch_unfill */
function UnfillSheet({ open, onClose, batchId, batchCode, qty }: { open: boolean; onClose: () => void; batchId: string; batchCode: string; qty: number }) {
  const mut = useUnfillBatch()
  const [reason, setReason] = useState('')
  const [err, setErr] = useState('')
  useEffect(() => { if (open) { setReason(''); setErr('') } }, [open])
  async function go() { setErr(''); try { await mut.mutateAsync({ id: batchId, reason: reason.trim() }); onClose() } catch (e) { setErr(apiMsg(e)) } }
  return (
    <FormSheet open={open} onClose={onClose} title={`Hủy nạp bồn — mẻ ${batchCode}`}
      description="Hủy ghi nhận nạp khi nạp nhầm / sai bồn và dịch còn nguyên trong bồn. Mẻ quay về bước trước: sửa được bồn, sổ nguyên liệu mở lại, tem pallet phải quét lại. Dịch đổ bỏ thật thì dùng Xả bỏ ở trang Bồn."
      footer={<>
        <Button variant="outline" size="sm" className="h-8" onClick={onClose}>Hủy</Button>
        <Button size="sm" variant="destructive" className="h-8" disabled={reason.trim().length < 3 || mut.isPending} onClick={() => void go()} data-testid="unfill-save">{mut.isPending ? 'Đang hủy…' : 'Hủy nạp bồn'}</Button>
      </>}>
      <div className="space-y-3" data-testid="unfill-sheet">
        {err && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" data-testid="unfill-error">{err}</div>}
        <p className="text-xs text-slate-700">Gỡ <b className="tabular-nums">{nfQty(qty)} L</b> đã nạp khỏi sổ bồn.</p>
        <div><Label className="text-xs">Lý do <span className="text-red-500">*</span></Label>
          <Input value={reason} onChange={e => setReason(e.target.value)} maxLength={500} placeholder="vd nạp nhầm bồn" aria-label="Lý do hủy nạp" className="h-9 sm:h-8 text-xs mt-0.5" data-testid="unfill-reason" /></div>
      </div>
    </FormSheet>
  )
}

// ── NVL HẾT HẠN của mẻ (user chốt 17/11 "chặn và cho qua khi QA duyệt"): yêu cầu người cấp gửi + quyết định của QA ──
// QA (quyền production.approve_expired) duyệt / từ chối kèm căn cứ ngay tại đây; người cấp thấy kết quả tức thì trong form cấp (realtime).
/** Nội dung nút ⓘ cạnh mã lô: ai mở, ai duyệt, QA bồn, kho, ghi chú — không chiếm chỗ của bảng nguyên liệu */
function BatchPeople({ b, byQa }: { b: BatchDetail; byQa: boolean }) {
  const who = (name: string | null | undefined, at: string | null | undefined, extra?: string | null) => at
    ? <>{name ?? '—'} · {formatDateTime(at)}{extra ? ` · ${extra}` : ''}</> : <span className="opacity-60">chưa</span>
  const rows: [string, ReactNode][] = [
    [byQa ? 'QA lập mẻ' : 'Mở mẻ', who(b.opened_by_name, b.created_at)],
    ...(byQa ? [] : [['Trưởng ca duyệt', who(b.lead_ok_by_name, b.lead_ok_at)], ['QA duyệt phiếu', who(b.qa_ok_by_name, b.qa_ok_at)]] as [string, ReactNode][]),
    ['QA bồn', who(b.qa_by_name, b.qa_at, b.qa_note)],
    ['Kho', b.warehouse?.name ?? '—'],
    ...(b.note ? [['Ghi chú', b.note]] as [string, ReactNode][] : []),
  ]
  return (
    <div className="space-y-1" data-testid="batch-people-body">
      <p className="font-semibold">Người làm · ghi chú</p>
      {rows.map(([k, v]) => <p key={k}><span className="opacity-70">{k}:</span> {v}</p>)}
    </div>
  )
}

function ExpiryApprovalsBlock({ b, canDecide }: { b: BatchDetail; canDecide: boolean }) {
  const decide = useExpiryDecide()
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [err, setErr] = useState('')
  const list = [...(b.expiry_approvals ?? [])].sort((x, y) => Number(y.status === 'PENDING') - Number(x.status === 'PENDING'))
  if (!list.length) return null
  const pending = list.filter(a => a.status === 'PENDING').length
  async function go(a: ExpiryApproval, decision: 'APPROVED' | 'REJECTED') {
    setErr('')
    const subject = a.entry_id ? { entry_id: a.entry_id } : { material_id: a.material_id, production_date: a.production_date, batch_lot: a.batch_lot }
    try { await decide.mutateAsync({ batchId: b.id, subject, decision, note: (notes[a.id] ?? '').trim() }) } catch (e) { setErr(apiMsg(e)) }
  }
  return (
    <div className="mx-3 my-2 sm:mx-4 rounded-lg border border-red-200 bg-red-50/60 px-3 py-2 space-y-1.5 text-xs" data-testid="expiry-approvals">
      <p className="font-semibold text-red-800">NVL hết hạn — QA duyệt cho mẻ này{pending ? <span className="font-normal"> · {pending} chờ duyệt</span> : null}</p>
      {list.map(a => {
        const note = (notes[a.id] ?? '').trim()
        return (
          <div key={a.id} className="rounded bg-white border border-red-100 px-2 py-1.5 space-y-1" data-approval={a.id} data-status={a.status}>
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <StatusBadge tone={a.status === 'APPROVED' ? 'green' : a.status === 'PENDING' ? 'amber' : 'red'}>{a.status === 'APPROVED' ? 'Đã duyệt' : a.status === 'PENDING' ? 'Chờ QA' : 'Từ chối'}</StatusBadge>
              <span className="font-mono font-semibold">{a.material?.material_code ?? ''}</span>
              <span className="font-mono break-all">{a.pallet_code ?? `lô ${a.batch_lot ?? '—'}${a.production_date ? ` · NSX ${formatDate(a.production_date)}` : ''}`}</span>
              <span className="text-red-700 whitespace-nowrap">HSD {a.expiry_date ? formatDate(a.expiry_date) : '—'}</span>
            </div>
            <div className="text-[10px] text-slate-500">
              {a.requested_by_name ? `Gửi: ${a.requested_by_name}${a.requested_at ? ` · ${formatDateTime(a.requested_at)}` : ''}` : ''}
              {a.decided_by_name ? ` · QA: ${a.decided_by_name}${a.note ? ` — ${a.note}` : ''}` : ''}
            </div>
            {canDecide && a.status === 'PENDING' && (
              <div className="flex flex-wrap gap-1.5">
                <Input className="h-8 text-xs flex-1 min-w-[10rem] bg-white" maxLength={500} placeholder="Căn cứ duyệt / lý do từ chối" value={notes[a.id] ?? ''}
                  onChange={e => setNotes(n => ({ ...n, [a.id]: e.target.value }))} data-testid="expiry-decide-note" />
                <Button size="sm" className="h-8 bg-green-600 hover:bg-green-700" disabled={!note || decide.isPending} onClick={() => void go(a, 'APPROVED')}>Duyệt cho dùng</Button>
                <Button size="sm" variant="outline" className="h-8 border-red-300 text-red-700" disabled={!note || decide.isPending} onClick={() => void go(a, 'REJECTED')}>Từ chối</Button>
              </div>
            )}
          </div>
        )
      })}
      {err && <div className="rounded bg-red-100 border border-red-200 px-2 py-1 text-red-700">{err}</div>}
    </div>
  )
}
