/**
 * 一手牌的状态机：盲注 → 翻前 → 翻牌 → 转牌 → 河牌 → 摊牌。
 *
 * 设计约定（和独食那套保持一致的风格）：
 *  - 状态是可变对象，服务端持有唯一真值；需要快照时 structuredClone。
 *  - 所有非法操作在这里抛错（中文），房间层只负责把它转成一句提示。
 *  - 纯函数、零 IO、零框架依赖 —— 所以能被 CLI 万台模拟直接跑。
 *
 * 一次"跟注"和一次"加注"的区别不只在钱上：加注会重置**其他人**的 `acted`，
 * 让他们必须再表一次态。这是下注轮结束判定的全部奥秘 —— 判据是
 * "所有还能行动的人都已经表过态，并且下注额追平了当前最高注"。
 */

import type { Card } from './cards.ts';
import { deck, mulberry32, shuffle, sortCards } from './cards.ts';
import type { HandValue } from './evaluate.ts';
import { evaluate } from './evaluate.ts';
import type { SidePot } from './pot.ts';
import { awardPots, buildPots } from './pot.ts';

export type Phase = 'preflop' | 'flop' | 'turn' | 'river' | 'handover';
export type ActionType = 'fold' | 'check' | 'call' | 'raise' | 'allin';

export interface Action {
  readonly type: ActionType;
  /** raise/allin 时是"加注到"的本轮累计额（不是增量）；省略的 allin 表示推到最大 */
  readonly amount?: number;
}

export interface RuleSet {
  /** 带入筹码 */
  readonly startingStack: number;
  readonly sb: number;
  readonly bb: number;
}

export const DEFAULT_RULES: RuleSet = { startingStack: 1000, sb: 10, bb: 20 };

export interface SeatState {
  readonly id: number;
  name: string;
  stack: number;
  hole: Card[];
  /** 本轮已下注 */
  bet: number;
  /** 本手总投入（含盲注、含已收进底池的部分） */
  committed: number;
  folded: boolean;
  allIn: boolean;
  /** 本轮是否已表过态 */
  acted: boolean;
  /** 本手是否参与（筹码为 0 的人不参与） */
  inHand: boolean;
  lastAction: string | null;
  /** 本手赢到的筹码 */
  won: number;
}

export interface ShowdownEntry {
  readonly seat: number;
  readonly hole: Card[];
  readonly best: readonly Card[];
  readonly label: string;
  readonly score: number;
  won: number;
}

export interface HandResult {
  readonly awards: { seat: number; amount: number; label: string }[];
  /** 没到摊牌就是 null（其他人都弃牌） */
  readonly showdown: ShowdownEntry[] | null;
  readonly reason: string;
  readonly pots: SidePot[];
}

export interface GameState {
  handNo: number;
  phase: Phase;
  button: number;
  sbSeat: number;
  bbSeat: number;
  board: Card[];
  /** 牌堆，从末尾摸 */
  deck: Card[];
  seats: SeatState[];
  /** -1 表示本手已结束 */
  currentSeat: number;
  /** 本轮最高注 */
  currentBet: number;
  /** 最小加注增量（一次完整加注的幅度） */
  minRaise: number;
  log: string[];
  result: HandResult | null;
  /** 摊牌后为 true：视图可以公开所有手牌 */
  revealAll: boolean;
  rules: RuleSet;
  seed: number;
}

export interface LegalActions {
  /** 需要跟注的数量（已按剩余筹码封顶） */
  readonly toCall: number;
  /** 跟注就会全下 */
  readonly allInCall: boolean;
  readonly canCheck: boolean;
  readonly canCall: boolean;
  readonly canRaise: boolean;
  /** 最小加注到（本轮累计额） */
  readonly minRaiseTo: number;
  /** 最大加注到 = 手里全部筹码推出去 */
  readonly maxRaiseTo: number;
  /** 筹码不够最小加注幅度，只能全下 */
  readonly allInOnly: boolean;
}

const LOG_LIMIT = 240;

function pushLog(state: GameState, line: string): void {
  state.log.push(line);
  if (state.log.length > LOG_LIMIT) state.log.splice(0, state.log.length - LOG_LIMIT);
}

/** 从 from 的下一位开始顺时针找第一个满足条件的座位 */
function nextSeat(state: GameState, from: number, pred: (s: SeatState) => boolean): number {
  const n = state.seats.length;
  for (let i = 1; i <= n; i++) {
    const s = state.seats[(from + i) % n];
    if (pred(s)) return s.id;
  }
  return -1;
}

/** 交筹码：返回实际交出多少（筹码不够就全下） */
function pay(s: SeatState, amount: number): number {
  const n = Math.max(0, Math.min(amount, s.stack));
  s.stack -= n;
  s.bet += n;
  s.committed += n;
  if (s.stack === 0) s.allIn = true;
  return n;
}

