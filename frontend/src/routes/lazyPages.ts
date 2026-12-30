import { lazy, type ComponentType } from 'react'

// Nguồn DUY NHẤT cho code-splitting (React.lazy) + prefetch-on-hover.
// Mỗi dynamic import khai báo 1 lần, dùng cho cả 2 việc → không trùng/drift.
// Vite tách mỗi import thành 1 chunk riêng → bundle đầu nhỏ, chỉ tải trang đang vào.

// Sau mỗi lần deploy, hash chunk đổi — tab đang mở giữ index.html cũ, click module
// → tải chunk cũ đã bị xóa → 404 → lazy throw → MÀN HÌNH TRẮNG. Fix: reload 1 lần
// lấy index.html mới (sessionStorage + mốc thời gian chống vòng lặp reload).
function lazyRetry<T extends ComponentType<unknown>>(importer: () => Promise<{ default: T }>) {
  return lazy(() =>
    importer().catch((e: unknown) => {
      // Offline: reload sẽ chết trắng (không lấy được index.html mới) — throw luôn
      // để ErrorBoundary hiện nút "Tải lại". (PWA precache đã cover đa số trường hợp;
      // guard này đỡ khi SW chưa kịp cache / bị xóa.)
      if (typeof navigator !== 'undefined' && navigator.onLine === false) throw e
      const KEY = 'chunk_reload_at'
      let last = 0
      try { last = Number(sessionStorage.getItem(KEY) ?? 0) } catch {}
      if (Date.now() - last > 30_000) {
        try { sessionStorage.setItem(KEY, String(Date.now())) } catch {}
        window.location.reload()
        return new Promise<{ default: T }>(() => {})   // treo tới khi trang reload
      }
      throw e   // reload rồi vẫn lỗi (mất mạng…) → để ErrorBoundary hiện nút Tải lại
    })
  )
}
const dashboard          = () => import('@/pages/Dashboard')
const inventory          = () => import('@/pages/wms/Inventory')
const inbound            = () => import('@/pages/wms/Inbound')
const inboundDetail      = () => import('@/pages/wms/InboundDetail')
const inboundReceipt     = () => import('@/pages/wms/InboundReceipt')   // phiếu nhập chung nhiều mã (26/11)
const inboundUploadDetail = () => import('@/pages/wms/InboundUploadDetail')   // lô nhập upload (27/12)
const outbound           = () => import('@/pages/wms/Outbound')
const outboundDetail     = () => import('@/pages/wms/OutboundDetail')
const outboundItemDetail = () => import('@/pages/wms/OutboundItemDetail')
const outboundScanLog    = () => import('@/pages/wms/OutboundScanLog')
const outboundPrepare    = () => import('@/pages/wms/OutboundPrepare')
const weighTickets       = () => import('@/pages/wms/WeighTickets')
const controlTower       = () => import('@/pages/wms/ControlTower')
const alertsPage         = () => import('@/pages/wms/Alerts')
const stocktakeCycle     = () => import('@/pages/wms/StocktakeCycle')
const slotting           = () => import('@/pages/wms/Slotting')
const slottingPlanDetail = () => import('@/pages/wms/SlottingPlanDetail')
const directedWork       = () => import('@/pages/wms/DirectedWork')
const dateRules          = () => import('@/pages/wms/DateRules')
const warehouseCosts     = () => import('@/pages/wms/WarehouseCosts')
const lotTrace           = () => import('@/pages/wms/LotTrace')
const warehouseCostVoucher = () => import('@/pages/wms/WarehouseCostVoucher')
const forklift           = () => import('@/pages/wms/Forklift')
const packing            = () => import('@/pages/wms/Packing')
const inboundReturns     = () => import('@/pages/wms/InboundReturns')
const productionBatches  = () => import('@/pages/wms/ProductionBatches')
const productionBatchDetail = () => import('@/pages/wms/ProductionBatchDetail')
const productionTanks    = () => import('@/pages/wms/ProductionTanks')
const productionSettings = () => import('@/pages/wms/ProductionSettings')
const productionRecipes  = () => import('@/pages/wms/ProductionRecipes')
const helpCenter         = () => import('@/pages/help/HelpCenter')
const helpGuide          = () => import('@/pages/help/HelpGuide')
const productionUsageReport = () => import('@/pages/wms/ProductionUsageReport')
const fillPicking        = () => import('@/pages/wms/FillPicking')
const fillOrderDetail    = () => import('@/pages/wms/FillOrderDetail')
const loosePicking           = () => import('@/pages/wms/LoosePicking')
const loosePickingDetail     = () => import('@/pages/wms/LoosePickingDetail')
const loosePickingItemDetail = () => import('@/pages/wms/LoosePickingItemDetail')
const locations          = () => import('@/pages/wms/Locations')
const stocktake          = () => import('@/pages/wms/Stocktake')
const moveLocation       = () => import('@/pages/wms/MoveLocation')
const stocktakeDashboard = () => import('@/pages/wms/StocktakeDashboard')
const stocktakeHistory   = () => import('@/pages/wms/StocktakeHistory')
const palletLabels       = () => import('@/pages/wms/PalletLabels')
const palletOps          = () => import('@/pages/wms/PalletOps')
const automation         = () => import('@/pages/wms/Automation')
const multiScanTest      = () => import('@/pages/wms/MultiScanTest')
const wmsSettings = () => import('@/pages/wms/WMSSettings')
const tmsSettings = () => import('@/pages/tms/TMSSettings')
const tmsBookings = () => import('@/pages/tms/TMSBookings')
const tmsReport   = () => import('@/pages/tms/TMSReport')
const freight     = () => import('@/pages/tms/Freight')
const dispatch    = () => import('@/pages/tms/Dispatch')
const gateRegistration = () => import('@/pages/tms/GateRegistration')
const leaveManagement = () => import('@/pages/hr/LeaveManagement')
const assignments = () => import('@/pages/hr/Assignments')
const attendance = () => import('@/pages/hr/Attendance')
const orgChart = () => import('@/pages/hr/OrgChart')
const staffKpi = () => import('@/pages/hr/StaffKpi')
const hrRules = () => import('@/pages/hr/HrRules')
const userManagement = () => import('@/pages/masterdata/UserManagement')
const integrationKeys = () => import('@/pages/masterdata/IntegrationKeys')
const materials      = () => import('@/pages/masterdata/Materials')
const customers      = () => import('@/pages/masterdata/Customers')
const suppliers      = () => import('@/pages/masterdata/Suppliers')
const carriers       = () => import('@/pages/masterdata/Carriers')
const externalData   = () => import('@/pages/external/ExternalData')
const settings = () => import('@/pages/Settings')

