# Tích hợp FE – Phase 1: Dữ liệu gốc

Tài liệu cho frontend app vận hành. Mô tả đúng hành vi API đang chạy. Đọc [phase-0-nen-tang.md](./phase-0-nen-tang.md) trước: base URL, xác thực, định dạng response và lỗi, phân trang, `Idempotency-Key` đều giữ nguyên, tài liệu này không nhắc lại. Nghiệp vụ xem [phase-1-du-lieu-goc.md](../features/api/phase-1-du-lieu-goc.md).

Phase này cho trung tâm nhập giáo viên, lớp, lịch cố định, học viên, phụ huynh và ghi danh. Ghi danh **chưa** tạo hóa đơn (phase 3 mới có).

## 1. Quyền mới

Lấy từ `GET /me` → `data.permissions`, cùng cách dùng như phase 0.

| Mã quyền               | Admin | Nhân viên | Giáo viên | Dùng cho                                            |
| ---------------------- | :---: | :-------: | :-------: | --------------------------------------------------- |
| `teachers.read`        |   ✓   |     ✓     |           | Danh sách, hồ sơ giáo viên                          |
| `teachers.manage`      |   ✓   |           |           | Thêm, sửa giáo viên                                 |
| `teacher_rates.manage` |   ✓   |           |           | Xem và thêm đơn giá                                 |
| `classes.read`         |   ✓   |     ✓     |     ✓     | Lớp, lịch cố định, danh sách học viên của lớp       |
| `classes.manage`       |   ✓   |     ✓     |           | Tạo, sửa lớp; giáo viên phụ trách; lịch cố định     |
| `students.read`        |   ✓   |     ✓     |     ✓     | Danh sách, hồ sơ học viên                           |
| `students.manage`      |   ✓   |     ✓     |           | Thêm, sửa, nhập Excel học viên; phụ huynh; ghi danh |

## 2. Phạm vi dữ liệu

Phạm vi được áp tự động ở mọi endpoint. Bản ghi ngoài phạm vi trả `404` như không tồn tại.

|           | Admin  | Nhân viên                                                                                                                 | Giáo viên                                |
| --------- | ------ | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Lớp       | Tất cả | Lớp thuộc cơ sở được gán                                                                                                  | Chỉ lớp mình phụ trách                   |
| Học viên  | Tất cả | Học viên có **cơ sở quản lý** thuộc cơ sở được gán, **hoặc** đang học (ghi danh chưa kết thúc) ở lớp thuộc cơ sở được gán | Chỉ học viên đang học lớp mình phụ trách |
| Giáo viên | Tất cả | Tất cả (danh sách lớp trong hồ sơ chỉ gồm lớp thuộc cơ sở được gán)                                                       | Không xem được                           |

Mỗi học viên có một **cơ sở quản lý** (`branch_id`), chọn khi thêm học viên. Học viên tạo qua ghi danh thì lấy cơ sở của lớp.

**Ẩn trường với Giáo viên:** API không trả về các trường sau (key không có trong JSON, không phải `null`):

- Học viên: `phone`.
- Phụ huynh: `phone`, `zalo_id`.
- Lớp: `fee_amount`, `fee_cycle`, `due_day`.

FE nên kiểm tra key có tồn tại hay không, thay vì dựa vào vai trò.

## 3. Tìm kiếm học viên

`GET /students?q=` tìm **không dấu, không phân biệt hoa thường**, theo từng từ (mọi từ phải khớp, không cần đúng thứ tự). Phạm vi tìm:

- Họ tên, mã HV.
- SĐT học viên.
- Tên lớp đang học.
- Tên và SĐT phụ huynh.

Ví dụ: `nguyen minh`, `MINH nguyễn`, `toan 9a`, `hv-0142`, `0912445118` đều ra "Nguyễn Minh Anh". Nên debounce khoảng 300ms khi gõ.

Giáo viên tìm theo SĐT vẫn ra kết quả, dù không thấy số điện thoại trong dữ liệu trả về.

## 4. Idempotency-Key

Áp dụng thêm cho: `POST /teachers`, `POST /teachers/{id}/rates`, `POST /classes`, `POST /classes/{id}/schedules`, `POST /students`, `POST /enrollments`. Cách dùng giống phase 0.

Không áp cho `POST /students/import` (multipart) và `POST /students/{id}/guardians`.

## 5. Endpoint

Quy ước giống phase 0: thiếu quyền thì `403 FORBIDDEN`; body sai dạng thì `400 VALIDATION_ERROR` kèm `field`; id trên path không phải UUID thì `400`, `field: "id"`. Trường lồng nhau dùng path nối bằng dấu chấm, ví dụ `schedules.0.start_time`, `guardians.1.phone`.

### 5.1 Giáo viên

**Đối tượng `Teacher`:**

```json
{
  "id": "…",
  "full_name": "Nguyễn Thị Lan",
  "honorific": "co",
  "subject": "Toán",
  "status": "active",
  "user_id": null,
  "created_at": "2026-11-30T02:00:00.000Z"
}
```

