import { Router } from 'express'
import * as vehicleType      from '../controllers/tms/vehicleTypeController'
import * as vehicleModel     from '../controllers/tms/vehicleModelController'
import * as freight          from '../controllers/tms/freightController'
import * as dispatch         from '../controllers/tms/dispatchController'
import { validate, zIdParam, z } from '../middlewares/validate'
import { excelUpload, excelFromStorage } from '../middlewares/excelUpload'
import * as slotTemplate     from '../controllers/tms/slotTemplateController'
import * as slot             from '../controllers/tms/slotController'
import * as order            from '../controllers/tms/orderController'
import * as vehicleSlot      from '../controllers/tms/vehicleSlotController'
import * as transportCompany from '../controllers/tms/transportCompanyController'
import * as vehicle          from '../controllers/tms/vehicleController'
import * as gateReg          from '../controllers/tms/gateRegistrationController'
import * as tripFlow         from '../controllers/tms/tripFlowController'
import * as ledger           from '../controllers/tms/dispatchHistoryController'
import { requirePerm, requireAnyPerm } from '../middlewares/auth'
import { sharedCompany } from '../middlewares/sharedSetting'
import { hideRivalFreight, hideSharesFromCarrier } from '../utils/tmsScope'

const router = Router()
router.use(['/dispatch', '/freight'], hideSharesFromCarrier)
router.use(hideRivalFreight)

// Helper: view bất kỳ module TMS — dùng cho GET masterdata được dùng chung nhiều tab
const requireTmsView = requireAnyPerm(
  ['tms_plan', 'view'],
  ['tms_vehicle_types', 'view'],
  ['tms_slots', 'view'],
  ['tms_companies', 'view'],
  ['tms_vehicles', 'view'],
)

// Danh mục Loại xe còn nuôi ô "Loại xe" của form Đăng ký cổng — vai chỉ có gate_registration (bảo vệ)
// từng nhận 403 ở cả hai cửa đọc nên form hiện ô Loại xe RỖNG (đo 21/09 bằng token vai thật). Chỉ mở
// hai cửa ĐỌC danh mục, không mở cửa ghi.
// 12/10: bàn điều vận đọc Loại xe (nhóm "Loại xe" · hộp dải tải) — vai CHỈ có dispatch.view nhận 403 câm ×4 mỗi lần mở bàn (đo bằng
// chức danh QA chỉ xem); cùng lý do cửa đọc dòng xe bên dưới đã mở cho dispatch.view.
const requireTmsOrGateView = requireAnyPerm(
  ['tms_plan', 'view'],
  ['tms_vehicle_types', 'view'],
  ['tms_slots', 'view'],
  ['tms_companies', 'view'],
  ['tms_vehicles', 'view'],
  ['gate_registration', 'view'],
  ['dispatch', 'view'],
)

// VehicleType (Loại xe)
router.get('/vehicle-types',     requireTmsOrGateView,                         vehicleType.listVehicleTypes)
router.post('/vehicle-types',    requirePerm('tms_vehicle_types', 'create'), sharedCompany,   vehicleType.createVehicleType)
router.put('/vehicle-types/reorder', requirePerm('tms_vehicle_types', 'edit'), sharedCompany, vehicleType.reorderVehicleTypes)  // ĐẶT TRƯỚC /:id
router.put('/vehicle-types/:id', requirePerm('tms_vehicle_types', 'edit'), sharedCompany,   vehicleType.updateVehicleType)
router.delete('/vehicle-types/:id', requirePerm('tms_vehicle_types', 'delete'), sharedCompany, vehicleType.deleteVehicleType)

// vehicle_model (DÒNG XE CON mang mã SAP — 23/09; cha = VehicleType). Cùng module quyền với cha: một danh mục hai tầng.
// Cửa đọc mở như cha (điều vận + Kế hoạch xuất cần) — cửa ghi theo action riêng.
// Danh mục dòng xe còn được đọc ở trang Khách hàng (ô "Dòng xe được vào", 27/09) — người chỉ có quyền Khách hàng vẫn phải
// thấy danh sách để tick; chỉ ĐỌC danh mục, không nới cửa ghi nào
router.get('/vehicle-models',
  requireAnyPerm(['tms_plan', 'view'], ['tms_vehicle_types', 'view'], ['tms_slots', 'view'], ['tms_companies', 'view'], ['tms_vehicles', 'view'], ['gate_registration', 'view'], ['customers', 'view'], ['dispatch', 'view']),
  validate({ query: vehicleModel.zVehicleModelListQuery.passthrough() }),
  vehicleModel.listVehicleModels)
