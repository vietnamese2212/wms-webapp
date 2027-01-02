// BỒN (MES 14/11): form khai bồn + form thao tác (nạp từ mẻ · chuyển bồn · điều chỉnh mức · xả bỏ) + sổ bồn.
// Mọi số lượng theo đơn vị của bồn (L hoặc KG = base của mã bán thành phẩm). Lấy ra khỏi bồn chứa nhiều mẻ ⇒ BE chia theo tỷ lệ.
import { TipNote } from '@/components/shared/TipNote'
import { useEffect, useMemo, useState } from 'react'
import type { AxiosError } from 'axios'
import { FormSheet } from '@/components/shared/FormSheet'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { PagerNav } from '@/components/shared/ListPager'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  useProductionWarehouses, useProductionBatches, useProductionTanks, useTankMovements, useCreateTank, useUpdateTank,
  useTankFill, useTankTransfer, useTankAdjust, useTankDiscard, useSemiFinishedSearch, useTankTypes, useTankTargets, TANK_MOVE_VI, type TankRow,
} from '@/api/productionHooks'
import { useAuthStore } from '@/stores/authStore'
import { can, type ModulePermissions } from '@/config/permissions'
import { unitCode } from '@/utils/unitCode'
import { formatDateTime } from '@/utils/formatters'
import { parseVnNumber, vnNumberInput } from '@/utils/vnNumber'
import { batchPlannedLiters, fillOverPlan } from '@/utils/mesLiters'

const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Lỗi không xác định'
export const nfQty = (n: number | null | undefined) => Number(n ?? 0).toLocaleString('vi-VN', { maximumFractionDigits: 3 })
const parseNum = (s: string) => parseVnNumber(s)   // số kiểu VN: chấm = nghìn, phẩy = thập phân (helper tập trung)
const ErrBox = ({ msg }: { msg: string }) => (msg ? <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{msg}</div> : null)

