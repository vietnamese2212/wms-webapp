// Hình trực tiếp của một trạm camera (máy quấn · xe nâng), kèm khung bám theo mã. Hình co cho vừa chỗ còn lại của trang, không phải cuộn.
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createQrLock } from '@/utils/qrLock'
import { drawGrayBmp, type StationFrame } from '@/utils/wrapCam'

/** `view(after)`: hình mới hơn hình `after`, null khi trạm tắt / mất camera. */
export function StationView({ running, view, label, name }: { running: boolean; view: (after: number) => Promise<StationFrame | null>; label: string; name: string }) {
  const [ratio, setRatio] = useState(0)                                    // tỉ lệ ngang / dọc của hình; 0 = chưa có hình
  const viewRef = useRef<HTMLCanvasElement>(null), lockRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    setRatio(0)
    if (!running || !lockRef.current) return
    let stop = false
    const lock = createQrLock(lockRef.current), keep: { image?: ImageData } = {}
    void (async () => {
      for (let next: Promise<StationFrame | null> | null = null; !stop;) {
        const f: StationFrame | null = document.hidden ? null : await (next ?? view(0))
        next = f && !stop ? view(f.id) : null                             // xin hình kế ngay trong lúc vẽ hình này: hình về đều, không giật
        if (stop) return
        if (!f || !viewRef.current || !drawGrayBmp(viewRef.current, f.bmp, keep)) { lock.update([]); await new Promise(r => window.setTimeout(r, 500)); continue }
        lock.update(f.marks); setRatio(viewRef.current.width / viewRef.current.height)      // vẽ thẳng lên canvas, không dựng lại cả màn theo từng hình
      }
    })()
    return () => { stop = true; lock.stop() }
  }, [running, view])
  return (
    // khung xanh phủ đúng lên hình nên hộp bên trong mang đúng tỉ lệ hình
    <div className="flex h-[min(55dvh,calc(92vw/var(--r)))] shrink-0 items-start justify-center [container-type:size] lg:h-auto lg:min-h-48 lg:flex-1 lg:shrink" style={{ '--r': ratio || 1.2 } as CSSProperties} data-testid={`${name}-view-area`}>
      <div className="relative overflow-hidden rounded-xl bg-slate-900" style={{ width: 'min(100cqw, calc(100cqh * var(--r)))', aspectRatio: 'var(--r)' }} data-testid={`${name}-view`}>
        <canvas ref={viewRef} role="img" aria-label={label} className={ratio ? 'block h-full w-full select-none' : 'hidden'} />
        {!ratio && <div className="flex h-full items-center justify-center p-4 text-center text-xs text-slate-400">{running ? 'Đang chờ hình camera…' : 'Bấm "Bắt đầu theo dõi" để mở camera'}</div>}
        <canvas ref={lockRef} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" data-testid={`${name}-lock`} />
      </div>
    </div>
  )
}
