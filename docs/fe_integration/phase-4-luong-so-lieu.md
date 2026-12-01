# Tích hợp FE – Phase 4: Lương và số liệu

Tài liệu cho frontend app vận hành. Mô tả đúng hành vi API đang chạy. Đọc trước [phase-0-nen-tang.md](./phase-0-nen-tang.md) (xác thực, lỗi, phân trang). Nghiệp vụ xem [phase-4-luong-so-lieu.md](../features/api/phase-4-luong-so-lieu.md).

Việc chính của phase này: Admin **chốt lương giáo viên** theo tháng từ các buổi đã điểm danh; màn **Tổng quan**, **Báo cáo tháng**, **chuông thông báo** và **Nhật ký thao tác**.

Mọi số tiền là số nguyên VND, tháng theo dạng `YYYY-MM`, ngày giờ tính theo giờ Việt Nam.

## 1. Quyền mới

| Mã quyền          | Admin | Nhân viên | Giáo viên | Dùng cho                                        |
| ----------------- | :---: | :-------: | :-------: | ----------------------------------------------- |
| `payroll.manage`  |   ✓   |           |           | Mọi endpoint `/payroll/*`                       |
| `dashboard.read`  |   ✓   |     ✓     |           | `GET /dashboard` (nhân viên không có doanh thu) |
| `reports.read`    |   ✓   |           |           | `GET /reports/monthly*`                         |
| `audit_logs.read` |   ✓   |           |           | `GET /audit-logs`                               |

`GET /dashboard/todo` và `/notifications*` không cần mã quyền riêng: ai đăng nhập app vận hành cũng gọi được, API tự giới hạn nội dung theo vai trò.

Bảng lương **chỉ Admin** xem được, cho tới khi business quyết định có cho nhân viên xem hay không.

## 2. Lương

### 2.1 Cách tính

- Chỉ **buổi đã điểm danh** (không hủy) mới được tính lương. Buổi đã qua giờ mà chưa điểm danh **không** được tính, API trả trong `alerts.unattended_sessions` để cảnh báo trước khi duyệt.
- Đơn giá dùng là đơn giá **có hiệu lực tại cuối tháng** của giáo viên đó.
  - `rate_type = hour`: thành tiền = tổng giờ dạy × đơn giá (làm tròn một lần cho cả tháng).
  - `rate_type = session`: thành tiền = số buổi × đơn giá.
- **Dạy thay** được tính cho **người dạy thực tế** (giáo viên của buổi học). Một buổi là dạy thay khi giáo viên của buổi khác giáo viên của ca học cố định sinh ra buổi đó, hoặc không phụ trách lớp.
- Kỳ **chờ duyệt** (`pending`): số tạm tính, thay đổi theo điểm danh. Kỳ **đã duyệt** (`approved`): số đã chốt (snapshot), đổi đơn giá sau đó không làm đổi số đã chốt.

### 2.2 Endpoint

| Method | Path                                     | Mô tả                                          |
| ------ | ---------------------------------------- | ---------------------------------------------- |
| GET    | `/payroll/periods`                       | Danh sách kỳ, mới nhất trước, có phân trang    |
| GET    | `/payroll/periods/{month}`               | Bảng lương tháng + cảnh báo                    |
| GET    | `/payroll/periods/{month}/teachers/{id}` | Các buổi được tính lương của một giáo viên     |
| POST   | `/payroll/periods/{month}/approve`       | Duyệt và khóa kỳ (không có body)               |
| POST   | `/payroll/periods/{month}/reopen`        | Mở lại kỳ đã duyệt, body `{ "reason": "..." }` |

Tháng chưa có dữ liệu vẫn gọi được `GET /payroll/periods/{month}`: trả kỳ `pending` rỗng.

**`GET /payroll/periods`** liệt kê tháng đã có buổi đã điểm danh hoặc đã từng duyệt:

