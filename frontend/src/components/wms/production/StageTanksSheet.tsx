// BỒN CỦA MẺ — MỘT form cho mọi chặng (1/12 — user: "gom thao tác chọn bồn trộn trong đó luôn, bỏ action sửa bồn").
// Chặng ĐẦU (Trộn): bồn chọn lúc mở mẻ, đổi được tới khi mẻ có dòng sổ bồn (bồn đầu tiên nuôi mã lô) — ghi qua cửa Sửa mẻ (mes_batch_update).
// Các chặng SAU (Đệm, Asep…): mỗi chặng MỘT HOẶC NHIỀU bồn đúng loại, phải xong trước khi in tem; đã đổ vào bồn thì khoá.
// Luật kiểm ở hàm DB mes_batch_update · mes_batch_set_stage_tanks.
import { useEffect, useMemo, useState } from 'react'
import type { AxiosError } from 'axios'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { FormSheet } from '@/components/shared/FormSheet'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { useProductionTanks, useSetStageTanks, useTankTypes, useUpdateBatch, type BatchDetail, type StageWarning } from '@/api/productionHooks'

const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Lỗi không xác định'
const nf = (n: number) => Number(n).toLocaleString('vi-VN', { maximumFractionDigits: 1 })
const firstOf = (b: BatchDetail) => (b.tanks?.length ? b.tanks.map(t => t.id) : b.tank_id ? [b.tank_id] : [])

