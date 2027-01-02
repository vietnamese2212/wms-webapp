import React from 'react'
import { Filter } from 'lucide-react'
import { InfoTip } from './InfoTip'

/**
 * SummaryBand — dải tile tổng hợp kiểu Manhattan SCALE Insight
 * (vd: "Items 261 | Locations 3.7k | License plates 163 | Lots 84").
 * Dải xanh full-width, mỗi tile = nhãn nhỏ in hoa + số lớn, ngăn nhau bằng vạch mảnh.
 * Responsive: cuộn ngang trên màn hẹp (min-w mỗi tile).
 */
export interface BandTile {
  label: string
  value: React.ReactNode
  accent?: boolean   // tô số bằng màu nổi (amber — vd tổng quan trọng)
  danger?: boolean   // tô số đỏ (cảnh báo, vd thiếu dữ liệu)
  onClick?: () => void   // ô bấm được = lọc nhanh bảng theo đúng con số này
  active?: boolean   // ô đang lọc (chỉ dùng cùng onClick)
  tip?: string       // giải thích ý nghĩa con số khi nhãn ngắn dễ hiểu sai (vd "thùng quy đổi")
}

export function SummaryBand({ tiles, className, compact, inline, mobilePairs }: {
  tiles: BandTile[]; className?: string; compact?: boolean; inline?: boolean
  /** ĐIỆN THOẠI gọn nhất: mỗi ô thành "NHÃN số" nối nhau, tự xuống dòng — đủ mọi ô, cao ~2 dòng chữ thay vì lưới ô 2–3 hàng.
   *  Cho màn LÀM VIỆC cần chỗ cho nội dung bên dưới (trang mẻ — user 18/11: "xanh dương làm nhỏ lại lấy không gian cho nội dung
   *  phía dưới"). Máy tính giữ dải như cũ. */
  mobilePairs?: boolean
}) {
  // INLINE (14/10, bàn ghép xe): dải đứng CHUNG HÀNG với cụm nút đầu trang — một hàng ở MỌI cỡ màn (không lưới điện thoại), bo góc.
  // Mỗi ô rộng ĐÚNG theo nhãn / con số của nó (`flex-auto`), phần thừa chia đều — màn 24" ô rộng ra, 1280 có sidebar vừa khít, KHÔNG chữ
  // nào bị cắt (user 14/10: "màn 24 inch hiển thị khác, phải đồng bộ với các loại màn hình"). Hết chỗ thật (hàng còn ô chọn kế hoạch +
  // Khai thiếu ở 1280, điện thoại) thì khung NGOÀI cuộn ngang có mép mờ (`useEdgeFade`) — không cắt nhãn / số. (Thử 14/10: chia đều ⇒ 4
  // nhãn bị cắt ở 1280; chia theo số ký tự ⇒ còn 2 — ước bề rộng chữ không chính xác.) ⓘ chỉ dưới sm — máy tính rê chuột đọc `title`.
  if (inline) return (
    <div className={`flex divide-x divide-white/15 bg-sky-800 text-white rounded-md ${className ?? ''}`}>
      {tiles.map((t, i) => (
        <div key={i} title={t.tip ? `${t.label} — ${t.tip}` : t.label} className="flex-auto flex flex-col justify-between text-center px-1.5 py-0.5">
          <div className="text-[9px] font-medium uppercase tracking-wider text-sky-200/90 leading-tight flex items-center justify-center gap-0.5 whitespace-nowrap">
            <span>{t.label}</span>
            {t.tip && (
              <span className="sm:hidden shrink-0 [&_button]:text-sky-200/70 [&_button:hover]:text-white [&_svg]:h-3 [&_svg]:w-3" onClick={e => e.stopPropagation()}>
                <InfoTip tip={t.tip} />
              </span>
            )}
          </div>
          <div className={`text-xs font-semibold leading-tight tabular-nums whitespace-nowrap ${t.danger ? 'text-red-300' : t.accent ? 'text-amber-300' : 'text-white'}`}>
            {t.value}
          </div>
        </div>
      ))}
    </div>
  )
  // Mobile (đợt UI 24/08): LƯỚI kín hàng theo SỐ Ô — 1 ô = full, 2/4 ô = 2 cột, còn lại 3 cột —
  // mọi ô hiện đủ, KHÔNG cuộn ngang, KHÔNG ô trống, hết cảnh nhãn cắt cụt "SL (QUY Đ…".
  // Desktop giữ flex 1 hàng chia vạch như cũ.
  const cols = tiles.length === 1 ? 1 : (tiles.length === 2 || tiles.length === 4) ? 2 : 3
  const mCols = cols === 1 ? 'grid-cols-1'
    : cols === 2 ? 'grid-cols-2 [&>div:nth-child(2n)]:border-r-0'
    : 'grid-cols-3 [&>div:nth-child(3n)]:border-r-0'
  // Ô LẺ Ở HÀNG CUỐI (rà điện thoại 12/09): 5 ô / 7 ô / 8 ô chia 3 cột thì hàng cuối hở 1–2 ô
  // xanh trống trơn — trông như dải bị cắt dở. Ô cuối GIÃN RA lấp nốt phần thừa.
  const rem = tiles.length % cols
  const lastSpan = rem === 0 ? 0 : cols - rem + 1
  // Từ 3 hàng trở lên (7–9 ô) dải ăn hơn 100 px của màn điện thoại — bóp đệm dọc lại để bảng còn
  // chỗ thở (Nhập kho 7 ô: dòng dữ liệu đầu tiên từ y=382 xuống còn ~343).
  const tight = tiles.length > cols * 2
  const band = (
    // overflow-hidden ở điện thoại (14/11, đo chi tiết mẻ 390 px): nút ⓘ có vùng chạm 44 px lề âm — ở ô SÁT MÉP PHẢI nó thò ra
    // và đẩy CẢ TRANG trượt ngang 4 px (cùng lớp V10 bên app Vận tải). Cắt ở dải thì vùng chạm chỉ hụt phần ngoài màn; ⓘ mở tấm đáy qua portal nên không bị cắt.
    <div className={`grid ${mCols} [&>div:last-child]:border-r-0 sm:flex sm:divide-x sm:divide-white/15 bg-sky-800 text-white overflow-hidden sm:overflow-x-auto no-scrollbar shrink-0 ${className ?? ''}`}>
      {tiles.map((t, i) => (
        // Màn nhỏ (PDA/phone) tự COMPACT để nhường chỗ cho bảng; desktop giữ cỡ đầy. compact=true ép nhỏ mọi cỡ.
        // flex-col + justify-between: nhãn dài XUỐNG DÒNG trên điện thoại (không cắt cụt) mà các CON SỐ
        // trong cùng một hàng vẫn thẳng đáy với nhau. Desktop vẫn truncate 1 dòng như cũ.
        <div key={i} title={t.onClick ? (t.active ? 'Bấm để bỏ lọc' : 'Bấm để chỉ xem các dòng này') : t.tip ?? t.label}
          {...(t.onClick ? { role: 'button', tabIndex: 0, 'aria-pressed': !!t.active, onClick: t.onClick,
            onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); t.onClick?.() } } } : {})}
          style={lastSpan && i === tiles.length - 1 ? { gridColumn: `span ${lastSpan}` } : undefined}
          className={`sm:flex-1 min-w-0 sm:min-w-[84px] flex flex-col justify-between text-center border-white/10 border-b border-r sm:!border-0 ${t.onClick ? `cursor-pointer active:bg-sky-600 ${t.active ? 'bg-sky-600' : 'hover:bg-sky-700'}` : ''} ${compact ? 'px-2 py-0.5 sm:px-3' : `px-2 ${tight ? 'py-0.5' : 'py-1'} sm:px-3 sm:py-1.5`}`}>
          {/* Diễn giải = ⓘ bấm được (rà 21/09): `title=` chỉ hiện khi rê chuột, điện thoại không có chuột nên
              "SL (quy đổi)" đứng đó không ai giải nghĩa được; InfoTip dưới sm mở tấm trượt đáy. Vẫn giữ title cho desktop. */}
          <div className="text-[9px] font-medium uppercase tracking-wider text-sky-200/90 leading-tight flex items-center justify-center gap-0.5 min-w-0">
            <span className={`sm:truncate min-w-0 ${t.onClick ? 'underline decoration-dotted underline-offset-2' : ''}`}>{t.label}</span>
            {t.onClick && <Filter className={`h-2.5 w-2.5 shrink-0 ${t.active ? 'fill-current text-white' : ''}`} />}
            {t.tip && (
              <span className="shrink-0 [&_button]:text-sky-200/70 [&_button:hover]:text-white [&_svg]:h-3 [&_svg]:w-3" onClick={e => e.stopPropagation()}>
                <InfoTip tip={t.tip} />
              </span>
            )}
          </div>
          {/* Điện thoại cho XUỐNG DÒNG (rà 29/10): giá trị là CHỮ ("Mọi kho trong phạm vi" ở Cước) nowrap thì thò sang ô bên 18 px ở 360;
              con số không có khoảng trắng nên vẫn nguyên một dòng, không bị cắt. Desktop giữ một dòng như cũ. */}
          <div className={`font-semibold leading-tight tabular-nums sm:whitespace-nowrap ${compact ? 'text-xs' : 'text-xs sm:text-base'} ${t.danger ? 'text-red-300' : t.accent ? 'text-amber-300' : 'text-white'}`}>
            {t.value}
          </div>
        </div>
      ))}
    </div>
  )
  if (!mobilePairs) return band
  return (
    <>
      {/* điện thoại: "NHÃN số" nối nhau (ⓘ vẫn bấm được), overflow-hidden giữ vùng chạm 44 px của ⓘ không đẩy trang trượt ngang */}
      <div data-testid="summary-pairs" className={`sm:hidden flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-1 bg-sky-800 text-white overflow-hidden shrink-0 ${className ?? ''}`}>
        {tiles.map((t, i) => (
          <span key={i} className="inline-flex items-baseline gap-1 whitespace-nowrap leading-tight">
            <span className="text-[9px] font-medium uppercase tracking-wide text-sky-200/90">{t.label}</span>
            <span className={`text-xs font-semibold tabular-nums ${t.danger ? 'text-red-300' : t.accent ? 'text-amber-300' : 'text-white'}`}>{t.value}</span>
            {/* inline-flex + leading-none: không có "dòng chữ ngầm" cỡ chữ mặc định quanh nút ⓘ (làm mỗi dòng cao thêm ~6 px — đo 18/11) */}
            {t.tip && (
              <span className="self-center shrink-0 inline-flex leading-none [&_button]:!h-5 [&_button]:!w-8 [&_button]:!-mx-2.5 [&_button]:!-my-1 [&_button]:text-sky-200/70 [&_svg]:h-3 [&_svg]:w-3" onClick={e => e.stopPropagation()}>
                <InfoTip tip={t.tip} />
              </span>
            )}
          </span>
        ))}
      </div>
      <div className="hidden sm:contents">{band}</div>
    </>
  )
}
