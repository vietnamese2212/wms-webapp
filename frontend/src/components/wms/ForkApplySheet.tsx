// Xử lý một lượt camera xe nâng mà máy chưa tự ghi được: chọn đúng tem, quét lại vị trí, gõ số lượng, hoặc bỏ qua. Ghi qua đúng cửa nhập kho / chuyển vị trí của app.
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { FormSheet } from '@/components/shared/FormSheet'
import { QRScanDialog } from '@/components/shared/QRScanDialog'
import { QtyInput } from '@/components/shared/QtyInput'
import { ScanIcon } from '@/components/shared/ScanIcon'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { LocationScanButton } from '@/components/wms/LocationScanButton'
import { PutawayOption, putawayFull, type PutawayLocRow } from '@/components/wms/PutawayOption'
import { toast } from '@/components/ui/use-toast'
import { resolveLocationByCode, useLocationsReal } from '@/api/hooks'
import { forkErr, useForkApply, useForkSkip, type ForkRow } from '@/api/automationFork'
import type { WrapMat } from '@/api/automationWrap'
import { FORK_VERDICT } from '@/utils/automationFork'
import { formatDate, formatTimestampTime } from '@/utils/formatters'
import { isValidTem, materialCodeOf, normalizeQR } from '@/utils/qr'

/** Các kết luận không ghi được bằng form này (sai mẫu tem, mã lạ, tồn kho khác, đã xuất hết): chỉ nói lý do và cho bỏ qua. */
const DEAD = new Set(['BADTEM', 'NOMAT', 'OTHER_WH', 'GONE'])

