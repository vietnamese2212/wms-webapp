---
name: table-format
description: BẮT BUỘC áp dụng khi tạo/sửa BẤT KỲ list page, table, hay trang chi tiết nghiệp vụ nào theo chuẩn Manhattan Active WMS. Gộp đủ chuẩn từ CLAUDE.md (UI Style/Table Standards/Filter Standards/Layout/Design System): card trên canvas xám, toolbar (Search+FilterBar+SavedViews+density+action), SummaryBand, kéo giãn cột (useColumnResize), sticky header + cột đầu, typography 2 cỡ + whitespace-nowrap, màu row theo trạng thái (KHÔNG override màu cell), Status badge, cột audit Tạo/Sửa, Pane phải + Live Tiles, density toggle, filter persistence, responsive PC/tablet/phone, detail section-band 20/80. Đọc TRƯỚC khi viết JSX list/table để không bỏ sót chuẩn.
---

# Manhattan List Page & Table (WMS Standard)

> Đây là chuẩn **bắt buộc** mọi list page và trang chi tiết. Module mẫu tham chiếu: `frontend/src/pages/wms/Inbound.tsx` (list) + `frontend/src/pages/wms/ProductionBatchDetail.tsx` (detail 70:30). Skill này gộp các mục CLAUDE.md + Hiến pháp UI v2 (`docs/rules/ui.md`).

## 0. App shell & màu (Design System)
- **Accent điều hướng = sky** (`sky-400/500`); CTA trong nội dung vẫn `blue-600`. OK `green-500` · cảnh báo `amber-500` · lỗi `red-500`.
- Canvas vùng nội dung `bg-slate-100` (panel/bảng trắng nổi lên). Header trang `bg-white border-b`. App bar global tông tối `bg-slate-900`.
- Sidebar/drawer dark rail `bg-slate-900 text-slate-200`; mục active `bg-white/10 text-white` + accent trái `bg-sky-400`.

## 1. Cấu trúc list page = CARD trên canvas xám
```tsx
<div className="flex flex-col h-full sm:p-3">                                   {/* mobile full-bleed, desktop có padding */}
 <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
  <div className="border-b bg-white px-3 py-2 shrink-0 sm:rounded-t-xl">       {/* toolbar (hàng 1) + FilterBar (hàng 2) */}</div>
  <SummaryBand tiles={[...]} />                                                 {/* dải xanh sky-800 ngay trên bảng */}
  <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">                  {/* MỘT overflow duy nhất */}
    <Table className="...">...</Table>
  </div>
  {/* footer đếm bản ghi: 1–N / N */}
 </div>
</div>
```
> **KHÔNG để `overflow-hidden` trên card** (clip popover FilterBar + dropdown trong cell). Dùng `border rounded-xl`, bỏ `overflow-hidden`.

## 2. Toolbar (1 hàng trên) + FilterBar (hàng 2)
Thứ tự hàng 1: `Tiêu đề · SearchInput (flex-1) · [FilterSheetButton sm:hidden] · SavedViews · nút density (hidden sm:inline-flex) · [primary action]`.
Hàng 2: `<FilterBar defs={...} />` bọc `hidden sm:flex`. Mobile: FilterBar tự gom thành nút "Lọc (n)" → sheet full-screen (không trải chip ngang); density ẩn.
**Mobile/PDA 2 hàng CHỦ ĐÍCH (chuẩn 22/07 — màn nhỏ Zebra TC27, chống toolbar wrap rời rạc 3 hàng):** bọc từ `<SavedViews` đến hết `<ActionCluster/>` (kèm nút giữa; input file ẩn để NGOÀI) trong `<div className="flex items-center gap-1.5 flex-wrap w-full min-w-0 sm:contents">` + ActionCluster thêm prop **`mobileInline`** (mobile `flex-1 basis-0 min-w-fit` — chia sẻ hàng với SavedViews, tự wrap NGUYÊN CỤM khi chật, ⋮ vẫn ghim mép phải, không tràn màn). Desktop `sm:contents` tan wrapper → 1 hàng như cũ. Header container siết mobile: `py-1.5 space-y-1 sm:py-2 sm:space-y-*`. `mobileInline` CHỈ cho toolbar list page — header trang detail giữ mặc định `w-full` (cụm 1 hàng riêng). Mẫu: `Outbound.tsx`/`Inbound.tsx`.

## 3. FilterBar (`@/components/shared/FilterBar`) — declarative
- Khai báo `defs: FilterDef[]`, 4 loại: `multi` | `single` | `daterange` | `text`. **KHÔNG** tự code dropdown filter rời, không dùng `MultiSelectFilter`/Select rời cho filter list.
- **Filter ngày luôn `daterange`** (Từ–Đến), không dùng ngày đơn. Backend filter `date_from`/`date_to` → `gte`/`lte`.
- Desktop ≥sm: filter đang áp = chip có ✕; filter trống nằm trong menu "+ Thêm lọc"; có "Xóa tất cả". Mobile <sm: tự gom thành sheet accordion (built-in).
- `multi`/`single`: search-contains + "Tất cả"; `multi` có checkbox vuông + dấu tích.
- **Sentinel `'__all__'`** cho "tất cả" (KHÔNG dùng `''` — Radix crash với `value=""`).
- **Server-side** filter: `warehouse_id`, `material_category` (Inventory paginated + Inbound). **Client-side**: phần còn lại.

