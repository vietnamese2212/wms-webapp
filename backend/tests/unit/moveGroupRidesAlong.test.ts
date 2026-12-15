// ST-C04c (15/12): chuyển pallet ĐẦU NHÓM đã dồn ⇒ cả nhóm đi theo.
// Hai nửa phải khớp: RPC `move_pallets_to_location` (kéo tem con theo trong DB, mọi cửa đi qua — kể cả fill_scan_apply)
// và `groupChildrenOf` (backend chụp danh sách con TRƯỚC khi chuyển để ghi Sổ chuyển vị trí). Lệch bộ lọc = con bị kéo
// mà sổ không có dòng, hoặc sổ ghi con không hề đổi ô.
// Đồng thời gác: mọi cửa đổi ô có ghi sổ cho tem con (`logRideAlong`).
import { describe, it, expect, vi } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'

const h = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))
import { fakeDb } from '../helpers/fakeDb'
import { groupChildrenOf, RIDE_ALONG_STATUSES } from '../../src/services/palletMove'
import { STOCKTAKE_COUNTABLE } from '../../src/controllers/wms/inventoryController'

const MIG = join(__dirname, '../../migrations')
const SRC = join(__dirname, '../../src')
/** Thân bản định nghĩa MỚI NHẤT của một hàm trong thư mục migration. */
function latestDef(fn: string): { file: string; body: string } {
  const files = readdirSync(MIG).filter(f => f.endsWith('.sql')).sort()
  let hit: { file: string; body: string } | null = null
  for (const f of files) {
    const s = readFileSync(join(MIG, f), 'utf8')
    const re = new RegExp(`CREATE OR REPLACE FUNCTION (public\\.)?${fn}\\s*\\(`, 'g')
    let m: RegExpExecArray | null
    while ((m = re.exec(s))) {
      const end = s.indexOf('$function$;', m.index) >= 0 ? s.indexOf('$function$;', m.index) : s.indexOf('$$;', m.index)
      hit = { file: f, body: s.slice(m.index, end) }
    }
  }
  if (!hit) throw new Error(`không thấy ${fn}`)
  return hit
}
const statusesIn = (sql: string, alias: string): string[] => {
  const m = new RegExp(`${alias}\\.status IN \\(([^)]*)\\)`).exec(sql)
  return m ? m[1].split(',').map(x => x.trim().replace(/'/g, '')).sort() : []
}

describe('chuyển pallet đầu nhóm — cả nhóm đi theo', () => {
  it('RPC chuyển ô bản mới nhất kéo tem con cùng ô, cùng bộ lọc trạng thái với backend', () => {
    const { body } = latestDef('move_pallets_to_location')
    expect(body).toMatch(/c\.parent_pallet_code = h\.pallet_code/)
    expect(body).toMatch(/c\.location_id = h\.location_id/)
    expect(body).toMatch(/h\.parent_pallet_code IS NULL/)
    expect(body).toMatch(/c\.cartons_remaining > 0/)
    expect(statusesIn(body, 'c')).toEqual([...RIDE_ALONG_STATUSES].sort())
    // cập nhật đủ tập (người chọn + con đi theo), sức chứa vẫn đếm theo số người chọn
    expect(body).toMatch(/WHERE id = ANY\(v_ids\)/)
    expect(body).not.toMatch(/WHERE id = ANY\(p_ids\);/)
    expect(body).toMatch(/v_need := COALESCE\(array_length\(p_ids, 1\), 0\)/)
  })

  it('groupChildrenOf: chỉ con còn tồn, đứng cùng ô với đầu nhóm; bỏ con đã chuyển riêng, con đã xuất, con được chọn cùng lúc', async () => {
    const row = (id: string, code: string, loc: string | null, parent: string | null, status = 'IN_STOCK', rem = 10) =>
      ({ id, pallet_code: code, location_id: loc, parent_pallet_code: parent, status, cartons_remaining: rem, material_id: 'M' })
    h.db = fakeDb({
      InventoryEntry: [
        row('H', 'P-H', 'L1', null),
        row('K1', 'P-K1', 'L1', 'P-H'),                         // đi theo
        row('K2', 'P-K2', 'L9', 'P-H'),                         // đã bị chuyển riêng ⇒ không kéo
        row('K3', 'P-K3', 'L1', 'P-H', 'EXPORTED', 0),          // đã xuất ⇒ không kéo
        row('K4', 'P-K4', 'L1', 'P-H', 'QUARANTINE'),           // QA giữ vẫn nằm trên pallet ⇒ đi theo
        row('K5', 'P-K5', 'L1', 'P-H'),                         // được chọn cùng lúc ⇒ không tính là "đi theo"
        row('H2', 'P-H', 'LX', null),                           // cùng mã ở KHO KHÁC (ô khác) — không phải đầu nhóm đang chuyển
        row('K6', 'P-K6', 'LX', 'P-H'),                         // con của H2 ⇒ không kéo
        row('C', 'P-C', 'L1', 'P-Z'),                           // tem con được chọn: không làm đầu nhóm
        row('K7', 'P-K7', 'L1', 'P-C'),
      ],
    })
    const kids = await groupChildrenOf(['H', 'K5', 'C'])
    expect(kids.map(k => k.id).sort()).toEqual(['K1', 'K4'])
    expect(kids.every(k => k.head_id === 'H')).toBe(true)
  })

  it('mọi cửa đổi ô ghi sổ cho tem con đi theo', () => {
    const doors: [string, RegExp][] = [
      ['controllers/wms/inventoryController.ts', /logRideAlong\(mv\.children, location_id/],          // chuyển hàng loạt / quét
      ['controllers/wms/inventoryController.ts', /logRideAlong\(mv\.children, new_location_id/],      // đổi ô khi kiểm kê
      ['controllers/wms/slottingController.ts', /logRideAlong\(mv\.children/],
      ['controllers/wms/palletOpsController.ts', /logRideAlong\(mv\.children/],
      ['controllers/wms/outboundController.ts', /groupChildrenOf\(\[invId\]\)[\s\S]*logRideAlong\(kids/],
      ['controllers/wms/fillController.ts', /groupChildrenOf\(\[entry\.id[\s\S]*fill_scan_apply[\s\S]*logRideAlong\(kids/],
      ['services/directedTasks.ts', /groupChildrenOf\(looseMoves[\s\S]*logRideAlong\(kids, dest/],
    ]
    for (const [f, re] of doors) expect(readFileSync(join(SRC, f), 'utf8'), f).toMatch(re)
    // cửa gọi thẳng RPC chuyển ô phải là một trong các cửa trên
    const direct = ['controllers/wms/outboundController.ts', 'services/directedTasks.ts', 'services/palletMove.ts']
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true })
      .flatMap(e => e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.ts') ? [join(d, e.name)] : [])
    const callers = walk(SRC).filter(f => /rpc\('move_pallets_to_location'/.test(readFileSync(f, 'utf8')))
      .map(f => f.slice(SRC.length + 1).replace(/\\/g, '/')).sort()
    expect(callers).toEqual(direct.sort())
  })
})

describe('kiểm kê tính cả pallet QA giữ (user chốt 15/12)', () => {
  it('tra tem / lưu và danh sách đợt kiểm cùng một tập trạng thái, có QUARANTINE', () => {
    expect([...STOCKTAKE_COUNTABLE].sort()).toEqual(['IN_STOCK', 'LOOSE_PICKING', 'PARTIAL', 'QUARANTINE'])
    const { body } = latestDef('stocktake_entries_page')
    expect(statusesIn(body, 'e')).toEqual([...STOCKTAKE_COUNTABLE].sort())
  })
})
