// BẢNG "NGUYÊN LIỆU + SỐ LƯỢNG" dùng chung cho CÔNG THỨC của mã bán thành phẩm và PHIẾU (định mức) của một mẻ (MES 14/11 → 17/11).
// Dạng BẢNG theo chuẩn bảng của app (user 17/11: "định mức, công thức làm dạng bảng — đồng bộ UI/UX của app"), giống phiếu chế biến
// giấy: STT · Mã · Nguyên liệu · (Gốc) · Số lượng · ĐVT · (± %) · thao tác — ResizableTable (luật C40) trong khung `overflow-x-auto`
// (điện thoại cuộn ngang, không ẩn cột). Thêm mã bằng ô tìm trên server dưới bảng.
//   • STT nằm chung ô với Mã và ô đó GHIM mép trái (28/12): trước chỉ ghim STT, điện thoại cuộn tới ô Số lượng thì mã trôi khỏi màn, dễ gõ nhầm dòng.
//   • ĐIỆN THOẠI (28/12): tên + ĐVT nằm chung ô với mã để ô Số lượng hiện ngay, không phải cuộn ngang (trước: bấm "Số tỷ lệ" mà không thấy số vừa thay).
//     Phiếu có đổi mã (allowSwap) giữ bộ cột cũ vì ô đổi mã cần chỗ của hai cột.
//   • withTol (công thức): cột "± %" = mức lệch cho phép của dòng (trống = không kiểm).
//   • allowSwap (phiếu của mẻ): cột "Gốc" (định mức gốc theo công thức) + nút ⇄ "Đổi mã" — giữ số lượng, đổi sang mã khác, ghi "thay cho".
//   • codesOnly (27/11 — kho KHÔNG định mức): chỉ danh sách mã — không cột Số lượng / ± % / Gốc.
//   • ratio (28/12 — cặp tỷ lệ): app không tự điền. Ô còn trống hoặc khác số theo tỷ lệ thì có nút "Số tỷ lệ" ngay trên dòng, bấm là dùng số đó. Máy tính: cột
//     "Theo tỷ lệ"; điện thoại: dưới ô số lượng, chỗ đó luôn chừa sẵn nên hiện / mất nút không đẩy ô đang gõ chạy chỗ. Mã phiếu còn thiếu là dòng mờ
//     CUỐI bảng (cùng lý do), số nằm ở cột Số lượng: cột "Theo tỷ lệ" không được bật tắt theo số đang gõ, bảng vẽ lại là ô mất con trỏ.
import { useState } from 'react'
import { X, ArrowLeftRight } from 'lucide-react'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { ResizableTable, type RtColDef } from '@/components/shared/ResizableTable'
import { TableEmptyRow } from '@/components/shared/TableEmptyRow'
import { Input } from '@/components/ui/input'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { useMaterials } from '@/api/hooks'
import { unitCode } from '@/utils/unitCode'
import { parseVnNumber, vnNumberInput } from '@/utils/vnNumber'
import { ratioDiffs, ratioHint } from '@/utils/mesRatio'
import { TakeBtn, AddBtn, MISSING_TEXT, ratioQty, type RatioNote } from './RatioNotes'

export interface MatLine {
  material_id: string; material_code: string; material_name: string | null; base_unit: string | null; qty: string
  /** mức lệch cho phép, % (chỉ ở công thức) — chuỗi trống = không kiểm */
  tol?: string
  /** định mức gốc trên phiếu của mẻ (chỉ để hiện) — null = dòng ngoài công thức */
  standard?: number | null
  /** đổi mã: dòng này thay cho mã nào của phiếu */
  replaces?: string; replacesCode?: string
  /** 28/12 cặp tỷ lệ: ô đang dùng số theo tỷ lệ ⇒ đổi mã gốc là đổi theo; không có cờ thì app không động vào ô (utils/mesRatio) */
  follow?: boolean
}
export const toMatLine = (m: { material_id: string; material_code: string; material_name: string | null; base_unit?: string | null }, qty: number | null | undefined,
  extra: Partial<MatLine> = {}): MatLine =>
  ({ material_id: m.material_id, material_code: m.material_code, material_name: m.material_name, base_unit: m.base_unit ?? null, qty: vnNumberInput(qty ?? null), ...extra })
