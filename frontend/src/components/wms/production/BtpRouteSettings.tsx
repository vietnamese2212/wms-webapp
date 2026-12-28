// CÀI ĐẶT MES → tab "Quy trình theo mã" (29/11 — user: "khi setup thông tin mã hàng BTP ⇒ khai quy trình bồn của nó: 1 mã có thể có nhiều
// quy trình, và thiết lập quy trình nào là mặc định").
// 30/11 (user chốt lại): MÃ DỊCH là MÃ CON của mã BTP — tạo ngay trong mã BTP (khối `DichCodesBox`, dùng ở form Mã hàng và ở tab này), một mã
// BTP có nhiều mã dịch, một mã mặc định; mã dịch vẫn là một mã hàng riêng (tìm được ở Mã hàng, mang nhãn "Dịch"). Mã dịch không khai quy
// trình: mẻ dịch đi theo NHÁNH DỊCH trong quy trình của mã BTP cha. Mỗi mã khai "1 KG = ? L" (bồn tính lít).
import { TipNote } from '@/components/shared/TipNote'
import { useEffect, useState } from 'react'
import type { AxiosError } from 'axios'
import { Pencil, Plus, Star, X } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { FormSheet } from '@/components/shared/FormSheet'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { useMaterials } from '@/api/hooks'
import { useBtpRouteList, useTankRoutes, useSaveBtpRoutes, useCreateDichCode, useUpdateDichCode, useSaveBtpMes, type BtpRouteRow, type RouteRow } from '@/api/productionHooks'
import { unitCode } from '@/utils/unitCode'
import { nextDichCode } from '@/utils/dichCode'
import { parseVnNumber, vnNumberInput } from '@/utils/vnNumber'

const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Không lưu được — thử lại'
const nf = (n: number) => n.toLocaleString('vi-VN', { maximumFractionDigits: 4 })

/** Phần chọn quy trình bồn của một mã BTP (một mặc định) — dùng trong form của tab này và trong form Mã hàng.
 *  30/11 (user: "quy trình bồn có rất nhiều… bấm vào thì mới hiện lên chứ để ở form thì dài lắm"): form chỉ in các quy trình ĐÃ CHỌN; danh sách
 *  đầy đủ nằm trong ô chọn chuẩn (SingleSelect — bấm mới xổ ra, có ô tìm). Nhãn ô do nơi gọi đặt. */
export function BtpRoutePicker({ routes, picked, onPicked, def, onDef, disabled }: {
  routes: RouteRow[]; picked: string[]; onPicked: (ids: string[]) => void; def: string; onDef: (id: string) => void; disabled?: boolean
}) {
  const add = (id: string) => { if (!id || picked.includes(id)) return; onPicked([...picked, id]); if (!def || !picked.includes(def)) onDef(id) }
  const remove = (id: string) => { const next = picked.filter(x => x !== id); onPicked(next); if (def === id) onDef(next[0] ?? '') }
  const info = (r: RouteRow) => `${r.steps} chặng${r.machines.length ? ` · ${r.machines.join(', ')}` : ''}${r.has_dich ? ' · có nhánh Dịch' : ''}`
  const rest = routes.filter(r => r.is_active && !picked.includes(r.id))
  return (
    <div className="space-y-1" data-testid="btp-route-picker">
      {picked.map(id => {
        const r = routes.find(x => x.id === id)
        return (
          <div key={id} className="flex items-center gap-1.5 rounded-md border border-sky-300 bg-sky-50 px-2 py-1 text-xs" data-route={r?.name ?? id}>
            <span className="min-w-0 flex-1">
              <span className="font-semibold break-words">{r?.name ?? '(quy trình đã xóa)'}</span>
              {r && <span className="text-[10px] text-slate-500"> · {info(r)}{!r.is_active && <span className="text-amber-700"> — đã ngừng dùng</span>}</span>}
            </span>
            <button type="button" disabled={disabled} onClick={() => onDef(id)} aria-pressed={def === id} title="Đặt làm quy trình mặc định"
              className={`touch-target shrink-0 inline-flex items-center gap-1 rounded px-1 text-[11px] disabled:opacity-60 ${def === id ? 'text-amber-700 font-semibold' : 'text-slate-400 hover:text-amber-600'}`}>
              <Star className={`h-3.5 w-3.5 ${def === id ? 'fill-amber-400 text-amber-500' : ''}`} />{def === id ? 'Mặc định' : 'Đặt mặc định'}
            </button>
            {!disabled && <button type="button" onClick={() => remove(id)} aria-label={`Bỏ quy trình ${r?.name ?? ''}`} title="Bỏ quy trình này khỏi mã"
              className="touch-target shrink-0 inline-flex items-center justify-center rounded p-0.5 text-slate-400 hover:bg-white hover:text-red-600"><X className="h-3.5 w-3.5" /></button>}
          </div>
        )
      })}
      {disabled && !picked.length && <p className="text-[11px] text-slate-500">Chưa gán quy trình nào.</p>}
      {!disabled && (routes.length
        ? <div data-testid="btp-route-add"><SingleSelect value="" onChange={add} searchable={rest.length > 6} searchPlaceholder="Tìm quy trình…" triggerClassName="h-8 w-full text-xs"
            placeholder={!rest.length ? 'Đã chọn hết các quy trình đang dùng' : picked.length ? 'Thêm quy trình khác…' : 'Chọn quy trình bồn…'} disabled={!rest.length}
            options={rest.map(r => ({ value: r.id, label: r.name, sub: info(r) }))} /></div>
        : <p className="text-[11px] text-amber-700">Chưa có quy trình nào — vẽ ở Cài đặt MES → Quy trình bồn.</p>)}
    </div>
  )
}

