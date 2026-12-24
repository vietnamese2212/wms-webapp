// CLIP CHỮ TỰ SINH (23/12/2026) — nhân vật hoạt hình cầm bảng, từng dòng đúng ✓ / sai ✗ của quy định hiện lần lượt.
// Nội dung lấy từ chính ý đã khai (backend utils/ruleQuiz.clipOf) nên quy định nào cũng có, đổi số thì clip đổi theo.
import { useState } from 'react'
import { ExternalLink, RotateCcw } from 'lucide-react'
import { RuleScene, sceneOf, useStepper } from './RuleScene'

export type ClipCard = { title: string; numbered: boolean; lines: { text: string; ok: boolean }[] }
const STEP_MS = 1100
const VESTS = ['#f97316', '#eab308', '#16a34a']
const HATS = ['#facc15', '#f8fafc', '#38bdf8']

const CSS = `
@keyframes rc-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes rc-nod{0%,100%{transform:rotate(0)}30%{transform:rotate(7deg)}60%{transform:rotate(-2deg)}}
@keyframes rc-no{0%,100%{transform:translateX(0)}20%{transform:translateX(-3px)}40%{transform:translateX(3px)}60%{transform:translateX(-3px)}80%{transform:translateX(3px)}}
@keyframes rc-point{0%,100%{transform:rotate(0)}50%{transform:rotate(-9deg)}}
.rc-line{animation:rc-in .35s ease-out both}.rc-nod{animation:rc-nod .7s ease-out}.rc-no{animation:rc-no .6s ease-out}.rc-arm{animation:rc-point .7s ease-out}
@media (prefers-reduced-motion:reduce){.rc-line,.rc-nod,.rc-no,.rc-arm{animation:none}}`

function Worker({ mood, look, beat }: { mood: 'idle' | 'ok' | 'no'; look: number; beat: number }) {
  const vest = VESTS[look % VESTS.length], hat = HATS[Math.floor(look / 3) % HATS.length]
  const head = { transformOrigin: '50px 52px' } as const
  return (
    <svg viewBox="0 0 100 150" className="h-32 w-[84px] shrink-0" aria-hidden>
      <rect x="34" y="112" width="13" height="30" rx="4" fill="#334155" /><rect x="53" y="112" width="13" height="30" rx="4" fill="#334155" />
      <rect x="31" y="138" width="18" height="8" rx="3" fill="#0f172a" /><rect x="51" y="138" width="18" height="8" rx="3" fill="#0f172a" />
      <rect x="28" y="62" width="44" height="56" rx="11" fill={vest} />
      <rect x="28" y="86" width="44" height="6" fill="#e2e8f0" /><rect x="28" y="100" width="44" height="6" fill="#e2e8f0" />
      <rect x="18" y="66" width="12" height="38" rx="6" fill={vest} /><circle cx="24" cy="106" r="6" fill="#fcd9b6" />
      <g key={`a${beat}`} className={beat ? 'rc-arm' : ''} style={{ transformOrigin: '72px 72px' }}>
        <path d="M68 70 L92 58" stroke={vest} strokeWidth="12" strokeLinecap="round" /><circle cx="94" cy="57" r="6" fill="#fcd9b6" />
      </g>
      <g key={`h${beat}`} className={mood === 'ok' ? 'rc-nod' : mood === 'no' ? 'rc-no' : ''} style={head}>
        <circle cx="50" cy="40" r="20" fill="#fcd9b6" />
        <path d="M28 34 a22 20 0 0 1 44 0 z" fill={hat} stroke="#94a3b8" strokeWidth="1" /><rect x="25" y="32" width="50" height="5" rx="2.5" fill={hat} stroke="#94a3b8" strokeWidth="1" />
        <circle cx="43" cy="43" r="2.4" fill="#0f172a" /><circle cx="57" cy="43" r="2.4" fill="#0f172a" />
        {mood === 'no' ? <path d="M43 53 q7 -5 14 0" stroke="#0f172a" strokeWidth="2" fill="none" strokeLinecap="round" /> : <path d="M43 50 q7 6 14 0" stroke="#0f172a" strokeWidth="2" fill="none" strokeLinecap="round" />}
      </g>
    </svg>
  )
}

function TextCard({ clip, seed, worker, hideTitle }: { clip: ClipCard; seed: number; worker: boolean; hideTitle?: boolean }) {
  const { box, step: shown } = useStepper(clip.lines.length, STEP_MS)
  const last = clip.lines[shown - 1]
  return (
    <div ref={box} className="flex items-end gap-2">
      {worker && <Worker mood={!last ? 'idle' : last.ok ? 'ok' : 'no'} look={seed} beat={shown} />}
      <div className="flex-1 min-w-0 self-stretch rounded-lg border-2 border-slate-300 bg-white px-2.5 py-2">
        {!hideTitle && <p className="text-sm font-semibold text-slate-800">{clip.title}</p>}
        <ul className="mt-1 space-y-1">
          {clip.lines.map((l, i) => (
            <li key={i} className={`flex items-start gap-1.5 text-sm ${i < shown ? 'rc-line' : 'invisible'} ${l.ok ? 'text-slate-700' : 'text-red-700'}`}>
              <span className={`shrink-0 font-bold ${l.ok ? 'text-green-600' : 'text-red-600'}`}>{l.ok ? (clip.numbered ? `${i + 1}.` : '✓') : '✗'}</span><span className="min-w-0 break-words">{l.text}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/** hideTitle: màn đang hiện nguyên câu hỏi ngay trên clip thì không nhắc lại tiêu đề. Quy định có cảnh vẽ sẵn ⇒ cảnh ở trên, các dòng của ý ở dưới; không có ⇒ nhân vật cầm bảng. autoPlay: phim tự chạy khi vào màn (chỉ màn đang có một phim). */
export function RuleClip({ clip, url, scene, seed = 0, hideTitle, autoPlay }: { autoPlay?: boolean; clip: ClipCard | null | undefined; url?: string | null; scene?: string | null; seed?: number; hideTitle?: boolean }) {
  const [round, setRound] = useState(0)   // đổi khoá = dựng lại cả hai phần, chạy từ đầu
  const hasScene = !!sceneOf(scene), hasText = !!clip?.lines.length
  if (!hasScene && !hasText) return null
  return (
    <div className="rounded-lg border border-sky-200 bg-sky-50 p-2.5" data-testid="rule-clip">
      <style>{CSS}</style>
      <div key={round} className="space-y-2">
        {hasScene && <RuleScene code={scene} autoPlay={autoPlay} />}
        {clip && hasText && <TextCard clip={clip} seed={seed} worker={!hasScene} hideTitle={hideTitle} />}
      </div>
      <div className="mt-1.5 flex items-center gap-3 text-xs">
        <button type="button" className="inline-flex items-center gap-1 text-sky-700 min-h-8" onClick={() => setRound(r => r + 1)}><RotateCcw className="h-3.5 w-3.5" />Xem lại</button>
        {url && <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sky-700 min-h-8"><ExternalLink className="h-3.5 w-3.5" />Xem video</a>}
      </div>
    </div>
  )
}
