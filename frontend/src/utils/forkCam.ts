// Trạm "Camera xe nâng": trạng thái và cài đặt, hỏi cầu nối Sentech trên CÙNG máy tính (scripts/sentech/fork-station.mjs). Sổ các lượt thì đọc từ máy chủ của app.
import { stationAsk, stationView, type WrapUpload } from './wrapCam'

export interface ForkConfig { on: boolean; rotate: 0 | 90 | 180 | 270; maxMs: number; open: number; load: number; auto: boolean }
interface Near { text: string; t: number; dist: number }
export interface ForkState {
  cfg: ForkConfig; dir: string; camera: string; today: string; now: number; stale: boolean; blocked: boolean; since: number; detail: number | null; limit: number; measured: boolean; measuring: 'open' | 'load' | null
  decoding: boolean; light: { exposure: number; gain: number }; blind: boolean; carry: { codes: string[]; from: string | null; start: number } | null; settling: boolean; near: { pallet: Near | null; location: Near | null }
  places: number; upload: WrapUpload; station_code: string | null; warehouse_id: string | null
}
/** Dòng trong sổ ở máy, dùng khi máy này chưa nối với app. */
export type ForkLocalRow = { type: 'move' | 'seen'; id: string; start: number; end: number; codes: { text: string; reads: number }[]; from: string | null; loc: string | null; choices?: string[]; sure: boolean; why?: string } | { type: 'gap'; from: number; to: number; why: string }

export const forkState = () => stationAsk<ForkState>('/fork/state')
export const forkDay = async (day: string) => (await stationAsk<{ rows: ForkLocalRow[] }>(`/fork/day?day=${day}`)).rows
/** `warehouse`: kho các lượt từ giờ ghi vào; lượt đang dở được chốt về kho cũ. */
export const forkSet = (v: Partial<ForkConfig> & { warehouse?: string }) => stationAsk<{ cfg: ForkConfig }>('/fork/set?' + Object.entries(v).map(([k, x]) => `${k}=${typeof x === 'boolean' ? (x ? 1 : 0) : String(x)}`).join('&'), 'POST')
/** Đo độ nét của hình lúc càng trống / lúc có hàng (2 giây), hoặc bỏ số đo. */
export const forkMeasure = (what: 'open' | 'load' | 'clear') => stationAsk<{ ok: boolean }>(`/fork/measure?what=${what}`, 'POST')
export const forkView = (after: number) => stationView('/fork/view', after)
