// GÓI 98 — AUTOMATION › XE NÂNG (31/12): camera trên giá càng nói "pallet X hạ ở ô Y" ⇒ app nhập kho / chuyển vị trí đúng một lần, đúng phiếu, đúng luật của hai cửa có sẵn.
// Tự tạo 2 kho + vị trí + mã hàng + khoá, tag QAFORK, tự dọn. Tồn được đọc thẳng từ DB, không tin câu trả lời của cửa ghi.
import { login, api, check, finish, restWrite, restAll, BASE } from './lib.mjs'
import { randomUUID } from 'crypto'

console.log('── GÓI 98 · AUTOMATION, XE NÂNG ──')
await login()
const now = () => new Date().toISOString(), ST = 'QAFORK1', MATS = ['QAFORK1M', 'QAFORK2M', 'QAFORK3M', 'QAFORK4M', 'QAFORK5M', 'QAFORK6M']
async function cleanup() {
  const whs = (await restAll('Warehouse', 'select=id&code=like.QAFORK*')).map(w => w.id), inWh = `warehouse_id=in.(${whs.join(',')})`
  await restWrite('automation_fork_moves', 'DELETE', 'station_code=like.QAFORK*')
  if (whs.length) {
    await restWrite('automation_fork_orders', 'DELETE', inWh)
    await restWrite('StocktakeLog', 'DELETE', inWh); await restWrite('InventoryEntry', 'DELETE', inWh); await restWrite('ProductionImport', 'DELETE', inWh); await restWrite('Location', 'DELETE', inWh)
  }
  await restWrite('Material', 'DELETE', 'material_code=like.QAFORK*')
  await restWrite('Warehouse', 'DELETE', 'code=like.QAFORK*')
  for (const k of await restAll('ApiKey', 'select=id&name=like.QAFORK*')) { await api(`/wms/integration-keys/${k.id}/revoke`, 'PATCH'); await api(`/wms/integration-keys/${k.id}`, 'DELETE') }
}
await cleanup()
try {
  const [whA, whB] = (await restWrite('Warehouse', 'POST', null, ['QAFORK_A', 'QAFORK_B'].map(code => ({ id: randomUUID(), code, name: `QA fork ${code}`, warehouse_type: 'CENTRAL', inventory_mode: 'QTY', is_active: true, updated_at: now() })))).map(w => w.id)
  const types = await restAll('LookupValue', 'select=value,meta&type=eq.warehouse_type&order=value'), category = types.find(t => t.meta?.requires_ncc !== true)?.value, supplied = types.find(t => t.meta?.requires_ncc === true)?.value
  const mats = await restWrite('Material', 'POST', null, MATS.map((material_code, i) => ({ id: randomUUID(), material_code, short_name: `QA xe nâng ${i + 1}`, material_description: `QA xe nâng ${i + 1}`, category: i === 5 && supplied ? supplied : category, base_unit: 'EA', entry_unit: 'CAR', units_per_carton: 48, cartons_per_pallet: i === 1 ? null : 110, shelf_life_days: 180, is_active: true, updated_at: now() })))
  const L = {}
  for (const [k, wh, max] of [['A1', whA, 50], ['A2', whA, 50], ['A3', whA, 50], ['FULL', whA, 1], ['B1', whB, 50]]) L[k] = { id: randomUUID(), code: `QAFORK-${k}`, wh, max }
  await restWrite('Location', 'POST', null, Object.values(L).map(l => ({ id: l.id, location_code: l.code, row: 'QAFORK', shelf: l.code.slice(7), warehouse_id: l.wh, max_pallets: l.max, is_active: true, sub_code: l.code, categories: [...new Set([category, supplied ?? category])], updated_at: now() })))

  // ── Cổng nhận ──
  const mk = async s => (await api('/wms/integration-keys', 'POST', { name: 'QAFORK ' + s, scopes: [s] })).j?.data?.key
  const [key, wrong] = [await mk('automation:write'), await mk('weigh:write')]
  const ext = async (path, method = 'GET', body, k = key) => { const r = await fetch(`${BASE}/api${path}`, { method, headers: { 'Content-Type': 'application/json', ...(k ? { 'X-API-Key': k } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); const j = await r.json().catch(() => null); return { s: r.status, d: j?.data, code: j?.error?.code } }
  const send = (rows, x = {}, k = key) => ext('/integration/v1/automation/fork', 'POST', { station_code: ST, warehouse_id: whA, rows, ...x }, k)
  const T0 = Date.now() - 20 * 60_000
  let n = 0
  const tem = (m, no) => `291226_${MATS[m - 1]}_74_R_${no}_B`
  const move = (texts, loc, x = {}) => { const id = `x${++n}`, start = T0 + n * 5_000; return { type: 'move', id, start, end: start + 3_000, codes: [texts].flat().filter(Boolean).map(text => ({ text, reads: 5 })), from: null, loc: loc && L[loc] ? L[loc].code : loc, sure: true, ...x } }
  check('Không khoá, khoá sai quyền → bị chặn', (await send([], {}, '')).s === 401 && (await send([], {}, wrong)).s === 403 && (await ext(`/integration/v1/automation/locations?warehouse_id=${whA}`, 'GET', null, wrong)).s === 403)
  const bad = await Promise.all([send([], { station_code: ' ' }), send([], { warehouse_id: 'khong-co' }), send([{ ...move(tem(1, 1), 'A1'), end: 1 }]), send(Array.from({ length: 201 }, () => move([], null)))])
  check('Thiếu mã trạm, kho lạ, giờ sai, quá 200 dòng → 400', bad.every(r => r.s === 400), bad.map(r => r.s).join(' '))
  const places = await ext(`/integration/v1/automation/locations?warehouse_id=${whA}`, 'GET')
  check('Danh mục vị trí gửi cho máy: đủ và chỉ của kho đó', places.d?.codes?.sort().join() === Object.values(L).filter(l => l.wh === whA).map(l => l.code).sort().join(), JSON.stringify(places.d))

  // ── Kho dùng model camera nào · một máy nhiều kho ──
  const setCam = async (id, camera_model) => { const r = await api(`/masterdata/warehouses/${id}`, 'PUT', { camera_model }); return { s: r.s, v: (await restAll('Warehouse', `select=camera_model&id=eq.${id}`))[0].camera_model } }
  const cam = [await setCam(whA, 'sentech'), await setCam(whA, 'camera-la'), await setCam(whB, 'sentech'), await setCam(whB, null)]
  check('Khai model camera cho kho: lưu được, model lạ → 400 và giữ nguyên, bỏ khai được', cam.map(c => `${c.s}${c.v}`).join() === '200sentech,400sentech,200sentech,200null', JSON.stringify(cam))
  const two = [await send([move(tem(4, 98), null)]), await send([move(tem(4, 99), 'B1')], { warehouse_id: whB })], at = await restAll('automation_fork_moves', `select=warehouse_id,pallet_code&station_code=eq.${ST}&order=pallet_code`)
  check('Một máy làm hai kho: lượt nào nằm đúng kho đó', two.every(r => r.s === 200) && at.map(r => r.warehouse_id).join() === [whA, whB].join(), JSON.stringify([two, at]))
  await restWrite('automation_fork_moves', 'DELETE', `station_code=eq.${ST}`)

  const read = async (q = {}, path = '') => (await api(`/wms/automation/fork${path}?${new URLSearchParams({ warehouse_ids: whA, limit: 500, ...q })}`)).j?.data
  const rowOf = async key => (await read()).rows.find(r => r.source_key === key)
  /** Gửi một lượt rồi trả dòng của nó như màn hình thấy. */
  const put = async (...a) => { const r = move(...a); await send([r]); return rowOf(r.id) }
  const apply = async (row, body = {}) => { const r = await api(`/wms/automation/fork/${row.id}/apply`, 'POST', body); return { s: r.s, d: r.j?.data, code: r.j?.error?.code, msg: r.j?.error?.message } }
  const stock = code => restAll('InventoryEntry', `select=id,location_id,warehouse_id,import_order_id,cartons_imported,cartons_remaining,status&pallet_code=eq.${code}&order=id`)
  const orders = m => restAll('ProductionImport', `select=id,import_code,status,notes&warehouse_id=eq.${whA}&material_id=eq.${mats[m - 1].id}&order=id`)
  const openOrder = async m => (await api('/wms/inbound-orders', 'POST', { qty_semantics: 'base', warehouse_id: whA, material_id: mats[m - 1].id, location_id: L.A1.id, warehouse_type: category, source_type: 'FACTORY' })).j?.data?.order

  // ── Pallet mới ⇒ nhập, tự mở phiếu ──
  const P = tem(1, 1), a = await put(P, 'A1'), again = await send([{ ...move(P, 'A1'), id: a.source_key }])
  check('Gửi lại cùng số lượt: không thêm dòng', again.d?.saved === 0 && again.d.received === 1, JSON.stringify(again))
  const a1 = await apply(a), sa = await stock(P), oa = await orders(1)
  check('Pallet mới: kết luận Chưa nhập, ghi xong có tồn đúng ô, đủ 110 thùng × 48', a.verdict === 'NEW' && a1.d?.action === 'RECEIVE' && sa.length === 1 && sa[0].location_id === L.A1.id && +sa[0].cartons_remaining === 5280, `${a.verdict} ${JSON.stringify(a1)} ${JSON.stringify(sa)}`)
  check('Không có phiếu ⇒ tự mở đúng một phiếu, ghi rõ do camera', oa.length === 1 && oa[0].status === 'OPEN' && /camera/i.test(oa[0].notes ?? '') && sa[0].import_order_id === oa[0].id, JSON.stringify(oa))
  const a2 = await apply(await put(tem(1, 2), 'A2'))
  check('Pallet sau cùng mã, khác ô: vào cùng phiếu đó', a2.d?.action === 'RECEIVE' && (await orders(1)).length === 1 && (await stock(tem(1, 2)))[0]?.import_order_id === oa[0].id, JSON.stringify(a2))
  check('Ghi lần hai cùng lượt → bị chặn, tồn không đổi', (await apply(await rowOf(a.source_key))).s === 409 && (await stock(P)).length === 1)

  // ── Đã có tồn ⇒ khớp / chuyển ──
  const same = await put(P, 'A1', { type: 'seen' }), mv = await put(P, 'A3')
  check('Thấy lại đúng ô: Khớp; thấy ở ô khác: Khác vị trí, có ô app đang ghi', same.verdict === 'SAME' && mv.verdict === 'MOVE' && mv.book_code === L.A1.code, `${same.verdict} ${mv.verdict} ${mv.book_code}`)
  check('Đã có lần thấy sau thì lượt cũ không còn chờ xử lý', (await rowOf(same.source_key)).verdict === 'OLD' && (await apply(await rowOf(same.source_key))).code === 'OLD')
  const m1 = await apply(mv), sm = await stock(P), log = await restAll('StocktakeLog', `select=location_changed_to&pallet_code=eq.${P}&location_changed_to=eq.${L.A3.id}`)
  check('Chuyển: vẫn một dòng tồn, đúng ô mới, có dòng nhật ký, số lượng giữ nguyên', m1.d?.action === 'MOVE' && sm.length === 1 && sm[0].location_id === L.A3.id && +sm[0].cartons_remaining === 5280 && log.length === 1, `${JSON.stringify(m1)} ${JSON.stringify(sm)} ${log.length}`)
  const done = await rowOf(mv.source_key)
  check('Lượt đã ghi nhớ ô cũ, người ghi, không phải tự ghi', done.verdict === 'DONE' && done.book_code === L.A1.code && !!done.acted_name && done.auto === false, JSON.stringify(done))

  // ── Phiếu người mở ──
  const o1 = await openOrder(3), b1 = await apply(await put(tem(3, 1), 'A1'))
  check('Đúng một phiếu người mở cho mã này ⇒ nhập vào phiếu đó', b1.d?.action === 'RECEIVE' && (await stock(tem(3, 1)))[0]?.import_order_id === o1?.id && (await orders(3)).length === 1, JSON.stringify(b1))
  const o2 = await openOrder(3), b2 = await apply(await put(tem(3, 2), 'A1')), into = (await stock(tem(3, 2)))[0]?.import_order_id
  check('Có hai phiếu người mở ⇒ không đoán, vào phiếu của camera', b2.d?.action === 'RECEIVE' && !!into && into !== o1.id && into !== o2?.id && (await orders(3)).length === 3, JSON.stringify(b2))

  // ── Thiếu quy cách, thiếu tem, thiếu vị trí ──
  const q = await put(tem(2, 1), 'A1'), q1 = await apply(q), qr = await rowOf(q.source_key), q2 = await apply(q, { auto: true }), q3 = await apply(q, { qty_base: 960 })
  check('Mã chưa khai quy cách: không đoán số, dòng ở lại kèm lý do; máy không thử lại; người gõ số thì ghi', q1.code === 'QTY_REQUIRED' && qr.verdict === 'NEW' && qr.error_code === 'QTY_REQUIRED' && !!qr.error && q2.code === 'NEEDS_PERSON' && q3.d?.action === 'RECEIVE' && +(await stock(tem(2, 1)))[0]?.cartons_remaining === 960, `${q1.code} ${qr.error_code} ${q2.code} ${JSON.stringify(q3)}`)
  if (supplied) {
    const s = await put(tem(6, 1), 'A1'), r = await apply(s)
    check('Loại hàng bắt buộc nhà cung cấp: camera không tự nhập, không đẻ phiếu trống', r.code === 'NCC_REQUIRED' && (await orders(6)).length === 0 && !(await stock(tem(6, 1))).length, `${supplied} ${r.code}`)
  }
  check('Chưa có quy cách thì chưa mở phiếu cho tới khi người gõ số', (await orders(2)).length === 1)
  const pk = await put([tem(1, 11), tem(1, 12)], 'A1', { sure: false }), pk0 = await apply(pk), pk1 = await apply(pk, { pallet_code: tem(1, 13) }), pk2 = await apply(pk, { pallet_code: tem(1, 12) })
  check('Hai tem khác nhau: chờ chọn; tem camera không thấy → chặn; chọn đúng tem thì chỉ tem đó vào kho', pk.verdict === 'PICK' && pk0.code === 'PICK' && pk1.code === 'PALLET_MISMATCH' && pk2.d?.action === 'RECEIVE' && (await stock(tem(1, 12))).length === 1 && !(await stock(tem(1, 11))).length, `${pk.verdict} ${pk0.code} ${pk1.code} ${JSON.stringify(pk2)}`)
  const nt = await put([], 'A1', { sure: false }), nt1 = await apply(nt, { pallet_code: 'khong phai tem' }), nt2 = await apply(nt, { pallet_code: tem(1, 14) })
  check('Không đọc được tem: quét tem sai mẫu → 400, quét đúng thì nhập', nt.verdict === 'NOTEM' && nt1.s === 400 && nt2.d?.action === 'RECEIVE', `${nt.verdict} ${nt1.s} ${JSON.stringify(nt2)}`)
  const nl = await put(tem(1, 15), null, { sure: false, choices: [L.A1.code, L.A2.code] }), nl0 = await apply(nl), nl1 = await apply(nl, { location_id: L.B1.id }), nl2 = await apply(nl, { location_id: L.A2.id })
  check('Chưa rõ vị trí: chờ chọn; ô của kho khác → chặn; chọn ô thì nhập đúng ô', nl.verdict === 'NOLOC' && nl.choices?.length === 2 && nl0.code === 'NOLOC' && nl1.code === 'WRONG_WAREHOUSE' && nl2.d?.action === 'RECEIVE' && (await stock(tem(1, 15)))[0]?.location_id === L.A2.id, `${nl.verdict} ${nl0.code} ${nl1.code} ${JSON.stringify(nl2)}`)

  // ── Không được tự nhập ──
  const ob = (await api('/wms/inbound-orders', 'POST', { qty_semantics: 'base', warehouse_id: whB, material_id: mats[0].id, location_id: L.B1.id, warehouse_type: category, source_type: 'FACTORY' })).j?.data?.order
  await api(`/wms/inbound-orders/${ob?.id}/scan`, 'POST', { qty_semantics: 'base', qr_code: tem(1, 21), location_id: L.B1.id, stack_layer: 1 })
  await restWrite('InventoryEntry', 'PATCH', `pallet_code=eq.${tem(1, 2)}`, { cartons_remaining: 0, status: 'FULLY_OUTBOUND' })
  const dead = [await put(tem(1, 21), 'A1'), await put(tem(1, 2), 'A1'), await put(tem(1, 22), 'QAFORK-LA'), await put('MA-GI-DO', 'A1'), await put('291226_QAFORKX_74_R_1_B', 'A1')], tries = []
  for (const r of dead) tries.push(await apply(r))
  check('Tồn kho khác, đã xuất hết, nhãn lạ, tem sai mẫu, mã hàng lạ: không cái nào được ghi', dead.map(r => r.verdict).join() === 'OTHER_WH,GONE,BADLOC,BADTEM,NOMAT' && tries.every(t => t.s === 422) && (await stock(tem(1, 21))).every(e => e.warehouse_id === whB) && !(await stock(tem(1, 22))).length, `${dead.map(r => r.verdict)} · ${tries.map(t => t.s + ' ' + t.code)}`)
  const out = await put(tem(1, 2), null, { sure: false })
  check('Pallet đã xuất hết, đem ra chỗ không có nhãn vị trí (lên xe): không bắt ai xử lý', out.verdict === 'OUT' && (await apply(out)).s === 422, out.verdict)
  const f1 = await apply(await put(tem(1, 23), 'FULL')), f2r = await put(tem(1, 24), 'FULL'), f2 = await apply(f2r), fr = await rowOf(f2r.source_key)
  check('Ô đã đầy: luật của cửa nhập vẫn chặn, dòng ở lại kèm lý do, không có tồn', f1.d?.action === 'RECEIVE' && f2.s >= 400 && f2.s < 500 && fr.verdict === 'NEW' && !!fr.error && !(await stock(tem(1, 24))).length, `${JSON.stringify(f1)} ${JSON.stringify(f2)}`)
  const f3 = await apply(f2r, { location_id: L.A1.id })
  check('Sửa lại ô rồi ghi được, lý do cũ được xoá', f3.d?.action === 'RECEIVE' && !(await rowOf(f2r.source_key)).error, JSON.stringify(f3))

  // ── Máy tự ghi ──
  const auto = async (r, x = {}) => apply(r, { auto: true, ...x }), old = move(tem(1, 31), 'A1', { start: Date.now() - 50 * 60_000, end: Date.now() - 45 * 60_000 })
  await send([old])
  const [u1, u2, u3, u4] = [await auto(await put(tem(1, 32), 'A1', { sure: false })), await auto(await rowOf(old.id)), await auto(await put(tem(1, 33), 'A1', { type: 'seen' })), await put(tem(1, 34), 'A1')], u5 = await auto(u4)
  check('Tự ghi chỉ nhận lượt đặt pallet, chắc, còn mới; còn lại chờ người', [u1, u2, u3].every(r => r.code === 'NEEDS_PERSON') && u5.d?.action === 'RECEIVE' && (await rowOf(u4.source_key)).auto === true, [u1, u2, u3, u5].map(r => r.code ?? r.d?.action).join(' '))

  // ── Nhiều xe cùng lúc ──
  const rows8 = Array.from({ length: 8 }, (_, i) => move(tem(4, 40 + i), i % 2 ? 'A1' : 'A2'))
  await send(rows8)
  const list = (await read()).rows, eight = await Promise.all(rows8.map(r => apply(list.find(x => x.source_key === r.id)))), o4 = await orders(4), s4 = await restAll('InventoryEntry', `select=pallet_code,import_order_id&material_id=eq.${mats[3].id}`)
  check('8 xe cùng nhập một mã chưa có phiếu: một phiếu, đủ 8 pallet', eight.every(r => r.d?.action === 'RECEIVE') && o4.length === 1 && s4.length === 8 && s4.every(e => e.import_order_id === o4[0].id), `${eight.map(r => r.code ?? r.d?.action)} · ${o4.length} phiếu · ${s4.length} pallet`)
  const one = await put(tem(5, 1), 'A1'), five = await Promise.all(Array.from({ length: 5 }, () => apply(one)))
  check('Năm lần bấm cùng một lượt: chỉ một lần được ghi', five.filter(r => r.d?.action === 'RECEIVE').length === 1 && five.filter(r => r.s === 409).length === 4 && (await stock(tem(5, 1))).length === 1, five.map(r => r.s).join(' '))

  // ── Bỏ qua, lọc, tổng ──
  const sk = await put(tem(1, 50), 'A1'), skip = (r, on) => api(`/wms/automation/fork/${r.id}/skip`, 'POST', { on })
  const s1 = await skip(sk, true), s2 = (await rowOf(sk.source_key)).verdict, s3 = await apply(sk), s4b = await skip(sk, false), s5 = (await rowOf(sk.source_key)).verdict, s6 = await skip(done, true)
  check('Bỏ qua thì không ghi được, lấy lại được; lượt đã ghi thì không bỏ qua được', s1.s === 200 && s2 === 'SKIP' && s3.s === 409 && s4b.s === 200 && s5 === 'NEW' && s6.s === 409, `${s1.s} ${s2} ${s3.s} ${s4b.s} ${s5} ${s6.s}`)
  await send([{ type: 'gap', id: 'gap-1', start: T0 - 60_000, end: T0, why: 'Camera tắt' }])
  const all = await read(), byV = {}; for (const r of all.rows) byV[r.verdict] = (byV[r.verdict] ?? 0) + 1
  const only = await read({ verdicts: 'NEW,GAP' }), found = await read({ search: tem(1, 50) }), xp = await read({ page: 2, limit: 10 }, '/export')
  check('Đếm theo kết luận khớp số dòng; lọc, tìm, phân trang đúng', JSON.stringify(Object.entries(byV).sort()) === JSON.stringify(Object.entries(all.counts).sort()) && all.total === all.rows.length && only.total === (byV.NEW ?? 0) + 1 && found.total === 1 && xp.rows.map(r => r.id).join() === all.rows.slice(10, 20).map(r => r.id).join(), `${JSON.stringify(byV)} ${JSON.stringify(all.counts)} ${only.total} ${found.total}`)
  check('Đã nhập, đã chuyển khớp số lượt đã ghi', all.received === all.rows.filter(r => r.action === 'RECEIVE').length && all.moved === 1, `${all.received} ${all.moved}`)
  check('Ngày sai, id sai → 400; id không có → 404', (await api('/wms/automation/fork?from=30-12')).s === 400 && (await api('/wms/automation/fork/abc/apply', 'POST', {})).s === 400 && (await apply({ id: randomUUID() })).s === 404)

  // ── Quyền và phạm vi kho (phiên giả lập đúng chức danh thật) ──
  const titles = await restAll('JobTitle', 'select=id,name,module_permissions&order=name'), has = (t, a, m = 'automation') => (t.module_permissions?.[m] ?? []).includes(a)
  const sim = async (t, wh) => (await api('/auth/role-sim', 'POST', { job_title_id: t.id, warehouse_scope: 'ASSIGNED', warehouse_ids: [wh], categories: [], ncc_id: null })).j?.data?.token
  const as = async (tk, path, body) => { const r = await fetch(`${BASE}/api${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); const j = await r.json().catch(() => null); return { s: r.status, d: j?.data, code: j?.error?.code } }
  const driver = titles.find(t => has(t, 'apply') && has(t, 'move_location', 'inventory') && has(t, 'scan', 'inbound') && has(t, 'create', 'inbound') && !has(t, 'export')), looker = titles.find(t => has(t, 'view') && !has(t, 'apply')), noScan = titles.find(t => has(t, 'apply') && !has(t, 'scan', 'inbound'))
  check('Có chức danh được cấp quyền ghi (migration)', !!driver, titles.filter(t => has(t, 'apply')).map(t => t.name).join(', '))
  if (driver) {
    const [tA, tB] = [await sim(driver, whA), await sim(driver, whB)], r1 = await put(tem(1, 61), 'A1'), r2 = await put(P, 'A2', { start: Date.now() - 5000, end: Date.now() }), path = r => `/wms/automation/fork/${r.id}/apply`
    const [seeA, seeB, out, exp] = [await as(tA, '/wms/automation/fork'), await as(tB, `/wms/automation/fork?warehouse_ids=${whA}`), await as(tB, path(r1), {}), await as(tA, '/wms/automation/fork/export')]
    check(`${driver.name}: thấy kho được giao, kho khác thì rỗng và không ghi được; xuất → 403`, seeA.d?.total > 0 && seeB.d?.total === 0 && out.s === 404 && exp.s === 403 && (await as(tB, `/wms/automation/fork/${r1.id}/skip`, { on: true })).s === 409, `${seeA.d?.total} ${seeB.d?.total} ${out.s} ${exp.s}`)
    const [w1, w2] = [await as(tA, path(r1), { auto: true }), await as(tA, path(r2), { auto: true })]
    check(`${driver.name}: tự nhập và tự chuyển được`, w1.d?.action === 'RECEIVE' && w2.d?.action === 'MOVE' && (await stock(P))[0].location_id === L.A2.id, `${JSON.stringify(w1)} ${JSON.stringify(w2)}`)
    if (looker) check(`${looker.name}: chỉ xem, bấm ghi → 403`, (await as(await sim(looker, whA), path(r1), {})).s === 403)
    if (noScan) { const r3 = await put(tem(1, 62), 'A1'), z = await as(await sim(noScan, whA), path(r3), {}); check(`${noScan.name}: không có quyền quét nhập thì camera cũng không nhập hộ`, z.s === 403 && !(await stock(tem(1, 62))).length, `${z.s} ${z.code}`) }
  }
} finally { await cleanup() }
const left = (await restAll('automation_fork_moves', 'select=id&station_code=like.QAFORK*')).length + (await restAll('Warehouse', 'select=id&code=like.QAFORK*')).length + (await restAll('Material', 'select=id&material_code=like.QAFORK*')).length + (await restAll('InventoryEntry', 'select=id&pallet_code=like.*QAFORK*')).length
check('Dọn sạch dữ liệu thử', left === 0, String(left))
finish('98-automation-fork')
