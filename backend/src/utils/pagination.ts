/* eslint-disable @typescript-eslint/no-explicit-any */
// Lấy TẤT CẢ dòng khớp 1 query, né cap ~1000 dòng/response của PostgREST — bắn các trang SONG SONG
// theo lô (BATCH) để giảm round-trip tuần tự. Dùng cho danh sách cần ĐẦY ĐỦ (dropdown filter, facet…).

type SupaQuery = any

/**
 * @param makeQuery Trả query MỚI mỗi lần (đã .select + filter + .order ỔN ĐỊNH, CHƯA .range). Throw nếu lỗi.
 * @param pageSize  Kích thước trang (mặc định 1000 = cap 1 response PostgREST).
 * @param batch     Số trang bắn đồng thời mỗi lô (mặc định 2 — đủ cho ~2000 dòng trong 1 round-trip).
 * Trang trả < pageSize → hết dữ liệu (yêu cầu .order ổn định để phân trang không trùng/sót).
 */
/**
 * Độ dài URL TỐI ĐA dành cho danh sách giá trị của MỘT `.in()` (đo 27/07: 300 UUID ≈ 11 KB chạy, 400 UUID đứt).
 * 300 UUID vừa khít trần này ⇒ lô id thường giữ nguyên 300; giá trị DÀI (tem pallet V2 ~90 ký tự, có khoảng trắng và `;`
 * phải mã hoá + đặt trong ngoặc kép) thì lô tự nhỏ lại — rà Gemini ST-T02 15/12: upload tồn kho 400 mã tem V2 ≈ 60 KB URL ⇒ 414.
 */
export const IN_URL_BUDGET = 11_200
/** Số byte một giá trị chiếm trong `.in()` trên URL: bản mã hoá + dấu phẩy; có ký tự ngoài [A-Za-z0-9_-] thì PostgREST cần ngoặc kép (2 × %22). */
export const inValueBytes = (v: string): number =>
  encodeURIComponent(v).length + 1 + (/[^A-Za-z0-9_-]/.test(v) ? 6 : 0)
/** Chia danh sách giá trị cho `.in()` theo CẢ số phần tử (≤ maxItems) lẫn độ dài URL sau mã hoá (≤ maxBytes). */
export function chunkForIn<T extends string>(values: T[], maxItems = 300, maxBytes = IN_URL_BUDGET): T[][] {
  const out: T[][] = []
  let cur: T[] = []; let bytes = 0
  for (const v of values) {
    const w = inValueBytes(String(v))
    if (cur.length && (cur.length >= maxItems || bytes + w > maxBytes)) { out.push(cur); cur = []; bytes = 0 }
    cur.push(v); bytes += w
  }
  if (cur.length) out.push(cur)
  return out
}

/**
 * Nạp toàn bộ dòng theo TẬP ID LỚN: chia ids thành lô (mặc định 300) rồi `.in(col, lô)` — né URL
 * quá dài (hàng nghìn id trong `.in()` → PostgREST Bad Request / Cloudflare 414); mỗi lô vẫn
 * phân trang né cap ~1000. Các lô chạy song song.
 * @param ids       Tập id cần lọc.
 * @param makeQuery Nhận 1 LÔ id, trả query MỚI (đã .select + .in(col, chunk) + .order ổn định).
 */
/** Lỗi PostgREST ⇒ Error GIỮ mã Postgres (22007, 22P02…): failAny(res, e) đọc mã để trả 400 thay vì 500 (rà Gemini 10/12, Nhập kho). */
export function pgError(e: { message: string; code?: string | null; details?: string | null }): Error & { code: string | null; details: string | null } {
  return Object.assign(new Error(e.message), { code: e.code ?? null, details: e.details ?? null })
}

export async function fetchAllByIdChunks(
  ids: string[], makeQuery: (chunk: string[]) => SupaQuery, chunkSize = 300,
): Promise<any[]> {
  if (!ids.length) return []
  const chunks = chunkForIn(ids, chunkSize)
  const results = await mapLimit(chunks, ID_CHUNK_CONCURRENCY, c => fetchAllRowsParallel(() => makeQuery(c)))
  return results.flat()
}

