// 自检环境里为渲染层代码补上 window.yuki 声明（这些分支不会被测试执行）
declare global {
  interface Window {
    yuki: any
  }
}

export {}
