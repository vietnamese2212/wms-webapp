// Lấy CẤU TRÚC (không dữ liệu) schema public của staging → .localdb/schema.sql. Chỉ đọc, < 1 MB.
import { join } from 'node:path'
import { statSync } from 'node:fs'
import { LDB, run, pgEnvStaging } from './lib.mjs'
const out = join(LDB, 'schema.sql')
run('pg_dump.exe', ['--schema-only', '--no-owner', '--no-privileges', '--no-comments', '-n', 'public', '-f', out], pgEnvStaging())
console.log('schema.sql', Math.round(statSync(out).size / 1024), 'KB')