router.post('/vehicle-models',                    requirePerm('tms_vehicle_types', 'create'), sharedCompany, validate({ body: vehicleModel.zVehicleModelCreate }), vehicleModel.createVehicleModel)
router.patch('/vehicle-models/assign-parent',     requirePerm('tms_vehicle_types', 'edit'), sharedCompany,   validate({ body: vehicleModel.zAssignParent }),       vehicleModel.assignParent)   // TRƯỚC /:id
router.patch('/vehicle-models/assign-conditions', requirePerm('tms_vehicle_types', 'edit'), sharedCompany,   validate({ body: vehicleModel.zAssignConditions }),   vehicleModel.assignConditions) // TRƯỚC /:id
router.put('/vehicle-models/:id',                 requirePerm('tms_vehicle_types', 'edit'), sharedCompany,   validate({ params: zIdParam, body: vehicleModel.zVehicleModelUpdate }), vehicleModel.updateVehicleModel)
router.delete('/vehicle-models/:id',              requirePerm('tms_vehicle_types', 'delete'), sharedCompany, validate({ params: zIdParam }),                        vehicleModel.deleteVehicleModel)
// Dòng xe theo KHO (03/10): kho cấu hình riêng dùng/không · sức chứa · điểm giao; master data chỉ ở bản Chung. "Về theo chung" = DELETE.
router.put('/vehicle-models/:id/warehouses/:warehouse_id',    requirePerm('tms_vehicle_types', 'edit'), validate({ params: vehicleModel.zWarehouseModelParams, body: vehicleModel.zWarehouseModelBody }), vehicleModel.setWarehouseVehicleModel)
router.delete('/vehicle-models/:id/warehouses/:warehouse_id', requirePerm('tms_vehicle_types', 'edit'), validate({ params: vehicleModel.zWarehouseModelParams }),                                       vehicleModel.clearWarehouseVehicleModel)

// ── CƯỚC VẬN CHUYỂN (đợt 1 TMS điều vận, 23/09) — module quyền riêng `freight`: view · manage · export ──
// Bảng cước (kho xuất × ĐVVT × dòng xe con × phường) — phân trang server; upload 2 pha đúng cột file thật
router.get('/freight/tariffs',            requirePerm('freight', 'view'),   validate({ query: freight.zListQuery }),                          freight.listTariffs)
router.post('/freight/tariffs/upload',    requirePerm('freight', 'manage'), validate({ query: z.object({ preflight: z.enum(['1']).optional() }).passthrough() }), excelUpload.single('file'), excelFromStorage, freight.uploadTariffs)
router.post('/freight/tariffs',           requirePerm('freight', 'manage'), validate({ body: freight.zTariffCreate }),                        freight.createTariff)
router.put('/freight/tariffs/:id',        requirePerm('freight', 'manage'), validate({ params: zIdParam, body: freight.zTariffUpdate }),      freight.updateTariff)
router.delete('/freight/tariffs/:id',     requirePerm('freight', 'manage'), validate({ params: zIdParam }),                                   freight.deleteTariff)
// Phụ phí (rớt điểm · bốc xếp · chờ · khác) theo kho × ĐVVT [× dòng xe]
router.post('/freight/recompute',         requirePerm('freight', 'manage'), validate({ body: freight.zRecompute }),                           freight.recomputeFreight)   // tính lại cước dự tính cho chuyến trong khoảng ngày