export const Pages = {
  Dashboard: lazyRetry(dashboard),
  Inventory: lazyRetry(inventory),
  Inbound: lazyRetry(inbound),
  InboundDetail: lazyRetry(inboundDetail),
  InboundReceipt: lazyRetry(inboundReceipt),
  InboundUploadDetail: lazyRetry(inboundUploadDetail),
  Outbound: lazyRetry(outbound),
  OutboundDetail: lazyRetry(outboundDetail),
  OutboundItemDetail: lazyRetry(outboundItemDetail),
  OutboundScanLog: lazyRetry(outboundScanLog),
  OutboundPrepare: lazyRetry(outboundPrepare),
  WeighTickets: lazyRetry(weighTickets),
  ControlTower: lazyRetry(controlTower),
  Alerts: lazyRetry(alertsPage),
  StocktakeCycle: lazyRetry(stocktakeCycle),
  Slotting: lazyRetry(slotting),
  SlottingPlanDetail: lazyRetry(slottingPlanDetail),
  DirectedWork: lazyRetry(directedWork),
  DateRules: lazyRetry(dateRules),
  WarehouseCosts: lazyRetry(warehouseCosts),
  LotTrace: lazyRetry(lotTrace),
  WarehouseCostVoucher: lazyRetry(warehouseCostVoucher),
  Forklift: lazyRetry(forklift),
  Packing: lazyRetry(packing),
  InboundReturns: lazyRetry(inboundReturns),
  ProductionBatches: lazyRetry(productionBatches),
  ProductionBatchDetail: lazyRetry(productionBatchDetail),
  ProductionTanks: lazyRetry(productionTanks),
  ProductionSettings: lazyRetry(productionSettings),
  ProductionRecipes: lazyRetry(productionRecipes),
  HelpCenter: lazyRetry(helpCenter),
  HelpGuide: lazyRetry(helpGuide),
  ProductionUsageReport: lazyRetry(productionUsageReport),
  FillPicking: lazyRetry(fillPicking),
  FillOrderDetail: lazyRetry(fillOrderDetail),
  LoosePicking: lazyRetry(loosePicking),
  LoosePickingDetail: lazyRetry(loosePickingDetail),
  LoosePickingItemDetail: lazyRetry(loosePickingItemDetail),
  Locations: lazyRetry(locations),
  Stocktake: lazyRetry(stocktake),
  MoveLocation: lazyRetry(moveLocation),
  StocktakeDashboard: lazyRetry(stocktakeDashboard),
  StocktakeHistory: lazyRetry(stocktakeHistory),
  PalletLabels: lazyRetry(palletLabels),
  PalletOps: lazyRetry(palletOps),
  Automation: lazyRetry(automation),
  MultiScanTest: lazyRetry(multiScanTest),
  WMSSettings: lazyRetry(wmsSettings),
  TMSSettings: lazyRetry(tmsSettings),
  TMSBookings: lazyRetry(tmsBookings),
  TMSReport: lazyRetry(tmsReport),
  Freight: lazyRetry(freight),
  Dispatch: lazyRetry(dispatch),
  GateRegistration: lazyRetry(gateRegistration),
  LeaveManagement: lazyRetry(leaveManagement),
  Assignments: lazyRetry(assignments),
  Attendance: lazyRetry(attendance),
  OrgChart: lazyRetry(orgChart),
  StaffKpi: lazyRetry(staffKpi),
  HrRules: lazyRetry(hrRules),
  UserManagement: lazyRetry(userManagement),
  IntegrationKeys: lazyRetry(integrationKeys),
  Materials: lazyRetry(materials),
  Customers: lazyRetry(customers),
  Suppliers: lazyRetry(suppliers),
  Carriers: lazyRetry(carriers),
  ExternalData: lazyRetry(externalData),
  Settings: lazyRetry(settings),
}

