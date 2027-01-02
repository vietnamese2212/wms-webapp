import { Router } from 'express'
import multer from 'multer'
import * as inbound from '../controllers/wms/inboundController'
import * as inboundUpload from '../controllers/wms/inboundUploadController'
import * as inboundReturn from '../controllers/wms/inboundReturnController'
import * as outbound from '../controllers/wms/outboundController'
import * as reconcile from '../controllers/wms/reconcileController'
import * as inventory from '../controllers/wms/inventoryController'
import * as lookup from '../controllers/wms/lookupController'
import * as zone from '../controllers/wms/zoneController'
import * as inboundPlan from '../controllers/wms/inboundPlanController'
import * as palletPrint from '../controllers/wms/palletPrintController'
import * as palletOps from '../controllers/wms/palletOpsController'
import * as weigh from '../controllers/wms/weighTicketController'
import { exportWrap, listWrap } from '../controllers/wms/automationWrapController'
import * as fork from '../controllers/wms/automationForkController'
import * as controlTower from '../controllers/wms/controlTowerController'
import * as slotting from '../controllers/wms/slottingController'
import * as fill from '../controllers/wms/fillController'
import * as autoFill from '../controllers/wms/autoFillController'
import * as alerts from '../controllers/wms/alertController'
import * as cycleCount from '../controllers/wms/cycleCountController'
import * as forklift from '../controllers/wms/forkliftController'
import * as forkliftCam from '../controllers/wms/forkliftCamController'
import * as packing from '../controllers/wms/packingController'
import { wrapCompare, zWrapCompare } from '../controllers/wms/wrapCompareController'
import * as production from '../controllers/wms/productionController'
import * as prodRoute from '../controllers/wms/productionRouteController'
import * as prodRatio from '../controllers/wms/productionRatioController'
import * as dashboard from '../controllers/wms/dashboardController'
import * as kpi from '../controllers/wms/kpiController'
import * as warehouseCost from '../controllers/wms/warehouseCostController'
import * as trace from '../controllers/wms/traceController'
import * as systemSetting from '../controllers/wms/systemSettingController'
import * as dataArchive from '../controllers/wms/dataArchiveController'
import * as warehouseMap from '../controllers/wms/warehouseMapController'
import * as directed from '../controllers/wms/directedWorkController'
import * as integrationKeys from '../controllers/integration/keyController'
import * as vision from '../controllers/integration/visionController'
import * as geoConfig from '../controllers/integration/geoConfigController'
import { inboundEmitter } from '../lib/events'
import { requirePerm, requireAnyPerm } from '../middlewares/auth'
import { sharedCompany, sharedKitchens } from '../middlewares/sharedSetting'
import { validate, z, zText } from '../middlewares/validate'
import { hideRivalFreight, hideTripFreight } from '../utils/tmsScope'
import { excelFromStorage, signExcelUpload } from '../middlewares/excelUpload'

// Chỉ nhận file Excel (chặn feed binary lạ vào XLSX.read) + 1 file + trần 10MB.
// File sai loại → req.file undefined → controller trả 400 "Không có file" (không ném lỗi thô).
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, /\.(xlsx|xls|xlsm)$/i.test(file.originalname)),
})

const router = Router()
router.use(hideRivalFreight)   // chuyến xuất mang giá cước (22/12)
router.use('/outbound', hideTripFreight)   // giá cước chỉ cho người có quyền Cước / Điều vận

// SSE – real-time push (Railway persistent server only; Vercel serverless will close early)
router.get('/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.flushHeaders()

  const keepAlive = setInterval(() => res.write(': ping\n\n'), 25_000)

  const send = () => res.write('data: 1\n\n')
  inboundEmitter.on('changed', send)

  req.on('close', () => {
    clearInterval(keepAlive)
    inboundEmitter.off('changed', send)
  })
})

// Dashboard tổng quan — hở đọc có chủ đích (auth-only, cắt scope kho+loại trong controller)
router.get('/dashboard', dashboard.getDashboard)
// Năng suất kho (tab riêng): CÓ gate — số liệu này là NHÂN SỰ (ngày công, giờ tăng ca), không
// nằm trong diện "hở đọc" như tồn kho. Các khoá TIỀN trong payload bị controller cắt bỏ nếu
// người gọi không có `warehouse_cost.view`.
router.get('/dashboard/productivity', requirePerm('dashboard', 'view'), dashboard.getProductivity)
// Tab KPI (08/09): 24 KPI đo được + so kỳ + xu hướng tháng — đi theo quyền Dashboard; khoá TIỀN bị cắt
// nếu thiếu warehouse_cost.view. Đặt MỤC TIÊU = quyền riêng `dashboard.kpi_target` (người đặt là quản
// lý kho, không phải quản trị hệ thống — không đi ké wms_settings.manage_system).
router.get('/kpi',          requirePerm('dashboard', 'view'),       kpi.getKpi)
router.get('/kpi/series',   requirePerm('dashboard', 'view'),       kpi.getKpiSeries)
router.get('/kpi/targets',  requirePerm('dashboard', 'view'),       kpi.getKpiTargets_)
router.put('/kpi/targets',  requirePerm('dashboard', 'kpi_target'), kpi.putKpiTargets)
router.get('/kpi/meanings', requirePerm('dashboard', 'view'),       kpi.getKpiMeanings_)
router.put('/kpi/meanings', requirePerm('dashboard', 'kpi_note'),   kpi.putKpiMeanings)

// Chi phí kho — SỔ KÊ KHAI: 1 dòng = (Kho · Kỳ tháng · Khoản mục · Số tiền); mỗi việc 1 quyền riêng.
// Route tĩnh (/items, /upload…) phải đứng TRƯỚC /:id, không thì 'items' bị nuốt làm id.
// Truy xuất lô 2 chiều (28/08): lô → đã giao đi đâu · khách/chuyến/biển số → đã nhận lô nào.
// Chỉ ĐỌC, nhưng là quyền RIÊNG: nó ghép tồn kho + xuất hàng + khách hàng vào một chỗ, rộng hơn
// bất kỳ trang đơn lẻ nào — ai xem được Tồn kho không mặc nhiên được xem "hàng đã đi tới NPP nào".
router.get   ('/trace',                         requirePerm('traceability', 'view'),          trace.lotTrace)
// Điều tra theo THÙNG (01/09): khớp giờ in phun ↔ sổ đóng gói → truy khách đã nhận; hồ sơ lưu vết.
// Cả TẠO lẫn XEM hồ sơ = quyền riêng investigate (user chốt 16/12, rà Gemini ST-40(2)): hồ sơ ghi hành trình hàng của toàn
// công ty, người chỉ có quyền xem Truy xuất lô không được mở. Trước 16/12 XEM đi theo view.
router.get   ('/trace/suggest',                 requirePerm('traceability', 'view'),          trace.traceSuggest)
router.get   ('/trace/runs',                    requirePerm('traceability', 'investigate'),   trace.listCandidateRuns)
router.get   ('/trace/runs/:id',                requirePerm('traceability', 'investigate'),   trace.getRunPallets)
router.get   ('/trace/investigations',          requirePerm('traceability', 'investigate'),   trace.listInvestigations)
router.get   ('/trace/investigations/:id',      requirePerm('traceability', 'investigate'),   trace.getInvestigation)
router.post  ('/trace/investigations/preview',  requirePerm('traceability', 'investigate'),   trace.investigatePreview)
router.post  ('/trace/investigations',          requirePerm('traceability', 'investigate'),   trace.createInvestigation)
// Chất lượng phục vụ (giao đủ / đúng hạn / sao) — tab của trang Tổng quan, đi theo quyền Dashboard
router.get   ('/service-level',                 requirePerm('dashboard', 'view'),             trace.serviceLevel)

router.get   ('/warehouse-costs',               requirePerm('warehouse_cost', 'view'),        warehouseCost.listCosts)
router.get   ('/warehouse-costs/vouchers',      requirePerm('warehouse_cost', 'view'),        warehouseCost.listVouchers)
router.get   ('/warehouse-costs/voucher',       requirePerm('warehouse_cost', 'view'),        warehouseCost.getVoucher)
router.put   ('/warehouse-costs/voucher',       requirePerm('warehouse_cost', 'edit'),        warehouseCost.saveVoucher)
router.post  ('/warehouse-costs/copy-previous', requirePerm('warehouse_cost', 'edit'),        warehouseCost.copyPreviousMonth)
router.post  ('/warehouse-costs/upload',        requirePerm('warehouse_cost', 'edit'),        upload.single('file'), excelFromStorage, warehouseCost.uploadCostExcel)
router.post  ('/warehouse-costs/lock',          requirePerm('warehouse_cost', 'lock'),        warehouseCost.setCostLock)
router.post  ('/warehouse-costs/items',         requirePerm('warehouse_cost', 'manage_item'), sharedCompany, warehouseCost.saveCostItem)
router.delete('/warehouse-costs/items/:code',   requirePerm('warehouse_cost', 'manage_item'), sharedCompany, warehouseCost.deleteCostItem)
router.post  ('/warehouse-costs',               requirePerm('warehouse_cost', 'edit'),        warehouseCost.createCost)
router.patch ('/warehouse-costs/:id',           requirePerm('warehouse_cost', 'edit'),        warehouseCost.updateCost)
router.delete('/warehouse-costs/:id',           requirePerm('warehouse_cost', 'edit'),        warehouseCost.deleteCost)

// Cờ hệ thống (SystemSetting) — đọc hở cho user đăng nhập (in tem/quét cần cờ); ghi = quyền riêng
router.get('/settings',      systemSetting.listSettings)
// 11/09: mẫu `validate({…})` — body không phải object / thiếu `value` / key rác → 400 kèm tên trường, trước khi vào controller
router.put('/settings/:key', requirePerm('wms_settings', 'manage_system'), sharedCompany,
  validate({ params: z.object({ key: zText(1, 64) }), body: z.object({ value: z.unknown() }) }), systemSetting.updateSetting)
