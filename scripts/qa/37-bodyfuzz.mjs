// GÓI BODYFUZZ (bug 31/08 — 61 ca 5xx/14 endpoint trong MỘT lượt quét): bắn MỌI route write
// (POST/PUT/PATCH/DELETE, trích TỰ ĐỘNG từ backend/src/routes/*.ts nên route MỚI tự vào lưới)
// với 4 body ác: {} · "null" thô · [] · {"a":1}; mọi :param thay bằng uuid-zero.
// LUẬT: không bao giờ 5xx — id không tồn tại phải 404, body thiếu/sai kiểu phải 400.
// Gốc 61 ca cũ: update().eq(id).select().single() → 0 dòng → "Cannot coerce" 500 (10 controller).
// Cảnh báo phụ (không fail): POST không-:param mà trả 2xx với body {} — nghi tạo bản ghi rỗng.
import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { login, rawFetch, check, finish, ENV } from './lib.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'backend', 'src', 'routes')
const MOUNT = { 'wms.ts': '/wms', 'tms.ts': '/tms', 'masterdata.ts': '/masterdata', 'hr.ts': '/hr', 'external.ts': '/external', 'notify.ts': '/notify' }
const ZERO = '00000000-0000-0000-0000-000000000000'

const routes = []
for (const [file, mount] of Object.entries(MOUNT)) {
  const src = readFileSync(join(ROOT, file), 'utf8')
  for (const m of src.matchAll(/router\.(post|put|patch|delete)\s*\(\s*'([^']+)'/g)) {
    const [, method, path] = m
    if (/upload\.single|upload\.array/.test(src.slice(m.index, m.index + 400))) continue   // multipart: multer tự 400
    routes.push({ method: method.toUpperCase(), path: mount + path })
  }
}
console.log(`── GÓI BODYFUZZ: ${routes.length} route write × 4 body ác ──`)
await login()

const BODIES = [['{}', '{}'], ['null', 'null'], ['[]', '[]'], ['{"a":1}', '{"a":1}']]
const bad = []
const created = []   // POST không-:param trả 2xx với {} — nghi tạo rác
const queue = [...routes]
async function worker() {
  for (;;) {
    const r = queue.shift()
    if (!r) return
    const url = r.path.replace(/:[A-Za-z_]+/g, ZERO)
    for (const [label, body] of BODIES) {
      if (r.method === 'DELETE' && label !== '{}') continue
      try {
        const res = await rawFetch(url, { method: r.method, body })
        if (res.s >= 500) bad.push(`${r.method} ${r.path} · ${label} → ${res.s} · ${res.text.slice(0, 120)}`)
        if (r.method === 'POST' && !r.path.includes(':') && res.s < 300 && label === '{}') created.push(`${r.path} → ${res.s}`)
      } catch (e) { bad.push(`${r.method} ${r.path} · ${label} → NETERR ${String(e).slice(0, 80)}`) }
    }
  }
}
await Promise.all(Array.from({ length: 8 }, worker))
check('[1] Không route write nào 5xx với body ác / id không tồn tại', bad.length === 0,
  bad.length ? `${bad.length} ca — ${bad.slice(0, 5).join(' ‖ ')}` : `${routes.length} route sạch`)
if (created.length) console.log(`  ⚠️ POST trả 2xx với body {} (soi xem có tạo bản ghi rỗng): ${created.join(' · ')}`)
// ── [2] ĐẦU VÀO SAI KIỂU / SAI LỊCH ĐÚNG TRƯỜNG (rà Gemini ST-44, 15/12) ──
// Body ác chung ở [1] không chạm tới nhánh "đúng tên trường, sai giá trị": ngày 2026-99-99 qua regex rồi nổ RangeError, ngày
// 31/02 xuống Postgres thành 22008, tên khu là số làm `.trim()` nổ, sức chứa 1e12 tràn integer. Mỗi ca dùng id có thật (đọc
// thẳng PostgREST) để đi tới đúng nhánh, nhưng giá trị sai nên KHÔNG ghi gì — bản đúng trả 400, bản lỗi trả 500 rồi cũng không ghi.
{
  const one = async (table, filter = '') => {
    const r = await fetch(`${ENV.SUPABASE_URL}/rest/v1/${table}?select=id${filter}&limit=1`,
      { headers: { apikey: ENV.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${ENV.SUPABASE_SERVICE_ROLE_KEY}` } })
    return r.ok ? (await r.json())[0]?.id ?? null : null
  }
  const entryId = await one('InventoryEntry', '&cartons_remaining=gt.0')
  const zoneId = await one('WarehouseZone')
  const locId = await one('Location')
  const cases = [
    ['GET', '/wms/inventory/stocktake-entries?date_from=2026-99-99', null],
    ['GET', '/wms/inventory/stocktake-log?date_from=2026-99-99&date_to=2026-13-45', null],
    ['GET', '/wms/inventory/move-log?date_from=2026-99-99', null],
    ['PATCH', '/wms/inventory/bulk-production-date', { ids: [entryId ?? ZERO], production_date: '2026-02-31' }],
    ['PATCH', '/wms/inventory/bulk-ncc', { ids: [entryId ?? ZERO], ncc_id: 'khong-phai-uuid' }],
    ['PATCH', '/wms/inventory/bulk-qa', { ids: [entryId ?? ZERO], qa_status_id: 'QA54_KHONG_CO_THAT' }],
    ['PUT', `/wms/zones/${zoneId ?? ZERO}`, { name: 123 }],
    ['POST', '/wms/pallet-ops/merge', { target_pallet_code: 123, child_pallet_codes: ['X1'] }],
    ['POST', '/wms/pallet-ops/ungroup', { pallet_codes: 'P1' }],
    ['POST', '/wms/pallet-ops/split', { source_pallet_code: 123, children: [{ qty: 1 }] }],
    ['PUT', `/masterdata/locations/${locId ?? ZERO}`, { max_pallets: 1e12 }],
  ]
  const bad2 = []
  for (const [method, path, body] of cases) {
    const r = await rawFetch(path, { method, body: body == null ? undefined : JSON.stringify(body) })
    if (r.s >= 500) bad2.push(`${method} ${path.split('?')[0]} → ${r.s} · ${r.text.slice(0, 90)}`)
  }
  check('[2] Đúng trường, sai giá trị (ngày không có thật · id sai dạng · số thay chuỗi · số tràn) ⇒ 4xx, không 5xx', bad2.length === 0,
    bad2.length ? `${bad2.length}/${cases.length} ca — ${bad2.join(' ‖ ')}` : `${cases.length} ca sạch (id thật: tồn=${!!entryId} khu=${!!zoneId} ô=${!!locId})`)
}
finish('BODYFUZZ')
