// CAMERA GẮN XE NÂNG (thử nghiệm) — phần SUY LUẬN thuần, không đụng camera / DOM để kiểm được bằng test.
// Ý tưởng của user (2/12): camera trên giá càng tự bắt tem pallet + nhãn vị trí, người lái không phải quét ("quên, nhầm thì theo dõi hỏng hết").
//
// Luật cũ "thấy tem rồi mất tem = đã lấy" sai cả 6 tình huống thử (xe lướt qua kệ, xe khác chạy ngang, đổi ý không nhấc…): camera bật suốt
// nên tem xuất hiện / biến mất liên tục mà càng không hề động. Luật hiện tại chỉ tính ở lúc CÀNG ĐỔI TRẠNG THÁI:
//   càng trống → có hàng  ⇒ LẤY. Pallet = tem to nhất (gần nhất) thấy trong `pickLookbackMs` ngay trước đó; nhiều tem ngang nhau mà không
//                            tem nào ở giữa khung hơn hẳn ⇒ giữ cả nhóm ứng viên, chốt lúc đặt (tem nào thấy lại khi xe lùi ra).
//   càng có hàng → trống  ⇒ ĐẶT. Vị trí = nhãn to nhất đọc được trong ±`dropWindowMs` quanh lúc hạ hàng; hai nhãn ngang nhau ⇒ hỏi lái xe;
//                            không có nhãn ⇒ "không thấy nhãn vị trí" (luồng thật: bắt quét tay — quyết định 5 của user).
//   ngoài hai lúc đó       ⇒ tem / nhãn camera thấy chỉ vào nhật ký "đã thấy", không thành lấy / đặt.
//   đặt rồi nhấc lại ngay tại chỗ (trong `readjustMs`) ⇒ gộp, không thành hai lần chuyển.
// "Càng có hàng" đến từ đâu là việc của nơi gọi (tham số `loaded`). User chốt 2/12: hiện CHỈ CÓ CAMERA ⇒ đoán từ độ nét ảnh (`blurLoadStep`:
// pallet áp sát ống kính thì ảnh mờ hẳn) hoặc bấm tay để thử. Phương án cảm biến ở giá càng để ngỏ: lắp được thì đưa tín hiệu cảm biến vào đúng
// tham số `loaded`, luật bên dưới không đổi.
import { isValidTem } from './qr'
import { normalizeLocScan } from './locationScan'

export type CamKind = 'pallet' | 'location'
export interface CamHit { text: string; /** cạnh mã, điểm ảnh của khung gốc */ size: number; /** lệch ngang so với giữa khung, điểm ảnh (âm = bên trái) */ dx?: number }
export type CamEventType = 'SEE' | 'LOST' | 'LOAD' | 'UNLOAD' | 'PICK' | 'PLACED' | 'NO_LOC' | 'ASK_LOC' | 'READJUST'
export interface CamEvent { at: number; type: CamEventType; kind: CamKind; code: string; loc?: string; size?: number; choices?: string[] }
export interface CamTrack { code: string; kind: CamKind; firstAt: number; lastAt: number; hits: number; visible: boolean; size: number; minSize: number; maxSize: number }
export interface CamPlacement {
  /** null = không chốt được tem (luồng thật: "pallet không rõ mã ở Y") */ pallet: string | null
  /** null = không thấy nhãn, hoặc còn chờ lái xe chọn trong `locChoices` */ loc: string | null
  /** lúc hạ hàng */ at: number
  pickedAt: number | null
  /** nhãn thấy lúc lấy (để dành cho luồng Chuyển vị trí) */ fromLoc: string | null
  /** thấy lại đúng tem đó khi xe lùi ra sau lúc đặt */ confirmed: boolean
  palletChoices?: string[]
  locChoices?: string[]
  /** đặt rồi nhấc lại ngay tại chỗ ⇒ lượt này gộp vào lượt sau */ voided?: boolean
}
export interface CamConfig {
  /** không thấy mã quá bấy nhiêu ms ⇒ mất dấu (chỉ để ghi nhật ký) */ lostMs: number
  /** tín hiệu càng phải giữ bấy nhiêu ms mới tính là đổi (xe xóc, nâng nhấp nhả) */ loadHoldMs: number
  /** lúc lấy: xét tem thấy trong bấy nhiêu ms trước đó */ pickLookbackMs: number
  /** lúc đặt: xét nhãn trong ± bấy nhiêu ms quanh lúc hạ hàng; tem thấy lại trong bấy nhiêu ms sau đó */ dropWindowMs: number
  /** đặt rồi nhấc lại tại chỗ trong bấy nhiêu ms ⇒ gộp */ readjustMs: number
  /** mã có cạnh ≥ tỉ lệ này × mã to nhất ⇒ coi như gần ngang nhau */ similar: number
}
export const CAM_DEFAULTS: CamConfig = { lostMs: 1500, loadHoldMs: 1000, pickLookbackMs: 4000, dropWindowMs: 5000, readjustMs: 15000, similar: 0.8 }

