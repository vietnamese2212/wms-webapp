// Tab THỬ "Máy quấn", phần Đối chiếu: mỗi mã tem một dòng, ba cột giờ (máy quấn · đóng gói · nhập kho). Luật: utils/wrapCompare.ts.
import { useMemo, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiClient } from '@/api/client'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { TableEmptyRow } from '@/components/shared/TableEmptyRow'
import { WindowedRows } from '@/components/shared/WindowedRows'
import { scanTime } from '@/components/wms/ScanResultTables'
import { COMPARE_KIND, compareBooks, compareTotals, palletCodes, type BookHit, type CompareRow } from '@/utils/wrapCompare'
import { wrapDay, type WrapPass, type WrapRow } from '@/utils/wrapCam'

const TH = 'whitespace-nowrap font-medium py-1 px-1.5 bg-slate-50 sticky top-0 z-10', TD = 'whitespace-nowrap py-1 px-1.5'
const VN_DAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' })
const VN_DM = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit' })
const DAY = 86400_000, startOf = (day: string) => Date.parse(`${day}T00:00:00+07:00`)

/** `rows` = sổ máy quấn của `day`. Kho lấy ở thanh trên cùng; chưa chọn kho thì chỉ tra được chiều từ máy sang sổ. */
export function useWrapCompare(on: boolean, day: string, rows: WrapRow[], warehouseId: string) {
  const codes = useMemo(() => palletCodes(rows).sort(), [rows])
  const q = useQuery({
    queryKey: ['wrap-compare', day, warehouseId, codes], enabled: on && !!day, staleTime: 30_000, placeholderData: (prev, old) => (old?.queryKey[1] === day && old?.queryKey[2] === warehouseId ? prev : undefined),
    queryFn: async () => {
      const from = startOf(day), at = (ms: number) => new Date(ms).toISOString()
      const [before, after, books] = await Promise.all([wrapDay(VN_DAY.format(from - DAY / 2)), wrapDay(VN_DAY.format(from + DAY * 1.5)),
        apiClient.post('/wms/wrap-compare', { codes, warehouse_id: warehouseId || undefined, from: at(from), to: at(from + DAY) }).then(r => r.data.data.rows as BookHit[])])
      return { before, after, books }
    },
  })
  const list = useMemo(() => (q.data ? compareBooks(rows, [...q.data.before, ...rows, ...q.data.after], q.data.books) : []), [q.data, rows])
  return { list, loading: q.isLoading, error: q.isError ? 'Chưa tra được hai sổ. Kiểm tra mạng rồi thử lại.' : null, retry: q.refetch }
}
/** Giờ; khác ngày đang xem thì kèm ngày. */
const timeOn = (t: number | null, day: string) => (t === null ? '—' : VN_DAY.format(t) === day ? scanTime(t) : `${VN_DM.format(t)} ${scanTime(t)}`)

export const compareSheet = (list: CompareRow[], day: string) => list.map(r => ({
  'Mã tem': r.code, 'Kết quả': COMPARE_KIND[r.kind].label, 'Máy quấn': timeOn(r.wrapped, day), 'Đóng gói': timeOn(r.packing, day), 'Nhập kho': timeOn(r.inbound, day), 'Số lần quấn': r.times, 'Ghi chú': r.note,
}))

export function WrapCompareBand({ list, warehouseId }: { list: CompareRow[]; warehouseId: string }) {
  const t = compareTotals(list)
  return <SummaryBand compact className="rounded-lg" tiles={[
    { label: 'Khớp', value: t.ok, accent: true, tip: 'Máy quấn thấy, sổ đóng gói có, kho đã nhập' },
    { label: 'Chưa nhập', value: t.no_inbound, tip: 'Máy quấn thấy, sổ đóng gói có, kho chưa quét nhập' },
    { label: 'Chưa đ.gói', value: t.no_packing, tip: 'Máy quấn thấy, kho đã nhập, sổ đóng gói không ghi' },
    { label: 'Ngoài sổ', value: t.machine_only, danger: t.machine_only > 0, tip: 'Máy quấn thấy mà cả hai sổ đều không có mã này' },
    { label: 'Máy thiếu', value: warehouseId ? t.not_seen : '—', danger: t.not_seen > 0, tip: 'Hai sổ có ghi trong ngày mà máy quấn không đọc được mã: pallet không qua máy, tem không đọc được, hoặc lúc đó máy không theo dõi' },
  ]} />
}

export function WrapCompareTable({ list, day, loading, error, retry, warehouseId, noTem, onOpen }: { list: CompareRow[]; day: string; loading: boolean; error: string | null; retry: () => void; warehouseId: string; noTem: number; onOpen: (p: WrapPass) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  return <>
    {error && <p className="mb-2 rounded border border-red-200 bg-red-50 px-2 py-1.5 text-xs text-red-700" data-testid="wrap-compare-error">{error} <button type="button" className="font-semibold underline" onClick={retry}>Thử lại</button></p>}
    {!warehouseId && <p className="mb-2 rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-800" data-testid="wrap-compare-wh">Chọn kho ở thanh trên cùng để thấy cả pallet có trong sổ mà máy quấn không thấy.</p>}
    {noTem > 0 && <p className="mb-2 text-xs text-slate-600">Ngoài ra có <b>{noTem}</b> lượt không đọc được tem, không tra được theo mã. Xem ảnh ở phần Sổ máy.</p>}
    <div ref={ref} className="max-h-[60vh] lg:max-h-none lg:flex-1 lg:min-h-0 overflow-auto rounded-lg border border-slate-200">
      <table className="w-full text-[11px]" data-testid="wrap-compare">
        <thead><tr className="text-left text-[10px] text-slate-500"><th className={TH}>Mã tem</th><th className={TH}>Kết quả</th><th className={TH}>Máy quấn</th><th className={TH}>Đóng gói</th><th className={TH}>Nhập kho</th><th className={TH}>Ghi chú</th></tr></thead>
        <tbody>
          {!list.length ? <TableEmptyRow colSpan={6}>{loading ? 'Đang tra hai sổ…' : error ? 'Chưa có kết quả' : 'Không có pallet nào để đối chiếu'}</TableEmptyRow>
            : <WindowedRows scrollRef={ref} count={list.length} colSpan={6} row={i => {
              const r = list[i], k = COMPARE_KIND[r.kind], miss = (t: number | null) => `${TD} tabular-nums ${t === null ? 'text-red-600' : 'text-slate-700'}`
              return (
                <tr key={r.code} className={`border-t border-slate-100 ${r.pass ? 'cursor-pointer hover:bg-slate-50' : ''}`} onClick={() => r.pass && onOpen(r.pass)}>
                  <td className={`${TD} font-mono text-slate-800`}>{r.code}</td><td className={TD}><StatusBadge tone={k.tone}>{k.label}</StatusBadge></td>
                  <td className={miss(r.wrapped)}>{timeOn(r.wrapped, day)}</td><td className={miss(r.packing)}>{timeOn(r.packing, day)}{r.packingOpen ? ' (đang mở)' : ''}</td><td className={miss(r.inbound)}>{timeOn(r.inbound, day)}</td>
                  <td className={`${TD} text-slate-500`}>{r.note}</td>
                </tr>)
            }} />}
        </tbody>
      </table>
    </div>
  </>
}
