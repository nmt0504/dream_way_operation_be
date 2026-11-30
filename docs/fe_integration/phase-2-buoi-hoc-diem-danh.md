# Tích hợp FE – Phase 2: Buổi học và điểm danh

Tài liệu cho frontend app vận hành. Mô tả đúng hành vi API đang chạy. Đọc trước [phase-0-nen-tang.md](./phase-0-nen-tang.md) (xác thực, lỗi, phân trang, `Idempotency-Key`) và [phase-1-du-lieu-goc.md](./phase-1-du-lieu-goc.md) (lớp, lịch cố định, học viên). Nghiệp vụ xem [phase-2-buoi-hoc-diem-danh.md](../features/api/phase-2-buoi-hoc-diem-danh.md).

Giáo viên điểm danh mỗi ngày trên điện thoại, nên màn điểm danh cần **một lần tải, một lần lưu**: `GET` danh sách → chỉnh trạng thái trên máy → `PUT` cả lớp.

## 1. Quyền mới

| Mã quyền          | Admin | Nhân viên | Giáo viên | Dùng cho                                              |
| ----------------- | :---: | :-------: | :-------: | ----------------------------------------------------- |
| `sessions.read`   |   ✓   |     ✓     |     ✓     | Lịch buổi học, buổi hôm nay                           |
| `sessions.manage` |   ✓   |     ✓     |           | Thêm buổi bù, sửa, hủy, hủy hàng loạt, kiểm tra trùng |
| `attendance.take` |   ✓   |     ✓     |     ✓     | Xem, lưu, sửa điểm danh                               |

Chuyên cần của học viên và của lớp dùng quyền `students.read` / `classes.read` (phase 1).

**Phạm vi buổi học:**

|           | Thấy buổi nào                                                              |
| --------- | -------------------------------------------------------------------------- |
| Admin     | Tất cả                                                                     |
| Nhân viên | Buổi của lớp thuộc cơ sở được gán                                          |
| Giáo viên | Buổi của lớp mình phụ trách, **và** buổi mình được gán dạy thay ở lớp khác |

Buổi ngoài phạm vi trả `404 SESSION_NOT_FOUND`.

## 2. Buổi học được tạo ra thế nào

- **Buổi thường** (`kind: "regular"`) được sinh tự động từ lịch cố định cho **4 tuần tới**:
  - Sinh ngay khi tạo lớp có lịch, khi thêm ca, khi sửa ca, khi mở lại lớp.
  - Một job chạy lúc 01:00 hằng ngày (và mỗi khi server khởi động) sinh nối tiếp các ngày mới.
  - Chỉ sinh cho lớp đang mở, trong khoảng hiệu lực của ca và của lớp (`starts_on` / `ends_on`), và chỉ sinh buổi chưa tới giờ.
- **Buổi bù / buổi lẻ** (`kind: "makeup"` / `"extra"`) do nhân viên thêm tay.
- Mỗi ngày của một ca chỉ có tối đa một buổi. Buổi đã **dời giờ, dời ngày hoặc hủy** thì ngày gốc đó không bị sinh lại.

**`is_manual`**: `true` khi buổi được thêm tay hoặc đã sửa tay (`POST` / `PATCH /sessions`). Khi lịch cố định đổi, buổi `is_manual` được giữ nguyên.

**Khi lịch cố định hoặc lớp thay đổi** (xem thêm phase 1):

| Thao tác                         | Buổi tương lai chưa điểm danh, chưa sửa tay | Buổi đã sửa tay / đã điểm danh | Buổi đã hủy |
| -------------------------------- | ------------------------------------------- | ------------------------------ | ----------- |
| `PATCH /schedules/{id}`          | Xóa rồi sinh lại theo ca mới                | Giữ, báo trong `warnings[]`    | Giữ         |
| `DELETE /schedules/{id}`         | Xóa (các ngày sau hôm nay)                  | Giữ, báo trong `warnings[]`    | Giữ         |
| `PATCH /classes/{id}` đóng lớp   | Xóa                                         | Giữ, báo trong `warnings[]`    | Giữ         |
| `PATCH /classes/{id}` mở lại lớp | Sinh lại                                    | –                              | –           |

