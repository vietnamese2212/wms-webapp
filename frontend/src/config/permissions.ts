// ─── Module + Action registry ─────────────────────────────────────────────────
// Thêm module mới: thêm key vào MODULES
// Thêm action mới trong module: thêm key vào actions của module đó
//
// `page` = TÊN TRANG/MENU mà module thuộc về (dùng gom nhóm trong trình phân quyền).
// `tab`  = TÊN TAB trong trang đó (chỉ khi nhiều module dùng chung 1 page). Trình phân
//          quyền gom các module cùng `page` lại, mỗi `tab` là 1 dòng con → "Trang → Tab".
// QUY TẮC ĐỘ MỊN: mỗi capability = 1 action riêng (create/edit/delete...), KHÔNG gộp `manage`.

export const MODULES = {
  inventory: {
    page: 'Tồn kho',
    actions: {
      view:            'Xem danh sách',
      adjust:          'Điều chỉnh tồn',
      move_location:   'Chuyển vị trí',
      recode:          'Chuyển mã',
      qa_update:       'Cập nhật QA Status',
      update_ncc:      'Sửa NCC hàng loạt',
      update_prod_date:'Cập nhật ngày SX',
      export:          'Xuất Excel',
      import:          'Upload tồn kho (Excel)',
    },
  },
  inbound: {
    page: 'Nhập kho',
    actions: {
      view:               'Xem danh sách',
      create:             'Tạo phiếu',
      edit:               'Sửa nhóm phiếu NCC',
      scan:               'Quét QR',
      edit_pallet:        'Sửa pallet (của mình)',
      force_edit_pallet:  'Sửa pallet (bất kỳ)',
      delete_pallet:      'Xóa pallet (của mình)',
      force_delete_pallet:'Xóa pallet (bất kỳ)',
      cancel:             'Hủy phiếu',
      complete:           'Hoàn thành phiếu',
      uncomplete:         'Gỡ hoàn thành phiếu',
      putaway_override:   'Duyệt cất khác quy tắc (kho bật bắt buộc)',
      upload:             'Nhập upload: nạp file, chia pallet, tạo & in tem',
      upload_receive:     'Nhập upload: nhập kho không quét tay',
      export:             'Xuất Excel (Hàng trả về)',
      recall_manage:      'Tạo / đóng mã đợt thu hồi (Hàng trả về)',
    },
  },
  outbound: {
    page: 'Xuất kho',
    actions: {
      view:       'Xem danh sách',
      prepare:    'Chuẩn bị hàng (soạn hàng)',
      create:     'Tạo đơn',
      quick_export: 'Tạo & Xuất luôn (hàng không tem — trừ tồn ngay khi lưu)',
      import:     'Upload Excel (nhập kế hoạch xuất)',
      edit:       'Sửa đơn / xe / đổi ngày giao / tạm dừng-tiếp tục',
      assign:     'Giao đơn',
      unassign:   'Gỡ giao đơn',
      start:      'Bắt đầu',
      unstart:    'Gỡ bắt đầu',
      scan:       'Quét QR + Lưu thủ công hàng no-QR',
      complete:   'Hoàn thành chuyến + xác nhận nhặt lẻ',
      uncomplete: 'Bỏ hoàn thành',
      cancel:     'Huỷ đơn',
      reconcile:  'Đối chiếu SAP — xử lý hàng chờ "Cần xử lý" [Dữ liệu bên ngoài]',
      weigh_waive: 'Duyệt bỏ qua CÂN (rule 2) — xe không cân được (hỏng cân…), duyệt trên chuyến',
      gate_waive:  'Duyệt bỏ qua ĐĂNG KÝ CỔNG (rule 1) — xe không đăng ký (giao lẻ/xe máy/NV nhận…), duyệt trên chuyến; duyệt cổng ⇒ biển số tùy chọn',
      set_date:    'Khai Quy định date (≥ % hạn dùng · ≥ số ngày còn lại · NSX chỉ định) cho dòng đơn — VÀ vào trang "Quy định date" (menu Kho WMS) để soi mọi dòng của mọi chuyến rồi khai hàng loạt; dòng chưa khai không lên Việc cần làm',
      rotation_override: 'Duyệt LẤY KHÁC THỨ TỰ luân chuyển — chỉ cần khi kho bật "bắt buộc" trong Cài đặt WMS → Kho; phải chọn lý do, có ghi vết',
      push_transfer: 'Đẩy lại cho kho nhận — chuyến ĐÃ hoàn thành mà ship-to mới được trỏ kho: kho xuất bấm đẩy để kho nhận có kế hoạch nhập (đã đẩy rồi thì không đẩy lại)',
    },
  },
  scanlog: {
    page: 'Lịch sử quét',
    actions: {
      view:   'Xem lịch sử quét',
      export: 'Xuất Excel lịch sử quét',
    },
  },
  traceability: {
    page: 'Truy xuất lô',
    actions: {
      view:   'Truy xuất lô 2 chiều — lô/mã hàng/ngày SX đã giao tới NPP nào, và NPP/chuyến/biển số đã nhận lô nào (bảng hồ sơ truy xuất theo thùng thuộc quyền Điều tra)',
      export: 'Xuất Excel kết quả truy xuất (hồ sơ thu hồi)',
      investigate: 'Điều tra theo THÙNG — nhập giờ in phun + mã hàng, đối chiếu sổ đóng gói, tạo HỒ SƠ truy vết đứng tên mình (kèm ảnh) và xem bảng hồ sơ',
    },
  },
  loosepicking: {
    page: 'Nhặt lẻ',
    actions: {
      view:     'Xem danh sách',
      scan:     'Quét QR',
      complete: 'Hoàn thành',
      recalc:   'Tính lại nhặt lẻ theo setting (chuyến chưa bắt đầu)',
    },
  },
  stocktake: {
    page: 'Kiểm kho',
    actions: {
      view:     'Xem danh sách',
      scan:     'Quét QR',
      complete: 'Bỏ cờ chênh lệch',
      export:   'Xuất Excel (Kiểm kê + Lịch sử kiểm)',
    },
  },
  locations: {
    page: 'Vị trí kho',
    actions: {
      view:   'Xem danh sách',
      create: 'Thêm vị trí',
      edit:   'Sửa vị trí',
      delete: 'Xóa vị trí',
      import: 'Upload Excel vị trí (tạo hàng loạt)',
      export: 'Xuất Excel danh sách vị trí',
      print_label: 'In tem QR vị trí (dán lên kệ)',
    },
  },
  employees: {
    page: 'Sơ đồ tổ chức (xem)',
    actions: {
      view: 'Xem sơ đồ tổ chức / danh sách nhân sự',
    },
  },
  user_admin: {
    page: 'Quản lý người dùng',
    tab:  'Người dùng & Phân quyền',
    actions: {
      view:         'Mở trang / xem danh sách',
      create:       'Thêm tài khoản [Nhân viên]',
      edit:         'Sửa thông tin + gán kho truy cập [Nhân viên]',
      set_password: 'Đặt mật khẩu [Nhân viên]',
      unlock:       'Mở khoá đăng nhập bị khoá do gõ sai mật khẩu nhiều lần [Nhân viên]',
      delete:       'Xóa / khôi phục [Nhân viên]',
      manage_roles: 'Sửa & phân quyền [Phòng ban · Chức danh]',
      audit_log:    'Xem tab Nhật ký quản trị (ai đổi quyền / kho / mật khẩu / API key / cờ hệ thống)',
    },
  },
  work_skill: {
    page: 'Quản lý người dùng',
    tab:  'Vị trí & Skill',
    actions: {
      view:   'Xem danh sách',
      create: 'Thêm vị trí',
      edit:   'Sửa vị trí',
      delete: 'Xóa vị trí',
      assign: 'Gán skill cho nhân viên',
    },
  },
  wms_settings: {
    page: 'Cài đặt WMS',
    actions: {
      view:             'Mở trang cài đặt',
      manage_warehouse: 'Quản lý Kho',
      manage_type:      'Quản lý Loại kho',
      manage_unit:      'Quản lý Đơn vị tính (tab Đơn vị tính — Base/Entry Unit)',
      manage_zone:      'Quản lý Khu vực kho (kho được gán)',
      manage_shift:     'Quản lý Ca nhập',
      manage_qa:        'Quản lý Tình trạng QA',
      manage_machine:   'Quản lý Máy theo kho (tab Máy — Sổ đóng gói + In tem validate máy ở đây)',
      manage_system:    'Cờ hệ thống (tab Hệ thống — định dạng tem in…)',
    },
  },
  tms_plan: {
    page: 'TMS Bookings',
    tab:  'Đặt lịch & Chuyển kho',
    actions: {
      view:            'Xem kế hoạch',
      create:          'Thêm đơn',
      edit:            'Sửa đơn',
      delete:          'Xóa đơn',
      add_vehicle:     'Thêm / Xóa xe phụ',
      release:         'Trả lại khung giờ',
      change_date:     'Đổi ngày đơn hàng',
      book:            'Đặt khung giờ (ĐVVT / Lái xe)',
      revoke:          'Thu hồi booking (bỏ qua giờ)',
      upload_outbound: 'Upload kế hoạch xuất',
      upload_inbound:  'Upload + thêm/sửa/xóa dòng kế hoạch nhập',
      confirm_receipt: 'Nhận hàng chuyển kho: xác nhận / hủy nhận / quét / hoàn thành [Chuyển kho]',
      confirm_delivery: 'Xác nhận xe "Đã giao" hàng cho khách (Lái xe / ĐVVT / điều vận ghi hộ) — bước cuối chuỗi tình trạng xe',
      export:          'Xuất Excel Báo cáo nhập (menu Báo cáo TMS)',
    },
  },
  inbound_plan: {
    page: 'TMS Bookings',
    tab:  'Kế hoạch nhập',
    actions: {
      // create/delete/cancel ĐÃ BỎ (mồ côi — không UI nào dùng; các thao tác đó đi theo
      // tms_plan.upload_inbound / tms_plan.edit). Chỉ giữ view + edit (TMS Report sửa PO).
      view:   'Xem kế hoạch nhập',
      edit:   'Sửa dòng kế hoạch (PO — TMS Report)',
    },
  },
  tms_vehicle_types: {
    page: 'Cài đặt TMS',
    tab:  'Loại xe',
    actions: {
      view:   'Xem danh sách (dòng xe cha + dòng xe con mã SAP)',
      create: 'Thêm loại xe / dòng xe con',
      edit:   'Sửa loại xe · gán cha cho dòng xe con · sức chứa',
      delete: 'Xóa loại xe / dòng xe con',
    },
  },
  freight: {
    page: 'Cước vận chuyển',
    actions: {
      view:   'Xem bảng cước · phụ phí · phân tuyến ĐVVT',
      manage: 'Thêm / sửa / kết thúc hiệu lực · upload bảng cước · khai phụ phí · phân tuyến và tỷ trọng ĐVVT',
      export: 'Xuất Excel bảng cước / cước tháng theo ĐVVT',
    },
  },
  dispatch: {
    page: 'Điều vận',
    actions: {
      view:    'Xem pool OD chưa xếp xe + kế hoạch ghép chuyến nháp / đã xác nhận',
      plan:    'Lập kế hoạch (chạy máy ghép) · sửa nháp: đổi dòng xe / ĐVVT · chuyển OD giữa xe · bỏ nháp',
      confirm: 'Xác nhận kế hoạch → ghi vào Kế hoạch xuất (sinh chuyến + lệnh VC như upload tay)',
      export:  'Xuất Excel kế hoạch ghép chuyến (định dạng file KH điều vận)',
      // 15/10: nghĩa đổi từ "sửa cấu hình khách từ bàn" sang NGOẠI LỆ một xe — cấu hình gốc của khách chỉ sửa ở trang Khách hàng
      customer_vehicles: 'Ngoại lệ "Dòng xe được vào" cho từng xe trên bàn ghép xe (icon xe tải — chỉ xe đó; cấu hình gốc của khách sửa ở trang Khách hàng)',
    },
  },
  tms_slots: {
    page: 'Cài đặt TMS',
    tab:  'Khung giờ',
    actions: {
      view:   'Xem danh sách',
      create: 'Thêm khung giờ',
      edit:   'Sửa khung giờ',
      delete: 'Xóa khung giờ',
    },
  },
  suppliers: {
    page: 'Nhà cung cấp',
    actions: {
      view:   'Xem danh sách',
      create: 'Thêm nhà cung cấp',
      edit:   'Sửa nhà cung cấp, mã phụ, tạm dừng',
      delete: 'Xóa nhà cung cấp',
      import: 'Nhập Excel nhà cung cấp',
      export: 'Xuất Excel nhà cung cấp',
    },
  },
  tms_companies: {
    page: 'Đơn vị vận tải',
    actions: {
      view:   'Xem danh sách',
      create: 'Thêm đơn vị vận tải',
      edit:   'Sửa đơn vị vận tải, mã phụ, tạm dừng',
      delete: 'Xóa đơn vị vận tải (kèm xe và tài khoản lái xe)',
      import: 'Nhập Excel đơn vị vận tải',
      export: 'Xuất Excel đơn vị vận tải',
    },
  },
  tms_vehicles: {
    page: 'Cài đặt TMS',
    tab:  'Xe',
    actions: {
      view:   'Xem danh sách xe',
      create: 'Thêm xe',
      edit:   'Sửa xe',
      delete: 'Xóa xe',
    },
  },
  gate_registration: {
    page: 'Đăng ký cổng',
    actions: {
      view:   'Xem danh sách',
      create: 'Tạo đăng ký',
      edit:   'Sửa thông tin',
      delete: 'Xóa đăng ký',
      call:   'Gọi xe + hoàn tác gọi (NV Kho)',
      entry:  'Xác nhận xe vào + hoàn tác (Bảo vệ)',
      exit:   'Xác nhận xe ra + hoàn tác (Bảo vệ)',
    },
  },
  weigh_station: {
    page: 'Phiếu cân (trạm cân)',
    actions: {
      view:  'Xem phiếu cân',
      match: 'Gắn / gỡ phiếu cân với chuyến xe',
    },
  },
  automation: {
    page: 'Automation (kết quả máy dùng camera)',
    actions: {
      view:   'Xem kết quả máy quấn và camera xe nâng',
      export: 'Xuất Excel kết quả máy quấn và camera xe nâng',
      apply:  'Ghi lượt camera xe nâng vào tồn (nhập kho, chuyển vị trí)',
    },
  },
  dashboard: {
    page: 'Dashboard (Tổng quan)',
    actions: {
      view: 'Xem trang Tổng quan hệ thống (tồn kho, sức chứa khu vực, hoạt động hôm nay, tab Năng suất / Dịch vụ / KPI)',
      kpi_target: 'Đặt MỤC TIÊU (ngưỡng xanh / vàng / đỏ) cho các KPI ở tab KPI — mục tiêu dùng chung hoặc riêng từng kho',
      kpi_note: 'Sửa DIỄN GIẢI của KPI (câu ý nghĩa trong nút ⓘ trên từng ô ở tab KPI)',
    },
  },
  warehouse_cost: {
    page: 'Chi phí kho (kê khai + chỉ số chi phí/tấn)',
    actions: {
      view: 'Xem chi phí kho + các ô chi phí/tấn trong tab Năng suất của Dashboard',
      edit: 'Thêm / sửa / xoá dòng chi phí (gồm chép tháng trước, upload Excel)',
      lock: 'Chốt kỳ (khoá không cho sửa nữa) và mở lại kỳ đã chốt',
      manage_item: 'Quản lý DANH MỤC khoản mục chi phí (thêm "Thuê pallet", "Thuê xe nâng"…)',
    },
  },
  control_tower: {
    page: 'Giám sát vận hành (Control Tower)',
    actions: {
      view: 'Xem bảng giám sát + chế độ TV',
    },
  },
  alerts: {
    page: 'Thông báo & Cảnh báo vận hành',
    actions: {
      // Trang Thông báo 3 tab: "Cá nhân" (feed việc đích danh CỦA MÌNH) mở cho mọi user đăng
      // nhập — chủ đích 06/08, không gate; "Thông báo chung" = quyền view dưới đây;
      // "Cài đặt ngưỡng" đi theo wms_settings.manage_system (cross-module, có ghi chú ở đó).
      view: 'Tab "Thông báo chung" (cảnh báo vận hành) + nhận thông báo đẩy cảnh báo mới theo kho được gán',
      ack:  'Đánh dấu "đã biết" / bỏ đánh dấu cảnh báo (lẻ + hàng loạt)',
    },
  },
  slotting: {
    page: 'Tối ưu vị trí (Slotting)',
    actions: {
      view:      'Xem phân tích ABC + kế hoạch sắp xếp',
      plan:      'Tạo kế hoạch sắp xếp (xem trước + tạo)',
      delete:    'Xóa kế hoạch sắp xếp',
      complete:  'Hoàn thành kế hoạch',
      cancel:    'Hủy kế hoạch',
      reopen:    'Mở lại kế hoạch đã đóng',
      configure: 'Tab Cài đặt (hạng nhặt + luồng cửa khu)',
    },
  },
  warehouse_map: {
    page: 'Sơ đồ kho',
    actions: {
      view: 'Xem bản vẽ kho: tồn theo ô, tìm pallet/mã, đường đi từ cửa',
      edit: 'Dựng khung lưới, đặt vị trí lên bản vẽ, cửa/bãi/điểm đầu dãy, đánh Kệ/Sàn',
    },
  },
  directed_work: {
    page: 'Việc cần làm',
    actions: {
      view:    'Xem 3 bảng việc: Cần hạ (xe nâng hạ) · Cần đưa ra (xe nâng chuyển) · Sắp quét (thủ kho)',
      confirm: 'Bấm "✓ Xong" xác nhận đã hạ / đã đưa ra',
      replan:  'Sắp lại kế hoạch lấy hàng của chuyến (trang chuyến · nút "↻ Sắp lại" cạnh ô Date đỏ "dưới yêu cầu" ở Việc cần làm) — kèm xem khối Giám sát',
    },
  },
  fill: {
    page: 'Fill hàng (nhặt lẻ)',
    actions: {
      view:        'Xem đề xuất + lệnh fill + kết quả',
      plan:        'Ra lệnh fill (tab Đề xuất — chỉ định date, tạo lệnh)',
      cancel:      'Hủy dòng / hủy cả lệnh fill',
      change_dest: 'Đổi vị trí đến của dòng lệnh',
      assign:      'Gán lệnh fill cho người khác',
      execute:     'Quét thực hiện (hạ hàng xuống vị trí nhặt lẻ)',
    },
  },
  forklift: {
    page: 'Xe nâng',
    actions: {
      view:           'Xem board check list + lịch sử + báo cáo vận hành',
      check:          'Ghi / sửa check list ngày (kèm số đồng hồ giờ)',
      delete_check:   'Xóa bản ghi check list ngày (ghi nhầm xe/ngày)',
      manage_vehicle: 'Quản lý danh mục Xe nâng (tab Cài đặt)',
      manage_item:    'Quản lý Hạng mục check list (tab Cài đặt)',
    },
  },
  packing: {
    page: 'Sổ đóng gói',
    actions: {
      view:     'Xem board đóng gói + sổ điện tử',
      record:   'Quét tem mở / đóng pallet (ghi sổ tại xưởng)',
      open_run: 'Mở / đóng TRANG SỔ (lệnh đóng gói: Kho + Ca + Mã + Máy + nút Giờ kết thúc)',
      edit:     'Sửa giờ SX / số thùng / ghi chú sau khi đóng · sửa lượng rút bồn của trang đã đóng',
      cancel:   'Hủy dòng sổ ghi nhầm',
      export:   'Xuất Excel sổ đóng gói',
    },
  },
  production: {
    page: 'Sản xuất (Mẻ chế biến · Bồn)',
    actions: {
      view:        'Xem mẻ chế biến, bồn và truy xuất sản xuất',
      open_batch:  'Mở / sửa / đóng / mở lại / huỷ MẺ chế biến (kho có định mức)',
      consume:     'Rút nguyên liệu vào mẻ (quét tem hoặc chọn lô)',
      reverse:     'Huỷ dòng rút nguyên liệu ghi nhầm (hoàn tồn)',
      qa_release:  'QA đạt / không đạt / chờ — bấm ở BỒN (áp cho mọi mẻ đang trong bồn) · đóng phiếu theo dõi (sau QA bồn)',
      manage_tank: 'Khai danh mục BỒN (mã, loại bồn, sức chứa, đơn vị, ngừng dùng)',
      tank_ops:    'Nạp mẻ vào bồn · chuyển bồn theo quy trình · điều chỉnh mức · xả bỏ',
      off_route:   'Chuyển bồn NGOÀI quy trình khi có sự cố (bỏ chặng / sai loại bồn — bắt buộc lý do)',
      unfill:      'HUỶ NẠP BỒN ghi nhầm khi dịch còn nguyên (chưa chuyển / rút / QA bồn — bắt buộc lý do); mẻ quay về bước trước',
      manage_dich: 'Khai MÃ DỊCH của mã bán thành phẩm · quy đổi "1 KG = ? L" · ô "mở mẻ bắt buộc có mẻ dịch" (không cần quyền Mã hàng)',
      export:      'Xuất Excel sản xuất (danh sách mẻ + báo cáo NVL: ca, chu kỳ, dữ liệu thô, chênh lệch tồn)',
      configure:   'Cài đặt MES (rút bồn còn lô chờ QA · hạn lưu bồn theo mã · mẫu phiếu theo dõi · quy trình bồn theo mã BTP) · trang Bồn → Quy trình bồn, loại bồn',
      manage_recipe: 'Khai ĐỊNH MỨC nguyên liệu của mã bán thành phẩm (trang Định mức) · khai CẶP TỶ LỆ nguyên liệu (Cài đặt MES)',
      view_recipe:   'Xem CÔNG THỨC (số lượng trong định mức — trang Định mức) + BÁO CÁO NVL (tổng quan · chu kỳ · dữ liệu thô). Không có: chỉ thấy tên công thức + danh sách mã khi mở / lập mẻ',
      view_closed:   'Xem PHIẾU MẺ ĐÃ ĐÓNG (mã + số lượng nguyên liệu). Không có: phiếu đóng là ẩn nguyên liệu, quá số giờ khai ở Cài đặt MES thì không mở được phiếu',
      shift_report: 'Mở / chốt BÁO CÁO SỬ DỤNG NVL theo ca (nhập tồn cuối thực tế)',
      edit_requirement: 'Sửa ĐỊNH MỨC trên phiếu của mẻ (thêm / bỏ / sửa / đổi nguyên liệu, đổi công thức — bắt buộc lý do; giữ định mức gốc) — vd trưởng ca',
      approve_lead: 'TRƯỞNG CA duyệt / bỏ duyệt phiếu của mẻ (bước 1)',
      approve_qa:   'QA duyệt / bỏ duyệt phiếu của mẻ (bước 2 — duyệt xong phiếu khoá, mới cấp nguyên liệu). Kho KHÔNG định mức: QA LẬP mẻ theo phiếu chế biến, sửa / huỷ mẻ và danh sách NVL của mẻ',
      print_label:  'In TEM PALLET của mẻ (QR 1/n … n/n) để dán lên pallet nguyên liệu đã cấp',
      pour:         'ĐỔ BỒN: khai chu kỳ · số mẻ · bồn rồi quét tem pallet của mẻ',
      approve_expired: 'QA DUYỆT / TỪ CHỐI cấp NGUYÊN LIỆU HẾT HẠN vào mẻ (từng tem / lô, từng mẻ, kèm căn cứ)',
      process_log: 'Ghi PHIẾU THEO DÕI của mẻ (và sửa riêng cấu trúc phiếu cho lần đó tại bàn) — QA đóng phiếu dùng quyền "QA giữ / thả / loại"',
    },
  },
  materials: {
    page: 'Mã hàng',
    actions: {
      view:   'Xem danh sách',
      create: 'Thêm mã hàng + Nhà sản xuất',
      edit:   'Sửa mã hàng + Nhà sản xuất',
      import: 'Upload mã hàng (Excel)',
      export: 'Xuất Excel danh mục mã hàng',
      delete: 'Ẩn mã hàng / xóa Nhà sản xuất',
    },
  },
  customers: {
    page: 'Khách hàng',
    actions: {
      view:           'Xem danh sách Khách hàng / Nơi nhận',
      edit:           'Thêm / sửa / ngừng khách + thao tác hàng loạt (phân kênh, %Date riêng, trỏ kho)',
      import:         'Nạp khách hàng từ dữ liệu SAP',
      manage_channel: 'Tab Kênh — sửa tên, mã kênh SAP, %Date + dòng xe mặc định của kênh (GT / MT / KA / BHX…)',
      create_channel: 'Tab Kênh — THÊM kênh mới (kể cả kênh không có trên SAP, vd Bách hoá xanh)',
      locate:         'Định vị điểm giao của khách: chấm trên bản đồ hoặc lấy GPS điện thoại tại chỗ',
      geocode:        'Máy định vị tự động từ địa chỉ cho các khách còn trống toạ độ (dịch vụ bản đồ)',
    },
  },
  pallet_print: {
    page: 'In tem pallet',
    actions: {
      view:    'Xem trang',
      generate:'Tab Sinh tem mới (in)',
      reprint: 'Tab In lại từ tồn kho + nút In lại trong Lịch sử',
      history: 'Tab Lịch sử in (xem)',
      audit:   'Tab Truy cứu (lịch sử in theo pallet)',
    },
  },
  pallet_ops: {
    page: 'Dồn / Tách pallet',
    actions: {
      view:    'Xem trang',
      merge:   'Dồn (gom nhóm)',
      ungroup: 'Tách nhóm (gỡ dồn)',
      split:   'Tách số lượng',
    },
  },
  leave: {
    page: 'Chấm công',
    tab:  'Nghỉ phép',
    actions: {
      view:    'Xem danh sách',
      request: 'Gửi đơn nghỉ',
      approve: 'Duyệt / Từ chối',
      delete:  'Xóa đơn',
      export:  'Xuất Excel đơn nghỉ (có lý do)',
    },
  },
  attendance: {
    page: 'Chấm công',
    tab:  'Bảng công',
    actions: {
      view:     'Xem bảng công [Bảng công]',
      self_log: 'Tự chấm công (của mình) [Của tôi]',
      edit:     'Sửa công người khác [Bảng công]',
      report:   'Xem báo cáo [Bảng công]',
    },
  },
  staff_kpi: {
    page: 'KPI nhân viên',
    actions: {
      view:         'Xem bảng điểm, sổ sự việc của kho',
      log:          'Ghi lỗi / khen',
      approve:      'Duyệt / huỷ sự việc',
      score_bonus:  'Chấm thưởng năng lực',
      team_result:  'Nhập kết quả KPI nhóm',
      close_month:  'Chốt tháng',
      reopen_month: 'Mở lại tháng đã chốt',
      configure:    'Cấu hình luật, tiêu chí, nhóm; bật module cho kho',
      export:       'Xuất Excel bảng điểm',
    },
  },
  hr_rules: {
    page: 'Quy định & ôn đầu ca',
    actions: {
      manage: 'Viết / sửa quy định và câu ôn',
      report: 'Xem ai đã xác nhận, báo cáo ôn',
    },
  },
  external_do_sap: {
    page: 'Dữ liệu bên ngoài',
    tab:  'DO SAP',
    actions: {
      view:   'Xem danh sách',
      create: 'Thêm dòng (tay)',
      edit:   'Sửa dòng',
      delete: 'Xóa dòng (lẻ + hàng loạt)',
      export: 'Xuất Excel DO SAP',
    },
  },
  external_khvc: {
    page: 'Dữ liệu bên ngoài',
    tab:  'Kế hoạch xuất',
    actions: {
      view:   'Xem danh sách',
      create: 'Thêm dòng (tay)',
      edit:   'Sửa dòng',
      delete: 'Xóa dòng (lẻ + hàng loạt)',
      // `export` cũ là action MỒ CÔI copy-paste từ external_do_sap (không nút FE, không route BE
      // — gói QA 08-perm-coverage bắt 29/07): admin tick vào cũng không có tác dụng gì. Tab KHVC
      // chưa có nút Xuất Excel; khi làm thì thêm lại đủ 4 nơi theo skill add-permission.
    },
  },
  work_assignment: {
    page: 'Phân công lịch làm việc',
    actions: {
      view:               'Xem phân công',
      create:             'Tạo phiếu + Tự xếp',
      edit:               'Sửa tay (đổi người)',
      publish:            'Phát hành',
      delete:             'Xóa phiếu',
      manage_layout:      'Quản lý Layout vị trí',
      manage_shift_rules: 'Quản lý Quy tắc ca',
    },
  },
} as const

