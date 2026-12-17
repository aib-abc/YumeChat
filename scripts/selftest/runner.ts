import { SentenceSplitter, cleanForTTS } from '../../src/renderer/src/lib/speech'
import { buildMessages, buildSystemPrompt, detectEmotion } from '../../src/renderer/src/lib/prompt'
import { DEFAULT_SETTINGS, DEFAULT_CHARACTER } from '../../src/shared/defaults'
import { wavDuration, openaiEndpoint, normalizeBase, extFromContentType } from '../../src/shared/audio'
import type { ChatMessage } from '../../src/shared/types'

function makeWav(seconds: number, rate = 32000, channels = 1, bits = 16, extraChunk = false): Uint8Array {
  const bytesPerSample = (bits / 8) * channels
  const dataSize = Math.round(seconds * rate * bytesPerSample)
  const listSize = extraChunk ? 10 : 0
  const total = 44 + (extraChunk ? 8 + listSize : 0) + dataSize
  const b = new Uint8Array(total)
  const dv = new DataView(b.buffer)
  const put = (o: number, s: string): void => {
    for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i)
  }
  put(0, 'RIFF')
  dv.setUint32(4, total - 8, true)
  put(8, 'WAVE')
  put(12, 'fmt ')
  dv.setUint32(16, 16, true)
  dv.setUint16(20, 1, true)
  dv.setUint16(22, channels, true)
  dv.setUint32(24, rate, true)
  dv.setUint32(28, rate * bytesPerSample, true)
  dv.setUint16(32, bytesPerSample, true)
  dv.setUint16(34, bits, true)
  let o = 36
  if (extraChunk) {
    put(o, 'LIST')
    dv.setUint32(o + 4, listSize, true)
    o += 8 + listSize
  }
  put(o, 'data')
  dv.setUint32(o + 4, dataSize, true)
  return b
}

let fail = 0
function ok(name: string, cond: boolean, extra = ''): void {
  if (!cond) fail++
  console.log((cond ? '  PASS  ' : '  FAIL  ') + name + (extra ? '  ->  ' + extra : ''))
}

const cfg = { ...DEFAULT_SETTINGS.tts }

console.log('--- 断句：流式增量 ---')
{
  const sp = new SentenceSplitter(cfg)
  const stream = ['*把窗户', '推开一条缝*\n', '……你怎么', '还不走？值日又不是', '非要两个人。', '算了，', '一起吧。']
  const segs: string[] = []
  for (const c of stream) segs.push(...sp.feed(c))
  segs.push(...sp.flush())
  console.log('    段:', JSON.stringify(segs))
  ok('切出多段', segs.length >= 3, String(segs.length))
  ok('无内容丢失', segs.join('') === stream.join(''))
  const first = segs.findIndex((s) => s.includes('？'))
  ok('问号成句', first >= 0)
}

console.log('--- 断句：首句抢跑 ---')
{
  const sp = new SentenceSplitter({ ...cfg, firstSegmentChars: 6 })
  const out = sp.feed('今天天气不错，我们出去走走吧，顺便买点草莓牛奶。')
  console.log('    段:', JSON.stringify(out))
  ok('首句在逗号处提前切出', out.length >= 1 && out[0].length <= 12, out[0])
}

console.log('--- 断句：长时间没有标点也要抢跑（实时优先） ---')
{
  const sp = new SentenceSplitter({ ...cfg, firstSegmentChars: 8, maxSegmentChars: 60 })
  const text = '今天天气真的很不错呀我们一起出去走走吧顺便买点草莓牛奶回来喝'
  const out = sp.feed(text)
  console.log('    段:', JSON.stringify(out))
  ok('没标点也能提前切出首段', out.length >= 1, String(out.length))
  ok('首段不超过 20 字', !!out[0] && out[0].length <= 20, out[0] || '')
  ok('无损', out.join('') + sp.flush().join('') === text)
}

console.log('--- 断句：星号成对保护 ---')
{
  const sp = new SentenceSplitter(cfg)
  const out = [...sp.feed('*她低下头。声音很小*'), ...sp.flush()]
  console.log('    段:', JSON.stringify(out))
  ok('动作内的句号不切断', out.length === 1, String(out.length))
}

console.log('--- 断句：短句不再抢跑（消除「先播一半、剩下等半天」） ---')
{
  const sp = new SentenceSplitter({ ...cfg, firstSegmentChars: 10, minSegmentChars: 18 })
  const text = '……你好？刚才不是还说了那么多话，怎么现在倒客气起来了。'
  const out = [...sp.feed(text), ...sp.flush()]
  console.log('    段:', JSON.stringify(out))
  ok('「你好？」不单独成句', out[0].length >= 10, out[0])
  ok('无损', out.join('') === text)
  ok('总段数不超过 2', out.length <= 2, String(out.length))
}

