import { useEffect, useRef } from 'react'
import type { Camera } from './camera'
import { graph } from './graph'
import { createInteraction } from './interaction'
import type { Viewport } from './interaction'
import { getScreenPositions, renderGraph } from './renderer'

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const cameraRef = useRef<Camera>({ x: 505, y: 490, zoom: 1 })
  const selectedRef = useRef<string | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return

    const viewport: Viewport = { width: 0, height: 0 }
    const camera = cameraRef.current
    const interaction = createInteraction({
      canvas, graph, camera, viewport,
      onSelect: (id) => { selectedRef.current = id },
    })
    let frame = 0

    function resize() {
      if (!canvas || !context) return
      viewport.width = window.innerWidth
      viewport.height = window.innerHeight
      const ratio = window.devicePixelRatio || 1
      canvas.width = Math.round(viewport.width * ratio)
      canvas.height = Math.round(viewport.height * ratio)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
    }

    function draw(time: number) {
      if (!context) return
      const positions = getScreenPositions(graph, camera, viewport, time)
      const hovered = interaction.updateFrame(positions, camera.zoom)
      renderGraph({ context, graph, camera, viewport, positions, hovered, selectedId: selectedRef.current })
      frame = window.requestAnimationFrame(draw)
    }

    resize()
    window.addEventListener('resize', resize)
    frame = window.requestAnimationFrame(draw)
    return () => {
      interaction.dispose()
      window.removeEventListener('resize', resize)
      window.cancelAnimationFrame(frame)
    }
  }, [])

  return <canvas ref={canvasRef} aria-label="An animated constellation of connected nodes" />
}
