# Thực đơn và quản trị món — backend

Phạm vi: FR-MNU-001–010 và quản trị món FR-ADM-001–006. Không sửa frontend. Đổi món chỉ là chọn lại thực đơn trước checkout; không đổi món trong đơn.

## Thực đơn

Tái sử dụng `/users/recommendations/meals`, `/users/recommendations/meals/swap`, hồ sơ sức khỏe, danh mục, cart và checkout hiện có.

- Gợi ý 4 bữa/ngày, 1 hoặc 7 ngày; mỗi món tối đa 2 lần/tuần; kiểm tra tồn khả dụng sau lượng đang giữ.
- Loại dị ứng theo nguyên liệu/nhãn và quy tắc ăn chay; trả `restrictions`, `allergyFilterLabel`.
- Tính tổng kcal, macro và chênh lệch Target; hướng tới ±10% Target và macro 30/40/30 ±5 điểm %. Thuật toán gần đúng, không bảo đảm nghiệm tối ưu toàn cục.
- Thiếu món: `insufficientFoods`, `approximate`, cảnh báo và bữa có `food: null`. Không nới dị ứng/giới hạn lặp; phải bổ sung đủ bữa mới lưu được.
- Món thay trong ±15% kcal món gốc, ưu tiên gần kcal rồi macro, tối đa 5 ứng viên; có thể ít hơn 3 khi danh mục thiếu. Không có ứng viên trả 404.
- Gợi ý tuần dùng cutoff cấu hình để chọn ngày bắt đầu còn đặt được; Target tính riêng mỗi ngày nếu đi qua ngày áp dụng mục tiêu mới.

## API lưu thực đơn

Customer Active, Bearer token. Response trong `result`.

| API | Công dụng |
| --- | --- |
| `POST /meal-plans` | Tạo bản nháp, 201 |
| `GET /meal-plans?page=1&limit=20` | Danh sách của chính khách; limit tối đa 100 |
| `GET /meal-plans/:id` | Chi tiết, ID bữa, tổng và cảnh báo từng ngày |
| `PUT /meal-plans/:id` | Thay toàn bộ lựa chọn bản nháp; bắt buộc `version` vừa đọc |

Body ví dụ (thay ngày và ID bằng dữ liệu hợp lệ):

```json
{
  "days": [{
    "date": "2026-12-01",
    "meals": [
      { "foodId": "<id>", "slot": "Breakfast", "quantity": 1 },
      { "foodId": "<id>", "slot": "Lunch", "quantity": 1 },
      { "foodId": "<id>", "slot": "Dinner", "quantity": 1 },
      { "foodId": "<id>", "slot": "Snack", "quantity": 1 }
    ]
  }],
  "confirmOutsideTarget": false
}
```

PUT thêm `version`. Gửi 1 hoặc 7 ngày liên tiếp từ hôm nay trở đi, mỗi ngày đủ 4 slot khác nhau, quantity nguyên 1–20. Giá/tên/dinh dưỡng lấy từ DB.

- Ngoài ±10% Target: 409 kèm `requiresConfirmation`, ngày và chênh lệch; gửi lại `confirmOutsideTarget: true` để chấp nhận. Lệch macro trả cảnh báo, không nới dị ứng/tồn.
- Thiếu món/tồn, hồ sơ thay đổi hoặc đã Ordered: 409; sai dữ liệu/lặp quá 2 lần/đổi vượt ±15%: 422; không sở hữu: 404; sai vai trò: 403.
- Lưu không giữ kho. Cart/checkout kiểm tra lại giá/tồn/cutoff. Dùng `mealPlanId`, `mealPlanItemId` từ bản nháp cho dòng cart hiện có.
- Checkout khóa Ordered trong transaction tạo đơn. Hai cập nhật cùng version chỉ một lần thành công. ID bữa giữ nguyên khi sửa cùng ngày/slot.

## Quản trị món

Giữ API Admin tạo, PUT/PATCH, ẩn mềm, đọc tham chiếu đơn; tái sử dụng Atwater, `confirmCalorieMismatch`, audit và snapshot.

- PATCH bắt buộc `expectedVersion` hoặc header `If-Match`; thiếu 428, cũ 409, hai nguồn khác nhau 400. PUT giữ hợp đồng `version` trong body.
- Sửa/ẩn đều tăng version, bản sửa cũ không thể mở bán lại món vừa ẩn.
- Không giảm tồn dưới lượng giữ. Danh mục phản ánh hết tồn khả dụng ngay.
- DELETE luôn ẩn mềm. API references cung cấp số đơn liên quan; hộp thoại xác nhận thuộc frontend, chưa sửa trong đợt này.

Kiểm tra: `npm run test:menus:integration`, `npm run test:foods:integration`, `npm run test:health:integration`, `npm run test:checkout:integration`, `npm run test:finance:integration`, `npm run build`. Integration dùng MongoDB tạm.
