// MES — CẶP TỶ LỆ NGUYÊN LIỆU trên trình duyệt thật, bằng CHỨC DANH THẬT (28/12/2026; user: "sữa nền nhập 1000 thì sữa bột gầy ra 900 luôn").
// Phó phòng QA phạm vi Toàn quốc khai bản CHUNG ở Cài đặt MES, một mã gốc ra NHIỀU mã đích (1280 và 360) · Phó phòng QA của một kho khai RIÊNG cho kho mình · QA chế biến lập mẻ: ô mã đích để trống + gợi ý, bấm "Số tỷ lệ" thì dùng, tự gõ thì giữ (1280 và 390, ở form và trang phiếu) · "Sửa số
// lượng NVL" của mẻ cũ không tự đổi số khi cặp tỷ lệ đã sửa · số lệch tỷ lệ thì form VÀ trang phiếu đều nói ra ngay trên dòng của mã, không dựng khung riêng chiếm chỗ của bảng, kèm mã đích mà phiếu chưa có · Công nhân trộn không thấy tab. Tự dựng kho chế biến riêng, dọn 0 sót.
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
const WP = 'QAUIR_P', WC = 'QAUIR_C', MB = 'QAUIR_BTP', NEN = 'QAUIR_NEN', GAY = 'QAUIR_GAY', DUONG = 'QAUIR_DUONG', MUOI = 'QAUIR_MUOI'
const CB = '80000201', CN = '80000202', CG = '90000201', CD = '90000202', CS = '90000203', mail = n => `qauir${n}@test.local`

