// Dựng lại DB tại máy từ .localdb/schema.sql (chạy pull-schema.mjs trước). XOÁ SẠCH DB "wms" tại máy rồi tạo lại.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { LDB, LOCAL_DB, run, pgEnvLocal, psqlLocal } from './lib.mjs'

psqlLocal(`DROP DATABASE IF EXISTS ${LOCAL_DB} WITH (FORCE)`, 'postgres')
// Bảng mã giống staging (Supabase: ICU en-US, UTF-8). initdb mặc định của máy là locale C ⇒ lower('BẢN') = 'bẢn': chỉ mục
// lower(name) không bắt trùng tên tiếng Việt khác hoa thường (gói 63 [10k] đỏ oan 14/12), ILIKE / sắp xếp khác staging.
psqlLocal(`CREATE DATABASE ${LOCAL_DB} TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER icu ICU_LOCALE 'en-US' LOCALE 'C'`, 'postgres')
if (psqlLocal("select lower('BẢN Đ')") !== 'bản đ') { console.error('Postgres tại máy không có ICU — không dựng được DB cùng bảng mã staging'); process.exit(1) }
// Vai giống Supabase: anon / authenticated không có quyền gì; service_role vượt RLS; authenticator là vai PostgREST đăng nhập
psqlLocal(`DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticator') THEN CREATE ROLE authenticator LOGIN NOINHERIT; END IF;
END $$; GRANT anon, authenticated, service_role TO authenticator;`, 'postgres')
psqlLocal(`CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA public; CREATE EXTENSION IF NOT EXISTS unaccent SCHEMA public;
  CREATE SCHEMA IF NOT EXISTS realtime;
  -- Realtime không chạy tại máy: hàm phát tín hiệu là hàm rỗng (trigger nghiệp vụ vẫn chạy đúng)
  CREATE OR REPLACE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean DEFAULT true) RETURNS void LANGUAGE sql AS $f$ SELECT $f$;
  -- Bảng TẠO SAU (migration áp tay lên DB tại máy) tự gắn trg_wms_notify như event trigger trên staging (20260902b, bỏ phần publication):
  -- thiếu nó thì bảng mới không có trigger ⇒ gói 00 đỏ oan "bảng câm" (22/12: 18 bảng KPI tạo 19/12)
  CREATE OR REPLACE FUNCTION public._auto_add_table_to_realtime() RETURNS event_trigger LANGUAGE plpgsql AS $f$
  DECLARE obj record;
  BEGIN
    FOR obj IN SELECT * FROM pg_event_trigger_ddl_commands() LOOP
      IF obj.command_tag = 'CREATE TABLE' AND obj.schema_name = 'public' AND to_regproc('public.wms_notify_change') IS NOT NULL THEN
        EXECUTE format('CREATE TRIGGER trg_wms_notify AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON %s FOR EACH STATEMENT EXECUTE FUNCTION public.wms_notify_change()', obj.object_identity);
      END IF;
    END LOOP;
  END $f$;
  DROP EVENT TRIGGER IF EXISTS auto_realtime_new_tables;
  CREATE EVENT TRIGGER auto_realtime_new_tables ON ddl_command_end WHEN TAG IN ('CREATE TABLE') EXECUTE FUNCTION public._auto_add_table_to_realtime();
  ALTER DATABASE ${LOCAL_DB} SET timezone = 'UTC';`)

const src = readFileSync(join(LDB, 'schema.sql'), 'utf8').replace(/^CREATE SCHEMA public;\s*$/m, '')
const fixed = join(LDB, 'schema.local.sql')
writeFileSync(fixed, src)
const r = run('psql.exe', ['-v', 'ON_ERROR_STOP=1', '-q', '-f', fixed], pgEnvLocal(), { allowFail: true })
if (r.status !== 0) { console.error(r.stderr.slice(-4000)); process.exit(1) }

psqlLocal(`GRANT USAGE ON SCHEMA public, realtime TO service_role;
  GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
  GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
  -- Hàm của app không mở cho PUBLIC (staging thu quyền; pull-schema dùng --no-privileges nên mặc định Postgres mở lại cho PUBLIC ⇒
  -- gói 00 đỏ oan "310 hàm gọi được bằng anon", 14/12). service_role được cấp lại ngay dưới.
  REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
  -- hàm TẠO SAU cũng đóng: mặc định TOÀN CỤC (không IN SCHEMA — mặc định theo schema chỉ cộng thêm quyền, không thu được) — như
  -- migration 20260902d trên staging
  ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
  ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO service_role;`)
console.log('bảng:', psqlLocal(`select count(*) from pg_tables where schemaname='public'`),
  '· hàm:', psqlLocal(`select count(*) from pg_proc where pronamespace='public'::regnamespace`))