- `honorific`: `co` (Cô) | `thay` (Thầy).
- `status`: `active` | `inactive` (đã nghỉ).
- `user_id`: tài khoản đăng nhập đã cấp. `null` nghĩa là chưa có tài khoản; cấp bằng `POST /users` với `role: "teacher"` và `teacher_id` (phase 0).

#### `GET /teachers?status=&page=&page_size=`

Quyền: `teachers.read`. Sắp theo tên. `status` không bắt buộc. Dropdown chọn giáo viên cho lớp nên gọi `status=active&page_size=100`.

#### `GET /teachers/{id}`

Quyền: `teachers.read`. `Teacher` kèm các lớp phụ trách:

```json
{
  "data": {
    "id": "…",
    "full_name": "Nguyễn Thị Lan",
    "…": "…",
    "classes": [{ "id": "…", "name": "Toán 9A", "branch_id": "…", "status": "open" }]
  }
}
```

`404 TEACHER_NOT_FOUND` nếu không tồn tại.

#### `POST /teachers`

Quyền: `teachers.manage`.

```json
{ "full_name": "Nguyễn Thị Lan", "honorific": "co", "subject": "Toán" }
```

`201`: `{ data: Teacher }`.

#### `PATCH /teachers/{id}`

Quyền: `teachers.manage`. Gửi các trường cần đổi trong `full_name`, `honorific`, `subject`, `status`.

`status: "inactive"` (cho nghỉ): các lớp và ca đang phụ trách **giữ nguyên**, nhưng không gán được giáo viên này vào lớp hoặc ca mới nữa (`422 TEACHER_INACTIVE`). FE nên nhắc Admin chuyển lớp cho giáo viên khác.

#### `GET /teachers/{id}/rates`

Quyền: `teacher_rates.manage`. Lịch sử đơn giá, mới nhất trước, không phân trang:

```json
{
  "data": [
    {
      "id": "…",
      "teacher_id": "…",
      "rate_type": "hour",
      "rate": 200000,
      "effective_from": "2026-06-01"
    }
  ]
}
```

`rate_type`: `hour` (theo giờ) | `session` (theo buổi). Đơn giá áp dụng là bản ghi có `effective_from` gần nhất, không sau ngày dạy.

#### `POST /teachers/{id}/rates`

Quyền: `teacher_rates.manage`.

```json
{ "rate_type": "hour", "rate": 200000, "effective_from": "2026-06-01" }
```

`201`: đối tượng đơn giá. Không sửa hay xóa được đơn giá; muốn đổi thì thêm đơn giá mới với ngày hiệu lực mới.

| Lỗi                                          |                                  |
| -------------------------------------------- | -------------------------------- |
| `409 RATE_EXISTS`, `field: "effective_from"` | Đã có đơn giá cùng ngày hiệu lực |
| `404 TEACHER_NOT_FOUND`                      |                                  |

> Từ phase 4: thêm đơn giá có hiệu lực rơi vào kỳ lương đã duyệt sẽ bị chặn.

### 5.2 Lớp

**Đối tượng `Class`:**

```json
{
  "id": "…",
  "branch_id": "…",
  "name": "Toán 9A · Luyện thi vào 10",
  "subject": "Toán",
  "fee_amount": 1200000,
  "fee_cycle": "month",
  "due_day": 10,
  "color": "#2563EB",
  "status": "open",
  "starts_on": "2026-09-01",
  "ends_on": null,
  "created_at": "2026-11-30T02:00:00.000Z",
  "teachers": [{ "id": "…", "full_name": "Nguyễn Thị Lan", "honorific": "co" }]
}
```

- **Cấu hình học phí** (lưu từ phase này, phase 3 mới dùng để tạo hóa đơn):
  - `fee_amount`: số tiền mỗi kỳ (VND).
  - `fee_cycle`: `month` (theo tháng) | `course` (theo khóa).
  - `due_day`: ngày hạn đóng trong tháng, 1–28.
  - Giáo viên không nhận ba trường này.
- `color`: màu hiển thị lớp trên lịch, dạng `#RRGGBB`.
- `status`: `open` | `closed`. Lớp đã đóng không ghi danh thêm được.

#### `GET /classes?branch_id=&teacher_id=&status=&page=&page_size=`

Quyền: `classes.read`. Sắp theo tên. Các bộ lọc đều không bắt buộc. `branch_id` không được gán thì `403 BRANCH_NOT_ASSIGNED`.

#### `GET /classes/{id}`

Quyền: `classes.read`. `{ data: Class }`. Không tồn tại hoặc ngoài phạm vi thì `404 CLASS_NOT_FOUND`.

#### `POST /classes`

Quyền: `classes.manage`. Tạo lớp, giáo viên phụ trách và lịch cố định trong **một** lần gọi; lỗi ở bất kỳ phần nào thì không lưu gì.

