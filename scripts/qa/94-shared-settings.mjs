// MỤC CÀI ĐẶT DÙNG CHUNG MỌI KHO: ai sửa được (28/12/2026, user duyệt "1. ok"). Gọi thật từng cửa, không đọc chữ trong code:
//   · người chỉ được giao một kho, dù đủ MỌI quyền: mọi cửa ghi mục dùng chung → 403 SCOPE_LIMITED, số liệu không đổi; phần riêng của kho mình vẫn sửa được;
//   · người phạm vi Toàn quốc cùng chức danh: không cửa nào chặn;
//   · mục dùng chung của Sản xuất: giữ ĐỦ mọi kho chế biến (kể cả qua kho cha) thì sửa được; mở thêm một kho chế biến nữa thì hết sửa, được giao thêm kho đó thì sửa lại được.
// Danh sách cửa lấy từ chính tệp route (sharedCompany / sharedKitchens); cửa nào PHẢI có lớp chặn do backend/tests/unit/sharedSetting.test.ts gác.
// Tự dựng kho, chức danh, người, mã hàng; dọn 0 sót. Chạy: node scripts/localdb/qa.mjs 94-shared-settings.mjs
import { readFileSync } from 'fs'
import { createRequire } from 'module'
import { randomUUID } from 'crypto'
import { login, api, check, finish, BASE, restAll, restWrite } from './lib.mjs'
import bcrypt from '../../backend/node_modules/bcrypt/bcrypt.js'
const XLSX = createRequire(import.meta.url)('../../backend/node_modules/xlsx')

