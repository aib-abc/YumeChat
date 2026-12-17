import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { runInNewContext } from 'node:vm'

// Exercise the real audio bus with simulated decoded PCM sizes, without
// allocating hundreds of megabytes or requiring an audio device in CI.
const built = buildSync({
  entryPoints: ['src/renderer/src/lib/audioBus.ts'],
  bundle: true, platform: 'node', format: 'cjs', write: false
}).outputFiles[0].text
const sizes = new Map()
const fetched = new Map()
let decoded = 0
class FakeAudioContext {
  state = 'running'
  currentTime = 1
  createGain() { return { gain: { value: 1 }, connect() {} } }
  createAnalyser() { return { connect() {}, fftSize: 0, smoothingTimeConstant: 0 } }
  createBufferSource() {
    return { buffer: null, playbackRate: { value: 1 }, connect() {}, start() {}, stop() {}, disconnect() {} }
  }
  async decodeAudioData(data) {
    decoded++
    const bytes = new DataView(data).getUint32(0)
    return { length: bytes / 8, numberOfChannels: 2, duration: bytes / (8 * 48000) }
  }
}
const module = { exports: {} }
runInNewContext(built, {
  module, exports: module.exports, console, setTimeout, clearTimeout,
  window: { AudioContext: FakeAudioContext },
  performance: { now: () => 1000 },
  requestAnimationFrame: () => 1, cancelAnimationFrame() {},
  fetch: async (url) => {
    fetched.set(url, (fetched.get(url) || 0) + 1)
    const data = new ArrayBuffer(4)
    new DataView(data).setUint32(0, sizes.get(url) || 1024)
    return { ok: true, arrayBuffer: async () => data }
  }
})
const { audioBus } = module.exports
const MiB = 1024 * 1024

const first = audioBus.preload('same-request')
assert.equal(audioBus.preload('same-request'), first, 'Concurrent requests share one decode')
await first
assert.equal(decoded, 1)

for (const url of ['a', 'b', 'c', 'd', 'e']) sizes.set(url, 16 * MiB)
for (const url of ['a', 'b', 'c', 'd']) await audioBus.preload(url)
await audioBus.preload('a') // Move a to the recent end.
await audioBus.preload('e')
assert.equal(audioBus.durationOf('b'), 0, 'Least recently used PCM is evicted at the byte budget')
assert.ok(audioBus.durationOf('a') > 0, 'Recently used PCM survives eviction')
await audioBus.preload('a')
assert.equal(fetched.get('a'), 1, 'Cached audio avoids another download')

sizes.set('oversized', 80 * MiB)
const large = await audioBus.preload('oversized')
assert.ok(large.duration > 0, 'Oversized clips remain playable')
assert.equal(audioBus.durationOf('oversized'), 0, 'Oversized PCM is not retained in the cache')

await audioBus.play('playing-message', [{ url: 'a', text: '', duration: 0 }])
assert.equal(audioBus.playState.messageId, 'playing-message', 'Late subscribers can read current playback')
for (const url of ['f', 'g', 'h', 'i']) {
  sizes.set(url, 16 * MiB)
  await audioBus.preload(url)
}
assert.ok(audioBus.durationOf('a') > 0, 'Active playback is retained during cache eviction')
audioBus.stop()
assert.equal(audioBus.playState.playing, false)
assert.equal(audioBus.playState.messageId, null)
console.log('PASS audio decode deduplication, byte-budget LRU, oversized playback, active retention, playback snapshot')