router.get('/freight/surcharges',         requirePerm('freight', 'view'),   validate({ query: freight.zListQuery }),                          freight.listSurcharges)
router.post('/freight/surcharges',        requirePerm('freight', 'manage'), validate({ body: freight.zSurchargeCreate }),                     freight.createSurcharge)
router.put('/freight/surcharges/:id',     requirePerm('freight', 'manage'), validate({ params: zIdParam, body: freight.zSurchargeUpdate }),   freight.updateSurcharge)
router.delete('/freight/surcharges/:id',  requirePerm('freight', 'manage'), validate({ params: zIdParam }),                                   freight.deleteSurcharge)
// Phân tuyến ĐVVT: ưu tiên theo khu vực + tỷ trọng theo kỳ
router.get('/freight/allocations',        requirePerm('freight', 'view'),   validate({ query: freight.zListQuery }),                          freight.listAllocations)
router.post('/freight/allocations',       requirePerm('freight', 'manage'), validate({ body: freight.zAllocationCreate }),                    freight.createAllocation)
router.put('/freight/allocations/:id',    requirePerm('freight', 'manage'), validate({ params: zIdParam, body: freight.zAllocationUpdate }),  freight.updateAllocation)
router.delete('/freight/allocations/:id', requirePerm('freight', 'manage'), validate({ params: zIdParam }),                                   freight.deleteAllocation)
router.post('/freight/shares',            requirePerm('freight', 'manage'), validate({ body: freight.zShareCreate }),                         freight.createShare)
router.put('/freight/shares/:id',         requirePerm('freight', 'manage'), validate({ params: zIdParam, body: freight.zShareUpdate }),       freight.updateShare)
router.delete('/freight/shares/:id',      requirePerm('freight', 'manage'), validate({ params: zIdParam }),                                   freight.deleteShare)

