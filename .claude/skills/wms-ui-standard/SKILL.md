---
name: wms-ui-standard
description: Nguồn sự thật về chuẩn UI/UX toàn app WMS (Hiến pháp UI v2). Nạp trước khi tạo, sửa, hoặc rà soát BẤT KỲ giao diện nào: trang danh sách (list/table), trang chi tiết (detail 70:30), form & hộp thoại (FormSheet/Dialog/ConfirmDialog), trang cài đặt (SettingsGroup), dashboard, thanh điều hướng, mobile 360px và bố cục máy tính ≥ 1280px. Thay thế hoàn toàn skill `table-format` và gom toàn bộ luật từ `docs/rules/ui.md`.
---

# Chuẩn UI/UX toàn app WMS (Nguồn sự thật duy nhất)

> **Mọi chuẩn giao diện nằm TẠI ĐÂY.** Đừng lặp lại ở nơi khác; khi đổi luật UI/UX thì chỉ sửa file này và giữ lưới máy ở `scripts/qa/09-static-gate.mjs` khớp theo.
> - Luồng phần cứng quét mã (camera, PDA wedge, âm thanh, định dạng QR): xem riêng skill `qr-scan-flow`.
> - Màn mẫu tham chiếu chuẩn: **List** = `frontend/src/pages/wms/Inbound.tsx` · **Detail 70:30** = `frontend/src/pages/wms/ProductionBatchDetail.tsx` & `InboundDetail.tsx` · **Form cấu hình** = `frontend/src/pages/wms/WMSSettings.tsx` & `StrategyFields.tsx`.

---

## 1. Hiến pháp UI v2 — Ngôn ngữ thiết kế & Nguyên tắc chất lượng

| Nguyên tố | Chuẩn bắt buộc toàn app |
|---|---|
| **Chế độ màu & Font** | **Light Mode duy nhất** (không bật nút Dark Mode trên Header, `uiStore.initTheme()` ép `light`). **Đúng 1 họ chữ `Inter`** toàn app (kể cả `.kpi-console` ở Dashboard & Giám sát vận hành; không nạp `Montserrat`). |
| **Bảng vai màu** | Shell tối `bg-slate-900` + accent điều hướng `sky-400/500` · Canvas vùng nội dung `bg-slate-100` · Card phẳng `bg-white rounded-xl border border-slate-200` · Dải chỉ số `SummaryBand` `bg-sky-800` · **1 màu CTA chính duy nhất** `bg-primary` (`blue-600`, kể cả thanh chọn chế độ đầu form và `--k-brand`). |
| **Trạng thái (`StatusBadge`)** | Bắt buộc dùng `<StatusBadge>` (`components/shared/StatusBadge.tsx`), cấm tự chế pill `bg-*-100 text-*-700`. Tone ngữ nghĩa cố định: **`blue` = Hoàn thành (`COMPLETED`)** · `green` = Hoạt động / OK / Đạt QA · `amber` = Đang chạy / Dở / Cảnh báo · `red` = Chặn / Lỗi / Tạm dừng / Huỷ · `slate` = Chờ / Nháp / Trung tính · `purple` = Phân loại đặc thù. |
| **Cỡ chữ chuẩn** | Trong bảng: Header `text-[10px]` · Cell `text-[11px]` (mật độ thoáng `text-xs`). Ngoài bảng: tối thiểu **`12px`** (`text-xs`). Badge: `text-[10px]`. |
| **Chuyển động & Nhịp tương tác (Motion)** | **Mọi chuyển động dùng 1 nhịp duy nhất (`ease-out`):** Chuyển trang `fade-in duration-150` (không nảy dọc `slide-in-from-bottom` tạo stacking context) · Mở Sheet/Dialog `duration-200`, đóng `duration-150` (không dùng `duration-500` nặng nề) · Backdrop thống nhất **`bg-slate-900/45`** (không `backdrop-blur-sm` gây tụt FPS trên mobile/PDA) · Nút bấm có `active:scale-[0.98] duration-150` · Hỗ trợ `@media (prefers-reduced-motion: reduce)`. |
| **Nguyên tắc chất lượng** | (1) **Kiểm component có sẵn trước khi dựng mới** (`components/shared/` và `components/ui/`) để không đẻ bản thứ hai. (2) **Tương phản rõ** trên cả nền sáng và nền tối (nút `✕`, chữ phụ, viền ô nhập). (3) **Không giật bố cục** (`placeholderData: keepPreviousData`, không đổi hàng control theo cỡ màn PC, chuyển tab trong cùng 1 form KHÔNG đóng sheet cũ rồi mở sheet mới). (4) **Không chữ giải thích thừa** trên màn làm việc — câu giải thích đưa vào `InfoTip` ⓘ. (5) **Lỗi API hiện băng đỏ inline** trong màn; nút gọi API phải `disabled={saving}` khi đang gửi. |

---

