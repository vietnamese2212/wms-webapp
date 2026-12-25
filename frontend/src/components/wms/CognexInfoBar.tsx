// Dải thông số khi màn quét lấy hình từ camera nối máy tính (Cognex / Sentech): độ nét (để vặn ống kính), tốc độ, sáng hơn / tối hơn, lỗi kết nối.
import { useEffect, useState } from 'react'
import { FOCUS_OK, type CognexCam } from '@/utils/cognexCam'

export default function CognexInfoBar({ cam }: { cam: CognexCam }) {
  const [info, setInfo] = useState(cam.info)
  useEffect(() => cam.onChange(() => setInfo(cam.info())), [cam])
  const btn = 'rounded border border-slate-300 bg-white px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-50'
  return (
    <div className="mt-2 rounded-lg border border-slate-200 px-2 py-1.5" data-testid="cognex-info">
      {info.problem && <p className="mb-1 rounded border border-red-200 bg-red-50 px-2 py-1 text-xs text-red-700">{info.problem}</p>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
        <span title="Để một tem pallet ở giữa khung, vặn vòng lấy nét sao cho số này cao nhất rồi siết ốc hãm">Độ nét giữa khung <b className={`text-base tabular-nums ${info.focus >= FOCUS_OK ? 'text-green-700' : 'text-red-600'}`}>{info.focus}</b> · cần ≥ {FOCUS_OK} · cao nhất {info.focusMax}</span>
        <span className="tabular-nums">{info.fps} khung/s</span>
        <span className="tabular-nums" title="Phơi sáng và khuếch đại, máy tự chỉnh. Khuếch đại cao là thiếu sáng, cần thêm đèn">Phơi {(info.exposureMs < 10 ? Math.round(info.exposureMs * 10) / 10 : Math.round(info.exposureMs)).toLocaleString('vi-VN')} ms · khuếch đại {Math.round(info.gain)}×</span>
        <span className="ml-auto inline-flex gap-1">
          <button type="button" className={btn} onClick={() => cam.bias(-1)}>Tối hơn</button>
          <button type="button" className={btn} onClick={() => cam.bias(1)}>Sáng hơn</button>
        </span>
      </div>
    </div>
  )
}
