import {
  registerPage,
  connect,
  highlight,
  readerPageState,
  searchCaption,
} from '../../reader/history.js';
import { searchQuerySchema, type Entry } from '../../../shared/contracts/journal.js';
import { readPageShellLayout } from '../../layout.js';
import { entryTimeLabel } from '../../reader/date.js';
import { failureMessage } from '../../reader/model.js';

function row(item: Entry, query: string) {
  return {
    entryId: item.entryId,
    timeLabel: entryTimeLabel(item.time),
    caption: searchCaption(item.day),
    parts: highlight(item.text, query),
    url: '/pages/detail/index?day=' + item.day + '&anchor=' + encodeURIComponent(item.entryId),
  };
}
const pendingSubmit = new WeakSet();
const stateOf = readerPageState();
export const page = registerPage({
  data: {
    height: 0,
    input: '',
    query: '',
    busy: false,
    error: '',
    rows: [] as ReturnType<typeof row>[],
    next: '',
  },
  onLoad() {
    this.setData({ height: readPageShellLayout().contentHeight });
  },
  async onShow() {
    await this.revalidate();
  },
  async revalidate() {
    const state = stateOf(this);
    const id = ++state.sessionEpoch;
    state.taskEpoch++;
    state.connection = null;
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
    if (changed) {
      this.reset('');
    } else {
      this.setData({ busy: false, ...(sameAccount ? {} : { error: '' }) });
    }
    state.connection = connection;
    if (pendingSubmit.delete(this)) await this.submit();
  },
  dropSession(message: string) {
    pendingSubmit.delete(this);
    const state = stateOf(this);
    state.sessionEpoch++;
    state.taskEpoch++;
    state.connection = null;
    state.accountKey = '';
    this.setData({ input: '', query: '', busy: false, error: message, rows: [], next: '' });
  },
  reset(input: string) {
    pendingSubmit.delete(this);
    const state = stateOf(this);
    state.taskEpoch++;
    this.setData({ input, query: '', busy: false, error: '', rows: [], next: '' });
  },
  clear() {
    this.reset('');
  },
  onInput(e: { detail: { value: string } }) {
    this.reset(e.detail.value);
  },
  submit() {
    const state = stateOf(this);
    const query = searchQuerySchema.safeParse(this.data.input);
    if (!query.success) {
      this.reset(this.data.input);
      return;
    }
    if (state.connection === null) {
      pendingSubmit.add(this);
      return;
    }
    this.reset(query.data);
    this.setData({ query: query.data });
    return this.onRetry();
  },
  more() {
    const state = stateOf(this);
    if (state.connection !== null && this.data.next && !this.data.busy) return this.onRetry();
    return undefined;
  },
  async onRetry() {
    const state = stateOf(this);
    const connection = state.connection;
    if (connection === null) {
      await this.revalidate();
      return;
    }
    const { query, next, rows } = this.data;
    if (query === '') {
      this.setData({ error: '' });
      return;
    }
    const id = ++state.taskEpoch;
    const session = state.sessionEpoch;
    this.setData({ busy: true, error: '' });
    const result = await connection.api.searchEntries({ query, cursor: next || undefined });
    if (
      id !== state.taskEpoch ||
      session !== state.sessionEpoch ||
      connection !== state.connection
    ) {
      return;
    }
    if (!result.ok) {
      if (result.error.code === 'SESSION_EXPIRED') {
        this.dropSession(failureMessage(result.error));
        return;
      }
      if (result.error.code === 'CURSOR_STALE') this.setData({ next: '', rows: [] });
      this.setData({ busy: false, error: failureMessage(result.error) });
      return;
    }
    this.setData({
      busy: false,
      rows: rows.concat(result.value.items.map((item) => row(item, query))),
      next: result.value.next ?? '',
    });
  },
  onUnload() {
    const state = stateOf(this);
    state.sessionEpoch++;
    state.taskEpoch++;
    state.connection = null;
    state.accountKey = '';
  },
});
