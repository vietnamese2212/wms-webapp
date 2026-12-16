// GEMINI NHÓM 2 — Kiểm tra bản sửa Khách hàng (customer_pick / date_rule_master_write / geo) & DO SAP / KHVC facets
// Dữ liệu dựng mang tag GEM2B, dọn 0 sót trong finally.
import { randomUUID } from 'crypto'
import { login, api, check, finish, FIX, restAll, restWrite, resolveFixtures } from '../lib.mjs'

console.log('── GEMINI R2 · KHÁCH HÀNG & Ô LỌC DO SAP / KHVC ──')
await login()
await resolveFixtures()
const now = () => new Date().toISOString()
const T = 'GEM2B', CH = 'GEM2BCH', PL = 'GM2B', WH = '82820000-0000-4000-8000-000000000083'
const err = r => `${r.s}/${r.j?.error?.code ?? ''} ${(r.j?.error?.message ?? '').slice(0, 140)}`

async function cleanup() {
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=like.${T}*`)
  const cs = await restAll('Customer', `select=id&ship_to_code=like.${T}*`)
  for (let i = 0; i < cs.length; i += 200) {
    await restWrite('date_rule_master', 'DELETE', `scope_key=in.(${cs.slice(i, i + 200).map(c => c.id).join(',')})`)
  }
  await restWrite('date_rule_master', 'DELETE', `scope=eq.CHANNEL&scope_key=eq.${CH}`)
  await restWrite('Customer', 'DELETE', `ship_to_code=like.${T}*`)
  await restWrite('LookupValue', 'DELETE', `type=eq.customer_channel&value=eq.${CH}`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WH}`)
}

