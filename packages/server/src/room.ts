/**
 * 德州扑克房间（Colyseus Room）。
 *
 * 同步策略：不使用 Colyseus 的共享 state 同步 —— 那会把所有人的手牌广播给全员。
 * 房间状态只存在于服务端内存，每次变化后为每个座位单独计算"可见视图"（views.ts），
 * 通过 private message 下发。客户端只发"意图"，不做任何判定。
 *
 * 鉴权：进房前必须已登录 —— onAuth 从 WS 握手携带的 cookie（或 join options.token，
 * 给脚本/测试用）验签。座位因此天然绑定账号，战绩才能落到生涯净胜上。
 *
 * 断线：非主动断开时座位保留 60 秒（allowReconnection），期间由托管按节奏替打；
 * 超时才释放座位。座位映射按 sessionId 认人，不按 Client 对象身份。
 *
 * 单人练习：建房时 options.solo = true → 其余 5 座填 AI，用同一套规则引擎的 decideBot 行动。
 * 练习局照常入库但不累加生涯净胜。
 */

import { Room, ServerError } from '@colyseus/core';
import type { AuthContext, Client } from '@colyseus/core';
import type { Action, GameState, Phase } from '@texas/rules';
import { applyAction, createHand, decideBot, legalActions, potOf } from '@texas/rules';
import type { ActionEvent } from '@texas/shared';
import { buildView } from './views.ts';
import type { View } from './views.ts';
import { clearRoom, enterRoom, leaveRoom } from './presence.ts';
import type { PublicRules } from './rules-options.ts';
import { MAX_SEATS, rulesSummary, sanitizeRules, toRuleSet } from './rules-options.ts';
import { COOKIE_NAME, parseCookies, resolveSession } from './auth/session.ts';
import type { SessionUser } from './auth/session.ts';
import { careerOf, recordHand } from './db.ts';
import type { HandResultInput } from './db.ts';

/** 人类行动时限：到了自动过牌/弃牌，避免一个人挂着把牌桌拖死 */
const ACTION_SEC = 30;
/** 机器人节奏：像坐在对面等你 */
const AI_DELAY_MS = Number(process.env.TEXAS_AI_MS ?? 900);
/** 人类掉线后的托管节奏：慢一点，给重连留时间 */
const TAKEOVER_DELAY_MS = 3_000;
/** 断线后座位保留多久（秒） */
const RECONNECT_SEC = 60;
/** 一手结束后到下一手开始的间隔（够看清摊牌） */
const NEXT_HAND_MS = Number(process.env.TEXAS_NEXT_MS ?? 8_000);
/**
 * 运行时数组的物理长度（= Colyseus 的 maxClients）。
 * 真实能坐几个人由 `GameRuntime.seatCount` 决定，它来自房规，可以开局前改。
 * 这样"改人数"只是改一个上限，不用重新分配任何数组、也不会丢筹码。
 */
const SEAT_CAPACITY = MAX_SEATS;
const AI_NAMES = ['AI·阿良', 'AI·小陈', 'AI·老王', 'AI·阿珍', 'AI·大熊'];

// ActionEvent 的契约定义在 @texas/shared（与前端同一份），这里只再导出，不改形状。
export type { ActionEvent } from '@texas/shared';

export interface SeatUser {
  id: number;
  username: string;
  career: number;
}

/** 房间持有的对局运行时（独立成类，方便 views.ts 只依赖窄接口） */
export class GameRuntime {
  readonly roomCode: string;
  rules: PublicRules;
  readonly practice: boolean;
  readonly aiFill: boolean;

  state: GameState | null = null;
  /** 筹码的"手间"真值：每手结束从这里回写，下一手从这里发牌 */
  stacks: number[] = new Array(SEAT_CAPACITY).fill(0);
  clients: (Client | null)[] = new Array(SEAT_CAPACITY).fill(null);
  bots: boolean[] = new Array(SEAT_CAPACITY).fill(false);
  ready: boolean[] = new Array(SEAT_CAPACITY).fill(false);
  seatNames: string[] = new Array(SEAT_CAPACITY).fill('空位');
  seatUsers: (SeatUser | null)[] = new Array(SEAT_CAPACITY).fill(null);

