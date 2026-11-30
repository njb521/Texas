/**
 * @texas/rules —— 德州扑克规则引擎。
 * 纯函数、无 IO、无框架依赖：前端拿它做即时提示，服务端拿它做唯一真值，CLI 拿它跑万台模拟。
 */

export * from './cards.ts';
export * from './evaluate.ts';
export * from './pot.ts';
export * from './game.ts';
export * from './ai.ts';