```json
{
  "data": [
    {
      "month": "2026-10",
      "status": "pending",
      "approved_at": null,
      "approved_by": null,
      "teachers": 5,
      "sessions": 99,
      "hours": 148.5,
      "amount": 39750000,
      "missing_rate_teachers": 1
    }
  ],
  "meta": { "page": 1, "page_size": 20, "total": 3 }
}
```

**`GET /payroll/periods/{month}`**:

```json
{
  "data": {
    "month": "2026-10",
    "status": "pending",
    "approved_at": null,
    "approved_by": null,
    "can_approve": false,
    "totals": {
      "teachers": 5,
      "sessions": 99,
      "hours": 148.5,
      "amount": 39750000,
      "substitute_sessions": 3
    },
    "items": [
      {
        "teacher": { "id": "…", "full_name": "Trần Thu Hà", "honorific": "co", "subject": "Toán" },
        "sessions_count": 34,
        "hours": 51,
        "substitute_sessions": 1,
        "rate_type": "hour",
        "rate": 300000,
        "amount": 15300000
      },
      {
        "teacher": {
          "id": "…",
          "full_name": "Vũ Thanh Mai",
          "honorific": "co",
          "subject": "Hóa học"
        },
        "sessions_count": 8,
        "hours": 12,
        "substitute_sessions": 0,
        "rate_type": null,
        "rate": null,
        "amount": null
      }
    ],
    "alerts": {
      "missing_rate_teachers": [{ "id": "…", "full_name": "Vũ Thanh Mai", "honorific": "co" }],
      "unattended_sessions": [
        {
          "id": "…",
          "starts_at": "2026-10-18T11:00:00.000Z",
          "local_date": "2026-10-18",
          "class": { "id": "…", "name": "Toán 8B" },
          "teacher": { "id": "…", "full_name": "Lê Minh Quân" }
        }
      ]
    }
  }
}
```

- `rate = null` / `amount = null`: giáo viên chưa có đơn giá → hiện "Chưa có đơn giá". `totals.amount` tính các dòng này là 0.
- `can_approve`: `true` khi kỳ đang chờ duyệt, tháng đã kết thúc và không còn giáo viên thiếu đơn giá. Buổi chưa điểm danh **chỉ cảnh báo**, không chặn duyệt.
- Kỳ đã duyệt: `alerts.missing_rate_teachers` luôn rỗng; `alerts.unattended_sessions` vẫn trả để biết buổi nào không được tính.

**`GET /payroll/periods/{month}/teachers/{id}`**:

```json
{
  "data": {
    "month": "2026-10",
    "status": "pending",
    "teacher": { "id": "…", "full_name": "Trần Thu Hà", "honorific": "co", "subject": "Toán" },
    "summary": {
      "sessions_count": 34,
      "hours": 51,
      "substitute_sessions": 1,
      "rate_type": "hour",
      "rate": 300000,
      "amount": 15300000
    },
    "sessions": [
      {
        "id": "…",
        "starts_at": "2026-10-07T11:00:00.000Z",
        "local_date": "2026-10-07",
        "duration_min": 90,
        "kind": "regular",
        "class": { "id": "…", "name": "Vật lý 8A" },
        "is_substitute": true,
        "substitute_for": { "id": "…", "full_name": "Lê Minh Quân", "honorific": "thay" },
        "amount": 450000
      }
    ]
  }
}
```

- `substitute_for`: giáo viên của ca cố định mà buổi này dạy thay; `null` nếu không xác định được (ví dụ buổi bù do giáo viên ngoài lớp dạy).
- `sessions[].amount` chỉ để hiển thị từng dòng. Với đơn giá theo giờ, cộng các dòng có thể lệch `summary.amount` vài đồng vì làm tròn; **số chính thức là `summary.amount`**.
- Giáo viên không có buổi nào trong tháng: `summary` toàn 0, `sessions: []`. Giáo viên không tồn tại: `404 TEACHER_NOT_FOUND`.

