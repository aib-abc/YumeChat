// Only these packaged files are exposed to the classroom. Never enumerate a user's directories.
export const lessonFiles = {
  math: '01_数学_存在型不等式.mp4',
  mathSheet: '01_数学_存在型不等式_图解.png',
  physics: '02_物理_双滑块与木板.mp4',
  physicsSheet: '02_物理_双滑块与木板_图解.png',
  full: '看图拆题_数学与物理全课.mp4',
  lab: '拖一拖_数形结合与滑块实验.html',
  archive: '看图拆题_全课与互动练习.zip'
} as const
export type LessonFile = keyof typeof lessonFiles
