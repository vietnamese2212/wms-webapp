// CÀI ĐẶT MES → tab "Cặp tỷ lệ" (28/12 — user: "mã BTP sữa nền nhập 1000 thì mã sữa bột gầy ra 900 luôn, config trong MES cài đặt theo kiểu
// cặp tỷ lệ, chỉnh tự do theo phiếu" · "tỷ lệ có thể từ 1 ra 1 hoặc nhiều mã"). Một NHÓM = một mã gốc + số ⇒ một hay nhiều mã đích + số.
// Form lập mẻ "QA nhập số" gợi ý số theo đây, QA bấm thì mới dùng.
//   • Màn hiện TỶ LỆ ("1 KG → 0,9 KG"), số đã khai chỉ là dòng phụ. Khai 1 → 0,9 hay chép thẳng công thức 1.000 → 900 đều như nhau.
//   • Hai tầng CHUNG → KHO như tab Vận hành: `warehouseId` trống = bản chung mọi kho; có = kho đó, thấy cả dòng chung đang theo và phần khai riêng.
//     Mỗi tầng lại có "mọi mã bán thành phẩm" hoặc "riêng một mã". Thắng THEO TỪNG MÃ ĐÍCH, luật tính ở utils/mesRatio.
//   • Tab chỉ hiện với người xem được công thức; thêm / sửa / xóa cần quyền Khai định mức (bản chung: thêm phạm vi Toàn quốc hoặc đủ kho chế biến).
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { AxiosError } from 'axios'
import { ArrowRight, GitBranch, Pencil, Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { ResizableTable, type RtColDef } from '@/components/shared/ResizableTable'
import { TableEmptyRow } from '@/components/shared/TableEmptyRow'
import { FormSheet } from '@/components/shared/FormSheet'
import { InfoTip } from '@/components/shared/InfoTip'
import { SearchInput } from '@/components/shared/SearchInput'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { useConfirmDialog } from '@/components/shared/ConfirmDialog'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useMaterials } from '@/api/hooks'
import { useMaterialRatios, useSaveRatio, useDeleteRatio, useSemiFinishedSearch, SEMI_FINISHED_PLACEHOLDER, NO_RATIOS, type RatioMat, type RatioRow } from '@/api/productionHooks'
import { unitCode } from '@/utils/unitCode'
import { codeNameLabel } from '@/utils/codeNameLabel'
import { formatTimestampDate } from '@/utils/formatters'
import { parseVnNumber, vnNumberInput } from '@/utils/vnNumber'
import { applyRatios, overriddenAtWarehouse, ratioGroups, ratioNum, ratioText } from '@/utils/mesRatio'
import { baseAllowsDecimal } from '@/utils/qtyUnits'

const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Không lưu được — thử lại'
const IN = 'h-11 sm:h-9 text-xs'
const labelOf = (m: RatioMat | null) => (m ? codeNameLabel(m.material_code, m.short_name) : undefined)
const RULE_TIP = <>Lập mẻ ở kho <b>QA nhập số</b>: gõ số mã gốc bao nhiêu thì các mã đích nhân theo tỷ lệ bấy nhiêu. Sửa ô mã đích thì mã gốc đứng yên.<br />
  <b>Khai kiểu nào cũng được</b>: 1 → 0,9 hay chép thẳng công thức 1.000 → 900 là cùng một tỷ lệ. Một mã gốc ra được nhiều mã đích.<br />
  <b>Nhiều mã gốc cùng ra một mã đích</b>: app cộng các phần lại.<br />
  <b>Khai riêng</b> thắng theo từng mã đích: riêng kho trước, rồi riêng mã bán thành phẩm, rồi mới tới dòng chung.<br />
  Phiếu không có mã đích thì app không tự thêm. Mẻ của chính mã gốc thì lấy lượng mẻ. Sửa cặp chỉ áp cho mẻ lập sau.</>
const MAX_TARGETS = 30

