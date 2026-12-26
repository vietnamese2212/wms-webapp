// Gói đồ KHÔNG có trên GitHub để mang sang máy dev phụ: file .env (đã BỎ khoá production) + trí nhớ của Claude.
// Chạy trên máy chính, chỉ tới USB: node scripts/dev/laptop-bundle.mjs F:\     Máy phụ nhận bằng: node scripts/dev/setup-machine.mjs --from F:\WMS-laptop
// Gói chứa khoá staging: không gửi qua chat / email, chép xong thì xoá khỏi USB. Script chỉ in TÊN khoá, không in giá trị.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { memoryDir } from './paths.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const PROD_REF = 'svicyfquresxaigfxsdb'                              // DB production: máy phụ không được cầm
if (!process.argv[2]) { console.error('Thiếu nơi đặt gói. Ví dụ: node scripts/dev/laptop-bundle.mjs F:\\'); process.exit(1) }
const out = path.join(path.resolve(process.argv[2]), 'WMS-laptop')
if (!path.relative(ROOT, out).startsWith('..') && !path.isAbsolute(path.relative(ROOT, out))) { console.error('Không đặt gói trong thư mục dự án (repo công khai).'); process.exit(1) }
fs.mkdirSync(out, { recursive: true })
for (const d of ['backend', 'frontend']) {
  const src = path.join(ROOT, d, '.env')
  if (!fs.existsSync(src)) { console.log(`${d}/.env: không có, bỏ qua`); continue }
  const kept = [], dropped = []
  for (const line of fs.readFileSync(src, 'utf8').split(/\r?\n/)) {
    const key = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1]
    if (!key) continue                                              // bỏ cả ghi chú: có thể chứa chuỗi kết nối cũ
    if (/^(LOF|TEST)_/.test(key) || line.includes(PROD_REF)) dropped.push(key); else kept.push([key, line])
  }
  fs.writeFileSync(path.join(out, `${d}.env`), kept.map(k => k[1]).join('\n') + '\n')
  console.log(`${d}/.env: lấy ${kept.map(k => k[0]).join(', ')}${dropped.length ? ` · bỏ ${dropped.join(', ')}` : ''}`)
}
const mem = memoryDir(ROOT, os.homedir())
if (fs.existsSync(mem)) { fs.cpSync(mem, path.join(out, 'memory'), { recursive: true }); console.log(`trí nhớ Claude: ${fs.readdirSync(mem).length} file`) }
console.log(`\nXong: ${out}\nTrên laptop: node scripts/dev/setup-machine.mjs --from <thư mục WMS-laptop>. Chép xong thì xoá gói.`)
