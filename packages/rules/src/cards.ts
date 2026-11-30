/**
 * 牌与牌堆。
 *
 * 点数用 2..14 的整数表示（11=J 12=Q 13=K 14=A）。用数字而不是字符，
 * 是因为牌型判定里要反复比大小、算顺子差值 —— 字符表会在每个比较点都要查一次表。
 *
 * 编码约定：`S14`（♠A）、`H10`、`DT`、`C2`。解析时 T 与 10 都接受，
 * 客户端选牌、测试用例、日志里都能用同一种写法。
 */

export type Suit = 'S' | 'H' | 'D' | 'C';
export type Rank = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14;

export interface Card {
  readonly s: Suit;
  readonly r: Rank;
}

/** 花色顺序只影响同牌型内的展示排序，德州规则里花色无大小 */
export const SUITS: readonly Suit[] = ['S', 'H', 'D', 'C'];
export const RANKS: readonly Rank[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

export const SUIT_SYMBOL: Readonly<Record<Suit, string>> = { S: '♠', H: '♥', D: '♦', C: '♣' };

export const isRed = (s: Suit): boolean => s === 'H' || s === 'D';

/** 14 → 'A'，10 → '10' */
export function rankText(r: Rank | number): string {
  if (r <= 10) return String(r);
  if (r === 11) return 'J';
  if (r === 12) return 'Q';
  if (r === 13) return 'K';
  return 'A';
}

/** 编码用（10 收成 T，牌面字符串短一半） */
const RANK_CODE: Readonly<Record<number, string>> = {
  2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: 'T', 11: 'J', 12: 'Q', 13: 'K', 14: 'A',
};

export function cardCode(c: Card): string {
  return `${c.s}${RANK_CODE[c.r]}`;
}

/** '♠A' —— 给人看的 */
export function cardLabel(c: Card): string {
  return `${SUIT_SYMBOL[c.s]}${rankText(c.r)}`;
}

export function handLabel(cards: readonly Card[]): string {
  return cards.map(cardLabel).join(' ');
}

const SUIT_FROM_CODE: Readonly<Record<string, Suit>> = { S: 'S', H: 'H', D: 'D', C: 'C' };

/** 'SA' / 'H10' / 'DT' / 'c2' → Card */
export function parseCard(code: string): Card {
  const m = /^([SHCD])(10|[2-9TJQKA])$/i.exec(code.trim().toUpperCase());
  if (!m) throw new Error(`无法解析的牌：${code}`);
  const s = SUIT_FROM_CODE[m[1]];
  const t = m[2];
  const r = (t === 'T' || t === '10' ? 10 : t === 'J' ? 11 : t === 'Q' ? 12 : t === 'K' ? 13 : t === 'A' ? 14 : Number(t)) as Rank;
  return { s, r };
}

export function parseHand(codes: string): Card[] {
  return codes.trim().split(/[\s,]+/).filter(Boolean).map(parseCard);
}

export function makeCard(s: Suit, r: Rank): Card {
  return { s, r };
}

/** 52 张，顺序固定（测试与回放要可复现） */
export function deck(): Card[] {
  const out: Card[] = [];
  for (const s of SUITS) for (const r of RANKS) out.push({ s, r });
  return out;
}

export function sameCard(a: Card, b: Card): boolean {
  return a.s === b.s && a.r === b.r;
}

/** 从大到小：先比点数，再比花色（只为展示稳定） */
export function sortCards(cards: readonly Card[]): Card[] {
  return [...cards].sort((a, b) => b.r - a.r || SUITS.indexOf(a.s) - SUITS.indexOf(b.s));
}

export function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(arr: readonly T[], rng: () => number): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
