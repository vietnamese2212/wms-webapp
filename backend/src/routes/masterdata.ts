import { Router } from 'express'
import * as warehouse   from '../controllers/masterdata/warehouseController'
import * as location    from '../controllers/masterdata/locationController'
import * as manufacturer from '../controllers/masterdata/manufacturerController'
import * as material    from '../controllers/masterdata/materialController'
import * as shiftQa     from '../controllers/masterdata/shiftQaController'
import * as machine     from '../controllers/wms/machineController'
import * as customer    from '../controllers/masterdata/customerController'
import * as customerGeo from '../controllers/masterdata/customerGeoController'
import * as warehouseGeo from '../controllers/masterdata/warehouseGeoController'
import * as department  from '../controllers/masterdata/departmentController'
import * as employee    from '../controllers/masterdata/employeeController'
import { requirePerm, requireAnyPerm } from '../middlewares/auth'
import { sharedCompany } from '../middlewares/sharedSetting'
import { MATERIAL_LOOKUP_PERMS } from '../config/permissions'
import { validate, zText, zIdParam, z } from '../middlewares/validate'
import { excelFromStorage } from '../middlewares/excelUpload'
import multer from 'multer'

const router = Router()
// Chỉ nhận file Excel (chặn feed binary lạ vào XLSX.read) + 1 file + trần 10MB.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, /\.(xlsx|xls|xlsm)$/i.test(file.originalname)),
})

// Warehouse
router.get('/warehouses',        warehouse.listWarehouses)
router.post('/warehouses',       requirePerm('wms_settings', 'manage_warehouse'), warehouse.createWarehouse)
// Cờ khai riêng 3 cờ vận hành của MỌI kho (màn In tem: 1 lệnh in gồm tem của nhiều kho nên không
// hỏi được theo từng kho). Hở đọc như /machines, /wms/settings — metadata nhãn tem, người in tem
// không có quyền wms_settings. PHẢI đứng TRƯỚC '/warehouses/:id' kẻo bị hiểu là id.
router.get('/warehouses/type-flag-overrides', warehouse.listWhTypeFlagOverrides)
router.get('/warehouses/:id',    warehouse.getWarehouse)
router.put('/warehouses/:id',    requirePerm('wms_settings', 'manage_warehouse'), warehouse.updateWarehouse)
// Toạ độ kho (02/10, điều vận trên bản đồ) — cửa riêng, cùng zod với khách; ghim kho = cấu hình của kho
router.patch('/warehouses/:id/location', requirePerm('wms_settings', 'manage_warehouse'), validate({ params: zIdParam, body: customerGeo.zLocationBody }), warehouseGeo.setWarehouseLocation)
// máy định vị kho từ địa chỉ (02/10) — không đè ghim do người (409 HUMAN_PIN)
router.post('/warehouses/:id/geocode',   requirePerm('wms_settings', 'manage_warehouse'), validate({ params: zIdParam, body: z.object({}) }), warehouseGeo.geocodeWarehouse)
router.delete('/warehouses/:id', requirePerm('wms_settings', 'manage_warehouse'), warehouse.deleteWarehouse)
// LOẠI KHO CỦA TỪNG KHO (user chốt 21/08: loại kho thuộc về kho, không có danh mục chung để quản)
// → nhận CẢ HAI quyền: manage_warehouse (đây là cấu hình của kho) và manage_type (tab Loại kho chỉ
// mở cho quyền này — gate cứng một bên thì nút chính của tab 403 với bên kia).
router.get('/warehouses/:id/type-configs', warehouse.getWarehouseTypeConfigs)
router.put('/warehouses/:id/type-configs',
  requireAnyPerm(['wms_settings', 'manage_warehouse'], ['wms_settings', 'manage_type']),
  warehouse.putWarehouseTypeConfigs)

