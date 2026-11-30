/**
 * 底池切分（边池）与派彩。
 *
 * 全下一旦出现，每个人能赢的钱只到"自己投进去的那一档"为止：
 *
 *   A 投 100（全下）  B 投 300  C 投 300
 *   → 主池 300（100×3，A/B/C 都能赢）
 *   → 边池 400（200×2，只有 B/C 能赢）
 *
 * 做法不是"逐个全下者递归"，而是按投入额分层：把所有出现过的投入额排序，
 * 每一层累计"所有人这一层里的钱"作为该池金额，能分这个池的人是
 * "没弃牌且投入到这一层"的那些。层数最多等于人数，不会爆。
 *
 * 弃牌者的钱留在池里但不参与分配 —— 这正是德州"死钱"的来源。
 */

export interface Contribution {
  readonly seat: number;
  /** 本手总投入（含盲注） */
  readonly committed: number;
  readonly folded: boolean;
}

export interface SidePot {
  readonly amount: number;
  /** 有资格分这个池的座位（未弃牌且投入到这一层） */
  readonly eligible: number[];
}

export function buildPots(contribs: readonly Contribution[]): SidePot[] {
  const levels = [...new Set(contribs.map((c) => c.committed).filter((v) => v > 0))].sort((a, b) => a - b);
  const pots: SidePot[] = [];
  let prev = 0;

  for (const level of levels) {
    let amount = 0;
    for (const c of contribs) {
      // 这一层里这个人贡献了多少：min(投入, 层高) - 上一层已计入的部分
      amount += Math.min(c.committed, level) - Math.min(c.committed, prev);
    }
    const eligible = contribs.filter((c) => !c.folded && c.committed >= level).map((c) => c.seat);
    // prev 必须在每个分支都前进，否则下一层会把这一层的钱再算一遍（派彩翻倍）
    prev = level;
    if (amount <= 0) continue;

    if (eligible.length === 0) {
      // 这一层只有弃牌者的钱（罕见：全下者都弃了？）→ 并进上一个池，别让筹码消失
      const last = pots[pots.length - 1];
      if (last) pots[pots.length - 1] = { amount: last.amount + amount, eligible: last.eligible };
      continue;
    }
    // 相邻两层如果可分配人群相同，可以合并，但分开也正确 —— 这里保持分层，方便日志展示
    pots.push({ amount, eligible });
  }
  return pots;
}

export function potTotal(pots: readonly SidePot[]): number {
  return pots.reduce((n, p) => n + p.amount, 0);
}

/**
 * 派彩。`scores` 是"座位 → 牌力分"（只有参与摊牌的人有）。
 *
 * 平分时的零头（比如 3 人分 100，每人 33 剩 1）按线下规矩给
 * **从按钮左手边开始数第一个赢家** —— `order` 必须是按这个顺序排好的座位数组。
 * 不这么定，线上会因为"零头归谁"吵起来，而且不同实现算出的结果对不上。
 */
export function awardPots(
  pots: readonly SidePot[],
  scores: ReadonlyMap<number, number>,
  order: readonly number[],
): Map<number, number> {
  const out = new Map<number, number>();
  const add = (seat: number, n: number): void => {
    out.set(seat, (out.get(seat) ?? 0) + n);
  };

  for (const pot of pots) {
    let best = -1;
    for (const seat of pot.eligible) {
      const sc = scores.get(seat);
      if (sc !== undefined && sc > best) best = sc;
    }
    if (best < 0) continue;

    const winners = pot.eligible.filter((s) => scores.get(s) === best);
    const share = Math.floor(pot.amount / winners.length);
    let rest = pot.amount - share * winners.length;

    for (const w of winners) add(w, share);
    // 零头从按钮左手边顺序发，一人一个，发完为止
    for (const seat of order) {
      if (rest <= 0) break;
      if (!winners.includes(seat)) continue;
      add(seat, 1);
      rest--;
    }
  }
  return out;
}
