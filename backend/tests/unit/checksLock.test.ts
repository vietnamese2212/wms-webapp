// Khoá phép kiểm (scripts/qa/checks-lock.mjs): dựng repo git tạm rồi thử từng cách "sửa test cho xanh".
import { execFileSync, spawnSync } from 'child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const SCRIPT = path.resolve(__dirname, '../../../scripts/qa/checks-lock.mjs')
const T = 'backend/tests/unit/a.test.ts', P = 'scripts/qa/99-x.mjs', B = 'scripts/qa/static-baseline.json'
const TEST = "it('cộng', () => { expect(1 + 1).toBe(2) })\nit.each([[1, 2], [3, 4]])('ca %i', (a, b) => { expect(a).toBeLessThan(b) })\n"
const PACK = "check('1. tồn đúng', x === 5)\ncheck('2. chặn kho lạ', r.status === 403)\n"
let dir: string, base: string
const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: dir, encoding: 'utf8' }).trim()
const put = (f: string, s: string) => { mkdirSync(path.join(dir, path.dirname(f)), { recursive: true }); writeFileSync(path.join(dir, f), s) }
function run(files: Record<string, string>, msg = 'sửa'): { code: number | null; out: string } {
  git('checkout', '-q', '-f', base)
  for (const [f, s] of Object.entries(files)) put(f, s)
  git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', msg)
  const r = spawnSync(process.execPath, [SCRIPT, base, 'HEAD'], { env: { ...process.env, CHECKS_LOCK_ROOT: dir, GITHUB_ACTIONS: '' }, encoding: 'utf8' })
  return { code: r.status, out: r.stdout + r.stderr }
}

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'wms-lock-'))
  git('init', '-q'); put(T, TEST); put(P, PACK); put(B, '{"as_any": 3}\n')
  git('add', '-A'); git('commit', '-q', '-m', 'gốc'); base = git('rev-parse', 'HEAD')
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('khoá phép kiểm', () => {
  it.each<[string, Record<string, string>, string]>([
    ['đổi kết quả mong đợi', { [T]: TEST.replace('toBe(2)', 'toBe(3)') }, 'SỬA|BỎ'],
    ['bỏ một ca của it.each', { [T]: TEST.replace(', [3, 4]', '') }, 'BỎ'],
    ['tắt bài kiểm', { [T]: TEST.replace("it('cộng'", "it.skip('cộng'") }, 'TẮT'],
    ['nới điều kiện của gói QA', { [P]: PACK.replace('=== 403', '>= 400') }, 'SỬA'],
    ['xoá một phép kiểm', { [P]: PACK.split('\n')[0] }, 'BỎ'],
    ['nâng mốc cổng tĩnh', { [B]: '{"as_any": 4}\n' }, 'NÂNG MỐC'],
    ['bỏ hẳn một mốc', { [B]: '{}\n' }, 'NÂNG MỐC'],
  ])('%s ⇒ chặn; có lý do trong commit ⇒ cho qua', (_n, files, word) => {
    const r = run(files)
    expect(r.out).toMatch(new RegExp(word))
    expect(r.code).toBe(1)
    expect(run(files, 'sửa\n\nDoi-phep-kiem: người dùng đổi luật ngày 23/12').code).toBe(0)
    expect(run(files, 'sửa\n\nDoi-phep-kiem: ngắn quá').code).toBe(1)
  })

  it.each<[string, Record<string, string>]>([
    ['thêm phép kiểm', { [P]: `${PACK}check('3. mới', true)\n` }],
    ['chỉ đổi thụt lề và chú thích', { [P]: `// ghi chú\n${PACK.replace('x === 5', '\n    x === 5')}` }],
    ['chuyển phép kiểm sang file khác', { [P]: '', 'scripts/qa/98-y.mjs': PACK }],
    ['hạ mốc cổng tĩnh', { [B]: '{"as_any": 1}\n' }],
  ])('%s ⇒ không đòi lý do', (_n, files) => {
    const r = run(files)
    expect(r.out).toMatch(/XANH/)
    expect(r.code).toBe(0)
  })
})
