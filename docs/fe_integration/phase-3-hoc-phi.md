# Tích hợp FE – Phase 3: Học phí

Tài liệu cho frontend app vận hành. Mô tả đúng hành vi API đang chạy. Đọc trước [phase-0-nen-tang.md](./phase-0-nen-tang.md) (xác thực, lỗi, phân trang, `Idempotency-Key`) và [phase-1-du-lieu-goc.md](./phase-1-du-lieu-goc.md) (lớp, cấu hình học phí của lớp, học viên, ghi danh). Nghiệp vụ xem [phase-3-hoc-phi.md](../features/api/phase-3-hoc-phi.md).

Việc chính của phase này: nhân viên **thu tiền tại quầy** (thu đủ hoặc thu từng phần), **in biên nhận A5**, và theo dõi **công nợ**.

## 1. Quyền mới

| Mã quyền          | Admin | Nhân viên | Giáo viên | Dùng cho                                                               |
| ----------------- | :---: | :-------: | :-------: | ---------------------------------------------------------------------- |
| `invoices.read`   |   ✓   |     ✓     |           | Danh sách, tổng hợp, chi tiết hóa đơn, hóa đơn của học viên, biên nhận |
| `invoices.manage` |   ✓   |     ✓     |           | Tạo hóa đơn thủ công, sửa hạn đóng / ghi chú, **thu tiền**             |
| `invoices.admin`  |   ✓   |           |           | Hủy hóa đơn, hủy phiếu thu, chạy tay việc sinh hóa đơn                 |

Giáo viên **không** thấy bất kỳ thông tin học phí nào: gọi endpoint học phí thì nhận `403 FORBIDDEN`, và các trường học phí ở hồ sơ học viên và màn điểm danh bị ẩn (xem mục 6).

**Phạm vi:** hóa đơn thuộc cơ sở của **lớp** trên hóa đơn. Nhân viên chỉ thấy hóa đơn của lớp thuộc cơ sở được gán. Hóa đơn hoặc phiếu thu ngoài phạm vi trả `404 INVOICE_NOT_FOUND` / `404 PAYMENT_NOT_FOUND`.

## 2. Hóa đơn được tạo ra thế nào

Học phí cấu hình **theo từng lớp** (phase 1, `PATCH /classes/{id}`): `fee_amount`, `fee_cycle` (`month` | `course`), `due_day` (1–28).

| `fee_cycle` | Kỳ học phí                                                                                                                | Hạn đóng                            |
| ----------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `month`     | Tháng dương lịch: `period_start` = ngày 1, `period_end` = ngày cuối tháng                                                 | Ngày `due_day` của tháng đó         |
| `course`    | Một hóa đơn cho cả khóa: từ ngày học viên bắt đầu học (hoặc ngày lớp khai giảng, ngày nào muộn hơn) đến `ends_on` của lớp | Ngày `due_day` của tháng bắt đầu kỳ |

- Hạn đóng **không bao giờ sớm hơn ngày bắt đầu học**. Ví dụ học viên vào ngày 15, `due_day = 10`: hạn đóng kỳ đầu là ngày 15.
- **Không tính theo tỷ lệ**: vào học giữa tháng vẫn đóng đủ `fee_amount` của tháng đó.
- Lớp có `fee_amount = 0` hoặc lớp đã đóng thì không sinh hóa đơn.

Hóa đơn có 3 nguồn (`source`):

