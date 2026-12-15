// ST-N03 (rà Gemini 10/12, kiểm 15/12 — KHÔNG phải lỗi): nhiều cửa đọc chồng HAI `.or()` (phạm vi Loại kho + ô tìm kiếm,
// vd moveLog, stocktakeEntries, listLocations). Đúng khi và chỉ khi postgrest-js NỐI THÊM tham số `or` (append) — PostgREST
// AND các cây lọc (đo tại máy PostgREST 14.5: or1 1.382 dòng, or2 654, hai .or() liên tiếp 303 = đúng phép giao viết tay).
// Test này gác bản nâng cấp thư viện: đổi sang `set` thì ô tìm kiếm âm thầm XOÁ bộ lọc phạm vi Loại kho.
import { describe, it, expect } from 'vitest'
import { createClient } from '@supabase/supabase-js'

describe('postgrest-js: hai .or() liên tiếp giữ CẢ HAI cây lọc', () => {
  it('URL mang hai tham số or (append, không ghi đè)', () => {
    const sb = createClient('http://127.0.0.1:1', 'khoa-gia-cho-test', { auth: { persistSession: false } })
    const q = sb.from('Location').select('id').or('categories.is.null,categories.ov.{A}').or('location_code.ilike.*X*,row.ilike.*X*')
    const url = (q as unknown as { url: URL }).url
    expect(url.searchParams.getAll('or')).toEqual(['(categories.is.null,categories.ov.{A})', '(location_code.ilike.*X*,row.ilike.*X*)'])
  })
})