// path menu → importer (chỉ các trang có trong sidebar). Rê chuột vào menu →
// nạp sẵn chunk → bấm vào hiện tức thì (cảm giác Fiori). Trang detail không cần.
const prefetchMap: Record<string, () => Promise<unknown>> = {
  '/': dashboard,
  '/wms/inventory': inventory,
  '/wms/inbound': inbound,
  '/wms/pallet-labels': palletLabels,
  '/wms/pallet-ops': palletOps,
  '/wms/multi-scan': multiScanTest,
  '/wms/outbound': outbound,
  '/wms/outbound/scan-log': outboundScanLog,
  '/wms/weigh-tickets': weighTickets,
  '/wms/loosepicking': loosePicking,
  '/wms/locations': locations,
  '/wms/stocktake': stocktake,
  '/wms/move-location': moveLocation,
  '/wms/slotting': slotting,
  '/wms/fill': fillPicking,
  '/wms/forklift': forklift,
  '/wms/stocktake/summary': stocktakeDashboard,
  '/wms/stocktake/history': stocktakeHistory,
  '/wms/settings': wmsSettings,
  '/tms/bookings': tmsBookings,
  '/tms/reports': tmsReport,
  '/tms/freight': freight,
  '/tms/dispatch': dispatch,
  '/tms/gate': gateRegistration,
  '/tms/settings': tmsSettings,
  '/hr/assignments': assignments,
  '/hr/attendance': attendance,
  '/hr/org': orgChart,
  '/hr/kpi': staffKpi,
  '/hr/rules': hrRules,
  '/masterdata/materials': materials,
  '/masterdata/customers': customers,
  '/masterdata/suppliers': suppliers,
  '/masterdata/carriers': carriers,
  '/masterdata/users': userManagement,
  '/masterdata/integration-keys': integrationKeys,
  '/external/do-sap': externalData,
  '/settings': settings,
}

const prefetched = new Set<string>()

export function prefetchPage(to: string) {
  if (prefetched.has(to)) return
  const importer = prefetchMap[to]
  if (!importer) return
  prefetched.add(to)
  importer().catch(() => prefetched.delete(to)) // lỗi mạng: cho thử lại lần sau
}
