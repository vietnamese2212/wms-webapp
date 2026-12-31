// MIRROR tên ngắn mã hàng: dòng xem trước ở form (FE) phải đúng bằng tên máy chủ ghi (BE).
import { describe, it, expect } from 'vitest'
import * as BE from '../../src/utils/materialShortName'
import * as FE from '../../../frontend/src/utils/materialShortName'

describe('buildShortName BE ⇄ FE', () => {
  it('cùng kết quả, đúng luật', () => {
    const cases: [string | null, string, string | null | undefined, string][] = [
      ['Sữa tươi 180mlx48', '510000127', 'Ba Vì 180', 'Ba Vì 180 [127]'],
      ['Sữa tươi 180mlx48', '510000127', 'Ba Vì 180 [127]', 'Ba Vì 180 [127]'],   // chép nguyên đuôi từ file theo dõi
      ['Sữa tươi 180mlx48', '510000127', 'Ba Vì [110]', 'Ba Vì [110] [127]'],      // ngoặc khác đuôi mã là một phần của tên
      ['Sữa tươi 180mlx48', '510000127', null, 'Sữa tươi 180mlx48 [127]'],
      ['Sữa tươi 180mlx48', '510000127', '  ', 'Sữa tươi 180mlx48 [127]'],
      ['Sữa tươi 180mlx48', '510000127', '[127]', 'Sữa tươi 180mlx48 [127]'],
      [null, 'A1', undefined, ' [A1]'],
    ]
    for (const [d, c, own, want] of cases) { expect(BE.buildShortName(d, c, own)).toBe(want); expect(FE.buildShortName(d, c, own)).toBe(want) }
  })
})
