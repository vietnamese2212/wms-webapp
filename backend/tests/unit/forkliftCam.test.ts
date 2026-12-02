// CAMERA XE NÂNG (thử nghiệm 2/12): luật suy đoán lấy / đặt pallet + gán vị trí — hàm thuần ở frontend/src/utils/forkliftCam.ts
import { describe, it, expect } from 'vitest'
import { camStep, camFlush, newCamState, camKindOf, CAM_DEFAULTS, type CamState } from '../../../frontend/src/utils/forkliftCam'

const P = '201126_510000093_81_G_31_B', Q = '201126_510000093_81_G_32_B', LOC = 'A-30-01'
/** phát một chuỗi khung: [giây, các mã thấy] — khung trống cũng phải nạp (mất dấu tính theo thời gian) */
const play = (s: CamState, frames: [number, string[]][]) => { for (const [t, codes] of frames) camStep(s, codes.map(text => ({ text, size: 58 })), Math.round(t * 1000)) }
const types = (s: CamState) => s.events.filter(e => e.type !== 'SEE' && e.type !== 'LOST').map(e => e.type + ':' + e.code + (e.loc ? '>' + e.loc : ''))
const span = (from: number, to: number, codes: string[]): [number, string[]][] => { const o: [number, string[]][] = []; for (let t = from; t <= to + 1e-9; t += 0.5) o.push([t, codes]); return o }

describe('forkliftCam — suy đoán từ camera gắn xe nâng', () => {
  it('tem pallet (đúng định dạng tem) là pallet; mã khác coi là nhãn vị trí', () => {
    expect(camKindOf(P)).toBe('pallet'); expect(camKindOf(LOC)).toBe('location')
  })
  it('clip mẫu của user: thấy pallet lúc tiến tới → mất dấu khi chở → thấy lại khi lùi ra → nhãn vị trí sau đó ⇒ lấy, đặt, ghi vị trí', () => {
    const s = newCamState()
    play(s, [...span(2, 2.5, [P]), ...span(3, 29.5, []), ...span(30, 37.5, [P]), ...span(38, 44.5, []), ...span(45, 46, [LOC]), ...span(46.5, 49, [])])
    expect(types(s)).toEqual(['PICK:' + P, 'DROP:' + P, 'PLACED:' + P + '>' + LOC])
    expect(s.placements).toEqual([{ pallet: P, loc: LOC, at: 45000, pickedAt: 2500 }])
    expect(s.carrying).toBeNull()
  })
  it('nhãn vị trí thấy TRƯỚC lúc đặt (trong khoảng chờ) cũng được gán; quá khoảng chờ thì không', () => {
    const a = newCamState()
    play(a, [...span(0, 1, [P]), ...span(1.5, 10, []), ...span(10.5, 11, [LOC]), ...span(11.5, 20, []), ...span(20.5, 22, [P])])
    expect(a.placements[0]).toMatchObject({ pallet: P, loc: LOC })
    const b = newCamState()
    play(b, [...span(0, 1, [LOC]), ...span(1.5, 3, [P]), ...span(3.5, 40, []), ...span(40.5, 42, [P]), ...span(42.5, 70, [])])
    expect(types(b)).toEqual(['PICK:' + P, 'DROP:' + P, 'NO_LOC:' + P]); expect(b.placements[0].loc).toBeNull()
  })
  it('dừng quay khi pallet vừa đặt còn đang chờ nhãn vị trí ⇒ chốt là "không thấy nhãn vị trí", lượt đặt không mất', () => {
    const s = newCamState()
    play(s, [...span(2, 2.5, [P]), ...span(3, 29.5, []), ...span(30, 37.5, [P]), ...span(38, 49, [])])
    expect(s.placements).toEqual([])
    expect(camFlush(s, 49000).map(e => e.type)).toEqual(['NO_LOC'])
    expect(s.placements).toEqual([{ pallet: P, loc: null, at: 30000, pickedAt: 2500 }]); expect(camFlush(s, 50000)).toEqual([])
  })
  it('vừa đặt xong, xe lùi ra làm mất dấu pallet ⇒ KHÔNG tính là lấy lại', () => {
    const s = newCamState()
    play(s, [...span(0, 1, [P]), ...span(1.5, 10, []), ...span(10.5, 12, [P, LOC]), ...span(12.5, 20, [])])
    expect(types(s)).toEqual(['PICK:' + P, 'DROP:' + P, 'PLACED:' + P + '>' + LOC]); expect(s.carrying).toBeNull()
  })
  it('đang chở một pallet thì pallet khác lướt qua khung hình không đổi pallet đang chở', () => {
    const s = newCamState()
    play(s, [...span(0, 1, [P]), ...span(1.5, 5, []), ...span(5.5, 6, [Q]), ...span(6.5, 10, [])])
    expect(s.carrying?.code).toBe(P); expect(types(s)).toEqual(['PICK:' + P])
  })
  it('mã chớp một khung rồi thấy lại ngay (chưa quá ngưỡng mất dấu) không sinh sự kiện thừa', () => {
    const s = newCamState()
    play(s, [[0, [P]], [0.5, []], [1, [P]], [1.4, []], [2, [P]]])
    expect(s.events.map(e => e.type)).toEqual(['SEE']); expect(CAM_DEFAULTS.lostMs).toBe(1500)
  })
})