**Duyệt / mở lại** trả lại đúng object của `GET /payroll/periods/{month}` sau khi đổi trạng thái.

### 2.3 Lỗi

| HTTP | `code`                           | Khi nào                                                                                           |
| ---- | -------------------------------- | ------------------------------------------------------------------------------------------------- |
| 409  | `PAYROLL_MISSING_RATE`           | Duyệt khi còn giáo viên chưa có đơn giá. Có thêm `error.teachers: [{ id, full_name, honorific }]` |
| 409  | `PAYROLL_ALREADY_APPROVED`       | Duyệt kỳ đã duyệt                                                                                 |
| 409  | `PAYROLL_PERIOD_NOT_ENDED`       | Duyệt tháng hiện tại hoặc tháng tương lai. Chỉ duyệt được từ ngày 1 tháng sau                     |
| 422  | `PAYROLL_REOPEN_REASON_REQUIRED` | Mở lại không có lý do hoặc lý do toàn khoảng trắng (`field: "reason"`)                            |
| 409  | `PAYROLL_NOT_APPROVED`           | Mở lại kỳ chưa duyệt                                                                              |
| 400  | `VALIDATION_ERROR`               | `month` sai dạng `YYYY-MM`                                                                        |

Duyệt và mở lại đều được ghi vào nhật ký thao tác (lý do mở lại nằm trong `new_value.reason`).

### 2.4 Khóa kỳ: `PAYROLL_LOCKED` ở các màn phase 1–2

Khi một tháng đã duyệt, các thao tác sau trả `409 PAYROLL_LOCKED` kèm `error.month` (`"2026-10"`):

| Thao tác                         | Bị chặn khi                                                    |
| -------------------------------- | -------------------------------------------------------------- |
| `PUT /sessions/{id}/attendance`  | Buổi thuộc tháng đã duyệt (kể cả buổi **chưa** từng điểm danh) |
| `PATCH /attendance-records/{id}` | Buổi thuộc tháng đã duyệt                                      |
| `POST /sessions`                 | `starts_at` rơi vào tháng đã duyệt                             |
| `PATCH /sessions/{id}`           | Ngày cũ **hoặc** ngày mới của buổi rơi vào tháng đã duyệt      |
| `POST /sessions/{id}/cancel`     | Buổi thuộc tháng đã duyệt                                      |
| `POST /sessions/bulk-cancel`     | Khoảng `from`–`to` chạm vào tháng đã duyệt (chặn cả yêu cầu)   |
| `POST /teachers/{id}/rates`      | `effective_from` rơi vào tháng đã duyệt                        |

Gợi ý hiển thị: "Kỳ lương tháng 10/2026 đã duyệt. Mở lại kỳ lương trước khi sửa." (đúng `error.message`). Mở lại kỳ thì các thao tác trên dùng lại bình thường; duyệt lại sẽ tính lương từ đầu.

## 3. Tổng quan

### 3.1 `GET /dashboard?branch_id=`

Admin, nhân viên. Không truyền `branch_id`: Admin lấy toàn trung tâm, nhân viên lấy các cơ sở được gán. Truyền cơ sở không được gán → `403 BRANCH_NOT_ASSIGNED`. Giáo viên → `403 FORBIDDEN`.

```json
{
  "data": {
    "revenue": { "amount": 248500000, "previous_month": 229200000, "change_pct": 8.4 },
    "debt": { "amount": 32400000, "students": 21, "overdue_invoices": 6 },
    "students": { "active": 214, "new_enrollments_this_month": 8 },
    "attendance_this_week": { "rate": 93, "checkins": 412 }
  }
}
```