interface Sighting { at: number; code: string; kind: CamKind; size: number; dx: number }
type Carry = { pallets: string[]; since: number; fromLoc: string | null }
export interface CamState {
  tracks: Map<string, CamTrack>
  recent: Sighting[]
  load: { on: boolean; pending: { on: boolean; since: number } | null }
  carrying: Carry | null
  /** vừa hạ hàng: đang gom nhãn / tem quanh lúc hạ, chốt khi hết `dropWindowMs` */
  drop: { at: number; carry: Carry } | null
  lastLoc: { code: string; at: number } | null
  events: CamEvent[]
  placements: CamPlacement[]
}
export const newCamState = (): CamState => ({ tracks: new Map(), recent: [], load: { on: false, pending: null }, carrying: null, drop: null, lastLoc: null, events: [], placements: [] })

export const camKindOf = (text: string): CamKind => (isValidTem(text) ? 'pallet' : 'location')
const keyOf = (text: string, kind: CamKind) => (kind === 'pallet' ? text.trim() : normalizeLocScan(text))
export const UNKNOWN_PALLET = '(chưa rõ mã)'

/** Mã "gần nhất" một loại trong khoảng [from, to]: to nhất; nhiều mã ngang nhau thì mã ở giữa khung hơn hẳn (≥ một cạnh mã); không thì trả nhóm ứng viên.
 *  `lastMs`: chỉ xét các mã còn thấy trong `lastMs` cuối cùng trước lúc mất hình — lúc xúc, tem của pallet đang xúc là tem camera thấy SAU CÙNG
 *  (pallet vừa đặt bên cạnh, pallet lướt qua lúc trước đều đã khuất trước đó). */
export function camBest(recent: Sighting[], kind: CamKind, from: number, to: number, similar: number, lastMs?: number): { best: string | null; choices: string[] } {
  const agg = new Map<string, { code: string; size: number; dx: number; last: number }>()
  for (const r of recent) {
    if (r.kind !== kind || r.at < from || r.at > to) continue
    const a = agg.get(r.code)
    if (!a) agg.set(r.code, { code: r.code, size: r.size, dx: r.dx, last: r.at })
    else { a.last = Math.max(a.last, r.at); if (r.size > a.size) { a.size = r.size; a.dx = r.dx } }
  }
  let all = [...agg.values()]
  if (lastMs != null && all.length) { const end = Math.max(...all.map(a => a.last)); all = all.filter(a => a.last >= end - lastMs) }
  all.sort((a, b) => b.size - a.size)
  if (!all.length) return { best: null, choices: [] }
  const top = all[0]
  const near = all.filter(a => a.size >= similar * top.size)
  if (near.length === 1) return { best: top.code, choices: [] }
  const byCenter = [...near].sort((a, b) => Math.abs(a.dx) - Math.abs(b.dx))
  if (byCenter.slice(1).every(a => Math.abs(a.dx) - Math.abs(byCenter[0].dx) >= top.size)) return { best: byCenter[0].code, choices: [] }
  return { best: null, choices: near.map(a => a.code) }
}

