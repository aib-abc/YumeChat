/**
 * 兼容层：早期用官方 SDK 客户端实现，现改由 runtime.ts 自己托管子进程。
 * 对上层（教学、IPC、自检）暴露同一组 API。
 */
export type { DshEvent, DshNotification, DshRunResult, DshStatus } from './runtime'
export { dshRuntime as dshService } from './runtime'
