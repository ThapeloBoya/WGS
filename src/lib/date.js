export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function getCurrentMonthYear() {
  const now = new Date();
  return { month: now.getMonth() + 1, year: now.getFullYear() };
}

export function getPreviousMonthYear() {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return { month: d.getMonth() + 1, year: d.getFullYear() };
}

export function getMonthName(month) {
  return MONTH_NAMES[month - 1] || '';
}

export function formatMonthYear(month, year) {
  return `${getMonthName(month)} ${year}`;
}

export function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Build a list of month/year options for the selector.
 * Includes months from the earliest of (startYear/startMonth) through
 * `monthsAhead` months into the future from today.
 */
export function buildMonthOptions({
  startYear = 2024,
  startMonth = 1,
  monthsAhead = 6,
} = {}) {
  const now = new Date();
  const end = new Date(now.getFullYear(), now.getMonth() + monthsAhead, 1);
  const start = new Date(startYear, startMonth - 1, 1);

  const options = [];
  const cursor = new Date(end);
  while (cursor >= start) {
    options.push({
      month: cursor.getMonth() + 1,
      year: cursor.getFullYear(),
      value: `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}`,
      label: formatMonthYear(cursor.getMonth() + 1, cursor.getFullYear()),
    });
    cursor.setMonth(cursor.getMonth() - 1);
  }
  return options;
}

export function monthKey(month, year) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function parseMonthKey(key) {
  const [year, month] = key.split('-').map(Number);
  return { month, year };
}
