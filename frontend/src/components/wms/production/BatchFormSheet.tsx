// Form MỞ / SỬA MẺ chế biến. 17/11 (user chốt): CHU KỲ · SỐ MẺ (4 số) · BỒN bắt buộc ngay lúc tạo; mã lô KHÔNG gõ tay — app ghép
// <chữ nhà máy><chu kỳ><số mẻ><mã bồn> (vd B300001BD62). Đổi bồn trước khi nạp ⇒ mã lô đổi theo, tem đã in phải in lại.
// 27/11 — kho chạy KHÔNG ĐỊNH MỨC: QA "Lập mẻ" theo phiếu chế biến giấy — lượng mẻ bắt buộc, danh sách mã không số lượng, không hai bước duyệt.
// 27/12 — kho "QA NHẬP SỐ": như trên nhưng QA gõ SỐ LƯỢNG từng mã (app liệt kê mã theo công thức, để trống số) — đó là số phải cấp.
// 28/12 — CẶP TỶ LỆ (kho "QA nhập số"): ô mã đích để trống, app gợi ý số theo mã gốc QA vừa gõ (Cài đặt MES → Cặp tỷ lệ); bấm gợi ý thì dùng, không thì tự gõ.
// 29/11 — QUY TRÌNH BỒN: mã có quy trình ⇒ bồn chỉ hiện bồn đúng CHẶNG ĐẦU của nhánh; một mẻ khai NHIỀU bồn (lượng chia đều, bồn đầu nuôi mã lô).
// 30/11 (user xem màn rồi chốt lại):
//   • Chọn ngay đầu form: MẺ BTP hay MẺ DỊCH. Mã dịch là mã CON của mã BTP (khai ở Mã hàng); mẻ dịch ĐỨNG RIÊNG (số mẻ + mã lô riêng, thêm
//     "-D"), gắn được vào một mẻ BTP. Mã BTP có mã dịch ⇒ phần "Mở kèm mẻ dịch" nằm ngay dưới ô mã, bật sẵn khi mã YÊU CẦU mẻ dịch.
//   • Bồn tính LÍT: lượng kế hoạch theo đơn vị của mã (KG) × "1 KG = ? L" (lấy sẵn theo mã, sửa được) = lít vào bồn.
//   • Hạn lưu (giờ) nhập ngay lúc mở mẻ (lấy sẵn theo mã), tính từ lúc nạp bồn, chuyển bồn không tính lại.
//   • Ô chọn mã in cả TÊN; form xếp 3 cột cho đỡ cuộn.
import { TipNote } from '@/components/shared/TipNote'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AxiosError } from 'axios'
import { X } from 'lucide-react'
import { FormSheet } from '@/components/shared/FormSheet'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useGlobalScopeStore } from '@/stores/globalScopeStore'
import { useMaterialsByIds, useMachines } from '@/api/hooks'
import { useAuthStore } from '@/stores/authStore'
import { can, type ModulePermissions } from '@/config/permissions'
import { MatLinesEditor, toMatLine, matLineError, qaItemsPayload, type MatLine } from './MatLinesEditor'
import { useRatioLines } from './useRatioLines'
import { defaultExtraForms, hasMainForm } from '@/config/processForms'
import { NoProcessFormNotice } from './NoProcessFormNotice'
import { batchOpenBlockers } from '@/utils/batchOpenBlockers'
import { PERIOD_RE, periodOfDate } from '@/utils/prodPeriod'
import { useProductionTanks, useTankTypes, useProductionWarehouses, useNextBatchCode, useCreateBatch, useUpdateBatch, useProcessForms, useShiftNames, useShiftNow, defaultKitchen, useSemiFinishedSearch, useRecipes, useRecipe, useMaterialRatios, NO_RATIOS, recipeListOnly, qaMade as isQaMade, openBatchAction, useBtpRoutes, useDichParents, tankFitsStarts, type BatchDetail, type BatchPart, type RouteStart } from '@/api/productionHooks'
import { NoSemiFinishedHint } from './NoSemiFinishedHint'
import { unitCode } from '@/utils/unitCode'
import { codeNameLabel } from '@/utils/codeNameLabel'
import { tankOptions, type TankOpt } from '@/utils/tankOptions'
import { parseVnNumber, vnNumberInput } from '@/utils/vnNumber'

const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Lỗi không xác định'
const todayVN = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const nf3 = (n: number) => n.toLocaleString('vi-VN', { maximumFractionDigits: 3 })
const IN = 'h-11 sm:h-9 text-xs mt-0.5'
const numOf = (s: string) => (s.trim() ? parseVnNumber(s) : null)

function F({ label, req, className, children }: { label: string; req?: boolean; className?: string; children: ReactNode }) {
  return <div className={className}><Label className="text-xs">{label}{req && <span className="text-red-500"> *</span>}</Label>{children}</div>
}