```json
{
  "branch_id": "…",
  "name": "Toán 9A",
  "subject": "Toán",
  "fee_amount": 1200000,
  "fee_cycle": "month",
  "due_day": 10,
  "color": "#2563EB",
  "starts_on": "2026-09-01",
  "ends_on": null,
  "teacher_ids": ["…", "…"],
  "schedules": [
    { "weekday": 2, "start_time": "18:00", "duration_min": 90, "room_id": "…", "teacher_id": "…" }
  ]
}
```

- Bắt buộc: `branch_id`, `name`, `fee_amount`.
- Mặc định: `fee_cycle = "month"`, `due_day = 10`, `color = "#2563EB"`, `teacher_ids = []`, `schedules = []`.
- `schedules[]`: xem đối tượng `Schedule` ở mục 5.3. `valid_from` của từng ca mặc định là `starts_on`, không có thì là hôm nay.

`201`: `{ data: Class }`. Lấy lịch cố định bằng `GET /classes/{id}/schedules`. Từ phase 2, buổi học 4 tuần tới được sinh ngay từ lịch cố định (xem [phase-2-buoi-hoc-diem-danh.md](./phase-2-buoi-hoc-diem-danh.md)).

| Lỗi                                                                                     | Khi nào                                        |
| --------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `403 BRANCH_NOT_ASSIGNED`                                                               | Nhân viên tạo lớp ở cơ sở không được gán       |
| `422 BRANCH_NOT_FOUND`, `field: "branch_id"`                                            |                                                |
| `422 TEACHER_NOT_FOUND` / `TEACHER_INACTIVE`, `field: "teacher_ids"` hoặc `"schedules"` | Giáo viên không tồn tại hoặc đã nghỉ           |
| `409 SCHEDULE_TEACHER_NOT_IN_CLASS`, `field: "teacher_id"`                              | Giáo viên của ca không nằm trong `teacher_ids` |
| `409 ROOM_NOT_IN_BRANCH`, `field: "room_id"`                                            | Phòng thuộc cơ sở khác                         |
| `422 ROOM_NOT_FOUND`, `field: "room_id"`                                                |                                                |

#### `PATCH /classes/{id}`

Quyền: `classes.manage`. Gửi các trường cần đổi: các trường của `POST` (trừ `teacher_ids`, `schedules`) cùng `status`. Gửi `ends_on: null` để xóa ngày kết thúc.

- Đóng lớp: `{ "status": "closed" }`. Từ phase 2: các buổi học tương lai chưa điểm danh, chưa sửa tay bị xóa; buổi đã sửa tay được giữ và liệt kê trong `warnings[]`. Mở lại lớp thì buổi học được sinh lại.
- Đổi cơ sở (`branch_id`): nhân viên phải được gán cả cơ sở mới (`403 BRANCH_NOT_ASSIGNED`).

`200`: `{ data: Class, warnings: Warning[] }` (từ phase 2; `warnings` rỗng khi không có gì cần báo).

| Lỗi                                                | Khi nào                                                                                             |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `409 CLASS_BRANCH_HAS_ROOMS`, `field: "branch_id"` | Đổi cơ sở trong khi lớp còn ca học dùng phòng của cơ sở cũ. Đổi phòng hoặc kết thúc các ca đó trước |
| `422 VALIDATION_ERROR`, `field: "ends_on"`         | `ends_on` trước `starts_on`                                                                         |

#### `PUT /classes/{id}/teachers`

Quyền: `classes.manage`. Thay **toàn bộ** danh sách giáo viên phụ trách.

```json
{ "teacher_ids": ["…", "…"] }
```

`200`: `{ data: [{ id, full_name, honorific }] }`.

- Giáo viên **thêm mới** phải còn hoạt động (`422 TEACHER_INACTIVE`).
- Bỏ một giáo viên đang dạy ca cố định **được phép**. Ca đó vẫn ghi giáo viên cũ; FE nên nhắc người dùng đổi giáo viên của ca bằng `PATCH /schedules/{id}`.

#### `GET /classes/{id}/enrollments?status=&page=&page_size=`

Quyền: `classes.read`. Học viên của lớp, sắp theo tên. `status`: `active` | `paused` | `ended`, không bắt buộc.

```json
{
  "data": [
    {
      "id": "…",
      "class_id": "…",
      "start_date": "2026-09-05",
      "end_date": null,
      "status": "active",
      "created_at": "…",
      "student": {
        "id": "…",
        "code": "HV-0142",
        "full_name": "Nguyễn Minh Anh",
        "dob": "2012-05-04",
        "phone": "0912445118",
        "status": "active",
        "branch_id": "…",
        "created_at": "…"
      }
    }
  ],
  "meta": { "page": 1, "page_size": 20, "total": 18 }
}
```

### 5.3 Lịch cố định

**Đối tượng `Schedule`:**

```json
{
  "id": "…",
  "class_id": "…",
  "weekday": 2,
  "start_time": "18:00",
  "duration_min": 90,
  "room_id": "…",
  "teacher_id": "…",
  "valid_from": "2026-09-01",
  "valid_to": null
}
```

