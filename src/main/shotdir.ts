import { userDir } from './util'

/**
 * 截图保存目录。
 * 单独放在这个小模块里，是为了让 yuki:// 协议处理器能动态取到用户自定义目录，
 * 又不会和窗口 / 设置模块形成循环依赖。
 */
let current = ''

export function setShotDir(dir: string): void {
  current = (dir || '').trim()
}

export function shotDir(): string {
  return current || userDir('shots')
}