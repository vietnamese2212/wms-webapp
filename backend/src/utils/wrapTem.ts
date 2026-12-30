// Máy quấn (module Automation): đọc một lượt quấn do máy cắm camera gửi lên → kết quả của lượt + tem đã tách thành từng phần.
// MIRROR: frontend/src/utils/wrapCam.ts (wrapResult / wrapTems) — backend/tests/mirror/wrapTem.mirror.test.ts ép hai bên ra cùng kết luận.
import { normalizeQR, parseInboundQR } from './qrParser'

export type WrapResult = 'ok' | 'none' | 'again' | 'multi'
export type WrapRole = 'own' | 'other' | 'unsure'
export interface WrapCodeIn { text: string; reads: number }
export interface WrapPassIn { codes: WrapCodeIn[]; main?: string | null; again?: Record<string, number> | null }
/** Khoá ngắn vì mỗi năm có thể tới vài trăm nghìn dòng — nghĩa từng khoá: migration 20261230_automation_wrap.sql. */
export interface WrapTem {
  t: string; r: WrapRole; v: boolean; n: number; prev?: string
  mat?: string; nsx?: string; exp?: string; cyc?: string; mc?: string; seq?: string; no?: number; nm?: string; lot?: string
}

export function wrapResultOf(p: WrapPassIn): WrapResult {
  if (!p.codes.length) return 'none'
  if (p.codes.length > 1) return 'multi'
  return p.again?.[p.codes[0].text] ? 'again' : 'ok'
}

const day = (d: Date | null) => d?.toISOString().slice(0, 10)
/** Các tem của lượt, tem của pallet đứng đầu. Nhiều tem mà máy không chỉ ra được thì để `unsure`, không đoán. */
export function wrapTemsOf(p: WrapPassIn): WrapTem[] {
  const own = p.codes.length === 1 ? p.codes[0].text : p.main
  return p.codes.map((c): WrapTem => {
    const q = parseInboundQR(c.text), prev = p.again?.[c.text]
    const base: WrapTem = { t: normalizeQR(c.text), r: !own ? 'unsure' : c.text === own ? 'own' : 'other', v: q.is_valid, n: c.reads, ...(prev ? { prev: new Date(prev).toISOString() } : {}) }
    if (!q.is_valid) return base
    const parts: Partial<WrapTem> = {
      mat: q.material_code, nsx: day(q.production_date), exp: day(q.expiry_date), cyc: q.cycle.trim().toUpperCase(), mc: q.machine_code.trim().toUpperCase(),
      seq: q.pallet_sequence, no: q.pallet_sequence_no != null && Number.isFinite(q.pallet_sequence_no) && q.pallet_sequence_no < 1e6 ? q.pallet_sequence_no : undefined, nm: q.manufacturer_code, lot: q.batch ?? undefined,
    }
    return { ...base, ...Object.fromEntries(Object.entries(parts).filter(([, v]) => v !== undefined && v !== '')) }
  }).sort((a, b) => Number(b.r === 'own') - Number(a.r === 'own'))
}
