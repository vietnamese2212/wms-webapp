// MES — QA NHẬP SỐ LÚC LẬP MẺ + BẢO MẬT PHIẾU MẺ, trên trình duyệt thật bằng CHỨC DANH THẬT (27/12/2026).
// QA chế biến lập mẻ và gõ số (1280) · Công nhân trộn cấp ở điện thoại 390 (cấp dư bị chặn ngay trên form) · Công nhân đổ bồn, Quản lý kho NPP
// không thấy nguyên liệu · đóng phiếu ⇒ công nhân trộn mất mã + số lượng, quá giờ ⇒ mất hẳn phiếu, QA vẫn xem · Phó phòng QA đổi Cài đặt MES.
// Tự dựng kho chế biến riêng, dọn 0 sót. Chạy: node scripts/localdb/qa.mjs ui-mes-qa-qty.mjs (cần backend + frontend tại máy). SHOTS=<thư mục> để lưu ảnh.
import { createRequire } from 'module'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { login, api, check, finish, restAll, restWrite, BASE } from './lib.mjs'
import { hideDevtools } from './ui-hide-devtools.mjs'

if (process.env.QA_LOCALDB !== '1') { console.log('⏭  chỉ chạy tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
const { chromium } = createRequire(join(process.env.PLAYWRIGHT_DIR || 'E:/All App/CLAUDECODE/bravo-misa-sync', 'x.js'))('playwright')
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const SHOTS = process.env.SHOTS, ts = () => new Date().toISOString(), num = v => Number(v ?? 0)
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const WP = 'QAUIM_P', WC = 'QAUIM_C', MB = 'QAUIM_BTP', M1 = 'QAUIM_RM1', M2 = 'QAUIM_RM2', C1 = '90000101', C2 = '90000102', mail = n => `qauim${n}@test.local`

async function cleanup() {
  const ids = async t => (await restAll(t, `select=id&warehouse_id=in.(${WP},${WC})`)).map(r => r.id)
  for (const e of await restAll('Employee', 'select=id&email=like.qauim*')) { await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  const b = await ids('production_batch'), t = await ids('production_tank')
  if (t.length) for (const x of ['tank_movement', 'tank_lot']) await restWrite(x, 'DELETE', `tank_id=in.(${t.join(',')})`)
  if (b.length) {
    await restWrite('admin_audit_events', 'DELETE', `target_id=in.(${b.join(',')})`)
    for (const x of ['batch_consumption', 'batch_pour_scan', 'batch_process_log', 'batch_requirement']) await restWrite(x, 'DELETE', `batch_id=in.(${b.join(',')})`)
    await restWrite('production_batch', 'DELETE', `id=in.(${b.join(',')})`)
  }
  await restWrite('admin_audit_events', 'DELETE', `target_id=in.(${WP},${WC})`)
  await restWrite('production_recipe', 'DELETE', `material_id=eq.${MB}`)
  if (t.length) await restWrite('production_tank', 'DELETE', `id=in.(${t.join(',')})`)
  await restWrite('InventoryEntry', 'DELETE', `warehouse_id=in.(${WP},${WC})`)
  await restWrite('Material', 'DELETE', `id=in.(${MB},${M1},${M2})`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WC}`); await restWrite('Warehouse', 'DELETE', `id=eq.${WP}`)
}

await login(); await cleanup()
const browser = await chromium.launch()
const errs = []
try {
  // ── dữ liệu ──
  await restWrite('Warehouse', 'POST', null, { id: WP, code: 'QAUIMP', name: 'Nhà máy thử MES', warehouse_type: 'CENTRAL', inventory_mode: 'QR', nmsx_code: 'Y', updated_at: ts() })
  await restWrite('Warehouse', 'POST', null, { id: WC, code: 'QAUIMC', name: 'Kho chế biến thử', warehouse_type: 'CENTRAL', inventory_mode: 'QR', parent_warehouse_id: WP, mes_norm_mode: 'QA_QTY', updated_at: ts() })
  const M = (id, code, name, unit, btp) => ({ id, material_code: code, material_description: name, short_name: name, base_unit: unit, is_semi_finished: btp, updated_at: ts() })
  await restWrite('Material', 'POST', null, [M(MB, '80000101', 'Dịch sữa chua uống', 'L', true), M(M1, C1, 'Đường tinh luyện', 'KG', false), M(M2, C2, 'Sữa bột gầy', 'KG', false)])
  const E = (id, mat, qty) => ({ id, pallet_code: id, material_id: mat, cartons_imported: qty, cartons_remaining: qty, status: 'IN_STOCK', warehouse_id: WC, production_date: '2026-11-01T00:00:00', expiry_date: '2027-10-01', import_date: today, created_at: ts(), updated_at: ts() })
  await restWrite('InventoryEntry', 'POST', null, [E('QAUIM_T1', M1, 500), E('QAUIM_T2', M2, 200)])
  const tank = (await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: 'T01', capacity: 1000, unit: 'L', tank_type: 'ASEP' })).j?.data
  const rec = await api('/wms/production/recipes', 'POST', { material_id: MB, name: 'Vị cam', lines: [{ material_id: M1 }, { material_id: M2 }] })
  check('[0] Dựng kho chế biến, bồn, công thức chỉ có danh sách mã', !!tank?.id && rec.s === 201, `bồn=${!!tank?.id} công thức=${rec.s} ${rec.j?.error?.message ?? ''}`)

  // ── năm người, chức danh thật ──
  const pw = 'Qa' + randomUUID().slice(0, 10) + '!'
  const person = async (n, title, name, w) => {
    const [jt] = await restAll('JobTitle', `select=id&name=eq.${encodeURIComponent(title)}`); if (!jt) throw new Error(`DB tại máy thiếu chức danh ${title}`)
    const id = randomUUID()
    await restWrite('Employee', 'POST', '', { id, employee_code: `QAUIM${n}`, name, email: mail(n), password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jt.id, warehouse_id: WC, warehouse_scope: 'ASSIGNED', updated_at: ts() })
    await restWrite('UserWarehouseAccess', 'POST', '', { id: randomUUID(), employee_id: id, warehouse_id: WC })
    const token = (await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: mail(n), password: pw }) })).json()).data.token
    const user = (await (await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).json()).data.user
    const c = await browser.newContext({ viewport: { width: w, height: w < 600 ? 800 : 760 }, hasTouch: w < 600, serviceWorkers: 'block' })
    await c.addInitScript(a => { if (!localStorage.getItem('wms-auth')) localStorage.setItem('wms-auth', a) }, JSON.stringify({ state: { user, isAuthenticated: true, token, realtimeToken: null }, version: 0 }))
    await hideDevtools(c); const p = await c.newPage(); p.setDefaultTimeout(9000); p.on('pageerror', e => errs.push(`${title}: ${String(e).slice(0, 140)}`))
    return { p, token, go: async path => { await p.goto(`${BASE}${path}`, { waitUntil: 'networkidle' }); await p.waitForTimeout(250) },
      shot: async f => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${f}.png` }) }, has: async t => (await p.locator('body').innerText()).includes(t) }
  }
  const [qa, mix, pour, npp, boss] = await Promise.all([person(1, 'QA chế biến', 'Lê Thu Hà', 1280), person(2, 'Công nhân trộn', 'Phạm Văn Đức', 390),
    person(3, 'Công nhân đổ bồn', 'Hoàng Minh', 390), person(4, 'Quản lý kho NPP', 'Đỗ Quang', 1280), person(5, 'Phó phòng QA', 'Vũ Lan', 1280)])

  // ── [1] QA lập mẻ, gõ số ──
  await qa.go('/wms/production')
  await qa.p.getByRole('button', { name: /Lập mẻ/ }).first().click(); await qa.p.waitForTimeout(500)
  const dlg = qa.p.locator('[role=dialog][data-state=open]').first()
  const choose = async (box, term, opt) => { await box.click(); const s = qa.p.locator('input[placeholder^="Tìm"]:visible').last(); await s.fill(term); await qa.p.waitForTimeout(600); await qa.p.getByText(opt, { exact: false }).last().click(); await qa.p.waitForTimeout(400) }
  await choose(dlg.getByTestId('batch-material').locator('button').first(), '80000101', 'Dịch sữa chua uống')
  await qa.p.waitForTimeout(700)
  const tankBox = dlg.locator('button', { hasText: /Chọn bồn|Thêm bồn/ }).first()
  await choose(tankBox, 'T01', 'T01')
  await dlg.locator('button', { hasText: 'Chọn ca' }).first().click(); await qa.p.waitForTimeout(300); await qa.p.getByText('Ca 1', { exact: true }).last().click(); await qa.p.waitForTimeout(200)
  await dlg.getByLabel('Chu kỳ').fill('5'); await dlg.getByLabel('Lượng kế hoạch').fill('800'); await qa.p.waitForTimeout(600)
  const q1 = dlg.getByLabel(`Số lượng ${C1}`), q2 = dlg.getByLabel(`Số lượng ${C2}`), save = dlg.getByRole('button', { name: 'Lập mẻ', exact: true })
  const listed = await q1.count() === 1 && await q2.count() === 1, blank = listed && await q1.inputValue() === '' && await q2.inputValue() === ''
  const off0 = await save.isDisabled(), why = await dlg.getByTestId('batch-blockers').innerText().catch(() => '')
  await q1.scrollIntoViewIfNeeded(); await qa.shot('1a-qa-lap-me-chua-nhap')
  await q1.fill('120'); await qa.p.waitForTimeout(150); const offHalf = await save.isDisabled()
  await q2.fill('35,5'); await qa.p.waitForTimeout(250); const on = await save.isEnabled(); await qa.shot('1b-qa-lap-me-da-nhap')
  check('[1] QA chế biến chọn công thức ⇒ app liệt kê đủ mã, ô số TRỐNG; chưa nhập đủ số thì nút Lập mẻ khoá và nói lý do; nhập đủ thì mở', listed && blank && off0 && offHalf && on && /số lượng/i.test(why), `mã=${listed} trống=${blank} khoá=${off0}/${offHalf} mở=${on} · ${why.replace(/\n/g, ' ')}`)
  await save.click(); await qa.p.waitForTimeout(1500)
  const [b] = await restAll('production_batch', `select=id,batch_code,qa_qty,status,lead_ok_at,qa_ok_at&warehouse_id=eq.${WC}`)
  const reqs = b ? await restAll('batch_requirement', `select=material_id,qty_required&batch_id=eq.${b.id}`) : []
  const rq = m => num(reqs.find(r => r.material_id === m)?.qty_required)
  check('[2] Mẻ lưu đúng số QA gõ (120 · 35,5), coi như đã duyệt', b?.qa_qty === true && rq(M1) === 120 && rq(M2) === 35.5 && !!b.lead_ok_at && !!b.qa_ok_at, JSON.stringify({ ...b, reqs }))
  const url = `/wms/production/${b.id}`
  await qa.go(url); const note = await qa.p.getByTestId('qa-qty-note').count(); await qa.shot('2-qa-trang-me')
  check('[3] Trang mẻ của QA: nhãn "QA nhập số", thấy mã và số cần', note > 0 && await qa.has(C1) && await qa.has('120') && await qa.has('35,5'), `nhãn=${note}`)

  // ── [4] công nhân trộn cấp ở điện thoại ──
  await mix.go(url); const mixSees = await mix.has(C1); await mix.shot('4a-tron-trang-me')
  await mix.p.locator(`button[aria-label="Cấp ${C1}"]:visible`).first().click(); await mix.p.waitForTimeout(500)
  const f = mix.p.locator('[role=dialog][data-state=open]').first(), box = f.getByPlaceholder(/Bắn súng/)
  await box.fill('QAUIM_T1'); await box.press('Enter'); await mix.p.waitForTimeout(1000)
  const qi = f.locator('input[inputmode="decimal"]').last(), ok = f.getByRole('button', { name: 'Xác nhận cấp' })
  const pre = await qi.inputValue(); await qi.fill('130'); await mix.p.waitForTimeout(250)
  const msg = await f.getByTestId('consume-over-need').innerText().catch(() => ''), lock = await ok.isDisabled(); await mix.shot('4b-tron-cap-du')
  await qi.fill('120'); await mix.p.waitForTimeout(200); await ok.click(); await mix.p.waitForTimeout(1200)
  const got = (await restAll('batch_consumption', `select=qty&batch_id=eq.${b.id}&material_id=eq.${M1}`)).reduce((s, c) => s + num(c.qty), 0)
  check('[4] Công nhân trộn (390): form điền sẵn đúng phần còn thiếu, gõ dư ⇒ báo đỏ + khoá nút, đúng số ⇒ cấp được', mixSees && num(pre.replace(',', '.')) === 120 && /Vượt số QA nhập/.test(msg) && lock && got === 120, `điền sẵn=${pre} · ${msg} · khoá=${lock} · đã cấp=${got}`)

  // ── [5] hai vai chỉ xem ──
  await Promise.all([pour.go(url), npp.go(url)]); await Promise.all([pour.shot('5a-do-bon'), npp.shot('5b-ql-kho-npp')])
  const blind = async w => await w.p.getByTestId('nvl-hidden').count() > 0 && !(await w.has(C1)) && !(await w.has('Đường tinh luyện')) && !(await w.has('Vị cam')) && await w.has(b.batch_code)
  check('[5] Công nhân đổ bồn, Quản lý kho NPP: thấy mẻ, không thấy mã / tên nguyên liệu / tên công thức', await blind(pour) && await blind(npp), `đổ bồn=${await blind(pour)} NPP=${await blind(npp)}`)
  await npp.go('/wms/production/usage-report'); await npp.p.waitForTimeout(500); await npp.shot('5c-npp-bao-cao')
  check('[6] Quản lý kho NPP vào Báo cáo NVL ⇒ không thấy số liệu nguyên liệu', !(await npp.has(C1)) && !(await npp.has('Đường tinh luyện')), '')

  // ── [7] cấp thiếu ⇒ chưa nạp được; cấp đủ, nạp, QA đạt ⇒ đóng phiếu ──
  const short = await api(`/wms/production/tanks/${tank.id}/fill`, 'POST', { batch_id: b.id, qty: 800 })
  const c2 = await api(`/wms/production/batches/${b.id}/consume-scan`, 'POST', { entry_id: 'QAUIM_T2', qty: 35.5, qty_semantics: 'base' })
  const fill = await api(`/wms/production/tanks/${tank.id}/fill`, 'POST', { batch_id: b.id, qty: 800 }), rel = await api(`/wms/production/tanks/${tank.id}/qa`, 'POST', { qa_status: 'RELEASED' })
  const [cl] = await restAll('production_batch', `select=closed_at&id=eq.${b.id}`)
  check('[7] Cấp thiếu ⇒ chưa nạp bồn được; cấp đủ, nạp, QA đạt ⇒ phiếu đóng', short.s === 409 && c2.s === 200 && fill.s < 300 && rel.s === 200 && !!cl.closed_at, `thiếu=${short.s} cấp=${c2.s} nạp=${fill.s} QA=${rel.s} đóng=${cl.closed_at}`)
  await Promise.all([mix.go(url), qa.go(url)]); await Promise.all([mix.shot('8a-tron-phieu-dong'), qa.shot('8b-qa-phieu-dong')])
  check('[8] Vừa đóng: công nhân trộn mất mã + số lượng, QA vẫn thấy đủ', await blind(mix) && await qa.has(C1) && await qa.has('35,5'), `trộn=${await blind(mix)}`)

  await restWrite('production_batch', 'PATCH', `id=eq.${b.id}`, { closed_at: new Date(Date.now() - 13 * 3_600_000).toISOString(), updated_at: ts() })
  await Promise.all([mix.go(url), npp.go('/wms/production'), qa.go('/wms/production')]); await Promise.all([mix.shot('9a-tron-qua-12h'), npp.shot('9b-npp-danh-sach'), qa.shot('9c-qa-danh-sach')])
  const said = await mix.has('Về danh sách mẻ') && /đã đóng/i.test(await mix.p.locator('main, body').last().innerText())   // phải thấy CÂU CHẶN, không phải màn đang tải
  const mixGone = said && !(await mix.has(C1)) && !(await mix.has('Dịch sữa chua uống')), nppList = await npp.has(b.batch_code), qaList = await qa.has(b.batch_code)
  check('[9] Quá 12 giờ: công nhân trộn mở link cũ bị chặn, danh sách của Quản lý kho NPP không còn mẻ, danh sách của QA còn', mixGone && !nppList && qaList, `trộn chặn=${mixGone} NPP còn thấy=${nppList} QA thấy=${qaList}`)

  // ── [10] Cài đặt MES + bảng quyền ──
  await boss.go('/wms/production/settings'); await boss.p.waitForTimeout(500)
  // một kho chế biến, không sửa được bản Chung ⇒ vào thẳng bản của kho: ô chọn có dòng đầu "Theo chung (…)" (28/12)
  const normBox = boss.p.getByTestId('level-mes_norm_mode').locator('button').first(), cur = (await normBox.innerText()).trim(); await normBox.click(); await boss.p.waitForTimeout(300)
  const shown = await boss.p.locator('body').innerText(), modes = ['Có số lượng', 'QA nhập số', 'Chỉ danh sách mã'].filter(t => shown.includes(t)), inheritRow = /Theo chung \((Có số lượng|QA nhập số|Chỉ danh sách mã)\)/.test(shown); await boss.p.getByText('QA nhập số', { exact: true }).last().click(); await boss.p.waitForTimeout(250)   // chọn lại chính giá trị đang có
  const hrs = boss.p.getByTestId('closed-hide-hours'), h0 = await hrs.inputValue()
  await hrs.fill('24'); await boss.p.waitForTimeout(150); await boss.shot('10-cai-dat-mes'); await boss.p.getByRole('button', { name: /^Lưu/ }).first().click(); await boss.p.waitForTimeout(1000)
  const [wh] = await restAll('Warehouse', `select=mes_closed_hide_hours,mes_norm_mode&id=eq.${WC}`)
  check('[10] Phó phòng QA ở Cài đặt MES: ba lựa chọn + dòng "Theo chung (…)", đang ở "QA nhập số", số giờ mặc định 12, đổi 24 lưu được', inheritRow && modes.join('|') === 'Có số lượng|QA nhập số|Chỉ danh sách mã' && cur === 'QA nhập số' && h0 === '12' && num(wh.mes_closed_hide_hours) === 24 && wh.mes_norm_mode === 'QA_QTY', `${modes.join('|')} · ${cur} · ${h0} → ${wh.mes_closed_hide_hours}`)
  await mix.go(url); await mix.shot('11-tron-sau-khi-doi-24h')
  check('[11] Đổi thành 24 giờ ⇒ phiếu đóng 13 giờ trước mở lại được, vẫn không thấy nguyên liệu', await blind(mix), '')
  check('[12] Không lỗi trình duyệt', errs.length === 0, errs.slice(0, 4).join(' | '))
} finally { await browser.close(); await cleanup() }
const left = (await restAll('Warehouse', `select=id&id=in.(${WP},${WC})`)).length + (await restAll('Employee', 'select=id&email=like.qauim*')).length + (await restAll('Material', `select=id&id=in.(${MB},${M1},${M2})`)).length
check('[13] Dọn 0 sót', left === 0, String(left))
finish('UI-MES-QA-QTY')
