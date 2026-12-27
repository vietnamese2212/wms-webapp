// LỊCH SỬ IN TEM CỦA LÔ NHẬP UPLOAD (27/12, user: "cần xem được tem pallet đã được in mấy lần rồi").
// Mỗi dòng một LẦN IN của một tem (tem chưa in cũng có một dòng); mở cho một pallet, một dòng hàng hoặc cả lô.
import { useMemo, useRef } from 'react'
import { DetailSheet } from '@/components/shared/DetailSheet'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { ResizableTable, type RtColDef } from '@/components/shared/ResizableTable'
import { TableEmptyRow } from '@/components/shared/TableEmptyRow'
import { WindowedRows } from '@/components/shared/WindowedRows'
import { useInboundUploadPrints, type UploadPallet, type UploadPrint } from '@/api/inboundUploads'
import { formatTimestampDate, formatTimestampTime } from '@/utils/formatters'

const TD = 'h-9 px-2 py-0 text-[11px] whitespace-nowrap'
const COLS: RtColDef[] = [
  { id: 'pl', label: 'Pallet', w: 118 }, { id: 'n', label: 'Đã in', w: 62, align: 'right' }, { id: 'nth', label: 'Lần', w: 52 }, { id: 'at', label: 'Lúc in', w: 104 }, { id: 'by', label: 'Người in', w: 150 },
]

export function UploadPrintHistory({ batchId, title, pallets, codeOf, onClose }: {
  batchId: string
  /** null = đóng */
  pallets: UploadPallet[] | null
  title: string
  codeOf: (p: UploadPallet) => string
  onClose: () => void
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const { data, isLoading, error } = useInboundUploadPrints(batchId, !!pallets)
  const rows = useMemo(() => {
    const m = new Map<string, UploadPrint[]>()
    for (const x of data ?? []) { const a = m.get(x.pallet_id); if (a) a.push(x); else m.set(x.pallet_id, [x]) }
    return (pallets ?? []).flatMap((p): { p: UploadPallet; x: UploadPrint | null; n: number; first: boolean }[] => {
      const xs = [...(m.get(p.id) ?? [])].sort((a, b) => b.nth - a.nth)   // lần mới nhất trên cùng
      return xs.length ? xs.map((x, i) => ({ p, x, n: xs.length, first: i === 0 })) : [{ p, x: null, n: 0, first: true }]
    })
  }, [data, pallets])
  const printed = new Set((data ?? []).map(x => x.pallet_id))
  const done = (pallets ?? []).filter(p => printed.has(p.id)).length

  return (
    <DetailSheet open={!!pallets} onClose={onClose} title={title} size="sm" bodyClassName="" data-testid="upload-print-history"
      description={data ? `${done}/${pallets?.length ?? 0} tem đã in · ${rows.filter(r => r.x).length} lượt in` : undefined}>
      <div ref={scrollRef} className="h-full overflow-auto">
        {error ? <p className="p-4 text-xs text-red-600">Không tải được lịch sử in, thử lại</p> : (
          <ResizableTable storageKey="upload_print_history_v1" cols={COLS}>
            <TableBody>
              {isLoading ? <TableEmptyRow colSpan={COLS.length}>Đang tải…</TableEmptyRow> : (
                <WindowedRows scrollRef={scrollRef} count={rows.length} colSpan={COLS.length} row={i => {
                  const { p, x, n, first } = rows[i]
                  return (
                    <TableRow key={`${p.id}-${x?.id ?? 0}`} className={`h-9 ${first && i ? 'border-t border-t-slate-300' : ''}`} data-testid="print-history-row">
                      <TableCell className={TD} title={p.qr_code}>{first && <><span className="font-mono font-medium">{codeOf(p)}</span> · {p.seq}</>}</TableCell>
                      <TableCell className={`${TD} text-right font-semibold tabular-nums`}>{first && (n ? `${n} lần` : <span className="text-amber-600">Chưa in</span>)}</TableCell>
                      <TableCell className={`${TD} tabular-nums text-slate-500`}>{x ? `Lần ${x.nth}` : ''}</TableCell>
                      <TableCell className={`${TD} tabular-nums`}>{x ? `${formatTimestampDate(x.at, true)} ${formatTimestampTime(x.at).slice(0, 5)}` : ''}</TableCell>
                      <TableCell className={`${TD} truncate`} title={x?.by ?? undefined}>{x ? x.by ?? '—' : ''}</TableCell>
                    </TableRow>
                  )
                }} />
              )}
            </TableBody>
          </ResizableTable>
        )}
      </div>
    </DetailSheet>
  )
}