// Bảo trì dữ liệu lớn theo năm (20/10): lưu trữ ra Storage / dọn bản chép SAP theo cờ retention_days — việc nền FE gọi sau khi app hiện
// (≤ 1 lần/giờ mỗi trình duyệt); tệp đã lưu trữ chỉ quản trị hệ thống tải (nhật ký quản trị, dòng đơn SAP)
router.post('/maintenance/archive',  requireAnyPerm(['wms_settings', 'manage_system'], ['dispatch', 'confirm']),
  validate({ body: dataArchive.zRunArchiveBody }), dataArchive.runDataArchive)
router.get('/maintenance/archives',  requirePerm('wms_settings', 'manage_system'), dataArchive.listDataArchives)

// Quản lý API key tích hợp ERP — CHỈ superadmin (kiểm trong controller). Key thô hiện 1 lần lúc tạo.
router.get('/integration-keys',            integrationKeys.listKeys)
router.post('/integration-keys',           integrationKeys.createKey)
router.patch('/integration-keys/:id/revoke', integrationKeys.revokeKey)
router.delete('/integration-keys/:id',       integrationKeys.deleteKey)   // xóa hẳn (chỉ key đã thu hồi)

// AI Vision đọc chữ in phun (Sổ đóng gói) — key lưu MÃ HÓA, CHỈ superadmin (kiểm trong controller,
// cùng trang Kết nối ERP). Key KHÔNG lộ qua GET /wms/settings (SECRET_SETTINGS đã lọc).
router.get('/vision-config',       vision.getVisionConfig)
router.put('/vision-config',       vision.saveVisionConfig)
router.post('/vision-config/test', vision.testVisionConfig)
router.post('/vision-config/models', vision.listVisionModels)   // liệt kê model đọc-ảnh của chính key

// Khoá Goong cho máy định vị / đo km (02/10, user chốt dán trong app) — cùng khuôn AI Vision: lưu MÃ HOÁ ở cờ bí mật
// geo_api, CHỈ superadmin (kiểm trong controller), GET chỉ trả đuôi che. Cửa ghi duy nhất (PUT /wms/settings/geo_api bị chặn).
router.get('/geo-config',       geoConfig.getGeoConfig)
router.put('/geo-config',       validate({ body: geoConfig.zGeoConfigBody }), geoConfig.saveGeoConfig)
router.post('/geo-config/test', validate({ body: z.object({}) }), geoConfig.testGeoConfig)   // không nhận tham số — thử đúng 1 địa chỉ cố định

// Lookup values (loại xuất, v.v.)
router.get('/lookup',        lookup.listLookup)
router.post('/lookup',       requirePerm('wms_settings', 'manage_type'), sharedCompany, lookup.addLookup)
router.put('/lookup/reorder', requirePerm('wms_settings', 'manage_type'), sharedCompany, lookup.reorderLookup)  // ĐẶT TRƯỚC /:id
router.put('/lookup/:id',    requirePerm('wms_settings', 'manage_type'), sharedCompany, lookup.updateLookup)
router.delete('/lookup/:id', requirePerm('wms_settings', 'manage_type'), sharedCompany, lookup.deleteLookup)

// Đơn vị tính (unit_of_measure) — tab riêng, quyền manage_unit (type khóa cứng trong controller)
router.post('/lookup-unit',        requirePerm('wms_settings', 'manage_unit'), sharedCompany, lookup.addUnit)
router.put('/lookup-unit/reorder', requirePerm('wms_settings', 'manage_unit'), sharedCompany, lookup.reorderUnit)  // ĐẶT TRƯỚC /:id
router.put('/lookup-unit/:id',     requirePerm('wms_settings', 'manage_unit'), sharedCompany, lookup.updateUnit)
// Chạy thử đổi cờ Đơn vị đo (28/11): bao nhiêu mã hàng sẽ chuyển thùng thật ⇄ quy cách gợi ý, mã nào chặn — không ghi gì
router.get('/lookup-unit/:id/measure-impact', requirePerm('wms_settings', 'manage_unit'),
  validate({ params: z.object({ id: z.string().min(1).max(64) }), query: z.object({ measure: z.enum(['true', 'false']) }) }),
  lookup.unitMeasureImpact)
router.delete('/lookup-unit/:id',  requirePerm('wms_settings', 'manage_unit'), sharedCompany, lookup.deleteUnit)

// In tem pallet — log truy vết (in mấy lần, ai in)
router.post('/pallet-prints', requireAnyPerm(['pallet_print', 'generate'], ['pallet_print', 'reprint']), palletPrint.logPrints)
// Gỡ MỘT lần ghi in của CHÍNH mình (trong 30 phút) khi hộp in bị huỷ / chưa in ra giấy — C127 (19/11)
router.delete('/pallet-prints/batch/:batchId', requireAnyPerm(['pallet_print', 'generate'], ['pallet_print', 'reprint'], ['inbound', 'upload']),
  validate({ params: z.object({ batchId: z.string().uuid() }) }), palletPrint.cancelPrintBatch)
// list dùng cho tab Lịch sử in + Truy cứu + chọn tem In lại — anyOf theo tab
// (phải khai TRƯỚC '/pallet-prints' để không bị nuốt bởi route cùng prefix)
// 16/12: ngày lọc không có thật (date_from=abc / 2026-02-31) trước đây ném RangeError ⇒ 500 — nay 400 tại biên.
router.get('/pallet-prints/facets', requireAnyPerm(['pallet_print', 'view'], ['pallet_print', 'history'], ['pallet_print', 'audit'], ['pallet_print', 'reprint']),
  validate({ query: palletPrint.zPrintListQuery }), palletPrint.listPrintFacets)
router.get('/pallet-prints/upload-codes', requirePerm('pallet_print', 'generate'), validate({ query: palletPrint.zUploadCodes }), palletPrint.uploadLotCodes)
router.get('/pallet-prints',  requireAnyPerm(['pallet_print', 'view'], ['pallet_print', 'history'], ['pallet_print', 'audit'], ['pallet_print', 'reprint']),
  validate({ query: palletPrint.zPrintListQuery }), palletPrint.listPrints)
// Tra sổ in theo TẬP mã pallet — mã trong THÂN request (500 mã tem V2 trên URL ≈ 43 KB ⇒ request đứt). Chỉ đọc: cùng quyền với GET.
router.post('/pallet-prints/lookup', requireAnyPerm(['pallet_print', 'view'], ['pallet_print', 'history'], ['pallet_print', 'audit'], ['pallet_print', 'reprint']),
  validate({ body: palletPrint.zPrintLookup }), palletPrint.lookupPrints)

// Dồn / Tách pallet
router.get('/pallet-ops',          requirePerm('pallet_ops', 'view'),    palletOps.listOps)
// ST-44 (15/12): kiểu từng trường — mã tem là số (`123`) hay danh sách là chuỗi trước đây nổ `.trim()` / `.map` thành 500.
// `.passthrough()`: chỉ gác kiểu, không bỏ trường khác (putaway_override_reason, qty_semantics…).
const zPalletCode = z.string().max(200)
const zOptId = z.string().max(200).nullable().optional()
router.post('/pallet-ops/merge',   requirePerm('pallet_ops', 'merge'),
  validate({ body: z.object({ target_pallet_code: zPalletCode.optional(), child_pallet_codes: z.array(zPalletCode).max(2000).optional(), warehouse_id: zOptId }).passthrough() }),
  palletOps.mergePallets)
router.post('/pallet-ops/ungroup', requirePerm('pallet_ops', 'ungroup'),
  validate({ body: z.object({ pallet_codes: z.array(zPalletCode).max(2000).optional(), warehouse_id: zOptId }).passthrough() }),
  palletOps.ungroupPallets)
router.post('/pallet-ops/split',   requirePerm('pallet_ops', 'split'),
  validate({ body: z.object({ source_pallet_code: zPalletCode.optional(), children: z.array(z.object({ qty: z.number().finite() }).passthrough()).max(500).optional(),
    warehouse_id: zOptId, location_id: zOptId }).passthrough() }),
  palletOps.splitPallet)
router.post('/pallet-ops/:id/undo', requireAnyPerm(['pallet_ops', 'merge'], ['pallet_ops', 'ungroup'], ['pallet_ops', 'split']), palletOps.undoOp)

// Warehouse zones (khu vực kho)
router.get('/zones',         zone.listZones)
// ST-44 (15/12): tên khu là số / cờ hoạt động là chuỗi trước đây nổ `.trim()` thành 500. Sức chứa và loại kho do controller tự kiểm.
const zZoneMaxPallets = z.union([z.number(), z.string().max(20), z.null()]).optional()
router.post('/zones',        requirePerm('wms_settings', 'manage_zone'),
  validate({ body: z.object({ warehouse_id: z.string().max(200).optional(), name: z.string().max(200).optional(), code: z.string().max(50).nullable().optional(),
    max_pallets: zZoneMaxPallets }).passthrough() }),
  zone.createZone)
router.put('/zones/:id',     requirePerm('wms_settings', 'manage_zone'),
  validate({ body: z.object({ name: z.string().max(200).optional(), is_active: z.boolean().optional(), max_pallets: zZoneMaxPallets }).passthrough() }),
  zone.updateZone)
router.delete('/zones/:id',  requirePerm('wms_settings', 'manage_zone'), zone.deleteZone)

