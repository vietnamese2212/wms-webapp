// Lớp C79 (lặp 11/10 · 22/12 · 27/12): trigger FOR EACH ROW mà hàm ghi bảng / phát realtime ⇒ một câu N dòng hoá N câu con + N tín hiệu.
// Gói QA 00 mục 14d hỏi DB thật nhưng chỉ chạy tay ⇒ lần nào cũng phát hiện muộn. Bản này đọc migration, chạy ở mọi lần đẩy code.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { KNOWN_ROW_TRIGGERS } from '../../../scripts/qa/known-row-triggers.mjs'

const dir = path.resolve(__dirname, '../../migrations')
const noComment = (s: string) => s.replace(/--[^\n]*/g, '')

function scan(files: { name: string; sql: string }[]) {
  const fns = new Map<string, string>(), trg = new Map<string, { row: boolean; fn: string; file: string }>()
  for (const { name, sql } of files) {
    for (const m of sql.matchAll(/CREATE OR REPLACE FUNCTION\s+(?:public\.)?"?(\w+)"?\s*\([\s\S]*?\bAS\s+(\$\w*\$)([\s\S]*?)\2/gi)) fns.set(m[1], noComment(m[3]))
    // bỏ thân hàm rồi mới tìm trigger: câu CREATE TRIGGER trong hàm sinh động không phải trạng thái của DB
    const top = noComment(sql.replace(/(\$\w*\$)[\s\S]*?\1/g, "''"))
    for (const m of top.matchAll(/DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?(\w+)\s+ON\s+(?:public\.)?"?(\w+)"?|CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+(\w+)\s([^;]*?)\bON\s+(?:public\.)?"?(\w+)"?([^;]*?)EXECUTE\s+(?:FUNCTION|PROCEDURE)\s+(?:public\.)?(\w+)/gi)) {
      if (m[1]) trg.delete(`${m[2]} :: ${m[1]}`)
      else trg.set(`${m[5]} :: ${m[3]}`, { row: /FOR\s+EACH\s+ROW/i.test(m[6]), fn: m[7], file: name })
    }
  }
  // ghi gián tiếp qua một hàm khác: chỉ tính trigger từ 27/12 trở đi (các hàng đợi / sổ tổng cũ vẫn chạy ổn, không bới lại)
  const writes = (fn: string, deep: boolean, seen = new Set<string>()): boolean => {
    const b = fns.get(fn); if (!b || seen.has(fn)) return false
    seen.add(fn)
    return /\bINSERT\s+INTO\b|\bUPDATE\s+(?:ONLY\s+)?(?:public\.)?"?\w+"?(?:\s+\w+)?\s+SET\b|\bDELETE\s+FROM\b|realtime\.send/i.test(b)
      || (deep && [...b.matchAll(/\bPERFORM\s+(?:public\.)?(\w+)\s*\(/gi)].some(m => writes(m[1], deep, seen)))
  }
  return [...trg].filter(([, t]) => t.row && writes(t.fn, t.file >= '20261227')).map(([k, t]) => ({ k, file: t.file }))
}
const all = readdirSync(dir).filter(f => f.endsWith('.sql')).sort().map(name => ({ name, sql: readFileSync(path.join(dir, name), 'utf8') }))

describe('Trigger từng dòng ghi bảng khác', () => {
  it('không có trigger mới ngoài danh sách đã cân nhắc', () => {
    expect(scan(all).filter(x => !KNOWN_ROW_TRIGGERS.includes(x.k))).toEqual([])
  })
  it('lưới bắt được bản lỗi thật (Nhập upload 27/12 trước khi sửa) và ghi gián tiếp qua hàm khác', () => {
    const before = scan(all.filter(f => f.name < '20261227d'))
    expect(before.map(x => x.k)).toContain('InventoryEntry :: trg_inbound_upload_link')
    expect(before.map(x => x.k)).toContain('tank_lot :: trg_mes_close_lot')
  })
})
