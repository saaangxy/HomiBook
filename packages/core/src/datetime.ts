/**
 * 日期时间格式化 —— 统一使用运行环境本地时区。
 * core 保持零依赖(不引 dayjs):输出不带时区后缀的本地日期键,
 * 与 backend/src/lib/date-time.ts 的 dateKey/dateTimeKey 口径一致。
 */
const pad2 = (n: number) => String(n).padStart(2, '0');

/** 任意时刻 → 本地时区日期键 YYYY-MM-DD */
export function localDateKey(input: Date | string | number): string {
  const d = input instanceof Date ? input : new Date(input);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 任意时刻 → 本地时区日期时间 YYYY-MM-DDTHH:mm:ss(不带时区后缀) */
export function localDateTimeKey(input: Date | string | number): string {
  const d = input instanceof Date ? input : new Date(input);
  return `${localDateKey(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
