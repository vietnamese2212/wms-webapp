// THAO TÁC BỒN DÙNG CHUNG (2/12 — user: "thao tác trên mẻ làm được mọi việc … các thao tác ở trên Bồn cũng làm được … khi mở detail thì hiện
// các lựa chọn tiếp theo, hoặc lựa chọn ngược trở lại, hiện tất cả đang dấu trong ⋮"). MỘT bộ luật cho hai màn (trang mẻ · màn Bồn):
//   • `useTankOps().actsFor(bồn)` trả các việc làm được trên bồn, chia ba nhóm: KẾ TIẾP (QA bồn · chuyển sang chặng kế · xác nhận rót · xả bỏ),
//     QUAY LẠI (gỡ QA bồn · hủy lần chuyển cuối) và KHÁC (điều chỉnh mức · sổ bồn…). Nút nào hiện là do quyền + tình trạng bồn — server kiểm lại.
//   • `node` = các form của những việc đó (một bản, khỏi mỗi màn dựng một bộ).
// Xả bỏ không có lối gỡ (user chốt: dịch đã đổ thật) — bấm nhầm thì Điều chỉnh mức kèm lý do.
import { useEffect, useState, type ComponentType } from 'react'
import { useNavigate } from 'react-router-dom'
import type { AxiosError } from 'axios'
import { ArrowLeftRight, Gauge, Trash2, History, ShieldCheck, Undo2, GlassWater, BookOpen, ArrowDownToLine } from 'lucide-react'
import { FormSheet } from '@/components/shared/FormSheet'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { TankOpSheet, TankMovesSheet, nfQty, type TankOp } from '@/components/wms/production/TankSheets'
import { TankQaSheet } from '@/components/wms/production/BatchFlow'
import { useTankDraw, useTankQa, useTankTransferUndo, type TankRow } from '@/api/productionHooks'
import { useAuthStore } from '@/stores/authStore'
import { useCanSeePath } from '@/hooks/useCanSeePath'
import { can, type ModulePermissions } from '@/config/permissions'
import { parseVnNumber, vnNumberInput } from '@/utils/vnNumber'

const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Lỗi không xác định'

export type TankActGroup = 'next' | 'back' | 'more'
export interface TankAct {
  key: string; group: TankActGroup; label: string; icon: ComponentType<{ className?: string }>
  /** việc TỚI LƯỢT của bồn (nút nền đậm) */
  primary?: boolean; danger?: boolean; disabled?: boolean; tip?: string; onClick: () => void
}
type Kind = TankOp | 'QA' | 'MOVES' | 'DRAW' | 'UNDO_QA' | 'UNDO_TRANSFER'

/** lần CHUYỂN TỚI gần nhất của dịch đang nằm trong bồn (đọc đường đi của các lô) — để ghi rõ "Hủy chuyển X → Y" */
export function lastTransferIn(t: TankRow): { from_code: string | null; at: string } | null {
  let best: { from_code: string | null; at: string } | null = null
  for (const l of t.lots) for (const p of l.path ?? []) {
    if (p.tank_id !== t.id || p.kind !== 'TRANSFER_IN') continue
    if (!best || p.at > best.at) best = { from_code: p.from_code, at: p.at }
  }
  return best
}