export function potOf(state: GameState): number {
  return state.seats.reduce((n, s) => n + s.committed, 0);
}

/** 还能争这个池的人 */
export function contenders(state: GameState): SeatState[] {
  return state.seats.filter((s) => s.inHand && !s.folded);
}

/** 按"按钮左手边开始"的顺时针顺序，用于零头分配与翻后先手 */
export function orderFromButton(state: GameState): number[] {
  const n = state.seats.length;
  const out: number[] = [];
  for (let i = 1; i <= n; i++) out.push((state.button + i) % n);
  return out;
}

/** 还坐着（筹码 > 0）的座位，房主换手、AI 补位都用它 */
export function seatedPlayers(state: GameState): SeatState[] {
  return state.seats.filter((s) => s.stack > 0);
}

// ── 发牌 ────────────────────────────────────────────────

export interface CreateHandOptions {
  readonly names: readonly string[];
  /** 每人带入（<=0 表示这手不参与） */
  readonly stacks: readonly number[];
  /** 上一手的按钮位，函数会顺延到下一个能参与的座位 */
  readonly button: number;
  readonly seed: number;
  readonly rules?: RuleSet;
  readonly handNo?: number;
}

export function createHand(opts: CreateHandOptions): GameState {
  const rules = opts.rules ?? DEFAULT_RULES;
  const n = opts.names.length;
  if (n < 2 || n > 9) throw new Error(`人数必须在 2~9 之间，收到 ${n}`);

  const seats: SeatState[] = opts.names.map((name, id) => {
    const stack = opts.stacks[id] ?? 0;
    return {
      id,
      name,
      stack,
      hole: [],
      bet: 0,
      committed: 0,
      folded: false,
      allIn: false,
      acted: false,
      inHand: stack > 0,
      lastAction: null,
      won: 0,
    };
  });

  const state: GameState = {
    handNo: opts.handNo ?? 1,
    phase: 'preflop',
    button: 0,
    sbSeat: -1,
    bbSeat: -1,
    board: [],
    deck: [],
    seats,
    currentSeat: -1,
    currentBet: 0,
    minRaise: rules.bb,
    log: [],
    result: null,
    revealAll: false,
    rules,
    seed: opts.seed,
  };

  const button = nextSeat(state, (opts.button - 1 + n) % n, (s) => s.inHand);
  if (button < 0) throw new Error('没有可参与的玩家');
  state.button = button;

  const players = seats.filter((s) => s.inHand);
  if (players.length < 2) throw new Error('至少需要 2 个有筹码的玩家');

  // 单挑：按钮就是小盲，且翻前先行动；三人以上：小盲在按钮左手
  const headsUp = players.length === 2;
  state.sbSeat = headsUp ? button : nextSeat(state, button, (s) => s.inHand);
  state.bbSeat = nextSeat(state, state.sbSeat, (s) => s.inHand);

  const cards = shuffle(deck(), mulberry32(opts.seed));
  state.deck = cards;

  // 从按钮左手边开始一人一张发两轮
  const order: number[] = [];
  for (let i = 1; i <= n; i++) {
    const s = seats[(button + i) % n];
    if (s.inHand) order.push(s.id);
  }
  for (let round = 0; round < 2; round++) {
    for (const id of order) seats[id].hole.push(state.deck.pop()!);
  }
  for (const s of seats) if (s.inHand) s.hole = sortCards(s.hole);

  // 盲注
  const sb = seats[state.sbSeat];
  const bb = seats[state.bbSeat];
  const sbPaid = pay(sb, rules.sb);
  const bbPaid = pay(bb, rules.bb);
  sb.lastAction = `小盲 ${sbPaid}`;
  bb.lastAction = `大盲 ${bbPaid}`;
  // 大盲筹码不够时只推出这么多，但"当前注"仍按完整大盲算 —— 别人要跟的是 20，不是 15。
  // 多出来的那部分会在摊牌时按边池层次自动退回去。
  state.currentBet = Math.max(rules.bb, sb.bet, bb.bet);
  state.minRaise = rules.bb;

  pushLog(state, `—— 第 ${state.handNo} 手 · 按钮 ${seats[button].name} ——`);
  pushLog(state, `${sb.name} 小盲 ${sbPaid}，${bb.name} 大盲 ${bbPaid}`);

  // 翻前从大盲左手边开始
  state.currentSeat = nextSeat(state, state.bbSeat, (s) => s.inHand && !s.allIn);
  if (state.currentSeat === -1) {
    // 盲注就把人全推光了（极端情况）：直接发完摊牌
    runOut(state);
    showdown(state);
  }
  return state;
}

// ── 可行动作 ────────────────────────────────────────────