// ── ĐIỀU VẬN — kế hoạch ghép chuyến NHÁP (đợt 2, 24/09) — module quyền riêng `dispatch`: view · plan · confirm · export ──
// Máy đề xuất (POST plan) → người sửa nháp (PATCH trip · move-od) → Xác nhận = ghi khvc_lines → dội xuống chuyến như upload KH tay.
router.get('/dispatch/plans',                 requirePerm('dispatch', 'view'),    validate({ query: dispatch.zListQuery }),                     dispatch.listPlans)
router.get('/dispatch/plans/:id',             requirePerm('dispatch', 'view'),    validate({ params: zIdParam }),                                dispatch.getPlan)
router.get('/dispatch/plans/:id/geo',         requirePerm('dispatch', 'view'),    validate({ params: zIdParam }),                                dispatch.getPlanGeo)   // tab Bản đồ (01/10)
router.get('/dispatch/customers-map',         requirePerm('dispatch', 'view'),    validate({ query: dispatch.zCustomersMapQuery }),             dispatch.getCustomersMap)   // tab Bản đồ — theo khách hàng, hạng pallet trong kênh (02/10)
router.post('/dispatch/plans/:id/geo/measure', requirePerm('dispatch', 'plan'),   validate({ params: zIdParam, body: dispatch.zMeasureBody }),  dispatch.measurePlanGeo)   // đo km Goong, ghi sổ geo_distance (02/10); max_calls trần lượt gọi
router.post('/dispatch/plan',                 requirePerm('dispatch', 'plan'),    validate({ body: dispatch.zPlanBody }),                        dispatch.createPlan)
router.patch('/dispatch/trips/:id',           requirePerm('dispatch', 'plan'),    validate({ params: zIdParam, body: dispatch.zTripPatch }),     dispatch.updateTrip)
router.get('/dispatch/trips/:id/carriers',    requirePerm('dispatch', 'view'),    validate({ params: zIdParam }),                                dispatch.tripCarriers)  // ĐVVT xếp hạng theo cước cho xe này
router.post('/dispatch/trips/:id/move-od',   requirePerm('dispatch', 'plan'),    validate({ params: zIdParam, body: dispatch.zMoveOd }),        dispatch.moveOd)
router.post('/dispatch/plans/:id/confirm',    requirePerm('dispatch', 'confirm'), validate({ params: zIdParam }),                                dispatch.confirmPlan)
// Bàn ghép xe (25/09): kéo thả · xem trước khi thả · tối ưu lại phần chưa khoá · nạp OD mới · thay OD bị SAP thay · bỏ xe trống
// bảng Xem đơn (27/09 khuya): thông tin SAP từng OD + chi tiết một OD — tách khỏi GET kế hoạch (bàn ghép xe gọi kế hoạch sau mỗi lần thả)
router.get('/dispatch/plans/:id/review',      requirePerm('dispatch', 'view'),    validate({ params: zIdParam }),                                dispatch.getPlanReview)
router.get('/dispatch/plans/:id/backlog',     requirePerm('dispatch', 'view'),    validate({ params: zIdParam }),                                dispatch.getPlanBacklog)   // tồn đọng đã đi / đã điều (14 ngày) — tab Đã điều tải theo yêu cầu
router.get('/dispatch/plans/:id/ods/:od',     requirePerm('dispatch', 'view'),    validate({ params: dispatch.zPlanOdParam }),                   dispatch.getPlanOd)
router.get('/dispatch/plans/:id/marks',       requirePerm('dispatch', 'view'),    validate({ params: zIdParam, query: dispatch.zMarksQuery }),  dispatch.getPlanMarks)   // tab Không điều ngày này · Không điều · Ngoài app — đọc thẳng sổ dấu tay (05/10)
router.get('/dispatch/plans/:id/stamp',       requirePerm('dispatch', 'view'),    validate({ params: zIdParam }),                                dispatch.getPlanStamp)   // dấu phiên bản — bàn hỏi trước khi tải lại cả kế hoạch (06/10)
router.get('/dispatch/inputs-stamp',          requirePerm('dispatch', 'view'),    validate({ query: dispatch.zInputsStampQuery }),               dispatch.getInputsStamp)   // dấu đầu vào của KHO (ZSD02 · KH xuất · dấu tay) — realtime hỏi trước khi tải lại phần nặng (06/10)
router.get('/dispatch/plans/:id/sync',        requirePerm('dispatch', 'view'),    validate({ params: zIdParam }),                                dispatch.planSync)
router.post('/dispatch/plans/:id/move',       requirePerm('dispatch', 'plan'),    validate({ params: zIdParam, body: dispatch.zMove }),          dispatch.moveOds)
router.post('/dispatch/plans/:id/preview-move', requirePerm('dispatch', 'plan'),  validate({ params: zIdParam, body: dispatch.zPreview }),       dispatch.previewMove)
router.post('/dispatch/plans/:id/fit-check',  requirePerm('dispatch', 'view'),    validate({ params: zIdParam, body: dispatch.zFitCheck }),      dispatch.fitCheck)   // xe cùng tuyến còn nhận đơn khung chờ không (15/10) — chỉ đọc, ĐỦ luật ghép xe
router.post('/dispatch/plans/:id/reoptimize', requirePerm('dispatch', 'plan'),    validate({ params: zIdParam, body: dispatch.zReoptimize }),     dispatch.reoptimizePlan)   // ids = "Tạo kế hoạch" (đơn Chờ điều đã tick) / ghép dòng đã chọn · không cờ = xe chưa khoá + khung chờ CỦA kế hoạch (không đụng Chờ điều) · review_all = cả khung chờ (bundle cũ) · load_bands/load_bypass = dải tải lượt này
router.patch('/dispatch/plans/:id/params',    requirePerm('dispatch', 'plan'),    validate({ params: zIdParam, body: dispatch.zPlanParams }),     dispatch.updatePlanParams) // dải tải theo dòng xe cha / bypass — xe nháp tính lại, không ghép lại (01/10)
router.post('/dispatch/plans/:id/hold',       requirePerm('dispatch', 'plan'),    validate({ params: zIdParam, body: dispatch.zHold }),          dispatch.holdOds)       // Hoãn tới ngày / Không điều (giữ qua mọi lần nạp)
router.post('/dispatch/plans/:id/unhold',     requirePerm('dispatch', 'plan'),    validate({ params: zIdParam, body: dispatch.zUnhold }),        dispatch.unholdOds)
// 03/10 tối — dấu tay "Ngoài app" (đơn đã xử lý ngoài bàn; cờ SAP không tự loại đơn nữa) · Kéo OD đang xếp ở nháp khác về đây · đơn quá cửa sổ chưa quyết
router.post('/dispatch/plans/:id/outside',    requirePerm('dispatch', 'plan'),    validate({ params: zIdParam, body: dispatch.zOutside }),       dispatch.outsideOds)
router.post('/dispatch/plans/:id/unoutside',  requirePerm('dispatch', 'plan'),    validate({ params: zIdParam, body: dispatch.zUnoutside }),     dispatch.unoutsideOds)
router.post('/dispatch/plans/:id/pull-od',    requirePerm('dispatch', 'plan'),    validate({ params: zIdParam, body: dispatch.zPullOd }),        dispatch.pullOd)
router.post('/dispatch/plans/:id/confirm-supplement', requirePerm('dispatch', 'plan'), validate({ params: zIdParam, body: dispatch.zConfirmSupplement }), dispatch.confirmSupplement)   // OD cùng dòng SO với OD đã đi = giao thêm (03/10, user chốt (b))
// ĐỢT 2 vòng đời OD (03/10): hàng chờ "Cần xử lý" của điều vận (SAP bỏ / thay DO đã vào KH xuất · họ hàng đã đi · SL đổi sau khi kho quét)
// + hai cửa gỡ bậc "Đã xác nhận": gỡ DO khỏi Kế hoạch xuất (có lý do, nhật ký) · đổi số DO trên Số xe. Nút ở Điều vận nhưng chạm sổ
// Kế hoạch xuất ⇒ requireAnyPerm với quyền của module đó (luật CLAUDE.md: nút ở trang A chạm module B).
router.get('/dispatch/decisions',             requirePerm('dispatch', 'view'),    validate({ query: dispatch.zDecisionsQuery }),                dispatch.listDecisions)
// MẢNG Trung chuyển / Bán hàng (03/10 tối): lấy đơn của mảng kia về mảng mình (dấu theo kho × OD) · "Không liên quan" theo từng người
router.post('/dispatch/segment/take',         requirePerm('dispatch', 'plan'),    validate({ body: dispatch.zSegmentTake }),                    dispatch.takeSegment)
router.post('/dispatch/plans/:id/hide',       requirePerm('dispatch', 'view'),    validate({ params: zIdParam, body: dispatch.zHide }),          dispatch.hideOds)     // dấu riêng của người xem — không đổi kế hoạch
router.post('/dispatch/plans/:id/unhide',     requirePerm('dispatch', 'view'),    validate({ params: zIdParam, body: dispatch.zHide }),          dispatch.unhideOds)
router.post('/dispatch/khvc/remove',          requireAnyPerm(['dispatch', 'confirm'], ['external_khvc', 'delete']), validate({ body: dispatch.zKhvcRemove }),   dispatch.removeFromKhvc)
router.post('/dispatch/khvc/renumber',        requireAnyPerm(['dispatch', 'confirm'], ['external_khvc', 'edit']),   validate({ body: dispatch.zKhvcRenumber }), dispatch.renumberKhvc)
// Dòng xe được vào của KHÁCH sửa ngay trên bàn ghép xe (27/09) — CHỈ cột dispatch_vehicles, kênh vẫn ở trang Khách hàng
// dòng xe khách được vào — NGOẠI LỆ chỉ cho xe của dòng đó (15/10); cấu hình gốc của khách chỉ sửa ở trang Khách hàng (thay cửa 27/09)
router.get('/dispatch/plans/:id/rows/:rowId/vehicles', requirePerm('dispatch', 'view'), validate({ params: dispatch.zRowParam }), dispatch.getRowVehicles)
router.put('/dispatch/plans/:id/rows/:rowId/vehicles', requirePerm('dispatch', 'customer_vehicles'), validate({ params: dispatch.zRowParam, body: dispatch.zRowVehicles }), dispatch.setRowVehicles)
router.post('/dispatch/plans/:id/refresh-pool', requirePerm('dispatch', 'plan'),  validate({ params: zIdParam, body: dispatch.zRefreshPool }),   dispatch.refreshPool)
router.post('/dispatch/plans/:id/replace-od', requirePerm('dispatch', 'plan'),    validate({ params: zIdParam, body: dispatch.zReplaceOd }),     dispatch.replaceOd)
router.post('/dispatch/plans/:id/resync-od', requirePerm('dispatch', 'plan'),     validate({ params: zIdParam, body: dispatch.zReplaceOd }),     dispatch.resyncOd)   // OD bị SAP sửa (SL / dòng / ghi chú) ⇒ chụp lại, ở nguyên chỗ
router.post('/dispatch/plans/:id/reopen',     requirePerm('dispatch', 'confirm'), validate({ params: zIdParam, body: dispatch.zReopen }),        dispatch.reopenPlan)    // 23/10: mở KHOÁ xe đã chốt để sửa — KH xuất / chuyến / khung giờ giữ nguyên tới khi Lưu
router.post('/dispatch/plans/:id/edit',       requirePerm('dispatch', 'plan'),    validate({ params: zIdParam, body: dispatch.zEdit }),          dispatch.editPlan)      // 23/10: Sửa (chụp bản đã lưu) · Khôi phục (bỏ thay đổi chưa Lưu)
router.post('/dispatch/plans/:id/resync-outbound', requirePerm('dispatch', 'confirm'), validate({ params: zIdParam, body: dispatch.zResyncOutbound }), dispatch.resyncOutbound)   // 24/10: Thử lại dội xuống chuyến Xuất kho + lệnh VC
router.post('/dispatch/plans/:id/move-date',  requirePerm('dispatch', 'confirm'), validate({ params: zIdParam, body: dispatch.zMoveDate }),      dispatch.moveTripsDate) // 19/10: dời cả xe sang ngày khác (giữ Số xe, nhả khung giờ, dội chuyến + lệnh VC)
router.get('/dispatch/history',               requirePerm('dispatch', 'view'),    validate({ query: dispatch.zHistoryQuery }),                   dispatch.dispatchHistory) // 20/10: Lịch sử điều vận của kho — vết kế hoạch + mọi Số xe (kể cả xe đã bỏ / xoá), phân trang + lọc
// tệp sổ vết đã lưu trữ ra Storage (20/10, cờ retention_days.ledger) — danh sách + vé tải; việc lưu trữ ở POST /wms/maintenance/archive
router.get('/dispatch/history/archives',      requirePerm('dispatch', 'view'),    ledger.listLedgerArchives)
router.delete('/dispatch/trips/:id',          requirePerm('dispatch', 'plan'),    validate({ params: zIdParam }),                                dispatch.deleteTrip)
router.post('/dispatch/trips/:id/settle',     requirePerm('dispatch', 'confirm'), validate({ params: zIdParam }),                                dispatch.settleTrip)    // chốt MỘT xe (kế hoạch đang chờ ĐVVT)
router.post('/dispatch/trips/:id/respond',    requirePerm('dispatch', 'confirm'), validate({ params: zIdParam, body: dispatch.zRespond }),       dispatch.respondTrip)   // ghi ĐVVT nhận / từ chối
router.delete('/dispatch/plans/:id',          requirePerm('dispatch', 'plan'),    validate({ params: zIdParam }),                                dispatch.discardPlan)

