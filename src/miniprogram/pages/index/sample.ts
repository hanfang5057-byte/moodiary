import { entryTimeLabel } from '../../reader/date.js';

export interface P0Entry {
  readonly entryId: string;
  readonly time: string | null;
  readonly timeLabel: string;
  readonly text: string;
  readonly showMedia: boolean;
}

export const P0_ENTRY_COUNT = 200;

function formatTime(index: number): string {
  const totalMinutes = (6 * 60 + (index - 1) * 4) % (24 * 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function shortText(index: number): string {
  return `第 ${index} 条 P0 样张：今天把一件小事认真记下来。长文连续滚动时不应该被切成翻页，也不应该为了横线把正文变成图片。`;
}

function longText(index: number): string {
  return `第 ${index} 条 P0 长文样张：傍晚沿着河边慢慢走了一圈，风从桥洞里穿过来，路灯刚好亮起。我把路上想到的事一件件写下来，想确认自动换行后的每一行文字都与纸面横线对齐，切换字号和行距时正文、留白与阅读位置仍然稳定。这一段故意写得长一些，用来观察连续滚动、节点数量和换行后的行高表现；即使整日有两百条记录，也应该保持纸面余白和清楚的层次，而不是把整日包成一个巨大的节点。`;
}

export function createP0Entries(): readonly P0Entry[] {
  return Array.from({ length: P0_ENTRY_COUNT }, (_, offset) => {
    const index = offset + 1;
    const time = index % 13 === 0 ? null : formatTime(index);
    return {
      entryId: `e_${String(index).padStart(4, '0')}`,
      time,
      timeLabel: entryTimeLabel(time),
      text: index % 7 === 0 ? longText(index) : shortText(index),
      showMedia: index === 12 || index === 97,
    };
  });
}
