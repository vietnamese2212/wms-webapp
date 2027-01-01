import { Routes, Route, Navigate } from 'react-router-dom'
import { Shell } from '@/components/layout/Shell'
import { useAuthStore } from '@/stores/authStore'
import { can, canAccess, canAccessAny, isAdmin, type ModuleKey, type ModulePermissions } from '@/config/permissions'
import { landingOf, noDashboardLanding } from '@/config/landing'
import { Pages } from '@/routes/lazyPages'

// Login giữ eager (màn đầu khi chưa đăng nhập). Mọi trang còn lại tách chunk
// theo route (code-splitting, xem routes/lazyPages.ts) → bundle đầu nhỏ.
import Login from '@/pages/Login'

const {
  Dashboard, Inventory, Inbound, InboundDetail, InboundReceipt, InboundUploadDetail, InboundReturns, ProductionBatches, ProductionBatchDetail, ProductionTanks, ProductionSettings, ProductionRecipes, ProductionUsageReport, HelpCenter, HelpGuide,
  Outbound, OutboundDetail, OutboundItemDetail, OutboundScanLog, OutboundPrepare, WeighTickets, ControlTower, Alerts,
  Slotting, SlottingPlanDetail, DirectedWork, DateRules, WarehouseCosts, WarehouseCostVoucher, LotTrace, Forklift, Packing, FillPicking, FillOrderDetail,
  LoosePicking, LoosePickingDetail, LoosePickingItemDetail,
  Locations, Stocktake, StocktakeDashboard, StocktakeHistory, StocktakeCycle, MoveLocation, PalletLabels, PalletOps, MultiScanTest, Automation,
  WMSSettings, TMSSettings, TMSBookings, TMSReport, GateRegistration, Freight, Dispatch,
  LeaveManagement, Assignments, Attendance, OrgChart, StaffKpi, HrRules,
  UserManagement, IntegrationKeys, Materials, Customers, Suppliers, Carriers, ExternalData, Settings,
} = Pages

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useAuthStore()
  if (!isAuthenticated) return <Navigate to="/login" replace />
  return <>{children}</>
}

function PermissionRoute({
  module,
  action,
  anyActions,
  adminOnly,
  children,
}: {
  module?: ModuleKey | ModuleKey[]
  action?: string   // nếu có: gate theo đúng action (vd outbound.prepare), không chỉ "có quyền nào trong module"
  anyActions?: string[]   // HOẶC một trong các action của CÙNG module (vd Định mức: view_recipe / manage_recipe)
  adminOnly?: boolean   // chỉ superadmin (không mở theo module) — vd API key tích hợp
  children: React.ReactNode
}) {
  const user = useAuthStore((s) => s.user)
  const perms = user?.module_permissions as ModulePermissions | null ?? null
  const admin = isAdmin(user)
  const allowed = adminOnly
    ? admin
    : admin || (
      Array.isArray(module)
        ? canAccessAny(perms, ...module)
        : module
          ? (anyActions ? anyActions.some(a => can(perms, module, a)) : action ? can(perms, module, action) : canAccess(perms, module))
          : false
    )
  if (!allowed) return <Navigate to="/" replace />
  return <>{children}</>
}

/** Đã chuyển tới trang mở đầu trong phiên (tab) này chưa — lần đầu hỏi thì đánh dấu luôn. Không đọc được bộ nhớ phiên ⇒ coi như
 *  đã chuyển (thà để người dùng tự bấm còn hơn khoá họ khỏi Dashboard). */
function landingDoneThisSession(): boolean {
  try {
    if (sessionStorage.getItem('wms-landing-done')) return true
    sessionStorage.setItem('wms-landing-done', '1')
    return false
  } catch { return true }
}

