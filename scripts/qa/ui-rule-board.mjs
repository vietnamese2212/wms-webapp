// KHUNG QUY TRÌNH trên trình duyệt (25/12/2026): phim hết thì ra hình tổng kết; "Xem luôn quy trình" bỏ qua phim / clip; clip xem lớn kết bằng chữ;
// quy định không có clip nào (gồm quy định vừa thêm) thì dùng khung chữ. Chức danh thật, không superadmin. Chạy: node scripts/localdb/qa.mjs ui-rule-board.mjs
import { createRequire } from 'module'
import { randomUUID } from 'crypto'
import { join } from 'path'
import { login, check, finish, restAll, restWrite, authToken } from './lib.mjs'
import { hideDevtools } from './ui-hide-devtools.mjs'

if (process.env.QA_LOCALDB !== '1') { console.log('⏭  chỉ chạy tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
const { chromium } = createRequire(join(process.env.PLAYWRIGHT_DIR || 'E:/All App/CLAUDECODE/bravo-misa-sync', 'x.js'))('playwright')
const BASE = process.env.QA_BASE_URL, email = process.env.QA_ADMIN_EMAIL, SHOTS = process.env.SHOTS
const [wh] = await restAll('Warehouse', `select=id,kpi_enabled&name=eq.${encodeURIComponent('Kho Ba Vì')}`)
const drv = (await restAll('JobTitle', 'select=id,name')).find(j => j.name === 'Lái xe nâng')
const [acc] = await restAll('Employee', `select=id&email=eq.${encodeURIComponent(email)}`)
const TAG = 'QAUIBOARD', now = new Date().toISOString()
const dropRules = async () => { for (const r of await restAll('hr_rules', `select=id&title=like.${TAG}*`)) await restWrite('hr_rules', 'DELETE', `id=eq.${r.id}`) }
const errs = []
let browser
const L = (text, ok = true, x = {}) => ({ text, ok, ...x })
const base = { rule_id: 'z', options: ['A', 'B'], correct_index: 1, common: true, why: ['', ''], rule_body: 'Nguyên văn quy định.', clip_scene: null, clip_url: null }
const STEPS = ['Chụp ảnh, báo lên nhóm', 'Thu dọn, vệ sinh chỗ rơi', 'Để riêng hàng móp lên pallet, đưa sang khu móp méo', 'Báo bao gói bù hàng vào pallet thiếu']
const DROP_BOARD = [{ kind: 'steps', title: 'Khi làm rơi hàng', lines: STEPS.map((s, i) => L(s, true, i ? {} : { hit: true })) }, { kind: 'dos', title: 'Khi làm rơi, đổ hàng', lines: [L('Tự ý vào lấy hàng của bao gói', false), L('Im lặng, không báo hàng hư hỏng', false)] },
  { kind: 'facts', title: 'Cần nhớ', lines: [L('Quy cách 140, móp 1 thùng thì nhập kho → 141 thùng', true, { then: '141 thùng' })] }]
const QS = {
  film: { ...base, id: 'f', rule_title: 'Làm rơi, đổ hàng', question: 'Câu có phim', clip_scene: 'drop', clip: { title: 'Khi làm rơi hàng', numbered: true, lines: STEPS.map(s => L(s)) }, board: DROP_BOARD },
  clip: { ...base, id: 'c', rule_title: 'Thuốc lá trong kho', question: 'Câu có clip', clip: { title: 'Thuốc lá', numbered: false, lines: [L('Hút thuốc trong lúc làm việc', false, { pic: 'thuoc_hutkho', hit: true }), L('Chỉ hút ở đúng nơi quy định')] },
    board: [{ kind: 'dos', title: 'Thuốc lá', lines: [L('Chỉ hút ở đúng nơi quy định'), L('Hút thuốc trong lúc làm việc', false, { hit: true })] }] },
  words: { ...base, id: 'w', rule_title: 'Đường đi bộ trong kho', question: 'Câu không có clip', clip: { title: 'Đi bộ trong kho', numbered: false, lines: [L('Đi tắt qua đường xe nâng', false, { hit: true }), L('Đi đúng đường dành cho người đi bộ')] },
    board: [{ kind: 'dos', title: 'Đi bộ trong kho', lines: [L('Đi đúng đường dành cho người đi bộ'), L('Đi tắt qua đường xe nâng', false, { hit: true })] },
      { kind: 'cases', title: 'Chiều cao chồng pallet', lines: [L('Để ở nơi tập kết → Cao tối đa 20 lớp', true, { then: 'Cao tối đa 20 lớp' }), L('Lên máy quấn → Cao tối đa 10 lớp', true, { then: 'Cao tối đa 10 lớp' })] }] },
}
const json = data => r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data }) })
const overflow = p => p.evaluate(() => { const d = document.querySelector('[role=dialog]') ?? document.body; return [...d.querySelectorAll('button,p,li,dd,dt,h4,figcaption')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1 || e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).display !== 'inline') }).length })