/**
 * Số lô chạy CÙNG LÚC của `fetchAllByIdChunks` (10/12). Bản cũ bắn MỌI lô một lượt: 6.000 id = 20 request
 * đồng thời trong khi PostgREST chỉ có ~10 khe nội bộ cho CẢ APP ⇒ một người mở màn lớn là người khác xếp hàng
 * (dưới tải còn chạm statement_timeout 8s). Giới hạn 4: tập ≤ 1.200 id (phổ biến) vẫn chạy một lượt như cũ.
 */
export const ID_CHUNK_CONCURRENCY = 4

/** Chạy `fn` trên từng phần tử, tối đa `limit` cái cùng lúc; kết quả giữ đúng thứ tự đầu vào. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i) }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker))
  return out
}

/**
 * Nạp tối đa `max` dòng rồi DỪNG, kèm cờ báo đã chạm trần — dùng cho các list mà FE render
 * TOÀN BỘ ở client (bảng + SummaryBand cộng tổng client-side). Trước đây các list này kéo mọi
 * dòng khớp filter: an toàn vì filter ngày mặc định = HÔM NAY, nhưng ai kéo rộng khoảng ngày
 * (cả năm) là hàng chục nghìn dòng → chậm/timeout.
 *
 * Nguyên tắc (CLAUDE.md): **chặn + hướng dẫn thu hẹp, KHÔNG cắt âm thầm**. Gọi hàm này rồi
 * `if (truncated) return fail(res, 400, 'RANGE_TOO_WIDE', LIST_TOO_LARGE_MSG(max))`.
 * Lấy `max + 1` dòng để biết "còn nữa" mà không tốn thêm query đếm.
 */
export async function fetchUpTo(
  makeQuery: () => SupaQuery, max: number, pageSize = 1000,
): Promise<{ rows: any[]; truncated: boolean }> {
  const out: any[] = []
  for (let p = 0; out.length <= max; p++) {
    const r = await makeQuery().range(p * pageSize, p * pageSize + pageSize - 1)
    if (r.error) throw pgError(r.error)
    const arr = r.data ?? []
    out.push(...arr)
    if (arr.length < pageSize) break
  }
  return { rows: out.slice(0, max), truncated: out.length > max }
}

/**
 * Trần dòng cho list mà FE render TOÀN BỘ ở client — khai 1 CHỖ cho mọi controller.
 *
 * Căn cứ (đo 27/07): 1 dòng danh sách ≈ **1,5KB** (đã gồm các bảng nhúng), 1.000 dòng ≈ 1,4s.
 * ⇒ 10.000 dòng ≈ 15MB / ~14s — đã là ngưỡng KHÓ CHỊU nhưng chưa chạm giới hạn 60s của Vercel.
 * Sản lượng user: ~500 dòng/ngày ⇒ trần này ≈ 20 ngày.
 *
 * ĐÂY LÀ LƯỚI AN TOÀN, KHÔNG PHẢI GIẢI PHÁP: xem 1 tháng (15.000 dòng ≈ 22MB) vẫn không tải
 * nổi, và nâng trần cũng vô ích vì bức tường thật là payload + số ô DOM. Lối ra duy nhất là
 * PHÂN TRANG SERVER (kèm tổng SummaryBand tính bằng SQL) — xem docs/plans/CUTOVER_2026-07-27.md.
 *
 * ⚠️ ĐỪNG dùng hằng số này cho list mới — dùng `rowCapForBytes()` bên dưới.
 */
export const LIST_ROW_CAP = 10_000

/**
 * Trần dòng suy từ SỐ BYTE MỖI DÒNG — vì bức tường thật là **trần 4,5MB response của Vercel**,
 * không phải con số "10.000 dòng".
 *
 * BÀI HỌC 28/07: mọi list dùng chung trần 10.000 dòng, nhưng byte/dòng lệch nhau nhiều lần nên
 * cùng một con số cho ra payload rất khác — ĐO THẬT (payload ÷ số dòng):
 *   Nghỉ phép        650 B/dòng → 10.000 dòng ≈ 6,2MB   ❌ vượt trần TRƯỚC KHI hàng rào kịp chặn
 *   Đăng ký cổng   1.044 B/dòng → 10.000 dòng ≈ 10,0MB  ❌ vượt hơn 2 lần
 *   Báo cáo nhập     333 B/dòng → 10.000 dòng ≈ 3,3MB   ✅ vừa
 * ⇒ Hàng rào đếm SAI ĐƠN VỊ thì vô dụng: request chết ở tầng hạ tầng (413/504), user thấy trang
 * lỗi trắng chứ KHÔNG thấy thông báo "hãy thu hẹp khoảng ngày" mà ta cố tình viết ra.
 *
 * Mỗi điểm gọi khai byte/dòng ĐO THẬT của chính nó, không đoán.
 */
