import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { api } from './api.ts';
import type { Board, HandRow, Summary } from './api.ts';

const fmtTime = (sec: number): string => {
  const d = new Date(sec * 1000);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

export function Stats({ onClose, meName }: { onClose: () => void; meName: string }): ReactElement {
  const [tab, setTab] = useState<'me' | 'board'>('me');
  const [summary, setSummary] = useState<Summary | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [rows, setRows] = useState<HandRow[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    api.summary().then(setSummary).catch((e: Error) => setErr(e.message));
    api.leaderboard().then(setBoard).catch(() => undefined);
    api
      .history()
      .then((p) => {
        setRows(p.rows);
        setCursor(p.nextCursor);
      })
      .catch(() => undefined);
  }, []);

  const more = async (): Promise<void> => {
    if (cursor === null || loading) return;
    setLoading(true);
    try {
      const p = await api.history(cursor);
      setRows((r) => [...r, ...p.rows]);
      setCursor(p.nextCursor);
    } catch {
      /* 忽略：下拉加载失败不打断阅读 */
    } finally {
      setLoading(false);
    }
  };

  const maxDay = Math.max(1, ...(summary?.last7d ?? []).map((d) => Math.abs(d.delta)));

  return (
    <div className="modal" onClick={onClose}>
      <div className="stats-box" onClick={(e) => e.stopPropagation()}>
        <div className="stats-head">
          <h3>战绩 · {meName}</h3>
          <button className="ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="tabs">
          <button type="button" className={tab === 'me' ? 'on' : ''} onClick={() => setTab('me')}>
            我的数据
          </button>
          <button type="button" className={tab === 'board' ? 'on' : ''} onClick={() => setTab('board')}>
            排行榜
          </button>
        </div>

        {err && <p className="err">{err}</p>}

        {tab === 'me' && summary && (
          <>
            <div className="stat-grid">
              <div>
                <b className={summary.net >= 0 ? 'plus' : 'minus'}>
                  {summary.net >= 0 ? '+' : ''}
                  {summary.net}
                </b>
                <span>生涯净胜</span>
              </div>
              <div>
                <b>{summary.hands}</b>
                <span>手数</span>
              </div>
              <div>
                <b>{summary.winRate}%</b>
                <span>赢池率</span>
              </div>
              <div>
                <b>
                  {summary.showdownWins}/{summary.showdowns}
                </b>
                <span>摊牌胜</span>
              </div>
            </div>

            {summary.last7d.length > 0 && (
              <div className="trend">
                <div className="trend-head">
                  <span>最近 7 天</span>
                  <span className="dim">单把最高 +{summary.bestWin}</span>
                </div>
                <div className="bars">
                  {summary.last7d.map((d) => (
                    <div key={d.date} className="bar-col" title={`${d.date} ${d.delta}`}>
                      <div
                        className={`bar ${d.delta >= 0 ? 'up' : 'down'}`}
                        style={{ height: `${Math.max(4, (Math.abs(d.delta) / maxDay) * 42)}px` }}
                      />
                      <span>{d.date.slice(3)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="list-head">最近的手牌</div>
            <ul className="round-list">
              {rows.map((r) => (
                <li key={r.id}>
                  <span className="t">{fmtTime(r.created_at)}</span>
                  <span className="room">{r.room_code}</span>
                  {r.showdown === 1 && <span className="mini-tag">摊牌</span>}
                  <span className={`d ${r.delta >= 0 ? 'plus' : 'minus'}`}>
                    {r.delta > 0 ? `+${r.delta}` : r.delta}
                  </span>
                </li>
              ))}
              {rows.length === 0 && <li className="dim">还没有打过牌</li>}
            </ul>
            {cursor !== null && (
              <button className="ghost" onClick={() => void more()} disabled={loading}>
                {loading ? '加载中…' : '加载更多'}
              </button>
            )}
          </>
        )}

        {tab === 'board' && board && (
          <>
            <ul className="board-list">
              {board.rows.map((r, i) => (
                <li key={r.username} className={r.username === meName ? 'me' : ''}>
                  <span className="rank">{i + 1}</span>
                  <span className="name">{r.username}</span>
                  <span className="dim">
                    {r.hands} 手 / {r.wins} 胜
                  </span>
                  <span className={`d ${r.net >= 0 ? 'plus' : 'minus'}`}>
                    {r.net >= 0 ? '+' : ''}
                    {r.net}
                  </span>
                </li>
              ))}
              {board.rows.length === 0 && <li className="dim">还没有人上榜</li>}
            </ul>
            <p className="hint">
              我：{board.me.rank === null ? '还没上榜' : `第 ${board.me.rank} 名`} · 净胜{' '}
              {board.me.net >= 0 ? '+' : ''}
              {board.me.net}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