/** Nạp MỘT khung hình: các mã đọc được lúc `now` (ms) + tín hiệu càng (`loaded`; null = chưa có tín hiệu ⇒ không suy ra lấy / đặt). Trả các sự kiện MỚI. */
export function camStep(s: CamState, hits: CamHit[], now: number, loaded: boolean | null, cfg: CamConfig = CAM_DEFAULTS): CamEvent[] {
  const out: CamEvent[] = []
  const emit = (e: CamEvent) => { s.events.push(e); out.push(e) }

  for (const h of hits) {
    const kind = camKindOf(h.text), code = keyOf(h.text, kind)
    if (!code) continue
    let t = s.tracks.get(code)
    if (!t) { t = { code, kind, firstAt: now, lastAt: now, hits: 0, visible: false, size: h.size, minSize: h.size, maxSize: h.size }; s.tracks.set(code, t) }
    const wasVisible = t.visible
    t.lastAt = now; t.hits++; t.visible = true; t.size = h.size; t.minSize = Math.min(t.minSize, h.size); t.maxSize = Math.max(t.maxSize, h.size)
    if (!wasVisible) emit({ at: now, type: 'SEE', kind, code, size: h.size })
    s.recent.push({ at: now, code, kind, size: h.size, dx: h.dx ?? 0 })
    if (kind === 'location') s.lastLoc = { code, at: now }
  }
  for (const t of s.tracks.values()) {
    if (!t.visible || now - t.lastAt <= cfg.lostMs) continue
    t.visible = false
    emit({ at: now, type: 'LOST', kind: t.kind, code: t.code })
  }
  const keep = Math.max(cfg.pickLookbackMs, 2 * cfg.dropWindowMs, cfg.readjustMs) + cfg.loadHoldMs + 1000
  if (s.recent.length && s.recent[0].at < now - keep) s.recent = s.recent.filter(r => r.at >= now - keep)

  if (s.drop && now - s.drop.at >= cfg.dropWindowMs) finishDrop(s, cfg, emit)

  if (loaded === null) { s.load.pending = null; return out }
  if (loaded === s.load.on) { s.load.pending = null; return out }
  if (!s.load.pending || s.load.pending.on !== loaded) s.load.pending = { on: loaded, since: now }
  if (now - s.load.pending.since < cfg.loadHoldMs) return out
  const at = s.load.pending.since
  s.load = { on: loaded, pending: null }
  if (loaded) {
    emit({ at, type: 'LOAD', kind: 'pallet', code: '' })
    if (s.drop) {
      // càng có hàng lại khi lượt hạ còn đang gom nhãn: không thấy tem pallet nào khác ⇒ chưa hề hạ (ảnh chợt nét giữa lúc chở, hoặc hạ xuống
      // rồi nhấc lên ngay) ⇒ huỷ lượt hạ, không báo "không thấy nhãn" oan. Đo trên clip mẫu: giây 10–12 lúc chở ảnh nét như lúc càng trống.
      const p = camBest(s.recent, 'pallet', at - cfg.pickLookbackMs, at, cfg.similar, 1000)
      const cands = p.best ? [p.best] : p.choices, carried = s.drop.carry.pallets
      if (!cands.length || !carried.length || cands.some(c => carried.includes(c))) {
        s.carrying = s.drop.carry; s.drop = null
        emit({ at, type: 'READJUST', kind: 'pallet', code: s.carrying.pallets.join(' | ') || UNKNOWN_PALLET })
        return out
      }
      finishDrop(s, cfg, emit)
    }
    pick(s, at, cfg, emit)
  } else {
    emit({ at, type: 'UNLOAD', kind: 'pallet', code: '' })
    if (s.carrying) { s.drop = { at, carry: s.carrying }; s.carrying = null }
  }
  return out
}

function pick(s: CamState, at: number, cfg: CamConfig, emit: (e: CamEvent) => void) {
  const p = camBest(s.recent, 'pallet', at - cfg.pickLookbackMs, at, cfg.similar, 1000)
  const pallets = p.best ? [p.best] : p.choices
  const l = camBest(s.recent, 'location', at - cfg.pickLookbackMs, at, cfg.similar)
  const fromLoc = l.best
  // vừa đặt xong mà nhấc lại ngay tại chỗ (cùng pallet, không thấy nhãn khác) ⇒ gộp: lượt đặt vừa rồi bị huỷ, giữ lúc lấy ban đầu
  const last = s.placements.filter(x => !x.voided).at(-1)
  if (last && at - last.at <= cfg.readjustMs) {
    const group = s.placements.filter(x => !x.voided && x.at === last.at)
    const groupPallets = group.map(x => x.pallet).filter((x): x is string => !!x)
    const samePallet = pallets.length === 0 || groupPallets.length === 0 || pallets.some(x => groupPallets.includes(x))
    const samePlace = !fromLoc || !last.loc || fromLoc === last.loc
    if (samePallet && samePlace) {
      group.forEach(x => { x.voided = true })
      s.carrying = { pallets: groupPallets.length ? groupPallets : pallets, since: last.pickedAt ?? at, fromLoc: last.fromLoc }
      emit({ at, type: 'READJUST', kind: 'pallet', code: s.carrying.pallets.join(' | ') || UNKNOWN_PALLET, loc: last.loc ?? undefined })
      return
    }
  }
  s.carrying = { pallets, since: at, fromLoc }
  emit({ at, type: 'PICK', kind: 'pallet', code: pallets.join(' | ') || UNKNOWN_PALLET, loc: fromLoc ?? undefined, choices: pallets.length > 1 ? pallets : undefined })
}

