// Rà Gemini Nhập kho (16/12): màn QUÉT NHẬP báo "Hợp lệ" cho tem `_` ngày sai rồi máy chủ từ chối lúc Lưu.
// Bản cũ (InboundScanSheet validateQR) tự kiểm ngày và CHỈ kiểm khi đoạn ngày đủ 6 ký tự ⇒ "70526_…", "0705260_…", "ab0526_…" lọt;
// tem đã nhập bắn kèm CR/LF (súng PDA) vẫn "Hợp lệ" vì so chuỗi thô. Nay luật nằm ở utils/inboundScan.validateInboundTem:
// cấu trúc qua isValidTem (mirror BE parseInboundQR), trùng tem qua normalizeQR.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { parseInboundQR } from '../../src/utils/qrParser'
import { validateInboundTem } from '../../../frontend/src/utils/inboundScan'
import { rng, N, SEED, type Rng } from '../helpers/rng'

const order = (code: string | null, pallets: string[] = []) =>
  ({ material: code ? { material_code: code } : null, inventory_entries: pallets.map(p => ({ pallet_code: p })) })

const GOOD_V1 = '070526_510000127_C05_M1_001_B'
const GOOD_V2 = '50033;      1;TA260705A018;05/07/2026;05/03/2027;      1;05:26'

describe('Màn quét nhập — kiểm tem trước khi Lưu (validateInboundTem)', () => {
  it('tem `_` ngày sai (5 / 7 ký tự, có chữ, ngày không có thật) KHÔNG báo Hợp lệ — máy chủ cũng loại', () => {
    const bad = [
      '70526_510000127_C05_M1_001_B',     // ngày 5 ký tự — bản cũ bỏ qua kiểm ngày
      '0705260_510000127_C05_M1_001_B',   // ngày 7 ký tự — bản cũ bỏ qua kiểm ngày
      'ab0526_510000127_C05_M1_001_B',    // có chữ (đủ 6 ký tự) — NaN lọt mọi phép so
      '_510000127_C05_M1_001_B',          // trống ngày
      '310226_510000127_C05_M1_001_B',    // 31/02 không có thật
      '071326_510000127_C05_M1_001_B',    // tháng 13
    ]
    for (const raw of bad) {
      expect(parseInboundQR(raw).is_valid, `BE ${raw}`).toBe(false)
      const r = validateInboundTem(raw, order('510000127'))
      expect(r.ok, `FE ${raw} → ${r.msg}`).toBe(false)
    }
  })

  it('tem đúng hai định dạng: Hợp lệ; sai mã hàng: báo sai mã', () => {
    expect(validateInboundTem(GOOD_V1, order('510000127')).ok).toBe(true)
    expect(validateInboundTem(GOOD_V2, order('50033')).ok).toBe(true)
    const wrong = validateInboundTem(GOOD_V1, order('50033'))
    expect(wrong.ok).toBe(false)
    expect(wrong.msg).toMatch(/Sai mã hàng/)
  })

  it('tem đã nhập trong phiếu: bắn kèm CR/LF / space (súng PDA) vẫn nhận ra là trùng', () => {
    for (const raw of [GOOD_V1 + '\r\n', ' ' + GOOD_V1, GOOD_V1 + '\t']) {
      const r = validateInboundTem(raw, order('510000127', [GOOD_V1]))
      expect(r.ok, JSON.stringify(raw)).toBe(false)
      expect(r.msg).toMatch(/đã được nhập/)
    }
    const r2 = validateInboundTem(GOOD_V2 + '\r\n', order('50033', [GOOD_V2]))
    expect(r2.ok).toBe(false)
  })

  it(`fuzz (seed ${SEED}): máy quét nói Hợp lệ ⇔ máy chủ nhận tem`, () => {
    const r = rng()
    const dd = (x: Rng) => x.pick(['01', '05', '15', '28', '29', '30', '31', '00', '32', '99', '7', 'ab', '', '070'])
    const mm = (x: Rng) => x.pick(['01', '02', '04', '06', '07', '12', '00', '13', 'x1'])
    const yy = (x: Rng) => x.pick(['24', '25', '26', '27', '99', '00'])
    const dmy = (x: Rng) => x.bool(0.85) ? `${dd(x)}/${mm(x)}/20${yy(x)}` : x.pick(['', '2026-07-05', '31/02/2026', 'rác'])
    for (let i = 0; i < N; i++) {
      let raw: string
      if (r.bool()) {
        const parts = [`${dd(r)}${mm(r)}${yy(r)}`, r.pick(['510000127', '50033', '', 'ABC']), r.pick(['C05', '']), r.pick(['M1', '']), r.pick(['001', '']), r.pick(['B', ''])]
        raw = parts.slice(0, r.bool(0.85) ? 6 : r.int(1, 6)).join('_')
      } else {
        const parts = [r.pick(['50033', '', 'AB-1']), r.pick(['1', '0', '']), r.pick(['TA260705A018', '', 'XX']), dmy(r), dmy(r), r.pick(['1', '']), r.pick(['05:26', ''])]
        raw = parts.slice(0, r.bool(0.8) ? 7 : r.int(1, 7)).join(';')
      }
      if (r.bool(0.2)) raw += r.pick(['\n', '\r\n', ' '])
      const be = parseInboundQR(raw)
      const fe = validateInboundTem(raw, order(null))
      expect(fe.ok, `${JSON.stringify(raw)} → FE "${fe.msg}" · BE ${be.is_valid ? 'NHẬN' : `LOẠI (${be.error})`}`).toBe(be.is_valid)
    }
  })

  it('màn quét gọi validateInboundTem — không còn bộ kiểm ngày tự viết, không so trùng bằng chuỗi thô', () => {
    const src = readFileSync(join(__dirname, '..', '..', '..', 'frontend', 'src', 'components', 'wms', 'InboundScanSheet.tsx'), 'utf8')
    expect(src).toMatch(/from '@\/utils\/inboundScan'/)
    expect(src).toMatch(/validateInboundTem/)
    expect(src).not.toMatch(/datePart\.length === 6/)
    expect(src).not.toMatch(/pallet_code === raw\b/)
  })
})