export function legalActions(state: GameState, seat: number): LegalActions | null {
  if (state.phase === 'handover') return null;
  if (state.currentSeat !== seat) return null;
  const s = state.seats[seat];
  if (!s || !s.inHand || s.folded || s.allIn) return null;

  const rawToCall = Math.max(0, state.currentBet - s.bet);
  const toCall = Math.min(rawToCall, s.stack);
  const maxRaiseTo = s.bet + s.stack;
  const minRaiseTo = Math.min(maxRaiseTo, Math.max(state.currentBet + state.minRaise, state.rules.bb));
  const canRaise = s.stack > 0 && maxRaiseTo > state.currentBet;

  return {
    toCall,
    allInCall: rawToCall >= s.stack && rawToCall > 0,
    canCheck: rawToCall === 0,
    canCall: rawToCall > 0,
    canRaise,
    minRaiseTo,
    maxRaiseTo,
    allInOnly: canRaise && minRaiseTo >= maxRaiseTo,
  };
}

// ── 执行动作 ────────────────────────────────────────────

export function applyAction(state: GameState, seat: number, action: Action): void {
  if (state.phase === 'handover') throw new Error('本手已经结束了');
  if (state.currentSeat !== seat) throw new Error('还没轮到你行动');
  const s = state.seats[seat];
  if (!s || !s.inHand) throw new Error('你不在这一手里');
  if (s.folded) throw new Error('你已经弃牌了');
  if (s.allIn) throw new Error('你已经全下了');

  const la = legalActions(state, seat);
  if (!la) throw new Error('现在不能行动');

  switch (action.type) {
    case 'fold': {
      s.folded = true;
      s.acted = true;
      s.lastAction = '弃牌';
      pushLog(state, `${s.name} 弃牌`);
      break;
    }
    case 'check': {
      if (!la.canCheck) throw new Error(`当前需要跟注 ${la.toCall}，不能过牌`);
      s.acted = true;
      s.lastAction = '过牌';
      pushLog(state, `${s.name} 过牌`);
      break;
    }
    case 'call': {
      if (!la.canCall) throw new Error('当前无需跟注');
      const paid = pay(s, la.toCall);
      s.acted = true;
      s.lastAction = s.allIn ? `全下跟注 ${paid}` : `跟注 ${paid}`;
      pushLog(state, `${s.name} ${s.lastAction}`);
      break;
    }
    case 'raise':
    case 'allin': {
      // 推出去也不够跟注（筹码已经小于欠款）→ 这实际是全下跟注，不是加注
      if (!la.canRaise) {
        if (!la.canCall) throw new Error('现在没有可执行的动作');
        const paid = pay(s, s.stack);
        s.acted = true;
        s.lastAction = `全下跟注 ${paid}`;
        pushLog(state, `${s.name} ${s.lastAction}`);
        break;
      }
      const target = action.type === 'allin' ? la.maxRaiseTo : Number(action.amount ?? 0);
      if (!Number.isFinite(target) || target <= 0) throw new Error('加注金额不合法');

      const prevBet = state.currentBet;
      // 不是全下就必须达到最小加注额
      if (target < la.minRaiseTo && target < la.maxRaiseTo) {
        throw new Error(`最少加注到 ${la.minRaiseTo}`);
      }
      if (target > la.maxRaiseTo) throw new Error(`最多加到 ${la.maxRaiseTo}（手里全部筹码）`);
      if (target <= prevBet) throw new Error(`加注必须高于当前注 ${prevBet}`);

      pay(s, target - s.bet);
      s.acted = true;
      const increment = s.bet - prevBet;
      // 完整加注才抬高最小加注幅度；全下金额不足一个最小加注时不抬高
      if (increment >= state.minRaise) state.minRaise = increment;
      state.currentBet = Math.max(state.currentBet, s.bet);
      s.lastAction = s.allIn ? `全下 ${s.bet}` : `加注到 ${s.bet}`;
      pushLog(state, `${s.name} ${s.lastAction}`);

      // 有人把注抬高了 → 其他人必须重新表态
      for (const o of state.seats) {
        if (o.inHand && !o.folded && !o.allIn && o.id !== seat) o.acted = false;
      }
      break;
    }
    default:
      throw new Error('未知动作');
  }

  advance(state, seat);
}

// ── 推进 ────────────────────────────────────────────────

function advance(state: GameState, from: number): void {
  for (let guard = 0; guard < 32; guard++) {
    const cont = contenders(state);
    if (cont.length === 1) {
      awardFold(state, cont[0]);
      return;
    }

    const actors = cont.filter((s) => !s.allIn);
    // 没人能再下注了（全下到齐，或只剩一个有筹码的人且已经追平）
    if (actors.length === 0 || (actors.length === 1 && actors[0].bet >= state.currentBet)) {
      runOut(state);
      showdown(state);
      return;
    }

    const pending = actors.filter((s) => !s.acted || s.bet < state.currentBet);
    if (pending.length === 0) {
      if (state.phase === 'river') {
        showdown(state);
        return;
      }
      nextStreet(state);
      from = state.button;
      continue;
    }

    const found = nextSeat(state, from, (s) => pending.some((p) => p.id === s.id));
    state.currentSeat = found === -1 ? pending[0].id : found;
    return;
  }
  throw new Error('下注轮推进异常（死循环保护）');
}

