// MES — BƯỚC ĐANG SÁNG TRÊN DẢI BƯỚC CỦA MẺ BẤM ĐƯỢC (28/12/2026; user: "phần hướng dẫn trạng thái này tương tác vào đó thì hành động được luôn, áp
// dụng cho cái nào đang sáng thôi"). Trình duyệt thật, CHỨC DANH THẬT, đi hết luồng của một mẻ: mở phiếu → cấp NVL → in tem (thiếu bồn thì ra "Gắn bồn")
// → check trước khi đổ → nạp bồn → QA bồn → chuyển chặng → rót từ hai bồn (chọn bồn). Ở MỖI bước: đúng một bước bấm được, là bước đang sáng của người
// có quyền; người khác thấy "Chờ …" và không bấm được. Mẻ thứ hai (kho có định mức): Trưởng ca bấm bước là duyệt luôn. Tự dựng kho riêng, dọn 0 sót.
// Chạy: node scripts/localdb/qa.mjs ui-mes-steps.mjs (cần backend + frontend tại máy). SHOTS=<thư mục> để lưu ảnh.
import { createRequire } from 'module'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { readFileSync } from 'fs'
import { login, api, check, finish, restAll, restWrite, BASE } from './lib.mjs'
import { hideDevtools } from './ui-hide-devtools.mjs'

