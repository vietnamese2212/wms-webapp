// BỘ SINH CÂU HỎI TỪ QUY ĐỊNH (23/12/2026) — hàm thuần, không chạm DB. Luật: docs/modules/hr_rules.md.
// Người quản lý khai Ý theo kiểu; mỗi ý sinh nhiều CÁCH HỎI (variant). Mỗi lần phát: chọn cách hỏi chưa gặp gần đây, rút đáp án sai từ
// kho đáp án sai của ý (lần này A-B-C-D, lần sau A-D-E-F), đảo vị trí. Đổi số trong ý thì câu, đáp án, clip đổi theo — không có câu viết cứng.
import { createHash } from 'crypto'
import { z } from 'zod'

const t = (max: number) => z.string().trim().min(1).max(max)
/** Ảnh minh hoạ của từng dòng: chữ của dòng (trường hợp thì là vế "khi nào"; ý một dòng thì '*') → mã ảnh trong kho ảnh của màn hình. */
const zPics = z.record(z.string().max(300), z.string().regex(/^[a-z0-9_]{2,40}$/)).optional()
const zMeta = { pics: zPics, off: z.array(z.string().max(80)).max(200).optional(), text: z.record(z.string().max(80), t(500)).optional() }
const uniq = (xs: string[]) => new Set(xs.map(norm)).size === xs.length
const norm = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
const zUniqList = (item: number, min: number, max: number) => z.array(t(item)).min(min).max(max).refine(uniq, 'Có dòng bị trùng')

export const zNumberData = z.object({
  value: z.number().finite(), unit: z.string().trim().max(30).default(''), op: z.enum(['eq', 'max', 'min', 'lt', 'gt', 'from']).default('eq'),
  wrong: z.array(z.number().finite()).max(12).default([]), ...zMeta,
}).refine(d => !d.wrong.includes(d.value), 'Số sai trùng với số đúng')
export const zCasesData = z.object({
  rows: z.array(z.object({ when: t(300), then: t(300), examples: z.array(t(300)).max(10).default([]) })).min(1).max(30)
    .refine(r => uniq(r.map(x => x.when)), 'Có trường hợp bị trùng'),
  wrong: z.array(t(300)).max(12).default([]), ...zMeta,
}).refine(d => new Set([...d.rows.map(r => norm(r.then)), ...d.wrong.map(norm)]).size >= 2, 'Cần ít nhất hai cách làm khác nhau (thêm trường hợp hoặc đáp án sai)')
  .refine(d => { const s = new Set(d.rows.map(r => norm(r.then))); return !d.wrong.some(w => s.has(norm(w))) }, 'Đáp án sai trùng với một cách làm đúng')
export const zStepsData = z.object({ steps: zUniqList(300, 2, 12), wrong: z.array(t(300)).max(12).default([]), ...zMeta })
  .refine(d => { const s = new Set(d.steps.map(norm)); return !d.wrong.some(w => s.has(norm(w))) }, 'Đáp án sai trùng với một bước')
  .refine(d => d.steps.length + d.wrong.length >= 3, 'Cần ít nhất 3 bước, hoặc thêm đáp án sai')
export const zDosData = z.object({ dos: zUniqList(300, 0, 12), donts: zUniqList(300, 0, 12), ...zMeta })
  .refine(d => d.dos.length >= 1 && d.donts.length >= 1, 'Cần ít nhất một việc được làm và một việc không được làm')
  .refine(d => uniq([...d.dos, ...d.donts]), 'Một việc nằm ở cả hai danh sách')
export const zWhoData = z.object({ who: t(200), others: zUniqList(200, 1, 12), ...zMeta })
  .refine(d => !d.others.some(o => norm(o) === norm(d.who)), 'Người phụ trách nằm trong danh sách đáp án sai')

export const FACT_KINDS = ['manual', 'number', 'cases', 'steps', 'dos', 'who'] as const
export type FactKind = (typeof FACT_KINDS)[number]
export type Fact = { id: string; kind: string; question: string; options: unknown; correct_index: number; data: unknown }

