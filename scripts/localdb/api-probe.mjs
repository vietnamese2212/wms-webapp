// Đo các thao tác ĐỌC NẶNG mà người dùng thật làm trên dữ liệu tích nhiều năm (sau seed-big.mjs):
// khoảng ngày dài, tìm kiếm, xuất file, truy xuất lô, gợi ý lấy hàng. Bắn thẳng backend TẠI MÁY (4100,
// đã bật chốt 4,5 MB / 60 giây giống Vercel) và đếm lượt gọi DB + MB qua cổng giả Supabase.
// Không chạm Supabase / Vercel. Thoát mã 1 nếu có thao tác gãy (5xx, > 4,5 MB, > 60 giây) hoặc chậm > 10 giây.
//
//   node scripts/localdb/api-probe.mjs [lọc-tên]          PROBE_JSON=<file> để lưu kết quả
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { ROOT, API_PORT, psqlLocal } from './lib.mjs'
import { localEnv, BACKEND_PORT } from './env.mjs'

const BASE = `http://localhost:${BACKEND_PORT}/api`
const GW = `http://127.0.0.1:${API_PORT}`
const SLOW_MS = 10_000, LIMIT_BYTES = 4.5 * 1024 * 1024

// Giá trị thật lấy từ DB tại máy để thao tác giống người dùng
const q1 = sql => psqlLocal(sql).split('\n')[0]?.split('|') ?? []
const [whBig] = q1(`select warehouse_id from "InventoryEntry" where notes='SEEDBIG' and status<>'EXPORTED' group by 1 order by count(*) desc limit 1`)
const [matId, matCode] = q1(`select material_id, m.material_code from "InventoryEntry" e join "Material" m on m.id=e.material_id
  where e.notes='SEEDBIG' and e.status<>'EXPORTED' and e.warehouse_id='${whBig}' group by 1,2 order by count(*) desc limit 1`)
const [palletEx, batchDay] = q1(`select pallet_code, to_char(production_date,'YYYY-MM-DD') from "InventoryEntry" where notes='SEEDBIG' and status='EXPORTED' order by created_at limit 1 offset 5000`)
const [plate, groupCode] = q1(`select license_plate, group_code from "GroupDeliveryOrder" where transport_note='SEEDBIG' and status='COMPLETED' limit 1 offset 3000`)
const today = new Date().toISOString().slice(0, 10)
const y3 = new Date(Date.now() - 3 * 365 * 864e5).toISOString().slice(0, 10)
const m1 = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10)

const P = (o) => '?' + new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== '')).toString()
const CASES = [
  ['Tồn kho: trang 1, mọi kho', `/wms/inventory${P({ page: 1, limit: 50 })}`],
  ['Tồn kho: trang 400 (cuộn sâu)', `/wms/inventory${P({ page: 400, limit: 50 })}`],
  ['Tồn kho: gồm cả pallet đã xuất', `/wms/inventory${P({ status: 'ALL', page: 1, limit: 500 })}`],
  ['Tồn kho: ô tổng mọi kho', `/wms/inventory/summary`],
  ['Tồn kho: tìm theo mã hàng', `/wms/inventory${P({ search: matCode, page: 1, limit: 50 })}`],
  ['Tồn kho: xuất Excel cả kho lớn', `/wms/inventory/export${P({ warehouse_ids: whBig })}`],
  ['Sổ pallet: một pallet đã xuất', `/wms/inventory/pallet-ledger${P({ pallet_code: palletEx })}`],
  ['Xuất kho: danh sách 3 năm', `/wms/outbound${P({ date_from: y3, date_to: today, page: 1, limit: 200 })}`],
  ['Xuất kho: ô tổng 3 năm', `/wms/outbound/summary${P({ date_from: y3, date_to: today })}`],
  ['Xuất kho: tìm số xe 3 năm', `/wms/outbound${P({ search: groupCode, date_from: y3, date_to: today, page: 1, limit: 200 })}`],
  ['Xuất kho: tồn theo mã để lấy hàng', `/wms/outbound/inventory-by-material${P({ material_id: matId, warehouse_id: whBig })}`],
  ['Lịch sử quét: 3 năm', `/wms/outbound/scan-log${P({ from_date: y3, to_date: today, page: 1, limit: 100 })}`],
  ['Lịch sử quét: 1 tháng', `/wms/outbound/scan-log${P({ from_date: m1, to_date: today, page: 1, limit: 100 })}`],
  ['Lịch sử quét: tìm tem', `/wms/outbound/scan-log/search${P({ q: palletEx, page: 1, limit: 500 })}`],
  ['Nhập kho: danh sách 3 năm', `/wms/inbound-orders${P({ date_from: y3, date_to: today, page: 1, limit: 500 })}`],
  ['Truy xuất lô: xuôi theo mã + ngày SX', `/wms/trace${P({ kind: 'fwd', material: matCode, prod_from: batchDay, prod_to: batchDay })}`],
  ['Truy xuất lô: ngược theo chuyến', `/wms/trace${P({ kind: 'rev', trip: groupCode })}`],
  ['Truy xuất lô: theo tem', `/wms/trace${P({ kind: 'fwd', pallet: palletEx })}`],
  ['Dashboard tổng quan', `/wms/dashboard`],
  ['Dashboard năng suất 1 năm', `/wms/dashboard/productivity${P({ date_from: new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10), date_to: today })}`],
  ['KPI 1 năm', `/wms/kpi${P({ date_from: new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10), date_to: today })}`],
  ['Giám sát vận hành', `/wms/control-tower`],
].filter(([n]) => !process.argv[2] || n.toLowerCase().includes(process.argv[2].toLowerCase()))

