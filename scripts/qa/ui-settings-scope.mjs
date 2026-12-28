// NHÃN PHẠM VI ở mọi màn cài đặt (28/12/2026; user: "phải làm rõ cái nào là chung, cái nào là riêng… đồng bộ 1 cách làm").
// Quản lý kho toàn quốc (thấy nhiều kho, Kho = Tất cả) mở từng tab cài đặt ở 1280 và 360: có đúng MỘT nhãn, đứng đầu thanh công cụ, đúng loại,
// không tràn ngang · màn khai riêng từng kho thì bắt chọn kho, không tự lấy kho đầu danh sách · Cài đặt MES hai tầng: mở ra là bản Chung, chọn kho ở ô lọc
// "Cấu hình" thì khai riêng từng ô, ô không khai ghi "Theo chung (giá trị)" · Phó phòng QA chỉ có một kho chế biến, không sửa được bản Chung thì vào thẳng kho đó · quản lý chỉ được giao MỘT nhà máy (cùng chức danh): mục dùng chung còn xem, nhãn thêm "· chỉ xem", không còn nút sửa. Tự dựng hai kho chế biến, dọn 0 sót.
// Chạy: node scripts/localdb/qa.mjs ui-settings-scope.mjs (cần backend + frontend tại máy). SHOTS=<thư mục> để lưu ảnh.
import { createRequire } from 'module'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { login, check, finish, restAll, restWrite, BASE } from './lib.mjs'
import { hideDevtools } from './ui-hide-devtools.mjs'

