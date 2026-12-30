// Cấu hình điều hướng DÙNG CHUNG cho Sidebar (PC) + MobileNav (drawer).
// Gom theo CHỨC NĂNG: vận hành (WMS/TMS/HR) lên đầu, rồi Báo cáo / Cấu hình / Quản trị.
// `operational: true` = nhóm vận hành — mobile ưu tiên hiển thị trước.
import type { ElementType } from 'react'
import {
  LayoutDashboard, Package, PackagePlus, PackageMinus, MapPin,
  Settings2, BarChart2, ClipboardList, UserCog, Scissors,
  ClipboardCheck, ShieldCheck, Tag, QrCode, CalendarRange, CalendarCheck, Network, KeyRound, Scale, Activity, Boxes, Database, Forklift,
  ArrowDownToLine, BellRing, NotebookPen, Move, Wallet, PackageSearch, ListChecks, CalendarClock, Store, Banknote, Waypoints, Undo2,
  Factory, Container, LifeBuoy, Trophy, BookOpenCheck, Cctv, Building2, Contact,
} from 'lucide-react'
// Icon của MỤC MENU quét (Quét loạt, Lịch sử quét) — dùng chung symbol quét toàn app.
// `QrCode` phía trên GIỮ NGUYÊN vì mục "In tem pallet" nói về TEM QR, không phải hành động quét.
import { ScanIcon } from '@/components/shared/ScanIcon'
import { MODULES, can, canAccess, canAccessAny, type ModuleKey } from './permissions'

export interface NavItem {
  to: string
  icon: ElementType
  label: string
  module?: ModuleKey
  modules?: ModuleKey[]   // hiện nếu BẤT KỲ module nào trong list có view access
  anyActions?: [ModuleKey, string][]   // HOẶC nếu có BẤT KỲ (module, action) nào trong list (cross-module, vd outbound.reconcile)
  adminOnly?: boolean
}

// CẤP 2 (user chốt 10/09): nhóm lớn → NHÓM CHỨC NĂNG → trang. Menu Kho từng là một danh sách
// phẳng 14 mục nên "Nhặt lẻ" và "Fill hàng" nằm ngang hàng với "Xuất kho" trong khi cả ba là một
// việc. Chỉ gom ở nhóm nào ĐỦ ĐÔNG để phải gom — TMS/HR/Báo cáo giữ phẳng, thêm một lớp cho ba
// mục là bắt người dùng bấm thêm một nhát để không được gì.
export interface NavSection {
  label: string
  icon: ElementType
  items: NavItem[]
}
export type NavEntry = NavItem | NavSection
export const isSection = (e: NavEntry): e is NavSection => Array.isArray((e as NavSection).items)

