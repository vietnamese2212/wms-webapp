// Phân trang list page — CHUẨN DÙNG CHUNG cho MỌI trang (user chốt 28/07: "tránh mỗi trang
// một kiểu"). Trước đó có 3 biến thể rời: Tồn kho/Nhập kho (nút chữ giữa bảng), Dữ liệu bên
// ngoài (mũi tên nhỏ ghim mép phải, nhãn "Mỗi trang"), TMS Kế hoạch ("‹ Trước · Trang x/y").
//
// Trang mới BẮT BUỘC dùng 2 mảnh dưới đây, KHÔNG tự viết nút phân trang:
//   <PagerNav>    — điều hướng, đặt NGAY DƯỚI BẢNG, bên trong vùng cuộn
//   <ListFooter>  — đếm bản ghi + chọn dòng/trang, đặt NGOÀI vùng cuộn (dính đáy card)
// Thêm ô "Trang x/y" vào SummaryBand khi có nhiều trang (xem skill table-format).

/** Lựa chọn dòng/trang — GIỐNG NHAU ở mọi trang. Mặc định thì tuỳ trang (dòng thưa 100, dòng dày 500). */
export const PAGE_SIZE_OPTIONS = [50, 100, 200, 500, 1000] as const

export function PagerNav({ page, totalPages, onPage }: {
  page: number
  totalPages: number
  onPage: (p: number) => void
}) {
  if (totalPages <= 1) return null
  return (
    <div className="flex items-center justify-center gap-3 py-3 border-t bg-white">
      <button
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
        className="h-10 sm:h-7 px-3.5 sm:px-3 text-xs rounded border border-slate-200 bg-white disabled:opacity-40 hover:bg-slate-50">
        ← Trước
      </button>
      <span className="text-xs text-slate-500 tabular-nums">{page} / {totalPages}</span>
      <button
        disabled={page >= totalPages}
        onClick={() => onPage(page + 1)}
        className="h-10 sm:h-7 px-3.5 sm:px-3 text-xs rounded border border-slate-200 bg-white disabled:opacity-40 hover:bg-slate-50">
        Sau →
      </button>
    </div>
  )
}

/**
 * Footer đếm bản ghi + chọn dòng/trang.
 * @param unit  danh từ đếm của trang: 'phiếu' | 'pallet' | 'chuyến' | 'dòng'…
 * @param right nội dung phụ căn PHẢI (vd tổng pallet · thùng)
 * @param children chèn ngay sau phần đếm (vd "· 1 đang xem")
 * @param from,to khoảng dòng THẬT của trang (1-based) — chỉ truyền khi trang KHÔNG chia đều
 *        pageSize, vd lưới TMS Kế hoạch cắt tại ranh giới cụm nên trang có thể dôi vài dòng.
 */
export function ListFooter({ page, pageSize, total, unit, onPageSize, right, children, from, to, options }: {
  page: number
  pageSize: number
  total: number
  unit: string
  onPageSize: (n: number) => void
  right?: React.ReactNode
  children?: React.ReactNode
  from?: number
  to?: number
  /**
   * Ghi đè danh sách dòng/trang — CHỈ dùng khi 1 "dòng" của trang nở ra NHIỀU dòng dữ liệu thật.
   * Vd Lịch sử in tem: đơn vị trang là PHIẾU IN nhưng mỗi phiếu ~30 tem, nên 500 phiếu ≈ 15.000
   * tem ≈ 4,9MB → vượt trần 4,5MB của Vercel. Phải cho ít lựa chọn hơn để cái user chọn ĐÚNG BẰNG
   * cái user nhận (đừng để BE âm thầm hạ xuống).
   */
  options?: readonly number[]
}) {
  const lo = from ?? (page - 1) * pageSize + 1
  const hi = to ?? Math.min(page * pageSize, total)
  return (
    // `right` từng là `shrink-0` còn phần ĐẾM `min-w-0` ⇒ ở 360 px một ghi chú dài (Slotting: "xếp hạng
    // theo lượt nhặt 30 ngày…") bóp phần đếm còn ~20 px và bẻ "1–132 / 132 mã" thành NĂM dòng dọc,
    // footer cao 111 px. Nay: phần đếm KHÔNG co (`whitespace-nowrap`), ghi chú tự xuống dòng khi chật.
    // ≥ 1280 MỘT dòng ở mọi màn (14/10, user: "đồng bộ với các loại màn hình trên máy tính"): ghi chú dài (bàn ghép xe) từng rớt dòng hai ở
    // 1280 mà một dòng ở 24" ⇒ chân bảng cao thấp theo màn; nay từ xl ghi chú CO và cắt "…" (rê chuột xem đủ), phần đếm vẫn không co.
    <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-3 py-1 text-[11px] text-slate-500 flex flex-wrap xl:flex-nowrap items-center justify-between gap-x-3 gap-y-0.5 sm:rounded-b-xl">
      <span className="whitespace-nowrap">
        {total > 0
          ? `${lo.toLocaleString('vi-VN')}–${hi.toLocaleString('vi-VN')} / ${total.toLocaleString('vi-VN')} ${unit}`
          : `0 ${unit}`}
        {children}
        {/* options={[]} = bảng KHÔNG phân trang (tải trọn, vd Phụ phí / Phân tuyến) ⇒ không có ô Dòng/trang,
            vẫn dùng chung một chân bảng thay vì tự chế dòng đếm */}
        {(options ?? PAGE_SIZE_OPTIONS).length > 0 && <label className="ml-3 inline-flex items-center gap-1 text-slate-400">
          <span className="hidden sm:inline">·</span> Dòng/trang:
          <select
            value={pageSize}
            onChange={e => onPageSize(Number(e.target.value))}
            className="h-8 sm:h-6 rounded border border-slate-200 bg-white px-1.5 text-xs sm:text-[11px] text-slate-700 tabular-nums cursor-pointer">
            {(options ?? PAGE_SIZE_OPTIONS).map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>}
      </span>
      {/* max-w-full (23/10, đo máy tính bảng 768 / 1024): ở sm…xl ghi chú `shrink-0` rộng bằng cả câu ⇒ xuống dòng rồi vẫn dài hơn khung, đẩy
          CẢ TRANG trượt ngang (Điều vận Xem đơn +200 px) — nay xuống dòng riêng và cắt "…" trong bề ngang khung */}
      {right && <span title={typeof right === 'string' ? right : undefined} className="text-slate-400 min-w-0 max-w-full flex-1 truncate text-right sm:flex-none sm:shrink-0 xl:shrink">{right}</span>}
    </div>
  )
}
