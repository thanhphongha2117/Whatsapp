# CHỈ THỊ KỸ THUẬT & YÊU CẦU CẢI TIẾN (QA DIRECTIVE)
**Dự án:** `whatsapp1` | **Người xuất chỉ thị:** Central QA & Auditor Agent  
**Ngày lập:** 14/11/2026 | **Căn cứ:** Đợt tầm soát lỗi chủ động & Phản hồi xác minh người dùng

---

## ⚠️ QUY ĐỊNH BẮT BUỘC DÀNH CHO DEV AGENT TRƯỚC KHI TRIỂN KHAI
1. **BẢO VỆ DỮ LIỆU SẢN XUẤT:** Tuyệt đối không xóa hay ghi đè trực tiếp lên `data\state_2.db` và `data\Theo_doi_nuoc_thai_ve.xlsx`. Bắt buộc phải tạo bản sao lưu kèm mã băm SHA-256 trước khi sửa đổi code.
2. **XÁC NHẬN TỪ NGƯỜI DÙNG:** Người quản trị đã chỉ đạo **"Chưa sửa gì"** vào dữ liệu thật trên file Excel hiện tại. Mọi giải pháp chỉ được sửa đổi mã nguồn (`src\*.js`) và bổ sung test hồi quy, không tự ý can thiệp vào các dòng dữ liệu cũ trên Excel/DB.
3. **NGHIỆM THU ĐỘC LẬP:** Mọi thay đổi phải vượt qua toàn bộ ca test hồi quy và test biên độc lập do QA kiểm định trước khi đưa vào vận hành.

---

## 1. DANH MỤC LỖI & YÊU CẦU CẢI TIẾN THEO MỨC ĐỘ ƯU TIÊN

### 🔴 MỨC ĐỘ 1: LỖI NGUY HIỂM CẦN KHẮC PHỤC NGAY (CRITICAL)

#### Lỗi 1.1: Nguy cơ xóa trắng Workbook khi file Excel bị khóa (`src/excel.js` dòng 60–88)
- **Hiện trạng:** Trong hàm `initExcel(filePath)`, khi `workbook.xlsx.readFile(filePath)` ném lỗi do file đang mở bởi người dùng hoặc tiến trình khác (`EBUSY`/`EPERM`), khối `catch` chỉ ghi log cảnh báo (`console.warn`) mà không ném lỗi (`throw`), sau đó tiếp tục tạo worksheet mới `workbook.addWorksheet('DuLieu')` và ghi đè lại file.
- **Rủi ro:** Khi file Excel bị khóa tạm thời lúc khởi động, hệ thống có thể tạo một file rỗng và ghi đè mất toàn bộ hơn 1.280 dòng dữ liệu sản xuất.
- **Chỉ thị kỹ thuật:**
  - Trong `initExcel`: Nếu file đã tồn tại trên đĩa (`fs.existsSync(filePath)`), bắt buộc phải retry hoặc ném lỗi dừng chương trình nếu không đọc được, tuyệt đối không tự ý tạo mới worksheet đè lên file cũ.

#### Lỗi 1.2: Thiếu Process Lock / Inter-process Mutex khi ghi Excel
- **Hiện trạng:** Hệ thống có nhiều tiến trình chạy song song:
  - Bot quét định kỳ (`quet_hang_gio` qua Task Scheduler)
  - Bot Telegram tương tác (`telegram-assistant.js` - sửa/xác nhận chuyến)
  - Cả 2 tiến trình đều nạp và ghi độc lập vào `Theo_doi_nuoc_thai_ve.xlsx`.
- **Rủi ro:** Race-condition khi cả 2 tiến trình cùng đọc và ghi file Excel cùng một thời điểm: tiến trình ghi sau sẽ vô tình ghi đè và làm mất dữ liệu của tiến trình ghi trước.
- **Chỉ thị kỹ thuật:**
  - Bổ sung cơ chế khóa file liên tiến trình (Inter-process File Lock, ví dụ tạo file khóa `.excel.lock` hoặc cơ chế lockfile nhẹ nhàng) với timeout an toàn trước khi `saveExcel`.
  - Tăng số lần retry và thời gian chờ trong `saveExcel` từ 3 lần x 2s (6s) lên ít nhất 10 lần x 3s (30s) kèm thông báo cảnh báo để tránh văng lỗi khi quản lý mở Excel trên máy tính.

---

### 🟡 MỨC ĐỘ 2: LỖI LOGIC DỮ LIỆU & BẤT ĐỒNG BỘ CHỨNG TỪ (MEDIUM)

