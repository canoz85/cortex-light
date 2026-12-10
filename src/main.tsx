import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './style.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App providerMode={import.meta.env.VITE_KNOWLEDGE_PROVIDER} expansionMode={import.meta.env.VITE_CORTEXLIGHT_EXPANSION_MODE} />
  </React.StrictMode>,
)
