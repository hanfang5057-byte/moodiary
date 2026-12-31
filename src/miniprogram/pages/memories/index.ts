import {
  registerPage,
  connect,
  caption,
  grid,
  shift,
  readerPageState,
} from '../../reader/history.js';
import { dateLabel } from '../../reader/date.js';
import { failureMessage } from '../../reader/model.js';
import { readPageShellLayout } from '../../layout.js';

const stateOf = readerPageState();

function clearedData() {
  return {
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
    this.setData(clearedData());
  },
  dropSession(message: string) {
    const state = stateOf(this);
    state.sessionEpoch++;
    state.taskEpoch++;
    state.connection = null;
    state.accountKey = '';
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
    this.setData({ height: readPageShellLayout().contentHeight, busy: true, error: '' });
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
    await this.loadMonth(selected.slice(0, 7), selected);
  },
  async loadMonth(month: string, selected = '') {
    const state = stateOf(this);
    const connection = state.connection;
    if (connection === null) return;
    if (month > this.data.today.slice(0, 7) || month < '0001-01') return;
    const id = ++state.taskEpoch;
    const session = state.sessionEpoch;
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
    const result = await connection.api.readMonth({ month });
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
    await this.select(
      selected || cells.filter((c) => c.marked && c.day <= this.data.today).pop()?.day || start,
    );
  },
  async select(day: string) {
    const state = stateOf(this);
    const connection = state.connection;
    if (connection === null || day > this.data.today) return;
    const id = ++state.taskEpoch;
    const session = state.sessionEpoch;
    this.setData({ day, caption: caption(day), busy: true, error: '', text: '', count: 0 });
    const result = await connection.api.readDay({ day, limit: 1 });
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
  onUnload() {
    const state = stateOf(this);
    state.sessionEpoch++;
    state.taskEpoch++;
    state.connection = null;
    state.accountKey = '';
  },
});
