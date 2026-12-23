// KPI nhân viên — mỗi dòng của bảng tình huống user duyệt (https://claude.ai/artifact/HyAXbymurjXE4GezHxLoDc) là một phép kiểm.
// Bộ luật lấy NGUYÊN VĂN từ migration 20261219a (luật 2026 = file Excel, luật 2027 = tài liệu user chốt 18/12): đổi số ở migration
// mà quên test là đỏ ở đây.
import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import {
  zKpiParams, type KpiParams, suggestLevel, monthScore, periodScore, gradeOf, teamMet, bonusPointsOf, rankRows,
  nextQuizState, pickQuestions, rulesetFor, repeatWindowStart, quizScoreOf, type MonthEvent, type QuizStats,
} from '../../src/utils/staffKpi'

const sql = readFileSync(join(__dirname, '../../migrations/20261219a_staff_kpi_rules_module.sql'), 'utf8')
function rulesetFromMigration(id: string): KpiParams {
  const m = new RegExp(`'${id}',[^$]*\\$j\\$([\\s\\S]*?)\\$j\\$`).exec(sql)
  if (!m) throw new Error(`không thấy ${id} trong migration`)
  return zKpiParams.parse(JSON.parse(m[1]))
}
const P26 = rulesetFromMigration('kpi-rs-2026')
const P27 = rulesetFromMigration('kpi-rs-2027')

// Lái xe nâng: KPI nhóm 10 · Phối hợp 20 · Quy trình 30 · An toàn 30 · 5S 10 (trọng số file 2026: 0,2 / 0,3 / 0,3 / 0,1)
const FORKLIFT = [
  { id: 'g-ph', name: 'Phối hợp/ điều phối', weight: 0.2 },
  { id: 'g-qt', name: 'Quy trình/ chuyên môn', weight: 0.3 },
  { id: 'g-at', name: 'An toàn', weight: 0.3 },
  { id: 'g-5s', name: '5S', weight: 0.1 },
]
const v = (group: string, level: string, status: MonthEvent['status'] = 'approved'): MonthEvent =>
  ({ kind: 'violation', group_id: group, group_name: null, level_code: level, status })
const khen = (status: MonthEvent['status'] = 'approved'): MonthEvent => ({ kind: 'commend', group_id: null, group_name: null, level_code: null, status })
const fl = (events: MonthEvent[], opts: { met?: boolean | null; bonus?: number; p?: KpiParams } = {}) =>
  monthScore({ params: opts.p ?? P27, groups: FORKLIFT, teamMember: true, teamMet: opts.met === undefined ? true : opts.met, events, bonusPoints: opts.bonus ?? 0 })

