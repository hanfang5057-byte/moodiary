const NAV_ROW_HEIGHT = 44;
const TOP_CONTENT_HEIGHT = 112;
const MIN_SCROLL_HEIGHT = 200;

export interface P0PageLayout {
  readonly statusBarHeight: number;
  readonly scrollHeight: number;
  readonly menuRightInset: number;
}

export function readP0DeviceLabel(): string {
  const app = wx.getAppBaseInfo();
  const device = wx.getDeviceInfo();
  return `${device.platform} ${device.system} · ${device.model} · 微信 ${app.version} · 基础库 ${app.SDKVersion}`;
}

export function readP0PageLayout(): P0PageLayout {
  const windowInfo = wx.getWindowInfo();
  const menu = wx.getMenuButtonBoundingClientRect();
  const contentHeight =
    windowInfo.windowHeight - windowInfo.statusBarHeight - NAV_ROW_HEIGHT - TOP_CONTENT_HEIGHT;
  return {
    statusBarHeight: windowInfo.statusBarHeight,
    scrollHeight: Math.max(MIN_SCROLL_HEIGHT, contentHeight),
    menuRightInset: Math.max(0, windowInfo.windowWidth - menu.left - 16),
  };
}
