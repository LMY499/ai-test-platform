import { EventEmitter } from 'node:events';

/** 全局事件总线：执行引擎往里发，SSE 往外推 */
export const bus = new EventEmitter();
bus.setMaxListeners(0);

export function emitEvent(type, payload) {
  bus.emit('event', { type, ts: new Date().toISOString(), ...payload });
}
