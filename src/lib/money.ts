const vnd = new Intl.NumberFormat('vi-VN');

// 700000 -> "700.000đ" for user-facing messages and receipts
export const formatVND = (amount: number) => `${vnd.format(amount)}đ`;
