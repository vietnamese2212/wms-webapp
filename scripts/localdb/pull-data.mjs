// Chép DỮ LIỆU bảng nhỏ (danh mục + nghiệp vụ nhỏ) từ staging xuống DB tại máy. Chỉ đọc staging.
// Bảng lớn (tồn kho, sổ, bản chép SAP…) KHÔNG chép — sinh dữ liệu giả tại máy (seed-big.mjs) cho test quy mô.
import { join } from 'node:path'
import { statSync } from 'node:fs'
import { LDB, run, pgEnvStaging, pgEnvLocal, psqlLocal } from './lib.mjs'

const MAX_HEAP = 2 * 1024 * 1024
// Nhật ký / khoá / dấu vết không cần cho test — và ApiKey / push là bí mật thiết bị
const SKIP = new Set(['x_seed_manifest', 'admin_audit_events', 'auth_login_events', 'auth_attempts', 'error_logs',
  'ApiKey', 'push_subscriptions', 'push_config', '_prisma_migrations', 'base_unit_flip_round_report', 'dashboard_cache'])

const env = pgEnvStaging()
const list = run('psql.exe', ['-Atq', '-f', '-'], env, { input: `select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind='r' and pg_relation_size(c.oid) < ${MAX_HEAP} order by 1` }).stdout.trim().split(/\r?\n/).filter(t => t && !SKIP.has(t))
const out = join(LDB, 'data.sql')
run('pg_dump.exe', ['--data-only', '--disable-triggers', '--no-owner', '-f', out, ...list.flatMap(t => ['-t', `public."${t}"`])], env)
console.log(`chép ${list.length} bảng · data.sql ${(statSync(out).size / 1048576).toFixed(1)} MB`)

const tables = psqlLocal(`select string_agg(format('%I.%I', schemaname, tablename), ', ') from pg_tables where schemaname='public'`)
psqlLocal(`TRUNCATE ${tables} CASCADE`)
const r = run('psql.exe', ['-v', 'ON_ERROR_STOP=1', '-q', '-f', out], pgEnvLocal(), { allowFail: true })
if (r.status !== 0) { console.error(r.stderr.slice(-3000)); process.exit(1) }
// Chép MỘT PHẦN làm gãy chuỗi: bảng nhỏ (Kế hoạch xuất) được chép mà bảng lớn nó trỏ tới (chuyến điều vận) thì không ⇒ gói 00
// đỏ oan "dispatch_khvc_without_trip" (14/12: 64 xe, staging 0 lệch). Dòng kế hoạch do bàn điều vận sinh mà không có chuyến tại
// máy thì bỏ — bộ kiểm tự dựng chuyến + kế hoạch của nó.
if (!list.includes('dispatch_trip'))
  console.log('bỏ dòng Kế hoạch xuất mồ côi (chuyến không được chép):',
    psqlLocal(`WITH d AS (DELETE FROM public.khvc_lines k WHERE k.source = 'DISPATCH'
      AND NOT EXISTS (SELECT 1 FROM public.dispatch_trip t WHERE t.group_code = k.group_code) RETURNING 1) SELECT count(*) FROM d`))
psqlLocal('ANALYZE')
console.log('đã nạp vào DB tại máy')

// Tồn mốc của bộ QA (kho nhỏ) — xem pull-fixtures.mjs
await import('./pull-fixtures.mjs')