// Inbound plan lines (kế hoạch nhập chuyển kho — sửa trong tab Kế hoạch của TMS Bookings,
// gate FE bằng tms_plan → BE dùng requireAnyPerm để KH nhập đi cùng quyền tms_plan, tránh 403 giữa chừng khi lưu)
// Sửa/xóa dòng KH nhập cũng nằm trong flow "Sửa đơn" của TMS Bookings (FE gate tms_plan.edit)
// → nhận thêm tms_plan.edit, tránh user có quyền Sửa đơn bấm lưu bị 403 giữa chừng.
// inbound_plan chỉ còn view + edit (create/delete/cancel đã bỏ — mồ côi, không UI nào cấp trải nghiệm dùng).
// + inbound.create: form Nhập kho đọc kế hoạch nhập của lệnh để điền sẵn (rà Gemini 10/12 — người nhập kho bị 403).
router.get('/inbound-plan',         requireAnyPerm(['inbound_plan', 'view'],   ['tms_plan', 'view'], ['inbound', 'create']), inboundPlan.listPlanLines)
router.post('/inbound-plan',        requirePerm('tms_plan', 'upload_inbound'),   inboundPlan.createPlanLine)
router.post('/inbound-plan/bulk',           requirePerm('tms_plan', 'upload_inbound'), inboundPlan.bulkCreatePlanLines)
// Thêm / Sửa đơn nhập ở Đặt lịch xe (nút gác tms_plan.create / tms_plan.edit) ghi dòng hàng qua route này ⇒ nhận cả hai quyền đó
router.post('/inbound-plan/bulk-for-order', requireAnyPerm(['tms_plan', 'upload_inbound'], ['tms_plan', 'create'], ['tms_plan', 'edit']), inboundPlan.bulkCreateForOrder)
router.patch('/inbound-plan/:id',        requireAnyPerm(['inbound_plan', 'edit'], ['tms_plan', 'upload_inbound'], ['tms_plan', 'edit']), inboundPlan.updatePlanLine)
router.patch('/inbound-plan/:id/cancel', requireAnyPerm(['tms_plan', 'upload_inbound'], ['tms_plan', 'edit']), inboundPlan.cancelPlanLine)
router.delete('/inbound-plan/:id',       requireAnyPerm(['tms_plan', 'upload_inbound'], ['tms_plan', 'edit']), inboundPlan.deletePlanLine)

// Mô phỏng camera xe nâng — luồng nhập (2/12): CHỈ ĐỌC, trả 'app sẽ làm gì'. POST vì thân là danh sách cặp pallet / vị trí.
router.post('/forklift-cam/simulate-inbound',           requirePerm('inbound', 'view'), validate({ body: forkliftCam.zCamSimulate }), forkliftCam.simulateInbound)

// Inbound orders (phiếu nhập kho)
router.get('/inbound-orders',                           inbound.listOrders)
// summary/facets PHẢI đứng TRƯỚC '/inbound-orders/:id' (không thì bị :id nuốt).
// Hở đọc như listOrders (CLAUDE.md) — scope kho + loại vẫn cắt trong controller theo JWT.
router.get('/inbound-orders/summary',                   inbound.listOrdersSummary)
router.get('/inbound-orders/facets',                    inbound.listOrdersFacets)
router.post('/inbound-orders',                          requirePerm('inbound', 'create'), validate({ body: inbound.zOrderFields }), inbound.createOrder)
// Nhập nhiều mã (26/11): một chứng từ nhiều mã nhiều NCC ⇒ mỗi mã một phiếu, chung receipt_group — kiểm hết rồi ghi một lô
router.post('/inbound-orders/group',                    requirePerm('inbound', 'create'), validate({ body: inbound.zCreateGroup }), inbound.createOrderGroup)
// Upload Excel chỉ TẠO nhóm mới (26/11) — đầu phiếu gửi kèm file; ?preflight=1 kiểm trước không ghi
router.post('/inbound-orders/group/upload',             requirePerm('inbound', 'create'), validate({ query: inbound.zGroupUploadQuery }), upload.single('file'), excelFromStorage, inbound.uploadOrderGroup)
// Thao tác CẢ NHÓM (26/11): huỷ phiếu chưa có hàng · hoàn thành phiếu đã nhận · Sửa nhóm đổi NCC / vị trí cho phiếu chưa quét (?preview=1 = xem trước)
router.post('/inbound-orders/group/:group/cancel',      requirePerm('inbound', 'cancel'),   validate({ params: inbound.zGroupParams, query: inbound.zGroupActQuery }), inbound.cancelOrderGroup)
router.post('/inbound-orders/group/:group/complete',    requirePerm('inbound', 'complete'), validate({ params: inbound.zGroupParams, query: inbound.zGroupActQuery }), inbound.completeOrderGroup)
router.patch('/inbound-orders/group/:group',            requirePerm('inbound', 'edit'),     validate({ params: inbound.zGroupParams, body: inbound.zGroupPatch }), inbound.patchOrderGroup)
// Phiếu nhập chung (26/11): đầu phiếu + dòng mã + mọi pallet — cùng gác phạm vi kho + loại hàng như thao tác cả nhóm
router.get('/inbound-receipts/:group',                  requirePerm('inbound', 'view'),     validate({ params: inbound.zGroupParams }), inbound.getReceipt)
router.get('/inbound-orders/:id',                       inbound.getOrder)
// NHẬP UPLOAD (27/12): nạp file số đã nhập thực tế → lô → chia pallet → tạo tem → in → nhập kho không quét.
// upload = nạp / chia / tạo + in tem / không nhập / hủy · upload_receive = ghi tồn kho từ lô.
router.post('/inbound-uploads/upload',                  requirePerm('inbound', 'upload'), validate({ query: inboundUpload.zUploadQuery }), upload.single('file'), excelFromStorage, inboundUpload.uploadBatches)
router.get('/inbound-uploads',                          requirePerm('inbound', 'view'), validate({ query: inboundUpload.zListQuery }), inboundUpload.listBatches)
router.get('/inbound-uploads/:id',                      requirePerm('inbound', 'view'), validate({ params: inboundUpload.zBatchParams }), inboundUpload.getBatch)
router.patch('/inbound-uploads/:id/lines/:lineId',      requirePerm('inbound', 'upload'), validate({ params: inboundUpload.zLineParams, body: inboundUpload.zLinePatch }), inboundUpload.patchLine)
router.post('/inbound-uploads/:id/confirm',             requirePerm('inbound', 'upload'), validate({ params: inboundUpload.zBatchParams, body: inboundUpload.zConfirm }), inboundUpload.confirmBatch)
router.post('/inbound-uploads/:id/receive',             requirePerm('inbound', 'upload_receive'), validate({ params: inboundUpload.zBatchParams, body: inboundUpload.zReceive }), inboundUpload.receiveBatch)
router.post('/inbound-uploads/:id/skip',                requireAnyPerm(['inbound', 'upload'], ['inbound', 'upload_receive']), validate({ params: inboundUpload.zBatchParams, body: inboundUpload.zSkip }), inboundUpload.skipPallets)
router.post('/inbound-uploads/:id/cancel',              requirePerm('inbound', 'upload'), validate({ params: inboundUpload.zBatchParams, body: inboundUpload.zCancel }), inboundUpload.cancelBatch)
router.get('/inbound-uploads/:id/prints',               requirePerm('inbound', 'view'), validate({ params: inboundUpload.zBatchParams }), inboundUpload.listPrints)
router.post('/inbound-uploads/:id/prints',              requirePerm('inbound', 'upload'), validate({ params: inboundUpload.zBatchParams, body: inboundUpload.zPrint }), inboundUpload.printPallets)
router.patch('/inbound-orders/:id',                     requirePerm('inbound', 'edit'), validate({ body: inbound.zOrderFields }), inbound.updateOrder)
router.patch('/inbound-orders/:id/location',            requireAnyPerm(['inbound', 'edit_pallet'], ['inbound', 'force_edit_pallet']), inbound.setOrderLocation)
router.post('/inbound-orders/:id/complete',             requireAnyPerm(['inbound', 'complete'], ['tms_plan', 'confirm_receipt']), inbound.receiptPermOnlyTransfer('complete'), inbound.completeOrder)
router.post('/inbound-orders/:id/uncomplete',           requirePerm('inbound', 'uncomplete'), inbound.uncompleteOrder)
// confirm_receipt: người nhận chuyển kho hủy DÒNG NSX thừa / xóa số vừa lưu ngay trên panel tab Chuyển kho
router.post('/inbound-orders/:id/cancel',               requireAnyPerm(['inbound', 'cancel'], ['tms_plan', 'confirm_receipt']), inbound.receiptPermOnlyTransfer('cancel'), inbound.cancelOrder)
router.post('/inbound-orders/:id/check-scan',           requireAnyPerm(['inbound', 'scan'], ['tms_plan', 'confirm_receipt']), inbound.receiptPermOnlyTransfer('scan'), inbound.checkScanQR)
router.post('/inbound-orders/:id/scan',                 requireAnyPerm(['inbound', 'scan'], ['tms_plan', 'confirm_receipt']), inbound.receiptPermOnlyTransfer('scan'), inbound.scanQR)
router.post('/inbound-orders/:id/scan-manual',          requireAnyPerm(['inbound', 'scan'], ['tms_plan', 'confirm_receipt']), inbound.receiptPermOnlyTransfer('scan'), inbound.scanManual)
router.patch('/inbound-orders/:id/entries/:entryId',    requireAnyPerm(['inbound', 'edit_pallet'], ['inbound', 'force_edit_pallet']), inbound.updateEntry)
router.delete('/inbound-orders/:id/entries/:entryId',   requireAnyPerm(['inbound', 'delete_pallet'], ['inbound', 'force_delete_pallet'], ['tms_plan', 'confirm_receipt']), inbound.receiptPermOnlyTransfer('delete_pallet', 'force_delete_pallet'), inbound.removeEntry)
router.delete('/inbound-orders/:id/entries',            requireAnyPerm(['inbound', 'delete_pallet'], ['inbound', 'force_delete_pallet']), inbound.removeEntries)
// NHẬP HÀNG TRẢ VỀ (26/10) — lập phiếu = inbound.create; nhận hàng lẻ theo tem gốc = inbound.scan (cùng quyền quét nhập)
router.get('/inbound-returns/trips',                    requirePerm('inbound', 'create'), validate({ query: inboundReturn.zReturnTripsQuery }), inboundReturn.searchReturnTrips)
router.get('/inbound-returns/trips/:gdoId',             requirePerm('inbound', 'create'), inboundReturn.getReturnTrip)
router.post('/inbound-returns',                         requirePerm('inbound', 'create'), validate({ body: inboundReturn.zCreateReturn }), inboundReturn.createReturn)
router.get('/inbound-returns/by-order/:id',             requirePerm('inbound', 'view'), inboundReturn.getReturnByOrder)
router.post('/inbound-orders/:id/return-loose',         requirePerm('inbound', 'scan'), validate({ body: inboundReturn.zReturnLoose }), inboundReturn.receiveReturnLoose)
// Thống kê hàng trả về · hàng NPP chuyển về (gắn lý do / đợt) · đợt thu hồi (26/10 tối)
router.get('/inbound-returns/report',                   requirePerm('inbound', 'view'), validate({ query: inboundReturn.zReturnReportQuery }), inboundReturn.returnReport)
// gắn lý do hàng NPP chuyển về là điều kiện HOÀN THÀNH phiếu ⇒ người nhận ở tab Chuyển kho (tms_plan.confirm_receipt) cũng phải làm được
router.get('/inbound-returns/npp/:gdoId',               requireAnyPerm(['inbound', 'view'], ['tms_plan', 'confirm_receipt']), inboundReturn.getNppReturn)
router.patch('/inbound-returns/npp/:gdoId',             requireAnyPerm(['inbound', 'create'], ['tms_plan', 'confirm_receipt']), validate({ body: inboundReturn.zNppTag }), inboundReturn.tagNppReturn)
router.get('/recalls',                                  requireAnyPerm(['inbound', 'view'], ['tms_plan', 'confirm_receipt']), inboundReturn.listRecalls)
router.post('/recalls',                                 requirePerm('inbound', 'recall_manage'), validate({ body: inboundReturn.zRecallCreate }), inboundReturn.createRecall)
router.patch('/recalls/:id',                            requirePerm('inbound', 'recall_manage'), validate({ body: inboundReturn.zRecallUpdate }), inboundReturn.updateRecall)
router.get('/recalls/:id/breakdown',                    requirePerm('inbound', 'view'), inboundReturn.recallBreakdown)