/** Dòng mới cho mã đích còn thiếu: số theo tỷ lệ in sẵn trên nút Thêm, bấm là đã chọn số đó */
export const noteLine = (n: RatioNote): MatLine => ({ material_id: n.material_id, material_code: n.code, material_name: n.name, base_unit: n.unit, qty: vnNumberInput(n.want), follow: true })
const tolOf = (l: MatLine): number | null => (l.tol?.trim() ? parseVnNumber(l.tol) : null)
/** Lỗi của một dòng (rỗng = hợp lệ). */
export const matLineError = (l: MatLine): string => {
  const n = l.qty.trim() ? parseVnNumber(l.qty) : null
  if (n == null || n <= 0) return 'Nhập số lượng lớn hơn 0'
  if (l.tol?.trim()) { const t = tolOf(l); if (t == null || t < 0 || t > 100) return 'Mức lệch từ 0 tới 100 %' }
  return ''
}
/** Phiếu của mẻ: số lượng + đổi mã */
export const matLinesPayload = (lines: MatLine[]) =>
  lines.map(l => ({ material_id: l.material_id, qty: parseVnNumber(l.qty) as number, ...(l.replaces ? { replaces: l.replaces } : {}) }))
/** Kho mà QA lập mẻ (27/12): danh sách mã gửi lúc lập; kho "QA nhập số" thì kèm lượng từng mã */
export const qaItemsPayload = (lines: MatLine[], withQty: boolean) =>
  lines.map(l => ({ material_id: l.material_id, ...(withQty ? { qty: parseVnNumber(l.qty) as number } : {}) }))
/** Danh sách chỉ mã (công thức / mẻ không định mức) — không số lượng */
export const codeLinesPayload = (lines: MatLine[]) => lines.map(l => ({ material_id: l.material_id, qty: null, tol_pct: null }))
/** Công thức: số lượng + mức lệch */
export const recipeLinesPayload = (lines: MatLine[]) => lines.map(l => ({ material_id: l.material_id, qty: parseVnNumber(l.qty) as number, tol_pct: tolOf(l) }))

const TD = 'px-2 py-1 text-[10px] whitespace-nowrap align-middle'
const INP = 'h-8 sm:h-7 text-[11px] text-right tabular-nums'