if (process.env.QA_LOCALDB !== '1') { console.log('⏭  chỉ chạy tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
const { chromium } = createRequire(join(process.env.PLAYWRIGHT_DIR || 'E:/All App/CLAUDECODE/bravo-misa-sync', 'x.js'))('playwright')
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const SHOTS = process.env.SHOTS, ts = () => new Date().toISOString()
const WP = 'QAUIS_P', WC = 'QAUIS_C', WD = 'QAUIS_D', NAME_C = 'Chế biến thử nhãn A', mail = n => `qauis${n}@test.local`

async function cleanup() {
  for (const e of await restAll('Employee', 'select=id&email=like.qauis*')) { await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  await restWrite('warehouse_type_configs', 'DELETE', `warehouse_id=in.(${WC},${WD},${WP})`)
  for (const w of [WC, WD, WP]) await restWrite('Warehouse', 'DELETE', `id=eq.${w}`)
}
// [đường dẫn, chữ trên tab (null = trang không tab), nhãn mong đợi, bắt chọn kho?, loại của TỪNG nhóm khi tab trộn (mỗi nhóm một nhãn ở góc phải)]
const S = 'shared', W = 'warehouse'
const SCREENS = [
  ['/wms/settings', 'Kho', W], ['/wms/settings', 'Loại kho', W, true], ['/wms/settings', 'ĐK bảo quản', S], ['/wms/settings', 'Lý do trả hàng', S], ['/wms/settings', 'Đơn vị tính', S],
  ['/wms/settings', 'Khu vực', W, true], ['/wms/settings', 'Ca nhập', S], ['/wms/settings', 'QA', S], ['/wms/settings', 'Máy', W], ['/wms/settings', 'Hệ thống', S],
  ['/wms/production/settings', 'Vận hành', S], ['/wms/production/settings', 'Mẫu phiếu theo dõi', S], ['/wms/production/settings', 'Quy trình theo mã', S],
  ['/wms/production/settings', 'Cặp tỷ lệ', S], ['/wms/production/tanks', 'Quy trình bồn', S], ['/wms/production/recipes', null, S],
  ['/tms/settings', 'Loại xe', S], ['/tms/settings', 'Mã dòng xe', S], ['/tms/settings', 'Khung giờ', W, true], ['/tms/settings', 'ĐVVT / NCC', S], ['/tms/settings', 'Xe', S],
  ['/tms/freight', 'Bảng cước', W], ['/tms/freight', 'Phụ phí', W], ['/tms/freight', 'Phân tuyến ĐVVT', W],
  ['/hr/assignments', 'Layout', W, true], ['/hr/assignments', 'Quy tắc ca', S], ['/wms/slotting', 'Cài đặt', W, true], ['/wms/alerts', 'Cài đặt ngưỡng', S], ['/masterdata/customers', 'Kênh', S],
  ['/hr/kpi', 'Cấu hình', W, false, [W, S, S, W]],
]
const TEXT = { shared: 'Dùng chung mọi kho', warehouse: 'Riêng từng kho' }

await login(); await cleanup()
const browser = await chromium.launch(), errs = []
try {
  await restWrite('Warehouse', 'POST', null, { id: WP, code: 'QAUISP', name: 'Nhà máy thử nhãn', warehouse_type: 'CENTRAL', inventory_mode: 'QR', updated_at: ts() })
  for (const [id, code, name] of [[WC, 'QAUISC', NAME_C], [WD, 'QAUISD', 'Chế biến thử nhãn B']])
    await restWrite('Warehouse', 'POST', null, { id, code, name, warehouse_type: 'CENTRAL', inventory_mode: 'QR', parent_warehouse_id: WP, updated_at: ts() })
  await restWrite('warehouse_type_configs', 'POST', null, { id: randomUUID(), warehouse_id: WP, type_code: 'FG02', updated_at: ts() })
  const pw = 'Qa' + randomUUID().slice(0, 10) + '!'   // dùng một lần, không in
  const person = async (n, title, name, scope, whs) => {
    const [jt] = await restAll('JobTitle', `select=id&name=eq.${encodeURIComponent(title)}`); if (!jt) throw new Error(`DB tại máy thiếu chức danh ${title}`)
    const id = randomUUID()
    await restWrite('Employee', 'POST', '', { id, employee_code: `QAUIS${n}`, name, email: mail(n), password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jt.id, warehouse_id: whs[0], warehouse_scope: scope, allowed_categories: scope === 'ASSIGNED' ? ['FG02', 'RM01'] : null, updated_at: ts() })
    for (const w of whs) await restWrite('UserWarehouseAccess', 'POST', '', { id: randomUUID(), employee_id: id, warehouse_id: w })
    const token = (await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: mail(n), password: pw }) })).json()).data.token
    const user = (await (await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).json()).data.user
    return async w => {
      const c = await browser.newContext({ viewport: { width: w, height: w < 600 ? 800 : 760 }, hasTouch: w < 600, serviceWorkers: 'block' })
      await c.addInitScript(a => { if (!localStorage.getItem('wms-auth')) localStorage.setItem('wms-auth', a) }, JSON.stringify({ state: { user, isAuthenticated: true, token, realtimeToken: null }, version: 0 }))
      await hideDevtools(c); const p = await c.newPage(); p.setDefaultTimeout(9000); p.on('pageerror', e => errs.push(`${title} ${w}: ${String(e).slice(0, 140)}`)); return p
    }
  }
  const [boss, qa, solo] = [await person(1, 'Quản lý kho toàn quốc', 'Hoàng Minh', 'NATIONAL', [WP]), await person(2, 'Phó phòng QA', 'Vũ Lan', 'ASSIGNED', [WC]), await person(3, 'Quản lý kho toàn quốc', 'Đỗ Hải', 'ASSIGNED', [WP])]
  const shot = async (p, f) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${f}.png` }) }
  const openTab = async (p, path, tab) => {
    if (!p.url().endsWith(path)) { await p.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(900) }
    if (tab) { const t = p.locator('main button, [role=tab]').filter({ hasText: new RegExp(`^\\s*${tab.replace(/[/]/g, '\\/')}\\s*$`) }).first(); if (!(await t.waitFor({ timeout: 6000 }).then(() => true, () => false))) return false; await t.click() }
    await p.waitForTimeout(500); return true
  }
  // Nhãn đầu tiên đang hiện: loại, chữ, có đứng đầu hàng của nó không, có bị cắt không; trang có tràn ngang không
  const look = p => p.evaluate(() => {
    const vis = [...document.querySelectorAll('main [data-scope]')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 })
    const b = vis[0]; if (!b) return { n: 0 }
    const lead = b.parentElement.parentElement, row = lead.parentElement, r = b.getBoundingClientRect(), t = b.querySelector('.truncate')
    const same = [...row.children].filter(x => { const q = x.getBoundingClientRect(); return x !== lead && q.width > 0 && q.top < r.bottom - 2 && q.bottom > r.top + 2 })   // cùng hàng = chồng nhau theo chiều dọc
    return { n: vis.length, all: vis.map(e => e.dataset.scope).join(), scope: b.dataset.scope, text: t.textContent, first: same.every(x => x.getBoundingClientRect().left >= r.left), cut: t.scrollWidth > t.clientWidth + 1,
      inside: r.left >= 0 && r.right <= innerWidth, over: document.documentElement.scrollWidth - innerWidth, pick: !!document.querySelector('main [data-testid=pick-warehouse]') }
  })
  // chạy hai cỡ màn cùng lúc; mỗi cỡ hai trang chia đôi danh sách
  const sweep = async w => {
    const bad = [], paths = [...new Set(SCREENS.map(s => s[0]))], half = i => SCREENS.filter(s => paths.indexOf(s[0]) % 2 === i)
    await Promise.all([0, 1].map(async i => {
      const p = await boss(w)
      for (const [path, tab, scope, pick, groups] of half(i)) {
        const name = `${path}${tab ? ` › ${tab}` : ''}`
        try {
          if (!(await openTab(p, path, tab))) { bad.push(`${name}: không thấy tab`); continue }
          const l = await look(p); await shot(p, `${w}-${path.replace(/\W+/g, '_')}-${(tab ?? 'trang').replace(/[^\p{L}\d]+/gu, '_')}`)
          if (!l.n) { bad.push(`${name}: KHÔNG có nhãn`); continue }
          const e = [l.all !== (groups ?? [scope]).join() && `nhãn: ${l.all}`, l.scope !== scope && `loại ${l.scope}`, l.text !== TEXT[scope] && `chữ "${l.text}"`, !groups && !l.first && 'không đứng đầu hàng', l.cut && 'bị cắt', !l.inside && 'ngoài màn', l.over > 0 && `tràn ${l.over}px`, !!pick !== l.pick && (pick ? 'KHÔNG bắt chọn kho' : 'bắt chọn kho thừa')].filter(Boolean)
          if (e.length) bad.push(`${name}: ${e.join(', ')}`)
        } catch (x) { bad.push(`${name}: ${String(x).slice(0, 90)}`) }
      }
      await p.context().close()
    }))
    return bad
  }
  const [d, m] = await Promise.all([sweep(1280), sweep(360)])
  check(`[1] 1280: ${SCREENS.length} tab cài đặt đều có đúng một nhãn, đứng đầu thanh công cụ, đúng loại; mục riêng từng kho thì bắt chọn kho`, !d.length, d.join(' | '))
  check('[2] Điện thoại 360: như trên, nhãn không bị cắt, trang không tràn ngang', !m.length, m.join(' | '))

  // Mục dùng chung: cùng chức danh, người Toàn quốc có nút sửa, người chỉ được giao một nhà máy thì không (trừ ĐVVT / NCC và Xe)
  const OPEN = ['ĐVVT / NCC', 'Xe'], OWN = 'Mã dòng xe' /* người một kho mở thẳng BẢN RIÊNG của kho mình: vẫn sửa được, chỉ không thêm / xóa dòng xe */, SHARED = SCREENS.filter(s => s[2] === S)
  // nút sửa = theo chữ / tên nút, bút và thùng rác trong dòng bảng (nhiều nút không có tên), công tắc và ô nhập còn mở
  const editBtns = pg => pg.evaluate(() => {
    const on = b => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !b.disabled && !b.closest('fieldset[disabled]') && getComputedStyle(b).pointerEvents !== 'none' }, all = s => [...document.querySelectorAll('main ' + s)].filter(on)
    const named = all('button').map(b => (b.innerText || b.title || b.getAttribute('aria-label') || '').trim()).filter(t => /^(Thêm|Tạo|Lưu|Nhập Excel|Sửa|Xóa|Cập nhật|Dừng dùng|Ngừng)/.test(t) && !/^(Lưu bộ lọc|Thêm lọc|Xóa tất cả)/.test(t))
    const icons = all('td button').filter(b => b.querySelector('[class*=lucide-pen],[class*=lucide-trash],[class*=lucide-square-pen]')).map(() => 'nút bút / thùng rác')
    const fields = [...all('[role=switch]'), ...all('input, textarea').filter(i => i.type !== 'search' && !/^(Tìm|Lọc|Quét)/.test(i.placeholder) && !i.closest('th'))].map(i => `ô đang mở ${i.getAttribute('aria-label') || i.placeholder || i.type || ''}`)
    return [...new Set([...named, ...icons, ...fields])]
  })
  const scan = async (who, w, tag) => {
    const out = {}
    await Promise.all([0, 1].map(async i => {
      const pg = await who(w), paths = [...new Set(SHARED.map(s => s[0]))]
      for (const [path, tab] of SHARED.filter(s => paths.indexOf(s[0]) % 2 === i)) {
        const name = `${path}${tab ? ` › ${tab}` : ''}`
        if (!(await openTab(pg, path, tab))) { out[name] = null; continue }
        await pg.waitForTimeout(500); const l = await look(pg); out[name] = { text: l.text, locked: await pg.locator('main [data-locked]').count() > 0, over: l.over, cut: l.cut, btns: await editBtns(pg), open: OPEN.includes(tab), own: tab === OWN }
        if (tag) await shot(pg, `${tag}-${path.replace(/\W+/g, '_')}-${(tab ?? 'trang').replace(/[^\p{L}\d]+/gu, '_')}`)
      }
      await pg.context().close()
    })); return out
  }
  const [full, view, view360] = [await scan(boss, 1280, ''), await scan(solo, 1280, 'xem'), await scan(solo, 360, 'xem360')]
  if (process.env.DUMP) console.log(JSON.stringify({ full, view, view360 }, null, 1))
  const wrong = (v, w) => Object.entries(v).filter(([, r]) => r).filter(([, r]) => r.own ? r.locked || !r.text.startsWith('Riêng: ') || !r.btns.includes('nút bút / thùng rác') || r.btns.some(b => /^(Thêm|Xóa)/.test(b)) : r.open ? r.locked || !r.btns.length : !r.locked || r.text !== `${TEXT.shared} · chỉ xem` || r.btns.length || r.over > 0 || r.cut).map(([n, r]) => `${w} ${n}: ${r.text} ${r.btns.join('/')}${r.over > 0 ? ` tràn ${r.over}` : ''}${r.cut ? ' bị cắt' : ''}`)
  const noBtn = Object.entries(full).filter(([, r]) => !r || r.locked || !r.btns.length).map(([n]) => n)
  check('[2b] Người Toàn quốc: mọi mục dùng chung đều sửa được (có nút sửa, nhãn không ghi "chỉ xem")', !noBtn.length, noBtn.join(' | '))
  const miss = Object.entries(view).filter(([, r]) => !r).map(([n]) => n), bad2 = [...wrong(view, 1280), ...wrong(view360, 360)]
  check('[2c] Cùng chức danh nhưng chỉ được giao một nhà máy: vẫn mở xem được, nhãn "Dùng chung mọi kho · chỉ xem", không còn nút sửa (1280 và 360); ĐVVT / NCC và Xe vẫn sửa được', !miss.length && !bad2.length, [...miss.map(m => `mất tab ${m}`), ...bad2].join(' | '))

  // Form trộn Loại kho: nửa chung khoá, nửa riêng của kho vẫn lưu được và không gọi cửa sửa danh mục chung
  const form = await Promise.all([1280, 360].map(async w => {
    const pg = await solo(w), puts = []; pg.on('request', r => { if (r.method() !== 'GET' && /\/api\/(wms|masterdata)\//.test(r.url())) puts.push(`${r.method()} ${new URL(r.url()).pathname}`) })
    await openTab(pg, '/wms/settings', 'Loại kho'); await pg.waitForTimeout(500)
    await pg.locator('main tr').filter({ hasText: 'FG02' }).first().locator('button:has([class*=lucide-pen])').click(); const left = pg.getByTestId('type-shared'); await left.waitFor(); await pg.waitForTimeout(400)
    const lock = await left.evaluate(f => { const c = [...f.querySelectorAll('input, button:not([data-info])')]; return c.length > 8 && c.every(e => e.disabled) && [...f.querySelectorAll('[data-info]')].every(e => !e.disabled) }), text = await pg.locator('[role=dialog] [data-scope]').allInnerTexts(), tip = await pg.locator('[role=tooltip]').count() + (await pg.evaluate(() => document.activeElement?.hasAttribute('data-info') ? 1 : 0))   // chú thích không tự bật khi mở form
    await shot(pg, `form-loai-kho-${w}`)
    const lot = pg.locator('[role=dialog] input[maxlength="1"]').first(), want = w > 600 ? 'K' : 'M'; await lot.fill(want); const done = pg.waitForResponse(r => r.request().method() !== 'GET' && /type-configs/.test(r.url()))
    await pg.locator('[role=dialog]').getByRole('button', { name: 'Lưu', exact: true }).click(); const res = (await done).status(); await pg.waitForTimeout(500); const closed = !(await left.count())
    await pg.context().close(); return { w, lock, tip, text, res, closed, puts, want }
  }))
  const cfg = await restAll('warehouse_type_configs', `select=batch_char&warehouse_id=eq.${WP}&type_code=eq.FG02`)
  check('[2d] Form Loại kho của người một nhà máy: nửa "Dùng chung" khoá; nửa riêng lưu được (1280 và 360), không gọi cửa sửa danh mục chung',
    form.every(f => f.lock && !f.tip && f.res === 200 && f.closed && f.text[0]?.includes('chỉ xem') && !f.puts.some(u => /lookup/.test(u))) && ['K', 'M'].includes(cfg[0]?.batch_char), JSON.stringify({ form, cfg }))

  // ── Cài đặt MES hai tầng ──
  const NAME_D = 'Chế biến thử nhãn B', p = await boss(1280), scope = pg => pg.getByTestId('mes-scope'), level = pg => scope(pg).getAttribute('data-level')
  const pickWh = async (pg, name) => { await scope(pg).locator('button[title^="Cấu hình"]').click(); await pg.waitForTimeout(250); await pg.getByText(name, { exact: true }).last().click(); await pg.waitForTimeout(900) }
  const db = async (id, cols) => (await restAll('Warehouse', `select=${cols}&id=eq.${id}`))[0]
  await restWrite('Warehouse', 'PATCH', `id=in.(${WC},${WD})`, { mes_own_keys: [] })   // hai kho thử theo bản Chung của DB
  const cm = await db(WC, 'mes_norm_mode,mes_closed_hide_hours,mes_flow_gate'), NORM = { FULL: 'Có số lượng', QA_QTY: 'QA nhập số', LIST: 'Chỉ danh sách mã' }
  await openTab(p, '/wms/production/settings', 'Vận hành')
  const at0 = { lv: await level(p), radio: await p.getByTestId('norm-mode').count(), hold: await p.getByText('Hạn lưu bồn theo mã bán thành phẩm').count(), save: await p.getByRole('button', { name: 'Lưu', exact: true }).isDisabled() }; await shot(p, 'mes-chung')
  await pickWh(p, NAME_C); const lab = await look(p)
  const at1 = { lv: await level(p), norm: (await p.getByTestId('level-mes_norm_mode').innerText()).trim(), flow: (await p.getByTestId('level-mes_flow_gate').innerText()).trim(), ph: await p.getByTestId('closed-hide-hours').getAttribute('placeholder'), val: await p.getByTestId('closed-hide-hours').inputValue(), hold: await p.getByText('Hạn lưu bồn theo mã bán thành phẩm').count(), own: await p.locator('main').getByText('riêng', { exact: true }).count() }; await shot(p, 'mes-kho-theo-chung')
  check('[3] Cài đặt MES mở ra là bản Chung (đủ công tắc, có Hạn lưu bồn, nút Lưu khoá); chọn kho ở ô "Cấu hình" ⇒ nhãn "Riêng: <tên kho>", từng ô ghi "Theo chung (giá trị đang theo)", ô số in mờ "Chung: …", chưa ô nào khai riêng',
    at0.lv === 'common' && at0.radio === 1 && at0.hold === 1 && at0.save && lab.text === `Riêng: ${NAME_C}` && at1.lv === WC && at1.norm === `Theo chung (${NORM[cm.mes_norm_mode]})` && at1.flow === `Theo chung (${cm.mes_flow_gate ? 'Bật' : 'Tắt'})` && at1.ph === `Chung: ${cm.mes_closed_hide_hours}` && at1.val === '' && !at1.hold && !at1.own, JSON.stringify({ at0, at1, nhãn: lab.text }))

  // khai riêng hai ô, lưu; quay về bản Chung thấy "1 kho riêng"; trả lại theo chung
  const other = Object.keys(NORM).find(k => k !== cm.mes_norm_mode), chooseNorm = async t => { await p.getByTestId('level-mes_norm_mode').locator('button').first().click(); await p.waitForTimeout(250); await p.getByText(t, { exact: true }).last().click(); await p.waitForTimeout(250) }
  const save = async () => { await p.getByRole('button', { name: 'Lưu', exact: true }).click(); await p.waitForTimeout(1200) }
  await chooseNorm(NORM[other]); await p.getByTestId('closed-hide-hours').fill('3'); await p.waitForTimeout(200); await save(); await shot(p, 'mes-kho-khai-rieng')
  const [w1, wB] = await Promise.all([db(WC, 'mes_own_keys,mes_norm_mode,mes_closed_hide_hours'), db(WD, 'mes_own_keys,mes_norm_mode')]), chips = await p.locator('main').getByText('riêng', { exact: true }).count()
  await pickWh(p, 'Dùng chung mọi kho'); const by = await p.locator('main [data-own-by]').evaluateAll(l => l.map(e => `${e.dataset.ownBy}:${e.textContent}:${e.title}`)); await shot(p, 'mes-chung-co-kho-rieng')
  await pickWh(p, NAME_C); await chooseNorm(`Theo chung (${NORM[cm.mes_norm_mode]})`); await p.getByTestId('closed-hide-hours').fill(''); await p.waitForTimeout(200); await save()
  const w2 = await db(WC, 'mes_own_keys,mes_norm_mode,mes_closed_hide_hours')
  check('[3a] Khai riêng Định mức + số giờ cho một kho: lưu đúng hai ô của kho đó, kho kia không đổi, ô riêng có dấu "riêng"; bản Chung ghi "1 kho riêng" kèm tên kho; chọn lại "Theo chung" và xóa trống ⇒ về đúng giá trị Chung',
    [...w1.mes_own_keys].sort().join() === 'mes_closed_hide_hours,mes_norm_mode' && w1.mes_norm_mode === other && w1.mes_closed_hide_hours === 3 && !wB.mes_own_keys.length && wB.mes_norm_mode === cm.mes_norm_mode && chips === 2
      && by.length === 2 && by.every(t => t.includes('1 kho riêng') && t.includes(NAME_C)) && !w2.mes_own_keys.length && w2.mes_norm_mode === cm.mes_norm_mode && w2.mes_closed_hide_hours === cm.mes_closed_hide_hours, JSON.stringify({ w1, wB, chips, by, w2 }))

  // Đang sửa dở mà đổi kho (ô lọc trên trang, rồi ô ở thanh trên): phải hỏi; Hủy thì còn nguyên kho và phần đang sửa, Bỏ thì sang kho kia, không mang phần đang sửa theo
  const hrs = p.getByTestId('closed-hide-hours'), ask = p.getByText('Bỏ thay đổi chưa lưu?'), st = async () => `${await level(p)}/${await hrs.inputValue()}`
  await hrs.fill('9'); const s0 = await st()
  await pickWh(p, NAME_D); const a1 = await ask.count(); if (a1) { await p.getByRole('button', { name: 'Hủy', exact: true }).last().click(); await p.waitForTimeout(400) }
  const s1 = await st()
  await p.locator('header button').filter({ hasText: 'Tất cả kho' }).first().click(); await p.waitForTimeout(400); await p.getByText(NAME_D).last().click(); await p.waitForTimeout(900)
  // bảng chọn kho ở thanh trên nằm TRÊN hộp thoại nên phải tự đóng (elementFromPoint không dùng được: hộp thoại tắt pointer-events của bảng)
  const onTop = async pg => await pg.getByText('Bỏ thay đổi chưa lưu?').isVisible() && await pg.getByText('Bối cảnh làm việc').count() === 0
  const a2 = await ask.count(), top1 = await onTop(p); await shot(p, 'mes-doi-kho-dang-sua'); if (a2) { await p.getByRole('button', { name: 'Bỏ thay đổi', exact: true }).click(); await p.waitForTimeout(900) }
  const s2 = await st()
  check('[3b] Đang sửa dở mà đổi kho: hỏi trước; Hủy thì giữ kho + phần đang sửa; Bỏ thì sang kho kia, không mang theo', s0 === `${WC}/9` && a1 === 1 && s1 === s0 && a2 === 1 && s2 === `${WD}/`, JSON.stringify({ a1, s0, s1, a2, s2 }))
  const ph = await boss(360); await openTab(ph, '/wms/production/settings', 'Vận hành'); const lv360 = await level(ph)
  const bar = async name => { await ph.locator('button').filter({ hasText: /· Tất cả loại/ }).first().click(); await ph.waitForTimeout(400); await ph.getByText(name).last().click(); await ph.waitForTimeout(900) }
  await bar(NAME_C); await ph.getByRole('button', { name: 'Đóng', exact: true }).last().click(); await ph.waitForTimeout(400); await shot(ph, 'mes-kho-360'); const lv360b = await level(ph); await ph.getByTestId('closed-hide-hours').fill('9'); await bar(NAME_D)
  const top2 = await onTop(ph); await shot(ph, 'mes-doi-kho-360'); await ph.context().close()
  check('[3c] Đổi kho ở thanh trên: câu hỏi và hai nút không bị bảng chọn kho che (1280 và 360); điện thoại cũng mở ở bản Chung', top1 && top2 && lv360 === 'common' && lv360b === WC, `1280=${top1} 360=${top2} ${lv360}/${lv360b}`)
  await p.getByRole('button', { name: 'Cặp tỷ lệ', exact: true }).click(); await p.waitForTimeout(500); const kl = await level(p)
  await p.getByRole('button', { name: 'Quy trình theo mã', exact: true }).click(); await p.waitForTimeout(400); const mid = await scope(p).getAttribute('data-level'), fb = await scope(p).locator('button[title^="Cấu hình"]').count()
  check('[4] Sang tab Cặp tỷ lệ vẫn đúng kho vừa chọn; tab chỉ có bản chung (Quy trình theo mã) không có ô chọn kho', kl === WD && mid === null && fb === 0, `${kl} ${mid} ${fb}`)

  // hai người còn lại: người giữ một kho chế biến vào thẳng kho đó; người giữ cả hai kho nhưng không giữ đủ kho chế biến của đơn vị thì thấy bản Chung ở chế độ chỉ xem (đã xét ở [2c])
  const q = await qa(1280); await openTab(q, '/wms/production/settings', 'Vận hành'); const one = await look(q), oneLv = await level(q); await shot(q, 'mes-mot-kho')
  await pickWh(q, 'Dùng chung mọi kho'); const viewLab = (await look(q)).text, viewSave = await q.getByRole('button', { name: 'Lưu', exact: true }).count(), offNorm = await q.getByTestId('norm-mode').locator('button').first().isDisabled(); await shot(q, 'mes-chung-chi-xem')
  check('[5] Phó phòng QA chỉ có một kho chế biến: vào thẳng kho đó, sửa được; xem bản Chung thì "chỉ xem", không có nút Lưu', one.text === `Riêng: ${NAME_C}` && oneLv === WC && viewLab === `${TEXT.shared} · chỉ xem` && viewSave === 0 && offNorm, JSON.stringify({ one: one.text, oneLv, viewLab, viewSave, offNorm }))

  // Bồn: tab Quy trình bồn nằm trong trang Bồn, Cài đặt MES không còn
  await openTab(p, '/wms/production/tanks', 'Quy trình bồn'); await p.waitForTimeout(500); const tk = await p.locator('[role=tab]').allInnerTexts(), sel = await p.locator('[role=tab][aria-selected=true]').innerText(); await shot(p, 'bon-quy-trinh')
  await openTab(p, '/wms/production/settings', 'Vận hành'); const gone = await p.locator('main button').filter({ hasText: /^\s*Quy trình bồn\s*$/ }).count()
  check('[5b] Quy trình bồn là một tab của trang Bồn, không còn ở Cài đặt MES', tk.join() === 'Bồn,Quy trình bồn' && sel === 'Quy trình bồn' && gone === 0, `${tk} ${sel} ${gone}`)

  // Khu vực: chọn kho xong mới gọi dữ liệu; Slotting: tab xem vẫn mở kho đầu, tab Cài đặt không ăn theo
  await p.context().close(); const p6 = await boss(1280)
  const calls = []; p6.on('request', r => { if (/\/wms\/zones/.test(r.url())) calls.push(r.url().replace(BASE, '')) })
  await openTab(p6, '/wms/settings', 'Khu vực'); const zp = await p6.getByTestId('pick-warehouse').count(), foot = await p6.getByText(/\d+ khu vực$/).count(), add = await p6.getByRole('button', { name: 'Thêm khu vực' }).count()
  check('[6] Cài đặt WMS → Khu vực, chưa chọn kho: không tải khu vực của kho nào, chân bảng không đếm, chưa có nút Thêm', zp === 1 && !calls.length && !foot && !add, `hỏi=${zp} chân=${foot} thêm=${add} gọi=${calls.join(' ')}`)
  await p6.goto(`${BASE}/wms/slotting`, { waitUntil: 'domcontentloaded' }); await p6.waitForTimeout(1500); const seen = await p6.getByText('Chọn kho để phân tích').count()
  await openTab(p6, '/wms/slotting', 'Cài đặt'); const sp = await p6.getByTestId('pick-warehouse').count(), all = calls.filter(u => !/warehouse_id=/.test(u)).length
  check('[7] Tối ưu vị trí: tab Phân tích vẫn tự mở kho đầu; tab Cài đặt thì bắt chọn kho, không tải khu vực của mọi kho', seen === 0 && sp === 1 && !all, `phân tích trống=${seen} hỏi=${sp} tải mọi kho=${all}`)
  check('[8] Không lỗi trình duyệt', errs.length === 0, errs.slice(0, 4).join(' | '))
} finally { await browser.close(); await cleanup() }
const left = (await restAll('Warehouse', `select=id&id=in.(${WP},${WC},${WD})`)).length + (await restAll('Employee', 'select=id&email=like.qauis*')).length
check('[9] Dọn 0 sót', left === 0, String(left))
finish('UI-SETTINGS-SCOPE')
