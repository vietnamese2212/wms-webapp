// Dev hai máy (scripts/dev): tự lấy bản mới lúc mở phiên chỉ được TIẾN THẲNG, không bao giờ đụng việc đang dở; gói mang sang laptop không được có khoá production.
import { execFileSync, spawnSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const REPO = path.resolve(__dirname, '../../..')
let dir: string
const at = (...p: string[]) => path.join(dir, ...p)
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: at(cwd), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const commit = (cwd: string, file: string, text: string) => { mkdirSync(path.dirname(at(cwd, file)), { recursive: true }); writeFileSync(at(cwd, file), text); git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'sửa ' + file) }
const head = (cwd: string) => git(cwd, 'rev-parse', 'HEAD')
/** Mở phiên trên máy bàn: trả câu báo (rỗng = im lặng). */
function open(): string {
  const r = spawnSync(process.execPath, [path.join(REPO, 'scripts/dev/sync-dev.mjs')], { env: { ...process.env, SYNC_DEV_ROOT: at('ban') }, encoding: 'utf8' })
  expect(r.status).toBe(0)
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : ''
}
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'wms-hai-may-'))
  mkdirSync(at('hub')); git('hub', 'init', '-q', '--bare', '-b', 'dev')
  mkdirSync(at('laptop')); git('laptop', 'init', '-q', '-b', 'dev'); git('laptop', 'remote', 'add', 'origin', at('hub'))
  commit('laptop', 'a.txt', '1'); git('laptop', 'push', '-q', 'origin', 'dev')
  git('.', 'clone', '-q', at('hub'), 'ban')
})
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

describe('tự lấy bản mới khi mở phiên', () => {
  it('không có gì mới ⇒ im lặng', () => { expect(open()).toBe('') })
  it('laptop đẩy lên ⇒ máy bàn có đúng bản đó, nhắc khi thư viện đổi', () => {
    commit('laptop', 'frontend/package-lock.json', '{}'); git('laptop', 'push', '-q', 'origin', 'dev')
    const said = open()
    expect(head('ban')).toBe(head('laptop'))
    expect(said).toContain('Đã lấy 1 commit'); expect(said).toContain('npm ci trong frontend')
  })
  it('đang sửa dở ⇒ không lấy, file dở còn nguyên', () => {
    commit('laptop', 'b.txt', '2'); git('laptop', 'push', '-q', 'origin', 'dev'); writeFileSync(at('ban', 'a.txt'), 'đang dở')
    const old = head('ban')
    expect(open()).toContain('sửa dở')
    expect(head('ban')).toBe(old); expect(readFileSync(at('ban', 'a.txt'), 'utf8')).toBe('đang dở')
  })
  it('hai máy cùng có commit ⇒ không tự gộp', () => {
    commit('laptop', 'b.txt', '2'); git('laptop', 'push', '-q', 'origin', 'dev'); commit('ban', 'c.txt', '3')
    const old = head('ban')
    expect(open()).toContain('Hai máy đều có commit mới'); expect(head('ban')).toBe(old)
  })
  it('file chưa add trùng tên file mới ⇒ không đè', () => {
    commit('laptop', 'b.txt', '2'); git('laptop', 'push', '-q', 'origin', 'dev'); writeFileSync(at('ban', 'b.txt'), 'của máy bàn')
    expect(open()).toContain('chưa lấy về được'); expect(readFileSync(at('ban', 'b.txt'), 'utf8')).toBe('của máy bàn')
  })
  it('còn commit chưa đẩy ⇒ nhắc', () => { commit('ban', 'c.txt', '3'); expect(open()).toContain('1 commit chưa đẩy') })
  it('mất mạng ⇒ vẫn mở phiên được', () => { git('ban', 'remote', 'set-url', 'origin', at('khong-co')); expect(open()).toContain('Chưa hỏi được GitHub') })
})

it('gói sang laptop: bỏ khoá production và ghi chú, không in giá trị', () => {
  for (const f of ['laptop-bundle.mjs', 'paths.mjs']) { mkdirSync(at('app/scripts/dev'), { recursive: true }); writeFileSync(at('app/scripts/dev', f), readFileSync(path.join(REPO, 'scripts/dev', f))) }
  mkdirSync(at('app/backend')); mkdirSync(at('usb'))
  writeFileSync(at('app/backend/.env'), '# cu: postgres://GHICHU\nDATABASE_URL=GIATRI1\nLOF_DATABASE_URL=GIATRI2\nKHAC=https://svicyfquresxaigfxsdb.supabase.co\n')
  const pack = (to: string) => spawnSync(process.execPath, [at('app/scripts/dev/laptop-bundle.mjs'), to], { encoding: 'utf8', env: { ...process.env, USERPROFILE: dir, HOME: dir } })
  const r = pack(at('usb'))
  expect(readFileSync(at('usb/WMS-laptop/backend.env'), 'utf8')).toBe('DATABASE_URL=GIATRI1\n')
  expect(r.stdout).toContain('bỏ LOF_DATABASE_URL, KHAC'); expect(r.stdout + r.stderr).not.toMatch(/GIATRI|GHICHU/)
  expect(pack(at('app')).status).toBe(1); expect(existsSync(at('app/WMS-laptop'))).toBe(false)
})
