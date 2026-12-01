/**
 * 多人自测：两个账号进同一个房间，验证"别人的手牌绝不下发"。
 *
 * 这是整套设计里最不能错的一条 —— 共享 state 同步会把所有人的手牌广播出去，
 * 所以这里直接用两个真实客户端对撞，逐个字段检查视图里有没有泄漏。
 *
 * 用法：TEXAS_AI_MS=30 TEXAS_NEXT_MS=400 npm start 之后
 *       TEXAS_BASE=http://localhost:3100 node packages/server/scripts/multi.ts
 */

import { Client } from 'colyseus.js';
import type { Room } from 'colyseus.js';
import type { View } from '../src/views.ts';

const BASE = process.env.TEXAS_BASE ?? 'http://localhost:3000';
const WS = BASE.replace(/^http/, 'ws');

async function register(tag: string): Promise<string> {
  const username = `${tag}${Math.floor(Math.random() * 90000 + 10000)}`;
  const res = await fetch(`${BASE}/api/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'test1234' }),
  });
  if (!res.ok) throw new Error(`注册失败 ${res.status}`);
  const cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  const token = /texas_session=([^;]+)/.exec(cookie)?.[1];
  if (!token) throw new Error('没拿到 cookie');
  return token;
}

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`断言失败：${msg}`);
}

function attach(room: Room, onView: (v: View) => void): void {
  room.onMessage('view', onView);
  room.onMessage('error', (e: { msg: string }) => console.log('  服务端提示：', e.msg));
}

async function main(): Promise<void> {
  const [ta, tb] = await Promise.all([register('甲'), register('乙')]);
  const code = String(Math.floor(Math.random() * 900000 + 100000));

  // 开一间 3 人桌：验证"座位数可配"真的下发到视图，而不是写死 6
  const SEATS = 3;
  const a: Room = await new Client(WS).joinOrCreate('texas', { code, token: ta, rules: { seatCount: SEATS } });
  const b: Room = await new Client(WS).joinOrCreate('texas', { code, token: tb });
  console.log(`✓ 两人进房 ${code}（${SEATS} 人桌）`);

  let viewA: View | null = null;
  let viewB: View | null = null;
  attach(a, (v) => (viewA = v));
  attach(b, (v) => (viewB = v));

  // 进房瞬间服务端就推过一帧，但那时监听还没挂上 —— 随便发个 ready 让它重推一次
  a.send('ready', { ready: false });
  b.send('ready', { ready: false });
  await new Promise((r) => setTimeout(r, 800));
  assert(viewA && viewB, '两边都该收到首帧视图');

  // 建房的房规要生效：两人看到的座位数都必须是 3，且只有两个空位
  assert(viewA!.seats.length === SEATS, `房主该看到 ${SEATS} 个座位，实际 ${viewA!.seats.length}`);
  assert(viewB!.seats.length === SEATS, `后进的该看到 ${SEATS} 个座位，实际 ${viewB!.seats.length}`);
  assert(viewA!.emptySeats === SEATS - 2, `3 人桌坐两人应该还剩 ${SEATS - 2} 个空位，实际 ${viewA!.emptySeats}`);
  assert(viewA!.rules.seatCount === SEATS, '房规里的座位数没下发');
  assert(viewA!.isHost && !viewB!.isHost, '房主标记不对：只有建房的第一个人才是房主');
  console.log(`✓ 座位数下发正确（${SEATS} 人桌，还剩 ${viewA!.emptySeats} 个空位）`);

  // 非房主改房规必须被拒
  let denied = '';
  b.onMessage('error', (e: { msg: string }) => {
    denied = e.msg;
  });
  b.send('setRules', { rules: { blindLevel: '10/20', seatCount: 6 } });
  await new Promise((r) => setTimeout(r, 300));
  assert(denied.includes('房主'), `非房主改房规该被拒，实际提示：${denied || '（没有提示）'}`);
  assert(viewA!.seats.length === SEATS, '非房主发起的改房规不该生效');
  console.log('✓ 只有房主能改房规');

  // 房主把 3 人桌改成 5 人桌：两边视图的座位数都要跟着变
  a.send('setRules', { rules: { blindLevel: '10/20', seatCount: 5 } });
  await new Promise((r) => setTimeout(r, 400));
  assert(viewA!.seats.length === 5, `改成 5 人桌后房主该看到 5 个座位，实际 ${viewA!.seats.length}`);
  assert(viewB!.seats.length === 5, `改成 5 人桌后另一个玩家该看到 5 个座位，实际 ${viewB!.seats.length}`);
  console.log('✓ 房主改人数后，所有人的视图座位数同步变化');

  // 改回 3 人桌，好在更小的桌上验证后面的开局与摊牌
  a.send('setRules', { rules: { blindLevel: '10/20', seatCount: SEATS } });
  await new Promise((r) => setTimeout(r, 400));
  assert(viewA!.seats.length === SEATS, '改回 3 人桌失败');

  // 都点准备 → 开局
  a.send('ready', { ready: true });
  b.send('ready', { ready: true });
  await new Promise((r) => setTimeout(r, 1500));

  assert(viewA!.phase !== 'waiting', '准备后应该自动开局');
  assert(viewA!.yourHole.length === 2, '自己要有两张手牌');

  // 关键检查：翻牌前，别人的手牌必须是 null
  for (const s of viewA!.seats) {
    if (s.seat === viewA!.you) continue;
    assert(s.hole === null, `座位 ${s.seat} 的手牌不该下发给别人`);
  }
  // 反过来的视图也不能漏
  for (const s of viewB!.seats) {
    if (s.seat === viewB!.you) continue;
    assert(s.hole === null, `座位 ${s.seat} 的手牌不该下发给别人`);
  }
  console.log('✓ 视图隔离：看不到对手手牌');

  // 两个座位拿到的牌必须不同
  const holes = new Set([viewA!.yourHole.map((c) => `${c.s}${c.r}`).join(''), viewB!.yourHole.map((c) => `${c.s}${c.r}`).join('')]);
  assert(holes.size === 2, '两人的手牌不能相同');
  console.log('✓ 手牌不重复');

  // 打到本手结束：能跟就跟，太贵就弃
  for (let i = 0; i < 200; i++) {
    for (const [room, v] of [
      [a, viewA!],
      [b, viewB!],
    ] as const) {
      if (v.phase === 'handover') continue;
      const la = v.legal;
      if (!la?.isTurn) continue;
      if (la.canCheck) room.send('action', { type: 'check' });
      else if (la.toCall <= v.blinds.bb * 4) room.send('action', { type: 'call' });
      else room.send('action', { type: 'fold' });
    }
    await new Promise((r) => setTimeout(r, 120));
    if (viewA!.phase === 'handover' && viewB!.phase === 'handover') break;
  }

  assert(viewA!.phase === 'handover', '这一手应该打完了');
  assert(viewA!.pot === viewB!.pot, '两边看到的底池必须一致');
  const boardA = viewA!.board.map((c) => `${c.s}${c.r}`).join('');
  const boardB = viewB!.board.map((c) => `${c.s}${c.r}`).join('');
  assert(boardA === boardB, '公共牌必须一致');
  console.log(`✓ 本手结束：${viewA!.result?.reason}，底池 ${viewA!.pot}`);

  // 摊牌后手牌才公开；如果没人跟注到底，就不该公开
  const showdown = viewA!.result?.showdown;
  if (showdown) {
    for (const e of showdown) {
      assert(e.hole.length === 2, '摊牌要给出完整手牌');
      assert(e.best.length === 5, '摊牌要给出最强的五张');
    }
    console.log(`✓ 摊牌公开 ${showdown.length} 家的牌与牌型`);
  }

  await a.leave();
  await b.leave();
  process.exit(0);
}

main().catch((e) => {
  console.error('✗', e);
  process.exit(1);
});
