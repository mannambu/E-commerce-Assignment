# Các phần backend chưa hoàn thành — dùng cho báo cáo

Cập nhật 28/11/2026. Theo quyết định mới nhất, đợt này hoàn thiện **Thực đơn** và **Quản trị món**. Danh sách dưới đây là phần thiếu đã xác định, không phải tuyên bố mọi chức năng khác đã nghiệm thu đầy đủ.

## Còn thiếu hoặc cần kiểm chứng

| Phần | Đã có | Còn lại |
| --- | --- | --- |
| Theo dõi ăn uống — FR-TRK-006 | Ghi nhận từ ngày giao Completed và nhập tay | Tick đã ăn từ MealPlan; liên kết nguồn và chống cộng trùng giữa tick với giao Completed |
| Lịch sử mục tiêu/tracking — CĐ-06, FR-TRK-001/003/008 | Mục tiêu áp dụng thứ Hai, notice, snapshot và kích hoạt transaction | Rà soát dữ liệu lịch sử thiếu snapshot; kiểm chứng cập nhật cân/hồ sơ đồng thời, tính lại mục tiêu và cảnh báo qua mọi đường cập nhật |
| Excel — FR-FIN | Báo cáo COD, workbook và API xuất bất đồng bộ | Job/file còn trong RAM; chưa bền qua restart, chưa email báo xuất xong. Cần lưu bền và kiểm thử quyền tải sau thay đổi |
| Đặt lại đơn — FR-PAY-008 | Cart, checkout, retry thanh toán | Chưa có “Đặt lại” một chạm từ đơn tự hủy, kiểm tra giá/tồn mới và chống tạo trùng. Khác retry thanh toán; ưu tiên thấp khi chỉ COD, không tự hủy do chờ Manager |
| Nghiệm thu và chuyển dữ liệu | Các bộ test riêng, script bổ sung bộ đếm | Chưa nghiệm thu xuyên suốt COD; cần hồi quy bộ đếm qua shipper/hủy và chạy thử migration trên bản sao trước khi áp dụng vận hành |

## Hoãn hoặc ngoài phạm vi lần này

| Phần | Tình trạng |
| --- | --- |
| VNPay/MoMo, IPN, hoàn qua cổng | Chủ động hoãn; nền tảng đơn/thanh toán không đồng nghĩa tích hợp cổng hoàn chỉnh |
| Email Tin/quảng bá | Chưa triển khai; tách khỏi email nghiệp vụ đã có |
| Môi trường vận hành | Chưa kiểm thử SMTP thực, cấu hình triển khai và migration thực trong đợt này |
| Frontend | Không thực hiện: giao diện thực đơn, cảnh báo/xác nhận, hộp thoại ẩn món, tóm tắt gói và gọi activity theo tương tác cần tích hợp riêng |

## Đã loại khỏi phạm vi, không ghi là chức năng còn nợ

- Khiếu nại trực tuyến, ảnh/SLA khiếu nại và mã bồi hoàn: thay bằng hotline ngoài hệ thống (non-functional).
- Chia ca: Manager gán trực tiếp bếp/shipper cho đơn/ngày giao.
- Đổi món sau checkout, yêu cầu/duyệt và bộ đếm đổi: đã bỏ; chỉ chọn lại thực đơn trước checkout.
- WebSocket thông báo: thay bằng email theo quyết định đã chốt.

## Đoạn dùng trong báo cáo

Backend đã bổ sung lưu và quản lý thực đơn trước đặt hàng, kiểm tra dinh dưỡng/tồn kho và khóa sau checkout; quản trị món được tăng cường chống ghi đè đồng thời. Các phần chưa hoàn thiện gồm tick đã ăn và chống ghi nhận trùng, rà soát lịch sử mục tiêu, lưu bền tác vụ Excel và email hoàn tất, đặt lại đơn một chạm, nghiệm thu tích hợp và chuyển dữ liệu. Thanh toán online được hoãn; frontend nằm ngoài phạm vi đợt này.
