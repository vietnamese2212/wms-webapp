// TRANG "CÀI ĐẶT MES" (14/11/2026 tối — user: "setting nào liên quan thì chuyển sang Cài đặt MES").
//   • Tab "Vận hành" và "Cặp tỷ lệ" đi HAI TẦNG, cùng cách làm với Dòng xe (Cài đặt TMS) và Mục tiêu KPI (28/12 — user: "Chung trước, rồi mới tới
//     kho sau chứ, nếu muốn theo từng kho thì filter mà setting"): mở trang là bản CHUNG mọi kho chế biến; chọn kho ở ô lọc "Cấu hình" thì khai
//     riêng TỪNG Ô, ô nào không khai đi theo Chung và in luôn giá trị đang theo. Đổi bản Chung là mọi kho chưa khai riêng ô đó đổi theo.
//   • Bảy ô Vận hành: rút bồn còn lô chờ QA · định mức · chặn theo từng bước · chặn hủy cấp · ẩn phiếu mẻ đã đóng · hai mục tiêu Báo cáo NVL.
//     Riêng kho có thêm công tắc rút bồn theo từng Loại kho; bản Chung có thêm hạn lưu bồn theo mã bán thành phẩm. Lô QA LOẠI luôn chặn.
//   • Tab "Mẫu phiếu theo dõi" (14/11 khuya) và "Quy trình theo mã" (29/11): dùng chung mọi kho, một nút Lưu riêng của tab.
//   • Tab "Cặp tỷ lệ" chỉ hiện với người xem được công thức.
// Danh mục bồn, loại bồn và QUY TRÌNH BỒN ở trang Bồn (28/12 — user: "chuyển quy trình bồn sang module bồn, tạo 1 tab riêng").
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import type { AxiosError } from 'axios'
import { Save, X, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SingleSelect, type SingleSelectOption } from '@/components/shared/SingleSelect'
import { Switch } from '@/components/ui/switch'
import { FilterBar, FilterSheetButton, type FilterDef } from '@/components/shared/FilterBar'
import { SettingsGroup, SettingRow } from '@/components/shared/SettingRow'
import { OwnChip, ScopeLead } from '@/components/shared/ScopeBadge'
import { confirmDialog } from '@/components/shared/ConfirmDialog'
import type { ScopeKey } from '@/config/settingScopes'
import { useAuthStore } from '@/stores/authStore'
import { useSharedEdit } from '@/hooks/useSharedEdit'
import { useScopedWarehouses } from '@/hooks/useUserScope'
import { useGlobalScopeStore } from '@/stores/globalScopeStore'
import { can, type ModulePermissions } from '@/config/permissions'
import { useProductionWarehouses, useProductionSettings, useSaveProductionSettings, useSemiFinishedSearch, useRecipes, recipeListOnly, canSeeRatios, SEMI_FINISHED_PLACEHOLDER, type MesSettingKey, type ProductionSettings as Settings } from '@/api/productionHooks'
import { NoSemiFinishedHint } from '@/components/wms/production/NoSemiFinishedHint'
import { useMobileTabs } from '@/hooks/useMobileSurface'
import { usePageDraft } from '@/hooks/usePageDraft'
import { ProcessFormSettings } from '@/components/wms/production/ProcessFormSettings'
import { BtpRouteSettings } from '@/components/wms/production/BtpRouteSettings'
import { MaterialRatioSettings } from '@/components/wms/production/MaterialRatioSettings'
import { mesDraftOf, mesDraftChanges, mesText, type MesDraft } from '@/utils/mesSettingsDraft'
import { levelFromTopBar, settingsLevel } from '@/utils/settingsWarehouse'
import { unitCode } from '@/utils/unitCode'
import { parseVnNumber } from '@/utils/vnNumber'

