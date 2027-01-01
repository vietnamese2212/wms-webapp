// Bộ sinh câu hỏi từ quy định (23/12/2026) — bảng tình huống: docs/modules/hr_rules.md mục "Ý của quy định và bộ sinh câu".
import { describe, it, expect } from 'vitest'
import { boardOf, chooseVariant, clipOf, factHash, nearNumbers, parseFact, pushRecent, serve, variantsOf, whyOf, type Fact, type FactKind } from '../../src/utils/ruleQuiz'
import { nextQuizState, pickQuestions, zKpiParams, type QuizState } from '../../src/utils/staffKpi'

const seeded = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
const fact = (kind: FactKind, question: string, data: unknown, extra: Partial<Fact> = {}): Fact => ({ id: 'f', kind, question, options: [], correct_index: 0, data, ...extra })
const FACTS: Fact[] = [
  fact('number', 'PO-STO đi riêng: date', { value: 75, unit: '%', op: 'min' }),
  fact('number', 'Pallet lên máy quấn màng: chiều cao', { value: 10, unit: 'pallet', op: 'max' }),
  fact('number', 'Lệch cân phải lập biên bản từ', { value: 50, unit: 'kg' }),
  fact('cases', 'Đi làm', { rows: [{ when: 'Ngày chẵn', then: 'Được đi làm', examples: ['hôm nay ngày 12'] }, { when: 'Ngày lẻ', then: 'Không được đi làm', examples: ['hôm nay ngày 15'] }] }),
  fact('cases', 'Date xuất hàng', { rows: [{ when: 'NPP không note', then: 'Trên 60%' }, { when: 'NPP lấy cho siêu thị', then: 'Trên 75%' }, { when: 'PO-STO đi riêng', then: 'Trên 75%' }], wrong: ['Mới nhất', 'Bất kỳ'] }),
  fact('steps', 'Rút sạc xe nâng', { steps: ['Bấm Stop', 'Tháo hết chốt', 'Rút thẳng'], wrong: ['Lắc đầu sạc cho lỏng'] }),
  fact('dos', 'Khi làm rơi hàng', { dos: ['Chụp ảnh báo nhóm'], donts: ['Tự lấy hàng của bao gói', 'Để lẫn hàng móp với hàng tốt'] }),
  fact('who', 'Phát hiện pallet hỏng', { who: 'Người phụ trách pallet', others: ['Bảo vệ', 'Lái xe tải'] }),
  fact('manual', 'Câu tự viết', {}, { options: ['A', 'B', 'C', 'D', 'E', 'F', 'G'], correct_index: 2 }),
]

describe('vì sao đúng / sai', () => {
  const why = (kind: string, key: RegExp) => { const f = FACTS.find(x => x.kind === kind)!, v = variantsOf(f).find(x => key.test(x.key))!; const o = [v.correct, ...v.wrongs]; return Object.fromEntries(whyOf(f, { variant: v.key, options: o, correct_index: 0 }).map((w, i) => [o[i], w])) }
  it('các bước: nói rõ là bước mấy, đáp án bịa thì nói không nằm trong các bước', () => {
    expect(why('steps', /^s-first/)).toEqual({ 'Bấm Stop': 'Đây là bước 1/3.', 'Tháo hết chốt': 'Đây là bước 2/3.', 'Rút thẳng': 'Đây là bước 3/3.', 'Lắc đầu sạc cho lỏng': 'Không nằm trong các bước đúng.' })
    expect(Object.values(why('steps', /^s-order/)).every(x => x === '')).toBe(true)
  })
  it('theo trường hợp: đáp án sai chỉ ra nó dành cho trường hợp nào', () => {
    expect(why('cases', /^c-/)).toEqual({ 'Được đi làm': '', 'Không được đi làm': 'Cách này dành cho: Ngày lẻ.' })
    expect(why('cases', /^r-/)).toEqual({ 'Ngày chẵn': 'Trường hợp này thì: Được đi làm.', 'Ngày lẻ': 'Trường hợp này thì: Không được đi làm.' })
  })
  it('được / không được làm: câu Đúng / Sai không có gì để nói thêm', () => {
    expect(why('dos', /^x-/)).toEqual({ 'Tự lấy hàng của bao gói': 'Việc này không được làm.', 'Chụp ảnh báo nhóm': 'Việc này đúng quy định.' })
    expect(Object.values(why('dos', /^xb-/)).every(x => x === '')).toBe(true)
  })
  it('mọi kiểu ý, mọi cách hỏi: số lời giải thích bằng số đáp án', () => {
    for (const f of FACTS) for (const v of variantsOf(f)) { const q = serve(v, 4, seeded(5)); expect(whyOf(f, { ...q, variant: v.key })).toHaveLength(q.options.length) }
  })
})

