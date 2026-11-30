import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import type { Card } from '@texas/rules';
import { SUIT_CHAR, PHASE_LABEL, PHASE_SHORT, isRed, rankText } from './view.ts';
import type { SeatView, View } from './view.ts';
import { isMuted, setMuted, sfx } from './sound.ts';
import { RulesCard } from './RulesCard.tsx';

const SEATS = 6;

/** 座位在椭圆上的位置：rel 0 = 我（底部），顺时针 */
function seatPos(rel: number): CSSProperties {
  const angle = Math.PI / 2 + (rel * 2 * Math.PI) / SEATS;
  return {
    left: `${50 + 44 * Math.cos(angle)}%`,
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
  const bubbleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seenSeq = useRef(-1);

  const me = view.seats[view.you];
  const legal = view.legal;
  const myTurn = !!legal?.isTurn && view.phase !== 'handover';
  const toCall = legal?.toCall ?? 0;

  const opponents = useMemo(
    () =>
      view.seats
        .filter((s) => s.seat !== view.you)
        .map((s) => ({ s, rel: (s.seat - view.you + SEATS) % SEATS }))
        .sort((a, b) => a.rel - b.rel),
    [view.seats, view.you],
  );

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

  const minRaiseTo = legal?.minRaiseTo ?? view.blinds.bb * 2;
  const maxRaiseTo = legal?.maxRaiseTo ?? 0;

  const openRaise = (): void => {
    const base = Math.min(maxRaiseTo, Math.max(minRaiseTo, view.pot + view.blinds.bb));
    setRaiseTo(Math.round(base / view.blinds.bb) * view.blinds.bb || minRaiseTo);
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
    <div className="table">
      <header className="bar">
        <span className="roomcode">
          房号 <b>{view.roomCode}</b>
        </span>
        <span className="round">{phaseLabel}</span>
        <span className="bar-acts">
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
              style={seatPos(rel)}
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
              已到 {SEATS - view.emptySeats}/{SEATS}：
              {view.seats
                .filter((s) => s.name !== '空位')
                .map((s) => s.name)
                .join('、')}
            </p>
            <p className="dim">房规：{view.rules.summary}</p>

            {view.you === 0 && view.handNo === 0 && (
              <div className="seg">
                {['10/20', '25/50', '50/100', '100/200'].map((lv) => (
                  <button
                    key={lv}
                    className={view.rules.blindLevel === lv ? 'on' : ''}
                    onClick={() => send('setRules', { rules: { blindLevel: lv } })}
                  >
                    {lv}
                  </button>
                ))}
              </div>
            )}

            {view.emptySeats === 0 ? (
              <button className="primary" onClick={() => send('ready', { ready: !me.ready })}>
                {me.ready ? '取消准备' : '准备开局'}
              </button>
            ) : view.aiFill ? (
              view.you === 0 ? (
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
