# HỆ THỐNG TỰ ĐỘNG HÓA XỬ LÝ CHỨNG TỪ CHẤT THẢI QUA WHATSAPP
> **Sao Sáng Bắc Ninh — Tự động trích xuất phiếu cân, biên bản & gửi báo cáo nước thải**

---

## 1. TỔNG QUAN HỆ THỐNG & CẤU TRÚC MODULE

Hệ thống chạy trực tiếp trên Windows (bare metal), sử dụng **Node.js (ES Module)**, **Puppeteer-core** (kết nối trực tiếp Google Chrome có sẵn), **better-sqlite3** (lưu trạng thái chống trùng), **exceljs** (ghi nhận & báo cáo Excel), và **Google Gemini Vision API** (trích xuất OCR đa phương thức).

```
whatsapp1/
├── src/
│   ├── config.js         # Cấu hình trung tâm (.env, đường dẫn, xe bồn, ca trực)
│   ├── browser.js        # Khởi chạy Chrome với cờ chống đóng băng & xử lý Cold Start 15s
│   ├── scraper.js        # Cuộn trang nạp tin cũ & trích xuất tin nhắn/ảnh (Base64)
│   ├── processor.js      # Trích xuất dữ liệu ảnh/text qua Gemini Vision API
│   ├── classifier.js     # Phân loại nghiệp vụ (4 xe bồn Sao Sáng, tiền tố R cho rác)
│   ├── database.js       # SQLite (state.db) lưu msg_id chống xử lý trùng lặp
│   ├── excel.js          # Khởi tạo/ghi file Excel chuẩn, xử lý merged cells & date
│   └── reporter.js       # Tính toán số liệu ca & dán gửi báo cáo vào WhatsApp
├── data/
│   ├── state.db          # Cơ sở dữ liệu SQLite chống trùng lặp
│   ├── chat_thai.xlsx    # File Excel lưu trữ toàn bộ dữ liệu chứng từ
│   └── chrome-profile/   # Lưu session đăng nhập WhatsApp Web vĩnh viễn
├── index.js              # Pipeline chính: Quét tin nhắn -> Gemini -> Ghi Excel
├── report.js             # Script độc lập: Đọc Excel -> Tính ca -> Gửi báo cáo WhatsApp
├── setup.js              # Hỗ trợ đăng nhập quét mã QR WhatsApp Web lần đầu
├── test.js               # Bộ kiểm thử tự động toàn diện (44/44 tests PASS)
├── package.json          # Cấu hình dự án & dependencies
└── *.bat                 # Các file thực thi 1-click cho người dùng Windows
```

---

## 2. QUY TẮC TÍNH TOÁN BÁO CÁO & LỊCH CHẠY LÙI 10 PHÚT

Nhằm **tránh xung đột với chương trình cũ** (vốn chạy lúc 08:00 và 14:00), toàn bộ tác vụ của chương trình mới được **lùi lại đúng 10 phút**:

| Ca trực | Giờ chạy tác vụ | Khoảng thời gian lấy số liệu tính toán |
| :--- | :--- | :--- |
| **Ca sáng** | **08:10** sáng | Từ **8h sáng hôm trước** (08:00:00) đến **8h sáng hôm nay** (08:00:59) |
| **Ca chiều** | **14:10** chiều | Từ **8h sáng hôm nay** (08:01:00) đến **14h chiều hôm nay** (14:00:59) |

> [!NOTE]
> - Mặc dù chạy lúc **08:10**, hệ thống chặn lấy số liệu chính xác tại mốc **08:00:59**. Các tin nhắn gửi sau 8h00 sẽ thuộc về Ca chiều.
> - Mặc dù chạy lúc **14:10**, hệ thống chặn lấy số liệu chính xác tại mốc **14:00:59**. Các tin nhắn gửi sau 14h00 sẽ thuộc về Ca sáng hôm sau.
> - Cả hai chương trình sẽ cùng gửi thông báo để bạn đối chiếu kiểm tra số liệu song song.

---

## 3. CÁC QUY TẮC NGHIỆP VỤ BẮT BUỘC