// Dashboard gate bằng dashboard.view (19/08) — bến đáp khi BỊ CHẶN là /wms/alerts (trang mở
// cho mọi user), KHÔNG đá về "/" như PermissionRoute (chính "/" là trang này → vòng lặp).
function DashboardRoute({ children }: { children: React.ReactNode }) {
  const user = useAuthStore((s) => s.user)
  const perms = user?.module_permissions as ModulePermissions | null ?? null
  // Trang mở đầu theo CHỨC DANH (12/09): lái xe nâng vào thẳng Việc cần làm. Chỉ chuyển khi user có
  // quyền vào trang đích — không thì PermissionRoute đá về "/" và hai route ném nhau vô hạn.
  // CHỈ MỘT LẦN mỗi phiên (08/10): trước đó MỌI lần vào "/" đều bị chuyển đi ⇒ mục "Dashboard" trên menu của lái xe nâng là nút
  // chết (bấm là quay lại Việc cần làm). Mở app / đăng nhập ⇒ vào trang mở đầu; bấm Dashboard sau đó ⇒ thấy Dashboard.
  const landing = landingOf(user)
  if (landing && !landingDoneThisSession()) return <Navigate to={landing} replace />
  const allowed = isAdmin(user) || canAccess(perms, 'dashboard')
  if (!allowed) return <Navigate to={noDashboardLanding(perms)} replace />
  return <>{children}</>
}

// Trang "Dữ liệu bên ngoài" có 3 tab, tab "Cần xử lý" gate bằng outbound.reconcile —
// route phải nhận CẢ quyền đó (user chỉ có reconcile vẫn vào xử hàng chờ được).
function ExternalRoute({ children }: { children: React.ReactNode }) {
  const user = useAuthStore((s) => s.user)
  const perms = user?.module_permissions as ModulePermissions | null ?? null
  const allowed = isAdmin(user)
    || canAccessAny(perms, 'external_do_sap', 'external_khvc')
    || can(perms, 'outbound', 'reconcile')
  if (!allowed) return <Navigate to="/" replace />
  return <>{children}</>
}


