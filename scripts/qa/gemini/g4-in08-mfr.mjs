// G4 — IN-08: GET /masterdata/manufacturers/:id hở quyền đọc toàn bộ Material và bỏ qua allowed_categories
import { randomUUID } from 'crypto'
import { createRequire } from 'module'
import { login, check, finish, BASE, FIX, resolveFixtures, restAll, restWrite } from '../lib.mjs'

const bcrypt = await import('../../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)

const TAG = 'GEMIN08'
const now = () => new Date().toISOString()

await login()
await resolveFixtures()

const jid = randomUUID()
const eid = randomUUID()
const pw = 'Gem' + randomUUID().slice(0, 10) + '!'
let createdMfrId = null
const createdMatIds = []

try {
  // Tìm nhà máy có mã hàng active; nếu DB không gắn sẵn thì dựng 1 nhà máy + 2 mã hàng tag GEMIN08
  let mfrId = null
  const mfrs = await restAll('Manufacturer', 'select=id,code&is_active=eq.true')
  for (const mf of mfrs) {
    const ms = await restAll('Material', `select=id,category&manufacturer_id=eq.${mf.id}&is_active=eq.true`)
    if (ms.length > 0) { mfrId = mf.id; break }
  }
  if (!mfrId) {
    createdMfrId = randomUUID()
    await restWrite('Manufacturer', 'POST', '', [{ id: createdMfrId, code: TAG, name: `${TAG} MFR`, is_active: true, updated_at: now() }])
    for (const [idx, cat] of [[1, 'TP'], [2, 'NVL']]) {
      const mid = randomUUID()
      await restWrite('Material', 'POST', '', [{
        id: mid, material_code: `${TAG}M${idx}`, material_name: `${TAG} Mat ${idx}`, category: cat,
        manufacturer_id: createdMfrId, is_active: true, updated_at: now(),
      }])
      createdMatIds.push(mid)
    }
    mfrId = createdMfrId
  }
  const dbAllActive = await restAll('Material', `select=id,category&manufacturer_id=eq.${mfrId}&is_active=eq.true`)
  check('[0] Có nhà máy có mã hàng active trong DB', !!(mfrId && dbAllActive.length > 0), `mfr=${mfrId} db_active=${dbAllActive.length}`)

  // Tạo tài khoản KHÔNG có quyền materials và allowed_categories chỉ cho 'GEM_ONLY_NONE'
  await restWrite('JobTitle', 'POST', '', [{
    id: jid, name: `${TAG} khong quyen`, updated_at: now(),
    module_permissions: { dashboard: ['view'] },
  }])
  await restWrite('Employee', 'POST', '', [{
    id: eid, employee_code: TAG, name: `${TAG} nv`, email: `${TAG.toLowerCase()}@test.local`,
    password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jid,
    warehouse_id: FIX.WH_QR.id, warehouse_scope: 'ASSIGNED',
    allowed_categories: ['GEM_ONLY_NONE'], updated_at: now(),
  }])
  await restWrite('UserWarehouseAccess', 'POST', '', [{
    id: randomUUID(), employee_id: eid, warehouse_id: FIX.WH_QR.id,
  }])

  const lr = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${TAG.toLowerCase()}@test.local`, password: pw }),
  })
  const tk = (await lr.json().catch(() => null))?.data?.token
  check('[1] Đăng nhập tài khoản không quyền materials, allowed_categories=[GEM_ONLY_NONE]', !!tk, `http=${lr.status}`)

  const call = async (path) => {
    const r = await fetch(`${BASE}/api${path}`, { headers: { Authorization: `Bearer ${tk}` } })
    let j = null; try { j = JSON.parse(await r.text()) } catch {}
    return { s: r.status, j }
  }

  // Đối chứng: /masterdata/materials bị chặn 403
  const matRes = await call('/masterdata/materials')
  check('[2] Đối chứng GET /masterdata/materials bị chặn 403', matRes.s === 403, `http=${matRes.s}`)

  // Gọi /masterdata/manufacturers/:id
  const mfrRes = await call(`/masterdata/manufacturers/${mfrId}`)
  const returnedMats = mfrRes.j?.data?.materials ?? []
  const outOfScope = returnedMats.filter(m => m.category !== 'GEM_ONLY_NONE')
  const cats = [...new Set(outOfScope.map(m => m.category))]
  console.log(`MEASURE IN-08: mfr=${mfrId} http=${mfrRes.s} db_active=${dbAllActive.length} api_returned=${returnedMats.length} out_of_scope=${outOfScope.length} cats=${JSON.stringify(cats)}`)
  check('[3] Tái hiện IN-08: GET /masterdata/manufacturers/:id trả 200 và lộ toàn bộ Material ngoài allowed_categories',
    mfrRes.s === 200 && returnedMats.length === dbAllActive.length && outOfScope.length > 0,
    `http=${mfrRes.s} returned=${returnedMats.length}/${dbAllActive.length} outOfScope=${outOfScope.length}`)
} finally {
  for (const id of createdMatIds) await restWrite('Material', 'DELETE', `id=eq.${id}`).catch(() => {})
  if (createdMfrId) await restWrite('Manufacturer', 'DELETE', `id=eq.${createdMfrId}`).catch(() => {})
  await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${eid}`).catch(() => {})
  await restWrite('Employee', 'DELETE', `id=eq.${eid}`).catch(() => {})
  await restWrite('JobTitle', 'DELETE', `id=eq.${jid}`).catch(() => {})
  const leftE = await restAll('Employee', `select=id&employee_code=eq.${TAG}`)
  const leftJ = await restAll('JobTitle', `select=id&name=like.${TAG}*`)
  const leftM = await restAll('Material', `select=id&material_code=like.${TAG}*`)
  const leftMf = await restAll('Manufacturer', `select=id&code=eq.${TAG}`)
  check('[9] Dọn dữ liệu GEMIN08 0 sót', leftE.length === 0 && leftJ.length === 0 && leftM.length === 0 && leftMf.length === 0,
    `emp=${leftE.length} jt=${leftJ.length} mat=${leftM.length} mfr=${leftMf.length}`)
}
finish('G4-IN08')