/** Kiểm một ý trước khi lưu; trả câu báo lỗi, hoặc `data` đã chuẩn hoá. */
export function parseFact(f: { kind: FactKind; question: string; options?: string[]; correct_index?: number; data?: unknown }):
  { ok: true; data: Record<string, unknown> } | { ok: false; message: string } {
  const bad = (m: string) => ({ ok: false as const, message: `"${f.question}": ${m}` })
  if (f.kind === 'manual') {
    const o = f.options ?? []
    if (o.length < 2) return bad('cần ít nhất hai đáp án')
    if ((f.correct_index ?? 0) >= o.length) return bad('đáp án đúng nằm ngoài danh sách lựa chọn')
    if (!uniq(o)) return bad('có đáp án bị trùng')
    const pics = zPics.safeParse((f.data as { pics?: unknown } | null | undefined)?.pics)
    if (!pics.success) return bad('ảnh minh họa không hợp lệ')
    return { ok: true, data: pics.data && Object.keys(pics.data).length ? { pics: pics.data } : {} }
  }
  const sch = { number: zNumberData, cases: zCasesData, steps: zStepsData, dos: zDosData, who: zWhoData }[f.kind]
  const r = sch.safeParse(f.data ?? {})
  if (!r.success) return bad(r.error.issues[0]?.message ?? 'thiếu dữ liệu')
  return { ok: true, data: r.data as Record<string, unknown> }
}

/** Một cách hỏi: đáp án đúng + KHO đáp án sai (rút ngẫu nhiên khi phát). `binary` = câu hai lựa chọn. */
export type Variant = { key: string; question: string; correct: string; wrongs: string[] }
const h = (s: string) => createHash('sha1').update(norm(s)).digest('hex').slice(0, 8)
const fmt = (n: number, unit: string) => {
  const s = n.toLocaleString('vi-VN', { maximumFractionDigits: 3 })
  return !unit ? s : unit === '%' ? `${s}%` : `${s} ${unit}`
}

/** Lời của từng loại số. lt / gt: đúng bằng con số là KHÔNG đạt; from = mốc bắt đầu áp dụng ("từ 3 gù trở lên"). */
const LIMIT = { eq: ['', ''], max: ['tối đa ', ''], min: ['tối thiểu ', ''], lt: ['dưới ', ''], gt: ['trên ', ''], from: ['từ ', ' trở lên'] } as const
const limited = (op: keyof typeof LIMIT, s: string) => LIMIT[op][0] + s + LIMIT[op][1]

/** Số sai gần số đúng: đủ xa để không gây cãi, đủ gần để phải nhớ. Phần trăm không vượt 100. */
export function nearNumbers(v: number, unit: string): number[] {
  const a = Math.abs(v)
  const step = a === 0 ? 1 : a < 10 ? 1 : a < 30 ? 2 : a < 100 ? 5 : 10 ** Math.floor(Math.log10(a)) / 10
  const isInt = Number.isInteger(v)
  const raw = [-3, -2, -1, 1, 2, 3].map(k => v + k * step).concat([v * 2, v / 2])
  const out = raw.map(x => isInt ? Math.round(x) : Math.round(x * 1000) / 1000)
  return [...new Set(out)].filter(x => x !== v && (v < 0 || x > 0 || (v === 0 && x >= 0)) && !(unit === '%' && x > 100))
}

