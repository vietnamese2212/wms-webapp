// DỌN SỐ LIỆU CHẠY THỬ CỦA MỘT KHO trên staging (user 31/12: chỉ dọn kho Chế biến Ba Vì, kho khác để nguyên).
// Giữ: danh mục, cấu hình, bồn, công thức, vị trí, quyền.
//   node scripts/ops/reset-warehouse-data.mjs <mã kho>                     xem trước, không ghi gì
//   node scripts/ops/reset-warehouse-data.mjs <mã kho> --apply             sao lưu sang lược đồ bak_… trong cùng DB rồi xóa (một giao dịch)
//   node scripts/ops/reset-warehouse-data.mjs <mã kho> --restore <lược đồ> ghi trả
// --apply và --restore chỉ chạy khi người dùng đã đồng ý đích danh cho kho đó.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { LEDGERS, apply, collect, restore } from './reset-warehouse-core.mjs'

const { Client } = createRequire(new URL('../../backend/package.json', import.meta.url))('pg')
const env = readFileSync(new URL('../../backend/.env', import.meta.url), 'utf8'), pick = k => env.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1].trim().replace(/^["']|["']$/g, '')
const [code, mode, arg] = process.argv.slice(2), write = mode === '--apply' || mode === '--restore'
if (!code || (mode && !write)) { console.error('Cách dùng: reset-warehouse-data.mjs <mã kho> [--apply | --restore <lược đồ>]'); process.exit(1) }
const url = pick(write ? 'DIRECT_URL' : 'DATABASE_URL')
if (!url?.includes('bxxryrmpfabvjitqbdnw')) { console.error('Không phải DB staging, dừng.'); process.exit(1) }
const c = new Client({ connectionString: url.replace(/\?.*$/, ''), ssl: { rejectUnauthorized: false } })
await c.connect()
const q = async (sql, params) => (await c.query(sql, params)).rows
const show = set => { let sum = 0; for (const [g, ts] of Object.entries(LEDGERS)) { const has = ts.filter(t => set.get(t)?.length); if (!has.length) continue; sum += has.reduce((s, t) => s + set.get(t).length, 0); console.log(`${g}: ${has.map(t => `${t} ${set.get(t).length}`).join(' · ')}`) } console.log(`Tổng ${sum} dòng`) }
try {
  const [wh] = await q('select id, code, name from "Warehouse" where code = $1', [code]); if (!wh) throw new Error(`không có kho mã ${code}`)
  console.log(`Kho ${wh.code} · ${wh.name}`)
  if (mode === '--apply') {
    const bak = 'bak_' + new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '_')
    show(await apply(q, wh.id, bak)); console.log(`ĐÃ XÓA. Bản sao lưu: ${bak}`)
  } else if (mode === '--restore') {
    if (!/^bak_\d{8}_\d{4}$/.test(arg ?? '')) throw new Error('thiếu tên bản sao lưu, vd bak_20261231_1500')
    show(await restore(q, arg)); console.log('ĐÃ GHI TRẢ.')
  } else { show(await collect(q, wh.id)); console.log('Chỉ xem trước, chưa xóa gì.') }
} catch (e) { console.error('DỪNG, không có gì thay đổi:', e.message); process.exitCode = 1 } finally { await c.end() }