describe('F — điểm tháng (luật 2027, Lái xe nâng)', () => {
  it('F1 không lỗi, nhóm Đạt, thưởng 0 → 100', () => expect(fl([]).total).toBe(100))
  it('F2 không lỗi, nhóm Đạt, thưởng 3 → 103', () => expect(fl([], { bonus: 3 }).total).toBe(103))
  it('F3 một nhắc nhở An toàn → 97, thưởng không cộng', () => {
    const r = fl([v('g-at', 'NN')], { bonus: 3 })
    expect(r.total).toBe(97)
    expect(r.bonus.reason).toBe('violation')
  })
  it('F4 một hạ B An toàn → 85', () => expect(fl([v('g-at', 'HB')]).total).toBe(85))
  it('F5 ba hạ B Quy trình → nhóm −15 (được âm), tổng 55', () => {
    const r = fl([v('g-qt', 'HB'), v('g-qt', 'HB'), v('g-qt', 'HB')])
    expect(r.groups.find(g => g.id === 'g-qt')?.score).toBe(-15)
    expect(r.total).toBe(55)
  })
  it('F6 không lỗi, nhóm không đạt, thưởng 3 → 90', () => {
    const r = fl([], { met: false, bonus: 3 })
    expect(r.total).toBe(90)
    expect(r.bonus.reason).toBe('team')
  })
  it('F7 không lỗi, nhóm Đạt, có khen → 110', () => expect(fl([khen()]).total).toBe(110))
  it('E15 khen + thưởng 3 cùng tháng → 113 (luật 2027 cho cộng cả hai)', () => expect(fl([khen()], { bonus: 3 }).total).toBe(113))
  it('E15 luật 2026: tháng có khen thì không cộng bonus 0,5', () => {
    const r = fl([khen()], { bonus: 0.5, p: P26 })
    expect(r.total).toBe(110)
    expect(r.bonus.reason).toBe('commend')
  })
  it('D16 khen lần hai trong tháng: luật 2027 chỉ cộng một lần', () => expect(fl([khen(), khen()]).total).toBe(110))
  it('D9/D10 lỗi chờ duyệt chưa trừ điểm; bị từ chối không trừ', () => {
    expect(fl([v('g-at', 'HB', 'pending')]).total).toBe(100)
    expect(fl([v('g-at', 'HB', 'pending')]).pendingEvents).toBe(1)
    expect(fl([v('g-at', 'HB', 'rejected')]).total).toBe(100)
  })
  it('E6 chưa nhập kết quả nhóm: tạm tính coi như Đạt, có cờ chờ', () => {
    const r = fl([], { met: null })
    expect(r.total).toBe(100)
    expect(r.team.pending).toBe(true)
  })
  it('A8 lỗi ghi theo nhóm của bộ cũ: khớp theo tên nhóm', () => {
    const r = monthScore({ params: P27, groups: FORKLIFT, teamMember: true, teamMet: true, bonusPoints: 0,
      events: [{ kind: 'violation', group_id: 'g-khac', group_name: 'an toàn', level_code: 'NN', status: 'approved' }] })
    expect(r.groups.find(g => g.id === 'g-at')?.deducted).toBe(3)
  })
})

describe('E7 / E8 — phần Tuân thủ 90 hay 100', () => {
  const NVL = [
    { id: 'ph', name: 'Phối hợp', weight: 0.2 }, { id: 'qt', name: 'Quy trình', weight: 0.3 },
    { id: 'at', name: 'An toàn', weight: 0.3 }, { id: '5s', name: '5S', weight: 0.2 },
  ]
  it('E7 Thủ kho NVL thuộc nhóm: 18 · 27 · 27 · 18', () => {
    const r = monthScore({ params: P27, groups: NVL, teamMember: true, teamMet: true, events: [], bonusPoints: 0 })
    expect(r.groups.map(g => g.points)).toEqual([18, 27, 27, 18])
    expect(r.total).toBe(100)
  })
  it('E8 không thuộc nhóm nào: Tuân thủ đủ 100, không có KPI nhóm', () => {
    const r = monthScore({ params: P27, groups: NVL, teamMember: false, teamMet: null, events: [], bonusPoints: 0 })
    expect(r.groups.map(g => g.points)).toEqual([20, 30, 30, 20])
    expect(r.team.points).toBe(0)
    expect(r.total).toBe(100)
  })
  it('Luật 2026: bonus 0,5 chỉ khi tháng sạch = đúng 100 (Thủ kho NVL không nhóm cũng được)', () => {
    expect(monthScore({ params: P26, groups: NVL, teamMember: false, teamMet: null, events: [], bonusPoints: 0.5 }).total).toBe(100.5)
  })
})

describe('E2 / E3 — KPI nhóm Đạt khi mọi chỉ tiêu thoả mốc', () => {
  const ms = [{ id: 'lech', op: 'le' as const, threshold: 20 }, { id: 'sot', op: 'le' as const, threshold: 20 }]
  it('E2 120 thùng ≤ 150 → Đạt', () => expect(teamMet([{ id: 'mm', op: 'le', threshold: 150 }], { mm: 120 })).toBe(true))
  it('E3 cả hai đạt mới Đạt', () => {
    expect(teamMet(ms, { lech: 10, sot: 20 })).toBe(true)
    expect(teamMet(ms, { lech: 10, sot: 21 })).toBe(false)
  })
  it('thiếu một số = chưa kết luận', () => expect(teamMet(ms, { lech: 10 })).toBeNull())
})

