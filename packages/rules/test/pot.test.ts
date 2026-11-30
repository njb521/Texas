import { test } from 'node:test';
import assert from 'node:assert/strict';
import { awardPots, buildPots, potTotal } from '../src/pot.ts';

const c = (seat: number, committed: number, folded = false) => ({ seat, committed, folded });

test('没有全下时只有一个池', () => {
  const pots = buildPots([c(0, 100), c(1, 100), c(2, 100)]);
  assert.equal(pots.length, 1);
  assert.equal(pots[0].amount, 300);
  assert.deepEqual([...pots[0].eligible].sort(), [0, 1, 2]);
});

test('两个边池：短码 / 中码 / 深码', () => {
  const pots = buildPots([c(0, 50), c(1, 150), c(2, 400), c(3, 400)]);
  assert.equal(potTotal(pots), 1000);
  assert.deepEqual(
    pots.map((p) => [p.amount, [...p.eligible].sort((a, b) => a - b)]),
    [
      [200, [0, 1, 2, 3]],
      [300, [1, 2, 3]],
      [500, [2, 3]],
    ],
  );
});

test('弃牌者的筹码进池但不参与分配', () => {
  const pots = buildPots([c(0, 100, true), c(1, 100), c(2, 100)]);
  assert.equal(potTotal(pots), 300);
  assert.deepEqual([...pots[0].eligible].sort(), [1, 2]);
});

test('单人独得：无人跟注的超额直接退回', () => {
  const pots = buildPots([c(0, 500), c(1, 100, true)]);
  // 0 投 500、1 投 100 后弃牌 → 100 那层只有 0 有资格，剩下的 400 也归 0
  const awards = awardPots(pots, new Map([[0, 1]]), [0, 1]);
  assert.equal(awards.get(0), 600);
});

test('平分底池：零头按按钮左手第一个赢家开始发', () => {
  const pots = buildPots([c(0, 33), c(1, 33), c(2, 34)]);
  assert.equal(potTotal(pots), 100);
  // 三家牌力相同，100 / 3 = 33 余 1；order 从座位 2 开始 → 零头给 2
  const awards = awardPots(pots, new Map([[0, 5], [1, 5], [2, 5]]), [2, 0, 1]);
  assert.equal(awards.get(2), 34);
  assert.equal(awards.get(0), 33);
  assert.equal(awards.get(1), 33);
  assert.equal([...awards.values()].reduce((a, b) => a + b, 0), 100);
});

test('牌力不同：只有最强的人拿池', () => {
  const pots = buildPots([c(0, 100), c(1, 100)]);
  const awards = awardPots(pots, new Map([[0, 900], [1, 100]]), [0, 1]);
  assert.equal(awards.get(0), 200);
  assert.equal(awards.get(1), undefined);
});