## 2. Điều hướng, Bối cảnh toàn cục & Bề mặt điện thoại

- **Menu 3 cấp (`frontend/src/config/navigation.ts`):** nhóm lớn → nhóm chức năng (`NavSection`, chỉ gom ở nhóm đủ đông như Kho WMS; nhóm ít giữ phẳng) → trang. Dùng chung `canSeeNavItem`/`visibleEntries` cho cả `Sidebar` lẫn `MobileNav`. Đường dẫn đầu trang (`navTrail()`) tự sinh từ `navigation.ts` (trang ngoài menu mới khai `OFF_MENU` trong `Header.tsx`).
- **Drawer `MobileNav` & Header mobile:**
  - `MobileNav` là `<Sheet>` controlled — **tự đóng khi đổi route** (`useEffect` theo `pathname`). Nút đóng `✕` sáng rõ trên nền `bg-slate-900`, kích thước ≥ `40×40 px`.
  - Tên app trong Header chỉ hiện từ `sm`; tiêu đề trang trong toolbar list dùng `hidden sm:inline` (điện thoại đã có tiêu đề/BottomNav).
- **Bề mặt điện thoại cấu hình được (`mobileSurface.ts` + `useMobileTabs`):**
  - Superadmin chọn trang/tab hiện trên mobile và thứ tự ≤ 6 ô `BottomNav` trong Cài đặt WMS → Hệ thống (`MobileSurfaceSettings.tsx`, đi chung nút Lưu duy nhất của tab).
  - Trang có tab mới **bắt buộc** khai vào `PAGE_TABS` và gọi `useMobileTabs(to, permTabs, current, setCurrent)` (gọi trước mọi `return` sớm).
  - `BottomNav` có `padding-bottom: env(safe-area-inset-bottom)` (`index.html` có `viewport-fit=cover`, `index.css` có `.safe-area-inset-bottom`).
- **Bối cảnh Kho / Loại kho toàn cục (`GlobalScopePicker` + `globalScopeStore.ts`):**
  - Phạm vi user chỉ có 1 kho ⇒ tự chọn kho đó, không hiện "Tất cả kho".
  - Trên mobile (`< sm`), `GlobalScopePicker` mở dạng **tấm trượt đáy** (backdrop + tay kéo + hàng `44px`) và **tắt `autoFocus`** trên cảm ứng (`pointer: coarse`).
  - Thêm slice filter mới có Kho hoặc Loại kho ⇒ **bắt buộc** đăng ký vào `sweepGlobalScope`. Form tạo mới khởi tạo mặc định từ `useGlobalScopeStore.getState()`.

---

## 3. Trang danh sách (List Page) & Bảng dữ liệu

### 3.1 Khung trang chuẩn = Card trên canvas xám
```tsx
<div className="flex flex-col h-full sm:p-3">
  <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
    <div className="border-b bg-white px-3 py-1.5 space-y-1 sm:py-2 sm:space-y-1.5 shrink-0 sm:rounded-t-xl">
      {/* Hàng 1: Tiêu đề (hidden sm:inline) · SearchInput (flex-1) · FilterSheetButton (sm:hidden) · SavedViews · Density (hidden sm:inline-flex) · ActionCluster mobileInline */}
      {/* Hàng 2 (hidden sm:flex): <FilterBar defs={...} /> */}
    </div>
    <SummaryBand tiles={[...]} />
    <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
      {/* ResizableTable + PagerNav */}
    </div>
    <ListFooter ... />
  </div>
</div>
```
- **CẤM `overflow-hidden` trên card ngoài** (cắt popover `FilterBar` và dropdown trong cell).
- **MỘT `overflow-auto` duy nhất** bao bảng (không bọc thêm `overflow-x-auto` quanh `<Table>` — sẽ làm hỏng `sticky` header).
- **Mobile 2 hàng chủ đích:** bọc cụm `SavedViews` → `ActionCluster mobileInline` trong `<div className="flex items-center gap-1.5 flex-wrap w-full min-w-0 sm:contents">` để hàng 1 gọn, dòng dữ liệu đầu tiên hiện ở ≤ `300px` trên 390px.
- **Tab trên trang nhiều tab:** đặt `<TabsList>` **cùng hàng tiêu đề** (khuôn `TMSSettings`), cuộn ngang 1 hàng trên mobile (`min-h-10 sm:min-h-9`, không rớt 2 hàng, không `justify-center` gây chặn cuộn — ratchet `tablist_center_blocks_scroll`).

