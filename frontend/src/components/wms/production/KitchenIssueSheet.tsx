// PHIẾU XUẤT NGẮN CỦA KHO CHẾ BIẾN (01/01/2027) — kho phụ chỉ có hai kiểu xuất: TIÊU HAO (không có nơi nhận) hoặc TRẢ VỀ KHO CHÍNH.
// Form xe tải (20 dòng trống, Tên khách hàng, Số DO, Loại xe) không hợp việc này. Ở đây chỉ khai mã + lượng + lý do; nơi nhận, số phiếu,
// loại kho do máy chủ điền (`kitchen_issue` — cùng cửa tạo chuyến). Lưu xong vào thẳng phiếu để quét tem như mọi chuyến xuất.
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { AxiosError } from 'axios'
import { Plus, Trash2 } from 'lucide-react'
import { FormSheet } from '@/components/shared/FormSheet'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { QtyInput } from '@/components/shared/QtyInput'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useCreateGDO, useQuickExportGDO } from '@/api/hooks'
import { useProductionStock, type StockMaterial } from '@/api/productionHooks'
import { qtyIntegerError } from '@/utils/qtyUnits'
import { qtyCode } from '@/utils/unitCode'

const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Lỗi không xác định'
type Line = { key: number; mat: StockMaterial | null; qty: number }

