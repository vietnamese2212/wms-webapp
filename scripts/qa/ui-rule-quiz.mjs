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
// Đọc màn đáp án như mắt người: mỗi dòng đáp án ở trạng thái nào, có chữ gì, có tô nền không
const rows = q => q.getByRole('radio').evaluateAll(xs => xs.map(x => { const bg = getComputedStyle(x).backgroundColor; return { s: x.dataset.state, why: x.querySelector('[data-testid=quiz-why]')?.innerText ?? '', fill: !/, 0\)$|^rgb\(255, 255, 255\)$/.test(bg) } }))
/** Chỉ đáp án đúng tô nền; chữ nói rõ đáp án đúng và mình chọn cái nào; dòng còn lại không có lý do. Trả '' khi đạt. */
const calm = async (q, right, mine) => {
  const r = await rows(q), ok = r.every((x, i) => i === right ? x.s === 'right' && x.fill && x.why.startsWith(mine === right ? 'Bạn chọn đúng' : 'Đáp án đúng') : i === mine ? x.s === 'wrong' && !x.fill && x.why.startsWith('Bạn chọn') : x.s === 'rest' && !x.fill && !x.why)
  return ok && await q.locator('[data-testid=quiz-verdict]').innerText() === (mine === right ? 'Chính xác' : 'Chưa đúng') ? '' : JSON.stringify(r)
}
const at = async l => { const b = await l.boundingBox(); return [b.x, b.y, b.height].map(Math.round).join() }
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
  // Chọn clip cho dòng thứ hai rồi sửa chữ của dòng đó: clip phải đi theo
  await fact.getByTestId('pic-pick').nth(1).click(); const pd = p.getByTestId('pic-dialog'); await pd.waitFor()
  const nPics = await pd.locator('button[aria-pressed]').count(); await pd.getByPlaceholder(/Tìm clip/).fill('moi mot'); await p.waitForTimeout(200); await shot(p, 'pick1280')
  const nFound = await pd.locator('button[aria-pressed]').count(); await pd.getByRole('button', { name: 'Mối mọt', exact: true }).click(); await pd.waitFor({ state: 'hidden' })
  await cell('Trường hợp', 1).fill('Ngày lẻ trong tháng'); await cell('Trường hợp', 1).fill('Ngày lẻ')
  await fact.getByRole('button', { name: 'Xem câu sẽ hỏi' }).click()
  const pv = fact.locator('[data-testid=fact-preview]'); await pv.waitFor()
  const nV = await pv.locator('textarea').count()
  await pv.locator('[data-testid=rule-clip]').scrollIntoViewIfNeeded(); await p.waitForTimeout(3500); await shot(p, 'form1280')
  const clipText = await pv.locator('[data-testid=rule-clip]').innerText()
  check('[1] Khai hai trường hợp ⇒ sinh nhiều cách hỏi + clip', nV === 6 && /Ngày lẻ\s*→?\s*Không được đi làm/.test(clipText), `${nV} cách · ${clipText.replace(/\n/g, ' ').slice(0, 90)}`)
  await pv.locator('textarea').first().fill('Ngày chẵn có được đi làm không?')
  await pv.getByRole('checkbox').nth(5).uncheck()
  check('[2] Form máy tính không tràn ngang', await overflow(p) === 0, `${await overflow(p)} phần tử`)
  await dlg.getByRole('button', { name: 'Lưu' }).click(); await dlg.waitFor({ state: 'hidden' })
  const [saved] = await restAll('hr_rules', `select=id,is_draft,hr_rule_questions(id,kind,data)&title=eq.${encodeURIComponent(TITLE)}`)
  const d = saved?.hr_rule_questions?.[0]?.data
  check('[3] Lưu đúng ý, lời câu đã sửa và cách hỏi đã tắt', d?.rows?.length === 2 && Object.values(d.text ?? {})[0] === 'Ngày chẵn có được đi làm không?' && d.off?.length === 1 && JSON.stringify(d.pics) === '{"Ngày lẻ":"ber_moi"}', JSON.stringify(d).slice(0, 200))
  await p.getByText(TITLE).first().click(); await dlg.waitFor(); await p.waitForTimeout(500)
  check('[4] Mở lại thấy đúng phần đã khai, kể cả ảnh', await fact.getByPlaceholder('Trường hợp').nth(1).inputValue() === 'Ngày lẻ' && await fact.getByTestId('pic-pick').nth(1).locator('img').count() === 1 && await fact.getByTestId('pic-pick').nth(0).locator('img').count() === 0, '')
  check('[4b] Bảng chọn ảnh: đủ kho ảnh, gõ không dấu vẫn tìm ra', nPics > 100 && nFound > 0 && nFound < 6, `${nPics} ảnh, tìm được ${nFound}`)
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
  const q = p.locator('[role=dialog]'); await q.waitFor(); await q.locator('[data-testid=quiz-question]').waitFor(); await p.waitForTimeout(500); await shot(p, 'quiz390')
  const dayNow = async () => (await restAll('hr_quiz_days', `select=items,completed_at,correct&employee_id=eq.${acc.id}`))[0]
  const day = await dayNow(), N = day.items.length
  const seen = await q.innerText(), first = day.items[0]
  check('[9] Mỗi lần một câu, đúng nguyên văn, không lộ đáp án', N > 1 && await q.locator('[data-testid=quiz-question]').count() === 1 && seen.includes(first.question) && first.options.every(o => seen.includes(o)) && !seen.includes(day.items[1].question) && (await rows(q)).every(x => x.s === 'open' && !x.why && !x.fill) && await q.locator('[data-testid=rule-clip],[data-testid=quiz-verdict]').count() === 0, `${N} câu`)
  const nextBtn = q.getByRole('button', { name: /Câu tiếp theo|Xem kết quả/ })
  check('[9b] Chưa trả lời thì nút qua câu hiện nhưng chưa bấm được', await nextBtn.isDisabled(), '')
  const solve = async (i, right) => {
    await q.locator('[data-testid=quiz-question]', { hasText: i.question }).waitFor()
    await q.getByRole('radio').nth(right ? i.correct_index : (i.correct_index + 1) % i.options.length).click()
    await q.locator('[data-testid=quiz-feedback]').waitFor()
  }
  // Rớt mạng, máy chủ lỗi: báo lỗi, giữ nguyên câu, bấm lại được
  const nth = i => q.getByRole('radio').nth(i)
  await p.route('**/hr/quiz/answer', r => r.abort()); await nth(0).click(); await q.getByRole('alert').waitFor()
  const netErr = await q.getByRole('alert').innerText()
  await p.unroute('**/hr/quiz/answer'); await p.route('**/hr/quiz/answer', r => r.fulfill({ status: 503, contentType: 'application/json', body: '{"success":false,"error":{"code":"X","message":"Máy chủ đang bận"}}' }))
  await nth(0).click(); await q.getByText('Máy chủ đang bận').waitFor()
  check('[16] Rớt mạng / máy chủ lỗi → báo rõ, câu còn nguyên, bấm lại được', /kết nối|mạng/i.test(netErr) && await nth(0).isEnabled() && await nextBtn.isDisabled() && (await dayNow()).items.every(x => x.choice === undefined), netErr)
  await p.unroute('**/hr/quiz/answer')
  // Mạng chậm + bấm dồn dập hai đáp án: chỉ lần đầu được nhận
  let posts = 0; await p.route('**/hr/quiz/answer', async r => { posts++; await new Promise(z => setTimeout(z, 1200)); await r.continue() })
  const wrongI = (first.correct_index + 1) % first.options.length
  await nth(wrongI).click(); await shot(p, 'quiz390-pick'); await nth(first.correct_index).click({ force: true, timeout: 800 }).catch(() => {})
  await q.locator('[data-testid=quiz-feedback]').waitFor(); await p.unroute('**/hr/quiz/answer')
  check('[17] Mạng chậm, bấm liền hai đáp án → chỉ nhận lần đầu', posts === 1 && (await dayNow()).items[0].choice === wrongI, `${posts} lượt gửi`)
  await p.waitForTimeout(2500); await shot(p, 'quiz390-wrong')
  check('[10] Trả lời sai → báo ngay, chỉ ra đáp án đúng, có minh họa', !(await calm(q, first.correct_index, wrongI)) && await q.locator('[data-testid=rule-clip]').count() === 1 && await overflow(p) === 0, `${await calm(q, first.correct_index, wrongI)} · ${await overflow(p)} tràn`)
  await q.getByRole('button', { name: /Câu tiếp theo/ }).click()
  await solve(day.items[1], true); await p.waitForTimeout(600); await shot(p, 'quiz390-right')
  await p.waitForTimeout(4500)   // bản tự nhảy câu sang câu sau 3 giây
  const stay = (await q.locator('[data-testid=quiz-question]').innerText()) === day.items[1].question
  if (stay) await nextBtn.click()
  await q.locator('[data-testid=quiz-question]', { hasText: day.items[2].question }).waitFor()
  check('[19] Trả lời xong thì đứng yên, bấm mới sang câu tiếp', stay && await nextBtn.isDisabled(), stay ? '' : 'tự nhảy câu')
  // Thoát giữa chừng, tải lại trang ⇒ làm tiếp câu 3
  await p.setViewportSize({ width: 360, height: 740 }); await p.reload({ waitUntil: 'networkidle' }); await hideDevtools?.(p)
  const c2 = p.getByRole('button', { name: /Ôn đầu ca/ }).first()
  check('[13] Thoát ra vào lại: thẻ hiện đang làm dở', N < 3 || new RegExp(`Đang làm 2/${N} câu`).test(await c2.innerText()), await c2.innerText())
  await c2.click(); await q.waitFor()
  for (const i of day.items.slice(2)) { if (i !== day.items[2]) await q.getByRole('button', { name: /Câu tiếp theo/ }).click(); await solve(i, true) }
  await p.waitForTimeout(3600)   // lượt tải lại nền sau câu cuối không được làm mất phần giải thích
  check('[14] Câu cuối vẫn còn phần giải thích sau khi chốt bài', await q.locator('[data-testid=rule-clip]').count() === 1 && await overflow(p) === 0, '')
  await q.getByRole('button', { name: 'Xem kết quả' }).click(); await q.locator('[data-testid=quiz-result]').waitFor(); await p.waitForTimeout(1500); await shot(p, 'result360')
  const fin = await dayNow(), txt = await q.innerText()
  check('[11] Kết quả khớp số đã ghi, không tràn ở 360', !!fin.completed_at && fin.correct === N - 1 && txt.includes(`Đúng ${N - 1}/${N} câu`) && await overflow(p) === 0, `${fin.correct}/${N}`)
  // Luyện thêm: làm lại bao nhiêu lần cũng được, không đụng kết quả đã ghi
  const before = JSON.stringify(fin); let wrote = 0; p.on('request', r => { if (r.method() !== 'GET' && r.url().includes('/hr/quiz')) wrote++ })
  for (const [i, name] of ['Luyện thêm', 'Luyện tiếp'].entries()) {
    await q.getByRole('button', { name }).click(); await q.locator('[data-testid=quiz-question]').waitFor(); if (!i) await shot(p, 'practice360')
    const m = Number((await q.locator('header').innerText()).match(/1\/(\d+)/)?.[1] ?? 0)
    for (let k = 0; k < m; k++) { await q.getByRole('radio').first().click(); await q.locator('[data-testid=quiz-feedback]').waitFor(); await q.getByRole('button', { name: /Câu tiếp theo|Xem kết quả/ }).click(); await p.waitForTimeout(80) }
    await q.getByText('Bài luyện, không tính vào kết quả ôn.').waitFor()
  }
  await shot(p, 'practice-result360')
  check('[24] Luyện thêm hai lượt → có câu, tự chấm, không ghi gì', wrote === 0 && JSON.stringify(await dayNow()) === before && await overflow(p) === 0, `${wrote} lượt ghi`)
  // Màn đáp án có phim 3D: phim tự chạy, lý do chỉ ở đáp án đúng và đáp án vừa chọn, không tràn. Bộ câu thật rút ngẫu nhiên nên dựng sẵn một câu
  const FILM_Q = { id: 'x', rule_id: 'x', rule_title: 'Làm rơi, đổ hàng', question: 'Làm rơi hàng: việc đầu tiên phải làm là gì?', options: ['Thu dọn, vệ sinh chỗ rơi', 'Chụp ảnh, báo lên nhóm', 'Tự vào lấy hàng của bao gói bù vào', 'Báo bao gói bù hàng vào pallet thiếu'], correct_index: 1, common: true,
    why: ['Đây là bước 2/4.', 'Đây là bước 1/4.', 'Không nằm trong các bước đúng.', 'Đây là bước 4/4.'], rule_body: 'Nguyên văn quy định.', clip_scene: 'drop', clip_url: null,
    clip: { title: 'Làm rơi hàng', numbered: true, lines: ['Chụp ảnh, báo lên nhóm', 'Thu dọn, vệ sinh chỗ rơi', 'Để riêng hàng móp lên pallet, đưa sang khu móp méo', 'Báo bao gói bù hàng vào pallet thiếu'].map(text => ({ text, ok: true })) } }
  await p.route('**/hr/quiz/practice', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data: { questions: [FILM_Q] } }) }))
  for (const [w, h] of [[360, 740], [1280, 850]]) {
    await p.setViewportSize({ width: w, height: h })
    await q.getByRole('button', { name: 'Luyện tiếp' }).click(); await q.locator('[data-testid=quiz-question]', { hasText: FILM_Q.question }).waitFor(); await p.waitForTimeout(500); await shot(p, `film-ask${w}`)
    await q.getByRole('radio').first().click(); const film = q.locator('[data-testid=rule-film]'); await film.waitFor()
    if (w < 800) await film.scrollIntoViewIfNeeded()
    await p.waitForFunction(() => document.querySelector('video[data-rule-film]')?.currentTime > 0.5, null, { timeout: 8000 }).catch(() => {})
    const ran = await film.locator('video').evaluate(v => v.currentTime)
    await film.getByRole('button', { name: /Chụp ảnh/ }).click(); await p.waitForTimeout(1500)
    const cap = await film.innerText(), why = await q.locator('[data-testid=quiz-why]').evaluateAll(xs => xs.filter(x => x.offsetParent).length)
    await q.locator('[data-testid=quiz-question]').scrollIntoViewIfNeeded(); await shot(p, `film-done${w}`); await film.scrollIntoViewIfNeeded(); await shot(p, `film-play${w}`)
    check(`[25] Màn đáp án ${w}: phim tự chạy, bước chụp ảnh xem được, lý do ở hai dòng cần đọc, không tràn`, ran > 0.5 && /Chụp ảnh, báo lên nhóm/.test(cap) && why === 2 && !(await calm(q, 1, 0)) && await overflow(p) === 0, `${ran.toFixed(1)} giây · ${why} lý do · ${await overflow(p)} tràn`)
    await q.getByRole('button', { name: 'Xem kết quả' }).click(); await q.locator('[data-testid=quiz-result]').waitFor()
  }
  // Minh họa: mỗi lúc MỘT hình. Dòng vừa hỏi chạy trước, khung quy trình chờ tới khi clip hết, các dòng khác nằm sau nút lật
  const serve = async x => { await p.unroute('**/hr/quiz/practice'); await p.route('**/hr/quiz/practice', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data: { questions: [x] } }) })) }
  const ask = async x => { await serve(x); await q.getByRole('button', { name: 'Luyện tiếp' }).click(); await q.locator('[data-testid=quiz-question]', { hasText: x.question }).waitFor(); await p.waitForTimeout(500) }
  const done = async () => { await q.getByRole('button', { name: 'Xem kết quả' }).click(); await q.locator('[data-testid=quiz-result]').waitFor() }
  const pics = q.locator('[data-testid=rule-pic]'), boardAt = q.locator('[data-testid=rule-board]')
  const frame = () => p.evaluate(() => { const f = document.querySelector('[data-testid=quiz-feedback]'), v = [...f.querySelectorAll('video')]; return { on: v.filter(x => !x.paused && !x.ended && x.currentTime > 0).length, n: v.length, pic: f.querySelector('[data-testid=rule-pic]')?.dataset.pic ?? '', pics: f.querySelectorAll('[data-testid=rule-pic]').length, board: f.querySelectorAll('[data-testid=rule-board]').length } })
  const watch = async (stop, max = 9000) => { const o = [], t0 = Date.now(); while (Date.now() - t0 < max) { const x = await frame(); o.push(x); if (stop(x)) break; await p.waitForTimeout(80) } return o }
  const PIC_Q = { id: 'y', rule_id: 'y', rule_title: 'Nhận pallet', question: 'Pallet mất 3 gù thì thế nào?', options: ['Dùng tiếp', 'Lập biên bản'], correct_index: 1, common: true, why: ['', ''], rule_body: 'Nguyên văn quy định.', clip_scene: null, clip_url: null,
    clip: { title: 'Nhận pallet', numbered: false, lines: [['Pallet bị mối mọt', 'ber_moi'], ['Pallet mất 3 gù', 'ber_gu', true], ['Pallet quá bẩn', 'ber_ban'], ['Pallet có mùi lạ', 'ma_khong_co']].map(([w, pic, hit]) => ({ text: `${w} → Lập biên bản`, then: 'Lập biên bản', ok: true, pic, ...(hit ? { hit } : {}) })) } }
  for (const [w, h] of [[360, 740], [1280, 850]]) {
    await p.setViewportSize({ width: w, height: h }); await ask(PIC_Q)
    await q.getByRole('radio').first().click(); await pics.waitFor(); await pics.scrollIntoViewIfNeeded()
    const log = await watch(x => x.board > 0), lone = log.slice(0, -1)
    const poster = await pics.locator('img').evaluate(x => x.naturalWidth), b0 = (await boardAt.count()) === 1 && /mùi lạ/.test(await boardAt.innerText()); await shot(p, `pics${w}`)
    await p.waitForTimeout(1200); const stays = (await frame()).pic === 'ber_gu'
    check(`[27] Minh họa ở ${w}: một hình một lúc, dòng vừa hỏi chạy trước, hết clip mới mở khung quy trình, không tự lật`, lone.some(x => x.on === 1) && log.every(x => x.n <= 1 && x.pics === 1 && x.pic === 'ber_gu') && lone.every(x => !x.board) && b0 && stays, JSON.stringify(log.at(-1)))
    await q.getByRole('button', { name: 'Clip sau' }).click(); await pics.scrollIntoViewIfNeeded(); const two = await watch(x => x.pic === 'ber_moi' && x.on === 1 || x.pic === 'ber_ban' && x.on === 1)
    const turned = two.at(-1).pic === 'ber_ban' && /3\/3/.test(await pics.innerText()) && await q.getByRole('button', { name: 'Clip sau' }).isDisabled()
    await pics.getByRole('button', { name: /Xem lớn/ }).click(); const zoom = p.locator('[data-testid=rule-pic-zoom]'); await zoom.waitFor(); await p.waitForTimeout(1500); await shot(p, `zoom${w}`)
    const live = await zoom.locator('video').evaluate(v => v.currentTime), lay = await p.evaluate(() => [...document.querySelectorAll('video')].filter(v => !v.paused && !v.ended).length)
    await zoom.getByRole('button', { name: 'Xem lại' }).waitFor({ timeout: 8000 }); await zoom.getByRole('button', { name: 'Xem lại' }).click(); await p.waitForTimeout(500)
    const again = await zoom.locator('video').evaluate(v => !v.paused && v.currentTime < 3)
    const zOver = await zoom.evaluate(z => { const r = z.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth || r.bottom > innerHeight })
    await p.keyboard.press('Enter'); await p.waitForTimeout(300); if (await zoom.count()) await p.keyboard.press('Escape'); await zoom.waitFor({ state: 'detached' })
    const still = await q.locator('[data-testid=quiz-question]', { hasText: PIC_Q.question }).count() === 1 && await q.locator('[data-testid=quiz-feedback]').count() === 1
    check(`[26] Lật clip và xem lớn ở ${w}: ảnh bìa tải được, lật sang dòng khác, xem lớn chạy + xem lại được, không nhảy câu`, poster >= 800 && turned && live > 0.5 && lay <= 1 && again && !zOver && still && await overflow(p) === 0, `bìa ${poster} · lật ${turned} · xem lớn ${live.toFixed(1)} giây · ${lay} clip chạy${still ? '' : ' · nhảy câu'}`)
    await done()
  }
  // Clip hỏng thì còn ảnh bìa và khung quy trình mở ra; người đặt "giảm chuyển động" thì clip không tự chạy
  const open = async x => { await ask(x); await q.getByRole('radio').first().click(); await pics.waitFor(); await pics.scrollIntoViewIfNeeded() }
  await p.route('**/rule-clips/ber_gu-*', r => r.abort()); await open(PIC_Q)
  const passed = await boardAt.waitFor({ timeout: 6000 }).then(() => true, () => false), alone = await pics.evaluate(x => !x.querySelector('video') && x.querySelector('img').naturalWidth >= 800)
  await done(); await p.unroute('**/rule-clips/ber_gu-*'); await p.emulateMedia({ reducedMotion: 'reduce' }); await open(PIC_Q); await p.waitForTimeout(1500)
  const quiet = await pics.locator('video').count() === 0 && await q.getByRole('button', { name: 'Xem luôn quy trình' }).count() === 1; await done(); await p.emulateMedia({ reducedMotion: null })
  check('[28] Clip hỏng → còn ảnh bìa, quy trình vẫn mở; giảm chuyển động → không tự chạy', passed && alone && quiet, `${passed} · ${alone} · ${quiet}`)
  // Câu có cả phim lẫn clip: clip của dòng vừa hỏi trước, phim sau nút bấm, không lúc nào hai hình
  await open({ ...PIC_Q, clip_scene: 'drop' }); const clip1 = await watch(x => x.on === 1); await q.getByRole('button', { name: 'Xem phim' }).click(); await q.locator('video[data-rule-film]').scrollIntoViewIfNeeded()
  const film1 = await watch(x => x.on === 1 && !x.pics); await done()
  // Chuỗi bước: hết clip bước này tự sang bước kế, hết bước cuối mới ra khung quy trình
  await open({ ...PIC_Q, question: 'Bước đầu tiên là gì?', clip: { title: 'Các bước', numbered: true, lines: [{ text: 'Chụp ảnh', ok: true, pic: 'roi_chup' }, { text: 'Thu dọn', ok: true, pic: 'roi_don' }] } })
  const steps = await watch(x => x.board > 0, 16000), chain = [...new Set(steps.map(x => x.pic))].join(); await done()
  check('[29] Có cả phim và clip → mỗi lúc một hình; chuỗi bước tự chạy lần lượt', clip1.at(-1).pic === 'ber_gu' && film1.at(-1).on === 1 && [...clip1, ...film1, ...steps].every(x => x.on <= 1 && x.pics <= 1) && chain === 'roi_chup,roi_don' && steps.at(-1).board === 1, chain)
  // Câu "việc nào KHÔNG được làm": đáp án đúng là một việc cấm. Xanh / đỏ chỉ nói đúng / sai của câu trả lời, không xuất hiện thêm trên hình
  const NEG_Q = { ...PIC_Q, id: 'n', rule_title: 'Nâng hàng', question: 'Nâng hàng: việc nào KHÔNG được làm?', options: ['Hàng quá tải thì chia ra nhiều lượt', 'Đưa càng vào hết pallet', 'Thấy hàng lệch thì hạ xuống', 'Nâng hàng lệch hẳn về một bên càng'], correct_index: 3, why: ['Việc này đúng quy định.', 'Việc này đúng quy định.', 'Việc này đúng quy định.', 'Việc này không được làm.'],
    clip: { title: 'Nâng hàng', numbered: false, lines: [{ text: 'Nâng hàng lệch hẳn về một bên càng', ok: false, hit: true, pic: 'nang_lech' }, { text: 'Hàng quá tải thì chia ra nhiều lượt', ok: true, pic: 'nang_chia' }] } }
  for (const [w, h] of [[360, 740], [390, 844], [1280, 850]]) {
    await p.setViewportSize({ width: w, height: h }); await ask(NEG_Q); const was = await at(nextBtn)
    await q.getByRole('radio').first().click(); await pics.waitFor(); await p.waitForTimeout(400); await shot(p, `neg${w}`)
    const moved = await at(nextBtn) !== was, tone = await calm(q, 3, 0)
    const seenRight = await q.locator('[data-state=right]').evaluate(x => { const r = x.getBoundingClientRect(), b = document.querySelector('[data-testid=quiz-verdict]').closest('footer').getBoundingClientRect(); return r.top >= 0 && r.bottom <= b.top + 1 })
    const loud = await q.locator('[data-testid=rule-clip]').evaluate(c => [c, ...c.querySelectorAll('*')].filter(e => { const s = getComputedStyle(e); return [s.color, s.backgroundColor, s.borderTopColor].some(v => { const m = v.match(/[\d.]+/g)?.map(Number) ?? []; if (m[3] === 0) return false; const [r, g, b] = m; return r - Math.max(g, b) > 60 || g - Math.max(r, b) > 40 }) }).map(e => e.textContent.slice(0, 30)))
    const small = w > 800 ? [] : await q.evaluate(d => [...d.querySelectorAll('button,summary,a')].filter(e => { const r = e.getBoundingClientRect(); return r.width && !e.disabled && !e.closest('[role=radiogroup]') && (r.height < 44 || r.width < 44) }).map(e => `${e.getAttribute('aria-label') || e.innerText || e.className.slice(0, 40)} ${Math.round(e.getBoundingClientRect().height)}`))
    check(`[30] Một cái nhìn là hiểu ở ${w}: chỉ đáp án đúng tô nền và nằm trong màn, hình minh họa không có xanh / đỏ, nút đi tiếp không đổi chỗ, nút đủ lớn`, !tone && seenRight && !loud.length && !moved && !small.length && await overflow(p) === 0, [tone, seenRight ? '' : 'đáp án đúng bị che', loud.join(' / '), moved ? 'nút đổi chỗ' : '', small.join(' / ')].filter(Boolean).join(' · '))
    await done(); const res = q.locator('[data-testid=quiz-result]'), shut = await res.locator('[data-testid=rule-clip],video').count() === 0, text = await res.innerText()
    await res.locator('button[aria-expanded]').first().click(); await res.locator('[data-testid=rule-clip]').waitFor(); await p.waitForTimeout(400); await shot(p, `neg-result${w}`)
    check(`[31] Màn kết quả ở ${w}: câu sai ghi sẵn mình chọn gì và đáp án, minh họa chỉ mở khi bấm`, shut && text.includes('Bạn chọn: ' + NEG_Q.options[0]) && /Đáp án đúng:\s*Nâng hàng lệch/.test(text) && await res.locator('[data-testid=rule-pic]').count() === 1 && await overflow(p) === 0, shut ? '' : 'minh họa tự mở')
  }
  await p.waitForTimeout(400); await shot(p, 'result1280')
  await p.context().close()
  // Máy tính: làm cả bài chỉ bằng bàn phím
  await restWrite('hr_quiz_days', 'DELETE', `employee_id=eq.${acc.id}`)
  p = await session(drvJt, 'ASSIGNED', { width: 1280, height: 850 })
  await p.goto(`${BASE}/hr/attendance`, { waitUntil: 'networkidle' }); await hideDevtools?.(p)
  await p.getByRole('button', { name: /Ôn đầu ca/ }).first().click(); const k = p.locator('[role=dialog]'); await k.locator('[data-testid=quiz-question]').waitFor(); await p.waitForTimeout(300); await shot(p, 'quiz1280')
  const kd = await dayNow()
  // Máy khác vừa trả lời câu đầu trong lúc màn này đang mở
  const api = (path, body) => fetch(`${BASE}/api${path}`, { method: 'POST', headers: { Authorization: `Bearer ${authToken()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json())
  for (const i of kd.items.slice(0, 1)) await api('/hr/quiz/answer', { question_id: i.question_id, choice: i.correct_index })
  for (const [n, i] of kd.items.entries()) {
    await k.locator('[data-testid=quiz-question]', { hasText: i.question }).waitFor()
    await p.keyboard.press(String(i.correct_index + 1)); await k.locator('[data-testid=quiz-feedback]').waitFor()
    if (n === 0) { await p.waitForTimeout(1200); await shot(p, 'quiz1280-right') }
    await p.keyboard.press('Enter')
  }
  await k.locator('[data-testid=quiz-result]').waitFor()
  check('[18] Máy khác đã trả lời câu này → giữ kết quả cũ, vẫn qua câu được', (await dayNow()).items[0].choice === kd.items[0].correct_index, '')
  check('[15] Máy tính: chọn và đi tiếp bằng bàn phím, đúng hết', (await dayNow()).correct === kd.items.length && /Đúng hết/.test(await k.innerText()), '')
  await p.context().close()
  // App để mở qua đêm: bộ nhớ còn bài HÔM QUA đã ôn xong. Mở bài / quay lại app phải ra bài hôm nay
  await restWrite('hr_quiz_days', 'DELETE', `employee_id=eq.${acc.id}`)
  p = await session(drvJt, 'ASSIGNED', { width: 390, height: 800 })
  const old = { enabled: true, work_date: new Date(Date.now() + 7 * 3600e3 - 864e5).toISOString().slice(0, 10), completed_at: new Date(Date.now() - 864e5).toISOString(), asked: kd.items.length, correct: kd.items.length, month: null,
    questions: kd.items.map(i => ({ id: i.question_id, rule_id: i.rule_id, question: i.question, options: i.options, rule_title: i.rule_title, choice: i.correct_index, correct_index: i.correct_index })) }
  const stale = r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data: old }) })
  const openStale = async () => { await p.route('**/hr/quiz/today', stale); await p.goto(`${BASE}/hr/attendance`, { waitUntil: 'networkidle' }); await hideDevtools?.(p); await p.evaluate(() => localStorage.length); await p.getByText('Đã ôn').first().waitFor(); await p.unroute('**/hr/quiz/today') }
  await openStale()
  await p.evaluate(() => window.dispatchEvent(new Event('visibilitychange'))); await p.waitForTimeout(2500)
  const line = await p.getByRole('button', { name: /Ôn đầu ca/ }).first().innerText()
  check('[20] Quay lại app sang ngày mới → thẻ báo chưa ôn hôm nay', /chưa ôn hôm nay/.test(line), line.replace(/\n/g, ' '))
  await openStale(); await p.getByRole('button', { name: /Ôn đầu ca/ }).first().click()
  const m = p.locator('[role=dialog]'), mq = m.locator('[data-testid=quiz-question]')
  const fresh = await mq.waitFor({ timeout: 5000 }).then(() => true, () => false)
  check('[21] Mở bài khi bộ nhớ còn bài hôm qua → vào câu 1 của hôm nay', fresh && /1\/\d/.test(await m.locator('header').innerText()), fresh ? '' : (await m.innerText()).slice(0, 60))
  if (fresh) {
    const td = await dayNow(); let sent = 0; p.on('request', r => { if (r.url().endsWith('/hr/quiz/answer')) sent++ })
    const ask = async i => { await mq.filter({ hasText: i.question }).waitFor(); await m.getByRole('radio').nth((i.correct_index + 1) % i.options.length).click(); await m.locator('[data-testid=quiz-feedback]').waitFor() }
    await ask(td.items[0])
    // Chạm đúng lúc màn vừa đổi câu: cú chạm đó nhắm vào câu cũ, không được tính là trả lời câu mới
    await p.evaluate(async () => { document.querySelector('[data-quiz-main]').click(); await new Promise(z => setTimeout(z, 120)); document.querySelector('[role=radio]').click() }); await p.waitForTimeout(900)
    check('[22] Chạm rơi vào câu vừa hiện → không bị tính là trả lời', sent === 1 && await m.locator('[data-testid=quiz-feedback]').count() === 0, `${sent} lượt gửi`)
  }
  check('[12] Không lỗi trình duyệt (lái xe)', !p.errs.length, p.errs.join(' | '))
} finally {
  await browser.close()
  await dropRule()
  for (const t of ['hr_quiz_days', 'hr_quiz_state', 'hr_rule_acks']) await restWrite(t, 'DELETE', `employee_id=eq.${acc.id}`)
  await restWrite('Warehouse', 'PATCH', `id=eq.${wh.id}`, { kpi_enabled: wh.kpi_enabled })
}
finish('UI-RULE-QUIZ')