### 3.2 Bộ lọc (`FilterBar`), `SavedViews` & Lưu trạng thái (`useWmsFilterStore`)
- Khai báo `defs: FilterDef[]` (`multi` | `single` | `daterange` | `text`) qua `@/components/shared/FilterBar` (mobile tự gom thành `<FilterSheetButton>` — ratchet `filterbar_without_sheetbutton`). Không tự viết dropdown filter rời.
- Filter ngày luôn dùng `daterange` (Từ–Đến). Sentinel "tất cả" là `'__all__'` (không dùng `''`).
- Mọi filter + `page`/`pageSize` lưu trong `useWmsFilterStore` (`scopedPersist` tự tách theo `user.id`), khai mặc định trong `initialFilters()`. Mọi thao tác đổi filter/tìm/áp `SavedViews` phải reset `page: 1`.
- Chuyển mật độ dòng lưu `localStorage['<module>_density']` (dòng thoáng: `[&_td]:py-2.5 text-xs`).

### 3.3 Bảng dữ liệu (`ResizableTable` / `useColumnResize`)
- **Bảng nghiệp vụ trong `pages/`:** dùng `ResizableTable` (hoặc `table-fixed` + `useColumnResize('<module>_col_widths', defaults)` + `<colgroup>` + kẻ cột dọc `border-r`). Ratchet `list_table_not_resizable`.
- **Sticky:** header `sticky top-0 z-10 bg-slate-50` (**không** đặt `relative` trực tiếp lên `<TableHead>` — ratchet `tablehead_relative_kills_sticky`, đặt `relative` vào span con); cột đầu `sticky left-0` có nền đặc; cột nút cuối dùng `stickyRight: true` + `sticky right-0 z-10 bg-white`.
- **Không wrap & không giấu cột:** mọi `<TableHead>`/`<TableCell>` bắt buộc `whitespace-nowrap` (chữ dài dùng `truncate max-w-[Npx]` + `title`). **Cấm `hidden sm/md/lg/xl:table-cell`** (ratchet `responsive_hidden_table_col`) — trên mobile giữ đủ cột, cuộn ngang, xếp cột nghiệp vụ lên trước, cột hay rỗng ra sau.
- **Dòng trống / Đang tải trong bảng rộng:** bắt buộc dùng `<TableEmptyRow colSpan={n}>` (`sticky left-0 w-fit`) để không bị đẩy ra ngoài màn 360px (ratchet `empty_row_centered_in_wide_td`).
- **Màu row theo trạng thái (`@/lib/rowStatus`):** chỉ tô **màu chữ** qua `rowText(xxxKey(item))` (không fill nền row), **cell không override màu value** trừ cảnh báo semantic (`text-red-600`). Cột trạng thái luôn dùng `<StatusBadge>` song song với màu row.
- **Nhóm dòng / Bảng cây:** nhóm dòng dùng nền `bg-slate-50` + rãnh trống `h-2.5`; bảng cây (xe → đơn) đóng khung rõ (`border-t-2 border-t-slate-600`, dòng cha `bg-slate-50`, mã cha tô `bg-sky-700 text-white`, dòng con trắng, rãnh `bg-slate-100`).
- **Cột audit (Tạo / Sửa — bắt buộc với masterdata):** dòng 1 tên người (`text-[10px] text-slate-600`), dòng 2 ngày `formatTimestampDate(ts, true)` (`text-[9px] text-slate-400`). Tên hàng dùng `material?.short_name` (không dùng `custom_short_name`).

### 3.4 `SummaryBand`, Phân trang (`ListPager`) & Bảng dài (`WindowedRows`)
- **`SummaryBand` (`bg-sky-800`):** tổng số liệu gom vào đây; đặt nhãn ngắn đọc đủ trên 360/390px + `tip` giải nghĩa (tự hiện ⓘ bấm được trên mobile). List đã phân trang **phải** lấy tổng từ API summary SQL (cùng `WHERE`), kèm ô `Trang ${page}/${totalPages}`.
- **Phân trang chuẩn duy nhất (`@/components/shared/ListPager`):** `<PagerNav>` ngay sau `</Table>` trong vùng cuộn + `<ListFooter>` dính đáy card (kể cả bảng không phân trang với `options={[]}`). Mức trang: `50/100/200/500/1000`. Khi phân trang server, đồng thời đẩy **tổng · tìm kiếm · sắp xếp** xuống server và dùng `placeholderData: keepPreviousData`.
- **Bảng không phân trang nhưng nhiều dòng:** vẽ thân bảng qua `<WindowedRows>` (dòng cao đều nhờ `whitespace-nowrap`).

---

## 4. Trang chi tiết nghiệp vụ (Detail Page 70:30)

