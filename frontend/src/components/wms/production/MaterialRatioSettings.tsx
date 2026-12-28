// CÀI ĐẶT MES → tab "Cặp tỷ lệ" (28/12 — user: "mã BTP sữa nền nhập 1000 thì mã sữa bột gầy ra 900 luôn, config trong MES cài đặt theo kiểu
// cặp tỷ lệ, chỉnh tự do theo phiếu"). Mỗi dòng một cặp: mã gốc + số ⇒ mã đích + số. Form lập mẻ "QA nhập số" tự tính theo đây.
//   • Màn hiện TỶ LỆ ("1 KG → 0,9 KG"), số đã khai chỉ là dòng phụ. Khai 1 → 0,9 hay chép thẳng công thức 1.000 → 900 đều như nhau.
//   • Chung cho mọi mã bán thành phẩm, hoặc riêng một mã; riêng thắng THEO MÃ ĐÍCH. Nhiều dòng cùng mã đích thì cộng lại. Tính một chiều.
//   • Khai theo KHO chế biến. Tab chỉ hiện với người xem được công thức; thêm / sửa / xóa cần quyền Khai định mức. Luật tính: utils/mesRatio.
import { useEffect, useState } from 'react'
import type { AxiosError } from 'axios'
import { ArrowRight, Pencil, Plus, X } from 'lucide-react'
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
import { useMaterialRatios, useSaveRatio, useDeleteRatio, useSemiFinishedSearch, SEMI_FINISHED_PLACEHOLDER, NO_RATIOS, type NormMode, type RatioMat, type RatioRow } from '@/api/productionHooks'
import { unitCode } from '@/utils/unitCode'
import { codeNameLabel } from '@/utils/codeNameLabel'
import { formatTimestampDate } from '@/utils/formatters'
import { parseVnNumber, vnNumberInput } from '@/utils/vnNumber'
import { applyRatios, ratioNum, ratioText } from '@/utils/mesRatio'
import { baseAllowsDecimal } from '@/utils/qtyUnits'

const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Không lưu được — thử lại'
const IN = 'h-11 sm:h-9 text-xs'
const labelOf = (m: RatioMat | null) => (m ? codeNameLabel(m.material_code, m.short_name) : undefined)
const RULE_TIP = <>Lập mẻ ở kho <b>QA nhập số</b>: gõ số mã gốc bao nhiêu thì mã đích nhân theo tỷ lệ bấy nhiêu. Sửa ô mã đích thì mã gốc đứng yên.<br />
  <b>Khai kiểu nào cũng được</b>: 1 → 0,9 hay chép thẳng công thức 1.000 → 900 là cùng một tỷ lệ.<br />
  <b>Nhiều dòng cùng mã đích</b>: app cộng các phần lại.<br />
  <b>Riêng một mã</b>: mã bán thành phẩm có dòng riêng cho mã đích nào thì mã đích đó chỉ tính theo dòng riêng, bỏ dòng chung.<br />
  Phiếu không có mã đích thì app không tự thêm. Mẻ của chính mã gốc thì lấy lượng mẻ. Sửa cặp chỉ áp cho mẻ lập sau.</>

const COLS: RtColDef[] = [
  { id: 'scope', label: 'Áp cho', w: 140 }, { id: 'src', label: 'Mã gốc', w: 235 }, { id: 'arrow', label: '', w: 32 }, { id: 'tgt', label: 'Mã đích', w: 235 },
  { id: 'ratio', label: 'Tỷ lệ', w: 165, align: 'right' }, { id: 'by', label: 'Người sửa', w: 108 },
]
const TD = 'px-2 py-1 text-[11px] whitespace-nowrap align-middle'

function MatCell({ m }: { m: RatioMat | null }) {
  return <TableCell className={`${TD} truncate`} title={labelOf(m)}><span className="font-mono font-semibold">{m?.material_code ?? '—'}</span> <span className="text-slate-600">{m?.short_name ?? ''}</span></TableCell>
}

/** Mã đang chọn trên form. `whole` = mã có quy cách thùng, số phải nguyên (cùng luật `target_whole` máy chủ trả về). */
type PickMat = RatioMat & { whole?: boolean }

/** Ô chọn mã hàng tìm trên máy chủ + ô số lượng cạnh nó — hai vế của cặp cùng một khuôn. */
function Side({ label, mat, onMat, qty, onQty, exclude, badQty }: {
  label: string; mat: PickMat | null; onMat: (m: PickMat | null) => void; qty: string; onQty: (v: string) => void; exclude: string[]; badQty: boolean
}) {
  const [term, setTerm] = useState('')
  const { data: found = [], isFetching } = useMaterials({ search: useDebouncedValue(term, 250) || undefined, limit: 50 })
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-2 sm:grid-cols-[minmax(0,1fr)_9rem]">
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
    </div>
  )
}

