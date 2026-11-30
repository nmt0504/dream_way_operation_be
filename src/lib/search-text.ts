// Lowercase without Vietnamese diacritics, so "Nguyễn Minh" matches "nguyen minh".
export const normalizeSearch = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

export const buildSearchText = (parts: (string | null | undefined)[]) =>
  normalizeSearch(parts.filter(Boolean).join(' '));

// Escape LIKE wildcards in user input
export const likeEscape = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);