describe('khung quy trình của cả quy định', () => {
  const all = [FACTS[0], FACTS[7], FACTS[6], FACTS[3], { ...FACTS[5], id: 'st' }]
  it('các bước trước, rồi được / không được, trường hợp, cuối là các điều cần nhớ; không mang mã clip', () => {
    const b = boardOf(all, 'nguyên văn')
    expect(b.map(x => x.kind)).toEqual(['steps', 'dos', 'cases', 'facts'])
    expect(b[3].lines).toEqual([{ text: 'PO-STO đi riêng: date → Tối thiểu 75%', then: 'Tối thiểu 75%', ok: true }, { text: 'Phát hiện pallet hỏng → Người phụ trách pallet', then: 'Người phụ trách pallet', ok: true }])
    expect(boardOf([fact('steps', 'q', { steps: ['a', 'b', 'c'], pics: { a: 'sac_stop' } })], '')[0].lines[0]).toEqual({ text: 'a', ok: true })
  })
  it('đủ mọi dòng kể cả khi màn đáp án phải cắt bớt', () => {
    const xs = Array.from({ length: 11 }, (_, i) => `việc ${i}`)
    expect(boardOf([fact('dos', 'q', { dos: xs, donts: ['cấm'] })], '')[0].lines).toHaveLength(12)
  })
  it('việc trùng nguyên chữ với một bước chỉ hiện một lần, vẫn đánh dấu câu vừa hỏi', () => {
    const steps = fact('steps', 'Làm rơi', { steps: ['Chụp ảnh', 'Thu dọn'], wrong: ['Bỏ đi'] }, { id: 's' }), dos = fact('dos', 'Khi rơi', { dos: ['Chụp ảnh', 'Báo nhóm'], donts: ['Tự lấy'] }, { id: 'd' })
    const v = variantsOf(dos).find(x => x.key.startsWith('d-') && x.correct === 'Chụp ảnh')!
    const b = boardOf([dos, steps], '', { id: 'd', variant: v.key })
    expect(b.map(s => s.lines.map(l => l.text))).toEqual([['Chụp ảnh', 'Thu dọn'], ['Báo nhóm', 'Tự lấy']])
    expect(b.flatMap(s => s.lines).filter(l => l.hit).map(l => l.text)).toEqual(['Chụp ảnh'])
  })
  it('đánh dấu đúng dòng vừa hỏi, chỉ của ý đó', () => {
    const v = variantsOf(FACTS[5]).find(x => x.key.startsWith('s-first'))!
    expect(boardOf(all, '', { id: 'st', variant: v.key }).flatMap(s => s.lines).filter(l => l.hit).map(l => l.text)).toEqual(['Bấm Stop'])
    expect(boardOf([{ ...FACTS[0], id: 'n' }], '', { id: 'n', variant: 'x' })[0].lines[0].hit).toBe(true)
  })
  it('quy định mới chưa khai ý: lấy nguyên văn từng dòng; ý hỏng không làm hỏng khung', () => {
    expect(boardOf([], ' 1. Bấm Stop\n\n2. Rút sạc ')).toEqual([{ kind: 'text', title: '', lines: [{ text: '1. Bấm Stop', ok: true }, { text: '2. Rút sạc', ok: true }] }])
    expect(boardOf([fact('steps', 'q', null)], 'chữ')[0].kind).toBe('text')
    expect(boardOf([], ' ')).toEqual([])
  })
})