export function useTankOps(tanks: TankRow[], opts: { fill?: boolean } = {}) {
  const navigate = useNavigate()
  const canSeePath = useCanSeePath()
  const perms = useAuthStore(s => s.user)?.module_permissions as ModulePermissions | null ?? null
  const canOps = can(perms, 'production', 'tank_ops')
  const canQa = can(perms, 'production', 'qa_release')
  const canPacking = canSeePath('/wms/packing')
  const [cur, setCur] = useState<{ id: string; kind: Kind } | null>(null)
  const open = (t: TankRow, kind: Kind) => setCur({ id: t.id, kind })
  const close = () => setCur(null)
  // bồn lấy lại từ danh sách đang sống (realtime) — người khác vừa rút / nạp thì form tính theo số mới
  const tank = cur ? tanks.find(t => t.id === cur.id) ?? null : null

  function actsFor(t: TankRow): TankAct[] {
    const out: TankAct[] = []
    const has = Number(t.content) > 0
    const routed = !!t.steps?.length
    const final = routed ? !!t.can_draw : true
    // mẻ bị loại ở bồn khác thì bồn này cũng chỉ được xả bỏ, cho tới khi QA kết luận lại
    const rejected = t.qa_state === 'REJECTED' || !!t.batch_rejected
    const released = t.qa_state === 'RELEASED' && !rejected
    const onlyDiscard = 'Mẻ đã bị QA loại — dịch còn trong bồn chỉ được xả bỏ'
    // ── KẾ TIẾP ──
    if (canQa && t.lots.length > 0 && !released)
      out.push({ key: 'qa', group: 'next', label: 'QA bồn', icon: ShieldCheck, primary: t.qa_state === 'HOLD', tip: 'QA đạt / không đạt cho mọi mẻ trong bồn', onClick: () => open(t, 'QA') })
    if (canOps && has && routed && !final)
      out.push({ key: 'move', group: 'next', label: 'Chuyển sang chặng kế', icon: ArrowLeftRight, primary: released, disabled: rejected, tip: rejected ? onlyDiscard : 'Chuyển dịch sang bồn của chặng kế tiếp (bồn đã chọn trên mẻ)', onClick: () => open(t, 'TRANSFER') })
    if (has && final) {
      const run = t.runs?.[0]
      if (run) {
        // bồn đang có trang Sổ đóng gói mở ⇒ lượng rót khai lúc đóng trang sổ (server chặn cửa còn lại)
        out.push({ key: 'run', group: 'next', label: `Đang rót — trang sổ máy ${run.machine_code}`, icon: BookOpen, primary: released && canPacking, disabled: !canPacking,
          tip: canPacking ? 'Bồn đang có trang Sổ đóng gói mở — khai lượng rót khi đóng trang sổ' : 'Bồn đang có trang Sổ đóng gói mở — lượng rót khai khi người phụ trách đóng trang sổ đó', onClick: () => navigate('/wms/packing') })
      } else {
        if (canOps) out.push({ key: 'draw', group: 'next', label: 'Xác nhận rót', icon: GlassWater, primary: released, disabled: rejected, tip: rejected ? onlyDiscard : 'Khai lượng đã rót; chọn "Rót xong" thì phần còn lại ghi xả bỏ, bồn về trống', onClick: () => open(t, 'DRAW') })
        if (canPacking) out.push({ key: 'run', group: 'more', label: 'Sổ đóng gói', icon: BookOpen, tip: 'Mở trang Sổ đóng gói để rót có pallet thành phẩm (truy xuất lô)', onClick: () => navigate('/wms/packing') })
      }
    }
    if (canOps && has)
      out.push({ key: 'discard', group: 'next', label: 'Xả bỏ', icon: Trash2, danger: true, tip: 'Đổ bỏ dịch trong bồn (bắt buộc lý do) — không gỡ lại được', onClick: () => open(t, 'DISCARD') })
    // ── QUAY LẠI ──
    if (canQa && t.lots.length > 0 && (t.qa_state === 'RELEASED' || t.qa_state === 'REJECTED'))
      out.push({ key: 'undo-qa', group: 'back', label: 'Gỡ QA bồn', icon: Undo2, tip: 'Đưa bồn về "Chờ QA" (bắt buộc lý do) — bấm nhầm đạt / không đạt', onClick: () => open(t, 'UNDO_QA') })
    const lt = lastTransferIn(t)
    if (canOps && lt && t.can_undo_transfer !== false)
      out.push({ key: 'undo-move', group: 'back', label: `Hủy chuyển ${lt.from_code ?? '?'} → ${t.code}`, icon: Undo2, tip: 'Trả dịch về bồn trước — chỉ khi sau lần chuyển chưa có thao tác nào khác', onClick: () => open(t, 'UNDO_TRANSFER') })
    // ── KHÁC ──
    if (canOps && opts.fill && t.is_active)
      out.push({ key: 'fill', group: 'more', label: 'Nạp từ mẻ', icon: ArrowDownToLine, onClick: () => open(t, 'FILL') })
    if (canOps && has && !routed)
      out.push({ key: 'move', group: 'more', label: 'Chuyển sang bồn khác', icon: ArrowLeftRight, disabled: rejected, tip: rejected ? onlyDiscard : undefined, onClick: () => open(t, 'TRANSFER') })
    if (canOps && t.lots.length > 0)
      out.push({ key: 'adjust', group: 'more', label: 'Điều chỉnh mức', icon: Gauge, tip: 'Khớp mức bồn với đồng hồ (bắt buộc lý do)', onClick: () => open(t, 'ADJUST') })
    out.push({ key: 'moves', group: 'more', label: 'Sổ bồn', icon: History, onClick: () => open(t, 'MOVES') })
    return out
  }

  const k = cur?.kind
  const isOp = k === 'FILL' || k === 'TRANSFER' || k === 'ADJUST' || k === 'DISCARD'
  const node = (
    <>
      <TankOpSheet open={!!cur && isOp} onClose={close} tank={isOp ? tank : null} op={isOp ? (k as TankOp) : 'FILL'} />
      <TankQaSheet open={k === 'QA'} onClose={close} tank={k === 'QA' ? tank : null} />
      <TankMovesSheet open={k === 'MOVES'} onClose={close} tank={k === 'MOVES' ? tank : null} />
      <TankDrawSheet open={k === 'DRAW'} onClose={close} tank={k === 'DRAW' ? tank : null} />
      <TankUndoSheet open={k === 'UNDO_QA' || k === 'UNDO_TRANSFER'} onClose={close} tank={k === 'UNDO_QA' || k === 'UNDO_TRANSFER' ? tank : null} kind={k === 'UNDO_TRANSFER' ? 'TRANSFER' : 'QA'} />
    </>
  )
  return { actsFor, open, close, node, busy: !!cur }
}