export function KitchenIssueSheet({ warehouse, parentName, canQuick, onClose }: {
  warehouse: { id: string; name: string }; parentName: string
  /** kho theo số lượng + quyền xuất luôn ⇒ có thêm nút "Tạo & Xuất luôn" */
  canQuick: boolean; onClose: () => void
}) {
  const navigate = useNavigate()
  const seq = useRef(1)
  const [kind, setKind] = useState<'CONSUME' | 'RETURN'>('CONSUME')
  const [lines, setLines] = useState<Line[]>([{ key: 0, mat: null, qty: 0 }])
  const [reason, setReason] = useState('')
  const [err, setErr] = useState('')
  const create = useCreateGDO(), quick = useQuickExportGDO()
  const busy = create.isPending || quick.isPending
  const patch = (key: number, p: Partial<Line>) => setLines(ls => ls.map(l => l.key === key ? { ...l, ...p } : l))
  const filled = lines.filter(l => l.mat)
  const lineErr = (l: Line) => !l.mat ? null : l.qty > Number(l.mat.available) + 0.0005 ? `Kho chỉ còn ${qtyCode(Number(l.mat.available), l.mat)}` : l.qty > 0 ? qtyIntegerError(l.qty, l.mat) : null
  const ready = filled.length > 0 && filled.every(l => l.qty > 0 && !lineErr(l)) && !busy

  async function submit(now: boolean) {
    setErr('')
    const body = {
      kitchen_issue: kind, reason: reason.trim() || undefined, warehouse_id: warehouse.id,
      delivery_date: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }),
      items: filled.map(l => ({ material_code: l.mat!.material_code, cartons_ordered: l.qty })),
    }
    try {
      const g = now ? await quick.mutateAsync(body) : await create.mutateAsync(body)
      onClose()
      navigate(`/wms/outbound/${g.id}`)
    } catch (e) { setErr(apiMsg(e)) }
  }
  return (
    <FormSheet open onClose={onClose} size="sm" title={`Xuất hàng từ ${warehouse.name}`}
      footer={<>
        <Button variant="outline" size="sm" onClick={onClose}>Hủy</Button>
        {canQuick && <Button variant="outline" size="sm" disabled={!ready} onClick={() => void submit(true)} title="Tạo phiếu, ghi số lượng và trừ tồn trong một bước">{quick.isPending ? 'Đang xuất…' : 'Tạo & Xuất luôn'}</Button>}
        <Button size="sm" disabled={!ready} onClick={() => void submit(false)}>{create.isPending ? 'Đang tạo…' : 'Tạo phiếu'}</Button>
      </>}>
      <div className="space-y-3 text-xs">
        {err && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">{err}</div>}
        <div className="flex overflow-hidden rounded-lg border">
          {([['CONSUME', 'Xuất tiêu hao'], ['RETURN', 'Trả về kho chính']] as const).map(([k, label]) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}
              className={`touch-target flex-1 py-1.5 text-xs font-medium transition-colors ${kind === k ? 'bg-primary text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>{label}</button>
          ))}
        </div>
        {kind === 'RETURN' && <p className="text-slate-600">Nơi nhận: <b>{parentName}</b></p>}
        {lines.map((l, i) => (
          <IssueLine key={l.key} line={l} no={i + 1} warehouseId={warehouse.id} error={lineErr(l)} taken={lines.filter(x => x.key !== l.key && x.mat).map(x => x.mat!.material_id)}
            onChange={p => patch(l.key, p)} onRemove={lines.length > 1 ? () => setLines(ls => ls.filter(x => x.key !== l.key)) : undefined} />
        ))}
        <Button type="button" variant="outline" size="sm" className="h-11 w-full gap-1 sm:h-9" disabled={lines.some(l => !l.mat)}
          onClick={() => setLines(ls => [...ls, { key: seq.current++, mat: null, qty: 0 }])}><Plus className="h-3.5 w-3.5" />Thêm mã</Button>
        <div>
          <Label htmlFor="issue-reason" className="text-xs">Lý do</Label>
          <Input id="issue-reason" value={reason} maxLength={200} onChange={e => setReason(e.target.value)} placeholder={kind === 'RETURN' ? 'VD: thừa sau ca, trả lại' : 'VD: vệ sinh máy, đổ vỡ'} className="mt-0.5 h-11 text-xs sm:h-9" />
        </div>
      </div>
    </FormSheet>
  )
}

function IssueLine({ line, no, warehouseId, taken, error, onChange, onRemove }: {
  line: Line; no: number; warehouseId: string; taken: string[]; error: string | null; onChange: (p: Partial<Line>) => void; onRemove?: () => void
}) {
  const [term, setTerm] = useState('')
  const q = useProductionStock(warehouseId, undefined, useDebouncedValue(term, 250))
  const mats = (q.data?.materials ?? []).filter(m => Number(m.available) > 0 && !taken.includes(m.material_id))
  // tồn đổi trong lúc đang khai (người khác vừa lấy) ⇒ dòng đã chọn theo số mới
  const fresh = line.mat ? mats.find(m => m.material_id === line.mat!.material_id) : undefined
  useEffect(() => { if (fresh && line.mat && Number(fresh.available) !== Number(line.mat.available)) onChange({ mat: fresh }) }, [fresh]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-2 rounded-lg border border-slate-200 p-2" data-issue-line={no}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <Label className="text-xs">Mã hàng {no} <span className="text-red-500">*</span></Label>
          <SingleSelect value={line.mat?.material_id ?? ''} serverSearch onSearchChange={setTerm} loading={q.isFetching} placeholder="Tìm mã / tên đang có ở kho"
            selectedLabel={line.mat ? `${line.mat.material_code} ${line.mat.material_name ?? ''}` : undefined}
            onChange={id => onChange({ mat: mats.find(m => m.material_id === id) ?? null, qty: 0 })}
            options={mats.map(m => ({ value: m.material_id, label: m.material_code, sub: `${m.material_name ?? ''} · còn ${qtyCode(Number(m.available), m)}` }))} />
          {line.mat?.material_name && <p className="mt-1 text-slate-600">{line.mat.material_name}</p>}
          {q.isError && <p className="mt-1 text-red-600">{apiMsg(q.error)}</p>}
        </div>
        {onRemove && <Button type="button" variant="outline" size="sm" className="mt-4 h-11 w-11 shrink-0 p-0 sm:h-9 sm:w-9" onClick={onRemove} aria-label={`Bỏ mã ${no}`}><Trash2 className="h-4 w-4" /></Button>}
      </div>
      {line.mat && (
        <div>
          <div className="flex items-center justify-between gap-2"><Label className="text-xs">Số lượng <span className="text-red-500">*</span></Label>
            <button type="button" className="touch-target text-[11px] text-blue-600 hover:underline" onClick={() => onChange({ qty: Number(line.mat!.available) })}>Lấy hết ({qtyCode(Number(line.mat.available), line.mat)})</button></div>
          <QtyInput value={line.qty} mat={line.mat} onChange={n => onChange({ qty: n })} />
          {error && <p className="mt-1 text-red-600">{error}</p>}
        </div>
      )}
    </div>
  )
}
