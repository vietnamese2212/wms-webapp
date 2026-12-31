// Trạm "Đọc pallet trên máy quấn": đọc sổ và trạng thái từ cầu nối Sentech trên CÙNG máy tính (scripts/sentech/wrap-station.mjs).
// Không gọi máy chủ của app, không ghi database — mọi thứ nằm trên máy cắm camera.
import { LINKED_CAMS } from './cognexCam'
import { isValidTem, materialCodeOf } from './qr'
import type { QrMark } from './qrLock'

const URL_BASE = LINKED_CAMS.sentech.url
export interface WrapConfig { on: boolean; rotate: 0 | 90 | 180 | 270; maxMs: number }
export interface WrapCode { text: string; first: number; last: number; reads: number }
export interface WrapPhoto { n: number; t: number; tag: string; text?: string }
export interface WrapPass { type: 'pass'; id: string; start: number; end: number; spin: number; codes: WrapCode[]; others: WrapCode[]; photos: WrapPhoto[]; again?: Record<string, number>; main?: string; cut?: boolean }
export interface WrapGap { type: 'gap'; from: number; to: number; why: string }
/** Đợt ghi mẫu hình gốc để chỉnh đọc tem / đếm lớp (trần cứng ở cầu nối). */
export interface WrapSample { on: boolean; passes: number; bytes: number; maxBytes: number; maxPasses: number; full: boolean }
/** Gửi sổ lên module Automation; `on` = máy này đã khai nơi gửi. Cầu nối bản cũ không có mục này. */
export interface WrapUpload { on: boolean; pending: number; last: number; error: string }
export type WrapRow = WrapPass | WrapGap
export interface WrapState {
  cfg: WrapConfig; dir: string; camera: string; today: string; now: number; turning?: boolean; stale: boolean; moving: boolean; decoding: boolean
  light: { exposure: number; gain: number }; alarm: { seq: number; start: number }; sample: WrapSample; upload?: WrapUpload; glimpse?: { text: string; t: number; inside: boolean } | null; pass: Omit<WrapPass, 'end' | 'type'> | null
}

/** Hỏi cầu nối (dùng chung cho mọi trạm camera). */
export async function stationAsk<T>(path: string, method: 'GET' | 'POST' = 'GET'): Promise<T> {
  let r: Response
  try { r = await fetch(URL_BASE + path, { method, cache: 'no-store' }) } catch { throw new Error(LINKED_CAMS.sentech.noBridge) }
  if (r.status === 404) throw new Error('Cầu nối đang chạy là bản cũ, chưa có tính năng này. Đóng cửa sổ cầu nối rồi mở lại.')
  if (!r.ok) throw new Error(LINKED_CAMS.sentech.noDevice)
  return await r.json()
}
export const wrapState = () => stationAsk<WrapState>('/wrap/state')
export const wrapDay = async (day: string) => (await stationAsk<{ rows: WrapRow[] }>(`/wrap/day?day=${day}`)).rows
export const wrapFind = async (q: string) => (await stationAsk<{ rows: WrapPass[] }>(`/wrap/find?q=${encodeURIComponent(q)}`)).rows
export const wrapSample = (v: 'on' | 'off' | 'clear') => stationAsk<WrapSample>(`/wrap/sample?${v === 'clear' ? 'clear=1' : `on=${v === 'on' ? 1 : 0}`}`, 'POST')
/** Xóa sổ và ảnh của mọi ngày để đếm lại từ đầu; cài đặt và mẫu giữ nguyên. */
export async function wrapClear() { if (!(await stationAsk<{ ok: boolean }>('/wrap/clear', 'POST')).ok) throw new Error('Chưa xóa được vì có file đang mở. Đóng ảnh hoặc thư mục đang xem rồi bấm lại.') }
export const wrapSet = (v: Partial<WrapConfig>) => stationAsk<{ cfg: WrapConfig }>('/wrap/set?' + Object.entries(v).map(([k, x]) => `${k}=${typeof x === 'boolean' ? (x ? 1 : 0) : String(x)}`).join('&'), 'POST')
/** Khung của các mã trên đúng hình đó (cầu nối bám sẵn). Cầu nối bản cũ không gửi ⇒ không có khung. */
function marksOf(r: Response): QrMark[] { try { return JSON.parse(decodeURIComponent(r.headers.get('X-Marks') ?? '[]')) as QrMark[] } catch { return [] } }
/** Hình mới hơn hình `after` (cầu nối giữ lời gọi tới khi có); null khi trạm tắt / mất camera. */
export interface StationFrame { id: number; bmp: ArrayBuffer; marks: QrMark[] }
export const wrapView = (after: number) => stationView('/wrap/view', after)
export async function stationView(path: string, after: number): Promise<StationFrame | null> {
  try { const r = await fetch(`${URL_BASE}${path}?after=${after}`, { cache: 'no-store' }); return r.ok ? { id: Number(r.headers.get('X-Frame-Id')) || 0, marks: marksOf(r), bmp: await r.arrayBuffer() } : null } catch { return null }
}
/**
 * Vẽ hình xám 8 bit (BMP cầu nối gửi) thẳng lên canvas. Không qua Blob + createImageBitmap: 20 hình mỗi giây thì trình duyệt không kịp dọn,
 * bộ nhớ tăng ~30 MB mỗi giây rồi sập trang (đo 29/12), mà trang này mở cả ngày. Trả false khi không phải hình hợp lệ.
 */
