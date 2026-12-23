// CẢNH HOẠT HÌNH VẼ SẴN (23/12/2026) — minh hoạ thao tác của một quy định, 3–4 nhịp, khoảng 9 giây. Vẽ bằng SVG nên không có tệp video.
// Quy định chọn cảnh qua `hr_rules.clip_scene`. Lời dưới cảnh chỉ tả hình đang vẽ, KHÔNG ghi con số của quy định (số nằm ở clip chữ,
// lấy từ ý đã khai) ⇒ sửa số trong quy định thì cảnh không nói sai. Thêm cảnh: thêm một mục vào SCENES.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'

const STEP_MS = 2200
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** Chạy lần lượt 1..total, chỉ bắt đầu khi cuộn tới (trang kết quả có nhiều clip). Người tắt chuyển động thấy ngay nhịp cuối. */
export function useStepper(total: number, stepMs: number) {
  const box = useRef<HTMLDivElement>(null)
  const [step, setStep] = useState(0)
  const [run, setRun] = useState(false)
  useEffect(() => {
    if (!box.current || !total) return
    if (reduced() || typeof IntersectionObserver !== 'function') { setStep(total); return }
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { setRun(true); io.disconnect() } }, { threshold: 0.6 })
    io.observe(box.current)
    return () => io.disconnect()
  }, [total])
  useEffect(() => {
    if (!run || step >= total) return
    const id = setTimeout(() => setStep(s => s + 1), step === 0 ? 400 : stepMs)
    return () => clearTimeout(id)
  }, [run, step, total, stepMs])
  return { box, step }
}

const CSS = `
.rs-m{transition:transform .9s ease-out,opacity .5s ease-out}
@keyframes rs-shake{0%,100%{transform:rotate(0)}25%{transform:rotate(-9deg)}75%{transform:rotate(9deg)}}
@keyframes rs-puff{0%{opacity:0;transform:translate(0,0)}40%{opacity:.8}100%{opacity:0;transform:translate(-22px,-12px)}}
@keyframes rs-flash{0%,100%{opacity:0}30%{opacity:.9}}
.rs-shake{animation:rs-shake .35s ease-in-out 4}.rs-puff{animation:rs-puff 1.1s ease-out 2 both}.rs-flash{animation:rs-flash .7s ease-out 2 both}
@media (prefers-reduced-motion:reduce){.rs-m{transition:none}.rs-shake,.rs-puff,.rs-flash{animation:none}}`

// ── Hình dùng chung ──
const at = (x: number, y: number, extra = ''): CSSProperties => ({ transform: `translate(${x}px,${y}px) ${extra}` })
function Move({ x, y, show = true, extra, children }: { x: number; y: number; show?: boolean; extra?: string; children: ReactNode }) {
  return <g className="rs-m" style={{ ...at(x, y, extra), opacity: show ? 1 : 0 }}>{children}</g>
}
const T = ({ x, y, c = '#0f172a', s = 12, children }: { x: number; y: number; c?: string; s?: number; children: ReactNode }) =>
  <text x={x} y={y} fontSize={s} fontWeight={700} fill={c} textAnchor="middle">{children}</text>
