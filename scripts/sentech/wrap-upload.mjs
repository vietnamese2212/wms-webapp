// Gửi sổ máy quấn / sổ xe nâng lên app (module Automation). Mỗi lượt một dòng chữ, KHÔNG gửi ảnh. Sổ trên máy vẫn là bản gốc: mất mạng, app nghỉ thì để đó, có lại thì gửi tiếp.
//   <thư mục>/gui-len-app.json  { url, key, station_code, warehouse_id } — không có file này thì không gửi gì. `key` là khoá tạo ở app: Kết nối API, quyền "Máy quấn".
//   <thư mục>/da-gui.json       { "2026-12-30": { n: số dòng đã gửi, size: cỡ file sổ lúc đó } }
// App nhận theo (mã trạm, số lượt) nên gửi lại dòng cũ là vô hại.
const BATCH = 200, WAIT_MAX = 300_000, WAIT_NET = 30_000      // app trả lỗi thì nghỉ giãn dần tới 5 phút · mất mạng thì thử lại chậm nhất 30 giây (lái xe đang chờ)
const wrapRow = r => (r.type === 'gap'
  ? { type: 'gap', id: `gap-${Math.round(r.from)}`, start: Math.round(r.from), end: Math.round(r.to), why: String(r.why ?? '').slice(0, 200) }
  : { type: 'pass', id: r.id, start: Math.round(r.start), end: Math.round(r.end), spin: Math.round(r.spin ?? 0), codes: r.codes.slice(0, 20).map(c => ({ text: c.text, reads: c.reads ?? 0 })),
      ...(r.main ? { main: r.main } : {}), ...(r.again ? { again: r.again } : {}), photos: r.photos?.length ?? 0, ...(r.cut ? { cut: true } : {}) })
const safeUrl = u => /^https:\/\//.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(u)      // khoá không đi qua đường không mã hoá

/** `path`: cổng nhận · `toRow`: dòng sổ → dòng gửi (null = chỉ giữ ở máy) · `chosen`: kho người chạy đang chọn, đè kho khai trong file.
 *  Mỗi dòng sổ có thể mang `wh` (kho lúc ghi): đổi kho khi còn dòng chưa gửi thì dòng cũ vẫn về đúng kho cũ. */
export function createUploader({ store, path = '/automation/wrap', chosen = () => null, toRow = wrapRow, log = () => {}, fetchFn = fetch, now = Date.now }) {
  let sent = store.json('da-gui.json', {}), busy = false, waitUntil = 0, wait = 0
  const state = { on: false, pending: 0, last: 0, error: '' }
  const fresh = () => store.days().flatMap(day => {                                   // [{ day, from, rows, size }] các ngày có dòng chưa gửi
    const size = store.size(day), s = sent[day]
    if (s && s.size === size) return []
    const rows = store.read(day), from = s && s.n <= rows.length ? s.n : 0            // ít dòng hơn lần trước = sổ đã bị xoá làm lại
    return [{ day, from, rows, size }]
  })
  async function post(cfg, rows) {
    const r = await fetchFn(cfg.url.replace(/\/+$/, '') + '/api/integration/v1' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': cfg.key }, signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({ station_code: cfg.station_code, warehouse_id: cfg.warehouse_id, rows }) })
    if (r.ok) return
    let msg = ''
    try { msg = (await r.json())?.error?.message ?? '' } catch { /* không phải JSON */ }
    throw Object.assign(new Error(msg || `App trả lỗi ${r.status}`), { status: r.status })
  }
  /** Một dòng app không nhận thì bỏ riêng dòng đó (sổ trên máy vẫn còn), không để nó chặn mọi dòng sau. */
  async function push(cfg, rows) {
    try { await post(cfg, rows) } catch (e) {
      if (e.status !== 400 || /warehouse|kho|trạm|station/i.test(e.message)) throw e
      if (rows.length === 1) { log(`app không nhận lượt ${rows[0].id}: ${e.message}`); return }
      const half = rows.length >> 1
      await push(cfg, rows.slice(0, half)); await push(cfg, rows.slice(half))
    }
  }
  const linked = () => { const c = store.json('gui-len-app.json', null); return c?.url && c.key && c.station_code ? c : null }
  const config = () => { const c = linked(), wh = chosen() || c?.warehouse_id; return c && wh ? { ...c, warehouse_id: wh, home: c.warehouse_id || wh } : null }
  return {
    state: () => ({ ...state }),
    linked,
    config,
    /** Hỏi app một thứ (danh mục vị trí của kho) bằng cùng khoá. Chưa khai nơi gửi thì trả null. */
    async ask(p) {
      const cfg = config()
      if (!cfg || !safeUrl(cfg.url)) return null
      const r = await fetchFn(cfg.url.replace(/\/+$/, '') + '/api/integration/v1' + p + '?warehouse_id=' + encodeURIComponent(cfg.warehouse_id), { headers: { 'X-API-Key': cfg.key }, signal: AbortSignal.timeout(30_000) })
      if (!r.ok) throw Object.assign(new Error(`App trả lỗi ${r.status}`), { status: r.status })
      return (await r.json()).data
    },
    /** Xoá sổ trên máy: quên dấu đã gửi (app vẫn giữ dòng cũ). */
    reset() { sent = {}; store.save('da-gui.json', sent) },
    async tick() {
      const cfg = config()
      state.on = !!cfg
      if (!state.on) { state.pending = 0; state.error = ''; return }
      if (busy || now() < waitUntil) return
      busy = true
      try {
        if (!safeUrl(cfg.url)) throw new Error('Địa chỉ app phải là https')
        const todo = fresh()
        state.pending = todo.reduce((n, d) => n + d.rows.length - d.from, 0)
        for (const d of todo) {
          for (let i = d.from; i < d.rows.length;) {
            const whOf = r => r.wh || cfg.home, warehouse_id = whOf(d.rows[i]), next = d.rows.slice(i, i + BATCH), cut = next.findIndex(r => whOf(r) !== warehouse_id), part = cut < 0 ? next : next.slice(0, cut)
            await push({ ...cfg, warehouse_id }, part.map(toRow))
            state.pending -= part.length; state.last = now()
            i += part.length
            sent = { ...sent, [d.day]: { n: i, size: i >= d.rows.length ? d.size : -1 } }; store.save('da-gui.json', sent)
          }
          if (d.from >= d.rows.length) { sent = { ...sent, [d.day]: { n: d.rows.length, size: d.size } }; store.save('da-gui.json', sent) }
        }
        if (state.error) log('gửi lên app: đã nối lại')
        state.error = ''; wait = 0
      } catch (e) {
        const msg = e.status ? e.message : /phải là https/.test(e.message) ? e.message : 'Không gọi được app (mất mạng?)'
        if (msg !== state.error) log('chưa gửi được lên app: ' + msg)
        state.error = msg; wait = Math.min(e.status ? WAIT_MAX : WAIT_NET, wait ? wait * 2 : 15_000); waitUntil = now() + wait
      } finally { busy = false }
    },
  }
}
