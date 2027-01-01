// Luật của trạm "Camera xe nâng" — hàm THUẦN (không camera, không đĩa), kiểm ở backend/tests/unit/forkStation.test.ts. Bảng luật: docs/plans/FORK_STATION_PLAN.md.
// Camera gắn trên giá càng nhìn về phía trước. Lúc chở, pallet áp sát ống kính ⇒ hình nhòe hẳn ("bị che"); hạ hàng lùi ra thì hình nét lại.
//   hình đang nét → bị che  ⇒ LẤY: pallet = tem ở gần, ngay trước mũi càng, thấy sau cùng.
//   bị che → nét lại        ⇒ ĐẶT: lùi ra thấy lại đúng tem đó, vị trí = nhãn nằm sát tem đó trong cùng hình.
//   lúc không chở           ⇒ thấy tem và nhãn đứng cạnh nhau thì ghi "thấy ở" (để dò pallet lệch chỗ), không phải một lượt chuyển.
// Mọi khoảng cách tính ra MÉT nhờ biết cỡ tem: tem to bao nhiêu điểm ảnh là biết cách bao xa, lệch bao nhiêu. Nhờ vậy tem pallet bên cạnh, nhãn dãy đối diện bị loại theo hình học, không theo may rủi.
// CHẮC = thấy lại đúng một tem đã lấy VÀ đúng một nhãn sát nó. Thiếu một trong hai ⇒ vẫn ghi, nhưng để người xác nhận.

import { looksLikeTem } from './wrap-logic.mjs'

export const FORK_DEFAULTS = {
  on: false,
  rotate: 90,                       // camera lắp quay ngang như ở máy quấn
  maxMs: 1.5,                       // phơi tối đa (ms): xe chạy nhanh mà tem nhòe thì giảm
  open: 0, load: 0,                 // độ nét đo lúc càng trống / có hàng (0 = chưa đo, dùng mốc sẵn)
  auto: false,                      // tự ghi vào app các lượt chắc
}
export const FORK_RULES = {
  tagM: 0.07, locM: 0.10,           // cạnh QR trên tem pallet · trên nhãn vị trí (mét)
  focal: 8 / 0.00345,               // tiêu cự ống 8 mm tính bằng điểm ảnh gốc
  sharp: 15, back: 1.2,              // mốc độ nét khi chưa đo (118 hình thật của camera này: nét 24–68, che cách ống kính 10–30 cm: 1–21) · phải vượt mốc chừng này lần mới coi là nét lại
  midMs: 1200, holdMs: 1000, clearMs: 400,   // lấy trung vị trong bấy lâu · bị che / nét lại liền bấy lâu mới tính (xe xóc)
  lookBackMs: 5000, lastMs: 1500,   // lúc lấy: xét tem thấy trong bấy lâu trước đó, chỉ lấy các tem còn thấy sau cùng
  nearM: 1.9, sideM: 0.75,          // tem của pallet sắp xúc: cách ống kính không quá · lệch ngang không quá
  dropMs: 6000, earlyMs: 2500, againMs: 15000,   // gom nhãn sau lúc hạ · đủ chắc thì chốt sớm · chưa thấy lại tem mà lại bị che trong bấy lâu ⇒ chưa hề hạ
  pairMs: 400, farPairMs: 1500,     // tem và nhãn cách nhau bấy lâu coi như cùng hình · nới ra khi không có cặp nào cùng hình
  labelX: 0.9, labelY: 2.2,         // nhãn của ô nằm quanh tem trong khoảng này (mét)
  like: 1.35, likeM: 0.25,          // nhãn thứ hai gần xấp xỉ nhãn thứ nhất ⇒ không tự chọn
  farM: 4, restMs: 20000, gapMs: 5000, blindMs: 600000,
  seenMs: 2000, seenReads: 3, againSeenMs: 12 * 3600_000,   // hết thấy tem bấy lâu thì chốt "thấy ở" · tối thiểu số lần đọc · cùng chỗ thì bấy lâu mới ghi lại
  idleMs: 15000, shortMs: 4000,     // không thấy nhãn cả lúc lấy lẫn lúc đặt mà chở ngắn hơn mức đầu thì bỏ (cắm càng rồi rút) · lượt chưa chắc mà bị che ngắn hơn mức sau thì bỏ (người đứng chắn, xe xóc)
}

