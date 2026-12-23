// NÚT QUAY LẠI KHI ĐANG MỞ FORM (23/12/2026) — trình duyệt thật, điện thoại 390, vai Nhân viên bảo vệ ở Đăng ký cổng.
// Luật (frontend/src/lib/backStack.ts): Quay lại chỉ đóng lớp trên cùng; đã nhập dở thì hỏi; không có form thì về trang trước đúng MỘT lần bấm.
// Không ghi dữ liệu (mọi lệnh ghi bị chặn ở trình duyệt). Chạy: node scripts/localdb/qa.mjs ui-back-button.mjs (cần backend + frontend tại máy).
import { createRequire } from 'module'
import { join } from 'path'
import { login, check, finish, restAll, restWrite, authToken } from './lib.mjs'
import { hideDevtools } from './ui-hide-devtools.mjs'

if (process.env.QA_LOCALDB !== '1') { console.log('⏭  chỉ chạy tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
const { chromium } = createRequire(join(process.env.PLAYWRIGHT_DIR || 'E:/All App/CLAUDECODE/bravo-misa-sync', 'x.js'))('playwright')
const BASE = process.env.QA_BASE_URL, email = process.env.QA_ADMIN_EMAIL, SHOTS = process.env.SHOTS
const [jt] = await restAll('JobTitle', `select=id&name=eq.${encodeURIComponent('Nhân viên bảo vệ')}`)
await restWrite('Employee', 'PATCH', `email=eq.${encodeURIComponent(email)}`, { is_superadmin: false, job_title_id: jt.id, warehouse_scope: 'NATIONAL', updated_at: new Date().toISOString() })
await login()
const user = (await (await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${authToken()}` } })).json()).data.user
const browser = await chromium.launch()
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, serviceWorkers: 'block' })
  await ctx.addInitScript(a => { if (!localStorage.getItem('wms-auth')) localStorage.setItem('wms-auth', a) }, JSON.stringify({ state: { user, isAuthenticated: true, token: authToken(), realtimeToken: null }, version: 0 }))
  await ctx.route(u => u.pathname.startsWith('/api/'), r => ['GET', 'HEAD'].includes(r.request().method()) ? r.continue() : r.abort())
  const p = await ctx.newPage(); p.setDefaultTimeout(8000); const errs = []; p.on('pageerror', e => errs.push(String(e).slice(0, 160)))
  const path = () => new URL(p.url()).pathname, wait = ms => p.waitForTimeout(ms), dlg = () => p.locator('[role=dialog][data-state=open]').count()
  const back = async () => { await p.evaluate(() => history.back()); await wait(450) }
  const nav = async name => { await p.locator('header button').first().click(); await wait(350); await p.locator('[role=dialog] a', { hasText: name }).first().click(); await wait(800) }
  const open = async () => { await p.getByRole('button', { name: /Đăng ký xe/ }).first().click(); await wait(400) }
  const field = () => p.locator('[role=dialog] input[type=text], [role=dialog] input:not([type])').last()
  const asked = () => p.getByText('Bỏ phần đang nhập?').count()

  await p.goto(`${BASE}/help`, { waitUntil: 'networkidle' }); await hideDevtools?.(p); const home = path()
  await nav('Đăng ký cổng'); const gate = path()
  check('[0] Mở menu trượt rồi sang trang khác', gate === '/tms/gate' && await dlg() === 0, `${home} → ${gate}`)

  await open(); const o1 = await dlg(); await back()
  check('[1] Form chưa nhập gì, bấm Quay lại ⇒ đóng form, không rời trang, không hỏi', o1 === 1 && await dlg() === 0 && path() === gate && !(await asked()), `form trước=${o1} · sau=${await dlg()} · ${path()}`)

  await open(); await field().click(); await field().fill('Nguyễn Văn Nam'); await back()
  const a2 = await asked(); if (SHOTS) await p.screenshot({ path: `${SHOTS}/back390.png` })
  await p.getByRole('button', { name: 'Nhập tiếp' }).click(); await wait(350)
  check('[2] Đã nhập dở ⇒ hỏi; "Nhập tiếp" giữ nguyên phần đã gõ', a2 === 1 && await dlg() === 1 && await field().inputValue() === 'Nguyễn Văn Nam' && path() === gate, `hỏi=${a2} · còn="${await field().inputValue().catch(() => '')}"`)
  await back(); const a3 = await asked(); await back()
  check('[3] Quay lại thêm lần nữa khi đang hỏi ⇒ chỉ đóng câu hỏi, form còn nguyên', a3 === 1 && !(await asked()) && await dlg() === 1 && await field().inputValue() === 'Nguyễn Văn Nam', `form=${await dlg()}`)
  await field().click(); await back(); await p.getByRole('button', { name: 'Bỏ và đóng' }).click(); await wait(400)
  check('[4] "Bỏ và đóng" ⇒ đóng form, vẫn ở trang', await dlg() === 0 && path() === gate, path())

  await open(); await field().click(); await field().fill('x'); await field().fill(''); await back()
  check('[5] Gõ rồi xoá hết ⇒ không hỏi thừa', !(await asked()) && await dlg() === 0, `hỏi=${await asked()}`)
  await open(); await p.locator('[role=dialog] [data-form-value]').first().click(); await wait(250); await p.locator('[role=dialog] [data-form-value]').first().evaluate(e => { e.querySelector('span').textContent = 'Kho đã chọn' }); await back()
  check('[6] Chỉ chọn ở ô chọn, không gõ ⇒ vẫn hỏi', await asked() === 1, `hỏi=${await asked()}`)
  await p.getByRole('button', { name: 'Bỏ và đóng' }).click(); await wait(400)

  await open(); await p.locator('[role=dialog] [data-back-close]').click(); await wait(400); await back()
  check('[7] Đã đóng form ⇒ một lần Quay lại là về trang trước', path() === home, `${gate} → ${path()}`)
  await p.evaluate(() => history.forward()); await wait(600)
  check('[8] Nút Tiến vẫn chạy', path() === gate, path())
  await open(); await p.locator('[role=dialog] [data-back-close]').click(); await wait(300); await nav('Dashboard'); const third = path(); await back(); const b1 = path(); await back()
  check('[9] Mở form, đóng, sang trang khác, lùi hai lần ⇒ đúng hai trang', third !== gate && b1 === gate && path() === home, `${third} → ${b1} → ${path()}`)
  await p.evaluate(() => history.forward()); await wait(600); await open(); await p.reload({ waitUntil: 'networkidle' }); await back()
  check('[10] Tải lại trang khi đang mở form ⇒ một lần Quay lại vẫn về trang trước', path() === home, path())
  check('[11] Không lỗi trình duyệt', errs.length === 0, errs.join(' | '))

  // ── ✕ · Hủy · chạm ra ngoài · Esc, và hết phiên khi đang nhập dở (23/12) — cả điện thoại và máy tính ──
  await Promise.all([[390, 800], [1280, 800]].map(async ([w, h]) => {
    const c = await browser.newContext({ viewport: { width: w, height: h }, serviceWorkers: 'block' })
    await c.addInitScript(a => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('wms-auth', a) } }, JSON.stringify({ state: { user, isAuthenticated: true, token: authToken(), realtimeToken: null }, version: 0 }))
    await c.route(u => u.pathname.startsWith('/api/'), r => {
      const q = r.request(), path = new URL(q.url()).pathname
      if (['GET', 'HEAD'].includes(q.method()) || path === '/api/auth/login') return r.continue()
      return path.startsWith('/api/qa-save') ? r.fulfill({ json: { success: true, data: {} } }) : r.abort()
    })
    const p = await c.newPage(); p.setDefaultTimeout(8000); const errs = []; p.on('pageerror', e => errs.push(String(e).slice(0, 160)))
    const wait = ms => p.waitForTimeout(ms), form = p.locator('[role=dialog][data-state=open]').filter({ hasNot: p.getByText('Bỏ phần đang nhập?') }).first(), T = n => `[${w} · ${n}]`
    const field = () => p.getByPlaceholder('Tìm hoặc nhập ĐVVT'), asked = () => p.getByText('Bỏ phần đang nhập?').count()
    const enter = async () => { await p.goto(`${BASE}/tms/gate`, { waitUntil: 'networkidle' }); await hideDevtools?.(p) }
    const open = async txt => { await p.getByRole('button', { name: /Đăng ký xe/ }).first().click(); await wait(400); await field().click(); if (txt) await field().fill(txt); await wait(150); await p.locator('[role=dialog] h2').first().click(); await wait(150) }   // chạm tiêu đề: đóng danh sách gợi ý
    const isOpen = async () => await p.locator('[role=dialog][data-state=open]').count() > 0
    const ways = { '✕': () => p.locator('[role=dialog] [data-back-close]').first().click(), 'Hủy': () => p.locator('[role=dialog]').getByRole('button', { name: 'Hủy', exact: true }).first().click(), 'Esc': () => p.keyboard.press('Escape') }
    if (w > 390) ways['chạm ra ngoài'] = () => p.mouse.click(60, 500)
    const api = (m, u) => p.evaluate(async ([m, u]) => { const { apiClient } = await import('/src/api/client.ts'); await apiClient[m](u, {}).catch(() => {}) }, [m, u])
    const expire = () => p.evaluate(() => { const a = JSON.parse(localStorage.getItem('wms-auth')); a.state.token = 'het-han'; localStorage.setItem('wms-auth', JSON.stringify(a)) })

    await enter()
    for (const [name, press] of Object.entries(ways)) {
      await open(); await press(); await wait(350)
      const clean = !(await asked()) && !(await isOpen())
      await open('Nguyễn Văn Nam'); await press(); await wait(300)
      const a = await asked(); if (SHOTS && name === '✕') await p.screenshot({ path: `${SHOTS}/close${w}.png` })
      if (a) await p.getByRole('button', { name: 'Nhập tiếp' }).click(); await wait(300)
      const kept = await field().inputValue().catch(() => '')
      if (kept) { await press(); await wait(300); await p.getByRole('button', { name: 'Bỏ và đóng' }).click().catch(() => {}); await wait(400) }
      check(`${T(name)} Chưa nhập ⇒ đóng ngay; nhập dở ⇒ hỏi, "Nhập tiếp" giữ nguyên, "Bỏ và đóng" thì đóng`, clean && a === 1 && kept === 'Nguyễn Văn Nam' && !(await isOpen()), `đóng ngay=${clean} hỏi=${a} còn="${kept}" đã đóng=${!(await isOpen())}`)
      if (await isOpen()) await enter()
    }
    await open('Nguyễn Văn Nam'); await api('post', '/qa-save/check'); await ways['✕'](); await wait(300); const a1 = await asked()
    if (a1) await p.getByRole('button', { name: 'Nhập tiếp' }).click(); await wait(300)
    await api('post', '/qa-save'); await ways['✕'](); await wait(400)
    check(`${T('đã lưu')} Lời gọi chỉ kiểm ⇒ vẫn hỏi; vừa lưu xong ⇒ đóng không hỏi`, a1 === 1 && !(await asked()) && !(await isOpen()), `sau kiểm=${a1} · sau lưu=${await asked()}`)
    if (await isOpen()) await enter()

    await open('Nguyễn Văn Nam'); await expire(); await Promise.all([api('get', '/auth/me'), api('get', '/tms/gate'), api('post', '/qa-save-khong-co/check')]); await wait(500)
    const box = p.getByTestId('relogin'), b1 = await box.count(); if (SHOTS) await p.screenshot({ path: `${SHOTS}/relogin${w}.png` })
    await p.keyboard.press('Escape'); await p.evaluate(() => history.back()); await wait(450); const b2 = await box.count()
    if (b2) { await box.locator('input[type=password]').fill('sai-mat-khau'); await box.getByRole('button', { name: 'Đăng nhập lại' }).click(); await wait(900) }
    const wrong = await box.locator('.text-red-700').textContent().catch(() => ''), still = await field().inputValue().catch(() => '')
    if (b2) { await box.locator('input[type=password]').fill(process.env.QA_ADMIN_PASSWORD); await box.getByRole('button', { name: 'Đăng nhập lại' }).click(); await wait(1200) }
    const tok = await p.evaluate(() => JSON.parse(localStorage.getItem('wms-auth') ?? 'null')?.state?.token)
    check(`${T('hết phiên')} Đang nhập dở ⇒ một ô đăng nhập lại, Esc / Quay lại không đóng, sai mật khẩu thì báo, đúng thì phần đã gõ còn nguyên`,
      b1 === 1 && b2 === 1 && !!wrong && !!still && !(await box.count()) && await form.locator('input').last().count() === 1 && await field().inputValue().catch(() => '') === 'Nguyễn Văn Nam' && !!tok && tok !== 'het-han' && new URL(p.url()).pathname === '/tms/gate', `ô=${b1}/${b2} · sai="${wrong}" · còn="${await field().inputValue().catch(() => '')}" · ${new URL(p.url()).pathname}`)
    await open('x').catch(() => {}); await enter(); await expire(); await api('get', '/auth/me'); await wait(900)
    check(`${T('hết phiên')} Không nhập dở ⇒ về trang đăng nhập, xoá phiên`, new URL(p.url()).pathname === '/login' && await p.evaluate(() => !JSON.parse(localStorage.getItem('wms-auth') ?? 'null')?.state?.token), p.url())
    check(`${T('lỗi')} Không lỗi trình duyệt`, errs.length === 0, errs.join(' | '))
  }))

  // ── Trang nhập thẳng trên màn (Cài đặt WMS): đang sửa dở mà hết phiên ⇒ đăng nhập lại tại chỗ, số đang sửa còn nguyên ──
  const [cfg] = (await restAll('JobTitle', 'select=id,name,module_permissions')).filter(j => j.module_permissions?.wms_settings?.includes('manage_system'))
  await restWrite('Employee', 'PATCH', `email=eq.${encodeURIComponent(email)}`, { job_title_id: cfg.id, updated_at: new Date().toISOString() })
  await login()
  const me = (await (await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${authToken()}` } })).json()).data.user
  await Promise.all([[390, 800], [1280, 800]].map(async ([w, h]) => {
    const c = await browser.newContext({ viewport: { width: w, height: h }, serviceWorkers: 'block' })
    await c.addInitScript(a => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('wms-auth', a) } }, JSON.stringify({ state: { user: me, isAuthenticated: true, token: authToken(), realtimeToken: null }, version: 0 }))
    await c.route(u => u.pathname.startsWith('/api/'), r => ['GET', 'HEAD'].includes(r.request().method()) || new URL(r.request().url()).pathname === '/api/auth/login' ? r.continue() : r.abort())
    const p = await c.newPage(); p.setDefaultTimeout(8000); const wait = ms => p.waitForTimeout(ms)
    await p.goto(`${BASE}/wms/settings`, { waitUntil: 'networkidle' }); await hideDevtools?.(p)
    await p.getByRole('tab', { name: /Hệ thống/ }).click(); await wait(800)
    const num = p.locator('[role=tabpanel][data-state=active] input:not([type=date]):not([type=checkbox]):enabled').filter({ visible: true }).first()
    const old = await num.inputValue(), typed = /^\d+$/.test(old) ? String(Number(old) + 1) : `${old}9`
    await num.fill(typed); await wait(150); const marked = await p.getByText('Có thay đổi chưa lưu').count()
    const expire = async () => { await p.evaluate(async () => { const a = JSON.parse(localStorage.getItem('wms-auth')); a.state.token = 'het-han'; localStorage.setItem('wms-auth', JSON.stringify(a)); const { apiClient } = await import('/src/api/client.ts'); await apiClient.get('/auth/me').catch(() => {}) }); await wait(700) }
    await expire(); const box = p.getByTestId('relogin'), b = await box.count(); if (SHOTS) await p.screenshot({ path: `${SHOTS}/page-relogin${w}.png` })
    if (b) { await box.locator('input[type=password]').fill(process.env.QA_ADMIN_PASSWORD); await box.getByRole('button', { name: 'Đăng nhập lại' }).click(); await wait(1800) }
    const kept = await num.inputValue().catch(() => '')
    check(`[${w} · trang cài đặt] Đang sửa dở mà hết phiên ⇒ đăng nhập lại tại chỗ, số đang sửa còn nguyên`, marked === 1 && b === 1 && !(await box.count()) && kept === typed, `vai ${cfg.name} · hộp=${b} · ${old} → ${typed} · còn "${kept}"`)
    if (kept === typed) { await p.getByRole('button', { name: 'Hoàn tác' }).click(); await wait(200) }
    await expire()
    check(`[${w} · trang cài đặt] Đã hoàn tác ⇒ hết phiên về trang đăng nhập như cũ`, new URL(p.url()).pathname === '/login', p.url())
    await c.close()
  }))
} finally { await browser.close() }
finish('BACK-BUTTON')