if (process.env.QA_LOCALDB !== '1') { console.log('⏭  chỉ chạy tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
const { chromium } = createRequire(join(process.env.PLAYWRIGHT_DIR || 'E:/All App/CLAUDECODE/bravo-misa-sync', 'x.js'))('playwright')
const XLSX = createRequire(new URL('../../frontend/package.json', import.meta.url))('xlsx')
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const SHOTS = process.env.SHOTS, ts = () => new Date().toISOString(), today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const WP = 'QAUIS_P', WC = 'QAUIS_C', MB = 'QAUIS_BTP', M1 = 'QAUIS_M1', C1 = '90000301', ROUTE = 'Trộn, đệm (thử dải bước)', FORM = 'QAUISF'

async function cleanup() {
  const ids = async t => (await restAll(t, `select=id&warehouse_id=in.(${WP},${WC})`)).map(r => r.id)
  for (const e of await restAll('Employee', 'select=id&email=like.qauis*')) { await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  await restWrite('auth_login_events', 'DELETE', 'email=like.qauis*').catch(() => {})
  const b = await ids('production_batch'), t = await ids('production_tank')
  if (t.length) { await restWrite('tank_movement', 'DELETE', `tank_id=in.(${t.join(',')})`); await restWrite('tank_lot', 'DELETE', `tank_id=in.(${t.join(',')})`) }
  if (b.length) {
    await restWrite('admin_audit_events', 'DELETE', `target_id=in.(${b.join(',')})`)
    for (const x of ['batch_consumption', 'batch_pour_scan', 'batch_process_log', 'batch_requirement', 'production_batch_stage_tank', 'production_batch_tank']) await restWrite(x, 'DELETE', `batch_id=in.(${b.join(',')})`)
    await restWrite('production_batch', 'DELETE', `id=in.(${b.join(',')})`)
  }
  await restWrite('production_material_route', 'DELETE', `material_id=eq.${MB}`); await restWrite('production_route', 'DELETE', `name=eq.${encodeURIComponent(ROUTE)}`)
  await restWrite('production_recipe', 'DELETE', `material_id=eq.${MB}`)
  if (t.length) await restWrite('production_tank', 'DELETE', `id=in.(${t.join(',')})`)
  await restWrite('InventoryEntry', 'DELETE', `warehouse_id=in.(${WP},${WC})`)
  await restWrite('Material', 'DELETE', `id=in.(${MB},${M1})`)
  await restWrite('production_process_form', 'DELETE', `code=eq.${FORM}`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WC}`); await restWrite('Warehouse', 'DELETE', `id=eq.${WP}`)
}

await login(); await cleanup()
const browser = await chromium.launch()
const errs = []
try {
  await restWrite('Warehouse', 'POST', null, { id: WP, code: 'QAUISP', name: 'Nhà máy thử dải bước', warehouse_type: 'CENTRAL', inventory_mode: 'QR', nmsx_code: 'Y', updated_at: ts() })
  await restWrite('Warehouse', 'POST', null, { id: WC, code: 'QAUISC', name: 'Kho chế biến thử dải bước', warehouse_type: 'CENTRAL', inventory_mode: 'QR', parent_warehouse_id: WP, mes_norm_mode: 'QA_QTY', mes_flow_gate: true, updated_at: ts() })
  const M = (id, code, name, unit, btp) => ({ id, material_code: code, material_description: name, short_name: name, base_unit: unit, is_semi_finished: btp, updated_at: ts() })
  await restWrite('Material', 'POST', null, [M(MB, '80000301', 'Dịch sữa chua uống', 'L', true), M(M1, C1, 'Đường tinh luyện', 'KG', false)])
  await restWrite('InventoryEntry', 'POST', null, { id: 'QAUIS_T1', pallet_code: 'QAUIS_T1', material_id: M1, cartons_imported: 500, cartons_remaining: 500, status: 'IN_STOCK', warehouse_id: WC, production_date: '2026-11-01T00:00:00', expiry_date: '2027-10-01', import_date: today, created_at: ts(), updated_at: ts() })
  if (!(await restAll('production_process_form', 'select=code&is_active=eq.true&optional=eq.false')).length)
    await api(`/wms/production/process-forms/${FORM}`, 'PUT', { title: 'Phiếu theo dõi phối trộn', short: 'Phối trộn', is_active: true, optional: false, sort_order: 9001, blocks: [{ type: 'fields', title: 'Chỉ tiêu', fields: [{ key: 'brix', label: 'Brix', kind: 'num' }] }] })
  const tank = async (code, type) => (await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code, capacity: 1000, unit: 'L', tank_type: type })).j?.data
  const [T1, D1, D2] = [await tank('T01', 'TRON'), await tank('D01', 'DEM'), await tank('D02', 'DEM')]
  const N = (id, name, type, x = {}) => ({ id, kind: 'tank', name, type, x: 0, y: 0, ...x })
  const route = await api('/wms/production/routes', 'POST', { name: ROUTE, graph: { nodes: [N('tron', 'Trộn', 'TRON', { qa: true }), N('dem', 'Đệm', 'DEM'), { id: 'rot', kind: 'fill', name: 'Rót', x: 0, y: 0 }], edges: [{ from: 'tron', to: 'dem' }, { from: 'dem', to: 'rot' }] } })
  const rec = await api('/wms/production/recipes', 'POST', { material_id: MB, name: 'Vị cam', base_qty: 800, lines: [{ material_id: M1, qty: 120 }] })
  const asg = await api(`/wms/production/btp-routes/${MB}`, 'PUT', { routes: [{ route_id: route.j?.data?.id, is_default: true }] })
  const mk = await api('/wms/production/batches', 'POST', { warehouse_id: WC, material_id: MB, prod_date: today, shift: 'Ca 1', cycle: '5', tank_ids: [T1?.id], planned_qty: 800, items: [{ material_id: M1, qty: 120 }] })
  const b = mk.j?.data
  check('[0] Dựng kho theo luồng chặt, ba bồn, quy trình Trộn → Đệm → Rót, một mẻ QA nhập số', !!D2?.id && route.s === 201 && rec.s === 201 && asg.s === 200 && mk.s === 201, `${route.s}/${rec.s}/${asg.s}/${mk.s} ${mk.j?.error?.message ?? rec.j?.error?.message ?? ''}`)

  const pw = 'Qa' + randomUUID().slice(0, 10) + '!'   // dùng một lần, không in
  const person = async (n, title, name, w) => {
    const [jt] = await restAll('JobTitle', `select=id&name=eq.${encodeURIComponent(title)}`); if (!jt) throw new Error(`DB tại máy thiếu chức danh ${title}`)
    const id = randomUUID(), email = `qauis${n}@test.local`
    await restWrite('Employee', 'POST', '', { id, employee_code: `QAUIS${n}`, name, email, password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jt.id, warehouse_id: WC, warehouse_scope: 'ASSIGNED', updated_at: ts() })
    await restWrite('UserWarehouseAccess', 'POST', '', { id: randomUUID(), employee_id: id, warehouse_id: WC })
    const token = (await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: pw }) })).json()).data.token
    const user = (await (await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).json()).data.user
    const c = await browser.newContext({ viewport: { width: w, height: w < 600 ? 780 : 760 }, hasTouch: w < 600, serviceWorkers: 'block' })
    await c.addInitScript(a => { if (!localStorage.getItem('wms-auth')) localStorage.setItem('wms-auth', a) }, JSON.stringify({ state: { user, isAuthenticated: true, token, realtimeToken: null }, version: 0 }))
    await hideDevtools(c); const p = await c.newPage(); p.setDefaultTimeout(9000); p.on('pageerror', e => errs.push(`${title}: ${String(e).slice(0, 140)}`))
    const strip = p.locator('ol[aria-label="Các bước của mẻ"]')
    return { p, open: async (x = b) => { await p.goto(`${BASE}/wms/production/${x.id}`, { waitUntil: 'networkidle' }); await strip.waitFor(); await p.waitForTimeout(250) },
      shot: async f => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${f}.png` }) },
      /** các bước BẤM ĐƯỢC trên dải: "khóa:trạng thái" */
      live: () => strip.locator('li:has(button)').evaluateAll(l => l.map(e => `${e.dataset.step}:${e.dataset.state}`).join()),
      now: () => strip.locator('li[data-state=now]').evaluateAll(l => l.map(e => `${e.dataset.step}:${e.dataset.mine}`).join()),
      press: async step => { await strip.locator(`li[data-step="${step}"] button`).click(); await p.waitForTimeout(900) },
      dlg: async () => ((await p.locator('[role=dialog][data-state=open]').first().innerText().catch(() => '')) || '').replace(/\s+/g, ' ').slice(0, 160),
      /** mã mẻ ở đầu trang cao mấy dòng (bị nút chèn ép thì xuống dòng từng chữ) */
      codeLines: () => p.locator('[data-stage]').first().evaluate(e => Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight))),
      size: step => strip.locator(`li[data-step="${step}"] button`).evaluate(e => { const r = e.getBoundingClientRect(), a = getComputedStyle(e, '::after'); return { h: Math.round(r.height - (parseFloat(a.top) || 0) - (parseFloat(a.bottom) || 0)), right: Math.round(r.right), w: innerWidth } }) }
  }
  const [qa, mix, pour, lead] = await Promise.all([person(1, 'QA chế biến', 'Lê Thu Hà', 1280), person(2, 'Công nhân trộn', 'Phạm Văn Đức', 360), person(3, 'Công nhân đổ bồn', 'Hoàng Minh', 390), person(4, 'Trưởng ca', 'Bùi Quốc Việt', 1280)])
  const all = async () => { await Promise.all([qa.open(), mix.open(), pour.open()]) }

  // ── [1] MỞ PHIẾU ──
  await all(); await qa.shot('1a-qa-mo-phieu'); const s1 = [await qa.live(), await mix.live(), await pour.live()]
  await qa.press('log'); const d1 = await qa.dlg(), [lg] = await restAll('batch_process_log', `select=form&batch_id=eq.${b.id}`)
  check('[1] Bước "Mở phiếu" đang sáng: QA bấm là ghi giờ bắt đầu và mở phiếu; công nhân thấy "Chờ", không bấm được; bước khác không bấm được', s1.join('|') === 'log:now||' && !!lg && d1.length > 0, `${s1.join('|')} · phiếu=${lg?.form} · ${d1.slice(0, 60)}`)

  // ── [2] CẤP NGUYÊN LIỆU (điện thoại 360) ──
  await all(); const s2 = [await qa.live(), await mix.live(), await pour.live()], sz = await mix.size('rm'); await mix.shot('2a-tron-cap'); await mix.press('rm'); const d2 = await mix.dlg(); await mix.shot('2b-tron-form-cap')
  check('[2] Bước "Cấp nguyên liệu": công nhân trộn bấm là mở form quét cấp; vùng chạm ≥ 44 px, không tràn màn 360', s2.join('|') === '|rm:now|' && /cấp/i.test(d2) && sz.h >= 44 && sz.right <= sz.w, `${s2.join('|')} · ${d2.slice(0, 60)} · ${JSON.stringify(sz)}`)
  const c = await api(`/wms/production/batches/${b.id}/consume-scan`, 'POST', { entry_id: 'QAUIS_T1', qty: 120, qty_semantics: 'base' })

  // ── [3] IN TEM: thiếu bồn chặng sau ⇒ Gắn bồn ──
  await all(); const s3 = [await qa.live(), await mix.live(), await pour.live()]; await qa.press('label'); const d3 = await qa.dlg(); await qa.shot('3a-thieu-bon')
  const st = await api(`/wms/production/batches/${b.id}/stage-tanks`, 'POST', { stages: [{ node_id: 'dem', tank_ids: [D1.id, D2.id] }] })
  await qa.open(); await qa.press('label'); const d3b = await qa.dlg()
  check('[3] Bước "In tem pallet": chưa chọn bồn Đệm ⇒ bấm ra form Gắn bồn; chọn đủ bồn rồi ⇒ bấm ra form in tem', c.s === 200 && s3.join('|') === 'label:now||' && /bồn/i.test(d3) && !/số tem|tem pallet/i.test(d3) && st.s === 200 && /tem/i.test(d3b), `${c.s} ${s3.join('|')} · "${d3.slice(0, 50)}" · ${st.s} · "${d3b.slice(0, 50)}"`)
  const lb = await api(`/wms/production/batches/${b.id}/labels`, 'POST', { count: 1 })

  // ── [4] CHECK TRƯỚC KHI ĐỔ · [5] NẠP BỒN ──
  await all(); const s4 = [await qa.live(), await mix.live(), await pour.live()]; const cl4 = await pour.codeLines(); await pour.shot('4a-do-bon-check'); await pour.press('pour'); const d4 = await pour.dlg()
  const ps = await api('/wms/production/pour-scan', 'POST', { batch_id: b.id, tank_id: T1.id, code: lb.j?.data?.labels?.[0]?.qr })
  await all(); const s5 = [await qa.live(), await mix.live(), await pour.live()]; await pour.press('fill'); const d5 = await pour.dlg()
  check('[4] "Check trước khi đổ" rồi "Nạp BTP vào bồn": chỉ công nhân đổ bồn bấm được, mở đúng form của từng bước; nút chữ dài trên điện thoại không ép mã mẻ xuống dòng', cl4 === 1 && s4.join('|') === '||pour:now' && /quét|tem/i.test(d4) && ps.s < 300 && s5.join('|') === '||fill:now' && /nạp/i.test(d5), `mã mẻ ${cl4} dòng · ${s4.join('|')} "${d4.slice(0, 40)}" ${ps.s} ${s5.join('|')} "${d5.slice(0, 40)}"`)
  const fl = await api(`/wms/production/tanks/${T1.id}/fill`, 'POST', { batch_id: b.id, qty: 800 })

  // ── [6] QA BỒN ──
  await all(); const s6 = [await qa.live(), await mix.live(), await pour.live()]; await qa.press('tankqa'); const d6 = await qa.dlg(); await qa.shot('6a-qa-bon')
  const rel = await api(`/wms/production/tanks/${T1.id}/qa`, 'POST', { qa_status: 'RELEASED' })
  check('[5] "QA bồn": QA bấm là mở form chấm bồn T01', fl.s < 300 && s6.join('|') === 'tankqa:now||' && /QA/.test(d6) && /T01/.test(d6) && rel.s === 200, `${fl.s} ${s6.join('|')} "${d6.slice(0, 60)}" ${rel.s}`)

  // ── [7] ĐÓNG PHIẾU và CHUYỂN CHẶNG cùng sáng: mỗi người bấm được phần của mình ──
  await all(); const s7 = [await qa.live(), await mix.live(), await pour.live()], n7 = await qa.now(); await Promise.all([qa.press('close'), pour.press('stage-1')]); const d7 = await qa.dlg(), d7b = await pour.dlg(); await pour.shot('7a-chuyen-chang')
  check('[6] Sau QA bồn: QA bấm "Đóng phiếu" mở phiếu, công nhân đổ bồn bấm "Đệm" mở form chuyển bồn; không ai bấm được bước của người kia', s7.join('|') === 'close:now||stage-1:now' && n7 === 'close:1,stage-1:0' && d7.length > 0 && /chuyển/i.test(d7b), `${s7.join('|')} · QA thấy ${n7} · "${d7.slice(0, 40)}" · "${d7b.slice(0, 50)}"`)
  await restWrite('batch_process_log', 'PATCH', `batch_id=eq.${b.id}`, { confirmed_at: ts(), confirmed_by_name: 'QAUIS', updated_at: ts() })
  const tr = [await api(`/wms/production/tanks/${T1.id}/transfer`, 'POST', { to_tank_id: D1.id, qty: 500 }), await api(`/wms/production/tanks/${T1.id}/transfer`, 'POST', { to_tank_id: D2.id, qty: 300 })]

  // ── [8] RÓT: dịch ở hai bồn ⇒ chọn bồn ──
  await all(); const s8 = [await qa.live(), await mix.live(), await pour.live()]; const cl8 = await pour.codeLines(); await pour.press('draw'); const menu = await pour.p.getByRole('menuitem').allInnerTexts(); await pour.shot('8a-rot-chon-bon')
  await pour.p.getByRole('menuitem').filter({ hasText: 'D02' }).click(); await pour.p.waitForTimeout(700); const d8 = await pour.dlg()
  check('[7] "Rót" khi dịch nằm ở hai bồn: bấm bước ra danh sách hai bồn, chọn D02 thì mở form rót của D02; hai nút tới lượt trên điện thoại không ép mã mẻ xuống dòng', cl8 === 1 && tr.every(x => x.s < 300) && s8.join('|') === '||draw:now' && menu.length === 2 && menu.some(x => x.includes('D01')) && /D02/.test(d8), `mã mẻ ${cl8} dòng · ${tr.map(x => x.s)} ${s8.join('|')} ${JSON.stringify(menu)} "${d8.slice(0, 60)}"`)

  // ── [9] rót xong: không còn bước nào sáng ⇒ không còn gì bấm được ──
  for (const t of [D1, D2]) await api(`/wms/production/tanks/${t.id}/draw`, 'POST', { qty: t === D1 ? 500 : 300, finish: true })
  await all(); const s9 = [await qa.live(), await mix.live(), await pour.live()], n9 = await qa.now(); await qa.shot('9a-xong')
  check('[8] Rót hết: dải không còn bước sáng, không còn gì bấm được', s9.join('|') === '||' && n9 === '', `${s9.join('|')} · ${n9}`)

  // ── [10] kho CÓ ĐỊNH MỨC: Trưởng ca bấm bước là duyệt ──
  await restWrite('Warehouse', 'PATCH', `id=eq.${WC}`, { mes_norm_mode: 'FULL', updated_at: ts() })
  const mk2 = await api('/wms/production/batches', 'POST', { warehouse_id: WC, material_id: MB, prod_date: today, shift: 'Ca 1', cycle: '6', tank_ids: [T1.id], planned_qty: 800 }), b2 = mk2.j?.data
  await Promise.all([lead.open(b2), qa.open(b2)]); const a0 = [await lead.live(), await qa.live()]; await lead.shot('10a-truong-ca'); await lead.press('lead'); await lead.p.waitForTimeout(600)
  const [r2] = await restAll('production_batch', `select=lead_ok_at,lead_ok_by_name,qa_ok_at&id=eq.${b2?.id}`); await qa.open(b2); const a1 = [await lead.live(), await qa.live()]
  check('[9] Kho có định mức: Trưởng ca bấm "Trưởng ca duyệt" là duyệt luôn, đứng tên mình; bước sáng chuyển sang QA duyệt và chỉ QA bấm được', mk2.s === 201 && a0.join('|') === 'lead:now|' && !!r2?.lead_ok_at && r2.lead_ok_by_name === 'Bùi Quốc Việt' && !r2.qa_ok_at && a1.join('|') === '|qa:now', `${mk2.s} ${a0.join('|')} → ${a1.join('|')} · ${r2?.lead_ok_by_name}`)
  // ── [9b] XUẤT EXCEL danh sách mẻ = MỌI mẻ khớp bộ lọc, không phải trang đang xem (01/01/2027, lớp C7): 62 mẻ, mỗi trang 50 ──
  const [src] = await restAll('production_batch', `select=*&id=eq.${b.id}`)
  await restWrite('production_batch', 'POST', null, Array.from({ length: 60 }, (_, i) => ({ ...src, id: randomUUID(), cycle: '77', batch_no: i + 1, batch_code: `QAUISX${i + 1}`, updated_at: ts() })))
  const boss = await person(5, 'Phó phòng QA', 'Trần Mai Anh', 1280)
  await boss.p.goto(`${BASE}/wms/production`, { waitUntil: 'networkidle' }); await boss.p.locator('select').last().selectOption('50'); await boss.p.waitForTimeout(900)
  await boss.shot('9b-excel')
  const [dl] = await Promise.all([boss.p.waitForEvent('download'), boss.p.getByRole('button', { name: 'Xuất Excel' }).first().click()])
  const book = XLSX.read(readFileSync(await dl.path())), out = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1 }).filter(r => r.some(c => /^QAUISX|000[12]T01/.test(String(c))))
  check('[9b] Danh sách mẻ xem 50 dòng mỗi trang, Xuất Excel ra đủ 62 mẻ', out.length === 62 && new Set(out.map(r => JSON.stringify(r))).size === 62, `${out.length} dòng`)
  check('[10] Không lỗi trình duyệt', errs.length === 0, errs.slice(0, 4).join(' | '))
} finally { await browser.close(); await cleanup() }
const left = (await restAll('Warehouse', `select=id&id=in.(${WP},${WC})`)).length + (await restAll('Employee', 'select=id&email=like.qauis*')).length + (await restAll('Material', `select=id&id=in.(${MB},${M1})`)).length + (await restAll('production_route', `select=id&name=eq.${encodeURIComponent(ROUTE)}`)).length
check('[11] Dọn 0 sót', left === 0, String(left))
finish('UI-MES-STEPS')