/** Độ nét của một hình xám: năng lượng nét trừ đi phần hạt nhiễu, chia cho độ sáng ⇒ không đổi theo mức phơi, khuếch đại, sáng tối của kho.
 *  Hình nhòe chỉ còn hạt nhiễu, mà hạt thì ô nào cũng như ô nào (mức nền = ô ở mốc 10% thấp nhất, cộng phần dao động của chính hạt); hình nét thì nhiều ô vọt cao hơn hẳn. */
export function detailOf(px, w, h, box = 4) {
  const W = Math.floor(w / box), H = Math.floor(h / box), g = new Float32Array(W * H), k = 1 / (box * box)
  let sum = 0
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0
    for (let j = 0; j < box; j++) { const r = (y * box + j) * w + x * box; for (let i = 0; i < box; i++) s += px[r + i] }
    sum += g[y * W + x] = s * k
  }
  const B = 16, e = []
  for (let by = 1; by + B < H; by += B) for (let bx = 1; bx + B < W; bx += B) {
    let s = 0
    for (let y = by; y < by + B; y++) for (let x = bx; x < bx + B; x++) { const p = y * W + x, l = 4 * g[p] - g[p - 1] - g[p + 1] - g[p - W] - g[p + W]; s += l * l }
    e.push(s / (B * B))
  }
  if (!e.length) return { v: 0, light: 0 }
  const floor = [...e].sort((a, b) => a - b)[Math.floor(e.length * 0.1)] * 1.25, mean = e.reduce((a, b) => a + b, 0) / e.length, light = sum / (W * H)
  return { v: 100 * Math.sqrt(Math.max(0, mean - floor)) / Math.max(4, light - 4), light }
}
/** Mốc phân biệt nét / bị che: giữa hai số đo; hai số quá sát nhau thì không dùng được. */
export const usable = (open, load) => open > 0 && load > 0 && open / load >= 1.6
export const sharpLimit = (cfg, rules = FORK_RULES) => (usable(cfg.open, cfg.load) ? Math.sqrt(cfg.open * cfg.load) : rules.sharp)

/** Mã vị trí để so khớp: cùng luật `normalizeLocScan` của app, thêm không phân biệt hoa thường. */
export const normLoc = s => String(s ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/[\u200B-\u200D\uFEFF]/g, '').normalize('NFC').replace(/\s+/g, ' ').trim().toUpperCase()
/** Mã vừa đọc là gì. `places`: danh mục vị trí của kho (mã so khớp → mã thật), xét trước vì mã vị trí thật cũng có dấu "_". Chưa có danh mục thì mã ngắn không phải tem coi là vị trí, app kiểm lại khi ghi. */
export function codeKind(text, places) {
  const raw = String(text ?? '').trim(), hit = places?.get(normLoc(raw))
  if (hit) return { kind: 'location', text: hit }
  if (looksLikeTem(raw) && !/^https?:/i.test(raw)) return { kind: 'pallet', text: raw }
  return { kind: places || raw.length > 40 || /[:/;]/.test(raw) ? 'other' : 'location', text: raw }
}

/** Vị trí của một mã trên hình W×H (điểm ảnh gốc, đã xoay đứng): x, y tính từ tâm hình, `side` = cạnh mã. */
export function spotOf(corners, W, H) {
  const p = corners.map(([x, y]) => [x * W, y * H]), n = p.length, at = i => p[(i + n) % n]
  let side = 0
  for (let i = 0; i < n; i++) side += Math.hypot(at(i + 1)[0] - p[i][0], at(i + 1)[1] - p[i][1]) / n
  return { x: p.reduce((s, q) => s + q[0], 0) / n - W / 2, y: p.reduce((s, q) => s + q[1], 0) / n - H / 2, side }
}

export const newForkState = () => ({ t: 0, looks: [], level: null, blocked: false, turn: null, since: 0, read: [], carry: null, drop: null, done: null, visits: new Map(), book: new Map(), blindTold: false })

const KEEP_MS = 20000
const by = (list, k) => list.reduce((m, r) => { const a = m.get(r[k]); if (a) a.push(r); else m.set(r[k], [r]); return m }, new Map())
const med = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1] }

