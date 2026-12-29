// Bảng kết quả của Quét loạt: "Theo tem" (mỗi mã một dòng, cộng dồn) và "Từng lượt tem qua" (mỗi lần tem đi vào khung một dòng).
// 29/12: trước đây mỗi mã chỉ một dòng kèm giờ LẦN ĐẦU, tem đưa qua lần hai không thấy gì; bảng từng lượt nằm khuất dưới hình và mất khi bấm Dừng.
import { memo } from 'react'
import { X } from 'lucide-react'
import { LINKED_CAMS, type LinkedCam } from '@/utils/cognexCam'
import { passKmh, passReadPct, type CognexPass } from '@/utils/cognexPasses'
import { isValidTem } from '@/utils/qr'
import type { ScanEntry } from '@/utils/scanDedupe'

const two = (n: number) => String(n).padStart(2, '0')
/** Giờ trên máy đang quét; `tenth` thêm phần mười giây (hai lượt cách nhau dưới một giây vẫn phân biệt được). */
export function scanTime(t: number, tenth = false): string {
  const d = new Date(t)
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}${tenth ? `.${Math.floor(d.getMilliseconds() / 100)}` : ''}`
}
export const readsTone = (n: number) => (n >= 3 ? 'text-green-700' : n === 2 ? 'text-amber-600' : 'text-red-600')
const vn = (n: number) => n.toLocaleString('vi-VN')
const TH = 'whitespace-nowrap font-medium py-1 px-1.5 bg-slate-50 sticky top-0'
const TD = 'whitespace-nowrap py-1 px-1.5'
const BOX = 'border border-slate-200 rounded-lg overflow-auto'

const PassRow = memo(function PassRow({ p, no, cam }: { p: CognexPass; no: number; cam: LinkedCam }) {
  const { fieldM, sensorW } = LINKED_CAMS[cam]
  const kmh = passKmh(p, fieldM), pct = passReadPct(p)
  return (
    <tr className="border-t border-slate-100">
      <td className={`${TD} text-right tabular-nums text-slate-400`}>{no}</td>
      <td className={`${TD} tabular-nums text-slate-600`}>{scanTime(p.first, true)}</td>
      <td className={`${TD} font-mono ${isValidTem(p.text) ? 'text-slate-800' : 'text-red-600'}`}>{p.text}</td>
      <td className={`${TD} text-right font-bold tabular-nums ${readsTone(p.reads)}`}>{p.reads}</td>
      <td className={`${TD} text-right tabular-nums`}>{pct == null ? '—' : `${pct}%`}</td>
      <td className={`${TD} text-right tabular-nums`}>{vn(Math.round((p.last - p.first) / 100) / 10)} s</td>
      <td className={`${TD} text-right tabular-nums`}>{p.size == null ? '—' : `${Math.round(p.size * sensorW)} px`}</td>
      <td className={`${TD} text-right tabular-nums`}>{kmh == null ? '—' : vn(kmh)}</td>
    </tr>
  )
})

/** Mới nhất ở trên. `className` đặt chiều cao vùng cuộn. */
export function PassTable({ passes, cam, className = '' }: { passes: CognexPass[]; cam: LinkedCam; className?: string }) {
  return (
    <div className={`${BOX} ${className}`} data-testid="scan-passes">
      <table className="w-full text-[11px]">
        <thead>
          <tr className="text-[10px] text-slate-500 text-left">
            <th className={`${TH} text-right`}>#</th><th className={TH}>Giờ</th><th className={TH}>Mã</th>
            <th className={`${TH} text-right`}>Lần đọc</th><th className={`${TH} text-right`}>Tỉ lệ đọc</th><th className={`${TH} text-right`}>Trong khung</th>
            <th className={`${TH} text-right`}>Cỡ tem</th><th className={`${TH} text-right`}>≈ km/h</th>
          </tr>
        </thead>
        <tbody>
          {passes.map((p, i) => <PassRow key={`${p.key}@${p.first}`} p={p} no={i + 1} cam={cam} />).reverse()}
        </tbody>
      </table>
    </div>
  )
}

/** Mỗi mã một dòng. `passes` có thì thêm cột Lượt; `weakHits`: mã vạch thấy ít hơn mức này là chưa chắc. */
export function CodeTable({ codes, passes, weakHits, onRemove, className = '' }: {
  codes: ScanEntry[]; passes?: CognexPass[]; weakHits: number; onRemove?: (text: string) => void; className?: string
}) {
  const turns = new Map<string, number>()
  passes?.forEach(p => turns.set(p.text, (turns.get(p.text) ?? 0) + 1))
  return (
    <div className={`${BOX} ${className}`} data-testid="scan-codes">
      <table className="w-full text-[11px]">
        <thead>
          <tr className="text-[10px] text-slate-500 text-left">
            <th className={TH} aria-label="Đúng định dạng tem" /><th className={TH}>Mã</th>
            {passes && <th className={`${TH} text-right`}>Lượt qua</th>}
            <th className={`${TH} text-right`}>Lần đọc</th><th className={TH}>Thấy đầu</th><th className={TH}>Thấy cuối</th>
            {onRemove && <th className={TH} aria-label="Xóa" />}
          </tr>
        </thead>
        <tbody>
          {codes.map(c => {
            const weak = !c.valid && c.hits < weakHits
            return (
              <tr key={c.text} className="border-t border-slate-100">
                <td className={`${TD} font-semibold ${c.valid ? 'text-green-700' : 'text-red-600'}`}>{c.valid ? '✓' : '✗'}</td>
                <td className={`${TD} font-mono font-semibold text-slate-700`}>
                  {c.text}{weak && <span className="ml-1 font-sans text-[10px] text-amber-600">chưa chắc</span>}
                </td>
                {passes && <td className={`${TD} text-right tabular-nums`}>{turns.get(c.text) ?? 0}</td>}
                <td className={`${TD} text-right font-semibold tabular-nums ${weak ? 'text-amber-600' : ''}`}>{c.hits}</td>
                <td className={`${TD} tabular-nums text-slate-500`}>{scanTime(c.at)}</td>
                <td className={`${TD} tabular-nums text-slate-500`}>{scanTime(c.seenAt ?? c.at)}</td>
                {onRemove && (
                  <td className={`${TD} text-right`}>
                    <button type="button" aria-label={`Xóa ${c.text}`} onClick={() => onRemove(c.text)} className="p-0.5 text-slate-400 hover:text-red-600"><X className="h-3.5 w-3.5" /></button>
                  </td>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