1. **Trình duyệt & Chống treo**:
   - Sử dụng đủ 4 cờ: `--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding`, `--disable-background-timer-throttling`, `--disable-session-crashed-bubble`.
   - Luôn gọi `await page.bringToFront()` trước mọi tương tác click/gõ phím.
   - Chờ đúng **15 giây** ngay sau khi mở nhóm để nạp khóa giải mã media cũ.
   - Vòng lặp cuộn trang nạp tin cũ theo số ngày chỉ định (mặc định 5 ngày).

2. **Phân loại chứng từ & Gemini Vision**:
   - Tự động bỏ qua chữ bị gạch ngang / gạch chéo trên phiếu.
   - Tự động chuyển đổi dấu chấm hàng nghìn: `6.090` -> `6090`.
   - **4 xe bồn công ty** (`99C-04155`, `99C-09755`, `99C-12650`, `99H-09228` hoặc các biến thể thiếu tiền tố như `04155`, `09755`, `12650`, `09228`, `041.55`) **luôn luôn** là "Nước thải" hoặc "Bùn", khối lượng số nguyên (không bao giờ gán mã "R"), bất kể Gemini có đọc nhầm thành rác.
   - **Chất thải rắn xe ngoài**: Chứa `rác`, `rac`, `keo`, `giẻ`, `gie` -> tự động thêm tiền tố `"R"` vào khối lượng (VD: `450` kg -> `R450`).
   - Trong báo cáo, các mã có chữ "R" tự động được tính = 0 kg nước thải.

3. **Mẫu tin nhắn gửi vào WhatsApp**:
   ```text
   📊 Nước thải về công ty ngày DD/MM

   🕐 *Ca sáng (từ 8h sáng hôm qua đến 8h sáng nay)*: 45.230 kg (8 chuyến)
     • Cty ABC: 6.090 kg (99C-04155)
     • Cty XYZ: 3.500 kg (99H-09228)

   📅 *Tổng 7 ngày qua*: 285.400 kg (45 chuyến)
   📅 *Tổng 30 ngày qua*: 1.250.800 kg (198 chuyến)
   ```

---

## 4. HƯỚNG DẪN SỬ DỤNG BẰNG FILE .BAT (1-CLICK)

| File thực thi | Tác dụng |
| :--- | :--- |
| `1-DANG-NHAP-WHATSAPP.bat` | Mở Chrome để quét mã QR kết nối WhatsApp Web lần đầu tiên. |
| `2-QUET-CHUNG-TU-EXCEL.bat` | Quét tin nhắn chứng từ (5 ngày qua), gọi Gemini đọc số liệu và lưu vào Excel. |
| `3-GUI-BAO-CAO-WHATSAPP.bat` | Đọc file Excel, tính toán số liệu ca hiện tại và gửi báo cáo vào nhóm WhatsApp. |
| `CHAY-TU-DONG-THEO-CA.bat` | Thực hiện tuần tự: Quét tin mới nhất -> Tính ca -> Gửi báo cáo (dùng cho Task Scheduler). |
| `4-KIEM-TRA-HE-THONG.bat` | Chạy 44 bài kiểm thử unit tests + xem trước nội dung báo cáo (không gửi tin nhắn). |
| `5-CAI-DAT-TASK-SCHEDULER.bat` | Tự động đăng ký lịch chạy lúc **08:10** và **14:10** vào Windows Task Scheduler. |

---

## 5. THIẾT LẬP WINDOWS TASK SCHEDULER

Để kích hoạt lịch chạy tự động lúc **08:10** và **14:10**:
1. Nhấp chuột phải vào file **`5-CAI-DAT-TASK-SCHEDULER.bat`** -> chọn **Run as administrator**.
2. Hệ thống sẽ tự động tạo 2 lịch trình:
   - **`SaoSang_Bao_Cao_Ca_Sang`**: Chạy lúc **08:10** mỗi ngày.
   - **`SaoSang_Bao_Cao_Ca_Chieu`**: Chạy lúc **14:10** mỗi ngày.
3. Bạn có thể mở `taskschd.msc` trên Windows để kiểm tra hoặc điều chỉnh bất kỳ lúc nào.
