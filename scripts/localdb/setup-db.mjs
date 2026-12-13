// Dựng lại DB tại máy từ .localdb/schema.sql (chạy pull-schema.mjs trước). XOÁ SẠCH DB "wms" tại máy rồi tạo lại.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { LDB, LOCAL_DB, run, pgEnvLocal, psqlLocal } from './lib.mjs'

psqlLocal(`DROP DATABASE IF EXISTS ${LOCAL_DB} WITH (FORCE)`, 'postgres')
psqlLocal(`CREATE DATABASE ${LOCAL_DB}`, 'postgres')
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
  ALTER DATABASE ${LOCAL_DB} SET timezone = 'UTC';`)

const src = readFileSync(join(LDB, 'schema.sql'), 'utf8').replace(/^CREATE SCHEMA public;\s*$/m, '')
const fixed = join(LDB, 'schema.local.sql')
writeFileSync(fixed, src)
const r = run('psql.exe', ['-v', 'ON_ERROR_STOP=1', '-q', '-f', fixed], pgEnvLocal(), { allowFail: true })
if (r.status !== 0) { console.error(r.stderr.slice(-4000)); process.exit(1) }

psqlLocal(`GRANT USAGE ON SCHEMA public, realtime TO service_role;
  GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
  GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO service_role;`)
console.log('bảng:', psqlLocal(`select count(*) from pg_tables where schemaname='public'`),
  '· hàm:', psqlLocal(`select count(*) from pg_proc where pronamespace='public'::regnamespace`))