function RatioForm({ open, row, warehouseId, onClose }: { open: boolean; row: RatioRow | null; warehouseId: string; onClose: () => void }) {
  const [own, setOwn] = useState(false)
  const [btp, setBtp] = useState<RatioMat | null>(null)
  const [src, setSrc] = useState<PickMat | null>(null); const [sq, setSq] = useState('')
  const [tgt, setTgt] = useState<PickMat | null>(null); const [tq, setTq] = useState('')
  const [term, setTerm] = useState('')
  const [err, setErr] = useState('')
  const save = useSaveRatio()
  const { found, isFetching } = useSemiFinishedSearch(useDebouncedValue(term, 250), open && own)
  useEffect(() => {
    if (!open) return
    setOwn(!!row?.btp_id); setBtp(row?.btp ?? null); setSrc(row?.source ?? null); setTgt(row?.target ? { ...row.target, whole: row.target_whole } : null)
    setSq(row ? vnNumberInput(row.source_qty) : '1'); setTq(vnNumberInput(row?.target_qty)); setErr(''); setTerm('')
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const num = (s: string) => { const n = s.trim() ? parseVnNumber(s) : null; return n != null && n > 0 && n <= 10_000_000 ? n : null }
  const s = num(sq), t = num(tq)
  const ready = !!src && !!tgt && s != null && t != null && (!own || !!btp)
  /** Phiếu gõ `n` mã gốc thì ra bao nhiêu — tính bằng CHÍNH hàm của form lập mẻ, không nhân chia riêng ở đây. */
  const tryQty = (n: number) => (!src || !tgt || s == null || t == null ? 0 : applyRatios([{ material_id: src.id, qty: String(n) }, { material_id: tgt.id, qty: '' }],
    [{ btp_id: null, source_id: src.id, target_id: tgt.id, source_qty: s, target_qty: t, target_whole: tgt.whole }], '', null).calc.get(tgt.id) ?? 0)
  async function submit() {
    if (!src || !tgt || s == null || t == null) return
    setErr('')
    try { await save.mutateAsync({ id: row?.id, warehouse_id: warehouseId, btp_id: own ? btp?.id ?? null : null, source_id: src.id, target_id: tgt.id, source_qty: s, target_qty: t }); onClose() }
    catch (e) { setErr(apiMsg(e)) }
  }
  return (
    <FormSheet open={open} onClose={onClose} size="sm" title={row ? 'Sửa cặp tỷ lệ' : 'Thêm cặp tỷ lệ'}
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
              options={found.filter(m => m.id !== tgt?.id).map(m => ({ value: m.id, label: codeNameLabel(m.material_code, m.short_name ?? m.material_description), sub: unitCode(m.base_unit) }))} /></div>
          </div>
        )}
        <Side label="Mã gốc" mat={src} onMat={setSrc} qty={sq} onQty={setSq} exclude={tgt ? [tgt.id] : []} badQty={!!sq.trim() && s == null} />
        <Side label="Mã đích" mat={tgt} onMat={setTgt} qty={tq} onQty={setTq} exclude={[src?.id, own ? btp?.id : undefined].filter((x): x is string => !!x)} badQty={!!tq.trim() && t == null} />
        {ready && src && tgt && s != null && t != null && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 tabular-nums space-y-0.5" data-testid="ratio-sample">
            <p>Tỷ lệ: <b className="text-slate-900">1 {unitCode(src.base_unit)} {src.material_code} → {ratioText(s, t)} {unitCode(tgt.base_unit)} {tgt.material_code}</b></p>
            {[1000, 2000].map(n => <p key={n}>Phiếu gõ {ratioNum(n)} {unitCode(src.base_unit)} thì ra {ratioNum(tryQty(n))} {unitCode(tgt.base_unit)}</p>)}
          </div>
        )}
        {err && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{err}</div>}
      </div>
    </FormSheet>
  )
}

