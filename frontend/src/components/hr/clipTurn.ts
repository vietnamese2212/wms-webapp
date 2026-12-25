// LƯỢT PHÁT CLIP — cả màn chỉ chạy MỘT clip mỗi lúc: clip đang nằm trong khung nhìn, từ trên xuống, xong thì tới clip kế, mỗi clip một lần.
// Phim nhiều bước (RuleFilm) đang chạy hoặc đang mở lớn một clip thì các clip nhỏ chờ. Người xem đặt "giảm chuyển động" hoặc tiết kiệm dữ liệu thì không tự chạy.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

export type Turn = 'on' | 'next' | 'off'
type Card = { el: HTMLElement; seen: boolean; done: boolean; turn: Turn; set: (t: Turn) => void }

export const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
const thrifty = () => (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true

const cards = new Set<Card>()
const busy = () => [...document.querySelectorAll<HTMLVideoElement>('video[data-rule-film], video[data-clip-large]')]
  .some(v => !v.error && (!v.paused || (v.preload === 'auto' && v.currentTime === 0)))

function deal() {
  const wait = [...cards].filter(c => c.seen && !c.done).sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
  const on = busy() ? undefined : wait.find(c => c.turn === 'on') ?? wait[0]
  const next = on && wait.find(c => c !== on)
  for (const c of cards) {
    const t: Turn = c === on ? 'on' : c === next ? 'next' : 'off'
    if (c.turn !== t) { c.turn = t; c.set(t) }
  }
}
let queued = 0
export function redeal() { cancelAnimationFrame(queued); queued = requestAnimationFrame(deal) }

/** Lượt của một ô clip; gọi finish() khi clip chạy hết hoặc không phát được. */
export function useClipTurn(box: RefObject<HTMLElement>, enabled: boolean): { turn: Turn; finish: () => void } {
  const [turn, setTurn] = useState<Turn>('off')
  const card = useRef<Card | null>(null)
  useEffect(() => {
    const el = box.current
    if (!el || !enabled || calm() || thrifty() || typeof IntersectionObserver !== 'function') return
    const c: Card = { el, seen: false, done: false, turn: 'off', set: setTurn }
    card.current = c
    if (!cards.size) for (const ev of ['play', 'pause', 'ended', 'error']) document.addEventListener(ev, redeal, true)
    cards.add(c)
    const io = new IntersectionObserver(es => { c.seen = es[es.length - 1].isIntersecting; redeal() }, { threshold: 0.6 })
    io.observe(el)
    return () => {
      io.disconnect(); cards.delete(c); card.current = null; setTurn('off')
      if (!cards.size) for (const ev of ['play', 'pause', 'ended', 'error']) document.removeEventListener(ev, redeal, true)
      redeal()
    }
  }, [box, enabled])
  const finish = useCallback(() => { if (card.current) card.current.done = true; redeal() }, [])
  return { turn, finish }
}