// Inventory (tồn kho)
router.get('/inventory/facets',                   inventory.listFacets)
router.get('/inventory/summary',                   inventory.summaryInventory)   // tổng hợp theo mã — phải trước /:id
router.get('/inventory/export',                    requirePerm('inventory', 'export'), inventory.exportInventory)  // phải trước /:id
// Kiểm kê luân phiên ABC (06/08) — chỉ đọc + prefill bộ lọc, không API write → stocktake.view
router.get('/stocktake/cycle',                     requirePerm('stocktake', 'view'), cycleCount.getCycleCount)
router.get('/inventory/stocktake-entries',         requirePerm('stocktake', 'view'), inventory.stocktakeEntries)   // phải trước /:id
router.get('/inventory/stocktake-log',             requirePerm('stocktake', 'view'), inventory.stocktakeLog)       // lịch sử kiểm (phải trước /:id)
// Lịch sử chuyển vị trí — tab Lịch sử của màn Chuyển vị trí (người chuyển xem được, không đòi quyền kiểm kê)
router.get('/inventory/move-log',                  requireAnyPerm(['inventory', 'move_location'], ['stocktake', 'view']), inventory.moveLog)
// SỔ PALLET (17/09) — "pallet này ai đã tác động vào": hợp nhất 7 sổ sẵn có, chỉ ĐỌC.
// Ai đang làm việc trong kho đều tra được; controller vẫn cắt phạm vi kho + loại hàng.
router.get('/inventory/pallet-ledger',             requireAnyPerm(['inventory', 'view'], ['directed_work', 'view'], ['stocktake', 'view']), inventory.palletLedger)
router.get('/inventory',                          inventory.listInventory)
router.get('/inventory/:id',                      inventory.getInventoryEntry)
// 29/09: vé đẩy file Excel > 4MB thẳng lên Storage (Vercel chặn thân > 4,5MB) — ai có quyền nạp bất kỳ cửa Excel nào thì xin được vé
router.post('/uploads/sign', requireAnyPerm(['outbound', 'import'], ['external_do_sap', 'create'], ['external_khvc', 'create'], ['inventory', 'import'], ['materials', 'import'], ['suppliers', 'import'], ['tms_companies', 'import'], ['locations', 'import'], ['freight', 'manage'], ['warehouse_cost', 'edit'], ['production', 'manage_recipe'], ['inbound', 'create'], ['inbound', 'upload']),
  validate({ body: z.object({ filename: zText(1, 200) }) }), signExcelUpload)
router.post('/inventory/upload',                  requirePerm('inventory', 'import'), upload.single('file'), excelFromStorage, inventory.uploadExcel)
// Tra pallet theo QR — dùng chung 2 màn: Kiểm kê (stocktake.scan) + Chuyển vị trí quét QR
// (inventory.move_location — người chuyển vị trí không bắt buộc có quyền kiểm kê)
router.post('/inventory/stocktake-check',          requireAnyPerm(['stocktake', 'scan'], ['inventory', 'move_location']), inventory.stocktakeCheck)
router.patch('/inventory/bulk-qa',                requirePerm('inventory', 'qa_update'), inventory.bulkUpdateQA)
router.patch('/inventory/bulk-ncc',               requirePerm('inventory', 'update_ncc'), inventory.bulkUpdateNcc)
router.patch('/inventory/bulk-location',          requirePerm('inventory', 'move_location'), inventory.bulkTransferLocation)
router.patch('/inventory/bulk-material',          requirePerm('inventory', 'recode'), inventory.bulkTransferMaterial)
router.patch('/inventory/bulk-production-date',   requirePerm('inventory', 'update_prod_date'), inventory.bulkUpdateProductionDate)
// Ép kiểu TẠI RÌA (18/09): `actor_name` là SỐ thì `.trim()` trong controller ném TypeError ⇒ 500
// UNCAUGHT (fuzz bắt được). Đúng lớp lỗi "body sai kiểu" mà `validate` sinh ra để chặn — khai schema
// rẻ hơn kiểm kiểu tay ở từng dòng, và chặn TRƯỚC khi vào controller.
router.patch('/inventory/:id/adjust',             requirePerm('inventory', 'adjust'),
  validate({ body: z.object({
    adjustment: z.number().finite(),
    again: z.boolean().optional(),
    note: zText(0, 500).optional().nullable(),
    actor_name: zText(0, 200).optional().nullable(),
    employee_id: zText(0, 100).optional().nullable(),
    stocktake_by: zText(0, 100).optional().nullable(),
    qty_semantics: zText(0, 20).optional(),
  }).passthrough() }), inventory.adjustInventory)
router.get('/inventory/:id/adjustment-log',       inventory.listAdjustmentLog)
router.patch('/inventory/:id/unflag',             requirePerm('stocktake', 'complete'), inventory.unflagEntry)
router.post('/inventory/:id/stocktake',           requirePerm('stocktake', 'scan'),
  validate({ params: z.object({ id: zText(1, 200) }), body: z.object({
    employee_id: zText(0, 200).nullable().optional(), new_location_id: zText(0, 200).nullable().optional(),
    physical_count: z.number().finite().min(0).nullable().optional(), expected_app_qty: z.number().finite().min(0).nullable().optional(),
  }).passthrough() }), inventory.stocktakeEntry)

// Loose picking (nhặt lẻ)
router.get('/loosepicking/facets',                            requirePerm('loosepicking', 'view'), outbound.getLoosePickingFacets)   // phải trước '/loosepicking'
router.get('/loosepicking',                                   requirePerm('loosepicking', 'view'), outbound.listLoosePickingItems)
router.post('/loosepicking/recalc',                           requirePerm('loosepicking', 'recalc'), outbound.recalcLoosePicking)   // tính lại loose theo setting — chuyến CHƯA bắt đầu

// Outbound (chuyến xe / xuất kho)
router.get('/outbound',                                       requirePerm('outbound', 'view'), outbound.listGDOs)
// summary/facets của list Xuất — cùng quyền view như list (scope kho + loại cắt trong controller)
router.get('/outbound/summary',                               requirePerm('outbound', 'view'), outbound.listGDOsSummary)
router.get('/outbound/facets',                                requirePerm('outbound', 'view'), outbound.listGDOsFacets)
router.post('/outbound',                                      requirePerm('outbound', 'create'), outbound.createGDO)
router.post('/outbound/upload',                               requirePerm('outbound', 'import'), upload.single('file'), excelFromStorage, outbound.uploadExcel)
// 2 nút nạp NGUỒN đã chuyển sang trang "Dữ liệu bên ngoài" (user chốt 02/08) → nhận quyền của CHÍNH
// tab đang nạp (external_do_sap.create / external_khvc.create) HOẶC outbound.import như trước, để
// điều vận không phải xin thêm quyền Xuất kho chỉ để nạp dữ liệu nguồn.
router.post('/outbound/upload-vl06o',                         requireAnyPerm(['outbound', 'import'], ['external_do_sap', 'create']), upload.single('file'), excelFromStorage, outbound.uploadVl06o)   // raw SAP → erp_outbound_orders
router.post('/outbound/upload-khvc',                          requireAnyPerm(['outbound', 'import'], ['external_khvc', 'create']), upload.single('file'), excelFromStorage, outbound.uploadKhvc)      // KHVC join raw → GDO/DO/Item
router.post('/outbound/quick-export',                         requirePerm('outbound', 'quick_export'), outbound.quickExportGDO)   // Tạo & Xuất luôn (hàng không tem)
router.post('/outbound/:gdoId/quick-export',                  requirePerm('outbound', 'quick_export'), outbound.quickExportExistingGDO)   // Xuất luôn trên GDO đã lưu (QTY/NONE)
router.get('/outbound/employees',                             requirePerm('outbound', 'view'), outbound.getWarehouseEmployees)
// form Tạo / Sửa đơn: ship-to trỏ kho nào (chuyến nội bộ miễn ĐVVT / Loại xe / biển số) — không cần quyền Khách hàng (C137)
router.get('/outbound/shipto-dest',                           requirePerm('outbound', 'view'), validate({ query: z.object({ shipto: zText(1, 40) }) }), outbound.getShiptoDest)
// Control Tower — giám sát vận hành trong ngày (đọc-only, RPC aggregate)
router.get('/control-tower',                                  requirePerm('control_tower', 'view'), controlTower.getControlTower)
// Slotting (Tối ưu vị trí) — phân tích ABC + kế hoạch sắp xếp lại kho
router.get('/slotting',                                       requirePerm('slotting', 'view'),     slotting.getSlotting)
router.get('/slotting/plans',                                 requirePerm('slotting', 'view'),     slotting.listPlans)
router.get('/slotting/plans/:id',                             requirePerm('slotting', 'view'),     slotting.getPlan)
router.post('/slotting/plans/preview',                        requirePerm('slotting', 'plan'),     slotting.previewPlan)
router.post('/slotting/plans',                                requirePerm('slotting', 'plan'),     slotting.createPlan)
// Hoàn thành / Hủy / Mở lại = 3 quyền riêng (tách 05/08) — controller kiểm đúng quyền theo status body
router.patch('/slotting/plans/:id',                           requireAnyPerm(['slotting', 'complete'], ['slotting', 'cancel'], ['slotting', 'reopen']), slotting.updatePlan)
// Quét thực hiện lệnh kế hoạch = thao tác CHUYỂN VỊ TRÍ pallet → dùng đúng quyền inventory.move_location (cross-module)
router.post('/slotting/plans/:id/scan-move',                  requirePerm('inventory', 'move_location'), slotting.scanMovePlanPallet)
router.delete('/slotting/plans/:id',                          requirePerm('slotting', 'delete'),   slotting.deletePlan)
router.patch('/slotting/zone-config/:id',                     requirePerm('slotting', 'configure'), slotting.updateZoneConfig)

