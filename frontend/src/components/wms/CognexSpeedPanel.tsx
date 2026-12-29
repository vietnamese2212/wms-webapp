// Khối "Từng lượt tem qua" khi Quét loạt lấy mã từ camera nối máy tính (Cognex / Sentech): các số tổng + mỗi lượt một dòng.
import type { ReactNode } from 'react'
import { LINKED_CAMS, type LinkedCam } from '@/utils/cognexCam'
import { PASS_GAP_MS, type CognexPass } from '@/utils/cognexPasses'
import { InfoTip } from '@/components/shared/InfoTip'
import { PassTable, readsTone } from './ScanResultTables'

export default function CognexSpeedPanel({ cam, passes, rate, onReset }: { cam: LinkedCam; passes: CognexPass[]; rate: number; onReset: () => void }) {
  const { fieldM, fieldNote, sendsCorners } = LINKED_CAMS[cam]
  const reads = passes.reduce((n, p) => n + p.reads, 0)
  const minReads = passes.length ? Math.min(...passes.map(p => p.reads)) : 0
  const avg = passes.length ? Math.round((reads / passes.length) * 10) / 10 : 0
  const tip = (
    <div className="space-y-1 text-xs">
      <p>Mỗi lần tem đi vào khung là một lượt. Cùng một mã đọc lại trong vòng {PASS_GAP_MS} ms vẫn tính là lượt đó.</p>
      <p><b>Lần đọc</b>: <span className="text-green-700">≥ 3 còn dư</span>, <span className="text-amber-600">2 sát</span>, <span className="text-red-600">1 vừa đủ</span>. <b>Tỉ lệ đọc</b> = số hình đọc được trên số hình đã giải trong lúc tem ở trong khung.</p>
      {sendsCorners
        ? <p><b>Cỡ tem</b> là bề rộng ô QR trong hình của camera. <b>km/h</b> tính theo quãng tem thật sự đi trong khung, coi khung rộng {Math.round(fieldM * 100)} cm ({fieldNote}); tem ở gần hơn thì tốc độ thật thấp hơn số này.</p>
        : <p><b>km/h</b> lấy khung rộng {Math.round(fieldM * 100)} cm ({fieldNote}) chia cho thời gian tem nằm trong khung, nên chỉ đúng khi tem chạy ngang hết khung.</p>}
      <p>Lượt không đọc được lần nào thì không hiện: tự đếm số lần đưa tem qua rồi so với ô <b>Lượt tem qua</b>.</p>
    </div>
  )
  const stat = (label: string, value: ReactNode, cls = 'text-slate-800') => (
    <div className="rounded bg-slate-50 px-2 py-1"><div className="text-[10px] text-slate-500 whitespace-nowrap">{label}</div><div className={`text-base font-bold tabular-nums ${cls}`}>{value}</div></div>
  )
  return (
    <div className="mb-3" data-testid="cognex-speed">
      <div className="mb-1.5 flex items-center gap-2">
        <span className="text-xs font-semibold text-slate-700">Từng lượt tem qua ({passes.length})</span>
        <InfoTip tip={tip} />
        <button type="button" className="ml-auto rounded border border-slate-300 bg-white px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-50"
          onClick={onReset} data-testid="cognex-speed-reset">Xóa số đo</button>
      </div>
      <div className="mb-1.5 grid grid-cols-3 sm:grid-cols-5 gap-1.5">
        {stat('Chụp / giây', rate ? rate.toLocaleString('vi-VN') : '—')}
        {stat('Lượt tem qua', passes.length)}
        {stat('Lần đọc', reads)}
        {stat('Ít nhất / lượt', passes.length ? minReads : '—', passes.length ? readsTone(minReads) : undefined)}
        {stat('TB / lượt', passes.length ? avg.toLocaleString('vi-VN') : '—')}
      </div>
      {passes.length > 0
        ? <PassTable passes={passes} cam={cam} className="max-h-[45vh]" />
        : <p className="rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-400">Đưa tem qua khung, mỗi lượt hiện một dòng ở đây.</p>}
    </div>
  )
}