/** Vừa đọc được một mã. `kind`: pallet | location | other. */
export function forkCode(s, { text, t, kind, x, y, side }, rules = FORK_RULES) {
  if (kind === 'other' || !(side > 0)) return
  const m = kind === 'pallet' ? rules.tagM : rules.locM
  s.read.push({ t, text, kind, x, y, side, dist: rules.focal * m / side, lat: x / side * m })
  if (kind === 'pallet') { const v = s.visits.get(text); if (v) { v.last = Math.max(v.last, t); v.reads++ } else s.visits.set(text, { first: t, last: t, reads: 1 }) }
}

/** Nhãn của ô có tem `code` trong khoảng [from, to]: nhãn sát tem nhất trong cùng hình. Trả { loc } · { choices } khi hai nhãn sát ngang nhau · {} khi không có. */
export function labelOf(s, code, from, to, rules = FORK_RULES, pairMs = rules.pairMs) {
  const tags = s.read.filter(r => r.text === code && r.t >= from && r.t <= to), found = new Map()
  for (const l of s.read) {
    if (l.kind !== 'location' || l.t < from || l.t > to) continue
    const p = tags.reduce((a, b) => (!a || Math.abs(b.t - l.t) < Math.abs(a.t - l.t) ? b : a), null)
    if (!p || Math.abs(p.t - l.t) > pairMs) continue
    const k = rules.tagM / p.side, dx = Math.abs(l.x - p.x) * k, dy = (l.y - p.y) * k, ratio = l.side / p.side
    if (dx > rules.labelX || Math.abs(dy) > rules.labelY || ratio < 0.4 || ratio > 4) continue
    const d = Math.hypot(dx, dy < 0 ? dy * 1.3 : dy)              // nhãn thường ở thanh kệ dưới pallet ⇒ nhãn phía trên tính xa hơn một chút
    if (found.has(l.text)) found.get(l.text).push(d); else found.set(l.text, [d])
  }
  return choose([...found].map(([text, d]) => ({ text, d: med(d), n: d.length })), rules)
}
function choose(list, rules) {
  if (!list.length) return {}
  list.sort((a, b) => a.d - b.d)
  const near = list.filter(l => l.d <= list[0].d * rules.like || l.d - list[0].d < rules.likeM)
  return near.length === 1 ? { loc: list[0].text, n: list[0].n } : { choices: near.map(l => l.text) }
}
/** Không có tem để dựa: nhãn ngay trước mũi càng. */
function labelAhead(s, from, to, rules) {
  const g = by(s.read.filter(r => r.kind === 'location' && r.t >= from && r.t <= to && Math.abs(r.lat) <= rules.labelX && r.dist <= rules.farM), 'text')
  return choose([...g].map(([text, r]) => ({ text, d: med(r.map(x => Math.hypot(x.lat, x.y / x.side * rules.locM))), n: r.length })), rules)
}
/** Tem trên pallet ngay trước mũi càng, thấy sau cùng trước lúc `t`. */
function tagsAhead(s, from, t, rules, far = rules.nearM) {
  const all = s.read.filter(r => r.kind === 'pallet' && r.t >= from && r.t <= t && r.dist <= far && Math.abs(r.lat) <= rules.sideM)
  if (!all.length) return []
  const end = Math.max(...all.map(r => r.t)), g = [...by(all.filter(r => r.t >= end - rules.lastMs), 'text')].map(([text, r]) => ({ text, dist: Math.min(...r.map(x => x.dist)) }))
  const best = Math.min(...g.map(r => r.dist))
  return g.filter(r => r.dist <= best + 0.35).map(r => r.text)     // tem cùng một mặt pallet thì cách ống kính như nhau
}

