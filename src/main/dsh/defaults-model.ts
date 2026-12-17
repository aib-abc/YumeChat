import { app } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface DshDefaults {
  provider: string
  model: string
  reasoningEffort: string
  source: string
}

/** SDK 运行时自带的 provider（DeepSeek 官方 API Key 通道），initialize 时缺了会自动挂上 */
export const OFFICIAL_PROVIDER = 'deepseek-official'
/** 哪里都没配模型时的兜底，与内置运行时基础包（dsh-base）里的 agent-default-model 一致 */
export const FALLBACK_MODEL = 'deepseek-flash'
/** 用 DeepSeek 自家模型名的 provider：只有它们可以套用 FALLBACK_MODEL */
export const DEEPSEEK_PROVIDERS = new Set([OFFICIAL_PROVIDER, 'deepseek-account'])

/**
 * 可能存着 DSH 默认模型与模型目录的文件，按优先级排列。
 *
 * DSH 0.1 写在 $DSH_HOME/settings.yaml 的顶层块里。0.2 起这个文件被取消了：
 * 首次启动时它的各段被并进当前 profile 的补丁层（profiles/<name>/cordis.patch.yml，
 * 变成 `- id: agent-default-model` 这样的补丁条目），原文件改名为 settings.yaml.imported。
 * 只认 settings.yaml 的话，0.2 下永远读不到默认模型，initialize 就报
 * 「invalid exact model metadata for provider ... model undefined」。
 * sdk 是运行时实际加载的 profile；web 是内嵌官方界面保存设置的地方；.imported 只是迁移前的旧快照，放最后。
 */
function configFiles(): { file: string; patch: boolean }[] {
  const home = process.env.DSH_HOME || join(app.getPath('home') || process.env.USERPROFILE || '', '.dsh')
  return [
    { file: join(home, 'settings.yaml'), patch: false },
    { file: join(home, 'profiles', 'sdk', 'cordis.patch.yml'), patch: true },
    { file: join(home, 'profiles', 'web', 'cordis.patch.yml'), patch: true },
    { file: join(home, 'settings.yaml.imported'), patch: false }
  ]
}

interface YamlLine {
  indent: number
  body: string
}

/** 极简 YAML：去掉空行与注释行，记下缩进。只用来找几个固定的块，不引入 YAML 依赖 */
function readYamlLines(file: string): YamlLine[] | null {
  let text = ''
  try {
    if (!existsSync(file)) return null
    text = readFileSync(file, 'utf-8')
  } catch {
    return null
  }
  const out: YamlLine[] = []
  for (const raw of text.split(/\r?\n/)) {
    const body = raw.trim()
    if (!body || body.startsWith('#')) continue
    out.push({ indent: raw.length - raw.trimStart().length, body })
  }
  return out
}

function scalar(v: string): string {
  return v.replace(/\s+#.*$/, '').replace(/^['"]|['"]$/g, '')
}

/** lines[at] 是 `key:` 块头：取它直接子级里的「键: 标量」 */
function scalarsBelow(lines: YamlLine[], at: number): Record<string, string> {
  const found: Record<string, string> = {}
  const base = lines[at].indent
  let child = -1
  for (let j = at + 1; j < lines.length && lines[j].indent > base; j++) {
    if (child < 0) child = lines[j].indent
    if (lines[j].indent !== child) continue
    const m = lines[j].body.match(/^([A-Za-z][\w-]*)\s*:\s*(.+?)\s*$/)
    if (m) found[m[1]] = scalar(m[2])
  }
  return found
}

/** 默认模型块：settings.yaml 里是顶层的 `agent-default-model:`；补丁层里是 id 为 agent-default-model 的条目下的 `config:` */
function defaultModelBlock(lines: YamlLine[], patch: boolean): Record<string, string> | null {
  if (!patch) {
    const at = lines.findIndex((l) => l.indent === 0 && /^agent-default-model\s*:\s*$/.test(l.body))
    return at >= 0 ? scalarsBelow(lines, at) : null
  }
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].body.match(/^(-\s+)?id\s*:\s*['"]?agent-default-model['"]?\s*$/)
    if (!m) continue
    // 条目内容的缩进：`- id:` 行取破折号之后的位置，否则就是 id 行自己的缩进
    const content = lines[i].indent + (m[1] ? m[1].length : 0)
    // id 不一定是条目的第一个键：往回找到这个条目的 `-` 行
    let start = i
    if (!m[1]) {
      while (start >= 0 && !(lines[start].body.startsWith('-') && lines[start].indent < content)) start--
      if (start < 0) continue
    }
    const dash = lines[start].indent
    for (let j = start + 1; j < lines.length && lines[j].indent > dash; j++) {
      if (lines[j].indent === content && /^config\s*:\s*$/.test(lines[j].body)) return scalarsBelow(lines, j)
    }
  }
  return null
}

/**
 * 读取 DeepSeek Harness 自己的默认模型配置（agent-default-model）。
 * 用户没在 YumeChat 里显式指定 provider/model 时就用这份，避免运行时回
 * 「adapter returned invalid exact model metadata」这类错。
 */
export function readDshDefaults(): DshDefaults {
  for (const { file, patch } of configFiles()) {
    const lines = readYamlLines(file)
    const found = lines ? defaultModelBlock(lines, patch) : null
    if (found && (found.provider || found.model)) {
      return {
        provider: found.provider || '',
        model: found.model || '',
        reasoningEffort: found.reasoningEffort || '',
        source: file
      }
    }
  }
  return { provider: '', model: '', reasoningEffort: '', source: '' }
}

/** DSH 配置里登记过的模型 id（llm-deepseek 的 models 列表），给模型选择器做候选 */
export function readDshModelIds(): string[] {
  const ids = new Set<string>()
  for (const { file } of configFiles()) {
    const lines = readYamlLines(file)
    if (!lines) continue
    for (let i = 0; i < lines.length; i++) {
      if (!/^models\s*:\s*$/.test(lines[i].body)) continue
      const base = lines[i].indent
      // 列表项可以比 models: 缩进更深，也可以和它同缩进（YAML 都允许）
      for (let j = i + 1; j < lines.length; j++) {
        const l = lines[j]
        if (l.indent < base || (l.indent === base && !l.body.startsWith('-'))) break
        const m = l.body.match(/^(?:-\s+)?id\s*:\s*['"]?([A-Za-z0-9][\w.:/-]{1,80})['"]?\s*$/)
        if (m) ids.add(m[1])
      }
    }
  }
  return Array.from(ids)
}
