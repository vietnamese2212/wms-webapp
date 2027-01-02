// BÁO SỚM · HỎI LẠI trên trình duyệt thật, chức danh thật "Giám sát kho NVL" (03/01/2027), cỡ 1280 và 390:
// [A] nạp bồn vượt kế hoạch (form + trang mẻ, chỉ báo) · [B] chuyển bồn chọn bồn đang chứa mã khác ⇒ đỏ ngay · [C] điều chỉnh tồn trùng ⇒ hỏi ·
// [D] Giám sát vận hành hiện số gần nhất trong lúc chờ số mới. Tự dựng kho QAUIW, dọn 0 sót.
// Chạy: node scripts/localdb/qa.mjs ui-early-warn.mjs (cần backend + frontend tại máy). SHOTS=<thư mục> để lưu ảnh.
import { createRequire } from 'module'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { login, api, check, finish, restAll, restWrite, BASE } from './lib.mjs'
import { hideDevtools } from './ui-hide-devtools.mjs'
if (process.env.QA_LOCALDB !== '1') { console.log('⏭  chỉ chạy tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
const { chromium } = createRequire(join(process.env.PLAYWRIGHT_DIR || 'E:/All App/CLAUDECODE/bravo-misa-sync', 'x.js'))('playwright')
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const SHOTS = process.env.SHOTS, ts = () => new Date().toISOString(), today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const WP = 'aaaa0103-0000-4000-8000-00000000000a', WC = 'aaaa0103-0000-4000-8000-00000000000c', B1 = 'aaaa0103-0000-4000-8000-0000000000b1', B2 = 'aaaa0103-0000-4000-8000-0000000000b2', RM = 'aaaa0103-0000-4000-8000-0000000000d1', PAL = 'QAUIW-TEM-01'
async function cleanup() {
  const ids = async t => (await restAll(t, `select=id&warehouse_id=in.(${WP},${WC})`)).map(r => r.id).join(',')
  for (const e of await restAll('Employee', 'select=id&email=like.qauiw*')) { await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  const b = await ids('production_batch'), t = await ids('production_tank'), i = await ids('InventoryEntry')
  if (t) for (const x of ['tank_movement', 'tank_lot', 'tank_fill_void']) await restWrite(x, 'DELETE', `tank_id=in.(${t})`)
  if (b) { for (const x of ['batch_process_log', 'batch_requirement', 'production_batch_tank', 'production_batch_dev_line', 'production_batch_fact']) await restWrite(x, 'DELETE', `batch_id=in.(${b})`); await restWrite('production_batch', 'DELETE', `id=in.(${b})`) }
  if (i) await restWrite('InventoryAdjustmentLog', 'DELETE', `entry_id=in.(${i})`)
  await restWrite('InventoryEntry', 'DELETE', `warehouse_id=in.(${WP},${WC})`); await restWrite('production_recipe', 'DELETE', `material_id=in.(${B1},${B2})`)
  await restWrite('production_tank', 'DELETE', `warehouse_id=eq.${WC}`); await restWrite('Material', 'DELETE', `id=in.(${B1},${B2},${RM})`)
  await restWrite('warehouse_type_configs', 'DELETE', `warehouse_id=in.(${WC},${WP})`); await restWrite('Warehouse', 'DELETE', `id=eq.${WC}`); await restWrite('Warehouse', 'DELETE', `id=eq.${WP}`)
}
await login(); await cleanup()
const browser = await chromium.launch(), errs = [], must = (r, w) => { if (r.s >= 300) throw new Error(`${w}: ${r.s} ${r.j?.error?.message ?? ''}`); return r.j.data }
try {
  const W = (id, name, x) => restWrite('Warehouse', 'POST', null, { id, code: 'QAUIW' + id.slice(-1).toUpperCase(), name, warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, updated_at: ts(), ...x })
  await W(WP, 'Nhà máy thử báo sớm', { nmsx_code: 'Y' }); await W(WC, 'Kho chế biến thử báo sớm', { parent_warehouse_id: WP, mes_norm_mode: 'LIST', mes_flow_gate: false, production_qa_gate: 'OFF', mes_own_keys: ['mes_norm_mode', 'mes_flow_gate', 'production_qa_gate'] })
  for (const [id, code, name, unit, btp] of [[B1, '80000201', 'Dịch sữa chua uống', 'L', true], [B2, '80000202', 'Dịch sữa chua cam', 'L', true], [RM, '90000201', 'Đường tinh luyện', 'KG', false]])
    await restWrite('Material', 'POST', null, { id, material_code: code, material_description: name, short_name: name, base_unit: unit, is_semi_finished: btp, category: 'RM01', updated_at: ts() })
  for (const m of [B1, B2]) { const rid = randomUUID(); await restWrite('production_recipe', 'POST', null, { id: rid, material_id: m, name: 'Gốc', base_qty: 1000, is_active: true, is_default: true, updated_at: ts() })
    await restWrite('production_recipe_line', 'POST', null, { id: randomUUID(), recipe_id: rid, material_id: RM, qty: null, sort_order: 0, updated_at: ts() }) }
  await restWrite('InventoryEntry', 'POST', null, { id: randomUUID(), pallet_code: PAL, material_id: RM, warehouse_id: WC, cartons_imported: 500, cartons_remaining: 500, cartons_reserved: 0, status: 'IN_STOCK', production_date: '2026-11-01', expiry_date: '2028-01-01', import_date: today, updated_at: ts() })
  const tank = async c => must(await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: c, capacity: 5000, tank_type: 'ASEP' }), 'bồn'), T1 = await tank('T01'), T2 = await tank('T02'), T3 = await tank('T03')
  const batch = async (m, t, c) => must(await api('/wms/production/batches', 'POST', { warehouse_id: WC, material_id: m, prod_date: today, cycle: c, shift: 'Ca 1', planned_qty: 700, tank_ids: [t.id] }), 'mẻ')
  const fill = async (b, t, again) => must(await api(`/wms/production/tanks/${t.id}/fill`, 'POST', { batch_id: b.id, qty: 700, again }), 'nạp'), m1 = await batch(B1, T1, '1'), m2 = await batch(B2, T2, '2')
  await fill(m1, T1); await fill(m2, T2)
  const pw = 'Qa' + randomUUID().slice(0, 10) + '!', [jt] = await restAll('JobTitle', `select=id&name=eq.${encodeURIComponent('Giám sát kho NVL')}`)
  const person = async (n, name, w) => {
    const id = randomUUID(), email = `qauiw${n}@test.local`
    await restWrite('Employee', 'POST', '', { id, employee_code: `QAUIW${n}`, name, email, password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jt.id, warehouse_id: WC, warehouse_scope: 'ASSIGNED', updated_at: ts() })
    await restWrite('UserWarehouseAccess', 'POST', '', { id: randomUUID(), employee_id: id, warehouse_id: WC })
    const token = (await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: pw }) })).json()).data.token
    const user = (await (await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).json()).data.user
    const c = await browser.newContext({ viewport: { width: w, height: w < 600 ? 800 : 760 }, hasTouch: w < 600, serviceWorkers: 'block' })
    await c.addInitScript(a => { if (!localStorage.getItem('wms-auth')) localStorage.setItem('wms-auth', a) }, JSON.stringify({ state: { user, isAuthenticated: true, token, realtimeToken: null }, version: 0 }))
    await hideDevtools(c); const p = await c.newPage(); p.setDefaultTimeout(9000); p.on('pageerror', e => errs.push(String(e).slice(0, 140)))
    return { w, p, go: async u => { await p.goto(`${BASE}${u}`, { waitUntil: 'networkidle', timeout: 45_000 }); await p.waitForTimeout(300) }, shot: async f => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${f}-${w}.png` }) },
      over: () => p.evaluate(() => document.documentElement.scrollWidth - innerWidth) }
  }
  const pc = await person(1, 'Nguyễn Văn Hải', 1280), dt = await person(2, 'Trần Thị Mai', 390), dlgOf = u => u.p.locator('[role=dialog][data-state=open]').last()
  // bấm bồn lần đầu = xem đường đi của bồn, lần hai = mở chi tiết (màn sơ đồ); điện thoại có thể mở ngay lần đầu
  const openTank = async (u, code, act) => { await u.go('/wms/production/tanks'); const tile = u.p.locator(`[data-testid="tank-${code}"]:visible, [data-testid="tile-${code}"]:visible`).first(), btn = u.p.locator(`[data-testid="tank-detail"] [data-act="${act}"]:visible`).first()
    for (let i = 0; i < 2 && !(await btn.count()); i++) { await tile.click(); await u.p.waitForTimeout(600) }
    await btn.click(); await u.p.waitForTimeout(700) }
  const pick = async (u, box, t) => { await box.click(); await u.p.waitForTimeout(300); const o = u.p.getByText(t, { exact: true }).last(), row = await o.locator('xpath=..').innerText(); return { o, row } }

  for (const u of [pc, dt]) {
    // [B] chuyển bồn
    await openTank(u, 'T01', 'move'); const d = dlgOf(u), ok = d.getByRole('button', { name: 'Xác nhận' }), box = d.locator('button', { hasText: /Chọn bồn/ }).first()
    const k = await pick(u, box, 'T02'); await u.shot('B1-danh-sach-bon'); await k.o.click(); await u.p.waitForTimeout(300)
    const msg = await d.getByTestId('transfer-clash').innerText().catch(() => ''), lock = await ok.isDisabled(); await u.shot('B2-khac-ma')
    const k3 = await pick(u, d.locator('button', { hasText: 'T02' }).first(), 'T03'); await k3.o.click(); await u.p.waitForTimeout(300)
    check(`[B ${u.w}] chọn bồn đang chứa mã khác ⇒ báo đỏ ngay + khoá nút; bồn trống ⇒ hết báo, bấm được`, /đang chứa mã 80000202/.test(msg) && lock && /khác mã/.test(k.row) && !(await d.getByTestId('transfer-clash').count()) && await ok.isEnabled(), `${msg} · dòng chọn: ${k.row.replace(/\n/g, ' ')} · khoá ${lock}`)
    // [A] form nạp: mẻ đã nạp đủ mà nạp thêm
    await openTank(u, 'T01', 'fill'); const f = dlgOf(u), k1 = await pick(u, f.locator('button', { hasText: /Chọn mẻ/ }).first(), m1.batch_code); await k1.o.click(); await f.locator('input[inputmode="decimal"]').fill('700'); await u.p.waitForTimeout(250)
    const warn = await f.getByTestId('fill-over-plan').innerText().catch(() => ''); await u.shot('A1-form-nap')
    check(`[A ${u.w}] mẻ đã nạp đủ 700, nạp thêm 700 ⇒ form báo vượt nhưng KHÔNG khoá`, /Vượt kế hoạch 700 L/.test(warn) && await f.getByRole('button', { name: 'Xác nhận' }).isEnabled(), warn)
  }
  await pc.go(`/wms/production/${m1.id}`); const t0 = await pc.p.locator('body').innerText()
  await fill(m1, T1, true)
  for (const u of [pc, dt]) { await u.go(`/wms/production/${m1.id}`); const red = await u.p.locator('.text-red-300:visible').allInnerTexts(); await u.shot('A2-trang-me')
    check(`[A ${u.w}] trang mẻ: số đã nạp đỏ, ghi "vượt 700"`, red.some(x => /1\.400 · vượt 700/.test(x)) && !/vượt 700/.test(t0) && await u.over() <= 0, `${red} · tràn ${await u.over()}`) }

  // [C] điều chỉnh tồn: hai người, hai máy
  const adj = async u => { await u.go(`/wms/inventory`); const s = u.p.locator('input[placeholder^="Tìm"]:visible').first(); await s.fill(PAL); await u.p.waitForTimeout(1200); await u.p.getByText(PAL).locator('visible=true').first().click(); await u.p.waitForTimeout(600)
    const d = dlgOf(u); await d.getByRole('button', { name: 'Điều chỉnh tồn' }).click(); await d.locator('input').first().fill('-2'); return d }
  const d1 = await adj(pc), d2 = await adj(dt), left = async () => Number((await restAll('InventoryEntry', `select=cartons_remaining&pallet_code=eq.${PAL}`))[0].cartons_remaining)
  const go = async (u, d) => { await d.locator('button.flex-1').first().click(); await u.p.waitForTimeout(900) }
  await go(pc, d1); const q1 = await left(); await go(dt, d2); const ask = dt.p.getByText('Ghi thêm một lần nữa?'), asked = await ask.count() > 0, text = await dt.p.locator('body').innerText(); await dt.shot('C1-hoi-lai'); const q2 = await left()
  await dt.p.getByRole('button', { name: 'Không ghi' }).click(); await dt.p.waitForTimeout(700); await dt.shot('C2-khong-ghi'); const q3 = await left()
  check('[C] người sau nhập cùng số ⇒ hỏi, nói rõ ai vừa ghi; chọn Không ghi ⇒ tồn chỉ trừ một lần', q1 === 498 && asked && /Nguyễn Văn Hải vừa điều chỉnh/.test(text) && q2 === 498 && q3 === 498, `${q1}/${q2}/${q3} · hỏi=${asked}`)
  await go(dt, d2); await dt.p.getByRole('button', { name: 'Ghi thêm' }).click(); await dt.p.waitForTimeout(900)
  check('[C] chọn Ghi thêm ⇒ ghi được', await left() === 496, `còn ${await left()}`)

  // [D] Giám sát vận hành: lời gọi chính chậm 5 giây
  await pc.go('/wms/control-tower')
  for (const u of [pc, dt]) {
    await u.p.route(/\/api\/.*control-tower/, async r => { if (!r.request().url().includes('last=1')) await new Promise(s => setTimeout(s, 5000)); await r.continue().catch(() => {}) })
    const t = Date.now(); await u.p.goto(`${BASE}/wms/control-tower`, { waitUntil: 'domcontentloaded' }); await u.p.getByText('đang cập nhật…').locator('visible=true').first().waitFor({ timeout: 4800 }).catch(() => {})
    const ms = Date.now() - t, early = await u.p.getByText('đang cập nhật…').count() > 0 && !(await u.p.getByText('Đang tải số liệu…').count()); await u.p.waitForTimeout(300); await u.shot('D1-so-gan-nhat'); const over = await u.over()
    await u.p.getByText('đang cập nhật…').first().waitFor({ state: 'detached', timeout: 9000 }).catch(() => {})
    check(`[D ${u.w}] số mới chậm 5 giây ⇒ màn vẫn có số ngay, kèm giờ; số mới về thì bỏ nhãn`, early && over <= 0 && !(await u.p.getByText('đang cập nhật…').count()), `hiện sau ${ms} ms · tràn ${over}`)
  }
  check('không lỗi JavaScript trên các màn', !errs.length, errs.join(' | '))
} catch (e) { if (SHOTS) for (const [i, c] of browser.contexts().entries()) for (const p of c.pages()) await p.screenshot({ path: `${SHOTS}/loi-${i}.png` }).catch(() => {}); check('chạy hết gói', false, e.stack?.slice(0, 400)) } finally { await browser.close(); await cleanup() }
check('[dọn] không còn dữ liệu QAUIW', !(await restAll('Warehouse', `select=id&id=in.(${WP},${WC})`)).length && !(await restAll('Employee', 'select=id&email=like.qauiw*')).length)
finish('ui-early-warn')