const SAFE_RESPONSE_BYTES = 3_500_000   // chừa biên dưới 4,5MB (header + dòng dài hơn trung bình)
export function rowCapForBytes(bytesPerRow: number, hardMax = LIST_ROW_CAP): number {
  return Math.max(500, Math.min(hardMax, Math.floor(SAFE_RESPONSE_BYTES / Math.max(1, bytesPerRow))))
}

/**
 * PostgREST chạy dưới role `authenticator` có **statement_timeout = 8s CỐ ĐỊNH** (không sửa
 * được từ app). Khi nhiều người cùng yêu cầu một khoảng lọc rất rộng, query bị huỷ giữa chừng
 * → nếu để nguyên sẽ thành 500 "Lỗi hệ thống", user không biết phải làm gì.
 * Hàm này nhận diện lỗi đó để controller đổi thành 400 KÈM HƯỚNG DẪN THU HẸP (luật CLAUDE.md:
 * chặn có hướng dẫn, không để lỗi trắng).
 */
/**
 * PostgREST trả **416 "Requested range not satisfiable" (PGRST103)** khi `.range(offset, …)` bắt
 * đầu SAU dòng cuối cùng. Nếu để nguyên, controller biến nó thành **500 "Lỗi hệ thống"** — trong
 * khi đúng nghĩa nghiệp vụ chỉ là "trang này rỗng".
 *
 * ĐÂY LÀ TÌNH HUỐNG RẤT DỄ GẶP, không phải ca biên (phát hiện qua Playwright 28/07):
 *  - Đang ở trang 25 rồi gõ tìm → kết quả co lại còn 1 trang ⇒ request trang 25 → 500.
 *  - Số trang được NHỚ THEO USER (`scopedPersist`): lần sau mở lại trang 900 mà dữ liệu đã ít đi
 *    ⇒ mở trang là thấy lỗi, không hiểu tại sao.
 * Reset trang về 1 ở FE là cần nhưng KHÔNG đủ (còn khoảng trễ debounce + trang đã persist).
 *
 * Endpoint dùng RPC không bị (offset lớn chỉ trả mảng rỗng); chỉ các chỗ `.range()` trực tiếp
 * của PostgREST mới cần chặn lỗi này rồi trả TRANG RỖNG kèm `total` đúng.
 */
export function isRangeNotSatisfiable(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e ?? '')
  const code = (e as { code?: string })?.code ?? ''
  return /range not satisfiable/i.test(msg) || code === 'PGRST103'
}

/**
 * ⚠️ PHẢI đọc `.message` của OBJECT THƯỜNG, không chỉ của `Error`.
 * Bản cũ là `e instanceof Error ? e.message : String(e)` ⇒ với lỗi của supabase-js (một OBJECT
 * THƯỜNG `{message, code}`, KHÔNG phải instance của Error) thì `String(e)` ra `"[object Object]"`
 * và hàm LUÔN trả false. Nghĩa là mọi chỗ `const { error } = await supabase...` rồi
 * `if (isQueryTimeout(error))` đều KHÔNG BAO GIỜ khớp — âm thầm rơi xuống nhánh 500.
 * (Các chỗ `catch (e)` vẫn chạy đúng vì `fetchAllRowsParallel` ném `new Error(...)` thật — nên lỗi
 * này ẩn được lâu.) Phát hiện 28/07 bằng chính test predicate với chuỗi lỗi THẬT bắt được dưới tải.
 * Giữ khuôn giống `isRangeNotSatisfiable` ngay trên: message (cả 2 dạng) HOẶC mã lỗi Postgres.
 */
export function isQueryTimeout(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e ?? '')
  const code = (e as { code?: string })?.code ?? ''
  return /statement timeout|canceling statement/i.test(msg) || code === '57014'
}

export const QUERY_TIMEOUT_MSG =
  'Khoảng lọc quá rộng nên hệ thống chưa tính kịp (nhiều người đang cùng truy vấn). '
  + 'Vui lòng thu hẹp KHOẢNG NGÀY hoặc chọn 1 Kho rồi thử lại.'

