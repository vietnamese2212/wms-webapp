// GÓI 97 — NHÀ CUNG CẤP · ĐƠN VỊ VẬN TẢI (30/12, user: tách thành hai module riêng). Một bảng, hai quyền: người chỉ giữ một danh mục không được
// thêm / sửa / xóa / xem SĐT / chuyển dòng ở danh mục kia. Tự tạo 3 chức danh và vài công ty tag QASC, tự dọn. Đọc danh mục ~110 dòng × 4 lượt.
import { login, api, check, finish, restWrite, restAll, BASE } from './lib.mjs'
import { randomUUID } from 'crypto'

console.log('── GÓI 97 · NHÀ CUNG CẤP, ĐƠN VỊ VẬN TẢI ──')
await login()
const P = '/tms/transport-companies', ALL = ['view', 'create', 'edit', 'delete'], now = () => new Date().toISOString()
const cleanup = async () => { await restWrite('TransportCompany', 'DELETE', 'code=like.QASC*'); await restWrite('JobTitle', 'DELETE', 'name=like.QASC*') }
await cleanup()
try {
  const [wh] = await restAll('Warehouse', 'select=id&is_active=eq.true&order=code&limit=1'), [ref] = await restAll('JobTitle', 'select=department_id&department_id=not.is.null&limit=1')
  const who = async (n, perms) => {
    const id = randomUUID(); await restWrite('JobTitle', 'POST', null, { id, name: `QASC ${n}`, department_id: ref.department_id, module_permissions: perms, is_active: true, updated_at: now() })
    const r = await api('/auth/role-sim', 'POST', { job_title_id: id, warehouse_scope: 'ASSIGNED', warehouse_ids: [wh.id], categories: [], ncc_id: null }), token = r.j?.data?.token
    if (!token) throw new Error(`không đóng vai được ${n}: ${r.s} ${JSON.stringify(r.j?.error ?? '')}`)
    return async (path, method = 'GET', body) => { const x = await fetch(`${BASE}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) }); const j = await x.json().catch(() => null); return { s: x.status, d: j?.data, m: j?.error?.message ?? '' } }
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
  const ghost = `${P}/${randomUUID()}`
  check('Dòng không có thật → 404 ở cả sửa lẫn xóa', (await ncc(ghost, 'PUT', { name: 'x' })).s === 404 && (await ncc(ghost, 'DELETE')).s === 404)
  const [x1, x2, x3, x4] = [await dv(N, 'DELETE'), await ncc(D, 'DELETE'), await ncc(N, 'DELETE'), await dv(D, 'DELETE')]
  check('Xóa: chỉ người có quyền đúng danh mục', x1.s === 403 && x2.s === 403 && x3.s === 200 && x4.s === 200, [x1, x2, x3, x4].map(r => r.s).join(' '))

  const lost = (await restAll('JobTitle', 'select=name,module_permissions&name=not.like.QASC*')).filter(t => (t.module_permissions?.tms_companies ?? []).length && !t.module_permissions.suppliers)
  check('Không chức danh nào có quyền danh mục chung cũ mà thiếu quyền Nhà cung cấp', !lost.length, lost.map(t => t.name).join(', '))
} finally { await cleanup() }
check('Dọn sạch dữ liệu thử', !(await restAll('TransportCompany', 'select=id&code=like.QASC*')).length && !(await restAll('JobTitle', 'select=id&name=like.QASC*')).length)
finish('97-supplier-carrier')