## 4. SummaryBand (`@/components/shared/SummaryBand`)
Dải `bg-sky-800` full-width ngay TRÊN bảng; mỗi tile = nhãn nhỏ in hoa + số lớn. List và detail **dùng chung** để đồng bộ. Số liệu tổng chuyển hết vào đây thay cho dòng text.
- **Màn LÀM VIỆC trên điện thoại cần chỗ cho nội dung** (vd trang mẻ, 18/11): `<SummaryBand mobilePairs>` — dưới sm mỗi ô thành "NHÃN số" nối nhau tự xuống dòng (đủ mọi ô, ~42 px thay lưới ô ~81 px), máy tính giữ dải như cũ. List page giữ lưới ô mặc định.
- **List CHƯA phân trang**: stats tính trên `displayItems` (đã filter).
- **List ĐÃ phân trang** (mục 4b): tổng phải lấy từ **API summary tính bằng SQL trên TOÀN BỘ bộ lọc** — cộng trên trang đang xem ra "tổng của trang 1", **SAI mà không báo gì**. Thêm ô `{ label: 'Trang', value: \`${page}/${totalPages}\` }` vào cuối band khi `totalPages > 1`.

## 4b. PHÂN TRANG — chuẩn DUY NHẤT, mọi trang giống hệt nhau
> User chốt 28/07: *"phân trang đồng bộ giao diện ở mọi trang, tránh mỗi trang một kiểu"*. Trước đó có 3 biến thể rời (nút chữ giữa bảng · mũi tên nhỏ ghim mép phải "Mỗi trang" · "‹ Trước · Trang x/y").

**BẮT BUỘC dùng `@/components/shared/ListPager`, KHÔNG tự viết nút phân trang:**
```tsx
import { PagerNav, ListFooter } from '@/components/shared/ListPager'

// … ngay SAU </Table>, BÊN TRONG vùng cuộn:
<PagerNav page={page} totalPages={totalPages} onPage={p => setX({ page: p })} />

// … NGOÀI vùng cuộn, dính đáy card (thay cho footer đếm bản ghi ở mục 1):
<ListFooter page={page} pageSize={pageSize} total={total} unit="phiếu"
  onPageSize={n => setX({ pageSize: n, page: 1 })}
  right={`${pallets} pallet · ${cartons} thùng`}      // tuỳ chọn: số phụ căn phải
>{selected && <span className="ml-2 text-blue-600">· 1 đang xem</span>}</ListFooter>
```
- `PAGE_SIZE_OPTIONS` = **50/100/200/500/1000** ở mọi trang; **mặc định** tuỳ trang (dòng thưa 100, dòng dày 500).
- `page`/`pageSize` khai trong slice của `useWmsFilterStore` (nhớ theo user tự động, mục 14). **MỌI onChange filter phải kèm `page: 1`** — kể cả `SearchInput`, `SavedViews.onApply`, nút "Hôm nay".
- Bộ lọc co lại khi đang đứng trang sau → kéo về trang cuối: `useEffect(() => { if (!isLoading && total > 0 && page > totalPages) setX({ page: totalPages }) }, …)`.
- Hook list dùng `placeholderData: keepPreviousData` (lật trang không nháy trắng).
- **Ba thứ PHẢI chuyển xuống server cùng lúc, nếu không sẽ SAI ÂM THẦM** (cùng họ bẫy cắt-1000): (1) **tổng SummaryBand** → API summary; (2) **ô tìm kiếm** → server, kẻo chỉ tìm trong trang đang xem; (3) **sắp xếp** → server, kẻo chỉ sắp trong trang. Thứ tự dòng do SQL quyết định — **không sort lại client**.
- Nhóm dòng đóng khung (mục 10): sắp theo **khoá nhóm** trong SQL để mỗi nhóm nằm trọn 1 trang; thao tác trên cả nhóm (vd "Sửa nhóm") phải lấy đủ nhóm **từ server**, không lọc trong trang.
- Chuẩn BE + RPC đi kèm: memory `server-pagination-campaign` (khuôn 3 hàm `*_page` / `*_summary` / `*_facets` cùng một mệnh đề WHERE; **bắt buộc plpgsql + `plan_cache_mode = force_custom_plan`**).
- **Bảng KHÔNG phân trang mà số dòng tăng theo dữ liệu (người chốt "thấy hết trên một màn", vd Xem đơn Điều vận) ⇒ vẽ thân bảng qua `WindowedRows`** (`@/components/shared/WindowedRows`, lớp C65 07/10): thấy hết ≠ vẽ hết — 3.529 dòng × 35 cột vẽ hết = 207 nghìn phần tử, tick 1 dòng ~1,1 s; qua cửa sổ còn ~38 ms. Khung cuộn `overflow-auto` truyền `scrollRef`; dòng phải CAO ĐỀU (mục 9 — `whitespace-nowrap` / `truncate`). "Chọn tất cả" / đếm / lọc vẫn trên mảng đầy đủ, chỉ phần VẼ bị cắt.

## 5. SavedViews + Density
- `SavedViews` (`useSavedViewsStore`): lưu/áp tổ hợp filter đặt tên (localStorage theo module). Truyền `module`, `currentFilters`, `onApply`, `activeId`.
- Density toggle: đổi dòng thoáng/dày, lưu `localStorage['<module>_density']`; row dày = `[&_td]:py-2.5`.

## 6. Pane phải + Live Tiles (tùy chọn — khi có ảnh/thao tác nhanh)
Desktop (lg+, `useIsDesktop()`): **click 1 dòng = chọn** → hiện pane phải (ảnh/mã/vị trí + ô số liệu `bg-sky-600/700` bấm được); **double-click = mở detail**. Mobile (không pane): click = mở detail.

