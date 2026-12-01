import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import type { Card } from '@texas/rules';
import { SUIT_CHAR, PHASE_LABEL, PHASE_SHORT, isRed, rankText } from './view.ts';
import type { SeatView, View } from './view.ts';
import { isMuted, setMuted, sfx } from './sound.ts';
import { RulesCard } from './RulesCard.tsx';

// 座位数不再写死：桌上一共几个座位一律从 view.seats.length 现取（2~6 由房规决定）
const MIN_SEATS = 2;
const MAX_SEATS = 6;

// ── 聊天 ────────────────────────────────────────────────
// 服务端 handleChat 把消息写进 state.log，格式固定为 "💬 名字: 文本"
// （见 packages/server/src/room.ts），前端只负责把这种行挑出来显示。
const CHAT_PREFIX = '💬';
/** 与服务端 slice(0, 120) 保持一致 */
const CHAT_MAX_LEN = 120;
/** eventLog 只有最近 14 行，聊天自己留一份更长的记录 */
const CHAT_KEEP = 80;

interface ChatLine {
  /** 服务端原文，用来跨帧对齐（判断哪几行是新的） */
  raw: string;
  name: string;
  text: string;
  /** 是不是自己发的 */
  mine: boolean;
}

function toChatLine(raw: string, myName: string): ChatLine {
  const body = raw.slice(CHAT_PREFIX.length).trim();
  const cut = body.indexOf(': ');
  // 名字里通常没有 ": "，解析不到就整行当正文，宁可不加粗也不要吞字
  const name = cut > 0 ? body.slice(0, cut) : '';
  const text = cut > 0 ? body.slice(cut + 2) : body;
  return { raw, name, text, mine: name !== '' && name === myName };
}

/**
 * 把服务端这次给的聊天行并进本地记录：找旧记录尾巴与新窗口头部的最长重叠，
 * 只追加真正新增的部分。对不上（刚进房 / 重连后窗口整体换了）就以本次为准。
 */
function mergeChat(prev: ChatLine[], next: ChatLine[], keep: number): ChatLine[] {
  if (next.length === 0) return prev;
  if (prev.length === 0) return next.slice(-keep);
  const max = Math.min(prev.length, next.length);
  for (let n = max; n > 0; n--) {
    let same = true;
    for (let i = 0; i < n; i++) {
      if (prev[prev.length - n + i].raw !== next[i].raw) {
        same = false;
        break;
      }
    }
    if (!same) continue;
    // 全都在旧记录里：没有新消息，返回原数组避免无谓重渲染
    if (n === next.length) return prev;
    return [...prev, ...next.slice(n)].slice(-keep);
  }
  return next.slice(-keep);
}

/**
 * 座位在椭圆上的位置：rel 0 = 我（底部），顺时针。
 *
 * `total` 是这桌实际有几个座位（2~6，由房规决定），不是恒定的 6：
 * 2 人桌就是我在下、对手在正上方；3 人桌是匀分三个角。
 * 半径也跟着收一点 —— 人少时座位更大更松，人多了往外撑。
 *
 * 横向必须 clamp：半径为 44% 时，4 人桌的左右两家正好落在 6% / 94%，
 * 在 375px 的小屏上座位会被推出视口（实测座位左边缘到 -9px）。
 * 上下是 37%，窄屏上也还留得住，所以只夹水平方向。
 * `--seat-half` 由 CSS 按断点给（座位宽度的一半），别在这里写死像素。
 */
function seatPos(rel: number, total: number): CSSProperties {
  const angle = Math.PI / 2 + (rel * 2 * Math.PI) / Math.max(total, 1);
  const x = 50 + 44 * Math.cos(angle);
  return {
    left: `clamp(calc(var(--seat-half) + 6px), ${x}%, calc(100% - var(--seat-half) - 6px))`,
    top: `${50 + 37 * Math.sin(angle)}%`,
  };
}

