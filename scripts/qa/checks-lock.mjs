// KHOÁ PHÉP KIỂM — một lượt đẩy xoá hoặc sửa phép kiểm có sẵn thì phải ghi lý do vào commit.
// Vì sao: cách nhanh nhất để "test xanh" là sửa chính test. Thêm phép kiểm mới thì tự do; bớt, sửa, tắt, hoặc nâng
// mốc cho phép (static / coverage / audit baseline) thì lượt đẩy dừng lại cho tới khi có dòng sau trong một commit của lượt đó:
//     Doi-phep-kiem: <lý do, từ 15 ký tự>
// So bằng cây cú pháp nên đổi thụt lề, chú thích hay chuyển phép kiểm sang file khác không bị tính.
// CÒN HỞ: nới một hằng số nằm ngoài lời gọi check()/expect() thì không thấy.
// usage: node scripts/qa/checks-lock.mjs <base> [head|WORK]     (mặc định: origin/dev → HEAD)
import { execFileSync } from 'child_process'
import { existsSync, readFileSync } from 'fs'
import { createRequire } from 'module'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const ROOT = process.env.CHECKS_LOCK_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const ts = createRequire(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'backend', 'package.json'))('typescript')
const [base = 'origin/dev', head = 'HEAD'] = process.argv.slice(2)
const git = (...a) => execFileSync('git', ['-c', 'core.quotepath=off', ...a], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] })
const read = (rev, f) => {
  if (rev === 'WORK') return existsSync(join(ROOT, f)) ? readFileSync(join(ROOT, f), 'utf8') : ''
  try { return git('show', `${rev}:${f}`) } catch { return '' }
}

const CHECK_FN = new Set(['check', 'expect', 'assert', 'ok', 'must', 'eq', 'chk'])
const TEST_FN = new Set(['it', 'test', 'describe'])
const OFF = new Set(['skip', 'only', 'todo', 'skipIf', 'runIf', 'fails'])
const BASELINES = /^scripts\/qa\/[a-z-]*baseline\.json$/
const GATES = ['.githooks/pre-push', '.github/workflows/ci.yml', 'backend/vitest.config.ts', 'backend/package.json']
const isCheckFile = (f) => /^backend\/tests\/.*\.ts$/.test(f) || /^scripts\/(qa|docs)\/.*\.mjs$/.test(f)

const printer = ts.createPrinter({ removeComments: true })
/** Mỗi phép kiểm = { key: chữ của lời gọi, title }. */
export function checksOf(file, src) {
  const out = []
  if (!src) return out
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS)
  const text = (n) => printer.printNode(ts.EmitHint.Unspecified, n, sf).replace(/\s+/g, ' ')
  const add = (kind, key, title) => out.push({ kind, key: `${kind}|${key}`, title: `${title}`.replace(/\s+/g, ' ').slice(0, 110), file })
  // tên gốc của chuỗi gọi: expect(x).not.toBe(y) → expect; it.each(t)('…') → it
  const rootOf = (n) => { let c = n; const mods = []; for (;;) {
    if (ts.isCallExpression(c)) c = c.expression
    else if (ts.isPropertyAccessExpression(c)) { mods.push(c.name.text); c = c.expression }
    else return { name: ts.isIdentifier(c) ? c.text : '', mods } } }
  const visit = (n, scope) => {
    if (ts.isCallExpression(n)) {
      const { name, mods } = rootOf(n)
      if (CHECK_FN.has(name)) { add('kiểm', `${scope}|${text(n)}`, name !== 'expect' && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]) ? n.arguments[0].text : `${scope} › ${text(n)}`); return }
      if (TEST_FN.has(name) && n.arguments.length) {
        const a = n.arguments[0], title = ts.isStringLiteralLike(a) ? a.text : text(a)
        const each = ts.isCallExpression(n.expression) ? n.expression.arguments[0] : undefined
        for (const m of mods) if (OFF.has(m)) add('tắt', `${m}|${title}`, `${name}.${m}: ${title}`)
        add('bài', title, title)
        // bảng ca của it.each: mỗi dòng là một ca
        if (each) (ts.isArrayLiteralExpression(each) ? each.elements : [each]).forEach(e => add('ca', `${title}|${text(e)}`, `${title} › ca ${text(e)}`))
        n.arguments.slice(1).forEach(x => visit(x, title)); return
      }
      if (file.endsWith('run-all.mjs') && name === 'qa') add('gói', text(n), text(n))
    }
    if (file.endsWith('09-static-gate.mjs')) {
      if (ts.isObjectLiteralExpression(n)) {
        const p = Object.fromEntries(n.properties.filter(ts.isPropertyAssignment).map(x => [x.name.getText(sf), x.initializer]))
        if (p.key && p.count) { add('luật', `${text(p.key)}|${text(p.count)}`, `luật ${text(p.key)}`); return }
      }
      if (ts.isFunctionDeclaration(n) && n.name?.text.startsWith('count')) { add('luật', text(n), `hàm ${n.name.text}`); return }
    }
    ts.forEachChild(n, c => visit(c, scope))
  }
  visit(sf, '')
  return out
}

