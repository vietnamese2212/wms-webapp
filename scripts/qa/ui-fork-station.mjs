// TRẠM CAMERA XE NÂNG trên trình duyệt thật (01/01/2027), chức danh Lái xe nâng. Chương trình nối camera được giả ngay trong trình duyệt nên không cần camera, chạy dưới một phút.
// Gác: Automation nhớ tab lần trước · máy chủ trục trặc lúc Tự ghi thì tự thử lại và ghi được · mã tem thấy đủ số pallet · màn hẹp thấy việc trước hình camera.
// Chạy: node scripts/localdb/qa.mjs ui-fork-station.mjs (cần backend + frontend tại máy). SHOTS=<thư mục> để lưu ảnh.
import { createRequire } from 'module'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { login, api, check, finish, restAll, restWrite, BASE } from './lib.mjs'
import { hideDevtools } from './ui-hide-devtools.mjs'
if (process.env.QA_LOCALDB !== '1') { console.log('⏭  chỉ chạy tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
const { chromium } = createRequire(join(process.env.PLAYWRIGHT_DIR || 'E:/All App/CLAUDECODE/bravo-misa-sync', 'x.js'))('playwright')
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const SHOTS = process.env.SHOTS, now = () => new Date().toISOString()
async function cleanup() {
  const whs = (await restAll('Warehouse', 'select=id&code=like.QAUIF*')).map(w => w.id), inWh = `warehouse_id=in.(${whs.join(',')})`
  for (const e of await restAll('Employee', 'select=id&email=like.qauif*')) await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`)
  await restWrite('automation_fork_moves', 'DELETE', 'station_code=like.QAUIF*')
  if (whs.length) for (const t of ['automation_fork_orders', 'StocktakeLog', 'InventoryEntry', 'ProductionImport', 'Location']) await restWrite(t, 'DELETE', inWh)
  await restWrite('Employee', 'DELETE', 'email=like.qauif*'); await restWrite('auth_login_events', 'DELETE', 'email=like.qauif*').catch(() => {})
  await restWrite('Material', 'DELETE', 'material_code=like.9900078*'); await restWrite('Warehouse', 'DELETE', 'code=like.QAUIF*')
  for (const k of await restAll('ApiKey', 'select=id&name=like.QAUIF*')) { await api(`/wms/integration-keys/${k.id}/revoke`, 'PATCH'); await api(`/wms/integration-keys/${k.id}`, 'DELETE') }
}
await login(); await cleanup()
let br; const errs = []
try {
  const wh = randomUUID(), category = (await restAll('LookupValue', 'select=value,meta&type=eq.warehouse_type&order=value')).find(t => t.meta?.requires_ncc !== true)?.value
  await restWrite('Warehouse', 'POST', null, { id: wh, code: 'QAUIF_A', name: 'Kho thử trạm xe nâng', warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, camera_model: 'sentech', updated_at: now() })
  await restWrite('Material', 'POST', null, { id: randomUUID(), material_code: '99000781', short_name: 'Sữa chua uống cam 180ml', material_description: 'x', category, base_unit: 'EA', entry_unit: 'CAR', units_per_carton: 48, cartons_per_pallet: 110, shelf_life_days: 180, is_active: true, updated_at: now() })
  await restWrite('Location', 'POST', null, ['F-A01', 'F-A02'].map(c => ({ id: randomUUID(), location_code: c, row: 'F', shelf: c.slice(2), warehouse_id: wh, max_pallets: 20, is_active: true, sub_code: c, categories: [category], updated_at: now() })))
  const key = (await api('/wms/integration-keys', 'POST', { name: 'QAUIF khoa', scopes: ['automation:write'] })).j?.data?.key
  const pw = 'Qa' + randomUUID().slice(0, 10) + '!', [jt] = await restAll('JobTitle', `select=id&name=eq.${encodeURIComponent('Lái xe nâng')}`), id = randomUUID()
  await restWrite('Employee', 'POST', '', { id, employee_code: 'QAUIF1', name: 'Trần Văn Nam', email: 'qauif1@test.local', password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jt.id, warehouse_id: wh, warehouse_scope: 'ASSIGNED', updated_at: now() })
  await restWrite('UserWarehouseAccess', 'POST', '', { id: randomUUID(), employee_id: id, warehouse_id: wh })
  const token = (await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'qauif1@test.local', password: pw }) })).json()).data.token
  const user = (await (await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).json()).data.user
  const d = new Date(Date.now() - 86400000), dd = [d.getDate(), d.getMonth() + 1, d.getFullYear() % 100].map(x => String(x).padStart(2, '0')).join(''), tem = n => `${dd}_99000781_5_P_${n}_D`
  const send = rows => fetch(`${BASE}/api/integration/v1/automation/fork`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': key }, body: JSON.stringify({ station_code: 'QAUIF1', warehouse_id: wh, rows }) })
  const move = (i, code, loc, x = {}) => ({ type: 'move', id: 'u' + i, start: Date.now() - 9000, end: Date.now() - 4000 + i, codes: code ? [{ text: code, reads: 9 }] : [], from: null, loc, sure: true, ...x })

  // chương trình nối giả
  const cfg = { on: true, rotate: 90, maxMs: 1.5, open: 0, load: 0, auto: false }; let last = 1
  const state = () => ({ cfg, dir: 'C:/thu', camera: 'READY', today: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }), now: Date.now(), stale: false, blocked: false, since: 0, detail: 40, limit: 15, measured: false, measuring: null, decoding: true,
    light: { exposure: 500, gain: 1 }, blind: false, carry: null, settling: false, near: { pallet: null, location: null }, places: 2, upload: { on: true, pending: 0, last, error: '' }, station_code: 'QAUIF1', warehouse_id: wh })
  br = await chromium.launch()
  const c = await br.newContext({ viewport: { width: 1280, height: 760 }, serviceWorkers: 'block' })
  await c.addInitScript(a => { if (!localStorage.getItem('wms-auth')) localStorage.setItem('wms-auth', a) }, JSON.stringify({ state: { user, isAuthenticated: true, token, realtimeToken: null }, version: 0 }))
  await c.route('http://localhost:8363/**', r => { const u = new URL(r.request().url()), h = { 'Access-Control-Allow-Origin': '*' }
    if (u.pathname === '/fork/set') for (const [k, v] of u.searchParams) if (k in cfg) cfg[k] = k === 'on' || k === 'auto' ? v === '1' : Number(v)
    return u.pathname === '/fork/view' ? r.fulfill({ status: 503, headers: h }) : r.fulfill({ status: 200, headers: h, json: u.pathname === '/fork/set' ? { cfg } : state() }) })
  let broken = 2, tries = 0
  await c.route('**/api/wms/automation/fork/*/apply', r => { tries++; return broken-- > 0 ? r.fulfill({ status: 503, json: { success: false, error: { code: 'OVERLOADED', message: 'quá tải' } } }) : r.continue() })
  await hideDevtools(c); const p = await c.newPage(); p.setDefaultTimeout(9000); p.on('pageerror', e => errs.push(String(e).slice(0, 160)))
  const shot = async f => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${f}.png` }) }

  await p.goto(`${BASE}/wms/automation`, { waitUntil: 'networkidle' }); await p.getByTestId('automation-tabs').getByRole('button', { name: 'Xe nâng' }).click(); await p.reload({ waitUntil: 'networkidle' })
  check('Automation nhớ tab lần trước: mở lại vào thẳng Xe nâng, thấy ngay nút Mở camera', await p.getByRole('button', { name: /Mở camera/ }).isVisible())
  await send([move(1, tem(118), 'F-A02'), move(2, null, 'F-A01', { sure: false, why: 'Không đọc được tem' })])
  await p.getByRole('button', { name: /Mở camera/ }).click(); await p.getByTestId('fork-row').first().waitFor()
  await p.getByTestId('fork-auto').click(); const t0 = Date.now()
  await p.locator('[data-testid=fork-row][data-verdict=DONE]').waitFor({ timeout: 40_000 }); last++; await p.waitForTimeout(600)
  const [row] = await restAll('automation_fork_moves', 'select=status,action,auto,error_code&station_code=eq.QAUIF1&source_key=eq.u1')
  check('Máy chủ trục trặc hai lần lúc Tự ghi: máy tự thử lại rồi ghi được, không phải bấm', row?.status === 'done' && row.action === 'RECEIVE' && row.auto === true && tries === 3, `${JSON.stringify(row)} · ${tries} lượt gọi · ${Math.round((Date.now() - t0) / 1000)} giây`)
  const see = () => p.evaluate(t => { const td = [...document.querySelectorAll('[data-testid=fork-row] td')].find(e => e.textContent === t), r = td.getBoundingClientRect(), box = document.querySelector('[data-testid=fork-rows]').getBoundingClientRect(), act = document.querySelector('[data-testid=fork-act]')?.closest('td').getBoundingClientRect()
    return { cut: td.scrollWidth > td.clientWidth + 1, hid: r.left + td.scrollWidth - 8 > Math.min(box.right, act?.left ?? 9e9) } }, tem(118))
  const s1 = await see(); await shot('fork-1280'); check('Màn 1280: mã tem thấy đủ tới số pallet, không bị cắt hay bị cột nút che', !s1.cut && !s1.hid, JSON.stringify(s1))
  await p.setViewportSize({ width: 390, height: 780 }); await p.waitForTimeout(600); await shot('fork-390')
  const y = await p.evaluate(() => ({ act: document.querySelector('[data-testid=fork-act]')?.getBoundingClientRect().bottom, cam: document.querySelector('[data-testid=fork-view-area]').getBoundingClientRect().top, wide: document.documentElement.scrollWidth }))
  check('Màn 390: nút xử lý nằm trong màn, đứng trên hình camera, không tràn ngang', y.act < 700 && y.act < y.cam && y.wide <= 390, JSON.stringify(y))
  check('Không lỗi trình duyệt', !errs.length, errs.join(' | '))
} finally { await br?.close(); await cleanup() }
check('Dọn 0 sót', (await restAll('Warehouse', 'select=id&code=like.QAUIF*')).length + (await restAll('automation_fork_moves', 'select=id&station_code=like.QAUIF*')).length === 0)
finish('UI-FORK-STATION')
