import { registerPage, connect } from '../../reader/history.js';
import { failureMessage } from '../../reader/model.js';
import { readPageShellLayout } from '../../layout.js';
export const page = registerPage({
  data: { height: 0, name: '', count: 0, error: '' },
  async onShow() {
    this.setData({ height: readPageShellLayout().contentHeight });
    const connection = await connect();
    const account = connection.ok ? await connection.value.readAccount() : connection;
    if (!account.ok) {
      this.setData({ error: failureMessage(account.error) });
      return;
    }
    this.setData({
      name: account.value.displayName || '微信用户',
      count: account.value.dayCount,
      error: '',
    });
  },
});
