// Chép TỒN MỐC của bộ QA từ staging xuống DB tại máy (chỉ đọc staging, ~vài KB).
// Bảng tồn không chép nguyên (staging 23 MB) — kho lớn dùng dữ liệu sinh (seed-big.mjs). Nhưng các gói QA dựa
// vào vài pallet mốc ở kho nhỏ: "kho đệm" hàng không tem 510000306 ở Bluestar (gói 05-rush, 52…), pallet
// QA61WH-P1/P2 (gói 61). Thiếu chúng thì gói đỏ oan vì hết hàng, không phải vì app sai (13/12: 05-rush).
// Quy ước: chép mọi dòng InventoryEntry của các kho có < 500 dòng trên staging.
import { run, pgEnvStaging, psqlLocal } from './lib.mjs'

const SMALL = `(select warehouse_id from "InventoryEntry" group by 1 having count(*) < 500)`
const data = run('psql.exe', ['-Atq', '-c', `\\copy (select * from "InventoryEntry" where warehouse_id in ${SMALL}) to stdout`],
  pgEnvStaging()).stdout
const whs = run('psql.exe', ['-Atq', '-c', `select string_agg(quote_literal(warehouse_id), ',') from ${SMALL} s`], pgEnvStaging()).stdout.trim()
if (!whs) { console.log('không có kho nhỏ nào'); process.exit(0) }
const n = data.split('\n').filter(Boolean).length
// replica: bỏ qua khoá ngoại tới phiếu nhập / người tạo không chép xuống, và trigger thông báo
psqlLocal(`begin;
set local session_replication_role = replica;
delete from "InventoryEntry" where warehouse_id in (${whs}) and notes is distinct from 'SEEDBIG';
copy "InventoryEntry" from stdin;
${data}\\.
commit;`)
console.log(`chép ${n} dòng tồn mốc của ${whs.split(',').length} kho nhỏ`)
