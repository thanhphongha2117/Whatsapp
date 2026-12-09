# KẾ HOẠCH SỬA LỖI VÀ TỐI ƯU HÓA HỆ THỐNG WHATSAPP1 (BẢN HIỆU CHỈNH KỸ THUẬT VÒNG CUỐI)

> **Dự án:** `whatsapp1` — Tự động hóa xử lý chứng từ chất thải (Sao Sáng Bắc Ninh)  
> **Thời điểm lập hồ sơ:** 13/11/2026 (Hiệu chỉnh lần cuối trước khi phê duyệt triển khai)  
> **Chế độ thực thi:** `PLAN REFINEMENT ONLY` — **TUYỆT ĐỐI KHÔNG SỬA SOURCE CODE HOẶC CHẠY TEST**  
> **Tài liệu căn cứ:** `DEBUG_CONTEXT.md`, `PROJECT_WHATSAPP1_TECHNICAL_AUDIT.md`, `BAO_CAO_KIEM_TOAN_WHATSAPP1.md` (Claude Sonnet 4.6), `KE_HOACH_SUA_LOI_WHATSAPP1.md` (Rà soát Vòng 2), mã nguồn `puppeteer-core`, mã nguồn hệ thống và log vận hành thực tế tại workspace.

---

## I. TỔNG QUAN PHÂN BIỆT 4 MỨC ĐỘ THÔNG TIN

Để đảm bảo tính minh bạch và độ tin cậy kỹ thuật tuyệt đối, mọi nội dung trong tài liệu này được phân định nghiêm ngặt theo 4 mức độ:
1. **[ĐÃ XÁC MINH BẰNG SOURCE/LOG]:** Các sự kiện, lỗi, cấu trúc file, hành vi mã nguồn đã được chứng minh trực tiếp qua code, log và lệnh hệ thống thực tế.
2. **[THIẾT KẾ ĐỀ XUẤT]:** Các giải pháp kiến trúc, thuật toán, câu lệnh SQL và quy trình kỹ thuật mới được xây dựng để xử lý dứt điểm vấn đề.
3. **[GIẢ THUYẾT CHƯA KIỂM CHỨNG]:** Các nhận định có cơ sở nhưng chưa đủ bằng chứng thực nghiệm trực tiếp tại môi trường production.
4. **[ĐIỀU KIỆN KIỂM TRA SAU TRIỂN KHAI]:** Các bước kiểm chứng bắt buộc phải thực hiện trong quá trình vận hành sau khi được phê duyệt chạy code.

---

## II. BẢNG TỔNG HỢP LỖI VÀ THỨ TỰ ƯU TIÊN TRIỂN KHAI (5 ĐỢT)

| Mã | Tên vấn đề | Vị trí mã nguồn | Phân loại | Mức độ ưu tiên | Đợt |
|:---:|---|---|:---:|:---:|:---:|
| **P0-1** | Nguy cơ script import cũ đè hỏng Excel Desktop | `scripts/import_external.js:5, 352` | [ĐÃ XÁC MINH BẰNG SOURCE] | 🔴 Khẩn cấp | **Đợt 1** |
| **P0-2** | Chrome Launch Timeout 30s gián đoạn ca quét | `src/browser.js:35, 37-57`, `logs/quet_hang_gio.log` | [ĐÃ XÁC MINH BẰNG SOURCE/LOG] | 🔴 Khẩn cấp | **Đợt 2** |
| **P1-1** | Nuốt khung giờ khi có từ chỉ ngày tương đối | `src/query.js:358-385` | [ĐÃ XÁC MINH BẰNG SOURCE] | 🔴 Cao | **Đợt 3** |
| **P1-2** | Regex double-escaped vô hiệu hóa nhánh lọc xe | `src/confirmation.js:374-375` | [ĐÃ XÁC MINH BẰNG SOURCE] | 🟡 Trung bình | **Đợt 3** |
| **P1-3** | Concurrency, Single-Writer Lock & Atomic Claim SQLite-Excel | `src/confirmation.js`, `src/database.js`, `src/excel.js`, `index.js` | [ĐÃ XÁC MINH BẰNG SOURCE] | 🔴 Cao | **Đợt 4** |
| **P2-1** | Lỗ hổng tự cấp Admin và rủi ro ghi đè `.env` | `telegram-assistant.js:79-96` | [ĐÃ XÁC MINH BẰNG SOURCE] | 🟡 Trung bình | **Đợt 4** |
| **P3-1** | Test Assertion sai kiểu dữ liệu `weightFilter` | `test.js:565` | [ĐÃ XÁC MINH BẰNG SOURCE] | 🟢 Thấp | **Đợt 5** |
| **P3-2** | Mock audit thiếu cờ kiểm soát của reporter mới | `test.js:431-437` | [ĐÃ XÁC MINH BẰNG SOURCE] | 🟢 Thấp | **Đợt 5** |
| **P3-3** | Rủi ro khóa file `EBUSY` khi Web Portal đọc trùng bot lưu | `web-portal.js:726-730` | [GIẢ THUYẾT CHƯA KIỂM CHỨNG] | 🟢 Thấp | **Đợt 5** |
| **P3-4** | Dead code `KNOWN_TRUCK_TAILS` | `src/formatters.js:156-175` | [ĐÃ XÁC MINH BẰNG SOURCE] | 🟢 Thấp | **Đợt 5** |

