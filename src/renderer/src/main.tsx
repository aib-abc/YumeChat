import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles/index.scss'

const el = document.getElementById('root')!
createRoot(el).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