export const QUERY_BUSY_MSG =
  'Hệ thống đang quá tải (nhiều người cùng thao tác) nên chưa xử lý kịp — chờ vài giây rồi thử lại.'

/**
 * Câu 503 quá hạn truy vấn theo ĐÚNG cửa (20/10, chạy thử một ngày Ba Vì): Hộp việc lái xe nâng · bảng việc · Giám sát vận hành
 * không có ô ngày mà vẫn bảo người dùng "thu hẹp KHOẢNG NGÀY". Chỉ khuyên thu hẹp khi request THẬT SỰ mang bộ lọc ngày
 * (`date` · `date_from` · `plan_date` · `from` · `to` · `month`… — tách theo `_`); còn lại là câu "quá tải, thử lại".
 * `fail()` / `maskServerMessage` tự đổi khi gặp QUERY_TIMEOUT_MSG ⇒ 138 chỗ gọi không phải chạm.
 */
export function timeoutMsgFor(...params: (Record<string, unknown> | null | undefined)[]): string {
  const hasDate = params.some(p => p && typeof p === 'object'
    && Object.keys(p).some(k => k.toLowerCase().split('_').some(t => t === 'date' || t === 'from' || t === 'to' || t === 'day' || t === 'month')))
  return hasDate ? QUERY_TIMEOUT_MSG : QUERY_BUSY_MSG
}

export const LIST_TOO_LARGE_MSG = (max: number) =>
  `Kết quả quá lớn (hơn ${max.toLocaleString('vi-VN')} bản ghi) nên không tải hết được. `
  + 'Vui lòng thu hẹp KHOẢNG NGÀY, hoặc lọc thêm theo Kho / Loại kho rồi thử lại.'

/**
 * TRANG ĐẦU BẮN MỘT MÌNH, chỉ khi nó ĐẦY mới gối đầu song song các trang sau.
 *
 * VÌ SAO (đo 28/07 — sửa 1 hàm, ảnh hưởng ~165 chỗ gọi): bản cũ luôn bắn `batch = 2` request ngay
 * lượt đầu để gối đầu cho tập >1000 dòng. Nhưng ĐẠI ĐA SỐ chỗ gọi trả **dưới 1000 dòng**, nên
 * request thứ hai chắc chắn về mảng RỖNG — tức mỗi lần nạp tốn 1 request vô ích, và
 * `fetchAllByIdChunks` thì nhân con số đó với SỐ LÔ.
 *
 * Vì sao 1 request vô ích lại quan trọng: nút thắt dưới tải KHÔNG phải máy Postgres mà là **pool
 * ~10 khe NỘI BỘ của PostgREST** (đo song song cùng lúc, câu cực nhẹ: pg trực tiếp p95 338ms ·
 * PostgREST p95 2.432ms · qua backend p95 5.023ms; đỉnh connection chỉ 24/60). Mỗi request HTTP
 * chiếm 1 khe + tốn 3 câu SQL (`set_config` + câu thật + `COMMIT`). Có hàng đợi thì độ trễ ≈
 * SỐ REQUEST × thời gian chờ ⇒ bỏ được request thừa là giảm thẳng đuôi độ trễ toàn app.
 *
 * Đánh đổi: tập >1000 dòng mất phần gối đầu của LƯỢT ĐẦU (1 round-trip tuần tự thêm), nhưng các
 * lượt sau vẫn song song. Đổi cái hiếm để lấy cái phổ biến.
 */
export async function fetchAllRowsParallel(
  makeQuery: () => SupaQuery, pageSize = 1000, batch = 2,
): Promise<any[]> {
  const page = async (p: number) => {
    const r = await makeQuery().range(p * pageSize, p * pageSize + pageSize - 1)
    if (r.error) throw pgError(r.error)
    return (r.data ?? []) as any[]
  }
  const first = await page(0)
  const out: any[] = [...first]
  if (first.length < pageSize) return out          // hết ngay ⇒ CHỈ 1 request (đường đi phổ biến)

  for (let start = 1; ; start += batch) {
    const results = await Promise.all(
      Array.from({ length: batch }, (_, i) => page(start + i)),
    )
    let done = false
    for (const arr of results) {
      out.push(...arr)
      if (arr.length < pageSize) done = true
    }
    if (done) break
  }
  return out
}