## 7. Bảng — 2 kiểu
- **Đơn giản** (masterdata ít cột): `<Table className="min-w-full">`.
- **Manhattan list (kéo giãn cột)** — mặc định list nghiệp vụ: `table-fixed` + `useColumnResize('<module>_col_widths', defaults)` (`@/components/shared/useColumnResize`) + `<colgroup>{widths.map(w=><col style={{width:w}}/>)}` + `style={{ width: totalWidth, minWidth: '100%' }}` (fill khi dư, scroll khi thiếu). Kẻ cột: `[&_th]:border-r [&_th]:border-slate-200 [&_td]:border-r [&_td]:border-slate-100 [&_td]:overflow-hidden [&_th]:overflow-hidden`. Tay kéo = `<span onPointerDown={e=>startResize(i,e)} className="absolute top-0 right-0 h-full w-1.5 cursor-col-resize hover:bg-sky-400/70">` trong `<TableHead className="relative">`.
- **Sticky header**: `TableHead` base có sẵn `sticky top-0 z-10 bg-slate-50` — KHÔNG bọc `<Table>` trong `overflow-x-auto` riêng (overflow-x ngầm set overflow-y → tạo scroll container mới → sticky hỏng). Dùng **một** `overflow-auto` ở container ngoài.
- **Cột đầu sticky-left**: header `sticky left-0 z-20 bg-slate-50`; cell `sticky left-0 z-10` + **nền đặc** (theo trạng thái chọn/nhóm, vd `bg-blue-50`/`bg-white`) — giữ context khi scroll ngang trên phone.
- **Scroll ngang**: container `flex-1 min-h-0 overflow-auto` → thanh cuộn ngang ở đáy màn hình.

## 8. Typography (2 cỡ — Hiến pháp UI v2 09/12)
| Vị trí | Class |
|---|---|
| Header cột | `text-[10px] font-medium text-slate-500 px-2 py-1.5 whitespace-nowrap` · nền `bg-slate-50` |
| Cell dữ liệu | `px-2 py-1 text-[11px] whitespace-nowrap` (chế độ thoáng: `text-xs`) |
| Mã / ID | thêm `font-mono font-semibold` |
| Số lượng | thêm `font-semibold tabular-nums` |
| Đơn vị phụ (thùng, pl…) | thêm `text-slate-400` |
| Empty | `<span className="text-slate-300">—</span>` |

## 9. Không wrap text — bắt buộc
**Mọi `<TableHead>` và `<TableCell>` phải có `whitespace-nowrap`** — không ngoại lệ. Thiếu → text xuống dòng → row cao bất thường → vỡ layout. Nội dung dài → `truncate` + `max-w-[Npx]`. **Không ẩn cột trên mobile** (`hidden sm:table-cell` bị CẤM) — scroll ngang thay vì vỡ. Không hiển thị thiếu thông tin (kể cả dữ liệu dài).

## 9b. Dòng "trống" trong bảng RỘNG = `TableEmptyRow` (19/09)
Bảng `table-fixed` cuộn ngang thì `<td colSpan>` trải theo bề rộng BẢNG (Fill hàng 1.646 px), câu "Không có…" căn giữa nằm ở x ≈ 820 — **ngoài màn 360 px, người dùng thấy bảng TRẮNG** và không biết là hết dữ liệu hay đang tải hỏng (đo 19/09 bằng vai thủ kho: Fill hàng · Lịch sử chuyển vị trí · Lịch sử kiểm). Dùng `<TableEmptyRow colSpan={n}>Chưa có…</TableEmptyRow>` (`components/shared/TableEmptyRow.tsx` — khối `sticky left-0 w-fit`, đứng ở mép trái vùng nhìn dù bảng cuộn tới đâu), KHÔNG tự viết `<TableRow><TableCell colSpan className="text-center">`. Dòng "Đang tải…" cũng dùng nó. Ratchet `empty_row_centered_in_wide_td` (bắt theo thẻ mở `colSpan` + `text-center`, baseline 0) gác. Trạng thái rỗng đặt NGOÀI bảng (như Xuất kho, `EmptyState`) vẫn đúng.

## 10. Màu row theo trạng thái — helper `@/lib/rowStatus`
KHÔNG fill nền — chỉ tô **màu chữ** + gạch ngang khi hoàn thành. Mỗi module export `<module>Key(record): RowStatusKey` (`completed` xanh+gạch · `full` xanh · `scanDone` hồng · `inProgress` cam · `assigned` xanh lá · `paused` đỏ · `pending` xám).
```tsx
import { rowText, statusText } from '@/lib/rowStatus'
<TableRow className={`cursor-pointer ${rowText(xxxKey(item))} ${selected ? 'bg-sky-50' : ''}`}>
```
**ĐỒNG BỘ MÀU CẢ ROW (đừng phá):**
- Cell **KHÔNG override màu** value → kế thừa màu row. Đừng thêm `text-slate-700`/`text-blue-600`/`text-green-600`… (lỗi cũ làm lệch màu dòng).
- Chỉ tô khi **cảnh báo semantic** (vd Thùng KH **đỏ** `text-red-600` khi thực nhập `<` kế hoạch). Đơn vị phụ `text-slate-400`, dash `text-slate-300`, mã phụ `opacity-80`.
- **Header trang detail (mọi cấp) kế thừa cùng màu**: `className={statusText(xxxKey(record))}`.

**Nhóm dòng (vd theo lệnh TMS) — đóng khung như card:** cả cụm nền `bg-slate-50`; dòng đầu `[&_td]:border-t [&_td]:!border-t-slate-300`, dòng cuối `[&_td]:!border-b-slate-300`; chèn hàng trống 10px giữa các cụm (`<tr><td colSpan={N} className="p-0 border-0"><div className="h-2.5"/></td></tr>`).
**Bảng CÂY (một dòng cha + nhiều dòng con, vd bàn ghép xe: xe → đơn) — THẺ TRẮNG trên RÃNH XÁM (15/10, user: "không rõ được đâu là bắt đầu của 1 xe"):** dòng cha `bg-slate-50`, dòng con TRẮNG, viền trên dòng cha + viền dưới dòng con cuối `slate-300`, khoảng trống 10px sau cụm và dải nhãn nhóm phụ (vùng) nền `bg-slate-100` (màu canvas), dòng nhóm lớn `bg-slate-200`. Tô xám dòng cha + khoảng trống TRẮNG (bản cũ) ⇒ dòng con trắng liền vào khoảng trống, không thấy chỗ hết một cụm; tô nhạt cả cụm `slate-50` trên nền trắng gần như không khác (đo bằng ảnh, `DispatchBoardTable`). Màu nền thôi CHƯA ĐỦ (user cùng ngày: "vẫn chưa đủ phân biệt xe trước xe sau"): thêm KHUNG — viền ĐẦU cụm 2 px `[&_td]:border-t-2 [&_td]:!border-t-slate-600`, viền CUỐI cụm (dòng con cuối, hoặc dòng cha khi thu) + mép phải `slate-400`, vạch trái `slate-400` — và MÃ / SỐ của dòng cha tô nền (`rounded bg-sky-700 px-1.5 text-white`) làm mốc mắt.

