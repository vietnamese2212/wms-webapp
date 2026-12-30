// Tab THỬ "Máy quấn" (29/12): camera cố định nhìn bàn quấn màng co, mỗi pallet lên bàn là một lượt ⇒ bằng chứng pallet có thật, thay việc đi đếm.
// Việc theo dõi chạy trong cầu nối trên máy cắm camera (24/7, đóng tab vẫn ghi); tab này để cài đặt, xem trực tiếp, tra sổ và ảnh. Luật: docs/plans/WRAP_STATION_PLAN.md.
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import * as XLSX from 'xlsx'
import { Download, Play, RotateCw, Square, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { confirmDialog } from '@/components/shared/ConfirmDialog'
import { CollapseSection } from '@/components/shared/CollapseSection'
import { DetailSheet } from '@/components/shared/DetailSheet'
import { InfoTip } from '@/components/shared/InfoTip'
import { SearchInput } from '@/components/shared/SearchInput'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { TableEmptyRow } from '@/components/shared/TableEmptyRow'
import { WindowedRows } from '@/components/shared/WindowedRows'
import { WrapCompareBand, WrapCompareTable, compareSheet, useWrapCompare } from '@/components/wms/WrapCompare'
import { scanTime } from '@/components/wms/ScanResultTables'
import { useGlobalScopeStore } from '@/stores/globalScopeStore'
import { playBeep, unlockAudio } from '@/utils/audio'
import { sanitizeRows } from '@/utils/excelSafe'
import { isValidTem } from '@/utils/qr'
import { createQrLock } from '@/utils/qrLock'
import { saveWorkbook } from '@/utils/saveExcel'
import {
  WRAP_RESULT, WRAP_ROLE, drawGrayBmp, wrapClear, wrapDay, wrapFind, wrapPhotoUrl, wrapRaw, wrapResult, wrapSample, wrapSet, wrapSpan, wrapState, wrapTems, wrapTotals, wrapView,
  type WrapConfig, type WrapPass, type WrapRow, type WrapState,
} from '@/utils/wrapCam'

const TH = 'whitespace-nowrap font-medium py-1 px-1.5 bg-slate-50 sticky top-0 z-10'
const TD = 'whitespace-nowrap py-1 px-1.5'
const dmy = (day: string) => day.split('-').reverse().join('/')
const dayMs = (t: number) => new Date(t).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' })

/** Các tem của một pallet trên một dòng: tem của pallet trước, tem khác còn dính trên đó sau (màu vàng). */
const Tems = ({ p, bold }: { p: Pick<WrapPass, 'codes' | 'main'>; bold?: boolean }) => <>{wrapTems(p).map((c, j) => (
  <span key={c.text} title={WRAP_ROLE[c.role]} className={!isValidTem(c.text) ? 'text-red-600' : c.role === 'other' ? 'text-amber-700' : bold ? 'font-semibold text-slate-800' : 'text-slate-800'}>{j ? (c.role === 'other' ? ' · dính thêm ' : ' + ') : ''}{c.text}</span>))}</>

export default function WrapStationTest({ tabs }: { tabs: ReactNode }) {
  const [st, setSt] = useState<WrapState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [img, setImg] = useState(0)               // tỉ lệ ngang / dọc của hình trực tiếp; 0 = chưa có hình
  const [day, setDay] = useState('')               // rỗng = hôm nay (tự sang ngày mới)
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<WrapRow[]>([])
  const [open, setOpen] = useState<WrapPass | null>(null)
  const [busy, setBusy] = useState(false)
  const [compare, setCompare] = useState(false)    // đang xem phần đối chiếu với Sổ đóng gói và Nhập kho
  const viewRef = useRef<HTMLCanvasElement>(null), lockRef = useRef<HTMLCanvasElement>(null), alarmRef = useRef<number | null>(null), readRef = useRef<{ id: string; n: number } | null>(null), scrollRef = useRef<HTMLDivElement>(null)
  const shown = day || st?.today || '', running = !!st?.cfg.on, live = running && !st?.stale

  // trạng thái nửa giây một lần; đọc được một mã mới thì bíp ngắn, pallet không có mã thì kêu trầm hai tiếng
  useEffect(() => {
    let stop = false, timer = 0
    const tick = async () => {
      try {
        const s = await wrapState()
        if (stop) return
        if (alarmRef.current != null && s.alarm.seq > alarmRef.current) { playBeep(300, 0.4); window.setTimeout(() => playBeep(300, 0.4), 500) }
        alarmRef.current = s.alarm.seq
        const seen = { id: s.pass?.id ?? '', n: s.pass?.codes.length ?? 0 }, had = readRef.current
        if (had && seen.n > (seen.id === had.id ? had.n : 0)) playBeep()
        readRef.current = seen
        setSt(s); setError(null)
      } catch (e) { if (!stop) { setSt(null); setError(e instanceof Error ? e.message : 'Không nối được camera.') } }
      if (!stop) timer = window.setTimeout(tick, document.hidden ? 2000 : 500)
    }
    void tick()
    window.addEventListener('pointerdown', unlockAudio)                      // trình duyệt chỉ cho phát tiếng sau khi người dùng chạm vào trang
    return () => { stop = true; window.clearTimeout(timer); window.removeEventListener('pointerdown', unlockAudio) }
  }, [])
  // hình trực tiếp
  useEffect(() => {
    setImg(0)
    if (!running || !lockRef.current) return
    let stop = false
    const lock = createQrLock(lockRef.current), keep: { image?: ImageData } = {}
    void (async () => {
      for (let next: ReturnType<typeof wrapView> | null = null; !stop;) {
        const f: Awaited<ReturnType<typeof wrapView>> = document.hidden ? null : await (next ?? wrapView(0))
        next = f && !stop ? wrapView(f.id) : null                       // xin hình kế ngay trong lúc vẽ hình này: hình về đều, không giật
        if (stop) return
        if (!f || !viewRef.current || !drawGrayBmp(viewRef.current, f.bmp, keep)) { lock.update([]); await new Promise(r => window.setTimeout(r, 500)); continue }
        lock.update(f.marks); setImg(viewRef.current.width / viewRef.current.height)      // vẽ thẳng lên canvas, không dựng lại cả màn theo từng hình
      }
    })()
    return () => { stop = true; lock.stop() }
  }, [running])
  // sổ: nạp lại khi có lượt mới chốt, đổi ngày, đổi ô tìm
  const passId = st?.pass?.id ?? '', ready = !!st
  const load = useCallback(async () => {
    if (!ready || !shown) return
    try { setRows((q.trim() ? await wrapFind(q) : (await wrapDay(shown)).reverse())) } catch { /* vòng hỏi trạng thái sẽ báo lỗi */ }
  }, [ready, shown, q])
  useEffect(() => { const t = window.setTimeout(load, q ? 250 : 0); return () => window.clearTimeout(t) }, [load, passId, st?.stale, q])

  const warehouseId = useGlobalScopeStore(s => s.warehouseId), comparing = compare && !q.trim(), cmp = useWrapCompare(comparing && ready, shown, rows, warehouseId)

  async function act(f: () => Promise<unknown>) {
    unlockAudio(); setBusy(true); setError(null)
    try { await f(); setSt(await wrapState()) } catch (e) { setError(e instanceof Error ? e.message : 'Không làm được.') } finally { setBusy(false) }
  }
  async function clearAll() {
    if (await confirmDialog({ title: 'Xóa hết kết quả đã ghi?', body: 'Sổ và ảnh của mọi ngày bị xóa, đếm lại từ đầu. Cài đặt và mẫu để chỉnh máy giữ nguyên. Lần xóa gần nhất còn cất trong thư mục da-xoa trên máy này.', confirmLabel: 'Xóa', danger: true }) === null) return
    await act(wrapClear); setOpen(null); setDay(''); setQ(''); await load()
  }
  const set = (v: Partial<WrapConfig>) => act(() => wrapSet(v))
  const exportXlsx = () => {
    const out = rows.map(r => r.type === 'gap'
      ? { Ngày: dayMs(r.from), 'Giờ vào': scanTime(r.from), 'Giờ ra': scanTime(r.to), 'Kết quả': 'Không theo dõi', 'Tem của pallet': '', 'Tem khác / chưa rõ': '', 'Số mã': '', 'Lần đọc': '', 'Trên bàn (giây)': Math.round((r.to - r.from) / 1000), 'Quay (giây)': '', 'Ghi chú': r.why }
      : { Ngày: dayMs(r.start), 'Giờ vào': scanTime(r.start), 'Giờ ra': scanTime(r.end), 'Kết quả': WRAP_RESULT[wrapResult(r)].label, 'Tem của pallet': wrapTems(r).filter(c => c.role === 'own').map(c => c.text).join(), 'Tem khác / chưa rõ': wrapTems(r).filter(c => c.role !== 'own').map(c => c.text).join(' + '), 'Số mã': r.codes.length, 'Lần đọc': r.codes.reduce((n, c) => n + c.reads, 0),
        'Trên bàn (giây)': Math.round((r.end - r.start) / 1000), 'Quay (giây)': Math.round(r.spin / 1000), 'Ghi chú': r.cut ? 'Mất hình giữa chừng' : '' })
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sanitizeRows(out)), 'Máy quấn')
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sanitizeRows(wrapRaw(rows))), 'Dữ liệu thô')
    if (comparing) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sanitizeRows(compareSheet(cmp.list, shown))), 'Đối chiếu')
    void saveWorkbook(wb, `may_quan_${q.trim() ? 'tim' : shown}.xlsx`)
  }

  const t = wrapTotals(rows), pass = st?.pass ?? null, onTable = live && !q.trim() && shown === st?.today ? pass : null      // pallet còn trên bàn: hiện ngay ở đầu bảng, rời bàn mới thành dòng sổ và mới cộng vào các ô tổng
  const phase = !running ? ['slate', 'Đang tắt'] as const : !live ? ['red', 'Mất hình'] as const
    : pass ? (st?.decoding ? ['green', 'Có pallet, đang đọc'] as const : ['blue', 'Có pallet, đứng yên'] as const) : ['slate', 'Đang chờ pallet quay'] as const
  const step = (label: string, value: string, tip: string, down: () => void, up: () => void) => (
    <div className="flex items-center gap-2 text-xs text-slate-700">
      <span>{label}</span><InfoTip tip={tip} />
      <span className="ml-auto inline-flex items-center gap-1">
        <Button size="sm" variant="outline" className="h-9 w-9 sm:h-7 sm:w-7 p-0 !min-h-0" disabled={busy} aria-label={`Giảm ${label}`} onClick={down}>−</Button>
        <b className="w-14 text-center tabular-nums">{value}</b>
        <Button size="sm" variant="outline" className="h-9 w-9 sm:h-7 sm:w-7 p-0 !min-h-0" disabled={busy} aria-label={`Tăng ${label}`} onClick={up}>+</Button>
      </span>
    </div>
  )

  return (
    <div className="flex flex-col h-full sm:p-3" data-testid="wrap-station">
      <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        <div className="border-b bg-white px-3 py-2 shrink-0 sm:rounded-t-xl flex items-center gap-2 flex-wrap">
          <h1 className="text-sm font-semibold text-slate-800">Đọc pallet trên máy quấn (thử nghiệm)</h1>
          {tabs}
          <div className="ml-auto flex items-center gap-1.5">
            <Button size="sm" variant="outline" className="h-9 sm:h-7 px-2 text-xs !min-h-0" disabled={!rows.length && !(comparing && cmp.list.length)} onClick={exportXlsx}><Download className="h-3.5 w-3.5 mr-1" />Xuất Excel</Button>
            {st && <Button size="sm" variant="outline" className="h-9 sm:h-7 px-2 text-xs !min-h-0 text-red-600" disabled={busy} onClick={() => void clearAll()} data-testid="wrap-clear"><Trash2 className="h-3.5 w-3.5 mr-1" />Xóa dữ liệu</Button>}
            {st && (running
              ? <Button size="sm" variant="outline" className="h-9 sm:h-7 px-2 text-xs !min-h-0 text-red-600" disabled={busy} onClick={() => set({ on: false })} data-testid="wrap-off"><Square className="h-3.5 w-3.5 mr-1" />Tắt theo dõi</Button>
              : <Button size="sm" className="h-9 sm:h-7 px-3 text-xs !min-h-0" disabled={busy} onClick={() => set({ on: true })} data-testid="wrap-on"><Play className="h-3.5 w-3.5 mr-1" />Bắt đầu theo dõi</Button>)}
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-auto lg:overflow-hidden">
          <div className="flex flex-col lg:flex-row gap-3 p-2 sm:p-3 lg:h-full">
            <div className="lg:w-[40%] shrink-0 flex flex-col lg:min-h-0 lg:overflow-auto">
              {error && <p className="mb-2 rounded border border-red-200 bg-red-50 px-2 py-1.5 text-xs text-red-700" data-testid="wrap-error">{error}</p>}
              <div className="mb-1.5 flex items-center gap-2 text-xs text-slate-600">
                <StatusBadge tone={phase[0]}>{phase[1]}</StatusBadge>
                <InfoTip tip={<div className="space-y-1 text-xs"><p>Máy nhận ra pallet khi thấy nó quay, nên không cần vẽ khung hay chụp bàn trống. Camera bị xê dịch thì cứ để chạy tiếp, miễn là còn thấy trọn pallet.</p><p>Không có gì chuyển động thì máy nghỉ đọc mã, có chuyển động là đọc lại ngay.</p><p>Việc theo dõi chạy trên máy cắm camera. Đóng trang này vẫn ghi, miễn là cửa sổ cầu nối còn mở và máy không ngủ.</p><p>Đang bật thì StViewer không mở được camera.</p></div>} />
              </div>
              {/* hình co cho vừa chỗ còn lại của trang, không phải cuộn; khung xanh phủ đúng lên hình nên hộp bên trong mang đúng tỉ lệ hình */}
              <div className="flex h-[min(55dvh,calc(92vw/var(--r)))] shrink-0 items-start justify-center [container-type:size] lg:h-auto lg:min-h-48 lg:flex-1 lg:shrink" style={{ '--r': img || 1.2 } as CSSProperties} data-testid="wrap-view-area">
                <div className="relative overflow-hidden rounded-xl bg-slate-900" style={{ width: 'min(100cqw, calc(100cqh * var(--r)))', aspectRatio: 'var(--r)' }} data-testid="wrap-view">
                  <canvas ref={viewRef} role="img" aria-label="Hình camera máy quấn" className={img ? 'block h-full w-full select-none' : 'hidden'} />
                  {!img && (
                    <div className="flex h-full items-center justify-center p-4 text-center text-xs text-slate-400">{running ? 'Đang chờ hình camera…' : 'Bấm "Bắt đầu theo dõi" để mở camera'}</div>)}
                  <canvas ref={lockRef} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" data-testid="wrap-lock" />
                </div>
              </div>
              <div className="shrink-0 lg:min-h-[3.25rem]">{/* chừa sẵn chỗ, pallet lên hay đi hình không đổi cỡ */}

              {live && st.glimpse && !pass && (
                <div className="mt-2 rounded-lg border border-green-200 bg-green-50 px-2 py-1.5 text-xs" data-testid="wrap-glimpse">
                  <p className="text-slate-600">Đọc được tem lúc <b className="tabular-nums">{scanTime(st.glimpse.t)}</b> · chưa có pallet quay trên bàn nên không ghi sổ</p>
                  <p className="break-all font-mono font-semibold text-slate-800">{st.glimpse.text}</p>
                </div>)}
              {pass && (
                <div className={`mt-2 rounded-lg border px-2 py-1.5 text-xs ${pass.codes.length ? 'border-green-200 bg-green-50' : 'border-amber-200 bg-amber-50'}`} data-testid="wrap-live">
                  <p className="text-slate-600">Pallet lên bàn lúc <b className="tabular-nums">{scanTime(pass.start)}</b> · đã quay {wrapSpan(pass.spin)}</p>
                  {wrapTems(pass).map(c => <p key={c.text} className={`break-all font-mono font-semibold ${c.role === 'other' ? 'text-amber-700' : 'text-slate-800'}`}>{c.text} <span className="font-sans font-normal text-slate-500">{pass.codes.length > 1 ? `${WRAP_ROLE[c.role]} · ` : ''}{c.reads} lần đọc{pass.again?.[c.text] ? ' · đã qua bàn trước đó' : ''}</span></p>)}
                  {!pass.codes.length && <p className="font-semibold text-amber-700">Chưa đọc được tem</p>}
                </div>)}
              </div>

              {running && (
                <CollapseSection title="Cài đặt" className="mt-2 shrink-0" defaultOpen={false} testid="wrap-setup">
                  <div className="space-y-2 pt-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button size="sm" variant="outline" className="h-9 sm:h-7 px-2 text-xs !min-h-0" disabled={busy || !live} onClick={() => set({ rotate: ((((st?.cfg.rotate ?? 0) + 90) % 360) as WrapConfig['rotate']) })} data-testid="wrap-rotate"><RotateCw className="h-3.5 w-3.5 mr-1" />Xoay hình</Button>
                      <InfoTip tip="Xoay cho chữ trên thùng đứng xuôi. Chỉ để dễ xem, không ảnh hưởng việc đọc mã." />
                    </div>
                    {st && step('Phơi sáng tối đa', `${st.cfg.maxMs.toLocaleString('vi-VN')} ms`, `Hình tối thì tăng, tem nhòe khi quay thì giảm. Đang dùng ${(st.light.exposure / 1000).toLocaleString('vi-VN')} ms, khuếch đại ${st.light.gain.toLocaleString('vi-VN')}×; khuếch đại gần 11× là thiếu sáng, nên thêm đèn.`, () => set({ maxMs: Math.max(0.5, st.cfg.maxMs - 0.5) }), () => set({ maxMs: st.cfg.maxMs + 0.5 }))}
                    {st?.sample && (
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-700" data-testid="wrap-sample">
                        <span>Mẫu để chỉnh máy</span>
                        <InfoTip tip="Lưu hình gốc của pallet lúc đang quay, để chỉnh cách đọc tem và làm phần đếm lớp. Tự dừng khi đủ. Chỉ nằm trên máy cắm camera; có thể dính hình người đi qua nên dùng xong thì xóa." />
                        <span className="tabular-nums text-slate-500">{st.sample.passes}/{st.sample.maxPasses} pallet · {Math.round(st.sample.bytes / 1e6).toLocaleString('vi-VN')}/{(st.sample.maxBytes / 1e6).toLocaleString('vi-VN')} MB</span>
                        <span className="ml-auto inline-flex gap-1">
                          {st.sample.bytes > 0 && !st.sample.on && <Button size="sm" variant="outline" className="h-9 sm:h-7 px-2 text-xs !min-h-0 text-red-600" disabled={busy}
                            onClick={async () => { if (await confirmDialog({ title: 'Xóa hết mẫu đã ghi?', body: 'Sổ và ảnh của từng lượt vẫn giữ nguyên.', confirmLabel: 'Xóa', danger: true }) !== null) void act(() => wrapSample('clear')) }}>Xóa mẫu</Button>}
                          <Button size="sm" variant="outline" className={`h-9 sm:h-7 px-2 text-xs !min-h-0 ${st.sample.on ? 'text-red-600' : ''}`} disabled={busy || !live || (st.sample.full && !st.sample.on)} data-testid="wrap-sample-btn"
                            onClick={() => act(() => wrapSample(st.sample.on ? 'off' : 'on'))}>{st.sample.on ? 'Dừng ghi mẫu' : st.sample.full ? 'Đã đủ mẫu' : 'Ghi mẫu'}</Button>
                        </span>
                      </div>)}
                    {st && <p className="break-all text-xs text-slate-500">Sổ và ảnh lưu ở {st.dir}</p>}
                    {st?.upload?.on && <p className={`text-xs ${st.upload.error ? 'text-red-600' : 'text-slate-500'}`} data-testid="wrap-upload">{st.upload.error ? `Chưa gửi được lên app, còn ${st.upload.pending} dòng: ${st.upload.error}` : st.upload.pending ? `Đang gửi lên app, còn ${st.upload.pending} dòng` : 'Đã gửi hết lên app (menu Automation)'}</p>}
                  </div>
                </CollapseSection>)}
            </div>

            <div className="flex-1 min-w-0 flex flex-col lg:min-h-0">
              {comparing ? <WrapCompareBand list={cmp.list} warehouseId={warehouseId} /> : <SummaryBand compact className="rounded-lg" tiles={[
                { label: 'Lượt quấn', value: t.turns, accent: true, tip: 'Mỗi lần quấn là một dòng, bằng tổng bốn ô bên cạnh. Máy chỉ ghi nhận, không tự gộp hay bỏ bớt' },
                { label: 'Đọc được', value: t.ok, tip: 'Một mã tem, lần đầu máy thấy' },
                { label: 'Không mã', value: t.none, danger: t.none > 0, tip: 'Pallet có quay trên bàn mà không đọc được tem nào' },
                { label: 'Trùng mã', value: t.again, tip: 'Mã tem đã qua bàn trước đó: quấn lại, hoặc hai pallet in trùng tem. Mở dòng để xem ảnh và giờ lần trước' },
                { label: 'Nhiều mã', value: t.multi, tip: 'Một pallet có từ hai tem khác mã. Máy lấy tem cùng lô với các pallet vừa quấn làm tem của pallet, tem còn lại ghi là dính thêm; không đủ căn cứ thì để chưa rõ' },
                { label: 'Gián đoạn', value: t.blindMs < 3600_000 ? `${Math.ceil(t.blindMs / 60_000)} phút` : `${(t.blindMs / 3600_000).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} giờ`, danger: t.blindMs > 60_000, tip: 'Thời gian mất camera, tắt cầu nối hoặc tắt theo dõi; pallet qua lúc đó không được ghi' },
              ]} />}
              <div className="my-2 flex flex-wrap sm:flex-nowrap items-center gap-1.5">
                <div className="flex shrink-0 rounded-lg border overflow-hidden text-xs" role="group" aria-label="Phần xem">
                  {([[false, 'Sổ máy'], [true, 'Đối chiếu']] as const).map(([v, label]) => (
                    <button key={label} type="button" aria-pressed={compare === v} onClick={() => { setCompare(v); if (v) setQ('') }} data-testid={v ? 'wrap-mode-compare' : 'wrap-mode-book'}
                      className={`h-9 sm:h-7 px-2.5 whitespace-nowrap ${compare === v ? 'bg-primary text-white' : 'bg-white text-slate-600'}`}>{label}</button>))}
                </div>
                <Input type="date" value={shown} max={st?.today} disabled={!!q.trim() || !st} onChange={e => setDay(e.target.value === st?.today ? '' : e.target.value)} className="h-9 sm:h-7 flex-1 sm:flex-none w-36 text-xs" aria-label="Ngày" />
                <SearchInput value={q} onChange={setQ} placeholder="Tìm mã tem ở mọi ngày…" className="basis-full sm:basis-0 flex-1 min-w-0" noScan />
              </div>
              {comparing ? <WrapCompareTable {...cmp} day={shown} warehouseId={warehouseId} noTem={t.none} onOpen={setOpen} />
              : <div ref={scrollRef} className="max-h-[60vh] lg:max-h-none lg:flex-1 lg:min-h-0 overflow-auto rounded-lg border border-slate-200">
                <table className="w-full text-[11px]" data-testid="wrap-rows">
                  <thead><tr className="text-left text-[10px] text-slate-500">
                    {q.trim() && <th className={TH}>Ngày</th>}<th className={TH}>Giờ vào</th><th className={TH}>Mã tem</th><th className={TH}>Kết quả</th>
                    <th className={`${TH} text-right`}>Lần đọc</th><th className={`${TH} text-right`}>Quay</th><th className={`${TH} text-right`}>Trên bàn</th><th className={`${TH} text-right`}>Ảnh</th>
                  </tr></thead>
                  <tbody>
                    {onTable && (
                      <tr className={onTable.codes.length ? 'bg-green-50' : 'bg-amber-50'} data-testid="wrap-row-live">
                        <td className={`${TD} tabular-nums text-slate-600`}>{scanTime(onTable.start)}</td>
                        <td className={`${TD} font-mono`}>{onTable.codes.length ? <Tems p={onTable} bold /> : <span className="font-sans text-amber-700">Đang tìm tem…</span>}</td>
                        <td className={TD}><StatusBadge tone={onTable.codes.length ? 'green' : 'amber'}>{onTable.codes.length ? 'Đã đọc, đang quấn' : 'Đang quấn'}</StatusBadge></td>
                        <td className={`${TD} text-right tabular-nums`}>{onTable.codes.reduce((n, x) => n + x.reads, 0)}</td>
                        <td className={`${TD} text-right tabular-nums`}>{wrapSpan(onTable.spin)}</td>
                        <td className={`${TD} text-right tabular-nums`}>{wrapSpan((st?.now ?? onTable.start) - onTable.start)}</td>
                        <td className={`${TD} text-right tabular-nums`}>{onTable.photos.length}</td>
                      </tr>)}
                    {!rows.length ? !onTable && <TableEmptyRow colSpan={8}>{!st ? 'Chưa nối được camera' : q.trim() ? 'Không có lượt nào mang mã này' : `Chưa có pallet nào ngày ${dmy(shown)}`}</TableEmptyRow>
                      : <WindowedRows scrollRef={scrollRef} count={rows.length} colSpan={8} row={i => {
                        const r = rows[i]
                        if (r.type === 'gap') return (
                          <tr key={`g${r.from}`} className="border-t border-slate-100 bg-amber-50 text-amber-800">
                            <td className={`${TD} tabular-nums`}>{scanTime(r.from)}</td><td className={TD} colSpan={6}>Không theo dõi {wrapSpan(r.to - r.from)} · {r.why}</td>
                          </tr>)
                        const k = WRAP_RESULT[wrapResult(r)]
                        return (
                          <tr key={r.id} className="cursor-pointer border-t border-slate-100 hover:bg-slate-50" onClick={() => setOpen(r)}>
                            {q.trim() && <td className={`${TD} tabular-nums`}>{dayMs(r.start)}</td>}
                            <td className={`${TD} tabular-nums text-slate-600`}>{scanTime(r.start)}</td>
                            <td className={`${TD} font-mono`}>{r.codes.length ? <Tems p={r} /> : <span className="text-slate-400">—</span>}</td>
                            <td className={TD}><StatusBadge tone={k.tone}>{k.label}</StatusBadge></td>
                            <td className={`${TD} text-right tabular-nums`}>{r.codes.reduce((n, c) => n + c.reads, 0)}</td>
                            <td className={`${TD} text-right tabular-nums`}>{wrapSpan(r.spin)}</td>
                            <td className={`${TD} text-right tabular-nums`}>{wrapSpan(r.end - r.start)}</td>
                            <td className={`${TD} text-right tabular-nums`}>{r.photos.length}</td>
                          </tr>)
                      }} />}
                  </tbody>
                </table>
              </div>}
            </div>
          </div>
        </div>
      </div>

      <DetailSheet open={!!open} onClose={() => setOpen(null)} size="md" data-testid="wrap-detail"
        title={open && (open.codes.length ? wrapTems(open).filter((c, _i, all) => c.role !== 'other' || all.length === 1).map(c => <div key={c.text} className="break-all font-mono">{c.text}</div>) : 'Pallet không đọc được mã')}
        description={open && `${dayMs(open.start)} · ${scanTime(open.start)} – ${scanTime(open.end)} · quay ${wrapSpan(open.spin)}${open.cut ? ' · mất hình giữa chừng' : ''}`}
        headerRight={open && <StatusBadge tone={WRAP_RESULT[wrapResult(open)].tone}>{WRAP_RESULT[wrapResult(open)].label}</StatusBadge>}>
        {open && (
          <div className="space-y-3">
            {wrapTems(open).map(c => (
              <p key={c.text} className="text-xs text-slate-600"><span className="break-all font-mono font-semibold text-slate-800">{c.text}</span>: {open.codes.length > 1 && <b className={c.role === 'own' ? 'text-slate-800' : 'text-amber-700'}>{WRAP_ROLE[c.role]} · </b>}{c.reads} lần đọc, từ {scanTime(c.first)} tới {scanTime(c.last)}
                {open.again?.[c.text] ? ` · lần trước qua bàn ${dayMs(open.again[c.text])} ${scanTime(open.again[c.text])}` : ''}</p>))}
            {!!open.others.length && <p className="break-all text-xs text-slate-500">Mã khác trên thùng: {open.others.map(o => o.text).join(' · ')}</p>}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {open.photos.map(p => (
                <figure key={p.n}>
                  <a href={wrapPhotoUrl(open, p.n)} target="_blank" rel="noreferrer">
                    <img crossOrigin="anonymous" src={wrapPhotoUrl(open, p.n)} alt={`Ảnh ${p.n}`} loading="lazy" className="w-full rounded border border-slate-200 bg-slate-100" />
                  </a>
                  <figcaption className="text-xs text-slate-500">{scanTime(p.t)} · {p.tag}</figcaption>
                </figure>))}
            </div>
          </div>)}
      </DetailSheet>
    </div>
  )
}
