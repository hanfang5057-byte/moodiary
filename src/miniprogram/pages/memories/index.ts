import { registerPage, connect, caption, grid, shift } from '../../reader/history.js';
import { dateLabel } from '../../reader/date.js';
import { failureMessage } from '../../reader/model.js';
import { readPageShellLayout } from '../../layout.js';
import type { ApiClient } from '../../api-client.js';

let api: ApiClient;
let epoch = 0;
export const page = registerPage({
  data: {
    height: 0,
    week: ['一', '二', '三', '四', '五', '六', '日'],
    currentMonth: '',
    today: '',
    month: '',
    title: '',
    cells: [] as ReturnType<typeof grid>,
    day: '',
    caption: '',
    count: 0,
    time: '',
    text: '',
    error: '',
    busy: true,
  },
  async onShow() {
    await this.onRetry();
  },
  async onRetry() {
    const id = ++epoch;
    this.setData({ height: readPageShellLayout().contentHeight, busy: true, error: '' });
    const connection = await connect();
    if (!connection.ok) {
      if (id === epoch) this.setData({ busy: false, error: failureMessage(connection.error) });
      return;
    }
    const account = await connection.value.readAccount();
    if (id !== epoch) return;
    if (!account.ok) {
      this.setData({ busy: false, error: failureMessage(account.error) });
      return;
    }
    api = connection.value;
    const { today, latestDay } = account.value;
    const selected = this.data.day || latestDay || today;
    this.setData({ today, currentMonth: today.slice(0, 7) });
    await this.loadMonth(selected.slice(0, 7), selected);
  },
  async loadMonth(month: string, selected = '') {
    if (month > this.data.today.slice(0, 7) || month < '0001-01') return;
    const id = ++epoch;
    const start = month + '-01';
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
    const result = await api.readMonth({ month });
    if (id !== epoch) return;
    if (!result.ok) {
      this.setData({ error: failureMessage(result.error), busy: false });
      return;
    }
    const cells = grid(month, result.value.days);
    this.setData({ cells });
    await this.select(
      selected || cells.filter((c) => c.marked && c.day <= this.data.today).pop()?.day || start,
    );
  },
  async select(day: string) {
    if (day > this.data.today) return;
    const id = ++epoch;
    this.setData({ day, caption: caption(day), busy: true, error: '', text: '', count: 0 });
    const result = await api.readDay({ day, limit: 1 });
    if (id !== epoch) return;
    if (!result.ok) {
      this.setData({ busy: false, error: failureMessage(result.error) });
      return;
    }
    const first = result.value.items[0];
    this.setData({
      busy: false,
      time: first?.time ?? '时间未记',
      text: first?.text ?? '',
      count: result.value.total,
    });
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
});
