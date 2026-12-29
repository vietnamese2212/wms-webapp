// Nén ảnh xám 8 bit thành JPEG (baseline, một thành phần) — Node không có sẵn bộ nén ảnh, và gói chép sang máy khác không nên kéo thêm thư viện gốc.
const ZZ = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63]
const Q50 = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99]
const DC_N = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], DC_V = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
const AC_N = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d]
const AC_V = [...Buffer.from('0102030004110512213141061351610722711432 8191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa'.replace(' ', ''), 'hex')]
function table(counts, values) {
  const code = new Uint16Array(256), len = new Uint8Array(256)
  let c = 0, k = 0
  counts.forEach((n, i) => { for (let j = 0; j < n; j++) { code[values[k]] = c++; len[values[k++]] = i + 1 } c <<= 1 })
  return { code, len }
}
const DC = table(DC_N, DC_V), AC = table(AC_N, AC_V)
const COS = Float32Array.from({ length: 64 }, (_, i) => { const u = i >> 3, x = i & 7; return (u ? 0.5 : Math.SQRT1_2 / 2) * Math.cos(((2 * x + 1) * u * Math.PI) / 16) })
const bitsOf = n => 32 - Math.clz32(n)

/** @param {Uint8Array} px ảnh xám w×h · quality 1–100 · lut: bảng 256 mức áp trước khi nén (kéo sáng). */
export function jpegGray(px, w, h, quality = 75, lut = null) {
  const s = quality < 50 ? 5000 / quality : 200 - 2 * quality, q = Q50.map(v => Math.min(255, Math.max(1, Math.floor((v * s + 50) / 100))))
  let out = Buffer.alloc((w * h >> 2) + 4096), n = 0
  const put = (...b) => { for (const v of b) out[n++] = v }
  const seg = (m, data) => put(0xff, m, (data.length + 2) >> 8, (data.length + 2) & 255, ...data)
  put(0xff, 0xd8)
  seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0])
  seg(0xdb, [0, ...ZZ.map(i => q[i])])
  seg(0xc0, [8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0])
  seg(0xc4, [0, ...DC_N, ...DC_V]); seg(0xc4, [0x10, ...AC_N, ...AC_V])
  seg(0xda, [1, 1, 0, 0, 63, 0])
  let acc = 0, have = 0, dc = 0
  const bits = (v, len) => {
    for (let i = len - 1; i >= 0; i--) { acc = (acc << 1) | ((v >> i) & 1); if (++have === 8) { out[n++] = acc; if (acc === 255) out[n++] = 0; acc = have = 0 } }
  }
  const blk = new Float32Array(64), tmp = new Float32Array(64), z = new Int32Array(64)
  for (let by = 0; by < h; by += 8) {
    if (out.length - n < w * 40 + 1024) out = Buffer.concat([out, Buffer.alloc(out.length)])
    for (let bx = 0; bx < w; bx += 8) {
      for (let y = 0; y < 8; y++) { const r = Math.min(h - 1, by + y) * w; for (let x = 0; x < 8; x++) { const v = px[r + Math.min(w - 1, bx + x)]; blk[y * 8 + x] = (lut ? lut[v] : v) - 128 } }
      for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) { let a = 0; for (let x = 0; x < 8; x++) a += blk[y * 8 + x] * COS[u * 8 + x]; tmp[y * 8 + u] = a }
      for (let u = 0; u < 8; u++) for (let v = 0; v < 8; v++) { let a = 0; for (let y = 0; y < 8; y++) a += tmp[y * 8 + u] * COS[v * 8 + y]; blk[v * 8 + u] = a }
      for (let i = 0; i < 64; i++) z[i] = Math.round(blk[ZZ[i]] / q[ZZ[i]])
      const d = z[0] - dc, dl = bitsOf(Math.abs(d)); dc = z[0]
      bits(DC.code[dl], DC.len[dl]); if (dl) bits(d < 0 ? d + (1 << dl) - 1 : d, dl)
      let last = 63; while (last && !z[last]) last--
      for (let i = 1, run = 0; i <= last; i++) {
        if (!z[i]) { run++; continue }
        while (run > 15) { bits(AC.code[0xf0], AC.len[0xf0]); run -= 16 }
        const l = bitsOf(Math.abs(z[i])), sym = (run << 4) | l
        bits(AC.code[sym], AC.len[sym]); bits(z[i] < 0 ? z[i] + (1 << l) - 1 : z[i], l); run = 0
      }
      if (last < 63) bits(AC.code[0], AC.len[0])
    }
  }
  if (have) bits(0x7f, 8 - have)
  put(0xff, 0xd9)
  return out.subarray(0, n)
}