try {
  await dropRules()
  await restWrite('Warehouse', 'PATCH', `id=eq.${wh.id}`, { kpi_enabled: true })
  await restWrite('Employee', 'PATCH', `id=eq.${acc.id}`, { is_superadmin: false, job_title_id: drv.id, warehouse_id: wh.id, warehouse_scope: 'ASSIGNED', updated_at: now })
  const mk = async (name, body, qs) => { const id = randomUUID(); await restWrite('hr_rules', 'POST', '', { id, title: `${TAG} ${name}`, body, version: 1, is_active: true, is_draft: false, updated_at: now })
    for (const [i, q] of qs.entries()) await restWrite('hr_rule_questions', 'POST', '', { id: randomUUID(), rule_id: id, options: [], correct_index: 0, sort_order: i, is_active: true, updated_at: now, ...q }); return id }
  await mk('Quy trình mới', '1. Kiểm tra lốp xe\n2. Ký sổ bàn giao', [])
  const fullId = await mk('Bàn giao ca', 'Nguyên văn bàn giao ca.', [{ kind: 'who', question: 'Ai kiểm tra máy', data: { who: 'Hai xe nâng của hai ca', others: ['Bảo vệ'] } }, { kind: 'steps', question: 'Bàn giao ca', data: { steps: ['Xem máy', 'Ghi sổ', 'Báo nhóm'], pics: { 'Xem máy': 'sac_stop' } } }])
  await login()
  const H = { Authorization: `Bearer ${authToken()}` }
  const apiBoard = await (await fetch(`${BASE}/api/hr/rules/mine/${fullId}/board`, { headers: H })).json()
  check('[1] API gom đủ ý của quy định, các bước đứng trước', apiBoard.data?.map(s => s.kind).join() === 'steps,facts' && apiBoard.data[0].lines.length === 3, JSON.stringify(apiBoard).slice(0, 160))
  await restWrite('hr_rules', 'PATCH', `id=eq.${fullId}`, { is_draft: true }); const hid = await fetch(`${BASE}/api/hr/rules/mine/${fullId}/board`, { headers: H }); await restWrite('hr_rules', 'PATCH', `id=eq.${fullId}`, { is_draft: false })
  check('[2] Quy định còn nháp thì nhân viên không đọc được khung', hid.status === 404, String(hid.status))
  const user = (await (await fetch(`${BASE}/api/auth/me`, { headers: H })).json()).data.user
  browser = await chromium.launch()

  const run = async (w, h) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: w < 800, serviceWorkers: 'block' })
    await ctx.addInitScript(a => localStorage.setItem('wms-auth', a), JSON.stringify({ state: { user, isAuthenticated: true, token: authToken(), realtimeToken: null }, version: 0 }))
    const p = await ctx.newPage(); p.setDefaultTimeout(10000); p.on('pageerror', e => errs.push(String(e).slice(0, 160)))
    const shot = async n => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/board-${n}${w}.png` }) }
    const day = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10)
    await p.route('**/hr/quiz/today', json({ enabled: true, work_date: day, completed_at: now, asked: 1, correct: 1, month: null, questions: [{ ...QS.words, choice: 1 }] }))
    let cur = 'film'; await p.route('**/hr/quiz/practice', r => json({ questions: [QS[cur]] })(r))
    await p.goto(`${BASE}/hr/attendance`, { waitUntil: 'networkidle' }); await hideDevtools?.(p)
    await p.getByRole('button', { name: /Ôn đầu ca/ }).first().click()
    const q = p.locator('[role=dialog]').first(), card = q.locator('[data-testid=rule-clip]'), board = card.locator('[data-testid=rule-board]')
    const ask = async k => { cur = k; await q.getByRole('button', { name: /Luyện thêm|Luyện tiếp/ }).click(); await q.locator('[data-testid=quiz-question]', { hasText: QS[k].question }).waitFor(); await p.waitForTimeout(500); await q.getByRole('radio').first().click(); await card.waitFor() }
    const done = async () => { await q.getByRole('button', { name: 'Xem kết quả' }).click(); await q.locator('[data-testid=quiz-result]').waitFor() }
    const skip = card.getByRole('button', { name: 'Xem luôn quy trình' }).first()

    // Phim: tua tới gần cuối, hết phim phải ra khung tổng kết đủ các bước; xem lại được
    await ask('film'); const film = card.locator('[data-testid=rule-film]'); await film.scrollIntoViewIfNeeded(); await film.locator('video').evaluate(async v => { while (!(v.readyState >= 2)) await new Promise(r => setTimeout(r, 50)); v.currentTime = v.duration - 0.6; await v.play() })
    await board.waitFor({ timeout: 6000 }); await p.waitForTimeout(400); await board.scrollIntoViewIfNeeded(); await shot('film-end')
    const t = await board.innerText(), over = await overflow(p), noFilm = await film.count() === 0
    check(`[3] ${w}: phim hết → hình tổng kết đủ các bước, việc cấm và con số`, noFilm && STEPS.every(s => t.includes(s)) && /Tự ý vào lấy hàng/.test(t) && /141 thùng/.test(t) && over === 0, `${over} tràn`)
    await board.getByRole('button', { name: 'Xem lại phim' }).click(); await film.waitFor(); await film.scrollIntoViewIfNeeded(); await p.waitForTimeout(1200)
    const back = await film.locator('video').evaluate(v => !v.paused && v.currentTime < 4)
    await skip.click(); await board.waitFor(); await shot('skip')
    check(`[4] ${w}: xem lại phim được; "Xem luôn quy trình" bỏ qua phim và clip`, back && await card.locator('video').count() === 0 && await board.count() === 1, `chạy lại ${back}`)
    await card.getByRole('button', { name: 'Xem phim' }).click(); await film.waitFor(); await done()

    // Clip: khung quy trình chờ tới khi clip hết hoặc bấm "Xem luôn quy trình", mở ngay dưới clip; xem lớn hết clip thì phủ chữ tổng kết
    await ask('clip'); const waiting = await board.count() === 0; await card.locator('[data-testid=rule-pic]').getByRole('button', { name: /Xem lớn/ }).click()
    const zoom = p.locator('[data-testid=rule-pic-zoom]'), end = zoom.locator('[data-testid=clip-end]'); await end.waitFor({ timeout: 9000 }); await p.waitForTimeout(300); await shot('clip-end')
    const box = await end.evaluate(e => { const v = e.parentElement.getBoundingClientRect(), b = e.getBoundingClientRect(); return e.scrollHeight <= e.clientHeight + 1 && b.height <= v.height + 1 })
    const endText = await end.innerText(); await end.getByRole('button', { name: 'Xem luôn quy trình' }).click(); await zoom.waitFor({ state: 'detached' }); await board.waitFor(); await p.waitForTimeout(300)
    const jumped = await board.evaluate(e => { const r = e.getBoundingClientRect(); return r.top < innerHeight - 80 && r.bottom > 80 })
    check(`[5] ${w}: clip xem lớn kết bằng hình tổng kết, từ đó sang được quy trình`, waiting && /Hút thuốc trong lúc làm việc/.test(endText) && box && jumped, `chờ ${waiting} · ${box} · ${jumped}`)
    await done(); await ask('clip'); await skip.click(); await board.waitFor(); await p.waitForTimeout(300); await shot('clip')
    const both = await board.innerText()
    check(`[6] ${w}: "Xem luôn quy trình" mở khung ngay dưới clip, đủ cả dòng chưa có clip, nút tự ẩn`, await card.locator('[data-testid=rule-pic]').count() === 1 && await board.count() === 1 && await skip.count() === 0 && /Chỉ hút ở đúng nơi/.test(both) && /Hút thuốc trong lúc/.test(both) && await overflow(p) === 0, `${await overflow(p)} tràn`)
    await done()

    // Không có clip nào: chỉ có khung quy trình
    await ask('words'); await board.scrollIntoViewIfNeeded(); await shot('words')
    const small = await board.evaluate(b => [...b.querySelectorAll('p,span,dt,dd,h4')].filter(e => e.textContent.trim() && parseFloat(getComputedStyle(e).fontSize) < 12).length)
    check(`[7] ${w}: quy định không có clip → chỉ khung quy trình, không nút thừa, chữ đọc được`, await card.locator('video,img,[data-testid=rule-text]').count() === 0 && await skip.count() === 0 && /tối đa 10 lớp/.test(await board.innerText()) && !small && await overflow(p) === 0, `${small} chữ nhỏ`)
    await done(); await p.reload({ waitUntil: 'networkidle' }); await hideDevtools?.(p)

    // Sổ quy định của tôi (máy chủ thật): quy định vừa thêm chưa khai ý vẫn có khung, nguyên văn không in hai lần
    await p.getByRole('button', { name: /Quy định/ }).first().click(); const open = async n => { const b = q.getByRole('button', { name: new RegExp(`${TAG} ${n}`) }); await b.waitFor(); if (!(await q.locator('[data-testid=rule-board]', { hasText: `${TAG} ${n}` }).waitFor({ timeout: 1500 }).then(() => true, () => false))) await b.click(); const x = q.locator('[data-testid=rule-board]', { hasText: `${TAG} ${n}` }); await x.waitFor(); await p.waitForTimeout(300); await x.scrollIntoViewIfNeeded(); return x }
    const fresh = await open('Quy trình mới'); await shot('new-rule')
    const twice = (await q.innerText()).split('Ký sổ bàn giao').length - 1, ft = await fresh.innerText()
    const full = await (await open('Bàn giao ca')).innerText(); await shot('my-rule')
    check(`[8] ${w}: quy định vừa thêm tự có khung quy trình`, /Kiểm tra lốp xe/.test(ft) && twice === 1 && /Ghi sổ/.test(full) && /Hai xe nâng của hai ca/.test(full) && await overflow(p) === 0, `in ${twice} lần`)
    await ctx.close()
  }
  await Promise.all([run(360, 740), run(1280, 850)])
  check('[9] Không lỗi trình duyệt', !errs.length, errs.join(' | '))
} finally {
  await browser?.close()
  await dropRules()
  for (const t of ['hr_quiz_days', 'hr_quiz_state', 'hr_rule_acks']) await restWrite(t, 'DELETE', `employee_id=eq.${acc.id}`)
  await restWrite('Warehouse', 'PATCH', `id=eq.${wh.id}`, { kpi_enabled: wh.kpi_enabled })
}
finish('UI-RULE-BOARD')