/** Một hình mới: `detail` = độ nét. Trả các sự kiện: { type: 'load' } · { type: 'drop' } · { type: 'move', … } · { type: 'seen', … }. */
export function forkLook(s, { t, detail, limit }, rules = FORK_RULES) {
  const out = [], put = r => { out.push(r); for (const c of r.codes ?? []) if (r.codes.length === 1) s.book.set(c.text, { loc: r.loc, t: r.end }) }
  if (s.t && t - s.t > rules.gapMs) lose(s, s.t, put)
  s.t = t
  s.looks.push({ t, v: detail }); while (s.looks[0].t < t - rules.midMs) s.looks.shift()
  s.level = med(s.looks.map(l => l.v))
  s.read = s.read.filter(r => r.t >= t - KEEP_MS)
  const want = s.blocked ? s.level < limit * rules.back : s.level < limit
  if (want === s.blocked) s.turn = null
  else {
    s.turn ??= t
    if (t - s.turn >= (want ? rules.holdMs : rules.clearMs)) {
      const at = s.turn - rules.midMs / 2                         // trung vị chậm hơn hình thật chừng ấy
      s.blocked = want; s.since = at; s.turn = null; s.blindTold = false
      if (want) { pick(s, at, rules, put); out.push({ type: 'load', t: at, codes: s.carry.codes, from: s.carry.from }) }
      else { if (s.carry) s.drop = { at, carry: s.carry }; s.carry = null; out.push({ type: 'drop', t: at }) }
    }
  }
  if (s.drop) settle(s, t, rules, put)
  if (!s.blocked && !s.drop) visits(s, t, rules, put)
  return out
}

