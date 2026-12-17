import React, { useEffect, useRef, useState } from 'react'
import * as T from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import Icon from './Icon'

/** The optical axis is X. Reels are actual perforated extrusions on the Z axis. */
function assembleCamera(accent: string) {
  const rig = new T.Group()
  const paint = (color: string, metalness = 0.18, roughness = 0.36) =>
    new T.MeshStandardMaterial({ color, metalness, roughness })
  const shell = paint(accent, 0.24),
    trim = paint('#e0e2f6', 0.55),
    dark = paint('#1e2238', 0.23)
  const rubber = paint('#0d1020', 0.12, 0.62),
    blue = paint('#535c83', 0.48),
    gold = paint('#ffb459', 0.4)
  const glint = new T.MeshBasicMaterial({ color: '#ccf6ff' })
  const add = (obj: T.Object3D, geometry: T.BufferGeometry, mat: T.Material, x: number, y: number, z: number) => {
    const mesh = new T.Mesh(geometry, mat)
    mesh.position.set(x, y, z)
    obj.add(mesh)
    return mesh
  }
  const box = (w: number, h: number, d: number, r: number, m: T.Material, x: number, y: number, z: number) =>
    add(rig, new RoundedBoxGeometry(w, h, d, 3, r), m, x, y, z)
  const lens = (a: number, b: number, d: number, m: T.Material, x: number) => {
    add(rig, new T.CylinderGeometry(a, b, d, 64), m, x, -0.47, 0).rotation.z = Math.PI / 2
  }
  box(3.34, 2.05, 1.53, 0.24, shell, 0.47, -0.47, 0)
  box(3.23, 1.96, 0.15, 0.08, dark, 0.47, -0.47, 0.74)
  box(3.13, 1.86, 0.16, 0.08, shell, 0.47, -0.47, 0.78)
  box(0.18, 1.94, 1.48, 0.07, trim, -1.08, -0.47, 0)
  box(0.78, 0.51, 0.93, 0.12, dark, 2.25, -0.22, 0)
  box(0.27, 0.7, 1.09, 0.12, rubber, 2.67, -0.22, 0)
  box(2.29, 0.18, 1.04, 0.08, rubber, 0.49, -1.55, 0)
  box(1.53, 0.21, 0.86, 0.06, trim, 0.49, -1.72, 0)
  box(0.78, 0.37, 0.76, 0.05, dark, 0.49, -1.94, 0)
  lens(0.64, 0.64, 0.18, dark, -1.25)
  lens(0.57, 0.57, 0.5, blue, -1.54)
  lens(0.63, 0.63, 0.32, rubber, -1.66)
  for (let i = 0; i < 5; i++) lens(0.645, 0.645, 0.026, blue, -1.54 - i * 0.061)
  lens(0.6, 0.6, 0.12, gold, -1.87)
  lens(0.85, 0.58, 0.52, dark, -2.19)
  lens(0.89, 0.89, 0.15, trim, -2.49)
  lens(0.84, 0.84, 0.15, rubber, -2.55)
  lens(0.72, 0.72, 0.04, blue, -2.635)
  lens(0.65, 0.65, 0.05, rubber, -2.66)
  lens(0.53, 0.53, 0.04, paint('#3d39a0', 0.55, 0.11), -2.69)
  lens(0.37, 0.37, 0.04, paint('#15112f', 0.4, 0.1), -2.72)
  add(rig, new T.SphereGeometry(0.105, 16, 12), glint, -2.76, -0.26, 0.17)
  add(rig, new T.SphereGeometry(0.04, 12, 8), glint, -2.76, -0.15, -0.02)
  box(2.53, 0.25, 1.03, 0.08, dark, 0.48, 0.56, 0)
  for (const x of [-0.6, 1.56]) {
    const reel = new T.Group()
    rig.add(reel)
    reel.position.set(x, 1.37, 0)
    const outline = new T.Shape()
    outline.absarc(0, 0, 1.045, 0, Math.PI * 2, false)
    for (let i = 0; i < 6; i++) {
      const hole = new T.Path(),
        a = ((i + 0.4) * Math.PI) / 3
      hole.absarc(0.64 * Math.cos(a), 0.64 * Math.sin(a), 0.239, 0, Math.PI * 2, true)
      outline.holes.push(hole)
    }
    const plate = new T.ExtrudeGeometry(outline, {
      depth: 0.08,
      bevelThickness: 0.023,
      bevelSize: 0.024,
      bevelSegments: 3,
      curveSegments: 20
    })
    for (const z of [-0.44, 0.34]) add(reel, plate, trim, 0, 0, z)
    add(reel, new T.CylinderGeometry(0.994, 0.994, 0.7, 64), dark, 0, 0, 0).rotation.x = Math.PI / 2
    add(reel, new T.CylinderGeometry(0.28, 0.28, 0.96, 48), blue, 0, 0, 0).rotation.x = Math.PI / 2
    add(reel, new T.CylinderGeometry(0.14, 0.14, 1.04, 48), gold, 0, 0, 0).rotation.x = Math.PI / 2
    add(reel, new T.TorusGeometry(0.99, 0.018, 6, 64), glint, 0, 0, 0.445)
  }
  for (let i = 0; i < 5; i++) box(0.065, 0.61, 0.04, 0.02, dark, 0.96 + 0.15 * i, -0.6, 0.866)
  box(1.08, 0.43, 0.07, 0.035, dark, -0.27, -0.38, 0.88)
  for (let i = 0; i < 3; i++)
    box(0.13, 0.23, 0.05, 0.02, i ? trim : gold, -0.54 + 0.26 * i, -0.38, 0.927).rotation.z = -0.35
  add(
    rig,
    new T.CylinderGeometry(0.13, 0.13, 0.08, 20),
    new T.MeshBasicMaterial({ color: '#ff785e' }),
    1.53,
    0.04,
    0.9
  ).rotation.x = Math.PI / 2
  return rig
}