export function drawGrayBmp(canvas: HTMLCanvasElement, bmp: ArrayBuffer, keep: { image?: ImageData }): boolean {
  if (bmp.byteLength < 54 + 1024) return false
  const d = new DataView(bmp), w = d.getInt32(18, true), h = Math.abs(d.getInt32(22, true)), off = d.getUint32(10, true), stride = Math.ceil(w / 4) * 4, ctx = canvas.getContext('2d')
  if (!ctx || d.getUint16(28, true) !== 8 || w <= 0 || off + stride * h > bmp.byteLength) return false
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
  if (keep.image?.width !== w || keep.image.height !== h) keep.image = ctx.createImageData(w, h)
  const src = new Uint8Array(bmp), out = new Uint32Array(keep.image.data.buffer), tone = new Uint32Array(256)
  for (let i = 0; i < 256; i++) tone[i] = 0xff000000 | (d.getUint32(54 + i * 4, true) & 0xffffff)
  for (let y = 0, o = 0; y < h; y++) for (let x = 0, p = off + y * stride; x < w; x++) out[o++] = tone[src[p + x]]
  ctx.putImageData(keep.image, 0, 0)
  return true
}
const VN_DAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' })
export const wrapPhotoUrl = (p: Pick<WrapPass, 'id' | 'start'>, n: number) => `${URL_BASE}/wrap/photo?day=${VN_DAY.format(p.start)}&id=${p.id}&n=${n}`

export type WrapResult = 'ok' | 'none' | 'multi' | 'again'
/** Máy chỉ nói cái nó thấy, không kết luận hộ: không mã · từ hai mã khác nhau · một mã đã thấy trước đó (quấn lại hoặc in trùng: người xem ảnh mới biết) · một mã lần đầu thấy. */
export function wrapResult(p: Pick<WrapPass, 'codes' | 'again'>): WrapResult {
  if (!p.codes.length) return 'none'
  if (p.codes.length > 1) return 'multi'
  return p.again?.[p.codes[0].text] ? 'again' : 'ok'
}
/** Các tem trên một pallet, tem của pallet đứng đầu. Nhiều tem mà cầu nối không đủ căn cứ thì để "Chưa rõ", không đoán. */
export const WRAP_ROLE = { own: 'Tem của pallet', other: 'Tem khác trên pallet', unsure: 'Chưa rõ tem nào đúng' } as const
export function wrapTems(p: Pick<WrapPass, 'codes' | 'main'>): (WrapCode & { role: keyof typeof WRAP_ROLE })[] {
  const own = p.codes.length === 1 ? p.codes[0].text : p.main
  return p.codes.map(c => ({ ...c, role: !own ? 'unsure' as const : c.text === own ? 'own' as const : 'other' as const })).sort((a, b) => Number(b.role === 'own') - Number(a.role === 'own'))
}
export const WRAP_RESULT = {
  ok: { label: 'Đọc được', tone: 'green' }, none: { label: 'Không có mã', tone: 'red' }, multi: { label: 'Nhiều mã', tone: 'amber' }, again: { label: 'Trùng mã', tone: 'purple' },
} as const
/** Số của một ngày. Bốn loại cộng lại đúng bằng số lượt quấn. */
export function wrapTotals(rows: WrapRow[]) {
  const t = { turns: 0, ok: 0, none: 0, multi: 0, again: 0, blindMs: 0 }
  for (const r of rows) if (r.type === 'gap') t.blindMs += r.to - r.from; else { t.turns++; t[wrapResult(r)]++ }
  return t
}
const VN_TIME = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'medium' })
/** Dữ liệu thô để lọc / dò mã khi đối chiếu: mỗi mã một dòng, lượt nhiều mã thì nhiều dòng cùng số lượt, lượt không mã vẫn có một dòng. */
export function wrapRaw(rows: WrapRow[]) {
  const at = (ms: number) => VN_TIME.format(ms), sec = (ms: number) => Math.round(ms / 1000)
  return rows.flatMap<Record<string, string | number>>(r => {
    if (r.type === 'gap') return [{ 'Số lượt': '', 'Giờ vào': at(r.from), 'Giờ ra': at(r.to), 'Kết quả': 'Không theo dõi', 'Mã tem': '', 'Vai trò tem': '', 'Mã hàng': '', 'Đúng mẫu tem': '', 'Số mã của lượt': '', 'Lần đọc': '', 'Lần trước qua bàn': '', 'Quay (giây)': '', 'Trên bàn (giây)': sec(r.to - r.from), 'Số ảnh': '', 'Ghi chú': r.why }]
    return (r.codes.length ? wrapTems(r) : [null]).map(c => ({
      'Số lượt': r.id, 'Giờ vào': at(r.start), 'Giờ ra': at(r.end), 'Kết quả': WRAP_RESULT[wrapResult(r)].label, 'Mã tem': c?.text ?? '', 'Vai trò tem': c ? WRAP_ROLE[c.role] : '', 'Mã hàng': c && isValidTem(c.text) ? materialCodeOf(c.text) : '', 'Đúng mẫu tem': c ? (isValidTem(c.text) ? 'Có' : 'Không') : '',
      'Số mã của lượt': r.codes.length, 'Lần đọc': c?.reads ?? 0, 'Lần trước qua bàn': c && r.again?.[c.text] ? at(r.again[c.text]) : '', 'Quay (giây)': sec(r.spin), 'Trên bàn (giây)': sec(r.end - r.start), 'Số ảnh': r.photos.length, 'Ghi chú': r.cut ? 'Mất hình giữa chừng' : '',
    }))
  })
}
/** 75 → "1 phút 15 giây". */
export function wrapSpan(ms: number): string {
  const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60)
  return h ? `${h} giờ ${m} phút` : m ? `${m} phút ${s % 60} giây` : `${s} giây`
}