function PCard({
  card,
  small,
  dim,
  back,
  delay,
}: {
  card?: Card;
  small?: boolean;
  dim?: boolean;
  back?: boolean;
  delay?: number;
}): ReactElement {
  const cls = `pcard${small ? ' small' : ''}${dim ? ' dim' : ''}${back ? ' back' : ''}`;
  if (back || !card) {
    return (
      <div className={cls} style={delay !== undefined ? { animationDelay: `${delay}ms` } : undefined}>
        <span className="card-back-mark">♠</span>
      </div>
    );
  }
  return (
    <div
      className={cls}
      data-red={isRed(card.s)}
      style={delay !== undefined ? { animationDelay: `${delay}ms` } : undefined}
    >
      <span className="pcard-t">{rankText(card.r)}</span>
      <span className="pcard-s">{SUIT_CHAR[card.s]}</span>
    </div>
  );
}

export function Table({
  view,
  toast,
  connError,
  send,
  onLeave,
  flash,
}: {
  view: View;
  toast: string;
  connError: string;
  send: (t: string, p?: Record<string, unknown>) => void;
  onLeave: () => void;
  flash: (m: string) => void;
}): ReactElement {
  const [raiseOpen, setRaiseOpen] = useState(false);
  const [raiseTo, setRaiseTo] = useState(0);
  const [logOpen, setLogOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [mute, setMute] = useState(isMuted());
  const [bubble, setBubble] = useState<{ id: number; text: string; kind: string } | null>(null);
  /** 倒计时的本地时钟：服务端只给一个数字，得自己走秒 */
  const [tick, setTick] = useState(0);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatText, setChatText] = useState('');
  const [chatLines, setChatLines] = useState<ChatLine[]>([]);
  const [chatUnread, setChatUnread] = useState(0);
  const bubbleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seenSeq = useRef(-1);
  /** 聊天列表容器：新消息进来要贴底 */
  const chatListRef = useRef<HTMLDivElement | null>(null);
  const chatInputRef = useRef<HTMLInputElement | null>(null);

  const me = view.seats[view.you];
  const legal = view.legal;
  const myTurn = !!legal?.isTurn && view.phase !== 'handover';
  const toCall = legal?.toCall ?? 0;
  /** 房主在等开局时能改房规（服务端还会校验"房主 + 不在牌局中"） */
  const canEditRules = view.isHost;

  const opponents = useMemo(() => {
    // 座位总数由服务端下发（2~6），不是编译期常量 —— 2 人桌就只有一个对手
    const total = Math.max(view.seats.length, 1);
    return view.seats
      .filter((s) => s.seat !== view.you)
      .map((s) => ({ s, rel: (s.seat - view.you + total) % total }))
      .sort((a, b) => a.rel - b.rel);
  }, [view.seats, view.you]);

  // 换手 / 换人行动时收起加注面板
  useEffect(() => {
    setRaiseOpen(false);
  }, [view.handNo, view.turn, view.phase]);

  // 手牌结束后"下一手 N 秒"要真的在走（服务端只推一次数字）
  useEffect(() => {
    setTick(0);
    if (view.phase !== 'handover') return;
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [view.phase, view.handNo]);

  const showBubble = (text: string, kind: string): void => {
    if (bubbleTimer.current) clearTimeout(bubbleTimer.current);
    setBubble({ id: Date.now(), text, kind });
    bubbleTimer.current = setTimeout(() => setBubble(null), 1200);
  };
  useEffect(
    () => () => {
      if (bubbleTimer.current) clearTimeout(bubbleTimer.current);
    },
    [],
  );

  /**
   * 消费服务端的公开动作流水，放音效。
   * seenSeq === -1 时只对齐游标不播放 —— 刷新/重连后不会把历史动作重播一遍。
   */
  useEffect(() => {
    const evts = view.events ?? [];
    const last = evts.length ? evts[evts.length - 1].seq : undefined;
    if (last === undefined) return;
    if (seenSeq.current === -1) {
      seenSeq.current = last;
      return;
    }
    const fresh = evts.filter((e) => e.seq > seenSeq.current);
    seenSeq.current = last;
    for (const e of fresh) {
      const who = e.seat === undefined ? '' : (view.seats[e.seat]?.name ?? '');
      if (e.type === 'street') {
        sfx('deal');
      } else if (e.type === 'handover') {
        sfx((view.handDelta ?? 0) >= 0 ? 'win' : 'lose');
      } else if (e.kind === 'fold') {
        sfx('fold');
        showBubble(`${who} 弃牌`, 'fold');
      } else if (e.kind === 'check') {
        sfx('check');
        showBubble(`${who} 过牌`, 'check');
      } else if (e.kind === 'call') {
        sfx('chip');
        showBubble(`${who} 跟注`, 'chip');
      } else if (e.kind === 'raise') {
        sfx('raise');
        showBubble(`${who} 加注`, 'raise');
      } else if (e.kind === 'allin') {
        sfx('allin');
        showBubble(`${who} 全下！`, 'allin');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.events]);

  // 轮到我：极轻的一声"嗒"，听着不烦但能把注意力拉回来
  const prevTurn = useRef<number | null>(null);
  useEffect(() => {
    if (myTurn && prevTurn.current !== view.you) sfx('turn');
    prevTurn.current = view.turn;
  }, [myTurn, view.turn, view.you]);

  // ── 聊天 ──────────────────────────────────────────────
  /** 抽屉开没开。用 ref 给回调读，免得把它塞进事件订阅的依赖里 */
  const chatOpenRef = useRef(false);
  useEffect(() => {
    chatOpenRef.current = chatOpen;
  }, [chatOpen]);

  // eventLog 只有最近 14 行：每帧挑出 💬 行并进本地更长的记录
  useEffect(() => {
    const rows = (view.eventLog ?? []).filter((l) => l.startsWith(CHAT_PREFIX));
    if (rows.length === 0) return;
    const mine = view.seats[view.you]?.name ?? '';
    setChatLines((prev) => mergeChat(prev, rows.map((l) => toChatLine(l, mine)), CHAT_KEEP));
  }, [view.eventLog, view.seats, view.you]);

  // 抽屉关着时来了新消息就记未读，按钮上冒个小圆点
  const chatSeen = useRef(-1);
  useEffect(() => {
    // 首帧是历史记录（进房/重连），不算未读
    if (chatSeen.current < 0) {
      chatSeen.current = chatLines.length;
      return;
    }
    const added = chatLines.length - chatSeen.current;
    chatSeen.current = chatLines.length;
    if (added > 0 && !chatOpenRef.current) setChatUnread((n) => n + added);
  }, [chatLines.length]);

  // 打开抽屉：贴到最新一条，并把光标放进输入框
  useLayoutEffect(() => {
    if (!chatOpen) return;
    const el = chatListRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    chatInputRef.current?.focus();
    setChatUnread(0);
  }, [chatOpen]);

  // 有消息就继续贴底（抽屉不高，列表也就一屏，直接跟随最新一条）
  useLayoutEffect(() => {
    if (!chatOpen) return;
    const el = chatListRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatOpen, chatLines.length]);

  // Esc 关抽屉（只在我们自己的抽屉开着时接管，不影响别处）
  useEffect(() => {
    if (!chatOpen) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setChatOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [chatOpen]);

  const sendChat = (): void => {
    // 服务端也会截断，这里先截一次，免得输入框里留着发不出去的字
    const text = chatText.trim().slice(0, CHAT_MAX_LEN);
    if (!text) return;
    send('chat', { text });
    setChatText('');
    chatInputRef.current?.focus();
  };

  const minRaiseTo = legal?.minRaiseTo ?? view.blinds.bb * 2;
  const maxRaiseTo = legal?.maxRaiseTo ?? 0;

  const openRaise = (): void => {
    const base = Math.min(maxRaiseTo, Math.max(minRaiseTo, view.pot + view.blinds.bb));
    setRaiseTo(Math.round(base / view.blinds.bb) * view.blinds.bb || minRaiseTo);
    // 两个都是底部抽屉，同时开只会互相盖住
    setChatOpen(false);
    setRaiseOpen(true);
  };

  const clampRaise = (v: number): number => {
    const stepped = Math.round(v / view.blinds.bb) * view.blinds.bb;
    return Math.max(minRaiseTo, Math.min(maxRaiseTo, stepped));
  };

  const doRaise = (): void => {
    if (raiseTo >= maxRaiseTo) {
      send('action', { type: 'allin' });
      setRaiseOpen(false);
      return;
    }
    send('action', { type: 'raise', amount: raiseTo });
    setRaiseOpen(false);
  };

  const act = (type: string, amount?: number): void => {
    if (!legal) return;
    if (type === 'allin') {
      send('action', { type: 'allin' });
      return;
    }
    send('action', amount === undefined ? { type } : { type, amount });
  };

  const phaseLabel = view.phase === 'waiting' ? '等待开局' : `第 ${view.handNo} 手 · ${PHASE_LABEL[view.phase]}`;
  const winners = new Set((view.result?.awards ?? []).map((a) => a.seat));
  /** 本轮所有人已经推进池里的筹码（不含之前几条街的） */
  const streetBets = view.seats.reduce((n, s) => n + s.bet, 0);

  return (
    <div className={`table${chatOpen ? ' chat-on' : ''}`}>
      <header className="bar">
        <span className="roomcode">
          房号 <b>{view.roomCode}</b>
        </span>
        <span className="round">{phaseLabel}</span>
        <span className="bar-acts">
          <button
            className="ghost chat-btn"
            title="聊天"
            aria-expanded={chatOpen}
            onClick={() => {
              // 两个都是贴底抽屉，开这个就把加注面板收掉
              const next = !chatOpen;
              if (next) setRaiseOpen(false);
              setChatOpen(next);
            }}
          >
            聊天
            {chatUnread > 0 && <i className="chat-dot">{chatUnread > 9 ? '9+' : chatUnread}</i>}
          </button>
          <button className="ghost" onClick={() => setRulesOpen(true)}>
            规则
          </button>
          <button
            className="ghost"
            title={mute ? '打开音效' : '静音'}
            onClick={() => {
              const next = !mute;
              setMute(next);
              setMuted(next);
              if (!next) sfx('turn');
            }}
          >
            <span className={mute ? 'sound-off' : 'sound-on'}>♪</span>
          </button>
          <button className="ghost" onClick={() => setLogOpen((o) => !o)}>
            记录
          </button>
          <button className="ghost" onClick={onLeave}>
            离开
          </button>
        </span>
      </header>

      {connError && <div className="banner">{connError}</div>}
      {toast && <div className="banner toast">{toast}</div>}

      <section className="felt">
        <div className="felt-inner">
          <div className="pot-box">
            <span className="pot-label">{view.handNo > 0 ? `第 ${view.handNo} 手 · 底池` : '底池'}</span>
            <b className="pot-amount">{view.pot}</b>
            <span className="phase-chip">{PHASE_SHORT[view.phase]}</span>
          </div>

          <div className="board">
            {Array.from({ length: 5 }, (_v, i) => {
              const c = view.board[i];
              return c ? (
                <PCard key={`${c.s}${c.r}`} card={c} delay={i * 60} />
              ) : (
                <div key={`slot${i}`} className="pcard slot" />
              );
            })}
          </div>

          {streetBets > 0 && view.phase !== 'handover' && (
            <div className="chip-pile">
              <span className="chips">
                <i />
                <i />
                <i />
              </span>
              <b>{streetBets}</b>
            </div>
          )}

          {bubble && (
            <div key={bubble.id} className={`bubble ${bubble.kind}`}>
              {bubble.text}
            </div>
          )}

          {opponents.map(({ s, rel }) => (
            <SeatBox
              key={s.seat}
              s={s}
              rel={rel}
              style={seatPos(rel, view.seats.length)}
              isButton={view.button === s.seat}
              isWinner={winners.has(s.seat)}
            />
          ))}

          {/* 自己的座位也摆在桌上：下注筹码得有个地方显示，牌桌才是完整的 */}
          <SeatBox
            s={me}
            rel={0}
            hero
            style={{ left: '50%', top: '87%' }}
            isButton={view.button === view.you}
            isWinner={winners.has(view.you)}
          />
        </div>
      </section>

      {view.phase === 'handover' && view.result && (
        <div className="result-strip">
          {view.result.awards.length === 0 && <span className="dim">{view.result.reason}</span>}
          {view.result.awards.map((a) => (
            <span key={a.seat} className="award">
              <b>{view.seats[a.seat]?.name}</b> 赢 <b className="gold">{a.amount}</b>
              {a.label && <em>{a.label}</em>}
            </span>
          ))}
        </div>
      )}

      <section className="hud">
        <div className="hud-row">
          <span className="me-name">
            {me.name}
            {view.button === view.you && <em className="dealer-tag">D</em>}
            {me.folded && <em className="tag fold">已弃牌</em>}
            {me.allIn && <em className="tag allin">全下</em>}
          </span>
          <span className="stack">
            <b>{me.stack}</b>
            {me.career !== null && <em className="career">生涯 {me.career >= 0 ? '+' : ''}{me.career}</em>}
          </span>
        </div>

        <div className={`my-hand${me.folded ? ' folded' : ''}`}>
          {view.yourHole.length > 0 ? (
            view.yourHole.map((c, i) => (
              <PCard key={`${c.s}${c.r}`} card={c} delay={i * 80} dim={me.folded} />
            ))
          ) : (
            <>
              <PCard back />
              <PCard back />
            </>
          )}
          {view.phase === 'handover' && view.handDelta !== null && (
            <span className={`hand-delta ${view.handDelta >= 0 ? 'plus' : 'minus'}`}>
              {view.handDelta > 0 ? `+${view.handDelta}` : view.handDelta === 0 ? '±0' : view.handDelta}
            </span>
          )}
        </div>

        {view.phase !== 'handover' && (
          <div className="hud-tip">
            {myTurn
              ? legal?.canCheck
                ? '轮到你 · 可以过牌或下注'
                : `轮到你 · 需跟注 ${toCall}`
              : view.turn !== null && view.turn >= 0
                ? `等待 ${view.seats[view.turn]?.name ?? ''} 行动…`
                : '发牌中…'}
          </div>
        )}

        {view.phase === 'handover' && view.nextInMs !== null && (
          <div className="hud-tip dim" data-tick={tick}>
            下一手 {Math.max(0, Math.ceil(view.nextInMs / 1000) - tick)} 秒后开始
          </div>
        )}

        <div className="actions">
          <button onClick={() => act('fold')} disabled={!myTurn} className="fold-btn">
            弃牌
          </button>
          {!legal ? (
            <button disabled>等待</button>
          ) : legal.canCheck ? (
            <button onClick={() => act('check')} disabled={!myTurn}>
              过牌
            </button>
          ) : (
            <button onClick={() => act('call')} disabled={!myTurn || !legal.canCall}>
              {legal.allInCall ? `全下跟注 ${toCall}` : `跟注 ${toCall}`}
            </button>
          )}
          <button
            className="primary"
            onClick={legal?.allInOnly ? () => act('allin') : openRaise}
            disabled={!myTurn || !legal?.canRaise}
          >
            {legal?.allInOnly ? `全下 ${maxRaiseTo}` : '加注'}
          </button>
        </div>

        {raiseOpen && legal && (
          <div className="raise-box">
            <div className="raise-head">
              加注到 <b>{raiseTo}</b>
              <span className="dim">
                （{minRaiseTo} – {maxRaiseTo}）
              </span>
            </div>
            <input
              type="range"
              min={minRaiseTo}
              max={maxRaiseTo}
              step={view.blinds.bb}
              value={Math.min(raiseTo, maxRaiseTo)}
              onChange={(e) => setRaiseTo(Number(e.target.value))}
            />
            <div className="raise-presets">
              <button onClick={() => setRaiseTo(minRaiseTo)}>最小</button>
              <button onClick={() => setRaiseTo(clampRaise(view.pot * 0.5 + (legal.toCall || 0)))}>½ 池</button>
              <button onClick={() => setRaiseTo(clampRaise(view.pot + legal.toCall))}>一池</button>
              <button onClick={() => setRaiseTo(maxRaiseTo)}>全下</button>
            </div>
            <div className="raise-actions">
              <button onClick={() => setRaiseOpen(false)}>取消</button>
              <button className="primary" onClick={doRaise}>
                {raiseTo >= maxRaiseTo ? '全下' : `加注 ${raiseTo}`}
              </button>
            </div>
          </div>
        )}
      </section>

      {view.phase === 'waiting' && (
        <div className="modal">
          <div className="modal-box">
            <h3>{view.emptySeats > 0 ? `还差 ${view.emptySeats} 个座位` : '人齐了'}</h3>
            <p className="dim">
              已到 {view.seats.length - view.emptySeats}/{view.seats.length}：
              {view.seats
                .filter((s) => s.name !== '空位')
                .map((s) => s.name)
                .join('、')}
            </p>
            <p className="dim">房规：{view.rules.summary}</p>

            {canEditRules && (
              <>
                <span className="dim">盲注</span>
                <div className="seg">
                  {['10/20', '25/50', '50/100', '100/200'].map((lv) => (
                    <button
                      key={lv}
                      className={view.rules.blindLevel === lv ? 'on' : ''}
                      onClick={() => send('setRules', { rules: { blindLevel: lv, seatCount: view.seats.length } })}
                    >
                      {lv}
                    </button>
                  ))}
                </div>

                <span className="dim">人数</span>
                <div className="seg">
                  {Array.from({ length: MAX_SEATS - MIN_SEATS + 1 }, (_v, i) => MIN_SEATS + i).map((n) => (
                    <button
                      key={n}
                      className={view.seats.length === n ? 'on' : ''}
                      onClick={() => send('setRules', { rules: { blindLevel: view.rules.blindLevel, seatCount: n } })}
                    >
                      {n} 人
                    </button>
                  ))}
                </div>
                <p className="dim">
                  {view.handNo > 0
                    ? '盲注已锁定（开打后不改），人数还能改；改小会请走上一位的玩家。'
                    : '房主可以调盲注和人数，改完大家照常准备。'}
                </p>
              </>
            )}

            {view.emptySeats === 0 ? (
              <button className="primary" onClick={() => send('ready', { ready: !me.ready })}>
                {me.ready ? '取消准备' : '准备开局'}
              </button>
            ) : view.aiFill ? (
              view.isHost ? (
                <>
                  <button className="primary" onClick={() => send('fillAi')}>
                    AI 补位开局（补 {view.emptySeats} 个）
                  </button>
                  <p className="dim">也可以继续等人，人来齐了点"准备"正常开。</p>
                </>
              ) : (
                <p className="dim">等房主决定是否叫 AI 补位，或继续等人。</p>
              )
            ) : (
              <p className="dim">这个房间没开 AI 补位，只能等人。</p>
            )}

            <p className="hint">房号 {view.roomCode} · 发给朋友就能进</p>
          </div>
        </div>
      )}

      {rulesOpen && (
        <div className="modal" onClick={() => setRulesOpen(false)}>
          <div className="modal-box rule-modal" onClick={(e) => e.stopPropagation()}>
            <h3>规则速查</h3>
            <RulesCard />
            <button className="primary" onClick={() => setRulesOpen(false)}>
              知道了
            </button>
          </div>
        </div>
      )}

      {logOpen && (
        <div className="log" onClick={() => setLogOpen(false)}>
          {view.eventLog.map((l, i) => (
            <div key={i}>{l}</div>
          ))}
        </div>
      )}

      {/*
        聊天抽屉：和加注面板一样是 fixed 底部抽屉，不进文档流。
        打开时给 .table 加 chat-on，把底部腾出等高的空档 —— 否则小屏上
        抽屉会盖住自己的手牌和行动按钮。
      */}
      {chatOpen && (
        <div className="chat-drawer" role="dialog" aria-label="聊天">
          <div className="chat-head">
            <b>聊天</b>
            <span className="chat-tip dim">Enter 发送 · Esc 关闭</span>
            <button className="ghost tiny chat-close" onClick={() => setChatOpen(false)}>
              收起
            </button>
          </div>

          <div className="chat-list" ref={chatListRef}>
            {chatLines.length === 0 ? (
              <p className="chat-empty dim">还没有人说话，打个招呼吧。</p>
            ) : (
              chatLines.map((l, i) => (
                <div className={`chat-line${l.mine ? ' mine' : ''}`} key={`${i}-${l.raw}`}>
                  {l.name !== '' ? (
                    <b className="chat-name">{l.name}</b>
                  ) : (
                    <span className="chat-mark" aria-hidden="true">
                      {CHAT_PREFIX}
                    </span>
                  )}
                  <span className="chat-text">{l.text}</span>
                </div>
              ))
            )}
          </div>

          <div className="chat-input-row">
            <input
              ref={chatInputRef}
              className="chat-input"
              type="text"
              value={chatText}
              maxLength={CHAT_MAX_LEN}
              placeholder="说点什么…"
              aria-label="聊天内容"
              onChange={(e) => setChatText(e.target.value.slice(0, CHAT_MAX_LEN))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  sendChat();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setChatOpen(false);
                }
              }}
            />
            <span className="chat-count">{chatText.length}/120</span>
            <button className="primary chat-send" onClick={sendChat} disabled={chatText.trim() === ''}>
              发送
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function SeatBox({
  s,
  rel,
  style,
  isButton,
  isWinner,
  hero,
}: {
  s: SeatView;
  rel: number;
  style: CSSProperties;
  isButton: boolean;
  isWinner: boolean;
  /** 自己的座位：手牌在下方大图里显示，这里不再画 */
  hero?: boolean;
}): ReactElement {
  const empty = s.name === '空位';
  return (
    <div
      className={[
        'seat',
        hero ? 'hero' : '',
        s.isTurn ? 'turn' : '',
        empty ? 'empty' : '',
        s.folded ? 'folded' : '',
        s.allIn ? 'allin' : '',
        isWinner ? 'winner' : '',
        !s.connected && !empty ? 'off' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={style}
      data-rel={rel}
    >
      {!hero && !s.folded && (
        <div className="seat-cards">
          {s.hole ? (
            s.hole.map((c) => <PCard key={`${c.s}${c.r}`} card={c} small />)
          ) : empty ? null : (
            <>
              <PCard back small />
              <PCard back small />
            </>
          )}
        </div>
      )}

      <div className="seat-plate">
        <b className="seat-name">
          {isButton && <span className="dealer">D</span>}
          {s.name}
        </b>
        {empty ? (
          <span className="seat-stack dim">等待加入</span>
        ) : (
          <span className="seat-stack">{s.folded ? '—' : s.stack}</span>
        )}
        <div className="seat-meta">
          {s.bot && <span className="bot-tag">AI</span>}
          {s.hole && s.handLabel && <span className="hand-tag">{s.handLabel}</span>}
          {/* 盲注的金额已经由下注筹码显示，这里不重复 */}
          {s.lastAction && !empty && !/盲/.test(s.lastAction) && (
            <span className="last-act">{s.lastAction}</span>
          )}
          {!s.connected && !empty && <span className="off-tag">断线</span>}
          {s.won > 0 && <span className="won-tag">+{s.won}</span>}
        </div>
      </div>

      {s.bet > 0 && <div className="bet-chip">{s.bet}</div>}
    </div>
  );
}
