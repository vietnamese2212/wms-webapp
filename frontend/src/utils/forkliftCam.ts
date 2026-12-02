// CAMERA GẮN XE NÂNG (thử nghiệm 2/12) — phần SUY LUẬN thuần, không đụng camera / DOM để kiểm được bằng test.
// Ý tưởng của user: camera trên xe nâng tự bắt tem pallet + nhãn vị trí, người lái không phải quét ("quên, nhầm thì theo dõi hỏng hết").
// Đo trên clip mẫu của user (camera gắn trên giá nâng): tem pallet đọc được lúc xe TIẾN TỚI, mất hẳn trong lúc CHỞ (camera áp sát thùng hàng),
// rồi đọc lại được lúc xe LÙI RA sau khi đặt. Luật suy ra từ đúng chuỗi đó:
//   thấy pallet P → mất dấu P            ⇒ coi như ĐÃ LẤY P (đang chở)
//   đang chở P → thấy lại P              ⇒ ĐÃ ĐẶT P xuống
//   nhãn vị trí thấy gần lúc đặt (trước hoặc sau, trong `locWindowMs`) ⇒ P nằm ở vị trí đó; không thấy ⇒ báo "chưa rõ vị trí"
// Đây là SUY ĐOÁN từ một camera: xe lướt qua một pallet rồi đi tiếp cũng thành "đã lấy". Tab thử in cả dòng thời gian thô để người xem tự soi.
import { isValidTem } from './qr'
import { normalizeLocScan } from './locationScan'

export type CamKind = 'pallet' | 'location'
export interface CamHit { text: string; /** cạnh mã tính theo điểm ảnh của khung hình gốc */ size: number }
export type CamEventType = 'SEE' | 'LOST' | 'PICK' | 'DROP' | 'PLACED' | 'NO_LOC'
export interface CamEvent { at: number; type: CamEventType; kind: CamKind; code: string; loc?: string; size?: number }
export interface CamTrack { code: string; kind: CamKind; firstAt: number; lastAt: number; hits: number; visible: boolean; size: number; minSize: number; maxSize: number }
export interface CamPlacement { pallet: string; loc: string | null; at: number; pickedAt: number | null }
export interface CamConfig { /** không thấy mã quá bấy nhiêu ms ⇒ coi là mất dấu */ lostMs: number; /** nhãn vị trí cách lúc đặt tối đa bấy nhiêu ms thì gán cho pallet */ locWindowMs: number
  /** vừa đặt P xong: mất dấu P trong khoảng này là do xe lùi ra, KHÔNG tính là lấy lại */ redropMs: number }
export const CAM_DEFAULTS: CamConfig = { lostMs: 1500, locWindowMs: 20000, redropMs: 30000 }

export interface CamState {
  tracks: Map<string, CamTrack>
  carrying: { code: string; since: number } | null
  lastLoc: { code: string; at: number } | null
  /** pallet vừa đặt mà chưa thấy nhãn vị trí — chờ nhãn trong locWindowMs */
  waitLoc: { pallet: string; at: number; pickedAt: number | null } | null
  lastDrop: { code: string; at: number } | null
  events: CamEvent[]
  placements: CamPlacement[]
}
export const newCamState = (): CamState => ({ tracks: new Map(), carrying: null, lastLoc: null, waitLoc: null, lastDrop: null, events: [], placements: [] })

export const camKindOf = (text: string): CamKind => (isValidTem(text) ? 'pallet' : 'location')
const keyOf = (text: string, kind: CamKind) => (kind === 'pallet' ? text.trim() : normalizeLocScan(text))

/** Nạp MỘT khung hình (các mã đọc được ở thời điểm `now`, ms). Trả các sự kiện MỚI phát sinh ở khung này (đã ghi vào state.events). */
export function camStep(s: CamState, hits: CamHit[], now: number, cfg: CamConfig = CAM_DEFAULTS): CamEvent[] {
  const out: CamEvent[] = []
  const emit = (e: CamEvent) => { s.events.push(e); out.push(e) }
  const place = (pallet: string, loc: string | null, at: number, pickedAt: number | null) => {
    s.placements.push({ pallet, loc, at, pickedAt })
    emit(loc ? { at, type: 'PLACED', kind: 'pallet', code: pallet, loc } : { at, type: 'NO_LOC', kind: 'pallet', code: pallet })
  }
  for (const h of hits) {
    const kind = camKindOf(h.text), code = keyOf(h.text, kind)
    if (!code) continue
    let t = s.tracks.get(code)
    if (!t) { t = { code, kind, firstAt: now, lastAt: now, hits: 0, visible: false, size: h.size, minSize: h.size, maxSize: h.size }; s.tracks.set(code, t) }
    const wasVisible = t.visible
    t.lastAt = now; t.hits++; t.visible = true; t.size = h.size; t.minSize = Math.min(t.minSize, h.size); t.maxSize = Math.max(t.maxSize, h.size)
    if (!wasVisible) emit({ at: now, type: 'SEE', kind, code, size: h.size })
    if (kind === 'location') {
      s.lastLoc = { code, at: now }
      if (s.waitLoc) { place(s.waitLoc.pallet, code, now, s.waitLoc.pickedAt); s.waitLoc = null }
    } else if (!wasVisible && s.carrying?.code === code) {
      // đang chở P mà thấy lại tem P ⇒ P đã rời càng (xe lùi ra)
      const pickedAt = s.carrying.since
      s.carrying = null; s.lastDrop = { code, at: now }
      emit({ at: now, type: 'DROP', kind, code })
      if (s.lastLoc && now - s.lastLoc.at <= cfg.locWindowMs) place(code, s.lastLoc.code, now, pickedAt)
      else s.waitLoc = { pallet: code, at: now, pickedAt }
    }
  }
  for (const t of s.tracks.values()) {
    if (!t.visible || now - t.lastAt <= cfg.lostMs) continue
    t.visible = false
    emit({ at: now, type: 'LOST', kind: t.kind, code: t.code })
    if (t.kind !== 'pallet' || s.carrying) continue
    if (s.lastDrop?.code === t.code && now - s.lastDrop.at <= cfg.redropMs) continue   // xe vừa đặt P rồi lùi ra
    s.carrying = { code: t.code, since: t.lastAt }
    emit({ at: now, type: 'PICK', kind: 'pallet', code: t.code })
  }
  if (s.waitLoc && now - s.waitLoc.at > cfg.locWindowMs) { place(s.waitLoc.pallet, null, now, s.waitLoc.pickedAt); s.waitLoc = null }
  return out
}

/** DỪNG quay / hết clip: pallet đã đặt mà đang chờ nhãn vị trí thì chốt luôn là "không thấy nhãn vị trí" (không để lượt đặt biến mất). */
export function camFlush(s: CamState, now: number): CamEvent[] {
  if (!s.waitLoc) return []
  const e: CamEvent = { at: now, type: 'NO_LOC', kind: 'pallet', code: s.waitLoc.pallet }
  s.placements.push({ pallet: s.waitLoc.pallet, loc: null, at: s.waitLoc.at, pickedAt: s.waitLoc.pickedAt })
  s.events.push(e); s.waitLoc = null
  return [e]
}

export const CAM_EVENT_LABEL: Record<CamEventType, string> = {
  SEE: 'Thấy', LOST: 'Mất dấu', PICK: 'Lấy pallet (suy đoán)', DROP: 'Đặt pallet xuống', PLACED: 'Ghi nhận vị trí', NO_LOC: 'Đặt xong nhưng không thấy nhãn vị trí',
}