  /** 本手开始时坐着的账号 / AI 快照 —— 结算按这个算 */
  roundUsers: (SeatUser | null)[] = new Array(SEAT_CAPACITY).fill(null);
  roundBots: boolean[] = new Array(SEAT_CAPACITY).fill(false);
  handStartStacks: number[] = new Array(SEAT_CAPACITY).fill(0);
  handDelta: number[] = new Array(SEAT_CAPACITY).fill(0);

  phase: 'waiting' | 'ingame' = 'waiting';
  matchOver = false;
  eventSeq = 0;
  events: ActionEvent[] = [];
  hostSeat = 0;
  button = 0;
  handNo = 0;
  nextHandAt: number | null = null;

  constructor(roomCode: string, rules: PublicRules, practice = false, aiFill = false) {
    this.roomCode = roomCode;
    this.rules = rules;
    this.practice = practice;
    this.aiFill = practice || aiFill;
  }

  /**
   * 这桌有几个座位（2~6）。
   *
   * 唯一的真相是房规里的 `seatCount` —— 所有遍历座位的地方都读这个 getter，
   * 所以房主把 6 人改成 4 人时，join 可用座位、AI 补位数量、视图下发的座位数、
   * 前端画的座位圈会一起变，没有第二处需要同步。
   */
  get seatCount(): number {
    return this.rules.seatCount;
  }

  emit(e: Omit<ActionEvent, 'seq'>): void {
    this.events.push({ seq: ++this.eventSeq, ...e });
    if (this.events.length > 24) this.events.shift();
  }

  clientSlots(): (Client | null)[] {
    return this.clients;
  }

  isBot(seat: number): boolean {
    return this.bots[seat];
  }

  occupied(seat: number): boolean {
    return this.bots[seat] || this.clients[seat] !== null;
  }

  emptySeats(): number {
    let n = 0;
    for (let s = 0; s < this.seatCount; s++) if (!this.occupied(s)) n++;
    return n;
  }

  /** 有真人坐着的座位数（用于"还差几个人"） */
  humans(): number {
    return this.clients.filter((c) => c !== null).length;
  }

  freeSeat(allowBotTakeover = false): number {
    for (let s = 0; s < this.seatCount; s++) {
      if (this.clients[s] !== null) continue;
      if (this.bots[s] && !allowBotTakeover) continue;
      return s;
    }
    return -1;
  }

  careerAt(seat: number): number | null {
    return this.seatUsers[seat]?.career ?? null;
  }

  /** 本手有 AI 参与 → 不计生涯净胜（否则拿机器人刷分） */
  roundHasAi(): boolean {
    return this.practice || this.roundBots.some(Boolean);
  }

  rulesNote(): string {
    const r = this.rules;
    const aiNote = this.practice ? '单人练习（不计生涯）' : this.roundHasAi() ? '本手有 AI（不计生涯）' : null;
    return [
      aiNote,
      `${r.seatCount} 人桌`,
      `盲注 ${r.sb}/${r.bb}`,
      `带入 ${r.startingStack}`,
      '无限注 · 边池自动结算',
      '30 秒不action自动过牌/弃牌',
    ]
      .filter(Boolean)
      .join(' · ');
  }

  summary(): string {
    return rulesSummary(this.rules);
  }

  setRules(next: PublicRules): void {
    this.rules = next;
    if (this.state === null) {
      for (let s = 0; s < this.stacks.length; s++) if (this.stacks[s] > 0) this.stacks[s] = next.startingStack;
    }
  }

  /** 座位是否在"这桌的座位数"范围内（改小人数后，超出范围的座位就算空着） */
  inRange(seat: number): boolean {
    return seat >= 0 && seat < this.seatCount;
  }