const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => v && typeof v === 'object' ? flat(v, `${p}${k}.`) : [[p + k, v]])
const gateLines = (f, s) => f.endsWith('package.json') ? [`test: ${JSON.parse(s || '{}').scripts?.test}`]
  : s.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^(#|\/\/|\*)/.test(l) && (f.endsWith('.ts') || /\b(node|npm|npx|tsc)\b.*\b(scripts\/|test|tsc|build)/.test(l)))

function main() {
  let changed
  try { changed = git('diff', '--name-only', '--no-renames', base, ...(head === 'WORK' ? [] : [head])).split('\n').filter(Boolean) }
  catch { console.log(`[KHOÁ PHÉP KIỂM] không đọc được mốc ${base} — bỏ qua`); return 0 }

  const before = [], after = [], raised = []
  for (const f of changed) {
    if (isCheckFile(f)) { before.push(...checksOf(f, read(base, f))); after.push(...checksOf(f, read(head, f))) }
    else if (BASELINES.test(f)) {
      const o = read(base, f), n = read(head, f); if (!o) continue
      const now = new Map(flat(n ? JSON.parse(n) : {}))
      for (const [k, v] of flat(JSON.parse(o))) {
        if (!now.has(k)) raised.push(`${f}: bỏ mốc ${k}`)
        else if (typeof v === 'number' && now.get(k) > v) raised.push(`${f}: ${k} ${v} → ${now.get(k)}`)
      }
    } else if (GATES.includes(f)) {
      const now = new Set(gateLines(f, read(head, f)))
      for (const l of gateLines(f, read(base, f))) if (!now.has(l)) raised.push(`${f}: bỏ hoặc sửa "${l.slice(0, 100)}"`)
    }
  }
  // so theo tập có đếm trên TOÀN lượt đẩy ⇒ chuyển phép kiểm sang file khác không bị tính là xoá
  const count = new Map(); for (const c of after) if (c.kind !== 'tắt') count.set(c.key, (count.get(c.key) ?? 0) + 1)
  const lost = before.filter(c => { if (c.kind === 'tắt') return false; const n = count.get(c.key) ?? 0; if (n) count.set(c.key, n - 1); return !n })
  const wasOff = new Set(before.filter(c => c.kind === 'tắt').map(c => c.key))
  const off = after.filter(c => c.kind === 'tắt' && !wasOff.has(c.key))
  const titles = new Set(after.map(c => `${c.kind}|${c.title}`))
  const list = [...raised.map(x => `NÂNG MỐC / BỎ CỔNG  ${x}`), ...off.map(c => `TẮT  ${c.file}: ${c.title}`),
    ...lost.map(c => `${titles.has(`${c.kind}|${c.title}`) ? 'SỬA' : 'BỎ '}  ${c.file}: [${c.kind}] ${c.title}`)]

  if (!list.length) { console.log(`[KHOÁ PHÉP KIỂM] XANH — không phép kiểm nào bị bớt hay sửa (${changed.length} file đổi)`); return 0 }
  const msgs = head === 'WORK' ? '' : git('log', '--format=%B', `${base}..${head}`)
  const why = [...msgs.matchAll(/^Doi-phep-kiem:[ \t]*(\S.{14,})$/gm)].map(m => m[1].trim())
  console.log(`[KHOÁ PHÉP KIỂM] ${list.length} chỗ bớt / sửa phép kiểm:`)
  list.slice(0, 40).forEach(x => console.log(`   ${x}`)); if (list.length > 40) console.log(`   … và ${list.length - 40} chỗ nữa`)
  if (why.length) { console.log(`   ✅ có lý do: ${why.join(' · ')}`); return 0 }
  console.log('   ❌ CHƯA CÓ LÝ DO. Nếu đúng là cần đổi, thêm vào commit dòng:  Doi-phep-kiem: <vì sao luật đổi>')
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`::error title=Khoá phép kiểm::${list.length} phép kiểm bị bớt / sửa mà commit không có dòng "Doi-phep-kiem:" — vd ${list[0].replace(/%/g, '%25')}`)
  return 1
}
process.exitCode = main()
