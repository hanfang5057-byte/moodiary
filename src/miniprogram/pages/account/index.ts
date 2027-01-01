import { registerPage, connect, readerPageState } from '../../reader/history.js';
import { failureMessage } from '../../reader/model.js';
import { readPageShellLayout } from '../../layout.js';
import { FONT_PRESETS } from '../../theme.js';
import { wxPreferenceStore } from '../../reader/preferences.js';

const stateOf = readerPageState();

export const page = registerPage({
  data: { height: 0, name: '', count: 0, fontLabel: '标准字号', error: '' },
  dropSession(message: string) {
    const state = stateOf(this);
    state.sessionEpoch++;
    state.taskEpoch++;
    state.connection = null;
    state.accountKey = '';
    this.setData({ name: '', count: 0, fontLabel: '标准字号', error: message });
  },
  async onShow() {
    const state = stateOf(this);
    const id = ++state.sessionEpoch;
    state.taskEpoch++;
    state.connection = null;
    this.setData({ height: readPageShellLayout().contentHeight });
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
    if (changed) this.setData({ name: '', count: 0, error: '' });
    const account = await connection.api.readAccount();
    if (id !== state.sessionEpoch) return;
    if (!account.ok) {
      this.dropSession(failureMessage(account.error));
      return;
    }
    state.connection = connection;
    this.setData({
      name: account.value.displayName || '微信用户',
      count: account.value.dayCount,
      fontLabel: FONT_PRESETS[wxPreferenceStore.read(state.accountKey).font].label + '字号',
      error: '',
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