function finishDrop(s: CamState, cfg: CamConfig, emit: (e: CamEvent) => void) {
  const d = s.drop
  if (!d) return
  s.drop = null
  const w = cfg.dropWindowMs
  const loc = camBest(s.recent, 'location', d.at - w, d.at + w, cfg.similar)
  const seenAfter = new Set(s.recent.filter(r => r.kind === 'pallet' && r.at >= d.at && r.at <= d.at + w).map(r => r.code))
  const carried = d.carry.pallets
  let rows: { pallet: string | null; confirmed: boolean; palletChoices?: string[] }[]
  if (carried.length === 1) rows = [{ pallet: carried[0], confirmed: seenAfter.has(carried[0]) }]
  else if (carried.length > 1) {
    // lúc lấy có nhiều tem ngang nhau: tem nào thấy lại ở chỗ đặt mới là hàng đã chở (2 tem cùng thấy lại = chở chồng 2 pallet)
    const back = carried.filter(c => seenAfter.has(c))
    rows = back.length ? back.map(c => ({ pallet: c, confirmed: true })) : [{ pallet: null, confirmed: false, palletChoices: carried }]
  } else {
    // lúc lấy không đọc được tem: lùi ra đọc được tem nào gần nhất thì đó là pallet vừa đặt
    const a = camBest(s.recent, 'pallet', d.at, d.at + w, cfg.similar)
    rows = a.best ? [{ pallet: a.best, confirmed: true }] : [{ pallet: null, confirmed: false, palletChoices: a.choices.length ? a.choices : undefined }]
  }
  for (const r of rows) {
    s.placements.push({ pallet: r.pallet, loc: loc.best, at: d.at, pickedAt: d.carry.since, fromLoc: d.carry.fromLoc, confirmed: r.confirmed,
      ...(r.palletChoices ? { palletChoices: r.palletChoices } : {}), ...(loc.choices.length ? { locChoices: loc.choices } : {}) })
    const code = r.pallet ?? UNKNOWN_PALLET
    if (loc.best) emit({ at: d.at, type: 'PLACED', kind: 'pallet', code, loc: loc.best })
    else if (loc.choices.length) emit({ at: d.at, type: 'ASK_LOC', kind: 'pallet', code, choices: loc.choices })
    else emit({ at: d.at, type: 'NO_LOC', kind: 'pallet', code })
  }
}

/** DỪNG quay / hết clip: lượt hạ hàng đang gom nhãn thì chốt luôn với những gì đã thấy (không để lượt đặt biến mất). */
export function camFlush(s: CamState, cfg: CamConfig = CAM_DEFAULTS): CamEvent[] {
  const out: CamEvent[] = []
  if (s.drop) finishDrop(s, cfg, e => { s.events.push(e); out.push(e) })
  return out
}

/** Hai nhãn ngang nhau lúc đặt ⇒ lái xe chạm chọn một (luồng thật: một chạm trên màn của xe, thay cho quét tay). */
export function camChooseLoc(s: CamState, i: number, loc: string): CamEvent[] {
  const p = s.placements[i]
  if (!p || !p.locChoices?.includes(loc)) return []
  p.loc = loc; delete p.locChoices
  const e: CamEvent = { at: p.at, type: 'PLACED', kind: 'pallet', code: p.pallet ?? UNKNOWN_PALLET, loc }
  s.events.push(e)
  return [e]
}

export const CAM_EVENT_LABEL: Record<CamEventType, string> = {
  SEE: 'Thấy', LOST: 'Mất dấu', LOAD: 'Càng có hàng', UNLOAD: 'Càng trống', PICK: 'Lấy pallet', PLACED: 'Đặt vào vị trí',
  NO_LOC: 'Đặt xong nhưng không thấy nhãn vị trí', ASK_LOC: 'Hai nhãn ngang nhau — hỏi lái xe', READJUST: 'Nhấc lại tại chỗ — gộp với lượt trước',
}

