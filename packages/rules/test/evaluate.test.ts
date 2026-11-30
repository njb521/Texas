import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHand } from '../src/cards.ts';
import { evaluate, evaluate5, holeLabel } from '../src/evaluate.ts';

const v = (s: string) => evaluate5(parseHand(s));

test('牌型等级从高到低', () => {
  const order = [
    'SA SK SQ SJ S10', // 皇家同花顺
    'HK HQ HJ H10 H9', // 同花顺
    'SA HA DA CA S2', // 四条
    'SK HK DK CK S2', // 葫芦
    'SA S2 S5 S9 SJ', // 同花
    'SA HK DQ CJ ST', // 顺子
    'SA HA DA S2 C3', // 三条
    'SA HA DK CK S2', // 两对
    'SA HA DK CQ S2', // 一对
    'SA HK DQ CJ S9', // 高牌
  ].map(v);

  for (let i = 1; i < order.length; i++) {
    assert.ok(order[i - 1].score > order[i].score, `${order[i - 1].name} 应大于 ${order[i].name}`);
  }
});

test('一对不能因为次牌多就赢两对（补齐位数的回归测试）', () => {
  const pair = v('SA HA DK CQ SJ');
  const twoPair = v('SK HK DQ CQ S2');
  assert.equal(pair.cat, 1);
  assert.equal(twoPair.cat, 2);
  assert.ok(twoPair.score > pair.score);
});

test('A2345 是顺子，但只算 5 高', () => {
  const wheel = v('SA H2 D3 C4 S5');
  const sixHigh = v('S2 H3 D4 C5 S6');
  assert.equal(wheel.cat, 4);
  assert.equal(wheel.name, '顺子 5 高');
  assert.ok(sixHigh.score > wheel.score);

  // 同花顺也认轮子
  const steel = v('HA H2 H3 H4 H5');
  assert.equal(steel.cat, 8);
  assert.equal(steel.name, '同花顺 5 高');
});

test('A 不能绕回去（QKA23 不是顺子）', () => {
  assert.equal(v('SQ HK DA C2 S3').cat, 0);
});

test('7 选 5：同花顺要盖过同花和顺子', () => {
  const h = evaluate(parseHand('SA SK SQ SJ ST HK DQ'));
  assert.equal(h.cat, 8);
  assert.equal(h.name, '皇家同花顺');
  assert.equal(h.best.length, 5);
  // 最优五张应该全是黑桃
  assert.ok(h.best.every((c) => c.s === 'S'));
});

test('7 选 5：葫芦优先于同花', () => {
  const h = evaluate(parseHand('SA HA DA SK HK S2 S3'));
  assert.equal(h.cat, 6);
  assert.equal(h.name, '葫芦 A 带 K');
});

test('踢脚牌决定胜负', () => {
  const a = evaluate(parseHand('SA HA DK CQ SJ S2 S3'));
  const b = evaluate(parseHand('DA CA HK CQ SJ H2 H3'));
  assert.equal(a.score, b.score); // 都是一对 A，KQJ 踢脚
  const c = evaluate(parseHand('SA HA DK CQ ST S2 S3'));
  assert.ok(a.score > c.score); // J 踢脚赢 T 踢脚
});

test('两对比较：先比大对，再比小对，最后比踢脚', () => {
  const a = evaluate(parseHand('SA HA DK CK S2 S3 S4'));
  const b = evaluate(parseHand('DA CA HQ SQ S2 S3 S4'));
  assert.equal(a.name, '两对 A / K');
  assert.ok(a.score > b.score);
});

test('平手：同一副公共牌上的相同牌力算相等', () => {
  const a = evaluate(parseHand('SA HA DK CQ SJ S2 S3'));
  const b = evaluate(parseHand('DA CA HK CQ SJ H2 H3'));
  assert.equal(a.score, b.score);
});

test('起手牌标签', () => {
  assert.equal(holeLabel(parseHand('SA SK')), 'AKs');
  assert.equal(holeLabel(parseHand('SA HK')), 'AKo');
  assert.equal(holeLabel(parseHand('SQ DQ')), 'QQ');
});
