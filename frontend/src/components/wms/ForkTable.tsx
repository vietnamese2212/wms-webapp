// Bảng các lượt camera xe nâng, dùng chung cho màn Automation › Xe nâng và tab thử ở Quét loạt: mỗi dòng nói camera thấy gì, app đang ghi gì, và một nút để làm cho khớp.
import { useState, type ReactNode } from 'react'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { ResizableTable, type RtColDef } from '@/components/shared/ResizableTable'
import { TableEmptyRow } from '@/components/shared/TableEmptyRow'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { ForkApplySheet } from '@/components/wms/ForkApplySheet'
import { toast } from '@/components/ui/use-toast'
import { forkErr, useForkApply, useForkSkip, type ForkRow } from '@/api/automationFork'
import type { WrapMat } from '@/api/automationWrap'
import { FORK_TODO, FORK_VERDICT, forkButton, forkLabel } from '@/utils/automationFork'
import { wrapPassTem } from '@/utils/automationWrap'
import { formatDate, formatTimestampDate, formatTimestampTime } from '@/utils/formatters'
import { rowText, type RowStatusKey } from '@/lib/rowStatus'

const TD = 'px-2 py-1 text-[11px] whitespace-nowrap'
const vnDay = (iso: string) => formatTimestampDate(iso)
const none = <span className="text-slate-300">—</span>
const key = (r: ForkRow): RowStatusKey => (r.verdict === 'DONE' || r.verdict === 'SAME' ? 'full' : FORK_TODO.includes(r.verdict) ? (FORK_VERDICT[r.verdict].tone === 'red' ? 'paused' : 'inProgress') : 'pending')

