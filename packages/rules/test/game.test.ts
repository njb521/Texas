import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GameState } from '../src/game.ts';
import { applyAction, createHand, legalActions, potOf } from '../src/game.ts';
import { decideBot } from '../src/ai.ts';
import { mulberry32 } from '../src/cards.ts';

const names = ['A', 'B', 'C'];
const totalChips = (st: GameState): number => st.seats.reduce((n, s) => n + s.stack, 0);

function hand(stacks: number[], button = 0, seed = 7): GameState {
  return createHand({ names: names.slice(0, stacks.length), stacks, button, seed });
}

test('三人桌：盲注位置与翻前先手', () => {
  const st = hand([1000, 1000, 1000]);
  assert.equal(st.button, 0);
  assert.equal(st.sbSeat, 1);
  assert.equal(st.bbSeat, 2);
  assert.equal(st.currentSeat, 0); // 按钮左手第三个 = 按钮本人
  assert.equal(potOf(st), 30);
  assert.equal(st.seats[1].stack, 990);
  assert.equal(st.seats[2].stack, 980);
});

test('单挑：按钮是小盲，翻前先说话；翻后大盲先说话', () => {
  const st = hand([1000, 1000], 0);
  assert.equal(st.sbSeat, 0);
  assert.equal(st.bbSeat, 1);
  assert.equal(st.currentSeat, 0);

  applyAction(st, 0, { type: 'call' }); // 小盲补齐
  applyAction(st, 1, { type: 'check' }); // 大盲过牌
  assert.equal(st.phase, 'flop');
  assert.equal(st.currentSeat, 1); // 翻后大盲（非按钮）先说话
});

test('全弃牌：大盲不战而胜，筹码回到总数', () => {
  const st = hand([1000, 1000, 1000]);
  applyAction(st, 0, { type: 'fold' });
  applyAction(st, 1, { type: 'fold' });
  assert.equal(st.phase, 'handover');
  assert.equal(st.seats[2].won, 30);
  assert.equal(totalChips(st), 3000);
  assert.equal(st.result?.showdown, null);
});

test('加注必须达到最小加注额', () => {
  const st = hand([1000, 1000, 1000]);
  assert.throws(() => applyAction(st, 0, { type: 'raise', amount: 30 }), /最少加注到 40/);

  applyAction(st, 0, { type: 'raise', amount: 40 });
  assert.equal(st.currentBet, 40);
  assert.equal(st.minRaise, 20);

  applyAction(st, 1, { type: 'raise', amount: 60 });
  assert.equal(st.minRaise, 20); // 加注幅度 20（40→60），最小加注额不变

  applyAction(st, 2, { type: 'raise', amount: 100 });
  assert.equal(st.minRaise, 40); // 60→100，幅度 40
  assert.equal(legalActions(st, 0)?.minRaiseTo, 140);
});

test('不能过牌当有下注时', () => {
  const st = hand([1000, 1000, 1000]);
  assert.throws(() => applyAction(st, 0, { type: 'check' }), /需要跟注/);
});

test('全下不足最小加注：允许，但不抬高最小加注额', () => {
  // B 只有 50：大盲 20，翻前 UTG 加到 100，B 全下 50
  const st = hand([1000, 50, 1000]);
  applyAction(st, 0, { type: 'raise', amount: 100 });
  assert.equal(st.seats[1].stack, 40);
  applyAction(st, 1, { type: 'allin', amount: 50 });
  assert.equal(st.seats[1].allIn, true);
  assert.equal(st.currentBet, 100); // 全下 50 不够 100，没改变当前注
  assert.equal(st.minRaise, 80); // 20 → 100 是一次 80 的完整加注
});

test('边池：短码全下只能赢主池', () => {
  const st = hand([100, 300, 300]);
  applyAction(st, 0, { type: 'allin' }); // 100
  applyAction(st, 1, { type: 'allin' }); // 300
  applyAction(st, 2, { type: 'allin' }); // 300

  assert.equal(st.phase, 'handover');
  assert.equal(st.board.length, 5);

  const pots = st.result!.pots;
  assert.equal(pots[0].amount, 300);
  assert.deepEqual([...pots[0].eligible].sort(), [0, 1, 2]);
  assert.equal(pots[1].amount, 400);
  assert.deepEqual([...pots[1].eligible].sort(), [1, 2]);

  const awards = new Map(st.result!.awards.map((a) => [a.seat, a.amount]));
  assert.ok((awards.get(0) ?? 0) <= 300, '短码最多只能赢主池 300');
  assert.equal([...awards.values()].reduce((a, b) => a + b, 0), 700);
  assert.equal(totalChips(st), 700);
});

