/**
 * 数据层：SQLite（`node:sqlite`，Node 22 内置）。
 *
 * 为什么用内置 SQLite 而不是 better-sqlite3：本项目对依赖极简，数据量是好友局级别，
 * 一个进程一个库文件足够；内置模块免去 Windows 上的原生编译。
 *
 * 落盘位置：<repo>/data/texas.db（可用 TEXAS_DATA_DIR 覆盖，测试用临时目录隔离）。
 *
 * 生涯分的口径：**净胜筹码**（每手结束后 stack 变化之和，补码不计）。
 * 不用"剩余筹码"是因为补码会让这个数字没有意义 —— 输光了补 1000，账面反而更高。
 */

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));

export const DATA_DIR = process.env.TEXAS_DATA_DIR ?? join(HERE, '..', '..', '..', 'data');
export const DB_FILE = join(DATA_DIR, 'texas.db');

const SCHEMA_VERSION = 1;

export interface UserRow {
  id: number;
  username: string;
  pass_hash: string;
  token_version: number;
  created_at: number;
  last_login: number | null;
}

export interface StatsRow {
  user_id: number;
  net: number;
  hands: number;
  wins: number;
  showdowns: number;
  showdown_wins: number;
  best_win: number;
  updated_at: number;
}

export interface HandResultInput {
  roomCode: string;
  handNo: number;
  userId: number;
  seat: number;
  /** 本手净胜（补码不计入） */
  delta: number;
  /** 本手赢下的底池总额，没赢为 0 */
  won: number;
  showdown: boolean;
}

let db: DatabaseSync | null = null;

export function openDb(file = DB_FILE): DatabaseSync {
  if (db) return db;
  mkdirSync(DATA_DIR, { recursive: true });
  const conn = new DatabaseSync(file);
  conn.exec('PRAGMA journal_mode = WAL');
  conn.exec('PRAGMA foreign_keys = ON');
  conn.exec('PRAGMA busy_timeout = 3000');
  migrate(conn);
  db = conn;
  return conn;
}

export function getDb(): DatabaseSync {
  return db ?? openDb();
}

export function closeDb(): void {
  db?.close();
  db = null;
}