  /**
   * 把超出座位数范围的人/机器人请出去（房主开局前把 6 人改成 4 人时用）。
   *
   * 返回被清掉的**真人连接**（要由调用方发提示并踢下线）。
   * 注意这里会把 clients[seat] 置空，所以先收集连接再清空 —— 反过来就永远踢不掉人。
   */
  evictOutOfRange(): { seat: number; client: Client }[] {
    const kicked: { seat: number; client: Client }[] = [];
    for (let s = this.seatCount; s < this.seatNames.length; s++) {
      if (!this.occupied(s)) continue;
      const client = this.clients[s];
      if (client) kicked.push({ seat: s, client });
      this.bots[s] = false;
      this.clients[s] = null;
      this.seatUsers[s] = null;
      this.ready[s] = false;
      this.stacks[s] = 0;
      this.seatNames[s] = '空位';
    }
    return kicked;
  }
}

export class TexasRoom extends Room {
  override maxClients = SEAT_CAPACITY;
  override autoDispose = false;
  private g!: GameRuntime;
  private actionTimer: ReturnType<typeof setTimeout> | null = null;
  private botTimer: ReturnType<typeof setTimeout> | null = null;
  private nextHandTimer: ReturnType<typeof setTimeout> | null = null;
  private emptyTimer: ReturnType<typeof setTimeout> | null = null;
  private lastBoardLen = 0;

  override onCreate(options: Record<string, unknown>): void {
    const code = typeof options.code === 'string' && /^\d{6}$/.test(options.code) ? options.code : randomCode();
    const solo = options.solo === true;
    const rules = sanitizeRules(options.rules);
    this.g = new GameRuntime(code, rules, solo, solo || options.aiFill === true);

    this.onMessage('ready', (client, msg) => this.handleReady(client, msg as { ready?: unknown }));
    this.onMessage('action', (client, msg) => this.handleAction(client, msg as Record<string, unknown>));
    this.onMessage('fillAi', (client) => this.handleFillAi(client));
    this.onMessage('setRules', (client, msg) => this.handleSetRules(client, msg));
    this.onMessage('startNow', (client) => this.handleStartNow(client));
    this.onMessage('chat', (client, msg) => this.handleChat(client, msg));
  }

  /** 进房鉴权：会话来自 WS 握手的 cookie（浏览器自动带），脚本可用 options.token。 */
  override onAuth(
    _client: Client,
    options: { token?: unknown } | undefined,
    ctx: AuthContext | undefined,
  ): SeatUser {
    const fromOptions = typeof options?.token === 'string' ? options.token : null;
    const fromCookie = parseCookies(ctx?.headers?.cookie)[COOKIE_NAME] ?? null;
    const user: SessionUser | null = resolveSession(fromOptions ?? fromCookie);
    if (!user) throw new ServerError(401, '请先登录再进房');
    return { id: user.id, username: user.username, career: careerOf(user.id) };
  }

  override onJoin(client: Client, _options?: unknown, auth?: SeatUser): void {
    const user = auth ?? null;
    if (!user) {
      client.send('error', { msg: '登录状态失效，请重新登录' });
      client.leave();
      return;
    }
    // 练习房只留给建房那一个人
    if (this.g.practice && this.g.humans() > 0) {
      client.send('error', { msg: '这是单人练习房，点"单人练习"自己开一间' });
      client.leave();
      return;
    }
    // 同一账号不允许占两个座位（两个标签页），否则会重复记分
    if (this.g.seatUsers.some((u) => u?.id === user.id)) {
      client.send('error', { msg: '这个账号已经在这个房间了，别开两个窗口' });
      client.leave();
      return;
    }
    // 局间可以顶掉 AI 的座位；一手进行中不行 —— 那两张牌已经发出去了
    const seat = this.g.freeSeat(this.g.phase === 'waiting');
    if (seat === -1) {
      client.send('error', {
        msg:
          this.g.phase === 'ingame'
            ? '这一手正在打，等打完再进来'
            : `房间满了（${this.g.seatCount} 人）`,
      });
      client.leave();
      return;
    }

    const wasBot = this.g.bots[seat];
    this.g.bots[seat] = false;
    this.g.clients[seat] = client;
    this.g.seatUsers[seat] = user;
    this.g.seatNames[seat] = user.username;
    this.g.stacks[seat] = this.g.rules.startingStack;
    this.g.ready[seat] = this.g.practice; // 练习房自动准备
    if (this.g.hostSeat === seat || this.g.humans() === 1) this.g.hostSeat = seat;
    if (this.g.state) this.g.state.seats[seat].name = user.username;
    if (this.g.practice) this.fillBots(seat);
    if (wasBot && this.g.state) this.g.state.log.push(`${user.username} 接管了 AI 的座位`);

    enterRoom(user.id, user.username, this.g.roomCode);
    this.pushAll();

    if (this.g.practice && this.g.phase === 'waiting') this.startHand();
    else this.maybeStart();
  }