| Ô                      | Cách tính                                                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `revenue`              | **Chỉ Admin nhận**, nhân viên không có key này. Tổng hóa đơn (không hủy) có kỳ bắt đầu trong tháng hiện tại; `previous_month` là cùng chỉ số của cả tháng trước; `change_pct` = % thay đổi, `null` khi tháng trước bằng 0 |
| `debt`                 | Tổng còn thiếu của hóa đơn chưa đóng đủ; số học viên đang nợ; số **hóa đơn** quá hạn                                                                                                                                      |
| `students`             | Số học viên có ghi danh đang học (`active`); số ghi danh có ngày bắt đầu trong tháng hiện tại                                                                                                                             |
| `attendance_this_week` | Tuần thứ Hai–Chủ nhật hiện tại: (Có mặt + Trễ) ÷ tổng lượt điểm danh, đơn vị %; `null` khi chưa có lượt nào                                                                                                               |

Phạm vi theo cơ sở của **lớp** (hóa đơn, ghi danh, buổi học). Mục tiêu doanh thu trên mockup chưa có trong API.

### 3.2 `GET /dashboard/todo?branch_id=`

Mọi vai trò. Chỉ trả các mục đang có việc, theo thứ tự hiển thị; `total` là số mục (con số trên tiêu đề "Cần xử lý hôm nay").

```json
{
  "data": {
    "total": 3,
    "items": [
      { "type": "overdue_invoices", "count": 6, "amount": 7900000 },
      {
        "type": "unattended_sessions",
        "count": 1,
        "sessions": [
          {
            "id": "…",
            "starts_at": "2026-11-23T10:30:00.000Z",
            "class": { "id": "…", "name": "Toán 9A" }
          }
        ]
      },
      {
        "type": "payroll_pending",
        "count": 1,
        "month": "2026-10",
        "amount": 39750000,
        "teachers": 5
      },
      {
        "type": "missing_rates",
        "count": 1,
        "teachers": [{ "id": "…", "full_name": "Vũ Thanh Mai" }]
      }
    ]
  }
}
```

| `type`                | Ai nhận          | Nội dung                                                                                                                                                                                      |
| --------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `overdue_invoices`    | Admin, nhân viên | Số hóa đơn quá hạn và tổng còn thiếu                                                                                                                                                          |
| `unattended_sessions` | Mọi vai trò      | Buổi đã qua giờ bắt đầu mà chưa điểm danh, từ ngày 1 tháng trước tới giờ; tối đa 10 buổi gần nhất trong `sessions`, `count` là tổng. Giáo viên chỉ thấy buổi lớp mình hoặc buổi mình dạy thay |
| `payroll_pending`     | Admin            | Kỳ lương **tháng trước** chưa duyệt (khi có buổi đã điểm danh)                                                                                                                                |
| `missing_rates`       | Admin            | Giáo viên có buổi trong kỳ chưa duyệt (tháng trước, tháng này) nhưng chưa có đơn giá                                                                                                          |

## 4. Báo cáo tháng (Admin)

### 4.1 `GET /reports/monthly?month=YYYY-MM&branch_id=`

Không truyền `branch_id` = toàn trung tâm. Báo cáo các cơ sở cộng lại bằng báo cáo toàn trung tâm (riêng `payroll_total` có thể lệch vài đồng do làm tròn theo buổi khi chia theo cơ sở).

```json
{
  "data": {
    "month": "2026-10",
    "branch_id": null,
    "revenue_recognized": 231200000,
    "collected": 224800000,
    "carried_debt": 18600000,
    "payroll_total": 39750000,
    "avg_class_size": 14.2,
    "attendance_rate": 92.7
  }
}
```

| Trường               | Cách tính                                                                  |
| -------------------- | -------------------------------------------------------------------------- |
| `revenue_recognized` | Tổng hóa đơn có kỳ thuộc tháng                                             |
| `collected`          | Tổng phiếu thu có ngày thu trong tháng, kể cả trả nợ tháng trước           |
| `carried_debt`       | Tổng còn thiếu lúc 23:59 ngày cuối tháng                                   |
| `payroll_total`      | Chỉ tính kỳ lương **đã duyệt**; tháng chưa duyệt = 0                       |
| `avg_class_size`     | Ghi danh còn hiệu lực cuối tháng ÷ số lớp đang mở; `null` khi không có lớp |
| `attendance_rate`    | (Có mặt + Trễ) ÷ tổng lượt điểm danh trong tháng, %; `null` khi chưa có    |

