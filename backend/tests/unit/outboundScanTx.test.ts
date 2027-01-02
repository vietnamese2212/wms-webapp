// C241 (02/01/2027): bốn cửa ghi của quét xuất chạm 2–3 sổ. Ghi bằng lệnh rời thì máy chủ bị ngắt ở giữa là dòng đơn báo đủ mà hàng chưa lên xe.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const src = readFileSync(join(__dirname, '../../src/controllers/wms/outboundController.ts'), 'utf8')
const sql = readFileSync(join(__dirname, '../../migrations/20270102a_outbound_scan_commit.sql'), 'utf8')
const body = (fn: string) => { const i = src.indexOf(`export async function ${fn}(`); expect(i).toBeGreaterThan(0); return src.slice(i, src.indexOf('\nexport async function ', i + 10)) }
const DOORS: [string, string][] = [['scanItem', 'outbound_scan_commit'], ['deleteScanEntry', 'outbound_unscan'], ['confirmLoosePickingItem', 'outbound_confirm_loose'], ['manualLooseItem', 'outbound_manual_loose']]

describe('quét xuất ghi một lần (C241)', () => {
  it.each(DOORS)('%s ghi qua %s, không tự ghi sổ quét / dòng đơn / tồn bằng lệnh rời', (fn, rpc) => {
    const b = body(fn)
    expect(b).toContain(`outboundTx('${rpc}'`)
    expect(b).not.toMatch(/from\('(OutboundScanEntry|OutboundItem|InventoryEntry)'\)\s*\.(insert|update|upsert|delete)\(/)
    expect(b).not.toMatch(/outbound_(claim_quota|consume_exact|reserve_exact|adjust_entry)/)
  })
  it('mỗi hàm khoá dòng đơn rồi mới chạm tồn', () => {
    for (const [, rpc] of DOORS) {
      const f = sql.slice(sql.indexOf(`FUNCTION public.${rpc}(`)).split('END $$;')[0]
      const lock = f.search(/FROM "OutboundItem" WHERE id = \S+ FOR UPDATE/)
      expect(lock, rpc).toBeGreaterThan(0)
      expect(f.search(/outbound_(consume_exact|reserve_exact|adjust_entry)\(/), rpc).toBeGreaterThan(lock)
    }
  })
})

it('xoá dòng hàng xuất chỉ đi qua deleteDeliveries — không trả tồn rồi xoá bằng hai lệnh rời', () => {
  expect(src).not.toMatch(/deleteByIdsChunked\(|from\('OutboundItem'\)\.delete\(\)|from\('OutboundScanEntry'\)\.delete\(\)/)
  expect(src).not.toMatch(/releaseScansForDOs\([^)]*\)[^\n]*\n[^\n]*(from\('OutboundDelivery'\)\.delete|deleteByIdsChunked\('OutboundDelivery')/)
})