test('弃牌者的钱留在池里，但没资格分', () => {
  const st = hand([1000, 1000, 1000]);
  applyAction(st, 0, { type: 'raise', amount: 100 });
  applyAction(st, 1, { type: 'fold' }); // 弃掉小盲 10
  applyAction(st, 2, { type: 'call' });

  assert.equal(st.phase, 'flop');
  assert.equal(potOf(st), 210); // 100+10+100
  // 翻后从按钮左手开始，座位 1 已弃牌 → 自动跳到座位 2
  assert.equal(st.currentSeat, 2);
});

test('全员过牌到河牌，摊牌后筹码守恒', () => {
  const st = hand([1000, 1000, 1000]);
  applyAction(st, 0, { type: 'call' });
  applyAction(st, 1, { type: 'call' });
  applyAction(st, 2, { type: 'check' });

  // 翻牌 / 转牌 / 河牌：每家轮流过牌
  for (let street = 0; street < 3 && st.phase !== 'handover'; street++) {
    const count = st.seats.filter((s) => s.inHand && !s.folded).length;
    // @ts-expect-error applyAction 原地改 st.phase，但 TS 不认为函数调用会让属性窄化失效，
    // 循环条件里的 st.phase 已被窄化成非 'handover'，此处比较是对同一属性的真实重读。
    for (let i = 0; i < count && st.phase !== 'handover'; i++) {
      applyAction(st, st.currentSeat, { type: 'check' });
    }
  }

  assert.equal(st.phase, 'handover');
  assert.ok(st.result?.showdown);
  assert.equal(totalChips(st), 3000);
  assert.equal(potOf(st), 60);
  const awarded = st.result!.awards.reduce((n, a) => n + a.amount, 0);
  assert.equal(awarded, 60);
});

test('机器人对战：200 手不抛错、筹码守恒', () => {
  const rng = mulberry32(42);
  const stacks = [1000, 1000, 1000, 1000, 1000, 1000];
  const table = ['A', 'B', 'C', 'D', 'E', 'F'];
  let button = 0;

  for (let h = 0; h < 200; h++) {
    const before = stacks.reduce((a, b) => a + b, 0);
    const st = createHand({
      names: table,
      stacks,
      button,
      seed: Math.floor(rng() * 2 ** 31),
      handNo: h + 1,
    });
    let guard = 0;
    while (st.phase !== 'handover') {
      if (++guard > 300) throw new Error(`第 ${h} 手死循环`);
      const seat = st.currentSeat;
      const action = decideBot(st, seat, rng);
      applyAction(st, seat, action ?? (legalActions(st, seat)?.canCheck ? { type: 'check' } : { type: 'fold' }));
    }
    for (const s of st.seats) stacks[s.id] = s.stack;
    assert.equal(stacks.reduce((a, b) => a + b, 0), before, `第 ${h} 手筹码不守恒`);
    for (let i = 0; i < stacks.length; i++) if (stacks[i] <= 0) stacks[i] = 1000;
    button = (button + 1) % 6;
  }
});

test('大盲筹码不足：当前注仍按完整大盲算，多出的部分进边池', () => {
  const st = createHand({ names: ['A', 'B', 'C'], stacks: [1000, 1000, 15], button: 0, seed: 3 });
  assert.equal(st.seats[2].stack, 0);
  assert.equal(st.seats[2].allIn, true);
  assert.equal(st.currentBet, 20, '当前注必须是完整大盲 20');
  assert.equal(legalActions(st, 0)?.toCall, 20);

  applyAction(st, 0, { type: 'call' });
  applyAction(st, 1, { type: 'call' });
  assert.equal(st.phase, 'flop'); // 短码全下，但另外两人还有筹码，继续打后面的街

  // @ts-expect-error 上一行 assert.equal 把 st.phase 窄化成了字面量 'flop'，
  // 但 applyAction 原地推进牌局会改成 'handover'，这里的比较是真实重读，不是笔误。
  for (let street = 0; street < 3 && st.phase !== 'handover'; street++) {
    // @ts-expect-error 同上：循环体里 applyAction 会改 st.phase，TS 的窄化看不到。
    for (let i = 0; i < 2 && st.phase !== 'handover'; i++) applyAction(st, st.currentSeat, { type: 'check' });
  }
  assert.equal(st.phase, 'handover');
  const pots = st.result!.pots;
  assert.equal(pots[0].amount, 45); // 15 × 3
  assert.deepEqual([...pots[0].eligible].sort((a, b) => a - b), [0, 1, 2]);
  assert.equal(pots[1].amount, 10); // 5 × 2，只有 A/B 能赢
  assert.deepEqual([...pots[1].eligible].sort((a, b) => a - b), [0, 1]);
  assert.equal(totalChips(st), 2015);
});