/** Người cao 62, chân đứng ở y=62; `arm` = góc tay phải */
function Man({ vest = '#f97316', arm = 0, phone = false }: { vest?: string; arm?: number; phone?: boolean }) {
  return (
    <g>
      <rect x="5" y="44" width="6" height="18" rx="2" fill="#334155" /><rect x="13" y="44" width="6" height="18" rx="2" fill="#334155" />
      <rect x="3" y="20" width="18" height="27" rx="5" fill={vest} /><rect x="3" y="33" width="18" height="4" fill="#e2e8f0" />
      <g className="rs-m" style={{ transformOrigin: '19px 24px', transform: `rotate(${arm}deg)` }}>
        <path d="M19 24 L34 27" stroke={vest} strokeWidth="6" strokeLinecap="round" /><circle cx="36" cy="27" r="3.2" fill="#fcd9b6" />
        {phone && <rect x="37" y="19" width="6" height="11" rx="1.5" fill="#0f172a" />}
      </g>
      <circle cx="12" cy="11" r="8.5" fill="#fcd9b6" /><path d="M2.500 9 a9.500 9 0 0 1 19 0 z" fill="#facc15" /><circle cx="15" cy="12" r="1.200" fill="#0f172a" />
    </g>
  )
}
const Box = ({ x, y, bad }: { x: number; y: number; bad?: boolean }) => bad
  ? <path d={`M${x} ${y + 3} l5 -3 l4 4 l7 -3 l-1 6 l2 7 l-17 0 l2 -5 z`} fill="#d6a56a" stroke="#b91c1c" strokeWidth="1.2" />
  : <g><rect x={x} y={y} width="17" height="14" fill="#d6a56a" stroke="#92400e" strokeWidth="1" /><path d={`M${x + 8.5} ${y} v5`} stroke="#92400e" /></g>
/** Pallet rộng 54, mặt đáy ở y=0 (vẽ ngược lên) */
function Pallet({ boxes = 6 }: { boxes?: number }) {
  return (
    <g>
      <rect x="0" y="-5" width="54" height="5" fill="#a16207" />
      {Array.from({ length: boxes }, (_, i) => <Box key={i} x={1.5 + (i % 3) * 17} y={-19 - Math.floor(i / 3) * 14} />)}
    </g>
  )
}
/** Xe nâng quay phải, bánh ở y=0; `lift` = độ cao càng */
function Forklift({ lift = 0, children }: { lift?: number; children?: ReactNode }) {
  return (
    <g>
      <path d="M4 -10 v-18 h16 l6 -22 h16 v40 z" fill="#f59e0b" /><rect x="24" y="-46" width="15" height="17" fill="#e0f2fe" />
      <rect x="44" y="-66" width="4" height="62" fill="#475569" />
      <g className="rs-m" style={at(0, -lift)}><path d="M46 -14 v11 h46" stroke="#1e293b" strokeWidth="3" fill="none" /><g transform="translate(50,-4)">{children}</g></g>
      <circle cx="13" cy="-7" r="7" fill="#0f172a" /><circle cx="37" cy="-7" r="7" fill="#0f172a" />
    </g>
  )
}
/** Xe tải quay phải, bánh ở y=0; thùng mở phía sau (trái) */
function Truck({ open = false, children }: { open?: boolean; children?: ReactNode }) {
  return (
    <g>
      <rect x="0" y="-62" width="84" height="50" fill={open ? '#f1f5f9' : '#e2e8f0'} stroke="#64748b" strokeWidth="1.5" />
      <g transform="translate(15,-13)">{children}</g>
      <path d="M86 -12 v-36 h16 l12 16 v20 z" fill="#2563eb" /><path d="M91 -43 h9 l8 12 h-17 z" fill="#e0f2fe" />
      <circle cx="18" cy="-7" r="8" fill="#0f172a" /><circle cx="70" cy="-7" r="8" fill="#0f172a" /><circle cx="101" cy="-7" r="8" fill="#0f172a" />
    </g>
  )
}
const Badge = ({ x, y, ok, show }: { x: number; y: number; ok: boolean; show: boolean }) => (
  <Move x={x} y={y} show={show}>
    <circle r="13" fill={ok ? '#16a34a' : '#dc2626'} stroke="#fff" strokeWidth="2" />
    <path d={ok ? 'M-6 0 l4 5 l8 -9' : 'M-5 -5 l10 10 M5 -5 l-10 10'} stroke="#fff" strokeWidth="3" fill="none" strokeLinecap="round" />
  </Move>
)
const Floor = () => <rect x="0" y="134" width="320" height="16" fill="#cbd5e1" />