- **Tỷ lệ 70:30:** phần đầu trang (mã + `FactGrid` 1 hàng thông số + cảnh báo + dải bước + `SummaryBand`) tối đa **30%** chiều cao vùng làm việc; bảng nghiệp vụ chính chiếm ít nhất **70%** (`flex-1 min-h-0 overflow-auto pb-20 lg:pb-4`).
- **Header & Mã định danh:** tiêu đề kế thừa màu `statusText(<module>Key(r))`. **Mã định danh** (mã phiếu, số xe, mã hàng, tem pallet, mã vị trí) ở header detail & màn quét **không được `truncate` trên mobile** — cho xuống dòng (`text-xs sm:text-sm leading-tight break-all whitespace-normal sm:truncate min-w-0`).
- **Component bắt buộc cho trang detail:**
  - `FactGrid` (`components/shared/FactGrid.tsx`): 1 hàng thông số phẳng (mobile là 1 dòng tóm tắt bấm mở); audit/ghi chú đưa vào `InfoTip` ⓘ cạnh mã.
  - `SummaryBand mobilePairs`: dải chỉ số gọn 1–2 dòng trên mobile.
  - `ActionCluster` với cờ `ops` / `admin` (mục 6) và `mobilePrimaryOnly` khi cần.
  - `PinnedTabsBar` / `PinnedTab` (`components/shared/PinnedTabs.tsx`): cho luồng làm nhiều bản ghi song song (không tự vẽ dải "Đang làm").
  - `CollapseSection defaultOpen={false}`: cho khối phụ dưới bảng chính (tiêu đề có số tóm tắt); bảng dòng hàng chính **luôn mở**, tuyệt đối không gập từng row theo chiều dọc.
  - **Nhắc lệch / thiếu của TỪNG DÒNG nằm ngay trên dòng đó** (số gợi ý + nút xử lý trong ô, bản ghi còn thiếu là một dòng mờ cuối bảng) cộng một nút đếm trên dòng tiêu đề bảng, bấm thì lọc còn các dòng đó. Không dựng khung nhắc riêng trên bảng: ở điện thoại nó ăn mất gần ba dòng dữ liệu (mẫu: cặp tỷ lệ ở `ProductionBatchDetail.tsx`, `RatioNotes.tsx`).
  - **Số app tính hộ thì gợi ý, không tự điền:** ô để trống + nút lấy số cạnh ô, người dùng bấm mới ghi.
  - Sửa dữ liệu ở header detail = **nút mở `FormSheet`**, không nhét select/input inline vào header.
- **Panel xem chi tiết trượt phải = `<DetailSheet>` (`components/shared/DetailSheet.tsx`):** bắt buộc dùng thay cho `<SheetContent>` thô hay `<Dialog>` cho mọi detail xem nhanh (danh mục, lượt xe, dòng SAP, bồn, hồ sơ truy xuất, việc cần làm). Chỉ đúng **3 bậc rộng khớp `FormSheet`**: `size="sm"` (`512px`) · `size="md"` (`672px`, có bảng mini) · `size="lg"` (`896px`, nhiều bảng như Truy xuất lô). Cùng header cố định, nút `✕` `40×40/32×32`, và nhịp trượt `200ms/150ms`. Ratchet `raw_detail_sheet` (baseline 0).

---

## 5. Form, Hộp thoại & Cài đặt

### 5.1 Khung Form (`FormSheet`) & Control đồng bộ
- **4 bậc rộng duy nhất (`size` prop — cấm truyền `widthClass=` tự chế, ratchet `formsheet_custom_width` baseline 0):**
  - `size="sm"` (`sm:max-w-lg`, **512px**): form ngắn 1–2 cột.
  - `size="md"` (`sm:max-w-2xl`, **672px**): form trung bình 2 cột / bảng nhỏ.
  - `size="lg"` (`sm:max-w-4xl`, **896px**): form có bảng nhiều dòng/cột (Nhập NCC/Nhiều mã/Trả về, Định mức, Slotting).
  - `size="xl"` (`sm:max-w-6xl`, **1152px**): chỉ cho form lưới cài đặt rộng / bảng quy tắc (Kho, Loại kho, Khung giờ, DO SAP, Quy định date).
