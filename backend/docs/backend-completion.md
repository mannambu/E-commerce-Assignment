# Tiến độ backend — 28/11/2026

Theo yêu cầu mới nhất, hoàn thiện Thực đơn và Quản trị món; các phần khác ghi nhận trong [danh sách chưa hoàn thành](unfinished-features.md). Chỉ backend, vận hành COD.

## Đã thực hiện

- Thực đơn: gợi ý ngày/tuần, lọc dị ứng, tồn khả dụng, giới hạn lặp, macro và cảnh báo Target; API lưu/đọc/sửa bản nháp theo chủ sở hữu, chống ghi đè, khóa sau checkout. Xem [hướng dẫn API](meal-plans.md).
- Quản trị món: tái sử dụng CRUD, Atwater, audit và snapshot; bắt buộc version cho PATCH, tăng version khi ẩn để chặn bản sửa cũ. Không thay giá đơn đã đặt.
- CĐ-05: activity gia hạn theo thao tác chủ động; refresh nền không kéo dài phiên. Chính sách 15 phút/7 ngày, phiên cũ cần đăng nhập lại; có kiểm thử tài khoản/phiên.
- CĐ-06: giữ Target cũ trong tuần, trả notice áp dụng thứ Hai, kích hoạt mục tiêu đến hạn trong transaction; đã kiểm tra tuần băng qua thứ Hai. Lịch sử và tracking còn lại ghi riêng trong danh sách chưa hoàn thành.
- Workspace: lọc/phân trang theo ngày giao và vai trò, giữ giới hạn dữ liệu bếp/shipper.
- Tổng kết gói sau mọi ngày kết thúc; lưu/trả bộ đếm ngày giao/ngày hủy, Rejected tính vào ngày hủy. Có script bổ sung dữ liệu cũ, chưa chạy DB vận hành.
- Bỏ tự hủy COD Pending sau 24 giờ vì COD không có hạn chờ Manager.

## Xác minh

Build đạt. Kiểm thử tích hợp Thực đơn, Quản trị món, mục tiêu sức khỏe, checkout và tài chính COD đạt 58/58 trên MongoDB tạm. Các lượt trước đạt 100 unit tests và kiểm thử tài khoản/Manager; không coi đó là nghiệm thu toàn hệ thống.

Chưa chạy migration vận hành, chưa kiểm thử cổng thanh toán hoặc SMTP thực. Không thay frontend. Báo cáo liên kết ở trên tách rõ phần thiếu, hoãn và loại khỏi phạm vi.