function pick(s, at, rules, put) {
  const from = at - rules.midMs - rules.lookBackMs, codes = tagsAhead(s, from, at + 300, rules), d = s.drop
  let alt = null
  if (d) {
    const seen = back(s, d.carry.codes, d.at, at), soon = at - d.at < rules.againMs
    // chưa thấy lại tem mà lại bị che ngay, không thấy tem nào khác ⇒ chưa hề hạ (hình chợt nét lúc đang chở)
    if (!codes.length && !seen.length && soon) { s.carry = d.carry; s.drop = null; return }
    if (codes.some(c => d.carry.codes.includes(c)) && !where(s, d, seen, at, rules).loc) { s.carry = d.carry; s.drop = null; return }        // nhấc lại chính nó khi chưa rõ chỗ hạ
    if (codes.length && !seen.length && soon && d.carry.codes.length && !where(s, d, seen, at, rules).loc) { alt = d; s.drop = null }          // hạ rồi xúc pallet khác, hay chỉ chợt nét lúc chạy ngang kệ? Chờ lúc đặt mới rõ
    else finish(s, d, at, rules, put)
  }
  const again = codes.length > 0 && !!s.done && at - s.done.at < rules.againMs && codes.every(c => s.done.codes.includes(c))
  const l = codes.length ? labelOf(s, codes[0], from, at + 300, rules) : labelAhead(s, from, at + 300, rules)
  const near = [...new Set(s.read.filter(r => r.kind === 'pallet' && r.t >= from && r.t <= at + 300 && r.dist <= rules.nearM && Math.abs(r.lat) <= rules.sideM).map(r => r.text))]
  codes.forEach(c => s.visits.delete(c))
  s.carry = { codes, near, alt, again, seenFrom: !!l.loc, from: l.loc ?? (codes.length === 1 ? s.book.get(codes[0])?.loc ?? null : null), start: at }
}
/** Tem trong `codes` mà thấy lại sau lúc hạ. */
const back = (s, codes, at, t) => codes.filter(c => s.read.some(r => r.text === c && r.t >= at - 800 && r.t <= t))
function where(s, d, seen, t, rules) {
  const from = d.at - 800, to = Math.min(t, d.at + rules.dropMs)
  if (seen.length) {
    const l = labelOf(s, seen[0], from, to, rules)
    if (l.loc || l.choices) return { ...l, close: true }
    return labelOf(s, seen[0], from, to, rules, rules.farPairMs)
  }
  return labelAhead(s, from, Math.min(to, d.at + 4000), rules)
}
function settle(s, t, rules, put) {
  const d = s.drop, seen = back(s, d.carry.codes, d.at, t), age = t - d.at
  if (age < rules.earlyMs) return
  if (age < rules.dropMs) { const w = where(s, d, seen, t, rules); if (seen.length === 1 && d.carry.codes.length === 1 && w.close && w.loc && w.n >= 3) finish(s, d, t, rules, put); return }
  if (seen.length || !d.carry.codes.length || age >= rules.againMs) finish(s, d, t, rules, put)
}
function finish(s, d, t, rules, put) {
  s.drop = null
  let c = d.carry, seen = back(s, c.codes, d.at, t), swapped = false
  if (c.alt) {
    if (!seen.length && back(s, c.alt.carry.codes, d.at, t).length) { c = c.alt.carry; seen = back(s, c.codes, d.at, t) }               // pallet trước đó vẫn ở trên càng, chưa hề hạ
    else finish(s, c.alt, c.alt.at, rules, put)
  }
  if (!seen.length && c.codes.length) { const other = back(s, c.near.filter(x => !c.codes.includes(x)), d.at, d.at + 2500); if (other.length === 1) { seen = other; swapped = true } }   // xe khác lướt qua đúng lúc xúc nên nhận nhầm tem
  const w = where(s, { ...d, carry: c }, seen, t, rules), loc = w.loc ?? null, lost = c.again && !seen.length, known = c.codes.length > 0 && !lost, took = d.at - c.start
  // lúc lấy không đọc được tem: lùi ra thấy ngay tem nào trước mặt thì là nó. Vừa hạ P lại xúc liền mà không thấy lại P ⇒ xúc pallet khác không đọc được tem.
  const codes = seen.length ? seen : known ? c.codes : tagsAhead(s, d.at - 800, d.at + 1200, rules, 2.4)
  codes.forEach(x => s.visits.delete(x))
  s.done = { codes, at: d.at }
  const why = [!codes.length && 'Không đọc được tem', codes.length > 1 && 'Hai tem khác nhau trên pallet', swapped && 'Tem lúc lấy và lúc đặt khác nhau', !known && codes.length > 0 && 'Chỉ đọc được tem lúc đặt', known && !seen.length && 'Chưa thấy lại tem lúc lùi ra', !loc && !w.choices && 'Không thấy nhãn vị trí', w.choices && 'Hai nhãn sát ngang nhau', loc && seen.length > 0 && !w.close && 'Nhãn không cùng hình với tem'].filter(Boolean)
  if (!codes.length && !loc || why.length && took < rules.shortMs) return                               // không có gì để ghi · người đứng chắn, xe xóc
  if (known && loc && loc === c.from) return                                                          // cắm càng rồi rút ra: pallet vẫn ở chỗ cũ
  if (known && !loc && !w.choices && seen.length && took < rules.idleMs && !c.seenFrom) return         // lúc lấy có thấy nhãn mà giờ không còn ⇒ pallet đã rời ô, phải báo dù chở ngắn
  put({ type: 'move', start: c.start, end: d.at, codes: codes.map(text => ({ text, reads: s.read.filter(r => r.text === text).length })), from: known ? c.from : null, loc, ...(w.choices ? { choices: w.choices } : {}), sure: !why.length, ...(why.length ? { why: why.join('. ') } : {}) })
}
/** Mất hình lâu: đang chở thì không biết đặt ở đâu, vẫn ghi là pallet đã rời chỗ cũ. */
function lose(s, t, put) {
  const c = s.carry ?? s.drop?.carry
  if (c?.alt) finish(s, c.alt, c.alt.at, FORK_RULES, put)
  if (c?.codes.length) put({ type: 'move', start: c.start, end: t, codes: c.codes.map(text => ({ text, reads: 0 })), from: c.from, loc: null, sure: false, why: 'Mất hình lúc đang chở' })
  Object.assign(s, { looks: [], blocked: false, turn: null, since: t, read: [], carry: null, drop: null, visits: new Map() })
}
/** Lướt qua kệ: tem nào hết thấy thì chốt "thấy ở ô nào", chỉ ghi khi đổi chỗ hoặc lâu rồi chưa ghi. */
function visits(s, t, rules, put) {
  for (const [code, v] of s.visits) {
    if (t - v.last < rules.seenMs) continue
    s.visits.delete(code)
    if (v.reads < rules.seenReads) continue
    const l = labelOf(s, code, v.first, v.last, rules), was = s.book.get(code)
    if (!l.loc || l.n < 2 || was?.loc === l.loc && v.last - was.t < rules.againSeenMs) continue
    put({ type: 'seen', start: v.first, end: v.last, codes: [{ text: code, reads: v.reads }], from: null, loc: l.loc, sure: true })
  }
}
/** Tắt trạm: chốt lượt đang dở bằng những gì đã thấy. */
export function forkFlush(s, t, rules = FORK_RULES) {
  const out = []
  if (s.drop && t - s.drop.at >= 1000) finish(s, s.drop, t, rules, r => out.push(r))
  else lose(s, t, r => out.push(r))
  return out
}