export function MatLinesEditor({ lines, onChange, excludeId, disabled, emptyText, withTol, allowSwap, codesOnly, ratio, missing }: {
  lines: MatLine[]; onChange: (l: MatLine[]) => void
  /** mã không được chọn (chính mã bán thành phẩm) */
  excludeId?: string
  disabled?: boolean
  emptyText?: string
  withTol?: boolean
  allowSwap?: boolean
  /** chỉ mã, không số lượng (27/11 — không định mức) */
  codesOnly?: boolean
  /** số theo CẶP TỶ LỆ của từng mã đích đang có trong bảng (28/12, useRatioLines) — trống ⇒ không có cột */
  ratio?: Map<string, number | null>
  /** mã đích của cặp tỷ lệ mà bảng chưa có (useRatioLines) — dòng mờ cuối bảng kèm nút Thêm */
  missing?: RatioNote[]
}) {
  const [term, setTerm] = useState('')
  const [swapIdx, setSwapIdx] = useState<number | null>(null)
  const { data: found = [], isFetching } = useMaterials({ search: term || undefined, limit: 50 }, !disabled)
  const have = new Set(lines.map(l => l.material_id))
  const opts = found.filter(m => !have.has(m.id) && m.id !== excludeId)
    .map(m => ({ value: m.id, label: m.material_code, sub: `${m.short_name ?? m.material_description ?? ''} · ${unitCode(m.base_unit)}` }))
  const pick = (id: string) => {
    const m = found.find(x => x.id === id)
    return m ? { material_id: m.id, material_code: m.material_code, material_name: m.short_name ?? m.material_description ?? null, base_unit: m.base_unit ?? null } : null
  }
  function add(id: string) {
    const m = pick(id)
    if (m) onChange([...lines, { ...m, qty: '', ...(withTol ? { tol: '' } : {}), ...(allowSwap ? { standard: null } : {}) }])
  }
  function swap(i: number, id: string) {
    const m = pick(id)
    if (!m) return
    // đổi lần hai vẫn ghi "thay cho" mã GỐC của phiếu, không phải mã vừa đổi
    onChange(lines.map((x, j) => (j === i ? { ...x, ...m, standard: null, replaces: x.replaces ?? x.material_id, replacesCode: x.replacesCode ?? x.material_code } : x)))
    setSwapIdx(null)
  }
  const set = (i: number, patch: Partial<MatLine>) => onChange(lines.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  /** dùng số theo tỷ lệ cho các mã này */
  const take = (ids: string[]) => onChange(lines.map(l => { const h = ids.includes(l.material_id) ? ratioHint(l, ratio?.get(l.material_id)) : null; return h == null ? l : { ...l, qty: vnNumberInput(h) } }))
  const errs = codesOnly ? [] : lines.map((l, i) => ({ i, e: l.qty.trim() || l.tol?.trim() ? matLineError(l) : '' })).filter(x => x.e)
  // bộ cột theo chế độ (công thức: ± % · phiếu của mẻ: Gốc) — mỗi bộ một khóa lưu độ rộng
  const withRatio = !codesOnly && !!ratio?.size
  // một nút cho nhiều mã: còn ô trống thì chỉ điền ô trống (không đè số QA tự gõ), hết ô trống mới tới các mã đang lệch
  const diffs = withRatio && ratio && !disabled ? ratioDiffs(lines, ratio) : [], blanks = diffs.filter(d => !d.line.qty.trim())
  const bulk = (blanks.length ? blanks : diffs).map(d => d.line.material_id)
  const ghosts = codesOnly ? [] : missing ?? []
  const phone = !codesOnly && !allowSwap && typeof window !== 'undefined' && window.matchMedia('(max-width: 639px)').matches
  const cols: RtColDef[] = [
    ...(phone ? [{ id: 'mat', label: 'Nguyên liệu', w: 160 }] : [{ id: 'code', label: 'STT · Mã', w: 112 }, { id: 'name', label: 'Nguyên liệu', w: withRatio ? 150 : 220 }]),
    ...(allowSwap && !codesOnly ? [{ id: 'std', label: 'Gốc', w: 84, align: 'right' as const }] : []),
    ...(codesOnly ? [] : [{ id: 'qty', label: 'Số lượng', w: phone ? 108 : 112, align: 'right' as const }]),
    ...(withRatio && !phone ? [{ id: 'ratio', label: 'Theo tỷ lệ', w: 136, align: 'right' as const }] : []), ...(phone ? [] : [{ id: 'unit', label: 'ĐVT', w: 64 }]),
    ...(withTol && !codesOnly ? [{ id: 'tol', label: '± %', w: 72, align: 'right' as const }] : []),
    ...(disabled ? [] : [{ id: 'act', label: '', w: allowSwap && !codesOnly ? 76 : 48, stickyRight: true }]),
  ]
  const sig = cols.map(c => c.id).join('-')

  return (
    <div className="space-y-1.5">
      <div className="overflow-x-auto border border-slate-200 rounded-lg">
        <ResizableTable key={sig} storageKey={`production_matlines_cols_${sig}${withRatio && !phone ? '_v2' : ''}`} cols={cols}>
          <TableBody>
            {!lines.length && <TableEmptyRow colSpan={cols.length}>{emptyText ?? 'Chưa có nguyên liệu nào.'}</TableEmptyRow>}
            {lines.map((l, i) => {
              const e = !codesOnly && (l.qty.trim() || l.tol?.trim()) ? matLineError(l) : ''
              const q = l.qty.trim() ? parseVnNumber(l.qty) : null
              const calc = withRatio ? ratio?.get(l.material_id) : null, hint = ratioHint(l, calc), offRatio = hint != null
              const off = l.standard != null && q != null && Math.abs(q - Number(l.standard)) > 0.0005
              return (
                <TableRow key={`${l.material_id}-${i}`}>
                  {swapIdx === i ? (
                    <TableCell colSpan={2} className={TD}>
                      <div className="flex items-center gap-1 min-w-[240px]">
                        <span className="w-4 shrink-0 text-right tabular-nums text-slate-400">{i + 1}</span>
                        <div className="flex-1 min-w-0">
                          <SingleSelect value="" onChange={id => swap(i, id)} serverSearch onSearchChange={setTerm} loading={isFetching} selectedLabel={undefined}
                            triggerClassName="h-8 sm:h-7 text-[11px]" placeholder={`Đổi ${l.material_code} sang mã…`} options={opts} />
                        </div>
                        <button type="button" className="touch-target text-[11px] text-slate-500 hover:underline shrink-0" onClick={() => setSwapIdx(null)}>Thôi</button>
                      </div>
                    </TableCell>
                  ) : (<>
                    <TableCell className={`${TD} sticky left-0 z-10 bg-white`} title={l.material_code} data-testid="mat-code">
                      <span className="mr-1.5 inline-block w-4 text-right tabular-nums text-slate-400">{i + 1}</span><span className="font-mono font-semibold">{l.material_code}</span>
                      {phone && <><span className="ml-1.5 font-mono text-slate-500">{unitCode(l.base_unit)}</span><span className="mt-0.5 line-clamp-2 whitespace-normal pl-[22px] leading-tight text-slate-600">{l.material_name ?? ''}</span></>}
                    </TableCell>
                    {!phone && <TableCell className={`${TD} truncate`} title={l.material_name ?? ''}>
                      {l.material_name ?? ''}
                      {l.replacesCode && <span className="ml-1 text-[10px] text-blue-700">thay cho {l.replacesCode}</span>}
                    </TableCell>}
                  </>)}
                  {allowSwap && !codesOnly && (
                    <TableCell className={`${TD} text-right tabular-nums ${off ? 'text-amber-700 font-semibold' : 'text-slate-500'}`}>
                      {l.standard != null ? ratioQty(Number(l.standard)) : <span className="text-[10px] text-slate-400">ngoài CT</span>}
                    </TableCell>
                  )}
                  {!codesOnly && (
                  <TableCell className={`${TD} text-right`}>
                    <Input value={l.qty} disabled={disabled} inputMode="decimal" placeholder={hint != null ? 'Gõ số' : '0'} aria-label={`Số lượng ${l.material_code}`} title={e || undefined}
                      onChange={ev => set(i, { qty: ev.target.value })}
                      className={`${INP} w-full ${e ? 'border-red-400' : off || offRatio ? 'border-amber-400' : ''}`} />
                    {phone && ratio?.has(l.material_id) && (
                      <div className="mt-1 flex h-6 items-center justify-end tabular-nums" data-ratio={l.material_code}>
                        {calc == null ? <span className="text-slate-300">tỷ lệ —</span> : hint != null && !disabled ? <TakeBtn code={l.material_code} want={hint} onClick={() => take([l.material_id])} withNumber strong={!l.qty.trim()} className="h-6" />
                          : <span className={hint != null ? 'font-semibold text-amber-700' : 'text-slate-500'}>tỷ lệ {ratioQty(calc)}</span>}
                      </div>
                    )}
                  </TableCell>
                  )}
                  {withRatio && !phone && (
                    <TableCell className={`${TD} text-right tabular-nums`} data-ratio={l.material_code}>
                      <span className="inline-flex items-center justify-end gap-1.5">
                        {calc == null ? <span className="text-slate-300">—</span> : <span className={hint != null ? 'font-semibold text-amber-700' : 'text-slate-500'}>{ratioQty(calc)}</span>}
                        {hint != null && !disabled && <TakeBtn code={l.material_code} want={hint} onClick={() => take([l.material_id])} strong={!l.qty.trim()} />}
                      </span>
                    </TableCell>
                  )}
                  {!phone && <TableCell className={`${TD} font-mono text-slate-500`}>{unitCode(l.base_unit)}</TableCell>}
                  {withTol && !codesOnly && (
                    <TableCell className={`${TD} text-right`}>
                      <Input value={l.tol ?? ''} disabled={disabled} inputMode="decimal" placeholder="—" aria-label={`Mức lệch cho phép ${l.material_code} (%)`}
                        onChange={ev => set(i, { tol: ev.target.value })} className={`${INP} w-full`} />
                    </TableCell>
                  )}
                  {!disabled && (
                    <TableCell className={`${TD} sticky right-0 z-10 bg-white text-right`}>
                      <div className="inline-flex items-center gap-0.5">
                        {allowSwap && !codesOnly && swapIdx !== i && (
                          <button type="button" className="touch-target inline-flex items-center justify-center rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-blue-600"
                            title={`Đổi ${l.material_code} sang mã khác (giữ số lượng)`} aria-label={`Đổi mã ${l.material_code}`} onClick={() => setSwapIdx(i)}><ArrowLeftRight className="h-3.5 w-3.5" /></button>
                        )}
                        <button type="button" className="touch-target inline-flex items-center justify-center rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600"
                          title={`Bỏ ${l.material_code}`} aria-label={`Bỏ ${l.material_code}`} onClick={() => { onChange(lines.filter((_, j) => j !== i)); setSwapIdx(null) }}><X className="h-3.5 w-3.5" /></button>
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              )
            })}
            {ghosts.map(n => (
              <TableRow key={`missing-${n.material_id}`} data-ratio-missing={n.code}>
                <TableCell className={`${TD} sticky left-0 z-10 bg-white text-slate-500`} title={n.code}>
                  <span className="mr-1.5 inline-block w-4 text-right text-slate-300">+</span><span className="font-mono font-semibold">{n.code}</span>
                  {phone && <><span className="ml-1.5 font-mono">{unitCode(n.unit)}</span><span className="mt-0.5 line-clamp-2 whitespace-normal pl-[22px] leading-tight">{n.name ?? ''} · {MISSING_TEXT}</span></>}
                </TableCell>
                {!phone && <TableCell className={`${TD} text-slate-500`} title={n.name ?? ''}><div className="truncate">{n.name ?? ''}</div><div className="truncate text-amber-700">{MISSING_TEXT}</div></TableCell>}
                {allowSwap && <TableCell className={TD} />}
                <TableCell className={`${TD} text-right`}>{disabled ? <span className="text-slate-500 tabular-nums">tỷ lệ {ratioQty(n.want)}</span>
                  : <AddBtn code={n.code} want={n.want} withNumber onClick={() => onChange([...lines, noteLine(n)])} />}</TableCell>
                {withRatio && !phone && <TableCell className={`${TD} text-right tabular-nums text-slate-500`}>{ratioQty(n.want)}</TableCell>}
                {!phone && <TableCell className={`${TD} font-mono text-slate-500`}>{unitCode(n.unit)}</TableCell>}
                {withTol && <TableCell className={TD} />}
                {!disabled && <TableCell className={`${TD} sticky right-0 z-10 bg-white`} />}
              </TableRow>
            ))}
          </TableBody>
        </ResizableTable>
      </div>
      {errs.length > 0 && <p className="text-[11px] text-red-600">{errs.map(x => `Dòng ${x.i + 1}: ${x.e}`).join(' · ')}</p>}
      {bulk.length > 1 && <button type="button" onClick={() => take(bulk)} className="touch-target inline-flex items-center text-[11px] font-semibold text-amber-800 underline decoration-dotted underline-offset-2 hover:text-amber-900">{blanks.length ? `Dùng số tỷ lệ cho ${bulk.length} mã còn trống` : `Lấy hết số tỷ lệ cho ${bulk.length} mã đang lệch`}</button>}
      {!disabled && (
        <SingleSelect value="" onChange={add} serverSearch onSearchChange={setTerm} loading={isFetching} selectedLabel={undefined}
          placeholder="+ Thêm nguyên liệu — tìm mã hoặc tên" options={opts} />
      )}
    </div>
  )
}
