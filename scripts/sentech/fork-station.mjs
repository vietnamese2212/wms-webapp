// Trạm "Camera xe nâng": camera gắn trên giá càng, nối luật (fork-logic) với hình của cầu nối, sổ trên đĩa và các đường /fork/* cho màn của app.
// Chạy TRONG cầu nối nên đóng trình duyệt vẫn ghi sổ và gửi lên app. Không lưu ảnh (user chốt 2/12). Ghi vào tồn hay không là việc của app, trạm chỉ nói điều nó thấy.
// Ghi vào kho nào: người chạy chọn ở màn (/fork/set?warehouse=), nhớ ở cai-dat.json `wh`; chưa chọn thì theo warehouse_id khai sẵn trong gui-len-app.json. Mỗi dòng sổ mang kho lúc ghi.
//   <thư mục>/so/<ngày>.jsonl · cai-dat.json · dang-chay.json · gui-len-app.json { url, key, station_code, warehouse_id? } · vi-tri.json (danh mục vị trí của kho, tải từ app)
import { createLight, createLiveView } from './live-view.mjs'
import { changed, rotate, rotatePoint, thumbOf } from './wrap-logic.mjs'
import { createUploader } from './wrap-upload.mjs'
import { dayOf, openStore } from './wrap-store.mjs'
import { FORK_DEFAULTS, FORK_RULES, codeKind, detailOf, forkCode, forkFlush, forkLook, newForkState, normLoc, sharpLimit, spotOf, usable } from './fork-logic.mjs'

const LOOK_MS = 120, WHOLE = [0, 0, 1, 1]
const PLACES_MS = 6 * 3600_000, PLACES_RETRY_MS = 600_000        // làm mới danh mục vị trí · gặp mã lạ thì hỏi lại sớm nhất sau chừng này
const MEASURE_MS = 2000
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const cutWhy = s => String(s ?? '').slice(0, 300)

/** Dòng sổ → dòng gửi lên app. */
export const forkRow = r => (r.type === 'gap'
  ? { type: 'gap', id: `gap-${Math.round(r.from)}`, start: Math.round(r.from), end: Math.round(r.to), why: cutWhy(r.why) }
  : { type: r.type, id: r.id, start: Math.round(r.start), end: Math.round(r.end), codes: r.codes.slice(0, 10).map(c => ({ text: c.text, reads: c.reads ?? 0 })), from: r.from ?? null, loc: r.loc ?? null,
      ...(r.choices ? { choices: r.choices.slice(0, 10) } : {}), sure: !!r.sure, ...(r.why ? { why: cutWhy(r.why) } : {}) })

