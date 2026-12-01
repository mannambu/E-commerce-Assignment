# Rà soát đăng ký / đăng nhập BE và FE — 01/12/2026

Tham chiếu `docs/func_request_ver2.0.md`, quyết định CĐ-05 và yêu cầu mới: username ASCII, họ tên hồ sơ cho phép dấu, tiếp tục đăng nhập bằng email.

## Đã sửa trong đợt này

- Đăng ký Customer: BE và FE cùng kiểm tra username gồm 3–30 chữ cái ASCII hoặc chữ số. Không nhận dấu tiếng Việt, Unicode khác, khoảng trắng, xuống dòng, `_`, `.`, `-` hoặc ký tự đặc biệt. Không tự bỏ dấu để tránh đổi định danh ngoài ý muốn.
- BE kiểm tra cả ở middleware và service đăng ký; lỗi form nằm tại `errors.username`.
- Tách `fullName` (1–100 ký tự sau trim) khỏi `username`. Hai form hồ sơ Customer/Header gửi `fullName`; tên người nhận mặc định khi checkout ưu tiên họ tên. Tên đăng nhập không đổi khi sửa họ tên.
- Đường cập nhật username hiện có cũng kiểm tra định dạng khi đổi sang giá trị mới, tránh dùng API hồ sơ để tạo lại tên đăng nhập có dấu.
- Đăng nhập tiếp tục nhận `identifier` là email hoặc username. Không áp dụng regex đăng ký cho ô login vì email có `@`/`.` và tài khoản cũ có thể dùng tên trước quy tắc mới.
- Không đổi dữ liệu cũ. Khi chưa có fullName, giao diện dùng username làm giá trị hiển thị dự phòng.
- Không thay quy tắc tạo tài khoản nội bộ của Admin trong đợt đăng ký Customer này.

## Kết quả đối chiếu

| Nội dung | Kết quả |
| --- | --- |
| Customer tự đăng ký, không chọn role nội bộ — AUTH-001/005 | Đúng: service cố định Customer, validator từ chối role nội bộ |
| Mật khẩu và xác nhận — AUTH-002/003 | Có kiểm tra FE/BE, Bcrypt; giới hạn hiện hành 8–50 ký tự và 72 byte UTF-8 |
| Email không phân biệt hoa thường — AUTH-004 | Chuẩn hóa khi ghi và tra cứu; có định nghĩa unique index. Hiệu lực chống trùng đồng thời phụ thuộc index đã áp dụng vào DB vận hành |
| Chặn double-submit — AUTH-006 | FE disable/spinner qua isSubmitting; không thay thế ràng buộc unique ở DB |
| Đăng nhập email/password — AUTH-007/008 | BE hỗ trợ email và username, FE gửi identifier; lỗi sai mật khẩu dùng thông báo chung |
| Điều hướng theo vai trò — AUTH-007 | Vai trò nội bộ đúng trang riêng. Customer hiện về `/dashboard/user`, mô tả ghi trang chủ/thực đơn |
| Sau đăng ký | Chưa khớp câu chuyện WF-01: BE cấp phiên, FE tự login; mô tả yêu cầu chuyển WF-03 kèm thông báo thành công |
| Đồng ý điều khoản | FE có checkbox bắt buộc; BE chưa xác nhận/lưu acceptTos |
| Khóa tạm — AUTH-009 | BE 15 phút, tái phạm nhân đôi đến 120 phút, trả locked_until; FE vẫn đếm cố định 300 giây, chưa theo thời điểm server |
| Phiên không hoạt động — CĐ-05 / AUTH-010 | BE có 15 phút/7 ngày và activity; FE chưa gọi activity theo tương tác, nên hiện không duy trì đúng phiên trượt khi khách tiếp tục thao tác |
| Khóa Admin / thu hồi phiên | BE kiểm tra tài khoản và phiên; FE xử lý 403 khóa và refresh thất bại. Không có thay đổi phần này trong đợt username |

## Điểm cần thống nhất / sửa tiếp

1. Đồng bộ đếm ngược khóa đăng nhập FE bằng `locked_until`, không hard-code 5 phút.
2. Tích hợp activity cùng cơ chế xoay token hiện có để tránh tranh chấp với refresh; chỉ gia hạn khi có thao tác thật.
3. Chốt giữ tự login sau đăng ký hay chuyển về trang đăng nhập như WF-01; chốt trang đích Customer.
4. Nếu điều khoản bắt buộc cả server, bổ sung hợp đồng acceptTos và dữ liệu đồng ý.
5. Username hiện được kiểm tra trùng/index theo chữ hoa thường, nhưng login có nhánh tìm không phân biệt hoa thường. Cần thống nhất chính sách và rà soát dữ liệu trùng trước khi đổi index; chưa tự chuẩn hóa tài khoản cũ.
6. Mô tả WF-03 vẫn ghi access/phiên 60 phút, khác quyết định CĐ-05 là 15 phút/7 ngày. Dòng AUTH-010 còn lỗi mã hóa dấu tiếng Việt. Chưa tự viết lại toàn bộ yêu cầu.

Các điểm trên là kết quả rà soát, chưa được coi là đã sửa. Đợt này chỉ thay đổi quy tắc username và tách họ tên theo yêu cầu.

## Kiểm chứng thay đổi

- Backend build đạt; 100 unit tests và 8 kiểm thử tích hợp tài khoản/auth đạt trên MongoDB tạm.
- Frontend type-check, build và kiểm thử validation username đạt.
- Kiểm thử HTTP xác nhận: từ chối ký tự đặc biệt/dấu/khoảng trắng, không tạo user khi dữ liệu sai, lưu họ tên có dấu, giữ username và đăng nhập được bằng cả username lẫn email sau khi đổi họ tên.
- Chưa kiểm thử thao tác trực tiếp trên trình duyệt hoặc thay dữ liệu DB vận hành.