// DeliverySlot
router.get('/slots',           requirePerm('tms_plan', 'view'),                slot.listSlots)
router.post('/slots/generate', requireAnyPerm(['tms_plan', 'book'], ['tms_plan', 'create']), slot.generateSlotsForDates)

// TmsOrder (Kế hoạch vận chuyển — điều vận tạo)
router.get('/orders',                    requirePerm('tms_plan', 'view'),                                                    order.listOrders)
// Phân trang SERVER lưới Kế hoạch — 3 endpoint cùng bộ lọc (khai TRƯỚC '/orders/:id' để không bị nuốt)
router.get('/orders/summary',            requirePerm('tms_plan', 'view'),   order.listOrdersSummary)
router.get('/orders/facets',             requirePerm('tms_plan', 'view'),   order.listOrdersFacets)
router.get('/orders/consolidatable',     requirePerm('tms_plan', 'view'),   order.listConsolidatable)
router.post('/orders',                   requirePerm('tms_plan', 'create'),                                                  order.createOrder)
router.post('/orders/bulk',              requireAnyPerm(['tms_plan', 'upload_outbound'], ['tms_plan', 'upload_inbound']),     order.bulkCreateOrders)
router.patch('/orders/bulk-date',              requirePerm('tms_plan', 'change_date'),                                      order.bulkUpdateOrderDate)
router.get('/orders/:id/transfer-goods',       requirePerm('tms_plan', 'view'),          order.getTransferGoods)
router.get('/orders/:id/plan-goods',           requirePerm('tms_plan', 'view'),          order.getPlanGoods)     // dòng hàng lệnh xuất (KH xuất + VL06O) — read-only cho booking
router.post('/orders/:id/confirm-receipt',      requirePerm('tms_plan', 'confirm_receipt'), order.confirmTransferReceipt)
// Chấm sao chuyến giao: ai xác nhận nhận hàng thì người đó chấm — không đẻ quyền mới
router.get ('/orders/:id/receipt-rating',       requirePerm('tms_plan', 'confirm_receipt'), order.getReceiptRating)
router.post('/orders/:id/receipt-rating',       requirePerm('tms_plan', 'confirm_receipt'), order.rateTransferReceipt)
router.post('/orders/:id/cancel-receipt',       requirePerm('tms_plan', 'confirm_receipt'), order.cancelTransferReceipt)
router.post('/orders/:id/create-one-inbound',   requirePerm('tms_plan', 'confirm_receipt'), order.createOneInbound)
router.post('/orders/:id/self-complete',        requirePerm('tms_plan', 'confirm_receipt'), order.selfCompleteTransfer)
router.get('/orders/:orderId/plan-vs-actual',  requirePerm('tms_plan', 'view'),   order.getPlanVsActual)
router.post('/orders/material-summary',        requirePerm('tms_plan', 'view'),   order.getMaterialSummary)
router.get('/reports/inbound',                 requirePerm('tms_plan', 'view'),   order.getInboundReport)
router.patch('/orders/:id',              requirePerm('tms_plan', 'edit'),                                                    order.updateOrder)
router.delete('/orders/:id',             requirePerm('tms_plan', 'delete'),                                                  order.deleteOrder)

