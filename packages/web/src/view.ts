/**
 * 视图契约。与服务端 packages/server/src/views.ts 保持一致，
 * 这是客户端与服务端之间唯一的消息形状（服务端推 view / 客户端发意图）。
 */

import type { Card, LegalActions } from '@texas/rules';
import type { Suit } from '@texas/rules';

export type { Card, LegalActions };

export interface SeatView {
  seat: number;
  name: string;
  stack: number;
  bet: number;
  committed: number;
  folded: boolean;
  allIn: boolean;
  inHand: boolean;
  acted: boolean;
  lastAction: string | null;
  isTurn: boolean;
  bot: boolean;
  connected: boolean;
  ready: boolean;
  /** 生涯净胜；没账号的座位为 null */
  career: number | null;
  /** 摊牌后公开 */
  hole: Card[] | null;
  handLabel: string | null;
  won: number;
}

export type ViewPhase = 'waiting' | 'preflop' | 'flop' | 'turn' | 'river' | 'handover';

export interface ActionEvent {
  seq: number;
  type: 'action' | 'street' | 'handover';
  seat?: number;
  kind?: string;
  amount?: number;
  board?: number;
}

export interface View {
  phase: ViewPhase;
  you: number;
  roomCode: string;
  handNo: number;
  yourHole: Card[];
  board: Card[];
  pot: number;
  seats: SeatView[];
  turn: number | null;
  legal: (LegalActions & { isTurn: boolean }) | null;
  button: number;
  blinds: { sb: number; bb: number; sbSeat: number; bbSeat: number };
  result: null | {
    reason: string;
    awards: { seat: number; amount: number; label: string }[];
    showdown: { seat: number; hole: Card[]; best: Card[]; label: string; won: number }[] | null;
  };
  eventLog: string[];
  events: ActionEvent[];
  rulesNote: string;
  rules: { blindLevel: string; sb: number; bb: number; startingStack: number; summary: string };
  practice: boolean;
  hasAi: boolean;
  aiFill: boolean;
  emptySeats: number;
  nextInMs: number | null;
  handDelta: number | null;
}

export const SUIT_CHAR: Record<Suit, string> = { S: '♠', H: '♥', C: '♣', D: '♦' };
export const isRed = (s: Suit) => s === 'H' || s === 'D';

const RANK_TEXT: Record<number, string> = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
export const rankText = (r: number): string => RANK_TEXT[r] ?? String(r);

export function cardText(c: Card): string {
  return `${SUIT_CHAR[c.s]}${rankText(c.r)}`;
}

/** 阶段中文名 */
export const PHASE_LABEL: Record<ViewPhase, string> = {
  waiting: '等待开局',
  preflop: '翻牌前',
  flop: '翻牌圈',
  turn: '转牌圈',
  river: '河牌圈',
  handover: '本手结束',
};

export const PHASE_SHORT: Record<ViewPhase, string> = {
  waiting: '等待开局',
  preflop: '翻牌前',
  flop: '翻牌圈',
  turn: '转牌圈',
  river: '河牌圈',
  handover: '结算',
};

/** 相对座位的方位名 */
export const REL_NAME = ['你', '下家', '下下家', '对家', '上上家', '上家'];