- **Chuyển tab / chế độ bên trong 1 form:** tất cả tab trong thanh chọn đầu form phải nằm **cùng 1 `FormSheet`** (mẫu `CreateOrderDialog` gồm cả `Nhập SX · Nhập NCC · Nhiều mã · Hàng trả về`) — **CẤM đóng sheet hiện tại rồi mở sheet khác** khi bấm tab (gây nhấp nháy kép và mất thanh tab quay lại). Nếu đổi bậc rộng giữa 2 tab (`md` ↔ `lg`), `SheetContent` tự co giãn mượt `transition-[transform,max-width] duration-200 ease-out`.
- Nút `✕` đóng ≥ `40×40 px` mobile / `32×32 px` PC (`sheet.tsx`, `dialog.tsx`).
- **Nút Quay lại** (điện thoại, trình duyệt) chỉ đóng lớp trên cùng, đã nhập dở thì hỏi; ✕, Hủy, Đóng, chạm ra ngoài và Esc cũng hỏi như vậy, nên form không tự viết câu hỏi riêng. Ô tìm / lọc / quét (`type=search` hoặc placeholder bắt đầu bằng Tìm, Lọc, Quét) không tính là đã nhập; hộp không cần hỏi thì gắn `data-back-plain`. Có sẵn trong mọi `Sheet` / `Dialog` (`lib/backStack.ts`); ô chọn tự chế thì gắn `data-form-value` vào nút hiển thị giá trị để được tính là "đã nhập". Đổi form thì chạy `ui-back-button.mjs`.
- **Chiều cao control thống nhất:** mọi `Input`, `SingleSelect`, `WarehouseSingleSelect`, `WarehouseMultiSelect`, `MultiSelectFilter` (`width="w-full"`), `QtyInput`, `LocationScanButton` và nút chân form đều dùng **`h-11 sm:h-9`** (44px mobile / 36px PC) — **không tự gán `h-7`/`h-8` lệch hàng** trong form.
- **Nhãn & Bắt buộc:** nhãn đặt **TRÊN ô** (`<Label className="text-xs">`), dấu bắt buộc `*` màu đỏ (`<span className="text-red-500">*</span>`). Nút chân form thống nhất `"Hủy"` (outline) + nút chính (`bg-primary`).
- **Thanh chọn chế độ đầu form** (2–4 lựa chọn, khuôn `Inbound.tsx`): `flex rounded-lg border overflow-hidden` + nút `flex-1` (`bg-primary text-white` khi chọn), nhãn ngắn để 1 dòng trên 360px.
- **Dropdown trong form:**
  - Dùng `SingleSelect` / `WarehouseSingleSelect` / `WarehouseMultiSelect` (có ô tìm, tắt `autoFocus` trên `pointer: coarse`). **Không dùng `<select>` gốc và hạn chế Radix `<Select>` thô trong form.**
  - Dropdown trong modal/sheet **bắt buộc portal vào node dialog** qua `usePopoverAnchor` (`anchor.target` + `anchor.style`), không portal ra `document.body` để không bị Radix `pointer-events:none` / focus-trap chặn.
- **Ô đặc thù:**
  - Chọn vị trí kho: luôn đặt `LocationScanButton` ngay cạnh ô chọn tay (ratchet `location_picker_without_scan`).
  - Ô ngày tạo/sửa: `min={TODAY()}` — "hôm nay" phải là **hàm**, không phải hằng module (ratchet `today_frozen_at_import`).
  - Ô tìm trong cài đặt không cần quét QR: dùng `<SearchInput noScan />`.
  - Ô kế thừa từ cấp cha (Khách ← Kênh · Loại kho ← Kho · Vị trí ← Loại kho): nhãn/placeholder/chú thích **phải in giá trị cha đang áp + tên cha** (`Theo kênh GT: 3`) theo cha đang chọn trong form (ratchet `inherit_label_without_value`).
- **Xác nhận / Nhập lý do:** bắt buộc dùng `useConfirmDialog()` hoặc `confirmDialog()` (`components/shared/ConfirmDialog.tsx`). **CẤM `window.confirm` / `alert` / `prompt`** (ratchet `native_browser_dialog`, baseline 0).
- **Vùng in tem:** luôn bọc trong `<PrintArea>` (portal vào `<body>`) + `printWhenReady(n)` (ratchet `print_area_outside_portal`).

### 5.2 Form cấu hình (AppSheet style) & Diễn giải (`InfoTip`)
- Dùng `SettingsGroup` (`area="XUẤT" | "NHẬP"`, xếp **XUẤT liền nhau rồi mới tới NHẬP** — ratchet `settings_area_interleaved`) + `SettingRow` (`components/shared/SettingRow.tsx`), xếp lưới cân đối `xl:grid-cols-2`.
- `SettingRow`: tên đậm + tối đa **1 dòng ngắn (≤ 60 ký tự)** nói hệ quả; chi tiết dài hơn đưa vào `SettingRow.tip` ⓘ (không lặp cùng ý). Boolean dùng `Switch`, control gọn ở prop `control` cùng hàng, control rộng ở `children`.
- Diễn giải trên màn làm việc đưa vào `InfoTip` ⓘ (desktop: tooltip nổi · `< sm`: tấm trượt đáy rộng hết màn, nút đóng 44px). `FormSheet.description` > 60 ký tự tự chuyển thành ⓘ cạnh tiêu đề. Chỉ in thẳng lỗi, cảnh báo có điều kiện (đỏ/vàng) và trạng thái trống (1 câu ngắn).
- Một tab cài đặt chỉ có **1 nút Lưu chung**; mọi state nháp mới phải nối vào `dirty`/`applyChanges` (ratchet `settings_draft_not_in_dirty`).

