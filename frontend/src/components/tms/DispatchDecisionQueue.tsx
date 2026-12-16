// HÀNG CHỜ "CẦN XỬ LÝ" CỦA ĐIỀU VẬN — đợt 2 vòng đời OD (03/10; thiết kế docs/plans/DISPATCH_OD_LIFECYCLE_2026-10-03.md mục 6).
// Đợt 1 cắm cờ trên bàn + rào ở DB + cổng SAP ở kho; chỗ thiếu là MỘT bảng gom mọi việc người điều vận phải quyết sau khi ZSD02 đổi,
// cho đơn ĐÃ VÀO Kế hoạch xuất (cờ trên bàn chỉ nói về đơn còn trên nháp). Theo KHO, không theo ngày kế hoạch — SAP đổi đơn của ngày
// mai thì hôm nay phải thấy. Mỗi dòng: DO cũ · việc · chuyến bị ảnh hưởng (tiến độ kho) · DO mới · nút đúng ô ma trận:
//   • chưa bắt đầu (B): SAP bỏ → Gỡ khỏi kế hoạch · SAP thay → Đổi số DO (khi DO mới còn trống) / Gỡ khỏi kế hoạch
//   • kho đang xuất (C): không có nút "giữ và chạy tiếp" (user chốt (c)) — in đường gỡ: xóa QR đã quét → Bỏ bắt đầu → gỡ Số xe → ghép lại
//   • đã đi (D): DO mới = hàng đã đi dưới số cũ → Ngoài app; DO mới cùng dòng SO với DO ĐÃ XUẤT (KIN) → quyết TỪNG DO: "Phần đã đi" /
//     "Giao thêm", gợi ý theo số kho đã quét (24/10 — "đã xuất" theo app, không theo post SAP)
//   • SAP đổi số lượng sau khi kho quét (QTY): việc của kho ở Dữ liệu bên ngoài → Cần xử lý — chỉ dẫn link, không nhân đôi nút.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { AxiosError } from 'axios'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { ResizableTable, type RtColDef } from '@/components/shared/ResizableTable'
import { TableEmptyRow } from '@/components/shared/TableEmptyRow'
import { StatusBadge, type BadgeTone } from '@/components/shared/StatusBadge'
import { ListFooter } from '@/components/shared/ListPager'
import { useConfirmDialog } from '@/components/shared/ConfirmDialog'
import { toast } from '@/components/ui/use-toast'
import { useDispatchDecisions, useRemoveKhvcOd, useRenumberKhvcOd, useOutsideDispatchOds, useConfirmSupplementDispatchOds, type DispatchDecision, type DispatchDecisionMat } from '@/api/hooks'
import { formatDateTime } from '@/utils/formatters'
import { qtyLabel, QTY_CONVERTED_TIP } from '@/utils/qtyUnits'
import { useCanSeePath } from '@/hooks/useCanSeePath'

const nf = (n: number | string | null | undefined, d = 0) => (n == null ? '—' : Number(n).toLocaleString('vi-VN', { maximumFractionDigits: d }))
/** Số của việc KIN (25/10, luật BASE UNIT): DO một mã ⇒ "N thùng + M hộp"; nhiều mã ⇒ số quy đổi thùng TỪNG mã rồi cộng (không in base thô) */
const kinQty = (base: number | string | null | undefined, entry: number | string | null | undefined, mat: DispatchDecisionMat | null | undefined) =>
  mat ? { text: qtyLabel(Number(base ?? 0), mat), tip: undefined } : { text: `${nf(entry ?? base, 2)} (SL quy đổi)`, tip: QTY_CONVERTED_TIP }