export interface NavGroup {
  label: string
  items: NavEntry[]
  operational?: boolean   // nhóm vận hành (ưu tiên trên mobile)
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Tổng quan',
    items: [
      { to: '/', icon: LayoutDashboard, label: 'Dashboard', module: 'dashboard' },
      // Việc cần làm đứng ở Tổng quan (user chốt 10/09): đây là màn MỞ ĐẦU CA của xe nâng và thủ
      // kho — bắt họ đi vào nhóm Kho rồi mới thấy việc của mình là đặt sai chỗ.
      { to: '/wms/directed',      icon: ListChecks, label: 'Việc cần làm', module: 'directed_work' },
      { to: '/wms/control-tower', icon: Activity, label: 'Giám sát vận hành', module: 'control_tower' },
      // Kê khai chi phí kho (Kho × Tháng × Khoản mục) — nuôi ô "chi phí/tấn" ở tab Năng suất
      { to: '/wms/warehouse-costs', icon: Wallet, label: 'Chi phí kho', module: 'warehouse_cost' },
      // Không gate module: tab Cá nhân (feed việc của mình) dành cho MỌI user; tab Chung tự ẩn khi thiếu alerts.view
      { to: '/wms/alerts',        icon: BellRing, label: 'Thông báo' },
    ],
  },
  // MES (14/11, user chốt "tách MES riêng"): nhóm cấp 1 ngang Kho / TMS, trang để PHẲNG (hai mục không gom
  // nhóm con). Vẫn chung app + chung DB với WMS — rút NVL trừ thẳng tồn kho chế biến, truy xuất lô nối liền.
  // Sổ đóng gói GIỮ ở Kho (WMS) → Nhập hàng (user chốt). Đường dẫn trang không đổi (/wms/production…).
  // Đứng TRÊN Kho (WMS) — user chốt 14/11 tối "cho MES lên phía trên của WMS".
  {
    label: 'Sản xuất (MES)',
    operational: true,
    items: [
      { to: '/wms/production',       icon: Factory,   label: 'Mẻ chế biến', module: 'production' },
      { to: '/wms/production/tanks', icon: Container, label: 'Bồn',         module: 'production' },
      { to: '/wms/production/usage-report', icon: ClipboardList, label: 'Báo cáo NVL', module: 'production' },
      // 27/11 bảo mật công thức: chỉ người có quyền Xem công thức / Khai định mức (server cũng bỏ số lượng với người khác)
      { to: '/wms/production/recipes', icon: ListChecks, label: 'Định mức',    anyActions: [['production', 'view_recipe'], ['production', 'manage_recipe']] },
      { to: '/wms/production/settings', icon: Settings2, label: 'Cài đặt MES', module: 'production' },
    ],
  },
  {
    label: 'Kho (WMS)',
    operational: true,
    items: [
      {
        label: 'Xuất hàng', icon: PackageMinus,
        items: [
          { to: '/wms/outbound',           icon: PackageMinus,    label: 'Xuất kho',    module: 'outbound' },
          { to: '/wms/outbound/date-rules', icon: CalendarClock,  label: 'Quy định date', anyActions: [['outbound', 'set_date']] },
          // Nhặt lẻ = một phần của XUẤT (cùng dòng đơn, cùng cửa quét) — đặt cạnh nhau cho đúng việc
          { to: '/wms/loosepicking',       icon: Scissors,        label: 'Nhặt lẻ',     module: 'loosepicking' },
          { to: '/wms/fill',               icon: ArrowDownToLine, label: 'Fill hàng',   module: 'fill' },
        ],
      },
      {
        label: 'Nhập hàng', icon: PackagePlus,
        items: [
          { to: '/wms/inbound', icon: PackagePlus, label: 'Nhập kho',    module: 'inbound' },
          { to: '/wms/inbound-returns', icon: Undo2, label: 'Hàng trả về', module: 'inbound' },
          { to: '/wms/packing', icon: NotebookPen, label: 'Sổ đóng gói', module: 'packing' },
        ],
      },
      {
        label: 'Hàng trong kho', icon: Boxes,
        items: [
          { to: '/wms/pallet-ops',    icon: Scissors,       label: 'Dồn / Tách pallet', module: 'pallet_ops' },
          { to: '/wms/pallet-labels', icon: QrCode,         label: 'In tem pallet',     module: 'pallet_print' },
          // Quét tem pallet → chọn ô mới; quyền = inventory.move_location (không có module riêng)
          { to: '/wms/move-location', icon: Move,           label: 'Chuyển vị trí',     anyActions: [['inventory', 'move_location']] },
          { to: '/wms/stocktake',     icon: ClipboardCheck, label: 'Kiểm kê',           module: 'stocktake' },
        ],
      },
      // Sơ đồ kho (bản vẽ 2D, 08/09) từ 21/09 là TAB của trang Vị trí kho (menu Cấu hình) — user: "bản vẽ là của
      // chính các vị trí". Nhóm "Bố trí kho" còn một mục nên trả về phẳng (không gom nhóm cho một mục).
      { to: '/wms/slotting',   icon: Boxes,    label: 'Tối ưu vị trí',    module: 'slotting' },
      { to: '/wms/forklift',   icon: Forklift, label: 'Xe nâng',          module: 'forklift' },
      { to: '/wms/multi-scan', icon: ScanIcon, label: 'Quét loạt (test)', adminOnly: true },
      // 30/12, user: "1 module riêng là Automation, mỗi tab là nơi chứa kết quả của 1 module dùng tới camera"
      { to: '/wms/automation', icon: Cctv,     label: 'Automation',       module: 'automation' },
    ],
  },
  {
    label: 'Điều vận (TMS)',
    operational: true,
    items: [
      { to: '/tms/bookings',      icon: ClipboardList, label: 'Kế hoạch VC',  module: 'tms_plan' },
      { to: '/tms/dispatch',      icon: Waypoints,     label: 'Điều vận',     module: 'dispatch' },
      { to: '/tms/freight',       icon: Banknote,      label: 'Cước vận chuyển', module: 'freight' },
      { to: '/tms/gate',          icon: ShieldCheck,   label: 'Đăng ký cổng', module: 'gate_registration' },
      { to: '/wms/weigh-tickets', icon: Scale,         label: 'Phiếu cân',    module: 'weigh_station' },
    ],
  },
  {
    label: 'Nhân sự (HR)',
    operational: true,
    items: [
      { to: '/hr/assignments', icon: CalendarRange, label: 'Phân công', module: 'work_assignment' },
      { to: '/hr/attendance',  icon: CalendarCheck, label: 'Chấm công', module: 'attendance' },
      { to: '/hr/kpi',         icon: Trophy,        label: 'KPI nhân viên', anyActions: [['staff_kpi', 'view'], ['staff_kpi', 'configure']] },
      { to: '/hr/rules',       icon: BookOpenCheck, label: 'Quy định & ôn ca', anyActions: [['hr_rules', 'manage'], ['hr_rules', 'report']] },
    ],
  },
  {
    label: 'Báo cáo',
    items: [
      { to: '/wms/inventory',         icon: Package,   label: 'Tồn kho',      module: 'inventory' },
      { to: '/wms/outbound/scan-log', icon: ScanIcon,  label: 'Lịch sử quét', module: 'scanlog' },
      { to: '/wms/trace',             icon: PackageSearch, label: 'Truy xuất lô', module: 'traceability' },
      { to: '/tms/reports',           icon: BarChart2, label: 'Báo cáo nhập', module: 'tms_plan' },
      { to: '/external/do-sap',       icon: Database,  label: 'Dữ liệu bên ngoài', modules: ['external_do_sap', 'external_khvc'], anyActions: [['outbound', 'reconcile']] },
    ],
  },
  {
    label: 'Cấu hình',
    items: [
      { to: '/masterdata/materials', icon: Tag,       label: 'Mã hàng',       module: 'materials' },
      // Khách hàng / Nơi nhận (11/09) — khoá ship-to của SAP; %Date tự động và luật Chuyển kho
      // đều đọc danh mục này, nên nó là CẤU HÌNH chứ không phải một màn vận hành.
      { to: '/masterdata/customers', icon: Store,     label: 'Khách hàng',    module: 'customers' },
      // 30/12 (user): NCC và ĐVVT từng là một tab chung trong Cài đặt TMS
      { to: '/masterdata/suppliers', icon: Contact, label: 'Nhà cung cấp',  module: 'suppliers' },
      { to: '/masterdata/carriers',  icon: Building2, label: 'Đơn vị vận tải', module: 'tms_companies' },
      { to: '/wms/locations',        icon: MapPin,    label: 'Vị trí kho',    module: 'locations' },
      { to: '/hr/org',               icon: Network,   label: 'Sơ đồ tổ chức', module: 'employees' },
      { to: '/wms/settings',         icon: Settings2, label: 'Cài đặt WMS',   module: 'wms_settings' },
      { to: '/tms/settings',         icon: Settings2, label: 'Cài đặt TMS',   modules: ['tms_vehicle_types', 'tms_slots', 'tms_vehicles'] },
    ],
  },
  {
    label: 'Quản trị',
    items: [
      { to: '/masterdata/users',            icon: UserCog,  label: 'Quản lý người dùng', module: 'user_admin' },
      { to: '/masterdata/integration-keys', icon: KeyRound, label: 'Kết nối ERP',        adminOnly: true },
    ],
  },
  // MODULE HỖ TRỢ (19/11 — user: "tạo module hỗ trợ, hướng dẫn MES chỉ là 1 hạng mục"): không gate module — ai cũng vào;
  // từng bài hướng dẫn tự ẩn khi thiếu quyền module của bài (help/registry.ts).
  {
    label: 'Hỗ trợ',
    items: [
      { to: '/help', icon: LifeBuoy, label: 'Hướng dẫn sử dụng' },
    ],
  },
]

