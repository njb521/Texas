/**
 * 视图契约 —— 客户端与服务端之间唯一的消息形状。
 *
 * 这是唯一真相源：服务端 `packages/server/src/views.ts` 按它填值并再导出，
 * 前端 `packages/web/src/view.ts` 直接再导出给组件用。改字段只改这一处，
 * 两边同时编译报错 —— 以前两份手抄的定义靠人记着同步，改协议时必踩。
 *
 * 本包是纯类型包：只有 type / interface，编译产物为空，两边都只用 `import type`。
 */

import type { Card, LegalActions, Phase } from '@texas/rules';

/** 房规：盲注档位与座位数经白名单收敛后的结果（服务端与客户端看到的是同一份） */
export interface PublicRules {
  blindLevel: string;
  sb: number;
  bb: number;
  startingStack: number;
  /** 本桌座位数（2~6）。只影响下发几个座位，筹码数组始终按最大座数分配 */
  seatCount: number;
}

/** 下发的房规 = 房规 + 一句给人看的摘要 */
export type ViewRules = PublicRules & { readonly summary: string };

/**
 * 一个座位在"这名玩家眼里"的样子。
 * 别人的 hole 在摊牌前必须是 null（不是空数组），这是安全底线。
 */
export interface SeatView {
  readonly seat: number;
  readonly name: string;
  readonly stack: number;
  readonly bet: number;
  readonly committed: number;
  readonly folded: boolean;
  readonly allIn: boolean;
  readonly inHand: boolean;
  readonly acted: boolean;
  readonly lastAction: string | null;
  readonly isTurn: boolean;
  readonly bot: boolean;
  readonly connected: boolean;
  readonly ready: boolean;
  /** 生涯净胜；没账号的座位为 null */
  readonly career: number | null;
  /** 摊牌后公开；否则为 null */
  readonly hole: Card[] | null;
  readonly handLabel: string | null;
  readonly won: number;
}

/** 'waiting' 是房间层概念（还没发牌），其余来自规则引擎的 Phase */
export type ViewPhase = 'waiting' | Phase;

/** 推给客户端的整张牌桌 */
export interface View {
  readonly phase: ViewPhase;
  readonly you: number;
  readonly roomCode: string;
  readonly handNo: number;
  readonly yourHole: Card[];
  readonly board: Card[];
  readonly pot: number;
  readonly seats: SeatView[];
  readonly turn: number | null;
  /** 只在自己行动时非 null：别人连"能不能加注"都不该知道 */
  readonly legal: (LegalActions & { isTurn: boolean }) | null;
  readonly button: number;
  readonly blinds: { sb: number; bb: number; sbSeat: number; bbSeat: number };
  readonly result: null | {
    readonly reason: string;
    readonly awards: { seat: number; amount: number; label: string }[];
    readonly showdown:
      | { seat: number; hole: Card[]; best: Card[]; label: string; won: number }[]
      | null;
  };
  readonly eventLog: readonly string[];
  readonly events: readonly ActionEvent[];
  readonly rulesNote: string;
  readonly rules: ViewRules;
  /** 自己是不是房主（只有房主能改房规、叫 AI 补位、立即开下一手） */
  readonly isHost: boolean;
  readonly practice: boolean;
  readonly hasAi: boolean;
  readonly aiFill: boolean;
  readonly emptySeats: number;
  /** 距离下一手自动开始还有几秒（手上刚结束时用） */
  readonly nextInMs: number | null;
  /** 自己这一手的净胜（仅手牌结束时） */
  readonly handDelta: number | null;
}

/**
 * 公开动作流水。seq 跨手单调递增；前端只播 seq > 上次，
 * 首帧 / 重连（游标 -1）只对齐不播放。
 */
export interface ActionEvent {
  readonly seq: number;
  readonly type: 'action' | 'street' | 'handover';
  readonly seat?: number;
  /** fold / check / call / raise / allin */
  readonly kind?: string;
  readonly amount?: number;
  /** 公共牌张数（street 事件用） */
  readonly board?: number;
}