// ─── SƠ ĐỒ KHO (08/09) — bản vẽ 2D: khung lưới + vị trí/cửa/bãi đặt lên lưới; nền cho Directed Work ───
// Mọi route đều có :warehouseId → controller kiểm phạm vi kho (403) + id rác/không có kho (404) trước khi làm gì.
// ── VIỆC CẦN LÀM (Directed Work 1c, 10/09) — 3 bảng theo vai ──────────────────────────────────
router.get('/directed/board',                                 requirePerm('directed_work', 'view'),    directed.getBoard)
router.get('/directed/inbox',                                 requirePerm('directed_work', 'view'),    directed.getInbox)        // hộp việc theo người (đợt C, 12/09)
router.get('/directed/supervision',                           requirePerm('directed_work', 'replan'),  directed.getSupervision)  // giám sát: ai đang làm · % đúng kế hoạch
router.post('/directed/tasks/confirm',                        requirePerm('directed_work', 'confirm'), directed.confirm)
router.post('/directed/tasks/claim',                          requirePerm('directed_work', 'confirm'),                    // "Nhận" việc chung = bước trước của ✓ Xong (12/09)
  validate({ body: z.object({ task_ids: z.array(zText(1, 100)).min(1).max(200), undo: z.boolean().optional() }) }), directed.claim)
router.post('/directed/gdos/:id/replan',                      requirePerm('directed_work', 'replan'),  directed.replan)
router.get('/directed/loose-route',                           requireAnyPerm(['loosepicking', 'view'], ['directed_work', 'view']), directed.getLooseRoute)   // đường đi nhặt lẻ A→B→C của một chuyến (14/09)

router.get('/warehouse-map/:warehouseId',                     requirePerm('warehouse_map', 'view'), warehouseMap.getWarehouseMap)
router.get('/warehouse-map/:warehouseId/occupancy',           requirePerm('warehouse_map', 'view'), warehouseMap.getMapOccupancy)
router.get('/warehouse-map/:warehouseId/find',                requirePerm('warehouse_map', 'view'), warehouseMap.findOnMap)
router.put('/warehouse-map/:warehouseId',                     requirePerm('warehouse_map', 'edit'), warehouseMap.saveWarehouseMapFrame)
router.patch('/warehouse-map/:warehouseId/cells',             requirePerm('warehouse_map', 'edit'), warehouseMap.assignCells)
router.patch('/warehouse-map/:warehouseId/footprint',         requirePerm('warehouse_map', 'edit'), warehouseMap.setFootprintRack)
router.post('/warehouse-map/:warehouseId/objects',            requirePerm('warehouse_map', 'edit'), warehouseMap.createMapObject)
router.patch('/warehouse-map/:warehouseId/objects/:id',       requirePerm('warehouse_map', 'edit'), warehouseMap.renameMapObject)
router.delete('/warehouse-map/:warehouseId/objects/:id',      requirePerm('warehouse_map', 'edit'), warehouseMap.deleteMapObject)

// ─── FILL HÀNG phục vụ nhặt lẻ (04/08; v3 gom lệnh theo DATE 05/08) ─────────
// Quét thực hiện GHI location_id, nhưng phạm vi bị chặn cứng ở BE: đúng mã + đúng DATE của dòng
// lệnh, đích phải là vị trí nhặt lẻ nhận đúng Loại kho. Cùng tiền lệ `leftover_location_id` bên
// Xuất kho — người đi hạ hàng phải làm được việc của mình (kể cả đổi vị trí đến ngay màn quét);
// đổi vị trí pallet BẤT KỲ ngoài lệnh vẫn phải `inventory.move_location`.
// Trung tâm cảnh báo (Đợt 2 roadmap 06/08) — mỗi nút 1 quyền: view=xem, ack=đánh dấu đã biết
router.get('/alerts',                                         requirePerm('alerts', 'view'),  alerts.listAlerts)
// Quét TÁCH khỏi GET /alerts (21/08) — người mở trang không phải chờ lượt quét 6 rule (~1,9s).
router.post('/alerts/scan',                                   requirePerm('alerts', 'view'),  alerts.scanAlerts)
router.post('/alerts/:id/ack',                                requirePerm('alerts', 'ack'),   alerts.ackAlert)
router.delete('/alerts/:id/ack',                              requirePerm('alerts', 'ack'),   alerts.unackAlert)

router.get('/fill/demand',                                    requirePerm('fill', 'view'),    autoFill.beforeDemand, fill.getFillDemand)
router.get('/fill/candidates',                                requirePerm('fill', 'view'),    fill.getFillCandidates)
router.get('/fill/orders',                                    requirePerm('fill', 'view'),    fill.listFillOrders)
router.get('/fill/orders/:id',                                requirePerm('fill', 'view'),    fill.getFillOrder)
router.get('/fill/report',                                    requirePerm('fill', 'view'),    fill.getFillReport)
router.get('/fill/pick-face-locations',                       requirePerm('fill', 'view'),    fill.listPickFaceLocations)
// Ô chọn người nhận lệnh — dùng lại controller danh sách nhân sự theo kho (read-only) của Xuất kho
router.get('/fill/employees',                                 requirePerm('fill', 'assign'),  outbound.getWarehouseEmployees)
router.post('/fill/orders',                                   requirePerm('fill', 'plan'),    fill.createFillOrder)
// "Chạy ngay" bộ tự ra lệnh (15/09) — cùng quyền với nút ra lệnh tay vì nó tạo đúng thứ đó
router.post('/fill/auto',                                     requirePerm('fill', 'plan'),
  validate({ body: z.object({ warehouse_id: zText(1, 100), date: zText(10, 10).optional() }) }), autoFill.runAutoFill)
router.post('/fill/scan',                                     requirePerm('fill', 'execute'), fill.scanFill)
// Gán người (assign) và đổi vị trí đích (plan) đi chung 1 route → controller tự kiểm TỪNG quyền
// Gán người ≠ đổi vị trí đến ≠ hủy = 3 quyền riêng (tách 05/08 — controller kiểm đúng field)
// Gán CẢ LỆNH NGÀY cho một người ("nhận kế hoạch cả ngày", 15/09) — cùng quyền với gán từng dòng
router.patch('/fill/orders/:id',                              requirePerm('fill', 'assign'),
  validate({ body: z.object({ assignee_id: zText(1, 100).nullable() }) }), fill.assignFillOrder)
// Chốt ngày: đóng sổ lệnh của ngày, huỷ nốt dòng chưa thực hiện (cùng quyền với ra lệnh)
router.post('/fill/orders/:id/close',                         requirePerm('fill', 'plan'),
  validate({ params: z.object({ id: zText(1, 100) }) }), fill.closeFillOrder)
router.patch('/fill/tasks/:id',                               requireAnyPerm(['fill', 'assign'], ['fill', 'change_dest']), fill.updateFillTask)
router.delete('/fill/tasks/:id',                              requirePerm('fill', 'cancel'),  fill.cancelFillTask)
router.delete('/fill/orders/:id',                             requirePerm('fill', 'cancel'),  fill.cancelFillOrder)

// ─── Xe nâng: check list an toàn hàng ngày + đồng hồ giờ vận hành ───────────
router.get('/forklifts',            requirePerm('forklift', 'view'),           forklift.listForklifts)
router.post('/forklifts',           requirePerm('forklift', 'manage_vehicle'), forklift.createForklift)
router.patch('/forklifts/:id',      requirePerm('forklift', 'manage_vehicle'), forklift.updateForklift)
router.delete('/forklifts/:id',     requirePerm('forklift', 'manage_vehicle'), forklift.deleteForklift)
router.get('/forklift-items',       requirePerm('forklift', 'view'),           forklift.listChecklistItems)
router.post('/forklift-items',      requirePerm('forklift', 'manage_item'),    forklift.createChecklistItem)
router.patch('/forklift-items/:id', requirePerm('forklift', 'manage_item'),    forklift.updateChecklistItem)
router.delete('/forklift-items/:id',requirePerm('forklift', 'manage_item'),    forklift.deleteChecklistItem)
router.get('/forklift-board',       requirePerm('forklift', 'view'),           forklift.getBoard)
router.post('/forklift-logs',       requirePerm('forklift', 'check'),          forklift.saveLog)
router.get('/forklift-logs',        requirePerm('forklift', 'view'),           forklift.listLogs)   // ma trận 1 xe (ĐẶT TRƯỚC /:id)
router.get('/forklift-logs/:id',    requirePerm('forklift', 'view'),           forklift.getLog)
router.delete('/forklift-logs/:id', requirePerm('forklift', 'delete_check'),   forklift.deleteLog)
router.get('/forklift-report',      requirePerm('forklift', 'view'),           forklift.getReport)