console.log('--- 文本清洗 ---')
{
  const raw = '*歪了歪头* 你来啦。（心里有点开心）**真的**很久没见了 `code` 呢。'
  const cleaned = cleanForTTS(raw, cfg)
  console.log('    清洗:', JSON.stringify(cleaned))
  ok('去掉动作描写', !cleaned.includes('歪了歪头'))
  ok('去掉括号内心话', !cleaned.includes('心里有点开心'))
  ok('保留台词', cleaned.includes('你来啦') && cleaned.includes('很久没见了'))
  ok('去掉 Markdown 记号', !cleaned.includes('**') && !cleaned.includes('`'))
}
{
  const keep = cleanForTTS('*笑* 好啊', { ...cfg, skipActions: false })
  ok('关闭跳过动作后保留内容', keep.includes('笑') && !keep.includes('*'), keep)
}

console.log('--- 长句强制切分 ---')
{
  const sp = new SentenceSplitter({ ...cfg, maxSegmentChars: 20, firstSegmentChars: 8 })
  const long = '啊'.repeat(90)
  const out = [...sp.feed(long), ...sp.flush()]
  ok('超长无标点也会被切', out.length >= 4, String(out.length))
  ok('切分无损', out.join('') === long)
}

console.log('--- 提示词组装 ---')
{
  const s = { ...DEFAULT_SETTINGS }
  s.user = { name: '阿泽', persona: '高二学生，喜欢摄影', avatar: '' }
  const card = {
    ...DEFAULT_CHARACTER,
    lorebook: [
      { id: 'a', keys: '草莓牛奶', content: '小雪最喜欢草莓牛奶', enabled: true, constant: false },
      { id: 'b', keys: '不会命中', content: '不该出现的内容', enabled: true, constant: false },
      { id: 'c', keys: '', content: '常驻设定：现在是初夏', enabled: true, constant: true }
    ]
  }
  const sys = buildSystemPrompt(card, s, '今天想喝草莓牛奶')
  ok('包含角色名', sys.includes('小雪'))
  ok('包含用户名', sys.includes('阿泽'))
  ok('命中关键词条目被注入', sys.includes('最喜欢草莓牛奶'))
  ok('未命中条目不注入', !sys.includes('不该出现的内容'))
  ok('常驻条目被注入', sys.includes('现在是初夏'))
  ok('禁用 emoji 规则在内', sys.includes('emoji'))

  const hist: ChatMessage[] = []
  for (let i = 0; i < 40; i++)
    hist.push({ id: 'm' + i, role: i % 2 ? 'assistant' : 'user', content: '第' + i + '句', createdAt: Date.now() })
  const msgs = buildMessages(card, { ...s, llm: { ...s.llm, contextTurns: 10 } }, hist)
  ok('系统提示在首位', msgs[0].role === 'system')
  ok('历史被截断到设定条数', msgs.length === 11, String(msgs.length))
  ok('保留最新一条', msgs[msgs.length - 1].content === '第39句')
}

console.log('--- 情绪识别 ---')
{
  ok('开心', detectEmotion('哈哈太好了') === 'happy')
  ok('害羞', detectEmotion('才不是呢，别看我') === 'shy')
  ok('生气', detectEmotion('哼，讨厌') === 'angry')
  ok('中性', detectEmotion('今天下雨了') === 'neutral')
}

console.log('--- WAV 时长解析 ---')
{
  const d1 = wavDuration(makeWav(2.5))
  ok('标准 16bit 单声道', Math.abs(d1 - 2.5) < 0.01, d1.toFixed(3) + 's')
  const d2 = wavDuration(makeWav(1.234, 44100, 2, 16))
  ok('44.1k 立体声', Math.abs(d2 - 1.234) < 0.01, d2.toFixed(3) + 's')
  const d3 = wavDuration(makeWav(0.8, 32000, 1, 16, true))
  ok('带附加 chunk 仍正确', Math.abs(d3 - 0.8) < 0.02, d3.toFixed(3) + 's')
  ok('非法数据返回 0', wavDuration(new Uint8Array([1, 2, 3])) === 0)
}

console.log('--- 地址归一化 ---')
{
  ok('补 /v1', openaiEndpoint('https://api.openai.com', '/chat/completions') === 'https://api.openai.com/v1/chat/completions')
  ok('已有 /v1 不重复补', openaiEndpoint('https://api.deepseek.com/v1', '/models') === 'https://api.deepseek.com/v1/models')
  ok('去尾部斜杠', openaiEndpoint('http://127.0.0.1:11434/v1/', '/models') === 'http://127.0.0.1:11434/v1/models')
  ok('缺协议自动补 http', openaiEndpoint('127.0.0.1:1234/v1', '/models') === 'http://127.0.0.1:1234/v1/models')
  ok('TTS 默认地址', normalizeBase('', 'http://127.0.0.1:9880') === 'http://127.0.0.1:9880')
  ok('TTS 去尾斜杠', normalizeBase('http://127.0.0.1:9880/', 'x') === 'http://127.0.0.1:9880')
  ok('content-type 识别', extFromContentType('audio/wav') === 'wav' && extFromContentType('audio/ogg') === 'ogg')
}

console.log('')
console.log(fail === 0 ? 'ALL PASS' : fail + ' FAILED')
process.exit(fail === 0 ? 0 : 1)
