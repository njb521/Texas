/**
 * 端到端自测：注册 → 单人房 → 打 3 手 → 退出。
 *
 * 客户端只做"看到合法动作就随便选一个"，任何规则判定都在服务端。
 * 它验证的是整条链路：HTTP 账号、WS 握手鉴权、房间生命周期、视图下发、结算入库。
 *
 * 用法（服务端建议用快节奏跑）：
 *   TEXAS_AI_MS=30 TEXAS_NEXT_MS=400 npm start
 *   node packages/server/scripts/e2e.ts            # 6 人桌打 3 手
 *   node packages/server/scripts/e2e.ts 5          # 打 5 手
 *   node packages/server/scripts/e2e.ts 5 2        # 5 手 · 2 人单挑桌
 *
 * 地址走环境变量 TEXAS_BASE，不占命令行参数（参数留给手数与人数）。
 */

import { Client } from 'colyseus.js';
import type { Room } from 'colyseus.js';
import type { View } from '../src/views.ts';

const BASE = process.env.TEXAS_BASE ?? 'http://localhost:3000';
const WS = BASE.replace(/^http/, 'ws');
const HANDS = Number(process.argv[2] ?? 3);
/** 单人练习桌坐几个人（2~6）。默认满桌，也可以传 2 验证单挑。 */
const SEATS = Number(process.argv[3] ?? 6);

// 参数打错（比如把地址塞进 argv[2]）会让 HANDS 变 NaN，脚本会一直等下去而不报错
if (!Number.isInteger(HANDS) || HANDS < 1) {
  throw new Error(`第二个参数是手数，要给正整数，收到 ${JSON.stringify(process.argv[2])}`);
}
if (!Number.isInteger(SEATS) || SEATS < 2 || SEATS > 6) {
  throw new Error(`第三个参数是座位数（2~6），收到 ${JSON.stringify(process.argv[3])}`);
}

interface Creds {
  cookie: string;
  token: string;
}

async function register(): Promise<Creds> {
  const username = `测试${Math.floor(Math.random() * 90000 + 10000)}`;
  const res = await fetch(`${BASE}/api/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'test1234' }),
  });
  if (!res.ok) throw new Error(`注册失败：${res.status} ${await res.text()}`);
  const raw = res.headers.getSetCookie?.() ?? [];
  const cookie = raw.map((c) => c.split(';')[0]).join('; ');
  const token = /texas_session=([^;]+)/.exec(cookie)?.[1];
  if (!token) throw new Error('没拿到会话 cookie');
  return { cookie, token };
}

function pickAction(v: View): Record<string, unknown> | null {
  const la = v.legal;
  if (!la || !la.isTurn) return null;
  const pot = v.pot;
  const toCall = la.toCall;

  // 便宜就跟，贵就丢；偶尔加注一下，保证加注路径也被测到
  if (la.canCheck) {
    if (la.canRaise && Math.random() < 0.25) {
      const to = Math.min(la.maxRaiseTo, Math.max(la.minRaiseTo, v.blinds.bb * 4));
      return to >= la.maxRaiseTo ? { type: 'allin' } : { type: 'raise', amount: to };
    }
    return { type: 'check' };
  }
  if (toCall <= Math.max(v.blinds.bb, pot * 0.35)) {
    if (la.canRaise && Math.random() < 0.12) {
      const to = Math.min(la.maxRaiseTo, Math.max(la.minRaiseTo, pot + toCall));
      return to >= la.maxRaiseTo ? { type: 'allin' } : { type: 'raise', amount: to };
    }
    return { type: 'call' };
  }
  return { type: 'fold' };
}

async function main(): Promise<void> {
  const creds = await register();
  console.log('✓ 注册成功');

  const client = new Client(WS);
  const code = String(Math.floor(Math.random() * 900000 + 100000));
  const room: Room = await client.joinOrCreate('texas', {
    code,
    solo: true,
    token: creds.token,
    rules: { seatCount: SEATS },
  });
  console.log(`✓ 进房 ${code}（单人练习 · ${SEATS} 人桌）`);

  let hands = 0;
  let actions = 0;
  let lastHand = 0;
  let chipsSeen = -1;
  /** 聊天断言：发一条带随机尾号的消息，等它在自己的 eventLog 里出现 */
  const chatMark = `e2e聊天${Math.floor(Math.random() * 9000 + 1000)}`;
  let chatSent = false;
  let chatEchoed = false;
  /** 座位数断言：首帧就要核对一次，别等到打完才发现桌子不是我们要的 */
  let seatsChecked = false;

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`超时：只打了 ${hands} 手`)), 180_000);

    room.onMessage('error', (e: { msg: string }) => console.error('  服务端提示：', e.msg));
    room.onMessage('view', (v: View) => {
      // 座位数是房规的一部分：单人练习房按建房时给的人数把其余空位填成 AI
      if (!seatsChecked) {
        seatsChecked = true;
        if (v.seats.length !== SEATS) {
          reject(new Error(`座位数不对：要 ${SEATS} 人桌，实际下发 ${v.seats.length} 个座位`));
          return;
        }
        const others = v.seats.filter((s) => s.seat !== v.you);
        const aiCount = others.filter((s) => s.bot).length;
        if (aiCount !== others.length) {
          reject(new Error(`单人练习房其余 ${others.length} 个座位都该是 AI，实际只有 ${aiCount} 个`));
          return;
        }
        console.log(`✓ ${SEATS} 人桌：其余 ${others.length} 个座位全部填成 AI`);
      }
      // 收到第一帧视图就发一条聊天：验证 chat 消息 → log → 视图回推这条链路
      if (!chatSent) {
        chatSent = true;
        room.send('chat', { text: chatMark });
      } else if (!chatEchoed && v.eventLog.some((l) => l.includes(chatMark))) {
        chatEchoed = true;
        console.log('✓ 聊天发出后能从视图里看到自己的消息');
      }
      if (v.handNo !== lastHand) {
        lastHand = v.handNo;
        chipsSeen = v.seats.reduce((n, s) => n + s.stack, 0) + v.pot;
      }
      if (v.phase === 'handover' && v.result) {
        if (!v.result.awards.length) throw new Error('结算没有赢家');
        hands++;
        console.log(`  第 ${v.handNo} 手结束：${v.result.reason}`);
        if (hands >= HANDS) {
          clearTimeout(timeout);
          if (!chatEchoed) {
            reject(new Error('聊天消息没有回显到视图'));
            return;
          }
          resolve();
          return;
        }
      }
      const action = pickAction(v);
      if (action) {
        actions++;
        room.send('action', action);
      }
    });
    // colyseus.js 的 onError 回调签名是 (code: number, message?: string)，不是 Error 对象
    room.onError((code, message) => reject(new Error(`连接出错（${code}）：${message ?? '未知原因'}`)));
    room.onLeave(() => {
      if (hands < HANDS) reject(new Error('连接被服务端断开'));
    });
  });

  console.log(`✓ 打完 ${hands} 手，共 ${actions} 次操作，末手桌面筹码 ${chipsSeen}`);
  await room.leave();
  process.exit(0);
}

main().catch((e) => {
  console.error('✗', e);
  process.exit(1);
});