## 3. Cảnh báo (`warnings[]`)

Thao tác vẫn thành công nhưng có điều cần người dùng biết. Response có dạng `{ "data": …, "warnings": [ … ] }`, mỗi phần tử:

```json
{
  "code": "ROOM_CONFLICT",
  "message": "Trùng phòng P.101 với Toán 8B 08:00–09:30 24/11",
  "session_id": "…"
}
```

| `code`             | Khi nào                                                                        |
| ------------------ | ------------------------------------------------------------------------------ |
| `ROOM_CONFLICT`    | Buổi trùng giờ với một buổi khác ở cùng phòng                                  |
| `TEACHER_CONFLICT` | Giáo viên đang có một buổi khác trùng giờ (mọi cơ sở)                          |
| `SESSION_KEPT`     | Sửa / kết thúc ca, đóng lớp: buổi đã sửa tay hoặc đã điểm danh được giữ nguyên |

`session_id` là buổi bị trùng hoặc buổi được giữ. FE hiện `message` dạng toast hoặc danh sách, không chặn thao tác.

## 4. Đối tượng `Session`

```json
{
  "id": "…",
  "class": { "id": "…", "name": "Toán 9A", "color": "#2563EB", "branch_id": "…" },
  "schedule_id": "…",
  "teacher": { "id": "…", "full_name": "Nguyễn Thị Lan", "honorific": "co" },
  "room": { "id": "…", "name": "P.101" },
  "starts_at": "2026-12-03T11:00:00.000Z",
  "ends_at": "2026-12-03T12:30:00.000Z",
  "local_date": "2026-12-03",
  "duration_min": 90,
  "kind": "regular",
  "status": "scheduled",
  "cancel_reason": null,
  "is_manual": false,
  "attendance_taken_at": null,
  "display_status": "not_attended",
  "needs_attendance": false,
  "attendance_open": false
}
```

| Trường                 | Ý nghĩa                                                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `schedule_id`          | Ca cố định sinh ra buổi; `null` với buổi bù / buổi lẻ hoặc khi ca đã bị xóa                                                                                  |
| `teacher`              | Giáo viên dạy **thực tế**, có thể là giáo viên dạy thay ngoài lớp                                                                                            |
| `room`                 | `null` nếu chưa gán phòng                                                                                                                                    |
| `starts_at`, `ends_at` | UTC. FE hiển thị theo giờ Việt Nam                                                                                                                           |
| `local_date`           | Ngày theo giờ Việt Nam, dùng để nhóm theo ngày trên lịch                                                                                                     |
| `kind`                 | `regular` (theo lịch) \| `makeup` (bù) \| `extra` (lẻ / tăng cường)                                                                                          |
| `status`               | `scheduled` \| `cancelled`                                                                                                                                   |
| `display_status`       | Trạng thái để hiển thị: `cancelled` (đã hủy) \| `attended` (đã điểm danh) \| `in_progress` (đang diễn ra, chưa điểm danh) \| `not_attended` (chưa điểm danh) |
| `needs_attendance`     | Đã tới giờ bắt đầu mà chưa điểm danh, dùng cho nhắc "buổi chưa điểm danh"                                                                                    |
| `attendance_open`      | Đã mở điểm danh (từ 15 phút trước giờ bắt đầu, buổi chưa hủy). FE bật nút "Điểm danh" theo cờ này                                                            |

Các cờ thời gian được tính lúc gọi API; muốn cập nhật thì tải lại.

**Gửi thời điểm lên API:** ISO 8601 **có múi giờ**, ví dụ `"2026-12-03T18:00:00+07:00"`. Thiếu múi giờ thì nhận `400 VALIDATION_ERROR`.

## 5. Endpoint

Quy ước giống các phase trước: thiếu quyền `403 FORBIDDEN`, body sai `400 VALIDATION_ERROR` kèm `field`.

