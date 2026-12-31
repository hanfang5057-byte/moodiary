import { readPageShellLayout } from '../../layout.js';
import { buildThemeVariables } from '../../theme.js';

const themeStyle = buildThemeVariables();

Component({
  properties: {
    title: {
      type: String,
      value: '',
    },
    subtitle: {
      type: String,
      value: '',
    },
    showBack: {
      type: Boolean,
      value: false,
    },
    backLabel: {
      type: String,
      value: '返回',
    },
    backUrl: {
      type: String,
      value: '/pages/index/index',
    },
  },
  data: {
    themeStyle,
    statusBarHeight: 0,
    navBarHeight: 44,
    menuRightInset: 0,
    safeAreaBottom: 0,
  },
  lifetimes: {
    attached() {
      const layout = readPageShellLayout();
      this.setData({
        statusBarHeight: layout.statusBarHeight,
        navBarHeight: layout.navBarHeight,
        menuRightInset: layout.menuRightInset,
        safeAreaBottom: layout.safeAreaBottom,
      });
    },
  },
  methods: {
    async goBack() {
      const stack = getCurrentPages();
      if (stack.length > 1) {
        await wx.navigateBack({ delta: 1 });
        return;
      }
      await wx.reLaunch({ url: this.data.backUrl });
    },
  },
});
