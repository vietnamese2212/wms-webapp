// Camera giữ mở quét nhiều tem: sau mỗi lần nhận, ống kính thường VẪN chĩa vào tem vừa quét ⇒ đọc lại chính nó. Không được coi là lỗi
// (bản đầu 01/01/2027 dừng lại với "Pallet 1/4 đã quét rồi", người đổ bồn phải bấm Quét tiếp giữa mỗi tem).
//   same = đúng tem vừa nhận ⇒ im lặng quét tiếp · again = tem đã nhận trước đó ⇒ nhắc một dòng, vẫn quét tiếp · new = giao cho trang xử lý
export const scanRepeat = (text: string, accepted: readonly string[]): 'same' | 'again' | 'new' =>
  accepted[accepted.length - 1] === text ? 'same' : accepted.includes(text) ? 'again' : 'new'
