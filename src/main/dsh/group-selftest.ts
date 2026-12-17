import { app } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  deleteSession,
  getCharacters,
  getSession,
  groupInvite,
  groupKick,
  groupMembers,
  listSessions,
  saveSession
} from '../store'
import {
  buildSystem,
  dispatchGroupReply,
  fallbackTurns,
  parseGroupTurns,
  type GroupMemberBrief,
  type GroupReplyPayload
} from '../ipc/group'
import type { ChatSession, LLMConfig } from '../../shared/types'

/**
 * 群聊自检：把「多角色同场」这条链路真正跑一遍，而不是只过 tsc。
 *
 * 覆盖：
 *   1. 模型回复的解析容错（代码块围栏 / 前后废话 / 名字当 id / 非法 speaker / 超过 3 条）
 *   2. 轮询降级（每个角色各回一句）
 *   3. 提示词里真的带上了在场角色的名字与人设
 *   4. **真实网络路径**：接口故意指向一个连不上的端口，验证 dispatchGroupReply
 *      不会把界面卡死，而是走降级返回可用发言
 *   5. 会话成员 CRUD（invite / members / kick / isGroup 归一化），用真实 store 落盘再删掉
 *
 * 命令行：electron . --selftest-group
 * 结果写到 <数据目录>/group-selftest.txt
 */

const TEMP_SESSION = 'selftest-group'

const MEMBERS: GroupMemberBrief[] = [
  { id: 'selftest-yuki', name: '小雪', persona: '温柔又有点倔的狐耳少女' },
  { id: 'selftest-mika', name: '美嘉', persona: '元气话痨的运动系学妹' },
  { id: 'selftest-rin', name: '凛', persona: '毒舌但心软的学姐' }
]

function badLLM(): LLMConfig {
  return {
    baseUrl: 'http://127.0.0.1:9',
    apiKey: '',
    model: 'test',
    temperature: 0.9,
    topP: 1,
    maxTokens: 512,
    presencePenalty: 0,
    frequencyPenalty: 0,
    stream: false,
    extraHeaders: '',
    extraBody: '',
    contextTurns: 12
  }
}

