import { textContent, type ToolResult } from '../../_shared/tool-result.js';

export interface ProbeImageInput {
  readonly imagePath?: string;
}

function readImageInfo(
  imagePath: string,
): Promise<WechatMiniprogram.GetImageInfoSuccessCallbackResult> {
  return new Promise((resolve, reject) => {
    wx.getImageInfo({
      src: imagePath,
      success(result) {
        resolve(result);
      },
      fail(error) {
        reject(error.errMsg);
      },
    });
  });
}

export async function probeImage(input: ProbeImageInput = {}): Promise<ToolResult> {
  const imagePath = input.imagePath?.trim() ?? '';
  if (imagePath.length === 0) {
    return {
      isError: true,
      content: [textContent('本轮没有可读取的图片路径，请附上图片后再检查。')],
      structuredContent: { available: false },
    };
  }
  try {
    const image = await readImageInfo(imagePath);
    return {
      isError: false,
      content: [
        textContent(
          `图片临时文件可读取：${image.type}，${image.width} × ${image.height}，方向 ${image.orientation}。`,
        ),
      ],
      structuredContent: {
        available: true,
        width: image.width,
        height: image.height,
        type: image.type,
        orientation: image.orientation,
      },
    };
  } catch (error: unknown) {
    return {
      isError: true,
      content: [textContent(`图片临时文件不可读取：${String(error)}`)],
      structuredContent: { available: false },
    };
  }
}
