// NÚT QUAY LẠI KHI ĐANG MỞ FORM / HỘP THOẠI (23/12/2026, người dùng duyệt): chỉ đóng lớp trên cùng, không rời trang;
// đã nhập dở thì hỏi trước. Trước đó vuốt Quay lại trên điện thoại là rời trang, mất hết phần đang gõ.
//
// Cách làm: lớp đầu tiên mở thì thêm một mục lịch sử ĐỆM cùng địa chỉ. Bấm Quay lại chỉ tiêu mục đệm, trang không đổi.
// Đóng form bằng ✕ / Hủy / Lưu thì KHÔNG gọi history.back(): lệnh đó chạy trễ, sẽ gỡ nhầm trang mới nếu code vừa chuyển trang.
// Mục đệm thừa nằm lại, lần mở sau dùng tiếp; bấm Quay lại khi không có lớp nào mở thì tự lùi thêm một bước nữa.
//
// ✕, Hủy, Đóng, chạm ra ngoài và phím Esc cũng hỏi như vậy (23/12) — cùng một phép đo "đã nhập dở" với nút Quay lại.
// Mọi Sheet / Dialog tự có hành vi này (components/ui/sheet.tsx, dialog.tsx đặt <BackLayer/>). Form không phải khai gì.
type State = { idx?: number | null; backBase?: boolean; backPad?: boolean } | null
const CLOSE = '[data-back-close]'
const layers: { el: HTMLElement; start: string | null; touched: boolean }[] = []
let idx: number | null = null
let ask: () => Promise<boolean> = async () => true
let listening = false
let passing = false   // người dùng đã đồng ý bỏ ⇒ lần bấm đóng này đi thẳng

export const setBackAsk = (f: () => Promise<boolean>) => { ask = f }
const stateNow = () => window.history.state as State
/** Router vừa đổi trang: nhớ vị trí để phân biệt "lùi từ mục đệm" với "tiến / lùi từ trang khác". */
export function noteLocation(): void {
  if (!listening) { listening = true; window.addEventListener('popstate', () => { void onPop() }, true) }   // capture: chạy trước router
  idx = stateNow()?.idx ?? idx
}

/** Mọi giá trị người dùng nhập / chọn được trong form, để biết đã nhập dở chưa. */
function values(el: HTMLElement): string {
  const out: string[] = []
  // Ô tìm / lọc / quét không phải dữ liệu của form ("Tìm hoặc nhập…" thì có: chữ gõ vào là giá trị)
  const view = (x: HTMLElement) => x instanceof HTMLInputElement && (x.type === 'search' || /^\s*(Tìm|Lọc|Quét)(?! hoặc nhập)/i.test(x.placeholder))
  el.querySelectorAll<HTMLElement>('input, textarea, select, [data-form-value], [role=switch], [role=checkbox], [role=radio], [role=combobox]').forEach(x => {
    if (view(x)) return
    if (x instanceof HTMLInputElement && (x.type === 'checkbox' || x.type === 'radio')) out.push(String(x.checked))
    else if (x instanceof HTMLInputElement || x instanceof HTMLTextAreaElement || x instanceof HTMLSelectElement) out.push(x.value)
    else out.push(x.getAttribute('aria-checked') ?? x.textContent ?? '')
  })
  return JSON.stringify(out)
}