/** Ô chọn NHIỀU bồn cho một mẻ: bồn đã chọn thành thẻ (bồn đầu nuôi mã lô), thêm bồn bằng ô xổ; phần chia đều (LÍT) in ngay trên thẻ. */
function TankPicker({ label, ids, onChange, opts, disabled, share, placeholder, testid }: {
  label: string; ids: string[]; onChange: (ids: string[]) => void; opts: TankOpt[]; disabled?: boolean
  /** phần mỗi bồn nhận, tính LÍT (lượng × quy đổi / số bồn) — null khi chưa đủ số để tính */
  share: number | null; placeholder: string; testid: string
}) {
  const rest = opts.filter(o => !ids.includes(o.value))
  return (
    <div data-testid={testid}>
      <Label className="text-xs">{label} <span className="text-red-500">*</span></Label>
      <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
        {ids.map((id, i) => {
          const o = opts.find(x => x.value === id)
          const over = !!o && share != null && share > o.free + 0.0005
          return (
            <span key={id} data-tank={o?.label} className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs ${over ? 'border-red-300 bg-red-50 text-red-800' : 'border-sky-300 bg-sky-50 text-sky-900'}`}>
              <span className="font-mono font-semibold">{o?.label ?? '…'}</span>
              {i === 0 && ids.length > 1 && <span className="rounded bg-sky-600 px-1 text-[10px] font-bold leading-4 text-white" title="Mã lô lấy mã của bồn đầu tiên">mã lô</span>}
              {share != null && <span className="tabular-nums text-[11px]">{nf3(share)} L</span>}
              {!disabled && <button type="button" onClick={() => onChange(ids.filter(x => x !== id))} aria-label={`Bỏ bồn ${o?.label ?? ''}`} className="touch-target -mr-1 inline-flex items-center justify-center rounded p-0.5 hover:bg-white/70"><X className="h-3 w-3" /></button>}
            </span>
          )
        })}
        {!disabled && (ids.length === 0 || rest.length > 0) && (
          <div className="w-full sm:w-64"><SingleSelect value="" onChange={v => { if (v) onChange([...ids, v]) }} searchable={rest.length > 8} triggerClassName="h-9 sm:h-8 text-xs"
            placeholder={placeholder} options={rest} /></div>
        )}
      </div>
    </div>
  )
}

/** "1 KG = ? L" + số lít ra bồn. Mã tính L thì không quy đổi. */
function RatioField({ unit, value, onChange, planned, disabled, testid }: { unit: string; value: string; onChange: (v: string) => void; planned: number | null; disabled?: boolean; testid: string }) {
  if (unit === 'L') return <F label="Vào bồn"><p className={`${IN} flex items-center rounded-md border border-slate-200 bg-slate-50 px-2 text-slate-600`}>{planned != null ? `${nf3(planned)} L` : 'theo lít'}</p></F>
  const r = numOf(value)
  const bad = !!value.trim() && (r == null || r <= 0 || r > 100)
  return (
    <F label="Quy đổi: 1 KG = ? L" req>
      <Input value={value} onChange={e => onChange(e.target.value)} inputMode="decimal" disabled={disabled} aria-label="Quy đổi 1 KG ra lít" data-testid={testid}
        placeholder="vd 0,97" className={`${IN} ${bad || !value.trim() ? 'border-amber-400' : ''}`} />
      <p className="mt-0.5 text-[11px] text-slate-500">{planned != null && r != null && r > 0 && !bad ? <>≈ <b className="tabular-nums text-slate-700">{nf3(planned * r)} L</b> vào bồn</> : !value.trim() ? 'Mã chưa khai — nhập ở đây hoặc ở Mã hàng' : bad ? 'Số lớn hơn 0, tối đa 100' : 'Bồn tính lít'}</p>
    </F>
  )
}

export function BatchFormSheet({ open, onClose, batch, template, dichFor, onSaved }: {
  open: boolean; onClose: () => void
  /** có = sửa mẻ này; không = mở mẻ mới */
  batch?: BatchDetail | null
  /** mở mẻ MỚI điền sẵn theo một mẻ có trước (kho · mã BTP · máy · ca · kế hoạch) — ngày = hôm nay, mã lô gợi ý lại */
  template?: { warehouse_id: string; material_id: string; machine_code: string | null; shift: string | null; cycle?: string | null; tank_id?: string | null; planned_qty: number | null; recipe_id?: string | null } | null
  /** mở MẺ DỊCH từ một mẻ BTP (30/11): kho · ngày · ca · chu kỳ lấy theo mẻ BTP, mẻ dịch gắn vào mẻ đó */
  dichFor?: BatchDetail | null
  onSaved?: (id: string) => void
}) {
  const editing = !!batch
  const perms = useAuthStore(s => s.user)?.module_permissions as ModulePermissions | null ?? null
  const isQa = can(perms, 'production', 'approve_qa')
  const { data: { kitchens: allKitchens } } = useProductionWarehouses()
  // lập mẻ MỚI: kho mà QA lập mẻ chỉ cho QA (approve_qa), kho có định mức cho người có quyền Mở mẻ — cùng luật server
  const kitchens = useMemo(() => (editing ? allKitchens
    : allKitchens.filter(k => can(perms, 'production', openBatchAction(k.mes_norm_mode)))), [allKitchens, editing, perms])
  const [kind, setKind] = useState<BatchPart>('BASE')
  const [wh, setWh] = useState('')
  const [mat, setMat] = useState('')
  const [matTerm, setMatTerm] = useState('')
  const [date, setDate] = useState(todayVN())
  const [machine, setMachine] = useState('')
  const [shift, setShift] = useState('')
  const [cycle, setCycle] = useState('')
  // 1/12 THÁNG SX: chu kỳ · số mẻ · mã lô đếm lại mỗi tháng. Lấy sẵn theo ngày sản xuất; người mở mẻ chọn lại được (rồi thôi đi theo ngày)
  const [period, setPeriod] = useState('')
  const [periodTouched, setPeriodTouched] = useState(false)
  const [planned, setPlanned] = useState('')
  const [batchNo, setBatchNo] = useState('')
  const [noTouched, setNoTouched] = useState(false)
  const [tankIds, setTankIds] = useState<string[]>([])
  const tank = tankIds[0] ?? ''
  const setTank = (id: string) => setTankIds(id ? [id] : [])
  const [routeId, setRouteId] = useState('')
  const [ratio, setRatio] = useState(''); const [ratioFor, setRatioFor] = useState('')
  const [hold, setHold] = useState('')
  // mẻ dịch mở RIÊNG: gắn vào mẻ BTP nào (tùy chọn)
  const [parentId, setParentId] = useState('')
  // MỞ KÈM MẺ DỊCH (mẻ BTP của mã có mã dịch)
  const [withDich, setWithDich] = useState(false); const [withDichFor, setWithDichFor] = useState('')
  const [reqOff, setReqOff] = useState(false)
  const [dMat, setDMat] = useState('')
  const [dTankIds, setDTankIds] = useState<string[]>([])
  const [dPlanned, setDPlanned] = useState('')
  const [dRatio, setDRatio] = useState(''); const [dRatioFor, setDRatioFor] = useState('')
  const [dHold, setDHold] = useState('')
  const [dRecipeId, setDRecipeId] = useState('')
  const [dCodesRaw, setDCodes] = useState<MatLine[]>([])
  const [dCodesFor, setDCodesFor] = useState('')
  const [note, setNote] = useState('')
  const [recipeId, setRecipeId] = useState('')
  // PHIẾU BỔ SUNG (17/11): tick sẵn theo mã BTP (Cài đặt MES → Mẫu phiếu), người mở chỉnh được; phiếu đã ghi không bỏ được
  const { data: processForms = [], isSuccess: formsLoaded } = useProcessForms()
  const [extras, setExtras] = useState<string[]>([])
  const [extrasTouched, setExtrasTouched] = useState(false)
  // 27/11 KHÔNG ĐỊNH MỨC: danh sách mã QA đối chiếu với phiếu chế biến (chép từ công thức, sửa được) — chỉ khi lập mẻ mới
  const [codesRaw, setCodes] = useState<MatLine[]>([])   // đọc qua `codes` (đã tính theo cặp tỷ lệ)
  const [codesFor, setCodesFor] = useState('')
  const [err, setErr] = useState('')
  const create = useCreateBatch()
  const shiftNames = useShiftNames(shift || null)
  const nowShift = useShiftNow()
  const update = useUpdateBatch()

  useEffect(() => {
    if (!open) return
    setErr(''); setNoTouched(editing); setExtrasTouched(false); setCodes([]); setCodesFor(''); setMatTerm('')
    setRouteId(''); setDTankIds([]); setDPlanned(''); setDRecipeId(''); setDCodes([]); setDCodesFor(''); setDMat(''); setDRatio(''); setDRatioFor(''); setDHold('')
    setParentId(''); setWithDich(false); setWithDichFor(''); setReqOff(false); setRatioFor('')
    setExtras(batch?.extra_forms ?? [])
    const src = batch ?? dichFor ?? null
    const p0 = src ? src.prod_period || periodOfDate(src.prod_date) : periodOfDate(todayVN())
    setPeriod(p0); setPeriodTouched(!!src && p0 !== periodOfDate(src.prod_date))
    if (batch) {
      setKind(batch.part ?? 'BASE')
      setWh(batch.warehouse_id); setMat(batch.material_id); setDate(batch.prod_date); setMachine(batch.machine_code ?? '')
      setShift(batch.shift ?? ''); setCycle(batch.cycle ?? ''); setPlanned(vnNumberInput(batch.planned_qty)); setBatchNo(batch.batch_no ? String(batch.batch_no) : ''); setTankIds(batch.tanks?.length ? batch.tanks.map(t => t.id) : batch.tank_id ? [batch.tank_id] : []); setNote(batch.note ?? '')
      setRatio(vnNumberInput(batch.liters_per_kg ?? null)); setRatioFor(batch.material_id); setHold(batch.hold_hours ? String(batch.hold_hours) : '')
    } else if (dichFor) {
      const ds = dichFor.dich_codes ?? []
      setKind('DICH'); setWh(dichFor.warehouse_id); setMat((ds.find(d => d.dich_default) ?? (ds.length === 1 ? ds[0] : undefined))?.id ?? ''); setDate(dichFor.prod_date); setMachine(dichFor.machine_code ?? '')
      setShift(dichFor.shift ?? ''); setCycle(dichFor.cycle ?? ''); setPlanned(''); setBatchNo(''); setTank(''); setNote(''); setRecipeId(''); setRatio(''); setHold('')
      setParentId(dichFor.id)
    } else if (template) {
      setKind('BASE')
      setWh(template.warehouse_id); setMat(template.material_id); setDate(todayVN()); setMachine(template.machine_code ?? '')
      setShift(template.shift ?? ''); setCycle(template.cycle ?? ''); setPlanned(vnNumberInput(template.planned_qty)); setBatchNo(''); setTank(template.tank_id ?? ''); setNote('')
      setRecipeId(template.recipe_id ?? ''); setRatio(''); setHold('')
    } else {
      setKind('BASE')
      // bối cảnh Kho toàn cục: là kho chế biến thì lấy luôn; là kho nhà máy có đúng MỘT kho chế biến thì lấy kho đó
      setWh(defaultKitchen(kitchens, useGlobalScopeStore.getState().warehouseId, true))
      setMat(''); setDate(todayVN()); setMachine(''); setShift(nowShift()?.name ?? ''); setCycle(''); setPlanned(''); setBatchNo(''); setTank(''); setNote(''); setRecipeId(''); setRatio(''); setHold('')
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const isDich = kind === 'DICH'
  const term = useDebouncedValue(matTerm, 250)
  // mẻ BTP chỉ nhận mã BTP, mẻ dịch chỉ nhận mã dịch (server chốt cùng luật) — mã đang chọn vẫn giữ nhãn qua `picked`
  const { found, isFetching, none: noBtp } = useSemiFinishedSearch(term, open && !dichFor, true, isDich ? 'dich' : 'btp')
  const { data: picked = [] } = useMaterialsByIds(mat ? [mat] : [], open && !!mat)
  const matOpts = useMemo(() => {
    if (dichFor) return (dichFor.dich_codes ?? []).map(d => ({ value: d.id, label: d.material_code, sub: `${d.short_name ?? ''}${d.dich_default ? ' · mặc định' : ''}` }))
    const seen = new Set<string>()
    return [...picked, ...found].filter(m => { if (seen.has(m.id)) return false; seen.add(m.id); return !!m.dich_parent_id === isDich })
      // nhãn = mã + TÊN: ô đã chọn in nhãn của lựa chọn, nên tên phải nằm trong nhãn (user 30/11: "ô mã phải in cả tên")
      .map(m => ({ value: m.id, label: codeNameLabel(m.material_code, m.short_name ?? m.material_description), sub: unitCode(m.base_unit) }))
  }, [picked, found, isDich, dichFor])
  const selMat = picked.find(m => m.id === mat) ?? found.find(m => m.id === mat)
  const matName = selMat ? (selMat.short_name ?? selMat.material_description ?? '') : (batch?.material_id === mat ? batch?.material?.short_name ?? '' : dichFor?.dich_codes?.find(d => d.id === mat)?.short_name ?? '')
  const matCode = selMat?.material_code ?? (batch?.material_id === mat ? batch?.material?.material_code : dichFor?.dich_codes?.find(d => d.id === mat)?.material_code)
  const { data: recipes = [], isFetching: recipesLoading } = useRecipes(mat || undefined, true, open && !editing && !!mat)
  // công thức đang chọn không thuộc mã hiện tại (vừa đổi mã) ⇒ chọn lại công thức mặc định của mã mới
  useEffect(() => {
    if (editing || !mat || recipesLoading) return
    if (!recipes.some(r => r.id === recipeId)) setRecipeId(recipes.find(r => r.is_default)?.id ?? recipes[0]?.id ?? '')
  }, [mat, recipes, recipesLoading, editing]) // eslint-disable-line react-hooks/exhaustive-deps
  const selRecipe = recipes.find(r => r.id === recipeId)
  // ba chế độ định mức của kho (mẻ đang sửa giữ chế độ lúc lập): qaMade = QA lập theo danh sách mã · qaQty = QA nhập số từng mã
  const mode = allKitchens.find(k => k.id === wh)?.mes_norm_mode ?? 'FULL'
  const noNorm = editing ? !!batch?.no_norm : mode === 'LIST'
  const qaQty = editing ? !!batch?.qa_qty : mode === 'QA_QTY'
  const qaMade = editing ? isQaMade(batch) : mode !== 'FULL'
  // 28/12 CẶP TỶ LỆ: mẻ BTP và mẻ dịch mở kèm cùng một bộ cặp của kho, mỗi mẻ tính theo mã + lượng mẻ của nó
  const ratioQ = useMaterialRatios(wh || undefined, open && !editing && qaQty)
  const ratioRules = qaQty && !editing ? ratioQ.data ?? NO_RATIOS : NO_RATIOS
  const { lines: codes, calc: ratioCalc, missing: ratioMiss, onChange: onCodes } = useRatioLines(codesRaw, setCodes, ratioRules, mat, numOf(planned))
  const { lines: dCodes, calc: dRatioCalc, missing: dRatioMiss, onChange: onDCodes } = useRatioLines(dCodesRaw, setDCodes, ratioRules, dMat, numOf(dPlanned))
  // kho CÓ định mức + công thức chỉ danh sách mã ⇒ không lập được (user chốt 27/11: chặn — điền số lượng ở Định mức trước)
  const recipeNoQty = !editing && !qaMade && !!selRecipe && recipeListOnly(selRecipe)
  // kho mà QA lập mẻ: chép danh sách mã của công thức đang chọn vào ô đối chiếu (đổi công thức ⇒ chép lại, số QA đã gõ bỏ theo)
  const rd = useRecipe(open && !editing && qaMade && recipeId ? recipeId : undefined)
  useEffect(() => {
    if (!qaMade || editing) return
    const key = `${mat}|${recipeId}`
    if (codesFor === key) return
    if (!recipeId) { if (!recipesLoading && mat) { setCodes([]); setCodesFor(key) } return }
    if (!rd.data || rd.data.id !== recipeId) return
    setCodes(rd.data.lines.map(l => toMatLine({ material_id: l.material_id, material_code: l.material?.material_code ?? '', material_name: l.material?.short_name ?? null, base_unit: l.material?.base_unit ?? null }, null)))
    setCodesFor(key)
  }, [qaMade, editing, mat, recipeId, rd.data, recipesLoading]) // eslint-disable-line react-hooks/exhaustive-deps
  const logged = useMemo(() => (batch?.process_logs ?? []).map(l => l.form), [batch?.process_logs])
  const optForms = processForms.filter(f => f.optional && (f.is_active || extras.includes(f.code)))
  // đổi mã BTP (chưa tự tick tay) ⇒ phiếu bổ sung theo mã mới; giữ phiếu đã ghi
  useEffect(() => {
    if (!open || extrasTouched || !mat || !processForms.length) return
    if (editing && mat === batch?.material_id) return
    setExtras([...new Set([...defaultExtraForms(processForms, mat), ...logged.filter(c => processForms.some(f => f.code === c && f.optional))])])
  }, [mat, processForms, open]) // eslint-disable-line react-hooks/exhaustive-deps
  const baseForms = processForms.filter(f => f.is_active && !f.optional).map(f => f.short).join(', ')
  const toggleExtra = (code: string) => { setExtrasTouched(true); setExtras(x => x.includes(code) ? x.filter(c => c !== code) : [...x, code]) }
  const { data: machines = [] } = useMachines(wh || undefined)
  const activeMachines = machines.filter(m => m.is_active !== false)
  const { data: tanks = [] } = useProductionTanks(wh || undefined, false, open && !!wh)
  const { data: tankTypes = [] } = useTankTypes(open)
  /** Kho không có bồn nào khớp chặng đầu ⇒ nói rõ chặng cần loại bồn gì, kho đang có bồn nào (loại gì), và làm gì tiếp */
  const noTankHint = (starts: RouteStart[] | undefined, testid: string) => {
    const tyName = (c: string | null | undefined) => c ? tankTypes.find(t => t.code === c)?.name ?? c : 'chưa có loại'
    const need = [...new Set((starts ?? []).map(st => st.tank_ids.length ? `bồn ghim sẵn của chặng "${st.name}"` : `loại "${tyName(st.type)}"`))].join(' hoặc ')
    const have = tanks.filter(t => t.is_active !== false).map(t => `${t.code} (${tyName(t.tank_type)})`)
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 -mt-1" data-testid={testid}>
        <b>Chưa chọn được bồn:</b> chặng đầu "{starts?.[0]?.name ?? ''}" của quy trình "{selRoute?.name}" cần bồn {need}, mà kho này {have.length ? <>chỉ có: {have.slice(0, 8).join(', ')}{have.length > 8 ? '…' : ''}</> : 'chưa khai bồn nào'}.
        {' '}Khai thêm bồn đúng loại (hoặc sửa loại của bồn) ở trang <b>Bồn</b>, hoặc chọn quy trình bồn khác cho mẻ.
      </div>
    )
  }

  // CẤU HÌNH CỦA MÃ: quy trình bồn · mã dịch con · quy đổi lít · hạn lưu · có yêu cầu mẻ dịch không
  const btp = useBtpRoutes(mat || undefined, open && !!mat)
  const cfg = btp.data?.material_id === mat ? btp.data : undefined
  const unit = unitCode(cfg?.base_unit ?? selMat?.base_unit ?? (batch?.material_id === mat ? batch?.material?.base_unit : null))
  // quy đổi + hạn lưu lấy sẵn theo MÃ (mỗi lần đổi mã); sửa mẻ thì giữ số của mẻ
  useEffect(() => {
    if (!cfg || ratioFor === mat) return
    setRatio(vnNumberInput(cfg.liters_per_kg)); setHold(cfg.tank_hold_hours ? String(cfg.tank_hold_hours) : ''); setRatioFor(mat)
  }, [cfg, mat]) // eslint-disable-line react-hooks/exhaustive-deps
  const dichParents = useDichParents(wh || undefined, mat || undefined, open && isDich && !editing && !dichFor && !!mat)
  const parentRow = dichFor ? { id: dichFor.id, batch_code: dichFor.batch_code, route_id: dichFor.route_id ?? null, route_name: dichFor.route_name ?? null }
    : (dichParents.data ?? []).find(p => p.id === parentId)
  const routes = useMemo(() => (cfg?.routes ?? []).filter(r => r.is_active || r.id === batch?.route_id), [cfg, batch?.route_id])
  useEffect(() => {
    if (editing || !mat || btp.isFetching) return
    if (!routes.some(r => r.id === routeId)) setRouteId(routes.find(r => r.is_default)?.id ?? routes[0]?.id ?? '')
  }, [mat, routes, btp.isFetching, editing]) // eslint-disable-line react-hooks/exhaustive-deps
  // mẻ dịch gắn vào mẻ BTP ⇒ đi theo quy trình mẻ BTP đã giữ
  const routeFixed = editing ? batch?.route_id ?? '' : isDich && parentRow ? parentRow.route_id ?? '' : null
  const selRoute = routes.find(r => r.id === (routeFixed ?? routeId))
  const routeName = editing ? batch?.route_name : isDich && parentRow ? parentRow.route_name : selRoute?.name
  const noDichBranch = !editing && isDich && !!cfg && cfg.parent_routes > 0 && !routes.length
  const dichCodes = cfg?.kind === 'BTP' ? cfg.dich_codes : []
  const canDich = !editing && !isDich && dichCodes.length > 0
  // mã YÊU CẦU mẻ dịch ⇒ phần mẻ dịch bật sẵn (mỗi lần đổi mã); mã không yêu cầu ⇒ tắt sẵn, bật khi cần
  useEffect(() => {
    if (!cfg || withDichFor === mat) return
    setWithDich(cfg.kind === 'BTP' && cfg.dich_required && cfg.dich_codes.length > 0); setReqOff(false); setWithDichFor(mat)
    setDMat(cfg.dich_codes.length === 1 ? cfg.dich_codes[0].id : ''); setDTankIds([]); setDPlanned('')
  }, [cfg, mat]) // eslint-disable-line react-hooks/exhaustive-deps
  const dichOn = canDich && withDich
  const dCode = dichCodes.find(d => d.id === dMat)
  useEffect(() => {
    if (!dCode || dRatioFor === dCode.id) return
    setDRatio(vnNumberInput(dCode.liters_per_kg)); setDHold(dCode.tank_hold_hours ? String(dCode.tank_hold_hours) : ''); setDRatioFor(dCode.id)
  }, [dCode]) // eslint-disable-line react-hooks/exhaustive-deps

  const allTankOpts = useMemo(() => tankOptions(tanks, wh, 'L', batch?.id, tank), [tanks, wh, batch?.id, tank])
  // có quy trình ⇒ chỉ bồn đúng CHẶNG ĐẦU của nhánh (đúng loại bồn / đúng bồn ghim); bồn đang chọn sẵn vẫn hiện để form báo đỏ
  const fit = (ids: string[], p: BatchPart, other: string[]) => allTankOpts.filter(o => !other.includes(o.value)
    && (!selRoute || ids.includes(o.value) || tankFitsStarts(tanks.find(t => t.id === o.value) ?? { id: o.value }, selRoute.starts[p])))
  const tankOpts = useMemo(() => fit(tankIds, kind, dichOn ? dTankIds : []), [allTankOpts, selRoute, tankIds, dTankIds, kind, dichOn]) // eslint-disable-line react-hooks/exhaustive-deps
  const dTankOpts = useMemo(() => fit(dTankIds, 'DICH', tankIds), [allTankOpts, selRoute, tankIds, dTankIds]) // eslint-disable-line react-hooks/exhaustive-deps
  // công thức của MÃ DỊCH (mở kèm mẻ dịch) — cùng luật với công thức của mẻ BTP
  const { data: dRecipes = [], isFetching: dRecipesLoading } = useRecipes(dMat || undefined, true, open && dichOn && !!dMat)
  useEffect(() => {
    if (!dichOn || dRecipesLoading) return
    if (!dRecipes.some(r => r.id === dRecipeId)) setDRecipeId(dRecipes.find(r => r.is_default)?.id ?? dRecipes[0]?.id ?? '')
  }, [dichOn, dMat, dRecipes, dRecipesLoading]) // eslint-disable-line react-hooks/exhaustive-deps
  const dSelRecipe = dRecipes.find(r => r.id === dRecipeId)
  const dRecipeNoQty = dichOn && !qaMade && !!dSelRecipe && recipeListOnly(dSelRecipe)
  const drd = useRecipe(open && dichOn && qaMade && dRecipeId ? dRecipeId : undefined)
  useEffect(() => {
    if (!qaMade || !dichOn) return
    const key = `${dMat}|${dRecipeId}`
    if (dCodesFor === key) return
    if (!dRecipeId) { if (!dRecipesLoading && dMat) { setDCodes([]); setDCodesFor(key) } return }
    if (!drd.data || drd.data.id !== dRecipeId) return
    setDCodes(drd.data.lines.map(l => toMatLine({ material_id: l.material_id, material_code: l.material?.material_code ?? '', material_name: l.material?.short_name ?? null, base_unit: l.material?.base_unit ?? null }, null)))
    setDCodesFor(key)
  }, [qaMade, dichOn, dMat, dRecipeId, drd.data, dRecipesLoading]) // eslint-disable-line react-hooks/exhaustive-deps
  const cycleNorm = cycle.toUpperCase().replace(/[^A-Z0-9]/g, '')
  const noNum = /^\d{1,4}$/.test(batchNo.trim()) ? Number(batchNo) : null
  // đã nạp bồn ⇒ mã lô đứng yên: chu kỳ / số mẻ / bồn / quy đổi / hạn lưu khóa (đưa sang bồn khác = Chuyển bồn ở trang Bồn)
  const filled = !!batch?.movements.length
  // mẻ QA lập kèm số: lượng mẻ + danh sách NVL do QA sửa tới khi nạp bồn, không có bước bỏ duyệt
  const approved = !!batch?.qa_ok_at && !qaQty
  const matLocked = !!batch && (filled || approved || qaQty || (batch.consumption ?? []).some(c => !c.reversed_at)) || !!batch?.route_id || batch?.part === 'DICH'
  const next = useNextBatchCode({ warehouse_id: wh || undefined, cycle: cycleNorm || undefined, tank_id: tank || undefined, batch_no: noNum ?? undefined, part: kind, prod_period: period || undefined }, open)
  useEffect(() => { if (!editing && !noTouched && next.data?.next_no) setBatchNo(String(next.data.next_no)) }, [next.data?.next_no, editing, noTouched])
  const codePreview = filled ? batch?.batch_code : next.data?.code
  const codeChanges = editing && !filled && !!codePreview && codePreview !== batch?.batch_code
  // mã lô mẻ dịch ghép theo bồn dịch ĐẦU TIÊN (cùng luật mã lô mẻ BTP) — chỉ để xem trước
  const dTank = dTankIds.length ? dTankIds[0] : ''
  const dNext = useNextBatchCode({ warehouse_id: wh || undefined, cycle: cycleNorm || undefined, tank_id: dTank || undefined, part: 'DICH', prod_period: period || undefined }, open && dichOn)

  const saving = create.isPending || update.isPending
  const plannedNum = numOf(planned)
  const plannedBad = !planned.trim() || plannedNum == null || plannedNum <= 0
  const litersOf = (u: string, qty: number | null, r: string) => { const k = u === 'L' ? 1 : numOf(r); return qty != null && qty > 0 && k != null && k > 0 && k <= 100 ? qty * k : null }
  const ratioBad = unit !== 'L' && litersOf(unit, 1, ratio) == null
  const holdNum = hold.trim() ? Number(hold) : null
  const holdBad = holdNum != null && (!Number.isInteger(holdNum) || holdNum < 1 || holdNum > 8760)
  // chia đều: mỗi bồn nhận (lượng × quy đổi) / số bồn, tính LÍT — bồn nào không đủ chỗ thì báo ngay trên thẻ bồn
  const liters = litersOf(unit, plannedNum, ratio)
  const share = liters != null && tankIds.length ? liters / tankIds.length : null
  const tightTank = filled || share == null ? undefined : tankIds.map(id => tankOpts.find(t => t.value === id)).find(t => !!t && share > t.free + 0.0005)
  const codesOk = editing || !qaMade || codes.length > 0
  const missingQty = (ls: MatLine[]) => (qaQty && !editing ? ls.filter(l => matLineError(l)).length : 0)
  const dUnit = unitCode(dCode?.base_unit)
  const dPlannedNum = numOf(dPlanned)
  const dPlannedBad = !dPlanned.trim() || dPlannedNum == null || dPlannedNum <= 0
  const dLiters = litersOf(dUnit, dPlannedNum, dRatio)
  const dShare = dLiters != null && dTankIds.length ? dLiters / dTankIds.length : null
  const dTight = dShare == null ? undefined : dTankIds.map(id => dTankOpts.find(t => t.value === id)).find(t => !!t && dShare > t.free + 0.0005)
  const dHoldNum = dHold.trim() ? Number(dHold) : null
  const dHoldBad = dHoldNum != null && (!Number.isInteger(dHoldNum) || dHoldNum < 1 || dHoldNum > 8760)
  const dichOk = !dichOn || (!!dCode && dTankIds.length > 0 && !dPlannedBad && dLiters != null && !dTight && !dHoldBad && !dRecipeNoQty && (!qaMade || dCodes.length > 0))
  // MỘT danh sách "còn thiếu gì" — nút lưu khóa theo nó và form in nguyên nó ra (không để nút mờ mà không nói lý do)
  const blockers = batchOpenBlockers({
    editing, qaMade, hasWarehouse: !!wh, hasMaterial: !!mat, hasDate: !!date, periodOk: PERIOD_RE.test(period), hasShift: !!shift, cycleOk: !!cycleNorm && cycleNorm.length <= 6, batchNoOk: !!noNum && noNum >= 1,
    plannedBad, ratioBad, holdBad, tankCount: tankIds.length, noTankOption: !!selRoute && !!wh && !tankOpts.length, tightTank: tightTank?.label ?? null,
    recipesLoading, recipeCount: recipes.length, recipeNoQty, codesCount: codes.length, qtyMissing: missingQty(codes), firstStep: selRoute?.starts[kind][0]?.name ?? null, noDichBranch,
    dich: dichOn ? { hasMaterial: !!dCode, plannedBad: dPlannedBad, ratioBad: !!dCode && !dPlannedBad && dLiters == null, holdBad: dHoldBad, tankCount: dTankIds.length,
      noTankOption: !!selRoute && selRoute.has_dich && !!wh && !dTankOpts.length, tightTank: dTight?.label ?? null, recipesLoading: dRecipesLoading, recipeCount: dRecipes.length,
      recipeNoQty: dRecipeNoQty, codesCount: dCodes.length, qtyMissing: missingQty(dCodes), firstStep: selRoute?.starts.DICH[0]?.name ?? null, routeHasDich: !selRoute || selRoute.has_dich } : null,
  })
  const canSave = !blockers.length && !saving && codesOk && dichOk

  async function save() {
    setErr('')
    try {
      const k = unit === 'L' ? undefined : numOf(ratio) ?? undefined
      if (batch) {
        const same = (a: string[], b: string[]) => a.length === b.length && a.every(c => b.includes(c))
        const formsChanged = batch.status === 'OPEN' && (mat !== batch.material_id || !same(extras, batch.extra_forms ?? []))
        // MỘT lệnh sửa (25/11 F9): phiếu bổ sung đi cùng, server ghi tất cả trong một giao dịch — lỗi thì không ghi gì
        const r = await update.mutateAsync({ id: batch.id, prod_date: date, machine_code: machine || null, shift,
          planned_qty: plannedNum, note: note || null,
          ...(filled ? {} : { ...(period !== (batch.prod_period || periodOfDate(batch.prod_date)) ? { prod_period: period } : {}), ...(cycleNorm !== batch.cycle ? { cycle: cycleNorm } : {}), ...(noNum !== batch.batch_no ? { batch_no: noNum ?? undefined } : {}),
            ...(tankIds.join() !== (batch.tanks?.length ? batch.tanks.map(t => t.id) : [batch.tank_id]).join() ? { tank_ids: tankIds } : {}),
            ...((k ?? null) !== (batch.liters_per_kg ?? null) ? { liters_per_kg: k ?? null } : {}), ...((holdNum ?? null) !== (batch.hold_hours ?? null) ? { hold_hours: holdNum } : {}) }),
          ...(mat !== batch.material_id ? { material_id: mat } : {}),
          ...(formsChanged ? { extra_forms: extras } : {}) })
        onSaved?.(r.id); onClose()
      } else {
        const dk = dUnit === 'L' ? undefined : numOf(dRatio) ?? undefined
        const r = await create.mutateAsync({ part: kind, warehouse_id: wh, material_id: mat, prod_date: date, prod_period: period, cycle: cycleNorm, batch_no: noNum ?? undefined, tank_ids: tankIds,
          ...(isDich && parentRow ? { parent_batch_id: parentRow.id } : routeId ? { route_id: routeId } : {}),
          ...(k != null ? { liters_per_kg: k } : {}), ...(holdNum != null ? { hold_hours: holdNum } : {}),
          ...(canDich && cfg?.dich_required && reqOff ? { dich_required: false } : {}),
          ...(dichOn ? { dich: { material_id: dMat, tank_ids: dTankIds, planned_qty: dPlannedNum, recipe_id: dRecipeId || undefined, ...(dk != null ? { liters_per_kg: dk } : {}), ...(dHoldNum != null ? { hold_hours: dHoldNum } : {}),
            ...(qaMade ? { items: qaItemsPayload(dCodes, qaQty) } : {}) } } : {}),
          machine_code: machine || undefined, shift, planned_qty: plannedNum, note: note || undefined,
          recipe_id: recipeId || undefined, extra_forms: extras, ...(qaMade ? { items: qaItemsPayload(codes, qaQty) } : {}) })
        onSaved?.(r.id); onClose()
      }
    } catch (e) { setErr(apiMsg(e)) }
  }

  const kindLabel = isDich ? 'mẻ dịch' : 'mẻ BTP'
  return (
    <FormSheet open={open} onClose={onClose} size="md"
      title={editing ? `Sửa ${kindLabel} ${batch?.batch_code}` : dichFor ? `Mở mẻ dịch cho mẻ ${dichFor.batch_code}` : noNorm ? 'Lập mẻ chế biến (không định mức)' : qaQty ? 'Lập mẻ chế biến (QA nhập số)' : 'Mở mẻ chế biến'}
      description={!editing && qaMade ? (noNorm ? 'Theo phiếu chế biến giấy: lượng mẻ + danh sách mã nguyên liệu (không số lượng). QA lập mẻ là đã duyệt.'
        : 'App liệt kê mã theo công thức, QA nhập số lượng từng mã — đó là số phải cấp, không thiếu không dư. QA lập mẻ là đã duyệt.') : 'Mã lô tự ghép: chữ nhà máy + chu kỳ + số mẻ + mã bồn đầu (mẻ dịch thêm "-D").'}
      footer={<>
        <Button variant="outline" size="sm" className="h-11 sm:h-9" onClick={onClose}>Hủy</Button>
        <Button size="sm" className="h-11 sm:h-9" disabled={!canSave} onClick={() => void save()}>{saving ? 'Đang lưu…' : editing ? 'Lưu' : dichOn ? 'Mở 2 mẻ' : qaMade ? 'Lập mẻ' : 'Mở mẻ'}</Button>
      </>}>
      <div className="space-y-3">
        {!editing && !dichFor && (
          <div className="flex sm:inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5" role="tablist" aria-label="Loại mẻ" data-testid="batch-kind">
            {(['BASE', 'DICH'] as const).map(k => (
              <button key={k} type="button" role="tab" aria-selected={kind === k} data-kind={k}
                onClick={() => { if (kind === k) return; setKind(k); setMat(''); setMatTerm(''); setTankIds([]); setDTankIds([]); setParentId(''); setRouteId(''); setNoTouched(false) }}
                className={`touch-target flex-1 sm:flex-none rounded-md px-4 py-1.5 text-xs font-semibold ${kind === k ? (k === 'DICH' ? 'bg-amber-500 text-white shadow-sm' : 'bg-primary text-white shadow-sm') : 'text-slate-600 hover:bg-white'}`}>
                {k === 'BASE' ? 'Mẻ BTP' : 'Mẻ dịch'}
              </button>
            ))}
          </div>
        )}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <F label="Kho chế biến" req>
            <SingleSelect value={wh} onChange={v => { setWh(v); setMachine(''); setTank(''); setDTankIds([]); setParentId(''); setNoTouched(false) }} disabled={editing || !!dichFor}
              triggerClassName={IN} placeholder={kitchens.length ? 'Chọn kho chế biến' : 'Chưa có kho chế biến trong phạm vi'}
              options={kitchens.map(k => ({ value: k.id, label: k.name, sub: `${k.parent_name ? `thuộc ${k.parent_name}` : k.code}${k.mes_norm_mode === 'LIST' ? ' · không định mức' : k.mes_norm_mode === 'QA_QTY' ? ' · QA nhập số' : ''}` }))} />
          </F>
          <F label={isDich ? 'Mã dịch' : 'Mã bán thành phẩm'} req className="sm:col-span-2">
            <div data-testid="batch-material">
              {dichFor
                ? <SingleSelect value={mat} onChange={v => { setMat(v); setTankIds([]) }} searchable={matOpts.length > 6} triggerClassName={IN} placeholder="Chọn mã dịch"
                    options={matOpts.map(o => ({ ...o, label: `${o.label}${o.sub ? ` · ${o.sub}` : ''}`, sub: undefined }))} />
                : <SingleSelect value={mat} onChange={v => { setMat(v); setTankIds([]); setDTankIds([]); setParentId('') }} serverSearch onSearchChange={setMatTerm} loading={isFetching} disabled={matLocked}
                    triggerClassName={IN} selectedLabel={matCode ? `${matCode}${matName ? ` · ${matName}` : ''}` : undefined}
                    placeholder={isDich ? 'Tìm mã dịch (mã hoặc tên)' : 'Tìm mã bán thành phẩm (mã hoặc tên)'} options={matOpts} />}
            </div>
          </F>
        </div>
        {!kitchens.length && <p className="text-[11px] text-amber-700 -mt-1.5">Khai kho chế biến là kho phụ nội bộ: Cài đặt WMS → Kho → "Trực thuộc kho".</p>}
        {matLocked && editing && <p className="text-[11px] text-slate-500 -mt-1.5">{approved ? 'QA đã duyệt phiếu — QA bỏ duyệt rồi mới đổi mã' : qaQty ? 'Mẻ QA đã nhập số theo mã này — muốn đổi mã thì hủy mẻ, lập mẻ mới' : batch?.part === 'DICH' || batch?.route_id ? 'Mẻ gắn với quy trình bồn của mã lúc mở — muốn đổi mã thì hủy mẻ, mở mẻ mới' : 'Mẻ đã cấp NVL / đã nạp bồn — không đổi mã'}</p>}
        {noBtp && !mat && !dichFor && (isDich
          ? <p className="text-[11px] text-amber-700 -mt-1.5" data-testid="no-dich-hint">Chưa có mã dịch nào. Mã dịch là mã con của mã BTP — tạo ở Mã hàng: mở mã BTP → khối "Mã dịch".</p>
          : <NoSemiFinishedHint />)}
        {isDich && !!cfg?.parent && <p className="text-[11px] text-amber-800 -mt-1.5" data-testid="dich-parent-code">Mã dịch của <b className="font-mono">{cfg.parent.material_code}</b> {cfg.parent.short_name ?? ''}</p>}

        {/* MỞ KÈM MẺ DỊCH — ngay dưới ô mã (30/11): mã yêu cầu mẻ dịch thì bật sẵn để không quên */}
        {canDich && (
          <div className={`rounded-lg border px-3 py-2 ${withDich ? 'border-amber-300 bg-amber-50/60' : 'border-slate-200 bg-slate-50'}`} data-testid="batch-dich-toggle">
            <label className="flex cursor-pointer items-center gap-2 text-xs">
              <input type="checkbox" className="h-4 w-4 accent-amber-600" checked={withDich} onChange={e => setWithDich(e.target.checked)} aria-label="Mở kèm mẻ dịch" />
              <span className="font-semibold text-slate-800">Mở kèm mẻ dịch</span>
              {cfg?.dich_required && !reqOff && <span className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white" data-testid="dich-required-tag">bắt buộc có mẻ dịch</span>}
              <span className="text-slate-500">{dichCodes.length} mã dịch</span>
            </label>
            {!withDich && cfg?.dich_required && (
              <div className="mt-1.5 text-[11px] text-amber-800">
                {reqOff ? 'Đã tắt yêu cầu: mẻ này không cần mẻ dịch.' : 'Chưa mở kèm — mẻ CHƯA NẠP BỒN được tới khi có mẻ dịch; mở sau bằng nút "Mở mẻ dịch" trên trang mẻ.'}
                {isQa ? <label className="ml-2 inline-flex cursor-pointer items-center gap-1 font-semibold" data-testid="dich-required-off"><input type="checkbox" className="h-3.5 w-3.5 accent-amber-600" checked={reqOff} onChange={e => setReqOff(e.target.checked)} /> Mẻ này không cần dịch</label>
                  : !reqOff && <span className="text-slate-500"> Mẻ không cần dịch thì QA tắt yêu cầu.</span>}
              </div>
            )}
          </div>
        )}

        {isDich && !editing && !dichFor && !!mat && (
          <F label="Thuộc mẻ BTP">
            <div data-testid="dich-parent">
              <SingleSelect value={parentId} onChange={v => { setParentId(v); setTankIds([]); const pp = (dichParents.data ?? []).find(x => x.id === v)?.prod_period; if (pp) { setPeriod(pp); setPeriodTouched(true); setNoTouched(false) } }} searchable={(dichParents.data ?? []).length > 6} triggerClassName={IN}
                placeholder={dichParents.isFetching ? 'Đang tải…' : (dichParents.data ?? []).length ? 'Không gắn — mẻ dịch đứng riêng' : 'Chưa có mẻ BTP nào đang chờ dịch — mẻ dịch đứng riêng'}
                options={[{ value: '', label: 'Không gắn — mẻ dịch đứng riêng' }, ...(dichParents.data ?? []).map(p => ({ value: p.id, label: p.batch_code, sub: [p.prod_date, p.shift, p.planned_qty != null ? `${nf3(Number(p.planned_qty))} KG` : '', p.route_name].filter(Boolean).join(' · ') }))]} />
            </div>
          </F>
        )}
        {!!dichFor && <p className="text-[11px] text-amber-800 -mt-1.5">Mẻ dịch này gắn vào mẻ BTP <b className="font-mono">{dichFor.batch_code}</b>; số mẻ và mã lô của mẻ dịch là riêng.</p>}
        {noDichBranch && <p className="text-[11px] text-red-600 -mt-1.5" data-testid="no-dich-branch">Mã BTP cha có quy trình bồn nhưng chưa quy trình nào vẽ nhánh Dịch — thêm nhánh Dịch ở Bồn → Quy trình bồn rồi mở mẻ dịch.</p>}

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {!!mat && (routes.length > 0 || !!routeName) && (
            <F label="Quy trình bồn" className="col-span-2 sm:col-span-1">
              <div data-testid="batch-route">
                {routeFixed != null ? <p className={`${IN} flex items-center rounded-md border border-slate-200 bg-slate-50 px-2 truncate`} title={editing ? 'Giữ theo lúc mở mẻ' : 'Theo mẻ BTP'}>{routeName ?? '—'}</p>
                  : <SingleSelect value={routeId} onChange={v => { setRouteId(v); setTankIds([]); setDTankIds([]) }} searchable={routes.length > 6} triggerClassName={IN}
                      options={routes.map(r => ({ value: r.id, label: r.name, sub: [`${r.steps} chặng`, r.machines.join(', '), r.has_dich ? 'có nhánh Dịch' : '', r.is_default ? 'mặc định' : ''].filter(Boolean).join(' · ') }))} />}
              </div>
            </F>
          )}
          {!editing && !!mat && (
            <F label="Công thức" className="col-span-2 sm:col-span-1">
              {recipes.length ? (
                <SingleSelect value={recipeId} onChange={setRecipeId} searchable={recipes.length > 6} triggerClassName={IN}
                  options={recipes.map(r => ({ value: r.id, label: r.name, sub: [qaMade ? '' : recipeListOnly(r) ? 'chỉ danh sách mã' : r.base_qty == null ? '' : `cỡ chuẩn ${nf3(Number(r.base_qty))} ${unitCode(r.material?.base_unit)}`, r.is_default ? 'mặc định' : ''].filter(Boolean).join(' · ') }))} />
              ) : <p className={`${IN} flex items-center rounded-md border px-2 text-[11px] ${recipesLoading ? 'border-slate-200 text-slate-500' : 'border-red-300 bg-red-50 font-semibold text-red-700'}`}>{recipesLoading ? 'Đang tải…' : 'Chưa có công thức'}</p>}
            </F>
          )}
          <F label="Ca" req>
            {/* cùng danh mục ca với báo cáo ca + Sổ đóng gói. BẮT BUỘC (21/11): Báo cáo NVL chia lệch định mức theo ca */}
            <SingleSelect value={shift} onChange={setShift} searchable={false} placeholder="Chọn ca" triggerClassName={IN} options={shiftNames.map(s => ({ value: s, label: s }))} />
          </F>
          <F label="Chu kỳ" req>
            <Input value={cycle} onChange={e => { setCycle(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '')); setNoTouched(false) }} maxLength={6} disabled={filled}
              placeholder="vd 30" className={`${IN} font-mono`} aria-label="Chu kỳ" />
          </F>
          <F label={isDich ? 'Số mẻ dịch' : 'Số mẻ'} req>
            <Input value={batchNo} onChange={e => { setBatchNo(e.target.value.replace(/\D/g, '').slice(0, 4)); setNoTouched(true) }} disabled={filled}
              inputMode="numeric" placeholder={next.isFetching ? '…' : 'Số kế tiếp'} className={`${IN} font-mono`} aria-label="Số mẻ" />
          </F>
          <F label="Ngày sản xuất" req>
            <Input type="date" value={date} onChange={e => { setDate(e.target.value); const p = periodOfDate(e.target.value); if (p && !periodTouched && !filled) { setPeriod(p); if (!editing) setNoTouched(false) } }} className={IN} />
          </F>
          <F label="Tháng SX" req>
            <Input type="month" value={period} onChange={e => { setPeriod(e.target.value); setPeriodTouched(true); if (!editing) setNoTouched(false) }} disabled={filled}
              title="Chu kỳ và số mẻ đếm lại theo tháng này. Lấy sẵn theo ngày sản xuất, chọn lại được."
              className={`${IN} ${period && !PERIOD_RE.test(period) ? 'border-red-400' : ''}`} aria-label="Tháng sản xuất" data-testid="batch-period" />
          </F>
          <F label={`${qaMade ? 'Lượng (theo phiếu)' : 'Lượng kế hoạch'}${unit ? ` (${unit})` : ''}`} req>
            <Input value={planned} onChange={e => setPlanned(e.target.value)} inputMode="decimal" aria-label="Lượng kế hoạch" disabled={approved} title={approved ? 'QA đã duyệt phiếu — QA bỏ duyệt rồi mới sửa kế hoạch' : undefined} className={`${IN} ${(planned.trim() && plannedBad) || tightTank ? 'border-red-400' : ''}`} />
          </F>
          <RatioField unit={unit} value={ratio} onChange={setRatio} planned={plannedNum != null && plannedNum > 0 ? plannedNum : null} disabled={filled} testid="batch-ratio" />
          <F label="Hạn lưu (giờ)">
            <Input title="Tính từ lúc nạp bồn; chuyển bồn không tính lại" value={hold} onChange={e => setHold(e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" disabled={filled} aria-label="Hạn lưu (giờ)" data-testid="batch-hold"
              placeholder="Không giới hạn" className={`${IN} ${holdBad ? 'border-red-400' : ''}`} />
          </F>
        </div>
        {!editing && !!mat && !btp.isFetching && !isDich && !routes.length && <p className="text-[11px] text-amber-700 -mt-1.5" data-testid="batch-no-route">Mã chưa khai quy trình bồn — mẻ chạy một chặng rồi rót.</p>}
        {!editing && !!mat && !recipes.length && !recipesLoading && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 -mt-1" data-testid="batch-no-recipe">
            <b>Chưa mở mẻ được:</b> mã {matCode ? <b className="font-mono">{matCode}</b> : 'này'} chưa có công thức đang dùng. Khai công thức ở <b>Sản xuất (MES) → Định mức</b>
            {qaMade ? ' (kho này công thức chỉ cần danh sách mã nguyên liệu)' : ''} rồi quay lại mở mẻ.
          </div>
        )}
        {recipeNoQty && <p className="text-[11px] text-red-600 -mt-1.5" data-testid="recipe-no-qty">Công thức "{selRecipe?.name}" chỉ có danh sách mã, chưa có số lượng — kho này chạy có định mức: điền số lượng ở Sản xuất (MES) → Định mức rồi mở mẻ.</p>}

        {/* sửa mẻ: bồn đổi ở nút "Gắn bồn" của trang mẻ (một form cho bồn mọi chặng) */}
        {!editing && <TankPicker testid="batch-tanks" label={selRoute ? `Bồn · chặng ${selRoute.starts[kind][0]?.name ?? 'đầu'}` : 'Bồn'} ids={tankIds} onChange={setTankIds} opts={tankOpts}
          disabled={filled || !wh} share={share}
          placeholder={!wh ? 'Chọn kho trước' : tankOpts.length ? (tankIds.length ? 'Thêm bồn' : 'Chọn bồn') : selRoute ? 'Chưa có bồn đúng loại' : 'Chưa có bồn'} />}
        {!editing && !!selRoute && !filled && selRoute.steps > 1 && <p className="text-[11px] text-slate-500 -mt-1.5" data-testid="batch-first-step-only">Bồn các chặng sau: nút "Gắn bồn" trên trang mẻ.</p>}
        {!editing && tightTank && <p className="text-[11px] text-red-600 -mt-1.5" data-testid="batch-over-room">Bồn {tightTank.label} chỉ còn chỗ {nf3(tightTank.free)} L{share != null ? ` — phần của bồn này là ${nf3(share)} L` : ''}</p>}
        {!!selRoute && !!wh && !tankOpts.length && noTankHint(selRoute.starts[kind], 'batch-no-tank')}
        {filled && <p className="text-[11px] text-slate-500 -mt-1.5">Mẻ đã nạp bồn — chu kỳ, số mẻ, quy đổi và hạn lưu không đổi được nữa.</p>}
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 flex items-center justify-between gap-2">
          <span className="text-[11px] text-slate-500">Mã lô</span>
          <span className={`font-mono text-sm font-semibold tracking-wide ${codePreview ? 'text-slate-900' : 'text-slate-300'}`} data-testid="batch-code-preview">{codePreview ?? '—'}</span>
        </div>
        {open && !!wh && next.data && !next.data.plant && <p className="text-[11px] text-amber-700 -mt-1.5">Kho chưa khai "Mã NMSX" (chữ nhà máy trong mã lô) — khai ở Cài đặt WMS → Kho.</p>}
        {codeChanges && <p className="text-[11px] text-amber-700 -mt-1.5">Mã lô sẽ đổi từ {batch?.batch_code}.{batch?.label_at ? ' Tem pallet đã in mất hiệu lực — in lại sau khi lưu.' : ''}</p>}
        {!editing && qaMade && !!mat && (
          <div data-testid="batch-codes">
            <Label className="text-xs">{qaQty ? 'Nguyên liệu + số lượng phải cấp' : 'Danh sách nguyên liệu theo phiếu chế biến'} <span className="text-red-500">*</span></Label>
            <TipNote className="ml-1.5" tip={qaQty ? 'App liệt kê mã theo công thức; QA nhập số từng mã, bỏ / thêm mã cho khớp phiếu. Mã có cặp tỷ lệ (Cài đặt MES) thì app gợi ý số theo mã gốc: bấm "Số tỷ lệ" để dùng, không thì tự gõ số. Cấp vượt số này bị chặn, cấp thiếu thì chưa nạp bồn được.' : 'Đối chiếu từng mã với phiếu giấy, bỏ / thêm cho khớp. Không số lượng — lúc cấp, app chỉ chặn mã ngoài danh sách.'} />
            <div className="mt-1"><MatLinesEditor lines={codes} onChange={onCodes} ratio={ratioCalc} missing={ratioMiss} excludeId={mat} codesOnly={!qaQty} emptyText="Chưa có mã nào — thêm các mã có trên phiếu chế biến." /></div>
            {qaQty && ratioQ.isError && <p className="mt-1 text-[11px] text-amber-700">Chưa tải được cặp tỷ lệ — số các mã đang phải gõ tay.</p>}
          </div>
        )}

        {dichOn && (
          <div className="rounded-lg border border-amber-300 bg-amber-50/60 p-2.5 space-y-2.5" data-testid="batch-dich">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-900">Mẻ dịch <TipNote tip="Mẻ riêng (số mẻ, mã lô, duyệt riêng), gắn vào mẻ BTP này; cùng ngày, ca, chu kỳ." /></p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <F label="Mã dịch" req className="col-span-2 sm:col-span-1">
                <div data-testid="batch-dich-code">
                  <SingleSelect value={dMat} onChange={v => { setDMat(v); setDTankIds([]) }} searchable={dichCodes.length > 6} triggerClassName={`${IN} bg-white`} placeholder="Chọn mã dịch"
                    options={dichCodes.map(d => ({ value: d.id, label: `${d.material_code}${d.short_name ? ` · ${d.short_name}` : ''}`, sub: d.is_default ? 'mặc định' : undefined }))} />
                </div>
              </F>
              <F label={`${qaMade ? 'Lượng dịch (theo phiếu)' : 'Lượng dịch kế hoạch'}${dCode ? ` (${dUnit})` : ''}`} req>
                <Input value={dPlanned} onChange={e => setDPlanned(e.target.value)} inputMode="decimal" aria-label="Lượng dịch" className={`${IN} bg-white ${(dPlanned.trim() && dPlannedBad) || dTight ? 'border-red-400' : ''}`} />
              </F>
              {!!dCode && <RatioField unit={dUnit} value={dRatio} onChange={setDRatio} planned={dPlannedNum != null && dPlannedNum > 0 ? dPlannedNum : null} testid="batch-dich-ratio" />}
              <F label="Công thức dịch" className="col-span-2 sm:col-span-1">
                {dRecipes.length ? <SingleSelect value={dRecipeId} onChange={setDRecipeId} searchable={dRecipes.length > 6} triggerClassName={`${IN} bg-white`}
                    options={dRecipes.map(r => ({ value: r.id, label: r.name, sub: [!qaMade && recipeListOnly(r) ? 'chỉ danh sách mã' : '', r.is_default ? 'mặc định' : ''].filter(Boolean).join(' · ') }))} />
                  : <p className={`${IN} flex items-center text-[11px] ${dMat && !dRecipesLoading ? 'rounded-md border border-red-300 bg-red-50 px-2 font-semibold text-red-700' : 'text-amber-800'}`} data-testid="batch-dich-no-recipe">{!dMat ? 'Chọn mã dịch trước' : dRecipesLoading ? 'Đang tải…' : 'Chưa có công thức'}</p>}
              </F>
              <F label="Hạn lưu dịch (giờ)">
                <Input value={dHold} onChange={e => setDHold(e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" aria-label="Hạn lưu dịch (giờ)" placeholder="Không giới hạn" className={`${IN} bg-white ${dHoldBad ? 'border-red-400' : ''}`} />
              </F>
              <F label="Mã lô mẻ dịch">
                <p className={`${IN} flex items-center rounded-md border border-amber-200 bg-white px-2 font-mono font-semibold ${dNext.data?.code ? 'text-slate-900' : 'text-slate-300'}`} data-testid="batch-dich-code-preview">{dNext.data?.code ?? '—'}</p>
              </F>
            </div>
            <TankPicker testid="batch-dich-tanks" label={`Bồn · chặng ${selRoute?.starts.DICH[0]?.name ?? 'trộn dịch'}`} ids={dTankIds} onChange={setDTankIds} opts={dTankOpts} share={dShare}
              placeholder={dTankOpts.length ? (dTankIds.length ? 'Thêm bồn' : 'Chọn bồn') : 'Chưa có bồn đúng loại'} />
            {!!selRoute && selRoute.has_dich && !!wh && !dTankOpts.length && noTankHint(selRoute.starts.DICH, 'batch-dich-no-tank')}
            {dTight && <p className="text-[11px] text-red-600 -mt-1.5">Bồn {dTight.label} chỉ còn chỗ {nf3(dTight.free)} L{dShare != null ? ` — phần của bồn này là ${nf3(dShare)} L` : ''}</p>}
            {!!selRoute && !selRoute.has_dich && <p className="text-[11px] text-red-600 -mt-1.5" data-testid="dich-route-mismatch">Quy trình "{selRoute.name}" không có nhánh Dịch — chọn quy trình có nhánh Dịch, hoặc bỏ "Mở kèm mẻ dịch" rồi mở mẻ dịch riêng.</p>}
            {dRecipeNoQty && <p className="text-[11px] text-red-600">Công thức "{dSelRecipe?.name}" của mã dịch chưa có số lượng — điền ở Định mức rồi mở mẻ.</p>}
            {qaMade && !!dMat && (
              <div data-testid="batch-dich-codes">
                <Label className="text-xs">{qaQty ? 'Nguyên liệu + số lượng phải cấp của mẻ dịch' : 'Danh sách nguyên liệu của mẻ dịch'} <span className="text-red-500">*</span></Label>
                <div className="mt-1"><MatLinesEditor lines={dCodes} onChange={onDCodes} ratio={dRatioCalc} missing={dRatioMiss} excludeId={dMat} codesOnly={!qaQty} emptyText="Chưa có mã nào — thêm các mã có trên phiếu chế biến dịch." /></div>
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <F label="Máy / thiết bị trộn">
            {activeMachines.length
              ? <SingleSelect value={machine} onChange={setMachine} placeholder="Chọn máy" triggerClassName={IN} options={activeMachines.map(m => ({ value: m.code, label: m.code, sub: m.note ?? undefined }))} />
              : <Input value={machine} onChange={e => setMachine(e.target.value.toUpperCase())} maxLength={20} placeholder="Tùy chọn" className={IN} />}
          </F>
          <F label="Ghi chú" className="sm:col-span-2">
            <Input value={note} onChange={e => setNote(e.target.value)} maxLength={500} placeholder="Tùy chọn" className={IN} />
          </F>
        </div>
        {optForms.length > 0 && (!editing || batch?.status === 'OPEN') && (
          <div>
            <Label className="text-xs">Phiếu theo dõi bổ sung</Label>
            <div className="mt-1 flex flex-wrap gap-1.5" data-testid="batch-extra-forms">
              {optForms.map(f => {
                const on = extras.includes(f.code)
                const locked = logged.includes(f.code)
                return (
                  <button key={f.code} type="button" disabled={locked} onClick={() => toggleExtra(f.code)} aria-pressed={on} data-form={f.code}
                    title={locked ? 'Phiếu đã ghi — không bỏ khỏi mẻ được' : f.title}
                    className={`touch-target inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs ${on ? 'border-sky-400 bg-sky-50 text-sky-900 font-semibold' : 'border-slate-200 text-slate-600 hover:bg-slate-50'} disabled:opacity-70`}>
                    <span className={`h-3.5 w-3.5 rounded-sm border flex items-center justify-center text-[10px] leading-none ${on ? 'bg-sky-600 border-sky-600 text-white' : 'border-slate-300'}`}>{on ? '✓' : ''}</span>
                    {f.short}{locked ? ' · đã ghi' : ''}
                  </button>
                )
              })}
            </div>
            {!!baseForms && <p className="text-[11px] text-slate-500 mt-0.5">Mẻ nào cũng có: {baseForms}</p>}
          </div>
        )}
        {!editing && formsLoaded && !hasMainForm(processForms) && !extras.length && (
          <NoProcessFormNotice text="Chưa có mẫu phiếu theo dõi nào đang dùng: vẫn mở được mẻ, nhưng mẻ không có phiếu để ghi. QA khai ở Cài đặt MES → Mẫu phiếu theo dõi." />
        )}
        {!!wh && !!mat && blockers.length > 0 && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="batch-blockers">
            <p className="font-semibold">{editing ? 'Chưa lưu được' : 'Chưa mở mẻ được'} — còn {blockers.length} việc:</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">{blockers.map(b => <li key={b}>{b}</li>)}</ul>
          </div>
        )}
        {err && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{err}</div>}
      </div>
    </FormSheet>
  )
}