export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route
        element={
          <ProtectedRoute>
            <Shell />
          </ProtectedRoute>
        }
      >
        <Route path="/" element={<DashboardRoute><Dashboard /></DashboardRoute>} />

        {/* WMS — inventory */}
        <Route path="/wms/inventory" element={<PermissionRoute module="inventory"><Inventory /></PermissionRoute>} />

        {/* WMS — inbound */}
        <Route path="/wms/inbound"         element={<PermissionRoute module="inbound"><Inbound /></PermissionRoute>} />
        <Route path="/wms/inbound/phieu/:group" element={<PermissionRoute module="inbound"><InboundReceipt /></PermissionRoute>} />
        <Route path="/wms/inbound/upload/:id" element={<PermissionRoute module="inbound"><InboundUploadDetail /></PermissionRoute>} />
        <Route path="/wms/inbound/:id"     element={<PermissionRoute module="inbound"><InboundDetail /></PermissionRoute>} />
        <Route path="/wms/inbound-returns" element={<PermissionRoute module="inbound"><InboundReturns /></PermissionRoute>} />

        {/* WMS — outbound */}
        <Route path="/wms/outbound"                         element={<PermissionRoute module="outbound"><Outbound /></PermissionRoute>} />
        <Route path="/wms/outbound/prepare"                 element={<PermissionRoute module="outbound" action="prepare"><OutboundPrepare /></PermissionRoute>} />
        <Route path="/wms/outbound/scan-log"                element={<PermissionRoute module="scanlog"><OutboundScanLog /></PermissionRoute>} />
        <Route path="/wms/automation"                       element={<PermissionRoute module="automation"><Automation /></PermissionRoute>} />
        <Route path="/wms/weigh-tickets"                    element={<PermissionRoute module="weigh_station"><WeighTickets /></PermissionRoute>} />
        <Route path="/wms/control-tower"                    element={<PermissionRoute module="control_tower"><ControlTower /></PermissionRoute>} />
        {/* Trang thông báo mở cho MỌI user (tab Cá nhân = feed của mình); tab Chung tự ẩn khi thiếu alerts.view */}
        <Route path="/wms/alerts"                           element={<Alerts />} />
        <Route path="/external/do-sap"                      element={<ExternalRoute><ExternalData /></ExternalRoute>} />
        <Route path="/external"                             element={<ExternalRoute><ExternalData /></ExternalRoute>} />
        <Route path="/wms/outbound/:id"                     element={<PermissionRoute module="outbound"><OutboundDetail /></PermissionRoute>} />
        <Route path="/wms/outbound/:gdoId/items/:itemId"    element={<PermissionRoute module="outbound"><OutboundItemDetail /></PermissionRoute>} />

        {/* WMS — loose picking */}
        <Route path="/wms/loosepicking"                          element={<PermissionRoute module="loosepicking"><LoosePicking /></PermissionRoute>} />
        <Route path="/wms/loosepicking/:id"                      element={<PermissionRoute module="loosepicking"><LoosePickingDetail /></PermissionRoute>} />
        <Route path="/wms/loosepicking/:gdoId/items/:itemId"     element={<PermissionRoute module="loosepicking"><LoosePickingItemDetail /></PermissionRoute>} />

        {/* WMS — locations */}
        <Route path="/wms/locations" element={<PermissionRoute module="locations"><Locations /></PermissionRoute>} />

        {/* WMS — stocktake */}
        <Route path="/wms/stocktake"         element={<PermissionRoute module="stocktake"><Stocktake /></PermissionRoute>} />
        <Route path="/wms/stocktake/summary" element={<PermissionRoute module="stocktake"><StocktakeDashboard /></PermissionRoute>} />
        <Route path="/wms/stocktake/history" element={<PermissionRoute module="stocktake"><StocktakeHistory /></PermissionRoute>} />
        <Route path="/wms/stocktake/cycle" element={<PermissionRoute module="stocktake"><StocktakeCycle /></PermissionRoute>} />

        {/* WMS — chuyển vị trí bằng quét QR (pallet-first; mỗi lần chuyển = 1 lượt kiểm kê) */}
        <Route path="/wms/move-location" element={<PermissionRoute module="inventory" action="move_location"><MoveLocation /></PermissionRoute>} />

        {/* WMS — slotting (tối ưu vị trí) */}
        <Route path="/wms/slotting"           element={<PermissionRoute module="slotting"><Slotting /></PermissionRoute>} />
        {/* Sơ đồ kho là TAB của Vị trí kho từ 21/09 — giữ route cũ làm chuyển hướng cho link đã phát (thông báo, hướng dẫn) */}
        <Route path="/wms/warehouse-map"      element={<PermissionRoute module="warehouse_map"><Navigate to="/wms/locations?tab=map" replace /></PermissionRoute>} />
        {/* Chốt %Date — màn nv SAP soi CẢ NGÀY rồi input hàng loạt (user chốt 10/09) */}
        <Route path="/wms/outbound/date-rules" element={<PermissionRoute module="outbound" action="set_date"><DateRules /></PermissionRoute>} />
        <Route path="/wms/directed"           element={<PermissionRoute module="directed_work"><DirectedWork /></PermissionRoute>} />
        {/* Truy xuất lô 2 chiều — hồ sơ thu hồi: lô đã đi tới đâu / khách đã nhận lô nào */}
        <Route path="/wms/trace"              element={<PermissionRoute module="traceability"><LotTrace /></PermissionRoute>} />
        {/* Chi phí kho — kê khai (Kho × Tháng × Khoản mục) nuôi ô chi phí/tấn ở tab Năng suất */}
        <Route path="/wms/warehouse-costs"    element={<PermissionRoute module="warehouse_cost"><WarehouseCosts /></PermissionRoute>} />
        {/* 1 phiếu = 1 kho × 1 kỳ tháng; whKey = id kho hoặc 'chung' (chi phí chung toàn công ty) */}
        <Route path="/wms/warehouse-costs/:whKey/:period" element={<PermissionRoute module="warehouse_cost"><WarehouseCostVoucher /></PermissionRoute>} />
        <Route path="/wms/slotting/plans/:id" element={<PermissionRoute module="slotting"><SlottingPlanDetail /></PermissionRoute>} />

        {/* WMS — fill hàng phục vụ nhặt lẻ (hạ hàng từ tầng trên xuống vị trí nhặt lẻ) */}
        <Route path="/wms/fill" element={<PermissionRoute module="fill"><FillPicking /></PermissionRoute>} />
        <Route path="/wms/fill/orders/:id" element={<PermissionRoute module="fill"><FillOrderDetail /></PermissionRoute>} />

        {/* WMS — xe nâng (check list an toàn + giờ vận hành) */}
        <Route path="/wms/forklift" element={<PermissionRoute module="forklift"><Forklift /></PermissionRoute>} />

        {/* WMS — sổ đóng gói điện tử tại xưởng (quét tem + chụp date thùng) */}
        <Route path="/wms/packing" element={<PermissionRoute module="packing"><Packing /></PermissionRoute>} />

        {/* WMS — Sản xuất (MES gđ1, 14/11): mẻ chế biến · bồn. '/tanks' khai TRƯỚC '/:id' */}
        <Route path="/wms/production" element={<PermissionRoute module="production"><ProductionBatches /></PermissionRoute>} />
        <Route path="/wms/production/tanks" element={<PermissionRoute module="production"><ProductionTanks /></PermissionRoute>} />
        <Route path="/wms/production/settings" element={<PermissionRoute module="production"><ProductionSettings /></PermissionRoute>} />
        <Route path="/wms/production/recipes" element={<PermissionRoute module="production" anyActions={['view_recipe', 'manage_recipe']}><ProductionRecipes /></PermissionRoute>} />
        <Route path="/wms/production/usage-report" element={<PermissionRoute module="production"><ProductionUsageReport /></PermissionRoute>} />
        <Route path="/wms/production/:id" element={<PermissionRoute module="production"><ProductionBatchDetail /></PermissionRoute>} />

        {/* WMS — settings */}
        <Route path="/wms/settings" element={<PermissionRoute module="wms_settings"><WMSSettings /></PermissionRoute>} />

        <Route path="/wms/pallet-labels" element={<PermissionRoute module="pallet_print"><PalletLabels /></PermissionRoute>} />
        <Route path="/wms/pallet-ops" element={<PermissionRoute module="pallet_ops"><PalletOps /></PermissionRoute>} />

        {/* Trang test quét loạt QR — không ghi dữ liệu, chỉ đo tốc độ trên thiết bị thật */}
        <Route path="/wms/multi-scan" element={<MultiScanTest />} />

        {/* TMS */}
        <Route path="/tms/bookings"   element={<PermissionRoute module="tms_plan"><TMSBookings /></PermissionRoute>} />
        <Route path="/tms/reports"    element={<PermissionRoute module="tms_plan"><TMSReport /></PermissionRoute>} />
        <Route path="/tms/settings"   element={<PermissionRoute module={['tms_vehicle_types', 'tms_slots', 'tms_vehicles']}><TMSSettings /></PermissionRoute>} />
        <Route path="/tms/gate"       element={<PermissionRoute module="gate_registration"><GateRegistration /></PermissionRoute>} />

        {/* HR */}
        <Route path="/hr/leaves"   element={<PermissionRoute module="leave"><LeaveManagement /></PermissionRoute>} />
        <Route path="/hr/assignments" element={<PermissionRoute module="work_assignment"><Assignments /></PermissionRoute>} />
        <Route path="/hr/attendance" element={<PermissionRoute module="attendance"><Attendance /></PermissionRoute>} />
        <Route path="/hr/org" element={<PermissionRoute module="employees"><OrgChart /></PermissionRoute>} />
        <Route path="/hr/kpi" element={<PermissionRoute module="staff_kpi" anyActions={['view', 'configure']}><StaffKpi /></PermissionRoute>} />
        <Route path="/hr/rules" element={<PermissionRoute module="hr_rules" anyActions={['manage', 'report']}><HrRules /></PermissionRoute>} />

        {/* Masterdata */}
        <Route
          path="/masterdata/users"
          element={<PermissionRoute module="user_admin"><UserManagement /></PermissionRoute>}
        />
        <Route
          path="/masterdata/integration-keys"
          element={<PermissionRoute adminOnly><IntegrationKeys /></PermissionRoute>}
        />
        <Route
          path="/masterdata/materials"
          element={<PermissionRoute module="materials"><Materials /></PermissionRoute>}
        />
        <Route
          path="/masterdata/customers"
          element={<PermissionRoute module="customers"><Customers /></PermissionRoute>}
        />
        <Route path="/masterdata/suppliers" element={<PermissionRoute module="suppliers"><Suppliers /></PermissionRoute>} />
        <Route path="/masterdata/carriers" element={<PermissionRoute module="tms_companies"><Carriers /></PermissionRoute>} />
        <Route
          path="/tms/freight"
          element={<PermissionRoute module="freight"><Freight /></PermissionRoute>}
        />
        <Route
          path="/tms/dispatch"
          element={<PermissionRoute module="dispatch"><Dispatch /></PermissionRoute>}
        />

        <Route path="/settings" element={<Settings />} />
        {/* Hỗ trợ (19/11): ai đăng nhập cũng vào; từng bài tự ẩn khi thiếu quyền module của bài (help/registry.ts) */}
        <Route path="/help" element={<HelpCenter />} />
        <Route path="/help/:id" element={<HelpGuide />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}
