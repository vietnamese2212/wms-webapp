// Nhóm 1 (d474c9fd, 72b2aa34): Đặt lịch xe (kế hoạch nhập) + Mã hàng
// Kiểm:
// [1] Sót cửa PATCH /wms/inbound-plan/:id (updatePlanLine): không gọi planLineMaterialError ⇒ đổi sang mã KHÁC loại kho hoặc
//     đổi từ mã KG (số lẻ 12.5) sang mã có thùng mà không kiểm lại số nguyên.
// [2] Hỏng chỗ khác: GET /masterdata/materials?category=C1+C2 (loại kho ghép) trả [] ⇒ ô chọn mã OrderDetailDialog rỗng.
// [3] Kiểm bản sửa Mã hàng: xoá trắng ô bằng null lưu được thật ở DB; goods_only=1 bỏ BTP + phi hàng hoá; materials_page/summary
//     không báo "thiếu thông tin" cho mã phi hàng hoá / BTP.
import { login, api, check, finish, restAll, restWrite, FIX, resolveFixtures } from '../lib.mjs'

await login()
await resolveFixtures()

const TAG = `GEM-R1-${Math.floor(Math.random() * 1e6)}`
const TEST_DATE = '2099-12-20'
const createdPlanIds = []
const createdTmsIds = []
const createdMatIds = []

