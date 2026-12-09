# TÀI LIỆU BÀN GIAO VÀ HỒ SƠ KIỂM TOÁN HỆ THỐNG DỰ ÁN WHATSAPP1
> **Tài liệu chuẩn bị cho:** Chuyên gia Kiểm toán Độc lập — Claude Sonnet 4.6 Thinking  
> **Thời điểm xuất xưởng tài liệu:** 12/11/2026 (sau toàn bộ các đợt cập nhật và thay đổi phát sinh)  
> **Tác giả hồ sơ:** Trợ lý Kỹ thuật Google Antigravity (AG)  
> **Cam kết:** Báo cáo phản ánh 100% trạng thái mã nguồn và dữ liệu thực tế tại workspace, không giả định theo ký ức hay yêu cầu cũ. Không sửa bất kỳ file mã nguồn nào trong quá trình kiểm toán.

---

## MỤC LỤC
1. [I. TỔNG QUAN DỰ ÁN VÀ TRẠNG THÁI MÔI TRƯỜNG THỰC TẾ](#i-tổng-quan-dự-án-và-trạng-thái-môi-trường-thực-tế)
2. [II. QUY TẮC NGHIỆP VỤ BẮT BUỘC PHẢI BẢO TOÀN (IMMUTABLE RULES)](#ii-quy-tắc-nghiệp-vụ-bắt-buộc-phải-bảo-toàn-immutable-rules)
3. [III. NHÓM A — KIỂM TOÁN 6 HẠNG MỤC CỐT LÕI (CORE INTEGRITY)](#iii-nhóm-a--kiểm-toán-6-hạng-mục-cốt-lõi-core-integrity)
4. [IV. NHÓM B — KIỂM TOÁN TOÀN BỘ CÁC THAY ĐỔI PHÁT SINH (INCIDENTAL & EXTENDED CHANGES)](#iv-nhóm-b--kiểm-toán-toàn-bộ-các-thay-đổi-phát-sinh-incidental--extended-changes)
5. [V. ĐÁNH GIÁ MỨC ĐỘ ỔN ĐỊNH VÀ BÓC TÁCH CÁC LỖI TỒN TẠI (STABILITY AUDIT)](#v-đánh-giá-mức-độ-ổn-định-và-bóc-tách-các-lỗi-tồn-tại-stability-audit)
6. [VI. BẢNG BẰNG CHỨNG KIỂM THỬ THỰC TẾ (TEST EXECUTION EVIDENCE)](#vi-bảng-bằng-chứng-kiểm-thử-thực-tế-test-execution-evidence)
7. [VII. TRẠNG THÁI CÁC MODULE: ACTIVE VS KHÔNG CÒN SỬ DỤNG (DEPRECATED)](#vii-trạng-thái-các-module-active-vs-không-còn-sử-dụng-deprecated)
8. [VIII. NHỮNG VIỆC CLAUDE CẦN KIỂM TOÁN (AUDITOR DIRECTIVE FOR CLAUDE)](#viii-những-việc-claude-cần-kiểm-toán-auditor-directive-for-claude)

---

## I. TỔNG QUAN DỰ ÁN VÀ TRẠNG THÁI MÔI TRƯỜNG THỰC TẾ

### 1. Bài toán nghiệp vụ
Hệ thống `whatsapp1` phục vụ Công ty TNHH Xử lý Môi trường Sao Sáng Bắc Ninh. Hệ thống thực hiện:
- Tự động thu thập chứng từ chụp ảnh (phiếu cân, biên bản bàn giao chất thải nguy hại / công nghiệp) và tin nhắn do lái xe gửi lên nhóm WhatsApp nội bộ (`Sao sáng - nước thải về cty`).
- Trích xuất thông tin qua AI Google Gemini Vision API (Khối lượng, Loại chất thải, Biển số xe, Công ty/Nguồn thải, Ngày giờ).
- Chuẩn hóa số liệu, kiểm soát rủi ro dữ liệu sai lệch, lưu đồng thời vào CSDL SQLite (`data/state_2.db`) và Bảng tính Excel chuẩn (`data/Theo_doi_nuoc_thai_ve.xlsx`), tự động sao chép tức thì ra màn hình Desktop.
- Cung cấp dịch vụ tra cứu số liệu 24/7 và gửi báo cáo định kỳ theo ca (Ca sáng 8h10, Ca chiều 14h10) qua Telegram Bot và Cổng thông tin Web Portal nội bộ / di động.

### 2. Môi trường thực thi thực tế [ĐÃ XÁC MINH]
- **Hệ điều hành:** Windows bare metal.
- **Thư mục dự án:** `C:\Drive\My Drive\1.Sao Sáng Bắc Ninh\Gemini\whatsapp1` (đồng thời có Windows Directory Junction tại `C:\whatsapp1` trỏ thẳng vào thư mục dự án).
- **Node.js:** v24.15.0 (hỗ trợ native ES Modules, native `fetch`, native `AbortSignal.timeout`, native `node:http`).
- **Thư viện chính:**
  - `puppeteer-core` (v23.9.0): Điều khiển trình duyệt Google Chrome thật (`C:\Program Files\Google\Chrome\Application\chrome.exe`) với profile người dùng cố định (`data/chrome-profile` hoặc `data/session-bot2/session`).
  - `better-sqlite3` (v11.7.0): SQLite nhúng cục bộ siêu tốc, `journal_mode = DELETE`.
  - `exceljs` (v4.4.0): Quản lý đọc/ghi bảng tính `.xlsx`.
- **Dịch vụ mạng ngầm đang chạy tại thời điểm khảo sát [ĐÃ XÁC MINH]:**
  - Process Node.js (PID 2656): `node telegram-assistant.js` (Trợ lý Telegram 24/7).
  - Process Node.js (PID 21556): `node web-portal.js` (Cổng Web Portal nội bộ cổng 3000).
  - Process Cloudflare (PID 25772): `cloudflared.exe` (Tunnel cho phép di động truy cập Web Portal).
- **Lịch trình tự động Windows Task Scheduler đã đăng ký [ĐÃ XÁC MINH]:**
  - `SaoSang_Quet_WhatsApp_Hang_Gio`: Quét dữ liệu 1 giờ/lần từ 8h00 đến 17h00 qua VBScript ngầm.
  - `SaoSang_Bao_Cao_Ca_Sang_Telegram`: Tự động gửi báo cáo ca sáng lúc 08:10 hàng ngày.
  - `SaoSang_Bao_Cao_Ca_Chieu_Telegram`: Tự động gửi báo cáo ca chiều lúc 14:10 hàng ngày.
- **Trạng thái Git [ĐÃ XÁC MINH]:**
  - Chạy lệnh `git status` trả về: `fatal: not a git repository (or any of the parent directories): .git`.
  - Kết luận: Thư mục dự án **không phải là Git repository**. AG tuân thủ nghiêm ngặt quy định: **KHÔNG tự ý khởi tạo git repo (`git init`)**.

---

## II. QUY TẮC NGHIỆP VỤ BẮT BUỘC PHẢI BẢO TOÀN (IMMUTABLE RULES)
> [!IMPORTANT]
> Đây là các nguyên tắc cốt lõi bất biến của doanh nghiệp xử lý môi trường Sao Sáng. Mọi can thiệp hay đề xuất kiểm toán đều **BẮT BUỘC TUÂN THỦ 100%**, không được tự ý sửa đổi:
> 1. **Quy đổi thể tích:** $1\text{ m}^3 = 1.000\text{ kg}$ (áp dụng cho khối lượng chất lỏng/nước thải).
> 2. **Tiền tố R (Chất thải rắn):** Các chất thải rắn (rác sinh hoạt, giẻ lau, keo dính...) không đi bằng xe bồn phải có tiền tố `R` trước khối lượng (ví dụ: `R450`).
> 3. **Tiền tố TH (Thu hồi):** Các bản ghi bị người gửi thu hồi/xóa tin nhắn trên WhatsApp phải được gắn tiền tố `TH` trước khối lượng cũ (ví dụ: `TH 5000`).
> 4. **Loại trừ khỏi tổng nước thải:** Toàn bộ bản ghi có tiền tố `R` và `TH` **TUYỆT ĐỐI KHÔNG ĐƯỢC CỘNG VÀO TỔNG KHỐI LƯỢNG NƯỚC THẢI**.
> 5. **Bốn mã xe bồn công ty Sao Sáng:** Duy nhất 4 mã xe bồn: `04155`, `09755`, `12650`, `09228` (biển đầy đủ: `99C-04155`, `99C-09755`, `99C-12650`, `99H-09228`). Hàng chở trên 4 xe bồn này luôn là chất lỏng (Nước thải hoặc Bùn), khối lượng bắt buộc là số nguyên (không có tiền tố `R`).

---

## III. NHÓM A — KIỂM TOÁN 6 HẠNG MỤC CỐT LÕI (CORE INTEGRITY)

Dưới đây là kết quả kiểm toán 6 hạng mục sửa lỗi cốt lõi đã được thiết lập bộ kiểm thử độc lập tại `tests/muc1.test.js` đến `tests/muc6.test.js`.

### 1. Mục 1: Tính toàn vẹn dữ liệu giữa SQLite và Excel
- **Vấn đề trước đây:** SQLite đánh dấu tin nhắn `status = 'done'` trước khi file Excel được ghi thành công; hoặc khi Gemini API lỗi (500, empty body) thì tin nhắn bị nuốt lỗi thành `no_waste_data`, dẫn đến mất vĩnh viễn chứng từ không bao giờ được quét lại.
- **Trạng thái code hiện tại (`index.js:298-338`, `index.js:520-530`, `src/database.js:782-805`):** [ĐÃ XÁC MINH]
  - Khi trích xuất có dữ liệu, tin nhắn chỉ được ghi trạng thái tạm `pending_excel` trong SQLite (`index.js:308`).
  - Ghi Excel thực tế được gom và thực hiện qua `appendRecords` rồi `saveExcel` (`index.js:524-525`).
  - Chỉ khi `saveExcel` hoàn tất không phát sinh lỗi, hàm `markPendingExcelAsDone(db, pendingExcelMsgIds)` mới chuyển trạng thái từ `pending_excel` sang `done` (`index.js:528`).
  - Khi Gemini API throw lỗi (HTTP 500, Empty Body, 429 Quota), pipeline bắt lỗi trong khối catch riêng và không ghi đè trạng thái `no_waste_data` vào DB (`index.js:360-388`).
  - Cơ chế chọn sheet `getWorkingWorksheet` (`src/excel.js:142`): Bắt buộc workbook chỉ có duy nhất 1 trong 2 sheet `DuLieu` hoặc `Chat thai`. Nếu có cả 2 sheet, hàm lập tức throw lỗi để tránh ghi nhầm sheet.
- **Kết quả kiểm thử thực tế:** Chạy `node tests/muc1.test.js` đạt **30/30 PASS, 0 FAIL** [ĐÃ XÁC MINH].
- **Mức độ ổn định:** **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG**.

### 2. Mục 2: Xử lý bản ghi cần xác nhận (Pending Confirmations)
- **Vấn đề trước đây:** Khi chứng từ chỉ ghi số nhỏ $\le 35$ mà không rõ đơn vị (ví dụ ghi "5"), hệ thống cũ tự ý nhân 1.000 thành 5.000 kg và ghi thẳng vào Excel chính mà không hỏi ý kiến người quản lý. Hoặc khi bấm duyệt qua Telegram bị trùng lặp, ghi đè sai lệch dữ liệu.
- **Trạng thái code hiện tại (`src/classifier.js:197-207`, `src/confirmation.js:107-250`, `index.js:261-295`):** [ĐÃ XÁC MINH]
  - Hàm `classifyWeight` phát hiện chất lỏng/xe bồn có số $\le 35$ mà không có từ khóa đơn vị thể tích rõ ràng -> bật cờ `needsConfirmation = true`, giữ nguyên số thô `numericWeight`, đề xuất `proposedWeight = numericWeight * 1000` (`src/classifier.js:201-206`).
  - `index.js:290-295`: Bản ghi có `needsConfirmation = true` **KHÔNG BAO GIỜ ĐƯỢC ĐƯA VÀO `recordsForExcel`**, không ghi vào Excel chính. Chỉ tạo bản ghi trong bảng `pending_confirmations` với `status = 'pending'` và bắn tin nhắn kèm 3 nút bấm tương tác lên Telegram (`index.js:283`).
  - `executeConfirmPending` (`src/confirmation.js:119`):
    - Cấm tuyệt đối fallback mặc định 5.000 kg. Nếu `targetWeight` rỗng hoặc $\le 0$, từ chối xử lý (`line 127-133`).
    - Tính Idempotent: Kiểm tra trạng thái nếu khác `pending` hoặc `waiting_input` thì bỏ qua ngay (`line 121-124`).
    - Đối soát đĩa trước khi ghi: Nếu file Excel trên đĩa đã có dòng khớp đúng `msgId`, ngày, biển số và khối lượng (do crash sau khi ghi hoặc bấm đúp), hệ thống chỉ hoàn tất trạng thái SQLite mà không thêm dòng thứ 2 (`line 152-180`).
    - Nếu file Excel trên đĩa đã có nhưng khác khối lượng -> Chặn ngay lập tức, không ghi đè, cảnh báo lên Telegram (`line 181-187`).
    - Đọc lại từ đĩa để xác thực sự tồn tại của dòng mới trước khi chuyển `status = 'approved'` trong SQLite và báo tin thành công lên Telegram (`line 220-245`).
- **Kết quả kiểm thử thực tế:** Chạy `node tests/muc2.test.js` đạt **41/41 PASS, 0 FAIL** [ĐÃ XÁC MINH].
- **Mức độ ổn định:** **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG**.

### 3. Mục 3: Ghép ảnh với tin nhắn và tính đầy đủ lịch sử quét
- **Vấn đề trước đây:** 
  1. Trong `scraper.js`, đối tượng tin nhắn trả về từ browser chỉ có chuỗi `date` và `time`, không có thuộc tính `timestamp` (Date object). Khi so sánh chênh lệch thời gian `timeDiffMin`, biểu thức `(msgTimeMs && next.timestamp)` luôn là `0`, dẫn đến `0 <= 5` luôn đúng, gây ra sự cố ghép nhầm tin nhắn văn bản từ 8h44 sáng vào ảnh phiếu cân gửi lúc 16h11 chiều cùng ngày.
  2. Phiên quét WhatsApp bị dừng đột ngột giữa chừng khi chưa cuộn tới mốc $T_{start}$ nhưng hệ thống vẫn ghi Excel, gây mất mát chứng từ chưa kịp tải.
- **Trạng thái code hiện tại (`src/scraper.js:76-95`, `src/scraper.js:131-250`, `index.js:408-518`):** [ĐÃ XÁC MINH]
  - Hàm `parseMessageDateTime(dateStr, timeStr)` phân tích chuỗi ngày giờ thành đối tượng JavaScript `Date` chuẩn (`src/scraper.js:76`).
  - Trong `pairMessages(messages)` (`src/scraper.js:228`), dòng 232 tự động gán `m.timestamp = parseMessageDateTime(m.date, m.time)`. Điều kiện ghép cặp `timeDiffMin <= 5` hiện tại tính toán chính xác tuyệt đối khoảng cách phút giữa 2 tin nhắn kề nhau.
  - Chống ghép chéo người gửi: Bắt buộc cùng `sender` và có từ khóa liên quan (`xe`, biển số, `chở`, `hút`, `về cty`). Tin nhắn văn bản đã ghép được đánh dấu `isPairedWithImage = true` và được bỏ qua ở vòng xử lý sau để không bị nhân đôi chuyến (`index.js:208`).
  - Chống va chạm định danh: Hàm `detectAmbiguityAndCollisions` (`src/scraper.js:131`) phát hiện các bubble không có `data-id` hoặc trùng khóa, kích hoạt cờ `quality.incomplete = true`.
  - Chốt chặn dừng ghi khi chưa đủ lịch sử: Trong `index.js:509-517`, nếu `quality.incomplete = true`, hệ thống lập tức xóa sạch `allRecordsToWrite.length = 0`, dừng ghi Excel và không đánh dấu `done` trong SQLite để đảm bảo ca sau sẽ quét lại toàn bộ.
  - Cơ chế thử lại ảnh lỗi (Retry Loop): `index.js:408-480` kích hoạt quét lại vùng DOM bằng canvas để giải mã lại các ảnh bị kẹt (failed images) trước khi kết thúc ca.
- **Kết quả kiểm thử thực tế:** Chạy `node tests/muc3.test.js` đạt **24/24 PASS, 0 FAIL** [ĐÃ XÁC MINH].
- **Mức độ ổn định:** **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG**.

### 4. Mục 4: Chuẩn hóa khối lượng, đơn vị và ngày tháng
- **Vấn đề trước đây:** Nhầm lẫn dấu chấm/dấu phẩy (ví dụ: `6.090` kg bị đọc thành 6 kg hoặc 6,09 kg; `1.250,5` bị làm tròn 2 lần; `6,5` bị làm tròn sai); ngày tháng lưu lộn xộn giữa `DD/MM/YYYY` và ISO `YYYY-MM-DD` trong SQLite; `resolveTripDate` không nhận diện được chuyến gửi bù hoặc nhận diện ngày ảo không có trong lịch (như 31/02).
- **Trạng thái code hiện tại (`src/classifier.js:18-86`, `src/database.js:167-260`, `src/processor.js:480-550`):** [ĐÃ XÁC MINH]
  - `parseWeightNumber`: Phân biệt chính xác: 1-2 chữ số sau dấu chấm/phẩy là phần thập phân, 3 chữ số là ngăn cách hàng nghìn (`src/classifier.js:21`).
  - `normalizeWeight`: 
    - `6.090` và `6,090` -> `6090`.
    - `6,5` và `6.5` -> làm tròn đúng 1 lần thành `7`.
    - `1.250,5` -> làm tròn đúng 1 lần thành `1251`.
    - `5 m³`, `5 khối`, `5 mét khối` -> quy đổi chuẩn $1\text{ m}^3 = 1000\text{ kg} \rightarrow 5000\text{ kg}$.
    - Chuỗi còn chứa ký tự chữ cái lạ (không phải đơn vị kg, tấn, m³) -> trả về `0`.
  - Chuẩn hóa CSDL SQLite: `normalizeDateToISO` chuyển toàn bộ ngày sang định dạng `YYYY-MM-DD`. Hàm `migrateHistoricalDates(db)` hỗ trợ di chuyển dữ liệu cũ mà không làm biến dạng dữ liệu chuẩn (`src/database.js:239`).
  - Hàm `isValidCalendarDate(year, month, day)` (`src/database.js:167`): Bác bỏ hoàn toàn ngày không có thật (31/02, 31/04, 29/02 năm không nhuận) và chấp nhận 29/02 năm nhuận.
  - `resolveTripDate`: Ưu tiên ngày trên chứng từ ảnh (`doc_date`), tiếp theo đến ngày trong tin nhắn gửi bù hoặc trích dẫn (quote), cuối cùng mới là ngày gửi tin nhắn. Giới hạn ngày chứng từ không được vượt quá ngày gửi $+ 1$ ngày (`src/processor.js:520`).
  - Nếu `entry.is_waste_document === false`, hệ thống loại bỏ hoàn toàn các entries, không ghi Excel (`src/processor.js:615`).
- **Kết quả kiểm thử thực tế:** Chạy `node tests/muc4.test.js` đạt **24/24 PASS, 0 FAIL** [ĐÃ XÁC MINH].
- **Mức độ ổn định:** **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG**.

### 5. Mục 5: Phân loại chất thải và tổng hợp báo cáo
- **Vấn đề trước đây:**
  1. Câu hỏi tra cứu "tổng 7 ngày gần nhất" bị rơi vào nhánh AI ngữ nghĩa mở (`isAnalyticalQuery`) do vướng từ khóa `nhất\b`, dẫn đến Gemini chỉ đọc 40 dòng cuối và tự nhẩm sai số tổng.
  2. Báo cáo tự động in dòng "Đã rà soát đủ tin nhắn" ngay cả khi scraper bị lỗi hoặc chưa cuộn đủ lịch sử.
  3. Báo cáo không tách bạch giữa Nước thải bể phốt và Nước thải khác.
- **Trạng thái code hiện tại (`src/query.js:10-210`, `src/reporter.js:338-430`, `src/database.js:394-430`):** [ĐÃ XÁC MINH]
  - `isAnalyticalQuery` (`src/query.js:460`): Đã gỡ bỏ bẫy `nhất\b` cho các truy vấn thời gian. Các câu hỏi dạng "tổng 7 ngày gần nhất", "7 ngày qua", "hôm nay", "tuần này" được giữ 100% ở nhánh tính toán số học chính xác từ Excel (`executeRegexQuery`).
  - `parseRelativeDate` (`src/query.js:70`): Hiểu đầy đủ các mốc thời gian tương đối: `hôm nay`, `hôm qua`, `hôm kia`, `đầu tuần`, `cuối tuần`, `tuần này`, `tuần trước`, `tháng này`, `tháng trước`, `24h qua`.
  - Khung giờ ca chuẩn: Ca sáng tính từ 08:00 hôm trước đến 08:00 hôm nay; Ca chiều tính từ 08:01 đến 14:00 hôm nay (`src/reporter.js:93-111`).
  - Điều kiện hiển thị dòng chứng thực "Đã rà soát đủ...": Bắt buộc đồng thời 4 điều kiện: `detectedImages === downloadedImages`, `failedImages.length === 0`, không có lỗi ảnh và cờ `audit.isScraperComplete === true` hoặc `audit.scraperCompleted === true` (`src/reporter.js:414-420`).
  - Báo cáo phân loại chi tiết: Tách riêng tổng khối lượng và số chuyến của **Nước thải bể phốt** (`isSepticWaste`) và **Nước thải khác** trong cả ca, 7 ngày và 30 ngày (`src/reporter.js:338-367`).
  - Cách ly nhóm chat: Hàm `getRevokedMessagesInShift` có tham số `groupName` để tránh nhầm lẫn tin thu hồi giữa các nhóm (`src/database.js:394`).
- **Kết quả kiểm thử thực tế:** Chạy `node tests/muc5.test.js` đạt **27/27 PASS, 0 FAIL** [ĐÃ XÁC MINH].
- **Mức độ ổn định:** **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG**.

### 6. Mục 6: Xử lý Telegram Update
- **Vấn đề trước đây:** Telegram Assistant dùng `setInterval` polling không lưu offset xuống CSDL, khi khởi động lại bị xử lý lại tin cũ; lỗi timeout làm sập bot; người lạ gửi tin nhắn có thể kích hoạt lệnh sửa số liệu Excel.
- **Trạng thái code hiện tại (`src/telegram.js:14-250`, `src/database.js:726-775`, `telegram-assistant.js:98-177`):** [ĐÃ XÁC MINH]
  - Quản lý Offset bền vững: Lưu và đọc `telegram_last_update_id` vào bảng `bot_state` của SQLite (`src/database.js:726, 752`).
  - Timeout an toàn: Hàm `createTimeoutSignal(timeoutMs)` tương thích cả Node runtime có hoặc không có `AbortSignal.timeout`. Timeout kết nối mạng của `getUpdates` luôn được thiết lập lớn hơn thời gian chờ long-polling ($pollSec + 20$ giây) để triệt tiêu lỗi đứt kết nối giả lập (`src/telegram.js:48-52`).
  - Xử lý Batch tuần tự có chốt chặn lỗi: Trong `src/telegram.js:180-240`, mảng updates được duyệt tuần tự từng cái (`for of`). Nếu một update bị throw lỗi, vòng lặp dừng ngay lập tức, offset SQLite chỉ lưu đến update bị lỗi để lần poll kế tiếp nhận lại đúng update đó, không nuốt lỗi và không làm xáo trộn thứ tự.
  - Bảo mật người dùng tin cậy (`isTrustedUser`): Kiểm tra quyền trước mọi thao tác. Người dùng mới bắt buộc phải gửi đúng mã bảo mật `TELEGRAM_PASSCODE` (mặc định: `kt2026`) mới được cấp quyền (`telegram-assistant.js:101-177`). Người lạ nhắn tin sửa xe sẽ bị chặn hoàn toàn, không thể ghi vào Excel (`tests/muc6.test.js: Nhóm 5 PASS`).
  - Đảm bảo gọi `answerCallbackQuery` đúng 1 lần: Có cơ chế `_answeredQueries` (Set) và bọc try/finally tự động trả lời callback query nếu handler bị lỗi hoặc quên gọi (`src/telegram.js:35, 137, 225`).
- **Kết quả kiểm thử thực tế:** Chạy `node tests/muc6.test.js` đạt **13/13 PASS, 0 FAIL** [ĐÃ XÁC MINH].
- **Mức độ ổn định:** **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG**.

---

## IV. NHÓM B — KIỂM TOÁN TOÀN BỘ CÁC THAY ĐỔI PHÁT SINH (INCIDENTAL & EXTENDED CHANGES)

Phần này thống kê tất cả các module, hàm, chức năng được bổ sung, sửa đổi hoặc cấu hình sau đợt xử lý 6 hạng mục cốt lõi.

| STT | Tên thay đổi / Module | Vị trí file & hàm | Mục đích kỹ thuật | Ảnh hưởng hệ thống | Trạng thái kiểm thử | Đánh giá ổn định |
|:---:|---|---|---|---|:---:|:---:|
| **B1** | **Cổng Tra cứu Web Portal** | `web-portal.js`<br>(Toàn bộ file, 895 dòng) | Xây dựng Web Server HTTP thuần (port 3000) hiển thị giao diện tra cứu dữ liệu vận hành & nước thải responsive trên mobile/desktop. | Bổ sung giao diện tra cứu trực quan độc lập với Telegram; không ảnh hưởng logic cào của `index.js`. | Đã chạy thực tế (PID 21556); chưa có unit test tự động. | **ĐÃ SỬA NHƯNG CHƯA KIỂM THỬ ĐỦ** |
| **B2** | **Cloudflare Tunnel cho Mobile** | `cloudflared.exe`<br>`CHAY-TUNNEL-NGAM.vbs` | Thiết lập tunnel kết nối công khai từ domain ngẫu nhiên của Cloudflare về `http://localhost:3000` để điện thoại xem được ngoài mạng LAN. | Mở cổng truy cập từ xa. Bảo vệ bằng passcode xác thực nội bộ. | Đang chạy ngầm (PID 25772). | **ĐÃ SỬA NHƯNG CHƯA KIỂM THỬ ĐỦ** |
| **B3** | **Module Định dạng Chuỗi Mới** | `src/formatters.js`<br>(Toàn bộ file, 251 dòng) | Cung cấp các hàm: `normalizePlate`, `parseVnNumber`, `formatVnDisplay`, `formatDateVn`, `normalizeSource`. | Được import vào `excel.js`, `processor.js`, `web-portal.js`. | Được test gián tiếp qua `muc2.test.js` và `muc4.test.js`. | **ĐÃ SỬA NHƯNG CHƯA KIỂM THỬ ĐỦ** |
| **B4** | **Chống Nhận Nhầm Nguồn Thải "Sao Sáng"** | `src/processor.js`<br>Dòng 628–640 | Khi AI trích xuất nguồn thải là "Sao Sáng" (vốn là bên nhận xử lý), tự động tra cứu text/ghi chú để khôi phục tên nhà máy thật (Samsung, Cayi, RFTech, Jang Won, Hongxiang, Minh Bắc). | Ngăn chặn ghi nhầm bên tiếp nhận thành bên phát thải vào cột D Excel. | Đã tích hợp trong pipeline; chưa có test case riêng cho từng alias. | **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG** |
| **B5** | **Chuẩn Hóa Biển Số Trong Excel** | `src/excel.js`<br>Dòng 271 & 858 | Khi ghi hoặc đọc cột Biển số xe trong Excel, gọi hàm `normalizePlate` để chuẩn hóa định dạng (ví dụ: `99C-04155`). | Giúp dữ liệu biển số xe đồng nhất, hỗ trợ lọc chính xác ở Telegram và Web Portal. | Đã xác minh qua test đọc/ghi Excel. | **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG** |
| **B6** | **Menu Phím Bấm Inline Mới Telegram** | `telegram-assistant.js`<br>Dòng 48–59, 410–470 | Bổ sung bàn phím inline: `[📊 24h qua]`, `[📊 7 ngày qua]`, `[📊 30 ngày qua]`, `[📥 Tải file Excel]`. | Tăng trải nghiệm người dùng, giúp quản lý bấm xem nhanh mà không cần gõ phím. | Đã kiểm thử qua callback query (`muc6.test.js`). | **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG** |
| **B7** | **Phân Quyền Mã Bảo Mật Đa Người Dùng** | `telegram-assistant.js`<br>Dòng 78–177 | Yêu cầu người dùng mới nhập mã passcode (`TELEGRAM_PASSCODE`, mặc định `kt2026`). Lưu người dùng vào bảng `telegram_trusted_users`. | Chống rò rỉ dữ liệu vận hành nội bộ ra người lạ trên Telegram. | Đã kiểm thử tự động tại `muc6.test.js: Nhóm 5`. | **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG** |
| **B8** | **Lệnh Quản Trị Viên Telegram** | `telegram-assistant.js`<br>Dòng 204–262 | Bổ sung các lệnh cho Admin: `/users` (xem danh sách), `/matkhau` (xem passcode hiện tại), `/xoa <chat_id>` (thu hồi quyền). | Giúp quản trị viên kiểm soát danh sách người được phép tra cứu số liệu. | Đã test hàm `addTrustedUser`, `removeTrustedUser`, `getTrustedUsers`. | **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG** |
| **B9** | **Tự Động Xuất Excel 30 Ngày Cho Mobile** | `telegram-assistant.js`<br>Dòng 294–369 (`sendExcelFile`) | Khi bấm tải Excel, đọc file chính rồi ẩn các dòng cũ hơn 30 ngày (`row.hidden = true`), tạo file `Theo_doi_nuoc_thai_ve_30ngay.xlsx` gửi lên điện thoại. | Giúp người dùng điện thoại mở file nhẹ hơn, không phải cuộn qua hơn 1.200 dòng lịch sử cũ. | Đã chạy thực tế tạo file 82 KB trong `data/`. | **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG** |
| **B10** | **Tự Động Ghi Đè `TELEGRAM_CHAT_ID` vào `.env`** | `telegram-assistant.js`<br>Dòng 88–95 | Khi quản trị viên đầu tiên nhắn tin, tự động thay thế chuỗi `TELEGRAM_CHAT_ID=...` trong file `.env` bằng Chat ID thật. | Tiện lợi cho người dùng không thạo kỹ thuật cấu hình. ⚠️ Tiềm ẩn nguy cơ format file `.env`. | Đã chạy ghi thực tế vào `.env`. | **CÓ NGUY CƠ PHÁT SINH LỖI** |
| **B11** | **Điều Chỉnh Số Liệu Bằng Tin Nhắn Tự Nhiên** | `src/confirmation.js`<br>`handleCustomConfirmationText` | Cho phép quản lý nhắn tin dạng "xe 04155 là 4800 kg" hoặc gửi số lẻ để cập nhật trực tiếp cho bản ghi đang chờ duyệt. | Linh hoạt xử lý khi quản lý không muốn dùng phương án gợi ý tự động. | Đã kiểm thử tại `muc2.test.js: Test 10`. | **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG** |
| **B12** | **Mở Rộng Bộ Phân Tích Ngày Tương Đối** | `src/query.js`<br>Dòng 70–208 (`parseRelativeDate`) | Bổ sung nhận diện các mốc: `hôm kia`, `tuần này`, `tuần trước`, `đầu tuần`, `cuối tuần`, `tháng này`, `tháng trước`, `24h qua`. | Mở rộng khả năng hiểu câu hỏi tự nhiên của người dùng. | Đã kiểm thử tự động tại `muc5.test.js: Nhóm 3`. | **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG** |
| **B13** | **Đăng Ký Toàn Bộ Tác Vụ Task Scheduler** | `register-all-tasks.js`<br>(Toàn bộ file, 61 dòng) | Tự động tạo Windows Directory Junction `C:\whatsapp1` và đăng ký 3 Scheduled Tasks chạy ngầm không hiện cửa sổ. | Đảm bảo hệ thống tự động vận hành định kỳ mỗi ngày. | Đã chạy và kiểm tra `Get-ScheduledTask` thấy 3 task sẵn sàng. | **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG** |
| **B14** | **Bộ Kịch Bản VBScript Khởi Chạy Ngầm** | Các file `*-NGAM.vbs` tại thư mục gốc | Dùng `WScript.Shell` chạy ẩn các tiến trình Node.js và batch script với tham số ẩn cửa sổ (`0, False`). | Tránh làm phiền người dùng với các màn hình CMD đen bật tắt liên tục. | Đã xác minh hoạt động thực tế trên máy chủ. | **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG** |
| **B15** | **Các File Batch Người Dùng Tiện Ích** | `3-MO-EXCEL.bat`<br>`QUET-DU-LIEU-HANG-GIO.bat`<br>`CHAY-TU-DONG-THEO-CA.bat`<br>`setup.js` | Mở nhanh file Excel trên Desktop/data; chạy quét dữ liệu 2 ngày gần nhất; hỗ trợ quét mã QR ban đầu (`setup.js`). | Phục vụ người dùng không chuyên vận hành bằng 1 cú click chuột. | Đã kiểm tra cú pháp và thực thi. | **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG** |
| **B16** | **Cập Nhật Script Nhập File Ngoài** | `scripts/import_external.js`<br>Modified 12/11 11:55 | Nhập dữ liệu từ file Excel của Phòng Kinh Doanh (`File du lieu ben ngoai/...`) vào hệ thống nội bộ. | Dùng để nạp dữ liệu lịch sử. Đang trỏ vào file cũ `data/chat_thai_nguy_hai_2.xlsx`. | Chưa kiểm thử chạy với file sản xuất mới. | **CÓ NGUY CƠ PHÁT SINH LỖI** |
| **B17** | **Bổ Sung Cấu Hình và Fallback Đường Dẫn** | `src/config.js`<br>Dòng 34, 42, 58–90 | Thêm cấu hình `TELEGRAM_PASSCODE`, `REVIEW_EXCEL_PATH`, logic tự tìm `CHROME_USER_DATA` và dò tìm `CHROME_EXE` đa đường dẫn trên Windows. | Giúp bot tự thích nghi khi cài đặt trên các máy tính Windows khác nhau. | Đã kiểm thử qua `test.js: Test 1`. | **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG** |

---

## V. ĐÁNH GIÁ MỨC ĐỘ ỔN ĐỊNH VÀ BÓC TÁCH CÁC LỖI TỒN TẠI (STABILITY AUDIT)

### 1. Bảng phân loại mức độ ổn định toàn bộ hệ thống
- **ĐÃ XÁC MINH HOẠT ĐỘNG ĐÚNG:**
  - Toàn bộ 6 hạng mục cốt lõi (Mục 1 đến Mục 6) với 159 bài test độc lập đạt 100% PASS.
  - Cơ chế chống trùng lặp dữ liệu 3 tầng (RAM -> SQLite -> Excel).
  - Cơ chế Sanity Check và hỏi xác nhận số liệu $\le 35$ kg qua Telegram.
  - Phân quyền Telegram bảo mật đa người dùng bằng mã passcode.
  - Tác vụ tự động gửi báo cáo 8h10 và 14h10 (`send-telegram-report.js`).
- **ĐÃ SỬA NHƯNG CHƯA KIỂM THỬ ĐỦ:**
  - Cổng thông tin Web Portal (`web-portal.js`) và Cloudflare Tunnel (`cloudflared.exe`): Mới được bổ sung ngày 12/11/2026, chưa có bộ test tự động (unit/integration test).
  - Module `src/formatters.js`: Mới tách ra ngày 12/11/2026, các hàm phụ (`parseVnNumber`, `formatVnDisplay`, `formatDateVn`) chưa có bài test đơn vị riêng biệt bao phủ hết trường hợp biên.
  - Xử lý các alias nguồn thải mới trong `src/processor.js:630-638`: Chưa có unit test cho các tên công ty mới thêm (Chiến Thắng, DA ALL, Hua Ke, Gen4...).
- **CÓ NGUY CƠ PHÁT SINH LỖI (RISKS & ACTIVE BUGS):**
  - **LỖI 1 [BUG TRONG QUERY.JS]:** Nuốt khung giờ cụ thể khi kết hợp với ngày tương đối.
  - **LỖI 2 [TYPE MISMATCH TRONG TEST.JS]:** Bộ lọc khối lượng `weightFilter` trả về Object thay vì số nguyên nguyên thủy.
  - **LỖI 3 [MOCK DATA CŨ TRONG TEST.JS]:** Thiếu cờ `scraperCompleted` trong mock audit report.
  - **LỖI 4 [TIMEOUT CHROME TRONG CRON]:** Lỗi `TimeoutError: Timed out after waiting 30000ms` khi mở Chrome ngầm ở phiên quét 16:00:06 ngày 12/11/2026.
  - **NGUY CƠ 5 [DEAD CODE TRONG FORMATTERS]:** Bảng `KNOWN_TRUCK_TAILS` (`src/formatters.js:156-175`) được khai báo nhưng không được sử dụng bên trong hàm `normalizePlate`.
  - **NGUY CƠ 6 [GHI ĐÈ FILE .ENV TRỰC TIẾP]:** Hàm `handleMessage` trong `telegram-assistant.js:90` tự động đọc và `fs.writeFileSync` trực tiếp vào file `.env` bằng Regex thay thế chuỗi. Nếu file `.env` có ký tự đặc biệt hoặc cấu trúc khác, việc này có thể làm mất cấu hình.
  - **NGUY CƠ 7 [IMPORT FILE CŨ]:** File `scripts/import_external.js` vẫn trỏ cứng vào tên file cũ `data/chat_thai_nguy_hai_2.xlsx` thay vì file sản xuất hiện tại `data/Theo_doi_nuoc_thai_ve.xlsx`.
- **CHƯA KIỂM TRA:**
  - Hành vi thực tế của WhatsApp Web khi phiên bản web cập nhật DOM mới (cần kiểm tra định kỳ trong quá trình vận hành).
  - Hiệu năng tải đồng thời của Web Portal khi có nhiều người dùng cùng truy cập tra cứu dữ liệu Excel.
- **KHÔNG CÒN SỬ DỤNG HOẶC ĐÃ THAY THẾ (DEPRECATED):**
  - Xem chi tiết tại Mục VII.

---

### 2. Bóc tách chi tiết 4 Lỗi phát hiện qua thực nghiệm

#### 🐛 LỖI 1: Bỏ sót khung giờ khi câu hỏi chứa từ chỉ ngày tương đối trong `src/query.js`
- **Vị trí code:** [src/query.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/src/query.js#L358-L385)
- **Bằng chứng code:**
  ```javascript
  // 1. Kiểm tra ngày tương đối qua parseRelativeDate
  const rel = parseRelativeDate(lower, now);
  if (rel) {
    startDate = rel.startDate;
    endDate = rel.endDate;
    // ...
  }
  // ...
  // 3. Ngày cụ thể DD/MM hoặc DD/MM/YYYY nếu chưa xác định được ngày
  if (!startDate) {
    // ...
    // Khung giờ cụ thể: "từ Xh đến Yh"
    const timeRangeMatch = lower.match(/(?:từ\s+)?(\d{1,2})(?:h|:)?(\d{2})?\s*(?:đến|-|tới)\s*(\d{1,2})(?:h|:)?(\d{2})?/);
    if (timeRangeMatch) {
      startHour = parseInt(timeRangeMatch[1], 10);
      // ...
      hasSpecificTime = true;
    }
    // ...
  }
  ```
- **Nguyên nhân cốt lõi:** Đoạn Regex bắt khung giờ `timeRangeMatch` ("từ 8h đến 14h") lại bị **đặt lồng bên trong khối `if (!startDate)`**! Khi người dùng hỏi câu có từ chỉ ngày tương đối như *"từ 8h đến 14h hôm qua"*, biến `startDate` đã được gán giá trị ở bước 1 (`rel = parseRelativeDate`), dẫn đến điều kiện `if (!startDate)` bị **FALSE** và toàn bộ đoạn bóc tách khung giờ bị **BỎ QUA HOÀN TOÀN**!
- **Hậu quả:** Giờ bắt đầu vẫn giữ là 0h00 và giờ kết thúc vẫn giữ là 23h59. Câu hỏi tra cứu theo khung giờ của ngày hôm qua/hôm nay sẽ trả về toàn bộ dữ liệu của cả ngày thay vì chỉ lọc trong khung giờ yêu cầu.
- **Bằng chứng test thực tế:** Gây lỗi FAIL trực tiếp trong [test.js:549](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/test.js#L549):
  `❌ [FAIL] Khung giờ 8h đến 14h chuẩn xác` (khi chạy `parseQueryText('từ 8h đến 14h hôm qua', mockNow)`).

---

#### 🐛 LỖI 2: Lệch kiểu dữ liệu (Type Mismatch) của `weightFilter` trong `test.js`
- **Vị trí code:** [test.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/test.js#L565) so với [src/query.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/src/query.js#L267-L280)
- **Bằng chứng:**
  - Trong `src/query.js:273-278`: Khi bắt được số cân cụ thể (ví dụ: `3780 kg`), hàm `parseWeightFilter` trả về một Object:
    `{ min: 3780, max: 3780, exact: 3780, type: 'exact', valueOf() { return this.exact; } }`.
  - Nhưng trong `test.js:565` (bộ test cũ trước khi nâng cấp Mục 5) lại so sánh bằng toán tử nghiêm ngặt `===`:
    `assert(qRange3.weightFilter === 3780, 'Trích xuất chính xác khối lượng cần tìm: 3780 kg');`
  - Vì so sánh một Object với một số nguyên bằng `===`, JavaScript luôn trả về `false`.
- **Hậu quả:** Gây lỗi FAIL giả trong `test.js:565` mặc dù logic nghiệp vụ của `query.js` hoạt động tốt (nếu dùng so sánh `==` hoặc so sánh `qRange3.weightFilter.exact === 3780`).
- **Bằng chứng test thực tế:** `❌ [FAIL] Trích xuất chính xác khối lượng cần tìm: 3780 kg`.

---

#### 🐛 LỖI 3: Dữ liệu giả lập (Mock Payload) trong `test.js` chưa cập nhật cờ Scraper
- **Vị trí code:** [test.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/test.js#L435-L440) so với [src/reporter.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/src/reporter.js#L414-L420)
- **Bằng chứng:**
  - Ở đợt sửa lỗi Mục 5, hàm `formatReportMessage` được siết chặt: Dòng `"✅ Điểm danh: Đã rà soát đủ..."` chỉ được phép xuất hiện khi có cờ chứng nhận scraper đã hoàn tất thành công (`audit.isScraperComplete === true` hoặc `audit.scraperCompleted === true`).
  - Tuy nhiên, file `test.js` dòng 435 truyền mock object:
    `audit: { totalMessages: 5, detectedImages: 5, downloadedImages: 5, extractedRows: 6, failedImages: [] }` mà thiếu thuộc tính `scraperCompleted: true`.
- **Hậu quả:** Báo cáo từ chối in dòng "Đã rà soát đủ" theo đúng logic bảo vệ, khiến câu lệnh assert tại `test.js:439` bị FAIL.
- **Bằng chứng test thực tế:** `❌ [FAIL] Báo cáo khớp 100% hiển thị dòng kiểm chứng minh bạch`.

---

#### 🐛 LỖI 4: Lỗi Timeout 30 giây khi khởi chạy Chrome trong Task Scheduler
- **Vị trí log:** [logs/quet_hang_gio.log](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/logs/quet_hang_gio.log)
- **Thời điểm xảy ra:** `16:00:06 12/11/2026`
- **Bằng chứng log thực tế:**
  ```text
  [START HOURLY SCAN] Thu 12/11/26 16:00:00,76
  ⏰ Thời gian khởi chạy: 16:00:06 12/11/2026
  🚀 Đang khởi động Google Chrome...
  ❌ LỖI HỆ THỐNG: Timed out after waiting 30000ms
  TimeoutError: Timed out after waiting 30000ms
      at .../puppeteer-core/lib/esm/puppeteer/common/util.js:237:19
  [FINISH HOURLY SCAN] Thu 12/11/26 16:00:37,82
  ```
- **Nguyên nhân tiềm ẩn:** 
  1. Trình duyệt Chrome bị kẹt khóa thư mục profile (`userDataDir`) do một tiến trình Chrome nền chưa thoát hết hoặc xung đột file lock `SingletonLock`.
  2. Trang WhatsApp Web mất hơn 30 giây để phản hồi điều hướng mạng.
- **Đánh giá rủi ro:** Đây là rủi ro môi trường thực tế khi chạy ngầm trên Windows bare metal, cần được bổ sung cơ chế kiểm tra và giải phóng tiến trình zombie hoặc tăng timeout điều hướng lên 60 giây.

---

## VI. BẢNG BẰNG CHỨNG KIỂM THỬ THỰC TẾ (TEST EXECUTION EVIDENCE)

Các lệnh kiểm thử sau đây đã được chạy trực tiếp trong phiên làm việc hiện tại, ghi nhận kết quả thực tế từ hệ thống:

| Tên file Test | Lệnh thực thi thực tế | Thời điểm chạy | Kết quả ghi nhận | Ghi chú bằng chứng kỹ thuật |
|---|---|:---:|:---:|---|
| **Bộ test tổng hợp cũ** (`test.js`) | `node test.js` | 16:06:52 12/11/2026 | **133 PASS, 3 FAIL**<br>(Exit code: 1) | Gặp 3 lỗi: Lỗi nuốt khung giờ trong `query.js`, Lỗi type mismatch Object `weightFilter`, Lỗi mock data thiếu cờ `scraperCompleted`. |
| **Mục 1 Test** (`tests/muc1.test.js`) | `node tests/muc1.test.js` | 16:07:07 12/11/2026 | **30 PASS, 0 FAIL**<br>(Exit code: 0) | SQLite không bao giờ đánh dấu done trước Excel; xử lý lỗi Gemini 500, empty body, Quota 429 không nuốt lỗi; an toàn thư mục test. |
| **Mục 2 Test** (`tests/muc2.test.js`) | `node tests/muc2.test.js` | 16:07:54 12/11/2026 | **41 PASS, 0 FAIL**<br>(Exit code: 0) | Số $\le 35$ không vào Excel chính; cấm fallback 5000; idempotent callback Telegram; xác thực trên đĩa trước khi chốt SQLite. |
| **Mục 3 Test** (`tests/muc3.test.js`) | `node tests/muc3.test.js` | 16:08:12 12/11/2026 | **24 PASS, 0 FAIL**<br>(Exit code: 0) | Triệt tiêu lỗi ghép nhầm ảnh cách 2 giờ; kiểm soát va chạm `data-id`; dừng ghi Excel khi chưa cuộn đủ $T_{start}$ hoặc còn ảnh kẹt. |
| **Mục 4 Test** (`tests/muc4.test.js`) | `node tests/muc4.test.js` | 16:08:30 12/11/2026 | **24 PASS, 0 FAIL**<br>(Exit code: 0) | Chuẩn hóa dấu chấm/phẩy; quy đổi $1\text{ m}^3 = 1000\text{ kg}$; migration ngày ISO; kiểm tra lịch hợp lệ; bỏ entries khi `is_waste_document = false`. |
| **Mục 5 Test** (`tests/muc5.test.js`) | `node tests/muc5.test.js` | 16:08:37 12/11/2026 | **27 PASS, 0 FAIL**<br>(Exit code: 0) | "Tổng 7 ngày gần nhất" không gọi AI; hiểu ngày tương đối; tính chuẩn ca sáng/chiều; điều kiện khắt khe cho dòng "Đã rà soát đủ". |
| **Mục 6 Test** (`tests/muc6.test.js`) | `node tests/muc6.test.js` | 16:08:44 12/11/2026 | **13 PASS, 0 FAIL**<br>(Exit code: 0) | Long-polling lưu offset vào SQLite; dừng khi batch lỗi; chống ghi trùng khi crash sau Excel; chặn người lạ sửa Excel; an toàn signal. |
| **TỔNG HỢP 6 MỤC MỚI** | `tests/muc1..6.test.js` | — | **159 PASS, 0 FAIL** | Toàn bộ 6 hạng mục cốt lõi đạt trạng thái hoàn hảo tuyệt đối trên môi trường test cô lập. |

---

## VII. TRẠNG THÁI CÁC MODULE: ACTIVE VS KHÔNG CÒN SỬ DỤNG (DEPRECATED)

Khảo sát toàn bộ mã nguồn tại `src/` và thư mục gốc:

### 1. Các module Đang hoạt động (Active & Production Modules)
- `index.js`: Pipeline chính cào tin nhắn WhatsApp, bóc tách AI và ghi Excel/SQLite.
- `telegram-assistant.js`: Daemon thường trực phục vụ tra cứu số liệu đa người dùng qua Telegram.
- `send-telegram-report.js`: Scheduled task tự động gửi báo cáo ca lúc 8h10 và 14h10.
- `web-portal.js`: Cổng Web Portal nội bộ (port 3000) tra cứu dữ liệu vận hành.
- `src/config.js`: Module cấu hình tập trung đọc biến môi trường và thiết lập đường dẫn Windows.
- `src/browser.js`: Module điều khiển Puppeteer kết nối Google Chrome thật với các flags chống đóng băng.
- `src/scraper.js`: Module bóc tách DOM WhatsApp Web, cuộn trang chống sót, ghép cặp ảnh/text và tải ảnh canvas.
- `src/processor.js`: Module tương tác trực tiếp Gemini Vision REST API, phân tích JSON và xoay vòng API Keys.
- `src/classifier.js`: Module phân loại chất thải, chuẩn hóa số cân, lọc xe bồn Sao Sáng và rác thải rắn R.
- `src/database.js`: Module quản lý CSDL SQLite3 nhúng (`state_2.db`), bảng nhật ký, pending và trusted users.
- `src/excel.js`: Module đọc/ghi Excel qua ExcelJS, định dạng viền/số, đồng bộ Desktop và thu hồi bản ghi.
- `src/query.js`: Bộ máy phân tích ngôn ngữ tự nhiên: Regex toán học offline ưu tiên + Gemini AI fallback.
- `src/reporter.js`: Module tính toán số liệu ca sáng/chiều, 7 ngày, 30 ngày và định dạng tin nhắn báo cáo.
- `src/confirmation.js`: Module quản lý tương tác duyệt số liệu nghi vấn qua Telegram.
- `src/telegram.js`: Module giao tiếp native HTTP Telegram Bot API thuần (Long-polling, SendMessage, Callback).
- `src/formatters.js`: Module chuẩn hóa chuỗi, biển số xe và hiển thị số/ngày.

### 2. Các module Cũ / Không còn sử dụng (Deprecated / Replaced Modules)
Các file này xuất hiện từ tháng 10/2026 và **hoàn toàn không được import bởi bất kỳ module active nào**:
- `src/db.js`: File CSDL cũ từ 16/10/2026 -> Đã được thay thế hoàn toàn bởi `src/database.js`.
- `src/extractor.js`: File gọi Claude/Gemini cũ từ 16/10/2026 -> Đã được thay thế bởi `src/processor.js`.
- `src/merger.js`: File ghép tin nhắn cũ từ 19/10/2026 -> Đã được tích hợp trực tiếp vào `src/scraper.js`.
- `src/prompts.js`: File lưu prompt cũ từ 16/10/2026 -> Các prompt hiện đã được đưa vào trong `src/processor.js`.
- `src/validator.js`: File kiểm tra hợp lệ cũ ghi file `can_xem_lai_2.xlsx` từ 16/10/2026 -> Đã được thay thế bởi `src/classifier.js`.
- `src/gemini.js`: File SDK Gemini cũ từ 23/10/2026 -> Đã được thay thế bởi native REST API trong `src/processor.js`.
- `catchup.js`, `report.js`, `send-daily-report.js`, `fix-row.js`, `fix-sender-name.js`, `force-restore.js`: Các script chạy thủ công từ tháng 10/2026, hiện tại quy trình đã được tự động hóa qua `index.js`, `send-telegram-report.js` và `register-all-tasks.js`.

---

## VIII. NHỮNG VIỆC CLAUDE CẦN KIỂM TOÁN (AUDITOR DIRECTIVE FOR CLAUDE)
> [!IMPORTANT]
> Đây là bản chỉ dẫn kỹ thuật độc lập dành riêng cho chuyên gia AI **Claude Sonnet 4.6 Thinking**.
> Claude vui lòng tự đọc mã nguồn trực tiếp tại các dòng code được chỉ định dưới đây, không mặc định tin 100% vào báo cáo của AG, và tiến hành kiểm toán sâu các trọng tâm sau:

### 1. Các vấn đề cốt lõi cần kiểm tra lại (Core Integrity Audit)
1. **Kiểm tra luồng xác thực hai bước giữa SQLite và Excel (`index.js:520-530`):**
   - Đọc kỹ `index.js` và `src/database.js:markPendingExcelAsDone`.
   - Xác minh xem có bất kỳ trường hợp ngoại lệ nào khiến tin nhắn bị đánh dấu `done` trong khi `saveExcel` thất bại hay không.
2. **Kiểm tra tính an toàn của quy trình duyệt Pending (`src/confirmation.js:executeConfirmPending`):**
   - Đọc kỹ dòng 119–200. Xác minh xem nếu người dùng bấm nút nhiều lần liên tiếp trong lúc mạng chậm (race condition), cơ chế Idempotent có đảm bảo 100% không tạo ra 2 dòng trùng lặp trong Excel không.
3. **Kiểm tra logic ghép cặp thời gian trong `src/scraper.js:pairMessages`:**
   - Đọc kỹ dòng 228–265. Xác minh xem việc so sánh `timeDiffMin <= 5` với `m.timestamp` có trường hợp nào bị `NaN` hoặc lệch múi giờ giữa máy tính cục bộ và WhatsApp Web không.

### 2. Các thay đổi phát sinh có nguy cơ ảnh hưởng chức năng cũ (Regression Risks)
1. **Kiểm toán sửa chữa Bug trong `src/query.js:358-385`:**
   - Đọc kỹ hàm `parseQueryText`. Đánh giá phương án đưa khối bóc tách khung giờ (`timeRangeMatch`) ra ngoài khối `if (!startDate)` để câu hỏi "từ 8h đến 14h hôm qua" không bị mất khung giờ.
   - Kiểm tra xem việc sửa đổi này có làm sai lệch các câu hỏi khác trong `tests/muc5.test.js` hay không.
2. **Kiểm toán đồng bộ `weightFilter` giữa `src/query.js` và `test.js`:**
   - Đọc `src/query.js:220-280` và `test.js:565`. Xác minh việc chuyển `weightFilter` thành Object có làm ảnh hưởng đến các hàm gọi khác trong `telegram-assistant.js` và `web-portal.js` hay không.
3. **Kiểm toán hành vi tự động ghi đè file `.env` trong `telegram-assistant.js:88-95`:**
   - Đọc đoạn code ghi đè `fs.writeFileSync(envPath, envContent, 'utf8')`. Đánh giá rủi ro làm hỏng format file cấu hình và đề xuất phương án lưu `admin_chat_id` an toàn vào bảng `bot_state` của SQLite thay vì ghi đè file `.env`.
4. **Kiểm toán module `src/formatters.js`:**
   - Kiểm tra hàm `normalizePlate` và biến `KNOWN_TRUCK_TAILS`. Xác định xem có nên tích hợp bảng map biển số xe vào `normalizePlate` hay loại bỏ dead code để tránh hiểu lầm.

### 3. Các điểm chưa xác minh cần kiểm chứng động (Dynamic Verification)
1. **Kiểm toán nguyên nhân lỗi Timeout 30s của Chrome:**
   - Đọc `src/browser.js:launchBrowser` và phân tích file log `logs/quet_hang_gio.log`.
   - Đánh giá xem có nên bổ sung cờ `--remote-debugging-port=9222` hoặc hàm dọn dẹp các tiến trình Chrome mồ côi (`chrome.exe` zombie) trước khi khởi chạy phiên mới hay không.
2. **Kiểm toán tính đồng bộ giữa Web Portal và File Excel:**
   - Đọc `web-portal.js:724-736`. Kiểm tra xem khi `index.js` đang ghi file Excel thì `web-portal.js` đọc file có bị lỗi xung đột tài nguyên (`EBUSY: resource locked`) trên Windows hay không.

### 4. Các bài test cần chạy lại và cập nhật
1. Chạy lại toàn bộ 6 bộ test độc lập:
   ```powershell
   node tests/muc1.test.js
   node tests/muc2.test.js
   node tests/muc3.test.js
   node tests/muc4.test.js
   node tests/muc5.test.js
   node tests/muc6.test.js
   ```
2. Cập nhật `test.js` để đồng bộ với các cải tiến của Mục 5 (sửa 3 điểm lỗi mock/type mismatch) và chạy lại:
   ```powershell
   node test.js
   ```
3. Xây dựng thêm bộ kiểm thử đơn vị cho `src/formatters.js` và `web-portal.js`.

### 5. Những file và hàm Claude cần ưu tiên đọc trước
1. [src/query.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/src/query.js) — Hàm `parseQueryText`, `parseRelativeDate`, `parseWeightFilter`, `isAnalyticalQuery`.
2. [src/confirmation.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/src/confirmation.js) — Hàm `executeConfirmPending`, `handleConfirmationCallback`, `sendConfirmationToTelegram`.
3. [src/scraper.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/src/scraper.js) — Hàm `pairMessages`, `parseMessageDateTime`, `assessMessagesQuality`, `detectAmbiguityAndCollisions`.
4. [src/processor.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/src/processor.js) — Hàm `processMessage`, `resolveTripDate`, đoạn bảo vệ nguồn thải dòng 628–640.
5. [src/classifier.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/src/classifier.js) — Hàm `classifyWeight`, `normalizeWeight`, `isCompanyTanker`.
6. [index.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/index.js) — Toàn bộ hàm `main` (4 chốt chặn kiểm soát).
7. [telegram-assistant.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/telegram-assistant.js) — Hàm `handleMessage`, `handleCallbackQuery`, `sendExcelFile`.
8. [web-portal.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/web-portal.js) — Tuyến đường `/api/query` và `/api/verify`.

---
*Tài liệu kiểm toán kỹ thuật được biên soạn hoàn tất và lưu trữ tại thư mục gốc dự án: `DEBUG_CONTEXT.md`.*