const isOpen = (l: { el: HTMLElement }) => l.el.isConnected && l.el.dataset.state !== 'closed'   // đang chạy hiệu ứng đóng thì coi như đã đóng
const top = () => layers.filter(isOpen).at(-1)
type Layer = (typeof layers)[number]
const isPlain = (l: Layer) => l.el.hasAttribute('data-back-plain')
const isDirty = (l: Layer) => l.touched && l.start !== null && !isPlain(l) && values(l.el) !== l.start
/** Có form nào đang nhập dở không (hết phiên thì giữ form lại, cho đăng nhập tại chỗ). */
export const hasUnsaved = () => pageDrafts.size > 0 || layers.some(l => isOpen(l) && isDirty(l))
/** Trang nhập thẳng trên màn (Cài đặt WMS, phiếu chi phí…) đang có thay đổi chưa lưu — trang khai qua hook usePageDraft. */
const pageDrafts = new Set<symbol>()
export function holdPageDraft(): () => void { const k = Symbol(); pageDrafts.add(k); return () => { pageDrafts.delete(k) } }
/** Vừa ghi xong xuống máy chủ: phần đang có trong form trên cùng coi như đã lưu. Form nằm dưới (mở "Thêm nhanh" từ form khác) vẫn là nhập dở. */
export function noteSaved(): void { const l = layers.filter(l => isOpen(l) && !isPlain(l)).at(-1); if (l) { l.start = null; l.touched = false } }

const pressClose = (b: HTMLElement | null) => { passing = true; try { b?.click() } finally { passing = false } }
async function askThenPress(b: HTMLElement | null): Promise<void> { if (await ask()) pressClose(b) }
/** Chạm ra ngoài / Esc: đang nhập dở thì giữ form lại và hỏi. */
export function guardDismiss(e: Event): void {
  const l = top()
  if (e.defaultPrevented || !l || !isDirty(l)) return
  e.preventDefault()
  void askThenPress(l.el.querySelector<HTMLElement>(CLOSE))
}

function pad(): void {
  const s = stateNow()
  if (s?.backPad) return
  window.history.replaceState({ ...s, backBase: true }, '')
  window.history.pushState({ ...s, backPad: true }, '')
}

async function onPop(): Promise<void> {
  const s = stateNow(), before = idx
  idx = s?.idx ?? idx
  const layer = top()
  // Chỉ xử lý khi vừa lùi từ mục đệm về đúng trang của nó; các bước chuyển trang khác để router lo
  if (!s?.backBase || (s.idx != null && s.idx !== before)) return
  if (!layer) { window.history.back(); return }
  pad()
  if (isDirty(layer) && !(await ask())) return
  pressClose(layer.el.querySelector<HTMLElement>(CLOSE))
}

export function openLayer(el: HTMLElement): () => void {
  noteLocation()
  const layer = { el, start: null as string | null, touched: false }
  // Mốc so sánh lấy ngay TRƯỚC lần đầu người dùng thật sự nhập / chọn. Chạm vào chỗ trống thì chưa tính: form còn đang tự điền
  // (màn Lập mẻ nạp xong mới điền chu kỳ, ngày) mà lấy mốc sớm là hỏi oan lúc đóng.
  const mark = () => { if (!layer.touched) layer.start = values(el) }
  const touch = (e: Event) => { const t = (e.target as Element).closest('button, a, label, input, textarea, select, li, [role], [data-form-value], [data-combofield-portal]'); if (e.type === 'input' || (t && t !== el)) layer.touched = true }
  // Bắt ở pha capture để chặn trước khi nút tự đóng form
  const onClick = (e: MouseEvent) => {
    const b = (e.target as Element | null)?.closest?.<HTMLElement>('button')
    if (passing || !b || b.closest('[role=dialog], [role=alertdialog]') !== el) return
    if (!b.matches(CLOSE) && !/^(Hủy|Hủy bỏ|Đóng)$/.test((b.textContent ?? '').trim())) return
    if (!isDirty(layer)) return
    e.preventDefault(); e.stopPropagation()
    void askThenPress(b)
  }
  el.addEventListener('click', onClick, true)
  el.addEventListener('click', touch, true); el.addEventListener('input', touch, true)
  el.addEventListener('pointerdown', mark, true); el.addEventListener('keydown', mark, true)
  layers.push(layer)
  pad()
  return () => {
    el.removeEventListener('click', onClick, true)
    el.removeEventListener('click', touch, true); el.removeEventListener('input', touch, true)
    el.removeEventListener('pointerdown', mark, true); el.removeEventListener('keydown', mark, true)
    const i = layers.indexOf(layer); if (i >= 0) layers.splice(i, 1)
  }
}