### 4.2 `GET /reports/monthly/classes?month=YYYY-MM&branch_id=`

```json
{
  "data": [
    {
      "class": { "id": "…", "name": "Toán 9A", "branch_id": "…" },
      "teachers": [{ "id": "…", "full_name": "Trần Thu Hà", "honorific": "co" }],
      "enrolled": 18,
      "sessions_held": 9,
      "attendance_rate": 95.1,
      "revenue_recognized": 28800000
    }
  ]
}
```

Liệt kê mọi lớp của phạm vi (kể cả lớp không có buổi trong tháng), sắp theo tên lớp. `enrolled` = ghi danh còn hiệu lực ngày cuối tháng; `sessions_held` = buổi đã điểm danh.

## 5. Thông báo (chuông)

| Method | Path                       | Mô tả                                            |
| ------ | -------------------------- | ------------------------------------------------ |
| GET    | `/notifications?unread=`   | Thông báo của tôi, mới nhất trước, có phân trang |
| POST   | `/notifications/{id}/read` | Đánh dấu đã đọc, trả lại thông báo               |
| POST   | `/notifications/read-all`  | Đánh dấu tất cả đã đọc, trả `{ "updated": 2 }`   |

```json
{
  "data": [
    {
      "id": "…",
      "type": "overdue_invoices",
      "title": "6 hóa đơn quá hạn",
      "body": "Tổng 7.900.000đ chưa thu",
      "payload": {
        "type": "overdue_invoices",
        "count": 6,
        "amount": 7900000,
        "date": "2026-11-23"
      },
      "read_at": null,
      "created_at": "2026-11-23T00:00:00.000Z"
    }
  ],
  "meta": { "page": 1, "page_size": 20, "total": 4, "unread": 2 }
}
```

- `meta.unread` là số chưa đọc (cho badge), không phụ thuộc bộ lọc `unread`.
- Thông báo của người khác → `404 NOTIFICATION_NOT_FOUND`. Đọc lại thông báo đã đọc giữ nguyên `read_at` lần đầu.
- `payload` là đúng mục của `/dashboard/todo` lúc tạo, kèm `date`; FE dùng `type` để điều hướng.

**Job `notify-todo`** chạy 07:00 hằng ngày (và khi server khởi động): mỗi người nhận một thông báo cho mỗi mục của `/dashboard/todo` của họ, tối đa một lần mỗi loại mỗi ngày. Chạy tay: `pnpm job:notify-todo`.

## 6. Nhật ký thao tác (Admin)

`GET /audit-logs?action=&actor_id=&entity_type=&entity_id=&from=&to=&page=&page_size=`

`from`, `to` là ngày (giờ Việt Nam), tính cả hai đầu.

```json
{
  "data": [
    {
      "id": 42,
      "created_at": "2026-11-03T01:55:00.000Z",
      "actor": { "id": "…", "full_name": "Nguyễn Lan", "role": "admin" },
      "action": "payroll.approve",
      "entity_type": "payroll_period",
      "entity_id": "…",
      "old_value": null,
      "new_value": { "total": 39750000, "period": "2026-10-01" }
    }
  ],
  "meta": { "page": 1, "page_size": 20, "total": 120 }
}
```

`actor` là `null` với thao tác hệ thống. Các `action` đang được ghi: `payroll.approve`, `payroll.reopen`, `payment.void`, `attendance.update`, cùng các thao tác tài khoản từ phase 0: `user.role_change`, `user.status_change`, `user.password_reset`, `user.branch_add`, `user.branch_remove`. FE tự dựng câu mô tả từ `action`, `old_value`, `new_value`.