### 5.1 Lịch buổi học

#### `GET /sessions?from=&to=&class_id=&teacher_id=&room_id=&branch_id=`

Quyền: `sessions.read`.

- `from`, `to`: ngày giờ Việt Nam (`YYYY-MM-DD`), **bắt buộc**, tính cả hai đầu, tối đa 62 ngày. Sai khoảng thì `400`, `field: "to"`.
- `class_id`, `teacher_id`, `room_id`, `branch_id`: lọc, không bắt buộc. `branch_id` không được gán thì `403 BRANCH_NOT_ASSIGNED`.
- **Không phân trang**: trả mọi buổi trong khoảng, sắp theo giờ bắt đầu. Gồm cả buổi đã hủy (lọc phía FE nếu cần).

`200`: `{ "data": Session[] }`.

Lịch tuần: gọi `from` = thứ 2, `to` = chủ nhật. Lịch tháng: gọi theo tháng (≤ 31 ngày).

#### `GET /sessions/today`

Quyền: `sessions.read`. Các buổi hôm nay (giờ Việt Nam) trong phạm vi người dùng, sắp theo giờ. Không có tham số. Dùng cho màn hình chính của giáo viên và phần Tổng quan rút gọn.

`200`: `{ "data": Session[] }`.

### 5.2 Thêm, sửa, hủy buổi

#### `POST /sessions/check-conflicts`

Quyền: `sessions.manage`. Kiểm tra trùng **trước khi lưu**, không ghi gì. Gọi khi người dùng chọn xong giờ / phòng / giáo viên trên form.

```json
{
  "starts_at": "2026-12-03T18:00:00+07:00",
  "duration_min": 90,
  "room_id": "…",
  "teacher_id": "…",
  "exclude_session_id": "…"
}
```

- `room_id`, `teacher_id`: không bắt buộc; chỉ kiểm tra những gì được gửi.
- `exclude_session_id`: khi đang sửa một buổi, gửi id buổi đó để không tự trùng với chính nó.

`200`: `{ "data": { "conflicts": Warning[] } }`, cùng dạng mục 3. Mảng rỗng nghĩa là không trùng.

Hai buổi chỉ chạm nhau ở đầu mút (buổi trước kết thúc 09:30, buổi sau bắt đầu 09:30) không tính là trùng. Buổi đã hủy không tính.

#### `POST /sessions`

Quyền: `sessions.manage`. Có Idempotency-Key. Thêm buổi bù hoặc buổi lẻ.

```json
{
  "class_id": "…",
  "kind": "makeup",
  "starts_at": "2026-12-06T08:00:00+07:00",
  "duration_min": 90,
  "room_id": "…",
  "teacher_id": "…"
}
```

- `kind`: `makeup` | `extra`.
- `teacher_id`: bắt buộc, bất kỳ giáo viên nào còn hoạt động (không bắt buộc là giáo viên phụ trách lớp).
- `room_id`: không bắt buộc; phải cùng cơ sở với lớp.
- Thời điểm trong quá khứ vẫn được (ghi nhận buổi đã dạy).

`201`: `{ "data": Session, "warnings": Warning[] }`. **Trùng phòng hoặc trùng giáo viên vẫn lưu**, chỉ trả cảnh báo.

| Lỗi                                                                 | Khi nào                              |
| ------------------------------------------------------------------- | ------------------------------------ |
| `409 CLASS_CLOSED`, `field: "class_id"`                             | Lớp đã đóng                          |
| `409 ROOM_NOT_IN_BRANCH`, `field: "room_id"`                        | Phòng khác cơ sở với lớp             |
| `422 ROOM_NOT_FOUND`, `field: "room_id"`                            |                                      |
| `422 TEACHER_NOT_FOUND` / `TEACHER_INACTIVE`, `field: "teacher_id"` |                                      |
| `404 CLASS_NOT_FOUND`                                               | Lớp không tồn tại hoặc ngoài phạm vi |

