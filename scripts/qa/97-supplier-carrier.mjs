// GÓI 97 — NHÀ CUNG CẤP · ĐƠN VỊ VẬN TẢI (30/12, user: tách thành hai module riêng). Một bảng, hai quyền: người chỉ giữ một danh mục không được
// thêm / sửa / xóa / xem SĐT / chuyển dòng ở danh mục kia. Tự tạo 3 chức danh và vài công ty tag QASC, tự dọn. Đọc danh mục ~110 dòng × 4 lượt.
import { login, api, check, finish, restWrite, restAll, BASE } from './lib.mjs'
import { randomUUID } from 'crypto'
import { createRequire } from 'node:module'
const XLSX = createRequire(new URL('../../frontend/package.json', import.meta.url))('xlsx')

console.log('── GÓI 97 · NHÀ CUNG CẤP, ĐƠN VỊ VẬN TẢI ──')
await login()
const P = '/tms/transport-companies', ALL = ['view', 'create', 'edit', 'delete', 'import', 'export'], now = () => new Date().toISOString()
const cleanup = async () => { await restWrite('TransportCompany', 'DELETE', 'code=like.QASC*'); await restWrite('JobTitle', 'DELETE', 'name=like.QASC*') }
await cleanup()
try {
  const [wh] = await restAll('Warehouse', 'select=id&is_active=eq.true&order=code&limit=1'), [ref] = await restAll('JobTitle', 'select=department_id&department_id=not.is.null&limit=1')
  const who = async (n, perms) => {
    const id = randomUUID(); await restWrite('JobTitle', 'POST', null, { id, name: `QASC ${n}`, department_id: ref.department_id, module_permissions: perms, is_active: true, updated_at: now() })
    const r = await api('/auth/role-sim', 'POST', { job_title_id: id, warehouse_scope: 'ASSIGNED', warehouse_ids: [wh.id], categories: [], ncc_id: null }), token = r.j?.data?.token
    if (!token) throw new Error(`không đóng vai được ${n}: ${r.s} ${JSON.stringify(r.j?.error ?? '')}`)
    return async (path, method = 'GET', body) => { const file = body instanceof FormData, x = await fetch(`${BASE}/api${path}`, { method, headers: { ...(file ? {} : { 'Content-Type': 'application/json' }), Authorization: `Bearer ${token}` }, ...(body ? { body: file ? body : JSON.stringify(body) } : {}) }); const j = await x.json().catch(() => null); return { s: x.status, d: j?.data, m: j?.error?.message ?? '' } }
  }
  const [ncc, dv, both, viewer] = [await who('chỉ NCC', { suppliers: ALL }), await who('chỉ ĐVVT', { tms_companies: ALL }), await who('cả hai', { suppliers: ALL, tms_companies: ALL }), await who('chỉ xem', { suppliers: ['view'], tms_companies: ['view'] })]
  const mk = (code, type) => ({ code: `QASC${code}`, name: `QASC ${code}`, type, contact_name: 'Lan', contact_phone: '0912345678' })

  const [n1, n2, d1, d2, v1] = await Promise.all([ncc(P, 'POST', mk('N1', 'NCC')), ncc(P, 'POST', mk('N2', 'ĐVVT')), dv(P, 'POST', mk('D1', 'ĐVVT')), dv(P, 'POST', mk('D2', 'NCC')), viewer(P, 'POST', mk('V1', 'NCC'))])
  check('Thêm: đúng danh mục của mình thì được, danh mục kia và người chỉ xem thì 403', n1.s === 201 && d1.s === 201 && [n2, d2, v1].every(r => r.s === 403), [n1, n2, d1, d2, v1].map(r => r.s).join(' '))
  check('Bỏ trống loại = ĐVVT (như trước): người chỉ có NCC bị chặn', (await ncc(P, 'POST', { code: 'QASCX', name: 'x' })).s === 403)
  check('Loại lạ → 400', (await both(P, 'POST', mk('Z', 'KHAC'))).s === 400 && (await both(`${P}/${n1.d.id}`, 'PUT', { type: 'KHAC' })).s === 400)
  check('Mã trùng giữa hai danh mục vẫn bị chặn', (await dv(P, 'POST', mk('N1', 'ĐVVT'))).s === 409)

  const N = `${P}/${n1.d.id}`, D = `${P}/${d1.d.id}`
  const [e1, e2, e3, e4] = [await ncc(N, 'PUT', { name: 'QASC sửa', contact_name: '', contact_phone: '' }), await dv(N, 'PUT', { name: 'QASC sai cửa' }), await ncc(D, 'PUT', { is_active: false }), await viewer(N, 'PUT', { name: 'x' })]
  check('Sửa: chỉ người có quyền đúng danh mục', e1.s === 200 && [e2, e3, e4].every(r => r.s === 403), [e1, e2, e3, e4].map(r => r.s).join(' '))
  const [row] = await restAll('TransportCompany', `select=name,contact_name,contact_phone&id=eq.${n1.d.id}`)
  check('Xóa trắng người liên hệ và SĐT thì DB để trống thật', row.name === 'QASC sửa' && row.contact_name === null && row.contact_phone === null, JSON.stringify(row))
  const [m1, m2, m3] = [await ncc(N, 'PUT', { type: 'ĐVVT' }), await dv(N, 'PUT', { type: 'ĐVVT' }), await both(N, 'PUT', { type: 'ĐVVT' })]
  check('Chuyển dòng sang danh mục kia: cần quyền sửa ở cả hai', m1.s === 403 && m2.s === 403 && m3.s === 200 && m3.d.type === 'ĐVVT', `${m1.s} ${m2.s} ${m3.s}`)
  await both(N, 'PUT', { type: 'NCC', contact_phone: '0912345678' })

  const see = async w => { const r = (await w(P)).d ?? [], f = id => r.find(x => x.id === id)?.contact_phone ?? null; return [f(n1.d.id), f(d1.d.id)].map(x => (x ? 1 : 0)).join('') }
  const [s1, s2, s3] = [await see(ncc), await see(dv), await see(both)]
  check('SĐT liên hệ: chỉ hiện ở danh mục mình có quyền', s1 === '10' && s2 === '01' && s3 === '11', `${s1} ${s2} ${s3}`)
  // Nhập Excel (31/12): quyền theo danh mục, kiểm trước không ghi, một lỗi là cả file không ghi, ô trống giữ số cũ
  const xl = (w, type, rows, pre) => { const wb = XLSX.utils.book_new(), fd = new FormData(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Mã *', 'Tên *', 'Mã phụ', 'Người liên hệ', 'SĐT', 'Trạng thái'], ...rows]), 'S')
    fd.append('file', new Blob([XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })]), 'ncc.xlsx'); return w(`${P}/upload?type=${encodeURIComponent(type)}${pre ? '&preflight=1' : ''}`, 'POST', fd) }
  const count = async c => (await restAll('TransportCompany', `select=id&code=eq.${c}`)).length
  const FILE = [['QASCN1', 'QASC tên mới', '', '', '', ''], ['QASCN9', 'QASC thêm', 'QASCN9B', 'Mai', '0987654321', 'Tạm dừng'], ['QASCD1', 'QASC D1']]
  const [u1, u2, u3, u4] = [await xl(dv, 'NCC', FILE), await xl(viewer, 'NCC', FILE), await xl(ncc, 'KHAC', FILE), await xl(ncc, 'NCC', FILE, true)]
  check('Nhập Excel: sai danh mục, chỉ xem → 403; loại lạ → 400', u1.s === 403 && u2.s === 403 && u3.s === 400, `${u1.s} ${u2.s} ${u3.s}`)
  check('Kiểm trước: 1 thêm, 1 sửa, mã đang là ĐVVT bỏ qua, chưa ghi gì', u4.d?.to_insert === 1 && u4.d.to_update === 1 && u4.d.errors.length === 0 && u4.d.skipped === 1 && u4.d.warnings.some(x => x.includes('QASCD1')) && (await count('QASCN9')) === 0, JSON.stringify(u4.d ?? u4).slice(0, 300))
  const bad = await xl(ncc, 'NCC', [...FILE, ['QASCN8', '']])
  check('Một dòng lỗi thì cả file không ghi', bad.d?.errors?.length === 1 && bad.d.inserted === 0 && (await count('QASCN9')) === 0, JSON.stringify(bad.d ?? bad).slice(0, 200))
  const done = await xl(ncc, 'NCC', FILE), got = await restAll('TransportCompany', 'select=code,name,contact_phone,is_active,alias_codes,type&code=in.(QASCN1,QASCN9,QASCD1)&order=code')
  check('Nhập thật: thêm và sửa đúng, ô trống giữ SĐT cũ, dòng ĐVVT nguyên', done.d?.inserted === 1 && done.d.updated === 1 && got[0].type === 'ĐVVT' && got[1].name === 'QASC tên mới' && got[1].contact_phone === '0912345678' && got[2].is_active === false && got[2].alias_codes[0] === 'QASCN9B', JSON.stringify(got))
  const again = await xl(ncc, 'NCC', FILE, true)
  check('Nhập lại đúng file đó: không còn gì để ghi', again.d?.will_write === 0 && again.d.errors.length === 0, JSON.stringify(again.d ?? again).slice(0, 200))

  const ghost = `${P}/${randomUUID()}`
  check('Dòng không có thật → 404 ở cả sửa lẫn xóa', (await ncc(ghost, 'PUT', { name: 'x' })).s === 404 && (await ncc(ghost, 'DELETE')).s === 404)
  const [x1, x2, x3, x4] = [await dv(N, 'DELETE'), await ncc(D, 'DELETE'), await ncc(N, 'DELETE'), await dv(D, 'DELETE')]
  check('Xóa: chỉ người có quyền đúng danh mục', x1.s === 403 && x2.s === 403 && x3.s === 200 && x4.s === 200, [x1, x2, x3, x4].map(r => r.s).join(' '))

  const lost = (await restAll('JobTitle', 'select=name,module_permissions&name=not.like.QASC*')).filter(t => (t.module_permissions?.tms_companies ?? []).length && !t.module_permissions.suppliers)
  check('Không chức danh nào có quyền danh mục chung cũ mà thiếu quyền Nhà cung cấp', !lost.length, lost.map(t => t.name).join(', '))
} finally { await cleanup() }
check('Dọn sạch dữ liệu thử', !(await restAll('TransportCompany', 'select=id&code=like.QASC*')).length && !(await restAll('JobTitle', 'select=id&name=like.QASC*')).length)
finish('97-supplier-carrier')
