import { describe, expect, it } from 'vitest'
import { locationCategoryError, locationTakesCategory } from '../../src/utils/locationCategory'
import { pickFaceFor } from '../../src/services/directedTasks'

// 22/12: chuyển vị trí / dồn / tách / upload không kiểm loại kho của ô; Việc cần làm đưa hàng lạnh vào ô nhặt lẻ hàng thường
describe('ô có nhận loại kho của hàng', () => {
  it('ô khai loại chỉ nhận đúng loại; bên nào chưa khai thì cho qua', () => {
    expect(locationTakesCategory(['FG01'], 'PM01')).toBe(false)
    expect(locationTakesCategory(['FG01', 'PM01'], 'PM01')).toBe(true)
    expect(locationTakesCategory([], 'PM01')).toBe(true)
    expect(locationTakesCategory(null, 'PM01')).toBe(true)
    expect(locationTakesCategory(['FG01'], null)).toBe(true)
    expect(locationCategoryError({ location_code: 'A-01', categories: ['FG01'] }, 'PM01')).toContain('A-01')
  })
  it('ô nhặt lẻ gần nhất nhưng khác loại kho thì không được chọn', () => {
    type Face = Parameters<typeof pickFaceFor>[0][number]
    const face = (id: string, categories: string[]) => ({ id, categories, serve_categories: [] }) as unknown as Face
    const near = face('near', ['FG01']), far = face('far', ['PM01'])
    const dist = (l: { id: string } | null | undefined) => (l?.id === 'near' ? 1 : 9)
    const between = ((_a: unknown, b: { id: string }) => dist(b)) as unknown as Parameters<typeof pickFaceFor>[3]
    const of = dist as unknown as Parameters<typeof pickFaceFor>[4]
    expect(pickFaceFor([near, far], 'PM01', null, between, of)?.id).toBe('far')
    expect(pickFaceFor([near], 'PM01', null, between, of)).toBeNull()
  })
})
