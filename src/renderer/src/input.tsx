import React from 'react'
import { createRoot } from 'react-dom/client'
import InputApp from './components/InputApp'
import './styles/index.scss'

document.documentElement.classList.add('input-doc')
document.body.classList.add('input-doc')

createRoot(document.getElementById('input-root')!).render(<InputApp />)