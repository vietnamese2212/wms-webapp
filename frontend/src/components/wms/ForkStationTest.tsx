// Tab "Xe nâng ghi vị trí" (31/12): camera Sentech trên giá càng, đọc tem pallet lúc xúc và nhãn vị trí lúc hạ, rồi app nhập kho / chuyển vị trí thay cho lái xe hay quên quét.
// Theo dõi chạy trong cầu nối trên máy cắm camera; tab này xem trực tiếp, chỉnh máy, và là chỗ TỰ GHI dưới tài khoản đang mở. Luật: docs/plans/FORK_STATION_PLAN.md.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Play, RotateCw, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { CollapseSection } from '@/components/shared/CollapseSection'
import { InfoTip } from '@/components/shared/InfoTip'
import { ListErrorBanner } from '@/components/shared/ListErrorBanner'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { ForkTable } from '@/components/wms/ForkTable'
import { StationView } from '@/components/wms/StationView'
import { scanTime } from '@/components/wms/ScanResultTables'
import { can, type ModulePermissions } from '@/config/permissions'
import { useAutomationFork, useForkApply } from '@/api/automationFork'
import { useAuthStore } from '@/stores/authStore'
import { FORK_TODO, forkAuto } from '@/utils/automationFork'
import { playBeep, unlockAudio } from '@/utils/audio'
import { forkDay, forkMeasure, forkSet, forkState, forkView, type ForkConfig, type ForkLocalRow, type ForkState } from '@/utils/forkCam'

const nf = (n: number) => n.toLocaleString('vi-VN')
const low = () => { playBeep(300, 0.4); window.setTimeout(() => playBeep(300, 0.4), 500) }

