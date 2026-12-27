// Tự lấy bản mới của nhánh dev khi mở phiên Claude (hook SessionStart ở .claude/settings.json) — cho việc dev trên hai máy.
// `--prompt` (hook UserPromptSubmit): phiên mở sẵn cũng tự lấy, tối đa 5 phút hỏi GitHub một lần, chỉ lên tiếng khi có bản mới.
// Chỉ tiến thẳng (fast-forward) và chỉ khi không có file đang sửa dở. Mọi ca khác: không động vào code, chỉ báo cho Claude và người dùng.
// Không bao giờ làm hỏng việc mở phiên: lỗi gì cũng thoát 0. Chạy tay: node scripts/dev/sync-dev.mjs
import { execFileSync } from 'node:child_process'
import { statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = process.env.SYNC_DEV_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const PROMPT = process.argv.includes('--prompt')
const git = (args, timeout = 10000) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } }).trim()

/** @param {string} text câu cho cả người dùng lẫn Claude @param {string} [more] phần chỉ Claude cần */
const say = (text, more = '') => console.log(JSON.stringify({ systemMessage: text, hookSpecificOutput: { hookEventName: PROMPT ? 'UserPromptSubmit' : 'SessionStart', additionalContext: `[Đồng bộ hai máy] ${text}${more ? '\n' + more : ''}` } }))

function run() {
  if (git(['rev-parse', '--abbrev-ref', 'HEAD']) !== 'dev') return
  const stamp = path.resolve(ROOT, git(['rev-parse', '--git-path', 'wms-sync-dev']))
  if (PROMPT) { try { if (Date.now() - statSync(stamp).mtimeMs < 5 * 60000) return } catch { /* chưa hỏi lần nào */ } }
  writeFileSync(stamp, '')
  try { git(['fetch', '--quiet', 'origin', 'dev'], PROMPT ? 8000 : 20000) } catch { if (!PROMPT) say('Chưa hỏi được GitHub xem có bản mới không (mất mạng?). Code trên máy có thể cũ.'); return }
  const [ahead, behind] = git(['rev-list', '--left-right', '--count', 'HEAD...origin/dev']).split(/\s+/).map(Number)
  const dirty = git(['status', '--porcelain', '--untracked-files=no']) !== ''
  if (!behind) { if (ahead && !PROMPT) say(`Máy này còn ${ahead} commit chưa đẩy lên GitHub, máy kia chưa thấy.`); return }
  if (ahead) { say(`Hai máy đều có commit mới (ở đây ${ahead}, trên GitHub ${behind}). Chưa tự gộp.`, 'Trước khi sửa tiếp: xem git log HEAD..origin/dev, rồi git pull --rebase khi không còn file sửa dở.'); return }
  if (dirty) { say(`GitHub có ${behind} commit mới nhưng máy này đang có file sửa dở nên chưa lấy về.`, 'Commit phần đang dở rồi git pull --rebase; không stash hay bỏ thay đổi của phiên khác.'); return }
  const old = git(['rev-parse', 'HEAD'])
  try { git(['merge', '--ff-only', '--quiet', 'origin/dev'], 60000) } catch (e) { say(`GitHub có ${behind} commit mới nhưng chưa lấy về được.`, String(e.stderr || e.message).slice(0, 600)); return }
  const files = git(['diff', '--name-only', old, 'HEAD']).split('\n')
  const notes = ['backend', 'frontend'].filter(d => files.includes(`${d}/package-lock.json`)).map(d => `Thư viện đổi: chạy npm ci trong ${d} trước khi build hoặc test.`)
  if (files.some(f => f.startsWith('backend/migrations/'))) notes.push('Có migration mới: hai máy dùng chung DB staging nên máy kia thường đã áp, kiểm DB trước khi áp lại.')
  say(`Đã lấy ${behind} commit mới từ GitHub.`, [...notes, git(['log', '--format=- %h %s', '-15', `${old}..HEAD`])].join('\n'))
}
try { run() } catch (e) { if (!PROMPT) say('Không kiểm tra được bản mới.', String(e.message).slice(0, 300)) }
