/**
 * 为每个座位构建"可见视图"。
 *
 * 安全底线：
 *  - yourHole 只含自己的两张牌
 *  - 别人的手牌在摊牌前只以"是否已弃牌 / 还剩几张"的形式出现，**绝不下发牌面**
 *  - legal 只在自己行动时下发（别人拿到 null，连"能不能加注"都不该知道）
 */

import type { SeatView, View, ViewPhase } from '@texas/shared';
import { holeLabel, legalActions, potOf } from '@texas/rules';
import type { GameRuntime } from './room.ts';
import { rulesSummary } from './rules-options.ts';

// 契约定义在 @texas/shared（唯一真相源）；这里只负责按它填值，并原样再导出给 room.ts 等调用方。
export type { ActionEvent, SeatView, View, ViewPhase, ViewRules } from '@texas/shared';

export function buildView(g: GameRuntime, seat: number): View {
  const st = g.state;
  const phase: ViewPhase = !st || g.phase === 'waiting' ? 'waiting' : st.phase;
  // 只在真正摊牌时公开手牌：其他人全弃牌时，赢家不必亮牌（线下也是这个规矩）
  const revealed = !!st && !!st.result?.showdown;
  const showdownBySeat = new Map((st?.result?.showdown ?? []).map((e) => [e.seat, e]));

  const seats: SeatView[] = Array.from({ length: g.seatCount }, (_v, id) => {
    const s = st?.seats[id];
    const entry = showdownBySeat.get(id);
    const hole = entry ? [...entry.hole] : revealed && s && s.inHand && !s.folded ? [...s.hole] : null;
    return {
      seat: id,
      name: g.seatNames[id],
      // 在手里的人用本手的剩余筹码（下注会实时减少）；没参与的人才用房间筹码
      stack: s?.inHand ? s.stack : (g.stacks[id] ?? 0),
      bet: s?.bet ?? 0,
      committed: s?.committed ?? 0,
      folded: s?.folded ?? false,
      allIn: s?.allIn ?? false,
      inHand: s?.inHand ?? false,
      acted: s?.acted ?? false,
      lastAction: s?.lastAction ?? null,
      isTurn: st?.phase !== 'handover' && st?.currentSeat === id,
      bot: g.bots[id],
      connected: g.occupied(id),
      ready: g.ready[id],
      career: g.careerAt(id),
      hole,
      handLabel: entry ? entry.label : hole ? holeLabel(hole) : null,
      won: s?.won ?? 0,
    };
  });

  const legal = st && st.phase !== 'handover' ? legalActions(st, seat) : null;

  return {
    phase,
    you: seat,
    roomCode: g.roomCode,
    handNo: st?.handNo ?? 0,
    yourHole: st?.seats[seat]?.hole && st.seats[seat].inHand ? [...st.seats[seat].hole] : [],
    board: st ? [...st.board] : [],
    pot: st ? potOf(st) : 0,
    seats,
    turn: st && st.phase !== 'handover' ? st.currentSeat : null,
    legal: legal ? { ...legal, isTurn: true } : null,
    button: st?.button ?? g.button,
    blinds: {
      sb: g.rules.sb,
      bb: g.rules.bb,
      sbSeat: st?.sbSeat ?? -1,
      bbSeat: st?.bbSeat ?? -1,
    },
    result: st?.result && phase === 'handover'
      ? {
          reason: st.result.reason,
          awards: st.result.awards.map((a) => ({ ...a })),
          showdown:
            st.result.showdown?.map((e) => ({
              seat: e.seat,
              hole: [...e.hole],
              best: [...e.best],
              label: e.label,
              won: e.won,
            })) ?? null,
        }
      : null,
    eventLog: st ? st.log.slice(-14) : [],
    events: [...g.events],
    rulesNote: g.rulesNote(),
    rules: { ...g.rules, summary: rulesSummary(g.rules) },
    isHost: g.hostSeat === seat,
    practice: g.practice,
    hasAi: g.roundHasAi(),
    aiFill: g.aiFill,
    emptySeats: g.emptySeats(),
    nextInMs: g.nextHandAt === null ? null : Math.max(0, g.nextHandAt - Date.now()),
    handDelta: phase === 'handover' && g.handDelta[seat] !== undefined ? g.handDelta[seat] : null,
  };
}