describe('bộ sinh câu', () => {
  it('mọi cách hỏi của mọi kiểu: đúng một đáp án đúng, không trùng đáp án, đủ số lựa chọn khi kho đủ', () => {
    for (const f of FACTS) {
      const vs = variantsOf(f)
      expect(vs.length, f.question).toBeGreaterThan(0)
      expect(new Set(vs.map(v => v.key)).size).toBe(vs.length)
      for (const v of vs) for (let s = 1; s <= 30; s++) {
        const q = serve(v, 4, seeded(s))
        expect(q.options[q.correct_index]).toBe(v.correct)
        expect(new Set(q.options).size).toBe(q.options.length)
        expect(q.options.length).toBe(Math.min(4, v.wrongs.length + 1))
      }
    }
  })
  it('đáp án sai đổi giữa các lần (A-B-C-D rồi A-D-E-F) và vị trí đáp án đúng đi khắp các ô', () => {
    const [v] = variantsOf(FACTS[8])
    const sets = new Set<string>(), pos = new Set<number>()
    for (let s = 1; s <= 60; s++) { const q = serve(v, 4, seeded(s)); sets.add([...q.options].sort().join('')); pos.add(q.correct_index); expect(q.options).toContain('C') }
    expect(sets.size).toBeGreaterThan(8)
    expect(pos.size).toBe(4)
  })
  it('"từ 3 gù trở lên": hỏi đúng mốc, không có câu đạt / không đạt; "dưới 10", "trên 75%": đúng bằng là không đạt', () => {
    const at = (op: string, value: number, unit: string) => fact('number', 'X', { value, unit, op })
    const from = variantsOf(at('from', 3, 'gù'))
    expect(from.map(v => v.key)).toEqual(['n-ask', 'n-pick'])
    expect(from[0].question).toBe('X: từ bao nhiêu trở lên?')
    expect(from[1].correct).toBe('X: từ 3 gù trở lên')
    expect(clipOf(at('from', 3, 'gù')).lines[0].text).toBe('Từ 3 gù trở lên')
    for (const [op, v, ok] of [['lt', 10, (n: number) => n < 10], ['gt', 75, (n: number) => n > 75]] as const) {
      const vs = variantsOf(at(op, v, ''))
      expect(vs[0].question).toBe(op === 'lt' ? 'X: dưới bao nhiêu?' : 'X: trên bao nhiêu?')
      const yn = vs.filter(x => /^n-(ok|bad)-/.test(x.key))
      expect(yn.length).toBeGreaterThanOrEqual(4)
      for (const x of yn) expect(x.correct).toBe(ok(Number(x.key.split('-').pop())) ? 'Đạt' : 'Không đạt')
    }
  })
  it('đổi con số trong ý ⇒ câu và đáp án đổi theo, không sót số cũ ở đáp án đúng', () => {
    const v = variantsOf(fact('number', 'PO-STO đi riêng: date', { value: 70, unit: '%', op: 'min' })).find(x => x.key === 'n-ask')
    expect(v?.correct).toBe('70%')
    expect(v?.wrongs).not.toContain('70%')
  })
  it('câu đạt / không đạt đúng chiều, không hỏi đúng ngay con số giới hạn, phần trăm không quá 100', () => {
    for (const [f, okWhen] of [[FACTS[0], (n: number) => n > 75], [FACTS[1], (n: number) => n < 10]] as const) {
      const vs = variantsOf(f).filter(v => /^n-(ok|bad)-/.test(v.key))
      expect(vs.length).toBeGreaterThanOrEqual(4)
      for (const v of vs) { const n = Number(v.key.split('-').pop()); expect(n).not.toBe((f.data as { value: number }).value); expect(v.correct).toBe(okWhen(n) ? 'Đạt' : 'Không đạt') }
    }
    expect(nearNumbers(95, '%').every(n => n <= 100 && n > 0 && n !== 95)).toBe(true)
    for (const v of [1, 2, 0.5, 45, 141, 1000]) expect(nearNumbers(v, '').length).toBeGreaterThanOrEqual(3)
  })
  it('hai trường hợp cùng cách làm: không đưa trường hợp kia làm đáp án sai', () => {
    const vs = variantsOf(FACTS[4]).filter(v => v.key.startsWith('r-') && v.correct === 'PO-STO đi riêng')
    expect(vs).toHaveLength(1)
    expect(vs[0].wrongs).toEqual(['NPP không note'])
  })
  it('các bước: không đưa chính bước đang nói tới làm đáp án; câu thứ tự có đúng một thứ tự đúng', () => {
    const vs = variantsOf(FACTS[5])
    const after = vs.find(v => v.question.includes('"Bấm Stop"'))
    expect(after?.correct).toBe('Tháo hết chốt')
    expect(after?.wrongs).not.toContain('Bấm Stop')
    const ord = vs.find(v => v.key === 's-order')
    expect(ord?.correct).toBe('Bấm Stop → Tháo hết chốt → Rút thẳng')
    expect(ord?.wrongs).not.toContain(ord?.correct)
  })
  it('tắt một cách hỏi và sửa lời', () => {
    const f = fact('who', 'Pallet hỏng', { who: 'Phụ trách pallet', others: ['Bảo vệ'], off: ['w-ok'], text: { 'w-ask': 'Thấy pallet hỏng thì báo ai?' } })
    expect(variantsOf(f).map(v => v.key)).not.toContain('w-ok')
    expect(variantsOf(f, true).map(v => v.key)).toContain('w-ok')
    expect(variantsOf(f)[0].question).toBe('Thấy pallet hỏng thì báo ai?')
  })
  it('xoay cách hỏi: không lặp lại trước khi hỏi hết, hỏi hết thì lấy cách lâu nhất', () => {
    const vs = variantsOf(FACTS[5]); let recent: string[] = []; const rng = seeded(7)
    const seen = vs.map(() => { const v = chooseVariant(vs, recent, rng); recent = pushRecent(recent, v!.key); return v!.key })
    expect(new Set(seen).size).toBe(vs.length)
    expect(chooseVariant(vs, recent, rng)?.key).toBe(seen[0])
  })
  it('từ chối ý khai thiếu / mâu thuẫn', () => {
    const bad: [FactKind, unknown][] = [
      ['number', { value: 5, wrong: [5] }], ['number', {}], ['cases', { rows: [{ when: 'x', then: 'y' }] }], ['cases', { rows: [{ when: 'x', then: 'y' }, { when: 'X ', then: 'z' }] }],
      ['cases', { rows: [{ when: 'a', then: 'y' }, { when: 'b', then: 'z' }], wrong: ['Y'] }], ['steps', { steps: ['a', 'b'] }], ['steps', { steps: ['a', 'A', 'b'] }],
      ['dos', { dos: [], donts: ['x'] }], ['dos', { dos: ['x'], donts: ['X'] }], ['who', { who: 'x', others: ['X'] }], ['who', { who: 'x', others: [] }],
    ]
    for (const [kind, data] of bad) expect(parseFact({ kind, question: 'q', data }).ok, JSON.stringify(data)).toBe(false)
    expect(parseFact({ kind: 'manual', question: 'q', options: ['a', 'A'] }).ok).toBe(false)
    for (const f of FACTS) expect(parseFact({ kind: f.kind as FactKind, question: f.question, options: f.options as string[], correct_index: f.correct_index, data: f.data }).ok).toBe(true)
  })
  it('dấu vân tay đổi theo nội dung, không đổi theo thứ tự khoá jsonb', () => {
    expect(factHash(fact('number', 'q', { value: 1, unit: 'kg' }))).toBe(factHash(fact('number', 'q', { unit: 'kg', value: 1 })))
    expect(factHash(fact('number', 'q', { value: 1, unit: 'kg' }))).not.toBe(factHash(fact('number', 'q', { value: 2, unit: 'kg' })))
  })
  it('clip chữ: dòng vừa hỏi đứng đầu, việc cấm mang dấu sai', () => {
    const f = FACTS[4], key = variantsOf(f).find(v => v.question.includes('PO-STO đi riêng thì'))!.key
    expect(clipOf(f, key).lines[0].text).toBe('PO-STO đi riêng → Trên 75%')
    expect(clipOf(FACTS[6]).lines.filter(l => !l.ok)).toHaveLength(2)
    expect(clipOf(FACTS[0]).lines[0].text).toBe('Tối thiểu 75%')
  })
})

