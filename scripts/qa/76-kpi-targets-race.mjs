// GÓI 76 — mục tiêu KPI: nhiều kho lưu cùng lúc không mất, không lộ kho ngoài phạm vi — G8-03
// Gemini viết khi test nhóm 8 (14/12, docs/plans/gemini-test-2026-12-14/g8.md) — phép kiểm khẳng định HÀNH VI ĐÚNG, Claude nâng thành gói hồi quy.
// G8-03 — dashboard/kpi: PUT /wms/kpi/targets mất cập nhật khi ghi đồng thời (C8) + rò by_warehouse kho ngoài phạm vi.
import { randomUUID } from 'crypto'
import { login, api, check, finish, BASE, restAll, restWrite } from './lib.mjs'
import bcrypt from '../../backend/node_modules/bcrypt/bcrypt.js'

const TAG = 'QA76K'
await login()

async function cleanUsers() {
  for (const e of await restAll('Employee', `select=id&employee_code=like.${TAG}*`)) {
    await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`).catch(() => {})
    await restWrite('Employee', 'DELETE', `id=eq.${e.id}`).catch(() => {})
  }
  for (const j of await restAll('JobTitle', `select=id&name=like.${TAG}*`)) {
    await restWrite('JobTitle', 'DELETE', `id=eq.${j.id}`).catch(() => {})
  }
}
await cleanUsers()

const origRows = await restAll('SystemSetting', 'select=key,value,updated_by,updated_at&key=eq.kpi_targets')
const origRow = origRows[0] ?? null
const whs = (await restAll('Warehouse', 'select=id,name&limit=10')).slice(0, 6)
check('Có ≥ 6 kho trong DB để thử ghi song song', whs.length >= 6, `n=${whs.length}`)

const now = () => new Date().toISOString()
const jid = randomUUID(), eid = randomUUID()
const pw = 'Gem' + randomUUID().slice(0, 10) + '!'
const email = `${TAG.toLowerCase()}01@test.local`

try {
  // 1) Bắn 6 lời gọi PUT /wms/kpi/targets ĐỒNG THỜI cho 6 kho khác nhau
  const targets = { otif: [95, 90] }
  const resAll = await Promise.all(whs.map((w, idx) =>
    api('/wms/kpi/targets', 'PUT', { warehouse_id: w.id, targets: { otif: [90 + idx, 80 + idx] } }),
  ))
  const okCount = resAll.filter(r => r.s === 200).length
  const afterRow = (await restAll('SystemSetting', 'select=value&key=eq.kpi_targets'))[0]
  const savedByWh = afterRow?.value?.by_warehouse ?? {}
  const kept = whs.filter(w => {
    const v = savedByWh[w.id]?.otif
    return Array.isArray(v) && v[0] >= 90 && v[0] <= 95
  })
  console.log(`  [MEASURE] 6 PUT song song: http200=${okCount}/6 · DB còn lưu=${kept.length}/6 kho`)
  check('6 PUT song song cho 6 kho khác nhau phải giữ đủ 6/6 kho trong DB',
    okCount === 6 && kept.length === 6, `http200=${okCount}/6 · DB kept=${kept.length}/6`)

  // 2) Bảo đảm có ít nhất 2 kho trong by_warehouse (tuần tự) rồi thử tài khoản chỉ gán whs[0]
  await api('/wms/kpi/targets', 'PUT', { warehouse_id: whs[0].id, targets })
  await api('/wms/kpi/targets', 'PUT', { warehouse_id: whs[1].id, targets })

  await restWrite('JobTitle', 'POST', '', [{
    id: jid, name: `${TAG} role`, updated_at: now(),
    module_permissions: { dashboard: ['view', 'kpi_target'] },
  }])
  await restWrite('Employee', 'POST', '', [{
    id: eid, employee_code: `${TAG}01`, name: `${TAG} user`, email,
    password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jid,
    warehouse_id: whs[0].id, warehouse_scope: 'ASSIGNED', updated_at: now(),
  }])
  await restWrite('UserWarehouseAccess', 'POST', '', [{
    id: randomUUID(), employee_id: eid, warehouse_id: whs[0].id,
  }])

  const lr = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: pw }),
  })
  const tk = (await lr.json().catch(() => null))?.data?.token
  check('Đăng nhập tài khoản QA76K (chỉ 1 kho)', !!tk, `http=${lr.status}`)

  const call = async (path, method = 'GET', body) => {
    const r = await fetch(`${BASE}/api${path}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { s: r.status, j: await r.json().catch(() => null) }
  }

  const getRes = await call('/wms/kpi/targets')
  const getKeys = Object.keys(getRes.j?.data?.by_warehouse ?? {})
  const putRes = await call('/wms/kpi/targets', 'PUT', { warehouse_id: whs[0].id, targets: { otif: [96, 91] } })
  const putKeys = Object.keys(putRes.j?.data?.by_warehouse ?? {})
  const leaked = putKeys.filter(k => k !== whs[0].id)
  console.log(`  [MEASURE] User 1 kho: GET by_warehouse keys=${getKeys.length} · PUT by_warehouse keys=${putKeys.length} · rò ngoài scope=${leaked.length}`)
  check('PUT /wms/kpi/targets KHÔNG trả by_warehouse của kho ngoài phạm vi',
    putRes.s === 200 && leaked.length === 0, `GET=${getKeys.length} PUT=${putKeys.length} leaked=${leaked.length}`)
} finally {
  // Khôi phục nguyên trạng SystemSetting kpi_targets
  if (origRow) {
    await restWrite('SystemSetting', 'PATCH', 'key=eq.kpi_targets', {
      value: origRow.value, updated_by: origRow.updated_by, updated_at: origRow.updated_at,
    }).catch(() => {})
  } else {
    await restWrite('SystemSetting', 'DELETE', 'key=eq.kpi_targets').catch(() => {})
  }
  await cleanUsers()
  const left = (await restAll('Employee', `select=id&employee_code=like.${TAG}*`)).length
    + (await restAll('JobTitle', `select=id&name=like.${TAG}*`)).length
  console.log(`  [CLEANUP] ${TAG} còn sót = ${left}`)
}
finish('KPI-TARGETS-RACE')
