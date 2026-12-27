// LÔ NHẬP UPLOAD (27/12, user: "tạo một cửa sổ có nội dung upload, chia pallet theo quy cách, cho sửa số pallet, xác nhận thì tự tạo QR; cho nhập
// luôn vào tồn kho; mở lại để in lại hoặc quyết định nhập hay không"). Bảng cây: dòng hàng của file ▸ từng pallet. Nháp ⇒ sửa chia pallet;
// có tem ⇒ xem trước / in / in lại, nhập cả lô hoặc từng pallet. Tạo tem và nhập kho do máy chủ làm (services/inboundUpload), màn chỉ hỏi và hiện.
import { useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import type { AxiosError } from 'axios'
import { ArrowLeft, Ban, ChevronDown, ChevronRight, FileText, History, PackageCheck, Pencil, Printer, QrCode, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { useConfirmDialog } from '@/components/shared/ConfirmDialog'
import { FLOATING_BTN, FLOATING_BTN_DANGER, FloatingActionBar } from '@/components/shared/FloatingActionBar'
import { InfoTip } from '@/components/shared/InfoTip'
import { PALLET_PRINT_CSS, PalletPrintArea, qrToLabel, type LabelData } from '@/components/shared/palletLabel'
import { ResizableTable, type RtColDef } from '@/components/shared/ResizableTable'
import { StatusBadge, type BadgeTone } from '@/components/shared/StatusBadge'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { TableEmptyRow } from '@/components/shared/TableEmptyRow'
import { TableSkeleton } from '@/components/shared/TableSkeleton'
import { WindowedRows } from '@/components/shared/WindowedRows'
import { PalletPrintPreview, type PrintItem } from '@/components/wms/PalletPrintPreview'
import { UploadLineSheet } from '@/components/wms/UploadLineSheet'
import { UploadPrintHistory } from '@/components/wms/UploadPrintHistory'
import { useInboundUpload, useInboundUploadActs, type UploadDetail, type UploadLine, type UploadPallet } from '@/api/inboundUploads'
import { can, type ModulePermissions } from '@/config/permissions'
import { usePalletPrintLog } from '@/hooks/usePalletPrintLog'
import { rowText, statusText, type RowStatusKey } from '@/lib/rowStatus'
import { useAuthStore } from '@/stores/authStore'
import { formatDate, formatTimestampDate, formatTimestampTime } from '@/utils/formatters'
import { dupReasons, printBadge, printStatusOf, splitText, UPLOAD_STATUS } from '@/utils/inboundUpload'
import { qtyTotalsByUnit, qtyTotalsText } from '@/utils/qtyUnits'
import { qtyCode } from '@/utils/unitCode'

const TD = 'px-2 py-0 h-9 text-[11px] whitespace-nowrap'
const NUM = `${TD} text-right tabular-nums`
const none = <span className="text-slate-300">—</span>
const apiMsg = (e: unknown) => (e as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Không gửi được, thử lại'
const at = (ts: string | null) => (ts ? `${formatTimestampDate(ts, true)} ${formatTimestampTime(ts).slice(0, 5)}` : '')

// Trang này mở lại chủ yếu để đọc mã tem và in lại ⇒ hàng đã nhập tô xanh, KHÔNG gạch ngang (gạch ngang chỉ ở danh sách lô)
type Item = { kind: 'line'; l: UploadLine } | { kind: 'pallet'; l: UploadLine; p: UploadPallet } | { kind: 'plan'; l: UploadLine; n: number; qty: number }
const palletState = (p: UploadPallet): { label: string; tone: BadgeTone; row: RowStatusKey } =>
  p.entry_id ? { label: 'Đã nhập kho', tone: 'blue', row: 'full' } : p.cancelled_at ? { label: 'Không nhập', tone: 'red', row: 'cancelled' } : { label: 'Chờ nhập', tone: 'slate', row: 'pending' }

export default function InboundUploadDetail() {
  const { id = '' } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const perms = useAuthStore(s => s.user)?.module_permissions as ModulePermissions | null ?? null
  const { data: d, isLoading, error } = useInboundUpload(id)
  const acts = useInboundUploadActs(id)
  const [ask, askNode] = useConfirmDialog()
  const pp = usePalletPrintLog()
  const [err, setErr] = useState<string | null>(null)
  const [warn, setWarn] = useState<string[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [openLines, setOpenLines] = useState<Set<string>>(new Set())
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [editId, setEditId] = useState<string | null>(null)
  const [ackKey, setAckKey] = useState('')
  const [preview, setPreview] = useState<{ ids?: string[] } | null>(null)
  const [hist, setHist] = useState<{ title: string; ids: string[] | null } | null>(null)   // ids null = cả lô
  const [printLabels, setPrintLabels] = useState<LabelData[]>([])
  const scrollRef = useRef<HTMLDivElement>(null)

  const byLine = useMemo(() => {
    const m = new Map<string, UploadPallet[]>()
    for (const p of d?.pallets ?? []) { const a = m.get(p.line_id); if (a) a.push(p); else m.set(p.line_id, [p]) }
    return m
  }, [d?.pallets])
  const lineById = useMemo(() => new Map((d?.lines ?? []).map(l => [l.id, l])), [d?.lines])
  const items = useMemo<Item[]>(() => (d?.lines ?? []).flatMap((l): Item[] => {
    if (!openLines.has(l.id)) return [{ kind: 'line', l }]
    const ps = byLine.get(l.id)
    return [{ kind: 'line', l }, ...(ps ? ps.map((p): Item => ({ kind: 'pallet', l, p })) : l.pallet_qtys.map((qty, i): Item => ({ kind: 'plan', l, n: i + 1, qty })))]
  }), [d?.lines, byLine, openLines])
  // Tem in được = mọi tem trừ pallet Không nhập (đã nhập kho vẫn in lại được)
  const printItems = useMemo<PrintItem[]>(() => (d?.pallets ?? []).filter(p => !p.cancelled_at).flatMap(p => {
    const l = lineById.get(p.line_id)
    return l ? [{ id: p.id, prints: p.prints, label: qrToLabel(p.qr_code, l.material, p.qty, { isNcc: true, nccName: l.ncc_name }) }] : []
  }), [d?.pallets, lineById])
  const picked = useMemo(() => (d?.pallets ?? []).filter(p => sel.has(p.id)), [d?.pallets, sel])

  if (isLoading && !d) return <div className="p-6"><TableSkeleton rows={8} cols={8} /></div>
  if (!d) return (
    <div className="p-6 space-y-3 text-sm">
      <p className="text-red-600">{error ? apiMsg(error) : 'Không tải được lô nhập upload'}</p>
      <Button variant="outline" size="sm" onClick={() => navigate('/wms/inbound')}>Về Nhập kho</Button>
    </div>
  )

  const b = d.batch, st = UPLOAD_STATUS[b.status], pb = printBadge(b.print_status, b.received)
  const draft = b.status === 'DRAFT', dead = b.status === 'CANCELLED'
  const canUpload = can(perms, 'inbound', 'upload') && d.can_write
  const canReceive = can(perms, 'inbound', 'upload_receive') && d.can_write
  const waiting = d.pallets.filter(p => !p.entry_id && !p.cancelled_at)
  const live = d.pallets.length - b.skipped
  const planned = d.lines.reduce((s, l) => s + l.pallet_qtys.length, 0)
  const noSplit = d.lines.filter(l => !l.pallet_qtys.length)
  const fresh = printItems.filter(i => !i.prints).length
  const printed = printItems.length - fresh

  // ── Cảnh báo của lô nháp ──
  const confByLine = new Map(d.conflicts.map(c => [c.key, c]))
  const dups = d.lines.flatMap(l => { const r = confByLine.get(l.id); const why = r ? dupReasons(r) : []; return why.length ? [{ l, why }] : [] })
  const dupKey = dups.map(x => `${x.l.id}:${x.why.join()}`).join('|')
  const acked = !dups.length || ackKey === dupKey   // danh sách nghi trùng đổi thì phải tích lại
  const srcLeft = [...new Map(d.lines.flatMap(l => { const q = Number(confByLine.get(l.id)?.source_qty ?? 0); return q > 0 ? [[l.material_id, { l, q }] as const] : [] })).values()]

  async function run<T>(key: string, fn: () => Promise<T>): Promise<T | null> {
    setBusy(key); setErr(null); setWarn([])
    try { const r = await fn(); const w = (r as UploadDetail | undefined)?.warnings; if (w?.length) setWarn(w); return r }
    catch (e) { setErr(apiMsg(e)); return null } finally { setBusy(null) }
  }
  const totalsOf = (ps: { line_id: string; qty: number }[]) => qtyTotalsText(qtyTotalsByUnit(ps.map(p => ({ qty: p.qty, mat: lineById.get(p.line_id)?.material ?? null }))))

  async function makeLabels(receiveToo: boolean) {
    const go = await ask({
      title: receiveToo ? `Tạo ${planned} tem và nhập vào ${b.warehouse?.name}?` : `Tạo ${planned} tem cho ${d!.lines.length} dòng hàng?`,
      body: `${receiveToo ? `Tồn kho tăng ${totalsText}, ngày nhập ${formatDate(b.import_date.slice(0, 10))}.\n` : ''}Có tem rồi thì không sửa cách chia pallet được nữa. Muốn chia lại phải hủy lô và nạp lại file.`,
      confirmLabel: receiveToo ? 'Tạo tem & nhập kho' : 'Tạo tem',
    })
    if (go === null) return
    const made = await run('confirm', () => acts.confirm.mutateAsync(dups.length > 0))
    if (!made) return
    if (receiveToo && !await run('receive', () => acts.receive.mutateAsync(undefined))) return
    setPreview({})
  }
  async function receive(ps: UploadPallet[], all: boolean) {
    const blank = ps.filter(p => !p.prints).length
    const go = await ask({
      title: `Nhập ${ps.length} pallet vào ${b.warehouse?.name}?`,
      body: `Tồn kho tăng ${totalsOf(ps)}, ngày nhập ${formatDate(b.import_date.slice(0, 10))}.${blank ? `\n${blank} tem chưa in: nhớ in và dán lên hàng.` : ''}`,
      confirmLabel: `Nhập ${ps.length} pallet`,
    })
    if (go === null) return
    if (await run('receive', () => acts.receive.mutateAsync(all ? undefined : ps.map(p => p.id)))) setSel(new Set())
  }
  async function skip(ps: UploadPallet[], on: boolean) {
    if (on && await ask({ title: `Không nhập ${ps.length} pallet?`, body: 'Tem của các pallet này không quét nhập và không in lại được. Đổi ý thì chọn lại rồi bấm Mở lại.', confirmLabel: 'Không nhập', danger: true }) === null) return
    if (await run('skip', () => acts.skip.mutateAsync({ ids: ps.map(p => p.id), skip: on }))) setSel(new Set())
  }
  async function cancelBatch() {
    const reason = await ask({ title: `Hủy lô ${b.batch_code}?`, body: draft ? undefined : `${d!.pallets.length} tem của lô hết hiệu lực, số tem không cấp lại. Tem đã dán thì phải bóc bỏ.`, confirmLabel: 'Hủy lô', cancelLabel: 'Đóng', danger: true, input: { label: 'Lý do hủy', required: true } })
    if (reason === null) return
    await run('cancel', () => acts.cancel.mutateAsync(reason.trim()))
  }
  function doPrint(list: PrintItem[]) {
    setPreview(null); setErr(null)
    setPrintLabels(list.map(i => i.label))
    pp.printLogged(() => acts.print.mutateAsync(list.map(i => i.id)), list.length)
  }
  function saveCount(l: UploadLine, raw: string) {
    const n = Number(raw)
    if (!(n > 0) || n === l.pallet_qtys.length) return
    void run('line', () => acts.patchLine.mutateAsync({ lineId: l.id, body: { pallet_count: n } }))
  }

  const totalsText = qtyTotalsText(qtyTotalsByUnit(d.lines.map(l => ({ qty: l.qty, mat: l.material }))))
  const why = noSplit.length ? `Còn ${noSplit.length} dòng chưa chia pallet` : !acked ? 'Tích xác nhận ở dải vàng trước' : undefined
  const canPrint = canUpload && printItems.length > 0
  const head: ActionItem[] = []
  if (draft && canUpload) {
    head.push({ key: 'confirm', icon: QrCode, label: `Tạo ${planned || ''} tem`.replace('  ', ' '), ops: true, primary: true, variant: 'default', disabled: !!why || !!busy, busy: busy === 'confirm', tip: why ?? 'Tạo mã QR cho từng pallet, chưa vào tồn kho', onClick: () => void makeLabels(false) })
    if (canReceive) head.push({ key: 'both', icon: PackageCheck, label: 'Tạo tem & nhập kho', ops: true, primary: true, disabled: !!why || !!busy, busy: busy === 'receive', tip: why ?? 'Tạo tem rồi ghi thẳng vào tồn kho', onClick: () => void makeLabels(true) })
  }
  if (canPrint) head.push({ key: 'print', icon: Printer, label: 'Xem trước & in', ops: true, primary: true, variant: fresh > 0 ? 'default' : 'outline', tip: 'Xem tờ A4, chọn tem cần in hoặc in lại cả lô', onClick: () => setPreview({}) })
  if (canReceive && waiting.length > 0) head.push({ key: 'receive', icon: PackageCheck, label: `Nhập kho (${waiting.length})`, ops: true, primary: true, variant: canPrint && fresh > 0 ? 'outline' : 'default', busy: busy === 'receive', disabled: !!busy, tip: 'Ghi mọi pallet đang chờ vào tồn kho, không cần quét', onClick: () => void receive(waiting, true) })
  if (b.receipt_id) head.push({ key: 'receipt', icon: FileText, label: 'Phiếu nhập', tip: `Mở phiếu ${b.receipt_code ?? ''}`, onClick: () => navigate(`/wms/inbound/phieu/${b.receipt_id}`) })
  if (d.pallets.length > 0) head.push({ key: 'history', icon: History, label: 'Lịch sử in', tip: 'Từng tem đã in mấy lần, lúc nào, ai in', onClick: () => setHist({ title: `Lịch sử in ${b.batch_code}`, ids: null }) })
  if (canUpload && !dead) head.push({ key: 'cancel', icon: Ban, label: 'Hủy lô', admin: true, danger: true, disabled: b.received > 0 || !!busy, busy: busy === 'cancel', tip: b.received > 0 ? 'Đã có pallet vào kho: gỡ pallet ở phiếu nhập trước' : 'Bỏ cả lô, tem hết hiệu lực', onClick: () => void cancelBatch() })

  const selectable = !draft && !dead && (canUpload || canReceive)
  const toggle = (ids: string[], on: boolean) => setSel(s => { const n = new Set(s); for (const x of ids) { if (on) n.add(x); else n.delete(x) } return n })
  const tick = (ids: string[], label: string) => {
    const n = ids.filter(x => sel.has(x)).length
    return <input type="checkbox" aria-label={label} className="h-4 w-4 accent-sky-600 shrink-0" checked={!!ids.length && n === ids.length} ref={el => { if (el) el.indeterminate = n > 0 && n < ids.length }}
      onClick={e => e.stopPropagation()} onChange={() => toggle(ids, n !== ids.length)} />
  }
  const allIds = d.pallets.map(p => p.id)
  const allOpen = d.lines.length > 0 && openLines.size >= d.lines.length
  const COLS: RtColDef[] = [
    { id: 'code', label: 'Mã hàng', w: 142, head: (
      <span className="inline-flex items-center gap-1.5">
        <button type="button" aria-label={allOpen ? 'Đóng mọi dòng' : 'Mở mọi dòng'} title={allOpen ? 'Đóng mọi dòng' : 'Mở mọi dòng'} className="rounded p-0.5 hover:bg-slate-200" onClick={() => setOpenLines(allOpen ? new Set() : new Set(d.lines.map(l => l.id)))}>{allOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}</button>
        {selectable && tick(allIds, 'Chọn mọi pallet')}
        <span>Mã hàng</span>
      </span>) },
    // Trạng thái (nhập + in tem) và số lần in đứng ngay sau mã: thấy được mà không phải kéo ngang
    { id: 'st', label: 'Trạng thái', w: 152 }, { id: 'pr', label: 'Đã in', w: 66, align: 'right' }, { id: 'qty', label: 'Số lượng', w: 100, align: 'right' }, { id: 'name', label: 'Tên hàng', w: 158 }, { id: 'pl', label: 'Pallet', w: 66, align: 'right' },
    { id: 'split', label: draft ? 'Chia pallet' : 'Chia pallet / mã tem', w: 222 }, { id: 'loc', label: 'Vị trí nhập', w: 116 },
    { id: 'nsx', label: 'NSX', w: 88 }, { id: 'lot', label: 'Lot', w: 50 }, { id: 'ncc', label: 'NCC', w: 180 },
    { id: 'doc', label: 'Doc.Header Text', w: 140 }, { id: 'act', label: '', w: 44, stickyRight: true },
  ]

  const lineRow = (l: UploadLine) => {
    const ps = byLine.get(l.id) ?? [], alive = ps.filter(p => !p.cancelled_at), got = alive.filter(p => p.entry_id).length
    const open = openLines.has(l.id), dup = dups.some(x => x.l.id === l.id)
    const s: { label: string; tone: BadgeTone; row: RowStatusKey } = !ps.length
      ? !l.pallet_qtys.length ? { label: 'Chưa chia', tone: 'amber', row: 'pending' } : dup ? { label: 'Nghi trùng', tone: 'amber', row: 'pending' } : { label: dead ? 'Đã hủy' : 'Nháp', tone: dead ? 'red' : 'slate', row: dead ? 'cancelled' : 'pending' }
      : dead ? { label: 'Đã hủy', tone: 'red', row: 'cancelled' } : !alive.length ? { label: 'Không nhập', tone: 'red', row: 'cancelled' }
        : got === alive.length ? { label: 'Đã nhập kho', tone: 'blue', row: 'full' } : got ? { label: `Nhập ${got}/${alive.length}`, tone: 'amber', row: 'inProgress' } : { label: 'Chờ nhập', tone: 'slate', row: 'pending' }
    const nPrinted = alive.filter(p => p.prints > 0).length, lp = dead ? null : printBadge(printStatusOf(nPrinted, alive.length), got)
    const canEdit = canUpload && !dead && (draft || got < alive.length)
    return (
      <TableRow key={l.id} className={`h-9 cursor-pointer font-medium ${rowText(s.row)}`} data-testid="upload-line" data-line={l.line_no} onClick={() => setOpenLines(o => { const n = new Set(o); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); return n })}>
        <TableCell className={`${TD} sticky left-0 z-10 bg-slate-50`}>
          <span className="inline-flex items-center gap-1.5">
            {open ? <ChevronDown className="h-3.5 w-3.5 text-slate-500" /> : <ChevronRight className="h-3.5 w-3.5 text-slate-500" />}
            {selectable && ps.length > 0 && tick(ps.map(p => p.id), `Chọn dòng ${l.line_no}`)}
            <span className="font-mono">{l.material.material_code}</span>
          </span>
        </TableCell>
        <TableCell className={TD}><span className="inline-flex items-center gap-1"><StatusBadge tone={s.tone}>{s.label}</StatusBadge>{lp && <StatusBadge tone={lp.tone} title={lp.title}>{lp.label}</StatusBadge>}</span></TableCell>
        <TableCell className={NUM}>{alive.length ? <button type="button" className="rounded px-1 py-1 text-sky-700 hover:bg-slate-100 hover:underline" title="Xem từng tem đã in mấy lần" onClick={e => { e.stopPropagation(); setHist({ title: `Lịch sử in ${l.material.material_code}`, ids: ps.map(p => p.id) }) }}>{nPrinted}/{alive.length}</button> : none}</TableCell>
        <TableCell className={NUM}>{qtyCode(l.qty, l.material)}</TableCell>
        <TableCell className={`${TD} truncate`} title={l.material.short_name ?? undefined}>{l.material.short_name ?? l.material.material_description ?? none}</TableCell>
        <TableCell className={NUM} onClick={e => { if (draft && canUpload) e.stopPropagation() }}>
          {draft && canUpload
            ? <input key={l.pallet_qtys.length} defaultValue={l.pallet_qtys.length || ''} inputMode="numeric" aria-label={`Số pallet dòng ${l.line_no}`} placeholder="?" disabled={!!busy} data-testid="line-count"
                className={`h-7 w-12 rounded border px-1 text-right text-[11px] tabular-nums focus:outline-none focus:ring-1 focus:ring-sky-500 ${l.pallet_qtys.length ? 'border-slate-300' : 'border-amber-400 bg-amber-50'}`}
                onFocus={e => e.target.select()} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} onBlur={e => { saveCount(l, e.target.value); if (!Number(e.target.value)) e.target.value = String(l.pallet_qtys.length || '') }} />
            : l.pallet_qtys.length}
        </TableCell>
        <TableCell className={`${TD} truncate font-normal`} title={splitText(l.pallet_qtys, l.material)}>{l.pallet_qtys.length ? splitText(l.pallet_qtys, l.material) : <span className="text-amber-600">Mã chưa khai quy cách pallet</span>}</TableCell>
        <TableCell className={`${TD} font-mono`}>{l.location_code}</TableCell>
        <TableCell className={`${TD} tabular-nums`}>{formatDate(l.production_date.slice(0, 10))}</TableCell>
        <TableCell className={TD} title={l.lot_raw && l.lot_raw !== l.lot ? `File ghi ${l.lot_raw}` : undefined}>{l.lot}</TableCell>
        <TableCell className={`${TD} truncate font-normal`} title={`${l.ncc_code} · ${l.ncc_name}`}>{l.ncc_name}</TableCell>
        <TableCell className={`${TD} truncate font-normal`} title={l.doc_header ?? undefined}>{l.doc_header ?? none}</TableCell>
        <TableCell className={`${TD} sticky right-0 z-10 bg-white text-center`}>
          {canEdit && <button type="button" aria-label={`Sửa dòng ${l.line_no}`} title={draft ? 'Sửa chia pallet, vị trí nhập' : 'Đổi vị trí nhập'} data-testid="line-edit" className="rounded px-1.5 py-1 text-slate-500 hover:bg-slate-100" onClick={e => { e.stopPropagation(); setEditId(l.id) }}><Pencil className="h-3.5 w-3.5" /></button>}
        </TableCell>
      </TableRow>
    )
  }
  const childRow = (key: string, row: RowStatusKey, l: UploadLine, c: { tick?: React.ReactNode; no: number; qty: number; qr?: React.ReactNode; loc?: React.ReactNode; badge?: React.ReactNode; prints?: React.ReactNode; act?: React.ReactNode; testid: string }) => (
    <TableRow key={key} className={`h-9 ${rowText(row)}`} data-testid={c.testid}>
      <TableCell className={`${TD} sticky left-0 z-10 bg-white`}><span className="inline-flex items-center gap-1.5 pl-5">{c.tick}Pallet {c.no}</span></TableCell>
      <TableCell className={TD}>{c.badge}</TableCell>
      <TableCell className={NUM}>{c.prints}</TableCell>
      <TableCell className={NUM}>{qtyCode(c.qty, l.material)}</TableCell>
      <TableCell className={TD} />
      <TableCell className={TD} />
      <TableCell className={`${TD} truncate font-mono text-[10px]`}>{c.qr}</TableCell>
      <TableCell className={`${TD} font-mono`}>{c.loc}</TableCell>
      <TableCell className={TD} colSpan={4} />
      <TableCell className={`${TD} sticky right-0 z-10 bg-white text-center`}>{c.act}</TableCell>
    </TableRow>
  )
  const palletRow = (l: UploadLine, p: UploadPallet) => {
    const s = dead ? { label: 'Đã hủy', tone: 'red' as const, row: 'cancelled' as const } : palletState(p)
    const moved = p.entry?.location_code && p.entry.location_code !== l.location_code
    return childRow(p.id, s.row, l, {
      testid: 'upload-pallet', no: p.seq, qty: p.qty, tick: selectable ? tick([p.id], `Chọn pallet ${p.seq}`) : undefined,
      qr: <span title={p.qr_code}>{p.qr_code}</span>,
      loc: <span className={moved ? 'text-amber-600' : undefined} title={moved ? `Đang ở ${p.entry!.location_code}, dòng ghi ${l.location_code}` : undefined}>{p.entry?.location_code ?? l.location_code}</span>,
      badge: <StatusBadge tone={s.tone} title={p.received_at ? `${p.entry?.by ?? ''} ${at(p.received_at)}`.trim() : undefined}>{s.label}</StatusBadge>,
      prints: p.prints ? <button type="button" data-testid="pallet-prints" className="rounded px-1 py-1 text-sky-700 hover:bg-slate-100 hover:underline" title={`In lần cuối ${at(p.last_print_at)}. Bấm để xem từng lần`} onClick={() => setHist({ title: `Lịch sử in ${l.material.material_code} · pallet ${p.seq}`, ids: [p.id] })}>{p.prints} lần</button>
        : p.cancelled_at || dead ? none : <span className="text-amber-600">Chưa in</span>,
      act: canUpload && !p.cancelled_at && !dead && <button type="button" aria-label={`In tem pallet ${p.seq}`} title={p.prints ? 'In lại tem này' : 'In tem này'} className="rounded px-1.5 py-1 text-slate-500 hover:bg-slate-100" onClick={() => setPreview({ ids: [p.id] })}><Printer className="h-3.5 w-3.5" /></button>,
    })
  }

  const editLine = editId ? lineById.get(editId) ?? null : null
  const pickPrint = picked.filter(p => !p.cancelled_at), pickWait = picked.filter(p => !p.cancelled_at && !p.entry_id), pickSkipped = picked.filter(p => p.cancelled_at && !p.entry_id)
  const audit = (
    <div className="space-y-1">
      <p>File: {b.file_name ?? '—'}</p>
      <p>Nạp file: {b.created_by_name ?? '—'}, {at(b.created_at)}</p>
      {b.confirmed_at && <p>Tạo tem: {b.confirmed_by_name ?? '—'}, {at(b.confirmed_at)}</p>}
      {b.cancelled_at && <p>Hủy: {b.cancelled_by_name ?? '—'}, {at(b.cancelled_at)}. Lý do: {b.cancel_reason}</p>}
    </div>
  )
  const fact = (label: string, value: React.ReactNode) => <span className="inline-flex items-baseline gap-1 min-w-0"><span className="text-[10px] text-slate-400 shrink-0">{label}</span><span className="font-medium text-slate-700 min-w-0">{value}</span></span>

  return (
    <div className="flex flex-col h-full sm:p-3" data-testid="upload-detail">
      <style>{PALLET_PRINT_CSS}</style>
      <PalletPrintArea labels={printLabels} />
      {askNode}
      <PalletPrintPreview open={!!preview} title={`Tem của lô ${b.batch_code}`} items={printItems} initial={preview?.ids} onClose={() => setPreview(null)} onPrint={doPrint} />
      <UploadPrintHistory batchId={b.id} title={hist?.title ?? ''} onClose={() => setHist(null)} codeOf={p => lineById.get(p.line_id)?.material.material_code ?? ''}
        pallets={hist ? d.pallets.filter(p => (hist.ids ? hist.ids.includes(p.id) : p.prints > 0 || !p.cancelled_at)) : null} />
      <UploadLineSheet line={editLine} draft={draft} warehouseId={b.warehouse_id} onClose={() => setEditId(null)}
        onPatch={async (lineId, body) => { const r = await acts.patchLine.mutateAsync({ lineId, body }); setWarn(r.warnings ?? []); return r }} />

      <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        <div className="border-b bg-white px-3 py-1.5 space-y-1 sm:py-2 sm:space-y-1.5 shrink-0 sm:rounded-t-xl">
          <div className="flex items-center gap-x-2 gap-y-1.5 flex-wrap xl:flex-nowrap">
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              <button type="button" onClick={() => navigate('/wms/inbound')} className="p-1.5 sm:p-1 rounded hover:bg-slate-100 text-slate-500 shrink-0" title="Về danh sách" aria-label="Về danh sách"><ArrowLeft className="h-4 w-4" /></button>
              <span className={`font-semibold font-mono text-xs sm:text-sm break-all ${statusText(b.status === 'RECEIVED' ? 'full' : st.row)}`} data-testid="upload-code">{b.batch_code}</span>
              <StatusBadge tone={st.tone} className="shrink-0">{st.label}</StatusBadge>
              {pb && <StatusBadge tone={pb.tone} title={pb.title} className="shrink-0">{pb.label}</StatusBadge>}
              <InfoTip tip={audit} />
            </div>
            <ActionCluster items={head} />
          </div>
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-xs" data-testid="upload-facts">
            {fact('Phiếu xuất', <span className="break-all">{b.issue_no}</span>)}
            {fact('Kho xuất', b.source_warehouse?.name ?? '—')}
            {fact('Kho nhận', b.warehouse?.name ?? '—')}
            {fact('Ngày nhập', formatDate(b.import_date.slice(0, 10)))}
            {b.receipt_code && fact('Phiếu nhập', <button type="button" className="font-mono text-sky-700 hover:underline" onClick={() => navigate(`/wms/inbound/phieu/${b.receipt_id}`)}>{b.receipt_code}</button>)}
          </div>
        </div>

        {pp.node}
        {err && <div className="shrink-0 border-b border-red-200 bg-red-50 px-3 py-1.5 text-xs text-red-700 max-h-24 overflow-auto whitespace-pre-line" data-testid="upload-error">{err}</div>}
        {warn.length > 0 && <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800 max-h-20 overflow-auto" data-testid="upload-warn">{warn.map(w => <p key={w}>{w}</p>)}</div>}
        {draft && (dups.length > 0 || noSplit.length > 0 || srcLeft.length > 0) && (
          <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900" data-testid="upload-checks">
            <div className="max-h-[84px] overflow-auto space-y-0.5">
              {noSplit.length > 0 && <p>{noSplit.length} dòng chưa chia pallet vì mã chưa khai quy cách ({noSplit.slice(0, 6).map(l => l.material.material_code).join(', ')}{noSplit.length > 6 ? '…' : ''}). Gõ số pallet ở cột Pallet.</p>}
              {dups.map(x => <p key={x.l.id}><b>Nghi trùng, dòng {x.l.line_no} · {x.l.material.material_code}:</b> {x.why.join('; ')}</p>)}
              {srcLeft.map(x => <p key={x.l.material_id} className="text-amber-700">Kho xuất còn tồn {qtyCode(x.q, x.l.material)} mã {x.l.material.material_code} trên app. App không tự trừ.</p>)}
            </div>
            {dups.length > 0 && canUpload && (
              <label className="mt-1 inline-flex min-h-8 items-center gap-2 font-medium cursor-pointer" data-testid="upload-ack">
                <input type="checkbox" className="h-4 w-4 accent-sky-600" checked={acked} onChange={e => setAckKey(e.target.checked ? dupKey : '')} />Đã kiểm, đây là hàng khác
              </label>
            )}
          </div>
        )}

        <SummaryBand mobilePairs tiles={[
          { label: 'Mã hàng', value: b.n_materials },
          { label: 'Số lượng', value: totalsText },
          { label: 'Pallet', value: draft ? planned : live, tip: draft ? 'Số tem sẽ tạo' : 'Không tính pallet đánh dấu Không nhập' },
          ...(draft ? [] : [
            { label: 'Đã in', value: `${printed}/${printItems.length}` },
            { label: 'Đã nhập', value: `${b.received}/${live}` },
            { label: 'Chờ nhập', value: dead ? 0 : waiting.length, accent: !dead && waiting.length > 0 },
            ...(b.skipped ? [{ label: 'Không nhập', value: b.skipped }] : []),
          ]),
        ]} />

        <div ref={scrollRef} className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4" data-testid="upload-table">
          <ResizableTable key={`${draft}|${selectable}`} storageKey="inbound_upload_detail_v4" cols={COLS}>
            <TableBody>
              {!items.length
                ? <TableEmptyRow colSpan={COLS.length}>Lô không có dòng hàng</TableEmptyRow>
                : <WindowedRows scrollRef={scrollRef} count={items.length} colSpan={COLS.length} row={i => {
                    const it = items[i]
                    if (it.kind === 'line') return lineRow(it.l)
                    if (it.kind === 'pallet') return palletRow(it.l, it.p)
                    return childRow(`${it.l.id}-${it.n}`, dead ? 'cancelled' : 'pending', it.l, { testid: 'upload-plan', no: it.n, qty: it.qty, qr: <span className="font-sans text-slate-400">mã tem cấp khi tạo tem</span>, loc: it.l.location_code })
                  }} />}
            </TableBody>
          </ResizableTable>
        </div>
      </div>

      <FloatingActionBar count={picked.length} unit="pallet">
        {canUpload && pickPrint.length > 0 && <Button size="sm" variant="outline" className={FLOATING_BTN} onClick={() => setPreview({ ids: pickPrint.map(p => p.id) })}><Printer className="h-3.5 w-3.5 mr-1" />In tem ({pickPrint.length})</Button>}
        {canReceive && pickWait.length > 0 && <Button size="sm" variant="outline" disabled={!!busy} className={FLOATING_BTN} onClick={() => void receive(pickWait, false)}><PackageCheck className="h-3.5 w-3.5 mr-1" />Nhập kho ({pickWait.length})</Button>}
        {pickSkipped.length > 0 && <Button size="sm" variant="outline" disabled={!!busy} className={FLOATING_BTN} onClick={() => void skip(pickSkipped, false)}><RotateCcw className="h-3.5 w-3.5 mr-1" />Mở lại ({pickSkipped.length})</Button>}
        {pickWait.length > 0 && <Button size="sm" variant="outline" disabled={!!busy} className={FLOATING_BTN_DANGER} onClick={() => void skip(pickWait, true)}><Ban className="h-3.5 w-3.5 mr-1" />Không nhập ({pickWait.length})</Button>}
        <button type="button" className="h-10 sm:h-8 px-2 text-xs text-slate-300 hover:text-white" onClick={() => setSel(new Set())}>Bỏ chọn</button>
      </FloatingActionBar>
    </div>
  )
}