export type ModuleKey = keyof typeof MODULES
export type ModulePermissions = Partial<Record<ModuleKey, string[]>>

// PERMISSION_PAGES (gom module theo Trang → Tab cho trình phân quyền) ĐÃ CHUYỂN sang
// `config/navigation.ts` để xếp THEO THỨ TỰ SIDEBAR (tránh import vòng: navigation → permissions).

// All permissions — dùng cho NATIONAL_MANAGER fallback
export const ALL_PERMISSIONS: ModulePermissions = Object.fromEntries(
  Object.entries(MODULES).map(([key, mod]) => [key, Object.keys(mod.actions)])
) as ModulePermissions

export function can(
  perms: ModulePermissions | null | undefined,
  module: ModuleKey,
  action: string,
): boolean {
  if (!perms) return false
  return perms[module]?.includes(action) ?? false
}

export function canAccess(
  perms: ModulePermissions | null | undefined,
  module: ModuleKey,
): boolean {
  if (!perms) return false
  return can(perms, module, 'view')
}

export function canAccessAny(
  perms: ModulePermissions | null | undefined,
  ...modules: ModuleKey[]
): boolean {
  return modules.some(m => canAccess(perms, m))
}

// Superadmin đọc CỜ is_superadmin trên user (nguồn = cột Employee.is_superadmin, BE nhét vào
// /auth/login + /auth/me) — KHÔNG so tên 'Admin' (đổi tên hiển thị là mất quyền âm thầm).
export function isAdmin(user?: { is_superadmin?: boolean } | null): boolean {
  return user?.is_superadmin === true
}
