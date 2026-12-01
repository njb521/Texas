/**
 * 座位数可调（2~6）的边界验收脚本。
 *
 * 检查五件事：
 *  1. 越界座位数（99 / 0 / 1 / 7）一律收敛到 6
 *  2. 只有房主能改人数
 *  3. 4 人桌坐 3 个真人，房主改成 2 人桌 → 3 号位（下标 2）被请出，座位数变 2
 *  4. 改人数后仍能正常开局（剩下两人准备即可，单挑盲注位置正确）
 *  5. 牌局进行中改人数被拒
 *
 * 用法：TEXAS_BASE=http://localhost:3300 npm run seats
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

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface Probe {
  room: Room;
  view: () => View | null;
  errors: string[];
  left: () => boolean;
}

async function join(token: string, code: string, rules?: Record<string, unknown>): Promise<Probe> {
  const room: Room = await new Client(WS).joinOrCreate('texas', { code, token, ...(rules ? { rules } : {}) });
  let v: View | null = null;
  const errors: string[] = [];
  let gone = false;
  room.onMessage('view', (x: View) => {
    v = x;
  });
  room.onMessage('error', (e: { msg: string }) => errors.push(e.msg));
  room.onLeave(() => {
    gone = true;
  });
  room.send('ready', { ready: false });
  await sleep(400);
  return { room, view: () => v, errors, left: () => gone };
}

async function main(): Promise<void> {
  const [t1, t2, t3] = await Promise.all([register('甲'), register('乙'), register('丙')]);
  const code = String(Math.floor(Math.random() * 900000 + 100000));

  const a = await join(t1, code, { seatCount: 4 });
  console.log(`✓ 4 人桌建好，座位数 ${a.view()!.seats.length}`);
  assert(a.view()!.seats.length === 4, '4 人桌应有 4 个座位');

  // 越界值收敛：必须在开局前测，开打后改人数会被"打完再说"挡住
  for (const bad of [99, 0, 1, 7]) {
    a.room.send('setRules', { rules: { blindLevel: '10/20', seatCount: bad } });
    await sleep(300);
    assert(a.view()!.seats.length === 6, `座位数 ${bad} 该收敛到 6，实际 ${a.view()!.seats.length}`);
  }
  a.room.send('setRules', { rules: { blindLevel: '10/20', seatCount: 4 } });
  await sleep(300);
  assert(a.view()!.seats.length === 4, '改回 4 人桌失败');
  console.log('✓ 越界座位数一律收敛到 6 人桌');

  const b = await join(t2, code);
  const c = await join(t3, code);
  await sleep(400);
  assert(b.view()!.seats.length === 4, '后来的也该看到 4 个座位');
  assert(a.view()!.emptySeats === 1, `3 人坐 4 座该剩 1 空位，实际 ${a.view()!.emptySeats}`);
  console.log('✓ 三人入座，剩 1 个空位');

  // 非房主改人数必须被拒
  b.errors.length = 0;
  b.room.send('setRules', { rules: { blindLevel: '10/20', seatCount: 2 } });
  await sleep(300);
  assert(b.errors.some((m) => m.includes('房主')), `非房主改人数该被拒，实际：${b.errors.join(' / ') || '（没有提示）'}`);
  assert(a.view()!.seats.length === 4, '非房主不该改动座位数');
  console.log('✓ 只有房主能改人数');

  // 房主把桌子改成 2 人桌 → 3 号位（下标 2）被请出去
  a.room.send('setRules', { rules: { blindLevel: '10/20', seatCount: 2 } });
  await sleep(600);
  assert(a.view()!.seats.length === 2, `改成 2 人桌后房主该看到 2 个座位，实际 ${a.view()!.seats.length}`);
  assert(b.view()!.seats.length === 2, `另一个玩家也该看到 2 个座位，实际 ${b.view()!.seats.length}`);
  assert(c.left(), `被砍掉座位的人应该被断开（errors=${JSON.stringify(c.errors)}）`);
  assert(c.errors.some((m) => m.includes('座位已回收')), `被请出的人该收到提示，实际：${c.errors.join(' / ')}`);
  console.log('✓ 改小人数会请走多出来的玩家');

  // 剩下两人还能正常开局
  a.room.send('ready', { ready: true });
  b.room.send('ready', { ready: true });
  await sleep(1200);
  assert(a.view()!.phase !== 'waiting', `两人准备后应该开局，实际 ${a.view()!.phase}`);
  assert(a.view()!.yourHole.length === 2, '开局后自己要有两张手牌');
  assert(a.view()!.blinds.sbSeat === a.view()!.you, '单挑时按钮同时也是小盲');
  console.log(`✓ 2 人桌正常开局（${a.view()!.phase}，盲注位置正确）`);

  // 牌局进行中改人数必须被拒
  a.errors.length = 0;
  a.room.send('setRules', { rules: { blindLevel: '10/20', seatCount: 5 } });
  await sleep(400);
  assert(a.errors.some((m) => m.includes('还没打完')), `局中改人数该被拒，实际：${a.errors.join(' / ') || '（没有提示）'}`);
  assert(a.view()!.seats.length === 2, '局中改人数不该生效');
  console.log('✓ 牌局进行中改人数被拒');

  await a.room.leave();
  await b.room.leave();
  process.exit(0);
}

main().catch((e) => {
  console.error('✗', e);
  process.exit(1);
});