export default function CinemaCamera({ motion, theme }: { motion: boolean; theme: string }): JSX.Element {
  const holder = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const host = holder.current!
    let renderer: T.WebGLRenderer
    try {
      renderer = new T.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' })
    } catch {
      setFailed(true)
      return
    }
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(29, 1, 0.1, 80)
    camera.position.z = 12
    const model = assembleCamera(getComputedStyle(host).getPropertyValue('--a1').trim() || '#635eea')
    scene.add(model, new T.HemisphereLight(0xfff9ff, 0xb6c6ff, 2))
    for (const [color, intensity, x, y, z] of [
      [0xffffff, 3, -5, 7, 6],
      [0xacc8ff, 4, 4, 3, -4],
      [0xffba9d, 1.6, -4, -2, 0]
    ]) {
      const light = new T.DirectionalLight(color, intensity)
      light.position.set(x, y, z)
      scene.add(light)
    }
    const canvas = renderer.domElement
    host.appendChild(canvas)
    const reduce = matchMedia('(prefers-reduced-motion: reduce)')
    let raf = 0,
      x = 0,
      y = 0,
      dx = 0,
      dy = 0
    const draw = (): void => {
      raf = 0
      if (document.hidden) return
      x += (dx - x) * 0.17
      y += (dy - y) * 0.17
      model.rotation.set(0.19 + y, 0.73 + x, -0.12, 'YXZ')
      renderer.render(scene, camera)
      if (Math.abs(dx - x) + Math.abs(dy - y) > 0.001) raf = requestAnimationFrame(draw)
    }
    const queue = (): void => {
      if (!raf && !document.hidden) raf = requestAnimationFrame(draw)
    }
    const resize = (): void => {
      const { clientWidth: w, clientHeight: h } = host
      if (!w || !h) return
      camera.aspect = w / h
      camera.position.z = Math.max(11.4, 12.6 / camera.aspect)
      camera.updateProjectionMatrix()
      renderer.setPixelRatio(Math.min(devicePixelRatio, 1.6))
      renderer.setSize(w, h, false)
      queue()
    }
    const move = (e: PointerEvent): void => {
      if (!motion || reduce.matches) return
      const r = host.getBoundingClientRect()
      dx = ((e.clientX - r.left) / r.width - 0.5) * 1.1
      dy = ((e.clientY - r.top) / r.height - 0.5) * 0.66
      queue()
    }
    const reset = (): void => {
      dx = dy = 0
      if (!motion || reduce.matches) x = y = 0
      queue()
    }
    const ro = new ResizeObserver(resize)
    ro.observe(host)
    host.addEventListener('pointermove', move)
    host.addEventListener('pointerleave', reset)
    document.addEventListener('visibilitychange', reset)
    reduce.addEventListener('change', reset)
    resize()
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      host.removeEventListener('pointermove', move)
      host.removeEventListener('pointerleave', reset)
      document.removeEventListener('visibilitychange', reset)
      reduce.removeEventListener('change', reset)
      model.traverse((m) => {
        if (m instanceof T.Mesh) {
          m.geometry.dispose()
          m.material.dispose()
        }
      })
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    }
  }, [motion, theme])
  return (
    <div ref={holder} className="cinema-camera" aria-hidden="true">
      {failed && <Icon name="film" size={86} />}
    </div>
  )
}