/** `wide`: màn Automation, có thêm cột kho, camera, người ghi. */
export function ForkTable({ rows, mats, wide, dense = true, canApply, loading, empty }: { rows: ForkRow[]; mats: Record<string, WrapMat | null>; wide?: boolean; dense?: boolean; canApply: boolean; loading?: boolean; empty: ReactNode }) {
  const [open, setOpen] = useState<ForkRow | null>(null)
  const apply = useForkApply(), skip = useForkSkip()
  const busy = (id: string) => (apply.isPending && apply.variables?.id === id) || (skip.isPending && skip.variables?.id === id)
  const acts = canApply && rows.some(r => r.verdict === 'SKIP' || FORK_TODO.includes(r.verdict))          // không dòng nào có việc thì bỏ cột nút, điện thoại đỡ mất chỗ
  const cols: RtColDef[] = [
    { id: 'at', label: 'Giờ', w: wide ? 118 : 74 }, { id: 'res', label: 'Kết luận', w: 126 }, { id: 'loc', label: 'Camera thấy ở', w: 102 }, { id: 'tem', label: 'Mã tem', w: 196 }, { id: 'book', label: 'App đang ghi', w: 96 }, { id: 'mat', label: 'Mã hàng', w: 78 },
    { id: 'name', label: 'Tên hàng', w: 180 }, { id: 'nsx', label: 'NSX', w: 82 }, { id: 'from', label: 'Lấy ở', w: 96 }, { id: 'note', label: 'Ghi chú', w: 260 },
    ...(wide ? [{ id: 'by', label: 'Người ghi', w: 170 }, { id: 'st', label: 'Camera', w: 96 }, { id: 'wh', label: 'Kho', w: 130 }] : []),
    ...(acts ? [{ id: 'act', label: '', w: 104, stickyRight: true }] : []),
  ]
  async function go(r: ForkRow) {
    try { const d = await apply.mutateAsync({ id: r.id }); toast({ title: d.action === 'RECEIVE' ? `Đã nhập vào ${d.loc_code}` : `Đã chuyển tới ${d.loc_code}`, description: d.note ?? undefined }) }
    catch (e) { const x = forkErr(e); setOpen({ ...r, error_code: x.code ?? 'ERROR', error: x.message ?? null }) }              // chưa ghi được: mở form kèm lý do để sửa ngay
  }
  const back = (r: ForkRow) => { skip.mutate({ id: r.id, on: false }, { onError: e => toast({ variant: 'destructive', title: 'Không lấy lại được', description: forkErr(e).message }) }) }

  return (
    <>
      <ResizableTable storageKey={`automation_fork_${wide ? 'wide' : 'live'}_cols`} cols={cols}>
        <TableBody>
          {!rows.length && <TableEmptyRow colSpan={cols.length}>{loading ? 'Đang tải…' : empty}</TableEmptyRow>}
          {rows.map(r => {
            const { shared } = wrapPassTem(r.codes), v = FORK_VERDICT[r.verdict], todo = FORK_TODO.includes(r.verdict), b = forkButton(r.verdict), name = r.short_name ?? (shared.mat && mats[shared.mat]?.short_name) ?? undefined
            const tem = r.pallet_code ?? r.codes.map(c => c.t).join(' + '), note = r.error ?? [r.kind === 'seen' ? 'Thấy khi đi qua' : null, r.why === v.label ? null : r.why, r.action_note, r.other_wh_name && `Tồn ở ${r.other_wh_name}`].filter(Boolean).join(' · ')
            const loc = r.loc_code ?? r.choices?.join(' hoặc '), moveTone = r.verdict === 'MOVE' ? 'font-semibold' : ''
            return (
              <TableRow key={r.id} className={`${rowText(key(r))} ${todo && canApply ? 'cursor-pointer' : ''} ${dense ? '' : '[&_td]:py-2.5 [&_td]:text-xs'}`} onClick={() => { if (todo && canApply) setOpen(r) }} data-testid="fork-row" data-verdict={r.verdict}>
                <TableCell className={`${TD} sticky left-0 z-10 bg-white tabular-nums font-semibold`}>{wide ? `${formatTimestampDate(r.end_at, true)} ` : vnDay(r.end_at) !== vnDay(new Date().toISOString()) && <span className="block text-[10px] font-normal">{formatTimestampDate(r.end_at, true)}</span>}{formatTimestampTime(r.end_at)}</TableCell>
                <TableCell className={TD}><StatusBadge tone={v.tone} title={v.tip}>{forkLabel(r)}</StatusBadge></TableCell>
                <TableCell className={`${TD} ${moveTone} truncate`} title={loc}>{loc || none}</TableCell>
                <TableCell className={`${TD} truncate font-mono`} title={tem || undefined}>{tem || none}</TableCell>
                <TableCell className={`${TD} ${moveTone} truncate`} title={r.book_code ? (r.status === 'done' ? `Trước khi ghi, app để ở ${r.book_code}` : r.book_code) : undefined}>{r.book_code ? (r.status === 'done' ? <s>{r.book_code}</s> : r.book_code) : none}</TableCell>
                <TableCell className={`${TD} font-mono`}>{r.material_code ?? shared.mat ?? none}</TableCell>
                <TableCell className={`${TD} truncate`} title={name}>{name ?? none}</TableCell>
                <TableCell className={`${TD} tabular-nums`}>{shared.nsx ? formatDate(shared.nsx) : none}</TableCell>
                <TableCell className={`${TD} truncate`} title={r.from_code ?? undefined}>{r.from_code || none}</TableCell>
                <TableCell className={`${TD} truncate ${r.error ? 'text-red-600' : ''}`} title={note || undefined}>{note || none}</TableCell>
                {wide && <>
                  <TableCell className={`${TD} truncate`} title={r.acted_name ?? undefined}>{r.acted_name ? `${r.acted_name}${r.auto ? ' (tự ghi)' : ''}` : none}</TableCell>
                  <TableCell className={`${TD} truncate`} title={r.station_code}>{r.station_code}</TableCell>
                  <TableCell className={`${TD} truncate`} title={r.warehouse_name ?? undefined}>{r.warehouse_name ?? none}</TableCell>
                </>}
                {acts && <TableCell className={`${TD} sticky right-0 z-10 bg-white text-right`} onClick={e => e.stopPropagation()}>
                  {todo && <button type="button" disabled={busy(r.id)} data-testid="fork-act" onClick={() => { if (b?.kind === 'go' && !r.error_code) void go(r); else setOpen(r) }}
                    className="rounded bg-primary px-2 py-1 text-[11px] font-medium text-white transition active:scale-[0.98] disabled:opacity-50">{busy(r.id) ? 'Đang ghi…' : r.error_code || !b ? 'Xử lý' : b.label}</button>}
                  {r.verdict === 'SKIP' && <button type="button" disabled={busy(r.id)} onClick={() => back(r)} className="px-1.5 py-1 text-[11px] text-sky-700 hover:underline disabled:opacity-50">Lấy lại</button>}
                </TableCell>}
              </TableRow>)
          })}
        </TableBody>
      </ResizableTable>
      {open && <ForkApplySheet key={open.id} row={open} mats={mats} onClose={() => setOpen(null)} />}
    </>
  )
}
