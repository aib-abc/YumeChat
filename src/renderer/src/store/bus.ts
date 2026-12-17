import { Emitter } from '../lib/emitter'

export interface Live2DCommand {
  type: 'emotion' | 'motion' | 'expression' | 'reset' | 'speakStart' | 'speakEnd' | 'react' | 'say'
  emotion?: string
  group?: string
  name?: string
  /** react：按这段文本去匹配动作映射 */
  text?: string
  /** react：是否打断正在播放的动作 */
  force?: boolean
}

export const live2dBus = new Emitter<Live2DCommand>()

export interface PetBroadcast {
  kind: 'say' | 'clear' | 'command'
  text?: string
  name?: string
  command?: Live2DCommand
}