  /** 单人模式：把剩下五个座位交给 AI */
  private fillBots(humanSeat: number): void {
    for (let s = 0; s < this.g.seatCount; s++) {
      if (s === humanSeat || this.g.occupied(s)) continue;
      this.seatBot(s);
    }
  }

  private seatBot(seat: number): void {
    const used = new Set(this.g.seatNames.filter((_n, i) => this.g.bots[i]));
    const name = AI_NAMES.find((n) => !used.has(n)) ?? `AI·${seat + 1}号`;
    this.g.bots[seat] = true;
    this.g.seatNames[seat] = name;
    this.g.ready[seat] = true;
    this.g.seatUsers[seat] = null;
    this.g.stacks[seat] = this.g.rules.startingStack;
    if (this.g.state) this.g.state.seats[seat].name = name;
  }

  /**
   * 房主点「AI 补位开局」：把空位填成 AI 并直接开一手。
   * 不会自动触发 —— 免得房主还在等人就被强行开局。
   */
  private handleFillAi(client: Client): void {
    const seat = this.seatOf(client);
    if (seat === -1) return;
    if (seat !== this.g.hostSeat) {
      client.send('error', { msg: '只有房主能叫 AI 补位。' });
      return;
    }
    if (this.g.phase !== 'waiting') {
      client.send('error', { msg: '这一手已经在打了。' });
      return;
    }
    if (!this.g.aiFill) {
      client.send('error', { msg: '这个房间建房时没开 AI 补位。' });
      return;
    }
    const empties = this.g.emptySeats();
    if (empties === 0) {
      client.send('error', { msg: '人都到齐了，直接点准备就行。' });
      return;
    }
    for (let s = 0; s < this.g.seatCount; s++) if (!this.g.occupied(s)) this.seatBot(s);
    this.g.state?.log.push(`房主叫了 ${empties} 个 AI 补位`);
    this.pushAll();
    this.startHand();
  }

  override onLeave(client: Client, consented: boolean): void {
    const seat = this.seatOf(client);
    if (seat === -1) return;

    this.g.clients[seat] = null;
    this.g.ready[seat] = false;
    if (this.g.state) {
      this.g.state.log.push(`${this.g.seatNames[seat]} ${consented ? '离开' : '断线，座位保留 60 秒'}`);
    }

    // 房主走了 → 交给下一个真人（否则没人能点"下一手"）
    if (seat === this.g.hostSeat) {
      const next = this.g.clients.findIndex((c) => c !== null);
      if (next !== -1) this.g.hostSeat = next;
    }
    this.pushAll();

    if (consented || this.g.bots[seat]) {
      this.releaseSeat(seat);
      return;
    }

    // 意外断线 → 保留座位等他回来，期间由托管替打
    // Colyseus 的 Deferred.then 在 d.ts 里只声明了一个参数，实现却会原样转发给
    // Promise.then（支持 onFulfilled + onRejected）。这里标成 Promise 只为对齐类型，
    // 运行时仍是同一个 Deferred 对象，行为不变。
    const reconnecting = this.allowReconnection(client, RECONNECT_SEC) as unknown as Promise<Client>;
    void reconnecting.then(
      (reconnected) => {
        this.g.clients[seat] = reconnected;
        this.g.ready[seat] = true;
        if (this.g.state) this.g.state.log.push(`${this.g.seatNames[seat]} 回来了`);
        this.pushAll();
        this.scheduleTurn();
      },
      () => {
        if (this.g.state) this.g.state.log.push(`${this.g.seatNames[seat]} 超时没回来，座位已释放`);
        this.releaseSeat(seat);
      },
    );
    this.scheduleTurn();
  }