---

## III. HIỆU CHỈNH 6 YÊU CẦU KỸ THUẬT TRỌNG TÂM

---

### 1. HOÀN THIỆN TÍNH AN TOÀN CỦA SINGLE-WRITER LOCK VÀ TIẾN TRÌNH TREO

#### A. [ĐÃ XÁC MINH BẰNG SOURCE] Phân biệt SQLite Claim Token và Excel Writer Lock
- **SQLite Claim Token (`claim_token`):** Là token logic trong CSDL `state_2.db` để kiểm soát quyền xử lý trạng thái nghiệp vụ của bản ghi pending giữa các luồng Node.js. **SQLite Token không thể tự bảo vệ được file Excel vật lý trên đĩa**, vì tiến trình Scraper (`index.js`) hoặc các luồng khác không kiểm tra token này khi ghi Excel.
- **Excel Writer Lock (`.excel.lock`):** Là khóa tài nguyên tệp liên tiến trình (Inter-Process File Lock) ở mức hệ điều hành Windows, có nhiệm vụ bắt buộc mọi tiến trình (cả Scraper và Telegram Bot) phải tuần tự hóa khi đọc/sửa/ghi file [data/Theo_doi_nuoc_thai_ve.xlsx](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/data/Theo_doi_nuoc_thai_ve.xlsx).
- **Thừa nhận giới hạn kiến trúc:** Không thể cam kết "Exactly-Once" tuyệt đối ở tầng vật lý giữa 2 hệ thống độc lập (SQLite và Excel) khi không có 2PC. Hệ thống cam kết: **At-Least-Once Execution kết hợp Idempotent Deduplication**, đảm bảo ở góc độ nghiệp vụ: **Không bao giờ xuất hiện dòng trùng lặp trên file Excel sản xuất**.

#### B. [THIẾT KẾ ĐỀ XUẤT] Cơ chế Thu hồi Lock Nguyên tử (Atomic Lock Reclamation) & Fail-Closed
Bác bỏ phương án đọc PID rồi xóa file thông thường vì có race window giữa `unlink` và `openSync`. Thiết kế cơ chế khóa thư mục nguyên tử trên Windows NTFS (`data/.excel_lockdir`):

```
[Tiến trình B muốn lấy Excel Lock]
           │
           ▼
[Thực hiện fs.mkdirSync('data/.excel_lockdir')]
           │
           ├─ Thành công ───> [CHIẾM LOCK THÀNH CÔNG]
           │                  Ghi file 'metadata.json' bên trong: { pid, processStartTime, lockToken }
           │
           └─ Lỗi EEXIST ───> [LOCK ĐANG BỊ CHIẾM BỞI TIẾN TRÌNH A]
                                   │
                                   ▼
                    [Thẩm định tính sống còn của Tiến trình A]
                                   │
                                   ├─ 1. process.kill(A.pid, 0) ném ESRCH (PID không tồn tại)
                                   │     HOẶC CreationDate của PID trên Windows > A.processStartTime
                                   │     (Chứng minh 100%: PID cũ đã chết, PID hiện tại bị tái sử dụng)
                                   │     │
                                   │     ▼
                                   │  [Thu hồi Lock Nguyên tử (Atomic Eviction)]:
                                   │  Đổi tên 'data/.excel_lockdir' thành 'data/.excel_lockdir.reclaim.<UUID_B>'
                                   │     │
                                   │     ├─ renameSync THÀNH CÔNG ──> Chỉ DUY NHẤT B thắng quyền thu hồi!
                                   │     │                            B xóa thư mục reclaim, tạo lại lockdir.
                                   │     └─ renameSync THẤT BẠI ────> C đã đổi tên trước B -> B rút lui.
                                   │
                                   └─ 2. A.pid vẫn đang sống (node.exe)
                                         HOẶC metadata.json bị lỗi/corrupt/không đọc được
                                         HOẶC không chắc chắn trạng thái
                                         │
                                         ▼
                                      [FAIL-CLOSED: GIỮ LOCK VÀ BÁO LỖI]
                                      Tuyệt đối KHÔNG xóa lock! Chờ tối đa 10s (retry mỗi 1s).
                                      Nếu vẫn bị chiếm -> Ném ExcelLockedError, hủy thao tác ghi!
```

##### 1. Xử lý Trùng lặp Thu hồi (B và C cùng muốn thu hồi lock của A):
- Thay vì xóa lock (`unlink`), tiến trình B thực hiện `fs.renameSync(lockDir, lockDir + '.reclaiming.' + tokenB)`.
- Trên Windows NTFS, thao tác `renameSync` trên thư mục là **nguyên tử ở cấp độ Kernel**. Chỉ có duy nhất một tiến trình (B hoặc C) đổi tên thành công. Tiến trình còn lại sẽ nhận lỗi `ENOENT` và lập tức nhận biết mình đã thua lượt thu hồi, rút lui an toàn.

