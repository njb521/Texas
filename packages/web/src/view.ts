/**
 * 视图契约的客户端入口 + 展示辅助。
 *
 * 契约（View / SeatView / ViewPhase / ActionEvent）定义在 @texas/shared —— 与服务端同一份，
 * 这里只做 import type 再导出，Table.tsx / App.tsx 等继续从 './view.ts' 取这些名字。
 * 下面这些 SUIT_CHAR / rankText 之类是本文件自己的展示辅助，与契约无关。
 */

import type { Card } from '@texas/rules';
import type { Suit } from '@texas/rules';
// 本地命名空间也需要 ViewPhase（下面 PHASE_LABEL 的 Record 键要用），
// 而 `export type { ... } from` 只再导出、不引入本地作用域，所以额外 import 一次。
import type { ViewPhase } from '@texas/shared';

export type {
  ActionEvent,
  SeatView,
  View,
  ViewPhase,
  ViewRules,
} from '@texas/shared';

// 这两个来自规则引擎，历史上前端也从这里取，保持一致再导出一次。
export type { Card, LegalActions } from '@texas/rules';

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

/**
 * 相对座位的方位名。
 *
 * 座位数可变（2~6），所以不能写死 6 个名字：单挑时对手就是"对家"，
 * 三人桌是"下家 / 上家"。按这桌实际人数现算，人数一变名字跟着变。
 */
export function relName(rel: number, total: number): string {
  const n = Math.max(total, 2);
  const r = ((rel % n) + n) % n;
  if (r === 0) return '你';
  if (n === 2) return '对家';
  if (n === 3) return r === 1 ? '下家' : '上家';
  if (n === 4) return r === 1 ? '下家' : r === 2 ? '对家' : '上家';
  const names = ['你', '下家', '下下家', '对家', '上上家', '上家'];
  return names[r] ?? `第 ${r} 家`;
}