## 11. Cột trạng thái = Status badge (Manhattan)
Trạng thái workflow hiển thị bằng `<Badge>` pill thành **cột riêng** (không chỉ tô màu dòng), song song với row-color:
```tsx
<TableCell className="px-2 py-1 whitespace-nowrap">
  <span className={`text-[9px] px-1.5 py-0.5 rounded-full ${STATUS_BADGE[item.status]}`}>{STATUS_LABEL[item.status]}</span>
</TableCell>
```

## 12. Cột Tạo / Sửa (audit — bắt buộc với masterdata)
```tsx
<TableCell className="px-2 py-1 whitespace-nowrap">
  {item.created_at ? (
    <div className="leading-tight">
      <div className="text-[10px] text-slate-600">{item.created_by ?? <span className="text-slate-300">—</span>}</div>
      <div className="text-[9px] text-slate-400">{formatTimestampDate(item.created_at, true)}</div>
    </div>
  ) : <span className="text-slate-300">—</span>}
</TableCell>
{/* cột Sửa tương tự với updated_by / updated_at */}
```
- `formatTimestampDate(ts, true)` → `dd-MM-yy` (compact); `formatTimestampTime(ts)` → `HH:mm:ss`. Import từ `@/utils/formatters`.
- Ngày date-only (`import_date`…) → `formatDate()`. Tiêu đề trang dùng `EEEE, dd-MM-yyyy` (locale `vi`).
- **Tên hàng**: `material?.short_name ?? material_code_raw ?? '—'` (KHÔNG dùng `custom_short_name`).

## 13. Sort client-side (Gate pattern) — tie-break nhiều cấp
```ts
const displayItems = [...filtered].sort((a, b) => {
  if (a.date !== b.date) return a.date > b.date ? -1 : 1        // date DESC
  const vta = a.vehicle_type ?? '￿', vtb = b.vehicle_type ?? '￿'
  if (vta !== vtb) return vta < vtb ? -1 : 1                    // ASC, null xuống cuối
  return a.registration_number - b.registration_number
})
```

## 14. Filter persistence — bắt buộc mọi list page
Mọi filter state (search, date, dropdown…) lưu `useWmsFilterStore` (`frontend/src/stores/wmsFilterStore.ts`) — KHÔNG `useState` thuần (mất khi navigate). Thêm interface + setter, key theo module (`inbound`, `outbound`, `inventory`…). Density `localStorage['<module>_density']`; cột `'<module>_col_widths'`.
- **Nhớ filter theo TỪNG USER — tự động, KHÔNG cần code thêm:** `scopedPersist.ts` (import side-effect ở `main.tsx`) gắn key persist theo `user.id` (`wms-filters-v10:<uid>` + `wms-saved-views:<uid>`); đổi user → reset default rồi nạp filter riêng của user đó. ⇒ Field mới chỉ cần khai trong slice của `wmsFilterStore` là **tự được nhớ riêng từng user**. Đừng tự gắn `localStorage`/`useState` cho filter (sẽ dùng chung giữa các user). Mỗi field thêm phải có default trong `initialFilters()` (để reset khi đổi user) — vd `inbound` dùng `INBOUND_DEFAULT`.

## 15. Trang Detail nghiệp vụ (Chuẩn 70:30 — Hiến pháp UI v2)
- Đóng khung card như list (KHÔNG `overflow-hidden`). Header **kế thừa màu** `statusText(<module>Key(r))` trên mã/tiêu đề.
- **Tỷ lệ 70:30:** Phần đầu trang (mã, `FactGrid` 1 hàng thông số, cảnh báo, dải bước, `SummaryBand`) tối đa **30%** chiều cao vùng làm việc; bảng làm việc chính chiếm tối thiểu **70%** (`flex-1 min-h-0 overflow-auto pb-20 lg:pb-4`). Trên điện thoại dùng `SummaryBand mobilePairs`, `ActionCluster mobilePrimaryOnly`, và 1 dòng tóm tắt thông số bấm mở.
- Mỗi khối phụ dưới bảng chính dùng **`CollapseSection defaultOpen={false}`** với số tóm tắt trên thanh tiêu đề; khối cốt lõi dùng **section-band** (`bg-slate-100 border-b` + accent `bg-sky-500` + tiêu đề IN HOA).
- **Làm nhiều bản ghi một lúc** (chuyến xuất, phiếu nhập, mẻ chế biến): 🔖 cạnh mã + dải tab "Đang làm:" dùng chung `PinnedTabsBar` / `PinnedTab` (`components/shared/PinnedTabs.tsx`). Không tự vẽ dải "Đang làm" riêng.
- **Lưới số trên điện thoại** (`MobileNumHead` / `MobileNumRow`): số của một dòng luôn CÙNG một hàng.
- Mẫu chuẩn: `ProductionBatchDetail.tsx` và `InboundDetail.tsx`.

## 16. Detail Sheet (right slide-in) — CHỈ cho masterdata xem nhanh
(Detail nghiệp vụ dùng trang carded ở mục 15, KHÔNG dùng Sheet này.) Click row → Sheet trượt phải; click lại → đóng. `<SheetContent side="right" className="w-80 sm:w-96 p-0 flex flex-col">`. Helper `DRow` (label `w-28 shrink-0 text-slate-400` + value). Cell action phải `onClick={e => e.stopPropagation()}`.