describe('ảnh minh hoạ của từng dòng', () => {
  const steps = { steps: ['Bấm Stop', 'Tháo hết chốt', 'Rút thẳng'], wrong: ['Lắc đầu sạc'], pics: { 'Bấm Stop': 'sac_stop', 'Rút thẳng': 'sac_rut' } }
  it('mọi kiểu ý đều giữ được ảnh khi lưu, mã ảnh lạ thì chặn', () => {
    for (const f of FACTS) {
      const r = parseFact({ kind: f.kind as FactKind, question: f.question, options: f.options as string[], correct_index: f.correct_index, data: { ...(f.data as object), pics: { '*': 'pallet_tot' } } })
      expect(r.ok && r.data.pics, f.kind).toEqual({ '*': 'pallet_tot' })
      expect(parseFact({ kind: f.kind as FactKind, question: f.question, options: f.options as string[], correct_index: f.correct_index, data: { ...(f.data as object), pics: { '*': '../x' } } }).ok, f.kind).toBe(false)
    }
  })
  it('đổi ảnh không làm câu đã phát bị coi là cũ', () => {
    const { pics: _p, ...bare } = steps
    expect(factHash(fact('steps', 'q', steps))).toBe(factHash(fact('steps', 'q', bare)))
    expect(factHash(fact('manual', 'q', { pics: { '*': 'ber' } }))).toBe(factHash(fact('manual', 'q', {})))
  })
  it('các bước giữ thứ tự; hỏi "xong bước X thì làm gì tiếp" thì đánh dấu bước sau X', () => {
    const f = fact('steps', 'Rút sạc', steps), key = variantsOf(f).find(v => v.correct === 'Rút thẳng')!.key
    expect(clipOf(f, key).lines).toEqual([{ text: 'Bấm Stop', ok: true, pic: 'sac_stop' }, { text: 'Tháo hết chốt', ok: true }, { text: 'Rút thẳng', ok: true, pic: 'sac_rut', hit: true }])
    expect(clipOf(f, 's-first').lines[0].hit).toBe(true)
  })
  it('được / không được: việc vừa hỏi đứng đầu, nhiều dòng vẫn còn đủ hai phía', () => {
    const many = fact('dos', 'q', { dos: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'], donts: ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'], pics: { b6: 'ber' } })
    const c = clipOf(many, variantsOf(many).find(v => v.correct === 'b6')!.key).lines
    expect(c[0]).toEqual({ text: 'b6', ok: false, pic: 'ber', hit: true })
    expect([c.length, c.filter(l => l.ok).length]).toEqual([8, 4])
  })
  it('ý một dòng lấy ảnh ở "*", trường hợp tra theo vế khi nào', () => {
    expect(clipOf(fact('number', 'q', { value: 3, unit: 'gù', pics: { '*': 'ber_gu' } })).lines[0].pic).toBe('ber_gu')
    expect(clipOf(fact('manual', 'q', { pics: { '*': 'ber' } }, { options: ['x', 'y'], correct_index: 1 })).lines).toEqual([{ text: 'y', ok: true, pic: 'ber' }])
    expect(clipOf(fact('cases', 'q', { rows: [{ when: 'toString', then: 'A' }, { when: 'Mối mọt', then: 'B' }], pics: { 'Mối mọt': 'ber_moi' } })).lines.map(l => l.pic)).toEqual([undefined, 'ber_moi'])
  })
})