const GATE_OPTS = [
  { value: 'WARN',  label: 'Cảnh báo',   sub: 'cho rót, báo người đóng trang — ghi vào sổ bồn' },
  { value: 'BLOCK', label: 'Chặn',       sub: 'không rút được tới khi QA thả' },
  { value: 'OFF',   label: 'Không kiểm', sub: 'xưởng không giữ QA bán thành phẩm' },
]
const NORM_OPTS = [{ value: 'FULL', label: 'Có số lượng' }, { value: 'QA_QTY', label: 'QA nhập số' }, { value: 'LIST', label: 'Chỉ danh sách mã' }]
const ON_OFF = [{ value: 'on', label: 'Bật' }, { value: 'off', label: 'Tắt' }]
const labelIn = (opts: SingleSelectOption[], v: string) => opts.find(o => o.value === v)?.label ?? '—'
const INHERIT = '__inherit__'
const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Không lưu được — thử lại'
type HoldRow = Settings['hold_hours'][number]
type TabKey = 'general' | 'forms' | 'btp' | 'ratio'
/** Nhãn phạm vi của tab: [bản chung, bản của kho đang chọn] */
const TAB_SCOPE: Record<TabKey, [ScopeKey, ScopeKey?]> = { general: ['mes.common', 'mes.general'], forms: ['mes.forms'], btp: ['mes.btp'], ratio: ['mes.ratio', 'mes.ratioWh'] }
const TABS: { key: TabKey; label: string }[] = [{ key: 'general', label: 'Vận hành' }, { key: 'forms', label: 'Mẫu phiếu theo dõi' }, { key: 'btp', label: 'Quy trình theo mã' }, { key: 'ratio', label: 'Cặp tỷ lệ' }]

