import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { Client } from 'colyseus.js';
import type { Room } from 'colyseus.js';
import type { View } from './view.ts';
import { Auth } from './Auth.tsx';
import { Table } from './Table.tsx';
import { Stats } from './Stats.tsx';
import { RulesCard } from './RulesCard.tsx';
import { api } from './api.ts';
import type { Me, PresenceRow } from './api.ts';

// ── 连接 ────────────────────────────────────────────────

function endpoint(): string {
  const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
  const host = location.port === '5173' ? `${location.hostname}:3000` : location.host;
  return `${proto}${host}`;
}

const stored = <T,>(k: string, def: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v === null ? def : (JSON.parse(v) as T);
  } catch {
    return def;
  }
};

/** 重连凭证放 sessionStorage：同一标签页刷新能回来，关掉标签页则失效 */
const TOKEN_KEY = 'texas.rtok';
const LEFT_AT_KEY = 'texas.leftat';
/** 座位保留 60 秒，从断线那刻算；留 5 秒余量 */
const RECONNECT_WINDOW_MS = 55_000;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Colyseus 的错误码：座位确定没了，重试只会让服务端多刷几行 */
const GONE_CODES = new Set([4212, 4213, 4214]);
const isGone = (e: unknown): boolean => GONE_CODES.has((e as { code?: number })?.code ?? 0);

const LEVELS = ['10/20', '25/50', '50/100', '100/200'];
/** 座位数可选范围：2 人（单挑）到 6 人满桌 */
const SEAT_CHOICES = [2, 3, 4, 5, 6];

export function App(): ReactElement {
  const [me, setMe] = useState<Me | null | undefined>(undefined);

  useEffect(() => {
    api
      .me()
      .then(setMe)
      .catch(() => setMe(null));
  }, []);

  if (me === undefined) {
    return (
      <div className="lobby">
        <div className="lobby-box">
          <p className="dim">载入中…</p>
        </div>
      </div>
    );
  }
  if (me === null) return <Auth onDone={setMe} />;
  return <Lobby me={me} onMe={setMe} />;
}

// ── 大厅 ────────────────────────────────────────────────

