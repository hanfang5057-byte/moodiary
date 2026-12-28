import { FONT_PRESETS, buildReaderTextStyle, type FontPresetId } from '../../theme.js';
import { createP0Entries } from './sample.js';
import { readP0DeviceLabel, readP0PageLayout } from '../../runtime.js';

Page({
  data: {
    entries: createP0Entries(),
    presetId: 'standard',
    fontSize: FONT_PRESETS.standard.fontSize,
    lineHeight: FONT_PRESETS.standard.lineHeight,
    textStyle: buildReaderTextStyle(
      FONT_PRESETS.standard.fontSize,
      FONT_PRESETS.standard.lineHeight,
      true,
    ),
    showLines: true,
    deviceLabel: '正在读取运行环境…',
    statusBarHeight: 0,
    scrollHeight: 0,
    menuRightInset: 0,
  },
  onLoad() {
    const layout = readP0PageLayout();
    this.setData({
      deviceLabel: readP0DeviceLabel(),
      statusBarHeight: layout.statusBarHeight,
      scrollHeight: layout.scrollHeight,
      menuRightInset: layout.menuRightInset,
    });
  },
  useSmall() {
    this.applyPreset('small');
  },
  useStandard() {
    this.applyPreset('standard');
  },
  useLarge() {
    this.applyPreset('large');
  },
  useXLarge() {
    this.applyPreset('xlarge');
  },
  toggleLines() {
    const showLines = !this.data.showLines;
    this.setData({
      showLines,
      textStyle: buildReaderTextStyle(this.data.fontSize, this.data.lineHeight, showLines),
    });
  },
  applyPreset(id: FontPresetId) {
    const preset = FONT_PRESETS[id];
    this.setData({
      presetId: id,
      fontSize: preset.fontSize,
      lineHeight: preset.lineHeight,
      textStyle: buildReaderTextStyle(preset.fontSize, preset.lineHeight, this.data.showLines),
    });
  },
});
