// GEMINI R2-2 — Kiểm lại Cước · Tỷ trọng ĐVVT · Xoá dòng xe / loại xe (freightController · freightEstimate · vehicleModelController · vehicleTypeController · 20261216i)
// Tag dữ liệu: GEM2F. Dọn sạch trong finally, kiểm 0 sót.
import { randomUUID } from 'crypto'
import { login, api, check, finish, BASE, authToken, restAll, restWrite } from '../lib.mjs'

const XLSX = (await import('../../../backend/node_modules/xlsx/xlsx.mjs')).default
  ?? await import('../../../backend/node_modules/xlsx/xlsx.mjs')

console.log('── GEMINI T2-FREIGHT-VEH · KIỂM LẠI CƯỚC & XE ──')
await login()

const T = 'GEM2F'
const now = () => new Date().toISOString()
const WH = '22000000-0000-4000-8000-000000000022'
const VN = (n = 0) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const TODAY = VN()
const err = r => `${r.s}/${r.j?.error?.code ?? ''} ${(r.j?.error?.message ?? '').slice(0, 110)}`

async function upload(path, buf, extra = {}) {
  const fd = new FormData()
  fd.append('file', new Blob([buf]), 'cuoc.xlsx')
  for (const [k, v] of Object.entries(extra)) fd.append(k, v)
  const r = await fetch(`${BASE}/api${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${authToken()}` }, body: fd,
  })
  let j = null; try { j = JSON.parse(await r.text()) } catch { /* */ }
  return { s: r.status, j }
}
const xlsxOf = rows => {
  const ws = XLSX.utils.json_to_sheet(rows)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Cuoc')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
}