##### 2. Xử lý Tái sử dụng PID (PID Reuse) trên Windows:
- File `metadata.json` lưu: `pid`, `processStartTime` (thời điểm khởi động chính xác đến mili-giây dạng ISO), `lockToken`.
- Khi kiểm tra:
  - Nếu `process.kill(pid, 0)` thành công, hệ thống truy vấn thời điểm khởi động thực tế của tiến trình đó trên Windows (qua CIM/WMI `Win32_Process.CreationDate`).
  - Nếu `CreationDate` của tiến trình đang chạy **lớn hơn** `processStartTime` trong lockfile $\rightarrow$ Chứng minh tiến trình ban đầu đã chết và Windows đã cấp lại PID đó cho một ứng dụng khác $\rightarrow$ Xác nhận chủ cũ đã chết, an toàn để thu hồi.
  - Nếu `CreationDate` khớp $\rightarrow$ Tiến trình Node cũ vẫn đang sống (dù bị treo) $\rightarrow$ **Giữ lock, không được thu hồi**.

##### 3. Xử lý Tệp Lock bị Hỏng (Corrupt JSON / Ghi dở):
- Nếu `metadata.json` không parse được: **Áp dụng nguyên tắc Fail-Closed**. Không tự ý xóa thư mục lock. Hệ thống ghi log cảnh báo nghiêm trọng `CRITICAL_CORRUPT_LOCK` để quản trị viên can thiệp thủ công, bảo vệ an toàn dữ liệu.

##### 4. Bảo vệ Tệp Excel khi Tiến trình Chết giữa lúc ExcelJS đang ghi (Staged Atomic Write):
- Để ngăn ngừa trường hợp tiến trình bị sập nguồn/kill đúng lúc ExcelJS đang ghi dở khiến file `.xlsx` bị hỏng cấu trúc (corrupt ZIP):
  - **Quy trình Staged Write:** ExcelJS luôn ghi ra tệp tạm cùng thư mục:
    `data/Theo_doi_nuoc_thai_ve.xlsx.tmp.<lockToken>`.
  - Chỉ khi ExcelJS hoàn tất 100% không có lỗi, tiến trình mới thực hiện tráo đổi nguyên tử sang file chính:
    `fs.copyFileSync(stagingPath, productionPath)` rồi xóa `stagingPath`.
  - Nếu tiến trình chết giữa chừng, tệp sản xuất chính `Theo_doi_nuoc_thai_ve.xlsx` **hoàn toàn nguyên vẹn**. Tệp tạm mồ côi sẽ được dọn dẹp ở phiên kế tiếp.

##### 5. Ngăn chặn Tiến trình Cũ tiếp tục ghi sau khi bị Mất Quyền (Lease / Lock Invalidation):
- Khi tiến trình A tỉnh dậy sau khi treo:
  - Trước khi thực hiện copy tệp staging sang tệp sản xuất, Tiến trình A bắt buộc kiểm tra lại quyền sở hữu:
    Đọc `metadata.json` bên trong thư mục lock.
  - Nếu `lockToken !== tokenA` (đã bị thu hồi hoặc thuộc về tiến trình khác):
    Tiến trình A lập tức xóa bỏ file staging của mình, ném lỗi `LockLostError` và **tuyệt đối không chạm vào file Excel sản xuất**.

---

### 2. KIẾN TRÚC KHÓA LỒNG NHAU (NESTED LOCK ARCHITECTURE) VÀ CÁC ĐƯỜNG GHI

#### A. [ĐÃ XÁC MINH BẰNG SOURCE] Rà soát 9 Đường Ghi Excel trong Toàn bộ Dự án

| STT | File & Dòng mã nguồn | Hàm thực hiện ghi | Tiến trình gọi | Hành động ghi | Hiện có Lock? | Phạm vi sửa Đợt 4 |
|:---:|---|---|---|---|:---:|:---:|
| **1** | `src/excel.js:314` | `saveExcel` | `index.js`, `confirmation.js` | Ghi trực tiếp ra file Excel chính qua ExcelJS | **CHƯA** | **CÓ (Đã mở rộng)** |
| **2** | `src/excel.js:346` | `syncDesktopExcel` | `saveExcel` (tự động gọi) | Copy file chính sang `Desktop\Theo_doi_nuoc_thai_ve.xlsx` | **CHƯA** | **CÓ (Đã mở rộng)** |
| **3** | `index.js:525` | `main` $\rightarrow$ `saveExcel` | `node index.js` (Task Scheduler) | Lưu danh sách chuyến mới cào được vào Excel | **CHƯA** | **CÓ (Đã mở rộng)** |
| **4** | `index.js:177` | `revokeRecordInExcel` | `node index.js` (Scraper) | Gạch đỏ chuyến bị thu hồi (gọi `saveExcel` dòng 454) | **CHƯA** | **CÓ (Đã mở rộng)** |
| **5** | `src/confirmation.js:206` | `executeConfirmPending` | `node telegram-assistant.js` | Ghi nhận chuyến sau duyệt (gọi `saveExcel`) | **CHƯA** | **CÓ** |
| **6** | `src/confirmation.js:433` | `updateRecordInExcel` | `node telegram-assistant.js` | Sửa số liệu trực tiếp (gọi `saveExcel` dòng 646) | **CHƯA** | **CÓ** |
| **7** | `src/excel.js:87` | `initExcel` | `index.js`, `confirmation.js` | Tạo file trắng ban đầu nếu chưa tồn tại | **CHƯA** | **CÓ (Đã mở rộng)** |
| **8** | `scripts/rebuild_excel.js:367, 373` | `rebuild` | Thủ công (Admin CLI) | Tái tạo toàn bộ file từ SQLite (chạy bảo trì) | **CHƯA** | Không (Chạy offline) |
| **9** | `scripts/import_external.js:348, 354` | `run` | Đã cách ly Đợt 1 | Ghi đè file Desktop (Đã bị vô hiệu hóa Đợt 1) | Không | Đã xử lý ở Đợt 1 |

