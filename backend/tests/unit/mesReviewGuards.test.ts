// Đợt rà Gemini phần Sản xuất (16/12) — phần thuần của các mục, không cần DB. Phần chạm DB: scripts/qa/82-mes-review.mjs.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { mixOwner, stagePicks, type MatePlan, type PlanView } from '../../../frontend/src/utils/batchTankPlan'

const read = (p: string) => readFileSync(join(__dirname, '../../..', p), 'utf8').replace(/\r\n/g, '\n')
const V: PlanView = {
  nodes: [['tb', 'BASE'], ['db', 'BASE'], ['td', 'DICH'], ['m', 'MIX']].map(([id, branch]) => ({ id, kind: 'tank' as const, name: id, type: null, branch: branch as 'BASE' })),
  edges: [],
}
const btp = (locked = false, mix = ['ASM1']): MatePlan => ({ id: 'B', locked, startNode: 'tb', firstTanks: ['TR1'], plan: [{ node_id: 'db', tanks: ['DE1'] }, { node_id: 'm', tanks: mix }] })
const dich = (locked = false, mix = ['ASM2']): MatePlan => ({ id: 'D', locked, startNode: 'td', firstTanks: ['TR2'], plan: [{ node_id: 'm', tanks: mix }] })

describe('Form "Bồn của mẻ" — điền sẵn bồn', () => {
  it('chưa mẻ nào đổ bồn: ô Hoà chung theo mẻ đang mở form', () => {
    expect(stagePicks(V, [btp(), dich()], 'B', {}, new Set())).toEqual({ tb: ['TR1'], db: ['DE1'], td: ['TR2'], m: ['ASM1'] })
    expect(stagePicks(V, [dich(), btp()], 'D', {}, new Set()).m).toEqual(['ASM2'])
  })
  it('mẻ BTP đã đổ bồn: mở từ mẻ dịch, ô Hoà chung vẫn theo bồn mẻ BTP đã chọn', () => {
    expect(mixOwner(V, [dich(), btp(true)])).toBe('B')
    expect(stagePicks(V, [dich(), btp(true)], 'D', {}, new Set()).m).toEqual(['ASM1'])
    expect(mixOwner(V, [dich(), btp(true, [])])).toBeNull()   // mẻ đã đổ mà chưa khai ô Hoà chung ⇒ không giữ
  })
  it('mẻ liên quan tải xong sau: ô người dùng đã chọn giữ nguyên, ô còn lại được điền', () => {
    const r = stagePicks(V, [btp(), dich()], 'B', { db: ['DE9'], m: ['ASM9'] }, new Set(['db', 'm']))
    expect(r).toEqual({ tb: ['TR1'], db: ['DE9'], td: ['TR2'], m: ['ASM9'] })
  })
  it('ô đã chọn mà mẻ kia đang giữ (Hoà chung) thì theo mẻ kia', () => {
    expect(stagePicks(V, [dich(), btp(true)], 'D', { m: ['ASM9'] }, new Set(['m'])).m).toEqual(['ASM1'])
  })
})

describe('Số đơn vị gốc không in dưới nhãn "quy đổi" (C2)', () => {
  // qty_total / qty_cartons là số theo đơn vị GỐC: in ra màn phải qua qtyLabel / qtyEntryDecimal, hoặc dùng qty_conv
  for (const f of ['frontend/src/pages/wms/Packing.tsx', 'frontend/src/pages/wms/LotTrace.tsx'])
    it(f.split('/').pop()!, () => {
      const bad = read(f).split('\n').map((l, i) => ({ l, n: i + 1 }))
        .filter(({ l }) => /(qty_total|qty_cartons)[^{}]*\)?\.toLocaleString|\bnum\([a-z.]*(qty_total|qty_cartons)\)/.test(l) && !/base|gốc|qtyEntryDecimal\(/.test(l))
      expect(bad.map(x => `${x.n}: ${x.l.trim().slice(0, 120)}`)).toEqual([])
    })
  // 17/12: ô tổng + cột số lượng của Truy xuất lô in số gốc trần (num) ⇒ phải đi qua qtyTile / totalText / rowQty (có đơn vị)
  it('LotTrace: số lượng không in trần, luôn kèm đơn vị', () => {
    const bad = read('frontend/src/pages/wms/LotTrace.tsx').split('\n').map((l, i) => `${i + 1}: ${l.trim().slice(0, 120)}`)
      .filter(l => /\bnum\([\w.?]*(qty_(shipped|returned|on_hand)|cartons_(scanned|remaining)|\breturned)\)/.test(l))
    expect(bad).toEqual([])
  })
})

describe('Mở mẻ / rút bồn: luật nằm ở DB, không ở nơi gọi', () => {
  const sql = read('backend/migrations/20261216k_mes_review_rails.sql')
  it('mes_tank_take không đọc mức chặn QA từ tham số', () => {
    const body = sql.slice(sql.indexOf('FUNCTION public.mes_tank_take('))
    expect(body.slice(0, body.indexOf('$function$\n;') > 0 ? body.indexOf('$function$\n;') : 9000)).not.toContain("p->>'qa_gate'")
    expect(body).toContain('v_gate := mes_tank_qa_gate(t.id)')
  })
  it('máy chủ không còn gửi qa_gate', () => {
    for (const f of ['packingController.ts', 'productionController.ts']) expect(read(`backend/src/controllers/wms/${f}`)).not.toMatch(/\bqa_gate:/)
  })
})
