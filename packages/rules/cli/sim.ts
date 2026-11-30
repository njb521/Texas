/**
 * 规则引擎的万台模拟：让 6 个机器人自己打，检查三件事。
 *
 *  1. 不抛异常（任何一条非法路径都会在几千手里暴露）
 *  2. 筹码守恒（每手前后总量必须一致 —— 边池、零头、退还超额全在这条线上）
 *  3. 没有死局（每手都能在有限步内结束）
 *
 * 用法：node packages/rules/cli/sim.ts [手数]
 */

import type { Action, GameState } from '../src/game.ts';
import { applyAction, createHand, legalActions, potOf } from '../src/game.ts';
import { decideBot } from '../src/ai.ts';
import { mulberry32 } from '../src/cards.ts';

const HANDS = Number(process.argv[2] ?? 2000);
const SEATS = 6;
const START = 1000;
const names = ['阿良', '小陈', '老王', '阿珍', '大熊', '小满'];

const rng = mulberry32(20261130);
const stacks = new Array<number>(SEATS).fill(START);
let button = 0;
let totalPot = 0;
let showdowns = 0;
let actions = 0;
const wins = new Array<number>(SEATS).fill(0);

function step(state: GameState, seat: number): Action {
  const action = decideBot(state, seat, rng);
  if (action) return action;
  // 理论上不会走到这里；真走到了，就用最保守的动作兜底，别让模拟卡死
  const la = legalActions(state, seat);
  if (!la) throw new Error(`座位 ${seat} 无动作可做，当前轮到 ${state.currentSeat}`);
  return la.canCheck ? { type: 'check' } : { type: 'fold' };
}

for (let h = 0; h < HANDS; h++) {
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
    if (++guard > 400) throw new Error(`第 ${h + 1} 手打了 400 步还没结束`);
    const seat = state.currentSeat;
    if (seat < 0) throw new Error(`第 ${h + 1} 手没有当前玩家但也没结束`);
    applyAction(state, seat, step(state, seat));
    actions++;
  }

  totalPot += potOf(state);
  if (state.result?.showdown) showdowns++;
  for (const s of state.seats) {
    stacks[s.id] = s.stack;
    if (s.won > 0) wins[s.id]++;
  }

  const after = stacks.reduce((a, b) => a + b, 0);
  if (after !== before) {
    throw new Error(`第 ${h + 1} 手筹码不守恒：${before} → ${after}`);
  }
  // 破产自动补码，让模拟一直跑下去
  for (let i = 0; i < SEATS; i++) if (stacks[i] <= 0) stacks[i] = START;

  const alive = stacks.filter((s) => s > 0).length;
  button = (button + 1) % SEATS;
  if (alive < 2) break;
}

console.log(`打完 ${HANDS} 手，${actions} 次行动，${showdowns} 次摊牌（${((showdowns / HANDS) * 100).toFixed(1)}%）`);
console.log(`平均底池 ${(totalPot / HANDS).toFixed(1)}，平均每手 ${(actions / HANDS).toFixed(1)} 次行动`);
console.log(`各座位赢下底池次数：${wins.map((w, i) => `${names[i]} ${w}`).join(' · ')}`);
console.log('✓ 筹码守恒、无死局');