function migrate(conn: DatabaseSync): void {
  const row = conn.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  if (Number(row?.user_version ?? 0) >= SCHEMA_VERSION) return;

  conn.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY,
      username      TEXT UNIQUE NOT NULL COLLATE NOCASE,
      pass_hash     TEXT NOT NULL,
      token_version INTEGER NOT NULL DEFAULT 0,
      created_at    INTEGER NOT NULL,
      last_login    INTEGER
    );

    CREATE TABLE IF NOT EXISTS user_stats (
      user_id       INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      net           INTEGER NOT NULL DEFAULT 0,
      hands         INTEGER NOT NULL DEFAULT 0,
      wins          INTEGER NOT NULL DEFAULT 0,
      showdowns     INTEGER NOT NULL DEFAULT 0,
      showdown_wins INTEGER NOT NULL DEFAULT 0,
      best_win      INTEGER NOT NULL DEFAULT 0,
      updated_at    INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS hands (
      id         INTEGER PRIMARY KEY,
      room_code  TEXT NOT NULL,
      hand_no    INTEGER NOT NULL,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      seat       INTEGER NOT NULL,
      delta      INTEGER NOT NULL,
      won        INTEGER NOT NULL DEFAULT 0,
      showdown   INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_hands_user ON hands(user_id, id DESC);
  `);
  conn.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

export const nowSec = (): number => Math.floor(Date.now() / 1000);

function tx<T>(conn: DatabaseSync, fn: () => T): T {
  conn.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    conn.exec('COMMIT');
    return out;
  } catch (e) {
    conn.exec('ROLLBACK');
    throw e;
  }
}

const num = (v: unknown): number => Number(v ?? 0);

// ── 用户 ────────────────────────────────────────────────

export function usernameTaken(username: string): boolean {
  return getDb().prepare('SELECT 1 AS hit FROM users WHERE username = ?').get(username) !== undefined;
}

/** 创建用户；用户名已被占用时返回 null（靠 UNIQUE 约束兜底并发） */
export function createUser(username: string, passHash: string): UserRow | null {
  const conn = getDb();
  const ts = nowSec();
  try {
    const info = conn
      .prepare('INSERT INTO users (username, pass_hash, created_at) VALUES (?, ?, ?)')
      .run(username, passHash, ts);
    const id = num(info.lastInsertRowid);
    conn.prepare('INSERT INTO user_stats (user_id, updated_at) VALUES (?, ?)').run(id, ts);
    return findUserById(id);
  } catch (e) {
    if (String((e as Error).message).includes('UNIQUE')) return null;
    throw e;
  }
}

export function findUserByName(username: string): UserRow | null {
  const row = getDb()
    .prepare('SELECT id, username, pass_hash, token_version, created_at, last_login FROM users WHERE username = ?')
    .get(username);
  return (row as UserRow | undefined) ?? null;
}

export function findUserById(id: number): UserRow | null {
  const row = getDb()
    .prepare('SELECT id, username, pass_hash, token_version, created_at, last_login FROM users WHERE id = ?')
    .get(id);
  return (row as UserRow | undefined) ?? null;
}

export function touchLogin(id: number): void {
  getDb().prepare('UPDATE users SET last_login = ? WHERE id = ?').run(nowSec(), id);
}

/** 改密码：同时递增 token_version，使旧 JWT 全部失效 */
export function updatePassword(id: number, passHash: string): void {
  getDb()
    .prepare('UPDATE users SET pass_hash = ?, token_version = token_version + 1 WHERE id = ?')
    .run(passHash, id);
}

// ── 统计 ────────────────────────────────────────────────

export function getStats(userId: number): StatsRow {
  const row = getDb()
    .prepare(
      'SELECT user_id, net, hands, wins, showdowns, showdown_wins, best_win, updated_at FROM user_stats WHERE user_id = ?',
    )
    .get(userId) as StatsRow | undefined;
  return (
    row ?? {
      user_id: userId,
      net: 0,
      hands: 0,
      wins: 0,
      showdowns: 0,
      showdown_wins: 0,
      best_win: 0,
      updated_at: 0,
    }
  );
}

/** 生涯净胜筹码 */
export function careerOf(userId: number): number {
  return getStats(userId).net;
}

export function leaderboard(limit = 10): { username: string; net: number; hands: number; wins: number }[] {
  return getDb()
    .prepare(
      `SELECT u.username, s.net, s.hands, s.wins
         FROM user_stats s JOIN users u ON u.id = s.user_id
        WHERE s.hands > 0
        ORDER BY s.net DESC, s.wins DESC
        LIMIT ?`,
    )
    .all(limit) as { username: string; net: number; hands: number; wins: number }[];
}

/**
 * 记录一手的战绩并累加生涯净胜（同一事务）。
 * `practice = true`（有 AI 参与的练习局）只写历史，不动 user_stats —— 否则单人模式就是刷分器。
 */
export function recordHand(results: HandResultInput[], practice = false): Map<number, number> {
  const conn = getDb();
  const ts = nowSec();
  const out = new Map<number, number>();
  if (results.length === 0) return out;

  tx(conn, () => {
    const ins = conn.prepare(
      `INSERT INTO hands (room_code, hand_no, user_id, seat, delta, won, showdown, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const upd = conn.prepare(
      `INSERT INTO user_stats (user_id, net, hands, wins, showdowns, showdown_wins, best_win, updated_at)
       VALUES (?, ?, 1, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         net           = net + excluded.net,
         hands         = hands + 1,
         wins          = wins + excluded.wins,
         showdowns     = showdowns + excluded.showdowns,
         showdown_wins = showdown_wins + excluded.showdown_wins,
         best_win      = MAX(best_win, excluded.best_win),
         updated_at    = excluded.updated_at`,
    );

    for (const r of results) {
      ins.run(r.roomCode, r.handNo, r.userId, r.seat, r.delta, r.won, r.showdown ? 1 : 0, ts);
      if (practice) continue;
      upd.run(
        r.userId,
        r.delta,
        r.won > 0 ? 1 : 0,
        r.showdown ? 1 : 0,
        r.showdown && r.won > 0 ? 1 : 0,
        Math.max(0, r.delta),
        ts,
      );
    }

    const read = conn.prepare('SELECT net FROM user_stats WHERE user_id = ?');
    for (const r of results) {
      const row = read.get(r.userId) as { net: number } | undefined;
      out.set(r.userId, num(row?.net));
    }
  });

  return out;
}