#### `PATCH /sessions/{id}`

Quyền: `sessions.manage`. Đổi giờ, thời lượng, phòng, hoặc gán giáo viên dạy thay. Gửi các trường cần đổi trong `starts_at`, `duration_min`, `room_id` (gửi `null` để bỏ phòng), `teacher_id`.

- Buổi được đánh dấu `is_manual = true`: sau này sửa lịch cố định sẽ không đụng tới buổi này.
- Dạy thay: gửi `teacher_id` của giáo viên khác (còn hoạt động). Giáo viên đó sẽ thấy buổi này và điểm danh được.

`200`: `{ "data": Session, "warnings": Warning[] }`. Lỗi giống `POST`, thêm `409 SESSION_CANCELLED` (buổi đã hủy) và `404 SESSION_NOT_FOUND`.

#### `POST /sessions/{id}/cancel`

Quyền: `sessions.manage`.

```json
{ "reason": "Giáo viên ốm" }
```

`reason`: bắt buộc, 1–500 ký tự. `200`: `{ "data": Session }` với `status: "cancelled"`.

| Lỗi                     |                                   |
| ----------------------- | --------------------------------- |
| `409 SESSION_ATTENDED`  | Buổi đã điểm danh, không hủy được |
| `409 SESSION_CANCELLED` | Buổi đã hủy                       |
| `404 SESSION_NOT_FOUND` |                                   |

Chưa có API khôi phục buổi đã hủy; cần thì thêm buổi bù.

#### `POST /sessions/bulk-cancel`

Quyền: `sessions.manage`. Hủy hàng loạt, ví dụ nghỉ Tết, nghỉ lễ, thi học kỳ.

```json
{ "from": "2027-02-05", "to": "2027-02-11", "branch_id": "…", "reason": "Nghỉ Tết" }
```

hoặc theo danh sách lớp:

```json
{ "from": "2026-12-20", "to": "2026-12-20", "class_ids": ["…", "…"], "reason": "Thi học kỳ" }
```

- `from`, `to`: ngày giờ Việt Nam, tính cả hai đầu, tối đa 62 ngày.
- Gửi **đúng một** trong `branch_id` / `class_ids` (tối đa 200 lớp).
- Áp cho mọi buổi chưa hủy, chưa điểm danh trong khoảng, kể cả buổi bù và buổi đã sửa tay.
- **Áp được cho ngày xa hơn 4 tuần**: các buổi chưa được sinh trong khoảng sẽ được sinh rồi hủy ngay, nên job sau này không tạo lại.

`200`:

```json
{ "data": { "cancelled": 42, "skipped_attended": 1 } }
```

`skipped_attended`: số buổi trong khoảng đã điểm danh nên không hủy. FE nên hiện câu kiểu "Đã hủy 42 buổi, bỏ qua 1 buổi đã điểm danh" và hỏi xác nhận trước khi gọi.

| Lỗi                                          |                                         |
| -------------------------------------------- | --------------------------------------- |
| `403 BRANCH_NOT_ASSIGNED`                    | Cơ sở không được gán                    |
| `404 CLASS_NOT_FOUND`                        | Có lớp không tồn tại hoặc ngoài phạm vi |
| `400 VALIDATION_ERROR`, `field: "branch_id"` | Gửi cả hai hoặc không gửi cái nào       |

### 5.3 Điểm danh

#### `GET /sessions/{id}/attendance`

Quyền: `attendance.take`. Danh sách điểm danh của buổi.

```json
{
  "data": {
    "session": { "…": "Session" },
    "taken": false,
    "records": [
      {
        "id": null,
        "enrollment_id": "…",
        "student": { "id": "…", "code": "HV-0142", "full_name": "Nguyễn Minh Anh" },
        "status": "present",
        "absence_excused": null,
        "note": null,
        "updated_at": null,
        "context": { "attendance_rate": 92.3, "absences_this_month": 1 }
      }
    ]
  }
}
```