// ─── Sổ đóng gói điện tử (11/08) — /board đặt TRƯỚC route param nếu sau này có /:id ───
// AI Vision đọc date/giờ thùng — cùng ngữ cảnh quét ghi sổ; lỗi/chưa cấu hình = 422 → FE rơi về OCR local
router.post('/packing/vision-ocr',     requireAnyPerm(['packing', 'record'], ['traceability', 'investigate']), vision.visionOcr)   // AI đọc giờ từ ảnh — dùng chung cho Sổ đóng gói + Điều tra truy vết
router.get('/packing-logs/board',      requirePerm('packing', 'view'),   packing.getBoard)
router.get('/packing-logs',            requirePerm('packing', 'view'),   packing.listLogs)
router.post('/packing-logs/open',      requirePerm('packing', 'record'), packing.openLog)
router.post('/packing-logs/:id/close', requirePerm('packing', 'record'), packing.closeLog)
router.patch('/packing-logs/:id',      requirePerm('packing', 'edit'),   packing.updateLog)
router.post('/packing-logs/:id/cancel',requirePerm('packing', 'cancel'), packing.cancelLog)
// Máy quấn ↔ Sổ đóng gói ↔ Nhập kho: CHỈ ĐỌC (POST vì danh sách mã dài) — đọc cả hai sổ nên cần quyền xem cả hai
router.post('/wrap-compare',           requirePerm('packing', 'view'), requirePerm('inbound', 'view'), validate({ body: zWrapCompare }), wrapCompare)
// Trang sổ (packing_runs) — MỞ TRANG trước mới quét tem; mở/đóng/sửa/hủy = quyền open_run riêng
router.get('/packing-runs/board',       requirePerm('packing', 'view'),     packing.getRunBoard)
router.get('/packing-runs',             requirePerm('packing', 'view'),     packing.listRuns)
router.get('/packing-runs/:id',         requirePerm('packing', 'view'),     packing.getRun)
router.post('/packing-runs',            requirePerm('packing', 'open_run'), packing.openRun)
router.post('/packing-runs/:id/close',  requirePerm('packing', 'open_run'), packing.closeRun)
router.patch('/packing-runs/:id',       requirePerm('packing', 'open_run'), packing.updateRun)
router.post('/packing-runs/:id/cancel', requirePerm('packing', 'open_run'), packing.cancelRun)
// Sửa / khai bù lượng rút bồn của trang ĐÃ ĐÓNG — packing.edit ("sửa sau khi đóng"), không phải open_run
router.post('/packing-runs/:id/tank-draw', requirePerm('packing', 'edit'),
  validate({ body: z.object({ tank_qty: z.number().min(0).max(10_000_000), reason: zText(1, 500) }) }), packing.redrawRun)

// MES giai đoạn 1 (14/11) — mẻ chế biến · rút NVL · bồn · truy xuất sản xuất (docs/plans/MES_PHASE1_PLAN.md)
const P = (a: string) => requirePerm('production', a)
// 27/12 bảo mật công thức: Báo cáo NVL (tổng quan · chu kỳ · dữ liệu thô) cho biết nguyên liệu từng mẻ = công thức ⇒ cần quyền Xem công thức.
// Danh sách mã của một công thức chỉ cho người lập / duyệt / sửa phiếu mẻ (người đổ bồn, người chỉ xem không cần).
const SEE_FORMULA = requireAnyPerm(['production', 'view_recipe'], ['production', 'manage_recipe'])
const RECIPE_USERS: [string, string][] = [['production', 'view_recipe'], ['production', 'manage_recipe'], ['production', 'open_batch'], ['production', 'approve_qa'], ['production', 'edit_requirement']]
router.get('/production/batches',                  P('view'),       validate({ query: production.zBatchListQuery }), production.listBatches)
// 27/11: kho KHÔNG định mức do QA lập mẻ (approve_qa) — controller chốt quyền theo chế độ của kho / mẻ
const OPEN_OR_QA = requireAnyPerm(['production', 'open_batch'], ['production', 'approve_qa'])
router.get('/production/batches/next-code',        OPEN_OR_QA, validate({ query: production.zNextCodeQuery }), production.nextCode)
router.get('/production/batches/dich-parents',     OPEN_OR_QA, validate({ query: production.zDichParentsQuery }), production.dichParents)
router.get('/production/batches/:id',              P('view'),       production.getBatch)
router.post('/production/batches',                 OPEN_OR_QA, validate({ body: production.zBatchCreate }), production.createBatch)
router.patch('/production/batches/:id',            OPEN_OR_QA, validate({ body: production.zBatchUpdate }), production.updateBatch)
router.put('/production/batches/:id/forms',       requireAnyPerm(['production', 'open_batch'], ['production', 'approve_lead'], ['production', 'approve_qa']), validate({ body: production.zBatchForms }), production.setBatchForms)
// (18/11) bỏ "Đóng mẻ" / "Mở lại" — user: không phải bước cần để đổ bồn; mẻ xong = đã nạp BTP vào bồn (tình trạng mes_batch_stage)
// huỷ mẻ đã cấp NVL (25/11): hoàn từng dòng về đúng lô + chặn phần không tái dùng — controller đòi thêm production.reverse khi có dòng cấp
router.post('/production/batches/:id/cancel',      OPEN_OR_QA, validate({ body: production.zBatchCancel }), production.cancelBatch)
const REQ_OR_QA = requireAnyPerm(['production', 'edit_requirement'], ['production', 'approve_qa'])
router.put('/production/batches/:id/requirements', REQ_OR_QA, validate({ body: production.zRequirements }), production.setRequirements)
router.post('/production/batches/:id/apply-recipe', REQ_OR_QA, validate({ body: production.zApplyRecipe }), production.applyRecipe)
router.get('/production/process-forms',            P('view'),       production.listProcessForms)
router.put('/production/process-forms/:code',      P('configure'), sharedKitchens,  validate({ params: production.zProcessFormParams, body: production.zProcessFormPut }), production.putProcessForm)
router.put('/production/batches/:id/process-log/:form', P('process_log'), validate({ params: production.zProcessLogParams, body: production.zProcessLogPut }), production.putProcessLog)
router.post('/production/batches/:id/process-log/:form/confirm', P('qa_release'), validate({ params: production.zProcessLogParams, body: production.zProcessLogConfirm }), production.confirmProcessLog)
router.get('/production/shift-reports',            P('view'),         validate({ query: production.zShiftListQuery }), production.listShiftReports)
router.post('/production/shift-reports',           P('shift_report'), validate({ body: production.zShiftOpen }), production.openShiftReport)
router.get('/production/shift-reports/:id',        P('view'),         production.getShiftReport)
router.put('/production/shift-reports/:id',        P('shift_report'), validate({ body: production.zShiftSave }), production.saveShiftReport)
// HÀNG CHẶN (25/11 — NVL đã mất, user chốt): điều chỉnh theo số đếm ca · xoá / bỏ chặn đúng lô = quyền Điều chỉnh tồn (inventory.adjust)
router.get('/production/shift-reports/:id/adjust-plan', requirePerm('inventory', 'adjust'), production.shiftAdjustPlan)
router.post('/production/shift-reports/:id/adjust',  requirePerm('inventory', 'adjust'), validate({ body: production.zShiftAdjust }), production.shiftAdjust)
router.post('/production/blocks/:id/write-off',     requirePerm('inventory', 'adjust'), validate({ body: production.zBlockAct }), production.writeOffBlock)
router.post('/production/blocks/:id/release',       requirePerm('inventory', 'adjust'), validate({ body: production.zBlockAct }), production.releaseBlock)
// sổ chênh lệch tồn (đối chiếu SAP khi kiểm kê) — xem trong Báo cáo NVL; file Excel cần quyền export
router.get('/production/stock-variance',           P('view'),         validate({ query: production.zVarianceQuery }), production.stockVariance)
router.get('/production/stock-variance/export',    P('export'),       validate({ query: production.zVarianceExportQuery }), production.stockVarianceExport)
router.get('/production/cycles',                   SEE_FORMULA,       validate({ query: production.zCycleListQuery }), production.listCycles)
router.get('/production/cycles/report',            SEE_FORMULA,       validate({ query: production.zCycleQuery }), production.cycleReport)
router.get('/production/dashboard',                SEE_FORMULA,       validate({ query: production.zDashQuery }), production.dashboard)
router.get('/production/dashboard/detail',         SEE_FORMULA,       validate({ query: production.zDashDetailQuery }), production.dashboardDetail)
router.get('/production/consumption-raw',          SEE_FORMULA,       validate({ query: production.zRawQuery }), production.consumptionRaw)
router.get('/production/consumption-raw/export',   P('export'), SEE_FORMULA,       validate({ query: production.zRawExportQuery }), production.consumptionRawExport)
router.get('/production/recipes',                  requireAnyPerm(...RECIPE_USERS, ['production', 'configure']),     validate({ query: production.zRecipeListQuery }), production.listRecipes)
router.get('/production/recipes/import-catalog',  P('manage_recipe'), production.recipeImportCatalog)   // trước /:id
router.get('/production/recipes/:id',              requireAnyPerm(...RECIPE_USERS),     production.getRecipe)
// nạp định mức từ Excel (19/11) — kiểm trước ?preflight=1 rồi ghi; file lớn đi qua vé Storage như mọi cửa Excel
router.post('/production/recipes/import',          P('manage_recipe'), sharedKitchens, validate({ query: production.zRecipeImportQuery }), upload.single('file'), excelFromStorage, production.importRecipes)
router.post('/production/recipes',                 P('manage_recipe'), sharedKitchens, validate({ body: production.zRecipeCreate }), production.createRecipe)
router.put('/production/recipes/:id',              P('manage_recipe'), sharedKitchens, validate({ body: production.zRecipePut }), production.putRecipe)
router.post('/production/batches/:id/approve-lead', P('approve_lead'), validate({ body: production.zApprove }), production.approveLead)
router.post('/production/batches/:id/approve-qa',  P('approve_qa'),  validate({ body: production.zApprove }), production.approveQa)
router.post('/production/batches/:id/dich-required', P('approve_qa'), validate({ body: production.zDichRequired }), production.setDichRequired)
router.post('/production/batches/:id/dich-parent',   P('open_batch'), validate({ body: production.zDichParentLink }), production.linkDichParent)
router.post('/production/batches/:id/unfill', P('unfill'), validate({ body: production.zBatchUnfill }), production.unfillBatch)
router.post('/production/batches/:id/stage-tanks', OPEN_OR_QA, validate({ body: production.zBatchStageTanks }), production.setBatchStageTanks)
router.post('/production/batches/:id/labels',      P('print_label'), validate({ body: production.zBatchLabels }), production.batchLabels)
// phiếu theo dõi ghi TỪNG Ô (18/11): bắt đầu phiếu (ghi giờ mốc đầu) · ghi một ô (ô giờ không gửi giá trị = giờ máy chủ)
router.post('/production/batches/:id/process-log/:form/start', P('process_log'), validate({ params: production.zProcessLogParams, body: z.object({}) }), production.startProcessLog)
router.post('/production/batches/:id/process-log/:form/cell', P('process_log'), validate({ params: production.zProcessLogParams, body: production.zProcessLogCell }), production.setProcessLogCell)
router.get('/production/pour-status',              requireAnyPerm(['production', 'pour'], ['production', 'tank_ops']), validate({ query: production.zPourStatusQuery }), production.pourStatus)
router.post('/production/pour-scan',               P('pour'),        validate({ body: production.zPourScan }), production.pourScan)
router.post('/production/tanks/:id/qa',            P('qa_release'),  validate({ body: production.zTankQa }), production.tankQa)
router.get('/production/batches/:id/scan-check',   P('consume'),    validate({ query: production.zScanCheckQuery }), production.scanCheck)
// Lấy ở đâu / tồn theo date của một mã (đọc) — mở được từ bàn của mẻ (xem) lẫn form cấp
router.get('/production/batches/:id/pick-next',    P('view'),       validate({ query: production.zPickNextQuery }), production.pickNext)
router.get('/production/batches/:id/pick-list',    P('view'),       validate({ query: production.zPickListQuery }), production.pickList)
router.post('/production/batches/:id/consume-scan', P('consume'),   validate({ body: production.zConsumeScan }), production.consumeScan)
router.post('/production/batches/:id/consume-lot', P('consume'),    validate({ body: production.zConsumeLot }), production.consumeLot)
// NVL hết hạn (17/11): người cấp gửi QA duyệt · QA duyệt / từ chối (từng tem / lô, từng mẻ)
router.post('/production/batches/:id/expiry-approvals', P('consume'), validate({ body: production.zExpiryRequest }), production.expiryRequest)
router.post('/production/batches/:id/expiry-approvals/decide', P('approve_expired'), validate({ body: production.zExpiryDecide }), production.expiryDecide)
router.post('/production/consumption/:id/reverse', P('reverse'),    validate({ body: production.zReverse }), production.reverseConsumption)
router.get('/production/stock',                    requireAnyPerm(['production', 'consume'], ['outbound', 'create']),   // phiếu xuất ngắn của kho chế biến chọn mã theo tồn
     validate({ query: production.zStockQuery }), production.stock)