#### B. [THIẾT KẾ ĐỀ XUẤT] Kiến trúc Khóa Thống nhất Tránh Deadlock
Thiết kế mô hình **Top-Level Lock Owner kết hợp Lock Context (`lockContext`)**:

```
[Caller ngoài cùng: executeConfirmPending / main index.js / rebuild_excel]
           │
           ▼
[withExcelLock(excelPath, async (lockContext) => { ... })]
Khóa độc quyền cấp Inter-Process được chiếm tại đây
           │
           ├─ 1. findRecordInExcel(..., { lockContext }) ──> Đọc an toàn trong vùng khóa
           │
           ├─ 2. appendRecords / revokeRecord / updateRecord
           │
           ├─ 3. saveExcel(workbook, excelPath, { lockContext })
           │     ├─ Nhận diện caller ĐÃ GIỮ LOCK qua lockContext
           │     ├─ KHÔNG xin lock lần 2 (Tránh hoàn toàn Deadlock)
           │     ├─ Ghi tệp staging an toàn
           │     ├─ Tráo đổi nguyên tử sang productionPath
           │     └─ syncDesktopExcel(excelPath, { lockContext }) ──> NẰM TRONG VÙNG KHÓA
           │
           └─ [finally]: Lock tự động được nhả an toàn khi caller kết thúc hoặc gặp lỗi
```

##### 1. Phân định Trách nhiệm Khóa rõ ràng:
- **Hàm chịu trách nhiệm lấy và nhả lock:** `withExcelLock(filePath, actionFn)`. Khóa được lấy trước khi đọc/sửa và được nhả trong khối `finally`.
- **Các hàm chỉ chạy trong vùng khóa (Internal Protected Functions):**
  `saveExcel`, `revokeRecordInExcel`, `updateRecordInExcel`, `initExcel`, `syncDesktopExcel` đều nhận tham số tùy chọn `{ lockContext }`.
  - Nếu đã có `lockContext`: Thực thi trực tiếp logic I/O, **tuyệt đối không xin lock lần 2**.
  - Nếu không có `lockContext` (được gọi lẻ độc lập): Hàm tự động bọc lời gọi của mình vào `withExcelLock`.
- **`syncDesktopExcel` bắt buộc nằm TRONG vùng khóa:** Thao tác sao chép ra Desktop phải hoàn tất trước khi nhả lock để đảm bảo file Desktop luôn phản ánh đồng bộ 100% với file sản xuất, không bị chen ngang.
- **Xử lý `initExcel` khi 2 tiến trình cùng thấy file chưa tồn tại (Double-Checked Locking):**
  Trong `withExcelLock`: Sau khi chiếm lock, hàm kiểm tra lại `fs.existsSync(filePath)` lần thứ hai. Tiến trình 1 thấy chưa có $\rightarrow$ tạo file và lưu. Tiến trình 2 vào sau thấy file đã được tạo $\rightarrow$ bỏ qua bước tạo, đọc file đã có. Triệt tiêu hoàn toàn race condition tạo file.
- **Ngăn chặn `scripts/rebuild_excel.js` chạy đồng thời với bot sản xuất:**
  Kịch bản `rebuild_excel.js` bắt buộc phải bọc thao tác ghi trong `withExcelLock`. Nếu bot đang chạy và giữ lock, kịch bản lập tức dừng và in thông báo: `"⚠️ Bảng tính đang được sử dụng bởi hệ thống bot tự động. Dừng thao tác rebuild để tránh xung đột!"`

---

### 3. HOÀN THIỆN ATOMIC CLAIM VÀ PHÂN TÍCH ĐIỂM CRASH TỪNG BƯỚC

#### A. [THIẾT KẾ ĐỀ XUẤT] Câu lệnh SQL Atomic Claim Gộp Intent Trong 1 Transaction
Mọi thao tác Claim và lưu Intent phải nằm trong đúng một câu lệnh `UPDATE` nguyên tử (hoặc transaction SQLite):

```sql
UPDATE pending_confirmations
SET status = 'processing',
    claim_token = ?,
    claimed_at = CURRENT_TIMESTAMP,
    claim_heartbeat = CURRENT_TIMESTAMP,
    intent_status = ?,
    intent_weight = ?,
    intent_note = ?
WHERE id = ?
  AND status IN ('pending', 'waiting_input');
```

