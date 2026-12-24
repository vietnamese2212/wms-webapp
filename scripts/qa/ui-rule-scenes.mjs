// CẢNH HOẠT HÌNH (hình vẽ + phim 3D) + KẾT QUẢ ÔN THÁNG trên trình duyệt (23/12/2026): quản lý chọn từng cảnh trong form, mỗi cảnh chạy đủ nhịp, chữ không tràn khung;
// báo cáo ôn có chuyên cần / độ thuộc; phần cấu hình đánh giá. Chức danh thật, không superadmin. Chạy: node scripts/localdb/qa.mjs ui-rule-scenes.mjs
import { createRequire } from 'module'
import { join } from 'path'
import { login, check, finish, restAll, restWrite, authToken } from './lib.mjs'
import { hideDevtools } from './ui-hide-devtools.mjs'

if (process.env.QA_LOCALDB !== '1') { console.log('⏭  chỉ chạy tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
const { chromium } = createRequire(join(process.env.PLAYWRIGHT_DIR || 'E:/All App/CLAUDECODE/bravo-misa-sync', 'x.js'))('playwright')
const BASE = process.env.QA_BASE_URL, email = process.env.QA_ADMIN_EMAIL, SHOTS = process.env.SHOTS
const LABELS = ['Rút sạc xe nâng', 'Làm rơi hàng', 'Quét tem khi dồn hàng', 'Hàng lạnh lên xe tải', 'Cân xe bị lệch']
const FILMS = ['Rút sạc xe nâng', 'Làm rơi hàng']
const [wh] = await restAll('Warehouse', `select=id,kpi_enabled&name=eq.${encodeURIComponent('Kho Ba Vì')}`)
const mgrJt = (await restAll('JobTitle', 'select=id,name,module_permissions')).find(j => j.module_permissions?.hr_rules?.includes('manage') && j.module_permissions?.staff_kpi?.includes('configure'))
const [acc] = await restAll('Employee', `select=id&email=eq.${encodeURIComponent(email)}`)
await restWrite('Warehouse', 'PATCH', `id=eq.${wh.id}`, { kpi_enabled: true })
await restWrite('Employee', 'PATCH', `id=eq.${acc.id}`, { is_superadmin: false, job_title_id: mgrJt.id, warehouse_id: wh.id, warehouse_scope: 'NATIONAL', updated_at: new Date().toISOString() })
await login()
const user = (await (await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${authToken()}` } })).json()).data.user
const browser = await chromium.launch()
const open = async (viewport) => {
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block' })
  await ctx.addInitScript(a => { if (!localStorage.getItem('wms-auth')) localStorage.setItem('wms-auth', a) }, JSON.stringify({ state: { user, isAuthenticated: true, token: authToken(), realtimeToken: null }, version: 0 }))
  const p = await ctx.newPage(); p.setDefaultTimeout(10000); p.errs = []; p.on('pageerror', e => p.errs.push(String(e).slice(0, 160)))
  return p
}
const shot = async (p, n, loc) => { if (SHOTS) await (loc ?? p).screenshot({ path: `${SHOTS}/${n}.png` }) }
try {
  // Mỗi cảnh một tab chạy song song: 5 cảnh × 9 giây
  await Promise.all(LABELS.map(async (label, k) => {
    const p = await open(k % 2 ? { width: 1280, height: 850 } : { width: 360, height: 760 })
    await p.goto(`${BASE}/hr/rules`, { waitUntil: 'networkidle' }); await hideDevtools?.(p)
    await p.getByRole('button', { name: /Thêm quy định/ }).first().click()
    const dlg = p.locator('[role=dialog]'); await dlg.waitFor()
    await dlg.getByText('Chỉ clip chữ').first().click()
    await p.getByText(label, { exact: true }).last().click()
    if (FILMS.includes(label)) {
      const film = dlg.locator('[data-testid=rule-film]'); await film.waitFor(); await film.scrollIntoViewIfNeeded()
      const segs = film.getByRole('button', { name: /^Xem đoạn/ }), n = await segs.count(), bad = []
      for (let s = 0; s < n; s++) {
        await segs.nth(s).click(); await p.waitForTimeout(900)
        const v = await film.locator('video').evaluate(x => ({ t: x.currentTime, run: !x.paused && x.readyState >= 2, d: x.duration }))
        const step = Number(await film.getAttribute('data-step'))
        if (step !== s || !v.run || !(v.t > 0) || !(v.d > 20)) bad.push(`${s}:${JSON.stringify(v)}/${step}`)
        await shot(p, `film${k}-${s}`, film)
      }
      await film.getByRole('button', { name: 'Tạm dừng' }).click()
      const still = await film.locator('video').evaluate(x => x.paused)
      const over = await film.evaluate(d => { const f = d.getBoundingClientRect(); return [...d.querySelectorAll('button,p')].filter(e => { const r = e.getBoundingClientRect(); return r.right > f.right + 1 || r.left < f.left - 1 }).length })
      check(`[C${k + 1}] ${label}: phim phát được, bấm đoạn nào ra đoạn đó, dừng được`, n >= 5 && !bad.length && still && !over && !p.errs.length, `${n} đoạn · ${bad.join(' ')} · ${over} tràn · ${p.errs.join(' | ')}`)
      await p.context().close(); return
    }
    const sc = dlg.locator('[data-testid=rule-scene]'); await sc.waitFor(); await sc.scrollIntoViewIfNeeded()
    const total = (await sc.getAttribute('aria-label')).split(';').length
    let clipped = 0
    for (let s = 1; s <= total; s++) {
      await p.locator(`[data-testid=rule-scene][data-step="${s}"]`).waitFor()
      await p.waitForTimeout(1300); await shot(p, `scene${k}-${s}`, sc)
      // Chữ trong hình phải nằm trong khung vẽ
      clipped += await sc.evaluate(d => { const f = d.querySelector('svg').getBoundingClientRect(); return [...d.querySelectorAll('svg text')].filter(t => { let o = 1, e = t; while (e && e.tagName !== 'svg') { o *= Number(getComputedStyle(e).opacity); e = e.parentElement } const r = t.getBoundingClientRect(); return o > 0.1 && (r.left < f.left - 1 || r.right > f.right + 1 || r.top < f.top - 1) }).length })
    }
    check(`[C${k + 1}] ${label}: chạy đủ ${total} nhịp, chữ nằm trong khung`, total >= 3 && clipped === 0 && !p.errs.length, `${clipped} chữ ra ngoài · ${p.errs.join(' | ')}`)
    await p.context().close()
  }))
  for (const [w, h] of [[1280, 850], [360, 760]]) {
    const p = await open({ width: w, height: h })
    await p.goto(`${BASE}/hr/rules`, { waitUntil: 'networkidle' }); await hideDevtools?.(p)
    await p.getByRole('tab', { name: /Báo cáo ôn/ }).or(p.getByRole('button', { name: /Báo cáo ôn/ })).first().click()
    await p.getByText('Độ thuộc').first().waitFor(); await p.waitForTimeout(800); await shot(p, `report${w}`)
    check(`[R${w}] Báo cáo ôn có Chuyên cần và Độ thuộc`, await p.getByText('Chuyên cần').count() >= 2 && await p.getByText('Độ thuộc').count() >= 2 && !p.errs.length, p.errs.join(' | '))
    await p.goto(`${BASE}/hr/kpi`, { waitUntil: 'networkidle' })
    await p.getByRole('tab', { name: /Cấu hình/ }).or(p.getByRole('button', { name: /Cấu hình/ })).first().click(); await p.waitForTimeout(600)
    await p.getByRole('button', { name: 'Sửa', exact: true }).first().click()
    const dlg = p.locator('[role=dialog]'); await dlg.waitFor()
    await dlg.getByText('Đánh giá kết quả ôn').scrollIntoViewIfNeeded()
    const row = dlg.getByText('Tính vào điểm KPI'); await row.waitFor()
    const before = await dlg.getByText('Điểm cộng khi đạt').count()
    await row.locator('xpath=ancestor::*[.//button[@role="switch"]][1]').getByRole('switch').first().click()
    await p.waitForTimeout(300); await dlg.getByText('Số ý tối thiểu').scrollIntoViewIfNeeded(); await shot(p, `config${w}`)
    check(`[K${w}] Cấu hình đánh giá: mặc định tắt, bật thì hiện ô điểm cộng`, before === 0 && await dlg.getByText('Điểm cộng khi đạt').count() === 1 && !p.errs.length, `${before} · ${p.errs.join(' | ')}`)
    await p.context().close()
  }
} finally {
  await browser.close()
  await restWrite('Warehouse', 'PATCH', `id=eq.${wh.id}`, { kpi_enabled: wh.kpi_enabled })
}
finish('UI-RULE-SCENES')