- **Danh sách học viên**: các ghi danh đang chạy vào ngày của buổi (bắt đầu trước hoặc trong ngày, chưa kết thúc trước ngày đó), **không gồm học viên đang bảo lưu**, cộng thêm học viên đã có dòng điểm danh. Sắp theo tên.
- `taken`: buổi đã được lưu điểm danh lần nào chưa.
- Chưa lưu thì mọi học viên mặc định `status: "present"` và `id: null`.
- `status`: `present` (có mặt) | `late` (trễ) | `absent` (vắng).
- `absence_excused`: chỉ có khi vắng: `true` có phép, `false` không phép; `null` với có mặt / trễ.
- `context` (ATT-05), giúp giáo viên để ý học viên hay vắng:
  - `attendance_rate`: tỷ lệ chuyên cần của học viên **trong lớp này**, %, một chữ số thập phân; `null` khi chưa có buổi nào được điểm danh.
  - `absences_this_month`: số buổi vắng (mọi lớp) trong tháng của buổi học.

> Từ phase 3: thêm cờ nợ học phí, ẩn với giáo viên.

#### `PUT /sessions/{id}/attendance`

Quyền: `attendance.take`. **Lưu cả lớp trong một lần.** Nên luôn gửi kèm `Idempotency-Key`.

```json
{
  "records": [
    { "enrollment_id": "…", "status": "absent", "absence_excused": true, "note": "Ốm" },
    { "enrollment_id": "…", "status": "late" }
  ]
}
```

- Học viên **không gửi** được lưu là **có mặt**. FE có thể gửi đủ cả lớp hoặc chỉ gửi người vắng / trễ.
- `absence_excused`: **bắt buộc** khi `status = "absent"`; với có mặt / trễ thì bị bỏ qua.
- `note`: tối đa 500 ký tự.
- Mỗi `enrollment_id` xuất hiện tối đa một lần, tối đa 200 dòng.
- Lưu lần nữa (khi đã `taken`) là **sửa**: các dòng đổi trạng thái được ghi nhật ký.

`200`: cùng dạng `GET` (đã cập nhật `taken`, `context`, `session.display_status = "attended"`).

| Lỗi                                                                      | Khi nào                                             | FE xử lý                                                             |
| ------------------------------------------------------------------------ | --------------------------------------------------- | -------------------------------------------------------------------- |
| `422 ATTENDANCE_EXCUSE_REQUIRED`, `field: "records.{i}.absence_excused"` | Vắng mà chưa chọn có phép / không phép              | Đánh dấu dòng thứ `i` trong mảng **đã gửi**. Không dòng nào được lưu |
| `409 ATTENDANCE_NOT_OPEN`                                                | Chưa tới 15 phút trước giờ học. Có `opens_at` (UTC) | Hiện giờ mở điểm danh                                                |
| `409 ATTENDANCE_EDIT_EXPIRED`                                            | Giáo viên sửa khi đã quá 24 giờ kể từ lần lưu đầu   | Báo liên hệ nhân viên                                                |
| `409 SESSION_CANCELLED`                                                  | Buổi đã hủy                                         |                                                                      |
| `422 ENROLLMENT_NOT_IN_SESSION`, `field: "records.{i}.enrollment_id"`    | Học viên không thuộc danh sách của buổi             | Tải lại danh sách                                                    |
| `404 SESSION_NOT_FOUND`                                                  |                                                     |                                                                      |

```json
{
  "error": {
    "code": "ATTENDANCE_NOT_OPEN",
    "message": "Chỉ điểm danh được từ 15 phút trước giờ học",
    "opens_at": "2026-12-03T10:45:00.000Z"
  }
}
```

**Mạng chậm, bấm lưu hai lần:** sinh `Idempotency-Key` một lần khi mở màn điểm danh (hoặc khi bấm Lưu lần đầu), dùng lại key đó cho mọi lần thử lại cùng nội dung. Lần thứ hai nhận lại đúng kết quả lần đầu, không ghi thêm. Người dùng sửa trạng thái rồi bấm Lưu lại thì sinh key mới.

