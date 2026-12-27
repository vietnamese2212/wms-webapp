// CHUỖI TEM PALLET V1 ở backend (27/12, Nhập upload tự cấp số tem). MIRROR: frontend/src/utils/palletLabelCode.ts (clean · toDdmmyy · buildQR)
// — tests/mirror/palletLabelCode.mirror.test.ts ép hai bản ra cùng chuỗi và parseInboundQR bóc lại đúng từng đoạn.
export const clean = (s: string) => (s ?? '').trim().replace(/[_;\s]+/g, '')

export function toDdmmyy(iso: string): string {
  if (!iso || iso.length < 10) return ''
  const [y, m, d] = iso.slice(0, 10).split('-')
  return `${d}${m}${y.slice(2)}`
}

/** Phần đứng trước STT: `ddmmyy_Mã_Lot_NCC_` — STT nối tiếp trong cùng tiền tố này. */
export const temPrefix = (p: { iso: string; code: string; cycle: string; machine: string }): string =>
  `${[toDdmmyy(p.iso), clean(p.code), clean(p.cycle), clean(p.machine)].join('_')}_`

export const buildQR = (p: { iso: string; code: string; cycle: string; machine: string; seq: string; nmsx: string }): string =>
  `${temPrefix(p)}${p.seq}_${clean(p.nmsx)}`