async function cleanup() {
  const ids = async t => (await restAll(t, `select=id&warehouse_id=in.(${WP},${WC})`)).map(r => r.id)
  for (const e of await restAll('Employee', 'select=id&email=like.qauir*')) { await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  const b = await ids('production_batch'), t = await ids('production_tank')
  if (b.length) {
    await restWrite('admin_audit_events', 'DELETE', `target_id=in.(${b.join(',')})`)
    for (const x of ['batch_process_log', 'batch_requirement']) await restWrite(x, 'DELETE', `batch_id=in.(${b.join(',')})`)
    await restWrite('production_batch', 'DELETE', `id=in.(${b.join(',')})`)
  }
  await restWrite('production_material_ratio', 'DELETE', `source_id=in.(${NEN},${GAY},${DUONG},${MUOI})`)   // cả dòng của bản Chung
  await restWrite('production_recipe', 'DELETE', `material_id=in.(${MB},${NEN})`)
  if (t.length) await restWrite('production_tank', 'DELETE', `id=in.(${t.join(',')})`)
  await restWrite('Material', 'DELETE', `id=in.(${MB},${NEN},${GAY},${DUONG},${MUOI})`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WC}`); await restWrite('Warehouse', 'DELETE', `id=eq.${WP}`)
}

await login(); await cleanup()
const browser = await chromium.launch()
const errs = []
try {
  await restWrite('Warehouse', 'POST', null, { id: WP, code: 'QAUIRP', name: 'Nhà máy thử tỷ lệ', warehouse_type: 'CENTRAL', inventory_mode: 'QR', nmsx_code: 'Y', updated_at: ts() })
  await restWrite('Warehouse', 'POST', null, { id: WC, code: 'QAUIRC', name: 'Kho chế biến thử tỷ lệ', warehouse_type: 'CENTRAL', inventory_mode: 'QR', parent_warehouse_id: WP, mes_norm_mode: 'QA_QTY', updated_at: ts() })
  const M = (id, code, name, btp) => ({ id, material_code: code, material_description: name, short_name: name, base_unit: 'KG', is_semi_finished: btp, liters_per_kg: btp ? 1 : null, updated_at: ts() })
  await restWrite('Material', 'POST', null, [M(MB, CB, 'BTP sữa chua uống có đường', true), M(NEN, CN, 'BTP sữa nền', true), M(GAY, CG, 'Sữa bột gầy (SMP-MH)', false), M(DUONG, CD, 'Đường tinh luyện', false), M(MUOI, CS, 'Muối tinh', false)])
  for (const c of ['T01', 'T02', 'T03']) await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: c, capacity: 20000, unit: 'L', tank_type: 'ASEP' })
  const r1 = await api('/wms/production/recipes', 'POST', { material_id: MB, name: 'Vị cam', lines: [{ material_id: NEN }, { material_id: GAY }, { material_id: DUONG }, { material_id: MUOI }] })
  const r2 = await api('/wms/production/recipes', 'POST', { material_id: NEN, name: 'Sữa nền chuẩn', lines: [{ material_id: GAY }] })
  check('[0] Dựng kho chế biến, bồn, hai công thức chỉ danh sách mã', r1.s === 201 && r2.s === 201, `${r1.s}/${r2.s} ${r1.j?.error?.message ?? ''}`)

  const pw = 'Qa' + randomUUID().slice(0, 10) + '!'   // dùng một lần, không in
  const person = async (n, title, name, w, scope = 'ASSIGNED') => {
    const [jt] = await restAll('JobTitle', `select=id&name=eq.${encodeURIComponent(title)}`); if (!jt) throw new Error(`DB tại máy thiếu chức danh ${title}`)
    const id = randomUUID()
    await restWrite('Employee', 'POST', '', { id, employee_code: `QAUIR${n}`, name, email: mail(n), password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jt.id, warehouse_id: WC, warehouse_scope: scope, updated_at: ts() })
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
      qty: code => dlg.getByLabel(`Số lượng ${code}`), hint: code => dlg.locator(`[data-ratio="${code}"]`), hintTxt: async code => (await dlg.locator(`[data-ratio="${code}"]`).innerText()).replace(/\s+/g, ' ').trim() }
  }
  const [chief, chiefM, boss, qa, qaM, mix] = await Promise.all([person(5, 'Phó phòng QA', 'Ngô Bích Thủy', 1280, 'NATIONAL'), person(6, 'Phó phòng QA', 'Đinh Hạnh', 360, 'NATIONAL'), person(1, 'Phó phòng QA', 'Vũ Lan', 1280), person(2, 'QA chế biến', 'Lê Thu Hà', 1280), person(3, 'QA chế biến', 'Trần Mai', 390), person(4, 'Công nhân trộn', 'Phạm Văn Đức', 390)])

  // ── [1] Phó phòng QA khai cặp ở bản Chung ──
  const toRatio = async w => { await w.go('/wms/production/settings'); await w.p.getByRole('button', { name: 'Cặp tỷ lệ', exact: true }).click(); await w.p.waitForTimeout(600) }
  const line = (w, k) => w.p.locator(`[data-ratio-row="${k}"]`), txt = async l => (await l.innerText().catch(() => '')).replace(/\s+/g, ' '), lvOf = w => w.p.getByTestId('mes-scope').getAttribute('data-level')
  const pick = (w, i) => w.dlg.locator('button', { hasText: 'Tìm mã hoặc tên' }).nth(i), saveBtn = w => w.dlg.getByRole('button', { name: 'Lưu', exact: true })
  const shared0 = (await restAll('production_material_ratio', 'select=id&warehouse_id=is.null')).length   // bản chung đang có sẵn trong DB (nếu có)
  await toRatio(chief); const lv0 = await lvOf(chief), n0 = await chief.p.locator('[data-ratio-row]').count(), warn0 = await chief.p.getByTestId('ratio-mode-warn').count()
  await chief.p.getByRole('button', { name: /Thêm cặp tỷ lệ/ }).click(); await chief.p.waitForTimeout(400)
  const lock0 = await saveBtn(chief).isDisabled(), sq0 = await chief.dlg.getByLabel('Số lượng mã gốc').inputValue()   // điền sẵn 1 ⇒ gõ thẳng tỷ lệ vào ô mã đích
  await chief.choose(pick(chief, 0), CN, 'BTP sữa nền')
  await chief.choose(pick(chief, 0), CG, 'Sữa bột gầy'); await chief.dlg.getByLabel('Số lượng mã đích').fill('0,9'); await chief.p.waitForTimeout(200)
  const sampleOf = async w => (await w.dlg.getByTestId('ratio-sample').innerText()).replace(/\s+/g, ' ')
  const say = /Gõ 80000202 1 KG 1\.000 KG 2\.000 KG ra 90000201 0,9 KG 900 KG 1\.800 KG/
  const sample1 = await sampleOf(chief); await chief.shot('1a-khai-ty-le')
  await chief.dlg.getByLabel('Số lượng mã gốc').fill('1000'); await chief.dlg.getByLabel('Số lượng mã đích').fill('900'); await chief.p.waitForTimeout(200)
  const sample = await sampleOf(chief)
  await saveBtn(chief).click(); await chief.p.waitForTimeout(1000); await chief.shot('1b-danh-sach-cap')
  const rowTxt = await txt(line(chief, `ALL:${CN}:${CG}`))
  check('[1] Phó phòng QA Toàn quốc: Cài đặt MES → Cặp tỷ lệ mở ở bản Chung → khai 1 → 0,9 hay 1000 → 900 đều hiện cùng tỷ lệ, thử "1.000 ra 900, 2.000 ra 1.800"; bảng ghi tỷ lệ, số đã khai, tên người khai', lv0 === 'common' && n0 === shared0 && warn0 === 0 && lock0
    && sq0 === '1' && say.test(sample1) && sample === sample1 && /1 KG → 0,9 KG/.test(rowTxt) && /khai 1\.000 → 900/.test(rowTxt) && /Ngô Bích Thủy/.test(rowTxt), `mở=${lv0} dòng=${n0}/${shared0} sẵn=${sq0} mẫu="${sample1}" / "${sample}" dòng="${rowTxt}"`)

  // một mã gốc ra nhiều mã đích: sửa nhóm trên điện thoại 360, thêm mã đích thứ hai và thứ ba, bỏ mã thứ ba
  await toRatio(chiefM); await chiefM.p.getByRole('button', { name: `Sửa cặp ${CN} → ${CG}` }).click(); await chiefM.p.waitForTimeout(500)
  const one = await chiefM.dlg.getByRole('button', { name: /^Bỏ mã đích/ }).count(), add = chiefM.dlg.getByRole('button', { name: 'Thêm mã đích' })
  await add.click(); await chiefM.choose(pick(chiefM, 0), CD, 'Đường tinh luyện'); await chiefM.dlg.getByLabel('Số lượng mã đích 2').fill('20')
  await add.click(); await chiefM.p.waitForTimeout(150); const half = await saveBtn(chiefM).isDisabled(); await chiefM.choose(pick(chiefM, 0), CS, 'Muối tinh'); await chiefM.dlg.getByLabel('Số lượng mã đích 3').fill('5'); await chiefM.p.waitForTimeout(200)
  await chiefM.shot('1c-nhieu-ma-dich-360'); await chiefM.dlg.getByTestId('ratio-sample').scrollIntoViewIfNeeded(); await chiefM.shot('1d-nhieu-ma-dich-360-mau')
  const fit = await chiefM.dlg.evaluate(e => [...e.querySelectorAll('*')].every(x => x.getBoundingClientRect().right <= innerWidth + 1 || getComputedStyle(x).position === 'fixed') && (g => g.scrollWidth <= g.clientWidth + 1)(e.querySelector('[data-testid=ratio-sample]'))), s3 = await sampleOf(chiefM)
  await chiefM.dlg.getByRole('button', { name: 'Bỏ mã đích 3' }).click(); await saveBtn(chiefM).click(); await chiefM.p.waitForTimeout(1100); await chief.p.waitForTimeout(300); await toRatio(chief); await chief.shot('1e-mot-ra-nhieu')
  const rowD = await txt(line(chief, `ALL:${CN}:${CD}`)), n2 = await chief.p.locator('[data-ratio-row]').count(), btns = await chief.p.getByRole('button', { name: `Sửa cặp ${CN} → ${CG}, ${CD}` }).count()
  check('[1b] Một mã gốc ra nhiều mã đích (điện thoại 360): thêm mã đích thứ hai, thứ ba; còn ô trống thì nút Lưu khoá; bảng thử có đủ các mã; bỏ một mã rồi lưu ⇒ bảng ghi một mã gốc, hai mã đích, một cụm nút',
    one === 0 && half && fit && /90000202 0,02 KG 20 KG 40 KG/.test(s3) && /90000203 0,005 KG 5 KG 10 KG/.test(s3) && /1 KG → 0,02 KG/.test(rowD) && !rowD.includes(CN) && n2 === shared0 + 2 && btns === 1, `bỏ=${one} khoá=${half} vừa=${fit} mẫu="${s3}" dòng="${rowD}" ${n2} ${btns}`)

  // ── [2] QA chế biến lập mẻ: app chỉ gợi ý, QA bấm chọn thì mới dùng ──
  const openForm = async (w, code, name, tank, planned) => {
    await w.go('/wms/production'); await w.p.getByRole('button', { name: /Lập mẻ/ }).first().click(); await w.p.waitForTimeout(500)
    await w.choose(w.dlg.getByTestId('batch-material').locator('button').first(), code, name); await w.p.waitForTimeout(700)
    await w.choose(w.dlg.locator('button', { hasText: /Chọn bồn|Thêm bồn/ }).first(), tank, tank)
    await w.dlg.locator('button', { hasText: 'Chọn ca' }).first().click(); await w.p.waitForTimeout(300); await w.p.getByText('Ca 1', { exact: true }).last().click(); await w.p.waitForTimeout(200)
    await w.dlg.getByLabel('Chu kỳ').fill('5'); await w.dlg.getByLabel('Lượng kế hoạch').fill(planned); await w.p.waitForTimeout(500)
  }
  await openForm(qa, CB, 'BTP sữa chua uống', 'T01', '8000')
  const val = async (w, c) => await w.qty(c).inputValue(), type = async (w, c, v) => { await w.qty(c).fill(v); await w.p.waitForTimeout(150) }
  const lapMe = w => w.dlg.getByRole('button', { name: 'Lập mẻ', exact: true }), many = w => w.dlg.getByRole('button', { name: /^(Dùng số tỷ lệ|Lấy hết số tỷ lệ) cho/ }), takeOn = (w, c) => w.hint(c).getByRole('button', { name: /^Lấy số tỷ lệ/ })
  const keys = async (w, c, v) => { await w.qty(c).fill(''); await w.qty(c).focus(); await w.p.keyboard.type(v, { delay: 40 }); await w.p.waitForTimeout(150); return [await val(w, c), await w.qty(c).evaluate(e => e === document.activeElement)].join(':') }   // gõ từng phím: bảng vẽ lại giữa chừng thì ô mất con trỏ, số bị cụt
  const g0 = await val(qa, CG), k1 = await keys(qa, CN, '1000'), g1 = [await val(qa, CG), await qa.hintTxt(CG), await val(qa, CD), await qa.hintTxt(CD)]; await type(qa, CS, '7'); const lock1 = await lapMe(qa).isDisabled(), all0 = (await many(qa).innerText()).trim(); await qa.qty(CN).scrollIntoViewIfNeeded(); await qa.shot('2a-go-1000')
  await type(qa, CN, '2000'); const g2 = [await val(qa, CG), await qa.hintTxt(CG)]
  await takeOn(qa, CG).click(); await qa.p.waitForTimeout(150); const g2b = [await val(qa, CG), await val(qa, CD), await many(qa).count(), await lapMe(qa).isDisabled()]; await qa.shot('2a-da-chon-mot-ma')
  await type(qa, CG, ''); await many(qa).click(); await qa.p.waitForTimeout(150); const g2c = [await val(qa, CG), await val(qa, CD), await val(qa, CS), await lapMe(qa).isDisabled()]
  check('[2] QA chế biến gõ sữa nền 1000 ⇒ ô sữa bột gầy và đường VẪN TRỐNG, gợi ý 900 và 20 ngay cạnh, chưa lập mẻ được; gõ 2000 ⇒ gợi ý 1.800; bấm "Số tỷ lệ" ⇒ đúng ô đó có 1800, ô kia vẫn trống; "Dùng số tỷ lệ cho 2 mã còn trống" ⇒ cả hai có số, lập mẻ được',
    g0 === '' && k1 === '1000:true' && g1.join('|') === '|900 Số tỷ lệ||20 Số tỷ lệ' && lock1 && all0 === 'Dùng số tỷ lệ cho 2 mã còn trống' && g2.join('|') === '|1.800 Số tỷ lệ' && g2b.join('|') === '1800||0|true' && g2c.join('|') === '1800|40|7|false', `trước="${g0}" gõ=${k1} 1000→${g1.join('|')} khoá=${lock1} "${all0}" 2000→${g2.join('|')} chọn=${g2b.join('|')} hết=${g2c.join('|')}`)

  await type(qa, CG, '880'); const nen = await val(qa, CN), h1 = await qa.hintTxt(CG)
  await type(qa, CN, '3000'); const g3 = await val(qa, CG), h2 = await qa.hintTxt(CG); await qa.shot('2b-sua-tay-880')
  await type(qa, CD, ''); const noAll = await many(qa).count(); await takeOn(qa, CD).click(); await qa.p.waitForTimeout(150); const dDuong = await val(qa, CD)   // một ô trống + một ô tự gõ 880: không có nút chung, bấm từng dòng không đụng 880
  await takeOn(qa, CG).click(); await qa.p.waitForTimeout(150); const g4 = await val(qa, CG), btnLeft = await qa.hint(CG).locator('button').count()
  await type(qa, CN, '3100'); const g5 = await val(qa, CG); await type(qa, CN, '3000')
  check('[3] Tự gõ 880: sữa nền đứng yên; đổi sữa nền 3000 ⇒ vẫn 880, nhắc 2.700; bấm nút "Số tỷ lệ" ⇒ 2700 rồi đi theo tỷ lệ (3100 ⇒ 2790)',
    nen === '2000' && h1 === '1.800 Số tỷ lệ' && g3 === '880' && h2 === '2.700 Số tỷ lệ' && g4 === '2700' && btnLeft === 0 && g5 === '2790' && noAll === 0 && dDuong === '60', `chung=${noAll} đường=${dDuong} nền=${nen} nhắc=${h1}/${h2} giữ=${g3} lấy lại=${g4} tiếp=${g5}`)

  await lapMe(qa).click(); await qa.p.waitForTimeout(1500)
  const reqOf = async id => Object.fromEntries((await restAll('batch_requirement', `select=material_id,qty_required&batch_id=eq.${id}`)).map(r => [r.material_id, num(r.qty_required)]))
  const [b] = await restAll('production_batch', `select=id&warehouse_id=eq.${WC}`), q1 = b ? await reqOf(b.id) : {}
  check('[4] Lưu mẻ: phiếu mang đúng số đang ở ô (3000 · 2700 · 60 · 7)', q1[NEN] === 3000 && q1[GAY] === 2700 && q1[DUONG] === 60 && q1[MUOI] === 7, JSON.stringify(q1))

  // ── [5] Sửa số lượng NVL của mẻ đã lập ──
  const openEdit = async (w = qa) => {
    await w.go(`/wms/production/${b.id}`)
    const direct = w.p.getByRole('button', { name: 'Sửa số lượng NVL' })
    if (!(await direct.first().isVisible().catch(() => false))) await w.p.locator('button[aria-label*="hao tác"]:visible').first().click()
    await w.p.getByText('Sửa số lượng NVL', { exact: true }).last().click(); await w.p.waitForTimeout(700)
  }
  await openEdit(); const e0 = [await val(qa, CN), await val(qa, CG)]
  await type(qa, CN, '1000'); const e1 = await val(qa, CG); await qa.dlg.getByPlaceholder(/VD: Phiếu chế biến/).fill('Phiếu giấy sửa sữa nền còn 1000'); await qa.shot('5a-sua-so-luong')
  await qa.dlg.getByRole('button', { name: 'Lưu số lượng' }).click(); await qa.p.waitForTimeout(1200); const q2 = await reqOf(b.id)
  check('[5] "Sửa số lượng NVL": mở ra đúng số đã lưu; đổi sữa nền 1000 ⇒ sữa bột gầy 900, lưu được', e0.join() === '3000,2700' && e1 === '900' && q2[NEN] === 1000 && q2[GAY] === 900, `mở=${e0} đổi=${e1} lưu=${JSON.stringify(q2)}`)

  const pair = await restAll('production_material_ratio', `select=id&warehouse_id=is.null&source_id=eq.${NEN}`)
  await api('/wms/production/material-ratios', 'PUT', { ids: pair.map(x => x.id), source_id: NEN, source_qty: 1000, targets: [{ target_id: GAY, target_qty: 950 }, { target_id: DUONG, target_qty: 20 }] })
  await openEdit(); const o = [await val(qa, CN), await val(qa, CG)], oh = await qa.hintTxt(CG), oLock = await qa.dlg.getByRole('button', { name: 'Lưu số lượng' }).isDisabled(); await qa.shot('5b-me-cu-cap-da-doi')
  check('[6] Sửa cặp thành 950 ⇒ mẻ cũ GIỮ 900 (chỉ gợi ý 950), chưa sửa gì thì nút Lưu khoá', o.join() === '1000,900' && oh === '950 Số tỷ lệ' && oLock, `số=${o} nhắc=${oh} khoá=${oLock}`)

  // ── [6a] NHẮC NGAY TRÊN DÒNG (28/12: phiếu B12310001B67 số lệch mà không chỗ nào nói; cùng ngày: "để dòng nhắc như vậy không hợp lý, trên đt nó sẽ chiếm chỗ") ──
  const why = w => w.dlg.getByPlaceholder(/VD: Phiếu chế biến/), ntxt = async l => (await l.innerText().catch(() => '')).replace(/\s+/g, ' ').trim(), miss = l => l.locator(`[data-ratio-missing="${CD}"]:visible`), addBtn = l => miss(l).getByRole('button', { name: `Thêm ${CD} vào phiếu` })
  const all1 = await many(qa).count()   // lệch một mã thì nút trên dòng là đủ
  await takeOn(qa, CG).click(); await qa.p.waitForTimeout(200); const f2 = [await val(qa, CG), await qa.dlg.locator('[data-ratio] button').count(), await qa.dlg.getByLabel(/^Số lượng /).evaluateAll(l => l.map(e => e.value).join('/')), await why(qa).inputValue()]
  await type(qa, CG, '900'); await type(qa, CD, '11'); const all2 = await ntxt(many(qa)); await qa.shot('5c-hai-ma-lech'); await many(qa).click(); await qa.p.waitForTimeout(200); const f5 = [await val(qa, CG), await val(qa, CD), await many(qa).count()]
  await qa.dlg.getByRole('button', { name: `Bỏ ${CD}` }).click(); await qa.p.waitForTimeout(200); const f3 = await ntxt(miss(qa.dlg)); await qa.shot('5c-form-ma-chua-co')
  await type(qa, CN, ''); const gone = await miss(qa.dlg).count(), k2 = await keys(qa, CN, '1000')   // dòng "chưa có trong phiếu" hiện / mất trong lúc gõ
  await addBtn(qa.dlg).click(); await qa.p.waitForTimeout(200); const f4 = [await val(qa, CD), await miss(qa.dlg).count()]
  check('[6a] Form: bấm "Số tỷ lệ" trên dòng thay 900 bằng 950, mã khác đứng yên, lý do tự điền; hai mã lệch thì có "Lấy hết số tỷ lệ"; bỏ một mã đích ⇒ dòng mờ cuối bảng "chưa có trong phiếu" 20, hiện / mất lúc đang gõ mà ô không mất con trỏ; bấm Thêm ⇒ dòng có sẵn 20',
    all1 === 0 && f2.join() === '950,0,1000/950/20/7,Lấy số theo tỷ lệ' && all2 === 'Lấy hết số tỷ lệ cho 2 mã đang lệch' && f5.join() === '950,20,0' && /chưa có trong phiếu/.test(f3) && /Thêm 20/.test(f3) && gone === 0 && k2 === '1000:true' && f4.join() === '20,0', `${f2} · "${all2}" ${f5} · "${f3}" mất=${gone} gõ=${k2} → ${f4}`)
  await restWrite('batch_requirement', 'DELETE', `batch_id=eq.${b.id}&material_id=eq.${DUONG}`)   // phiếu cũ không có mã đích thứ hai
  await Promise.all([qa.go(`/wms/production/${b.id}`), chiefM.go(`/wms/production/${b.id}`), mix.go(`/wms/production/${b.id}`)]); await Promise.all([qa.shot('5d-trang-phieu'), chiefM.shot('5e-trang-phieu-360'), mix.shot('5f-tron-khong-thay')])
  const chip = w => w.p.getByTestId('ratio-off'), cell = w => w.p.locator(`[data-board-ratio="${CG}"]:visible`), rowsOf = w => w.p.locator('[data-board-row]:visible').count()
  // không khối nào chen giữa dòng tiêu đề và bảng; tiêu đề vẫn một hàng; dòng lệch không cao hơn dòng thường
  const all = w => w.p.getByTestId('ratio-take-all'), mark = w => w.p.locator('[data-off-qty]:visible')
  const lay = w => all(w).evaluate((e, code) => { const bar = e.closest('.bg-slate-100'); let n = bar.nextElementSibling; while (n && !n.offsetHeight) n = n.nextElementSibling
    const rows = [...document.querySelectorAll('[data-board-row]')].filter(r => r.offsetHeight), off = rows.find(r => r.querySelector(`[data-board-ratio="${code}"]`)), plain = rows.find(r => r !== off)
    return [!!n?.querySelector('[data-board-row]'), bar.offsetHeight <= 40, bar.scrollWidth <= bar.clientWidth, Math.abs(off.offsetHeight - plain.offsetHeight) <= 6].join('/') }, CG)
  const cl = [await ntxt(cell(qa)), await ntxt(cell(chiefM))], ch = [await ntxt(chip(qa)), await chip(chiefM).isVisible(), await ntxt(all(qa)), await ntxt(all(chiefM)), ...(await Promise.all([qa, chiefM].map(async w => `${await mark(w).count()}:${await ntxt(mark(w))}`)))], ms = [await ntxt(miss(qa.p)), await ntxt(miss(chiefM.p))], ly = [await lay(qa), await lay(chiefM)], over = await chiefM.p.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  const tblOver = await qa.p.locator('table:visible').first().evaluate(t => { let e = t; while (e && !/auto|scroll/.test(getComputedStyle(e).overflowX)) e = e.parentElement; return e ? e.scrollWidth - e.clientWidth : 0 })   // thêm cột mà bảng vẫn vừa màn 1280
  const blindMix = [await chip(mix).count() + await all(mix).count(), await mix.p.locator('[data-board-ratio],[data-ratio-missing],[data-off-qty]').count(), (await mix.p.locator('body').innerText()).includes('Theo tỷ lệ')]
  const fl = []; for (const w of [qa]) { const a = await rowsOf(w); await chip(w).click(); await w.p.waitForTimeout(150); const m = [await rowsOf(w), await miss(w.p).count(), await ntxt(chip(w))]; await w.shot('5d-chi-ma-lech'); await chip(w).click(); await w.p.waitForTimeout(150); fl.push([a, ...m, await rowsOf(w)].join('/')) }
  check('[6d] Trang phiếu (1280 và 360): không khung nào chen giữa tiêu đề và bảng; số tỷ lệ + nút nằm trên dòng của mã, mã chưa có là dòng mờ cuối bảng; số CẦN đang lệch có dấu riêng, mã khác thì không; có nút "Lấy hết số tỷ lệ"; máy tính bấm nút đếm thì bảng chỉ còn mã lệch, bấm lại đủ mã; không tràn ngang; Công nhân trộn không thấy tỷ lệ',
    cl.join('|') === '950 Số tỷ lệ|Số tỷ lệ 950' && ch.join('|') === '2 mã lệch tỷ lệ|false|Lấy hết số tỷ lệ (1)|Lấy hết tỷ lệ (1)|1:900|1:900' && ms.every(t => t.includes(CD) && t.includes('chưa có trong phiếu') && t.includes('20') && t.includes('Thêm')) && ly.every(t => t === 'true/true/true/true') && fl.every(t => t === '3/1/1/Xem đủ 3 mã/3') && over <= 0 && tblOver <= 0 && blindMix.join() === '0,0,false', `ô=${cl.join('|')} đếm=${ch.join('|')} thiếu=${ms.join('|')} bố cục=${ly} lọc=${fl} tràn=${over}/${tblOver} trộn=${blindMix}`)
  // ── [6f] bấm "Số tỷ lệ" ở TRANG PHIẾU ⇒ hỏi xác nhận ⇒ ghi luôn, không mở form (user 28/12 tối: "ok là sửa luôn k mở detail nữa") ──
  const takeBtn = w => w.p.locator('[data-board-row]').getByRole('button', { name: `Lấy số tỷ lệ 950 cho ${CG}` }), saveQ = w => w.dlg.getByRole('button', { name: 'Lưu số lượng' }), press = async (w, n) => { await w.dlg.getByRole('button', { name: n, exact: true }).click(); await w.p.waitForTimeout(1300) }
  const reasonOf = async m => (await restAll('batch_requirement', `select=change_reason&batch_id=eq.${b.id}&material_id=eq.${m}`))[0]?.change_reason, sheet = w => w.p.getByText(/^Sửa số lượng NVL — mẻ/).count(), redraw = async () => { await Promise.all([qa.go(`/wms/production/${b.id}`), chiefM.go(`/wms/production/${b.id}`)]) }
  await takeBtn(chiefM).click(); await chiefM.p.waitForTimeout(300); const ask1 = await ntxt(chiefM.dlg), sh1 = await sheet(chiefM); await chiefM.shot('5g-xac-nhan-360')
  await press(chiefM, 'Hủy'); const q3 = await reqOf(b.id)
  await takeBtn(chiefM).click(); await chiefM.p.waitForTimeout(300); await press(chiefM, 'Đổi'); const q4 = await reqOf(b.id), after1 = [await chiefM.p.locator('[role=dialog]').count(), await mark(chiefM).count(), await all(chiefM).count(), await ntxt(chip(chiefM))]; await chiefM.shot('5g-da-doi-360')
  check('[6f] Trang phiếu 360: bấm "Số tỷ lệ" ⇒ hộp hỏi ghi rõ 900 → 950 KG, không mở form; Hủy ⇒ không đổi gì; Đổi ⇒ phiếu thành 950 ngay, mã khác giữ nguyên, có lý do, dấu lệch và nút lấy hết mất',
    ask1.includes(`Đổi ${CG} sang số tỷ lệ?`) && ask1.includes('900 → 950 KG') && sh1 === 0 && q3[GAY] === 900 && JSON.stringify([q4[NEN], q4[GAY], q4[MUOI], q4[DUONG] ?? null]) === '[1000,950,7,null]' && await reasonOf(GAY) === '900 → 950 · Lấy số theo tỷ lệ' && after1.join('|') === '0|0|0|1 lệch', `"${ask1}" form=${sh1} hủy=${q3[GAY]} ${JSON.stringify(q4)} sau=${after1.join('|')} "${await reasonOf(GAY)}"`)
  await qa.go(`/wms/production/${b.id}`); const only = await takeBtn(qa).count(); await addBtn(qa.p).click(); await qa.p.waitForTimeout(300); const ask2 = await ntxt(qa.dlg); await press(qa, 'Thêm'); const q5 = await reqOf(b.id), sh2 = await sheet(qa)
  check('[6g] Trang phiếu: mã còn thiếu bấm "Thêm" ⇒ hỏi xác nhận rồi thêm luôn với số 20, không mở form', only === 0 && ask2.includes(`Thêm ${CD} vào phiếu`) && /20 KG/.test(ask2) && q5[DUONG] === 20 && q5[GAY] === 950 && sh2 === 0 && await qa.p.locator(`[data-board-row="${DUONG}"]:visible`).count() === 1, `còn nút=${only} "${ask2}" ${JSON.stringify(q5)} form=${sh2}`)

  // ── [6h] một nút đổi hết · người khác vừa sửa thì dừng · đã cấp nhiều hơn số tỷ lệ thì giữ ──
  const setQ = (m, n) => restWrite('batch_requirement', 'PATCH', `batch_id=eq.${b.id}&material_id=eq.${m}`, { qty_required: n, updated_at: ts() })
  await Promise.all([setQ(GAY, 900), setQ(DUONG, 11)]); await redraw(); const n2x = [await ntxt(all(qa)), await ntxt(all(chiefM)), await mark(qa).count(), await mark(chiefM).count()]; await Promise.all([qa.shot('5i-lay-het'), chiefM.shot('5i-lay-het-360')])
  await all(qa).click(); await qa.p.waitForTimeout(300); const ask3 = await ntxt(qa.dlg); await qa.shot('5i-xac-nhan-lay-het'); await setQ(MUOI, 9); await press(qa, 'Đổi'); const q6 = await reqOf(b.id), stop = await qa.p.getByText('Phiếu vừa được người khác sửa').count()
  await all(qa).click(); await qa.p.waitForTimeout(300); await press(qa, 'Đổi'); const q7 = await reqOf(b.id), after2 = [await qa.p.getByText('Phiếu vừa được người khác sửa').count(), await mark(qa).count(), await all(qa).count(), await chip(qa).count()]
  check('[6h] "Lấy hết số tỷ lệ (2)" (1280 và 360): hộp hỏi liệt kê cả hai mã; đang hỏi mà người khác sửa muối 7 → 9 ⇒ dừng và nói ra, không đè; bấm lại ⇒ cả hai mã đổi một lượt, muối vẫn 9, hết dấu lệch',
    n2x.join('|') === 'Lấy hết số tỷ lệ (2)|Lấy hết tỷ lệ (2)|2|2' && /Đổi 2 mã sang số tỷ lệ/.test(ask3) && ask3.includes('900 → 950 KG') && ask3.includes('11 → 20 KG') && stop === 1 && q6[GAY] === 900 && q6[DUONG] === 11 && q6[MUOI] === 9 && q7[GAY] === 950 && q7[DUONG] === 20 && q7[MUOI] === 9 && q7[NEN] === 1000 && after2.join() === '0,0,0,0', `${n2x.join('|')} "${ask3}" dừng=${stop} ${JSON.stringify(q6)} → ${JSON.stringify(q7)} ${after2}`)
  await setQ(MUOI, 7); await setQ(GAY, 1200); await chiefM.p.route(`**/production/batches/${b.id}`, async r => { const res = await r.fetch(), j = await res.json().catch(() => null); for (const x of j?.data?.board ?? []) if (x.material_code === CG) x.consumed = 1100; await r.fulfill({ response: res, json: j }) })
  await chiefM.go(`/wms/production/${b.id}`); await takeBtn(chiefM).click(); await chiefM.p.waitForTimeout(300); const ask4 = await ntxt(chiefM.dlg), btn4 = await chiefM.dlg.getByRole('button', { name: 'Đổi', exact: true }).count(); await chiefM.shot('5j-da-cap-nhieu-hon-360'); await press(chiefM, 'Đã hiểu'); await chiefM.p.unrouteAll({ behavior: 'wait' })
  check('[6i] Đã cấp 1.100 mà số tỷ lệ là 950 ⇒ nói rõ vì sao không đổi, không có nút Đổi', /Chưa đổi sang số tỷ lệ được/.test(ask4) && /đã cấp 1\.100, nhiều hơn số tỷ lệ 950 KG/.test(ask4) && btn4 === 0 && (await reqOf(b.id))[GAY] === 1200, `"${ask4}" nút=${btn4}`)
  await setQ(GAY, 900)
  // ── [6j] form "Sửa số lượng NVL" ở điện thoại 360 ──
  const seen = w => w.qty(CG).evaluate(e => { const a = e.getBoundingClientRect(); return [a.left + 3, a.right - 3].every(x => document.elementFromPoint(x, a.top + a.height / 2) === e) })   // cả hai mép ô không bị cột ghim che
  await openEdit(chiefM); const f0 = [await val(chiefM, CG), await saveQ(chiefM).isDisabled(), await seen(chiefM)], vis = await takeOn(chiefM, CG).evaluate(e => { const r = e.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('button') === e }); await chiefM.shot('5h-nut-trong-form-360')
  await takeOn(chiefM, CG).click(); await chiefM.p.waitForTimeout(200); const t1 = [await val(chiefM, CG), await why(chiefM).inputValue(), await saveQ(chiefM).isDisabled()]
  await type(chiefM, CS, '8'); const t2 = [await why(chiefM).inputValue(), await saveQ(chiefM).isDisabled()]; await type(chiefM, CS, '7'); const t3 = await why(chiefM).inputValue(); await saveQ(chiefM).click(); await chiefM.p.waitForTimeout(1300); const q8 = await reqOf(b.id)
  check('[6j] Form ở điện thoại 360: mở ra giữ 900, thấy trọn ô số không phải cuộn ngang, nút "Số tỷ lệ" ngay dưới ô; bấm ⇒ 950, lý do tự điền; sửa thêm mã khác thì phải tự gõ lý do; lưu được',
    f0.join() === '900,true,true' && vis && t1.join() === '950,Lấy số theo tỷ lệ,false' && t2.join() === ',true' && t3 === 'Lấy số theo tỷ lệ' && q8[GAY] === 950 && q8[MUOI] === 7, `mở=${f0} nút=${vis} ${t1} ${t2} / ${t3} ${JSON.stringify(q8)}`)
  await qa.go(`/wms/production/${b.id}`); const calm = [await chip(qa).count() + await miss(qa.p).count(), await ntxt(cell(qa))]
  check('[6e] Sửa phiếu về đúng tỷ lệ ⇒ nút đếm và nút trên dòng mất, cột "Theo tỷ lệ" vẫn hiện 950', calm.join() === '0,950', calm.join())

  // ── [6b] khai RIÊNG cho kho: Phó phòng QA của một kho vào thẳng kho mình, thấy dòng chung, khai riêng từ dòng đó ──
  await toRatio(boss); const lvB = await lvOf(boss), sharedRow = await txt(line(boss, `ALL:${CN}:${CG}`)), noEdit = await boss.p.getByRole('button', { name: new RegExp(`^(Sửa|Xóa) cặp ${CN}`) }).count()
  await boss.p.getByRole('button', { name: `Khai riêng cặp ${CN} → ${CG}, ${CD}` }).click(); await boss.p.waitForTimeout(500)
  const pre = [await boss.dlg.getByLabel('Số lượng mã đích 1').inputValue(), await boss.dlg.getByLabel('Số lượng mã đích 2').inputValue()], dlgTxt = await boss.dlg.innerText()
  await boss.dlg.getByRole('button', { name: 'Bỏ mã đích 2' }).click(); await boss.dlg.getByLabel('Số lượng mã đích').fill('800'); await boss.shot('6a-khai-rieng'); await saveBtn(boss).click(); await boss.p.waitForTimeout(1100); await boss.shot('6b-kho-co-dong-rieng')
  const lines = await boss.p.locator('[data-ratio-row]').evaluateAll(l => l.map(e => `${e.dataset.ratioLevel}:${e.dataset.ratioRow}:${e.dataset.overridden ?? ''}`)), mineRows = lines.filter(x => x.includes(`:${CN}:`))
  await openForm(qa, CB, 'BTP sữa chua uống', 'T02', '8000'); await type(qa, CN, '1000'); const kho = [await val(qa, CG), await qa.hintTxt(CG), await val(qa, CD), await qa.hintTxt(CD)]; await qa.p.keyboard.press('Escape'); await qa.p.waitForTimeout(300); await qa.p.getByRole('button', { name: /Bỏ|Đóng form|Không lưu/ }).last().click().catch(() => {}); await qa.p.waitForTimeout(300)
  check('[6b] Khai riêng cho kho: người của kho thấy dòng chung (không sửa, không xóa được), bấm "Khai riêng" thì form điền sẵn số chung; lưu 800 cho một mã đích ⇒ dòng chung của mã đó gạch mờ, mã đích kia vẫn theo chung; mẻ của kho gợi ý 800 và 20',
    lvB === WC && /0,95 KG/.test(sharedRow) && /Dùng chung/.test(sharedRow) && noEdit === 0 && pre.join() === '950,20' && dlgTxt.includes('Riêng: Kho chế biến thử tỷ lệ') && mineRows.join(' ') === `warehouse:ALL:${CN}:${CG}: shared:ALL:${CN}:${CG}:true shared:ALL:${CN}:${CD}:` && kho.join('|') === '|800 Số tỷ lệ||20 Số tỷ lệ', `${lvB} "${sharedRow}" ${noEdit} ${pre} ${mineRows.join(' ')} mẻ=${kho}`)

  // ── [7] riêng một mã thắng chung · mẻ của chính mã gốc (điện thoại) ──
  await api('/wms/production/material-ratios', 'POST', { warehouse_id: WC, btp_id: MB, source_id: NEN, source_qty: 1000, targets: [{ target_id: GAY, target_qty: 850 }] })
  await Promise.all([openForm(qa, CB, 'BTP sữa chua uống', 'T02', '8000'), openForm(qaM, CN, 'BTP sữa nền', 'T03', '1000')])
  await type(qa, CN, '1000'); const own = `${await val(qa, CG)}|${await qa.hintTxt(CG)}`; await qa.shot('7a-rieng-mot-ma')
  const selfQ = `${await val(qaM, CG)}|${await qaM.hintTxt(CG)}`; await takeOn(qaM, CG).scrollIntoViewIfNeeded(); await qaM.shot('7b-goi-y-390'); await takeOn(qaM, CG).click(); await qaM.dlg.getByLabel('Lượng kế hoạch').fill('2000'); await qaM.p.waitForTimeout(200); const selfQ2 = await val(qaM, CG)
  await type(qaM, CG, '1700'); await qaM.hint(CG).scrollIntoViewIfNeeded(); await qaM.p.waitForTimeout(200); await qaM.shot('7b-dien-thoai')
  const flat = await qaM.dlg.locator('table:visible').first().evaluate(t => { let e = t; while (e && !/auto|scroll/.test(getComputedStyle(e).overflowX)) e = e.parentElement; return e ? e.scrollWidth - e.clientWidth : 0 })
  await qaM.p.setViewportSize({ width: 280, height: 800 }); await qaM.p.waitForTimeout(250)   // màn 390 nay vừa đủ, không còn gì để cuộn; bóp hẹp để thử cột ghim
  // điện thoại: cuộn ngang hết cỡ thì MÃ vẫn đứng trong khung (28/12 — trước chỉ ghim STT, mã trôi mất, dễ gõ nhầm dòng)
  const pin = await qaM.dlg.getByTestId('mat-code').first().evaluate(td => {
    const box = td.closest('.overflow-x-auto'), sc = [box, ...box.querySelectorAll('*')].find(e => e.scrollWidth > e.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(e).overflowX)) ?? box
    sc.scrollLeft = 9999; const a = td.getBoundingClientRect(), b = box.getBoundingClientRect()
    return { moved: Math.round(sc.scrollLeft), left: Math.round(a.left - b.left), cut: td.scrollWidth > td.clientWidth + 1 }
  }); await qaM.shot('7c-dien-thoai-cuon-ngang')
  await qaM.p.setViewportSize({ width: 390, height: 800 }); await qaM.p.waitForTimeout(250)
  check('[7b] Điện thoại 390: thấy đủ mã, ô số, nút tỷ lệ mà không phải cuộn ngang; màn hẹp hơn phải cuộn thì cột mã đứng yên ở mép trái, không bị cắt', flat <= 0 && pin.moved > 0 && pin.left >= 0 && pin.left <= 2 && !pin.cut, `thừa=${flat} ${JSON.stringify(pin)}`)
  const selfH = await qaM.hintTxt(CG), wide = await qaM.p.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  check('[7] Mã có dòng RIÊNG 850 ⇒ gợi ý 850 (thắng dòng riêng kho 800 và dòng chung 950); mẻ của chính sữa nền ⇒ gợi ý theo lượng mẻ (1000 ⇒ 800), chọn rồi đổi lượng mẻ 2000 ⇒ 1600 trên điện thoại 390, trang không tràn ngang',
    own === '|850 Số tỷ lệ' && selfQ === '|Số tỷ lệ 800' && selfQ2 === '1600' && selfH === 'Số tỷ lệ 1.600' && wide <= 0, `riêng=${own} chính nó=${selfQ}/${selfQ2} nhắc=${selfH} tràn=${wide}`)

  // ── [8] người khác · chế độ kho khác ──
  await Promise.all([mix.go('/wms/production/settings'), restWrite('Warehouse', 'PATCH', `id=eq.${WC}`, { mes_norm_mode: 'LIST', updated_at: ts() })]); await mix.p.waitForTimeout(400); await mix.shot('8a-tron-cai-dat')
  const mixTab = await mix.p.getByRole('button', { name: 'Cặp tỷ lệ', exact: true }).count(), mixIn = await mix.p.getByRole('button', { name: 'Quy trình theo mã', exact: true }).count()
  await toRatio(boss); await boss.shot('8b-kho-chua-dung')
  const warn1 = await boss.p.getByTestId('ratio-mode-warn').count(), ownRows = () => boss.p.locator('[data-ratio-row][data-ratio-level=warehouse]').count(), rows = await ownRows()
  check('[8] Công nhân trộn không có tab Cặp tỷ lệ; kho không ở "QA nhập số" ⇒ màn khai nói rõ chưa dùng tới', mixTab === 0 && mixIn === 1 && warn1 === 1 && rows === 2, `trộn=${mixTab}/${mixIn} nhắc=${warn1} dòng=${rows}`)
  await boss.p.getByRole('button', { name: `Xóa cặp ${CN} → ${CG}`, exact: true }).first().click(); await boss.p.waitForTimeout(300); await boss.p.getByRole('button', { name: 'Xóa', exact: true }).last().click(); await boss.p.waitForTimeout(900)
  const back = await line(boss, `ALL:${CN}:${CG}`).evaluateAll(l => l.map(e => `${e.dataset.ratioLevel}:${e.dataset.overridden ?? ''}`))
  check('[9] Xóa dòng riêng của kho: hỏi lại rồi mới xóa, dòng chung áp trở lại (hết gạch mờ), dòng riêng mã BTP còn nguyên', await ownRows() === 1 && back.join() === 'shared:', back.join())
  check('[10] Không lỗi trình duyệt', errs.length === 0, errs.slice(0, 4).join(' | '))
} finally { await browser.close(); await cleanup() }
const left = (await restAll('Warehouse', `select=id&id=in.(${WP},${WC})`)).length + (await restAll('Employee', 'select=id&email=like.qauir*')).length + (await restAll('Material', `select=id&id=in.(${MB},${NEN},${GAY},${DUONG},${MUOI})`)).length + (await restAll('production_material_ratio', `select=id&source_id=in.(${NEN},${GAY},${DUONG},${MUOI})`)).length
check('[11] Dọn 0 sót', left === 0, String(left))
finish('UI-MES-RATIO')