await cleanup()
try {
  // ── CA 1: Mâu thuẫn định nghĩa "Chưa khai mức" giữa summary.no_rule (trừ khách có mức kênh) và filter has_rule=0 (customer_pick chỉ xem mức riêng) ──
  await restWrite('LookupValue', 'POST', null, { id: randomUUID(), type: 'customer_channel', value: CH, meta: { label: 'GEM2B kênh' }, sort_order: 999, updated_at: now() })
  await api(`/masterdata/date-rules/CHANNEL/${CH}`, 'PUT', { rules: [{ category: null, kind: 'MIN_PCT', value: 70 }] })
  const cId = randomUUID()
  await restWrite('Customer', 'POST', null, { id: cId, ship_to_code: `${T}C1`, name: `${T} khách hưởng kênh`, channel: CH, is_active: true, auto_created: false, updated_at: now() })

  const allView = await api(`/masterdata/customers?search=${T}C1`)
  const noRuleView = await api(`/masterdata/customers?search=${T}C1&has_rule=0`)
  const bulkRule = await api('/masterdata/customers/bulk-rule', 'PATCH', { filter: { search: `${T}C1`, has_rule: '0' }, category: null, kind: 'MIN_PCT', value: 60 })
  const rulesAfter = await restAll('date_rule_master', `select=category,rule&scope=eq.CUSTOMER&scope_key=eq.${cId}`)
  console.log(`  [CA1] sum.no_rule=${allView.j?.data?.summary?.no_rule} filter_has_rule0_total=${noRuleView.j?.data?.total} bulk_updated=${bulkRule.j?.data?.updated} rulesAfter=${JSON.stringify(rulesAfter)}`)
  check('[1] Khách hưởng mức từ kênh (summary.no_rule=0): ô tổng "Chưa có mức" = 0; lọc "Chưa khai RIÊNG" (has_rule=0) vẫn thấy khách (nhãn màn hình nói rõ là mức riêng) và đặt hàng loạt đổi đúng số khách đang hiện',
    allView.j?.data?.summary?.no_rule === 0 && noRuleView.j?.data?.total === 1 && bulkRule.j?.data?.updated === 1 && rulesAfter.length === 1,
    `sum.no_rule=${allView.j?.data?.summary?.no_rule} has_rule0.total=${noRuleView.j?.data?.total} bulk=${bulkRule.j?.data?.updated} rules=${JSON.stringify(rulesAfter)}`)

  // ── CA 2: date_rule_master_write — xoá từng loại (bulk-rule kind=null) & xoá sạch (replace rules=[]) ──
  const put2 = await api(`/masterdata/date-rules/CUSTOMER/${cId}`, 'PUT', { rules: [{ category: null, kind: 'MIN_PCT', value: 75 }, { category: FIX.MAT_POOL_CAT, kind: 'MIN_PCT', value: 55 }] })
  const clrCat = await api('/masterdata/customers/bulk-rule', 'PATCH', { ids: [cId], category: FIX.MAT_POOL_CAT, kind: null })
  const afterClrCat = await restAll('date_rule_master', `select=category,rule&scope=eq.CUSTOMER&scope_key=eq.${cId}`)
  const clrAll = await api(`/masterdata/date-rules/CUSTOMER/${cId}`, 'PUT', { rules: [] })
  const afterClrAll = await restAll('date_rule_master', `select=category,rule&scope=eq.CUSTOMER&scope_key=eq.${cId}`)
  check('[2] date_rule_master_write: xoá 1 loại giữ nguyên loại "mọi loại"; replace rules=[] xoá sạch',
    put2.s === 200 && clrCat.s === 200 && afterClrCat.length === 1 && afterClrCat[0].category === null && clrAll.s === 200 && afterClrAll.length === 0,
    `put=${put2.s} clrCat=${clrCat.s} rem=${JSON.stringify(afterClrCat)} clrAll=${clrAll.s} remAll=${afterClrAll.length}`)

  // ── CA 3: do_sap_facets — khách chưa có trong bảng Customer nhưng có ship_to_name trên DO SAP ──
  await restWrite('Warehouse', 'POST', null, { id: WH, code: T, name: `${T} kho`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', sap_plant: PL, is_active: true, updated_at: now() })
  const mat = (await restAll('Material', `select=material_code,base_unit,entry_unit,units_per_carton&material_code=eq.${FIX.MAT_POOL}`))[0]
  const upc = Number(mat.units_per_carton) || 1
  const orphanShipTo = `${T}NEW99`, orphanName = `${T} NPP chưa có trong danh mục`
  await restWrite('erp_outbound_orders', 'POST', null, {
    id: randomUUID(), od_number: `${T}D1`, od_item: '10', plant: PL, storage_location: 'FG01',
    material_code: mat.material_code, material_name: `${T} hàng`, qty_sales: 5, sales_unit: mat.entry_unit,
    qty_base: 5 * upc, base_unit: mat.base_unit, ship_to_code: orphanShipTo, ship_to_name: orphanName,
    delivery_date: '2026-12-20', source: 'MANUAL', sync_status: 'ACTIVE', flow: 'SALE',
    last_synced_at: now(), created_at: now(), updated_at: now(),
  })
  const fc = await api('/external/do-sap/facets')
  const hitShipTo = (fc.j?.data?.shiptos ?? []).find(s => s.code === orphanShipTo)
  console.log(`  [CA3] do_sap_facets shipto=${JSON.stringify(hitShipTo)}`)
  check('[3] do_sap_facets: ship-to chưa có trong bảng Customer vẫn giữ tên từ DO SAP (thay vì rơi về mã số)',
    fc.s === 200 && hitShipTo?.name === orphanName,
    `got=${JSON.stringify(hitShipTo)} expected=${orphanName}`)

  // ── CA 4: customer_counts (geo-status) — khách ngừng hoạt động, khách đã thử thất bại, khách chưa thử ──
  const cInact = randomUUID(), cTried = randomUUID(), cUntried = randomUUID()
  await restWrite('Customer', 'POST', null, [
    { id: cInact, ship_to_code: `${T}INACT`, name: `${T} ngừng`, address: '123 Lê Lợi, Q1, HCM', is_active: false, auto_created: false, geo_lat: 10.7, geo_lng: 106.7, geo_source: 'MANUAL', geo_at: now(), updated_at: now() },
    { id: cTried, ship_to_code: `${T}TRIED`, name: `${T} đã thử`, address: '123 Lê Lợi, Q1, HCM', is_active: true, auto_created: false, geo_lat: null, geo_lng: null, geo_source: null, geo_at: now(), updated_at: now() },
    { id: cUntried, ship_to_code: `${T}UNTRIED`, name: `${T} chưa thử`, address: '123 Lê Lợi, Q1, HCM', is_active: true, auto_created: false, geo_lat: null, geo_lng: null, geo_source: null, geo_at: null, updated_at: now() },
  ])
  const gs = await api('/masterdata/customers/geo-status')
  const dbAct = (await restAll('Customer', 'select=id&is_active=eq.true')).length
  const dbLoc = (await restAll('Customer', 'select=id&is_active=eq.true&geo_lat=not.is.null')).length
  const dbUnt = (await restAll('Customer', 'select=id&is_active=eq.true&geo_lat=is.null&address=not.is.null&geo_at=is.null')).length
  check('[4] customer_counts (geo-status): đếm khớp 100% DB (bỏ khách ngừng, phân biệt đã thử vs chưa thử)',
    gs.s === 200 && gs.j?.data?.total_active === dbAct && gs.j?.data?.located === dbLoc && gs.j?.data?.untried === dbUnt,
    `api=${JSON.stringify({ act: gs.j?.data?.total_active, loc: gs.j?.data?.located, unt: gs.j?.data?.untried })} db=${dbAct}/${dbLoc}/${dbUnt}`)
} finally {
  await cleanup()
  const left = (await restAll('Customer', `select=id&ship_to_code=like.${T}*`)).length
    + (await restAll('erp_outbound_orders', `select=id&od_number=like.${T}*`)).length
    + (await restAll('LookupValue', `select=id&type=eq.customer_channel&value=eq.${CH}`)).length
    + (await restAll('Warehouse', `select=id&id=eq.${WH}`)).length
  check('[99] Dọn 0 sót', left === 0, `còn ${left}`)
}
finish('gemini-s2-customers-and-facets')