/** Mọi cách hỏi của một ý (đã bỏ cách bị tắt, đã thay lời do người quản lý sửa). `all` = kể cả cách đang tắt, để màn xem trước. */
export function variantsOf(f: Fact, all = false): Variant[] {
  const q = f.question.trim()
  const out: Variant[] = []
  const add = (key: string, question: string, correct: string, wrongs: string[]) => {
    const seen = new Set([norm(correct)])
    const w = wrongs.filter(x => { const n = norm(x); if (!n || seen.has(n)) return false; seen.add(n); return true })
    if (w.length) out.push({ key, question, correct, wrongs: w })
  }
  let meta: { off?: string[]; text?: Record<string, string> } = {}
  if (f.kind === 'manual') {
    const o = (Array.isArray(f.options) ? f.options : []) as string[]
    if (o[f.correct_index]) add('m', q, o[f.correct_index], o.filter((_, i) => i !== f.correct_index))
  } else if (f.kind === 'number') {
    const p = zNumberData.safeParse(f.data); if (!p.success) return []
    const d = p.data; meta = d
    const near = [...new Set([...d.wrong, ...nearNumbers(d.value, d.unit)])]
    add('n-ask', `${q}: ${limited(d.op, 'bao nhiêu')}?`, fmt(d.value, d.unit), near.map(n => fmt(n, d.unit)))
    add('n-pick', 'Câu nào đúng quy định?', `${q}: ${limited(d.op, fmt(d.value, d.unit))}`, near.map(n => `${q}: ${limited(d.op, fmt(n, d.unit))}`))
    if (d.op !== 'eq' && d.op !== 'from') {
      const upper = d.op === 'max' || d.op === 'lt'
      // Không bao giờ hỏi đúng ngay con số giới hạn: "trên 75" hay "từ 75" là chỗ dễ cãi
      const okSide = near.filter(n => upper ? n < d.value : n > d.value), badSide = near.filter(n => upper ? n > d.value : n < d.value)
      for (const n of okSide.slice(0, 3)) add(`n-ok-${n}`, `${q}. Thực tế là ${fmt(n, d.unit)}, đạt hay không đạt?`, 'Đạt', ['Không đạt'])
      for (const n of badSide.slice(0, 3)) add(`n-bad-${n}`, `${q}. Thực tế là ${fmt(n, d.unit)}, đạt hay không đạt?`, 'Không đạt', ['Đạt'])
    }
  } else if (f.kind === 'cases') {
    const p = zCasesData.safeParse(f.data); if (!p.success) return []
    const d = p.data; meta = d
    for (const r of d.rows) {
      const thens = [...d.rows.filter(x => norm(x.then) !== norm(r.then)).map(x => x.then), ...d.wrong]
      add(`c-${h(r.when)}`, `${q}. ${r.when} thì thế nào?`, r.then, thens)
      for (const e of r.examples) add(`e-${h(r.when + '|' + e)}`, `${q}. Tình huống: ${e}. Đúng quy định là gì?`, r.then, thens)
      add(`r-${h(r.when)}`, `${q}. Trường hợp nào thì: ${r.then}?`, r.when, d.rows.filter(x => norm(x.then) !== norm(r.then)).map(x => x.when))
    }
  } else if (f.kind === 'steps') {
    const p = zStepsData.safeParse(f.data); if (!p.success) return []
    const d = p.data; meta = d
    const pool = (skip: number[]) => [...d.steps.filter((_, i) => !skip.includes(i)), ...d.wrong]
    add('s-first', `${q}: việc đầu tiên phải làm là gì?`, d.steps[0], pool([0]))
    d.steps.slice(0, -1).forEach((s, i) => add(`s-${h(s)}`, `${q}: xong bước "${s}" thì làm gì tiếp?`, d.steps[i + 1], pool([i, i + 1])))
    if (d.steps.length >= 3 && d.steps.length <= 5 && d.steps.join('').length <= 220) {
      const orders: string[] = []
      for (let i = 0; i < d.steps.length; i++) for (let j = i + 1; j < d.steps.length; j++) {
        const x = [...d.steps]; [x[i], x[j]] = [x[j], x[i]]; orders.push(x.join(' → '))
      }
      add('s-order', `${q}: thứ tự nào đúng?`, d.steps.join(' → '), orders)
    }
  } else if (f.kind === 'dos') {
    const p = zDosData.safeParse(f.data); if (!p.success) return []
    const d = p.data; meta = d
    for (const x of d.donts) { add(`x-${h(x)}`, `${q}: việc nào KHÔNG được làm?`, x, d.dos); add(`xb-${h(x)}`, `${q}: "${x}" — được hay không được?`, 'Không được', ['Được']) }
    for (const x of d.dos) { add(`d-${h(x)}`, `${q}: việc nào làm đúng quy định?`, x, d.donts); add(`db-${h(x)}`, `${q}: "${x}" — đúng hay sai quy định?`, 'Đúng', ['Sai']) }
  } else if (f.kind === 'who') {
    const p = zWhoData.safeParse(f.data); if (!p.success) return []
    const d = p.data; meta = d
    add('w-ask', `${q}: báo hoặc giao cho ai?`, d.who, d.others)
    add('w-ok', `${q}: người phụ trách là ${d.who}. Đúng hay sai?`, 'Đúng', ['Sai'])
    for (const o of d.others) add(`w-${h(o)}`, `${q}: người phụ trách là ${o}. Đúng hay sai?`, 'Sai', ['Đúng'])
  }
  const named = out.map(v => ({ ...v, question: meta.text?.[v.key] ?? v.question }))
  return all ? named : named.filter(v => !meta.off?.includes(v.key))
}

export type Rng = () => number
export function shuffled<T>(xs: T[], rng: Rng): T[] {
  const a = [...xs]
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] }
  return a
}
/** Phát một cách hỏi: đáp án đúng + (n−1) đáp án sai rút từ kho, vị trí ngẫu nhiên. */
export function serve(v: Variant, optionCount: number, rng: Rng): { question: string; options: string[]; correct_index: number } {
  const options = shuffled([v.correct, ...shuffled(v.wrongs, rng).slice(0, Math.max(1, optionCount - 1))], rng)
  return { question: v.question, options, correct_index: options.indexOf(v.correct) }
}
/** Cách hỏi chưa gặp gần đây; gặp hết rồi thì lấy cách gặp lâu nhất. `recent` xếp cũ → mới. */
export function chooseVariant(vs: Variant[], recent: string[], rng: Rng): Variant | null {
  if (!vs.length) return null
  const unseen = vs.filter(v => !recent.includes(v.key))
  if (unseen.length) return unseen[Math.floor(rng() * unseen.length)]
  return [...vs].sort((a, b) => recent.lastIndexOf(a.key) - recent.lastIndexOf(b.key))[0]
}
export const pushRecent = (recent: string[], key: string): string[] => [...recent.filter(k => k !== key), key].slice(-20)

