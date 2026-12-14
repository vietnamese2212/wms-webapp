// Tái hiện MES-05: Đua openLog <-> closeRun ở Sổ đóng gói gây lệch pallet_count/qty_total và lọt pallet vào trang đã đóng
import { login, api, check, finish, restAll, restWrite } from '../lib.mjs'

const WH = 'GEM6_M5_WH', MAT = 'GEM6M5'
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const ddmmyy = today.slice(8, 10) + today.slice(5, 7) + today.slice(2, 4)
const iso = (h, m = 0) => new Date(`${today}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+07:00`).toISOString()
const tem = (round, i) => `${ddmmyy}_${MAT}_55_M9_${String(round * 100 + i).padStart(3, '0')}_B`
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

async function cleanup() {
  await restWrite('packing_logs', 'DELETE', `warehouse_id=eq.${WH}`).catch(() => {})
  await restWrite('packing_runs', 'DELETE', `warehouse_id=eq.${WH}`).catch(() => {})
}

try {
  await login()
  await cleanup()

  let hit = null
  for (const [idx, delayMs] of [0, 15, 35, 60].entries()) {
    const rOpen = await api('/wms/packing-runs', 'POST', {
      warehouse_id: WH, material_code: MAT, machine_code: 'M9', run_date: today, start_at: iso(7, 0), shift: 'Ca 1', cycle: '55',
    })
    const run = rOpen.j?.data
    if (rOpen.s !== 200 || !run?.id) throw new Error(`Mở trang thất bại: ${rOpen.s} ${JSON.stringify(rOpen.j)}`)

    const opens = Array.from({ length: 12 }, (_, i) =>
      api('/wms/packing-logs/open', 'POST', { qr_code: tem(idx + 1, i + 1), run_id: run.id, complete: true, qty_cartons: 100 })
    )
    const closer = (async () => {
      if (delayMs > 0) await sleep(delayMs)
      return api(`/wms/packing-runs/${run.id}/close`, 'POST', { end_at: iso(8, 0) })
    })()

    const results = await Promise.all([...opens, closer])
    const closeRes = results[results.length - 1]
    const openOk = results.slice(0, -1).filter(r => r.s === 200).length

    const [runRow] = await restAll('packing_runs', `select=id,status,pallet_count,qty_total&id=eq.${run.id}`)
    const logs = await restAll('packing_logs', `select=id,qty_cartons,status&run_id=eq.${run.id}&status=neq.CANCELLED`)
    const actualCount = logs.length
    const actualQty = logs.reduce((s, l) => s + Number(l.qty_cartons ?? 0), 0)

    console.log(`ROUND_${idx + 1} (delay=${delayMs}ms): close=${closeRes.s}, openOk=${openOk}, run.pallet_count=${runRow?.pallet_count}, actualCount=${actualCount}, run.qty_total=${runRow?.qty_total}, actualQty=${actualQty}`)
    if (runRow?.status === 'CLOSED' && (actualCount !== Number(runRow.pallet_count) || actualQty !== Number(runRow.qty_total))) {
      hit = { round: idx + 1, delayMs, runRow, actualCount, actualQty }
      break
    }
  }

  check('TÁI HIỆN MES-05: trang CLOSED có pallet_count/qty_total lệch thực tế trong packing_logs', !!hit,
    hit ? `round=${hit.round} (delay=${hit.delayMs}ms) run=(count:${hit.runRow.pallet_count}, qty:${hit.runRow.qty_total}) vs DB logs=(count:${hit.actualCount}, qty:${hit.actualQty})`
        : 'không trúng cửa sổ đua sau 4 vòng')
} finally {
  await cleanup()
  const [l1, l2] = await Promise.all([
    restAll('packing_logs', `select=id&warehouse_id=eq.${WH}`).catch(() => []),
    restAll('packing_runs', `select=id&warehouse_id=eq.${WH}`).catch(() => []),
  ])
  check('Dọn sạch GEM6_M5', l1.length === 0 && l2.length === 0, `logs=${l1.length} runs=${l2.length}`)
}
finish()