/** Đọc lại ảnh do `jpegGray` nén (chỉ đúng loại đó: xám, một thành phần, bảng mã ở trên) — để phát lại mẫu. */
export function readJpegGray(b) {
  const q = new Int32Array(64)
  let i = 2, w = 0, h = 0
  for (;;) {
    const m = b[i + 1], len = b[i + 2] << 8 | b[i + 3], d = i + 4
    if (b[i] !== 0xff) throw new Error('ảnh mẫu hỏng')
    if (m === 0xdb) for (let k = 0; k < 64; k++) q[ZZ[k]] = b[d + 1 + k]
    if (m === 0xc0) { h = b[d + 1] << 8 | b[d + 2]; w = b[d + 3] << 8 | b[d + 4] }
    i += 2 + len
    if (m === 0xda) break
  }
  const look = t => { const m = new Int16Array(65536).fill(-1); for (let s = 0; s < 256; s++) if (t.len[s]) m.fill(s, t.code[s] << (16 - t.len[s]), (t.code[s] + 1) << (16 - t.len[s])); return m }
  const dcL = look(DC), acL = look(AC), out = new Uint8Array(w * h), z = new Float32Array(64), tmp = new Float32Array(64)
  let acc = 0, have = 0, dc = 0
  const fill = n => { while (have < n) { const v = i < b.length ? b[i++] : 0; if (v === 255) { if (b[i] === 0) i++; else i-- } acc = (acc << 8 | v) & 0xffffff; have += 8 } }
  const sym = (map, t) => { fill(16); const s = map[(acc >> (have - 16)) & 0xffff]; if (s < 0) throw new Error('ảnh mẫu hỏng'); have -= t.len[s]; return s }
  const take = n => { if (!n) return 0; fill(n); const v = (acc >> (have - n)) & ((1 << n) - 1); have -= n; return v < 1 << (n - 1) ? v - (1 << n) + 1 : v }
  for (let by = 0; by < h; by += 8) for (let bx = 0; bx < w; bx += 8) {
    z.fill(0)
    dc += take(sym(dcL, DC)); z[0] = dc * q[0]
    for (let k = 1; k < 64; k++) { const s = sym(acL, AC); if (!s) break; k += s >> 4; const v = take(s & 15); if (k < 64) z[ZZ[k]] = v * q[ZZ[k]] }
    for (let v = 0; v < 8; v++) for (let x = 0; x < 8; x++) { let a = 0; for (let u = 0; u < 8; u++) a += z[v * 8 + u] * COS[u * 8 + x]; tmp[v * 8 + x] = a }
    for (let y = 0; y < 8 && by + y < h; y++) for (let x = 0; x < 8 && bx + x < w; x++) { let a = 128.5; for (let v = 0; v < 8; v++) a += tmp[v * 8 + x] * COS[v * 8 + y]; out[(by + y) * w + bx + x] = a < 0 ? 0 : a > 255 ? 255 : a }
  }
  return { px: out, w, h }
}

/** Ảnh xám 8 bit → BMP (hàng trên trước) để trình duyệt đọc thẳng. */
export function toBmp(gray, w, h, lut = null) {
  const stride = Math.ceil(w / 4) * 4, off = 54 + 1024, b = Buffer.alloc(off + stride * h)
  b.write('BM', 0); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(off, 10)
  b.writeUInt32LE(40, 14); b.writeInt32LE(w, 18); b.writeInt32LE(-h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(8, 28)
  b.writeUInt32LE(stride * h, 34); b.writeUInt32LE(256, 46)
  for (let i = 0; i < 256; i++) { const v = lut ? lut[i] : i; b.writeUInt32LE(v | (v << 8) | (v << 16), 54 + i * 4) }
  if (stride === w) b.set(gray, off)
  else for (let y = 0; y < h; y++) b.set(gray.subarray(y * w, y * w + w), off + y * stride)
  return b
}
