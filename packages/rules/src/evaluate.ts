/**
 * 牌型判定：5 张定牌型，7 张选最优 5 张。
 *
 * 比较不用对象数组，压缩成一个整数 score：
 *
 *   score = 牌型等级 * 15^5 + 主牌 * 15^4 + 次牌 * 15^3 + ...
 *
 * 这样比大小就是一次整数比较，摊牌时对 5 家、每手 21 种组合排序都很快。
 * 15 进制是刻意的：点数最大 14，留一位给 0 做占位，不会进位串位。
 */

import type { Card, Rank } from './cards.ts';
import { rankText, sortCards } from './cards.ts';

/** 0 高牌 … 8 同花顺（越大越强） */
export type Category = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export const CATEGORY_NAMES: readonly string[] = [
  '高牌',
  '一对',
  '两对',
  '三条',
  '顺子',
  '同花',
  '葫芦',
  '四条',
  '同花顺',
];

export interface HandValue {
  /** 可比较的整数，越大越强；相等即平手 */
  readonly score: number;
  readonly cat: Category;
  /** 中文牌型名，带主牌点数，用于摊牌展示 */
  readonly name: string;
  /** 构成这手牌的 5 张（7 选 5 时是最优那 5 张） */
  readonly best: readonly Card[];
}

interface Breakdown {
  cat: Category;
  /** 依次为：主牌、次牌…；长度随牌型而定 */
  kickers: number[];
}

/**
 * 顺子判定：返回顺子的最大牌点（A2345 的轮子返回 5），不是顺子返回 0。
 * `uniq` 必须是去重且降序的点数数组。
 */
function straightHigh(uniq: readonly number[]): number {
  if (uniq.length !== 5) return 0;
  if (uniq[0] - uniq[4] === 4) return uniq[0];
  // A 只能当大牌连 KQJT，或者当 1 连 5432 —— 后者最大牌算 5，比任何正常顺子都小
  if (uniq[0] === 14 && uniq[1] === 5 && uniq[4] === 2) return 5;
  return 0;
}

function breakdown5(cards: readonly Card[]): Breakdown {
  const cnt = new Array<number>(15).fill(0);
  let flush = true;
  const firstSuit = cards[0].s;
  for (const c of cards) {
    cnt[c.r]++;
    if (c.s !== firstSuit) flush = false;
  }

  const ranks: number[] = [];
  for (let r = 14; r >= 2; r--) if (cnt[r] > 0) ranks.push(r);
  const sHigh = straightHigh(ranks);
  if (flush && sHigh) return { cat: 8, kickers: [sHigh] };

  // 按"张数降序、点数降序"排好的分组，四条/葫芦/三条都从这里读
  const groups: { r: number; n: number }[] = [];
  for (const r of ranks) groups.push({ r, n: cnt[r] });
  groups.sort((a, b) => b.n - a.n || b.r - a.r);

  if (groups[0].n === 4) {
    return { cat: 7, kickers: [groups[0].r, groups[1].r] };
  }
  if (groups[0].n === 3 && groups[1]?.n >= 2) {
    return { cat: 6, kickers: [groups[0].r, groups[1].r] };
  }
  if (flush) {
    return { cat: 5, kickers: ranks.slice(0, 5) };
  }
  if (sHigh) {
    return { cat: 4, kickers: [sHigh] };
  }
  if (groups[0].n === 3) {
    const kickers = [groups[0].r, ...groups.slice(1).map((g) => g.r)];
    return { cat: 3, kickers: kickers.slice(0, 3) };
  }
  if (groups[0].n === 2 && groups[1]?.n === 2) {
    const hi = Math.max(groups[0].r, groups[1].r);
    const lo = Math.min(groups[0].r, groups[1].r);
    return { cat: 2, kickers: [hi, lo, groups[2].r] };
  }
  if (groups[0].n === 2) {
    const kickers = [groups[0].r, ...groups.slice(1).map((g) => g.r)];
    return { cat: 1, kickers: kickers.slice(0, 4) };
  }
  return { cat: 0, kickers: ranks.slice(0, 5) };
}

/**
 * 压缩成整数。**必须补满 5 位**：不同牌型的次牌数量不同（一对有 3 个次牌、
 * 两对只有 2 个），不补齐就会出现"一对的分数比两对还大"—— 位数不同，量级就串了。
 */
function scoreOf(b: Breakdown): number {
  let score = b.cat;
  for (let i = 0; i < 5; i++) score = score * 15 + (b.kickers[i] ?? 0);
  return score;
}

function nameOf(b: Breakdown, cat: Category): string {
  const k = b.kickers;
  const t = (r: number): string => rankText(r as Rank);
  switch (cat) {
    case 8:
      return k[0] === 14 ? '皇家同花顺' : `同花顺 ${t(k[0])} 高`;
    case 7:
      return `四条 ${t(k[0])}`;
    case 6:
      return `葫芦 ${t(k[0])} 带 ${t(k[1])}`;
    case 5:
      return `同花 ${t(k[0])} 高`;
    case 4:
      return `顺子 ${t(k[0])} 高`;
    case 3:
      return `三条 ${t(k[0])}`;
    case 2:
      return `两对 ${t(k[0])} / ${t(k[1])}`;
    case 1:
      return `一对 ${t(k[0])}`;
    default:
      return `高牌 ${t(k[0])}`;
  }
}

/** 刚好 5 张 */
export function evaluate5(cards: readonly Card[]): HandValue {
  if (cards.length !== 5) throw new Error(`evaluate5 需要 5 张牌，收到 ${cards.length}`);
  const b = breakdown5(cards);
  return { score: scoreOf(b), cat: b.cat, name: nameOf(b, b.cat), best: sortCards(cards) };
}

const COMBOS_7_5: readonly number[][] = (() => {
  const out: number[][] = [];
  for (let a = 0; a < 7; a++)
    for (let b = a + 1; b < 7; b++)
      for (let c = b + 1; c < 7; c++)
        for (let d = c + 1; d < 7; d++)
          for (let e = d + 1; e < 7; e++) out.push([a, b, c, d, e]);
  return out;
})();

/** 5~7 张里挑最强的一手 */
export function evaluate(cards: readonly Card[]): HandValue {
  if (cards.length === 5) return evaluate5(cards);
  if (cards.length < 5 || cards.length > 7) {
    throw new Error(`evaluate 需要 5~7 张牌，收到 ${cards.length}`);
  }
  let bestScore = -1;
  let best: HandValue | null = null;
  for (const idx of COMBOS_7_5) {
    const pick = [cards[idx[0]], cards[idx[1]], cards[idx[2]], cards[idx[3]], cards[idx[4]]];
    const v = evaluate5(pick);
    if (v.score > bestScore) {
      bestScore = v.score;
      best = v;
    }
  }
  return best!;
}

/** 7 张（2 手牌 + 5 公共牌）的便捷入口 */
export function evaluate7(cards: readonly Card[]): HandValue {
  if (cards.length !== 7) throw new Error(`evaluate7 需要 7 张牌，收到 ${cards.length}`);
  return evaluate(cards);
}

/** 起手牌标签（如 AKs / QQ / T9o），只用于展示与 AI 的翻前倾向 */
export function holeLabel(hole: readonly Card[]): string {
  if (hole.length !== 2) return '';
  const [a, b] = sortCards(hole);
  const same = a.s === b.s;
  if (a.r === b.r) return `${rankText(a.r)}${rankText(b.r)}`;
  return `${rankText(a.r)}${rankText(b.r)}${same ? 's' : 'o'}`;
}
