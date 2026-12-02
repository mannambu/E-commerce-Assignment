# Gửi email qua Resend HTTPS — Render Free

Backend gọi `POST https://api.resend.com/emails` bằng fetch có sẵn trên Node 22. Dùng cho reset password và thông báo nghiệp vụ; FE và API reset không đổi. Không cần SDK hoặc cổng SMTP. Các biến SMTP cũ không còn được đọc.

## 1. Cấu hình trên Render

1. Tạo tài khoản Resend, vào API Keys tạo key có quyền gửi email.
2. Render → backend → Environment: thêm hai biến dưới đây. Nhập key trực tiếp ở Render, không đưa vào source/chat hoặc biến VITE_.

```dotenv
RESEND_API_KEY=re_YOUR_NEW_API_KEY
EMAIL_FROM=Fitbite <onboarding@resend.dev>
```

Đây là giá trị để nhập vào ô Environment, không kèm dấu ngoặc kép. Nếu lưu vào file `.env` local, có thể dùng `EMAIL_FROM="Fitbite <onboarding@resend.dev>"` vì dotenv sẽ bỏ dấu bao ngoài.

3. Save và deploy backend chứa thay đổi mới. Chỉ thêm biến vào bản code SMTP cũ sẽ không có hiệu lực.
4. Không cần thay FE. Vercel vẫn phải có VITE_API_URL trỏ đúng backend Render; CORS_ORIGINS chứa domain FE thực, không có dấu backslash.

### Giới hạn địa chỉ thử nghiệm

`onboarding@resend.dev` chỉ gửi được đến email đã đăng ký tài khoản Resend. Khi thử reset, email đó cũng phải thuộc một user trong DB ứng dụng. Không tồn tại user thì API trả thông báo chung nhưng không gửi thư.

Muốn gửi cho khách hàng bất kỳ: thêm domain do bạn sở hữu vào Resend Domains, cấu hình DNS theo hướng dẫn, đợi Verified rồi đổi EMAIL_FROM, ví dụ `Fitbite <no-reply@mail.tenmiencuaban.vn>`. Không dùng Gmail làm địa chỉ From vì bạn không sở hữu domain gmail.com; Gmail vẫn dùng làm địa chỉ nhận. Domain Vercel/Render được cấp sẵn không tự trở thành domain gửi email đã xác minh.

Nguồn: [API gửi email](https://resend.com/docs/api-reference/emails/send-email), [giới hạn resend.dev](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain).

## 2. Thử reset sau deploy

1. Dùng email user có thật trong DB, phù hợp giới hạn địa chỉ gửi ở trên.
2. Gửi yêu cầu tại FE hoặc POST `/users/forgot-password` với `{ "email": "email-cua-ban" }`.
3. Kiểm tra Resend Emails và inbox/spam. Mã vẫn 6 số, hết hạn 5 phút, dùng một lần; gửi lại sau 60 giây.
4. Dùng mã qua `/users/reset-password` với email, reset_code, password, confirm_password như trước.

Reset vẫn trả phản hồi chung để không lộ email có tồn tại. HTTP 200 không khẳng định đã gửi mail; khi gửi thất bại, mã vừa tạo bị xóa và cooldown được giữ. Không log OTP, người nhận, API key hoặc nguyên văn response của nhà cung cấp.

Lưu ý rà soát: `RESET_CODE_EXPIRES_MINUTES` trong code hiện tại là 5, FE ForgotPassword vẫn ghi 15 phút. Đợt chuyển HTTPS không thay hằng số hoặc FE; nội dung email lấy đúng hằng số BE. Cần đồng bộ thời hạn ở đợt chỉnh auth tiếp theo.

## 3. Đọc lỗi Render

Log `[email] Resend delivery failed` chứa kind, code, status an toàn:

| Dấu hiệu | Kiểm tra |
| --- | --- |
| 503 cấu hình | RESEND_API_KEY / EMAIL_FROM thiếu hoặc sai định dạng |
| PROVIDER_REJECTED, 401/403 | Key/quyền gửi, domain From hoặc giới hạn người nhận khi thử nghiệm; xem Resend Dashboard |
| PROVIDER_REJECTED, 429 | Hạn mức/tần suất của nhà cung cấp |
| PROVIDER_REJECTED, 5xx | Dịch vụ nhà cung cấp; thử lại theo cooldown |
| TIMEOUT | Request HTTPS quá 15 giây; kết nối bị hủy |
| NETWORK_OR_RESPONSE_ERROR / INVALID_RESPONSE | Lỗi kết nối hoặc phản hồi không có ID email hợp lệ |

Resend chấp nhận thư không bảo đảm thư đã vào inbox: kiểm tra trạng thái delivered/bounced ở dashboard.

## 4. Thông báo nghiệp vụ

Muốn bật worker, thêm `EMAIL_NOTIFICATIONS_ENABLED=true`. Reset không phụ thuộc biến này. Chỉ bật khi địa chỉ gửi đã đáp ứng phạm vi người nhận, để tránh thử lại hàng loạt email bị provider từ chối.

Giữ queue/retry/lease hiện có. Retry dùng `Idempotency-Key: notification/<id>` ổn định; Resend lưu key 24 giờ, không bảo đảm chống trùng nếu retry ngoài thời hạn đó. Reset dùng key ngẫu nhiên mỗi lần gửi mới để không mất mã mới do trùng key. [Idempotency của Resend](https://resend.com/docs/dashboard/emails/idempotency-keys).

DB ghi EMAIL_API_ERROR khi gửi thông báo lỗi; SMTP_ERROR cũ vẫn đọc được, không cần migration. Không gửi email thật trong kiểm thử tự động, không tự thay .env hoặc deploy.