const withoutPics = (d: unknown) => { if (!d || typeof d !== 'object' || Array.isArray(d)) return d; const { pics: _pics, ...rest } = d as Record<string, unknown>; return rest }
/** Dấu vân tay của ý: đổi nội dung ý thì câu đã phát mà chưa nộp phải phát lại (đổi ảnh minh hoạ thì không: câu hỏi vẫn y nguyên). */
export const factHash = (f: Fact): string => createHash('sha1').update(JSON.stringify([f.kind, f.question, f.options, f.correct_index, stable(withoutPics(f.data))])).digest('hex').slice(0, 12)
function stable(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(stable)
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, stable(v)]))
  return x
}

/** Vì sao từng lựa chọn đúng / sai, suy từ chính ý đã khai (song song với `options`, '' = không có gì để nói thêm).
 *  Chỉ nói điều suy ra chắc chắn: đáp án sai do người quản lý gõ thì không bịa lý do. */
export function whyOf(f: Fact, v: { variant: string; options: string[]; correct_index: number }): string[] {
  const say = (fn: (o: string, right: boolean) => string) => v.options.map((o, i) => fn(o, i === v.correct_index))
  const eq = (a: string) => (b: string) => norm(a) === norm(b)
  if (f.kind === 'steps' && v.variant !== 's-order') {
    const d = zStepsData.safeParse(f.data); if (!d.success) return say(() => '')
    return say(o => { const i = d.data.steps.findIndex(eq(o)); return i >= 0 ? `Đây là bước ${i + 1}/${d.data.steps.length}.` : 'Không nằm trong các bước đúng.' })
  }
  if (f.kind === 'cases') {
    const d = zCasesData.safeParse(f.data); if (!d.success) return say(() => '')
    if (v.variant.startsWith('r-')) return say(o => { const r = d.data.rows.find(x => eq(o)(x.when)); return r ? `Trường hợp này thì: ${r.then}.` : '' })
    return say((o, right) => {
      const whens = d.data.rows.filter(x => eq(o)(x.then)).map(x => x.when)
      if (!whens.length) return 'Không đúng với trường hợp nào.'
      return right ? '' : `Cách này dành cho: ${whens.join('; ')}.`
    })
  }
  if (f.kind === 'dos' && /^[xd]-/.test(v.variant)) {
    const d = zDosData.safeParse(f.data); if (!d.success) return say(() => '')
    return say(o => (d.data.donts.some(eq(o)) ? 'Việc này không được làm.' : d.data.dos.some(eq(o)) ? 'Việc này đúng quy định.' : ''))
  }
  return say(() => '')
}

