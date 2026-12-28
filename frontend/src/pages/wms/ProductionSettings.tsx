// TRANG "CÀI ĐẶT MES" (14/11/2026 tối — user: "setting nào liên quan thì chuyển sang Cài đặt MES").
// Gom mọi cấu hình của Sản xuất về MỘT trang, MỘT nút Lưu:
//   • Đóng gói rút bán thành phẩm khỏi bồn còn lô CHỜ QA — 2 tầng Kho chế biến + Loại kho (trước ở Cài đặt WMS).
//     Lô QA LOẠI luôn chặn — không có công tắc.
//   • Hạn lưu bồn (giờ) theo mã bán thành phẩm (trước ở form Mã hàng) — áp cho mọi kho.
//   • Mục tiêu của dashboard Báo cáo NVL (22/11 — user: "mục tiêu để dạng config tự đặt"): ± % lệch NVL và % mẻ đạt, theo kho chế biến.
//   • Tab "Mẫu phiếu theo dõi" (14/11 khuya): ô · đơn vị · ngưỡng · bảng theo dõi của các phiếu theo dõi mẻ — một nút Lưu riêng của tab.
//   • 28/12 (user: "làm rõ cái nào là chung, cái nào là riêng"): tab "Chung" đổi tên "Vận hành" (nó khai RIÊNG từng kho); hàng dưới dải tab mang
//     nhãn phạm vi + ô chọn kho; từ hai kho chế biến mà chưa chọn thì bắt chọn, không tự lấy kho đầu danh sách.
//   • Tab "Cặp tỷ lệ" (28/12): gõ số mã gốc thì mã đích tự ra số lúc lập mẻ "QA nhập số". Chỉ hiện với người xem được công thức.
// Danh mục bồn vẫn ở trang Bồn (đó là danh mục, không phải cấu hình).
import { useEffect, useMemo, useRef, useState, useLayoutEffect } from 'react'
import { useLocation } from 'react-router-dom'
import type { AxiosError } from 'axios'
import { Save, X, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { Switch } from '@/components/ui/switch'
import { SettingsGroup, SettingRow } from '@/components/shared/SettingRow'
import { OwnChip, PickWarehouse, ScopeLead } from '@/components/shared/ScopeBadge'
import { confirmDialog } from '@/components/shared/ConfirmDialog'
import type { ScopeKey } from '@/config/settingScopes'
import { useAuthStore } from '@/stores/authStore'
import { useSharedEdit } from '@/hooks/useSharedEdit'
import { useGlobalScopeStore } from '@/stores/globalScopeStore'
import { useWmsFilterStore } from '@/stores/wmsFilterStore'
import { can, type ModulePermissions } from '@/config/permissions'
import { useProductionWarehouses, useProductionSettings, useSaveProductionSettings, defaultKitchen, useSemiFinishedSearch, useRecipes, recipeListOnly, canSeeRatios, SEMI_FINISHED_PLACEHOLDER, type NormMode, type ProductionSettings as Settings } from '@/api/productionHooks'
import { NoSemiFinishedHint } from '@/components/wms/production/NoSemiFinishedHint'
import { useMobileTabs } from '@/hooks/useMobileSurface'
import { usePageDraft } from '@/hooks/usePageDraft'
import { ProcessFormSettings } from '@/components/wms/production/ProcessFormSettings'
import { TankRouteSettings } from '@/components/wms/production/TankRouteSettings'
import { BtpRouteSettings } from '@/components/wms/production/BtpRouteSettings'
import { MaterialRatioSettings } from '@/components/wms/production/MaterialRatioSettings'
import { unitCode } from '@/utils/unitCode'
import { parseVnNumber, vnNumberInput } from '@/utils/vnNumber'

const GATE_OPTS = [
  { value: 'WARN',  label: 'Cảnh báo',   sub: 'cho rót, báo người đóng trang — ghi vào sổ bồn' },
  { value: 'BLOCK', label: 'Chặn',       sub: 'không rút được tới khi QA thả' },
  { value: 'OFF',   label: 'Không kiểm', sub: 'xưởng không giữ QA bán thành phẩm' },
] as const
const gateLabel = (v: string | null | undefined) => GATE_OPTS.find(o => o.value === v)?.label ?? '—'
const INHERIT = '__inherit__'
const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Không lưu được — thử lại'
type HoldRow = Settings['hold_hours'][number]
// 29/11: Quy trình bồn (sơ đồ kéo thả + loại bồn) · Quy trình theo mã (mã dịch + quy trình của từng mã BTP)
type TabKey = 'general' | 'forms' | 'routes' | 'btp' | 'ratio'
const TAB_SCOPE: Record<TabKey, ScopeKey> = { general: 'mes.general', forms: 'mes.forms', routes: 'mes.routes', btp: 'mes.btp', ratio: 'mes.ratio' }
const TABS: { key: TabKey; label: string }[] = [{ key: 'general', label: 'Vận hành' }, { key: 'forms', label: 'Mẫu phiếu theo dõi' },
  { key: 'routes', label: 'Quy trình bồn' }, { key: 'btp', label: 'Quy trình theo mã' }, { key: 'ratio', label: 'Cặp tỷ lệ' }]

export default function ProductionSettings() {
  const perms = useAuthStore(s => s.user)?.module_permissions as ModulePermissions | null ?? null
  const canConfigure = can(perms, 'production', 'configure')
  const sharedOk = useSharedEdit()   // mục dùng chung mọi kho chế biến: Toàn quốc hoặc giữ đủ các kho chế biến mới sửa (28/12)
  const canHold = canConfigure && sharedOk('mes.hold')
  const { data: { kitchens } } = useProductionWarehouses()
  // 25/11 (F4 rà soát MES): kho chế biến đang làm việc = bộ lọc chung của MES (Báo cáo NVL dùng cùng) — đổi Kho toàn cục cũng theo
  const fr = useWmsFilterStore(s => s.productionReport)
  const setFr = useWmsFilterStore(s => s.setProductionReport)
  const picked = kitchens.some(k => k.id === fr.warehouseId) ? fr.warehouseId : defaultKitchen(kitchens, fr.warehouseId || useGlobalScopeStore.getState().warehouseId, true)
  // kho ĐANG MỞ trên form: đổi kho (ô ở trang hoặc thanh trên) lúc đang sửa dở thì hỏi trước, Hủy thì trả ô chọn về kho cũ
  const [wh, setWh] = useState(picked)
  const dirtyRef = useRef(false)
  useLayoutEffect(() => {
    if (picked === wh) return
    if (!dirtyRef.current) { setWh(picked); return }
    void confirmDialog({ title: 'Bỏ thay đổi chưa lưu?', body: `Cài đặt của ${kitchens.find(k => k.id === wh)?.name ?? 'kho đang mở'} có thay đổi chưa lưu. Đổi kho thì phần đó sẽ mất.`, confirmLabel: 'Bỏ thay đổi', danger: true })
      .then(ok => { if (ok === null) setFr({ warehouseId: wh }); else setWh(picked) })
  }, [picked])   // eslint-disable-line react-hooks/exhaustive-deps
  const q = useProductionSettings(wh || undefined)
  const save = useSaveProductionSettings()
  const [err, setErr] = useState('')
  // mở từ cảnh báo "chưa có mẫu phiếu" ở trang mẻ ⇒ vào thẳng tab đó
  const asked = (useLocation().state as { tab?: string } | null)?.tab
  const [tab, setTab] = useState<TabKey>(TABS.find(t => t.key === asked)?.key ?? 'general')
  const permTabs = useMemo(() => TABS.filter(t => t.key !== 'ratio' || canSeeRatios(perms)), [perms])
  const tabs = useMobileTabs('/wms/production/settings', permTabs, tab, setTab)
  const byWh = tab === 'general' || tab === 'ratio'   // hai tab khai theo kho ⇒ hiện ô chọn kho
  const whName = kitchens.find(k => k.id === wh)?.name
  const mustPick = byWh && !wh && kitchens.length > 1

  // BẢN NHÁP — một nút Lưu cho cả trang
  const [gate, setGate] = useState('WARN')
  const [flow, setFlow] = useState(false)
  // chế độ định mức của kho (27/11 · 27/12 thêm "QA nhập số") — mẻ nhớ chế độ lúc lập
  const [norm, setNorm] = useState<NormMode>('FULL')
  // 27/12: phiếu mẻ đóng quá số giờ này thì ẩn với người không có quyền "Xem phiếu mẻ đã đóng"
  const [hideH, setHideH] = useState('12')
  const [blockRev, setBlockRev] = useState(false)   // 25/11: chặn hủy cấp NVL của ca đã chốt
  // mục tiêu dashboard Báo cáo NVL ('' = về mặc định 0,5 % / 95 %)
  const [devT, setDevT] = useState('')
  const [passT, setPassT] = useState('')
  const [typeGate, setTypeGate] = useState<Record<string, string | null>>({})
  const [hours, setHours] = useState<Record<string, string>>({})   // material_id → giờ ('' = gỡ hạn)
  const [added, setAdded] = useState<HoldRow[]>([])                // mã thêm mới, chưa lưu
  const server = q.data
  const stamp = server ? JSON.stringify(server) : ''
  // 25/11 (F8 rà soát MES): realtime làm mới (người khác sửa mã BTP / lưu cài đặt) mà mình đang sửa dở CÙNG kho ⇒ GIỮ bản nháp;
  // đổi kho hoặc vừa lưu xong ⇒ nạp lại từ server
  const appliedWh = useRef('')
  const forceApply = useRef(false)
  useEffect(() => {
    if (!server) return
    if (appliedWh.current === wh && dirtyRef.current && !forceApply.current) return
    appliedWh.current = wh; forceApply.current = false
    setGate(server.production_qa_gate)
    setFlow(server.mes_flow_gate)
    setNorm(server.mes_norm_mode)
    setHideH(String(server.mes_closed_hide_hours))
    setBlockRev(server.mes_block_reverse_closed)
    setDevT(server.mes_dev_target_pct == null ? '' : vnNumberInput(server.mes_dev_target_pct))
    setPassT(server.mes_pass_target_pct == null ? '' : vnNumberInput(server.mes_pass_target_pct))
    setTypeGate(Object.fromEntries(server.types.map(t => [t.type_code, t.production_qa_gate])))
    setHours(Object.fromEntries(server.hold_hours.map(m => [m.id, String(m.tank_hold_hours ?? '')])))
    setAdded([]); setErr('')
  }, [stamp])   // eslint-disable-line react-hooks/exhaustive-deps

  const rows = useMemo(() => [...(server?.hold_hours ?? []), ...added], [server, added])
  const hoursErr = (v: string) => (v.trim() === '' ? '' : /^\d+$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= 8760 ? '' : 'Số giờ nguyên từ 1 tới 8.760')
  const changes = useMemo(() => {
    if (!server) return null
    const types = server.types.filter(t => (typeGate[t.type_code] ?? null) !== t.production_qa_gate)
      .map(t => ({ type_code: t.type_code, production_qa_gate: typeGate[t.type_code] ?? null }))
    const hold = rows.map(m => ({ m, v: (hours[m.id] ?? '').trim() }))
      .filter(({ m, v }) => v !== String(m.tank_hold_hours ?? ''))
      .map(({ m, v }) => ({ material_id: m.id, tank_hold_hours: v === '' ? null : Number(v) }))
    const num = (v: string) => (v.trim() === '' ? null : parseVnNumber(v))
    const dv = num(devT), pv = num(passT)
    return { gate: gate !== server.production_qa_gate ? gate : undefined, flow: flow !== server.mes_flow_gate ? flow : undefined, norm: norm !== server.mes_norm_mode ? norm : undefined, hideH: Number(hideH) !== server.mes_closed_hide_hours ? Number(hideH) : undefined, blockRev: blockRev !== server.mes_block_reverse_closed ? blockRev : undefined, types, hold,
      dev: dv !== server.mes_dev_target_pct ? dv : undefined, pass: pv !== server.mes_pass_target_pct ? pv : undefined }
  }, [server, gate, flow, norm, hideH, blockRev, typeGate, hours, rows, devT, passT])
  const dirty = !!changes && (changes.gate !== undefined || changes.flow !== undefined || changes.norm !== undefined || changes.hideH !== undefined || changes.blockRev !== undefined || changes.types.length > 0 || changes.hold.length > 0
    || changes.dev !== undefined || changes.pass !== undefined)
  dirtyRef.current = dirty
  usePageDraft(dirty)
  const targetErr = (v: string, max: number) => {
    if (v.trim() === '') return ''
    const n = parseVnNumber(v)
    return n != null && n > 0 && n <= max ? '' : `Số lớn hơn 0, tối đa ${max}`
  }
  const hideErr = /^\d{1,4}$/.test(hideH.trim()) && Number(hideH) <= 8760 ? '' : 'Số giờ nguyên từ 0 tới 8.760'
  const invalid = !!hideErr || rows.some(m => hoursErr(hours[m.id] ?? '')) || !!targetErr(devT, 50) || !!targetErr(passT, 100)

  function onSave() {
    if (!changes || !wh) return
    setErr('')
    save.mutate({ warehouse_id: wh, production_qa_gate: changes.gate, mes_flow_gate: changes.flow, mes_norm_mode: changes.norm, mes_closed_hide_hours: changes.hideH, mes_block_reverse_closed: changes.blockRev, mes_dev_target_pct: changes.dev, mes_pass_target_pct: changes.pass, types: changes.types.length ? changes.types : undefined, hold_hours: changes.hold.length ? changes.hold : undefined },
      { onSuccess: () => { forceApply.current = true }, onError: e => setErr(apiMsg(e)) })
  }

  // chuyển sang CÓ định mức: báo trước số công thức đang dùng chưa có số lượng (lập mẻ bằng công thức đó sẽ bị chặn — user chốt 27/11)
  const { data: recipes = [] } = useRecipes(undefined, true, !!server && canConfigure)
  const listOnly = recipes.filter(recipeListOnly)

  // thêm mã bán thành phẩm vào bảng hạn lưu — tìm trên server
  const [matTerm, setMatTerm] = useState('')
  const [matPick, setMatPick] = useState('')
  // chỉ mã đã đánh dấu "Bán thành phẩm" ở Mã hàng (C117) — BE cũng chặn khai hạn cho mã khác
  const { found, isFetching, none: noBtp } = useSemiFinishedSearch(matTerm, canHold)
  const have = new Set(rows.map(r => r.id))
  const matOpts = found.filter(m => !have.has(m.id))
    .map(m => ({ value: m.id, label: m.material_code, sub: `${m.short_name ?? m.material_description ?? ''} · ${unitCode(m.base_unit)}` }))
  function addMat(id: string) {
    const m = found.find(x => x.id === id)
    if (!m) return
    setAdded(a => [...a, { id: m.id, material_code: m.material_code, short_name: m.short_name ?? null, category: m.category ?? null, base_unit: m.base_unit ?? null, tank_hold_hours: null }])
    setHours(h => ({ ...h, [m.id]: '' }))
    setMatPick('')
  }

  return (
    <div className="flex flex-col h-full sm:p-3">
      <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        <div className="border-b bg-white px-3 py-1.5 sm:py-2 shrink-0 sm:rounded-t-xl">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-semibold text-slate-700 shrink-0">Cài đặt MES</span>
            {/* 29/11: 4 tab — điện thoại dải tab cuộn ngang TRONG khung của nó (trước: 2 tab vừa màn; thêm tab làm cả trang tràn ngang) */}
            <div className="flex max-w-full min-w-0 overflow-x-auto rounded-lg border border-slate-200 text-xs font-medium">
              {tabs.map((t, i) => (
                <button key={t.key} type="button" onClick={() => setTab(t.key)}
                  className={`h-9 sm:h-7 px-3 whitespace-nowrap shrink-0 ${i > 0 ? 'border-l border-slate-200 ' : ''}${tab === t.key ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{t.label}</button>
              ))}
            </div>
          </div>
        </div>
        <div className="border-b bg-white px-3 py-1.5 shrink-0">
          <div className="flex flex-wrap items-center gap-2 sm:min-h-7" data-testid="mes-scope">
            <ScopeLead of={TAB_SCOPE[tab]} name={byWh && kitchens.length === 1 ? whName : undefined} />
            {byWh && kitchens.length > 1 && (
              <div className="flex-1 min-w-0 sm:flex-none sm:w-56">
                <SingleSelect value={wh} onChange={v => setFr({ warehouseId: v })} triggerClassName="h-9 sm:h-7" placeholder="Chọn kho chế biến"
                  options={kitchens.map(k => ({ value: k.id, label: k.name, sub: k.parent_name ? `thuộc ${k.parent_name}` : undefined }))} />
              </div>
            )}
            {tab === 'general' && canConfigure && (
              <Button className="ml-auto h-9 sm:h-7 text-xs shrink-0" disabled={!dirty || invalid || save.isPending} onClick={onSave}>
                <Save className="h-3.5 w-3.5 mr-1" />{save.isPending ? 'Đang lưu…' : 'Lưu'}
              </Button>
            )}
          </div>
        </div>
        <div className="flex-1 min-h-0 overflow-auto bg-slate-50 p-3 pb-20 lg:pb-4">
          {mustPick ? <PickWarehouse>Có {kitchens.length} kho chế biến, phần này mỗi kho khai một bản.</PickWarehouse>
            : tab === 'forms' ? <div className="max-w-6xl"><ProcessFormSettings canConfigure={canConfigure && sharedOk('mes.forms')} /></div>
            : tab === 'routes' ? <TankRouteSettings canConfigure={canConfigure && sharedOk('mes.routes')} />
            : tab === 'btp' ? <BtpRouteSettings canConfigure={canConfigure && sharedOk('mes.btp')} canDich={can(perms, 'production', 'manage_dich') && sharedOk('mes.btp')} />
            : tab === 'ratio' ? <MaterialRatioSettings warehouseId={wh} normMode={server?.mes_norm_mode} canEdit={can(perms, 'production', 'manage_recipe')} />
            : <div className="max-w-3xl space-y-3">
            {err && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{err}</div>}
            {q.isError && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{apiMsg(q.error)}</div>}
            {!kitchens.length && <p className="text-xs text-amber-700">Chưa có kho chế biến trong phạm vi — khai kho phụ nội bộ ở Cài đặt WMS → Kho → "Trực thuộc kho".</p>}
            {!canConfigure && !!kitchens.length && <p className="text-[11px] text-slate-500">Bạn chỉ có quyền xem — sửa cần quyền "Cài đặt MES".</p>}
            {q.isLoading && !!wh && <p className="text-xs text-slate-400">Đang tải…</p>}

            {server && (
              <SettingsGroup title="Đóng gói rút bán thành phẩm khỏi bồn" scope="mes.general" scopeName={whName}
                tip={<>Áp khi một trang Sổ đóng gói khai lượng rút từ bồn của kho chế biến này (lúc bấm Giờ kết thúc, và lúc sửa lượng rút sau đó).
                  Loại kho = loại của mã bán thành phẩm trong bồn. Cảnh báo được ghi vào sổ bồn.</>}>
                <SettingRow label="Bồn còn lô CHỜ QA"
                  tip={<>Bồn còn lô bán thành phẩm QA chưa kết luận mà trang sổ vẫn rút: <b>Cảnh báo</b> = cho rót, báo người đóng trang · <b>Chặn</b> = không rút được tới khi QA thả.</>}>
                  <SingleSelect value={gate} onChange={setGate} disabled={!canConfigure} triggerClassName="h-8" searchable={false} options={[...GATE_OPTS]} />
                </SettingRow>
                {server.types.map(t => {
                  const v = typeGate[t.type_code] ?? null
                  return (
                    <SettingRow key={t.type_code}
                      label={<>Riêng Loại kho <span className="font-mono">{t.type_code}</span>{v !== null && <OwnChip />}</>}
                      control={<div className="w-44 sm:w-56">
                        <SingleSelect value={v ?? INHERIT} onChange={x => setTypeGate(s => ({ ...s, [t.type_code]: x === INHERIT ? null : x }))}
                          disabled={!canConfigure} triggerClassName="h-8" searchable={false}
                          options={[{ value: INHERIT, label: `Theo kho (${gateLabel(gate)})` }, ...GATE_OPTS]} />
                      </div>} />
                  )
                })}
                <SettingRow label="Bồn có lô QA LOẠI"
                  tip={<>Luôn <b>chặn</b> rút cho đóng gói và chặn nạp thêm — không có công tắc. Muốn dùng lại lô (kể cả hạ cấp) thì QA phải đổi kết luận ở trang Bồn; không dùng được thì xả bỏ ở trang Bồn.</>} />
              </SettingsGroup>
            )}

            {server && (
              <SettingsGroup title="Luồng làm việc của mẻ" scope="mes.general" scopeName={whName}
                tip={<>Trưởng ca duyệt → QA duyệt → mở phiếu theo dõi → cấp nguyên liệu → in tem pallet của mẻ → quét tem tại bồn → nạp bồn → QA bồn → đóng phiếu. Tắt = như trước: các bước vẫn dùng được nhưng không chặn nhau.</>}>
                <SettingRow label="Định mức"
                  tip={<>{norm === 'LIST'
                    ? <><b>Chỉ danh sách mã</b>: công thức không có số lượng. QA <b>lập mẻ</b> theo phiếu chế biến giấy (lượng mẻ + danh sách mã), không qua hai bước duyệt. Lúc cấp, app chỉ chặn <b>mã ngoài danh sách</b>; đủ / thiếu đối chiếu tay với phiếu. Báo cáo không có số so định mức.</>
                    : norm === 'QA_QTY' ? <><b>QA nhập số</b>: QA <b>lập mẻ</b>, chọn công thức thì app hiện danh sách mã, QA nhập số lượng từng mã rồi lưu (không qua hai bước duyệt). Đó là số phải cấp: <b>cấp vượt bị chặn</b>, cấp thiếu thì <b>chưa nạp bồn được</b>. Báo cáo so thực cấp với số QA nhập.</>
                    : <><b>Có số lượng</b> (như hiện nay): trưởng ca mở mẻ, phiếu nguyên liệu có số lượng theo công thức, hai bước duyệt, app tính đủ / thiếu / lệch.</>}
                    {' '}Đổi chế độ chỉ áp cho mẻ lập sau đó — mẻ đang chạy đi hết theo chế độ cũ.
                    {norm === 'FULL' && listOnly.length > 0 && <span className="block mt-1 text-amber-700" data-testid="list-only-warn">
                      {listOnly.length} công thức đang dùng chưa có số lượng ({listOnly.slice(0, 4).map(r => `${r.material?.material_code ?? ''} "${r.name}"`).join(', ')}{listOnly.length > 4 ? '…' : ''}) — kho có định mức không lập mẻ được bằng các công thức này: điền số lượng ở Định mức.</span>}</>}>
                  <div className="flex rounded-lg border border-slate-200 overflow-hidden text-xs font-medium" role="radiogroup" aria-label="Định mức" data-testid="norm-mode">
                    {([['FULL', 'Có số lượng'], ['QA_QTY', 'QA nhập số'], ['LIST', 'Chỉ danh sách mã']] as const).map(([v, label], i) => (
                      <button key={v} type="button" role="radio" aria-checked={norm === v} data-mode={v} disabled={!canConfigure} onClick={() => setNorm(v)}
                        className={`h-9 sm:h-7 flex-1 px-2 whitespace-nowrap ${i > 0 ? 'border-l border-slate-200 ' : ''}${norm === v ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-50'} disabled:opacity-60`}>{label}</button>
                    ))}
                  </div>
                </SettingRow>
                <SettingRow label="Chặn theo từng bước"
                  tip={<>Bật: phiếu của mẻ chưa đủ hai bước duyệt (mẻ do QA lập: lập là đã duyệt) hoặc chưa mở phiếu theo dõi thì <b>chưa cấp nguyên liệu</b>; <b>chưa nạp bồn</b> khi còn nguyên liệu cấp thiếu (mẻ không định mức: còn mã chưa cấp lần nào) hoặc chưa quét đủ tem pallet của mẻ tại đúng bồn; phiếu theo dõi đóng sau QA bồn khi đã ghi đủ ô bắt buộc.</>}
                  control={<Switch checked={flow} onCheckedChange={setFlow} disabled={!canConfigure} aria-label="Chặn theo từng bước" />} />
                <SettingRow label="Chặn hủy cấp của ca đã chốt"
                  tip={<>Bật: lần cấp NVL thuộc một ca <b>đã chốt</b> thì không hủy cấp được nữa — lúc đó NVL thường đã dùng / mất, hoàn về tồn là tồn ảo; chênh lệch xử lý bằng kiểm kê / điều chỉnh tồn. Tắt: vẫn hủy được, lượng hoàn hiện ở cột <b>Hoàn từ ca trước</b> của ca đang mở.</>}
                  control={<Switch checked={blockRev} onCheckedChange={setBlockRev} disabled={!canConfigure} aria-label="Chặn hủy cấp của ca đã chốt" />} />
              </SettingsGroup>
            )}

            {server && (
              <SettingsGroup title="Bảo mật phiếu mẻ" scope="mes.general" scopeName={whName}
                tip={<>Mẻ đang chạy: chỉ người cấp, lập, duyệt, sửa phiếu thấy mã + số lượng nguyên liệu; người chỉ xem MES thấy mẻ, bồn, bước. Phiếu vừa đóng: mã + số lượng ẩn ngay.
                  Quyền <b>Xem phiếu mẻ đã đóng</b> và <b>Xem công thức</b> giao ở Quản lý người dùng → Chức danh. Người có quyền mở phiếu đã đóng thì app ghi nhật ký.</>}>
                <SettingRow label="Ẩn hẳn phiếu đã đóng sau"
                  desc={hideErr ? <span className="text-red-600">{hideErr}</span> : undefined}
                  tip={<>Tính từ lúc đóng phiếu (hoặc hủy mẻ). Quá số giờ này, người không có quyền "Xem phiếu mẻ đã đóng" không còn thấy phiếu trong danh sách, mở bằng link cũ cũng bị chặn. <b>0</b> = ẩn ngay khi đóng.</>}
                  control={<>
                    <Input value={hideH} onChange={e => setHideH(e.target.value.replace(/\D/g, '').slice(0, 4))} disabled={!canConfigure} inputMode="numeric"
                      className="h-8 w-20 text-xs text-right tabular-nums" aria-label="Ẩn phiếu mẻ đã đóng sau (giờ)" data-testid="closed-hide-hours" />
                    <span className="text-[11px] text-slate-500">giờ</span>
                  </>} />
              </SettingsGroup>
            )}

            {server && (
              <SettingsGroup title="Mục tiêu Báo cáo NVL" scope="mes.general" scopeName={whName}
                tip={<>Dùng ở tab Tổng quan của Báo cáo NVL: dải mục tiêu trên biểu đồ, màu của số lệch (trong mức xanh · tới 2 lần mục tiêu vàng · hơn nữa đỏ)
                  và màu của % mẻ đạt. Để trống = mặc định.</>}>
                <SettingRow label="Lệch NVL cho phép"
                  desc={targetErr(devT, 50) ? <span className="text-red-600">{targetErr(devT, 50)}</span> : undefined} tip="Lệch so định mức gốc (theo KG) trong khoảng ± này là đạt. Trống = ±0,5%."
                  control={<>
                    <span className="text-[11px] text-slate-500">±</span>
                    <Input value={devT} onChange={e => setDevT(e.target.value)} disabled={!canConfigure} inputMode="decimal" placeholder="0,5"
                      className="h-8 w-20 text-xs text-right tabular-nums" aria-label="Mục tiêu lệch NVL (%)" />
                    <span className="text-[11px] text-slate-500">%</span>
                  </>} />
                <SettingRow label="Mẻ đạt định mức"
                  desc={targetErr(passT, 100) ? <span className="text-red-600">{targetErr(passT, 100)}</span> : undefined} tip="Tỷ lệ mẻ không có NVL nào lệch ngoài mức cho phép. Trống = 95%."
                  control={<>
                    <span className="text-[11px] text-slate-500">≥</span>
                    <Input value={passT} onChange={e => setPassT(e.target.value)} disabled={!canConfigure} inputMode="decimal" placeholder="95"
                      className="h-8 w-20 text-xs text-right tabular-nums" aria-label="Mục tiêu % mẻ đạt" />
                    <span className="text-[11px] text-slate-500">%</span>
                  </>} />
              </SettingsGroup>
            )}

            {server && (
              <SettingsGroup title="Hạn lưu bồn theo mã bán thành phẩm" scope="mes.hold"
                tip={<>Số giờ một mẻ được nằm trong bồn kể từ lúc nạp. Quá hạn <b>chỉ cảnh báo</b> khi rút cho đóng gói và tô đỏ ở trang Bồn — không chặn.
                  Áp cho mọi kho. Mã không có trong bảng = không giới hạn.</>}>
                {!rows.length && <p className="py-2 text-[11px] text-slate-400">Chưa mã nào khai hạn lưu bồn — mọi mã đang không giới hạn.</p>}
                {rows.map(m => {
                  const v = hours[m.id] ?? ''
                  const e = hoursErr(v)
                  return (
                    <SettingRow key={m.id}
                      label={<><span className="font-mono">{m.material_code}</span> <span className="font-normal text-slate-600 truncate">{m.short_name ?? ''}</span></>}
                      desc={e ? <span className="text-red-600">{e}</span> : v.trim() === '' ? <span className="text-amber-700">Để trống = không giới hạn{m.tank_hold_hours != null ? ' (sẽ gỡ hạn khi Lưu)' : ''}</span> : undefined}
                      control={<>
                        <Input value={v} onChange={ev => setHours(h => ({ ...h, [m.id]: ev.target.value }))} disabled={!canHold}
                          inputMode="numeric" placeholder="∞" className="h-8 w-20 text-xs text-right tabular-nums" aria-label={`Hạn lưu bồn của ${m.material_code} (giờ)`} />
                        <span className="text-[11px] text-slate-500">giờ</span>
                        {canHold && (
                          <button type="button" className="touch-target inline-flex items-center justify-center rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600"
                            title="Gỡ hạn lưu của mã này" onClick={() => setHours(h => ({ ...h, [m.id]: '' }))}><X className="h-3.5 w-3.5" /></button>
                        )}
                      </>} />
                  )
                })}
                {canHold && (
                  <SettingRow label={<><Plus className="h-3.5 w-3.5 text-slate-400" />Thêm mã bán thành phẩm</>}>
                    <SingleSelect value={matPick} onChange={addMat} serverSearch onSearchChange={setMatTerm} loading={isFetching} selectedLabel={undefined}
                      triggerClassName="h-8" placeholder={SEMI_FINISHED_PLACEHOLDER} options={matOpts} />
                    {noBtp && <NoSemiFinishedHint />}
                  </SettingRow>
                )}
              </SettingsGroup>
            )}
          </div>}
        </div>
      </div>
    </div>
  )
}
