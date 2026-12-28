// MES — CẶP TỶ LỆ NGUYÊN LIỆU trên trình duyệt thật, bằng CHỨC DANH THẬT (28/12/2026; user: "sữa nền nhập 1000 thì sữa bột gầy ra 900 luôn").
// Phó phòng QA khai cặp ở Cài đặt MES (1280) · QA chế biến lập mẻ: số đích tự ra, sửa tay thì giữ + nhắc, lấy lại được (1280 và 390) · "Sửa số
// lượng NVL" của mẻ cũ không tự đổi số khi cặp tỷ lệ đã sửa · Công nhân trộn không thấy tab. Tự dựng kho chế biến riêng, dọn 0 sót.
// Chạy: node scripts/localdb/qa.mjs ui-mes-ratio.mjs (cần backend + frontend tại máy). SHOTS=<thư mục> để lưu ảnh.
import { createRequire } from 'module'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { login, api, check, finish, restAll, restWrite, BASE } from './lib.mjs'
import { hideDevtools } from './ui-hide-devtools.mjs'

if (process.env.QA_LOCALDB !== '1') { console.log('⏭  chỉ chạy tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
const { chromium } = createRequire(join(process.env.PLAYWRIGHT_DIR || 'E:/All App/CLAUDECODE/bravo-misa-sync', 'x.js'))('playwright')
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const SHOTS = process.env.SHOTS, ts = () => new Date().toISOString(), num = v => Number(v ?? 0)
const WP = 'QAUIR_P', WC = 'QAUIR_C', MB = 'QAUIR_BTP', NEN = 'QAUIR_NEN', GAY = 'QAUIR_GAY', DUONG = 'QAUIR_DUONG'
const CB = '80000201', CN = '80000202', CG = '90000201', CD = '90000202', mail = n => `qauir${n}@test.local`

async function cleanup() {
  const ids = async t => (await restAll(t, `select=id&warehouse_id=in.(${WP},${WC})`)).map(r => r.id)
  for (const e of await restAll('Employee', 'select=id&email=like.qauir*')) { await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  const b = await ids('production_batch'), t = await ids('production_tank')
  if (b.length) {
    await restWrite('admin_audit_events', 'DELETE', `target_id=in.(${b.join(',')})`)
    for (const x of ['batch_process_log', 'batch_requirement']) await restWrite(x, 'DELETE', `batch_id=in.(${b.join(',')})`)
    await restWrite('production_batch', 'DELETE', `id=in.(${b.join(',')})`)
  }
  await restWrite('production_material_ratio', 'DELETE', `warehouse_id=in.(${WP},${WC})`)
  await restWrite('production_recipe', 'DELETE', `material_id=in.(${MB},${NEN})`)
  if (t.length) await restWrite('production_tank', 'DELETE', `id=in.(${t.join(',')})`)
  await restWrite('Material', 'DELETE', `id=in.(${MB},${NEN},${GAY},${DUONG})`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WC}`); await restWrite('Warehouse', 'DELETE', `id=eq.${WP}`)
}

await login(); await cleanup()
const browser = await chromium.launch()
const errs = []
try {
  await restWrite('Warehouse', 'POST', null, { id: WP, code: 'QAUIRP', name: 'Nhà máy thử tỷ lệ', warehouse_type: 'CENTRAL', inventory_mode: 'QR', nmsx_code: 'Y', updated_at: ts() })
  await restWrite('Warehouse', 'POST', null, { id: WC, code: 'QAUIRC', name: 'Kho chế biến thử tỷ lệ', warehouse_type: 'CENTRAL', inventory_mode: 'QR', parent_warehouse_id: WP, mes_norm_mode: 'QA_QTY', updated_at: ts() })
  const M = (id, code, name, btp) => ({ id, material_code: code, material_description: name, short_name: name, base_unit: 'KG', is_semi_finished: btp, liters_per_kg: btp ? 1 : null, updated_at: ts() })
  await restWrite('Material', 'POST', null, [M(MB, CB, 'BTP sữa chua uống có đường', true), M(NEN, CN, 'BTP sữa nền', true), M(GAY, CG, 'Sữa bột gầy (SMP-MH)', false), M(DUONG, CD, 'Đường tinh luyện', false)])
  for (const c of ['T01', 'T02', 'T03']) await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: c, capacity: 20000, unit: 'L', tank_type: 'ASEP' })
  const r1 = await api('/wms/production/recipes', 'POST', { material_id: MB, name: 'Vị cam', lines: [{ material_id: NEN }, { material_id: GAY }, { material_id: DUONG }] })
  const r2 = await api('/wms/production/recipes', 'POST', { material_id: NEN, name: 'Sữa nền chuẩn', lines: [{ material_id: GAY }] })
  check('[0] Dựng kho chế biến, bồn, hai công thức chỉ danh sách mã', r1.s === 201 && r2.s === 201, `${r1.s}/${r2.s} ${r1.j?.error?.message ?? ''}`)

  const pw = 'Qa' + randomUUID().slice(0, 10) + '!'   // dùng một lần, không in
  const person = async (n, title, name, w) => {
    const [jt] = await restAll('JobTitle', `select=id&name=eq.${encodeURIComponent(title)}`); if (!jt) throw new Error(`DB tại máy thiếu chức danh ${title}`)
    const id = randomUUID()
    await restWrite('Employee', 'POST', '', { id, employee_code: `QAUIR${n}`, name, email: mail(n), password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jt.id, warehouse_id: WC, warehouse_scope: 'ASSIGNED', updated_at: ts() })
    await restWrite('UserWarehouseAccess', 'POST', '', { id: randomUUID(), employee_id: id, warehouse_id: WC })
    const token = (await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: mail(n), password: pw }) })).json()).data.token
    const user = (await (await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).json()).data.user
    const c = await browser.newContext({ viewport: { width: w, height: w < 600 ? 800 : 760 }, hasTouch: w < 600, serviceWorkers: 'block' })
    await c.addInitScript(a => { if (!localStorage.getItem('wms-auth')) localStorage.setItem('wms-auth', a) }, JSON.stringify({ state: { user, isAuthenticated: true, token, realtimeToken: null }, version: 0 }))
    await hideDevtools(c); const p = await c.newPage(); p.setDefaultTimeout(9000); p.on('pageerror', e => errs.push(`${title}: ${String(e).slice(0, 140)}`))
    const dlg = p.locator('[role=dialog][data-state=open]').first()
    return { p, dlg, go: async path => { await p.goto(`${BASE}${path}`, { waitUntil: 'networkidle' }); await p.waitForTimeout(250) },
      shot: async f => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${f}.png` }) },
      choose: async (box, term, opt) => { await box.click(); await p.locator('input[placeholder^="Tìm"]:visible').last().fill(term); await p.waitForTimeout(700); await p.getByText(opt, { exact: false }).last().click(); await p.waitForTimeout(250) },
      qty: code => dlg.getByLabel(`Số lượng ${code}`), hint: code => dlg.locator(`[data-ratio="${code}"]`) }
  }
  const [boss, qa, qaM, mix] = await Promise.all([person(1, 'Phó phòng QA', 'Vũ Lan', 1280), person(2, 'QA chế biến', 'Lê Thu Hà', 1280), person(3, 'QA chế biến', 'Trần Mai', 390), person(4, 'Công nhân trộn', 'Phạm Văn Đức', 390)])

  // ── [1] Phó phòng QA khai cặp ở Cài đặt MES ──
  await boss.go('/wms/production/settings'); await boss.p.getByRole('button', { name: 'Cặp tỷ lệ', exact: true }).click(); await boss.p.waitForTimeout(600)
  const empty = await boss.p.getByText('Chưa khai cặp tỷ lệ nào').count(), warn0 = await boss.p.getByTestId('ratio-mode-warn').count()
  await boss.p.getByRole('button', { name: /Thêm cặp tỷ lệ/ }).click(); await boss.p.waitForTimeout(400)
  const pick = i => boss.dlg.locator('button', { hasText: 'Tìm mã hoặc tên' }).nth(i)
  const saveBtn = boss.dlg.getByRole('button', { name: 'Lưu', exact: true }), lock0 = await saveBtn.isDisabled()
  const sq0 = await boss.dlg.getByLabel('Số lượng mã gốc').inputValue()   // điền sẵn 1 ⇒ gõ thẳng tỷ lệ vào ô mã đích
  await boss.choose(pick(0), CN, 'BTP sữa nền')
  await boss.choose(pick(0), CG, 'Sữa bột gầy'); await boss.dlg.getByLabel('Số lượng mã đích').fill('0,9'); await boss.p.waitForTimeout(200)
  const sampleOf = async () => (await boss.dlg.getByTestId('ratio-sample').innerText()).replace(/\s+/g, ' '), say = /1 KG 80000202 → 0,9 KG 90000201.*gõ 1\.000 KG thì ra 900 KG.*gõ 2\.000 KG thì ra 1\.800 KG/
  const sample1 = await sampleOf(); await boss.shot('1a-khai-ty-le')
  await boss.dlg.getByLabel('Số lượng mã gốc').fill('1000'); await boss.dlg.getByLabel('Số lượng mã đích').fill('900'); await boss.p.waitForTimeout(200)
  const sample = await sampleOf()
  await saveBtn.click(); await boss.p.waitForTimeout(1000); await boss.shot('1b-danh-sach-cap')
  const rowTxt = (await boss.p.locator(`[data-ratio-row="ALL:${CN}:${CG}"]`).innerText().catch(() => '')).replace(/\s+/g, ' ')
  check('[1] Phó phòng QA: Cài đặt MES → Cặp tỷ lệ → khai 1 → 0,9 hay 1000 → 900 đều hiện cùng tỷ lệ, thử "1.000 ra 900, 2.000 ra 1.800"; bảng ghi tỷ lệ, số đã khai, tên người khai', empty === 1 && warn0 === 0 && lock0
    && sq0 === '1' && say.test(sample1) && sample === sample1 && /1 KG → 0,9 KG/.test(rowTxt) && /khai 1\.000 → 900/.test(rowTxt) && /Vũ Lan/.test(rowTxt), `trống=${empty} sẵn=${sq0} mẫu="${sample1}" / "${sample}" dòng="${rowTxt}"`)

  // ── [2] QA chế biến lập mẻ: số đích tự ra ──
  const openForm = async (w, code, name, tank, planned) => {
    await w.go('/wms/production'); await w.p.getByRole('button', { name: /Lập mẻ/ }).first().click(); await w.p.waitForTimeout(500)
    await w.choose(w.dlg.getByTestId('batch-material').locator('button').first(), code, name); await w.p.waitForTimeout(700)
    await w.choose(w.dlg.locator('button', { hasText: /Chọn bồn|Thêm bồn/ }).first(), tank, tank)
    await w.dlg.locator('button', { hasText: 'Chọn ca' }).first().click(); await w.p.waitForTimeout(300); await w.p.getByText('Ca 1', { exact: true }).last().click(); await w.p.waitForTimeout(200)
    await w.dlg.getByLabel('Chu kỳ').fill('5'); await w.dlg.getByLabel('Lượng kế hoạch').fill(planned); await w.p.waitForTimeout(500)
  }
  await openForm(qa, CB, 'BTP sữa chua uống', 'T01', '8000')
  const val = async (w, c) => await w.qty(c).inputValue(), type = async (w, c, v) => { await w.qty(c).fill(v); await w.p.waitForTimeout(150) }
  const g0 = await val(qa, CG); await type(qa, CN, '1000'); const g1 = await val(qa, CG); await qa.qty(CN).scrollIntoViewIfNeeded(); await qa.shot('2a-go-1000')
  await type(qa, CN, '2000'); const g2 = await val(qa, CG), d2 = await val(qa, CD)
  check('[2] QA chế biến gõ sữa nền 1000 ⇒ sữa bột gầy tự ra 900; gõ 2000 ⇒ 1800; mã không có cặp để trống', g0 === '' && g1 === '900' && g2 === '1800' && d2 === '', `trước="${g0}" 1000→${g1} 2000→${g2} đường="${d2}"`)

  await type(qa, CG, '880'); const nen = await val(qa, CN), h1 = (await qa.hint(CG).innerText()).trim()
  await type(qa, CN, '3000'); const g3 = await val(qa, CG), h2 = (await qa.hint(CG).innerText()).trim(); await qa.shot('2b-sua-tay-880')
  await qa.hint(CG).locator('button').click(); await qa.p.waitForTimeout(150); const g4 = await val(qa, CG), btnLeft = await qa.hint(CG).locator('button').count()
  await type(qa, CN, '3100'); const g5 = await val(qa, CG); await type(qa, CN, '3000')
  check('[3] Sửa tay 880: sữa nền đứng yên; đổi sữa nền 3000 ⇒ vẫn 880, nhắc 2.700; bấm số nhắc ⇒ 2700 rồi lại tự chạy theo (3100 ⇒ 2790)',
    nen === '2000' && h1 === '1.800' && g3 === '880' && h2 === '2.700' && g4 === '2700' && btnLeft === 0 && g5 === '2790', `nền=${nen} nhắc=${h1}/${h2} giữ=${g3} lấy lại=${g4} tiếp=${g5}`)

  await type(qa, CD, '50'); await qa.dlg.getByRole('button', { name: 'Lập mẻ', exact: true }).click(); await qa.p.waitForTimeout(1500)
  const reqOf = async id => Object.fromEntries((await restAll('batch_requirement', `select=material_id,qty_required&batch_id=eq.${id}`)).map(r => [r.material_id, num(r.qty_required)]))
  const [b] = await restAll('production_batch', `select=id&warehouse_id=eq.${WC}`), q1 = b ? await reqOf(b.id) : {}
  check('[4] Lưu mẻ: phiếu mang đúng số đang ở ô (3000 · 2700 · 50)', q1[NEN] === 3000 && q1[GAY] === 2700 && q1[DUONG] === 50, JSON.stringify(q1))

  // ── [5] Sửa số lượng NVL của mẻ đã lập ──
  const openEdit = async () => {
    await qa.go(`/wms/production/${b.id}`)
    const direct = qa.p.getByRole('button', { name: 'Sửa số lượng NVL' })
    if (!(await direct.first().isVisible().catch(() => false))) await qa.p.locator('button[aria-label*="Thao tác"], button[aria-label*="hao tác khác"]').first().click()
    await qa.p.getByText('Sửa số lượng NVL', { exact: true }).last().click(); await qa.p.waitForTimeout(700)
  }
  await openEdit(); const e0 = [await val(qa, CN), await val(qa, CG)]
  await type(qa, CN, '1000'); const e1 = await val(qa, CG); await qa.dlg.getByPlaceholder(/VD: Phiếu chế biến/).fill('Phiếu giấy sửa sữa nền còn 1000'); await qa.shot('5a-sua-so-luong')
  await qa.dlg.getByRole('button', { name: 'Lưu số lượng' }).click(); await qa.p.waitForTimeout(1200); const q2 = await reqOf(b.id)
  check('[5] "Sửa số lượng NVL": mở ra đúng số đã lưu; đổi sữa nền 1000 ⇒ sữa bột gầy 900, lưu được', e0.join() === '3000,2700' && e1 === '900' && q2[NEN] === 1000 && q2[GAY] === 900, `mở=${e0} đổi=${e1} lưu=${JSON.stringify(q2)}`)

  const [pair] = await restAll('production_material_ratio', `select=id&warehouse_id=eq.${WC}`)
  await api(`/wms/production/material-ratios/${pair.id}`, 'PUT', { warehouse_id: WC, source_id: NEN, target_id: GAY, source_qty: 1000, target_qty: 950 })
  await openEdit(); const o = [await val(qa, CN), await val(qa, CG)], oh = (await qa.hint(CG).innerText()).trim(), oLock = await qa.dlg.getByRole('button', { name: 'Lưu số lượng' }).isDisabled(); await qa.shot('5b-me-cu-cap-da-doi')
  check('[6] Sửa cặp thành 950 ⇒ mẻ cũ GIỮ 900 (chỉ nhắc 950), chưa sửa gì thì nút Lưu khoá', o.join() === '1000,900' && oh === '950' && oLock, `số=${o} nhắc=${oh} khoá=${oLock}`)

  // ── [7] riêng một mã thắng chung · mẻ của chính mã gốc (điện thoại) ──
  await api('/wms/production/material-ratios', 'POST', { warehouse_id: WC, btp_id: MB, source_id: NEN, target_id: GAY, source_qty: 1000, target_qty: 850 })
  await Promise.all([openForm(qa, CB, 'BTP sữa chua uống', 'T02', '8000'), openForm(qaM, CN, 'BTP sữa nền', 'T03', '1000')])
  await type(qa, CN, '1000'); const own = await val(qa, CG); await qa.shot('7a-rieng-mot-ma')
  const selfQ = await val(qaM, CG); await qaM.dlg.getByLabel('Lượng kế hoạch').fill('2000'); await qaM.p.waitForTimeout(200); const selfQ2 = await val(qaM, CG)
  await type(qaM, CG, '1700'); await qaM.hint(CG).scrollIntoViewIfNeeded(); await qaM.p.waitForTimeout(200); await qaM.shot('7b-dien-thoai')
  // điện thoại: cuộn ngang hết cỡ thì MÃ vẫn đứng trong khung (28/12 — trước chỉ ghim STT, mã trôi mất, dễ gõ nhầm dòng)
  const pin = await qaM.dlg.getByTestId('mat-code').first().evaluate(td => {
    const box = td.closest('.overflow-x-auto'), sc = [box, ...box.querySelectorAll('*')].find(e => e.scrollWidth > e.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(e).overflowX)) ?? box
    sc.scrollLeft = 9999; const a = td.getBoundingClientRect(), b = box.getBoundingClientRect()
    return { moved: Math.round(sc.scrollLeft), left: Math.round(a.left - b.left), cut: td.scrollWidth > td.clientWidth + 1 }
  }); await qaM.shot('7c-dien-thoai-cuon-ngang')
  check('[7b] Điện thoại cuộn ngang tới ô Số lượng: cột mã đứng yên ở mép trái, không bị cắt', pin.moved > 0 && pin.left >= 0 && pin.left <= 2 && !pin.cut, JSON.stringify(pin))
  const selfH = (await qaM.hint(CG).innerText()).trim(), wide = await qaM.p.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  check('[7] Mã có dòng RIÊNG 850 ⇒ ra 850 (bỏ dòng chung 950); mẻ của chính sữa nền ⇒ lấy lượng mẻ (1000 ⇒ 950, 2000 ⇒ 1900) trên điện thoại 390, trang không tràn ngang',
    own === '850' && selfQ === '950' && selfQ2 === '1900' && selfH === '1.900' && wide <= 0, `riêng=${own} chính nó=${selfQ}/${selfQ2} nhắc=${selfH} tràn=${wide}`)

  // ── [8] người khác · chế độ kho khác ──
  await Promise.all([mix.go('/wms/production/settings'), restWrite('Warehouse', 'PATCH', `id=eq.${WC}`, { mes_norm_mode: 'LIST', updated_at: ts() })]); await mix.p.waitForTimeout(400); await mix.shot('8a-tron-cai-dat')
  const mixTab = await mix.p.getByRole('button', { name: 'Cặp tỷ lệ', exact: true }).count(), mixIn = await mix.p.getByRole('button', { name: 'Quy trình theo mã', exact: true }).count()
  await boss.go('/wms/production/settings'); await boss.p.getByRole('button', { name: 'Cặp tỷ lệ', exact: true }).click(); await boss.p.waitForTimeout(600); await boss.shot('8b-kho-chua-dung')
  const warn1 = await boss.p.getByTestId('ratio-mode-warn').count(), rows = await boss.p.locator('[data-ratio-row]').count()
  check('[8] Công nhân trộn không có tab Cặp tỷ lệ; kho không ở "QA nhập số" ⇒ màn khai nói rõ chưa dùng tới', mixTab === 0 && mixIn === 1 && warn1 === 1 && rows === 2, `trộn=${mixTab}/${mixIn} nhắc=${warn1} dòng=${rows}`)
  await boss.p.getByRole('button', { name: `Xóa cặp ${CN} → ${CG}` }).first().click(); await boss.p.waitForTimeout(300); await boss.p.getByRole('button', { name: 'Xóa', exact: true }).last().click(); await boss.p.waitForTimeout(900)
  check('[9] Xóa một cặp: hỏi lại rồi mới xóa, bảng còn một dòng', await boss.p.locator('[data-ratio-row]').count() === 1, '')
  check('[10] Không lỗi trình duyệt', errs.length === 0, errs.slice(0, 4).join(' | '))
} finally { await browser.close(); await cleanup() }
const left = (await restAll('Warehouse', `select=id&id=in.(${WP},${WC})`)).length + (await restAll('Employee', 'select=id&email=like.qauir*')).length + (await restAll('Material', `select=id&id=in.(${MB},${NEN},${GAY},${DUONG})`)).length + (await restAll('production_material_ratio', `select=id&warehouse_id=eq.${WC}`)).length
check('[11] Dọn 0 sót', left === 0, String(left))
finish('UI-MES-RATIO')
