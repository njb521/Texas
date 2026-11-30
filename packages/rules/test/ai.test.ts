import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHand } from '../src/cards.ts';
import { mulberry32 } from '../src/cards.ts';
import { decideBot, estimateEquity } from '../src/ai.ts';

const rng = mulberry32(1);

test('AA 单挑翻前的胜率明显高于随机牌', () => {
  const aa = estimateEquity(parseHand('SA HA'), [], 1, 400, rng);
  assert.ok(aa > 0.75, `AA 胜率应高于 0.75，实际 ${aa.toFixed(3)}`);
});

test('72o 是最差的起手牌之一', () => {
  const bad = estimateEquity(parseHand('S7 H2'), [], 1, 400, rng);
  assert.ok(bad < 0.45, `72o 胜率应低于 0.45，实际 ${bad.toFixed(3)}`);
});

test('人数越多，同一手牌的胜率越低', () => {
  const hole = parseHand('SA HA');
  const one = estimateEquity(hole, [], 1, 300, rng);
  const four = estimateEquity(hole, [], 4, 300, rng);
  assert.ok(one > four, `单挑 ${one.toFixed(2)} 应高于五人 ${four.toFixed(2)}`);
});

test('已成牌（河牌坚果同花）胜率接近 1', () => {
  const hole = parseHand('SA S9');
  const board = parseHand('SK S5 S2 HQ D7');
  const eq = estimateEquity(hole, board, 3, 200, rng);
  assert.ok(eq > 0.95, `坚果同花胜率应接近 1，实际 ${eq.toFixed(3)}`);
});

test('机器人只在轮到自己时才给动作', () => {
  // 用空状态以外的方式测：没有合法动作时返回 null
  assert.equal(decideBot({ currentSeat: -1 } as never, 0, rng), null);
});