function nextStreet(state: GameState): void {
  for (const s of state.seats) {
    s.bet = 0;
    s.acted = false;
    if (!s.allIn) s.lastAction = null;
  }
  state.currentBet = 0;
  state.minRaise = state.rules.bb;

  if (state.phase === 'preflop') {
    state.phase = 'flop';
    state.board.push(state.deck.pop()!, state.deck.pop()!, state.deck.pop()!);
    pushLog(state, `翻牌 ${state.board.slice(0, 3).map(cardText).join(' ')}`);
  } else if (state.phase === 'flop') {
    state.phase = 'turn';
    state.board.push(state.deck.pop()!);
    pushLog(state, `转牌 ${cardText(state.board[3])}`);
  } else if (state.phase === 'turn') {
    state.phase = 'river';
    state.board.push(state.deck.pop()!);
    pushLog(state, `河牌 ${cardText(state.board[4])}`);
  }
}

/** 全下之后把剩下的公共牌一次发完（不再有下注轮） */
function runOut(state: GameState): void {
  while (state.board.length < 5) {
    if (state.board.length === 0) {
      state.phase = 'flop';
      state.board.push(state.deck.pop()!, state.deck.pop()!, state.deck.pop()!);
      pushLog(state, `翻牌 ${state.board.map(cardText).join(' ')}`);
    } else if (state.board.length === 3) {
      state.phase = 'turn';
      state.board.push(state.deck.pop()!);
      pushLog(state, `转牌 ${cardText(state.board[3])}`);
    } else {
      state.phase = 'river';
      state.board.push(state.deck.pop()!);
      pushLog(state, `河牌 ${cardText(state.board[4])}`);
    }
  }
}

function cardText(c: Card): string {
  const s = { S: '♠', H: '♥', D: '♦', C: '♣' }[c.s];
  const r = c.r <= 10 ? String(c.r) : c.r === 11 ? 'J' : c.r === 12 ? 'Q' : c.r === 13 ? 'K' : 'A';
  return `${s}${r}`;
}

function awardFold(state: GameState, winner: SeatState): void {
  const amount = potOf(state);
  winner.stack += amount;
  winner.won = amount;
  state.result = {
    awards: [{ seat: winner.id, amount, label: '其他人都弃牌' }],
    showdown: null,
    reason: '其他人都弃牌',
    pots: [],
  };
  state.phase = 'handover';
  state.currentSeat = -1;
  state.seats.forEach((s) => {
    if (!s.inHand) return;
    s.bet = 0;
  });
  pushLog(state, `${winner.name} 赢下 ${amount}（其他人都弃牌）`);
}

function showdown(state: GameState): void {
  const cont = contenders(state);
  const scores = new Map<number, number>();
  const entries: ShowdownEntry[] = [];

  for (const s of cont) {
    const v: HandValue = evaluate([...s.hole, ...state.board]);
    scores.set(s.id, v.score);
    entries.push({ seat: s.id, hole: [...s.hole], best: v.best, label: v.name, score: v.score, won: 0 });
  }

  const contribs = state.seats
    .filter((s) => s.inHand)
    .map((s) => ({ seat: s.id, committed: s.committed, folded: s.folded }));
  const pots = buildPots(contribs);
  const awards = awardPots(pots, scores, orderFromButton(state));

  for (const s of state.seats) {
    const won = awards.get(s.id) ?? 0;
    s.won = won;
    s.stack += won;
    s.bet = 0;
  }
  for (const e of entries) e.won = awards.get(e.seat) ?? 0;

  const total = [...awards.values()].reduce((a, b) => a + b, 0);
  pushLog(state, `摊牌：${entries.map((e) => `${state.seats[e.seat].name} ${e.label}`).join('；')}`);
  for (const [seat, amount] of awards) {
    pushLog(state, `${state.seats[seat].name} 赢得 ${amount}`);
  }

  state.result = {
    awards: [...awards.entries()].map(([seat, amount]) => ({
      seat,
      amount,
      label: entries.find((e) => e.seat === seat)?.label ?? '',
    })),
    showdown: entries,
    reason: `摊牌 · 底池 ${total}`,
    pots,
  };
  state.revealAll = true;
  state.phase = 'handover';
  state.currentSeat = -1;
}

/** 下一手按钮位：从当前位置顺延到下一个还有筹码的人 */
export function nextButton(state: GameState, from = state.button): number {
  return nextSeat(state, from, (s) => s.stack > 0);
}