##### Các ràng buộc hợp lệ bắt buộc:
1. `intent_status`: Chỉ được phép nhận một trong 3 giá trị: `'approved'`, `'rejected'`, `'custom'`.
2. `intent_weight`: Phải là số nguyên dương hợp lệ ($>0$ và $\le 45000$). Bác bỏ nếu là NaN hoặc $\le 0$.
3. Kiểm tra số dòng thay đổi: Bắt buộc `info.changes === 1`. Nếu `changes === 0` $\rightarrow$ Thất bại, dừng lại ngay.

#### B. [THIẾT KẾ ĐỀ XUẤT] Bảng Phân Tích Điểm Crash Từng Bước và Kịch Bản Phục Hồi

| Bước thực thi | Hành động kỹ thuật | Điểm Crash xảy ra | Trạng thái Hệ thống lúc Crash | Cơ chế Phục hồi & Kết quả nghiệp vụ |
|:---:|---|:---:|---|---|
| **B1** | Bắt đầu Claim & lưu Intent | Crash TRƯỚC khi chạy UPDATE SQL | SQLite: `pending`<br>Excel: Chưa có dòng | **Hoàn toàn an toàn:** Yêu cầu vẫn ở `pending`. Người quản lý có thể bấm duyệt lại bình thường. |
| **B2** | Đã Claim thành công, chuẩn bị xin Excel Lock | Crash SAU B1 nhưng TRƯỚC khi xin lock | SQLite: `processing` (có đầy đủ `intent_*`)<br>Excel: Chưa có dòng | **Phục hồi sau 5 phút:** Recovery worker xin Excel Lock $\rightarrow$ kiểm tra Cột 12 thấy chưa có `msg_id` $\rightarrow$ UPDATE SQLite an toàn về `pending` (vì `claim_token` khớp và heartbeat $>300$s). |
| **B3** | Đang giữ Excel Lock, ExcelJS đang ghi file staging | Crash trong lúc ghi file staging | SQLite: `processing`<br>Excel: File chính chưa bị sửa, file `.tmp` ghi dở | **Phục hồi Staged:** File chính không bị hỏng. File `.tmp` mồ côi. Recovery worker kiểm tra Cột 12 file chính thấy chưa có $\rightarrow$ hoàn trả về `pending`. |
| **B4** | Excel chính đã ghi xong, chưa kịp finalize SQLite | Crash NGAY SAU khi tráo đổi file Excel chính | SQLite: `processing`<br>Excel: **ĐÃ CÓ dòng mới ở Cột 12** | **Phục hồi Idempotent:** Recovery worker lấy Excel Lock $\rightarrow$ kiểm tra Cột 12 thấy `msg_id` **ĐÃ TỒN TẠI** và khối lượng khớp `intent_weight` $\rightarrow$ **UPDATE SQLite sang `intent_status`**, xóa claim. **Không ghi trùng Excel!** |
| **B5** | Finalize SQLite thành công, chưa gửi xong Telegram | Crash sau khi SQLite UPDATE xong | SQLite: `approved`/`rejected`/`custom`<br>Excel: Đã có dòng | **An toàn dữ liệu:** Dữ liệu đã nhất quán 100% giữa DB và Excel. Quản lý có thể xem lại kết quả qua lệnh tra cứu Telegram. |

##### Quy tắc An toàn khi Recovery Worker kiểm tra Excel:
- **Nếu không đọc được Excel (file bận, I/O error):** **TUYỆT ĐỐI KHÔNG hoàn trả claim về `pending`**. Giữ nguyên trạng thái `processing` và ghi log cảnh báo để tránh việc hoàn trả nhầm khi dòng thực ra đã được ghi.
- **Nếu Cột 12 Excel chưa có `msg_id`:** Chỉ hoàn trả về `pending` khi thỏa mãn đồng thời: `status = 'processing'` VÀ đúng `claim_token` VÀ `(now - claim_heartbeat) > 300` giây.

---

### 4. HOÀN THIỆN QUY TRÌNH XỬ LÝ XUNG ĐỘT (`conflict_mismatch`)

Khi phát hiện `msg_id` đã có trên Cột 12 của Excel nhưng khối lượng trên đĩa lệch với `intent_weight` của yêu cầu duyệt:

#### A. [THIẾT KẾ ĐỀ XUẤT] Kiểm soát Phân quyền & Chống Bấm đúp
1. **Kiểm tra quyền Admin phía Server:** Khi nhận callback xử lý xung đột, `telegram-assistant.js` bắt buộc gọi `isTrustedUser(db, chatId)` và kiểm tra `role === 'admin'`. Người dùng thường bị từ chối tuyệt đối.
2. **Chống Replay & Callback cũ:** Kiểm tra trạng thái bản ghi trong SQLite: Bắt buộc `status === 'conflict_mismatch'`. Nếu đã được xử lý bởi admin khác hoặc bấm đúp $\rightarrow$ Bỏ qua ngay lập tức.