async function cleanup() {
  for (const g of await restAll('GroupDeliveryOrder', `select=id&group_code=like.${T}*`)) {
    for (const d of await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)) {
      await restWrite('OutboundItem', 'DELETE', `do_id=eq.${d.id}`).catch(() => {})
      await restWrite('OutboundDelivery', 'DELETE', `id=eq.${d.id}`).catch(() => {})
    }
    await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${g.id}`).catch(() => {})
  }
  await restWrite('khvc_lines', 'DELETE', `group_code=like.${T}*`).catch(() => {})
  await restWrite('freight_tariff', 'DELETE', `from_warehouse_id=eq.${WH}`).catch(() => {})
  await restWrite('carrier_share_target', 'DELETE', `from_warehouse_id=eq.${WH}`).catch(() => {})
  await restWrite('LookupValue', 'DELETE', `value=like.${T}*`).catch(() => {})
  await restWrite('Customer', 'DELETE', `ship_to_code=like.${T}*`).catch(() => {})
  await restWrite('vehicle_model', 'DELETE', `sap_code=like.${T}*`).catch(() => {})
  await restWrite('VehicleType', 'DELETE', `code=like.${T}*`).catch(() => {})
  await restWrite('TransportCompany', 'DELETE', `code=like.${T}*`).catch(() => {})
  await restWrite('Warehouse', 'DELETE', `id=eq.${WH}`).catch(() => {})
}

await cleanup()
try {
  await restWrite('Warehouse', 'POST', null, {
    id: WH, code: `${T}W`, name: `${T} Kho thử`, warehouse_type: 'CENTRAL',
    inventory_mode: 'QR', is_active: true, updated_at: now(),
  })
  const VT = randomUUID()
  await restWrite('VehicleType', 'POST', null, { id: VT, code: `${T}VT`, name: `${T} Loại xe`, is_active: true, updated_at: now() })
  const CO = ['A', 'B', 'C', 'D'].map(k => ({ id: randomUUID(), code: `${T}${k}` }))
  await restWrite('TransportCompany', 'POST', null, CO.map(c => ({
    id: c.id, code: c.code, name: `${c.code} vận tải`, is_active: true, updated_at: now(),
  })))
  const VM1 = randomUUID(), VM2 = randomUUID()
  await restWrite('vehicle_model', 'POST', null, [
    { id: VM1, sap_code: `${T}M1`, name: `${T} Xe 1`, parent_type_id: VT, capacity_mode: 'TON', max_tons: 5, tariff_unit: 'PER_TRIP', is_active: true, updated_at: now() },
    { id: VM2, sap_code: `${T}M2`, name: `${T} Xe 2`, parent_type_id: VT, capacity_mode: 'TON', max_tons: 5, tariff_unit: 'PER_TRIP', is_active: true, updated_at: now() },
  ])

  // ── [1] ĐUA GHI POST /tms/freight/shares (2 × 60% cùng lúc) ──
  const raceCreate = await Promise.all([
    api('/tms/freight/shares', 'POST', { from_warehouse_id: WH, transport_company_id: CO[0].id, share_pct: 60 }),
    api('/tms/freight/shares', 'POST', { from_warehouse_id: WH, transport_company_id: CO[1].id, share_pct: 60 }),
  ])
  const shares1 = await restAll('carrier_share_target', `select=id,share_pct,is_active&from_warehouse_id=eq.${WH}&is_active=eq.true`)
  const sum1 = shares1.reduce((s, r) => s + Number(r.share_pct), 0)
  check('[1] Đua ghi 2 × POST /freight/shares 60% cùng lúc không được vượt 100%',
    sum1 <= 100.0001,
    `http=${raceCreate.map(r => r.s)} activeRows=${shares1.length} sum=${sum1}%`)
  await restWrite('carrier_share_target', 'DELETE', `from_warehouse_id=eq.${WH}`)

  // ── [2] ĐUA GHI PUT /tms/freight/shares/:id (bật lại 2 dòng tắt × 60% cùng lúc) ──
  const offA = (await api('/tms/freight/shares', 'POST', { from_warehouse_id: WH, transport_company_id: CO[2].id, share_pct: 60, is_active: false })).j?.data
  const offB = (await api('/tms/freight/shares', 'POST', { from_warehouse_id: WH, transport_company_id: CO[3].id, share_pct: 60, is_active: false })).j?.data
  const raceEnable = await Promise.all([
    api(`/tms/freight/shares/${offA.id}`, 'PUT', { is_active: true }),
    api(`/tms/freight/shares/${offB.id}`, 'PUT', { is_active: true }),
  ])
  const shares2 = await restAll('carrier_share_target', `select=id,share_pct,is_active&from_warehouse_id=eq.${WH}&is_active=eq.true`)
  const sum2 = shares2.reduce((s, r) => s + Number(r.share_pct), 0)
  check('[2] Đua ghi 2 × PUT /freight/shares bật lại (60% + 60%) cùng lúc không được vượt 100%',
    sum2 <= 100.0001,
    `http=${raceEnable.map(r => r.s)} activeRows=${shares2.length} sum=${sum2}%`)

  // ── [3] POST /tms/freight/tariffs/upload với ngày không tồn tại trên lịch "31/02/2026" ──
  const rowValid = {
    'Phường/Xã (Mới)': `${T}-Phuong1`, 'DVVT': CO[0].code, 'Mã xe SAP': `${T}M1`,
    'Cước (VND)': 1500000, 'Cự ly (Km)': 20,
  }
  const upBadDate = await upload('/tms/freight/tariffs/upload', xlsxOf([rowValid]), {
    warehouse_id: WH, effective_from: '31/02/2026',
  })
  check('[3] Upload bảng cước với effective_from="31/02/2026" phải trả 400 (không 500)',
    upBadDate.s === 400,
    `http=${err(upBadDate)}`)

  // ── [4] Kiểm chứng uploadTariffs: bodyFrom "01/10/2026" + dòng is_active=false được bật lại ──
  const up1 = await upload('/tms/freight/tariffs/upload', xlsxOf([rowValid]), {
    warehouse_id: WH, effective_from: '01/10/2026',
  })
  const t1 = (await restAll('freight_tariff', `select=id,effective_from,price,is_active&from_warehouse_id=eq.${WH}`))[0]
  await restWrite('freight_tariff', 'PATCH', `id=eq.${t1.id}`, { is_active: false })
  const pre2 = await upload('/tms/freight/tariffs/upload?preflight=1', xlsxOf([rowValid]), {
    warehouse_id: WH, effective_from: '01/10/2026',
  })
  const up2 = await upload('/tms/freight/tariffs/upload', xlsxOf([rowValid]), {
    warehouse_id: WH, effective_from: '01/10/2026',
  })
  const t2 = (await restAll('freight_tariff', `select=id,effective_from,price,is_active&id=eq.${t1.id}`))[0]
  const pre2Upd = pre2.j?.data?.to_update ?? pre2.j?.data?.summary?.toUpdate ?? pre2.j?.data?.toUpdate
  check('[4] Upload cước nhận "01/10/2026" -> 2026-10-01 và upload đè dòng is_active=false cùng giá báo cập nhật=1 + bật lại active',
    up1.s === 200 && t1?.effective_from === '2026-10-01' && pre2.s === 200 && pre2Upd === 1 && up2.s === 200 && t2?.is_active === true,
    `up1=${err(up1)} eff=${t1?.effective_from} pre2_upd=${pre2Upd} up2=${err(up2)} active=${t2?.is_active}`)

  // ── [5] Kiểm chứng POST /tms/freight/recompute (RPC freight_apply_estimates) ──
  await restWrite('Customer', 'POST', null, {
    id: randomUUID(), ship_to_code: `${T}ST1`, name: `${T} Khách`, ward_code: `${T}-Phuong1`,
    is_active: true, auto_created: false, updated_at: now(),
  })
  const gdoId = randomUUID()
  await restWrite('GroupDeliveryOrder', 'POST', null, {
    id: gdoId, group_code: `${T}_X_011026_1`, warehouse_id: WH, dvvt: CO[0].code,
    vehicle_model_id: VM1, delivery_date: '2026-10-05', planned_date: '2026-10-05',
    shipto_party: `${T}ST1`, status: 'PENDING', created_at: now(), updated_at: now(),
  })
  const rec = await api('/tms/freight/recompute', 'POST', {
    warehouse_id: WH, date_from: '2026-10-01', date_to: '2026-10-10',
  })
  const gdoAfter = (await restAll('GroupDeliveryOrder', `select=freight_estimated,freight_tariff_id&id=eq.${gdoId}`))[0]
  check('[5] POST /tms/freight/recompute ghi đúng freight_estimated & freight_tariff_id qua RPC freight_apply_estimates',
    rec.s === 200 && Number(gdoAfter?.freight_estimated) === 1500000 && gdoAfter?.freight_tariff_id === t1.id,
    `rec=${err(rec)} est=${gdoAfter?.freight_estimated} tid=${gdoAfter?.freight_tariff_id === t1.id}`)

  // ── [6] Kiểm chứng vehicle_model_refs (extra_vehicle_model_ids + channels) & deleteVehicleType BAD_ID ──
  await restWrite('khvc_lines', 'POST', null, {
    id: randomUUID(), group_code: `${T}KH1`, do_no: `${T}DO1`, warehouse_code: `${T}W`,
    extra_vehicle_model_ids: [VM2], sync_status: 'ACTIVE', created_at: now(), updated_at: now(),
  })
  const delExtra = await api(`/tms/vehicle-models/${VM2}`, 'DELETE')
  await restWrite('khvc_lines', 'DELETE', `group_code=eq.${T}KH1`)
  await restWrite('LookupValue', 'POST', null, {
    id: randomUUID(), type: 'customer_channel', value: `${T}CH1`,
    meta: { dispatch_vehicles: { '*': [VM2] } }, created_at: now(), updated_at: now(),
  })
  const delChan = await api(`/tms/vehicle-models/${VM2}`, 'DELETE')
  const delBadVt = await api('/tms/vehicle-types/not-a-uuid', 'DELETE')
  check('[6] vehicle_model_refs chặn xe phụ ở khvc_lines + kênh khách hàng; deleteVehicleType ID rác -> 400',
    delExtra.s === 409 && /Kế hoạch xuất/.test(delExtra.j?.error?.message ?? '')
    && delChan.s === 409 && /kênh khách hàng/.test(delChan.j?.error?.message ?? '')
    && delBadVt.s === 400,
    `extra=${err(delExtra)} · chan=${err(delChan)} · badVt=${err(delBadVt)}`)
} finally {
  await cleanup()
  const left =
    (await restAll('Warehouse', `select=id&id=eq.${WH}`)).length +
    (await restAll('freight_tariff', `select=id&from_warehouse_id=eq.${WH}`)).length +
    (await restAll('carrier_share_target', `select=id&from_warehouse_id=eq.${WH}`)).length +
    (await restAll('vehicle_model', `select=id&sap_code=like.${T}*`)).length +
    (await restAll('VehicleType', `select=id&code=like.${T}*`)).length +
    (await restAll('TransportCompany', `select=id&code=like.${T}*`)).length +
    (await restAll('GroupDeliveryOrder', `select=id&group_code=like.${T}*`)).length
  check('[99] Dọn sạch 0 sót', left === 0, `còn ${left}`)
}
finish('t2-freight-veh')
