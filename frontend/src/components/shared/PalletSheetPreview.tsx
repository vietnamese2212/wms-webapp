// XEM TRƯỚC TỜ A4 TEM PALLET (4 tem / tờ) — dùng chung cho In tem pallet, Lịch sử in và lô Nhập upload.
// Tờ vẽ đúng khổ thật 210×297 mm rồi thu nhỏ cho MỘT TỜ lọt trọn khung nhìn; vùng in thật (PalletPrintArea) không liên quan nên khổ in không đổi.
// Tờ ngoài tầm nhìn chỉ giữ chỗ: ảnh QR của vài trăm tem mà vẽ cùng lúc là máy đứng vài giây.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { QrCode } from 'lucide-react'
import { PalletLabel, chunkLabels, type LabelData } from '@/components/shared/palletLabel'

const A4_W_PX = 793.7, A4_H_PX = 1122.5   // 210 mm / 297 mm ở 96 dpi

function Sheet({ labels, scale }: { labels: LabelData[]; scale: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || near) return
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { setNear(true); io.disconnect() } }, { rootMargin: '800px' })
    io.observe(el)
    return () => io.disconnect()
  }, [near])
  return (
    <div ref={ref} className="pl-sheet mx-auto grid grid-cols-2 grid-rows-2 overflow-hidden bg-white shadow-sm" style={{ width: '210mm', height: '297mm', zoom: scale }} data-testid="label-sheet">
      {near && labels.map(d => <PalletLabel key={d.key} d={d} />)}
    </div>
  )
}

export function PalletSheetPreview({ labels, empty, className = '' }: { labels: LabelData[]; empty: ReactNode; className?: string }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(0.5)
  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const recompute = () => {
      const cs = getComputedStyle(el)   // trừ đúng phần đệm của khung để tờ lọt trọn, không dư thanh cuộn
      const availW = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 6
      const availH = Math.min(el.clientHeight || window.innerHeight, window.innerHeight) - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - 6
      if (availW > 0) setScale(Math.max(0.28, Math.min(1, availW / A4_W_PX, availH / A4_H_PX)))
    }
    recompute()
    const ro = new ResizeObserver(recompute)
    ro.observe(el)
    window.addEventListener('resize', recompute)
    return () => { ro.disconnect(); window.removeEventListener('resize', recompute) }
  }, [])
  const sheets = chunkLabels(labels)
  return (
    <div ref={boxRef} className={`overflow-auto bg-slate-100 p-2 sm:p-4 ${className}`}>
      {labels.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-full min-h-[30vh] text-slate-400">
          <QrCode className="h-10 w-10 opacity-30 mb-2" />
          <p className="text-sm text-center px-4">{empty}</p>
        </div>
      ) : (
        // khoá theo tem đầu tờ: đổi tập tem thì tờ khác hẳn được vẽ lại, tờ giữ nguyên không chớp
        <div className="mx-auto space-y-4">{sheets.map((s, i) => <Sheet key={`${i}-${s[0].key}`} labels={s} scale={scale} />)}</div>
      )}
    </div>
  )
}