- `weekday`: chuẩn ISO, `1` = Thứ 2 … `7` = Chủ nhật.
- `start_time`: `HH:MM`, giờ Việt Nam.
- `duration_min`: 15–600.
- `room_id`: không bắt buộc. Phòng phải cùng cơ sở với lớp.
- `teacher_id`: phải là giáo viên phụ trách lớp.
- `valid_from`, `valid_to`: khoảng ngày ca có hiệu lực; `valid_to = null` là chưa kết thúc.

#### `GET /classes/{id}/schedules`

Quyền: `classes.read`. Mọi ca của lớp, kể cả ca đã kết thúc. Sắp theo thứ trong tuần, rồi giờ bắt đầu. Không phân trang.

Ca đang hiệu lực là ca có `valid_from <= hôm nay` và (`valid_to` là `null` hoặc `>= hôm nay`).

#### `POST /classes/{id}/schedules`

Quyền: `classes.manage`. Body là đối tượng `Schedule` (không có `id`, `class_id`). `valid_from` mặc định là hôm nay.

`201`: `{ data: Schedule }`. Từ phase 2, buổi học 4 tuần tới của ca được sinh ngay. Lỗi: `SCHEDULE_TEACHER_NOT_IN_CLASS`, `ROOM_NOT_IN_BRANCH`, `ROOM_NOT_FOUND`, `TEACHER_INACTIVE`, `404 CLASS_NOT_FOUND`.

#### `PATCH /schedules/{id}`

Quyền: `classes.manage`. Gửi các trường cần đổi. Lỗi giống `POST`, thêm `404 SCHEDULE_NOT_FOUND`.

`200`: `{ data: Schedule, warnings: Warning[] }` (từ phase 2). Các buổi học tương lai chưa điểm danh, chưa sửa tay được sinh lại theo ca mới. Buổi đã sửa tay hoặc đã điểm danh giữ nguyên, mỗi buổi một phần tử trong `warnings[]`:

```json
{
  "code": "SESSION_KEPT",
  "message": "Buổi Toán 9A 18:00–19:30 03/12 đã sửa tay hoặc đã điểm danh nên giữ nguyên",
  "session_id": "…"
}
```

#### `DELETE /schedules/{id}`

Quyền: `classes.manage`. **Kết thúc ca**, trả `200` với `{ "data": null, "warnings": Warning[] }` (từ phase 2; trước đó là `204`):

- Ca đang chạy: `valid_to` = hôm nay, lịch sử giữ nguyên.
- Ca chưa bắt đầu (`valid_from` sau hôm nay): bị xóa hẳn.
- Các buổi học sau hôm nay chưa điểm danh, chưa sửa tay bị xóa. Buổi đã sửa tay được giữ và liệt kê trong `warnings[]` (`SESSION_KEPT`).

### 5.4 Học viên

**Đối tượng `Student`:**

```json
{
  "id": "…",
  "code": "HV-0142",
  "full_name": "Nguyễn Minh Anh",
  "dob": "2012-05-04",
  "phone": "0912445118",
  "status": "active",
  "branch_id": "…",
  "created_at": "2026-11-30T02:00:00.000Z"
}
```

- `code`: mã học viên, hệ thống tự cấp tăng dần (`HV-0001`, `HV-0002`…), không sửa được, không tái sử dụng.
- `phone`: SĐT riêng của học viên, có thể `null`. Anh chị em được trùng số.
- `status`: `active` (đang học) | `left` (đã nghỉ).
- `branch_id`: cơ sở quản lý.

**Đối tượng `Guardian`** (phụ huynh gắn với một học viên):

```json
{
  "id": "…",
  "full_name": "Trần Thị Hoa",
  "phone": "0912000002",
  "zalo_id": null,
  "relation": "Mẹ",
  "is_primary": true
}
```

`is_primary`: phụ huynh chính, người nhận tin nhắc ưu tiên. Mỗi học viên có tối đa một phụ huynh chính.

#### `GET /students?q=&branch_id=&class_id=&status=&page=&page_size=`

Quyền: `students.read`. Sắp theo tên. Bộ lọc:

- `q`: tìm kiếm, xem mục 3.
- `branch_id`: học viên có cơ sở quản lý là cơ sở này, hoặc đang học lớp thuộc cơ sở này. Không được gán thì `403 BRANCH_NOT_ASSIGNED`.
- `class_id`: học viên đang học lớp này (ghi danh chưa kết thúc).
- `status`: `active` | `left`.

Mỗi phần tử là `Student` kèm các lớp đang học:

```json
{ "id": "…", "code": "HV-0142", "…": "…", "classes": [{ "id": "…", "name": "Toán 9A" }] }
```

> Lọc theo tình trạng học phí (`fee_status`) có từ phase 3.

#### `GET /students/check-phone?phone=`

