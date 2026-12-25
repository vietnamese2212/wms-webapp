// GÓI 92 — GIẢ LẬP VAI TRÒ (25/12/2026): phiên giả lập phải cư xử Y HỆT một tài khoản thật cùng chức danh, kho, loại kho.
// Với MỌI chức danh: tạo tài khoản thật, đăng nhập, rồi so token + phản hồi API với phiên giả lập của superadmin.
//   node scripts/localdb/qa.mjs 92-role-sim.mjs     (chỉ chạy tại máy; tag QA92, dọn 0 sót)
import { randomUUID } from 'crypto'
import { login, check, finish, BASE, restAll, restWrite, authToken } from './lib.mjs'

console.log('── GÓI 92 · GIẢ LẬP VAI TRÒ ──')
if (process.env.QA_LOCALDB !== '1') { console.log('  ⏭  chỉ chạy trên DB tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
await login()
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const T = 'QA92', EID = randomUUID(), PW = 'Vai' + randomUUID().slice(0, 10) + '9!', MAIL = 'qa92@test.local', now = () => new Date().toISOString()
const claims = t => JSON.parse(Buffer.from(t.split('.')[1], 'base64url'))
const call = async (tk, path, method = 'GET', body) => {
  const x = await fetch(`${BASE}/api${path}`, { method, headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  const j = await x.json().catch(() => null); return { s: x.status, d: j?.data, code: j?.error?.code }
}
const as = tk => (path, method, body) => call(tk, path, method, body)
const cleanup = async () => {
  for (const e of await restAll('Employee', `select=id&employee_code=like.${T}*`)) { await restWrite('auth_login_events', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  await restWrite('auth_login_events', 'DELETE', `email=eq.${MAIL}`)
}
const ADMIN = authToken(), adminId = claims(ADMIN).sub
await cleanup()
try {
  const opt = (await call(ADMIN, '/auth/role-sim/options')).d
  const wh = opt.warehouses.find(w => w.name === 'Kho Ba Vì') ?? opt.warehouses[0], cat = opt.categories[0].value, ncc = opt.carriers[0].id
  await restWrite('Employee', 'POST', '', [{ id: EID, employee_code: `${T}01`, name: `${T} người thật`, email: MAIL, password: await bcrypt.hash(PW, 4), is_active: true, warehouse_scope: 'ASSIGNED', warehouse_id: wh.id, allowed_categories: [cat], updated_at: now() }])
  await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: EID, warehouse_id: wh.id }])
  const real = async (patch = {}) => { await restWrite('Employee', 'PATCH', `id=eq.${EID}`, { ...patch, updated_at: now() }); return (await call('', '/auth/login', 'POST', { email: MAIL, password: PW })).d }
  const sim = (tk, jt, x = {}) => { const post = as(tk); return post('/auth/role-sim', 'POST', { job_title_id: jt.id, warehouse_scope: 'ASSIGNED', warehouse_ids: [wh.id], categories: [cat], ncc_id: jt.is_carrier ? ncc : null, ...x }) }

  const stop = tk => { const post = as(tk); return post('/auth/role-sim/stop', 'POST', {}) }

  // ── Mọi chức danh: token và hồ sơ giống tài khoản thật ──
  const same = o => JSON.stringify(Object.fromEntries(Object.entries(o).filter(([k]) => !['sub', 'id', 'name', 'email', 'employee_code', 'iat', 'exp', 'sim', 'role_sim'].includes(k)).sort()))
  const someone = (await restAll('Employee', 'select=id&job_title_id=not.is.null&employee_code=not.like.QA*&order=id&limit=1'))[0].id
  const diff = [], apiDiff = [], PATHS = ['/masterdata/employees', '/hr/leaves', '/hr/leaves?to_approve=true', '/hr/rules/mine', '/hr/rules', '/hr/self/flags', '/hr/skills', '/hr/shift-rules', '/masterdata/job-titles', '/masterdata/departments', '/masterdata/warehouses', '/masterdata/locations?page=1&limit=50', '/masterdata/admin-audit?page=1', '/wms/inventory?page=1&limit=50', '/wms/inbound-orders?page=1&limit=50', '/wms/outbound?page=1&limit=50', '/wms/settings', '/wms/warehouse-costs?period=2026-11', '/tms/orders?page=1&limit=50', '/tms/vehicles', `/hr/employees/${someone}/skills`]
  const strip = d => JSON.stringify(d ?? null).split(EID).join('ME').split(adminId).join('ME')
  let cur = ADMIN, n200 = 0
  for (const jt of opt.job_titles) {
    const r = await real({ job_title_id: jt.id, ncc_id: jt.is_carrier ? ncc : null })
    const s = (await sim(cur, jt)).d            // đổi thẳng từ vai này sang vai khác, không thoát ra
    if (!s) { diff.push(`${jt.name}: không vào được`); continue }
    cur = s.token
    if (same(claims(r.token)) !== same(claims(s.token)) || same(r.user) !== same(s.user)) diff.push(jt.name)
    await Promise.all(PATHS.map(async p => {
      const [a, b] = await Promise.all([call(r.token, p), call(s.token, p)])
      if (a.s === 404) apiDiff.push(`đường dẫn sai ${p}`)
      if (a.s === 200) n200++
      // danh sách nhân viên / nhật ký có dòng của chính người gọi ⇒ chỉ so mã trả lời và những người khác
      const ids = d => (Array.isArray(d) ? d : d?.rows ?? d?.data ?? []).map?.(x => x.id).filter(i => i !== EID && i !== adminId).sort().join()
      if (a.s !== b.s || (/employees|admin-audit/.test(p) ? (p.includes('audit') ? false : ids(a.d) !== ids(b.d)) : strip(a.d) !== strip(b.d))) apiDiff.push(`${jt.name} ${p} ${a.s}/${b.s}`)
    }))
  }
  check(`[1] ${opt.job_titles.length} chức danh: quyền, kho, loại kho, cờ vai trò giống hệt tài khoản thật`, !diff.length && opt.job_titles.length > 10, diff.slice(0, 5).join(' · '))
  check('[2] Dữ liệu máy chủ trả về giống hệt tài khoản thật', !apiDiff.length && n200 > 100, `${n200} phản hồi có dữ liệu đem so · lệch ${apiDiff.length}: ${apiDiff.slice(0, 6).join(' · ')}`)

  // ── Vai giả lập bị chặn như người thật ──
  const fork = opt.job_titles.find(j => j.name === 'Lái xe nâng') ?? opt.job_titles.find(j => !j.is_carrier)
  const f = (await sim(cur, fork)).d
  const w = await call(f.token, '/masterdata/job-titles', 'POST', { name: `${T} không được tạo`, department_id: 'x' })
  const pw = await call(f.token, `/masterdata/employees/${adminId}/set-password`, 'PATCH', { password: 'x' })
  check('[3] Vai lái xe nâng không tạo được chức danh, không đặt được mật khẩu superadmin', w.s === 403 && [403, 404].includes(pw.s), `${w.s} · ${pw.s}`)
  const me = (await call(f.token, '/auth/me')).d
  check('[4] Tải lại trang vẫn giữ vai', me?.user.role_sim?.job_title_id === fork.id && claims(me.token).is_superadmin === false, '')

  // ── Ai bật được ──
  const boss = await real({ job_title_id: opt.job_titles.find(j => !j.is_carrier).id, ncc_id: null, warehouse_scope: 'NATIONAL' })
  const tries = await Promise.all([call(boss.token, '/auth/role-sim/options'), sim(boss.token, fork), stop(boss.token), call('rác', '/auth/role-sim/options')])
  check('[5] Tài khoản thường không xem danh mục, không vào, không dùng "Thoát" để lên superadmin', tries.map(x => x.s).join() === '403,403,403,401', tries.map(x => x.s).join())

  // ── Đầu vào sai ──
  const carrier = opt.job_titles.find(j => j.is_carrier)
  const bad = await Promise.all([sim(ADMIN, fork, { warehouse_ids: [] }), sim(ADMIN, fork, { warehouse_ids: ['khong-co'] }), sim(ADMIN, { id: 'khong-co' }), sim(ADMIN, fork, { warehouse_scope: 'X' }), carrier ? sim(ADMIN, carrier, { ncc_id: null }) : { s: 422 }])
  check('[6] Thiếu kho, kho lạ, chức danh lạ, nhà xe thiếu công ty đều báo lỗi rõ', bad.map(x => x.s).join() === '422,400,404,400,422', bad.map(x => x.s).join())
  const empty = carrier ? claims((await sim(ADMIN, carrier, { warehouse_scope: 'NATIONAL', warehouse_ids: [] })).d.token) : { warehouse_scope: 'ASSIGNED' }
  check('[7] Vai nhà xe không bao giờ thành toàn quốc', empty.warehouse_scope === 'ASSIGNED', '')

  // ── Thoát + nhật ký ──
  const out = (await stop(f.token)).d
  check('[8] Thoát ⇒ về đúng quyền superadmin', out?.user.is_superadmin === true && !out.user.role_sim && same(claims(out.token)) === same(claims(ADMIN)), '')
  const log = await restAll('admin_audit_events', `select=action,target_label&actor_id=eq.${adminId}&action=like.ROLE_SIM*`)
  check('[9] Nhật ký quản trị ghi vào và ra', log.some(l => l.action === 'ROLE_SIM_START' && /Kho/.test(l.target_label)) && log.some(l => l.action === 'ROLE_SIM_STOP'), `${log.length} dòng`)
} finally {
  await restWrite('admin_audit_events', 'DELETE', `actor_id=eq.${adminId}&action=like.ROLE_SIM*`)
  await cleanup()
}
finish('ROLE-SIM')