const env = localEnv()
const acc = spawnSync(process.execPath, [join(ROOT, 'scripts/qa/ci-account.mjs'), 'provision'], { cwd: ROOT, encoding: 'utf8', env })
const out = (acc.stdout || '') + (acc.stderr || '')
const email = (out.match(/email=(\S+)/) || [])[1], password = (out.match(/password=(\S+)/) || [])[1], tag = (out.match(/tag=(\S+)/) || [])[1]
if (!email) { console.error('cấp tài khoản hỏng', out.replace(/password=\S+/g, '***').slice(0, 300)); process.exit(1) }

const rows = []
try {
  const lr = await fetch(`${BASE}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const token = (await lr.json()).data?.token
  if (!token) throw new Error(`đăng nhập hỏng (${lr.status})`)
  for (const [name, path] of CASES) {
    await fetch(`${GW}/__stats/reset`)
    const t0 = Date.now()
    let status = 0, bytes = 0, code = '', rowsN = ''
    try {
      const r = await fetch(BASE + path, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(90_000) })
      const buf = Buffer.from(await r.arrayBuffer())
      status = r.status; bytes = buf.length
      try {
        const j = JSON.parse(buf.toString('utf8'))
        code = j?.error?.code ?? ''
        const d = j?.data
        rowsN = Array.isArray(d) ? d.length : Array.isArray(d?.rows) ? `${d.rows.length}/${d.total ?? '?'}` : Array.isArray(d?.data) ? d.data.length : ''
      } catch { /* không phải JSON */ }
    } catch (e) { code = e.name === 'TimeoutError' ? 'CLIENT_TIMEOUT_90S' : String(e.message).slice(0, 60) }
    const ms = Date.now() - t0
    const st = await (await fetch(`${GW}/__stats`)).json()
    const broken = status >= 500 || status === 0 || bytes > LIMIT_BYTES
    const slow = ms > SLOW_MS
    rows.push({ name, path, status, ms, kb: Math.round(bytes / 1024), rows: rowsN, db_calls: st.calls, db_mb: +(st.bytes / 1048576).toFixed(1), code, broken, slow })
    const r = rows.at(-1)
    console.log(`${broken ? '✗' : slow ? '△' : '✓'} ${name.padEnd(38)} ${String(status).padStart(3)} ${String(ms).padStart(6)}ms ${String(r.kb).padStart(6)}KB dòng=${String(r.rows).padEnd(10)} DB ${String(st.calls).padStart(4)} lượt ${String(r.db_mb).padStart(6)} MB ${code}`)
  }
} finally {
  spawnSync(process.execPath, [join(ROOT, 'scripts/qa/ci-account.mjs'), 'cleanup'], { cwd: ROOT, encoding: 'utf8', env: { ...env, QA_CI_TAG: tag } })
}
if (process.env.PROBE_JSON) (await import('node:fs')).writeFileSync(process.env.PROBE_JSON, JSON.stringify(rows, null, 2))
process.exit(rows.some(r => r.broken || r.slow) ? 1 : 0)