## 17. Dropdown / dialog — bẫy hay gặp
- Dropdown trong table cell bị che: wrapper ngoài table **không** `overflow-hidden`.
- Table trong dialog bị cắt: wrapper `overflow-x-auto border rounded-lg` + table `min-w-max`.
- **⭐ Dropdown/popover MỞ RA BỊ CHE trong Dialog (lỗi HAY GẶP — gốc rễ):** base `DialogContent` (shadcn) có sẵn **`max-h-[calc(100dvh-2rem)] overflow-y-auto` + `translate` (transform)**. `overflow` cắt mọi con `absolute`; `transform` khiến cả con `position:fixed` ĐẶT BÊN TRONG cũng bị cắt (transform tạo containing-block cho fixed). ⇒ panel `absolute`/`fixed` nằm trong DialogContent **chắc chắn bị che**, KHÔNG cứu được bằng `bottom-full`/`z-index`.
  - **Trong form panel / Sheet / Dialog modal: dùng `usePopoverAnchor` (portal VÀO node dialog, `anchor.target` + `anchor.style`)** — cách `SingleSelect`, `WarehouseSingleSelect`, `WarehouseMultiSelect`, `FormSheet` đang dùng; xem `docs/rules/ui.md`. Cách portal ra body dưới đây là cách cũ (`MultiSelectFilter` còn dùng); dropdown mới trong form đi theo `usePopoverAnchor`.
  - **CÁCH CŨ: render panel qua `createPortal(panel, document.body)` + `position:fixed` tính theo `trigger.getBoundingClientRect()`** (thoát mọi overflow/transform). Mẫu chuẩn: `components/shared/MultiSelectFilter.tsx` (đã portal hoá). Hoặc dùng Radix Popover/Select (tự portal).
  - Khi portal trong **modal Dialog (Radix)**: panel ở body = "ngoài" content → (a) **`pointer-events-auto` trên panel BẮT BUỘC** — Radix modal set `pointer-events:none` lên `<body>` (vô hiệu mọi thứ ngoài dialog), panel portal kế thừa `none` ⇒ **HIỆN nhưng KHÔNG bấm được** (triệu chứng dễ nhầm là "bị che"); (b) `onPointerDown={e=>e.stopPropagation()}` để Radix DismissableLayer KHÔNG đóng dialog; (c) `z-[60]` (> dialog z-50) để nổi trên content; (d) outside-click tự check cả `triggerRef` lẫn `panelRef` (panel không còn là con của trigger); (e) recompute vị trí khi `scroll`(capture)/`resize`; (f) **ô search có `autoFocus` sẽ bị Radix focus-trap GIẬT** → trong dialog dùng `searchable={false}` (hoặc danh sách ít). 
  - **Bài học: KHÔNG tự cuộn (overflow) bao quanh form chứa dropdown rồi mong dropdown nổi — overflow/transform của container LUÔN cắt. Dropdown phải portal ra body.**
- **⭐ Vùng IN tem (`.pl-print-area` / `.lc-print-area`) — CÙNG gốc, lộ ở bản in (C120, 18/11):** đặt trong FormSheet / Dialog thì CSS in `left:0; top:0` tính từ KHUNG ⇒ bản in lệch phải, cắt cột tem, mất trang. Luôn dùng `<PrintArea>` (`components/shared/PrintArea.tsx`, portal vào `<body>`, giấu ngoài màn bằng `position:fixed` — `absolute` ở body làm trang dài ra) và `printWhenReady(n)` thay `setTimeout(() => window.print(), …)`. Ratchet `print_area_outside_portal` (baseline 0).

## 17b. Nút icon inline trong cell (chuẩn kích thước — dùng chung mọi module)
Nút thao tác nhanh trong cell (vd QR "Thêm pallet", icon nhỏ): **icon `h-3.5 w-3.5`** + nút `px-1.5 py-1 rounded` (đủ to cân đối, dễ bấm trên tablet). KHÔNG dùng `h-2.5`/`px-1 py-0.5` (quá nhỏ). Nút phải `onClick={e => e.stopPropagation()}` (hoặc handler tự stopPropagation) để không kích hoạt click-row. Nút mở luồng quét QR ngay trên list → mở **overlay/popup** (vd `InboundScanSheetById`), KHÔNG điều hướng sang trang chi tiết (giữ nguyên giao diện danh sách).