**Giới hạn sửa của giáo viên:** 24 giờ tính từ `session.attendance_taken_at` (lần lưu đầu). FE có thể ẩn nút sửa khi đã quá hạn. Nhân viên và Admin sửa được không giới hạn.

#### `PATCH /attendance-records/{id}`

Quyền: `attendance.take`. Sửa **một** dòng sau khi đã lưu; `id` là `records[].id` từ `GET` / `PUT`.

```json
{ "status": "absent", "absence_excused": false, "note": "Không báo trước" }
```

- Gửi các trường cần đổi trong `status`, `absence_excused`, `note`.
- Đổi sang vắng thì phải có `absence_excused` (nếu dòng chưa có sẵn), nếu không thì `422 ATTENDANCE_EXCUSE_REQUIRED`.
- Đổi sang có mặt / trễ thì `absence_excused` tự về `null`.
- Giáo viên: chỉ trong 24 giờ (`409 ATTENDANCE_EDIT_EXPIRED`).
- Mỗi lần đổi trạng thái được ghi vào nhật ký thao tác.

`200`:

```json
{
  "data": {
    "id": "…",
    "session_id": "…",
    "enrollment_id": "…",
    "student_id": "…",
    "status": "absent",
    "absence_excused": false,
    "note": "Không báo trước",
    "updated_at": "…"
  }
}
```

`404 ATTENDANCE_RECORD_NOT_FOUND` nếu không tồn tại hoặc ngoài phạm vi.

### 5.4 Chuyên cần

**Công thức** (đã chốt): `attendance_rate = (có mặt + trễ) / số buổi đã điểm danh × 100`, làm tròn một chữ số thập phân.

- Trễ tính là có mặt.
- Vắng có phép **vẫn bị trừ**, nhưng được đếm riêng (`absent_excused` / `absent_unexcused`) để hiển thị.
- Chỉ tính buổi chưa hủy và đã điểm danh.

#### `GET /classes/{id}/attendance-summary`

Quyền: `classes.read` (giáo viên: lớp mình phụ trách). Chuyên cần từng học viên của lớp (ATT-08), không phân trang.

```json
{
  "data": {
    "class_id": "…",
    "sessions_held": 12,
    "students": [
      {
        "enrollment_id": "…",
        "enrollment_status": "active",
        "student": { "id": "…", "code": "HV-0142", "full_name": "Nguyễn Minh Anh" },
        "sessions_taken": 12,
        "present_count": 10,
        "late_count": 1,
        "absent_excused": 1,
        "absent_unexcused": 0,
        "attendance_rate": 91.7
      }
    ]
  }
}
```

- `sessions_held`: số buổi của lớp đã điểm danh.
- `students`: mọi ghi danh của lớp, kể cả đã kết thúc / bảo lưu (lọc bằng `enrollment_status` nếu cần). Học viên chưa có buổi nào: các số đếm là `0`, `attendance_rate` là `null`.

#### `GET /students/{id}/attendance?page=&page_size=`

Quyền: `students.read`. Lịch sử điểm danh của một học viên.

```json
{
  "data": {
    "summary": [
      {
        "enrollment_id": "…",
        "class_id": "…",
        "class_name": "Toán 9A",
        "enrollment_status": "active",
        "sessions_taken": 12,
        "present_count": 10,
        "late_count": 1,
        "absent_excused": 1,
        "absent_unexcused": 0,
        "attendance_rate": 91.7
      }
    ],
    "records": [
      {
        "id": "…",
        "session": {
          "id": "…",
          "starts_at": "…",
          "local_date": "2026-12-03",
          "class": { "id": "…", "name": "Toán 9A" }
        },
        "status": "absent",
        "absence_excused": true,
        "note": "Ốm"
      }
    ]
  },
  "meta": { "page": 1, "page_size": 20, "total": 37 }
}
```