  override onDispose(): void {
    this.clearTimers();
    clearRoom(this.g.roomCode);
  }

  private releaseSeat(seat: number): void {
    const who = this.g.seatUsers[seat];
    if (who) leaveRoom(who.id, this.g.roomCode);
    this.g.clients[seat] = null;
    this.g.ready[seat] = false;
    this.g.bots[seat] = false;
    this.g.seatUsers[seat] = null;
    this.g.stacks[seat] = 0;
    if (!this.g.state || this.g.phase === 'waiting') {
      this.g.seatNames[seat] = '空位';
      if (this.g.state) this.g.state.seats[seat].name = '空位';
    }
    if (seat === this.g.hostSeat) {
      const next = this.g.clients.findIndex((c) => c !== null);
      if (next !== -1) this.g.hostSeat = next;
    }
    // 练习房人走了就没必要留着房间
    if (this.g.practice && this.g.humans() === 0) {
      void this.disconnect();
      return;
    }
    if (this.g.humans() === 0) this.scheduleEmptyCheck();
    // 局间空位自动补 AI（只影响下一手）
    if (this.g.aiFill && this.g.phase === 'waiting' && this.g.humans() > 0) this.seatBot(seat);
    this.pushAll();
  }

  private clearTimers(): void {
    for (const t of [this.actionTimer, this.botTimer, this.nextHandTimer, this.emptyTimer]) if (t) clearTimeout(t);
    this.actionTimer = this.botTimer = this.nextHandTimer = this.emptyTimer = null;
  }

  /**
   * 一个人都不剩时把房间收掉。
   *
   * 为什么不当场收：断线的人还有 60 秒重连窗口，他回来时房间得还在。
   * 所以只在"所有人的重连窗口都过期之后"再检查一次 —— 延迟 70 秒，
   * 空房间多挂一分钟没有成本，但能救回一次误断线。
   */
  private scheduleEmptyCheck(): void {
    if (this.emptyTimer) clearTimeout(this.emptyTimer);
    this.emptyTimer = setTimeout(() => {
      this.emptyTimer = null;
      if (this.g.humans() === 0) void this.disconnect();
    }, RECONNECT_SEC * 1000 + 10_000);
  }

  /** 座位归属：重连后服务端拿到的是新的 Client 实例，所以先按对象比，再按 sessionId 兜底。 */
  private seatOf(client: Client): number {
    const direct = this.g.clients.indexOf(client);
    if (direct !== -1) return direct;
    return this.g.clients.findIndex((c) => c !== null && c.sessionId === client.sessionId);
  }

  // ── 消息处理 ─────────────────────────────────────────

  private handleReady(client: Client, msg: { ready?: unknown }): void {
    const seat = this.seatOf(client);
    if (seat === -1) return;
    this.g.ready[seat] = msg?.ready !== false;
    this.pushAll();
    this.maybeStart();
  }

  /** 所有"有人的座位"都准备了，且至少 2 个人 → 开下一手 */
  private maybeStart(): void {
    if (this.g.phase !== 'waiting') return;
    let players = 0;
    for (let s = 0; s < this.g.seatCount; s++) {
      if (!this.g.occupied(s)) continue;
      players++;
      if (!this.g.ready[s]) return;
    }
    if (players < 2) return;
    this.startHand();
  }

