// C210 (27/12): mốc đóng phiếu (trigger hoãn tới COMMIT) sửa dòng mẻ LẦN THỨ HAI trong cùng giao dịch ⇒ Postgres kiểm lại khoá ngoại
// production_batch.tank_id và xin KEY SHARE trên dòng bồn. Cửa bồn nào khoá bồn bằng FOR UPDATE rồi chờ mẻ là khoá chéo (đo: 33 lần / 3.840 thao tác).
// Luật: hàm SQL khoá dòng bồn bằng FOR NO KEY UPDATE — vẫn loại trừ nhau giữa các cửa bồn, không chặn phép kiểm khoá ngoại.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

const dir = path.resolve(__dirname, '../../migrations')

/** thân MỚI NHẤT của từng hàm theo thứ tự tên file migration */
function latestFunctions(): Map<string, { file: string; body: string }> {
  const out = new Map<string, { file: string; body: string }>()
  for (const f of readdirSync(dir).filter(x => x.endsWith('.sql')).sort()) {
    const sql = readFileSync(path.join(dir, f), 'utf8')
    for (const m of sql.matchAll(/CREATE OR REPLACE FUNCTION\s+(?:public\.)?"?(\w+)"?\s*\([\s\S]*?\bAS\s+(\$\w*\$)([\s\S]*?)\2/gi)) out.set(m[1], { file: f, body: m[3] })
  }
  return out
}
const FOR_UPDATE_TANK = /FROM\s+production_tank\b[^;]*?\bFOR\s+UPDATE\b/i

describe('Khoá dòng bồn không chặn phép kiểm khoá ngoại của mẻ', () => {
  const fns = latestFunctions()
  it('đọc được thân các cửa bồn (test không rỗng)', () => {
    for (const n of ['mes_tank_fill', 'mes_tank_take', 'mes_tank_qa', 'mes_tank_transfer', 'mes_batch_create', 'mes_run_redraw']) {
      expect(fns.get(n)?.body, n).toMatch(/FROM\s+production_tank\b[^;]*?\bFOR\s+NO\s+KEY\s+UPDATE\b/i)
    }
  })
  it('không hàm nào khoá production_tank bằng FOR UPDATE', () => {
    const bad = [...fns].filter(([, v]) => FOR_UPDATE_TANK.test(v.body)).map(([n, v]) => `${n} (${v.file})`)
    expect(bad).toEqual([])
  })
})