| `source`          | Tạo bởi                                                                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auto`            | **Ghi danh mới** (`POST /enrollments`, khi bật cờ, mục 5.1) hoặc **job 02:00 hằng ngày** sinh hóa đơn kỳ hiện tại cho ghi danh đang học chưa có hóa đơn kỳ này |
| `manual`          | Nhân viên tạo tay (`POST /invoices`)                                                                                                                           |
| `opening_balance` | Công nợ cũ chuyển từ sổ giấy, nhập một lần trước ngày dùng hệ thống                                                                                            |

- Một ghi danh có **tối đa một hóa đơn mỗi kỳ** (`409 INVOICE_PERIOD_EXISTS`).
- Ghi danh **bảo lưu** (`paused`) hoặc **kết thúc** (`ended`): không sinh hóa đơn các kỳ sau. Hóa đơn kỳ hiện tại **giữ nguyên**, nhân viên tự xử lý (sửa hạn, hủy…).
- Hóa đơn đã bị **hủy** thì job không sinh lại cho kỳ đó. Muốn thu lại thì tạo hóa đơn thủ công.

## 3. Trạng thái hóa đơn

DB tự tính trạng thái. FE **không** tự suy ra mà đọc `status` trong response.

| `status`    | Nhãn gợi ý   | Khi nào                                                                            |
| ----------- | ------------ | ---------------------------------------------------------------------------------- |
| `unpaid`    | Chưa đóng    | Chưa thu đồng nào, chưa quá hạn                                                    |
| `partial`   | Trả một phần | Đã thu một phần, chưa quá hạn                                                      |
| `overdue`   | Quá hạn      | Còn nợ và **hôm nay đã sau hạn đóng** (đóng một phần mà quá hạn cũng là `overdue`) |
| `paid`      | Đã đóng      | Thu đủ                                                                             |
| `cancelled` | Đã hủy       | Admin hủy                                                                          |

- Hóa đơn chuyển sang Quá hạn **ngay ngày sau hạn đóng**: job chạy lúc 00:05 hằng ngày (và khi server khởi động). Đúng vào ngày hạn đóng thì vẫn chưa quá hạn.
- Thu tiền, hủy phiếu thu hoặc đổi hạn đóng thì `status` được tính lại ngay. Ví dụ hủy phiếu thu của hóa đơn đã đóng đủ thì hóa đơn quay về `partial` / `unpaid` / `overdue`.

## 4. Đối tượng

### 4.1 `Invoice`

```json
{
  "id": "…",
  "code": "HD-2612-0014",
  "student": { "id": "…", "code": "HV-0142", "full_name": "Nguyễn Minh Anh" },
  "class": { "id": "…", "name": "Toán 9A", "branch_id": "…" },
  "enrollment_id": "…",
  "period_start": "2026-12-01",
  "period_end": "2026-12-31",
  "due_date": "2026-12-10",
  "total_amount": 3200000,
  "paid_amount": 1600000,
  "balance": 1600000,
  "status": "partial",
  "source": "auto",
  "note": null,
  "created_at": "2026-12-01T19:00:00.000Z",
  "cancelled_at": null,
  "cancel_reason": null
}
```

| Trường          | Ý nghĩa                                                                     |
| --------------- | --------------------------------------------------------------------------- |
| `code`          | `HD-YYMM-NNNN`, `YYMM` là tháng của `period_start`                          |
| `enrollment_id` | `null` với hóa đơn thủ công không gắn ghi danh và hóa đơn `opening_balance` |
| `paid_amount`   | Tổng các phiếu thu **chưa hủy**                                             |
| `balance`       | Số còn thiếu = `total_amount - paid_amount`; bằng `0` khi hóa đơn đã hủy    |

Tiền là số nguyên VND. FE tự định dạng `3.200.000đ`.

### 4.2 `Payment` (phiếu thu)

```json
{
  "id": "…",
  "invoice_id": "…",
  "receipt_no": "PT-2612-0007",
  "amount": 1600000,
  "method": "cash",
  "paid_on": "2026-12-03",
  "payer_name": "Trần Thị Mai (Mẹ)",
  "note": "Mẹ đóng",
  "collected_by": { "id": "…", "full_name": "Trần Thu Hà" },
  "created_at": "2026-12-03T02:15:00.000Z",
  "voided_at": null,
  "voided_by": null,
  "void_reason": null
}
```

| Trường       | Ý nghĩa                                                               |
| ------------ | --------------------------------------------------------------------- |
| `receipt_no` | Số biên nhận `PT-YYMM-NNNN`, `YYMM` là tháng của `paid_on`            |
| `method`     | `cash` (tiền mặt) \| `transfer` (chuyển khoản)                        |
| `payer_name` | Người nộp tiền, in trên biên nhận; `null` nếu không nhập              |
| `voided_*`   | Khác `null` khi phiếu đã bị hủy. FE hiện phiếu hủy bị gạch, kèm lý do |

Phiếu thu **không sửa, không xóa**, chỉ hủy (Admin) kèm lý do. Muốn sửa số tiền thì hủy phiếu rồi thu lại.

## 5. Endpoint

Quy ước giống các phase trước: thiếu quyền thì `403 FORBIDDEN`, body sai thì `400 VALIDATION_ERROR` kèm `field`.

### 5.1 Thay đổi ở endpoint phase trước

#### `POST /enrollments`: tự tạo hóa đơn kỳ đầu

Khi cờ `auto_invoice_on_enroll` đang bật, ghi danh mới tạo luôn hóa đơn kỳ đầu **trong cùng transaction**. Response có thêm `invoice`:

```json
{
  "data": {
    "id": "…",
    "class_id": "…",
    "student": { "id": "…", "code": "HV-0142", "full_name": "Nguyễn Minh Anh" },
    "…": "…",
    "invoice": {
      "id": "…",
      "code": "HD-2612-0015",
      "period_start": "2026-12-01",
      "period_end": "2026-12-31",
      "due_date": "2026-12-10",
      "total_amount": 3200000,
      "status": "unpaid"
    }
  }
}
```

`invoice` là `null` khi cờ đang tắt hoặc lớp có học phí 0. Gợi ý: sau khi ghi danh, nếu có `invoice` thì hiện nút "Thu tiền ngay", mở thẳng màn thu tiền của hóa đơn đó.

#### `GET /settings`, `PATCH /settings`: cờ `auto_invoice_on_enroll`

- `GET` trả thêm `auto_invoice_on_enroll: boolean`, **mặc định `false`**.
- Admin bật bằng `PATCH /settings` với body `{ "auto_invoice_on_enroll": true }`, sau khi đã chạy script chuyển dữ liệu.

#### `PATCH /enrollments/{id}`

Không đổi request/response. Bảo lưu hoặc kết thúc thì dừng sinh hóa đơn các kỳ sau (mục 2).

#### `GET /students?fee_status=`

- Thêm lọc `fee_status`. Truyền nhiều giá trị cách nhau bằng dấu phẩy, mỗi giá trị là `owing` | `overdue` | `paid`.
- Chip **"Còn nợ học phí"** gọi `?fee_status=owing,overdue`.
- Giáo viên truyền `fee_status` thì nhận `403 FORBIDDEN`.

Trạng thái học phí của **học viên** (gộp mọi hóa đơn chưa hủy):

| `fee_status` | Khi nào                                       |
| ------------ | --------------------------------------------- |
| `overdue`    | Có ít nhất một hóa đơn quá hạn                |
| `owing`      | Còn nợ nhưng chưa có hóa đơn nào quá hạn      |
| `paid`       | Không còn nợ (kể cả học viên chưa có hóa đơn) |

#### `GET /students/{id}`

Admin và nhân viên nhận thêm `fee` (thẻ học phí trên hồ sơ); giáo viên **không có** trường này:

```json
{
  "fee": {
    "status": "paid",
    "outstanding": 0,
    "paid_total": 4800000,
    "next_period": { "period_start": "2026-12-01", "due_date": "2026-12-10", "invoiced": false }
  }
}
```

| Trường        | Ý nghĩa                                                                                             |
| ------------- | --------------------------------------------------------------------------------------------------- |
| `status`      | `overdue` \| `owing` \| `paid` (xem bảng ở `GET /students?fee_status=`)                             |
| `outstanding` | Tổng số còn thiếu của mọi hóa đơn chưa hủy ("Còn thiếu")                                            |
| `paid_total`  | Tổng đã thu trên mọi hóa đơn chưa hủy ("Đã đóng từ đầu khóa")                                       |
| `next_period` | Kỳ tới ("Kỳ tới 10/12"); `null` khi không có kỳ nào sắp tới (bảo lưu, lớp theo khóa đã có hóa đơn…) |

`next_period` lấy cái có `due_date` sớm nhất trong hai nguồn:

- Hóa đơn còn nợ **chưa tới hạn** (`due_date` từ hôm nay trở đi): `invoiced: true`.
- Với lớp thu theo tháng mà ghi danh đang học: tháng đầu tiên **chưa có hóa đơn**, tính theo cấu hình lớp: `invoiced: false`. Hóa đơn này sẽ được tạo vào ngày `period_start` (ngày 1 của tháng), nên FE ghi "Hóa đơn tạo đầu tháng 12".

#### `GET /sessions/{id}/attendance` (và response của `PUT`)

Admin và nhân viên nhận thêm `fee_status` (`owing` | `overdue` | `paid`) trên mỗi dòng `records[]`, để gắn cờ "còn nợ" khi điểm danh. Giáo viên **không có** trường này.

### 5.2 Danh sách và tổng hợp

#### `GET /invoices?status=&period=&q=&class_id=&branch_id=&page=&page_size=`

Quyền: `invoices.read`. Có phân trang.

- `status`: một hoặc nhiều giá trị cách nhau bằng dấu phẩy. Tab "Chưa thu" dùng `?status=overdue,partial,unpaid`, tab "Đã thu" dùng `?status=paid`.
- `period`: kỳ `YYYY-MM` (bộ lọc "Tháng 11/2026"). Lấy hóa đơn có `period_start` nằm trong tháng đó, cùng tháng với `YYMM` trong mã `HD-YYMM-…`. Hóa đơn tháng 11 có hạn 01/12 vẫn thuộc kỳ 11. Hóa đơn theo khóa thuộc kỳ của tháng bắt đầu.
- `q`: ô "Tìm học viên". Tìm theo tên học viên (không cần dấu), mã học viên hoặc mã hóa đơn. Nhiều từ thì phải khớp tất cả.
- `branch_id`: cơ sở của lớp. Cơ sở không được gán thì `403 BRANCH_NOT_ASSIGNED`.
- **Thứ tự theo mức cần xử lý (FEE-03):** `overdue` → `partial` → `unpaid` → `paid` → `cancelled`. Trong cùng trạng thái thì hạn đóng sớm lên trước.

Response: `{ "data": Invoice[], "meta": { "page", "page_size", "total" } }`.

#### `GET /invoices/summary?period=&class_id=&branch_id=`

Quyền: `invoices.read`. Dùng cho các thẻ số liệu và tab đếm trên màn học phí. Lọc giống `GET /invoices` (không có `status`, `q`). `data` luôn đủ 5 trạng thái theo thứ tự cố định; `totals` tính trên các hóa đơn **chưa hủy**:

```json
{
  "data": [
    {
      "status": "unpaid",
      "count": 12,
      "total_amount": 38400000,
      "paid_amount": 0,
      "balance": 38400000
    },
    {
      "status": "partial",
      "count": 3,
      "total_amount": 9600000,
      "paid_amount": 4800000,
      "balance": 4800000
    },
    {
      "status": "overdue",
      "count": 5,
      "total_amount": 16000000,
      "paid_amount": 1600000,
      "balance": 14400000
    },
    {
      "status": "paid",
      "count": 40,
      "total_amount": 128000000,
      "paid_amount": 128000000,
      "balance": 0
    },
    { "status": "cancelled", "count": 1, "total_amount": 3200000, "paid_amount": 0, "balance": 0 }
  ],
  "totals": {
    "count": 60,
    "total_amount": 192000000,
    "paid_amount": 134400000,
    "balance": 57600000,
    "owing_count": 20,
    "owing_students": 18
  }
}
```

Map sang màn "Học phí" (`?period=2026-11`):

| Thẻ / tab trên UI                            | Lấy từ                                                               |
| -------------------------------------------- | -------------------------------------------------------------------- |
| "Phải thu tháng 11 · 248,5 tr · 172 hóa đơn" | `totals.total_amount`, `totals.count`                                |
| "Đã thu · 216,1 tr · 151 hóa đơn"            | `totals.paid_amount`; số hóa đơn: `count` của dòng `paid`            |
| "Còn phải thu · 32,4 tr · 21 học viên"       | `totals.balance`, `totals.owing_students` (mỗi học viên đếm một lần) |
| "Quá hạn · 6 hóa đơn"                        | `count` của dòng `overdue`                                           |
| Tab "Chưa thu · N"                           | `totals.owing_count` (số hóa đơn, khớp số dòng của tab)              |

#### `GET /students/{id}/invoices`

Quyền: `invoices.read`. **Không phân trang**: trả mọi hóa đơn của học viên (kể cả đã hủy), kỳ mới nhất lên trước, kèm trạng thái học phí của học viên.

```json
{
  "data": [ Invoice, … ],
  "fee": { "status": "owing", "outstanding": 1600000, "paid_total": 3200000, "next_period": { … } }
}
```

`fee` giống hệt `fee` của `GET /students/{id}`.

Học viên ngoài phạm vi thì `404 STUDENT_NOT_FOUND`.

### 5.3 Hóa đơn

#### `GET /invoices/{id}`

Quyền: `invoices.read`. Trả `Invoice` kèm:

- `guardian`: phụ huynh chính của học viên (không có ai là chính thì lấy người đầu tiên), cho dòng "Phụ huynh · SĐT" trên panel chi tiết. `null` nếu học viên chưa có phụ huynh.

  ```json
  { "id": "…", "full_name": "Trần Thị Mai", "phone": "0903118552", "relation": "Mẹ" }
  ```

- `payments: Payment[]`: gồm cả phiếu đã hủy, cũ nhất lên trước.

#### `POST /invoices`

Quyền: `invoices.manage`. Nhận `Idempotency-Key`. Tạo hóa đơn thủ công (`source: "manual"`).

```json
{
  "student_id": "…",
  "class_id": "…",
  "enrollment_id": "…",
  "period_start": "2026-12-01",
  "period_end": "2026-12-31",
  "due_date": "2026-12-10",
  "total_amount": 3200000,
  "note": "Phí tài liệu"
}
```

- `enrollment_id`, `note`: không bắt buộc. Có `enrollment_id` thì hóa đơn được tính là hóa đơn của kỳ đó (chặn trùng kỳ).
- Học viên phải đã từng ghi danh vào lớp: nếu không thì `422 STUDENT_NOT_IN_CLASS` (`field: "class_id"`).
- `enrollment_id` không thuộc học viên và lớp đó thì `422 ENROLLMENT_NOT_FOUND`.
- `period_end < period_start` thì `422 VALIDATION_ERROR` (`field: "period_end"`).
- Ghi danh đã có hóa đơn cho kỳ có `period_start` này thì `409 INVOICE_PERIOD_EXISTS`.

Response `201`: `Invoice` kèm `guardian` và `payments: []`. `PATCH` và `cancel` bên dưới trả cùng dạng này.

#### `PATCH /invoices/{id}`

Quyền: `invoices.manage`. Body có ít nhất một trong `due_date` và `note` (`note: null` để xóa ghi chú). Trả `Invoice` kèm `payments`, với `status` đã tính lại theo hạn mới (ví dụ dời hạn của hóa đơn quá hạn ra sau hôm nay thì hóa đơn hết quá hạn). Hóa đơn đã hủy thì `409 INVOICE_CANCELLED`.

#### `POST /invoices/{id}/cancel`

Quyền: `invoices.admin`. Body `{ "reason": "Học viên nghỉ trước khi học" }`, bắt buộc có lý do.

- Hóa đơn còn phiếu thu chưa hủy thì `409 INVOICE_HAS_PAYMENTS`. FE hướng dẫn: hủy các phiếu thu trước.
- Đã hủy rồi thì `409 INVOICE_CANCELLED`.

Trả `Invoice` kèm `payments`, với `status: "cancelled"`.

### 5.4 Thu tiền

#### `POST /invoices/{id}/payments`

Quyền: `invoices.manage`. **Luôn gửi `Idempotency-Key`**: mạng lỗi thì thử lại với **cùng key** để không thu trùng.

```json
{
  "amount": 1600000,
  "method": "cash",
  "paid_on": "2026-12-03",
  "payer_name": "Trần Thị Mai (Mẹ)",
  "note": "Mẹ đóng"
}
```

- `payer_name`: không bắt buộc, tối đa 100 ký tự. In ở dòng "Người nộp" và dưới chữ ký "Người nộp tiền" trên biên nhận. Gợi ý FE điền sẵn từ `guardian` của hóa đơn: `"{full_name} ({relation})"`.

- `amount`: số nguyên > 0. Thu một phần được.
- `paid_on`: không bắt buộc, mặc định hôm nay. Không được sau hôm nay (`422`, `field: "paid_on"`).
- `amount` lớn hơn số còn thiếu thì `409 PAYMENT_EXCEEDS_BALANCE`, kèm số còn thiếu để FE điền sẵn:

```json
{
  "error": {
    "code": "PAYMENT_EXCEEDS_BALANCE",
    "message": "Vượt số còn thiếu 1.600.000đ. Nhập tối đa 1.600.000đ.",
    "field": "amount",
    "balance": 1600000
  }
}
```

- Hóa đơn đã đóng đủ thì cũng nhận mã này, với `balance: 0`.
- Hóa đơn đã hủy thì `409 INVOICE_CANCELLED`.

Response `201`: `Payment` kèm `invoice` (Invoice **sau khi** thu, trạng thái đã cập nhật):

```json
{ "data": { "id": "…", "receipt_no": "PT-2612-0007", "amount": 1600000, "…": "…", "invoice": Invoice } }
```

#### `POST /payments/{id}/void`

Quyền: `invoices.admin`. Body `{ "reason": "Thu nhầm học viên" }`, bắt buộc có lý do.

- Phiếu đã hủy rồi thì `409 PAYMENT_IMMUTABLE`.
- Hệ thống tự ghi nhật ký thao tác (`audit_logs`, `action: "payment.void"`).

Response: `Payment` (đã có `voided_*`) kèm `invoice` sau khi hủy.

#### `GET /payments/{id}/receipt?format=pdf|png`

Quyền: `invoices.read`. Mặc định `format=pdf`.

| `format` | `Content-Type`    | Nội dung                                           |
| -------- | ----------------- | -------------------------------------------------- |
| `pdf`    | `application/pdf` | Khổ A5 dọc (148 × 210 mm), để in                   |
| `png`    | `image/png`       | 839 × 1191 px (A5 ở 2x), để gửi phụ huynh qua Zalo |

- Header `Content-Disposition: inline; filename="PT-2612-0007.pdf"`.
- Biên nhận gồm: tên trung tâm và cơ sở, số biên nhận, ngày thu, học viên, lớp, mã hóa đơn, kỳ học phí, người nộp (nếu có), hình thức, ghi chú, tổng hóa đơn, **đã thu trước đó**, **số tiền thu lần này**, **còn lại** (tính tại thời điểm thu), chỗ ký của người nộp và người thu.
- Phiếu đã hủy vẫn in được, có dòng đỏ "ĐÃ HỦY – lý do".
- Endpoint cần Bearer token, nên **không** dùng thẳng URL trong `<img src>` / `<a href>`. Hãy `fetch` với header `Authorization`, lấy `blob()`, rồi:
  - In: `URL.createObjectURL(blob)` → mở trong iframe ẩn hoặc tab mới → `print()`.
  - Lưu / chia sẻ ảnh: tạo `<a download="PT-2612-0007.png">` từ object URL, hoặc dùng `navigator.share({ files: [...] })` trên điện thoại.

### 5.5 Sinh hóa đơn

#### `POST /invoices/generate`

Quyền: `invoices.admin`. Không có body. Chạy ngay việc của job 02:00: sinh hóa đơn kỳ hiện tại cho mọi ghi danh đang học chưa có hóa đơn kỳ này. Chạy lại không tạo trùng.

```json
{ "data": { "created": 12 } }
```

## 6. Ẩn thông tin học phí với giáo viên

| Chỗ                                                          | Admin / Nhân viên | Giáo viên       |
| ------------------------------------------------------------ | ----------------- | --------------- |
| `/invoices*`, `/payments*`, `/students/{id}/invoices`        | ✓                 | `403 FORBIDDEN` |
| `GET /students?fee_status=`                                  | ✓                 | `403 FORBIDDEN` |
| `GET /students/{id}` → `fee`                                 | ✓                 | Không có trường |
| `GET/PUT /sessions/{id}/attendance` → `records[].fee_status` | ✓                 | Không có trường |
| `fee_amount`, `fee_cycle`, `due_day` của lớp                 | ✓ (phase 1)       | Không có trường |

FE kiểm tra **có trường hay không** (`'fee' in data`) để ẩn cột / badge, thay vì dựa vào vai trò.

## 7. Luồng gợi ý

**Thu tiền tại quầy (nhân viên):**

1. Trên màn học phí, gõ vào ô "Tìm học viên" → `GET /invoices?q=…&status=overdue,partial,unpaid`. Hoặc từ hồ sơ học viên → `GET /students/{id}/invoices`.
2. Chọn hóa đơn → màn thu tiền điền sẵn `amount = balance` và `payer_name` từ `guardian`; nhân viên có thể sửa số tiền nhỏ hơn để thu một phần.
3. Sinh một `Idempotency-Key` (UUID) **khi mở form**, giữ nguyên key khi bấm lại hoặc thử lại.
4. `POST /invoices/{id}/payments` → nhận `receipt_no` và `invoice` mới → cập nhật dòng hóa đơn tại chỗ, không cần tải lại.
5. Nút "In biên nhận" (PDF) và "Gửi ảnh" (PNG) gọi `GET /payments/{id}/receipt`.
6. Gặp `PAYMENT_EXCEEDS_BALANCE` thì điền `error.balance` vào ô số tiền.

**Hủy phiếu thu nhầm (Admin):** `POST /payments/{id}/void` với lý do → dùng `invoice` trong response để cập nhật trạng thái hóa đơn.

**Màn danh sách học phí:** `GET /invoices/summary?period=2026-11` cho các thẻ và tab đếm, `GET /invoices?period=2026-11&status=…` cho bảng. Đổi bộ lọc tháng, lớp hoặc cơ sở thì gọi lại cả hai; `q` chỉ áp cho bảng.

## 8. Bảng mã lỗi mới

Bổ sung cho các bảng ở phase 0, 1, 2.

| HTTP | `code`                    | Ý nghĩa                                         | FE xử lý                                  |
| ---- | ------------------------- | ----------------------------------------------- | ----------------------------------------- |
| 404  | `INVOICE_NOT_FOUND`       | Hóa đơn không tồn tại hoặc ngoài phạm vi        | Toast, quay về danh sách                  |
| 404  | `PAYMENT_NOT_FOUND`       | Phiếu thu không tồn tại hoặc ngoài phạm vi      | Toast                                     |
| 409  | `PAYMENT_EXCEEDS_BALANCE` | Thu vượt số còn thiếu; có `balance`             | Báo tại ô `amount`, điền sẵn `balance`    |
| 409  | `INVOICE_CANCELLED`       | Thu tiền / sửa / hủy trên hóa đơn đã hủy        | Tải lại hóa đơn                           |
| 409  | `INVOICE_HAS_PAYMENTS`    | Hủy hóa đơn còn phiếu thu                       | Hiện `message`, gợi ý hủy phiếu thu trước |
| 409  | `PAYMENT_IMMUTABLE`       | Hủy lại phiếu thu đã hủy                        | Tải lại hóa đơn                           |
| 409  | `INVOICE_PERIOD_EXISTS`   | Ghi danh đã có hóa đơn cho kỳ này               | Báo tại `period_start`                    |
| 422  | `STUDENT_NOT_IN_CLASS`    | Tạo hóa đơn cho lớp học viên chưa từng ghi danh | Báo tại `class_id`                        |
| 422  | `ENROLLMENT_NOT_FOUND`    | `enrollment_id` không thuộc học viên và lớp     | Báo tại `enrollment_id`                   |

Mã đã có từ phase trước dùng lại ở đây: `STUDENT_NOT_FOUND`, `CLASS_NOT_FOUND`, `BRANCH_NOT_ASSIGNED`, `IDEMPOTENCY_KEY_REUSED`, `IDEMPOTENCY_IN_PROGRESS`.

## 9. Ràng buộc nhập liệu

| Trường                                              | Ràng buộc                                                               |
| --------------------------------------------------- | ----------------------------------------------------------------------- |
| `total_amount`, `amount`                            | Số nguyên VND > 0                                                       |
| `period_start`, `period_end`, `due_date`, `paid_on` | `YYYY-MM-DD`; `period_end >= period_start`; `paid_on` không sau hôm nay |
| `method`                                            | `cash` \| `transfer`                                                    |
| `reason`                                            | 1–500 ký tự, không chỉ có khoảng trắng                                  |
| `note`                                              | Tối đa 500 ký tự, có thể `null`                                         |
| `status` (lọc)                                      | `unpaid`, `partial`, `overdue`, `paid`, `cancelled`                     |
| `fee_status` (lọc)                                  | `owing`, `overdue`, `paid`                                              |
| `period` (lọc)                                      | `YYYY-MM`                                                               |
| `q` (lọc)                                           | Tối đa 100 ký tự                                                        |
| `payer_name`                                        | Tối đa 100 ký tự, có thể `null`                                         |
| `format` (biên nhận)                                | `pdf` \| `png`                                                          |

## 10. Trước ngày bật (vận hành, không phải việc của FE)

Backend chạy script một lần `pnpm fees:migrate --file cong-no.xlsx [--dry-run]`:

1. Sinh hóa đơn kỳ hiện tại cho mọi ghi danh đang học.
2. Nhập công nợ cũ từ file Excel của trung tâm, mỗi học viên còn nợ được một hóa đơn `source: "opening_balance"`. File có các cột: `Mã HV`, `Lớp` (bỏ trống được nếu học viên chỉ học một lớp), `Số tiền nợ`, `Hạn đóng` (dd/mm/yyyy, bỏ trống thì là ngày chạy), `Ghi chú`.
3. Chạy `--dry-run` trên bản sao DB, đối chiếu tổng công nợ in ra với sổ của trung tâm, rồi mới chạy thật và bật `auto_invoice_on_enroll`.

FE hiển thị hóa đơn `opening_balance` như hóa đơn thường. Gợi ý ghi nhãn "Công nợ cũ" theo `source`.

## 11. Chưa có ở phase 3

- Dòng "Bằng chữ" (số tiền viết bằng chữ) và số điện thoại trung tâm trên biên nhận.
- Hoàn tiền, giảm trừ, học bổng theo phần trăm: chưa có, hiện xử lý bằng hủy rồi tạo hóa đơn thủ công.
- Doanh thu, báo cáo thu theo kỳ: phase 4.
- Nhắc phụ huynh đóng học phí: phase 5.
