/**
 * 带兜底的 DNS 解析（给 net / tls / ws 的 lookup 选项用）。
 *
 * 实际遇到的情况：系统 DNS 指向本机代理工具（127.0.0.1），它解析不了 speech.platform.bing.com，
 * Edge 语音整段整段地「没有返回音频」，而浏览器、curl 走代理都正常，看起来像是软件坏了。
 * 做法：先用系统解析；只有 ENOTFOUND / 超时这类「解析失败」才改问公共 DNS（阿里 / 腾讯 / Google / Cloudflare），
 * 结果缓存 10 分钟。只换「查地址」这一步，TLS 仍然按原域名校验证书，不降低安全性。
 */
import dns from 'node:dns'

const PUBLIC_DNS = ['223.5.5.5', '119.29.29.29', '8.8.8.8', '1.1.1.1']
const RETRY_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ETIMEOUT', 'ESERVFAIL', 'ECONNREFUSED', 'EREFUSED'])
const cache = new Map<string, { addr: string; until: number }>()
let resolver: dns.Resolver | null = null

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void

export function robustLookup(hostname: string, options: any, callback?: LookupCb): void {
  const cb: LookupCb = (typeof options === 'function' ? options : callback) as LookupCb
  const opts = typeof options === 'function' || !options ? {} : options
  const reply = (addr: string): void => {
    if (opts.all) cb(null, [{ address: addr, family: 4 }])
    else cb(null, addr, 4)
  }
  dns.lookup(hostname, opts, (err, address, family) => {
    if (!err) return (cb as any)(null, address, family)
    if (!RETRY_CODES.has(String((err as any).code))) return (cb as any)(err, address, family)
    const hit = cache.get(hostname)
    if (hit && hit.until > Date.now()) return reply(hit.addr)
    if (!resolver) {
      resolver = new dns.Resolver({ timeout: 3000, tries: 1 })
      resolver.setServers(PUBLIC_DNS)
    }
    resolver.resolve4(hostname, (e2, addrs) => {
      if (e2 || !addrs || !addrs.length) return (cb as any)(err, address, family)
      cache.set(hostname, { addr: addrs[0], until: Date.now() + 10 * 60000 })
      reply(addrs[0])
    })
  })
}

/**
 * 主进程里发 HTTP 请求：优先用 Electron 的 net.fetch（Chromium 网络栈，跟浏览器一样走系统代理、自己解析域名），
 * 拿不到时退回 Node 的 fetch。
 *
 * 为什么：Node 的 fetch 不认系统代理，也绕不开坏掉的本机 DNS。实测这台机器上 Node fetch 访问 npm 源
 * 7 毫秒就 ENOTFOUND，而浏览器 / curl 都正常——「检查更新没反应」就是这么来的。
 */
export async function netFetch(url: string, init?: RequestInit): Promise<Response> {
  try {
    const { app, net } = await import('electron')
    if (net && typeof net.fetch === 'function' && app?.isReady?.()) return await net.fetch(url, init as any)
  } catch {
    /* 不在 Electron 里（命令行脚本 / 测试）：用 Node 的 fetch */
  }
  return fetch(url, init)
}