// Khách hàng / Nơi nhận (20260911) — khoá ship-to của SAP; nuôi %Date tự động + luật Chuyển kho.
// MỌI route tĩnh ("seed-candidates", "seed", "bulk") phải đứng TRƯỚC `/:id` kẻo bị nuốt làm id.
router.get('/customers',                  requirePerm('customers', 'view'),   customer.listCustomers)
router.get('/customers/seed-candidates',  requirePerm('customers', 'import'), customer.customerSeedCandidates)
router.post('/customers/seed',            requirePerm('customers', 'import'), customer.seedCustomers)      // ?preflight=1 = chỉ đếm
router.patch('/customers/bulk',           requirePerm('customers', 'edit'),   customer.bulkUpdateCustomers) // setup nhanh nhiều dòng
// Đặt 1 mức cho nhiều khách. `ids` XOR `filter` kiểm ở controller (phụ thuộc lẫn nhau), còn hình
// dạng từng trường chặn ngay ở đây: `value` sai kiểu đi thẳng xuống Postgres là 500 thay vì 400.
router.patch('/customers/bulk-rule',      requirePerm('customers', 'edit'),
  validate({ body: z.object({
    ids: z.array(zText(1, 100)).max(500).optional(),
    filter: z.record(z.string(), z.unknown()).optional(),
    category: zText(1, 30).nullable().optional(),
    kind: z.enum(['FEFO', 'MIN_PCT', 'MIN_DAYS', '']).nullable().optional(),
    value: z.union([z.number(), z.string(), z.null()]).optional(),
  }) }), customer.bulkSetDateRule)
// Toạ độ điểm giao (01/10, điều vận trên bản đồ) — quyền RIÊNG: locate = chấm tay / GPS, geocode = máy định vị hàng loạt
router.get('/customers/geo-status',       requirePerm('customers', 'view'),    customerGeo.customerGeoStatus)
// Ô tìm địa điểm trên bản đồ (02/10, "search như Google Map") — ai dời được ghim (khách hoặc kho) thì tìm được; chỉ đọc dịch vụ ngoài
router.get('/geo/search', requireAnyPerm(['customers', 'locate'], ['wms_settings', 'manage_warehouse']), validate({ query: customerGeo.zGeoSearchQuery }), customerGeo.geoSearch)
router.post('/customers/geocode',         requirePerm('customers', 'geocode'), validate({ body: customerGeo.zGeocodeBody }), customerGeo.geocodeCustomers)
router.post('/customers',                 requirePerm('customers', 'edit'),   customer.createCustomer)
router.put('/customers/:id',              requirePerm('customers', 'edit'),   customer.updateCustomer)
router.patch('/customers/:id/location',   requirePerm('customers', 'locate'), validate({ params: zIdParam, body: customerGeo.zLocationBody }), customerGeo.setCustomerLocation)
router.delete('/customers/:id',           requirePerm('customers', 'edit'),   customer.deactivateCustomer) // ngừng (mềm)
// Kênh khách hàng — quyền RIÊNG, không đi ké wms_settings.manage_type (đó là taxonomy Loại kho)
router.get('/customer-channels',          customer.listCustomerChannels)      // hở đọc: ô chọn kênh ở nhiều màn
router.put('/customer-channels/:id',      requirePerm('customers', 'manage_channel'), sharedCompany, customer.updateCustomerChannel)
// Thêm kênh (28/09, user: "tôi có thể khai thêm kênh không có trên SAP, vd Bách hoá xanh?") — mã SAP tuỳ chọn
router.post('/customer-channels', requirePerm('customers', 'create_channel'), sharedCompany, validate({ body: z.object({
  value: z.string().trim().regex(/^[A-Z0-9_]{2,20}$/, 'mã kênh 2–20 ký tự: CHỮ HOA, số, gạch dưới'),
  label: zText(1, 100),
  sap_dist_channel: z.string().trim().regex(/^\d{1,3}$/, 'mã kênh SAP là số (vd 10)').nullable().optional(),
}) }), customer.createCustomerChannel)

