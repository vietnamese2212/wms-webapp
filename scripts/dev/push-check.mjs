// Hết mỗi lượt của Claude (hook Stop): việc phiên này vừa làm mà chưa lên GitHub thì nhắc Claude commit + đẩy, để người dùng đổi máy không phải nhớ gõ "cất việc".
// Chỉ đọc và nhắc, không tự commit: Claude chọn file, cổng pre-push vẫn chạy (repo công khai, đẩy mù là lộ file riêng).
// Không lặp vô hạn: mỗi lượt nhắc một lần (stop_hook_active), cùng một trạng thái không nhắc lại. Lỗi gì cũng thoát 0.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = process.env.SYNC_DEV_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const git = (...args) => execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: ROOT, encoding: 'utf8', timeout: 15000, windowsHide: true, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] })
const TAIL = 40 << 20 // nhật ký phiên có thể vài trăm MB, việc của lượt này nằm ở cuối
const NEVER = /^(docs\/presentation|ui-ux)\//

/** Các lệnh sửa file / chạy lệnh của phiên này, gộp thành một chuỗi để dò tên file. */
function sessionActions(file) {
  if (!file || !existsSync(file)) return ''
  const fd = openSync(file, 'r')
  try {
    const size = fstatSync(fd).size, buf = Buffer.alloc(Math.min(size, TAIL))
    readSync(fd, buf, 0, buf.length, size - buf.length)
    const out = []
    for (const line of buf.toString('utf8').split('\n')) {
      if (!line.includes('"tool_use"')) continue
      try { for (const c of JSON.parse(line).message?.content ?? []) if (c.type === 'tool_use' && /^(Edit|Write|NotebookEdit|Bash|PowerShell)$/.test(c.name)) out.push(c.input.file_path ?? c.input.notebook_path ?? c.input.command ?? '') } catch { /* dòng đầu bị cắt */ }
    }
    return out.join('\n')
  } finally { closeSync(fd) }
}

function run() {
  const input = JSON.parse(readFileSync(0, 'utf8') || '{}')
  if (input.stop_hook_active || git('rev-parse', '--abbrev-ref', 'HEAD').trim() !== 'dev') return
  const ahead = Number(git('rev-list', '--count', 'origin/dev..HEAD'))
  const changed = git('status', '--porcelain', '-z', '--no-renames', '--untracked-files=all').split('\0').filter(Boolean).map(l => l.slice(3)).filter(f => !NEVER.test(f))
  const did = changed.length ? sessionActions(input.transcript_path) : ''
  const mine = changed.filter(f => did.includes(path.basename(f)))
  if (!ahead && !mine.length) return

  const stamp = path.resolve(ROOT, git('rev-parse', '--git-path', 'wms-push-check').trim())
  const mtime = f => { try { return statSync(path.join(ROOT, f)).mtimeMs } catch { return 0 } }
  const state = createHash('sha1').update(JSON.stringify([input.session_id, git('rev-parse', 'HEAD'), ahead, mine.map(f => [f, mtime(f)])])).digest('hex')
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === state) return
  writeFileSync(stamp, state)

  const what = [mine.length && `${mine.length} file phiên này có đụng chưa commit:\n${mine.slice(0, 20).map(f => '- ' + f).join('\n')}`, ahead && `${ahead} commit chưa đẩy`].filter(Boolean).join('\n')
  console.log(JSON.stringify({ decision: 'block', reason: `[Đồng bộ hai máy] Còn việc chưa lên GitHub, máy kia chưa thấy.\n${what}\n
- Phần của phiên này đã chạy được: commit từng file rồi git push origin dev. Việc còn dở thì ghi vào docs/plans/ trong cùng commit.
- Chưa chạy được mà không sửa xong ngay: đừng đẩy, nói rõ với người dùng phần nào còn nằm ở máy này.
- File của phiên khác, file người dùng bảo chưa commit, file chứa khoá hoặc dữ liệu riêng: để yên.
Không lặp lại báo cáo vừa viết, chỉ thêm một dòng kết quả.` }))
}
try { run() } catch { /* không chặn việc kết thúc lượt */ }
