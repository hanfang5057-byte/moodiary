import { probeP0Account, probeP0Transaction } from '../../p0-client.js';
import { readPageShellLayout } from '../../layout.js';
import { readP0DeviceLabel } from '../../runtime.js';

Page({
  data: {
    apiBase: '',
    accountStatus: '尚未验证',
    transactionStatus: '尚未验证',
    deviceLabel: '正在读取运行环境…',
    scrollHeight: 0,
  },
  onLoad() {
    const layout = readPageShellLayout();
    this.setData({
      deviceLabel: readP0DeviceLabel(),
      scrollHeight: layout.contentHeight,
    });
  },
  onApiBaseInput(event: WechatMiniprogram.Input) {
    this.setData({ apiBase: event.detail.value });
  },
  async onProbeAccount() {
    this.setData({ accountStatus: '正在验证…' });
    try {
      const result = await probeP0Account(this.data.apiBase);
      this.setData({
        accountStatus: `accountKey：${result.accountKey}；请求头：${result.observedHeaderNames.join('、') || '未观察到'}；来源证明：${result.sourceProof}`,
      });
    } catch (error: unknown) {
      this.setData({ accountStatus: `失败：${String(error)}` });
    }
  },
  async onProbeTransaction() {
    this.setData({ transactionStatus: '正在验证…' });
    try {
      const result = await probeP0Transaction(this.data.apiBase);
      this.setData({
        transactionStatus: `提交 ${result.committed} 条，回滚 ${result.rolledBack} 条，清理 ${result.cleanedUp} 条`,
      });
    } catch (error: unknown) {
      this.setData({ transactionStatus: `失败：${String(error)}` });
    }
  },
});
