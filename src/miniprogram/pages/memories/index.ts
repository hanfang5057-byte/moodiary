import type { ApiClient } from '../../api-client.js';
import {
  registerPage,
  connect,
  caption,
  grid,
  shift,
  readerPageState,
  pageState,
} from '../../reader/history.js';
import { dateLabel, beijingDay, entryTimeLabel } from '../../reader/date.js';
import { failureMessage, formatDayHeading } from '../../reader/model.js';
import { readPageShellLayout } from '../../layout.js';

const stateOf = readerPageState();

type MonthView = Pick<
  ReturnType<typeof clearedData>,
  'cells' | 'day' | 'caption' | 'dateText' | 'weekday' | 'count' | 'timeLabel' | 'text'
>;
const monthsOf = pageState(() => new Map<string, MonthView>());
const MAX_MONTHS = 3;

function clearedData() {
  return {
    currentMonth: '',
    today: '',
    month: '',
    title: '',
    cells: [] as ReturnType<typeof grid>,
    day: '',
    caption: '',
    dateText: '',
    weekday: '',
    count: 0,
    timeLabel: '',
    text: '',
  };
}

export const page = registerPage({
  data: {
    height: 0,
    week: ['一', '二', '三', '四', '五', '六', '日'],
    ...clearedData(),
    error: '',
    busy: true,
  },
  clearData() {
    monthsOf(this).clear();
    stateOf(this).loaded = false;
    this.setData(clearedData());
  },
  dropSession(message: string) {
    const state = stateOf(this);
    state.sessionEpoch++;
    state.taskEpoch++;
    state.connection = null;
    state.accountKey = '';
    state.loaded = false;
    monthsOf(this).clear();
    this.setData({ ...clearedData(), busy: false, error: message });
  },
  async onShow() {
    await this.onRetry();
  },
  async onRetry() {
    const state = stateOf(this);
    const id = ++state.sessionEpoch;
    state.taskEpoch++;
    state.connection = null;
    this.setData({ height: readPageShellLayout().contentHeight, busy: !state.loaded, error: '' });
    const opened = await connect();
    if (id !== state.sessionEpoch) return;
    if (!opened.ok) {
      this.dropSession(failureMessage(opened.error));
      return;
    }
    const connection = opened.value;
    const sameAccount = state.accountKey !== '' && state.accountKey === connection.accountKey;
    const changed = state.accountKey !== '' && !sameAccount;
    state.accountKey = connection.accountKey;
    if (changed) this.clearData();
    if (sameAccount && state.loaded && this.data.today === beijingDay()) {
      state.connection = connection;
      await this.loadMonth(this.data.month, this.data.day, true);
      return;
    }
    const account = await connection.api.readAccount();
    if (id !== state.sessionEpoch) return;
    if (!account.ok) {
      this.dropSession(failureMessage(account.error));
      return;
    }
    state.connection = connection;
    const { today, latestDay } = account.value;
    const selected = sameAccount && this.data.day !== '' ? this.data.day : latestDay || today;
    this.setData({ today, currentMonth: today.slice(0, 7) });
    await this.loadMonth(selected.slice(0, 7), selected, sameAccount && state.loaded);
  },
  async loadMonth(month: string, selected = '', preserve = false) {
    const state = stateOf(this);
    const connection = state.connection;
    if (connection === null) return;
    if (month > this.data.today.slice(0, 7) || month < '0001-01') return;
    const id = ++state.taskEpoch;
    const session = state.sessionEpoch;
    const start = month + '-01';
    state.loaded = false;
    const cached = monthsOf(this).get(month);
    const showCache = cached && month !== this.data.month && (!selected || selected === cached.day);
    if (showCache)
      this.setData({ ...cached, month, title: dateLabel(start).month, busy: false, error: '' });
    else if (!preserve)
      this.setData({
        month,
        title: dateLabel(start).month,
        cells: [],
        day: selected || start,
        busy: true,
        error: '',
        text: '',
        count: 0,
      });
    const marks = connection.api.readMonth({ month });
    // The latest marked date can change while a month is off screen.
    const previewDay = selected || (showCache && cached.count > 0 ? cached.day : '');
    const preview = previewDay ? connection.api.readDay({ day: previewDay, limit: 1 }) : undefined;
    const result = await marks;
    if (
      id !== state.taskEpoch ||
      session !== state.sessionEpoch ||
      state.connection !== connection
    ) {
      return;
    }
    if (!result.ok) {
      if (result.error.code === 'SESSION_EXPIRED') {
        this.dropSession(failureMessage(result.error));
        return;
      }
      this.setData({ error: failureMessage(result.error), busy: false });
      return;
    }
    const cells = grid(month, result.value.days);
    this.setData({ cells });
    const day =
      selected || cells.filter((c) => c.marked && c.day <= this.data.today).pop()?.day || start;
    if (!selected && result.value.days.length === 0) {
      this.showPreview(day, 0, '', '');
      return;
    }
    const expectedCount = result.value.days.find((item) => item.day === day)?.count ?? 0;
    await this.select(
      day,
      day === previewDay ? preview : undefined,
      preserve || Boolean(showCache && cached.day === day),
      expectedCount,
    );
  },
  showPreview(day: string, count: number, timeLabel: string, text: string) {
    const view = {
      day,
      caption: caption(day),
      dateText: formatDayHeading(day),
      weekday: dateLabel(day).weekday,
      count,
      timeLabel,
      text,
    };
    const months = monthsOf(this);
    months.delete(this.data.month);
    months.set(this.data.month, { ...view, cells: this.data.cells });
    for (const oldest of Array.from(months.keys()).slice(0, -MAX_MONTHS)) months.delete(oldest);
    stateOf(this).loaded = true;
    this.setData({ ...view, busy: false });
  },
  async select(
    day: string,
    preview?: ReturnType<ApiClient['readDay']>,
    preserve = false,
    expectedCount?: number,
  ) {
    const state = stateOf(this);
    const connection = state.connection;
    if (connection === null || day > this.data.today) return;
    const id = ++state.taskEpoch;
    const session = state.sessionEpoch;
    state.loaded = false;
    if (!preserve)
      this.setData({
        day,
        caption: caption(day),
        dateText: formatDayHeading(day),
        weekday: dateLabel(day).weekday,
        busy: true,
        error: '',
        text: '',
        count: 0,
      });
    let result = await (preview ?? connection.api.readDay({ day, limit: 1 }));
    let retried = false;
    for (;;) {
      if (
        id !== state.taskEpoch ||
        session !== state.sessionEpoch ||
        state.connection !== connection
      ) {
        return;
      }
      if (!result.ok) {
        if (result.error.code === 'SESSION_EXPIRED') {
          this.dropSession(failureMessage(result.error));
          return;
        }
        this.setData({ busy: false, error: failureMessage(result.error) });
        return;
      }
      const total = result.value.total;
      const currentMarked = this.data.cells.some((cell) => cell.day === day && cell.marked);
      const stalePreview =
        expectedCount === undefined ? currentMarked && total === 0 : total < expectedCount;
      if (!retried && stalePreview) {
        retried = true;
        result = await connection.api.readDay({ day, limit: 1 });
        continue;
      }
      const marked = total > 0;
      if (currentMarked !== marked) {
        this.setData({
          cells: this.data.cells.map((cell) => (cell.day === day ? { ...cell, marked } : cell)),
        });
      }
      const first = result.value.items[0];
      this.showPreview(day, total, entryTimeLabel(first?.time ?? null), first?.text ?? '');
      return;
    }
  },
  onPick(e: { detail: { value: string } }) {
    return this.loadMonth(e.detail.value);
  },
  goToday() {
    return this.loadMonth(this.data.currentMonth, this.data.today);
  },
  onPrev() {
    return this.loadMonth(shift(this.data.month, -1));
  },
  onNext() {
    return this.loadMonth(shift(this.data.month, 1));
  },
  onDay(e: { currentTarget: { dataset: { day: string } } }) {
    if (this.data.cells.length === 0) return undefined;
    return this.select(e.currentTarget.dataset.day);
  },
  onUnload() {
    const state = stateOf(this);
    state.sessionEpoch++;
    state.taskEpoch++;
    state.connection = null;
    state.accountKey = '';
    state.loaded = false;
    monthsOf(this).clear();
  },
});
