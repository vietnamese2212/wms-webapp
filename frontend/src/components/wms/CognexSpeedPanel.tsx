// Khung "Đo tốc độ" khi Quét loạt lấy mã từ camera nối máy tính (Cognex / Sentech): mỗi lượt tem đi qua một dòng — đọc được mấy lần, nằm trong khung bao lâu,
// tốc độ ước tính. Danh sách mã bên phải chỉ ghi mã MỚI nên tem chạy qua lần hai không hiện gì; khung này cho thấy từng lượt.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { LINKED_CAMS, type CognexCam } from '@/utils/cognexCam'
import { addHits, estimateKmh, shotRate, PASS_GAP_MS, type CognexPass } from '@/utils/cognexPasses'
import { isValidTem } from '@/utils/qr'
import { InfoTip } from '@/components/shared/InfoTip'

const SHOW = 12
const hhmmss = (t: number) => {
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}.${String(d.getMilliseconds()).padStart(3, '0').slice(0, 1)}`
}
const readsTone = (n: number) => (n >= 3 ? 'text-green-700' : n === 2 ? 'text-amber-600' : 'text-red-600')

export default function CognexSpeedPanel({ cam }: { cam: CognexCam }) {
  const { fieldM, fieldNote } = LINKED_CAMS[cam.kind]
  const [passes, setPasses] = useState<CognexPass[]>([])
  const [rate, setRate] = useState(0)
  const samples = useRef<{ now: number; shots: number }[]>([])
  const rateRef = useRef(0)
  useEffect(() => cam.onHits(b => {
    if (b.shots != null) {
      const s = samples.current
      if (s.length && b.shots < s[s.length - 1].shots) s.length = 0   // cầu nối khởi động lại
      s.push({ now: b.now, shots: b.shots }); while (s.length > 40) s.shift()
      rateRef.current = shotRate(s); setRate(rateRef.current)
    }
    if (b.hits.length) setPasses(p => addHits(p, b.hits))
  }), [cam])

  const reads = passes.reduce((n, p) => n + p.reads, 0)
  const minReads = passes.length ? Math.min(...passes.map(p => p.reads)) : 0
  const avg = passes.length ? Math.round((reads / passes.length) * 10) / 10 : 0
  const recent = passes.slice(-SHOW).reverse()
  const tip = (
    <div className="space-y-1 text-xs">
      <p>Mỗi lần tem đi qua khung là một lượt. Cùng một mã đọc lại trong vòng {PASS_GAP_MS} ms vẫn tính là lượt đó.</p>
      <p><b>Số lần đọc</b> trong một lượt: <span className="text-green-700">≥ 3 còn dư</span>, <span className="text-amber-600">2 sát</span>, <span className="text-red-600">1 vừa đủ</span>. Chạy nhanh hơn mức có số 1 thì sẽ trượt.</p>
      <p><b>Tốc độ ước tính</b> lấy khung rộng {Math.round(fieldM * 100)} cm ({fieldNote}, tem chạy ngang) chia cho thời gian tem nằm trong khung. Đặt camera xa hơn hoặc tem chạy dọc khung thì số này lệch.</p>
      <p>Lượt tem không đọc được lần nào thì không hiện: tự đếm số lần cho tem chạy qua rồi so với ô <b>Lượt tem qua</b>.</p>
    </div>
  )
  const stat = (label: string, value: ReactNode, cls = 'text-slate-800') => (
    <div className="rounded bg-slate-50 px-2 py-1"><div className="text-[10px] text-slate-500 whitespace-nowrap">{label}</div><div className={`text-base font-bold tabular-nums ${cls}`}>{value}</div></div>
  )
  return (
    <div className="mt-2 rounded-lg border border-slate-200 px-2 py-1.5" data-testid="cognex-speed">
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold text-slate-700">Đo tốc độ</span>
        <InfoTip tip={tip} />
        <button type="button" className="ml-auto rounded border border-slate-300 bg-white px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-50"
          onClick={() => setPasses([])} data-testid="cognex-speed-reset">Xóa số đo</button>
      </div>
      <div className="mt-1.5 grid grid-cols-3 sm:grid-cols-5 gap-1.5">
        {stat('Chụp / giây', rate || '—')}
        {stat('Lượt tem qua', passes.length)}
        {stat('Lần đọc', reads)}
        {stat('Ít nhất / lượt', passes.length ? minReads : '—', passes.length ? readsTone(minReads) : undefined)}
        {stat('TB / lượt', passes.length ? avg : '—')}
      </div>
      {recent.length > 0 && (
        <div className="mt-1.5 overflow-x-auto">
          <table className="w-full text-[11px]">
            <thead>
              <tr className="text-[10px] text-slate-500 text-left">
                <th className="whitespace-nowrap font-medium py-0.5 pr-2">Giờ</th>
                <th className="whitespace-nowrap font-medium py-0.5 pr-2">Mã</th>
                <th className="whitespace-nowrap font-medium py-0.5 pr-2 text-right">Lần đọc</th>
                <th className="whitespace-nowrap font-medium py-0.5 pr-2 text-right">Trong khung</th>
                <th className="whitespace-nowrap font-medium py-0.5 text-right">≈ km/h</th>
              </tr>
            </thead>
            <tbody>
              {recent.map(p => {
                const kmh = estimateKmh(p, rateRef.current || rate, fieldM)
                return (
                  <tr key={`${p.key}@${p.first}`} className="border-t border-slate-100">
                    <td className="whitespace-nowrap py-0.5 pr-2 tabular-nums text-slate-500">{hhmmss(p.first)}</td>
                    <td className={`whitespace-nowrap py-0.5 pr-2 font-mono truncate max-w-[96px] sm:max-w-[180px] ${isValidTem(p.text) ? 'text-slate-800' : 'text-red-600'}`} title={p.text}>{p.text}</td>
                    <td className={`whitespace-nowrap py-0.5 pr-2 text-right font-bold tabular-nums ${readsTone(p.reads)}`}>{p.reads}</td>
                    <td className="whitespace-nowrap py-0.5 pr-2 text-right tabular-nums">{p.last - p.first} ms</td>
                    <td className="whitespace-nowrap py-0.5 text-right tabular-nums">{kmh ?? '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {!recent.length && <p className="mt-1.5 text-xs text-slate-400">Cho tem chạy qua khung — mỗi lượt hiện một dòng ở đây.</p>}
    </div>
  )
}
