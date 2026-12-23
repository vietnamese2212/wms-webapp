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
} finally { await browser.close() }
finish('BACK-BUTTON')
