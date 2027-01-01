export function beijingDay() {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
}

export function entryTimeLabel(time: string | null) {
  return time === null ? '时间未记' : '记录于 ' + time;
}

export function dateLabel(day: string) {
  const date = new Date(day + 'T00:00:00Z');
  return {
    number: date.getUTCDate(),
    weekday: '星期' + '日一二三四五六'[date.getUTCDay()],
    month: date.getUTCFullYear() + ' 年 ' + (date.getUTCMonth() + 1) + ' 月',
  };
}
