// G3 · SAP-11: Đua ghi đồng thời không khoá ở createPlan và takeSegment (upsert onConflict:'id')
import { randomUUID } from 'crypto'
import { login, api, check, finish, restAll, restWrite } from '../lib.mjs'

const TAG = `GEMG3S11_${Math.floor(Math.random() * 1e5)}`
const now = () => new Date().toISOString()
await login()

// Chọn 1 kho có sap_plant (ưu tiên kho nhỏ/QA nếu có, tránh kéo nhiều OD)
const whs = await restAll('Warehouse', 'select=id,code,sap_plant&sap_plant=not.is.null&limit=20')
const wh = whs.find(w => String(w.code).startsWith('QA')) ?? whs[0]
check('[0] Có kho khai sap_plant', !!wh, `${wh?.code}/${wh?.sap_plant}`)

const planDate = '2028-12-29'
const odNum = `${TAG}_OD1`
const doId = randomUUID()
const createdPlanIds = new Set()

try {
  // Dọn trước nếu có plan cũ ngày 2028-12-29 ở kho này
  const prePlans = await restAll('dispatch_plan', `select=id&warehouse_id=eq.${wh.id}&plan_date=eq.${planDate}&segment=eq.SALES`)
  for (const p of prePlans) {
    await restWrite('dispatch_trip_od', 'DELETE', `plan_id=eq.${p.id}`).catch(() => {})
    await restWrite('dispatch_trip', 'DELETE', `plan_id=eq.${p.id}`).catch(() => {})
    await restWrite('dispatch_plan', 'DELETE', `id=eq.${p.id}`).catch(() => {})
  }

  // ── SAP-11a: 6 lời gọi song song POST /tms/dispatch/plan cùng kho × ngày × mảng ──
  const planReqs = Array.from({ length: 6 }, () =>
    api('/tms/dispatch/plan', 'POST', { warehouse_id: wh.id, plan_date: planDate, segment: 'SALES', force: true })
  )
  const planRes = await Promise.all(planReqs)
  for (const r of planRes) if (r.j?.data?.id) createdPlanIds.add(r.j.data.id)
  const okIds = planRes.filter(r => r.s === 200 || r.s === 201).map(r => r.j?.data?.id).filter(Boolean)
  const err409 = planRes.filter(r => r.s === 409)
  const dbPlans = await restAll('dispatch_plan', `select=id,status&warehouse_id=eq.${wh.id}&plan_date=eq.${planDate}&segment=eq.SALES`)
  for (const p of dbPlans) createdPlanIds.add(p.id)
  const drafts = dbPlans.filter(p => p.status === 'DRAFT').length
  const discarded = dbPlans.filter(p => p.status === 'DISCARDED').length
  check('[1] SAP-11a 6x createPlan song song đua ghi (nhiều DRAFT hoặc 409/23505 hoặc plan 201 bị DISCARDED ngay)',
    drafts > 1 || err409.length > 0 || discarded > 0,
    `statuses=[${planRes.map(r => r.s).join(',')}] · okIds=${okIds.length} · DB DRAFT=${drafts} DISCARDED=${discarded} · err409=${err409[0]?.j?.error?.message ?? 'none'}`)

  // ── SAP-11b: 8 lời gọi song song POST /tms/dispatch/segment/take cho cùng 1 OD ──
  await restWrite('erp_outbound_orders', 'POST', '', [{
    id: doId, od_number: odNum, od_item: '10', plant: String(wh.sap_plant).trim().toUpperCase(),
    material_code: `${TAG}_MAT`, qty_sales: 5, sales_unit: 'CS', qty_base: 5,
    ship_to_code: `${TAG}_SH`, ship_to_name: `${TAG}_SH`,
    source: 'MANUAL', sync_status: 'ACTIVE', flow: 'SALE', created_at: now(), updated_at: now(),
  }])

  const segReqs = Array.from({ length: 8 }, () =>
    api('/tms/dispatch/segment/take', 'POST', { warehouse_id: wh.id, od_numbers: [odNum], segment: 'TRANSFER' })
  )
  const segRes = await Promise.all(segReqs)
  const segStatuses = segRes.map(r => r.s)
  const err500 = segRes.filter(r => r.s >= 500 || r.s === 409)
  const dbSegs = await restAll('dispatch_od_segment', `select=id,od_number,segment&warehouse_id=eq.${wh.id}&od_number=eq.${odNum}`)
  check('[2] SAP-11b 8x takeSegment song song lỗi 23505 (500) hoặc nhân đôi dòng trong DB',
    err500.length > 0 || dbSegs.length > 1,
    `statuses=[${segStatuses.join(',')}] · err=${err500[0]?.j?.error?.message ?? 'none'} · DB rows=${dbSegs.length}`)
} finally {
  for (const pid of createdPlanIds) {
    await restWrite('dispatch_trip_od', 'DELETE', `plan_id=eq.${pid}`).catch(() => {})
    await restWrite('dispatch_trip', 'DELETE', `plan_id=eq.${pid}`).catch(() => {})
    await restWrite('dispatch_plan', 'DELETE', `id=eq.${pid}`).catch(() => {})
  }
  await restWrite('dispatch_od_segment', 'DELETE', `od_number=eq.${odNum}`).catch(() => {})
  await restWrite('erp_outbound_orders', 'DELETE', `id=eq.${doId}`).catch(() => {})
  const left = [
    ...(await restAll('dispatch_plan', `select=id&warehouse_id=eq.${wh.id}&plan_date=eq.${planDate}&segment=eq.SALES`)),
    ...(await restAll('dispatch_od_segment', `select=id&od_number=eq.${odNum}`)),
    ...(await restAll('erp_outbound_orders', `select=id&id=eq.${doId}`)),
  ]
  check('[9] Dọn dữ liệu GEM 0 sót', left.length === 0, `còn=${left.length}`)
}
finish('G3-SAP11')