/** Minh hoạ tự sinh: các dòng đúng ✓ / sai ✗ của ý, mỗi dòng kèm ảnh đã chọn. `hit` = dòng câu vừa hỏi nói tới; `then` = vế "cách làm" của trường hợp. */
export type ClipLine = { text: string; ok: boolean; pic?: string; hit?: boolean; then?: string }
export type ClipCard = { title: string; numbered: boolean; lines: ClipLine[] }
const CLIP_MAX = 8, CASES_MAX = 12
/** `all`: đủ mọi dòng (khung quy trình); mặc định cắt bớt cho vừa màn đáp án. */
export function clipOf(f: Fact, focus?: string, all = false): ClipCard {
  const pics = zPics.safeParse((f.data as { pics?: unknown } | null | undefined)?.pics).data ?? {}
  const at = (text: string, ok: boolean, hit = false, key = text, more: Partial<ClipLine> = {}): ClipLine => {
    const pic = Object.prototype.hasOwnProperty.call(pics, key) ? pics[key] : undefined
    return { text, ok, ...(pic ? { pic } : {}), ...(hit ? { hit } : {}), ...more }
  }
  // Dòng vừa hỏi đứng đầu; các bước thì giữ nguyên thứ tự
  const hitFirst = (xs: ClipLine[]) => [...xs.filter(x => x.hit), ...xs.filter(x => !x.hit)]
  let lines: ClipLine[] = [], numbered = false
  if (f.kind === 'number') { const d = zNumberData.safeParse(f.data); if (d.success) { const s = limited(d.data.op, fmt(d.data.value, d.data.unit)); lines = [at(s[0].toUpperCase() + s.slice(1), true, false, '*')] } }
  else if (f.kind === 'cases') {
    const d = zCasesData.safeParse(f.data)
    if (d.success) lines = hitFirst(d.data.rows.map(r => at(`${r.when} → ${r.then}`, true,
      !!focus && [`c-${h(r.when)}`, `r-${h(r.when)}`, ...r.examples.map(e => `e-${h(r.when + '|' + e)}`)].includes(focus), r.when, { then: r.then })))
  } else if (f.kind === 'steps') {
    const d = zStepsData.safeParse(f.data)
    // "xong bước X thì làm gì tiếp" ⇒ dòng cần xem là bước SAU X
    if (d.success) { lines = d.data.steps.map((s, i, all) => at(s, true, focus === (i ? `s-${h(all[i - 1])}` : 's-first'))); numbered = true }
  } else if (f.kind === 'dos') {
    const d = zDosData.safeParse(f.data)
    if (d.success) {
      const hit = (x: string) => !!focus && ['x-', 'xb-', 'd-', 'db-'].some(p => focus === p + h(x))
      const dos = hitFirst(d.data.dos.map(x => at(x, true, hit(x)))), donts = hitFirst(d.data.donts.map(x => at(x, false, hit(x))))
      const nDo = Math.min(dos.length, Math.max(CLIP_MAX / 2, CLIP_MAX - donts.length))
      lines = all ? [...dos, ...donts] : hitFirst([...dos.slice(0, nDo), ...donts.slice(0, CLIP_MAX - nDo)])
    }
  } else if (f.kind === 'who') { const d = zWhoData.safeParse(f.data); if (d.success) lines = [at(d.data.who, true, false, '*')] }
  else { const o = (Array.isArray(f.options) ? f.options : []) as string[]; if (o[f.correct_index]) lines = [at(o[f.correct_index], true, false, '*')] }
  return { title: f.question.trim(), numbered, lines: numbered || all ? lines : lines.slice(0, f.kind === 'cases' ? CASES_MAX : CLIP_MAX) }
}

// ── KHUNG QUY TRÌNH: cả quy định trên một khung chữ — hình tổng kết sau clip, nút "Xem luôn quy trình", và là minh họa mặc định của quy định chưa có clip ──
export type BoardSection = { kind: 'steps' | 'dos' | 'cases' | 'facts' | 'text'; title: string; lines: ClipLine[] }
const BOARD_ORDER = ['steps', 'dos', 'cases'] as const   // con số, người phụ trách, câu tự viết gom vào "Cần nhớ" ở cuối
/** Gom mọi ý đang dùng: các bước → được / không được → trường hợp → các điều cần nhớ. Dòng trùng nguyên chữ chỉ hiện một lần.
 *  Quy định chưa khai ý thì lấy nguyên văn theo từng dòng. `focus` = câu vừa hỏi ⇒ dòng của nó mang `hit`. */
export function boardOf(facts: Fact[], body: string, focus?: { id: string; variant: string }): BoardSection[] {
  const out: BoardSection[] = [], single: BoardSection = { kind: 'facts', title: 'Cần nhớ', lines: [] }, seen = new Map<string, ClipLine>()
  const groups = [...BOARD_ORDER.map(kind => ({ kind, of: facts.filter(f => f.kind === kind) })), { kind: null, of: facts.filter(f => !BOARD_ORDER.some(k => k === f.kind)) }]
  for (const { kind, of } of groups) for (const f of of) {
    const asked = !!focus && f.id === focus.id, card = clipOf(f, asked ? focus.variant : undefined, true)
    const lines = card.lines.map(({ pic: _pic, ...x }) => x)
    if (!kind) {
      single.lines.push(...lines.map(x => ({ text: `${card.title} → ${x.text}`, then: x.text, ok: true, ...(asked ? { hit: true } : {}) })))
      continue
    }
    const fresh = lines.filter(x => {
      const key = `${x.ok}|${x.text}`, old = seen.get(key)
      if (old) { if (x.hit) old.hit = true; return kind === 'steps' }
      seen.set(key, x)
      return true
    })
    if (fresh.length) out.push({ kind, title: card.title, lines: fresh })
  }
  if (single.lines.length) out.push(single)
  if (out.length) return out
  const text = body.split('\n').map(x => x.trim()).filter(Boolean)
  return text.length ? [{ kind: 'text', title: '', lines: text.map(t => ({ text: t, ok: true })) }] : []
}