### 5.3 Phạm vi cài đặt: dùng chung hay riêng từng kho
Người sửa phải thấy ngay "sửa ở đây thì kho nào đổi theo". Cả app dùng một cách:
- **Một nhãn, hai loại** (`components/shared/ScopeBadge.tsx`): xám + quả địa cầu `Dùng chung mọi kho` · xanh + nhà kho `Riêng từng kho`, hoặc `Riêng: <tên kho>` khi đã biết kho mà cạnh đó không có ô chọn kho. Không tự viết chữ khác ("Chung", "Per kho", "Áp dụng toàn hệ thống").
- **Khai phạm vi ở `config/settingScopes.ts`** (khoá → loại + bảng DB), màn chỉ truyền khoá. `settingScopes.test.ts` đối chiếu với cột kho của bảng thật, và đỏ khi tab cài đặt mới chưa khai.
- **Chỗ đứng:** `<ScopeLead of="…" />` là phần tử đầu tiên của thanh công cụ trong tab (điện thoại: một dòng mỏng riêng). Tab trộn cả hai loại thì mỗi nhóm một nhãn qua `<SettingsGroup scope="…" scopeName={…}>`.
- **Mục có cả bản Chung lẫn bản kho** (Dòng xe, Mục tiêu KPI, Vận hành MES, Cặp tỷ lệ): mở ra là bản **Chung** trước, kho chọn ở ô lọc *Cấu hình* của `FilterBar` (mẫu `ProductionSettings.tsx`, `settingsLevel`). Ở bản kho, từng ô kế thừa có lựa chọn `Theo chung (<giá trị>)`; ô khai riêng có nhãn "riêng" và ghi giá trị Chung bên cạnh; bản Chung cho biết bao nhiêu kho đang khai riêng. Công tắc mới của MES khai theo cách này, không khai chỉ ở kho.
- **Mục chỉ có bản riêng từng kho mà chưa chọn kho:** hiện `<PickWarehouse>`; không tải, không đếm, không có nút Thêm, nút Lưu khoá. Lấy kho qua `settingsWarehouse(list, chosen)`: chỉ có một kho thì vào thẳng, nhiều kho thì bắt chọn. Không lấy kho đầu danh sách (màn xem / phân tích thì được).
- **Đang sửa dở mà đổi kho** (ô trên trang hoặc thanh trên): hỏi bằng `confirmDialog` trước, Hủy thì trả ô chọn về kho đang sửa (mẫu `ProductionSettings.tsx`).
- **Ai sửa được mục dùng chung:** chỉ người có phạm vi Toàn quốc; mục chung của Sản xuất thì người được giao đủ mọi kho chế biến cũng sửa được; danh mục nhập hằng ngày (ĐVVT / NCC, Xe) để mở. Khai ở `edit` trong `settingScopes.ts`. Màn hỏi `useSharedEdit()('<khoá>')` cùng với `can()` rồi ẩn nút, khoá ô; tab vẫn mở xem được, nhãn tự thêm "· chỉ xem" + ⓘ. Câu hướng dẫn nhắc tới nút đã ẩn thì ẩn theo. Route ghi gắn `sharedCompany` / `sharedKitchens` ngay sau `requirePerm` (luật: `docs/rules/rbac.md`).
- **Form trộn chung + riêng** (Loại kho, Vận hành MES): khoá từng ô của phần chung (không bọc `fieldset disabled`, sẽ khoá luôn ⓘ), phần riêng vẫn lưu được và không gọi cửa sửa của phần chung.
- **Ô khai khác mặc định cấp trên** (Loại kho ← Kho): `<OwnChip />`. Không đặt tên tab là "Chung" (dễ đọc thành "dùng chung mọi kho"): cài đặt chạy hằng ngày của một kho gọi là `Vận hành`.
- Đổi màn cài đặt thì chạy `ui-settings-scope.mjs`.

---

## 6. Thanh nút hành động (`ActionCluster`) & Chọn nhiều (`FloatingActionBar`)

- **Mọi cụm nút toolbar / header / pane** đi qua `<ActionCluster items={ActionItem[]} />` (`@/components/shared/ActionBtn`), không `<Button>` rời:
  - **1 cụm = tối đa 1 nút chính** (`primary: true, variant: 'default'` — màu `bg-primary`). Cấm tự tô màu nền khác (`action_item_custom_fill`, baseline 0).
  - Toolbar list dùng cặp chiều cao `h-9 sm:h-7` + `mobileInline`. Mọi nút write bọc `can(perms, module, action)`.
  - Nút quét QR là chủ lực mobile: `primary`, không bao giờ `mobileHidden`. Việc thuần PC (Upload/Export Excel, In) gắn `mobileHidden: true`.
  - **Quy tắc `ops` vs `admin` ở trang chi tiết có trình tự:**
    - `ops: true` (bước công việc + nút xem phục vụ việc đang làm): luôn ở **ngoài `⋮`** đúng thứ tự quy trình; nếu bị chặn bởi bước trước thì bỏ `ops` để vào `⋮` kèm `tip` lý do.
    - `admin: true` (sửa, đóng, nhân bản, huỷ, gỡ duyệt, tạm dừng): luôn nằm **trong `⋮`** ở mọi cỡ màn.