// ── Đoán "càng có hàng" từ ảnh (phương án B, chỉ có camera) ────────────────────────────────────────────────────────────────
// Camera trên giá càng: khi chở, pallet áp sát ống kính nên cả khung là mặt thùng mờ, không còn kệ / trần ở xa ⇒ độ nét tụt hẳn.
// Đo trên clip mẫu của user (khung thu về cao 136 px bằng trung bình ô 4×4): lúc chở trung vị 2 s ≤ ~750, lúc càng trống ≥ ~790 (kể cả lúc áp sát để xúc).
// Khoảng cách hẹp ⇒ mỗi camera / mỗi kho nên hiệu chỉnh lại (màn thử có nút đo lúc trống / lúc có hàng).
export interface BlurCfg { /** trung vị độ nét dưới ngưỡng này ⇒ có hàng */ threshold: number; windowMs: number; /** phải vượt ngưỡng × hệ số này mới về "trống" (chống nhấp nháy) */ exitRatio: number }
export const BLUR_DEFAULTS: BlurCfg = { threshold: 740, windowMs: 2000, exitRatio: 1.1 }
export const BLUR_FRAME_HEIGHT = 136
export interface BlurState { samples: { at: number; v: number }[]; loaded: boolean; median: number | null }
export const newBlurState = (): BlurState => ({ samples: [], loaded: false, median: null })

/** Hệ số thu nhỏ: vẽ khung ra canvas cao BLUR_FRAME_HEIGHT × BLUR_BOX rồi lấy trung bình từng ô BLUR_BOX × BLUR_BOX.
 *  Đo 2/12 trên Preview: để trình duyệt thu thẳng về 136 px (drawImage không lọc khi thu nhỏ mạnh) thì vân thùng thành nhiễu răng cưa —
 *  lúc chở có giây độ nét 4.206 trong khi lúc càng trống ~2.400 ⇒ không tách được. Lấy trung bình ô = lọc thông thấp như ffmpeg. */
export const BLUR_BOX = 4

/** Độ sáng (0–255) từ ảnh RGBA w×h, lấy trung bình từng ô k×k ⇒ ảnh xám (w/k)×(h/k). k = 1: không thu nhỏ. */
export function boxLuma(rgba: ArrayLike<number>, w: number, h: number, k = 1): Uint8Array {
  const ow = Math.floor(w / k), oh = Math.floor(h / k), out = new Uint8Array(ow * oh), n = k * k
  for (let oy = 0; oy < oh; oy++) {
    for (let ox = 0; ox < ow; ox++) {
      let sum = 0
      for (let dy = 0; dy < k; dy++) {
        let i = ((oy * k + dy) * w + ox * k) * 4
        for (let dx = 0; dx < k; dx++, i += 4) sum += rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29
      }
      out[oy * ow + ox] = Math.round(sum / n / 256)
    }
  }
  return out
}

/** Độ nét một khung ảnh xám w×h = trung bình bình phương Laplacian. Bỏ dải đen quanh hình (clip quay dọc ghép vào khung ngang) để mép dải không tính là nét. */
export function frameSharpness(gray: ArrayLike<number>, w: number, h: number): number {
  const colMax = (x: number) => { let m = 0; for (let y = 0; y < h; y++) m = Math.max(m, gray[y * w + x]); return m }
  const rowMax = (y: number) => { let m = 0; for (let x = 0; x < w; x++) m = Math.max(m, gray[y * w + x]); return m }
  let x0 = 0, x1 = w - 1, y0 = 0, y1 = h - 1
  while (x0 < w && colMax(x0) < 20) x0++
  while (x1 > x0 && colMax(x1) < 20) x1--
  while (y0 < h && rowMax(y0) < 20) y0++
  while (y1 > y0 && rowMax(y1) < 20) y1--
  if (x0 > 0) x0 += 2
  if (x1 < w - 1) x1 -= 2
  if (y0 > 0) y0 += 2
  if (y1 < h - 1) y1 -= 2
  let sum = 0, n = 0
  for (let y = Math.max(1, y0); y <= Math.min(h - 2, y1); y++) {
    for (let x = Math.max(1, x0); x <= Math.min(w - 2, x1); x++) {
      const k = y * w + x
      const l = 4 * gray[k] - gray[k - 1] - gray[k + 1] - gray[k - w] - gray[k + w]
      sum += l * l; n++
    }
  }
  return n ? sum / n : 0
}

/** Nạp độ nét một khung ⇒ đoán càng có hàng: trung vị trong `windowMs` dưới ngưỡng ⇒ có hàng; vượt ngưỡng × exitRatio ⇒ trống. */
export function blurLoadStep(s: BlurState, v: number, now: number, cfg: BlurCfg = BLUR_DEFAULTS): boolean {
  s.samples.push({ at: now, v })
  while (s.samples.length && s.samples[0].at < now - cfg.windowMs) s.samples.shift()
  const sorted = s.samples.map(x => x.v).sort((a, b) => a - b)
  s.median = sorted[sorted.length >> 1]
  if (!s.loaded && s.median < cfg.threshold) s.loaded = true
  else if (s.loaded && s.median > cfg.threshold * cfg.exitRatio) s.loaded = false
  return s.loaded
}