// ── Từng cảnh: lời của mỗi nhịp + hình theo nhịp `s` (0 = lúc mở) ──
type Scene = { value: string; label: string; steps: { text: string; ok: boolean }[]; draw: (s: number) => ReactNode }
const ok = (text: string) => ({ text, ok: true }), no = (text: string) => ({ text, ok: false })

function Charger(s: number) {
  const pulled = s === 3
  const latch = (y: number, dir: number) => <g className="rs-m" style={{ transformOrigin: `196px ${y}px`, transform: `rotate(${s >= 2 && s < 4 ? dir * 55 : 0}deg)` }}><rect x="164" y={y - 4} width="36" height="8" rx="3" fill="#f97316" /></g>
  return (
    <>
      <Floor />
      <rect x="18" y="30" width="58" height="104" rx="5" fill="#334155" /><rect x="27" y="40" width="40" height="20" rx="2" fill={s >= 1 ? '#fecaca' : '#bbf7d0'} />
      <T x={47} y={54} c={s >= 1 ? '#b91c1c' : '#15803d'} s={11}>{s >= 1 ? 'DỪNG' : 'SẠC'}</T>
      <circle cx="47" cy="84" r={s === 1 ? 10 : 12} fill="#dc2626" stroke="#fff" strokeWidth="2" /><T x={47} y={112} c="#fff" s={11}>STOP</T>
      <Move x={s === 0 ? 96 : s === 1 ? 62 : 104} y={s === 1 ? 84 : 112} show={s < 2}><circle r="6" fill="#fcd9b6" stroke="#b45309" /></Move>
      <rect x="196" y="58" width="112" height="76" rx="8" fill="#f59e0b" /><rect x="190" y="70" width="14" height="44" rx="2" fill="#1e293b" /><T x={254} y={100} c="#78350f">XE NÂNG</T>
      <Move x={pulled ? -46 : 0} y={0}>
        <path d={pulled ? 'M140 92 C128 92 128 122 122 126' : 'M140 92 C110 92 100 122 76 120'} stroke="#0f172a" strokeWidth="6" fill="none" />
        <g className={s >= 4 ? 'rs-shake' : ''} style={{ transformOrigin: '190px 92px' }}><rect x="138" y="76" width="44" height="32" rx="5" fill="#475569" /><rect x="182" y="82" width="9" height="20" fill="#94a3b8" /></g>
      </Move>
      {pulled && <path d="M76 120 L76 126" stroke="#0f172a" strokeWidth="6" />}
      {latch(70, 1)}{latch(114, -1)}
      <Move x={0} y={0} show={pulled}><path d="M184 48 H112 m0 0 l10 -7 m-10 7 l10 7" stroke="#16a34a" strokeWidth="4" fill="none" strokeLinecap="round" /></Move>
      <Badge x={160} y={44} ok={false} show={s >= 4} />
    </>
  )
}

function Drop(s: number) {
  return (
    <>
      <Floor />
      <g transform="translate(6,134)"><Forklift lift={34}><Pallet boxes={5} /></Forklift></g>
      <Move x={s === 0 ? 92 : s < 3 ? 122 : 201} y={s === 0 ? 63 : s < 3 ? 119 : 114} extra={s === 1 || s === 2 ? 'rotate(8deg)' : ''}><Box x={0} y={0} bad={s >= 1} /></Move>
      <Move x={s === 2 ? 158 : 150} y={72} show={s >= 2}><g transform={s === 2 ? 'translate(24,0) scale(-1,1)' : ''}><Man phone={s === 2} arm={s === 2 ? 0 : 20} /></g></Move>
      {s === 2 && <circle className="rs-flash" cx="136" cy="96" r="16" fill="#fef08a" />}
      <Move x={0} y={0} show={s >= 3}><rect x="194" y="128" width="42" height="6" fill="#a16207" /><rect x="178" y="78" width="72" height="17" rx="3" fill="#fee2e2" stroke="#dc2626" /><T x={214} y={91} c="#b91c1c" s={11}>HÀNG MÓP</T></Move>
      <Move x={0} y={0} show={s >= 4}><g transform="translate(256,134)"><Pallet boxes={6} /></g><rect x="253" y="78" width="60" height="17" rx="3" fill="#e0f2fe" stroke="#0369a1" /><T x={283} y={91} c="#0369a1" s={11}>BAO GÓI</T></Move>
      <Badge x={283} y={58} ok={false} show={s >= 4} />
    </>
  )
}