router.get('/production/tanks',                    P('view'),       validate({ query: production.zTankListQuery }), production.listTanks)
router.put('/production/tank-layout',              P('manage_tank'), validate({ body: production.zTankLayout }), production.saveTankLayout)
router.get('/production/tanks/:id/movements',      P('view'),       validate({ query: production.zTankMovesQuery }), production.tankMovements)
router.post('/production/tanks',                   P('manage_tank'), validate({ body: production.zTankCreate }), production.createTank)
router.patch('/production/tanks/:id',              P('manage_tank'), validate({ body: production.zTankUpdate }), production.updateTank)
router.post('/production/tanks/:id/fill',          P('tank_ops'),   validate({ body: production.zTankFill }), production.fillTank)
router.post('/production/tanks/:id/adjust',        P('tank_ops'),   validate({ body: production.zTankAdjust }), production.adjustTank)
router.post('/production/tanks/:id/transfer',      P('tank_ops'),   validate({ body: production.zTankTransfer }), production.transferTank)
router.post('/production/tanks/:id/discard',       P('tank_ops'),   validate({ body: production.zTankDiscard }), production.discardTank)
router.post('/production/tanks/:id/draw',          P('tank_ops'),   validate({ body: production.zTankDraw }), production.drawTank)
router.post('/production/tanks/:id/transfer-undo', P('tank_ops'),   validate({ body: production.zTankTransferUndo }), production.undoTransferTank)
// 29/11 LOẠI BỒN · QUY TRÌNH BỒN · mã BTP ⇄ quy trình + mã dịch (ghi = quyền Cài đặt MES)
router.get('/production/tanks/:id/targets',        P('view'),       production.tankTargets)
router.get('/production/tank-types',               P('view'),       prodRoute.listTankTypes)
router.post('/production/tank-types',              P('configure'), sharedKitchens,  validate({ body: prodRoute.zTankTypeCreate }), prodRoute.createTankType)
router.patch('/production/tank-types/:code',       P('configure'), sharedKitchens,  validate({ params: prodRoute.zTankTypeParams, body: prodRoute.zTankTypeUpdate }), prodRoute.updateTankType)
router.get('/production/routes',                   P('view'),       validate({ query: prodRoute.zRouteListQuery }), prodRoute.listRoutes)
router.post('/production/routes',                  P('configure'), sharedKitchens,  validate({ body: prodRoute.zRoutePut }), prodRoute.createRoute)
router.put('/production/routes/:id',               P('configure'), sharedKitchens,  validate({ params: prodRoute.zRouteParams, body: prodRoute.zRoutePut }), prodRoute.putRoute)
router.delete('/production/routes/:id',            P('configure'), sharedKitchens,  validate({ params: prodRoute.zRouteParams }), prodRoute.deleteRoute)
router.get('/production/btp-routes',               P('view'),       prodRoute.listBtpRoutes)
router.get('/production/btp-routes/:materialId',   P('view'),       prodRoute.getBtpRoutes)
router.put('/production/btp-routes/:materialId',   P('configure'), sharedKitchens,  validate({ body: prodRoute.zBtpRoutesPut }), prodRoute.putBtpRoutes)
// mã dịch · quy đổi lít · "mã yêu cầu mẻ dịch" — quyền riêng manage_dich (admin · Phó phòng QA · Trưởng phòng QA), không cần quyền Mã hàng
router.post('/production/btp/:materialId/dich-codes', P('manage_dich'), sharedKitchens, validate({ params: prodRoute.zBtpParams, body: prodRoute.zDichCodeCreate }), prodRoute.createDichCode)
router.put('/production/btp/:materialId/mes',         P('manage_dich'), sharedKitchens, validate({ params: prodRoute.zBtpParams, body: prodRoute.zBtpMes }), prodRoute.putBtpMes)
router.put('/production/btp-ratio',                   P('manage_dich'), sharedKitchens, validate({ body: prodRoute.zBtpRatio }), prodRoute.putBtpRatio)
router.put('/production/dich-codes/:id',              P('manage_dich'), sharedKitchens, validate({ params: prodRoute.zDichCodeParams, body: prodRoute.zDichCodeUpdate }), prodRoute.updateDichCode)
// 28/12 CẶP TỶ LỆ NGUYÊN LIỆU (Cài đặt MES) — tỷ lệ là công thức: đọc = người lập mẻ kho "QA nhập số" / xem công thức; ghi = quyền khai định mức
const SEE_RATIO = requireAnyPerm(['production', 'view_recipe'], ['production', 'manage_recipe'], ['production', 'approve_qa'])
router.get('/production/material-ratios',             SEE_RATIO,          validate({ query: prodRatio.zRatioListQuery }), prodRatio.listRatios)
router.post('/production/material-ratios',            P('manage_recipe'), validate({ body: prodRatio.zRatioSave }), prodRatio.createRatio)
router.put('/production/material-ratios',             P('manage_recipe'), validate({ body: prodRatio.zRatioPut }), prodRatio.putRatio)
router.delete('/production/material-ratios/:id',      P('manage_recipe'), validate({ params: prodRatio.zRatioParams, query: prodRatio.zRatioListQuery }), prodRatio.deleteRatio)
// cửa đọc dùng chung với Sổ đóng gói (chọn bồn khi mở trang sổ) và Truy xuất lô
router.get('/production/settings',                 P('view'),       validate({ query: production.zSettingsQuery }), production.getSettings)
router.put('/production/settings',                 P('configure'),  validate({ body: production.zSettingsPut }), production.putSettings)
router.get('/production/tanks-for-run', requireAnyPerm(['packing', 'open_run'], ['production', 'view']), validate({ query: production.zTanksForRunQuery }), production.tanksForRun)
router.get('/production/genealogy',     requireAnyPerm(['traceability', 'view'], ['production', 'view']), validate({ query: production.zGenealogyQuery }), production.genealogy)