// TmsVehicleSlot (xe thực tế bốc đơn — ĐVVT book)
router.post('/orders/:orderId/vehicle-slots',    requirePerm('tms_plan', 'add_vehicle'), vehicleSlot.addVehicleSlot)
router.patch('/vehicle-slots/:id',               requirePerm('tms_plan', 'book'),        vehicleSlot.updateVehicleSlot)
// 18/10 — "ĐÃ GIAO" do tài xế / ĐVVT / điều vận xác nhận trên dòng xe (bước cuối chuỗi tình trạng xe); undo = hoàn tác
router.post('/vehicle-slots/:id/delivered',      requirePerm('tms_plan', 'confirm_delivery'), validate({ params: zIdParam, body: tripFlow.zDeliveredBody }), tripFlow.confirmDelivered)
// 18/10 — CHUỖI TÌNH TRẠNG XE (document flow): mọi màn cầm Số xe hỏi một câu cho cả lô — bàn · Kế hoạch · Xem đơn · KH xuất · Đặt lịch · Xuất kho · Cổng · Cân
router.get('/trip-flow', requireAnyPerm(['dispatch', 'view'], ['tms_plan', 'view'], ['outbound', 'view'], ['gate_registration', 'view'], ['external_khvc', 'view'], ['weigh_station', 'view']),
  validate({ query: tripFlow.zFlowQuery }), tripFlow.getTripFlow)
