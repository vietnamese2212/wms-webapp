// C242 (02/01/2027): hai lệnh khoá ngược thứ tự ⇒ Postgres huỷ một bên (40P01). Lượt bị huỷ chưa ghi gì nên phải tự gửi lại.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
beforeAll(() => { process.env.SUPABASE_URL ??= 'http://localhost:1'; process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'x' })
afterEach(() => vi.unstubAllGlobals())

describe('kẹt khoá chéo', () => {
  it('40P01 ⇒ gửi lại, người gọi nhận kết quả như thường', async () => {
    const f = vi.fn().mockResolvedValueOnce(reply(500, { code: '40P01', message: 'deadlock detected' })).mockResolvedValue(reply(200, { ok: true }))
    vi.stubGlobal('fetch', f)
    const { supabase } = await import('../../src/lib/supabase')
    const { data, error } = await supabase.rpc('bat_ky', { a: 1 })
    expect(error).toBeNull(); expect(data).toEqual({ ok: true }); expect(f).toHaveBeenCalledTimes(2)
  })
  it('lỗi khác KHÔNG gửi lại', async () => {
    const f = vi.fn().mockImplementation(async () => reply(500, { code: 'XX000', message: 'hỏng' }))
    vi.stubGlobal('fetch', f)
    const { supabase } = await import('../../src/lib/supabase')
    expect((await supabase.rpc('bat_ky', { a: 1 })).error?.code).toBe('XX000'); expect(f).toHaveBeenCalledTimes(1)
  })
  it('bản mới nhất của mọi hàm đổi ô pallet khoá Location trước InventoryEntry', () => {
    const dir = join(__dirname, '../../migrations'); const last = new Map<string, string>()
    for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort())
      for (const part of readFileSync(join(dir, file), 'utf8').split(/CREATE (?:OR REPLACE )?FUNCTION\s+(?:public\.)?"?/i).slice(1)) {
        const tag = /\bAS\s+(\$\w*\$)/i.exec(part); if (!tag) continue
        last.set(/^\w+/.exec(part)?.[0] ?? '', part.slice(tag.index + tag[0].length).split(tag[1])[0].replace(/--.*$/gm, ''))
      }
    const bad = [...last].filter(([, b]) => /UPDATE\s+"InventoryEntry"[^;]*SET[^;]*\blocation_id\s*=/i.test(b)).filter(([, b]) => {
      const loc = b.search(/FROM\s+"Location"[^;]*FOR\s+UPDATE/i), ent = b.search(/FROM\s+"InventoryEntry"[^;]*FOR\s+UPDATE|UPDATE\s+"InventoryEntry"/i)
      return loc < 0 || loc > ent
    }).map(([n]) => n)
    expect(last.has('pallet_merge_apply')).toBe(true)
    expect(bad).toEqual([])
  })
})
