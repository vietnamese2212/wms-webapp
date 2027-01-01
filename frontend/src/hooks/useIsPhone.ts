import { useEffect, useState } from 'react'

/** Màn điện thoại (dưới sm = 640 px) */
export function useIsPhone() {
  const [p, setP] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 639px)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)')
    const h = () => setP(mq.matches)
    mq.addEventListener('change', h)
    return () => mq.removeEventListener('change', h)
  }, [])
  return p
}