if (process.env.QA_LOCALDB !== '1') { console.log('⏭  chỉ chạy tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
const TAG = 'QA94', now = () => new Date().toISOString()
const WP = 'QA94_P', WK = 'QA94_K', WN = 'QA94_N'   // nhà máy thử · kho chế biến thử của nó · kho thường
const src = f => readFileSync(new URL(`../../backend/src/routes/${f}.ts`, import.meta.url), 'utf8')

async function cleanup() {
  for (const e of await restAll('Employee', `select=id&employee_code=like.${TAG}*`)) { await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  await restWrite('JobTitle', 'DELETE', `name=like.${TAG}*`)
  await restWrite('Material', 'DELETE', `material_code=like.${TAG}*`)
  await restWrite('warehouse_vehicle_model', 'DELETE', `warehouse_id=in.(${WP},${WK},${WN})`)
  for (const w of [WK, WN, WP]) await restWrite('Warehouse', 'DELETE', `id=eq.${w}`)
}

await login(); await cleanup()
const pw = 'Qa' + randomUUID().slice(0, 10) + '!'   // dùng một lần, không in
const signIn = async n => (await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `qa94${n}@test.local`, password: pw }) })).json()).data.token
const as = token => async (path, method, body) => {
  const r = await fetch(`${BASE}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: method === 'DELETE' ? undefined : JSON.stringify({ qty_semantics: 'base', ...body }) })
  const j = await r.json().catch(() => null); return { s: r.status, code: j?.error?.code, msg: j?.error?.message, j }
}
const locked = r => r.s === 403 && r.code === 'SCOPE_LIMITED'
const addWh = (id, name, parent) => restWrite('Warehouse', 'POST', null, { id, code: id.replace('_', ''), name, warehouse_type: 'CENTRAL', inventory_mode: 'QR', parent_warehouse_id: parent ?? null, updated_at: now() })
try {
  await addWh(WP, 'Nhà máy thử mục chung'); await addWh(WN, 'Kho thường thử mục chung')
  const kitchens = await restAll('Warehouse', 'select=id&parent_warehouse_id=not.is.null&is_active=eq.true')   // chưa có kho chế biến thử
  check('[0] DB có kho chế biến để thử', kitchens.length > 0, `${kitchens.length}`)
  const me = await api('/auth/me'), jt = randomUUID()
  await restWrite('JobTitle', 'POST', '', { id: jt, name: `${TAG} đủ mọi quyền`, module_permissions: me.j.data.user.module_permissions, updated_at: now() })
  const person = async (n, scope, whs) => {
    const id = randomUUID()
    await restWrite('Employee', 'POST', '', { id, employee_code: `${TAG}${n}`, name: `Người thử ${n}`, email: `qa94${n}@test.local`, password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jt, warehouse_id: whs[0], warehouse_scope: scope, updated_at: now() })
    for (const w of whs) await restWrite('UserWarehouseAccess', 'POST', '', { id: randomUUID(), employee_id: id, warehouse_id: w })
    return { id, call: as(await signIn(n)) }
  }
  const [one, boss, cook] = [await person(1, 'ASSIGNED', [WN]), await person(2, 'NATIONAL', [WN]), await person(3, 'ASSIGNED', kitchens.map(k => k.id))]

  // ── Mọi cửa ghi có lớp chặn, gọi thật với thân rỗng và id không có thật (không ghi được gì) ──
  const none = randomUUID()
  const doors = ['wms', 'masterdata', 'tms', 'hr'].flatMap(f => [...src(f).matchAll(/^router\.(post|put|patch|delete)\s*\('([^']+)'.*?, (sharedCompany|sharedKitchens),/gm)]
    .map(m => ({ method: m[1].toUpperCase(), path: `/${f}${m[2].replace(/:\w+/g, none)}`, name: `${m[1].toUpperCase()} /${f}${m[2]}`, group: m[3] })))
  const hit = async (who, list) => { const out = []; for (let i = 0; i < list.length; i += 6) out.push(...await Promise.all(list.slice(i, i + 6).map(async d => ({ ...d, r: await who.call(d.path, d.method, {}) })))); return out }
  const show = l => l.map(d => `${d.name}: ${d.r.s} ${d.r.code ?? ''}`).slice(0, 6).join(' | ')
  const K = doors.filter(d => d.group === 'sharedKitchens')
  check('[1] Có đủ cửa ghi mục dùng chung để thử (toàn công ty ≥ 36, Sản xuất ≥ 13)', doors.length - K.length >= 36 && K.length >= 13, `${doors.length - K.length} + ${K.length}`)
  const a = (await hit(one, doors)).filter(d => !locked(d.r))
  check(`[2] Người một kho, đủ mọi quyền: cả ${doors.length} cửa đều 403 SCOPE_LIMITED`, !a.length, show(a))
  const b = (await hit(boss, doors)).filter(d => d.r.s === 403 || d.r.s >= 500)
  check('[3] Người Toàn quốc cùng chức danh: không cửa nào chặn, không cửa nào lỗi máy chủ', !b.length, show(b))
  const c = await hit(cook, doors), cBad = c.filter(d => (d.group === 'sharedKitchens') === locked(d.r) || d.r.s >= 500)
  check('[4] Người giữ đủ mọi kho chế biến: qua mọi cửa của Sản xuất, vẫn bị chặn ở mục chung toàn công ty', !cBad.length, show(cBad))

  // ── Cửa trộn: một lần lưu có cả phần riêng của kho lẫn mục dùng chung ──
  const mk = await api('/masterdata/materials', 'POST', { material_code: `${TAG}BTP`, short_name: 'BTP thử mục chung', material_description: 'BTP thử mục chung', base_unit: 'KG', is_semi_finished: true, liters_per_kg: 0.97, tank_hold_hours: 24 })
  const mid = mk.j?.data?.id; check('[5] Dựng mã bán thành phẩm thử', mk.s < 300 && !!mid, JSON.stringify(mk.j).slice(0, 160))
  const mat = async () => { const [m] = await restAll('Material', `select=tank_hold_hours,liters_per_kg,material_description&id=eq.${mid}`); return `${m.tank_hold_hours}/${m.liters_per_kg}/${m.material_description}` }
  const kid = kitchens[0].id, hold = h => ({ warehouse_id: kid, hold_hours: [{ material_id: mid, tank_hold_hours: h }] })
  const ok1 = await cook.call('/wms/production/settings', 'PUT', hold(36)), ok2 = await cook.call(`/wms/production/btp/${mid}/mes`, 'PUT', { liters_per_kg: 0.95 }), v1 = await mat()
  check('[6] Đơn vị chỉ có các kho chế biến người này giữ: lưu hạn lưu bồn và quy đổi lít được', ok1.s === 200 && ok2.s === 200 && v1.startsWith('36/0.95/'), `${ok1.s} ${ok2.s} ${ok2.msg ?? ''} ${v1}`)

  // Bản CHUNG của Cài đặt MES và của Cặp tỷ lệ: một cửa cho cả bản chung lẫn bản kho nên lớp chặn nằm trong controller. Lưu lại đúng giá trị đang có, không đổi gì.
  const cm0 = (await api('/wms/production/settings')).j.data, noop = { warehouse_id: null, mes_closed_hide_hours: cm0.mes_closed_hide_hours }, RP = '/wms/production/material-ratios'
  const common = async who => { const a = [await who.call('/wms/production/settings', 'PUT', noop), await who.call(RP, 'POST', { source_id: mid, source_qty: 1, targets: [{ target_id: mid, target_qty: 1 }] }),
    await who.call(RP, 'PUT', { ids: [none], source_id: mid, source_qty: 1, targets: [{ target_id: mid, target_qty: 1 }] }), await who.call(`${RP}/${none}`, 'DELETE')]; return a }
  const cOne = await common(one), cBoss = await common(boss), cCook = await common(cook)   // cặp thử cố ý sai (mã gốc = mã đích, id không có thật): qua lớp chặn thì 422 / 409 / 404
  const passed = l => l.map(r => r.s).join() === '200,422,422,404'
  check('[6b] Bản Chung của Cài đặt MES và Cặp tỷ lệ: người một kho ⇒ 403 SCOPE_LIMITED cả bốn cửa; người Toàn quốc và người giữ đủ kho chế biến ⇒ qua', cOne.every(locked) && passed(cBoss) && passed(cCook), `${cOne.map(r => r.s)} / ${cBoss.map(r => r.s)} / ${cCook.map(r => r.s)}`)

  await addWh(WK, 'Kho chế biến thử thứ hai', WP)
  const d = (await hit(cook, K)).filter(x => !locked(x.r))
  check('[7] Mở thêm một kho chế biến: người chỉ giữ các kho cũ bị chặn ở mọi cửa của Sản xuất', !d.length && (await common(cook)).every(locked), show(d))
  const x1 = await cook.call('/wms/production/settings', 'PUT', hold(48)), x2 = await cook.call(`/masterdata/materials/${mid}`, 'PUT', { tank_hold_hours: 48 }), x3 = await cook.call(`/masterdata/materials/${mid}`, 'PUT', { liters_per_kg: 0.5 })
  check('[8] Hạn lưu bồn (Cài đặt MES và form Mã hàng), quy đổi lít: 403 và số không đổi', [x1, x2, x3].every(locked) && await mat() === v1, `${x1.s} ${x2.s} ${x3.s} ${await mat()}`)
  const [w0] = await restAll('Warehouse', `select=mes_closed_hide_hours,mes_own_keys&id=eq.${kid}`)
  const own = await cook.call('/wms/production/settings', 'PUT', { warehouse_id: kid, mes_closed_hide_hours: w0.mes_closed_hide_hours ?? 12 })
  if (!w0.mes_own_keys.includes('mes_closed_hide_hours')) await api('/wms/production/settings', 'PUT', { warehouse_id: kid, inherit: ['mes_closed_hide_hours'] })   // kho thật: trả ô về theo Chung như cũ
  const name = await cook.call(`/masterdata/materials/${mid}`, 'PUT', { material_description: 'BTP thử đổi tên' })
  check('[9] Phần riêng của kho mình vẫn lưu được; sửa ô thường của mã hàng vẫn được', own.s === 200 && name.s === 200 && (await mat()).endsWith('/BTP thử đổi tên'), `${own.s} ${own.msg ?? ''} / ${name.s} ${name.msg ?? ''}`)

  // Excel Mã hàng là cửa thứ ba của cùng hai số đó
  const up = async who => {
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([{ material_code: `${TAG}BTP`, material_description: 'BTP thử đổi tên', liters_per_kg: 0.6 }]), 'S')
    const fd = new FormData(); fd.append('file', new Blob([XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })]), 'ma-hang.xlsx')
    const r = await fetch(`${BASE}/api/masterdata/materials/upload`, { method: 'POST', headers: { Authorization: `Bearer ${await signIn(who)}` }, body: fd }); return { s: r.status, t: await r.text() }
  }
  const u = await up(3); check('[10] Nạp Excel Mã hàng có quy đổi lít: báo lỗi dòng, số không đổi', /được giao đủ các kho chế biến/.test(u.t) && (await mat()).startsWith('36/0.95/'), `${u.s} ${u.t.slice(0, 200)} ${await mat()}`)

  // Giao thêm: giao KHO CHA là giao luôn kho chế biến của nó
  await restWrite('UserWarehouseAccess', 'POST', '', { id: randomUUID(), employee_id: cook.id, warehouse_id: WP })
  const cook2 = { call: as(await signIn(3)) }, y = await cook2.call('/wms/production/settings', 'PUT', hold(48)), u2 = await up(3)
  check('[11] Được giao thêm nhà máy có kho chế biến đó: sửa lại được cả ở màn hình lẫn Excel', y.s === 200 && u2.s < 300 && (await mat()).startsWith('48/0.6/'), `${y.s} ${u2.s} ${u2.t.slice(0, 160)} ${await mat()}`)

  // ── Bản riêng kho và hai danh mục để mở ──
  const [vm] = await restAll('vehicle_model', 'select=id&is_active=eq.true&limit=1')
  const o1 = await one.call(`/tms/vehicle-models/${vm.id}/warehouses/${WN}`, 'PUT', { max_drops: 3 }), o2 = await one.call(`/tms/vehicle-models/${vm.id}/warehouses/${WN}`, 'DELETE')
  const open = await Promise.all(['/tms/transport-companies', '/tms/vehicles'].map(p => one.call(p, 'POST', {})))
  check('[12] Người một kho: bản riêng của kho mình cho dòng xe vẫn sửa / gỡ được; Nhà cung cấp, Đơn vị vận tải và Xe không đòi phạm vi Toàn quốc', o1.s < 300 && o2.s < 300 && open.every(r => r.s !== 403 && r.s < 500), `${o1.s} ${o1.msg ?? ''} ${o2.s} / ${open.map(r => r.s)}`)
} finally { await cleanup() }
const left = (await restAll('Employee', `select=id&employee_code=like.${TAG}*`)).length + (await restAll('Material', `select=id&material_code=like.${TAG}*`)).length + (await restAll('Warehouse', `select=id&id=in.(${WP},${WK},${WN})`)).length + (await restAll('JobTitle', `select=id&name=like.${TAG}*`)).length
check('[13] Dọn 0 sót', left === 0, String(left))
finish('94-SHARED-SETTINGS')
