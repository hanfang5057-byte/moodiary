import type { MediaObserverScope } from './media.js';
import '../zod-config.js';
import { createApiClient, type ApiClient, type ApiResult } from '../api-client.js';
import { authFailure, openSession } from '../auth.js';
import { SERVICE_API_BASE } from '../config.js';
import { ok, err } from '../../shared/result.js';
import { dateLabel } from './date.js';
import { formatDayHeading } from './model.js';

export interface ReaderConnection {
  readonly api: ApiClient;
  readonly accountKey: string;
}

export async function connect(): Promise<ApiResult<ReaderConnection>> {
  if (!SERVICE_API_BASE) return err(authFailure('UNAVAILABLE'));
  const api = createApiClient({ baseUrl: SERVICE_API_BASE });
  const session = await openSession(api, true);
  if (!session.ok) return session;
  api.setToken(session.value.token);
  return ok({ api, accountKey: session.value.accountKey });
}

export function pageState<T extends object>(create: () => T): (page: object) => T {
  const states = new WeakMap<object, T>();
  return (page) => {
    let state = states.get(page);
    if (state === undefined) {
      state = create();
      states.set(page, state);
    }
    return state;
  };
}

export interface ReaderPageState {
  connection: ReaderConnection | null;
  accountKey: string;
  sessionEpoch: number;
  taskEpoch: number;
  loaded: boolean;
}

export function readerPageState(): (page: object) => ReaderPageState {
  return pageState<ReaderPageState>(() => ({
    connection: null,
    accountKey: '',
    sessionEpoch: 0,
    taskEpoch: 0,
    loaded: false,
  }));
}

export function caption(day: string) {
  return formatDayHeading(day) + ' · ' + dateLabel(day).weekday;
}

export function searchCaption(day: string) {
  return dateLabel(day).month + ' ' + dateLabel(day).number + ' 日 · ' + dateLabel(day).weekday;
}

export function grid(month: string, days: readonly { day: string }[]) {
  const first = new Date(month + '-01T00:00:00Z');
  const offset = (first.getUTCDay() + 6) % 7;
  first.setUTCMonth(first.getUTCMonth() + 1, 0);
  const marked = new Set(days.map((d) => d.day));
  return Array.from({ length: offset + first.getUTCDate() }, (_, i) => {
    const number = i - offset + 1;
    const day = month + '-' + String(number).padStart(2, '0');
    return { day, number, marked: marked.has(day) };
  });
}
export function shift(month: string, delta: number) {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 7);
}
export function highlight(text: string, query: string) {
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text
    .split(new RegExp('(' + literal + ')', 'g'))
    .map((value, index) => ({ value, hit: index % 2 === 1, index }));
}

export function registerPage<Data extends object, Methods extends object>(
  options: { data: Data } & Methods &
    ThisType<
      Methods &
        MediaObserverScope & {
          data: Data;
          setData(patch: Record<string, unknown>, callback?: () => void): void;
        }
    >,
) {
  Page(options);
  return options;
}
