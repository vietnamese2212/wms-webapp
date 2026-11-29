// CÀI ĐẶT MES → tab "Quy trình theo mã" (29/11 — user: "khi setup thông tin mã hàng BTP ⇒ khai quy trình bồn của nó: 1 mã có thể có nhiều
// quy trình, và thiết lập quy trình nào là mặc định"; "Mã dịch là mã kèm theo của BTP nếu BTP đó có dịch").
// Mỗi mã bán thành phẩm một dòng: mã dịch kèm theo · các quy trình bồn (★ = mặc định). Luật (backend chặn, form khoá sẵn):
// sơ đồ có nhánh Dịch ⇔ mã có mã dịch · đúng MỘT quy trình mặc định · mã dịch phải là mã BTP cùng đơn vị.
// Dùng chung: form `BtpRouteForm` cũng mở từ form Mã hàng (bật cờ Bán thành phẩm).
import { useEffect, useMemo, useState } from 'react'
import type { AxiosError } from 'axios'
import { Pencil, Star } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { FormSheet } from '@/components/shared/FormSheet'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { useBtpRouteList, useTankRoutes, useSaveBtpRoutes, type BtpRouteRow, type RouteRow } from '@/api/productionHooks'
import { unitCode } from '@/utils/unitCode'

const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Không lưu được — thử lại'
const NONE = '__none__'

/** Phần chọn mã dịch + quy trình — dùng trong form của tab này và trong form Mã hàng */
export function BtpRoutePicker({ row, all, routes, companion, onCompanion, picked, onPicked, def, onDef, disabled }: {
  row: { material_id?: string; base_unit: string | null }; all: BtpRouteRow[]; routes: RouteRow[]
  companion: string | null; onCompanion: (id: string | null) => void
  picked: string[]; onPicked: (ids: string[]) => void; def: string; onDef: (id: string) => void; disabled?: boolean
}) {
  // mã dịch: mã BTP khác, cùng đơn vị, chưa có mã dịch riêng (dịch của dịch không có)
  const dichOpts = useMemo(() => [
    { value: NONE, label: 'Không có dịch', sub: 'mẻ một phiếu' },
    ...all.filter(m => m.material_id !== row.material_id && m.is_active && !m.companion && unitCode(m.base_unit) === unitCode(row.base_unit) && !m.routes.length)
      .map(m => ({ value: m.material_id, label: m.material_code, sub: `${m.short_name ?? ''}${m.companion_of.length ? ` · đang kèm ${m.companion_of.join(', ')}` : ''}` })),
    // mã dịch đang chọn mà không còn hợp lệ theo bộ lọc trên vẫn phải hiện nhãn
    ...all.filter(m => m.material_id === companion && (m.companion || m.routes.length || !m.is_active || unitCode(m.base_unit) !== unitCode(row.base_unit)))
      .map(m => ({ value: m.material_id, label: m.material_code, sub: m.short_name ?? '' })),
  ], [all, row.material_id, row.base_unit, companion])
  const usable = (r: RouteRow) => r.has_dich === !!companion
  const toggle = (id: string) => {
    const next = picked.includes(id) ? picked.filter(x => x !== id) : [...picked, id]
    onPicked(next)
    if (!next.includes(def)) onDef(next[0] ?? '')
  }
  return (
    <div className="space-y-3">
      <div>
        <Label className="text-xs">Mã dịch kèm theo</Label>
        <SingleSelect value={companion ?? NONE} disabled={disabled} triggerClassName="h-9 sm:h-8 text-xs mt-0.5"
          onChange={v => { const c = v === NONE ? null : v; onCompanion(c); const keep = picked.filter(id => routes.find(r => r.id === id)?.has_dich === !!c); onPicked(keep); if (!keep.includes(def)) onDef(keep[0] ?? '') }}
          options={dichOpts} />
        <p className="text-[11px] text-slate-500 mt-0.5">Có mã dịch ⇒ mỗi mẻ có 2 phiếu chế biến: phiếu Base (công thức của mã này) và phiếu Dịch (công thức của mã dịch).</p>
      </div>
      <div>
        <Label className="text-xs">Quy trình bồn <span className="text-red-500">*</span></Label>
        <div className="mt-1 space-y-1" data-testid="btp-route-picker">
          {!routes.length && <p className="text-[11px] text-amber-700">Chưa có quy trình nào — vẽ ở Cài đặt MES → Quy trình bồn.</p>}
          {routes.map(r => {
            const on = picked.includes(r.id), ok = usable(r) && r.is_active
            return (
              <div key={r.id} className={`flex items-center gap-2 rounded-md border px-2 py-1.5 ${on ? 'border-sky-400 bg-sky-50' : 'border-slate-200'} ${ok || on ? '' : 'opacity-60'}`}>
                <button type="button" disabled={disabled || (!ok && !on)} aria-pressed={on} onClick={() => toggle(r.id)} data-route={r.name}
                  className="flex-1 min-w-0 text-left touch-target">
                  <span className="flex items-center gap-1.5 text-xs font-semibold">
                    <span className={`h-3.5 w-3.5 shrink-0 rounded-sm border flex items-center justify-center text-[10px] leading-none ${on ? 'bg-sky-600 border-sky-600 text-white' : 'border-slate-300'}`}>{on ? '✓' : ''}</span>
                    <span className="min-w-0 break-words">{r.name}</span>
                  </span>
                  <span className="block pl-5 text-[10px] text-slate-500">{r.steps} chặng{r.machines.length ? ` · ${r.machines.join(', ')}` : ''}{r.has_dich ? ' · có nhánh Dịch' : ''}
                    {!usable(r) && <span className="text-amber-700"> — {r.has_dich ? 'chỉ cho mã có mã dịch' : 'chỉ cho mã không có dịch'}</span>}
                    {!r.is_active && <span className="text-amber-700"> — đã ngừng dùng</span>}</span>
                </button>
                {on && (
                  <button type="button" disabled={disabled} onClick={() => onDef(r.id)} aria-pressed={def === r.id} title="Đặt làm quy trình mặc định"
                    className={`touch-target shrink-0 inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] ${def === r.id ? 'text-amber-700 font-semibold' : 'text-slate-400 hover:text-amber-600'}`}>
                    <Star className={`h-3.5 w-3.5 ${def === r.id ? 'fill-amber-400 text-amber-500' : ''}`} />{def === r.id ? 'Mặc định' : 'Đặt mặc định'}
                  </button>
                )}
              </div>
            )
          })}
        </div>
        <p className="text-[11px] text-slate-500 mt-0.5">Mở mẻ chọn sẵn quy trình mặc định, đổi được sang quy trình khác của mã (vd xưởng 1 / xưởng 2).</p>
      </div>
    </div>
  )
}