- `summary`: mỗi lớp học viên từng ghi danh một dòng, mới nhất trước. Không phân trang.
- `records`: các buổi đã điểm danh, mới nhất trước, **phân trang** theo `meta`.
- Giáo viên chỉ thấy các lớp mình phụ trách.

## 6. Luồng gợi ý cho màn điểm danh (giáo viên, điện thoại)

1. Màn chính: `GET /sessions/today`. Nút "Điểm danh" bật khi `attendance_open`; hiện nhãn theo `display_status`.
2. Mở buổi: `GET /sessions/{id}/attendance`. Mọi học viên mặc định có mặt; giáo viên chỉ chạm vào người vắng / trễ. Chọn "Vắng" thì bắt buộc chọn "Có phép" / "Không phép" ngay trên dòng đó.
3. Lưu: `PUT /sessions/{id}/attendance` kèm `Idempotency-Key`, có thể chỉ gửi các dòng khác "có mặt". Mạng lỗi thì thử lại với **cùng key**.
4. Sau khi lưu: hiện kết quả từ response. Trong 24 giờ, sửa bằng `PATCH /attendance-records/{id}` (một dòng) hoặc `PUT` lại cả lớp.

Lưu điểm danh 20 học viên mất dưới 1 giây phía API (có test tự động).

## 7. Bảng mã lỗi mới

Bổ sung cho các bảng ở phase 0, 1.

| HTTP | `code`                                             | Ý nghĩa                          | FE xử lý                  |
| ---- | -------------------------------------------------- | -------------------------------- | ------------------------- |
| 404  | `SESSION_NOT_FOUND`, `ATTENDANCE_RECORD_NOT_FOUND` | Không tồn tại hoặc ngoài phạm vi | Toast, quay về lịch       |
| 409  | `SESSION_CANCELLED`                                | Buổi đã hủy                      | Tải lại buổi              |
| 409  | `SESSION_ATTENDED`                                 | Hủy buổi đã điểm danh            | Hiện `message`            |
| 409  | `ATTENDANCE_NOT_OPEN`                              | Chưa tới giờ điểm danh           | Hiện `opens_at`           |
| 409  | `ATTENDANCE_EDIT_EXPIRED`                          | Giáo viên sửa sau 24 giờ         | Báo liên hệ nhân viên     |
| 422  | `ATTENDANCE_EXCUSE_REQUIRED`                       | Vắng thiếu có phép / không phép  | Báo tại dòng theo `field` |
| 422  | `ENROLLMENT_NOT_IN_SESSION`                        | Học viên không thuộc buổi        | Tải lại danh sách         |

Mã đã có từ phase trước dùng lại ở đây: `CLASS_CLOSED`, `ROOM_NOT_IN_BRANCH`, `ROOM_NOT_FOUND`, `TEACHER_NOT_FOUND`, `TEACHER_INACTIVE`, `CLASS_NOT_FOUND`, `BRANCH_NOT_ASSIGNED`.

## 8. Ràng buộc nhập liệu

| Trường                    | Ràng buộc                                              |
| ------------------------- | ------------------------------------------------------ |
| `starts_at`               | ISO 8601 có múi giờ, ví dụ `2026-12-03T18:00:00+07:00` |
| `duration_min`            | Số nguyên 15–600                                       |
| `from`, `to`              | `YYYY-MM-DD`, `to >= from`, tối đa 62 ngày             |
| `reason`                  | 1–500 ký tự                                            |
| `class_ids` (bulk-cancel) | 1–200 phần tử                                          |
| `records`                 | Tối đa 200 dòng, không trùng `enrollment_id`           |
| `note`                    | Tối đa 500 ký tự                                       |

## 9. Chưa có ở phase 2

- Khóa theo kỳ lương đã duyệt (`PAYROLL_LOCKED`): phase 4.
- Cờ nợ học phí trong danh sách điểm danh: phase 3.
- Bật / tắt nhắc lịch cho buổi (`PATCH /sessions/{id}/reminder`): phase 5.
- Khôi phục buổi đã hủy, xóa buổi.