#### B. [THIẾT KẾ ĐỀ XUẤT] Luồng Thực Thi 3 Lựa chọn của Quản trị viên
Mọi lựa chọn đều phải thực thi bên trong `withExcelLock` và có Audit Log:

```
[Quản trị viên chọn 1 trong 3 nút trên Telegram]
                          │
                          ▼
             [withExcelLock(excelPath)]
                          │
  ┌───────────────────────┼────────────────────────┐
  ▼                       ▼                        ▼
[Nút 1: Giữ số Excel]   [Nút 2: Ghi đè bằng số duyệt] [Nút 3: Hủy bỏ]
  │                       │                        │
  ├─ Không sửa Excel      ├─ Đọc lại Excel         ├─ Không sửa Excel
  ├─ Đọc số cân Excel     ├─ updateRecordInExcel   ├─ SQLite: status='rejected'
  ├─ SQLite: resolved_wt  │  sửa đúng dòng msg_id  └─ Ghi Audit Log
  │  = số cân Excel       ├─ Xác thực lại trên đĩa
  ├─ status = 'custom'    ├─ SQLite: resolved_wt
  └─ Ghi Audit Log        │  = intent_weight
                          ├─ status = intent_status
                          └─ Ghi Audit Log
```

##### Yêu cầu Bắt buộc về Tính toàn vẹn:
- **Không bao giờ đóng case SQLite nếu Excel thất bại:** Ở Lựa chọn 2, nếu `updateRecordInExcel` hoặc `saveExcel` ném lỗi, khối `catch` giữ nguyên trạng thái `conflict_mismatch` trong SQLite, báo lỗi lên Telegram, **tuyệt đối không cập nhật SQLite sang thành công**.
- **Audit Log Đầy đủ:** Lưu vào bảng `audit_logs` trong SQLite gồm: `actor_chat_id`, `actor_name`, `action_time`, `msg_id`, `field_name: 'weight'`, `old_value`, `new_value`, `reason: 'Admin resolved conflict_mismatch'`.

---

### 5. XÁC MINH THỰC TẾ CỘT MSG ID TRONG EXCEL SẢN XUẤT

#### A. [ĐÃ XÁC MINH BẰNG SOURCE CODE]
- Mã nguồn `src/excel.js:25`: Khai báo `{ header: 'Msg ID (dedup)', key: 'msgId', width: 22, hidden: true }`.
- Dòng 203–204: Tự động dò tìm cột có tiêu đề `msg id` hoặc `id`; nếu không thấy thì mặc định là Cột 12.

#### B. [CHƯA XÁC MINH TRÊN TOÀN BỘ 1.261 DÒNG DỮ LIỆU LỊCH SỬ CỦA PRODUCTION]
- **Hiện trạng thực tế:** File sản xuất [data/Theo_doi_nuoc_thai_ve.xlsx](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/data/Theo_doi_nuoc_thai_ve.xlsx) chứa hơn 1.200 dòng được tích lũy từ nhiều giai đoạn (bao gồm các chuyến nhập từ file ngoài của Phòng KD trong tháng 10/2026).
- **Điểm chưa thể xác minh:** Chưa thể khẳng định 100% các dòng lịch sử cũ đều có chứa `msg_id` hợp lệ ở Cột L, vì các script nhập dữ liệu cũ không có thuộc tính `msgId`.
- **Rủi ro:** Nếu một dòng cũ không có `msg_id`, việc đối soát theo `msg_id` sẽ không tìm thấy dòng đó.
- **Giải pháp Phòng vệ [THIẾT KẾ ĐỀ XUẤT]:**
  - Đối với các chứng từ **mới** (phát sinh qua bot WhatsApp): 100% đều có `msgId` từ WhatsApp, việc đối soát Cột 12 hoạt động hoàn hảo.
  - Đối với các dòng **lịch sử cũ thiếu `msg_id`**: Hàm `findRecordInExcel` có cơ chế fallback tìm kiếm theo bộ 3 `(tripDate, plateNumber, weight)` để đối chiếu, tránh ghi đè nhầm.
  - **Quy trình Kiểm chứng Read-Only Staging (Bắt buộc trước Đợt 4):**
    Trước khi triển khai Đợt 4, tạo một bản sao chỉ đọc (read-only snapshot) của file Excel ra thư mục tạm. Chạy một script kiểm toán tĩnh chỉ đọc để thống kê: Bao nhiêu dòng có `msg_id`, bao nhiêu dòng thiếu, có dòng nào bị trùng `msg_id` không. Báo cáo minh bạch kết quả trước khi bật cơ chế lock.

---

### 6. KIỂM TRA LẠI TIÊU CHÍ KHỞI CHẠY CHROME

#### A. [THIẾT KẾ ĐỀ XUẤT] Tách bạch 4 Giai đoạn Khởi chạy & Vận hành