function BtpRouteForm({ row, all, routes, onClose }: { row: BtpRouteRow | null; all: BtpRouteRow[]; routes: RouteRow[]; onClose: () => void }) {
  const save = useSaveBtpRoutes()
  const [companion, setCompanion] = useState<string | null>(null)
  const [picked, setPicked] = useState<string[]>([]); const [def, setDef] = useState(''); const [err, setErr] = useState('')
  useEffect(() => {
    if (!row) return
    setCompanion(row.companion?.id ?? null); setPicked(row.routes.map(r => r.route_id)); setDef(row.routes.find(r => r.is_default)?.route_id ?? ''); setErr('')
  }, [row?.material_id]) // eslint-disable-line react-hooks/exhaustive-deps
  async function onSave() {
    if (!row) return
    setErr('')
    try { await save.mutateAsync({ materialId: row.material_id, companion_material_id: companion, routes: picked.map(id => ({ route_id: id, is_default: id === def })) }); onClose() }
    catch (e) { setErr(apiMsg(e)) }
  }
  const isDich = !!row?.companion_of.length
  return (
    <FormSheet open={!!row} onClose={onClose} title={`Quy trình bồn — ${row?.material_code ?? ''}`} description={row?.short_name ?? undefined}
      footer={<>
        <Button variant="outline" size="sm" className="h-8" onClick={onClose}>Huỷ</Button>
        <Button size="sm" className="h-8" disabled={save.isPending || (picked.length > 0 && !def)} onClick={() => void onSave()}>{save.isPending ? 'Đang lưu…' : 'Lưu'}</Button>
      </>}>
      {row && (
        <div className="space-y-3">
          {isDich && <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">Mã này đang là <b>mã dịch</b> của {row.companion_of.join(', ')} — nó đi theo quy trình của mã đó, không cần khai quy trình riêng.</div>}
          <BtpRoutePicker row={row} all={all} routes={routes} companion={companion} onCompanion={setCompanion} picked={picked} onPicked={setPicked} def={def} onDef={setDef} />
          {err && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{err}</div>}
        </div>
      )}
    </FormSheet>
  )
}

export function BtpRouteSettings({ canConfigure }: { canConfigure: boolean }) {
  const { data: rows = [], isLoading, isError, error } = useBtpRouteList()
  const { data: routes = [] } = useTankRoutes()
  const [term, setTerm] = useState('')
  const [editId, setEditId] = useState('')
  const routeName = (id: string) => routes.find(r => r.id === id)?.name ?? '—'
  const q = term.trim().toLowerCase()
  const shown = rows.filter(m => !q || m.material_code.toLowerCase().includes(q) || (m.short_name ?? '').toLowerCase().includes(q))
  const missing = rows.filter(m => m.is_active && !m.routes.length && !m.companion_of.length).length
  return (
    <div className="space-y-2 max-w-5xl">
      <div className="flex flex-wrap items-center gap-2">
        <Input value={term} onChange={e => setTerm(e.target.value)} placeholder="Tìm mã / tên bán thành phẩm" className="h-9 sm:h-8 text-xs w-full sm:w-64" aria-label="Tìm mã bán thành phẩm" />
        <span className="text-[11px] text-slate-500">{rows.length} mã bán thành phẩm{missing ? <> · <span className="text-red-600 font-semibold">{missing} mã chưa khai quy trình</span></> : ''}</span>
      </div>
      {isError && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{apiMsg(error)}</div>}
      <div className="overflow-auto rounded-md border border-slate-200 bg-white">
        <table className="w-full text-xs" data-testid="btp-routes">
          <thead><tr className="bg-white border-b border-slate-200 text-left">
            {['Mã BTP', 'Tên', 'Mã dịch kèm theo', 'Quy trình bồn', ''].map(h => <th key={h} className="px-2 py-1.5 font-bold text-slate-700 whitespace-nowrap">{h}</th>)}
          </tr></thead>
          <tbody>
            {isLoading && <tr><td colSpan={5} className="px-2 py-2 text-slate-400">Đang tải…</td></tr>}
            {!isLoading && !shown.length && <tr><td colSpan={5} className="px-2 py-2 text-slate-400">{rows.length ? 'Không có mã nào khớp' : 'Chưa có mã bán thành phẩm — bật cờ "Bán thành phẩm" ở Mã hàng.'}</td></tr>}
            {shown.map(m => (
              <tr key={m.material_id} className={`border-t border-slate-100 ${m.is_active ? '' : 'opacity-50'}`} data-btp={m.material_code}>
                <td className="px-2 py-1.5 font-mono font-semibold whitespace-nowrap">{m.material_code}</td>
                <td className="px-2 py-1.5 min-w-[140px]">{m.short_name ?? ''} <span className="text-slate-400">· {unitCode(m.base_unit)}</span></td>
                <td className="px-2 py-1.5 whitespace-nowrap">{m.companion ? <span className="font-mono">{m.companion.material_code}</span>
                  : m.companion_of.length ? <span className="text-slate-500">là mã dịch của <span className="font-mono">{m.companion_of.join(', ')}</span></span> : <span className="text-slate-300">—</span>}</td>
                <td className="px-2 py-1.5">
                  <span className="flex flex-wrap gap-1">
                    {m.routes.map(r => <StatusBadge key={r.route_id} tone={r.is_default ? 'sky' : 'slate'}>{r.is_default ? '★ ' : ''}{routeName(r.route_id)}</StatusBadge>)}
                    {!m.routes.length && (m.companion_of.length ? <span className="text-slate-400">theo mã chính</span> : <StatusBadge tone="red">Chưa khai quy trình</StatusBadge>)}
                  </span>
                </td>
                <td className="px-2 py-1 text-right">
                  {canConfigure && <button type="button" onClick={() => setEditId(m.material_id)} aria-label={`Sửa quy trình của ${m.material_code}`}
                    className="touch-target inline-flex items-center justify-center rounded border border-amber-200 bg-amber-50 p-1.5 text-amber-800 hover:bg-amber-100"><Pencil className="h-3.5 w-3.5" /></button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-slate-500">Mã chưa khai quy trình vẫn mở mẻ được như trước (một bồn rồi rót) — khai quy trình để app dẫn dịch đi đúng chặng và chỉ cho máy rót rút ở chặng cuối.</p>
      <BtpRouteForm row={rows.find(m => m.material_id === editId) ?? null} all={rows} routes={routes} onClose={() => setEditId('')} />
    </div>
  )
}
