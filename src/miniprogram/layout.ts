const MIN_NAV_HEIGHT = 44;
const MIN_CONTENT_HEIGHT = 200;
const MENU_GAP = 8;

export interface PageShellLayout {
  readonly statusBarHeight: number;
  readonly navBarHeight: number;
  readonly menuRightInset: number;
  readonly safeAreaBottom: number;
  readonly contentHeight: number;
  readonly windowWidth: number;
}

export function readPageShellLayout(): PageShellLayout {
  const windowInfo = wx.getWindowInfo();
  const menu = wx.getMenuButtonBoundingClientRect();
  const statusBarHeight = windowInfo.statusBarHeight;
  const navBarHeight = Math.max(MIN_NAV_HEIGHT, (menu.top - statusBarHeight) * 2 + menu.height);
  const menuRightInset = Math.max(0, windowInfo.windowWidth - menu.left + MENU_GAP);
  const safeAreaBottom = Math.max(0, windowInfo.windowHeight - windowInfo.safeArea.bottom);
  const contentHeight = Math.max(
    MIN_CONTENT_HEIGHT,
    windowInfo.windowHeight - statusBarHeight - navBarHeight - safeAreaBottom,
  );
  return {
    statusBarHeight,
    navBarHeight,
    menuRightInset,
    safeAreaBottom,
    contentHeight,
    windowWidth: windowInfo.windowWidth,
  };
}
