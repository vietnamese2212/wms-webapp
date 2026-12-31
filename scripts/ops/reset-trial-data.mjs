// DỌN DỮ LIỆU CHẠY THỬ trên staging trước khi kho chế biến bắt đầu nhập số thật (user 31/12: "cần xóa đi các dữ liệu demo test").
// Giữ: danh mục, cấu hình, quyền, công thức, bồn, cước, KPI, bộ quy định, phiếu cân, chi phí kho, nhật ký xe nâng, nhật ký quản trị.
//   node scripts/ops/reset-trial-data.mjs                     xem trước: đếm từng bảng, không ghi gì
//   node scripts/ops/reset-trial-data.mjs --apply             sao lưu sang lược đồ bak_<ngày giờ> trong cùng DB rồi xóa (một giao dịch)
//   node scripts/ops/reset-trial-data.mjs --restore <lược đồ> ghi trả nguyên trạng, chỉ khi các bảng còn trống
// --apply và --restore chỉ chạy khi người dùng đã đồng ý đích danh. Sao lưu nằm trong DB nên không tốn lượng tải về.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { GROUPS, apply, plan, restore } from './reset-trial-core.mjs'

const { Client } = createRequire(new URL('../../backend/package.json', import.meta.url))('pg')
const env = readFileSync(new URL('../../backend/.env', import.meta.url), 'utf8'), pick = k => env.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1].trim().replace(/^["']|["']$/g, '')
const [mode, arg] = process.argv.slice(2), write = mode === '--apply' || mode === '--restore'
if (mode && !write) { console.error('Tham số lạ:', mode); process.exit(1) }
const url = pick(write ? 'DIRECT_URL' : 'DATABASE_URL')
if (!url?.includes('bxxryrmpfabvjitqbdnw')) { console.error('Không phải DB staging, dừng.'); process.exit(1) }
const c = new Client({ connectionString: url.replace(/\?.*$/, ''), ssl: { rejectUnauthorized: false } })
await c.connect()
const q = async (sql, params) => (await c.query(sql, params)).rows
const show = counts => { let sum = 0; for (const [g, ts] of Object.entries(GROUPS)) { const n = ts.reduce((s, t) => s + counts.get(t), 0); sum += n; console.log(`\n${g}: ${n.toLocaleString('vi-VN')} dòng`); console.log('  ' + ts.filter(t => counts.get(t)).map(t => `${t} ${counts.get(t)}`).join(' · ')) } console.log(`\nTổng ${sum.toLocaleString('vi-VN')} dòng`) }
try {
  if (mode === '--apply') {
    const bak = 'bak_' + new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '_')
    show(await apply(q, bak)); console.log(`\nĐÃ XÓA. Bản sao lưu: ${bak} (khôi phục: --restore ${bak})`)
  } else if (mode === '--restore') {
    if (!/^bak_\d{8}_\d{4}$/.test(arg ?? '')) throw new Error('thiếu tên bản sao lưu, vd bak_20261231_1500')
    show(await restore(q, arg)); console.log('\nĐÃ GHI TRẢ.')
  } else { const p = await plan(q); show(p.counts); console.log(`Giữ lại: ${[...p.keep].filter(([, n]) => n).map(([t, n]) => `${t} ${n}`).join(' · ')}\n\nChỉ xem trước, chưa xóa gì.`) }
} catch (e) { console.error('DỪNG, không có gì thay đổi:', e.message); process.exitCode = 1 } finally { await c.end() }