/** MÃ DỊCH của một mã BTP: xem · thêm (mã + tên + quy đổi) · sửa tên / quy đổi · đặt mặc định. Mỗi mã dịch là một dòng Mã hàng thật — ghi qua
 *  cửa của Sản xuất (quyền "Khai mã dịch"), server chép loại hàng · đơn vị · nhà sản xuất từ mã BTP cha. `canEdit` = có quyền đó. */
export interface DichDraft { name: string; ratio: number | null }
/** `drafts` + `onDrafts`: chế độ NHÁP cho form TẠO mã BTP (mã cha chưa có id) — nơi gọi tạo các mã dịch nháp sau khi lưu mã cha. `baseUnit` = đơn vị của mã cha đang gõ. */
export function DichCodesBox({ parent, canEdit, drafts, onDrafts, baseUnit, parentCode }: {
  drafts?: DichDraft[]; onDrafts?: (d: DichDraft[]) => void; baseUnit?: string | null
  /** chế độ nháp: mã BTP đang gõ — để in trước mã dịch sẽ sinh (<mã BTP>.1, .2 …) */
  parentCode?: string
  parent: { id: string; material_code: string; category?: string | null; product_type?: string | null; base_unit?: string | null; storage_category?: string | null; manufacturer_id?: string | null } | null
  canEdit: boolean
}) {
  const qc = useQueryClient()
  const list = useMaterials({ semi_finished: 1, dich_parent_id: parent?.id ?? '', limit: 50 }, !!parent?.id)
  const create = useCreateDichCode(); const update = useUpdateDichCode()
  const [name, setName] = useState(''); const [ratio, setRatio] = useState('')
  const [edit, setEdit] = useState<{ id: string; name: string; ratio: string } | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => { setName(''); setRatio(''); setEdit(null); setErr('') }, [parent?.id])
  const busy = create.isPending || update.isPending
  const draftMode = !parent?.id && !!onDrafts
  const kg = unitCode(draftMode ? baseUnit : parent?.base_unit) !== 'L'
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['prod-btp-routes'] }); void qc.invalidateQueries({ queryKey: ['materials'] }) }
  const ratioOf = (s: string): number | null | 'bad' => { if (!s.trim()) return null; const n = parseVnNumber(s); return n == null || n <= 0 || n > 100 ? 'bad' : n }
  async function add() {
    if (draftMode) {
      const r0 = ratioOf(ratio)
      if (r0 === 'bad') { setErr('Quy đổi 1 KG ra lít là số lớn hơn 0, tối đa 100'); return }
      if (kg && r0 == null) { setErr('Mã dịch tính KG phải khai quy đổi "1 KG = ? L"'); return }
      setErr(''); onDrafts!([...(drafts ?? []), { name: name.trim(), ratio: kg ? r0 : null }]); setName(''); setRatio(''); return
    }
    if (!parent) return
    const r = ratioOf(ratio)
    if (r === 'bad') { setErr('Quy đổi 1 KG ra lít là số lớn hơn 0, tối đa 100'); return }
    if (kg && r == null) { setErr('Mã dịch tính KG phải khai quy đổi "1 KG = ? L"'); return }
    setErr('')
    try {
      await create.mutateAsync({ parentId: parent.id, name: name.trim(), liters_per_kg: r })
      setName(''); setRatio(''); refresh()
    } catch (e) { setErr(apiMsg(e)) }
  }
  async function saveEdit() {
    if (!edit) return
    const r = ratioOf(edit.ratio)
    if (r === 'bad') { setErr('Quy đổi 1 KG ra lít là số lớn hơn 0, tối đa 100'); return }
    if (kg && r == null) { setErr('Mã dịch tính KG phải khai quy đổi "1 KG = ? L"'); return }
    setErr('')
    try { await update.mutateAsync({ id: edit.id, name: edit.name.trim(), liters_per_kg: r }); setEdit(null); refresh() } catch (e) { setErr(apiMsg(e)) }
  }
  async function setDefault(id: string) {
    setErr('')
    try { await update.mutateAsync({ id, dich_default: true }); refresh() } catch (e) { setErr(apiMsg(e)) }
  }
  const rows = list.data ?? []
  const draftCode = (i: number) => `${(parentCode ?? '').trim().toUpperCase() || '‹mã BTP›'}.${i + 1}`
  const nextCode = draftMode ? draftCode((drafts ?? []).length) : parent ? nextDichCode(parent.material_code, rows.map(r => r.material_code)) : ''
  return (
    <div data-testid="dich-codes-box">
      <Label className="text-xs">Mã dịch của mã này</Label>
      {draftMode ? (
        <div className="mt-1 space-y-1" data-testid="dich-drafts">
          {!(drafts ?? []).length && <p className="text-[11px] text-slate-500">Chưa có mã dịch — bỏ trống nếu mã này chạy một mẻ, không có mẻ dịch.</p>}
          {(drafts ?? []).map((d, i) => (
            <div key={i} className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border px-2 py-1.5 text-xs ${i === 0 ? 'border-amber-300 bg-amber-50/60' : 'border-slate-200'}`} data-dich={draftCode(i)}>
              <span className="font-mono font-semibold">{draftCode(i)}</span><span className="min-w-0 flex-1 break-words">{d.name}</span>
              {kg && d.ratio != null && <span className="tabular-nums text-slate-600">1 KG = {nf(d.ratio)} L</span>}
              {i === 0 && <span className="text-[11px] font-semibold text-amber-700">★ mặc định</span>}
              <button type="button" onClick={() => onDrafts!((drafts ?? []).filter((_, k) => k !== i))} aria-label={`Bỏ mã dịch ${draftCode(i)}`} className="touch-target inline-flex items-center justify-center rounded p-0.5 text-slate-400 hover:text-red-600"><X className="h-3.5 w-3.5" /></button>
            </div>
          ))}
          {canEdit && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-dashed border-slate-300 px-2 py-1.5" data-testid="dich-add">
              <span className="font-mono text-xs font-semibold text-slate-500" data-testid="dich-next-code" title="Mã dịch tự đặt: mã BTP + .1, .2 …">{nextCode}</span>
              <Input value={name} onChange={e => setName(e.target.value)} maxLength={200} placeholder="Tên dịch" aria-label="Tên dịch" className="h-8 flex-1 min-w-[140px] text-xs" />
              {kg && <Input value={ratio} onChange={e => setRatio(e.target.value)} inputMode="decimal" placeholder="1 KG = ? L *" aria-label="Quy đổi 1 KG ra lít của mã dịch" className="h-8 w-24 text-xs" />}
              <Button type="button" size="sm" variant="outline" className="h-8" disabled={!name.trim()} onClick={() => void add()}><Plus className="h-3.5 w-3.5 mr-1" />Thêm mã dịch</Button>
            </div>
          )}
          <TipNote label="Mã dịch tự đặt: mã này + .1, .2 …" tip="Mã dịch được tạo cùng lúc khi bấm Lưu; mỗi mã là một mã hàng riêng, đơn vị và loại hàng theo mã này." />
          {err && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{err}</div>}
        </div>
      ) : !parent?.id ? <p className="mt-0.5 text-[11px] text-slate-500">Lưu mã bán thành phẩm trước, rồi mở lại để thêm mã dịch.</p> : (
        <div className="mt-1 space-y-1">
          {list.isLoading && <p className="text-[11px] text-slate-400">Đang tải…</p>}
          {!list.isLoading && !rows.length && <p className="text-[11px] text-slate-500">Chưa có mã dịch — mã này chạy một mẻ, không có mẻ dịch.</p>}
          {rows.map(d => edit?.id === d.id ? (
            <div key={d.id} className="flex flex-wrap items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5" data-dich={d.material_code}>
              <span className="font-mono text-xs font-semibold">{d.material_code}</span>
              <Input value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} maxLength={200} aria-label="Tên mã dịch" className="h-8 flex-1 min-w-[140px] text-xs bg-white" />
              {kg && <Input value={edit.ratio} onChange={e => setEdit({ ...edit, ratio: e.target.value })} inputMode="decimal" placeholder="1 KG = ? L" aria-label="Quy đổi 1 KG ra lít" className="h-8 w-24 text-xs bg-white" />}
              <Button size="sm" className="h-8" disabled={busy || !edit.name.trim()} onClick={() => void saveEdit()}>Lưu</Button>
              <Button size="sm" variant="outline" className="h-8" onClick={() => setEdit(null)}>Hủy</Button>
            </div>
          ) : (
            <div key={d.id} className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border px-2 py-1.5 text-xs ${d.is_active === false ? 'opacity-50 ' : ''}${d.dich_default ? 'border-amber-300 bg-amber-50/60' : 'border-slate-200'}`} data-dich={d.material_code}>
              <span className="font-mono font-semibold">{d.material_code}</span>
              <span className="min-w-0 flex-1 break-words">{d.short_name ?? d.material_description}</span>
              {kg && <span className={`tabular-nums ${d.liters_per_kg == null ? 'text-red-600' : 'text-slate-600'}`}>{d.liters_per_kg == null ? 'chưa khai quy đổi' : `1 KG = ${nf(Number(d.liters_per_kg))} L`}</span>}
              {canEdit && <button type="button" disabled={busy || !!d.dich_default} onClick={() => void setDefault(d.id)} aria-pressed={!!d.dich_default} title="Đặt làm mã dịch mặc định"
                className={`touch-target inline-flex items-center gap-1 rounded px-1 text-[11px] ${d.dich_default ? 'font-semibold text-amber-700' : 'text-slate-400 hover:text-amber-600'}`}>
                <Star className={`h-3.5 w-3.5 ${d.dich_default ? 'fill-amber-400 text-amber-500' : ''}`} />{d.dich_default ? 'Mặc định' : 'Đặt mặc định'}</button>}
              {!canEdit && d.dich_default && <span className="text-[11px] font-semibold text-amber-700">★ mặc định</span>}
              {canEdit && <button type="button" onClick={() => { setErr(''); setEdit({ id: d.id, name: d.material_description ?? d.short_name ?? '', ratio: vnNumberInput(d.liters_per_kg ?? null) }) }} aria-label={`Sửa mã dịch ${d.material_code}`}
                className="touch-target inline-flex items-center justify-center rounded border border-amber-200 bg-amber-50 p-1 text-amber-800 hover:bg-amber-100"><Pencil className="h-3 w-3" /></button>}
            </div>
          ))}
          {canEdit && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-dashed border-slate-300 px-2 py-1.5" data-testid="dich-add">
              <span className="font-mono text-xs font-semibold text-slate-500" data-testid="dich-next-code" title="Mã dịch tự đặt: mã BTP + .1, .2 …">{nextCode}</span>
              <Input value={name} onChange={e => setName(e.target.value)} maxLength={200} placeholder="Tên dịch" aria-label="Tên dịch" className="h-8 flex-1 min-w-[140px] text-xs" />
              {kg && <Input value={ratio} onChange={e => setRatio(e.target.value)} inputMode="decimal" placeholder="1 KG = ? L *" aria-label="Quy đổi 1 KG ra lít của mã dịch" className="h-8 w-24 text-xs" />}
              <Button size="sm" variant="outline" className="h-8" disabled={busy || !name.trim()} onClick={() => void add()}><Plus className="h-3.5 w-3.5 mr-1" />Thêm mã dịch</Button>
            </div>
          )}
          <TipNote label="Mã dịch tự đặt: mã này + .1, .2 …" tip='Mỗi mã dịch là một mã hàng riêng (tìm được ở Mã hàng, nhãn "Dịch"), đơn vị và loại hàng chép theo mã này. Có hơn một mã dịch thì mở mẻ dịch phải chọn mã.' />
          {err && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{err}</div>}
        </div>
      )}
    </div>
  )
}

