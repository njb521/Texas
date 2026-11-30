/**
 * 机器人：蒙特卡洛算胜率 + 一点性格。
 *
 * 不用"起手牌表 + 固定套路"，因为那套在翻牌后就废了；也不用神经网络，因为要训练。
 * 这里就做最朴素但有效的事：**数一数自己能赢多少**。
 *
 *   随机补齐对手的手牌和剩下的公共牌 → 比较牌力 → 重复 120 次 → 得到胜率。
 *
 * 120 次的误差约 ±4%，对"跟不跟"这种决策足够了；一手牌最多几个机器人各算一次，
 * 算力开销可以忽略。剩下的是性格参数：紧一点的少跟，凶一点的多加。
 */

import type { Card } from './cards.ts';
import { deck } from './cards.ts';
import { evaluate } from './evaluate.ts';
import type { Action } from './game.ts';
import { contenders, legalActions, potOf } from './game.ts';
import type { GameState, SeatState } from './game.ts';

export interface BotStyle {
  /** 0.6 保守 … 1.4 凶狠 */
  aggression: number;
  /** 0.6 松 … 1.4 紧（越大越容易弃牌） */
  tightness: number;
  /** 诈唬概率系数 */
  bluff: number;
}

/** 同一个座位在整场里性格稳定（换手不变），但不同座位不同 —— 桌上才有"人味" */
export function styleOf(seat: number, handNo = 1): BotStyle {
  const seed = (seat * 7 + 13) % 9;
  return {
    aggression: 0.6 + (seed % 5) * 0.18,
    tightness: 0.6 + (((seat * 3 + handNo) % 5) * 0.16),
    bluff: 0.5 + (seed % 3) * 0.25,
  };
}

/**
 * 胜率估计。返回 0~1，平手按"平分"计入（两家平分就是 0.5 胜场）。
 * `rng` 可注入，测试里用固定种子就能得到可复现的决策。
 */
export function estimateEquity(
  hole: readonly Card[],
  board: readonly Card[],
  opponents: number,
  iters = 120,
  rng: () => number = Math.random,
): number {
  if (opponents <= 0) return 1;
  const dead = new Set([...hole, ...board].map((c) => `${c.s}${c.r}`));
  const rest = deck().filter((c) => !dead.has(`${c.s}${c.r}`));
  const needBoard = 5 - board.length;
  const need = opponents * 2 + needBoard;
  if (need > rest.length) return 0.5;

  let win = 0;
  const picks: Card[] = new Array(need);

  for (let it = 0; it < iters; it++) {
    // 只洗前 need 张：部分 Fisher-Yates，比整副洗快一个量级
    for (let i = 0; i < need; i++) {
      const j = i + Math.floor(rng() * (rest.length - i));
      const tmp = rest[i];
      rest[i] = rest[j];
      rest[j] = tmp;
      picks[i] = rest[i];
    }

    const fullBoard = [...board, ...picks.slice(opponents * 2)];
    const mine = evaluate([...hole, ...fullBoard]).score;

    let beaten = false;
    let ties = 0;
    for (let o = 0; o < opponents; o++) {
      const oppHole = picks.slice(o * 2, o * 2 + 2);
      const score = evaluate([...oppHole, ...fullBoard]).score;
      if (score > mine) {
        beaten = true;
        break;
      }
      if (score === mine) ties++;
    }
    if (!beaten) win += 1 / (1 + ties);
  }
  return win / iters;
}

function raiseTo(state: GameState, seat: number, target: number): Action {
  const la = legalActions(state, seat)!;
  const bb = state.rules.bb;
  // 取整到大盲的整数倍，看起来更像人下的注
  let amount = Math.round(target / bb) * bb;
  if (amount < la.minRaiseTo) amount = la.minRaiseTo;
  if (amount >= la.maxRaiseTo) return { type: 'allin' };
  return { type: 'raise', amount };
}

/**
 * 机器人的一手决策。返回 null 表示"现在不归它"。
 */
export function decideBot(state: GameState, seat: number, rng: () => number = Math.random): Action | null {
  const la = legalActions(state, seat);
  if (!la) return null;

  const me: SeatState = state.seats[seat];
  const opps = contenders(state).length - 1;
  if (opps < 1) return { type: la.canCheck ? 'check' : 'call' };

  const equity = estimateEquity(me.hole, state.board, opps, 90, rng);
  const pot = potOf(state);
  const toCall = la.toCall;
  const bb = state.rules.bb;
  const style = styleOf(seat, state.handNo);

  // 没人下注：要么主动打，要么过牌
  if (toCall === 0) {
    if (la.canRaise && equity > 0.74) {
      return raiseTo(state, seat, Math.max(pot * 0.7, bb * 2));
    }
    if (la.canRaise && equity > 0.56 && rng() < 0.5 * style.aggression) {
      return raiseTo(state, seat, Math.max(pot * 0.5, bb));
    }
    // 牌很差但位置好，偶尔偷一手
    if (la.canRaise && equity < 0.34 && rng() < 0.1 * style.bluff) {
      return raiseTo(state, seat, Math.max(pot * 0.6, bb * 2));
    }
    return { type: 'check' };
  }

  // 面对下注：先算"这个跟注值不值"
  const potOdds = toCall / (pot + toCall);
  // 紧的人要求更高的胜率才跟：光看赔率会打成"跟注站"，必须加一层溢价
  const threshold = potOdds * (1.05 + 0.55 * style.tightness);

  if (equity < threshold) {
    // 便宜的位置可以宽一点：一个大盲以内、还有点胜率就跟
    if (toCall <= bb && equity > 0.34) return { type: 'call' };
    // 小注抓诈唬
    if (toCall <= pot * 0.2 && rng() < 0.08 * style.bluff) return { type: 'call' };
    return { type: 'fold' };
  }

  if (la.canRaise && equity > 0.86 && rng() < 0.75) {
    return raiseTo(state, seat, Math.max(pot * 0.9, la.minRaiseTo));
  }
  if (la.canRaise && equity > 0.68 && rng() < 0.3 * style.aggression) {
    return raiseTo(state, seat, Math.max(pot * 0.6, la.minRaiseTo));
  }
  return { type: 'call' };
}
