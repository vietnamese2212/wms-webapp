// GIẢ LẬP VAI TRÒ trên trình duyệt (25/12/2026): superadmin mở từ menu tài khoản, vào vai, thấy đúng menu của vai, tải lại vẫn giữ, đổi vai, thoát.
// Chạy: node scripts/localdb/qa.mjs ui-role-sim.mjs   (cần backend + frontend tại máy). SHOTS=<thư mục> để lưu ảnh.
import { createRequire } from 'module'
import { join } from 'path'
import { login, check, finish, restAll, restWrite, authToken } from './lib.mjs'

if (process.env.QA_LOCALDB !== '1') { console.log('⏭  chỉ chạy tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
const { chromium } = createRequire(join(process.env.PLAYWRIGHT_DIR || 'E:/All App/CLAUDECODE/bravo-misa-sync', 'x.js'))('playwright')
const BASE = process.env.QA_BASE_URL, SHOTS = process.env.SHOTS
await login()
const { user } = (await (await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${authToken()}` } })).json()).data
const whName = 'Kho Ba Vì', driver = (await restAll('JobTitle', 'select=id,name,is_driver&is_driver=is.true&limit=1'))[0]
const fork = (await restAll('JobTitle', `select=id,landing_page&name=eq.${encodeURIComponent('Lái xe nâng')}`))[0]
const browser = await chromium.launch()
const open = async (viewport) => {
  const ctx = await browser.newContext({ viewport, hasTouch: viewport.width < 800, serviceWorkers: 'block' })
  const p = await ctx.newPage(); p.setDefaultTimeout(15000); p.errs = []; p.on('pageerror', e => p.errs.push(String(e).slice(0, 160)))
  await ctx.addInitScript(a => { if (!localStorage.getItem('wms-auth')) localStorage.setItem('wms-auth', a) }, JSON.stringify({ state: { user, isAuthenticated: true, token: authToken(), realtimeToken: null }, version: 0 }))
  await p.goto(`${BASE}/wms/inventory`, { waitUntil: 'load' }); await p.locator('header').waitFor()
  return p
}
const shot = async (p, n) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/role-${n}.png` }) }
const over = p => p.evaluate(() => [...document.querySelectorAll('header *, [data-testid=role-sim-bar] *, [role=dialog] *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.height && getComputedStyle(e).visibility !== 'hidden' && (r.right > innerWidth + 1 || r.left < -1) }).length)
const fromMenu = async p => { await p.locator('header button[aria-haspopup=menu]').last().click(); await p.getByRole('menuitem', { name: 'Giả lập vai trò' }).click(); await p.getByTestId('role-sim-form').waitFor() }
const pick = async (p, trigger, text) => { await trigger.click(); await p.getByPlaceholder('Tìm chức danh…').fill(text); await p.waitForTimeout(150); await p.locator('label').filter({ hasText: new RegExp('^' + text) }).first().click(); await p.waitForTimeout(150) }
const bar = p => p.getByTestId('role-sim-bar')
const start = async (p) => { await Promise.all([p.waitForEvent('load'), p.getByRole('button', { name: 'Bắt đầu' }).click()]); await bar(p).waitFor() }
try {
  for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 360, height: 740 }]) {
    const p = await open(vp), w = vp.width, form = p.getByTestId('role-sim-form')
    const scopeBefore = await p.evaluate(id => { localStorage.setItem(`wms-global-scope:${id}`, localStorage.getItem(`wms-global-scope:${id}`) ?? ''); return localStorage.getItem(`wms-global-scope:${id}`) }, user.id)
    await fromMenu(p); await p.waitForTimeout(600)
    check(`[${w}] Chưa chọn gì thì chưa bấm được Bắt đầu`, await p.getByRole('button', { name: 'Bắt đầu' }).isDisabled())
    await pick(p, form.getByText('Chọn chức danh', { exact: true }), 'Lái xe nâng')
    await form.getByText('Chọn kho…').click(); await p.getByPlaceholder('Tìm tên hoặc mã kho…').fill(whName); await p.locator('label').filter({ hasText: whName }).first().click(); await p.mouse.click(5, 5); await p.waitForTimeout(300)
    await shot(p, `form-${w}`)
    check(`[${w}] Form không tràn`, await over(p) === 0, `${await over(p)}`)
    await start(p); await p.waitForTimeout(1500); await shot(p, `in-${w}`)
    check(`[${w}] Thanh báo ghi đúng vai và kho`, /Lái xe nâng · Kho Ba Vì/.test(await bar(p).innerText()), (await bar(p).innerText()).replace(/\n/g, ' '))
    check(`[${w}] Không tràn ngang khi có thanh báo`, await over(p) === 0, `${await over(p)}`)
    check(`[${w}] Vào đúng trang mở đầu của vai`, new URL(p.url()).pathname === fork.landing_page, `${new URL(p.url()).pathname} · chức danh đặt ${fork.landing_page}`)
    await p.goto(`${BASE}/admin/users`, { waitUntil: 'load' }).catch(() => {}); await p.waitForTimeout(800)
    const links = w >= 1024 ? await p.locator('aside, nav').first().innerText() : ''
    check(`[${w}] Tải lại vẫn giữ vai, menu không còn mục quản trị`, await bar(p).isVisible() && !/Quản lý người dùng/.test(links))
    await bar(p).getByRole('button', { name: 'Đổi vai' }).click(); await form.waitFor(); await p.waitForTimeout(500)
    await pick(p, form.getByText('Lái xe nâng', { exact: true }).first(), driver.name)
    await form.getByText('Chọn công ty', { exact: true }).click(); await p.getByPlaceholder('Tìm công ty…').waitFor(); await p.locator('label:has(input[type=radio])').first().click(); await shot(p, `carrier-${w}`)
    await form.getByLabel('Biển số xe đang lái').fill('29c-123.45')
    await start(p); await p.waitForTimeout(800); await shot(p, `driver-${w}`)
    const st = await p.evaluate(() => JSON.parse(localStorage.getItem('wms-auth')).state.user)
    check(`[${w}] Đổi thẳng sang tài xế nhà xe: có công ty, biển số đã chuẩn hóa`, st.is_driver && !!st.ncc_id && st.employee_code === '29C12345', `${st.job_title_name} · ${st.employee_code}`)
    await Promise.all([p.waitForEvent('load'), bar(p).getByRole('button', { name: 'Thoát' }).click()]); await p.waitForTimeout(1500)
    const after = await p.evaluate(id => ({ u: JSON.parse(localStorage.getItem('wms-auth')).state.user, scope: localStorage.getItem(`wms-global-scope:${id}`) }), user.id)
    check(`[${w}] Thoát: về superadmin, thanh báo tắt, kho đang chọn của mình không đổi`, after.u.is_superadmin && !after.u.role_sim && !await bar(p).count() && (JSON.parse(after.scope || 'null')?.state?.warehouseId ?? '') === (JSON.parse(scopeBefore || 'null')?.state?.warehouseId ?? ''))
    check(`[${w}] Không lỗi trang`, !p.errs.length, p.errs.join(' | '))
    await p.context().close()
  }
  // Hai tab cùng trình duyệt: tab này vào vai thì tab kia tự tải lại theo vai đó
  const a = await open({ width: 1280, height: 800 }), b = await a.context().newPage(); await b.goto(`${BASE}/wms/inventory`, { waitUntil: 'load' }); await b.locator('header').waitFor()
  await fromMenu(a); await a.waitForTimeout(500); await pick(a, a.getByTestId('role-sim-form').getByText('Chọn chức danh', { exact: true }), 'Lái xe nâng'); await a.getByRole('button', { name: 'Toàn quốc' }).click(); await start(a)
  await bar(b).waitFor({ timeout: 8000 }).catch(() => {})
  check('[tab] Tab khác cùng trình duyệt chuyển theo vai mới', await bar(b).count() === 1 && /Toàn quốc/.test(await bar(b).innerText()))
} catch (e) { check('[!] Chạy hết kịch bản', false, String(e).slice(0, 400)) } finally {
  await browser.close()
  await restWrite('admin_audit_events', 'DELETE', `actor_id=eq.${user.id}&action=like.ROLE_SIM*`)
}
finish('UI-ROLE-SIM')
