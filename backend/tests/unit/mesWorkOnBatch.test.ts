// LÀM MỌI VIỆC TRÊN MẺ + QUAY LẠI MỘT BƯỚC (2/12/2026 — user chốt). Luật nằm ở hàm DB (gói QA 65 [18a–18f] chạy thật trên DB);
// test này khoá những chỗ dễ tuột khi sửa: hai cửa rót cùng một hàm rút · cửa mới có quyền + kiểm thân · tình trạng 'done' có đủ ba nơi ·
// trang mẻ và màn Bồn dùng CHUNG một bộ thao tác.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MES_BATCH_STAGES } from '../../src/utils/mesStage'

const root = join(__dirname, '..', '..', '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')
const mig = read('backend/migrations/20261202a_mes_work_on_batch.sql')
const fn = (name: string) => { const i = mig.indexOf(`FUNCTION public.${name}(`); const j = mig.indexOf('$function$;', i); expect(i).toBeGreaterThan(-1); return mig.slice(i, j) }

describe('MES — làm mọi việc trên mẻ, quay lại một bước', () => {
  it('hai cửa rót (Sổ đóng gói · Xác nhận rót ở mẻ / bồn) rút qua CÙNG hàm mes_tank_take kind DRAW', () => {
    expect(fn('mes_tank_draw')).toContain("'kind', 'DRAW'")
    expect(fn('mes_close_run')).toContain("'kind', 'DRAW'")
    // bồn đang có trang sổ MỞ ⇒ cửa ở mẻ / bồn nhường cho trang sổ (không rút hai cửa một lúc)
    expect(fn('mes_tank_draw')).toContain('MESERR:RUN_OPEN')
  })
  it('"Rót xong" ở cả hai cửa đi qua MỘT hàm mes_tank_finish — phần còn lại ghi xả bỏ', () => {
    expect(fn('mes_tank_draw')).toContain('mes_tank_finish(')
    expect(fn('mes_close_run')).toContain('mes_tank_finish(')
    expect(fn('mes_tank_finish')).toContain("'kind', 'DISCARD'")
  })
  it('huỷ chuyển bồn: bắt lý do · chỉ gỡ bước cuối · chặng đích đã QA thì gỡ QA trước · ghi sổ huỷ rồi mới xoá dòng chuyển', () => {
    const f = fn('mes_tank_transfer_undo')
    for (const code of ['MESERR:REASON', 'MESERR:NOT_LAST', 'MESERR:QA_DONE', 'MESERR:MIX_MATERIAL', 'MESERR:OVER_CAPACITY']) expect(f).toContain(code)
    expect(f.indexOf('INSERT INTO tank_fill_void')).toBeGreaterThan(-1)
    expect(f.indexOf('INSERT INTO tank_fill_void')).toBeLessThan(f.indexOf('DELETE FROM tank_movement'))
  })
  it('xả bỏ KHÔNG có lối gỡ (user chốt) — không có hàm / route huỷ xả', () => {
    expect(mig).not.toMatch(/FUNCTION public\.mes_\w*discard\w*undo/)
    expect(read('backend/src/routes/wms.ts')).not.toContain('discard-undo')
  })
  it('gỡ kết luận QA bồn bắt buộc lý do', () => { expect(fn('mes_tank_qa')).toContain('MESERR:REASON|Gỡ kết luận QA') })
  it("tình trạng 'done' có ở hàm DB, danh sách BE và FE; ba nơi gọi mes_batch_stage đều truyền \"bồn đã trống\"", () => {
    expect(fn('mes_batch_stage')).toContain("THEN 'done'")
    expect(MES_BATCH_STAGES).toContain('done')
    expect(read('frontend/src/components/wms/production/BatchStage.tsx')).toContain("done:      { label: 'Xong'")
    for (const f of ['mes_batch_gate', 'mes_batch_page', 'mes_cycle_report']) expect(fn(f)).toContain("tl.status = 'ACTIVE' AND tl.qty_remaining > 0)")
  })
  it('form Chuyển bồn điền sẵn bồn đã khai trên mẻ (khi chỉ còn một bồn hợp lệ) và lượng cả bồn — không bắt chọn lại', () => {
    const f = read('frontend/src/components/wms/production/TankSheets.tsx')
    expect(f).toContain("if (open && soleTarget && !toTank) setToTank(soleTarget)")
    expect(f).toContain("(op === 'ADJUST' || op === 'TRANSFER') && tank ? vnNumberInput(tank.content)")
  })
  it('sơ đồ bồn mặc định chỉ vẽ THỰC TẾ trong bồn; mẻ sắp vào (kế hoạch) bật bằng nút "Sắp vào"', () => {
    const m = read('frontend/src/components/wms/production/TankMap2D.tsx')
    expect(m).toContain('const [showPlan, setShowPlan] = useState(false)')
    expect(m).toContain("tanks.map(t => ({ ...t, incoming: [], reserved: 0 }))")
    expect(m).toContain('data-testid="map-plan"')
  })
  it('form Chuyển bồn: bồn "đã chọn" tính theo CHẶNG KẾ của lô, không gộp bồn của mọi chặng sau', () => {
    expect(read('backend/src/controllers/wms/productionController.ts')).toContain('next.has(r.node_id)')
  })
  it('sơ đồ bồn: đường ống chỉ vẽ khi bấm / rê vào một bồn, và chỉ của các mẻ đang có dịch trong bồn đó', () => {
    const m = read('frontend/src/components/wms/production/TankMap2D.tsx')
    expect(m).toContain('focusTanks(tanks, links, focusTank2)'); expect(m).toContain('data-future')
    expect(m).toContain('if (pathRef.current === t.id) { onSelect(t); return }')   // bấm lần đầu sáng bồn, lần nữa mới mở chi tiết
    expect(m).toContain('data-past'); expect(m).not.toContain('className="tm-flow" d={p.d} fill="none" stroke="#e0f2fe"')   // đường đi là quá khứ: nét đứt, không dòng chảy
    expect(m).not.toMatch(/\{links\.map\(l => \{/)   // không còn chỗ nào vẽ mọi đường
  })
  it('route mới: quyền thao tác bồn + kiểm thân', () => {
    const r = read('backend/src/routes/wms.ts')
    expect(r).toContain("router.post('/production/tanks/:id/draw',          P('tank_ops'),   validate({ body: production.zTankDraw })")
    expect(r).toContain("router.post('/production/tanks/:id/transfer-undo', P('tank_ops'),   validate({ body: production.zTankTransferUndo })")
  })
  it('trang mẻ và màn Bồn dùng CHUNG bộ thao tác bồn (useTankOps); trang mẻ: bước bồn nằm trên DẢI BƯỚC + nút đầu trang, KHÔNG có khối riêng (user bác 2/12)', () => {
    const page = read('frontend/src/pages/wms/ProductionBatchDetail.tsx'), tanks = read('frontend/src/pages/wms/ProductionTanks.tsx')
    expect(page).toContain('useTankOps(tanksQ.data ?? [])'); expect(tanks).toContain('useTankOps(tanks, { fill: true })')
    expect(page).not.toContain('<BatchLiquid'); expect(page).toContain('<BatchBackSheet ')
    expect(page).toContain("key: `stage-${i}`"); expect(page).toContain("key: 'draw', label: 'Rót'")
    expect(page).toContain('key: `tank-${a.key}-${r.tank.id}`')
    expect(page).toContain("key: 'back'")
    // màn Bồn: khung chi tiết bày sẵn ba nhóm nút (kế tiếp · quay lại · khác), không giấu trong ⋮
    expect(tanks).toContain('data-testid="tank-acts"')
    const ops = read('frontend/src/components/wms/production/TankOps.tsx')
    for (const k of ["key: 'draw'", "key: 'undo-qa'", "key: 'undo-move'", "key: 'discard'"]) expect(ops).toContain(k)
  })
})