export default function ForkStationTest({ tabs }: { tabs: ReactNode }) {
  const perms = useAuthStore(s => s.user)?.module_permissions as ModulePermissions | null ?? null
  const canView = can(perms, 'automation', 'view'), canApply = can(perms, 'automation', 'apply')
  const [st, setSt] = useState<ForkState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [local, setLocal] = useState<ForkLocalRow[]>([])
  const running = !!st?.cfg.on, live = running && !st?.stale, linked = !!st?.station_code

  useEffect(() => {
    let stop = false, timer = 0
    const tick = async () => {
      try { const s = await forkState(); if (stop) return; setSt(s); setError(null) } catch (e) { if (!stop) { setSt(null); setError(e instanceof Error ? e.message : 'Không nối được camera.') } }
      if (!stop) timer = window.setTimeout(tick, document.hidden ? 2000 : 500)
    }
    void tick()
    window.addEventListener('pointerdown', unlockAudio)                      // trình duyệt chỉ cho phát tiếng sau khi người dùng chạm vào trang
    return () => { stop = true; window.clearTimeout(timer); window.removeEventListener('pointerdown', unlockAudio) }
  }, [])

  // Sổ của máy này trên app. Cầu nối vừa gửi xong thì nạp lại ngay, không chờ realtime
  const qc = useQueryClient(), q = useAutomationFork({ stations: st?.station_code ?? '', warehouse_ids: st?.warehouse_id ?? '', from: st?.today, page: 1, limit: 100 }, linked && canView)
  const sent = st?.upload.last ?? 0, rows = linked && canView ? q.data?.rows ?? [] : []
  useEffect(() => { if (sent) void qc.invalidateQueries({ queryKey: ['automation-fork'] }) }, [sent, qc])
  const settled = !!st?.settling || !!st?.carry
  useEffect(() => { if (st && !linked) forkDay(st.today).then(r => setLocal(r.slice(-200).reverse())).catch(() => { /* vòng hỏi trạng thái sẽ báo lỗi */ }) }, [linked, st?.today, settled]) // eslint-disable-line react-hooks/exhaustive-deps

  // Tự ghi: từng lượt một, mỗi lượt thử một lần; không ghi được thì lượt đó ở lại bảng kèm lý do
  const apply = useForkApply(), tried = useRef(new Set<string>()), next = st?.cfg.auto && canApply ? rows.filter(r => forkAuto(r, Date.now()) && !tried.current.has(r.id)).at(-1)?.id : undefined
  const { mutate, isPending } = apply
  useEffect(() => {
    if (!next || isPending) return
    tried.current.add(next)
    mutate({ id: next, auto: true }, { onSuccess: () => playBeep(1200, 0.18), onError: low })
  }, [next, isPending, mutate])
  // Lượt mới mà máy không chắc: kêu trầm để lái xe nhìn màn hình
  const known = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (!q.data) return
    const ask = q.data.rows.filter(r => r.kind === 'move' && FORK_TODO.includes(r.verdict)), old = known.current
    if (old && ask.some(r => !old.has(r.id) && !(st?.cfg.auto && canApply && forkAuto(r, Date.now())))) low()
    known.current = new Set(q.data.rows.map(r => r.id))
  }, [q.data]) // eslint-disable-line react-hooks/exhaustive-deps

  async function act(f: () => Promise<unknown>) {
    unlockAudio(); setBusy(true); setError(null)
    try { await f(); setSt(await forkState()) } catch (e) { setError(e instanceof Error ? e.message : 'Không làm được.') } finally { setBusy(false) }
  }
  const set = (v: Partial<ForkConfig>) => act(() => forkSet(v)), c = q.data?.counts ?? {}, todo = FORK_TODO.reduce((s, k) => s + (c[k] ?? 0), 0)
  const phase = !running ? ['slate', 'Đang tắt'] as const : !live ? ['red', 'Mất hình'] as const : st?.settling ? ['blue', 'Vừa hạ, đang lùi ra'] as const : st?.blocked || st?.carry ? ['green', 'Đang chở pallet'] as const : ['slate', 'Càng trống'] as const
  const btn = 'h-9 sm:h-7 px-2 text-xs !min-h-0'

  return (
    <div className="flex flex-col h-full sm:p-3" data-testid="fork-station">
      <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        <div className="border-b bg-white px-3 py-2 shrink-0 sm:rounded-t-xl flex items-center gap-2 flex-wrap">
          <h1 className="text-sm font-semibold text-slate-800">Xe nâng ghi vị trí (thử nghiệm)</h1>
          {tabs}
          {st && <div className="ml-auto flex items-center gap-2">
            {canApply && <label className="inline-flex items-center gap-1.5 text-xs text-slate-700"><Switch checked={st.cfg.auto} disabled={busy || !linked} onCheckedChange={v => void set({ auto: v })} data-testid="fork-auto" />Tự ghi
              <InfoTip tip="Bật: đọc rõ cả tem lẫn nhãn vị trí thì app tự nhập kho hoặc tự chuyển vị trí dưới tên bạn, khi trang này đang mở. Tắt: mọi lượt đều chờ bấm." /></label>}
            {running
              ? <Button size="sm" variant="outline" className={`${btn} text-red-600`} disabled={busy} onClick={() => void set({ on: false })} data-testid="fork-off"><Square className="h-3.5 w-3.5 mr-1" />Tắt theo dõi</Button>
              : <Button size="sm" className={btn} disabled={busy} onClick={() => void set({ on: true })} data-testid="fork-on"><Play className="h-3.5 w-3.5 mr-1" />Bắt đầu theo dõi</Button>}
          </div>}
        </div>

        <div className="flex-1 min-h-0 overflow-auto lg:overflow-hidden">
          <div className="flex flex-col lg:flex-row gap-3 p-2 sm:p-3 lg:h-full">
            <div className="lg:w-[34%] shrink-0 flex flex-col lg:min-h-0 lg:overflow-auto">
              {error && <p className="mb-2 rounded border border-red-200 bg-red-50 px-2 py-1.5 text-xs text-red-700" data-testid="fork-cam-error">{error}</p>}
              <div className="mb-1.5 flex items-center gap-2 text-xs text-slate-600">
                <StatusBadge tone={phase[0]}>{phase[1]}</StatusBadge>
                <InfoTip tip={<div className="space-y-1 text-xs"><p>Camera nhìn ra phía trước càng. Lúc tiến tới, máy đọc tem của pallet; pallet áp sát che kín ống kính là đang chở; lùi ra thấy lại tem và nhãn vị trí là đã hạ.</p><p>Mỗi lần chở một pallet. Thấy hai tem khác nhau thì máy hỏi, không tự chọn.</p><p>Không lưu ảnh. Chỉ một trong hai trạm (máy quấn, xe nâng) dùng được camera cùng lúc.</p></div>} />
              </div>
              <StationView running={running} view={forkView} label="Hình camera xe nâng" name="fork" />
              <div className="mt-2 shrink-0 space-y-1.5 text-xs">
                {live && st.blind && <p className="rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-amber-800">Ống kính bị che quá lâu. Kiểm tra camera có bị bẩn hoặc vướng gì không.</p>}
                <dl className="grid grid-cols-[auto_1fr] [&>dt]:whitespace-nowrap gap-x-2 gap-y-1 rounded-lg border border-slate-200 px-2 py-1.5" data-testid="fork-now">
                  <dt className="text-slate-500">Pallet</dt><dd className="break-all font-mono font-semibold text-slate-800">{st?.carry?.codes.join(' + ') || st?.near.pallet?.text || '—'}</dd>
                  <dt className="text-slate-500">Lấy ở</dt><dd className="font-semibold text-slate-800">{st?.carry?.from ?? '—'}</dd>
                  <dt className="text-slate-500">Đang thấy nhãn</dt><dd className="font-semibold text-slate-800">{st?.near.location ? `${st.near.location.text} · cách ${st.near.location.dist.toLocaleString('vi-VN')} m` : '—'}</dd>
                </dl>
              </div>
              {st && (
                <CollapseSection title="Cài đặt" className="mt-2 shrink-0" defaultOpen={false} testid="fork-setup">
                  <div className="space-y-2 pt-1 text-xs text-slate-700">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button size="sm" variant="outline" className={btn} disabled={busy || !live} onClick={() => void set({ rotate: ((st.cfg.rotate + 90) % 360) as ForkConfig['rotate'] })}><RotateCw className="h-3.5 w-3.5 mr-1" />Xoay hình</Button>
                      <InfoTip tip="Xoay cho chữ trên thùng đứng xuôi. Máy cần biết đâu là phía trên để ghép pallet với nhãn vị trí." />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>Độ nét</span><InfoTip tip="Pallet áp sát ống kính thì hình nhòe hẳn, nhờ vậy máy biết càng đang có hàng. Bấm Đo lúc trống khi trước xe thoáng, rồi xúc một pallet và bấm Đo có hàng, để mốc đúng với xe này." />
                      <span className="tabular-nums text-slate-500">{st.detail?.toLocaleString('vi-VN') ?? '—'} · mốc {st.limit.toLocaleString('vi-VN')}{st.measured ? ' (đã đo)' : ' (mặc định)'}</span>
                      <span className="ml-auto inline-flex gap-1">
                        <Button size="sm" variant="outline" className={btn} disabled={busy || !live || !!st.measuring} onClick={() => void act(() => forkMeasure('open'))}>{st.measuring === 'open' ? 'Đang đo…' : 'Đo lúc trống'}</Button>
                        <Button size="sm" variant="outline" className={btn} disabled={busy || !live || !!st.measuring} onClick={() => void act(() => forkMeasure('load'))}>{st.measuring === 'load' ? 'Đang đo…' : 'Đo có hàng'}</Button>
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span>Phơi sáng tối đa</span><InfoTip tip={`Hình tối thì tăng, tem nhòe khi xe chạy thì giảm. Đang dùng ${(st.light.exposure / 1000).toLocaleString('vi-VN')} ms, khuếch đại ${st.light.gain.toLocaleString('vi-VN')}×.`} />
                      <span className="ml-auto inline-flex items-center gap-1">
                        <Button size="sm" variant="outline" className="h-9 w-9 sm:h-7 sm:w-7 p-0 !min-h-0" disabled={busy} aria-label="Giảm phơi sáng" onClick={() => void set({ maxMs: Math.max(0.5, st.cfg.maxMs - 0.5) })}>−</Button>
                        <b className="w-14 text-center tabular-nums">{st.cfg.maxMs.toLocaleString('vi-VN')} ms</b>
                        <Button size="sm" variant="outline" className="h-9 w-9 sm:h-7 sm:w-7 p-0 !min-h-0" disabled={busy} aria-label="Tăng phơi sáng" onClick={() => void set({ maxMs: st.cfg.maxMs + 0.5 })}>+</Button>
                      </span>
                    </div>
                    <p className="break-all text-slate-500">Sổ lưu ở {st.dir}</p>
                  </div>
                </CollapseSection>)}
            </div>

            <div className="flex-1 min-w-0 flex flex-col lg:min-h-0">
              {st && !linked && <p className="mb-2 rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-800" data-testid="fork-unlinked">Máy này chưa nối với app nên chưa ghi được vào tồn. Bên dưới là sổ tại máy.</p>}
              {linked && !canView && <p className="mb-2 rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-800">Tài khoản của bạn chưa có quyền xem kết quả Automation.</p>}
              {linked && st.upload.error && <p className="mb-2 rounded border border-red-200 bg-red-50 px-2 py-1.5 text-xs text-red-700" data-testid="fork-upload-error">Chưa gửi được lên app, còn {st.upload.pending} dòng: {st.upload.error}</p>}
              {linked && !st.upload.error && !st.places && <p className="mb-2 rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-800">Chưa tải được danh mục vị trí của kho nên máy chưa nhận ra nhãn vị trí.</p>}
              {linked && <SummaryBand compact className="rounded-lg" tiles={[
                { label: 'Cần xử lý', value: nf(todo), accent: todo > 0, tip: 'Lượt chưa ghi vào tồn hôm nay' }, { label: 'Đã nhập', value: nf(q.data?.received ?? 0) }, { label: 'Đã chuyển', value: nf(q.data?.moved ?? 0) }, { label: 'Khớp', value: nf(c.SAME ?? 0), tip: 'App đã ghi đúng ô, không phải làm gì' },
              ]} />}
              <ListErrorBanner error={q.error} />
              <div className="mt-2 max-h-[60vh] lg:max-h-none lg:flex-1 lg:min-h-0 overflow-auto rounded-lg border border-slate-200" data-testid="fork-rows">
                {linked || !st ? <ForkTable rows={rows} mats={q.data?.materials ?? {}} canApply={canApply} loading={q.isLoading && linked} empty={st ? 'Hôm nay chưa có lượt nào' : 'Chưa nối được camera'} />
                  : <LocalRows rows={local} />}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Sổ tại máy khi chưa nối app: chỉ để xem camera đọc đúng chưa. */
function LocalRows({ rows }: { rows: ForkLocalRow[] }) {
  if (!rows.length) return <p className="px-3 py-4 text-xs text-slate-500">Hôm nay chưa có lượt nào</p>
  return (
    <ul className="divide-y divide-slate-100 text-xs">
      {rows.map(r => r.type === 'gap' ? <li key={`g${r.from}`} className="px-3 py-1.5 text-amber-800">{scanTime(r.from)} · Không theo dõi · {r.why}</li> : (
        <li key={r.id} className="flex flex-wrap items-baseline gap-x-2 px-3 py-1.5 text-slate-700">
          <span className="tabular-nums text-slate-500">{scanTime(r.end)}</span><span className="break-all font-mono font-semibold">{r.codes.map(c => c.text).join(' + ') || 'Không đọc được tem'}</span>
          <span>→ {r.loc ?? r.choices?.join(' hoặc ') ?? 'chưa rõ vị trí'}</span>{r.why && <span className="text-slate-500">{r.why}</span>}
        </li>))}
    </ul>
  )
}