const COLS: RtColDef[] = [
  { id: 'scope', label: 'Áp cho', w: 120 }, { id: 'src', label: 'Mã gốc', w: 200 }, { id: 'arrow', label: '', w: 30 }, { id: 'tgt', label: 'Mã đích', w: 200 },
  { id: 'ratio', label: 'Tỷ lệ', w: 145, align: 'right' }, { id: 'by', label: 'Người sửa', w: 112 },
]
/** bản của kho: thêm cột nói dòng này của kho hay theo chung (cùng chữ với Dòng xe) */
const CFG_COL: RtColDef = { id: 'cfg', label: 'Cấu hình', w: 96 }
const TD = 'px-2 py-1 text-[11px] whitespace-nowrap align-middle'

function MatCell({ m, off }: { m: RatioMat | null; /** dòng chung đã bị bản riêng của kho thay */ off?: boolean }) {
  return <TableCell className={`${TD} truncate ${off ? 'opacity-50' : ''}`} title={labelOf(m)}><span className="font-mono font-semibold">{m?.material_code ?? '—'}</span> <span className="text-slate-600">{m?.short_name ?? ''}</span></TableCell>
}

/** Mã đang chọn trên form. `whole` = mã có quy cách thùng, số phải nguyên (cùng luật `target_whole` máy chủ trả về). */
type PickMat = RatioMat & { whole?: boolean }

/** Ô chọn mã hàng tìm trên máy chủ + ô số lượng cạnh nó — hai vế của cặp cùng một khuôn. */
function Side({ label, mat, onMat, qty, onQty, exclude, badQty, onRemove }: {
  label: string; mat: PickMat | null; onMat: (m: PickMat | null) => void; qty: string; onQty: (v: string) => void; exclude: string[]; badQty: boolean; onRemove?: () => void
}) {
  const [term, setTerm] = useState('')
  const { data: found = [], isFetching } = useMaterials({ search: useDebouncedValue(term, 250) || undefined, limit: 50 })
  return (
    <div className={`grid gap-2 ${onRemove ? 'grid-cols-[minmax(0,1fr)_6rem_2rem] sm:grid-cols-[minmax(0,1fr)_7.5rem_2rem]' : 'grid-cols-[minmax(0,1fr)_7rem] sm:grid-cols-[minmax(0,1fr)_9rem]'}`}>
      <div className="min-w-0">
        <Label className="text-xs">{label} <span className="text-red-500">*</span></Label>
        <div className="mt-0.5"><SingleSelect value={mat?.id ?? ''} serverSearch onSearchChange={setTerm} loading={isFetching} selectedLabel={labelOf(mat)} triggerClassName={IN}
          placeholder="Tìm mã hoặc tên" onChange={id => { const m = found.find(x => x.id === id); if (m) onMat({ id: m.id, material_code: m.material_code, short_name: m.short_name ?? m.material_description ?? null, base_unit: m.base_unit ?? null, whole: !baseAllowsDecimal(m) }) }}
          options={found.filter(m => !exclude.includes(m.id)).map(m => ({ value: m.id, label: codeNameLabel(m.material_code, m.short_name ?? m.material_description), sub: unitCode(m.base_unit) }))} /></div>
      </div>
      <div>
        <Label className="text-xs">Số lượng{mat ? ` (${unitCode(mat.base_unit)})` : ''} <span className="text-red-500">*</span></Label>
        <Input value={qty} onChange={e => onQty(e.target.value)} inputMode="decimal" aria-label={`Số lượng ${label.toLowerCase()}`} placeholder="0"
          className={`${IN} mt-0.5 text-right tabular-nums ${badQty ? 'border-red-400' : ''}`} />
      </div>
      {onRemove && <button type="button" onClick={onRemove} aria-label={`Bỏ ${label.toLowerCase()}`} title="Bỏ mã đích này"
        className="self-end mb-0.5 inline-flex h-10 w-8 sm:h-8 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-red-600"><X className="h-4 w-4" /></button>}
    </div>
  )
}

