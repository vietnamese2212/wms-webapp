// SỬA MỘT DÒNG CỦA LÔ NHẬP UPLOAD (27/12): chia pallet (khi lô còn nháp) và vị trí nhập (tới khi pallet cuối của dòng vào kho).
// Chia theo số pallet / theo số mỗi pallet do MÁY CHỦ tính (utils/palletSplit) và lưu ngay; gõ tay từng pallet thì tổng phải đúng bằng số lượng của dòng.
import { useEffect, useState } from 'react'
import type { AxiosError } from 'axios'
import { Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { FormSheet } from '@/components/shared/FormSheet'
import { QtyInput } from '@/components/shared/QtyInput'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { PutawayOption, putawayFull, type PutawayLocRow } from '@/components/wms/PutawayOption'
import { LocationScanButton } from '@/components/wms/LocationScanButton'
import { useLocationsReal } from '@/api/hooks'
import type { LinePatch, UploadLine } from '@/api/inboundUploads'
import { qtyCode, unitCode } from '@/utils/unitCode'

const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Không lưu được, thử lại'
const round3 = (n: number) => Math.round(n * 1000) / 1000

export function UploadLineSheet({ line, draft, warehouseId, onClose, onPatch }: {
  line: UploadLine | null
  /** lô còn nháp ⇒ sửa được chia pallet; đã có tem ⇒ chỉ đổi vị trí */
  draft: boolean
  warehouseId: string
  onClose: () => void
  onPatch: (lineId: string, body: LinePatch) => Promise<unknown>
}) {
  const [qtys, setQtys] = useState<number[]>([])
  const [count, setCount] = useState('')
  const [per, setPer] = useState(0)
  const [loc, setLoc] = useState<{ id: string; code: string }>({ id: '', code: '' })
  const [term, setTerm] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const mat = line?.material ?? null
  const splitKey = line ? `${line.id}|${line.pallet_qtys.join(',')}|${line.per_pallet ?? ''}` : ''
  // Nạp lại theo số liệu máy chủ mỗi khi đổi dòng hoặc vừa chia lại
  useEffect(() => { if (line) { setQtys(line.pallet_qtys); setCount(String(line.pallet_qtys.length || '')); setPer(line.per_pallet ?? 0) } }, [splitKey]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (line) { setLoc({ id: line.location_id, code: line.location_code }); setTerm(''); setErr(null) } }, [line?.id, line?.location_id]) // eslint-disable-line react-hooks/exhaustive-deps

  const { data: locs = [], isFetching } = useLocationsReal(line ? { warehouse_id: warehouseId, category: mat?.category ?? undefined, material_id: line.material_id, ncc_id: line.ncc_id, search: term || undefined, limit: 300 } : undefined)
  if (!line) return null

  const sum = round3(qtys.reduce((s, q) => s + q, 0)), left = round3(line.qty - sum)
  const splitDirty = draft && qtys.join(',') !== line.pallet_qtys.join(',')
  const locDirty = loc.id !== line.location_id
  const badSplit = splitDirty && (left !== 0 || qtys.some(q => !(q > 0)))
  const n = Number(count)

  async function run(bodies: LinePatch[], close: boolean) {
    setBusy(true); setErr(null)
    try { for (const b of bodies) await onPatch(line!.id, b); if (close) onClose() }
    catch (e) { setErr(apiMsg(e)) } finally { setBusy(false) }
  }
  const save = () => run([...(splitDirty ? [{ pallet_qtys: qtys }] : []), ...(locDirty ? [{ location_id: loc.id }] : [])], true)

  return (
    <FormSheet open onClose={onClose} size="md" data-testid="upload-line-sheet"
      title={`Dòng ${line.line_no} · ${line.material.material_code}`} description={line.material.short_name ?? undefined}
      footer={<>
        <Button variant="outline" className="h-11 sm:h-9" onClick={onClose} disabled={busy}>Hủy</Button>
        <Button className="h-11 sm:h-9" onClick={() => void save()} disabled={busy || badSplit || (!splitDirty && !locDirty)}>{busy ? 'Đang lưu…' : 'Lưu'}</Button>
      </>}>
      <div className="space-y-4">
        {err && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700" data-testid="upload-line-error">{err}</div>}
        {draft && (
          <section className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-700">Chia pallet</h3>
              <span className="text-xs text-slate-500">Cả dòng <b className="tabular-nums text-slate-800">{qtyCode(line.qty, mat)}</b></span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Số pallet</Label>
                <div className="flex gap-1.5">
                  <Input type="text" inputMode="numeric" className="h-11 sm:h-9" value={count} onChange={e => setCount(e.target.value.replace(/\D/g, ''))} data-testid="split-count" />
                  <Button variant="outline" className="h-11 sm:h-9 shrink-0 text-xs" disabled={busy || !(n > 0)} onClick={() => void run([{ pallet_count: n }], false)}>Chia đều</Button>
                </div>
              </div>
              <div>
                <Label className="text-xs">Số / pallet</Label>
                <div className="flex gap-1.5">
                  <div className="min-w-0 flex-1 [&_input]:h-11 sm:[&_input]:h-9 [&_input]:text-sm [&_input]:font-normal"><QtyInput compact value={per} mat={mat} onChange={setPer} /></div>
                  <Button variant="outline" className="h-11 sm:h-9 shrink-0 text-xs" disabled={busy || !(per > 0)} onClick={() => void run([{ per_pallet: per }], false)}>Chia đầy</Button>
                </div>
              </div>
            </div>
            <div className="rounded-lg border border-slate-200">
              <div className="max-h-[40vh] overflow-auto divide-y divide-slate-100" data-testid="split-list">
                {!qtys.length && <p className="px-3 py-3 text-xs text-slate-500">Mã chưa khai quy cách pallet. Gõ số pallet hoặc số / pallet ở trên.</p>}
                {qtys.map((q, i) => (
                  <div key={i} className="flex items-center gap-2 px-3 py-1">
                    <span className="w-16 shrink-0 text-xs text-slate-500">Pallet {i + 1}</span>
                    <div className="min-w-0 flex-1 max-w-[220px] [&_input]:h-10 sm:[&_input]:h-8 [&_input]:text-sm [&_input]:font-normal"><QtyInput compact value={q} mat={mat} onChange={v => setQtys(a => a.map((x, j) => (j === i ? v : x)))} /></div>
                    <button type="button" aria-label={`Bỏ pallet ${i + 1}`} className="h-9 w-9 sm:h-8 sm:w-8 shrink-0 inline-flex items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-red-600" onClick={() => setQtys(a => a.filter((_, j) => j !== i))}><X className="h-4 w-4" /></button>
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-2 border-t border-slate-200 bg-slate-50 px-3 py-1.5 text-xs">
                <button type="button" className="inline-flex h-8 items-center gap-1 text-sky-700 hover:underline" onClick={() => setQtys(a => [...a, Math.max(0, left)])}><Plus className="h-3.5 w-3.5" />Thêm pallet</button>
                <span className={`ml-auto tabular-nums ${left === 0 ? 'text-slate-600' : 'text-red-600 font-medium'}`} data-testid="split-left">
                  {left === 0 ? `${qtys.length} pallet, đủ ${qtyCode(line.qty, mat)}` : left > 0 ? `Còn thiếu ${qtyCode(left, mat)}` : `Dư ${qtyCode(-left, mat)}`}
                </span>
              </div>
            </div>
          </section>
        )}
        <section>
          <Label className="text-xs">Vị trí nhập <span className="text-red-500">*</span></Label>
          <div className="flex gap-1.5">
            <div className="min-w-0 flex-1">
              <SingleSelect serverSearch onSearchChange={setTerm} loading={isFetching} value={loc.id} selectedLabel={loc.code} placeholder="Chọn vị trí" triggerClassName="h-11 sm:h-9"
                onChange={id => { const hit = (locs as PutawayLocRow[]).find(l => l.id === id); if (hit) setLoc({ id, code: hit.location_code }) }}
                options={(locs as PutawayLocRow[]).map(l => ({ value: l.id, label: l.location_code, node: <PutawayOption loc={l} />, disabled: putawayFull(l) }))} />
            </div>
            <LocationScanButton warehouseId={warehouseId} materialId={line.material_id} nccId={line.ncc_id} onPicked={l => setLoc({ id: l.id, code: l.location_code })} />
          </div>
          {!draft && <p className="mt-1 text-xs text-slate-500">Chỉ đổi cho pallet chưa nhập của dòng này.</p>}
        </section>
        <p className="text-xs text-slate-500">NSX {line.production_date.slice(0, 10).split('-').reverse().join('-')} · Lot {line.lot} · {line.ncc_name} · ĐVT {unitCode(mat?.base_unit)}</p>
      </div>
    </FormSheet>
  )
}