try {
  // Tìm 2 loại kho khác nhau đang có mã hàng active trong DB
  const allCatsMats = await restAll('Material', 'select=id,material_code,category,base_unit,entry_unit,units_per_carton&is_active=eq.true&category=not.is.null&limit=500')
  const byCat = new Map()
  for (const m of allCatsMats) {
    if (!m.category) continue
    if (!byCat.has(m.category)) byCat.set(m.category, [])
    byCat.get(m.category).push(m)
  }
  const cats = [...byCat.keys()].filter(c => byCat.get(c).length > 0)
  const catA = cats[0]
  const catB = cats[1]
  check('[0] Tìm được 2 loại kho có mã hàng', Boolean(catA && catB), `cats=${cats.slice(0, 5).join(',')}`)

  const matA_kg = allCatsMats.find(m => m.category === catA && !m.entry_unit) ?? byCat.get(catA)[0]
  const matB = byCat.get(catB)[0]
  const matEntry = allCatsMats.find(m => m.category === catA && m.entry_unit && Number(m.units_per_carton) > 0)
    ?? allCatsMats.find(m => m.entry_unit && Number(m.units_per_carton) > 0)

  // [1a] Tạo 1 dòng kế hoạch nhập thuộc catA với mã catA (hợp lệ)
  const cr = await api('/wms/inbound-plan', 'POST', {
    date: TEST_DATE,
    warehouse_id: FIX.WH_QR.id,
    warehouse_type: catA,
    material_id: matA_kg.id,
    planned_boxes: matA_kg.entry_unit ? 10 : 12.5,
    po_number: TAG,
    qty_semantics: 'base',
  })
  const lineId = cr.j?.data?.id
  const tmsOrderId = cr.j?.data?.tms_order_id
  if (lineId) createdPlanIds.push(lineId)
  if (tmsOrderId) createdTmsIds.push(tmsOrderId)
  check('[1a] Tạo dòng kế hoạch nhập hợp lệ', cr.s === 201 && Boolean(lineId), `s=${cr.s} err=${JSON.stringify(cr.j?.error ?? '')}`)

  // [1b] Xác nhận cửa bulk-for-order ĐÃ chặn mã khác loại kho (catB vào lệnh catA)
  const bulkBad = await api('/wms/inbound-plan/bulk-for-order', 'POST', {
    tms_order_id: tmsOrderId,
    qty_semantics: 'base',
    lines: [{ material_id: matB.id, planned_boxes: 10 }],
  })
  check('[1b] POST /inbound-plan/bulk-for-order chặn mã khác loại kho (422)', bulkBad.s === 422, `s=${bulkBad.s} ${bulkBad.j?.error?.message ?? ''}`)

  // [1c] SÓT CỬA: PATCH /wms/inbound-plan/:id đổi material_id sang mã catB (KHÁC loại kho catA của dòng)
  const patchWrongCat = await api(`/wms/inbound-plan/${lineId}`, 'PATCH', {
    material_id: matB.id,
    qty_semantics: 'base',
  })
  const [dbLine1] = await restAll('inbound_plan_lines', `select=id,warehouse_type,material_id,planned_boxes&id=eq.${lineId}`)
  console.log(`  [MEASURE R1-01a] PATCH đổi sang mã loại ${catB} trên dòng ${catA}: HTTP=${patchWrongCat.s} DB.warehouse_type=${dbLine1?.warehouse_type} DB.material_id=${dbLine1?.material_id} (matB=${matB.id})`)
  check('[1c] R1-01a: PATCH /inbound-plan/:id chặn mã khác loại kho', patchWrongCat.s === 422 && dbLine1?.material_id !== matB.id,
    `s=${patchWrongCat.s} db=${JSON.stringify(dbLine1)}`)

  // [1d] SÓT CỬA: PATCH đổi sang mã có thùng (entry_unit) mà KHÔNG gửi planned_boxes ⇒ giữ nguyên số lẻ 12.5
  if (!matA_kg.entry_unit && matEntry) {
    const patchFrac = await api(`/wms/inbound-plan/${lineId}`, 'PATCH', {
      material_id: matEntry.id,
      qty_semantics: 'base',
    })
    const [dbLine2] = await restAll('inbound_plan_lines', `select=id,material_id,planned_boxes&id=eq.${lineId}`)
    console.log(`  [MEASURE R1-01b] PATCH đổi sang mã có thùng (${matEntry.material_code}, entry=${matEntry.entry_unit}) không gửi planned_boxes: HTTP=${patchFrac.s} DB.planned_boxes=${dbLine2?.planned_boxes}`)
    check('[1d] R1-01b: PATCH /inbound-plan/:id chặn giữ số lẻ 12.5 khi đổi sang mã có thùng',
      patchFrac.s === 422 && dbLine2?.material_id !== matEntry.id,
      `s=${patchFrac.s} db=${JSON.stringify(dbLine2)}`)
  }

  // [2] HỎNG CHỖ KHÁC: GET /masterdata/materials?category=catA+catB (loại kho ghép như OrderDetailDialog gọi)
  const combined = `${catA}+${catB}`
  const matCombined = await api(`/masterdata/materials?category=${encodeURIComponent(combined)}&limit=50`)
  const matSingleA = await api(`/masterdata/materials?category=${encodeURIComponent(catA)}&limit=5`)
  const matSingleB = await api(`/masterdata/materials?category=${encodeURIComponent(catB)}&limit=5`)
  const nComb = Array.isArray(matCombined.j?.data) ? matCombined.j.data.length : -1
  const nA = Array.isArray(matSingleA.j?.data) ? matSingleA.j.data.length : -1
  const nB = Array.isArray(matSingleB.j?.data) ? matSingleB.j.data.length : -1
  console.log(`  [MEASURE R1-02] GET /masterdata/materials?category=${combined}: count=${nComb} (riêng ${catA}=${nA}, ${catB}=${nB})`)
  check('[2] R1-02: GET /masterdata/materials?category=C1+C2 trả mã của cả hai loại',
    matCombined.s === 200 && nComb > 0 && nA > 0 && nB > 0,
    `combined=${nComb} singleA=${nA} singleB=${nB}`)

  // [3] Kiểm các bản sửa Mã hàng (d474c9fd + 72b2aa34): xoá trắng ô, goods_only=1, is_incomplete miễn phi hàng hoá / BTP
  const m1Code = `${TAG}-NORM`
  const m2Code = `${TAG}-NONSTOCK`
  const m3Code = `${TAG}-BTP`
  const cNorm = await api('/masterdata/materials', 'POST', {
    material_code: m1Code, material_description: `${TAG} Hang thuong`, custom_short_name: 'Rut gon',
    category: catA, base_unit: 'HOP', cartons_per_pallet: 40, shelf_life_days: 180,
    old_code: 'OLD1', batch_prefix: 'BP', notes: 'Ghi chu ban dau',
  })
  const cNonStock = await api('/masterdata/materials', 'POST', {
    material_code: m2Code, material_description: `${TAG} Phi hang hoa`, is_non_stock: true,
  })
  const cBtp = await api('/masterdata/materials', 'POST', {
    material_code: m3Code, material_description: `${TAG} Ban thanh pham`, is_semi_finished: true, base_unit: 'L',
  })
  for (const r of [cNorm, cNonStock, cBtp]) if (r.j?.data?.id) createdMatIds.push(r.j.data.id)
  check('[3a] Tạo 3 mã GEM (thường · phi hàng hoá · BTP)', cNorm.s === 200 && cNonStock.s === 200 && cBtp.s === 200,
    `norm=${cNorm.s} ns=${cNonStock.s} btp=${cBtp.s}`)

  // Xoá trắng ô bằng null rồi đọc lại DB
  const pClear = await api(`/masterdata/materials/${cNorm.j.data.id}`, 'PUT', {
    custom_short_name: null, old_code: null, batch_prefix: null, notes: null,
  })
  const [dbNorm] = await restAll('Material', `select=custom_short_name,old_code,batch_prefix,notes&id=eq.${cNorm.j.data.id}`)
  check('[3b] Xoá trắng ô mã hàng bằng null lưu thật vào DB',
    pClear.s === 200 && dbNorm?.custom_short_name === null && dbNorm?.old_code === null && dbNorm?.batch_prefix === null && dbNorm?.notes === null,
    `s=${pClear.s} db=${JSON.stringify(dbNorm)}`)

  // goods_only=1 bỏ BTP và phi hàng hoá (72b2aa34)
  const gOnly = await api(`/masterdata/materials?search=${encodeURIComponent(TAG)}&goods_only=1&limit=50`)
  const gCodes = (gOnly.j?.data ?? []).map(m => m.material_code)
  check('[3c] goods_only=1 giữ mã thường, bỏ phi hàng hoá và BTP',
    gOnly.s === 200 && gCodes.includes(m1Code) && !gCodes.includes(m2Code) && !gCodes.includes(m3Code),
    `codes=${JSON.stringify(gCodes)}`)

  // materials_page dq=incomplete không báo oan phi hàng hoá và BTP (20261216mc)
  const incPage = await api(`/masterdata/materials?page=1&limit=50&search=${encodeURIComponent(TAG)}&dq=incomplete`)
  const incCodes = (incPage.j?.data?.items ?? []).map(m => m.material_code)
  check('[3d] materials_page dq=incomplete miễn phi hàng hoá và BTP',
    incPage.s === 200 && !incCodes.includes(m2Code) && !incCodes.includes(m3Code),
    `incCodes=${JSON.stringify(incCodes)}`)
} finally {
  for (const id of createdPlanIds) await restWrite('inbound_plan_lines', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of createdTmsIds) await restWrite('TmsOrder', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of createdMatIds) await restWrite('Material', 'DELETE', `id=eq.${id}`).catch(() => {})
  const remPlans = await restAll('inbound_plan_lines', `select=id&po_number=eq.${TAG}`)
  const remMats = await restAll('Material', `select=id&material_code=like.${TAG}*`)
  check('[CLEANUP] 0 dòng GEM còn sót', remPlans.length === 0 && remMats.length === 0, `plans=${remPlans.length} mats=${remMats.length}`)
}
finish('R1-PLAN-MATERIALS')