router.patch('/vehicle-slots/:id/release',       requirePerm('tms_plan', 'release'),     vehicleSlot.releaseVehicleSlot)
router.patch('/vehicle-slots/:id/revoke',        requirePerm('tms_plan', 'revoke'),      vehicleSlot.revokeVehicleSlot)
router.delete('/vehicle-slots/:id',              requirePerm('tms_plan', 'add_vehicle'), vehicleSlot.deleteVehicleSlot)

// SlotTemplate (Khung giờ)
router.get('/slot-templates/vehicle-types', requireTmsOrGateView,              slotTemplate.getVehicleTypesByWarehouse)
router.get('/slot-templates/apply-info', requirePerm('tms_slots', 'view'),     slotTemplate.getSlotApplyInfo)
router.get('/slot-templates',        requirePerm('tms_slots', 'view'),         slotTemplate.listSlotTemplates)
router.post('/slot-templates/batch', requireAnyPerm(['tms_slots', 'create'], ['tms_slots', 'edit']), slotTemplate.batchUpsertSlotTemplates)   // cụm mới = thêm · cụm đã có = sửa (kiểm trong controller)
router.delete('/slot-templates/cluster', requirePerm('tms_slots', 'delete'),   slotTemplate.deleteSlotTemplateCluster)
router.post('/slot-templates',       requirePerm('tms_slots', 'create'),       slotTemplate.createSlotTemplate)
router.put('/slot-templates/:id',    requirePerm('tms_slots', 'edit'),         slotTemplate.updateSlotTemplate)
router.delete('/slot-templates/:id', requirePerm('tms_slots', 'delete'),       slotTemplate.deleteSlotTemplate)