// Mức Quy định date theo (khách|kênh) × loại hàng — MỘT bảng dùng chung hai scope, nhưng HAI route
// để mỗi cái gate ĐÚNG quyền sở hữu nó: gộp `requireAnyPerm` sẽ cho người chỉ có `edit` sửa luôn
// mức của KÊNH (ảnh hưởng mọi khách trong kênh) — đúng bẫy "gộp quyền" của skill add-permission.
// Hình dạng payload dùng chung hai scope — nhưng `validate(...)` phải nằm NGAY trên dòng route để
// cổng tĩnh soi được (và để người đọc thấy ngay route này có gác đầu vào hay không).
const RULE_SET = {
  params: z.object({ key: zText(1, 100) }),
  body: z.object({
    rules: z.array(z.object({
      category: zText(1, 30).nullable().optional(),
      kind: z.enum(['FEFO', 'MIN_PCT', 'MIN_DAYS']),
      value: z.union([z.number(), z.string(), z.null()]).optional(),
    })).max(20),
  }),
}
router.get('/date-rules/categories',    requirePerm('customers', 'view'),           customer.dateRuleCategories)
router.put('/date-rules/CUSTOMER/:key', requirePerm('customers', 'edit'),           validate(RULE_SET), customer.replaceDateRules('CUSTOMER'))
router.put('/date-rules/CHANNEL/:key',  requirePerm('customers', 'manage_channel'), sharedCompany, validate(RULE_SET), customer.replaceDateRules('CHANNEL'))

// Location
router.get('/locations/sub-groups',  location.listSubGroups)   // ?warehouse_id=xxx
router.get('/locations',             location.listLocations)    // ?warehouse_id=&sub_code= (thêm ?page= = 1 trang)
router.get('/locations/summary',     location.listLocationsSummary)   // 4 ô SummaryBand (phải trước /:id)
router.get('/locations/resolve',     location.resolveLocation)  // quét tem vị trí → 1 dòng (phải trước /:id)
router.post('/locations',            requirePerm('locations', 'create'), location.createLocation)
router.post('/locations/upload',     requirePerm('locations', 'import'), upload.single('file'), excelFromStorage, location.uploadExcel)  // phải trước /:id
router.patch('/locations/bulk-flag', requirePerm('locations', 'edit'), location.bulkFlagLocations)  // gắn/bỏ cờ cần-kiểm hàng loạt (phải trước /:id)
router.get('/locations/:id/contents', location.getLocationContents)   // "ô này đang chứa gì" (phải trước /:id)
router.get('/locations/:id',         location.getLocation)
router.put('/locations/:id',         requirePerm('locations', 'edit'), location.updateLocation)
router.delete('/locations/:id',      requirePerm('locations', 'delete'), location.deleteLocation)

// Manufacturer
router.get('/manufacturers',         manufacturer.listManufacturers)
router.post('/manufacturers',        requirePerm('materials', 'create'), manufacturer.createManufacturer)
// IN-08 (14/12, rà Gemini): chi tiết nhà máy trả kèm danh sách mã hàng ⇒ cùng cổng với chi tiết mã hàng (màn hình không gọi route này)
router.get('/manufacturers/:id',     requirePerm('materials', 'view'), manufacturer.getManufacturer)
router.put('/manufacturers/:id',     requirePerm('materials', 'edit'),   manufacturer.updateManufacturer)
router.delete('/manufacturers/:id',  requirePerm('materials', 'delete'), manufacturer.deleteManufacturer)

// Material
// external_do_sap.create: editor "Sửa DO" tra quy cách mã khi thêm dòng (cross-module — thiếu thì lookup 403 câm)
// production.open_batch / manage_recipe / configure (16/11): form Mở / Sửa mẻ, Sửa yêu cầu, Định mức, hạn lưu bồn ở Cài đặt MES tìm mã —
// tổ trưởng chế biến chỉ có quyền Sản xuất bị 403, không chọn được mã bán thành phẩm (nghiệm thu bằng chức danh thật, gói 63 [14])
// 27/11 (C115 tái phát): QA LẬP mẻ ở kho không định mức (approve_qa) + sửa danh sách / định mức của mẻ (edit_requirement) cũng tìm mã ở đây.
// Danh sách quyền một chỗ: MATERIAL_LOOKUP_PERMS — test backend/tests/unit/materialLookupPerms.test.ts khoá các cửa của Sản xuất.
router.get('/materials',            requireAnyPerm(...MATERIAL_LOOKUP_PERMS), material.listMaterials)
router.get('/materials/categories', requireAnyPerm(['materials', 'view'], ['inbound', 'view'], ['inbound', 'create']), material.listCategories)
// Tổng SummaryBand trang danh mục Mã hàng (khai TRƯỚC '/materials/:id' để không bị nuốt)
router.get('/materials/summary',    requirePerm('materials', 'view'),   material.listMaterialsSummary)
// Quy cách gợi ý của mã cân / đong (vài mã) — ai đăng nhập cũng đọc: dòng '50 bao' ở Tồn kho / Nhập / Xuất (27/11)
router.get('/materials/pack-hints', material.listPackHints)
router.post('/materials',           requirePerm('materials', 'create'), material.createMaterial)
router.post('/materials/upload',    requirePerm('materials', 'import'), upload.single('file'), excelFromStorage, material.uploadExcel)
router.get('/materials/:id',        requirePerm('materials', 'view'),   material.getMaterial)
router.put('/materials/:id',        requirePerm('materials', 'edit'),   material.updateMaterial)
router.delete('/materials/:id',     requirePerm('materials', 'delete'), material.deleteMaterial)