Quyền: `students.manage`. Gọi khi nhập SĐT ở form thêm học viên để **cảnh báo trùng**. Tìm trên mọi cơ sở.

```json
{
  "data": {
    "exists": true,
    "students": [
      { "id": "…", "code": "HV-0098", "full_name": "Nguyễn Minh Khoa", "branch_id": "…" }
    ],
    "guardians": [
      {
        "id": "…",
        "full_name": "Trần Thị Hoa",
        "phone": "0912000002",
        "zalo_id": null,
        "students": [{ "id": "…", "code": "HV-0098", "full_name": "Nguyễn Minh Khoa" }]
      }
    ]
  }
}
```

Đây chỉ là cảnh báo, không chặn. Nếu số trùng với một phụ huynh đã có, FE nên gợi ý **dùng lại** phụ huynh đó (gửi `guardian_id`) thay vì tạo mới.

#### `POST /students`

Quyền: `students.manage`.

```json
{
  "branch_id": "…",
  "full_name": "Nguyễn Minh Anh",
  "dob": "2012-05-04",
  "phone": null,
  "guardians": [
    { "full_name": "Trần Thị Hoa", "phone": "0912000002", "relation": "Mẹ", "is_primary": true },
    { "guardian_id": "…", "relation": "Bố" }
  ]
}
```

- `branch_id`: cơ sở quản lý, bắt buộc. Nhân viên chỉ chọn được cơ sở mình được gán.
- `guardians`: không bắt buộc, tối đa 5. Mỗi phần tử là **một trong hai**:
  - `guardian_id`: dùng lại phụ huynh đã có.
  - `full_name` + `phone` (và `zalo_id` nếu có): tạo phụ huynh mới.
- Tối đa một phụ huynh có `is_primary: true`. Không chọn thì phụ huynh đầu tiên là phụ huynh chính.

`201`: hồ sơ học viên, cùng dạng `GET /students/{id}`.

#### `GET /students/{id}`

Quyền: `students.read`. `404 STUDENT_NOT_FOUND` nếu không tồn tại hoặc ngoài phạm vi.

```json
{
  "data": {
    "id": "…",
    "code": "HV-0142",
    "full_name": "Nguyễn Minh Anh",
    "dob": "2012-05-04",
    "phone": null,
    "status": "active",
    "branch_id": "…",
    "created_at": "…",
    "branch": { "id": "…", "name": "Cơ sở Q.3" },
    "guardians": [
      {
        "id": "…",
        "full_name": "Trần Thị Hoa",
        "phone": "0912000002",
        "zalo_id": null,
        "relation": "Mẹ",
        "is_primary": true
      }
    ],
    "enrollments": [
      {
        "id": "…",
        "class": { "id": "…", "name": "Toán 9A" },
        "start_date": "2026-09-05",
        "end_date": null,
        "status": "active"
      }
    ]
  }
}
```

- `guardians`: phụ huynh chính đứng đầu.
- `enrollments`: mọi ghi danh, kể cả đã kết thúc, mới nhất trước.
- Với Giáo viên: không có `phone` của học viên, không có `phone` và `zalo_id` của phụ huynh.

#### `PATCH /students/{id}`

Quyền: `students.manage`. Gửi các trường cần đổi trong `full_name`, `dob`, `phone`, `status`, `branch_id`.

- `status: "left"` (cho nghỉ): mọi ghi danh còn hiệu lực tự chuyển `ended`, `end_date` = hôm nay. FE nên hỏi xác nhận trước.
- `status: "active"`: chỉ đổi trạng thái, **không** mở lại ghi danh cũ. Muốn học lại thì ghi danh mới.
- `branch_id`: đổi cơ sở quản lý; nhân viên phải được gán cơ sở mới.

`200`: hồ sơ học viên.

### 5.5 Phụ huynh

#### `GET /guardians?phone=&page=&page_size=`

Quyền: `students.manage`. Tìm theo **đầu số** SĐT, ít nhất 3 chữ số (`0912` khớp `0912…`). Tìm trên mọi cơ sở, vì anh chị em có thể học khác cơ sở.

Mỗi phần tử: `{ id, full_name, phone, zalo_id, students: [{ id, code, full_name }] }`.

#### `POST /students/{id}/guardians`

Quyền: `students.manage`. Gắn **một** phụ huynh. Body là một phần tử như trong `guardians[]` của `POST /students`:

```json
{ "guardian_id": "…", "relation": "Mẹ" }
```

hoặc

```json
{ "full_name": "Nguyễn Văn Tâm", "phone": "0912000003", "relation": "Bố", "is_primary": true }
```

- `is_primary: true` thì phụ huynh chính cũ tự bỏ cờ.
- Học viên chưa có phụ huynh chính thì phụ huynh vừa gắn tự thành phụ huynh chính.

`201`: `{ data: Guardian[] }`, danh sách phụ huynh của học viên sau khi gắn.