function Lobby({ me, onMe }: { me: Me; onMe: (m: Me | null) => void }): ReactElement {
  const [code, setCode] = useState(stored('texas.code', ''));
  const [view, setView] = useState<View | null>(null);
  const [toast, setToast] = useState('');
  const [connError, setConnError] = useState('');
  const [reconnecting, setReconnecting] = useState(false);
  const [aiFill, setAiFill] = useState(stored('texas.aifill', false));
  const [level, setLevel] = useState(stored('texas.level', '10/20'));
  const [seats, setSeats] = useState(stored('texas.seats', 6));
  const [showStats, setShowStats] = useState(false);
  const [online, setOnline] = useState<PresenceRow[] | null>(null);
  const roomRef = useRef<Room | null>(null);
  const restored = useRef(false);

  const flash = (msg: string): void => {
    setToast(msg);
    setTimeout(() => setToast(''), 3500);
  };

  /**
   * 在线列表：进大厅拉一次，之后每 15 秒一次。
   * 这个请求本身就是心跳 —— 服务端靠它判断"我还在大厅"。
   */
  useEffect(() => {
    let alive = true;
    const pull = (): void => {
      api
        .presence()
        .then((r) => {
          if (alive) setOnline(r.rows);
        })
        .catch(() => undefined);
    };
    pull();
    const timer = setInterval(pull, 15_000);
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') pull();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  useEffect(() => {
    localStorage.setItem('texas.aifill', JSON.stringify(aiFill));
  }, [aiFill]);

  useEffect(() => {
    localStorage.setItem('texas.level', JSON.stringify(level));
  }, [level]);

  useEffect(() => {
    localStorage.setItem('texas.seats', JSON.stringify(seats));
  }, [seats]);

  const bind = (room: Room): void => {
    roomRef.current = room;
    sessionStorage.setItem(TOKEN_KEY, room.reconnectionToken);
    room.onMessage('view', (v: View) => {
      setView(v);
      setConnError('');
    });
    room.onMessage('error', (e: { msg: string }) => flash(e.msg));
    room.onLeave((leaveCode: number) => {
      if (leaveCode === 1000) {
        sessionStorage.removeItem(TOKEN_KEY);
        return;
      }
      void autoReconnect(room);
    });
    room.onError(() => setConnError('连接出错，正在尝试重连…'));
  };

  /** 断线后自动重连：网络类错误退避重试；"座位确定没了"不再重试 */
  const autoReconnect = async (room: Room): Promise<void> => {
    setReconnecting(true);
    let gone = false;
    for (let i = 0; i < 6; i++) {
      await sleep(600 + i * 500);
      try {
        const room2 = await new Client(endpoint()).reconnect(room.reconnectionToken);
        bind(room2);
        setReconnecting(false);
        setConnError('');
        return;
      } catch (e) {
        if (isGone(e)) {
          gone = true;
          break;
        }
      }
    }
    setReconnecting(false);
    sessionStorage.removeItem(TOKEN_KEY);
    setView(null);
    setConnError(gone ? '座位已经收了（离开超过 60 秒），重新进房吧' : '断线太久，座位已经收了，重新进房吧');
  };

  // 刷新页面：如果这个标签页刚在牌桌上，直接把座位接回来
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    const tok = sessionStorage.getItem(TOKEN_KEY);
    if (!tok) return;
    const leftAt = Number(sessionStorage.getItem(LEFT_AT_KEY) ?? 0);
    if (leftAt > 0 && Date.now() - leftAt > RECONNECT_WINDOW_MS) {
      sessionStorage.removeItem(TOKEN_KEY);
      setConnError('上次那桌已经散了（离开超过 60 秒），重新进房吧');
      return;
    }
    void (async () => {
      try {
        const room = await new Client(endpoint()).reconnect(tok);
        bind(room);
      } catch {
        sessionStorage.removeItem(TOKEN_KEY);
        setConnError('上次那桌已经散了，重新进房吧');
      }
    })();
    // bind 是稳定引用，这里只跑一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 记下"页面要走"的时刻，供上面那个恢复逻辑判断窗口是否还开着
  useEffect(() => {
    const mark = (): void => {
      try {
        sessionStorage.setItem(LEFT_AT_KEY, String(Date.now()));
      } catch {
        /* 隐私模式下不可写，忽略 */
      }
    };
    const onHide = (): void => {
      if (document.visibilityState === 'hidden') mark();
    };
    window.addEventListener('pagehide', mark);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', mark);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, []);

  const connect = async (roomCode: string, opts: { solo?: boolean } = {}): Promise<void> => {
    setConnError('');
    try {
      const client = new Client(endpoint());
      const solo = opts.solo === true;
      // 登录态走 WS 握手携带的 httpOnly cookie，这里不需要（也不该）传 token
      const room = await client.joinOrCreate('texas', {
        code: roomCode,
        solo,
        aiFill: !solo && aiFill,
        rules: { blindLevel: level, seatCount: seats },
      });
      bind(room);
      localStorage.setItem('texas.code', JSON.stringify(roomCode));
      setCode(roomCode);
    } catch (e) {
      const err = e as Error & { code?: number };
      const unauth = err.code === 401 || /登录|unauthor/i.test(err.message ?? '');
      setConnError(
        unauth
          ? '登录态已失效，请刷新页面重新登录'
          : `连不上服务器（${err.code ?? '网络错误'}），确认服务已启动、地址正确（同 WiFi 用局域网 IP）`,
      );
      console.error('进房失败：', err.code, err.message);
    }
  };

  const randomCode = (): string => {
    let c = '';
    for (let i = 0; i < 6; i++) c += Math.floor(Math.random() * 10);
    return c;
  };

  const joinRoom = (): void => {
    const c = code.trim();
    if (!/^\d{6}$/.test(c)) {
      setConnError('房号是 6 位数字');
      return;
    }
    void connect(c);
  };

  const leave = (): void => {
    roomRef.current?.leave();
    roomRef.current = null;
    sessionStorage.removeItem(TOKEN_KEY);
    setView(null);
    api.me().then(onMe).catch(() => undefined);
  };

  const logout = async (): Promise<void> => {
    roomRef.current?.leave();
    roomRef.current = null;
    sessionStorage.removeItem(TOKEN_KEY);
    setView(null);
    try {
      await api.logout();
    } finally {
      onMe(null);
    }
  };

  const send = (type: string, payload: Record<string, unknown> = {}): void => {
    roomRef.current?.send(type, payload);
  };

  if (!view) {
    return (
      <div className="lobby">
        <div className="lobby-box">
          <h1 className="brand">
            <span className="suit red">♥</span>德州
          </h1>
          <p className="lobby-sub">2–6 人桌 · 无限注 · 边池自动结算</p>

          <div className="me-bar">
            <span className="me-name">{me.user.username}</span>
            <span className="me-career">
              生涯 <b className={me.stats.net >= 0 ? 'plus' : 'minus'}>{me.stats.net >= 0 ? '+' : ''}{me.stats.net}</b>
              <em>
                {me.stats.hands} 手 {me.stats.wins} 胜
              </em>
            </span>
            <button className="ghost" onClick={() => setShowStats(true)}>
              战绩
            </button>
            <button className="ghost" onClick={() => void logout()}>
              退出
            </button>
          </div>

          <div className="seg">
            {LEVELS.map((lv) => (
              <button key={lv} className={level === lv ? 'on' : ''} onClick={() => setLevel(lv)}>
                {lv}
              </button>
            ))}
          </div>
          <p className="hint">盲注级别 · 带入固定 100 个大盲</p>

          <div className="seg">
            {SEAT_CHOICES.map((n) => (
              <button key={n} className={seats === n ? 'on' : ''} onClick={() => setSeats(n)}>
                {n} 人
              </button>
            ))}
          </div>
          <p className="hint">座位数 · 房主开局前还能改</p>

          <button className="primary" onClick={() => void connect(randomCode())}>
            创建房间（联机）
          </button>
          <label className="opt-row">
            <input type="checkbox" checked={aiFill} onChange={(e) => setAiFill(e.target.checked)} />
            <span>人不够时让 AI 补位（有空位就能开打）</span>
          </label>

          <button onClick={() => void connect(randomCode(), { solo: true })}>单人练习 · 满桌 AI 对打</button>

          <div className="join-row">
            <input
              placeholder="6 位房号"
              inputMode="numeric"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            />
            <button onClick={joinRoom} disabled={code.length !== 6}>
              加入
            </button>
          </div>
          {reconnecting && <p className="hint">断线重连中…</p>}
          {connError && <p className="err">{connError}</p>}
          <p className="hint">练习局有人机参与，不计生涯净胜。</p>

          {online !== null && (
            <div className="online-box">
              <div className="online-head">
                <span>谁在线</span>
                <b>{online.length} 人</b>
              </div>
              <ul className="online-list">
                {online.map((u) => (
                  <li key={u.id} className={u.id === me.user.id ? 'me' : ''}>
                    <i className={u.status === 'playing' ? 'dot playing' : 'dot'} />
                    <span className="name">
                      {u.username || '（未知）'}
                      {u.id === me.user.id && <em>（你）</em>}
                    </span>
                    {u.status === 'playing' ? (
                      <>
                        <span className="where">打牌中 · {u.roomCode}</span>
                        {u.id !== me.user.id && (
                          <button className="ghost tiny" onClick={() => void connect(u.roomCode!)}>
                            加入
                          </button>
                        )}
                      </>
                    ) : (
                      <span className="where">在大厅</span>
                    )}
                  </li>
                ))}
              </ul>
              {online.length === 1 && <p className="hint">现在只有你在线上，喊一声吧。</p>}
            </div>
          )}

          <details className="lobby-rules">
            <summary>规则速查</summary>
            <RulesCard />
          </details>
        </div>
        {showStats && <Stats meName={me.user.username} onClose={() => setShowStats(false)} />}
      </div>
    );
  }

  return (
    <Table view={view} toast={toast} connError={connError} send={send} onLeave={leave} flash={flash} />
  );
}