describe('D2–D5 — mức gợi ý theo vô ý / cố ý / tái phạm', () => {
  it('D2 vô ý lần đầu = mức khai sẵn', () => expect(suggestLevel(P27, 'NN', false, 0).code).toBe('NN'))
  it('D3 cố ý lên một bậc', () => expect(suggestLevel(P27, 'NN', true, 0).code).toBe('PB'))
  it('D4 lần 2 trong 90 ngày lên một bậc, lần 3 lên hai bậc', () => {
    expect(suggestLevel(P27, 'NN', false, 1)).toMatchObject({ code: 'PB', repeatIndex: 2 })
    expect(suggestLevel(P27, 'NN', false, 2)).toMatchObject({ code: 'HB', repeatIndex: 3 })
  })
  it('D5 cố ý + tái phạm cộng dồn, tối đa hạ C', () => {
    expect(suggestLevel(P27, 'PB', true, 1).code).toBe('HC')
    expect(suggestLevel(P27, 'HB', true, 5).code).toBe('HC')
  })
  it('luật 2026 không nâng mức', () => expect(suggestLevel(P26, 'NN', true, 3).code).toBe('NN'))
  it('cửa sổ tái phạm 90 ngày tính lùi từ ngày sự việc', () => {
    expect(repeatWindowStart(P27, '2027-03-31')).toBe('2026-12-31')
    expect(repeatWindowStart(P26, '2027-03-31')).toBeNull()
  })
})

describe('F11–F16 — điểm kỳ và xếp loại', () => {
  const eleven100 = Array(11).fill(100)
  it('F13 năm: 11 tháng 100 + một tháng 85 (một hạ B) → 90,75 → loại 3', () => {
    const r = periodScore(P27, [...eleven100, 85], { HB: 1 }, 0)
    expect(r).toMatchObject({ avg: 98.75, deduction: 8, score: 90.75, grade: 3 })
  })
  it('F14 năm: hai hạ B ở hai tháng → 81,5 → loại 2', () => {
    const r = periodScore(P27, [...Array(10).fill(100), 85, 85], { HB: 2 }, 0)
    expect(r).toMatchObject({ score: 81.5, grade: 2 })
  })
  it('F15 quý: hai tháng 100 + một tháng 85 → 87 → loại 2', () => {
    expect(periodScore(P27, [100, 100, 85], { HB: 1 }, 0)).toMatchObject({ score: 87, grade: 2 })
  })
  it('F12 chỉ có hạ C vẫn trừ 16 (luật 2027)', () => expect(periodScore(P27, [100, 100, 100], { HC: 1 }, 0)?.deduction).toBe(16))
  it('F11 khen bù một lần, không quá khoản trừ', () => {
    expect(periodScore(P27, [100, 100, 100], { HB: 2 }, 3)).toMatchObject({ deduction: 16, offset: 8 })
    expect(periodScore(P27, [110, 100, 100], {}, 1)).toMatchObject({ deduction: 0, offset: 0 })
  })
  it('Luật 2026 tái tạo đúng công thức file: B → 8, B+C → 16, có khen bù 8, chỉ C → 0', () => {
    const d = (lc: Record<string, number>, k: number) => periodScore(P26, [100], lc, k)
    expect(d({ HB: 1 }, 0)?.deduction).toBe(8)
    expect(d({ HB: 3 }, 0)?.deduction).toBe(8)
    expect(d({ HB: 1, HC: 1 }, 0)?.deduction).toBe(16)
    expect(d({ HB: 1 }, 1)?.score).toBe(100)
    expect(d({ HB: 1, HC: 1 }, 1)?.score).toBe(92)
    expect(d({ HC: 1 }, 0)?.deduction).toBe(0)
  })
  it('F16 mốc xếp loại', () => {
    expect([105.01, 105, 100.01, 100, 90, 89.99, 80, 79.99].map(s => gradeOf(P27, s))).toEqual([5, 4, 4, 3, 3, 2, 2, 1])
  })
  it('tháng loại trừ không vào trung bình; không tháng nào thì không có điểm kỳ', () => {
    expect(periodScore(P27, [100, 90], {}, 0)?.avg).toBe(95)
    expect(periodScore(P27, [], {}, 0)).toBeNull()
  })
})