export default function ProductionSettings() {
  const perms = useAuthStore(s => s.user)?.module_permissions as ModulePermissions | null ?? null
  const canConfigure = can(perms, 'production', 'configure')
  const sharedOk = useSharedEdit()   // mục dùng chung mọi kho chế biến: Toàn quốc hoặc giữ đủ các kho chế biến mới sửa (28/12)
  const { data: { kitchens } } = useProductionWarehouses()
  const save = useSaveProductionSettings()
  const [err, setErr] = useState('')
  // mở từ cảnh báo "chưa có mẫu phiếu" ở trang mẻ ⇒ vào thẳng tab đó
  const asked = (useLocation().state as { tab?: string } | null)?.tab
  const [tab, setTab] = useState<TabKey>(TABS.find(t => t.key === asked)?.key ?? 'general')
  const permTabs = useMemo(() => TABS.filter(t => t.key !== 'ratio' || canSeeRatios(perms)), [perms])
  const tabs = useMobileTabs('/wms/production/settings', permTabs, tab, setTab)
  const twoLevel = !!TAB_SCOPE[tab][1]

  // ĐANG CÀI BẢN NÀO: '' = bản Chung · id = một kho chế biến. Hai tab hai tầng dùng chung một lựa chọn.
  const [chosen, setChosen] = useState<string | null>(null)
  const wh = settingsLevel(kitchens, chosen, sharedOk('mes.common'))
  const whName = kitchens.find(k => k.id === wh)?.name
  const canEdit = canConfigure && (!!wh || sharedOk('mes.common'))
  const canHold = canConfigure && sharedOk('mes.hold')
  const q = useProductionSettings(wh)
  const dirtyRef = useRef(false)
  async function choose(id: string) {
    if (id === wh) return
    if (dirtyRef.current && (await confirmDialog({ title: 'Bỏ thay đổi chưa lưu?', body: `Cài đặt của ${whName ?? 'bản dùng chung'} có thay đổi chưa lưu. Đổi sang bản khác thì phần đó sẽ mất.`, confirmLabel: 'Bỏ thay đổi', danger: true })) === null) return
    setChosen(id)
  }
  // đổi Kho ở thanh trên trong lúc đang mở trang thì đổi theo (luật ở levelFromTopBar)
  const topChoices = useScopedWarehouses(true).data.length
  const globalWh = useGlobalScopeStore(s => s.warehouseId) ?? ''
  const lastGlobal = useRef(globalWh)
  useEffect(() => {
    if (lastGlobal.current === globalWh) return
    lastGlobal.current = globalWh
    const next = levelFromTopBar(kitchens, globalWh, topChoices)
    if (next !== null) void choose(next)
  }, [globalWh]) // eslint-disable-line react-hooks/exhaustive-deps

  // BẢN NHÁP — một nút Lưu cho cả tab. Ô để trống ở bản của kho = theo Chung (utils/mesSettingsDraft)
  const [d, setD] = useState<MesDraft>(() => mesDraftOf(null))
  const put = (k: MesSettingKey, v: string) => setD(s => ({ ...s, [k]: v }))
  const [typeGate, setTypeGate] = useState<Record<string, string | null>>({})
  const [hours, setHours] = useState<Record<string, string>>({})   // material_id → giờ ('' = gỡ hạn)
  const [added, setAdded] = useState<HoldRow[]>([])                // mã thêm mới, chưa lưu
  const server = q.data
  const stamp = server ? JSON.stringify(server) : ''
  // 25/11 (F8 rà soát MES): realtime làm mới (người khác sửa mã BTP / lưu cài đặt) mà mình đang sửa dở CÙNG bản ⇒ GIỮ bản nháp;
  // đổi bản hoặc vừa lưu xong ⇒ nạp lại từ server
  const applied = useRef<string | null>(null)
  const forceApply = useRef(false)
  useEffect(() => {
    if (!server) return
    if (applied.current === wh && dirtyRef.current && !forceApply.current) return
    applied.current = wh; forceApply.current = false
    setD(mesDraftOf(server))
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
    return { ...mesDraftChanges(server, d), types, hold }
  }, [server, d, typeGate, hours, rows])
  const dirty = !!changes && (Object.keys(changes.set).length > 0 || changes.inherit.length > 0 || changes.types.length > 0 || changes.hold.length > 0)
  dirtyRef.current = dirty
  usePageDraft(dirty)
  const targetErr = (v: string, max: number) => {
    if (v.trim() === '') return ''
    const n = parseVnNumber(v)
    return n != null && n > 0 && n <= max ? '' : `Số lớn hơn 0, tối đa ${max}`
  }
  const hideH = d.mes_closed_hide_hours.trim()
  const hideErr = (wh && hideH === '') || (/^\d{1,4}$/.test(hideH) && Number(hideH) <= 8760) ? '' : 'Số giờ nguyên từ 0 tới 8.760'
  const devErr = targetErr(d.mes_dev_target_pct, 50), passErr = targetErr(d.mes_pass_target_pct, 100)
  const invalid = !!hideErr || !!devErr || !!passErr || rows.some(m => hoursErr(hours[m.id] ?? ''))

  function onSave() {
    if (!changes) return
    setErr('')
    save.mutate({ warehouse_id: wh || null, ...changes.set, inherit: changes.inherit.length ? changes.inherit : undefined,
      types: changes.types.length ? changes.types : undefined, hold_hours: changes.hold.length ? changes.hold : undefined },
      { onSuccess: () => { forceApply.current = true }, onError: e => setErr(apiMsg(e)) })
  }

  /** giá trị Chung của ô (chữ như trong bản nháp) — chỉ có ở bản của kho */
  const common = (k: MesSettingKey) => (server?.common ? mesText(server.common[k]) : '')
  /** giá trị ĐANG ÁP theo bản nháp: ô kho để trống thì lấy của Chung */
  const eff = (k: MesSettingKey) => d[k] || common(k)
  const own = (k: MesSettingKey) => (wh && d[k] !== '' ? <OwnChip /> : null)
  /** bản Chung: kho nào đang khai riêng ô này (sửa Chung không đổi kho đó) */
  const ownBy = (k: MesSettingKey) => {
    const by = wh ? [] : kitchens.filter(x => x.mes_own_keys.includes(k))
    return by.length ? <span className="ml-1 inline-block whitespace-nowrap rounded bg-sky-50 px-1 text-[10px] font-medium text-sky-700" title={`Khai riêng, không đổi theo bản chung: ${by.map(x => x.name).join(', ')}`} data-own-by={k}>{by.length} kho riêng</span> : null
  }
  const mark = (k: MesSettingKey, text: string) => <span className="min-w-0">{text}{own(k)}{ownBy(k)}</span>   // một khối chữ: nhãn chảy theo dòng, không ép tên thành cột hẹp ở 360
  /** ô chọn của bản KHO: dòng đầu là "Theo chung (đang là gì)" */
  const levelSelect = (k: MesSettingKey, opts: SingleSelectOption[]) => (
    <div className="w-44 sm:w-56" data-testid={`level-${k}`}>
      <SingleSelect value={d[k] || INHERIT} onChange={v => put(k, v === INHERIT ? '' : v)} disabled={!canEdit} triggerClassName="h-8" searchable={false}
        options={[{ value: INHERIT, label: `Theo chung (${labelIn(opts, common(k))})` }, ...opts]} />
    </div>
  )
  const onOff = (k: MesSettingKey, label: string) => (wh ? levelSelect(k, ON_OFF)
    : <Switch checked={d[k] === 'on'} onCheckedChange={v => put(k, v ? 'on' : 'off')} disabled={!canEdit} aria-label={label} />)
  const phNum = (k: MesSettingKey, base: string) => (wh ? `Chung: ${common(k) || base}` : base)

  // chuyển sang CÓ định mức: báo trước số công thức đang dùng chưa có số lượng (lập mẻ bằng công thức đó sẽ bị chặn — user chốt 27/11)
  const { data: recipes = [] } = useRecipes(undefined, true, !!server && canConfigure)
  const listOnly = recipes.filter(recipeListOnly)
  const norm = eff('mes_norm_mode')

  // thêm mã bán thành phẩm vào bảng hạn lưu — tìm trên server
  const [matTerm, setMatTerm] = useState('')
  const [matPick, setMatPick] = useState('')
  // chỉ mã đã đánh dấu "Bán thành phẩm" ở Mã hàng (C117) — BE cũng chặn khai hạn cho mã khác
  const { found, isFetching, none: noBtp } = useSemiFinishedSearch(matTerm, canHold && !wh)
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

  const defs: FilterDef[] = [{ key: 'wh', label: 'Cấu hình', type: 'single', pinned: true, allLabel: 'Dùng chung mọi kho', value: wh, onChange: v => void choose(v),
    options: kitchens.map(k => ({ value: k.id, label: k.name, sub: k.parent_name ? `thuộc ${k.parent_name}` : undefined })) }]
  const [sharedScope, whScope] = TAB_SCOPE[tab]
  return (
    <div className="flex flex-col h-full sm:p-3">
      <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        <div className="border-b bg-white px-3 py-1.5 sm:py-2 shrink-0 sm:rounded-t-xl">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-semibold text-slate-700 shrink-0">Cài đặt MES</span>
            {/* điện thoại: dải tab cuộn ngang TRONG khung của nó, không làm cả trang tràn ngang */}
            <div className="flex max-w-full min-w-0 overflow-x-auto rounded-lg border border-slate-200 text-xs font-medium">
              {tabs.map((t, i) => (
                <button key={t.key} type="button" onClick={() => setTab(t.key)}
                  className={`h-9 sm:h-7 px-3 whitespace-nowrap shrink-0 ${i > 0 ? 'border-l border-slate-200 ' : ''}${tab === t.key ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{t.label}</button>
              ))}
            </div>
          </div>
        </div>
        <div className="border-b bg-white px-3 py-1.5 shrink-0">
          <div className="flex flex-wrap items-center gap-2 sm:min-h-7" data-testid="mes-scope" data-level={twoLevel ? wh || 'common' : undefined}>
            <ScopeLead of={twoLevel && wh && whScope ? whScope : sharedScope} name={twoLevel ? whName : undefined} />
            {twoLevel && <>
              <div className="hidden sm:flex flex-1 min-w-0"><FilterBar defs={defs} /></div>
              <FilterSheetButton defs={defs} className="sm:hidden" />
            </>}
            {tab === 'general' && canEdit && (
              <Button className="ml-auto h-9 sm:h-7 text-xs shrink-0" disabled={!dirty || invalid || save.isPending} onClick={onSave}>
                <Save className="h-3.5 w-3.5 mr-1" />{save.isPending ? 'Đang lưu…' : 'Lưu'}
              </Button>
            )}
          </div>
        </div>
        <div className="flex-1 min-h-0 overflow-auto bg-slate-50 p-3 pb-20 lg:pb-4">
          {tab === 'forms' ? <div className="max-w-6xl"><ProcessFormSettings canConfigure={canConfigure && sharedOk('mes.forms')} /></div>
            : tab === 'btp' ? <BtpRouteSettings canConfigure={canConfigure && sharedOk('mes.btp')} canDich={can(perms, 'production', 'manage_dich') && sharedOk('mes.btp')} />
            : tab === 'ratio' ? <MaterialRatioSettings key={wh} warehouseId={wh} warehouseName={whName} canEdit={can(perms, 'production', 'manage_recipe') && (!!wh || sharedOk('mes.ratio'))}
                used={wh ? server?.mes_norm_mode === 'QA_QTY' : !kitchens.length || kitchens.some(k => k.mes_norm_mode === 'QA_QTY')} />
            : <div className="max-w-3xl space-y-3">
            {err && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{err}</div>}
            {q.isError && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{apiMsg(q.error)}</div>}
            {!kitchens.length && <p className="text-xs text-amber-700">Chưa có kho chế biến trong phạm vi — khai kho phụ nội bộ ở Cài đặt WMS → Kho → "Trực thuộc kho".</p>}
            {!canConfigure && <p className="text-[11px] text-slate-500">Bạn chỉ có quyền xem — sửa cần quyền "Cài đặt MES".</p>}
            {q.isLoading && <p className="text-xs text-slate-400">Đang tải…</p>}

            {server && (
              <SettingsGroup title="Đóng gói rút bán thành phẩm khỏi bồn"
                tip={<>Áp khi một trang Sổ đóng gói khai lượng rút từ bồn của kho chế biến (lúc bấm Giờ kết thúc, và lúc sửa lượng rút sau đó).
                  Cảnh báo được ghi vào sổ bồn. Một Loại kho cần luật khác thì chọn kho ở ô "Cấu hình" rồi khai (Loại kho = loại của mã bán thành phẩm trong bồn).</>}>
                <SettingRow label={mark('production_qa_gate', 'Bồn còn lô CHỜ QA')}
                  tip={<>Bồn còn lô bán thành phẩm QA chưa kết luận mà trang sổ vẫn rút: <b>Cảnh báo</b> = cho rót, báo người đóng trang · <b>Chặn</b> = không rút được tới khi QA thả.</>}
                  control={wh ? levelSelect('production_qa_gate', GATE_OPTS) : (
                    <div className="w-36 sm:w-56"><SingleSelect value={d.production_qa_gate} onChange={v => put('production_qa_gate', v)} disabled={!canEdit} triggerClassName="h-8" searchable={false} options={GATE_OPTS} /></div>
                  )} />
                {server.types.map(t => {
                  const v = typeGate[t.type_code] ?? null
                  return (
                    <SettingRow key={t.type_code}
                      label={<>Riêng Loại kho <span className="font-mono">{t.type_code}</span>{v !== null && <OwnChip />}</>}
                      control={<div className="w-44 sm:w-56">
                        <SingleSelect value={v ?? INHERIT} onChange={x => setTypeGate(s => ({ ...s, [t.type_code]: x === INHERIT ? null : x }))}
                          disabled={!canEdit} triggerClassName="h-8" searchable={false}
                          options={[{ value: INHERIT, label: `Theo kho (${labelIn(GATE_OPTS, eff('production_qa_gate'))})` }, ...GATE_OPTS]} />
                      </div>} />
                  )
                })}
                <SettingRow label="Bồn có lô QA LOẠI"
                  tip={<>Luôn <b>chặn</b> rút cho đóng gói và chặn nạp thêm — không có công tắc. Muốn dùng lại lô (kể cả hạ cấp) thì QA phải đổi kết luận ở trang Bồn; không dùng được thì xả bỏ ở trang Bồn.</>} />
              </SettingsGroup>
            )}

            {server && (
              <SettingsGroup title="Luồng làm việc của mẻ"
                tip={<>Trưởng ca duyệt → QA duyệt → mở phiếu theo dõi → cấp nguyên liệu → in tem pallet của mẻ → quét tem tại bồn → nạp bồn → QA bồn → đóng phiếu. Tắt = như trước: các bước vẫn dùng được nhưng không chặn nhau.</>}>
                <SettingRow label={mark('mes_norm_mode', 'Định mức')}
                  tip={<>{norm === 'LIST'
                    ? <><b>Chỉ danh sách mã</b>: công thức không có số lượng. QA <b>lập mẻ</b> theo phiếu chế biến giấy (lượng mẻ + danh sách mã), không qua hai bước duyệt. Lúc cấp, app chỉ chặn <b>mã ngoài danh sách</b>; đủ / thiếu đối chiếu tay với phiếu. Báo cáo không có số so định mức.</>
                    : norm === 'QA_QTY' ? <><b>QA nhập số</b>: QA <b>lập mẻ</b>, chọn công thức thì app hiện danh sách mã, QA nhập số lượng từng mã rồi lưu (không qua hai bước duyệt). Đó là số phải cấp: <b>cấp vượt bị chặn</b>, cấp thiếu thì <b>chưa nạp bồn được</b>. Báo cáo so thực cấp với số QA nhập.</>
                    : <><b>Có số lượng</b> (như hiện nay): trưởng ca mở mẻ, phiếu nguyên liệu có số lượng theo công thức, hai bước duyệt, app tính đủ / thiếu / lệch.</>}
                    {' '}Đổi chế độ chỉ áp cho mẻ lập sau đó — mẻ đang chạy đi hết theo chế độ cũ.
                    {norm === 'FULL' && listOnly.length > 0 && <span className="block mt-1 text-amber-700" data-testid="list-only-warn">
                      {listOnly.length} công thức đang dùng chưa có số lượng ({listOnly.slice(0, 4).map(r => `${r.material?.material_code ?? ''} "${r.name}"`).join(', ')}{listOnly.length > 4 ? '…' : ''}) — kho có định mức không lập mẻ được bằng các công thức này: điền số lượng ở Định mức.</span>}</>}
                  control={wh ? levelSelect('mes_norm_mode', NORM_OPTS) : undefined}>
                  {wh ? undefined : (
                    <div className="flex rounded-lg border border-slate-200 overflow-hidden text-xs font-medium" role="radiogroup" aria-label="Định mức" data-testid="norm-mode">
                      {NORM_OPTS.map(({ value: v, label }, i) => (
                        <button key={v} type="button" role="radio" aria-checked={norm === v} data-mode={v} disabled={!canEdit} onClick={() => put('mes_norm_mode', v)}
                          className={`h-9 sm:h-7 flex-1 px-2 whitespace-nowrap ${i > 0 ? 'border-l border-slate-200 ' : ''}${norm === v ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-50'} disabled:opacity-60`}>{label}</button>
                      ))}
                    </div>
                  )}
                </SettingRow>
                <SettingRow label={mark('mes_flow_gate', 'Chặn theo từng bước')}
                  tip={<>Bật: phiếu của mẻ chưa đủ hai bước duyệt (mẻ do QA lập: lập là đã duyệt) hoặc chưa mở phiếu theo dõi thì <b>chưa cấp nguyên liệu</b>; <b>chưa nạp bồn</b> khi còn nguyên liệu cấp thiếu (mẻ không định mức: còn mã chưa cấp lần nào) hoặc chưa quét đủ tem pallet của mẻ tại đúng bồn; phiếu theo dõi đóng sau QA bồn khi đã ghi đủ ô bắt buộc.</>}
                  control={onOff('mes_flow_gate', 'Chặn theo từng bước')} />
                <SettingRow label={mark('mes_block_reverse_closed', 'Chặn hủy cấp của ca đã chốt')}
                  tip={<>Bật: lần cấp NVL thuộc một ca <b>đã chốt</b> thì không hủy cấp được nữa — lúc đó NVL thường đã dùng / mất, hoàn về tồn là tồn ảo; chênh lệch xử lý bằng kiểm kê / điều chỉnh tồn. Tắt: vẫn hủy được, lượng hoàn hiện ở cột <b>Hoàn từ ca trước</b> của ca đang mở.</>}
                  control={onOff('mes_block_reverse_closed', 'Chặn hủy cấp của ca đã chốt')} />
              </SettingsGroup>
            )}

            {server && (
              <SettingsGroup title="Bảo mật phiếu mẻ"
                tip={<>Mẻ đang chạy: chỉ người cấp, lập, duyệt, sửa phiếu thấy mã + số lượng nguyên liệu; người chỉ xem MES thấy mẻ, bồn, bước. Phiếu vừa đóng: mã + số lượng ẩn ngay.
                  Quyền <b>Xem phiếu mẻ đã đóng</b> và <b>Xem công thức</b> giao ở Quản lý người dùng → Chức danh. Người có quyền mở phiếu đã đóng thì app ghi nhật ký.</>}>
                <SettingRow label={mark('mes_closed_hide_hours', 'Ẩn hẳn phiếu đã đóng sau')}
                  desc={hideErr ? <span className="text-red-600">{hideErr}</span> : undefined}
                  tip={<>Tính từ lúc đóng phiếu (hoặc hủy mẻ). Quá số giờ này, người không có quyền "Xem phiếu mẻ đã đóng" không còn thấy phiếu trong danh sách, mở bằng link cũ cũng bị chặn. <b>0</b> = ẩn ngay khi đóng.</>}
                  control={<>
                    <Input value={d.mes_closed_hide_hours} onChange={e => put('mes_closed_hide_hours', e.target.value.replace(/\D/g, '').slice(0, 4))} disabled={!canEdit} inputMode="numeric" placeholder={phNum('mes_closed_hide_hours', '')}
                      className="h-8 w-24 text-xs text-right tabular-nums" aria-label="Ẩn phiếu mẻ đã đóng sau (giờ)" data-testid="closed-hide-hours" />
                    <span className="text-[11px] text-slate-500">giờ</span>
                  </>} />
              </SettingsGroup>
            )}

            {server && (
              <SettingsGroup title="Mục tiêu Báo cáo NVL"
                tip={<>Dùng ở tab Tổng quan của Báo cáo NVL: dải mục tiêu trên biểu đồ, màu của số lệch (trong mức xanh · tới 2 lần mục tiêu vàng · hơn nữa đỏ)
                  và màu của % mẻ đạt. Để trống = {wh ? 'theo bản chung' : 'mặc định'}.</>}>
                <SettingRow label={mark('mes_dev_target_pct', 'Lệch NVL cho phép')}
                  desc={devErr ? <span className="text-red-600">{devErr}</span> : undefined} tip="Lệch so định mức gốc (theo KG) trong khoảng ± này là đạt. Mặc định ±0,5%."
                  control={<>
                    <span className="text-[11px] text-slate-500">±</span>
                    <Input value={d.mes_dev_target_pct} onChange={e => put('mes_dev_target_pct', e.target.value)} disabled={!canEdit} inputMode="decimal" placeholder={phNum('mes_dev_target_pct', '0,5')}
                      className="h-8 w-24 text-xs text-right tabular-nums" aria-label="Mục tiêu lệch NVL (%)" />
                    <span className="text-[11px] text-slate-500">%</span>
                  </>} />
                <SettingRow label={mark('mes_pass_target_pct', 'Mẻ đạt định mức')}
                  desc={passErr ? <span className="text-red-600">{passErr}</span> : undefined} tip="Tỷ lệ mẻ không có NVL nào lệch ngoài mức cho phép. Mặc định 95%."
                  control={<>
                    <span className="text-[11px] text-slate-500">≥</span>
                    <Input value={d.mes_pass_target_pct} onChange={e => put('mes_pass_target_pct', e.target.value)} disabled={!canEdit} inputMode="decimal" placeholder={phNum('mes_pass_target_pct', '95')}
                      className="h-8 w-24 text-xs text-right tabular-nums" aria-label="Mục tiêu % mẻ đạt" />
                    <span className="text-[11px] text-slate-500">%</span>
                  </>} />
              </SettingsGroup>
            )}

            {server && !wh && (
              <SettingsGroup title="Hạn lưu bồn theo mã bán thành phẩm"
                tip={<>Số giờ một mẻ được nằm trong bồn kể từ lúc nạp. Quá hạn <b>chỉ cảnh báo</b> khi rút cho đóng gói và tô đỏ ở trang Bồn — không chặn.
                  Khai theo mã nên không có bản riêng từng kho. Mã không có trong bảng = không giới hạn.</>}>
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