// Phiếu cân trạm cân (ingest nằm ở /api/integration — đây là API cho UI)
router.get('/automation/wrap',                                requirePerm('automation', 'view'),     listWrap)
router.get('/automation/wrap/export',                         requirePerm('automation', 'export'),   exportWrap)
router.get('/automation/fork',                                requirePerm('automation', 'view'),     fork.listFork)
router.get('/automation/fork/export',                         requirePerm('automation', 'export'),   fork.exportFork)
router.post('/automation/fork/:id/apply',                     requirePerm('automation', 'apply'),    validate({ params: fork.zForkId, body: fork.zForkApply }), fork.applyFork)
router.post('/automation/fork/:id/skip',                      requirePerm('automation', 'apply'),    validate({ params: fork.zForkId, body: fork.zForkSkip }), fork.skipFork)
router.get('/weigh-tickets',                                  requirePerm('weigh_station', 'view'),  weigh.listWeighTickets)
router.get('/weigh-tickets/warehouses',                       requirePerm('weigh_station', 'view'),  weigh.listWeighWarehouses)
router.patch('/weigh-tickets/:id/match',                      requirePerm('weigh_station', 'match'), weigh.matchWeighTicket)

router.get('/outbound/scan-log/facets',                       requirePerm('scanlog', 'view'), outbound.getScanLogFacets)
router.get('/outbound/scan-log/search',                       requirePerm('scanlog', 'view'), outbound.searchScanLog)
router.get('/outbound/scan-log',                              requirePerm('scanlog', 'view'), outbound.getScanLog)
// Đối chiếu SAP — hàng chờ "Cần xử lý" (đăng ký TRƯỚC /outbound/:id để không bị :id nuốt)
router.get('/outbound/reconcile-tasks/count',                 requirePerm('outbound', 'reconcile'), reconcile.reconcileOpenCount)
router.get('/outbound/reconcile-tasks',                       requirePerm('outbound', 'reconcile'), reconcile.listReconcileTasks)
router.post('/outbound/reconcile-tasks/:id/resolve',          requirePerm('outbound', 'reconcile'), reconcile.resolveReconcileTask)
// CHỐT %Date hàng loạt (10/09) — đứng TRƯỚC mọi route `/outbound/:id` để "items" không bị nuốt làm id
router.get('/outbound/date-rule-lines',                       requirePerm('outbound', 'set_date'), outbound.getDateRuleLines)          // màn chốt %Date: mọi dòng của mọi chuyến trong khoảng ngày
router.post('/outbound/items/date-rule/check',                requirePerm('outbound', 'set_date'), outbound.checkItemsDateRule)   // hỏi TRƯỚC khi chốt: mức %Date này còn tồn nào đạt không
router.patch('/outbound/items/date-rule',                     requirePerm('outbound', 'set_date'), outbound.setItemsDateRule)
router.post('/outbound/items/date-rule/apply-master',         requirePerm('outbound', 'set_date'), outbound.applyDateRuleMaster)   // ?preflight=1 = chỉ đếm
router.get('/outbound/prepare',                               requirePerm('outbound', 'prepare'), outbound.getPrepareBoard)
// STT chuẩn bị theo booking khung giờ — read-only, dùng ở list Xuất kho (view) + board Chuẩn bị hàng (prepare) + list Nhặt lẻ (nhặt lẻ soạn TRƯỚC theo thứ tự xe tới)
router.get('/outbound/booking-sequence',                      requireAnyPerm(['outbound', 'view'], ['outbound', 'prepare'], ['loosepicking', 'view']), outbound.getBookingSequence)
router.get('/outbound/inventory-by-material',                 requirePerm('outbound', 'prepare'), outbound.getInventoryByMaterial)
router.get('/outbound/pallet-lookup',                         requirePerm('outbound', 'view'), outbound.lookupPalletGdos)
// Cảnh báo thiếu tồn theo (kho, ngày giao) — dùng ở cả Xuất kho lẫn Nhặt lẻ (read-only)
router.get('/outbound/shortages',                             requireAnyPerm(['outbound', 'view'], ['loosepicking', 'view']), outbound.getOutboundShortages)
router.get('/outbound/:id/events',                            requireAnyPerm(['outbound', 'view'], ['loosepicking', 'view']), reconcile.listOutboundEvents)   // nút "Thông tin" — lịch sử thay đổi của chuyến
router.get('/outbound/:id/pick-suggestions',                  requireAnyPerm(['outbound', 'view'], ['loosepicking', 'view']), outbound.getGdoPickSuggestions)   // cột "Vị trí lấy" (FEFO) trang chi tiết
// Cửa xuất có sức chứa xe (09/09): tình trạng cửa của kho nuôi ô chọn lúc Bắt đầu + lớp phủ Cửa trên Sơ đồ kho.
// Đứng TRƯỚC `/outbound/:id` — không thì "docks" bị nuốt làm id chuyến.
router.get('/outbound/docks',                                 requireAnyPerm(['outbound', 'start'], ['outbound', 'view'], ['warehouse_map', 'view']), outbound.listDocks)
router.get('/outbound/:id',                                   requireAnyPerm(['outbound', 'view'], ['loosepicking', 'view']), outbound.getGDO)
router.put('/outbound/:id',                                   requirePerm('outbound', 'edit'), outbound.updateGDO)
// PATCH nhận cả edit lẫn complete — controller kiểm chi tiết: đổi status=COMPLETED cần
// outbound.complete; các thay đổi khác (ngày giao, pause/resume) cần outbound.edit.
router.patch('/outbound/:id',                                 requireAnyPerm(['outbound', 'edit'], ['outbound', 'complete']), outbound.patchGDO)
router.delete('/outbound/:id',                                requirePerm('outbound', 'cancel'), outbound.deleteGDO)
router.post('/outbound/:id/assign',                           requirePerm('outbound', 'assign'), outbound.assignGDO)
router.post('/outbound/:id/unassign',                         requirePerm('outbound', 'unassign'), outbound.unassignGDO)
router.post('/outbound/:id/start',                            requirePerm('outbound', 'start'), outbound.startGDO)
// Đổi cửa giữa chuyến (cửa xuất có sức chứa xe, 09/09) = sửa thông tin xe (outbound.edit)
router.patch('/outbound/:id/dock',                            requirePerm('outbound', 'edit'), outbound.changeDockGDO)
router.patch('/outbound/:id/transport',                       requirePerm('outbound', 'edit'), outbound.updateTransport)
router.post('/outbound/:id/unstart',                          requirePerm('outbound', 'unstart'), outbound.unstartGDO)
// Duyệt bỏ qua TỪNG RULE Bắt đầu (2 tình huống 2 action riêng — user chốt 01/08): mỗi rule 1 quyền, không đi ké start/edit
router.post('/outbound/:gdoId/weigh-waive',                   requirePerm('outbound', 'weigh_waive'), outbound.waiveWeighGDO)   // rule 2 — cân
router.delete('/outbound/:gdoId/weigh-waive',                 requirePerm('outbound', 'weigh_waive'), outbound.unwaiveWeighGDO)
router.post('/outbound/:gdoId/gate-waive',                    requirePerm('outbound', 'gate_waive'), outbound.waiveGateGDO)     // rule 1 — đăng ký cổng
router.delete('/outbound/:gdoId/gate-waive',                  requirePerm('outbound', 'gate_waive'), outbound.unwaiveGateGDO)
router.post('/outbound/:id/uncomplete',                       requirePerm('outbound', 'uncomplete'), outbound.uncompleteGDO)
// Đẩy lại cho kho nhận (28/09): chuyến ĐÃ hoàn thành mà ship-to mới được trỏ kho — kho xuất chủ động đẩy, đã đẩy thì 409
router.post('/outbound/:id/push-transfer',                    requirePerm('outbound', 'push_transfer'), validate({ body: z.object({}).passthrough() }), outbound.pushTransferOrder)
router.post('/outbound/:gdoId/items/:itemId/check-scan',      requireAnyPerm(['outbound', 'scan'], ['loosepicking', 'scan']), outbound.checkScanItem)
// Scan/xóa-scan dùng chung cho trang Xuất kho VÀ Nhặt lẻ → chấp nhận quyền của cả 2 module
router.post('/outbound/:gdoId/items/:itemId/scan',            requireAnyPerm(['outbound', 'scan'], ['loosepicking', 'scan']), outbound.scanItem)
router.delete('/outbound/:gdoId/items/:itemId/scans/:scanId', requireAnyPerm(['outbound', 'scan'], ['loosepicking', 'scan']), outbound.deleteScanEntry)
router.patch('/outbound/scan-entries/:scanId/cartons',        requireAnyPerm(['outbound', 'scan'], ['loosepicking', 'scan']), outbound.attachCartonScans)   // đính mã thùng (truy vết)
// "Lưu thủ công" = ghi nhận xuất cho hàng không QR (trừ tồn + tạo scan entry) → là capability QUÉT, không phải complete
router.post('/outbound/:gdoId/items/:itemId/manual-complete', requirePerm('outbound', 'scan'), outbound.manualCompleteItem)
router.post('/outbound/:gdoId/items/:itemId/confirm-loose',   requireAnyPerm(['outbound', 'complete'], ['loosepicking', 'complete']), outbound.confirmLoosePickingItem)
// "Lưu thủ công nhặt lẻ" = ghi số thùng lẻ tay cho hàng không QR (reserve, trừ khi Check) → capability QUÉT
router.post('/outbound/:gdoId/items/:itemId/manual-loose',    requireAnyPerm(['outbound', 'scan'], ['loosepicking', 'scan']), outbound.manualLooseItem)
router.get('/outbound/:gdoId/items/:itemId/inventory',        requireAnyPerm(['outbound', 'view'], ['loosepicking', 'view']), outbound.getItemInventory)
router.get('/outbound/:gdoId/items/:itemId/manual-stock',     requirePerm('outbound', 'view'), outbound.getManualItemStock)

export default router