describe('E10–E11 — thưởng năng lực', () => {
  it('mỗi tiêu chí có ví dụ được 1 điểm, tối đa 5; không ví dụ không tính', () => {
    expect(bonusPointsOf(P27, [{ code: 'FAST', example: 'Ngày 3/1 xếp xong xe trước giờ' }, { code: 'COACH', example: '' }])).toBe(1)
    const all = P27.bonus.criteria.map(c => ({ code: c.code, example: 'x' }))
    expect(bonusPointsOf(P27, [...all, ...all])).toBe(5)
    expect(bonusPointsOf(P27, [{ code: 'LA', example: 'x' }])).toBe(0)
  })
  it('luật 2026: có chấm là 0,5', () => expect(bonusPointsOf(P26, [{ code: 'FLAT', example: 'năng lực tốt' }])).toBe(0.5))
})

describe('F18 — xếp hạng trong vị trí', () => {
  it('bằng điểm: thưởng cao hơn trước, rồi ít lỗi hơn; bằng cả ba cùng hạng', () => {
    const r = rankRows([
      { key: 'a', total: 100, bonus: 0, violations: 0 }, { key: 'b', total: 103, bonus: 3, violations: 0 },
      { key: 'c', total: 100, bonus: 0, violations: 1 }, { key: 'd', total: 100, bonus: 0, violations: 0 },
    ])
    expect([r.get('b'), r.get('a'), r.get('d'), r.get('c')]).toEqual([1, 2, 2, 4])
  })
})

describe('Bộ luật theo tháng hiệu lực', () => {
  const sets = [{ effective_from: '2026-01', id: '26' }, { effective_from: '2027-01', id: '27' }]
  it('tháng 12/2026 dùng luật 2026, tháng 1/2027 dùng luật 2027', () => {
    expect(rulesetFor(sets, '2026-12')?.id).toBe('26')
    expect(rulesetFor(sets, '2027-01')?.id).toBe('27')
    expect(rulesetFor(sets, '2025-12')).toBeNull()
  })
  it('cấu hình sai bị chặn: mã mức trùng, khoản trừ trỏ mã không có', () => {
    expect(zKpiParams.safeParse({ ...P27, levels: [...P27.levels, P27.levels[0]] }).success).toBe(false)
    expect(zKpiParams.safeParse({ ...P27, period: { ...P27.period, per_occurrence: { XX: 8 } } }).success).toBe(false)
  })
})

describe('C3–C7 — ôn đầu ca', () => {
  const today = '2027-01-10'
  it('C3 sai → hỏi lại sau 2 ngày', () => expect(nextQuizState(P27, null, 'q', false, today)).toMatchObject({ streak: 0, next_due: '2027-01-12' }))
  it('C4 đúng liên tiếp giãn 7 rồi 30 ngày', () => {
    const s1 = nextQuizState(P27, null, 'q', true, today)
    expect(s1.next_due).toBe('2027-01-17')
    expect(nextQuizState(P27, s1, 'q', true, '2027-01-17').next_due).toBe('2027-02-16')
  })
  it('C6 câu ưu tiên hết ưu tiên khi đúng 2 lần liên tiếp', () => {
    const s0 = { question_id: 'q', streak: 0, next_due: today, priority: true }
    const s1 = nextQuizState(P27, s0, 'q', true, today)
    expect(s1).toMatchObject({ priority: true, next_due: '2027-01-11' })
    expect(nextQuizState(P27, s1, 'q', true, '2027-01-11').priority).toBe(false)
  })
  it('C6/C7 thứ tự: ưu tiên → chưa hỏi (quy định mới trước) → tới hạn; chưa tới hạn không hỏi', () => {
    const states = new Map([
      ['due', { question_id: 'due', streak: 1, next_due: '2027-01-01', priority: false }],
      ['later', { question_id: 'later', streak: 1, next_due: '2027-02-01', priority: false }],
      ['pri', { question_id: 'pri', streak: 0, next_due: '2027-01-09', priority: true }],
    ])
    const cands = ['due', 'later', 'pri', 'newOld', 'newNew'].map(id => ({ id, ruleUpdatedAt: id === 'newNew' ? '2027-01-09' : '2026-06-01' }))
    expect(pickQuestions(cands, states, today, 3)).toEqual(['pri', 'newNew', 'newOld'])
    expect(pickQuestions(cands, states, today, 9)).toEqual(['pri', 'newNew', 'newOld', 'due'])
  })
})

