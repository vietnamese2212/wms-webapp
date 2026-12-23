// QUY ĐỊNH SINH CÂU HỎI trên trình duyệt (23/12/2026): quản lý khai ý bằng ô, xem trước, lưu, phát hành; lái xe nâng làm bài ở điện thoại,
// xem đáp án + clip. Hai chức danh thật, không superadmin. Chạy: node scripts/localdb/qa.mjs ui-rule-quiz.mjs (cần backend + frontend tại máy).
import { createRequire } from 'module'
import { join } from 'path'
import { login, check, finish, restAll, restWrite, authToken } from './lib.mjs'
import { hideDevtools } from './ui-hide-devtools.mjs'

if (process.env.QA_LOCALDB !== '1') { console.log('⏭  chỉ chạy tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
const { chromium } = createRequire(join(process.env.PLAYWRIGHT_DIR || 'E:/All App/CLAUDECODE/bravo-misa-sync', 'x.js'))('playwright')
const BASE = process.env.QA_BASE_URL, email = process.env.QA_ADMIN_EMAIL, SHOTS = process.env.SHOTS
const TITLE = 'QAUIRULE Đi làm ngày chẵn'
const [wh] = await restAll('Warehouse', `select=id,name,kpi_enabled&name=eq.${encodeURIComponent('Kho Ba Vì')}`)
const jts = await restAll('JobTitle', 'select=id,name,module_permissions')
const mgrJt = jts.find(j => j.module_permissions?.hr_rules?.includes('manage') && j.module_permissions?.attendance?.includes('view'))
const drvJt = jts.find(j => j.name === 'Lái xe nâng')
const dropRule = async () => { for (const r of await restAll('hr_rules', `select=id&title=eq.${encodeURIComponent(TITLE)}`)) await restWrite('hr_rules', 'DELETE', `id=eq.${r.id}`) }
const [acc] = await restAll('Employee', `select=id&email=eq.${encodeURIComponent(email)}`)
await dropRule()
await restWrite('Warehouse', 'PATCH', `id=eq.${wh.id}`, { kpi_enabled: true })
const browser = await chromium.launch()
const session = async (jt, scope, viewport) => {
  await restWrite('Employee', 'PATCH', `id=eq.${acc.id}`, { is_superadmin: false, job_title_id: jt.id, warehouse_id: wh.id, warehouse_scope: scope, updated_at: new Date().toISOString() })
  await login()
  const user = (await (await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${authToken()}` } })).json()).data.user
  const ctx = await browser.newContext({ viewport, hasTouch: viewport.width < 800, serviceWorkers: 'block' })
  await ctx.addInitScript(a => { if (!localStorage.getItem('wms-auth')) localStorage.setItem('wms-auth', a) }, JSON.stringify({ state: { user, isAuthenticated: true, token: authToken(), realtimeToken: null }, version: 0 }))
  const p = await ctx.newPage(); p.setDefaultTimeout(10000); p.errs = []; p.on('pageerror', e => p.errs.push(String(e).slice(0, 160)))
  return p
}
const shot = async (p, n) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${n}.png` }) }
const overflow = p => p.evaluate(() => { const d = document.querySelector('[role=dialog]') ?? document.body; return [...d.querySelectorAll('input,button,textarea,p,label,li')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1) }).length })
try {
  // ── Quản lý, máy tính ──
  let p = await session(mgrJt, 'NATIONAL', { width: 1280, height: 850 })
  await p.goto(`${BASE}/hr/rules`, { waitUntil: 'networkidle' }); await hideDevtools?.(p); await shot(p, 'rules1280')
  await p.getByRole('button', { name: /Thêm quy định/ }).first().click()
  const dlg = p.locator('[role=dialog]')
  await dlg.locator('input').first().fill(TITLE)
  await dlg.locator('textarea').first().fill('Chỉ được đi làm vào ngày chẵn.')
  await dlg.getByRole('button', { name: 'Thêm ý' }).click()
  const fact = dlg.locator('[data-testid=fact]').first()
  await fact.getByLabel('Ý 1').fill('Đi làm')
  const cell = (ph, n) => fact.getByPlaceholder(ph).nth(n)
  await cell('Trường hợp', 0).fill('Ngày chẵn'); await cell('Cách làm đúng', 0).fill('Được đi làm'); await cell('Ví dụ; cách', 0).fill('hôm nay ngày 12')
  await cell('Trường hợp', 1).fill('Ngày lẻ'); await cell('Cách làm đúng', 1).fill('Không được đi làm'); await cell('Ví dụ; cách', 1).fill('hôm nay ngày 15')
  await fact.getByRole('button', { name: 'Xem câu sẽ hỏi' }).click()
  const pv = fact.locator('[data-testid=fact-preview]'); await pv.waitFor()
  const nV = await pv.locator('textarea').count()
  await pv.locator('[data-testid=rule-clip]').scrollIntoViewIfNeeded(); await p.waitForTimeout(3500); await shot(p, 'form1280')
  const clipText = await pv.locator('[data-testid=rule-clip]').innerText()
  check('[1] Khai hai trường hợp ⇒ sinh nhiều cách hỏi + clip', nV === 6 && /Ngày lẻ → Không được đi làm/.test(clipText), `${nV} cách · ${clipText.replace(/\n/g, ' ').slice(0, 90)}`)
  await pv.locator('textarea').first().fill('Ngày chẵn có được đi làm không?')
  await pv.getByRole('checkbox').nth(5).uncheck()
  check('[2] Form máy tính không tràn ngang', await overflow(p) === 0, `${await overflow(p)} phần tử`)
  await dlg.getByRole('button', { name: 'Lưu' }).click(); await dlg.waitFor({ state: 'hidden' })
  const [saved] = await restAll('hr_rules', `select=id,is_draft,hr_rule_questions(id,kind,data)&title=eq.${encodeURIComponent(TITLE)}`)
  const d = saved?.hr_rule_questions?.[0]?.data
  check('[3] Lưu đúng ý, lời câu đã sửa và cách hỏi đã tắt', d?.rows?.length === 2 && Object.values(d.text ?? {})[0] === 'Ngày chẵn có được đi làm không?' && d.off?.length === 1, JSON.stringify(d).slice(0, 200))
  await p.getByText(TITLE).first().click(); await dlg.waitFor(); await p.waitForTimeout(500)
  check('[4] Mở lại thấy đúng phần đã khai', await fact.getByPlaceholder('Trường hợp').nth(1).inputValue() === 'Ngày lẻ', '')
  await dlg.locator('[data-back-close]').click(); await p.waitForTimeout(400)
  check('[5] Mở xem rồi đóng ⇒ không hỏi thừa', !(await p.getByText('Bỏ phần đang nhập?').count()), '')
  await p.getByRole('button', { name: 'Loại quy định' }).first().click(); await dlg.waitFor(); await p.waitForTimeout(300); await shot(p, 'cats1280')
  check('[6] Loại quy định mở được, có tỷ lệ', await dlg.getByLabel(/^Tỷ lệ/).count() >= 3, '')
  check('[7] Không lỗi trình duyệt (quản lý)', !p.errs.length, p.errs.join(' | '))
  await p.context().close()
  p = await session(mgrJt, 'NATIONAL', { width: 360, height: 760 })
  await p.goto(`${BASE}/hr/rules`, { waitUntil: 'networkidle' }); await hideDevtools?.(p); await shot(p, 'rules360')
  await p.getByText(TITLE).first().click(); await p.locator('[role=dialog]').waitFor(); await p.waitForTimeout(500)
  await p.locator('[data-testid=fact]').first().scrollIntoViewIfNeeded(); await shot(p, 'form360')
  check('[8] Form ở 360 không tràn ngang', await overflow(p) === 0, `${await overflow(p)} phần tử`)
  await p.context().close()

  // ── Lái xe nâng, điện thoại ──
  await restWrite('hr_quiz_days', 'DELETE', `employee_id=eq.${acc.id}`)
  p = await session(drvJt, 'ASSIGNED', { width: 390, height: 800 })
  await p.goto(`${BASE}/hr/attendance`, { waitUntil: 'networkidle' }); await hideDevtools?.(p); await shot(p, 'self390')
  const card = p.getByRole('button', { name: /Ôn đầu ca/ }).first(); await card.click()
  const q = p.locator('[role=dialog]'); await q.waitFor(); await p.waitForTimeout(500); await shot(p, 'quiz390')
  const [day] = await restAll('hr_quiz_days', `select=items&employee_id=eq.${acc.id}`)
  const seen = await q.innerText()
  check('[9] Câu trên màn đúng nguyên văn câu đã phát, không lộ đáp án', day.items.length > 0 && day.items.every(i => seen.includes(i.question) && i.options.every(o => seen.includes(o))) && !/đáp án đúng/i.test(seen), `${day.items.length} câu`)
  // Câu đầu cố ý sai, còn lại đúng
  for (const [k, i] of day.items.entries()) {
    const pick = k === 0 ? i.options[(i.correct_index + 1) % i.options.length] : i.options[i.correct_index]
    await q.locator(`div:has(> p:text-is(${JSON.stringify(i.question)}))`).getByRole('button', { name: pick, exact: true }).first().click()
  }
  await q.getByRole('button', { name: 'Nộp bài' }).click(); await q.getByText(/Đúng \d+\/\d+ câu/).waitFor()
  await p.waitForTimeout(3500); await shot(p, 'result390')
  const txt = await q.innerText()
  check('[10] Chấm đúng theo đáp án đã đảo', txt.includes(`Đúng ${day.items.length - 1}/${day.items.length} câu`), txt.slice(0, 60))
  check('[11] Mỗi câu có clip, màn kết quả không tràn ngang', await q.locator('[data-testid=rule-clip]').count() === day.items.length && await overflow(p) === 0, `${await q.locator('[data-testid=rule-clip]').count()} clip`)
  check('[12] Không lỗi trình duyệt (lái xe)', !p.errs.length, p.errs.join(' | '))
} finally {
  await browser.close()
  await dropRule()
  for (const t of ['hr_quiz_days', 'hr_quiz_state', 'hr_rule_acks']) await restWrite(t, 'DELETE', `employee_id=eq.${acc.id}`)
  await restWrite('Warehouse', 'PATCH', `id=eq.${wh.id}`, { kpi_enabled: wh.kpi_enabled })
}
finish('UI-RULE-QUIZ')
