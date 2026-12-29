// "Ghi mẫu" của trạm máy quấn: chuỗi hình CỠ GỐC của vùng bàn khi có pallet, để chỉnh cách đọc tem và làm phần đếm lớp mà không phải ra máy quấn
// (người dùng chốt 29/12: càng nhẹ càng tốt, không bao giờ quá 1 GB; chỉ nằm trên máy cắm camera). Phát lại: SENTECH_GRAB_SCRIPT=scripts/sentech/replay-wrap.mjs.
//   <thư mục>/mau/nen.jpg             cả khung lúc bàn trống
//   <thư mục>/mau/<mã lượt>/<ms>.jpg  vùng bàn (chưa xoay), <ms> tính từ lúc pallet lên bàn · tin.json: vị trí vùng, mức sáng, kết quả đọc
import fs from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { rotatePoint } from './wrap-logic.mjs'

export const SAMPLE_LIMITS = { bytes: 500_000_000, passes: 20, shots: 45, everyMs: 333, quality: 82 }   // 45 tấm = 15 giây quay, hơn một vòng
const PAD = 0.04                                      // chừa mép quanh vùng bàn
/** Vùng bàn (trên hình đã xoay) → ô chữ nhật trên hình gốc của camera, chẵn 8 điểm ảnh. */
export function cropOf([x0, y0, x1, y1], deg, w, h) {
  const a = rotatePoint([Math.max(0, x0 - PAD), Math.max(0, y0 - PAD)], (360 - deg) % 360), b = rotatePoint([Math.min(1, x1 + PAD), Math.min(1, y1 + PAD)], (360 - deg) % 360)
  const lo = (p, q, n) => Math.floor(Math.min(p, q) * n / 8) * 8, hi = (p, q, n) => Math.min(n, Math.ceil(Math.max(p, q) * n / 8) * 8)
  const x = lo(a[0], b[0], w), y = lo(a[1], b[1], h)
  return { x, y, w: hi(a[0], b[0], w) - x, h: hi(a[1], b[1], h) - y }
}
export function cut(img, w, c) {
  const out = new Uint8Array(c.w * c.h)
  for (let y = 0; y < c.h; y++) out.set(img.subarray((c.y + y) * w + c.x, (c.y + y) * w + c.x + c.w), y * c.w)
  return out
}

export function createSampler(root, { limits = SAMPLE_LIMITS, log = () => {} } = {}) {
  const dir = path.join(root, 'mau')
  const isPass = f => /^\d{8}-\d{6}$/.test(f)
  const scan = () => {                                // đếm lại từ đĩa: tắt mở cầu nối giữa đợt vẫn đúng trần
    let bytes = 0, passes = 0
    const add = d => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) { if (isPass(f.name)) passes++; add(p) } else bytes += fs.statSync(p).size } }
    try { add(dir) } catch { /* chưa có mẫu nào */ }
    return { bytes, passes }
  }
  let { bytes, passes } = scan(), on = false, cur = null, last = 0, busy = false, worker = null, job = 0
  const jobs = new Map(), share = limits.bytes / limits.passes
  const full = () => passes >= limits.passes && !cur || bytes >= limits.bytes
  const stop = why => { if (on) { on = false; log('ngừng ghi mẫu: ' + why) } }
  const encode = (px, w, h, done) => {
    if (!worker) {
      worker = new Worker(new URL('./sample-worker.mjs', import.meta.url)); worker.unref()
      worker.on('message', m => { busy = false; const f = jobs.get(m.id); jobs.delete(m.id); f?.(Buffer.from(m.jpg)) })
      worker.on('error', e => { worker = null; busy = false; jobs.clear(); stop(e.message) })
    }
    busy = true; jobs.set(++job, done); worker.postMessage({ id: job, px: px.buffer, w, h, quality: limits.quality }, [px.buffer])
  }
  /** Trần dung lượng kiểm TRƯỚC khi ghi: không có tấm nào vượt. */
  const write = (f, jpg) => {
    if (bytes + jpg.length > limits.bytes) { stop('đủ dung lượng'); return 0 }
    try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, jpg); bytes += jpg.length; return jpg.length } catch (e) { stop(e.message); return 0 }
  }
  return {
    /** Không còn tấm nào đang nén / chờ ghi. */
    idle: () => !busy,
    state: () => ({ on, passes, bytes, maxBytes: limits.bytes, maxPasses: limits.passes, full: full() }),
    set(v) { ({ bytes, passes } = scan()); on = v && !full(); return on },
    clear() { on = false; cur = null; jobs.clear(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); ({ bytes, passes } = scan()) },
    begin(pass, region, rotate) { if (on && passes < limits.passes) cur = { pass, region, rotate, dir: path.join(dir, pass.id), bytes: 0, n: 0 } },
    /** Hình gốc cả khung; gọi trước khi bộ đệm được chuyển đi giải mã. */
    onFull(img, w, h, t, { moving, empty }) {
      if (!on || busy || t - last < limits.everyMs) return
      if (!cur) {
        if (!empty || fs.existsSync(path.join(dir, 'nen.jpg'))) return
        last = t; encode(img.slice(), w, h, jpg => write(path.join(dir, 'nen.jpg'), jpg))
        return
      }
      if (cur.bytes >= share || cur.n >= limits.shots || (!moving && t - last < 3000)) return      // pallet đứng yên: 3 giây một tấm là đủ
      last = t
      const c = cur
      c.crop ??= cropOf(c.region, c.rotate, w, h); c.full ??= { w, h }
      encode(cut(img, w, c.crop), c.crop.w, c.crop.h, jpg => {
        if (c.dropped || c.bytes + jpg.length > share) return
        const wrote = write(path.join(c.dir, String(Math.max(0, t - c.pass.start)).padStart(6, '0') + '.jpg'), jpg)
        if (wrote) { if (!c.n++) passes++; c.bytes += wrote }
      })
    },
    end(pass, light) {
      const c = cur; cur = null
      if (!c || !c.n) return
      write(path.join(c.dir, 'tin.json'), Buffer.from(JSON.stringify({ crop: c.crop, full: c.full, rotate: c.rotate, region: c.region, light, start: pass.start, end: pass.end, codes: pass.codes })))
      if (full()) stop('đủ mẫu')
    },
    /** Lượt không đáng ghi (người đi qua): bỏ mẫu của lượt đó. */
    drop() { const c = cur; cur = null; if (!c) return; c.dropped = true; try { fs.rmSync(c.dir, { recursive: true, force: true, maxRetries: 5 }) } catch { /* đang bị giữ */ } ({ bytes, passes } = scan()) },
  }
}