  private handleStartNow(client: Client): void {
    const seat = this.seatOf(client);
    if (seat === -1) return;
    if (seat !== this.g.hostSeat) {
      client.send('error', { msg: '只有房主能立即开始下一手。' });
      return;
    }
    if (this.g.phase === 'ingame') return;
    this.startHand();
  }

  private handleSetRules(client: Client, msg: { rules?: unknown }): void {
    const seat = this.seatOf(client);
    if (seat === -1) return;
    if (seat !== this.g.hostSeat) {
      client.send('error', { msg: '只有房主能改房规。' });
      return;
    }

    const next = sanitizeRules(msg?.rules);
    // 盲注只能在第一手之前改：改了盲注等于换了张桌子，而且是局中重新定价
    if (this.g.state !== null && next.blindLevel !== this.g.rules.blindLevel) {
      client.send('error', { msg: '已经开打了，盲注不能再改 —— 想换盲注请开新房。' });
      return;
    }
    // 座位数可以局间改（别人打完这手走了以后调），但不能在牌局进行中改
    if (this.g.phase === 'ingame') {
      client.send('error', { msg: '这一手还没打完，等打完再改人数。' });
      return;
    }
    // 房主自己正好坐在要砍掉的位置上：不替他做决定，让他先想清楚
    if (this.g.hostSeat >= next.seatCount) {
      client.send('error', {
        msg: `你现在坐在 ${this.g.hostSeat + 1} 号位，改成 ${next.seatCount} 人桌会把你自己的座位砍掉 —— 换个更小的人数不了，请开新房。`,
      });
      return;
    }

    const before = this.g.seatCount;
    this.g.setRules(next);

    // 6 人改成 4 人时，坐在 5、6 号位的人/机器人得先请出去，否则视图里凭空少俩座位
    const kicked = this.g.evictOutOfRange();
    for (const { seat: gone, client } of kicked) {
      // 先把他从"座位归属"里摘掉，onLeave 就不会再当成"断线待重连"处理
      client.send('error', { msg: `房主把桌子改成了 ${this.g.seatCount} 人，${gone + 1} 号位的座位已回收。` });
      client.leave();
    }
    if (this.g.hostSeat >= this.g.seatCount) this.g.hostSeat = 0;

    if (before !== this.g.seatCount) {
      this.g.state?.log.push(`房主把桌子改成了 ${this.g.seatCount} 人桌`);
      this.clock.setTimeout(() => this.maybeStart(), 30);
    }
    this.pushAll();
  }

  private handleChat(client: Client, msg: { text?: unknown }): void {
    const seat = this.seatOf(client);
    const text = String(msg?.text ?? '').slice(0, 120);
    if (seat === -1 || !text.trim()) return;
    this.g.state?.log.push(`💬 ${this.g.seatNames[seat]}: ${text.trim()}`);
    this.pushAll();
  }

  private handleAction(client: Client, msg: Record<string, unknown>): void {
    const st = this.g.state;
    const seat = this.seatOf(client);
    if (!st || st.phase === 'handover' || seat === -1) {
      client.send('error', { msg: '现在不能行动。' });
      return;
    }

    const type = msg?.type;
    if (type !== 'fold' && type !== 'check' && type !== 'call' && type !== 'raise' && type !== 'allin') {
      client.send('error', { msg: '未知动作。' });
      return;
    }
    const amount = msg?.amount === undefined ? undefined : Number(msg.amount);
    if (amount !== undefined && !Number.isFinite(amount)) {
      client.send('error', { msg: '金额不合法。' });
      return;
    }

    this.act(seat, { type, amount });
  }