// ─── Duyệt cây điều hướng — MỘT nguồn cho Sidebar + MobileNav ───────────────────
// Trước 10/09 hai màn chép NGUYÊN bộ điều kiện ẩn/hiện; thêm cấp 2 mà vẫn để hai bản thì chỉ cần
// sửa một bên là menu PC và menu điện thoại nói hai chuyện khác nhau.
export const navItemsOf = (entry: NavEntry): NavItem[] => (isSection(entry) ? entry.items : [entry])
/** Mọi trang trên menu, đã phẳng — dùng để dò mục đang active. */
export const ALL_NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap(g => g.items.flatMap(navItemsOf))

/**
 * ĐƯỜNG DẪN đầu trang (Header) suy từ CHÍNH cây menu — nhóm › [nhóm chức năng ›] trang.
 * Vì sao (25/09): Header từng giữ một bảng CHÉP TAY 12 đường dẫn lập từ tháng 7, gốc cứng chữ "WMS"
 * ⇒ 26/38 trang trên menu (Điều vận, Cước, Khách hàng, DO SAP, Cài đặt WMS…) có thanh đầu trang TRỐNG,
 * còn Cài đặt TMS lại ghi "WMS › Điều vận". Trang thêm vào menu là tự có đường dẫn, không phải nhớ.
 * Trang chi tiết (`/wms/outbound/<id>`) khớp theo TIỀN TỐ dài nhất ⇒ hiện đường dẫn của trang cha,
 * và `page` thành link để quay lại danh sách.
 */
