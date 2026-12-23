import { useEffect, useRef } from 'react'
import { openLayer } from '@/lib/backStack'

/** Đặt trong Content của Sheet / Dialog: nút Quay lại đóng lớp này thay vì rời trang (xem lib/backStack.ts). */
export function BackLayer() {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = ref.current?.closest<HTMLElement>('[role=dialog], [role=alertdialog]')
    return el ? openLayer(el) : undefined
  }, [])
  return <span ref={ref} hidden />
}
