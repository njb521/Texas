/**
 * 规则引擎的万台模拟：让机器人自己打，检查三件事。
 *
 *  1. 不抛异常（任何一条非法路径都会在几千手里暴露）
 *  2. 筹码守恒（每手前后总量必须一致 —— 边池、零头、退还超额全在这条线上）
 *  3. 没有死局（每手都能在有限步内结束）
 *
 * 座位数是可配的（2~6），所以这里对每一档人数都跑一遍：
 * 单挑的按钮位就是小盲、三人桌的小盲是大盲的左手，这些分支只有真打才会暴露。
 *
 * 用法：node packages/rules/cli/sim.ts [手数]   # 手数按人数均分
 */

import type { Action, GameState } from '../src/game.ts';
import { applyAction, createHand, legalActions, potOf } from '../src/game.ts';
import { decideBot } from '../src/ai.ts';
import { mulberry32 } from '../src/cards.ts';

const HANDS = Number(process.argv[2] ?? 2000);
/** 要覆盖的座位数：单挑、三人、……、满桌 */
const SEAT_COUNTS = [2, 3, 4, 5, 6];
const START = 1000;
const NAME_POOL = ['阿良', '小陈', '老王', '阿珍', '大熊', '小满'];

function step(state: GameState, seat: number, rng: () => number): Action {
  const action = decideBot(state, seat, rng);
  if (action) return action;
  // 理论上不会走到这里；真走到了，就用最保守的动作兜底，别让模拟卡死
  const la = legalActions(state, seat);
  if (!la) throw new Error(`座位 ${seat} 无动作可做，当前轮到 ${state.currentSeat}`);
  return la.canCheck ? { type: 'check' } : { type: 'fold' };
}

interface Tally {
  hands: number;
  actions: number;
  showdowns: number;
  pot: number;
  wins: number[];
}

function runTable(seats: number, hands: number, seed: number): Tally {
  const names = NAME_POOL.slice(0, seats);
  const rng = mulberry32(seed);
  const stacks = new Array<number>(seats).fill(START);
  const wins = new Array<number>(seats).fill(0);
  let button = 0;
  let totalPot = 0;
  let showdowns = 0;
  let actions = 0;
  let played = 0;

  for (let h = 0; h < hands; h++) {
    const before = stacks.reduce((a, b) => a + b, 0);
    const state = createHand({
      names,
      stacks,
      button,
      seed: Math.floor(rng() * 2 ** 31),
      handNo: h + 1,
    });

    let guard = 0;
    while (state.phase !== 'handover') {
      if (++guard > 400) throw new Error(`${seats} 人桌第 ${h + 1} 手打了 400 步还没结束`);
      const seat = state.currentSeat;
      if (seat < 0) throw new Error(`${seats} 人桌第 ${h + 1} 手没有当前玩家但也没结束`);
      applyAction(state, seat, step(state, seat, rng));
      actions++;
    }
    played++;

    totalPot += potOf(state);
    if (state.result?.showdown) showdowns++;
    for (const s of state.seats) {
      stacks[s.id] = s.stack;
      if (s.won > 0) wins[s.id]++;
    }

    const after = stacks.reduce((a, b) => a + b, 0);
    if (after !== before) {
      throw new Error(`${seats} 人桌第 ${h + 1} 手筹码不守恒：${before} → ${after}`);
    }
    // 破产自动补码，让模拟一直跑下去
    for (let i = 0; i < seats; i++) if (stacks[i] <= 0) stacks[i] = START;

    const alive = stacks.filter((s) => s > 0).length;
    button = (button + 1) % seats;
    if (alive < 2) break;
  }

  return { hands: played, actions, showdowns, pot: totalPot, wins };
}

const per = Math.max(1, Math.floor(HANDS / SEAT_COUNTS.length));
let allHands = 0;
let allActions = 0;
let allShowdowns = 0;
let allPot = 0;

for (let i = 0; i < SEAT_COUNTS.length; i++) {
  const seats = SEAT_COUNTS[i];
  const t = runTable(seats, per, 20261130 + seats * 7919);
  allHands += t.hands;
  allActions += t.actions;
  allShowdowns += t.showdowns;
  allPot += t.pot;
  const rate = ((t.showdowns / t.hands) * 100).toFixed(1);
  const wins = t.wins.map((w, k) => `${NAME_POOL[k]} ${w}`).join(' · ');
  console.log(
    `${seats} 人桌：${t.hands} 手 · ${t.actions} 次行动 · 摊牌 ${t.showdowns}（${rate}%）· ` +
      `平均底池 ${(t.pot / t.hands).toFixed(1)} · ${wins}`,
  );
}

console.log(
  `合计 ${allHands} 手，${allActions} 次行动，${allShowdowns} 次摊牌（${((allShowdowns / allHands) * 100).toFixed(1)}%）`,
);
console.log(`平均底池 ${(allPot / allHands).toFixed(1)}，平均每手 ${(allActions / allHands).toFixed(1)} 次行动`);
console.log(`✓ ${SEAT_COUNTS.join('/')} 人桌筹码守恒、无死局`);
