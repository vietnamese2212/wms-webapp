// Hook PreToolUse của Gemini (agy) — khai ở .agents/hooks.json. Chặn CỨNG mọi bước có thể tốn hạn mức Supabase / Vercel
// hoặc đụng bí mật / trạng thái git. Luật bằng chữ nằm ở GEMINI.md; đây là phần máy thi hành.
// Vào: JSON trên stdin { toolCall: { name, args } }. Ra: JSON trên stdout { decision, reason }.
// Không khớp luật nào ⇒ "ask" (để quyền thường của agy quyết — chạy -p với allow command(*) thì vẫn chạy).
import { readFileSync } from 'node:fs'

function out(decision, reason) {
  process.stdout.write(JSON.stringify(reason ? { decision, reason } : { decision }))
  process.exit(0)
}

let input = {}
try { input = JSON.parse(readFileSync(0, 'utf8') || '{}') } catch { out('deny', 'Hook không đọc được bước sắp chạy — chặn cho an toàn.') }
const name = String(input?.toolCall?.name ?? '')
const args = input?.toolCall?.args ?? {}
const all = JSON.stringify(args)
const cmd = String(args.CommandLine ?? args.commandLine ?? args.command ?? '')

// 1. Bí mật — mọi công cụ (đọc file, chạy lệnh, …)
if (/backend[\\/]+\.env\b|(^|[\\/"\s])\.env(\.local)?["\s]|\.mcp\.json|\.localdb[\\/]+secrets\.json|frontend[\\/]+\.env/i.test(all))
  out('deny', 'Không đọc / in file bí mật (.env, .mcp.json, secrets.json). Mọi thứ cần để test đã có trong scripts/localdb.')

const isCmd = /run_command|command|shell|terminal/i.test(name) || cmd !== ''
const isBrowser = /^browser/i.test(name)

if (isCmd || isBrowser) {
  const text = isCmd ? cmd : all
  const rules = [
    [/vercel\.app|vercel\.com|(^|[;&|]\s*|\bnpx\s+)vercel\b/i, 'Không gọi Vercel (Preview / production / CLI) — test chạy vào backend tại máy cổng 4100.'],
    [/supabase\.co|supabase\.com|\bsupabase\s+(db|link|start|functions)/i, 'Không gọi Supabase thật — dùng DB tại máy qua scripts/localdb.'],
    [/QA_ALLOW_PREVIEW/i, 'Không bật bắn vào Preview.'],
    [/\b(DIRECT_URL|DATABASE_URL|LOF_DATABASE_URL|SUPABASE_SERVICE_ROLE_KEY|PGPASSWORD)\b/i, 'Không dùng chuỗi kết nối / khoá dịch vụ.'],
    [/\bgit\s+(push|commit|reset|checkout|switch|stash|rebase|merge|clean|restore|tag|am|cherry-pick|revert)\b/i, 'Gemini không đổi trạng thái git — chỉ đọc (status / log / diff / show).'],
    [/\bgh\s+/i, 'Không dùng GitHub CLI (chạy workflow CI là bắn vào Preview).'],
    [/scripts[\\/]+localdb[\\/]+(pull-schema|pull-data|pull-fixtures|setup-db)/i, 'Các bước dựng lại DB tại máy đọc staging — chỉ người dùng / Claude chạy.'],
    [/\bdb:types\b|apply_mig|\bmigrate\b/i, 'Không đổi schema / sinh kiểu từ staging.'],
    [/scripts[\\/]+qa[\\/]+ci-account/i, 'Tài khoản test do scripts/localdb/qa.mjs tự cấp trên DB tại máy.'],
    [/\bnpm\s+(run\s+)?(dev|start)\b|\bvite\b(?!.*5180)/i, 'Không chạy dev server thường (trỏ staging) — dùng scripts/localdb/backend.mjs (4100) và frontend.mjs (5180).'],
    [/scripts[\\/]+qa[\\/]+run-all/i, 'Không chạy run-all — chạy từng gói qua scripts/localdb/qa.mjs.'],
  ]
  for (const [re, why] of rules) if (re.test(text)) out('deny', why)

  // node chỉ chạy script ĐÃ CHO PHÉP: runner tại máy (qa.mjs nạp net-guard chặn mọi kết nối ra ngoài localhost), các
  // công cụ đo tại máy, cổng tĩnh. Script tự viết ⇒ scripts/qa/gemini/<tên>.mjs rồi chạy qua qa.mjs. Chạy thẳng một file
  // .mjs / node -e thì không có gì chặn lời gọi mạng bên trong file ⇒ chặn ở đây.
  if (isCmd) {
    const nodeRuns = [...cmd.matchAll(/(?:^|[;&|(]\s*|\s)node(?:\.exe)?\s+([^;&|]*)/gi)].map(m => m[1].trim())
    const okRun = (a) => /^(--check|-c|-v|--version)\b/.test(a)
      || /^"?scripts[\\/]+localdb[\\/]+(start|stop|backend|frontend|qa|api-probe|page-probe|seed-big)\.mjs\b/i.test(a)
      || /^"?scripts[\\/]+qa[\\/]+(09-static-gate|coverage-surface)\.mjs\b/i.test(a)
    const bad = nodeRuns.find(a => !okRun(a))
    if (bad !== undefined)
      out('deny', `node chỉ chạy: scripts/localdb/{start,stop,backend,frontend,qa,api-probe,page-probe,seed-big}.mjs, scripts/qa/09-static-gate.mjs. Gói / script kiểm thử: node scripts/localdb/qa.mjs <gói>.mjs (script riêng đặt ở scripts/qa/gemini/). Bị chặn: node ${bad.slice(0, 80)}`)
  }

  // psql chỉ vào máy này
  if (isCmd && /\bpsql\b/i.test(cmd) && !/(localhost|127\.0\.0\.1)/.test(cmd))
    out('deny', 'psql chỉ được nối DB tại máy (localhost).')

  // URL ra ngoài máy (curl / wget / Invoke-WebRequest / trình duyệt) — chỉ localhost
  const urls = text.match(/https?:\/\/[^\s"'`)]+/gi) ?? []
  const outside = urls.filter(u => !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(u))
  if (outside.length)
    out('deny', `Chỉ gọi localhost (backend 4100, frontend 5180). Chặn: ${outside.slice(0, 2).join(', ')}`)
}

out('ask')