export function navTrail(pathname: string): { group: string; section?: string; page: string; to: string; exact: boolean } | null {
  let best: { group: string; section?: string; item: NavItem } | null = null
  for (const g of NAV_GROUPS) for (const e of g.items) for (const it of navItemsOf(e)) {
    const hit = it.to === pathname || (it.to !== '/' && pathname.startsWith(it.to + '/'))
    if (hit && (!best || it.to.length > best.item.to.length)) best = { group: g.label, section: isSection(e) ? e.label : undefined, item: it }
  }
  return best ? { group: best.group, section: best.section, page: best.item.label, to: best.item.to, exact: best.item.to === pathname } : null
}

export type NavPerms = Parameters<typeof canAccess>[0]
/** Điều kiện hiển thị MỘT trang (quyền / adminOnly / anyActions). */
export function canSeeNavItem(item: NavItem, perms: NavPerms, admin: boolean): boolean {
  if (item.adminOnly) return admin
  if (item.anyActions?.some(([m, a]) => can(perms, m, a))) return true
  // Item CHỈ khai anyActions (vd Chuyển vị trí = inventory.move_location): không khớp quyền thì ẨN
  // — đừng rơi xuống nhánh "!module = hiện cho mọi người" bên dưới
  if (item.anyActions && !item.modules && !item.module) return admin
  if (item.modules) return admin || canAccessAny(perms, ...item.modules)
  if (!item.module) return true
  return admin || canAccess(perms, item.module)
}
/** Lối tắt NGOÀI menu (Thao tác nhanh của Dashboard…) trỏ tới một trang menu ⇒ hỏi CÙNG luật với Sidebar. 08/10: vai Nhân viên điều vận
 *  thấy "Nhập kho / Xuất kho / Xem tồn kho" mà không có quyền — bấm là trang gác đẩy về Dashboard, không một lời. Đường dẫn không có
 *  trên menu ⇒ false (lối tắt trỏ vào trang không ai khai thì đừng hiện). */
export function canSeePath(to: string, perms: NavPerms, admin: boolean): boolean {
  const it = ALL_NAV_ITEMS.find(i => i.to === to)
  return !!it && canSeeNavItem(it, perms, admin)
}
/** Lọc cả cây: nhóm con rỗng thì bỏ hẳn (không để tiêu đề trống trên menu). */
export function visibleEntries(entries: NavEntry[], perms: NavPerms, admin: boolean): NavEntry[] {
  const out: NavEntry[] = []
  for (const e of entries) {
    if (!isSection(e)) { if (canSeeNavItem(e, perms, admin)) out.push(e); continue }
    const kids = e.items.filter(i => canSeeNavItem(i, perms, admin))
    if (kids.length) out.push({ ...e, items: kids })
  }
  return out
}

// ─── Trình phân quyền: gom module theo Trang → Tab, THỨ TỰ KHỚP SIDEBAR ──────────
// Page xuất hiện theo đúng thứ tự module lần đầu gặp khi duyệt NAV_GROUPS (sidebar).
// Module trong cùng page giữ thứ tự khai báo MODULES (tab con). Module không có trên
// sidebar (vd inbound_plan, work_skill) đi kèm page-mate của nó; nếu page nào hoàn toàn
// vắng mặt trên sidebar thì append cuối (an toàn).
export const PERMISSION_PAGES: { page: string; modules: ModuleKey[] }[] = (() => {
  const orderedPages: string[] = []
  const seen = new Set<string>()
  const pushPage = (p: string) => { if (!seen.has(p)) { seen.add(p); orderedPages.push(p) } }
  for (const it of ALL_NAV_ITEMS) {
    const mods = it.modules ?? (it.module ? [it.module] : [])
    for (const m of mods) pushPage(MODULES[m].page)
  }
  // an toàn: page có trong MODULES nhưng không xuất hiện trên sidebar
  for (const k of Object.keys(MODULES) as ModuleKey[]) pushPage(MODULES[k].page)
  return orderedPages.map(page => ({
    page,
    modules: (Object.keys(MODULES) as ModuleKey[]).filter(k => MODULES[k].page === page),
  }))
})()
