// BỒN CỦA MẺ — gắn bồn NGAY TRÊN SƠ ĐỒ QUY TRÌNH (1/12 — user: "bấm Gắn bồn hiện luôn quy trình bồn để gắn trực tiếp cho trực quan";
// "gắn luôn bồn cho mẻ dịch liên quan"; "gom thao tác chọn bồn trộn trong đó luôn, bỏ action sửa bồn").
// Sơ đồ xếp từ trên xuống theo chặng (utils/batchTankPlan): cột Base = mẻ BTP, cột Dịch = mẻ dịch gắn với nó, ô Hoà chung dùng chung cho cả cặp.
// Ô ĐẦU của nhánh = bồn chọn lúc mở mẻ (ghi qua mes_batch_update, bồn đầu tiên nuôi mã lô); các ô SAU ghi qua mes_batch_set_stage_tanks.
// Mỗi mẻ lưu bằng cửa của chính nó; lỗi giữa chừng thì form báo đỏ, bấm Lưu lại chỉ ghi phần còn lại.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { AxiosError } from 'axios'
import { ArrowDown, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { FormSheet } from '@/components/shared/FormSheet'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { useProductionBatch, useProductionTanks, useSetStageTanks, useTankTypes, useUpdateBatch, qaMade, type BatchDetail, type NextTankConflict, type StageWarning } from '@/api/productionHooks'
import { mixOwner, planBands, planMachinesInto, planStart, singleStepView, stagePicks, type PlanNode, type PlanView } from '@/utils/batchTankPlan'

const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Lỗi không xác định'
const nf = (n: number) => Number(n).toLocaleString('vi-VN', { maximumFractionDigits: 1 })
const firstOf = (b: BatchDetail) => (b.tanks?.length ? b.tanks.map(t => t.id) : b.tank_id ? [b.tank_id] : [])
const BOX = { BASE: 'border-sky-300 bg-sky-50/70', DICH: 'border-amber-300 bg-amber-50/70', MIX: 'border-violet-300 bg-violet-50/70' } as const

export function StageTanksSheet({ open, onClose, batch, P }: {
  open: boolean; onClose: () => void; batch: BatchDetail
  /** quyền production của người đang xem */
  P: (action: string) => boolean
}) {
  const selfPart = batch.part === 'DICH' ? 'DICH' : 'BASE'
  // MẺ LIÊN QUAN: mẻ dịch của mẻ BTP này (nhiều mẻ dịch ⇒ chọn một) · hoặc mẻ BTP mà mẻ dịch này gắn vào. Chỉ ghép khi cùng quy trình.
  const rel = (batch.siblings ?? []).filter(s => s.status !== 'CANCELLED')
  const [relId, setRelId] = useState<string | null>(null)
  const pickedRel = rel.find(s => s.id === relId) ?? rel[0]
  const otherQ = useProductionBatch(open && pickedRel ? pickedRel.id : undefined)
  const other = otherQ.data && otherQ.data.id === pickedRel?.id && !!batch.route_view && otherQ.data.route_id === batch.route_id && otherQ.data.part !== batch.part ? otherQ.data : null
  const relLoading = !!pickedRel && otherQ.isLoading
  const { data: tanks = [] } = useProductionTanks(batch.warehouse_id, false, open)
  const { data: types = [] } = useTankTypes(open)
  const save = useSetStageTanks()
  const update = useUpdateBatch()
  const view: PlanView = useMemo(() => batch.route_view ?? singleStepView(selfPart, batch.tanks?.[0]?.tank_type ?? null), [batch.route_view, selfPart, batch.tanks])
  const bands = useMemo(() => planBands(view), [view])
  const twoCols = view.nodes.some(n => n.kind === 'tank' && n.branch === 'DICH') && view.nodes.some(n => n.kind === 'tank' && (n.branch ?? 'BASE') === 'BASE')
  const mates = useMemo(() => [batch, ...(other ? [other] : [])], [batch, other])
  const caps = (d: BatchDetail) => {
    const locked = !!d.stage_locked || d.status !== 'OPEN'
    return { locked, first: !locked && (P('open_batch') || (qaMade(d) && P('approve_qa'))) && !d.movements.length, stage: !locked && (P('open_batch') || P('approve_qa')) }
  }
  const startOf = (d: BatchDetail) => planStart(view, d.part === 'DICH' ? 'DICH' : 'BASE')
  const ownerOf = (n: PlanNode): BatchDetail | null => n.branch === 'MIX' || (n.branch ?? 'BASE') === selfPart ? batch : other
  const [pick, setPick] = useState<Record<string, string[]>>({})
  // 16/12 (rà Gemini): ô người dùng ĐÃ chọn — mẻ liên quan tải xong sau đó chỉ điền các ô còn lại, không xoá lựa chọn dở
  const touched = useRef(new Set<string>())
  const choose = (nodeId: string, ids: string[]) => { touched.current.add(nodeId); setPick(p => ({ ...p, [nodeId]: ids })) }
  const [err, setErr] = useState('')
  const [warn, setWarn] = useState<StageWarning[] | null>(null)
  const [clash, setClash] = useState<NextTankConflict[]>([])
  const plans = mates.map(d => ({ id: d.id, locked: !!d.stage_locked, startNode: startOf(d)?.id ?? null, firstTanks: firstOf(d), plan: (d.stage_plan ?? []).map(s => ({ node_id: s.node_id, tanks: s.tanks.map(t => t.id) })) }))
  const mixId = mixOwner(view, plans), mixLock = mates.find(d => d.id === mixId) ?? null
  useEffect(() => { touched.current = new Set(); setErr(''); setWarn(null); setClash([]) }, [open, batch.id])
  useEffect(() => {
    if (!open) return
    setPick(cur => stagePicks(view, plans, batch.id, cur, touched.current))
  }, [open, batch.id, other?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const used = useMemo(() => new Set(Object.values(pick).flat()), [pick])
  const tyName = (c: string | null) => (c ? types.find(t => t.code === c)?.name ?? c : '')
  const codeOf = (id: string) => tanks.find(t => t.id === id)?.code
    ?? mates.flatMap(d => [...(d.stage_plan ?? []).flatMap(s => s.tanks), ...(d.tanks ?? []), ...(d.tank ? [d.tank] : [])]).find(t => t.id === id)?.code ?? '…'
  const dirtyOf = (d: BatchDetail) => {
    const c = caps(d), st = startOf(d)
    return { first: c.first && !!st && (pick[st.id] ?? []).join() !== firstOf(d).join(),
      stage: c.stage && (d.stage_plan ?? []).some(s => (pick[s.node_id] ?? []).join() !== s.tanks.map(t => t.id).join()) }
  }
  const anyDirty = mates.some(d => { const x = dirtyOf(d); return x.first || x.stage })
  const shut = !!warn && !clash.length   // chỉ còn lời báo để đọc; bồn kế không khớp thì vẫn cho chọn lại ngay tại đây
  const canWrite = mates.some(d => { const c = caps(d); return c.first || c.stage }) && !shut
  // đã in tem ⇒ không để chặng nào trống; bồn chặng đầu luôn phải có
  const blockEmpty = mates.some(d => (!!d.label_at && (d.stage_plan ?? []).some(s => !(pick[s.node_id] ?? []).length)) || (!!startOf(d) && !(pick[startOf(d)!.id] ?? []).length))
  const relabel = mates.filter(d => { const st = startOf(d); return !!st && dirtyOf(d).first && !!pick[st.id]?.length && pick[st.id][0] !== firstOf(d)[0] })
  const busy = save.isPending || update.isPending
  async function doSave() {
    setErr(''); setWarn(null); setClash([])
    try {
      const ws: StageWarning[] = [], cs: NextTankConflict[] = []
      const take = (w?: StageWarning[], c?: NextTankConflict[]) => { ws.push(...(w ?? [])); cs.push(...(c ?? [])) }
      for (const d of mates) {
        const x = dirtyOf(d), st = startOf(d)
        const stages = (d.stage_plan ?? []).map(s => ({ node_id: s.node_id, tank_ids: pick[s.node_id] ?? [] }))
        // đổi cả bồn chặng đầu lẫn chặng sau ⇒ MỘT lệnh: hoán hai bồn cho nhau mà lưu hai lệnh thì lệnh đầu vướng "bồn đang ở chặng kia"
        if (x.first && st) { const r = await update.mutateAsync({ id: d.id, tank_ids: pick[st.id], ...(x.stage ? { stages } : {}) }); take(r.stage_warnings, r.next_conflicts) }
        else if (x.stage) { const r = await save.mutateAsync({ id: d.id, stages }); take(r.warnings, r.next_conflicts) }
      }
      if (ws.length || cs.length) { setWarn(ws); setClash(cs) } else onClose()
    } catch (e) { setErr(apiMsg(e)) }
  }
  const live = tanks.filter(t => t.is_active !== false && !used.has(t.id))
  const nodeBox = (n: PlanNode) => {
    const owner = ownerOf(n)
    const isStart = !!owner && startOf(owner)?.id === n.id
    const c = owner ? caps(owner) : null
    const follow = n.branch === 'MIX' && mixLock && !c?.locked ? mixLock : null   // mẻ này còn sửa được nhưng ô Hoà chung phải theo mẻ kia
    const edit = !!c && !shut && !follow && (isStart ? c.first : c.stage)
    const ids = pick[n.id] ?? []
    const pinned = n.pinned ?? []
    const opts = live.filter(t => (!n.type || (t.tank_type ?? null) === n.type) && (!pinned.length || pinned.includes(t.id)))
      .map(t => {
        // 1/12 (d): bồn đang ĐẶT làm bồn chặng đầu cho mẻ chưa nạp mang mã khác ⇒ khóa sẵn (server chặn cùng luật: mes_batch_set_stage_tanks)
        const taken = isStart ? undefined : t.incoming.find(x => x.batch_id !== owner?.id && !!x.material_code && x.material_code !== owner?.material?.material_code)
        return taken ? { value: t.id, label: t.code, sub: `đã đặt cho mã ${taken.material_code}`, disabled: true }
          : { value: t.id, label: t.code, sub: `còn chỗ ${nf(Number(t.capacity) - Number(t.content))} ${t.unit}${t.lots.length ? ' · đang chứa' : ' · trống'}` }
      })
    const machines = planMachinesInto(view, n.id)
    const into = view.edges.some(e => e.to === n.id)
    return (
      <div key={n.id} className="flex min-w-0 flex-col items-center" data-testid="stage-row" data-stage={n.name} data-branch={n.branch ?? 'BASE'}>
        {into && <span className="flex items-center gap-1 py-0.5 text-[10px] font-semibold text-slate-500"><ArrowDown className="h-3.5 w-3.5" />{machines.length > 0 && <span className="rounded bg-slate-200 px-1 font-mono text-slate-700">{machines.join(', ')}</span>}</span>}
        <div className={`w-full rounded-lg border px-2 py-1.5 ${BOX[(n.branch ?? 'BASE') as keyof typeof BOX]} ${!owner ? 'opacity-50' : ''}`}>
          <p className="text-xs font-semibold text-slate-800">{n.name}{tyName(n.type) && tyName(n.type) !== n.name && <span className="font-normal text-slate-500"> · {tyName(n.type)}</span>}
            {owner && !ids.length && <span className="ml-1 font-semibold text-red-600">chưa chọn</span>}</p>
          {!owner ? <p className="text-[11px] text-slate-500">{relLoading ? 'đang tải…' : selfPart === 'BASE' ? 'chưa có mẻ dịch' : 'chưa gắn mẻ BTP'}</p> : (
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {ids.map((id, i) => (
                <span key={id} data-tank={codeOf(id)} className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900">
                  <span className="font-mono font-semibold">{codeOf(id)}</span>
                  {isStart && i === 0 && <span className="rounded bg-sky-600 px-1 text-[10px] font-bold leading-4 text-white" title="Mã lô lấy mã của bồn đầu tiên">mã lô</span>}
                  {edit && <button type="button" onClick={() => choose(n.id, ids.filter(x => x !== id))} aria-label={`Bỏ bồn ${codeOf(id)}`} className="touch-target -mr-1 inline-flex items-center justify-center rounded p-0.5 hover:bg-slate-100"><X className="h-3 w-3" /></button>}
                </span>
              ))}
              {edit && (opts.length > 0 || !ids.length) && (
                <div className="w-full min-w-0">
                  <SingleSelect value="" onChange={v => { if (v) choose(n.id, [...ids, v]) }} searchable={opts.length > 8} triggerClassName="h-9 sm:h-8 text-xs bg-white"
                    placeholder={opts.length ? (ids.length ? 'Thêm bồn' : 'Chọn bồn') : 'Chưa có bồn đúng loại'} options={opts} />
                </div>
              )}
              {!edit && !ids.length && <span className="text-xs text-slate-400">—</span>}
              {follow && <span className="w-full text-[10px] text-slate-500" data-testid="stage-mix-follow">Theo mẻ <span className="font-mono">{follow.batch_code}</span> (đã đổ bồn)</span>}
            </div>
          )}
        </div>
      </div>
    )
  }
  const head = (d: BatchDetail | null, part: 'BASE' | 'DICH') => (
    <div className={`rounded-md px-2 py-1 text-[11px] ${part === 'BASE' ? 'bg-sky-100 text-sky-900' : 'bg-amber-100 text-amber-900'}`} data-testid={`stage-col-${part}`}>
      <span className="font-semibold">{part === 'BASE' ? 'Mẻ BTP' : 'Mẻ dịch'}</span> {d ? <span className="font-mono font-semibold break-all">{d.batch_code}</span> : <span className="opacity-70">— {relLoading ? 'đang tải…' : part === 'BASE' ? 'chưa gắn' : 'chưa có'}</span>}
      {d && caps(d).locked && <span className="ml-1 rounded bg-white/70 px-1 text-[10px] font-semibold text-slate-600">đã đổ bồn · chỉ xem</span>}
    </div>
  )
  const byPart = (part: 'BASE' | 'DICH') => (selfPart === part ? batch : other)
  return (
    <FormSheet open={open} onClose={onClose} size={twoCols ? 'md' : 'sm'} title={`Bồn của mẻ ${batch.batch_code}`}
      description="Gắn bồn ngay trên quy trình, đọc từ trên xuống. Chọn đủ bồn trước khi in tem; lúc chuyển bồn chỉ chuyển được tới bồn đã chọn ở đây. Bồn đầu tiên của chặng đầu nuôi mã lô: đổi bồn đó thì mã lô đổi, tem đã in phải in lại. Một chặng chọn được nhiều bồn; bồn chặng sau không giữ chỗ. Mẻ đã đổ vào bồn thì chỉ xem."
      footer={<>
        <Button variant="outline" size="sm" className="h-8" onClick={onClose}>{canWrite && !warn ? 'Hủy' : 'Đóng'}</Button>
        {canWrite && <Button size="sm" className="h-8" disabled={!anyDirty || blockEmpty || busy} onClick={() => void doSave()} data-testid="stage-save">{busy ? 'Đang lưu…' : 'Lưu'}</Button>}
      </>}>
      <div className="space-y-2" data-testid="stage-sheet">
        {err && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" data-testid="stage-error">{err}</div>}
        {clash.length > 0 && (
          <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800" data-testid="stage-clash">
            <p className="font-semibold">Đã lưu, nhưng bồn kế tiếp không khớp với mẻ đi chung:</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">{clash.map(c => (
              <li key={c.tank + c.batch}>Chung bồn <b className="font-mono">{c.tank}</b> với mẻ <b className="font-mono">{c.batch}</b>: mẻ này {c.mine_final ? 'rót tại đây' : <>sang <b className="font-mono">{c.mine.join(', ') || 'chặng kế'}</b></>}, mẻ kia {c.theirs_final ? 'rót tại đây' : <>sang <b className="font-mono">{c.theirs.join(', ') || 'chặng kế'}</b></>}</li>))}</ul>
            <p className="mt-1">{clash.some(c => !!c.mine_final !== !!c.theirs_final) ? 'Mẻ chờ rót và mẻ còn phải chuyển tiếp không đổ chung một bồn được. Chọn bồn khác, hoặc đợi bồn trống.' : 'Hai mẻ đã hoà vào nhau thì chỉ chuyển được sang một bồn. Chọn lại cho hai mẻ có chung bồn kế tiếp.'}</p>
          </div>
        )}
        {warn && warn.length > 0 && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="stage-warn">
            <p className="font-semibold">Đã lưu. Bồn cũng đang được mẻ khác chọn:</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">{warn.map(w => <li key={w.tank + w.batch}>Bồn <b className="font-mono">{w.tank}</b> — mẻ <b className="font-mono">{w.batch}</b></li>)}</ul>
          </div>
        )}
        {selfPart === 'BASE' && rel.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600" data-testid="stage-rel-pick">Mẻ dịch:
            {rel.map(s => <button key={s.id} type="button" onClick={() => { view.nodes.filter(n => n.branch === 'DICH').forEach(n => touched.current.delete(n.id)); setRelId(s.id) }} aria-pressed={s.id === pickedRel?.id}
              className={`touch-target rounded-md border px-2 py-0.5 font-mono font-semibold ${s.id === pickedRel?.id ? 'border-amber-500 bg-amber-100 text-amber-900' : 'border-slate-200 bg-white text-slate-700'}`}>{s.batch_code}</button>)}
          </div>
        )}
        {twoCols && <div className="grid grid-cols-2 gap-2">{head(byPart('BASE'), 'BASE')}{head(byPart('DICH'), 'DICH')}</div>}
        <div data-testid="stage-diagram" className="space-y-0.5">
          {bands.map(b => (
            <div key={b.rank} data-rank={b.rank}>
              {(b.base.length > 0 || b.dich.length > 0) && (
                <div className={twoCols ? 'grid grid-cols-2 gap-2' : ''}>
                  <div className="space-y-0.5">{b.base.map(nodeBox)}</div>
                  {twoCols && <div className="space-y-0.5">{b.dich.map(nodeBox)}</div>}
                  {!twoCols && b.dich.map(nodeBox)}
                </div>
              )}
              {b.mix.map(nodeBox)}
              {b.fill.map(n => (
                <div key={n.id} className="flex flex-col items-center">
                  <ArrowDown className="my-0.5 h-3.5 w-3.5 text-slate-500" />
                  <span className="rounded-full border border-emerald-400 bg-emerald-50 px-3 py-0.5 text-xs font-semibold text-emerald-800">{n.name || 'Rót'}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
        {relabel.map(d => <p key={d.id} className="text-[11px] text-amber-700" data-testid="stage-relabel">Mã lô của {d.batch_code} sẽ đổi theo bồn {codeOf(pick[startOf(d)!.id][0])}{d.label_at ? ' — in lại tem sau khi lưu' : ''}.</p>)}
        {canWrite && blockEmpty && <p className="text-[11px] text-red-600">Bồn chặng đầu phải có; mẻ đã in tem thì mỗi chặng phải còn ít nhất một bồn.</p>}
      </div>
    </FormSheet>
  )
}