## 17c. Nút action toolbar/header = ActionCluster (chuẩn toàn app — user chốt 10/07)
**MỌI cụm nút action** ở toolbar list page, header trang detail, pane detail, thanh bulk-action → dùng `<ActionCluster items={ActionItem[]}/>` từ `@/components/shared/ActionBtn` (KHÔNG tự viết `<Button>` rời cho action). Mẫu: toolbar `Outbound.tsx` (items inline + `satisfies ActionItem`), header `OutboundDetail.tsx` (`const actionItems: ActionItem[]` build bằng if+push theo điều kiện).
- Component tự render 2 chế độ: **desktop** = inline h-7 đồng bộ (primary icon+nhãn, phụ icon-only + tooltip Radix, disabled vẫn có tooltip); **mobile** = primary icon+CHỮ h-9, TOÀN BỘ nút phụ gom **1 menu ⋮ ghim cố định mép phải** (`w-full` + `ml-auto` — vị trí không xê dịch theo công đoạn), dòng menu = icon + nhãn, item disabled hiện `tip` làm lý do.
- `ActionItem`: `key/icon/label(≤3 từ)/tip(mô tả đầy đủ)/onClick/primary(tối đa 1-2 mỗi cụm)/variant/className(chỉ MÀU — 'border-red-200 text-red-600…', KHÔNG size)/disabled/busy/danger(dòng menu đỏ — Xóa/Hủy)/mobileHidden(việc thuần PC: Upload/Export Excel, In)`.
- Nút quét QR = chủ lực mobile → primary, KHÔNG BAO GIỜ mobileHidden. Hàng chứa cụm phải `flex-wrap` (cụm xuống dòng thay vì bị cắt trên màn hẹp).
- **1 cỡ control toolbar**: mobile `h-9` / desktop `h-7` — SearchInput, nút Lọc (`FilterSheetButton`), `SavedViews`, density đã theo; component toolbar MỚI phải dùng cặp `h-9 sm:h-7`.
- Chip/nút inline trong cell bảng vẫn theo mục 17b (KHÔNG đưa vào ActionCluster); nút footer form/dialog (Lưu/Hủy) không thuộc chuẩn này.
- **VẬN HÀNH ngoài ⋮, QUẢN TRỊ trong ⋮ (user chốt 18/11: "cái nào liên quan tới vận hành đưa ra ngoài theo tuần tự công việc, cái nào liên quan tới quản trị (sửa, đóng, duplicate…) thì để trong 3 chấm — áp nguyên tắc này cho các tình huống tương tự"):** trang chi tiết của một việc có trình tự (mẻ, chuyến xuất, phiếu nhập, lệnh fill, nhặt lẻ…) gắn cờ cho TỪNG nút:
  - `ops: true` — bước công việc + nút xem phục vụ việc đang làm (Duyệt, Quét, Bắt đầu phiếu, In tem, Nạp, Xác nhận nhanh, Xem pallet / Xem tem đã cấp): luôn NGOÀI ⋮ ở mọi cỡ màn, có CHỮ; đẩy vào mảng ĐÚNG thứ tự công việc (cụm điện thoại tự xuống dòng, không tràn). Nút chính (`primary`, nền màu) = bước đang tới.
  - `admin: true` — sửa · đóng / chốt · nhân bản · huỷ · gỡ / bỏ duyệt / bỏ hoàn thành · bỏ qua cổng / cân · tạm dừng: luôn TRONG ⋮ ở mọi cỡ màn (máy tính cũng có ⋮ cuối cụm).
  - không gắn = như cũ (máy tính nút icon + tooltip, điện thoại vào ⋮) — dành cho công cụ phụ (In phiếu, Xếp xe 3D, Quy định date, Xuất Excel).
  - Nút vận hành đang bị chặn bởi bước trước thì KHÔNG để ngoài dạng khoá (điện thoại không đọc được lý do) — bỏ `ops` để nó vào ⋮ kèm `tip` lý do (mẫu "Nạp BTP vào bồn" ở `ProductionBatchDetail`). Nút mở / thu cả bảng nên đặt ở thanh tiêu đề của khối bảng đó (mẫu "Xem tem đã cấp" ở thanh NGUYÊN LIỆU CỦA MẺ).
  - Đã áp: trang mẻ (đủ), Xuất kho chi tiết, Nhặt lẻ chi tiết (Xem pallet), Nhập kho chi tiết (Hủy phiếu · Gỡ hoàn thành), Fill hàng (Chốt ngày · Hủy lệnh). Trang mới / trang đang sửa phải phân loại như vậy.

## 18. Phân quyền + loading (bắt buộc mọi nút action)
- Mọi nút gọi API write bọc `can(perms, 'module', 'action')` (mỗi action = 1 permission riêng, không gộp `manage`). `perms` từ `useAuthStore(s => s.user)`.
- Mọi button gọi API: `disabled={saving}` + text phản hồi. Bulk action chạy song song `Promise.all(ids.map(...))`. Lỗi API: banner đỏ inline (không chỉ console).

## 19. Responsive bắt buộc — test PC + Tablet + Phone
Popover/sheet không tràn màn 360px; toolbar co giãn (search `flex-1`, nhãn phụ `hidden sm:inline`).

## 19b. Máy tính ≥ 1280: CÙNG MỘT BỐ CỤC ở mọi cỡ màn (user chốt 14/10, lớp C81 — "yêu cầu của toàn app")
Màn 24" và màn 1280 phải thấy cùng các hàng, cùng thứ tự; chỉ bề rộng phần co giãn khác nhau.
- Hàng đầu trang / thanh công cụ / hàng chip lọc / chân bảng có `flex-wrap` ⇒ PHẢI kèm `xl:flex-nowrap`. Phần tử nào ở hàng nào là do CODE đặt (tách hàng bằng `<div>` riêng), không để bề rộng màn quyết.
- Màn rộng: phần `flex-1` (ô tìm, dải chỉ số) rộng ra. Màn hẹp: chọn MỘT phần được co (`min-w-0` + `truncate` + `title` đủ chữ); con số không bao giờ cắt. Hết chỗ co ⇒ cuộn ngang có mép mờ (`useEdgeFade`, ẩn thanh cuộn, lăn chuột dọc = cuộn ngang). Hàng chứa popover `absolute` (FilterBar) KHÔNG được cuộn — chỉ co.
- Thông tin dài theo dữ liệu (tỷ trọng, danh sách theo loại) ⇒ MỘT ô bấm mở chi tiết (`DropdownMenu` nội dung bảng), không trải ngang bắt cuộn.
- Dưới 1280 vẫn wrap như cũ (máy tính bảng / điện thoại — mục 19 + luật hàng nút ở `docs/rules/ui.md`).
- **Đo trước khi báo xong:** `PLAYWRIGHT_DIR=… node scripts/qa/ui-layout-sync.mjs <đường-dẫn>` — 1280 / 1536 / 1920 phải cùng số hàng + cùng đỉnh bảng. Bộ đo chỉ thấy trạng thái mặc định; màn có trạng thái sâu (chọn kho, mở kế hoạch, có lọc) thì tự đo thêm ở đúng trạng thái đó.
- **Điện thoại + form (29/10, lớp C4):** `PLAYWRIGHT_DIR=… node scripts/qa/ui-mobile-sweep.mjs <đường-dẫn>` — 1280 / 390 / 360 giả lập cảm ứng, tự mở các form Tạo / Thêm của trang (chặn lệnh ghi), đo đè nhau · nút bị che / ra ngoài màn · chữ bẻ dọc / cụt / thò. Khuôn hay gặp: phần tử có sàn 44 px (`min-h-11`, `.touch-target`) đặt trong khung `h-7/h-8` cố định ⇒ thò xuống đè ô dưới; khung `flex-1 min-h-0` đứng cạnh khung không co ⇒ màn thấp ép về 0, nội dung tràn đè khung bên.