// ImportShift (Ca nhập)
router.get('/import-shifts',        shiftQa.listImportShifts)
router.post('/import-shifts',       requirePerm('wms_settings', 'manage_shift'), sharedCompany, shiftQa.createImportShift)
router.put('/import-shifts/:id',    requirePerm('wms_settings', 'manage_shift'), sharedCompany, shiftQa.updateImportShift)

// Máy theo Kho (danh mục — Sổ đóng gói + In tem validate máy ở đây, user 13/08)
// GET hở đọc user đăng nhập (form trang sổ / sinh tem cần); write = wms_settings.manage_machine
router.get('/machines',             machine.listMachines)   // ?warehouse_id=
router.post('/machines',            requirePerm('wms_settings', 'manage_machine'), machine.createMachine)
router.put('/machines/:id',         requirePerm('wms_settings', 'manage_machine'), machine.updateMachine)
router.delete('/machines/:id',      requirePerm('wms_settings', 'manage_machine'), machine.deleteMachine)

// QAStatus (Tình trạng QA)
router.get('/qa-statuses',          shiftQa.listQAStatuses)
router.post('/qa-statuses',         requirePerm('wms_settings', 'manage_qa'), sharedCompany, shiftQa.createQAStatus)
router.put('/qa-statuses/:id',      requirePerm('wms_settings', 'manage_qa'), sharedCompany, shiftQa.updateQAStatus)

// Department + JobTitle (cấu trúc tổ chức + phân quyền chức danh)
router.get('/departments',          department.listDepartments)
router.post('/departments',         requirePerm('user_admin', 'manage_roles'), department.createDepartment)
router.put('/departments/:id',      requirePerm('user_admin', 'manage_roles'), department.updateDepartment)
router.get('/job-titles',           department.listJobTitles)    // ?department_id=
router.post('/job-titles',          requirePerm('user_admin', 'manage_roles'), department.createJobTitle)
router.put('/job-titles/:id',       requirePerm('user_admin', 'manage_roles'), department.updateJobTitle)
router.patch('/job-titles/:id/parent', requirePerm('user_admin', 'manage_roles'), department.setJobTitleParent)

// Employee (tài khoản người dùng + phân quyền)
// Nhật ký quản trị — đặt TRƯỚC /employees/:id để không bị nuốt làm id
router.get('/admin-audit',          requirePerm('user_admin', 'audit_log'), employee.listAdminAudit)
router.get('/employees',            requireAnyPerm(['employees', 'view'], ['user_admin', 'view']), employee.listEmployees)
router.post('/employees',           requirePerm('user_admin', 'create'), employee.createEmployee)
router.get('/employees/:id',        requireAnyPerm(['employees', 'view'], ['user_admin', 'view']), employee.getEmployee)
router.patch('/employees/:id',              requirePerm('user_admin', 'edit'), employee.updateEmployee)
router.patch('/employees/:id/set-password', requirePerm('user_admin', 'set_password'), employee.setPassword)
router.delete('/employees/:id/lock',        requirePerm('user_admin', 'unlock'),       employee.unlockAccount)
router.put('/employees/:id/warehouses',     requirePerm('user_admin', 'edit'), employee.setWarehouseAccess)
router.patch('/employees/:id/manager',      requirePerm('user_admin', 'manage_roles'), employee.setManager)
router.delete('/employees/:id',             requirePerm('user_admin', 'delete'), employee.deleteEmployee)
router.post('/employees/:id/restore',       requirePerm('user_admin', 'delete'), employee.restoreEmployee)

export default router
