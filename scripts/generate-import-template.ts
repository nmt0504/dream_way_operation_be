// Writes docs/fe_integration/mau-nhap-hoc-vien.xlsx from IMPORT_COLUMNS. Re-run after changing the template.
import ExcelJS from 'exceljs';

import { IMPORT_COLUMNS } from '../src/modules/students/students.import';

const required = new Set(['full_name', 'guardian_name', 'guardian_phone']);
(async () => {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('Học viên');
  sheet.addRow(IMPORT_COLUMNS.map((c) => (required.has(c.key) ? `${c.header}*` : c.header)));
  sheet.getRow(1).font = { bold: true };
  sheet.columns.forEach((col, i) => {
    col.width = [24, 14, 16, 24, 16, 12, 20, 18][i];
    // keep leading zeros of phone numbers and dates as typed
    col.numFmt = '@';
  });
  sheet.views = [{ state: 'frozen', ySplit: 1 }];

  const help = wb.addWorksheet('Hướng dẫn');
  help.columns = [{ width: 22 }, { width: 90 }];
  help.addRows([
    ['Cột', 'Cách nhập'],
    ['Họ tên*', 'Bắt buộc, tối đa 100 ký tự.'],
    ['Ngày sinh', 'dd/mm/yyyy, ví dụ 04/05/2012. Có thể để trống.'],
    ['SĐT học viên', '10 chữ số, bắt đầu bằng 0. Có thể để trống.'],
    ['Tên phụ huynh*', 'Bắt buộc.'],
    [
      'SĐT phụ huynh*',
      'Bắt buộc, 10 chữ số. Phụ huynh đã có trong hệ thống (trùng SĐT) sẽ được dùng lại; anh chị em ghi cùng SĐT.',
    ],
    ['Quan hệ', 'Ví dụ: Mẹ, Bố, Bà. Có thể để trống.'],
    ['Lớp', 'Tên lớp đúng như trong hệ thống, thuộc cơ sở đang nhập. Để trống nếu chưa ghi danh.'],
    ['Ngày bắt đầu học', 'dd/mm/yyyy. Chỉ nhập khi có lớp; để trống = ngày nhập.'],
    ['', ''],
    [
      'Lưu ý',
      'Chỉ nhập dữ liệu ở sheet "Học viên", giữ nguyên dòng tiêu đề. Tối đa 2000 dòng mỗi lần. Chạy thử trước để xem dòng lỗi.',
    ],
  ]);
  help.getRow(1).font = { bold: true };
  await wb.xlsx.writeFile('docs/fe_integration/mau-nhap-hoc-vien.xlsx');
})();
