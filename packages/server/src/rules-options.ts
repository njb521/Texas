/**
 * 房规：盲注级别 + 座位数（2~6）可配，其余固定。
 *
 * 为什么不给一堆开关：德州的核心规则（最小加注、边池、摊牌顺序）不是"选项"，
 * 改一条就不是德州了；而盲注级别与座位数是唯一影响牌桌节奏、且人人有共识的东西。
 * 带入固定为 100 个大盲 —— 这是线下最常见的买入深度，也让"多少 BB"这种
 * 讨论在每一桌都成立。
 *
 * 座位数只影响"这桌坐几个人"，不影响筹码数组的长度：
 * 运行时数组一律按 MAX_SEATS 分配，`seatCount` 只当逻辑上限用，
 * 所以改人数不需要重新分配任何数组，也不会丢筹码。
 */

import type { RuleSet } from '@texas/rules';
import type { PublicRules } from '@texas/shared';

// PublicRules 是下发契约的一部分，定义在 @texas/shared（与前端同一份），这里只再导出。
export type { PublicRules } from '@texas/shared';

/** 牌桌硬上限：运行时数组按这个长度分配，Colyseus 的 maxClients 也用它 */
export const MAX_SEATS = 6;
/** 能开局的最少人数（单挑） */
export const MIN_SEATS = 2;
export const SEAT_CHOICES: readonly number[] = [2, 3, 4, 5, 6];

export interface BlindLevel {
  readonly id: string;
  readonly sb: number;
  readonly bb: number;
  readonly label: string;
}

export const BLIND_LEVELS: readonly BlindLevel[] = [
  { id: '10/20', sb: 10, bb: 20, label: '10 / 20（休闲）' },
  { id: '25/50', sb: 25, bb: 50, label: '25 / 50（常规）' },
  { id: '50/100', sb: 50, bb: 100, label: '50 / 100（刺激）' },
  { id: '100/200', sb: 100, bb: 200, label: '100 / 200（深水）' },
];

export const DEFAULT_LEVEL = '10/20';
export const DEFAULT_SEATS = MAX_SEATS;

export function levelOf(id: unknown): BlindLevel {
  return BLIND_LEVELS.find((l) => l.id === id) ?? BLIND_LEVELS[0];
}

/** 座位数收敛：只认 2~6 的整数，别的值一律回落到 6 人桌 */
export function seatCountOf(id: unknown): number {
  const n = Number(id);
  if (!Number.isInteger(n) || n < MIN_SEATS || n > MAX_SEATS) return DEFAULT_SEATS;
  return n;
}

/** 房规只认白名单收敛后的结果：客户端传什么都不信 */
export function sanitizeRules(input: unknown): PublicRules {
  const raw = (input ?? {}) as { blindLevel?: unknown; seatCount?: unknown };
  const level = levelOf(raw.blindLevel);
  return {
    blindLevel: level.id,
    sb: level.sb,
    bb: level.bb,
    startingStack: level.bb * 100,
    seatCount: seatCountOf(raw.seatCount),
  };
}

export function toRuleSet(r: PublicRules): RuleSet {
  return { sb: r.sb, bb: r.bb, startingStack: r.startingStack };
}

export function rulesSummary(r: PublicRules): string {
  return `无限注 · ${r.sb}/${r.bb} · 带入 ${r.startingStack}（${100} BB）· ${r.seatCount} 人桌`;
}