export function MaterialRatioSettings({ warehouseId, normMode, canEdit }: { warehouseId: string; normMode: NormMode | undefined; canEdit: boolean }) {
  const { data: rows = NO_RATIOS, isLoading, isError, error } = useMaterialRatios(warehouseId || undefined)
  const del = useDeleteRatio()
  const [term, setTerm] = useState('')
  const [form, setForm] = useState<{ open: boolean; row: RatioRow | null }>({ open: false, row: null })
  const [err, setErr] = useState('')
  const [ask, confirmNode] = useConfirmDialog()
  const q = term.trim().toLowerCase()
  const hit = (m: RatioMat | null) => !!m && (m.material_code.toLowerCase().includes(q) || (m.short_name ?? '').toLowerCase().includes(q))
  const shown = rows.filter(r => !q || hit(r.source) || hit(r.target) || hit(r.btp))
  const cols = canEdit ? [...COLS, { id: 'act', label: '', w: 72, stickyRight: true }] : COLS
  async function remove(r: RatioRow) {
    const ok = await ask({ title: 'Xóa cặp tỷ lệ?', danger: true, confirmLabel: 'Xóa', body: `${labelOf(r.source)} → ${labelOf(r.target)}. Mẻ đã lập giữ nguyên số; mẻ lập sau phải gõ tay mã đích.` })
    if (ok === null) return
    setErr('')
    try { await del.mutateAsync({ id: r.id, warehouse_id: warehouseId }) } catch (e) { setErr(apiMsg(e)) }
  }
  return (
    <div className="space-y-2 max-w-6xl" data-testid="ratio-settings">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-64"><SearchInput noScan value={term} onChange={setTerm} placeholder="Tìm mã / tên" /></div>
        <span className="inline-flex items-center gap-1 text-[11px] text-slate-500"><InfoTip tip={RULE_TIP} />{rows.length} cặp tỷ lệ</span>
        {canEdit && <Button size="sm" className="ml-auto h-9 sm:h-8 text-xs" disabled={!warehouseId} onClick={() => setForm({ open: true, row: null })}><Plus className="h-3.5 w-3.5 mr-1" />Thêm cặp tỷ lệ</Button>}
      </div>
      {normMode && normMode !== 'QA_QTY' && <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800" data-testid="ratio-mode-warn">Kho này chưa dùng tới cặp tỷ lệ: tab Vận hành → Định mức đang không phải "QA nhập số".</p>}
      {(isError || err) && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{err || apiMsg(error)}</div>}
      <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
        <ResizableTable key={cols.length} storageKey={`production_ratio_v2_cols_${cols.length}`} cols={cols}>
          <TableBody>
            {!shown.length && <TableEmptyRow colSpan={cols.length}>{isLoading ? 'Đang tải…' : rows.length ? 'Không có cặp nào khớp' : 'Chưa khai cặp tỷ lệ nào — QA đang gõ tay từng mã.'}</TableEmptyRow>}
            {shown.map(r => (
              <TableRow key={r.id} data-ratio-row={`${r.btp?.material_code ?? 'ALL'}:${r.source?.material_code}:${r.target?.material_code}`}>
                <TableCell className={`${TD} sticky left-0 z-10 bg-white truncate`} title={labelOf(r.btp)}>
                  {r.btp ? <StatusBadge tone="sky">Riêng {r.btp.material_code}</StatusBadge> : <StatusBadge tone="slate">Mọi mã BTP</StatusBadge>}
                </TableCell>
                <MatCell m={r.source} />
                <TableCell className={`${TD} text-center text-slate-400`}><ArrowRight className="inline h-3.5 w-3.5" /></TableCell>
                <MatCell m={r.target} />
                <TableCell className={`${TD} text-right tabular-nums`} data-testid="ratio-value">
                  <span className="block text-slate-500">1 {unitCode(r.source?.base_unit)} → <b className="text-slate-900">{ratioText(r.source_qty, r.target_qty)} {unitCode(r.target?.base_unit)}</b></span>
                  {r.source_qty !== 1 && <span className="block text-[9px] text-slate-400">khai {ratioNum(r.source_qty)} → {ratioNum(r.target_qty)}</span>}
                </TableCell>
                <TableCell className={TD}>
                  <span className="block truncate text-[10px] text-slate-600">{r.updated_by_name ?? '—'}</span>
                  <span className="block text-[9px] text-slate-400">{formatTimestampDate(r.updated_at, true)}</span>
                </TableCell>
                {canEdit && (
                  <TableCell className={`${TD} sticky right-0 z-10 bg-white text-right`}>
                    <span className="inline-flex items-center gap-0.5">
                      <button type="button" onClick={() => setForm({ open: true, row: r })} aria-label={`Sửa cặp ${r.source?.material_code} → ${r.target?.material_code}`} title="Sửa"
                        className="touch-target inline-flex items-center justify-center rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-blue-600"><Pencil className="h-3.5 w-3.5" /></button>
                      <button type="button" disabled={del.isPending} onClick={() => void remove(r)} aria-label={`Xóa cặp ${r.source?.material_code} → ${r.target?.material_code}`} title="Xóa"
                        className="touch-target inline-flex items-center justify-center rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600 disabled:opacity-50"><X className="h-3.5 w-3.5" /></button>
                    </span>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </ResizableTable>
      </div>
      <RatioForm open={form.open} row={form.row} warehouseId={warehouseId} onClose={() => setForm(f => ({ ...f, open: false }))} />
      {confirmNode}
    </div>
  )
}