export function StageTanksSheet({ open, onClose, batch, canEdit, canEditFirst }: {
  open: boolean; onClose: () => void; batch: BatchDetail
  /** sửa bồn các chặng SAU (quyền Mở mẻ / QA duyệt phiếu, mẻ chưa đổ bồn) */
  canEdit: boolean
  /** sửa bồn chặng ĐẦU (quyền sửa mẻ, mẻ chưa có dòng sổ bồn) */
  canEditFirst: boolean
}) {
  const stages = batch.stage_plan ?? []
  const locked = !!batch.stage_locked || batch.status !== 'OPEN'
  const editable = canEdit && !locked
  const firstEditable = canEditFirst && !locked
  const { data: tanks = [] } = useProductionTanks(batch.warehouse_id, false, open)
  const { data: types = [] } = useTankTypes(open)
  const save = useSetStageTanks()
  const update = useUpdateBatch()
  const [first, setFirst] = useState<string[]>([])
  const [pick, setPick] = useState<Record<string, string[]>>({})
  const [err, setErr] = useState('')
  const [warn, setWarn] = useState<StageWarning[] | null>(null)
  useEffect(() => {
    if (!open) return
    setFirst(firstOf(batch)); setPick(Object.fromEntries(stages.map(s => [s.node_id, s.tanks.map(t => t.id)]))); setErr(''); setWarn(null)
  }, [open, batch.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const orig = useMemo(() => firstOf(batch), [batch.tanks, batch.tank_id]) // eslint-disable-line react-hooks/exhaustive-deps
  const firstType = batch.tanks?.[0]?.tank_type ?? null
  const used = useMemo(() => new Set([...first, ...Object.values(pick).flat()]), [first, pick])
  const tyName = (c: string | null) => (c ? types.find(t => t.code === c)?.name ?? c : 'chưa có loại')
  const codeOf = (id: string) => tanks.find(t => t.id === id)?.code ?? stages.flatMap(s => s.tanks).find(t => t.id === id)?.code
    ?? (batch.tanks ?? []).find(t => t.id === id)?.code ?? (batch.tank?.id === id ? batch.tank.code : undefined) ?? '…'
  const optOf = (t: (typeof tanks)[number]) => ({ value: t.id, label: t.code, sub: `còn chỗ ${nf(Number(t.capacity) - Number(t.content))} ${t.unit}${t.lots.length ? ' · đang chứa' : ' · trống'}` })
  const missing = stages.filter(s => !(pick[s.node_id] ?? []).length)
  const stageDirty = editable && stages.some(s => (pick[s.node_id] ?? []).join() !== s.tanks.map(t => t.id).join())
  const firstDirty = firstEditable && first.join() !== orig.join()
  // đã in tem ⇒ không được để chặng nào trống; chưa in tem thì lưu dần được (in tem sẽ đòi đủ)
  const blockEmpty = !!batch.label_at && missing.length > 0
  const busy = save.isPending || update.isPending
  async function doSave() {
    setErr('')
    try {
      // chặng đầu trước (đổi bồn đầu ⇒ mã lô đổi); lỗi ở bước sau thì bước trước đã lưu — form báo đỏ, bấm Lưu lại chỉ ghi phần còn lại
      if (firstDirty) await update.mutateAsync({ id: batch.id, tank_ids: first })
      if (stageDirty) {
        const r = await save.mutateAsync({ id: batch.id, stages: stages.map(s => ({ node_id: s.node_id, tank_ids: pick[s.node_id] ?? [] })) })
        if (r.warnings?.length) { setWarn(r.warnings); return }
      }
      onClose()
    } catch (e) { setErr(apiMsg(e)) }
  }
  const canWrite = (editable || firstEditable) && !warn
  const row = (key: string, name: string, type: string | null, ids: string[], set: (v: string[]) => void, edit: boolean, opts: { value: string; label: string; sub: string }[], lotTag: boolean) => (
    <div key={key} data-testid="stage-row" data-stage={name}>
      <Label className="text-xs">{name} <span className="font-normal text-slate-500">· {tyName(type)}</span>{!ids.length && <span className="ml-1 text-red-600">— chưa chọn</span>}</Label>
      <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
        {ids.map((id, i) => (
          <span key={id} data-tank={codeOf(id)} className="inline-flex items-center gap-1 rounded-md border border-sky-300 bg-sky-50 px-2 py-1 text-xs text-sky-900">
            <span className="font-mono font-semibold">{codeOf(id)}</span>
            {lotTag && i === 0 && <span className="rounded bg-sky-600 px-1 text-[9px] font-bold leading-4 text-white" title="Mã lô lấy mã của bồn đầu tiên">mã lô</span>}
            {edit && <button type="button" onClick={() => set(ids.filter(x => x !== id))} aria-label={`Bỏ bồn ${codeOf(id)}`} className="touch-target -mr-1 inline-flex items-center justify-center rounded p-0.5 hover:bg-white/70"><X className="h-3 w-3" /></button>}
          </span>
        ))}
        {edit && (opts.length > 0 || !ids.length) && (
          <div className="w-full sm:w-64">
            <SingleSelect value="" onChange={v => { if (v) set([...ids, v]) }} searchable={opts.length > 8} triggerClassName="h-9 sm:h-8 text-xs"
              placeholder={opts.length ? (ids.length ? 'Thêm bồn' : 'Chọn bồn') : 'Chưa có bồn đúng loại'} options={opts} />
          </div>
        )}
        {!edit && !ids.length && <span className="text-xs text-slate-400">—</span>}
      </div>
    </div>
  )
  const live = tanks.filter(t => t.is_active !== false && !used.has(t.id))
  return (
    <FormSheet open={open} onClose={onClose} widthClass="sm:max-w-xl" title={`Bồn của mẻ ${batch.batch_code}`}
      description={locked ? 'Đã đổ vào bồn — chỉ xem.' : 'Chọn bồn cho từng chặng trước khi in tem. Lúc chuyển bồn chỉ chuyển được tới bồn đã chọn ở đây. Bồn đầu tiên của chặng đầu nuôi mã lô: đổi bồn đó thì mã lô đổi, tem đã in phải in lại. Một chặng chọn được nhiều bồn; bồn chặng sau không giữ chỗ.'}
      footer={<>
        <Button variant="outline" size="sm" className="h-8" onClick={onClose}>{canWrite ? 'Huỷ' : 'Đóng'}</Button>
        {canWrite && <Button size="sm" className="h-8" disabled={(!stageDirty && !firstDirty) || blockEmpty || !first.length || busy} onClick={() => void doSave()} data-testid="stage-save">{busy ? 'Đang lưu…' : 'Lưu'}</Button>}
      </>}>
      <div className="space-y-3" data-testid="stage-sheet">
        {err && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" data-testid="stage-error">{err}</div>}
        {warn && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="stage-warn">
            <p className="font-semibold">Đã lưu. Bồn cũng đang được mẻ khác chọn:</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">{warn.map(w => <li key={w.tank + w.batch}>Bồn <b className="font-mono">{w.tank}</b> — mẻ <b className="font-mono">{w.batch}</b></li>)}</ul>
          </div>
        )}
        <div data-testid="stage-first">
          {row('first', batch.route_steps?.[0] ?? 'Chặng đầu', firstType, first, setFirst, firstEditable,
            live.filter(t => !firstType || (t.tank_type ?? null) === firstType).map(optOf), first.length > 1 || firstEditable)}
        </div>
        {firstDirty && first[0] !== orig[0] && !!first.length && <p className="text-[11px] text-amber-700" data-testid="stage-relabel">Mã lô sẽ đổi theo bồn {codeOf(first[0])}{batch.label_at ? ' — in lại tem sau khi lưu' : ''}.</p>}
        {stages.map(s => row(s.node_id, s.name, s.type, pick[s.node_id] ?? [], v => setPick(p => ({ ...p, [s.node_id]: v })), editable,
          live.filter(t => (t.tank_type ?? null) === s.type && (!s.pinned.length || s.pinned.includes(t.id))).map(optOf), false))}
        {editable && blockEmpty && <p className="text-[11px] text-red-600">Mẻ đã in tem — mỗi chặng phải còn ít nhất một bồn.</p>}
      </div>
    </FormSheet>
  )
}