| Giai đoạn | Thao tác Kỹ thuật | Trách nhiệm Module | Kỳ vọng Thời gian (Quan sát sau triển khai) | Rủi ro Tiềm ẩn |
|:---:|---|---|:---:|---|
| **G1** | `puppeteer.launch()` | Spawn Chrome & kết nối CDP WebSocket | 2 – 5 giây (Timeout đặt: 60s) | Nghẽn I/O cold-start trên Windows |
| **G2** | Tạo Target Trang | `browser.pages()` hoặc `browser.newPage()` | 0.5 – 1 giây | Context render chưa sẵn sàng |
| **G3** | Điều hướng trang web | `page.goto('https://web.whatsapp.com')` | 5 – 15 giây (Timeout đặt: 60s) | Mạng chập chờn, WhatsApp Web tải chậm |
| **G4** | DOM WhatsApp sẵn sàng | `waitForSelector('#pane-side')` & giải mã khóa | 10 – 25 giây (Cold start chờ 15s) | Session bị đăng xuất cần quét mã QR |

> [!NOTE]
> Khởi chạy thành công (G1) **chỉ là điều kiện cần**. Ca quét chỉ được coi là thành công khi hoàn tất toàn bộ chu trình từ G1 đến G4 và nạp xong tin nhắn. Mốc "dưới 15 giây" chỉ là **chỉ số quan sát tham chiếu**, không phải cam kết cấu hình.

#### B. [ĐÁNH GIÁ KỸ THUẬT] Việc bỏ `--no-startup-window` có làm hiện cửa sổ Chrome không?
- **Phân tích:** Cờ `--no-startup-window` ngăn tạo cửa sổ ban đầu. Khi bỏ cờ này, Chrome sẽ tạo một cửa sổ trình duyệt tiêu chuẩn.
- **Lý do cửa sổ vẫn ẩn 100% đối với người dùng:**
  1. **Lớp bảo vệ Tọa độ:** `src/browser.js:35` truyền cờ `--window-position=-32000,-32000`. Cửa sổ Chrome được đặt tại tọa độ âm 32.000 pixel, nằm hoàn toàn ngoài không gian hiển thị của màn hình vật lý.
  2. **Lớp bảo vệ Windows Script Host:** Kịch bản khởi chạy ngầm `QUET-DU-LIEU-HANG-GIO-NGAM.vbs` sử dụng lệnh `WshShell.Run "...", 0, False`. Tham số `0` chỉ định Windows ẩn toàn bộ cửa sổ command prompt và tiến trình con.
- **Cách kiểm tra trực quan sau triển khai:**
  Chạy kịch bản VBScript ngầm, quan sát Taskbar và màn hình Desktop: Xác nhận không có thanh tác vụ Chrome nào bật sáng, không có icon cửa sổ nào xuất hiện trên màn hình, trong khi Task Manager ghi nhận `chrome.exe` hoạt động bình thường.

---

## IV. LỘ TRÌNH 5 ĐỢT TRIỂN KHAI HOÀN CHỈNH

---

### 🔴 ĐỢT 1: CÔ LẬP VÀ VÔ HIỆU HÓA SCRIPT NHẬP DỮ LIỆU CŨ
- **File được phép sửa:** `scripts/import_external.js` (thay bằng Security Stub), tạo mới `scripts/legacy_quarantine/import_external_original_16col.js`.
- **File cấm sửa:** Toàn bộ thư mục `src/`, `data/`, các file `.bat`, `.vbs`, `package.json`.
- **Nghiệm thu Đợt 1:** File gốc an toàn trong quarantine; `node scripts/import_external.js` thoát ngay lập tức với exit code 1; file Desktop không bị tác động.

---

### 🔴 ĐỢT 2: KHẮC PHỤC CHROME TIMEOUT TRONG `src/browser.js`
- **File được phép sửa:** [src/browser.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/src/browser.js).
- **File cấm sửa:** Tất cả các file khác. Tuyệt đối không kill `chrome.exe`.
- **Nghiệm thu Đợt 2:** Cấu hình đúng `waitForInitialPage: false`, `timeout: 60000`, `--no-default-browser-check`. Ca quét kế tiếp trong `logs/quet_hang_gio.log` kết nối thành công, không còn lỗi Timeout 30000ms.

---

### 🔴 ĐỢT 3: SỬA LỖI BỘ PHÂN TÍCH THỜI GIAN VÀ REGEX XÁC NHẬN
- **File được phép sửa:** [src/query.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/src/query.js), [src/confirmation.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/src/confirmation.js).
- **File cấm sửa:** `src/database.js`, `src/excel.js`, `index.js`, `test.js`.
- **Nghiệm thu Đợt 3:** Vượt qua 8/8 ca kiểm thử ma trận thời gian & khối lượng; sửa 2 regex literal double-escaped dòng 374–375.

---

### 🔴 ĐỢT 4: GIA CỐ SINGLE-WRITER LOCK, ATOMIC CLAIM & BẢO VỆ TELEGRAM
- **Phạm vi file được phép sửa (Đã điều chỉnh đầy đủ):**
  - [src/excel.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/src/excel.js) (Thêm `withExcelLock`, Staged Atomic Write, bọc các hàm ghi).
  - [index.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/index.js) (Tuân thủ lock khi cào dữ liệu).
  - [src/confirmation.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/src/confirmation.js) (Fencing token check, quy trình `conflict_mismatch`).
  - [src/database.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/src/database.js) (Schema update, Atomic Claim gộp Intent trong 1 SQL).
  - [telegram-assistant.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/telegram-assistant.js) (Bỏ tự cấp Admin, bỏ tự ghi `.env`, kiểm tra role Admin khi xử lý conflict).
