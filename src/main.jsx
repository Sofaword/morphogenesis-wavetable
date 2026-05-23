import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'

if (!window.storage) {
  window.storage = {
    get: async (key) => {
      try { const v = localStorage.getItem(key); return v ? { value: v } : null; } catch { return null; }
    },
    set: async (key, value) => {
      try { localStorage.setItem(key, value); } catch {}
    },
  }
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
