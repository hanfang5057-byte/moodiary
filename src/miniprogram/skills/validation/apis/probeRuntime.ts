import { textContent, type ToolResult } from '../../_shared/tool-result.js';

export function probeRuntime(): ToolResult {
  const app = wx.getAppBaseInfo();
  const device = wx.getDeviceInfo();
  const windowInfo = wx.getWindowInfo();
  const structuredContent = {
    platform: device.platform,
    system: device.system,
    model: device.model,
    wechatVersion: app.version,
    sdkVersion: app.SDKVersion,
    language: app.language,
    windowWidth: windowInfo.windowWidth,
    windowHeight: windowInfo.windowHeight,
  };
  return {
    isError: false,
    content: [
      textContent(
        `运行环境：${device.platform} ${device.system}，${device.model}，微信 ${app.version}，基础库 ${app.SDKVersion}。`,
      ),
    ],
    structuredContent,
  };
}
