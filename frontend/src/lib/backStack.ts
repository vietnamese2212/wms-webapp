// NÚT QUAY LẠI KHI ĐANG MỞ FORM / HỘP THOẠI (23/12/2026, người dùng duyệt): chỉ đóng lớp trên cùng, không rời trang;
// đã nhập dở thì hỏi trước. Trước đó vuốt Quay lại trên điện thoại là rời trang, mất hết phần đang gõ.
//
// Cách làm: lớp đầu tiên mở thì thêm một mục lịch sử ĐỆM cùng địa chỉ. Bấm Quay lại chỉ tiêu mục đệm, trang không đổi.
// Đóng form bằng ✕ / Hủy / Lưu thì KHÔNG gọi history.back(): lệnh đó chạy trễ, sẽ gỡ nhầm trang mới nếu code vừa chuyển trang.
// Mục đệm thừa nằm lại, lần mở sau dùng tiếp; bấm Quay lại khi không có lớp nào mở thì tự lùi thêm một bước nữa.
//
// Mọi Sheet / Dialog tự có hành vi này (components/ui/sheet.tsx, dialog.tsx đặt <BackLayer/>). Form không phải khai gì.
type State = { idx?: number | null; backBase?: boolean; backPad?: boolean } | null
const CLOSE = '[data-back-close]'
const layers: { el: HTMLElement; start: string | null }[] = []
let idx: number | null = null
let ask: () => Promise<boolean> = async () => true
let listening = false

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
  el.querySelectorAll<HTMLElement>('input, textarea, select, [data-form-value], [role=switch], [role=checkbox], [role=radio], [role=combobox]').forEach(x => {
    if (x instanceof HTMLInputElement && (x.type === 'checkbox' || x.type === 'radio')) out.push(String(x.checked))
    else if (x instanceof HTMLInputElement || x instanceof HTMLTextAreaElement || x instanceof HTMLSelectElement) out.push(x.value)
    else out.push(x.getAttribute('aria-checked') ?? x.textContent ?? '')
  })
  return JSON.stringify(out)
}

const isOpen = (l: { el: HTMLElement }) => l.el.isConnected && l.el.dataset.state !== 'closed'   // đang chạy hiệu ứng đóng thì coi như đã đóng
const top = () => layers.filter(isOpen).at(-1)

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
  const dirty = layer.start !== null && !layer.el.hasAttribute('data-back-plain') && values(layer.el) !== layer.start
  if (dirty && !(await ask())) return
  layer.el.querySelector<HTMLElement>(CLOSE)?.click()
}

export function openLayer(el: HTMLElement): () => void {
  noteLocation()
  const layer = { el, start: null as string | null }
  // Mốc so sánh lấy ở lần chạm / gõ ĐẦU TIÊN: lúc đó form đã nạp xong giá trị sẵn có
  const mark = () => { layer.start ??= values(el) }
  el.addEventListener('pointerdown', mark, true); el.addEventListener('keydown', mark, true)
  layers.push(layer)
  pad()
  return () => {
    el.removeEventListener('pointerdown', mark, true); el.removeEventListener('keydown', mark, true)
    const i = layers.indexOf(layer); if (i >= 0) layers.splice(i, 1)
  }
}