  /** 所有行动的唯一入口：人类、机器人、托管、超时都走这里 */
  private act(seat: number, action: Action): void {
    const st = this.g.state;
    if (!st || st.phase === 'handover') return;
    const la = legalActions(st, seat);
    if (!la) return;

    try {
      applyAction(st, seat, action);
    } catch (e) {
      const client = this.g.clients[seat];
      if (client) client.send('error', { msg: (e as Error).message });
      return;
    }

    this.g.emit({
      type: 'action',
      seat,
      kind: action.type,
      amount: action.type === 'raise' || action.type === 'allin' ? st.seats[seat].bet : la.toCall,
    });
    if (st.board.length !== this.lastBoardLen) {
      this.lastBoardLen = st.board.length;
      this.g.emit({ type: 'street', board: st.board.length });
    }

    // applyAction 是原地改状态的，TS 看不到函数内部会把 phase 推到 'handover'
    // （前面已经收窄成非 handover），这里显式放宽类型再比较，不改运行时行为。
    if ((st.phase as Phase) === 'handover') {
      this.finishHand();
      return;
    }
    this.pushAll();
    this.scheduleTurn();
  }

  private autoAct(seat: number): void {
    const st = this.g.state;
    if (!st || st.currentSeat !== seat || st.phase === 'handover') return;
    const la = legalActions(st, seat);
    if (!la) return;
    const debt = st.currentBet - st.seats[seat].bet;
    // 能免费看牌就过牌，要掏钱就弃牌 —— 托管不做任何"聪明"的判断
    const action: Action = la.canCheck ? { type: 'check' } : { type: 'fold' };
    if (debt > 0) st.log.push(`${st.seats[seat].name} 超时，自动弃牌`);
    else st.log.push(`${st.seats[seat].name} 超时，自动过牌`);
    this.act(seat, action);
  }

  private botAct(seat: number): void {
    const st = this.g.state;
    if (!st || st.currentSeat !== seat || st.phase === 'handover') return;
    // 座位已经空了（人走了）→ 只过牌/弃牌，绝不让机器人替他把这手牌打下去
    if (this.g.clients[seat] === null && !this.g.bots[seat]) {
      this.autoAct(seat);
      return;
    }
    const action = decideBot(st, seat);
    if (!action) {
      this.autoAct(seat);
      return;
    }
    this.act(seat, action);
  }

  /**
   * 给"当前该行动的人"挂定时器：
   *  - 有客户端 → 30 秒思考时间
   *  - AI 座位 → 0.9 秒
   *  - 人类但断线 → 3 秒托管
   */
  private scheduleTurn(): void {
    if (this.actionTimer) clearTimeout(this.actionTimer);
    if (this.botTimer) clearTimeout(this.botTimer);
    this.actionTimer = this.botTimer = null;

    const st = this.g.state;
    if (!st || st.phase === 'handover') return;
    const seat = st.currentSeat;
    if (seat < 0) return;

    if (this.g.clients[seat]) {
      this.actionTimer = setTimeout(() => {
        this.actionTimer = null;
        this.autoAct(seat);
      }, ACTION_SEC * 1000);
      return;
    }
    const delay = this.g.bots[seat] ? AI_DELAY_MS : TAKEOVER_DELAY_MS;
    this.botTimer = setTimeout(() => {
      this.botTimer = null;
      this.botAct(seat);
    }, delay);
  }

  // ── 一手牌的生命周期 ─────────────────────────────────

  private startHand(): void {
    if (this.nextHandTimer) {
      clearTimeout(this.nextHandTimer);
      this.nextHandTimer = null;
    }
    this.g.nextHandAt = null;

    // 只把"这桌的座位数"范围内的座位交给规则引擎：改小人数后，
    // 数组尾巴上的残留座位不进牌局，也不会出现在按钮位顺延里
    const names = this.g.seatNames.slice(0, this.g.seatCount);
    const stacks = names.map((_n, i) => (this.g.occupied(i) ? this.g.stacks[i] : 0));
    const players = stacks.filter((s) => s > 0).length;
    if (players < 2) {
      this.g.phase = 'waiting';
      this.g.state?.log.push('人数不足，等更多玩家');
      this.pushAll();
      return;
    }

    // 按钮位顺延到下一个有筹码的人
    const seed = Math.floor(Math.random() * 2 ** 31);
    this.g.handNo += 1;
    const st = createHand({
      names,
      stacks,
      button: this.g.button,
      seed,
      rules: toRuleSet(this.g.rules),
      handNo: this.g.handNo,
    });

    this.g.state = st;
    this.g.phase = 'ingame';
    this.g.handStartStacks = stacks.map((s) => s);
    this.g.handDelta = new Array(this.g.seatNames.length).fill(0);
    this.g.roundUsers = this.g.seatUsers.map((u) => (u ? { ...u } : null));
    this.g.roundBots = [...this.g.bots];
    this.g.button = st.button;
    this.lastBoardLen = 0;

    this.pushAll();
    this.scheduleTurn();
  }

