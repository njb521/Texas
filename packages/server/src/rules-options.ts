/**
 * 房规：只有盲注级别可配，其余固定。
 *
 * 为什么不给一堆开关：德州的核心规则（最小加注、边池、摊牌顺序）不是"选项"，
 * 改一条就不是德州了；而盲注级别是唯一影响牌桌节奏、且人人有共识的东西。
 * 带入固定为 100 个大盲 —— 这是线下最常见的买入深度，也让"多少 BB"这种
 * 讨论在每一桌都成立。
 */

import type { RuleSet } from '@texas/rules';
import type { PublicRules } from '@texas/shared';

// PublicRules 是下发契约的一部分，定义在 @texas/shared（与前端同一份），这里只再导出。
export type { PublicRules } from '@texas/shared';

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

export function levelOf(id: unknown): BlindLevel {
  return BLIND_LEVELS.find((l) => l.id === id) ?? BLIND_LEVELS[0];
}

/** 房规只认白名单收敛后的结果：客户端传什么都不信 */
export function sanitizeRules(input: unknown): PublicRules {
  const raw = (input ?? {}) as { blindLevel?: unknown };
  const level = levelOf(raw.blindLevel);
  return { blindLevel: level.id, sb: level.sb, bb: level.bb, startingStack: level.bb * 100 };
}

export function toRuleSet(r: PublicRules): RuleSet {
  return { sb: r.sb, bb: r.bb, startingStack: r.startingStack };
}

export function rulesSummary(r: PublicRules): string {
  return `无限注 · ${r.sb}/${r.bb} · 带入 ${r.startingStack}（${100} BB）· 6 人桌`;
}