| Lỗi                                                   |                                   |
| ----------------------------------------------------- | --------------------------------- |
| `409 GUARDIAN_ALREADY_LINKED`, `field: "guardian_id"` | Phụ huynh đã gắn với học viên này |
| `422 GUARDIAN_NOT_FOUND`, `field: "guardian_id"`      |                                   |
| `404 STUDENT_NOT_FOUND`                               |                                   |

#### `PATCH /students/{id}/guardians/{gid}`

Quyền: `students.manage`. Sửa quan hệ: `relation` và/hoặc `is_primary`. Thông tin của chính phụ huynh (tên, SĐT) chưa sửa được ở phase này.

`200`: `{ data: Guardian[] }`. Chưa gắn thì `404 GUARDIAN_NOT_LINKED`.

#### `DELETE /students/{id}/guardians/{gid}`

Quyền: `students.manage`. Gỡ phụ huynh khỏi học viên, `204`. Bản ghi phụ huynh vẫn còn (có thể đang gắn với anh chị em). Gỡ phụ huynh chính thì học viên không còn phụ huynh chính; FE nên nhắc chọn lại.

`404 GUARDIAN_NOT_LINKED` nếu chưa gắn.

### 5.6 Ghi danh

**Trạng thái ghi danh:**

| `status` | Nghĩa                   | Chuyển được sang  |
| -------- | ----------------------- | ----------------- |
| `active` | Đang học                | `paused`, `ended` |
| `paused` | Bảo lưu                 | `active`, `ended` |
| `ended`  | Đã kết thúc (cuối cùng) | Không chuyển được |

Mỗi học viên chỉ có một ghi danh chưa kết thúc trong một lớp.

#### `POST /enrollments`

Quyền: `students.manage`. Hai cách gọi:

**Học viên đã có:**

```json
{ "class_id": "…", "student_id": "…", "start_date": "2026-09-05" }
```

**Học viên mới** (tạo học viên, phụ huynh và ghi danh trong một transaction; lỗi ở bất kỳ bước nào thì không còn gì được lưu, kể cả mã HV):

```json
{
  "class_id": "…",
  "start_date": "2026-09-05",
  "student": { "full_name": "Nguyễn Minh Anh", "dob": "2012-05-04", "phone": null },
  "guardians": [{ "full_name": "Trần Thị Hoa", "phone": "0912000002", "relation": "Mẹ" }]
}
```

- Gửi đúng **một** trong `student_id` / `student`. `guardians` chỉ dùng khi có `student`, cùng quy tắc như `POST /students`.
- `start_date` mặc định là hôm nay.
- Học viên mới có cơ sở quản lý là cơ sở của lớp.

`201`:

```json
{
  "data": {
    "id": "…",
    "class_id": "…",
    "student_id": "…",
    "start_date": "2026-09-05",
    "end_date": null,
    "status": "active",
    "created_at": "…",
    "student": { "id": "…", "code": "HV-0143", "full_name": "Nguyễn Minh Anh" }
  }
}
```

| Lỗi                                           | Khi nào                                                                |
| --------------------------------------------- | ---------------------------------------------------------------------- |
| `409 ENROLLMENT_EXISTS`, `field: "class_id"`  | Học viên đang có ghi danh chưa kết thúc trong lớp                      |
| `409 CLASS_CLOSED`, `field: "class_id"`       | Lớp đã đóng                                                            |
| `409 STUDENT_LEFT`, `field: "student_id"`     | Học viên đã nghỉ. Chuyển về `active` bằng `PATCH /students/{id}` trước |
| `404 CLASS_NOT_FOUND`                         | Lớp không tồn tại hoặc thuộc cơ sở không được gán                      |
| `404 STUDENT_NOT_FOUND`                       | Học viên không tồn tại hoặc ngoài phạm vi                              |
| `400 VALIDATION_ERROR`, `field: "student_id"` | Gửi cả hai hoặc không gửi cái nào                                      |

> Từ phase 3: ghi danh có thể tự tạo hóa đơn kỳ đầu (bật bằng cấu hình).

#### `PATCH /enrollments/{id}`

Quyền: `students.manage`.

```json
{ "status": "ended", "end_date": "2026-12-31" }
```

- `status`: `active` | `paused` | `ended`, bắt buộc.
- `end_date`: chỉ gửi khi `status = "ended"`; mặc định là hôm nay.

`200`: ghi danh (không kèm `student`).

| Lỗi                                         |                               |
| ------------------------------------------- | ----------------------------- |
| `409 ENROLLMENT_ENDED`, `field: "status"`   | Ghi danh đã kết thúc          |
| `422 VALIDATION_ERROR`, `field: "end_date"` | `end_date` trước `start_date` |
| `404 ENROLLMENT_NOT_FOUND`                  |                               |

> Từ phase 3: bảo lưu hoặc kết thúc sẽ dừng sinh hóa đơn kỳ sau.

### 5.7 Nhập học viên từ Excel

#### File mẫu

[mau-nhap-hoc-vien.xlsx](./mau-nhap-hoc-vien.xlsx). FE host file này cho người dùng tải. Sheet đầu tiên là dữ liệu, sheet "Hướng dẫn" giải thích từng cột.

