// SAO LƯU + THỬ KHÔI PHỤC (23/12/2026, đợt 5 của docs/plans/TEST_PLAN_2026-12-22.md). Gói Supabase Free không tự sao lưu.
// Xuất schema public (cấu trúc, quyền, dữ liệu) → dựng lại vào một DB TRỐNG riêng tên wms_restore tại máy → so từng bảng với nguồn.
// Không đụng DB "wms" đang dùng, không ghi gì vào nguồn.
//   node scripts/localdb/backup-restore.mjs local                    diễn tập trên DB tại máy (0 MB tải về)
//   node scripts/localdb/backup-restore.mjs staging --toi-da-duyet   tải thật từ staging (đo 23/12: khoảng 115 MB) — hỏi người dùng trước
//   thêm --keep để giữ DB wms_restore; bản sao lưu nằm ở .localdb/backups/ (git bỏ qua)
// Bản sao lưu KHÔNG gồm: tệp ở Storage, event trigger auto_realtime_new_tables, extension, vai trò — in ra ở cuối để người khôi phục làm tay.
import { mkdirSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { LDB, run, pgEnvStaging, pgEnvLocal, psqlLocal } from './lib.mjs'

const from = process.argv[2], NEW = 'wms_restore'
if (!['local', 'staging'].includes(from)) { console.error('usage: backup-restore.mjs local|staging'); process.exit(2) }
if (from === 'staging' && !process.argv.includes('--toi-da-duyet')) { console.error('Tải khoảng 115 MB từ staging: hỏi người dùng trước, rồi thêm --toi-da-duyet'); process.exit(2) }
const env = from === 'staging' ? pgEnvStaging() : pgEnvLocal(), target = pgEnvLocal(NEW)
const q = (e, sql) => run('psql.exe', ['-v', 'ON_ERROR_STOP=1', '-Atq', '-f', '-'], e, { input: sql }).stdout.trim().split(/\r?\n/).filter(Boolean)
const sec = t => `${((Date.now() - t) / 1000).toFixed(0)} giây`

const TABLES = `select c.relname from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r' order by 1`
/** Mỗi bảng: số dòng + dấu vân tay nội dung. Trên staging chỉ đếm (đọc hết bảng tốn Disk IO). */
const content = (e, names, full) => new Map(q(e, names.map(t => `select ${`'${t}'`}||'|'||count(*)||'|'||${full ? `coalesce(sum(hashtextextended(x::text,0)::numeric),0)` : `0`} from public."${t}" x;`).join('\n')).map(l => { const [t, ...r] = l.split('|'); return [t, r.join('|')] }))
const NOT_EXT = `not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e')`
const SHAPE = `select 'cột', count(*)||'/'||md5(string_agg(table_name||'.'||column_name||':'||data_type||':'||is_nullable||':'||coalesce(column_default,''),',' order by table_name collate "C",column_name collate "C")) from information_schema.columns where table_schema='public'
union all select 'hàm', count(*)||'/'||md5(string_agg(md5(replace(prosrc,E'\\r','')),',' order by p.oid::regprocedure::text collate "C")) from pg_proc p where pronamespace='public'::regnamespace and ${NOT_EXT}
union all select 'chỉ mục', count(*)::text from pg_indexes where schemaname='public'
union all select 'ràng buộc', count(*)||'/'||count(*) filter (where not convalidated) from pg_constraint where connamespace='public'::regnamespace
union all select 'trigger', count(*)||'/'||count(*) filter (where tgenabled='D') from pg_trigger t join pg_class c on c.oid=tgrelid where c.relnamespace='public'::regnamespace and not tgisinternal
union all select 'bảng bật RLS', count(*)::text from pg_class where relnamespace='public'::regnamespace and relrowsecurity
union all select 'quyền anon/authenticated trên bảng', count(*)::text from information_schema.role_table_grants where table_schema='public' and grantee in ('anon','authenticated','PUBLIC')
union all select 'hàm anon gọi được', count(*)::text from pg_proc p where pronamespace='public'::regnamespace and ${NOT_EXT} and has_function_privilege('anon',p.oid,'execute')
union all select 'hàm service_role gọi được', count(*)::text from pg_proc p where pronamespace='public'::regnamespace and ${NOT_EXT} and has_function_privilege('service_role',p.oid,'execute')`

// 1. Xuất
const dir = join(LDB, 'backups', `${from}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}`)
mkdirSync(join(LDB, 'backups'), { recursive: true })
let t = Date.now()
const names = q(env, TABLES), jobs = from === 'staging' ? '1' : '4'
const src = content(env, names, from === 'local'), srcShape = q(env, SHAPE)
run('pg_dump.exe', ['-Fd', '-j', jobs, '-n', 'public', '--no-owner', '-f', dir], env)
console.log(`xuất ${names.length} bảng · ${(readdirSync(dir).reduce((a, f) => a + statSync(join(dir, f)).size, 0) / 1048576).toFixed(1)} MB nén · ${sec(t)}\n  ${dir}`)

// 2. Dựng lại vào DB trống
t = Date.now()
psqlLocal(`DROP DATABASE IF EXISTS ${NEW} WITH (FORCE)`, 'postgres')
psqlLocal(`CREATE DATABASE ${NEW} TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER icu ICU_LOCALE 'en-US' LOCALE 'C'`, 'postgres')
psqlLocal(`CREATE EXTENSION pg_trgm SCHEMA public; CREATE EXTENSION unaccent SCHEMA public; CREATE SCHEMA realtime;
  CREATE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean DEFAULT true) RETURNS void LANGUAGE sql AS $f$ SELECT $f$;
  ALTER DATABASE ${NEW} SET timezone='UTC'; ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;`, NEW)
const r = run('pg_restore.exe', ['-j', '4', '--no-owner', '-d', NEW, dir], target, { allowFail: true })
const errs = (r.stderr || '').split(/\r?\n/).filter(l => /error:/i.test(l) && !/schema "public" already exists/.test(l))
console.log(`khôi phục ${sec(t)} · lỗi: ${errs.length}`); errs.slice(0, 10).forEach(l => console.log('  ', l.slice(0, 220)))

// 3. So với nguồn
const dst = content(target, q(target, TABLES), from === 'local'), dstShape = q(target, SHAPE)
const diff = names.filter(n => src.get(n) !== dst.get(n)), extra = [...dst.keys()].filter(n => !src.has(n))
const rows = [...dst.values()].reduce((a, v) => a + Number(v.split('|')[0]), 0)
let bad = errs.length + diff.length + extra.length
console.log(`${diff.length || extra.length ? '❌' : '✅'} ${names.length - diff.length}/${names.length} bảng khớp (${from === 'local' ? 'số dòng + nội dung' : 'số dòng; staging có người dùng lúc xuất thì có thể lệch vài dòng'}) · ${rows} dòng`)
diff.slice(0, 10).forEach(n => console.log(`   ${n}: nguồn ${src.get(n)} · bản dựng lại ${dst.get(n)}`)); extra.forEach(n => console.log(`   thừa bảng ${n}`))
srcShape.forEach((l, i) => { const ok = l === dstShape[i]; if (!ok) bad++; console.log(`${ok ? '✅' : '❌'} ${l}${ok ? '' : `  ≠  ${dstShape[i]}`}`) })
console.log(`Làm tay khi khôi phục lên Supabase: tệp Storage · event trigger · extension: ${q(env, `select string_agg(evtname, ',') from pg_event_trigger`)} · ${q(env, `select string_agg(extname||'@'||n.nspname, ',') from pg_extension e join pg_namespace n on n.oid=extnamespace`)}`)
if (!process.argv.includes('--keep')) psqlLocal(`DROP DATABASE ${NEW} WITH (FORCE)`, 'postgres')
process.exitCode = bad ? 1 : 0
