/**
 * 旁白的分句与语言识别。
 *
 * 为什么要分句：现在两件事都靠它——
 *  1) 中/日/英混排时，每一句可以各用各的音色（Edge 的中文音色念日语会读成中文腔）；
 *  2) 字幕能按「句」拿到真实语音时间轴，而不是按字数估算。
 */

export type UnitLang = 'zh' | 'ja' | 'en'

const KANA = /[\u3040-\u30ff\u31f0-\u31ff]/
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
const LATIN = /[A-Za-z]/

/**
 * 判断一句话该用哪种语言的音色。
 *
 * 不能只看「有没有假名」：中文句子里引用一个日语助词（「把 は 当成主语标记」）
 * 也含假名，那样会被整句读成日语。所以按「假名数量 / 汉字数量」的比例判断：
 * 假名足够多才认定是日语，只夹一两个假名的按中文读。
 */
export function detectLang(text: string): UnitLang {
  const s = String(text || '')
  const kana = (s.match(/[\u3040-\u30ff\u31f0-\u31ff]/g) || []).length
  const han = (s.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) || []).length
  if (kana >= 3 || (kana >= 2 && kana * 3 >= han)) return 'ja'
  if (han > 0) return 'zh'
  if (LATIN.test(s)) return 'en'
  return 'zh'
}

/**
 * 按句切分旁白。
 * 切分点：中文/日文句末标点、英文句末标点、换行、分号。
 * 过长的句子再按逗号/顿号切一刀，保证字幕一行放得下。
 */
export function splitSentenceUnits(text: string): string[] {
  const src = String(text || '').replace(/\r/g, '')
  const rough = src
    // 冒号也切：中文引导语 + 外语例句的结构（「看这个例子：私は学生です。」）
    .split(/(?<=[。！？!?；;：:\n])/)
    .map((s) => s.replace(/\n+/g, ' ').trim())
    .filter(Boolean)
  const out: string[] = []
  for (const s of rough) {
    if (s.length <= 30) {
      out.push(s)
      continue
    }
    // 过长：在逗号 / 顿号 / 空格处再切，切点保留在前一句末尾
    let buf = ''
    for (const ch of Array.from(s)) {
      buf += ch
      if (buf.length >= 18 && /[，,、：:；;\s]/.test(ch)) {
        out.push(buf.trim())
        buf = ''
      }
    }
    if (buf.trim()) out.push(buf.trim())
  }
  return out.filter(Boolean)
}

export interface LangRun {
  text: string
  lang: UnitLang
}

/**
 * 把一句话切成「连续同语言」的片段。
 *
 * 为什么需要它：整句判断语言时，一个中文长句里只要夹了一个日语例句，
 * 整句就会被日语音色念（中文部分被念成日语腔，非常怪）。
 * 这里改成按片段切：
 *  - 假名/汉字连成一块，块里**含假名**就整块算日语（汉字词跟着假名走，不拆开）；
 *  - 不含假名的汉字块算中文；
 *  - 空格、标点、数字、拉丁字母算中性，跟在前一个片段后面。
 * 于是「把 は 当成主语标记」只有那一个假名片段走日语，其余仍是中文。
 */
export function splitLangRuns(text: string): LangRun[] {
  const s = String(text || '')
  if (!s.trim()) return []
  const chars = Array.from(s)
  const isKana = chars.map((c) => /[\u3040-\u30ff\u31f0-\u31ff]/.test(c))
  const isHan = chars.map((c) => /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(c))

  const out: LangRun[] = []
  let cur: { lang: UnitLang | null; text: string } = { lang: null, text: '' }
  let blockBuf: number[] = []
  let blockHasKana = false

  const flushBlock = (): void => {
    if (!blockBuf.length) return
    const lang: UnitLang = blockHasKana ? 'ja' : 'zh'
    if (cur.lang === null) {
      // 块前面还攒着一段「中性文本」（空格、标点、拉丁字母），先单独成段
      if (cur.text.trim()) out.push({ text: cur.text, lang: detectLang(cur.text) })
      cur = { lang, text: '' }
    } else if (cur.lang !== lang) {
      out.push({ text: cur.text, lang: cur.lang })
      cur = { lang, text: '' }
    }
    for (const idx of blockBuf) cur.text += chars[idx]
    blockBuf = []
    blockHasKana = false
  }

  for (let i = 0; i < chars.length; i++) {
    if (isKana[i] || isHan[i]) {
      blockBuf.push(i)
      if (isKana[i]) blockHasKana = true
      continue
    }
    flushBlock()
    cur.text += chars[i]
  }
  flushBlock()
  if (cur.text.trim()) out.push({ text: cur.text, lang: cur.lang || detectLang(cur.text) })

  // 合并相邻同语言片段，丢掉纯标点
  const cleaned: LangRun[] = []
  for (const r of out) {
    if (!r.text.trim()) {
      if (cleaned.length) cleaned[cleaned.length - 1].text += r.text
      continue
    }
    if (cleaned.length && cleaned[cleaned.length - 1].lang === r.lang) {
      cleaned[cleaned.length - 1].text += r.text
    } else {
      cleaned.push({ text: r.text, lang: r.lang })
    }
  }
  return cleaned.filter((r) => /[\u3040-\u30ff\u4e00-\u9fffA-Za-z0-9]/.test(r.text))
}

/** 按语言挑 Edge 音色 */
export function pickEdgeVoice(m: any, lang: UnitLang): string {
  const cfg = m || {}
  const zh = String(cfg.narrationEdgeVoice || '').trim() || 'zh-CN-XiaoyiNeural'
  const ja = String(cfg.narrationEdgeVoiceJa || '').trim() || 'ja-JP-NanamiNeural'
  const en = String(cfg.narrationEdgeVoiceEn || '').trim() || 'en-US-AriaNeural'
  if (lang === 'ja') return ja
  if (lang === 'en') return en
  return zh
}
