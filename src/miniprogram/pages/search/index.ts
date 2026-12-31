import { registerPage, connect, caption, highlight } from '../../reader/history.js';
import { searchQuerySchema, type Entry } from '../../../shared/contracts/journal.js';
import { readPageShellLayout } from '../../layout.js';
import { failureMessage } from '../../reader/model.js';

function row(item: Entry, query: string) {
  return {
    entryId: item.entryId,
    time: item.time,
    caption: caption(item.day),
    parts: highlight(item.text, query),
    url: '/pages/detail/index?day=' + item.day + '&anchor=' + encodeURIComponent(item.entryId),
  };
}
let epoch = 0;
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
  reset(input: string) {
    epoch++;
    this.setData({ input, query: '', busy: false, error: '', rows: [], next: '' });
  },
  clear() {
    this.reset('');
  },
  onInput(e: { detail: { value: string } }) {
    this.reset(e.detail.value);
  },
  submit() {
    const query = searchQuerySchema.safeParse(this.data.input);
    if (!query.success) {
      this.reset(this.data.input);
      return;
    }
    this.reset(query.data);
    this.setData({ query: query.data });
    return this.onRetry();
  },
  more() {
    if (this.data.next && !this.data.busy) return this.onRetry();
    return undefined;
  },
  async onRetry() {
    const id = ++epoch;
    const { query, next, rows } = this.data;
    this.setData({ busy: true, error: '' });
    const connection = await connect();
    const result = connection.ok
      ? await connection.value.searchEntries({ query, cursor: next || undefined })
      : connection;
    if (id !== epoch) return;
    if (!result.ok) {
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
});
