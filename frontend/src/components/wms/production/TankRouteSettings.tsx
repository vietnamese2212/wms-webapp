// TRANG BỒN → tab "Quy trình bồn" (29/11; 28/12 chuyển từ Cài đặt MES sang — user: "chuyển quy trình bồn sang module bồn, tạo 1 tab riêng"): danh sách quy trình (sơ đồ có tên) + sơ đồ kéo thả + danh mục LOẠI BỒN.
// 30/11 (user): các nút tạo (Quy trình mới · mẫu) nằm TRÊN; khoang dưới chỉ giữ các quy trình ĐÃ LƯU — thấy khoảng 10 quy trình rồi mới cuộn,
// nhiều hơn thì có ô tìm.
// Lưu sơ đồ: backend kiểm (thiếu Rót · ô lẻ · vòng lặp · bồn ghim sai loại · lệch với mã đang gán) — ô sai tô đỏ ngay trên sơ đồ.
import { useEffect, useMemo, useState } from 'react'
import type { AxiosError } from 'axios'
import { Plus, Save, Trash2, ArrowLeft, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { SettingsGroup } from '@/components/shared/SettingRow'
import { useConfirmDialog } from '@/components/shared/ConfirmDialog'
import { usePageDraft } from '@/hooks/usePageDraft'
import {
  useTankTypes, useCreateTankType, useUpdateTankType, useTankRoutes, useSaveRoute, useDeleteRoute, useProductionTanks,
  type RouteGraph, type RouteRow, type TankType,
} from '@/api/productionHooks'
import { RouteDesigner, routeTemplate, alignGraph, type PinTank } from './RouteDesigner'

type ApiErr = AxiosError<{ error?: { message?: string; details?: { message: string; node_ids: string[] }[] } }>
const apiMsg = (e: unknown) => (e as ApiErr)?.response?.data?.error?.message ?? 'Không lưu được — thử lại'
const EMPTY: RouteGraph = { nodes: [], edges: [] }
const NEW = '__new__'

function TankTypeBox({ canConfigure }: { canConfigure: boolean }) {
  const { data: types = [], isLoading } = useTankTypes()
  const create = useCreateTankType(); const update = useUpdateTankType()
  const [name, setName] = useState(''); const [err, setErr] = useState('')
  const [edit, setEdit] = useState<Record<string, string>>({})
  async function add() {
    if (!name.trim()) return
    setErr('')
    try { await create.mutateAsync({ name: name.trim() }); setName('') } catch (e) { setErr(apiMsg(e)) }
  }
  async function patch(t: TankType, p: { name?: string; is_active?: boolean }) {
    setErr('')
    try { await update.mutateAsync({ code: t.code, ...p }); setEdit(s => { const { [t.code]: _x, ...rest } = s; return rest }) } catch (e) { setErr(apiMsg(e)) }
  }
  return (
    <SettingsGroup title="Loại bồn" tip={<>Mỗi bồn chọn một loại ở tab Bồn (Sửa bồn). Mỗi ô của sơ đồ quy trình là một loại bồn — chặng đó chỉ nhận bồn đúng loại.</>}>
      <div className="py-1.5 space-y-1" data-testid="tank-types">
        {isLoading && <p className="text-[11px] text-slate-400">Đang tải…</p>}
        {types.map(t => {
          const v = edit[t.code]
          return (
            <div key={t.code} className="flex items-center gap-1.5">
              <Input value={v ?? t.name} disabled={!canConfigure} maxLength={60} aria-label={`Tên loại bồn ${t.code}`} className={`h-9 sm:h-7 text-xs flex-1 min-w-0 ${t.is_active ? '' : 'text-slate-400 line-through'}`}
                onChange={e => setEdit(s => ({ ...s, [t.code]: e.target.value }))}
                onBlur={() => { if (v !== undefined && v.trim() && v.trim() !== t.name) void patch(t, { name: v.trim() }); else setEdit(s => { const { [t.code]: _x, ...rest } = s; return rest }) }}
                onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
              <span className="text-[10px] text-slate-400 tabular-nums shrink-0 w-12 text-right">{t.tanks} bồn</span>
              <Switch checked={t.is_active} disabled={!canConfigure || update.isPending} onCheckedChange={on => void patch(t, { is_active: on })} aria-label={`Đang dùng loại ${t.name}`} />
            </div>
          )
        })}
        {canConfigure && (
          <div className="flex items-center gap-1.5 pt-1">
            <Input value={name} onChange={e => setName(e.target.value)} maxLength={60} placeholder="Thêm loại bồn" className="h-9 sm:h-7 text-xs flex-1 min-w-0" aria-label="Tên loại bồn mới"
              onKeyDown={e => { if (e.key === 'Enter') void add() }} />
            <Button type="button" size="sm" variant="outline" className="h-9 sm:h-7 text-xs shrink-0" disabled={!name.trim() || create.isPending} onClick={() => void add()}><Plus className="h-3.5 w-3.5 mr-1" />Thêm</Button>
          </div>
        )}
        {err && <div className="rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] text-red-700">{err}</div>}
      </div>
    </SettingsGroup>
  )
}

export function TankRouteSettings({ canConfigure, onDirty }: { canConfigure: boolean; /** đang vẽ dở hay không — trang hỏi trước khi đổi tab */ onDirty?: (dirty: boolean) => void }) {
  const { data: types = [] } = useTankTypes()
  const { data: routes = [], isLoading, isError, error } = useTankRoutes()
  const { data: allTanks = [] } = useProductionTanks(undefined, false)
  const tanks: PinTank[] = useMemo(() => allTanks.map(t => ({ id: t.id, code: t.code, tank_type: t.tank_type ?? null, warehouse_name: t.warehouse?.name })), [allTanks])
  const save = useSaveRoute(); const del = useDeleteRoute()
  const [ask, dialog] = useConfirmDialog()
  const [selId, setSelId] = useState<string>('')   // '' = chưa chọn · NEW = quy trình mới
  const [name, setName] = useState(''); const [note, setNote] = useState(''); const [active, setActive] = useState(true)
  const [graph, setGraph] = useState<RouteGraph>(EMPTY)
  const [dirty, setDirty] = useState(false)
  usePageDraft(dirty)
  useEffect(() => { onDirty?.(dirty) }, [dirty]) // eslint-disable-line react-hooks/exhaustive-deps
  const [err, setErr] = useState(''); const [bad, setBad] = useState<Set<string>>(new Set())
  const cur = routes.find(r => r.id === selId)
  const [find, setFind] = useState('')
  const fq = find.trim().toLowerCase()
  const shown = routes.filter(r => !fq || r.name.toLowerCase().includes(fq))

  function load(r: RouteRow | null) {
    setName(r?.name ?? ''); setNote(r?.note ?? ''); setActive(r?.is_active ?? true); setGraph(r?.graph ? alignGraph(r.graph) : EMPTY)   // sơ đồ cũ đặt tự do ⇒ đưa về lưới cột Bước
    setDirty(false); setErr(''); setBad(new Set())
  }
  // đang sửa dở thì giữ bản nháp khi realtime làm mới danh sách; chưa sửa gì thì theo bản mới trên server
  useEffect(() => { if (cur && !dirty) load(cur) }, [cur?.updated_at]) // eslint-disable-line react-hooks/exhaustive-deps
  async function pick(id: string, r: RouteRow | null, tpl?: RouteGraph) {
    if (dirty && (await ask({ title: 'Bỏ thay đổi chưa lưu?', body: 'Sơ đồ đang sửa chưa lưu sẽ mất.', confirmLabel: 'Bỏ thay đổi', danger: true })) === null) return
    setSelId(id); load(r)
    if (tpl) { setGraph(tpl); setDirty(true) }
  }
  const edit = (g: RouteGraph) => { setGraph(g); setDirty(true); setBad(new Set()) }
  async function onSave() {
    setErr(''); setBad(new Set())
    try {
      const r = await save.mutateAsync({ id: selId === NEW ? undefined : selId, name: name.trim(), note: note.trim() || null, is_active: active, graph })
      setSelId(r.id); load(r)
    } catch (e) {
      setErr(apiMsg(e))
      setBad(new Set(((e as ApiErr)?.response?.data?.error?.details ?? []).flatMap(d => d.node_ids ?? [])))
    }
  }
  async function onDelete() {
    if (!cur || (await ask({ title: `Xóa quy trình "${cur.name}"?`, body: 'Chỉ xóa được quy trình chưa gán cho mã nào và chưa có mẻ nào dùng.', confirmLabel: 'Xóa', danger: true })) === null) return
    setErr('')
    try { await del.mutateAsync(cur.id); setSelId(''); load(null) } catch (e) { setErr(apiMsg(e)) }
  }
  const editing = selId !== ''

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[280px_minmax(0,1fr)] gap-3 items-start">
      {dialog}
      <div className={`space-y-3 ${editing ? 'hidden lg:block' : ''}`}>
        <SettingsGroup title="Quy trình bồn" tip={<>Mỗi quy trình là một sơ đồ đường đi của dịch qua các loại bồn tới máy rót. Gán cho mã bán thành phẩm ở Cài đặt MES → Quy trình theo mã.</>}>
          {canConfigure && (
            <div className="flex flex-wrap gap-1.5 pt-1.5" data-testid="route-new">
              <Button type="button" size="sm" className="h-9 sm:h-7 text-xs" onClick={() => void pick(NEW, null)}><Plus className="h-3.5 w-3.5 mr-1" />Quy trình mới</Button>
              <Button type="button" size="sm" variant="outline" className="h-9 sm:h-7 text-xs" disabled={!types.length} onClick={() => void pick(NEW, null, routeTemplate('single', types))}>Mẫu một nhánh</Button>
              <Button type="button" size="sm" variant="outline" className="h-9 sm:h-7 text-xs" disabled={!types.length} onClick={() => void pick(NEW, null, routeTemplate('dich', types))}>Mẫu Base + Dịch</Button>
            </div>
          )}
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-100 pt-1.5">
            <span className="text-[11px] font-semibold text-slate-600">Đã lưu ({routes.length})</span>
            {routes.length > 10 && <Input value={find} onChange={e => setFind(e.target.value)} placeholder="Tìm quy trình" aria-label="Tìm quy trình" className="h-8 sm:h-7 w-36 text-xs" />}
          </div>
          <div className="py-1.5 space-y-1 max-h-[452px] overflow-y-auto pr-0.5" data-testid="route-list">
            {isLoading && <p className="text-[11px] text-slate-400">Đang tải…</p>}
            {isError && <p className="text-[11px] text-red-600">{apiMsg(error)}</p>}
            {!isLoading && !routes.length && <p className="text-[11px] text-slate-400">Chưa có quy trình nào{canConfigure && ' — bấm "Quy trình mới" hoặc một mẫu ở trên'}.</p>}
            {!isLoading && routes.length > 0 && !shown.length && <p className="text-[11px] text-slate-400">Không có quy trình nào khớp.</p>}
            {shown.map(r => (
              <button key={r.id} type="button" onClick={() => void pick(r.id, r)} data-route={r.name}
                className={`w-full text-left rounded-md border px-2 py-1.5 touch-target ${selId === r.id ? 'border-sky-400 bg-sky-50' : 'border-slate-200 hover:bg-slate-50'}`}>
                <span className={`block text-xs font-semibold ${r.is_active ? 'text-slate-900' : 'text-slate-400 line-through'}`}>{r.name}</span>
                <span className="flex flex-wrap items-center gap-1 text-[10px] text-slate-500">
                  {r.steps} chặng{r.machines.length ? ` · ${r.machines.join(', ')}` : ''} · {r.materials ?? 0} mã
                  {r.has_dich && <StatusBadge tone="amber">có nhánh Dịch</StatusBadge>}
                </span>
              </button>
            ))}
          </div>
        </SettingsGroup>
        <TankTypeBox canConfigure={canConfigure} />
      </div>

      {editing ? (
        <div className="rounded-md border border-slate-200 bg-white p-2.5 space-y-2.5 min-w-0" data-testid="route-editor">
          <div className="flex flex-wrap items-end gap-2">
            <Button type="button" variant="outline" size="sm" className="h-9 sm:h-8 text-xs lg:hidden" onClick={() => void pick('', null)}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Danh sách</Button>
            <div className="flex-1 min-w-[180px]"><Label className="text-xs">Tên quy trình <span className="text-red-500">*</span></Label>
              <Input value={name} disabled={!canConfigure} maxLength={80} placeholder="vd UHT – Asep · Lên men · Base + Dịch" className="h-9 sm:h-8 text-xs mt-0.5" aria-label="Tên quy trình"
                onChange={e => { setName(e.target.value); setDirty(true) }} /></div>
            {selId !== NEW && (
              <label htmlFor="route-active" className="flex items-center gap-1.5 text-xs h-9 sm:h-8">
                <Switch id="route-active" checked={active} disabled={!canConfigure} onCheckedChange={v => { setActive(v); setDirty(true) }} />Đang dùng
              </label>
            )}
            {canConfigure && <>
              {selId !== NEW && cur && <Button type="button" variant="outline" size="sm" className="h-9 sm:h-8 text-xs" title="Tạo quy trình mới từ sơ đồ này"
                onClick={() => { setSelId(NEW); setName(`${cur.name} (bản sao)`); setDirty(true) }}><Copy className="h-3.5 w-3.5 mr-1" />Nhân bản</Button>}
              {selId !== NEW && <Button type="button" variant="outline" size="sm" className="h-9 sm:h-8 text-xs text-red-600" disabled={del.isPending} onClick={() => void onDelete()}><Trash2 className="h-3.5 w-3.5 mr-1" />Xóa</Button>}
              <Button type="button" size="sm" className="h-9 sm:h-8 text-xs" disabled={!dirty || !name.trim() || save.isPending} onClick={() => void onSave()}><Save className="h-3.5 w-3.5 mr-1" />{save.isPending ? 'Đang lưu…' : 'Lưu'}</Button>
            </>}
          </div>
          {err && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" data-testid="route-error">{err}</div>}
          {cur && (cur.materials ?? 0) > 0 && <p className="text-[11px] text-slate-500">Đang gán cho {cur.materials} mã. Mẻ đang chạy giữ sơ đồ lúc mở mẻ; mẻ mở sau khi lưu theo bản mới.</p>}
          <RouteDesigner graph={graph} onChange={edit} types={types} tanks={tanks} bad={bad} readOnly={!canConfigure} />
          <div><Label className="text-xs">Ghi chú</Label>
            <Input value={note} disabled={!canConfigure} maxLength={500} placeholder="Tùy chọn — vd dùng cho xưởng 2" className="h-9 sm:h-8 text-xs mt-0.5" onChange={e => { setNote(e.target.value); setDirty(true) }} /></div>
        </div>
      ) : (
        <div className="hidden lg:flex items-center justify-center rounded-md border border-dashed border-slate-300 bg-white p-8 text-xs text-slate-400 min-h-[240px]">
          Chọn một quy trình đã lưu bên trái để xem sơ đồ{canConfigure && ', hoặc bấm "Quy trình mới" / một mẫu'}.
        </div>
      )}
    </div>
  )
}