- **Nút icon inline trong cell bảng:** icon `h-3.5 w-3.5`, nút `px-1.5 py-1 rounded`, bắt buộc `e.stopPropagation()`.
- **Thanh thao tác chọn nhiều (`FloatingActionBar`):** lối **duy nhất** toàn app cho nút hiện theo `.size > 0` (ratchet `bulk_bar_inline_reflows_table`). Dùng `FLOATING_BTN` / `FLOATING_BTN_DANGER` (`h-10 sm:h-8`), vị trí mobile `bottom-[72px] lg:bottom-6`.

---

## 7. Đa màn hình: Desktop ≥ 1280 · Mobile 360px · Thẻ thiết bị

- **Desktop ≥ 1280 đồng bộ (1280 / 1536 / 1920 cùng số hàng & đỉnh bảng):**
  - Mọi hàng `flex-wrap` trên toolbar/chip/chân bảng phải kèm `xl:flex-nowrap`; thứ tự hàng do JSX tách bằng `<div>`, không để bề rộng quyết.
  - Chọn 1 phần co (`min-w-0 truncate` + `title`); con số không bao giờ cắt; hết chỗ co thì cuộn ngang mép mờ (`useEdgeFade`). Hàng chứa popover `absolute` (`FilterBar`) chỉ co, không cuộn.
  - Danh sách dài theo dữ liệu (tỷ trọng, ~27 dòng xe) gom vào 1 nút bấm xem chi tiết thay vì trải ngang.
- **Mobile 360px:**
  - Hàng flex co được chứa các nút `whitespace-nowrap` phải có `flex-wrap` / `overflow-x-auto` / `grid-cols-*` (ratchet `shrinking_flex_row_of_nowrap_chips`).
  - Không đặt sàn `min-h-11` / `.touch-target` bên trong hộp `h-7`/`h-8` cố định.
- **Thẻ thiết bị cố định (sơ đồ bồn, máy, ô kho):** số đo và mã không được cắt `…` — dùng `<FitText>` (`components/shared/FitText.tsx`), ngắt có kiểm soát bằng `'\u200B'` (ratchet `ellipsis_on_tank_card`).

---

## 8. Trang Báo cáo, Dashboard & Giám sát vận hành (Executive Reporting)

- **Thứ bậc thông tin (Executive Hierarchy):**
  1. **Dải ngoại lệ hành động được (nếu có bất thường):** đặt đầu màn (khuôn `AttentionStrip` ở `ControlTower.tsx` — hiển thị rõ số mục cần xử lý và bấm nhảy thẳng sang màn xử lý).
  2. **Tối đa 4 thẻ KPI cốt lõi không lặp số** (`StatCard` trong `components/wms/DashboardPanel.tsx`): mỗi thẻ trả lời 1 câu hỏi độc lập, kèm icon, badge ngưỡng cảnh báo (vd `⚠ 5 khu ≥80%`), thanh tiến độ mượt. Không nhân đôi cùng 1 chỉ số ở 2 thẻ cạnh nhau.
  3. **Khối vận hành trọng tâm & Biểu đồ hiện đại (`components/wms/KpiCharts.tsx`):**
     - **Cơ cấu tỷ trọng** → dùng `CategoryBreakdown` (Donut SVG tương tác rê chuột + bảng `%` + thanh phân bổ 100%); không dùng `Treemap` đơn sắc khi có nhóm chiếm áp đảo (>90%).
     - **Xếp hạng đóng góp** → dùng `RankBars` (`showShare` hiện `#1..N` + `%`).
     - **Sức chứa / Ngưỡng cảnh báo** → dùng `TickGauge` (tự đổi màu ngưỡng: xanh `<80%` · vàng `80–94%` · đỏ `≥95%`) + ẩn khu/dòng `0%` vào nút `"Hiện thêm N khu trống"`.
     - **Tiến độ / Luồng chính** → dùng `HeroPanel` (gradient `from-blue-600 to-indigo-700`) hoặc `FlowBars` (cột tương tác rê chuột).
     - **Báo cáo chi phí / phân bổ hai thành phần** → thanh xếp chồng ngang ngay dưới `SummaryBand` (khuôn `WarehouseCosts.tsx`).
  4. **Chi tiết phát sinh trước, rỗng gom gọn sau:** khối nào có phát sinh trong ngày đưa lên trên; các khối `(0)` gom vào 1 dải tóm tắt cuối trang thay vì xếp nhiều khung trống.
- **Bộ lọc kỳ báo cáo tiếng Việt 100%:** dùng bộ chọn `Tháng 1..12` + `Năm` (khuôn `DashboardKpi.tsx`), không dùng `<input type="month">` bị trình duyệt render tiếng Anh (`January 2026`). Không đặt bộ chọn kho thứ 2 khi đã có `GlobalScopePicker` trên Header.
- **Chế độ TV phòng điều hành (`.tv-console`):** toàn app khóa Light Mode, **duy nhất** màn hình TV toàn màn hình của `ControlTower` dùng class `.tv-console` cô lập trong `index.css` (bảng màu tối riêng qua biến `--k-*`, không dùng class `.dark` hay utility `dark:` ở bất kỳ component nào).