function Merge(s: number) {
  const tag = (x: number, hold: boolean, on: boolean) => <Move x={x} y={62} show={on}><rect x="-27" y="-13" width="54" height="20" rx="4" fill={hold ? '#dc2626' : '#16a34a'} /><T x={0} y={2} c="#fff">{hold ? 'HOLD' : 'OK'}</T></Move>
  return (
    <>
      <Floor />
      <g transform="translate(30,134)"><Pallet boxes={6} /></g><g transform="translate(236,134)"><Pallet boxes={6} /></g>
      <rect x="46" y="106" width="20" height="14" fill="#fff" stroke="#0f172a" /><rect x="252" y="106" width="20" height="14" fill="#fff" stroke="#0f172a" />
      <Move x={s <= 1 ? 104 : 190} y={72}><g transform={s <= 1 ? 'translate(24,0) scale(-1,1)' : ''}><Man phone arm={12} /></g></Move>
      {s === 1 && <path d="M88 103 L66 107 L66 119 Z" fill="#ef4444" opacity=".45" />}
      {s === 2 && <path d="M230 103 L252 107 L252 119 Z" fill="#ef4444" opacity=".45" />}
      {tag(57, false, s >= 1)}{tag(263, true, s >= 2)}
      <Move x={0} y={0} show={s >= 3}><path d="M98 44 H222 m0 0 l-10 -7 m10 7 l-10 7" stroke="#94a3b8" strokeWidth="4" fill="none" strokeLinecap="round" /></Move>
      <Badge x={160} y={44} ok={false} show={s >= 3} />
    </>
  )
}

function ColdLoad(s: number) {
  return (
    <>
      <Floor />
      <rect x="0" y="30" width="94" height="104" fill="#dbeafe" stroke="#60a5fa" strokeWidth="2" /><T x={46} y={48} c="#1d4ed8">KHO LẠNH</T><T x={46} y={66} c="#1d4ed8" s={14}>❄</T>
      <g transform="translate(200,134)"><Truck open /></g>
      <Move x={s <= 1 ? (s === 0 ? 8 : 34) : s === 2 ? 212 : 118} y={s === 2 ? 121 : 134}><g transform={s === 2 ? 'scale(.95)' : ''}><Pallet boxes={6} /></g></Move>
      <Move x={0} y={0} show={s === 2}><path d="M104 66 H188 m0 0 l-10 -7 m10 7 l-10 7" stroke="#16a34a" strokeWidth="4" fill="none" strokeLinecap="round" /></Move>
      {s >= 3 && [0, 1, 2].map(i => <circle key={i} className="rs-puff" cx={192 - i * 9} cy={120 - i * 8} r={8 + i * 2} fill="#64748b" style={{ animationDelay: `${i * 0.15}s` }} />)}
      <Move x={0} y={0} show={s >= 3}><circle cx="136" cy="112" r="3" fill="#57534e" /><circle cx="152" cy="121" r="4" fill="#57534e" /><circle cx="162" cy="106" r="2.500" fill="#57534e" /></Move>
      <Badge x={145} y={76} ok={false} show={s >= 3} />
    </>
  )
}

