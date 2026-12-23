// ĐO LƯỚI CŨ BẰNG CÁCH CỐ Ý LÀM HỎNG CODE (23/12/2026, đợt 3 của docs/plans/TEST_PLAN_2026-12-22.md).
// StrykerJS sửa từng chỗ nhỏ trong hàm luật (đổi < thành <=, bỏ một nhánh…) rồi chạy test. Chỗ hỏng mà test vẫn xanh = phép kiểm yếu.
//   node scripts/qa/mutation.mjs <tên nhóm> [--lines=120-180]     nhóm: xem TARGETS
//   MUT_WORKERS=<n> (mặc định 6)
// Chạy trên BẢN SAO ngoài repo (thư mục tạm): Stryker cài ở đó, package.json của app không đổi, code thật không bị sửa. Không cần DB, không gọi ra ngoài
// (trừ lần đầu tải gói npm).
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const VER = '10.2.0'
const TARGETS = {
  qty: ['src/utils/qtyUnits.ts', ['mirror/qtyUnits', 'unit/qtyUnits', 'unit/unitCode', 'unit/materialUnits', 'unit/inboundConvertedTotal', 'unit/inboundPackHint', 'unit/mutation/qty']],
  date: ['src/utils/shelfLife.ts', ['mirror/shelfLife', 'unit/dateRule', 'unit/dbTimestampTz', 'unit/roleRules2212', 'unit/qaHold', 'unit/mutation/date']],
  rotation: ['src/utils/rotation.ts', ['mirror/rotation', 'unit/rotationImportDate', 'unit/mutation/rotation']],
  trip: ['src/services/tripFlow.ts', ['unit/tripFlow', 'unit/mutation/trip']],
  freight: ['src/services/freight.ts', ['unit/freight', 'unit/mutation/freight']],
  tank: ['src/utils/tankRoute.ts', ['unit/tankRoute', 'unit/tankFlow', 'unit/stageNodes', 'unit/roleRules2212', 'unit/tankOptions', 'unit/mutation/tank']],
  dispatch: ['src/services/dispatchEngine.ts', ['mirror/dispatch', 'unit/dispatchEngine', 'unit/dispatchPool', 'unit/dispatchRuleInvariant', 'unit/splitRuleAllowance', 'unit/mutation/dispatch', 'unit/mutation/dispatchBuild']],
}
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const name = process.argv[2], lines = (process.argv.find(a => a.startsWith('--lines=')) ?? '').slice(8)
if (!TARGETS[name]) { console.error(`Nhóm: ${Object.keys(TARGETS).join(' · ')}`); process.exit(2) }
const [file, tests] = TARGETS[name]
const HOME = join(tmpdir(), 'wms-mutation'), WORK = join(HOME, name), BE = join(WORK, 'backend')
const run = (cmd, cwd) => { const r = spawnSync(cmd, { cwd, shell: true, encoding: 'utf8', maxBuffer: 1 << 28 }); return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') } }

// bản sao: chép mới phần code mỗi lần, giữ node_modules
mkdirSync(BE, { recursive: true })
for (const d of ['backend/src', 'backend/tests', 'frontend/src', 'scripts']) { rmSync(join(WORK, d), { recursive: true, force: true }); cpSync(join(ROOT, d), join(WORK, d), { recursive: true, filter: s => !/node_modules/.test(s) }) }
for (const f of ['backend/package.json', 'backend/tsconfig.json', 'frontend/package.json', 'frontend/tsconfig.json', 'frontend/tsconfig.node.json', 'frontend/tsconfig.app.json']) if (existsSync(join(ROOT, f))) cpSync(join(ROOT, f), join(WORK, f))
// thư viện dùng chung một bản ở thư mục cha: Node tự tìm ngược lên
if (!existsSync(join(HOME, 'node_modules', '@stryker-mutator', 'vitest-runner'))) {
  cpSync(join(ROOT, 'backend/node_modules'), join(HOME, 'node_modules'), { recursive: true }); cpSync(join(ROOT, 'backend/package.json'), join(HOME, 'package.json'))
  const r = run(`npm i --no-save --no-package-lock --no-audit --no-fund --ignore-scripts @stryker-mutator/core@${VER} @stryker-mutator/vitest-runner@${VER}`, HOME)
  if (r.code) { console.error('cài Stryker hỏng', r.out.slice(-800)); process.exit(1) }
}
// thư viện chỉ giao diện có mà test mirror cần
for (const d of ['date-fns']) if (!existsSync(join(HOME, 'node_modules', d))) cpSync(join(ROOT, 'frontend/node_modules', d), join(HOME, 'node_modules', d), { recursive: true })
writeFileSync(join(BE, 'vitest.config.mts'), `import { defineConfig } from 'vitest/config'\nimport path from 'path'\nexport default defineConfig({ test: { include: ${JSON.stringify(tests.map(t => `tests/${t}*.test.ts`))}, environment: 'node', setupFiles: ['tests/setup.ts'], testTimeout: 30000 }, resolve: { alias: { '@': path.resolve(__dirname, '../frontend/src') } } })\n`)
writeFileSync(join(BE, 'stryker.config.json'), JSON.stringify({
  testRunner: 'vitest', plugins: ['@stryker-mutator/vitest-runner'], vitest: { configFile: 'vitest.config.mts', related: false }, inPlace: true,
  mutate: [lines ? `${file}:${lines}` : file], mutator: { excludedMutations: ['StringLiteral', 'Regex'] }, reporters: ['json'], jsonReporter: { fileName: 'mutation.json' },
  concurrency: Number(process.env.MUT_WORKERS ?? 6), coverageAnalysis: 'perTest', timeoutMS: 8000, disableTypeChecks: false, allowEmpty: true, ignoreStatic: true,
}))
const t0 = Date.now(), r = run(`node "${join(HOME, 'node_modules/@stryker-mutator/core/bin/stryker.js')}" run`, BE)
const rep = join(BE, 'mutation.json')
if (r.code !== 0 || !existsSync(rep)) { console.error(r.out.slice(-3000)); process.exit(1) }
const j = JSON.parse(readFileSync(rep, 'utf8')); rmSync(rep)
const n = {}, live = []
for (const f of Object.values(j.files)) { const src = f.source.split(/\r?\n/); for (const m of f.mutants) { n[m.status] = (n[m.status] ?? 0) + 1; if (/Survived|NoCoverage/.test(m.status)) live.push([m.location.start.line, m.location.start.column, m.status === 'NoCoverage' ? 'KHÔNG CHẠM' : 'SỐNG', m.mutatorName, (m.replacement ?? '').replace(/\s+/g, ' ').slice(0, 70), src[m.location.start.line - 1].trim().slice(0, 150)]) } }
const dead = (n.Killed ?? 0) + (n.Timeout ?? 0), all = dead + live.length
for (const l of live.sort((a, b) => a[0] - b[0])) console.log(l.join(' | '))
console.log(`\n[MUTATION ${name}] bắt ${dead}/${all} chỗ hỏng (${Math.round(dead / all * 100)} %) · sống ${n.Survived ?? 0} · không chạm ${n.NoCoverage ?? 0} · ${Math.round((Date.now() - t0) / 1000)} giây`)
