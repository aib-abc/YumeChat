import React from 'react'
import { createRoot } from 'react-dom/client'
import PetApp from './PetApp'
import './styles/index.scss'

// 挂件窗口必须完全透明：全局样式里的 body 背景会覆盖 pet.html 里的透明声明，
// 这里给根元素加一个标记类，用更高的优先级把背景压回透明。
document.documentElement.classList.add('pet-doc')
document.body.classList.add('pet-doc')

createRoot(document.getElementById('pet-root')!).render(<PetApp />)
