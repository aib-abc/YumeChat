import type { StoryboardProject } from './types'

// A local, editable example, only added on explicit request. Never calls a model.
export function storySample(): Pick<StoryboardProject, 'title' | 'script' | 'output' | 'shots' | 'shotColumns' | 'prompts' | 'ratio' | 'style'> {
  const title = '潮汐来信'
  const script = '傍晚，海边的灯塔亮了。\n\n小满从旧信箱里取出一封写给十年后的信。她折了一只纸飞机，等风停了半拍，才松开手。\n\n“现在的我，过得还好吗？”\n\n飞机越过灯塔，海平线上传来一声船笛。'
  const shotColumns = ['镜号', '景别', '运镜', '时长', '画面', '台词', '声音', '衔接']
  const rows = [
    ['01', '大远景', '缓慢推进', '4s', '云层拉开，落日贴近海面。岬角尽头，一座白色灯塔刚刚亮起。', '—', '潮声由远及近', '淡入'],
    ['02', '特写', '固定', '2s', '信箱轻响。手指拂过信封上略微洇开的墨迹。', '—', '金属搭扣轻响', '动作切'],
    ['03', '近景', '俯拍', '3s', '小满沿着信纸的旧折痕，压下最后一侧机翼。', '—', '纸张摩擦声', '顺切'],
    ['04', '中景', '向右横移', '4s', '她举起纸飞机，袖口被风鼓起。风停了半拍，她松开手。', '现在的我，过得还好吗？', '风声短暂消失', '声画错位'],
    ['05', '全景', '仰角跟随', '3s', '飞机乘着海风掠过塔顶，机翼擦过最后一束暖光。', '—', '弦乐进入', '匹配切'],
    ['06', '远景', '缓慢拉远', '4s', '折纸化作天际一个白点。灯塔的光再次扫过安静的海面。', '—', '船笛，余音渐弱', '淡出']
  ]
  const shots = rows.map(values => ({ no: values[0], cells: Object.fromEntries(shotColumns.map((col, i) => [col, values[i]])) }))
  const prompts = ['信箱', '起飞'].map((name, i) => ({
    title: '第 ' + (i + 1) + ' 段 · ' + name,
    params: '16:9  ·  ' + (i ? 11 : 9) + ' 秒',
    text: '手绘动画，夏末的海岬，蓝紫暮色与金色逆光。' + rows.slice(i * 3, i * 3 + 3)
      .map(row => '\n' + row[3] + '，' + row[1] + '，' + row[2] + '。' + row[4] + (row[5] === '—' ? '' : '“' + row[5] + '”') + row[6] + '。').join('')
  }))
  const table = [shotColumns, shotColumns.map(() => '---'), ...rows].map(row => '| ' + row.join(' | ') + ' |').join('\n')
  const output = '# ' + title + '\n\n## 分镜表\n\n' + table + prompts.map(p => '\n\n## ' + p.title + '\n\n参数：' + p.params + '\n\n```text\n' + p.text + '\n```').join('')
  return { title, script, output, shots, shotColumns, prompts, ratio: '16:9', style: '手绘动画 · 海边暮色' }
}