---

## 9. Từ điển cách gọi & nhãn nút chuẩn toàn app

> **1 khái niệm = 1 cách gọi duy nhất.** Không trộn Anh–Việt ở nút/nhãn cơ bản (trừ thuật ngữ ngành đã quen như `Pallet`, `SAP`, `KPI`, `Excel`, `QR`, `FEFO`, `PO`, `DO`, `Header text` cột SAP).

| Hành động / Khái niệm | Chuẩn bắt buộc | Cấm / Tránh dùng |
|---|---|---|
| **Tạo bản ghi danh mục / thiết bị / cấu hình** | **`Thêm <đối tượng>`** (vd `Thêm khách hàng`, `Thêm mã hàng`, `Thêm vị trí`, `Thêm bồn`, `Thêm kho`) | `Add`, `Thêm` trống 1 chữ, `Khai bồn` |
| **Tạo chứng từ / đơn / phiếu / lệnh** | **`Tạo <loại phiếu>`** (vd `Tạo phiếu`, `Tạo đơn`, `Tạo phiếu trả hàng`) | `Thêm đơn`, `Tạo` trống 1 chữ |
| **Nhập dữ liệu từ Excel** | **`Nhập Excel`** (có nhiều loại file trong cùng màn thì `Nhập KH xuất` / `Nhập KH nhập` / `Nhập Excel cước`) | `Upload`, `Upload Excel`, `Nạp Excel`, `Import` |
| **Xuất dữ liệu ra Excel** | **`Xuất Excel`** | `Excel` cụt, `Export` |
| **Bộ lọc đã lưu trên toolbar** | **`Bộ lọc lưu`** (trong menu: `Lưu bộ lọc hiện tại`, `Chưa có bộ lọc lưu nào`) | `Views`, `Saved Views` |
| **Trạng thái chất lượng pallet** | **`Trạng thái QA`** | `QA Status` |
| **Thời gian xe lưu trong cổng** | **`Thời gian xe trong cổng`** | `Dwell xe trong cổng` |
| **Kiểm tra xe nâng** | **`Checklist`** / **`checklist`** (viết liền, thống nhất 1 kiểu) | `Check list` / `check list` tách 2 từ |
| **Phạm vi của mục cài đặt** | **`Dùng chung mọi kho`** · **`Riêng từng kho`** · **`Riêng: <tên kho>`** (qua `ScopeBadge`) | `Chung`, `Per kho`, `Toàn hệ thống`, tab tên `Chung` |
| **Hướng xuất / nhập cổng** | **`Xuất hàng`** · **`Nhập hàng`** | `Xuất (OUTBOUND)`, `Nhập (INBOUND)` |
| **Nút chân form / hộp thoại** | **`Hủy`** · **`Lưu`** / **`Cập nhật`** / **`Xác nhận`** · **`Xóa`** | `Cancel`, `Delete`, `Huỷ`, `Xoá` |
| **Chính tả vị trí dấu thanh** | **Kiểu mới thống nhất:** `Hủy`, `Xóa`, `Khóa`, `Hóa`, `Tùy` (dấu `…` Unicode khi đang xử lý: `Đang lưu…`) | `Huỷ`, `Xoá`, `Khoá`, `Hoá`, `Tuỳ` |

---

## 10. Checklist nghiệm thu UI/UX (chạy trước khi báo xong)

- [ ] **Đo tự động bố cục PC (1280 / 1536 / 1920):** `node scripts/qa/ui-layout-sync.mjs <route>` — cùng số hàng & đỉnh bảng.
- [ ] **Đo tự động Mobile & Form (1280 / 390 / 360):** `node scripts/qa/ui-mobile-sweep.mjs <route>` — 0 tràn ngang, 0 đè nhau, form control đồng cao `44px` mobile / `36px` PC, nút `✕` ≥ `40×40px` mobile.
- [ ] **So cạnh màn chuẩn cùng loại** (List vs `Inbound.tsx` · Detail vs `ProductionBatchDetail.tsx` · Settings vs `WMSSettings.tsx`): 1 font `Inter`, Light Mode, CTA `bg-primary`, `StatusBadge` (`COMPLETED = blue`), `ResizableTable`, `ListFooter`, `ActionCluster`, `ConfirmDialog`, `InfoTip`.
- [ ] **Dùng vai thật (không phải superadmin)** kiểm nút ẩn/hiện theo `can()`, kiểm lối vào tự nhiên, mở ảnh 1280 + 360 tự xem trước khi kết luận.
- [ ] **Cổng rẻ xanh:** `node scripts/qa/09-static-gate.mjs` · `cd frontend && tsc --noEmit && npm run build`.