// ── Khai / sửa bồn ─────────────────────────────────────────────────────────────────────────────
export function TankFormSheet({ open, onClose, tank, defaultWarehouseId }: { open: boolean; onClose: () => void; tank?: TankRow | null; defaultWarehouseId?: string }) {
  const { data: { kitchens } } = useProductionWarehouses()
  const [wh, setWh] = useState(''); const [code, setCode] = useState(''); const [name, setName] = useState('')
  const [cap, setCap] = useState(''); const [note, setNote] = useState('')   // 30/11: bồn nào cũng tính LÍT (mã tính KG quy đổi theo "1 KG = ? L" của mẻ)
  const [active, setActive] = useState(true); const [err, setErr] = useState('')
  // 29/11 LOẠI BỒN: mỗi chặng của quy trình bồn chỉ nhận bồn đúng loại
  const [type, setType] = useState('')
  const { data: types = [] } = useTankTypes(open)
  const create = useCreateTank(); const update = useUpdateTank()
  useEffect(() => {
    if (!open) return
    setErr('')
    if (tank) { setWh(tank.warehouse_id); setCode(tank.code); setName(tank.name ?? ''); setCap(vnNumberInput(tank.capacity)); setNote(tank.note ?? ''); setActive(tank.is_active); setType(tank.tank_type ?? '') }
    else {
      const k = kitchens.find(x => x.id === defaultWarehouseId) ?? kitchens.filter(x => x.parent_warehouse_id === defaultWarehouseId)[0] ?? (kitchens.length === 1 ? kitchens[0] : undefined)
      setWh(k?.id ?? ''); setCode(''); setName(''); setCap(''); setNote(''); setActive(true); setType('')
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const capN = parseNum(cap)
  const saving = create.isPending || update.isPending
  async function save() {
    setErr('')
    try {
      if (tank) await update.mutateAsync({ id: tank.id, name: name || null, capacity: capN ?? undefined, is_active: active, note: note || null, ...((tank.tank_type ?? '') !== type ? { tank_type: type || null } : {}) })
      else await create.mutateAsync({ warehouse_id: wh, code, name: name || undefined, capacity: capN ?? 0, note: note || undefined, tank_type: type || null })
      onClose()
    } catch (e) { setErr(apiMsg(e)) }
  }
  return (
    <FormSheet open={open} onClose={onClose} title={tank ? `Sửa bồn ${tank.code}` : 'Khai bồn'}
      description="Bồn tính theo lít. Mã bán thành phẩm tính KG được quy đổi theo tỷ lệ 1 KG = ? L của mẻ."
      footer={<>
        <Button variant="outline" size="sm" className="h-8" onClick={onClose}>Hủy</Button>
        <Button size="sm" className="h-8" disabled={saving || !wh || !code.trim() || !capN || capN <= 0 || !type} onClick={() => void save()}>{saving ? 'Đang lưu…' : 'Lưu'}</Button>
      </>}>
      <div className="space-y-3">
        <div>
          <Label className="text-xs">Kho chế biến <span className="text-red-500">*</span></Label>
          <SingleSelect value={wh} onChange={setWh} disabled={!!tank} placeholder="Chọn kho chế biến"
            options={kitchens.map(k => ({ value: k.id, label: k.name, sub: k.parent_name ? `thuộc ${k.parent_name}` : k.code }))} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div><Label className="text-xs">Mã bồn <span className="text-red-500">*</span></Label>
            <Input value={code} disabled={!!tank} onChange={e => setCode(e.target.value.toUpperCase())} maxLength={20} placeholder="BON-01" className="h-8 text-xs mt-0.5 font-mono" /></div>
          <div><Label className="text-xs">Tên</Label>
            <Input value={name} onChange={e => setName(e.target.value)} maxLength={100} placeholder="Tùy chọn" className="h-8 text-xs mt-0.5" /></div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div><Label className="text-xs">Sức chứa (L) <span className="text-red-500">*</span></Label>
            <Input value={cap} onChange={e => setCap(e.target.value)} inputMode="decimal" placeholder="10.000" className="h-8 text-xs mt-0.5" aria-label="Sức chứa (lít)" /></div>
        </div>
        <div><Label className="text-xs">Loại bồn <span className="text-red-500">*</span></Label>
          <SingleSelect value={type} onChange={setType} searchable={false} placeholder="Chọn loại bồn" triggerClassName="h-9 sm:h-8 text-xs mt-0.5"
            options={types.filter(t => t.is_active || t.code === type).map(t => ({ value: t.code, label: t.name }))} />
          <TipNote className="mt-0.5" label="Bắt buộc" tip="Mẻ của mã có quy trình bồn chỉ chọn được bồn đúng loại ở từng chặng (Trộn → Đệm → Asep…). Thêm loại ở tab Quy trình bồn." /></div>
        <div><Label className="text-xs">Ghi chú</Label>
          <Input value={note} onChange={e => setNote(e.target.value)} maxLength={500} placeholder="Tùy chọn" className="h-8 text-xs mt-0.5" /></div>
        {tank && (
          <label htmlFor="tank-active" className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2">
            <span className="text-xs"><span className="font-semibold">Đang dùng</span><br /><span className="text-slate-500">Tắt khi bồn ngừng dùng — bồn phải trống.</span></span>
            <Switch id="tank-active" checked={active} onCheckedChange={setActive} />
          </label>
        )}
        <ErrBox msg={err} />
      </div>
    </FormSheet>
  )
}

// ── Thao tác bồn ────────────────────────────────────────────────────────────────────────────────
export type TankOp = 'FILL' | 'TRANSFER' | 'ADJUST' | 'DISCARD'
const OP_TITLE: Record<TankOp, string> = { FILL: 'Nạp từ mẻ', TRANSFER: 'Chuyển sang bồn khác', ADJUST: 'Điều chỉnh mức bồn', DISCARD: 'Xả bỏ' }

export function TankOpSheet({ open, onClose, tank, op, presetBatchId }: {
  open: boolean; onClose: () => void; tank: TankRow | null; op: TankOp; presetBatchId?: string
}) {
  const [batchId, setBatchId] = useState(''); const [toTank, setToTank] = useState('')
  const [qty, setQty] = useState(''); const [reason, setReason] = useState(''); const [err, setErr] = useState('')
  // 29/11 QUY TRÌNH BỒN: chuyển theo chặng kế tiếp — máy trên đường (UHT) · chuyển ngoài quy trình (quyền riêng + lý do)
  const [machine, setMachine] = useState(''); const [offRoute, setOffRoute] = useState(false)
  const perms = useAuthStore(s => s.user)?.module_permissions as ModulePermissions | null ?? null
  const canOff = can(perms, 'production', 'off_route')
  const fill = useTankFill(); const transfer = useTankTransfer(); const adjust = useTankAdjust(); const discard = useTankDiscard()
  useEffect(() => { if (open) { setBatchId(presetBatchId ?? ''); setToTank(''); setMachine(''); setOffRoute(false); setQty((op === 'ADJUST' || op === 'TRANSFER') && tank ? vnNumberInput(tank.content) : ''); setReason(''); setErr('') } }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  // mẻ nạp được: mẻ chưa hủy, chưa bị QA loại, CÙNG kho, cùng đơn vị, cùng mã với hàng đang trong bồn (đúng luật BE — khỏi chọn rồi mới bị từ chối)
  const tankMat = tank?.lots[0]?.batch?.material?.material_code ?? null
  const batches = useProductionBatches({ warehouse_id: tank?.warehouse_id, page: 1, pageSize: 200 }, open && op === 'FILL' && !!tank?.warehouse_id)
  const batchOpts = useMemo(() => (open && op === 'FILL' ? (batches.data?.rows ?? []) : [])
    .filter(b => b.status !== 'CANCELLED' && b.qa_status !== 'REJECTED' && b.warehouse_id === tank?.warehouse_id
      && (!b.tank_id || b.tank_id === tank?.id || (b.tank_codes ?? []).includes(tank?.code ?? ''))   // mẻ đã đặt bồn thì chỉ nạp đúng (các) bồn đó — 29/11 mẻ nhiều bồn
      && (!tankMat || b.material_code === tankMat))
    .map(b => ({ value: b.id, label: b.batch_code, sub: `${b.material_code} · ${b.prod_date}` })), [batches.data, open, op, tank?.warehouse_id, tankMat])
  // mẻ khai n bồn ⇒ số nhập là TỔNG của phiếu, chia đều (29/11)
  const fillBatch = (batches.data?.rows ?? []).find(b => b.id === batchId)
  const fillN = Math.max(fillBatch?.tank_codes?.length ?? 1, 1)
  // bồn đích: server tính theo quy trình của các lô đang trong bồn (mes_tank_targets — cùng hàm với cửa chặn lúc ghi)
  const tq = useTankTargets(tank?.id, open && op === 'TRANSFER')
  const src = tq.data?.source
  const routed = (src?.routed ?? 0) > 0
  const allTargets = tq.data?.targets ?? []
  // 1/12: mẻ đã khai bồn các chặng sau ⇒ chỉ đưa ra bồn ĐÃ CHỌN trên mẻ (đúng quy trình VÀ nằm trong bồn đã chọn); ngoài ra là "ngoài quy trình"
  const planOn = !!tq.data?.source.plan_enforced
  const okTarget = (t: { on_route: boolean; planned?: boolean }) => t.on_route && (!planOn || !!t.planned)
  const targets = routed && !offRoute ? allTargets.filter(okTarget) : allTargets
  // 2/12 (user: "cái này được khai trước đó rồi, tại sao vẫn hỏi và điền lại"): bồn chặng kế đã chọn trên mẻ ⇒ chỉ còn MỘT bồn hợp lệ thì điền sẵn;
  // lượng điền sẵn cả bồn (chuyển một phần thì sửa số). Người dùng chỉ còn bấm Xác nhận (và khai máy nếu đường chuyển có máy).
  const soleTarget = op === 'TRANSFER' && !offRoute && targets.length === 1 ? targets[0].id : ''
  useEffect(() => { if (open && soleTarget && !toTank) setToTank(soleTarget) }, [open, soleTarget]) // eslint-disable-line react-hooks/exhaustive-deps
  const qtyN = parseNum(qty)
  const needReason = op === 'ADJUST' || op === 'DISCARD'
  const room = tank ? tank.capacity - tank.content : 0
  const saving = fill.isPending || transfer.isPending || adjust.isPending || discard.isPending
  const target = targets.find(t => t.id === toTank)
  const needMachine = op === 'TRANSFER' && !!target?.machine && okTarget(target)
  const offNow = op === 'TRANSFER' && routed && !!target && !okTarget(target)
  // báo ngay tại ô nhập, không đợi bấm Xác nhận rồi mới bị từ chối
  const qtyErr = !tank || qtyN == null ? '' : op === 'FILL' && qtyN / fillN > room + 1e-9 ? `Vượt chỗ còn trống của bồn (${nfQty(room)} ${tank.unit}${fillN > 1 ? ` — phần của bồn này ${nfQty(qtyN / fillN)}` : ''})`
    : (op === 'TRANSFER' || op === 'DISCARD') && qtyN > tank.content + 1e-9 ? `Bồn chỉ đang chứa ${nfQty(tank.content)} ${tank.unit}`
    : op === 'TRANSFER' && target && qtyN > target.capacity - target.content + 1e-9 ? `Bồn ${target.code} chỉ còn chỗ ${nfQty(target.capacity - target.content)} ${target.unit}`
    : op === 'ADJUST' && qtyN > tank.capacity + 1e-9 ? `Vượt sức chứa bồn (${nfQty(tank.capacity)} ${tank.unit})` : ''
  // báo ngay lúc chọn bồn: bồn đang chứa / đã đặt cho mã khác (ngoài quy trình cũng không trộn được) · C244 lô chờ rót với lô còn chuyển tiếp
  const clash = op === 'TRANSFER' ? target?.mix ?? (!offRoute ? target?.clash ?? '' : '') : ''
  const ok = !!tank && qtyN != null && !qtyErr && !clash && (op === 'ADJUST' ? qtyN >= 0 : qtyN > 0) && (!needReason || !!reason.trim())
    && (op !== 'FILL' || !!batchId) && (op !== 'TRANSFER' || !!toTank)
    && (!needMachine || !!machine.trim()) && (!offNow || !!reason.trim())
  async function save() {
    if (!tank || qtyN == null) return
    setErr('')
    try {
      if (op === 'FILL') await fill.mutateAsync({ tankId: tank.id, batch_id: batchId, qty: qtyN })
      if (op === 'TRANSFER') await transfer.mutateAsync({ tankId: tank.id, to_tank_id: toTank, qty: qtyN, reason: reason || undefined,
        ...(needMachine ? { machine_code: machine.trim().toUpperCase() } : {}), ...(offNow ? { off_route: true } : {}) })
      if (op === 'ADJUST') await adjust.mutateAsync({ tankId: tank.id, level: qtyN, reason })
      if (op === 'DISCARD') await discard.mutateAsync({ tankId: tank.id, qty: qtyN, reason })
      onClose()
    } catch (e) { setErr(apiMsg(e)) }
  }
  const u = tank?.unit ?? ''
  return (
    <FormSheet open={open} onClose={onClose} title={`${op === 'TRANSFER' && routed && !src?.final ? 'Chuyển sang chặng kế' : OP_TITLE[op]} — bồn ${tank?.code ?? ''}`}
      description={tank ? `Đang chứa ${nfQty(tank.content)} / ${nfQty(tank.capacity)} ${u}${op !== 'FILL' && tank.lots.length > 1 ? ' · bồn có nhiều mẻ: lượng lấy ra chia theo tỷ lệ còn lại của từng mẻ' : ''}` : undefined}
      footer={<>
        <Button variant="outline" size="sm" className="h-8" onClick={onClose}>Hủy</Button>
        <Button size="sm" className="h-8" disabled={!ok || saving} onClick={() => void save()}>{saving ? 'Đang lưu…' : 'Xác nhận'}</Button>
      </>}>
      <div className="space-y-3">
        {op === 'FILL' && (
          <div><Label className="text-xs">Mẻ <span className="text-red-500">*</span></Label>
            <SingleSelect value={batchId} onChange={setBatchId} placeholder="Chọn mẻ của kho này" options={batchOpts} /></div>
        )}
        {op === 'TRANSFER' && routed && (
          <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900" data-testid="transfer-route">
            Đang ở chặng <b>{src?.steps.join(', ') || 'ngoài quy trình'}</b>{src?.route_names.length ? <> · quy trình {src.route_names.join(', ')}</> : null}
            {src?.final && <span className="block text-emerald-800">Đây là chặng cuối — bước kế tiếp là rót ở Sổ đóng gói.</span>}
            {!!src?.qa_wait.length && <span className="block text-amber-800">Chặng này cần QA đạt mới chuyển tiếp — lô {src.qa_wait.join(', ')} chưa đạt.</span>}
          </div>
        )}
        {op === 'TRANSFER' && (
          <div><Label className="text-xs">Sang bồn <span className="text-red-500">*</span></Label>
            <SingleSelect value={toTank} onChange={setToTank}
              placeholder={tq.isLoading ? 'Đang tìm bồn…' : targets.length ? (routed && !offRoute ? 'Chọn bồn của chặng kế tiếp' : 'Chọn bồn cùng kho, cùng đơn vị') : routed && !offRoute ? 'Chưa có bồn nào thuộc chặng kế tiếp' : 'Không có bồn nào nhận được'}
              options={targets.map(t => ({ value: t.id, label: t.code, sub: `${t.on_route && t.step ? `${t.step}${t.machine ? ` · qua ${t.machine}` : ''} · ` : routed ? 'ngoài quy trình · ' : ''}còn chỗ ${nfQty(t.capacity - t.content)} ${t.unit}${t.holds ? ` · đang chứa ${t.holds}` : ''}${t.mix ? ' · khác mã' : ''}` }))} />
            {clash && <p className="mt-1 text-xs text-red-700" data-testid="transfer-clash">{clash}</p>}
            {routed && canOff && !src?.final && (
              <label htmlFor="tank-off-route" className="mt-1.5 flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2">
                <span className="text-xs"><span className="font-semibold">Chuyển ngoài quy trình</span><br /><span className="text-slate-500">Khi có sự cố (bồn hỏng, bỏ chặng) — bắt buộc ghi lý do, sổ bồn ghi vết.</span></span>
                <Switch id="tank-off-route" checked={offRoute} onCheckedChange={v => { setOffRoute(v); setToTank('') }} />
              </label>
            )}
            {routed && src?.final && canOff && (
              <label htmlFor="tank-off-route" className="mt-1.5 flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2">
                <span className="text-xs"><span className="font-semibold">Chuyển ngoài quy trình</span><br /><span className="text-slate-500">Chặng cuối không còn chặng kế — chỉ chuyển khi có sự cố, bắt buộc lý do.</span></span>
                <Switch id="tank-off-route" checked={offRoute} onCheckedChange={v => { setOffRoute(v); setToTank('') }} />
              </label>
            )}
          </div>
        )}
        {needMachine && (
          <div><Label className="text-xs">Máy {target?.machine} đã dùng <span className="text-red-500">*</span></Label>
            <Input value={machine} onChange={e => setMachine(e.target.value.toUpperCase())} maxLength={20} placeholder={`vd ${target?.machine}-01`} className="h-9 sm:h-8 text-xs mt-0.5 font-mono" aria-label="Máy đã dùng" />
</div>
        )}
        <div>
          <div className="flex items-center justify-between gap-2">
            <Label className="text-xs">{op === 'ADJUST' ? `Mức đồng hồ hiện tại (${u})` : `Lượng (${u})`} <span className="text-red-500">*</span></Label>
            {(op === 'TRANSFER' || op === 'DISCARD') && tank && tank.content > 0 &&
              <button type="button" className="text-[11px] text-blue-600 hover:underline touch-target" onClick={() => setQty(vnNumberInput(tank.content))}>Hết bồn ({nfQty(tank.content)} {u})</button>}
          </div>
          <Input value={qty} onChange={e => setQty(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && ok && !saving) void save() }}
            inputMode="decimal" autoFocus className={`h-9 sm:h-8 text-sm mt-0.5 ${qtyErr ? 'border-red-400' : ''}`} />
          {qtyErr && <p className="text-[11px] text-red-600 mt-0.5">{qtyErr}</p>}
          {op === 'FILL' && tank && <p className="text-[11px] text-slate-500 mt-0.5">Còn chỗ {nfQty(room)} {u}</p>}
          {op === 'FILL' && fillN > 1 && <p className="text-[11px] text-sky-800 mt-0.5" data-testid="fill-split">Mẻ khai {fillN} bồn ({fillBatch?.tank_codes?.join(', ')}) — số nhập là TỔNG của phiếu, chia đều{qtyN ? `: mỗi bồn ${nfQty(qtyN / fillN)} ${u}` : ''}.</p>}
          {op === 'FILL' && fillBatch && <FillOverNote plannedL={batchPlannedLiters(fillBatch.planned_qty, fillBatch.base_unit, fillBatch.liters_per_kg)} filled={Number(fillBatch.filled)} adding={qtyN} />}
          {op === 'ADJUST' && tank && qtyN != null && <p className="text-[11px] text-slate-500 mt-0.5">Chênh {qtyN - tank.content > 0 ? '+' : ''}{nfQty(qtyN - tank.content)} {u} so với sổ</p>}
        </div>
        {(needReason || op === 'TRANSFER') && (
          <div><Label className="text-xs">Lý do {(needReason || offNow) && <span className="text-red-500">*</span>}</Label>
            <Input value={reason} onChange={e => setReason(e.target.value)} maxLength={500} placeholder={offNow ? 'Vì sao chuyển ngoài quy trình (bồn hỏng, sự cố…)' : needReason ? (op === 'DISCARD' ? 'QA loại · quá hạn lưu · nhiễm…' : 'Đọc đồng hồ mức cuối ca…') : 'Tùy chọn'} className="h-8 text-xs mt-0.5" /></div>
        )}
        <ErrBox msg={err} />
      </div>
    </FormSheet>
  )
}

// ── Sổ bồn ─────────────────────────────────────────────────────────────────────────────────────
export function TankMovesSheet({ open, onClose, tank }: { open: boolean; onClose: () => void; tank: TankRow | null }) {
  const [page, setPage] = useState(1)
  useEffect(() => { setPage(1) }, [tank?.id, open])
  const q = useTankMovements(open ? tank?.id ?? null : null, page)
  const rows = q.data?.rows ?? []
  const totalPages = Math.max(1, Math.ceil((q.data?.total ?? 0) / (q.data?.pageSize ?? 200)))
  return (
    <FormSheet open={open} onClose={onClose} size="lg" title={`Sổ bồn ${tank?.code ?? ''}`}
      description={`Mọi lần nạp · rút cho đóng gói · chuyển · điều chỉnh · xả — mới nhất trước${q.data && q.data.total > rows.length ? ` (${q.data.total} dòng · trang ${page}/${totalPages})` : ''}`}
      footer={<Button variant="outline" size="sm" className="h-8" onClick={onClose}>Đóng</Button>}>
      {q.isError && <ErrBox msg={apiMsg(q.error)} />}
      <div className="overflow-auto border rounded-lg text-xs">
        <table className="w-full">
          <thead><tr className="bg-slate-50 text-[10px] text-slate-500">
            {['Lúc', 'Việc', 'Mẻ', 'Lượng', 'Người', 'Lý do / cảnh báo'].map(h => <th key={h} className="px-2 py-1 text-left whitespace-nowrap">{h}</th>)}
          </tr></thead>
          <tbody>
            {!rows.length && <tr><td colSpan={6} className="px-2 py-1.5 text-slate-400 whitespace-nowrap">{q.isLoading ? 'Đang tải…' : q.isError ? 'Không tải được sổ bồn' : 'Chưa có thao tác nào'}</td></tr>}
            {rows.map(r => (
              <tr key={r.id} className="border-t border-slate-100">
                <td className="px-2 py-1 whitespace-nowrap tabular-nums text-[10px]">{formatDateTime(r.created_at)}</td>
                <td className="px-2 py-1 whitespace-nowrap"><StatusBadge tone={r.qty > 0 ? 'green' : r.kind === 'DISCARD' ? 'red' : r.kind === 'DRAW' ? 'blue' : 'slate'}>{TANK_MOVE_VI[r.kind]}</StatusBadge></td>
                <td className="px-2 py-1 whitespace-nowrap font-mono text-[10px]">{r.batch?.batch_code ?? '—'}</td>
                <td className={`px-2 py-1 whitespace-nowrap text-right font-semibold tabular-nums text-[10px] ${r.qty < 0 ? 'text-slate-700' : 'text-green-700'}`}>{r.qty > 0 ? '+' : ''}{nfQty(r.qty)}</td>
                <td className="px-2 py-1 whitespace-nowrap text-[10px]">{r.created_by_name ?? '—'}</td>
                <td className="px-2 py-1 text-[10px] max-w-[260px] truncate" title={[r.reason, r.warning].filter(Boolean).join(' · ')}>
                  {r.machine_code && <span className="font-mono font-semibold text-sky-800">{r.machine_code} · </span>}{r.off_route && <span className="text-red-700 font-semibold">Ngoài quy trình · </span>}
                  {r.reason ?? ''}{r.warning && <span className="text-amber-700">{r.reason ? ' · ' : ''}{r.warning}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {totalPages > 1 && <PagerNav page={page} totalPages={totalPages} onPage={setPage} />}
    </FormSheet>
  )
}

// ── Nạp mẻ vào bồn (mở từ trang chi tiết mẻ: chọn BỒN, mẻ đã biết) ─────────────────────────────────
/** Lượng sắp nạp làm mẻ vượt kế hoạch — dùng chung ba form nạp; mẻ đã nạp đủ mà nạp thêm cũng báo (dấu hiệu ghi hai lần). Chỉ báo, không chặn. */
export function FillOverNote({ plannedL, filled, adding }: { plannedL: number | null | undefined; filled: number; adding: number | null | undefined }) {
  const over = adding != null && adding > 0 ? fillOverPlan(plannedL, filled, adding) : 0
  if (!over) return null
  return <p className="text-[11px] mt-0.5 font-semibold text-red-600" data-testid="fill-over-plan">Vượt kế hoạch {nfQty(over)} L (kế hoạch {nfQty(plannedL ?? 0)} L, đã nạp {nfQty(filled)} L) — vẫn nạp được, kiểm lại số.</p>
}

export function BatchFillSheet({ open, onClose, batchId, batchCode, warehouseId, unit, materialCode, plannedL, filledL = 0, fixedTankId, fixedTankIds, blockers = [] }: {
  /** 17/11: bồn đã chọn lúc tạo mẻ — nạp ĐÚNG bồn đó (đổi bồn thì đổi ở mẻ) · điều kiện còn thiếu trước khi nạp (kho bật luồng chặt) */
  fixedTankId?: string | null; blockers?: string[]
  /** 29/11: mẻ khai NHIỀU bồn — số nhập là TỔNG của phiếu, app chia đều các bồn (phần lẻ dồn bồn đầu) */
  fixedTankIds?: string[]
  open: boolean; onClose: () => void; batchId: string; batchCode: string; warehouseId: string; unit: string | null
  /** mã BTP của mẻ — bồn đang chứa mã khác không hiện ra để chọn */
  materialCode?: string | null
  /** kế hoạch ra lít · đã nạp — điền sẵn phần còn lại, báo khi vượt */
  plannedL?: number | null; filledL?: number
}) {
  const [tankId, setTankId] = useState(''); const [qty, setQty] = useState(''); const [err, setErr] = useState('')
  const fill = useTankFill()
  const suggestQty = plannedL != null ? Math.round((plannedL - filledL) * 1000) / 1000 : null
  const tanks = useProductionTanks(warehouseId, false, open && !!warehouseId).data ?? []
  useEffect(() => { if (open) { setTankId(''); setQty(suggestQty && suggestQty > 0 ? vnNumberInput(suggestQty) : ''); setErr('') } }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const u = String(unit ?? '').toUpperCase()
  const multi = (fixedTankIds?.length ?? 0) > 1 ? fixedTankIds! : null
  const multiTanks = multi ? multi.map(id => tanks.find(t => t.id === id)).filter((t): t is TankRow => !!t) : []
  const usable = tanks.filter(t => t.warehouse_id === warehouseId && (multi ? t.id === multi[0] : !fixedTankId || t.id === fixedTankId)
    && (!t.lots.length || !materialCode || t.lots[0].batch?.material?.material_code === materialCode))
  // chọn sẵn bồn: bồn đang chứa chính mẻ này (nạp tiếp), không thì bồn duy nhất dùng được
  const usableKey = usable.map(t => t.id).join(',')
  useEffect(() => {
    if (!open || tankId || !usable.length) return
    const pick = usable.find(t => t.lots.some(l => l.batch_id === batchId)) ?? (usable.length === 1 ? usable[0] : undefined)
    if (pick) setTankId(pick.id)
  }, [open, usableKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const tank = usable.find(t => t.id === tankId)
  const qtyN = parseNum(qty)
  const share = qtyN != null && multi ? qtyN / multi.length : qtyN
  const room = tank ? tank.capacity - tank.content : 0
  const tight = multi ? multiTanks.find(t => share != null && share > t.capacity - t.content + 1e-9) : undefined
  const over = multi ? !!tight : !!tank && qtyN != null && qtyN > room + 1e-9
  async function save() {
    if (!tank || !qtyN) return
    setErr('')
    try { await fill.mutateAsync({ tankId: tank.id, batch_id: batchId, qty: qtyN }); onClose() } catch (e) { setErr(apiMsg(e)) }
  }
  return (
    <FormSheet open={open} onClose={onClose} title={`Nạp BTP vào bồn — mẻ ${batchCode}`}
      description="Một bồn chỉ chứa một mã bán thành phẩm; nhiều mẻ cùng mã được nạp chung một bồn."
      footer={<>
        <Button variant="outline" size="sm" className="h-8" onClick={onClose}>Hủy</Button>
        <Button size="sm" className="h-8" disabled={!tank || !qtyN || qtyN <= 0 || over || fill.isPending || blockers.length > 0} onClick={() => void save()}>{fill.isPending ? 'Đang nạp…' : 'Nạp'}</Button>
      </>}>
      <div className="space-y-3">
        {multi && (
          <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900" data-testid="fill-split">
            <p className="font-semibold">Phiếu khai {multi.length} bồn — lượng chia đều</p>
            <ul className="mt-1 space-y-0.5">{multiTanks.map(t => (
              <li key={t.id} className="flex justify-between gap-2 tabular-nums"><span className="font-mono font-semibold">{t.code}</span>
                <span>{share != null && share > 0 ? <>nạp {nfQty(share)} {t.unit} · </> : null}<span className={share != null && share > t.capacity - t.content + 1e-9 ? 'text-red-600 font-semibold' : ''}>còn chỗ {nfQty(t.capacity - t.content)}</span></span></li>))}</ul>
          </div>
        )}
        {!multi && <div><Label className="text-xs">Bồn <span className="text-red-500">*</span></Label>
          <SingleSelect value={tankId} onChange={setTankId} placeholder={usable.length ? 'Chọn bồn' : `Chưa có bồn nào nhận được mẻ này (bồn ${u || '—'}, trống hoặc cùng mã)`}
            options={usable.map(t => ({ value: t.id, label: t.code, sub: `còn chỗ ${nfQty(t.capacity - t.content)} ${t.unit}${t.lots.length ? ` · đang chứa ${t.lots.map(l => l.batch?.batch_code).join(', ')}` : ' · trống'}` }))} /></div>}
        <div><Label className="text-xs">{multi ? 'Tổng lượng nạp của phiếu' : 'Lượng nạp'} ({u}) <span className="text-red-500">*</span></Label>
          <Input value={qty} onChange={e => setQty(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && tank && qtyN && qtyN > 0 && !over && !fill.isPending && blockers.length === 0) void save() }}
            inputMode="decimal" autoFocus className={`h-9 sm:h-8 text-sm mt-0.5 ${over ? 'border-red-400' : ''}`} />
          {tank && !multi && <p className={`text-[11px] mt-0.5 ${over ? 'text-red-600' : 'text-slate-500'}`}>{over ? 'Vượt chỗ còn trống — bồn' : 'Bồn'} còn chỗ {nfQty(room)} {tank.unit}</p>}
          {multi && tight && <p className="text-[11px] mt-0.5 text-red-600">Phần chia cho bồn {tight.code} vượt chỗ còn trống.</p>}
          <FillOverNote plannedL={plannedL} filled={filledL} adding={qtyN} /></div>
        {blockers.length > 0 && (
          <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800">
            <p className="font-semibold">Chưa nạp bồn được:</p>
            <ul className="list-disc pl-4 mt-0.5 space-y-0.5">{blockers.map(x => <li key={x}>{x}</li>)}</ul>
          </div>
        )}
        <ErrBox msg={err} />
      </div>
    </FormSheet>
  )
}
