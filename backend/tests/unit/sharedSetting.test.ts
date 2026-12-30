// AI SỬA ĐƯỢC MỤC CÀI ĐẶT DÙNG CHUNG (28/12, user duyệt "1. ok"). Bốn lưới:
//   1. mỗi mục dùng chung (config/settingScopes) có route ghi, và MỌI route ghi của nó gắn đúng lớp chặn;
//   2. quyền chỉ dành cho mục dùng chung thì route ghi nào đòi quyền đó cũng phải gắn lớp chặn (thêm route mới mà quên là đỏ);
//   3. luật phạm vi: Toàn quốc · đủ kho chế biến · một phần · kho cha; bản máy chủ và bản giao diện ra cùng kết quả;
//   4. màn hình có nút sửa mục dùng chung thì phải hỏi useSharedEdit.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import type { Request, Response } from 'express'
import { SETTING_SCOPES, coversAllKitchens as feCovers, scopeAllowsEdit, type ScopeDef, type ScopeKey } from '../../../frontend/src/config/settingScopes'
import { coversAllKitchens } from '../../src/utils/kitchenScope'
import { sharedCompany, sharedKitchens } from '../../src/middlewares/sharedSetting'

const read = (p: string) => readFileSync(join(__dirname, '../../src', p), 'utf8').replace(/\r/g, '')
const ROUTES = ['wms', 'masterdata', 'tms', 'hr'].flatMap(f => read(`routes/${f}.ts`).split('\n').map(l => ({ f, l })))
  .map(({ f, l }) => ({ f, l, m: /^router\.(post|put|patch|delete)\s*\('([^']+)'/.exec(l) })).filter(r => r.m)
  .map(r => ({ door: `${r.m![1].toUpperCase()} /${r.f}${r.m![2]}`, line: r.l }))
const guardOf = (l: string) => (/, sharedCompany,/.test(l) ? 'company' : /, sharedKitchens,/.test(l) ? 'kitchens' : null)
const PERM = /(?:requirePerm\('(\w+)', '(\w+)'\)|P\('(\w+)'\)), shared/   // lớp chặn đứng NGAY SAU quyền

/** Mục dùng chung → cửa ghi. RegExp khớp "VERB /module/đường-dẫn". `inController` = cửa chặn trong controller (chuỗi phải còn ở file đó). */
const DOORS: Record<string, RegExp | { inController: [file: string, text: string][] }> = {
  'wms.types': / \/wms\/lookup(\/|$)/, 'wms.storage': / \/wms\/lookup(\/|$)/, 'wms.return_reasons': / \/wms\/lookup(\/|$)/,
  'wms.units': / \/wms\/lookup-unit/, 'wms.shifts': / \/masterdata\/import-shifts/, 'wms.qa': / \/masterdata\/qa-statuses/,
  'wms.system': /PUT \/wms\/settings\//, 'alerts.thresholds': /PUT \/wms\/settings\//,
  'mes.forms': /PUT \/wms\/production\/process-forms\//, 'mes.routes': / \/wms\/production\/(routes|tank-types)/,
  'mes.btp': / \/wms\/production\/(btp-routes|btp|dich-codes)\//, 'mes.recipes': / \/wms\/production\/recipes/,
  'mes.common': { inController: [['controllers/wms/productionController.ts', 'if ((!wh || holds.length) && !(await canEditKitchenShared(req))) return fail(res, 403']] },
  'mes.ratio': { inController: [
    ['controllers/wms/productionRatioController.ts', "if (wh) return whOk(req, res, wh)\n  if (!(await canEditKitchenShared(req))) { fail(res, 403"],
    ['controllers/wms/productionRatioController.ts', 'if (!(await writeOk(req, res, wh))) return res\n    if (ids.length'],
    ['controllers/wms/productionRatioController.ts', 'if (!(await writeOk(req, res, wh)) || !(await rowsOk('],
  ] },
  'mes.hold': { inController: [
    ['controllers/wms/productionController.ts', 'if ((!wh || holds.length) && !(await canEditKitchenShared(req))) return fail(res, 403'],
    ['controllers/masterdata/materialController.ts', '(dich || hold) && !(await canEditKitchenShared(req))'],
    ['controllers/masterdata/materialController.ts', 'else if (mesTouched && !(await canEditKitchenShared(req))) errors.push('],
  ] },
  'tms.vehicle-types': / \/tms\/vehicle-types/, 'tms.vehicle-models': / \/tms\/vehicle-models(?!\/:id\/warehouses)/,
  'hr.kpiRulesets': / \/hr\/kpi\/rulesets/, 'hr.kpiCriteria': / \/hr\/kpi\/criteria-sets/, 'hr.ruleCategories': / \/hr\/rule-categories/,
  'hr.shiftRest': / \/hr\/shift-rules/, 'cost.items': / \/wms\/warehouse-costs\/items/,
  'customers.channels': / \/masterdata\/(customer-channels|date-rules\/CHANNEL)/,
  'kpi.targets': { inController: [['controllers/wms/kpiController.ts', 'mới sửa mục tiêu mặc định']] },
  'kpi.meanings': { inController: [['controllers/wms/kpiController.ts', "if (scopeWhIds(req)) return fail(res, 'Chỉ người có phạm vi toàn công ty mới sửa diễn giải KPI'"]] },
  'forklift.item': { inController: [['controllers/wms/forkliftController.ts', "if (warehouseId === null) return 'Hạng mục DÙNG CHUNG mọi kho"]] },
}
const shared = (Object.entries(SETTING_SCOPES) as [ScopeKey, ScopeDef][]).filter(([, d]) => d.scope === 'shared')

describe('mỗi mục dùng chung: mọi cửa ghi đều gắn lớp chặn', () => {
  it.each(shared.filter(([, d]) => d.edit !== 'open').map(([k, d]) => [k, d.edit ?? 'company'] as const))('%s → %s', (key, want) => {
    const d = DOORS[key]
    expect(d, `chưa khai cửa ghi của ${key} ở DOORS`).toBeTruthy()
    if (!(d instanceof RegExp)) { for (const [f, text] of d.inController) expect(read(f), f).toContain(text); return }
    const doors = ROUTES.filter(r => d.test(r.door))
    expect(doors.length).toBeGreaterThan(0)
    expect(doors.filter(r => guardOf(r.line) !== want || !PERM.test(r.line)).map(r => r.door)).toEqual([])
  })
  it('danh mục để mở chỉ gồm Xe (ĐVVT, NCC từ 30/12 là trang danh mục riêng, không còn là mục cài đặt)', () => {
    expect(shared.filter(([, d]) => d.edit === 'open').map(([k]) => k)).toEqual(['tms.vehicles'])
  })
})

describe('quyền chỉ dành cho mục dùng chung: không route ghi nào lọt lớp chặn', () => {
  it.each([["'wms_settings', 'manage_unit'"], ["'wms_settings', 'manage_shift'"], ["'wms_settings', 'manage_qa'"], ["'wms_settings', 'manage_system'"],
    ["'customers', 'manage_channel'"], ["'customers', 'create_channel'"], ["'warehouse_cost', 'manage_item'"], ["'work_assignment', 'manage_shift_rules'"]])('%s', perm => {
    const doors = ROUTES.filter(r => r.line.includes(`requirePerm(${perm})`))
    expect(doors.length).toBeGreaterThan(0)
    expect(doors.filter(r => !guardOf(r.line)).map(r => r.door)).toEqual([])
  })
  it("Sản xuất: cửa ghi quyền manage_recipe / manage_dich / configure — chỉ Cặp tỷ lệ và Lưu cài đặt đứng ngoài (một cửa cho cả bản chung lẫn bản kho, chặn trong controller)", () => {
    const out = ROUTES.filter(r => /P\('(manage_recipe|manage_dich|configure)'\)/.test(r.line) && guardOf(r.line) !== 'kitchens').map(r => r.door)
    expect(out.filter(d => !/\/production\/(material-ratios|settings)/.test(d))).toEqual([])
  })
  it('bản riêng từng kho của dòng xe KHÔNG đòi phạm vi Toàn quốc', () => {
    const own = ROUTES.filter(r => /vehicle-models\/:id\/warehouses/.test(r.door))
    expect(own.length).toBe(2)
    expect(own.filter(r => guardOf(r.line))).toEqual([])
  })
})

describe('luật phạm vi', () => {
  const K = [{ id: 'ba-vi', parent_warehouse_id: 'nm1' }, { id: 'bau-bang', parent_warehouse_id: 'nm2' }, { id: 'nghi', parent_warehouse_id: 'nm3', is_active: false }, { id: 'nm1', parent_warehouse_id: null }]
  it.each([
    ['giữ đủ hai kho chế biến', ['ba-vi', 'bau-bang'], true],
    ['giữ kho cha = giữ luôn kho chế biến của nó', ['nm1', 'nm2'], true],
    ['chỉ một trong hai', ['ba-vi'], false],
    ['kho thường', ['kho-khac'], false],
    ['không kho nào', [], false],
  ])('%s', (_n, ids, want) => { expect(coversAllKitchens(K, ids)).toBe(want); expect(feCovers(K, ids)).toBe(want) })
  it('đơn vị chỉ có một kho chế biến: người giữ kho đó vẫn sửa được; chưa có kho chế biến nào thì không', () => {
    for (const f of [coversAllKitchens, feCovers]) { expect(f([K[0], K[2]], ['ba-vi'])).toBe(true); expect(f([K[3]], ['nm1'])).toBe(false) }
  })
  it('giao diện: mục riêng kho và mục để mở luôn được; mục chung đòi Toàn quốc; mục Sản xuất nhận thêm người giữ đủ kho chế biến', () => {
    expect([scopeAllowsEdit('wms.zones', false, false), scopeAllowsEdit('tms.vehicles', false, false)]).toEqual([true, true])
    expect([scopeAllowsEdit('wms.units', false, true), scopeAllowsEdit('wms.units', true, false)]).toEqual([false, true])
    expect([scopeAllowsEdit('mes.recipes', false, false), scopeAllowsEdit('mes.recipes', false, true), scopeAllowsEdit('mes.recipes', true, false)]).toEqual([false, true, true])
  })
  const call = async (mw: typeof sharedCompany | typeof sharedKitchens, user: object) => {
    let status = 0, next = false
    const res = { status(s: number) { status = s; return this }, json() { return this } }
    await mw({ user } as unknown as Request, res as unknown as Response, () => { next = true })
    return next ? 'qua' : status
  }
  it('lớp chặn: Toàn quốc và superadmin qua, theo kho được giao thì 403', async () => {
    expect(await call(sharedCompany, { warehouse_scope: 'NATIONAL' })).toBe('qua')
    expect(await call(sharedCompany, { is_superadmin: true, warehouse_scope: 'ASSIGNED', warehouse_ids: ['a'] })).toBe('qua')
    expect(await call(sharedCompany, { warehouse_scope: 'ASSIGNED', warehouse_ids: ['a'] })).toBe(403)
    expect(await call(sharedKitchens, { warehouse_scope: 'NATIONAL' })).toBe('qua')
  })
})

describe('màn hình hỏi phạm vi trước khi cho sửa', () => {
  const SRC = join(__dirname, '../../../frontend/src')
  const files = (d: string): string[] => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? files(p) : /\.tsx$/.test(n) && !/\.old\./.test(n) ? [p] : [] })
  // hook ghi mục dùng chung (tên hook ở api/) — file nào gọi thì file đó hoặc cha của nó phải dùng useSharedEdit
  const WRITERS = /\b(useUpdateSystemSetting|useAddWarehouseType|useUpdateWarehouseType|useAddUnit|useAddStorageCondition|useCreateImportShift|useCreateQAStatus|useSaveCostItem|useCreateVehicleType|useCreateVehicleModel|useSaveRecipe|useImportRecipes|useCreateCustomerChannel|useCreateShiftRule|useRuleMutations\(\)[^\n]*|useKpiConfigMutations)\b/
  it('mọi file gọi cửa ghi mục dùng chung', () => {
    const bad = files(SRC).filter(p => { const s = readFileSync(p, 'utf8'); return WRITERS.test(s) && !/useSharedEdit\(\)/.test(s) })
      .map(p => p.slice(SRC.length + 1).replace(/\\/g, '/'))
    expect(bad.filter(p => p !== 'pages/hr/HrRules.tsx')).toEqual([])   // HrRules: chỉ ghi quy định; phần loại quy định nằm ở RuleCategoriesSheet
  })
  it('các khối dùng chung của Sản xuất nhận quyền sửa đã xét phạm vi từ trang cha', () => {
    for (const [page, comp, key] of [['ProductionSettings', 'ProcessFormSettings', 'mes.forms'], ['ProductionTanks', 'TankRouteSettings', 'mes.routes'], ['ProductionSettings', 'BtpRouteSettings', 'mes.btp']])
      expect(readFileSync(join(SRC, `pages/wms/${page}.tsx`), 'utf8')).toMatch(new RegExp(`<${comp} canConfigure=\\{(canConfigure|can\\(perms, 'production', 'configure'\\)) && sharedOk\\('${key.replace('.', '\\.')}'\\)\\}`))
    const s = readFileSync(join(SRC, 'pages/wms/ProductionSettings.tsx'), 'utf8')
    expect(s).toMatch(/const canEdit = canConfigure && \(!!wh \|\| sharedOk\('mes\.common'\)\)/)
    expect(s).toMatch(/canEdit=\{can\(perms, 'production', 'manage_recipe'\) && \(!!wh \|\| sharedOk\('mes\.ratio'\)\)\}/)
  })
})
