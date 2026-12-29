// Trạm "Đọc pallet trên máy quấn": nối luật (wrap-logic) với hình của cầu nối, sổ trên đĩa (wrap-store) và các đường /wrap/* cho màn hình của app.
// Chạy TRONG cầu nối nên đóng trình duyệt vẫn theo dõi; đang bật thì giữ camera 24/7 (StViewer không mở được) và tự chỉnh sáng, màn khác không đổi được.
import { halve } from './enhance.mjs'
import { jpegGray, toBmp } from './jpeg.mjs'
import { createTracker, tagPatch } from './track.mjs'
import { createSampler } from './wrap-sample.mjs'
import { openStore, dayOf } from './wrap-store.mjs'
import { WRAP_DEFAULTS, WRAP_RULES, MOVE_AT, brightOf, closePass, emptyAt, motionOf, newWrapState, nextExposure, presenceOf, rotate, rotatePoint, thumbOf, wantsDecode, wrapCode, wrapStep } from './wrap-logic.mjs'

const LOOK_MS = 240                                   // nhịp so hình (chuyển động, có / không có pallet)
const pad = n => String(n).padStart(2, '0')
const idOf = t => { const d = new Date(t); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}` }
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

export function createWrapStation({ dir, bridge, log = () => {}, rules = WRAP_RULES, photoDays, photoGb, sampleLimits }) {
  const sampler = createSampler(dir, { limits: sampleLimits, log })
  const store = openStore(dir, { photoDays, photoGb })
  let cfg = { ...WRAP_DEFAULTS, ...store.json('cai-dat.json', {}) }
  // Hình mẫu bàn trống: vài tấm (giá màng đỗ bên trái / bên phải, camera lệch nhẹ), giống tấm nào nhất thì tính theo tấm đó.
  const loadEmpty = () => { const e = store.json('ban-trong.json', null), l = e?.list ?? (e ? [e] : []); return l.map(x => ({ ...x, v: Float32Array.from(x.v) })) }
  const compare = t => empties.reduce((b, e) => { const p = presenceOf(t, e, cfg.region); return p !== null && (!b || p < b.p) ? { p, e } : b }, null)
  let empties = loadEmpty(), spare = null,             // spare: hình lúc bàn vơi nhất kể từ lần đọc mã gần nhất
     st = newWrapState(), prev = null, now = null            // now: { half, w, h, t, thumb } đã xoay
  let lastLook = 0, lightAt = 0, skipUntil = 0, alarm = { seq: 0, start: 0 }, view = null, beatAt = 0, wantEmpty = []
  let movedAt = 0, glimpse = null                      // có người đang xem thì đưa tem vào là đọc để thử máy, dù chưa chụp bàn trống; chỉ hiện, không ghi sổ
  let watchedAt = 0, viewers = [], gain = 0, tracking = false
  const tracker = createTracker()                      // khung bám tem trên hình xem trực tiếp, chỉ để vẽ
  // hình xem trực tiếp: chỉ dựng khi có người đang xem, theo mọi hình về (không theo nhịp so hình)
  // Lần trước dừng lúc nào, có lượt nào đang mở không
  const before = store.json('dang-chay.json', null)
  let lastFrame = before?.t ?? 0, why = before?.why ?? ''
  if (before?.pass) { const p = closePass({ ...newWrapState(), pass: before.pass }, before.t, { type: 'pass', cut: true }, rules); if (p) store.add(p, p.start) }
  const saveEmpty = () => store.save('ban-trong.json', { list: empties.map(e => ({ ...e, v: [...e.v].map(x => Math.round(x * 1000) / 1000) })) })
  const beat = () => { store.save('dang-chay.json', { t: lastFrame, why, pass: st.pass }); store.flush(); beatAt = lastFrame }

  function shoot(pass, tag, text) {
    if (!now) return
    const t = brightOf(now.thumb, cfg.region, 0.99), k = clamp(235 / Math.max(10, t - 4), 1, 12), lut = Uint8Array.from({ length: 256 }, (_, i) => clamp((i - 4) * k, 0, 255))
    const n = pass.photos.length + 1
    try { store.addPhoto(pass.id, n, pass.start, jpegGray(now.half, now.w, now.h, 72, lut)); pass.photos.push({ n, t: now.t, tag, ...(text ? { text } : {}) }) } catch (e) { log('không lưu được ảnh: ' + e.message) }
  }
  function begin(p) { Object.assign(p, { id: idOf(p.start), photos: [] }); sampler.begin(p, cfg.region, cfg.rotate); shoot(p, 'vào') }
  function finish(p) {
    sampler.end(p, bridge.want)
    const again = p.codes.map(c => [c.text, store.lastSeen(c.text)]).filter(([, t]) => t)
    store.add({ type: 'pass', ...p, ...(again.length ? { again: Object.fromEntries(again) } : {}) }, p.start)
    log(`lượt ${p.id}: ${p.codes.map(c => c.text).join(' + ') || 'KHÔNG CÓ MÃ'}`)
  }
  /** Mất hình lâu (rút dây, tắt cầu nối, người tắt trạm): chốt lượt dở ở hình cuối, ghi khoảng không theo dõi. */
  function resume(t) {
    if (lastFrame && t - lastFrame > rules.gapMs) {
      if (st.pass) { const p = closePass(st, lastFrame, { cut: true }, rules); if (p) finish(p); else sampler.drop() }
      store.add({ type: 'gap', from: lastFrame, to: t, why: why || 'Mất camera hoặc tắt cầu nối' }, lastFrame)
      st = newWrapState(); prev = null
    }
    why = ''
  }
  function light(t, thumb) {
    if (t - lightAt < 1500) return
    lightAt = t
    const next = nextExposure(bridge.want, brightOf(thumb, cfg.region), cfg.maxMs)
    if (Math.abs(next.exposure * next.gain - bridge.want.exposure * bridge.want.gain) < 0.12 * bridge.want.exposure * bridge.want.gain && next.exposure <= cfg.maxMs * 1000) return
    bridge.want = next; skipUntil = t + 500            // vài hình tới còn chụp bằng mức cũ
  }

  const answer = res => res.writeHead(200, { 'Content-Type': 'image/bmp', 'X-Frame-Id': String(view.t), 'X-Marks': encodeURIComponent(JSON.stringify(view.marks)) }).end(view.bmp)
  const placeOf = corners => {
    const p = corners.map(c => rotatePoint(c, cfg.rotate)), x = p.reduce((n, c) => n + c[0], 0) / (p.length || 1), y = p.reduce((n, c) => n + c[1], 0) / (p.length || 1)
    return { p, inside: p.length > 0 && x >= cfg.region[0] && x <= cfg.region[2] && y >= cfg.region[1] && y <= cfg.region[3] }
  }
  function show(px, w, h, t) {
    const small = halve(px, w, h), s = rotate(small, w >> 1, h >> 1, cfg.rotate)
    tracker.frame(small, w >> 1, h >> 1, t); tracking = true
    if (now) { const k = clamp(225 / Math.max(10, brightOf(now.thumb, [0, 0, 1, 1], 0.98) - 4), 1, 12); gain = gain ? gain + (k - gain) * 0.1 : k }   // nhích dần, hình không nhấp nháy
    view = { t, marks: tracker.marks().map(m => ({ text: m.text, ...placeOf(m.p) })), bmp: toBmp(s.px, s.w, s.h, Uint8Array.from({ length: 256 }, (_, i) => clamp((i - 4) * (gain || 1), 0, 255))) }
    viewers.forEach(f => f()); viewers = []
  }

  const station = {
    dir: store.dir,
    on: () => cfg.on,
    /** Đang có màn hình mở xem ⇒ cầu nối lấy hình nhanh cho mượt; đóng màn là về nhịp nhẹ. */
    watched: () => cfg.on && Date.now() - watchedAt < 1500,
    /** Có cần giải mã hình này không. */
    decodes: t => cfg.on && (wantsDecode(st, t, cfg, rules) || !st.pass && station.watched() && t - movedAt < rules.restMs),
    /** Hình cỡ nửa mới (chưa xoay). */
    onHalf(px, w, h, t) {
      if (!cfg.on) return
      if (station.watched()) show(px, w, h, t); else if (tracking) { tracker.clear(); tracking = false }
      if (t - lastLook < LOOK_MS) return
      lastLook = t
      resume(t); lastFrame = t
      const r = rotate(px, w, h, cfg.rotate), thumb = thumbOf(r.px, r.w, r.h, (bridge.want.exposure / 1000) * bridge.want.gain)
      now = { half: r.px, w: r.w, h: r.h, t, thumb }
      if (t < skipUntil) return
      light(t, thumb)
      if (wantEmpty.length) {
        empties = [{ ...thumb, v: thumb.v.slice() }]; spare = null; st = newWrapState(); saveEmpty()
        wantEmpty.forEach(f => f(true)); wantEmpty = []
      }
      const best = compare(thumb), presence = best ? best.p : null, move = motionOf(thumb, prev, cfg.region)
      prev = thumb
      if (move >= MOVE_AT) movedAt = t
      if (presence === null) { if (t - beatAt >= 5000) beat(); return }      // chưa chụp bàn trống: chưa theo dõi được (vẫn ghi giờ, kẻo mỗi lần mở lại đẻ thêm một khoảng "Không theo dõi")
      for (const e of wrapStep(st, { t, presence, moving: move >= MOVE_AT }, cfg, rules)) {
        if (e.type === 'low') { spare = { ...thumb, v: thumb.v.slice() }; continue }
        if (e.type === 'open') begin(e.pass)
        else if (e.type === 'nocode') { alarm = { seq: alarm.seq + 1, start: e.pass.start }; shoot(e.pass, 'chưa có mã') }
        else if (e.type === 'close') finish(e.pass)
        else if (e.type === 'skip') sampler.drop(), store.dropPhotos(e.pass.id, e.pass.start, e.pass.photos.length)
        if (e.type !== 'nocode') beat()
      }
      const p = st.pass, angles = p ? p.photos.filter(x => x.tag === 'góc') : []
      if (p && st.moving && angles.length < rules.maxAngles && t - p.photos[p.photos.length - 1].t >= rules.photoEveryMs) shoot(p, 'góc')
      if (t - beatAt >= 5000) beat()
      // Bàn trống và đứng yên: nhích dần hình mẫu theo ánh sáng / vết bẩn, để chạy nhiều ngày không lệch
      if (!p && !st.moving && presence < emptyAtHalf(cfg.fill)) for (let i = 0, v = best.e.v; i < v.length; i++) v[i] += (thumb.v[i] - v[i]) * 0.002
    },
    /** Hình gốc cả khung, chỉ để ghi mẫu. */
    onFull(img, w, h, t) { if (cfg.on && t >= skipUntil) sampler.onFull(img, w, h, t, { moving: st.moving, empty: empties.length > 0 && !st.pass && !st.moving && st.presence < emptyAtHalf(cfg.fill) }) },
    /** Mã vừa giải (góc theo tỉ lệ của hình CHƯA xoay). Chỉ nhận mã có tâm nằm trong vùng bàn — tem của pallet xếp bên cạnh không tính. */
    onCode(text, t, corners, full) {
      if (!cfg.on) return
      const { inside } = placeOf(corners ?? [])
      if (tracking && full && corners?.length === 4) tracker.code(text, t, corners, tagPatch(new Uint8Array(full.gray), full.width, full.height, corners))
      if (!st.pass) glimpse = { text, t, inside }
      if (!inside || !st.pass && st.presence < emptyAt(cfg.fill)) return      // chưa có pallet: tem cầm tay đưa thử không dính vào pallet lên sau đó
      const fresh = wrapCode(st, { text, t }, rules)
      if (fresh?.done !== undefined) {                 // pallet khác đã thay lên mà máy không thấy bàn trống ở giữa ⇒ hình mẫu đã cũ: chốt lượt cũ, học thêm hình lúc bàn vơi nhất
        if (fresh.done) finish(fresh.done); else { sampler.drop(); store.dropPhotos(fresh.old.id, fresh.old.start, fresh.old.photos.length) }
        if (spare) { empties = [...empties, spare].slice(-4); saveEmpty(); log('camera hoặc đồ đạc đã đổi chỗ: học thêm một hình bàn trống') }
        begin(st.pass)
      }
      if (!st.low) spare = null
      const p1 = st.pass, tems = p1?.photos.filter(x => x.tag === 'tem') ?? []
      // mỗi mã một ảnh lúc tem đang quay về phía camera (kể cả mã đọc được từ lúc pallet còn đang vào bàn)
      if (p1?.codes.some(c => c.text === text) && tems.length < 4 && !tems.some(x => x.text === text)) shoot(p1, 'tem', text)
      if (fresh) beat()
    },
    async handle(req, url, res, json) {
      const q = url.searchParams
      if (req.method === 'GET' && url.pathname === '/wrap/state') {
        const t = Date.now(), p = st.pass
        json(200, { cfg, dir: store.dir, camera: bridge.state, today: dayOf(t), now: t, hasEmpty: empties.length > 0, stale: !lastFrame || t - lastFrame > 3000, presence: st.presence, moving: st.moving,
          decoding: station.decodes(t), shots: bridge.shots, light: bridge.want, alarm, sample: sampler.state(), seen: view && t - view.t < 800 ? view.marks : [],   // `seen`: app bản trước 29/12 chiều vẫn đọc, thiếu là trắng trang
          glimpse: glimpse && !p && t - glimpse.t < 15_000 ? glimpse : null,
          pass: p && { ...p, again: Object.fromEntries(p.codes.map(c => [c.text, store.lastSeen(c.text)]).filter(([, x]) => x)) } })
      } else if (req.method === 'GET' && url.pathname === '/wrap/view') {
        // `after` = hình màn đang có: chờ tới khi có hình mới hơn, nên màn hỏi liên tục mà không hỏi thừa
        const after = Number(q.get('after')) || 0, newer = () => view && view.t > after && Date.now() - view.t < 3000
        watchedAt = Date.now()
        if (cfg.on && !newer()) await new Promise(done => { viewers.push(done); setTimeout(done, 1000) })
        if (cfg.on && newer()) answer(res); else json(503, { state: bridge.state })
      } else if (req.method === 'GET' && url.pathname === '/wrap/day') json(200, { rows: /^\d{4}-\d{2}-\d{2}$/.test(q.get('day') ?? '') ? store.read(q.get('day')) : [] })
      else if (req.method === 'GET' && url.pathname === '/wrap/find') json(200, { rows: store.find(q.get('q') ?? '') })
      else if (req.method === 'GET' && url.pathname === '/wrap/photo') {
        const b = store.photo(q.get('day') ?? '', q.get('id') ?? '', q.get('n') ?? '')
        if (b) res.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(b); else json(404, {})
      } else if (req.method === 'POST' && url.pathname === '/wrap/empty') {
        const ok = cfg.on && await new Promise(done => { wantEmpty.push(done); setTimeout(() => { wantEmpty = wantEmpty.filter(f => f !== done); done(false) }, 4000) })
        json(ok ? 200 : 503, {})
      } else if (req.method === 'POST' && url.pathname === '/wrap/sample') {
        if (q.get('clear') === '1') sampler.clear(); else sampler.set(q.get('on') === '1' && cfg.on)
        json(200, sampler.state())
      } else if (req.method === 'POST' && url.pathname === '/wrap/clear') {
        const ok = store.clear()
        if (ok) {                                      // pallet đang trên bàn được mở thành lượt mới; đang tắt thì khoảng tắt trước đó cũng không tính
          if (st.pass) sampler.drop()
          st = newWrapState(); glimpse = null; if (!cfg.on) lastFrame = 0
          beat(); log('đã xóa sổ và ảnh (bản cất ở thư mục da-xoa)')
        }
        json(200, { ok })
      } else if (req.method === 'POST' && url.pathname === '/wrap/set') {
        const next = { ...cfg }, num = (k, lo, hi) => { const v = Number(q.get(k)); if (q.has(k) && Number.isFinite(v)) next[k] = clamp(v, lo, hi) }
        num('fill', 0.1, 0.95); num('maxMs', 0.2, 10)
        if (['0', '90', '180', '270'].includes(q.get('rotate') ?? '')) next.rotate = Number(q.get('rotate'))
        const r = (q.get('region') ?? '').split(',').map(Number)
        if (r.length === 4 && r.every(v => v >= 0 && v <= 1) && r[2] - r[0] >= 0.1 && r[3] - r[1] >= 0.1) next.region = r
        if (q.has('on')) next.on = q.get('on') === '1'
        if (next.rotate !== cfg.rotate) { empties = []; store.save('ban-trong.json', null); prev = null; st = newWrapState() }   // hình mẫu chụp ở hướng cũ
        if (cfg.on && !next.on) { why = 'Người dùng tắt theo dõi'; sampler.set(false); if (st.pass) { const p = closePass(st, lastFrame, { cut: true }, rules); if (p) finish(p); else sampler.drop() } beat(); now = view = null; gain = 0 }
        cfg = next; store.save('cai-dat.json', cfg)
        json(200, { cfg })
      } else return false
      return true
    },
    /** Mỗi giờ: dọn ảnh cũ, cất hình mẫu đã nhích theo ánh sáng. */
    prune() { if (empties.length) saveEmpty(); return store.prune() },
  }
  return station
}
const emptyAtHalf = fill => fill * 0.3                // chỉ học khi gần như giống hẳn hình mẫu
