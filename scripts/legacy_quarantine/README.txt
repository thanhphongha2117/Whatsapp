THÔNG BÁO CÁCH LY KỸ THUẬT (TECHNICAL QUARANTINE NOTICE)
======================================================
Thời điểm cách ly: 13/11/2026
Tệp gốc: scripts/legacy_quarantine/import_external_original_16col.js
SHA-256: ADCF54B46B647C9CDD5983A279C97E335EA7CB42B67DE231C8FD138CDF4F717F

LÝ DO CÁCH LY:
- Tệp script này sử dụng cấu trúc schema Excel 16 cột cũ (legacy schema), không tương thích với cấu trúc chuẩn 12 cột hiện tại của hệ thống whatsapp1 (Cột 12 ẩn là 'Msg ID (dedup)').
- Script chứa logic copy đè trực tiếp lên tệp Excel trên Desktop (DESKTOP_PATH), có nguy cơ làm hỏng định dạng, sai lệch cột và mất tính toàn vẹn dữ liệu sản xuất nếu được kích hoạt.
- Tệp được lưu giữ nguyên trạng duy nhất cho mục đích tra cứu lịch sử (audit/forensics).

CẢNH BÁO AN TOÀN:
- TUYỆT ĐỐI KHÔNG CHẠY TỆP NÀY TRONG MÔI TRƯỜNG PRODUCTION HOẶC TRÊN CSDL/EXCEL HIỆN HÀNH.
- Tệp chính thức scripts/import_external.js đã được thay thế bằng Security Stub vô hiệu hóa an toàn.