| Cột (đúng thứ tự) | Bắt buộc | Định dạng                                                         | `field` khi lỗi  |
| ----------------- | :------: | ----------------------------------------------------------------- | ---------------- |
| Họ tên            |    ✓     | Tối đa 100 ký tự                                                  | `full_name`      |
| Ngày sinh         |          | `dd/mm/yyyy` hoặc ô kiểu ngày                                     | `dob`            |
| SĐT học viên      |          | 10 số, bắt đầu bằng 0                                             | `phone`          |
| Tên phụ huynh     |    ✓     |                                                                   | `guardian_name`  |
| SĐT phụ huynh     |    ✓     | 10 số, bắt đầu bằng 0                                             | `guardian_phone` |
| Quan hệ           |          | Ví dụ "Mẹ"                                                        | `relation`       |
| Lớp               |          | Tên lớp đúng như trong hệ thống, thuộc cơ sở đang nhập, chưa đóng | `class`          |
| Ngày bắt đầu học  |          | `dd/mm/yyyy`; chỉ nhập khi có lớp; trống = hôm nay                | `start_date`     |

Quy tắc:

- Dòng 1 là tiêu đề, phải giữ nguyên (dấu `*` được bỏ qua). Dòng trống bị bỏ qua. Tối đa 2000 dòng, file tối đa 5MB.
- SĐT bị Excel mất số 0 đầu (gõ dạng số) được tự thêm lại.
- Phụ huynh trùng SĐT với phụ huynh đã có trong hệ thống thì được **dùng lại**. Nhiều dòng cùng SĐT phụ huynh (anh chị em) dùng chung một phụ huynh.
- Có lớp thì học viên được ghi danh luôn.
- Dòng bị coi là **trùng** (báo lỗi ở `full_name`) khi cùng họ tên và SĐT phụ huynh với một dòng phía trên, hoặc với học viên đã có trong hệ thống. Nhờ vậy nhập lại cùng một file sẽ không tạo trùng.

#### `POST /students/import?branch_id=&dry_run=`

Quyền: `students.manage`. Gửi `multipart/form-data`, file ở field **`file`**.

- `branch_id`: cơ sở nhập vào (cơ sở quản lý của mọi học viên trong file), bắt buộc.
- `dry_run=true`: chỉ kiểm tra, không ghi gì. Mặc định `false`.

Luồng gợi ý: người dùng chọn file → gọi `dry_run=true` → hiện bảng lỗi theo dòng → nếu `error_rows = 0` cho bấm "Nhập" → gọi lại với `dry_run=false`.

**Chạy thử, `200`:**

```json
{
  "data": {
    "dry_run": true,
    "total_rows": 500,
    "valid_rows": 497,
    "error_rows": 3,
    "rows": [
      {
        "row": 14,
        "errors": [
          {
            "field": "guardian_phone",
            "message": "SĐT phụ huynh phải gồm 10 chữ số, bắt đầu bằng 0"
          }
        ]
      },
      {
        "row": 27,
        "errors": [{ "field": "class", "message": "Không có lớp \"Toán 9C\" ở cơ sở này" }]
      },
      { "row": 31, "errors": [{ "field": "full_name", "message": "Trùng với dòng 12" }] }
    ]
  }
}
```

`row` là **số dòng trong Excel** (dòng dữ liệu đầu tiên là 2). `rows` chỉ gồm các dòng lỗi.

**Nhập thật thành công, `201`:** mọi dòng được ghi trong một transaction, mã HV cấp liên tiếp theo thứ tự dòng.

```json
{
  "data": {
    "dry_run": false,
    "total_rows": 500,
    "created": [{ "row": 2, "student_id": "…", "code": "HV-0143" }]
  }
}
```

**Lỗi:**

| Lỗi                                            | Khi nào                                                                                            |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `422 IMPORT_ROW_ERRORS`                        | Nhập thật mà còn dòng lỗi. **Không dòng nào được ghi.** `error.rows` cùng dạng `rows` của chạy thử |
| `422 IMPORT_INVALID_TEMPLATE`, `field: "file"` | Không phải file .xlsx, sai dòng tiêu đề, không có dòng dữ liệu, hoặc quá 2000 dòng                 |
| `400 VALIDATION_ERROR`, `field: "file"`        | Chưa chọn file                                                                                     |
| `413 PAYLOAD_TOO_LARGE`, `field: "file"`       | File quá 5MB                                                                                       |
| `403 BRANCH_NOT_ASSIGNED`                      | Cơ sở không được gán                                                                               |
| `422 BRANCH_NOT_FOUND`, `field: "branch_id"`   |                                                                                                    |

```json
{ "error": { "code": "IMPORT_ROW_ERRORS", "message": "Có 3 dòng lỗi, chưa nhập học viên nào. Sửa file rồi nhập lại.", "field": "file", "rows": [ … ] } }
```