const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Không thực hiện được'
const TD = 'px-2 py-1 text-[10px] align-top'
const dmy = (d: string | null | undefined) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(2, 4)}` : '—')

const KIND_VI: Record<DispatchDecision['kind'], { label: string; tone: BadgeTone; tip: string }> = {
  GONE:     { label: 'SAP đã bỏ DO',      tone: 'red',    tip: 'Mọi dòng ZSD02 của DO này đã OBSOLETE và không có DO nào thay — đơn vẫn nằm trong Kế hoạch xuất.' },
  REPLACED: { label: 'SAP thay DO',       tone: 'red',    tip: 'SAP bỏ DO này và sinh DO mới cho cùng dòng SO (sửa SO / tách / gộp) — Kế hoạch xuất còn cầm số cũ.' },
  KIN:      { label: 'Cùng SO với đơn đã xuất', tone: 'amber', tip: 'SAP bỏ / đổi số DO đã xuất (chuyến Xuất kho hoàn thành) và tạo DO mới cùng dòng SO. Từng DO mới: "Phần đã đi" = chính hàng xe đã chở, mang số mới (không giao nữa) · "Giao thêm" = phần còn lại / giao bổ sung (về Chờ điều như đơn thường).' },
  QTY:      { label: 'SAP đổi SL sau khi quét', tone: 'orange', tip: 'Số lượng / dòng hàng đổi sau khi kho đã quét — kho quyết ở Dữ liệu bên ngoài → Cần xử lý (Áp SAP / Giữ WMS / Đã xử lý tay).' },
  SHIPTO:   { label: 'SAP đổi khách',     tone: 'red',    tip: 'SAP đổi khách giao của DO đã lên chuyến — chuyến vẫn đi khách cũ, kho bị chặn tới khi quyết. Sửa NPP của DO ở Kế hoạch xuất (hoặc gỡ DO rồi điều lại) rồi "Đã xử lý tay"; giữ khách cũ thì "Giữ WMS" + báo SAP.' },
}
// Việc đến từ hàng chờ đối chiếu (reconcile_tasks) — quyết ở Dữ liệu bên ngoài → Cần xử lý, không phải trên bàn này
const fromReconcile = (k: DispatchDecision['kind']) => k === 'QTY' || k === 'SHIPTO'
/** Trạng thái chuyến bên Xuất kho = cột của ma trận: B chưa bắt đầu · C đang xuất · D đã đi */
export function gdoStage(status: string | null | undefined): { col: 'B' | 'C' | 'D'; label: string; tone: BadgeTone } {
  if (status === 'COMPLETED') return { col: 'D', label: 'Đã đi', tone: 'blue' }
  if (status === 'IN_PROGRESS' || status === 'PAUSED') return { col: 'C', label: status === 'PAUSED' ? 'Kho tạm dừng' : 'Kho đang xuất', tone: 'amber' }
  if (status === 'CANCELLED') return { col: 'B', label: 'Chuyến đã hủy', tone: 'slate' }
  return { col: 'B', label: status ? 'Chờ xuất' : 'Chưa có chuyến', tone: 'slate' }
}

export function DispatchDecisionQueue({ warehouseId, planId, canAct, canRenumber, canPlan }: {
  warehouseId: string; planId: string | null
  canAct: boolean    // dispatch.confirm hoặc external_khvc.delete — gỡ DO khỏi sổ Kế hoạch xuất
  canRenumber: boolean   // dispatch.confirm hoặc external_khvc.edit — đổi số DO
  canPlan: boolean   // dispatch.plan — Ngoài app / Xác nhận đơn bổ sung (đi qua kế hoạch đang mở)
}) {
  const q = useDispatchDecisions(warehouseId)
  const canOutbound = useCanSeePath()('/wms/outbound')   // vai điều vận thuần không có quyền Xuất kho ⇒ không in "Mở chuyến" chết
  const remove =useRemoveKhvcOd(), renumber = useRenumberKhvcOd(), outside = useOutsideDispatchOds(), sup = useConfirmSupplementDispatchOds()
  const [ask, confirmNode] = useConfirmDialog()
  const [dlg, setDlg] = useState<DispatchDecision | null>(null)   // hộp "Gỡ khỏi kế hoạch" — lý do
  const [reason, setReason] = useState('')
  const busy = remove.isPending || renumber.isPending || outside.isPending || sup.isPending
  const err = (e: unknown, title: string) => toast({ variant: 'destructive', title, description: apiMsg(e) })
  const rows = q.data?.rows ?? []

  const doRemove = async () => {
    if (!dlg) return
    try {
      const r = await remove.mutateAsync({ warehouse_id: warehouseId, od_number: dlg.od_number, group_code: dlg.group_code, reason: reason.trim() || undefined })
      setDlg(null)
      toast({ title: `Đã gỡ DO ${dlg.od_number} khỏi Số xe ${dlg.group_code}`, description: r.replan_error ? `Chuyến bên Xuất chưa dựng lại được: ${r.replan_error}` : 'Chuyến bên Xuất dựng lại theo kế hoạch còn lại (hết dòng thì ngừng hoạt động). DO mới (nếu có) đã về tab Điều.' })
    } catch (e) { err(e, 'Không gỡ được') }
  }
  // ĐỔI SỐ DO (24/10): SAP tách 1 → N (A 100 ⇒ B 80 + C 20) ⇒ người chọn DO nào ở lại xe, DO không chọn về Chờ điều. Chuyến Tạm dừng / đã
  // quét: phần đã quét chuyển sang DO mới (đường gộp giữ hàng), kế hoạch mới ít hơn phần đã quét thì BE từ chối.
  const [ren, setRen] = useState<DispatchDecision | null>(null)
  const [pick, setPick] = useState<Set<string>>(new Set())
  const runRenumber = async (r: DispatchDecision, to: string[]) => {
    try {
      const res = await renumber.mutateAsync({ warehouse_id: warehouseId, od_number: r.od_number, group_code: r.group_code, new_ods: to })
      setRen(null)
      const rest = r.new_ods.map(n => n.od).filter(od => !to.includes(od))
      toast({ title: `Đã đổi ${res.from} → ${res.to.join(', ')}`, description: res.replan_error ? `Chuyến bên Xuất chưa dựng lại được: ${res.replan_error}`
        : `Kế hoạch xuất, chuyến và bàn điều vận cùng mang số DO mới${gdoStage(r.gdo_status).col === 'C' ? ' — phần kho đã quét giữ nguyên' : ''}.${rest.length ? ` ${rest.join(', ')} về Chờ điều.` : ''}` })
    } catch (e) { err(e, 'Không đổi số được') }
  }
  const doRenumber = async (r: DispatchDecision) => {
    const to = r.new_ods.map(n => n.od)
    if (to.length > 1) { setPick(new Set()); setRen(r); return }
    if (await ask({ title: `Đổi số DO ${r.od_number} → ${to.join(', ')} trên Số xe ${r.group_code}?`, confirmLabel: 'Đổi số DO',
      body: `${r.same_content ? 'Cùng khách, cùng tổng số lượng.' : 'Khách hoặc số lượng KHÁC bản cũ — chuyến bên Xuất dựng lại theo DO mới, tải xe đổi.'}${gdoStage(r.gdo_status).col === 'C' ? ' Kho đã làm: phần đã quét chuyển sang DO mới, không phải quét lại.' : ''} Phả hệ ghi ai đổi lúc nào.` }) === null) return
    await runRenumber(r, to)
  }
  const doOutside = async (r: DispatchDecision, ods: string[]) => {
    if (!planId) return
    const why = r.kind === 'GONE' ? `SAP xóa DO ${r.od_number} sau khi đã đi — đã báo SAP` : `Hàng đã đi dưới DO ${r.od_number} (SAP thay số sau khi đi)`
    if (await ask({ title: `Ngoài app: ${ods.join(', ')}`, confirmLabel: 'Ngoài app', body: `${why}. Đơn rời tab Điều, không tính vào "ngày tạo cần phủ"; phả hệ ghi đã giải quyết. Bỏ dấu ở tab Ngoài app.` }) === null) return
    try { await outside.mutateAsync({ plan_id: planId, od_numbers: ods, reason: why }); toast({ title: `${ods.length} OD → Ngoài app` }) } catch (e) { err(e, 'Không đánh dấu được') }
  }
  // KIN (24/10, user chốt): quyết TỪNG DO mới — "Phần đã đi" (hàng xe đã chở mang số mới ⇒ không giao, rời Chờ điều có lý do) hay
  // "Giao thêm" (phần còn lại / bổ sung ⇒ về Chờ điều như đơn thường)
  const doShippedPart = async (r: DispatchDecision, od: string) => {
    if (!planId) return
    const why = `Phần đã đi theo xe ${r.group_code} (DO ${r.od_number} đã xuất — SAP đổi số sau khi xuất)`
    if (await ask({ title: `${od} là phần đã đi theo xe ${r.group_code}?`, confirmLabel: 'Phần đã đi', body: `${why}. DO ${od} không được giao nữa: rời Chờ điều, mang dấu Ngoài app kèm lý do (bỏ dấu ở tab Ngoài app nếu nhầm).` }) === null) return
    try { await outside.mutateAsync({ plan_id: planId, od_numbers: [od], reason: why }); toast({ title: `${od} → phần đã đi theo xe ${r.group_code}` }) } catch (e) { err(e, 'Không ghi được') }
  }
  const doSupplement = async (r: DispatchDecision, od: string) => {
    if (!planId) return
    if (await ask({ title: `${od} là giao thêm?`, confirmLabel: 'Giao thêm', body: `Phần còn lại / giao bổ sung cho cùng dòng SO với DO ${r.od_number} đã xuất (không phải giao lại hàng đã đi). DO ${od} điều như đơn thường.` }) === null) return
    try { await sup.mutateAsync({ plan_id: planId, od_numbers: [od] }); toast({ title: `${od} xác nhận giao thêm` }) } catch (e) { err(e, 'Không xác nhận được') }
  }

  // 25/10 (thử nghiệm thu ở 1280): cột "Xử lý" đứng CUỐI thì bảng 1.508 px đẩy nút "Phần đã đi / Giao thêm" ra ngoài vùng nhìn (~1.015 px) —
  // đưa lên ngay sau "Việc" để DO · việc · nút luôn thấy ở mọi cỡ màn (ghim phải 360 px sẽ đè gần hết bảng ở điện thoại)
  const cols: RtColDef[] = [
    { id: 'od', label: 'DO', w: 104 },
    { id: 'kind', label: 'Việc', w: 160 },
    { id: 'act', label: 'Xử lý', w: 360 },
    { id: 'trip', label: 'Chuyến bên Xuất', w: 220 },
    { id: 'date', label: 'Ngày xuất', w: 84 },
    { id: 'cust', label: 'Khách', w: 200 },
    { id: 'new', label: 'DO mới', w: 260 },
    { id: 'at', label: 'Phát hiện', w: 120 },
  ]
  const path = 'xóa các QR đã quét (hoàn tồn) → Bỏ bắt đầu → rồi gỡ Số xe ở đây → ghép DO mới trên bàn'

  return (
    <div className="flex flex-col min-h-0 h-full">
      <div className="shrink-0 border-b bg-white px-3 py-1.5 text-[11px] text-slate-600 flex flex-wrap items-center gap-2">
        <span>Việc phải quyết cho đơn <b>đã vào Kế hoạch xuất</b> của kho này (mọi ngày) sau khi ZSD02 đổi — dòng tự hết khi xử xong.</span>
        {q.isError && <button type="button" className="rounded bg-amber-100 px-2 h-7 text-amber-900" onClick={() => void q.refetch()} disabled={q.isFetching}>{q.isFetching ? 'Đang tải…' : 'Chưa tải được (hệ thống bận) · Thử lại'}</button>}
      </div>
      <div className="flex-1 min-h-0 overflow-auto pb-4">
        <ResizableTable storageKey="dispatch_decisions_cols_v2" cols={cols}>
          <TableBody>
            {!rows.length && <TableEmptyRow colSpan={cols.length}>{q.isLoading ? 'Đang tải…' : 'Không có việc nào cần xử lý — mọi đơn đã vào Kế hoạch xuất vẫn khớp ZSD02.'}</TableEmptyRow>}
            {rows.map(r => {
              const k = KIND_VI[r.kind]; const st = gdoStage(r.gdo_status)
              const freeNew = r.new_ods.filter(n => n.active && !n.in_khvc && !n.on_vehicle && !n.outside).map(n => n.od)
              const key = `${r.kind}|${r.od_number}|${r.group_code}|${r.task_id ?? ''}`
              return (
                <TableRow key={key} className="hover:bg-slate-50">
                  <TableCell className={`${TD} font-mono font-semibold sticky left-0 z-10 bg-white`}>{r.od_number}</TableCell>
                  <TableCell className={TD}><StatusBadge tone={k.tone} title={k.tip}>{k.label}</StatusBadge>{fromReconcile(r.kind) && r.detail && <div className="mt-0.5 text-slate-600 whitespace-normal">{r.detail}</div>}</TableCell>
                  <TableCell className={`${TD} whitespace-normal`}>
                    {fromReconcile(r.kind) && <Link to="/external?tab=reconcile" className="text-sky-700 hover:underline">Mở Dữ liệu bên ngoài → Cần xử lý</Link>}
                    {!fromReconcile(r.kind) && st.col === 'C' && (r.kind !== 'REPLACED' || r.gdo_status !== 'PAUSED') && (
                      <span className="text-amber-800">{r.kind === 'REPLACED' ? 'Kho đang xuất — kho bấm Tạm dừng chuyến rồi đổi số ở đây (phần đã quét giữ nguyên).' : `Chuyến đang xuất — không có "giữ và chạy tiếp": ${path}.`}</span>
                    )}
                    {(r.kind === 'GONE' || r.kind === 'REPLACED') && (st.col === 'B' || (r.kind === 'REPLACED' && r.gdo_status === 'PAUSED')) && (
                      <div className="flex flex-wrap gap-1.5">
                        {r.kind === 'REPLACED' && canRenumber && (
                          <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={busy || !freeNew.length || r.any_merge} onClick={() => void doRenumber(r)}
                            title={r.any_merge ? 'SAP gộp nhiều DO cũ thành một — gỡ từng DO cũ rồi điều DO mới' : !freeNew.length ? 'DO mới không còn trống (đã vào KH xuất / đang trên xe nháp / Ngoài app / không ACTIVE)' : r.new_ods.length > 1 ? 'SAP tách — chọn DO nào ở lại xe, DO còn lại về Chờ điều' : 'Kế hoạch xuất, chuyến và bàn cùng đổi sang số DO mới; chuyến dựng lại'}>
                            {r.new_ods.length > 1 ? `Đổi số DO (chọn DO ở lại xe)` : 'Đổi số DO'}
                          </Button>
                        )}
                        {canAct && st.col === 'B' && <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={busy} onClick={() => { setReason(r.kind === 'GONE' ? 'SAP đã bỏ DO' : `SAP thay bằng ${r.new_ods.map(n => n.od).join(', ')} — điều lại DO mới trên bàn`); setDlg(r) }}
                          title="Gỡ DO khỏi Số xe trong Kế hoạch xuất (có lý do, nhật ký chuyến). DO mới (nếu có) về tab Điều để ghép lại.">Gỡ khỏi kế hoạch</Button>}
                        {!canAct && !canRenumber && <span className="text-slate-500">Cần quyền Xác nhận điều vận hoặc sửa Kế hoạch xuất.</span>}
                      </div>
                    )}
                    {(r.kind === 'GONE' || r.kind === 'REPLACED') && st.col === 'D' && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-slate-600">{r.kind === 'GONE' ? 'SAP xóa DO đã đi — sai bên SAP, báo kế toán/SAP.' : 'Hàng đã đi dưới số DO cũ.'}</span>
                        {canPlan && planId && (r.kind === 'GONE' ? <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={busy} onClick={() => void doOutside(r, [r.od_number])}>Đã ghi nhận (báo SAP)</Button>
                          : freeNew.length > 0 && <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={busy} onClick={() => void doOutside(r, freeNew)}>Ngoài app DO mới</Button>)}
                      </div>
                    )}
                    {r.kind === 'KIN' && (
                      <div className="space-y-1">
                        {r.shipped_base != null && (() => { const q = kinQty(r.shipped_base, r.shipped_entry, r.shipped_mat); return <div className="text-slate-600">Xe đã chở <b className="tabular-nums" title={q.tip}>{q.text}</b> dưới DO {r.od_number}.</div> })()}
                        {canPlan && planId ? r.new_ods.map(n => {
                          // gợi ý: DO mới có số lượng ĐÚNG bằng số đã quét của DO cũ ⇒ nhiều khả năng là phần đã đi
                          const likelyShipped = r.shipped_base != null && n.qty_base != null && Math.abs(Number(n.qty_base) - Number(r.shipped_base)) < 0.5
                          return (
                            <div key={n.od} className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono">{n.od}</span>
                              {n.qty_base != null && (() => { const q = kinQty(n.qty_base, n.qty_entry, n.mat); return <span className="text-slate-500 tabular-nums" title={q.tip}>{q.text}</span> })()}
                              {likelyShipped && <StatusBadge tone="blue" title="Số lượng DO mới bằng số kho đã quét cho DO cũ trên chuyến">khớp số đã chở</StatusBadge>}
                              <Button size="sm" variant={likelyShipped ? 'default' : 'outline'} className="h-7 text-[11px]" disabled={busy} onClick={() => void doShippedPart(r, n.od)} title="Chính hàng xe đã chở, SAP đổi số — không giao nữa">Phần đã đi</Button>
                              <Button size="sm" variant={likelyShipped ? 'outline' : 'default'} className="h-7 text-[11px]" disabled={busy} onClick={() => void doSupplement(r, n.od)} title="Phần còn lại / giao bổ sung — điều như đơn thường">Giao thêm</Button>
                            </div>
                          )
                        }) : <span className="text-slate-500">{planId ? 'Cần quyền Lập kế hoạch.' : 'Mở một kế hoạch của kho rồi quyết ở đây.'}</span>}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className={TD}>
                    <div className="font-mono">{r.group_code}</div>
                    <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
                    {r.gdo_id && canOutbound && <Link to={`/wms/outbound/${r.gdo_id}`} className="ml-1.5 text-sky-700 hover:underline">Mở chuyến</Link>}
                  </TableCell>
                  <TableCell className={`${TD} tabular-nums`}>{dmy(r.export_date)}</TableCell>
                  <TableCell className={`${TD} whitespace-normal`}>{r.ship_to_name ?? r.ship_to_code ?? <span className="text-slate-300">—</span>}{r.sap_pallets != null && Number(r.sap_pallets) > 0 && <span className="ml-1 text-slate-500">· {nf(r.sap_pallets, 1)} pallet</span>}</TableCell>
                  <TableCell className={`${TD} whitespace-normal`}>
                    {r.new_ods.length ? r.new_ods.map(n => (
                      <div key={n.od} className="flex flex-wrap items-center gap-1">
                        <span className="font-mono font-medium">{n.od}</span>
                        {n.kind && <span className="text-slate-500">{n.kind === 'SPLIT' ? 'tách' : n.kind === 'MERGE' ? 'gộp' : n.kind === 'PARTIAL' ? 'tách một phần' : n.kind === 'AFTER_POST' ? 'sau khi post' : 'thay'}</span>}
                        {n.delivery_date && <span className="text-slate-500">· giao {dmy(n.delivery_date)}</span>}
                        {!n.same_customer && <StatusBadge tone="red">khác khách</StatusBadge>}
                        {!n.active && <StatusBadge tone="slate">không còn ACTIVE</StatusBadge>}
                        {n.in_khvc && <StatusBadge tone="green">đã vào KH xuất</StatusBadge>}
                        {n.on_vehicle && <StatusBadge tone="purple">đang trên xe nháp</StatusBadge>}
                        {n.outside && <StatusBadge tone="slate">Ngoài app</StatusBadge>}
                      </div>
                    )) : <span className="text-slate-300">—</span>}
                    {r.kind === 'REPLACED' && r.same_content && <div className="text-green-700">cùng khách · cùng tổng SL</div>}
                  </TableCell>
                  <TableCell className={`${TD} tabular-nums whitespace-normal`}>{r.detected_at ? formatDateTime(r.detected_at) : '—'}</TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </ResizableTable>
      </div>
      <ListFooter page={1} pageSize={Math.max(1, rows.length)} total={rows.length} unit="việc" onPageSize={() => { }} options={[]}
        right={`Chưa bắt đầu: gỡ / đổi số tại đây · Đang xuất: hủy rồi điều lại (kho làm) · Đã đi: Ngoài app / đơn bổ sung · Số lượng đổi sau khi quét: Dữ liệu bên ngoài → Cần xử lý`} />
      <Dialog open={!!dlg} onOpenChange={o => { if (!o && !remove.isPending) setDlg(null) }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle className="text-sm">Gỡ DO {dlg?.od_number} khỏi Số xe {dlg?.group_code}</DialogTitle></DialogHeader>
          <div className="space-y-2 text-xs">
            <p className="text-slate-500">Dòng rời Kế hoạch xuất; chuyến bên Xuất dựng lại theo phần còn lại (hết dòng thì chuyến ngừng hoạt động, khung giờ / cổng nhả). Ghi vào nhật ký chuyến kèm lý do.</p>
            <label className="block"><span className="text-slate-600">Lý do</span>
              <textarea className="mt-1 w-full rounded border border-slate-300 px-2 py-1 text-xs" rows={2} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} />
            </label>
          </div>
          <DialogFooter>
            <Button size="sm" variant="outline" className="h-8" disabled={remove.isPending} onClick={() => setDlg(null)}>Hủy</Button>
            <Button size="sm" className="h-8" disabled={remove.isPending} onClick={() => void doRemove()}>{remove.isPending ? 'Đang gỡ…' : 'Gỡ khỏi kế hoạch'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* SAP TÁCH 1 → N (24/10): chọn DO ở lại Số xe — mặc định KHÔNG tick sẵn (bấm vội "Đổi số" không được đưa lại đủ 100 lên xe chở 80) */}
      <Dialog open={!!ren} onOpenChange={o => { if (!o && !renumber.isPending) setRen(null) }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle className="text-sm">SAP tách DO {ren?.od_number} — DO nào ở lại Số xe {ren?.group_code}?</DialogTitle></DialogHeader>
          <div className="space-y-2 text-xs">
            <p className="text-slate-500">Tick DO đi trên xe này. DO không tick về <b>Chờ điều</b> để ghép ngày khác.{ren && gdoStage(ren.gdo_status).col === 'C' ? ' Kho đã quét: phần đã quét chuyển sang DO được tick — số của DO được tick phải ≥ phần đã quét.' : ''}</p>
            {ren?.new_ods.map(n => {
              const free = n.active && !n.in_khvc && !n.on_vehicle && !n.outside
              return (
                <label key={n.od} className={`flex items-center gap-2 ${free ? 'cursor-pointer' : 'opacity-50'}`}>
                  <input type="checkbox" className="h-3.5 w-3.5 accent-sky-600" disabled={!free || renumber.isPending} checked={pick.has(n.od)}
                    onChange={e => setPick(p => { const s = new Set(p); if (e.target.checked) s.add(n.od); else s.delete(n.od); return s })} />
                  <span className="font-mono font-medium">{n.od}</span>
                  {n.qty_base != null && <span className="text-slate-500 tabular-nums">{nf(n.qty_base, 3)} (đơn vị gốc)</span>}
                  {!free && <span className="text-slate-500">— không còn trống</span>}
                </label>
              )
            })}
          </div>
          <DialogFooter>
            <Button size="sm" variant="outline" className="h-8" disabled={renumber.isPending} onClick={() => setRen(null)}>Hủy</Button>
            <Button size="sm" className="h-8" disabled={renumber.isPending || !pick.size} onClick={() => { if (ren) void runRenumber(ren, [...pick]) }}>{renumber.isPending ? 'Đang đổi…' : `Đổi số — ${pick.size} DO ở lại xe`}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmNode}
    </div>
  )
}