export async function runGroupSelfTest(): Promise<string> {
  const lines: string[] = []
  let pass = 0
  let fail = 0
  const ok = (name: string, cond: boolean, detail = ''): void => {
    if (cond) pass++
    else fail++
    lines.push((cond ? '  OK   ' : '  FAIL ') + name + (detail ? '  [' + detail + ']' : ''))
  }

  lines.push('=== 1. 模型回复解析容错 ===')
  const fenced = '好嘞\n\n```json\n{"turns":[{"speaker":"selftest-yuki","text":"*歪头* 你们别吵啦。"},{"speaker":"selftest-rin","text":"哼，谁吵了。"}]}\n```'
  const t1 = parseGroupTurns(fenced, MEMBERS)
  ok('代码块围栏 + 前后废话可解析', t1.length === 2 && t1[0].speaker === 'selftest-yuki', 'n=' + t1.length)

  const byName = '{"turns":[{"role":"美嘉","content":"我先说！"}]}'
  const t2 = parseGroupTurns(byName, MEMBERS)
  ok('用名字当 speaker 也能对上 id', t2.length === 1 && t2[0].speaker === 'selftest-mika', JSON.stringify(t2))

  const ghost = '{"turns":[{"speaker":"nobody","text":"我不是成员"},{"speaker":"selftest-rin","text":"我才是"}]}'
  const t3 = parseGroupTurns(ghost, MEMBERS)
  ok('非成员发言被丢掉', t3.length === 1 && t3[0].speaker === 'selftest-rin')

  const tooMany = JSON.stringify({
    turns: MEMBERS.map((m) => ({ speaker: m.id, text: 'x' })).concat([{ speaker: 'selftest-yuki', text: 'y' }])
  })
  ok('最多保留 3 条', parseGroupTurns(tooMany, MEMBERS).length === 3)
  ok('完全解析不了就返回空（交给降级）', parseGroupTurns('对不起我做不到', MEMBERS).length === 0)

  lines.push('')
  lines.push('=== 2. 轮询降级 ===')
  const fb = fallbackTurns(MEMBERS)
  ok('3 个成员 → 3 条发言', fb.length === 3)
  ok('发言人都合法', fb.every((t) => MEMBERS.some((m) => m.id === t.speaker)))
  ok('台词不重复', new Set(fb.map((t) => t.text)).size === fb.length)
  ok('2 个成员 → 2 条', fallbackTurns(MEMBERS.slice(0, 2)).length === 2)

  lines.push('')
  lines.push('=== 3. 提示词带上了角色卡 ===')
  const sys = buildSystem(MEMBERS)
  ok('含全部 id', MEMBERS.every((m) => sys.includes(m.id)))
  ok('含全部名字', MEMBERS.every((m) => sys.includes(m.name)))
  ok('含人设摘要', sys.includes('狐耳少女') && sys.includes('毒舌'))
  ok('明确要求 JSON 且最多 3 条', sys.includes('turns') && /1 \u5230 3|1 到 3/.test(sys.replace(/\n/g, ' ')))

  lines.push('')
  lines.push('=== 4. 真实网络失败 → 降级不卡死 ===')
  const payload: GroupReplyPayload = {
    requestId: 'selftest-reply',
    config: badLLM(),
    user: '你们仨谁帮我讲一下这道题？',
    members: MEMBERS,
    history: [
      { speaker: 'user', text: '在吗' },
      { speaker: 'selftest-yuki', text: '在的。' }
    ]
  }
  const t0 = Date.now()
  const res = await dispatchGroupReply(payload, new AbortController().signal)
  const ms = Date.now() - t0
  ok('连不上接口仍然返回可用结果', res.ok === true && res.turns.length >= 2, JSON.stringify({ ok: res.ok, n: res.turns.length, ms }))
  ok('来源标记为 fallback', res.source === 'fallback')
  ok('错误信息被保留（便于排查）', !!res.error)
  ok('没有把用户卡住（<15s）', ms < 15000, ms + 'ms')

  lines.push('')
  lines.push('=== 5. 会话成员 CRUD（真实落盘） ===')
  try {
    const seed: ChatSession = {
      id: TEMP_SESSION,
      characterId: MEMBERS[0].id,
      title: '自检群聊',
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
    saveSession(seed)
    ok('会话可创建', !!getSession(TEMP_SESSION))

    const m1 = groupInvite(TEMP_SESSION, MEMBERS[0].id, MEMBERS[0].id)
    ok('邀请主持', !!m1 && m1.length === 1, JSON.stringify(m1))
    const m2 = groupInvite(TEMP_SESSION, MEMBERS[1].id)
    ok('邀请第二个成员 → 成局', !!m2 && m2.length === 2 && getSession(TEMP_SESSION)?.isGroup === true, JSON.stringify(m2))
    ok('members 查询一致', (groupMembers(TEMP_SESSION) || []).length === 2)

    const m3 = groupKick(TEMP_SESSION, MEMBERS[1].id)
    ok('踢人后只剩主持', !!m3 && m3.length === 1)
    ok('不足两人自动退回单聊', getSession(TEMP_SESSION)?.isGroup === false)

    // 老会话没有字段时也要能读（模拟历史数据）
    const legacy = { ...seed, id: TEMP_SESSION } as any
    delete legacy.isGroup
    delete legacy.members
    saveSession(legacy as ChatSession)
    const got = getSession(TEMP_SESSION)
    ok('老会话读出来是单聊且 members 为空数组', got?.isGroup === false && Array.isArray(got?.members))
  } finally {
    deleteSession(TEMP_SESSION)
  }
  ok('自检会话已清理，不污染用户数据', !listSessions().some((s) => s.id === TEMP_SESSION))
  ok('角色列表可读（IPC 数据源正常）', Array.isArray(getCharacters()))

  lines.push('')
  lines.push('通过 ' + pass + ' / ' + (pass + fail))
  lines.push('RESULT: ' + (fail === 0 ? 'ALL PASS' : 'FAILED'))
  return lines.join(String.fromCharCode(10))
}

export function groupSelfTestFile(): string {
  return join(app.getPath('userData'), 'group-selftest.txt')
}

export function writeGroupSelfTest(text: string): void {
  writeFileSync(groupSelfTestFile(), text, 'utf-8')
}
