/**
 * 在线状态（"谁在线、在干什么"）。
 *
 * 判定口径：
 *  - **在房里**（`seated`）→ 一定在线，状态"打牌中"，附带房号（别人可以点进去）
 *  - **在大厅** → 靠心跳（前端每 15 秒调一次 `/api/presence`），超过 TTL 算离线
 *
 * 为什么大厅用心跳而不是长连接：大厅本来就没有 WebSocket（只有进房才连），
 * 为了一个列表单独开一条常驻连接、还要处理重连，成本比每 15 秒一个 GET 高得多。
 */

export type PresenceStatus = 'lobby' | 'playing';

export interface PresenceRow {
  readonly id: number;
  readonly username: string;
  readonly status: PresenceStatus;
  /** 打牌中才有；别人点"加入"时用它 */
  readonly roomCode: string | null;
  readonly onlineSince: number;
}

/** 大厅心跳的有效期。留得比轮询间隔（15s）宽很多，避免切标签页被浏览器降频就"掉线" */
export const PRESENCE_TTL_MS = 90_000;

interface Entry {
  id: number;
  username: string;
  lastSeen: number;
  since: number;
}

const beats = new Map<number, Entry>();
/** userId → (房号 → 用户名)。允许同账号同时坐在多个房间，账才不会乱删 */
const seated = new Map<number, Map<string, string>>();

export function touch(userId: number, username: string, now = Date.now()): void {
  const prev = beats.get(userId);
  beats.set(userId, { id: userId, username, lastSeen: now, since: prev?.since ?? now });
}

export function enterRoom(userId: number, username: string, roomCode: string, now = Date.now()): void {
  touch(userId, username, now);
  const rooms = seated.get(userId) ?? new Map<string, string>();
  rooms.set(roomCode, username);
  seated.set(userId, rooms);
}

export function leaveRoom(userId: number, roomCode: string): void {
  const rooms = seated.get(userId);
  if (!rooms) return;
  rooms.delete(roomCode);
  if (rooms.size === 0) seated.delete(userId);
}

function roomsOf(userId: number): string | null {
  const rooms = seated.get(userId);
  if (!rooms || rooms.size === 0) return null;
  return [...rooms.keys()][0];
}

/** 当前在线的人。自己排最前，其余"打牌中"优先，再按名字。 */
export function snapshot(selfId: number | null, now = Date.now()): PresenceRow[] {
  for (const [id, e] of beats) {
    if (!seated.has(id) && now - e.lastSeen > PRESENCE_TTL_MS) beats.delete(id);
  }
  const rows: PresenceRow[] = [];
  const seen = new Set<number>();
  for (const [id, e] of beats) {
    seen.add(id);
    rows.push({
      id,
      username: e.username,
      status: seated.has(id) ? 'playing' : 'lobby',
      roomCode: roomsOf(id),
      onlineSince: e.since,
    });
  }
  for (const [id, rooms] of seated) {
    if (seen.has(id)) continue;
    const [roomCode, username] = [...rooms.entries()][0] ?? [null, ''];
    rows.push({ id, username, status: 'playing', roomCode, onlineSince: now });
  }

  rows.sort((a, b) => {
    if (a.id === selfId) return -1;
    if (b.id === selfId) return 1;
    if (a.status !== b.status) return a.status === 'playing' ? -1 : 1;
    return a.username.localeCompare(b.username, 'zh');
  });
  return rows;
}

export function clearRoom(roomCode: string): void {
  for (const [id, rooms] of seated) {
    rooms.delete(roomCode);
    if (rooms.size === 0) seated.delete(id);
  }
}

export function resetPresence(): void {
  beats.clear();
  seated.clear();
}
