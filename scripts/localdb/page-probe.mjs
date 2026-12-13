// Mở từng màn thật trên frontend TẠI MÁY (frontend.mjs, cổng 5180 → backend 4100 → DB tại máy) và đo:
// số lời gọi API, lời gọi chậm nhất, phản hồi lớn nhất, số lượt gọi DB + MB qua cổng giả Supabase.
// Dùng sau seed-big.mjs để xem màn nào gãy khi dữ liệu lớn. Không chạm Supabase / Vercel.
//
//   node scripts/localdb/page-probe.mjs [lọc-đường-dẫn]
//   PLAYWRIGHT_DIR=<thư mục có node_modules/playwright> (mặc định E:/All App/CLAUDECODE/bravo-misa-sync)
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { ROOT, API_PORT } from './lib.mjs'
import { localEnv } from './env.mjs'

const PW = process.env.PLAYWRIGHT_DIR || 'E:/All App/CLAUDECODE/bravo-misa-sync'
const { chromium } = createRequire(PW.replace(/\/?$/, '/'))('playwright')
const BASE = 'http://localhost:5180'
const GW = `http://127.0.0.1:${API_PORT}`
const PAGES = ['/', '/wms/inventory', '/wms/outbound', '/wms/outbound/prepare', '/wms/outbound/scan-log', '/wms/inbound',
  '/wms/trace', '/wms/control-tower', '/wms/locations', '/wms/warehouse-map', '/wms/stocktake', '/wms/stocktake/summary',
  '/wms/pallet-ops', '/wms/pallet-labels', '/wms/alerts', '/wms/directed', '/wms/fill', '/wms/loosepicking', '/wms/slotting',
  '/tms/dispatch', '/tms/bookings', '/wms/warehouse-costs', '/wms/inbound-returns']
  .filter(p => !process.argv[2] || p.includes(process.argv[2]))
const SLOW_MS = 10_000, BIG_BYTES = 4.5 * 1024 * 1024

const env = localEnv()
const acc = spawnSync(process.execPath, [join(ROOT, 'scripts/qa/ci-account.mjs'), 'provision'], { cwd: ROOT, encoding: 'utf8', env })
const out = (acc.stdout || '') + (acc.stderr || '')
const email = (out.match(/email=(\S+)/) || [])[1], password = (out.match(/password=(\S+)/) || [])[1], tag = (out.match(/tag=(\S+)/) || [])[1]
if (!email) { console.error('cấp tài khoản hỏng', out.replace(/password=\S+/g, '***').slice(0, 300)); process.exit(1) }

const rows = []
try {
  const r = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const d = (await r.json()).data
  if (!d?.token) throw new Error(`đăng nhập hỏng (${r.status})`)
  const ticket = JSON.stringify({ state: { user: d.user, isAuthenticated: true, token: d.token, realtimeToken: null }, version: 0 })
  const browser = await chromium.launch({ headless: true })
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  await ctx.addInitScript(a => { try { if (!sessionStorage.getItem('qa-init')) { localStorage.setItem('wms-auth', a); sessionStorage.setItem('qa-init', '1') } } catch { /* */ } }, ticket)
  const page = await ctx.newPage()
  let calls = [], errs = []
  page.on('response', async res => {
    const u = new URL(res.url())
    if (!u.pathname.startsWith('/api/')) return
    let bytes = 0
    try { bytes = (await res.body()).length } catch { /* chuyển hướng / huỷ */ }
    const ms = Number(res.headers()['x-local-duration-ms'] ?? res.request().timing().responseEnd ?? 0)
    calls.push({ path: u.pathname + (u.search.length > 60 ? u.search.slice(0, 60) + '…' : u.search), status: res.status(), ms, bytes })
  })
  page.on('pageerror', e => errs.push(String(e).slice(0, 140)))
  for (const p of PAGES) {
    calls = []; errs = []
    await fetch(`${GW}/__stats/reset`)
    const t0 = Date.now()
    await page.goto(BASE + p, { waitUntil: 'networkidle', timeout: 120_000 }).catch(e => errs.push('goto ' + e.message.slice(0, 80)))
    await page.waitForTimeout(1500)
    const st = await (await fetch(`${GW}/__stats`)).json()
    const slow = calls.reduce((a, c) => (c.ms > (a?.ms ?? -1) ? c : a), null)
    const big = calls.reduce((a, c) => (c.bytes > (a?.bytes ?? -1) ? c : a), null)
    const bad = calls.filter(c => c.status >= 500 || c.ms > SLOW_MS || c.bytes > BIG_BYTES)
    rows.push({ page: p, wall_s: +((Date.now() - t0) / 1000).toFixed(1), api: calls.length, db_calls: st.calls,
      db_mb: +(st.bytes / 1048576).toFixed(1), slowest_ms: slow?.ms ?? 0, slowest: slow?.path ?? '',
      biggest_kb: Math.round((big?.bytes ?? 0) / 1024), biggest: big?.path ?? '',
      bad: bad.map(c => `${c.status} ${c.ms}ms ${Math.round(c.bytes / 1024)}KB ${c.path}`), errs: errs.slice(0, 3) })
    const row = rows.at(-1)
    console.log(`${row.bad.length || row.errs.length ? '✗' : '✓'} ${p.padEnd(24)} ${String(row.wall_s).padStart(5)}s · ${row.api} API · DB ${row.db_calls} lượt ${row.db_mb} MB · chậm nhất ${row.slowest_ms}ms ${row.slowest} · lớn nhất ${row.biggest_kb}KB`)
    for (const b of row.bad) console.log(`    ! ${b}`)
    for (const e of row.errs) console.log(`    ! ${e}`)
    if (process.env.PROBE_VERBOSE) for (const c of calls) console.log(`      ${c.status} ${String(c.ms).padStart(5)}ms ${String(Math.round(c.bytes / 1024)).padStart(5)}KB ${c.path}`)
    if (process.env.PROBE_SHOTS) await page.screenshot({ path: join(process.env.PROBE_SHOTS, p.replace(/\W+/g, '_') + '.png') })
  }
  await browser.close()
} finally {
  spawnSync(process.execPath, [join(ROOT, 'scripts/qa/ci-account.mjs'), 'cleanup'], { cwd: ROOT, encoding: 'utf8', env: { ...env, QA_CI_TAG: tag } })
}
if (process.env.PROBE_JSON) (await import('node:fs')).writeFileSync(process.env.PROBE_JSON, JSON.stringify(rows, null, 2))
process.exit(rows.some(r => r.bad.length) ? 1 : 0)