- **File cấm sửa:** File `.env`, thư mục `tests/`.
- **Nghiệm thu Đợt 4:** 100% đường ghi sản xuất tuân thủ Single-Writer Lock; Atomic Claim gộp Intent; phục hồi đúng trạng thái nghiệp vụ; xử lý xung đột minh bạch; bảo vệ tuyệt đối file `.env`.

---

### 🟢 ĐỢT 5: ĐỒNG BỘ TEST SUITE, WEB PORTAL RETRY & VỆ SINH MÃ NGUỒN
- **File được phép sửa:** [test.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/test.js), [web-portal.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/web-portal.js), [src/formatters.js](file:///c:/Drive/My%20Drive/1.Sao%20S%C3%A1ng%20B%E1%BA%AFc%20Ninh/Gemini/whatsapp1/src/formatters.js).
- **Nghiệm thu Đợt 5:** Bộ test đạt 295/295 PASS (100% Green); Web Portal retry EBUSY 1 lần an toàn; xóa bỏ dead code `KNOWN_TRUCK_TAILS`.

---

## V. QUY TRÌNH KIỂM THỬ CHUYÊN BIỆT CHO ĐỢT 4

Trước khi hợp nhất code Đợt 4 vào production, bắt buộc thực hiện bộ kiểm thử chuyên biệt trên môi trường cô lập:
1. **Kiểm thử Thu hồi Lock Đa Tiến trình (Lock Race Test):**
   - Tạo thư mục lock giả lập của Tiến trình A đã chết.
   - Kích hoạt đồng thời 2 tiến trình worker B và C cùng cố gắng thu hồi lock.
   - *Kỳ vọng:* Đúng 1 tiến trình chiếm được lock qua `renameSync`, tiến trình kia nhận lỗi và lùi bước an toàn. Không bao giờ có 2 tiến trình cùng giữ lock.
2. **Kiểm thử Tiến trình Treo Tỉnh lại (Stale Process Wakeup Test):**
   - Tiến trình A claim lock, bị tạm dừng (sleep).
   - Tiến trình B thu hồi lock hợp lệ và ghi Excel.
   - Tiến trình A tỉnh lại và chuẩn bị ghi.
   - *Kỳ vọng:* Chốt chặn Fencing Token Check của A phát hiện lease đã mất $\rightarrow$ A tự hủy bỏ file staging, ném `LockLostError`, không ghi đè vào Excel.
3. **Kiểm thử Crash Recovery Từng Bước:**
   - Mô phỏng crash tại 5 điểm (B1 đến B5 trong Bảng III.3.B).
   - *Kỳ vọng:* Không có bản ghi nào bị kẹt vĩnh viễn ở `processing`; các bản ghi đã ghi vào Cột 12 Excel được tự động chuyển đúng `intent_status`, không bị ghi trùng dòng.
4. **Kiểm thử Xử lý Xung đột (`conflict_mismatch` Test):**
   - Tạo bản ghi trên Excel có khối lượng 5000 kg, yêu cầu duyệt là 4500 kg.
   - Bấm duyệt trên Telegram $\rightarrow$ Hệ thống phát hiện lệch, chuyển `conflict_mismatch`, không ghi đè.
   - Thử nghiệm 3 nút xử lý của Admin $\rightarrow$ Xác nhận Audit Log ghi nhận đầy đủ.

---

## VI. NGUYÊN TẮC NGHIỆP VỤ BẤT BIẾN CỦA DOANH NGHIỆP SAO SÁNG

1. **$1\text{ m}^3 = 1.000\text{ kg}$** đối với chất lỏng nước thải.
2. **Tiền tố R** là chất thải rắn, khối lượng không đi bằng xe bồn.
3. **Tiền tố TH** là dữ liệu lái xe thu hồi trên WhatsApp.
4. Toàn bộ bản ghi có tiền tố `R` và `TH` **tuyệt đối không được cộng vào tổng khối lượng nước thải**.
5. Bốn mã xe bồn công ty Sao Sáng bất biến: `04155`, `09755`, `12650`, `09228`.
6. Không bao giờ đưa dữ liệu nghi vấn $\le 35$ kg chưa xác nhận vào file Excel chính.
7. Không bao giờ đánh dấu SQLite `done` trước khi Excel được ghi thành công trên đĩa.
8. Không đánh dấu hoàn tất phiên quét khi chưa cuộn đủ lịch sử tới mốc $T_{start}$.

---
*Tài liệu kế hoạch hiệu chỉnh kỹ thuật vòng cuối được lưu trữ tại workspace: `KE_HOACH_SUA_LOI_WHATSAPP1_REFINED.md`.*  
*Trạng thái: HOÀN TẤT HIỆU CHỈNH KẾ HOẠCH — TUYỆT ĐỐI DỪNG MỌI THAO TÁC, CHỜ PHÊ DUYỆT RIÊNG RẼ TỪNG ĐỢT.*