export function createForkStation({ dir, bridge, log = () => {}, rules = FORK_RULES, onTake = () => {}, fetchFn }) {
  const store = openStore(dir)
  let cfg = { ...FORK_DEFAULTS, wh: null, ...store.json('cai-dat.json', {}) }
  const uploader = createUploader({ store, log, path: '/automation/fork', toRow: forkRow, chosen: () => cfg.wh, ...(fetchFn ? { fetchFn } : {}) })
  const warehouse = () => uploader.config()?.warehouse_id ?? null
  let st = newForkState(), now = null, still = null, movedAt = 0, lastLook = 0, skipUntil = 0, beatAt = 0, seq = 0
  let lastRead = { pallet: null, location: null }      // mã đọc được gần nhất, cho màn xem
  let measure = null                                   // { what, from, v: [] } đang đo độ nét lúc càng trống / có hàng
  const live = createLiveView({ rotation: () => cfg.rotate, mark: text => { const kind = kindOf(text).kind; return { kind, inside: kind !== 'other' } } }), autoLight = createLight(bridge)
  // Danh mục vị trí của kho: nhờ nó mà biết mã nào là nhãn vị trí, mã nào là QR khác dán quanh kho
  let places = null, placesAt = 0, asking = false, wantPlaces = false
  const usePlaces = list => { places = Array.isArray(list) && list.length ? new Map(list.map(c => [normLoc(c), c])) : null }
  { const p = store.json('vi-tri.json', null); if (p && p.wh === warehouse()) { usePlaces(p.codes); placesAt = p.at } }
  const kindOf = text => codeKind(text, places), at = () => { const wh = warehouse(); return wh ? { wh } : {} }
  async function syncPlaces() {
    const age = Date.now() - placesAt, wh = warehouse()
    if (asking || !wh || age < (places && !wantPlaces ? PLACES_MS : PLACES_RETRY_MS) && placesAt) return
    asking = true; placesAt = Date.now(); wantPlaces = false
    try { const d = await uploader.ask('/automation/locations'); if (d?.codes && wh === warehouse()) { usePlaces(d.codes); store.save('vi-tri.json', { wh, at: placesAt, codes: d.codes }) } }
    catch (e) { log('không tải được danh mục vị trí: ' + e.message) } finally { asking = false }
    if (wh !== warehouse()) await syncPlaces()                   // đổi kho giữa lúc đang tải
  }

  // Lần trước dừng lúc nào, có đang chở pallet nào không
  const before = store.json('dang-chay.json', null)
  let lastFrame = before?.t ?? 0, why = before?.why ?? ''
  if (before?.carry) { st.carry = before.carry; st.t = before.t; record(forkFlush(st, before.t, rules)); st = newForkState() }
  function beat() { const c = st.carry ?? st.drop?.carry ?? null; store.save('dang-chay.json', { t: lastFrame, why, carry: c && { ...c, alt: null } }); store.flush(); beatAt = lastFrame }

  function record(events) {
    let wrote = false
    for (const e of events) {
      if (e.type !== 'move' && e.type !== 'seen') continue
      store.add({ ...e, id: `x${Math.round(e.end)}-${++seq}`, ...at() }, e.end); wrote = true
      if (e.type === 'move') log(`${e.codes.map(c => c.text).join(' + ') || 'KHÔNG RÕ TEM'} → ${e.loc ?? 'KHÔNG RÕ VỊ TRÍ'}${e.sure ? '' : ` (${e.why})`}`)
    }
    if (events.length) beat()
    if (wrote) station.upload().catch(() => { /* lượt gửi định kỳ sẽ gửi lại */ })                       // gửi ngay, lái xe đang chờ kết quả
  }
  function resume(t) {
    if (lastFrame && t - lastFrame > rules.gapMs) { store.add({ type: 'gap', from: lastFrame, to: t, why: why || 'Mất camera hoặc tắt cầu nối', ...at() }, lastFrame) }
    why = ''
  }
  function rest(reason) { why = reason; record(forkFlush(st, lastFrame, rules)); st = newForkState(); beat(); now = null; measure = null; live.clear() }

  const station = {
    dir: store.dir,
    on: () => cfg.on,
    watched: () => cfg.on && live.watched(),
    /** Xe đứng yên lâu hoặc ống kính đang bị pallet che kín thì nghỉ giải mã. */
    decodes: t => cfg.on && t - movedAt < rules.restMs && !(st.blocked && st.turn == null && t - st.since > 3000),
    onHalf(px, w, h, t) {
      if (!cfg.on) return
      live.frame(px, w, h, t, now?.thumb)
      if (t - lastLook < LOOK_MS) return
      lastLook = t
      resume(t); lastFrame = t
      const r = rotate(px, w, h, cfg.rotate), thumb = thumbOf(r.px, r.w, r.h, (bridge.want.exposure / 1000) * bridge.want.gain), d = detailOf(px, w, h)
      now = { t, thumb, detail: d.v }
      if (!still || t - still.t > 1000) { if (!still || changed(thumb, still.thumb).share > 0.04) movedAt = t; still = { t, thumb } }
      if (t < skipUntil) return
      if (measure) { measure.v.push(d.v); if (t - measure.from >= MEASURE_MS) { const v = [...measure.v].sort((a, b) => a - b)[measure.v.length >> 1]; cfg = { ...cfg, [measure.what]: Math.round(v * 10) / 10 }; store.save('cai-dat.json', cfg); measure = null } }
      if (!st.blocked) skipUntil = autoLight(t, thumb, WHOLE, cfg.maxMs) || skipUntil                      // đang bị che thì giữ mức sáng cũ, lúc hạ hàng khỏi phải dò lại
      record(forkLook(st, { t, detail: d.v, limit: sharpLimit(cfg, rules) }, rules))
      if (t - beatAt >= 5000) beat()
    },
    onFull() { /* không ghi mẫu */ },
    onCode(text, t, corners, full) {
      if (!cfg.on) return
      live.code(text, t, corners, full)
      if (corners?.length !== 4 || !full) return
      const k = kindOf(text), turned = cfg.rotate === 90 || cfg.rotate === 270
      if (k.kind === 'other') wantPlaces = true                      // có thể là vị trí mới thêm
      const s = spotOf(corners.map(c => rotatePoint(c, cfg.rotate)), turned ? full.height : full.width, turned ? full.width : full.height)
      if (k.kind !== 'other') lastRead = { ...lastRead, [k.kind]: { text: k.text, t, dist: Math.round(rules.focal * (k.kind === 'pallet' ? rules.tagM : rules.locM) / s.side * 10) / 10 } }
      forkCode(st, { text: k.text, t, kind: k.kind, ...s }, rules)
    },
    async handle(req, url, res, json) {
      const q = url.searchParams
      if (req.method === 'GET' && url.pathname === '/fork/state') {
        const t = Date.now(), fresh = r => (r && t - r.t < 5000 ? r : null)
        json(200, { cfg, dir: store.dir, camera: bridge.state, today: dayOf(t), now: t, stale: !lastFrame || t - lastFrame > 3000, blocked: st.blocked, since: st.since, detail: now ? Math.round(now.detail * 10) / 10 : null, limit: Math.round(sharpLimit(cfg, rules) * 10) / 10,
          measured: usable(cfg.open, cfg.load), measuring: measure?.what ?? null, decoding: station.decodes(t), shots: bridge.shots, light: bridge.want, blind: st.blocked && t - st.since > rules.blindMs,
          carry: st.carry && { codes: st.carry.codes, from: st.carry.from, start: st.carry.start }, settling: !!st.drop, near: { pallet: fresh(lastRead.pallet), location: fresh(lastRead.location) },
          places: places?.size ?? 0, upload: uploader.state(), station_code: uploader.linked()?.station_code ?? null, warehouse_id: warehouse() })
      } else if (req.method === 'GET' && url.pathname === '/fork/view') await live.answer(q, res, json, () => cfg.on, () => bridge.state)
      else if (req.method === 'GET' && url.pathname === '/fork/day') json(200, { rows: /^\d{4}-\d{2}-\d{2}$/.test(q.get('day') ?? '') ? store.read(q.get('day')) : [] })
      else if (req.method === 'POST' && url.pathname === '/fork/measure') {
        const what = q.get('what')
        if (what === 'open' || what === 'load') measure = cfg.on ? { what, from: Date.now(), v: [] } : null
        else if (what === 'clear') { cfg = { ...cfg, open: 0, load: 0 }; store.save('cai-dat.json', cfg) }
        json(200, { ok: !!measure || what === 'clear' })
      } else if (req.method === 'POST' && url.pathname === '/fork/set') {
        const next = { ...cfg }
        if (Number.isFinite(Number(q.get('maxMs'))) && q.has('maxMs')) next.maxMs = clamp(Number(q.get('maxMs')), 0.2, 10)
        if (['0', '90', '180', '270'].includes(q.get('rotate') ?? '')) next.rotate = Number(q.get('rotate'))
        if (q.has('on')) next.on = q.get('on') === '1'
        if (q.has('auto')) next.auto = q.get('auto') === '1'
        const wh = q.get('warehouse')
        if (wh && /^[\w-]{1,60}$/.test(wh) && wh !== warehouse()) {                   // chốt lượt dở về kho cũ rồi mới đổi
          if (cfg.on) rest('Đổi kho')
          next.wh = wh; usePlaces(null); placesAt = 0; lastRead = { pallet: null, location: null }
        }
        if (cfg.on && !next.on) rest('Người dùng tắt theo dõi')
        if (!cfg.on && next.on) { onTake(); movedAt = Date.now() }
        const moved = next.wh !== cfg.wh
        cfg = next; store.save('cai-dat.json', cfg)
        if (moved) station.upload().catch(() => { /* lượt gửi định kỳ sẽ gửi lại */ })
        json(200, { cfg })
      } else return false
      return true
    },
    /** Camera chuyển sang trạm khác. */
    off(reason) { if (cfg.on) { rest(reason); cfg = { ...cfg, on: false }; store.save('cai-dat.json', cfg) } },
    async upload() { await syncPlaces(); await uploader.tick() },
    prune: () => store.prune(),
  }
  return station
}