// 22/12 (đóng vai vận hành): làm tròn từng nhóm rồi cộng ⇒ kho không có KPI nhóm, trọng số 0,2/0,3/0,3/0,1 không lỗi ra 99,9999.
describe('monthScore không cộng dồn sai số làm tròn', () => {
  it('không lỗi, không ở nhóm KPI ⇒ đúng 100', () => {
    expect(monthScore({ params: P26, groups: FORKLIFT, teamMember: false, teamMet: null, events: [], bonusPoints: 0 }).total).toBe(100)
    expect(monthScore({ params: P27, groups: FORKLIFT, teamMember: false, teamMet: null, events: [], bonusPoints: 0 }).total).toBe(100)
  })
  it('tổng tính từ số đủ, mỗi nhóm vẫn hiện số làm tròn 4 chữ số', () => {
    const r = monthScore({ params: P26, groups: FORKLIFT, teamMember: false, teamMet: null, events: [], bonusPoints: 0 })
    expect(r.groups.map(g => g.points)).toEqual([22.2222, 33.3333, 33.3333, 11.1111])
  })
})

describe('Q — kết quả ôn quy định trong điểm tháng', () => {
  const p = (score: Partial<KpiParams['quiz']['score']>): KpiParams => ({ ...P27, quiz: { ...P27.quiz, score: { ...P27.quiz.score, ...score } } })
  const good = { work_days: 20, done_days: 16, tested: 10, mastered: 7 }
  const run = (params: KpiParams, quiz: QuizStats | null) => monthScore({ params, groups: FORKLIFT, teamMember: true, teamMet: true, events: [], bonusPoints: 0, quiz })
  it('Q1 bộ luật cũ chưa có phần đánh giá: mặc định chỉ ghi nhận, điểm không đổi', () => {
    const r = run(P27, good)
    expect(r.total).toBe(100)
    expect(r.quiz).toMatchObject({ diligence: 80, mastery: 70, points: 0, reason: 'record' })
  })
  it('Q2 bật tính điểm, đạt đúng cả hai mốc → cộng điểm', () => expect(run(p({ count: true, points: 2 }), good).total).toBe(102))
  it('Q3 hụt một trong hai mốc → không cộng, cũng không trừ', () => {
    for (const s of [{ ...good, done_days: 15 }, { ...good, mastered: 6 }]) {
      const r = run(p({ count: true }), s)
      expect(r.total).toBe(100)
      expect(r.quiz?.reason).toBe('below')
    }
  })
  it('Q4 chưa có chấm công hoặc hỏi chưa đủ ý → chưa kết luận, không ghi 0%', () => {
    expect(quizScoreOf(p({ count: true }), { ...good, work_days: 0, done_days: 0 })).toMatchObject({ diligence: null, reason: 'no_data', points: 0 })
    expect(quizScoreOf(p({ count: true }), { ...good, tested: 4, mastered: 4 })).toMatchObject({ mastery: null, reason: 'no_data', points: 0 })
  })
  it('Q5 đạt đúng mốc không bị lệch số lẻ', () => {
    for (let m = 1; m <= 100; m++) expect(quizScoreOf(p({ count: true, min_diligence: m, min_mastery: 0 }), { work_days: 100, done_days: m, tested: 5, mastered: 5 }).reason).toBe('ok')
  })
  it('Q6 không có số liệu ôn → bảng điểm như cũ', () => expect(run(p({ count: true }), null)).not.toHaveProperty('quiz'))
})
