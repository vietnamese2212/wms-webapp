// Trạm "Đọc pallet trên máy quấn": nối luật (wrap-logic) với hình của cầu nối, sổ trên đĩa (wrap-store) và các đường /wrap/* cho màn hình của app.
// Chạy TRONG cầu nối nên đóng trình duyệt vẫn theo dõi; đang bật thì giữ camera 24/7 (StViewer không mở được) và tự chỉnh sáng, màn khác không đổi được.
import fs from 'node:fs'
import { Worker } from 'node:worker_threads'
import { halve } from './enhance.mjs'
import { jpegGray, toBmp } from './jpeg.mjs'
import { createTracker, tagPatch } from './track.mjs'
import { boxShare } from './layers.mjs'
import { createSampler } from './wrap-sample.mjs'
import { openStore, dayOf } from './wrap-store.mjs'
import { createUploader } from './wrap-upload.mjs'
import { WRAP_DEFAULTS, WRAP_RULES, brightOf, closePass, lotOf, mainCode, newWrapState, nextExposure, onTurn, rotate, rotatePoint, thumbOf, turnBox, wantsDecode, wrapCode, wrapStep } from './wrap-logic.mjs'

const LOOK_MS = 240                                   // nhịp so hình (chuyển động, có / không có pallet)
const pad = n => String(n).padStart(2, '0')
const idOf = t => { const d = new Date(t); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}` }
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

export function createWrapStation({ dir, bridge, log = () => {}, rules = WRAP_RULES, photoDays, photoGb, sampleLimits, photoNow = false }) {
  const sampler = createSampler(dir, { limits: sampleLimits, log })
  const store = openStore(dir, { photoDays, photoGb }), uploader = createUploader({ store, log })
  let cfg = { ...WRAP_DEFAULTS, ...store.json('cai-dat.json', {}) }
  delete cfg.fill
  let st = newWrapState(), now = null                  // now: { half, w, h, t, thumb } đã xoay
  let lastLook = 0, lightAt = 0, skipUntil = 0, alarm = { seq: 0, start: 0 }, view = null, beatAt = 0
  const lastLots = () => [dayOf(Date.now() - 86400000), dayOf(Date.now())].flatMap(d => store.read(d)).flatMap(r => r.type === 'pass' ? (r.main ? [r.main] : r.codes.length === 1 ? [r.codes[0].text] : []) : []).map(lotOf).slice(-30)
  let lots = lastLots()                                // lô của 30 pallet gần nhất đã rõ tem: biết tem nào là của pallet khi trên đó có nhiều tem
  const mainOf = p => p.codes.length > 1 ? mainCode(p.codes, lots, x => !!store.lastSeen(x)) : null
  let glimpse = null                                   // đưa tem vào khi chưa có pallet quay: chỉ hiện để thử máy, không ghi sổ
  let watchedAt = 0, viewers = [], gain = 0, tracking = false
  const tracker = createTracker()                      // khung bám tem trên hình xem trực tiếp, chỉ để vẽ
  // hình xem trực tiếp: chỉ dựng khi có người đang xem, theo mọi hình về (không theo nhịp so hình)
  // Lần trước dừng lúc nào, có lượt nào đang mở không
  const before = store.json('dang-chay.json', null)
  let lastFrame = before?.t ?? 0, why = before?.why ?? ''
  if (before?.pass) { const p = closePass({ ...newWrapState(), pass: before.pass }, before.t, { type: 'pass', cut: true }, rules); if (p) store.add(p, p.start) }
  const beat = () => { store.save('dang-chay.json', { t: lastFrame, why, pass: st.pass }); store.flush(); beatAt = lastFrame }

  // Nén ảnh ở luồng riêng: nén ngay tại đây thì mỗi ảnh làm hình trực tiếp khựng 60–400 ms. Ảnh chưa nén xong mà lượt bị bỏ thì thôi, không ghi ra đĩa.
  let press = null, jobNo = 0
  const jobs = new Map()                               // số việc → { id, n, start }
  function savePhoto(job, px, w, h, lut) {
    if (photoNow) { store.addPhoto(job.id, job.n, job.start, jpegGray(px, w, h, 72, lut)); return }
    if (!press) {
      press = new Worker(new URL('./sample-worker.mjs', import.meta.url)); press.unref()
      press.on('message', m => { const j = jobs.get(m.id); jobs.delete(m.id); if (j) try { store.addPhoto(j.id, j.n, j.start, Buffer.from(m.jpg)) } catch (e) { log('không lưu được ảnh: ' + e.message) } })
      press.on('error', e => { press = null; jobs.clear(); log('luồng nén ảnh hỏng: ' + e.message) })
    }
    const copy = px.slice()
    jobs.set(++jobNo, job); press.postMessage({ id: jobNo, px: copy.buffer, w, h, quality: 72, lut }, [copy.buffer])
  }
  const forget = id => { for (const [k, j] of jobs) if (id === undefined || j.id === id) jobs.delete(k) }
  function shoot(pass, tag, text) {
    if (!now) return
    const t = brightOf(now.thumb, cfg.region, 0.99), k = clamp(235 / Math.max(10, t - 4), 1, 12), lut = Uint8Array.from({ length: 256 }, (_, i) => clamp((i - 4) * k, 0, 255))
    const n = pass.photos.length + 1
    try { savePhoto({ id: pass.id, n, start: pass.start }, now.half, now.w, now.h, lut); pass.photos.push({ n, t: now.t, tag, ...(text ? { text } : {}) }) } catch (e) { log('không lưu được ảnh: ' + e.message) }
  }
  // WRAP_TRACE=<file>: ghi nhịp của máy (hình thu nhỏ 8 lần + mọi lần đọc mã) để dựng và thử lại luật tách lượt; tự dừng ở 600 MB
  const trace = process.env.WRAP_TRACE
  let traced = 0
  function traceLook(t, th) { if (!trace || traced > 600e6) return; const b = Buffer.alloc(16 + th.v.length); b.writeDoubleLE(t, 0); b.writeUInt16LE(th.w, 8); b.writeUInt16LE(th.h, 10); b.writeFloatLE(th.light, 12); for (let i = 0; i < th.v.length; i++) b[16 + i] = Math.min(255, th.v[i] * th.light + 0.5); traced += b.length; try { fs.appendFileSync(trace + '.bin', b) } catch { /* bỏ một hình */ } }
  function traceCode(text, t, p) { if (trace) try { fs.appendFileSync(trace + '.codes.jsonl', JSON.stringify({ text, t, p }) + '\n') } catch { /* bỏ một lần đọc */ } }
  function begin(p) { const b = turnBox(st); if (b) { cfg = { ...cfg, region: b.map(v => Math.round(v * 1000) / 1000) }; store.save('cai-dat.json', cfg) }
    Object.assign(p, { id: idOf(p.start), photos: [] }); sampler.begin(p, cfg.region, cfg.rotate); shoot(p, 'vào') }
  function finish(p) {
    sampler.end(p, bridge.want)
    // Máy chỉ GHI NHẬN: mỗi lần quấn là một dòng, mã đã thấy trước đó thì kèm giờ lần trước. Không tự gộp, không tự kết luận là quấn lại hay hai pallet in trùng mã — người đối chiếu mới biết.
    const again = p.codes.map(c => [c.text, store.lastSeen(c.text)]).filter(([, t]) => t)
    const main = mainOf(p), own = main ?? (p.codes.length === 1 ? p.codes[0].text : null)
    if (own) lots = [...lots, lotOf(own)].slice(-30)
    store.add({ type: 'pass', ...p, ...(main ? { main } : {}), ...(again.length ? { again: Object.fromEntries(again) } : {}) }, p.start)
    log(`lượt ${p.id}: ${p.codes.map(c => c.text).join(' + ') || 'KHÔNG CÓ MÃ'}`)
  }
  /** Mất hình lâu (rút dây, tắt cầu nối, người tắt trạm): chốt lượt dở ở hình cuối, ghi khoảng không theo dõi. */
  function resume(t) {
    if (lastFrame && t - lastFrame > rules.gapMs) {
      if (st.pass) { const p = closePass(st, lastFrame, { cut: true }, rules); if (p) finish(p); else sampler.drop() }
      store.add({ type: 'gap', from: lastFrame, to: t, why: why || 'Mất camera hoặc tắt cầu nối' }, lastFrame)
      st = newWrapState()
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

  /** Đổi hướng xoay giữa lượt: chốt lượt dở chứ không bỏ. */
  function cutPass(t) { if (st.pass) { const p = closePass(st, t, {}, rules); if (p) finish(p); else sampler.drop() } st = newWrapState() }
  function angleShot(t) { const p = st.pass; if (p && st.moving && p.photos.filter(x => x.tag === 'góc').length < rules.maxAngles && t - p.photos[p.photos.length - 1].t >= rules.photoEveryMs) shoot(p, 'góc') }
  const answer = res => res.writeHead(200, { 'Content-Type': 'image/bmp', 'X-Frame-Id': String(view.t), 'X-Marks': encodeURIComponent(JSON.stringify(view.marks)) }).end(view.bmp)
  const placeOf = corners => {                         // tâm tem trên hình đã xoay; `inside`: tem của pallet đang quay (chưa có pallet nào quay thì coi là được)
    const p = corners.map(c => rotatePoint(c, cfg.rotate)), x = p.reduce((n, c) => n + c[0], 0) / (p.length || 1), y = p.reduce((n, c) => n + c[1], 0) / (p.length || 1)
    return { p, x, y, inside: p.length > 0 && (!st.pass || onTurn(st, x, y) > 0) }
  }
  function show(px, w, h, t) {
    const small = halve(px, w, h), s = rotate(small, w >> 1, h >> 1, cfg.rotate)
    tracker.frame(small, w >> 1, h >> 1, t); tracking = true
    if (now) { const k = clamp(225 / Math.max(10, brightOf(now.thumb, [0, 0, 1, 1], 0.98) - 4), 1, 12); gain = gain ? gain + (k - gain) * 0.1 : k }   // nhích dần, hình không nhấp nháy
    view = { t, marks: tracker.marks().map(m => { const { p, inside } = placeOf(m.p); return { text: m.text, p, inside } }), bmp: toBmp(s.px, s.w, s.h, Uint8Array.from({ length: 256 }, (_, i) => clamp((i - 4) * (gain || 1), 0, 255))) }
    viewers.forEach(f => f()); viewers = []
  }

  const station = {
    dir: store.dir,
    on: () => cfg.on,
    /** Đang có màn hình mở xem ⇒ cầu nối lấy hình nhanh cho mượt; đóng màn là về nhịp nhẹ. */
    watched: () => cfg.on && Date.now() - watchedAt < 1500,
    /** Có cần giải mã hình này không. */
    decodes: t => cfg.on && wantsDecode(st, t, rules),
    /** Hình cỡ nửa mới (chưa xoay). */
    onHalf(px, w, h, t) {
      if (!cfg.on) return
      if (station.watched()) show(px, w, h, t); else if (tracking) { tracker.clear(); tracking = false }
      if (t - lastLook < LOOK_MS) return
      lastLook = t
      resume(t); lastFrame = t
      const r = rotate(px, w, h, cfg.rotate), thumb = thumbOf(r.px, r.w, r.h, (bridge.want.exposure / 1000) * bridge.want.gain)
      now = { half: r.px, w: r.w, h: r.h, t, thumb }
      traceLook(t, thumb)
      if (t < skipUntil) return
      light(t, thumb)
      for (const e of wrapStep(st, { t, thumb, boxes: boxShare(r.px, r.w, r.h) }, rules)) {
        if (e.type === 'open') begin(e.pass)
        else if (e.type === 'nocode') { alarm = { seq: alarm.seq + 1, start: e.pass.start }; shoot(e.pass, 'chưa có mã') }
        else if (e.type === 'close') finish(e.pass)
        else if (e.type === 'skip') sampler.drop(), forget(e.pass.id), store.dropPhotos(e.pass.id, e.pass.start, e.pass.photos.length)
        if (e.type !== 'nocode') beat()
      }
      angleShot(t)
      if (t - beatAt >= 5000) beat()
    },
    /** Hình gốc cả khung, chỉ để ghi mẫu. */
    onFull(img, w, h, t) { if (cfg.on && t >= skipUntil) sampler.onFull(img, w, h, t, { moving: st.moving, empty: !st.pass && !st.moving }) },
    /** Mã vừa giải (góc theo tỉ lệ của hình CHƯA xoay). Chỉ nhận tem nằm ở chỗ đang quay — tem của pallet đứng chờ bên cạnh không tính. */
    onCode(text, t, corners, full) {
      if (!cfg.on) return
      const { inside, p: place, x, y } = placeOf(corners ?? [])
      traceCode(text, t, place)
      if (tracking && full && corners?.length === 4) tracker.code(text, t, corners, tagPatch(new Uint8Array(full.gray), full.width, full.height, corners))
      if (!st.pass) glimpse = { text, t, inside }
      if (!place.length) return
      const got = wrapCode(st, { text, t, x, y }, rules)
      if (!got) return
      if (got.done) { finish(got.done); begin(st.pass) }     // pallet khác đã thay lên mà máy không thấy bàn dừng ở giữa
      const p1 = st.pass, tems = p1?.photos.filter(x => x.tag === 'tem') ?? []
      // mỗi mã một ảnh lúc tem đang quay về phía camera (kể cả mã đọc được từ lúc pallet còn đang vào bàn)
      if (p1?.codes.some(c => c.text === text) && tems.length < 4 && !tems.some(x => x.text === text)) shoot(p1, 'tem', text)
      if (got.fresh) beat()
    },
    async handle(req, url, res, json) {
      const q = url.searchParams
      if (req.method === 'GET' && url.pathname === '/wrap/state') {
        const t = Date.now(), p = st.pass
        json(200, { cfg: { fill: WRAP_RULES.turn, ...cfg }, dir: store.dir, camera: bridge.state, today: dayOf(t), now: t, hasEmpty: true, turning: st.turning, stale: !lastFrame || t - lastFrame > 3000, presence: st.level, moving: st.moving,
          decoding: station.decodes(t), shots: bridge.shots, light: bridge.want, alarm, sample: sampler.state(), upload: uploader.state(), seen: view && t - view.t < 800 ? view.marks : [],   // `seen`: app bản trước 29/12 chiều vẫn đọc, thiếu là trắng trang
          glimpse: glimpse && !p && t - glimpse.t < 15_000 ? glimpse : null,
          pass: p && { ...p, main: mainOf(p) ?? undefined, again: Object.fromEntries(p.codes.map(c => [c.text, store.lastSeen(c.text)]).filter(([, x]) => x)) } })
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
        json(200, { ok: true })                        // bản app cũ còn nút này: nay không cần nữa
      } else if (req.method === 'POST' && url.pathname === '/wrap/sample') {
        if (q.get('clear') === '1') sampler.clear(); else sampler.set(q.get('on') === '1' && cfg.on)
        json(200, sampler.state())
      } else if (req.method === 'POST' && url.pathname === '/wrap/clear') {
        const ok = store.clear()
        if (ok) {
          uploader.reset()                             // pallet đang trên bàn được mở thành lượt mới; đang tắt thì khoảng tắt trước đó cũng không tính
          forget(); if (st.pass) sampler.drop()
          st = newWrapState(); glimpse = null; lots = []; if (!cfg.on) lastFrame = 0
          beat(); log('đã xóa sổ và ảnh (bản cất ở thư mục da-xoa)')
        }
        json(200, { ok })
      } else if (req.method === 'POST' && url.pathname === '/wrap/set') {
        const next = { ...cfg }, num = (k, lo, hi) => { const v = Number(q.get(k)); if (q.has(k) && Number.isFinite(v)) next[k] = clamp(v, lo, hi) }
        num('maxMs', 0.2, 10)
        if (['0', '90', '180', '270'].includes(q.get('rotate') ?? '')) next.rotate = Number(q.get('rotate'))
        if (q.has('on')) next.on = q.get('on') === '1'
        if (next.rotate !== cfg.rotate) { cutPass(lastFrame); next.region = WRAP_DEFAULTS.region }
        if (cfg.on && !next.on) { why = 'Người dùng tắt theo dõi'; sampler.set(false); if (st.pass) { const p = closePass(st, lastFrame, { cut: true }, rules); if (p) finish(p); else sampler.drop() } beat(); now = view = null; gain = 0 }
        cfg = next; store.save('cai-dat.json', cfg)
        json(200, { cfg })
      } else return false
      return true
    },
    /** Gửi các lượt mới lên app (module Automation); chưa khai gui-len-app.json thì không làm gì. */
    upload: () => uploader.tick(),
    /** Mỗi giờ: dọn ảnh cũ. */
    prune: () => store.prune(),
  }
  return station
}