function BtpRouteForm({ row, routes, canConfigure, canDich, onClose }: { row: BtpRouteRow | null; routes: RouteRow[]; canConfigure: boolean; canDich: boolean; onClose: () => void }) {
  const save = useSaveBtpRoutes(); const saveMes = useSaveBtpMes()
  const [picked, setPicked] = useState<string[]>([]); const [def, setDef] = useState(''); const [err, setErr] = useState('')
  const [ratio, setRatio] = useState(''); const [req, setReq] = useState(false)
  const kg = unitCode(row?.base_unit) !== 'L'
  useEffect(() => {
    if (!row) return
    setPicked(row.routes.map(r => r.route_id)); setDef(row.routes.find(r => r.is_default)?.route_id ?? ''); setErr('')
    setRatio(vnNumberInput(row.liters_per_kg ?? null)); setReq(!!row.dich_required)
  }, [row?.material_id]) // eslint-disable-line react-hooks/exhaustive-deps
  async function onSave() {
    if (!row) return
    setErr('')
    const n = ratio.trim() ? parseVnNumber(ratio) : null
    if (canDich && kg && (n == null || n <= 0 || n > 100)) { setErr(ratio.trim() ? 'Quy đổi 1 KG ra lít là số lớn hơn 0, tối đa 100' : 'Mã bán thành phẩm tính KG phải khai quy đổi "1 KG = ? L"'); return }
    try {
      if (canDich) await saveMes.mutateAsync({ materialId: row.material_id, ...(kg ? { liters_per_kg: n } : {}), dich_required: req })
      if (canConfigure) await save.mutateAsync({ materialId: row.material_id, routes: picked.map(id => ({ route_id: id, is_default: id === def })) })
      onClose()
    } catch (e) { setErr(apiMsg(e)) }
  }
  return (
    <FormSheet open={!!row} onClose={onClose} title={`Mã bán thành phẩm — ${row?.material_code ?? ''}`} description={row?.short_name ?? undefined}
      footer={<>
        <Button variant="outline" size="sm" className="h-8" onClick={onClose}>Đóng</Button>
        <Button size="sm" className="h-8" disabled={save.isPending || saveMes.isPending || (canConfigure && picked.length > 0 && !def)} onClick={() => void onSave()}>{save.isPending || saveMes.isPending ? 'Đang lưu…' : 'Lưu'}</Button>
      </>}>
      {row && (
        <div className="space-y-4">
          {kg && (
            <div data-testid="btp-mes-ratio">
              <Label className="text-xs">Quy đổi vào bồn: 1 KG = ? L <span className="text-red-500">*</span></Label>
              <Input value={ratio} onChange={e => setRatio(e.target.value)} disabled={!canDich} inputMode="decimal" placeholder="vd 0,97" aria-label="Quy đổi 1 KG ra lít" className="mt-1 h-9 sm:h-8 w-32 text-xs" />
            </div>
          )}
          <DichCodesBox parent={{ id: row.material_id, material_code: row.material_code, base_unit: row.base_unit }} canEdit={canDich} />
          <label className={`flex items-start gap-2 ${canDich ? 'cursor-pointer' : 'opacity-70'}`} data-testid="btp-mes-required">
            <input type="checkbox" checked={req} disabled={!canDich} onChange={e => setReq(e.target.checked)} className="h-4 w-4 mt-0.5 rounded accent-amber-600 shrink-0" />
            <span className="min-w-0"><span className="block text-xs font-medium text-slate-800">Mở mẻ mã này bắt buộc có mẻ dịch</span>
              <span className="block text-[11px] text-slate-500 leading-snug">Dùng cho mã luôn sản xuất cùng dịch (vd SP thạch = mẻ base + mẻ dịch thạch): form Mở mẻ bật sẵn phần "Mở kèm mẻ dịch", mẻ BTP chưa có mẻ dịch thì chưa nạp bồn được; mẻ nào không cần dịch, QA tắt trên mẻ đó. Không phải phiếu theo dõi "Dịch thạch".</span></span>
          </label>
          {!canDich && <p className="text-[11px] text-amber-700">Mã dịch, quy đổi lít, ô "bắt buộc có mẻ dịch": cần quyền "Khai mã dịch" (Phó phòng QA · Trưởng phòng QA).</p>}
          <div>
            <Label className="text-xs">Quy trình bồn <span className="text-red-500">*</span></Label>
            <div className="mt-1"><BtpRoutePicker routes={routes} picked={picked} onPicked={setPicked} def={def} onDef={setDef} disabled={!canConfigure} /></div>
            <TipNote className="mt-0.5" label="Mở mẻ chọn sẵn quy trình mặc định" tip="Lúc mở mẻ đổi được sang quy trình khác của mã (vd xưởng 1 / xưởng 2). Mã có mã dịch: chọn quy trình có nhánh Dịch." />
          </div>
          {err && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{err}</div>}
        </div>
      )}
    </FormSheet>
  )
}