export interface HandHistoryRow {
  id: number;
  hand_no: number;
  seat: number;
  delta: number;
  won: number;
  showdown: number;
  created_at: number;
  room_code: string;
}

/**
 * 最近对局（按 hands.id 倒序）。用游标 `before` 而不是 offset：
 * 翻页时新记录会不断插到最前面，offset 会导致重复/漏条。
 */
export function recentHands(userId: number, limit = 20, before?: number): HandHistoryRow[] {
  const base = `SELECT h.id, h.hand_no, h.seat, h.delta, h.won, h.showdown, h.created_at, h.room_code
                  FROM hands h WHERE h.user_id = ?`;
  if (before !== undefined) {
    return getDb()
      .prepare(`${base} AND h.id < ? ORDER BY h.id DESC LIMIT ?`)
      .all(userId, before, limit) as unknown as HandHistoryRow[];
  }
  return getDb().prepare(`${base} ORDER BY h.id DESC LIMIT ?`).all(userId, limit) as unknown as HandHistoryRow[];
}

export interface StatsSummary {
  net: number;
  hands: number;
  wins: number;
  winRate: number;
  showdowns: number;
  showdownWins: number;
  /** 生涯单把最大赢额 */
  bestWin: number;
  /** 最近 7 天每天的净胜（没打牌的日子不补 0） */
  last7d: { date: string; delta: number }[];
}

export function summaryOf(userId: number): StatsSummary {
  const conn = getDb();
  const s = getStats(userId);
  const best = conn.prepare('SELECT MAX(delta) AS m FROM hands WHERE user_id = ?').get(userId) as
    | { m: number | null }
    | undefined;
  const since = nowSec() - 7 * 24 * 3600;
  const days = conn
    .prepare(
      `SELECT strftime('%m-%d', created_at, 'unixepoch', 'localtime') AS date, SUM(delta) AS delta
         FROM hands WHERE user_id = ? AND created_at >= ?
        GROUP BY date ORDER BY date`,
    )
    .all(userId, since) as { date: string; delta: number }[];

  return {
    net: s.net,
    hands: s.hands,
    wins: s.wins,
    winRate: s.hands > 0 ? Math.round((s.wins / s.hands) * 1000) / 10 : 0,
    showdowns: s.showdowns,
    showdownWins: s.showdown_wins,
    bestWin: Math.max(s.best_win, num(best?.m ?? 0)),
    last7d: days.map((d) => ({ date: d.date, delta: num(d.delta) })),
  };
}

/** 我的排名（1 起）。没打过牌返回 null —— "第 0 名"没有意义。 */
export function rankOf(userId: number): number | null {
  const conn = getDb();
  const me = conn.prepare('SELECT net, hands, wins FROM user_stats WHERE user_id = ?').get(userId) as
    | { net: number; hands: number; wins: number }
    | undefined;
  if (!me || me.hands === 0) return null;
  const row = conn
    .prepare(
      `SELECT COUNT(*) AS n FROM user_stats
        WHERE hands > 0 AND (net > ? OR (net = ? AND wins > ?))`,
    )
    .get(me.net, me.net, me.wins) as { n: number };
  return num(row.n) + 1;
}