/** Nhóm đang mở trên form. `ids` trống = khai mới (kể cả khi điền sẵn từ dòng chung để khai riêng cho kho). */
interface FormState { open: boolean; rows: RatioRow[]; ids: string[] }
interface Target { key: number; mat: PickMat | null; qty: string }

function RatioForm({ form, warehouseId, warehouseName, onClose }: { form: FormState; warehouseId: string; warehouseName?: string; onClose: () => void }) {
  const { open } = form
  const [own, setOwn] = useState(false)
  const [btp, setBtp] = useState<RatioMat | null>(null)
  const [src, setSrc] = useState<PickMat | null>(null); const [sq, setSq] = useState('')
  const [tgts, setTgts] = useState<Target[]>([])
  const nextKey = useRef(0)
  const blank = (mat: PickMat | null = null, qty = ''): Target => ({ key: nextKey.current++, mat, qty })
  const [term, setTerm] = useState('')
  const [err, setErr] = useState('')
  const save = useSaveRatio()
  const { found, isFetching } = useSemiFinishedSearch(useDebouncedValue(term, 250), open && own)
  useEffect(() => {
    if (!open) return
    const first = form.rows[0]
    setOwn(!!first?.btp_id); setBtp(first?.btp ?? null); setSrc(first?.source ?? null); setSq(first ? vnNumberInput(first.source_qty) : '1')
    setTgts(first ? form.rows.map(r => blank(r.target ? { ...r.target, whole: r.target_whole } : null, vnNumberInput(r.target_qty))) : [blank()])
    setErr(''); setTerm('')
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const num = (s: string) => { const n = s.trim() ? parseVnNumber(s) : null; return n != null && n > 0 && n <= 10_000_000 ? n : null }
  const s = num(sq)
  const done = tgts.map(t => ({ mat: t.mat, n: num(t.qty) })).filter((t): t is { mat: PickMat; n: number } => !!t.mat && t.n != null)
  const ready = !!src && s != null && tgts.length > 0 && done.length === tgts.length && (!own || !!btp)
  const patch = (key: number, p: Partial<Target>) => setTgts(l => l.map(t => (t.key === key ? { ...t, ...p } : t)))
  /** Phiếu gõ `n` mã gốc thì mã đích ra bao nhiêu — tính bằng CHÍNH hàm của form lập mẻ, không nhân chia riêng ở đây. */
  const tryQty = (n: number, t: { mat: PickMat; n: number }) => (!src || s == null ? 0 : applyRatios([{ material_id: src.id, qty: String(n) }, { material_id: t.mat.id, qty: '' }],
    [{ btp_id: null, source_id: src.id, target_id: t.mat.id, source_qty: s, target_qty: t.n, target_whole: t.mat.whole }], '', null).calc.get(t.mat.id) ?? 0)
  async function submit() {
    if (!ready || !src || s == null) return
    setErr('')
    try {
      await save.mutateAsync({ ids: form.ids, warehouse_id: warehouseId || null, btp_id: own ? btp?.id ?? null : null, source_id: src.id, source_qty: s, targets: done.map(t => ({ target_id: t.mat.id, target_qty: t.n })) })
      onClose()
    } catch (e) { setErr(apiMsg(e)) }
  }
  return (
    <FormSheet open={open} onClose={onClose} size="sm" title={form.ids.length ? 'Sửa cặp tỷ lệ' : form.rows.length ? 'Khai riêng cho kho' : 'Thêm cặp tỷ lệ'}
      description={warehouseId ? `Riêng: ${warehouseName ?? ''}` : 'Dùng chung mọi kho'}
      footer={<>
        <Button variant="outline" size="sm" className="h-11 sm:h-9" onClick={onClose}>Hủy</Button>
        <Button size="sm" className="h-11 sm:h-9" disabled={!ready || save.isPending} onClick={() => void submit()}>{save.isPending ? 'Đang lưu…' : 'Lưu'}</Button>
      </>}>
      <div className="space-y-3" data-testid="ratio-form">
        <div>
          <Label className="text-xs">Áp cho</Label>
          <div className="mt-0.5 flex rounded-lg border overflow-hidden text-xs font-medium" role="radiogroup" aria-label="Áp cho">
            {([[false, 'Mọi mã bán thành phẩm'], [true, 'Riêng một mã']] as const).map(([v, label], i) => (
              <button key={label} type="button" role="radio" aria-checked={own === v} onClick={() => setOwn(v)}
                className={`h-11 sm:h-9 flex-1 px-2 whitespace-nowrap ${i > 0 ? 'border-l ' : ''}${own === v ? 'bg-primary text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{label}</button>
            ))}
          </div>
        </div>
        {own && (
          <div data-testid="ratio-btp">
            <Label className="text-xs">Mã bán thành phẩm <span className="text-red-500">*</span></Label>
            <div className="mt-0.5"><SingleSelect value={btp?.id ?? ''} serverSearch onSearchChange={setTerm} loading={isFetching} selectedLabel={labelOf(btp)} triggerClassName={IN} placeholder={SEMI_FINISHED_PLACEHOLDER}
              onChange={id => { const m = found.find(x => x.id === id); if (m) setBtp({ id: m.id, material_code: m.material_code, short_name: m.short_name ?? null, base_unit: m.base_unit ?? null }) }}
              options={found.filter(m => !tgts.some(t => t.mat?.id === m.id)).map(m => ({ value: m.id, label: codeNameLabel(m.material_code, m.short_name ?? m.material_description), sub: unitCode(m.base_unit) }))} /></div>
          </div>
        )}
        <Side label="Mã gốc" mat={src} onMat={setSrc} qty={sq} onQty={setSq} exclude={tgts.flatMap(t => (t.mat ? [t.mat.id] : []))} badQty={!!sq.trim() && s == null} />
        <div className="space-y-2 border-l-2 border-sky-200 pl-2.5" data-testid="ratio-targets">
          {tgts.map((t, i) => (
            <Side key={t.key} label={tgts.length > 1 ? `Mã đích ${i + 1}` : 'Mã đích'} mat={t.mat} onMat={mat => patch(t.key, { mat })} qty={t.qty} onQty={qty => patch(t.key, { qty })}
              exclude={[src?.id, own ? btp?.id : undefined, ...tgts.filter(x => x.key !== t.key).map(x => x.mat?.id)].filter((x): x is string => !!x)} badQty={!!t.qty.trim() && num(t.qty) == null}
              onRemove={tgts.length > 1 ? () => setTgts(l => l.filter(x => x.key !== t.key)) : undefined} />
          ))}
          <Button type="button" variant="outline" size="sm" className="h-11 sm:h-8 text-xs" disabled={tgts.length >= MAX_TARGETS} onClick={() => setTgts(l => [...l, blank()])}><Plus className="h-3.5 w-3.5 mr-1" />Thêm mã đích</Button>
        </div>
        {src && s != null && done.length > 0 && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 tabular-nums" data-testid="ratio-sample">
            <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] gap-x-2.5 sm:gap-x-4 gap-y-1">
              <span className="whitespace-nowrap">Gõ <span className="font-mono">{src.material_code}</span></span>{[1, 1000, 2000].map(n => <span key={n} className="text-right">{ratioNum(n)} {unitCode(src.base_unit)}</span>)}
              {done.map(t => <Fragment key={t.mat.id}>
                <span className="whitespace-nowrap border-t border-slate-200 pt-1" title={labelOf(t.mat)}>ra <span className="font-mono">{t.mat.material_code}</span></span>
                <b className="border-t border-slate-200 pt-1 text-right text-slate-900">{ratioText(s, t.n)} {unitCode(t.mat.base_unit)}</b>
                {[1000, 2000].map(n => <span key={n} className="border-t border-slate-200 pt-1 text-right">{ratioNum(tryQty(n, t))} {unitCode(t.mat.base_unit)}</span>)}
              </Fragment>)}
            </div>
          </div>
        )}
        {err && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{err}</div>}
      </div>
    </FormSheet>
  )
}

export function MaterialRatioSettings({ warehouseId, warehouseName, used, canEdit }: { /** '' = bản chung mọi kho */ warehouseId: string; warehouseName?: string
  /** có nơi đang chạy "QA nhập số" (kho này, hoặc ít nhất một kho khi xem bản chung) */ used: boolean; canEdit: boolean }) {
  const { data: rows = NO_RATIOS, isLoading, isError, error } = useMaterialRatios(warehouseId)
  const del = useDeleteRatio()
  const [term, setTerm] = useState('')
  const [form, setForm] = useState<FormState>({ open: false, rows: [], ids: [] })
  const [err, setErr] = useState('')
  const [ask, confirmNode] = useConfirmDialog()
  const q = term.trim().toLowerCase()
  const hit = (m: RatioMat | null) => !!m && (m.material_code.toLowerCase().includes(q) || (m.short_name ?? '').toLowerCase().includes(q))
  const groups = useMemo(() => ratioGroups(rows).sort((a, b) => Number(!!b[0].warehouse_id) - Number(!!a[0].warehouse_id)), [rows])   // phần kho khai riêng đứng trước
  const shown = groups.filter(g => !q || hit(g[0].source) || hit(g[0].btp) || g.some(r => hit(r.target)))
  const cols = useMemo(() => [...COLS.slice(0, 5), ...(warehouseId ? [CFG_COL] : []), COLS[5], ...(canEdit ? [{ id: 'act', label: '', w: 72, stickyRight: true }] : [])], [warehouseId, canEdit])
  // kho đã khai riêng mã gốc này rồi ⇒ thêm mã đích ở dòng của kho, không khai lần hai
  const ownGroup = (g: RatioRow[]) => groups.some(o => !!o[0].warehouse_id && o[0].btp_id === g[0].btp_id && o[0].source_id === g[0].source_id)
  async function remove(g: RatioRow[]) {
    const ok = await ask({ title: 'Xóa cặp tỷ lệ?', danger: true, confirmLabel: 'Xóa',
      body: `${labelOf(g[0].source)} → ${g.map(r => r.target?.material_code ?? '—').join(', ')}. Mẻ đã lập giữ nguyên số; mẻ lập sau ${warehouseId ? 'theo dòng chung nếu có, không thì gõ tay' : 'phải gõ tay mã đích'}.` })
    if (ok === null) return
    setErr('')
    try { await del.mutateAsync({ id: g[0].id, warehouse_id: warehouseId || null }) } catch (e) { setErr(apiMsg(e)) }
  }
  return (
    <div className="space-y-2 max-w-6xl" data-testid="ratio-settings">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-64"><SearchInput noScan value={term} onChange={setTerm} placeholder="Tìm mã / tên" /></div>
        <span className="inline-flex items-center gap-1 text-[11px] text-slate-500"><InfoTip tip={RULE_TIP} />{rows.length} cặp tỷ lệ</span>
        {canEdit && <Button size="sm" className="ml-auto h-9 sm:h-8 text-xs" onClick={() => setForm({ open: true, rows: [], ids: [] })}><Plus className="h-3.5 w-3.5 mr-1" />Thêm cặp tỷ lệ</Button>}
      </div>
      {!used && <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800" data-testid="ratio-mode-warn">{warehouseId ? 'Kho này chưa' : 'Chưa kho chế biến nào'} dùng tới cặp tỷ lệ: tab Vận hành → Định mức đang không phải "QA nhập số".</p>}
      {(isError || err) && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{err || apiMsg(error)}</div>}
      <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
        <ResizableTable key={cols.length + (warehouseId ? 'w' : 'c')} storageKey={`production_ratio_v4_cols_${warehouseId ? 'wh' : 'all'}_${canEdit ? 1 : 0}`} cols={cols}>
          <TableBody>
            {!shown.length && <TableEmptyRow colSpan={cols.length}>{isLoading ? 'Đang tải…' : rows.length ? 'Không có cặp nào khớp' : 'Chưa khai cặp tỷ lệ nào — QA đang gõ tay từng mã.'}</TableEmptyRow>}
            {shown.map(g => g.map((r, i) => {
              const first = i === 0, mine = !!r.warehouse_id
              const off = !!warehouseId && overriddenAtWarehouse(r, rows)
              const name = `${r.source?.material_code} → ${g.map(x => x.target?.material_code).join(', ')}`
              return (
              <TableRow key={r.id} className={first ? 'border-t border-t-slate-300 border-b-0' : 'border-t-0 border-b-0'} data-ratio-row={`${r.btp?.material_code ?? 'ALL'}:${r.source?.material_code}:${r.target?.material_code}`}
                data-ratio-level={mine ? 'warehouse' : 'shared'} data-overridden={off || undefined}>
                <TableCell className={`${TD} sticky left-0 z-10 bg-white truncate`} title={labelOf(r.btp)}>
                  {!first ? null : r.btp ? <StatusBadge tone="sky">Riêng {r.btp.material_code}</StatusBadge> : <StatusBadge tone="slate">Mọi mã BTP</StatusBadge>}
                </TableCell>
                {first ? <MatCell m={r.source} /> : <TableCell className={TD} />}
                <TableCell className={`${TD} text-center text-slate-400`}><ArrowRight className="inline h-3.5 w-3.5" /></TableCell>
                <MatCell m={r.target} off={off} />
                <TableCell className={`${TD} text-right tabular-nums ${off ? 'line-through opacity-50' : ''}`} title={off ? `${warehouseName ?? 'Kho này'} khai riêng mã đích này, dòng chung không áp` : undefined} data-testid="ratio-value">
                  <span className="block text-slate-500">1 {unitCode(r.source?.base_unit)} → <b className="text-slate-900">{ratioText(r.source_qty, r.target_qty)} {unitCode(r.target?.base_unit)}</b></span>
                  {r.source_qty !== 1 && <span className="block text-[9px] text-slate-400">khai {ratioNum(r.source_qty)} → {ratioNum(r.target_qty)}</span>}
                </TableCell>
                {!!warehouseId && <TableCell className={TD}>{!first ? null : mine ? <StatusBadge tone="sky">Riêng kho</StatusBadge> : <StatusBadge tone="slate">Dùng chung</StatusBadge>}</TableCell>}
                <TableCell className={TD}>
                  {first && <><span className="block truncate text-[10px] text-slate-600">{r.updated_by_name ?? '—'}</span>
                    <span className="block text-[9px] text-slate-400">{formatTimestampDate(r.updated_at, true)}</span></>}
                </TableCell>
                {canEdit && (
                  <TableCell className={`${TD} sticky right-0 z-10 bg-white text-right`}>
                    {!first ? null : mine || !warehouseId ? (
                      <span className="inline-flex items-center gap-0.5">
                        <button type="button" onClick={() => setForm({ open: true, rows: g, ids: g.map(x => x.id) })} aria-label={`Sửa cặp ${name}`} title="Sửa"
                          className="touch-target inline-flex items-center justify-center rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-blue-600"><Pencil className="h-3.5 w-3.5" /></button>
                        <button type="button" disabled={del.isPending} onClick={() => void remove(g)} aria-label={`Xóa cặp ${name}`} title="Xóa"
                          className="touch-target inline-flex items-center justify-center rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600 disabled:opacity-50"><X className="h-3.5 w-3.5" /></button>
                      </span>
                    ) : ownGroup(g) ? null : (
                      <button type="button" onClick={() => setForm({ open: true, rows: g, ids: [] })} aria-label={`Khai riêng cặp ${name}`} title={`Khai riêng cho ${warehouseName ?? 'kho này'}`}
                        className="touch-target inline-flex items-center justify-center rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-blue-600"><GitBranch className="h-3.5 w-3.5" /></button>
                    )}
                  </TableCell>
                )}
              </TableRow>
            )}))}
          </TableBody>
        </ResizableTable>
      </div>
      <RatioForm form={form} warehouseId={warehouseId} warehouseName={warehouseName} onClose={() => setForm(f => ({ ...f, open: false }))} />
      {confirmNode}
    </div>
  )
}