Nhập 500 dòng mất vài giây; FE nên hiện trạng thái đang xử lý và chặn bấm lại.

## 6. Bảng mã lỗi mới

Bổ sung cho bảng ở phase 0.

| HTTP | `code`                                                                                                    | Ý nghĩa                                      | FE xử lý                           |
| ---- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------- |
| 404  | `TEACHER_NOT_FOUND`, `CLASS_NOT_FOUND`, `SCHEDULE_NOT_FOUND`, `STUDENT_NOT_FOUND`, `ENROLLMENT_NOT_FOUND` | Không tồn tại hoặc ngoài phạm vi             | Toast, quay về danh sách           |
| 404  | `GUARDIAN_NOT_LINKED`                                                                                     | Phụ huynh chưa gắn với học viên              | Tải lại danh sách phụ huynh        |
| 409  | `SCHEDULE_TEACHER_NOT_IN_CLASS`                                                                           | Giáo viên của ca không phụ trách lớp         | Báo tại ô `field`                  |
| 409  | `ROOM_NOT_IN_BRANCH`                                                                                      | Phòng khác cơ sở với lớp                     | Báo tại ô `field`                  |
| 409  | `CLASS_BRANCH_HAS_ROOMS`                                                                                  | Đổi cơ sở khi lớp còn ca dùng phòng cơ sở cũ | Hiện `message`                     |
| 409  | `ENROLLMENT_EXISTS`                                                                                       | Đã có ghi danh chưa kết thúc trong lớp       | Hiện `message`                     |
| 409  | `CLASS_CLOSED`                                                                                            | Lớp đã đóng                                  | Hiện `message`                     |
| 409  | `STUDENT_LEFT`                                                                                            | Học viên đã nghỉ                             | Gợi ý chuyển về "đang học"         |
| 409  | `ENROLLMENT_ENDED`                                                                                        | Ghi danh đã kết thúc                         | Hiện `message`                     |
| 409  | `RATE_EXISTS`                                                                                             | Trùng ngày hiệu lực đơn giá                  | Báo tại ô `field`                  |
| 409  | `GUARDIAN_ALREADY_LINKED`                                                                                 | Phụ huynh đã gắn                             | Hiện `message`                     |
| 422  | `TEACHER_INACTIVE`                                                                                        | Giáo viên đã nghỉ                            | Báo tại ô `field`                  |
| 422  | `TEACHER_NOT_FOUND`, `ROOM_NOT_FOUND`, `GUARDIAN_NOT_FOUND` (trong body)                                  | Tham chiếu sai                               | Báo tại ô `field`                  |
| 422  | `IMPORT_INVALID_TEMPLATE`                                                                                 | File sai mẫu                                 | Hiện `message`, gợi ý tải file mẫu |
| 422  | `IMPORT_ROW_ERRORS`                                                                                       | Nhập thật còn dòng lỗi                       | Hiện bảng `error.rows`             |

Như phase 0: `TEACHER_NOT_FOUND` trả `404` khi là id trên path (`/teachers/{id}`), nhưng `422` khi là id trong body. Rẽ nhánh theo `code` + `field`.

## 7. Ràng buộc nhập liệu

| Trường                                                                                              | Ràng buộc                               |
| --------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `full_name` (giáo viên, học viên, phụ huynh), `name` (lớp)                                          | 1–100 ký tự                             |
| `subject`                                                                                           | Tối đa 100 ký tự                        |
| `relation`                                                                                          | Tối đa 50 ký tự                         |
| `zalo_id`                                                                                           | Tối đa 100 ký tự                        |
| `phone`                                                                                             | `^0[0-9]{9}$`                           |
| `dob`, `start_date`, `end_date`, `starts_on`, `ends_on`, `valid_from`, `valid_to`, `effective_from` | `YYYY-MM-DD`                            |
| `fee_amount`                                                                                        | Số nguyên ≥ 0                           |
| `due_day`                                                                                           | Số nguyên 1–28                          |
| `color`                                                                                             | `#RRGGBB`                               |
| `rate`                                                                                              | Số nguyên ≥ 1                           |
| `weekday`                                                                                           | 1–7 (1 = Thứ 2)                         |
| `start_time`                                                                                        | `HH:MM`                                 |
| `duration_min`                                                                                      | 15–600                                  |
| `teacher_ids`                                                                                       | Tối đa 10                               |
| `schedules` (khi tạo lớp)                                                                           | Tối đa 14                               |
| `guardians`                                                                                         | Tối đa 5, tối đa một `is_primary: true` |

## 8. Chưa có ở phase 1

- Sửa tên, SĐT của phụ huynh.
- Xóa giáo viên, lớp, học viên (chỉ có cho nghỉ / đóng lớp).
- Sửa hoặc xóa đơn giá.
- Lọc học viên theo tình trạng học phí (phase 3).
- Buổi học, điểm danh: xem [phase-2-buoi-hoc-diem-danh.md](./phase-2-buoi-hoc-diem-danh.md).