export function ForkApplySheet({ row, mats, onClose }: { row: ForkRow; mats: Record<string, WrapMat | null>; onClose: () => void }) {
  const apply = useForkApply(), skip = useForkSkip(), busy = apply.isPending || skip.isPending
  const [tem, setTem] = useState(row.pallet_code ?? '')
  const [loc, setLoc] = useState({ id: row.location_id ?? '', code: row.location_id ? row.loc_code ?? '' : '' })
  const [qty, setQty] = useState(0)
  const [term, setTerm] = useState(''), [scan, setScan] = useState(false)
  const [err, setErr] = useState<{ code?: string; message?: string } | null>(row.error ? { code: row.error_code ?? undefined, message: row.error } : null)
  const dead = DEAD.has(row.verdict) || DEAD.has(err?.code ?? ''), code = normalizeQR(tem), matCode = row.material_code ?? (code ? materialCodeOf(code) : ''), mat = mats[matCode] ?? null
  const needQty = err?.code === 'QTY_REQUIRED', badTem = !!code && !row.pallet_code && !isValidTem(code)
  const { data: locs = [], isFetching } = useLocationsReal(dead ? undefined : { warehouse_id: row.warehouse_id, material_id: row.material_id ?? undefined, search: term || undefined, limit: 50 })

  async function save() {
    setErr(e => (e?.code === 'QTY_REQUIRED' ? e : null))
    try {
      const d = await apply.mutateAsync({ id: row.id, ...(row.pallet_code ? {} : { pallet_code: code }), ...(loc.id !== row.location_id ? { location_id: loc.id } : {}), ...(needQty && qty > 0 ? { qty_base: qty } : {}) })
      toast({ title: d.action === 'RECEIVE' ? `Đã nhập vào ${d.loc_code}` : d.action === 'MOVE' ? `Đã chuyển tới ${d.loc_code}` : `App đã ghi đúng ở ${d.loc_code}`, description: d.note ?? undefined })
      onClose()
    } catch (e) { setErr(forkErr(e)) }
  }
  async function drop() { setErr(null); try { await skip.mutateAsync({ id: row.id, on: true }); onClose() } catch (e) { setErr(forkErr(e)) } }
  async function pick(c: string) { try { const l = await resolveLocationByCode({ code: c, warehouse_id: row.warehouse_id }); setLoc({ id: l.id, code: l.location_code }) } catch (e) { setErr(forkErr(e)) } }

  const v = FORK_VERDICT[row.verdict]
  return (
    <FormSheet open onClose={onClose} size="sm" data-testid="fork-apply" title={<span className="inline-flex items-center gap-2">Lượt {formatTimestampTime(row.end_at)}<StatusBadge tone={v.tone}>{v.label}</StatusBadge></span>} description={v.tip}
      footer={<>
        <Button variant="outline" className="h-11 sm:h-9 text-red-600 sm:mr-auto" onClick={() => void drop()} disabled={busy} data-testid="fork-skip">Bỏ qua lượt này</Button>
        <Button variant="outline" className="h-11 sm:h-9" onClick={onClose} disabled={busy}>Hủy</Button>
        {!dead && <Button className="h-11 sm:h-9" onClick={() => void save()} disabled={busy || !code || badTem || !loc.id || (needQty && !(qty > 0))} data-testid="fork-save">{busy ? 'Đang ghi…' : row.verdict === 'MOVE' ? 'Chuyển vị trí' : row.verdict === 'NEW' ? 'Nhập kho' : 'Ghi vào tồn'}</Button>}
      </>}>
      <div className="space-y-4">
        {err?.message && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" data-testid="fork-error">{err.message}</div>}
        <section>
          <Label className="text-xs">Tem của pallet{!row.pallet_code && <span className="text-red-500"> *</span>}</Label>
          {row.pallet_code ? <p className="break-all font-mono text-sm font-semibold text-slate-800">{row.pallet_code}</p>
            : row.codes.length > 1 ? (
              <div className="space-y-1.5" role="radiogroup" aria-label="Tem của pallet">
                {row.codes.map(c => (
                  <button key={c.t} type="button" role="radio" aria-checked={tem === c.t} onClick={() => setTem(c.t)} data-form-value={tem === c.t ? c.t : undefined}
                    className={`block w-full rounded-lg border px-3 py-2 text-left ${tem === c.t ? 'border-primary bg-blue-50' : 'border-slate-200 hover:bg-slate-50'}`}>
                    <span className="block break-all font-mono text-xs font-semibold text-slate-800">{c.t}</span>
                    <span className="block text-xs text-slate-500">{[c.mat && mats[c.mat]?.short_name, c.nsx && `NSX ${formatDate(c.nsx)}`, `${c.n} lần đọc`].filter(Boolean).join(' · ')}</span>
                  </button>))}
              </div>)
              : <div className="flex gap-1.5">
                <Input className="h-11 sm:h-9 font-mono" value={tem} onChange={e => setTem(e.target.value)} placeholder="Quét tem trên pallet" data-testid="fork-tem" />
                <Button variant="outline" className="h-11 w-11 sm:h-9 sm:w-9 shrink-0 p-0" aria-label="Quét tem" onClick={() => setScan(true)}><ScanIcon className="h-4 w-4" /></Button>
              </div>}
          {badTem && <p className="mt-1 text-xs text-red-600">Chưa đúng mẫu tem pallet</p>}
          {mat && <p className="mt-1 text-xs text-slate-500">{matCode} · {mat.short_name}</p>}
        </section>
        {!dead && <section>
          <Label className="text-xs">Vị trí đang đặt <span className="text-red-500">*</span></Label>
          {!!row.choices?.length && !row.location_id && <div className="mb-1.5 flex flex-wrap gap-1.5">{row.choices.map(c => (
            <button key={c} type="button" onClick={() => void pick(c)} className={`h-9 rounded-lg border px-3 text-xs ${loc.code === c ? 'border-primary bg-blue-50 font-semibold' : 'border-slate-200 hover:bg-slate-50'}`}>{c}</button>))}</div>}
          <div className="flex gap-1.5">
            <div className="min-w-0 flex-1">
              <SingleSelect serverSearch onSearchChange={setTerm} loading={isFetching} value={loc.id} selectedLabel={loc.code || undefined} placeholder="Chọn vị trí" triggerClassName="h-11 sm:h-9"
                onChange={id => { const hit = (locs as PutawayLocRow[]).find(l => l.id === id); if (hit) setLoc({ id, code: hit.location_code }) }}
                options={(locs as PutawayLocRow[]).map(l => ({ value: l.id, label: l.location_code, node: <PutawayOption loc={l} />, disabled: putawayFull(l) }))} />
            </div>
            <LocationScanButton warehouseId={row.warehouse_id} materialId={row.material_id ?? undefined} onPicked={l => setLoc({ id: l.id, code: l.location_code })} />
          </div>
          {row.book_code && <p className="mt-1 text-xs text-slate-500">App đang ghi ở {row.book_code}</p>}
        </section>}
        {needQty && !dead && <section>
          <Label className="text-xs">Số lượng trên pallet <span className="text-red-500">*</span></Label>
          <QtyInput value={qty} mat={mat} onChange={setQty} />
        </section>}
      </div>
      <QRScanDialog open={scan} onClose={() => setScan(false)} onScan={t => { setTem(normalizeQR(t)); setScan(false) }} title="Quét tem pallet" warehouseId={row.warehouse_id} />
    </FormSheet>
  )
}
