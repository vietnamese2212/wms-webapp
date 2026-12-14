// GÓI 74 — cảnh báo: danh sách / ack / bỏ ack cắt theo kho + loại kho — G8-01
// Gemini viết khi test nhóm 8 (14/12, docs/plans/gemini-test-2026-12-14/g8.md) — phép kiểm khẳng định HÀNH VI ĐÚNG, Claude nâng thành gói hồi quy.
// G8-01 — alerts: IDOR ack/unack chéo kho & chéo loại kho + listAlerts rò total kho ngoài phạm vi.
import { randomUUID } from 'crypto'
import { login, check, finish, FIX, BASE, restAll, restWrite } from './lib.mjs'
import bcrypt from '../../backend/node_modules/bcrypt/bcrypt.js'

const TAG = 'QA74A'
await login()

async function clean() {
  await restWrite('alert_events', 'DELETE', `dedup_key=like.${TAG}*`).catch(() => {})
  for (const e of await restAll('Employee', `select=id&employee_code=like.${TAG}*`)) {
    await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`).catch(() => {})
    await restWrite('Employee', 'DELETE', `id=eq.${e.id}`).catch(() => {})
  }
  for (const j of await restAll('JobTitle', `select=id&name=like.${TAG}*`)) {
    await restWrite('JobTitle', 'DELETE', `id=eq.${j.id}`).catch(() => {})
  }
}
await clean()

const now = () => new Date().toISOString()
const jid = randomUUID(), eid = randomUUID()
const pw = 'Gem' + randomUUID().slice(0, 10) + '!'
const email = `${TAG.toLowerCase()}01@test.local`
const idWhB = randomUUID(), idCatB = randomUUID()

try {
  await restWrite('JobTitle', 'POST', '', [{
    id: jid, name: `${TAG} role`, updated_at: now(),
    module_permissions: { alerts: ['view', 'ack'] },
  }])
  await restWrite('Employee', 'POST', '', [{
    id: eid, employee_code: `${TAG}01`, name: `${TAG} user`, email,
    password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jid,
    warehouse_id: FIX.WH_QR.id, warehouse_scope: 'ASSIGNED',
    allowed_categories: ['Thành phẩm'], updated_at: now(),
  }])
  await restWrite('UserWarehouseAccess', 'POST', '', [{
    id: randomUUID(), employee_id: eid, warehouse_id: FIX.WH_QR.id,
  }])

  // Dựng 2 cảnh báo mở: (1) ở Kho B (ngoài phạm vi kho), (2) ở Kho A nhưng loại Bao bì (ngoài phạm vi loại)
  await restWrite('alert_events', 'POST', '', [
    {
      id: idWhB, rule: 'EXPIRY_LOW', dedup_key: `${TAG}|WHB|${idWhB}`, severity: 'CRITICAL',
      warehouse_id: FIX.WH_QTY.id, warehouse_name: FIX.WH_QTY.name, category: 'Thành phẩm',
      title: `${TAG} canh bao kho B`, detail: 'test', first_seen: now(), last_seen: now(), updated_at: now(),
    },
    {
      id: idCatB, rule: 'EXPIRY_LOW', dedup_key: `${TAG}|CATB|${idCatB}`, severity: 'WARNING',
      warehouse_id: FIX.WH_QR.id, warehouse_name: FIX.WH_QR.name, category: 'Bao bì',
      title: `${TAG} canh bao khac loai`, detail: 'test', first_seen: now(), last_seen: now(), updated_at: now(),
    },
  ])

  const lr = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: pw }),
  })
  const tk = (await lr.json().catch(() => null))?.data?.token
  check('Đăng nhập tài khoản QA74A (kho Ba Vì, chỉ Thành phẩm)', !!tk, `http=${lr.status}`)

  const call = async (path, method = 'GET') => {
    const r = await fetch(`${BASE}/api${path}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` },
    })
    let j = null; try { j = JSON.parse(await r.text()) } catch {}
    return { s: r.status, j }
  }

  // 1) GET /wms/alerts lọc đích danh Kho B (ngoài phạm vi) → kiểm rò total
  const listWhB = await call(`/wms/alerts?status=open&warehouse_id=${FIX.WH_QTY.id}`)
  const rowsB = listWhB.j?.data?.rows?.length ?? -1
  const totalB = listWhB.j?.data?.total ?? -1
  console.log(`  [MEASURE] GET ?warehouse_id=KhoB: http=${listWhB.s} rows=${rowsB} total=${totalB}`)
  check('GET /wms/alerts?warehouse_id=KhoB KHÔNG trả total > 0 cho kho ngoài phạm vi',
    listWhB.s === 403 || totalB === 0, `http=${listWhB.s} rows=${rowsB} total=${totalB}`)

  // 2) GET /wms/alerts không lọc kho → so total với rows.length
  const listAll = await call('/wms/alerts?status=open')
  const rowsAll = listAll.j?.data?.rows?.length ?? -1
  const totalAll = listAll.j?.data?.total ?? -1
  console.log(`  [MEASURE] GET /wms/alerts (open): http=${listAll.s} rows=${rowsAll} total=${totalAll}`)
  check('GET /wms/alerts: total phải khớp phạm vi (không lớn hơn rows khi < 1000)',
    totalAll === rowsAll, `rows=${rowsAll} total=${totalAll}`)

  // 3) POST /wms/alerts/:id/ack trên cảnh báo Kho B → đọc lại DB
  const ackB = await call(`/wms/alerts/${idWhB}/ack`, 'POST')
  const dbWhBAfterAck = (await restAll('alert_events', `select=id,ack_by,ack_at&id=eq.${idWhB}`))[0]
  console.log(`  [MEASURE] POST ack KhoB: http=${ackB.s} DB.ack_by=${dbWhBAfterAck?.ack_by} DB.ack_at=${dbWhBAfterAck?.ack_at}`)
  check('POST ack cảnh báo Kho B phải bị chặn (403) và DB.ack_at vẫn null',
    ackB.s === 403 && dbWhBAfterAck?.ack_at == null, `http=${ackB.s} ack_by=${dbWhBAfterAck?.ack_by}`)

  // 4) DELETE /wms/alerts/:id/ack trên cảnh báo Kho B → đọc lại DB
  const unackB = await call(`/wms/alerts/${idWhB}/ack`, 'DELETE')
  const dbWhBAfterUnack = (await restAll('alert_events', `select=id,ack_by,ack_at&id=eq.${idWhB}`))[0]
  console.log(`  [MEASURE] DELETE unack KhoB: http=${unackB.s} DB.ack_at=${dbWhBAfterUnack?.ack_at}`)
  check('DELETE unack cảnh báo Kho B phải bị chặn (403)',
    unackB.s === 403, `http=${unackB.s} ack_at=${dbWhBAfterUnack?.ack_at}`)

  // 5) POST /wms/alerts/:id/ack trên cảnh báo khác loại (Bao bì) cùng Kho A → đọc lại DB
  const ackCat = await call(`/wms/alerts/${idCatB}/ack`, 'POST')
  const dbCatAfterAck = (await restAll('alert_events', `select=id,ack_by,ack_at&id=eq.${idCatB}`))[0]
  console.log(`  [MEASURE] POST ack khác loại (Bao bì): http=${ackCat.s} DB.ack_by=${dbCatAfterAck?.ack_by}`)
  check('POST ack cảnh báo ngoài loại kho phải bị chặn (403) và DB.ack_at vẫn null',
    ackCat.s === 403 && dbCatAfterAck?.ack_at == null, `http=${ackCat.s} ack_by=${dbCatAfterAck?.ack_by}`)
} finally {
  await clean()
  const left = (await restAll('alert_events', `select=id&dedup_key=like.${TAG}*`)).length
    + (await restAll('Employee', `select=id&employee_code=like.${TAG}*`)).length
    + (await restAll('JobTitle', `select=id&name=like.${TAG}*`)).length
  console.log(`  [CLEANUP] ${TAG} còn sót = ${left}`)
}
finish('ALERTS-SCOPE')