## 20. Hiến pháp UI 24/08 — đồng bộ + mobile density (user chốt, áp khi tạo/sửa BẤT KỲ trang nào)
- **Badge trạng thái = `StatusBadge`** (`components/shared/StatusBadge.tsx`) — tone theo NGỮ NGHĨA: green=hoạt động/OK · blue=hoàn thành · amber=đang chạy/dở · red=chặn/tạm dừng/lỗi · slate=chờ/trung tính · purple=phân loại đặc thù. KHÔNG tự chế `bg-*-100 text-*-700`, KHÔNG Badge nền đặc kiểu button cho trạng thái, KHÔNG trộn outline/filled tùy hứng.
- **SummaryBand**: component tự lo mobile lưới 3 cột — nhãn tile phải ĐỌC ĐƯỢC ĐẦY ĐỦ trên 390px (hết cảnh "SL (QUY Đ…"). Đặt nhãn ngắn từ đầu, có `tip` giải nghĩa.
- **Toolbar mobile ≤ 2 hàng**: tiêu đề trang `hidden sm:inline` (bottom-nav đã báo đang ở trang nào); dòng meta phụ (dòng ngày…) `hidden sm:block`. Mục tiêu đo được: **dòng dữ liệu đầu tiên xuất hiện ≤ ~300px** từ mép trên ở 390px.
- **Thứ tự cột: cột NGHIỆP VỤ đứng trước, cột thường-rỗng (mã phụ, ship-to, địa chỉ, ghi chú) ra sau** — phone thấy thông tin chính không phải kéo ngang (mẫu: bảng Kho WMSSettings 24/08).
- **Khối PHỤ trang detail = `CollapseSection`** (`components/shared/CollapseSection.tsx` — mobile thu gọn mặc định, desktop mở). KHÔNG áp cho khối cốt lõi (band, bảng dòng hàng); bảng dòng hàng luôn mở + scroll NGANG, **TUYỆT ĐỐI không mở/đóng từng row theo chiều dọc** (user chốt 24/08 — đơn nhiều mã sẽ thành scroll dọc dài).
- **Mã ĐỊNH DANH (Số xe/mã phiếu/mã hàng/tem pallet/mã vị trí) ở HEADER detail & màn quét KHÔNG được truncate** (user bắt 24/08 "Số đơn bị che dưới dạng …"): mobile cho XUỐNG DÒNG hiện đủ — `text-xs sm:text-sm leading-tight break-all whitespace-normal sm:truncate min-w-0`; tem pallet còn phân biệt nhau ở ĐUÔI (STT) nên che đuôi = 2 tem nhìn như một. `truncate` chỉ dành cho CELL bảng (kéo giãn cột + `title` tooltip).

## 21. Form CẤU HÌNH = khuôn AppSheet (user chốt 24/08 — áp MỌI form setting/config)
Dùng `SettingsGroup` + `SettingRow` (`components/shared/SettingRow.tsx`), KHÔNG tự chế khung:
- **SettingsGroup** = band tiêu đề (vạch accent sky + IN HOA đậm `text-sky-900`) + các row ngăn `divide-y`.
- **SettingRow** = tên **ĐẬM** + tối đa **1 dòng diễn giải xám ngắn (≤ 60 ký tự)** nói hệ quả (chi tiết dài hơn đưa vào `SettingRow.tip` ⓘ, không lặp cùng ý ở cả hai chỗ); control GỌN (Switch/chip/ô số) đứng **bên phải CÙNG HÀNG** qua prop `control`; control RỘNG (`SingleSelect`/input dài, cao đồng bộ `h-11 sm:h-9`) đứng dưới diễn giải qua `children`. Chip phụ (vd "Bắt buộc") phải nằm CÙNG HÀNG với setting của nó, không rớt xuống dòng riêng.
- **Boolean = `Switch`** (ui/switch), không dùng checkbox thô trong form cấu hình; `htmlFor` để tên bấm được.
- Nhóm xếp **lưới nhiều cột cân đối** (`xl:grid-cols-2` chẵn nhóm) — KHÔNG để cột mồ côi/lỗ trống lớn.
Mẫu: `StrategyFields.tsx` + form Kho `WMSSettings.tsx` (24/08).