// TransportCompany (ĐVVT / NCC)
// GET hở đọc có chủ đích (chỉ cần đăng nhập — verifyToken tầng app): danh mục NCC/ĐVVT được đọc chéo
// ở khắp WMS (Inventory Sửa NCC + filter, Outbound chọn ĐVVT, Inbound scan resolve NCC, Materials
// shelflife theo NCC, In tem NCC) — gate quyền TMS làm vai kho thuần bị 403 âm thầm → combobox rỗng.
router.get('/transport-companies',        transportCompany.listTransportCompanies)
// Một bảng, hai danh mục, hai quyền (30/12): ở đây chỉ chặn người không có quyền nào; quyền đúng LOẠI của dòng xét trong controller.
router.post('/transport-companies',       requireAnyPerm(['tms_companies', 'create'], ['suppliers', 'create']),  transportCompany.createTransportCompany)
router.post('/transport-companies/upload', requireAnyPerm(['tms_companies', 'import'], ['suppliers', 'import']),
  validate({ query: z.object({ preflight: z.enum(['1']).optional(), type: z.enum(['NCC', 'ĐVVT']) }) }), excelUpload.single('file'), excelFromStorage, transportCompany.uploadTransportCompanies)
router.put('/transport-companies/:id',    requireAnyPerm(['tms_companies', 'edit'], ['suppliers', 'edit']),      transportCompany.updateTransportCompany)
router.delete('/transport-companies/:id', requireAnyPerm(['tms_companies', 'delete'], ['suppliers', 'delete']),  transportCompany.deleteTransportCompany)

// Vehicle (Xe)
// GET hở đọc có chủ đích như /transport-companies: biển số xe cần cho Outbound Bắt đầu/Xuất luôn,
// gate, TMS — gate quyền TMS làm vai kho thuần 403 âm thầm (từng phải vá lẻ outbound.quick_export).
router.get('/vehicles',        vehicle.listVehicles)
router.post('/vehicles',       requirePerm('tms_vehicles', 'create'), vehicle.createVehicle)
router.put('/vehicles/:id',    requirePerm('tms_vehicles', 'edit'),   vehicle.updateVehicle)
router.delete('/vehicles/:id', requirePerm('tms_vehicles', 'delete'), vehicle.deleteVehicle)

// Gate Registration (Đăng ký cổng Bảo vệ)
router.get('/gate-registrations',                    requirePerm('gate_registration', 'view'),   gateReg.listGateRegistrations)
router.get('/gate-registrations/suggest-booking',    requirePerm('gate_registration', 'view'),   gateReg.suggestBooking)
// Cây LƯỜI: thống kê nhóm + dòng chi tiết tải dần theo thứ tự cây (khai TRƯỚC route ':id')
router.get('/gate-registrations/tree',               requirePerm('gate_registration', 'view'),   gateReg.getGateTree)
router.get('/gate-registrations/leaves',             requirePerm('gate_registration', 'view'),   gateReg.getGateLeaves)
router.post('/gate-registrations',                   requirePerm('gate_registration', 'create'), validate({ body: gateReg.zGateCreate }), gateReg.createGateRegistration)
router.patch('/gate-registrations/:id',              requirePerm('gate_registration', 'edit'),   validate({ body: gateReg.zGateUpdate }), gateReg.updateGateRegistration)
router.patch('/gate-registrations/:id/call',         requirePerm('gate_registration', 'call'),   gateReg.doCall)
router.patch('/gate-registrations/:id/entry',        requirePerm('gate_registration', 'entry'),  gateReg.doEntry)
router.patch('/gate-registrations/:id/exit',         requirePerm('gate_registration', 'exit'),   gateReg.doExit)
router.patch('/gate-registrations/:id/revert-call',  requirePerm('gate_registration', 'call'),   gateReg.doRevertCall)
router.patch('/gate-registrations/:id/revert-entry', requirePerm('gate_registration', 'entry'),  gateReg.doRevertEntry)
router.patch('/gate-registrations/:id/revert-exit',  requirePerm('gate_registration', 'exit'),   gateReg.doRevertExit)
router.delete('/gate-registrations/:id',             requirePerm('gate_registration', 'delete'), gateReg.deleteGateRegistration)

export default router
