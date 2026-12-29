// Sổ của trạm máy quấn, nằm trên máy tính cắm camera (user 29/12: chạy 24/7, không ghi lên database, không qua Vercel).
//   <thư mục>/so/2026-12-29.jsonl   mỗi dòng một lượt (`type: pass`) hoặc một khoảng không theo dõi (`type: gap`) — giữ mãi, rất nhẹ
//   <thư mục>/anh/2026-12-29/<id>-<n>.jpg   ảnh — giữ `photoDays` ngày và không quá `photoGb` GB, cũ nhất xoá trước
//   <thư mục>/cai-dat.json · dang-chay.json (lượt đang mở + giờ hình cuối, để máy tắt ngang không mất dấu)
import fs from 'node:fs'
import path from 'node:path'

const DAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' })
export const dayOf = t => DAY.format(t)
const isDay = s => /^\d{4}-\d{2}-\d{2}$/.test(s)

export function openStore(dir, { photoDays = 30, photoGb = 20 } = {}) {
  const book = path.join(dir, 'so'), pics = path.join(dir, 'anh')
  fs.mkdirSync(book, { recursive: true }); fs.mkdirSync(pics, { recursive: true })
  const file = day => path.join(book, day + '.jsonl')
  /** Một lượt có thể ghi nhiều lần (nối thêm vào): dòng sau cùng của `id` là đúng, đứng ở chỗ dòng đầu. */
  const read = day => [...raw(day).reduce((m, r, i) => m.set(r.type === 'pass' ? r.id : i, r), new Map()).values()]
  const raw = day => {
    let text = ''
    try { text = fs.readFileSync(file(day), 'utf8') } catch { return [] }
    return text.split('\n').flatMap(l => { if (!l) return []; try { return [JSON.parse(l)] } catch { return [] } })   // dòng viết dở lúc mất điện: bỏ
  }
  const days = () => fs.readdirSync(book).filter(f => f.endsWith('.jsonl')).map(f => f.slice(0, -6)).filter(isDay).sort()
  const seen = new Map()                                     // mã → { days, last }: tìm lại lượt cũ, biết "quấn lại"
  const index = (r, day) => { if (r.type === 'pass') for (const c of r.codes) { const e = seen.get(c.text) ?? { days: new Set(), last: 0 }; e.days.add(day); e.last = Math.max(e.last, r.end); seen.set(c.text, e) } }
  for (const d of days()) read(d).forEach(r => index(r, d))
  const json = (name, fallback) => {
    for (const f of [name, name + '.tmp']) try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) } catch { /* thử bản kế */ }
    return fallback
  }
  // Windows: phần mềm diệt virus / sao lưu giữ file vài mili giây là lệnh ghi hỏng (EPERM). Trạm chạy 24/7 nên không lệnh đĩa nào được làm sập cầu nối:
  // cài đặt thì ghi bản tạm trước rồi thay, thay không được thì ghi đè (hỏng nữa thì còn bản tạm); dòng sổ chưa ghi được thì giữ lại, lần sau ghi tiếp.
  const save = (name, value) => {
    const f = path.join(dir, name), tmp = f + '.tmp', text = JSON.stringify(value)
    try { fs.writeFileSync(tmp, text); try { fs.renameSync(tmp, f) } catch { fs.writeFileSync(f, text) } return true } catch { return false }
  }
  let queue = []                                             // { day, line } chưa ghi được
  const flush = () => {
    while (queue.length) {
      const { day, line } = queue[0], f = file(day)
      try {
        let torn = false
        if (fs.existsSync(f)) { const b = fs.readFileSync(f); torn = b.length > 0 && b[b.length - 1] !== 10 }
        fs.appendFileSync(f, (torn ? '\n' : '') + line + '\n')
      } catch { return false }
      queue = queue.slice(1)
    }
    return true
  }
  return {
    dir, read, json, save, flush,
    /** Ghi một dòng vào sổ của ngày bắt đầu. */
    add(r, t) {
      const day = dayOf(t)
      queue.push({ day, line: JSON.stringify(r) }); index(r, day); flush()
    },
    /** Lần gần nhất mã này đã qua bàn (ms), 0 = chưa. */
    lastSeen: text => seen.get(text)?.last ?? 0,
    /** Các lượt có mã chứa `q`, mới nhất trước. */
    find(q, max = 100) {
      const want = q.trim().toUpperCase(), hit = new Set()
      if (!want) return []
      for (const [text, e] of seen) if (text.toUpperCase().includes(want)) e.days.forEach(d => hit.add(d))
      const out = []
      for (const d of [...hit].sort().reverse()) {
        out.push(...read(d).filter(r => r.type === 'pass' && r.codes.some(c => c.text.toUpperCase().includes(want))).reverse())
        if (out.length >= max) break
      }
      return out.slice(0, max)
    },
    addPhoto(id, n, t, jpg) { const d = path.join(pics, dayOf(t)); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${id}-${n}.jpg`), jpg) },
    dropPhotos(id, t, n) { for (let i = 1; i <= n; i++) try { fs.rmSync(path.join(pics, dayOf(t), `${id}-${i}.jpg`), { force: true }) } catch { /* đang bị giữ: hết hạn ảnh sẽ dọn */ } },
    /** Chuyển ảnh của lượt `p` sang tên lượt `to` (cùng ngày), đánh số tiếp. Trả danh sách ảnh đã chuyển được. */
    movePhotos(p, to, pending = () => false) {
      const d = path.join(pics, dayOf(p.start)), from = to.photos.reduce((m, x) => Math.max(m, x.n), 0)
      return p.photos.flatMap((x, i) => { const n = from + 1 + i; if (n > 60) return []; if (pending(p.id, x.n, { id: to.id, n, start: to.start })) return [{ ...x, n }]; try { fs.renameSync(path.join(d, `${p.id}-${x.n}.jpg`), path.join(d, `${to.id}-${n}.jpg`)); return [{ ...x, n }] } catch { return [] } })
    },
    photo(day, id, n) {
      if (!isDay(day) || !/^\d{8}-\d{6}$/.test(id) || !/^\d{1,2}$/.test(n)) return null
      try { return fs.readFileSync(path.join(pics, day, `${id}-${n}.jpg`)) } catch { return null }
    },
    /** Làm lại từ đầu: cất sổ và ảnh của mọi ngày vào `da-xoa` (chỉ giữ lần xóa gần nhất, phòng bấm nhầm). Trả false khi Windows đang giữ file, lúc đó sổ còn nguyên. */
    clear() {
      const bin = path.join(dir, 'da-xoa'), old = bin + '-cu'
      try {
        fs.rmSync(old, { recursive: true, force: true, maxRetries: 5 })
        if (fs.existsSync(bin)) fs.renameSync(bin, old)
        fs.mkdirSync(bin)
        fs.renameSync(pics, path.join(bin, 'anh'))
        try { fs.renameSync(book, path.join(bin, 'so')) } catch (e) { fs.renameSync(path.join(bin, 'anh'), pics); throw e }
      } catch { fs.mkdirSync(pics, { recursive: true }); return false }
      fs.mkdirSync(book, { recursive: true }); fs.mkdirSync(pics, { recursive: true })
      queue = []; seen.clear()
      try { fs.rmSync(old, { recursive: true, force: true, maxRetries: 5 }) } catch { /* lần xóa sau dọn */ }
      return true
    },
    /** Xoá ảnh quá hạn / quá dung lượng (chỉ thư mục ảnh theo ngày do trạm tạo; không bao giờ xoá ảnh hôm nay). */
    prune(now = Date.now()) {
      const today = dayOf(now), oldest = dayOf(now - photoDays * 86400000)
      const dirs = fs.readdirSync(pics).filter(isDay).sort().map(day => {
        const p = path.join(pics, day)
        return { day, p, size: fs.readdirSync(p).reduce((n, f) => n + fs.statSync(path.join(p, f)).size, 0) }
      })
      let total = dirs.reduce((n, d) => n + d.size, 0)
      for (const d of dirs) if (d.day < today && (d.day < oldest || total > photoGb * 1e9)) { fs.rmSync(d.p, { recursive: true, force: true }); total -= d.size }
      return total
    },
  }
}
