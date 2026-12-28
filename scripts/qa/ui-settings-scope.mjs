// NHÃN PHẠM VI ở mọi màn cài đặt (28/12/2026; user: "phải làm rõ cái nào là chung, cái nào là riêng… đồng bộ 1 cách làm").
// Quản lý kho toàn quốc (thấy nhiều kho, Kho = Tất cả) mở từng tab cài đặt ở 1280 và 360: có đúng MỘT nhãn, đứng đầu thanh công cụ, đúng loại,
// không tràn ngang · màn khai riêng từng kho thì bắt chọn kho, không tự lấy kho đầu danh sách · tab Vận hành của MES (trộn) mỗi nhóm một nhãn ·
// Phó phòng QA chỉ có một kho chế biến thì vào thẳng kho đó · quản lý chỉ được giao MỘT nhà máy (cùng chức danh): mục dùng chung còn xem, nhãn thêm "· chỉ xem", không còn nút sửa. Tự dựng hai kho chế biến, dọn 0 sót.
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
  ['/wms/production/settings', 'Vận hành', W, true], ['/wms/production/settings', 'Mẫu phiếu theo dõi', S], ['/wms/production/settings', 'Quy trình bồn', S], ['/wms/production/settings', 'Quy trình theo mã', S],
  ['/wms/production/settings', 'Cặp tỷ lệ', W, true], ['/wms/production/recipes', null, S],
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

  const [p, q] = await Promise.all([boss(1280), qa(1280)])
  await openTab(p, '/wms/production/settings', 'Vận hành')
  const save0 = await p.getByRole('button', { name: 'Lưu', exact: true }).isDisabled()
  await p.getByTestId('mes-scope').getByRole('button').first().click(); await p.locator('input[placeholder^="Tìm"]:visible').last().fill('nhãn A'); await p.waitForTimeout(300); await p.getByText(NAME_C).last().click(); await p.waitForTimeout(1100)
  const groups = await p.evaluate(() => [...document.querySelectorAll('main [data-scope]')].slice(1).map(e => e.textContent)); await shot(p, 'mes-van-hanh-da-chon')
  check('[3] MES Vận hành: chưa chọn kho thì nút Lưu khoá; chọn kho rồi thì mỗi nhóm ghi "Riêng: <tên kho>", riêng Hạn lưu bồn ghi "Dùng chung mọi kho"',
    save0 && groups.length === 5 && groups.slice(0, 4).every(t => t === `Riêng: ${NAME_C}`) && groups[4] === TEXT.shared, `khoá=${save0} ${JSON.stringify(groups)}`)
  // Đang sửa dở mà đổi kho (ô trên trang, rồi ô ở thanh trên): phải hỏi; Hủy thì còn nguyên kho và phần đang sửa, Bỏ thì sang kho kia, không mang phần đang sửa theo
  const flow = p.getByRole('switch').first(), kho = p.getByTestId('mes-scope').getByRole('button').first(), ask = p.getByText('Bỏ thay đổi chưa lưu?'), st = async () => `${await kho.innerText()}/${await flow.getAttribute('aria-checked')}`
  await flow.click(); const s0 = await st()
  await kho.click(); await p.locator('input[placeholder^="Tìm"]:visible').last().fill('nhãn B'); await p.waitForTimeout(300); await p.getByText('Chế biến thử nhãn B').last().click(); await p.waitForTimeout(900)
  const a1 = await ask.count(); if (a1) { await p.getByRole('button', { name: 'Hủy', exact: true }).last().click(); await p.waitForTimeout(400) }
  const s1 = await st()
  await p.locator('header button').filter({ hasText: 'Tất cả kho' }).first().click(); await p.waitForTimeout(400); await p.getByText('Chế biến thử nhãn B').last().click(); await p.waitForTimeout(900)
  // bảng chọn kho ở thanh trên nằm TRÊN hộp thoại nên phải tự đóng (elementFromPoint không dùng được: hộp thoại tắt pointer-events của bảng)
  const onTop = async pg => await pg.getByText('Bỏ thay đổi chưa lưu?').isVisible() && await pg.getByText('Bối cảnh làm việc').count() === 0
  const a2 = await ask.count(), top1 = await onTop(p); await shot(p, 'mes-doi-kho-dang-sua'); if (a2) { await p.getByRole('button', { name: 'Bỏ thay đổi', exact: true }).click(); await p.waitForTimeout(900) }
  const s2 = await st()
  check('[3b] MES Vận hành đang sửa dở mà đổi kho: hỏi trước; Hủy thì giữ kho + phần đang sửa; Bỏ thì sang kho kia, không mang theo', a1 === 1 && s1 === s0 && s0.endsWith('/true') && a2 === 1 && s2 === 'Chế biến thử nhãn B/false', JSON.stringify({ a1, s0, s1, a2, s2 }))
  const ph = await boss(360); await openTab(ph, '/wms/production/settings', 'Vận hành')
  const bar = async name => { await ph.locator('button').filter({ hasText: /· Tất cả loại/ }).first().click(); await ph.waitForTimeout(400); await ph.getByText(name).last().click(); await ph.waitForTimeout(900) }
  await bar(NAME_C); await ph.getByRole('button', { name: 'Đóng', exact: true }).last().click(); await ph.waitForTimeout(400); await ph.getByRole('switch').first().click(); await bar('Chế biến thử nhãn B')
  const top2 = await onTop(ph); await shot(ph, 'mes-doi-kho-360'); await ph.context().close()
  check('[3c] Đổi kho ở thanh trên: câu hỏi và hai nút không bị bảng chọn kho che (1280 và 360)', top1 && top2, `1280=${top1} 360=${top2}`)
  await p.getByRole('button', { name: 'Cặp tỷ lệ', exact: true }).click(); await p.waitForTimeout(500)
  check('[4] Sang tab Cặp tỷ lệ vẫn đúng kho vừa chọn, thêm được cặp', await p.getByTestId('pick-warehouse').count() === 0 && await p.getByRole('button', { name: /Thêm cặp tỷ lệ/ }).isEnabled(), '')

  await openTab(q, '/wms/production/settings', 'Vận hành'); const one = await look(q); await shot(q, 'mes-mot-kho')
  check('[5] Phó phòng QA chỉ có một kho chế biến: vào thẳng, nhãn ghi tên kho, không hỏi chọn', one.text === `Riêng: ${NAME_C}` && !one.pick, JSON.stringify(one))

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
