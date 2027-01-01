import { registerPage, connect, readerPageState } from '../../reader/history.js';
import { failureMessage } from '../../reader/model.js';
import { readPageShellLayout } from '../../layout.js';
import {
  DEFAULT_READER_PREFERENCES,
  readerTextStyle,
  wxPreferenceStore,
} from '../../reader/preferences.js';
import { FONT_PRESET_IDS, FONT_PRESETS, isFontPresetId, type FontPresetId } from '../../theme.js';

interface FontOption {
  readonly id: FontPresetId;
  readonly label: string;
}

const FONT_OPTIONS: readonly FontOption[] = FONT_PRESET_IDS.map((id) => ({
  id,
  label: FONT_PRESETS[id].label,
}));
const stateOf = readerPageState();

function connectedAccount(page: object): string | null {
  const state = stateOf(page);
  return state.connection === null ? null : state.connection.accountKey;
}

export const page = registerPage({
  data: {
    height: 0,
    accountKey: '',
    ready: false,
    fonts: [...FONT_OPTIONS],
    font: DEFAULT_READER_PREFERENCES.font,
    showLines: DEFAULT_READER_PREFERENCES.showLines,
    textStyle: readerTextStyle(DEFAULT_READER_PREFERENCES),
    error: '',
  },
  onLoad() {
    this.setData({ height: readPageShellLayout().contentHeight });
  },
  async onShow() {
    const state = stateOf(this);
    const id = ++state.sessionEpoch;
    state.taskEpoch++;
    state.connection = null;
    state.accountKey = '';
    this.setData({ accountKey: '', ready: false, error: '' });
    const opened = await connect();
    if (id !== state.sessionEpoch) return;
    if (!opened.ok) {
      this.setData({ error: failureMessage(opened.error) });
      return;
    }
    state.connection = opened.value;
    state.accountKey = opened.value.accountKey;
    const preferences = wxPreferenceStore.read(opened.value.accountKey);
    this.setData({
      accountKey: opened.value.accountKey,
      ready: true,
      font: preferences.font,
      showLines: preferences.showLines,
      textStyle: readerTextStyle(preferences),
    });
  },
  persist() {
    const accountKey = connectedAccount(this);
    if (accountKey === null) return;
    wxPreferenceStore.write(accountKey, {
      font: this.data.font,
      showLines: this.data.showLines,
    });
  },
  onFontSelect(event: { currentTarget: { dataset: { font?: string } } }) {
    const font = event.currentTarget.dataset.font ?? '';
    if (connectedAccount(this) === null) return;
    if (!isFontPresetId(font)) return;
    this.setData({
      font,
      textStyle: readerTextStyle({ font, showLines: this.data.showLines }),
    });
    this.persist();
  },
  toggleLines() {
    if (connectedAccount(this) === null) return;
    const showLines = !this.data.showLines;
    this.setData({
      showLines,
      textStyle: readerTextStyle({ font: this.data.font, showLines }),
    });
    this.persist();
  },
  onUnload() {
    const state = stateOf(this);
    state.sessionEpoch++;
    state.taskEpoch++;
    state.connection = null;
    state.accountKey = '';
  },
});
