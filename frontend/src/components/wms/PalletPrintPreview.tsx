// HỘP "XEM TRƯỚC KHI IN" TEM PALLET (27/12, user: "view trước khi in, có thể lựa chọn in lại tem nào, hoặc in lại toàn bộ").
// Trái: chọn tem (cả lô · tem chưa in · từng mã · từng tem). Phải: đúng những tờ A4 sẽ ra giấy. Dùng cho lô Nhập upload và Lịch sử in.
import { useEffect, useMemo, useState } from 'react'
import { Printer } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PalletSheetPreview } from '@/components/shared/PalletSheetPreview'
import type { LabelData } from '@/components/shared/palletLabel'
import { temQtyText } from '@/utils/palletLabelCode'

// Một mã của nhiều NCC: số pallet chạy lại từ 1 cho từng NCC ⇒ phải nói NCC nào, không thì danh sách là "Pallet 1, 2, 1, 2"
const manyNcc = (list: PrintItem[]) => list[0]?.label.isNcc === true && list.some(i => i.label.machine !== list[0].label.machine)

/** Tên dài thì danh sách cắt còn "CÔNG TY TNHH…" như nhau ⇒ dùng mã NCC */
const nccShort = (i: PrintItem) => (i.label.nccName && i.label.nccName.length <= 16 ? i.label.nccName : `NCC ${i.label.machine}`)

export interface PrintItem { id: string; label: LabelData; /** số lần đã in; bỏ trống = màn gọi không biết */ prints?: number }

export function PalletPrintPreview({ open, title, items, initial, onClose, onPrint }: {
  open: boolean
  title: string
  items: PrintItem[]
  /** id chọn sẵn; bỏ trống = tem chưa in, in hết rồi thì chọn tất cả */
  initial?: string[]
  onClose: () => void
  onPrint: (picked: PrintItem[]) => void
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const knowsPrints = items.some(i => i.prints !== undefined)
  const fresh = useMemo(() => items.filter(i => !i.prints), [items])
  // Chọn lại từ đầu mỗi lần MỞ hộp; danh sách đổi giữa chừng (người khác vừa in) thì giữ nguyên lựa chọn đang có
  useEffect(() => {
    if (!open) return
    setPicked(new Set(initial?.length ? initial : (knowsPrints && fresh.length ? fresh : items).map(i => i.id)))
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo(() => {
    const m = new Map<string, PrintItem[]>()
    for (const it of items) { const a = m.get(it.label.materialCode) ?? []; a.push(it); m.set(it.label.materialCode, a) }
    return [...m.entries()]
  }, [items])
  const chosen = useMemo(() => items.filter(i => picked.has(i.id)), [items, picked])
  const labels = useMemo(() => chosen.map(c => c.label), [chosen])
  const sheets = Math.ceil(chosen.length / 4)
  const setMany = (list: PrintItem[], on: boolean) => setPicked(p => { const n = new Set(p); for (const i of list) { if (on) n.add(i.id); else n.delete(i.id) } return n })
  const quick = 'h-8 sm:h-7 rounded-md border border-slate-200 px-2 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap'

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) onClose() }}>
      <DialogContent data-back-plain data-testid="print-preview" className="w-[95vw] max-w-[95vw] h-[90dvh] max-h-[90dvh] sm:w-[88vw] sm:max-w-[1200px] flex flex-col gap-2 p-3 sm:p-4">
        <DialogHeader className="shrink-0"><DialogTitle className="text-sm pr-8 text-left">{title}</DialogTitle></DialogHeader>
        <div className="flex flex-1 min-h-0 flex-col sm:flex-row gap-2">
          <div className="flex min-h-0 h-[42%] sm:h-auto sm:w-80 shrink-0 flex-col rounded-lg border border-slate-200 bg-white">
            <div className="flex flex-wrap gap-1.5 border-b border-slate-200 p-2 shrink-0">
              <button type="button" className={quick} onClick={() => setPicked(new Set(items.map(i => i.id)))}>Tất cả ({items.length})</button>
              {knowsPrints && <button type="button" className={quick} disabled={!fresh.length} onClick={() => setPicked(new Set(fresh.map(i => i.id)))}>Chưa in ({fresh.length})</button>}
              <button type="button" className={quick} disabled={!picked.size} onClick={() => setPicked(new Set())}>Bỏ chọn</button>
            </div>
            <div className="flex-1 min-h-0 overflow-auto" data-testid="print-pick-list">
              {groups.map(([code, list]) => {
                const n = list.filter(i => picked.has(i.id)).length
                return (
                  <div key={code}>
                    <label className="sticky top-0 z-10 flex items-center gap-2 border-b border-slate-200 bg-slate-50 px-2 py-1.5 text-xs cursor-pointer">
                      <input type="checkbox" className="h-4 w-4 accent-sky-600 shrink-0" checked={n === list.length}
                        ref={el => { if (el) el.indeterminate = n > 0 && n < list.length }} onChange={() => setMany(list, n !== list.length)} />
                      <span className="font-mono font-semibold shrink-0">{code}</span>
                      <span className="min-w-0 flex-1 truncate text-slate-500" title={list[0].label.shortName}>{list[0].label.shortName}</span>
                      <span className="shrink-0 tabular-nums text-slate-500">{n}/{list.length}</span>
                    </label>
                    {list.map(it => (
                      <label key={it.id} className="flex items-center gap-2 border-b border-slate-100 px-2 py-1.5 text-xs cursor-pointer hover:bg-slate-50" title={it.label.qr}>
                        <input type="checkbox" className="h-4 w-4 accent-sky-600 shrink-0" checked={picked.has(it.id)} onChange={() => setMany([it], !picked.has(it.id))} />
                        <span className="w-16 shrink-0 whitespace-nowrap">Pallet {Number(it.label.seq) || it.label.seq}</span>
                        <span className="min-w-0 flex-1 truncate tabular-nums text-slate-600">{it.label.cycle ? `Lot ${it.label.cycle} · ` : ''}{temQtyText(it.label.qty, it.label.units)}{manyNcc(list) ? ` · ${nccShort(it)}` : ''}</span>
                        {!!it.prints && <span className="shrink-0 whitespace-nowrap text-[11px] text-slate-400">đã in {it.prints} lần</span>}
                      </label>
                    ))}
                  </div>
                )
              })}
            </div>
          </div>
          <PalletSheetPreview labels={labels} empty="Chọn tem ở danh sách để xem trước" className="flex-1 min-h-0 rounded-lg border border-slate-200" />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="flex-1 text-xs text-slate-600 tabular-nums">{chosen.length} tem · {sheets} tờ A4</span>
          <Button variant="outline" className="h-11 sm:h-9 text-xs" onClick={onClose}>Đóng</Button>
          <Button className="h-11 sm:h-9 text-xs gap-1.5" disabled={!chosen.length} onClick={() => onPrint(chosen)}><Printer className="h-4 w-4" />In {chosen.length} tem</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