function Weigh(s: number) {
  const gone = s >= 4
  return (
    <>
      <Floor />
      <rect x="24" y="130" width="140" height="8" fill="#475569" />
      <rect x="170" y="22" width="72" height="28" rx="4" fill="#0f172a" /><T x={206} y={41} c={gone ? '#4ade80' : '#f87171'} s={13}>{s === 0 ? 'CÂN…' : gone ? 'XONG' : 'LỆCH'}</T><rect x="204" y="50" width="4" height="22" fill="#475569" />
      <Move x={gone ? 196 : 34} y={gone ? 134 : 130}><Truck open={s === 2}>{s === 2 ? <Pallet boxes={6} /> : null}</Truck></Move>
      <Move x={s === 2 ? 4 : 176} y={72} show={!gone}><Man arm={s === 2 ? -15 : 10} phone={s === 1} /></Move>
      <Move x={244} y={60} show={s === 3}>
        <rect x="-6" y="0" width="68" height="66" rx="3" fill="#fff" stroke="#475569" strokeWidth="2" /><T x={28} y={15} s={11}>BIÊN BẢN</T>
        <path d="M8 24 h38 M8 32 h38" stroke="#cbd5e1" strokeWidth="2" /><path d="M8 46 q5 -9 9 0 t9 0 M30 46 q4 -9 8 0 t8 0 M8 58 q5 -9 9 0 t9 0 M30 58 q4 -9 8 0 t8 0" stroke="#1d4ed8" strokeWidth="1.800" fill="none" />
      </Move>
      <Badge x={92} y={46} ok show={gone} />
    </>
  )
}

export const SCENES: Scene[] = [
  { value: 'charger', label: 'Rút sạc xe nâng', draw: Charger, steps: [ok('Bấm Stop'), ok('Tháo hết chốt trên và chốt dưới'), ok('Rút thẳng, dứt khoát'), no('Không lắc đầu sạc')] },
  { value: 'drop', label: 'Làm rơi hàng', draw: Drop, steps: [no('Hàng rơi khỏi càng, bị móp'), ok('Chụp ảnh, báo lên nhóm'), ok('Để riêng hàng móp lên pallet'), no('Không tự lấy hàng của bao gói')] },
  { value: 'merge', label: 'Quét tem khi dồn hàng', draw: Merge, steps: [ok('Quét tem pallet đi'), ok('Quét tem pallet đến'), no('Hiện HOLD: dừng lại, không dồn')] },
  { value: 'cold_load', label: 'Hàng lạnh lên xe tải', draw: ColdLoad, steps: [ok('Lấy hàng từ trong kho'), ok('Đưa thẳng lên xe tải'), no('Không để ngoài đường, sau đuôi xe')] },
  { value: 'weigh', label: 'Cân xe bị lệch', draw: Weigh, steps: [no('Cân lệch: báo nhóm, lập biên bản'), ok('Kiểm tra hàng tại xe'), ok('Ký biên bản'), ok('Cho xe đi, lưu biên bản và phiếu cân')] },
]
export const sceneOf = (code: string | null | undefined) => SCENES.find(x => x.value === code) ?? null

export function RuleScene({ code }: { code: string | null | undefined }) {
  const sc = sceneOf(code)
  const { box, step } = useStepper(sc?.steps.length ?? 0, STEP_MS)
  if (!sc) return null
  const cur = sc.steps[step - 1]
  return (
    <div ref={box} data-testid="rule-scene" data-step={step} role="img" aria-label={`${sc.label}: ${sc.steps.map(x => x.text).join('; ')}`}>
      <style>{CSS}</style>
      <svg viewBox="0 0 320 150" className="w-full max-w-[420px] mx-auto rounded-md bg-white border border-slate-200 block" aria-hidden>{sc.draw(step)}</svg>
      <p className={`mt-1 min-h-5 text-center text-xs font-semibold ${cur && !cur.ok ? 'text-red-700' : 'text-slate-800'}`}>{cur ? `${step}/${sc.steps.length} · ${cur.text}` : ''}</p>
    </div>
  )
}