## 22. MODULE MỚI phải trông như app cũ — 8 chỗ hay lệch (user 25/09: "nút action khác các giao diện khác")
Đo 25/09 trên 38 trang menu bằng cùng một bộ tiêu chí: Điều vận · Cước (23–24/09) lệch ở ĐÚNG những chỗ dưới đây dù mục 17c có từ 10/07 ⇒ ba chỗ đếm được đã thành ratchet (lớp **C40**). Trước khi báo xong một màn MỚI: **chụp nó cạnh một màn chuẩn cùng loại** ở 1280 + 390 (Xuất kho cho list nghiệp vụ, Khách hàng cho danh mục, Cài đặt TMS cho trang có tab) và soi từng dòng dưới đây.
1. **Một cụm = MỘT nút chính**, `variant: 'default'` (xanh `blue-600` — số đông của app, CTA theo mục 0). **Không** `className: 'bg-green-600…'` tự chế màu (ratchet `action_item_custom_fill`). Nút chính = **việc kế tiếp** của trạng thái hiện tại (có nháp ⇒ "Xác nhận" chính, "Lập lại" lùi thành nút phụ icon + tooltip / menu ⋮).
2. **Xác nhận/nhập lý do = `useConfirmDialog()`** (`components/shared/ConfirmDialog.tsx` — `await ask({title, body, danger, input})`, `null` = huỷ). **Cấm `window.confirm/alert/prompt`** (ratchet `native_browser_dialog`): khung xám không theo app, và trình duyệt cho tích "chặn hộp thoại" ⇒ `confirm()` trả `false` âm thầm, nút bấm không làm gì.
3. **Tab nằm CÙNG HÀNG TIÊU ĐỀ** (khuôn `TMSSettings`: `<Tabs>` bọc hàng tiêu đề + `TabsList`, toolbar tìm/lọc/thao tác ở hàng dưới, FilterBar hàng dưới nữa). Không đặt tab dưới FilterBar.
4. **Bảng nghiệp vụ trong `pages/` = `ResizableTable`** (hoặc `table-fixed` + `useColumnResize`), ô đầu `sticky left-0 z-10 bg-white`; cột thao tác cuối khai `stickyRight: true` trong `RtColDef` (tiêu đề ghim theo) + ô `sticky right-0 z-10 bg-white`. Ratchet `list_table_not_resizable`.
5. **Chân bảng = `ListFooter`** kể cả bảng không phân trang (`options={[]}` ⇒ ẩn ô Dòng/trang), không tự chế `<div>` đếm dòng.
6. **Nút trên toolbar/header đi qua `ActionCluster`**, không `<Button>` thô. Sàn điểm chạm 44 px (`.touch-target`) nay CHỈ áp cho `pointer: coarse` (25/09) — trước đó mọi `<Button className="h-7">` trên PC cao 44 px (Up ZSD02 / VL06O / KH điều vận).
7. **Đường dẫn đầu trang TỰ CÓ** khi trang nằm trong `config/navigation.ts` (`navTrail()` — nhóm › nhóm chức năng › trang, trang chi tiết khớp tiền tố). Trang ngoài menu mới khai `OFF_MENU` trong `Header.tsx`. Đừng dựng lại bảng đường dẫn chép tay.
9. **FORM nghiệp vụ trong `FormSheet` — control theo khuôn form "Tạo phiếu nhập kho" (`Inbound.tsx`)** (user 26/10: "sai format — checkbox, search…", màn Nhập hàng trả về / khối NPP): chọn 1 trong 2–3 cách = **thanh chia nửa** `flex rounded-lg border overflow-hidden` + nút `flex-1` (`bg-blue-600 text-white` khi chọn) đứng ĐẦU form — không viên tròn tự chế màu · ô tìm = **`SearchInput`** (có sẵn nút quét), không ghép `Input` + icon · ghi chú một dòng = `Input h-8 text-xs` placeholder "Tuỳ chọn" · nhãn `Label text-xs` + `*` đỏ · tiêu đề form / tiêu đề trang CHỈ CHỮ (không icon màu; tiêu đề list `hidden sm:inline text-sm font-semibold text-slate-700`) · loại / dạng trên dòng bảng = `StatusBadge`, màu dòng = `rowText` · **sửa dữ liệu ở header trang detail = NÚT mở `FormSheet`**, không nhét select / input inline vào header (trên 390 px các ô đè nhau). List page mới phải có đủ SavedViews + nút mật độ như trang mẫu cùng nhóm.
8. **Điện thoại ≤ 2 hàng chrome trước dữ liệu** (mục 20): dải chip/switch nhiều lựa chọn dùng `overflow-x-auto sm:flex-wrap [&>*]:shrink-0` (một hàng cuộn ngang) thay vì wrap 3 hàng; dòng meta dài `hidden sm:inline`. Màn làm việc theo NGỮ CẢNH (kho × ngày như Điều vận) được đặt ô chọn Kho/Ngày trên toolbar — nhưng Kho + Ngày CHUNG một hàng trên điện thoại.

## Checklist tạo/sửa list page (Manhattan)
- [ ] Card trên canvas xám (`sm:p-3` + panel trắng bo góc, KHÔNG `overflow-hidden`)
- [ ] Toolbar (Search + FilterSheetButton + SavedViews + density + action) + FilterBar (hàng 2, `defs`) + SummaryBand
- [ ] (List phân trang) `PagerNav` + `ListFooter` dùng chung · mọi filter reset `page: 1` · tổng/tìm/sort ở SERVER · ô "Trang x/y" trong SummaryBand
- [ ] Filter ngày = `daterange`; sentinel `'__all__'`; state → `useWmsFilterStore`
- [ ] Container `overflow-auto` duy nhất (KHÔNG bọc thêm `overflow-x-auto`)
- [ ] Bảng nghiệp vụ: `table-fixed` + `useColumnResize` + colgroup + kẻ cột + tay kéo + cột đầu sticky-left
- [ ] Header `text-[9px]…`; Cell `text-[10px]…`; **whitespace-nowrap mọi cell**; không ẩn cột mobile
- [ ] Row màu `rowText(xxxKey(item))` (chữ, không fill); cell KHÔNG override màu; chỉ tô khi cảnh báo semantic
- [ ] Cột Status badge (pill) riêng; nhóm dòng đóng khung nếu có
- [ ] Cột Tạo/Sửa (masterdata); footer đếm `1–N / N`; cột action `stopPropagation`
- [ ] Nút action bọc `can(perms,…)` + `disabled={saving}`; lỗi banner đỏ inline
- [ ] (Tùy) Pane phải + Live Tiles nếu có ảnh/thao tác nhanh
- [ ] Detail: card + section-band + SummaryBand chung + header kế thừa màu trạng thái
- [ ] (Màn MỚI) mục 22: một nút chính màu chuẩn · `useConfirmDialog` · tab cạnh tiêu đề · `ResizableTable` · `ListFooter` · nút qua `ActionCluster` · có trong `navigation.ts` · chụp cạnh màn chuẩn 1280 + 390
- [ ] Test responsive PC/tablet/phone + (nếu có mutation) realtime 4 case
- [ ] `tsc --noEmit` + `npm run build` trước khi push