#### Lỗi 2.1: Lỗ hổng nuốt bản ghi và va chạm Cột 12 với chứng từ nhiều chất thải (Multi-item)
- **Hiện trạng thực tế:** Đợt audit phát hiện các dòng 1264–1265, 1269–1271, 1276–1278 trên Excel có cùng `Msg ID` (ví dụ `3A420BF34703043B8D21` cho 3 chất thải: *Bùn, Bao bì kim loại, Bao bì nhựa*).
- **Điểm nghẽn mã nguồn:**
  1. Trong `src/excel.js`:
     - `appendRecords`: Tập hợp `existingMsgIds` chỉ nạp một lần từ đĩa trước vòng lặp, không gọi `existingMsgIds.add()` trong lúc duyệt `records`. Nếu mảng `records` nhận dữ liệu trùng trong cùng batch thì cơ chế dedup bị vô hiệu hóa.
     - `findRecordInExcel` và `updateRecordInExcel`: Chỉ tìm và trả về dòng đầu tiên (`if (matched && !updatedInfo)`), khiến các dòng chất thải thứ 2, thứ 3 trong cùng một ảnh chứng từ không thể tra cứu hoặc cập nhật số liệu riêng lẻ.
  2. Trong `src/database.js`:
     - Bảng `processed_messages` đặt `msg_id TEXT PRIMARY KEY`, chỉ lưu được 1 dòng chất thải duy nhất cho mỗi ảnh (`extracted_row_count = 3` nhưng SQLite chỉ lưu dòng chất thải đầu tiên).
- **Chỉ thị kỹ thuật:**
  - Quy chuẩn mã định danh Cột 12 cho các ảnh nhiều chất thải theo cấu trúc: `${cleanMsgId}#${itemIndex}` (hoặc `${cleanMsgId}_${itemIndex}`), trong khi dòng đơn lẻ giữ nguyên `${cleanMsgId}`.
  - Cập nhật hàm `findRecordInExcel` và `updateRecordInExcel` hỗ trợ tìm kiếm chính xác theo cả `msgId` gốc hoặc mã có hậu tố `#index`.
  - Bổ sung bảng hoặc cấu trúc lưu trữ chi tiết từng dòng trích xuất trong SQLite thay vì chỉ lưu 1 bản ghi đại diện.

#### Lỗi 2.2: Kiểm soát dữ liệu năm trích xuất từ Gemini Vision
- **Hiện trạng thực tế:** Dòng 1274 trên Excel bị ghi năm `13/11/2024` thay vì `2026` (tin nhắn gửi ngày 13/11/2026).
- **Chỉ thị kỹ thuật:**
  - Trong `src/formatters.js` và `src/processor.js`: Bổ sung chốt chặn kiểm soát năm: Nếu năm trích xuất từ ảnh lệch quá 1 năm so với thời gian gửi tin nhắn (`fallbackTimestampMs` / thời điểm hiện tại `2026`), hệ thống phải cảnh báo hoặc ưu tiên lấy năm từ tin nhắn WhatsApp thay vì tin vào năm trên phôi chứng từ cũ.

---

### 🟢 MỨC ĐỘ 3: PHÒNG NGỪA DỮ LIỆU RỖNG VÀ TỐI ƯU HÓA (LOW)

#### Lỗi 3.1: Phòng thủ giá trị `null` trên các dòng cũ
- **Hiện trạng:** Có 237 dòng Excel cũ không có biển số xe (do dữ liệu lịch sử chuyển sang).
- **Chỉ thị kỹ thuật:** Bắt buộc mọi hàm thao tác chuỗi biển số (`normalizePlate`, regex match, filter) phải bọc kiểm tra `val ? String(val).trim() : ''` để tránh `TypeError: Cannot read properties of null`.

---

## 2. KẾ HOẠCH NGHIỆM THU (ACCEPTANCE CRITERIA)

Dev Agent sau khi chỉnh sửa bắt buộc phải đáp ứng:
1. **Test ca khóa file:** Chạy thử nghiệm giả lập `EBUSY` khi gọi `initExcel`, đảm bảo hệ thống không tạo file rỗng đè lên file cũ.
2. **Test ca chứng từ đa dòng:** Đảm bảo khi gửi 1 ảnh có 3 loại chất thải, cả 3 dòng đều ghi nhận đầy đủ vào Excel với mã Cột 12 phân biệt, và có thể cập nhật khối lượng từng dòng độc lập qua Telegram.
3. **Bảo toàn 37 ca test Phase 3:** Bộ test hồi quy [tests/whatsapp1/phase3.regression.test.js](file:///C:/Drive/My Drive/1.Sao Sáng Bắc Ninh/Gemini/QA/tests/whatsapp1/phase3.regression.test.js) phải đạt 100% PASS (Exit code: 0).
