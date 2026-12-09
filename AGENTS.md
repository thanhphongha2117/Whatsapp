# Quy tắc dự án whatsapp1

## 1. Tự động đồng bộ mã nguồn lên GitHub sau khi sửa code
- **Repo GitHub:** `https://github.com/thanhphongha2117/Whatsapp` (remote `origin`).
- **Quy tắc bắt buộc:** Từ nay, mỗi khi thực hiện sửa đổi mã nguồn (hoặc áp dụng bản sửa code) trong dự án `whatsapp1`, sau khi hoàn thành kiểm tra/kiểm thử, **bắt buộc** phải commit các thay đổi sạch và `git push` lên `https://github.com/thanhphongha2117/Whatsapp`.
- Trong báo cáo cuối cùng gửi người dùng, ghi rõ commit hash, branch và trạng thái push lên GitHub.

## 2. An toàn bảo mật khi commit & push
- **Tuyệt đối không** commit hoặc `git add -f` các file nhạy cảm hay dữ liệu sản xuất: `.env`, `data/`, `node_modules/`, `logs/`, `*.db`, `*.xlsx`, `*.exe`, `*.bak_*`, hoặc bất kỳ file nào chứa API key, token, mật khẩu hay dữ liệu chứng từ thực tế.
- Luôn chạy `git status` để kiểm tra danh sách file sẽ commit trước khi `git commit` và `git push`.
