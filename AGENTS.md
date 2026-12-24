# Quy tắc dự án whatsapp1

## 1. Tự động đồng bộ mã nguồn lên GitHub sau khi sửa code
- **Repo GitHub:** `https://github.com/thanhphongha2117/Whatsapp` (remote `origin`).
- **Quy tắc bắt buộc:** Từ nay, mỗi khi thực hiện sửa đổi mã nguồn (hoặc áp dụng bản sửa code) trong dự án `whatsapp1`, sau khi hoàn thành kiểm tra/kiểm thử, **bắt buộc** phải commit các thay đổi sạch và `git push` lên `https://github.com/thanhphongha2117/Whatsapp`.
- Trong báo cáo cuối cùng gửi người dùng, ghi rõ commit hash, branch và trạng thái push lên GitHub.

## 2. An toàn bảo mật khi commit & push
- **Tuyệt đối không** commit hoặc `git add -f` các file nhạy cảm hay dữ liệu sản xuất: `.env`, `data/`, `node_modules/`, `logs/`, `*.db`, `*.xlsx`, `*.exe`, `*.bak_*`, hoặc bất kỳ file nào chứa API key, token, mật khẩu hay dữ liệu chứng từ thực tế.
- Luôn chạy `git status` để kiểm tra danh sách file sẽ commit trước khi `git commit` và `git push`.

## 3. An toàn dữ liệu & tiến trình sản xuất
- **Cơ sở dữ liệu & Excel sản xuất (`data\state_2.db`, `data\Theo_doi_nuoc_thai_ve.xlsx` và các bản Desktop):** Không tự ý ghi, sửa, xóa hoặc ghi đè khi kiểm thử. Mọi kiểm thử phải dùng mock DB / mock Excel. Chỉ can thiệp dữ liệu sản xuất khi người dùng yêu cầu trực tiếp và đã sao lưu trước.
- **File môi trường (`.env`):** Không tự ý thay đổi.
- **Tiến trình đang chạy:** Không tự ý dừng, khởi động lại hoặc cài đặt lại Task Scheduler, Telegram bot hay service đang chạy nếu chưa được người dùng yêu cầu.
- **Đường dẫn làm việc:** Lưu ý PowerShell có thể trỏ qua junction `C:\whatsapp1`; luôn kiểm tra đường dẫn trước khi chạy lệnh.

## 4. Quy tắc nghiệp vụ bất biến
1. **Quy đổi thể tích:** `1 m³ = 1.000 kg` (1 tấn = 1.000 kg).
2. **Phân loại chất thải:**
   - Ký hiệu `R`: Chất thải rắn.
   - Ký hiệu `TH`: Vật liệu thu hồi.
   - Ký hiệu khác: Nước thải.
3. **Tách tổng nước thải:** Khối lượng của `R` và `TH` **tuyệt đối không** được cộng vào tổng lượng nước thải.
4. **Ngưỡng trọng lượng nghi ngờ:** Chuyến hàng có trọng lượng trích xuất `≤ 35 kg` chưa được quản trị viên xác nhận **không** được ghi vào Excel sản xuất (lưu trạng thái chờ xem xét).
5. **Thứ tự cam kết dữ liệu (Commit Order):** Không đánh dấu bản ghi trong SQLite là hoàn tất (`processed = 1`) **trước khi** file Excel đã được lưu bền vững thành công trên đĩa.
6. **Toàn vẹn chu kỳ quét:** Không đánh dấu chu kỳ quét hoàn tất nếu chưa thu thập lịch sử tin nhắn lùi về trọn vẹn đến mốc `T_start`.
7. **Bảo toàn kiến trúc:** Ưu tiên sửa tối thiểu (Minimal Diff), không tự ý đổi pipeline, thư viện ngoài hoặc xóa module hiện hành; mọi thay đổi lớn cần trình người dùng phê duyệt trước.

## 5. Chuẩn kiểm thử trước khi chốt
- Mọi thay đổi logic phải chạy kiểm thử thực tế bằng lệnh trên dữ liệu giả lập và kiểm tra mã thoát `Exit code = 0` trước khi kết luận hoàn thành và push lên GitHub. Không tuyên bố PASS giả định.