  private finishHand(): void {
    const st = this.g.state;
    if (!st) return;

    // 筹码回写（离开的座位不带筹码走）
    for (let s = 0; s < this.g.seatCount; s++) {
      if (!this.g.occupied(s)) {
        this.g.stacks[s] = 0;
        continue;
      }
      this.g.stacks[s] = st.seats[s].stack;
      this.g.handDelta[s] = st.seats[s].stack - this.g.handStartStacks[s];
    }

    this.g.emit({
      type: 'handover',
      amount: potOf(st),
    });
    this.persistHand();

    // 破产自动补码：这是记分制的娱乐局，不想让一个人被抬走
    const rebuyNote: string[] = [];
    for (let s = 0; s < this.g.seatCount; s++) {
      if (!this.g.occupied(s)) continue;
      if (this.g.stacks[s] <= 0) {
        this.g.stacks[s] = this.g.rules.startingStack;
        rebuyNote.push(this.g.seatNames[s]);
      }
    }
    if (rebuyNote.length) st.log.push(`${rebuyNote.join('、')} 筹码见底，自动补码 ${this.g.rules.startingStack}`);

    // 下一手：等一会儿，让摊牌看得清；房主也可以点"立即开始"
    this.g.nextHandAt = Date.now() + NEXT_HAND_MS;
    this.nextHandTimer = setTimeout(() => {
      this.nextHandTimer = null;
      this.g.phase = 'waiting';
      this.startHand();
    }, NEXT_HAND_MS);

    this.pushAll();
  }

  /**
   * 结算入库：一手的战绩写到 hands + user_stats（同一事务）。
   * 有 AI 参与的局只记历史不记生涯分。写库失败不影响牌局继续。
   */
  private persistHand(): void {
    const st = this.g.state;
    if (!st) return;
    const showdownSeats = new Set((st.result?.showdown ?? []).map((e) => e.seat));
    const rows: HandResultInput[] = [];

    for (let seat = 0; seat < this.g.seatCount; seat++) {
      const user = this.g.roundUsers[seat];
      if (!user) continue;
      rows.push({
        roomCode: this.g.roomCode,
        handNo: st.handNo,
        userId: user.id,
        seat,
        delta: this.g.handDelta[seat],
        won: st.seats[seat].won,
        showdown: showdownSeats.has(seat),
      });
    }
    if (rows.length === 0) return;

    const practice = this.g.roundHasAi();
    try {
      const careers = recordHand(rows, practice);
      for (let seat = 0; seat < this.g.seatCount; seat++) {
        const user = this.g.roundUsers[seat];
        if (!user) continue;
        const career = careers.get(user.id);
        if (career !== undefined) {
          user.career = career;
          if (this.g.seatUsers[seat]?.id === user.id) this.g.seatUsers[seat]!.career = career;
        }
      }
    } catch (e) {
      console.error('[room] 战绩写库失败', this.g.roomCode, e);
    }
  }

  // ── 下发 ─────────────────────────────────────────────

  private pushAll(): void {
    for (let seat = 0; seat < this.g.seatCount; seat++) {
      const client = this.g.clients[seat];
      if (!client) continue;
      const view: View = buildView(this.g, seat);
      client.send('view', view);
    }
  }
}

function randomCode(): string {
  let out = '';
  for (let i = 0; i < 6; i++) out += Math.floor(Math.random() * 10);
  return out;
}