describe('chọn ý cho buổi ôn', () => {
  const day = '2027-01-10'
  const st = (id: string, due: string, priority = false): [string, QuizState] => [id, { question_id: id, streak: 1, next_due: due, priority }]
  it('hết câu tới hạn thì ôn sớm câu gần hạn nhất, tắt cấu hình thì thôi', () => {
    const states = new Map([st('a', '2027-02-01'), st('b', '2027-01-15')]), c = ['a', 'b'].map(id => ({ id, ruleUpdatedAt: '' }))
    expect(pickQuestions(c, states, day, 1, { fill: true })).toEqual(['b'])
    expect(pickQuestions(c, states, day, 1)).toEqual([])
  })
  it('giữ tỷ lệ loại 2:2:1, không dồn vào một quy định', () => {
    const c = ['x', 'y', 'z'].flatMap(cat => [0, 1, 2, 3, 4, 5].map(i => ({ id: `${cat}${i}`, ruleUpdatedAt: '2027-01-01', ruleId: `${cat}r${i >> 1}`, categoryId: cat })))
    const got = pickQuestions(c, new Map(), day, 5, { weights: new Map([['x', 2], ['y', 2], ['z', 1]]), tie: id => id })
    expect(got.map(i => i[0]).sort().join('')).toBe('xxyyz')
    expect(new Set(got.map(i => c.find(q => q.id === i)!.ruleId)).size).toBe(5)
  })
  it('loại không đủ câu thì loại khác bù, vẫn đủ số câu; loại chưa gắn vẫn được hỏi', () => {
    const c = [{ id: 'x0', ruleUpdatedAt: '', categoryId: 'x' }, ...[0, 1, 2, 3].map(i => ({ id: `n${i}`, ruleUpdatedAt: '', categoryId: null }))]
    expect(pickQuestions(c, new Map(), day, 4, { weights: new Map([['x', 5]]) })).toHaveLength(4)
  })
  it('loại có số câu tối thiểu: buổi nào cũng đủ, kể cả khi đã thuộc và loại khác đang tới hạn', () => {
    const c = [...[0, 1, 2, 3].map(i => ({ id: `xn${i}`, ruleUpdatedAt: '', ruleId: `rx${i}`, categoryId: 'xn' })), ...[0, 1, 2, 3, 4, 5].map(i => ({ id: `k${i}`, ruleUpdatedAt: '', ruleId: `rk${i}`, categoryId: 'k' }))]
    const opts = { fill: true, weights: new Map([['xn', 0], ['k', 1]]), dailyMin: new Map([['xn', 2]]) }
    // Mọi câu xe nâng chưa tới hạn, mọi câu khác đã tới hạn: không có dailyMin thì xe nâng mất chỗ
    let states = new Map(c.map(q => st(q.id, q.categoryId === 'xn' ? '2027-02-01' : '2027-01-01')))
    expect(pickQuestions(c, states, day, 5, { ...opts, dailyMin: undefined }).filter(i => i.startsWith('xn'))).toEqual([])
    // Hai ngày liền trả lời đúng (lịch giữ nguyên): câu xoay vòng, không lặp mãi hai câu đầu
    const seen: string[] = []
    for (let d = 1; d <= 2; d++) {
      const got = pickQuestions(c, states, day, 5, opts), xn = got.filter(i => i.startsWith('xn'))
      expect(got).toHaveLength(5); expect(xn).toHaveLength(2); seen.push(...xn)
      states = new Map([...states].map(([id, s]) => [id, got.includes(id) ? { ...s, last_at: `2027-01-1${d}T00:00:00Z` } : s]))
    }
    expect(new Set(seen).size).toBe(4)
    // Người không có câu nào thuộc loại đó vẫn đủ buổi; số tối thiểu lớn hơn buổi thì không vượt
    expect(pickQuestions(c.filter(q => q.categoryId === 'k'), states, day, 5, opts)).toHaveLength(5)
    expect(pickQuestions(c, states, day, 1, opts)).toHaveLength(1)
  })
  it('câu ưu tiên luôn đứng trước tỷ lệ loại', () => {
    const c = [{ id: 'p', ruleUpdatedAt: '', categoryId: 'y' }, { id: 'q', ruleUpdatedAt: '', categoryId: 'x' }]
    expect(pickQuestions(c, new Map([st('p', day, true)]), day, 1, { weights: new Map([['x', 9]]) })).toEqual(['p'])
  })
  it('ôn sớm mà đúng thì giữ lịch cũ, mà sai thì hỏi lại sớm', () => {
    const p = { quiz: { wrong_retry_days: 2, spacing_days: [7, 30], priority_correct_needed: 2 } } as never
    const prev = { question_id: 'a', streak: 1, next_due: '2027-01-15', priority: false }
    expect(nextQuizState(p, prev, 'a', true, day)).toMatchObject({ streak: 1, next_due: '2027-01-15' })
    expect(nextQuizState(p, prev, 'a', false, day)).toMatchObject({ streak: 0, next_due: '2027-01-12' })
  })
  it('bộ luật lưu trước 23/12 (chưa có số đáp án, ôn sớm) vẫn đọc được', () => {
    expect(zKpiParams.shape.quiz.parse({ per_shift: 3, wrong_retry_days: 2, spacing_days: [7], priority_correct_needed: 2 })).toMatchObject({ options: 4, always_fill: true })
  })
})
