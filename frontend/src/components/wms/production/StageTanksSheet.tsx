// BỒN CÁC CHẶNG SAU CỦA MẺ (1/12 — user: "phải xử lý ở Mẻ … tại bước in tem QR là phải chọn xong bồn rồi. Không cho sửa nếu đã đổ vào bồn").
// Mỗi chặng sau chặng đầu (Đệm, Asep…) chọn MỘT HOẶC NHIỀU bồn đúng loại. Lúc chuyển bồn chỉ chuyển được tới bồn đã chọn ở đây.
// Bồn chặng đầu (Trộn) chọn lúc mở mẻ — sửa ở form Sửa mẻ. Luật kiểm ở hàm DB mes_batch_set_stage_tanks.
import { useEffect, useMemo, useState } from 'react'
import type { AxiosError } from 'axios'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { FormSheet } from '@/components/shared/FormSheet'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { useProductionTanks, useSetStageTanks, useTankTypes, type BatchDetail, type StageWarning } from '@/api/productionHooks'

const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Lỗi không xác định'
const nf = (n: number) => Number(n).toLocaleString('vi-VN', { maximumFractionDigits: 1 })

export function StageTanksSheet({ open, onClose, batch, canEdit }: { open: boolean; onClose: () => void; batch: BatchDetail; canEdit: boolean }) {
  const stages = batch.stage_plan ?? []
  const locked = !!batch.stage_locked || batch.status !== 'OPEN'
  const editable = canEdit && !locked
  const { data: tanks = [] } = useProductionTanks(batch.warehouse_id, false, open)
  const { data: types = [] } = useTankTypes(open)
  const save = useSetStageTanks()
  const [pick, setPick] = useState<Record<string, string[]>>({})
  const [err, setErr] = useState('')
  const [warn, setWarn] = useState<StageWarning[] | null>(null)
  useEffect(() => {
    if (!open) return
    setPick(Object.fromEntries(stages.map(s => [s.node_id, s.tanks.map(t => t.id)]))); setErr(''); setWarn(null)
  }, [open, batch.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const firstIds = useMemo(() => new Set((batch.tanks?.length ? batch.tanks.map(t => t.id) : batch.tank_id ? [batch.tank_id] : [])), [batch.tanks, batch.tank_id])
  const used = useMemo(() => new Set(Object.values(pick).flat()), [pick])
  const tyName = (c: string | null) => (c ? types.find(t => t.code === c)?.name ?? c : 'chưa có loại')
  const codeOf = (id: string) => tanks.find(t => t.id === id)?.code ?? stages.flatMap(s => s.tanks).find(t => t.id === id)?.code
    ?? (batch.tanks ?? []).find(t => t.id === id)?.code ?? (batch.tank?.id === id ? batch.tank.code : undefined) ?? '…'
  const missing = stages.filter(s => !(pick[s.node_id] ?? []).length)
  const dirty = stages.some(s => (pick[s.node_id] ?? []).join() !== s.tanks.map(t => t.id).join())
  // đã in tem ⇒ không được để chặng nào trống; chưa in tem thì lưu dần được (in tem sẽ đòi đủ)
  const blockEmpty = !!batch.label_at && missing.length > 0
  async function doSave() {
    setErr('')
    try {
      const r = await save.mutateAsync({ id: batch.id, stages: stages.map(s => ({ node_id: s.node_id, tank_ids: pick[s.node_id] ?? [] })) })
      if (r.warnings?.length) setWarn(r.warnings); else onClose()
    } catch (e) { setErr(apiMsg(e)) }
  }
  return (
    <FormSheet open={open} onClose={onClose} widthClass="sm:max-w-xl" title={`Bồn các chặng sau — mẻ ${batch.batch_code}`}
      description={locked ? 'Mẻ đã đổ vào bồn — bồn các chặng không sửa được nữa.' : 'Chọn bồn cho từng chặng trước khi in tem. Lúc chuyển bồn chỉ chuyển được tới bồn đã chọn ở đây.'}
      footer={<>
        <Button variant="outline" size="sm" className="h-8" onClick={onClose}>{editable && !warn ? 'Huỷ' : 'Đóng'}</Button>
        {editable && !warn && <Button size="sm" className="h-8" disabled={!dirty || blockEmpty || save.isPending} onClick={() => void doSave()} data-testid="stage-save">{save.isPending ? 'Đang lưu…' : 'Lưu bồn các chặng'}</Button>}
      </>}>
      <div className="space-y-3" data-testid="stage-sheet">
        {err && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" data-testid="stage-error">{err}</div>}
        {warn && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="stage-warn">
            <p className="font-semibold">Đã lưu. Lưu ý — bồn cũng đang được mẻ khác chọn (không giữ chỗ, kiểm sức chứa lúc chuyển):</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">{warn.map(w => <li key={w.tank + w.batch}>Bồn <b className="font-mono">{w.tank}</b> — mẻ <b className="font-mono">{w.batch}</b></li>)}</ul>
          </div>
        )}
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
          <span className="text-slate-500">Chặng đầu (chọn lúc mở mẻ):</span> <b className="font-mono text-slate-800">{[...firstIds].map(codeOf).join(', ') || '—'}</b>
        </div>
        {stages.map(s => {
          const ids = pick[s.node_id] ?? []
          const opts = tanks.filter(t => t.is_active !== false && (t.tank_type ?? null) === s.type && (!s.pinned.length || s.pinned.includes(t.id)) && !used.has(t.id) && !firstIds.has(t.id))
            .map(t => ({ value: t.id, label: t.code, sub: `còn chỗ ${nf(Number(t.capacity) - Number(t.content))} ${t.unit}${t.lots.length ? ' · đang chứa' : ' · trống'}` }))
          return (
            <div key={s.node_id} data-testid="stage-row" data-stage={s.name}>
              <Label className="text-xs">Chặng {s.name} <span className="font-normal text-slate-500">· bồn loại {tyName(s.type)}</span>{!ids.length && <span className="ml-1 text-red-600">— chưa chọn</span>}</Label>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                {ids.map(id => (
                  <span key={id} data-tank={codeOf(id)} className="inline-flex items-center gap-1 rounded-md border border-sky-300 bg-sky-50 px-2 py-1 text-xs text-sky-900">
                    <span className="font-mono font-semibold">{codeOf(id)}</span>
                    {editable && <button type="button" onClick={() => setPick(p => ({ ...p, [s.node_id]: ids.filter(x => x !== id) }))} aria-label={`Bỏ bồn ${codeOf(id)}`} className="touch-target -mr-1 inline-flex items-center justify-center rounded p-0.5 hover:bg-white/70"><X className="h-3 w-3" /></button>}
                  </span>
                ))}
                {editable && (opts.length > 0 || !ids.length) && (
                  <div className="w-full sm:w-64">
                    <SingleSelect value="" onChange={v => { if (v) setPick(p => ({ ...p, [s.node_id]: [...ids, v] })) }} searchable={opts.length > 8} triggerClassName="h-9 sm:h-8 text-xs"
                      placeholder={opts.length ? (ids.length ? 'Thêm bồn' : 'Chọn bồn') : 'Kho chưa có bồn đúng loại còn trống lựa chọn'} options={opts} />
                  </div>
                )}
                {!editable && !ids.length && <span className="text-xs text-slate-400">—</span>}
              </div>
              {editable && !opts.length && !ids.length && <p className="mt-0.5 text-[11px] text-red-600">Kho chưa có bồn loại "{tyName(s.type)}" — khai bồn ở trang Bồn.</p>}
            </div>
          )
        })}
        {editable && blockEmpty && <p className="text-[11px] text-red-600">Mẻ đã in tem — mỗi chặng phải còn ít nhất một bồn.</p>}
        {editable && !batch.label_at && missing.length > 0 && <p className="text-[11px] text-amber-700">Còn {missing.length} chặng chưa chọn bồn — chưa in tem được cho tới khi chọn đủ.</p>}
      </div>
    </FormSheet>
  )
}