/** Hàng nút của một nhóm việc — chữ đầy đủ, không giấu trong ⋮ */
export function TankActButtons({ acts, size = 'md' }: { acts: TankAct[]; size?: 'sm' | 'md' }) {
  if (!acts.length) return null
  const h = size === 'sm' ? 'min-h-7 px-2 py-0.5 text-[11px]' : 'min-h-[36px] px-2.5 py-1.5 text-xs'
  return (
    <div className="flex flex-wrap gap-1.5">
      {acts.map(a => (
        <button key={a.key + a.label} type="button" disabled={a.disabled} title={a.tip} onClick={e => { e.stopPropagation(); a.onClick() }} data-act={a.key}
          className={`inline-flex max-w-full items-center gap-1 rounded-md border text-left font-semibold leading-tight transition-colors disabled:opacity-60 ${h} ${
            a.danger ? 'border-red-200 bg-white text-red-700 hover:bg-red-50'
            : a.primary ? 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700'
            : a.group === 'back' ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}>
          <a.icon className="h-3.5 w-3.5 shrink-0" />{a.label}
        </button>
      ))}
    </div>
  )
}

/** XÁC NHẬN RÓT — khai lượng đã rót; "Rót xong" ⇒ phần còn lại ghi xả bỏ, bồn về trống (user chốt 2/12) */
export function TankDrawSheet({ open, onClose, tank }: { open: boolean; onClose: () => void; tank: TankRow | null }) {
  const [qty, setQty] = useState(''); const [finish, setFinish] = useState(false); const [machine, setMachine] = useState(''); const [note, setNote] = useState(''); const [err, setErr] = useState('')
  const draw = useTankDraw()
  useEffect(() => { if (open) { setQty(''); setFinish(false); setMachine(''); setNote(''); setErr('') } }, [open])
  if (!tank) return null
  const u = tank.unit
  const qtyN = qty.trim() ? parseVnNumber(qty) : 0
  const over = qtyN != null && qtyN > tank.content + 1e-9
  const left = qtyN != null ? Math.max(0, Math.round((tank.content - qtyN) * 1000) / 1000) : null
  const ok = qtyN != null && !over && (qtyN > 0 || finish)
  async function save() {
    if (!tank || qtyN == null) return
    setErr('')
    try { await draw.mutateAsync({ tankId: tank.id, qty: qtyN, finish, machine_code: machine.trim() || undefined, reason: note.trim() || undefined }); onClose() } catch (e) { setErr(apiMsg(e)) }
  }
  return (
    <FormSheet open={open} onClose={onClose} title={`Xác nhận rót — bồn ${tank.code}`}
      description={`Đang chứa ${nfQty(tank.content)} ${u}${tank.lots.length > 1 ? ' · bồn có nhiều mẻ: lượng rót chia theo tỷ lệ còn lại của từng mẻ' : ''}`}
      footer={<>
        <Button variant="outline" size="sm" className="h-8" onClick={onClose}>Hủy</Button>
        <Button size="sm" className="h-8" disabled={!ok || draw.isPending} onClick={() => void save()} data-testid="draw-save">{draw.isPending ? 'Đang ghi…' : finish ? 'Rót xong' : 'Xác nhận rót'}</Button>
      </>}>
      <div className="space-y-3" data-testid="draw-sheet">
        <div>
          <div className="flex items-center justify-between gap-2">
            <Label className="text-xs">Lượng đã rót ({u})</Label>
            <button type="button" className="text-[11px] text-blue-600 hover:underline touch-target" onClick={() => setQty(vnNumberInput(tank.content))}>Hết bồn ({nfQty(tank.content)} {u})</button>
          </div>
          <Input value={qty} onChange={e => setQty(e.target.value)} inputMode="decimal" autoFocus aria-label="Lượng đã rót" data-testid="draw-qty"
            onKeyDown={e => { if (e.key === 'Enter' && ok && !draw.isPending) void save() }} className={`h-9 sm:h-8 text-sm mt-0.5 ${over ? 'border-red-400' : ''}`} />
          {over && <p className="text-[11px] text-red-600 mt-0.5">Bồn chỉ đang chứa {nfQty(tank.content)} {u}</p>}
        </div>
        <label htmlFor="draw-finish" className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2">
          <span className="text-xs"><span className="font-semibold">Rót xong</span><br />
            <span className={left ? 'text-amber-800 font-semibold' : 'text-slate-500'} data-testid="draw-left">
              {left == null ? '' : left > 0 ? `Bồn còn ${nfQty(left)} ${u} — ghi là xả bỏ, bồn về trống` : 'Bồn về trống'}</span></span>
          <Switch id="draw-finish" checked={finish} onCheckedChange={setFinish} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <div><Label className="text-xs">Máy rót</Label>
            <Input value={machine} onChange={e => setMachine(e.target.value.toUpperCase())} maxLength={20} placeholder="Tùy chọn" aria-label="Máy rót" className="h-9 sm:h-8 text-xs mt-0.5 font-mono" /></div>
          <div><Label className="text-xs">Ghi chú</Label>
            <Input value={note} onChange={e => setNote(e.target.value)} maxLength={400} placeholder="Tùy chọn" aria-label="Ghi chú rót" className="h-9 sm:h-8 text-xs mt-0.5" /></div>
        </div>
        {err && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700" data-testid="draw-error">{err}</div>}
      </div>
    </FormSheet>
  )
}

/** QUAY LẠI MỘT BƯỚC ở bồn: gỡ kết luận QA (về "Chờ QA") hoặc hủy lần chuyển cuối — luôn kèm lý do */
export function TankUndoSheet({ open, onClose, tank, kind }: { open: boolean; onClose: () => void; tank: TankRow | null; kind: 'QA' | 'TRANSFER' }) {
  const [reason, setReason] = useState(''); const [err, setErr] = useState('')
  const qa = useTankQa(); const undo = useTankTransferUndo()
  // lần chuyển đang nhìn lúc MỞ hộp: bồn tự cập nhật sau lưng thì máy chủ từ chối, không gỡ nhầm lần khác (C243)
  const [seenAt, setSeenAt] = useState<string>()
  useEffect(() => { if (open) { setReason(''); setErr(''); setSeenAt(tank ? lastTransferIn(tank)?.at : undefined) } }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!tank) return null
  const lt = lastTransferIn(tank)
  const pending = qa.isPending || undo.isPending
  const title = kind === 'QA' ? `Gỡ QA bồn ${tank.code}` : `Hủy chuyển ${lt?.from_code ?? '?'} → ${tank.code}`
  async function go() {
    if (!tank) return
    setErr('')
    try {
      if (kind === 'QA') await qa.mutateAsync({ tankId: tank.id, qa_status: 'HOLD', note: reason.trim() })
      else await undo.mutateAsync({ tankId: tank.id, reason: reason.trim(), seen_at: seenAt })
      onClose()
    } catch (e) { setErr(apiMsg(e)) }
  }
  return (
    <FormSheet open={open} onClose={onClose} title={title}
      description={kind === 'QA' ? 'Bồn về "Chờ QA" — kết luận lại sau. Dùng khi bấm nhầm đạt / không đạt.' : 'Dịch của lần chuyển gần nhất trở về bồn trước. Chỉ làm được khi sau lần chuyển chưa có thao tác nào khác.'}
      footer={<>
        <Button variant="outline" size="sm" className="h-8" onClick={onClose}>Thôi</Button>
        <Button size="sm" variant="destructive" className="h-8" disabled={reason.trim().length < 3 || pending} onClick={() => void go()} data-testid="undo-save">{pending ? 'Đang gỡ…' : kind === 'QA' ? 'Gỡ QA' : 'Hủy chuyển'}</Button>
      </>}>
      <div className="space-y-3" data-testid="undo-sheet">
        <div className="rounded-lg border border-slate-200 divide-y divide-slate-100 text-xs">
          {tank.lots.map(l => (
            <div key={l.id} className="flex items-center gap-2 px-3 py-1.5">
              <span className="font-mono font-semibold">{l.batch?.batch_code}</span>
              <span className="ml-auto tabular-nums font-semibold">{nfQty(l.qty_remaining)} <span className="font-normal text-slate-400">{tank.unit}</span></span>
            </div>
          ))}
        </div>
        <div><Label className="text-xs">Lý do <span className="text-red-500">*</span></Label>
          <Input value={reason} onChange={e => setReason(e.target.value)} maxLength={500} autoFocus placeholder={kind === 'QA' ? 'vd bấm nhầm bồn' : 'vd chuyển nhầm bồn'} aria-label="Lý do" data-testid="undo-reason"
            onKeyDown={e => { if (e.key === 'Enter' && reason.trim().length >= 3 && !pending) void go() }} className="h-9 sm:h-8 text-xs mt-0.5" /></div>
        {err && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700" data-testid="undo-error">{err}</div>}
      </div>
    </FormSheet>
  )
}