export function BtpRouteSettings({ canConfigure, canDich }: { canConfigure: boolean; canDich: boolean }) {
  const { data: rows = [], isLoading, isError, error } = useBtpRouteList()
  const { data: routes = [] } = useTankRoutes()
  const [term, setTerm] = useState('')
  const [editId, setEditId] = useState('')
  const routeName = (id: string) => routes.find(r => r.id === id)?.name ?? '—'
  const q = term.trim().toLowerCase()
  const shown = rows.filter(m => !q || m.material_code.toLowerCase().includes(q) || (m.short_name ?? '').toLowerCase().includes(q)
    || m.dich_codes.some(d => d.material_code.toLowerCase().includes(q) || (d.short_name ?? '').toLowerCase().includes(q)))
  const missing = rows.filter(m => m.is_active && !m.routes.length).length
  const noRatio = rows.filter(m => m.is_active && unitCode(m.base_unit) !== 'L' && m.liters_per_kg == null).length
  const HEAD = ['Mã BTP', 'Tên', '1 KG = ? L', 'Mã dịch', 'Quy trình bồn', '']
  return (
    <div className="space-y-2 max-w-6xl">
      <div className="flex flex-wrap items-center gap-2">
        <Input value={term} onChange={e => setTerm(e.target.value)} placeholder="Tìm mã / tên BTP, mã dịch" className="h-9 sm:h-8 text-xs w-full sm:w-64" aria-label="Tìm mã bán thành phẩm" />
        <span className="text-[11px] text-slate-500">{rows.length} mã bán thành phẩm{missing ? <> · <span className="text-red-600 font-semibold">{missing} mã chưa khai quy trình</span></> : ''}{noRatio ? <> · <span className="text-red-600 font-semibold">{noRatio} mã chưa khai quy đổi lít</span></> : ''}</span>
      </div>
      {isError && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{apiMsg(error)}</div>}
      <div className="overflow-auto rounded-md border border-slate-200 bg-white">
        <table className="w-full text-xs" data-testid="btp-routes">
          <thead><tr className="bg-white border-b border-slate-200 text-left">
            {HEAD.map(h => <th key={h} className="px-2 py-1.5 font-bold text-slate-700 whitespace-nowrap">{h}</th>)}
          </tr></thead>
          <tbody>
            {isLoading && <tr><td colSpan={HEAD.length} className="px-2 py-2 text-slate-400">Đang tải…</td></tr>}
            {!isLoading && !shown.length && <tr><td colSpan={HEAD.length} className="px-2 py-2 text-slate-400">{rows.length ? 'Không có mã nào khớp' : 'Chưa có mã bán thành phẩm — bật cờ "Bán thành phẩm" ở Mã hàng.'}</td></tr>}
            {shown.map(m => (
              <tr key={m.material_id} className={`border-t border-slate-100 align-top ${m.is_active ? '' : 'opacity-50'}`} data-btp={m.material_code}>
                <td className="px-2 py-1.5 font-mono font-semibold whitespace-nowrap">{m.material_code}</td>
                <td className="px-2 py-1.5 min-w-[140px]">{m.short_name ?? ''} <span className="text-slate-400">· {unitCode(m.base_unit)}</span></td>
                <td className="px-2 py-1.5 whitespace-nowrap tabular-nums">{unitCode(m.base_unit) === 'L' ? <span className="text-slate-400">tính lít</span> : m.liters_per_kg != null ? nf(Number(m.liters_per_kg)) : <span className="text-red-600 font-semibold">chưa khai</span>}</td>
                <td className="px-2 py-1.5">
                  <span className="flex flex-wrap items-center gap-1">
                    {m.dich_codes.map(d => <span key={d.id} className={`rounded border px-1.5 py-0.5 font-mono ${d.is_default ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-slate-200 text-slate-600'} ${d.is_active ? '' : 'opacity-50'}`} title={d.short_name ?? ''}>{d.is_default && m.dich_codes.length > 1 ? '★ ' : ''}{d.material_code}</span>)}
                    {!m.dich_codes.length && <span className="text-slate-300">—</span>}
                    {m.dich_required && <span className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white">bắt buộc có mẻ dịch</span>}
                  </span>
                </td>
                <td className="px-2 py-1.5">
                  <span className="flex flex-wrap gap-1">
                    {m.routes.map(r => <StatusBadge key={r.route_id} tone={r.is_default ? 'sky' : 'slate'}>{r.is_default ? '★ ' : ''}{routeName(r.route_id)}</StatusBadge>)}
                    {!m.routes.length && <StatusBadge tone="red">Chưa khai quy trình</StatusBadge>}
                    {m.dich_codes.length > 0 && m.routes.length > 0 && !m.routes.some(r => routes.find(x => x.id === r.route_id)?.has_dich) && <span className="text-[11px] text-amber-700">chưa có quy trình nào vẽ nhánh Dịch</span>}
                  </span>
                </td>
                <td className="px-2 py-1 text-right">
                  {(canConfigure || canDich) && <button type="button" onClick={() => setEditId(m.material_id)} aria-label={`Sửa quy trình của ${m.material_code}`}
                    className="touch-target inline-flex items-center justify-center rounded border border-amber-200 bg-amber-50 p-1.5 text-amber-800 hover:bg-amber-100"><Pencil className="h-3.5 w-3.5" /></button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <TipNote label={canConfigure || canDich ? 'Bấm bút cuối dòng để khai' : 'Khai ở đây'} tip='Khai mã dịch, quy đổi "1 KG = ? L", ô "bắt buộc có mẻ dịch" (quyền "Khai mã dịch") và quy trình bồn (quyền Cài đặt MES). Mã chưa khai quy trình vẫn mở mẻ được (một chặng rồi rót).' />
      <BtpRouteForm row={rows.find(m => m.material_id === editId) ?? null} routes={routes} canConfigure={canConfigure} canDich={canDich} onClose={() => setEditId('')} />
    </div>
  )
}
